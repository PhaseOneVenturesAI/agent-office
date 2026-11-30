// Real client + rendered office with routed fixture frames, as in drafts-ui/pitch-ui.
// Server account/access enforcement and actual connector input are covered by hq.test.ts.
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const root = realpathSync(process.cwd()), out = `${root}/.paradev/shots-hq-leads`;
mkdirSync(out, { recursive: true });
const server = await createServer({ configFile: `${root}/vite.config.ts`, root: `${root}/src/client`, configLoader: 'runner', cacheDir: `${root}/.paradev/hq-leads-vite`, logLevel: 'warn', server: { host: '127.0.0.1', port: 0, fs: { allow: [root, realpathSync(`${root}/node_modules`)] } } });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const errors = [], sockets = new Map(), sent = [];
const projects = [
  { name: 'Plimbo', hasMainLead: true, departmentLeads: [{ department: 'Marketing', title: 'Marketing lead' }, { department: 'Design', title: 'Design lead' }] },
  { name: 'Agent Office', hasMainLead: true, departmentLeads: [] },
  { name: 'Garden', hasMainLead: false, departmentLeads: [] },
];
const hq = mine => ({ floorId: 'hq', ownerName: 'Jonathan', ownerColor: '#5b3cc4', mine, projects, leads: leads(mine) });
const pitch = { publicationId: 'mac-publication', floorId: 'source-project', displayFloorId: 'hq', readOnly: true, computerId: 'mac-fixture',
  pitch: { department: 'Marketing', lead: 'Marketing lead', version: 'v1', status: 'ready', pieces: [{ id: 'site', kind: 'site', title: 'Home page', notes: ['A published fixture pitch'], images: [], url: 'https://example.com' }] } };
