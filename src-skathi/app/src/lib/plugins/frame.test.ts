import { expect, it } from 'vitest';
import { CLOSED, frameOf, type Frame, type Seen } from './frame';

const seen = (over: Partial<Seen>): Seen => ({ shape: 'empty', key: '1/', title: '', back: '', art: false, busy: false, stopped: false, wide: false, ...over });
const LIST = seen({ shape: 'wide', key: '1/2', title: 'Films' });
const FILM = seen({ shape: 'wide', key: '1/9 River', title: 'River', back: 'Films', art: true });
const SPINNER = seen({ key: '1/5' });
const SIGN_IN = seen({ shape: 'form', key: '1/3', title: 'Sign in' });

/** Each step twice: what is on screen may be read again with nothing changed. */
function through(...steps: Seen[]): Frame {
  let frame = CLOSED;
  for (const s of steps) {
    frame = frameOf(frame, s);
    expect(frameOf(frame, s)).toEqual(frame);
  }
  return frame;
}

it('keeps the width, the height, the title and the way back from one page to the next', () => {
  expect(through(LIST)).toMatchObject({ wide: true, title: 'Films', held: 0, waiting: false, arrived: 0 });
  expect(through(LIST, SPINNER)).toMatchObject({ wide: true, title: 'Films', held: 1, waiting: true });
  expect(through(LIST, SPINNER, FILM)).toMatchObject({ wide: true, title: 'River', back: 'Films', held: 0, waiting: false, arrived: 1 });
  expect(through(LIST, FILM, SPINNER)).toMatchObject({ title: 'River', back: 'Films', art: true, held: 1 });
  expect(through(LIST, FILM, SPINNER, LIST)).toMatchObject({ title: 'Films', back: '', art: false, held: 0 });
  // The plugin's own word for what is on its way goes first.
  expect(through(LIST, { ...SPINNER, title: 'River' }).title).toBe('River');
  // Another surface, of a search or of the next isolate, comes into the same sheet.
  expect(through(LIST, seen({ key: '2/' }))).toMatchObject({ wide: true, held: 1, title: 'Films' });
});

it('has nothing to keep before the first page', () => {
  expect(through(SPINNER)).toMatchObject({ wide: false, held: 0, waiting: true });
  expect(through(SPINNER, LIST)).toMatchObject({ wide: true, held: 0, arrived: 0 });
  expect(through(seen({ wide: true }))).toMatchObject({ wide: true, held: 0 });
});

it('a first page that is busy already reads the same twice', () => {
  const list = { ...LIST, busy: true };
  expect(through(list)).toMatchObject({ begun: true, title: 'Films', held: 1 });
  expect(through(SPINNER, list, LIST)).toMatchObject({ held: 0, arrived: 0 });
});

it('a form is narrow, busy or not, and a word for a page on its way is not a form', () => {
  expect(through(LIST, SPINNER, SIGN_IN)).toMatchObject({ wide: false, title: 'Sign in', held: 0 });
  expect(through(LIST, { ...SIGN_IN, busy: true }).wide).toBe(false);
  expect(through(SIGN_IN, SPINNER)).toMatchObject({ wide: false, held: 1 });
  const words = seen({ shape: 'words', key: '1/7' });
  expect(through(LIST, { ...words, busy: true })).toMatchObject({ wide: true, waiting: true });
  expect(through(LIST, words)).toMatchObject({ wide: false, waiting: false });
});

it('busy over the page that stands keeps its title and its height', () => {
  const busy = { ...FILM, title: '', busy: true };
  expect(through(FILM, busy)).toMatchObject({ title: 'River', held: 1, waiting: false });
  expect(through(FILM, busy, { ...FILM, title: '' })).toMatchObject({ title: '', held: 0 });
});

it('a plugin that stays busy keeps a least height alone, taken anew when its page goes', () => {
  const list = { ...LIST, title: '', busy: true };
  expect(through(LIST, list)).toMatchObject({ held: 1 });
  const on = through(FILM, { ...FILM, busy: true }, { ...SPINNER, busy: true }, list);
  expect(on).toMatchObject({ wide: true, title: '', back: '', held: 2, waiting: false, arrived: 1 });
  expect(through(LIST, list, { ...SPINNER, busy: true }).held).toBe(2);
});

it('a failure is said at the height it takes, in a sheet as wide as it was', () => {
  const failed = seen({ stopped: true });
  expect(through(FILM, SPINNER, failed)).toMatchObject({ wide: true, held: 0, title: '', back: '', waiting: false });
  expect(through(FILM, failed, SPINNER, LIST)).toMatchObject({ wide: true, held: 0, title: 'Films' });
});
