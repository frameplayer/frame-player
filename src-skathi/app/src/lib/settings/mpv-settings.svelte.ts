/// The mpv-backed half of the settings dialog: the rows that are lines of mpv.conf (`SETTINGS`), their
/// current values, and what the Video, Audio and Subtitles tabs need to draw and change them.
///
/// A class the dialog instantiates, not a module's store: it has to start empty on every opening, or the
/// HDR readout would announce a display change made while the sheet was closed.
import { untrack } from 'svelte';
import { mpvConfSet } from '$host/mpv';
import { hdrStatus } from '$host/system';
import { command, getProperty } from '$host/mpv';

import { refreshAudioOutput } from '$lib/audio-output.svelte';
import { setHdrHint } from '$lib/hdr-output.svelte';
import { refreshLeveling } from '$lib/leveling.svelte';
import { motionBlendingChosen } from '$lib/motion.svelte';
import { IS_MAC } from '$lib/platform';
import { t, type MessageKey } from '$lib/i18n.svelte';
import { mpvLangValue, parseLangList } from '$lib/languages';
import { player, readList, startPlayer } from '$lib/player.svelte';
import { showOsd } from '$lib/osd.svelte';
import { opacityOf, withOpacity } from '$lib/settings/sub-color';

/// One row of the settings dialog, a line of mpv.conf. v = null means the player's default: no line. A pill
/// picks one of several named values, a slider covers a continuous range.
interface SettingBase {
  /// Which section it appears in. Only the three that hold mpv settings.
  tab: 'video' | 'audio' | 'subs';
  /// The section inside the tab: the `set-group` headings.
  group: 'picture' | 'decode' | 'online' | 'output' | 'volume' | 'track' | 'choice' | 'look' | 'fonts';
  key: string;
  /// The label's key, which is also the row's name in the search (sections.ts).
  id: MessageKey;
  label: string;
  hint?: string;
  /// Value applied live when the setting is reset to the default.
  liveDefault: string;
  /// Drawn on Windows only (`MpvRows`); the search's row says `win` too (sections.ts).
  windowsOnly?: true;
}
interface SegmentedDef extends SettingBase {
  kind: 'segmented';
  options: { v: string | null; label: string }[];
}
/// Vertical, because the labels are device names, and the list is of any length.
interface DeviceDef extends SettingBase {
  kind: 'devices';
}
/// An **ordered** list of content languages (`alang`, `slang`): mpv takes a priority list, and "Japanese,
/// else English" is the ordinary case for anime.
interface LangsDef extends SettingBase {
  kind: 'langs';
}
interface TextDef extends SettingBase {
  kind: 'text';
  placeholder: string;
}
export interface SliderDef extends SettingBase {
  kind: 'slider';
  min: number;
  max: number;
  step: number;
  /// Digits in the readout. The step has to divide the distance from `min` to `liveDefault` exactly, or
  /// dragging back to the default is impossible and the mpv.conf line never clears.
  decimals: number;
  suffix?: string;
  /// The option is a color and the slider is its alpha, in percent — see
  /// `sub-color.ts`. `liveDefault` is then mpv's default color.
  opacity?: true;
}
/// An option that is either on or mpv's default: on writes `key=on`, off clears the line.
interface SwitchDef extends SettingBase {
  kind: 'switch';
  on: string;
}
export type SettingDef = SegmentedDef | DeviceDef | LangsDef | TextDef | SliderDef | SwitchDef;

const CONF_WRITE_MS = 400;

