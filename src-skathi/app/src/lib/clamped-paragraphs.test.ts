import { describe, expect, it } from 'vitest';

const styles = import.meta.glob<string>('../**/*.svelte', { query: '?raw', import: 'default', eager: true });

/** A component's style rules, as `[selector, declarations]`; a rule inside an at-rule is read as any other. */
const rulesOf = (file: string): [string, string][] => {
  const css = (/<style[^>]*>([\s\S]*)<\/style>/.exec(file)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
};
const classes = (selector: string): string[] => selector.match(/\.[\w-]+/g) ?? [];

// Skathi counts a clamp's lines over the whole text only where the text ends in an ellipsis; without one it counts
// the wraps alone, and every paragraph after those are used up is one line cut at the edge (KNOWN-ISSUES 120).
describe('a clamped text that keeps its line breaks', () => {
  it('ends in an ellipsis', () => {
    const clamped: string[] = [];
    const bare: string[] = [];
    for (const [file, source] of Object.entries(styles)) {
      const rules = rulesOf(source);
      const broken = new Set(rules.filter(([, d]) => /white-space:\s*pre-(line|wrap)/.test(d)).flatMap(([s]) => classes(s)));
      for (const [selector, d] of rules) {
        if (!/display:\s*-webkit-box|line-clamp:/.test(d) || !classes(selector).some((c) => broken.has(c))) continue;
        clamped.push(selector);
        if (!/text-overflow:\s*ellipsis/.test(d)) bare.push(`${file} ${selector}`);
      }
    }
    expect(clamped).toContain('.ptext.cut');
    expect(bare).toEqual([]);
  });
});
