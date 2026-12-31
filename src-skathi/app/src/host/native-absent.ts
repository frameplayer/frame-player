// What the unit tests resolve the `native:*` and `skathi:*` modules to (`vitest.config.ts`): node has none of
// them. `native.ts` then takes the JS fake for mpv, and a test that needs an answer from the host mocks the
// typed module it goes through.
export const appWindow = {};
export const appFiles = {};
export const appHaptics = { supported: false, perform: () => false };
/** As a host answers for a payload without a version. */
export const app = { getVersion: () => '0.0.0' };
export const appShell = {
  openExternal: (_url: string): Promise<void> => Promise.resolve(),
  showItemInFolder: (_path: string): Promise<void> => Promise.resolve(),
};
/** A test dispatches a `launch` event on it. */
export const appLaunch = new EventTarget();
export const runtime = { version: '0.0.0' };
/**
 * Neither of the player's two systems, so a module under test takes no platform's branch by accident: a test
 * about one of them mocks `$lib/platform` or `$host/platform`.
 */
export const os = { platform: 'linux' };
/** The OS knows nothing about the connection; a test dispatches `change` or `online` itself. */
export const network = Object.assign(new EventTarget(), {
  online: true,
  metered: null as boolean | null,
  roaming: null as boolean | null,
  overDataLimit: null as boolean | null,
});
/** The system refuses; a test mocks `$host/awake`. */
export const power = {
  keepAwake: (_options: unknown): Promise<never> => Promise.reject(new Error('no host')),
};
/** No level is available; a test spies on `create`. */
export const isolator = {
  supports: (_level: string) => ({ available: false, reason: 'no host', jit: false, wasm: false, memoryLimit: 'none', taskTime: false }),
  create: (_options: unknown): Promise<never> => Promise.reject(new Error('no host')),
};
