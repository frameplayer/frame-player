<script lang="ts">
  /// Where the settings are drawn: in the player's window, as a sheet, or in a window of their own with the system's
  /// title bar (`settings-place.ts` says which, once, as they open). It hosts whatever the settings render: `children`
  /// is the dialog, `layers` what the dialog raises over itself.
  ///
  /// The window is a part of this page painted by a second system window (`$host/settings-window`): one document, so
  /// the root's tokens, the language and every state reach it, and a key pressed in it arrives at the page's own
  /// handlers. Inherited text style (the family, the color) does not, so its root names them again.
  import { onMount, untrack, type Snippet } from 'svelte';
  import {
    FULLSCREEN_TAKES_SETTINGS,
    HostWindow,
    contentOf,
    displays,
    onPlayerMinimized,
    openingBounds,
    playerMinimized,
    playerFrame,
    windowFrame,
    windowRaise,
    windowToFront,
  } from '$host/settings-window';
  import { chrome } from '$lib/chrome.svelte';
  import Tooltip from '$lib/components/Tooltip.svelte';
  import { t } from '$lib/i18n.svelte';
  import { dismissMenus, overlays } from '$lib/overlays.svelte';
  import { SETTINGS_NEED } from '$lib/settings/need';
  import { TITLE_BAR, displayKey, displayOf, placeWindow, type Rect } from '$lib/settings-place';
  import {
    saveGeometry,
    savedGeometry,
    settingsAt,
    settingsHaveKey,
    windowFailed,
    windowReports,
  } from '$lib/settings-place.svelte';
  import { hideTooltip, resizeTipHost, tips } from '$lib/tooltip.svelte';
  import { mini, miniWay, windowPrefs } from '$lib/window-prefs.svelte';

  interface Props {
    onclose: () => void;
    /// The settings' dialog.
    children: Snippet;
    /// What it raises over itself, drawn here only in a window of their own; in the player's the page draws it.
    layers: Snippet;
  }

  let { onclose, children, layers }: Props = $props();

  /// The content's rectangle the window opens at; null until the screens are known.
  let bounds = $state<Rect | null>(null);
  /// Where its content is meant to stand, not always what a window is opened with (`openingBounds`).
  let wanted: Rect | null = null;
  let root = $state<HTMLElement | null>(null);
  let opened = false;
  /// The settings are leaving their window for the sheet: the window's going is not the settings closing.
  let intoSheet = false;
  /// This host is mounted: a wait that ends after it is gone acts on nothing.
  let alive = true;
  let settled = false;
  let visible = $state(true);
  /// The player's window is in the Dock (macOS), and the settings' window is hidden meanwhile. Sampled as the host
  /// mounts: the settings may be opened while the player is already there.
  let playerAway = $state(playerMinimized());
  /// Whether showing the window gives it the keyboard: not when it comes back with the player, which is what the
  /// viewer reached for.
  let activate = $state(true);
  /// The window's content as it last reported it, CSS px.
  let size = { width: 0, height: 0 };
  /// This window's own viewport (CSS px): `--win-w` and `--win-h` on the root are the player's (window-size.ts).
  let winW = $state(0);
  let winH = $state(0);
  let screens: Awaited<ReturnType<typeof displays>> = [];
  let last = '';

  /// How long the window may take to exist before the sheet is shown instead: it opens on the next effect cycle.
  const OPEN_WAIT_MS = 1500;

  const apart = $derived(settingsAt.place === 'window');
  $effect(() => {
    settingsAt.askedBounds = bounds;
  });

  /// Over a player that floats (the mini player, "always on top") the settings float too. At the same level the
  /// window ordered in last is in front, so the mini player's coming and going is followed by `windowRaise` (below).
  const onTop = $derived(mini.on || windowPrefs.alwaysOnTop);

  onMount(() => {
    if (!apart) return;
    let gone = false;
    let wait: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      try {
        screens = await displays();
        if (gone) return;
        const player = playerFrame();
        const on = displayOf(player, screens);
        if (!on) throw new Error('no display');
        wanted = placeWindow({ saved: savedGeometry(displayKey(on)), player, area: on.area });
        bounds = openingBounds(wanted, TITLE_BAR);
        size = { width: wanted.width, height: wanted.height };
        windowReports({ width: wanted.width });
        wait = setTimeout(() => {
          if (!opened && !gone && !intoSheet) fallBack('the window did not open');
        }, OPEN_WAIT_MS);
      } catch (e) {
        if (!gone) fallBack(e);
      }
    })();
    // Nothing says that the window was moved: it is asked.
    const watch = setInterval(remember, 500);
    const unminimized = onPlayerMinimized((on) => {
      playerAway = on;
      // The keyboard stays with the player, unless it came back for the settings.
      if (!on) activate = settingsAt.bringing;
      settingsAt.bringing = false;
    });
    return () => {
      unminimized();
      gone = true;
      alive = false;
      clearTimeout(wait);
      clearInterval(watch);
      if (tips.host && tips.host === root) hideTooltip();
      windowReports({ width: null, key: false, root: null });
    };
  });

  /// The sheet, for this opening and the rest of the run.
  function fallBack(why: unknown) {
    console.warn('the settings stay in the player window:', why);
    bounds = null;
    windowFailed();
  }

  /// Keeps the window's place for the display it is on. The frame includes the title bar; what is kept is the
  /// content's rectangle, which is what a window is opened with.
  function remember() {
    if (!opened || !visible || playerAway || !root) return;
    const at = windowFrame(root);
    if (!at?.shown || !size.width || !size.height) return;
    const f = at.frame;
    const content = contentOf(f, size);
    const key = `${content.x},${content.y},${content.width},${content.height}`;
    if (key === last) return;
    const first = last === '';
    last = key;
    // The place it opened at is not the viewer's choice yet.
    if (first) return;
    const on = displayOf(f, screens);
    if (on) saveGeometry(displayKey(on), content);
  }

  /// The host reads an opening position its own way (`openingBounds`): content that is not where it was meant to
  /// be is put there.
  function settle() {
    const at = windowFrame(root);
    if (!wanted || !at || !size.height) return;
    const c = contentOf(at.frame, size);
    if (Math.abs(c.x - wanted.x) <= 2 && Math.abs(c.y - wanted.y) <= 2) return;
    bounds = { ...wanted };
  }

  /// A request to open made while the window is open brings it to the front with the keyboard: the host's own call
  /// where it has one, else the window is hidden and shown again, which is when `activate` is read.
  let answered = settingsAt.asked;
  $effect(() => {
    if (settingsAt.asked === answered) return;
    answered = settingsAt.asked;
    // While the player is away the window is hidden: the player's `restore` shows it.
    if (!apart || !opened || playerAway || settingsHaveKey() || windowToFront()) return;
    activate = true;
    visible = false;
    requestAnimationFrame(() => (visible = true));
  });

  /// **The mini player, toggled while the window is open.** Skathi makes a floating player out of another system
  /// window (a panel) and orders it in at the level the settings float at; the way back orders the player's own window
  /// in. Either may come over the settings, so once the swap has landed they are put in front again, without the
  /// keyboard (nothing on Windows, where they are topmost and stay so).
  const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
  let miniWas = mini.on;
  $effect(() => {
    const now = mini.on;
    if (now === miniWas) return;
    miniWas = now;
    if (apart && opened) void raiseAfterSwap();
  });

  async function raiseAfterSwap() {
    await miniWay()?.catch(() => {});
    await frame();
    await frame();
    // This host may be gone by now, and the host's call finds whichever settings' window there is.
    if (!alive || !apart || !opened || playerAway) return;
    windowRaise();
  }

  /// **Fullscreen with the settings in their window (macOS).** A player that goes into a fullscreen Space of its own
  /// leaves the window on the desktop it was on, out of sight. So as it enters fullscreen of either kind the settings
  /// become the sheet, on the section they showed, and stay it on the way out.
  $effect(() => {
    if (!FULLSCREEN_TAKES_SETTINGS || !chrome.fullscreen || !apart) return;
    untrack(toSheet);
  });

  function toSheet() {
    remember();
    intoSheet = true;
    opened = false;
    if (settingsAt.section) overlays.settingsTab = settingsAt.section;
    // The move makes new dialogs: what they showed goes with them (the report keeps its own,
    // `report-draft.svelte.ts`).
    const { query, scroll, plugin, listScroll, noticesQuery, notice } = settingsAt.shows;
    settingsAt.carry = overlays.licenses ? { query, scroll, plugin, listScroll, noticesQuery, notice } : { query, scroll, plugin, listScroll };
    settingsAt.place = 'sheet';
    windowReports({ width: null, key: false, root: null });
    if (tips.host && tips.host === root) hideTooltip();
  }

  function onWindowBlur() {
    windowReports({ key: false });
    hideTooltip();
    // Left for another application: the player's menus go, as they do when the player's own window is the one left
    // (boot.ts `closeMenusOnBlur`), which heard no `blur` of its own this time.
    setTimeout(() => {
      if (!document.hasFocus() && !settingsHaveKey()) dismissMenus('settings window blur, app left');
    }, 0);
  }
