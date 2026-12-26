/**
 * What the viewer chooses for subtitles, from the menu and from the keys: a track of the file, another stream of a
 * plugin's film (`plugins/subtitle-menu.ts` has the rules of that list), or none.
 *
 * The keys go over the tracks of the stream that plays and load no other, with one exception: the on/off key turns
 * off subtitles in the picture as the menu's Off does, where there is a stream without them, and brings them back.
 */
import { showOsd } from './osd.svelte';
import { t } from './i18n.svelte';
import { matchTrack, player, type Track } from './player.svelte';
import { chooseVariant, comingVariant, dropSubtitleSwitch } from './plugins/playback.svelte';
import type { FilmVariant } from './plugins/sources';
import { subtitleMenu, type SubtitleMenu } from './plugins/subtitle-menu';
import { filmVariants, mayHandOver } from './plugins/variants.svelte';
import { isLocalFile } from './source';
import { cycleSubs, selectTrack, toggleSubs, wishOfPlugin } from './tracks.svelte';

function named(own: readonly Track[]): Track | undefined {
  const choice = filmVariants.subtitle;
  if (typeof choice === 'number') return own.find((track) => track.id === choice);
  const wish = choice === null ? null : wishOfPlugin(choice);
  return wish && wish !== 'no' ? matchTrack([...own], wish)?.track : undefined;
}

export const subtitles = (): SubtitleMenu<Track> =>
  subtitleMenu({ variants: filmVariants.list, now: filmVariants.now, subtitle: filmVariants.subtitle, files: filmVariants.files }, player.subTracks, {
    may: mayHandOver(),
    own: (track) => !(track.external && track.path && isLocalFile(track.path)),
    named,
  });

/** The variant left by the on/off key, for the next press of it. */
let left: { of: string | null; id: string } | null = null;

/** No subtitles: the track off, and from subtitles in the picture to the stream without them, where there is one. */
function turnOff(menu: SubtitleMenu<Track>): void {
  dropSubtitleSwitch();
  const coming = comingVariant();
  // Another stream may already be loading, of whose tracks nothing is known yet.
  const inPicture = coming === filmVariants.now ? menu.inPicture : menu.rows.some((v) => v.id === coming);
  if (menu.clean && inPicture) {
    selectTrack('sub', null, { osd: false });
    void chooseVariant(menu.clean.id, true);
  } else if (menu.inPicture) {
    if (player.subTracks.some((track) => track.selected)) selectTrack('sub', null, { osd: false });
    showOsd(t('osd.subs_in_picture'));
  } else {
    selectTrack('sub', null);
  }
}

/** A track of the subtitle menu, or Off. */
export function pickSubtitle(track: Track | null): void {
  if (!track) return turnOff(subtitles());
  dropSubtitleSwitch();
  selectTrack('sub', track);
}

/** A variant of the subtitle menu. The one that plays is chosen again by its track, or by none over its picture. */
export function pickSubtitleVariant(variant: FilmVariant): void {
  const menu = subtitles();
  const stays = variant.id === menu.playing?.id && comingVariant() === variant.id;
  // Of the one that plays, this calls off what was on its way.
  void chooseVariant(variant.id);
  if (!stays) return;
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
  if (menu.inPicture) {
    left = menu.clean && menu.playing ? { of: filmVariants.of, id: menu.playing.id } : null;
    return turnOff(menu);
  }
  const back = menu.chosen === 'off' && left?.of === filmVariants.of && filmVariants.now === menu.clean?.id ? menu.rows.find((v) => v.id === left?.id) : undefined;
  left = null;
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
