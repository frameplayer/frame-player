import { isolator, IsolateLevel, type Isolate } from 'skathi:isolator';
import { originOf, playerLoads } from '$lib/plugins/origin';
import { mountSurface, type MountedSurface } from '$lib/plugins/ui/mount';

interface Manifest {
  id: string;
  name: string;
  hosts?: string[];
  mediaHosts?: string[];
  permissions: { name: string }[];
}

type Target = { kind: string; id?: string; route?: string; query?: string };

const LEVELS = { vm: IsolateLevel.Moderate, process: IsolateLevel.Max };
const patterns = (host: string) => `${host.startsWith('http') ? '' : 'https://'}${host}/*`;

class Harness {
  /** What the plugin asked of the player. */
  said = $state<string[]>([]);
  title = $state('');
  /** Of the isolate, in order: what arrived and when, for the measurements. */
  batches: { at: number; bytes: number; ms: number }[] = [];
  errors: { message: string; stack: string; fatal: boolean }[] = [];
  exits: unknown[] = [];
  posted: { at: number; e: string }[] = [];
  // Without a prototype: a plugin may keep a key named `__proto__` or ask for `toString`.
  store: Record<'local' | 'synced', Record<string, string>> = { local: Object.create(null), synced: Object.create(null) };
  kept: Record<string, string> = Object.create(null);
  granted: string[] = [];
  target: HTMLElement | null = null;

  #isolate: Isolate | null = null;
  #plugin: any = null;
  #surfaces = new Map<number, MountedSurface>();
  #last = 0;
  /** Of the manifest. */
  #hosts: string[] = [];
  /** Its `mediaHosts`: for its pictures here, and in no `fetch` grant. */
  #media: string[] = [];
  #start: { from: string; level: keyof typeof LEVELS; target: Target; locale: string } | null = null;
  /** Of `stop`: a start it overtook goes no further, and what it made is ended. */
  #generation = 0;

