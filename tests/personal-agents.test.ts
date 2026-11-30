import { tmpdir } from 'node:os';

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, mkdtempSync, statSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { OWNER_PALETTE, savedOwnerColor, defaultOwnerColor, isOwnerColor, personalRole, personalName, helperName, outfitFor } from '../src/shared/personal-agents/appearance.js';
import { OwnerAppearance } from '../src/server/hq/owner-appearance.js';
import { snapshot } from '../src/server/hq/snapshot.js';
import { Worker } from '../src/client/world/character/worker.js';
import { PersonalPerson } from '../src/client/world/personal-agents/person.js';
import { PersonalHelper } from '../src/client/world/personal-agents/helper.js';

const color = '#0f7a6b';
test('owner palette is closed and defaults are stable across accounts and reloads', () => {
  for (const p of OWNER_PALETTE) assert.equal(isOwnerColor(p.color), true);
  for (const bad of ['', '#ffffff', '#1F8A7A', 'red', null, {}, '<script>']) assert.equal(isOwnerColor(bad), false);
  assert.equal(defaultOwnerColor('alice'), '#414c60');
  assert.ok(new Set(Array.from({ length: 100 }, (_, i) => defaultOwnerColor(`account-${i}`))).size === 8);
});
test('every swatch meets 3:1 graphic contrast on the office cream; Blue remains Jonathan’s cobalt', () => {
  const luminance = (hex: string) => {
    const v = hex.slice(1).match(/../g)!.map(n => parseInt(n, 16) / 255).map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
    return v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
  };
  for (const p of OWNER_PALETTE) for (const [surface, minimum] of [['#f4ecdf', 3]] as const) {
    const a = luminance(p.color), b = luminance(surface);
    assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= minimum, `${p.name} against ${surface}`);
  }
  assert.equal(OWNER_PALETTE.find(p => p.name === 'Blue')?.color, '#1e40c8');
  const old = ['#6c4fd8', '#1f8a7a', '#d1495b', '#e07a3f', '#1e40c8', '#3f8f4f', '#c94f8a', '#4a5568'];
  old.forEach((c, i) => assert.equal(savedOwnerColor(c), OWNER_PALETTE[i].color));
  assert.equal(savedOwnerColor('invalid'), undefined);
});
test('roles select approved outfits, with a plain fallback and main-lead default', () => {
  assert.equal(personalRole({}, true), 'CEO');
  assert.equal(personalRole({ harnessRole: 'marketing lead' }), 'Marketing');
  assert.equal(personalRole({ department: 'Design' }), 'Design');
  assert.equal(personalRole({ designer: true }), 'Design');
  assert.equal(personalRole({ leadTitle: 'Product lead' }), 'Product');
  assert.equal(personalRole({ department: 'Legal' }, true), 'Agent');
  assert.equal(personalRole({ harnessRole: 'builder' }), 'Agent');
  assert.deepEqual(outfitFor('CEO', color), { top: color, accent: color, prop: null });
  assert.equal(outfitFor('Marketing', color).prop, 'megaphone');
  assert.equal(outfitFor('Design', color).top, color);
  assert.equal(outfitFor('Product', color).prop, 'clipboard');
  assert.equal(outfitFor('Agent', color).top, color);
  assert.equal(personalName(' Jonathan Diaz ', 'Plimbo', 'Marketing'), "Jonathan's · Plimbo Marketing");
  assert.equal(helperName('codex', 'Fix checkout'), 'Codex · Fix checkout');
});
test('saved account colours migrate once and survive an Office restart', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json');
  const rows = [
    { id: 'c0', floorId: 'f0', owner: 'jonathan', ownerColor: '#1e40c8' },
    { id: 'c1', floorId: 'f1', owner: 'jonathan', ownerColor: '#0f7a6b' },
    { id: 'c2', floorId: 'f2', owner: 'other', ownerColor: '#1f8a7a' },
    { id: 'c3', floorId: 'f3', owner: 'fallback', ownerColor: 'arbitrary' },
  ];
  writeFileSync(legacy, JSON.stringify(rows));
  const migrated = new OwnerAppearance(dir);
  assert.equal(migrated.color('jonathan'), '#1e40c8');
  assert.equal(migrated.color('other'), '#0f7a6b');
  for (const account of ['fallback', 'unknown']) assert.equal(migrated.color(account), defaultOwnerColor(account));
  assert.equal(readFileSync(legacy, 'utf8'), JSON.stringify(rows));
  assert.equal(statSync(path.join(dir, 'owner-appearance.json')).mode & 0o777, 0o600);
  assert.equal(migrated.messageFloor('cubby:c1', 'jonathan'), 'f1');
  assert.equal(migrated.messageFloor('cubby:c1', 'other'), undefined);
  writeFileSync(legacy, 'unreadable after migration');
  assert.equal(new OwnerAppearance(dir).color('jonathan'), '#1e40c8');
  assert.deepEqual(new OwnerAppearance(dir).messageLeads('jonathan', 'f1'), ['cubby:c1']);
});
test('damaged legacy cubby rows keep the first valid owner colour and the usable held-message links', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json');
  const raw = JSON.stringify([
    null, 42, { owner: {} },
    { id: 'c0', floorId: 'f0', owner: 'alice', ownerColor: { toString: false } },
    { id: 'c1', floorId: 'f1', owner: 'alice', ownerColor: '#1f8a7a' },
    { id: 'c2', floorId: 'f2', owner: 'alice', ownerColor: '#1e40c8' },
  ]);
  writeFileSync(legacy, raw);
  const appearance = new OwnerAppearance(dir);
  assert.equal(appearance.color('alice'), '#0f7a6b');
  assert.equal(appearance.messageFloor('cubby:c0', 'alice'), 'f0');
  assert.equal(appearance.messageFloor('cubby:c1', 'alice'), 'f1');
  assert.equal(readFileSync(legacy, 'utf8'), raw);
  assert.equal(new OwnerAppearance(dir).color('alice'), '#0f7a6b');
});
test('missing and malformed legacy files leave startup and a repaired migration available', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json'), migrated = path.join(dir, 'owner-appearance.json');
  const warn = t.mock.method(console, 'warn', () => {});
  assert.equal(new OwnerAppearance(dir).color('alice'), defaultOwnerColor('alice'));
  assert.equal(warn.mock.callCount(), 0);
  for (const broken of ['[{"interrupted":', '{"unexpected":true}']) {
    writeFileSync(legacy, broken);
    assert.equal(new OwnerAppearance(dir).color('alice'), defaultOwnerColor('alice'));
    assert.equal(existsSync(migrated), false);
    assert.equal(readFileSync(legacy, 'utf8'), broken);
  }
  assert.equal(warn.mock.callCount(), 2);
  writeFileSync(legacy, JSON.stringify([{ owner: 'alice', ownerColor: '#1f8a7a' }]));
  assert.equal(new OwnerAppearance(dir).color('alice'), '#0f7a6b');
  assert.equal(statSync(migrated).mode & 0o777, 0o600);
});
test('repairs fallback colours already saved before the first-valid-row import', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json'), saved = path.join(dir, 'owner-appearance.json');
  // d1f9065 used the first row, even when it had no saved colour, but retained every held-message link.
  const previousLeads = { 'early-room': 'plimbo', 'later-room': 'agent-office', 'third-room': 'plimbo' };
  writeFileSync(saved, JSON.stringify({
    alice: { color: defaultOwnerColor('alice'), previousLeads },
    bob: { color: defaultOwnerColor('bob'), source: 'default', previousLeads: {} },
  }));
  const rows = JSON.stringify([
    { id: 'early-room', floorId: 'plimbo', owner: 'alice', ownerColor: 'invalid' },
    { id: 'later-room', floorId: 'agent-office', owner: 'alice', ownerColor: '#1f8a7a' },
    { id: 'third-room', floorId: 'plimbo', owner: 'alice', ownerColor: '#1e40c8' },
    { owner: 'bob', ownerColor: '#b8327a' },
  ]);
  writeFileSync(legacy, rows);

  const firstBoot = new OwnerAppearance(dir);
  assert.equal(firstBoot.color('alice'), '#0f7a6b');
  assert.equal(firstBoot.color('bob'), '#b8327a');
  assert.deepEqual(firstBoot.messageLeads('alice', 'plimbo'), ['cubby:early-room', 'cubby:third-room']);
  assert.equal(firstBoot.messageFloor('cubby:later-room', 'alice'), 'agent-office');
  const repaired = readFileSync(saved, 'utf8');
  assert.deepEqual(JSON.parse(repaired), {
    alice: { color: '#0f7a6b', source: 'legacy', previousLeads },
    bob: { color: '#b8327a', source: 'legacy', previousLeads: {} },
  });
  const persisted = statSync(saved);
  assert.equal(persisted.mode & 0o777, 0o600);
  assert.equal(new OwnerAppearance(dir).color('alice'), '#0f7a6b');
  assert.equal(statSync(saved).ino, persisted.ino, 'a second startup leaves the atomic file in place');
  assert.equal(readFileSync(saved, 'utf8'), repaired);
  assert.equal(readFileSync(legacy, 'utf8'), rows);
});
test('preserves a chosen colour even when it matches the account default', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json'), saved = path.join(dir, 'owner-appearance.json');
  const chosen = { color: defaultOwnerColor('alice'), source: 'chosen', previousLeads: {} };
  const oldSavedSwatch = defaultOwnerColor('bob');
  writeFileSync(saved, JSON.stringify({ alice: chosen, bob: { color: oldSavedSwatch, previousLeads: {} } }));
  writeFileSync(legacy, JSON.stringify([
    { owner: 'alice' },
    { owner: 'alice', ownerColor: '#0f7a6b' },
    { owner: 'bob', ownerColor: oldSavedSwatch },
    { owner: 'bob', ownerColor: '#0f7a6b' },
  ]));

  const appearance = new OwnerAppearance(dir);
  assert.equal(appearance.color('alice'), chosen.color);
  assert.equal(appearance.color('bob'), oldSavedSwatch, 'a valid first swatch explains a pre-source default');
  const persisted = JSON.parse(readFileSync(saved, 'utf8'));
  assert.deepEqual(persisted.alice, chosen);
  assert.equal(persisted.bob.source, 'legacy');
});
test('starts with an existing appearance file when the legacy file is missing or malformed', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json'), saved = path.join(dir, 'owner-appearance.json');
  const color = defaultOwnerColor('alice');
  const old = JSON.stringify({ alice: { color, previousLeads: { 'old-room': 'plimbo' } } });
  writeFileSync(saved, old);
  const inode = statSync(saved).ino;
  const warn = t.mock.method(console, 'warn', () => {});
  assert.equal(new OwnerAppearance(dir).color('alice'), color);
  assert.equal(warn.mock.callCount(), 0);

  const malformed = '[{"interrupted":';
  writeFileSync(legacy, malformed);
  const secondBoot = new OwnerAppearance(dir);
  assert.equal(secondBoot.color('alice'), color);
  assert.equal(secondBoot.messageFloor('cubby:old-room', 'alice'), 'plimbo');
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(statSync(saved).ino, inode);
  assert.equal(readFileSync(saved, 'utf8'), old);
  assert.equal(readFileSync(legacy, 'utf8'), malformed);
});

