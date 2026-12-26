/**
 * What a bug report may not carry, taken out of it. The report ends up on a public
 * tracker, so this runs over the **finished text**: no new log line can opt out.
 *
 * - **Shapes**: a path, a URL, an address, an id, a token, `key=value` where the
 *   key names a secret, the protocols' name fields (`friendlyName`, `fn=`).
 * - **Literals**: a name is not a shape (`[cast] unicast: Living Room at …`), so
 *   the caller passes what the player knows.
 *
 * Kept on purpose: an extension, a port, loopback addresses, the hosts the player
 * itself talks to, and the shape of a LAN, as stable aliases (`lan-1`, …). Pure and
 * tested (`redact.test.ts`): a mistake here is permanent once the issue is posted.
 */

export type LiteralKind = 'file' | 'title' | 'device' | 'user' | 'home' | 'host' | 'secret';

export interface Literal {
  kind: LiteralKind;
  value: string;
}

export interface RedactResult {
  text: string;
  /// How many replacements of each kind, printed at the end of the report.
  counts: Record<string, number>;
}

/// Hosts the player itself talks to: they say which service failed, nothing about the viewer.
const KNOWN_HOSTS = [
  'frameplayer.app',
  'github.com',
  'githubusercontent.com',
  'opensubtitles.com',
  'opensubtitles.org',
  'themoviedb.org',
  'tmdb.org',
  'gstatic.com',
  'introdb.app',
];
/// …and of those, the ones whose paths are ours too (a release, an endpoint).
const KNOWN_PATHS = ['frameplayer.app', 'github.com'];

/// Absolute paths that name the system rather than a person.
const SYSTEM_PREFIXES = [
  '/System/',
  '/usr/',
  '/bin/',
  '/sbin/',
  '/dev/',
  '/Library/',
  '/opt/homebrew/',
  '/Applications/',
];
const WINDOWS_SYSTEM = /^[A-Za-z]:[\\/]+(?:Windows|Program Files(?: \(x86\))?)[\\/]/i;

/// Keys whose value is a secret wherever they appear.
const SECRET_KEYS =
  'api[_-]?key|apikey|x-api-key|access[_-]?token|refresh[_-]?token|token|auth|authorization|password|passwd|secret|session[_-]?id|transport[_-]?id|cookie|set-cookie|signature|sig|pk|psk|key|user(?:name)?|login|ssid|bssid|deviceid|device[_-]?id|serial(?:number|[_-]?number)?|mac(?:[_-]?address)?';
/// Keys whose value is a name a person gave something, or the name of what is being watched.
const NAME_KEYS =
  'friendlyName|deviceName|displayName|name|fn|title|media-title|force-media-title|subtitle|seriesTitle|artist|album|album_artist|comment|description|show|synopsis|filename';

class Aliases {
  private maps = new Map<string, Map<string, string>>();

  get(kind: string, value: string): string {
    let map = this.maps.get(kind);
    if (!map) this.maps.set(kind, (map = new Map()));
    const key = value.toLowerCase();
    let alias = map.get(key);
    if (!alias) map.set(key, (alias = `${kind}-${map.size + 1}`));
    return alias;
  }
}

