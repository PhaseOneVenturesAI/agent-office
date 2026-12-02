import assert from 'node:assert/strict';
import { api, repositories, signIn, wire } from './colleague-fixtures.mjs';

export async function connect(url, sandbox, account, floor) {
  const cookie = await signIn(url, sandbox, account);
  const query = new URLSearchParams(floor ? { floor } : {});
  const socket = await wire(url, `/ws?${query}`, { cookie });
  try {
    const welcome = await socket.wait(f => f.t === 'welcome');
    assert.equal(welcome.me.account?.name, account.name);
    assert.equal(welcome.me.admin, account.role === 'admin');
    return { ...socket, cookie, welcome, account };
  } catch (error) {
    socket.close();
    throw error;
  }
}

function denial(socket, frame, reason) {
  return socket.request(frame, f => f.t === 'toast' && f.level === 'warn').then(f => {
    assert.match(f.text, reason, `${frame.t} refusal`);
    return f.text;
  });
}

export async function queueBoundary(socket, other) {
  const refusal = await denial(socket, { t: 'queue.remove', taskId: other.id }, /who queued this task/);
  assert.equal(refusal, `Only ${other.addedBy} (who queued this task) or an admin can remove it.`);
  await denial(socket, { t: 'queue.limit', maxWorkers: 1 }, /Only an admin/);
  assert.ok(socket.welcome.queue.tasks.some(t => t.id === other.id), 'other account’s queued task remains visible');
  return { otherAccountCancel: 'refused', queueLimit: 'refused' };
}


export async function floorBoundary(socket) {
  const { welcome } = socket;
  assert.deepEqual(welcome.floors.map(f => f.id).sort(), repositories.map(r => r.id).sort());
  for (const floor of ['hq', 'hq-2', 'studio-abc012abc012abc012abc012']) {
    await denial(socket, { t: 'floor.go', floor }, /No such floor/);
  }
  return { floors: welcome.floors.map(f => f.id), retiredFloors: 'unavailable' };
}

export async function retiredIntegration(url, socket) {
  const before = socket.received.length;
  for (const t of ['cubbies.get', 'hq.leads.get', 'hq.talk', 'studio.new', 'pitch.start', 'drafts.feedback']) {
    socket.send({ t });
  }
  await socket.barrier();
  assert.deepEqual(socket.received.slice(before).filter(f => /^(cubb|hq\.|drafts|studio|project\.result|pitch|toast|floor\.enter)/.test(f.t)), []);
  const routes = await Promise.all([
    api(url, '/api/mac-link', { cookie: socket.cookie }),
    api(url, '/api/mac-link/pair', { cookie: socket.cookie, body: {} }),
    api(url, '/api/mac-link/poll', { cookie: socket.cookie, body: {} }),
  ]);
  assert.deepEqual(routes.map(r => r.status), [404, 404, 404]);
  assert.ok(socket.received.every(f => f.t !== 'mac.limits'));
  return { retiredFrames: 6, retiredRoutes: routes.map(r => r.status) };
}