export class MpvSettings {
  // $derived, so switching the language re-renders the labels.
  SETTINGS: SettingDef[] = $derived([
    {
      // The host reads this option to choose the output (hdr-output.svelte.ts): `no` is SDR on any display,
      // and no line at all is Auto. An `auto` line shows as Auto.
      kind: 'segmented',
      tab: 'video',
      key: 'target-colorspace-hint',

      group: 'picture',
      id: 'vset.hdr',
      label: t('vset.hdr'),
      liveDefault: 'auto',
      options: [
        { v: 'no', label: t('vset.hdr_sdr') },
        { v: null, label: t('vset.hdr_auto') },
      ],
      hint: t(IS_MAC ? 'vset.hdr_hint_mac' : 'vset.hdr_hint_win'),
    },
    {
      kind: 'segmented',
      tab: 'video',
      key: 'tone-mapping',

      group: 'picture',
      id: 'vset.tonemap',
      label: t('vset.tonemap'),
      liveDefault: 'spline',
      options: [
        { v: null, label: 'spline' },
        { v: 'bt.2446a', label: 'bt.2446a' },
        { v: 'bt.2390', label: 'bt.2390' },
      ],
      hint: t('vset.tonemap_hint'),
    },
    {
      // When the film's rate does not divide the display's, a refresh between two frames shows a blend of
      // them (mpv's `tscale`) instead of one frame held for an uneven number of refreshes. The host reads the
      // option back and then draws every refresh (vsync_pace.rs). Windows only: the macOS host plays with
      // `video-sync=audio`, where mpv cannot blend.
      kind: 'switch',
      tab: 'video',
      key: 'interpolation',

      group: 'picture',
      id: 'vset.interp',
      label: t('vset.interp'),
      liveDefault: 'no',
      on: 'yes',
      windowsOnly: true,
      hint: t('vset.interp_hint'),
    },
    {
      kind: 'segmented',
      tab: 'video',
      key: 'ytdl-format',

      group: 'online',
      id: 'vset.quality',
      label: t('vset.quality'),
      // Empty is the hook's own choice, on YouTube the best there is: 4K, and every seek pays for it.
      liveDefault: '',
      options: [
        { v: null, label: t('vset.quality_best') },
        { v: 'bestvideo[height<=?1080]+bestaudio/best', label: '1080p' },
        { v: 'bestvideo[height<=?720]+bestaudio/best', label: '720p' },
      ],
      hint: t('vset.quality_hint'),
    },
    {
      kind: 'segmented',
      tab: 'video',
      key: 'hwdec',

      group: 'decode',
      id: 'vset.hwdec',
      label: t('vset.hwdec'),
      liveDefault: 'auto-safe',
      // auto-safe takes the hardware only where mpv is confident about the decoder and output pairing, and
      // may silently fall back to software (on 4K60, seconds per exact seek). "VideoToolbox only" bypasses
      // that caution. What was chosen is shown at the bottom of this dialog (`hwdec-current`).
      options: IS_MAC
        ? [
            { v: null, label: t('vset.hwdec_auto') },
            { v: 'videotoolbox', label: t('vset.hwdec_vt') },
            { v: 'no', label: t('vset.hwdec_sw') },
          ]
        : [
            { v: null, label: t('vset.hwdec_auto') },
            { v: 'no', label: t('vset.hwdec_sw') },
          ],
    },
    {
      kind: 'devices',
      tab: 'audio',
      key: 'audio-device',

      group: 'output',
      id: 'vset.device',
      label: t('vset.device'),
      liveDefault: 'auto',
      hint: t('vset.device_hint'),
    },
    {
      kind: 'segmented',
      tab: 'audio',
      key: 'audio-spdif',

      group: 'output',
      id: 'vset.spdif',
      label: t('vset.spdif'),
      liveDefault: '',
      options: [
        { v: null, label: t('vset.spdif_off') },
        { v: 'ac3,eac3', label: 'AC3/EAC3' },
        { v: 'ac3,eac3,truehd', label: '+ TrueHD' },
      ],
      hint: t('vset.spdif_hint'),
    },
    {
      kind: 'segmented',
      tab: 'audio',
      key: 'replaygain',

      group: 'volume',
      id: 'vset.replaygain',
      label: t('vset.replaygain'),
      liveDefault: 'no',
      options: [
        { v: null, label: t('vset.replaygain_off') },
        { v: 'track', label: t('vset.replaygain_track') },
        { v: 'album', label: t('vset.replaygain_album') },
      ],
      hint: t('vset.replaygain_hint'),
    },
    {
      kind: 'langs',
      tab: 'audio',
      key: 'alang',

      group: 'track',
      id: 'vset.alang',
      label: t('vset.alang'),
      liveDefault: '',
      hint: t('vset.lang_hint'),
    },
    {
      kind: 'langs',
      tab: 'subs',
      key: 'slang',

      group: 'choice',
      id: 'vset.slang',
      label: t('vset.slang'),
      liveDefault: '',
      hint: t('vset.lang_hint'),
    },
    {
      kind: 'segmented',
      // mpv's own option rather than selection logic of ours, which would fight `select_default_track` and
      // the remembered track. The choices are `no`/`forced`/`yes` and the default is **yes**.
      tab: 'subs',
      key: 'subs-with-matching-audio',

      group: 'choice',
      id: 'vset.subs_matching',
      label: t('vset.subs_matching'),
      liveDefault: 'yes',
      options: [
        { v: null, label: t('vset.subs_matching_yes') },
        { v: 'forced', label: t('vset.subs_matching_forced') },
        { v: 'no', label: t('vset.subs_matching_no') },
      ],
      hint: t('vset.subs_matching_hint'),
    },
    {
      kind: 'segmented',
      // `sid=no` rather than an `slang` value: sub-auto selects external files whatever the languages.
      tab: 'subs',
      key: 'sid',

      group: 'choice',
      id: 'vset.subs_default',
      label: t('vset.subs_default'),
      liveDefault: 'auto',
      options: [
        { v: null, label: t('vset.subs_on') },
        { v: 'no', label: t('vset.subs_off') },
      ],
    },
    {
      kind: 'slider',
      tab: 'subs',
      key: 'sub-scale',

      group: 'look',
      id: 'vset.sub_scale',
      label: t('vset.sub_scale'),
      // `sub-ass-override` is `scale` by default, so this reaches ASS subtitles too.
      liveDefault: '1',
      min: 0.5,
      max: 2,
      step: 0.05,
      decimals: 2,
      suffix: '×',
    },
    {
      kind: 'text',
      tab: 'subs',
      key: 'sub-font',
      group: 'fonts',
      id: 'vset.sub_font',
      label: t('vset.sub_font'),
      liveDefault: 'sans-serif',
      placeholder: t('vset.sub_font_default'),
      hint: t('vset.sub_font_hint'),
    },
    {
      kind: 'slider',
      tab: 'subs',
      key: 'sub-pos',

      group: 'look',
      id: 'vset.sub_pos',
      label: t('vset.sub_pos'),
      liveDefault: '100',
      min: 0,
      max: 150,
      step: 1,
      decimals: 0,
      hint: t('vset.sub_pos_hint'),
    },
    {
      kind: 'slider',
      tab: 'subs',
      key: 'sub-border-size',

      group: 'look',
      id: 'vset.sub_border',
      label: t('vset.sub_border'),
      // 1.65 is mpv's default, and the step has to land on it for "back to default" to be reachable.
      liveDefault: '1.65',
      min: 0,
      max: 5,
      step: 0.05,
      decimals: 2,
    },
    {
      kind: 'segmented',
      tab: 'subs',
      key: 'sub-border-style',

      group: 'look',
      id: 'vset.sub_style',
      label: t('vset.sub_style'),
      liveDefault: 'outline-and-shadow',
      options: [
        { v: null, label: t('vset.sub_style_outline') },
        { v: 'background-box', label: t('vset.sub_style_box') },
      ],
      hint: t('vset.sub_style_hint'),
    },
    {
      kind: 'slider',
      tab: 'subs',
      key: 'sub-color',

      group: 'look',
      id: 'vset.sub_text_opacity',
      label: t('vset.sub_text_opacity'),
      liveDefault: '#FFFFFFFF',
      opacity: true,
      // Not to zero: invisible text is "subtitles off", which has its own row.
      min: 10,
      max: 100,
      step: 1,
      decimals: 0,
      suffix: '%',
    },
    {
      kind: 'slider',
      tab: 'subs',
      key: 'sub-back-color',

      group: 'look',
      id: 'vset.sub_back_opacity',
      label: t('vset.sub_back_opacity'),
      // mpv's default, 0xAF of 255.
      liveDefault: '#AF000000',
      opacity: true,
      min: 0,
      max: 100,
      step: 1,
      decimals: 0,
      suffix: '%',
      hint: t('vset.sub_back_opacity_hint'),
    },
  ]);

