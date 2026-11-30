// Studio Open floor timing, its table hint, and the Design book and New badge left behind.
import { STUDIO_KICKOFF_MS, type DraftsState, type Launched } from '../../../shared/protocol/drafts';
import type { FloorInfo } from '../../../shared/protocol/floors';
import { FLOOR } from '../../../shared/layout';
import { DIM, PODS, clip, type Pod } from './model';

/** The key that kicks off at the studio table (E talks to the lead there). K: only the castle's herald has it, from the throne. */
export const KICKOFF_KEY = 'K';
export const KICKOFF_CODE = 'KeyK';
/** What the hint bar says when this office can't kick a draft off. */
export const NO_KICKOFF = 'Connect your Mac to open this floor';

/** What the studio table offers for kickoff: the key, or why not. Nothing off a draft of yours. */
export function kickoffOffer(d: Pick<DraftsState, 'here' | 'canKickoff'>): { can: true; label: string } | { can: false; why: string } | null {
  if (!d.here) return null;
  if (!d.here.studio) return { can: false, why: 'This draft predates the Mac Studio; start a New project' };
  return d.canKickoff ? { can: true, label: 'Open floor' } : { can: false, why: NO_KICKOFF };
}

// ---- The kickoff moment -----------------------------------------------------------------------------

/** The desk rows, front (by the elevator, north) to back: each lights in turn. */
export const DESK_ROWS: readonly number[] = [...new Set(PODS.flatMap((p) => p.desks.map((d) => d.z)))].sort((a, b) => a - b);
/** When each row starts coming on, and how long it takes: the last is fully on at about 3 s. */
export const ROW_STEP_MS = 750;
export const ROW_RAMP_MS = 650;
/** How long a cover takes to fly up and fade, and how far after its row it starts on the east side. */
export const COVER_MS = 1300;
export const COVER_STAGGER_MS = 150;
/** The draft's panels (the boards, the brand wall, the table's lamp) fade over this, then the floor's itself again. */
export const PANELS_FADE = { from: 3000, to: STUDIO_KICKOFF_MS } as const;
export const LEAVE_MS = PANELS_FADE.to;
const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** How far row `i` is on (0–1), `ms` after kickoff. */
export function rowLit(ms: number, i: number): number {
  return ease((ms - i * ROW_STEP_MS) / ROW_RAMP_MS);
}

/** How much of the floor's own light is on, `ms` after kickoff: from the draft's DIM up to all of it, a row at a time. */
export function lightLevel(ms: number): number {
  const n = DESK_ROWS.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += rowLit(ms, i);
  return DIM + (1 - DIM) * (n ? sum / n : 1);
}

/** When a pod's cover starts to fly: with the first of its rows to come on, the east pod a beat after the west. */
export function coverStart(p: Pod): number {
  const row = Math.min(...p.desks.map((d) => DESK_ROWS.indexOf(d.z)));
  return row * ROW_STEP_MS + (p.x > -6 ? COVER_STAGGER_MS : 0);
}

/** How far a pod's cover is through flying off (0 on the desks, 1 gone), `ms` after kickoff. */
export function coverLift(ms: number, p: Pod): number {
  return Math.max(0, Math.min(1, (ms - coverStart(p)) / COVER_MS));
}

/** How much of the draft's panels is left (1 all there, 0 gone), `ms` after kickoff. */
export function panelsLeft(ms: number): number {
  return 1 - ease((ms - PANELS_FADE.from) / (PANELS_FADE.to - PANELS_FADE.from));
}

// ---- What a kicked-off floor keeps ------------------------------------------------------------------

/** The Design book's panel: its title, the brand, and the approved screens (or what to say when there are none). */
export function designBook(l: Launched): { title: string; brand: string; tagline: string; colors: string[]; screens: string[]; empty: string } {
  return {
    title: `📘 Design · ${clip(l.name, 28)}`,
    brand: clip(l.brand.name || l.name, 40),
    tagline: clip(l.brand.tagline ?? '', 100),
    colors: l.brand.colors.slice(0, 6),
    screens: l.screens.map((s) => clip(s, 60)).filter(Boolean),
    empty: 'No screens were approved before kickoff.',
  };
}

/** What the framed poster by the elevator shows. */
export function posterOf(l: Launched): { name: string; tagline: string; colors: string[] } {
  return { name: clip(l.brand.name || l.name, 22), tagline: clip(l.brand.tagline ?? '', 60), colors: l.brand.colors.slice(0, 6) };
}

/** Whether a floor wears the "New" badge in the elevator (it's kicked off recently, and not one of your drafts). */
export function wearsNew(f: Pick<FloorInfo, 'isNew' | 'draft'>): boolean {
  return f.isNew === true && f.draft !== true;
}
