import path from 'node:path';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { TALK_ID } from '../../../shared/protocol/lead-talk.js';
import { privateRecord } from '../project-registry.js';
import { T3Error } from './token.js';
import { t3Id } from './registry.js';
export interface Pending {
  officeId: string; threadId: string; runId: string | null; afterPosition: number; message: string; sentAt: number;
}
export const EVENT_NAMES = ['thread.run_settled', 'thread.needs_input'] as const;
export type EventName = typeof EVENT_NAMES[number];
const positionOK = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= -1;
/** Private, atomic delivery journal. A null runId covers a crash before the send response. */
export class Positions {
  private values: Record<string, number> = Object.create(null);
  readonly pending = new Map<string, Pending>();
  readonly replies = new Map<string, string>();
  readonly cursors: Partial<Record<EventName, string | null>> = {};
  readonly file: string;
  constructor(home: string) {
    this.file = path.join(home, '.agent-office/link/t3-positions.json');
    let fd: number | undefined;
    try {
      fd = openSync(this.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024 || (stat.mode & 0o777) !== 0o600 || process.getuid && stat.uid !== process.getuid()) throw Error();
      const raw = JSON.parse(readFileSync(fd, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error();
      // Upgrade the original position-only checkpoint on the next write.
      for (const [id, position] of Object.entries(raw.version === 1 ? raw.positions : raw)) {
        if (!t3Id(id) || !positionOK(position)) throw Error();
        this.values[id] = position;
      }
      if (raw.version === 1) {
        if (!Array.isArray(raw.pending) || raw.pending.length > 20) throw Error();
        for (const p of raw.pending) {
          if (!TALK_ID.test(p.officeId) || !t3Id(p.threadId) || p.runId !== null && !t3Id(p.runId) ||
            !positionOK(p.afterPosition) || typeof p.message !== 'string' || !p.message.trim() || p.message.length > 120000 || !Number.isFinite(p.sentAt)) throw Error();
          this.pending.set(p.officeId, p);
        }
        for (const name of EVENT_NAMES) {
          const cursor = raw.cursors?.[name];
          if (cursor !== undefined && cursor !== null && (typeof cursor !== 'string' || cursor.length > 4096)) throw Error();
          if (cursor !== undefined) this.cursors[name] = cursor;
        }
        for (const [id, reply] of Object.entries(raw.replies ?? {})) {
          if (!this.pending.has(id) || typeof reply !== 'string' || reply.length > 4000) throw Error();
          this.replies.set(id, reply);
        }
      }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new T3Error('Cannot safely read T3 reply positions'); }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  get(id: string) { return this.values[id] ?? -1; }
  set(id: string, position: number) {
    if (!t3Id(id) || !positionOK(position)) throw new T3Error('Invalid T3 reply position');
    if (position < this.get(id)) throw new T3Error('T3 reply position moved backwards');
    this.values[id] = position; this.save();
  }
  remove(id: string) { this.pending.delete(id); this.replies.delete(id); this.save(); }
  save() { privateRecord(this.file, { version: 1, positions: this.values, cursors: this.cursors, pending: [...this.pending.values()], replies: Object.fromEntries(this.replies) }); }
}
