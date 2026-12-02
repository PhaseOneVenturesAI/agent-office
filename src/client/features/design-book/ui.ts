import './ui.css';
import type { FloorDesign } from '../../../shared/protocol/design-book';
import { clip, h, openModal } from '../../ui/dom';

export function openDesignBook(design: FloorDesign) {
  const title = `📘 Design · ${clip(design.name, 28)}`;
  const brand = clip(design.brand.name || design.name, 40);
  const tagline = design.brand.tagline;
  const swatches = design.brand.colors.map((c) => h('li.db-swatch', {}, h('span.db-chip', { style: `background:${c}`, 'aria-hidden': 'true' }), h('code', {}, c.toUpperCase())));
  const screens = design.screens.length ? h('ol.db-screens', {}, ...design.screens.map((s) => h('li', {}, h('span.db-check', { 'aria-hidden': 'true' }, '✓'), h('span', {}, s)))) : h('p.db-empty', {}, 'No screens were approved before kickoff.');
  const panel = h(
    'div.modal.design-book',
    { role: 'dialog', 'aria-label': title },
    h('header', {}, h('h2', {}, title)),
    h(
      'div.body',
      {},
      h('section.db-brand', {}, h('h3', {}, brand), tagline ? h('p.db-tagline', {}, tagline) : null, swatches.length ? h('ul.db-swatches', {}, ...swatches) : null),
      h('h4', {}, `Approved screens${design.screens.length ? ` · ${design.screens.length}` : ''}`),
      screens,
      design.repo ? h('p.db-repo', {}, `In ${design.repo}`) : null,
    ),
  );
  openModal(panel, { doing: '📘 reading the Design book', reading: true });
}
