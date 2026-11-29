import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { statSync, readFileSync } from 'node:fs';
import { fixture } from './support/link-talk.js';
import { oauthFile, pairT3, readGrant, T3_SCOPES } from '../src/server/link/t3/oauth.js';

async function fakeIssuer(t: any, approve: (url: URL) => Promise<void> | void) {
  const seen: any = {};
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString();
    const json = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (req.url === '/oauth/mcp/register') { seen.register = JSON.parse(body); return json(201, { client_id: 'client-1', client_name: 'Agent Office link', redirect_uris: seen.register.redirect_uris, grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' }); }
    if (req.url === '/oauth/mcp/token') {
      const form = new URLSearchParams(body); seen.token = Object.fromEntries(form);
      const ok = form.get('code') === 'code-1' && createHash('sha256').update(form.get('code_verifier')!).digest('base64url') === seen.challenge;
      return ok ? json(200, { access_token: 'access-secret', token_type: 'Bearer', expires_in: 2_592_000, scope: T3_SCOPES }) : json(400, { error: 'invalid_grant' });
    }
    json(404, {});
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const issuer = `http://127.0.0.1:${(server.address() as any).port}`;
  return { issuer, seen, onUrl: (href: string) => { const url = new URL(href); seen.challenge = url.searchParams.get('code_challenge'); seen.authorize = url; void approve(url); } };
}

test('pairing registers a loopback client, asks only orchestration scopes with PKCE S256, and saves the grant at 0600', async t => {
  const f = fixture(t), logs: string[] = [];
  const fake = await fakeIssuer(t, async url => {
    // A wrong state is refused and doesn't end the pairing; the real approval then completes it.
    const bad = new URL(url.searchParams.get('redirect_uri')!); bad.searchParams.set('code', 'stolen'); bad.searchParams.set('state', 'wrong');
    assert.equal((await fetch(bad)).status, 400);
    const cb = new URL(url.searchParams.get('redirect_uri')!); cb.searchParams.set('code', 'code-1'); cb.searchParams.set('state', url.searchParams.get('state')!); cb.searchParams.set('iss', `${url.protocol}//${url.host}`);
    assert.match(await (await fetch(cb)).text(), /connected to T3/);
  });
  const grant = await pairT3(f.home, { issuer: fake.issuer, log: s => logs.push(s), onUrl: fake.onUrl, now: () => 1000 });
  assert.equal(fake.seen.register.redirect_uris.length, 1); assert.match(fake.seen.register.redirect_uris[0], /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.equal(fake.seen.register.token_endpoint_auth_method, 'none');
  const a = fake.seen.authorize as URL;
  assert.equal(a.pathname, '/oauth/mcp/authorize'); assert.equal(a.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(a.searchParams.get('scope'), 'orchestration:read orchestration:operate'); assert.equal(a.searchParams.get('resource'), `${fake.issuer}/mcp`);
  assert.equal(fake.seen.token.grant_type, 'authorization_code'); assert.equal(fake.seen.token.client_id, 'client-1');
  assert.equal(grant.expiresAt, 1000 + 2_592_000_000);
  assert.equal(statSync(oauthFile(f.home)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(oauthFile(f.home), 'utf8')).accessToken, 'access-secret');
  assert.equal(readGrant(f.home, 1000).accessToken, 'access-secret');
  assert.ok(logs.every(l => !l.includes('access-secret') && !l.includes(fake.seen.token.code_verifier)), 'no secret in logs');
});

test('a declined approval and a timeout fail clearly and save nothing', async t => {
  const f = fixture(t);
  const declined = await fakeIssuer(t, async url => {
    const cb = new URL(url.searchParams.get('redirect_uri')!); cb.searchParams.set('error', 'access_denied'); cb.searchParams.set('state', url.searchParams.get('state')!);
    await fetch(cb);
  });
  await assert.rejects(pairT3(f.home, { issuer: declined.issuer, log: () => {}, onUrl: declined.onUrl }), /declined/);
  const silent = await fakeIssuer(t, () => {});
  await assert.rejects(pairT3(f.home, { issuer: silent.issuer, log: () => {}, onUrl: silent.onUrl, timeoutMs: 50 }), /timed out/);
  assert.throws(() => readGrant(f.home), /isn't connected/);
});

test('--t3-pair accepts --hours 1–24 and refuses anything else before pairing', async t => {
  const { linkCommand } = await import('../src/server/link/cli.js');
  const f = fixture(t), logs: string[] = [];
  for (const args of [['--t3-pair', '--hours', '0'], ['--t3-pair', '--hours', '25'], ['--t3-pair', '--hours'], ['--t3-pair', 'extra']])
    assert.equal(await linkCommand(args, f.home, s => logs.push(s)), 2, args.join(' '));
  assert.ok(logs.every(l => /--t3-pair \[--hours 1-24\]/.test(l)));
});
