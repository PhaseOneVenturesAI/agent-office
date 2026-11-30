#!/usr/bin/env node
// Manual only. Runs the built client, a staging server/link, and disposable real T3 threads.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { b9FailureLine, safeDiagnostic } from './owner-stage-errors.mjs';
import { runtimeMode } from './owner-stage-fixtures.mjs';
import { handleInterrupts, onceAsync } from './owner-stage-lifecycle.mjs';
import { retryT3Cleanup } from './owner-stage-t3.mjs';
import { floorDefinitions, leadNames, manager, owner, repoRoot, stageOffice, until as poll } from './owner-stage.mjs';

const scenarios = [
  'Five owner lead statuses', 'HQ chat round trip', 'Main lead question and hand', 'Studio to public repository floor',
  'Four Mac plan rows and stale readings', 'Portfolio details, working glow, department hand', 'Owner phone view', 'Team and repository floors',
];
const selected = new Set(process.env.OFFICE_STAGE_CASE ? process.env.OFFICE_STAGE_CASE.split(',').map(Number) : []);
const included = id => !selected.size || selected.has(id);
const wait = { timeout: 25_000 };
let out, report, signal, stageReady, browserReady, stage, browser, desktop, phone, managerPhone;
const until = (description, check, timeout) => poll(description, check, timeout, signal);
const errorLocation = error => error?.stack?.match(/owner-staging\.mjs:\d+:\d+/)?.[0];
const saveReport = () => writeFileSync(path.join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
const scene = page => page.evaluate(() => {
  const o = window.__office;
  const active = object => { for (let it = object; it; it = it.parent) if (!it.visible) return false; return !!object; };
  const studio = o.scene.getObjectByName('drafts');
  const wall = o.scene.getObjectByName('hq-portfolio');
  const lights = [];
  o.scene.traverseVisible(object => { if (object.isHemisphereLight) lights.push(object.intensity); });
  return {
    wall: wall?.material.map.image.__stageText ?? [], studio: active(studio), lights: Math.max(0, ...lights),
    desks: [...o.office.desks].filter(([id, desk]) => /^desk-(?:[1-9]|1[0-6])$/.test(id) && active(desk.group)).length,
  };
});
const project = (page, name, departmentIndex) => page.evaluate(({ name, departmentIndex }) => {
  const s = (window.__office ?? window.__lite).store;
  return (s.hq?.leads ?? s.leadTalk?.leads ?? []).find(l => name === 'Cofounder' ? l.id === 'cofounder' : l.project === name && l.departmentIndex === departmentIndex);
}, { name, departmentIndex });
const leadButton = (p, name) => p.locator('.lite-leads').getByRole('button', { name: new RegExp(name) });
const dialog = (p, name) => p.getByRole('dialog', { name, exact: true });
const floors = page => page.evaluate(() => (window.__lite ?? window.__office).store.floors.map(({ id, name, repo, draft, isNew, hq }) => ({ id, name, repo, draft, isNew, hq: !!hq })));
const arrived = (page, id, timeout = wait.timeout) => page.waitForFunction(id => (window.__lite ?? window.__office)?.store.floor === id, id, { timeout });

function wireFrames(page) {
  const frames = [];
  page.on('websocket', socket => {
    if (!new URL(socket.url()).pathname.startsWith('/ws')) return;
    socket.on('framereceived', ({ payload }) => {
      try {
        const m = JSON.parse(payload.toString());
        if (['floor.enter', 'gong', 'drafts.kicked', 'project.result'].includes(m.t)) frames.push({ t: m.t, floor: m.floor?.id ?? m.floorId ?? m.floor, ok: m.ok });
      } catch { /* Binary frames are unrelated to these observations. */ }
    });
  });
  return frames;
}

async function account(name, lite) {
  const context = await browser.newContext({ viewport: { width: lite ? 400 : 1280, height: lite ? 844 : 800 }, serviceWorkers: 'block' });
  await context.route('**/*', route => new URL(route.request().url()).origin === stage.origin ? route.continue() : route.abort());
  const login = await context.request.post(`${stage.origin}/api/login`, { data: { name, password: stage.password } });
  assert.ok(login.ok(), `Could not sign in the local ${name} account (${login.status()})`);
  const page = await context.newPage();
  page.stageErrors = [];
  page.on('pageerror', error => page.stageErrors.push(safeDiagnostic(error.message)));
  page.on('response', res => {
    if (res.status() >= 400 && new URL(res.url()).origin === stage.origin) page.stageErrors.push(safeDiagnostic(`${res.status()} ${new URL(res.url()).pathname}`));
  });
  page.setDefaultTimeout(wait.timeout);
  await page.addInitScript(name => {
    localStorage.setItem('agent-office.profile', JSON.stringify({ name, color: '#5b3cc4', look: { skin: 0, hair: 0, style: 0 } }));
    localStorage.setItem('agent-office.settings', JSON.stringify({ muted: true, volume: 0, musicMuted: true, music: 0, view: 'first', notify: false }));
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      (this.canvas.__stageText ??= []).push(text);
      return draw.call(this, text, ...args);
    };
  }, name);
  page.framesSeen = wireFrames(page);
  return page;
}

