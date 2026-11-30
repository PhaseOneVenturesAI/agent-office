import { withLiveWork } from './live-work.js';
import { liveWorkers, sameProject, workerSeat } from './live.js';
import { visibleNeeds } from '../../shared/protocol/hq.js';
import type { HQLead, HQProject } from '../../shared/protocol/hq.js';
import type { MacAgent } from './wire.js';
import type { Ctx } from '../office/context.js';
import type { Client } from '../office/client.js';

export interface LeadSource {
  projects: HQProject[];
  agents: MacAgent[];
  computerName: string;
  observedAt: number;
}

/** The project part of linked lead ids: the repo when known, else the project name. */
export const leadIdentity = (p: { repo?: string; name: string }) => p.repo?.toLowerCase() ?? p.name;
export function projectFloor(project: HQProject, floors: { id: string; repo?: string; name?: string }[]) {
  return floors.find(f => (project.repo && f.repo?.toLowerCase() === project.repo.toLowerCase()) || f.name?.toLowerCase() === project.name.toLowerCase())?.id;
}
export function projectLeads(projects: HQProject[], sources: LeadSource[], floors: { id: string; repo?: string; name?: string }[], mine: boolean): HQLead[] {
  return projects.filter(p => mine || p.localState !== 'draft').flatMap((p, projectIndex) => {
    const floorId = projectFloor(p, floors);
    const source = sources.find(s => s.projects.some(q => sameProject(p, q)));
    const workers = liveWorkers(source);
    const needs = visibleNeeds(p.needs, mine);
    const identity = leadIdentity(p);
    const offline = { status: 'off' as const, updatedAt: source?.observedAt ?? 0 };
    const base = { mac: true, project: p.name, ...(p.title ? { projectTitle: p.title } : {}), projectIndex,
      ...(floorId ? { floorId } : {}), computer: source?.computerName ?? sources[0]?.computerName ?? 'your computer' };
    return [
      ...(p.hasMainLead ? [{ ...base, id: `project:${identity}:ceo`, role: 'CEO', title: 'Main lead', leadStatus: p.leadStatus ?? offline,
        working: workers.filter(a => workerSeat(p, a) < 0).length,
        needsYou: (needs?.open ?? 0) > 0, ...(needs ? { needs } : {}) }] : []),
      ...p.departmentLeads.map((d, departmentIndex) => {
        const needs = visibleNeeds(d.needs, mine);
        return { ...base, id: `project:${identity}:department:${d.department}:${d.title}`, departmentIndex,
          role: d.department, title: d.title, leadStatus: d.leadStatus ?? offline,
          working: workers.filter(a => workerSeat(p, a) === departmentIndex).length, needsYou: (needs?.open ?? 0) > 0, ...(needs ? { needs } : {}) };
      }),
    ];
  });
}
export function hqAccess(ctx: Ctx, c: Client) {
  if (!ctx.hq?.enabled || c.out || !c.accountId) return;
  const floor = [...ctx.floors.values()].find(f => ctx.hq.is(f.id));
  if (!floor || !ctx.hq.visible(floor.id, c.accountId)) return;
  const owner = ctx.hq.mac?.owner();
  if (owner) return { owner, floorId: floor.id, mine: ctx.hq.owns(c.accountId) };
}
export function leadsFor(ctx: Ctx, owner: string, mine: boolean) {
  const mac = ctx.hq.mac;
  if (!mac) return [];
  const sources = mac.sources(owner) ?? mac.rememberedSources(owner) ?? [];
  const leads = projectLeads(sources.flatMap(s => s.projects), sources, [...ctx.floors.values()].map(f => ({ id: f.id, repo: f.def.repo, name: f.def.name })), mine);
  if (mac.owner()) {
    const needs = visibleNeeds(mac.cofounderNeeds(owner), mine);
    leads.unshift({ id: 'cofounder', mac: true, project: 'HQ', projectIndex: -1, role: 'Chief of staff', title: 'Cofounder', computer: 'your Mac',
      needsYou: (needs?.open ?? 0) > 0, ...(needs ? { needs } : {}), leadStatus: mac.cofounder(owner) ?? { status: 'unknown', updatedAt: 0 } });
  }
  return withLiveWork(leads, sources, l => mac.activity(owner, l)).map(l => ({ ...l, ...(mine ? { conversation: mac.talk.view(owner, l.id, owner) } : {}) }));
}
