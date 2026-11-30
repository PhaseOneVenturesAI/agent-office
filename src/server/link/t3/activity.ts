import path from 'node:path';
import { canonical } from '../../cubbies/local/io.js';
import type { TalkTarget } from '../../../shared/protocol/lead-talk.js';
import type { Activity } from '../activity.js';
import type { macEntries } from '../../hq/local/snapshot.js';
import { terminalStatus, type Thread } from './threads.js';
import { t3Id } from './registry.js';
type Entry = ReturnType<typeof macEntries>[number];
/** Roots have already been verified by git in the local snapshot. A cwd can be below one. */
const roots = new Map<string, Map<string, { paths: string[]; owners: Map<string, Set<string>> }>>();
export function rememberRoots(home: string, entry: Entry, paths: string[], threads: Thread[] = []) {
  const owners = new Map<string, Set<string>>(), ids = new Set([entry.t3ThreadId, ...entry.departments.map(d => d.t3ThreadId)].filter(Boolean));
  for (const t of threads) {
    if (t.archived) continue;
    const owner = ids.has(t.threadId) ? t.threadId : t.parentThreadId;
    if (!owner || !ids.has(owner) || (owner !== t.threadId && (t.settled || terminalStatus(t.status) || !t.relationshipToParent))) continue;
    const root = canonical(t.worktreePath ?? (owner === t.threadId ? entry.path : undefined));
    if (!root || !paths.includes(root)) continue;
    const claims = owners.get(root) ?? new Set<string>();
    claims.add(owner); owners.set(root, claims);
  }
  let projects = roots.get(home); if (!projects) { projects = new Map(); roots.set(home, projects); }
  projects.set(entry.path, { paths, owners });
}
const leads = (entry: Entry): { id: string; target: { project: string; department?: number } }[] => [
  ...(entry.t3ThreadId ? [{ id: entry.t3ThreadId, target: { project: entry.project.name } }] : []),
  ...entry.departments.flatMap((d, department) => d.t3ThreadId ? [{ id: d.t3ThreadId, target: { project: entry.project.name, department } }] : []),
];
function rootOwners(home: string, entry: Entry, root: string) {
  return [...roots.get(home)?.get(entry.path)?.owners.get(root) ?? []].filter(id => leads(entry).some(l => l.id === id));
}
export function workerDepartment(home: string, entry: Entry, folder: string, lead?: string) {
  const explicit = leads(entry).filter(l => l.id === lead), owners = rootOwners(home, entry, folder);
  const match = explicit.length === 1 ? explicit[0] : owners.length === 1 ? leads(entry).find(l => l.id === owners[0]) : undefined;
  return match?.target.department;
}
export function t3ActivityTarget(home: string, entries: Entry[], event: Activity, cofounder?: Record<string, unknown>): TalkTarget | undefined {
  const projects = entries.filter(e => e.transport === 't3');
  const cofounderId = cofounder?.transport === 't3' && t3Id(cofounder.t3ThreadId);
  const targets = [...projects.flatMap(leads), ...(cofounderId ? [{ id: cofounderId, target: { cofounder: true as const } }] : [])];
  const explicit = targets.filter(l => l.id === event.sessionId || l.id === event.appSession);
  if (explicit.length) return explicit.length === 1 ? explicit[0].target : undefined;
  const cwd = canonical(event.cwd); if (!cwd) return;
  const matches = projects.flatMap(entry => {
    const paths = roots.get(home)?.get(entry.path)?.paths ?? [canonical(entry.path)];
    const root = paths.filter((root): root is string => !!root && (cwd === root || cwd.startsWith(root + path.sep))).sort((a, b) => b.length - a.length)[0];
    return root ? [{ entry, root }] : [];
  }).sort((a, b) => b.root.length - a.root.length);
  const match = matches[0];
  if (!match || match.root.length === matches[1]?.root.length) return;
  const owners = rootOwners(home, match.entry, match.root);
  if (owners.length === 1) return leads(match.entry).find(l => l.id === owners[0])?.target;
  if (!owners.length && !match.entry.departments.some(d => d.t3ThreadId) && match.entry.t3ThreadId) return { project: match.entry.project.name };
}
