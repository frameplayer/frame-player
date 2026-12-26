/**
 * "Convert for the TV?" answered once for a kind of file. What is remembered is **why the question
 * was asked, never about what**: the television and the conversion's signature (refusal, codec,
 * container, shape, size class). No file name, path or title.
 *
 * Only a "yes" with the dialog's switch on is remembered. Its **scope** is `kind`, this kind of
 * file on this television, at this size class or a smaller one, or `device`, every file on this
 * television, matched by its key alone: a second set may share the name and model. An unknown size
 * matches no `kind` and is never remembered under one.
 */

/// A `TvDevice` as this file needs it; `state.svelte.ts` imports this file's types, so it is not
/// imported here.
type Tv = { key: string; name: string; model: string };

const KEY = 'frameplayer.cast-convert-allowed';
/// The oldest go first.
const MAX = 40;

/// The picture's size as the conversion's cost scales with it, on the long and the short side: SD
/// up to 1024×576, 720p up to 1280×720, 1080p anything above.
export type SizeClass = 'sd' | 'hd' | 'fhd';
const SIZE_ORDER: readonly SizeClass[] = ['sd', 'hd', 'fhd'];

export function sizeClass(width: number, height: number): SizeClass | null {
  // Unknown: never the smallest class by default.
  if (!(width > 0 && height > 0)) return null;
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  if (long <= 1024 && short <= 576) return 'sd';
  if (long <= 1280 && short <= 720) return 'hd';
  return 'fhd';
}

/**
 * What made the question necessary. `codec`: the Cast receiver does not decode it, whatever the
 * container. `refused`: a DLNA renderer could not open the file, and which of the codec and the
 * container it choked on is not known, so both count.
 */
export interface ConvertSignature {
  why: 'codec' | 'refused';
  /// mpv's `video-format` of the source ("mpeg4", "vc1").
  codec: string;
  /// The source's extension, for `refused` only; empty for `codec`.
  container: string;
  /// The shape the conversion goes in: HLS for a Cast receiver, one MPEG-TS for a renderer.
  target: 'hls' | 'ts';
  /// `null` when unknown: such a signature matches no remembered `kind` and is not remembered.
  size: SizeClass | null;
}

export function convertSignature(
  why: ConvertSignature['why'],
  codec: string,
  container: string,
  target: ConvertSignature['target'],
  width: number | null,
  height: number | null,
): ConvertSignature {
  return {
    why,
    codec: codec.toLowerCase(),
    container: why === 'refused' ? container.toLowerCase() : '',
    target,
    size: width === null || height === null ? null : sizeClass(width, height),
  };
}

/// How far a remembered yes reaches on its television: one kind of file, or every file.
export type ConvertScope = 'kind' | 'device';

/// The television a remembered yes is about: its key, and its name and model to find it by.
interface AllowedDevice {
  device: string;
  name: string;
  model: string;
}

/// One remembered "yes". An entry with no scope is a `kind`.
export type ConvertAllowance =
  | (AllowedDevice & ConvertSignature & { scope?: 'kind'; size: SizeClass })
  | (AllowedDevice & { scope: 'device' });

function isKind(entry: ConvertAllowance): entry is Extract<ConvertAllowance, ConvertSignature> {
  return entry.scope !== 'device';
}

export function loadAllowances(): ConvertAllowance[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter(isAllowance) : [];
  } catch {
    return [];
  }
}

function isAllowance(value: unknown): value is ConvertAllowance {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (!(typeof v.device === 'string' && typeof v.name === 'string' && typeof v.model === 'string')) return false;
  if (v.scope === 'device') return true;
  return (
    (v.scope === undefined || v.scope === 'kind') &&
    (v.why === 'codec' || v.why === 'refused') &&
    typeof v.codec === 'string' &&
    typeof v.container === 'string' &&
    (v.target === 'hls' || v.target === 'ts') &&
    SIZE_ORDER.includes(v.size as SizeClass)
  );
}

function save(all: readonly ConvertAllowance[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all.slice(-MAX)));
  } catch {
    // the question is asked again
  }
}

/// The same television: its key, or, when the key moved, its name and model together. Never a name
/// alone: two sets may both be "Living room".
function sameDevice(entry: AllowedDevice, device: Tv): boolean {
  if (entry.device === device.key) return true;
  return entry.name !== '' && entry.model !== '' && entry.name === device.name && entry.model === device.model;
}

function sameKind(entry: ConvertSignature, sig: ConvertSignature): boolean {
  return entry.why === sig.why && entry.codec === sig.codec && entry.container === sig.container && entry.target === sig.target;
}

/// Whether the viewer already said "convert, don't ask again".
export function conversionAllowed(device: Tv, sig: ConvertSignature): boolean {
  const size = sig.size === null ? -1 : SIZE_ORDER.indexOf(sig.size);
  return loadAllowances().some((entry) => {
    if (!isKind(entry)) return entry.device === device.key;
    if (!sameDevice(entry, device)) return false;
    return size >= 0 && sameKind(entry, sig) && SIZE_ORDER.indexOf(entry.size) >= size;
  });
}

/// Remember a "yes" under `scope`. A `kind` entry keeps the larger of the two sizes, one line per
/// kind. A `device` entry replaces the entries under that television's key, not those matched by
/// name and model.
export function allowConversion(device: Tv, sig: ConvertSignature, scope: ConvertScope = 'kind'): void {
  const all = loadAllowances();
  const who: AllowedDevice = { device: device.key, name: device.name, model: device.model };
  if (scope === 'device') {
    save([...all.filter((entry) => entry.device !== device.key), { ...who, scope: 'device' }]);
    return;
  }
  const known = sig.size;
  if (known === null) return;
  // Already covered by a yes for the whole television.
  if (all.some((entry) => !isKind(entry) && entry.device === device.key)) return;
  const previous = all.find(
    (entry): entry is Extract<ConvertAllowance, ConvertSignature> => isKind(entry) && sameDevice(entry, device) && sameKind(entry, sig),
  );
  const size =
    previous && SIZE_ORDER.indexOf(previous.size) > SIZE_ORDER.indexOf(known) ? previous.size : known;
  const rest = all.filter((entry) => entry !== previous);
  rest.push({ ...who, ...sig, scope: 'kind', size });
  save(rest);
}

/// Forget one remembered answer (its place in `loadAllowances()`), or all.
export function forgetConversions(index?: number): void {
  if (index === undefined) {
    try {
      localStorage.removeItem(KEY);
    } catch {
      // nothing to forget
    }
    return;
  }
  save(loadAllowances().filter((_, i) => i !== index));
}

/// The formats' own names, the same in every language.
export function sizeLabel(size: SizeClass): string {
  return size === 'sd' ? 'SD' : size === 'hd' ? '720p' : '1080p';
}
