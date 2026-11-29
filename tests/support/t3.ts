import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import type { TestContext } from 'node:test';
import { T3Client } from '../../src/server/link/t3/client.js';
import { oauthFile } from '../../src/server/link/t3/oauth.js';
import type { Thread } from '../../src/server/link/t3/threads.js';
export const secret = 'fixture-bearer-secret-never-log';
export const thread = (patch: Partial<Thread> = {}): Thread => ({ threadId: 'lead-1', projectId: 'project-1', title: 'Lead', status: 'idle', settled: true, itemCount: 0, updatedAt: new Date().toISOString(), pendingRequestCount: 0, ...patch });
export async function fakeT3(t: TestContext, home: string, options: { sse?: boolean; tool?: (name: string, args: any) => any; keepOpen?: boolean; rpc?: (method: string, params: any) => any; notifications?: () => any[] } = {}) {
  writeFileSync(oauthFile(home), JSON.stringify({ schema: 1, issuer: 'http://127.0.0.1:3773', clientId: 'client', accessToken: secret, scope: 'orchestration:read orchestration:operate', expiresAt: Date.now() + 30 * 86_400_000, pairedAt: Date.now() }), { mode: 0o600 });
  const calls: { body: any; session?: string; authorization?: string }[] = [];
  let session = 'session-1', initialized = false, down = false;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ body, session: req.headers['mcp-session-id'] as string | undefined, authorization: req.headers.authorization });
    if (down) { res.writeHead(503); res.end(); return; }
    if (body.method === 'initialize') { initialized = true; }
    else if (!initialized || req.headers['mcp-session-id'] !== session) { res.writeHead(404); res.end(); return; }
    if (body.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
    // Like T3 0.1.13: the old protocol version is refused after initialize.
    const wanted = String(body.method).startsWith('events/') ? '2026-07-28' : '2025-06-18';
    if (String(body.method).startsWith('events/') && (req.headers['mcp-name'] !== body.params?.name || req.headers['mcp-method'] !== body.method || !body.params?._meta?.['io.modelcontextprotocol/clientCapabilities'])) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'Required request metadata is missing' } })); return; }
    if (body.method !== 'initialize' && req.headers['mcp-protocol-version'] !== wanted) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32022, message: 'Unsupported protocol version' } })); return; }
    let result: any;
    if (body.method !== 'initialize' && body.method !== 'tools/call') {
      try { result = await options.rpc?.(body.method, body.params) ?? { events: [], cursor: null, truncated: false }; }
      catch (e) { res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': session }); res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: String((e as Error).message) } })); return; }
    }
    if (body.method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake', version: '1' } };
    else if (body.method === 'tools/call') result = { content: [{ type: 'text', text: JSON.stringify(await options.tool?.(body.params.name, body.params.arguments) ?? {}) }] };
    const json = JSON.stringify({ jsonrpc: '2.0', id: body.id, result });
    res.writeHead(200, { 'Content-Type': options.sse ? 'text/event-stream' : 'application/json', 'Mcp-Session-Id': session });
    if (options.sse) {
      for (const notification of options.notifications?.() ?? []) res.write('data: ' + JSON.stringify(notification) + '\n\n');
      res.write(': keepalive\r\n\r\nevent: message\r\ndata: ' + json.slice(0, 30));
      res.write(json.slice(30) + '\r\n\r\n');
      if (!options.keepOpen) res.end();
    } else res.end(json);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
  return { client: new T3Client(home, endpoint), calls, endpoint, down(value: boolean) { down = value; }, restart() { initialized = false; session = 'session-2'; } };
}
