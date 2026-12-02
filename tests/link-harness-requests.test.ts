import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { processOfficeRequests } from '../src/server/link/harness-requests.js';
import { requestStatuses } from '../src/server/link/project-requests.js';
import { requestsDir } from '../src/server/link/project-registry.js';
import { readRegistrySource, registryFile } from '../src/server/link/registry-source.js';

test('the harness processor runs as one fixed command with no shell, and never fails the action', async t => {
  mkdirSync('.paradev', { recursive: true }); const home = realpathSync(mkdtempSync(path.resolve('.paradev/requests-command-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = readRegistrySource({ home, projectsFile: registryFile(home) });
  const calls: unknown[][] = [];
  const fake = (code: 'exit' | 'error' | 'hang') => (cmd: string, args: string[]) => {
    calls.push([cmd, ...args]); let fn: (() => void) | undefined; let killed = false;
    if (code !== 'hang') setTimeout(() => fn?.(), 5);
    return { kill: () => { killed = true; }, on: (e: string, f: () => void) => { if ((code === 'exit' && e === 'exit') || (code === 'error' && e === 'error')) fn = f; }, get killed() { return killed; } };
  };
  await processOfficeRequests(source, fake('exit'));
  assert.deepEqual(calls[0], [path.join(home, 'Documents/GitHub/AgentHarness/bin/agent-harness'), 'office-requests']);
  await processOfficeRequests(source, fake('error'));
  const started = Date.now(); await processOfficeRequests(source, fake('hang'), 50); assert.ok(Date.now() - started < 1000, 'a hung harness is cut off at the timeout');
  await processOfficeRequests(source, () => { throw Error('spawn failed'); });
  await processOfficeRequests(source); // real spawn of a missing command resolves too
});

test('request status follows the file as the harness moves it to done/ or rejected/', t => {
  mkdirSync('.paradev', { recursive: true }); const home = mkdtempSync(path.resolve('.paradev/requests-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = requestsDir(home); mkdirSync(path.join(dir, 'done'), { recursive: true }); mkdirSync(path.join(dir, 'rejected'));
  const write = (id: string, project: string, at: string) => writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ schema: 1, kind: 'new-project', id, createdAt: at, project, folder: project, repoUrl: null, leadSessionId: null, source: 'office-link' }));
  const a = '11111111-1111-4111-8111-111111111111', b = '22222222-2222-4222-8222-222222222222';
  write(a, 'Alpha', '2026-11-28T01:00:00Z'); write(b, 'Beta', '2026-11-28T01:00:00Z');
  assert.deepEqual(requestStatuses(home).map(r => r.status), ['Waiting for harness registration', 'Waiting for harness registration']);
  renameSync(path.join(dir, a + '.json'), path.join(dir, 'done', a + '.json'));
  renameSync(path.join(dir, b + '.json'), path.join(dir, 'rejected', b + '.json'));
  assert.deepEqual(Object.fromEntries(requestStatuses(home).map(r => [r.project, r.status])), { Alpha: 'Registered on this Mac', Beta: 'The harness refused to register it' });
});
