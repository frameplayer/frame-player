// Svelte's renderer inside a plugin's isolate, where there is no DOM: it keeps the tree Svelte asks
// about, and writes what changes in the attached part of it as the stream of `wire.ts` (the player's
// `app/src/lib/plugins/ui/wire.ts` holds the format).
//
// Only what is attached is written. Svelte builds a component in a fragment and puts it in whole, takes a
// branch out and may put it back: a node has an id on the wire (`wid`) from the moment it is attached until
// it is taken out, and the same node put back gets another. So the page never holds a node nothing shows.
import { createRenderer } from 'svelte/renderer';
import { follow } from './follow.svelte.js';
import { log } from './index.js';
import { world } from './state.svelte.js';
import { JSON_UNITS, NAME_UNITS, OP, ROOT_ID, STRING_UNITS, TEXT_TAGS, VALUE, WIRE_MAGIC, WIRE_VERSION, NAMES } from '../generated/wire.js';

/** A batch is closed at this many words (1 MiB of the 2 MiB the page takes) and the rest follows in the next. */
const FULL = 262_144;

const scratch = new DataView(new ArrayBuffer(8));

/** Writes one surface's batches. `post` takes the buffer. */
export class Writer {
  #post;
  #seq = 0;
  #words = new Uint32Array(1024);
  #at = 0;
  #names = new Map();
  #scheduled = false;
  #closed = false;

  constructor(post) {
    this.#post = post;
  }

