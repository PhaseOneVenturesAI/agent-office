import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { FLOOR, MACHINE_MONITOR, TV } from '../../src/shared/layout.ts';
import { accounts, issueTitle, pullTitle, repositories, workerTask } from './colleague-fixtures.mjs';

const desktop = { width: 1280, height: 800 };
const mobile = { width: 400, height: 844 };
const checkTimeout = 14_000;

export function launchBrowser() {
  const installed = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
  return chromium.launch({ executablePath: process.env.CHROME_BIN || installed || chromium.executablePath(), headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-background-networking', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--enable-unsafe-swiftshader', '--mute-audio',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
}

function browserState({ account, lite }) {
  localStorage.setItem('agent-office.profile', JSON.stringify({ name: 'Unverified display name', color: account.avatar, look: { skin: 0, hair: 1, style: 0 } }));
  localStorage.setItem('agent-office.settings', JSON.stringify({ view: 'first', muted: true, musicMuted: true, notify: false, pushToTalk: true, hud: { workers: true } }));
  if (lite) return;
  // The native chooser is outside headless Chrome. Keep capture and the real outgoing WebRTC track local.
  navigator.mediaDevices.getDisplayMedia = async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    context.fillStyle = '#5b3cc4';
    context.fillRect(0, 0, canvas.width, canvas.height);
    window.stagingDisplayCapture = canvas;
    const stream = canvas.captureStream(10);
    stream.getVideoTracks()[0].requestFrame();
    return stream;
  };
}

export async function colleague(browser, url, sandbox, account, { lite = false } = {}) {
  const context = await browser.newContext({ viewport: lite ? mobile : desktop, isMobile: lite, hasTouch: lite,
    reducedMotion: 'reduce', serviceWorkers: 'block', locale: 'en-US', baseURL: url, ...(lite ? {} : { permissions: ['microphone'] }) });
  const errors = [], received = [], blocked = [];
  let page;
  try {
    await context.route('**/*', route => {
      const target = new URL(route.request().url());
      if (target.origin === url) return route.continue();
      blocked.push(target.origin);
      return route.abort('blockedbyclient');
    });
    await context.addInitScript(browserState, { account, lite });
    page = await context.newPage();
    await page.bringToFront();
    page.setDefaultTimeout(checkTimeout);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('websocket', ws => {
      if (new URL(ws.url()).pathname !== '/ws') return;
      ws.on('framereceived', ({ payload }) => received.push(JSON.parse(payload.toString())));
    });
    if (lite) {
      // Exercise the actual /lite sign-in redirect. This header is signed by the per-run local Access key.
      await page.route('**/api/cf-login', route => route.continue({ headers: { ...route.request().headers(), 'cf-access-jwt-assertion': sandbox.tokenFor(account) } }));
      await page.goto('/lite');
      await page.waitForURL(`${url}/lite`);
      // The initial "No floors yet" option can render before the authenticated welcome.
      await page.locator('#floor option[value="plimbo"]').waitFor({ state: 'attached' });
    } else {
      const response = await context.request.post('/api/login', { data: { name: account.name, password: sandbox.password } });
      assert.equal(response.status(), 200, `password login for ${account.name}`);
      await page.goto('/?3d=1');
      await page.waitForFunction(() => window.__office?.store.you, undefined, { timeout: 40_000, polling: 100 });
      await page.locator('#loading').waitFor({ state: 'hidden', timeout: 40_000 });
      const greeting = page.getByRole('dialog', { name: 'Your sign-ins', exact: true });
      if (await greeting.isVisible()) await close(page, greeting);
      await page.waitForFunction(() => window.__office.player.enabled);
    }
    const me = (await (await context.request.get('/api/whoami')).json()).me;
    assert.deepEqual(me, { admin: account.role === 'admin', account: { id: account.id, name: account.name, role: account.role } });
    const welcome = received.find(f => f.t === 'welcome');
    assert.ok(welcome, 'authenticated socket welcome');
    assert.deepEqual(welcome.me, me);
    const peer = welcome.peers.find(p => p.id === welcome.you);
    assert.equal(peer?.name, account.name, 'verified account name overrides saved display name');
    assert.equal(peer.color, account.avatar);
    assert.equal(!!peer.lite, lite);
    return { account, page, context, received, errors, blocked };
  } catch (error) {
    const client = await page?.evaluate(() => ({ path: location.pathname, visible: !document.hidden, office: !!window.__office,
      floor: window.__office?.store.floor, enabled: window.__office?.player.enabled, you: window.__office?.store.you,
      dialogs: [...document.querySelectorAll('[role="dialog"]')].map(dialog => dialog.getAttribute('aria-label') || dialog.querySelector('h2')?.textContent) })).catch(() => null);
    const welcome = received.find(frame => frame.t === 'welcome');
    await context.close();
    throw new Error(`${account.key}: ${error.message}\n${JSON.stringify({ client, welcomeFloor: welcome?.floor, errors })}`, { cause: error });
  }
}

async function openMenu(page) {
  await page.bringToFront();
  const panel = page.getByRole('menu', { name: 'Menu', exact: true });
  // Tab opens the office menu even while a recently closed window is returning pointer lock.
  if (!(await panel.isVisible())) await page.keyboard.press('Tab');
  await panel.waitFor();
  await page.waitForFunction(() => document.pointerLockElement === null);
  return panel;
}

export async function menu(page, name) {
  await (await openMenu(page)).getByRole('menuitem', { name }).click();
}

export async function close(page, dialog, key = false) {
  const button = dialog.locator('button.close');
  assert.equal(await button.count(), 1);
  if (key) await page.keyboard.press('Escape');
  else await button.click();
  await dialog.waitFor({ state: 'hidden' });
  if (!(await page.getByRole('dialog').count())) await page.waitForFunction(() => !window.__office?.player.canLock || window.__office.player.hasMouse);
}

export async function elevator(page) {
  await menu(page, /^.*Elevator/);
  const dialog = page.getByRole('dialog', { name: 'Elevator' });
  await dialog.waitFor();
  return dialog;
}

export async function ride(page, id, title, dialog) {
  const panel = dialog ?? await elevator(page);
  await panel.getByText(title, { exact: true }).click();
  await page.waitForFunction(floor => window.__office?.store.floor === floor && window.__office.player.enabled, id);
  await page.getByText(`🏢 ${title}`, { exact: true }).waitFor();
}

export async function floorChecks({ account, page }, shot) {
  const panel = await elevator(page);
  const names = await panel.locator('.floor-btn .floor-name').evaluateAll(elements => elements.map(el => el.firstChild.textContent));
  const expected = repositories.map(repo => repo.name);
  assert.deepEqual(names.sort(), [...expected, 'Garage', 'Rooftop bar'].sort());
  assert.equal(await panel.getByRole('button', { name: /New project|Open floor|Link your Mac|Cubby/i }).count(), 0);
  await shot(`${account.key}-elevator-1280`, page);
  await ride(page, 'letsbekind', 'letsbekind', panel);
  await ride(page, 'plimbo', 'plimbo');
  assert.deepEqual((await page.evaluate(() => window.__office.store.floors.map(f => f.name))).sort(), expected.sort());
  return { floorNames: expected };
}

async function stand(page, x, z, targetX, targetZ, pitch = 0) {
  await page.evaluate(([x, z, tx, tz, pitch]) => {
    const player = window.__office.player;
    player.pos.set(x, 0, z);
    player.vy = 0;
    player.camYaw = Math.atan2(x - tx, z - tz);
    player.facing = player.camYaw + Math.PI;
    player.lookPitch = pitch;
    player.updateCamera(true);
  }, [x, z, targetX, targetZ, pitch]);
}

async function lock(page) {
  await page.bringToFront();
  if (!await page.evaluate(() => window.__office.player.hasMouse)) await page.locator('#scene').click({ position: { x: 640, y: 400 } });
  await page.waitForFunction(() => window.__office.player.hasMouse);
}

export async function westWall({ page, account }, shot) {
  await lock(page);
  const geometry = await page.evaluate(() => {
    const { office, scene } = window.__office;
    const named = [];
    scene.traverse(object => { if (/cubby|pitch-room|studio/i.test(object.name)) named.push(object.name); });
    return { named, interactables: office.interactables.map(it => `${it.kind} ${it.label ?? ''}`) };
  });
  assert.deepEqual(geometry.named, []);
  assert.doesNotMatch(geometry.interactables.join('\n'), /cubby/i);
  // Put the player near the former hall. Only standard W/E input moves or interacts.
  for (const z of [-9, -7]) {
    const x = FLOOR.minX + 1.8;
    await stand(page, x, z, FLOOR.minX, z);
    await page.keyboard.down('KeyW');
    try { await page.waitForFunction(start => window.__office.player.pos.x < start - 0.8, x); }
    finally { await page.keyboard.up('KeyW'); }
    assert.ok(await page.evaluate(minX => window.__office.player.pos.x > minX, FLOOR.minX), 'west wall/window blocked walking out');
    await page.keyboard.press('KeyE');
    assert.equal(await page.getByRole('dialog').count(), 0, 'west wall/window offers no removed interaction');
  }
  assert.ok(await page.evaluate(([x, z]) => {
    const screen = window.__office.office.machineScreen;
    return screen && Math.abs(screen.parent.position.x - x) < 0.3 && Math.abs(screen.parent.position.z - z) < 0.3;
  }, [MACHINE_MONITOR.x, MACHINE_MONITOR.z]), 'machine monitor returns to its west-wall position');
  await stand(page, -14.6, -6, FLOOR.minX, -6, 0.1);
  await shot(`${account.key}-west-wall-1280`, page);
}

export async function chatBetween(a, b) {
  for (const [sender, viewer] of [[a, b], [b, a]]) {
    const text = `Local staging message from ${sender.account.name}`;
    await lock(sender.page);
    await sender.page.keyboard.press('KeyT');
    await sender.page.locator('#chat-input').fill(text);
    await sender.page.locator('#chat-input').press('Enter');
    await viewer.page.locator('#chat-log').getByText(text, { exact: false }).waitFor();
    const line = viewer.received.find(f => f.t === 'chat' && f.text === text);
    assert.equal(line?.name, sender.account.name);
    assert.equal(line.color, sender.account.avatar);
  }
}

async function waitForVoice(page, description, predicate, argument, timeout = checkTimeout) {
  try {
    await page.waitForFunction(predicate, argument, { timeout, polling: 100 });
  } catch (cause) {
    throw new Error(`${description}: ${cause.message}`, { cause });
  }
}

export async function voiceBetween(a, b, onConnected) {
  const ids = [a, b].map(c => c.received.find(f => f.t === 'welcome').you);
  const pair = [[a.page, ids[1]], [b.page, ids[0]]];
  const receiveAudio = (page, id, description) => waitForVoice(page, description, async other => {
    const conn = window.__voice.conns.get(other);
    if (conn?.pc.connectionState !== 'connected' || !conn.audioStream?.getAudioTracks().length) return false;
    return [...(await conn.pc.getStats()).values()].some(s => s.type === 'inbound-rtp' && s.kind === 'audio' && s.bytesReceived > 0);
  }, id, 20_000);
  for (const [page] of pair) {
    await lock(page);
    await page.keyboard.press('KeyV');
    await waitForVoice(page, 'Join voice with the microphone muted', () => window.__voice.inVoice && window.__voice.muted);
    await page.keyboard.press('KeyM');
  }
  for (const [page, id] of pair) await receiveAudio(page, id, 'Receive audio from the other browser');
  await onConnected?.();
  for (const [page] of pair) { await lock(page); await page.keyboard.press('KeyM'); }
  await lock(a.page);
  const remoteMuted = (muted) => waitForVoice(b.page, `See the manager’s microphone ${muted ? 'muted' : 'active'}`,
    ([id, flag]) => window.__office.store.peers.get(id)?.muted === flag, [ids[0], muted]);
  await a.page.keyboard.down('KeyV');
  try {
    await waitForVoice(a.page, 'Open the microphone during push-to-talk', id => window.__voice.conns.get(id)?.micSender?.track?.enabled, ids[1]);
    await remoteMuted(false);
  }
  finally { await a.page.keyboard.up('KeyV'); }
  await remoteMuted(true);
  await a.page.keyboard.press('KeyM'); await remoteMuted(false);
  await a.page.keyboard.press('KeyM'); await remoteMuted(true);
  const volume = expected => waitForVoice(a.page, `Set playback volume to ${expected}`,
    ([other, gain]) => (window.__voice.conns.get(other)?.audio.volume ?? 0) === gain, [ids[1], expected]);
  await stand(a.page, 4.5, -7, 4.5, -5);
  await stand(b.page, 5, -7, 5, -5);
  await volume(1);
  await stand(b.page, -16, 4, -16, 6);
  await volume(0.2);
  let crossFloorConnection = false;
  const floorRoundTrips = 2;
  for (let trip = 1; trip <= floorRoundTrips; trip++) {
    await ride(a.page, 'letsbekind', 'letsbekind');
    await volume(0);
    await waitForVoice(b.page, 'See the manager leave the shared floor', id => window.__office.store.peers.get(id)?.floor !== 'plimbo', ids[0]);
    const oldConnections = await Promise.all(pair.map(([page, id]) => page.evaluate(other => window.__voice.conns.has(other), id)));
    crossFloorConnection ||= oldConnections.some(Boolean);
    await ride(a.page, 'plimbo', 'plimbo');
    for (const [page, id] of pair) await receiveAudio(page, id, `Receive audio again after floor round trip ${trip}`);
  }
  for (const [page] of pair) {
    await menu(page, /^.*Leave voice/);
    await waitForVoice(page, 'Leave voice', () => !window.__voice.inVoice);
  }
  for (const [page, id] of pair) await waitForVoice(page, 'See the other browser leave voice', other => window.__office.store.peers.get(other)?.voice === false, id);
  return { audioReceivedBothWays: true, volume: { near: 1, far: 0.2, otherFloor: 0 }, floorRoundTrips, crossFloorConnection };
}

export async function screenShare(a, b) {
  await menu(a.page, /^.*Share screen/);
  await a.page.waitForFunction(() => window.__voice.sharing && window.stagingDisplayCapture);
  try {
    await lock(b.page);
    await b.page.getByTitle('Watch full screen').waitFor();
    await stand(b.page, TV.x - 4.6, TV.z, TV.x, TV.z, 0.05);
    await b.page.waitForFunction(() => document.getElementById('hint').textContent.includes('Office TV'));
    await b.page.keyboard.press('KeyE');
    const tv = b.page.getByRole('dialog', { name: 'Office TV' });
    await tv.getByRole('button', { name: /Share your screen/ }).waitFor();
    await tv.getByRole('button', { name: /Watch full screen/ }).click();
    const dialog = b.page.getByRole('dialog', { name: 'Screen share' });
    await dialog.waitFor();
    assert.equal(await dialog.locator('video').evaluate(el => el.srcObject?.getVideoTracks()[0]?.readyState), 'live');
    await close(b.page, dialog);
  } finally {
    await menu(a.page, /^.*Stop sharing/);
    await a.page.waitForFunction(() => !window.__voice.sharing);
  }
}

export async function boardsAndWorker({ page, account }, shot) {
  await page.locator('#workers').getByText('Stencil', { exact: false }).waitFor();
  const workers = await page.evaluate(() => [...window.__office.store.workers.values()].map(w => ({ name: w.name, title: w.task?.name, ownerName: w.ownerName })));
  assert.deepEqual(workers.find(w => w.name === 'Stencil'), { name: 'Stencil', title: workerTask, ownerName: 'Manager Fern' });
  assert.equal(workers.some(w => w.name === 'Private fixture worker'), account.key === 'manager-name' || account.role === 'admin');
  const z = -10.6 + accounts.indexOf(account) * 2;
  await stand(page, -14, z, -10.5, z + 4.1, -0.05);
  await shot(`${account.key}-1280`, page);
  for (const [name, title, detail, body] of [['Issues', issueTitle, 'Issue #17', 'Fixture issue details.'],
    ['Pull requests', pullTitle, 'Pull request #23', 'Fixture pull request details.']]) {
    await menu(page, new RegExp(`^.*${name}`, 'i'));
    const board = page.getByRole('dialog', { name: `${name} board`, exact: true });
    await board.getByText(title, { exact: true }).click();
    const card = page.getByRole('dialog', { name: detail, exact: true });
    await card.getByText(title, { exact: false }).first().waitFor();
    await card.getByText(body, { exact: true }).waitFor();
    await close(page, card, name === 'Issues');
    if (await board.isVisible()) await close(page, board);
  }
  return { boards: [issueTitle, pullTitle], sharedWorker: 'Stencil', privateWorkerVisible: account.key === 'manager-name' || account.role === 'admin' };
}

export async function queueAdd({ page, account }, shot, { expand = true } = {}) {
  await menu(page, /^.*Task queue/);
  const dialog = page.getByRole('dialog', { name: 'Task queue', exact: true });
  const title = `Fixture task from ${account.name}`;
  const prompt = `${title}\nKeep this second line intact when expanding the task.`;
  await dialog.getByRole('textbox', { name: 'New task' }).fill(prompt);
  await dialog.getByRole('button', { name: 'Add to queue' }).click();
  const row = dialog.locator('li.queued').filter({ has: page.getByText(title, { exact: true }) });
  await row.waitFor();
  if (expand) {
    await row.locator('summary').click();
    const detail = row.locator('.queue-prompt');
    await detail.waitFor();
    assert.equal(await detail.innerText(), prompt);
  }
  await shot(`${account.key}-queue-1280`, page);
  await close(page, dialog);
  const task = await page.evaluate(name => window.__office.store.queue.tasks.find(t => t.title === name), title);
  assert.equal(task.addedBy, account.name);
  assert.equal(task.owner, account.id);
  return task;
}

export async function queueRemove({ page }, task) {
  await menu(page, /^.*Task queue/);
  const dialog = page.getByRole('dialog', { name: 'Task queue', exact: true });
  const row = dialog.locator('li.queued').filter({ hasText: task.title });
  await row.getByRole('button', { name: 'Remove', exact: true }).click();
  await row.waitFor({ state: 'hidden' });
  await close(page, dialog, true);
}

const retiredLabel = /\bHQ\b|Studio|Open floor|New project|Add your project|Link your Mac|Pitch room|Cubbies|Linked leads/i;

export async function hostedMenu({ page }) {
  const panel = await openMenu(page);
  const names = await panel.locator('[role^=menuitem]').allTextContents();
  assert.ok(names.length > 5);
  assert.doesNotMatch(names.join('\n'), retiredLabel);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.waitFor();
  assert.doesNotMatch((await palette.getByRole('option').allTextContents()).join('\n'), retiredLabel);
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.__office.player.hasMouse);
  return { menuItems: names.length };
}

