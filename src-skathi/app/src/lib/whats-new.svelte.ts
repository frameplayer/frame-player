/**
 * "What's new" after an update: the first start of a new version says so once, and the home screen's announcement
 * place (`NewsBadge`) offers the notes until they are opened.
 *
 * The notes are the installed package's own (`$host/updater` `installedNotes`), so they need no network. A copy
 * that kept no last-seen version says nothing unless Velopack restarted it into this one.
 */

import { installedNotes } from '$host/updater';

import { t } from './i18n.svelte';
import { REPO_URL } from './links';
import { showOsd } from './osd.svelte';
import { parseReleaseNotes, type ReleaseNotes } from './release-notes';

export const LAST_SEEN_KEY = 'frameplayer.last-seen-version';

export function justUpdated(stored: string | null, current: string | null, restarted: boolean): boolean {
  if (!current) return false;
  if (stored) return stored !== current;
  return restarted;
}

export function releaseUrl(version: string): string {
  return `${REPO_URL}/releases/tag/v${version}`;
}

class WhatsNew {
  /// The version just updated to, or null: nothing to announce.
  version = $state<string | null>(null);
  notes = $state.raw<ReleaseNotes | null>(null);
  open = $state(false);
  /// Opened once in this run: the announcement goes.
  seen = $state(false);
}

export const whatsNew = new WhatsNew();

function read(): string | null {
  try {
    return localStorage.getItem(LAST_SEEN_KEY);
  } catch {
    return null;
  }
}

function write(version: string) {
  try {
    localStorage.setItem(LAST_SEEN_KEY, version);
  } catch {
    // Said again next time; harmless.
  }
}

/** Once at the start (boot.ts). */
export async function initWhatsNew() {
  let mine;
  try {
    mine = await installedNotes();
  } catch {
    return;
  }
  const current = mine.version;
  if (!current) return;
  const updated = justUpdated(read(), current, mine.restarted);
  write(current);
  if (!updated) return;
  whatsNew.notes = parseReleaseNotes(mine.notes);
  whatsNew.version = current;
  showOsd(t('whatsnew.osd', { version: current }));
}

export function openWhatsNew() {
  whatsNew.open = true;
  whatsNew.seen = true;
}

export function closeWhatsNew() {
  whatsNew.open = false;
}

export function whatsNewBadge(): { tag: string; text: string; onclick: () => void } | undefined {
  if (!whatsNew.version || whatsNew.seen) return undefined;
  return { tag: t('whatsnew.tag'), text: t('whatsnew.badge', { version: whatsNew.version }), onclick: openWhatsNew };
}
