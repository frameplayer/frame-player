// The `plugin:` steps of FPUI_GLASS_SEQ: plugins driven as the settings and a section's controls drive
// them, each answered with `[plugin-seq]` lines. A value keeps `;` for a comma.
//   install=<package>  dev=<folder>   through the same questions a viewer is asked (answered by `yes`)
//   link=<frameplayer2://plugin/install?…>   a plugin link, as it arrives from a browser (`yes`, then the sheet's)
//   devmode=<on|off>                  Settings → Plugins → Developer mode: what `fp-plugin dev` offers is asked about (`yes`) and loaded
//   yes  no                           the question on screen
//   on=<id>  off=<id>  remove=<id>  level=<id>/<vm|process>  perm=<id>/<permission>/<on|off>  revoke=<id>|<origin>
//   open=<id>/<section>  close  find=<words in the section's search>
//   press=<text>                      the control on a plugin's surface (or in a dialog) that says this
//   type=<n>|<text>                   the n-th field of the surface; enter=<n>
//   choose=<label>|<text>             a folded fp-select unfolded by its label, and its option that says this
//   unfold=<label>                    a folded fp-select unfolded by its label, and left open; filter=<text> typed in its filter
//   boxes                             the window, the sheet, the unfolded list and its rows drawn, CSS px
//   card=<reference>                  a film's card pressed
//   track=<audio|sub>/<id|no>          a track picked as the player's menu picks it
//   start                             back to the start screen, as its hotkey goes
//   quit                              the window's close button
//   sid                               mpv's own `sid`, not the page's mirror of it
//   log                               the list, what runs, the section, the film, the stores
//   plog=<id>                         the plugin's own log
//   gap                               the longest the page's thread and its frames stood still since the last `gap`
//   scroll=<ms>[/<px>]                the section's page scrolled down by so many px a frame (24) for so long, with its frames' intervals
//   frames=<ms>[/m]                   the page's frames' intervals for so long, whatever scrolls it (a fed swipe), and how long each read
//                                     of a box held the thread; with `/m`, what was changed in the page meanwhile
//   where                             the page shown: how far it is scrolled, the strip over it, the cards in the page, what has the keyboard
//   focus=<text>                      the keyboard to the card that says this; key=<Key>  that key pressed on what has it
//   report                            the issue report with the debug log on, a `[report]` line for each of its lines
//   reload                            the page loaded again, as after its own failure
import { openPluginRef, pluginSourceOf } from '$lib/plugins/sources';
import { closePluginSection, openPluginSection, pluginSection, setQuery } from '$lib/plugins/section.svelte';
import { answerPluginAsk, installPlugin, loadDevPlugin, pluginById, plugins, removePlugin, revokePluginOrigin, setPluginEnabled, setPluginLevel, setPluginPermission, logRefusals } from '$lib/plugins/runtime.svelte';
import { invite, pluginLinkFrom } from '$lib/sync/link.svelte';
import { pluginLog } from '$lib/plugins/log';
import { setPluginDevMode } from '$lib/plugins/dev-mode.svelte';
import { closeWindow } from '$lib/chrome.svelte';
import { backToStart } from '$lib/start-screen.svelte';
import { player } from '$lib/player.svelte';
import { buildReport, setDebugLog } from '$lib/report.svelte';
import { selectTrack } from '$lib/tracks.svelte';
import { getProperty } from '$host/mpv';
import { endOfFile } from '$lib/endscreen.svelte';
import { opening } from '$lib/open.svelte';
import { osd } from '$lib/osd.svelte';

const fields = () => [...document.querySelectorAll<HTMLInputElement>('.plugin-surface input')];

/** The box the section's page scrolls in. */
function scrollerOfPage(): HTMLElement | null {
  let page = document.querySelector<HTMLElement>('.plugin-surface');
  while (page && !/auto|scroll/.test(getComputedStyle(page).overflowY)) page = page.parentElement;
  return page;
}

const worst = { timer: 0, frame: 0, frames: 0, watching: false };

