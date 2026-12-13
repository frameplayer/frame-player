/**
 * Resuming asks the privacy rules too: a position that waits in the store for a decision (a torrent
 * under a whitelist before the torrents' folder is known) must not move the knob in the meantime.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { history } from './history.svelte';
import { setKnownTorrentRoot } from './privacy';
import { primeResumeKnob, resume } from './resume.svelte';
import { seek } from './seek.svelte';

const ID = 'torrent:0123456789abcdef0123456789abcdef01234567/1';

beforeEach(() => {
  localStorage.clear();
  setKnownTorrentRoot(null);
});

describe('resuming a torrent under a whitelist', () => {
  it('waits for the torrents folder, and resumes once it is allowed', () => {
    localStorage.setItem('frameplayer.positions', JSON.stringify({ [ID]: { pos: 600, dur: 3600, ts: 1 } }));
    history.prefs = { enabled: true, excluded: [], allowed: ['/Movies'] };
    try {
      primeResumeKnob(ID);
      expect(resume.hint).toBeNull();
      setKnownTorrentRoot('/Cache/torrents');
      primeResumeKnob(ID);
      expect(resume.hint).toBeNull();
      setKnownTorrentRoot('/Movies/torrents');
      primeResumeKnob(ID);
      expect(resume.hint?.dur).toBe(3600);
    } finally {
      history.prefs = { enabled: true, excluded: [] };
      setKnownTorrentRoot(null);
    }
  });

  it('still resumes with the history switched off, which hides nothing already kept', () => {
    localStorage.setItem('frameplayer.positions', JSON.stringify({ '/Movies/a.mkv': { pos: 600, dur: 3600, ts: 1 } }));
    history.prefs = { enabled: false, excluded: [] };
    try {
      primeResumeKnob('/Movies/a.mkv');
      expect(resume.hint?.dur).toBe(3600);
    } finally {
      history.prefs = { enabled: true, excluded: [] };
    }
  });

  it('lets go of the hold an earlier open left when the next file has nothing to resume', () => {
    localStorage.setItem('frameplayer.positions', JSON.stringify({ '/Movies/a.mkv': { pos: 600, dur: 3600, ts: 1 } }));
    primeResumeKnob('/Movies/a.mkv');
    expect(seek.settling).toBe(true);
    primeResumeKnob('/Movies/b.mkv');
    expect(seek.settling).toBe(false);
  });
});
