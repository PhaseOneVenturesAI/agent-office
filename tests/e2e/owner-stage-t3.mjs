import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { T3Client } from '../../src/server/link/t3/client.ts';
import { disposeStage, projectId, retainedStage, t3Fixtures } from './owner-stage-fixtures.mjs';
import { failedDisposals, onceAsync } from './owner-stage-lifecycle.mjs';

const run = promisify(execFile);
function localT3(realHome, stage, signal) {
  const client = new T3Client(realHome);
  // The installed OAuth grant can launch and archive threads. Project administration
  // uses the native CLI with the existing data directory and an exact staging path.
  const admin = (action, ...args) => run(path.join(realHome, '.local/bin/t3'),
    ['project', action, '--base-dir', path.join(realHome, '.t3'), ...args],
    { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 });
  const fixtures = t3Fixtures(client, stage, {
    async add(dir) {
      const { stdout } = await admin('add', dir);
      let id;
      try { id = JSON.parse(stdout).projectId; } catch { /* The current CLI returns text. */ }
      id ??= stdout.trim().match(/^Added project ([\w-]+) /)?.[1];
      assert.ok(projectId(id), 'T3 did not return a staging project id');
      return id;
    },
    async remove(id) { await admin('remove', '--force', id); },
  }, signal);
  return { client, fixtures };
}

export async function retryT3Cleanup(file) {
  const stage = retainedStage(file);
  if (!stage) return false;
  const { fixtures } = localT3(os.homedir(), stage);
  await disposeStage(stage, [['T3 fixtures', () => fixtures.cleanup()]]);
  return true;
}

export async function t3Relay(realHome, stage, signal) {
  const { client, fixtures } = localT3(realHome, stage, signal);
  const operations = new Set();
  let closing = false;
  const mutate = operation => {
    assert.ok(!closing, 'The staging T3 relay is closing');
    signal?.throwIfAborted();
    const pending = Promise.resolve().then(operation);
    operations.add(pending);
    const done = () => operations.delete(pending);
    void pending.then(done, done);
    return pending;
  };
  const ownerTool = (name, args) => {
    assert.ok(fixtures.writable(args.threadId), 'T3 write refused outside this run’s verified threads');
    return mutate(() => client.call(name, args));
  };
  const authorize = async ({ name, arguments: args }) => {
    if (args.environmentId) throw Error('Staging is local to this Mac');
    if (name === 't3_thread_list') return client.call(name, args);
    if (name === 't3_thread_read') {
      if (fixtures.writable(args.threadId)) return client.call(name, args);
      const { thread } = await client.call(name, { ...args, limit: 1, maxCharsPerItem: 1 });
      return { thread, items: [], hasMore: false, nextPosition: null };
    }
    if (name === 't3_thread_send') return ownerTool(name, args);
    throw Error(`Staging T3 relay refused ${name}`);
  };
  const key = randomUUID();
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/mcp' || req.headers.authorization !== `Bearer ${key}`) return res.writeHead(403).end();
    let request;
    try {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 128 * 1024) throw Error('Oversized test MCP request'); }
      request = JSON.parse(body);
      if (request.method === 'notifications/initialized') return res.writeHead(202).end();
      const { method, params } = request;
      let result;
      if (method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'owner-staging-relay', version: '1' } };
      else if (method === 'tools/call') result = { structuredContent: await authorize(params) };
      else if (method === 'events/poll') result = await client.rpc(method, params);
      else if (method === 'owner-stage/studio-project') result = { projectId: await mutate(() => fixtures.addProject('studio')) };
      else if (method === 'owner-stage/studio-thread') {
        assert.ok(typeof params?.message === 'string' && params.message.trim(), 'Expected the disposable Studio prompt');
        result = await mutate(() => fixtures.launch('studio', 'studio', params.message));
      } else throw Error('Unsupported staging MCP method');
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
    } catch {
      // No raw MCP errors, credentials or request text enter the link's stdout or test evidence.
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: request?.id, error: { code: -32000, message: 'Staging T3 relay could not complete this request' } }));
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    key, url: `http://127.0.0.1:${server.address().port}/mcp`, thread: fixtures.thread, modes: fixtures.modes,
    addTalkProject: () => mutate(() => fixtures.addProject('talk')),
    newTalkLead: role => mutate(() => fixtures.launch('talk', role)),
    read: (threadId, limit = 1) => client.call('t3_thread_read', { threadId, view: 'messages', limit, maxCharsPerItem: fixtures.writable(threadId) ? 4000 : 1 }),
    send: (threadId, message) => ownerTool('t3_thread_send', { threadId, message, clientRequestId: randomUUID(), mode: 'queue' }),
    question: (threadId, action, extra = {}) => ownerTool('t3_pending_request', { threadId, action, ...extra }),
    close: onceAsync(async () => {
      closing = true;
      const stopped = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      server.closeAllConnections();
      const failed = await failedDisposals([
        ['T3 relay', () => stopped],
        ['T3 fixtures', async () => { await Promise.allSettled([...operations]); await fixtures.cleanup(); }],
      ]);
      assert.ok(!failed.length, `Could not close ${failed.join(', ')}`);
    }),
  };
}