  #room(words) {
    if (this.#at + words <= this.#words.length) return;
    const grown = new Uint32Array(Math.max(this.#words.length * 2, this.#at + words));
    grown.set(this.#words.subarray(0, this.#at));
    this.#words = grown;
  }

  /** Starts an operation; `more`, the words that will follow it, which go into a batch of their own sooner than
   *  past `FULL` (a list as JSON may be a megabyte, and a batch is at most two). */
  op(code, arg, name, id, more = 0) {
    if ((this.#at > 0 && this.#at + more >= FULL) || (name !== null && this.#names.size >= NAMES && !this.#names.has(name))) this.flush();
    if (!this.#scheduled) {
      this.#scheduled = true;
      queueMicrotask(() => {
        this.#scheduled = false;
        this.flush();
      });
    }
    let index = 0;
    if (name !== null) {
      index = this.#names.get(name) ?? this.#names.size;
      this.#names.set(name, index);
    }
    this.#room(2);
    this.#words[this.#at++] = (code | (arg << 8) | (index << 16)) >>> 0;
    this.#words[this.#at++] = id;
  }

  word(value) {
    this.#room(1);
    this.#words[this.#at++] = value;
  }

  double(value) {
    scratch.setFloat64(0, value, true);
    this.word(scratch.getUint32(0, true));
    this.word(scratch.getUint32(4, true));
  }

  string(text, max = STRING_UNITS) {
    const length = Math.min(text.length, max);
    this.#room(1 + ((length + 1) >>> 1));
    this.#at = writeString(this.#words, this.#at, text, length);
  }

  /** The page has let go of the surface: nothing more is sent. */
  close() {
    this.#closed = true;
  }

  flush() {
    if (this.#at === 0) return;
    if (this.#closed) {
      this.#at = 0;
      this.#names.clear();
      return;
    }
    let head = 3;
    for (const name of this.#names.keys()) head += 1 + ((name.length + 1) >>> 1);
    const out = new Uint32Array(head + this.#at);
    out[0] = WIRE_MAGIC + WIRE_VERSION;
    out[1] = ++this.#seq;
    out[2] = this.#names.size;
    let at = 3;
    for (const name of this.#names.keys()) at = writeString(out, at, name, name.length);
    out.set(this.#words.subarray(0, this.#at), at);
    this.#at = 0;
    this.#names.clear();
    this.#post(out.buffer);
  }
}

function writeString(words, at, text, length) {
  words[at++] = length;
  for (let i = 0; i + 1 < length; i += 2) words[at++] = (text.charCodeAt(i) | (text.charCodeAt(i + 1) << 16)) >>> 0;
  if (length & 1) words[at++] = text.charCodeAt(length - 1);
  return at;
}

class Node {
  parent = null;
  prev = null;
  next = null;
  first = null;
  last = null;
  /** Its id on the wire, 0 while it is not attached or is nothing the page draws. */
  wid = 0;
  /** The surface it is attached to. */
  surface = null;
  constructor(kind, value) {
    this.kind = kind;
    /** The tag, or the text. */
    this.value = value;
    if (kind === 'element') {
      this.attrs = new Map();
      this.handlers = new Map();
    }
  }
}

/** One place the page gave the plugin to draw in. */
export class Surface {
  #lastId = ROOT_ID;
  #nodes = new Map();

  constructor(id, post) {
    this.id = id;
    this.writer = new Writer(post);
    this.root = new Node('element', '#surface');
    this.root.wid = ROOT_ID;
    this.root.surface = this;
  }

  /** How many nodes the page holds for it. */
  get size() {
    return this.#nodes.size;
  }

  take(node) {
    node.wid = ++this.#lastId;
    node.surface = this;
    this.#nodes.set(node.wid, node);
  }

  drop(node) {
    this.#nodes.delete(node.wid);
    node.wid = 0;
    node.surface = null;
  }

  /**
   * An event of the page. What the viewer changed has a `revision`, which is answered at once: what the
   * handler then sets stands after it in the same batch, and the page takes it ("Values the viewer changes").
   * A node that went while the event was on its way hears nothing.
   */
  dispatch(id, type, fields, revision) {
    const node = this.#nodes.get(id);
    if (!node) return;
    if (revision !== undefined) {
      this.writer.op(OP.seen, 0, null, id);
      this.writer.word(revision);
      // The page shows this already: Svelte setting the same is no news to it.
      for (const name of ['value', 'checked']) if (name in fields) node.attrs.set(name, fields[name]);
    }
    const event = Object.freeze({ ...fields, type });
    const handlers = node.handlers.get(type);
    return handlers ? [...handlers].map((handler) => handler.call(undefined, event)) : undefined;
  }
}

function link(parent, node, before) {
  node.parent = parent;
  node.next = before;
  node.prev = before ? before.prev : parent.last;
  if (node.prev) node.prev.next = node;
  else parent.first = node;
  if (before) before.prev = node;
  else parent.last = node;
}

function unlink(node) {
  const parent = node.parent;
  if (!parent) return;
  if (node.prev) node.prev.next = node.next;
  else parent.first = node.next;
  if (node.next) node.next.prev = node.prev;
  else parent.last = node.prev;
  node.parent = node.prev = node.next = null;
}

/** The first node after this one that the page knows. */
function beforeId(node) {
  for (let n = node.next; n; n = n.next) if (n.wid) return n.wid;
  return 0;
}

function writeProp(surface, node, name, value) {
  const w = surface.writer;
  if (typeof value === 'boolean') w.op(OP.prop, value ? VALUE.true : VALUE.false, name, node.wid);
  else if (typeof value === 'number') {
    w.op(OP.prop, VALUE.number, name, node.wid);
    w.double(value);
  } else if (typeof value === 'string') {
    w.op(OP.prop, VALUE.string, name, node.wid);
    w.string(value);
  } else {
    value.stop = follow(value.list, (json) => {
      // Cut, it would not be JSON any more.
      // A player that does not say how long a list it reads takes one text's length: one before the longer lists,
      // whose reader would stop the whole surface at a longer one.
      const most = Math.min(JSON_UNITS, world.jsonUnits ?? STRING_UNITS);
      if (json.length > most) {
        log.error(`\`${name}\` of <${node.value}> is left out: ${json.length} characters as JSON, and the player takes ${most}`);
        json = '[]';
      }
      if (json === value.json && value.wid === node.wid) return;
      value.json = json;
      value.wid = node.wid;
      w.op(OP.prop, VALUE.json, name, node.wid, 1 + ((json.length + 1) >>> 1));
      w.string(json, most);
    });
  }
}

/** A list is watched while the element that shows it is attached. */
function stopFollowing(value) {
  value?.stop?.();
  if (value?.stop) value.stop = undefined;
}

/** An attached node and all that is in it, as new nodes. */
function write(surface, node, before) {
  const w = surface.writer;
  if (node.kind === 'text') {
    if (!TEXT_TAGS.has(node.parent.value)) return;
    surface.take(node);
    w.op(OP.text, 0, null, node.wid);
    w.word(node.parent.wid);
    w.word(before);
    w.string(node.value);
  } else if (node.kind === 'element') {
    surface.take(node);
    w.op(OP.element, 0, node.value, node.wid);
    w.word(node.parent.wid);
    w.word(before);
    for (const [name, value] of node.attrs) writeProp(surface, node, name, value);
    for (const [event, handlers] of node.handlers) if (handlers.size) w.op(OP.listen, 1, event, node.wid);
    for (let n = node.first; n; n = n.next) write(surface, n, 0);
  }
}

function forget(node) {
  if (node.wid) node.surface.drop(node);
  if (node.attrs) for (const value of node.attrs.values()) stopFollowing(value);
  for (let n = node.first; n; n = n.next) forget(n);
}

function take(node) {
  if (node.wid) {
    node.surface.writer.op(OP.remove, 0, null, node.wid);
    forget(node);
  }
  unlink(node);
}

function put(parent, node, anchor) {
  if (node === anchor) return;
  if (node.wid && node.parent === parent) {
    unlink(node);
    link(parent, node, anchor);
    parent.surface.writer.op(OP.move, 0, null, node.wid);
    parent.surface.writer.word(beforeId(node));
    return;
  }
  take(node);
  link(parent, node, anchor);
  if (parent.wid) write(parent.surface, node, beforeId(node));
}

/** What a prop is here: a plain value, `{ list }` for anything with entries, or `undefined` for none. */
function wireValue(value) {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      return Number.isFinite(value) ? value : undefined;
    case 'bigint':
      return String(value);
    case 'object':
      return value === null ? undefined : { list: value };
    default:
      return undefined;
  }
}

export default createRenderer({
  createFragment: () => new Node('fragment', null),
  createElement: (tag) => new Node('element', tag),
  createText: (text) => new Node('text', text),
  createComment: (text) => new Node('comment', text),
  getNodeType: (node) => node.kind,
  getText: (node) => node.value ?? '',
  setText(node, text) {
    const next = String(text ?? '');
    if (next === node.value) return;
    node.value = next;
    if (!node.wid || node.kind !== 'text') return;
    node.surface.writer.op(OP.setText, 0, null, node.wid);
    node.surface.writer.string(next);
  },
  getAttribute: (element, name) => element.attrs.get(name) ?? null,
  hasAttribute: (element, name) => element.attrs.has(name),
  setAttribute(element, name, raw) {
    // A name is a word of the schema; anything longer is nobody's.
    if (name.length > NAME_UNITS) return;
    const value = wireValue(raw);
    if (value === undefined) return this.removeAttribute(element, name);
    const old = element.attrs.get(name);
    if (old === value || (value.list && old?.list === value.list)) return;
    stopFollowing(old);
    // Worked out anew with the same entries: the page has them.
    if (value.list && old?.list) Object.assign(value, { json: old.json, wid: old.wid });
    element.attrs.set(name, value);
    if (element.wid) writeProp(element.surface, element, name, value);
  },
  removeAttribute(element, name) {
    stopFollowing(element.attrs.get(name));
    if (!element.attrs.delete(name) || !element.wid) return;
    element.surface.writer.op(OP.unprop, 0, name, element.wid);
  },
  getFirstChild: (node) => node.first,
  getLastChild: (node) => node.last,
  getParent: (node) => node.parent,
  getNextSibling: (node) => node.next,
  insert(parent, node, anchor) {
    if (node.kind === 'fragment') while (node.first) put(parent, node.first, anchor);
    else put(parent, node, anchor);
  },
  remove: take,
  addEventListener(element, type, handler) {
    let handlers = element.handlers.get(type);
    if (!handlers) element.handlers.set(type, (handlers = new Set()));
    handlers.add(handler);
    if (handlers.size === 1 && element.wid) element.surface.writer.op(OP.listen, 1, type, element.wid);
  },
  removeEventListener(element, type, handler) {
    const handlers = element.handlers.get(type);
    if (!handlers?.delete(handler)) return;
    if (handlers.size === 0 && element.wid) element.surface.writer.op(OP.listen, 0, type, element.wid);
  },
});
