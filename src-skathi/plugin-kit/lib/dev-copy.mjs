import { createHash } from 'node:crypto';

/**
 * The plugin `fp-plugin dev` builds: the author's own under an id and a name of its own, so that it stands in the
 * player beside the released one, with its own settings, stores, secrets and answers. Two plugins under one id the
 * player refuses, since what is kept for the one would be handed to the other.
 *
 * What a package says of itself is where the player looks for it (`app/src/lib/plugins/words.ts`): the words of
 * `manifest.name` and `section.<id>` in the viewer's language, else the manifest's text, which may be a key of
 * the locales too.
 */
const MARK = ' (Dev)';
/** As `manifest.mjs` takes them. */
const MAX_ID = 64;
const MAX_NAME = 60;
const MAX_TITLE = 40;
const MAX_TEXTS = 2000;

export function devId(id) {
  if (id.length + '.dev'.length <= MAX_ID) return `${id}.dev`;
  // One with no room for the suffix gives up its end, and eight digits of the whole keep it apart from another.
  const digest = createHash('sha256').update(id).digest('hex').slice(0, 8);
  return `${id.slice(0, MAX_ID - '-.dev'.length - digest.length).replace(/[.-]+$/, '')}-${digest}.dev`;
}

function marked(text, max) {
  // A locale's text may have lines, and the manifest's may not.
  // eslint-disable-next-line no-control-regex
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  return `${[...line].slice(0, max - MARK.length).join('').trimEnd()}${MARK}`;
}

const own = (texts, key) => (texts && Object.hasOwn(texts, key) ? texts[key] : undefined);

/** `manifest` and `locales` as the copy's; what was given is left as it was. */
export function devCopy(manifest, locales) {
  const copied = Object.fromEntries(Object.entries(locales).map(([lang, texts]) => [lang, { ...texts }]));
  const say = (key, text, max) => {
    for (const [lang, texts] of Object.entries(locales)) {
      // As the player looks: the key in the language, then in English, and only then the manifest's text as a key.
      // That text is the code's to show as well (`t()`), so its marked words go under the player's own key.
      const words = own(texts, key) ?? (own(locales.en, key) === undefined ? own(texts, text) : undefined);
      if (words === undefined) continue;
      // A full locale has no room for one more: the manifest's words stand in for it.
      if (Object.hasOwn(copied[lang], key) || Object.keys(copied[lang]).length < MAX_TEXTS) copied[lang][key] = marked(words, max);
    }
    const first = ['en', ...Object.keys(locales)].map((lang) => own(locales[lang], text)).find((words) => words !== undefined);
    return marked(first ?? text, max);
  };
  return {
    manifest: {
      ...manifest,
      id: devId(manifest.id),
      name: say('manifest.name', manifest.name, MAX_NAME),
      ...(manifest.sections ? { sections: manifest.sections.map((s) => ({ ...s, title: say(`section.${s.id}`, s.title, MAX_TITLE) })) } : {}),
    },
    locales: copied,
  };
}
