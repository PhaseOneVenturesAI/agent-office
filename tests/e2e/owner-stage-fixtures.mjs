import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { failedDisposals } from './owner-stage-lifecycle.mjs';

const rootPattern = /^office-owner-e2e-[A-Za-z0-9]+$/;
const manifestSuffix = '.cleanup.json';
export const runtimeMode = 'approval-required';
export const projectId = value => typeof value === 'string' && /^[\w-]{1,256}$/.test(value);
export const threadId = value => typeof value === 'string' && /^[\w.:%-]{1,256}$/.test(value);

export function fixturePaths(root, tag) {
  assert.ok(path.isAbsolute(root) && rootPattern.test(path.basename(root)), 'Expected a disposable staging directory');
  assert.match(tag, /^[a-f0-9]{8}$/, 'Invalid staging run tag');
  const studioName = `OfficeE2E-${tag}`;
  const talkName = `Staging Talk ${tag}`;
  return {
    root, tag, studioName, talkName, manifest: root + manifestSuffix,
    projects: {
      studio: { dir: path.join(root, 'link-home', 'Documents/GitHub', studioName), titles: { studio: `${studioName} · Lead` } },
      talk: { dir: path.join(root, 'fixtures', talkName), titles: { main: `${talkName} · Main lead`, department: `${talkName} · Marketing` } },
    },
  };
}

