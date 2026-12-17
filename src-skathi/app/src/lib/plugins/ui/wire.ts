// SPDX-License-Identifier: MIT
// The plugin authors' kit (`plugin-kit/`, MIT) is generated from this file; the rest of `app/` is GPL-3.0-or-later.
/**
 * The stream a plugin's interface crosses in, and its reader.
 *
 * Svelte runs in the isolate against a renderer without a DOM (`plugin-kit/guest/renderer.js`). What it
 * does to its tree is written as operations, one batch for each flush, and posted as an `ArrayBuffer`
 * (`{ t: 'ops', s: surface, b }`, transferred). Flat, because a value from an isolate in a process of its
 * own may hold 16 384 nodes, which nested arrays of operations reach at about 300 cards.
 *
 * ## Format, version 1
 *
 * 32-bit little-endian words.
 *
 *     batch  = magic  seq  names-count  string*  op*
 *     magic  = 0x46500000 | version
 *     seq    = 1 for a surface's first batch, then one more each time
 *     string = length in UTF-16 units, then the units packed two to a word, the last one padded
 *     op     = head  id  …      head = code | arg << 8 | name << 16   (name: index among the batch's names)
 *
 * | code | op      | arg        | after `id`            | meaning |
 * |------|---------|------------|-----------------------|---------|
 * | 1    | ELEMENT |            | parent, before        | a new element called `name`, inside `parent`, before `before` (0: last) |
 * | 2    | TEXT    |            | parent, before, string| a new text |
 * | 3    | SETTEXT |            | string                | the text changes |
 * | 4    | PROP    | value type | the value             | the prop `name` is set |
 * | 5    | UNPROP  |            |                       | the prop `name` goes |
 * | 6    | MOVE    |            | before                | a node goes elsewhere among its siblings |
 * | 7    | REMOVE  |            |                       | the node and everything in it goes, for good |
 * | 8    | LISTEN  | 1 or 0     |                       | the plugin hears the event `name` of this node, or no longer does |
 * | 9    | SEEN    |            | revision              | the plugin has handled the viewer's changes up to this one |
 *
 * Value types: 1 `false`, 2 `true`, 3 a number (a double, two words), 4 a string, 5 JSON in a string.
 *
 * **Ids.** The surface is 1. Every new node has a higher id than any before it, so an id is never used
 * twice and a stale one is told from a new one without a list of the dead. The stream carries only what is
 * attached: a fragment Svelte builds aside is written when it is put in, a branch it takes out is a REMOVE,
 * and the same branch put back, or put under another parent, is new nodes. So nothing unattached is ever
 * held on the page, and there is no way to write a node inside itself.
 *
 * ## Values the viewer changes
 *
 * The text of a field, a switch, a tab (`owned` in the schema) belong to the page: a key typed is drawn at
 * once, whatever the plugin is doing. Each change has a revision, sent with its event (`r`), one event at a
 * time: while the plugin has not said SEEN, further changes wait and only the latest goes next. A value the
 * plugin sets is taken when the plugin has seen every change, and is dropped otherwise: it was worked out
 * from a text that is already older. So a slow plugin never takes characters back, and a plugin that
 * answers the last change (clears the field, corrects it) is obeyed.
 *
 * ## What the reader trusts
 *
 * Nothing. Every length is checked before it is used. Bytes the kit's encoder cannot produce (a bad
 * length, an unknown code, an id out of order, a node of another parent) stop the surface with a reason;
 * what a newer kit could produce (a tag, a prop, an event this player does not know) is dropped and counted.
 */
import { LIMITS } from './schema';

export const WIRE_VERSION = 1;
export const WIRE_MAGIC = 0x46500000;
export const ROOT_ID = 1;
export const OP = { element: 1, text: 2, setText: 3, prop: 4, unprop: 5, move: 6, remove: 7, listen: 8, seen: 9 } as const;
export const VALUE = { false: 1, true: 2, number: 3, string: 4, json: 5 } as const;
/** Different names in one batch, and the length of one. */
export const NAMES = 1024;
export const NAME_UNITS = 64;

export type WireFault =
  /** Not an `ArrayBuffer`, not whole words, over `LIMITS.batchBytes`. */
  | 'batch'
  /** Another version of this format. */
  | 'version'
  /** A batch is missing, or came twice. */
  | 'order'
  /** A length past the end, an unknown code or value type. */
  | 'malformed'
  /** A string over `LIMITS.stringUnits`. */
  | 'string'
  /** An id that is not a live node, or not a new one; a place beside a node of another parent. */
  | 'tree'
  /** Over `LIMITS.nodes`. */
  | 'nodes'
  /** More text than one surface may hold. */
  | 'text'
  /** Over `LIMITS.depth`. */
  | 'depth'
  /** Batches arrive faster than they can be drawn. */
  | 'flood';

export class WireError extends Error {
  constructor(
    readonly fault: WireFault,
    detail: string,
  ) {
    super(`${fault}: ${detail}`);
    this.name = 'WireError';
  }
}

