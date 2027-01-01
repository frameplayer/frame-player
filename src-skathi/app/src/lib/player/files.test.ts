import { describe, expect, it } from 'vitest';

import { AUDIO_EXTENSIONS, dubMatching, hasPicture, isAudioPath, SUBTITLE_EXTENSIONS, VIDEO_EXTENSIONS } from './files';

describe('the extension lists', () => {
  it('are the file associations, so a format is never queued without being associated', () => {
    expect(VIDEO_EXTENSIONS).toContain('rmvb');
    expect(VIDEO_EXTENSIONS).toContain('mkv');
    expect(AUDIO_EXTENSIONS).toContain('m4b');
  });

  it('spell every extension the way a ProgId can carry it', () => {
    // file_types.rs names each Windows file type `FramePlayer2.<ext>`, and a
    // ProgId takes letters, digits and periods: `dvr-ms` would not be one.
    for (const ext of [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS]) {
      expect(ext).toMatch(/^[a-z0-9]+$/);
    }
  });

  it('never name one extension twice, or as two kinds', () => {
    const all = [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS, ...SUBTITLE_EXTENSIONS];
    expect(new Set(all).size).toBe(all.length);
  });

  it('decide which files are audio', () => {
    expect(isAudioPath('/books/Chapter 1.m4b')).toBe(true);
    expect(isAudioPath('/films/Film.RMVB')).toBe(false);
  });
});

describe('hasPicture', () => {
  it('says yes only by the tracks read for the open file', () => {
    const link = 'https://example.com/stream';
    expect(hasPicture({ filePath: link, tracksOf: null, pictureTracks: 0 })).toBe(false);
    expect(hasPicture({ filePath: link, tracksOf: '/films/last.mkv', pictureTracks: 1 })).toBe(false);
    expect(hasPicture({ filePath: link, tracksOf: link, pictureTracks: 0 })).toBe(false);
    expect(hasPicture({ filePath: link, tracksOf: link, pictureTracks: 1 })).toBe(true);
  });
});

describe('dubMatching', () => {
  it('matches a name too short to tell, or without letters, whole', () => {
    for (const path of ['/v/3.mp4', 'D:\\v\\01.mkv', '/v/ep1.mp4', '/v/2024-12-31 (1).mp4', '/v/第1集.mp4']) {
      expect(dubMatching(path)).toBe('exact');
    }
  });

  it('lets a real name carry a studio behind it', () => {
    for (const path of ['/v/Show - 01.mkv', 'D:\\v\\Movie.2019.mkv', '/v/S01E01.mkv', '/v/流浪地球.mp4']) {
      expect(dubMatching(path)).toBe('fuzzy');
    }
  });
});
