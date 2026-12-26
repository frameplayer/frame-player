/**
 * A text of the plugin's as it is drawn: one empty line between two paragraphs. Skathi gives a line with
 * nothing on it no height (`white-space: pre-line`), hence the no-break space. The text stays one box, which
 * `line-clamp` cuts.
 */
export const paragraphs = (text: string): string => text.trim().replace(/\n(?:[^\S\n]*\n)+/g, '\n\u00a0\n');
