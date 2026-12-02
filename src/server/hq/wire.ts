import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { HQProject } from '../../shared/protocol/hq.js';
import type { PresenceAgent } from '../../shared/protocol/presence-agents.js';
import type { Pitch } from '../../shared/protocol/pitch.js';
import type { RegistryStatus } from '../../shared/protocol/registry-status.js';
export type MacAgent = PresenceAgent & { departmentIndex?: number };
export interface MacProject { project: HQProject; agents: MacAgent[]; pitch?: Pitch; draft?: import('../../shared/protocol/drafts.js').DraftBoards }
export interface MacSnapshot { t: 'hq.snapshot'; computerId: string; observedAt: number; projects: MacProject[]; cofounder?: import('../../shared/protocol/hq.js').LeadStatus; cofounderNeeds?: import('../../shared/protocol/hq.js').HQNeeds; registryStatus?: RegistryStatus }
export interface MacReady { t: 'hq.ready'; computerId: string; owner: string; floor: string; connection: string; signature: string }
export const macTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export function macSignature(key: string, f: Omit<MacReady, 'signature'>) {
  return createHmac('sha256', key).update(JSON.stringify([f.t, f.computerId, f.owner, f.floor, f.connection])).digest('hex');
}
export function verifyMac(key: string, f: MacReady) {
  return typeof f.signature === 'string' && /^[a-f0-9]{64}$/.test(f.signature) &&
    timingSafeEqual(Buffer.from(f.signature, 'hex'), Buffer.from(macSignature(key, f), 'hex'));
}
/** The node transport's existing frame limit. Leave room for JSON/UTF-8 overhead. */
export const MAC_BYTES = 60 * 1024;
