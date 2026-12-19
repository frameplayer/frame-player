/**
 * The skip that takes itself, told by position reports, as the page tells it: at once, the
 * first episode, and the choice kept for one series.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const went = vi.hoisted(() => ({ seeks: [] as number[] }));
vi.mock('./playback.svelte', async (orig) => ({
  ...(await orig<typeof import('./playback.svelte')>()),
  seekToTime: (to: number) => void went.seeks.push(to),
  jumpToChapter: (chapter: { time: number }) => void went.seeks.push(chapter.time),
}));

import { alwaysSkip, endOfFile, noteLanding, noteLocalPosition, resetSkipGuard, takeSkip, watchInstead } from './endscreen.svelte';
import { clearHistory, history } from './history.svelte';
import { player } from './player.svelte';
import { playlist } from './playlist.svelte';
import { SKIP_DEFAULTS } from './skip-rules';
import { found } from './skip-detect.svelte';
import { skipNotice } from './skip-notice.svelte';

let clock = 0;
vi.spyOn(performance, 'now').mockImplementation(() => clock);

function open(path: string) {
  player.filePath = path;
  player.filename = path.split('/').pop()!;
  player.paused = false;
  player.duration = 1400;
  player.chapters = [
    { time: 0, title: 'Recap' },
    { time: 40, title: 'Opening' },
    { time: 130, title: 'Part A' },
  ].map((c, index) => ({ ...c, index })) as typeof player.chapters;
  player.chaptersOf = path;
  resetSkipGuard();
  went.seeks = [];
}

/// The film plays from one place to another, a report every quarter of a second.
function play(from: number, to: number) {
  noteLanding();
  for (let pos = from; pos <= to; pos += 0.25) {
    clock += 250;
    player.timePos = pos;
    noteLocalPosition();
    if (went.seeks.length) return;
  }
}

const episode = (n: number) => `/Users/anna/Show/Show.S01E0${n}.mkv`;

beforeEach(() => {
  localStorage.clear();
  history.prefs.enabled = true;
  Object.assign(playlist, SKIP_DEFAULTS);
});

describe('at once', () => {
  beforeEach(() => (playlist.skipIntro = 0));

  it('goes past the opening the moment it begins, in every episode', () => {
    open(episode(2));
    play(35, 60);
    expect(went.seeks).toEqual([130]);
    open(episode(3));
    play(39, 60);
    expect(went.seeks).toEqual([130]);
  });

  it('goes past a recap and the opening behind it, and leaves both alone for a viewer who comes back', () => {
    open(episode(2));
    play(0, 10);
    expect(went.seeks).toEqual([40]);
    went.seeks = [];
    play(40, 45);
    expect(went.seeks).toEqual([130]);
    expect(skipNotice.on).toBeNull();
    went.seeks = [];
    play(0, 100);
    expect(went.seeks).toEqual([]);
  });

  it('keeps the first episode its opening, unless told otherwise', () => {
    open(episode(1));
    play(0, 60);
    expect(went.seeks).toEqual([]);
    playlist.keepFirstIntro = false;
    open(episode(1));
    play(0, 60);
    expect(went.seeks).toEqual([40]);
  });
});

describe('what is not playback into an opening', () => {
  beforeEach(() => (playlist.skipIntro = 0));

  it('is a drag over it, and the place the drag is let go at', () => {
    open(episode(2));
    play(50, 50);
    went.seeks = [];
    open(episode(2));
    for (const pos of [39, 41, 42]) {
      player.timePos = pos;
      noteLocalPosition(true);
    }
    expect(went.seeks).toEqual([]);
    play(41, 60);
    expect(went.seeks).toEqual([]);
  });

  it("is the last file's chapters, still there when the next one begins", () => {
    open(episode(2));
    player.chaptersOf = episode(1);
    play(0, 5);
    expect(went.seeks).toEqual([]);
    player.chaptersOf = episode(2);
    play(5, 5.5);
    expect(went.seeks).toEqual([]);
  });
});

it("leaves the opening to the file's chapters where a service marked only the credits", () => {
  open(episode(2));
  found.credits = { path: episode(2), start: 1300, end: 1400, service: true };
  play(38, 42);
  expect(endOfFile.hint).toMatchObject({ kind: 'intro', start: 40, end: 130 });
  found.credits = null;
});

describe('always in this series', () => {
  const skipByHand = (n: number) => {
    open(episode(n));
    play(38, 42);
    takeSkip();
  };

  it('is offered at the second episode skipped by hand, and holds for the next one', () => {
    skipByHand(2);
    expect(went.seeks).toEqual([130]);
    expect(skipNotice.on).toBeNull();
    // The same episode again is the same opinion.
    player.timePos = 200;
    noteLocalPosition();
    went.seeks = [];
    play(38, 42);
    takeSkip();
    expect(skipNotice.on).toBeNull();

    skipByHand(3);
    expect(skipNotice.on).toMatchObject({ says: 'offer', kind: 'intro' });
    alwaysSkip(true);
    expect(skipNotice.on).toBeNull();

    open(episode(4));
    play(38, 60);
    expect(went.seeks).toEqual([130]);
    // Another show in the same folder is not this series.
    open('/Users/anna/Show/Other.S01E04.mkv');
    play(38, 60);
    expect(went.seeks).toEqual([]);
  });

  it('can be taken back where it has just been stopped', () => {
    skipByHand(2);
    skipByHand(3);
    alwaysSkip(true);
    open(episode(4));
    play(38, 42);
    expect(endOfFile.autoShown).not.toBeNull();
    watchInstead();
    expect(skipNotice.on?.says).toBe('always');
    alwaysSkip(false);
    open(episode(5));
    play(38, 60);
    expect(went.seeks).toEqual([]);
  });

  it('is counted anew once the history is cleared', async () => {
    skipByHand(2);
    await clearHistory();
    player.timePos = 200;
    noteLocalPosition();
    went.seeks = [];
    play(38, 42);
    takeSkip();
    expect(went.seeks).toEqual([130]);
    expect(skipNotice.on).toBeNull();
  });

  it('is neither kept nor offered with the history off', () => {
    history.prefs.enabled = false;
    skipByHand(2);
    skipByHand(3);
    expect(skipNotice.on).toBeNull();
    expect(localStorage.getItem('frameplayer.tracks.folder')).toBeNull();
  });
});
