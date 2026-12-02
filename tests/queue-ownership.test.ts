import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Client } from '../src/server/office/client.js';
import type { Ctx } from '../src/server/office/context.js';
import { queueHandlers } from '../src/server/ws/handlers/queue.js';
import { canManageQueueTask } from '../src/shared/queue-ownership.js';

test('queue cards allow only the task owner or an admin to change a task', () => {
  const task = { owner: 'ana', sharedWith: ['ben'] };
  assert.equal(canManageQueueTask(task, 'ana', false), true);
  assert.equal(canManageQueueTask(task, 'ben', false), false);
  assert.equal(canManageQueueTask(task, 'ben', true), true);
  assert.equal(canManageQueueTask(task, undefined, false), false);
  assert.equal(canManageQueueTask({}, 'ana', false), false);
  assert.equal(canManageQueueTask({}, undefined, false), false);
  assert.equal(canManageQueueTask({}, 'ben', true), true);
  assert.equal(canManageQueueTask({}, undefined, true), true);
});

test('queue writes tell another member who may make each change and still allow owners and admins', () => {
  const task = { id: 'task-1', owner: 'ana' as string | undefined, addedBy: 'Display label', sharedWith: ['ben'] };
  const accounts = new Map([
    ['ana', { name: 'Ana', role: 'member' }],
    ['ben', { name: 'Ben', role: 'member' }],
    ['admin', { name: 'Admin', role: 'admin' }],
  ]);
  const warnings: string[] = [];
  const changes: [string, string, number?][] = [];
  const queue = {
    state: () => ({ tasks: [task] }),
    remove(id: string) { changes.push(['remove', id]); },
    move(id: string, delta: number) { changes.push(['move', id, delta]); },
    retry(id: string) { changes.push(['requeue', id]); },
  };
  const ctx = {
    accounts,
    floorOf: () => ({ queue }),
    warn: (_c: Client, message?: string) => { if (message) warnings.push(message); },
  } as unknown as Ctx;
  const client = (accountId?: string) => ({ accountId }) as Client;
  const taskId = task.id;
  const changeTask = (c: Client) => {
    queueHandlers['queue.remove'](ctx, c, { t: 'queue.remove', taskId });
    queueHandlers['queue.move'](ctx, c, { t: 'queue.move', taskId, delta: -1 });
    queueHandlers['queue.retry'](ctx, c, { t: 'queue.retry', taskId });
  };
  const expectedChanges = [['remove', taskId], ['move', taskId, -1], ['requeue', taskId]];

  changeTask(client('ben'));
  assert.deepEqual(warnings.splice(0), ['remove', 'move', 'requeue'].map(action =>
    `Only Ana (who queued this task) or an admin can ${action} it.`));
  assert.deepEqual(changes, []);

  for (const c of [client('ana'), client('admin'), client()]) {
    changeTask(c);
    assert.deepEqual(changes.splice(0), expectedChanges);
    assert.deepEqual(warnings, []);
  }

  task.owner = undefined;
  changeTask(client('ben'));
  assert.deepEqual(warnings.splice(0), ['remove', 'move', 'requeue'].map(action =>
    `Only an admin can ${action} this task.`));
  assert.deepEqual(changes, []);
  changeTask(client('admin'));
  assert.deepEqual(changes, expectedChanges);
  assert.deepEqual(warnings, []);
});