async function closeDialog(page, name) {
  await page.keyboard.press('Escape');
  await dialog(page, name).waitFor({ state: 'hidden' });
}
async function gotoLiteFloor(page, id) {
  if (await page.locator('#floor').inputValue() !== id) await page.locator('#floor').selectOption(id);
  await arrived(page, id);
}
async function releaseLook(page) {
  await page.bringToFront();
  await page.waitForFunction(() => {
    if (!document.pointerLockElement) return true;
    document.exitPointerLock();
    return false;
  }, undefined, { polling: 100, timeout: 5000 });
}
async function goDesktopFloor(id) {
  const f = (await floors(desktop)).find(f => f.id === id);
  assert.ok(f, `Floor ${id} is visible`);
  if (await desktop.evaluate(id => window.__office.store.floor === id, id)) return;
  await releaseLook(desktop);
  await desktop.locator('#project').click();
  await desktop.getByRole('menuitem').filter({ has: desktop.getByText(f.name, { exact: true }) }).click();
  await arrived(desktop, id);
}
async function elevator(page) {
  await releaseLook(page);
  await page.locator('#project').click();
  await page.getByRole('menuitem', { name: /Elevator/ }).click();
  return dialog(page, 'Elevator');
}
async function aim(page, x, z, tx, tz, pitch = 0) {
  await page.evaluate(([x, z, tx, tz, pitch]) => {
    const p = window.__office.player;
    p.pos.set(x, 0, z); p.vy = 0; p.camYaw = Math.atan2(x - tx, z - tz);
    p.facing = p.camYaw + Math.PI; p.lookPitch = pitch; p.updateCamera(true);
  }, [x, z, tx, tz, pitch]);
}
async function portfolio() {
  await desktop.bringToFront();
  await aim(desktop, -5, -8.7, -5, -13, .33);
  await desktop.locator('#hint').getByText('Portfolio', { exact: true }).waitFor({ timeout: 8000 });
  await desktop.keyboard.press('e');
  const panel = dialog(desktop, 'HQ portfolio'); await panel.waitFor(); return panel;
}
async function talkDesktop() {
  const panel = await portfolio();
  const section = panel.locator('section').filter({ has: desktop.getByRole('heading', { name: stage.talkName, exact: true }) });
  await section.getByRole('button', { name: 'Talk to Main lead', exact: true }).first().click();
  const talk = dialog(desktop, 'Lead chat'); await talk.waitFor(); return talk;
}
async function send(talk, text) {
  await talk.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await talk.getByRole('button', { name: 'Send', exact: true }).click();
}
async function selectLimitTab(meter, name) {
  const tab = meter.getByRole('tab', { name, exact: true });
  await tab.waitFor();
  // Activate the actual tab without sending a game pointer gesture after closing the HUD menu.
  await tab.evaluate(el => { if (el.getAttribute('aria-selected') !== 'true') el.click(); });
  await meter.getByRole('tab', { name, exact: true, selected: true }).waitFor();
}
async function faceLead(name, departmentIndex, side = 0) {
  const position = await desktop.evaluate(({ name, departmentIndex }) => {
    const o = window.__office;
    const lead = o.store.hq?.leads?.find(l => l.project === name && l.departmentIndex === departmentIndex);
    const at = o.scene.getObjectByName(`hq-body-${lead?.id}`)?.position;
    return at && { x: at.x, z: at.z };
  }, { name, departmentIndex });
  assert.ok(position, 'The HQ lead has a desk in the rendered office');
  await aim(desktop, position.x + side, position.z + (side ? 1.4 : 3.8), position.x, position.z, -.13);
}

