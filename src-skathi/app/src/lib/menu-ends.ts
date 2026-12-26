/**
 * A menu's two end rows: the row against the menu's top has the menu's corner less the inset on its
 * top corners, the one against the bottom on its bottom ones (`--row-r`, app.css). By where they
 * stand, not by their place among their siblings: a title, a separator or the scroll fade's element
 * can come first or last.
 *
 * `menuEnds`, an action on the box that holds the rows and scrolls, writes `data-end` = `top`,
 * `bottom` or `both`.
 */

export const MENU_ROWS = '.menu-item, .adj-row, .speedrow';

export interface RowBox {
  top: number;
  bottom: number;
}

/**
 * The first row if nothing but the inset is above it, the last if nothing but the inset is below
 * it. `start` and `end` are the content's edges inside the padding; `slack` is a fraction of a
 * pixel that layout may round away.
 */
export function endRows(rows: RowBox[], start: number, end: number, slack = 1): { top: number; bottom: number } {
  const n = rows.length;
  const top = n && rows[0].top - start <= slack ? 0 : -1;
  const bottom = n && end - rows[n - 1].bottom <= slack ? n - 1 : -1;
  return { top, bottom };
}

function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  return r.height > 0 && r.width > 0;
}

export function menuEnds(box: HTMLElement) {
  let raf = 0;
  const mark = () => {
    raf = 0;
    const cs = getComputedStyle(box);
    const outer = box.getBoundingClientRect();
    // A panel that opens with a scale is measured in its own pixels, not the screen's.
    const k = box.offsetHeight > 0 && outer.height > 0 ? outer.height / box.offsetHeight : 1;
    const border = parseFloat(cs.borderTopWidth) || 0;
    const start = parseFloat(cs.paddingTop) || 0;
    // Skathi's `scrollHeight` of a flex column that fits is a few px more than its `clientHeight`.
    const scrolls = box.scrollHeight > box.clientHeight + 2;
    const end = (scrolls ? box.scrollHeight : box.clientHeight) - (parseFloat(cs.paddingBottom) || 0);
    const rows = [...box.querySelectorAll<HTMLElement>(MENU_ROWS)].filter(visible);
    const boxes = rows.map((r) => {
      const b = r.getBoundingClientRect();
      // In the content, wherever the list is scrolled to.
      const at = (y: number) => (y - outer.top) / k - border + box.scrollTop;
      return { top: at(b.top), bottom: at(b.bottom) };
    });
    const ends = endRows(boxes, start, end);
    rows.forEach((r, i) => {
      const at = i === ends.top && i === ends.bottom ? 'both' : i === ends.top ? 'top' : i === ends.bottom ? 'bottom' : null;
      if (at) {
        if (r.getAttribute('data-end') !== at) r.setAttribute('data-end', at);
      } else if (r.hasAttribute('data-end')) r.removeAttribute('data-end');
    });
  };
  const later = () => {
    if (!raf) raf = requestAnimationFrame(mark);
  };
  mark();
  // Rows arrive after the panel, and the panel grows as it opens.
  const mo = new MutationObserver(later);
  mo.observe(box, { childList: true, subtree: true });
  const ro = new ResizeObserver(later);
  ro.observe(box);
  let frames = 0;
  const settle = () => {
    mark();
    if (++frames < 30) raf = requestAnimationFrame(settle);
    else raf = 0;
  };
  raf = requestAnimationFrame(settle);
  return {
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
      ro.disconnect();
    },
  };
}
