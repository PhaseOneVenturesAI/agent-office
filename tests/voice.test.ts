import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Net } from '../src/client/net';
import { Voice } from '../src/client/voice';

type Connection = NonNullable<ReturnType<Voice['conns']['get']>>;
const incoming = { description: { type: 'offer' as const, sdp: 'fixture offer' } };

function collidingOffer(polite: boolean, established: boolean) {
  const actions: string[] = [];
  const answer = { type: 'answer', sdp: 'fixture answer' };
  const pc = {
    signalingState: 'have-local-offer',
    currentLocalDescription: established ? answer : null,
    localDescription: { toJSON: () => answer },
    async setRemoteDescription() { actions.push('accept offer'); },
    async setLocalDescription() { actions.push('make answer'); },
    restartIce() { actions.push('restart ICE'); },
  };
  const voice = new Voice({ send: () => actions.push('send answer') } as unknown as Net);
  voice.conns.set('other', { pc, polite, makingOffer: false, settingRemoteAnswer: false, ignoreOffer: false } as unknown as Connection);
  return { voice, actions };
}

test('a polite peer restarts ICE after answering a collision on a new connection', async t => {
  t.mock.method(globalThis, 'setInterval', () => undefined);
  const { voice, actions } = collidingOffer(true, false);
  await voice.handleSignal('other', incoming);
  assert.deepEqual(actions, ['accept offer', 'make answer', 'send answer', 'restart ICE']);
});

test('established and impolite peers keep their ICE negotiation on a collision', async t => {
  t.mock.method(globalThis, 'setInterval', () => undefined);
  const established = collidingOffer(true, true);
  await established.voice.handleSignal('other', incoming);
  assert.deepEqual(established.actions, ['accept offer', 'make answer', 'send answer']);

  const impolite = collidingOffer(false, false);
  await impolite.voice.handleSignal('other', incoming);
  assert.deepEqual(impolite.actions, []);
});