export async function phoneChecks(client, shot) {
  const { page, account } = client;
  const floor = page.getByRole('combobox', { name: 'Floor', exact: true });
  const names = await floor.locator('option').allTextContents();
  for (const repo of repositories) assert.ok(names.some(name => name.includes(repo.name)), repo.name);
  assert.doesNotMatch(await page.locator('body').innerText(), retiredLabel);
  await floor.selectOption('letsbekind');
  await page.waitForFunction(() => window.__lite.store.floor === 'letsbekind');
  await floor.selectOption('plimbo');
  await page.waitForFunction(() => window.__lite.store.floor === 'plimbo');
  await page.locator('#btn-queue').click();
  const queue = page.getByRole('dialog', { name: 'Task queue', exact: true });
  await queue.waitFor();
  assert.equal(await page.evaluate(() => innerWidth === 400 && document.documentElement.scrollWidth <= innerWidth), true);
  await shot(`${account.key}-queue-400`, page);
  await close(page, queue);
  await page.waitForFunction(() => !document.querySelector('#toasts .toast'));
  await shot(`${account.key}-400`, page);
  return { width: 400, floorOptions: names };
}

export async function hireAndTerminal({ account, page, received }, shot, { lite = false } = {}) {
  const previous = await page.evaluate(() => [...(window.__office ?? window.__lite).store.workers.keys()]);
  if (lite) {
    await page.locator('#btn-new').click();
    const prompt = page.getByRole('dialog', { name: /New task/ });
    await prompt.locator('textarea').first().fill('Check the hosted phone terminal');
    await prompt.getByRole('button', { name: 'Hire & start', exact: true }).click();
  } else {
    await page.keyboard.press('ControlOrMeta+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByRole('combobox').fill('Hire a worker');
    await palette.getByRole('option', { name: /Hire a worker/ }).click();
    const prompt = page.getByRole('dialog', { name: /Hire a worker/ });
    await prompt.getByRole('button', { name: 'Hire & start' }).click();
  }
  const worker = await page.waitForFunction(([id, before]) => {
    const { store } = window.__office ?? window.__lite;
    return [...store.workers.values()].find(w => w.owner === id && !before.includes(w.id) && !w.status?.startsWith('sleep'));
  }, [account.id, previous]).then(handle => handle.jsonValue());
  const activeTerminal = page.locator('.xterm-helper-textarea');
  if (!(await activeTerminal.isVisible())) {
    if (lite) await page.locator('li.lite-worker').filter({ hasText: worker.name }).getByRole('button', { name: /open its terminal/i }).click();
    else {
      await page.keyboard.press('ControlOrMeta+k');
      const palette = page.getByRole('dialog', { name: 'Command palette' });
      await palette.getByRole('combobox').fill(worker.name);
      await palette.getByRole('option').filter({ hasText: worker.name }).first().click();
    }
  }
  await activeTerminal.waitFor();
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('Hosted fixture worker ready'));
  await activeTerminal.press('x');
  await activeTerminal.press('Enter');
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('Received: x'));
  assert.ok(received.some(f => f.t === 'term.data' && f.workerId === worker.id), 'worker terminal received actual server frames');
  await page.waitForFunction(() => !document.querySelector('#toasts .toast'));
  await shot(`${account.key}-terminal-${lite ? 400 : 1280}`, page);
  await close(page, page.getByRole('dialog').filter({ has: activeTerminal }));
  return { worker: worker.id, terminalRoundTrip: true };
}