/** A timer and the frames, each asked how late it came: the timer is right on a desktop nobody looks at as well. */
function watchGaps(): void {
  worst.watching = true;
  let timer = performance.now();
  let frame = timer;
  setInterval(() => {
    const late = performance.now() - timer - 4;
    worst.timer = Math.max(worst.timer, late);
    if (late > 100) console.log(`[plugin-seq] t=${Math.round(performance.now())} stall: the page's thread stood for ${Math.round(late)} ms`);
    timer = performance.now();
  }, 4);
  const draw = () => {
    worst.frame = Math.max(worst.frame, performance.now() - frame);
    frame = performance.now();
    worst.frames++;
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

/** A `frames` step is under way: a second one would time the first one's wrappers, and put them back for good. */
let timing = false;

/** Times every read of a box, by what was read and where from. */
function watchReads(reads: Map<string, { n: number; ms: number; max: number }>): () => void {
  const undo: (() => void)[] = [];
  const timed = <T>(name: string, run: () => T): T => {
    const t = performance.now();
    const out = run();
    const ms = performance.now() - t;
    if (ms < 0.1) return out;
    const site = `${name} ${(new Error().stack ?? '').split('\n').slice(2, 6).map((l) => l.trim().slice(0, 60)).join(' < ')}`;
    const r = reads.get(site) ?? { n: 0, ms: 0, max: 0 };
    reads.set(site, { n: r.n + 1, ms: r.ms + ms, max: Math.max(r.max, ms) });
    return out;
  };
  for (const name of ['scrollTop', 'scrollHeight', 'clientHeight', 'clientWidth', 'offsetWidth', 'offsetHeight', 'offsetTop', 'scrollLeft', 'scrollWidth']) {
    for (let proto = HTMLElement.prototype as object | null; proto; proto = Object.getPrototypeOf(proto)) {
      const own = Object.getOwnPropertyDescriptor(proto, name);
      if (!own?.get || !own.configurable) continue;
      const at = proto;
      Object.defineProperty(at, name, { ...own, get(this: HTMLElement) { return timed(name, () => own.get!.call(this)); } });
      undo.push(() => Object.defineProperty(at, name, own));
      break;
    }
  }
  const rect = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) { return timed('rect', () => rect.call(this)); };
  undo.push(() => (Element.prototype.getBoundingClientRect = rect));
  return () => undo.forEach((u) => u());
}

export async function pluginStep(step: string, at: string): Promise<void> {
  const say = (line: string) => console.log(`[plugin-seq] t=${Math.round(Number(at))} ${line}`);
  const cut = step.indexOf('=');
  const what = cut < 0 ? step : step.slice(0, cut);
  const value = cut < 0 ? '' : step.slice(cut + 1).replaceAll(';', ',');
  const record = (id = value) => {
    const found = pluginById(id);
    if (!found) throw new Error(`no plugin ${id}`);
    return found;
  };
  try {
    switch (what) {
      case 'install': await installPlugin(value); break;
      case 'dev': await loadDevPlugin(value); break;
      case 'link': invite.plugin = pluginLinkFrom(value); break;
      case 'devmode': setPluginDevMode(value === 'on'); break;
      case 'yes': case 'no': case 'yes-on': say(`asked ${JSON.stringify(plugins.ask?.kind ?? null)}`); answerPluginAsk(what !== 'no', {}, what === 'yes-on'); return;
      case 'on': case 'off': await setPluginEnabled(record(), what === 'on'); break;
      case 'remove': await removePlugin(record()); break;
      case 'level': await setPluginLevel(record(value.split('/')[0]), value.endsWith('/process') ? 'process' : 'vm'); break;
      case 'perm': await setPluginPermission(record(value.split('/')[0]), value.split('/')[1] as never, value.endsWith('/on')); break;
      case 'revoke': await revokePluginOrigin(record(value.split('|')[0]), value.split('|')[1]); break;
      case 'open': openPluginSection(value.split('/')[0], value.split('/')[1]); break;
      case 'close': closePluginSection(); break;
      case 'find': setQuery(value); break;
      case 'press': {
        // A dialog's controls too (the consent and link sheets: their buttons are in the footer, outside the surface).
        const all = [...document.querySelectorAll<HTMLElement>('.plugin-surface button, .plugin-surface [role="button"], .plugin-surface [role="switch"], .plugin-surface [role="radio"], .plugin-surface [role="tab"], .slot-say button, [role="dialog"] button')];
        const found = all.find((b) => b.textContent?.trim() === value) ?? all.find((b) => b.textContent?.includes(value)) ?? all.find((b) => b.getAttribute('aria-label') === value);
        found?.click();
        if (!found) say(`press ${value}: not there, of ${all.length}`);
        break;
      }
      case 'type': {
        const field = fields()[Number(value.split('|')[0])];
        field?.focus();
        if (field) field.value = value.slice(value.indexOf('|') + 1);
        field?.dispatchEvent(new Event('input', { bubbles: true }));
        break;
      }
      case 'choose': {
        const [label, option] = value.split('|');
        const opener = document.querySelector<HTMLElement>(`.plugin-surface .choose-open[aria-label^="${label}"]`);
        opener?.click();
        await new Promise((r) => setTimeout(r, 300));
        // That select's options only: another one may have an option of the same words. An unfolded list stands at
        // the document's root (`.choose-pop`), one at a time; a long one is filtered by the words first.
        const pop = document.querySelector<HTMLElement>('.choose-pop');
        const filter = pop?.querySelector<HTMLInputElement>('.choose-filter');
        if (filter) {
          filter.value = option;
          filter.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 100));
        }
        const within = pop ?? opener?.closest('.choose');
        const found = [...(within?.querySelectorAll<HTMLElement>('[role="radio"]') ?? [])].find((b) => b.textContent?.includes(option));
        found?.click();
        if (!found) say(`choose ${value}: not there`);
        break;
      }
      case 'unfold':
        document.querySelector<HTMLElement>(`.plugin-surface .choose-open[aria-label^="${value}"]`)?.click();
        break;
      case 'filter': {
        const filter = document.querySelector<HTMLInputElement>('.choose-pop .choose-filter');
        if (filter) {
          filter.value = value;
          filter.dispatchEvent(new Event('input', { bubbles: true }));
        } else say('filter: no list open');
        break;
      }
      case 'boxes': {
        const r = (sel: string) => {
          const b = document.querySelector(sel)?.getBoundingClientRect();
          return b ? `${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}x${Math.round(b.height)}` : '-';
        };
        const rows = document.querySelectorAll('.choose-pop [role="radio"]').length;
        say(`boxes window ${innerWidth}x${innerHeight}, sheet ${r('.settings')}, list ${r('.choose-pop')} rows ${rows}, chosen ${JSON.stringify(document.querySelector('.choose-open .choose-now')?.textContent ?? '')}`);
        return;
      }
      case 'enter': fields()[Number(value)]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true })); break;
      case 'card': await openPluginRef(value); break;
      case 'track': {
        const [kind, id] = value.split('/');
        const list = kind === 'audio' ? player.audioTracks : player.subTracks;
        selectTrack(kind === 'audio' ? 'audio' : 'sub', id === 'no' ? null : (list.find((t) => String(t.id) === id) ?? null));
        break;
      }
      case 'plog': await logRefusals(value); for (const line of pluginLog(value).split('\n')) say(`plog ${line}`); return;
      case 'start': await backToStart(); break;
      case 'quit': say('quit'); void closeWindow(); return;
      case 'gap':
        say(`gap thread ${worst.timer.toFixed(1)} ms, frame ${worst.frame.toFixed(1)} ms, frames ${worst.frames}`);
        Object.assign(worst, { timer: 0, frame: 0, frames: 0 });
        if (!worst.watching) watchGaps();
        return;
      case 'scroll': {
        const page = scrollerOfPage();
        if (!page) return say('scroll: no page');
        const [ms, px = 24] = value.split('/').map(Number);
        const from = performance.now();
        const gaps: number[] = [];
        let before = from;
        const step = () => {
          const now = performance.now();
          gaps.push(now - before);
          before = now;
          page.scrollTop += px;
          if (now - from < ms) return void requestAnimationFrame(step);
          gaps.sort((a, b) => a - b);
          const q = (p: number) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))].toFixed(1);
          say(`scroll ${gaps.length} frames to ${Math.round(page.scrollTop)} of ${page.scrollHeight}, p50 ${q(0.5)} p95 ${q(0.95)} p99 ${q(0.99)} max ${q(1)}, over 12 ms ${gaps.filter((g) => g > 12).length}, over 20 ms ${gaps.filter((g) => g > 20).length}`);
        };
        requestAnimationFrame(step);
        return;
      }
      case 'frames': {
        if (timing) return say('frames: one is under way');
        timing = true;
        const gaps: number[] = [];
        const reads = new Map<string, { n: number; ms: number; max: number }>();
        const undo = watchReads(reads);
        const changed = new Map<string, number>();
        const count = (what: string) => changed.set(what, (changed.get(what) ?? 0) + 1);
        const named = (n: Node) => `${n.nodeName.toLowerCase()}.${(n as Element).classList?.[0] ?? ''}`;
        const mo = new MutationObserver((list) => {
          for (const m of list) {
            if (m.type === 'attributes') count(`${named(m.target)} ${m.attributeName}`);
            else if (m.type === 'characterData') count('text');
            for (const a of m.addedNodes) count(`+${named(a)}`);
            for (const a of m.removedNodes) count(`-${named(a)}`);
          }
        });
        if (value.endsWith('/m')) mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
        const from = performance.now();
        let before = from;
        const step = () => {
          const now = performance.now();
          gaps.push(now - before);
          before = now;
          if (now - from < parseInt(value)) return void requestAnimationFrame(step);
          undo();
          timing = false;
          mo.disconnect();
          if (changed.size) say(`changed ${[...changed].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([k, n]) => `${k} ${n}`).join(', ')}`);
          const total = now - from;
          gaps.sort((a, b) => a - b);
          const q = (p: number) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))].toFixed(1);
          say(`frames ${gaps.length} in ${Math.round(total)} ms (${((gaps.length * 1000) / total).toFixed(1)}/s), p50 ${q(0.5)} p95 ${q(0.95)} p99 ${q(0.99)} max ${q(1)}, over 12 ms ${gaps.filter((g) => g > 12).length}, over 20 ms ${gaps.filter((g) => g > 20).length}, at ${Math.round(scrollerOfPage()?.scrollTop ?? -1)}`);
          for (const [site, r] of [...reads].sort((a, b) => b[1].ms - a[1].ms).slice(0, 8)) say(`read ${site}: ${r.n}, ${r.ms.toFixed(1)} ms, max ${r.max.toFixed(1)}`);
        };
        requestAnimationFrame(step);
        return;
      }
      case 'where': {
        const page = scrollerOfPage();
        if (!page) return say('where: no page');
        const strip = document.querySelector<HTMLElement>('.ps-whose');
        const box = strip?.getBoundingClientRect();
        const cards = [...document.querySelectorAll<HTMLElement>('.plugin-surface [data-at]')].map((c) => Number(c.dataset.at));
        const title = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
        const top = page.getBoundingClientRect().top;
        say(
          `where ${Math.round(page.scrollTop)} of ${page.scrollHeight - page.clientHeight}, strip ${JSON.stringify(title(strip))} at ${box ? `${Math.round(box.top)}..${Math.round(box.bottom)}` : '-'} over ${Math.round(top)}, ` +
            `cards ${cards.length} ${Math.min(...cards)}..${Math.max(...cards)}, keyboard ${title(document.activeElement?.closest('[data-at]')) || '-'}`,
        );
        return;
      }
      case 'focus': {
        const card = [...document.querySelectorAll<HTMLElement>('.plugin-surface [data-at]')].find((c) => c.textContent?.includes(value));
        (card?.matches('button') ? card : card?.querySelector<HTMLElement>('button'))?.focus();
        if (!card) say(`focus ${value}: not there`);
        return;
      }
      case 'key': document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: value, code: value, bubbles: true, cancelable: true })); return;
      case 'report': {
        await setDebugLog(true);
        for (const line of JSON.stringify(await buildReport(), null, 1).split(/\n|\\n/)) console.log(`[report] ${line}`);
        return;
      }
      case 'reload': say('reload'); location.reload(); return;
      case 'sid': say(`mpv sid ${await getProperty('sid', 'string').catch((e) => `failed ${e}`)}`); return;
      case 'log': break;
      default: say(`unknown step ${what}`); return;
    }
  } catch (e) {
    say(`${what} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (plugins.error) say(`error ${plugins.error}`);
  const { shown, open } = pluginSection;
  const film = pluginSourceOf(player.filePath);
  const list = plugins.list.map((p) => {
    const state = plugins.states[p.manifest.id];
    return `${p.manifest.id}@${p.manifest.version}:${p.problem ? `broken(${p.problem})` : p.on ? 'on' : 'off'}:${p.level}:${state?.phase === 'failed' ? `failed(${state.end.reason} ${state.end.detail})` : (state?.phase ?? '-')}:[${p.origins.join(' ')}]`;
  });
  const store = (key: string) => localStorage.getItem(key) ?? '';
  const kept = Array.from({ length: localStorage.length }, (_, i) => store(localStorage.key(i) as string)).join();
  say(
    `${what} | list ${list.join(' ') || '-'} | ask ${plugins.ask?.kind ?? '-'} | section ${open ? `${open.plugin}/${open.section}` : '-'} title ${JSON.stringify(shown?.title ?? '')} drawn ${shown?.drawn ? 1 : 0} error ${JSON.stringify(shown?.error ?? '')} nodes ${shown?.el.querySelectorAll('*').length ?? 0} text ${JSON.stringify((shown?.el.textContent ?? '').replace(/\s+/g, ' ').slice(0, 200))}` +
      ` | film ${film ? `${film.key} start ${film.start.pos}` : '-'} at ${player.timePos.toFixed(1)}/${player.duration.toFixed(1)} title ${JSON.stringify(player.mediaTitle ?? '')} | positions ${store('frameplayer.positions').slice(0, 300)} | address kept ${film && kept.includes(film.url) ? 'YES' : 'no'}` +
      ` | chapters ${player.chapters.length}${player.chaptersFromService ? ' (service)' : ''} | subs ${player.subTracks.map((t) => `${t.id}${t.selected ? '*' : ''}:${t.lang ?? ''}:${t.external ? 'ext' : 'own'}`).join(' ') || '-'} | skip ${endOfFile.hint ? `${endOfFile.hint.kind} ${endOfFile.hint.start.toFixed(0)}-${endOfFile.hint.end.toFixed(0)}` : '-'} | opening ${opening.busy ? 'busy' : 'idle'} file ${player.hasFile ? 'yes' : 'no'} | osd ${JSON.stringify(osd()?.text ?? '')}`,
  );
}
