/**
 * The languages a viewer can ask for in a file, which are not the interface's: those OpenSubtitles
 * serves and rips are tagged with. Another one can still be typed into mpv.conf.
 *
 * Each is named in itself: someone hunting for Polish subtitles looks for "Polski". That also keeps
 * the list out of the dictionaries. The 639-2 codes are here because a container carries whatever
 * its muxer wrote (`ger`, `deu`) and mpv matches `--alang` against that tag.
 */

export interface Language {
  /// ISO 639-1, the code mpv and OpenSubtitles both prefer.
  code: string;
  name: string;
  /// ISO 639-2 spellings a container might carry, both the B and T variants where they differ
  /// (ger/deu, fre/fra).
  iso2?: string[];
}

export const LANGUAGES: Language[] = [
  { code: 'ar', name: 'العربية', iso2: ['ara'] },
  { code: 'az', name: 'Azərbaycan', iso2: ['aze'] },
  { code: 'be', name: 'Беларуская', iso2: ['bel'] },
  { code: 'bg', name: 'Български', iso2: ['bul'] },
  { code: 'bn', name: 'বাংলা', iso2: ['ben'] },
  { code: 'bs', name: 'Bosanski', iso2: ['bos'] },
  { code: 'ca', name: 'Català', iso2: ['cat'] },
  { code: 'cs', name: 'Čeština', iso2: ['ces', 'cze'] },
  { code: 'da', name: 'Dansk', iso2: ['dan'] },
  { code: 'de', name: 'Deutsch', iso2: ['deu', 'ger'] },
  { code: 'el', name: 'Ελληνικά', iso2: ['ell', 'gre'] },
  { code: 'en', name: 'English', iso2: ['eng'] },
  { code: 'eo', name: 'Esperanto', iso2: ['epo'] },
  { code: 'es', name: 'Español', iso2: ['spa'] },
  { code: 'et', name: 'Eesti', iso2: ['est'] },
  { code: 'eu', name: 'Euskara', iso2: ['eus', 'baq'] },
  { code: 'fa', name: 'فارسی', iso2: ['fas', 'per'] },
  { code: 'fi', name: 'Suomi', iso2: ['fin'] },
  { code: 'fr', name: 'Français', iso2: ['fra', 'fre'] },
  { code: 'gl', name: 'Galego', iso2: ['glg'] },
  { code: 'he', name: 'עברית', iso2: ['heb'] },
  { code: 'hi', name: 'हिन्दी', iso2: ['hin'] },
  { code: 'hr', name: 'Hrvatski', iso2: ['hrv'] },
  { code: 'hu', name: 'Magyar', iso2: ['hun'] },
  { code: 'hy', name: 'Հայերեն', iso2: ['hye', 'arm'] },
  { code: 'id', name: 'Bahasa Indonesia', iso2: ['ind'] },
  { code: 'is', name: 'Íslenska', iso2: ['isl', 'ice'] },
  { code: 'it', name: 'Italiano', iso2: ['ita'] },
  { code: 'ja', name: '日本語', iso2: ['jpn'] },
  { code: 'ka', name: 'ქართული', iso2: ['kat', 'geo'] },
  { code: 'kk', name: 'Қазақша', iso2: ['kaz'] },
  { code: 'km', name: 'ភាសាខ្មែរ', iso2: ['khm'] },
  { code: 'ko', name: '한국어', iso2: ['kor'] },
  { code: 'ky', name: 'Кыргызча', iso2: ['kir'] },
  { code: 'lt', name: 'Lietuvių', iso2: ['lit'] },
  { code: 'lv', name: 'Latviešu', iso2: ['lav'] },
  { code: 'mk', name: 'Македонски', iso2: ['mkd', 'mac'] },
  { code: 'ml', name: 'മലയാളം', iso2: ['mal'] },
  { code: 'ms', name: 'Bahasa Melayu', iso2: ['msa', 'may'] },
  { code: 'nl', name: 'Nederlands', iso2: ['nld', 'dut'] },
  { code: 'no', name: 'Norsk', iso2: ['nor', 'nob'] },
  { code: 'pl', name: 'Polski', iso2: ['pol'] },
  { code: 'pt', name: 'Português', iso2: ['por'] },
  { code: 'pt-br', name: 'Português (Brasil)', iso2: ['pob'] },
  { code: 'ro', name: 'Română', iso2: ['ron', 'rum'] },
  { code: 'ru', name: 'Русский', iso2: ['rus'] },
  { code: 'si', name: 'සිංහල', iso2: ['sin'] },
  { code: 'sk', name: 'Slovenčina', iso2: ['slk', 'slo'] },
  { code: 'sl', name: 'Slovenščina', iso2: ['slv'] },
  { code: 'sq', name: 'Shqip', iso2: ['sqi', 'alb'] },
  { code: 'sr', name: 'Српски', iso2: ['srp'] },
  { code: 'sv', name: 'Svenska', iso2: ['swe'] },
  { code: 'ta', name: 'தமிழ்', iso2: ['tam'] },
  { code: 'te', name: 'తెలుగు', iso2: ['tel'] },
  { code: 'th', name: 'ไทย', iso2: ['tha'] },
  { code: 'tl', name: 'Tagalog', iso2: ['tgl'] },
  { code: 'tr', name: 'Türkçe', iso2: ['tur'] },
  { code: 'uk', name: 'Українська', iso2: ['ukr'] },
  { code: 'ur', name: 'اردو', iso2: ['urd'] },
  { code: 'uz', name: 'Oʻzbekcha', iso2: ['uzb'] },
  { code: 'vi', name: 'Tiếng Việt', iso2: ['vie'] },
  { code: 'zh', name: '中文', iso2: ['zho', 'chi'] },
];

