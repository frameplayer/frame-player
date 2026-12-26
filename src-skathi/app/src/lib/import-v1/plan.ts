/** What an import would bring, one number per switch, counted by the merge that runs (`merge.ts`). Pure. */
import { GROUPS, allowed, merge, takenBy, type Group, type Stored } from './merge';

/** The four groups of stored values, and the subtitle fonts (files). */
export const PICKS = [...GROUPS, 'fonts'] as const;
export type Pick = (typeof PICKS)[number];

export interface Files {
  fonts: number;
  fontBytes: number;
  options: number;
  apiKey: boolean;
}

export const NOTHING: Record<Pick, number> = { history: 0, tracks: 0, keys: 0, settings: 0, fonts: 0 };

export function planOf(theirs: Stored, files: Files, ours: (key: string) => string | null): Record<Pick, number> {
  const every: ReadonlySet<Group> = new Set(GROUPS);
  const result = merge(allowed(theirs, every), ours, every);
  return {
    // The titles and subtitle lists that come with positions and links are theirs, not more; with none of
    // either, they are still something to bring.
    history: (result.taken.positions ?? 0) + (result.taken.links ?? 0) || takenBy(result, 'history'),
    tracks: takenBy(result, 'tracks'),
    keys: takenBy(result, 'keys'),
    // mpv.conf's options and the viewer's own OpenSubtitles key are settings too.
    settings: takenBy(result, 'settings') + files.options + (files.apiKey ? 1 : 0),
    fonts: files.fonts,
  };
}

/** They are not moved by this import, and the screen says so. */
export function torrentsOf(theirs: Stored): number {
  try {
    const stored: unknown = JSON.parse(theirs['frameplayer.torrents'] ?? '{}');
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? Object.keys(stored).length : 0;
  } catch {
    return 0;
  }
}
