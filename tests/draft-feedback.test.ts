import { boundMacSnapshot } from '../src/server/hq/local/bounds.js';
import { MAC_BYTES, type MacSnapshot } from '../src/server/hq/wire.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { appendFeedback } from '../src/server/cubbies/local/feedback.js';
import { cleanDraftBoards } from '../src/server/drafts/boards.js';
import { boardFeedbackBytes, feedbackBytes, FEEDBACK_FULL } from '../src/server/drafts/feedback-budget.js';
import { DRAFT_LIMITS } from '../src/shared/protocol/drafts.js';

import { kickoffDocuments } from '../src/server/drafts/documents.js';
const now = 1_800_000_000_000;
function fullBoard() {
  const card = (i: number) => ({ id: String(i).padStart(64, 'c'), title: 'T'.repeat(120), note: 'N'.repeat(DRAFT_LIMITS.note),
    status: 'approved', ...(i < DRAFT_LIMITS.images ? { image: { hash: i.toString(16).padStart(64, 'a'),
      mime: 'image/webp', width: 4000, height: 4000 } } : {}),
    feedback: Array.from({ length: i === 0 ? DRAFT_LIMITS.feedbackPerCard : i <= 21 ? 2 : 1 }, (_, n) => ({ id: `${i}-${n}`.padStart(128, 'n'), text: `${i}-${n}`.padEnd(12, 'x'), at: now })) });
  const boards = cleanDraftBoards({ ideas: Array.from({ length: DRAFT_LIMITS.ideas }, (_, i) => card(i)),
    screens: Array.from({ length: DRAFT_LIMITS.screens }, (_, i) => card(i + DRAFT_LIMITS.ideas)),
    decisions: Array(16).fill('D'.repeat(300)), plan: Array(16).fill('P'.repeat(300)),
    brand: { name: 'B'.repeat(80), tagline: 'T'.repeat(200), colors: Array(6).fill('#ffffff') } });
  boards.ideas[0].feedback[0].text += 'x'.repeat(DRAFT_LIMITS.feedbackBytes - boardFeedbackBytes(boards));
  assert.equal(boardFeedbackBytes(boards), DRAFT_LIMITS.feedbackBytes);
  return boards;
}

test('feedback budget counts UTF-8 and escaping with room for maximum IDs and timestamps', () => {
  const note = { id: 'n'.repeat(128), text: '界😀\n\t"\\', at: Number.MIN_SAFE_INTEGER };
  assert.equal(feedbackBytes(note), Buffer.byteLength(JSON.stringify(note.text)) - 2 + DRAFT_LIMITS.feedbackNoteOverhead);
  assert.ok(feedbackBytes(note) >= Buffer.byteLength(JSON.stringify(note)) + 1);
});

test('a full ASCII board fits a Mac snapshot, and kickoff exports every note', t => {
  const boards = fullBoard();
  const frame: MacSnapshot = { t: 'hq.snapshot', computerId: 'mac', observedAt: Date.now(),
    projects: [{ project: { name: 'Board', hasMainLead: true, departmentLeads: [] }, agents: [], draft: boards }] };
  const bytes = Buffer.byteLength(JSON.stringify(frame));
  assert.ok(bytes < MAC_BYTES, `${bytes} bytes leaves at least 4 KiB of headroom`);
  t.diagnostic(`Full board frame: ${bytes} bytes`);
  assert.deepEqual(boundMacSnapshot(frame).projects[0].draft, boards);
  const exported = kickoffDocuments('Board', boards)['docs/FEEDBACK.md'].toString();
  for (const card of [...boards.ideas, ...boards.screens]) for (const note of card.feedback) assert.ok(exported.includes(`${note.at}: ${note.text}`), note.id);
});

test('full board refuses new feedback without changing the Mac file, then accepts after local resolution', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'feedback-budget-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.agent-office'));
  const boards = fullBoard(), file = path.join(dir, '.agent-office/feedback.json');
  writeFileSync(file, '{}');
  const note = { id: 'new-note', text: 'More contrast', at: Date.now() };
  assert.throws(() => appendFeedback(dir, boards, boards.ideas[0].id, note), new RegExp(FEEDBACK_FULL));
  assert.equal(readFileSync(file,'utf8'), '{}');
  boards.ideas[0].feedback = [];
  appendFeedback(dir, boards, boards.ideas[0].id, note);
  assert.equal(JSON.parse(readFileSync(file,'utf8'))[boards.ideas[0].id][0].id, note.id);
  assert.throws(() => appendFeedback(dir, boards, boards.ideas[0].id, note), /already saved/);
});
