// What plays, as Windows lists it: Skathi's `navigator.mediaSession`, which is the window's System Media
// Transport Controls there (the media keys, a headset's buttons, the system's media controls).
//
// Every write waits for a turn of its own (`later`). Skathi ties the controls to the window whose event
// the page is answering, so a pause chosen in the context menu, a window of its own, would open a second
// set of controls on the menu and leave the player's saying it plays.

/** What the page reports of what plays (`now-playing.svelte.ts`); macOS's host reads the same record. */
export interface NowPlaying {
  /** False: nothing is there to list, and the other fields say nothing. */
  playing: boolean;
  title: string;
  /** Seconds; 0 for a stream whose length is not known. */
  duration: number;
  /** Seconds, as of the report: the system counts on from it at `rate`. */
  position: number;
  /** The speed; 0 on pause, and while playback waits for data. */
  rate: number;
  paused: boolean;
  next: boolean;
  previous: boolean;
  audio: boolean;
  artist: string | null;
  album: string | null;
  /** The file whose cover is shown, for an audio file. */
  artwork: string | null;
}

export interface RemoteCommand {
  command: 'pause' | 'play' | 'toggle' | 'next' | 'previous' | 'seek';
  position?: number;
}

/** What the listing is made of; a test hands in its own. */
export interface ListingParts {
  session: MediaSession;
  /** A command of the system's, for the page. */
  emit: (command: RemoteCommand) => void;
  /** A file's cover, empty for none. */
  readCover: (path: string) => Promise<ArrayBuffer>;
  /** Runs `then` in a turn of its own, `ms` from now at the soonest; what it returns takes that back. */
  later: (then: () => void, ms: number) => () => void;
  /** Milliseconds. */
  now: () => number;
}

/**
 * How far apart two writes are when only the position moved. A drag along the seekbar reports every step
 * of it, and Skathi sends the whole listing again each time, the cover with it.
 */
const POSITION_MS = 500;

/** As good as standing still, for a session that takes no rate of 0. */
const STILL_RATE = 0.001;

/** Two reports that differ in nothing but where playback is. */
function onlyMoved(a: NowPlaying, b: NowPlaying): boolean {
  return (Object.keys(b) as (keyof NowPlaying)[]).every((k) => k === 'position' || a[k] === b[k]);
}

export class MediaListing {
  #parts: ListingParts;
  #info: NowPlaying | null = null;
  /** When `#info` was reported. */
  #at = 0;
  /** The listing is up, or about to be: nothing is asked of the system before there is something to list. */
  #listed = false;
  /** The write on its way: when it is due, and how to take it back. */
  #queued: { due: number; cancel: () => void } | null = null;
  /** When the system was last written to. */
  #wrote = -Infinity;
  /** The cover of `path`: an object URL, or null while it is read and for none. */
  #cover: { path: string; url: string | null } | null = null;

  constructor(parts: ListingParts) {
    this.#parts = parts;
  }

  report(info: NowPlaying): void {
    if (!info.playing && !this.#listed) return;
    const moved = this.#info !== null && onlyMoved(this.#info, info);
    this.#listed = info.playing;
    this.#info = info;
    this.#at = this.#parts.now();
    this.#takeCover(info.playing ? info.artwork : null);
    this.#write(moved ? this.#wrote + POSITION_MS : this.#at);
  }

  #takeCover(path: string | null): void {
    if (this.#cover?.path === path || (!this.#cover && !path)) return;
    if (this.#cover?.url) URL.revokeObjectURL(this.#cover.url);
    if (!path) {
      this.#cover = null;
      return;
    }
    const cover: { path: string; url: string | null } = { path, url: null };
    this.#cover = cover;
    this.#parts.readCover(path).then(
      (bytes) => {
        // Another file is reported by now, or none.
        if (this.#cover !== cover || !bytes.byteLength) return;
        cover.url = URL.createObjectURL(new Blob([bytes]));
        this.#write(this.#parts.now());
      },
      () => {},
    );
  }

  /** The last report goes out at `due`, or with a write that is due sooner. */
  #write(due: number): void {
    if (this.#queued && this.#queued.due <= due) return;
    this.#queued?.cancel();
    const cancel = this.#parts.later(() => {
      this.#queued = null;
      this.#wrote = this.#parts.now();
      if (this.#info) this.#apply(this.#info);
    }, Math.max(0, due - this.#parts.now()));
    this.#queued = { due, cancel };
  }

  #apply(info: NowPlaying): void {
    const { session, emit } = this.#parts;
    if (!info.playing) {
      session.metadata = null;
      session.playbackState = 'none';
      session.setPositionState();
      return;
    }
    const on = (action: MediaSessionAction, command: RemoteCommand['command'], enabled = true) =>
      session.setActionHandler(action, enabled ? () => emit({ command }) : null);
    on('play', 'play');
    on('pause', 'pause');
    // A keyboard's stop key pauses, as on macOS: there is no stopped film to go back to.
    on('stop', 'pause');
    on('nexttrack', 'next', info.next);
    on('previoustrack', 'previous', info.previous);
    session.setActionHandler(
      'seekto',
      info.duration > 0 ? ({ seekTime }) => seekTime !== undefined && emit({ command: 'seek', position: seekTime }) : null,
    );
    session.metadata = new MediaMetadata({
      title: info.title,
      artist: info.artist ?? '',
      album: info.album ?? '',
      artwork: this.#cover?.url ? [{ src: this.#cover.url }] : [],
    });
    session.playbackState = info.paused ? 'paused' : 'playing';
    if (info.duration > 0) {
      // Where playback is by now: the cover may have joined the report long after it was made.
      const since = info.paused ? 0 : ((this.#parts.now() - this.#at) / 1000) * info.rate;
      session.setPositionState({
        duration: info.duration,
        position: Math.min(Math.max(info.position + since, 0), info.duration),
        // Zero is refused. A paused listing does not count on; one waiting for data would.
        playbackRate: info.rate > 0 ? info.rate : info.paused ? 1 : STILL_RATE,
      });
    } else {
      session.setPositionState();
    }
  }
}
