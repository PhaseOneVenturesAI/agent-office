import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { defaultOwnerColor } from '../../src/shared/personal-agents/appearance.ts';
import { accounts, api, draftName, needsText, owner, ownerLimit, repositories, signIn, stage, startOffice, wire } from './colleague-fixtures.mjs';

export async function connect(url, sandbox, account, floor) {
  const cookie = await signIn(url, sandbox, account);
  const query = new URLSearchParams(floor ? { floor } : {});
  const socket = await wire(url, `/ws?${query}`, { cookie });
  try {
    const welcome = await socket.wait(f => f.t === 'welcome');
    assert.equal(welcome.me.account?.name, account.name);
    assert.equal(welcome.me.admin, account.role === 'admin');
    return { ...socket, cookie, welcome, account };
  } catch (error) {
    socket.close();
    throw error;
  }
}

function denial(socket, frame, reason) {
  return socket.request(frame, f => f.t === 'toast' && f.level === 'warn').then(f => {
    assert.match(f.text, reason, `${frame.t} refusal`);
    return f.text;
  });
}

const byProject = view => view?.leads.find(l => l.project === 'Plimbo' && l.role === 'CEO');
const reviewFrame = p => ({ t: 'pitch.verdict', publicationId: p.publicationId, floorId: p.floorId,
  version: p.pitch.version, pieceId: 'deck', verdict: 'approve', requestId: randomUUID(), at: Date.now() });

export async function admitOwner(socket, link) {
  const list = await socket.wait(f => f.t === 'floors' && f.floors.some(x => x.draft && x.name === draftName), 0, 'owner Studio floor');
  const hq = await socket.request({ t: 'floor.go', floor: 'hq' }, f => f.t === 'floor.enter' && f.floor === 'hq');
  const studio = list.floors.find(f => f.draft);
  assert.ok(studio, 'private Studio fixture visible to owner');
  assert.equal(studio.name, draftName);
  const pitch = hq.pitch;
  assert.ok(pitch, 'fixture pitch published to owner');
  assert.equal(hq.hq.projects[0].needs.items[0], needsText);
  assert.equal(hq.hq.ownerColor, owner.color);
  const before = socket.received.length;
  link.mac.send({ t: 'hq.limits', accounts: [{ provider: 'claude', account: ownerLimit, at: Date.now(), plan: 'Staging', windows: [{ label: 'Session', pct: 25 }] }] });
  const limits = await socket.wait(f => f.t === 'mac.limits', before, 'owner Mac limits');
  assert.equal(limits.accounts[0].account, ownerLimit);
  socket.send({ t: 'pitch.action', action: 'ok', id: 'render-1', project: 'Plimbo', version: pitch.pitch.version });
  const reserved = await socket.wait(f => f.t === 'pitch' && f.view?.pitch.costs.some(c => c.confirmation === 't3'), before, 'staged cost reservation');
  const queued = await link.mac.wait(f => f.t === 'lead.send' && f.target.project === 'Plimbo', 0, 'staged T3 relay');
  assert.match(queued.text, /T3/);
  link.mac.send({ t: 'lead.reply', id: queued.id, text: 'Synthetic reply from the local staging node.' });
  return { studio, hq, pitch: reserved.view };
}

export async function floorBoundary(socket, studio) {
  const { account, welcome } = socket;
  assert.deepEqual(welcome.floors.map(f => f.id).sort(), [...repositories.map(r => r.id), ...(account.manager ? ['hq'] : [])].sort());
  assert.equal(welcome.drafts.canStart, false);
  assert.equal(welcome.drafts.studio, false);
  await denial(socket, { t: 'floor.go', floor: studio.id }, /No such floor/);
  if (account.manager) await denial(socket, { t: 'queue.add', prompt: 'Fixture task on HQ' }, /HQ work runs on the owner/);
  else await denial(socket, { t: 'floor.go', floor: 'hq' }, /No such floor/);
  return { publicFloors: repositories.length, hq: account.manager, studio: false };
}

