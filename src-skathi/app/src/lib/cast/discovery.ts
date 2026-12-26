/** Finding televisions: both discoveries, the AirPlay route check, and the addresses remembered for the next search. */

import { airplayDetect, airplayRoutes as airplayRoutesHost, castDevices, castDiscoverStart, castDiscoverStop, dlnaDevices, dlnaDiscoverStart, dlnaDiscoverStop } from '$host/cast';

import { IS_MAC } from '../platform';
import { refreshCastPlan } from './ladder';
import { cast, type CastDevice, type DlnaDevice } from './state.svelte';

const DEVICE_POLL_MS = 800;
/// How long the picker admits it is still looking for a second transport.
const DLNA_SWEEP_MS = 4500;
/// Rebuild discovery from scratch after this many empty polls: on macOS a Local Network permission
/// granted after the sockets were opened does not reach them, so "allow" would find nothing. **Only
/// Cast is rebuilt**: DLNA opens fresh sockets for every round, and tearing one down would abort a
/// round that outlasts this window.
const REBUILD_AFTER_EMPTY_POLLS = 9;

let deviceTimer: ReturnType<typeof setInterval> | null = null;

/// The search under way, by number: a poll or a deadline of a search already ended writes nothing
/// and restarts nothing.
let search = 0;

export function startCastDiscovery() {
  if (devicetimerRunning()) return;
  const mine = ++search;
  cast.discovering = true;
  emptyPolls = 0;
  cast.rebuilds = 0;
  const hints = loadHosts();
  void castDiscoverStart({ hints }).catch((e) => {
    console.warn('cast_discover_start failed:', e);
    cast.discovering = false;
  });
  void dlnaDiscoverStart({ hints }).catch((e) =>
    console.warn('dlna_discover_start failed:', e),
  );
  cast.dlnaSweeping = true;
  if (IS_MAC) void airplayDetect({ on: true }).catch(() => {});
  // Cleared by the first sweep that finds anything, or by this deadline.
  setTimeout(() => {
    if (search === mine) cast.dlnaSweeping = false;
  }, DLNA_SWEEP_MS);
  void refreshCastPlan();
  const pull = async () => {
    const [castList, dlnaList, airplayRoutes] = await Promise.all([
      castDevices().catch(() => []),
      dlnaDevices().catch(() => []),
      IS_MAC ? airplayRoutesHost().catch(() => false) : false,
    ]);
    if (search !== mine) return;
    cast.devices = castList;
    cast.dlnaDevices = dlnaList;
    cast.airplayRoutes = airplayRoutes;
    rememberHosts([...castList.map((d) => d.ip), ...dlnaList.map((d) => d.ip)]);
    if (dlnaList.length > 0) cast.dlnaSweeping = false;
    if (castList.length || dlnaList.length) {
      emptyPolls = 0;
    } else if (++emptyPolls >= REBUILD_AFTER_EMPTY_POLLS) {
      void rebuildDiscovery(mine);
    }
    // A torrent still downloading is the one plan that changes under the panel.
    if (cast.plan?.streaming) void refreshCastPlan();
  };
  void pull();
  deviceTimer = setInterval(() => void pull(), DEVICE_POLL_MS);
}

/// Tear Cast discovery down and start it again, DLNA left running (`REBUILD_AFTER_EMPTY_POLLS`).
async function rebuildDiscovery(mine: number) {
  emptyPolls = 0;
  cast.rebuilds++;
  await castDiscoverStop().catch(() => {});
  // The menu closed meanwhile: nothing is started behind its stop.
  if (search !== mine) return;
  await castDiscoverStart({ hints: loadHosts() }).catch(() => {});
}

let emptyPolls = 0;

/**
 * Addresses a television answered at, newest first, asked directly on the next search. Many routers
 * drop multicast between bands, so the host also sweeps the LAN with unicast (lan_sweep.rs); these
 * add a television on a subnet the sweep does not reach. Not an identity: a stale one costs one
 * unanswered datagram.
 */
const HOSTS_KEY = 'frameplayer.tv-hosts';
const HOSTS_LIMIT = 8;

function loadHosts(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(HOSTS_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((h): h is string => typeof h === 'string') : [];
  } catch {
    return [];
  }
}

function rememberHosts(seen: string[]) {
  if (seen.length === 0) return;
  const known = loadHosts();
  const next = [...new Set([...seen, ...known])].slice(0, HOSTS_LIMIT);
  // The poll runs every 800 ms; only a change is worth a write.
  if (next.join() === known.join()) return;
  try {
    localStorage.setItem(HOSTS_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked storage costs only the shortcut.
  }
}

function devicetimerRunning(): boolean {
  return deviceTimer !== null;
}

export function stopCastDiscovery() {
  search++;
  if (deviceTimer !== null) {
    clearInterval(deviceTimer);
    deviceTimer = null;
  }
  cast.discovering = false;
  cast.dlnaSweeping = false;
  void castDiscoverStop().catch(() => {});
  void dlnaDiscoverStop().catch(() => {});
  if (IS_MAC) void airplayDetect({ on: false }).catch(() => {});
}
