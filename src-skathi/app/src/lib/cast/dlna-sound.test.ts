import { describe, expect, it } from 'vitest';

import { codecsToEncode, dlnaSoundCodecs } from './dlna-sound';

const LG = ['video/x-matroska', 'video/mp4', 'audio/mpeg', 'audio/vnd.dolby.dd-raw'];

describe('the sound a DLNA renderer is given re-encoded', () => {
  it('re-encodes DTS, TrueHD and disc PCM for a renderer that lists none of them', () => {
    expect(codecsToEncode(LG).sort()).toEqual(['dts', 'mlp', 'pcm_bluray', 'pcm_dvd', 'truehd']);
  });

  it('believes a renderer that lists a codec, in any spelling and case', () => {
    expect(codecsToEncode([...LG, 'audio/vnd.DTS.HD'])).not.toContain('dts');
    expect(codecsToEncode([...LG, 'audio/vnd.dolby.mlp'])).not.toContain('truehd');
    expect(codecsToEncode([...LG, 'audio/x-dts'])).not.toContain('dts');
    expect(codecsToEncode([...LG, 'audio/dts'])).not.toContain('dts');
  });

  it('does not take AAC in ADTS for DTS', () => {
    expect(codecsToEncode([...LG, 'audio/x-adts', 'audio/vnd.dlna.adts', 'audio/aac-adts'])).toContain('dts');
  });

  it('asks for a copy only for the film’s own tracks it would play in silence', () => {
    const tracks = [
      { codec: 'ac3', external: false },
      { codec: 'dts', external: false },
      { codec: 'dts', external: false },
      { codec: 'truehd', external: true },
      { codec: null },
    ];
    expect(dlnaSoundCodecs(tracks, LG)).toEqual(['dts']);
    expect(dlnaSoundCodecs(tracks, [...LG, 'audio/dts'])).toEqual([]);
    expect(dlnaSoundCodecs([{ codec: 'eac3' }, { codec: 'aac' }], LG)).toEqual([]);
  });
});
