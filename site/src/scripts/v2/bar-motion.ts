/*
  The setup mock's control bar on its way from one layout to another, as the
  app moves it (src-skathi/app/src/lib/bar-motion.ts on the v2 branch): the
  new layout is the bar's at once, and what is drawn travels to it from where
  it was. A button or a time by a transform of its own, a slider by its width
  as well (scaled, its knob would be an oval), the seek preview by the middle
  of its bottom edge. The panel's material is on the bar, whose box is not
  animated, so for the length of the move `.gp-plate` has it; the lens
  (lens.ts) follows the plate.

  A second choice half-way starts from what is on screen.
*/
const MS = 420
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'

type Kind = 'whole' | 'slider' | 'tip'
const PARTS: [string, Kind][] = [
  ['.gp-t0, .gp-t1, .gp-speed, .gp-c > svg, .gp-v > svg, .gp-end > svg', 'whole'],
  ['.gp-track, .gp-vol', 'slider'],
  ['.gp-pv', 'tip'],
]

const px = (v: number) => `${v.toFixed(2)}px`

function frames(kind: Kind, el: Element, a: DOMRect, b: DOMRect): Keyframe[] {
  if (kind === 'tip') return [{ transform: `translate(${px(a.x + a.width / 2 - b.x - b.width / 2)}, ${px(a.bottom - b.bottom)})` }, { transform: 'none' }]
  const dy = a.y + a.height / 2 - b.y - b.height / 2
  if (kind === 'slider') {
    /* Its margin gives back what its width takes, so no neighbour moves. */
    const m = parseFloat(getComputedStyle(el).marginRight) || 0
    return [
      { transform: `translate(${px(a.x - b.x)}, ${px(dy)})`, width: px(a.width), marginRight: px(m + b.width - a.width) },
      { transform: 'none', width: px(b.width), marginRight: px(m) },
    ]
  }
  const k = el.tagName === 'svg' ? a.width / b.width : 1
  return [{ transform: `translate(${px(a.x + a.width / 2 - b.x - b.width / 2)}, ${px(dy)}) scale(${k.toFixed(3)})` }, { transform: 'none' }]
}

/** Returns a function that makes a change of layout (`apply`) and moves the bar to it. */
export function barMotion(osc: HTMLElement, plate: HTMLElement) {
  let running: Animation[] = []

  const settle = () => {
    running = []
    /* The bar takes its material back in one step: its own transition would
       fade it in under the plate that has just gone. */
    osc.style.transition = 'none'
    delete osc.dataset.moving
    plate.removeAttribute('style')
    void osc.offsetWidth
    osc.style.transition = ''
  }

  return (apply: () => void) => {
    const parts = PARTS.flatMap(([sel, kind]) => [...osc.querySelectorAll(sel)].map((el) => [el, kind] as const))
    const from = parts.map(([el]) => el.getBoundingClientRect())
    const box = ('moving' in osc.dataset ? plate : osc).getBoundingClientRect()
    running.forEach((a) => a.cancel())
    if (running.length) settle()

    osc.style.transition = 'none'
    apply()
    const to = osc.getBoundingClientRect()
    const look = getComputedStyle(osc)
    /* Written out, since the bar drops it while the plate has it. */
    const material: Partial<CSSStyleDeclaration> = {
      background: look.backgroundColor, boxShadow: look.boxShadow, borderRadius: look.borderRadius,
      backdropFilter: look.backdropFilter, width: px(to.width), height: px(to.height),
    }
    osc.dataset.moving = ''
    Object.assign(plate.style, material)
    osc.style.transition = ''

    const ends = parts.map(([el]) => el.getBoundingClientRect())
    const timing = { duration: MS, easing: EASE }
    running = parts.flatMap(([el, kind], i) =>
      from[i].width && ends[i].width ? [el.animate(frames(kind, el, from[i], ends[i]), timing)] : [])
    const panel = plate.animate([
      { transform: `translate(${px(box.x - to.x)}, ${px(box.y - to.y)})`, width: px(box.width), height: px(box.height) },
      { transform: 'none', width: px(to.width), height: px(to.height) },
    ], timing)
    running.push(panel)
    panel.onfinish = settle
  }
}
