import { describe, expect, it } from 'vitest';
import {
  followed,
  follows,
  migrate,
  movedBy,
  offered,
  parsePicks,
  resolve,
  serializePicks,
  splitLayout,
  waiting,
  withPick,
  withoutPick,
  type Picks,
} from './appearance';

describe('following', () => {
  it('with nothing picked: glass, a glass bar, the preview above the bar', () => {
    expect(resolve({})).toEqual({
      theme: 'glass',
      bar: 'glass',
      width: 'full',
      preview: 'above',
      transport: 'centered',
      density: 'regular',
      title: 'top',
    });
  });

  it('the minimal theme takes the bar and the preview with it', () => {
    expect(resolve({ theme: 'minimal' })).toEqual({
      theme: 'minimal',
      bar: 'minimal',
      width: 'full',
      preview: 'above',
      transport: 'centered',
      density: 'regular',
      title: 'top',
    });
  });

  it('the matte theme takes the bar; the preview stays above it', () => {
    expect(resolve({ theme: 'matte' })).toMatchObject({ bar: 'matte', preview: 'above' });
  });

  it('the preview is above the bar on every bar', () => {
    for (const bar of ['glass', 'matte', 'minimal'] as const) {
      for (const theme of ['glass', 'matte', 'minimal'] as const) expect(resolve({ theme, bar }).preview).toBe('above');
    }
  });
});

describe('a pick', () => {
  it('stays through every change of theme', () => {
    let picks: Picks = withPick({}, 'preview', 'near');
    for (const theme of ['matte', 'glass', 'glass'] as const) {
      picks = withPick(picks, 'theme', theme);
      expect(resolve(picks).preview).toBe('near');
    }
  });

  it('of a bar stays when the theme changes', () => {
    let picks: Picks = withPick({}, 'bar', 'matte');
    picks = withPick(picks, 'theme', 'minimal');
    expect(resolve(picks)).toMatchObject({ theme: 'minimal', bar: 'matte', preview: 'above' });
  });

  it('touches no other key', () => {
    const picks = withPick(withPick({}, 'theme', 'minimal'), 'transport', 'left');
    expect(picks).toEqual({ theme: 'minimal', transport: 'left' });
  });

  it('equal to what it would follow to is still a pick', () => {
    expect(follows(withPick({}, 'preview', 'above'), 'preview')).toBe(false);
  });
});

describe('two that cannot be together', () => {
  it('the last pick wins, the other waits and says why, and comes back', () => {
    const near: Picks = withPick({}, 'preview', 'near');
    const classic = withPick(near, 'theme', 'minimal');
    expect(resolve(classic)).toMatchObject({ bar: 'minimal', preview: 'above' });
    expect(waiting(classic)).toEqual({ preview: 'classic_preview' });
    expect(movedBy(near, classic)).toEqual({ aside: ['preview'], back: [] });
    const back = withPick(classic, 'theme', 'glass');
    expect(resolve(back).preview).toBe('near');
    expect(movedBy(classic, back)).toEqual({ aside: [], back: ['preview'] });
  });

  it('a compact bar and the title in it, both ways round', () => {
    const inBar = withPick({}, 'title', 'bar');
    const compact = withPick(inBar, 'density', 'compact');
    expect(resolve(compact)).toMatchObject({ density: 'compact', title: 'top' });
    expect(waiting(compact)).toEqual({ title: 'compact_title' });
    const again = withPick(compact, 'title', 'both');
    expect(resolve(again)).toMatchObject({ density: 'regular', title: 'both' });
    expect(waiting(again)).toEqual({ density: 'compact_title' });
    expect(resolve(withPick(again, 'title', 'top'))).toMatchObject({ density: 'compact', title: 'top' });
  });

  it('a floating bar picked under the minimal theme brings a panel, and the theme picked again takes it back', () => {
    const floating = withPick({ theme: 'minimal' }, 'width', 'floating');
    expect(resolve(floating)).toMatchObject({ theme: 'minimal', bar: 'glass', width: 'floating' });
    expect(resolve(withPick(floating, 'theme', 'minimal'))).toMatchObject({ bar: 'minimal', width: 'full' });
    const bar = withPick(floating, 'bar', 'minimal');
    expect(resolve(bar)).toMatchObject({ bar: 'minimal', width: 'full' });
    expect(resolve(withPick(bar, 'width', 'floating'))).toMatchObject({ bar: 'glass', width: 'floating' });
  });

  it('a pick that was displaced by two waits for both', () => {
    let picks = withPick({}, 'preview', 'overlap');
    picks = withPick(picks, 'density', 'compact');
    picks = withPick(picks, 'bar', 'minimal');
    expect(resolve(picks)).toMatchObject({ bar: 'minimal', density: 'compact', preview: 'above' });
    picks = withPick(picks, 'bar', 'glass');
    expect(resolve(picks).preview).toBe('above');
    expect(resolve(withPick(picks, 'density', 'regular')).preview).toBe('overlap');
  });

  it('no two in force ever clash, whatever was picked and in whatever order', () => {
    const steps: [keyof Picks, string][] = [
      ['theme', 'minimal'], ['bar', 'minimal'], ['bar', 'matte'], ['width', 'floating'],
      ['title', 'both'], ['preview', 'overlap'], ['density', 'compact'], ['theme', 'glass'],
    ];
    for (const a of steps) for (const b of steps) for (const c of steps) {
      const picks = [a, b, c].reduce<Picks>((p, [k, v]) => withPick(p, k, v as never), {});
      const l = resolve(picks);
      expect(l[c[0]]).toBe(c[1]);
      if (l.bar === 'minimal') expect(l).toMatchObject({ width: 'full', preview: 'above', title: 'top' });
      if (l.density === 'compact') expect([l.title, l.preview]).not.toEqual(expect.arrayContaining(['both']));
      if (l.density === 'compact') expect(l.preview).not.toBe('overlap');
    }
  });
});

