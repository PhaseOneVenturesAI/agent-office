// A real browser renders the production limits panel from routed server-message fixtures.
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const root = realpathSync(process.cwd());
const output = `${root}/.paradev/shots-mac-limits`;
mkdirSync(output, { recursive: true });
const server = await createServer({
  configLoader: 'runner', cacheDir: `${root}/.paradev/mac-limits-vite`, logLevel: 'warn',
  server: { host: '127.0.0.1', port: 0, fs: { allow: [root] } },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/mac-limits-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><title>Plan limits</title><link rel="stylesheet" href="/style.css">
    <aside class="side"><section id="limits" class="panel limits hidden"></section></aside>
    <script type="module">
      import { store } from '/state/index.ts';
      import { renderLimits } from '/ui/limits.ts';
      store.on('limits', renderLimits);
      window.receiveFixture = frame => store.apply(frame);
    </script>`,
  }));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/mac-limits-fixture`);
  await page.waitForFunction(() => typeof window.receiveFixture === 'function');
  const at = Date.now();
  const plan = (pct, age = 0) => ({ plan: 'Max', at: at - age, windows: [
    { label: '5h session', pct, resetsAt: at + 2_400_000 },
    { label: 'Week', pct: pct + 8, resetsAt: at + 180_000_000 },
  ] });
  const receive = frame => page.evaluate(frame => window.receiveFixture(frame), frame);
  await receive({ t: 'limits', state: { claude: plan(24) } });
  await receive({ t: 'mac.limits', accounts: [
    { provider: 'claude', account: 'jonathan', ...plan(68) },
    { provider: 'claude', account: 'info', ...plan(84, 310_000), error: true },
    { provider: 'codex', ...plan(31) },
    { provider: 'kimi', ...plan(22) },
  ] });

  const meter = page.locator('#limits');
  const text = await meter.innerText();
  assert.match(text, /Claude · jonathan/);
  assert.match(text, /Claude · info/);
  assert.match(text, /Stale · last read from Mac/);
  assert.match(text, /Mac read unavailable/);
  assert.match(text, /Office/);
  await meter.screenshot({ path: `${output}/claude-accounts.png` });

  await meter.getByRole('tab', { name: 'Codex' }).click();
  assert.match(await meter.innerText(), /31%/);
  assert.equal(await meter.getByRole('tab', { name: 'Codex' }).getAttribute('aria-selected'), 'true');
  await receive({ t: 'limits', state: { claude: plan(25) } });
  assert.equal(await meter.getByRole('tab', { name: 'Codex' }).getAttribute('aria-selected'), 'true');
  await meter.getByRole('tab', { name: 'Kimi' }).click();
  assert.match(await meter.innerText(), /22%/);
  await receive({ t: 'mac.limits', accounts: [] });
  assert.equal(await meter.getByRole('tab').count(), 0);
  assert.match(await meter.innerText(), /25%/);
  assert.deepEqual(errors, []);
  console.log(`Mac limits screenshot: ${output}/claude-accounts.png`);
} finally {
  await browser?.close();
  await server.close();
}
