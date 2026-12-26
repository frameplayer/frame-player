/**
 * How the interface behaves around a fullscreen change, as the host decides it. A host that moves the picture
 * through the transition itself turns `hushChrome` on: the bars go before the transition starts and stay away until
 * the viewer raises them (`chrome.hushed`).
 *
 * A leaf with no imports: `chrome.svelte.ts` reads it and the host's own code writes it, which would be a cycle.
 */
export const windowTransition: {
  hushChrome: boolean;
  /// How long after the transition starts a pointer report is not taken for
  /// activity: the window changing under a resting pointer reports a move.
  graceMs: number;
  /// Called before the bars are sent away: the host's chance to take the interface off at once, without the bars'
  /// fade.
  begin: (() => void) | null;
  /// The host owns the fullscreen transition: it runs one at a time and goes on to the last request that came
  /// meanwhile; until then `isFullscreen()` answers the state it is heading to. The page then flips its state and
  /// asks at once, without its own veil.
  queued: boolean;
  /// macOS: tells the host which kind of fullscreen the next way in is, a Space of its own or over the screen in
  /// the Space the window is in (`windowPrefs.fsSpace`). Null on a host with one kind only: the setting is then not
  /// shown.
  fsSpace: ((on: boolean) => void) | null;
  /// Resolves when the fullscreen change last asked for is over: the window at rest at its new size and whatever
  /// `begin` took off the screen back. The bars that return by themselves (`barsReturn`) wait for it. Null:
  /// `graceMs` after the request stands in.
  settled: (() => Promise<void>) | null;
} = { hushChrome: false, graceMs: 0, begin: null, queued: false, fsSpace: null, settled: null };

/**
 * Whether the bars a fullscreen change sent away come back by themselves once it is over. With a film they do not,
 * except on the way out for a viewer who set them never to hide (`never`).
 */
export const barsReturn = (
  leaving: boolean,
  at: { showcase: boolean; startScreen: boolean; never: boolean },
): boolean => at.showcase || (leaving && (at.startScreen || at.never));
