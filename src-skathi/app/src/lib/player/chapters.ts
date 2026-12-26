/** Chapters: the list, their names, the skippable ones, and moving between them. */

import { demo } from '../demo.svelte';
import { command, getProperty } from '$host/mpv';

import { formatTime } from '../format';
import { t } from '../i18n.svelte';
import { latest } from '../latest';
import { showOsd } from '../osd.svelte';
import { pluginSourceOf } from '$lib/plugins/sources';
import { player, type Chapter } from './state.svelte';
import { readList } from './tracks';

// ---- Chapters -------------------------------------------------------------

/// As `trackReads`: `chapter-list` is not final at `file-loaded` for every container.
const chapterReads = latest();

/// mpv's placeholder for a chapter with no title. Unlike `track-list/N/title`, which is unavailable
/// for an untitled track, `chapter-list/N/title` reads back as this literal (mpv 0.41).
const MPV_UNNAMED = '(unnamed)';

export async function loadChapters() {
  // A demo's chapters are made up (demo.svelte.ts); its source has none to read.
  if (demo.on) return;
  const run = chapterReads.begin();
  // Asked of mpv rather than the mirror, since `file-loaded` can come before the path's
  // notification, and again after the read, so a list that straddles a file change is dropped.
  const of = await getProperty('path', 'string').catch(() => null);
  const list = await readList('chapter-list', async (base, index) => {
    // The read can also fail because the file went away underneath.
    const time = await getProperty(`${base}/time`, 'double').catch(() => null);
    if (time === null) return null;
    const raw = (await getProperty(`${base}/title`, 'string').catch(() => null))?.trim();
    const title = !raw || raw === MPV_UNNAMED ? null : raw;
    return { index, time, title } satisfies Chapter;
  }).catch(() => [] as Chapter[]);
  if (run.stale) return;
  const still = await getProperty('path', 'string').catch(() => null);
  if (run.stale || still !== of) return;
  // A stream with no chapters of its own (a server's transcode) takes the ones its plugin's service gave.
  const service = list.length ? [] : (pluginSourceOf(of)?.chapters ?? []);
  player.chapters = service.length ? service.map((c, index) => ({ index, time: c.start, title: c.title || null })) : list;
  player.chaptersFromService = service.length > 0;
  player.chaptersOf = of;
}

/// Formatted at the call site, so nameless chapters follow the interface language.
export function chapterTitle(chapter: Chapter): string {
  return chapter.title ?? t('chapter.generic', { n: chapter.index + 1 });
}

/// The chapter containing `time`, or null when the file has none.
export function chapterAt(time: number): Chapter | null {
  const list = player.chapters;
  for (let i = list.length - 1; i >= 0; i--) {
    if (time >= list[i].time) return list[i];
  }
  return list[0] ?? null;
}

/// Split by kind, because the button names what it skips.
export type SkipKind = 'intro' | 'recap' | 'preview' | 'trailer' | 'credits' | 'ad';

/**
 * Titles that announce a chapter as skippable. Matched against the **whole** title: a substring
 * search takes "Ending the war for good" for the credits and "титры" in "субтитры". An unusual name
 * offers no button, which is the harmless failure. The only decorations allowed are a leading index
 * ("01. Intro") and trailing punctuation ("Previously on…").
 */
const SKIP_ALTERNATIVES: ReadonlyArray<readonly [SkipKind, string]> = [
  // Intro first: the anchors make the kinds disjoint, and the order is a defense for "Opening
  // Credits" if a pattern loses them.
  [
    'intro',
    String.raw`intro(?:duction)?|opening(?:\s+(?:credits|titles?|sequence|theme|song))?|op\s*\d*|main\s+titles?|title\s+sequence|заставка|опенинг|вступление|(?:вступительные|начальные)\s+титры`,
  ],
  // The open-ended tails are bounded by a character budget and by the word cap in `skipKind`. `\b`
  // is ASCII-only in JS and useless after a Cyrillic letter: an explicit \s.
  [
    'recap',
    // Rips spell "re-cap" both ways.
    String.raw`re-?cap|previously(?:\s+on(?:\s+.{0,40})?)?|ранее\s+в(?:\s+.{0,40})?|в\s+предыдущих\s+сериях?|краткое\s+содержание|рекап`,
  ],
  [
    'preview',
    String.raw`(?:next\s+episode\s+)?preview|teaser|next\s+time(?:\s+on(?:\s+.{0,40})?)?|анонс|в\s+следующей\s+серии`,
  ],
  // Not a "preview": a chapter called "Trailer" on a disc rip is a promo for another film, not the
  // next episode's announcement.
  ['trailer', String.raw`trailers?|трейлеры?`],
  [
    'credits',
    String.raw`(?:end|ending|final|closing)?\s*credits|ending(?:\s+(?:song|theme))?|outro|ed\s*\d*|(?:финальные|заключительные|конечные)?\s*титры|концовка|эндинг`,
  ],
  [
    'ad',
    String.raw`ads?|advert(?:isement)?s?|sponsor(?:ed|ship)?|commercials?|реклама|спонсор`,
  ],
];

