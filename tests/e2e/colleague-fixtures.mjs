import assert from 'node:assert/strict';
import { fork, execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, scryptSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const accessIssuer = 'https://colleague-staging.cloudflareaccess.com';
export const accessAudience = 'colleague-staging';
export const issueTitle = 'Document the test elevator';
export const pullTitle = 'Polish the test floor';
export const workerTask = 'Verify staging floor signs';

export const accounts = [
  { key: 'owner', id: 'a000000000000001', name: 'Staging Owner', role: 'admin', avatar: '#ff8a5b', savedColor: '#6c4fd8', color: '#5b3cc4' },
  { key: 'manager-name', id: 'a000000000000002', name: 'Manager Fern', role: 'member', avatar: '#06d6a0', savedColor: '#1f8a7a', color: '#0f7a6b' },
  { key: 'manager-email', id: 'a000000000000003', name: 'Manager Reed', role: 'member', avatar: '#ef476f', savedColor: '#1e40c8', color: '#1e40c8' },
  { key: 'teammate-one', id: 'a000000000000004', name: 'Teammate Ash', role: 'member', avatar: '#ffd166', savedColor: '#c94f8a', color: '#b8327a' },
  { key: 'teammate-two', id: 'a000000000000005', name: 'Teammate Elm', role: 'member', avatar: '#9d4edd', savedColor: '#c2560f', color: '#c2560f' },
].map(a => ({ ...a, email: `${a.key}@example.test`, manager: a.key.startsWith('manager-') }));
export const [owner, manager, secondManager, teammate, secondTeammate] = accounts;

export const repositories = [
  ['plimbo', 'Plimbo', 'plimbo'],
  ['agent-office', 'agent-office', 'agent-office'],
  ['letsbekind', "Let's Be Kind", 'letsbekind'],
  ['skedaddle', 'skedaddle', 'skedaddle'],
  ['draft-archive', 'Archive', 'Archive'],
].map(([id, title, name]) => ({ id, title, name, repo: `fixture-org/${id}` }));

function writeJSON(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}

function accessFixture(dir) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'local-staging-key';
  writeJSON(join(dir, 'access-certs.json'), { keys: [{ ...publicKey.export({ format: 'jwk' }), kid }] });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return account => {
    const claims = `${encode({ alg: 'RS256', kid })}.${encode({ iss: accessIssuer, aud: [accessAudience], exp: Math.floor(Date.now() / 1000) + 300, email: account.email })}`;
    const signature = sign('RSA-SHA256', Buffer.from(claims), privateKey).toString('base64url');
    return `${claims}.${signature}`;
  };
}

// Pre-#129 CubbyRecords shape. All eight records and the people/machines they refer to are synthetic.
function cubbies() {
  return [...accounts, owner, teammate, secondManager].map((account, i) => ({
    id: (i + 1).toString(16).padStart(24, '0'), floorId: repositories[i % repositories.length].id,
    owner: account.id, nodeId: `legacy-node-${i}`, slot: Math.floor(i / repositories.length), leadName: 'Fixture lead',
    look: { skin: 0, hair: 1, style: 2 }, ownerColor: account.savedColor,
    computerId: `legacy-computer-${i}`, computerName: 'Fixture computer',
  }));
}

