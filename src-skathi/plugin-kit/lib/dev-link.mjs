// What `fp-plugin dev` tells the player: after each build that ended well, `<id>.json` with the output
// folder and a new build number, in one folder per user that the player reads while its developer mode
// is on (Settings → Plugins; the player's `src/plugins/dev_links.rs`). The player asks once about a folder
// it does not run yet, and loads every later build by itself. Removed when `dev` ends.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The player's folder for these, or null on a system the player does not run on. `FPUI_PLUGIN_DEV_DIR` wins on both sides. */
export function devLinkDir(env = process.env, platform = process.platform, home = homedir()) {
  if (env.FPUI_PLUGIN_DEV_DIR) return env.FPUI_PLUGIN_DEV_DIR;
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'app.frameplayer2', 'plugins-dev');
  if (platform === 'win32' && env.APPDATA) return join(env.APPDATA, 'app.frameplayer2', 'plugins-dev');
  return null;
}

/** This run of `dev`: an entry another run wrote since (a second checkout of the same plugin) is not ours to remove. */
export const OWNER = randomUUID();

/** Writes the entry whole (a file beside it, then renamed): the player never reads half of one. Returns its path. */
export function writeDevLink(dir, id, path, build = String(Date.now()), owner = OWNER) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.json`);
  const part = `${file}.${process.pid}.part`;
  try {
    writeFileSync(part, `${JSON.stringify({ id, path, build, owner })}\n`);
    // On Windows a file the player is reading that moment cannot be replaced: a few tries, 20 ms apart.
    for (let tries = 1; ; tries++) {
      try {
        renameSync(part, file);
        break;
      } catch (error) {
        if (tries >= 5) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  } catch (error) {
    rmSync(part, { force: true });
    throw error;
  }
  return file;
}

/** Removes the entry if this run wrote the one that is there. */
export function removeDevLink(file, owner = OWNER) {
  try {
    if (JSON.parse(readFileSync(file, 'utf8')).owner === owner) rmSync(file, { force: true });
  } catch {
    // gone already, or another's: the player leaves out a folder that is not there
  }
}
