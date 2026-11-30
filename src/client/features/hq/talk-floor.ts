import { LiveWorkWorld } from './live-work';
import * as THREE from 'three';
import type { Ctx } from '../../core/context';
import type { LeadTarget } from './lead-world';
import { statusText } from './lead-world';
import { LeadSignals, raiseLeadHand } from './lead-signals';
import { store } from '../../state';
import { PersonalPerson } from '../../world/personal-agents/person';
import { personalRole } from '../../../shared/personal-agents/appearance';
import { disposeTree } from '../../world/office/display-props';
/** Linked leads have the same identity on HQ and their project; no away cards. */
export function talkFloor(ctx: Ctx) {
  const group = new THREE.Group(); group.name = 'linked-project-leads'; ctx.scene.add(group);
  const work = new LiveWorkWorld();
  const signals = new LeadSignals();
  let key = '', people: PersonalPerson[] = [], targets: LeadTarget[] = [];
  ctx.usables.add({ usable: () => group.visible ? targets : [], pickable: () => group });
  ctx.ticks.add('world', frame => {
    const view = store.leadTalk;
    const active = ctx.inOffice() && !ctx.upTop() && !store.drafts.here?.studio && !store.floors.find(f => f.id === store.floor)?.hq;
    const leads = active ? view?.leads.filter(l => l.floorId === store.floor && l.id !== 'cofounder') ?? [] : [];
    const canTalk = !!view?.mine;
    const next = JSON.stringify([leads, view?.ownerColor, canTalk]);
    group.visible = active;
    if (next !== key) {
      key = next; work.clear(); signals.clear(); people.forEach(p => p.dispose()); people = []; targets = []; disposeTree(group); group.clear();
      leads.forEach((lead, i) => {
        const model = new PersonalPerson(lead.title, view!.ownerColor, { skin: 0, hair: 0, style: 0 });
        model.setUniform(view!.ownerName, lead.projectTitle ?? lead.project, personalRole({ department: lead.role }, lead.role === 'CEO'), view!.ownerColor, lead.title);
        model.setDoing(statusText(lead));
        signals.set(model, lead, view!.ownerColor);
        const at = { x: -5 + i % 4 * 1.6, z: 9 + Math.floor(i / 4) * 1.5 };
        model.root.position.set(at.x, 0, at.z); model.root.name = `project-body-${lead.id}`;
        work.add(lead, view!.ownerColor, group, at, 'project');
        const target: LeadTarget = { kind: 'hqlead', lead, x: at.x, z: at.z, radius: 1.2 };
        if (canTalk) { model.root.userData.interact = target; targets.push(target); }
        people.push(model); group.add(model.root);
      });
      if (leads.some(l => l.helpers !== undefined || l.doing)) work.board(leads, group, { x: -7.5, z: 9 });
    }
    for (const p of people) { p.update(frame.dt, frame.t); raiseLeadHand(p); }
    work.update(frame.dt, frame.t); work.declutter(people.map(p => p.root), ctx.camera);
  });
}
