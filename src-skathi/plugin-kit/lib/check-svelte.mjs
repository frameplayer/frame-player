// What Svelte's compiler would let through and the player would not draw: a tag, a prop, an event or a
// child the interface does not have, a class, a style, an action. Found while building, with the place.
//
// The compiler itself refuses `bind:` on a tag, `transition:`, `animate:`, `on:`, `{@html}`,
// `<svelte:window>`, `<svelte:document>`, `<svelte:body>` and `<svelte:head>`. `EXPLAINED` says why, and what to write instead.
import { GLYPH, SCHEMA } from '../generated/schema.js';

const HTML = {
  div: 'fp-stack', section: 'fp-stack', main: 'fp-stack', article: 'fp-stack', ul: 'fp-list', ol: 'fp-list', li: 'fp-card',
  span: 'fp-text', p: 'fp-text', b: 'fp-text strong', strong: 'fp-text strong', small: 'fp-text size="s"',
  h1: 'fp-heading level={1}', h2: 'fp-heading', h3: 'fp-heading level={3}', button: 'fp-button', a: 'fp-button', input: 'fp-input',
  textarea: 'fp-input', select: 'fp-select', img: 'fp-image', hr: 'fp-divider', form: 'fp-form', progress: 'fp-progress', label: 'the label prop of the field',
  code: 'fp-code', kbd: 'fp-code',
};

export const EXPLAINED = [
  [/`bind:`/, 'A field keeps its own text in the player. Write `value={text} oninput={(e) => (text = e.value)}`. (`bind:` on your own components works.)'],
  [/`(transition|in|out|animate):`/, 'The player moves things itself; a plugin has no animations.'],
  [/`on:`/, 'Write the event as a prop: `onpress={…}`.'],
  [/`@html`/, 'There is no HTML. Take the text out of it and put it in <fp-text>.'],
  [/`<svelte:(window|document|body|head)>`/, 'There is no page around a plugin, so there is nothing to listen to or write in.'],
];

/** A letter or two off: what was probably meant. */
function near(word, words) {
  let best = null;
  let least = Math.max(2, Math.floor(word.length / 3)) + 1;
  for (const w of words) {
    const row = Array.from({ length: w.length + 1 }, (_, i) => i);
    for (let i = 1; i <= word.length; i++) {
      let diagonal = row[0];
      row[0] = i;
      for (let j = 1; j <= w.length; j++) {
        const above = row[j];
        row[j] = Math.min(above + 1, row[j - 1] + 1, diagonal + (word[i - 1] === w[j - 1] ? 0 : 1));
        diagonal = above;
      }
    }
    if (row[w.length] < least) {
      least = row[w.length];
      best = w;
    }
  }
  return best;
}

const meant = (word, words) => {
  const w = near(word, words);
  return w ? ` Did you mean \`${w}\`?` : '';
};

/** The value written out in the source, or `undefined` when it is worked out. */
function literal(value) {
  if (value === true) return true;
  if (Array.isArray(value)) return value.every((v) => v.type === 'Text') ? value.map((v) => v.data).join('') : undefined;
  const e = value?.expression;
  if (e?.type === 'Literal') return e.value;
  if (e?.type === 'UnaryExpression' && e.operator === '-' && e.argument.type === 'Literal') return -e.argument.value;
  return undefined;
}

function valueProblem(spec, v) {
  switch (spec.type) {
    case 'enum':
      return spec.of.includes(v) ? null : `must be one of ${spec.of.map((o) => `"${o}"`).join(', ')}`;
    case 'number':
      if (typeof v !== 'number') return `is a number: write {${Number.isFinite(Number(v)) && v !== true && v !== '' ? v : 1}}`;
      if (spec.int && !Number.isInteger(v)) return 'is a whole number';
      return v < spec.min || v > spec.max ? `must be from ${spec.min} to ${spec.max}` : null;
    case 'bool':
      return typeof v === 'boolean' ? null : 'is true or false: write the name alone, or {…}';
    case 'string':
      if (v === true) return 'needs a text';
      if (typeof v === 'string' && spec.line && /[\t\n\v\f\r\u0085\u2028\u2029]/.test(v)) return 'is one line: it has a line break or a tab';
      return typeof v === 'string' && v.length > spec.max ? `is longer than ${spec.max} characters` : null;
    case 'choices':
    case 'images':
    case 'marks':
    case 'facts':
    case 'actions':
    case 'menu':
      return 'is a list: write {[…]}';
    case 'any':
      // A tag that is known only when it runs: a bare name may be any tag's flag, and the player checks the rest.
      return null;
    case 'glyph':
      return typeof v === 'string' && v.length <= GLYPH.max && new RegExp(GLYPH.pattern).test(v) ? null : 'must be the path data of a line drawing in a 24 by 24 box, beginning with M';
    default:
      return v === true ? 'needs an address' : null;
  }
}