export function redact(text: string, literals: Literal[] = []): RedactResult {
  const counts: Record<string, number> = {};
  const count = (kind: string) => (counts[kind] = (counts[kind] ?? 0) + 1);
  const aliases = new Aliases();
  const ip = (addr: string) => ipAlias(addr, aliases, count);

  let out = text;
  // Order matters: a URL holds an address and a path, and a path holds a name.
  out = out.replace(/\bmagnet:\?[^\s"'<>]+/gi, () => (count('magnet'), '<magnet>'));
  // A URL stops at an escaped bracket too: DIDL-Lite travels inside SOAP as `&lt;res&gt;http://…&lt;/res&gt;`.
  out = out.replace(/\b[a-z][a-z0-9+.-]{1,15}:\/\/(?:(?!&lt;|&gt;|&quot;|&#)[^\s"'<>`])+/gi, (m) => {
    const { body, tail } = splitTrailing(m);
    return url(body, ip, count) + tail;
  });
  // The whole rest of this line is a folder: a last name of several words has no extension to end at,
  // so the path rule would stop after the first of them.
  out = out.replace(
    /(\[find_files\] Loading external files in )\S.*$/gm,
    (_m, head: string) => (count('path'), `${head}<path>`),
  );
  out = replacePaths(out, count, knownPaths(literals));
  out = replaceTrackFolders(out, count);
  out = replaceLiterals(out, literals, count);
  out = out.replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, () => (count('token'), '<token>'));
  out = out.replace(/\bBearer\s+[^\s"',;]+/gi, () => (count('secret'), 'Bearer <secret>'));
  out = out.replace(
    new RegExp(`(["']?\\b(?:${SECRET_KEYS})\\b["']?\\s*[:=]\\s*)(["']?)([^\\s"'&,;<>}\\]]+)`, 'gi'),
    (m, head: string, quote: string, value: string) => {
      // `key: <path>` already said what it was; a number is a count, not a secret.
      if (value.startsWith('<') || /^(?:\d{1,6}|true|false|null|none|-)$/i.test(value)) return m;
      count('secret');
      return `${head}${quote}<secret>`;
    },
  );
  // <serialNumber>X</serialNumber> — the element form of the same keys.
  out = out.replace(
    new RegExp(`(<|&lt;)((?:[\\w-]+:)?(?:${SECRET_KEYS}))(>|&gt;)([^<]*?)(<|&lt;)\\/\\2(>|&gt;)`, 'gi'),
    (m, o1, tag: string, c1, value: string, o2, c2) =>
      // A plist's `<key>` is the label of the next value, not a value.
      value.trim() && tag.toLowerCase() !== 'key'
        ? (count('secret'), `${o1}${tag}${c1}<secret>${o2}/${tag}${c2}`)
        : m,
  );
  out = replaceNames(out, count);
  // mpv names the sound output, and a Bluetooth one is named by its owner.
  out = out.replace(/(audio output device:\s*)([^\n\r]+?)(\s*\(\d+\))?$/gim, (_m, head, _name, id = '') =>
    (count('device'), `${head}<device>${id}`),
  );
  out = out.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, () => (count('email'), '<email>'));
  out = out.replace(
    /(?<![\w:-])[0-9A-Fa-f]{2}([:-])(?:[0-9A-Fa-f]{2}\1){4}[0-9A-Fa-f]{2}(?![\w:-])/g,
    () => (count('mac'), '<mac>'),
  );
  out = out.replace(
    /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/g,
    (m) => (count('uuid'), aliases.get('uuid', m)),
  );
  out = out.replace(/\b[0-9A-Fa-f]{16,}\b/g, (m) =>
    /[0-9]/.test(m) && /[A-Fa-f]/.test(m) ? (count('id'), '<id>') : m,
  );
  out = out.replace(
    /(?<![\w-])(?=[\w-]{24,}(?![\w-]))(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]+/g,
    // A C constant is not a token: `VK_KHR_get_physical_device_properties2` is what mpv says of the GPU.
    (m) => (/^[A-Z][A-Z0-9]*(?:_[A-Za-z0-9]+)+$/.test(m) ? m : (count('token'), '<token>')),
  );
  out = out.replace(/(?<![\w.-])[A-Za-z0-9][\w-]*(?:\.[A-Za-z0-9][\w-]*)*\.local\b/g, () => (count('host'), '<host>.local'));
  // …but a four-part version is not an address (`Conformance version: 1.3.8.0`).
  out = out.replace(/(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w]|\.\d)/g, (m, ...rest) => {
    const at = rest[rest.length - 2] as number;
    const src = rest[rest.length - 1] as string;
    return /version:?\s*$/i.test(src.slice(Math.max(0, at - 12), at)) ? m : ip(m);
  });
  out = out.replace(/(?<![\w:.%-])[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?![\w:])/g, (m) =>
    isIpv6(m) ? ip(m) : m,
  );
  return { text: out, counts };
}

/// Trailing punctuation belongs to the sentence, not to the URL or path.
function splitTrailing(m: string): { body: string; tail: string } {
  const cut = /[.,;:!?)\]}]+$/.exec(m);
  return cut ? { body: m.slice(0, cut.index), tail: cut[0] } : { body: m, tail: '' };
}

function ipAlias(addr: string, aliases: Aliases, count: (k: string) => void): string {
  const kind = ipKind(addr);
  if (kind === 'keep') return addr;
  count(kind);
  return aliases.get(kind, addr.replace(/%.*$/, ''));
}

