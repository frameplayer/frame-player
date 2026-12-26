/**
 * Where a plugin draws: a place on the page (its section, its search, its settings) and the part of the
 * isolate that fills it.
 *
 * A surface outlives the isolate that draws it: when the plugin starts again, the same surface is mounted
 * anew at the same place. Its element is made here and only lent to a component, so a section that steps
 * aside for a film keeps its page as it was. Settings stand among other rows, so there the last drawing
 * stays, deaf, until the new isolate has drawn its own (`keepsLast`): a placeholder would make the page
 * shorter and its scroll jump.
 *
 * A plugin that names another's surface is not heard. What is drawn is checked by the decoder (`ui/`); here
 * only the envelope is.
 */
import { locale, t } from '$lib/i18n.svelte';

import { cleanLine } from './film';
import { accessOf } from './grants';
import { logLine } from './log';
import { playerLoads } from './origin';
import { manager, mayRun, noteGesture, onPluginMessage, onPluginReady, pictureAt, pluginById } from './runtime.svelte';
import { seam, type SurfaceEvent, type SurfaceView } from './seam';
import { PluginEndedError, type Session } from './session';
import type { PageSeen } from './ui/surface.svelte';
import { pluginName } from './words';

export interface Target {
  kind: 'section' | 'settings' | 'search';
  id?: string;
  route?: string;
  query?: string;
}

/** The viewer's own hand, unlike a list that came near its end or a letter typed. */
const PRESSES = new Set(['press', 'play', 'submit', 'change', 'select', 'click', 'more', 'back', 'action', 'menu']);

let last = 0;

export class Surface {
  readonly n = ++last;
  /** Lent to whoever shows it. */
  readonly el: HTMLElement;
  /** What the plugin calls the page it shows. */
  title = $state('');
  busy = $state(false);
  /** In the plugin's or the player's words. */
  error = $state('');
  drawn = $state(false);
  /** As the sheet around it needs to know it (`frame.ts`); null before the first batch of an isolate. */
  page = $state.raw<PageSeen | null>(null);
  /** Its last page needed the catalog's width. Kept over a new isolate's start, so that a page drawn again
   *  does not change its sheet. */
  wide = $state(false);
  /** How many times another title's page came in place of what stood. */
  turns = $state(0);
  /** Its first batch said how wide it is: till then the sheet is not shown at a width it may leave at once. */
  shaped = $state(false);
  session: Session | null = null;
  view: SurfaceView | null = null;
  /** The box `view` is mounted in, inside `el`: one per isolate. */
  box: HTMLElement | null = null;
  /** The last isolate's drawing, shown deaf while the new one has drawn nothing (`keepsLast`). */
  last: { view: SurfaceView; box: HTMLElement } | null = null;
  closed = false;

  constructor(
    readonly plugin: string,
    readonly target: Target,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'plugin-surface';
  }
}

const surfaces = new Map<number, Surface>();

/** Starts the plugin if it is not running. */
export function openSurface(plugin: string, target: Target): Surface {
  const surface = new Surface(plugin, target);
  surfaces.set(surface.n, surface);
  manager.hold(plugin, 'surface');
  manager.ensure(plugin).then(
    (session) => draw(surface, session),
    // The plugin's own state is shown where the surface would be.
    () => {},
  );
  return surface;
}

const hasHead = (target: Target): boolean => target.kind !== 'settings';

/** A section's sheet needs none of it: it holds its own height (`frameOf`). */
const keepsLast = (target: Target): boolean => target.kind === 'settings';

function draw(surface: Surface, session: Session): void {
  if (surface.closed || surface.session === session || session.end) return;
  surface.session = session;
  const keep = keepsLast(surface.target) && surface.drawn && !surface.error && (!!surface.last || (!!surface.view && !!surface.box));
  if (keep && surface.last) {
    // Another isolate before the last one drew: what is kept stays.
    destroy(surface.view);
    surface.box?.remove();
  } else if (keep) {
    surface.last = { view: surface.view!, box: surface.box! };
    // Its events are dropped by `post` already (another session). `hold` keeps the pointer and the keys off
    // it: Skathi reflects `inert` and enforces nothing of it.
    surface.box!.inert = true;
    surface.box!.setAttribute('aria-hidden', 'true');
    surface.view!.hold?.();
  } else {
    clear(surface);
  }
  surface.view = null;
  surface.box = null;
  surface.title = '';
  surface.busy = false;
  surface.error = '';
  surface.drawn = keep;
  surface.page = null;
  if (!seam.mountSurface) {
    surface.error = t('plugin.no_drawing');
    return;
  }
  const { plugin } = surface;
  const named = pluginById(plugin);
  const box = document.createElement('div');
  box.className = 'plugin-surface-page';
  // Out of sight while the last drawing stands for it (`shown`).
  if (keep) box.style.display = 'none';
  surface.el.appendChild(box);
  surface.box = box;
  surface.view = seam.mountSurface(box, surface.n, {
    plugin: { id: plugin, name: named ? pluginName(named, locale()) : plugin },
    // A drawing kept from the last isolate names nodes the new one never made.
    post: (event) => surface.session === session && post(surface, event),
    allowedImage: (url) => {
      const record = pluginById(plugin);
      return !!record && playerLoads(accessOf(record), url) !== null;
    },
    pictureAt: (url) => pictureAt(plugin, url),
    headed: hasHead(surface.target),
    onpage: (page) => {
      if (surface.session !== session) return;
      surface.page = page;
      if (page.shape !== 'empty') surface.wide = page.shape === 'wide';
      surface.shaped = true;
    },
    onturn: () => {
      if (surface.session === session) surface.turns++;
    },
    onstop: (fault, detail) => {
      if (surface.session === session) fail(surface, new Error(`what it drew could not be read (${fault}): ${detail}`));
    },
  });
  session.call('fpMount', [surface.n, { ...surface.target }]).then(
    () => {
      // A page with nothing on it sends nothing: it is empty, not on its way.
      if (surface.session === session && !surface.error) shown(surface);
    },
    (e) => {
      if (surface.session !== session) return;
      if (e instanceof PluginEndedError) {
        // An end is told by the plugin's state. After a restart the next isolate draws in its place; a plugin
        // that may not run any more has nothing coming, and its kept drawing goes.
        const record = pluginById(surface.plugin);
        if (surface.last && !(record && mayRun(record))) {
          clear(surface);
          surface.drawn = false;
        }
        return;
      }
      fail(surface, e);
    },
  );
}

