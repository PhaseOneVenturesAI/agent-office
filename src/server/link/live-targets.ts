import type { TalkTarget } from '../../shared/protocol/lead-talk.js';
import type { MacConfig } from '../hq/local/config.js';
import { macEntries } from '../hq/local/snapshot.js';
import { sessionRecords } from '../hq/local/sessions.js';
import { projectRegistry } from './project-registry.js';
import { t3ActivityTarget } from './t3/activity.js';
import { resolveTarget } from './targets.js';
import type { Activity } from './activity.js';

/** App identities use sessions; T3 activity uses registered folders and verified worktrees. */
export function activityTarget(config: MacConfig, event: Activity, isAlive?: (pid: number) => boolean): TalkTarget | undefined {
  try {
    const registry = projectRegistry(config), entries = macEntries(registry);
    const t3 = t3ActivityTarget(config.home, entries, event, registry.cofounder);
    if (t3) return t3;
    const targets: TalkTarget[] = [{ cofounder: true }, ...entries.filter(e => e.transport !== 't3').flatMap(e => [
      ...(e.project.hasMainLead ? [{ project: e.project.name }] : []),
      ...e.departments.map((_, department) => ({ project: e.project.name, department })),
    ])];
    const locals = targets.flatMap(t => {
      try { const local = resolveTarget(config, t); return local.transport === 't3' ? [] : [{ t, local }]; } catch { return []; }
    });
    if (!locals.length) return;
    const records = sessionRecords(config.home, isAlive).rows;
    const matches = locals.filter(({ local }) => {
      const ids = [local.sessionId, local.appSession].filter(Boolean);
      // Both supplied event identities must belong to that same registered session.
      return records.some(r => r.running && r.ids.some(id => ids.includes(id)) && r.ids.includes(event.sessionId) &&
        (!event.appSession || r.ids.includes(event.appSession)));
    });
    return matches.length === 1 ? matches[0].t : undefined;
  } catch { return; }
}
