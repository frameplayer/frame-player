import { describe, expect, it } from 'vitest';

import { latest } from '../latest';
import { matchLoad, type Load } from './loads';

const opens = latest();
const load = (path: string, attach: string[] = []): Load<string> => ({ path, run: opens.begin(), attach });

describe('a file-loaded is matched to its own load', () => {
  it('a retry of a failed open of the same address is the one credited, with its own tracks', () => {
    const failed = load('https://x.example/a.mp4', ['old.srt']);
    const retry = load('https://x.example/a.mp4', ['new.srt']);
    const [hit, rest] = matchLoad([failed, retry], 'https://x.example/a.mp4');
    expect(hit).toBe(retry);
    expect(rest).toEqual([]);
  });

  it('records before the match are retired, later ones kept', () => {
    const a = load('/a.mkv');
    const b = load('/b.mkv');
    const c = load('/c.mkv');
    const [hit, rest] = matchLoad([a, b, c], '/b.mkv');
    expect(hit).toBe(b);
    expect(rest).toEqual([c]);
  });

  it('a playlist step matches nothing and retires nothing', () => {
    const a = load('/a.mkv');
    const [hit, rest] = matchLoad([a], '/next.mkv');
    expect(hit).toBeNull();
    expect(rest).toEqual([a]);
  });
});
