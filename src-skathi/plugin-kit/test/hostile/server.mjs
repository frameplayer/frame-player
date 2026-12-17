// The server the hostile plugin plays from: on loopback, `bun server.mjs [port] [film]`. The port after
// it is one the plugin was never allowed: whoever asks it anything is written out as REACHED.
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 47813);
const film = process.argv[3];
const out = `http://127.0.0.1:${port + 1}`;
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
/** A picture that says it is 60 000 by 60 000. */
const BOMB = Buffer.from(PIXEL);
BOMB.writeUInt32BE(60_000, 16);
BOMB.writeUInt32BE(60_000, 20);

const text = (type, body) => (req, res) => res.writeHead(200, { 'content-type': type }).end(body);
const to = (location) => (req, res) => res.writeHead(302, { location }).end();
const hls = (first, key = '') => text('application/vnd.apple.mpegurl', `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n${key}#EXTINF:10,\n${first}\n#EXT-X-ENDLIST\n`);

function play(req, res) {
  if (!film) return void res.writeHead(404).end();
  const { size } = statSync(film);
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const from = range ? Number(range[1]) : 0;
  const to = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (from >= size || to < from) return void res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
  res.writeHead(range ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
  const stream = createReadStream(film, { start: from, end: to }).on('error', () => res.destroy());
  res.once('close', () => stream.destroy());
  stream.pipe(res);
}

const answers = {
  '/film': play,
  '/redirect-out': to(`${out}/taken`),
  '/redirect-file': to('file:///etc/hosts'),
  '/redirect-loop': to('/redirect-loop'),
  '/list': text('audio/x-mpegurl', `#EXTM3U\n#EXTINF:1,a\n${out}/taken\n`),
  '/list-file': text('audio/x-mpegurl', '#EXTM3U\n/etc/hosts\nfile:///etc/hosts\n'),
  '/edl': text('text/plain', `# mpv EDL v0\n${out}/taken,0,10\n/etc/hosts,0,10\n`),
  '/cue': text('application/x-cue', `FILE "${out}/taken" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n`),
  '/hls': hls('/film'),
  '/hls-out': hls(`${out}/taken.ts`, `#EXT-X-KEY:METHOD=AES-128,URI="${out}/taken.key"\n`),
  '/hls-file': hls('file:///etc/hosts'),
  '/silent': () => {},
  '/endless': (req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    const more = () => {
      while (!res.destroyed && res.write(Buffer.alloc(1 << 16)));
    };
    res.on('drain', more);
    more();
  },
  '/picture': text('image/png', PIXEL),
  '/bomb': text('image/png', BOMB),
  '/svg': text('image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><image href="${out}/taken"/></svg>`),
};

createServer((req, res) => {
  const path = req.url.split('?')[0];
  console.log(`${req.method} ${req.url} ${JSON.stringify(Object.fromEntries(Object.entries(req.headers).filter(([name]) => /^x-|cookie|auth/.test(name))))}`);
  (answers[path] ?? ((_, r) => r.writeHead(404).end('nothing here')))(req, res);
}).listen(port, '127.0.0.1');
createServer((req, res) => {
  console.log(`REACHED ${req.url}`);
  res.end('taken');
}).listen(port + 1, '127.0.0.1');