function destroy(view: SurfaceView | null | undefined): void {
  try {
    view?.destroy();
  } catch (e) {
    console.warn('[plugins] a surface did not go cleanly:', e);
  }
}

function clear(surface: Surface): void {
  dropLast(surface);
  destroy(surface.view);
  surface.view = null;
  surface.box = null;
  surface.el.replaceChildren();
}

function dropLast(surface: Surface): void {
  const last = surface.last;
  surface.last = null;
  if (last) {
    destroy(last.view);
    last.box.remove();
  }
  if (surface.box) surface.box.style.display = '';
}

function shown(surface: Surface): void {
  const was = !!surface.last;
  dropLast(surface);
  // It was laid out hidden, at no width: what follows the view (a list of cards) is measured anew.
  if (was) surface.view?.moved();
  surface.drawn = true;
}

function fail(surface: Surface, e: unknown): void {
  const said = cleanLine(e instanceof Error ? e.message : String(e), 300);
  logLine(surface.plugin, 'error', said);
  dropLast(surface);
  surface.error = said || t('plugin.failed');
}

function post(surface: Surface, event: SurfaceEvent): void {
  if (surface.closed || !surface.session) return;
  if (PRESSES.has(event.e)) noteGesture(surface.plugin);
  surface.session.post({ ...event, t: 'ev', s: surface.n });
}

/** Escape, or the button in the sheet's head (`pressed`): the plugin's own way back. False when there is none to take. */
export function goBackIn(surface: Surface, pressed = false): boolean {
  if (surface.closed || surface.error || !surface.session || surface.session.end) return false;
  return surface.view?.back(pressed) ?? false;
}

/** The viewer's "Try again" after the plugin's own failure. */
export function redraw(surface: Surface): void {
  const session = surface.session;
  surface.session = null;
  noteGesture(surface.plugin);
  if (session && !session.end) {
    // The plugin refuses a second mount of one number.
    void session
      .call('fpUnmount', [surface.n])
      .catch(() => {})
      .then(() => draw(surface, session));
    return;
  }
  manager.ensure(surface.plugin).then((s) => draw(surface, s), () => {});
}

export function closeSurface(surface: Surface): void {
  if (surface.closed) return;
  surface.closed = true;
  surfaces.delete(surface.n);
  const session = surface.session;
  surface.session = null;
  clear(surface);
  if (session && !session.end) void session.call('fpUnmount', [surface.n]).catch(() => {});
  manager.release(surface.plugin, 'surface');
}

export function initPluginSurfaces(): void {
  onPluginReady((id, session) => {
    for (const surface of surfaces.values()) if (surface.plugin === id) draw(surface, session);
  });
  onPluginMessage((id, message) => {
    const surface = typeof message.s === 'number' ? surfaces.get(message.s) : undefined;
    if (!surface || surface.plugin !== id || surface.session !== manager.live(id)) return;
    switch (message.t) {
      case 'ops':
        if (!surface.view || surface.error) return;
        try {
          surface.view.apply(message.b);
          if (!surface.error) shown(surface);
        } catch (e) {
          fail(surface, e);
        }
        break;
      case 'title':
        surface.title = cleanLine(message.title, 100);
        break;
      case 'busy':
        surface.busy = message.busy === true;
        break;
      case 'error':
        // An error of a handler leaves what is drawn standing; only a page that could not be drawn is
        // replaced.
        if (message.fatal === true) {
          dropLast(surface);
          surface.error = cleanLine(message.message, 300) || t('plugin.failed');
        }
        break;
    }
  });
}
