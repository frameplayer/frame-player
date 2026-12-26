// Which system the player runs on, and the one place that says so; the page reads it through `$lib/platform`.
// Not the user agent, which names an arm64 Mac "Macintosh; Intel" and is not there in a unit test. A leaf:
// `skathi:os` is installed before any script of the page runs, so these are constants.
import { os } from 'skathi:os';

/** Node's names. */
export const platform = os.platform;
export const IS_MAC = platform === 'darwin';
export const IS_WINDOWS = platform === 'win32';