const appearanceBackups = (dir: string) => readdirSync(dir).filter(name => name.startsWith('owner-appearance.json.bad-'));
for (const [kind, damaged] of [
  ['empty', ''],
  ['truncated', '{"alice":{"color":"#1e40c8"'],
  ['null', 'null'],
  ['[]', '[]'],
]) test(`backs up a damaged appearance file (${kind}) and restores legacy colours`, t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json'), saved = path.join(dir, 'owner-appearance.json');
  const raw = JSON.stringify([
    { owner: 'alice', ownerColor: '#1f8a7a', id: 'legacy-room', floorId: 'plimbo' },
    { owner: 'bob', ownerColor: '#b8327a' },
  ]);
  writeFileSync(legacy, raw);
  writeFileSync(saved, damaged);
  const warn = t.mock.method(console, 'warn', () => {});

  const firstBoot = new OwnerAppearance(dir);
  assert.equal(firstBoot.color('alice'), '#0f7a6b');
  assert.equal(firstBoot.color('bob'), '#b8327a');
  assert.equal(firstBoot.messageFloor('cubby:legacy-room', 'alice'), 'plimbo');
  assert.equal(warn.mock.callCount(), 1);
  const backups = appearanceBackups(dir);
  assert.equal(backups.length, 1);
  const backup = path.join(dir, backups[0]);
  assert.equal(readFileSync(backup, 'utf8'), damaged);
  assert.equal(statSync(backup).mode & 0o777, 0o600);
  const repaired = readFileSync(saved, 'utf8');
  const persisted = statSync(saved);
  assert.equal(persisted.mode & 0o777, 0o600);

  const secondBoot = new OwnerAppearance(dir);
  assert.equal(secondBoot.color('alice'), '#0f7a6b');
  assert.equal(secondBoot.color('bob'), '#b8327a');
  assert.equal(statSync(saved).ino, persisted.ino);
  assert.equal(readFileSync(saved, 'utf8'), repaired);
  assert.equal(readFileSync(legacy, 'utf8'), raw);
  assert.deepEqual(appearanceBackups(dir), backups);
  assert.equal(warn.mock.callCount(), 1);
});

