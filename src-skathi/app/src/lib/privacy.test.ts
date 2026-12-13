/**
 * The privacy decision, against the vectors the Rust twin also reads.
 *
 * `isPrivateUnder` is what the page asks before it records anything about a video; its Rust copy
 * (`decide` in thumbs.rs) is what the host asks before it writes a thumbnail, a poster or an
 * opening's fingerprint. A disagreement between them is a leak with nothing on screen to show for
 * it, so the cases live in `src-skathi/shared/privacy-decision.txt` and both suites read that file.
 */

import { describe, expect, it } from 'vitest';

import VECTORS_RAW from '../../../shared/privacy-decision.txt?raw';
import { type PrivacyRules, isPrivateUnder, sourceKind } from './privacy';

interface Vector {
  src: string;
  rules: PrivacyRules;
  want: boolean;
  n: number;
}

const list = (field: string) => (field === '-' ? [] : field.split('|'));
const flag = (field: string, n: number) => {
  if (field !== 'yes' && field !== 'no') throw new Error(`line ${n}: expected yes|no, got ${field}`);
  return field === 'yes';
};

const VECTORS: Vector[] = VECTORS_RAW.split('\n').flatMap((raw, i): Vector[] => {
  const n = i + 1;
  const line = raw.replace(/\r$/, '');
  if (line.trim() === '' || line.startsWith('#')) return [];
  const parts = line.split('\t');
  if (parts.length !== 7) throw new Error(`line ${n}: expected 7 tab-separated fields, got ${parts.length}`);
  const [src, all, excluded, allowed, links, root, want] = parts;
  if (want !== 'private' && want !== 'kept') throw new Error(`line ${n}: expected private|kept, got ${want}`);
  return [
    {
      src,
      rules: {
        all: flag(all, n),
        excluded: list(excluded),
        allowed: list(allowed),
        links: flag(links, n),
        torrentRoot: root === '-' ? null : root,
      },
      want: want === 'private',
      n,
    },
  ];
});

describe('the privacy decision', () => {
  // A file that parsed to nothing would pass in silence. Mirrored in the Rust test.
  it('reads the shared vectors', () => {
    expect(VECTORS.length).toBeGreaterThanOrEqual(30);
  });

  it.each(VECTORS)('line $n: $src', ({ src, rules, want }) => {
    expect(isPrivateUnder(src, rules)).toBe(want);
  });

  it('tells the kinds of source apart', () => {
    const hash = '0123456789abcdef0123456789abcdef01234567';
    expect(sourceKind(`torrent:${hash}/0`)).toBe('torrent');
    expect(sourceKind(`http://127.0.0.1:5/t/${hash}/0`)).toBe('torrent');
    expect(sourceKind(`magnet:?xt=urn:btih:${hash}`)).toBe('torrent');
    expect(sourceKind('/Movies/a.mkv')).toBe('file');
    expect(sourceKind('C:\\Movies\\a.mkv')).toBe('file');
    expect(sourceKind('file:///C:/a.mkv')).toBe('file');
    expect(sourceKind('https://example.com/v')).toBe('link');
    expect(sourceKind('a.mkv')).toBe('other');
  });

  // Not in the shared file because Rust's comparison does not decode a `file:` URL (path-under.txt
  // pins that part): on the page it is the file it names, judged by its folder.
  it('judges a file: URL by the folder of the file it names', () => {
    const rules: PrivacyRules = { all: false, excluded: [], allowed: ['C:\\Movies'], links: false, torrentRoot: null };
    expect(isPrivateUnder('file:///C:/Movies/a%20b.mkv', rules)).toBe(false);
    expect(isPrivateUnder('file:///C:/Other/a.mkv', rules)).toBe(true);
  });
});
