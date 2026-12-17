import { beforeEach, describe, expect, it, vi } from 'vitest';

// The runtime as far as a link and a package file need it: one question at a time, answered here.
const state = vi.hoisted(() => ({
  plugins: { available: true, ask: null as null | object, busy: false, picking: false, error: null as string | null },
  answer: null as null | ((yes: boolean) => void),
  installed: [] as string[],
}));

vi.mock('$lib/overlays.svelte', () => ({ openSettingsAt: vi.fn(), setPluginDownloadShown: vi.fn() }));
vi.mock('$lib/sync/link.svelte', () => ({ invite: { plugin: null } }));
vi.mock('./runtime.svelte', () => ({
  holdQuestions: () => () => {},
  plugins: state.plugins,
  catalogCardOf: vi.fn(),
  tellAboutLink: vi.fn(),
  askAboutLink: () =>
    new Promise<boolean>((resolve) => {
      state.plugins.ask = {};
      state.answer = (yes) => {
        state.plugins.ask = null;
        resolve(yes);
      };
    }),
  installFromLink: async () => {
    state.installed.push('link');
    return 'installed';
  },
  installPlugin: vi.fn(async (path: string) => {
    state.installed.push(path);
    return 'installed';
  }),
}));

const { linkInstall, offerPluginLink, takePluginFile, takePluginLink } = await import('./link-install.svelte');
const { invite } = await import('$lib/sync/link.svelte');
const { catalogCardOf, tellAboutLink } = await import('./runtime.svelte');