/** What a batch is read into. The methods throw a `WireError` for what the tree cannot be. */
export interface WireSink {
  element(id: number, tag: string, parent: number, before: number): void;
  text(id: number, text: string, parent: number, before: number): void;
  setText(id: number, text: string): void;
  /** `value` is anything: JSON that does not parse arrives as `undefined`. */
  prop(id: number, name: string, value: unknown): void;
  unprop(id: number, name: string): void;
  move(id: number, before: number): void;
  remove(id: number): void;
  listen(id: number, event: string, on: boolean): void;
  seen(id: number, revision: number): void;
}

const double = new DataView(new ArrayBuffer(8));
/** `fromCharCode` takes its units as arguments, and an engine has a limit on those. */
const CHUNK = 8192;

class Reader {
  at = 0;
  readonly #words: Uint32Array;
  readonly #units: Uint16Array;

  constructor(buffer: ArrayBuffer) {
    this.#words = new Uint32Array(buffer);
    this.#units = new Uint16Array(buffer);
  }

  get more(): boolean {
    return this.at < this.#words.length;
  }

  word(): number {
    if (this.at >= this.#words.length) throw new WireError('malformed', `ends at word ${this.at}`);
    return this.#words[this.at++];
  }

  double(): number {
    double.setUint32(0, this.word(), true);
    double.setUint32(4, this.word(), true);
    return double.getFloat64(0, true);
  }

  string(max: number): string {
    const length = this.word();
    if (length > max) throw new WireError('string', `${length} units at word ${this.at - 1}`);
    const words = (length + 1) >>> 1;
    if (words > this.#words.length - this.at) throw new WireError('malformed', `a string past the end at word ${this.at - 1}`);
    const from = this.at * 2;
    this.at += words;
    if (length <= CHUNK) return String.fromCharCode.apply(null, this.#units.subarray(from, from + length) as unknown as number[]);
    let out = '';
    for (let i = 0; i < length; i += CHUNK) {
      out += String.fromCharCode.apply(null, this.#units.subarray(from + i, from + Math.min(length, i + CHUNK)) as unknown as number[]);
    }
    return out;
  }
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** Reads one batch into `sink`. `seq` is the number this batch must carry. Throws a `WireError` and nothing else. */
export function readBatch(buffer: unknown, seq: number, sink: WireSink): void {
  if (!(buffer instanceof ArrayBuffer)) throw new WireError('batch', 'not an ArrayBuffer');
  if (buffer.byteLength > LIMITS.batchBytes) throw new WireError('batch', `${buffer.byteLength} bytes`);
  if (buffer.byteLength % 4 !== 0 || buffer.byteLength < 12) throw new WireError('batch', `${buffer.byteLength} bytes is no batch`);
  const r = new Reader(buffer);
  const magic = r.word();
  if (magic !== WIRE_MAGIC + WIRE_VERSION) {
    throw new WireError('version', (magic & 0xffff0000) === WIRE_MAGIC ? `${magic & 0xffff}` : 'not this format');
  }
  const number = r.word();
  if (number !== seq) throw new WireError('order', `batch ${number}, expected ${seq}`);
  const count = r.word();
  if (count > NAMES) throw new WireError('malformed', `${count} names`);
  const names: string[] = [];
  for (let i = 0; i < count; i++) names.push(r.string(NAME_UNITS));

  while (r.more) {
    const start = r.at;
    const head = r.word();
    const code = head & 0xff;
    const arg = (head >>> 8) & 0xff;
    const id = r.word();
    const name = (): string => {
      const n = names[head >>> 16];
      if (n === undefined) throw new WireError('malformed', `no name ${head >>> 16} at word ${start}`);
      return n;
    };
    switch (code) {
      case OP.element:
        sink.element(id, name(), r.word(), r.word());
        break;
      case OP.text: {
        const parent = r.word();
        const before = r.word();
        sink.text(id, r.string(LIMITS.stringUnits), parent, before);
        break;
      }
      case OP.setText:
        sink.setText(id, r.string(LIMITS.stringUnits));
        break;
      case OP.prop: {
        const key = name();
        let value: unknown;
        if (arg === VALUE.false) value = false;
        else if (arg === VALUE.true) value = true;
        else if (arg === VALUE.number) value = r.double();
        else if (arg === VALUE.string) value = r.string(LIMITS.stringUnits);
        else if (arg === VALUE.json) value = parsed(r.string(LIMITS.stringUnits));
        else throw new WireError('malformed', `value type ${arg} at word ${start}`);
        sink.prop(id, key, value);
        break;
      }
      case OP.unprop:
        sink.unprop(id, name());
        break;
      case OP.move:
        sink.move(id, r.word());
        break;
      case OP.remove:
        sink.remove(id);
        break;
      case OP.listen:
        if (arg > 1) throw new WireError('malformed', `listen ${arg} at word ${start}`);
        sink.listen(id, name(), arg === 1);
        break;
      case OP.seen:
        sink.seen(id, r.word());
        break;
      default:
        throw new WireError('malformed', `code ${code} at word ${start}`);
    }
  }
}
