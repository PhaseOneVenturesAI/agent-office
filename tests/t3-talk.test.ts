import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { Clock, fixture, frame } from './support/link-talk.js';
import { fakeT3, thread } from './support/t3.js';
import { T3Client } from '../src/server/link/t3/client.js';
import { T3Talk } from '../src/server/link/t3/talk.js';
import { Positions } from '../src/server/link/t3/positions.js';
import { LeadTalk } from '../src/server/link/talk.js';

async function setup(t: any, sse = false, noEvents = false) {
  const f = fixture(t), clock = new Clock(), sent: any[] = [], runs = new Map<string, string>(), items: any[] = [];
  let settled = false, needs = false, truncated = false, cursor = 0, online = true;
  const events: Record<string, any[]> = { 'thread.run_settled': [], 'thread.needs_input': [] }, notifications: any[] = [];
  const fake = await fakeT3(t, f.home, { sse, notifications: () => notifications.splice(0), tool: (name, args) => {
    if (name === 't3_thread_send') { if (!runs.has(args.clientRequestId)) runs.set(args.clientRequestId, `run-${runs.size + 1}`); return { runId: runs.get(args.clientRequestId) }; }
    if (name === 't3_thread_list') return { threads: [thread()], nextCursor: null };
    if (name === 't3_thread_read') return { thread: thread({ settled, latestRunId: 'run-1', pendingRequestCount: needs ? 1 : 0 }),
      recentRuns: [...runs.values()].map(runId => ({ runId, status: settled ? 'completed' : 'running' })),
      items: items.filter(i => i.position > args.afterPosition), hasMore: false, nextPosition: null };
    throw Error(name);
  }, rpc: (method, args) => {
    if (noEvents) throw Error('Method not found: events/poll');
    assert.equal(method, 'events/poll');
    return { events: events[args.name].splice(0), cursor: `cursor-${++cursor}`, truncated, hasMore: false };
  } });
  const emit = (f: any) => { if (!online) return false; sent.push(f); return true; };
  const talk = new T3Talk(f.home, emit, clock, fake.client); t.after(() => talk.close());
  const add = (text: string, patch = {}) => items.push({ position: items.length, runId: 'run-1', type: 'assistant_message', createdBy: 'agent', text, status: 'completed', ...patch });
  return { ...f, fake, clock, talk, sent, runs, items, events, notifications, add, emit,
    settled(v = true) { settled = v; }, needs(v = true) { needs = v; }, truncated(v = true) { truncated = v; }, online(v: boolean) { online = v; } };
}
test('send uses contract message, auto and office id; exact assistant and run matching, capped reply', async t => {
  const f = await setup(t), turn = frame();
  f.add('before', { runId: 'earlier' });
  await f.talk.receive(turn, 'lead-1');
  const args = f.fake.calls.find(c => c.body.params?.name === 't3_thread_send')!.body.params.arguments;
  assert.deepEqual(args, { threadId: 'lead-1', message: `[From Jonathan in the office]\n(Answer here; your reply goes back to the office automatically. Don't use SendMessage for it.)\n\nReply with pong`, mode: 'auto', clientRequestId: turn.id });
  assert.equal(f.sent.at(-1).path, 't3');
  const saved = new Positions(f.home);
  assert.deepEqual(saved.pending.get(turn.id), { officeId: turn.id, threadId: 'lead-1', runId: 'run-1', afterPosition: 0, message: args.message, sentAt: 0 });
  f.add('other run', { runId: 'unrelated' }); f.add('reasoning', { type: 'reasoning' }); f.add('user', { createdBy: 'user' });
  f.add('pong'); f.add('x'.repeat(4500)); f.settled(); await f.talk.poll();
  assert.equal(f.sent.at(-1).text, ('pong\n\n' + 'x'.repeat(4500)).slice(0, 4000));
  assert.equal(f.sent.filter(x => x.t === 'lead.reply').length, 1);
  assert.equal(new Positions(f.home).get('lead-1'), 5);
  assert.equal(statSync(saved.file).mode & 0o777, 0o600);
});
test('T3 restart resends the same clientRequestId, auto wakes it, only one run exists', async t => {
  const f = await setup(t), turn = frame(); await f.talk.receive(turn, 'lead-1'); await f.talk.poll();
  const before = f.fake.calls.filter(c => c.body.params?.name === 't3_thread_send').length;
  f.fake.restart(); await f.talk.poll(); await f.talk.poll();
  const sends = f.fake.calls.filter(c => c.body.params?.name === 't3_thread_send').slice(before);
  assert.equal(sends.length, 1); assert.equal(sends[0].body.params.arguments.clientRequestId, turn.id);
  assert.equal(sends[0].body.params.arguments.mode, 'auto'); assert.equal(f.runs.size, 1);
});
test('link restart restores pending, cursors and position and mirrors only its completed run', async t => {
  const f = await setup(t), turn = frame(); await f.talk.receive(turn, 'lead-1');
  f.add('partial'); await f.talk.poll(); await f.talk.close();
  const saved = JSON.parse(readFileSync(new Positions(f.home).file, 'utf8'));
  assert.ok(saved.cursors['thread.run_settled']); assert.equal(saved.positions['lead-1'], 0);
  f.items[0].text = 'complete pong'; f.add('other', { runId: 'out-of-office' }); f.settled();
  const restored = new T3Talk(f.home, f.emit, f.clock, new T3Client(f.home, f.fake.endpoint)); t.after(() => restored.close());
  await restored.poll();
  assert.equal(f.sent.at(-1).text, 'complete pong'); assert.equal(new Positions(f.home).pending.size, 0);
  const sends = f.fake.calls.filter(c => c.body.params?.name === 't3_thread_send');
  assert.equal(sends.length, 2, 'first poll replayed the unsettled run, restart found it settled');
});
test('event truncation and active notification reconcile from stored position; needs-input retains pending', async t => {
  const f = await setup(t, true), turn = frame(); await f.talk.receive(turn, 'lead-1'); await f.talk.poll();
  f.events['thread.needs_input'].push({ params: { data: { threadId: 'lead-1' } } });
  await f.talk.poll(); assert.equal(f.sent.at(-1).state, 'working'); assert.equal(f.sent.at(-1).error, 'Needs your answer in T3');
  assert.equal(new Positions(f.home).pending.size, 1);
  f.add('first'); f.truncated(); await f.talk.poll();
  assert.equal(new Positions(f.home).get('lead-1'), 0);
  f.truncated(false); f.add('pong'); f.settled();
  f.notifications.push({ jsonrpc: '2.0', method: 'notifications/events/active', params: { truncated: true } });
  await f.talk.poll(); assert.equal(f.sent.at(-1).text, 'first\n\npong');
  assert.ok(f.fake.calls.some(c => c.body.params?.arguments?.afterPosition === 0));
});
test('run_settled events filter by thread and run; ordinary polling is 3s pending, 30s idle', async t => {
  const f = await setup(t), turn = frame(); await f.talk.receive(turn, 'lead-1'); await f.talk.poll();
  assert.equal([...f.clock.timers.values()][0].at, 3000);
  f.add('pong');
  f.events['thread.run_settled'].push({ data: { threadId: 'other-thread', runId: 'run-1' } }, { data: { threadId: 'lead-1', runId: 'other-run' } });
  await f.talk.poll(); assert.equal(f.sent.some(x => x.t === 'lead.reply'), false);
  f.events['thread.run_settled'].push({ data: { threadId: 'lead-1', runId: 'run-1' } });
  await f.talk.poll(); assert.equal(f.sent.at(-1).text, 'pong');
  assert.equal([...f.clock.timers.values()][0].at, 30000);
});
test('31 minute expiry works even when T3 is down; offline office retains the failure', async t => {
  const f = await setup(t), turn = frame(); await f.talk.receive(turn, 'lead-1');
  f.fake.down(true); f.clock.time = 31 * 60_000 - 1; await f.talk.poll();
  assert.equal(new Positions(f.home).pending.size, 1);
  f.clock.time++; f.online(false); await f.talk.poll(); assert.equal(new Positions(f.home).pending.size, 1);
  f.online(true); await f.talk.poll(); assert.equal(f.sent.at(-1).error, 'No reply yet; check the lead in T3');
  assert.equal(new Positions(f.home).pending.size, 0);
});
test('settled reply survives office disconnection and another link restart', async t => {
  const f = await setup(t), turn = frame(); await f.talk.receive(turn, 'lead-1');
  f.online(false); f.add('pong'); f.settled(); await f.talk.poll(); await f.talk.close();
  assert.equal(new Positions(f.home).replies.get(turn.id), 'pong');
  f.online(true); f.fake.down(true);
  const restarted = new T3Talk(f.home, f.emit, f.clock, f.fake.client); t.after(() => restarted.close());
  await restarted.poll(); assert.equal(f.sent.at(-1).text, 'pong'); assert.equal(new Positions(f.home).pending.size, 0);
});
test('department and Cofounder send via T3 without app lookup', async t => {
  const f = await setup(t);
  f.registry({ One: { path: f.project, transport: 't3', t3ThreadId: 'main', departmentLeads: [{ department: 'Marketing', title: 'Marketing lead', t3ThreadId: 'dept' }] } }, { transport: 't3', t3ThreadId: 'cofounder' });
  const talk = new LeadTalk(f.config, f.emit, { platform: 'darwin', t3Client: f.fake.client, live: () => assert.fail('app lookup') });
  t.after(() => talk.close());
  talk.receive({ ...frame(), target: { project: 'One', department: 0 } });
  talk.receive({ ...frame(), target: { cofounder: true }, from: 'Ivan (held, passed on by Jonathan)' });
  for (let i = 0; i < 100 && f.sent.length < 2; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(f.fake.calls.filter(c => c.body.params?.name === 't3_thread_send').map(c => c.body.params.arguments.threadId), ['dept', 'cofounder']);
  assert.match(f.fake.calls.at(-1)!.body.params.arguments.message, /^\[From Ivan \(held, passed on by Jonathan\) in the office\]/);
});

test('restart replay updates a changed run id; crash before send response reuses the office id', async t => {
  const f = await setup(t), turn = frame(); await f.talk.receive(turn, 'lead-1');
  f.runs.set(turn.id, 'run-recovered'); await f.talk.poll();
  assert.equal(new Positions(f.home).pending.get(turn.id)?.runId, 'run-recovered');
  await f.talk.close();
  const journal = new Positions(f.home); journal.pending.get(turn.id)!.runId = null; journal.save();
  const restarted = new T3Talk(f.home, f.emit, f.clock, f.fake.client); t.after(() => restarted.close());
  await restarted.poll();
  assert.equal(new Positions(f.home).pending.get(turn.id)?.runId, 'run-recovered'); assert.equal(f.runs.size, 1);
});

test('slow list fallback reconciles without events after sixty seconds', async t => {
  const f = await setup(t), turn = frame(); await f.talk.receive(turn, 'lead-1'); await f.talk.poll();
  f.add('pong'); f.settled(); f.clock.time = 59999; await f.talk.poll();
  assert.equal(f.sent.some(x => x.t === 'lead.reply'), false);
  f.clock.time = 60000; await f.talk.poll(); assert.equal(f.sent.at(-1).text, 'pong');
});

test('T3 0.1.13 has no events/*: pending threads are read directly each cycle, no re-sends, and events are retried later', async t => {
  const f = await setup(t, false, true), turn = frame();
  await f.talk.receive(turn, 'lead-1');
  const sends = () => f.fake.calls.filter(c => c.body.params?.name === 't3_thread_send').length;
  await f.talk.poll(); const afterStart = sends(); // the one start-up replay reuses the same clientRequestId
  await f.talk.poll(); await f.talk.poll(); f.clock.advance?.(0);
  assert.equal(sends(), afterStart, 'an unsupported events method is not treated as a lost connection');
  assert.ok(f.fake.calls.every(c => c.body.params?.name !== 't3_thread_send' || c.body.params.arguments.clientRequestId === turn.id));
  f.add('pong'); f.settled(); await f.talk.poll();
  assert.equal(f.sent.filter(x => x.t === 'lead.reply').at(-1)?.text, 'pong');
  assert.equal(sends(), afterStart);
});