async function testCase(id, run, failurePage = desktop) {
  signal.throwIfAborted();
  if (!included(id)) return;
  const row = { id, scenario: scenarios[id - 1], result: 'PASS', evidence: [] };
  report.cases.push(row);
  const shots = async (page, slug) => {
    await page.bringToFront();
    const previous = page.viewportSize();
    try {
      for (const width of [1280, 400]) {
        await page.setViewportSize({ width, height: width === 400 ? 844 : 800 });
        const file = `${id}-${slug}-${width}.png`;
        await page.screenshot({ path: path.join(out, file), timeout: 10_000 });
        row.evidence.push(file);
      }
    } finally { await page.setViewportSize(previous); }
  };
  try { row.observed = await run(shots); }
  catch (error) {
    row.result = signal.aborted ? 'BLOCKED' : 'FAIL';
    row.reason = safeDiagnostic((signal.aborted ? signal.reason : error).message);
    row.location = errorLocation(error);
    if (failurePage && !signal.aborted) {
      try { await shots(failurePage, 'failure'); } catch { /* Keep the first failure as the result. */ }
      await failurePage.keyboard.press('Escape').catch(() => {});
    }
  }
  saveReport();
  console.log(`${row.result} ${id}. ${row.scenario}${row.reason ? ` (${row.reason})` : ''}`);
}

const statusFromT3 = t => t.pendingRequestCount ? 'Waiting'
  : t.settled || t.archived || ['completed', 'failed', 'interrupted', 'cancelled', 'rolled_back', 'waiting', 'idle'].includes(t.status) ? 'Idle'
    : t.blockedOnThreadWait || t.status === 'paused' ? 'Waiting' : 'Working';
const statusFromOffice = s => s?.status === 'busy' ? s.active === false ? 'Waiting' : 'Working' : { idle: 'Idle', off: 'Offline', unknown: 'Status unknown' }[s?.status];
const chatMarker = 'OFFICE-E2E-PONG';
const question = 'Which staging color?';
const askForColor = `This is a disposable staging test. Do not open files or make changes. Use the built-in AskUserQuestion tool exactly once with question "${question}" and options Blue and Green. When answered reply exactly COLOR-RECEIVED. If the tool is unavailable, reply QUESTION-UNAVAILABLE.`;
async function pending(thread, trigger, inspect) {
  await trigger();
  const requestId = await until('the disposable T3 question', async () => (await stage.t3.question(thread.threadId, 'list')).requestIds[0], 65_000);
  const { questions } = await stage.t3.question(thread.threadId, 'read', { requestId });
  const card = questions.find(q => q.question === question && q.options.some(o => o.label === 'Blue'));
  assert.ok(card, 'The pending question belongs to this staging case');
  try { await inspect(); }
  finally { await stage.t3.question(thread.threadId, 'respond', { requestId, answers: { [card.id]: 'Blue' } }); }
  await until('T3 to clear the staging question', async () => (await stage.t3.read(thread.threadId)).thread.pendingRequestCount === 0, 45_000);
}
const raised = (page, name, department) => page.evaluate(({ name, department }) => {
  const o = window.__office;
  const lead = o.store.hq?.leads?.find(l => l.project === name && l.departmentIndex === department);
  return o.scene.getObjectByName(`hq-body-${lead?.id}`)?.userData.handRaised === true;
}, { name, department });

