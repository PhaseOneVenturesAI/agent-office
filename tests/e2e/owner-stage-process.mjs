// Child entry points for the loopback office and PATH shims. All paths are supplied by owner-stage.mjs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { b9FailureCode } from './owner-stage-errors.mjs';
import { projectId, runtimeMode, threadId } from './owner-stage-fixtures.mjs';

const [mode, ...args] = process.argv.slice(2);
const { OWNER_STAGE_ROOT: root, OWNER_STAGE_PROJECT: studio, OWNER_STAGE_REPO: repo } = process.env;
assert.ok(root && /^office-owner-e2e-[A-Za-z0-9]+$/.test(path.basename(root)), 'Use the staging runner to create an isolated home');
assert.equal(process.env.HOME, path.join(root, 'link-home'));
const git = (...argv) => execFileSync('/usr/bin/git', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const origin = `https://github.com/${repo}`;
const bare = path.join(root, 'kickoff.git');

async function studioRequest(method, params) {
  const url = new URL(process.env.OWNER_STAGE_RELAY);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === '/mcp'
    && !url.username && !url.password && !url.search && !url.hash, 'Expected the staging relay');
  const state = path.join(process.env.HOME, '.agent-office/link/t3-oauth.json');
  const { accessToken } = JSON.parse(readFileSync(state, 'utf8'));
  assert.ok(/^[a-f0-9-]{36}$/.test(accessToken), 'Expected a disposable relay key');
  try {
    const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55_000),
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const { result } = await response.json();
    if (response.ok && result) return result;
  } catch { /* B9 receives a fixed error and no HTTP or subprocess diagnostics. */ }
  throw Error('The staging T3 relay could not complete the Studio request');
}

if (mode === 'office') {
  const { Accounts } = await import('../../dist/server/server/accounts.js');
  const { loadConfig } = await import('../../dist/server/server/config.js');
  const { startServer } = await import('../../dist/server/server/server.js');
  const { CloudflareAccess } = await import('../../dist/server/server/cloudflare.js');
  const email = 'office-owner@example.invalid';
  const attest = process.env.OWNER_STAGE_PAIR_ATTESTATION;
  assert.match(attest, /^[a-f0-9-]{36}$/);
  // Emulate the edge's identity only for this link's first loopback pairing request. Local
  // browser authentication and owner approval still take the production route.
  CloudflareAccess.prototype.emailOf = async req => req.socket.remoteAddress === '127.0.0.1'
    && req.url === '/api/mac-link/pair' && req.headers['x-office-staging-attestation'] === attest ? email : undefined;
  const cfg = loadConfig(['--host', '127.0.0.1', '--no-open', '--cf-access', 'owner-staging', '--cf-access-aud', 'staging-audience']);
  const accounts = new Accounts(cfg.dataDir);
  const password = process.env.OWNER_STAGE_PASSWORD;
  const owner = process.env.AGENT_OFFICE_HQ_OWNER;
  for (const [name, role] of [[owner, 'admin'], [process.env.AGENT_OFFICE_HQ_MANAGERS, 'member']]) {
    const invite = accounts.invite('staging', role, name);
    assert.equal(typeof invite, 'object');
    assert.equal(typeof await accounts.join(invite.token, name, password), 'object');
  }
  accounts.setSharedPassword(false);
  // Studio checks for an Access-enabled office and an email on the owner account. Seed that
  // metadata on the disposable account. Sign-in still goes through /api/login and scrypt.
  const file = path.join(cfg.dataDir, 'accounts.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.accounts.find(a => a.name === owner).email = email;
  writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
  const office = await startServer({ ...cfg, port: 0 });
  process.once('SIGTERM', async () => { await office.shutdown(); process.exit(0); });
  console.log(`STAGE_ORIGIN=http://127.0.0.1:${office.server.address().port}`);
} else if (mode === 'b9') {
  const help = args.length === 2 && args[0] === 'new-project' && args[1] === '--help';
  if (!help) assert.deepEqual(args, ['new-project', path.basename(studio), '--path', studio, '--json']);
  const script = path.join(process.env.HOME, 'Documents/GitHub/AgentHarness/new_project.py');
  const result = spawnSync('python3', [script, ...args.slice(1)], { encoding: 'utf8', timeout: 110_000, killSignal: 'SIGKILL' });
  if (result.status === 0 && help) process.stdout.write(result.stdout);
  else {
    let payload;
    try { payload = JSON.parse(result.stdout); } catch { /* Handled as an invalid or failed response below. */ }
    if (result.status === 0 && payload?.ok === true && projectId(payload.t3ProjectId) && threadId(payload.t3ThreadId)) {
      process.stdout.write(JSON.stringify({ t3ProjectId: payload.t3ProjectId, t3ThreadId: payload.t3ThreadId }));
    } else {
      writeFileSync(path.join(root, 'b9-failure-code'), `${b9FailureCode(result)}\n`, { mode: 0o600 });
      process.exitCode = 1;
    }
  }
} else if (mode === 'gh') {
  const [command, action, target, dest] = args;
  if (command === 'repo' && action === 'create') {
    assert.deepEqual(args, ['repo', 'create', repo, '--private', '--source', '.', '--push']);
    assert.equal(realpathSync(process.cwd()), studio);
    git('clone', '--quiet', '--bare', studio, bare);
    git('remote', 'add', 'origin', origin);
    appendFileSync(path.join(root, 'github-fixture.log'), 'repo create\n');
  } else if (command === 'repo' && action === 'view' && target.toLowerCase() === repo.toLowerCase() && existsSync(bare)) {
    console.log(JSON.stringify({ nameWithOwner: repo, isEmpty: false }));
  } else if (command === 'repo' && action === 'clone' && target === repo) {
    assert.equal(dest, path.join(root, 'server-repos', repo));
    git('clone', '--quiet', bare, dest);
    git('-C', dest, 'remote', 'set-url', 'origin', origin);
    appendFileSync(path.join(root, 'github-fixture.log'), 'repo clone\n');
  } else if (['pr', 'issue'].includes(command) && action === 'list') {
    console.log('[]');
  } else process.exitCode = 1;
} else if (mode === 't3') {
  // B9 keeps its CLI contract. The parent owns T3 mutations and their cleanup journal.
  assert.equal(realpathSync(process.cwd()), studio);
  const [command, action] = args;
  if (command === 'project' && action === 'add') {
    assert.deepEqual(args, ['project', 'add', studio]);
    const result = await studioRequest('owner-stage/studio-project');
    assert.ok(projectId(result.projectId), 'Expected the registered staging project');
    process.stdout.write(JSON.stringify({ projectId: result.projectId }));
  } else if (command === 'thread' && action === 'start') {
    const title = `${path.basename(studio)} · Lead`;
    assert.deepEqual(args, ['thread', 'start', '--title', title, '--provider', 'claudeAgent', '--model', 'claude-opus-5-5', '--json', studio, '-']);
    writeFileSync(path.join(studio, 'AGENTS.md'), '# Disposable Office staging project\n\nA test will forward Studio and main lead prompts here. Reply briefly. Leave work to the test harness. Keep all actions in this disposable folder and do not contact other threads, start workers, make network requests, or publish anything.\n', { flag: 'wx' });
    const result = await studioRequest('owner-stage/studio-thread', { message: readFileSync(0, 'utf8') });
    assert.ok(threadId(result.threadId) && result.runtimeMode === runtimeMode, 'Expected a verified staging thread');
    process.stdout.write(JSON.stringify({ threadId: result.threadId }));
  } else process.exitCode = 1;
} else throw Error('Unknown staging child process');
