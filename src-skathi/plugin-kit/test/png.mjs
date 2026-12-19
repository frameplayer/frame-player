// PNGs made by their chunks, and the pictures an icon may and may not be: the kit's rule and the catalog's
// tools' are both held to this list (icon.test.mjs, plugins/tools/catalog.test.mjs).
import { deflateSync } from 'node:zlib';
import { crc32 } from '../lib/zip.mjs';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type, data = Buffer.alloc(0)) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, sum]);
}

/** A PNG of one colour; `before` and `after` are chunks either side of its pixels. */
export function png(width = 64, height = width, { colour = [34, 184, 201], before = [], after = [] } = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: width }, () => Buffer.from(colour))]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), ...before, chunk('IDAT', pixels), ...after, chunk('IEND')]);
}

/** A good picture of exactly `bytes` bytes. */
const ofSize = (bytes) => png(64, 64, { after: [chunk('tEXt', Buffer.alloc(bytes - png().length - 12, 0x61))] });

/** `[what it is, its bytes, null or what the refusal says]`. */
export const PICTURES = [
  ['the smallest', png(64), null],
  ['an ordinary one', png(128), null],
  ['the largest', png(512), null],
  ['32 KiB to the byte', ofSize(32768), null],
  ['one byte over', ofSize(32769), /is 33 KiB, and an icon is at most 32/],
  ['not square', png(128, 64), /is 128 by 64, and an icon is square/],
  ['too small', png(63), /is 63 by 63, and an icon is 64 to 512/],
  ['too large', png(513), /is 513 by 513, and an icon is 64 to 512/],
  ['animated', png(64, 64, { before: [chunk('acTL', Buffer.alloc(8))] }), /animated/],
  ['cut in its last chunk', png().subarray(0, -1), /cut short/],
  ['cut before its last chunk', png().subarray(0, -12), /cut short/],
  ['cut in its header', png().subarray(0, 20), /cut short/],
  ['a chunk longer than the file', Buffer.concat([png().subarray(0, 33), Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from('IDAT....')]), /cut short/],
  ['with something after its end', Buffer.concat([png(), Buffer.from('x')]), /something after its end/],
  ['a header that is not the first chunk', Buffer.concat([SIGNATURE, chunk('tEXt', Buffer.from('a')), png().subarray(8)]), /not a PNG/],
  ['a header of another length', Buffer.concat([SIGNATURE, chunk('IHDR', Buffer.alloc(12)), chunk('IEND')]), /not a PNG/],
  ['a header and an end alone', Buffer.concat([png().subarray(0, 33), chunk('IEND')]), /no picture in it/],
  ['no pixels in its chunk of them', Buffer.concat([png().subarray(0, 33), chunk('IDAT'), chunk('IEND')]), /no picture in it/],
  ['something in its end', Buffer.concat([png().subarray(0, -12), chunk('IEND', Buffer.from('x'))]), /something after its end/],
  ['a JPEG', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF'), Buffer.alloc(64)]), /not a PNG/],
  ['nothing', Buffer.alloc(0), /not a PNG/],
];
