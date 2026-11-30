import { h, openModal } from '../../ui/dom';
import { studioTalk } from '../../shared/studio/actions';
import { defaultOwnerColor } from '../../../shared/personal-agents/appearance';
/**
 * Draft floors: a project before its kickoff, seen only by its owner. While you're on
 * one of your own drafts (store.drafts.here) the floor's lights are down, its desks are under sheets,
 * one lamp hangs over a studio table where the whiteboard stood, the north boards are Decisions, Plan
 * and Screens, the east wall has the Ideas board (over Services) and the Brand wall (over the TV), and your lead greets you at the doors and then waits by
 * the table. Everywhere else, and for everyone else, nothing here shows, collides or answers E: each
 * thing it hides or turns off is put back exactly as it was when you leave.
 */
import type { Ctx } from '../../core/context';
import { aside, hintTitle, key } from '../../core/hint';
import type { IdleAgent } from '../../core/stations';
import { store } from '../../state';
import { officeFill } from '../../world/sky';
import type { Collider, Interactable } from '../../world/types';
import { wireDraftCards } from './board-cards';
import { wireDesignBook } from './design';
import { wireKickoff } from './kickoff';
import { KICKOFF_KEY, kickoffOffer } from './kickoff-model';
import { LoftLights } from './loft-lights';
import { DIM, LEAD_SPOTS, PODS, STUDIO, STUDIO_PODS, greeting, leadName, walkedPast } from './model';
import { DraftScene } from './world';

// The kinds of thing you can use that this adds (see InteractKinds in world/types.ts).
declare module '../../world/types' {
  interface InteractKinds {
    studiotable: true;
    draftlead: true;
  }
}

export interface DraftsDeps {
  /** The office's lights, which the sky sets afresh each frame: a draft turns them down after it. */
  lights(): { intensity: number }[];
  /** The board agents waiting by their boards, hidden on a draft until kickoff. */
  idleAgents(): IdleAgent[];
  /** What you're aiming at: the studio table for K. */
  aimed(): unknown;
}

/** The office's things a draft turns off: the boards (Services too, under the Ideas board), the TV, the whiteboard, every desk in a pod and the board agents' kiosks. */
const PODDED = new Set(PODS.flatMap((p) => p.desks.map((d) => d.id)));
function draftTurnsOff(it: Interactable): boolean {
  if (it.kind === 'issues' || it.kind === 'queue' || it.kind === 'pulls' || it.kind === 'services' || it.kind === 'tv' || it.kind === 'whiteboard' || it.kind === 'station') return true;
  return it.kind === 'desk' && !!it.deskId && PODDED.has(it.deskId);
}

