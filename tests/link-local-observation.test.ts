import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localDesign } from '../src/server/cubbies/local/design.js';
import { snapshot } from '../src/server/hq/snapshot.js';
import { processes } from '../src/server/cubbies/local/processes.js';
import type { LocalConfig } from '../src/server/cubbies/local/config.js';

function fixture(t: any) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'link-observation-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = path.join(home, 'repo'), tree = path.join(home, 'tree'), outside = path.join(home, 'repo-other');
  for (const dir of [project, tree, outside]) mkdirSync(dir);
  const config: LocalConfig = { project, roots: [project, tree], state: home, session: 'session', executable: 'unused', claudeHome: home, fresh: false };
  return { home, config, project, tree, outside };
}

test('process scan uses executable names only, canonical exact roots and real worktrees; reports unknown on inspection failure', async (t) => {
  const f = fixture(t); const alias = path.join(f.home, 'alias'); symlinkSync(f.tree, alias);
  const calls: string[][] = [];
  const scan = await processes(f.config.roots, async (bin, args) => {
    calls.push([bin, ...args]);
    if (bin === 'ps') return '10 1 /bin/claude\n11 1 /bin/codex\n12 1 /bin/kimi\n13 1 /bin/other';
    return 'p' + args[2] + '\nn' + ({ '10': f.project, '11': alias, '12': f.outside } as any)[args[2]] + '\n';
  });
  assert.equal(scan.complete, true); assert.deepEqual(scan.processes.map((p) => p.tool).sort(), ['claude', 'codex']);
  assert.ok(calls.every((args) => !args.includes('args') && !args.includes('command')));
  const unknown = await processes(f.config.roots, async () => { throw new Error('SECRET'); });
  assert.equal(unknown.complete, false);
});

test('draft publication is bounded and cleaned at both connector and server boundaries', async t => {
  const f = fixture(t), boards = path.join(f.project, '.agent-office'); mkdirSync(boards);
  const raw = { decisions: ['  Decision\u0000\n one  ', ...Array(20).fill('x'.repeat(400))], plan: Array(20).fill('Plan'),
    screens: [{ title: '  Screen\nOne ', status: 'review' }, { title: 'Bad', status: 'published' }, ...Array(30).fill({ title: 's'.repeat(200), status: 'sketch' })],
    brand: { name: ' Brand\u0007 name ', tagline: 't'.repeat(300), colors: ['#AABBCC', '#fff', 'red', '#112233', '#000000', '#ffffff', '#abcdef'] }, secret: 'NEVER PUBLISH' };
  writeFileSync(path.join(boards, 'draft.json'), JSON.stringify(raw));
  const { boards: draft } = localDesign(f.project), result = { agents: [], observedAt: Date.now() };
  assert.equal(draft.decisions.length, 16); assert.equal(draft.plan.length, 16);
  assert.equal(draft.decisions[0], 'Decision one'); assert.equal(draft.decisions[1].length, 300);
  assert.equal(draft.screens.length, 23); assert.equal(draft.screens[0].title, 'Screen One'); assert.equal(draft.screens[1].title.length, 120);
  assert.equal(draft.brand.name, 'Brand name'); assert.equal(draft.brand.tagline!.length, 200);
  assert.deepEqual(draft.brand.colors, ['#aabbcc', '#112233', '#000000', '#ffffff']);
  assert.doesNotMatch(JSON.stringify(result), /NEVER PUBLISH/);
  assert.deepEqual(snapshot({ ...result, draft: raw }, result.observedAt)!.draft, draft);
  assert.deepEqual(snapshot({ ...result, draft: { decisions: [null, {}, 1], screens: [null, {}, { title: 'X', status: null }], brand: null } }, result.observedAt)!.draft,
    { ideas: [], decisions: [], plan: [], screens: [], brand: { colors: [] } });
});

test('draft files use the bounded no-follow reader; bad publications never forward file contents', async t => {
  const f = fixture(t), boards = path.join(f.project, '.agent-office'); mkdirSync(boards);
  const file = path.join(boards, 'draft.json');
  for (const text of ['{bad', JSON.stringify({ decisions: ['SECRET'.repeat(12000)] })]) {
    writeFileSync(file, text);
    assert.throws(() => localDesign(f.project), error => !String(error).includes('SECRET'));
  }
  rmSync(file); const outside = path.join(f.outside, 'private.json');
  writeFileSync(outside, JSON.stringify({ decisions: ['SECRET'] })); symlinkSync(outside, file);
  assert.throws(() => localDesign(f.project));
  rmSync(file);
  assert.throws(() => localDesign(f.project));
});

