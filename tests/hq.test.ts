import { HQMac } from '../src/server/hq/mac.js';
import { talkView } from '../src/server/hq/talk-views.js';
import type { HQProject } from '../src/shared/protocol/hq.js';
import { publicProjects } from '../src/shared/protocol/hq.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, statSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { Building } from '../src/server/building.js';
import { HQ } from '../src/server/hq/index.js';
import { hqView, hqChanged } from '../src/server/hq/views.js';
import { snapshot } from '../src/server/hq/snapshot.js';
import { cleanProjects } from '../src/shared/protocol/hq.js';
import { Nodes } from '../src/server/nodes.js';
import { OwnerAppearance } from '../src/server/hq/owner-appearance.js';
import { Drafts } from '../src/server/drafts/index.js';
import { floorHelpers } from '../src/server/office/floors.js';
import { messaging } from '../src/server/office/messaging.js';
import { dispatch } from '../src/server/ws/dispatch.js';
import { floorParam } from '../src/server/http/routes/files.js';
import { socket } from './support/draft-board.js';
import type { Ctx } from '../src/server/office/context.js';
function fixture(t: any, owner: string | undefined = ' ALICE ') {
  const base = path.join(import.meta.dirname, '../.paradev/hq-tests'); mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, 'case-')), building = new Building(dir, dir);
  const names: Record<string, string> = { alice: 'Alice', bob: 'Bob', eve: 'Eve' };
  const acct = (id: string) => names[id] ? { name: names[id], email: `${id}@example.test` } : undefined;
  const hq = new HQ(dir, owner, ' bOB , Eddie ', acct, building);
  const ctx = { hq, building, floors: new Map(), clients: new Map(), accounts: { get: (id: string) => names[id] ? { id, name: names[id] } : undefined },
    meOf: () => ({ admin: true }), goToFloor(c: any, f: any) { c.peer.floor = f.id; }, toLobby(c: any) { delete c.peer.floor; }, pumpQueues() {},
    chat: { add() { throw Error('Private chat reached shared history'); } },
  } as unknown as Ctx;
  Object.assign(ctx, messaging(ctx), floorHelpers(ctx));
  const drafts = ctx.drafts = new Drafts(dir, true, id => names[id], building);
  const nodes = ctx.nodes = new Nodes(dir, () => {});
  ctx.ownerAppearance = new OwnerAppearance(dir);
  hq.mac = new HQMac(dir, hq, nodes, () => hqChanged(ctx));
  ctx.openFloor = def => { const f: any = { id: def.id, def, info: () => ({ id: def.id, name: def.name }), shutdown: async () => {} }; ctx.floors.set(f.id, f); return f; };
  for (const d of building.list()) ctx.openFloor(d);
  const client = (accountId: string) => {
    const c: any = { id: String(ctx.clients.size), accountId, ws: socket(), peer: { id: String(ctx.clients.size), name: names[accountId], color: '#ffffff' } };
    ctx.clients.set(c.id, c); return c;
  };
  const normal = building.addLocal({ id: 'normal', dir, name: 'Normal', addedBy: 'Alice', addedAt: 1 }); ctx.openFloor(normal);
  const publish = (project: HQProject, agents: unknown[] = []) => {
    const ws = socket();
    nodes.attach(ws as any, hq.mac!.setup('alice', 'hq').token);
    ws.frame({ t: 'hello', host: 'fixture', providers: [] });
    ws.frame({ t: 'hq.hello', computerId: 'fixture-mac', computerName: 'Mac fixture' });
    ws.frame({ t: 'hq.snapshot', computerId: 'fixture-mac', observedAt: Date.now(), projects: [{ project, agents }] });
    return ws;
  };
  t.after(() => { ctx.cancelFloorsChanged(); nodes.close(); rmSync(dir, { recursive: true, force: true }); });
  return { ctx, dir, hq, drafts, building, names, client, publish };
}
test('HQ opt-in is idempotent, private after restart, mode 0600 and has no repository', t => {
  const f = fixture(t), d = f.building.list().find(d => f.hq.is(d.id))!;
  assert.equal(d.name, 'HQ'); assert.equal(d.repo, undefined); assert.equal(d.draft, undefined); assert.equal(existsSync(path.join(d.dir, '.git')), false);
  assert.equal(statSync(path.join(f.dir, 'hq.json')).mode & 0o777, 0o600);
  const reloaded = new Building(f.dir, f.dir), hq = new HQ(f.dir, 'Alice', 'Bob', id => f.names[id] ? { name: f.names[id] } : undefined, reloaded);
  assert.equal(reloaded.list().filter(d => hq.is(d.id)).length, 1);
  const off = new HQ(f.dir, undefined, 'Bob', id => f.names[id] ? { name: f.names[id] } : undefined, reloaded);
  assert.equal(off.visible(d.id, 'alice'), false); assert.equal(off.visible(d.id, 'bob'), false);
  f.ctx.hq = off; assert.equal(f.ctx.floorInfos({ accountId: 'alice' }).some(f => f.id === d.id), false);
  rmSync(path.join(f.dir, 'hq.json'));
  const lost = new HQ(f.dir, undefined, 'Bob', id => f.names[id] ? { name: f.names[id] } : undefined, reloaded);
  assert.equal(lost.visible(d.id, 'alice'), false, 'a lost record never publishes HQ');
  new HQ(f.dir, 'Alice', 'Bob', id => f.names[id] ? { name: f.names[id] } : undefined, reloaded);
  assert.equal(reloaded.list().filter(d => d.name === 'HQ').length, 1);
  const disabled = fixture(t, ''); assert.equal(existsSync(path.join(disabled.dir, 'hq.json')), false);
  assert.equal(disabled.ctx.floorInfos({ accountId: 'eve' }).length, 1);
});
test('owner and managers enter; outsiders cannot list, arrive, enter or fetch HQ; managers cannot remove it', async t => {
  const f = fixture(t), a = f.client('alice'), b = f.client('bob'), e = f.client('eve');
  for (const c of [a, b]) {
    assert.ok(f.ctx.floorInfos(c).find(f => f.id === 'hq')?.hq);
    dispatch(f.ctx, c, { t: 'floor.go', floor: 'hq' }); assert.equal(c.peer.floor, 'hq');
  }
  assert.equal(f.ctx.floorInfos(e).some(f => f.id === 'hq'), false);
  assert.equal(f.ctx.arrivalFloor('hq', e)?.id, 'normal');
  dispatch(f.ctx, e, { t: 'floor.go', floor: 'hq' }); assert.equal(e.peer.floor, undefined);
  dispatch(f.ctx, e, { t: 'floor.remove', floor: 'hq' }); assert.equal(e.ws.sent.at(-1).text, 'No such floor');
  assert.equal(floorParam(f.ctx, new URL('http://office/api/docs?floor=hq'), { account: { id: 'eve' } } as any), undefined);
  dispatch(f.ctx, b, { t: 'floor.remove', floor: 'hq' }); await Promise.resolve(); assert.ok(f.ctx.floors.has('hq'));
  for (const c of [a, b]) for (const type of ['worker.spawn', 'station.prompt', 'meeting.start', 'queue.add', 'queue.retry', 'queue.limit', 'queue.remove']) {
    const before = c.ws.sent.length; dispatch(f.ctx, c, { t: type } as any); assert.equal(c.ws.sent.length, before + 1, type); assert.match(c.ws.sent.at(-1).text, /owner’s computer/);
  }
  dispatch(f.ctx, a, { t: 'floor.remove', floor: 'hq' }); await new Promise(r => setTimeout(r, 10)); assert.equal(f.ctx.floors.has('hq'), false);
});
test('HQ office chat and positions reach HQ occupants only and never enter shared chat history', t => {
  const f = fixture(t), a = f.client('alice'), b = f.client('bob'), e = f.client('eve'), elsewhere = f.client('alice');
  a.peer.floor = b.peer.floor = 'hq'; e.peer.floor = elsewhere.peer.floor = 'normal';
  dispatch(f.ctx, a, { t: 'chat', text: 'Private HQ conversation' });
  for (const c of [a, b]) assert.equal(c.ws.sent.at(-1).name, 'Alice');
  for (const c of [e, elsewhere]) assert.equal(c.ws.sent.length, 0);
  dispatch(f.ctx, a, { t: 'move', x: 7, y: 0, z: 8, rotY: 1, moving: true });
  assert.ok(b.ws.sent.some((m: any) => m.t === 'peer.move')); assert.equal(e.ws.sent.length, 0);
  f.ctx.broadcast({ t: 'peer.update', peer: a.peer });
  assert.equal(e.ws.sent.at(-1).peer.floor, undefined); assert.equal(e.ws.sent.at(-1).peer.x, 0);
});
test('Mac snapshot cleaner whitelists project types, fields and lengths', () => {
  assert.deepEqual(cleanProjects([null, { name: 2 }, { name: 'bad', hasMainLead: 'yes', departmentLeads: [] }]), []);
  const raw = Array(20).fill({ name: 'n'.repeat(100), hasMainLead: true, path: 'SECRET', departmentLeads: Array(20).fill({ department: 'd'.repeat(70), title: 't'.repeat(90), sessionId: 'SECRET' }) });
  const now = Date.now(), s = snapshot({ projects: raw, agents: [], observedAt: now }, now)!;
  assert.equal(s.projects!.length, 12); assert.equal(s.projects![0].name.length, 60); assert.equal(s.projects![0].departmentLeads.length, 8);
  assert.equal(s.projects![0].departmentLeads[0].department.length, 40); assert.equal(s.projects![0].departmentLeads[0].title.length, 60);
  assert.doesNotMatch(JSON.stringify(s), /SECRET/);
});

