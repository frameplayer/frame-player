import { expect, it } from 'vitest';
import { needsWidth, shapeOf, startsWithArt, WIDE_TAGS, type Shaped } from './width';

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

it('a spinner, or nothing, is no page yet; words are one of their own kind', () => {
  const said = (text: string): Shaped => ({ tag: 'fp-text', kids: [{ tag: null, kids: [], text }] });
  expect(shapeOf(n(null))).toBe('empty');
  expect(shapeOf(n(null, n('fp-stack', n('fp-row', n('fp-spinner')), n('fp-divider'))))).toBe('empty');
  expect(shapeOf(n(null, said(' '), n('fp-spinner')))).toBe('empty');
  expect(shapeOf(n(null, said('Loading'), n('fp-spinner')))).toBe('words');
  expect(shapeOf(n(null, n('fp-progress')))).toBe('words');
  for (const tag of ['fp-button', 'fp-form', 'fp-input', 'fp-message', 'fp-code', 'fp-copy', 'fp-image']) {
    expect(shapeOf(n(null, said('Sign in'), n('fp-stack', n(tag)), said('Or')))).toBe('form');
  }
  // A title's page with nothing but a spinner in it is that title's page.
  expect(shapeOf(n(null, n('fp-detail', n('fp-spinner'))))).toBe('wide');
});

it('says when the sheet begins with a wide picture: a title\'s page with one, first on the page', () => {
  const film: Shaped = { tag: 'fp-detail', kids: [], props: { backdrop: 'https://films.example/a.jpg' } };
  expect(startsWithArt(n(null, film))).toBe(true);
  expect(startsWithArt(n(null, n('fp-form', n('fp-stack', film))))).toBe(true);
  expect(startsWithArt(n(null, n('fp-text'), film))).toBe(false);
  expect(startsWithArt(n(null, n('fp-tabs', film)))).toBe(false);
  expect(startsWithArt(n(null, n('fp-detail')))).toBe(false);
  expect(startsWithArt(n(null, n('fp-stack')))).toBe(false);
  expect(startsWithArt(n(null))).toBe(false);
});
