<script lang="ts">
  /// Watching together: a panel beside the film. Nothing is dimmed and nothing
  /// is modal: the picture outside plays and pauses as it does without it, the
  /// control bar stays in reach, and Escape or the cross puts it away.
  ///
  /// One panel with two faces, because to the viewer it is one thing, "watch
  /// together": getting into a room (RoomEntry), and the room they are in. Where
  /// it stands is `roomFit`, what it says is `sync/panel.ts`.
  ///
  /// The room *server* is deliberately not here: a field with one answer in front
  /// of the two controls that matter. It is in the settings, and this only points
  /// there when the address turns out to be wrong.
  import { onMount } from 'svelte';
  import RoomEntry from '$lib/components/RoomEntry.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import Glyph from '$lib/components/start/Glyph.svelte';
  import Parts from '$lib/components/Parts.svelte';
  import Sep from '$lib/components/Sep.svelte';
  import { bars } from '$lib/bars.svelte';
  import { chrome } from '$lib/chrome.svelte';
  import { blockContextMenu, observedSize } from '$lib/dom';
  import { endOfFile } from '$lib/endscreen.svelte';
  import { corner } from '$lib/corner.svelte';
  import { skipNotice } from '$lib/skip-notice.svelte';
  import { formatTime } from '$lib/format';
  import { joinList, locale, t } from '$lib/i18n.svelte';
  import { loop, reducedMotion, roomSpin } from '$lib/loop';
  import { onboarding } from '$lib/onboarding.svelte';
  import { openFileDialog } from '$lib/open.svelte';
  import { showOsd } from '$lib/osd.svelte';
  import { overlays } from '$lib/overlays.svelte';
  import { parts } from '$lib/parts';
  import { player } from '$lib/player.svelte';
  import { pluginName } from '$lib/plugins/words';
  import { mayRun, pluginById } from '$lib/plugins/runtime.svelte';
  import { setRoomAnswer } from '$lib/plugins/room-share.svelte';
  import { roomFit } from '$lib/room-fit';
  import { backToRoom, keepOwnToSelf, openRoomFilm, retryOpen, showOwnToRoom, sync } from '$lib/sync/apply.svelte';
  import {
    appVersion,
    awaited,
    contentKey,
    faceOf,
    initialOf,
    inviteLink,
    lateMembers,
    lengths,
    memberActions,
    memberState,
    whoColor,
    type MemberAction,
    type MemberState,
    type MemberTag,
  } from '$lib/sync/panel';
  import { formatCode, type Member, type RoomRules } from '$lib/sync/protocol';
  import { roomFilmOf } from '$lib/sync/room-film';
  import { levelOf, parseLink, type LinkWord } from '$lib/sync/quality';
  import { endShare, lineOf as shareLineOf, maySend, share, shareAdvice, shareWait } from '$lib/sync/share.svelte';
  import { keepWaiting, leaveRoom, makeHost, relayUrl, setRoomRules, wire } from '$lib/sync/wire.svelte';
  import { fmtSize } from '$lib/units';
  import { EDGE_GAP } from '$lib/window-look';

  let { onclose }: { onclose: () => void } = $props();

  /// A panel bar across the window stands 10px in, and the room's panel keeps that edge. A floating bar
  /// stands much further in, which is no edge for anything else to line up with.
  const PANEL_INSET = EDGE_GAP;

  /// The panel ends over what the bar takes from the bottom (`floor`: nothing for a bar dragged up the
  /// window). While the skip button shows it ends over the button, wherever that stands: on the bar's top
  /// edge, or with a floating bar in the window's corner.
  const fit = $derived.by(() => {
    const skip = endOfFile.hint !== null || skipNotice.on !== null;
    return roomFit(bars.windowW, bars.windowPx, chrome.topBarPx, bars.floor, Math.min(bars.insetX, PANEL_INSET), skip ? (corner.at(0)?.bottom ?? bars.reach + 10) - 10 : null);
  });
  const face = $derived(faceOf(wire.phase, wire.room, wire.creating));
  /// A room being made: its face is up, its code has not come yet.
  const pending = $derived(face === 'room' && wire.room === '');

  // What stands at the window's right edge makes room: the skip button, the
  // torrent readout, the end screen.
  $effect(() => {
    bars.side = fit.side;
    bars.sideLow = fit.sideLow;
    overlays.roomCovers = fit.sheet;
  });
  onMount(() => {
    // A press outside gives the keyboard back to the player: a field of the
    // panel would go on taking its keys.
    const onPress = (e: PointerEvent) => {
      const held = document.activeElement as HTMLElement | null;
      if (held?.closest('.roompanel input') && !(e.target as HTMLElement | null)?.closest('.roompanel')) held.blur();
      // A member's menu goes with a press anywhere but on it or its button.
      if (menuFor !== null && !(e.target as HTMLElement | null)?.closest('.who-menu, .who-more')) menuFor = null;
      if (rulesOpen && !(e.target as HTMLElement | null)?.closest('.rules-pop, .room-gear')) rulesOpen = false;
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      bars.side = bars.sideLow = 0;
      overlays.roomCovers = false;
      chrome.chipHover = false;
    };
  });

  /// Which button last copied, not merely *that* something did.
  let copied = $state<'code' | 'link' | null>(null);
  // The name this player reached the relay by: the built-in relay has two (`mirror.ts`).
  const link = $derived(inviteLink(wire.via || relayUrl(), wire.room));

  async function copy(what: 'code' | 'link', text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copied = what;
      // Only if it is still this one: pressing the other button in the meantime
      // moves the label there.
      setTimeout(() => {
        if (copied === what) copied = null;
      }, 1600);
    } catch {
      // The clipboard may refuse; the code is on screen in full either way.
      showOsd(text);
    }
  }

  /// What the panel holds changes its height by a glide, never a jump: a note coming, a film arriving,
  /// the entry becoming the room. Read from the observer's own report, and not while the window is
  /// resized by hand or has just changed size, where the panel follows the window (KNOWN-ISSUES 75).
  /// The animation's own frames are its own and not a change; what changed under it is glided to
  /// once it ends.
  function glide(node: HTMLElement) {
    if (typeof node.animate !== 'function' || typeof ResizeObserver === 'undefined') return;
    let last = -1;
    let shape = '';
    let running: Animation | null = null;
    const observer = new ResizeObserver((entries) => {
      if (running) return;
      const height = Math.round(observedSize(entries[entries.length - 1]).height);
      const size = `${bars.windowW}x${bars.windowPx}`;
      const from = last;
      const moved = size !== shape;
      last = height;
      shape = size;
      if (from < 0 || from === height || moved || chrome.resizing || reducedMotion()) return;
      const run = node.animate([{ height: `${from}px` }, { height: `${height}px` }], {
        duration: 200,
        easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
      });
      running = run;
      run.onfinish = run.oncancel = () => {
        if (running === run) running = null;
      };
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      running?.cancel();
    };
  }

  /// The room's rules, over the foot (`rules()`).
  let rulesOpen = $state(false);
  /// A guest of a room only its host drives: said beside the code, and marked on the gear.
  const guestLed = $derived(face === 'room' && !pending && wire.hostOnly && !wire.isHost);

  /// Escape closes the rules and gives the focus back to the gear, before the panel hears it.
  function rulesKey(e: KeyboardEvent) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.stopPropagation();
      return;
    }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    rulesOpen = false;
    document.querySelector<HTMLButtonElement>('.room-gear')?.focus();
  }

  /// The code's place while a new room is made: a slow shimmer, the size of the code.
  const codeWait = loop(
    [
      { opacity: 0.45, easing: 'ease-in-out' },
      { opacity: 1, easing: 'ease-in-out' },
    ],
    { duration: 700, direction: 'alternate', calm: true },
  );

  /// There is more below, and the way to it (as ScrollFade's own).
  let more = $state(false);
  function page(e: MouseEvent) {
    const box = (e.currentTarget as HTMLElement).parentElement?.querySelector('.room-body');
    box?.scrollBy({ top: box.clientHeight * 0.8, behavior: 'smooth' });
  }

  // ---- what it is watching ----

  /// What the room was told of a plugin's film: null for anything else.
  const film = $derived(roomFilmOf(wire.timeline.content));
  /// This viewer's own copy of that plugin, by the name it has here, when it can be asked for the film.
  const through = $derived.by(() => {
    const own = film?.open ? pluginById(film.open.plugin) : undefined;
    return own && mayRun(own) ? pluginName(own, locale()) : '';
  });
  /// The film here is a plugin's and the room is not told what it is: asked, or said with a way to change it.
  const unshown = $derived(wire.mayDrive && sync.shownPlugin?.answer !== true ? sync.shownPlugin : null);

  /// Deliberately not the raw title for a hidden file: that is the whole point
  /// of hiding it.
  const watching = $derived.by(() => {
    const content = wire.timeline.content;
    if (!content) return null;
    if (content.kind === 'hidden') {
      if (!film?.title) return { title: t('sync.hidden'), note: sync.shownPlugin ? '' : t('sync.hidden_note') };
      return { title: film.title, note: film.by ? t('sync.from_plugin', { plugin: film.by }) : '' };
    }
    return { title: content.title, note: '' };
  });

  /// Its length and size: the parts of a line (`Parts`), none when the length is not known.
  const fileMeta = $derived.by((): string[] => {
    const c = wire.timeline.content;
    if (film?.duration) return [formatTime(film.duration)];
    if (c?.kind !== 'file' || !c.duration) return [];
    return parts(formatTime(c.duration), c.size ? fmtSize(c.size) : null);
  });

  const otherFile = $derived(
    sync.match === 'mismatch' &&
      sync.keptFor !== contentKey(wire.timeline.content) &&
      !sync.opening &&
      !sync.failed &&
      !sync.own,
  );

  /// The room's film by name, for the lines that set it against this viewer's.
  const roomTitle = $derived(watching?.title ?? t('sync.nothing'));

  /// "Back to the room's film": a local film nobody can send is picked by the
  /// viewer, as on joining.
  async function goBack() {
    if (!(await backToRoom())) void openFileDialog();
  }

  // ---- whom it stopped waiting for ----

  const late = $derived(lateMembers(wire.members, wire.me));

  /// What a member was doing, as the end of "playing without X: …".
  function whyOf(tag: MemberTag): string {
    switch (tag) {
      case 'opening':
        return t('sync.why_opening');
      case 'resolving':
        return t('sync.why_resolving');
      case 'no-peers':
        return t('sync.why_no_peers');
      case 'no-connect':
        return t('sync.why_no_connect');
      case 'slow':
        return t('sync.why_slow');
      default:
        return t('sync.why_loading');
    }
  }
  /// The same length under the same name is not worth a word: it is this
  /// viewer's own file, or as good as.
  const verdict = $derived.by(() => {
    const c = wire.timeline.content;
    if (!c || c.kind === 'hidden' || sync.match === 'unknown' || otherFile) return '';
    if (sync.match === 'rip' && c.title === player.mediaTitle) return '';
    return t(`sync.match_${sync.match}` as 'sync.match_exact');
  });

  const twoLengths = $derived(lengths(wire.timeline.content, player.duration));
  /// The room is on a film that cannot be sent, and there is nothing open here; or what is open is the film
  /// before it, and this viewer's plugin has the new one (the old one may be of the same length).
  const noCopy = $derived(sync.unopenable !== null && (!player.hasFile || (!!through && sync.match !== 'exact' && !sync.copyOpen)));

  // ---- the film sent from player to player ----

  const senderName = $derived(wire.members.find((m) => m.id === share.sender)?.name || t('sync.anon'));
  /// Somebody sends the room's film, and this viewer has no copy of it open.
  const onOffer = $derived(share.onOffer && share.role === null && !share.starting && sync.match !== 'exact');
  const advice = $derived(shareAdvice());
  const got = $derived(Math.floor((share.own?.got ?? 0) * 100));

  // ---- who it waits for ----

  const wait = $derived(awaited(wire.waitingFor, wire.me));
  const waitTitle = $derived.by(() => {
    if (wait.me && !wait.names.length) return t('sync.waiting_you');
    const count = wire.waiting.length;
    if (count === 1) return t('sync.waiting_one', { name: wait.names[0] || t('sync.anon') });
    return t('sync.waiting_many', { count });
  });
  const waitNames = $derived.by(() => {
    if (wire.waiting.length < 2) return '';
    const names = wait.names.map((n) => n || t('sync.anon'));
    if (wait.me) names.unshift(t('sync.you'));
    if (wait.more) names.push(t('sync.more', { count: wait.more }));
    return joinList(names);
  });

  // ---- the members ----

  /// Our own row reads the verdict from here rather than from the relay's echo.
  /// Nothing while alone: a figure about keeping in step with nobody reads as a
  /// warning.
  function linkOf(m: Member): LinkWord | null {
    if (wire.members.length < 2) return null;
    return m.id === wire.me ? wire.link : parseLink(m.link);
  }

  /// What their bars say, as text: the link's word, and our own round trip under ours.
  function linkTip(m: Member, word: LinkWord): string {
    const text = t(`sync.link_${word.replace('-', '_')}` as 'sync.link_good');
    return [text, m.id === wire.me && wire.net ? t('sync.link_rtt', wire.net) : ''].filter(Boolean).join('\n');
  }

  /// Only somebody else's: this viewer knows what they run. The row's tooltip.
  function appText(m: Member): string[] {
    if (m.id === wire.me) return [];
    const app = appVersion(m.app);
    if (!app) return [];
    return ['version' in app ? t('sync.app_version', { version: app.version }) : app.other];
  }

  /// What holds a member up, as the end of their second line: none for a member who is ready, or
  /// coming back (that is their bars' to say).
  function statusOf(state: MemberState): { text: string; tone: 'wait' | 'bad'; tip?: string } | null {
    if (state.late) return { text: t('sync.badge_late'), tone: 'bad', tip: t('sync.late_hint') };
    if (!state.tag || state.tag === 'away') return null;
    return { text: t(TAGS[state.tag]), tone: state.tag === 'failed' || state.tag === 'unopenable' ? 'bad' : 'wait' };
  }

  /// How many of the three bars a level lights.
  const BARS = { good: 3, fair: 2, poor: 1 } as const;

  /// The bars of a member coming back, lit one after another and round again. Three loops of one
  /// length, each bright at its own moment (`loop` has no delay).
  const SWEEP = [0, 1, 2].map((k) =>
    loop(
      [
        { opacity: 0.3 },
        { opacity: 0.3, offset: 0.1 + 0.2 * k, easing: 'ease-out' },
        { opacity: 1, offset: 0.25 + 0.2 * k, easing: 'ease-in' },
        { opacity: 0.3, offset: 0.45 + 0.2 * k },
        { opacity: 0.3 },
      ],
      { duration: 1400 },
    ),
  );

  // ---- what the host may do about a member ----

  /// Whose "⋯" menu is open, by member id.
  let menuFor = $state<string | null>(null);

  function actionsOf(m: Member): MemberAction[] {
    if (face !== 'room') return [];
    return memberActions(m, { id: wire.me, host: wire.isHost }, (cap) => wire.can(cap));
  }

  /// Any row has a menu: every row then keeps the button's place, so the statuses stand in one column.
  const anyActions = $derived(wire.members.some((m) => actionsOf(m).length > 0));

  // A menu whose member left, or whose actions went (the role was handed over), closes.
  $effect(() => {
    const open = wire.members.find((m) => m.id === menuFor);
    if (menuFor !== null && (!open || actionsOf(open).length === 0)) menuFor = null;
  });

  function act(action: MemberAction, id: string) {
    menuFor = null;
    if (action === 'host') makeHost(id);
    else keepWaiting(id);
  }

  /// The menu's keys are the menu's, never the player's: Space and Enter press
  /// the focused item (Space is pause to the window), the arrows move between
  /// items (volume to the window), Escape closes it and gives the focus back to
  /// its button, before the panel hears it.
  function menuKey(e: KeyboardEvent, id: string) {
    if (e.key === ' ' || e.key === 'Enter') {
      e.stopPropagation();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button')];
      if (items.length === 0) return;
      const at = items.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        e.key === 'Home' ? 0
        : e.key === 'End' ? items.length - 1
        : at < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1)
        : (at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      items[next].focus();
      return;
    }
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    menuFor = null;
    [...document.querySelectorAll<HTMLButtonElement>('.who-more')].find((el) => el.dataset.member === id)?.focus();
  }

  /// The first row takes the focus when the menu opens, so the keys reach it; with none that can take
  /// it (a guest's rules, every switch disabled) the box itself does, so its Escape is still its own.
  function focusFirst(node: HTMLElement) {
    const first = node.querySelector<HTMLButtonElement>('button:not(:disabled)');
    if (first) first.focus();
    else node.focus();
  }

  const ACTIONS = {
    host: 'sync.make_host',
    wait: 'sync.keep_waiting',
  } as const satisfies Record<MemberAction, string>;

  const TAGS = {
    loading: 'sync.loading_badge',
    opening: 'sync.badge_opening',
    resolving: 'sync.badge_resolving',
    'no-peers': 'sync.badge_no_peers',
    'no-connect': 'sync.badge_no_connect',
    slow: 'sync.badge_slow',
    failed: 'sync.badge_failed',
    unopenable: 'sync.badge_unopenable',
    elsewhere: 'sync.badge_elsewhere',
    away: 'sync.badge_away',
  } as const satisfies Record<NonNullable<MemberTag>, string>;
