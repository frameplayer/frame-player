import { appWindow, mpv } from '$host/native';

export function installGlassDrive(): void {
  // FPUI_GLASS_DRIVE=1: the layer interactions, in process, the bar held shown.
  if (mpv.glassDrive() === '1') {
    document.documentElement.toggleAttribute('data-glass-shown', true);
    const say = (m: string) => console.log(`[glass] drive ${m} t=${Math.round(performance.now())}`);
    const at = (ms: number, m: string, f: () => unknown) => setTimeout(() => { say(m); void f(); }, ms);
    const b0 = () => appWindow.getBounds();
    at(4000, 'osd', () => import('$host/mpv').then((p) => p.command('show-text', ['OSD over the glass', '4000'])));
    at(7000, 'resize', () => { const b = b0(); appWindow.setBounds({ ...b, width: b.width * 0.7, height: b.height * 0.7 }, { animate: { duration: 600, easing: 'ease-in-out' } }); });
    at(9000, 'resize-back', () => { const b = b0(); appWindow.setBounds({ ...b, width: b.width / 0.7, height: b.height / 0.7 }, { animate: { duration: 600, easing: 'ease-in-out' } }); });
    at(12000, 'fullscreen', () => import('$lib/chrome.svelte').then((c) => c.toggleFullscreen()));
    at(18000, 'fullscreen-exit', () => import('$lib/chrome.svelte').then((c) => c.toggleFullscreen()));
    at(24000, 'mini', () => import('$lib/window-prefs.svelte').then((w) => w.toggleMini()));
    at(30000, 'mini-exit', () => import('$lib/window-prefs.svelte').then((w) => w.toggleMini()));
    at(34000, 'end', () => {});
  }
}