export async function leadBoundary(socket, ownerSocket, link, ownerView) {
  const { account } = socket;
  const main = byProject(ownerView.hq.hq);
  const hq = account.manager ? socket.welcome.hq : undefined;
  const initial = await socket.request({ t: 'hq.leads.get' }, f => f.t === 'hq.leads');
  if (account.manager) {
    assert.equal(hq.mine, false);
    assert.equal(hq.mac, undefined);
    assert.equal(initial.view.manager, true);
    assert.equal(byProject(initial.view).needs.open, 1);
    assert.deepEqual(byProject(initial.view).needs.items, []);
    assert.ok(socket.welcome.pitch?.readOnly);
    const nodeStart = link.mac.received.length;
    const text = `Hold this for the fixture owner (${account.key})`;
    const after = ownerSocket.received.length;
    socket.send({ t: 'hq.message', lead: main.id, text });
    const held = await ownerSocket.wait(f => f.t === 'hq.leads' && byProject(f.view)?.messages?.some(m => m.text === text), after, 'held manager message');
    const message = byProject(held.view).messages.find(m => m.text === text);
    assert.equal(message.state, 'waiting');
    await denial(socket, { t: 'hq.pass', id: message.id }, /Only the owner/);
    await denial(socket, { t: 'hq.decline', id: message.id }, /Only the owner/);
    assert.equal(link.mac.received.slice(nodeStart).some(f => f.t === 'lead.send'), false);
  } else {
    assert.equal(socket.welcome.hq, undefined);
    assert.equal(socket.welcome.pitch, undefined);
    assert.equal(initial.view.manager, false);
    assert.ok(initial.view.leads.every(l => l.floorId === 'plimbo' && !l.conversation));
    await denial(socket, { t: 'hq.message', lead: main.id, text: 'Fixture teammate message' }, /HQ only/);
    await denial(socket, { t: 'hq.pass', id: randomUUID() }, /Only the owner/);
    await denial(socket, { t: 'hq.pitch', projectIndex: 0 }, /No published HQ pitch/);
  }
  await denial(socket, { t: 'hq.talk', lead: main.id, text: 'Fixture direct lead request' }, /Only .* talk to his leads directly/);
  await denial(socket, { t: 'pitch.start', project: 'Plimbo', department: 0 }, /Only the HQ owner/);
  await denial(socket, reviewFrame(ownerView.pitch), /Only the HQ owner/);
  for (const [action, id] of [['ok', 'render-2'], ['decline', 'render-2'], ['pick', 'gallery']]) {
    await denial(socket, { t: 'pitch.action', action, id, project: 'Plimbo', version: 'v1' }, /Only the HQ owner/);
  }
  assert.ok(!JSON.stringify(socket.received).includes(needsText), 'owner-only needs text stays off the wire');
  return { directTalk: 'refused', needsText: 'withheld', managerMessage: account.manager ? 'held' : 'refused', pitchWrite: 'refused' };
}

export async function studioLinkBoundary(url, sandbox, socket, link, ownerView) {
  const { account, cookie } = socket;
  const nodeStart = link.mac.received.length;
  const { pitch, studio } = ownerView;
  for (const action of [
    { t: 'studio.new', name: 'Local denied project' },
    { t: 'studio.open', project: draftName, confirm: draftName },
    { t: 'studio.add', repo: 'fixture-org/colleague-denied' },
  ]) {
    const id = randomUUID();
    const result = await socket.request({ ...action, id }, f => f.t === 'project.result' && f.id === id);
    assert.equal(result.ok, false);
    assert.match(result.detail, /Only the HQ owner/);
  }
  await denial(socket, { t: 'studio.feedback', project: draftName, cardId: 'fixture-card', text: 'Fixture feedback' }, /Only the HQ owner/);
  const http = await Promise.all([
    api(url, '/api/mac-link', { cookie }),
    api(url, '/api/mac-link', { cookie, body: { action: 'approve', id: randomUUID() } }),
    api(url, '/api/mac-link/pair', { cookie, body: { computerId: 'fixture-denied', computerName: 'Fixture denied' },
      headers: { 'cf-access-jwt-assertion': sandbox.tokenFor(account) } }),
    api(url, link.imagePath(pitch.publicationId), { cookie }),
  ]);
  assert.deepEqual(http.map(r => r.status), [403, 403, 403, account.manager ? 200 : 404]);
  const image = Buffer.from(await http[3].arrayBuffer());
  if (account.manager) assert.deepEqual(image, link.image.bytes);
  for (const response of http.slice(0, 3)) await response.json();
  socket.send({ t: 'limits.refresh', provider: 'claude' });
  await socket.barrier();
  assert.ok(socket.received.every(f => f.t !== 'mac.limits'));
  assert.ok(!JSON.stringify(socket.received).includes(ownerLimit));
  assert.ok(link.mac.received.slice(nodeStart).every(f => !['project.new', 'project.open', 'project.add', 'lead.send'].includes(f.t)));
  assert.equal(socket.received.some(f => f.t === 'floor.enter' && f.floor === studio.id), false);
  return { studioActions: 'refused', linkHttp: [403, 403, 403], pitchImageHttp: http[3].status, macLimits: 'withheld' };
}