  settingsValues = $state<Record<string, string | null>>({});

  // While the display under the window is in SDR, HDR output is impossible, which the dialog says.
  displayHdr = $state<{ supported: boolean; enabled: boolean } | null>(null);
  /// Read when the dialog opens: mpv builds this list lazily, on the first read, so there is nothing to
  /// observe.
  audioDevices = $state<{ name: string; description: string }[]>([]);

  /**
   * Output devices, deduplicated by what they are called: mpv lists a device once per audio output that can
   * reach it, `coreaudio`, `coreaudio_exclusive` and `avfoundation` on macOS, with identical descriptions.
   * The first wins, which is mpv's preferred output. Exclusive mode is given up on purpose: it takes the
   * device away from every other app, and mpv.conf can still name it.
   */
  async loadAudioDevices(create = false) {
    // mpv is created on the first open, and only the Audio tab, which shows the list, creates it to have one.
    // Untracked: the settings sheet calls this from the effect that also loads mpv.conf, and mpv starting
    // must not re-run that load over a value edited moments ago.
    if (!untrack(() => player.ready)) {
      if (!create || !(await startPlayer())) return;
    }
    const all = await readList('audio-device-list', async (base) => {
      const name = await getProperty(`${base}/name`, 'string').catch(() => null);
      if (!name) return null;
      const description = await getProperty(`${base}/description`, 'string').catch(() => null);
      return { name, description: description?.trim() || name };
    }).catch(() => []);
    const seen = new Set<string>();
    this.audioDevices = all.filter((device) => {
      if (seen.has(device.description)) return false;
      seen.add(device.description);
      return true;
    });
  }

  /// The last read of the display's HDR state started, and the last one taken: a slow read may finish after a
  /// newer one and must not overwrite it.
  #hdrAsked = 0;
  #hdrTaken = 0;