function writeJournal(stage, data) {
  const next = `${stage.manifest}.${randomUUID()}`;
  try {
    writeFileSync(next, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(next, stage.manifest);
  } finally { rmSync(next, { force: true }); }
}

const readJournal = stage => JSON.parse(readFileSync(stage.manifest, 'utf8'));
function updateJournal(stage, change) {
  const journal = readJournal(stage);
  change(journal);
  writeJournal(stage, journal);
}

export function initializeJournal(stage) {
  writeJournal(stage, { schema: 1, tag: stage.tag, runnerPid: process.pid, projects: {} });
}

function statOrMissing(file) {
  try { return lstatSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export function retainedStage(file) {
  const absolute = path.resolve(file);
  const dir = realpathSync(path.dirname(absolute));
  const name = path.basename(absolute);
  const rootName = name.slice(0, -manifestSuffix.length);
  assert.ok(dir === realpathSync(os.tmpdir()) && name.endsWith(manifestSuffix) && rootPattern.test(rootName),
    'Use the cleanup manifest printed by this staging harness');
  const root = path.join(dir, rootName);
  const manifest = root + manifestSuffix;
  const folder = statOrMissing(root);
  const stat = statOrMissing(manifest);
  if (!folder && !stat) return;
  assert.ok(!folder || (folder.isDirectory() && folder.uid === process.getuid() && (folder.mode & 0o077) === 0), 'Unsafe staging directory');
  assert.ok(stat?.isFile() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0, 'Missing or unsafe cleanup manifest');
  const data = readJournal({ manifest });
  assert.equal(data?.schema, 1, 'Invalid cleanup manifest');
  const stage = fixturePaths(root, data.tag);
  assert.ok(data.projects && typeof data.projects === 'object' && !Array.isArray(data.projects), 'Invalid staging projects');
  for (const [kind, entry] of Object.entries(data.projects)) {
    assert.ok(Object.hasOwn(stage.projects, kind) && (entry?.id === null || projectId(entry?.id)), 'Invalid staging project');
    for (const [role, id] of Object.entries(entry.threads)) {
      assert.ok(Object.hasOwn(stage.projects[kind].titles, role) && (id === null || threadId(id)), 'Invalid staging thread');
    }
  }
  if (data.runnerPid !== null) {
    assert.ok(Number.isSafeInteger(data.runnerPid) && data.runnerPid > 0, 'Invalid staging runner');
    try { process.kill(data.runnerPid, 0); }
    catch (error) { if (error.code === 'ESRCH') return stage; throw error; }
    throw Error('The staging runner is still active. Retry after it exits.');
  }
  return stage;
}

export async function disposeStage(stage, steps) {
  const failed = await failedDisposals(steps);
  if (!failed.length) {
    try {
      rmSync(stage.root, { force: true, recursive: true });
      rmSync(stage.manifest, { force: true });
      return;
    } catch { failed.push('staging files'); }
  }
  try { updateJournal(stage, data => { data.runnerPid = null; }); }
  catch { /* Preserve the last journal on disk for retry after this process exits. */ }
  const error = Error(`Staging cleanup could not finish (${failed.join(', ')}).`);
  error.cleanupManifest = stage.manifest;
  throw error;
}

async function list(client, tool, args, field) {
  const rows = [];
  let cursor;
  for (let page = 0; page < 100; page++) {
    const result = await client.call(tool, { ...args, limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    assert.ok(Array.isArray(result[field]), 'Invalid T3 fixture listing');
    rows.push(...result[field]);
    if (result.nextCursor == null) return rows;
    assert.ok(Number.isSafeInteger(result.nextCursor) && result.nextCursor > (cursor ?? -1), 'T3 fixture listing did not advance');
    cursor = result.nextCursor;
  }
  throw Error('Could not finish the T3 fixture listing');
}

async function findProject(client, spec, recordedId) {
  const projects = await list(client, 't3_project_list', {}, 'projects');
  const matches = projects.filter(p => p.workspaceRoot === spec.dir && !p.deletedAt);
  assert.ok(matches.length < 2, 'Multiple T3 projects use the disposable workspace');
  const [project] = matches;
  if (project) assert.ok(projectId(project.id) && (!recordedId || recordedId === project.id), 'T3 project identity changed');
  return project;
}

async function projectThreads(client, id) {
  const threads = await list(client, 't3_thread_list', { projectId: id, includeSubagents: true }, 'threads');
  return threads.filter(t => t.projectId === id);
}

export function t3Fixtures(client, stage, native, signal) {
  const registered = new Map();
  const verified = new Map();
  const active = () => signal?.throwIfAborted();
  return {
    async addProject(kind) {
      active();
      const spec = stage.projects[kind];
      assert.equal(realpathSync(spec.dir), spec.dir, 'Use an isolated T3 workspace');
      updateJournal(stage, data => {
        assert.ok(!Object.hasOwn(data.projects, kind), 'This disposable project was already attempted');
        data.projects[kind] = { id: null, threads: {} };
      });
      let id;
      try { id = await native.add(spec.dir); }
      catch { /* Native CLI output can be lost after T3 registers the project. */ }
      const project = projectId(id)
        ? await client.call('t3_project_read', { projectId: id })
        : await findProject(client, spec);
      assert.ok(projectId(project?.id) && project.workspaceRoot === spec.dir && !project.deletedAt && (!id || id === project.id),
        'T3 did not confirm the disposable project');
      updateJournal(stage, data => { data.projects[kind].id = project.id; });
      registered.set(kind, project.id);
      return project.id;
    },
    async launch(kind, role, firstPrompt) {
      active();
      const title = stage.projects[kind]?.titles[role];
      const id = registered.get(kind);
      assert.ok(title && id, 'T3 launch requires a registered disposable project');
      updateJournal(stage, data => {
        assert.ok(!Object.hasOwn(data.projects[kind].threads, role), 'This disposable thread was already attempted');
        data.projects[kind].threads[role] = null;
      });
      // Keep the thread idle until T3 reports the requested mode on the saved thread.
      const request = { projectId: id, title, generateTitle: false, runtimeMode,
        modelSelection: { provider: 'claudeAgent', model: 'claude-opus-5-5' }, clientRequestId: randomUUID() };
      let launched;
      for (let attempt = 0; attempt < 3; attempt++) {
        try { launched = await client.call('t3_thread_launch', request); break; }
        catch (error) {
          active();
          if (attempt === 2 || error.message !== 'Could not read the T3 response') break;
          await delay(1000, undefined, { signal });
        }
      }
      if (!threadId(launched?.threadId) || launched.projectId !== id) {
        const matches = (await projectThreads(client, id)).filter(t => t.title === title);
        assert.ok(matches.length === 1 && threadId(matches[0].threadId), 'Could not reconcile the disposable T3 launch');
        [launched] = matches;
      }
      updateJournal(stage, data => { data.projects[kind].threads[role] = launched.threadId; });
      active();
      const { thread } = await client.call('t3_thread_read', { threadId: launched.threadId, limit: 1, maxCharsPerItem: 1 });
      assert.ok(thread?.threadId === launched.threadId && thread.projectId === id && thread.title === title && !thread.archived,
        'T3 did not confirm the disposable thread identity');
      assert.ok(thread.runtimeMode === runtimeMode, `T3 did not confirm ${runtimeMode} for the disposable ${role} thread`);
      active();
      if (firstPrompt !== undefined) {
        await client.call('t3_thread_send', { threadId: thread.threadId, message: firstPrompt, clientRequestId: randomUUID(), mode: 'queue' });
      }
      const receipt = { projectId: id, threadId: thread.threadId, runtimeMode };
      verified.set(role, receipt);
      return receipt;
    },
    thread: role => verified.get(role),
    writable: id => !!id && [...verified.values()].some(t => t.threadId === id),
    modes: () => Object.fromEntries([...verified].map(([role, receipt]) => [role, receipt.runtimeMode])),
    async cleanup() {
      const { projects } = readJournal(stage);
      const failed = await failedDisposals(Object.entries(projects).map(([kind, entry]) => [kind, async () => {
        const spec = stage.projects[kind];
        const project = await findProject(client, spec, entry.id);
        if (!project) return;
        const attempts = Object.entries(entry.threads);
        const threads = await projectThreads(client, project.id);
        const isOurs = t => threadId(t.threadId) && attempts.some(([role, id]) => id === t.threadId || spec.titles[role] === t.title);
        const archiveFailed = await failedDisposals(threads.filter(isOurs).map(t => [t.threadId, async () => {
          const { thread } = await client.call('t3_thread_read', { threadId: t.threadId, limit: 1, maxCharsPerItem: 1 });
          assert.ok(thread?.threadId === t.threadId && thread.projectId === project.id && isOurs(thread), 'Cleanup thread is outside this run');
          if (!thread.archived) await client.call('t3_thread_organize', { threadId: t.threadId, action: 'archive' });
        }]));
        assert.ok(threads.every(isOurs) && !archiveFailed.length, 'T3 project has unarchived or unexpected threads');
        await native.remove(project.id);
      }]));
      assert.ok(!failed.length, `Could not archive threads or remove disposable T3 projects (${failed.join(', ')})`);
    },
  };
}
