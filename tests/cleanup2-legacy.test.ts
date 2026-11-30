import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fixture } from './support/link-talk.js';
import { Building } from '../src/server/building.js';
import { Drafts } from '../src/server/drafts/index.js';

test('old VPS folders (including damaged git data) are ignored without deletion, named once, with presentation metadata retained', t => {
  const { home } = fixture(t), dir = path.join(home, 'server'), old = path.join(dir, 'drafts/draft-old');
  mkdirSync(old, { recursive: true }); writeFileSync(path.join(old, '.git'), 'malformed old checkout');
  writeFileSync(path.join(old, 'keep.txt'), 'admin owns cleanup');
  writeFileSync(path.join(dir, 'floors.json'), JSON.stringify([{ id: 'draft-old', name: 'Old', dir: old, draft: true, addedBy: 'owner', addedAt: 1 }]));
  writeFileSync(path.join(dir, 'drafts.json'), JSON.stringify([{ id: 'draft-old', name: 'Old', owner: 'owner', createdAt: 1 }]));
  writeFileSync(path.join(dir, 'devices.json'), '{broken old devices');
  const logs: string[] = [], log = console.log; console.log = line => logs.push(String(line));
  try {
    const building = new Building(dir, dir), drafts = new Drafts(dir, true, id => id, building,
      { AGENT_OFFICE_PROJECT_STARTERS: 'owner', AGENT_OFFICE_KICKOFF_REMOTE: old, AGENT_OFFICE_KICKOFF_ORG: 'OldOrg' });
    const def = building.list()[0]; assert.equal(def.id, 'draft-old'); assert.equal(def.draft, true);
    assert.notEqual(def.dir, old); assert.equal(existsSync(path.join(def.dir,'.git')), false);
    assert.equal(drafts.owns(def.id,'owner'),true); assert.equal(drafts.state(def.id, 'owner').canStart,false);
    assert.equal(readFileSync(path.join(old,'.git'),'utf8'),'malformed old checkout');
    assert.equal(readFileSync(path.join(old,'keep.txt'),'utf8'),'admin owns cleanup');
    assert.equal(logs.filter(l => l.includes(old) && l.includes('folder')).length,1);
    for (const name of ['AGENT_OFFICE_PROJECT_STARTERS','AGENT_OFFICE_KICKOFF_REMOTE','AGENT_OFFICE_KICKOFF_ORG']) assert.ok(logs.some(l => l.includes(name) && l.includes('ignored retired')));
  } finally { console.log = log; }
});

test('a public Design book and New badge survive with private legacy drafts disabled', t => {
  const { home } = fixture(t), dir = path.join(home, 'server');
  mkdirSync(dir);
  const at = Date.now(), id = 'draft-opened';
  writeFileSync(path.join(dir, 'drafts.json'), JSON.stringify([{
    id, name: 'Opened', owner: 'owner', createdAt: at - 1000, kickedOffAt: at,
    launched: { at, screens: ['Home'], brand: { name: 'Opened', colors: ['#1e40c8'] }, repo: 'owner/opened' },
  }]));
  const building = new Building(dir, dir);
  building.addLocal({ id, name: 'Opened', dir, addedBy: 'owner', addedAt: at });
  const drafts = new Drafts(dir, false, account => account, building, {});
  assert.equal(drafts.owns(id, 'owner'), false);
  const state = drafts.state(id, 'viewer');
  assert.equal(state.enabled, true);
  assert.deepEqual(state.launched?.screens, ['Home']);
  assert.equal(drafts.isNew(id, at + 1000), true);
  assert.equal(drafts.isNew(id, at + 4 * 24 * 60 * 60_000), false);
});
