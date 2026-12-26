/**
 * The film after a restart of the player's own: where it is, whichever machine plays it, and in no other film.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const props: Record<string, unknown> = {};
vi.mock('$host/mpv', async (orig) => ({
  ...(await orig<typeof import('$host/mpv')>()),
  command: vi.fn(async () => undefined),
  setProperty: vi.fn(async (name: string, value: unknown) => void (props[name] = value)),
}));

import { cast } from './cast.svelte';
import { session } from './cast/state.svelte';
import { history } from './history.svelte';
import { latest } from './latest';
import { player } from './player.svelte';
import { keepPlaceForRestart } from './restart-place';
import { applyResume, prepareResume, resumeLoadFailed, setPendingResume } from './resume.svelte';

const snapshot = () => JSON.parse(localStorage.getItem('frameplayer.resume') ?? 'null');
const opens = latest();

beforeEach(() => {
  localStorage.clear();
  for (const k in props) delete props[k];
  history.prefs = { enabled: true, excluded: [] };
  Object.assign(player, { filePath: '/Movies/a.mkv', timePos: 100, paused: true, eofReached: false });
  cast.following = 0;
});

describe('the place kept for a restart', () => {
  it('is the television’s while it plays the film', () => {
    keepPlaceForRestart();
    expect(snapshot()).toEqual({ path: '/Movies/a.mkv', pos: 100, paused: true });
    vi.spyOn(cast, 'remote', 'get').mockReturnValue(true);
    vi.spyOn(cast, 'paused', 'get').mockReturnValue(false);
    cast.time = 900;
    keepPlaceForRestart();
    expect(snapshot()).toEqual({ path: '/Movies/a.mkv', pos: 900, paused: false });
    // mpv has the next film already.
    cast.following = 1;
    keepPlaceForRestart();
    expect(snapshot()).toMatchObject({ pos: 100 });
    vi.restoreAllMocks();
  });

  it('keeps a pause the television has not taken yet', () => {
    vi.spyOn(cast, 'remote', 'get').mockReturnValue(true);
    vi.spyOn(cast, 'paused', 'get').mockReturnValue(false);
    cast.state = 'loading';
    session.pauseAfterLoad = true;
    keepPlaceForRestart();
    expect(snapshot()).toMatchObject({ paused: true });
    session.pauseAfterLoad = false;
    cast.state = 'idle';
    vi.restoreAllMocks();
  });

  it('is not kept for what may not be', () => {
    history.prefs = { enabled: true, excluded: ['/Movies'] };
    keepPlaceForRestart();
    expect(snapshot()).toBeNull();
  });
});

describe('the place after a restart', () => {
  it('is its own film’s', async () => {
    setPendingResume('/Movies/a.mkv', 600, true);
    await prepareResume('/Movies/a.mkv', opens.begin());
    expect(props.start).toBe('597');
    applyResume();
    expect(props.pause).toBe(true);
  });

  it('is not another film’s, opened while the first could not be', async () => {
    setPendingResume('/Movies/a.mkv', 600, true);
    player.filePath = '/Movies/b.mkv';
    await prepareResume('/Movies/b.mkv', opens.begin());
    expect(props.start).toBe('none');
    applyResume();
    expect(props.pause).toBeUndefined();
  });

  it('is gone once its film did not open', async () => {
    const letGo = setPendingResume('/Movies/a.mkv', 600, true);
    letGo();
    await prepareResume('/Movies/a.mkv', opens.begin());
    expect(props.start).toBe('none');
    setPendingResume('/Movies/a.mkv', 600, true);
    await prepareResume('/Movies/a.mkv', opens.begin());
    resumeLoadFailed();
    await prepareResume('/Movies/a.mkv', opens.begin());
    expect(props.start).toBe('none');
  });
});
