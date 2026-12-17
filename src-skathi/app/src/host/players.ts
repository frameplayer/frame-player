// Other video players on this machine, for onboarding's "where are you coming from" step
// (`src/players.rs`): the known ones installed or opening video now, each with the icon its own
// installation shows. Read only, and nothing of it is logged: the list says what somebody uses.
import { call } from './calls';
import { optional } from './native';

export interface FoundPlayer {
  /** The page's preset id (`mpv`, `vlc`, `iina`, `mpc`), or one the page has no preset for yet. */
  id: string;
  /** Installed where the system keeps applications. */
  installed: boolean;
  /** A `.mkv` or `.mp4` opens in it now. */
  opensVideo: boolean;
  /** Its own icon, a PNG data URL; null where none could be read. */
  icon: string | null;
}

function clean(raw: unknown): FoundPlayer[] {
  const list = (raw as { players?: unknown } | undefined)?.players;
  if (!Array.isArray(list)) return [];
  return list.flatMap((p: Record<string, unknown>) =>
    typeof p?.id === 'string'
      ? [{ id: p.id, installed: p.installed === true, opensVideo: p.opensVideo === true, icon: typeof p.icon === 'string' && p.icon.startsWith('data:image/png;base64,') ? p.icon : null }]
      : [],
  );
}

/** The players found; empty where the host cannot look (a development page without it). */
export function detectPlayers(): Promise<FoundPlayer[]> {
  return call('players.detect', async () => clean(await optional.detectPlayers?.()));
}
