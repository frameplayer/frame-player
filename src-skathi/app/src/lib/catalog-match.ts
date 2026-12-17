/**
 * Which of the catalog's answers is the title somebody else named.
 *
 * The catalog is asked by words, and its answers come in the order of how well the words fit, which
 * is not the order of which film was meant: a remake stands over the original, a series over the
 * film it was made from. So a title named from outside the catalog (a plugin's list) is opened only
 * when an answer is that title by its own facts, the name and the year, and otherwise the viewer is
 * left with the answers to pick from. The first answer is never taken on trust.
 *
 * Pure.
 */

/** A title as something outside the catalog knows it. */
export interface NamedTitle {
  /** Its name in the viewer's language, or the only one known. */
  title: string;
  /** Its name where it was made; empty when that is the same or not known. */
  original: string;
  year: number | null;
  /** A film or a series, when the namer knows which. */
  kind: 'movie' | 'tv' | null;
}

/** What an answer of the catalog's is matched by. */
export interface Listed {
  kind: 'movie' | 'tv';
  title: string;
  original_title: string;
  year: number | null;
}

/**
 * A name as it is compared: letters and digits alone, in lower case, without accents, with `ё` as
 * `е`. "Amélie" is "amelie", "Се7ен" stays itself, and a colon or a dash between two parts of a
 * name does not tell two spellings of it apart.
 */
export function nameKey(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * The answer that is the named title, or null when none is.
 *
 * By name first: one of the answer's two names is one of the named title's two. Then by year,
 * where both sides have one: the same year, or one apart (a festival year against a release year);
 * further apart it is another film of the same name. Among those that pass, the same year goes
 * before a year apart, and a known year before an unknown one; the catalog's own order decides the
 * rest.
 */
export function matchNamed<T extends Listed>(items: readonly T[], named: NamedTitle): T | null {
  const wanted = new Set([nameKey(named.title), nameKey(named.original)].filter(Boolean));
  if (!wanted.size) return null;
  let best: T | null = null;
  let bestRank = Infinity;
  for (const item of items) {
    if (named.kind && item.kind !== named.kind) continue;
    if (!wanted.has(nameKey(item.title)) && !wanted.has(nameKey(item.original_title))) continue;
    let rank = item.year === null ? 2 : 0;
    if (named.year === null) {
      // Any year is as good as another, and better than none.
    } else if (item.year !== null) {
      const apart = Math.abs(item.year - named.year);
      if (apart > 1) continue;
      rank = apart;
    }
    if (rank < bestRank) {
      best = item;
      bestRank = rank;
    }
  }
  return best;
}
