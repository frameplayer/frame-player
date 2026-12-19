// What a screenshot of a listed plugin may be: a still WebP, JPEG or PNG of a computer's shape, small enough for
// the repository. Read from its header and held to its end, with no decoder: CI installs nothing to judge an
// entry, and the site's build, which makes the sizes it serves, decodes each one whole.

/** The most screenshots an entry names (`maxItems` of the schema), and the most bytes of one. */
export const MAX_SCREENSHOTS = 5;
export const MAX_SCREENSHOT = 600 * 1024;
const WIDTH = [800, 3840];
const HEIGHT = [450, 2400];

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const KIND = { webp: 'WebP', jpg: 'JPEG', png: 'PNG' };

function pngSize(b) {
  if (b.length < 33 || !b.subarray(0, 8).equals(PNG) || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  let drawn = false;
  for (let at = 8; at + 12 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const type = b.toString('latin1', at + 4, at + 8);
    if (type === 'acTL') return 'animated';
    if (type === 'IDAT') drawn = true;
    if (type === 'IEND') return drawn && at + 12 === b.length ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
  }
  return null;
}

/** The first frame header (SOF), whichever coding it says; C4, C8 and CC are tables, not frames. */
function jpegSize(b) {
  // From its first marker to its last: one cut short has no end.
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8 || b.readUInt16BE(b.length - 2) !== 0xffd9) return null;
  for (let at = 2; at + 9 <= b.length && b[at] === 0xff; ) {
    const marker = b[at + 1];
    // Any number of 0xff may stand before a marker.
    if (marker === 0xff) at += 1;
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)];
    else at += 2 + b.readUInt16BE(at + 2);
  }
  return null;
}

function webpSize(b) {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  // The length it says is the length it has, an odd one filled up to even.
  if (Math.ceil(b.readUInt32LE(4) / 2) * 2 + 8 !== b.length) return null;
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return b[20] & 2 ? 'animated' : [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  if (kind === 'VP8L' && b[20] === 0x2f) {
    const bits = b.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  return null;
}

/** What is wrong with a picture as the screenshot `file`, said after its name ("is …"), or null. */
export function screenshotProblem(file, bytes) {
  const ext = file.slice(file.lastIndexOf('.') + 1);
  if (bytes.length > MAX_SCREENSHOT) return `is ${Math.ceil(bytes.length / 1024)} KiB, and a screenshot is at most ${MAX_SCREENSHOT / 1024}`;
  const size = { webp: webpSize, jpg: jpegSize, png: pngSize }[ext]?.(bytes) ?? null;
  if (size === null) return `is not a whole ${KIND[ext] ?? 'picture'}`;
  if (size === 'animated') return 'is animated, and a screenshot is a still picture';
  const [w, h] = size;
  if (w < WIDTH[0] || w > WIDTH[1] || h < HEIGHT[0] || h > HEIGHT[1]) return `is ${w} by ${h}, and a screenshot is ${WIDTH.join(' to ')} pixels wide and ${HEIGHT.join(' to ')} high`;
  if (w <= h) return `is ${w} by ${h}, and a screenshot is wider than it is high`;
  return null;
}
