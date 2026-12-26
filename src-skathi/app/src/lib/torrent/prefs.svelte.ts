/**
 * The preferences a torrent session is built with (seeding, the forwarded port, encryption, the
 * proxy, the route) and the network questions that decide them: where the system route goes, the
 * VPN question, and whether the router really forwarded the port.
 */

import { netInterfaces, torrentPortStatus, torrentSetEncryption, torrentSetPortForward, torrentSetProxy, torrentSetRoute, torrentSetSeeding } from '$host/torrents';

import { latest } from '../latest';
import { type PortStatus, torrent } from './state.svelte';

const PREFS_KEY = 'frameplayer.torrent';

/**
 * Whether to upload to other peers while streaming.
 *
 * **Off by default, and that default is a safety decision rather than a
 * technical one.** In Germany and several other jurisdictions the exposure from
 * *uploading* copyrighted material is categorically worse than from downloading
 * it — enforcement there works by connecting to peers who are advertising
 * pieces and recording that they served data. A video player must not opt its
 * users into that silently, and "the client defaults to it" is not a reason: the
 * viewer asked to watch something, not to redistribute it.
 *
 * What it buys when off is real but bounded, and worth stating honestly rather
 * than overselling: librqbit stops advertising which pieces it holds (no
 * bitfield, no `have` messages), refuses piece requests outright, and drops
 * peers once the file is complete. What it does **not** do is make the client
 * invisible — finding peers at all means announcing to trackers and the DHT, so
 * membership of the swarm is still observable. It removes the serving, not the
 * presence.
 */
/// How peer connections are encrypted. Our own words rather than librqbit's `MseMode`, because this
/// is what gets persisted.
export type Encryption = 'off' | 'on' | 'only';

/**
 * Which interface the swarm traffic leaves by; the spelling `net_route::Route` deserializes,
 * persisted as it is. `auto` is the system route, through the VPN when one is up. `direct` is the
 * way out the machine would use with no tunnel, found anew for every session. `iface` is one named
 * interface, a tunnel included.
 */
export type Route = { kind: 'auto' } | { kind: 'direct' } | { kind: 'iface'; name: string };

export interface NetIface {
  /// What the bind is made with: `en0` on macOS, the adapter alias on Windows.
  name: string;
  /// What a person calls it — "Wi-Fi".
  label: string;
  addr: string | null;
  vpn: boolean;
}

export interface NetView {
  interfaces: NetIface[];
  /// What `direct` resolves to right now, if anything.
  direct: string | null;
  /// Where the system route to the internet goes right now.
  via: string | null;
  /// …and that is a tunnel, i.e. `auto` means "through the VPN".
  via_vpn: boolean;
}

function routeOk(r: unknown): r is Route {
  if (!r || typeof r !== 'object') return false;
  const k = (r as { kind?: unknown }).kind;
  if (k === 'auto' || k === 'direct') return true;
  return k === 'iface' && typeof (r as { name?: unknown }).name === 'string';
}

export function sameRoute(a: Route, b: Route): boolean {
  return a.kind === b.kind && (a.kind !== 'iface' || a.name === (b as { name: string }).name);
}

const ENCRYPTION_CHOICES: readonly Encryption[] = ['off', 'on', 'only'];

class TorrentPrefs {
  seeding = $state(false);

  /**
   * Ask the router to open the BitTorrent port (UPnP). **Off by default because it changes the
   * machine rather than the app.** The one large lever on peer count, even with seeding off: of ~30
   * addresses of one tracker's swarm, 20–22 never answered a connection and can only dial us.
   */
  portForward = $state(false);

  /**
   * Whether to obfuscate the peer stream (MSE/PE). **On by default**: some ISPs cut a connection
   * right after the plaintext BitTorrent handshake. `on` redials in plaintext when a peer will not
   * encrypt; `only` drops such peers. It does not hide *who* is being talked to, nor cover the DHT
   * and the trackers.
   */
  encryption = $state<Encryption>('on');

  /**
   * A SOCKS5 proxy for the torrent traffic, or empty for none. Unlike `route`, it keeps this
   * machine's address from the peers. It carries the peer connections and the HTTP announces and
   * **nothing else**: the DHT and the UDP trackers go out the ordinary way.
   */
  proxy = $state('');

  /**
   * Which interface the swarm traffic leaves by. For a VPN that forbids torrents; past it, the
   * swarm sees this machine's own address, which has to be said wherever this is offered.
   */
  route = $state<Route>({ kind: 'auto' });

  /**
   * Whether to ask, at the first torrent of a run, when the system route goes through a VPN. Off
   * once somebody says "through the VPN, and stop asking".
   */
  vpnAsk = $state(true);
}

export const torrentPrefs = new TorrentPrefs();

export function loadTorrentPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as {
      seeding?: boolean;
      portForward?: boolean;
      proxy?: string;
      encryption?: Encryption;
      route?: unknown;
      vpnAsk?: boolean;
    };
    if (typeof saved.seeding === 'boolean') torrentPrefs.seeding = saved.seeding;
    if (typeof saved.portForward === 'boolean') torrentPrefs.portForward = saved.portForward;
    if (typeof saved.proxy === 'string') torrentPrefs.proxy = saved.proxy;
    // Anything unrecognized is the system route, never a guess at an interface.
    if (routeOk(saved.route)) torrentPrefs.route = saved.route;
    if (typeof saved.vpnAsk === 'boolean') torrentPrefs.vpnAsk = saved.vpnAsk;
    // An unknown value must not turn encryption off: the field keeps its default.
    if (saved.encryption && ENCRYPTION_CHOICES.includes(saved.encryption)) {
      torrentPrefs.encryption = saved.encryption;
    }
  } catch {
    // A corrupted preference must not cost the safe default.
  }
}