describe('the bar and the rest', () => {
  it('the transport and the density are two choices: all four pairs, under every bar', () => {
    for (const bar of ['glass', 'matte', 'minimal'] as const) {
      for (const transport of ['centered', 'left'] as const) {
        for (const density of ['regular', 'compact'] as const) {
          expect(resolve({ bar, transport, density })).toMatchObject({ bar, transport, density });
        }
      }
    }
  });

  it('picking one of the two leaves the other following', () => {
    const picks = withPick({}, 'density', 'compact');
    expect(follows(picks, 'transport')).toBe(true);
    expect(resolve(withPick(picks, 'transport', 'left'))).toMatchObject({ transport: 'left', density: 'compact' });
    expect(resolve(withoutPick(withPick(picks, 'transport', 'left'), 'density'))).toMatchObject({
      transport: 'left',
      density: 'regular',
      title: 'top',
    });
  });

  it('a host without a panel bar has one look', () => {
    const caps = { panel: false };
    expect(resolve({}, caps)).toEqual({
      theme: 'minimal',
      bar: 'minimal',
      width: 'full',
      preview: 'above',
      transport: 'centered',
      density: 'regular',
      title: 'top',
    });
    expect(
      resolve({ theme: 'glass', bar: 'matte', width: 'floating', preview: 'near', transport: 'left', density: 'compact' }, caps),
    ).toEqual({ theme: 'minimal', bar: 'minimal', width: 'full', preview: 'above', transport: 'centered', density: 'regular', title: 'top' });
  });
});

describe('the floating bar', () => {
  it('is offered where the host draws panels', () => {
    expect(offered('width', 'floating', { panel: true })).toBe(true);
    expect(offered('width', 'floating', { panel: false })).toBe(false);
    expect(offered('width', 'full', { panel: false })).toBe(true);
    expect(offered('theme', 'glass', { panel: false })).toBe(false);
  });

  it('has the times above the seekbar until the density is picked', () => {
    expect(resolve({ width: 'floating' })).toMatchObject({ width: 'floating', density: 'regular' });
    expect(followed({ width: 'floating', density: 'compact' }, 'density')).toBe('regular');
  });

  it('is stored and read back', () => {
    expect(parsePicks(serializePicks({ width: 'floating' }))).toEqual({ width: 'floating' });
    expect(parsePicks('{"width":"narrow"}')).toEqual({});
  });
});

describe('reset', () => {
  it('returns a choice to following', () => {
    let picks: Picks = { theme: 'minimal', preview: 'above', bar: 'glass' };
    picks = withoutPick(picks, 'bar');
    expect(follows(picks, 'bar')).toBe(true);
    expect(resolve(picks).bar).toBe('minimal');
    expect(picks.preview).toBe('above');
  });

  it('`followed` says where a reset would land', () => {
    const picks: Picks = { theme: 'minimal', preview: 'above', bar: 'glass' };
    expect(followed(picks, 'bar')).toBe('minimal');
    expect(followed(picks, 'preview')).toBe('above');
    expect(followed(picks, 'theme')).toBe('glass');
  });
});