/// `keep` for addresses that say nothing about anyone: loopback, unspecified, broadcast and multicast
/// (the SSDP and mDNS groups). `lan` for private and link-local space, `ip` for the rest.
function ipKind(addr: string): 'keep' | 'lan' | 'ip' {
  if (addr.includes(':')) {
    const a = addr.toLowerCase().replace(/%.*$/, '');
    if (a === '::' || a === '::1' || a.startsWith('ff')) return 'keep';
    if (/^fe[89ab]/.test(a) || /^f[cd]/.test(a)) return 'lan';
    return 'ip';
  }
  const p = addr.split('.').map(Number);
  if (p.some((n) => n > 255)) return 'keep';
  const [a, b] = p;
  if (a === 127 || a === 0 || (a >= 224 && a <= 239) || addr === '255.255.255.255') return 'keep';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'lan';
  if ((a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return 'lan';
  return 'ip';
}

function isIpv6(s: string): boolean {
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const halves = s.split('::');
  if (halves.length > 2) return false;
  const all = halves.flatMap(groups);
  if (!all.every((g) => /^[0-9A-Fa-f]{1,4}$/.test(g))) return false;
  if (halves.length === 1) return all.length === 8;
  return all.length <= 7 && (s.length > 2 || s === '::');
}

/// A URL keeps its scheme, its port and, for the player's own services, its host; the path keeps an
/// extension and, on a server of ours (loopback or the LAN), its first short segment (`/t/`, `/c/`),
/// which says *which* server.
function url(m: string, ip: (a: string) => string, count: (k: string) => void): string {
  const at = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(m);
  if (!at) return m;
  const [, scheme, authority, path, query] = at;
  count('url');
  const userinfo = authority.includes('@');
  const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
  const hp = /^(\[[^\]]+\]|[^:]*)(:\d+)?$/.exec(hostPort);
  const rawHost = hp ? hp[1] : hostPort;
  const port = hp?.[2] ?? '';
  const bare = rawHost.replace(/^\[|\]$/g, '');
  const lower = bare.toLowerCase();

  let host: string;
  let ours = false;
  let known = false;
  if (lower === '' || lower === 'localhost') {
    host = rawHost;
    ours = true;
  } else if (/^[\d.]+$/.test(bare) || bare.includes(':')) {
    const alias = ip(bare);
    ours = alias === bare || alias.startsWith('lan-');
    host = rawHost.startsWith('[') && alias === bare ? rawHost : alias;
  } else if (KNOWN_HOSTS.some((h) => lower === h || lower.endsWith(`.${h}`))) {
    host = bare;
    known = KNOWN_PATHS.some((h) => lower === h || lower.endsWith(`.${h}`));
  } else if (lower.endsWith('.local')) {
    host = '<host>.local';
  } else {
    host = '<host>';
  }

  let outPath = '';
  if (known) {
    outPath = path;
  } else if (path && path !== '/') {
    const segments = path.split('/').filter(Boolean);
    const first = ours && segments.length > 1 && /^[a-z]{1,4}$/i.test(segments[0]) ? `/${segments[0]}` : '';
    outPath = `${first}/<path>${extensionOf(segments[segments.length - 1] ?? '')}`;
  } else {
    outPath = path;
  }
  const q = query && query.length > 1 ? '?<query>' : '';
  return `${scheme}://${userinfo ? '<user>@' : ''}${host}${port}${outPath}${q}`;
}

function extensionOf(name: string): string {
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    // A stray `%` is not worth a failed report.
  }
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(decoded);
  return ext && ext.index > 0 ? `.${ext[1]}` : '';
}

