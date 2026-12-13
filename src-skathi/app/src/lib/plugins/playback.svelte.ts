/**
 * A plugin's film in the player: opening it, and telling the plugin what it does.
 *
 * `player.open` is how a plugin plays something: it is checked (`mpv-options.ts`), noted as that
 * plugin's (`sources.ts`) and then opened by the player's own verb, like a link the viewer gave.
 * From then on the plugin that opened it is told when it starts, where it is every few seconds and
 * after a jump, when it is paused and resumed, and when it ends or is left, with the place it was
 * left at. That is how a plugin keeps "continue watching" on its own server.
 *
 * **A plugin hears about its own films and no others.** The events are sent to the plugin named
 * in the film's record, for a file that is in the record; what else the viewer watches never
 * reaches a plugin, by name, by position or by the fact of it.
 *
 * **A plugin opens a film only in the wake of the viewer's press in its interface** (a card, a
 * button), or to follow a film of its own that has just ended; never by itself over what the
 * viewer is watching.
 */
import { onBeforeQuit } from '$lib/before-quit';
import { locale, t } from '$lib/i18n.svelte';
import { opening } from '$lib/open.svelte';
import { showOsd } from '$lib/osd.svelte';
import { loadFiles, player } from '$lib/player.svelte';
import { startScreen } from '$lib/start-screen.svelte';

import { wordsOf } from './api';
import { loadOptions, readOpen } from './mpv-options';
import { mayRun } from './api';
import { accessOf, ensureSession, lastGesture, liveSession, noteGesture, pluginById, registerMethod } from './runtime.svelte';
import { closePluginSection, forgetParkedSection, parkPluginSection, unparkPluginSection } from './section.svelte';
import { addPluginSource, parsePluginRef, pluginSourceOf, setPluginOpener, type PluginSource } from './sources';

/** How often the plugin is told where its film is while it plays. */
const PROGRESS_MS = 10_000;
/** A position this far from where playback would have got by itself is a jump, told at once. */
const JUMP_S = 5;
/** After its film ended, a plugin may open the next for this long without a new press. */
const FOLLOW_MS = 30_000;
const GESTURE_MS = 60_000;
/** How long leaving the player waits for a plugin to pass the film's last position on. */
const LAST_WORD_MS = 1500;
/** How long "started" waits for mpv to say where the film is and how long it is: a stream with no length is told without one. */
const START_WAIT_MS = 3000;

export type PlaybackEvent = 'started' | 'progress' | 'paused' | 'resumed' | 'ended' | 'stopped';

/** The plugin's film mpv is playing now. */
let playing: PluginSource | null = null;
/** Where it was when mpv last said: the place a stop is told with (mpv's own is gone by then). */
let position = 0;
let duration = 0;
let told = 0;
let ended = false;
/** The film is loaded and its plugin has not been told yet: it is told once mpv says where it is and how long. */
let starting = false;
let startTimer: ReturnType<typeof setTimeout> | undefined;
/** mpv has said where the starting film is. */
let seen = false;
/** When a film of this plugin's last ended, by plugin. */
const endedAt = new Map<string, number>();
let opened = 0;

function facts(type: PlaybackEvent, source: PluginSource) {
  return { type, session: source.session, key: source.key, position, duration, paused: player.paused };
}

function tell(type: PlaybackEvent): void {
  if (!playing) return;
  told = performance.now();
  liveSession(playing.plugin)?.event('playback', facts(type, playing));
}

/** The film is no longer mpv's: its plugin is told where it was left, and waited for a moment. */
function leave(): Promise<void> {
  const source = playing;
  if (!source) return Promise.resolve();
  // Left before it was said to have started: said now, so that the plugin never hears of an end without a beginning.
  sayStarted();
  playing = null;
  return liveSession(source.plugin)?.told('playback', facts('stopped', source), LAST_WORD_MS) ?? Promise.resolve();
}

/** A file opened in mpv (`file-loaded`, from the bridge). */
export function pluginFileLoaded(): void {
  const source = pluginSourceOf(player.filePath);
  if (playing && playing !== source) void leave();
  if (!source) {
    // Something else plays now (a file dropped over a plugin's section, a link): the section does not
    // stand over it, and there is no plugin's page to come back to after it.
    if (player.filePath) {
      forgetParkedSection();
      closePluginSection();
    }
    return;
  }
  playing = source;
  ended = false;
  position = 0;
  duration = player.duration;
  // "Started" is said with the place it starts at, which mpv reports a moment after the file is
  // loaded (a film resumed mid-way is at 0 until then), and with its length when mpv has one.
  starting = true;
  seen = false;
  clearTimeout(startTimer);
  startTimer = setTimeout(sayStarted, START_WAIT_MS);
}

