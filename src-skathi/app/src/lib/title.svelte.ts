/**
 * The name of what is playing: the title bar's text, the slide that carries it through a playlist step, and the
 * window's own title (the Dock, the window menu, the taskbar). The bar's text is driven by hand by the mpv bridge
 * and the start screen, not by `displayTitle`.
 */

import { untrack } from 'svelte';

import { mainWindow } from '$host/window';

import { APP_NAME } from './app-name';
import { demo } from './demo.svelte';
import { t } from './i18n.svelte';
import { opening } from './open.svelte';
import { player } from './player.svelte';

class Title {
  /// mpv's own title when it has one (`ownTitle`), then the name the site gave us (`resolvedTitle`), then the
  /// tidied file name, which for a link is a video id. What a television is told is its own rule, with the private
  /// roots': `receiverTitle` (cast/session.ts). Onboarding's demo plays nobody's file.
  displayTitle = $derived(
    demo.on
      ? t('onb.window_title')
      : player.ownTitle
        ? player.displayTitle
        : (opening.resolvedTitle ?? player.displayTitle),
  );
  // Driven by hand: the text only changes inside the slide.
  barTitleText = $state('');
  // Slide phases: out (leaving) / prep (starting pose of the new one) / ''
  titleSlide = $state('');
  slideDir: 'next' | 'prev' = 'next';
  /// The playlist moved, so the next title change is a step through it rather than a file being opened.
  playlistStepped = false;
  /// Previous playlist position: the slide's direction comes from it, and the mirror is already the new value by
  /// then.
  lastPlaylistPos = 0;
  /// Which file the bar's text was last written for: its path and mpv's `filename`, both, because the two arrive as
  /// separate events in either order.
  barTitleOf: string | null = null;
}

export const title = new Title();

let slideTimer: ReturnType<typeof setTimeout> | undefined;

/// The title slide says "the playlist moved". Opening a file is not that, so it only runs when the playlist
/// actually stepped and there is an old name on screen to replace.
export function slideTitle() {
  clearTimeout(slideTimer);
  if (!title.playlistStepped || !title.barTitleText) {
    title.playlistStepped = false;
    title.titleSlide = '';
    writeBar();
    return;
  }
  title.playlistStepped = false;
  const dir = title.slideDir;
  title.titleSlide = dir === 'next' ? 'out-next' : 'out-prev';
  slideTimer = setTimeout(() => {
    writeBar();
    title.titleSlide = dir === 'next' ? 'prep-next' : 'prep-prev';
    requestAnimationFrame(() => {
      requestAnimationFrame(() => (title.titleSlide = ''));
    });
  }, 260);
}

function fileKey(): string {
  return `${player.filePath ?? ''}\n${player.filename ?? ''}`;
}

function writeBar() {
  title.barTitleText = title.displayTitle;
  title.barTitleOf = fileKey();
}

/// A better name for the file already in the bar: a link's title arrives seconds after the file opened
/// (`resolveTitleIfMissing`), while `slideTitle` runs once per file.
///
/// Set in place, never slid, and only for the file the bar already names: during a step or a slide, writing here
/// would show the next file's name early, and `slideTitle` reads `displayTitle` itself.
export function followTitle() {
  if (demo.on || !title.barTitleText || title.playlistStepped) return;
  if (title.titleSlide.startsWith('out') || title.barTitleOf !== fileKey()) return;
  title.barTitleText = title.displayTitle;
}

/// The playlist position moved but the file did not (an entry dragged or removed). `playlistStepped` was set on the
/// chance of a step, and nothing else would clear it. Only while the bar still names the playing file: in a real
/// step it names the one leaving.
export function playlistReordered() {
  if (!title.playlistStepped || title.barTitleOf !== fileKey()) return;
  title.playlistStepped = false;
  followTitle();
}

/// Debounced: opening a file changes the title two or three times in quick succession, and each one is a native
/// title-bar relayout on the main thread.
let titleTimer: ReturnType<typeof setTimeout> | undefined;

/// Call during a component's initialization: the `$effect` rule in docs/rules/frontend.md.
export function initWindowTitle() {
  $effect(() => {
    // Onboarding's demo: the setup's own name, which already has the product's in it.
    const next = demo.on
      ? t('onb.window_title')
      : player.hasFile
        ? `${title.displayTitle} — ${APP_NAME}`
        : APP_NAME;
    // The bar's own copy follows files and not the language, which the setup is where to choose.
    if (demo.on) title.barTitleText = next;
    // Tracks `displayTitle` (read above); what `followTitle` checks is no reason to run again.
    else untrack(followTitle);
    clearTimeout(titleTimer);
    titleTimer = setTimeout(() => {
      void mainWindow.setTitle(next).catch(() => {});
    }, 250);
  });
}

export function clearTitleTimer() {
  clearTimeout(titleTimer);
}
