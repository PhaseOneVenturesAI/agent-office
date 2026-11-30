import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { b9FailureCode, b9FailureLine, safeDiagnostic } from './e2e/owner-stage-errors.mjs';
import { disposeStage, fixturePaths, initializeJournal, retainedStage, runtimeMode, t3Fixtures } from './e2e/owner-stage-fixtures.mjs';

function stageFor(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'office-owner-e2e-')));
  const stage = fixturePaths(root, '1234abcd');
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(stage.manifest, { force: true });
  });
  for (const spec of Object.values(stage.projects)) mkdirSync(spec.dir, { recursive: true });
  initializeJournal(stage);
  return stage;
}

type Project = { id: string; workspaceRoot: string };
type Thread = { threadId: string; projectId: string; title: string; runtimeMode?: string; archived: boolean };

function fakeT3() {
  const projects: Project[] = [{ id: 'owner-project', workspaceRoot: '/owner/project' }];
  const threads: Thread[] = [{ threadId: 'mcp:owner', projectId: 'owner-project', title: 'Cofounder', runtimeMode: 'auto', archived: false }];
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const behavior = { mode: runtimeMode as string | undefined, launch: 'valid', threadsUnavailable: false, archiveUnavailable: false, removeUnavailable: false };
  const native = {
    async add(dir: string) {
      const id = `staging-${projects.length}`;
      projects.push({ id, workspaceRoot: dir });
      return id;
    },
    async remove(id: string) {
      assert.notEqual(id, 'owner-project');
      calls.push({ tool: 'remove', args: { id } });
      if (behavior.removeUnavailable) throw Error('T3 CLI unavailable');
      assert.ok(threads.every(t => t.projectId !== id || t.archived));
      projects.splice(projects.findIndex(project => project.id === id), 1);
    },
  };
  const client = {
    async call(tool: string, args: Record<string, unknown>) {
      calls.push({ tool, args });
      switch (tool) {
        case 't3_project_read': return projects.find(p => p.id === args.projectId);
        case 't3_project_list': return { projects, nextCursor: null };
        case 't3_thread_launch': {
          const existing = threads.find(t => t.projectId === args.projectId && t.title === args.title);
          const thread = existing ?? { threadId: `mcp:staging-${threads.length}`, projectId: args.projectId as string,
            title: args.title as string, runtimeMode: behavior.mode, archived: false };
          if (!existing) threads.push(thread);
          if (behavior.launch === 'timeout') throw Error('Could not read the T3 response');
          if (behavior.launch === 'malformed') return { projectId: thread.projectId };
          return thread;
        }
        case 't3_thread_list':
          if (behavior.threadsUnavailable) throw Error('T3 thread list unavailable');
          return { threads: threads.filter(t => t.projectId === args.projectId && !t.archived), nextCursor: null };
        case 't3_thread_read': return { thread: threads.find(t => t.threadId === args.threadId) };
        case 't3_thread_send':
          assert.ok(threads.some(t => t.threadId === args.threadId && t.runtimeMode === runtimeMode));
          return { runId: 'disposable-run' };
        case 't3_thread_organize': {
          assert.equal(args.action, 'archive');
          assert.notEqual(args.threadId, 'mcp:owner');
          const thread = threads.find(t => t.threadId === args.threadId);
          assert.ok(thread);
          if (behavior.archiveUnavailable) throw Error('Could not archive');
          thread.archived = true;
          return {};
        }
        default: throw Error(`Unexpected T3 test call ${tool}`);
      }
    },
  };
  return { client, native, calls, behavior, threads, projects };
}

test('B9 saves only an allowlisted error even if stdout and stderr contain credentials', () => {
  const secrets = ['Authorization: Bearer fake-bearer-value', 'token=fake-access-value', 'sk-fake-test-api-abcdef',
    '~/.agent-office/link/t3-oauth.json', '/Users/staging/.claude-info/.credentials.json'];
  const result = { status: 1, stdout: JSON.stringify({ attempted: `Start T3 thread ${secrets.join(' ')}`, error: secrets.join('\n') }), stderr: secrets.join('\n') };
  assert.equal(b9FailureCode(result), 'B9_THREAD_FAILED');
  assert.equal(b9FailureLine(b9FailureCode(result)), 'B9_THREAD_FAILED AgentHarness could not start the verified Studio thread.');
  assert.equal(b9FailureLine(result.stderr), 'B9_FAILED AgentHarness could not complete New project.');
  assert.equal(b9FailureCode({ ...result, stdout: 'unstructured stderr is never returned' }), 'B9_FAILED');
  assert.equal(b9FailureCode({ ...result, error: { code: 'ETIMEDOUT' } }), 'B9_TIMEOUT');
});

