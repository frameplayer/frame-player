import { describe, expect, it } from 'vitest';
import { CAPABILITIES, capabilitiesCopy } from './capabilities';

describe('what the player plays as it is', () => {
  it('is the same coarse list for everybody, and each plugin gets a copy of its own', () => {
    const copy = capabilitiesCopy();
    expect(copy).toEqual(CAPABILITIES);
    expect(copy).not.toBe(CAPABILITIES);
    (copy.video as string[]).push('mine');
    expect(CAPABILITIES.video).not.toContain('mine');
    expect(Object.isFrozen(CAPABILITIES.video)).toBe(true);
    // Nothing of the machine: no graphics card, no screen, no system.
    expect(Object.keys(CAPABILITIES).sort()).toEqual(['audio', 'containers', 'hdr', 'maxResolution', 'streams', 'subtitles', 'video']);
    expect(CAPABILITIES.video).toEqual(expect.arrayContaining(['h264', 'hevc', 'av1']));
  });
});
