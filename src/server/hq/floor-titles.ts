import { sameRepo } from '../../shared/floors.js';
import type { FloorDef } from '../building.js';
import type { Ctx } from '../office/context.js';

/** A fresh link can label a repository floor without changing its saved identity. */
export function floorTitle(ctx: Pick<Ctx, 'hq'>, floor: Pick<FloorDef, 'id' | 'name' | 'repo' | 'draft'>): string {
  const hq = ctx.hq, mac = hq?.mac;
  if (!mac || !floor.repo || floor.draft || hq.is(floor.id) || hq.studio?.is(floor.id)) return floor.name;
  const owner = mac.owner();
  if (!owner) return floor.name;
  return mac.projects(owner)?.find(p => p.localState !== 'draft' && p.title && sameRepo(p.repo, floor.repo))?.title ?? floor.name;
}