function persistPrefs() {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        seeding: torrentPrefs.seeding,
        portForward: torrentPrefs.portForward,
        proxy: torrentPrefs.proxy,
        encryption: torrentPrefs.encryption,
        route: torrentPrefs.route,
        vpnAsk: torrentPrefs.vpnAsk,
      }),
    );
  } catch {
    // not critical
  }
}

/**
 * Returns true when a running session had to be torn down to apply this, which also ended whatever
 * was streaming. Only on a real change. The other setters below share the contract: each value is
 * baked into the session when it is built.
 */
export async function setSeeding(on: boolean): Promise<boolean> {
  torrentPrefs.seeding = on;
  persistPrefs();
  return await torrentSetSeeding<boolean>({ seeding: on }).catch(() => false);
}

export async function setPortForward(on: boolean): Promise<boolean> {
  torrentPrefs.portForward = on;
  persistPrefs();
  return await torrentSetPortForward<boolean>({ on }).catch(() => false);
}

export async function setProxy(url: string): Promise<boolean> {
  torrentPrefs.proxy = url.trim();
  persistPrefs();
  return await torrentSetProxy<boolean>({ url: torrentPrefs.proxy }).catch(() => false);
}

export async function setEncryption(mode: Encryption): Promise<boolean> {
  torrentPrefs.encryption = mode;
  persistPrefs();
  return await torrentSetEncryption<boolean>({ mode }).catch(() => false);
}

/**
 * Choose the interface the swarm leaves by. Also ends a one-run choice made in the VPN question: a
 * setting chosen by hand is the more deliberate.
 */
export async function setRoute(route: Route): Promise<boolean> {
  torrentPrefs.route = route;
  net.runRoute = null;
  persistPrefs();
  return await torrentSetRoute<boolean>({ route }).catch(() => false);
}

export function setVpnAsk(on: boolean) {
  torrentPrefs.vpnAsk = on;
  persistPrefs();
}

/// What the session is built with: a one-run choice from the VPN question, else the setting.
export function effectiveRoute(): Route {
  return net.runRoute ?? torrentPrefs.route;
}

class NetState {
  /// The interfaces and where the system route goes, as last read.
  view = $state<NetView | null>(null);
  /// "Past the VPN, this time": the question's answer without "remember". Not persisted.
  runRoute = $state<Route | null>(null);
  /// The question is up: the tunnel the traffic would take and the way out past it
  /// (`answerVpnAsk`).
  ask = $state<{ via: string; direct: string } | null>(null);
}

export const net = new NetState();

/// A settings sheet can be closed and reopened inside one read.
const netReads = latest();

export async function refreshNet(): Promise<NetView | null> {
  const run = netReads.begin();
  const view = await netInterfaces<NetView>().catch(() => null);
  if (!run.stale) net.view = view;
  return view;
}

/// Asked at most once a run: "through the VPN" without "remember" means "not now".
let askedThisRun = false;
let answer: ((route: Route | null) => void) | null = null;

/**
 * Before a torrent's first session of the run: if the system route is a tunnel and there is a way
 * out past it, ask which one to use. The host asks the system for the route to a public address (a
 * UDP `connect`, which sends nothing) and does not guess from names, so a VPN that is not routing
 * asks nothing.
 */
export async function askAboutVpn() {
  if (askedThisRun || !torrentPrefs.vpnAsk) return;
  if (torrentPrefs.route.kind !== 'auto' || net.runRoute) return;
  askedThisRun = true;
  const view = await refreshNet();
  if (!view?.via_vpn || !view.via || !view.direct) return;
  const label = (name: string) => view.interfaces.find((i) => i.name === name)?.label ?? name;
  const chosen = await new Promise<Route | null>((resolve) => {
    answer = resolve;
    net.ask = { via: label(view.via!), direct: label(view.direct!) };
  });
  if (chosen) net.runRoute = chosen;
}

/**
 * The answer to the VPN question. `bypass` with `remember` becomes the setting, without it holds
 * for this run. `vpn` with `remember` stops the question. Closing the dialog is "through the VPN,
 * this time": the torrent is opened either way.
 */
export async function answerVpnAsk(choice: 'bypass' | 'vpn', remember: boolean) {
  const done = answer;
  answer = null;
  net.ask = null;
  if (choice === 'bypass') {
    if (remember) {
      await setRoute({ kind: 'direct' });
      done?.(null);
    } else {
      done?.({ kind: 'direct' });
    }
  } else {
    if (remember) setVpnAsk(false);
    done?.(null);
  }
}

/// Guards a probe that outlives the panel that asked for it: it takes seconds.
const portProbes = latest();

/**
 * Ask the router whether the port is actually forwarded: librqbit's forwarder reports to nobody,
 * and a router with UPnP disabled swallows the request in silence.
 */
export async function refreshPortStatus() {
  const run = portProbes.begin();
  torrent.portChecking = torrentPrefs.portForward;
  try {
    const status = await torrentPortStatus<PortStatus>({
      on: torrentPrefs.portForward,
    });
    if (run.stale) return;
    torrent.portStatus = status;
  } catch {
    if (!run.stale) torrent.portStatus = null;
  } finally {
    if (!run.stale) torrent.portChecking = false;
  }
}
