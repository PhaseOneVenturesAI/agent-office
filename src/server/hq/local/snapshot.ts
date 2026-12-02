import { rememberRoots, workerDepartment } from '../../link/t3/activity.js';
import { t3Id } from '../../link/t3/registry.js';
import { snapshotThreads, threadBlock, threadNeeds, threadStatus } from '../../link/t3/presence.js';
import { requestStatuses } from '../../link/project-requests.js';
import { projectRegistry } from '../../link/project-registry.js';
import { readRegistrySource, RegistrySourceError, type RegistrySource } from '../../link/registry-source.js';
import { sessionStatuses } from './sessions.js';
import { localDesign } from '../../cubbies/local/design.js';
import { boundMacSnapshot } from './bounds.js';
import type { DesignImage } from '../../drafts/image-format.js';
import path from 'node:path';
import { cleanProjects } from '../../../shared/protocol/hq.js';
import { projectScope } from '../../cubbies/local/config.js';
import { canonical, run, type Run } from '../../cubbies/local/io.js';
import { presence, runsDir } from '../../cubbies/local/presence.js';
import { needsFor, readNeeds } from '../../cubbies/local/needs.js';
import { localPitch } from '../../cubbies/local/pitch.js';
import { githubRepo } from '../projects.js';
import { originRepo } from './origin.js';
import { headlessIdle } from './headless-status.js';
import { type MacSnapshot } from '../wire.js';
import type { MacConfig } from './config.js';

