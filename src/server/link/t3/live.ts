import type { MacConfig } from '../../hq/local/config.js';
import { macEntries } from '../../hq/local/snapshot.js';
import { projectRegistry } from '../project-registry.js';
import type { TalkClock } from '../talk.js';
import type { TalkTarget } from '../../../shared/protocol/lead-talk.js';
import { HELPER_CAP, workTargetKey, type HQActivity } from '../../../shared/protocol/live-work.js';
import { snapshotThreads, threadHelpers } from './presence.js';
import { t3Id } from './registry.js';

const clock: TalkClock = { now: Date.now, after(fn, ms) { const timer = setTimeout(fn, ms); timer.unref(); return () => clearTimeout(timer); } };
export function registeredThreads(config: MacConfig): { threadId: string; target: TalkTarget }[] {
  const registry = projectRegistry(config), cofounder = registry.cofounder;
  const targets: { threadId: string; target: TalkTarget }[] = [];
  if (cofounder?.transport === 't3' && t3Id(cofounder.t3ThreadId)) targets.push({ threadId: cofounder.t3ThreadId, target: { cofounder: true } });
  for (const entry of macEntries(registry)) {
    if (entry.transport !== 't3') continue;
    if (entry.t3ThreadId) targets.push({ threadId: entry.t3ThreadId, target: { project: entry.project.name } });
    entry.departments.forEach((d, department) => { if (d.t3ThreadId) targets.push({ threadId: d.t3ThreadId, target: { project: entry.project.name, department } }); });
  }
  return targets;
}
/** Joins authoritative thread helpers with the hook's tool line; hook snapshots cannot erase them. */
export class T3Live {
  private closed = false;
  private cancel?: () => void;
  private polling?: Promise<void>;
  private helpers = new Map<string, HQActivity>();
  private hooks = new Map<string, HQActivity>();
  constructor(private config: MacConfig, private send: (frame: HQActivity) => unknown, private timer = clock, private observe = snapshotThreads) {}
  start() { void this.poll(); }
  activity = (frame: HQActivity) => {
    const key = workTargetKey(frame.target);
    if (this.helpers.has(key)) { this.hooks.set(key, frame); this.emit(key); }
    else this.send(frame);
  };
  private emit(key: string) {
    const thread = this.helpers.get(key); if (!thread || this.closed) return;
    const hook = this.hooks.get(key);
    this.send({ ...thread, ...(hook?.doing ? { doing: hook.doing } : {}), helpers: thread.helpers.slice(0, HELPER_CAP) });
  }
  poll(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.polling) return this.polling;
    this.cancel?.();
    this.polling = this.collect().catch(() => { /* unreadable registry: retry without exposing local data */ }).finally(() => {
      this.polling = undefined;
      if (!this.closed) this.cancel = this.timer.after(() => { void this.poll(); }, 15_000);
    });
    return this.polling;
  }
  private async collect() {
    const registered = registeredThreads(this.config);
    const threads = await this.observe(this.config.home, registered.map(t => t.threadId));
    if (this.closed) return;
    const next = new Map<string, HQActivity>();
    for (const lead of registered) next.set(workTargetKey(lead.target), { t: 'hq.activity', target: lead.target, helpers: threadHelpers(threads ?? [], lead.threadId) });
    for (const [key, previous] of this.helpers) if (!next.has(key)) {
      this.send({ ...previous, helpers: [] }); this.hooks.delete(key);
    }
    this.helpers = next;
    for (const key of next.keys()) this.emit(key);
  }
  async close() { this.closed = true; this.cancel?.(); await this.polling; this.helpers.clear(); this.hooks.clear(); }
}
