// Start a disposable production-bundle office and exercise its actual browser and protocol entry points.
// Run after npm run build: node --import tsx tests/e2e/colleague-staging.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { accounts, linkFixture, manager, owner, root, secondTeammate, stage, startOffice, teammate } from './colleague-fixtures.mjs';
import { admitOwner, connect, floorBoundary, hqChatBoundary, leadBoundary, migrated, migrationMode,
  queueBoundary, retiredMessages, studioLinkBoundary } from './colleague-protocol.mjs';
import { boardsAndWorker, chatBetween, colleague, desktopPitch, floorChecks, hqShortcuts, launchBrowser, phoneChecks,
  queueAdd, queueRemove, screenShare, voiceBetween, westWall } from './colleague-browser.mjs';
import { phoneQueueWalk } from './colleague-queue-phone.mjs';

const label = process.env.COLLEAGUE_E2E_LABEL || '';
assert.match(label, /^[a-z0-9-]*$/);
assert.ok(existsSync(join(root, 'dist/public/index.html')), 'Build the client first with npm run build');
const output = join(root, '.paradev/shots-e2e-colleagues', label);
mkdirSync(output, { recursive: true });
const savePath = join(output, 'report.json');
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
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
    return { ok: true, evidence };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    for (const role of roles) report.checks.push({ role, name, result: 'fail', reason });
    console.error(`FAIL ${roles.join(', ')} / ${name}\n${reason}`);
    return { ok: false };
  } finally {
    writeFileSync(savePath, JSON.stringify(report, null, 2) + '\n');
  }
}