export function stage({ legacy = false } = {}) {
  // The per-floor PTY hosts use Unix socket paths. Keep even the longest fixture floor path short.
  const dir = realpathSync(mkdtempSync('/tmp/ao-colleague-'));
  try {
    const home = join(dir, 'home'), data = join(home, '.agent-office');
    const bin = join(dir, 'bin'), projects = join(dir, 'projects');
    for (const folder of [data, bin, projects]) mkdirSync(folder, { recursive: true, mode: 0o700 });
    const env = {
      HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), TMPDIR: dir,
      PATH: `${bin}:/usr/bin:/bin`, SHELL: join(bin, 'fixture-shell'), TZ: 'UTC',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
      AGENT_OFFICE_SERVE_HELPER: join(dir, 'no-serve-helper'),
    };
    // Provider discovery falls back to a login shell. Preserve the allow-listed PATH in that path too.
    writeFileSync(env.SHELL, '#!/bin/sh\nif [ "$1 $2 $3" = "-l -i -c" ]; then exec /bin/sh -c "$4"; fi\nexit 1\n', { mode: 0o700 });
    const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { env, stdio: 'pipe' });
    const password = randomBytes(24).toString('hex');
    const tokenFor = accessFixture(dir);
    const at = Date.now();
    writeJSON(join(data, 'accounts.json'), { sharedPassword: false, invites: [], accounts: accounts.map(a => {
      const salt = randomBytes(16);
      return { id: a.id, name: a.name, role: a.role, email: a.email, createdAt: at, createdBy: 'colleague fixture',
        salt: salt.toString('hex'), hash: scryptSync(password, salt, 32).toString('hex') };
    }) });
    writeFileSync(join(bin, 'gh'), `#!${process.execPath}\n${readFileSync(new URL('./fixture-gh.cjs', import.meta.url), 'utf8')}`, { mode: 0o700 });
    const managerHome = join(data, 'homes', manager.id);
    mkdirSync(managerHome, { recursive: true, mode: 0o700 });
    writeJSON(join(managerHome, 'signins.json'), { seen: { claude: 'claude-fixture@example.test' } });
    const codexHome = join(data, 'homes', owner.id, 'codex');
    mkdirSync(codexHome, { recursive: true, mode: 0o700 });
    writeJSON(join(codexHome, 'auth.json'), {});
    for (const provider of ['claude', 'codex']) {
      const stub = readFileSync(new URL('./fixture-provider.cjs', import.meta.url), 'utf8');
      writeFileSync(join(bin, provider), `#!${process.execPath}\n${stub}`, { mode: 0o700 });
    }
    const floors = repositories.map((repo, palette) => {
      const dir = join(projects, repo.id);
      mkdirSync(dir);
      git(dir, 'init', '--quiet', '-b', 'main');
      writeFileSync(join(dir, 'README.md'), `# ${repo.title}\n\nLocal staging checkout.\n`);
      git(dir, 'add', 'README.md');
      git(dir, '-c', 'user.name=Office Fixture', '-c', 'user.email=git@example.test', 'commit', '--quiet', '-m', 'Seed local checkout');
      git(dir, 'remote', 'add', 'origin', `https://github.com/${repo.repo}.git`);
      return { id: repo.id, name: repo.name, repo: repo.repo, dir, palette, addedBy: owner.name, addedAt: at };
    });
    if (legacy) {
      const saved = join(dir, 'pre-removal');
      mkdirSync(join(saved, 'hq/hq'), { recursive: true });
      const studioId = 'studio-abc012abc012abc012abc012';
      mkdirSync(join(saved, 'legacy-drafts', studioId), { recursive: true });
      const retired = [
        { id: 'hq', name: 'HQ', dir: join(data, 'hq/hq') },
        { id: 'hq-2', name: 'Old HQ', dir: join(data, 'hq/hq-2') },
        { id: studioId, name: 'Staging Studio', dir: join(data, 'legacy-drafts', studioId), draft: true },
      ].map((row, i) => ({ ...row, palette: i, addedBy: owner.name, addedAt: at }));
      writeFileSync(join(saved, 'hq/hq/keep.txt'), 'Original private floor contents');
      writeFileSync(join(saved, 'legacy-drafts', studioId, 'keep.txt'), 'Original private draft contents');
      writeJSON(join(saved, 'floors.json'), [...retired, ...floors]);
      writeJSON(join(saved, 'hq.json'), { id: 'hq', createdAt: at });
      writeJSON(join(saved, 'hq-macs.json'), [{ owner: owner.id, floor: 'hq', nodeId: 'retired-node' }]);
      writeJSON(join(saved, 'hq-talk.json'), []);
      writeJSON(join(saved, 'studio.json'), [{ id: studioId, name: 'Staging Studio', owner: owner.id, createdAt: at }]);
      writeJSON(join(saved, 'owner-appearance.json'), { [owner.id]: { color: owner.color } });
      writeJSON(join(saved, 'cubbies.json'), cubbies());
      writeJSON(join(saved, 'drafts.json'), [{ id: 'draft-archive', name: 'Archive', owner: owner.id, createdAt: at - 1000,
        kickedOffAt: at, launched: { at, screens: ['Welcome screen'], brand: { name: 'Archive', colors: ['#1e40c8'] } } }]);
      writeJSON(join(saved, 'nodes.json'), { nodes: [
        { id: 'retired-node', token: 'unused', name: 'Retired private node', owner: owner.id, ownerOnly: true, visibility: 'private' },
      ] });
      if (legacy === 'malformed') {
        for (const file of ['hq.json', 'hq-macs.json', 'hq-talk.json', 'studio.json', 'owner-appearance.json', 'cubbies.json']) {
          writeFileSync(join(saved, file), '{"interrupted":');
        }
      }
      cpSync(saved, data, { recursive: true });
    } else writeJSON(join(data, 'floors.json'), floors);
    const floorData = join(floors[0].dir, '.agent-office');
    mkdirSync(floorData);
    const queueFile = join(floorData, 'queue.json');
    writeJSON(queueFile, { maxWorkers: 0, tasks: legacy ? [{
      id: 'preserved-task', title: 'Preserve the existing queue', prompt: 'Check the fixture after restart.',
      addedBy: owner.name, owner: owner.id, addedAt: at, status: 'queued', provider: 'claude',
    }] : [] });
    writeJSON(join(floorData, 'workers.json'), [
      { id: 'staging-shared', owner: manager.id, sharedWith: [teammate.id, secondManager.id, secondTeammate.id],
        deskId: 'desk-1', kind: 'agent', provider: 'claude', name: 'Stencil', createdBy: manager.name,
        task: { name: workerTask, summary: 'Check the test project nameplates.' } },
      { id: 'staging-private', owner: manager.id, deskId: 'desk-2', kind: 'agent', provider: 'claude',
        name: 'Private fixture worker', createdBy: manager.name },
    ]);
    return { dir, data, home, projects, env, password, tokenFor, queueFile, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function startOffice(sandbox, logfile) {
  const log = createWriteStream(logfile);
  const child = fork(new URL('./staging-server.mjs', import.meta.url), [sandbox.dir, sandbox.home, sandbox.projects], {
    cwd: root, env: sandbox.env, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.once('close', () => log.end());
  let exited = false;
  const closed = once(child, 'exit').then(([code]) => { exited = true; return code; });
  const stop = async () => {
    if (!exited && child.connected) child.disconnect();
    const timeout = new AbortController();
    try {
      const code = await Promise.race([closed, delay(5000, undefined, { signal: timeout.signal })]);
      if (code !== undefined) return code;
      child.kill('SIGKILL');
      return await closed;
    } finally { timeout.abort(); }
  };
  try {
    const timeout = new AbortController();
    const port = await Promise.race([
      once(child, 'message').then(([m]) => m.port),
      closed.then(code => { throw Error(`Office exited before listening (${code}). See ${logfile}`); }),
      delay(20_000, undefined, { signal: timeout.signal }).then(() => { throw Error(`Office startup timed out. See ${logfile}`); }),
    ]).finally(() => timeout.abort());
    assert.ok(Number.isInteger(port) && port > 0);
    return { url: `http://127.0.0.1:${port}`, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function api(url, path, { body, cookie, headers } = {}) {
  return fetch(new URL(path, url), { redirect: 'manual', signal: AbortSignal.timeout(6000),
    method: body === undefined ? 'GET' : 'POST', headers: { ...headers, ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json', origin: url }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}

export async function signIn(url, sandbox, account) {
  const response = await api(url, '/api/login', { body: { name: account.name, password: sandbox.password } });
  assert.equal(response.status, 200, `local login for ${account.name}`);
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie, 'session cookie issued');
  return cookie;
}

export async function wire(url, path, headers = {}) {
  const ws = new WebSocket(new URL(path, url.replace(/^http:/, 'ws:')), { origin: url, headers, handshakeTimeout: 5000 });
  const received = [];
  ws.on('message', raw => received.push(JSON.parse(raw.toString())));
  try { await once(ws, 'open'); } catch (error) { ws.terminate(); throw error; }
  ws.on('error', () => {});
  const send = frame => ws.send(JSON.stringify(frame));
  const wait = async (predicate, after = 0, label = 'WebSocket frame') => {
    const until = Date.now() + 6500;
    while (Date.now() < until && ws.readyState === WebSocket.OPEN) {
      const found = received.slice(after).find(predicate);
      if (found) return found;
      await delay(25);
    }
    throw Error(`${label} timed out. Received types: ${received.slice(after).map(f => f.t).slice(-12).join(', ')}`);
  };
  const request = (frame, predicate) => {
    const after = received.length;
    send(frame);
    return wait(predicate, after, frame.t);
  };
  const barrier = () => request({ t: 'ping', at: Date.now() }, f => f.t === 'pong');
  return { send, wait, request, received, barrier, close: () => ws.close() };
}
