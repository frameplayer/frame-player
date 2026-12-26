/**
 * Reading release names. Without the season and episode numbers an OpenSubtitles search for a
 * series reaches the wrong thing ("the day of the jackal" is the 1973 film), and a name is full of
 * numbers a naive parser would take for them.
 */

import { describe, expect, it } from 'vitest';

// Vite's `?raw`, not `node:fs`: the tests run again when a vector is added.
import VECTORS_RAW from '../../../../shared/path-under.txt?raw';

import {
  baseName,
  displayName,
  extensionOf,
  fileStem,
  formatTime,
  parseEpisode,
  pathUnder,
  readableLink,
  samePath,
  shotStamp, splitPath, timeEm } from './format';

describe('formatTime', () => {
  it('drops the hour until there is one', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65)).toBe('1:05');
    expect(formatTime(3599)).toBe('59:59');
    expect(formatTime(3600)).toBe('1:00:00');
    expect(formatTime(3661)).toBe('1:01:01');
  });

  it('does not print a negative or a NaN at the viewer', () => {
    // `duration - timePos` goes briefly negative at the end of a file, and `time-pos` is NaN before
    // mpv reports one.
    expect(formatTime(-5)).toBe('0:00');
    expect(formatTime(Number.NaN)).toBe('0:00');
  });
});

describe('displayName', () => {
  it('turns a release name into something readable', () => {
    expect(displayName('/f/The.Movie.2024.1080p.BluRay.mkv')).toBe(
      'The Movie 2024 1080p BluRay',
    );
  });

  it('leaves a name that already reads properly alone', () => {
    // The dot rule is "between two non-space characters".
    expect(displayName('/f/The Movie (2024).mkv')).toBe('The Movie (2024)');
  });

  it('percent-decodes, because our own torrent URLs are encoded', () => {
    expect(displayName('http://127.0.0.1:1/t/abc/0/The%20Movie%202024.mkv')).toBe(
      'The Movie 2024',
    );
  });

  it('drops a query and a fragment', () => {
    // A shared YouTube link carries one.
    expect(displayName('https://youtu.be/TfUP5fQcbCM?si=ykE0V6YNxD9bQ3bz')).toBe('TfUP5fQcbCM');
  });

  it('reads a magnet through its display name', () => {
    expect(displayName('magnet:?xt=urn:btih:abc&dn=The+Show+S01')).toBe('The Show S01');
    // A real plus arrives as %2B and must survive the `+`→space replacement.
    expect(displayName('magnet:?xt=urn:btih:abc&dn=C%2B%2B')).toBe('C++');
    // No name: what it is, and never the magnet itself, whose trackers may carry the viewer's key.
    expect(displayName('magnet:?xt=urn:btih:ABC&tr=http%3A%2F%2Ftracker.example%2Fkey%2Fannounce')).toBe('btih:abc');
    expect(displayName('magnet:?dn=&tr=http%3A%2F%2Ftracker.example%2Fkey')).toBe('magnet');
    expect(readableLink('magnet:?tr=http%3A%2F%2Ftracker.example%2Fkey')).toBe('magnet');
  });

  it('replaces a dot only between two characters', () => {
    // A leading dot is no separator, and one between spaces is punctuation somebody typed.
    expect(displayName('/f/.hidden.mkv')).toBe('.hidden');
    expect(displayName('/f/Movie . 2024.mkv')).toBe('Movie . 2024');
  });

  it('survives a lone percent, which is legal on disk', () => {
    // `decodeURIComponent` throws on this.
    expect(displayName('/f/100%.mkv')).toBe('100%');
  });
});

describe('readableLink', () => {
  it('keeps a magnet to its name and hash, dropping the tracker list', () => {
    const magnet =
      'magnet:?xt=urn:btih:ABCDEF0123456789abcdef0123456789ABCDEF01&dn=The+Show&tr=udp%3A%2F%2Ftracker.example%3A80&tr=udp%3A%2F%2Fother.example%3A80';
    const out = readableLink(magnet);
    expect(out).toContain('The Show');
    expect(out).toContain('btih:abcdef0123456789abcdef0123456789abcdef01');
    expect(out).not.toContain('tracker.example');
  });

  it('decodes a URL so a Cyrillic path is legible', () => {
    expect(readableLink('https://x.test/%D1%84%D0%B8%D0%BB%D1%8C%D0%BC')).toBe(
      'https://x.test/фильм',
    );
  });
});

