// A stack from the player's log, said in the author's own files. The player runs `main.js`, which is one file,
// and writes its lines (`plugin:7561:39`); the build leaves `main.js.map` beside it.
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** The numbers of one segment of a source map. */
function numbers(text) {
  const out = [];
  let value = 0;
  let shift = 0;
  for (const c of text) {
    const digit = DIGITS.indexOf(c);
    value += (digit & 31) << shift;
    if (digit & 32) shift += 5;
    else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1);
      value = shift = 0;
    }
  }
  return out;
}

/** `(line, column)` of `main.js`, both from 1, to `{ source, line, column }`, or `null`. */
export function reader(map) {
  const { sources, mappings } = JSON.parse(map);
  let [source, line, column] = [0, 0, 0];
  const lines = mappings.split(';').map((row) => {
    let at = 0;
    return row.split(',').filter(Boolean).map((segment) => {
      const n = numbers(segment);
      at += n[0];
      if (n.length < 4) return { at, source: -1 };
      source += n[1];
      line += n[2];
      column += n[3];
      return { at, source, line, column };
    });
  });
  return (row, col) => {
    const found = lines[row - 1]?.findLast((s) => s.at <= col - 1);
    return found && found.source >= 0 ? { source: sources[found.source], line: found.line + 1, column: found.column + 1 } : null;
  };
}

/** The text with every `plugin:line:column` in it replaced. */
export function trace(text, map) {
  const find = reader(map);
  return text.replace(/\bplugin:(\d+):(\d+)/g, (whole, line, column) => {
    const at = find(+line, +column);
    return at ? `${at.source}:${at.line}:${at.column}` : whole;
  });
}
