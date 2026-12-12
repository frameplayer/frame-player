import { describe, expect, it } from 'vitest';

import { latest } from '../latest';
import { isAnnouncementSource, markAnnouncementSource, noteLoadfile, notePlaying } from './played';

const A = 'https://updates.frameplayer.app/announce/media/a.mp4';
const B = 'https://updates.frameplayer.app/announce/media/b.mp4';
const opens = latest();

describe('an announcement video is kept out of the history for the open the post started', () => {
  it('is excluded once its own open reaches the player', () => {
    const run = opens.begin();
    markAnnouncementSource(A, run);
    expect(isAnnouncementSource(A)).toBe(false);
    noteLoadfile(A, run);
    notePlaying(A);
    expect(isAnnouncementSource(A)).toBe(true);
  });

  it('the same address opened as a link supersedes it and is an ordinary film', () => {
    const post = opens.begin();
    markAnnouncementSource(A, post);
    const link = opens.begin();
    noteLoadfile(A, link);
    expect(isAnnouncementSource(A)).toBe(false);
  });

  it('the outgoing video stays excluded while the next one is prepared and replaced', () => {
    const first = opens.begin();
    markAnnouncementSource(A, first);
    noteLoadfile(A, first);
    notePlaying(A);
    const second = opens.begin();
    markAnnouncementSource(B, second);
    expect(isAnnouncementSource(A)).toBe(true);
    noteLoadfile(B, second);
    // mpv still reports the first until the second has loaded
    expect(isAnnouncementSource(A)).toBe(true);
    notePlaying(B);
    expect(isAnnouncementSource(A)).toBe(false);
    expect(isAnnouncementSource(B)).toBe(true);
  });

  it('a failed open leaves the playing video as it was', () => {
    const first = opens.begin();
    markAnnouncementSource(A, first);
    noteLoadfile(A, first);
    notePlaying(A);
    markAnnouncementSource(B, opens.begin());
    expect(isAnnouncementSource(A)).toBe(true);
    noteLoadfile('/films/film.mkv', opens.begin());
    notePlaying('/films/film.mkv');
    expect(isAnnouncementSource(A)).toBe(false);
    expect(isAnnouncementSource('/films/film.mkv')).toBe(false);
  });
});