const SKIP_PATTERNS: ReadonlyArray<readonly [SkipKind, RegExp]> = SKIP_ALTERNATIVES.map(
  ([kind, alternatives]) =>
    [kind, new RegExp(String.raw`^\s*(?:\d{1,2}\s*[.)\-–—:]\s*)?(?:${alternatives})\s*[.!…]*\s*$`, 'i')] as const,
);

/// An announcement chapter names itself and stops; this keeps the open-ended tails off prose.
const SKIP_MAX_WORDS = 5;

/// What kind of skippable chapter this is, or null, as for one with no title.
export function skipKind(chapter: Chapter): SkipKind | null {
  const title = chapter.title;
  if (!title || title.split(/\s+/).length > SKIP_MAX_WORDS) return null;
  for (const [kind, pattern] of SKIP_PATTERNS) {
    if (pattern.test(title)) return kind;
  }
  return null;
}

/** What a seek waits for first (`frameStepBeforeSeek`), handed over by `initSeek`: frame-step imports the player. */
let beforeSeek: () => Promise<void> | null = () => null;
/** Told of every jump to a chapter. */
let onJump: () => void = () => {};

export function gateChapterSeeks(gate: () => Promise<void> | null, jumped: () => void): void {
  beforeSeek = gate;
  onJump = jumped;
}

/** A service's chapter seek sent and not yet seen in the position; it counts for so long at most. */
let pendingChapter: { path: string | null; index: number; at: number } | null = null;
const PENDING_CHAPTER_MS = 2000;

/** Any other seek supersedes a chapter asked for: a press after it goes on from where the position is. */
export function forgetPendingChapter() {
  pendingChapter = null;
}

/**
 * Jump to the start of a chapter, by index. Through the `chapter` property, an exact seek: with
 * ordered chapters (MKV) a chapter's content can live in another file, which only mpv's own chapter
 * seek handles.
 */
export function seekChapter(index: number) {
  const chapter = player.chapters[index];
  if (!chapter) return;
  onJump();
  // A service's chapters are not mpv's: their time is where to go.
  if (player.chaptersFromService) {
    // A seek as any other: a frame step under way hands mpv back first, or it would land a frame off the chapter.
    // A file opened during that wait is not sent this one's chapter.
    const path = player.filePath;
    const seek = () => (player.filePath === path ? command('seek', [String(chapter.time), 'absolute+exact']).catch(() => {}) : undefined);
    pendingChapter = { path, index, at: performance.now() };
    const settle = beforeSeek();
    void (settle ? settle.then(seek, () => {}) : seek());
  }
  else void command('set', ['chapter', String(index)]).catch(() => {});
  if (!player.chaptersFromService) player.chapterIndex = index;
  showOsd(chapterTitle(chapter), { sub: formatTime(chapter.time) });
}

/**
 * Previous/next chapter: the chapter it went to, or null. Clamped at both ends, since mpv's own
 * `add chapter ±1` walks off into the neighboring playlist entry; at the first one "previous"
 * restarts it. Called by `playback`'s `stepChapter` alone, which knows the television and the room.
 */
export function jumpChapter(delta: number): Chapter | null {
  if (!player.hasFile || player.chapters.length === 0) return null;
  // The mirror can be stale, and is -1 until mpv reports the first one: derived from the position.
  const reported = chapterAt(player.timePos)?.index ?? 0;
  // Reached: the request is answered, and a seek back later does not make it count again.
  if (pendingChapter?.index === reported) pendingChapter = null;
  // A service's chapter just asked for, before the position says it was reached: a second press goes on from it.
  const pending = pendingChapter && pendingChapter.path === player.filePath && pendingChapter.index !== reported && performance.now() - pendingChapter.at < PENDING_CHAPTER_MS ? pendingChapter.index : null;
  const current = player.chapterIndex >= 0 && !player.chaptersFromService
    ? player.chapterIndex
    : (pending ?? reported);
  const target = current + delta;
  if (target >= player.chapters.length) return null;
  seekChapter(Math.max(0, target));
  return player.chapters[Math.max(0, target)];
}
