/**
 * The skip button's lines in the log (`[skip] …`): what was found for a file, when an
 * offer went up, and why it was or was not taken by itself. Written on a change, never
 * per position report. No file names: a line can be pasted anywhere.
 */
export function skipLog(line: string): void {
  console.log(`[skip] ${line}`);
}
