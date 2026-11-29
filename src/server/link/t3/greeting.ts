import { setTimeout as delay } from 'node:timers/promises';
import { t3Client, type T3Client } from './client.js';
import { readMessages, terminalStatus } from './threads.js';
/** B9 owns the kickoff. Observe its first answer, without sending a second prompt. */
export async function t3Greeting(home: string, threadId: string, signal: AbortSignal, client: T3Client = t3Client(home)) {
  const until = Date.now() + 120_000;
  try {
    while (!signal.aborted && Date.now() < until) {
      const read = await readMessages(client, threadId, -1);
      if (read.thread.settled || terminalStatus(read.thread.status) && !read.thread.activeRunId) return read.items.filter(i => i.type === 'assistant_message' && i.createdBy === 'agent' && i.runId === read.thread.latestRunId)
        .map(i => i.text?.trim()).filter(Boolean).join('\n\n').slice(0, 4000) || undefined;
      await delay(3000, undefined, { signal });
    }
  } catch { /* The registered lead remains available; greeting is best effort. */ }
  return undefined;
}
