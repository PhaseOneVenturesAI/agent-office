import test from 'node:test';
import assert from 'node:assert/strict';
import { EmoteBucket } from '../src/shared/emotes.js';
import { PUNCH_BURST, PUNCH_EVERY, PUNCH_REACH } from '../src/shared/protocol.js';
import { presenceHandlers } from '../src/server/ws/handlers/presence.js';
import type { PeerInfo } from '../src/shared/protocol.js';

/** Two peers on a floor, close enough to boop, and the messages their office got, for driving the presence handlers directly. */
function fixture(over: { from?: Partial<PeerInfo>; to?: Partial<PeerInfo> } = {}) {
  const sent: { from: string; msg: unknown }[] = [];
  const client = (id: string, peer: Partial<PeerInfo>) => ({
    id,
    peer: { id, name: id, x: 0, y: 0, z: 0, rotY: 0, moving: false, floor: 'f1', ...peer } as PeerInfo,
    punches: new EmoteBucket(PUNCH_EVERY * 0.8, PUNCH_BURST),
  });
  const a = client('peer-a', over.from ?? {});
  const b = client('peer-b', { z: 1, ...over.to });
  const ctx = {
    clients: new Map([
      [a.id, a],
      [b.id, b],
    ]),
    toNeighbors: (c: typeof a, msg: unknown) => sent.push({ from: c.id, msg }),
  };
  const invoke = (msg: unknown, c: typeof a = a) => (presenceHandlers.punch as any)(ctx, c, msg);
  return { a, b, sent, invoke };
}

test('a boop at a peer within reach is relayed to the floor, naming both', () => {
  const { sent, invoke } = fixture();
  invoke({ t: 'punch', to: 'peer-b' });
  assert.deepEqual(sent, [{ from: 'peer-a', msg: { t: 'peer.punch', from: 'peer-a', to: 'peer-b' } }]);
});

test('a boop at nobody, or at yourself, is dropped', () => {
  const { sent, invoke } = fixture();
  invoke({ t: 'punch', to: 'peer-zz' });
  invoke({ t: 'punch', to: 'peer-a' });
  assert.equal(sent.length, 0);
});

test('a boop only lands on someone on the same floor', () => {
  const { sent, invoke } = fixture({ to: { floor: 'f2' } });
  invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(sent.length, 0);
});

test('a boop out of reach is dropped: the wire allows twice the page’s reach, no more', () => {
  const near = fixture({ to: { z: PUNCH_REACH * 2 } });
  near.invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(near.sent.length, 1, 'right at the limit, a step of lag still lands');
  const far = fixture({ to: { z: PUNCH_REACH * 2 + 0.1 } });
  far.invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(far.sent.length, 0);
  const above = fixture({ to: { y: 3 } });
  above.invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(above.sent.length, 0, 'not someone a floor above');
});

test('a boop at someone on the 2D view is dropped: they’re not standing anywhere', () => {
  const { sent, invoke } = fixture({ to: { lite: true } });
  invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(sent.length, 0);
});

test('the server rate-limits boops after the burst', () => {
  const { sent, invoke } = fixture();
  for (let i = 0; i < PUNCH_BURST; i++) invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(sent.length, PUNCH_BURST);
  invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(sent.length, PUNCH_BURST, 'one too many, too soon');
});

test('boops refill one every PUNCH_EVERY (a little more lenient on the server), and mashing gets nothing extra', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { sent, invoke } = fixture();
  for (let i = 0; i < PUNCH_BURST; i++) invoke({ t: 'punch', to: 'peer-b' });
  t.mock.timers.tick(PUNCH_EVERY * 0.8 - 50);
  invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(sent.length, PUNCH_BURST, 'still too soon');
  t.mock.timers.tick(100);
  invoke({ t: 'punch', to: 'peer-b' });
  assert.equal(sent.length, PUNCH_BURST + 1, 'one more after the wait');
});
