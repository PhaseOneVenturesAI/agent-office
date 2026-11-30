import { store } from '../../state';
import { h, openModal } from '../../ui/dom';
import { portfolioElement, projectElement, leadNeeds } from './needs';
/** The same server-filtered HQ observations, with no 3D imports or notifications. */
export function installLiteHQ() {
  const button = document.getElementById('btn-hq');
  if (!button) return;
  const leads = () => store.hq?.leads ?? (store.leadTalk?.mine ? store.leadTalk.leads : []);
  const render = () => {
    button.classList.toggle('hidden', !store.hq && !leads().length);
    const count = leads().reduce((n, l) => n + (l.needs?.open ?? (l.needsYou ? 1 : 0)), 0);
    button.textContent = `HQ${count ? ` · ✋ ${count} need you` : ''}`;
  };
  button.addEventListener('click', () => {
    const body = h('div.body');
    const paint = () => {
      const view = store.hq;
      body.replaceChildren(...(view ? view.projects.map(p => {
        const section = projectElement(p);
        section.firstElementChild?.after(portfolioElement(p, view.leads));
        return section;
      }) : leads().map(l => h('section', {}, h('h3', {}, `${l.projectTitle ?? l.project} · ${l.title}`), leadNeeds(l)))));
    };
    const off = [store.on('hq', paint), store.on('leadTalk', paint), store.on('floor', paint)]; paint();
    openModal(h('div.modal', { role: 'dialog', 'aria-label': 'HQ live' }, h('header', {}, h('h2', {}, 'HQ')), body), { onClose: () => off.forEach(f => f()) });
  });
  store.on('hq', render); store.on('leadTalk', render); store.on('floor', render); render();
}
