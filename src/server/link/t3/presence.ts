import { createHash } from 'node:crypto';
import type { HQNeeds, LeadStatus } from '../../../shared/protocol/hq.js';
import { HELPER_CAP, workLabel, type WorkHelper } from '../../../shared/protocol/live-work.js';
import { t3Client, type T3Client } from './client.js';
import { listThreads, readThread, terminalStatus, type Thread } from './threads.js';

export function threadStatus(thread?: Thread): LeadStatus {
  const status = !thread ? 'unknown' : thread.pendingRequestCount ? 'busy'
    : ['running', 'working', 'preparing', 'queued', 'paused'].includes(thread.status) ? 'busy'
      : thread.status === 'idle' || thread.settled || terminalStatus(thread.status) ? 'idle' : 'unknown';
  const updatedAt = thread && Date.parse(thread.updatedAt);
  return { status, updatedAt: updatedAt && Number.isFinite(updatedAt) ? updatedAt : Date.now() };
}
export function threadHelpers(threads: Thread[], parent: string): WorkHelper[] {
  return threads.filter(t => t.parentThreadId === parent && ['subagent', 'fork'].includes(t.relationshipToParent ?? ''))
    .slice(0, HELPER_CAP).map(t => ({ id: createHash('sha256').update(`t3:${t.threadId}`).digest('hex').slice(0, 32), title: workLabel(t.title) || 'Helper', kind: 'subagent' }));
}
export function threadNeeds(threads: (Thread | undefined)[], existing?: HQNeeds): HQNeeds | undefined {
  const count = threads.filter(t => t?.pendingRequestCount).length;
  if (!count) return existing;
  return { open: (existing?.open ?? 0) + count, items: ['Needs your answer in T3', ...(existing?.items ?? [])].slice(0, 20), stale: existing?.stale ?? false, at: existing?.at ?? new Date().toISOString() };
}
/** List has no pendingRequestCount in the supplied contract: detail is required. */
export async function observeThreads(client: T3Client, ids: string[]): Promise<Thread[] | undefined> {
  if (!ids.length) return [];
  try {
    const threads = await listThreads(client);
    await Promise.all(ids.map(async id => {
      const index = threads.findIndex(t => t.threadId === id);
      if (index < 0) return;
      const detail = await readThread(client, id, Math.max(-1, threads[index].itemCount - 1));
      threads[index] = { ...threads[index], ...detail.thread };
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
