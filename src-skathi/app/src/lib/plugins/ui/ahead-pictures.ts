/** The one queue of pictures fetched ahead (`ahead.ts`), and what on screen holds it back. */
import { Ahead } from './ahead';

/**
 * Each is fetched by an image that stands in no page, kept here until it has loaded or failed or is given up: a plugin's page that
 * closes takes nothing under way with it, and no decoded picture is held once it is done.
 */
const images = new Set<HTMLImageElement>();

export const ahead = new Ahead(
  (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  (address, end) => {
    const img = new Image();
    images.add(img);
    img.onload = img.onerror = end;
    img.src = address;
    return () => {
      img.onload = img.onerror = null;
      images.delete(img);
    };
  },
);

/**
 * `{@attach loading(src)}` on a picture of the page: while it loads, nothing is fetched ahead (`busy`). Again for
 * each `src` the element is given; one already in (the gate's memory answered at once) holds nothing back.
 */
export function loading(src: string | null | undefined) {
  return (img: HTMLImageElement) => {
    if (!src || img.complete) return;
    ahead.busy(1);
    let open = true;
    const end = () => {
      if (!open) return;
      open = false;
      img.removeEventListener('load', end);
      img.removeEventListener('error', end);
      ahead.busy(-1);
    };
    img.addEventListener('load', end);
    img.addEventListener('error', end);
    return end;
  };
}
