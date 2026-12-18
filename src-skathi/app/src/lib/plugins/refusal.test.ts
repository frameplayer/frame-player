import { describe, expect, it } from 'vitest';

import { readRefusal } from './refusal';

const read = (answer: Record<string, unknown>) => readRefusal(answer, ['home']);

describe('a plugin’s refusal', () => {
  it('is one of the known reasons, in the player’s words', () => {
    expect(read({ refused: 'sign-in' })).toEqual({ words: 'plugin.refused_sign_in', action: null, odd: null });
    expect(read({ refused: 'network', action: 'retry' })?.action).toEqual({ kind: 'retry' });
    expect(read({ refused: 'no-access', action: 'settings' })?.action).toEqual({ kind: 'settings' });
  });

  it('is not read out of an answer that is a film or nothing', () => {
    expect(read({ url: 'https://media.example.org/1.mkv' })).toBeNull();
    expect(read({})).toBeNull();
  });

  it('with a reason the player does not know has no words of its own, and the log hears of it', () => {
    const refused = read({ refused: 'Pay at https://example.org\nnow', action: 'retry' });
    expect(refused).toMatchObject({ words: null, action: { kind: 'retry' } });
    expect(refused?.odd).toContain('Pay at https://example.org now');
    expect(read({ refused: 'constructor' })?.words).toBeNull();
    expect(read({ refused: 7 })?.words).toBeNull();
  });

  it('leads to a section the plugin has, at a route of its own, and to nothing else', () => {
    expect(read({ refused: 'sign-in', action: { section: 'home', route: 'login/2' } })?.action).toEqual({ kind: 'section', section: 'home', route: 'login/2' });
    expect(read({ refused: 'sign-in', action: { section: 'home' } })?.action).toEqual({ kind: 'section', section: 'home' });
    for (const action of [{ section: 'other' }, { section: 'home', route: 5 }, { section: 'home', route: 'x'.repeat(2001) }, 'https://example.org', {}]) {
      expect(read({ refused: 'sign-in', action })).toMatchObject({ words: 'plugin.refused_sign_in', action: null, odd: 'an action it cannot have' });
    }
  });
});
