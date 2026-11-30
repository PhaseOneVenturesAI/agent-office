import { cleanWorkerWork } from './live-work.js';
import type { CubbyInfo, CubbyOwnerMessage } from './cubbies.js';
import type { OwnerColor } from '../personal-agents/appearance.js';
import type { LeadTransport } from './lead-talk.js';
export interface LeadStatus { status: 'busy' | 'idle' | 'off' | 'unknown'; updatedAt: number; transport?: LeadTransport; active?: false }
export function cleanLeadStatus(raw: unknown): LeadStatus | undefined {
  const r = raw as LeadStatus | undefined;
  return r && ['busy', 'idle', 'off', 'unknown'].includes(r.status) && Number.isFinite(r.updatedAt) && r.updatedAt >= 0
    ? { status: r.status, updatedAt: r.updatedAt, ...(r.transport === 'app' || r.transport === 't3' ? { transport: r.transport } : {}), ...(r.active === false ? { active: false } : {}) } : undefined;
}
export type HQBlock = 'dependency' | 'paused' | 'failed';
/** Connector metadata is projected by publicProjects before reaching a browser. */
export interface HQProject {
  localState?: 'draft' | 'present';
  requestStatus?: string;
  own?: true;
  lead?: string;
  leadStatus?: LeadStatus;
  blocked?: HQBlock;
  needs?: HQNeeds;
  workers?: HQWorker[];
  repo?: string;
  name: string;
  title?: string;
  hasMainLead: boolean;
  departmentLeads: { department: string; title: string; lead?: string; leadStatus?: LeadStatus; needs?: HQNeeds }[];
}
export interface HQView {
  mac?: { computerName: string; connected: boolean; lastSeen: number };
  pitches?: (import('./pitch.js').PitchView & { project: string; projectTitle?: string; projectIndex: number })[];
  floorId: string;
  ownerName: string;
  ownerColor: OwnerColor;
  mine: boolean;
  projects: HQProject[];
  leads?: HQLead[];
}
/** Existing HQ furniture capacity; overflow remains in its cubby until it has a desk. */
export const HQ_FURNISHED_PROJECTS = 6;
export type LeadWhere = 'hq' | 'project' | 'pitch';
export interface HQLead {
  doing?: string;
  helpers?: import('./live-work.js').WorkHelper[];
  mac?: boolean;
  conversation?: HQTalkLine[];
  leadStatus?: LeadStatus;
  working?: number;
  needs?: HQNeeds;
  messages?: HQMessage[];
  messageBadge?: string;
  projectTitle?: string;
  id: string; project: string; projectIndex: number; departmentIndex?: number;
  role: string; title: string; computer: string; where: LeadWhere;
  floorId?: string; cubby?: CubbyInfo; needsYou: boolean;
}
/** Legacy source-floor metadata for the owner; project-floor managers receive watch-only lead views. */
export interface HQLeadPresence { hqFloorId: string; lead: HQLead; departments?: HQLead[] }
export interface HQTalkLine { id: string; role: 'user' | 'assistant'; text: string; from?: string; at: number; state: import('./lead-talk.js').LeadState; path?: 'inbox' | 'headless' | 't3'; transport?: LeadTransport; error?: string }
export type HQTalkClientMsg = { t: 'hq.talk'; lead: string; text: string } | { t: 'hq.pass'; id: string } | { t: 'hq.leads.get' };
export interface HQTalkView { ownerName: string; ownerColor: OwnerColor; mine: boolean; manager: boolean; leads: HQLead[] }
export type HQServerMsg = { t: 'hq.leads'; view?: HQTalkView } | { t: 'hq'; view?: HQView } | { t: 'hq.gong'; project: string; projectTitle?: string; pr: number };
const label = (v: unknown, n: number) => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, n) : '';
export function cleanProjects(raw: unknown): HQProject[] {
  if (!Array.isArray(raw)) return [];
  let ownSeen = false;
  return raw.slice(0, 12).flatMap(p => {
    if (!p || typeof p !== 'object' || typeof p.hasMainLead !== 'boolean' || !Array.isArray(p.departmentLeads)) return [];
    const name = label(p.name, 60);
    if (!name) return [];
    const title = label(p.title, 60);
    const repo = typeof p.repo === 'string' && /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(p.repo) ? p.repo : undefined;
    const own = p.own === true && !ownSeen;
    if (own) ownSeen = true;
    return [{ ...(own ? { own: true as const } : {}), ...(repo ? { repo } : {}), name, ...(title && title !== name ? { title } : {}), ...(p.localState === 'draft' || p.localState === 'present' ? { localState: p.localState } : {}), ...(typeof p.requestStatus === 'string' ? { requestStatus: label(p.requestStatus, 120) } : {}), hasMainLead: p.hasMainLead, ...cleanLiveProject(p), departmentLeads: p.departmentLeads.slice(0, 8).flatMap((d: unknown) => {
      if (!d || typeof d !== 'object') return [];
      const r = d as Record<string, unknown>, department = label(r.department, 40), title = label(r.title, 60);
      return department && title ? [{ department, title, ...cleanLeadSignals(r) }] : [];
    }) }];
  });
}

