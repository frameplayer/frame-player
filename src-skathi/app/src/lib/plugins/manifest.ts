/**
 * A manifest read strictly, before anything is granted on its word.
 *
 * The host read the package first and refuses a bad one. It is read again here because this is the
 * side that turns it into an isolate's grants: a line that is not what it says it is must end the
 * reading, not reach `isolator.create` as a pattern that means something wider. What comes out is a
 * copy with the known fields and nothing else.
 *
 * Pure.
 */
import { accentOf, iconOf } from './look';
import { PERMISSIONS, type Manifest, type Permission, type PermissionEntry } from './types';
import { validGlyph } from './ui/schema';

export const PLUGIN_API = 1;
const MAX_HOSTS = 64;
const MAX_MEDIA_HOSTS = 16;
const MAX_SECTIONS = 4;

const ID = /^[a-z0-9][a-z0-9.-]{1,62}[a-z0-9]$/;
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST = new RegExp(`^(\\*\\.)?((?:${LABEL}\\.)+${LABEL})(?::0*([0-9]{1,5}))?$`);
/** What a developer's folder may name besides: one label, an address, `http://` in front. */
const DEV_HOST = new RegExp(`^(http://)?(\\*\\.)?((?:${LABEL}\\.)*${LABEL})(?::0*([0-9]{1,5}))?$`);
/** Names of a network's own, not the world's: the host refuses the same ones (`manifest.rs`). */
const PRIVATE = new Set(['local', 'lan', 'internal', 'home', 'localhost', 'arpa', 'test', 'invalid', 'example']);

/** The manifest cannot be used, and why, in words for the plugin's author. */
export class ManifestError extends Error {}

const fail = (why: string): never => {
  throw new ManifestError(why);
};

const line = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';

const badPort = (port: string | undefined): boolean => port !== undefined && (Number(port) < 1 || Number(port) > 65535);

/**
 * One entry of `hosts` or `mediaHosts`, in the one spelling it is kept in; throws for anything that is not a public name.
 * `dev`: the plugin runs from its author's folder, whose own server is `http://localhost:8080`.
 */
export function readHost(raw: unknown, dev = false): string {
  if (typeof raw !== 'string') return fail('a host is a string');
  // As the host reads it (`parse_host_rule`), whose answer carries the entry as the author wrote it.
  const entry = raw.trim().toLowerCase();
  if (dev) {
    const [, http = '', wildcard = '', name = '', port] = DEV_HOST.exec(entry) ?? [];
    if (!name || name.length > 253 || badPort(port)) return fail(`"${line(entry, 80)}" is not a host name`);
    return `${http}${wildcard}${name}${port === undefined || port === (http ? '80' : '443') ? '' : `:${port}`}`;
  }
  const m = HOST.exec(entry);
  if (!m || m[2].length > 253) return fail(`"${line(entry, 80)}" is not a host name this player grants`);
  const [, wildcard = '', name, port] = m;
  // The last label of a name is never a number; an address written in digits ends in one.
  if (/^[0-9]+$/.test(name.split('.').at(-1) as string)) return fail(`"${entry}" is an address, not a name: ask for it with userHosts`);
  if (PRIVATE.has(name.split('.').at(-1) as string)) return fail(`"${entry}" is a name of a private network: ask for it with userHosts`);
  if (badPort(port)) return fail(`"${entry}" has no such port`);
  return `${wildcard}${name}${port === undefined || port === '443' ? '' : `:${port}`}`;
}

function readPermissions(raw: unknown): PermissionEntry[] {
  if (!Array.isArray(raw)) return fail('permissions is a list');
  // Refused whole rather than read in part: a required permission past the cut would go unchecked.
  if (raw.length > 64) return fail('it lists more than 64 permissions');
  const out: PermissionEntry[] = [];
  for (const entry of raw) {
    const e = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : fail('a permission is { name, reason }');
    const name = e.name as Permission;
    if (!PERMISSIONS.includes(name)) {
      // One this player does not know: the plugin said whether it can do without.
      if (e.optional === true) continue;
      return fail(`it needs "${line(e.name, 40)}", which this version of the player does not have`);
    }
    if (out.some((p) => p.name === name)) continue;
    const reason = line(e.reason, 100);
    out.push({ name, ...(reason ? { reason } : {}), ...(e.optional === true ? { optional: true } : {}) });
  }
  return out;
}

/** `dev`: the manifest of a folder its author runs it from (`readHost`). */
export function readManifest(raw: unknown, dev = false): Manifest {
  const m = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : fail('there is no manifest');
  const id = typeof m.id === 'string' && ID.test(m.id) ? m.id : fail('its id is not one');
  if (m.api !== PLUGIN_API) fail('it is made for another version of the player');
  const hosts = Array.isArray(m.hosts) ? [...new Set(m.hosts.map((h) => readHost(h, dev)))] : m.hosts === undefined ? [] : fail('hosts is a list');
  if (hosts.length > MAX_HOSTS) fail(`it names more than ${MAX_HOSTS} hosts`);
  const media = Array.isArray(m.mediaHosts) ? [...new Set(m.mediaHosts.map((h) => readHost(h, dev)))] : m.mediaHosts === undefined ? [] : fail('mediaHosts is a list');
  if (media.length > MAX_MEDIA_HOSTS) fail(`it names more than ${MAX_MEDIA_HOSTS} media hosts`);
  const sections = (Array.isArray(m.sections) ? m.sections : []).map((s: unknown) => {
    const e = s && typeof s === 'object' ? (s as Record<string, unknown>) : fail('a section is { id, title }');
    const sid = typeof e.id === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/i.test(e.id) ? e.id : fail('a section has an id');
    return { id: sid, title: line(e.title, 60) || sid, ...(e.search === true ? { search: true } : {}) };
  });
  if (sections.length > MAX_SECTIONS || new Set(sections.map((s) => s.id)).size !== sections.length) fail(`it has up to ${MAX_SECTIONS} sections, each with its own id`);
  const permissions = readPermissions(m.permissions ?? []);
  // The player loads for a film or for an interface: a plugin with neither has nothing to load from them.
  if (media.length && !permissions.some((p) => p.name === 'player.open') && !sections.length && m.settings !== true) fail('mediaHosts go with the permission "player.open", a section or settings');
  // The host's rule (`valid_glyph`), which an `fp-button`'s `glyph` is held to as well.
  const glyph = validGlyph(m.glyph) ? m.glyph : '';
  const icon = iconOf(m.icon);
  const accent = accentOf(m.accent);
  const author = line(m.author, 80);
  const description = line(m.description, 300);
  return {
    id,
    name: line(m.name, 60) || id,
    version: line(m.version, 40) || '0',
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
    api: PLUGIN_API,
    hosts,
    ...(media.length ? { mediaHosts: media } : {}),
    ...(m.userHosts === true ? { userHosts: true } : {}),
    permissions,
    ...(sections.length ? { sections } : {}),
    ...(m.settings === true ? { settings: true } : {}),
    ...(glyph ? { glyph } : {}),
    ...(icon ? { icon } : {}),
    ...(accent ? { accent } : {}),
  };
}

export function has(manifest: Manifest, name: Permission): boolean {
  return manifest.permissions.some((p) => p.name === name);
}