function sayStarted(): void {
  if (!starting) return;
  starting = false;
  clearTimeout(startTimer);
  tell('started');
}

/** A property of mpv's changed (from the bridge, after the mirrors). */
export function pluginPropertyChanged(name: string): void {
  if (name === 'filename' && player.filename === null) {
    void leave();
    return;
  }
  if (!playing) return;
  switch (name) {
    case 'path':
      if (pluginSourceOf(player.filePath) !== playing) void leave();
      break;
    case 'duration':
      if (player.duration > 0) duration = player.duration;
      if (starting && seen && duration > 0) sayStarted();
      break;
    case 'time-pos': {
      const now = player.timePos;
      // mpv says 0 between files and while one opens: not a place in the film.
      if (now <= 0 && position > 0) break;
      const jumped = Math.abs(now - position) > JUMP_S;
      position = now;
      if (starting) {
        seen = true;
        if (duration > 0) sayStarted();
        break;
      }
      if (jumped || performance.now() - told >= PROGRESS_MS) tell('progress');
      break;
    }
    case 'pause':
      if (!starting) tell(player.paused ? 'paused' : 'resumed');
      break;
    case 'eof-reached':
      if (player.eofReached && !ended) {
        ended = true;
        if (duration > 0) position = duration;
        endedAt.set(playing.plugin, Date.now());
        tell('ended');
      } else if (!player.eofReached) {
        ended = false;
      }
      break;
  }
}

/**
 * A card of "continue watching" or "recently watched" that is a plugin's film: the plugin is asked
 * to play its key again (`open` of `fp.register`), and answers by opening it as it would from its
 * own page, with an address that is good today. The press on the card is the viewer's gesture.
 * A plugin that is off is not started for it: the card says to switch the plugin on.
 */
async function openFilm(ref: string): Promise<void> {
  const film = parsePluginRef(ref);
  const plugin = film ? pluginById(film.plugin) : undefined;
  if (!film || !plugin) {
    showOsd(t('plugin.card_gone'));
    return;
  }
  const name = wordsOf(plugin, locale()).name;
  if (!mayRun(plugin)) {
    showOsd(t('plugin.card_off', { name }));
    return;
  }
  noteGesture(plugin.id);
  // Said before it starts: the plugin asks its server before anything reaches mpv.
  opening.busy = true;
  const before = opened;
  try {
    const session = await ensureSession(plugin.id);
    await session.request('open', { key: film.key });
  } catch (e) {
    console.warn(`[plugins] ${plugin.id}: a card did not open: ${e instanceof Error ? e.message : String(e)}`);
    showOsd(t('plugin.card_failed', { name }));
  } finally {
    // Nothing reached mpv (the plugin refused, or failed): the busy state is this open's to take down.
    if (opened === before) opening.busy = false;
  }
}

export function initPluginPlayback(): void {
  setPluginOpener(openFilm);
  // The player is closing: the film's last position reaches its plugin before the window goes.
  onBeforeQuit(leave);
  // Back on the start screen after a plugin's film: the section it was opened from is put back.
  $effect(() => {
    if (startScreen.showEmpty) unparkPluginSection();
  });
  registerMethod('player.open', async (plugin, args) => {
    const request = readOpen(args, accessOf(plugin), wordsOf(plugin, locale()).name);
    const pressed = Date.now() - lastGesture(plugin.id) <= GESTURE_MS;
    const follows = Date.now() - (endedAt.get(plugin.id) ?? 0) <= FOLLOW_MS || playing?.plugin === plugin.id;
    if (!pressed && !follows) throw new Error('a film is opened by the viewer’s press, not by the plugin itself');
    const source: PluginSource = { plugin: plugin.id, key: request.key, url: request.url, title: request.title, session: ++opened, options: loadOptions(request) };
    addPluginSource(source);
    // The section steps aside for the film, and is come back to when the film is left.
    parkPluginSection();
    await loadFiles([request.url]);
    return { session: source.session };
  });
}
