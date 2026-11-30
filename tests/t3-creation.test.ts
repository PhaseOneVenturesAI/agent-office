import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { Clock, fixture, frame } from './support/link-talk.js';
import { LinkProjects } from '../src/server/link/projects.js';
import { linkRegistryFile, projectRegistry, requestsDir } from '../src/server/link/project-registry.js';
import { B9_REQUIRED, startT3Project } from '../src/server/link/t3/availability.js';
import { fakeT3, thread } from './support/t3.js';
import { t3Greeting } from '../src/server/link/t3/greeting.js';
import { T3Live } from '../src/server/link/t3/live.js';
import { MAIN_LEAD_PROMPT, STUDIO_PROMPT } from '../src/server/link/studio-prompt.js';
import { macEntries, macSnapshot } from '../src/server/hq/local/snapshot.js';
import { hqView } from '../src/server/hq/views.js';
import { talkView } from '../src/server/hq/talk-views.js';
import { STUDIO_KICKOFF_MS } from '../src/shared/protocol/drafts.js';
import type { ProjectResult } from '../src/shared/protocol/studio.js';
import { imageFrames, png } from './support/draft-board.js';
import { studioFixture } from './support/studio.js';
function command(f: ReturnType<typeof fixture>, help = 'usage: new-project [--path PATH] [--department {Marketing}] [--json] name', failStart = false) {
  const bin = path.join(f.home, 'Documents/GitHub/AgentHarness/bin/agent-harness'), calls = path.join(f.home, 'calls.jsonl');
  mkdirSync(path.dirname(bin), { recursive: true });
  writeFileSync(bin, `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const registryFile = ${JSON.stringify(f.config.projectsFile)}, queue = ${JSON.stringify(requestsDir(f.home))};
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
if (args[0] === 'office-requests') {
  const registry = read(registryFile);
  for (const file of fs.readdirSync(queue).filter(name => name.endsWith('.json'))) {
    const request = read(path.join(queue, file)), p = registry.projects[request.project];
    p.localState = 'present'; p.url = request.repoUrl; delete p.office;
    fs.writeFileSync(registryFile, JSON.stringify(registry));
    fs.mkdirSync(path.join(queue, 'done'), {recursive: true});
    fs.renameSync(path.join(queue, file), path.join(queue, 'done', file));
  }
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args[1] === '--help') { console.log(${JSON.stringify(help)}); process.exit(0); }
if (${failStart}) { console.error('Private B9 diagnostics'); process.exit(17); }
const [, name, option, folder] = args, key = name.toLowerCase().replaceAll(' ', '-');
const ids = { t3ProjectId: 'project-' + key, t3ThreadId: 'thread-' + key };
if (option === '--path') {
  const registry = read(registryFile);
  registry.projects[name] = { path: folder, transport: 't3', ...ids, claudeAccount: 'claude-phase-one',
    localState: 'draft', office: 'draft', standingBudget: null };
  fs.writeFileSync(registryFile, JSON.stringify(registry));
}
console.log(JSON.stringify(ids));
`, { mode: 0o700 });
  return () => readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l));
}
function projectTurns() {
  const sends: { threadId: string; clientRequestId: string; message: string; mode: string }[] = [];
  const runs = new Map<string, string>();
  let loseReply = false;
  return {
    sends, runs,
    loseNextReply() { loseReply = true; },
    tool(name: string, args: any) {
      if (name === 't3_thread_send') {
        sends.push(args);
        const runId = runs.get(args.clientRequestId) ?? `run-${runs.size + 1}`;
        runs.set(args.clientRequestId, runId);
        if (loseReply) { loseReply = false; return {}; }
        return { runId };
      }
      assert.equal(name, 't3_thread_read');
      const runId = runs.get(sends.at(-1)!.clientRequestId);
      return { thread: thread({ latestRunId: 'b9-first' }), recentRuns: [{ runId, status: 'completed' }], items: [
        { position: 0, runId: 'b9-first', type: 'assistant_message', createdBy: 'agent', text: 'Harness reply' },
        { position: 1, runId, type: 'assistant_message', createdBy: 'agent', text: 'Welcome from the Office prompt' },
      ], hasMore: false };
    },
  };
}
async function registered(f: ReturnType<typeof fixture>, id: string) {
  const file = path.join(requestsDir(f.home), 'done', `${id}.json`);
  for (let i = 0; i < 100 && !existsSync(file); i++) await delay(20);
  assert.ok(existsSync(file), 'fake harness applied the Office request');
}
test('B9 help gate checks all flags before any project mutation', async t => {
  const f = fixture(t), results: any[] = [];
  command(f, 'usage: new-project [--path PATH] [--json] name');
  writeFileSync(f.config.projectsFile, JSON.stringify({ newProjectTransport: 't3', projects: {} }));
  const projects = new LinkProjects(f.config, r => results.push(r), async () => assert.fail('mutation'), async () => assert.fail('app'));
  await projects.receive({ t: 'project.new', id: frame().id, name: 'New' });
  assert.equal(results[0].detail, B9_REQUIRED); assert.equal(existsSync(path.join(f.home, 'Documents/GitHub/New')), false);
});
test('an installed B9 that fails to start a T3 lead reports the operation failure', async t => {
  const f = fixture(t);
  command(f, undefined, true);
  await assert.rejects(startT3Project(f.config, 'New', path.join(f.home, 'Documents/GitHub/New')), {
    message: 'AgentHarness could not register the T3 lead. Check the project on your Mac before retrying.',
  });
});
test('B9 New, Add and department use exact argv, private link registry records T3 ids', async t => {
  const f = fixture(t), calls = command(f), results: any[] = [];
  writeFileSync(f.config.projectsFile, JSON.stringify({ newProjectTransport: 't3', projects: {} }));
  const turns = projectTurns(), fake = await fakeT3(t, f.home, turns);
  const projects = new LinkProjects(f.config, r => results.push(r), async () => '', async () => assert.fail('app start'), fake.client);
  t.after(() => projects.close());
  await projects.receive({ t: 'project.new', id: frame().id, name: 'New Project' });
  assert.equal(results[0].ok, true, results[0].detail);
  let registry = JSON.parse(readFileSync(linkRegistryFile(f.home), 'utf8'));
  const project = registry.projects['New Project'];
  assert.equal(project.transport, 't3'); assert.equal(project.t3ThreadId, 'thread-new-project'); assert.equal(project.t3ProjectId, 'project-new-project'); assert.equal(project.leadSessionId, undefined);
  const added = path.join(f.home, 'Documents/GitHub/Existing'); mkdirSync(added);
  execFileSync('git', ['init', '-b', 'main', added], { stdio: 'ignore' });
  execFileSync('git', ['-C', added, 'remote', 'add', 'origin', 'https://github.com/acme/Existing.git']);
  const add = frame().id;
  await projects.receive({ t: 'project.add', id: add, repo: 'acme/Existing' });
  assert.equal(results[1].ok, true, results[1].detail);
  registry = JSON.parse(readFileSync(linkRegistryFile(f.home), 'utf8'));
  assert.equal(registry.projects.Existing.t3ThreadId, 'thread-existing');
  await startT3Project(f.config, 'New Project', project.path, 'Marketing');
  assert.deepEqual(calls().filter(a => a[1] !== '--help'), [
    ['new-project', 'New Project', '--path', project.path, '--json'],
    ['new-project', 'Existing', '--path', added, '--json'],
    ['new-project', 'New Project', '--department', 'Marketing', '--json'],
  ]);
  assert.deepEqual(turns.sends.map(s => s.message), [STUDIO_PROMPT, MAIN_LEAD_PROMPT]);
  await registered(f, add);
  assert.deepEqual(readdirSync(path.join(requestsDir(f.home), 'done')), [`${add}.json`]);
  assert.equal(projectRegistry(f.config).projects.Existing.localState, 'present');
});
test('B9 greeting reads the first run assistant answer without sending a new turn', async t => {
  const f = fixture(t), fake = await fakeT3(t, f.home, { tool: name => {
    assert.equal(name, 't3_thread_read');
    return { thread: thread({ latestRunId: 'first' }), items: [
      { position: 0, runId: 'other', type: 'assistant_message', createdBy: 'agent', text: 'wrong' },
      { position: 1, runId: 'first', type: 'assistant_message', createdBy: 'agent', text: 'Welcome' },
    ], hasMore: false };
  } });
  assert.equal(await t3Greeting(f.home, 'thread', new AbortController().signal, fake.client), 'Welcome');
});
test('T3 Studio stays private with its images and live helpers, then opens on the same lead with a gong', async t => {
  const f = fixture(t), calls = command(f), turns = projectTurns();
  writeFileSync(f.config.projectsFile, JSON.stringify({ newProjectTransport: 't3', projects: {} }));
  const fake = await fakeT3(t, f.home, turns);
  let finishKickoff!: () => void;
  const office = studioFixture(t, ms => {
    assert.equal(ms, STUDIO_KICKOFF_MS);
    return new Promise<void>(resolve => { finishKickoff = resolve; });
  });
  office.admit(f.config.computerId);
  const node = office.ctx.hq.mac!.projectNode('owner')!;
  office.building.add = async (repo, by) => {
    const dir = path.join(office.dir, 'public');
    mkdirSync(dir);
    return office.building.addLocal({ id: 'public', dir, repo, name: 'Studio Test', addedBy: by, addedAt: Date.now() });
  };
  const results: ProjectResult[] = [], gitCommands: string[][] = [];
  const newLink = () => new LinkProjects(f.config, r => results.push(r), async (bin, args, dir) => {
    gitCommands.push([bin, ...args]);
    if (bin === 'git' && args[0] === 'init') execFileSync(bin, args, { cwd: dir, stdio: 'ignore' });
    return '';
  }, async () => assert.fail('T3 never starts an app lead'), fake.client);
  let link = newLink();
  t.after(() => link.close());
  const name = 'Studio Test', id = frame().id;
  office.studio.submit(office.owner, { t: 'studio.new', id, name });
  const start = office.ws.sent.at(-1);
  turns.loseNextReply();
  await link.receive(start);
  assert.equal(results.at(-1)?.ok, false);
  await office.studio.accept(node, 'owner', results.at(-1));
  const registry = projectRegistry(f.config);
  const registeredProject = registry.projects[name];
  assert.equal(registeredProject.office, 'draft');
  assert.equal(registeredProject.claudeAccount, 'claude-phase-one', 'the authoritative entry came from the fake harness');
  const [entry] = macEntries(registry);
  assert.equal(entry.project.localState, 'draft');
  assert.equal(entry.t3ThreadId, 'thread-studio-test');
  assert.equal(entry.project.hasMainLead, true);
  const design = path.join(entry.path, '.agent-office');
  mkdirSync(path.join(design, 'design'));
  writeFileSync(path.join(design, 'design/home.png'), png);
  writeFileSync(path.join(design, 'draft.json'), JSON.stringify({ screens: [
    { id: 'home', title: 'First screen', status: 'approved', image: 'design/home.png' },
  ] }));

  // Retry from the UI after a lost reply and a link restart. The new Office id uses the same T3 id.
  link.close(); link = newLink();
  office.studio.submit(office.owner, { t: 'studio.new', id: frame().id, name });
  await link.receive(office.ws.sent.at(-1));
  assert.equal(results.at(-1)?.ok, true);
  assert.equal(results.at(-1)?.greeting, 'Welcome from the Office prompt');
  assert.equal(calls().filter(args => args[1] === name).length, 1);
  assert.equal(turns.runs.size, 1);
  const images = new Map();
  const child = (id: string, status = 'running', parentThreadId = entry.t3ThreadId) =>
    thread({ threadId: id, parentThreadId, status, relationshipToParent: 'subagent', settled: false });
  let threads = [thread({ threadId: entry.t3ThreadId }), child('designer'), child('finished', 'completed'), child('elsewhere', 'running', 'other')];
  const publish = async () => {
    const snapshot = await macSnapshot(f.config, { images, isAlive: () => true, t3: async () => threads });
    office.ws.frame(snapshot);
    return snapshot;
  };
  await publish();
  await office.studio.accept(node, 'owner', results.at(-1));
  const draft = office.building.list().find(floor => floor.draft)!;
  const state = () => office.studio.state(draft.id, 'owner', { enabled: false, canStart: false });
  const [image] = images.get(0).values();
  for (const packet of imageFrames(image)) office.ws.frame({ ...packet, t: 'hq.image', projectIndex: 0, computerId: f.config.computerId });
  assert.deepEqual(state().here?.boards.screens[0].image, image.meta);
  assert.deepEqual(office.studio.image(draft.id, 'owner', image.meta.hash)?.bytes, image.bytes);
  for (const viewer of [office.manager, office.coworker]) {
    assert.equal(office.ctx.floorVisible(draft.id, viewer), false);
    assert.equal(office.ctx.floorInfos(viewer).some(floor => floor.id === draft.id), false);
    assert.equal(office.studio.image(draft.id, viewer.accountId, image.meta.hash), undefined);
    assert.ok(!JSON.stringify(talkView(office.ctx, viewer)).includes(name));
    assert.ok(!JSON.stringify(hqView(office.ctx, office.ctx.floors.get('hq'), viewer) ?? null).includes(name));
  }
  const live = new T3Live(f.config, activity => office.ws.frame(activity), new Clock(), async () => threads);
  t.after(() => live.close());
  assert.equal(state().here?.designers, 0);
  await live.poll();
  assert.equal(state().here?.designers, 1);
  threads.push(child('second'), child('third'));
  await live.poll();
  assert.equal(state().here?.designers, 2);
  threads = [threads[0]];
  await live.poll();
  assert.equal(state().here?.designers, 0);
  const runs = path.join(f.stateDirectory, 'runs');
  mkdirSync(runs, { recursive: true });
  writeFileSync(path.join(runs, '1234-abcd.json'), JSON.stringify({
    schema: 1, pid: 1234, folder: entry.path, provider: 'codex', role: 'designer', title: 'Home screen',
  }));
  await publish();
  assert.equal(state().here?.designers, 1);

  const openId = frame().id;
  office.owner.peer.floor = draft.id;
  office.ctx.goToFloor = (c, target) => {
    c.peer.floor = target.id;
    office.sent.push({ t: 'floor.enter', to: c.accountId, floorId: target.id });
  };
  office.studio.submit(office.owner, { t: 'studio.open', id: openId, project: name, confirm: name });
  const open = office.ws.sent.at(-1);
  await link.receive(open);
  assert.equal(results.at(-1)?.ok, true, results.at(-1)?.detail);
  await registered(f, openId);
  const [promoted] = macEntries(projectRegistry(f.config));
  assert.equal(promoted.project.localState, 'present');
  assert.equal(promoted.t3ThreadId, entry.t3ThreadId);
  assert.equal(promoted.project.repo, 'PhaseOneVenturesAI/studio-test');
  assert.ok(existsSync(path.join(entry.path, 'design/screens/home.png')));
  await publish();
  assert.deepEqual(office.studio.image(draft.id, 'owner', image.meta.hash)?.bytes, image.bytes);

  const opening = office.studio.accept(node, 'owner', results.at(-1));
  await delay(0);
  assert.equal(office.owner.peer.floor, draft.id);
  assert.deepEqual(office.sent.filter(m => m.t === 'drafts.kicked'), [{ t: 'drafts.kicked', to: 'owner', floorId: draft.id, name, by: office.ctx.hq.ownerName }]);
  assert.equal(office.sent.some(m => m.t === 'gong'), false);
  finishKickoff();
  await opening;
  assert.equal(office.owner.peer.floor, 'public');
  assert.equal(office.ctx.floorInfos(office.manager).find(floor => floor.id === 'public')?.isNew, true);
  assert.equal(office.building.list().some(floor => floor.id === draft.id), false);
  const entryIndex = office.sent.findIndex(m => m.t === 'floor.enter');
  assert.ok(entryIndex >= 0 && entryIndex < office.sent.findIndex(m => m.t === 'gong'));
  assert.deepEqual(office.studio.state('public', 'owner', { enabled: false, canStart: false }).launched?.screens, ['First screen']);

  link.close(); link = newLink();
  await link.receive(open);
  assert.equal(results.at(-1)?.ok, true);
  assert.equal(gitCommands.filter(([bin]) => bin === 'gh').length, 1);
  assert.deepEqual(turns.sends.map(s => [s.threadId, s.mode, s.message]), [
    [entry.t3ThreadId, 'queue', STUDIO_PROMPT],
    [entry.t3ThreadId, 'queue', STUDIO_PROMPT],
    [entry.t3ThreadId, 'queue', MAIN_LEAD_PROMPT],
    [entry.t3ThreadId, 'queue', MAIN_LEAD_PROMPT],
  ]);
  assert.equal(turns.runs.size, 2, 'retries use the original T3 request ids for both phases');
});
test('T3 ids accept the real thread and run shapes (colon and percent) but nothing path- or space-like', async () => {
  const { t3Id } = await import('../src/server/link/t3/registry.js');
  for (const id of ['mcp:83662cb6-cd09-42b9-bbea-496400e4e58e', 'run:thread:mcp%3A83662cb6-cd09-42b9-bbea-496400e4e58e:ordinal:1', 'ce062cd8-aedb-4833-b74c-d6f42f62109d']) assert.equal(t3Id(id), id);
  for (const id of ['a/b', 'a b', '', 'x'.repeat(257), '../x', 'a\nb']) assert.equal(t3Id(id), undefined, JSON.stringify(id));
});