test('report diagnostics remove auth values, key shapes and protected home paths', () => {
  const diagnostic = [
    'Authorization: Bearer short-auth-value', 'Basic dGVzdDpwYXNz', 'access_token="private test token"',
    'Authorization="opaque-auth-value"', 'apiKey: tiny-demo-key', 'sk-fake-test-key', 'ghp_FAKE0123456789',
    'q9W2eR4tY6uI8oP0aS2dF4gH6jK8lZ0x', '~/.agent-office/link/t3-oauth.json',
    '/Users/fake/.claude-info/.credentials.json', '/Users/fake/.claude/settings.json',
  ].join('\n');
  const report = safeDiagnostic(`Setup failed.\n${diagnostic}`);
  assert.match(report, /^Setup failed\. Authorization: \[redacted\]/);
  assert.doesNotMatch(report, /short-auth-value|dGVzdDpwYXNz|private test token|opaque-auth-value|tiny-demo-key|sk-fake|ghp_FAKE|q9W2|\.agent-office|\.claude/);
  assert.doesNotMatch(report, /\n/);
});

test('talk, department and Studio threads launch idle in approval-required and are verified before use', async t => {
  const stage = stageFor(t);
  const fake = fakeT3();
  const fixtures = t3Fixtures(fake.client, stage, fake.native);
  await fixtures.addProject('talk');
  await fixtures.launch('talk', 'main');
  await fixtures.launch('talk', 'department');
  await fixtures.addProject('studio');
  fake.behavior.launch = 'malformed';
  const studio = await fixtures.launch('studio', 'studio', 'Disposable first prompt');
  assert.deepEqual(fixtures.modes(), { main: runtimeMode, department: runtimeMode, studio: runtimeMode });
  assert.ok(fixtures.writable(studio.threadId));
  assert.equal(fixtures.writable('mcp:owner'), false);
  const launches = fake.calls.filter(c => c.tool === 't3_thread_launch');
  assert.equal(launches.length, 3);
  for (const { args } of launches) {
    assert.equal(args.runtimeMode, runtimeMode);
    assert.ok(!Object.hasOwn(args, 'message'));
  }
  const read = fake.calls.findIndex(c => c.tool === 't3_thread_read' && c.args.threadId === studio.threadId);
  const send = fake.calls.findIndex(c => c.tool === 't3_thread_send' && c.args.threadId === studio.threadId);
  assert.ok(read >= 0 && read < send);
});

test('a missing or elevated T3 mode blocks the prompt and disallows relay writes', async t => {
  for (const mode of ['auto', undefined]) {
    const stage = stageFor(t);
    const fake = fakeT3();
    const fixtures = t3Fixtures(fake.client, stage, fake.native);
    await fixtures.addProject('studio');
    fake.behavior.mode = mode;
    await assert.rejects(fixtures.launch('studio', 'studio', 'Disposable first prompt'), /did not confirm approval-required/);
    assert.deepEqual(fixtures.modes(), {});
    assert.ok(!fixtures.writable(fake.threads[1].threadId));
    assert.equal(fake.calls.some(c => c.tool === 't3_thread_send'), false);
    await disposeStage(stage, [['T3 fixtures', () => fixtures.cleanup()]]);
    assert.equal(fake.threads[1].archived, true);
  }
});

