import * as THREE from 'three';
import { popCurve } from './curves';
import type { PersonRig } from './rig';
import { disposeSprite, textSprite } from '../toon';

// The boop (see features/punch): a quick jab for the one throwing it, a springy stagger and a star
// burst for the one catching it. Like the emotes (person-emote.ts), these pose the rig over whatever
// the arms were doing, a frame after the Person's own update has had its say (the feature's tick runs
// in the frame's 'world' phase), so they live beside the Person rather than in it.

/** A jab: back, out like a shot, and home again, in seconds. */
export const PUNCH_SECONDS = 0.45;
/** How long the stagger rocks them before they're upright again. */
export const STAGGER_SECONDS = 0.8;

/** A punch being thrown, `t` seconds into it. */
export interface Punching {
  t: number;
}

/** A stagger under way: `t` seconds in, and the star burst over their head. */
export interface Staggered {
  t: number;
  pop: THREE.Sprite;
  size: THREE.Vector2;
}

/** 0 → 1 → 0, eased both ways. */
const swell = (x: number) => {
  const k = THREE.MathUtils.clamp(x, 0, 1);
  return k * k * (3 - 2 * k);
};

/**
 * Poses the jab over whatever the arms were doing. False once it's over, with nothing posed, for the
 * feature to put it away. The body twist is the feature's to reset (the Person zeroes it each frame).
 */
export function posePunch(rig: PersonRig, p: Punching, dt: number): boolean {
  p.t += dt;
  if (p.t >= PUNCH_SECONDS) {
    rig.body.position.z = 0;
    return false;
  }
  const u = p.t;
  // Cocked back over the first beat, out like a shot over the next, then easing home.
  const back = swell(u / 0.1) * (1 - swell((u - 0.1) / 0.08));
  const out = swell((u - 0.1) / 0.08) * (1 - swell((u - 0.22) / 0.23));
  // Forward is +z, so the character's right arm is the one on -x (armL), as in reach.
  rig.armL.rotation.x = THREE.MathUtils.lerp(rig.armL.rotation.x, 0.7, back);
  rig.armL.rotation.x = THREE.MathUtils.lerp(rig.armL.rotation.x, -1.75, out);
  rig.armL.rotation.z = THREE.MathUtils.lerp(rig.armL.rotation.z, -0.08, out);
  // The other fist comes up to guard, and the body twists into the jab.
  rig.armR.rotation.x = THREE.MathUtils.lerp(rig.armR.rotation.x, -0.9, Math.max(back, out));
  rig.armR.rotation.z = THREE.MathUtils.lerp(rig.armR.rotation.z, -0.35, Math.max(back, out));
  rig.body.rotation.y -= 0.3 * out;
  // A little lunge off the back foot (the Person's update leaves body z alone, so it's set, not added).
  rig.body.position.z = 0.08 * out;
  return true;
}

/** Rocks them back off their heels, springs back upright, and pops a star burst over their head. */
export function startStagger(rig: PersonRig): Staggered {
  const pop = textSprite('💥', { size: 72 });
  const size = new THREE.Vector2(pop.scale.x, pop.scale.y);
  pop.scale.set(0.001, 0.001, 1);
  rig.root.add(pop);
  return { t: 0, pop, size };
}

/** Poses the stagger; false once it's over (the star burst goes with endStagger). */
export function poseStagger(rig: PersonRig, s: Staggered, dt: number): boolean {
  s.t += dt;
  if (s.t >= STAGGER_SECONDS) return false;
  const u = s.t;
  // Knocked back, then a springy wobble back upright (1 at the hit, ringing down to 0).
  const k = Math.exp(-u * 4.5) * Math.cos(u * 11);
  rig.body.rotation.x -= 0.38 * k;
  rig.head.rotation.x -= 0.3 * k;
  // Arms flung up and out, easing back as the wobble rings down, and a hop as they're knocked back a step.
  const flail = Math.min(1, Math.abs(k) * 1.5);
  rig.armL.rotation.z = THREE.MathUtils.lerp(rig.armL.rotation.z, -1.25, flail);
  rig.armR.rotation.z = THREE.MathUtils.lerp(rig.armR.rotation.z, 1.25, flail);
  rig.body.position.y += Math.abs(k) * 0.06;
  // The star burst pops in over their head, wobbles, and fades with the wobble.
  const pop = popCurve(u / 0.2);
  s.pop.scale.set(s.size.x * pop, s.size.y * pop, 1);
  s.pop.position.y = 2.35 + Math.min(u, 0.5) * 0.3;
  s.pop.material.rotation = Math.sin(u * 9) * 0.18;
  s.pop.material.opacity = THREE.MathUtils.clamp((STAGGER_SECONDS - u) / 0.3, 0, 1);
  return true;
}

/** Takes the star burst away once the stagger's over. */
export function endStagger(rig: PersonRig, s: Staggered) {
  rig.root.remove(s.pop);
  disposeSprite(s.pop);
}

/** What the booped one calls out, picked at random. */
export const YELPS = ['ow!', 'hey!', 'oof!', 'rude!', 'boop?!'];
