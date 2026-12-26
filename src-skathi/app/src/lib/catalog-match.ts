/**
 * Which of the catalog's answers is the title somebody else named. The catalog orders its answers
 * by how well the words fit, which puts a remake over the original. So a title named from outside
 * (a plugin's list) is opened only when an answer is that title by its name and year, and otherwise
 * the viewer picks. The first answer is never taken on trust. Pure.
 */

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
 * `е`.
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
 * The answer that is the named title, or null when none is. By name first: one of the answer's two
 * names is one of the named title's two. Then by year, where both sides have one: the same, or one
 * apart (a festival year against a release year). Among those that pass, the closer year goes first
 * and an unknown one last; the catalog's own order decides the rest.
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
