import { pitchPanel } from './shared/pitch/flow';
import { pitchAlerts } from './shared/pitch/alerts';
import { openTalk } from './shared/hq/talk';
import { store } from './state';
import type { Net } from './net';
import { h } from './ui/dom';
import { pitchImageUrl } from '../shared/protocol/pitch';
import { openPitchPiece, pitchStampLabel } from './shared/pitch/review';
/** Show the pitch available on this floor and open the shared review window. */
export function installLitePitch(net: Net) {
  const flow = pitchPanel(net);
  document.querySelector('.lite-main')!.prepend(flow.el);
  const alert = pitchAlerts(net);
  net.onMessage(m => { if (m.t === 'pitch.ready') alert(m); if (m.t === 'pitch.started') openTalk(net, m.leadId); });
  const section = h('section.pitch-list', { 'aria-label': 'Pitch' });
  flow.el.after(section);
  function paint() {
    const v = store.pitch; section.hidden = !v;
    if (!v) { section.replaceChildren(); return; }
    section.replaceChildren(h('h2', {}, `${v.pitch.department} pitch · ${v.pitch.status === 'ready' ? 'ready to pitch' : 'building'}`),
      h('p', {}, `${v.pitch.lead} · ${v.pitch.version}`), h('ul', {}, ...v.pitch.pieces.map(p => {
        const img = p.image ?? p.images[0];
        return h('li', {}, img ? h('img', { src: pitchImageUrl(v.publicationId, img.hash), alt: p.title }) : null,
          h('h3', {}, p.title), h('p', {}, p.notes.join('\n')), h('p.pitch-stamp', {}, pitchStampLabel(p.stamp, v.readOnly)),
          h('button.btn', { onclick: () => openPitchPiece({ send: m => net.send(m) }, p.id) }, 'Open / large view'),
          v.readOnly ? null : h('div.pitch-actions', {}, ...([['approve', 'Approve'], ['change', 'Change…'], ['drop', 'Drop']] as const).map(([verdict, label]) =>
            h('button.btn', { onclick: () => openPitchPiece({ send: m => net.send(m) }, p.id, 0, verdict) }, label))));
      })));
  }
  store.on('pitch', paint); store.on('floor', paint); paint();
}
