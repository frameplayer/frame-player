/**
 * An audio file, played as one: its cover, its tags, its lyrics, and an album that plays on from
 * track to track.
 *
 * Cover art is a video track to mpv, so what decides is `player.pictureTracks`, once the track list
 * has been read for *this* file (`player.tracksOf`); until then the extension stands in, so that an
 * album keeps its screen up between tracks and a film after a song does not flash the song's cover.
 * The cover is the page's to draw (`audio-display=no`): mpv would make it the video, with the
 * window fitted to its square.
 *
 * **An album plays on by itself** with mpv's own `keep-open=yes` and `prefetch-playlist` for the
 * file, so that the sound has no gap: → docs/rules/mpv-playback.md.
 */

import { untrack } from 'svelte';

import { coverArt } from '$host/files';
import { command, getProperty } from '$host/mpv';

import { coverEdge, type CoverEdge } from './cover-edge';
import { curtain, liftCurtain } from './curtain.svelte';
import { playback } from './playback.svelte';
import { lyricLine } from './music';
import { isAudioPath, isNetworkSource, player, soundOnly } from './player.svelte';
import { entryApart, neighbor, playlist } from './playlist.svelte';
import { isPluginRef } from './plugins/sources';
import { startGround } from './start-screen.svelte';
import { wire } from './sync/wire.svelte';
import { dropStoryboard, maybeStartThumbs } from './thumbs.svelte';

export interface AudioTags {
  artist: string | null;
  album: string | null;
  year: string | null;
}

class AudioScreen {
  /// The open file is an audio file and the screen is up.
  on = $state(false);
  /// An object URL of the cover, or null for none (yet).
  cover = $state<string | null>(null);
  /// The border the cover brings with it, or null for none (cover-edge.ts).
  coverEdge = $state.raw<CoverEdge | null>(null);
  /// The cover's blur as it was baked (`Blurred.svelte`, RGBA), or null for none: the ground's colors, for the
  /// host to draw where the page is not (bridge.svelte.ts).
  wash = $state.raw<Uint8ClampedArray | null>(null);
  tags = $state<AudioTags>({ artist: null, album: null, year: null });
  /// The line of the lyrics being sung, when the file has any and they are on.
  lyric = $derived(this.on ? lyricLine(player.subText) : '');
}

export const audioScreen = new AudioScreen();

/// The audio screen is what the window shows, and its ground is all there is under the interface: a
/// fullscreen change then has no picture to move, and shows this ground instead (shell/Root.svelte
/// on the page, the host's cover where the page is not drawn).
export function audioGround(): boolean {
  return audioScreen.on && !startGround();
}

/// What the cover and the tags were last read for, so a track-list re-read
/// (tracks keep arriving after `file-loaded`) does not read them again.
let readFor: string | null = null;
let coverFor: string | null = null;

async function tag(key: string): Promise<string | null> {
  const v = await getProperty(`metadata/by-key/${key}`, 'string').catch(() => null);
  return v?.trim() || null;
}

async function readTags(path: string) {
  const [artist, albumArtist, album, date] = await Promise.all([
    tag('artist'),
    tag('album_artist'),
    tag('album'),
    tag('date'),
  ]);
  if (player.filePath !== path) return;
  audioScreen.tags = {
    artist: artist ?? albumArtist,
    album,
    year: date?.match(/\d{4}/)?.[0] ?? null,
  };
}

async function readCover(path: string) {
  // The previous track's cover stays up until this one's is known: an album's tracks nearly always
  // share one, and a blank between them would blink.
  const bytes = isNetworkSource(path)
    ? null
    : await coverArt({ path }).catch(() => null);
  if (player.filePath !== path) return;
  const cover = bytes && bytes.byteLength > 0 ? new Blob([bytes]) : null;
  // Before the cover is shown, so that it does not move once it is.
  const edge = cover && (await coverEdge(cover));
  if (player.filePath !== path || !audioScreen.on) return;
  const old = audioScreen.cover;
  audioScreen.cover = cover && URL.createObjectURL(cover);
  audioScreen.coverEdge = edge;
  // The last cover's colors are not this one's; Root's ground hands over the new ones as it bakes them.
  audioScreen.wash = null;
  coverFor = path;
  if (old) URL.revokeObjectURL(old);
}

/// mpv's end-of-file mode and prefetch for this file. A stream's next entry is somebody's
/// bandwidth: only a file is read ahead.
function playOn(local: boolean, on: boolean) {
  void command('set', ['file-local-options/keep-open', on ? 'yes' : 'always']).catch(() => {});
  void command('set', ['file-local-options/prefetch-playlist', on && local ? 'yes' : 'no']).catch(
    () => {},
  );
}

/// Call during a component's initialization: see the `$effect` rule in docs/rules/frontend.md.
export function initAudioScreen() {
  $effect(() => {
    const path = player.filePath;
    if (!path) return;
    if (player.tracksOf !== path) {
      if (!isAudioPath(path)) audioScreen.on = false;
      return;
    }
    audioScreen.on = soundOnly(player);
    // The seekbar's previews go by the same word: dropped where the extension did not say it was
    // sound, started where it did and there is a picture.
    const sound = audioScreen.on;
    untrack(() => (sound ? dropStoryboard() : maybeStartThumbs()));
  });

  // Not before the tracks are read for this file: at the moment `path` moves mpv has not opened it
  // yet, and its tags read back as unavailable.
  $effect(() => {
    const path = player.filePath;
    if (!audioScreen.on || !path || player.tracksOf !== path || readFor === path) return;
    readFor = path;
    void readTags(path);
    void readCover(path);
    // There is no picture coming for the curtain to wait for, and no window shape to morph to.
    if (curtain.on) liftCurtain();
  });

  // Dropped with the screen, so the next audio file never opens on an old cover.
  $effect(() => {
    if (audioScreen.on) return;
    readFor = null;
    if (coverFor !== null && audioScreen.cover) URL.revokeObjectURL(audioScreen.cover);
    coverFor = null;
    audioScreen.cover = null;
    audioScreen.coverEdge = null;
    audioScreen.wash = null;
    audioScreen.tags = { artist: null, album: null, year: null };
  });

  $effect(() => {
    const path = player.filePath;
    if (!audioScreen.on || !path || player.tracksOf !== path) return;
    // An entry mpv cannot open (a torrent waiting its turn): the end of this one is the player's
    // then.
    const next = neighbor(1);
    const apart = !!next && (isPluginRef(next.path) || entryApart(next));
    playOn(!isNetworkSource(path) && !isNetworkSource(next?.path ?? null), playlist.autoAdvance && !apart && !playback.session && !wire.on);
  });
}
