import { describe, expect, it } from 'vitest';

import { latest } from '../latest';
import { isAnnouncementSource, markAnnouncementSource, noteLoaded, notePlaying, noteSubmitted } from './played';

const A = 'https://updates.frameplayer.app/announce/media/a.mp4';
const B = 'https://updates.frameplayer.app/announce/media/b.mp4';
const FILM = '/films/film.mkv';
const OTHER = '/films/other.mkv';
const opens = latest();

/** An announcement A, loaded and reported. */
function playingA() {
  const run = opens.begin();
  markAnnouncementSource(A, run);
  noteLoaded(A, run);
  notePlaying(A);
}

describe('an announcement video is kept out of the history for the open the post started', () => {
  it('is excluded once its own open has loaded, not when it was asked for', () => {
    noteLoaded(FILM, opens.begin());
    notePlaying(FILM);
    const run = opens.begin();
    markAnnouncementSource(A, run);
    expect(isAnnouncementSource(A)).toBe(false);
    noteLoaded(A, run);
    notePlaying(A);
    expect(isAnnouncementSource(A)).toBe(true);
  });

  it('the same address opened as a link supersedes it and is an ordinary film', () => {
    const post = opens.begin();
    markAnnouncementSource(A, post);
    noteLoaded(A, opens.begin());
    notePlaying(A);
    expect(isAnnouncementSource(A)).toBe(false);
  });

  it('an ordinary film at the same address stays recorded until the announcement loads', () => {
    noteLoaded(A, opens.begin());
    notePlaying(A);
    markAnnouncementSource(A, opens.begin());
    expect(isAnnouncementSource(A)).toBe(false);
  });

  it('the outgoing video stays excluded while the next one is prepared and replaced', () => {
    playingA();
    const second = opens.begin();
    markAnnouncementSource(B, second);
    expect(isAnnouncementSource(A)).toBe(true);
    noteLoaded(B, second);
    // mpv still reports the first for a moment
    expect(isAnnouncementSource(A)).toBe(true);
    notePlaying(B);
    expect(isAnnouncementSource(A)).toBe(false);
    expect(isAnnouncementSource(B)).toBe(true);
  });

  it('several opens asked for at once leave the playing announcement excluded', () => {
    playingA();
    opens.begin();
    opens.begin();
    expect(isAnnouncementSource(A)).toBe(true);
    noteLoaded(OTHER, opens.begin());
    notePlaying(OTHER);
    expect(isAnnouncementSource(A)).toBe(false);
    expect(isAnnouncementSource(OTHER)).toBe(false);
  });

  it('an ordinary open of the same address that fails to load leaves it excluded', () => {
    playingA();
    // the link's loadfile rejected or never loaded: no file-loaded, so nothing moved
    opens.begin();
    expect(isAnnouncementSource(A)).toBe(true);
  });

  it('two replacements loaded before the report moves leave it excluded', () => {
    playingA();
    noteLoaded(FILM, opens.begin());
    noteLoaded(OTHER, opens.begin());
    expect(isAnnouncementSource(A)).toBe(true);
    notePlaying(OTHER);
    expect(isAnnouncementSource(A)).toBe(false);
  });

  it('a playlist step away from it is nobody’s open', () => {
    playingA();
    noteLoaded(FILM, null);
    notePlaying(FILM);
    expect(isAnnouncementSource(FILM)).toBe(false);
    expect(isAnnouncementSource(A)).toBe(false);
  });
});

describe('ownership is per open', () => {
  it('a second post opened while the first loads does not take the first one’s', () => {
    noteLoaded(FILM, opens.begin());
    notePlaying(FILM);
    const first = opens.begin();
    markAnnouncementSource(A, first);
    markAnnouncementSource(B, opens.begin());
    noteLoaded(A, first);
    notePlaying(A);
    expect(isAnnouncementSource(A)).toBe(true);
  });
});

describe('the moment between mpv opening it and the load being attributed', () => {
  it('a post’s file is left out from the moment it is handed to mpv', () => {
    noteLoaded(FILM, opens.begin());
    notePlaying(FILM);
    const run = opens.begin();
    markAnnouncementSource(B, run);
    noteSubmitted(B, run);
    notePlaying(B); // mpv's path event, before file-loaded is matched
    expect(isAnnouncementSource(B)).toBe(true);
    expect(isAnnouncementSource(FILM)).toBe(false);
    noteLoaded(B, run);
    expect(isAnnouncementSource(B)).toBe(true);
  });

  it('a newer ordinary submission of the same address takes it back', () => {
    noteLoaded(FILM, opens.begin());
    notePlaying(FILM);
    const run = opens.begin();
    markAnnouncementSource(B, run);
    noteSubmitted(B, run);
    const link = opens.begin();
    noteSubmitted(B, link);
    expect(isAnnouncementSource(B)).toBe(false);
    noteLoaded(B, link);
    notePlaying(B);
    expect(isAnnouncementSource(B)).toBe(false);
  });
});
