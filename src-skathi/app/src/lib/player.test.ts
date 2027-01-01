/**
 * The decisions in `player.svelte.ts` that go wrong quietly: `matchTrack` picks the dub for a whole season from a
 * description, and `skipKind` decides whether to offer a skip button, where a false positive hides one over the
 * film itself.
 */

import { describe, expect, it } from 'vitest';

import { delayIsZero, matchTrack, roundDelay, skipKind, type Track } from './player.svelte';

function track(p: Partial<Track> & { id: number }): Track {
  return {
    selected: false,
    secondary: false,
    label: `track ${p.id}`,
    lang: null,
    title: null,
    codec: null,
    forced: false,
    external: false,
    ...p,
  } as Track;
}

const chapter = (title: string | null) => ({ index: 0, time: 0, title });

describe('matchTrack', () => {
  it('finds the same language at another position', () => {
    // The dub is #2 in one episode and #3 in the next: an id would pick the wrong track.
    const list = [track({ id: 1, lang: 'eng' }), track({ id: 2, lang: 'jpn' }), track({ id: 3, lang: 'rus' })];
    const found = matchTrack(list, { lang: 'ru', title: null, codec: null, forced: false, index: 1 });
    expect(found?.track.id).toBe(3);
  });

  it('knows a nameless track by its place in the very file it was picked in, and nowhere else', () => {
    const list = [track({ id: 1 }), track({ id: 2 })];
    const want = { lang: null, title: null, codec: list[1].codec, forced: false, index: 1 };
    expect(matchTrack(list, want, true)?.track.id).toBe(2);
    expect(matchTrack(list, want)).toBeNull();
    // The file was replaced by another with the same name.
    expect(matchTrack([list[0], track({ id: 2, lang: 'eng' })], want, true)).toBeNull();
  });

  it('treats the 639-1 and 639-2 spellings as one language', () => {
    // `jpn` and `ja` share one letter, so a prefix comparison would be wrong.
    const list = [track({ id: 1, lang: 'ja' })];
    expect(matchTrack(list, { lang: 'jpn', title: null, codec: null, forced: false, index: 0 })?.track.id).toBe(1);
    const list2 = [track({ id: 1, lang: 'jpn' })];
    expect(matchTrack(list2, { lang: 'ja', title: null, codec: null, forced: false, index: 0 })?.track.id).toBe(1);
  });

  it('matches by title when the release carries no languages', () => {
    // Real releases exist with titles and no language tags at all.
    const list = [track({ id: 1, title: 'Jap' }), track({ id: 2, title: 'Rus' })];
    const found = matchTrack(list, { lang: null, title: 'Rus', codec: null, forced: false, index: 0 });
    expect(found?.track.id).toBe(2);
  });

  it('takes a forced track named by its words, and the full one first when both answer to them', () => {
    const want = { lang: 'de', title: null, codec: null, forced: null, index: -1 };
    const list = [track({ id: 1, lang: 'ger', title: 'Signs', forced: true }), track({ id: 2, lang: 'ger' })];
    expect(matchTrack(list, { ...want, lang: null, title: 'Signs' })?.track.id).toBe(1);
    expect(matchTrack(list, want)?.track.id).toBe(2);
  });

  it('never substitutes a forced track for a full one', () => {
    // A forced track carries the alien dialogue, not the script: the −50 has to drop a language-only match below
    // the floor.
    const list = [track({ id: 1, lang: 'rus', forced: true })];
    expect(matchTrack(list, { lang: 'ru', title: null, codec: null, forced: false, index: 0 })).toBeNull();
  });

  it('applies nothing at all when the episode has no such language', () => {
    // mpv's own choice is the right answer then, not the nearest thing we can find.
    const list = [track({ id: 1, lang: 'eng' }), track({ id: 2, lang: 'jpn' })];
    expect(matchTrack(list, { lang: 'ru', title: null, codec: null, forced: false, index: 0 })).toBeNull();
  });

  it('refuses a codec-only match', () => {
    // 12 points is below the floor on purpose: "both are AC-3" is no reason to pick a dub.
    const list = [track({ id: 1, codec: 'ac3' })];
    expect(matchTrack(list, { lang: 'ru', title: null, codec: 'ac3', forced: false, index: 0 })).toBeNull();
  });

  it('uses position only to break a tie', () => {
    // The +5 must not be able to outrank a language match on its own.
    const list = [track({ id: 1, lang: 'rus' }), track({ id: 2, lang: 'rus' })];
    expect(matchTrack(list, { lang: 'ru', title: null, codec: null, forced: false, index: 1 })?.track.id).toBe(2);
    const other = [track({ id: 1, lang: 'eng' }), track({ id: 2, lang: 'rus' })];
    expect(matchTrack(other, { lang: 'ru', title: null, codec: null, forced: false, index: 0 })?.track.id).toBe(2);
  });

  it('reports a score the caller can compare', () => {
    // The restore keeps the score it acted on, so a better candidate (a late external .srt) can displace it.
    const weak = matchTrack([track({ id: 1, lang: 'rus' })], { lang: 'ru', title: null, codec: null, forced: false, index: 9 });
    const strong = matchTrack([track({ id: 1, lang: 'rus', title: 'Дубляж' })], { lang: 'ru', title: 'Дубляж', codec: null, forced: false, index: 9 });
    expect(strong!.score).toBeGreaterThan(weak!.score);
  });
});

