import { createHash } from 'node:crypto';
import type { HQBlock, HQNeeds, LeadStatus } from '../../../shared/protocol/hq.js';
import { HELPER_CAP, workLabel, type WorkHelper } from '../../../shared/protocol/live-work.js';
import { t3Client, type T3Client } from './client.js';
import { listThreads, readThread, terminalStatus, type Thread } from './threads.js';

export function threadStatus(thread?: Thread): LeadStatus {
  const status = !thread ? 'unknown' : (thread.pendingRequestCount ?? 0) > 0 ? 'busy'
    : thread.settled || thread.archived || terminalStatus(thread.status) ? 'idle'
      : thread.blockedOnThreadWait || ['preparing', 'queued', 'starting', 'running', 'working', 'paused'].includes(thread.status) ? 'busy'
        : ['idle', 'waiting'].includes(thread.status) ? 'idle' : 'unknown';
  const updatedAt = thread && Date.parse(thread.updatedAt);
  const active = !thread || (!thread.pendingRequestCount && thread.status !== 'paused' && !thread.blockedOnThreadWait);
  return { status, updatedAt: updatedAt && Number.isFinite(updatedAt) ? updatedAt : Date.now(), ...(!active && status === 'busy' ? { active: false as const } : {}) };
}
export function threadBlock(thread?: Thread): HQBlock | undefined {
  if (!thread || thread.archived) return;
  if (thread.status === 'failed') return 'failed';
  if (thread.settled || terminalStatus(thread.status)) return;
  if (thread.blockedOnThreadWait) return 'dependency';
  if (thread.status === 'paused') return 'paused';
}
const childOf = (t: Thread, parent: string) => t.parentThreadId === parent && (t.relationshipToParent === 'subagent' || t.relationshipToParent === 'fork');
const canHelp = (t: Thread) => !t.settled && !t.archived && !terminalStatus(t.status);
export function threadHelpers(threads: Thread[], parent: string): WorkHelper[] {
  return threads.filter(t => childOf(t, parent) && canHelp(t) && threadStatus(t).status === 'busy')
    .slice(0, HELPER_CAP).map(t => ({ id: createHash('sha256').update(`t3:${t.threadId}`).digest('hex').slice(0, 32), title: workLabel(t.title) || 'Helper', kind: 'subagent' }));
}
export function threadNeeds(thread?: Thread, existing?: HQNeeds): HQNeeds | undefined {
  const count = thread?.pendingRequestCount;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0 || thread?.archived || thread?.settled || terminalStatus(thread?.status)) return existing;
  return { open: Math.min(Number.MAX_SAFE_INTEGER, (existing?.open ?? 0) + count), items: ['Needs your answer in T3', ...(existing?.items ?? [])].slice(0, 3),
    stale: existing?.stale ?? false, at: existing?.at ?? new Date(threadStatus(thread).updatedAt).toISOString(),
    ...(existing?.open === null || existing?.partial ? { partial: true } : {}) };
}
/** List has no pendingRequestCount in the supplied contract: detail is required. */
export async function observeThreads(client: T3Client, ids: string[]): Promise<Thread[] | undefined> {
  if (!ids.length) return [];
  try {
    const threads = await listThreads(client);
    const leads = new Set(ids);
    await Promise.all(threads.map(async (t, index) => {
      const lead = leads.has(t.threadId);
      const needsDetail = t.parentThreadId && leads.has(t.parentThreadId) && childOf(t, t.parentThreadId) &&
        canHelp(t) && t.pendingRequestCount === undefined && threadStatus(t).status !== 'busy';
      if (!lead && !needsDetail) return;
      try {
        const detail = await readThread(client, t.threadId, Math.max(-1, t.itemCount - 1));
        threads[index] = { ...t, ...detail.thread };
      } catch (error) {
        if (lead) throw error;
      }
    }));
    return threads;
  } catch { return undefined; }
}
const observations = new Map<string, { key: string; at: number; value: Promise<Thread[] | undefined> }>();
/** Share snapshot and helper reads, including an in-flight observation. */
export function snapshotThreads(home: string, ids: string[]) {
  const key = [...new Set(ids)].sort().join('\n'), cached = observations.get(home);
  if (cached?.key === key && Date.now() - cached.at < 2500) return cached.value;
  const value = observeThreads(t3Client(home), [...new Set(ids)]);
  observations.set(home, { key, at: Date.now(), value });
  return value;
}