export async function hqChatBoundary(managerSocket, teammateSocket, ownerSocket, url, sandbox) {
  const text = 'Fixture-only HQ room message';
  const ownerStart = ownerSocket.received.length;
  managerSocket.send({ t: 'chat', text });
  const mine = await ownerSocket.wait(f => f.t === 'chat' && f.text === text, ownerStart, 'HQ room chat');
  assert.equal(mine.name, managerSocket.account.name);
  await teammateSocket.barrier();
  assert.equal(teammateSocket.received.some(f => f.t === 'chat' && f.text === text), false);
  const rejoin = await connect(url, sandbox, teammateSocket.account);
  try { assert.ok(rejoin.welcome.chat.every(line => line.text !== text)); }
  finally { rejoin.close(); }
  return { managerChat: 'HQ occupants only', teammateChat: 'no frame or history' };
}

export async function queueBoundary(socket, other) {
  const refusal = await denial(socket, { t: 'queue.remove', taskId: other.id }, /who queued this task/);
  assert.equal(refusal, `Only ${other.addedBy} (who queued this task) or an admin can remove it.`);
  await denial(socket, { t: 'queue.limit', maxWorkers: 1 }, /Only an admin/);
  assert.ok(socket.welcome.queue.tasks.some(t => t.id === other.id), 'other account’s queued task remains visible');
  return { otherAccountCancel: 'refused', queueLimit: 'refused' };
}

export async function retiredMessages(socket) {
  const before = socket.received.length;
  const id = '000000000000000000000001';
  for (const frame of [
    { t: 'cubbies.get' },
    { t: 'cubbies.setup', slot: 0, leadName: 'Fixture lead', look: { skin: 0, hair: 1, style: 2 }, ownerColor: owner.color },
    { t: 'cubbies.knock', id },
    { t: 'cubbies.admit', id, accountId: socket.account.id, allow: true },
    { t: 'cubbies.sendTask', id, title: 'Fixture task', prompt: 'Retired command' },
    { t: 'cubbies.leave', id },
  ]) socket.send(frame);
  await socket.barrier();
  assert.deepEqual(socket.received.slice(before).filter(f => /^cubb|^(toast|floor.enter)$/.test(f.t)), []);
  return { ignoredFrames: 6, remainedConnected: true };
}

export function migrated(sandbox) {
  const appearance = join(sandbox.data, 'owner-appearance.json');
  const rows = JSON.parse(readFileSync(appearance, 'utf8'));
  assert.equal(statSync(appearance).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(rows).sort(), accounts.map(a => a.id).sort());
  for (const a of accounts) assert.equal(rows[a.id].color, a.color, a.name);
  return { legacyRows: 8, privateFile: true, colors: Object.fromEntries(accounts.map(a => [a.key, rows[a.id].color])) };
}

export async function migrationMode(mode, output) {
  const sandbox = stage({ legacy: mode });
  const before = existsSync(sandbox.legacyFile) ? readFileSync(sandbox.legacyFile) : undefined;
  let office, ownerSocket;
  try {
    office = await startOffice(sandbox, join(output, `office-${mode}.log`));
    ownerSocket = await connect(office.url, sandbox, owner, 'hq');
    await ownerSocket.barrier();
    if (mode === 'malformed-rows') {
      const result = migrated(sandbox);
      assert.deepEqual(readFileSync(sandbox.legacyFile), before);
      return result;
    }
    const appearance = join(sandbox.data, 'owner-appearance.json');
    assert.ok(!existsSync(appearance), 'no migration marker until readable legacy data exists');
    assert.equal(ownerSocket.welcome.hq.ownerColor, defaultOwnerColor(owner.id));
    if (before) assert.deepEqual(readFileSync(sandbox.legacyFile), before);
    return { booted: true, defaultOwnerColor: defaultOwnerColor(owner.id) };
  } finally {
    ownerSocket?.close();
    await office?.stop();
    sandbox.cleanup();
  }
}
