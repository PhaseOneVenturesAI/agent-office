import { createHash } from 'node:crypto';
import { MAIN_LEAD_PROMPT, STUDIO_PROMPT } from '../studio-prompt.js';
import { sendThread } from './threads.js';
import { t3Client, type T3Client } from './client.js';

export function sendProjectPrompt(home: string, threadId: string, phase: 'studio' | 'main', client: T3Client = t3Client(home)) {
  // A thread gets one prompt per role, even when a request is replayed after reconnecting.
  const id = createHash('sha256').update(JSON.stringify(['agent-office', threadId, phase])).digest('hex').slice(0, 32);
  return sendThread(client, threadId, phase === 'studio' ? STUDIO_PROMPT : MAIN_LEAD_PROMPT, id, 'queue');
}