test('HQ owner and managers can be named by Cloudflare email, which survives a renamed account', t => {
  const f = fixture(t), building = new Building(f.dir, f.dir);
  const accounts: Record<string, { name: string; email?: string }> = { a: { name: 'Jonathan 2', email: 'boss@example.test' }, m: { name: 'Ivanh', email: 'ivanh@example.test' }, x: { name: 'Ivanh' } };
  const hq = new HQ(f.dir, 'Boss@Example.test', 'IVANH@example.test, Eduardo@example.test', id => accounts[id], building);
  const id = building.list().find(d => hq.is(d.id))!.id;
  assert.equal(hq.owns('a'), true); assert.equal(hq.visible(id, 'm'), true);
  assert.equal(hq.visible(id, 'x'), false, 'an account that only shares the name is not let in');
  assert.equal(hq.ownerName, 'Boss', 'an email owner shows by its name, not the address');
  const named = new HQ(f.dir, 'Boss@Example.test', '', id => accounts[id], building, e => Object.values(accounts).find(a => a.email === e.toLowerCase()));
  assert.equal(named.ownerName, 'Jonathan 2', 'an email owner shows by the office name of the account it signs in as');
});

test('linked project floors use the repository or exact project name', async () => {
  const { projectFloor, projectLeads } = await import('../src/server/hq/leads.js');
  const { githubRepo } = await import('../src/server/hq/projects.js');
  const p = { name: 'Plimbo', title: 'A different display name', hasMainLead: true, departmentLeads: [] };
  const floors = [{ id: 'unrelated', name: p.title }, { id: 'repo', repo: 'Owner/Plimbo' }, { id: 'local', name: 'Plimbo' }];
  assert.equal(projectFloor({ ...p, repo: 'owner/plimbo' }, floors), 'repo');
  assert.equal(projectFloor(p, floors), 'local');
  assert.equal(projectFloor(p, floors.slice(0, 1)), undefined);
  assert.equal(githubRepo('https://user:secret@github.com/owner/plimbo.git?token=secret#secret'), 'owner/plimbo');
  for (const raw of ['https://evil.test/owner/plimbo', 'https://github.com/owner/plimbo/tree/main', 'file:///owner/plimbo', null]) assert.equal(githubRepo(raw), undefined);
  const projects = Array.from({ length: 8 }, (_, i) => ({ ...p, name: `Project ${i}` }));
  assert.equal(projectLeads(projects, [], [], true).length, 8, 'portfolio overflow leads remain reachable');
});