export function installDrafts(ctx: Ctx, deps: DraftsDeps) {
  const scene = new DraftScene();
  scene.group.visible = false;
  ctx.scene.add(scene.group);
  const { office } = ctx;

  /** What's turned off or put away while you're on the draft, to put back as it was. */
  let undo: (() => void)[] = [];
  let shown = false;
  /** The lead: at the doors, on its way to the table, or there. */
  let leadAt: 'greet' | 'walking' | 'table' = 'greet';
  let dim = 1;
  /** The draft that's up. */
  let shownFor = '';
  let hiddenMarkers: { visible: boolean }[] = [];

  /** The draft on the floor you're on, until it's kicked off (the office may still say it's one for a moment). */
  const here = () => {
    const h = store.drafts.here;
    return h && !kick.kicked(h.id) ? h : undefined;
  };
  /** The displayed draft, retained through its public-floor transition. */
  let up: { id: string; name: string; floor: string } | undefined;
  const active = () => (!!here() || kick.changing()) && ctx.inOffice() && !ctx.upTop();
  const lead = () => leadName(here());

  function show(on: boolean) {
    shown = on;
    scene.group.visible = on;
    if (!on) {
      up = undefined;
      for (const fn of undo.reverse()) fn();
      undo = [];
      hiddenMarkers = [];
      return;
    }
    const h = here()!;
    up = { id: h.id, name: h.name, floor: store.floor ?? h.id };
    leadAt = 'greet';
    placeLead(LEAD_SPOTS.greet);
    // Things to bump into: the whiteboard goes, the studio table comes.
    const cols: Collider[] = ctx.world().colliders;
    const wb = office.whiteboard;
    const gone = wb.colliders.filter((c) => cols.includes(c));
    for (const c of gone) cols.splice(cols.indexOf(c), 1);
    cols.push(...scene.colliders);
    undo.push(() => {
      for (const c of scene.colliders) if (cols.includes(c)) cols.splice(cols.indexOf(c), 1);
      cols.push(...gone);
    });
    wb.group.visible = false;
    undo.push(() => void (wb.group.visible = true));
    for (const it of office.interactables) {
      if (it.off || !draftTurnsOff(it)) continue;
      it.off = true;
      undo.push(() => void (it.off = false));
    }
    for (const pod of PODS) {
      for (const desk of pod.desks) {
        const view = office.desks.get(desk.id);
        if (!view) continue;
        hiddenMarkers.push(view.vacancy);
        for (const object of [view.group, view.vacancy]) {
          const was = object.visible;
          object.visible = false;
          undo.push(() => { object.visible = was; });
        }
      }
    }
    // The board agents wait at their kiosks with a card and an "Ask me" sign: all of it away until kickoff.
    for (const a of deps.idleAgents()) {
      if (a.model.root.visible) {
        a.model.root.visible = false;
        undo.push(() => void (a.model.root.visible = true));
      }
      for (const v of [a.view.vacancy, a.view.group]) {
        const was = v.visible;
        undo.push(() => void (v.visible = was));
        hiddenMarkers.push(v);
      }
    }
  }

  function sync() {
    const draft = here();
    if (!draft) return;
    if (shown) {
      const open = new Set(STUDIO_PODS.slice(0, draft.designers ?? 0));
      for (const pod of PODS) {
        scene.covers.get(pod.id)!.visible = !open.has(pod);
        for (const desk of pod.desks) {
          const view = office.desks.get(desk.id);
          if (view) view.group.visible = open.has(pod);
        }
      }
    }
    scene.setLead(draft.ownerColor ?? defaultOwnerColor(store.me.account?.name ?? ''),
      store.me.account?.name ?? 'Owner', draft.name);
    scene.boards.sync(draft.boards, draft.id);
    ctx.hint.invalidate();
  }

  function placeLead(at: { x: number; z: number; rotY: number }) {
    scene.lead.root.position.set(at.x, 0, at.z);
    scene.lead.root.rotation.y = at.rotY;
    scene.leadIt.x = at.x;
    scene.leadIt.z = at.z;
  }

  /** The lead greets you at the doors; once you've walked on past, it walks over to the table. */
  function moveLead(dt: number, t: number) {
    const draft = here();
    if (!draft) return;
    const p = ctx.player.pos;
    const r = scene.lead.root;
    let moving = false;
    if (leadAt === 'greet' && walkedPast(p.x, p.z)) leadAt = 'walking';
    if (leadAt === 'walking') {
      const to = LEAD_SPOTS.table;
      const dx = to.x - r.position.x;
      const dz = to.z - r.position.z;
      const d = Math.hypot(dx, dz);
      const step = Math.min(d, 1.5 * dt);
      if (d < 0.05) {
        leadAt = 'table';
        r.rotation.y = to.rotY;
      } else {
        r.position.x += (dx / d) * step;
        r.position.z += (dz / d) * step;
        r.rotation.y = Math.atan2(dx, dz);
        moving = true;
      }
      scene.leadIt.x = r.position.x;
      scene.leadIt.z = r.position.z;
    }
    if (!moving) {
      // Turned toward you while you're near, so it talks to you rather than the wall.
      const dx = p.x - r.position.x;
      const dz = p.z - r.position.z;
      if (Math.hypot(dx, dz) < 6) {
        const want = Math.atan2(dx, dz);
        const diff = Math.atan2(Math.sin(want - r.rotation.y), Math.cos(want - r.rotation.y));
        r.rotation.y += diff * (1 - Math.exp(-dt * 4));
      }
    }
    scene.say(leadAt === 'greet' ? draft.studio ? 'Hi Jonathan. What are we building?' : greeting(draft) : '');
    scene.lead.update(dt, t, moving, false);
  }

  store.on('drafts', sync);
  const kick = wireKickoff(ctx, {
    scene,
    aimed: deps.aimed,
    shown: () => shown,
    draft: () => up,
    // Every pod's desks out from under their covers as they fly (they're all back for good once the floor's itself).
    uncover: () => {
      for (const p of PODS) for (const d of p.desks) {
        const view = office.desks.get(d.id);
        if (view) view.group.visible = true;
      }
    },
  });
  wireDesignBook(ctx);
  wireDraftCards(ctx, { boards: scene.boards, shown: () => shown });
  const loft = new LoftLights(office.group, scene.group);
  ctx.usables.add({ usable: () => (shown && here() ? [scene.table, scene.leadIt] : []), pickable: () => scene.group });
  ctx.ticks.add('others', (f) => {
    kick.tick();
    const on = active();
    const h = here();
    // Straight from one draft to another: everything put back, then the new one's put up.
    if (shown && on && h && h.id !== shownFor) show(false);
    if (on !== shown) {
      show(on);
      shownFor = on ? h!.id : '';
      if (on) sync();
    }
    if (!shown) return;
    for (const v of hiddenMarkers) v.visible = false;
    if (!kick.changing()) moveLead(f.dt, f.t);
  });
  // After the sky (and the lamps indoors) have set the lights for this frame: turned down on a draft,
  // eased so stepping out of the elevator is a fade rather than a switch. Below in the garage, it's the garage's light.
  // The loft's lamps go down and up with it; while it's kicked off, the lights come up a row at a time.
  ctx.ticks.add('env', ({ dt }) => {
    const want = kick.changing() ? kick.light() : shown && ctx.player.pos.y > -1 ? DIM : 1;
    if (kick.changing()) dim = want;
    else dim += (want - dim) * (1 - Math.exp(-dt * 3));
    if (Math.abs(dim - want) < 0.002) dim = want;
    loft.set(dim);
    if (dim === 1) return;
    for (const l of deps.lights()) l.intensity *= dim;
    officeFill().multiplyScalar(dim);
  });

  const use = () => {
    const draft = here();
    if (!draft) return;
    if (draft.studio) studioTalk(ctx.net);
    else openModal(h('div.modal', { role: 'dialog' }, h('header', {}, h('h2', {}, 'Studio')), h('div.body', {}, 'This draft predates the Mac Studio; start a New project')));
  };

  ctx.interactions.define('studiotable', {
    reach: 3,
    hint: () => {
      const studio = here()?.studio;
      const offer = kick.changing() ? null : kickoffOffer({ here: here(), canKickoff: store.drafts.canKickoff });
      const controls = !offer ? [] : offer.can ? [key(KICKOFF_KEY, offer.label)] : [aside(offer.why)];
      return { k: `studio-${here()?.name}-${offer?.can}`, parts: [hintTitle('🛋️ Studio table'), aside(here()?.name ?? ''), key('E', studio ? 'Talk to Studio lead' : 'About this draft'), ...controls] };
    },
    use: (_it, k) => {
      if (k === 'E') use();
    },
  });

  ctx.interactions.define('draftlead', {
    reach: 3.5,
    hint: () => {
      const name = lead();
      const parts = [hintTitle(`💬 ${name}`)];
      return here()?.studio
        ? { k: `draftlead-${name}`, parts: [...parts, key('E', 'Talk to Studio lead')] }
        : { k: `draftlead-legacy-${name}`, parts: [...parts, aside('Start a New project to work in Studio')] };
    },
    use: (_it, k) => {
      if (k === 'E' && here()?.studio) use();
    },
  });

  return { scene, studio: STUDIO, active: () => shown };
}
