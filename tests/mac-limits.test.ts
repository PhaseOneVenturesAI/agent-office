import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LinkLimits, macLimitSources } from '../src/server/link/limits.js';
import { HQMac } from '../src/server/hq/mac.js';
import { Nodes } from '../src/server/nodes.js';
import { cleanMacLimits } from '../src/server/limits/mac-wire.js';
import { MAC_LIMITS_LEASE_MS, MAC_LIMITS_POLL_MS, type MacLimitsFrame } from '../src/shared/protocol/mac-limits.js';
import { timestampedLog } from '../src/server/link/log.js';
import { socket } from './support/draft-board.js';

const home = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mac-limits-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const wanted = { t: 'hq.limits.wanted', wanted: true };
const windows = [{ label: 'Week', pct: 62 }];

test('Mac discovers fixture homes and uses the existing provider readers in each home', async t => {
  const dir = home(t);
  const file = (name: string, body: unknown) => {
    const target = path.join(dir, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(body));
  };
  file('.claude.json', { oauthAccount: { emailAddress: 'jonathan@example.invalid' } });
  file('.claude-info/.claude.json', { oauthAccount: { emailAddress: 'different@example.invalid' } });
  file('.claude-work/.claude.json', {});
  file('.codex/auth.json', {});
  file('.kimi-code/credentials/kimi-code.json', { access_token: 'fixture' });
  file('.agent-office/link/config.json', { limitsHomes: [
    { provider: 'claude', home: '~/.claude-info', label: 'info' },
    { provider: 'claude', home: '~/.claude-work', label: 'work' },
  ] });
  const fake = path.join(dir, 'fake.cjs');
  writeFileSync(fake, `#!${process.execPath}
const path = require('node:path');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  if (req.request?.subtype === 'get_usage') {
    const home = process.env.CLAUDE_CONFIG_DIR ? path.basename(process.env.CLAUDE_CONFIG_DIR) : '.claude';
    console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'usage', response: {
      rate_limits: { five_hour: { utilization: { '.claude': 10, '.claude-info': 20, '.claude-work': 30 }[home] } }
    } } }));
  }
  if (req.method === 'initialize') console.log(JSON.stringify({ id: 1, result: {} }));
  if (req.method === 'account/rateLimits/read' && process.env.CODEX_HOME === path.join(${JSON.stringify(dir)}, '.codex'))
    console.log(JSON.stringify({ id: 2, result: { rateLimits: { primary: { usedPercent: 40 } } } }));
});`, { mode: 0o700 });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /^https:\/\/api\.kimi\.com\/coding\/v1\/(usages|me)$/);
    return Response.json({ usages: { limit_5h: { used_ratio: 0.5 } } });
  });
  const sources = macLimitSources(dir, () => fake);
  assert.deepEqual(sources.map(row => [row.provider, row.account]), [
    ['claude', 'jonathan'], ['claude', 'info'], ['codex', undefined], ['kimi', undefined], ['claude', 'work'],
  ]);
  const values = await Promise.all(sources.map(source => source.read()));
  assert.deepEqual(values.map(row => row?.windows[0]?.pct), [10, 20, 40, 50, 30]);
});

test('sampling needs a renewed lease, respects the minimum gap and retains prior numbers on errors', async () => {
  let now = 1000, reads = 0;
  const sent: MacLimitsFrame[] = [];
  const link = new LinkLimits(() => [{ key: 'claude', provider: 'claude', account: 'info', read: async () => {
    if (++reads === 2) throw Error('fixture failure');
    return { at: now, windows };
  } }], frame => { sent.push(frame); }, () => now);
  await link.poll();
  assert.equal(reads, 0);
  await link.receive(wanted);
  await link.poll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].accounts[0].at, now);
  now += MAC_LIMITS_LEASE_MS;
  await link.poll();
  await link.receive(wanted);
  await link.poll();
  assert.equal(reads, 1);
  link.disconnected();
  now += MAC_LIMITS_POLL_MS;
  await link.poll();
  assert.equal(reads, 1);
  await link.receive(wanted);
  await link.poll();
  assert.equal(reads, 2);
  assert.equal(sent[1].accounts[0].error, true);
  assert.equal(sent[1].accounts[0].at, 1000);
  assert.deepEqual(sent[1].accounts[0].windows, windows);
});