describe('storage', () => {
  it('only picks are written', () => {
    expect(JSON.parse(serializePicks({}))).toEqual({ v: 2 });
    expect(JSON.parse(serializePicks({ preview: 'above' }))).toEqual({ v: 2, preview: 'above' });
  });

  it('round-trips', () => {
    const picks: Picks = { theme: 'matte', transport: 'left', density: 'compact' };
    expect(parsePicks(serializePicks(picks))).toEqual(picks);
  });

  it('an unknown value or broken text is no pick', () => {
    expect(parsePicks('{"theme":"acrylic","preview":"inline","transport":"left","density":"dense"}')).toEqual({
      transport: 'left',
    });
    expect(parsePicks('not json')).toEqual({});
    expect(parsePicks(null)).toEqual({});
    expect(parsePicks('[1]')).toEqual({});
  });
});

describe('a profile from before the last pick won', () => {
  it('shows what it showed: the choice higher in the chain is in force', () => {
    expect(resolve(parsePicks('{"theme":"minimal","width":"floating","preview":"near"}'))).toMatchObject({
      bar: 'minimal',
      width: 'full',
      preview: 'above',
      density: 'regular',
    });
    expect(resolve(parsePicks('{"preview":"overlap","density":"compact"}'))).toMatchObject({ preview: 'above', density: 'compact' });
    expect(resolve(parsePicks('{"theme":"minimal","bar":"matte","width":"floating"}'))).toMatchObject({ theme: 'minimal', bar: 'matte', width: 'floating' });
  });

  it('a floating bar whose density followed stays compact', () => {
    const picks = parsePicks('{"width":"floating"}');
    expect(resolve(picks)).toMatchObject({ width: 'floating', density: 'compact' });
    expect(parsePicks(serializePicks(picks))).toEqual(picks);
    expect(resolve(parsePicks('{"width":"floating","density":"regular"}')).density).toBe('regular');
  });

  it('the order of picking is kept in the text', () => {
    const picks = withPick(withPick({}, 'density', 'compact'), 'title', 'bar');
    expect(resolve(parsePicks(serializePicks(picks)))).toEqual(resolve(picks));
    expect(resolve(picks).title).toBe('bar');
  });
});

describe('the one layout choice of the first builds', () => {
  it('compact becomes a compact bar, the transport still following', () => {
    expect(splitLayout('compact')).toEqual({ density: 'compact' });
    const picks = parsePicks('{"theme":"matte","layout":"compact"}');
    expect(picks).toEqual({ theme: 'matte', density: 'compact' });
    expect(resolve(picks)).toMatchObject({ transport: 'centered', density: 'compact' });
  });

  it('left and centered become picks of the transport', () => {
    expect(parsePicks('{"layout":"left"}')).toEqual({ transport: 'left' });
    expect(parsePicks('{"layout":"centered"}')).toEqual({ transport: 'centered' });
    expect(resolve(parsePicks('{"layout":"left"}'))).toMatchObject({ transport: 'left', density: 'regular' });
  });

  it('is written back in the new shape, and a key of the new shape beside it wins', () => {
    expect(JSON.parse(serializePicks(parsePicks('{"layout":"compact"}')))).toEqual({ v: 2, density: 'compact' });
    expect(parsePicks('{"layout":"compact","density":"regular"}')).toEqual({ density: 'regular' });
    expect(parsePicks('{"layout":"left","transport":"centered"}')).toEqual({ transport: 'centered' });
  });

  it('anything else is no pick', () => {
    expect(splitLayout('dense')).toEqual({});
    expect(splitLayout(undefined)).toEqual({});
    expect(parsePicks('{"layout":3}')).toEqual({});
  });
});

describe('migration', () => {
  it('a profile on the defaults keeps following', () => {
    expect(migrate({})).toEqual({});
    expect(migrate({ preview: 'above' })).toEqual({});
  });

  it('a value that differs from the default becomes a pick', () => {
    const picks = migrate({ preview: 'near' });
    expect(picks).toEqual({ preview: 'near' });
    // and what the viewer sees is what they had
    expect(resolve(picks).preview).toBe('near');
  });

  it('what the viewer sees does not change, whatever they had', () => {
    for (const preview of ['above', 'near', 'overlap'] as const) {
      for (const transport of ['centered', 'left'] as const) {
        for (const density of ['regular', 'compact'] as const) {
          const seen = resolve(migrate({ preview, transport, density }));
          // A compact bar has no room for `overlap`: it steps back to the default.
          const shown = preview === 'overlap' && density === 'compact' ? 'above' : preview;
          expect(seen).toMatchObject({ theme: 'glass', bar: 'glass', preview: shown, transport, density });
        }
      }
    }
  });

  it('a value that is no longer one is no pick', () => {
    expect(migrate({ preview: 'inline' })).toEqual({});
  });

  it('on a host without a panel bar nothing is picked for it', () => {
    expect(migrate({ preview: 'above' }, { panel: false })).toEqual({});
  });
});
