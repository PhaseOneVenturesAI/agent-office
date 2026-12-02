import { isOfficeAdmin, sanitizeSharedWith } from '../../worker-ownership.js';
import type { Ctx } from '../../office/context.js';
import type { Client } from '../../office/client.js';
// The floor's task queue: adding, moving and retrying tasks, and how many workers it keeps busy.
import { isAgentEffort, isAgentProvider, type QueueClientMsg } from '../../../shared/protocol.js';
import { OPEN_CODE_MODEL_MAX } from '../../../shared/providers.js';
import { canManageQueueTask } from '../../../shared/queue-ownership.js';
import { num, str } from '../../office/input.js';
import { here } from './common.js';
import type { HandlerMap, ViewPieces } from './types.js';

export const queueView: ViewPieces['queue'] = (_ctx, floor) => floor?.queue.state() ?? { tasks: [], maxWorkers: 0 };

function ownTask(ctx: Ctx, c: Client, id: string, action: 'remove' | 'move' | 'requeue') {
  const floor = here(ctx, c);
  const task = floor?.queue.state().tasks.find((t) => t.id === id);
  if (!floor || !task) { if (action !== 'move') ctx.warn(c, 'No such task'); return; }
  if (!canManageQueueTask(task, c.accountId, isOfficeAdmin(ctx, c.accountId))) {
    const owner = ctx.accounts.get(task.owner);
    ctx.warn(c, owner
      ? `Only ${owner.name} (who queued this task) or an admin can ${action} it.`
      : `Only an admin can ${action} this task.`);
    return;
  }
  return floor;
}

/** The shared queue.add path, including personal sign-in checks and attribution. */
export function addQueueTask(ctx: Ctx, c: Client, msg: Extract<QueueClientMsg, { t: 'queue.add' }>,
  onAdded?: () => void, beforeAdd?: () => boolean) {
  const who = c.peer.name;
  const floor = here(ctx, c);
  if (!floor) return;
  if (msg.provider !== undefined && (!isAgentProvider(msg.provider) || !floor.project.agentProviders.includes(msg.provider))) {
    ctx.warn(c, 'Unknown agent provider');
    return;
  }
  const issue = Number.isInteger(msg.issue) && (msg.issue as number) > 0 ? (msg.issue as number) : undefined;
  const model = msg.model === undefined ? undefined : str(msg.model, OPEN_CODE_MODEL_MAX + 1);
  const effort = isAgentEffort(msg.effort) ? msg.effort : undefined;
  // Its worker runs on the sign-ins of whoever queued it, whenever it gets a desk.
  ctx.withSignIn(c, ctx.signInFor(msg.provider ?? floor.workers.officeDefault.provider), () => {
    if (c.out || c.ws.readyState !== 1 || ctx.floorOf(c) !== floor || (beforeAdd && !beforeAdd())) return;
    const err = floor.queue.add(str(msg.prompt, 20000), who, str(msg.title, 200), issue, msg.provider, model, effort, c.accountId, sanitizeSharedWith(ctx, c.accountId, msg.sharedWith));
    if (err) ctx.warn(c, err);
    else {
      ctx.toastFloor(floor, `📋 ${who} queued ${issue !== undefined ? `issue #${issue}` : 'a task'}`);
      onAdded?.();
    }
  });
}

export const queueHandlers = {
  'queue.add': addQueueTask,
  'queue.remove'(ctx, c, msg) {
    const id = str(msg.taskId, 32);
    const floor = ownTask(ctx, c, id, 'remove');
    if (floor) ctx.warn(c, floor.queue.remove(id));
  },
  'queue.move'(ctx, c, msg) {
    const id = str(msg.taskId, 32);
    ownTask(ctx, c, id, 'move')?.queue.move(id, num(msg.delta) < 0 ? -1 : 1);
  },
  'queue.retry'(ctx, c, msg) {
    const id = str(msg.taskId, 32);
    const floor = ownTask(ctx, c, id, 'requeue');
    if (floor) ctx.warn(c, floor.queue.retry(id));
  },
  'queue.clear'(ctx, c) {
    const floor = here(ctx, c);
    const admin = isOfficeAdmin(ctx, c.accountId);
    if (floor?.queue.state().tasks.some((t) => !canManageQueueTask(t, c.accountId, admin))) return ctx.warn(c, 'Clear only your own tasks individually; this queue also contains other accounts’ work.');
    floor?.queue.clear();
  },
  'queue.limit'(ctx, c, msg) {
    if (!ctx.meOf(c.accountId).admin) return ctx.warn(c, 'Only an admin can change the shared queue limit');
    ctx.floorOf(c)?.queue.setLimit(num(msg.maxWorkers));
  },
} satisfies HandlerMap<QueueClientMsg>;
