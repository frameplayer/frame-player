import { expect, it } from 'vitest';
import { roundIn } from './round';

type Holder = NonNullable<Parameters<typeof roundIn>[0]>;
const node = (tag: string, parent: Holder | null = null, kids: Holder['kids'] = []): Holder => ({ tag, parent, kids });

it('rounds the buttons of a title\'s page whatever else is in their row, and elsewhere those beside a compact select', () => {
  const detail = node('fp-detail');
  expect(roundIn(detail)).toBe(true);
  expect(roundIn(node('fp-row', detail))).toBe(true);
  expect(roundIn(node('fp-row', node('fp-stack', detail)))).toBe(false);
  expect(roundIn(node('fp-row', null, [{ tag: 'fp-select', props: { compact: true } }]))).toBe(true);
  expect(roundIn(node('fp-row', null, [{ tag: 'fp-select', props: {} }, { tag: 'fp-button', props: {} }]))).toBe(false);
  expect(roundIn(node('fp-form'))).toBe(false);
  expect(roundIn(null)).toBe(false);
});