async function run() {
  stageReady = stageOffice({ needsScratch: [2, 3, 6, 7].some(included), needsDepartment: [6, 7].some(included), signal,
    async closeBrowser() { await (await browserReady?.catch(() => undefined))?.close(); } });
  stage = await stageReady;
  signal.throwIfAborted();
  console.log('Local office and staging link pairing are ready');
  report.t3RuntimeModes = stage.t3.modes();
  const executablePath = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const graphics = process.arch === 'arm64' ? ['--use-angle=metal', '--ignore-gpu-blocklist'] : ['--enable-unsafe-swiftshader'];
  browserReady = chromium.launch({ executablePath, headless: true, env: stage.env,
    handleSIGINT: false, handleSIGTERM: false, args: [...graphics, '--disable-background-networking'] });
  browser = await browserReady;
  signal.throwIfAborted();
  desktop = await account(owner, false);
  await desktop.goto(`${stage.approveUrl}&3d=1`);
  await dialog(desktop, 'Approve Mac link').getByRole('button', { name: 'Approve', exact: true }).click();
  await dialog(desktop, 'Mac link').waitFor();
  await closeDialog(desktop, 'Mac link');
  console.log('Owner approved the staging link');
  await desktop.waitForFunction(() => window.__office?.store.floors.some(f => f.hq));
  const hq = (await floors(desktop)).find(f => f.hq).id;
  await goDesktopFloor(hq);
  await desktop.waitForFunction(() => window.__office?.store.hq?.mac?.connected && window.__office.store.hq.projects.length >= 4);
  phone = await account(owner, true);
  await phone.goto(`${stage.origin}/lite`);
  await phone.locator(`#floor option[value="${hq}"]`).waitFor({ state: 'attached' });
  await gotoLiteFloor(phone, hq);
  const workingEvidence = async shots => {
    await until('working lead glow', () => desktop.evaluate(name => {
      const o = window.__office, lead = o.store.hq?.leads?.find(l => l.project === name && l.departmentIndex === undefined);
      return lead?.leadStatus?.status === 'busy' && lead.leadStatus.active !== false && !!o.scene.getObjectByName(`hq-body-${lead.id}`)?.getObjectByName('hq-working-glow');
    }, stage.talkName), 18_000);
    await faceLead(stage.talkName, undefined, 3.4);
    await shots(desktop, 'working-glow');
  };

  await testCase(1, async shots => {
    const compared = await Promise.all(leadNames.map(async name => {
      const id = name === 'Cofounder' ? stage.cofounder.t3ThreadId : stage.projects[name].t3ThreadId;
      return until(`${name} T3 status to match both owner views`, async () => {
        const { thread } = await stage.t3.read(id);
        const expected = statusFromT3(thread);
        const lead = await project(desktop, name);
        if (statusFromOffice(lead?.leadStatus) !== expected) return;
        if (name === 'Dispute Beast') assert.equal(thread.providerInstanceId, 'claudeInfo');
        const seen = await leadButton(phone, name).first().textContent();
        if (!seen?.endsWith(` · ${expected.toLowerCase()}`)) return;
        return { name, t3: thread.status, hq: expected, account: thread.providerInstanceId, observedAt: new Date().toISOString() };
      });
    }));
    await shots(phone, 'lead-statuses');
    return compared;
  }, phone);

  await testCase(2, async shots => {
    assert.ok(stage.scratch, 'Disposable T3 lead unavailable');
    const talk = await talkDesktop();
    await send(talk, `Disposable Agent Office test. Reply with exactly ${chatMarker}. Use no tools.`);
    await talk.locator('.talk-line.assistant').getByText(chatMarker, { exact: true }).waitFor({ timeout: 70_000 });
    const { thread, items } = await stage.t3.read(stage.scratch.threadId, 12);
    assert.equal(thread.runtimeMode, runtimeMode, 'The disposable chat lead must require approval');
    assert.ok(items.some(i => i.type === 'user_message' && i.text?.includes(chatMarker) && i.text.includes('[From Jonathan in the office]')));
    assert.ok(items.some(i => i.type === 'assistant_message' && i.text?.trim() === chatMarker));
    await shots(desktop, 'hq-chat-replied');
    await closeDialog(desktop, 'Lead chat');
    await dialog(desktop, 'HQ portfolio').waitFor({ state: 'visible', timeout: 3000 }).then(() => closeDialog(desktop, 'HQ portfolio'), () => {});
    return { chat: 'Owner input, exact T3 prompt and T3 reply matched the displayed conversation.', runtimeMode: thread.runtimeMode };
  });

  await testCase(6, async shots => {
    assert.ok(stage.scratch && stage.department, 'Disposable T3 leads unavailable');
    // A short, tool-free subscription turn lasting longer than the link's three-second draft poll.
    await aim(desktop, -5, 6, -5, -13, .12);
    await stage.t3.send(stage.scratch.threadId, 'Disposable staging task. With no tools, output the integers from 1 through 500 in order with one integer per line. Nothing else.');
    await workingEvidence(shots);
    await aim(desktop, -5, 6, -5, -13, .12);
    const wall = (await scene(desktop)).wall;
    assert.ok(wall.includes('PORTFOLIO') && wall.some(s => s.includes('Blocked ·')) && wall.some(s => s.includes('Needs you ·')));
    await shots(desktop, 'portfolio-wall');
    await pending(stage.department, () => stage.t3.send(stage.department.threadId, askForColor), async () => {
      await until('the department’s independent hand', async () => await raised(desktop, stage.talkName, 0) && !await raised(desktop, stage.talkName));
      await faceLead(stage.talkName, 0);
      await shots(desktop, 'department-hand');
      const panel = await portfolio();
      const section = panel.locator('section').filter({ has: desktop.getByRole('heading', { name: stage.talkName, exact: true }) });
      await section.getByText('Needs your answer in T3', { exact: false }).first().waitFor();
      await shots(desktop, 'portfolio-needs');
      await closeDialog(desktop, 'HQ portfolio');
    });
    return 'Portfolio canvas and panel showed status, blockers and needs. The busy lead glowed. Only the pending department lead raised a hand.';
  });

  await testCase(7, async shots => {
    assert.ok(stage.scratch && stage.department, 'Disposable T3 leads unavailable');
    assert.equal(phone.viewportSize().width, 400);
    await gotoLiteFloor(phone, hq);
    assert.match(await phone.locator('.lite-leads li').first().innerText(), /^Cofounder · /);
    await leadButton(phone, `${stage.talkName} · Main lead`).click();
    const talk = dialog(phone, 'Lead chat');
    const phoneMarker = 'OFFICE-E2E-PHONE';
    await send(talk, `Disposable phone smoke test. Reply with exactly ${phoneMarker}. Use no tools.`);
    await talk.getByText(phoneMarker, { exact: true }).waitFor({ timeout: 70_000 });
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await shots(phone, 'phone-talk');
    await closeDialog(phone, 'Lead chat');
    await shots(phone, 'phone-leads');
    await pending(stage.department, () => stage.t3.send(stage.department.threadId, askForColor), async () => {
      await phone.getByRole('button', { name: /HQ .*need you/ }).waitFor();
      await phone.locator('#btn-hq').click();
      await dialog(phone, 'HQ live').getByText('Needs your answer in T3', { exact: false }).first().waitFor();
      await shots(phone, 'phone-needs');
      await closeDialog(phone, 'HQ live');
    });
    return 'Cofounder led the 400px list, statuses were visible, chat round-tripped and HQ showed the T3 need.';
  }, phone);

  await testCase(3, async shots => {
    assert.ok(stage.scratch, 'Disposable T3 lead unavailable');
    await pending(stage.scratch, () => stage.t3.send(stage.scratch.threadId, askForColor), async () => {
      await until('the main lead’s T3 needs line and raised hand', async () => (await project(desktop, stage.talkName))?.needs?.items.includes('Needs your answer in T3') && await raised(desktop, stage.talkName));
      await faceLead(stage.talkName);
      await shots(desktop, 'main-hand-raised');
      await phone.locator('#btn-hq').click();
      await dialog(phone, 'HQ live').getByText('Needs your answer in T3', { exact: false }).first().waitFor();
      await shots(phone, 'needs-your-answer');
      await closeDialog(phone, 'HQ live');
    });
    await until('main lead needs and raised hand to clear', async () => !(await project(desktop, stage.talkName))?.needsYou && !await raised(desktop, stage.talkName));
    await shots(desktop, 'main-hand-cleared');
    return 'T3 pending request and scene hand appeared together and cleared after the MCP answer.';
  });

  await testCase(8, async shots => {
    const names = await phone.evaluate(() => window.__lite.store.hq.projects.map(p => p.name));
    assert.ok(!names.some(name => /plimbo|letsbekind|let.s be kind/i.test(name)), 'Team-owned projects must be absent from HQ');
    const panel = await elevator(desktop);
    await panel.getByText("Let's Be Kind", { exact: true }).waitFor();
    await shots(desktop, 'repository-elevator');
    await closeDialog(desktop, 'Elevator');
    for (const [id, name, repo] of floorDefinitions) {
      const floor = (await floors(phone)).find(f => f.id === id);
      assert.equal(floor?.repo, repo); assert.equal(floor.name, name);
      await gotoLiteFloor(phone, id);
      await phone.getByRole('button', { name: /Issues/ }).click();
      await phone.locator('.modal:visible').last().waitFor();
      await phone.keyboard.press('Escape');
      if (id === 'plimbo' || id === 'letsbekind') await shots(phone, id);
    }
    await gotoLiteFloor(phone, hq);
    return floorDefinitions.map(([id, name, repo]) => ({ id, name, repo, issuesOpened: true }));
  });

  await testCase(4, async shots => {
    managerPhone = await account(manager, true);
    await managerPhone.goto(`${stage.origin}/lite`);
    await managerPhone.locator(`#floor option[value="${hq}"]`).waitFor({ state: 'attached' });
    await gotoLiteFloor(managerPhone, hq);
    const panel = await elevator(desktop);
    await panel.getByRole('button', { name: /New project$/ }).click();
    const create = dialog(desktop, 'New project');
    await create.getByRole('textbox', { name: 'Project name', exact: true }).fill(stage.studioName);
    await create.getByRole('button', { name: 'New project', exact: true }).click();
    const draft = await until('the owner to arrive in the private Studio', async () => {
      const failure = desktop.framesSeen.find(f => f.t === 'project.result' && f.ok === false);
      if (failure) {
        const b9 = path.join(stage.root, 'b9-failure-code');
        throw Error(existsSync(b9) ? b9FailureLine(readFileSync(b9, 'utf8').trim()) : 'STUDIO_CREATE_FAILED The staging office could not create the Studio draft.');
      }
      return desktop.evaluate(name => {
        const s = window.__office.store;
        return s.drafts.here?.name === name && s.drafts.canKickoff ? s.floor : undefined;
      }, stage.studioName);
    }, 155_000);
    assert.ok((await floors(desktop)).some(f => f.id === draft && f.draft));
    assert.ok(!(await floors(managerPhone)).some(f => f.id === draft || f.name === stage.studioName));
    assert.equal(await managerPhone.getByRole('button', { name: 'New project', exact: true }).count(), 0);
    const lead = stage.t3.thread('studio');
    assert.ok(lead?.runtimeMode === runtimeMode, 'B9 should register an approval-required T3 lead');
    const studioPrompt = await until('the Studio prompt in T3', async () => (await stage.t3.read(lead.threadId, 30)).items.some(i => i.type === 'user_message' && i.text?.includes("You are Jonathan's Studio lead")));
    assert.ok(studioPrompt);
    await shots(managerPhone, 'manager-without-draft');
    await aim(desktop, 10.4, 7.5, -5, -5, -.04);
    const covered = await scene(desktop);
    assert.equal(covered.desks, 0);
    await shots(desktop, 'private-studio');
    await aim(desktop, 5.4, -2.2, 5.4, -5.2, -.22);
    await desktop.locator('#hint').getByText(/Studio table/).waitFor({ timeout: 8000 });
    await desktop.keyboard.press('k');
    const open = dialog(desktop, 'Open floor');
    await open.getByRole('textbox', { name: 'Project name, to confirm' }).fill(stage.studioName);
    const from = desktop.framesSeen.length;
    await open.getByRole('button', { name: 'Open floor', exact: true }).click();
    await open.waitFor({ state: 'hidden' });
    await aim(desktop, 12.5, 7.5, -4, -4.5, -.12);
    await until('Studio lights to rise and covered desks to appear', async () => {
      const frames = desktop.framesSeen.slice(from);
      const failure = frames.find(f => f.t === 'project.result' && f.ok === false);
      if (failure) throw Error('STUDIO_OPEN_FAILED The staging office could not open the repository floor.');
      const current = await scene(desktop);
      return frames.some(f => f.t === 'drafts.kicked' && f.floor === draft) && current.studio && current.desks > covered.desks && current.lights > covered.lights * 1.5;
    }, 90_000);
    await shots(desktop, 'studio-lights-and-covers');
    const repo = stage.env.OWNER_STAGE_REPO;
    const launched = await until('the public floor and New badge', async () => (await floors(desktop)).find(f => f.repo === repo && f.isNew));
    await arrived(desktop, launched.id);
    const eventOrder = desktop.framesSeen.slice(from).filter(f => f.t === 'gong' || f.t === 'floor.enter').map(f => f.t);
    assert.deepEqual(eventOrder.slice(0, 2), ['floor.enter', 'gong']);
    assert.deepEqual(readFileSync(path.join(stage.root, 'github-fixture.log'), 'utf8').trim().split('\n'), ['repo create', 'repo clone']);
    const newFloor = await elevator(desktop);
    await newFloor.locator('.new-tag').filter({ hasText: /^New$/ }).first().waitFor();
    await shots(desktop, 'new-floor-badge');
    await closeDialog(desktop, 'Elevator');
    return { draftPrivate: true, studioPromptInT3: true, runtimeMode: lead.runtimeMode, coveredDesks: covered.desks, kickoffLit: true, eventOrder, github: 'local create and clone fixture' };
  });

  await testCase(5, async shots => {
    // An owner client has been open since pairing, leasing the link's plan reads.
    const read = () => desktop.evaluate(() => window.__office.store.macLimits.map(r => ({ provider: r.provider, account: r.account, count: r.windows.length, error: !!r.error })));
    await until('all four Mac plan rows', async () => (await read()).length === 4, 65_000).catch(async error => {
      throw Error(`${error.message}. Received ${JSON.stringify(await read())}`);
    });
    const rows = await read();
    assert.deepEqual(rows.map(r => [r.provider, r.account ?? null]).sort(), [['claude', 'info'], ['claude', 'jonathan'], ['codex', null], ['kimi', null]]);
    await releaseLook(desktop);
    await desktop.getByRole('button', { name: 'Menu', exact: true }).click();
    await desktop.getByRole('menuitemcheckbox', { name: /Plan limits/ }).click();
    await desktop.keyboard.press('Escape');
    const meter = desktop.locator('#limits');
    for (const label of ['Claude', 'Codex', 'Kimi']) {
      await selectLimitTab(meter, label);
      if (rows.some(r => r.provider === label.toLowerCase() && r.error)) {
        await meter.getByText('Mac read unavailable', { exact: true }).first().waitFor();
      }
      await shots(desktop, `${label.toLowerCase()}-mac-limits`);
    }
    assert.ok(rows.some(r => r.count > 0), `A successful plan read is needed to check staleness. Received ${JSON.stringify(rows)}`);
    await stage.stopLink();
    await goDesktopFloor(hq);
    await desktop.waitForFunction(() => window.__office.store.hq?.mac?.connected === false);
    await desktop.clock.install({ time: new Date() });
    await desktop.clock.fastForward(330_000);
    for (const label of ['Claude', 'Codex', 'Kimi']) {
      if (!rows.some(r => r.provider === label.toLowerCase() && r.count > 0)) continue;
      await selectLimitTab(meter, label);
      await meter.getByText('Stale · last read from Mac', { exact: true }).first().waitFor();
      await shots(desktop, `${label.toLowerCase()}-stale`);
    }
    return { rows, staleAfterLinkStop: true, browserTimeAdvancedSeconds: 330 };
  });
}

