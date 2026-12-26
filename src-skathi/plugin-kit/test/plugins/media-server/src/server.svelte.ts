// The viewer's server: where it is, the token it gave, and its calls.
import { app, requestOrigin, secrets, storage, type Film } from '@frameplayer/plugin';

export interface Item {
  id: string;
  title: string;
  year: number;
  minutes: number;
  genre: string;
  about: string;
  art: string;
  position: number;
  /** When it stopped there. */
  watched: number;
  series?: boolean;
  seasons?: number;
  /** Of an episode: its series. */
  group?: string;
}

export interface Episode {
  id: string;
  number: number;
  title: string;
  about: string;
  minutes: number;
  still: string;
  position: number;
  watched: number;
}

export class SignedOut extends Error {}

class Server {
  /** Moves on as the server or the viewer changes: what was asked for before is nobody's. */
  #session = 0;

  /** Changes with every sign-in, sign-out and change of server: an answer asked for under another is nobody's. */
  get session(): number {
    return this.#session;
  }
  address = $state('');
  /** The server's own name for itself, the same at every address. */
  id = '';
  name = $state('');
  token = $state('');
  ready = $state(false);
  hideWatched = $state(false);
  /** Moves on when the server has a new place of a film: the pages shown read their films again. */
  progress = $state(0);

  async load(): Promise<void> {
    const address = (await storage.get('address')) ?? '';
    // The viewer may have taken the address back in the player's settings: then the page asks for one again.
    // `app.origins` always have their port, which `origin` leaves out where it is the usual one.
    this.address = app.origins.some((o) => new URL(o).origin === address) ? address : '';
    this.id = (await storage.get('id')) ?? '';
    this.name = (await storage.get('name')) ?? '';
    this.hideWatched = (await storage.get('hideWatched')) ?? false;
    this.token = (await secrets.get('token')) ?? '';
    this.ready = true;
  }

  get signedIn(): boolean {
    return this.address !== '' && this.token !== '';
  }

  picture(path: string): string {
    return this.address + path;
  }

  /**
   * Where a film is, and what the server wants with the request for it. `source` is which server: another one has
   * films under the same keys. The address would do for that, and would then stand in the player's history.
   */
  film(key: string, version = 'clean'): Pick<Film, 'source' | 'url' | 'headers' | 'variants' | 'variant' | 'subtitles' | 'subtitle'> {
    return {
      source: this.id,
      url: `${this.address}/stream/${key}?version=${version}`,
      headers: { authorization: `Bearer ${this.token}` },
      // Every translation is a stream of its own here: one in the picture, one a file made for its release.
      variants: [
        { id: 'clean', label: 'Original', off: true },
        { id: 'dub', label: 'Dub', lang: 'fr' },
        { id: 'tv', label: 'TV release, in the picture', lang: 'en', kind: 'subtitle' },
        { id: 'disc', label: 'Disc release, original sound', lang: 'en', kind: 'subtitle' },
      ],
      variant: version,
      ...(version === 'disc' ? { subtitles: [{ url: `${this.address}/subs/${key}.srt`, title: 'Disc release', lang: 'en' }], subtitle: 1 } : {}),
      ...(version === 'tv' ? { subtitle: false } : {}),
    };
  }

  /**
   * The season an episode is in, for the player's queue: keys and names, never addresses, which the player asks
   * `open` for just before each one plays. Nothing for a film.
   */
  async season(key: string): Promise<{ key: string; title: string }[] | undefined> {
    const at = /^(s\d+)-(\d+)-\d+$/.exec(key);
    if (!at) return undefined;
    const { items } = await this.call<{ items: Episode[] }>(`/api/items/${at[1]}/seasons/${at[2]}`);
    return items.map((e) => ({ key: e.id, title: `${e.number}. ${e.title}` }));
  }

  async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const answer = await fetch(this.address + path, { ...init, headers: { authorization: `Bearer ${this.token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    if (!answer.ok) {
      // Every answer is read or let go of: the ones left unread are kept, and count against the plugin's memory.
      await answer.body?.cancel();
      throw answer.status === 401 ? new SignedOut('signed out') : new Error(`${answer.status} ${path}`);
    }
    return answer.json() as Promise<T>;
  }

  /**
   * The address is kept before the player asks: once the viewer agrees, the plugin starts again with the new
   * right, and goes on from what it finds here.
   */
  async connect(address: string): Promise<void> {
    const { origin } = new URL(address);
    const mine = ++this.#session;
    // The token is one server's, and is not shown to another.
    if (origin !== (await storage.get('address'))) {
      this.address = '';
      this.id = '';
      this.token = '';
      await secrets.remove('token');
      // A newer call to this same server keeps the id it found: this one is nobody's now.
      if (mine !== this.#session) return;
      await storage.remove('id');
    }
    // They asked for another server meanwhile: that one's address is not touched.
    if (mine !== this.#session) return;
    await storage.set('address', origin);
    let granted = false;
    try {
      granted = await requestOrigin(origin);
    } finally {
      if (mine === this.#session) {
        if (granted) this.address = origin;
        if (!this.address) await storage.remove('address');
      }
    }
  }

  async forgetAddress(): Promise<void> {
    this.#session++;
    this.address = '';
    await storage.remove('address');
  }

  async signIn(name: string, password: string): Promise<void> {
    const mine = ++this.#session;
    const { token, server, id } = await this.call<{ token: string; server: string; id: string }>('/api/login', { method: 'POST', body: JSON.stringify({ name, password }) });
    // They went to another server while this one answered, and its token is not for that one.
    if (mine !== this.#session) return;
    this.id = id;
    this.name = server;
    this.token = token;
    // All asked for at once, so that a sign-out right after this comes after all of it.
    await Promise.all([secrets.set('token', token), storage.set('name', server), storage.set('id', id)]);
  }

  async signOut(): Promise<void> {
    this.#session++;
    this.token = '';
    await secrets.remove('token');
  }

  async setHideWatched(on: boolean): Promise<void> {
    this.hideWatched = on;
    await storage.set('hideWatched', on);
  }
}

export const server = new Server();