export const HQ_MESSAGE_CAP = 4000;
export interface HQMessage {
  id: string; manager: string; lead: string; text: string; at: number;
  state: 'waiting' | 'passed' | 'declined' | 'expired';
}
export type HQPassMessage = { t: 'cubbies.chat'; id: string; hqMessageId: string } & CubbyOwnerMessage;
export type HQClientMsg = HQTalkClientMsg | { t: 'hq.pitch'; projectIndex: number } | { t: 'hq.message'; lead: string; text: string } | { t: 'hq.decline'; id: string } | HQPassMessage;
export function managerMessageText(item: Pick<HQMessage, 'manager' | 'text'>) {
  return `Message from ${item.manager} (HQ manager; can't approve merges, publishes or spending): ${item.text}`;
}

export interface HQNeeds { open: number | null; items: string[]; stale: boolean; at: string; partial?: true }
export interface HQWorker { kind?: 'worker' | 'factory' | 'subagent'; doing?: string; status?: 'working' | 'idle'; id: string; title: string; provider: string; role: string; branch: string; startedAt: number; departmentIndex?: number }
/** Reject invalid identity strings rather than turning them into another lead's identity. */
export const leadId = (v: unknown): string | undefined => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(v) ? v : undefined;
export function cleanNeeds(raw: unknown): HQNeeds | undefined {
  if (!raw || typeof raw !== 'object') return;
  const n = raw as Record<string, unknown>;
  if (!(n.open === null || typeof n.open === 'number' && Number.isSafeInteger(n.open) && n.open >= 0) ||
    typeof n.at !== 'string' || !Number.isFinite(Date.parse(n.at)) || typeof n.stale !== 'boolean' || !Array.isArray(n.items)) return;
  return { open: n.open as number | null, items: n.items.slice(0, 3).filter((s): s is string => typeof s === 'string').map(s => label(s, 160)), stale: n.stale, at: new Date(n.at).toISOString(),
    ...(n.partial === true && n.open !== null ? { partial: true as const } : {}) };
}
function cleanLeadSignals(p: Record<string, unknown>) {
  const needs = cleanNeeds(p.needs), lead = leadId(p.lead), leadStatus = cleanLeadStatus(p.leadStatus);
  return { ...(leadStatus ? { leadStatus } : {}), ...(lead ? { lead } : {}), ...(needs ? { needs } : {}) };
}
function cleanLiveProject(p: Record<string, any>) {
  const blocked = p.blocked === 'dependency' || p.blocked === 'paused' || p.blocked === 'failed' ? p.blocked as HQBlock : undefined;
  const workers = Array.isArray(p.workers) ? p.workers.slice(0, 64).flatMap((w: any) => {
    if (!w || typeof w.id !== 'string' || !/^[\w:.-]{1,128}$/.test(w.id)) return [];
    return [{ ...cleanWorkerWork(w), id: w.id, title: label(w.title, 160), provider: label(w.provider, 40), role: label(w.role, 60), branch: label(w.branch, 120),
      startedAt: typeof w.startedAt === 'number' && Number.isFinite(w.startedAt) ? w.startedAt : 0,
      ...(Number.isInteger(w.departmentIndex) && w.departmentIndex >= 0 && w.departmentIndex < 8 ? { departmentIndex: w.departmentIndex } : {}) }];
  }) : undefined;
  return { ...cleanLeadSignals(p), ...(blocked ? { blocked } : {}), ...(workers ? { workers } : {}) };
}
/** Owner-only prose; count and observation age remain visible to managers. */
export const visibleNeeds = (needs: HQNeeds | undefined, mine: boolean): HQNeeds | undefined => needs && { ...needs, items: mine ? needs.items : [] };
export function publicProjects(projects: HQProject[], mine: boolean): HQProject[] {
  return projects.filter(p => mine || p.localState !== 'draft').map(({ lead: _lead, needs, requestStatus, departmentLeads, ...p }) => ({ ...p, ...(mine && requestStatus ? { requestStatus } : {}),
    departmentLeads: departmentLeads.map(({ lead: _id, needs, ...d }) => ({ ...d, ...(needs ? { needs: visibleNeeds(needs, mine) } : {}) })),
    ...(needs ? { needs: visibleNeeds(needs, mine) } : {}) }));
}
/** A short local time for people ("Nov 26, 06:16"); the ISO value stays in the data. */
export const asOf = (at: string) => new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
export function needsLabel(n?: HQNeeds) {
  if (!n) return '';
  const count = n.open === null ? 'Needs you: unknown' : `${n.open}${n.partial ? '+' : ''} need you`;
  return `${count}${n.stale ? ` · stale · as of ${asOf(n.at)}` : ''}`;
}

/** Compact text for a two-line overhead plate; full observation time stays in the window. */
export function needsPlate(n?: HQNeeds) {
  if (!n || n.open === 0) return 'Needs you';
  return `${n.open ?? '?'}${n.partial ? '+' : ''} need you${n.stale ? ` · as of ${asOf(n.at)}` : ''}`;
}
