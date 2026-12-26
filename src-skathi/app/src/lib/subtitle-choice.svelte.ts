/**
 * What the viewer chooses for subtitles, from the menu and from the keys: a track of the file, another stream of a
 * plugin's film (`plugins/subtitle-menu.ts` has the rules of that list), or none.
 *
 * The keys go over the tracks of the stream that plays and load no other, with one exception: the on/off key turns
 * off subtitles in the picture as the menu's Off does, where there is a stream without them, and brings them back.
 */
import { untrack } from 'svelte';

import { showOsd } from './osd.svelte';
import { t } from './i18n.svelte';
import { matchTrack, player, type Track } from './player.svelte';
import { chooseVariant, comingVariant, dropSubtitleSwitch, streamIncoming } from './plugins/playback.svelte';
import type { FilmVariant } from './plugins/sources';
import { subtitleMenu, type SubtitleMenu } from './plugins/subtitle-menu';
import { filmVariants, mayHandOver, onSwitchOver, switchPending } from './plugins/variants.svelte';
import { isLocalFile } from './source';
import { cycleSubs, namedAgain, selectTrack, toggleSubs, wishOfPlugin } from './tracks.svelte';

/** The track came with the stream: it is no file of the viewer's. */
const isOwn = (track: Track): boolean => !(track.external && track.path && isLocalFile(track.path));

function named(own: readonly Track[]): Track | undefined {
  const choice = filmVariants.subtitle;
  if (typeof choice === 'number') {
    // Its own tracks first, then its files in their order: ids go on past them, over files of the viewer's too.
    const inside = own.filter((track) => !track.external);
    const file = filmVariants.files[choice - inside.length - 1];
    return inside.find((track) => track.id === choice) ?? own.find((track) => track.external && track.path === file);
  }
  const wish = choice === null ? null : wishOfPlugin(choice);
  return wish && wish !== 'no' ? matchTrack([...own], wish)?.track : undefined;
}

/** All that its plugin said of the named track is true of this one: another of its language only stands in for it. */
function isWhole(track: Track | undefined): boolean {
  const wish = track && filmVariants.subtitle !== null ? wishOfPlugin(filmVariants.subtitle) : null;
  if (!track || !wish || wish === 'no') return !!track;
  const alone = (part: Partial<typeof wish>) => !!matchTrack([track], { ...wish, lang: null, title: null, ...part });
  return (!wish.lang || alone({ lang: wish.lang })) && (!wish.title || alone({ title: wish.title }));
}

export const subtitles = (): SubtitleMenu<Track> =>
  subtitleMenu({ variants: filmVariants.list, now: filmVariants.now, subtitle: filmVariants.subtitle, files: filmVariants.files.length > 0 }, player.subTracks, {
    may: mayHandOver(),
    own: isOwn,
    named,
  });

/** No subtitles: the track off, and from subtitles in the picture to the stream without them, where there is one. */
function turnOff(menu: SubtitleMenu<Track>): void {
  dropSubtitleSwitch();
  // Another stream is loading, of whose tracks nothing is known yet: it opens with none, and `settleOff` sees to the rest.
  if (streamIncoming()) return selectTrack('sub', null);
  if (menu.clean && menu.inPicture) {
    selectTrack('sub', null, { osd: false });
    void chooseVariant(menu.clean.id, true);
  } else if (menu.inPicture) {
    if (player.subTracks.some((track) => track.selected)) selectTrack('sub', null, { osd: false });
    showOsd(t('osd.subs_in_picture'));
  } else {
    selectTrack('sub', null);
  }
}

/** Off, chosen while the stream that now plays was on its way: carried out in its picture too, once its tracks are read. */
export function settleOff(): void {
  if (!filmVariants.offKept || !player.filePath || player.tracksOf !== player.filePath) return;
  // Something newer was asked for: it is waited for, and only without it is this Off still the last word.
  if (switchPending()) return;
  filmVariants.offKept = false;
  const menu = subtitles();
  if (menu.inPicture) turnOff(menu);
}

onSwitchOver(settleOff);

/** Start the standing look for it. From a component's initialization. */
export function initSubtitleChoice(): void {
  $effect(() => {
    if (filmVariants.offKept && player.tracksOf === player.filePath) untrack(settleOff);
  });
}

/** A track of the subtitle menu, or Off. */
export function pickSubtitle(track: Track | null): void {
  if (!track) return turnOff(subtitles());
  dropSubtitleSwitch();
  filmVariants.left = null;
  selectTrack('sub', track);
}

/** A variant of the subtitle menu. The one that plays is chosen again by its track, or by none over its picture. */
export function pickSubtitleVariant(variant: FilmVariant): void {
  const menu = subtitles();
  const stays = variant.id === menu.playing?.id && comingVariant() === variant.id;
  // Of the one that plays, this calls off what was on its way.
  void chooseVariant(variant.id);
  if (!stays) return;
  // Its named track may be a file still on its way: the first track is not taken for it.
  const unnamed = filmVariants.subtitle === null ? !menu.track : filmVariants.subtitle !== false && !isWhole(named(player.subTracks.filter(isOwn)));
  if (unnamed && namedAgain()) return showOsd(variant.label);
  if (menu.track) {
    if (!menu.track.selected) selectTrack('sub', menu.track);
  } else if (menu.inPicture && menu.chosen !== 'off' && 'track' in menu.chosen) {
    selectTrack('sub', null, { osd: false });
    showOsd(variant.label);
  }
}

/** The on/off key. */
export function toggleSubtitles(): void {
  const menu = subtitles();
  if (menu.inPicture) return turnOff(menu);
  const back = menu.chosen === 'off' ? menu.rows.find((v) => v.id === filmVariants.left) : undefined;
  filmVariants.left = null;
  if (back) return pickSubtitleVariant(back);
  if (!player.subTracks.length && menu.rows.length) return void showOsd(t('osd.subs_in_menu'));
  dropSubtitleSwitch();
  toggleSubs();
}

/** The keys that go through the tracks. */
export function cycleSubtitles(dir: 1 | -1): void {
  const menu = subtitles();
  if (!player.subTracks.length && menu.rows.length) return void showOsd(t(menu.inPicture ? 'osd.subs_in_picture' : 'osd.subs_in_menu'));
  dropSubtitleSwitch();
  if (!menu.inPicture) return cycleSubs(dir);
  cycleSubs(dir, () => {
    selectTrack('sub', null, { osd: false });
    showOsd(t('osd.subs_in_picture'));
  });
}
