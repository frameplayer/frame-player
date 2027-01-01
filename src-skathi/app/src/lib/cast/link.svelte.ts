/** The live half of `link.ts`: fed by the session's poll, read by the casting screen and its sheet. */

import { castNear, type LinkReading, type NearLink } from '$host/cast';

import { t } from '../i18n.svelte';
import { fmtRate } from '../units';
import { noteLink } from './record';
import { filmRate, LinkWatch, nearLevel, type LinkCause, type LinkSource, type LinkTotals } from './link';
import { cast, session } from './state.svelte';

class CastLink {
  /// The sheet (`CastLinkDialog`).
  open = $state(false);
  /// The film has moved through our server: there is something to show.
  known = $state(false);
  /// Why the television falls behind, while it does.
  cause = $state<LinkCause | null>(null);
  /// Bits a second it got while it stood still.
  rate = $state<number | null>(null);
  totals = $state.raw<LinkTotals | null>(null);
  /// Bits a second the film takes, or null.
  need = $state<number | null>(null);
  near = $state.raw<NearLink | null>(null);
  /// The film is a torrent still downloading.
  swarm = $state(false);
  /// A driver's picture stands: the poll writes nothing (dev/seq.ts).
  held = false;
}

export const castLink = new CastLink();

const watch = new LinkWatch();
/// A question to the router under way, and when the last was asked.
let asking = false;
let askedAt = 0;
let nearAt = 0;
const NEAR_EVERY_MS = 4_000;
/// While a television falls behind the answer is renewed this often, and it blames nothing once it is older.
const NEAR_RENEW_MS = 30_000;
const NEAR_FRESH_MS = 60_000;

/// The queue's next film: nothing said of the last one holds. The sheet stays, and so does what is known
/// of this machine's own link.
export function nextLink(): void {
  watch.reset();
  castLink.known = false;
  castLink.cause = null;
  castLink.rate = null;
  castLink.totals = null;
  castLink.need = null;
  castLink.swarm = false;
}

export function resetLink(): void {
  nextLink();
  castLink.open = false;
  castLink.near = null;
  castLink.held = false;
  askedAt = 0;
  nearAt = 0;
}

/// The viewer moved the film: the television fills its buffer anew, however short the step.
export function linkSought(): void {
  watch.sought = true;
}

/// One poll of a session: what our server saw, and where the television itself said it is, `ago` ms
/// before (null: not yet). Not `cast.time`, which runs on by itself while a television stands.
export function feedLink(reading: LinkReading | null | undefined, time: number, ago: number | null, now = Date.now()): void {
  if (castLink.held || !reading) return;
  castLink.swarm = session.castDiskPath !== null || session.castFolderUnknown;
  const source: LinkSource = session.conversion ? 'convert' : castLink.swarm ? 'swarm' : 'disk';
  // A conversion has no length until it ends; its sound is a small part of it.
  const need = session.conversion ? session.conversion.bitrate * 1000 : filmRate(reading.size, cast.duration);
  watch.note({ wall: now, state: cast.state, time, heard: ago === null ? null : now - ago, duration: cast.duration, reading }, need, source);
  castLink.need = need;
  castLink.known = reading.sent > 0;
  castLink.totals = watch.totals();
  const behind = watch.behind(now);
  // The router is asked while somebody looks, and once a stall wants explaining.
  if ((castLink.open || (behind && (!castLink.near || now - nearAt > NEAR_RENEW_MS))) && !asking && now - askedAt > NEAR_EVERY_MS) void askNear(now);
  let cause = behind ? watch.cause : null;
  const near = now - nearAt < NEAR_FRESH_MS ? castLink.near : null;
  if (cause === 'network' && nearLevel(near, need) === 'bad') cause = 'computer';
  castLink.cause = cause;
  castLink.rate = cause ? (watch.evidence?.rate ?? null) : null;
  if (cause) noteLink(linkText(cause, watch.evidence, need, near));
}

async function askNear(now: number): Promise<void> {
  asking = true;
  askedAt = now;
  const mine = session.attempt;
  const near = await castNear().catch(() => null);
  asking = false;
  if (mine === session.attempt && cast.active && !castLink.held) {
    castLink.near = near;
    nearAt = now;
  }
}

/// Above this a cable may not help: many televisions have a 100 Mbit/s port.
const CABLE_CARRIES = 80e6;

/// What the casting screen and the sheet say while the television falls behind, or null.
export function castLinkLine(): string | null {
  const { cause, rate, need, near } = castLink;
  if (!cause) return null;
  if (cause !== 'network' && cause !== 'computer') return t(`cast.link_why_${cause}`);
  const short = rate !== null && need !== null && rate < need;
  const what = short ? t('cast.link_slow', { need: fmtRate(need), have: fmtRate(rate) }) : t('cast.link_slow_plain');
  const why =
    cause === 'network'
      ? t(need !== null && need > CABLE_CARRIES ? 'cast.link_why_network_heavy' : 'cast.link_why_network')
      : near?.wifi === false
        ? t('cast.link_why_cable')
        : t('cast.link_why_computer');
  return t('cast.link_line', { what, why });
}

/// For the issue report, in English like the rest of it.
function linkText(cause: LinkCause, t: LinkTotals | null, need: number | null, near: NearLink | null): string {
  const mbit = (bits: number) => `${(bits / 1e6).toFixed(1)} Mbit/s`;
  const facts = [`fell behind (${cause})`];
  if (t) facts.push(`sent ${mbit(t.rate)}`, `network ${Math.round(t.net * 100)} %, our side ${Math.round(t.source * 100)} %, buffer full ${Math.round(t.easy * 100)} %`);
  if (need) facts.push(`film ${mbit(need)}`);
  if (t?.rtt) facts.push(`delay ${Math.round(t.rtt)} ms`);
  if (t) facts.push(`resent ${(t.resent * 100).toFixed(1)} %`);
  if (near?.wifi != null) facts.push(`${near.wifi ? 'Wi-Fi' : 'cable'} ${near.mbps ?? '?'} Mbit/s${near.rssi ? `, ${near.rssi} dBm` : ''}`);
  return facts.join(', ');
}