test('held manager messages are private; linked leads retain holding and decline privacy', async t => {
  const { sendManagerMessage, declineManagerMessage, messages } = await import('../src/server/hq/messages.js');
  const f = fixture(t), ws = f.publish({ name: 'Normal', hasMainLead: true, departmentLeads: [] });
  f.names.eddie = 'Eddie';
  const a = f.client('alice'), m = f.client('bob'), other = f.client('eddie'), e = f.client('eve');
  a.peer.floor = m.peer.floor = other.peer.floor = e.peer.floor = 'hq';
  const lead = hqView(f.ctx, f.ctx.floorOf(a), a)!.leads!.find(l => l.project === 'Normal')!;
  const visible = (c: any) => hqView(f.ctx, f.ctx.floorOf(c), c)?.leads?.find(l => l.id === lead.id)?.messages;
  const before = ws.sent.length;
  const item = sendManagerMessage(f.ctx, m, lead.id, '  Please review this idea.  ');
  assert.equal(item.text, 'Please review this idea.'); assert.equal(ws.sent.length, before, 'held send reaches no connector');
  for (const c of [a, m]) assert.equal(visible(c)?.[0].state, 'waiting');
  assert.deepEqual(visible(other), []); assert.equal(visible(e), undefined);
  assert.equal(JSON.stringify(visible(m)).includes('managerId'), false);
  for (const c of [m, other, e]) assert.throws(() => declineManagerMessage(f.ctx, c, item.id));
  for (const c of [a, e]) assert.throws(() => sendManagerMessage(f.ctx, c, lead.id, 'No'));
  assert.throws(() => sendManagerMessage(f.ctx, m, 'unrelated-lead', 'No'), /connected/);
  assert.throws(() => sendManagerMessage(f.ctx, m, lead.id, 'Too soon'), /30 seconds/);
  a.peer.floor = m.peer.floor = 'normal';
  assert.equal(talkView(f.ctx, a)!.leads.find(l => l.id === lead.id)!.messages?.[0].manager, 'Bob');
  assert.equal(talkView(f.ctx, m)!.leads.find(l => l.id === lead.id)!.messages, undefined);
  assert.throws(() => sendManagerMessage(f.ctx, m, lead.id, 'Wrong floor'), /HQ only/);
  a.peer.floor = m.peer.floor = 'hq';
  const declined = sendManagerMessage(f.ctx, other, lead.id, 'Another idea');
  const prior = ws.sent.length;
  declineManagerMessage(f.ctx, a, declined.id);
  assert.equal(ws.sent.length, prior); assert.equal(visible(other)?.find(i => i.id === declined.id)?.state, 'declined');
  assert.equal(visible(m)?.some(i => i.id === declined.id), false);
  assert.throws(() => messages(f.ctx).waiting(declined.id, 'alice'), /No waiting/);
  assert.equal(e.ws.sent.some((frame: any) => frame.t === 'hq'), false);
});

