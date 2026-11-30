import assert from 'node:assert/strict';
import { fork, execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, scryptSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { pitchImageUrl } from '../../src/shared/protocol/pitch.ts';
import { cleanImage } from '../../src/server/drafts/image-format.ts';
import { macSignature, macTokenHash } from '../../src/server/hq/wire.ts';
import { imageFrames, png } from '../support/draft-board.ts';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const accessIssuer = 'https://colleague-staging.cloudflareaccess.com';
export const accessAudience = 'colleague-staging';
export const draftName = 'Staging Studio';
export const issueTitle = 'Document the test elevator';
export const pullTitle = 'Polish the test floor';
export const needsText = 'Fixture owner’s private decision text';
export const ownerLimit = 'staging-owner-plan';
export const helperTitle = 'Check the elevator placards';
export const workerTask = 'Verify staging floor signs';
export const blankPiece = 'Lobby walkthrough';
export const stampedPiece = 'Launch deck';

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
  ['runway-monorepo', 'runway-monorepo', 'runway-monorepo'],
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

export function stage({ legacy = 'valid' } = {}) {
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
      AGENT_OFFICE_HQ_OWNER: owner.email, AGENT_OFFICE_HQ_MANAGERS: ` ${manager.name.toUpperCase()}, ${secondManager.email.toUpperCase()} `,
      AGENT_OFFICE_SERVE_HELPER: join(dir, 'no-serve-helper'),
    };
    // Provider discovery falls back to a login shell. Preserve the allow-listed PATH in that path too.
    writeFileSync(env.SHELL, '#!/bin/sh\nif [ "$1 $2 $3" = "-l -i -c" ]; then exec /bin/sh -c "$4"; fi\nexit 1\n', { mode: 0o700 });
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: 'pipe' });
    const password = randomBytes(24).toString('hex');
    const tokenFor = accessFixture(dir);
    const at = Date.now();
    writeJSON(join(data, 'accounts.json'), { sharedPassword: false, invites: [], accounts: accounts.map(a => {
      const salt = randomBytes(16);
      return { id: a.id, name: a.name, role: a.role, email: a.email, createdAt: at, createdBy: 'colleague fixture',
        salt: salt.toString('hex'), hash: scryptSync(password, salt, 32).toString('hex') };
    }) });
    const legacyFile = join(data, 'cubbies.json');
    if (legacy === 'valid') writeJSON(legacyFile, cubbies());
    if (legacy === 'malformed-rows') {
      const rows = cubbies();
      const first = rows.shift();
      writeJSON(legacyFile, [null, 42, { owner: {} }, { owner: first.owner, ownerColor: 'invalid' }, ...rows, first]);
    }
    if (legacy === 'invalid-json') writeFileSync(legacyFile, '[{"interrupted":', { mode: 0o600 });
    writeFileSync(join(bin, 'gh'), `#!${process.execPath}\n${readFileSync(new URL('./fixture-gh.cjs', import.meta.url), 'utf8')}`, { mode: 0o700 });
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nif [ "$1 $2" = 'auth status' ]; then\n  echo '{"loggedIn":true,"email":"claude-fixture@example.test","subscriptionType":"staging"}'\n  exit 0\nfi\nexit 1\n`, { mode: 0o700 });
    const floors = repositories.map((repo, palette) => {
      const dir = join(projects, repo.id);
      mkdirSync(dir);
      git(dir, 'init', '--quiet', '-b', 'main');
      writeFileSync(join(dir, 'README.md'), `# ${repo.title}\n\nLocal staging checkout.\n`);
      git(dir, 'add', 'README.md');
      git(dir, '-c', 'user.name=Office Fixture', '-c', 'user.email=git@example.test', 'commit', '--quiet', '-m', 'Seed local checkout');
      // Matching a repo slug exercises the live floor title path. Git permits only file transport.
      git(dir, 'remote', 'add', 'origin', `https://github.com/${repo.repo}.git`);
      return { id: repo.id, name: repo.name, repo: repo.repo, dir, palette, addedBy: owner.name, addedAt: at };
    });
    writeJSON(join(data, 'floors.json'), floors);
    const floorData = join(floors[0].dir, '.agent-office');
    mkdirSync(floorData);
    writeJSON(join(floorData, 'queue.json'), { maxWorkers: 0, tasks: [] });
    writeJSON(join(floorData, 'workers.json'), [
      { id: 'staging-shared', owner: manager.id, sharedWith: [teammate.id, secondManager.id, secondTeammate.id],
        deskId: 'desk-1', kind: 'agent', provider: 'claude', name: 'Stencil', createdBy: manager.name,
        task: { name: workerTask, summary: 'Check the test project nameplates.' } },
      { id: 'staging-private', owner: manager.id, deskId: 'desk-2', kind: 'agent', provider: 'claude',
        name: 'Private fixture worker', createdBy: manager.name },
    ]);
    return { dir, data, home, projects, env, password, tokenFor, legacyFile, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function startOffice(sandbox, logfile) {
  const log = createWriteStream(logfile);
  const child = fork(new URL('./staging-server.mjs', import.meta.url), [sandbox.dir, sandbox.home, sandbox.projects], {
    cwd: root, env: sandbox.env, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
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

export async function linkFixture(url, sandbox, cookie) {
  const computerId = 'colleague-fixture-computer';
  const body = { computerId, computerName: 'Staging Mac' };
  const pair = await api(url, '/api/mac-link/pair', { body, headers: { 'cf-access-jwt-assertion': sandbox.tokenFor(owner) } });
  assert.equal(pair.status, 200, 'owner fixture pairing request');
  const { id, secret } = await pair.json();
  const approve = await api(url, '/api/mac-link', { cookie, body: { id, action: 'approve' } });
  assert.equal(approve.status, 200, 'owner fixture pairing approval');
  const poll = await api(url, '/api/mac-link/poll', { body: { id, secret } });
  assert.equal(poll.status, 200, 'fixture poll');
  const { token } = await poll.json();
  assert.ok(token, 'local node token issued');
  const mac = await wire(url, '/ws/node', { authorization: `Bearer ${token}` });
  try {
    mac.send({ t: 'hello', host: 'staging-mac', platform: 'fixture', cpus: 1, memGB: 1, providers: [] });
    const ready = await mac.request({ t: 'hq.hello', ...body }, f => f.t === 'hq.ready');
    const { signature, ...binding } = ready;
    assert.equal(signature, macSignature(macTokenHash(token), binding));
    const at = Date.now(), image = cleanImage(png);
    const pitch = { department: 'Marketing', lead: 'Fixture Marketing lead', status: 'ready', version: 'v1',
      brief: { title: 'Fixture launch brief', audience: 'Test readers', goal: 'Verify the read-only gallery', constraints: ['Local data only'] },
      directions: [{ id: 'gallery', title: 'Gallery', summary: 'A fixture direction' }], budget: { session: 10 },
      costs: [{ id: 'render-1', tool: 'Fixture renderer', what: 'First preview', estimate: 2, status: 'asked' },
        { id: 'render-2', tool: 'Fixture renderer', what: 'Second preview', estimate: 3, status: 'asked' }],
      pieces: [{ id: 'deck', kind: 'slides', title: stampedPiece, notes: ['Slide notes from the fixture'], images: [image.meta],
        stamp: { requestId: 'fixture-verdict-1', verdict: 'approve', note: 'Fixture owner approved', at } },
      { id: 'video', kind: 'video', title: blankPiece, notes: [], images: [] }],
    };
    const projects = [
      ...repositories.map((repo, i) => ({ project: { name: repo.title, repo: repo.repo, hasMainLead: true,
        leadStatus: { status: 'busy', updatedAt: at, transport: 't3' },
        needs: { open: 1, items: [needsText], at: new Date(at).toISOString(), stale: false },
        departmentLeads: [{ department: 'Marketing', title: 'Marketing lead' }] },
      ...(i === 0 ? { pitch } : {}), agents: i === 0 ? [{ id: 'harness:fixture-helper', tool: 'codex', role: 'builder',
        task: helperTitle, status: 'working', branch: 'local-test', startedAt: at, departmentIndex: 0 }] : [] })),
      { project: { name: draftName, localState: 'draft', hasMainLead: true, departmentLeads: [] }, agents: [] },
    ];
    const snapshot = () => {
      mac.send({ t: 'ping' });
      mac.send({ t: 'hq.snapshot', computerId, observedAt: Date.now(), projects });
    };
    snapshot();
    for (const frame of imageFrames(image)) mac.send({ t: 'hq.image', computerId, projectIndex: 0, ...frame });
    const refresh = setInterval(snapshot, 15_000).unref();
    return { mac, pitch, image, imagePath: publicationId => pitchImageUrl(publicationId, image.meta.hash), close: () => { clearInterval(refresh); mac.close(); } };
  } catch (error) {
    mac.close();
    throw error;
  }
}