for (const damagedRow of [false, true]) test(`fills missing accounts in a partial appearance file${damagedRow ? ' with a malformed row' : ''} without replacing a chosen colour`, t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json'), saved = path.join(dir, 'owner-appearance.json');
  const chosen = { color: defaultOwnerColor('alice'), source: 'chosen', previousLeads: { 'saved-room': 'skedaddle' } };
  const partial = JSON.stringify({ alice: chosen, ...(damagedRow ? { bob: { color: false } } : {}) });
  writeFileSync(saved, partial);
  writeFileSync(legacy, JSON.stringify([
    { owner: 'alice' },
    { owner: 'alice', ownerColor: '#0f7a6b', id: 'saved-room', floorId: 'plimbo' },
    { owner: 'bob', ownerColor: '#b8327a' },
  ]));
  const warn = t.mock.method(console, 'warn', () => {});

  const appearance = new OwnerAppearance(dir);
  assert.equal(appearance.color('alice'), chosen.color);
  assert.equal(appearance.messageFloor('cubby:saved-room', 'alice'), 'skedaddle');
  assert.equal(appearance.color('bob'), '#b8327a');
  const repaired = readFileSync(saved, 'utf8');
  assert.deepEqual(JSON.parse(repaired), {
    alice: chosen,
    bob: { color: '#b8327a', source: 'legacy', previousLeads: {} },
  });
  const backups = appearanceBackups(dir);
  assert.equal(backups.length, Number(damagedRow));
  if (damagedRow) assert.equal(readFileSync(path.join(dir, backups[0]), 'utf8'), partial);
  const persisted = statSync(saved);
  assert.equal(persisted.mode & 0o777, 0o600);

  const secondBoot = new OwnerAppearance(dir);
  assert.equal(secondBoot.color('alice'), chosen.color);
  assert.equal(secondBoot.color('bob'), '#b8327a');
  assert.equal(statSync(saved).ino, persisted.ino);
  assert.equal(readFileSync(saved, 'utf8'), repaired);
  assert.deepEqual(appearanceBackups(dir), backups);
  assert.equal(warn.mock.callCount(), Number(damagedRow));
});