const push = (page, m) => sockets.get(page).send(JSON.stringify(m));
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
async function setup(role) {
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const p = CanvasRenderingContext2D.prototype, draw = p.fillText;
    p.fillText = function(text) { (this.canvas.__texts ??= []).push(text); (this.canvas.__runs ??= []).push({ text, font: this.font }); return draw.apply(this, arguments); };
    localStorage.setItem('agent-office.profile', JSON.stringify({ name: 'Jonathan', color: '#5b3cc4', look: { skin: 0, hair: 0, style: 0 } }));
    localStorage.setItem('agent-office.settings', JSON.stringify({ muted: true, musicMuted: true, volume: 0, music: 0, view: 'first' }));
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw Error('Disabled in fixture'); };
  });
  await page.route('**/api/**', r => r.fulfill({ contentType: 'application/json', body: '{}' }));
  await page.route('**/api/whoami', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ me: { admin: false, account: { id: role, name: role === 'owner' ? 'Jonathan' : role === 'manager' ? 'Ivanh' : 'Outsider', role: 'member' } } }) }));
  await page.route('**/main.ts*', async r => { const response = await r.fetch(); await r.fulfill({ response, body: (await response.text()) + '\nwindow.__audit = { ctx, core, parts };' }); });
  await page.routeWebSocket(/\/ws(?:\?|$)/, ws => { sockets.set(page, ws); ws.onMessage(raw => sent.push(JSON.parse(String(raw)))); });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?3d=1`);
  await page.waitForFunction(() => window.__audit && window.__office?.net.up);
  await account(role);
  await page.evaluate(() => {
    const a = window.__audit, o = window.__office, s = o.store;
    s.floor = 'normal'; s.you = 'self'; s.project = { name: 'Normal', dir: '/fixture', agentProviders: ['claude'], defaultProvider: 'claude' };
    s.emit('project'); s.emit('floor');
    a.core.upTop = false; a.core.trip = null; o.player.enabled = true; o.player.view = 'first';
    document.getElementById('loading')?.remove(); document.getElementById('loading-screen')?.remove();
    o.sky.show({ hour: 12, weather: 'clear' });
  });
}
async function account(role) {
  await page.evaluate(role => {
    const s = window.__office.store;
    s.me = { admin: false, account: { id: role, name: role === 'owner' ? 'Jonathan' : role === 'manager' ? 'Ivanh' : 'Outsider', role: 'member' } };
    s.floors = [{ id: 'normal', name: 'Normal', dir: '/fixture', workers: 0, people: 0, busy: 0, waiting: 0, palette: 0 }];
    if (role !== 'outsider') s.floors.push({ id: 'hq', name: 'HQ', dir: '/fixture/hq', workers: 0, people: 0, busy: 0, waiting: 0, palette: 1, hq: { ownerName: 'Jonathan', mine: role === 'owner' } });
    s.emit('floors');
  }, role);
}
async function elevator() {
  await page.evaluate(async () => {
    const { openElevator } = await import('/ui/elevator.ts');
    openElevator({ net: window.__office.net, ride: id => window.__office.net.send({ t: 'floor.go', floor: id }), downstairs: () => false });
  });
  await page.waitForSelector('.modal.elevator');
}
async function enter(mine = true, data = projects) {
  await page.evaluate(() => { const s = window.__office.store; s.floor = 'hq'; s.project.name = 'HQ'; s.emit('project'); s.emit('floor'); });
  push(page, { t: 'hq', view: { ...hq(mine), projects: data } }); linked(mine);
  await page.waitForFunction(() => window.__office.office.hq.group.visible);
  await page.waitForFunction(() => window.__office.scene.getObjectByName('hq-leads')?.children.length > 0);
  await page.waitForTimeout(400);
}
async function leave() {
  push(page, { t: 'pitch' }); push(page, { t: 'hq' });
  await page.evaluate(() => { const s = window.__office.store; s.floor = 'normal'; s.project.name = 'Plimbo'; s.emit('project'); s.emit('floor'); });
  await page.waitForTimeout(250);
}
async function stand(x, z, tx, tz, pitch = 0) {
  await page.evaluate(([x, z, tx, tz, pitch]) => {
    const p = window.__office.player; p.pos.set(x, 0, z); p.vy = 0; p.camYaw = Math.atan2(-(tx - x), -(tz - z)); p.facing = p.camYaw + Math.PI; p.lookPitch = pitch; p.updateCamera(true);
  }, [x, z, tx, tz, pitch]);
  await page.waitForTimeout(300);
}
async function shot(name, phone) {
  for (const [width, height, suffix] of [[1280, 800, 'desktop'], [390, 844, 'phone']]) {
    await page.setViewportSize({ width, height }); if (suffix === 'phone' && phone) await phone();
    if (!await page.locator('.modal:visible').count()) { await page.keyboard.press('Shift'); await page.evaluate(() => window.__audit.parts.focus.backToGame()); }
    await page.waitForTimeout(250);
    if (name.startsWith('10-') || name.startsWith('11-') || name.startsWith('12-')) {
      assert.equal(await page.locator('.talk-form button').evaluate(el => {
        const r = el.getBoundingClientRect(), parent = el.closest('.body').getBoundingClientRect();
        return r.bottom <= parent.bottom && r.right <= innerWidth && r.left >= 0;
      }), true, `${name} ${suffix}: composer is fully visible`);
    }
    await page.screenshot({ path: `${out}/${name}-${suffix}.png` });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}
let needsYou = false;
const held = [], delivered = [];
function leads(mine) {
  return projects.flatMap((project, projectIndex) => {
    const base = { mac: true, project: project.name, projectIndex, computer: 'Mac mini', floorId: projectIndex === 0 ? 'normal' : undefined };
    return [
      ...(project.hasMainLead ? [{ ...base, id: `project-${projectIndex}-ceo`, role: 'CEO', title: 'Main lead', needsYou: projectIndex === 0 && needsYou,
        ...(projectIndex === 0 ? { messages: held, conversation: mine ? [{ id: 'same-thread', role: 'assistant', text: 'The same conversation from Plimbo.', at: 1, state: 'replied' }, ...delivered] : [] } : {}) }] : []),
      ...project.departmentLeads.map((d, departmentIndex) => ({ ...base, id: `project-${projectIndex}-department-${departmentIndex}`, departmentIndex, role: d.department, title: d.title, needsYou: false })),
    ];
  });
}
function linked(mine, manager = !mine) {
  push(page, { t: 'hq.leads', view: { ownerName: 'Jonathan', ownerColor: '#5b3cc4', mine, manager, leads: leads(mine) } });
}
async function projectFloor(mine = true) {
  await leave(); linked(mine, false);
  await page.waitForFunction(() => window.__office.scene.getObjectByName('project-body-project-0-ceo'));
}
async function useLead(id, project = false) {
  await page.evaluate(({ id, project }) => {
    const a = window.__audit, g = a.ctx.scene.getObjectByName(project ? 'linked-project-leads' : 'hq-leads');
    let it; g.traverse(o => { const t = o.userData.interact; if (t?.kind === 'hqlead' && t.lead.id === id) it = t; });
    if (!it) throw Error(`Missing lead target ${id}`);
    a.ctx.interactions.use(it, 'E');
  }, { id, project });
}
async function leadView() {
  return page.evaluate(async () => {
    const { screenBox, overlaps, headBox } = await import('/world/personal-agents/declutter.ts');
    const o = window.__office, g = o.scene.getObjectByName('hq-leads'), bodies = [], cards = [];
    g.traverse(obj => {
      if (obj.name.startsWith('hq-body-')) {
        const plates = []; obj.traverse(p => { if (p.name === 'personal-nameplate') plates.push(p); });
        bodies.push({ id: obj.userData.leadId, position: obj.position.toArray(), plateCount: plates.length, lines: plates[0].userData.lines,
          box: screenBox(plates[0], o.camera), head: headBox(obj, o.camera), role: obj.userData.personal.role,
          hand: obj.userData.handRaised });
      }
      if (obj.name === 'hq-lead-status') cards.push(obj.userData);
    });
    const visible = bodies.filter(b => b.box.maxX > -1 && b.box.minX < 1 && b.box.maxY > -1 && b.box.minY < 1 && b.position[0] < -7);
    const collisions = [];
    visible.forEach((a, i) => { visible.slice(i + 1).forEach(b => { if (overlaps(a.box, b.box)) collisions.push([a.id, b.id]); }); visible.filter(b => b.id !== a.id).forEach(b => { if (overlaps(a.box, b.head)) collisions.push([a.id, b.id + '-head']); }); });
    return { bodies, cards, collisions, glow: !!g.getObjectByName('hq-needs-glow') };
  });
}
const evidence = [];
async function close() { await page.locator('.modal button.close').click(); await page.waitForFunction(() => window.__office.player.hasMouse); }
async function arrive() { await page.evaluate(() => window.__audit.parts.travel.arrive('elevator')); await page.waitForTimeout(600); }
try {
  await setup('owner');
  await enter();
  for (const [width, height] of [[1280,800],[390,844]]) {
    await page.setViewportSize({ width, height }); await stand(-11.5, 1.8, -11.5, -6, .02);
    const v = await leadView(); evidence.push(v);
    assert.equal(v.bodies.length, 4); assert.ok(v.bodies.every(b => b.plateCount === 1)); assert.deepEqual(v.collisions, []);
    assert.equal(v.bodies[0].lines[0], "Jonathan's · Plimbo CEO"); assert.match(v.bodies[0].lines[1], /CEO/);
    assert.equal(v.bodies[1].lines[1], 'Marketing');
  }
  await page.mouse.click(720, 700);
  await shot('01-hq-project-leads', () => stand(-12.7, 7, -12.7, -6, .02));
  await useLead('project-0-ceo'); await page.waitForSelector('.lead-talk');
  assert.match(await page.locator('.talk-log').innerText(), /same conversation from Plimbo/);
  assert.equal(await page.locator('.lead-talk textarea:visible').count(), 1);
  await close();
  await useLead('project-0-department-0');
  assert.match(await page.locator('.lead-talk h2').innerText(), /Marketing lead/);
  await page.keyboard.press('Escape'); await page.waitForFunction(() => window.__office.player.hasMouse);
  await projectFloor();
  await useLead('project-0-ceo', true);
  assert.match(await page.locator('.talk-log').innerText(), /same conversation from Plimbo/);
  await close();
  await shot('02-project-lead-remains');
  needsYou = true; await enter();
  assert.equal((await leadView()).bodies[0].hand, true);
  assert.equal((await leadView()).cards.length, 0);
  assert.equal((await leadView()).bodies.length, 4);
  await shot('03-leads-stay-at-hq');
  await account('manager'); await enter(false); await useLead('project-0-ceo'); await page.waitForSelector('.lead-talk');
  assert.equal(await page.locator('.lead-talk textarea:visible').count(), 1);
  assert.match(await page.locator('.talk-note').innerText(), /Held for the owner.*Pass on/);
  assert.equal(await page.locator('.talk-log').isVisible(), false);
  await page.locator('.lead-talk textarea').fill('Could you check the next project milestone?');
  await shot('10-manager-compose');
  await page.locator('.lead-talk button[type=submit]').click(); await page.waitForTimeout(150);
  const composed = sent.filter(m => m.t === 'hq.message').at(-1);
  assert.equal(composed.lead, 'project-0-ceo'); assert.equal(composed.text, 'Could you check the next project milestone?');
  assert.equal(sent.filter(m => m.t === 'hq.talk').length, 0, 'manager compose uses the held-message path');
  held.push({ id: 'held-one', manager: 'Ivanh', lead: composed.lead, text: composed.text, at: Date.now(), state: 'waiting' });
  push(page, { t: 'hq', view: hq(false) }); linked(false);
  await page.waitForFunction(() => document.querySelector('.talk-held')?.textContent.includes('waiting'));
  assert.equal(await page.getByRole('button', { name: 'Pass on', exact: true }).count(), 0);
  await close(); await account('owner'); await enter();
  assert.ok((await leadView()).bodies[0].lines.some(t => t.includes('1 message from Ivanh')));
  await useLead('project-0-ceo');
  await page.getByRole('button', { name: 'Pass on', exact: true }).waitFor();
  await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(b => b.textContent === 'Pass on')?.disabled);
  await shot('11-owner-waiting');
  await page.getByRole('button', { name: 'Pass on', exact: true }).click(); await page.waitForTimeout(150);
  const passed = sent.filter(m => m.t === 'hq.pass').at(-1);
  assert.deepEqual(passed, { t: 'hq.pass', id: 'held-one' });
  held[0].state = 'passed'; delivered.push({ id: passed.id, role: 'user', from: 'Ivanh', text: held[0].text, at: Date.now(), state: 'replied' });
  push(page, { t: 'hq', view: hq(true) }); linked(true);
  await page.waitForFunction(() => document.querySelector('.talk-line.user b')?.textContent === 'Ivanh');
  assert.equal(await page.locator('.talk-line.user b').innerText(), 'Ivanh');
  await shot('12-passed-on-thread');
  await close(); await account('manager'); await enter(false); await useLead('project-0-ceo');
  assert.match(await page.locator('.talk-held').innerText(), /passed on/);
  await page.locator('.lead-talk textarea').fill('A second idea to decline.');
  await page.locator('.lead-talk button[type=submit]').click(); await page.waitForTimeout(150);
  held.push({ id: 'held-two', manager: 'Ivanh', lead: composed.lead, text: sent.filter(m => m.t === 'hq.message').at(-1).text, at: Date.now(), state: 'waiting' });
  await close(); await account('owner'); await enter(); await useLead('project-0-ceo');
  await page.getByRole('button', { name: 'Decline', exact: true }).click(); await page.waitForTimeout(150);
  assert.equal(sent.filter(m => m.t === 'hq.decline').at(-1).id, 'held-two'); held[1].state = 'declined';
  await close(); await account('manager'); await enter(false); await useLead('project-0-ceo');
  assert.match(await page.locator('.talk-held').innerText(), /declined/);
  await close();
  await projectFloor(false);
  assert.equal(await page.evaluate(() => !!window.__office.scene.getObjectByName('project-body-project-0-ceo').userData.interact), false);
  await account('owner'); needsYou = false; await enter();
  await page.emulateMedia({ reducedMotion: 'reduce' }); await enter(); assert.equal((await leadView()).bodies.length, 4);
  assert.deepEqual(errors, []); assert.equal(sent.filter(m => m.t === 'hq.talk').length, 0);
  writeFileSync(`${out}/report.json`, JSON.stringify({ evidence, errors, passed: sent.filter(m => m.t === 'hq.pass'), screenshots: out }, null, 2));
  console.log(`HQ leads UI checks passed. Screenshots: ${out}`);
} finally { await browser.close(); await server.close(); }
