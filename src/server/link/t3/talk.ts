import { terminalStatus } from './threads.js';
import type { LeadReply, LeadSend, LeadStateFrame } from '../../../shared/protocol/lead-talk.js';
import type { TalkClock } from '../talk.js';
import { t3Client, type T3Client } from './client.js';
import { Positions, EVENT_NAMES, type EventName, type Pending } from './positions.js';
import { t3Id } from './registry.js';
import { listThreads, readMessages } from './threads.js';
import { T3Error } from './token.js';
import { readGrant } from './oauth.js';

const EXPIRE_MS = 31 * 60_000;
const terminal = terminalStatus;
export const t3Message = (frame: Pick<LeadSend, 'from' | 'text'>) =>
  `[From ${frame.from} in the office]\n(Answer here; your reply goes back to the office automatically. Don't use SendMessage for it.)\n\n${frame.text}`;
interface Occurrence { name?: string; data?: { threadId?: string; runId?: string }; params?: { data?: { threadId?: string; runId?: string } } }
interface Poll { events: Occurrence[]; cursor: string | null; truncated: boolean; hasMore?: boolean }
/** One serialized journal owner, independent of Claude sessions and app queues. */
export class T3Talk {
  readonly journal: Positions;
  private client: T3Client;
  private work = Promise.resolve();
  private closed = false;
  private replay = true;
  private epoch: number;
  private cancel?: () => void;
  private lastList = -Infinity;
  constructor(private home: string, private send: (f: LeadReply | LeadStateFrame) => unknown, private clock: TalkClock, client?: T3Client) {
    this.journal = new Positions(home); this.client = client ?? t3Client(home); this.epoch = this.client.epoch;
  }
  start() { void this.poll(); }
  private enqueue(fn: () => Promise<void>) {
    const job = this.work.then(async () => { if (!this.closed) await fn(); });
    this.work = job.catch(() => { this.replay = true; }); return job;
  }
  receive(frame: LeadSend, threadId: string) {
    readGrant(this.home);
    return this.enqueue(async () => {
      if (this.journal.pending.has(frame.id)) return;
      if (this.journal.pending.size >= 20 || [...this.journal.pending.values()].some(p => p.threadId === threadId)) {
        this.send({ t: 'lead.state', id: frame.id, state: 'failed', path: 't3', error: 'This lead already has a waiting message' }); return;
      }
      try {
        const before = await readMessages(this.client, threadId, this.journal.get(threadId));
        this.journal.set(threadId, before.position);
        const p: Pending = { officeId: frame.id, threadId, runId: null, afterPosition: before.position, message: t3Message(frame), sentAt: this.clock.now() };
        this.journal.pending.set(frame.id, p); this.journal.save();
        await this.resend(p);
      } catch (e) {
        this.send({ t: 'lead.state', id: frame.id, state: 'failed', path: 't3', error: e instanceof T3Error ? e.message : 'Could not send to T3 on this Mac' });
        this.journal.remove(frame.id);
      } finally { this.schedule(); }
    });
  }
  private async resend(p: Pending) {
    const result = await this.client.call<{ runId: string }>('t3_thread_send', { threadId: p.threadId, message: p.message, mode: 'auto', clientRequestId: p.officeId });
    if (!t3Id(result.runId)) throw new T3Error('T3 returned an invalid run id');
    p.runId = result.runId; this.journal.save();
    this.send({ t: 'lead.state', id: p.officeId, state: 'delivered', path: 't3' });
  }
  private expired(p: Pending) {
    if (this.clock.now() - p.sentAt < EXPIRE_MS) return false;
    if (this.send({ t: 'lead.state', id: p.officeId, state: 'failed', path: 't3', error: 'No reply yet; check the lead in T3' }) !== false) this.journal.remove(p.officeId);
    return true;
  }
  private flushReply(p: Pending) {
    const text = this.journal.replies.get(p.officeId);
    if (!text) return false;
    // Preserve the journal while the office socket is disconnected or not yet admitted.
    if (!this.closed && this.send({ t: 'lead.reply', id: p.officeId, text }) !== false) this.journal.remove(p.officeId);
    return true;
  }
  private needs(p: Pending) { this.send({ t: 'lead.state', id: p.officeId, state: 'working', path: 't3', error: 'Needs your answer in T3' }); }
  private async reconcile(p: Pending, settledRun?: string) {
    if (this.expired(p) || this.flushReply(p)) return true;
    const read = await readMessages(this.client, p.threadId, this.journal.get(p.threadId));
    if (read.thread.pendingRequestCount) this.needs(p);
    const settled = p.runId !== null && (settledRun === p.runId || read.recentRuns.some(r => r.runId === p.runId && terminal(r.status)) ||
      read.thread.latestRunId === p.runId && (read.thread.settled || terminal(read.thread.status) && !read.thread.activeRunId));
    if (settled) {
      // Timeline entries can change in place while streaming. Re-read this office turn's
      // baseline only once settled, so restart/needs-input reads cannot lose partial text.
      const final = this.journal.get(p.threadId) > p.afterPosition ? await readMessages(this.client, p.threadId, p.afterPosition) : read;
      const text = final.items.filter(i => i.runId === p.runId && i.type === 'assistant_message' && i.createdBy === 'agent')
        .map(i => i.text?.trim()).filter(Boolean).join('\n\n').slice(0, 4000);
      if (text) this.journal.replies.set(p.officeId, text);
    }
    this.journal.set(p.threadId, read.position);
    this.flushReply(p);
    return settled;
  }
  private async event(event: Occurrence, name?: string) {
    const data = event.params?.data ?? event.data;
    if (!data?.threadId) return;
    for (const p of [...this.journal.pending.values()]) if (p.threadId === data.threadId) {
      if ((event.name ?? name) === 'thread.needs_input') { this.needs(p); await this.reconcile(p); }
      else await this.reconcile(p, data.runId);
    }
  }
  private async events(name: EventName) {
    for (let page = 0; page < 100; page++) {
      const result = await this.client.rpc<Poll>('events/poll', { name, cursor: this.journal.cursors[name] ?? null });
      if (!Array.isArray(result.events) || result.cursor !== null && typeof result.cursor !== 'string') throw new T3Error('T3 returned invalid events');
      if (result.truncated) for (const p of [...this.journal.pending.values()]) await this.reconcile(p);
      for (const event of result.events) await this.event(event, name);
      // Commit cursor only after every event has been reconciled.
      this.journal.cursors[name] = result.cursor; this.journal.save();
      if (!result.hasMore) return;
    }
    throw new T3Error('T3 event poll exceeded its observation budget');
  }
  private eventsRetryAt = 0;
  poll() {
    this.cancel?.();
    return this.enqueue(async () => {
      try {
        for (const p of [...this.journal.pending.values()]) { if (!this.expired(p)) this.flushReply(p); }
        if (this.replay || this.epoch !== this.client.epoch) {
          for (const p of [...this.journal.pending.values()]) if (!await this.reconcile(p)) await this.resend(p);
          this.replay = false; this.epoch = this.client.epoch;
        }
        // An unsupported event method must not disable the slow list/read fallback.
        if (this.clock.now() - this.lastList >= 60_000) {
          await listThreads(this.client);
          for (const p of [...this.journal.pending.values()]) await this.reconcile(p);
          this.lastList = this.clock.now();
        }
        // T3 0.1.13 has no events/* methods at its negotiated MCP version; then read each pending thread directly
        // on every cycle (3 s while a message is pending) and retry events every 10 minutes.
        if (this.clock.now() >= this.eventsRetryAt) {
          try { for (const name of EVENT_NAMES) await this.events(name); this.eventsRetryAt = 0; }
          catch { this.eventsRetryAt = this.clock.now() + 600_000; }
        }
        // Backstop: events prompt replies early, but a pending thread is also read directly each cycle, so an
        // unfamiliar event payload can't delay a reply (only threads with an office message waiting are read).
        for (const p of [...this.journal.pending.values()]) await this.reconcile(p);
        for (const notification of this.client.drainNotifications()) {
          if (notification.method === 'notifications/events/active' && notification.params?.truncated) {
            for (const p of [...this.journal.pending.values()]) await this.reconcile(p);
          } else if (notification.method === 'notifications/events/event') await this.event(notification.params);
        }
      } catch { this.replay = true; }
      finally { this.schedule(); }
    });
  }
  private schedule() {
    this.cancel?.();
    if (!this.closed) this.cancel = this.clock.after(() => { void this.poll(); }, this.journal.pending.size ? 3000 : 30_000);
  }
  async close() { this.closed = true; this.cancel?.(); await this.work; }
}
