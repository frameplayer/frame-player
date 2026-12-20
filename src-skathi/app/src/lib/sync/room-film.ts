/**
 * A plugin's film as a room was told of it, read from what another member's player sent: the relay passes
 * the content on unread, so every field is checked here, and nothing else reads them. Pure.
 */
import { cleanLine } from '../plugins/film';
import { referable } from '../plugins/sources';
import type { ContentRef, RoomFilm } from './protocol';

const ID = /^[a-z0-9][a-z0-9.-]{1,62}[a-z0-9]$/;
/** As long as a key or a source may be (`MAX_NAME`, `plugins/film.ts`). */
const MAX_NAME = 200;

const name = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_NAME && !/\p{Cc}/u.test(v) && referable(v);

/** The film, or null when the room is told nothing of it. */
export function roomFilmOf(ref: ContentRef | null): RoomFilm | null {
  const film: unknown = ref?.kind === 'hidden' ? ref.film : null;
  if (!film || typeof film !== 'object') return null;
  const { title, duration, by, open } = film as Record<string, unknown>;
  const o = (open && typeof open === 'object' ? open : {}) as Record<string, unknown>;
  const known = typeof o.plugin === 'string' && ID.test(o.plugin) && name(o.source) && name(o.key) && o.key !== '';
  return {
    title: cleanLine(title, 300),
    duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 0,
    by: cleanLine(by, 60),
    ...(known ? { open: { plugin: o.plugin as string, source: o.source as string, key: o.key as string } } : {}),
  };
}
