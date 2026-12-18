/**
 * The page's copy of what a plugin draws: one `UiNode` for each tag and text, held to the schema.
 *
 * A batch is applied to plain fields, and the nodes it touched are announced once at its end
 * (`commit`), so a component never sees half of a batch, and a thousand operations on one list are one
 * change to it. Children are a linked list while a batch is applied (an insertion costs the same whatever
 * the length) and an array for the components.
 */
import {
  coerce,
  cleanText,
  LIMITS,
  mayHold,
  propSpec,
  tagSpec,
  type PropValue,
  type TagSpec,
} from './schema';
import { ROOT_ID, WireError, type WireSink } from './wire';

/**
 * A value the viewer changes and the page therefore owns ("Values the viewer changes", `wire.ts`): the
 * text of a field, a switch, the chosen tab.
 */
export class OwnedValue {
  value = $state.raw<string | boolean>('');
  /** Of the viewer's changes: the latest one, and the one the plugin has said it handled. */
  #made = 0;
  #seen = 0;
  #flying = false;
  #waiting = false;
  /** What it was when the viewer began to change it, until `left`. */
  #before: string | boolean | null = null;
  readonly #send: (value: string | boolean, revision: number) => boolean;

  /** `send` says whether anybody listens: a change nobody hears is not waited for. */
  constructor(initial: string | boolean, send: (value: string | boolean, revision: number) => boolean) {
    this.value = initial;
    this.#send = send;
  }