const BY_CODE = new Map(LANGUAGES.map((l) => [l.code, l]));

/**
 * ISO 639-2 → 639-1, from the table above. For the remembered track, where `jpn` and `ja` have to
 * compare equal.
 */
export const LANG_ALIASES: Record<string, string> = Object.fromEntries(
  LANGUAGES.flatMap((l) => (l.iso2 ?? []).map((code) => [code, l.code])),
);

/// The language named in itself, or the raw tag when it is not one we know.
export function languageName(code: string): string {
  return BY_CODE.get(code.toLowerCase())?.name ?? code;
}

/**
 * Where OpenSubtitles spells a language differently: it splits `zh`, `pt` and `az` by script or
 * region and answers the bare code with nothing. Chinese is both scripts, for its viewer reads
 * either; Portuguese is Portugal's, since Brazil's has its own row.
 */
const OPENSUBTITLES_CODES: Record<string, string> = {
  zh: 'zh-cn,zh-tw',
  pt: 'pt-pt',
  az: 'az-az',
};

/** A subtitle-search language as OpenSubtitles' `languages=` wants it. */
export function openSubtitlesLanguages(code: string): string {
  return OPENSUBTITLES_CODES[code] ?? code;
}

/**
 * A preference list as mpv wants it. The spellings of one language stay adjacent: `--alang` is an
 * ordered priority list, and grouped otherwise an `eng` track would beat a `rus` one.
 */
export function mpvLangValue(codes: string[]): string {
  return codes
    .flatMap((code) => {
      const lang = BY_CODE.get(code);
      return lang ? [lang.code, ...(lang.iso2 ?? [])] : [code];
    })
    .join(',');
}

/**
 * Read a stored `alang`/`slang` line back into a list of languages. The line may be the user's own:
 * entries may be 639-2, repeat, or be unknown, and unknown codes are kept, or what the player
 * selects would change.
 */
export function parseLangList(value: string | null): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (const raw of value.split(',')) {
    const tag = raw.trim().toLowerCase();
    if (!tag) continue;
    const code = BY_CODE.has(tag) ? tag : (LANG_ALIASES[tag] ?? tag);
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * Languages matching what has been typed, by their own names and by the codes. An exact code first,
 * then a name that starts with it, then the rest: `ru` must not find Romanian first through its
 * `rum`.
 */
export function searchLanguages(query: string, exclude: string[] = []): Language[] {
  const q = query.trim().toLowerCase();
  const rank = (l: Language): number => {
    if (l.code === q || (l.iso2 ?? []).includes(q)) return 0;
    if (l.name.toLowerCase().startsWith(q)) return 1;
    return 2;
  };
  return LANGUAGES.filter((l) => {
    if (exclude.includes(l.code)) return false;
    if (!q) return true;
    return (
      l.name.toLowerCase().includes(q) ||
      l.code.startsWith(q) ||
      (l.iso2 ?? []).some((c) => c.startsWith(q))
    );
  }).sort((a, b) => rank(a) - rank(b));
}
