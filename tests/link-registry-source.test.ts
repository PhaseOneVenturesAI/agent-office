import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { configureMac } from '../src/server/hq/local/config.js';
import { macSnapshot } from '../src/server/hq/local/snapshot.js';
import { LinkProjects } from '../src/server/link/projects.js';
import { linkRegistryFile, readRegistrySource, requestsDir } from '../src/server/link/registry-source.js';
import { writeRequest } from '../src/server/link/project-registry.js';
import { refreshNeeds } from '../src/server/link/needs-refresh.js';
import { startT3Project } from '../src/server/link/t3/availability.js';
import { registryStatusText } from '../src/shared/protocol/registry-status.js';
import type { ProjectResult } from '../src/shared/protocol/studio.js';
import { fakeT3, thread } from './support/t3.js';

function json(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}

function fixture(t: TestContext) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'office-registry-switch-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = configureMac(home), repo = path.join(home, 'Documents/GitHub/Fixture');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main', repo]);
  const descriptor = path.join(home, '.agent-office/link/registry-source.json');
  const projectsFile = path.join(home, 'Documents/GitHub/HarnessNext/projects.json');
  const harnessBin = path.join(path.dirname(projectsFile), 'bin/office-harness');
  const calls = path.join(home, 'calls.jsonl');
  mkdirSync(path.dirname(harnessBin), { recursive: true });
  writeFileSync(harnessBin, `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2), file = process.env.AGENT_HARNESS_PROJECTS;
const queue = path.join(process.env.AGENT_HARNESS_STATE, 'office-requests');
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, file, queue }) + '\\n');
if (args[1] === '--help') { console.log('usage: new-project [--path PATH] [--department DEPT] [--json] name'); process.exit(0); }
const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
const save = () => fs.writeFileSync(file, JSON.stringify(registry));
if (args[0] === 'office-requests') {
  for (const name of fs.readdirSync(queue).filter(name => name.endsWith('.json'))) {
    const pending = path.join(queue, name), request = JSON.parse(fs.readFileSync(pending, 'utf8'));
    registry.projects[request.project].localState = 'present';
    save();
    fs.mkdirSync(path.join(queue, 'done'), { recursive: true });
    fs.renameSync(pending, path.join(queue, 'done', name));
  }
  process.exit(0);
}
const [, name, option, value, json] = args;
if (args[0] !== 'new-project' || json !== '--json') process.exit(2);
const ids = { t3ProjectId: 'project-disposable', t3ThreadId: option === '--path' ? 'thread-disposable' : 'thread-marketing' };
if (option === '--path') registry.projects[name] = { path: value, transport: 't3', localState: 'draft', ...ids };
else if (option === '--department') registry.projects[name].departmentLeads = [{ department: value, t3ThreadId: ids.t3ThreadId }];
else process.exit(2);
save();
console.log(JSON.stringify(ids));
`, { mode: 0o700 });
  const activate = () => json(descriptor, { source: 'harnessnext', projectsFile: '~/Documents/GitHub/HarnessNext/projects.json', harnessBin });
  const snapshot = () => macSnapshot(config, { t3: async () => [] });
  const legacy = (projects: unknown) => json(config.projectsFile, { projects });
  const next = (projects: unknown) => json(projectsFile, { newProjectTransport: 't3', projects });
  const results: ProjectResult[] = [];
  const blockedProjects = new LinkProjects(config, result => results.push(result), async () => assert.fail('git or gh ran'), async () => assert.fail('app started'));
  return { home, config, repo, activate, snapshot, legacy, next, descriptor, projectsFile, harnessBin, calls, results, blockedProjects };
}

test('the same Mac config switches from legacy plus local entries to the successor alone, then rolls back', async t => {
  const f = fixture(t);
  const local = path.join(f.home, 'Local');
  execFileSync('git', ['init', '-b', 'main', local]);
  f.legacy({ Legacy: { path: f.repo, localState: 'present' } });
  json(linkRegistryFile(f.home), { projects: { Local: { path: local, localState: 'draft' } } });
  f.next({ Successor: { path: f.repo, localState: 'present' } });
  const names = async () => (await f.snapshot()).projects.map(p => p.project.name);
  assert.deepEqual(await names(), ['Local', 'Legacy']);
  t.diagnostic(`Legacy HQ listing: ${(await names()).join(', ')}`);
  renameSync(f.config.projectsFile, f.config.projectsFile + '.saved');
  f.activate();
  assert.deepEqual(await names(), ['Successor']);
  await refreshNeeds(f.home, () => assert.fail('legacy doctor ran with successor selected'));
  t.diagnostic(`Active HQ listing: ${(await names()).join(', ')}`);
  rmSync(f.descriptor);
  renameSync(f.config.projectsFile + '.saved', f.config.projectsFile);
  assert.deepEqual(await names(), ['Local', 'Legacy']);
});

