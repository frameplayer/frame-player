// Windows: which graphics card the player draws and decodes on (`src/windows/gpu_choice.rs`). The host reads the
// choice before there is a page, so it is kept by the host and holds from the next start. A Mac has no such call.
import { call } from './calls';
import { optional } from './native';

export interface GraphicsCard {
  /** What `chooseGraphicsCard` takes. */
  key: string;
  /** The driver's name for it; the second of two identical cards has its number. */
  label: string;
}

export interface GraphicsCards {
  /** The cards in the machine, without the software renderers. */
  cards: GraphicsCard[];
  /** The viewer's choice, null for Automatic. One that is not in `cards` is away. */
  chosen: GraphicsCard | null;
  /** The name of the card in use; null for the moment a lost one is replaced. */
  active: string | null;
  /** Its key among `cards`. */
  activeKey: string | null;
  /** Why the card in use is not the chosen one: not there at the start, the last start on it failed, a failed start could not be known of (the data folder takes no file), or it could not be used. */
  problem: 'missing' | 'crashed' | 'unguarded' | 'failed' | null;
  /** A restart would draw on another card than the one in use. */
  restart: boolean;
  /** This window was opened by another and is on that one's card. */
  opener: boolean;
}

function card(raw: unknown): GraphicsCard | null {
  const c = raw as Partial<GraphicsCard> | null | undefined;
  return typeof c?.key === 'string' && typeof c.label === 'string' ? { key: c.key, label: c.label } : null;
}

const PROBLEMS = ['missing', 'crashed', 'unguarded', 'failed'] as const;

function clean(raw: unknown): GraphicsCards | null {
  const s = raw as Record<string, unknown> | null | undefined;
  if (!Array.isArray(s?.cards)) return null;
  return {
    cards: s.cards.flatMap((c) => card(c) ?? []),
    chosen: card(s.chosen),
    active: typeof s.active === 'string' ? s.active : null,
    activeKey: typeof s.activeKey === 'string' ? s.activeKey : null,
    problem: PROBLEMS.find((p) => p === s.problem) ?? null,
    restart: s.restart === true,
    opener: s.opener === true,
  };
}

/** The cards and the choice; null where the host has none to offer. */
export function graphicsCards(): Promise<GraphicsCards | null> {
  return call('graphics.cards', async () => clean(await optional.gpuState?.()));
}

/** The card of the next start, null for Automatic. What `graphicsCards` says after it. */
export function chooseGraphicsCard(key: string | null): Promise<GraphicsCards | null> {
  return call('graphics.choose', async () => clean(await optional.gpuChoose?.(key ?? '')));
}
