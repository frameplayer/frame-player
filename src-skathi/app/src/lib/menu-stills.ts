/**
 * Asks for the pictures of the rows a list is showing, as it opens and as it is scrolled: a chapter
 * list can hold fifty.
 */

import { wantStills, type Wanted } from './stills.svelte';

export function stillsInView(panel: HTMLElement): () => void {
  const box = panel.querySelector<HTMLElement>('.menu-body') ?? panel;
  let raf = 0;
  const ask = () => {
    raf = 0;
    const view = box.getBoundingClientRect();
    const wanted: Wanted[] = [];
    for (const el of box.querySelectorAll<HTMLElement>('[data-still]')) {
      const r = el.getBoundingClientRect();
      // A row beyond either edge too: a scroll shows it next.
      if (r.bottom < view.top - r.height || r.top > view.bottom + r.height) continue;
      wanted.push({ path: el.dataset.stillPath ?? '', pos: Number(el.dataset.still) });
    }
    wantStills(wanted);
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(ask);
  };
  const first = requestAnimationFrame(schedule);
  box.addEventListener('scroll', schedule, { passive: true });
  return () => {
    cancelAnimationFrame(first);
    if (raf) cancelAnimationFrame(raf);
    box.removeEventListener('scroll', schedule);
    wantStills([]);
  };
}
