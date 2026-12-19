/**
 * A plugin's coloured icon and its colour, read strictly: the host checked the picture itself
 * (`src/plugins/icon.rs`), and here the text is held to a PNG's data URL before it becomes a picture of
 * the page, and the colour to six digits before it goes into a style.
 *
 * Pure but for `pictureUrl`, which makes an object URL.
 */

const PNG = 'data:image/png;base64,';
/** The host's `MAX_ICON`, bytes of PNG. */
const MAX_ICON = 32 * 1024;

/** The icon as a data URL, or null for anything that is not a PNG's. */
export function iconOf(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.startsWith(PNG)) return null;
  const size = raw.length - PNG.length;
  const bytes = (size / 4) * 3 - (raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0);
  return bytes <= MAX_ICON && size % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(raw.slice(PNG.length)) ? raw : null;
}

/** The icon of a catalog card, `{ mime, data }` as the host sends a picture. */
export function iconOfPicture(raw: unknown): string | null {
  const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  return p?.mime === 'image/png' && typeof p.data === 'string' ? iconOf(PNG + p.data) : null;
}

/** `#rrggbb` in lower case, or null. */
export const accentOf = (raw: unknown): string | null => (typeof raw === 'string' && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : null);

/** What an icon stands on: its plugin's colour, thin enough that the sheet under it shows. */
export function tintOf(accent: string | null): string | undefined {
  if (!accent) return undefined;
  const at = (i: number) => parseInt(accent.slice(i, i + 2), 16);
  return `rgba(${at(1)}, ${at(3)}, ${at(5)}, 0.18)`;
}

/** Base64 bytes as a picture of this page's own, for its caller to revoke; null where it cannot be one. */
export function pictureUrl(mime: string, data: string): string | null {
  if (typeof URL.createObjectURL !== 'function') return null;
  try {
    return URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: mime }));
  } catch {
    return null;
  }
}

/** `pictureUrl` of an icon (`iconOf`). */
export const iconUrl = (icon: string): string | null => pictureUrl('image/png', icon.slice(PNG.length));
