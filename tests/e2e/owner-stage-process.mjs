// Child entry points for the loopback office and PATH shims. All paths are supplied by owner-stage.mjs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [mode, ...args] = process.argv.slice(2);
const { OWNER_STAGE_ROOT: root, OWNER_STAGE_PROJECT: studio, OWNER_STAGE_REPO: repo, OWNER_STAGE_MANIFEST: manifest } = process.env;
assert.ok(root && /^office-owner-e2e-[A-Za-z0-9]+$/.test(path.basename(root)), 'Use the staging runner to create an isolated home');
assert.equal(process.env.HOME, path.join(root, 'link-home'));
const git = (...argv) => execFileSync('/usr/bin/git', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const origin = `https://github.com/${repo}`;
const bare = path.join(root, 'kickoff.git');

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
  assert.equal(args[0], 'new-project');
  const script = path.join(process.env.HOME, 'Documents/GitHub/AgentHarness/new_project.py');
  const result = spawnSync('python3', [script, ...args.slice(1)], { encoding: 'utf8', timeout: 110_000 });
  if (result.status) {
    let failure;
    try { failure = JSON.parse(result.stdout); } catch { /* Some failures happen before Python can print JSON. */ }
    const detail = failure?.error ?? result.stderr?.trim() ?? 'B9 did not complete';
    writeFileSync(path.join(root, 'b9-failure.txt'), `${failure?.attempted ?? 'B9'}\n${detail.slice(0, 650)}`, { mode: 0o600 });
  }
  process.stdout.write(result.stdout ?? '');
  process.exitCode = result.status ?? 1;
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
  // The installed B9 calls these two native operations. Restrict them to one disposable
  // project, then record IDs for the MCP relay, which rejects writes to every other thread.
  assert.equal(realpathSync(process.cwd()), studio);
  const [command, action] = args;
  const native = process.env.OWNER_STAGE_T3_BIN;
  const base = process.env.OWNER_STAGE_T3_BASE;
  assert.ok(path.isAbsolute(native) && path.isAbsolute(base));
  if (command === 'project' && action === 'add') {
    assert.deepEqual(args, ['project', 'add', studio]);
    writeFileSync(manifest, JSON.stringify({ projectAttempted: true }), { mode: 0o600, flag: 'wx' });
    const output = execFileSync(native, ['project', 'add', '--base-dir', base, studio], { encoding: 'utf8', timeout: 45_000 });
    const id = output.trim().match(/^Added project ([\w-]+) /)?.[1];
    assert.ok(id, 'Expected a newly registered staging project');
    writeFileSync(manifest, JSON.stringify({ projectId: id }), { mode: 0o600 });
    process.stdout.write(output);
  } else if (command === 'thread' && action === 'start') {
    const saved = JSON.parse(readFileSync(manifest, 'utf8'));
    const title = args[3];
    assert.equal(title, `${path.basename(studio)} · Lead`);
    assert.deepEqual(args, ['thread', 'start', '--title', title, '--provider', 'claudeAgent', '--model', 'claude-opus-5-5', '--json', studio, '-']);
    writeFileSync(path.join(studio, 'AGENTS.md'), '# Disposable Office staging project\n\nA test will forward Studio and main lead prompts here. Reply briefly. Leave work to the test harness. Keep all actions in this disposable folder and do not contact other threads, start workers, make network requests, or publish anything.\n', { flag: 'wx' });
    const output = execFileSync(native, ['thread', 'start', '--base-dir', base, ...args.slice(2)], { encoding: 'utf8', input: readFileSync(0, 'utf8'), timeout: 45_000 });
    const { threadId } = JSON.parse(output);
    assert.match(threadId, /^[\w.:%-]{1,256}$/);
    writeFileSync(manifest, JSON.stringify({ ...saved, lead: threadId }), { mode: 0o600 });
    process.stdout.write(output);
  } else process.exitCode = 1;
} else throw Error('Unknown staging child process');
