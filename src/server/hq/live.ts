import type { HQProject, HQWorker } from '../../shared/protocol/hq.js';
import type { LeadSource } from './leads.js';
import type { MacAgent } from './wire.js';

export const sameProject = (a: HQProject, b: HQProject) => a.repo && b.repo ? a.repo.toLowerCase() === b.repo.toLowerCase() : a.name === b.name;
export const workerSeat = (project: HQProject, agent: MacAgent) => agent.departmentIndex ?? (agent.lead ? project.departmentLeads.findIndex(d => d.lead === agent.lead) : -1);
/** Presence has already been scoped to exact Git worktree roots by the connector. */
export function liveWorkers(source?: LeadSource) {
  return !source || Date.now() - source.observedAt > 60_000 ? [] : source.agents.filter(a => a.id.startsWith('harness:') && (a.status === 'working' || a.status === 'idle'));
}
/** Each presence identity gets exactly one HQ desk, even if two connectors observe it. */
export function liveProjects(projects: HQProject[], sources: LeadSource[]): HQProject[] {
  const result = projects.map(p => ({ ...p, workers: [] as HQWorker[] }));
  const seen = new Set<string>();
  for (const source of sources) {
    const own = source.projects[0];
    const fallback = own && result.find(p => sameProject(p, own));
    for (const a of liveWorkers(source)) {
      if (seen.has(a.id)) continue;
      const matched = own && a.lead && result.find(p => sameProject(p, own) && (p.lead === a.lead || p.departmentLeads.some(d => d.lead === a.lead)));
      const project = matched || fallback;
      if (!project) continue;
      const departmentIndex = workerSeat(project, a);
      seen.add(a.id);
      project.workers.push({ ...(a.kind ? { kind: a.kind, status: a.status === 'idle' ? 'idle' : 'working', doing: a.lastTool ?? (a.status === 'idle' ? 'idle' : 'working') } : {}), id: a.id, title: a.task, provider: a.tool, role: a.harnessRole ?? a.role, branch: a.branch.replace(/^refs\/heads\//, ''),
        startedAt: a.startedAt ?? 0, ...(departmentIndex >= 0 ? { departmentIndex } : {}) });
    }
  }
  for (const p of result) {
    p.workers.sort((a, b) => b.startedAt - a.startedAt || a.id.localeCompare(b.id));
    if (!p.workers.length) delete (p as HQProject).workers;
  }
  return result;
}
