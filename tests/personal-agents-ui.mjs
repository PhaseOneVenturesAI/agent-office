// Actual office renderer with synthetic Mac-link lead state; no real providers or external accounts.
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const root = realpathSync(process.cwd()), out = `${root}/.paradev/shots-personal-agents`;
mkdirSync(out, { recursive: true });
const server = await createServer({ configFile: root + '/vite.config.ts', root: root + '/src/client', configLoader: 'runner', cacheDir: out + '/.vite', logLevel: 'warn', server: { host: '127.0.0.1', port: 0, fs: { allow: [root, realpathSync(root + '/node_modules')] } } });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
const errors = [], sent = [], evidence = [];
let socket;
page.on('pageerror', e => errors.push(e.message));
const color = '#1e40c8', look = { skin: 2, hair: 4, style: 1 };
const push = m => socket.send(JSON.stringify(m));
const shot = async (name, frame) => {
  for (const [width, height, suffix] of [[1280, 800, 'desktop'], [390, 844, 'phone']]) {
    await page.setViewportSize({ width, height }); if (frame) await frame(width); await page.waitForTimeout(350);
    await page.screenshot({ path: `${out}/${name}-${suffix}.png` });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'no page overflow');
  }
  await page.setViewportSize({ width: 1280, height: 800 });
};
const stand = (x, z, yaw, pitch = -0.05) => page.evaluate(([x, z, yaw, pitch]) => {
  const o = window.__office;
  o.player.view = 'first'; o.player.pos.set(x, 0, z); o.player.vy = 0; o.player.camYaw = yaw; o.player.facing = yaw + Math.PI; o.player.lookPitch = pitch; o.player.updateCamera(true);
}, [x, z, yaw, pitch]);
try {
  await page.addInitScript(() => {
    localStorage.setItem('agent-office.profile', JSON.stringify({ name: 'Jonathan Fixture', color: '#ff8a5b', look: { skin: 0, hair: 0, style: 0 } }));
    localStorage.setItem('agent-office.settings', JSON.stringify({ muted: true, musicMuted: true, volume: 0, music: 0, view: 'first' }));
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Fixture', 'NotAllowedError'); };
  });
  await page.route('**/api/**', r => r.fulfill({ contentType: 'application/json', body: '{}' }));
  await page.route('**/api/whoami', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ me: { admin: false, account: { name: 'Jonathan Fixture', role: 'member' } } }) }));
  await page.route('**/main.ts*', async r => { const response = await r.fetch(); await r.fulfill({ response, body: await response.text() + '\nwindow.__audit = { ctx, core, parts };\n' }); });
  await page.routeWebSocket(/\/ws(?:\?|$)/, ws => { socket = ws; ws.onMessage(raw => sent.push(JSON.parse(String(raw)))); });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?3d=1`);
  await page.waitForFunction(() => window.__audit && window.__office?.net.up);
  await page.evaluate(() => {
    const a = window.__audit, o = window.__office, s = o.store;
    s.floor = 'fixture'; s.you = 'fixture-self';
    s.project = { name: 'Plimbo', dir: '/fixture', branch: 'main', agentProviders: ['claude'], defaultProvider: 'claude' };
    for (const e of ['project', 'floor']) s.emit(e);
    document.getElementById('loading')?.remove(); document.getElementById('loading-screen')?.remove();
    a.core.upTop = false; a.core.trip = null; o.player.enabled = true; o.player.view = 'first';
    o.sky.show({ hour: 12, weather: 'clear' });
  });
  push({ t: 'hq.leads', view: { ownerName: 'Jonathan Fixture', ownerColor: color, mine: true, manager: false, leads: [
    { mac: true, id: 'project:Plimbo:ceo', project: 'Plimbo', floorId: 'fixture', projectIndex: 0, role: 'CEO', title: 'Main lead', computer: 'Mac mini',
      needsYou: false, leadStatus: { status: 'busy', updatedAt: Date.now() }, helpers: [{ id: 'fixture-helper', title: 'Build checkout', kind: 'worker', doing: 'working' }] },
    { mac: true, id: 'project:Plimbo:department:Marketing', project: 'Plimbo', floorId: 'fixture', projectIndex: 0, departmentIndex: 0, role: 'Marketing', title: 'Marketing lead', computer: 'Mac mini', needsYou: false },
  ] } });
  await page.waitForFunction(() => window.__office.scene.getObjectByName('project-body-project:Plimbo:ceo'));
  const linked = await page.evaluate(() => {
    const g = window.__office.scene.getObjectByName('linked-project-leads');
    return g.children.filter(o => o.name.startsWith('project-body-')).map(o => ({
      role: o.userData.personal.role, ring: '#' + o.getObjectByName('owner-ring').material.color.getHexString(),
      lines: o.getObjectByName('personal-nameplate').userData.lines,
    }));
  });
  assert.deepEqual(linked.map(l => l.role), ['CEO', 'Marketing']);
  assert.ok(linked.every(l => l.ring === color && l.lines.length === 2));
  assert.match(linked[0].lines[0], /Jonathan's · Plimbo Main lead/);
  evidence.push({ linked });
  await shot('linked-project-leads', () => stand(-3.8, 5.3, Math.PI, 0.02));
  push({ t: 'hq.leads' });
  // Actual office Worker alongside the personal models, on the open floor, for direct visual comparison.
  await page.evaluate(async () => {
    const { Worker } = await import('/world/character/worker.ts');
    const { PersonalPerson } = await import('/world/personal-agents/person.ts');
    const { PersonalHelper } = await import('/world/personal-agents/helper.ts');
    const { Person } = await import('/world/character/person.ts');
    const Group = window.__office.scene.getObjectByName('linked-project-leads').constructor;
    const group = new Group(); group.name = 'personal-comparison';
    const office = new Worker('Office worker', '#4a7dbd'); office.setOwner('Office'); office.setStatus('idle', false); office.root.position.set(-0.9, 0, 0);
    const person = new PersonalPerson('Nova', '#1e40c8', { skin: 2, hair: 4, style: 1 }); person.setUniform('Jonathan', 'Plimbo', 'CEO', '#1e40c8'); person.root.position.set(0.9, 0, 0);
    for (const m of [office, person]) { group.add(m.root); m.update(0.1, 1); }
    group.position.set(-14, 0, -4); window.__office.scene.add(group);
    window.__comparison = { group, office, person, PersonalPerson, PersonalHelper, Person };
    if (office.root.getObjectByName('owner-ring')) throw Error('Office worker has a personal ring');
  });
  await shot('office-vs-personal', width => stand(-14, width < 500 ? 6 : 2.5, 0, -0.07));
  await page.evaluate(() => {
    const { group, office, person, PersonalPerson, PersonalHelper, Person } = window.__comparison;
    const officePerson = new Person('Office person', '#e07a3f', { skin: 0, hair: 0, style: 0 });
    const marketing = new PersonalPerson('Marketing', '#1e40c8', { skin: 1, hair: 2, style: 2 }); marketing.setUniform('Jonathan', 'Plimbo', 'Marketing', '#1e40c8');
    const helper = new PersonalHelper('Codex'); helper.dress('Codex', 'Build checkout', '#1e40c8'); helper.setStatus('working', false);
    group.position.set(-6, 0, 1.5);
    const models = [office, officePerson, person, marketing, helper];
    models.forEach((m, i) => { m.root.position.set((i - 2) * 0.86, 0, 0); group.add(m.root); m.update(1, 2); });
    if (officePerson.root.getObjectByName('owner-ring')) throw Error('Office person has a personal ring');
  });
  await shot('across-the-room', () => stand(-6, 10.5, 0, -0.07));
  await page.evaluate(() => window.__office.sky.show({ hour: 21, weather: 'clear' }));
  await page.waitForTimeout(1200);
  await shot('across-the-room-night', () => stand(-6, 10.5, 0, -0.07));
  await page.evaluate(() => { window.__office.sky.show({ hour: 12, weather: 'clear' }); window.__office.scene.getObjectByName('personal-comparison').removeFromParent(); });
  await stand(8.3, -10.3, Math.atan2(8.3 - 9.8, -10.3 + 7.3), 0.12);
  push({ t: 'drafts', state: { enabled: true, canStart: true, here: { id: 'fixture', name: 'Plimbo', createdAt: 1, ownerColor: color, leadName: 'Nova', online: true, boards: { ideas: [], decisions: [], plan: [], screens: [], brand: { colors: [] } } } } });
  await page.waitForTimeout(700);
  const draft = await page.evaluate(() => {
    let found; window.__office.scene.getObjectByName('drafts').traverse(o => { if (o.userData.personal) found = { ...o.userData.personal, band: '#' + o.getObjectByName('owner-band').material.color.getHexString() }; }); return found;
  });
  assert.equal(draft?.band, color); assert.equal(draft.label, "Jonathan's · Plimbo CEO"); evidence.push({ draft });
  await shot('draft-lead', () => stand(8.3, -10.3, Math.atan2(8.3 - 9.8, -10.3 + 7.3), -0.2));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
  assert.deepEqual(errors, []);
  writeFileSync(out + '/evidence.json', JSON.stringify({ acrossTheRoomDistanceMeters: 9, evidence, errors }, null, 2));
  console.log(`PASS: linked leads, materials, silhouettes, labels, draft and desktop/phone captures: ${out}`);
} finally { await browser.close(); await server.close(); }
