import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { t3Relay } from './owner-stage-t3.mjs';

export const repoRoot = path.resolve(import.meta.dirname, '../..');
const processScript = path.join(import.meta.dirname, 'owner-stage-process.mjs');
const fetchScript = path.join(import.meta.dirname, 'owner-stage-fetch.mjs');
const cli = path.join(repoRoot, 'dist/server/server/cli.js');
export const owner = 'Jonathan';
export const manager = 'Staging Manager';
export const leadNames = ['Cofounder', 'Agent Office', 'Skedaddle', 'Product Studio', 'Dispute Beast'];
export const floorDefinitions = [
  ['plimbo', 'Plimbo', 'PhaseOneVenturesAI/Plimbo'],
  ['letsbekind', "Let's Be Kind", 'PhaseOneVenturesAI/LetsBeKind'],
  ['agent-office', 'Agent Office', 'PhaseOneVenturesAI/agent-office'],
  ['skedaddle', 'Skedaddle', 'PhaseOneVenturesAI/Skedaddle'],
  ['runway-monorepo', 'Runway', 'PhaseOneVenturesAI/runway-monorepo'],
];

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const json = (file, data) => writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
const quote = s => `'${s.replaceAll("'", "'\\''")}'`;
export async function until(description, check, timeout = 25_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(250);
  }
  throw Error(`Timed out waiting for ${description}`);
}

function child(args, env) {
  const proc = spawn(process.execPath, args, { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => { proc.once('close', resolve); proc.once('error', () => resolve(-1)); });
  let output = '';
  for (const stream of [proc.stdout, proc.stderr]) stream.on('data', bytes => { output = (output + bytes.toString()).slice(-16000); });
  return {
    async wait(pattern, description, timeout = 65_000) {
      return until(description, () => {
        const result = output.match(pattern);
        if (result) return result[1] ?? result[0];
        if (proc.exitCode !== null || proc.signalCode) throw Error(`${description}: process exited (${proc.exitCode ?? proc.signalCode})`);
      }, timeout);
    },
    async stop() {
      if (proc.exitCode !== null || proc.signalCode) return;
      proc.kill('SIGTERM');
      const expired = setTimeout(() => proc.kill('SIGKILL'), 12_000);
      try { await exited; } finally { clearTimeout(expired); }
    },
  };
}

function stageRepo(dir, repo, env) {
  mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: dir, env, stdio: 'ignore' });
  git('init', '--quiet', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), '# Staging repository checkout\n');
  git('add', 'README.md'); git('commit', '--quiet', '-m', 'Stage repository floor');
  if (repo) git('remote', 'add', 'origin', `https://github.com/${repo}`);
}

function limitHomes(realHome, linkHome, bin, state) {
  for (const dir of ['.claude', '.kimi-code']) {
    if (existsSync(path.join(realHome, dir))) symlinkSync(path.join(realHome, dir), path.join(linkHome, dir));
  }
  const auth = path.join(realHome, '.codex/auth.json');
  if (existsSync(auth)) {
    // Codex needs writable app-server state even for a read. Only auth comes from the real home.
    mkdirSync(path.join(linkHome, '.codex'), { mode: 0o700 });
    symlinkSync(auth, path.join(linkHome, '.codex/auth.json'));
  }
  json(path.join(state, 'config.json'), { limitsHomes: [
    { provider: 'claude', home: path.join(realHome, '.claude'), label: 'jonathan' },
    { provider: 'claude', home: path.join(realHome, '.claude-info'), label: 'info' },
  ] });
  // The production Claude/Codex readers start native CLI processes. Their real account homes
  // are readable, but the test process and tools cannot update the credentials or config there.
  const profile = `(version 1) (allow default) (deny file-write* (subpath ${JSON.stringify(realHome)}))`;
  for (const provider of ['claude', 'codex']) {
    const native = path.join(realHome, '.local/bin', provider);
    if (!existsSync(native)) continue;
    const keychainHome = provider === 'claude' ? `export HOME=${quote(realHome)}\n` : '';
    writeFileSync(path.join(bin, provider), `#!/bin/sh\n${keychainHome}exec /usr/bin/sandbox-exec -p ${quote(profile)} ${quote(native)} "$@"\n`, { mode: 0o700 });
  }
}