  async refreshHdrStatus() {
    const seq = ++this.#hdrAsked;
    const st = await hdrStatus();
    // A newer read, even one that came back unknown, makes an older one stale.
    if (seq < this.#hdrTaken) return;
    this.#hdrTaken = seq;
    if (!st) return;
    const prev = this.displayHdr;
    this.displayHdr = st;
    // The hint is not set again here: the host follows the display itself, and reads the hint as the
    // viewer's choice.
    if (prev && prev.enabled !== st.enabled) showOsd(t(st.enabled ? 'osd.display_hdr' : 'osd.display_sdr'));
  }

  /// Pending mpv.conf writes: a slider fires on every pixel of the drag. One timer per key, or a second slider
  /// would cancel the first one's write.
  #confWrites = new Map<string, ReturnType<typeof setTimeout>>();

  setSetting(def: SettingDef, v: string | null, debounce = false) {
    this.settingsValues = { ...this.settingsValues, [def.key]: v };
    // apply live, without a restart
    const applied = command('set', [def.key, v ?? def.liveDefault]).catch(() => {});
    if (def.key === 'target-colorspace-hint') setHdrHint(v ?? def.liveDefault);
    // Off while smooth motion draws its own frames, and back to this after it.
    if (def.key === 'interpolation') void applied.then(() => motionBlendingChosen(v === 'yes'));
    // Another device has its own offset (audio-output.svelte.ts).
    if (def.key === 'audio-device') void applied.then(() => refreshAudioOutput());
    // Bitstreaming leaves the leveling filter nothing to work on (leveling.svelte.ts).
    if (def.key === 'audio-spdif') void applied.then(() => refreshLeveling());
    // persist into mpv.conf (surgically, leaving the rest alone)
    clearTimeout(this.#confWrites.get(def.key));
    const write = () => {
      this.#confWrites.delete(def.key);
      void mpvConfSet({ key: def.key, value: v }).catch((e) => {
        showOsd(t('osd.setting_failed'));
        console.warn('mpv_conf_set failed:', e);
      });
    };
    if (debounce) this.#confWrites.set(def.key, setTimeout(write, CONF_WRITE_MS));
    else write();
  }

  // ---- Content languages ---------------------------------------------------
  //
  // The list is *derived* from the mpv.conf line rather than kept beside it, so a value somebody typed into
  // their own mpv.conf shows up here.

  /// Which setting's language list is open for adding, one at a time, and what has been typed.
  langPickerFor = $state<string | null>(null);
  langQuery = $state('');

  langsOf(def: SettingDef): string[] {
    return parseLangList(this.settingsValues[def.key] ?? null);
  }

  /// An empty list clears the mpv.conf line rather than writing an empty one.
  setLangs(def: SettingDef, codes: string[]) {
    this.setSetting(def, codes.length ? mpvLangValue(codes) : null);
  }

  addLang(def: SettingDef, code: string) {
    this.setLangs(def, [...this.langsOf(def), code]);
    this.langPickerFor = null;
    this.langQuery = '';
  }

  removeLang(def: SettingDef, code: string) {
    this.setLangs(
      def,
      this.langsOf(def).filter((c) => c !== code),
    );
  }

  /// Clicking a chip makes it the preferred language: order is priority.
  promoteLang(def: SettingDef, code: string) {
    const codes = this.langsOf(def);
    if (codes[0] === code) return;
    this.setLangs(def, [code, ...codes.filter((c) => c !== code)]);
  }

  /// Current value of a slider: what mpv.conf says, or mpv's own default.
  sliderValue(def: SliderDef): number {
    const saved = this.settingsValues[def.key];
    if (def.opacity) return Math.min(def.max, Math.max(def.min, opacityOf(saved, def.liveDefault)));
    const value = Number(saved ?? def.liveDefault);
    return Number.isFinite(value) ? Math.min(def.max, Math.max(def.min, value)) : Number(def.liveDefault);
  }

  setSlider(def: SliderDef, value: number) {
    // mpv's own default removes the line from mpv.conf rather than pinning it. Snapped to the declared
    // precision: a range input can hand back 1.2000000000000002.
    const snapped = Number(value.toFixed(def.decimals));
    if (def.opacity) {
      // The color's own default, alpha and all, is no line at all; any other color the viewer wrote keeps
      // its RGB and takes the new alpha.
      const saved = this.settingsValues[def.key];
      const next = withOpacity(snapped, saved, def.liveDefault);
      this.setSetting(def, next === withOpacity(opacityOf(null, def.liveDefault), null, def.liveDefault) ? null : next, true);
      return;
    }
    const isDefault = Math.abs(snapped - Number(def.liveDefault)) < 1e-9;
    this.setSetting(def, isDefault ? null : String(snapped), true);
  }
}
