<script lang="ts">
  /// The start screen: how to open something, what was being watched, and which
  /// torrents are on disk, in one of three layouts the viewer chooses
  /// (Settings, Appearance; `home-layout.ts` has their arithmetic).
  ///
  /// This file is the frame the parts sit in (`start/NameBlock`, `start/Rail`,
  /// the two kinds of card) and what is drawn outside the scrolling overlay: the
  /// series' episodes, a card's menu, the way back from a removal, the drop
  /// state. Everything that *opens* arrives as a prop: a file, a link or a
  /// torrent all reach into the player, and this component deliberately knows
  /// nothing about it. What the history does with a card (pin, remove, find its
  /// file) is the history's own.
  import { onDestroy, tick, untrack } from 'svelte';

  import { revealItemInDir } from '$host/app';
  import { open as pickPath } from '$host/dialogs';

  import { withFileDialog } from '$lib/chrome.svelte';
  import { keepFocusInView } from '$lib/dom';
  import {
    forgetRecents,
    history,
    relocateRecent,
    seenLimit,
    setPinned,
    undoForget,
    wantPosters,
    type PosterAsk,
  } from '$lib/history.svelte';
  import { CAPTION, GAP, TORRENT_GAP, TORRENT_PICTURE, gridCard, homeSize, inView, listIn, posterWidth, railLength, tabIn, tabsOf, torrentGrid, type HomeTab } from '$lib/home-layout';
  import { endSearch, home, resetHome, setHomeTab, shownOnHome } from '$lib/home.svelte';
  import { locale, t } from '$lib/i18n.svelte';
  import { naturalOrder } from '$lib/music';
  import { isPluginRef } from '$lib/plugins/sources';
  import { newWindow, openInNewWindow } from '$lib/new-window.svelte';
  import { plugins } from '$lib/plugins/runtime.svelte';
  import { openPluginSection } from '$lib/plugins/section.svelte';
  import { sectionTitle } from '$lib/plugins/words';
  import { addToQueue, itemOf } from '$lib/queue-mix.svelte';
  import { overlays } from '$lib/overlays.svelte';
  import { savedPlaylists } from '$lib/saved-playlists.svelte';
  import { showOsd } from '$lib/osd.svelte';
  import { whatsNewBadge } from '$lib/whats-new.svelte';
  import { openPost, startEntry } from '$lib/announce.svelte';
  import { localize } from '$lib/announce/feed';
  import { chrome } from '$lib/chrome.svelte';
  import { IS_MAC } from '$lib/platform';
  import { answers, groupRecents, groupTitle, homeOrder, pinnedFirst, searchGroups, searchWords, seenCards, torrentFrame, type RecentGroup } from '$lib/recents';
  import { canReveal, revealSource } from '$lib/reveal';
  import { isLocalFile } from '$lib/source';
  import {
    rememberedTorrents,
    torrentIsPlaying,
    watchedFiles,
    type RememberedTorrent,
    type TorrentRow,
  } from '$lib/torrent.svelte';
  import { fmtSize } from '$lib/units';
  import type { FeedItem } from '$lib/feed';

  import CardMenu, { type CardMenuState, type MenuRow } from './start/CardMenu.svelte';
  import DropHint from './start/DropHint.svelte';
  import Glyph from './start/Glyph.svelte';
  import NameBlock from './start/NameBlock.svelte';
  import Rail from './start/Rail.svelte';
  import RecentCard from './start/RecentCard.svelte';
  import SearchField from './start/SearchField.svelte';
  import SeriesDialog from './start/SeriesDialog.svelte';
  import TorrentCard from './start/TorrentCard.svelte';
  import { catalogArt, lookUpCatalogArt } from '$lib/torrent/card-art.svelte';
  import { recentFilm, torrentWords } from '$lib/torrent-title';
  import { backdropUrl, canLookUpArt, catalog, coversOn, posterUrl, setCoverLookup } from '$lib/catalog.svelte';
  import {
    backfillCovers,
    coverMenuOf,
    coverOfItem,
    coverOfTorrent,
    coverRowsEntered,
    covers,
    lookAgain,
    rejectCover,
    renewCovers,
    stopLookingUp,
    subjectOfItem,
    subjectOfTorrent,
    undoCover,
    type Subject,
  } from '$lib/covers/covers.svelte';
  import CoverDialog from './start/CoverDialog.svelte';

  interface Props {
    torrentRows: TorrentRow[];
    torrentTotal: number;
    torrentBusy: string | null;
    torrentOpening: string | null;
    /// Newer uploads found in the feeds torrents came from, by info hash.
    feedUpdates: Record<string, FeedItem>;
    /// The torrent whose feed is being read for the update button.
    feedChecking: string | null;
    torrentResume: (row: TorrentRow) => { name: string; pos: number; dur: number; index: number } | null;
    onOpenFile: () => void;
    onOpenLink: () => void;
    /// Null while the catalog is switched off, which is the default — the
    /// button is then not drawn at all rather than drawn and disabled. A
    /// disabled control invites a click and then explains; an absent one is
    /// honest about a feature nobody has turned on.
    onOpenCatalog: (() => void) | null;
    onOpenRoom: () => void;
    onOpenSettings: () => void;
    onHistorySettings: () => void;
    onOpenRecent: (source: { id: string; path: string }) => void;
    onOpenTorrent: (row: TorrentRow) => void;
    onUpdateTorrent: (known: RememberedTorrent) => void;
    onDeleteTorrent: (row: TorrentRow) => void;
    onDeleteWatched: (row: TorrentRow) => void;
  }

  let {
    torrentRows,
    torrentTotal,
    torrentBusy,
    torrentOpening,
    feedUpdates,
    feedChecking,
    torrentResume,
    onOpenFile,
    onOpenLink,
    onOpenCatalog,
    onOpenRoom,
    onOpenSettings,
    onHistorySettings,
    onOpenRecent,
    onOpenTorrent,
    onUpdateTorrent,
    onDeleteTorrent,
    onDeleteWatched,
  }: Props = $props();

  // ---- What stands where ----

  let windowW = $state(window.innerWidth);
  let windowH = $state(window.innerHeight);
  const size = $derived(homeSize(home.layout, windowW, windowH));

  /// What the lists and the search are made of: all the history holds, or what lies in the folders
  /// chosen for this screen. What asks about one source (a torrent's frame) reads the whole.
  const shown = $derived(shownOnHome(history.recent));
  /// What "continue watching" is made of; the rest of the list is in "Recently watched" alone.
  const listed = $derived(shown.filter((r) => !r.seenOnly));
  /// The torrents' record by info hash, as it is now: read again whenever it is written, purged or
  /// cleared (`history.stores`) and whenever the folder rules change (`rememberedTorrents` asks them).
  /// What a card is called by and what a search finds it by come from here, never from the row's
  /// snapshot, so erasing the record takes them off the screen at once.
  const records = $derived.by(() => {
    void history.stores;
    return new Map(rememberedTorrents().map((e) => [e.infoHash.toLowerCase(), e]));
  });
  const recordOf = (row: TorrentRow): RememberedTorrent | null => (row.info_hash ? (records.get(row.info_hash.toLowerCase()) ?? null) : null);

  /// Each card called by its film where the catalog said which (`recentFilm`), as a torrent's own
  /// card is: the torrents' record read once for the list rather than once a card. Then, where the
  /// catalog names none, by the title the cover lookup accepted (`coverOfItem`; a question is not one).
  function named(list: RecentGroup[]): RecentGroup[] {
    const lookup = coversOn();
    if (!lookup && !list.some((g) => g.head.id.startsWith('torrent:'))) return list;
    return list.map((g) => {
      const film = g.head.id.startsWith('torrent:') ? recentFilm(g.head.id, (hash) => records.get(hash)) : null;
      const found = !film && lookup ? coverOfItem(g.head) : null;
      const cover = found && !found.ask ? found.title : null;
      return film || cover ? { ...g, film, cover } : g;
    });
  }
  const groups = $derived(named(groupRecents(listed)));
  /// "Recently watched": one card per file, newest first.
  const seen = $derived(history.prefs.enabled ? named(seenCards(shown, seenLimit())) : []);
  const ordered = $derived(homeOrder(groups));
  const query = $derived(home.searching ? home.query.trim() : '');
  const hits = $derived(query ? searchGroups(groups, query) : null);
  const rows = $derived(query ? torrentRows.filter((row) => answers(torrentWords({ known: recordOf(row), name: row.name }, torrentTitle(row)), searchWords(query))) : torrentRows);
  const first = $derived(history.prefs.enabled && !history.recent.length && !torrentRows.length);
  const series = $derived(home.series === null ? null : (groups.find((g) => g.key === home.series) ?? null));

  /// What is offered at all, whatever a search leaves of it.
  const has = $derived({ recent: history.prefs.enabled && groups.length > 0, seen: seen.length > 0, torrents: torrentRows.length > 0 });
  /// The tab that is up in the centered layout, and the tabs it has.
  const tab = $derived(tabIn(home.tab, has));
  const tabs = $derived(tabsOf(has));
  const tabbed = $derived(tabs.length > 1);
  /// The other two layouts: which of the two lists of what was watched is up over their rail.
  const list = $derived(listIn(home.tab, has));
  const listTabs = $derived<HomeTab[]>(has.recent && has.seen ? ['recent', 'seen'] : []);
  /// The list that is up, whichever the layout.
  const shownList = $derived(size.layout === 'center' ? tab : list);
  /// The centered layout's panel and the rest of the screen are one window's height; the whole list,
  /// and a low window, scroll from the top.
  const paged = $derived(size.layout === 'center' && !home.all && !size.low);

  /// What the cards of the screen are, in its order: what was found, everything, or the rail's.
  const cards = $derived(hits ?? (home.all ? pinnedFirst(groups) : ordered));
  const found = $derived(!query ? '' : t('start.search_hits', { n: (hits?.length ?? 0) + rows.length }));

  /// How far the rails are scrolled: what is asked for follows it.
  let recentX = $state(0);
  let seenX = $state(0);
  let torrentX = $state(0);

  /// The torrents that are on the screen. In a column four stand before the rest is asked for.
  const FIRST = 4;
  let every = $state(false);
  const torrents = $derived(size.layout === 'center' || every || query ? rows : rows.slice(0, FIRST));
  const torrentsShown = $derived(size.layout === 'center' ? (tab === 'torrents' && !home.all) || !!query : !home.all || !!query);
  const recentsShown = $derived(shownList === 'recent' || home.all || !!query);
  const seenShown = $derived(has.seen && shownList === 'seen' && !home.all && !query);
  const grid = $derived(torrentGrid(size.body, torrents.length));

  const reach = $derived(inView(recentX, size));
  /// The pictures of what is on screen, each at the width its card draws it (`posterWidth`): a
  /// recent card of the rail or of the grid (the whole list, or a search outside the centered
  /// layout), or a torrent's picture. An entry shown by two cards has one picture, so it is asked
  /// once, at the wider of the two.
  const wanted = $derived.by((): PosterAsk[] => {
    const scale = window.devicePixelRatio || 1;
    const inGrid = home.all || (!!hits && size.layout !== 'center');
    const wide = size.large && !home.all;
    const card = posterWidth(inGrid ? gridCard(size.body, size.columns) : size.card, scale);
    // A torrent stands in the centered layout's rail as a card of the rail, and everywhere else in the grid's row card.
    const inRail = size.layout === 'center' && !home.all;
    const picture = posterWidth(inRail ? size.card : TORRENT_PICTURE, scale);
    const asks = new Map<string, PosterAsk>();
    const ask = (id: string, width: number) => {
      const had = asks.get(id);
      if (!had || had.width < width) asks.set(id, { id, width, wide });
    };
    if (has.recent && recentsShown) for (const g of hits || home.all ? cards : cards.slice(0, reach)) ask(g.head.id, card);
    if (seenShown) for (const g of seen.slice(0, inView(seenX, size))) ask(g.head.id, posterWidth(size.card, scale));
    // Any entry of the torrent, "Recently watched" too: a film finished keeps its frame.
    if (torrentsShown)
      for (const row of torrents) {
        const id = torrentFrame(history.recent, row.info_hash)?.id;
        if (id) ask(id, picture);
      }
    return [...asks.values()];
  });
  const wantedKey = $derived(wanted.map((a) => `${a.id}\t${a.width}\t${a.wide}`).join('\n'));
  $effect(() => {
    void wantedKey;
    // Whatever the list says about an entry may have changed with it.
    void history.recent;
    untrack(() => void wantPosters(wanted));
  });

  /// A torrent card with no frame of the film yet shows the catalog's picture of its title
  /// (`catalogArt`); a torrent opened from the catalog before its origin kept one is looked up, once.
  /// Run again when the catalog becomes askable (the panel read its configuration, the switch).
  $effect(() => {
    if (!torrentsShown || !canLookUpArt()) return;
    const bare = torrents.filter((row) => !torrentFrame(history.recent, row.info_hash)?.poster);
    untrack(() => void lookUpCatalogArt(bare));
  });

  /// A torrent added this run is looked up for its cover as a file entering the history is (covers):
  /// never one only because the start screen showed it.
  $effect(() => {
    if (!coversOn()) return;
    const list = torrentRows;
    untrack(() => coverRowsEntered(list));
  });

  /// What was kept from TMDB is read again before it is half a year old, the longest their terms
  /// let it be kept (`renewCovers`): by the id already found, never by a name.
  $effect(() => {
    void history.recent;
    void coversOn();
    untrack(renewCovers);
  });

  /// The one question about covers, on the home screen, until it is answered: asked only where it
  /// can mean something (the catalog on, the history kept, something on the screen to cover).
  const askCovers = $derived(
    catalog.enabled && !catalog.suppressed && catalog.coverLookup === null && history.prefs.enabled && (groups.length > 0 || torrentRows.length > 0),
  );

  onDestroy(resetHome);


  // ---- The search ----

  let searchButton = $state<HTMLButtonElement | undefined>();

  async function closeSearch() {
    endSearch();
    await tick();
    searchButton?.focus();
  }

  // ---- The tabs ----

  function tabKey(e: KeyboardEvent, ids: HomeTab[], current: HomeTab | null) {
    const now = Math.max(0, ids.indexOf(current ?? ids[0]));
    const to = { ArrowLeft: now - 1, ArrowRight: now + 1, Home: 0, End: ids.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    const next = ids[(to + ids.length) % ids.length];
    setHomeTab(next);
    document.getElementById(`home-tab-${next}`)?.focus();
  }

  const TAB_NAMES = { recent: 'start.recent', seen: 'start.seen', torrents: 'start.torrents' } as const;

  // ---- Plugins ----

  /// The sections of the plugins that are on, as ways in beside the catalog's. Their names are read
  /// from the packages: no plugin runs to be listed here.
  const pluginWays = $derived(
    plugins.active.flatMap((plugin) =>
      (plugin.manifest.sections ?? []).map((section) => ({
        key: `${plugin.manifest.id}/${section.id}`,
        label: sectionTitle(plugin, locale(), section.id),
        glyph: plugin.manifest.glyph ?? null,
        icon: plugin.manifest.icon ?? null,
        open: () => openPluginSection(plugin.manifest.id, section.id),
      })),
    ),
  );

  // ---- What a card does ----

  function openGroup(group: RecentGroup) {
    onOpenRecent(group.head);
  }

  async function locate(group: RecentGroup) {
    const path = await withFileDialog(() => pickPath({ multiple: false })).catch(() => null);
    if (!path) return;
    if (!(await relocateRecent(group.head, path))) showOsd(t('start.locate_private'));
  }

  function openSource(source: { id: string; path: string }) {
    home.series = null;
    onOpenRecent(source);
  }

  // ---- A card's menu ----

  type At = { anchor: HTMLElement } | { x: number; y: number };
  let menu = $state.raw<(CardMenuState & { key: string }) | null>(null);

  function closeMenu() {
    menu = null;
  }

  function openMenu(key: string, at: At, keyboard: boolean, list: MenuRow[], title?: string) {
    const anchor = 'anchor' in at ? at.anchor : undefined;
    if (anchor && menu?.key === key && menu.anchor) return closeMenu();
    const rows = list.map((row) => ({
      ...row,
      act: () => {
        closeMenu();
        row.act();
      },
    }));
    // A menu that was open goes with its own place and its own way back.
    menu = null;
    void tick().then(() => (menu = { key, title, rows, anchor, point: 'anchor' in at ? undefined : at, keyboard }));
  }

  // ---- Covers ----

  /// A torrent's cover: the catalog's picture of the release it was opened from first, then what the
  /// lookup found. A question is not shown on a torrent's card; it waits for its files' cards.
  function torrentArt(row: TorrentRow): string | null {
    const found = coverOfTorrent(row);
    return catalogArt(row) ?? (found && !found.ask ? (backdropUrl(found.backdrop) ?? posterUrl(found.poster)) : null);
  }

  function torrentTitle(row: TorrentRow): string | null {
    const found = coverOfTorrent(row);
    return found && !found.ask ? found.title : null;
  }


  /// "Find a cover…" is open for this card.
  let coverFind = $state.raw<{ subject: Subject; item: Parameters<typeof subjectOfItem>[0] | null } | null>(null);

  /// The cover rows of a card's menu: nothing while the lookup is off or the card's name may not be sent.
  function coverRows(subject: Subject, item: Parameters<typeof subjectOfItem>[0] | null, stop: 'covers.stop_series' | 'covers.stop_file' | 'covers.stop_torrent', name: string): MenuRow[] {
    const { entry, speakable } = coverMenuOf(subject);
    if (!speakable) return [];
    if (entry?.state === 'off') return [{ glyph: 'refresh', name: t('covers.look_again'), parted: true, act: () => lookAgain(subject) }];
    const list: MenuRow[] = [];
    const shown = (entry?.state === 'match' || entry?.state === 'ask') && !!entry.id;
    if (shown) list.push({ glyph: 'hidden', name: t('covers.wrong'), act: () => rejectCover(subject.scope, name) });
    list.push({ glyph: 'search', name: t('covers.find'), act: () => (coverFind = { subject, item }) });
    list.push({ glyph: 'cross', name: t(stop), act: () => stopLookingUp(subject.scope, true) });
    list[0] = { ...list[0], parted: true };
    return list;
  }

  /// What a card adds to the queue: its film, or its series' ones there are, in their order.
  function queueable(group: RecentGroup) {
    return [...group.items]
      .filter((item) => !item.missing)
      .sort((a, b) => naturalOrder.compare(a.path, b.path))
      .flatMap((item) => itemOf({ path: isPluginRef(item.id) ? item.id : item.path, title: item.title ?? '', named: !!item.title }) ?? []);
  }

  /// `single`: a card of "Recently watched", which is one file even when it is an episode.
  function recentMenu(group: RecentGroup, at: At, keyboard: boolean, single = false) {
    const list: MenuRow[] = [];
    if (group.missing) list.push({ glyph: 'folder', name: t('start.locate_file'), act: () => void locate(group) });
    if (group.series && !group.missing && !single) list.push({ glyph: 'list', name: t('start.episodes'), act: () => (home.series = group.key) });
    // A file on disk only: a new window is started with paths, as the system would start it, and
    // a torrent's remembered address is of a server that may be gone (`openRecent` finds it again).
    if (newWindow.available && !group.missing && isLocalFile(group.head.path)) {
      list.push({ glyph: 'play', name: t('start.new_window'), act: () => void openInNewWindow([group.head.path]) });
    }
    const films = group.missing ? [] : queueable(group);
    if (films.length) list.push({ glyph: 'queue', name: t('queue.add'), act: () => void addToQueue(films) });
    list.push({ glyph: 'pin', name: t(group.pinned ? 'start.unpin' : 'start.pin'), act: () => setPinned(group.items, !group.pinned) });
    if (!group.missing && canReveal(group.head.path)) {
      list.push({
        glyph: 'folder',
        name: t(IS_MAC ? 'ctx.reveal_mac' : 'ctx.reveal_win'),
        act: () => void revealSource(group.head.path).catch(() => {}),
      });
    }
    if (!group.missing) {
      const name = groupTitle(group);
      list.push(...coverRows(subjectOfItem(group.head), group.head, group.series && !single ? 'covers.stop_series' : 'covers.stop_file', name));
    }
    list.push({ glyph: 'cross', name: t('start.forget'), parted: true, act: () => forgetRecents(group.items, groupTitle(group)) });
    openMenu(group.key, at, keyboard, list);
  }

  function torrentMenu(row: TorrentRow, at: At, keyboard: boolean) {
    const known = row.known;
    const update = row.info_hash ? feedUpdates[row.info_hash] : undefined;
    const playing = torrentIsPlaying(row);
    // Where the files are is a question these cards raise: the folder is in a cache directory under an
    // info-hash name that nobody would find by browsing.
    const list: MenuRow[] = [
      {
        glyph: 'folder',
        name: t(IS_MAC ? 'start.torrent_reveal_mac' : 'start.torrent_reveal_win'),
        act: () => void revealItemInDir(row.path),
      },
    ];
    if (known) {
      list.push({ glyph: 'queue', name: t('queue.add'), act: () => void addToQueue([{ src: known.magnet, hash: known.infoHash, title: row.name ?? known.name ?? undefined }]) });
      list.push({
        glyph: update ? 'plus' : 'refresh',
        name: t('torrent.update'),
        why: feedChecking === known.infoHash ? t('torrent.update_tip_feed') : undefined,
        act: () => onUpdateTorrent(known),
      });
    }
    if (row.info_hash) list.push(...coverRows(subjectOfTorrent(row.info_hash, row.name), null, 'covers.stop_torrent', row.name ?? ''));
    list.push({
      glyph: 'trash',
      name: t('start.torrent_delete'),
      parted: true,
      danger: true,
      why: playing ? t('start.torrent_playing') : undefined,
      act: () => deleteMenu(row, at, keyboard),
    });
    openMenu(row.folder, at, keyboard, list);
  }

  /// What to delete: a question of its own, in the same place, before anything is.
  function deleteMenu(row: TorrentRow, at: At, keyboard: boolean) {
    const seen = row.info_hash ? watchedFiles(row.info_hash).size : 0;
    const list: MenuRow[] = [{ glyph: 'trash', name: t('start.torrent_delete_all'), danger: true, act: () => onDeleteTorrent(row) }];
    if (seen > 0) list.unshift({ glyph: 'check', name: t('start.torrent_delete_watched', { count: seen }), act: () => onDeleteWatched(row) });
    openMenu(row.folder, at, keyboard, list, t('start.torrent_delete_what'));
  }

  /// What the undo plate leaves free at each side of the title bar: the bar's own clusters, and on
  /// macOS the window's buttons, which are not of the page.
  const undoSide = $derived(Math.max(chrome.barSide, IS_MAC ? 97 : 0));

  /// The announcement feed's badge (announce.svelte.ts), when "What's new" has nothing to say: that
  /// one is this copy's own and goes once its notes are opened.
  function feedBadge() {
    const entry = startEntry();
    if (!entry) return undefined;
    const lang = locale();
    return {
      tag: entry.tag ? localize(entry.tag, lang) : undefined,
      text: localize(entry.short, lang),
      quiet: entry.show.start?.emphasis === 'quiet',
      onclick: () => openPost(entry),
    };
  }
</script>

<svelte:window
  onresize={() => {
    windowW = window.innerWidth;
    windowH = window.innerHeight;
  }}
/>

{#snippet nameBlock(left: boolean)}
  <NameBlock {left} size={size.size} low={size.low} {first} news={whatsNewBadge() ?? feedBadge()} {onOpenFile} {onOpenLink} {onOpenCatalog} sections={pluginWays} onOpenPlaylists={savedPlaylists().length ? () => (overlays.playlists = true) : null} {onOpenRoom} {onOpenSettings} />
{/snippet}

{#snippet offNote()}
  {#if !history.prefs.enabled}
    <div class="home-off">
      <div class="off-text">
        <div class="off-title">{t('start.off_title')}</div>
        <div class="off-hint">{t('start.off_text')}</div>
      </div>
      <button class="btn-outline btn-sm" onclick={onHistorySettings}>{t('start.off_button')}</button>
    </div>
  {/if}
{/snippet}

{#snippet coverAsk()}
  {#if askCovers}
    <div class="home-off" role="group" aria-label={t('covers.ask_title')}>
      <div class="off-text">
        <div class="off-title">{t('covers.ask_title')}</div>
        <div class="off-hint">{t('covers.ask_text')}</div>
      </div>
      <div class="ask-buttons">
        <button class="btn-outline btn-sm" onclick={() => setCoverLookup(false)}>{t('covers.ask_no')}</button>
        <button
          class="btn-fill btn-sm"
          onclick={() => {
            setCoverLookup(true);
            backfillCovers();
          }}>{t('covers.ask_yes')}</button
        >
      </div>
    </div>
  {/if}
{/snippet}

{#snippet recentCard(group: RecentGroup, width: number)}
  <RecentCard {group} {width} {query} open={menu?.key === group.key} onOpen={openGroup} onLocate={(g) => void locate(g)} onMenu={recentMenu} />
{/snippet}

<!-- "Recently watched": one rail, as long as the list the viewer chose to keep. -->
{#snippet seenRail(centered: boolean)}
  <Rail
    label={t('start.seen')}
    height={size.rail}
    view={size.view}
    length={railLength(seen.length, size.card, GAP, size.railPad)}
    pad={size.railPad}
    ground="var(--base-rgb)"
    gap={GAP}
    arrow={(size.rail - CAPTION) / 2}
    {centered}
    bind:x={seenX}
  >
    {#each seen as group (group.key)}
      <RecentCard
        {group}
        width={size.card}
        open={menu?.key === group.key}
        onOpen={openGroup}
        onLocate={(g) => void locate(g)}
        onMenu={(g, at, keyboard) => recentMenu(g, at, keyboard, true)}
      />
    {/each}
  </Rail>
{/snippet}

{#snippet tabButtons(ids: HomeTab[], current: HomeTab | null)}
  <div class="tabs" role="tablist" aria-label={t('start.home_lists')}>
    {#each ids as id (id)}
      <button
        class="tab"
        class:on={current === id}
        id="home-tab-{id}"
        role="tab"
        aria-selected={current === id}
        aria-controls="home-tabpanel"
        tabindex={current === id ? 0 : -1}
        onclick={() => setHomeTab(id)}
        onkeydown={(e) => tabKey(e, ids, current)}
      >
        {t(TAB_NAMES[id])}{#if id === 'torrents'}<span class="tab-size">{fmtSize(torrentTotal)}</span>{/if}
      </button>
    {/each}
  </div>
{/snippet}

{#snippet torrentCard(row: TorrentRow, width: number, tall: boolean)}
  <TorrentCard
    {row}
    {width}
    {tall}
    frame={torrentFrame(history.recent, row.info_hash)?.poster ?? null}
    art={torrentArt(row)}
    title={torrentTitle(row)}
    resume={torrentResume(row)}
    record={recordOf(row)}
    update={(row.info_hash ? feedUpdates[row.info_hash]?.title : null) ?? null}
    opening={torrentOpening === row.folder}
    busy={torrentBusy === row.folder}
    open={menu?.key === row.folder}
    onOpen={() => onOpenTorrent(row)}
    onMenu={(at, keyboard) => torrentMenu(row, at, keyboard)}
  />
{/snippet}

<!-- What a search found in a rail stands before the torrents it found, in the same one. -->
{#snippet recentRail(withTorrents: boolean, centered: boolean)}
  <Rail
    label={t('start.recent')}
    height={size.rail}
    view={size.view}
    length={railLength(cards.length, size.card, GAP, size.railPad) +
      (withTorrents && rows.length ? rows.length * (size.card + GAP) + (cards.length ? 0 : size.railPad.left + size.railPad.right - GAP) : 0)}
    pad={size.railPad}
    ground="var(--base-rgb)"
    gap={GAP}
    arrow={(size.rail - CAPTION) / 2}
    {centered}
    bind:x={recentX}
  >
    {#each cards as group (group.key)}
      {@render recentCard(group, size.card)}
    {/each}
    {#if withTorrents}
      {#each rows as row (row.folder)}
        {@render torrentCard(row, size.card, true)}
      {/each}
    {/if}
  </Rail>
{/snippet}

{#snippet recentGrid()}
  <div class="rgrid" role="list" aria-label={t('start.recent')} style="grid-template-columns: repeat({size.columns}, 1fr)">
    {#each cards as group (group.key)}
      {@render recentCard(group, gridCard(size.body, size.columns))}
    {/each}
  </div>
{/snippet}

{#snippet searchButtonOf()}
  <button class="iconbtn" data-tip={t('start.search')} data-tip-below aria-label={t('start.search')} bind:this={searchButton} onclick={() => (home.searching = true)}>
    <Glyph name="search" />
  </button>
{/snippet}

{#snippet allButton()}
  {#if !home.all && groups.length > 1 && shownList === 'recent'}
    <button class="btn-quiet head-all" onclick={() => (home.all = true)}>{t('start.all', { n: groups.length })}</button>
  {/if}
{/snippet}

{#snippet backButton()}
  <button class="iconbtn" data-tip={t('start.back_home')} data-tip-below aria-label={t('start.back_home')} onclick={() => (home.all = false)}>
    <Glyph name="back" />
  </button>
{/snippet}

{#snippet nothing()}
  <div class="home-none" style="min-height: {size.rail}px">{t('start.search_none', { query })}</div>
{/snippet}

<!-- The centered layout's panel: two tabs over one rail, one height whichever is up. -->
{#snippet panel()}
  <section class="home-panel">
    {#if home.searching}
      <div class="panel-head search" style="padding: 0 {size.pad}px">
        <div class="panel-search"><SearchField {found} onclose={closeSearch} /></div>
      </div>
    {:else}
      <div class="panel-head" style="padding: 0 {size.pad}px">
        {#if home.all}
          {@render backButton()}
          <h2 class="head-name">{t('start.all_title')}</h2>
        {:else if tabbed}
          {@render tabButtons(tabs, tab)}
        {:else if has.recent}
          <h2 class="head-name">{t('start.recent')}</h2>
        {:else if has.seen}
          <h2 class="head-name">{t('start.seen')}</h2>
        {:else}
          <h2 class="head-name">{t('start.torrents')}</h2>
          <span class="head-size">{fmtSize(torrentTotal)}</span>
        {/if}
        {#if has.recent && (shownList !== 'seen' || home.all)}
          <div class="head-right">{@render searchButtonOf()}{@render allButton()}</div>
        {/if}
      </div>
    {/if}
    <div class="panel-body" id="home-tabpanel" role={tabbed && !home.all && !home.searching ? 'tabpanel' : undefined} aria-labelledby={tabbed && !home.all && !home.searching ? `home-tab-${tab}` : undefined}>
      {#if query && !cards.length && !rows.length}
        {@render nothing()}
      {:else if home.all}
        <div style="padding: 0 {size.pad}px">
          {@render recentGrid()}
          {#if query && rows.length}{@render torrentGridOf()}{/if}
        </div>
      {:else if tab === 'seen' && !query}
        {@render seenRail(false)}
      {:else if tab === 'torrents' && !query}
        <Rail
          label={t('start.torrents')}
          height={size.rail}
          view={size.view}
          length={railLength(rows.length, size.card, GAP, size.railPad)}
          pad={size.railPad}
          ground="var(--base-rgb)"
          gap={GAP}
          arrow={(size.rail - CAPTION) / 2}
          bind:x={torrentX}
        >
          {#each rows as row (row.folder)}
            {@render torrentCard(row, size.card, true)}
          {/each}
        </Rail>
      {:else}
        {@render recentRail(!!query, false)}
      {/if}
    </div>
  </section>
{/snippet}

<!-- The other two: the recents under a heading, the torrents under theirs. -->
{#snippet recents(centered: boolean)}
  <section class="recents">
    {#if home.searching}
      <div class="sec-head"><SearchField {found} onclose={closeSearch} /></div>
    {:else}
      <div class="sec-head" class:centered>
        {#if home.all}
          {@render backButton()}
          <h2 class="head-name">{t('start.all_title')}</h2>
        {:else if listTabs.length}
          {@render tabButtons(listTabs, list)}
        {:else}
          <h2 class="head-name">{t(list === 'seen' ? 'start.seen' : 'start.recent')}</h2>
        {/if}
        {#if has.recent && (list === 'recent' || home.all)}
          <div class="head-right">{@render searchButtonOf()}{@render allButton()}</div>
        {/if}
      </div>
    {/if}
    <div id="home-tabpanel" role={listTabs.length && !home.all && !home.searching ? 'tabpanel' : undefined} aria-labelledby={listTabs.length && !home.all && !home.searching ? `home-tab-${list}` : undefined}>
      {#if query && !cards.length && !rows.length}
        {@render nothing()}
      {:else if hits || home.all}
        {@render recentGrid()}
      {:else if list === 'seen'}
        {@render seenRail(centered)}
      {:else}
        {@render recentRail(false, centered)}
      {/if}
    </div>
  </section>
{/snippet}

{#snippet torrentGridOf()}
  <div class="tgrid" role="list" aria-label={t('start.torrents')} style="width: {grid.columns * grid.width + (grid.columns - 1) * TORRENT_GAP}px; gap: {TORRENT_GAP}px">
    {#each torrents as row (row.folder)}
      {@render torrentCard(row, grid.width, false)}
    {/each}
  </div>
{/snippet}

{#snippet torrentSection(centered: boolean)}
  {#if torrents.length && torrentsShown}
    <section class="torrents" class:centered style={centered ? `width: ${grid.columns * grid.width + (grid.columns - 1) * TORRENT_GAP}px` : ''}>
      <div class="sec-head" class:centered>
        <h2 class="head-name">{t('start.torrents')}</h2>
        <span class="head-size">{fmtSize(torrentTotal)}</span>
        {#if rows.length > torrents.length}
          <div class="head-right"><button class="btn-quiet head-all" onclick={() => (every = true)}>{t('start.all', { n: rows.length })}</button></div>
        {/if}
      </div>
      {@render torrentGridOf()}
    </section>
  {/if}
{/snippet}

<div class="overlay start scrollable" onfocusin={keepFocusInView}>
  <!-- The padding lives on the inner wrapper: a scroll container's own bottom padding is not part of
       what scrolls. -->
  {#if !has.recent && !has.seen && !has.torrents}
    <div class="home-page alone {size.size}" class:low={size.low}>
      {@render nameBlock(false)}
      {@render offNote()}
      {@render coverAsk()}
    </div>
  {:else if size.layout === 'center'}
    <div class="home-page center {size.size}" class:paged class:low={size.low}>
      <div class="center-top">
        {@render nameBlock(false)}
        {@render offNote()}
        {@render coverAsk()}
      </div>
      {@render panel()}
    </div>
  {:else if size.layout === 'columns'}
    <div class="home-page columns {size.size}">
      <div class="home-aside" style="width: {size.aside}px">
        {@render nameBlock(true)}
        {@render offNote()}
        {@render coverAsk()}
      </div>
      <div class="main" style="width: {size.body + size.railPad.right}px; padding-right: {size.railPad.right}px">
        {#if has.recent || has.seen}{@render recents(false)}{/if}
        {@render torrentSection(false)}
      </div>
    </div>
  {:else}
    <div class="home-page classic {size.size}" class:low={size.low}>
      {@render nameBlock(false)}
      {@render offNote()}
      {@render coverAsk()}
      <div class="column" style="width: {size.body}px">
        {#if has.recent || has.seen}{@render recents(true)}{/if}
        {@render torrentSection(true)}
      </div>
    </div>
  {/if}
</div>

{#if series}
  <SeriesDialog group={series} onOpen={openSource} onclose={() => (home.series = null)} />
{/if}

{#if coverFind}
  <CoverDialog subject={coverFind.subject} item={coverFind.item} onclose={() => (coverFind = null)} />
{/if}

{#if covers.undo}
  <div class="undo" style:--side="{undoSide}px" role="status">
    <span class="undo-text">{t('covers.removed', { name: covers.undo.name })}</span>
    <button class="btn-fill undo-btn" onclick={undoCover}>{t('start.undo')}</button>
  </div>
{/if}

{#if history.removedName !== null}
  <div class="undo" style:--side="{undoSide}px" role="status">
    <span class="undo-text">{t('start.removed', { name: history.removedName })}</span>
    <button class="btn-fill undo-btn" onclick={undoForget}>{t('start.undo')}</button>
  </div>
{/if}

{#if home.dragging}
  <DropHint />
{/if}

{#if menu}
  <CardMenu {menu} onclose={closeMenu} />
{/if}

<style>
  /* flex, not the grid inherited from .overlay: that one sizes the column from
     its content, i.e. from the cards, and they would move as the pictures of
     them arrive. Below the title bar (48px). */
  .overlay.start {
    top: 48px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-start;
    overflow-x: hidden;
    overflow-y: auto;
  }

  .overlay.start > * {
    flex: none;
  }

  .home-page {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    min-height: 100%;
  }

  .home-page > :global(*) {
    flex: none;
  }

  .home-page.alone {
    justify-content: center;
    gap: 26px;
    padding: 0 20px 40px;
  }

  .home-page.alone.low {
    padding-bottom: 14px;
  }

  /* ---- The name in the middle, the panel along the bottom ---- */

  .home-page.center {
    padding-bottom: 22px;
  }

  /* Between the title bar and the panel; nothing grows, the space around it does. */
  .center-top {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 20px;
    width: 100%;
    margin: auto 0;
    padding: 0 20px 12px;
  }

  .home-page.center:not(.paged) .center-top {
    margin: 0;
    padding: 10px 20px 24px;
  }

  .home-page.center.low .center-top {
    padding: 0 20px 14px;
  }

  .home-panel {
    width: 100%;
  }

  .panel-head {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 34px;
    margin-bottom: 12px;
  }

  .panel-head.search {
    justify-content: center;
  }

  .panel-search {
    flex: none;
    width: 100%;
    max-width: 560px;
  }

  .tabs {
    display: flex;
    flex: none;
    align-items: center;
    gap: 22px;
  }

  .home-page.narrow .tabs {
    gap: 16px;
  }

  .tab {
    min-height: 30px;
    border-radius: 6px;
    color: var(--fg3);
    font-size: 14px;
    line-height: 20px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .tab:hover,
  .tab.on {
    color: var(--fg);
  }

  .tab-size,
  .head-size {
    color: var(--fg3);
    font-size: 13px;
    font-weight: 400;
    white-space: nowrap;
  }

  .tab-size {
    margin-left: 7px;
  }

  .head-name {
    flex: none;
    margin: 0;
    color: var(--fg);
    font-size: 14px;
    line-height: 20px;
    font-weight: 500;
    white-space: nowrap;
  }

  .head-right {
    display: flex;
    flex: none;
    align-items: center;
    gap: 2px;
    margin-left: auto;
  }

  /* Its word ends on the line the cards end on. */
  .head-all {
    margin-right: -12px;
  }

  .home-none {
    padding: 14px 20px 0;
    color: var(--fg2);
    font-size: 14px;
    line-height: 20px;
    text-align: center;
  }

  /* ---- Two columns ---- */

  .home-page.columns {
    flex-direction: row;
    align-items: stretch;
  }

  .home-aside {
    padding: 36px 52px 34px 44px;
    border-right: 1px solid var(--line);
  }

  .home-page.columns.mid .home-aside {
    padding: 22px 32px 28px 24px;
  }

  .home-aside .home-off {
    margin-top: 24px;
  }

  .main {
    display: flex;
    flex-direction: column;
    gap: 26px;
    margin-left: 52px;
    padding-top: 36px;
    padding-bottom: 28px;
  }

  .home-page.columns.mid .main {
    margin-left: 28px;
    padding-top: 22px;
  }

  /* The heading stands on the line of the announcement's place. */
  .main > .recents > .sec-head,
  .main > .torrents:first-child > .sec-head {
    margin-bottom: 18px;
  }

  /* ---- One centered column ---- */

  .home-page.classic {
    gap: 26px;
    padding: 24px 0 32px;
  }

  .home-page.classic.mid,
  .home-page.classic.narrow {
    gap: 20px;
    padding-top: 12px;
  }

  .home-page.classic.low {
    gap: 14px;
    padding-top: 0;
  }

  .column {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 24px;
  }

  .recents,
  .torrents {
    width: 100%;
    max-width: 100%;
  }

  .sec-head {
    position: relative;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 34px;
    margin-bottom: 12px;
  }

  .sec-head.centered {
    justify-content: center;
  }

  .sec-head.centered .head-name {
    color: var(--fg2);
  }

  .sec-head.centered .head-right {
    position: absolute;
    right: 0;
    top: 1px;
  }

  /* Plain `fr` tracks: a length inside `minmax()` is divided by the display
     scale in Skathi. */
  .rgrid {
    display: grid;
    gap: 22px 16px;
    width: 100%;
  }

  .rgrid > :global(*) {
    min-width: 0;
  }

  .tgrid {
    display: flex;
    flex-wrap: wrap;
    max-width: 100%;
  }

  .home-page.center .tgrid {
    margin-top: 22px;
  }

  .home-off {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px 18px;
    max-width: 620px;
    padding: 14px 18px;
    border-radius: var(--r2);
    background: var(--card);
  }

  .ask-buttons {
    display: flex;
    gap: 8px;
  }

  .off-title {
    color: var(--fg);
    font-size: 14px;
    line-height: 20px;
    font-weight: 500;
  }

  .off-hint {
    color: var(--fg2);
    font-size: 13px;
    line-height: 18px;
    text-wrap: balance;
  }

  /* In the title bar's empty middle, under the dialogs. The lists begin below the bar (48px) in every
     layout, so nothing of them is ever under the plate: at the bottom it stood on the very cards the
     next removal was about. */
  .undo {
    position: fixed;
    left: 50%;
    top: 6px;
    z-index: 30;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 14px;
    max-width: calc(var(--win-w) - 2 * var(--side));
    padding: 3px 3px 3px 14px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 13.5px;
  }

  .undo-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .undo-btn {
    /* On macOS the bar under it drags the window, by its place and not by what stands on it. */
    app-region: no-drag;
    flex: none;
    min-height: 28px;
    padding: 3px 12px;
    font-size: 13px;
  }
</style>
