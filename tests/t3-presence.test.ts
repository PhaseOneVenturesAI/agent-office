import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fixture } from './support/link-talk.js';
import { fakeT3, thread } from './support/t3.js';
import { observeThreads, threadHelpers, threadNeeds, threadStatus } from '../src/server/link/t3/presence.js';
import { Positions } from '../src/server/link/t3/positions.js';
import { readMessages } from '../src/server/link/t3/threads.js';
import { macSnapshot } from '../src/server/hq/local/snapshot.js';
import { resolveTarget } from '../src/server/link/targets.js';
import { activityTarget } from '../src/server/link/live-targets.js';
import { rememberRoots } from '../src/server/link/t3/activity.js';

test('T3 running, idle, needs-input and unreadable map correctly; child helper names and ids are cleaned', () => {
  assert.equal(threadStatus(thread({ status: 'running', settled: false })).status, 'busy');
  assert.equal(threadStatus(thread()).status, 'idle');
  assert.equal(threadStatus(thread({ pendingRequestCount: 1 })).status, 'busy');
  assert.equal(threadStatus(undefined).status, 'unknown');
  const helpers = threadHelpers([thread({ threadId: 'child', parentThreadId: 'lead-1', relationshipToParent: 'fork', title: 'Read /private/secrets report' }), thread({ threadId: 'other' })], 'lead-1');
  assert.deepEqual(helpers.map(h => [h.title, h.kind]), [['Read report', 'subagent']]);
  assert.match(helpers[0].id, /^[a-f0-9]{32}$/);
  assert.deepEqual(threadNeeds([thread({ pendingRequestCount: 2 })])?.items, ['Needs your answer in T3']);
});
test('T3 list pages and detail detects pending input; unreadable is unknown', async t => {
  const f = fixture(t), fake = await fakeT3(t, f.home, { tool: (name, args) => name === 't3_thread_list'
    ? { threads: [thread({ threadId: args.cursor ? 'child' : 'lead-1' })], nextCursor: args.cursor ? null : 1 }
    : { thread: thread({ pendingRequestCount: 1 }), items: [], hasMore: false, nextPosition: null } });
  const threads = await observeThreads(fake.client, ['lead-1']);
  assert.equal(threads?.length, 2); assert.equal(threads?.[0].pendingRequestCount, 1);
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
test('T3 registry ids stay on Mac, snapshot uses T3, cwd and verified worktrees match without sessions', async t => {
  const f = fixture(t), worktree = path.join(f.home, 'worktree'); mkdirSync(worktree);
  f.registry({ One: { path: f.project, transport: 't3', t3ThreadId: 'lead-1', t3ProjectId: 'project-1', leadSessionId: 'old-app', departmentLeads: [{ department: 'Marketing', title: 'Marketing lead', t3ThreadId: 'dept-1' }] } }, { transport: 't3', t3ThreadId: 'cofounder-1' });
  assert.equal(resolveTarget(f.config, { project: 'One' }).t3ThreadId, 'lead-1');
  assert.equal(resolveTarget(f.config, { project: 'One', department: 0 }).t3ThreadId, 'dept-1');
  assert.equal(resolveTarget(f.config, { cofounder: true }).t3ThreadId, 'cofounder-1');
  const snapshot = await macSnapshot(f.config, { run: async (_bin, args) => args[0] === 'rev-parse' ? f.project : `worktree ${f.project}\0worktree ${worktree}\0`, isAlive: () => { throw Error('must not read app sessions'); }, t3: async () => [thread({ pendingRequestCount: 1 })] });
  assert.equal(snapshot.projects[0].project.leadStatus?.status, 'busy');
  assert.equal(snapshot.projects[0].project.departmentLeads[0].leadStatus?.status, 'unknown');
  assert.equal(snapshot.projects[0].project.needs?.items[0], 'Needs your answer in T3');
  for (const id of ['lead-1', 'dept-1', 'cofounder-1', 'project-1', 'old-app']) assert.ok(!JSON.stringify(snapshot).includes(id));
  rememberRoots(f.home, f.project, [f.project, worktree]);
  assert.deepEqual(activityTarget(f.config, { schema: 1, event: 'PreToolUse', sessionId: 'ephemeral', cwd: worktree }, () => { throw Error('no sessions'); }), { project: 'One' });
  writeFileSync(f.config.projectsFile, JSON.stringify({ projects: { One: { path: f.project, transport: 't3', t3ThreadId: 'lead-1', office: 'hidden' } } }));
  assert.equal(activityTarget(f.config, { schema: 1, event: 'Stop', sessionId: 'ephemeral', cwd: worktree }), undefined);
});

test('live T3 helpers reach the office, combine with hook tool lines, and clear after a switch', async t => {
  const { T3Live } = await import('../src/server/link/t3/live.js');
  const { Clock } = await import('./support/link-talk.js');
  const f = fixture(t), frames: any[] = [], clock = new Clock();
  f.registry({ One: { path: f.project, transport: 't3', t3ThreadId: 'lead-1' } });
  const live = new T3Live(f.config, frame => frames.push(frame), clock, async () => [thread(), thread({ threadId: 'child-1', parentThreadId: 'lead-1', relationshipToParent: 'subagent', title: 'Review' })]);
  t.after(() => live.close()); await live.poll();
  assert.equal(frames.at(-1).helpers[0].title, 'Review');
  live.activity({ t: 'hq.activity', target: { project: 'One' }, doing: 'reading README.md', helpers: [] });
  assert.equal(frames.at(-1).helpers.length, 1); assert.equal(frames.at(-1).doing, 'reading README.md');
  assert.ok(!JSON.stringify(frames).includes('child-1'));
  f.registry({ One: { path: f.project } }); await live.poll();
  assert.deepEqual(frames.at(-1).helpers, []);
});

test('T3 0.1.13 reports a finished run as completed with settled false: that is idle, not unknown', async () => {
  const { threadStatus } = await import('../src/server/link/t3/presence.js');
  const base = { threadId: 'l', projectId: 'p', title: 'Lead', itemCount: 1, updatedAt: new Date().toISOString(), pendingRequestCount: 0 };
  assert.equal(threadStatus({ ...base, status: 'completed', settled: false } as any).status, 'idle');
  assert.equal(threadStatus({ ...base, status: 'running', settled: false } as any).status, 'busy');
  assert.equal(threadStatus({ ...base, status: 'mystery', settled: false } as any).status, 'unknown');
});
