import { describe, expect, it } from 'vitest';

import { isAnnouncementSource, markAnnouncementSource, notePlaying } from './played';

const URL = 'https://updates.frameplayer.app/announce/media/tour.mp4';

describe('an announcement video is kept out of the history for its own playback only', () => {
  it('is marked while it plays and forgotten once the player moves on', () => {
    markAnnouncementSource(URL);
    notePlaying(null);
    expect(isAnnouncementSource(URL)).toBe(true);
    notePlaying(URL);
    expect(isAnnouncementSource(URL)).toBe(true);
    notePlaying(null);
    expect(isAnnouncementSource(URL)).toBe(false);
  });

  it('is forgotten when something else opens before it ever played', () => {
    markAnnouncementSource(URL);
    notePlaying('/films/other.mkv');
    expect(isAnnouncementSource(URL)).toBe(false);
  });

  it('the same address opened later as a link is an ordinary film', () => {
    markAnnouncementSource(URL);
    notePlaying(URL);
    notePlaying('/films/other.mkv');
    notePlaying(URL);
    expect(isAnnouncementSource(URL)).toBe(false);
  });
});