test('keeps one recovery backup when legacy colours become available after startup', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'owner-appearance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const legacy = path.join(dir, 'cubbies.json'), saved = path.join(dir, 'owner-appearance.json');
  writeFileSync(saved, 'null');
  t.mock.method(console, 'warn', () => {});

  assert.equal(new OwnerAppearance(dir).color('alice'), defaultOwnerColor('alice'));
  const backups = appearanceBackups(dir);
  assert.equal(backups.length, 1);
  const inode = statSync(saved).ino;
  assert.equal(new OwnerAppearance(dir).color('alice'), defaultOwnerColor('alice'));
  assert.equal(statSync(saved).ino, inode);

  writeFileSync(legacy, JSON.stringify([{ owner: 'alice', ownerColor: '#1f8a7a' }]));
  assert.equal(new OwnerAppearance(dir).color('alice'), '#0f7a6b');
  assert.deepEqual(appearanceBackups(dir), backups);
});

test('snapshot keeps bounded role metadata without forwarding arbitrary fields', () => {
  const agent = { id: 'marketing', tool: 'Claude', role: 'lead', department: 'Marketing', harnessRole: 'lead', leadTitle: 'Marketing lead', status: 'working', secret: 'no' };
  const result = snapshot({ agents: [agent], observedAt: 100, floorId: 'f' }, 100)!;
  assert.equal(result.agents[0].department, 'Marketing');
  assert.equal(result.agents[0].leadTitle, 'Marketing lead');
  assert.equal((result.agents[0] as any).secret, undefined);
});

