import { describe, expect, it } from 'vitest';

import { devKey, devSteps, readDevLinks, type DevLink } from './dev-links';

const link = (over: Partial<DevLink> = {}): DevLink => ({ id: 'org.example.shelf', path: '/Users/anna/shelf/dist/plugin', build: '1', known: 'on', ...over });
const none = { reload: [], ask: null, skip: [] };

describe('developer mode', () => {
  it('reads only what reads well, and anything but on or off as not known', () => {
    expect(readDevLinks(null)).toEqual([]);
    expect(readDevLinks([link(), { id: 'x' }, null, { ...link(), build: '' }, { ...link(), known: true }, link({ known: 'off' })]))
      .toEqual([link(), link({ known: 'no' }), link({ known: 'off' })]);
  });

  it('loads a running folder again at each new build, and not for the same one', () => {
    const seen = new Map<string, string>();
    expect(devSteps([link()], seen, new Set()).reload).toEqual([link()]);
    seen.set(devKey(link()), '1');
    expect(devSteps([link()], seen, new Set())).toEqual(none);
    expect(devSteps([link({ build: '2' })], seen, new Set()).reload).toEqual([link({ build: '2' })]);
  });

  it('does not switch a plugin the viewer switched off back on, nor ask about it', () => {
    expect(devSteps([link({ known: 'off' })], new Map(), new Set())).toEqual({ ...none, skip: [link({ known: 'off' })] });
  });

  it('asks about any other folder, one at a time, and never again after a no', () => {
    const a = link({ known: 'no' });
    const b = link({ id: 'org.example.other', known: 'no' });
    expect(devSteps([a, b], new Map(), new Set()).ask).toEqual(a);
    expect(devSteps([a, b], new Map(), new Set([devKey(a)])).ask).toEqual(b);
    expect(devSteps([a, link({ known: 'no', build: '2' })], new Map(), new Set([devKey(a)]))).toEqual(none);
    // Another folder of the same plugin is another question.
    expect(devSteps([link({ known: 'no', path: '/Users/anna/copy' })], new Map(), new Set([devKey(a)])).ask?.path).toBe('/Users/anna/copy');
  });
});