describe('skipKind', () => {
  it('recognizes a chapter that names itself', () => {
    expect(skipKind(chapter('Intro'))).toBe('intro');
    expect(skipKind(chapter('OP'))).toBe('intro');
    expect(skipKind(chapter('Заставка'))).toBe('intro');
    expect(skipKind(chapter('Ending'))).toBe('credits');
    expect(skipKind(chapter('Титры'))).toBe('credits');
    expect(skipKind(chapter('Recap'))).toBe('recap');
    expect(skipKind(chapter('Превью'))).toBe(null); // not a spelling we claim
    expect(skipKind(chapter('Анонс'))).toBe('preview');
  });

  it('reads a trailer as its own kind, not as a next-episode preview', () => {
    // The kind only labels the button.
    expect(skipKind(chapter('Trailer'))).toBe('trailer');
    expect(skipKind(chapter('Trailers'))).toBe('trailer');
    expect(skipKind(chapter('Трейлер'))).toBe('trailer');
  });

  it('accepts "recap" hyphenated', () => {
    expect(skipKind(chapter('Re-cap'))).toBe('recap');
    expect(skipKind(chapter('Рекап'))).toBe('recap');
  });

  it('does NOT match an ordinary sentence containing the word', () => {
    // Ordinary English words: a substring search would offer to skip the film.
    expect(skipKind(chapter('Ending the war for good'))).toBeNull();
    expect(skipKind(chapter('Opening the vault'))).toBeNull();
    expect(skipKind(chapter('A recap of the situation follows'))).toBeNull();
    expect(skipKind(chapter('Trailer park showdown'))).toBeNull();
  });

  it('reads "opening credits" as an intro, not as credits', () => {
    // The answer, not the pattern order: the anchored alternatives are disjoint.
    expect(skipKind(chapter('Opening Credits'))).toBe('intro');
  });

  it('tolerates the decorations rips actually use', () => {
    expect(skipKind(chapter('01. Intro'))).toBe('intro');
    expect(skipKind(chapter('  Intro…  '))).toBe('intro');
    expect(skipKind(chapter('1) Ending'))).toBe('credits');
  });

  it('caps the open-ended tails at the word budget', () => {
    expect(skipKind(chapter('Previously on The Show'))).toBe('recap');
    // Six short words: the word cap refuses this, not the character budget inside the pattern (`.{0,40}`).
    expect(skipKind(chapter('Previously on a b c'))).toBe('recap');
    expect(skipKind(chapter('Previously on a b c d'))).toBeNull();
  });

  it('says nothing about a chapter with no title', () => {
    expect(skipKind(chapter(null))).toBeNull();
    expect(skipKind(chapter(''))).toBeNull();
  });

  it('is not fooled by "субтитры" containing "титры"', () => {
    expect(skipKind(chapter('Субтитры'))).toBeNull();
  });
});

describe('delay zero', () => {
  it('treats mpv’s floating-point residue as zero', () => {
    // Ten presses forward and ten back through mpv's `add`: shown as 0.00, while `=== 0` is false.
    let v = 0;
    for (let i = 0; i < 10; i++) v += 0.1;
    for (let i = 0; i < 10; i++) v -= 0.1;
    expect(v).not.toBe(0);
    expect(delayIsZero(v)).toBe(true);
    expect(roundDelay(v)).toBe(0);
  });

  it('keeps a delay the viewer can hear', () => {
    // The threshold is half the last digit shown.
    expect(delayIsZero(0.1)).toBe(false);
    expect(delayIsZero(-0.1)).toBe(false);
    expect(roundDelay(0.30000000000000004)).toBe(0.3);
    expect(roundDelay(-1.2345)).toBe(-1.23);
  });
});
