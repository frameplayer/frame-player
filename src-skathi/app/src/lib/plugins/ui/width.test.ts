import { expect, it } from 'vitest';
import { needsWidth, WIDE_TAGS, type Shaped } from './width';

const n = (tag: string | null, ...kids: Shaped[]): Shaped => ({ tag, kids });

it('a page of fields, a code and buttons is a form, and needs no wide sheet', () => {
  expect(needsWidth(n(null))).toBe(false);
  const signIn = n(null, n('fp-stack', n('fp-heading', n(null)), n('fp-code'), n('fp-row', n('fp-button', n(null)), n('fp-button')), n('fp-spinner')));
  expect(needsWidth(signIn)).toBe(false);
  expect(needsWidth(n(null, n('fp-form', n('fp-input'), n('fp-switch'), n('fp-message', n('fp-button')))))).toBe(false);
});

it('a page with cards, tabs or a title’s page anywhere in it needs the catalog’s width', () => {
  for (const tag of WIDE_TAGS) expect(needsWidth(n(null, n('fp-stack', n('fp-row', n(tag)))))).toBe(true);
  expect(needsWidth(n(null, n('fp-text'), n('fp-stack', n('fp-stack', n('fp-shelf', n('fp-card'))))))).toBe(true);
  expect([...WIDE_TAGS].sort()).toEqual(['fp-detail', 'fp-grid', 'fp-list', 'fp-shelf', 'fp-tabs']);
});
