import * as THREE from 'three';
import type { HQLead } from '../../../shared/protocol/hq';
import type { PersonalPerson } from '../../world/personal-agents/person';
import { HandShade } from './hand';

function workingGlow(color: string) {
  const material = new THREE.ShaderMaterial({
    uniforms: { tint: { value: new THREE.Color(color).lerp(new THREE.Color('#fff3dc'), .75) } },
    vertexShader: `varying vec2 point;
      void main() { point = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 tint;
      varying vec2 point;
      void main() {
        float r = length(point);
        float halo = (1.0 - smoothstep(0.0, 0.36, abs(r - 0.56))) * 0.30;
        gl_FragColor = vec4(tint, halo);
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.9), material);
  glow.position.z = .005;
  glow.name = 'hq-working-glow';
  glow.raycast = () => {};
  return glow;
}

/** Attach to the grounded owner ring so the same signal follows the character between desks. */
export class LeadSignals {
  private shade = new HandShade();
  private glows = new Map<PersonalPerson, ReturnType<typeof workingGlow>>();

  set(person: PersonalPerson, lead?: HQLead, color = '#5b3cc4') {
    const busy = lead?.leadStatus?.status === 'busy' && lead.leadStatus.active !== false;
    const glow = this.glows.get(person);
    if (busy && !glow) {
      const next = workingGlow(color);
      person.ring.mesh.add(next); this.glows.set(person, next);
    } else if (!busy && glow) {
      glow.removeFromParent(); glow.geometry.dispose(); glow.material.dispose(); this.glows.delete(person);
    }
    person.root.userData.handRaised = !!lead?.needsYou;
    this.shade.set(person, !!lead?.needsYou && !!lead.needs?.stale);
  }

  clear() {
    for (const person of this.glows.keys()) this.set(person);
    this.shade.clear();
  }
}

/** Apply after the rig's base animation so it holds the same pose on either floor. */
export function raiseLeadHand(person: PersonalPerson) {
  if (!person.root.userData.handRaised) return;
  person.rig.armL.rotation.z = -2.5;
  person.rig.armL.rotation.x = -.25;
}
