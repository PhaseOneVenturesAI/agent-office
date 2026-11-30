import { needsLabel } from '../../../shared/protocol/hq';
import type { Ctx } from '../../core/context';
import { store } from '../../state';
import { hintTitle, key, onE } from '../../core/hint';
import { HQLeadWorld, type LeadTarget } from './lead-world';
import { openLinkedTalk } from './talk-ui';

declare module '../../world/types' {
  interface InteractKinds {
    hqlead: true;
  }
}
/** HQ and project floors each show the same lead identity. */
export function wireHQLeads(ctx: Ctx) {
  const world = new HQLeadWorld(); ctx.scene.add(world.group);
  let hqKey = '';
  const current = (id: string) => store.leadTalk?.leads.find(l => l.id === id) ?? store.hq?.leads?.find(l => l.id === id);
  const allowed = () => store.hq?.floorId === store.floor || !!store.leadTalk?.mine;
  ctx.usables.add({ usable: () => world.group.visible ? world.targets : [], pickable: () => world.group });
  ctx.interactions.define('hqlead', {
    reach: 3.5,
    hint: it => ({ k: `hq-lead-${(it as LeadTarget).lead.id}-${allowed()}`, parts: [hintTitle([(it as LeadTarget).lead.title, needsLabel((it as LeadTarget).lead.needs), (it as LeadTarget).lead.needs?.items[0]].filter(Boolean).join(' · ')), ...(allowed() ? [key('E', 'Talk')] : [])] }),
    use: onE(it => {
      if (!allowed()) return;
      const lead = current((it as LeadTarget).lead.id);
      if (lead) openLinkedTalk(ctx, lead, () => current(lead.id));
    }),
  });
  ctx.ticks.add('world', f => {
    world.group.visible = ctx.inOffice() && !ctx.upTop() && !!store.hq && store.hq.floorId === store.floor;
    const next = world.group.visible ? JSON.stringify(store.hq) : '';
    if (next !== hqKey) { hqKey = next; if (next) world.set(store.hq!); else world.clear(); }
    if (world.group.visible) world.update(f.dt, f.t, ctx.camera);
  });
}
