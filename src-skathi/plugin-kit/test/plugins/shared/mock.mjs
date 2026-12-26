// What both test plugins' servers are made of: JSON over HTTP on this computer alone, and pictures drawn here.
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { deflateSync, crc32 } from 'node:zlib';

const ADJECTIVES = ['Quiet', 'Last', 'Northern', 'Paper', 'Distant', 'Second', 'Hollow', 'Silver', 'Long', 'Early'];
const NOUNS = ['Harbor', 'Winter', 'Letters', 'Orchard', 'Station', 'Garden', 'Signal', 'River', 'Parade', 'Lantern'];
const GENRES = ['Drama', 'Comedy', 'Mystery', 'Adventure', 'Documentary'];

/** Film number `n`: the same each time. */
export function film(n) {
  const name = `${ADJECTIVES[n % 10]} ${NOUNS[Math.floor(n / 10) % 10]}`;
  return {
    id: `f${n}`,
    title: n < 100 ? name : `${name} ${Math.floor(n / 100) + 1}`,
    year: 1920 + (n * 7) % 60,
    minutes: 60 + (n * 13) % 80,
    genre: GENRES[n % GENRES.length],
    about: `A story about a ${name.toLowerCase()}, told in ${1 + (n % 4)} parts. It was found again in an attic, and it is whole.`,
  };
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A PNG of two colors worked out from `seed`. */
export function picture(seed, width, height) {
  const a = [(seed * 67) % 160 + 40, (seed * 31) % 120 + 40, (seed * 101) % 160 + 60];
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      const near = (x - width / 2) ** 2 + (y - height * 0.4) ** 2 < (width / 4 + (seed % 7) * 3) ** 2;
      for (let c = 0; c < 3; c++) raw[at + c] = Math.round(a[(c + (near ? 1 : 0)) % 3] * (near ? 1.25 : 1 - (y / height) * 0.6));
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** A file as a player reads it, in the parts it asks for. */
function send(req, res, file) {
  const { size } = statSync(file);
  const asked = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const from = asked ? +asked[1] : 0;
  const to = asked?.[2] ? Math.min(+asked[2], size - 1) : size - 1;
  if (from >= size || to < from) return res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
  res.writeHead(asked ? 206 : 200, { 'accept-ranges': 'bytes', 'content-type': 'video/mp4', 'content-length': to - from + 1, ...(asked ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
  if (req.method === 'HEAD') return res.end();
  // A player that seeks or stops closes the response early, and `pipe` would leave the file open.
  const stream = createReadStream(file, { start: from, end: to }).on('error', () => res.destroy());
  res.once('close', () => stream.destroy());
  stream.pipe(res);
}

/** `answer(request)` gives `{ status?, json?, text?, png?, file?, headers? }` or `null` for 404. `delay`: milliseconds before each. */
export function serve(port, answer, { delay = 0 } = {}) {
  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error(`mock server: ${req.method} ${req.url}: ${e?.message ?? e}`);
      if (res.headersSent) res.destroy();
      else res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'the mock server failed' }));
    });
  });
  const handle = async (req, res) => {
    let body = '';
    for await (const part of req) if ((body += part).length > 65_536) return void req.destroy();
    const url = new URL(req.url, 'http://localhost');
    let json = null;
    try {
      json = body ? JSON.parse(body) : null;
    } catch {
      // An empty body to the handler.
    }
    if (delay) await new Promise((done) => setTimeout(done, delay));
    const a = answer({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, json }) ?? { status: 404, json: { error: 'not found' } };
    if (a.file) return send(req, res, a.file);
    res.writeHead(a.status ?? 200, { 'content-type': a.png ? 'image/png' : a.text ? 'text/plain; charset=utf-8' : 'application/json', ...(a.png ? { 'cache-control': 'max-age=3600' } : {}), ...a.headers });
    res.end(a.png ?? a.text ?? JSON.stringify(a.json ?? {}));
  };
  return new Promise((done) => server.listen(port, '127.0.0.1', () => done(server)));
}