function recordCleanupFailure(error) {
  report.cleanup = safeDiagnostic(error.message);
  report.cleanupManifest = error.cleanupManifest;
  if (!signal.aborted) process.exitCode = 1;
}

async function main() {
  assert.ok([...selected].every(n => Number.isInteger(n) && n >= 1 && n <= 8), 'Choose scenario numbers from 1 to 8');
  out = path.join(repoRoot, '.paradev/shots-e2e-owner', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(out, { recursive: true, mode: 0o700 });
  report = { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(), cases: [], cleanup: 'pending' };
  // Setup tears down its partial resources before rejecting. A completed setup hands
  // the same disposer to both the signal handler and the normal exit path.
  const cleanup = onceAsync(async () => (await stageReady?.catch(() => undefined))?.close());
  const interrupts = handleInterrupts(cleanup);
  signal = interrupts.signal;
  try { await run(); }
  catch (error) {
    const reason = signal.aborted ? signal.reason : error;
    report.startupError = safeDiagnostic(reason?.message ?? reason);
    report.startupLocation = errorLocation(error);
    if (error?.cleanupManifest) recordCleanupFailure(error);
    console.error(report.startupError);
    if (desktop && !signal.aborted) {
      const view = await desktop.evaluate(() => ({ path: location.pathname, title: document.title, floor: window.__office?.store.floor,
        dialogs: [...document.querySelectorAll('[role=dialog]')].map(el => el.getAttribute('aria-label')) })).catch(() => undefined);
      if (view) report.browser = { path: safeDiagnostic(view.path), title: safeDiagnostic(view.title), floor: safeDiagnostic(view.floor), dialogs: view.dialogs.map(safeDiagnostic) };
      report.browserErrors = desktop.stageErrors.slice(0, 8);
      for (const width of [1280, 400]) {
        await desktop.setViewportSize({ width, height: width === 400 ? 844 : 800 }).catch(() => {});
        await desktop.screenshot({ path: path.join(out, `startup-${width}.png`), timeout: 6000 }).catch(() => {});
      }
    }
  } finally {
    try { await cleanup(); }
    catch (error) { recordCleanupFailure(error); }
    if (report.cleanup === 'pending') report.cleanup = stage
      ? 'Closed browser, stopped office/link, archived disposable threads and removed staged projects and workspace.'
      : 'Cleaned up partial setup.';
    if (stage) report.t3RuntimeModes = stage.t3.modes();
    if (report.cleanupManifest) console.error(`Retained cleanup manifest: ${report.cleanupManifest}`);
    for (const [index, scenario] of scenarios.entries()) {
      if (included(index + 1) && !report.cases.some(row => row.id === index + 1)) report.cases.push({ id: index + 1, scenario, result: 'BLOCKED', evidence: [], reason: report.startupError ?? 'A prerequisite did not finish' });
    }
    report.cases.sort((a, b) => a.id - b.id);
    saveReport();
    console.log(`Evidence: ${path.relative(repoRoot, out)}`);
    if (!signal.aborted && (report.startupError || report.cases.some(c => c.result !== 'PASS'))) process.exitCode = 1;
    interrupts.remove();
  }
}

const args = process.argv.slice(2);
if (args.length) {
  assert.ok(args.length === 2 && args[0] === '--cleanup', 'Usage: owner-staging.mjs [--cleanup <manifest>]');
  const cleanup = onceAsync(() => retryT3Cleanup(args[1]));
  const interrupts = handleInterrupts(cleanup);
  try { console.log(await cleanup() ? 'Cleaned up the disposable T3 fixtures and workspace.' : 'Staging cleanup already complete.'); }
  catch (error) {
    console.error(safeDiagnostic(error.message));
    if (error.cleanupManifest) console.error(`Retained cleanup manifest: ${error.cleanupManifest}`);
    if (!interrupts.signal.aborted) process.exitCode = 1;
  } finally { interrupts.remove(); }
} else await main();
