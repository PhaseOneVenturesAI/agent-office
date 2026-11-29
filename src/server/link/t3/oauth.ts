import { createServer, type Server } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { T3Error } from './token.js';

/**
 * T3 only admits outside MCP clients through its own OAuth: dynamic registration, then an
 * authorization code with PKCE (S256) that Jonathan approves once in T3. No refresh grant exists;
 * an approved client session lasts about 30 days, after which the link asks to pair again.
 */
export const T3_ISSUER = 'http://127.0.0.1:3773';
export const T3_SCOPES = 'orchestration:read orchestration:operate';
export const PAIR_AGAIN = 'T3 approval expired or was revoked; run `agent-office link --t3-pair` and approve it in T3';
export const oauthFile = (home: string) => path.join(home, '.agent-office/link/t3-oauth.json');
export interface T3Grant { schema: 1; issuer: string; clientId: string; accessToken: string; scope: string; expiresAt: number; pairedAt: number }

const issuerOf = (issuer: string) => {
  if (issuer !== T3_ISSUER && !process.env.NODE_TEST_CONTEXT) throw new T3Error('T3 issuer is fixed to localhost');
  const url = new URL(issuer);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/' || url.search || url.hash || url.username) throw new T3Error('Invalid T3 issuer');
  return url.origin;
};

/** The grant never enters an error, log, registry, or office frame. */
export function readGrant(home: string, now = Date.now()): T3Grant {
  let fd: number;
  try { fd = openSync(oauthFile(home), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new T3Error("T3 isn't connected on this Mac; run `agent-office link --t3-pair` and approve it in T3");
    throw new T3Error('T3 approval must be a readable regular file, not a link');
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || process.getuid && stat.uid !== process.getuid()) throw new T3Error('T3 approval must be a regular file owned by you');
    if ((stat.mode & 0o777) !== 0o600) throw new T3Error('T3 approval needs mode 0600; run chmod 600 ~/.agent-office/link/t3-oauth.json');
    if (stat.size > 8192) throw new T3Error('T3 approval file is too large');
    const bytes = Buffer.alloc(8193), size = readSync(fd, bytes, 0, bytes.length, 0);
    let g: any; try { g = JSON.parse(bytes.subarray(0, size).toString('utf8')); } catch { g = undefined; }
    if (!g || g.schema !== 1 || typeof g.accessToken !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(g.accessToken) ||
      typeof g.clientId !== 'string' || !Number.isFinite(g.expiresAt)) throw new T3Error('T3 approval file is damaged; run `agent-office link --t3-pair` again');
    if (g.expiresAt <= now + 60_000) throw new T3Error(PAIR_AGAIN);
    return g as T3Grant;
  } finally { closeSync(fd); }
}

function saveGrant(home: string, grant: T3Grant) {
  const file = oauthFile(home), dir = path.dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
  const tmp = `${file}.${randomBytes(8).toString('hex')}.tmp`;
  try { writeFileSync(tmp, JSON.stringify(grant), { mode: 0o600, flag: 'wx' }); renameSync(tmp, file); }
  finally { try { unlinkSync(tmp); } catch { /* renamed */ } }
}

async function post(url: string, body: string, type: string) {
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': type, Accept: 'application/json' }, body });
  const text = (await response.text()).slice(0, 16_384);
  let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
  if (!response.ok || !json) throw new T3Error(`T3 refused the pairing (${typeof json?.error === 'string' ? json.error.slice(0, 60) : `HTTP ${response.status}`})`);
  return json;
}

const b64 = (b: Buffer) => b.toString('base64url');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export interface PairOptions { issuer?: string; timeoutMs?: number; log?: (s: string) => void; now?: () => number; onUrl?: (url: string) => void }
/**
 * `agent-office link --t3-pair`: registers this link, prints T3's approve URL, waits on a loopback
 * callback for Jonathan's approval, exchanges the code with PKCE and saves the grant at 0600.
 */
export async function pairT3(home: string, o: PairOptions = {}): Promise<T3Grant> {
  const issuer = issuerOf(o.issuer ?? T3_ISSUER), log = o.log ?? console.log, now = o.now ?? Date.now;
  const verifier = b64(randomBytes(48)), challenge = b64(createHash('sha256').update(verifier).digest()), state = b64(randomBytes(24));
  let server: Server | undefined;
  try {
    let deliver!: (code: string) => void, fail!: (e: Error) => void;
    const received = new Promise<string>((resolve, reject) => { deliver = resolve; fail = reject; });
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const reply = (code: number, text: string) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }); res.end(text); };
      if (req.method !== 'GET' || url.pathname !== '/callback') return reply(404, 'Not found');
      const got = url.searchParams.get('state') ?? '', iss = url.searchParams.get('iss');
      if (!same(got, state) || iss !== null && iss !== issuer) return reply(400, 'This approval does not belong to this pairing.');
      const error = url.searchParams.get('error');
      if (error) { reply(200, 'Agent Office was not connected to T3. You can close this tab.'); fail(new T3Error(error === 'access_denied' ? 'The T3 approval was declined' : `T3 approval failed (${error.slice(0, 60)})`)); return; }
      const code = url.searchParams.get('code');
      if (!code || code.length > 4096) return reply(400, 'Missing approval code.');
      reply(200, 'Agent Office is connected to T3. You can close this tab.'); deliver(code);
    });
    await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(0, '127.0.0.1', resolve); });
    const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`;
    const client = await post(`${issuer}/oauth/mcp/register`, JSON.stringify({ client_name: 'Agent Office link', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }), 'application/json');
    if (typeof client.client_id !== 'string' || !client.client_id) throw new T3Error('T3 returned no client id');
    const authorize = new URL(`${issuer}/oauth/mcp/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge,
      code_challenge_method: 'S256', state, scope: T3_SCOPES, resource: `${issuer}/mcp` })) authorize.searchParams.set(k, v);
    log(`Approve Agent Office in T3: ${authorize.href}`); o.onUrl?.(authorize.href);
    const timeout = setTimeout(() => fail(new T3Error('T3 pairing timed out; run `agent-office link --t3-pair` again')), o.timeoutMs ?? 15 * 60_000);
    let code: string;
    try { code = await received; } finally { clearTimeout(timeout); }
    const token = await post(`${issuer}/oauth/mcp/token`, new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirect,
      client_id: client.client_id, code_verifier: verifier, resource: `${issuer}/mcp` }).toString(), 'application/x-www-form-urlencoded');
    if (typeof token.access_token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(token.access_token) || !(Number(token.expires_in) > 0)) throw new T3Error('T3 returned an unusable token');
    const grant: T3Grant = { schema: 1, issuer, clientId: client.client_id, accessToken: token.access_token, scope: typeof token.scope === 'string' ? token.scope : T3_SCOPES,
      expiresAt: now() + Number(token.expires_in) * 1000, pairedAt: now() };
    saveGrant(home, grant);
    log(`T3 connected (scopes: ${grant.scope}; approval lasts until ${new Date(grant.expiresAt).toISOString()})`);
    return grant;
  } finally { server?.closeAllConnections(); server?.close(); }
}
