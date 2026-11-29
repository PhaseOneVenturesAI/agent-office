import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fixture, frame } from './support/link-talk.js';
import { LinkProjects } from '../src/server/link/projects.js';
import { linkRegistryFile } from '../src/server/link/project-registry.js';
import { B9_REQUIRED, startT3Project } from '../src/server/link/t3/availability.js';
import { fakeT3, thread } from './support/t3.js';
import { t3Greeting } from '../src/server/link/t3/greeting.js';
function command(f: ReturnType<typeof fixture>, help = 'usage: new-project [--path PATH] [--department {Marketing}] [--json] name') {
  const bin = path.join(f.home, 'Documents/GitHub/AgentHarness/bin/agent-harness'), calls = path.join(f.home, 'calls.jsonl');
  mkdirSync(path.dirname(bin), { recursive: true });
  writeFileSync(bin, `#!${process.execPath}\nimport fs from 'node:fs';\nconst args = process.argv.slice(2);\nif (args[0] === 'office-requests') process.exit(0);\nfs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');\nconsole.log(args[1] === '--help' ? ${JSON.stringify(help)} : JSON.stringify({t3ProjectId:'project-b9',t3ThreadId:'thread-b9'}));\n`, { mode: 0o700 });
  return () => readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l));
}
test('B9 help gate checks all flags before any project mutation', async t => {
  const f = fixture(t), results: any[] = [];
  command(f, 'usage: new-project [--path PATH] [--json] name');
  writeFileSync(f.config.projectsFile, JSON.stringify({ newProjectTransport: 't3', projects: {} }));
  const projects = new LinkProjects(f.config, r => results.push(r), async () => assert.fail('mutation'), async () => assert.fail('app'));
  await projects.receive({ t: 'project.new', id: frame().id, name: 'New' });
  assert.equal(results[0].detail, B9_REQUIRED); assert.equal(existsSync(path.join(f.home, 'Documents/GitHub/New')), false);
});
test('B9 New, Add and department use exact argv, private link registry records T3 ids', async t => {
  const f = fixture(t), calls = command(f), results: any[] = [];
  writeFileSync(f.config.projectsFile, JSON.stringify({ newProjectTransport: 't3', projects: {} }));
  const projects = new LinkProjects(f.config, r => results.push(r), async () => '', async () => assert.fail('app start'));
  t.after(() => projects.close());
  await projects.receive({ t: 'project.new', id: frame().id, name: 'New Project' });
  assert.equal(results[0].ok, true, results[0].detail);
  let registry = JSON.parse(readFileSync(linkRegistryFile(f.home), 'utf8'));
  const project = registry.projects['New Project'];
  assert.equal(project.transport, 't3'); assert.equal(project.t3ThreadId, 'thread-b9'); assert.equal(project.t3ProjectId, 'project-b9'); assert.equal(project.leadSessionId, undefined);
  const added = path.join(f.home, 'Documents/GitHub/Existing'); mkdirSync(added);
  execFileSync('git', ['init', '-b', 'main', added], { stdio: 'ignore' });
  execFileSync('git', ['-C', added, 'remote', 'add', 'origin', 'https://github.com/acme/Existing.git']);
  await projects.receive({ t: 'project.add', id: frame().id, repo: 'acme/Existing' });
  assert.equal(results[1].ok, true, results[1].detail);
  registry = JSON.parse(readFileSync(linkRegistryFile(f.home), 'utf8'));
  assert.equal(registry.projects.Existing.t3ThreadId, 'thread-b9');
  await startT3Project(f.config, 'New Project', project.path, 'Marketing');
  assert.deepEqual(calls().filter(a => a[1] !== '--help'), [
    ['new-project', 'New Project', '--path', project.path, '--json'],
    ['new-project', 'Existing', '--path', added, '--json'],
    ['new-project', 'New Project', '--department', 'Marketing', '--json'],
  ]);
  // B9 registers T3 projects in projects.json itself; the link files no second registration request.
  const requests = path.join(f.home, 'Library/Application Support/AgentHarness/office-requests');
  assert.equal(existsSync(requests) ? (await import('node:fs')).readdirSync(requests).filter(n => n.endsWith('.json')).length : 0, 0);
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
test('T3 ids accept the real thread and run shapes (colon and percent) but nothing path- or space-like', async () => {
  const { t3Id } = await import('../src/server/link/t3/registry.js');
  for (const id of ['mcp:83662cb6-cd09-42b9-bbea-496400e4e58e', 'run:thread:mcp%3A83662cb6-cd09-42b9-bbea-496400e4e58e:ordinal:1', 'ce062cd8-aedb-4833-b74c-d6f42f62109d']) assert.equal(t3Id(id), id);
  for (const id of ['a/b', 'a b', '', 'x'.repeat(257), '../x', 'a\nb']) assert.equal(t3Id(id), undefined, JSON.stringify(id));
});
