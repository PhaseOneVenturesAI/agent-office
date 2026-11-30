import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defaultOwnerColor, savedOwnerColor, type OwnerColor } from '../../shared/personal-agents/appearance.js';
import { privateJSON } from './talk.js';

type ColorSource = 'legacy' | 'default' | 'chosen';

interface OwnerAppearanceRow {
  color: OwnerColor;
  source?: ColorSource;
  /** Link previously held messages to the same project once its lead connects. */
  previousLeads: Record<string, string>;
}
interface LegacyAppearanceRow {
  firstRowColor?: OwnerColor;
  color?: OwnerColor;
  previousLeads: Record<string, string>;
}
const key = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

function legacyRows(file: string) {
  let rows: unknown;
  try { rows = JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (Array.isArray(rows) && rows.length <= 1536) return rows;
  console.warn('agent-office: invalid cubbies.json. Restore the legacy file to retry importing owner colours on restart.');
}

function collectLegacy(rows: unknown[]) {
  const imported = new Map<string, LegacyAppearanceRow>();
  for (const row of rows) {
    if (typeof row !== 'object' || row === null) continue;
    const { owner, ownerColor, id, floorId } = row as Record<string, unknown>;
    if (!key(owner)) continue;
    const color = savedOwnerColor(ownerColor);
    let account = imported.get(owner);
    if (!account) {
      account = { firstRowColor: color, previousLeads: Object.create(null) };
      imported.set(owner, account);
    }
    account.color ??= color;
    if (key(id) && key(floorId) && !Object.hasOwn(account.previousLeads, id)) account.previousLeads[id] = floorId;
  }
  return imported;
}

/** The old importer used the first row. A valid swatch there takes precedence even if it equals the default. */
function storedSource(saved: OwnerAppearanceRow, legacy: LegacyAppearanceRow, fallback: OwnerColor): ColorSource | undefined {
  if (saved.source !== undefined) return saved.source;
  if (saved.color === legacy.firstRowColor) return 'legacy';
  if (legacy.firstRowColor === undefined && saved.color === fallback) return 'default';
}

export class OwnerAppearance {
  private accounts = new Map<string, OwnerAppearanceRow>();

  constructor(dir: string) {
    const file = path.join(dir, 'owner-appearance.json');
    const alreadyImported = existsSync(file);
    if (alreadyImported) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      for (const [account, value] of Object.entries(saved as Record<string, OwnerAppearanceRow>)) {
        const color = savedOwnerColor(value?.color);
        if (!key(account) || !color) continue;
        const previousLeads = Object.fromEntries(Object.entries(value.previousLeads ?? {}).filter(([id, floor]) => key(id) && key(floor)));
        this.accounts.set(account, { color, source: value.source, previousLeads });
      }
    }

    const rows = legacyRows(path.join(dir, 'cubbies.json'));
    if (!rows) return;
    let changed = !alreadyImported;
    for (const [owner, legacy] of collectLegacy(rows)) {
      const fallback = defaultOwnerColor(owner);
      if (!alreadyImported) {
        this.accounts.set(owner, { color: legacy.color ?? fallback, source: legacy.color ? 'legacy' : 'default', previousLeads: legacy.previousLeads });
        continue;
      }
      const saved = this.accounts.get(owner);
      if (!saved) continue;
      const source = storedSource(saved, legacy, fallback);
      const replacement = saved.color === fallback && source === 'default' ? legacy.color : undefined;
      if (replacement || source !== saved.source) {
        this.accounts.set(owner, { ...saved, color: replacement ?? saved.color, source: replacement ? 'legacy' : source });
        changed = true;
      }
    }
    if (changed) privateJSON(file, Object.fromEntries(this.accounts));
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