/// Where a path may begin: the start of a line or after a delimiter, so `audio/aac` and `src/lib.rs:12`
/// stay. Unix absolute, home-relative, a Windows drive (also JSON-escaped, `C:\\`) and a UNC share.
const PATH_START = /(?<=^|[\s"'=(\[{,;>|])(?<!&lt;|&gt;|&quot;)(?:~?\/(?=[^\s/])|[A-Za-z]:(?:\\\\|\\|\/)|\\\\(?:\\\\)?(?=\w))/gm;
/// Characters a path cannot run through in a log line.
const PATH_STOP = /["'<>|\n\r\t]/;
/// How many space-separated tokens one path may run over.
const PATH_REACH = 32;

/**
 * Paths, by scanning, because the hard part is where one *ends*:
 * `My Movies/Film (2020)/Film.mkv`. The end is the first extension that ends a
 * token, or else the last token that holds a separator. A last folder whose name
 * has a space keeps the word after it, which is why the caller also passes the
 * home directory and the file as literals.
 */
function replacePaths(text: string, count: (k: string) => void, known: RegExp | null): string {
  let out = '';
  let last = 0;
  PATH_START.lastIndex = 0;
  for (let m = PATH_START.exec(text); m; m = PATH_START.exec(text)) {
    const start = m.index;
    if (start < last) continue;
    let end = pathEnd(text, start);
    if (known) {
      known.lastIndex = start;
      const hit = known.exec(text);
      if (hit && start + hit[0].length > end) end = start + hit[0].length;
    }
    const path = text.slice(start, end);
    if (!/[\\/][^\\/\s]/.test(path.slice(1)) && !path.startsWith('~')) {
      // A lone `/word` is not a path anybody's name is in.
      continue;
    }
    out += text.slice(last, start);
    if (SYSTEM_PREFIXES.some((p) => path.startsWith(p)) || WINDOWS_SYSTEM.test(path)) {
      out += path;
    } else {
      count('path');
      const name = path.split(/[\\/]+/).pop() ?? '';
      out += `<path>${extensionOf(name)}`;
    }
    last = end;
    PATH_START.lastIndex = end;
  }
  return out + text.slice(last);
}

/// The folders the player always offers mpv, whatever is on the disk.
const STOCK_TRACK_FOLDERS = new Set(['subs', 'subtitles']);

/**
 * The folders handed to mpv's search for external tracks (`sub-file-paths`,
 * `audio-file-paths`), as its log repeats them. They are names relative to the
 * video's folder, without the shape of a path, and somebody's own all the same.
 * The stock names stay: they are the player's.
 */
function replaceTrackFolders(text: string, count: (k: string) => void): string {
  return text.replace(
    /(\b(?:sub|audio)-file-paths(?:\\?"\s*,\s*value)?=)(\\?"?)([^"\n]*?)(?=\\?"|\s+->\s|$)/gm,
    (m, head: string, quote: string, list: string) => {
      if (!list.trim()) return m;
      // `;` on Windows, `:` elsewhere; a relative name holds neither.
      const kept = list.split(/([;:])/).map((part) => {
        const name = part.trim();
        if (!name || name === ';' || name === ':' || name.startsWith('<')) return part;
        if (STOCK_TRACK_FOLDERS.has(name.toLowerCase())) return part;
        count('path');
        return '<path>';
      });
      return `${head}${quote}${kept.join('')}`;
    },
  );
}

/**
 * The paths the caller named, a file and its folder, as one sticky expression:
 * where one of them starts it ends where it really does, not where `pathEnd`
 * guesses. Stopping inside a long folder name would leave the rest in the report,
 * since the literal pass cannot match a name whose first word is `<path>` already.
 */
function knownPaths(literals: Literal[]): RegExp | null {
  const paths = new Set<string>();
  for (const l of literals) {
    if (l.kind !== 'file') continue;
    const value = l.value.trim();
    if (!/^(?:[A-Za-z]:[\\/]|[\\/~])/.test(value)) continue;
    paths.add(value);
    const dir = value.replace(/[\\/]+[^\\/]*$/, '');
    if (/[\\/]/.test(dir)) paths.add(dir);
  }
  if (!paths.size) return null;
  const alternatives = [...paths]
    .sort((a, b) => b.length - a.length)
    .map((p) => p.split(/[\\/]+/).map(escapeRe).join('(?:\\\\{1,2}|/)'));
  return new RegExp(`(?:${alternatives.join('|')})(?:\\\\{1,2}|/)?`, 'iy');
}

function pathEnd(text: string, start: number): number {
  let limit = start;
  while (limit < text.length && !PATH_STOP.test(text[limit])) limit++;
  const span = text.slice(start, limit);
  // Whole tokens, as far as the last one within `PATH_REACH` that still holds a separator: a folder
  // called `Secret Film (2019)` is three tokens of one path, and only the third says so.
  const parts = span.split(/(\s+)/);
  let end = parts[0].length;
  for (let i = 1, run = 0; i + 1 < parts.length && i < 2 * PATH_REACH; i += 2) {
    run += parts[i].length + parts[i + 1].length;
    if (/[\\/]/.test(parts[i + 1])) {
      end += run;
      run = 0;
    }
  }
  // The last name may have spaces of its own (`Film Name (2020).mkv`): it runs to the first extension
  // that ends a token.
  const lastSep = Math.max(span.lastIndexOf('/', end - 1), span.lastIndexOf('\\', end - 1));
  const tail = span.slice(lastSep + 1).split(/(\s+)/).slice(0, 2 * PATH_REACH).join('');
  const ext = /\.[A-Za-z0-9]{1,5}(?=$|[\s,;:)\]}]|\.(?:\s|$))/.exec(tail);
  if (ext) return start + lastSep + 1 + ext.index + ext[0].length;
  return start + end - splitTrailing(span.slice(0, end)).tail.length;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/// Every literal, longest first. Names that are also ordinary words (a user called "media") are matched
/// as whole words; a path with either separator and either case, as Windows and a JSON-escaped log line
/// would spell it.
function replaceLiterals(text: string, literals: Literal[], count: (k: string) => void): string {
  const expanded: Literal[] = [];
  for (const l of literals) {
    const value = l.value.trim();
    // Three-letter titles are ordinary words in a log, and a shorter name is part of every other word. A
    // secret goes down to two characters (a custom header's value can be that short).
    if (value.length < (l.kind === 'title' ? 4 : l.kind === 'secret' ? 2 : 3)) continue;
    expanded.push({ kind: l.kind, value });
    if (l.kind === 'file' || l.kind === 'home') {
      const parts = value.split(/[\\/]+/).filter(Boolean);
      const name = parts.pop() ?? '';
      const stem = name.replace(/\.[A-Za-z0-9]{1,5}$/, '');
      const parent = parts.pop() ?? '';
      if (l.kind === 'home') {
        if (name.length >= 3) expanded.push({ kind: 'user', value: name });
        continue;
      }
      if (name.length >= 4) expanded.push({ kind: 'file', value: name });
      if (stem.length >= 4) expanded.push({ kind: 'file', value: stem });
      if (parent.length >= 4) expanded.push({ kind: 'file', value: parent });
    }
  }
  // One expression for all of them: a queue of two hundred episodes is eight hundred literals, and as
  // many passes over a report of several megabytes is a frozen window.
  const key = (v: string) => v.toLowerCase().replace(/(?:\\{1,2}|\/)+/g, '/');
  const kinds = new Map<string, LiteralKind>();
  for (const l of expanded) {
    if (!kinds.has(key(l.value))) kinds.set(key(l.value), l.kind);
  }
  if (!kinds.size) return text;
  const alternatives = [...kinds.keys()]
    .sort((a, b) => b.length - a.length)
    .map((v) => v.split('/').map(escapeRe).join('(?:\\\\{1,2}|/)'));
  const re = new RegExp(`(?<![\\p{L}\\p{N}_<])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}_>])`, 'giu');
  return text.replace(re, (m) => {
    const kind = kinds.get(key(m)) ?? 'file';
    count(kind);
    return kind === 'file' ? `<file>${extensionOf(m)}` : `<${kind}>`;
  });
}

/// The protocol fields that carry a name: XML elements (DLNA's description, DIDL-Lite's `dc:title`), JSON
/// members (Cast), plist pairs (AirPlay), TXT records and mpv's own `key: value` dump of a file's tags.
function replaceNames(text: string, count: (k: string) => void): string {
  let out = text;
  const keys = NAME_KEYS;
  // <friendlyName>X</friendlyName>, <dc:title>X</dc:title>, entity-escaped too.
  out = out.replace(
    new RegExp(`(<|&lt;)((?:[\\w-]+:)?(?:${keys}))(>|&gt;)([^<]*?)(<|&lt;)\\/\\2(>|&gt;)`, 'gi'),
    (m, o1, tag, c1, value: string, o2, c2) => {
      if (!value.trim() || value.startsWith('<')) return m;
      count('name');
      return `${o1}${tag}${c1}<name>${o2}/${tag}${c2}`;
    },
  );
  // <key>name</key><string>X</string>
  out = out.replace(
    new RegExp(`(<key>(?:${keys})</key>\\s*<string>)([^<]*)(</string>)`, 'gi'),
    (m, a, value: string, b) => (value.trim() ? (count('name'), `${a}<name>${b}`) : m),
  );
  // "name": "X"  (JSON, also with escaped quotes inside the value)
  out = out.replace(
    new RegExp(`("(?:${keys})"\\s*:\\s*")((?:[^"\\\\]|\\\\.)*)(")`, 'gi'),
    (m, a, value: string, b) => (value.trim() ? (count('name'), `${a}<name>${b}`) : m),
  );
  // fn=X  name=X  title: X, to the end of the field.
  out = out.replace(
    // An apostrophe does not end a name ("Anna's Bedroom"). Not after another word: `Device Name: Apple
    // M3 Max` is the GPU, and `Driver name:` the driver, both worth keeping.
    new RegExp(`(^|[\\s,;{(\\[])(?<![A-Za-z] )((?:${keys})\\s*[:=]\\s*)([^,;\\n\\r"}\\]]+)`, 'gim'),
    (m, lead: string, key: string, value: string) => {
      const v = value.trim();
      // Already handled, or a count / a flag rather than a name.
      if (!v || v.startsWith('<') || /^(?:\d+|true|false|null|none|yes|no|-)$/i.test(v)) return m;
      count('name');
      return `${lead}${key}<name>`;
    },
  );
  return out;
}
