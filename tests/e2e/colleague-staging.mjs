// Production client and server, disposable local office, and no off-host provider calls.
// After building: node --import tsx tests/e2e/colleague-staging.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { accounts, manager, owner, root, secondManager, secondTeammate, stage, startOffice, teammate } from './colleague-fixtures.mjs';
import { connect, floorBoundary, queueBoundary, retiredIntegration } from './colleague-protocol.mjs';
import { boardsAndWorker, chatBetween, colleague, floorChecks, hireAndTerminal, hostedLimits, hostedMenu, launchBrowser,
  phoneChecks, queueAdd, queueRemove, screenShare, voiceBetween, westWall } from './colleague-browser.mjs';
import { phoneQueueWalk } from './colleague-queue-phone.mjs';

const label = process.env.COLLEAGUE_E2E_LABEL || '';
assert.match(label, /^[a-z0-9-]*$/);
assert.ok(existsSync(join(root, 'dist/public/index.html')), 'Build the client first with npm run build');
const output = join(root, '.paradev/shots-hosted-only', label);
mkdirSync(output, { recursive: true });
const savePath = join(output, 'report.json');
const report = { route: JSON.parse(process.env.COLLEAGUE_E2E_ROUTE || 'null'),
  head: execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  roles: Object.fromEntries(accounts.map(a => [a.key, a.name])), checks: [], screenshots: [] };
const shot = async (name, page) => {
  const path = join(output, `${name}.png`);
  await page.screenshot({ path, animations: 'disabled' });
  report.screenshots.push(relative(root, path));
};

async function check(viewers, name, run) {
  const roles = Array.isArray(viewers) ? viewers : [viewers];
  try {
    const evidence = await run();
    for (const role of roles) report.checks.push({ role, name, result: 'pass', ...(evidence ? { evidence } : {}) });
    console.log(`PASS ${roles.join(', ')} / ${name}`);
    return evidence;
  } catch (error) {
    const reason = error instanceof Error ? (error.stack ?? error.message) : String(error);
    for (const role of roles) report.checks.push({ role, name, result: 'fail', reason });
    console.error(`FAIL ${roles.join(', ')} / ${name}\n${reason}`);
  } finally {
    writeFileSync(savePath, JSON.stringify(report, null, 2) + '\n');
  }
}

function filesOf(dir) {
  return new Map(readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name)).map(file => [relative(dir, file), readFileSync(file)]));
}