test('held queue trims and caps text, caps five waiting per manager, expires after 24 hours and discards old memory', async () => {
  const { HQMessages, MESSAGE_TTL } = await import('../src/server/hq/messages.js');
  let now = 1000;
  const queue = new HQMessages(() => now);
  const first = queue.send('owner', 'bob', 'Bob', 'lead', `  ${'a'.repeat(5000)}  `);
  assert.equal(first.text.length, 4000);
  assert.throws(() => queue.send('owner', 'bob', 'Bob', 'lead', 'next'), /30 seconds/);
  for (let i = 0; i < 4; i++) { now += 30_000; queue.send('owner', 'bob', 'Bob', 'lead', 'next'); }
  now += 30_000;
  assert.throws(() => queue.send('owner', 'bob', 'Bob', 'other-lead', 'six'), /5 waiting/);
  assert.throws(() => queue.send('owner', 'eve', 'Eve', 'lead', ' \n '), /Write/);
  assert.deepEqual(queue.visible('owner', 'other', 'lead'), []);
  assert.deepEqual(queue.visible('another-owner', 'bob', 'lead'), []);
  now = first.at + MESSAGE_TTL;
  assert.equal(queue.visible('owner', 'bob', 'lead')[0].state, 'expired');
  assert.throws(() => queue.waiting(first.id, 'owner'), /No waiting/);
  assert.doesNotThrow(() => queue.send('owner', 'bob', 'Bob', 'lead', 'room again'));
  now += 2 * MESSAGE_TTL;
  assert.deepEqual(queue.visible('owner', 'owner', 'lead'), []);
});

