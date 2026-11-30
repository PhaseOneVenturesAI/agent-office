// Studio Open floor animation and the Design book and New badge.
import test from 'node:test';
import assert from 'node:assert/strict';

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, String(v)), removeItem: (k: string) => void storage.delete(k) },
});

const { Store } = await import('../src/client/state/store.js');
const { drafts } = await import('../src/client/state/slices/drafts.js');
const ko = await import('../src/client/features/drafts/kickoff-model.js');
const { DIM, PODS } = await import('../src/client/features/drafts/model.js');

function kept(state: unknown) {
  const s = new Store([drafts]);
  s.apply({ t: 'drafts', state } as never);
  return s.drafts;
}
const here = { id: 'draft-1', name: 'Kindly', createdAt: 1, online: true, boards: { ideas: [], decisions: [], plan: [], screens: [], brand: { colors: [] } } };
const launched = { name: 'Kindly', at: 5, repo: 'PhaseOneVenturesAI/kindly', brand: { name: 'Kindly', tagline: 'Your family’s week, in one calm place', colors: ['#ef476f', '#ffd166'] }, screens: ['Home', 'Calendar'] };

test('the store keeps canKickoff and what a kicked-off floor keeps, cleaned', () => {
  const s = kept({ enabled: true, canStart: true, here, canKickoff: true });
  assert.equal(s.canKickoff, true);
  assert.equal(kept({ enabled: true, canStart: true, here, canKickoff: 'yes' }).canKickoff, undefined);
  const l = kept({ enabled: true, canStart: false, launched: { ...launched, brand: { ...launched.brand, colors: ['#ef476f', 'red', 7] }, screens: ['  Home  ', 3, '', 'Calendar'], extra: 1 } }).launched;
  assert.deepEqual(l, { ...launched, brand: { ...launched.brand, colors: ['#ef476f'] } });
  assert.equal(kept({ enabled: true, canStart: false, launched: { name: '  ' } }).launched, undefined, 'no name, nothing kept');
  assert.equal(kept({ enabled: false, launched }).launched, undefined, 'an office without drafts keeps nothing');
});

test('the studio table offers K to kick off, or says why it can’t', () => {
  assert.equal(ko.KICKOFF_KEY, 'K');
  assert.deepEqual(ko.kickoffOffer({ here: { ...here, studio: true } as never, canKickoff: true }), { can: true, label: 'Open floor' });
  assert.deepEqual(ko.kickoffOffer({ here: { ...here, studio: true } as never }), { can: false, why: 'Connect your Mac to open this floor' });
  assert.equal(ko.kickoffOffer({ canKickoff: true }), null, 'nothing off a draft of yours');
});

test('the lights come on a desk row at a time, front to back, in about three seconds', () => {
  assert.equal(ko.DESK_ROWS.length, 4);
  assert.deepEqual([...ko.DESK_ROWS], [...ko.DESK_ROWS].sort((a, b) => a - b), 'front (by the elevator) first');
  assert.equal(ko.lightLevel(0), DIM);
  let last = 0;
  for (let ms = 0; ms <= 4000; ms += 50) {
    const l = ko.lightLevel(ms);
    assert.ok(l >= last - 1e-9, `never dims again (${ms} ms)`);
    last = l;
  }
  assert.ok(ko.lightLevel(1500) > 0.35 && ko.lightLevel(1500) < 0.75, 'about half on half way');
  assert.equal(ko.lightLevel(3100), 1, 'all on by about 3 s');
  // Each row is on before the next has got far.
  for (let i = 1; i < ko.DESK_ROWS.length; i++) assert.ok(ko.rowLit(i * ko.ROW_STEP_MS, i - 1) > 0.9);
});

test('the covers fly off one row after another, all gone before the floor is itself again', () => {
  const north = PODS.filter((p) => p.z < 0);
  const south = PODS.filter((p) => p.z > 0);
  for (const n of north) for (const s of south) assert.ok(ko.coverStart(n) < ko.coverStart(s));
  for (const p of PODS) {
    assert.equal(ko.coverLift(ko.coverStart(p), p), 0);
    assert.equal(ko.coverLift(ko.PANELS_FADE.from, p), 1, `${p.id} gone before the panels go`);
  }
  assert.equal(ko.panelsLeft(0), 1);
  assert.equal(ko.panelsLeft(ko.LEAVE_MS), 0);
});

test('the Design book, the poster and the "New" badge', () => {
  const b = ko.designBook(launched);
  assert.equal(b.title, '📘 Design · Kindly');
  assert.deepEqual(b.screens, ['Home', 'Calendar']);
  assert.deepEqual(b.colors, ['#ef476f', '#ffd166']);
  assert.equal(ko.designBook({ ...launched, brand: { colors: [] }, screens: [] }).brand, 'Kindly', 'no brand name: the project’s');
  assert.deepEqual(ko.posterOf(launched), { name: 'Kindly', tagline: 'Your family’s week, in one calm place', colors: ['#ef476f', '#ffd166'] });
  assert.equal(ko.wearsNew({ isNew: true }), true);
  assert.equal(ko.wearsNew({}), false);
  assert.equal(ko.wearsNew({ isNew: true, draft: true }), false);
});
