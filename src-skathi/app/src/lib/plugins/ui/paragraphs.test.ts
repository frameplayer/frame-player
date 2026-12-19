import { describe, expect, it } from 'vitest';
import { paragraphs } from './paragraphs';

describe('paragraphs', () => {
  it('puts one drawn line between two paragraphs', () => {
    expect(paragraphs('One.\n\nTwo.')).toBe('One.\n\u00a0\nTwo.');
    expect(paragraphs('One.\r\n\r\nTwo.')).toBe('One.\r\n\u00a0\nTwo.');
  });

  it('counts more breaks, and spaces between them, as one', () => {
    expect(paragraphs('One.\n\n\n\nTwo.\n \t\nThree.')).toBe('One.\n\u00a0\nTwo.\n\u00a0\nThree.');
  });

  it('leaves a single break, and draws no line over or under the text', () => {
    expect(paragraphs('One.\nTwo.')).toBe('One.\nTwo.');
    expect(paragraphs('\n\nOne.\n\n')).toBe('One.');
  });
});
