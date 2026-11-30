import { sameRepo } from '../../shared/floors.js';
import type { FloorDef } from '../building.js';
import type { Ctx } from '../office/context.js';

/** A fresh link labels a repository floor without changing its saved identity. */
export function floorTitle(ctx: Pick<Ctx, 'hq'>, floor: Pick<FloorDef, 'id' | 'name' | 'repo' | 'draft'>): string {
  const hq = ctx.hq, mac = hq?.mac;
  if (!mac || !floor.repo || floor.draft || hq.is(floor.id) || hq.studio?.is(floor.id)) return floor.name;
  const owner = mac.owner();
  if (!owner) return floor.name;
  // The registry's name is already the project's proper name; displayName (title) only overrides it.
  const project = mac.projects(owner)?.find(p => p.localState !== 'draft' && sameRepo(p.repo, floor.repo));
  return project ? project.title ?? project.name : floor.name;
}