export async function hostedLimits({ page }, shot) {
  if (!(await page.locator('#limits').isVisible())) {
    const menu = await openMenu(page);
    await menu.getByRole('menuitemcheckbox', { name: /Plan limits/ }).click();
    await page.keyboard.press('Escape');
  }
  // Use the supported desktop camera mode with a persistent cursor for HUD clicks.
  await menu(page, /Settings/);
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  const thirdPerson = settings.getByRole('radio', { name: /Third person/ });
  if (!(await thirdPerson.isVisible())) await settings.getByRole('tab', { name: 'You', exact: true }).click();
  await thirdPerson.click();
  await close(page, settings);
  const panel = page.locator('#limits');
  await panel.getByRole('tab', { name: 'Claude' }).click();
  await panel.getByRole('heading', { name: /^Claude limits/ }).waitFor();
  assert.equal(await panel.getByRole('progressbar').first().getAttribute('aria-valuenow'), '25');
  await panel.getByRole('tab', { name: 'Codex' }).click();
  await panel.getByRole('heading', { name: /^Codex limits/ }).waitFor();
  assert.equal(await panel.getByRole('progressbar').first().getAttribute('aria-valuenow'), '42');
  await shot('owner-plan-limits-1280', page);
  await panel.getByRole('tab', { name: 'Claude' }).click();
  return { claudeUsed: 25, codexUsed: 42 };
}
