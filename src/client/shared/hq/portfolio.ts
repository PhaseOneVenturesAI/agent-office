import type { HQLead, HQProject, LeadStatus } from '../../../shared/protocol/hq';
import { asOf } from '../../../shared/protocol/hq';

export function leadStatusLabel(status?: LeadStatus) {
  if (!status) return 'Status unknown';
  if (status.status === 'busy') return status.active === false ? 'Waiting' : 'Working';
  return { idle: 'Idle', off: 'Offline', unknown: 'Status unknown' }[status.status];
}

export function portfolioSignals(project: HQProject, leads: HQLead[] = []) {
  const projectLeads = leads.filter(l => l.project === project.name && l.projectIndex >= 0);
  const main = projectLeads.find(l => l.departmentIndex === undefined);
  const status = main?.leadStatus ?? project.leadStatus;
  const doing = status?.status === 'off' ? undefined : main?.doing;
  const block = project.blocked && { dependency: 'Waiting on another T3 thread', paused: 'T3 thread paused', failed: 'Last T3 run failed' }[project.blocked];
  const registration = project.requestStatus === 'Registered on this Mac' ? undefined : project.requestStatus;
  const observations = [main, ...project.departmentLeads.map((_, i) => projectLeads.find(l => l.departmentIndex === i))];
  const needs = [project.needs, ...project.departmentLeads.map(d => d.needs)].map((n, i) => n ?? observations[i]?.needs);
  const count = needs.reduce((sum, n, i) => Math.min(Number.MAX_SAFE_INTEGER, sum + (n?.open ?? (observations[i]?.needsYou ? 1 : 0))), 0);
  const stale = needs.flatMap(n => n?.stale ? [n.at] : []).sort()[0];
  const first = needs.find(n => n && n.open !== 0 && n.items.length)?.items[0];
  const partial = needs.some(n => n?.open === null || n?.partial);
  return {
    status: project.hasMainLead ? leadStatusLabel(status) : 'No main lead registered',
    doing, blocked: block ?? registration ?? 'None reported',
    waiting: `${partial ? count ? `${count}+` : 'Unknown' : count}${stale ? ` · stale · as of ${asOf(stale)}` : ''}`,
    first,
  };
}
