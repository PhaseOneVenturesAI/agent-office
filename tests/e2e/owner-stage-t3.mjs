import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { T3Client } from '../../src/server/link/t3/client.ts';

export async function t3Relay(realHome, stage) {
  const client = new T3Client(realHome);
  const scratch = new Set();
  const titles = new Set();
  const saved = () => existsSync(stage.manifest) ? JSON.parse(readFileSync(stage.manifest, 'utf8')) : {};
  const writable = id => !!id && (scratch.has(id) || saved().lead === id);
  const ownerTool = (name, args) => {
    assert.ok(writable(args.threadId), 'T3 write refused outside this run’s disposable threads');
    return client.call(name, args);
  };
  const authorize = async ({ name, arguments: args }) => {
    if (args.environmentId) throw Error('Staging is local to this Mac');
    if (name === 't3_thread_list') return client.call(name, args);
    if (name === 't3_thread_read') {
      if (writable(args.threadId)) return client.call(name, args);
      const { thread } = await client.call(name, { ...args, limit: 1, maxCharsPerItem: 1 });
      return { thread, items: [], hasMore: false, nextPosition: null };
    }
    if (name === 't3_thread_send' && writable(args.threadId)) return ownerTool(name, args);
    throw Error(`Staging T3 relay refused ${name}`);
  };
  const key = randomUUID();
  async function findCreatedProject() {
    let cursor;
    for (let page = 0; page < 20; page++) {
      const result = await client.call('t3_project_list', { limit: 100, ...(cursor === undefined ? {} : { cursor }) });
      const match = result.projects.find(p => p.workspaceRoot === stage.studio);
      if (match || result.nextCursor == null) return match;
      assert.notEqual(result.nextCursor, cursor, 'T3 project listing did not advance');
      cursor = result.nextCursor;
    }
    throw Error('Could not finish checking for the disposable T3 project');
  }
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
      if (method === 'initialize') result = { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'office-staging-relay', version: '1' } };
      else if (method === 'tools/call') result = { structuredContent: await authorize(params) };
      else if (method === 'events/poll') result = await client.rpc(method, params);
      else throw Error('Unsupported staging MCP method');
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }));
    } catch {
      // No raw MCP errors, credentials or request text enter the link's stdout or test evidence.
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: request?.id, error: { code: -32000, message: 'T3 relay could not complete this request' } }));
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    key, url: `http://127.0.0.1:${server.address().port}/mcp`, saved,
    async newScratch(title) {
      const args = { scratch: true, title, generateTitle: false, runtimeMode: 'approval-required',
        modelSelection: { provider: 'claudeAgent', model: 'claude-opus-5-5' }, clientRequestId: randomUUID() };
      titles.add(title);
      for (let attempt = 0; ; attempt++) {
        try {
          const t = await client.call('t3_thread_launch', args);
          scratch.add(t.threadId); titles.delete(title);
          return t;
        } catch (error) {
          if (attempt === 2 || error.message !== 'Could not read the T3 response') throw error;
          await delay(1000);
        }
      }
    },
    read: (threadId, limit = 1) => client.call('t3_thread_read', { threadId, view: 'messages', limit, maxCharsPerItem: writable(threadId) ? 4000 : 1 }),
    send: (threadId, message) => ownerTool('t3_thread_send', { threadId, message, clientRequestId: randomUUID(), mode: 'queue' }),
    question: (threadId, action, extra = {}) => ownerTool('t3_pending_request', { threadId, action, ...extra }),
    async close() {
      const { projectId, projectAttempted, lead } = saved();
      const errors = [];
      for (const title of titles) {
        try {
          const { threads } = await client.call('t3_thread_list', { allProjects: true, titleContains: title, limit: 10 });
          for (const thread of threads.filter(t => t.title === title)) scratch.add(thread.threadId);
        } catch { errors.push('Could not reconcile a disposable scratch launch'); }
      }
      for (const threadId of [...scratch, lead].filter(Boolean)) {
        try { await ownerTool('t3_thread_organize', { threadId, action: 'archive' }); }
        catch { errors.push('Could not archive a disposable T3 thread'); }
      }
      if (projectId || projectAttempted) {
        try {
          const p = projectId ? await client.call('t3_project_read', { projectId }) : await findCreatedProject();
          if (p) {
            assert.equal(p.workspaceRoot, stage.studio, 'Refused to remove a T3 project outside this run');
            // The existing OAuth grant can operate threads but cannot administer project records.
            execFileSync(stage.env.OWNER_STAGE_T3_BIN, ['project', 'remove', '--base-dir', stage.env.OWNER_STAGE_T3_BASE, '--force', p.id],
              { stdio: 'ignore', timeout: 30_000 });
          }
        } catch { errors.push('Could not remove the disposable Studio T3 project'); }
      }
      server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
      assert.deepEqual(errors, [], 'T3 cleanup');
    },
  };
}