test('active registration invokes only the successor writer and publishes its project and request receipt', async t => {
  const f = fixture(t);
  f.activate();
  f.next({});
  const fake = await fakeT3(t, f.home, { tool(name, args) {
    assert.equal(args.threadId, 'thread-disposable');
    if (name === 't3_thread_send') return { runId: 'studio-run' };
    assert.equal(name, 't3_thread_read');
    return { thread: thread(), recentRuns: [{ runId: 'studio-run', status: 'completed' }],
      items: [{ position: 1, runId: 'studio-run', type: 'assistant_message', createdBy: 'agent', text: 'Fixture lead ready' }] };
  } });
  const projects = new LinkProjects(f.config, result => f.results.push(result), undefined, async () => assert.fail('app started'), fake.client);
  await projects.receive({ t: 'project.new', id: randomUUID(), name: 'Disposable' });
  assert.equal(f.results[0].ok, true, f.results[0].detail);
  const folder = path.join(f.home, 'Documents/GitHub/Disposable');
  const source = readRegistrySource(f.config), queue = requestsDir(f.home, source);
  const entry = source.registry.projects.Disposable;
  assert.equal(entry.t3ThreadId, 'thread-disposable');
  assert.deepEqual((await f.snapshot()).projects.map(p => p.project.name), ['Disposable']);
  t.diagnostic(`Disposable registration: ${f.results[0].project}, ${entry.t3ThreadId}`);
  await startT3Project(f.config, 'Disposable', folder, 'Marketing');
  const id = randomUUID();
  writeRequest(f.config, source, 'kicked-off', id, { ...entry, name: 'Disposable' });
  const receipt = path.join(queue, 'done', `${id}.json`);
  for (let i = 0; i < 100 && !existsSync(receipt); i++) await delay(20);
  assert.ok(existsSync(receipt));
  assert.equal((await f.snapshot()).projects[0].project.requestStatus, 'Registered on this Mac');
  const calls = readFileSync(f.calls, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  for (const call of calls) assert.deepEqual({ file: call.file, queue: call.queue }, { file: f.projectsFile, queue });
  assert.deepEqual(calls.map(call => call.args), [
    ['new-project', '--help'], ['new-project', '--help'], ['new-project', 'Disposable', '--path', folder, '--json'],
    ['new-project', '--help'], ['new-project', 'Disposable', '--department', 'Marketing', '--json'], ['office-requests'],
  ]);
  assert.equal(existsSync(f.config.projectsFile), false);
  assert.equal(existsSync(requestsDir(f.home)), false);
});

test('identity-matched copies permit a listing rehearsal and each identity mismatch blocks all project actions', async t => {
  const f = fixture(t);
  const entry = { path: f.repo, t3ThreadId: 'fixture-thread', transport: 't3', localState: 'present' };
  f.legacy({ Fixture: entry });
  f.next({ Fixture: { ...entry, displayName: 'Successor title' } });
  f.activate();
  const rehearsal = await f.snapshot();
  assert.equal(rehearsal.registryStatus, 'registry-copy');
  assert.equal(rehearsal.projects[0].project.title, 'Successor title');
  const newRequest = { t: 'project.new', id: randomUUID(), name: 'Blocked' };
  await f.blockedProjects.receive(newRequest);
  assert.equal(f.results.at(-1)?.detail, registryStatusText['registry-copy']);

  const warnings = t.mock.method(console, 'warn', () => {});
  for (const [field, successor] of [
    ['name', { Renamed: entry }],
    ...Object.entries({ path: '/private-different-path', t3ThreadId: 'private-other-thread', transport: 'app', localState: 'draft' })
      .map(([key, value]) => [key, { Fixture: { ...entry, [key]: value } }]),
  ]) {
    f.next(successor);
    const frame = await f.snapshot();
    assert.deepEqual(frame.projects, []);
    assert.equal(frame.registryStatus, 'registry-conflict');
    assert.match(String(warnings.mock.calls.at(-1)?.arguments[0]), new RegExp(`"${field}"`));
  }
  for (const request of [newRequest,
    { t: 'project.open', id: randomUUID(), project: 'Fixture', confirm: 'Fixture' },
    { t: 'project.add', id: randomUUID(), repo: 'acme/blocked' },
  ]) {
    await f.blockedProjects.receive(request);
    assert.equal(f.results.at(-1)?.ok, false);
    assert.equal(f.results.at(-1)?.detail, registryStatusText['registry-conflict']);
  }
  await assert.rejects(startT3Project(f.config, 'Blocked', f.repo), { message: registryStatusText['registry-conflict'] });
  assert.equal(existsSync(f.calls), false);
  assert.doesNotMatch(JSON.stringify(warnings.mock.calls.map(call => call.arguments)), /private-|fixture-thread|Documents/);
  t.diagnostic(`Fail closed: ${f.results.at(-1)?.detail}`);
});

test('active source refuses unsafe, symlinked or missing dependencies with no legacy fallback', async t => {
  const f = fixture(t);
  f.legacy({ Fixture: { path: f.repo } });
  f.next({ Fixture: { path: f.repo } });
  f.activate();
  for (const [file, status] of [
    [f.descriptor, 'registry-descriptor'], [f.projectsFile, 'registry-unavailable'], [f.harnessBin, 'registry-writer'],
    [f.config.projectsFile, 'registry-legacy'],
  ]) {
    renameSync(file, file + '.real');
    symlinkSync(file + '.real', file);
    assert.equal((await f.snapshot()).registryStatus, status);
    assert.deepEqual((await f.snapshot()).projects, []);
    rmSync(file);
    if (file === f.projectsFile || file === f.harnessBin) assert.equal((await f.snapshot()).registryStatus, status);
    renameSync(file + '.real', file);
  }
  chmodSync(f.descriptor, 0o644);
  assert.equal((await f.snapshot()).registryStatus, 'registry-descriptor');
  rmSync(f.descriptor);
  symlinkSync(path.join(f.home, 'missing.json'), f.descriptor);
  assert.equal((await f.snapshot()).registryStatus, 'registry-descriptor');
  assert.equal(existsSync(f.calls), false);
});

test('malformed or improperly owned registry descriptors block HQ and all project mutations', async t => {
  const f = fixture(t);
  const entries = { Fixture: { path: f.repo, localState: 'draft' } };
  f.legacy(entries);
  f.next(entries);
  assert.deepEqual((await f.snapshot()).projects.map(row => row.project.name), ['Fixture']);
  const legacy = readFileSync(f.config.projectsFile), successor = readFileSync(f.projectsFile);
  const valid = { source: 'harnessnext', projectsFile: f.projectsFile, harnessBin: f.harnessBin };
  const cases: Record<string, (subtest: TestContext) => void> = {
    'invalid JSON': () => writeFileSync(f.descriptor, '{', { mode: 0o600 }),
    'array instead of an object': () => json(f.descriptor, [valid]),
    'unknown source': () => json(f.descriptor, { ...valid, source: 'unknown' }),
    'extra field': () => json(f.descriptor, { ...valid, extra: true }),
    'missing source': () => json(f.descriptor, { projectsFile: f.projectsFile, harnessBin: f.harnessBin }),
    'missing projectsFile': () => json(f.descriptor, { source: valid.source, harnessBin: f.harnessBin }),
    'missing harnessBin': () => json(f.descriptor, { source: valid.source, projectsFile: f.projectsFile }),
    'different owner': subtest => {
      json(f.descriptor, valid);
      const owner = statSync(f.descriptor).uid;
      subtest.mock.method(process, 'getuid', () => owner + 1);
    },
    'mode 0644': () => { json(f.descriptor, valid); chmodSync(f.descriptor, 0o644); },
    'mode 0400': () => { json(f.descriptor, valid); chmodSync(f.descriptor, 0o400); },
  };
  for (const [name, setup] of Object.entries(cases)) {
    await t.test(name, async subtest => {
      setup(subtest);
      const snapshot = await f.snapshot();
      assert.deepEqual(snapshot.projects, []);
      assert.equal(snapshot.registryStatus, 'registry-descriptor');
      await refreshNeeds(f.home, () => assert.fail('legacy doctor ran'));
      for (const request of [
        { t: 'project.new', name: 'Blocked' },
        { t: 'project.open', project: 'Fixture', confirm: 'Fixture' },
        { t: 'project.add', repo: 'acme/blocked' },
      ]) {
        const id = randomUUID();
        assert.equal(await f.blockedProjects.receive({ ...request, id }), true);
        assert.deepEqual(f.results.at(-1), { t: 'project.result', id, ok: false, detail: registryStatusText['registry-descriptor'] });
      }
      assert.deepEqual(readFileSync(f.config.projectsFile), legacy);
      assert.deepEqual(readFileSync(f.projectsFile), successor);
      assert.equal(existsSync(requestsDir(f.home)), false);
      assert.equal(existsSync(linkRegistryFile(f.home)), false);
      assert.equal(existsSync(f.calls), false);
    });
  }
});
