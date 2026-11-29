import { LeadError } from '../../cubbies/local/lead.js';
import type { LocalTarget } from '../targets.js';
/** T3 identifiers are opaque and stay local, never reused as Claude session ids. */
export const t3Id = (value: unknown): string | undefined => typeof value === 'string' && /^[\w.:%-]{1,256}$/.test(value) ? value : undefined;
export function t3Target(thread: unknown, project?: string, projectId?: string): LocalTarget {
  const t3ThreadId = t3Id(thread);
  if (!t3ThreadId) throw new LeadError('This T3 lead is not registered on this Mac');
  return { key: `t3:${t3ThreadId}`, transport: 't3', t3ThreadId, t3ProjectId: projectId, project };
}
