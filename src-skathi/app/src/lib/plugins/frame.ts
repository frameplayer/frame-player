/**
 * The sheet around a plugin's page, through the moments there is no page: a plugin that goes from one page to
 * another shows a spinner, or nothing, until its server answers, and a sheet that followed it would shrink,
 * take its first title back and open again for every film. So it keeps its width, its height and its title till
 * the next page stands in it.
 *
 * The height is kept as a minimum, and what is kept gives way to what the page does say: a plugin may stay busy
 * for as long as its list has more.
 *
 * Pure: `PluginSection.svelte` feeds it what is on screen, `Dialog.svelte` measures the height.
 */
import type { PageShape } from './ui/width';

/** What is on screen now. */
export interface Seen {
  shape: PageShape;
  /** Another one for another page (`PageSeen.key`). */
  key: string;
  title: string;
  back: string;
  /** The page begins with a wide picture, drawn to the sheet's edges (`PageSeen.art`). */
  art: boolean;
  busy: boolean;
  /** The player's own word stands in the page's place: it failed. */
  stopped: boolean;
  /** How wide the surface's last page was, for a sheet that opens on one drawn anew. */
  wide: boolean;
}

export interface Frame {
  /** A page has stood in it since the sheet opened: before that there is nothing to keep. */
  readonly begun: boolean;
  readonly wide: boolean;
  /** The plugin's; empty for the section's own. */
  readonly title: string;
  readonly back: string;
  /** The head has a picture right under it: as much room there as over its own content. */
  readonly art: boolean;
  /** Not 0 while the height is kept, and another number each time it is to be taken anew. */
  readonly held: number;
  /** Between two pages. */
  readonly waiting: boolean;
  /** How many pages came after such a wait. */
  readonly arrived: number;
  readonly key: string;
}

export const CLOSED: Frame = { begun: false, wide: false, title: '', back: '', art: false, held: 0, waiting: false, arrived: 0, key: '' };

/** The frame after `f` with this on screen. The same twice over changes nothing. */
export function frameOf(f: Frame, s: Seen): Frame {
  if (s.stopped) return { ...f, title: s.title, back: '', art: false, held: 0, waiting: false, key: '' };
  // Words alone are a page, unless the plugin says it is on its way: "Loading the library".
  if (s.shape === 'empty' || (s.busy && s.shape === 'words')) {
    if (!f.begun) return { ...f, wide: s.wide, title: s.title, waiting: true };
    return { ...f, title: s.title || f.title, held: f.waiting ? f.held : f.held + 1, waiting: true, key: '' };
  }
  return {
    begun: true,
    wide: s.shape === 'wide',
    // Busy over the page that stood: the next one is not there yet. Over another, its own word is the last.
    title: s.title || (s.busy && s.key === f.key ? f.title : ''),
    back: s.back,
    art: s.art,
    held: s.busy ? f.held || 1 : 0,
    waiting: false,
    arrived: f.begun && f.waiting ? f.arrived + 1 : f.arrived,
    key: s.key,
  };
}
