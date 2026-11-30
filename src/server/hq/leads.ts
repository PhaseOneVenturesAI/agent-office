import { withLiveWork } from './live-work.js';
import { hqProjects, hqSources } from './sources.js';
import { liveWorkers, sameProject, workerSeat } from './live.js';
import { HQ_FURNISHED_PROJECTS, visibleNeeds } from '../../shared/protocol/hq.js';
import { messageLeads } from './messages.js';
import type { HQLead, HQProject } from '../../shared/protocol/hq.js';
import type { CubbyInfo, CubbiesState } from '../../shared/protocol/cubbies.js';
import type { Pitch } from '../../shared/protocol/pitch.js';
import type { Ctx } from '../office/context.js';
import type { Client } from '../office/client.js';
import { watcherInterior } from '../cubbies/sharing.js';

export type LeadSource = { floorId: string; projects: HQProject[]; pitch?: Pitch } & (
  { mac: true; agents: import('./wire.js').MacAgent[]; computerName: string; observedAt: number }
  | { mac?: false; agents?: import('../../shared/protocol/cubbies.js').CubbyAgent[]; cubby: CubbyInfo });
const sourceComputer = (source?: LeadSource) => source?.mac ? source.computerName : source?.cubby.interior?.computerName;

/** The project part of linked lead ids: the repo when known, else the project name. */
export const leadIdentity = (p: { repo?: string; name: string }) => p.repo?.toLowerCase() ?? p.name;
export function projectFloor(project: HQProject, sourceFloor: string | undefined, floors: { id: string; repo?: string; name?: string }[]) {
  if (project.own && sourceFloor && floors.some(f => f.id === sourceFloor)) return sourceFloor;
  return floors.find(f => (project.repo && f.repo?.toLowerCase() === project.repo.toLowerCase()) || f.name?.toLowerCase() === project.name.toLowerCase())?.id;
}
export function projectLeads(projects: HQProject[], sources: LeadSource[], floors: { id: string; repo?: string; name?: string }[], mine: boolean): HQLead[] {
  const connected = new Set<string>();
  return projects.filter(p => mine || p.localState !== 'draft').flatMap((p, projectIndex) => {
    const floorId = projectFloor(p, sources[0]?.floorId, floors);
    // A repo link alone never claims an unrelated cubby's conversation.
    const source = sources.find(s => s.mac && s.projects.some(q => sameProject(p, q))) ?? sources.find(s => !s.mac && !connected.has(s.cubby.id) && s.floorId === floorId && s.projects.some(q => q.own && sameProject(p, q)));
    const info = source?.mac ? undefined : source?.cubby;
    const needs = visibleNeeds(p.needs, mine);
    if (info && p.hasMainLead) connected.add(info.id);
    const cubby = info && (mine ? info : { id: info.id, slot: info.slot, ownerName: info.ownerName, ownerColor: info.ownerColor,
      lamp: info.lamp, working: info.working, mine: false, watching: true as const,
      ...(info.interior ? { interior: { ...watcherInterior(info.interior), needsYou: [] } } : {}) });
    const identity = leadIdentity(p);
    const workers = liveWorkers(source);
    const base = { ...(source?.mac ? { mac: true, working: workers.filter(a => workerSeat(p, a) < 0).length } : {}), project: p.name, ...(p.title ? { projectTitle: p.title } : {}), projectIndex, ...(floorId ? { floorId } : {}), computer: sourceComputer(source) ?? sourceComputer(sources[0]) ?? 'your computer' };
    return [
      ...(p.hasMainLead ? [{ ...base, id: info ? `cubby:${info.id}` : `project:${identity}:ceo`, role: 'CEO', title: 'Main lead', ...(source?.mac ? { leadStatus: p.leadStatus ?? { status: 'off' as const, updatedAt: source.observedAt } } : {}),
        where: 'hq' as const, needsYou: !!info?.interior?.needsYou.length || (needs?.open ?? 0) > 0, ...(needs ? { needs } : {}), ...(cubby ? { cubby } : {}) }] : []),
      ...p.departmentLeads.map((d, departmentIndex) => {
        const needs = visibleNeeds(d.needs, mine);
        return { ...base, id: `project:${identity}:department:${d.department}:${d.title}`, departmentIndex,
          role: d.department, title: d.title, ...(source?.mac ? { leadStatus: d.leadStatus ?? { status: 'off' as const, updatedAt: source.observedAt }, working: workers.filter(a => workerSeat(p, a) === departmentIndex).length } : {}),
          where: 'hq' as const, needsYou: (needs?.open ?? 0) > 0, ...(needs ? { needs } : {}) };
      }),
    ];
  });
}
export function hqAccess(ctx: Ctx, c: Client) {
  if (!ctx.hq?.enabled || c.out || !c.accountId) return;
  const floor = [...ctx.floors.values()].find(f => ctx.hq.is(f.id));
  if (!floor || !ctx.hq.visible(floor.id, c.accountId)) return;
  const owner = ctx.hq.mac?.owner() ?? [...ctx.cubbies.records.rows.values()].find(r => ctx.hq.owns(r.owner))?.owner;
  if (owner) return { owner, floorId: floor.id, mine: ctx.hq.owns(c.accountId) };
}
export function leadsFor(ctx: Ctx, owner: string, mine: boolean) {
  const remembered = !ctx.hq.mac?.sources(owner) ? ctx.hq.mac?.rememberedSources(owner) : undefined;
  const sources = remembered ?? hqSources(ctx, owner);
  const leads = projectLeads(remembered?.flatMap(s => s.projects) ?? hqProjects(ctx, owner), sources, [...ctx.floors.values()].map(f => ({ id: f.id, repo: f.def.repo, name: f.def.name })), mine);
  if (ctx.hq.mac?.owner()) {
    const needs = visibleNeeds(ctx.hq.mac.cofounderNeeds(owner), mine);
    leads.unshift({ id: 'cofounder', mac: true, project: 'HQ', projectIndex: -1, role: 'Chief of staff', title: 'Cofounder', computer: 'your Mac', where: 'hq',
      needsYou: (needs?.open ?? 0) > 0, ...(needs ? { needs } : {}), leadStatus: ctx.hq.mac.cofounder(owner) ?? { status: 'unknown', updatedAt: 0 } });
  }
  return withLiveWork(leads, sources, l => ctx.hq.mac?.activity(owner, l)).filter(l => l.mac || l.projectIndex < HQ_FURNISHED_PROJECTS).map(l => ({ ...l, ...(mine && l.mac ? { conversation: ctx.hq.mac?.talk.view(owner, l.id, owner) } : {}) }));
}
/** Add only location metadata on a project floor; never grant cubby-interior admission. */
export function withHQLeads(ctx: Ctx, c: Client, state: CubbiesState): CubbiesState {
  const access = hqAccess(ctx, c);
  if (!access || !state.enabled || (!access.mine && !ctx.hq.is(state.floorId))) return state;
  const leads = messageLeads(ctx, c, access.owner, leadsFor(ctx, access.owner, access.mine), false);
  return { ...state, cubbies: state.cubbies.map(info => {
    const lead = leads.find(l => l.cubby?.id === info.id && l.floorId === state.floorId);
    if (!lead) return info;
    // The read-only thread in location metadata does not open the room or grant sharing admission.
    return { ...info, hqLead: { hqFloorId: access.floorId, lead, departments: leads.filter(l => l.projectIndex === lead.projectIndex && l.departmentIndex !== undefined) } };
  }) };
}
