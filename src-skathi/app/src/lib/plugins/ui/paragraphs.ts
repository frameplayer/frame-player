/**
 * A text of the plugin's as it is drawn: one empty line between two paragraphs, however many it has there.
 *
 * The engine gives a line with nothing on it no height (`white-space: pre-line`), and the paragraphs stood as
 * two lines of one. A no-break space is something on it, and the text stays one box, which `line-clamp` cuts.
 *
 * Pure.
 */
export const paragraphs = (text: string): string => text.trim().replace(/\n(?:[^\S\n]*\n)+/g, '\n\u00a0\n');