describe('a package file and a link', () => {
  beforeEach(() => {
    state.installed = [];
    linkInstall.file = null;
  });

  it('a file that arrives during a link waits until the link is installed', async () => {
    const offered = offerPluginLink({ kind: 'url', url: 'https://plugins.example.com/a.fpplugin', hash: `sha256:${'a'.repeat(64)}` });
    await Promise.resolve();
    linkInstall.file = '/films/b.fpplugin';
    takePluginFile();
    expect(linkInstall.file).toBe('/films/b.fpplugin');
    // "Look at it": the question is gone, the link's download not yet started; the file still waits.
    state.answer?.(true);
    takePluginFile();
    expect(linkInstall.file).toBe('/films/b.fpplugin');
    await offered;
    expect(state.installed).toEqual(['link']);
    takePluginFile();
    expect(linkInstall.file).toBeNull();
    await Promise.resolve();
    expect(state.installed).toEqual(['link', '/films/b.fpplugin']);
  });

  it('a link and a file from the system wait while a file is picked and installed from the settings', async () => {
    state.plugins.picking = true;
    const link = { kind: 'url' as const, url: 'https://plugins.example.com/a.fpplugin', hash: `sha256:${'a'.repeat(64)}` };
    (invite as { plugin: unknown }).plugin = link;
    takePluginLink();
    expect(invite.plugin).toBe(link);
    expect(state.plugins.ask).toBeNull();
    linkInstall.file = '/films/b.fpplugin';
    takePluginFile();
    expect(linkInstall.file).toBe('/films/b.fpplugin');
    state.plugins.picking = false;
    takePluginLink();
    expect(invite.plugin).toBeNull();
    await Promise.resolve();
    expect(state.plugins.ask).not.toBeNull();
    state.answer?.(false);
  });

  it('a catalog link whose card arrives while a file is picked waits for that file, then is offered again', async () => {
    // Past the quiet after the last test's no.
    vi.useFakeTimers({ now: Date.now() + 120_000, toFake: ['Date'] });
    let card: (c: object) => void = () => {};
    vi.mocked(catalogCardOf).mockImplementation(() => new Promise((resolve) => (card = resolve as (c: object) => void)));
    const link = { kind: 'catalog' as const, id: 'org.example.shelf' };
    const offered = offerPluginLink(link);
    await Promise.resolve();
    // "Install from a file…" in detached Settings while the card is read.
    state.plugins.picking = true;
    card({});
    await offered;
    expect(state.plugins.ask).toBeNull();
    expect(invite.plugin).toBe(link);
    takePluginLink();
    expect(invite.plugin).toBe(link);
    state.plugins.picking = false;
    vi.mocked(catalogCardOf).mockResolvedValue({} as never);
    takePluginLink();
    expect(invite.plugin).toBeNull();
    await vi.waitFor(() => expect(state.plugins.ask).not.toBeNull());
    state.answer?.(false);
    vi.useRealTimers();
  });

  it('a catalog link whose card fails while a file is picked says so only after that file', async () => {
    vi.useFakeTimers({ now: Date.now() + 240_000, toFake: ['Date'] });
    vi.mocked(tellAboutLink).mockClear();
    let fail: (e: Error) => void = () => {};
    vi.mocked(catalogCardOf).mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    const link = { kind: 'catalog' as const, id: 'org.example.shelf' };
    const offered = offerPluginLink(link);
    await Promise.resolve();
    state.plugins.picking = true;
    fail(new Error('The catalog is not available'));
    await offered;
    // Nothing is put up over the picked file's sheet: the notice waits with the link.
    expect(tellAboutLink).not.toHaveBeenCalled();
    expect(state.plugins.ask).toBeNull();
    expect(invite.plugin).toBe(link);
    state.plugins.picking = false;
    vi.mocked(catalogCardOf).mockRejectedValue(new Error('The catalog is not available'));
    takePluginLink();
    expect(invite.plugin).toBeNull();
    await vi.waitFor(() => expect(tellAboutLink).toHaveBeenCalledWith('The catalog is not available'));
    vi.useRealTimers();
  });

  it('a link put off for a picked file is not refused as one too many when it comes back', async () => {
    let now = Date.now() + 360_000;
    vi.useFakeTimers({ now, toFake: ['Date'] });
    vi.mocked(catalogCardOf).mockResolvedValue({} as never);
    const link = { kind: 'catalog' as const, id: 'org.example.shelf' };
    // Two links answered in this minute.
    for (let i = 0; i < 2; i++) {
      const offered = offerPluginLink(link);
      await vi.waitFor(() => expect(state.plugins.ask).not.toBeNull());
      state.answer?.(true);
      await offered;
      vi.setSystemTime((now += 1000));
    }
    // The third waits for a file being picked.
    let card: (c: object) => void = () => {};
    vi.mocked(catalogCardOf).mockImplementation(() => new Promise((resolve) => (card = resolve as (c: object) => void)));
    const third = offerPluginLink(link);
    await Promise.resolve();
    state.plugins.picking = true;
    card({});
    await third;
    expect(invite.plugin).toBe(link);
    state.plugins.picking = false;
    vi.mocked(catalogCardOf).mockResolvedValue({} as never);
    takePluginLink();
    expect(invite.plugin).toBeNull();
    // Its retry is asked, though it is the third in the minute.
    await vi.waitFor(() => expect(state.plugins.ask).not.toBeNull());
    state.answer?.(false);
    vi.useRealTimers();
  });

  it('a file that arrives while another fails waits until the first failure is said', async () => {
    const { installPlugin } = await import('./runtime.svelte');
    let finish: (ended: string) => void = () => {};
    vi.mocked(installPlugin).mockImplementationOnce(() => new Promise((resolve) => (finish = resolve as (ended: string) => void)));
    let told: () => void = () => {};
    vi.mocked(tellAboutLink).mockImplementationOnce(() => new Promise<boolean>((resolve) => (told = () => resolve(true))));
    linkInstall.file = '/films/a.fpplugin';
    takePluginFile();
    linkInstall.file = '/films/b.fpplugin';
    // The first is being installed: the second waits, though the runtime is not busy (it was in no guard yet).
    takePluginFile();
    expect(linkInstall.file).toBe('/films/b.fpplugin');
    state.plugins.error = 'a is broken';
    finish('failed');
    await vi.waitFor(() => expect(tellAboutLink).toHaveBeenCalledWith('a is broken'));
    // While the notice is up the second still waits, and the first's error stands.
    takePluginFile();
    expect(linkInstall.file).toBe('/films/b.fpplugin');
    expect(state.plugins.error).toBe('a is broken');
    told();
    await vi.waitFor(() => expect(linkInstall.filing).toBe(false));
    takePluginFile();
    expect(linkInstall.file).toBeNull();
    state.plugins.error = null;
  });
});
