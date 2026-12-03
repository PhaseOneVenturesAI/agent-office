// The seek bar in the TV's window: where the video is, and jumping it somewhere else for everyone.
import { tvTime } from '../../../shared/tv';
import type { Net } from '../../net';
import { h } from '../../ui/dom';

/** How far the ⏪ and ⏩ buttons skip, in seconds. */
const SKIP = 10;

/**
 * A seek bar for `position()` (seconds in and the video's length), hidden while there's nothing to
 * seek in: no video, a shared screen over it, or a live stream. Call `refresh` to follow the video,
 * and `stop` once the window's closed.
 */
export function tvSeekBar(net: Net, position: () => { at: number; length: number } | null) {
  const back = h('button.btn', { type: 'button', title: `Back ${SKIP} seconds`, 'aria-label': `Back ${SKIP} seconds` }, `⏪ ${SKIP}s`);
  const fwd = h('button.btn', { type: 'button', title: `Forward ${SKIP} seconds`, 'aria-label': `Forward ${SKIP} seconds` }, `${SKIP}s ⏩`);
  const slider = h('input', { type: 'range', min: 0, max: 1, step: 1, 'aria-label': 'Where in the video' }) as HTMLInputElement;
  const time = h('span.tv-time');
  const el = h('div.tv-seek', { hidden: true }, back, slider, fwd, time);
  /** While you drag, the bar shows where you're dragging, not the video. */
  let dragging = false;

  const paint = (at: number, length: number) => {
    slider.max = String(Math.max(1, Math.floor(length)));
    slider.value = String(Math.min(Math.floor(at), Math.floor(length)));
    slider.style.setProperty('--fill', `${length > 0 ? Math.min(100, (at / length) * 100) : 0}%`);
    time.textContent = `${tvTime(Math.min(at, length))} / ${tvTime(length)}`;
  };
  const refresh = () => {
    const p = position();
    el.hidden = !p || p.length <= 0;
    if (p && p.length > 0 && !dragging) paint(p.at, p.length);
  };
  const seek = (at: number) => {
    const p = position();
    if (!p || p.length <= 0) return;
    const to = Math.max(0, Math.min(p.length, at));
    net.send({ t: 'tv.seek', at: to });
    paint(to, p.length);
  };

  slider.addEventListener('input', () => {
    dragging = true;
    const p = position();
    if (p) paint(Number(slider.value), p.length);
  });
  slider.addEventListener('change', () => {
    dragging = false;
    seek(Number(slider.value));
  });
  back.addEventListener('click', () => seek((position()?.at ?? 0) - SKIP));
  fwd.addEventListener('click', () => seek((position()?.at ?? 0) + SKIP));

  const timer = window.setInterval(refresh, 500);
  refresh();
  return { el, refresh, stop: () => window.clearInterval(timer) };
}
