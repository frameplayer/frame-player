/**
 * The card a plugin is shown by before it is installed (`PluginCard.svelte`): its name, its description,
 * its author, its icon or glyph, what it reaches. One shape for two sources, so the two questions look alike:
 *
 * - **the signed catalog index** (`cardOfIndex`), for the first question of a `?catalog=<id>` link,
 *   before anything is downloaded. The words are the package's own (the catalog's check holds the
 *   entry to them), the pictures are the site's, checked by their hashes by the host (`plugins/index.rs`);
 * - **a package** (`cardOfPackage`), on the consent sheet, from the manifest the host read.
 *
 * A `?url=` link has no card before the press: what a link says of itself (a name in the address, a
 * page around it) is anybody's to write, so its question shows only the host it downloads from.
 *
 * Pure.
 */
import { cleanLine } from './film';
import { accentOf, iconOf, iconOfPicture } from './look';
import type { Locales, Manifest } from './types';
import { validGlyph } from './ui/schema';
import { pluginDescription, pluginName } from './words';

/** The catalog's categories (plugins/README.md). */
export const CATEGORIES = ['own-server', 'official-api', 'public-domain', 'open-licence', 'tool'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface PluginCard {
  id: string;
  version: string;
  name: string;
  description: string;
  author: string | null;
  /** Path data, held to path data again here. */
  glyph: string | null;
  /** The coloured icon, a PNG as a data URL. */
  icon: string | null;
  /** `#rrggbb`: what the icon stands on is tinted with it. */
  accent: string | null;
  category: Category | null;
  hosts: string[];
  /** What the player alone loads from: films, subtitles, pictures. */
  mediaHosts: string[];
  userHosts: boolean;
  /** The author's picture, `{mime, data}` as the host sent it; the component makes it a picture. */
  avatar: { mime: 'image/png' | 'image/webp'; data: string } | null;
  /**
   * The signed release this card shows (the index entry's package address and hash), which a press on it
   * is bound to: the download is of these files or of nothing. Null on a package's card.
   */
  release: { package: string; hash: string } | null;
}

const MAX_HOSTS = 64;
const hostList = (v: unknown): string[] => (Array.isArray(v) ? v : []).map((h) => text(h, 260)).filter(Boolean).slice(0, MAX_HOSTS);

const text = (v: unknown, max: number): string => (typeof v === 'string' ? cleanLine(v, max) : '');
const glyphOf = (v: unknown): string | null => (validGlyph(v) ? v : null);

/** The viewer's language, then English, then any. */
function inLanguage(words: unknown, locale: string): string {
  if (!words || typeof words !== 'object' || Array.isArray(words)) return '';
  const all = words as Record<string, unknown>;
  const own = (k: string) => (Object.prototype.hasOwnProperty.call(all, k) && typeof all[k] === 'string' ? (all[k] as string) : '');
  return own(locale) || own('en') || Object.values(all).find((v): v is string => typeof v === 'string') || '';
}

/** What the host's `catalogCard` answered, or null when it is not a card. */
export function cardOfIndex(raw: unknown, locale: string): PluginCard | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = text(r.id, 200);
  if (!id) return null;
  const avatar = r.avatar && typeof r.avatar === 'object' ? (r.avatar as Record<string, unknown>) : null;
  const mime = avatar?.mime === 'image/png' || avatar?.mime === 'image/webp' ? avatar.mime : null;
  return {
    id,
    version: text(r.version, 40),
    name: text(inLanguage(r.names, locale), 60) || text(r.name, 60) || id,
    description: text(inLanguage(r.description, locale), 300),
    author: text(r.author, 80) || null,
    glyph: glyphOf(r.glyph),
    icon: iconOfPicture(r.icon),
    accent: accentOf(r.accent),
    category: CATEGORIES.includes(r.category as Category) ? (r.category as Category) : null,
    hosts: hostList(r.hosts),
    mediaHosts: hostList(r.mediaHosts),
    userHosts: r.userHosts === true,
    avatar: mime && typeof avatar?.data === 'string' && /^[A-Za-z0-9+/=]+$/.test(avatar.data) ? { mime, data: avatar.data } : null,
    release: typeof r.package === 'string' && typeof r.hash === 'string' && r.package && r.hash ? { package: r.package, hash: r.hash } : null,
  };
}

/**
 * A package's card, from what the host read of it. The catalog's category and the author's picture are the index's
 * (`from`), given only when the host found these very files there.
 */
export function cardOfPackage(pack: { manifest: Manifest; locales: Locales }, locale: string, from: Pick<PluginCard, 'category' | 'avatar'> | null = null): PluginCard {
  const m = pack.manifest;
  return {
    id: m.id,
    version: m.version,
    name: pluginName(pack, locale),
    description: pluginDescription(pack, locale),
    author: m.author ?? null,
    glyph: glyphOf(m.glyph),
    icon: iconOf(m.icon),
    accent: accentOf(m.accent),
    category: from?.category ?? null,
    hosts: [...m.hosts],
    mediaHosts: [...(m.mediaHosts ?? [])],
    userHosts: m.userHosts === true,
    avatar: from?.avatar ?? null,
    release: null,
  };
}