export async function stageOffice({ studioOnly = false } = {}) {
  const realHome = realpathSync(os.homedir());
  assert.equal(process.platform, 'darwin', 'Owner staging needs the local macOS T3 application and account homes');
  const installedHarness = path.join(realHome, 'Documents/GitHub/AgentHarness');
  const harnessCode = process.env.OFFICE_STAGE_HARNESS_CODE ? path.resolve(process.env.OFFICE_STAGE_HARNESS_CODE) : installedHarness;
  const source = read(path.join(installedHarness, 'projects.json'));
  assert.ok(existsSync(path.join(repoRoot, 'dist/public/index.html')) && existsSync(cli), 'Build the client and server before running owner staging');
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'office-owner-e2e-')));
  const tempHome = path.join(root, 'link-home');
  const harness = path.join(tempHome, 'Documents/GitHub/AgentHarness');
  const state = path.join(tempHome, '.agent-office/link');
  const bin = path.join(root, 'bin');
  const dataDir = path.join(root, 'office/.agent-office');
  const registry = path.join(harness, 'projects.json');
  const tag = randomUUID().slice(0, 8);
  const studioName = `OfficeE2E-${tag}`;
  const talkName = `Staging Talk ${tag}`;
  const studio = path.join(tempHome, 'Documents/GitHub', studioName);
  const manifest = path.join(root, 't3-fixtures.json');
  const password = `staging-${randomUUID()}`;
  const env = {
    HOME: tempHome, TMPDIR: path.join(root, 'tmp'), PATH: [bin, path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    USER: os.userInfo().username, LANG: 'en_US.UTF-8', TERM: 'dumb', SHELL: '/bin/sh',
    GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Office Staging', GIT_AUTHOR_EMAIL: 'staging@example.invalid',
    GIT_COMMITTER_NAME: 'Office Staging', GIT_COMMITTER_EMAIL: 'staging@example.invalid',
    OWNER_STAGE_ROOT: root, OWNER_STAGE_PROJECT: studio, OWNER_STAGE_REPO: `PhaseOneVenturesAI/${studioName.toLowerCase()}`,
    OWNER_STAGE_MANIFEST: manifest, OWNER_STAGE_T3_BIN: path.join(realHome, '.local/bin/t3'), OWNER_STAGE_T3_BASE: path.join(realHome, '.t3'),
    AGENT_HARNESS_PROJECTS: registry, AGENT_OFFICE_HQ_OWNER: owner, AGENT_OFFICE_HQ_MANAGERS: manager,
    AGENT_OFFICE_HOME: path.dirname(dataDir), AGENT_OFFICE_PROJECTS: path.join(root, 'server-repos'),
    OWNER_STAGE_PASSWORD: password, OWNER_STAGE_PAIR_ATTESTATION: randomUUID(),
  };
  let t3, office, link;
  const close = async () => {
    try { await Promise.all([link?.stop(), office?.stop()]); await t3?.close(); }
    finally { rmSync(root, { force: true, recursive: true }); }
  };
  try {
    for (const dir of [env.TMPDIR, bin, dataDir, state, path.join(harness, 'bin'), env.AGENT_OFFICE_PROJECTS]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const stub of ['gh', 't3']) writeFileSync(path.join(bin, stub), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(processScript)} ${stub} "$@"\n`, { mode: 0o700 });
    // Run the installed B9 implementation against its own new registry. Only the two source files
    // it imports are staged. The real AgentHarness project registry is never on a write path.
    for (const file of ['new_project.py', 'office_requests.py']) copyFileSync(path.join(harnessCode, file), path.join(harness, file));
    writeFileSync(path.join(harness, 'bin/agent-harness'), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(processScript)} b9 "$@"\n`, { mode: 0o700 });
    writeFileSync(path.join(harness, 'doctor.py'), '# Test needs come from disposable T3 questions.\n', { mode: 0o600 });
    limitHomes(realHome, tempHome, bin, state);
    const floors = floorDefinitions.map(([id, name, repo], palette) => {
      const dir = path.join(root, 'fixtures', id);
      stageRepo(dir, repo, env);
      return { id, name, repo, dir, palette };
    });
    json(path.join(dataDir, 'floors.json'), floors);
    const projects = {};
    const entries = [...leadNames.slice(1), 'Plimbo', 'LetsBeKind'];
    for (const name of entries) {
      const p = source.projects[name];
      assert.ok(p, `Missing ${name} in the owner registry`);
      const floor = floors.find(f => f.name === name || f.id === name.toLowerCase());
      const dir = floor?.dir ?? path.join(root, 'fixtures', name);
      const url = typeof p.url === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(p.url) ? p.url : floor && `https://github.com/${floor.repo}`;
      if (!floor && p.localState !== 'remote-only') stageRepo(dir, url?.split('github.com/')[1], env);
      projects[name] = { path: dir, url, displayName: p.displayName, transport: p.transport, localState: p.localState, office: p.office,
        t3ProjectId: p.t3ProjectId, t3ThreadId: p.t3ThreadId,
        departmentLeads: p.departmentLeads?.filter(d => d.t3ThreadId).map(({ department, title, t3ThreadId }) => ({ department, title, t3ThreadId })),
      };
    }
    const cofounder = { transport: source.cofounder.transport, t3ThreadId: source.cofounder.t3ThreadId };
    for (const name of leadNames) {
      const lead = name === 'Cofounder' ? cofounder : projects[name];
      assert.ok(lead.transport === 't3' && lead.t3ThreadId, `Missing T3 lead for ${name}`);
    }
    for (const name of ['Plimbo', 'LetsBeKind']) assert.equal(projects[name].office, 'hidden', `${name} must be team-owned`);
    t3 = await t3Relay(realHome, { env, manifest, studio });
    let scratch, department, scratchError;
    if (!studioOnly) {
      try {
        scratch = await t3.newScratch(`${talkName} · Main lead`);
        department = await t3.newScratch(`${talkName} · Marketing`);
      } catch (error) { scratchError = error.message; }
    }
    if (scratch) {
      const dir = path.join(root, 'fixtures', talkName); stageRepo(dir, undefined, env);
      projects[talkName] = { path: dir, transport: 't3', t3ProjectId: scratch.projectId, t3ThreadId: scratch.threadId, localState: 'present',
        departmentLeads: department ? [{ department: 'Marketing', title: 'Staging Marketing lead', t3ThreadId: department.threadId }] : [] };
    }
    json(registry, { newProjectTransport: 't3', cofounder, projects });
    // This is the relay's one-run key, not the T3 OAuth access token. T3Client reads the
    // installed grant on demand in the parent process only.
    json(path.join(state, 't3-oauth.json'), { schema: 1, clientId: 'owner-staging', accessToken: t3.key, expiresAt: Date.now() + 2 * 60 * 60_000 });
    office = child([processScript, 'office'], env);
    const origin = await office.wait(/STAGE_ORIGIN=(http:\/\/127\.0\.0\.1:\d+)/, 'local office', 95_000);
    link = child(['--import', fetchScript, cli, 'link', origin], { ...env, OWNER_STAGE_RELAY: t3.url, OWNER_STAGE_ORIGIN: origin });
    const approveUrl = await link.wait(/Approve this Mac: (http:\/\/127\.0\.0\.1:\d+\/\?link=[a-f0-9]{48})/, 'test Mac pairing');
    assert.equal(new URL(approveUrl).origin, origin);
    return {
      root, origin, approveUrl, env, password, t3, cofounder, projects, scratch, department, scratchError, talkName, studioName, studio, tag,
      stopLink: () => link.stop(), close,
    };
  } catch (e) { await close(); throw e; }
}
