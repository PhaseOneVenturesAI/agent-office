import type { Ctx } from '../../core/context';
import { store } from '../../state';
import { openPitchPiece } from '../../shared/pitch/review';
/** Every project, including portfolio overflow, can select its own published pitch. */
export function selectMacPitch(ctx: Ctx, projectIndex: number, pieceId: string) {
  const pitch = store.hq?.pitches?.find(p => p.projectIndex === projectIndex);
  const floor = store.floor, account = store.me.account?.name;
  if (!pitch || store.hq?.floorId !== floor) return;
  const off = ctx.messages.on('pitch', m => {
    if (m.view?.publicationId !== pitch.publicationId || store.floor !== floor || store.me.account?.name !== account) return;
    off(); openPitchPiece({ send: m => ctx.net.send(m) }, pieceId);
  });
  setTimeout(off, 5000); ctx.net.send({ t: 'hq.pitch', projectIndex });
}