describe('parseEpisode', () => {
  it('reads the forms releases actually use', () => {
    expect(parseEpisode('The.Show.S01E03.1080p.mkv')).toMatchObject({ season: 1, episode: 3 });
    expect(parseEpisode('The Show s1.e3.mkv')).toMatchObject({ season: 1, episode: 3 });
    expect(parseEpisode('The Show Season 1 Episode 3.mkv')).toMatchObject({ season: 1, episode: 3 });
    expect(parseEpisode('Сериал сезон 1 серия 3.mkv')).toMatchObject({ season: 1, episode: 3 });
    expect(parseEpisode('The Show 1x03.mkv')).toMatchObject({ season: 1, episode: 3 });
  });

  it('hands back the show title with the separators cleaned up', () => {
    expect(parseEpisode('The.Day.of.the.Jackal.S01E03.mkv')?.title).toBe('The Day of the Jackal');
    expect(parseEpisode('S01E03.mkv')?.title).toBe('');
  });

  it('**does not** read a resolution as a season and an episode', () => {
    // What the `1x03` pattern is bounded for: "season 20, episode 10".
    expect(parseEpisode('The.Movie.1920x1080.mkv')).toBeNull();
  });

  it('does not read the other numbers a release name is full of', () => {
    expect(parseEpisode('The.Movie.2024.1080p.x264.mkv')).toBeNull();
    expect(parseEpisode('The.Movie.DTS.5.1.mkv')).toBeNull();
    expect(parseEpisode('The.Movie.720p.mkv')).toBeNull();
  });

  it('does not match inside a word', () => {
    expect(parseEpisode('Glimpses01e03.mkv')).toBeNull();
  });

  it('accepts season 0 (specials) but not episode 0', () => {
    expect(parseEpisode('Show.S00E01.mkv')).toMatchObject({ season: 0, episode: 1 });
    expect(parseEpisode('Show.S01E00.mkv')).toBeNull();
  });

  it('ignores a query, so a stream URL parses like a path', () => {
    expect(parseEpisode('http://x.test/Show.S02E07.mkv?token=1')).toMatchObject({
      season: 2,
      episode: 7,
    });
  });
});

describe('paths', () => {
  it('takes the base name on either separator', () => {
    // A stored record may hold one and a directory read the other.
    expect(baseName('/a/b/c.mkv')).toBe('c.mkv');
    expect(baseName('E:\\a\\b\\c.mkv')).toBe('c.mkv');
  });

  it('reads the extension in lower case, or nothing', () => {
    expect(extensionOf('/a/B.MKV')).toBe('mkv');
    expect(extensionOf('/a/README')).toBe('');
  });

  it('makes a file stem no filesystem will refuse', () => {
    expect(fileStem('a/b:c*d?.mkv')).not.toMatch(/[\\/:*?"<>|]/);
    expect(fileStem('.mkv')).toBe('frame');
    expect(fileStem('x'.repeat(200)).length).toBeLessThanOrEqual(80);
  });
});

describe('shotStamp', () => {
  it('sorts in playback order, being the position and not the clock', () => {
    expect(shotStamp(0)).toBe('00-00-00.000');
    expect(shotStamp(3661.5)).toBe('01-01-01.500');
    expect(shotStamp(-1)).toBe('00-00-00.000');
    // Lexicographic order is playback order.
    expect(shotStamp(59) < shotStamp(61)).toBe(true);
  });
});

/**
 * `pathUnder` decides whether a privacy root applies: matching too much hides files the viewer
 * never excluded, too little is a leak nothing shows. The host has the same rule (`path_under`),
 * and both suites read the cases from `shared/path-under.txt`.
 */
describe('path comparison', () => {
  interface Vector {
    path: string;
    root: string;
    want: boolean;
    n: number;
  }

  const VECTORS: Vector[] = VECTORS_RAW.split('\n').flatMap((raw, i): Vector[] => {
    const n = i + 1;
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return [];
    const parts = line.split('\t');
    if (parts.length !== 3) throw new Error(`line ${n}: expected <path> TAB <root> TAB yes|no`);
    const [path, root, want] = parts;
    if (want !== 'yes' && want !== 'no') throw new Error(`line ${n}: expected yes|no, got ${want}`);
    return [{ path, root, want: want === 'yes', n }];
  });

  // A vectors file moved or reformatted would parse to nothing and pass in silence. A floor, not a
  // count: adding a case edits no test. Mirrored in the host's test.
  it('reads the shared vectors', () => {
    expect(VECTORS.length).toBeGreaterThanOrEqual(15);
  });

  for (const v of VECTORS) {
    it(`line ${v.n}: pathUnder(${v.path || '""'}, ${v.root || '""'}) === ${v.want}`, () => {
      expect(pathUnder(v.path, v.root)).toBe(v.want);
    });
  }

  describe('samePath', () => {
    it('ignores case and separator direction, on both sides', () => {
      expect(samePath('E:/Videos/ep1.mkv', 'e:\\videos\\EP1.MKV')).toBe(true);
    });

    it('is not fooled by a shared prefix', () => {
      expect(samePath('/a/ep1.mkv', '/a/ep10.mkv')).toBe(false);
    });

    it('does not treat a folder as the file inside it', () => {
      expect(samePath('/a', '/a/b.mkv')).toBe(false);
    });
  });
});

describe('timeEm', () => {
  it('is the same for every time of a shape', () => {
    expect(timeEm('1:11:11')).toBe(timeEm('0:00:00'));
    expect(timeEm('1:11:11')).toBeGreaterThan(timeEm('11:11'));
  });
});

describe('splitPath', () => {
  it('keeps the last name apart, whichever way the slashes lean', () => {
    expect(splitPath('/Users/anna/Movies/Films')).toEqual(['/Users/anna/Movies/', 'Films']);
    expect(splitPath('D:\\Video\\Films')).toEqual(['D:\\Video\\', 'Films']);
    expect(splitPath('/Volumes/Films/')).toEqual(['/Volumes/', 'Films/']);
  });

  it('has nothing to cut in a root or a bare name', () => {
    expect(splitPath('D:\\')).toEqual(['', 'D:\\']);
    expect(splitPath('/')).toEqual(['', '/']);
    expect(splitPath('Films')).toEqual(['', 'Films']);
    expect(splitPath('')).toEqual(['', '']);
  });
});
