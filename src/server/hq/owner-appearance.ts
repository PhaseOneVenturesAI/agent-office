import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defaultOwnerColor, savedOwnerColor, type OwnerColor } from '../../shared/personal-agents/appearance.js';
import { privateJSON } from './talk.js';

interface OwnerAppearanceRow {
  color: OwnerColor;
  /** Link previously held messages to the same project once its lead connects. */
  previousLeads: Record<string, string>;
}
const key = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

export class OwnerAppearance {
  private accounts = new Map<string, OwnerAppearanceRow>();

  constructor(dir: string) {
    const file = path.join(dir, 'owner-appearance.json');
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      for (const [account, value] of Object.entries(saved as Record<string, OwnerAppearanceRow>)) {
        const color = savedOwnerColor(value?.color);
        if (!key(account) || !color) continue;
        const previousLeads = Object.fromEntries(Object.entries(value.previousLeads ?? {}).filter(([id, floor]) => key(id) && key(floor)));
        this.accounts.set(account, { color, previousLeads });
      }
      return;
    }

    const legacy = path.join(dir, 'cubbies.json');
    if (!existsSync(legacy)) return;
    const rows: unknown = JSON.parse(readFileSync(legacy, 'utf8'));
    if (!Array.isArray(rows) || rows.length > 1536) throw Error('Invalid legacy owner appearance');
    for (const row of rows) {
      if (!row || !key(row.owner)) continue;
      let account = this.accounts.get(row.owner);
      if (!account) {
        account = { color: savedOwnerColor(row.ownerColor) ?? defaultOwnerColor(row.owner), previousLeads: Object.create(null) };
        this.accounts.set(row.owner, account);
      }
      if (key(row.id) && key(row.floorId) && !Object.hasOwn(account.previousLeads, row.id)) account.previousLeads[row.id] = row.floorId;
    }
    privateJSON(file, Object.fromEntries(this.accounts));
  }

  color(owner: string): OwnerColor {
    return this.accounts.get(owner)?.color ?? defaultOwnerColor(owner);
  }

  messageFloor(lead: string, owner: string) {
    const previous = this.accounts.get(owner)?.previousLeads;
    const id = lead.slice(6);
    return lead.startsWith('cubby:') && previous && Object.hasOwn(previous, id) ? previous[id] : undefined;
  }

  messageLeads(owner: string, floorId: string): string[] {
    return Object.entries(this.accounts.get(owner)?.previousLeads ?? {}).flatMap(([id, floor]) => floor === floorId ? [`cubby:${id}`] : []);
  }
}
