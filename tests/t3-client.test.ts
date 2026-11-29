import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fixture } from './support/link-talk.js';
import { fakeT3, secret } from './support/t3.js';
import { T3Client, T3_ENDPOINT } from '../src/server/link/t3/client.js';
import { readT3Token, tokenFile } from '../src/server/link/t3/token.js';

for (const sse of [false, true]) test(`T3 handshake, session header, tool result: ${sse ? 'SSE' : 'JSON'}`, async t => {
  const f = fixture(t), fake = await fakeT3(t, f.home, { sse, keepOpen: sse, tool: () => ({ answer: 'pong' }) });
  assert.deepEqual(await fake.client.call('example', { value: 1 }), { answer: 'pong' });
  assert.deepEqual(await fake.client.call('example', {}), { answer: 'pong' });
  assert.deepEqual(fake.calls.map(c => c.body.method), ['initialize', 'notifications/initialized', 'tools/call', 'tools/call']);
  assert.equal(fake.calls[0].session, undefined);
  assert.ok(fake.calls.slice(1).every(c => c.session === 'session-1'));
  assert.ok(fake.calls.every(c => c.authorization === `Bearer ${secret}`));
  assert.deepEqual(fake.calls[2].body.params, { name: 'example', arguments: { value: 1 } });
});
test('T3 token required; permissions, regular file and no symlinks; errors never echo token', async t => {
  const f = fixture(t), file = tokenFile(f.home);
  assert.throws(() => readT3Token(f.home), /T3 isn't connected on this Mac/);
  writeFileSync(file, secret, { mode: 0o644 });
  assert.throws(() => readT3Token(f.home), e => String(e).includes('0600') && !String(e).includes(secret));
  chmodSync(file, 0o600); assert.equal(readT3Token(f.home), secret);
  rmSync(file); symlinkSync(f.config.projectsFile, file);
  assert.throws(() => readT3Token(f.home), /not a link/);
  rmSync(file); writeFileSync(file, secret + '\ninvalid', { mode: 0o600 });
  assert.throws(() => readT3Token(f.home), e => !String(e).includes(secret));
});
test('endpoint fixed outside tests; even test endpoints must be literal IPv4 loopback', t => {
  const f = fixture(t); assert.equal(T3_ENDPOINT, 'http://127.0.0.1:3773/mcp');
  for (const endpoint of ['http://localhost:3773/mcp', 'https://127.0.0.1/mcp', 'http://example.com/mcp', 'http://secret@127.0.0.1/mcp']) assert.throws(() => new T3Client(f.home, endpoint));
  const saved = process.env.NODE_TEST_CONTEXT; delete process.env.NODE_TEST_CONTEXT;
  try { assert.throws(() => new T3Client(f.home, 'http://127.0.0.1:9999/mcp'), /fixed/); }
  finally { process.env.NODE_TEST_CONTEXT = saved; }
});
test('restart rejects old session, next call initializes again; errors are bounded and generic', async t => {
  const f = fixture(t), fake = await fakeT3(t, f.home);
  await fake.client.call('example', {}); fake.restart();
  await assert.rejects(fake.client.call('example', {}), e => !String(e).includes(secret));
  await fake.client.call('example', {});
  assert.equal(fake.calls.filter(c => c.body.method === 'initialize').length, 2);
  assert.equal(fake.calls.at(-1)?.session, 'session-2');
});
