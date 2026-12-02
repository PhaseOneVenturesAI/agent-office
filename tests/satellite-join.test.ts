import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { joinCommand } from '../src/server/join.js';

test('default join emits only its ordinary presence hello', { timeout: 5000 }, async () => {
  const server = http.createServer(), ws = new WebSocketServer({ server });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const messages: string[] = [];
  ws.on('connection', (socket) => socket.on('message', (raw) => { messages.push(JSON.parse(raw.toString()).t); socket.close(1000); }));
  try {
    assert.equal(await joinCommand([`http://127.0.0.1:${(server.address() as any).port}`, '--token', 'test']), 0);
    assert.deepEqual(messages, ['hello']);
  } finally { ws.close(); await new Promise<void>((r) => server.close(() => r())); }
});

test('removed local connection commands exit with a clear migration message', () => {
  for (const args of [['link', 'https://office.example'], ['join', '--cubbies'], ['join', 'https://office.example', '--cubbies=true']]) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/server/cli.ts', ...args], { encoding: 'utf8', timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, 2, args.join(' '));
    assert.equal(result.stderr.trim(), 'agent-office: this command was removed: Agent Office no longer connects to a local computer');
  }
});