/** Problems of one component, `{ message, start }`, from its syntax tree (`parse(source, { modern: true })`). */
export function checkSvelte(ast) {
  const problems = [];
  const say = (node, message) => problems.push({ message, start: node.name_loc?.start?.character ?? node.start ?? 0 });
  if (ast.css) say(ast.css, 'There are no styles in a plugin: the player draws every tag in the viewer’s theme. Take <style> out.');

  function attributes(node, spec) {
    const given = new Set();
    let spread = false;
    for (const a of node.attributes) {
      if (a.type === 'SpreadAttribute') spread = true;
      else if (a.type === 'UseDirective' || a.type === 'AttachTag') {
        say(a, `${a.type === 'UseDirective' ? `\`use:${a.name}\`` : '`{@attach}`'} is given an element, and a plugin has none: the tag is drawn in the player.`);
      } else if (a.type === 'ClassDirective' || a.type === 'StyleDirective' || (a.type === 'Attribute' && (a.name === 'class' || a.name === 'style'))) {
        say(a, `There is no \`${a.type === 'Attribute' ? a.name : a.type === 'ClassDirective' ? 'class:' : 'style:'}\`: the look is the player’s. The props of <${node.name}> say what can be chosen.`);
      } else if (a.type === 'Attribute') {
        given.add(a.name);
        if (a.name.startsWith('on')) {
          if (!Object.hasOwn(spec.events, a.name.slice(2))) {
            const all = Object.keys(spec.events).map((e) => `on${e}`);
            const hint = a.name === 'onclick' && spec.events.press ? ' Did you mean `onpress`?' : meant(a.name, all);
            say(a, `<${node.name}> has no event \`${a.name}\`.${hint}${!hint && all.length ? ` It has: ${all.join(', ')}.` : ''}`);
          }
          continue;
        }
        const prop = Object.hasOwn(spec.props, a.name) ? spec.props[a.name] : null;
        if (!prop) {
          const all = Object.keys(spec.props);
          const hint = meant(a.name, all);
          say(a, `<${node.name}> has no prop \`${a.name}\`.${hint}${!hint && all.length ? ` It has: ${all.join(', ')}.` : ''}`);
          continue;
        }
        const v = literal(a.value);
        const problem = v === undefined || v === null ? null : valueProblem(prop, v);
        if (problem) say(a, `\`${a.name}\` of <${node.name}> ${problem}.`);
      }
    }
    if (spread) return;
    for (const [name, prop] of Object.entries(spec.props)) {
      if (prop.required && !given.has(name)) say(node, `<${node.name}> needs \`${name}\`.`);
    }
  }

  /** `parent`: the tag these stand in, or null where that is the caller's (a component, a snippet). */
  function walk(fragment, parent) {
    const spec = parent && SCHEMA[parent];
    for (const node of fragment?.nodes ?? []) {
      if (node.type === 'Text' || node.type === 'ExpressionTag') {
        if (node.type === 'Text' && node.data.trim() === '') continue;
        if ((spec && spec.children !== 'text') || parent === '') {
          const text = node.type === 'Text' ? ` ("${node.data.trim().slice(0, 30)}")` : '';
          say(node, `Text${text} does not stand ${parent ? `in <${parent}>` : 'by itself'}: put it in <fp-text>.`);
        }
        continue;
      }
      if (node.type === 'RegularElement') {
        const own = Object.hasOwn(SCHEMA, node.name) ? SCHEMA[node.name] : null;
        if (!own) {
          const instead = Object.hasOwn(HTML, node.name) ? ` Use ${HTML[node.name].startsWith('fp-') ? `<${HTML[node.name]}>` : HTML[node.name]}.` : meant(node.name, Object.keys(SCHEMA));
          say(node, `There is no <${node.name}>.${instead}`);
        } else {
          attributes(node, own);
          if (spec && spec.children !== 'any' && !(Array.isArray(spec.children) && spec.children.includes(node.name))) {
            const holds = spec.children === 'text' ? 'holds text alone' : spec.children === 'none' ? 'holds nothing' : `holds ${spec.children.map((c) => `<${c}>`).join(', ')} alone`;
            say(node, `<${node.name}> does not stand in <${parent}>, which ${holds}.`);
          } else if (node.name === 'fp-card' && (parent === '' || spec?.children === 'any')) {
            say(node, '<fp-card> stands in <fp-shelf>, <fp-grid> or <fp-list>, which know its size.');
          }
        }
        walk(node.fragment, own ? node.name : null);
        continue;
      }
      if (node.type === 'SvelteElement') attributes(node, { props: {}, events: {}, ...anySpec });
      // A block is where it stands; what a component or a snippet holds is put where they say.
      const through = ['IfBlock', 'EachBlock', 'AwaitBlock', 'KeyBlock', 'SvelteBoundary'].includes(node.type) ? parent : null;
      for (const part of ['fragment', 'body', 'fallback', 'consequent', 'alternate', 'pending', 'then', 'catch']) {
        if (node[part]?.nodes) walk(node[part], through);
      }
    }
  }
  walk(ast.fragment, null);
  return problems;
}

// `<svelte:element this={tag}>`: any tag's props, checked by the player when it arrives.
const anySpec = {
  props: Object.assign({}, ...Object.values(SCHEMA).map((t) => Object.fromEntries(Object.entries(t.props).map(([k, p]) => [k, { ...p, type: 'any', required: false }])))),
  events: Object.assign({}, ...Object.values(SCHEMA).map((t) => t.events)),
};

/** Every `t('key')` written out in a source, for the check against the locale files. */
export function textKeys(source) {
  const keys = new Set();
  for (const m of source.matchAll(/(?<![\w$.])t\(\s*(['"`])([A-Za-z0-9._-]+)\1\s*[,)]/g)) keys.add(m[2]);
  return keys;
}
