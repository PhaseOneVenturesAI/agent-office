import path from 'node:path';
import { canonical } from '../../cubbies/local/io.js';
import type { TalkTarget } from '../../../shared/protocol/lead-talk.js';
import type { Activity } from '../activity.js';
import type { macEntries } from '../../hq/local/snapshot.js';
/** Roots have already been verified by git in the local snapshot. A cwd can be below one. */
const roots = new Map<string, Map<string, string[]>>();
export function rememberRoots(home: string, project: string, paths: string[]) {
  let projects = roots.get(home); if (!projects) { projects = new Map(); roots.set(home, projects); }
  projects.set(project, paths);
}
export function t3ActivityTarget(home: string, entries: ReturnType<typeof macEntries>, event: Activity): TalkTarget | undefined {
  const cwd = canonical(event.cwd); if (!cwd) return;
  const matches = entries.filter(e => e.transport === 't3' && e.t3ThreadId &&
    [canonical(e.path), ...roots.get(home)?.get(e.path) ?? []].some(root => root && (cwd === root || cwd.startsWith(root + path.sep))));
  // A folder establishes the project, not an arbitrary department's identity.
  return matches.length === 1 ? { project: matches[0].project.name } : undefined;
}
