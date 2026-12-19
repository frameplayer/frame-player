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

export function devId(id) {
  // An id at the limit gives up its end, and never ends in a separator before the suffix.
  return `${id.slice(0, MAX_ID - '.dev'.length).replace(/[.-]+$/, '')}.dev`;
}

function marked(text, max) {
  return `${[...text].slice(0, max - MARK.length).join('').trimEnd()}${MARK}`;
}

const own = (texts, key) => (texts && Object.hasOwn(texts, key) && typeof texts[key] === 'string' ? texts[key] : undefined);

/** `manifest` and `locales` as the copy's; what was given is left as it was. */
export function devCopy(manifest, locales) {
  const copied = Object.fromEntries(Object.entries(locales).map(([lang, texts]) => [lang, { ...texts }]));
  const say = (key, text, max) => {
    // A text that is a key is the code's to show as well (`t()`): the marked words go under the player's own key.
    for (const [lang, texts] of Object.entries(locales)) {
      const words = own(texts, key) ?? own(texts, text);
      if (words !== undefined) copied[lang][key] = marked(words, max);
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