function canvasFixture(t: { after(fn: () => void): void }) {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const calls: unknown[][] = [];
  const context: any = new Proxy({ measureText: (s: string) => ({ width: s.length * 18 }), fillText(s: string) { calls.push(['text', s, this.fillStyle]); }, stroke() { calls.push(['border', this.strokeStyle]); } }, { get: (o, key) => key in o ? o[key] : () => {} });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ getContext: () => context }) } });
  t.after(() => old ? Object.defineProperty(globalThis, 'document', old) : Reflect.deleteProperty(globalThis, 'document'));
  return calls;
}
function materials(root: THREE.Object3D) {
  const result: unknown[] = [];
  root.traverse(o => { if (o instanceof THREE.Mesh) result.push([o.geometry.type, ...[o.material].flat().map((m: any) => [m.type, m.color?.getHexString(), m.emissive?.getHexString()])]); });
  return result;
}
const meshColor = (root: THREE.Object3D, name: string) => (root.getObjectByName(name) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshToonMaterial>).material.color.getHexString();
function onePlate(root: THREE.Object3D) {
  const sprites: THREE.Sprite[] = [];
  root.traverse(o => { if (o instanceof THREE.Sprite) sprites.push(o); });
  assert.equal(sprites.length, 1, 'exactly one sprite, including hidden labels');
  assert.equal(sprites[0].name, 'personal-nameplate');
  assert.equal(sprites[0].userData.lines.length, 2);
  return sprites[0];
}
function ringCheck(root: THREE.Object3D, diameter: number) {
  const ring = root.getObjectByName('owner-ring') as THREE.Mesh<THREE.RingGeometry, THREE.MeshToonMaterial>;
  assert.equal(ring.geometry.parameters.outerRadius * 2, diameter);
  assert.equal(ring.material.color.getHexString(), color.slice(1));
  assert.equal(ring.material.emissive.getHexString(), color.slice(1));
  assert.ok(ring.material.emissiveIntensity > 0);
  assert.equal(ring.castShadow, false); assert.equal(ring.receiveShadow, false);
  root.updateWorldMatrix(true, true);
  assert.ok(Math.abs(ring.getWorldPosition(new THREE.Vector3()).y - 0.035) < 1e-6, 'ring rests on the floor');
  assert.ok(Math.abs(new THREE.Box3().setFromObject(ring).getSize(new THREE.Vector3()).x - diameter) < 1e-6, 'seat scaling does not shrink ring');
}
test('personal outfits and helper accents do not mutate an office worker or its nameplate', t => {
  const calls = canvasFixture(t);
  const office = new Worker('Office worker', '#4a7dbd'); office.setOwner('Office');
  const before = materials(office.root), label = [...calls];
  assert.ok(label.some(row => row[0] === 'text' && row[1] === 'Owner: Office'));
  assert.ok(label.some(row => row[0] === 'border' && row[1] === '#fffaf3'));
  const person = new PersonalPerson('Lead', color, { skin: 0, hair: 0, style: 0 });
  for (const role of ['CEO', 'Marketing', 'Design', 'Product', 'Agent'] as const) {
    person.setUniform('Jonathan', 'Plimbo', role, color);
    assert.equal((person.root.getObjectByName('owner-band') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshToonMaterial>).material.color.getHexString(), color.slice(1));
    assert.equal(person.root.userData.personal.label, personalName('Jonathan', 'Plimbo', role));
    assert.equal(meshColor(person.root, 'owner-garment'), color.slice(1));
    if (role === 'CEO') { assert.equal(meshColor(person.root, 'shirt-front'), 'f4ecdf'); assert.equal(meshColor(person.root, 'dark-tie'), '2b2d42'); assert.ok(person.root.getObjectByName('blazer-lapel')); }
    if (role === 'Marketing') { assert.ok(person.root.getObjectByName('hood')); assert.ok(person.root.getObjectByName('megaphone')); }
    if (role === 'Design') { assert.equal(meshColor(person.root, 'smock'), color.slice(1)); assert.equal(meshColor(person.root, 'owner-beret'), 'f4ecdf'); }
    if (role === 'Product') { assert.equal(meshColor(person.root, 'chest-band'), 'f4ecdf'); assert.ok(person.root.getObjectByName('clipboard')); }
    person.setDoing('E to talk · Mac mini'); person.update(0.1, 1);
    assert.deepEqual(onePlate(person.root).userData.lines, [personalName('Jonathan', 'Plimbo', role), 'E to talk · Mac mini']);
    ringCheck(person.root, 0.9);
  }
  for (const tool of ['Codex', 'Kimi']) {
    const bot = new PersonalHelper(tool); bot.dress(tool, 'Build', color); bot.setStatus('working', false); bot.update(0.1, 1);
    assert.equal((bot.root.getObjectByName('owner-antenna-tip') as THREE.Mesh<THREE.BufferGeometry, THREE.MeshToonMaterial>).material.color.getHexString(), color.slice(1));
    assert.equal(meshColor(bot.root, 'personal-body'), 'f4ecdf');
    assert.equal(meshColor(bot.root, 'provider-badge'), tool === 'Codex' ? '4a7dbd' : '3f8f4f');
    assert.equal(meshColor(bot.root, 'owner-band'), color.slice(1));
    const seat = new THREE.Group(); seat.position.y = 0.36; seat.scale.setScalar(0.82); seat.add(bot.root);
    for (const status of ['working', 'idle', 'offline', 'needs_input'] as const) {
      bot.setStatus(status, false); bot.setTask({ name: 'Changed task' }); bot.update(0.1, 2);
      onePlate(bot.root); ringCheck(bot.root, 0.7);
    }
    bot.dispose();
  }
  assert.equal(office.root.getObjectByName('owner-ring'), undefined);
  assert.deepEqual(materials(office.root), before);
  calls.length = 0;
  const another = new Worker('Office worker', '#4a7dbd'); another.setOwner('Office');
  assert.deepEqual(materials(another.root), before); assert.deepEqual(calls, label);
  // Frozen material and canvas-drawing baseline from the unchanged office Worker.
  assert.equal(createHash('sha256').update(JSON.stringify([before, label])).digest('hex'), '7bb90577aaadb15d9e1108ea7d5a17321469c5a92a9ada8fd7b72a1f6fc1adfa');
  person.dispose(); office.dispose(); another.dispose();
});
