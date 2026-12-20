/// A hole in page content for a native layer under the page (`thumbs.liveBox`): a layer shows only where
/// the page paints nothing, so whatever the page paints over that box is cut there.
///
/// `clip-path` keeping everything around an element of `bw` by `bh` (its shadow too) but a rounded box at
/// `x, y`, in the element's own coordinates.
export function cutOut(x: number, y: number, w: number, h: number, radius: number, bw: number, bh: number): string {
  const m = 32; // past the drop shadow's reach on every side
  // The hole inside the outer box: a part of it outside would count as inside under `evenodd`. Nothing of
  // the element is drawn out there, so a corner cut off this way changes nothing that shows.
  const x0 = Math.max(x, -m);
  const y0 = Math.max(y, -m);
  w = Math.min(x + w, bw + m) - x0;
  h = Math.min(y + h, bh + m) - y0;
  x = x0;
  y = y0;
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const f = (n: number) => Math.round(n * 100) / 100;
  const outer = `M${-m} ${-m}H${f(bw + m)}V${f(bh + m)}H${-m}Z`;
  const hole =
    `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w)} ${f(y + r)}` +
    `V${f(y + h - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w - r)} ${f(y + h)}` +
    `H${f(x + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y + h - r)}` +
    `V${f(y + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)}Z`;
  return `path(evenodd, "${outer} ${hole}") border-box`;
}