test('retained launch intent finds a Studio thread after T3 times out without returning its id', async t => {
  const stage = stageFor(t);
  const fake = fakeT3();
  const fixtures = t3Fixtures(fake.client, stage, fake.native);
  await fixtures.addProject('studio');
  fake.behavior.launch = 'timeout';
  fake.behavior.threadsUnavailable = true;
  await assert.rejects(fixtures.launch('studio', 'studio', 'Disposable first prompt'), /thread list unavailable/);
  const journal = JSON.parse(readFileSync(stage.manifest, 'utf8'));
  assert.equal(journal.projects.studio.threads.studio, null);
  assert.equal(new Set(fake.calls.filter(c => c.tool === 't3_thread_launch').map(c => c.args.clientRequestId)).size, 1);
  await assert.rejects(disposeStage(stage, [['T3 fixtures', () => fixtures.cleanup()]]), { cleanupManifest: stage.manifest });
  assert.equal(existsSync(stage.root), true);
  fake.behavior.threadsUnavailable = false;
  const retained = retainedStage(stage.manifest);
  const replay = t3Fixtures(fake.client, retained, fake.native);
  await disposeStage(retained, [['T3 fixtures', () => replay.cleanup()]]);
  assert.equal(fake.threads[1].archived, true);
  assert.deepEqual(fake.projects.map(p => p.id), ['owner-project']);
  assert.equal(existsSync(stage.root), false);
  assert.equal(retainedStage(stage.manifest), undefined);
});

test('cleanup retries archive and removal in order and runs all disposals after a child stop fails', async t => {
  const stage = stageFor(t);
  const fake = fakeT3();
  const fixtures = t3Fixtures(fake.client, stage, fake.native);
  await fixtures.addProject('talk');
  await fixtures.launch('talk', 'main');
  assert.throws(() => retainedStage(stage.manifest), /runner is still active/);
  fake.behavior.archiveUnavailable = true;
  let officeStopped = false;
  await assert.rejects(disposeStage(stage, [
    ['Mac link', () => { throw Error('Stop failed'); }],
    ['office', () => { officeStopped = true; }],
    ['T3 fixtures', () => fixtures.cleanup()],
  ]), { cleanupManifest: stage.manifest });
  assert.ok(officeStopped);
  assert.ok(fake.calls.some(c => c.tool === 't3_thread_organize'));
  assert.equal(fake.calls.some(c => c.tool === 'remove'), false);

  fake.behavior.archiveUnavailable = false;
  fake.behavior.removeUnavailable = true;
  const retained = retainedStage(stage.manifest);
  const replay = t3Fixtures(fake.client, retained, fake.native);
  const retry = () => disposeStage(retained, [['T3 fixtures', () => replay.cleanup()]]);
  await assert.rejects(retry(), { cleanupManifest: stage.manifest });
  assert.equal(existsSync(stage.manifest), true);
  assert.equal(existsSync(stage.root), true);
  assert.equal(fake.threads[1].archived, true);

  fake.behavior.removeUnavailable = false;
  await retry();
  assert.equal(fake.calls.filter(c => c.tool === 't3_thread_organize').length, 2);
  assert.deepEqual(fake.projects.map(p => p.id), ['owner-project']);
  assert.equal(existsSync(stage.root), false);
  assert.equal(retainedStage(stage.manifest), undefined);
});

test('SIGINT and SIGTERM share one cleanup, preserving the first signal exit code', { timeout: 10_000 }, async t => {
  const lifecycle = new URL('./e2e/owner-stage-lifecycle.mjs', import.meta.url).href;
  const commands = [['SIGINT', 'SIGTERM', 130], ['SIGTERM', 'SIGINT', 143]] as const;
  for (const [first, second, exitCode] of commands) {
    const script = `
      import { once } from 'node:events';
      import { handleInterrupts, onceAsync } from ${JSON.stringify(lifecycle)};
      const cleanup = onceAsync(async () => {
        process.send('cleanup');
        await once(process, '${second}');
      });
      const interrupts = handleInterrupts(cleanup);
      const interrupted = once(process, '${first}');
      process.channel.ref();
      process.send('ready');
      await interrupted;
      await cleanup();
      interrupts.remove();
      process.disconnect();
    `;
    const proc = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const messages: unknown[] = [];
    proc.on('message', message => messages.push(message));
    t.after(() => { if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); });
    const exited = once(proc, 'exit');
    const nextMessage = () => Promise.race([once(proc, 'message'), exited]);
    assert.equal((await nextMessage())[0], 'ready');
    const cleaning = nextMessage();
    assert.ok(proc.kill(first));
    assert.equal((await cleaning)[0], 'cleanup');
    assert.ok(proc.kill(second));
    assert.deepEqual(await exited, [exitCode, null]);
    assert.deepEqual(messages, ['ready', 'cleanup']);
  }
});
