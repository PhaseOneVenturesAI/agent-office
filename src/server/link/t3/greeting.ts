import { setTimeout as delay } from 'node:timers/promises';
import { t3Client, type T3Client } from './client.js';
import { readMessages, terminalStatus } from './threads.js';
/** Observe the prompt's reply, even if another conversation turn follows it. */
export async function t3Greeting(home: string, threadId: string, signal: AbortSignal, client: T3Client = t3Client(home), runId?: string) {
  const until = Date.now() + 120_000;
  try {
    while (!signal.aborted && Date.now() < until) {
      const read = await readMessages(client, threadId, -1);
      const target = runId ?? read.thread.latestRunId;
      const settled = read.recentRuns.some(r => r.runId === target && terminalStatus(r.status)) ||
        read.thread.latestRunId === target && (read.thread.settled || terminalStatus(read.thread.status) && !read.thread.activeRunId);
      if (settled) return read.items.filter(i => i.type === 'assistant_message' && i.createdBy === 'agent' && i.runId === target)
        .map(i => i.text?.trim()).filter(Boolean).join('\n\n').slice(0, 4000) || undefined;
      await delay(3000, undefined, { signal });
    }
  } catch { /* The registered lead remains available; greeting is best effort. */ }
  return undefined;
}
