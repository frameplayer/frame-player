/**
 * The interface's type in force (`face.ts`), and the one way to change it: stored, and written on
 * the root (`--face` and `--face-digits`, which every font stack begins with; `data-font` and
 * `data-digits` say the choice). The files are loaded at once, as Onest's are (`shell/fonts.ts`):
 * Skathi loads a face split by `unicode-range` only when it decides the text needs it.
 */
import {
  DIGITS_KEY,
  FACE_KEY,
  digitsFace,
  faceVars,
  familiesFor,
  parseDigits,
  parseFace,
  type DigitsChoice,
  type Face,
} from './face';

class FaceState {
  face = $state<Face>('onest');
  digits = $state<DigitsChoice>('auto');
}
export const typeface = new FaceState();

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // not kept past this run
  }
}

/// Every write is the same families in the other quote: a declaration Skathi sees change, so the
/// text is laid out again even when its value is the one it had.
let quote = "'";
/// The newest `apply`; an older one's load that finishes late does not write over it.
let run = 0;

function writeVars() {
  const root = document.documentElement;
  quote = quote === "'" ? '"' : "'";
  for (const [name, value] of Object.entries(faceVars(typeface.face, typeface.digits))) {
    root.style.setProperty(name, value.replaceAll("'", quote));
  }
  root.setAttribute('data-font', typeface.face);
  root.setAttribute('data-digits', digitsFace(typeface.face, typeface.digits));
}

/// How long the choice waits for its files before it is written on the root, in ms. Written while a
/// file is still loading, the text is laid out with the next face of the stack and may never be
/// laid out again once the file comes.
const LOAD_WAIT_MS = 1500;
function apply() {
  const mine = ++run;
  const pending = loadFaces();
  if (!pending) {
    writeVars();
    return;
  }
  const wait = new Promise<void>((r) => setTimeout(r, LOAD_WAIT_MS));
  void Promise.race([pending, wait]).then(() => {
    if (mine === run) writeVars();
  });
}

/// A promise of the chosen faces' files while any is not loaded yet, null when all are, or none is
/// declared: before the first paint the stylesheets are not in, and `main.ts` asks again once they
/// are (`loadChosenFaces`).
function loadFaces(): Promise<unknown> | null {
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts) return null;
  const wanted = familiesFor(typeface.face, typeface.digits);
  const loads: Promise<unknown>[] = [];
  fonts.forEach((f) => {
    if (!wanted.includes(f.family.replace(/["']/g, ''))) return;
    if (f.status === 'unloaded') loads.push(f.load().catch(() => {}));
    else if (f.status === 'loading') loads.push(f.loaded.catch(() => {}));
  });
  return loads.length ? Promise.all(loads) : null;
}

export function loadChosenFaces() {
  apply();
}

/** The stored choice, on the root before the first paint. */
export function startFaces() {
  typeface.face = parseFace(read(FACE_KEY));
  typeface.digits = parseDigits(read(DIGITS_KEY));
  apply();
}

export function setFace(face: Face) {
  typeface.face = face;
  store(FACE_KEY, face === 'onest' ? null : face);
  apply();
}

export function setDigits(digits: DigitsChoice) {
  typeface.digits = digits;
  store(DIGITS_KEY, digits === 'auto' ? null : digits);
  apply();
}
