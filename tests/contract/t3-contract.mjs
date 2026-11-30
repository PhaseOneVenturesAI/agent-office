#!/usr/bin/env node
// Manual only. node tests/contract/t3-contract.mjs ~/.agent-office/link/t3-oauth.json <throwaway-thread-id>  (after `agent-office link --t3-pair`)
// Sends real messages to the supplied T3 thread. Never included in npm test.
import assert from 'node:assert/strict';
import { constants, openSync, fstatSync, readFileSync, closeSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { tsImport } from 'tsx/esm/api';
const { T3Client } = await tsImport('../../src/server/link/t3/client.ts', import.meta.url);
const { T3Talk } = await tsImport('../../src/server/link/t3/talk.ts', import.meta.url);
if (process.argv.length !== 4 || !/^[\w.:%-]{1,256}$/.test(process.argv[3])) throw Error('Usage: node tests/contract/t3-contract.mjs <t3-oauth.json> <throwaway-thread-id>');
const fd = openSync(process.argv[2], constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
let token;
try {
  const stat = fstatSync(fd);
  assert.ok(stat.isFile() && stat.size <= 8192 && (stat.mode & 0o777) === 0o600 && stat.uid === process.getuid?.(), 'The T3 approval file must be a private, owned regular file');
  token = readFileSync(fd, 'utf8');
} finally { closeSync(fd); }
const root = path.resolve(import.meta.dirname, '../../.paradev'); mkdirSync(root, { recursive: true });
const home = mkdtempSync(path.join(root, 't3-contract-'));
let talk;
try {
  const directory = path.join(home, '.agent-office/link'); mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(directory, 't3-oauth.json'), token, { mode: 0o600 }); token = undefined;
  const client = new T3Client(home), frames = [], threadId = process.argv[3], id = randomUUID();
  talk = new T3Talk(home, f => frames.push(f), { now: Date.now, after: () => () => {} }, client);
  await talk.poll();
  await talk.receive({ t: 'lead.send', id, target: { cofounder: true }, from: 'Jonathan', text: 'reply with exactly: pong' }, threadId);
  const pending = talk.journal.pending.get(id); assert.ok(pending?.runId, 'Initial send must return a run');
  const duplicate = await client.call('t3_thread_send', { threadId, message: pending.message, mode: 'auto', clientRequestId: id });
  assert.equal(duplicate.runId, pending.runId, 'Same clientRequestId must produce one run');
  const until = Date.now() + 180000;
  let cursor = null, settled = false, eventsOk = false, sawEvent = false;
  while (Date.now() < until) {
    // T3 0.1.13 has no events/* methods; then the thread itself says whether the run settled.
    try { const events = await client.rpc('events/poll', { name: 'thread.run_settled', cursor }); cursor = events.cursor; eventsOk = true;
      if (events.events.some(e => (e.data ?? e.params?.data)?.threadId === threadId)) { sawEvent = true; console.log('event shape:', JSON.stringify(events.events[0]).slice(0, 400)); } }
    catch { eventsOk = false; }
    { const read = await client.call('t3_thread_read', { threadId, view: 'messages', limit: 1 }); settled ||= read.thread.latestRunId === pending.runId && (read.thread.settled || ['completed', 'failed', 'cancelled', 'interrupted'].includes(read.thread.status) && !read.thread.activeRunId); }
    await talk.poll();
    if (settled && frames.some(f => f.t === 'lead.reply')) break;
    await new Promise(r => setTimeout(r, 3000));
  }
  assert.ok(settled, 'Expected the run to settle');
  assert.match(frames.find(f => f.t === 'lead.reply')?.text ?? '', /pong/, 'Mirrored assistant reply must contain pong');
  console.log(`PASS (events/poll ${eventsOk ? 'works' : 'unavailable'}${sawEvent ? ', run_settled event seen for this thread' : ''})`);
} finally { await talk?.close(); rmSync(home, { recursive: true, force: true }); }
