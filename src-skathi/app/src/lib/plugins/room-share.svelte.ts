/**
 * Which plugins' films a room may be told of: one answer of the viewer's per plugin, kept until the plugin is
 * removed. Until there is a yes the room learns only that something plays (`contentOf`, `sync/content.ts`). A
 * yes lets out the film's title, its length and the plugin, and the film's key when the plugin said it may be
 * shared (`Film.shareable`): never an address.
 */
const KEY = 'frameplayer.pluginRooms';

function read(): Record<string, boolean> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'));
  } catch {
    return {};
  }
}

class RoomShare {
  answers = $state.raw<Record<string, boolean>>(read());
}

const share = new RoomShare();

/** Null while the viewer was not asked. */
export function roomAnswer(plugin: string): boolean | null {
  return Object.hasOwn(share.answers, plugin) ? share.answers[plugin] : null;
}

/** Null forgets the answer. */
export function setRoomAnswer(plugin: string, answer: boolean | null): void {
  if (roomAnswer(plugin) === answer) return;
  const { [plugin]: _, ...rest } = share.answers;
  share.answers = answer === null ? rest : { ...rest, [plugin]: answer };
  try {
    localStorage.setItem(KEY, JSON.stringify(share.answers));
  } catch {
    // Not kept: the answer holds for this run.
  }
}
