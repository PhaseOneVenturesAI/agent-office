/**
 * The boop: walk up close to someone, face them and press J for a lighthearted punch. Your character
 * throws a quick jab (your hands too, in first person), the one catching it staggers with a star
 * burst and a yelp — their own client adds the screen-shake and a springy knockback of a step — and
 * everyone on the floor sees both. Rate limited like the emotes (EmoteBucket), on the page and again
 * on the server, so it can't be spammed.
 */
import { EmoteBucket } from '../../../shared/emotes';
import { PUNCH_BURST, PUNCH_EVERY, PUNCH_REACH, type PeerInfo } from '../../../shared/protocol';
import type { Ctx } from '../../core/context';
import { hintTitle, key } from '../../core/hint';
import { store } from '../../state';
import { $, modalOpen, toast } from '../../ui/dom';
import type { Person } from '../../world/character';
import { YELPS, endStagger, posePunch, poseStagger, startStagger, type Punching, type Staggered } from '../../world/character/person-punch';

export interface PunchDeps {
  /** Who's on the floor with you, by peer id (see features/peers). */
  personOf(id: string): Person | undefined;
  /** What you're pointing at (see input/pointer): the boop hint only shows when nothing else does. */
  target(): unknown;
}

/** How far the booped one is knocked back, in meters, and how long the swing's owner has to be facing them (a cos: ~60° either way). */
const KNOCKBACK = 0.55;
const FACING = 0.5;

/** A crouch feature may land later: a punch only connects while both are standing. Optional, so nothing here breaks without it. */
const crouching = (p: PeerInfo) => (p as { crouching?: boolean }).crouching === true;

export function installPunch(ctx: Ctx, deps: PunchDeps) {
  /** The same limit the server keeps, so a boop you see yourself throw is one everyone else sees too. */
  const limit = new EmoteBucket(PUNCH_EVERY, PUNCH_BURST);
  let warnedAt = 0;
  /** The jabs and staggers under way, by whose character they're on. */
  const swings = new Map<Person, Punching>();
  const staggers = new Map<Person, Staggered>();
  /** The knockback I'm riding out: which way, and how much of it is left (meters). */
  let shove: { x: number; z: number; left: number } | null = null;

  /** Who a boop would land on: the nearest peer on my floor within reach, in front of me, both standing. */
  function punchTarget(): { id: string; peer: PeerInfo } | null {
    const { pos } = ctx.player;
    const fwd = ctx.player.forward();
    let best: { id: string; peer: PeerInfo } | null = null;
    let bestD = Infinity;
    for (const [id, peer] of store.peers) {
      if (id === store.you || !store.onMyFloor(peer) || peer.lite || crouching(peer)) continue;
      const dx = peer.x - pos.x;
      const dz = peer.z - pos.z;
      const d = Math.hypot(dx, dz);
      if (d >= bestD || d > PUNCH_REACH || d < 1e-3 || Math.abs(peer.y - pos.y) > 1.2) continue;
      if ((dx * fwd.x + dz * fwd.y) / d < FACING) continue;
      best = { id, peer };
      bestD = d;
    }
    return best;
  }

  /** Throws the jab on `person` and lands the stagger on `on`, with the star burst and a yelp. */
  function land(person: Person | undefined, on: Person | undefined) {
    if (person) swings.set(person, { t: 0 });
    if (!on) return;
    const going = staggers.get(on);
    if (going) endStagger(on.rig, going);
    staggers.set(on, startStagger(on.rig));
    on.say(YELPS[Math.floor(Math.random() * YELPS.length)], 1.4);
  }

  /** Boops whoever you're facing. False (the key goes unhandled) when nobody's in reach. */
  function punch(): boolean {
    const target = punchTarget();
    if (!target) return false;
    const now = performance.now();
    if (!limit.take(now)) {
      if (now - warnedAt > 3000) {
        warnedAt = now;
        toast('Easy there, one boop at a time', 'warn');
      }
      return true;
    }
    land(ctx.me, deps.personOf(target.id));
    ctx.hands.reach();
    ctx.sound.bonk();
    ctx.net.send({ t: 'punch', to: target.id });
    return true;
  }

  ctx.keys.bind({ code: 'KeyJ', repeat: false, run: punch });

  ctx.messages.on('peer.punch', (msg) => {
    land(deps.personOf(msg.from), msg.to === store.you ? ctx.me : deps.personOf(msg.to));
    ctx.sound.bonk();
    if (msg.to !== store.you) return;
    // I'm the one who caught it: the shake, and a springy knockback of a step, away from them.
    ctx.shake(0.45);
    if (ctx.player.seat) return;
    const from = store.peers.get(msg.from);
    const fwd = ctx.player.forward();
    const dx = from ? ctx.player.pos.x - from.x : -fwd.x;
    const dz = from ? ctx.player.pos.z - from.z : -fwd.y;
    const d = Math.hypot(dx, dz) || 1;
    shove = { x: dx / d, z: dz / d, left: KNOCKBACK };
  });

  // The swings and staggers pose the characters over whatever their own update just did (it runs in
  // the 'me' and 'others' phases), and my knockback rides out a step's worth.
  ctx.ticks.add('world', ({ dt }) => {
    for (const [person, p] of swings) if (!posePunch(person.rig, p, dt)) swings.delete(person);
    for (const [person, s] of staggers) {
      if (poseStagger(person.rig, s, dt)) continue;
      endStagger(person.rig, s);
      staggers.delete(person);
    }
    if (shove) {
      const step = shove.left * Math.min(1, dt * 10);
      ctx.player.pos.x += shove.x * step;
      ctx.player.pos.z += shove.z * step;
      shove.left -= step;
      if (shove.left < 0.01) shove = null;
    }
  });

  // The hint: who's in booping range, when nothing else has the bar (this runs after the pointer's aim
  // tick, so what you're pointing at wins; renderHint puts the bar away itself once the key's stale).
  ctx.ticks.add('aim', () => {
    const target = modalOpen() || ctx.activities.busy() || deps.target() || ctx.carrying() || ctx.holdingBall() ? null : punchTarget();
    if (!target) return;
    ctx.hint.draw($('hint'), `punch|${target.id}`, () => [hintTitle(target.peer.name), key('J', 'Boop')]);
  });

  return { punch, punchTarget };
}
