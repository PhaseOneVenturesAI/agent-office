import { randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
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
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readSavedAppearance(file: string): { accounts: Map<string, OwnerAppearanceRow>; damaged?: Buffer } {
  const accounts = new Map<string, OwnerAppearanceRow>();
  let raw: Buffer;
  try { raw = readFileSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { accounts };
    throw error;
  }

  let saved: unknown;
  try { saved = JSON.parse(raw.toString('utf8')); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { accounts, damaged: raw };
  }
  if (!record(saved)) return { accounts, damaged: raw };

  let damaged = false;
  for (const [account, value] of Object.entries(saved)) {
    const row = record(value) ? value : undefined;
    const color = savedOwnerColor(row?.color);
    if (!key(account) || !row || !color) {
      damaged = true;
      continue;
    }
    const leads = record(row.previousLeads) ? row.previousLeads : {};
    const previousLeads = Object.fromEntries(Object.entries(leads).filter((entry): entry is [string, string] => key(entry[0]) && key(entry[1])));
    accounts.set(account, { color, source: row.source as ColorSource | undefined, previousLeads });
  }
  return { accounts, damaged: damaged ? raw : undefined };
}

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
    if (!record(row)) continue;
    const { owner, ownerColor, id, floorId } = row;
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
  private accounts: Map<string, OwnerAppearanceRow>;

  constructor(dir: string) {
    const file = path.join(dir, 'owner-appearance.json');
    const { accounts, damaged } = readSavedAppearance(file);
    this.accounts = accounts;
    const rows = legacyRows(path.join(dir, 'cubbies.json')) ?? [];
    let changed = damaged !== undefined;
    for (const [owner, legacy] of collectLegacy(rows)) {
      const fallback = defaultOwnerColor(owner);
      const saved = accounts.get(owner);
      if (!saved) {
        accounts.set(owner, { color: legacy.color ?? fallback, source: legacy.color ? 'legacy' : 'default', previousLeads: legacy.previousLeads });
        changed = true;
        continue;
      }
      const source = storedSource(saved, legacy, fallback);
      const replacement = saved.color === fallback && source === 'default' ? legacy.color : undefined;
      if (replacement || source !== saved.source) {
        accounts.set(owner, { ...saved, color: replacement ?? saved.color, source: replacement ? 'legacy' : source });
        changed = true;
      }
    }
    if (!changed) return;
    if (damaged) {
      const backup = `${file}.bad-${Date.now()}-${randomUUID()}`;
      writeFileSync(backup, damaged, { flag: 'wx', mode: 0o600 });
      chmodSync(backup, 0o600);
      console.warn(`agent-office: invalid owner-appearance.json. Backed up to ${path.basename(backup)}.`);
    }
    privateJSON(file, Object.fromEntries(accounts));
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