async function run() {
  const sandbox = stage();
  const legacy = readFileSync(sandbox.legacyFile);
  const nonOwners = accounts.filter(a => a !== owner);
  const sockets = new Map(), desktops = new Map();
  let office, ownerSocket, link, browser;
  try {
    office = await startOffice(sandbox, join(output, 'office.log'));
    const { url } = office;
    await check('all', 'Eight pre-#129 rows migrate; the legacy file is retained', () => {
      assert.deepEqual(readFileSync(sandbox.legacyFile), legacy);
      return migrated(sandbox);
    });
    ownerSocket = await connect(url, sandbox, owner);
    link = await linkFixture(url, sandbox, ownerSocket.cookie);
    let ownerView;
    const reference = await check('owner', 'Positive controls for Studio, private needs, limits and T3 cost reservation', async () => {
      ownerView = await admitOwner(ownerSocket, link);
      return { studio: ownerView.studio.name, needsVisible: true, macLimitsVisible: true, cost: 'Asked in T3' };
    });
    assert.ok(reference.ok, 'the owner control check must pass before testing role boundaries');

    for (const a of nonOwners) {
      await check(a.key, 'Server role session', async () => {
        const socket = await connect(url, sandbox, a, a.manager ? 'hq' : 'plimbo');
        sockets.set(a.key, socket);
        assert.equal(socket.welcome.floor, a.manager ? 'hq' : 'plimbo');
        return { floor: socket.welcome.floor, role: socket.welcome.me.account.role };
      });
      const socket = sockets.get(a.key);
      if (!socket) continue;
      await check(a.key, 'Server private floor entry and visibility', () => floorBoundary(socket, ownerView.studio));
      await check(a.key, 'Server lead chat, needs and pitch write permissions', () => leadBoundary(socket, ownerSocket, link, ownerView));
      await check(a.key, 'Server Studio, pairing, pitch assets and plan limits', () => studioLinkBoundary(url, sandbox, socket, link, ownerView));
      await check(a.key, 'Retired cubby messages are ignored', () => retiredMessages(socket));
    }
    if (sockets.has(manager.key) && sockets.has(teammate.key)) {
      await check([manager.key, teammate.key], 'HQ room chat is private and absent from teammate history', () =>
        hqChatBoundary(sockets.get(manager.key), sockets.get(teammate.key), ownerSocket, url, sandbox));
    }
    for (const socket of sockets.values()) socket.close();
    sockets.clear();

    browser = await launchBrowser();
    // Open each session in the foreground for its welcome screen, then keep all four connected.
    for (const a of nonOwners) {
      await check(a.key, '3D local sign-in, account name and avatar swatch', async () => {
        const client = await colleague(browser, url, sandbox, a);
        desktops.set(a.key, client);
        return { width: 1280, name: a.name, avatar: a.avatar };
      });
    }
    for (const [key, client] of desktops) {
      await check(key, 'Elevator floor names, private floors and actual rides', () => floorChecks(client, shot));
      await check(key, 'West wall/window collision and retired hall controls', () => westWall(client, shot));
      await check(key, 'Issue and PR boards, task card and worker sharing', () => boardsAndWorker(client, shot));
    }

    const pair = [desktops.get(manager.key), desktops.get(teammate.key)];
    const pairKeys = [manager.key, teammate.key];
    if (pair.every(Boolean)) {
      await check(pairKeys, 'Bidirectional text chat uses verified account names and colours', () => chatBetween(...pair));
      const voice = await check(pairKeys, 'WebRTC audio, push-to-talk, mute, proximity and leave', () => voiceBetween(...pair));
      if (voice.ok) await check(pairKeys, 'WebRTC connection closes when a manager rides into HQ', () => {
        assert.equal(voice.evidence.crossFloorConnection, false, 'media must disconnect across the private floor boundary');
      });
      await check(pairKeys, 'Screen sharing menu, remote viewer and lounge TV entry', () => screenShare(...pair));
      const tasks = [];
      for (const client of pair) {
        const result = await check(client.account.key, 'Create and expand a queued task', () => queueAdd(client, shot));
        tasks.push(result.evidence);
      }
      if (tasks.every(Boolean)) {
        for (const [index, client] of pair.entries()) {
          await check(client.account.key, 'Server queue cancellation and limit permissions', async () => {
            const socket = await connect(url, sandbox, client.account, 'plimbo');
            try { return await queueBoundary(socket, tasks[1 - index]); }
            finally { socket.close(); }
          });
        }
        for (const [index, client] of pair.entries()) {
          await check(client.account.key, 'Cancel own task in the queue', () => queueRemove(client, tasks[index]));
        }
      }
    }

    for (const [key, client] of desktops) {
      const pitch = await check(key, '3D pitch and HQ visibility', () => desktopPitch(client, shot));
      if (client.account.manager && pitch.ok) await check(key, '3D HQ hides project work shortcuts', () => hqShortcuts(client));
      await check(key, '3D browser console and network isolation', () => {
        assert.deepEqual(client.errors, []);
        assert.deepEqual(client.blocked, []);
      });
      await client.context.close();
    }
    desktops.clear();

    await check([teammate.key, secondTeammate.key], '400px queue ownership, refusal, reload and cancellation', () =>
      phoneQueueWalk(browser, url, sandbox, (name, page) => shot(`queue-phone-${name}`, page)));

    for (const a of [manager, teammate]) {
      let phone;
      try {
        await check(a.key, '/lite sign-in and verified identity at 400px', async () => { phone = await colleague(browser, url, sandbox, a, { lite: true }); });
        if (!phone) continue;
        await phoneChecks(phone, shot, (name, f) => check(a.key, name, f));
        await check(a.key, '/lite browser console and network isolation', () => {
          assert.deepEqual(phone.errors, []);
          assert.deepEqual(phone.blocked, []);
        });
      } finally { await phone?.context.close(); }
    }
  } finally {
    await browser?.close();
    for (const socket of sockets.values()) socket.close();
    ownerSocket?.close();
    link?.close();
    await office?.stop();
    sandbox.cleanup();
  }
}

await check('all', 'Staging office and browser lifecycle', run);
for (const [mode, title] of [['missing', 'starts without a cubbies.json'], ['malformed-rows', 'keeps valid colours when legacy rows are malformed'],
  ['invalid-json', 'starts with unreadable legacy JSON and preserves it']]) {
  await check('all', `Migration ${title}`, () => migrationMode(mode, output));
}
const failed = report.checks.filter(c => c.result === 'fail').length;
console.log(`${report.checks.length - failed} passed, ${failed} failed. Evidence: ${relative(root, savePath)}`);
if (failed) process.exitCode = 1;
