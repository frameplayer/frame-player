// A personal media server, pretended: `bun server.mjs [port] [film.mp4] [subtitled.mp4]`. Name "guest", password "guest".
// Every film and episode is the file given; its version with subtitles in the picture is the second, when there is one.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { film, picture, serve } from '../shared/mock.mjs';

const SERIES = Array.from({ length: 12 }, (_, n) => ({ ...film(n * 3 + 1), id: `s${n}`, title: `${film(n * 3 + 1).title}: the series`, series: true, seasons: 1 + (n % 4) }));
const FILMS = Array.from({ length: 400 }, (_, n) => film(n));

const clock = (s) => new Date(s * 1000).toISOString().slice(11, 19);

export function start(port = 47811, { stream = null, subtitled = stream, ...options } = {}) {
  const tokens = new Set();
  /** Seconds watched and when, by film or episode. */
  const then = Date.now() - 86_400_000;
  const positions = new Map([['f3', [1500, then]], ['f8', [4000, then]], ['s2-1-2', [600, then]]]);
  const at = (id) => ({ position: positions.get(id)?.[0] ?? 0, watched: positions.get(id)?.[1] ?? 0 });
  const episode = (series, season, i) => {
    const id = `${series.id}-${season}-${i + 1}`;
    return { id, number: i + 1, title: film(season * 17 + i).title, about: film(i).about, minutes: 42, still: `/still/${id}.png`, ...at(id) };
  };
  const card = (item) => ({ ...item, art: `/art/${item.id}.png`, ...at(item.id) });

  return serve(port, ({ method, path, query, headers, json }) => {
    const art = /^\/art\/([fs])(\d+)\.png$/.exec(path);
    if (art) return { png: picture(+art[2] * 3 + (art[1] === 's' ? 50 : 1), 180, 270) };
    const still = /^\/still\/s(\d+)-(\d+)-(\d+)\.png$/.exec(path);
    if (still) return { png: picture(+still[1] * 40 + +still[2] * 11 + +still[3], 256, 144) };

    if (path === '/api/login' && method === 'POST') {
      if (json?.name !== 'guest' || json?.password !== 'guest') return { status: 401, json: { error: 'wrong name or password' } };
      const token = randomUUID();
      tokens.add(token);
      return { json: { token, server: 'Attic server', id: 'attic' } };
    }
    if (!tokens.has(String(headers.authorization ?? '').replace('Bearer ', ''))) return { status: 401, json: { error: 'sign in first' } };

    if (stream && path.startsWith('/stream/')) return { file: query.get('version') === 'tv' ? subtitled : stream };
    if (path.startsWith('/subs/')) return { text: Array.from({ length: 600 }, (_, i) => `${i + 1}\n${clock(i * 5)},000 --> ${clock(i * 5 + 4)},000\nThe disc's line ${i + 1}\n`).join('\n') };
    if (path === '/api/home') {
      const started = [...positions.keys()].map((id) => FILMS.find((f) => f.id === id)).filter(Boolean);
      return {
        json: {
          shelves: [
            { id: 'resume', title: 'resume', items: started.map(card) },
            { id: 'series', title: 'series', items: SERIES.map(card) },
            { id: 'films', title: 'films', items: FILMS.slice(0, 60).map(card) },
          ],
        },
      };
    }
    if (path === '/api/items') {
      const words = (query.get('q') ?? '').toLowerCase();
      const found = [...SERIES, ...FILMS].filter((f) => f.title.toLowerCase().includes(words));
      const from = +(query.get('from') ?? 0);
      return { json: { total: found.length, items: found.slice(from, from + 40).map(card) } };
    }
    const item = /^\/api\/items\/([fs]\d+)$/.exec(path);
    if (item) {
      const found = [...SERIES, ...FILMS].find((f) => f.id === item[1]);
      return found ? { json: card(found) } : null;
    }
    // One episode by itself: named after its series, which is its group.
    const one = /^\/api\/items\/(s\d+)-(\d+)-(\d+)$/.exec(path);
    if (one) {
      const series = SERIES.find((s) => s.id === one[1]);
      return series ? { json: { ...episode(series, +one[2], one[3] - 1), title: `${series.title}, ${one[3]}`, group: series.id } } : null;
    }
    const episodes = /^\/api\/items\/(s\d+)\/seasons\/(\d+)$/.exec(path);
    if (episodes) {
      return { json: { items: Array.from({ length: 10 }, (_, i) => episode({ id: episodes[1] }, +episodes[2], i)) } };
    }
    if (path === '/api/progress' && method === 'POST') {
      positions.set(String(json?.id), [+json?.position || 0, Date.now()]);
      return { json: {} };
    }
    return null;
  }, options);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = +(process.argv[2] ?? 47811);
  await start(port, { stream: process.argv[3], subtitled: process.argv[4] });
  console.log(`a pretended media server at http://localhost:${port}, name "guest", password "guest"`);
}
