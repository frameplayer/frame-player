/**
 * The browser globals this codebase reads at *module scope* (`i18n.svelte.ts` decides the locale when it is
 * imported). By hand and not jsdom: anything beyond these has to be stubbed in the test that needs it, where a reader
 * can see it. `localStorage` is a real implementation, because the history store round-trips JSON through it.
 */

class MemoryStorage implements Storage {
  #map = new Map<string, string>();

  get length() {
    return this.#map.size;
  }
  key(i: number) {
    return [...this.#map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.#map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.#map.set(k, String(v));
  }
  removeItem(k: string) {
    this.#map.delete(k);
  }
  clear() {
    this.#map.clear();
  }
}

Object.defineProperty(globalThis, 'localStorage', {
  value: new MemoryStorage(),
  writable: true,
  configurable: true,
});

// English, so a test asserting on a `t()` string does not depend on the machine it runs on.
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'en-US' },
  writable: true,
  configurable: true,
});

// `i18n` also sets `<html lang>` when it loads. Deliberately not more: the markup is checked by the CSS gates.
Object.defineProperty(globalThis, 'document', {
  value: { documentElement: { lang: 'en', setAttribute: () => {} } },
  writable: true,
  configurable: true,
});