</script>

<!-- A double click in here is not the picture's. -->
<div
  class="roompanel afloat"
  class:sheet={fit.sheet}
  class:low={fit.low}
  class:under={overlays.menu !== null}
  class:flat={chrome.sheetOpen}
  class:raised={onboarding.active}
  style="top: {fit.top}px; right: {fit.inset}px; width: {fit.width}px; max-height: calc(100% - {fit.top + fit.bottom}px)"
  role="dialog"
  aria-label={t('sync.title')}
  tabindex="-1"
  {@attach glide}
  ondblclick={(e) => e.stopPropagation()}
  oncontextmenu={blockContextMenu}
  onmouseenter={() => (chrome.chipHover = true)}
  onmouseleave={() => (chrome.chipHover = false)}
>
  {#if face === 'entry'}
    <div class="room-head">
      <span class="room-title">{t('sync.title')}</span>
      {@render close()}
    </div>
    <div class="room-scroll" class:more>
      <div class="room-body">
        <RoomEntry low={fit.low} />
        <ScrollFade bare bind:more={more} />
      </div>
      {@render arrow()}
    </div>
  {:else}
    <div class="room-head">
      {#if pending}
        <span class="room-code waiting" role="status" aria-label={t('sync.connecting')} {@attach codeWait}></span>
      {:else}
        <span class="room-code" data-selectable aria-label={t('sync.join_label')}>{formatCode(wire.room)}</span>
      {/if}
      <!-- A guest who cannot seek is told why where it is seen first; the rule itself is behind the gear. -->
      {#if guestLed && !fit.low}<span class="tag room-led" data-tip={t('sync.host_only_hint')}>{t('sync.host_leads')}</span>{/if}
      {#if fit.low}{@render copies()}{/if}
      {@render close()}
    </div>
    {#if !fit.low}<div class="room-copies">{@render copies()}</div>{/if}

    <div class="room-scroll" class:more>
      <div class="room-body">
        <!-- First under the head, whatever the room is doing: what the room watches does not move when a
             note comes or goes, since every note stands under it. Nothing playing is a plain line, not a
             card: on a card with its tile it looked like a button that did nothing (the owner, beta.67).
             Both are one box, so neither its height nor its text's place changes when a film arrives. -->
        <div class="room-now" class:idle={!watching}>
          <span class="room-now-mark"><Glyph name="film" size={22} /></span>
          <div class="room-now-text">
            {#if watching}
              <span class="room-sub">{t('sync.watching')}</span>
              <span class="room-now-title">{watching.title}</span>
              {#if watching.note}<span class="room-sub">{watching.note}</span>{/if}
              {#if verdict}<span class="room-verdict {sync.match}">{verdict}</span>{/if}
            {:else}
              <span class="room-now-title">{t('sync.nothing')}</span>
              <span class="room-sub">{t('sync.nothing_hint')}</span>
            {/if}
          </div>
        </div>

        <!-- What the room is doing now, under the film it is about. -->
        {#if face === 'lost'}
          <div class="note" role="status">
            <span class="spin" aria-hidden="true" {@attach roomSpin}></span>
            <div class="note-text">
              <b>{t('sync.lost')}</b>
              {#if player.hasFile}<span>{t('sync.lost_hint')}</span>{/if}
              {#if wire.error}<span>{t(`sync.err_${wire.error}` as 'sync.err_no_room')}</span>{/if}
            </div>
          </div>
        {:else}
          <!-- This viewer's own film, which the room is not watching: first the
               question, for somebody who may change the room's film, then the
               standing line with the way back. -->
          {#if sync.own && sync.asking}
            <div class="note wait" role="status">
              <Glyph name="film" size={18} />
              <div class="note-text">
                <b>{t('sync.ask')}</b>
                <span>{t('sync.ask_hint', { title: roomTitle })}</span>
                {#if sync.cannotOpen.length}<span>{t('sync.cannot_open', { names: joinList(sync.cannotOpen) })}</span>{/if}
                <div class="note-acts">
                  <button class="btn-fill room-sm" onclick={showOwnToRoom}>{t('sync.show_everyone')}</button>
                  <button class="btn-quiet room-sm" onclick={keepOwnToSelf}>{t('sync.just_me')}</button>
                </div>
              </div>
            </div>
          {:else if sync.own}
            <div class="note wait" role="status">
              <Glyph name="film" size={18} />
              <div class="note-text">
                <b>{t('sync.elsewhere')}</b>
                <span>{t('sync.elsewhere_room', { title: roomTitle })}</span>
                <div class="note-acts">
                  {#if wire.timeline.content}
                    <button class="btn-fill room-sm" onclick={() => void goBack()}>{t('sync.back_to_room')}</button>
                  {/if}
                  {#if wire.mayDrive}
                    <button class="btn-quiet room-sm" onclick={showOwnToRoom}>{t('sync.show_everyone')}</button>
                  {/if}
                </div>
              </div>
            </div>
          <!-- A failure stands rather than fades: the window is empty while the
               room plays on, and nothing retries it by itself (`retryOpen`). -->
          {:else if sync.failed}
            <div class="note bad" role="status">
              <Glyph name="warn" size={18} />
              <div class="note-text">
                <b>{t('sync.open_failed')}</b>
                {#if sync.failedReason}<span>{sync.failedReason}</span>{/if}
                <div class="note-acts"><button class="btn-fill room-sm" onclick={retryOpen}>{t('sync.retry')}</button></div>
              </div>
            </div>
          {:else if sync.heldForSetup}
            <div class="note" role="status">
              <Glyph name="film" size={18} />
              <div class="note-text"><b>{t('sync.after_setup')}</b></div>
            </div>
          {:else if unshown}
            <div class="note wait" role="status">
              <Glyph name="film" size={18} />
              <div class="note-text">
                {#if unshown.answer === null}
                  <b>{t('sync.plugin_ask', { plugin: unshown.name })}</b>
                  <span>{t('sync.plugin_ask_hint')}</span>
                {:else}
                  <span>{t('sync.plugin_hidden', { plugin: unshown.name })}</span>
                {/if}
                <div class="note-acts">
                  <button class={unshown.answer === null ? 'btn-fill room-sm' : 'btn-quiet room-sm'} onclick={() => setRoomAnswer(unshown.plugin, true)}>{t('sync.plugin_show')}</button>
                  {#if unshown.answer === null}
                    <button class="btn-quiet room-sm" onclick={() => setRoomAnswer(unshown.plugin, false)}>{t('sync.plugin_hide')}</button>
                  {/if}
                </div>
              </div>
            </div>
          {:else if sync.opening}
            <div class="note" role="status">
              <span class="spin" aria-hidden="true" {@attach roomSpin}></span>
              <div class="note-text">
                <b>{shareWait()?.label ?? t('sync.opening')}</b>
                {#if advice}<span>{t(advice)}</span>{/if}
                <!-- Only before the film plays: after that, stopping would take it from under the player. -->
                {#if share.taking && !share.status?.url}
                  <div class="note-acts"><button class="btn-fill room-sm" onclick={endShare}>{t('share.cancel')}</button></div>
                {/if}
              </div>
            </div>
          {:else if noCopy}
            <div class="note wait" role="status">
              <Glyph name="film" size={18} />
              <div class="note-text">
                {#if through}
                  <b>{t('sync.plugin_open_hint')}</b>
                {:else if film?.by && film.open}
                  <b>{t('sync.plugin_missing', { plugin: film.by })}</b>
                {:else if onOffer}
                  <b>{t('share.offer', { name: senderName })}</b>
                {:else}
                  <b>{t(sync.unopenable?.kind === 'hidden' ? 'sync.hidden_open' : 'sync.local_note')}</b>
                {/if}
                {#if fileMeta.length}<Parts line={fileMeta} wrap />{/if}
                <div class="note-acts">
                  {#if through}
                    <button class="btn-fill room-sm" onclick={openRoomFilm}>{t('sync.plugin_open', { plugin: through })}</button>
                  {/if}
                  {#if onOffer}
                    <button class="btn-fill room-sm" onclick={() => (share.dialog = 'take')}>{t('share.offer_take')}</button>
                  {/if}
                  <button class={through || onOffer ? 'btn-quiet room-sm' : 'btn-fill room-sm'} onclick={() => void openFileDialog()}>{t('start.open')}</button>
                </div>
              </div>
            </div>
          {:else if otherFile}
            <div class="note wait" role="status">
              <Glyph name="warn" size={18} />
              <div class="note-text">
                <b>{t('sync.other_file')}</b>
                <span>
                  {twoLengths
                    ? t('sync.other_lengths', { room: formatTime(twoLengths.room), mine: formatTime(twoLengths.mine) })
                    : t('sync.match_mismatch')}
                </span>
                <div class="note-acts">
                  {#if through}
                    <button class="btn-fill room-sm" onclick={openRoomFilm}>{t('sync.plugin_open', { plugin: through })}</button>
                  {:else if onOffer}
                    <button class="btn-fill room-sm" onclick={() => (share.dialog = 'take')}>{t('share.offer_take')}</button>
                  {:else if wire.timeline.content?.kind === 'file'}
                    <button class="btn-fill room-sm" onclick={() => void openFileDialog()}>{t('sync.pick_other')}</button>
                  {/if}
                  <button class="btn-quiet room-sm" onclick={() => (sync.keptFor = contentKey(wire.timeline.content))}>
                    {t('sync.keep_mine')}
                  </button>
                </div>
              </div>
            </div>
          {/if}

          {#if wire.waiting.length}
            <div class="note wait" role="status">
              <Glyph name="clock" size={18} />
              <div class="note-text">
                <b>{waitTitle}</b>
                {#if waitNames}<span>{waitNames}</span>{/if}
                <span>{t('sync.waiting_hint')}</span>
              </div>
            </div>
          {/if}
          <!-- The room went on without somebody (`Member.late`): said, with why,
               and the host may ask it to wait again. -->
          {#each late as m (m.id)}
            <div class="note wait" role="status">
              <Glyph name="clock" size={18} />
              <div class="note-text">
                <b>{t('sync.late_one', { name: m.name || t('sync.anon') })}</b>
                <span>{whyOf(memberState(m, null).tag)}</span>
                <span class="room-sub">{t('sync.late_hint')}</span>
                {#if wire.isHost && wire.can('wait')}
                  <div class="note-acts">
                    <button class="btn-quiet room-sm" onclick={() => keepWaiting(m.id)}>{t('sync.keep_waiting')}</button>
                  </div>
                {/if}
              </div>
            </div>
          {/each}
          {#if wire.error}
            <div class="note bad" role="status">
              <Glyph name="warn" size={18} />
              <div class="note-text"><span>{t(`sync.err_${wire.error}` as 'sync.err_no_room')}</span></div>
            </div>
          {/if}
        {/if}

        <!-- The film itself, from player to player: offered by whoever has the file, and what it comes to
             for this viewer. Member by member it is in the rows below. -->
        {#if face === 'room'}
          {#if share.role === 'sender'}
            <div class="room-share">
              <span>{t('share.sending')}</span>
              <button class="btn-fill room-sm" onclick={endShare}>{t('share.stop')}</button>
            </div>
          {:else if share.taking && share.status?.url}
            <div class="room-share">
              <span>
                {#if got >= 100}{t('share.took')}
                {:else if share.senderGone}{t('share.stopped_part', { pct: got })}
                {:else}{t('share.taking', { name: senderName })}{/if}
                {#if advice}<span class="room-sub">{t(advice)}</span>{/if}
              </span>
              {#if share.again && !share.starting}
                <button class="btn-fill room-sm" onclick={() => (share.dialog = 'take')}>{t('share.offer_take')}</button>
              {/if}
            </div>
          {:else if share.starting}
            <div class="room-share" role="status"><span>{t('share.starting')}</span></div>
          {:else if maySend(sync.match === 'exact')}
            <div class="room-share">
              <span class="room-sub">{t('share.button_hint')}</span>
              <button class="btn-fill room-sm" onclick={() => (share.dialog = 'send')}>{t('share.button')}</button>
            </div>
          {/if}
          {#if share.failure && !share.starting && (!share.role || share.senderGone) && !sync.failed}
            <div class="note bad" role="status"><Glyph name="warn" size={18} /><div class="note-text"><span>{share.failure}</span></div></div>
          {/if}
        {/if}

        <div class="room-people" class:stale={face === 'lost'}>
          <div class="room-h quiet"><span>{t('sync.people')}</span><span class="room-count">{wire.members.length || ''}</span></div>
          <ul>
            <!-- Joined, and the room's list not here yet: a row's shape where the row will be. -->
            {#if !wire.members.length}
              <li class="room-person room-skel" aria-hidden="true"><span class="who"></span><span class="skel-line"></span></li>
            {/if}
            {#each wire.members as member (member.id)}
              {@const word = linkOf(member)}
              {@const state = memberState(member, word)}
              {@const actions = actionsOf(member)}
              {@const sent = face === 'room' ? shareLineOf(member.id) : null}
              {@const marks = parts(member.id === wire.host && t('sync.host_badge'), member.id === wire.me && t('sync.you'))}
              {@const status = statusOf(state)}
              {@const app = appText(member).join('\n')}
              <!-- The name alone on its line, then what they are and what holds them up; at the right edge
                   their connection as bars, then the "⋯" of what the host may do about them (the owner's
                   variant B): never hidden, only quiet until the row is pointed at. -->
              <li class="room-person" class:away={member.away === true} data-tip={app || undefined}>
                <span class="who" style="background: var(--who-{whoColor(member.id)})" aria-hidden="true">
                  {#if initialOf(member.name)}{initialOf(member.name)}{:else}<Glyph name="people" size={18} />{/if}
                </span>
                <span class="who-text">
                  <span class="who-name">{member.name || t('sync.anon')}</span>
                  {#if marks.length || status}
                    <span class="room-sub who-line">
                      {#if marks.length}<Parts line={marks} />{/if}
                      {#if status}
                        {#if marks.length}<Sep />{/if}
                        <span class="who-why {status.tone}" data-tip={status.tip}>{status.text}</span>
                      {/if}
                    </span>
                  {/if}
                  {#if sent}<span class="room-sub sent {sent.tone}">{t(sent.key, sent.params)}</span>{/if}
                </span>
                {#if member.away}
                  <!-- Coming back: the bars searching, as a phone's do for a network. -->
                  <span class="link-bars seeking" role="img" aria-label={t('sync.badge_away')} data-tip={t('sync.badge_away')}>
                    {#each SWEEP as bar, i (i)}<i {@attach bar}></i>{/each}
                  </span>
                {:else if word}
                  {@const level = levelOf(word)}
                  {@const said = linkTip(member, word)}
                  <span class="link-bars {level}" role="img" aria-label={said} data-tip={said}>
                    {#each [1, 2, 3] as n (n)}<i class:on={n <= BARS[level]}></i>{/each}
                  </span>
                {:else if !status && !member.reason && member.ready}
                  <span class="who-ok" role="img" aria-label={t('sync.ready')} data-tip={t('sync.ready')}>
                    <Glyph name="check" size={16} />
                  </span>
                {:else}
                  <span class="link-slot" aria-hidden="true"></span>
                {/if}
                {#if actions.length}
                  <button
                    class="iconbtn sm who-more"
                    class:open={menuFor === member.id}
                    data-member={member.id}
                    data-tip={t('sync.member_menu')}
                    aria-label={t('sync.member_menu_of', { name: member.name || t('sync.anon') })}
                    aria-haspopup="menu"
                    aria-expanded={menuFor === member.id}
                    onclick={() => (menuFor = menuFor === member.id ? null : member.id)}
                  >
                    <Glyph name="dots" size={16} />
                  </button>
                  {#if menuFor === member.id}
                    <div class="who-menu" role="menu" tabindex="-1" use:focusFirst onkeydown={(e) => menuKey(e, member.id)}>
                      {#each actions as action (action)}
                        <button class="menu-item" role="menuitem" onclick={() => act(action, member.id)}>{t(ACTIONS[action])}</button>
                      {/each}
                    </div>
                  {/if}
                {:else if anyActions}
                  <span class="who-more-slot" aria-hidden="true"></span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>

        {#if fit.low}<div class="room-foot inside">{@render leave()}</div>{/if}
        <ScrollFade bare bind:more={more} />
      </div>
      {@render arrow()}
    </div>
    {#if !fit.low}<div class="room-foot">{@render leave()}</div>{/if}
    {#if rulesOpen}{@render rules()}{/if}
  {/if}
</div>

{#snippet arrow()}
  {#if more}
    <button class="room-more" tabindex="-1" aria-hidden="true" onclick={page}>
      <svg viewBox="0 0 16 16"><path d="M3.5 6 8 10.5 12.5 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
  {/if}
{/snippet}

{#snippet close()}
  <button class="iconbtn room-x" data-tip={t('set.close')} aria-label={t('bar.close')} onclick={onclose}>
    <Glyph name="cross" size={16} />
  </button>
{/snippet}

{#snippet copies()}
  {#if link}
    <button
      class="primary room-copy"
      data-tip={fit.low ? t('sync.copy_link') : undefined}
      aria-label={t('sync.copy_link')}
      disabled={pending}
      onclick={() => copy('link', link)}
    >
      <Glyph name={copied === 'link' ? 'check' : 'link'} size={15} />
      {#if !fit.low}{copied === 'link' ? t('sync.copied') : t('sync.copy_link')}{/if}
    </button>
  {/if}
  <button
    class="btn-fill room-copy"
    data-tip={t('sync.copy_code')}
    aria-label={t('sync.copy_code')}
    disabled={pending}
    onclick={() => copy('code', formatCode(wire.room))}
  >
    <Glyph name={copied === 'code' ? 'check' : 'copy'} size={15} />
    {#if !fit.low}{copied === 'code' ? t('sync.copied') : t('sync.code')}{/if}
  </button>
{/snippet}

{#snippet leave()}
  <button
    class="btn-danger room-leave"
    onclick={() => {
      leaveRoom();
      onclose();
    }}>{t('sync.leave')}</button
  >
  <!-- The room's rules: changed once in an evening, so behind a button and not in the list. -->
  <button
    class="iconbtn room-gear"
    class:open={rulesOpen}
    data-tip={rulesOpen ? undefined : t('sync.rules')}
    aria-label={t('sync.rules')}
    aria-haspopup="dialog"
    aria-expanded={rulesOpen}
    onclick={() => (rulesOpen = !rulesOpen)}
    onkeydown={(e) => {
      // Back on the gear with the rules open, Escape is still theirs, not the panel's.
      if (e.key !== 'Escape' || !rulesOpen) return;
      e.preventDefault();
      e.stopPropagation();
      rulesOpen = false;
    }}
  >
    <Glyph name="gear" size={18} />
    {#if guestLed}<span class="gear-mark" aria-hidden="true"></span>{/if}
  </button>
{/snippet}

<!-- All three the host's. A guest sees them read-only: they describe the room the guest is in. A
     switch's hint is its tooltip: in the list they took a third of the panel. -->
{#snippet rules()}
  <div class="rules-pop" role="dialog" aria-label={t('sync.rules')} tabindex="-1" {@attach focusFirst} onkeydown={rulesKey}>
    <div class="room-h"><span>{t('sync.rules')}</span></div>
    {@render rule('hostOnly', t('sync.host_only_label'), t('sync.host_only_hint'), wire.hostOnly)}
    {@render rule('shareAudio', t('sync.share_audio'), t('sync.share_audio_hint'), wire.shareAudio)}
    {@render rule('shareSubs', t('sync.share_subs'), t('sync.share_subs_hint'), wire.shareSubs)}
    {#if face === 'room' && !wire.isHost}<p class="room-sub">{t('sync.rules_guest')}</p>{/if}
    <!-- Only with somebody to be out of step with. -->
    {#if face === 'room' && wire.members.length > 1 && Number.isFinite(wire.uncertainty)}
      <p class="room-sub">{t('sync.clock', { ms: Math.round(wire.uncertainty) })}</p>
    {/if}
  </div>
{/snippet}

{#snippet rule(key: keyof RoomRules, label: string, hint: string, on: boolean)}
  <div class="room-rule" data-tip={hint}>
    <div class="room-rule-text">
      <span class="room-rule-label">{label}</span>
    </div>
    <button
      class="switch"
      class:on
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={!wire.isHost || pending}
      onclick={() => setRoomRules({ [key]: !on })}
    >
      <span class="switch-knob"></span>
    </button>
  </div>
{/snippet}

<style>
  .roompanel {
    position: absolute;
    /* Over the control bar's scrim and everything that stands on the picture,
       under the context menu and the dialogs. */
    z-index: 21;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--sheet);
    backdrop-filter: var(--plate-blur);
    border: 1px solid var(--plate-line);
    border-radius: var(--r3);
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 14px;
    line-height: 20px;
    outline: none;
    animation: room-in 0.16s ease;
  }

  /* A panel of the control bar opens over this one, and the bar has no z-index
     of its own: later in the page, it is over what has none. One of the two
     blurs is enough. */
  .roompanel.under {
    z-index: auto;
    backdrop-filter: none;
  }

  .roompanel.flat {
    backdrop-filter: none;
  }

  /* Onboarding's shield is 40 to 43, and an invitation may arrive under it. */
  .roompanel.raised {
    z-index: 60;
  }

  .room-head {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 14px 12px 8px 20px;
  }

  .room-title {
    flex: 1;
    min-width: 0;
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
  }

  .room-code {
    flex: 1;
    min-width: 0;
    font-size: 28px;
    line-height: 34px;
    font-weight: 600;
    letter-spacing: 0.08em;
    white-space: nowrap;
    user-select: text;
    -webkit-user-select: text;
  }

  /* The code's place while the room is made: as wide as a code, so nothing moves when it comes. */
  .room-code.waiting {
    flex: 0 1 150px;
    height: 30px;
    border-radius: var(--r1);
    background: var(--fill);
  }

  .low .room-code.waiting {
    flex-basis: 110px;
    height: 24px;
  }

  .room-led {
    flex: none;
  }

  .room-copies {
    flex: none;
    display: flex;
    gap: 8px;
    padding: 0 20px 14px;
  }

  button.room-copy {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-height: 34px;
    padding: 4px 14px;
    font-size: 13.5px;
    white-space: nowrap;
  }

  .low .room-head {
    padding: 8px 8px 6px 14px;
  }

  .low .room-code {
    font-size: 20px;
    line-height: 28px;
  }

  .low button.room-copy {
    width: 32px;
    min-height: 32px;
    padding: 0;
  }

  .room-scroll {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* A mask and not the sheet's colour: the panel is see-through, and paint on it
     is a darker band over a bright picture. */
  .more .room-body {
    mask-image: linear-gradient(to top, transparent 12px, #000 56px);
  }

  .room-more {
    position: absolute;
    bottom: 0;
    left: 50%;
    display: grid;
    place-items: end center;
    width: 48px;
    height: 26px;
    padding: 0 0 5px;
    color: var(--fg2);
    cursor: pointer;
    transform: translateX(-50%);
  }

  .room-more svg {
    display: block;
    width: 15px;
    height: 15px;
  }

  .room-more:hover {
    color: var(--fg);
  }

  .room-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 2px 20px 18px;
  }

  /* The children keep their height: the box scrolls, it does not squeeze. */
  .room-body > :global(*) {
    flex: none;
  }

  .low .room-body {
    gap: 10px;
    padding: 2px 14px 12px;
  }

  .note-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13px;
    line-height: 18px;
    color: var(--fg2);
    overflow-wrap: break-word;
  }

  .note-text b {
    color: var(--fg);
    font-weight: 500;
    font-size: 14px;
    line-height: 20px;
  }

  /* Two that fit share the row; two that do not stand one over the other, each the full width, so
     neither is left alone on a line of its own at the left. */
  .note-acts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 8px;
  }

  .note-acts > button:not(:only-child) {
    flex: 1 1 auto;
  }

  button.room-sm {
    white-space: nowrap;
    min-height: 30px;
    padding: 4px 12px;
    font-size: 13px;
  }

  .spin {
    flex: none;
    width: 18px;
    height: 18px;
    border: 2px solid var(--line-hi);
    border-top-color: var(--accent-hi);
    border-radius: 50%;
  }

  .room-sub {
    color: var(--fg3);
    font-size: 12.5px;
    line-height: 17px;
    margin: 0;
    overflow-wrap: break-word;
  }

  .room-now {
    display: flex;
    gap: 12px;
    align-items: center;
    min-height: 66px;
    padding: 12px;
    border-radius: var(--r2);
    background: var(--card);
  }

  /* Nothing playing: the same box as a remark, with no fill; the mark and the text where a film's are. */
  .room-now.idle {
    background: transparent;
  }

  .room-now.idle .room-now-mark {
    background: transparent;
    color: var(--fg3);
  }

  .room-now.idle .room-now-title {
    color: var(--fg2);
    font-weight: 400;
  }

  .room-now-mark {
    flex: none;
    display: grid;
    place-items: center;
    width: 42px;
    height: 42px;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg2);
  }

  .room-now-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  /* A title can be a release's name: two lines of it, and the rest is cut. */
  .room-now-title {
    font-weight: 500;
    overflow: hidden;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }

  /* The words over the button: beside it they were a column of four ragged lines. */
  .room-share {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    font-size: 13px;
    line-height: 18px;
  }

  .room-share > button {
    flex: none;
  }

  .room-sub.sent.ok {
    color: var(--ok);
  }

  .room-sub.sent.wait {
    color: var(--warn);
  }

  .room-sub.sent.bad {
    color: var(--error);
  }

  .room-verdict {
    font-size: 12.5px;
    line-height: 17px;
    color: var(--fg2);
  }

  .room-verdict.exact {
    color: var(--ok);
  }

  .room-verdict.mismatch {
    color: var(--warn);
  }

  .room-h {
    display: flex;
    justify-content: space-between;
    margin-bottom: 4px;
    font-weight: 600;
  }

  .room-count {
    color: var(--fg3);
    font-weight: 400;
  }

  /* A heading over a list, not a control: the quiet small words of a settings group. */
  .room-h.quiet {
    color: var(--fg3);
    font-size: 12.5px;
    font-weight: 500;
    line-height: 16px;
  }

  .room-person.room-skel .who {
    background: var(--fill);
  }

  .skel-line {
    width: 40%;
    height: 12px;
    border-radius: 6px;
    background: var(--fill);
  }

  .room-people ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .room-people.stale {
    opacity: 0.75;
  }

  .room-person {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    padding: 5px 0;
  }

  .low .room-person {
    min-height: 40px;
    padding: 3px 0;
  }

  .who {
    position: relative;
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: 50%;
    color: #fff;
    font-size: 14px;
    font-weight: 600;
  }





  .who-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }


  .room-person.away .who,
  .room-person.away .who-name {
    opacity: 0.55;
  }

  .who-line {
    display: flex;
    align-items: baseline;
    min-width: 0;
    white-space: nowrap;
  }

  .who-why {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .who-why.wait {
    color: var(--warn);
  }

  .who-why.bad {
    color: var(--error);
  }

  /* Their connection, three bars: as many lit as it is good, in its colour, so the level reads without
     the colour. Its words are the tooltip. */
  .link-bars {
    flex: none;
    display: flex;
    align-items: flex-end;
    justify-content: center;
    gap: 2px;
    width: 28px;
    height: 28px;
    padding-bottom: 8px;
    color: var(--fg3);
  }

  .link-bars i {
    width: 3px;
    border-radius: 1px;
    background: currentColor;
    opacity: 0.3;
  }

  .link-bars i:nth-child(1) {
    height: 5px;
  }

  .link-bars i:nth-child(2) {
    height: 8px;
  }

  .link-bars i:nth-child(3) {
    height: 11px;
  }

  .link-bars i.on {
    opacity: 1;
  }

  .link-bars.good {
    color: var(--ok);
  }

  .link-bars.fair {
    color: var(--warn);
  }

  .link-bars.poor {
    color: var(--error);
  }

  .link-bars.seeking {
    color: var(--fg2);
  }

  .link-slot {
    flex: none;
    width: 28px;
  }

  .who-name {
    min-width: 0;
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .who-ok {
    flex: none;
    color: var(--ok);
  }

  /* Quiet, never gone: the place stays, so every row's status stands in the same column. */
  .who-more {
    margin-left: -6px;
    opacity: 0.35;
    transition: opacity 0.12s ease;
  }

  .room-person:hover .who-more,
  .room-person:focus-within .who-more,
  .who-more.open {
    opacity: 1;
  }

  /* No pointer to point with: the button stays at its full strength. */
  @media (hover: none) {
    .who-more {
      opacity: 1;
    }
  }

  .who-more-slot {
    flex: none;
    width: 28px;
    margin-left: -6px;
  }

  .who-menu {
    position: absolute;
    top: calc(100% - 6px);
    right: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    min-width: 180px;
    padding: 5px;
    border-radius: var(--r2);
    /* --plate is translucent in the glass themes, and the row under the menu
       read through it; the sheet colour under it keeps its tint and stops that. */
    background: linear-gradient(var(--plate), var(--plate)), rgb(var(--sheet-rgb));
    border: 1px solid var(--plate-line);
    box-shadow: var(--shade);
    outline: none;
  }

  .who-menu .menu-item {
    white-space: nowrap;
  }

  @media (prefers-reduced-motion: reduce) {
    .who-more {
      transition: none;
    }
  }

  /* The rules over the foot, at its right end, under the gear. Opaque as a member's menu is: the
     panel is see-through already. */
  .rules-pop {
    position: absolute;
    right: 12px;
    bottom: 62px;
    z-index: 3;
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: min(300px, calc(100% - 24px));
    max-height: calc(100% - 76px);
    overflow-y: auto;
    padding: 12px 14px;
    border-radius: var(--r2);
    background: linear-gradient(var(--plate), var(--plate)), rgb(var(--sheet-rgb));
    border: 1px solid var(--plate-line);
    box-shadow: var(--shade);
    outline: none;
  }

  /* A low panel has its foot inside the list: the rules hang from the head. */
  .low .rules-pop {
    top: 48px;
    bottom: auto;
    max-height: calc(100% - 56px);
  }

  .rules-pop .room-h {
    margin-bottom: 0;
  }

  .room-rule {
    display: flex;
    align-items: center;
    gap: 14px;
  }

  .room-rule-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .room-rule .switch {
    margin-top: 0;
  }

  .room-rule .switch:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .room-foot {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 20px;
    border-top: 1px solid var(--line);
  }

  .room-leave {
    flex: 1;
    min-height: 32px;
  }

  .room-gear {
    position: relative;
  }

  /* The room is the host's to drive: a guest is told so on the gear too, for the low panel. */
  .gear-mark {
    position: absolute;
    top: 5px;
    right: 5px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent-hi);
  }

  .room-foot.inside {
    padding: 10px 0 0;
  }

  @keyframes room-in {
    from {
      opacity: 0;
      transform: translateX(8px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .roompanel {
      animation: none;
    }
  }
</style>
