import { readFileSync } from 'node:fs';
import path from 'node:path';
import { normalizeRepo } from '../shared/floors.js';
import type { FloorDesign } from '../shared/protocol/design-book.js';
import type { ViewPieces } from './ws/handlers/types.js';

const NEW_MS = 3 * 24 * 60 * 60_000;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

/** Only published Design books on active floors are used. The original records are read-only. */
export class FloorDesigns {
  private books = new Map<string, { design: FloorDesign; until: number }>();

  constructor(dataDir: string) {
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(path.join(dataDir, 'drafts.json'), 'utf8'));
    } catch {
      return;
    }
    if (!Array.isArray(data) || data.length > 1536) return;
    for (const value of data) {
      const row = record(value);
      const launched = record(row.launched);
      const id = row.id;
      const name = text(row.name, 40);
      const at = launched.at;
      if (typeof id !== 'string' || !/^draft-[a-z0-9-]{1,34}$/.test(id) || this.books.has(id) || !name ||
          typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 || at !== row.kickedOffAt || !Array.isArray(launched.screens)) continue;
      const brand = record(launched.brand);
      const colors = Array.isArray(brand.colors)
        ? brand.colors.filter((color): color is string => typeof color === 'string' && /^#[\da-f]{6}$/i.test(color)).slice(0, 6)
        : [];
      const design: FloorDesign = {
        name,
        repo: normalizeRepo(launched.repo),
        brand: { name: text(brand.name, 40), tagline: text(brand.tagline, 100), colors },
        screens: launched.screens.slice(0, 24).map(title => text(title, 60)).filter(Boolean),
      };
      this.books.set(id, { design, until: at + NEW_MS });
    }
  }

  get(id: string): FloorDesign | undefined { return this.books.get(id)?.design; }
  newUntil(id: string): number { return this.books.get(id)?.until ?? 0; }
}

export const designBookView: ViewPieces['designBook'] = (ctx, floor) => floor && ctx.floorDesigns.get(floor.id);
