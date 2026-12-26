/**
 * What has to happen while the file being closed is still open in mpv: the start screen's poster is
 * taken from its picture (frame-poster.ts). Awaited by every path that leaves a file from inside
 * the player, before mpv is told. A registry, so that those paths do not import what imports them.
 */

const hooks: (() => Promise<void>)[] = [];

export function onBeforeClose(hook: () => Promise<void>) {
  hooks.push(hook);
}

/// Each hook bounds its own wait; a failing one does not hold the close.
export async function beforeClose(): Promise<void> {
  await Promise.all(hooks.map((hook) => hook().catch(() => {})));
}
