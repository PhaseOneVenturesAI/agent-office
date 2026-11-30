import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fixture } from './support/link-talk.js';
import { fakeT3, thread } from './support/t3.js';
import { observeThreads, threadBlock, threadHelpers, threadNeeds, threadStatus } from '../src/server/link/t3/presence.js';
import { Positions } from '../src/server/link/t3/positions.js';
import { readMessages } from '../src/server/link/t3/threads.js';
import { macSnapshot } from '../src/server/hq/local/snapshot.js';
import { resolveTarget } from '../src/server/link/targets.js';
import { activityTarget } from '../src/server/link/live-targets.js';
import { LiveActivity } from '../src/server/link/live.js';
import { activityOffice } from './support/hq-activity.js';

test('T3 thread statuses map to presence with pending input taking priority', () => {
  for (const status of ['preparing', 'queued', 'starting', 'running', 'working', 'paused']) {
    assert.equal(threadStatus(thread({ status, settled: false })).status, 'busy', status);
  }
  for (const status of ['idle', 'waiting', 'completed', 'interrupted', 'failed', 'cancelled', 'rolled_back']) {
    assert.equal(threadStatus(thread({ status, settled: false })).status, 'idle', status);
  }
  const waiting = threadStatus(thread({ status: 'waiting', settled: false, pendingRequestCount: 1 }));
  assert.equal(waiting.status, 'busy'); assert.equal(waiting.active, false);
  const dependency = thread({ status: 'waiting', blockedOnThreadWait: true, settled: false });
  assert.equal(threadBlock(dependency), 'dependency'); assert.equal(threadStatus(dependency).active, false);
  assert.equal(threadBlock(thread({ status: 'failed' })), 'failed');
  assert.equal(threadStatus(thread({ status: 'mystery', settled: false })).status, 'unknown');
  assert.equal(threadStatus(undefined).status, 'unknown');
  assert.deepEqual(threadNeeds(thread({ settled: false, pendingRequestCount: 2 }))?.items, ['Needs your answer in T3']);
});
test('only active children of the lead appear as helpers, with cleaned titles and opaque ids', () => {
  const child = (patch: Parameters<typeof thread>[0]) => thread({ parentThreadId: 'lead-1', relationshipToParent: 'fork', settled: false, ...patch });
  const helpers = threadHelpers([
    child({ threadId: 'active', status: 'starting', title: 'Read /private/secrets report' }),
    child({ threadId: 'input', relationshipToParent: 'subagent', status: 'waiting', pendingRequestCount: 1, title: 'Review' }),
    child({ threadId: 'waiting', status: 'waiting' }),
    child({ threadId: 'idle', status: 'idle' }),
    child({ threadId: 'done', status: 'completed', pendingRequestCount: 1 }),
    child({ threadId: 'archived', status: 'running', archived: true }),
    child({ threadId: 'settled', status: 'running', settled: true }),
    child({ threadId: 'other', status: 'running', parentThreadId: 'other-lead' }),
  ], 'lead-1');
  assert.deepEqual(helpers.map(h => [h.title, h.kind]), [['Read report', 'subagent'], ['Review', 'subagent']]);
  assert.match(helpers[0].id, /^[a-f0-9]{32}$/);
});
test('T3 list pages and detail detects pending input; unreadable is unknown', async t => {
  const child = thread({ threadId: 'child', parentThreadId: 'lead-1', relationshipToParent: 'subagent', status: 'waiting', settled: false, pendingRequestCount: undefined });
  const f = fixture(t), fake = await fakeT3(t, f.home, { tool: (name, args) => name === 't3_thread_list'
    ? { threads: [args.cursor ? child : thread()], nextCursor: args.cursor ? null : 1 }
    : { thread: thread({ ...(args.threadId === 'child' ? child : {}), pendingRequestCount: 1 }), items: [], hasMore: false, nextPosition: null } });
  const threads = await observeThreads(fake.client, ['lead-1']);
  assert.equal(threads?.length, 2); assert.equal(threads?.[0].pendingRequestCount, 1);
  assert.equal(threadHelpers(threads!, 'lead-1').length, 1);
  fake.down(true); assert.equal(await observeThreads(fake.client, ['lead-1']), undefined);
});
test('positions survive link restart, read only newer messages, atomic private mapping has no prose', async t => {
  const f = fixture(t), positions = new Positions(f.home); positions.set('lead-1', 12);
  const restored = new Positions(f.home); assert.equal(restored.get('lead-1'), 12);
  const fake = await fakeT3(t, f.home, { tool: (_name, args) => ({ thread: thread(), items: args.afterPosition === 12 ? [{ position: 13, type: 'assistant_message', text: 'new', runId: 'run-1' }] : [], hasMore: false, nextPosition: 13 }) });
  const result = await readMessages(fake.client, 'lead-1', restored.get('lead-1'));
  assert.deepEqual(result.items.map(i => i.text), ['new']); restored.set('lead-1', result.position);
  assert.deepEqual(JSON.parse(readFileSync(restored.file, 'utf8')), { version: 1, positions: { 'lead-1': 13 }, cursors: {}, pending: [], replies: {} });
  assert.equal(statSync(restored.file).mode & 0o777, 0o600);
  assert.throws(() => restored.set('lead-1', 11), /backwards/);
});
test('T3 hands, work labels and helpers belong to individual leads; identities and paths stay on the Mac', async t => {
  const f = fixture(t), worktree = path.join(f.home, 'worktree'), workerTree = path.join(f.home, 'worker-tree');
  mkdirSync(worktree); mkdirSync(workerTree);
  f.registry({ One: { path: f.project, transport: 't3', t3ThreadId: 'lead-1', t3ProjectId: 'project-1', leadSessionId: 'old-app', departmentLeads: [
    { department: 'Marketing', title: 'Marketing lead', t3ThreadId: 'dept-1' }, { department: 'Design', title: 'Design lead', t3ThreadId: 'design-1' },
  ] } }, { transport: 't3', t3ThreadId: 'cofounder-1' });
  assert.equal(resolveTarget(f.config, { project: 'One' }).t3ThreadId, 'lead-1');
  assert.equal(resolveTarget(f.config, { project: 'One', department: 0 }).t3ThreadId, 'dept-1');
  assert.equal(resolveTarget(f.config, { cofounder: true }).t3ThreadId, 'cofounder-1');
  const runs = path.join(f.stateDirectory, 'runs'); mkdirSync(runs, { recursive: true });
  for (const [pid, folder, lead, title] of [[10, worktree, undefined, 'Worktree helper'], [11, workerTree, 'dept-1', 'Thread helper'], [12, f.project, undefined, 'Project helper']]) {
    writeFileSync(path.join(runs, `${pid}-ffff.json`), JSON.stringify({ schema: 1, pid, folder, lead, title, kind: 'worker', provider: 'codex' }));
  }
  const dept = thread({ threadId: 'dept-1', worktreePath: worktree, status: 'waiting', settled: false, pendingRequestCount: 2 });
  const main = thread({ status: 'running', settled: false });
  const threads = [main, dept, thread({ threadId: 'cofounder-1', status: 'waiting', settled: false, pendingRequestCount: 1 })];
  const observe = () => macSnapshot(f.config, { run: async (_bin, args) => args[0] === 'rev-parse' ? f.project : `worktree ${f.project}\0worktree ${worktree}\0worktree ${workerTree}\0`, isAlive: () => true, t3: async () => threads });
  const snapshot = await observe();
  assert.equal(snapshot.projects[0].project.leadStatus?.status, 'busy');
  assert.equal(snapshot.projects[0].project.leadStatus?.transport, 't3');
  assert.equal(snapshot.projects[0].project.departmentLeads[0].leadStatus?.active, false);
  assert.equal(snapshot.projects[0].project.departmentLeads[0].leadStatus?.transport, 't3');
  assert.equal(snapshot.cofounder?.transport, 't3');
  assert.equal(snapshot.projects[0].project.needs, undefined);
  assert.equal(snapshot.projects[0].project.departmentLeads[0].needs?.open, 2);
  assert.equal(snapshot.cofounderNeeds?.open, 1);
  for (const id of ['lead-1', 'dept-1', 'cofounder-1', 'project-1', 'old-app', f.home]) assert.ok(!JSON.stringify(snapshot).includes(id));
  const activity = { schema: 1 as const, event: 'PreToolUse', sessionId: 'ephemeral', cwd: worktree, summary: 'Edit hero.tsx' };
  assert.deepEqual(activityTarget(f.config, activity), { project: 'One', department: 0 });
  assert.deepEqual(activityTarget(f.config, { ...activity, cwd: f.project }), { project: 'One' });
  assert.deepEqual(activityTarget(f.config, { ...activity, cwd: workerTree, appSession: 'dept-1' }), { project: 'One', department: 0 });
  assert.deepEqual(activityTarget(f.config, { ...activity, cwd: undefined, appSession: 'cofounder-1' }), { cofounder: true });
  const office = activityOffice(f.home); t.after(office.close); office.admit();
  office.link.frame({ ...snapshot, computerId: 'test-mac' });
  const live = new LiveActivity(e => activityTarget(f.config, e), frame => office.link.frame(frame)); t.after(() => live.close());
  live.activity(activity);
  const [cofounder, ceo, marketing, design] = office.hqView()?.leads ?? [];
  assert.deepEqual([cofounder, ceo, marketing, design].map(l => l.needsYou), [true, false, true, false]);
  assert.deepEqual(ceo.helpers?.map(h => h.title), ['Project helper']); assert.equal(ceo.doing, undefined);
  assert.deepEqual(marketing.helpers?.map(h => h.title).sort(), ['Thread helper', 'Worktree helper']); assert.equal(marketing.doing, 'editing hero.tsx');
  assert.deepEqual(office.hqView('manager')?.projects[0].departmentLeads[0].needs?.items, []);
  assert.deepEqual(office.hqView('manager')?.leads?.[0].needs?.items, []);
  main.pendingRequestCount = 1;
  writeFileSync(path.join(f.stateDirectory, 'needs.json'), JSON.stringify({ schema: 1, generatedAt: main.updatedAt, staleAfterHours: 24, projects: { One: { path: f.project, open: 3, items: ['Review the brief'] } } }));
  assert.equal((await observe()).projects[0].project.needs?.open, 4);
  threads.push(thread({ threadId: 'design-1', worktreePath: worktree })); await observe();
  assert.equal(activityTarget(f.config, activity), undefined, 'shared worktree alone cannot identify a lead');
  assert.deepEqual(activityTarget(f.config, { ...activity, appSession: 'dept-1' }), { project: 'One', department: 0 });
  writeFileSync(f.config.projectsFile, JSON.stringify({ projects: { One: { path: f.project, transport: 't3', t3ThreadId: 'lead-1', office: 'hidden' } } }));
  assert.equal(activityTarget(f.config, { schema: 1, event: 'Stop', sessionId: 'ephemeral', cwd: worktree }), undefined);
});

test('live T3 helpers reach the office, combine with hook tool lines, and clear after a switch', async t => {
  const { T3Live } = await import('../src/server/link/t3/live.js');
  const { Clock } = await import('./support/link-talk.js');
  const f = fixture(t), frames: any[] = [], clock = new Clock();
  f.registry({ One: { path: f.project, transport: 't3', t3ThreadId: 'lead-1' } });
  const live = new T3Live(f.config, frame => frames.push(frame), clock, async () => [thread(), thread({ threadId: 'child-1', parentThreadId: 'lead-1', relationshipToParent: 'subagent', title: 'Review', status: 'running', settled: false })]);
  t.after(() => live.close()); await live.poll();
  assert.equal(frames.at(-1).helpers[0].title, 'Review');
  live.activity({ t: 'hq.activity', target: { project: 'One' }, doing: 'reading README.md', helpers: [] });
  assert.equal(frames.at(-1).helpers.length, 1); assert.equal(frames.at(-1).doing, 'reading README.md');
  assert.ok(!JSON.stringify(frames).includes('child-1'));
  f.registry({ One: { path: f.project } }); await live.poll();
  assert.deepEqual(frames.at(-1).helpers, []);
});