test('HQ live projections hide lines and matching IDs from managers/outsiders; existing merge emission rings HQ exactly once', async t => {
  const { hqFloorEmit } = await import('../src/server/hq/gong.js');
  const f = fixture(t), p = { name: 'Live project', repo: 'owner/live', hasMainLead: true, lead: 'private-session', departmentLeads: [],
    needs: { open: 2, items: ['SECRET_NEEDS'], stale: true, at: new Date().toISOString() } };
  f.ctx.floors.get('normal')!.def.repo = 'owner/live';
  f.publish(p, [{ id: 'harness:123', tool: 'codex', role: 'builder', status: 'working', task: 'HQ live', branch: 'main', lead: 'private-session', startedAt: 1 }]);
  const a = f.client('alice'), m = f.client('bob'), e = f.client('eve'), elsewhere = f.client('alice');
  a.peer.floor = m.peer.floor = e.peer.floor = 'hq'; elsewhere.peer.floor = 'normal';
  const owner = hqView(f.ctx, f.ctx.floorOf(a), a)!;
  assert.equal(owner.projects[0].workers?.[0].title, 'HQ live'); assert.equal(owner.leads?.find(l => l.project === p.name)?.needs?.items[0], 'SECRET_NEEDS');
  assert.doesNotMatch(JSON.stringify(owner), /private-session/);
  const manager = hqView(f.ctx, f.ctx.floorOf(m), m)!;
  assert.equal(manager.projects[0].needs?.open, 2); assert.doesNotMatch(JSON.stringify(manager), /SECRET_NEEDS|private-session/);
  assert.equal(hqView(f.ctx, f.ctx.floors.get('hq'), e), undefined);
  e.peer.floor = m.peer.floor = 'normal';
  assert.doesNotMatch(JSON.stringify(talkView(f.ctx, e)), /SECRET_NEEDS|private-session/);
  assert.doesNotMatch(JSON.stringify(talkView(f.ctx, m)), /SECRET_NEEDS|private-session/);
  assert.equal(talkView(f.ctx, elsewhere)?.leads.find(l => l.project === p.name)?.needs?.open, 2);
  m.peer.floor = 'hq';
  const emit = hqFloorEmit(f.ctx), floor = f.ctx.floors.get('normal')!;
  emit(floor, { t: 'gong', why: 'merged', pr: 17, by: 'Owner' }); emit(floor, { t: 'gong', why: 'merged', pr: 17, by: 'Owner' });
  for (const c of [a, m]) assert.deepEqual(c.ws.sent.filter((m: any) => m.t === 'hq.gong'), [{ t: 'hq.gong', project: 'Live project', pr: 17 }]);
  for (const c of [e, elsewhere]) assert.equal(c.ws.sent.some((m: any) => m.t === 'hq.gong'), false);
  emit(floor, { t: 'gong', why: 'hit', by: 'Owner' });
  assert.equal(a.ws.sent.filter((m: any) => m.t === 'hq.gong').length, 1);
});
