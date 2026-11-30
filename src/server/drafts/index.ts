import { EMPTY_BOARDS, NEW_BADGE_MS, type DraftsState } from '../../shared/protocol/drafts.js';
import type { Building } from '../building.js';
import { DraftRecords } from './records.js';
/** Historical draft presentation; new projects and Open floor run through Mac Studio. */
export class Drafts {
  readonly records: DraftRecords;
  constructor(dir: string, readonly enabled: boolean,
    private accountName: (id: string) => string | undefined, private building: Building,
    env: NodeJS.ProcessEnv = process.env) {
    this.records = new DraftRecords(dir, enabled);
    const retired = ['AGENT_OFFICE_PROJECT_STARTERS', 'AGENT_OFFICE_KICKOFF_REMOTE', 'AGENT_OFFICE_KICKOFF_ORG'].filter(k => env[k] !== undefined);
    if (retired.length) console.log(`agent-office: ignored retired settings ${retired.join(', ')}; use New project and Open floor through the Mac link`);
  }
  isNew(id: string, now = Date.now()): boolean {
    const at = this.records.rows.get(id)?.kickedOffAt;
    return at !== undefined && now < at + NEW_BADGE_MS && !this.building.list().find(d => d.id === id)?.draft;
  }
  owns(id: string, owner?: string): boolean {
    return this.enabled && !!owner && !!this.accountName(owner) && this.records.rows.get(id)?.owner === owner;
  }
  state(floorId: string | undefined, owner: string | undefined): DraftsState {
    const state: DraftsState = { enabled: this.enabled, canStart: false, canKickoff: false };
    const saved = floorId && this.records.rows.get(floorId);
    if (saved && !this.building.list().find(d => d.id === floorId)?.draft && saved.launched) {
      state.enabled = true;
      state.launched = saved.launched;
      return state;
    }
    if (!floorId || !this.owns(floorId, owner)) return state;
    const r = this.records.rows.get(floorId)!;
    state.here = { id: r.id, name: r.name, createdAt: r.createdAt, online: false, boards: EMPTY_BOARDS };
    return state;
  }
}
