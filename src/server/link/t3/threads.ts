import type { T3Client } from './client.js';
import { t3Id } from './registry.js';
import { T3Error } from './token.js';
export interface Thread {
  threadId: string; projectId: string; title: string; status: string; settled: boolean; archived?: boolean; activeRunId?: string | null;
  pendingRequestCount?: number; parentThreadId?: string | null; relationshipToParent?: 'fork' | 'subagent' | null;
  latestRunId?: string | null; itemCount: number; updatedAt: string; worktreePath?: string | null; blockedOnThreadWait?: boolean | null;
}
export interface Item { position: number; createdBy?: 'agent' | 'user' | 'system' | null; type: string; text: string | null; runId: string | null; messageId: string | null; status: string }
export interface Read { recentRuns?: { runId: string; status: string }[]; thread: Thread; items: Item[]; hasMore: boolean; nextPosition: number | null }
export async function sendThread(client: T3Client, threadId: string, message: string, clientRequestId: string, mode: 'auto' | 'queue' = 'auto') {
  const result = await client.call<{ runId: string }>('t3_thread_send', { threadId, message, mode, clientRequestId });
  if (!t3Id(result.runId)) throw new T3Error('T3 returned an invalid run id');
  return result.runId;
}
export async function listThreads(client: T3Client): Promise<Thread[]> {
  const threads: Thread[] = []; let cursor: number | undefined;
  for (let page = 0; page < 100; page++) {
    const result = await client.call<{ threads: Thread[]; nextCursor: number | null }>('t3_thread_list', { allProjects: true, includeSubagents: true, limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    if (!Array.isArray(result.threads)) throw new T3Error('T3 returned an invalid thread list');
    threads.push(...result.threads);
    if (result.nextCursor === null) return threads;
    if (!Number.isSafeInteger(result.nextCursor) || result.nextCursor! <= (cursor ?? -1)) break;
    cursor = result.nextCursor!;
  }
  throw new T3Error('T3 thread list exceeded its observation budget');
}
export const readThread = (client: T3Client, threadId: string, afterPosition = -1) => client.call<Read>('t3_thread_read', { threadId, view: 'messages', afterPosition, limit: 100, maxCharsPerItem: 4000 });
export async function readMessages(client: T3Client, threadId: string, position: number) {
  const items: Item[] = []; let thread: Thread | undefined; const recentRuns: NonNullable<Read['recentRuns']> = [];
  for (let page = 0; page < 100; page++) {
    const result = await readThread(client, threadId, position); thread = result.thread; recentRuns.push(...result.recentRuns ?? []);
    if (!Array.isArray(result.items)) throw new T3Error('T3 returned invalid messages');
    for (const item of result.items) {
      if (!Number.isSafeInteger(item.position) || item.position <= position) throw new T3Error('T3 message position did not advance');
      position = item.position; items.push(item);
    }
    if (!result.hasMore) return { items, position, thread, recentRuns };
    if (!result.items.length) break;
  }
  throw new T3Error('T3 messages exceeded their observation budget');
}
/** A finished run. T3 0.1.13 can report a completed run with `settled: false`, so status decides. */
export const terminalStatus = (status: unknown) => typeof status === 'string' && ['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'].includes(status);
