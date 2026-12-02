import type { QueueTask } from './protocol/queue.js';

/** Sharing the task's worker does not grant the ability to change its queue entry. */
export function canManageQueueTask(task: Pick<QueueTask, 'owner'>, accountId: string | undefined, admin: boolean): boolean {
  return admin || (accountId !== undefined && accountId === task.owner);
}
