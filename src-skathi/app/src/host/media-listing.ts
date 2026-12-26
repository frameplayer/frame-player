// What plays, as Windows lists it: Skathi's `navigator.mediaSession`, the window's System Media Transport
// Controls.
//
// Every write waits for a turn of its own (`later`): Skathi ties the controls to the window whose event the
// page is answering, so a pause chosen in the context menu, a window of its own, would open a second set
// there and leave the player's saying it plays.

/** macOS's host reads the same record. */
export interface NowPlaying {
  /** False: the other fields say nothing. */
  playing: boolean;
  title: string;
  /** Seconds; 0 for a stream whose length is not known. */
  duration: number;
  /** In seconds, as of the report: the system counts on from it at `rate`. */
  position: number;
  /** 0 on pause, and while playback waits for data. */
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

export interface ListingParts {
  session: MediaSession;
  emit: (command: RemoteCommand) => void;
  /** A file's cover, empty for none. */
  readCover: (path: string) => Promise<ArrayBuffer>;
  /** In a turn of its own, `ms` from now at the soonest; what it returns takes that back. */
  later: (then: () => void, ms: number) => () => void;
  now: () => number;
}

/** Between two writes when only the position moved: Skathi sends the whole listing again each time, the cover with it. */
const POSITION_MS = 500;

/** For a session that takes no rate of 0. */
const STILL_RATE = 0.001;

function onlyMoved(a: NowPlaying, b: NowPlaying): boolean {
  return (Object.keys(b) as (keyof NowPlaying)[]).every((k) => k === 'position' || a[k] === b[k]);
}

export class MediaListing {
  #parts: ListingParts;
  #info: NowPlaying | null = null;
  #at = 0;
  /** Nothing is asked of the system before there is something to list. */
  #listed = false;
  #queued: { due: number; cancel: () => void } | null = null;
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
        if (this.#cover !== cover || !bytes.byteLength) return;
        cover.url = URL.createObjectURL(new Blob([bytes]));
        this.#write(this.#parts.now());
      },
      () => {},
    );
  }

  /** Or with a write that is due sooner. */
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
    // A keyboard's stop key pauses: there is no stopped film to go back to.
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
      // The cover may have joined the report long after it was made.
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