  /** The viewer changed it. */
  edit(value: string | boolean): void {
    if (value === this.value) return;
    this.#before ??= this.value;
    this.value = value;
    this.#made++;
    if (this.#flying) this.#waiting = true;
    else this.#go();
  }

  /** The viewer is done with it: whether they changed it. What the plugin alone changed is no change of theirs. */
  left(): boolean {
    const before = this.#before;
    this.#before = null;
    return before !== null && before !== this.value;
  }

  /** Sends what waits now: something that depends on it follows (a form is sent). */
  flush(): void {
    if (this.#waiting) this.#go();
  }

  #go(): void {
    this.#waiting = false;
    this.#flying = this.#send(this.value, this.#made);
    if (!this.#flying) this.#seen = this.#made;
  }

  /** The plugin has handled the changes up to `revision`. */
  saw(revision: number): void {
    if (revision <= this.#seen || revision > this.#made) return;
    this.#seen = revision;
    // Something sent past the queue (`flush`) is still on its way: its own answer comes.
    this.#flying = false;
    if (this.#waiting) this.#go();
  }

  /** The plugin set it. */
  assign(value: string | boolean): void {
    if (this.#seen === this.#made) this.value = value;
  }
}

export class UiNode {
  readonly id: number;
  /** `null` for a text, and for the surface itself. */
  readonly tag: string | null;
  readonly spec: TagSpec | undefined;
  /** An unknown tag, a tag where it may not stand, the space between two tags: kept in its place, never drawn. */
  readonly drawn: boolean;
  parent: UiNode | null = null;
  depth = 0;
  prev: UiNode | null = null;
  next: UiNode | null = null;
  first: UiNode | null = null;
  last: UiNode | null = null;
  live = true;
  /** In the announcement the batch under way will make, and whether its children changed. */
  dirty: 0 | 1 | 2 = 0;
  /** The text it holds (`LIMITS.textUnits`), and what of it the plugin gave as the owned value. */
  units = 0;
  given = 0;

  #version = $state(0);
  #text = '';
  #props: Record<string, PropValue> = {};
  #kids: readonly UiNode[] = [];
  readonly listens = new Set<string>();
  readonly owned: OwnedValue | null = null;
  /** The prop `owned` stands for. */
  readonly ownedName: string | null = null;

  constructor(id: number, tag: string | null, spec: TagSpec | undefined, drawn: boolean, send?: (node: UiNode, value: string | boolean, revision: number) => boolean) {
    this.id = id;
    this.tag = tag;
    this.spec = spec;
    this.drawn = drawn;
    if (!spec || !send) return;
    for (const name in spec.props) {
      if (!spec.props[name].owned) continue;
      this.ownedName = name;
      this.owned = new OwnedValue(spec.props[name].type === 'bool' ? false : '', (v, r) => send(this, v, r));
    }
  }

  get props(): Readonly<Record<string, PropValue>> {
    void this.#version;
    return this.#props;
  }

  /** The children that are drawn. */
  get kids(): readonly UiNode[] {
    void this.#version;
    return this.#kids;
  }

  get text(): string {
    void this.#version;
    return this.#text;
  }

  hears(event: string): boolean {
    void this.#version;
    return this.listens.has(event);
  }

  setText(text: string): void {
    this.#text = text;
  }

  /** A prop as it stands within a batch, read by no component. */
  held(name: string): PropValue | undefined {
    return this.#props[name];
  }

  setProp(name: string, value: PropValue | undefined): void {
    if (value === undefined) delete this.#props[name];
    else this.#props[name] = value;
  }

  announce(): void {
    if (!this.live) return;
    if (this.dirty === 2) {
      const kids: UiNode[] = [];
      for (let n = this.first; n; n = n.next) if (n.drawn) kids.push(n);
      this.#kids = kids;
    }
    this.dirty = 0;
    this.#props = { ...this.#props };
    this.#version++;
  }
}

/** The words inside a tag that holds text alone. */
export function textOf(node: UiNode): string {
  let out = '';
  for (const kid of node.kids) if (kid.tag === null) out += kid.text;
  return out.trim();
}

function unitsOf(value: PropValue | undefined): number {
  if (typeof value === 'string') return value.length;
  if (!Array.isArray(value)) return 0;
  let sum = 0;
  // Every string of an entry, its drawing's path data as well: that is the longest of a mark or an action.
  for (const entry of value) {
    if (typeof entry === 'string') sum += entry.length;
    else for (const held of Object.values(entry)) if (typeof held === 'string') sum += held.length;
  }
  return sum;
}

/** Why things were not drawn, for the plugin's log: `prop fp-card.colour` → how many times. */
export type Dropped = Map<string, number>;
/** A hostile stream names as many things as it likes. */
const DROPPED_KINDS = 64;

export class UiTree implements WireSink {
  readonly root = new UiNode(ROOT_ID, null, undefined, true);
  readonly dropped: Dropped = new Map();
  readonly #nodes = new Map<number, UiNode>([[ROOT_ID, this.root]]);
  readonly #owners = new Set<OwnedValue>();
  #lastId = ROOT_ID;
  /** The text of all its nodes. */
  #units = 0;
  #dirty: UiNode[] = [];
  /**
   * Something other than a card may have moved what follows it since this was last asked: a change of place
   * among its siblings, a node put in or taken out, a text or a prop that can change its height. A grid of cards
   * below it can then stand elsewhere with no size the observer watches changed (`scroller.ts`).
   */
  #reordered = false;
  readonly #allowedImage: (url: string) => boolean;
  readonly #sendOwned: (node: UiNode, value: string | boolean, revision: number) => boolean;

  constructor(
    allowedImage: (url: string) => boolean,
    sendOwned: (node: UiNode, value: string | boolean, revision: number) => boolean = () => false,
  ) {
    this.#allowedImage = allowedImage;
    this.#sendOwned = sendOwned;
  }

  /** Live nodes, the surface itself not among them. */
  get size(): number {
    return this.#nodes.size - 1;
  }

  node(id: number): UiNode | undefined {
    return this.#nodes.get(id);
  }

  #drop(what: string): void {
    const n = this.dropped.get(what);
    if (n === undefined && this.dropped.size >= DROPPED_KINDS) what = 'other';
    this.dropped.set(what, (this.dropped.get(what) ?? 0) + 1);
  }

  #get(id: number): UiNode {
    const node = this.#nodes.get(id);
    if (!node || node === this.root) throw new WireError('tree', `no node ${id}`);
    return node;
  }

  #touch(node: UiNode, level: 1 | 2): void {
    if (node.dirty === 0) this.#dirty.push(node);
    if (node.dirty < level) node.dirty = level;
  }

  #place(parentId: number, beforeId: number): { parent: UiNode; before: UiNode | null } {
    const parent = this.#nodes.get(parentId);
    if (!parent) throw new WireError('tree', `no parent ${parentId}`);
    if (parent !== this.root && parent.tag === null) throw new WireError('tree', `${parentId} is a text`);
    if (beforeId === 0) return { parent, before: null };
    const before = this.#nodes.get(beforeId);
    if (!before || before.parent !== parent) throw new WireError('tree', `${beforeId} is not in ${parentId}`);
    return { parent, before };
  }

  #link(node: UiNode, parent: UiNode, before: UiNode | null): void {
    node.parent = parent;
    node.next = before;
    node.prev = before ? before.prev : parent.last;
    if (node.prev) node.prev.next = node;
    else parent.first = node;
    if (before) before.prev = node;
    else parent.last = node;
    this.#touch(parent, 2);
  }

