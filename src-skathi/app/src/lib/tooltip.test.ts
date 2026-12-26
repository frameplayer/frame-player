/** Which movements of the pointer take a tooltip down (tooltip.svelte.ts). */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { initTooltips, raiseTip, tips, VOLUME_CONTROL, volumeTipUp } from './tooltip.svelte';

type Listener = (e: unknown) => void;
const listeners = new Map<string, Listener>();

/// An anchor of a tip and the parts inside it, as far as the module looks at them.
function row(tip: string) {
  const el = {
    isConnected: true,
    getAttribute: (name: string) => (name === 'data-tip' ? tip : null),
    hasAttribute: () => false,
    setAttribute: () => {},
    removeAttribute: () => {},
    getBoundingClientRect: () => ({ left: 100, top: 300, right: 300, bottom: 340, width: 200, height: 40 }),
    closest: (selector: string): unknown => (selector === '[data-tip]' ? el : null),
  };
  const part = () => ({ closest: el.closest });
  return { el, name: part(), about: part() };
}
const nowhere = { closest: () => null };

/// The pointer goes from one element to another, as an engine tells it: out, then over.
function move(from: unknown, to: unknown) {
  listeners.get('pointerout')?.({ target: from, relatedTarget: to });
  listeners.get('pointerover')?.({ target: to, relatedTarget: from });
}

let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    innerWidth: 1000,
    innerHeight: 800,
    addEventListener: (name: string, fn: Listener) => listeners.set(name, fn),
    removeEventListener: (name: string) => listeners.delete(name),
  });
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
  stop = initTooltips();
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('stays as it is while the pointer moves about inside its anchor', async () => {
  const a = row('one');
  move(nowhere, a.name);
  await vi.advanceTimersByTimeAsync(500);
  const up = tips.tooltip;
  expect(up?.text).toBe('one');
  move(a.name, a.about);
  expect(tips.tooltip).toBe(up);
  // Nor is it shown afresh when another delay would be over.
  await vi.advanceTimersByTimeAsync(1000);
  expect(tips.tooltip).toBe(up);
});

it('comes after one delay, whatever parts of the anchor the pointer crossed meanwhile', async () => {
  const a = row('one');
  move(nowhere, a.name);
  await vi.advanceTimersByTimeAsync(300);
  move(a.name, a.about);
  await vi.advanceTimersByTimeAsync(200);
  expect(tips.tooltip?.text).toBe('one');
});

it('goes when the pointer leaves the anchor, and comes again on a return', async () => {
  const a = row('one');
  move(nowhere, a.name);
  await vi.advanceTimersByTimeAsync(500);
  move(a.name, nowhere);
  expect(tips.tooltip).toBeNull();
  move(nowhere, a.about);
  await vi.advanceTimersByTimeAsync(500);
  expect(tips.tooltip?.text).toBe('one');
});

it('gives way to the next anchor at once', async () => {
  const a = row('one');
  const b = row('two');
  move(nowhere, a.name);
  await vi.advanceTimersByTimeAsync(500);
  move(a.name, b.name);
  expect(tips.tooltip).toBeNull();
  await vi.advanceTimersByTimeAsync(500);
  expect(tips.tooltip?.text).toBe('two');
});

it('comes up at once for the wheel over the volume, and says then that it is up', async () => {
  vi.stubGlobal('Element', class {});
  vi.stubGlobal('HTMLElement', Element);
  const el: Record<string, unknown> = Object.assign(Object.create(Element.prototype), row('Volume: 50').el);
  el.hasAttribute = (name: string) => name === 'data-tip-drag';
  el.closest = (selector: string) => (selector === '[data-tip]' || selector === VOLUME_CONTROL ? el : null);
  expect(volumeTipUp()).toBe(false);
  move(nowhere, el);
  raiseTip(el as unknown as EventTarget);
  expect(tips.tooltip?.text).toBe('Volume: 50');
  expect(volumeTipUp()).toBe(true);
  // The hover's own delay does not bring it a second time.
  const up = tips.tooltip;
  await vi.advanceTimersByTimeAsync(1000);
  expect(tips.tooltip).toBe(up);
  move(el, nowhere);
  expect(volumeTipUp()).toBe(false);
  // An ordinary button's tip is not raised by a wheel over it.
  el.hasAttribute = () => false;
  raiseTip(el as unknown as EventTarget);
  expect(tips.tooltip).toBeNull();
});
