// An archive of old films, pretended: `node server.mjs [port] [film.mp4]`, every film being the file given. The viewer's list is kept by a cookie.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { film, picture, serve } from '../shared/mock.mjs';

const FILMS = Array.from({ length: 2000 }, (_, n) => film(n));

export function start(port = 47812, { stream = null, ...options } = {}) {
  /** Films kept by a visitor, by the id in their cookie. */
  const lists = new Map();
  const card = (f) => ({ ...f, art: `/art/${f.id}.png` });

  return serve(port, ({ method, path, query, headers }) => {
    const art = /^\/art\/f(\d+)\.png$/.exec(path);
    if (art) return { png: picture(+art[1], 180, 270) };

    if (stream && path.startsWith('/stream/')) return { file: stream };

    const visitor = /(?:^|; )visitor=([\w-]+)/.exec(headers.cookie ?? '')?.[1];
    if (path === '/films') {
      const words = (query.get('q') ?? '').toLowerCase();
      const genre = query.get('genre') ?? '';
      const found = FILMS.filter((f) => f.title.toLowerCase().includes(words) && (!genre || f.genre === genre));
      const from = +(query.get('from') ?? 0);
      const count = Math.min(500, +(query.get('count') ?? 60));
      return { json: { total: found.length, films: found.slice(from, from + count).map(card) } };
    }
    const one = /^\/films\/(f\d+)$/.exec(path);
    if (one) {
      const found = FILMS.find((f) => f.id === one[1]);
      return found ? { json: card(found) } : null;
    }
    if (path === '/list') {
      const mine = lists.get(visitor) ?? new Set();
      return { json: { films: FILMS.filter((f) => mine.has(f.id)).map(card) } };
    }
    const keep = /^\/list\/(f\d+)$/.exec(path);
    if (keep && (method === 'PUT' || method === 'DELETE')) {
      const who = visitor ?? randomUUID();
      const mine = lists.get(who) ?? new Set();
      lists.set(who, mine);
      if (method === 'PUT') mine.add(keep[1]);
      else mine.delete(keep[1]);
      return { json: { kept: mine.size }, headers: visitor ? {} : { 'set-cookie': `visitor=${who}; HttpOnly; Path=/; Max-Age=86400` } };
    }
    return null;
  }, options);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = +(process.argv[2] ?? 47812);
  await start(port, { stream: process.argv[3] });
  console.log(`a pretended film archive at http://localhost:${port}`);
}