async function upgrade(legacy) {
  const sandbox = stage({ legacy });
  const original = filesOf(join(sandbox.dir, 'pre-removal'));
  const accountFile = join(sandbox.data, 'accounts.json');
  const accountsOf = () => {
    const state = JSON.parse(readFileSync(accountFile, 'utf8'));
    return { ...state, accounts: state.accounts.map(({ lastSeenAt, ...account }) => account) };
  };
  const accountsBefore = accountsOf();
  const queueBefore = readFileSync(sandbox.queueFile);
  const log = join(output, `upgrade-${legacy}.log`);
  let office;
  try {
    office = await startOffice(sandbox, log);
    for (const account of accounts) {
      const socket = await connect(office.url, sandbox, account, 'plimbo');
      try {
        await floorBoundary(socket);
        assert.equal(socket.welcome.queue.tasks[0]?.id, 'preserved-task');
        const nodeState = await socket.wait(f => f.t === 'nodes');
        assert.deepEqual(nodeState.state.nodes, []);
        if (account === owner) {
          await retiredIntegration(office.url, socket);
          const book = await socket.request({ t: 'floor.go', floor: 'draft-archive' }, f => f.t === 'floor.enter');
          assert.deepEqual(book.designBook?.screens, ['Welcome screen']);
          assert.ok(socket.welcome.floors.find(f => f.id === 'draft-archive')?.isNew);
        }
      } finally { socket.close(); }
    }
    assert.equal(await office.stop(), 0);
    assert.doesNotMatch(readFileSync(log, 'utf8'), /invalid|couldn't|blocked staging network|(?:^|\n)Error:/i);
    const current = filesOf(sandbox.data);
    for (const [file, expected] of original) assert.deepEqual(current.get(file), expected, file);
    assert.deepEqual(accountsOf(), accountsBefore, 'account identities, roles and credentials are preserved across sign-in');
    assert.deepEqual(readFileSync(sandbox.queueFile), queueBefore);
    return { filesVerified: [...original.keys(), 'accounts.json', 'plimbo/.agent-office/queue.json'].sort() };
  } finally {
    await office?.stop();
    sandbox.cleanup();
  }
}

async function run() {
  const sandbox = stage();
  const desktops = new Map();
  let office, browser;
  try {
    office = await startOffice(sandbox, join(output, 'office.log'));
    const { url } = office;
    for (const account of accounts) {
      await check(account.key, 'Hosted server account, role and floor list', async () => {
        const socket = await connect(url, sandbox, account, 'plimbo');
        try { return await floorBoundary(socket); }
        finally { socket.close(); }
      });
    }

    browser = await launchBrowser();
    const checkIsolation = ({ account, errors, blocked }) => check(account.key, '3D console and off-origin isolation', () => {
      assert.deepEqual(errors, []);
      assert.deepEqual(blocked, []);
    });
    for (const account of [secondTeammate, secondManager, owner, manager, teammate]) {
      const key = account.key;
      let client;
      await check(key, '3D sign-in and account avatar at 1280px', async () => {
        client = await colleague(browser, url, sandbox, account);
        return { width: 1280 };
      });
      if (!client) continue;
      desktops.set(key, client);
      await check(key, 'Public floors, elevator rides and hosted menu', async () => ({
        ...await floorChecks(client, shot), ...await hostedMenu(client),
      }));
      await check(key, 'West wall and machine display without retired fixtures', () => westWall(client, shot));
      await check(key, 'Issue and PR boards and worker sharing', () => boardsAndWorker(client, shot));
      if (![owner, manager, teammate].includes(account)) {
        await checkIsolation(client);
        await client.context.close();
        desktops.delete(key);
      }
    }
    const admin = desktops.get(owner.key);
    const pair = [desktops.get(manager.key), desktops.get(teammate.key)];
    if (admin && pair[1]) {
      await check([owner.key, teammate.key], 'Text chat with verified names and colours', () => chatBetween(admin, pair[1]));
      await check([owner.key, teammate.key], 'WebRTC audio in both directions, proximity and floor isolation', async () => {
        const voice = await voiceBetween(admin, pair[1], () => shot('owner-voice-1280', admin.page));
        assert.equal(voice.crossFloorConnection, false);
        return voice;
      });
      await check(owner.key, 'Hire a hosted worker and send live terminal input', () => hireAndTerminal(admin, shot));
      await check(owner.key, 'Admin queue add and remove', async () => {
        const task = await queueAdd(admin, shot, { expand: false });
        await queueRemove(admin, task);
        return { removed: task.id };
      });
      await check(owner.key, 'Hosted plan limits and provider tabs', () => hostedLimits(admin, shot));
    }
    if (pair.every(Boolean)) {
      await check([manager.key, teammate.key], 'Screen share and remote TV', () => screenShare(...pair));
      const tasks = [];
      for (const client of pair) tasks.push(await check(client.account.key, 'Create and expand a queued task', () => queueAdd(client, shot)));
      if (tasks.every(Boolean)) {
        for (const [index, client] of pair.entries()) {
          await check(client.account.key, 'Queue ownership and queue limit boundaries', async () => {
            const socket = await connect(url, sandbox, client.account, 'plimbo');
            try { return await queueBoundary(socket, tasks[1 - index]); }
            finally { socket.close(); }
          });
        }
        for (const [index, client] of pair.entries()) {
          await check(client.account.key, 'Cancel own queued task', () => queueRemove(client, tasks[index]));
        }
      }
    }

    for (const client of desktops.values()) {
      await checkIsolation(client);
      await client.context.close();
    }

    await check([teammate.key, secondTeammate.key], '400px queue ownership, refusal, reload and removal', () =>
      phoneQueueWalk(browser, url, sandbox, (name, page) => shot(`queue-phone-${name}`, page)));

    for (const account of [owner, manager, teammate]) {
      await check(account.key, '/lite Access sign-in, floor picker and queue at 400px', async () => {
        const phone = await colleague(browser, url, sandbox, account, { lite: true });
        try {
          const result = await phoneChecks(phone, shot);
          if (account === owner) await check(owner.key, '400px hire and live terminal', () => hireAndTerminal(phone, shot, { lite: true }));
          assert.deepEqual(phone.errors, []);
          assert.deepEqual(phone.blocked, []);
          return result;
        } finally { await phone.context.close(); }
      });
    }
  } finally {
    await browser?.close();
    await office?.stop();
    sandbox.cleanup();
  }
}

if (process.env.COLLEAGUE_E2E_UPGRADE_ONLY !== '1') await check('all', 'Staging office and browser lifecycle', run);
for (const mode of ['valid', 'malformed']) {
  await check('all', `Hosted upgrade preserves ${mode} retired data and opens only public floors`, () => upgrade(mode));
}
const failed = report.checks.filter(c => c.result === 'fail').length;
console.log(`${report.checks.length - failed} passed, ${failed} failed. Evidence: ${relative(root, savePath)}`);
if (failed) process.exitCode = 1;
