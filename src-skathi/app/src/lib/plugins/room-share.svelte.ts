/**
 * Which plugins' films a room may be told of, as the viewer answered: one answer per plugin, kept.
 *
 * Until there is a yes the room learns only that something plays (`contentOf`, `sync/content.ts`).
 * What a yes lets out is the film's title, its length and the plugin, and the film's key when the
 * plugin said it may be shared (`Film.shareable`): never an address. A plugin's removal forgets the answer.
 *
 * A leaf: the settings, the room and the history's purge all ask it.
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

/** The viewer's answer for this plugin; null while they were not asked. */
export function roomAnswer(plugin: string): boolean | null {
  return Object.hasOwn(share.answers, plugin) ? share.answers[plugin] : null;
}

/** Keeps an answer; null forgets it. */
export function setRoomAnswer(plugin: string, answer: boolean | null): void {
  if (roomAnswer(plugin) === answer) return;
  const { [plugin]: _, ...rest } = share.answers;
  share.answers = answer === null ? rest : { ...rest, [plugin]: answer };
  try {
    localStorage.setItem(KEY, JSON.stringify(share.answers));
  } catch {
    // Not kept: the answer holds for this run, and the next one asks again.
  }
}
