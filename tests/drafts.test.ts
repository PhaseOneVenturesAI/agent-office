import { legacyDraft } from './support/legacy-draft.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Building } from '../src/server/building.js';
import { Drafts } from '../src/server/drafts/index.js';
import { Nodes } from '../src/server/nodes.js';
import { OwnerAppearance } from '../src/server/hq/owner-appearance.js';
import { floorHelpers } from '../src/server/office/floors.js';
import { messaging } from '../src/server/office/messaging.js';
import { onConnection } from '../src/server/ws/connection.js';
import { floorHandlers } from '../src/server/ws/handlers/floors.js';
import { dispatch } from '../src/server/ws/dispatch.js';
import { floorParam } from '../src/server/http/routes/files.js';
import type { Ctx } from '../src/server/office/context.js';

function socket() {
  const events = new Map<string, Function[]>();
  return { readyState: 1, bufferedAmount: 0, sent: [] as any[],
    on(e: string, fn: Function) { events.set(e, [...events.get(e) ?? [], fn]); },
    send(raw: string) { this.sent.push(JSON.parse(raw)); },
    frame(frame: unknown) { for (const fn of events.get('message') ?? []) fn(Buffer.from(JSON.stringify(frame))); },
    close() { this.readyState = 3; for (const fn of events.get('close') ?? []) fn(); },
  };
}
function fixture(t: any, enabled = true) {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-drafts-'));
  const building = new Building(dir, dir);
  const names: Record<string, string> = { alice: 'Alice', bob: 'Bob', carol: 'Carol' };
  const drafts = new Drafts(dir, enabled, id => names[id], building);
  const ctx = { building, drafts, floors: new Map(), clients: new Map(), accounts: { get: (id: string) => names[id] ? { id, name: names[id] } : undefined, seen() {} },
    meOf: (id: string) => ({ admin: id !== 'alice' }),
    goToFloor(c: any, f: any) { c.peer.floor = f.id; },
    toLobby(c: any) { delete c.peer.floor; }, pumpQueues() {},
  } as unknown as Ctx;
  Object.assign(ctx, messaging(ctx), floorHelpers(ctx));
  const nodes = new Nodes(dir, () => {});
  ctx.nodes = nodes;
  ctx.ownerAppearance = new OwnerAppearance(dir);
  ctx.openFloor = (def) => {
    const f: any = { id: def.id, def, info: () => ({ id: def.id, name: def.name }), shutdown: async () => {}, arrived() {}, workers: { wakeAll() {} } };
    ctx.floors.set(f.id, f); return f;
  };
  const client = (accountId?: string) => {
    const ws = socket(), c = { id: String(ctx.clients.size), accountId, ws, peer: { id: String(ctx.clients.size), name: accountId ?? 'Alice' } } as any;
    ctx.clients.set(c.id, c); return c;
  };
  t.after(() => { ctx.cancelFloorsChanged(); nodes.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, building, drafts, ctx, nodes, client, names };
}

test('floor lists and throttled updates are per account; other admins cannot ride, remove, or fetch a draft', async t => {
  const f = fixture(t), alice = f.client('alice'), bob = f.client('bob'), guest = f.client();
  const def = legacyDraft(f.drafts, f.building, f.dir, 'Hidden project', 'alice'); f.ctx.openFloor(def);
  f.ctx.floorsChanged(); f.ctx.floorsChanged();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(alice.ws.sent.filter((m: any) => m.t === 'floors').length, 1);
  assert.equal(alice.ws.sent[0].floors[0].draft, true);
  for (const c of [bob, guest]) {
    assert.deepEqual(c.ws.sent[0].floors, []);
    assert.equal(f.ctx.arrivalFloor(def.id, c), undefined);
    floorHandlers['floor.go'](f.ctx, c, { t: 'floor.go', floor: def.id });
    floorHandlers['floor.remove'](f.ctx, c, { t: 'floor.remove', floor: def.id });
    assert.ok(c.ws.sent.slice(-2).every((m: any) => m.text === 'No such floor'));
    assert.equal(floorParam(f.ctx, new URL('http://office/api/docs?floor=' + def.id), { account: c.accountId ? { id: c.accountId } : undefined } as any), undefined);
  }
  f.ctx.floorsChanged(); await new Promise(r => setTimeout(r, 300));
  assert.equal(alice.ws.sent.filter((m: any) => m.t === 'floors').length, 1, 'unchanged lists are not sent again');
  const another = legacyDraft(f.drafts, f.building, f.dir, 'Another secret', 'alice'); f.ctx.openFloor(another);
  f.ctx.floorsChanged(); await new Promise(r => setTimeout(r, 300));
  assert.equal(bob.ws.sent.filter((m: any) => m.t === 'floors').length, 1, 'private changes do not notify other accounts');
  await f.ctx.closeFloor(f.ctx.floors.get(def.id)!, 'Alice');
  assert.doesNotMatch(JSON.stringify(bob.ws.sent), /Hidden project|draft-hidden/);
});

test('welcome and URL arrival never expose a private floor or another person’s private location', t => {
  const f = fixture(t), def = legacyDraft(f.drafts, f.building, f.dir, 'Secret floor', 'alice'); f.ctx.openFloor(def);
  const alice = f.client('alice'); alice.peer.floor = def.id; alice.peer.doing = 'Private design';
  // No floor for Bob: the real connection path builds its empty floor view and welcome.
  const state = () => ({});
  Object.assign(f.ctx, { cfg: {}, chat: { recent: () => [] }, maps: { pick() {}, reload: () => false, state }, team: {}, upgrader: { state },
    ledger: { state }, webhook: { state }, machine: { state }, sky: { state: {} }, themes: { state }, prompts: { state }, leaveOnMerge: { state },
    signins: { state, look: async () => {} }, accountsChanged() {}, limitsOf: () => ({ state: {}, refresh() {} }),
    servicesState: state, deploys: { state }, hygiene: { state }, costwall: { state }, highScores: { top: () => [] }, arcade: { state },
  });
  const ws = socket();
  onConnection(f.ctx, ws as any, new URL('http://office/ws?floor=' + def.id), { account: { id: 'bob', name: 'Bob' } } as any);
  const welcome = ws.sent.find(m => m.t === 'welcome');
  assert.equal(welcome.floor, null); assert.deepEqual(welcome.floors, []);
  assert.equal(welcome.drafts.here, undefined); assert.equal(welcome.peers[0].floor, undefined);
  assert.doesNotMatch(JSON.stringify(ws.sent), /Secret floor|draft-secret|Private design/);
  f.ctx.broadcast({ t: 'peer.update', peer: alice.peer });
  assert.equal(ws.sent.at(-1).peer.floor, undefined);
});

test('legacy draft ownership stays private and server execution stays closed', t => {
  const f = fixture(t), alice = f.client('alice'), bob = f.client('bob');
  const def = legacyDraft(f.drafts, f.building, f.dir, 'Secret', 'alice');
  f.ctx.openFloor(def); alice.peer.floor = def.id;
  const reloaded = new Drafts(f.dir, true, id => f.names[id], f.building);
  assert.equal(reloaded.state(def.id, 'alice').here?.name, 'Secret');
  assert.equal(reloaded.state(def.id, 'bob').here, undefined);
  for (const type of ['worker.spawn', 'station.prompt', 'queue.add', 'queue.retry', 'queue.limit', 'meeting.start']) {
    dispatch(f.ctx, alice, { t: type } as any);
    assert.match(alice.ws.sent.at(-1).text, /runs on your computer/);
  }
  assert.doesNotMatch(JSON.stringify(bob.ws.sent), /Secret/);
});

test('Building opens a real draft Floor with idle server agents; disabled restarts leave it closed', async t => {
  const f = fixture(t), def = legacyDraft(f.drafts, f.building, f.dir, 'Real draft', 'alice');
  Object.assign(f.ctx, { cfg: { dataDir: f.dir, agentCmd: '/usr/bin/false', agentArgs: [] },
    ledger: {}, machine: { room: () => 0 }, prompts: {}, maps: { plan: () => ({}) }, signins: {}, leaveOnMerge: { on: false } });
  const { openFloors } = await import('../src/server/office/floors.js');
  await openFloors(f.ctx, 0);
  const floor = f.ctx.floors.get(def.id)!;
  t.after(() => floor?.shutdown());
  assert.ok(floor); assert.equal(floor.def.draft, true); assert.equal(floor.project.branch, undefined);
  assert.deepEqual(floor.workers.list(), []); assert.deepEqual(floor.queue.state().tasks, []);
  assert.equal(floor.github.issues.fetchedAt, 0); assert.equal(floor.github.pulls.fetchedAt, 0);
  await floor.shutdown(); f.ctx.floors.clear();
  f.ctx.drafts = new Drafts(f.dir, false, x => f.names[x], f.building);
  await openFloors(f.ctx, 0);
  assert.equal(f.ctx.floors.size, 0);
});


test('removing a public floor chooses only a visible destination, even with a draft first in the building', async t => {
  const f = fixture(t), alice = f.client('alice'), bob = f.client('bob');
  const draft = legacyDraft(f.drafts, f.building, f.dir, 'Secret destination', 'alice'); f.ctx.openFloor(draft);
  const publicDef = { ...draft, id: 'public', name: 'Public project', draft: undefined };
  const publicFloor = f.ctx.openFloor(f.building.addLocal({ ...publicDef, dir: path.join(f.dir, 'public') }))!;
  bob.peer.floor = publicFloor.id; alice.peer.floor = draft.id;
  await f.ctx.closeFloor(publicFloor, 'Bob');
  assert.equal(bob.peer.floor, undefined);
  assert.equal(alice.peer.floor, draft.id);
  assert.doesNotMatch(JSON.stringify(bob.ws.sent), /Secret destination|draft-secret/);
});