</script>

{#if apart}
  {#if bounds}
    <HostWindow
      title={t('set.title')}
      chrome="default"
      {bounds}
      minWidth={SETTINGS_NEED.min.width}
      minHeight={SETTINGS_NEED.min.height}
      resizable
      {activate}
      visible={visible && !playerAway}
      alwaysOnTop={onTop}
      backdrop="none"
      class="set-win"
      style={winW > 0 && winH > 0 ? `--win-w: ${winW}px; --win-h: ${winH}px` : undefined}
      bind:width={winW}
      bind:height={winH}
      bind:el={root}
      onopen={() => {
        opened = true;
        windowReports({ root });
      }}
      onfocus={() => windowReports({ key: true })}
      onblur={onWindowBlur}
      onresize={(m) => {
        if (root) resizeTipHost(root);
        size = { width: m.width, height: m.height };
        windowReports({ width: m.width });
      }}
      onshow={(m) => {
        size = { width: m.width, height: m.height };
        windowReports({ width: m.width });
        if (!settled) settle();
        settled = true;
      }}
      onclose={() => {
        remember();
        opened = false;
        // The system's close button, Cmd+W, the player closing. Without this the dialog would be drawn in the
        // player's window again.
        if (overlays.settings && !intoSheet) onclose();
      }}
    >
      {@render children()}
      {@render layers()}
      {#if tips.tooltip && tips.host && tips.host === root}
        <Tooltip tooltip={tips.tooltip} maxWidth={tips.maxWidth} />
      {/if}
    </HostWindow>
  {/if}
{:else}
  {@render children()}
{/if}

<style>
  /* The sheet's own color, whole: nothing of the film is behind this window. */
  :global(.set-win) {
    position: relative;
    overflow: hidden;
    background: rgb(var(--sheet-rgb));
    color: var(--fg);
    /* What a window of its own does not take from the page's `html` and `body` (+page.svelte, app.css). */
    font-family:
      var(--face-digits), var(--face), 'Segoe UI Variable', 'Segoe UI', 'PingFang SC', 'Microsoft YaHei UI',
      'Microsoft YaHei', system-ui, sans-serif;
    /* The player hides the cursor with its bars (`.nocursor` on `<main>`, inherited here), and a move in this window
       does not bring it back. */
    cursor: default;
    user-select: none;
    -webkit-user-select: none;
  }

  :global(html[data-lang='zh'] .set-win) {
    font-family:
      'Han Punctuation', var(--face-digits), var(--face), 'Segoe UI Variable', 'Segoe UI', 'PingFang SC',
      'Microsoft YaHei UI', 'Microsoft YaHei', system-ui, sans-serif;
  }

  /* The settings fill their window, whose corner, rim and shadow are the system's. `:not(.plain)` is their own frame
     (`Dialog`'s `split`); a dialog they raise keeps its backdrop. */
  :global(.set-win > .settings-backdrop:not(.plain)) {
    padding: 0;
    background: none;
    transition: none;
  }

  :global(.set-win > .settings-backdrop:not(.plain) > .settings) {
    width: 100%;
    height: 100%;
    max-width: none;
    max-height: none;
    background: none;
    backdrop-filter: none;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }

  /* The system's title bar has the close button. */
  :global(.set-win .set-close) {
    display: none;
  }

  /* No title bar of the page's to keep clear of here, so the top margin is the side one. */
  :global(.set-win > .settings-backdrop.plain) {
    padding: 24px;
  }

  :global(.set-win > .settings-backdrop.plain > .settings) {
    max-height: calc(var(--win-h) - 48px);
  }
</style>