  #unlink(node: UiNode): void {
    const parent = node.parent as UiNode;
    if (node.prev) node.prev.next = node.next;
    else parent.first = node.next;
    if (node.next) node.next.prev = node.prev;
    else parent.last = node.prev;
    node.prev = node.next = null;
    this.#touch(parent, 2);
  }

  #add(id: number, tag: string | null, parentId: number, beforeId: number): UiNode {
    if (id <= this.#lastId) throw new WireError('tree', `id ${id} is not new`);
    const { parent, before } = this.#place(parentId, beforeId);
    if (this.size >= LIMITS.nodes) throw new WireError('nodes', `over ${LIMITS.nodes}`);
    if (parent.depth >= LIMITS.depth) throw new WireError('depth', `over ${LIMITS.depth}`);
    const spec = tag === null ? undefined : tagSpec(tag);
    let drawn = parent.drawn;
    if (tag !== null && !spec) {
      if (drawn) this.#drop(`tag ${tag}`);
      drawn = false;
    } else if (drawn && !mayHold(parent.spec, tag)) {
      // Text where no text goes is the space between two tags, as a rule: nothing to say about it.
      if (tag !== null) this.#drop(`${tag} in ${parent.tag ?? 'the surface'}`);
      drawn = false;
    }
    const node = new UiNode(id, tag, spec, drawn, this.#sendOwned);
    node.depth = parent.depth + 1;
    this.#lastId = id;
    this.#nodes.set(id, node);
    if (node.owned) this.#owners.add(node.owned);
    this.#link(node, parent, before);
    this.#mayMove(node);
    return node;
  }

  /** Marks the layout to be measured again after this batch, unless `node` is a card's or inside one. */
  #mayMove(node: UiNode): void {
    if (this.#reordered) return;
    for (let at: UiNode | null = node; at; at = at.parent) if (at.tag === 'fp-card') return;
    this.#reordered = true;
  }

  element(id: number, tag: string, parent: number, before: number): void {
    this.#add(id, tag, parent, before);
  }

  text(id: number, text: string, parent: number, before: number): void {
    this.#write(this.#add(id, null, parent, before), text);
  }

  #write(node: UiNode, text: string): void {
    const clean = cleanText(text, LIMITS.stringUnits);
    this.#weigh(node, clean.length - node.units);
    node.setText(clean);
  }

  #weigh(node: UiNode, more: number): void {
    node.units += more;
    this.#units += more;
    if (this.#units > LIMITS.textUnits) throw new WireError('text', `over ${LIMITS.textUnits}`);
  }

  setText(id: number, text: string): void {
    const node = this.#get(id);
    if (node.tag !== null) throw new WireError('tree', `${id} is no text`);
    this.#write(node, text);
    this.#touch(node, 1);
    this.#mayMove(node);
  }

  prop(id: number, name: string, value: unknown): void {
    const node = this.#get(id);
    if (!node.spec) return;
    const spec = propSpec(node.spec, name);
    if (!spec) return this.#drop(`prop ${node.tag}.${name}`);
    // Which of the choices: the plugin's own word for one, never shown, and kept as `choices` keeps it.
    const choice = name === node.ownedName && 'choices' in node.spec.props && typeof value === 'string' && value.length <= 200;
    const good = choice ? value : coerce(spec, value, this.#allowedImage);
    if (good === undefined) this.#drop(`value of ${node.tag}.${name}`);
    this.#set(node, name, good);
  }

  unprop(id: number, name: string): void {
    const node = this.#get(id);
    if (node.spec && propSpec(node.spec, name)) this.#set(node, name, undefined);
  }

  #set(node: UiNode, name: string, value: PropValue | undefined): void {
    const units = unitsOf(value);
    if (name === node.ownedName) {
      this.#weigh(node, units - node.given);
      node.given = units;
      node.owned?.assign(typeof value === 'string' || typeof value === 'boolean' ? value : typeof node.owned.value === 'boolean' ? false : '');
      return;
    }
    this.#weigh(node, units - unitsOf(node.held(name)));
    node.setProp(name, value);
    this.#touch(node, 1);
    this.#mayMove(node);
  }

  move(id: number, beforeId: number): void {
    const node = this.#get(id);
    const { parent, before } = this.#place((node.parent as UiNode).id, beforeId);
    if (before === node || before === node.next) return;
    this.#unlink(node);
    this.#link(node, parent, before);
    if (node.tag !== 'fp-card') this.#reordered = true;
  }

  takeReordered(): boolean {
    const was = this.#reordered;
    this.#reordered = false;
    return was;
  }

  remove(id: number): void {
    const node = this.#get(id);
    this.#mayMove(node);
    this.#unlink(node);
    this.#free(node);
  }

  #free(node: UiNode): void {
    node.live = false;
    node.parent = null;
    this.#nodes.delete(node.id);
    this.#units -= node.units;
    if (node.owned) this.#owners.delete(node.owned);
    for (let n = node.first; n; n = n.next) this.#free(n);
  }

  listen(id: number, event: string, on: boolean): void {
    const node = this.#get(id);
    if (!node.spec) return;
    if (!Object.hasOwn(node.spec.events, event)) return this.#drop(`event ${node.tag}.${event}`);
    if (on) node.listens.add(event);
    else node.listens.delete(event);
    this.#touch(node, 1);
  }

  seen(id: number, revision: number): void {
    this.#get(id).owned?.saw(revision);
  }

  /** Sends every change of the viewer's that waits for the plugin. */
  flushOwned(): void {
    for (const owned of this.#owners) owned.flush();
  }

  /** The batch is whole: the components hear of it. */
  commit(): void {
    const dirty = this.#dirty;
    this.#dirty = [];
    for (const node of dirty) node.announce();
  }
}
