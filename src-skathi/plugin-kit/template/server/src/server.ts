// The viewer's server: its address, which they give and allow, and the key it lets them in with.
import { app, requestOrigin, secrets, storage, type Film } from '@frameplayer/plugin';

export interface Server {
  address: string;
  /** Which server it is, in the player's history: never its address, which would then stand there. */
  id: string;
  key: string;
}

/** A film as the server lists it. */
export interface Listed {
  id: string;
  title: string;
  poster?: string;
  url: string;
}

/** The server given before; null when there is none, or the viewer has taken its address back in the settings. */
export async function load(): Promise<Server | null> {
  const address = await storage.get('address');
  // `app.origins` always have their port, which `origin` leaves out where it is the usual one.
  if (!app.origins.some((o) => new URL(o).origin === address)) return null;
  return { address, id: await idOf(address), key: (await secrets.get('key')) ?? '' };
}

/** The same for an address each time. A server that has an id of its own is better known by that. */
async function idOf(address: string): Promise<string> {
  const ids: Record<string, string> = (await storage.get('servers')) ?? {};
  if (!ids[address]) {
    ids[address] = `server-${Object.keys(ids).length + 1}`;
    await storage.set('servers', ids);
  }
  return ids[address];
}

/**
 * Asks the viewer to let the plugin reach the address. When they agree the plugin starts again, and `load` finds
 * what was kept here before the question. Throws when it is not an address.
 */
export async function connect(address: string, key: string): Promise<void> {
  const { origin } = new URL(address);
  let allowed = false;
  try {
    await storage.set('address', origin);
    await secrets.set('key', key);
    allowed = await requestOrigin(origin);
  } finally {
    if (!allowed) await forget();
  }
}

export async function forget(): Promise<void> {
  await storage.remove('address');
  await secrets.remove('key');
}

/** What the server wants with every request. Replace it with your server's own way. */
const headers = (server: Server) => ({ authorization: `Bearer ${server.key}` });

/** The films. Replace the path, and what is read from the answer, with your server's. */
export async function films(server: Server): Promise<Listed[]> {
  const answer = await fetch(`${server.address}/films.json`, { headers: headers(server) });
  if (!answer.ok) {
    // An answer left unread counts against the plugin's memory.
    await answer.body?.cancel();
    throw new Error(`the server answered ${answer.status}`);
  }
  return answer.json();
}

/** A film as the player plays it. The key goes to the viewer's server alone, whatever address a film names. */
export function film(server: Server, { id, title, url }: Listed): Film {
  const at = new URL(url, server.address);
  return { key: id, source: server.id, title, url: at.href, headers: at.origin === server.address ? headers(server) : undefined };
}
