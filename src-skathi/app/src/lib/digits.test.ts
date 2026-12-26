import { describe, expect, it } from 'vitest';

// The even digits look bad in the player's own face. A readout that must not move its neighbors
// gets a width, not a feature: `timeEm` (format.ts).
const sources = import.meta.glob(['../**/*.svelte', '../**/*.css'], { query: '?raw', import: 'default', eager: true });

describe('digits', () => {
  it('are never tabular', () => {
    const bad = Object.entries(sources as Record<string, string>)
      .filter(([, text]) => /tabular-nums|["']tnum["']|slashed-zero/.test(text))
      .map(([file]) => file);
    expect(bad).toEqual([]);
    expect(Object.keys(sources).length).toBeGreaterThan(50);
  });
});
