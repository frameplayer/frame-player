// The catalog's index as the site publishes it (/plugins/index.json) and the player reads it
// (src-skathi/src/plugins/index.rs): every entry, by id, without the fields that are only the
// catalog's own bookkeeping. Pure, with no imports, because the site's build bundles it.

/**
 * Names the site publishes in `/plugins/` beside the plugins' pages (`/plugins/<id>`): an entry with one
 * of them as its id would have its page shadowed by the index, its signature, the pictures' folders or the
 * plugin documentation (`/plugins/docs` and its Markdown twin, site/src/plugin-docs.ts), or by the install
 * link of a plugin outside the catalog (`/plugins/install`, site/src/plugin-from.ts).
 */
export const RESERVED_IDS = ['index', 'index.json', 'index.json.sig', 'avatars', 'icons', 'screenshots', 'docs', 'docs.md', 'install'];

/**
 * Whether an id cannot have a page: one of those names, or one that ends as the page of another id does. The page
 * of `shelf` is the file `shelf.html` with its twin `shelf.md`, and its install page stands in the folder `shelf/`.
 */
export const isReserved = (id) => RESERVED_IDS.includes(id) || /\.(html|md)$/.test(id);

/**
 * The most bytes of index the player reads (`MAX_INDEX`, src-skathi/src/plugins/index.rs). A longer file is
 * refused whole, every entry with it, so the site does not build one; the tests hold the two to each other.
 */
export const MAX_INDEX_BYTES = 1 << 20;

/** Fields of an entry the player has no use for: the repository's own, and what only the plugin's page shows. */
const LOCAL = new Set(['$schema', 'listing', 'screenshots', 'contents']);

/**
 * The index's text. `sequence` only ever grows (the player refuses one lower than the last it took);
 * `generated` is an ISO time, for people. Throws for a text longer than `MAX_INDEX_BYTES`.
 */
export function indexOf(entries, sequence, generated) {
  const plugins = [...entries]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((entry) => {
      const listed = Object.fromEntries(Object.entries(entry).filter(([k]) => !LOCAL.has(k)));
      // Beside the index, where the site publishes `plugins/icons/<id>.png`: an entry says only its hash.
      if (listed.icon !== undefined) listed.icon = { path: `icons/${entry.id}.png`, hash: entry.icon };
      return listed;
    });
  const text = `${JSON.stringify({ format: 1, sequence, generated, plugins }, null, 1)}\n`;
  tooLong(new TextEncoder().encode(text).length);
  return text;
}

/** Throws for an index of `bytes` the player would refuse for its length. */
export function tooLong(bytes) {
  if (bytes > MAX_INDEX_BYTES) {
    throw new Error(`the catalog's index is ${bytes} bytes, more than the ${MAX_INDEX_BYTES} the player reads: it would refuse every entry`);
  }
}

/**
 * Above every `sequence` an earlier build could have signed, when it was the revision's committer time
 * in seconds (that reaches 2e9 in 2033): a player that took one of those still takes every index after.
 */
export const SEQUENCE_FLOOR = 2_000_000_000;

/**
 * How many revisions the site's branch has had up to the one checked out, along first parents (`git
 * rev-list --count --first-parent HEAD`), or null when git cannot say — no git, or a shallow checkout,
 * whose count is only its own depth. `git` runs git with the given arguments and returns what it
 * printed, or throws.
 */
export function revisionsOf(git) {
  try {
    if (git(['rev-parse', '--is-shallow-repository']).trim() !== 'false') return null;
    return git(['rev-list', '--count', '--first-parent', 'HEAD']);
  } catch {
    return null;
  }
}

/**
 * The index's `sequence`: `SEQUENCE_FLOOR` plus the revision's place on the site's branch
 * (`revisionsOf`). Each revision that reaches the branch is the first parent of the next, so the next
 * always counts one more — which a committer time does not promise: git lets a child carry an earlier
 * time than its parent, and the player would refuse that index. A re-run of an older revision's build
 * keeps that revision's lower count, so the players that took a later one refuse it rather than take
 * an index that puts a withdrawn entry back: a rollback is a commit that reverts, never a re-run. This
 * holds while the branch is never rewritten and the index is signed only from it. Without git (a local
 * build, never signed) it is the build's time; in CI that is an error.
 */
export function sequenceOf(revisions, { ci, now }) {
  const count = Number(String(revisions ?? '').trim());
  if (revisions != null && Number.isSafeInteger(count) && count > 0) return SEQUENCE_FLOOR + count;
  if (ci) throw new Error("the catalog's index needs the revision's place on its branch, and git did not give it (a shallow checkout cannot)");
  return Math.floor(now / 1000);
}
