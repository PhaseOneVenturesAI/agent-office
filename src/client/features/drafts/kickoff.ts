// Studio Open floor brings up the lights, lifts the covers and fades the draft boards.
import { openStudio } from '../../shared/studio/actions';
import type { Ctx } from '../../core/context';
import { store } from '../../state';
import { KICKOFF_CODE, LEAVE_MS, coverLift, lightLevel, panelsLeft } from './kickoff-model';
import { PODS } from './model';
import type { DraftScene } from './world';

interface KickoffDeps {
  scene: DraftScene;
  aimed(): unknown;
  shown(): boolean;
  draft(): { id: string; name: string; floor: string } | undefined;
  uncover(): void;
}

export function wireKickoff(ctx: Ctx, d: KickoffDeps) {
  const { scene } = d;
  let run: { floor: string; at: number } | undefined;
  let nextFloor: string | undefined;
  const done = new Set<string>();
  const elapsed = () => run ? performance.now() - run.at : Infinity;

  ctx.keys.add('activity', (e) => {
    if (e.code !== KICKOFF_CODE || e.repeat || !d.shown() || run || d.aimed() !== scene.table) return false;
    if (!store.drafts.here?.studio || !store.drafts.canKickoff) return false;
    openStudio(ctx.net, 'open');
    return true;
  });

  function start(floor: string) {
    const draft = d.draft();
    if (run || !draft || done.has(draft.id)) return;
    done.add(draft.id);
    run = { floor, at: performance.now() };
    scene.say('');
    scene.startKickoff();
    d.uncover();
    ctx.hint.invalidate();
  }

  ctx.messages.on('drafts.kicked', (m) => {
    const draft = d.draft();
    if (!d.shown() || !draft || draft.floor !== store.floor || draft.name !== m.name) return;
    if (m.floorId === store.floor) start(m.floorId);
    else nextFloor = m.floorId;
  });
  ctx.messages.on('floor.enter', () => {
    const arrived = store.floor;
    if (arrived && arrived === nextFloor && store.drafts.launched?.name === d.draft()?.name) start(arrived);
    nextFloor = undefined;
  });
  // The floor can receive its Design book state before the kickoff event.
  store.on('drafts', () => {
    const draft = d.draft();
    if (draft && d.shown() && !store.drafts.here && store.drafts.launched && store.floor === draft.floor) start(draft.floor);
  });

  return {
    kicked: (id: string) => done.has(id),
    changing: () => !!run,
    light: () => lightLevel(elapsed()),
    tick() {
      if (!run) return;
      const ms = elapsed();
      if (ms >= LEAVE_MS || store.floor !== run.floor || !ctx.inOffice() || ctx.upTop()) {
        run = undefined;
        scene.endKickoff();
        ctx.hint.invalidate();
        return;
      }
      for (const p of PODS) scene.liftCover(p.id, coverLift(ms, p));
      scene.fadeDraft(panelsLeft(ms));
    },
  };
}