  /** Takes a built plugin from `from`, starts it and draws `target`. */
  async run(from: string, level: keyof typeof LEVELS, target: Target, locale = 'en', granted?: string) {
    // Read before the wait: a `stop` called while this one runs moves it on, and this start is then over.
    const stopping = this.stop();
    const mine = this.#generation;
    const stale = () => mine !== this.#generation;
    await stopping;
    if (stale()) return {};
    this.#start = { from, level, target, locale };
    const times: Record<string, number> = {};
    let at = performance.now();
    const lap = (name: string) => {
      times[name] = Math.round((performance.now() - at) * 10) / 10;
      at = performance.now();
    };
    const manifest = (await (await fetch(`${from}/plugin.json`)).json()) as Manifest;
    if (stale()) return times;
    // The player's native module is not in this host: its stand-in is a namespace of the page's.
    const source = (await (await fetch(`${from}/main.js`)).text()).replaceAll('"native:pluginapi"', '"host:native"');
    const texts = async (lang: string) => (await fetch(`${from}/locales/${lang}.json`)).json().catch(() => ({}));
    const strings = Object.assign({}, await texts('en'), await texts(locale)) as Record<string, string>;
    lap('fetched');
    if (stale()) return times;
    this.#hosts = manifest.hosts ?? [];
    this.#media = manifest.mediaHosts ?? [];
    const hosts = [...this.#hosts, ...this.granted];
    const isolate = await isolator.create({
      level: LEVELS[level],
      name: manifest.id,
      // No `partition`, so that the jar is in memory: a lasting cookie is sealed with the system's keychain, which
      // asks whoever sits here about a program that is built anew each time.
      ...(hosts.length ? { net: { fetch: hosts.map(patterns), cookies: 'own' as const } } : {}),
      limits: { memory: (level === 'vm' ? 64 : 192) * 1024 * 1024, taskTime: 2000 },
      expose: { player: this.#player(), native: this.#native() },
    });
    if (stale()) {
      await isolate.terminate();
      return times;
    }
    this.#isolate = isolate;
    isolate.onmessage = (event: MessageEvent) => this.#hear(event.data);
    void isolate.exited.then((exit: unknown) => this.exits.push(exit));
    lap('created');
    await isolate.define('plugin', source);
    this.#plugin = await isolate.import('plugin');
    lap('imported');
    if (stale()) return times;
    await this.#plugin.call('fpStart', { locale, strings, appVersion: '2.0.0', api: 1, synced: false, capabilities: manifest.permissions.map((p) => p.name), origins: [...this.granted], ...(granted ? { granted } : {}) });
    lap('started');
    if (stale()) return times;
    await this.mount(target);
    lap('mounted');
    return times;
  }

  #player() {
    const say = (text: string) => void (this.said = [...this.said.slice(-20), text]);
    let sessions = 0;
    return {
      open: (film: { key: string; url: string }) => {
        say(`open ${JSON.stringify(film)}`);
        return { session: ++sessions };
      },
      toast: (text: string) => say(`toast ${text}`),
      catalogOpen: (query: unknown) => say(`catalog ${JSON.stringify(query)}`),
      openExternal: (url: string) => say(`browser ${url}`),
      log: (level: string, text: string) => say(`${level}: ${text}`),
      // The viewer says yes. A right is fixed when an isolate is made, so there is a new one.
      requestOrigin: (url: string) => {
        // As the player keeps it, with its port: what is compared with it is written so.
        const origin = originOf(url);
        if (!origin) throw new Error(`not an address: ${url}`);
        if (this.granted.includes(origin)) return true;
        this.granted = [...this.granted, origin];
        const again = this.#start!;
        const mine = this.#generation;
        setTimeout(() => void (mine === this.#generation && this.run(again.from, again.level, again.target, again.locale, origin)), 0);
        return new Promise<boolean>(() => {});
      },
    };
  }

  #native() {
    const of = (synced: boolean) => this.store[synced ? 'synced' : 'local'];
    return {
      storeAll: (synced: boolean) => ({ ...of(synced) }),
      storeSet: (synced: boolean, key: string, value: string) => void (of(synced)[key] = value),
      storeRemove: (synced: boolean, key: string) => void delete of(synced)[key],
      secretGet: (key: string) => this.kept[key] ?? null,
      secretSet: (key: string, value: string) => void (this.kept[key] = value),
      secretRemove: (key: string) => void delete this.kept[key],
    };
  }

  #hear(message: any) {
    if (message.t === 'ops') {
      const at = performance.now();
      this.#surfaces.get(message.s)?.apply(message.b);
      this.batches.push({ at, bytes: message.b?.byteLength ?? -1, ms: performance.now() - at });
    } else if (message.t === 'title') this.title = message.title;
    else if (message.t === 'error') this.errors.push(message);
  }

  async mount(target: Target, into = this.target!) {
    const id = ++this.#last;
    this.#surfaces.set(
      id,
      mountSurface(into, id, {
        plugin: { id: 'harness', name: 'Harness' },
        post: (event) => {
          this.posted.push({ at: performance.now(), e: event.e });
          this.#isolate?.postMessage(event);
        },
        allowedImage: (url) => /^https?:\/\/localhost[:/]/.test(url) || playerLoads({ hosts: this.#hosts, media: this.#media, origins: this.granted }, url) !== null,
        onstop: (fault, detail) => this.errors.push({ message: `${fault}: ${detail}`, stack: '', fatal: true }),
      }),
    );
    await this.#plugin.call('fpMount', id, target);
    return id;
  }

  async unmount(id = this.#last) {
    this.#surfaces.get(id)?.destroy();
    this.#surfaces.delete(id);
    await this.#plugin?.call('fpUnmount', id);
  }

  raw(buffer: ArrayBuffer, id = this.#last) {
    this.#surfaces.get(id)?.apply(buffer);
  }

  async memory() {
    return this.#isolate?.memory();
  }

  dropped(id = this.#last) {
    return [...(this.#surfaces.get(id)?.dropped ?? [])];
  }

  async stop() {
    this.#generation++;
    for (const surface of this.#surfaces.values()) surface.destroy();
    this.#surfaces.clear();
    const isolate = this.#isolate;
    this.#isolate = null;
    await isolate?.terminate();
  }
}

export const harness = new Harness();
