// Frames decoded outside playback (the host's FFmpeg service).
import { call, count } from './calls';
import { mpv, optional } from './native';

/** Of their own, which is what the page decodes. */
export function arrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

/** In the picture's own pixels. */
export interface PictureRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** For the frame under a resting cursor (`previewFrame`). */
export function hasPreviewCore(): boolean {
  return typeof optional.previewFrame === 'function';
}

/**
 * The exact frame at `pos`, drawn by the host onto `<sk-layer name="preview">`: resolves with the frame's
 * time. Rejects when the host cannot show one (the caller then asks `thumbGet`), or with Auto's "off" for the
 * file's kind (`AUTO_OFF` in `$lib/exact-mode`) unless `always`. `limitMs` is Auto's limit on the time to
 * that frame. `source` is what playback opened, by which Auto knows the kind: a torrent's loopback address
 * where `path` is its file on disk.
 */
export function previewFrame(arg: { path: string; source: string; pos: number; width: number; always: boolean; limitMs: number }): Promise<number> {
  return call('thumbs.previewFrame', () => {
    const ask = optional.previewFrame;
    if (!ask) return Promise.reject(new Error('this host has no preview core'));
    // Started, and answered by an event: the host's wait holds none of Skathi's task workers.
    listenPreview();
    const id = ++previewJobs;
    return new Promise<number>((resolve, reject) => {
      previewWaiting.set(id, { resolve, reject });
      try {
        ask(id, String(arg.path ?? ''), String(arg.source ?? arg.path ?? ''), Number(arg.pos) || 0, Math.max(16, Math.round(Number(arg.width) || 0)), !!arg.always, Number(arg.limitMs) || 0);
      } catch (e) {
        previewWaiting.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  });
}

let previewJobs = 0;
let previewListening = false;
const previewWaiting = new Map<number, { resolve: (pts: number) => void; reject: (e: Error) => void }>();

function listenPreview() {
  if (previewListening) return;
  previewListening = true;
  mpv.on('preview', (answer) => {
    const asked = previewWaiting.get(answer.id);
    if (!asked) return;
    previewWaiting.delete(answer.id);
    if (answer.ok) asked.resolve(Number(answer.value));
    else asked.reject(new Error(String(answer.error ?? 'failed')));
  });
}

/**
 * Whether the hover's storyboard frames of `path` are drawn by the host as HDR pictures (`thumbShow`), in
 * place of the page's JPEGs (`thumbGet`): an HDR file playing as HDR.
 */
export function thumbLayered(path: string): boolean {
  count('thumbs.layered');
  return optional.thumbLayered?.(String(path ?? '')) ?? false;
}

/**
 * Called before each request `seq` for a picture on `<sk-layer name="preview">`: the host keeps the page's
 * order, so a late answer is never drawn over a newer one.
 */
export function previewAsked(seq: number, exact: boolean): void {
  count('thumbs.previewAsked');
  optional.previewAsked?.(Math.max(0, Math.round(Number(seq) || 0)), !!exact);
}

/**
 * The frame `thumbGet` would answer, drawn by the host as an HDR picture onto `<sk-layer name="preview">`;
 * resolves with the same key. `crop` is the part the popup shows, as fractions.
 */
export function thumbShow(arg: { path: string; pos: number; exact: boolean; seq: number; crop: [number, number, number, number] }): Promise<number> {
  return call('thumbs.show', () => {
    const show = optional.thumbShow;
    if (!show) return Promise.reject(new Error('this host draws no storyboard frame'));
    return show(String(arg.path ?? ''), Number(arg.pos) || 0, !!arg.exact, Math.max(0, Math.round(Number(arg.seq) || 0)), arg.crop.map((v) => Number(v) || 0));
  });
}

export function thumbStart(arg: { path: string; duration: number }): Promise<void> {
  return call('thumbs.start', () => mpv.thumbStart(String(arg.path ?? ''), Number(arg.duration) || 0));
}

/** Sent at once, so before any later `thumbStart`; not before an earlier one has answered. */
export function thumbStop(): Promise<void> {
  return call('thumbs.stop', () => mpv.thumbStop());
}

/**
 * The storyboard of a link so far: its step in seconds and the numbers of its cells, made of what playback
 * has loaded and nothing else. Asking is what has the host make the next ones. `more` is false once nothing
 * is left to make of what is loaded now. Null while the decoder is busy, and for a file that is not a link.
 * `opening` tells one opening of an address from the next.
 */
export function streamCells(arg: { path: string; duration: number; opening: number }): { step: number; more: boolean; cells: number[] } | null {
  count('thumbs.streamCells');
  const [step, more, ...cells] = mpv.streamCells(String(arg.path ?? ''), Number(arg.duration) || 0, arg.opening);
  return step > 0 ? { step, more: more > 0, cells } : null;
}

/** The host lets its cells go. */
export function streamCellsEnd(opening: number): void {
  count('thumbs.streamCellsEnd');
  mpv.streamCellsEnd(opening);
}

/** `[f64 key, little endian][JPEG]`, the key being the time of the frame that was decoded. */
export function thumbGet(arg: { path: string; pos: number; exact: boolean }): Promise<ArrayBuffer> {
  return call('thumbs.get', () => mpv.thumbGet(String(arg.path ?? ''), Number(arg.pos) || 0, !!arg.exact).then(arrayBuffer));
}

/** The A–B filmstrip's exact frame: the first at or past `pos`, in `thumbGet`'s bytes, the key its time. */
export function stripFrame(arg: { path: string; pos: number }): Promise<ArrayBuffer> {
  return call('thumbs.stripFrame', () => mpv.stripFrame(String(arg.path ?? ''), Number(arg.pos) || 0).then(arrayBuffer));
}

/** How far each frame of `from..to` (10 s at most) is from the one before it, 0..255: a cut stands out. */
export function stripChanges(arg: { path: string; from: number; to: number }): Promise<{ at: number; change: number }[]> {
  return call('thumbs.stripChanges', () =>
    mpv.stripChanges(String(arg.path ?? ''), Number(arg.from) || 0, Number(arg.to) || 0).then((flat) => {
      const out: { at: number; change: number }[] = [];
      for (let i = 0; i + 1 < flat.length; i += 2) out.push({ at: flat[i], change: flat[i + 1] });
      return out;
    }),
  );
}

/** The host lets the film go. */
export function stripEnd(): void {
  count('thumbs.stripEnd');
  mpv.stripEnd();
}

export function forgetThumbs(arg: { path: string }): Promise<void> {
  return call('thumbs.forget', () => mpv.forgetThumbs(String(arg.path ?? '')));
}

/** How many files' previews were dropped. */
export function forgetThumbsUnder(arg: { folder: string }): Promise<number> {
  return call('thumbs.forgetUnder', () => mpv.forgetThumbsUnder(String(arg.folder ?? '')));
}

/** After the whitelist narrowed (the rules already set): how many files' previews went. */
export function forgetPrivateThumbs(): Promise<number> {
  return call('thumbs.forgetPrivate', () => mpv.forgetPrivateThumbs());
}

let clears = 0;

/// How many times in this run: a search that makes several host calls stops when it moves (skip-detect).
export function thumbCacheClears(): number {
  return clears;
}

export function clearThumbCache(): Promise<void> {
  clears++;
  return call('thumbs.clearCache', () => mpv.clearThumbCache());
}

/**
 * A frame of `path` near `pos`, decoded under a time and reading budget. `id`, the start screen's entry,
 * files it as that entry's saved poster and has the host remember a file that gives none; without it nothing
 * is written. The host's purge count is read here, synchronously: a removal from the list (`forgetPoster`)
 * that comes after this call refuses the filing however long the decode waited.
 */
export function posterFrame(arg: { path: string; pos: number; id?: string }): Promise<ArrayBuffer> {
  const id = String(arg.id ?? '');
  const epoch = requestEpoch(id);
  return call('thumbs.posterFrame', () => mpv.posterFrame(String(arg.path ?? ''), Number(arg.pos) || 0, id, epoch).then(arrayBuffer));
}

/**
 * Read only for a request that files something, and now, not inside the request's promise chain; hence
 * counted under a name of its own.
 */
function requestEpoch(id: string): number {
  if (!id) return 0;
  count('thumbs.cacheEpoch');
  return mpv.cacheEpoch();
}

/** For the home screen's large cards. `width` in device pixels; the frame fits its 16:9 box (0: the widest the host makes). */
export function posterFrameWide(arg: { path: string; pos: number; width?: number; id?: string }): Promise<ArrayBuffer> {
  const id = String(arg.id ?? '');
  const epoch = requestEpoch(id);
  return call('thumbs.posterFrameWide', () =>
    mpv.posterFrameWide(String(arg.path ?? ''), Number(arg.pos) || 0, devicePixels(arg.width), id, epoch).then(arrayBuffer),
  );
}

/** `width` in device pixels (0: as filed). */
export function posterSaved(arg: { id: string; width?: number }): Promise<ArrayBuffer> {
  return call('thumbs.posterSaved', () => mpv.posterSaved(String(arg.id ?? ''), devicePixels(arg.width)).then(arrayBuffer));
}

function devicePixels(width: number | undefined): number {
  const w = Math.round(Number(width) || 0);
  return w > 0 ? w : 0;
}

/**
 * Where mpv is to write the frame a poster is made from (frame-poster.ts); emptied first. The host brightens
 * an HDR file's poster when it is also shown as HDR.
 */
export function posterFramePath(hdr: boolean): Promise<string> {
  return call('thumbs.posterFramePath', () => mpv.posterFramePath(hdr));
}

/** Waits for the frame mpv is writing; false for a degenerate one. */
export function posterFromFrame(arg: { id: string; source: string }): Promise<boolean> {
  return call('thumbs.posterFromFrame', () => mpv.posterFromFrame(String(arg.id ?? ''), String(arg.source ?? '')));
}

/** Waits up to 5 s. */
export function posterFrameReady(): Promise<boolean> {
  return call('thumbs.posterFrameReady', () => mpv.posterFrameReady());
}

/** Of captures that filed nothing, and of a run that ended mid-way. */
export function sweepPosterFrames(): Promise<void> {
  return call('thumbs.sweepPosterFrames', () => mpv.sweepPosterFrames());
}

/** The file changed, or the switch went off. */
export function discardPosterFrame(): Promise<void> {
  return call('thumbs.discardPosterFrame', () => mpv.discardPosterFrame());
}

export function forgetPoster(arg: { id: string }): Promise<void> {
  return call('thumbs.forgetPoster', () => mpv.forgetPoster(String(arg.id ?? '')));
}

/** How many went. */
export function purgeLinkPosters(): Promise<number> {
  return call('thumbs.purgeLinkPosters', () => mpv.purgeLinkPosters());
}

/** Those whose id is not in `keep`; how many went. */
export function prunePosters(arg: { keep: string[] }): Promise<number> {
  return call('thumbs.prunePosters', () => mpv.prunePosters(arg.keep ?? []));
}

/** `null`: the host's own positions. */
export function cropDetect(arg: { path: string; positions: number[] | null }): Promise<PictureRect | null> {
  return call('thumbs.cropDetect', () => mpv.cropDetect(String(arg.path ?? ''), arg.positions ?? null));
}

/**
 * A series' opening in `path`, in its seconds, found by the sound it shares with `neighbor`, another episode
 * of the same season. Both must be whole files on disk: a torrent's file still downloading reads zeros where
 * it has holes.
 */
export function introFind(arg: { path: string; neighbor: string }): Promise<{ start: number; end: number } | null> {
  return call('thumbs.introFind', () => mpv.introFind(String(arg.path ?? ''), String(arg.neighbor ?? '')));
}

/**
 * An episode's closing credits: their song, found by the sound it shares with one of `neighbors` (tried in
 * order), and the last long run of black frames, moved past the last line of dialogue in its subtitles
 * (embedded, and the files in `subtitles`). Whole files on disk only.
 */
export function creditsFind(arg: {
  path: string;
  subtitles: string[];
  neighbors: string[];
}): Promise<{ start: number; end: number } | null> {
  return call('thumbs.creditsFind', () =>
    mpv.creditsFind(String(arg.path ?? ''), (arg.subtitles ?? []).map(String), (arg.neighbors ?? []).map(String)),
  );
}
