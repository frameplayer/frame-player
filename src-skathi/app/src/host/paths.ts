// TODO(skathi-api): `Path` of `skathi:fs` (`join`, `sep`) in place of the joining below.
import { call } from './calls';
import { mpv } from './native';
import { IS_WINDOWS } from './platform';

const SEP = IS_WINDOWS ? '\\' : '/';

/** Either separator splits, the platform's own joins. */
function joined(parts: string[]): string {
  const s = parts.filter((p) => p !== '').join(SEP);
  // A doubled separator collapses, except the two that begin a UNC path.
  return s.slice(0, 2) + s.slice(2).replace(/[\\/]{2,}/g, SEP);
}

export function join(...paths: string[]): Promise<string> {
  return call('paths.join', () => joined(paths));
}

/** Where `lua/`, `shaders/` and the notices are. */
export function resourceDir(): Promise<string> {
  return call('paths.resourceDir', () => mpv.resourceDir());
}

export function resolveResource(path: string): Promise<string> {
  return call('paths.resourceDir', () => (path ? joined([mpv.resourceDir(), path]) : mpv.resourceDir()));
}

export const dataDir = (): string => mpv.dataDir();

export const PATH_SEP = SEP;