test('frame rejects invalid and oversized data and strips unknown fields', () => {
  const row = { provider: 'claude', account: 'info', windows, at: 1000 };
  const clean = (accounts: unknown[]) => cleanMacLimits({ t: 'hq.limits', accounts }, 1000);
  assert.equal(clean([row, { ...row, account: 'INFO' }]), undefined);
  assert.equal(clean([{ ...row, account: 'info@example.invalid' }]), undefined);
  assert.equal(clean([{ ...row, provider: 'other' }]), undefined);
  assert.equal(clean([{ ...row, windows: [{ label: 'Week', pct: 101 }] }]), undefined);
  assert.equal(clean([{ ...row, windows: Array(9).fill(windows[0]) }]), undefined);
  assert.equal(clean(Array.from({ length: 13 }, (_, i) => ({ ...row, account: `fixture-${i}` }))), undefined);
  assert.equal(clean([{ ...row, extra: 'x'.repeat(17_000) }]), undefined);
  const cleaned = clean([{ ...row, token: 'secret', windows: [{ ...windows[0], token: 'secret' }] }]);
  assert.ok(cleaned);
  assert.ok(!JSON.stringify(cleaned).includes('secret'));
});

test('only an admitted Mac can publish, only when its owner is watching, and only back to its owner', t => {
  const dir = home(t);
  let mac: HQMac;
  let watching = false;
  const published: string[] = [];
  const nodes = new Nodes(dir, () => mac?.refresh());
  t.after(() => nodes.close());
  const hq = { owns: (id?: string) => id === 'owner', is: (id?: string) => id === 'hq', floorId: 'hq' };
  mac = new HQMac(dir, hq, nodes, () => {}, Date.now, {
    owns: hq.owns, watching: () => watching, publish: owner => published.push(owner),
  });
  const pending = mac.pairings.create('owner', 'mini', 'Mac mini');
  mac.pairings.decide('owner', pending.id, true);
  const approved = mac.pairings.poll(pending.id, pending.secret);
  assert.equal(approved.state, 'approved');
  const ws = socket();
  nodes.attach(ws as any, approved.token!);
  ws.frame({ t: 'hello' });
  const frame = { t: 'hq.limits', accounts: [{ provider: 'claude', account: 'info', windows, at: Date.now() }] };
  watching = true;
  ws.frame(frame);
  assert.deepEqual(published, []);
  watching = false;
  ws.frame({ t: 'hq.hello', computerId: 'mini' });
  assert.deepEqual(ws.sent.at(-1), { ...wanted, wanted: false });
  ws.frame(frame);
  assert.deepEqual(published, []);
  watching = true;
  ws.frame({ t: 'ping' });
  assert.deepEqual(ws.sent.at(-1), wanted);
  ws.frame(frame);
  assert.deepEqual(published, ['owner']);
  assert.deepEqual(mac.limits.view('manager'), []);
  assert.deepEqual(mac.limits.view(undefined), []);
  assert.equal(mac.limits.view('owner')[0].account, 'info');
  ws.close();
  assert.equal(mac.limits.view('owner')[0].account, 'info');
  mac.revoke('owner', mac.links('owner')[0].id);
  assert.deepEqual(mac.limits.view('owner'), []);
});

test('every link log line has an ISO timestamp', () => {
  const lines: string[] = [];
  timestampedLog(line => lines.push(line), () => new Date(0))('first\nsecond');
  assert.deepEqual(lines, ['1970-01-01T00:00:00.000Z first', '1970-01-01T00:00:00.000Z second']);
});
