// What plays, as the system lists it, and the commands that come back (media keys, a headset's
// buttons, Control Center, Windows' media controls). macOS: the host's MediaPlayer code
// (now_playing.rs). Windows: Skathi's `navigator.mediaSession` (media-listing.ts).
import { call } from './calls';
import { signal } from './events';
import { coverArt } from './files';
import { MediaListing, type NowPlaying, type RemoteCommand } from './media-listing';
import { mpv } from './native';
import { IS_MAC, IS_WINDOWS } from './platform';

export type { NowPlaying, RemoteCommand } from './media-listing';

/** macOS: the host feeds it (`connectHostEvents`). Windows: the listing does. */
export const remoteCommands = signal<RemoteCommand>();

/** Whether this system has a listing to give. */
export const listsNowPlaying = IS_MAC || IS_WINDOWS;

const session = IS_WINDOWS ? navigator.mediaSession : undefined;
const listing =
  session &&
  new MediaListing({
    session,
    emit: (command) => remoteCommands.emit(command),
    readCover: (path) => coverArt({ path }),
    later: (then, ms) => {
      const timer = setTimeout(then, ms);
      return () => clearTimeout(timer);
    },
    now: () => performance.now(),
  });

/** The handlers, once; commands then arrive through `onRemoteCommand`. Windows hangs them with the listing. */
export function nowPlayingStart(): Promise<void> {
  return call('nowPlaying.start', () => {
    if (IS_MAC) mpv.nowPlayingStart();
  });
}

export function nowPlayingSet(arg: { info: NowPlaying }): Promise<void> {
  return call('nowPlaying.set', () => {
    if (IS_MAC) mpv.nowPlayingSet(arg.info);
    else listing?.report(arg.info);
  });
}

export function onRemoteCommand(handler: (command: RemoteCommand) => void): () => void {
  return remoteCommands.on(handler);
}