/** Read only the v8 registry allowlist. In particular no prose/history object is traversed. */
export function macEntries(registry: unknown) {
  const projects = (registry as { projects?: unknown })?.projects;
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return [];
  return Object.entries(projects).flatMap(([name, raw]) => {
    if (!raw || typeof raw !== 'object') return [];
    const p = raw as Record<string, unknown>;
    if (p.office === 'hidden' || p.localState === 'archived' || p.localState === 'remote-only' || !canonical(p.path)) return [];
    const departments = p.departmentLeads;
    const rows = Array.isArray(departments) ? departments.map(d => ['', d] as const)
      : departments && typeof departments === 'object' ? Object.entries(departments) : [];
    const transport = p.transport === 't3' ? 't3' : 'app';
    const t3ThreadId = t3Id(p.t3ThreadId), t3ProjectId = t3Id(p.t3ProjectId);
    const lead = transport === 't3' ? undefined : p.leadSessionId ?? p.leadThreadId;
    const cleanedDepartments = rows.slice(0, 8).flatMap(([key, d]) => {
      if (!d || typeof d !== 'object') return [];
      const r = d as Record<string, unknown>;
      const clean = cleanProjects([{ name: 'local', hasMainLead: false, departmentLeads: [{ department: r.department ?? key, title: r.title, lead: transport === 't3' ? undefined : r.sessionId }] }])[0]?.departmentLeads[0];
      return clean ? [{ clean, ids: [r.sessionId, r.appSession], t3ThreadId: t3Id(r.t3ThreadId) }] : [];
    });
    const project = cleanProjects([{ name, title: p.displayName, localState: p.localState, repo: githubRepo(p.url) ?? originRepo(p.path), lead,
      hasMainLead: transport === 't3' ? !!t3ThreadId : !!(lead || p.leadAppSession), departmentLeads: cleanedDepartments.map(d => d.clean) }])[0];
    return project ? [{ transport, t3ThreadId, t3ProjectId, path: p.path as string, project, sessions: [p.leadSessionId ?? p.leadThreadId, p.leadAppSession],
      departments: cleanedDepartments }] : [];
  }).slice(0, 12);
}
export async function macSnapshot(config: MacConfig, deps: { run?: Run; isAlive?: (pid: number) => boolean; images?: Map<number, Map<string, DesignImage>>; t3?: typeof snapshotThreads } = {}): Promise<MacSnapshot> {
  const frame: MacSnapshot = { t: 'hq.snapshot', computerId: config.computerId, observedAt: Date.now(), projects: [] };
  deps.images?.clear();
  let source: RegistrySource;
  try { source = readRegistrySource(config); }
  catch (error) {
    if (!(error instanceof RegistrySourceError)) throw error;
    // Replace the previous listing so HQ cannot continue using projects from the blocked source.
    return { ...frame, registryStatus: error.status };
  }
  if (source.hasLegacyCopy) frame.registryStatus = 'registry-copy';
  const registry = projectRegistry(config, source);
  const entries = macEntries(registry);
  const requests = requestStatuses(config.home, source);
  let appStatus: ReturnType<typeof sessionStatuses> | undefined;
  const status = (ids: unknown[]) => ({ ...(appStatus ??= sessionStatuses(config.home, deps.isAlive))(ids), transport: 'app' as const });
  // Cofounder owns no project; use its explicitly selected local transport.
  const cofounder = (registry as { cofounder?: Record<string, unknown> })?.cofounder;
  const ids = entries.filter(e => e.transport === 't3').flatMap(e => [e.t3ThreadId, ...e.departments.map(d => d.t3ThreadId)]);
  if (cofounder?.transport === 't3') ids.push(t3Id(cofounder.t3ThreadId));
  const threads = await (deps.t3 ?? snapshotThreads)(config.home, ids.filter((id): id is string => !!id));
  const thread = (id?: string) => threads?.find(t => t.threadId === id);
  const t3Status = (id?: string) => ({ ...threadStatus(thread(id)), transport: 't3' as const });
  if (cofounder?.transport === 't3') {
    const id = t3Id(cofounder.t3ThreadId);
    frame.cofounder = t3Status(id);
    frame.cofounderNeeds = threadNeeds(thread(id));
  } else if (cofounder) frame.cofounder = status([cofounder.leadSessionId, cofounder.leadAppSession]);
  const needs = readNeeds(path.join(source.stateDir, 'needs.json'));
  const seen = new Set<string>();
  const deadline = Date.now() + 8000; let calls = 0;
  const execute: Run = (bin, args, cwd) => {
    if (++calls > 24 || Date.now() > deadline) return Promise.reject(Error('HQ observation budget reached'));
    return (deps.run ?? run)(bin, args, cwd);
  };
  for (const entry of entries) {
    let scope;
    try { scope = await projectScope(entry.path, execute); } catch { continue; }
    const t3 = entry.transport === 't3';
    if (t3) rememberRoots(config.home, entry, scope.roots, threads);
    let agents: ReturnType<typeof presence> = [];
    try { agents = presence(scope.roots, runsDir(config.home), deps.isAlive); } catch { /* next observation retries */ }
    const workers = agents.filter(a => !seen.has(a.agent.id)).slice(0, 64 - seen.size).map(({ agent, folder, lead }) => {
      if (!t3) return agent;
      const departmentIndex = workerDepartment(config.home, entry, folder, lead);
      // T3 identity and paths stay on the Mac. Only the department position crosses the link.
      const { lead: _lead, ...worker } = agent;
      return { ...worker, ...(departmentIndex === undefined ? {} : { departmentIndex }) };
    });
    workers.forEach(a => seen.add(a.id));
    const main = t3 ? thread(entry.t3ThreadId) : undefined;
    const project = { ...entry.project, requestStatus: requests.find(r => r.project === entry.project.name)?.status,
      leadStatus: t3 ? t3Status(entry.t3ThreadId) : headlessIdle(config.home, entry.path, entry.sessions, status(entry.sessions)), blocked: threadBlock(main),
      departmentLeads: entry.project.departmentLeads.map((d, i) => ({ ...d,
        leadStatus: t3 ? t3Status(entry.departments[i]?.t3ThreadId) : status(entry.departments[i]?.ids ?? []),
        ...(t3 ? { needs: threadNeeds(thread(entry.departments[i]?.t3ThreadId)) } : {}),
      })), needs: threadNeeds(main, needsFor(needs, entry.path, scope.roots)) };
    let pitch;
    try { const local = localPitch(entry.path); pitch = local.pitch; deps.images?.set(frame.projects.length, local.images); } catch { /* no published pitch */ }
    let draft;
    try { const local = localDesign(entry.path); draft = local.boards; const images = deps.images?.get(frame.projects.length) ?? new Map(); for (const [hash, image] of local.images) images.set(hash, image); deps.images?.set(frame.projects.length, images); } catch { /* no draft board */ }
    frame.projects.push({ project, agents: workers, ...(pitch ? { pitch } : {}), ...(draft ? { draft } : {}) });
  }
  return boundMacSnapshot(frame);
}
