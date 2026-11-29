import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { fixture, frame } from './support/link-talk.js';
import { LeadTalk } from '../src/server/link/talk.js';
import { sendHeadless } from '../src/server/link/headless.js';
import { resolveTarget } from '../src/server/link/targets.js';
import { macSnapshot } from '../src/server/hq/local/snapshot.js';
import { activityTarget } from '../src/server/link/live-targets.js';
import { LinkProjects } from '../src/server/link/projects.js';
import { fakeT3, thread } from './support/t3.js';
import { tokenFile } from '../src/server/link/t3/token.js';

test('T3 cannot call inbox, headless, live-session resolver or sessions directory, including without a token', async t => {
  const f = fixture(t), sent: any[] = [];
  f.registry({ One: { path: f.project, transport: 't3', t3ThreadId: 'lead-1', leadSessionId: '12345678-1234-1234-1234-123456789abc' } });
  const original = fs.opendirSync;
  const directory = t.mock.method(fs, 'opendirSync', (...args: Parameters<typeof fs.opendirSync>) => {
    assert.ok(!String(args[0]).includes('.claude/sessions'), 'T3 never opens the app sessions directory');
    return original(...args);
  });
  syncBuiltinESMExports(); t.after(() => { directory.mock.restore(); syncBuiltinESMExports(); });
  const forbidden = () => { assert.fail('T3 reached an app transport'); };
  const talk = new LeadTalk(f.config, s => sent.push(s), { platform: 'darwin', live: forbidden, headless: forbidden, inbox: forbidden });
  t.after(() => talk.close());
  talk.receive(frame());
  assert.equal(sent[0].state, 'failed'); assert.equal(sent[0].error, "T3 isn't connected on this Mac");
  const fake = await fakeT3(t, f.home, { tool: name => name === 't3_thread_send' ? { runId: 'run-1' } : { thread: thread(), items: [], hasMore: false } });
  const connected = new LeadTalk(f.config, s => sent.push(s), { platform: 'darwin', t3Client: fake.client, live: forbidden, headless: forbidden, inbox: forbidden });
  connected.receive(frame());
  await new Promise<void>(resolve => { const timer = setInterval(() => { if (sent.some(f => f.path === 't3')) { clearInterval(timer); resolve(); } }, 10); });
  await connected.close();
  assert.equal(sent.at(-1).state, 'delivered');
  await assert.rejects(sendHeadless(f.config, resolveTarget(f.config, { project: 'One' }), frame(), new AbortController().signal), /never be resumed headlessly/);
  await macSnapshot(f.config, { run: async (_bin, args) => args[0] === 'rev-parse' ? f.project : `worktree ${f.project}\0`, t3: async () => undefined });
  assert.equal(activityTarget(f.config, { schema: 1, event: 'Stop', sessionId: 'ephemeral', cwd: f.home }), undefined);
});
test('absent B9 creation switch fails before folders, clone, git or NativeLead mutations', async t => {
  const f = fixture(t), results: any[] = [];
  fs.writeFileSync(f.config.projectsFile, JSON.stringify({ newProjectTransport: 't3', projects: {} }));
  const forbidden = async () => { assert.fail('T3 creation reached an app mutation'); };
  const projects = new LinkProjects(f.config, r => results.push(r), forbidden, forbidden);
  t.after(() => projects.close());
  await projects.receive({ t: 'project.new', id: frame().id, name: 'New' });
  await projects.receive({ t: 'project.add', id: frame().id, repo: 'acme/New' });
  assert.ok(results.every(r => !r.ok && r.detail === 'Starting T3 leads needs agent-harness new-project (harness B9)'));
  assert.equal(fs.existsSync(f.home + '/Documents/GitHub/New'), false);
});
