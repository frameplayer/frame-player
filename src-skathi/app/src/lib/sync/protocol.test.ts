import { describe, expect, it } from 'vitest';

// Vite's `?raw`, so a file that moved fails the build instead of the assertion.
import FIXTURE_RAW from '../../../../../shared/sync-protocol.txt?raw';

import {
  CODE_LENGTH,
  PROTOCOL_FIELDS,
  emptyTimeline,
  formatCode,
  isErrorCode,
  normalizeCode,
  positionAt,
  shouldApply,
  type ContentRef,
  type Timeline,
} from './protocol';

// ---- the shared contract ----------------------------------------------------

/**
 * The compiler proves `PROTOCOL_FIELDS` names every key of every interface; this proves the lists
 * match the ones Go produces.
 */
describe('the wire matches shared/sync-protocol.txt', () => {
  const fixture = new Map<string, string[]>();
  for (const line of FIXTURE_RAW.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [name, fields] = trimmed.split('\t');
    fixture.set(name.trim(), fields.trim().split(','));
  }

  // A file that moved, or whose every line reads as a comment, would otherwise pass in silence.
  it('parsed the fixture at all', () => {
    expect(fixture.size).toBeGreaterThanOrEqual(12);
  });

  it('names the same messages', () => {
    expect([...fixture.keys()].sort()).toEqual(Object.keys(PROTOCOL_FIELDS).sort());
  });

  for (const [name, want] of fixture) {
    it(`${name} has the agreed fields`, () => {
      expect([...(PROTOCOL_FIELDS[name] ?? [])].sort()).toEqual([...want].sort());
    });
  }
});

// ---- room codes -------------------------------------------------------------
//
// The same cases as `services/relay/internal/wire/code_test.go`: one behavior written twice.

describe('normalizeCode', () => {
  it.each([
    ['ABC123', 'ABC123', 'already canonical'],
    ['abc123', 'ABC123', 'typed in lower case'],
    ['  ABC123  ', 'ABC123', 'pasted with space around it'],
    ['ABC-123', 'ABC123', 'read aloud, written with a dash'],
    ['A B C 1 2 3', 'ABC123', 'spelled out one character at a time'],
    ['ABCO23', 'ABC023', 'O read as zero'],
    ['ABCI23', 'ABC123', 'I read as one'],
    ['ABCl23', 'ABC123', 'lower-case L read as one'],
    ['', '', 'nothing'],
    ['ABC12', '', 'too short'],
    ['ABC1234', '', 'too long'],
    ['ABC!23', '', 'punctuation that is not a separator'],
    ['ABCU23', '', 'U — not in the alphabet and not a look-alike, so a typo'],
  ])('%s → %s (%s)', (input, want) => {
    expect(normalizeCode(input)).toBe(want);
  });

  it('is idempotent, or a code it produced would be refused on arrival', () => {
    for (const input of ['abc-123', 'ABCO23', 'ABCl23', ' zzz999 ']) {
      const once = normalizeCode(input);
      expect(once).not.toBe('');
      expect(normalizeCode(once)).toBe(once);
    }
  });

  it('formats for reading aloud, and leaves anything else alone', () => {
    expect(formatCode('ABC123')).toBe('ABC-123');
    expect(formatCode('short')).toBe('short');
    expect(normalizeCode(formatCode('ABC123'))).toBe('ABC123');
  });

  it('agrees with the length the UI promises', () => {
    expect(CODE_LENGTH).toBe(6);
  });
});

// ---- the projection ---------------------------------------------------------

describe('positionAt', () => {
  const content: ContentRef = { kind: 'url', url: 'x', title: 'x', duration: 7200 };
  const playing: Timeline = {
    content,
    tracks: null,
    paused: false,
    position: 100,
    speed: 1,
    at: 10_000,
    rev: 1,
    by: 'a',
  };

  it('runs forward at the timeline speed', () => {
    expect(positionAt(playing, 12_000)).toBe(102);
    expect(positionAt({ ...playing, speed: 2 }, 12_000)).toBe(104);
    expect(positionAt({ ...playing, speed: 0.5 }, 12_000)).toBe(101);
  });

  it('does not advance while paused, however long ago the stamp was', () => {
    expect(positionAt({ ...playing, paused: true }, 999_000)).toBe(100);
  });

  it('does not advance when nothing is playing', () => {
    // `at` is stamped regardless of content.
    expect(positionAt({ ...emptyTimeline(), paused: false, at: 10_000 }, 999_000)).toBe(0);
  });

  it('runs backwards for a clock reading before the stamp — an offset is an estimate', () => {
    expect(positionAt(playing, 8_000)).toBe(98);
  });

  it('never comes out negative, because the caller seeks to it', () => {
    expect(positionAt(playing, -999_000)).toBe(0);
  });

  it('stops at the film\'s length, which the relay does not know', () => {
    const short = { ...playing, content: { ...content, duration: 120 } };
    expect(positionAt(short, 999_000)).toBe(120);
    expect(positionAt({ ...short, paused: true, position: 121.1 }, 0)).toBe(120);
    // A length nobody knows (a live stream, a torrent not yet read) bounds nothing.
    expect(positionAt({ ...playing, content: { ...content, duration: 0 } }, 1_010_000)).toBe(1100);
    // Nor does a value that is not a length: content is opaque to the relay.
    expect(positionAt({ ...playing, content: { ...content, duration: NaN } }, 1_010_000)).toBe(1100);
    expect(positionAt({ ...playing, content: { ...content, duration: '9' as unknown as number } }, 1_010_000)).toBe(1100);
  });
});

describe('isErrorCode', () => {
  it('recognizes what the relay can send', () => {
    expect(isErrorCode('no_room')).toBe(true);
    expect(isErrorCode('not_allowed')).toBe(true);
  });

  it('rejects anything else, so an unknown code cannot become a blank sentence', () => {
    expect(isErrorCode('teapot')).toBe(false);
    expect(isErrorCode('')).toBe(false);
  });
});

describe('shouldApply', () => {
  const at = (rev: number): Timeline => ({ ...emptyTimeline(), rev });

  it('takes a newer revision', () => {
    expect(shouldApply(at(3), at(4), false)).toBe(true);
  });

  it('refuses an older one', () => {
    expect(shouldApply(at(4), at(3), false)).toBe(false);
    expect(shouldApply(at(400), at(1), false)).toBe(false);
  });

  it('takes an equal revision, which is the correction after a refusal', () => {
    // `>=`, not `>`: a relay that refuses a guest's seek re-sends the timeline at the revision it
    // already had, and that is what pulls the guest back.
    expect(shouldApply(at(7), at(7), false)).toBe(true);
  });

  it('always takes the handshake', () => {
    // A room created afresh counts from zero again.
    expect(shouldApply(at(99), at(0), true)).toBe(true);
    expect(shouldApply(at(99), at(1), true)).toBe(true);
  });
});
