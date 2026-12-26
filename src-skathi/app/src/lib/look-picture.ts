/**
 * Where everything stands in the small player of Settings → Appearance (LookPicture.svelte), for a
 * look. By arithmetic, in a picture 600 units wide: a change of look is the same parts with other
 * numbers, and each travels from where it was. Pure.
 *
 * The panel and the classic bar's shade are two layers that only fade: the panel keeps its box on a
 * bar without one (`panel`), so it comes in where it belongs.
 */
import { titleInBar, type Appearance } from './appearance';

export const PICTURE_W = 600;
export const PICTURE_H = 240;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LookPicture {
  panel: Box;
  /// The second by its right edge.
  elapsed: { x: number; y: number };
  total: { right: number; y: number };
  track: { x: number; y: number; w: number };
  /// By their left edge and their middle line.
  volume: { x: number; y: number };
  transport: { x: number; y: number };
  rest: { x: number; y: number };
  /// The seek preview: its plate (for `near` alone), its frame and its text, by the text's middle.
  plate: Box;
  frame: Box;
  text: { x: number; y: number; h: number };
  /// By its middle, and by its left edge where it starts at the left.
  title: { x: number; y: number };
  titleLeft: { x: number; y: number };
}

const INSET = 10;
const FLOATING_W = 320;
const PAD = 14;
export const TIME_W = 34;
export const TIME_H = 12;
export const TITLE_W = 120;
export const VOLUME_W = 68;
export const TRANSPORT_W = 76;
export const REST_W = 68;
export const FRAME = { w: 96, h: 54 };
const LINE = 14;
export const HOVER = 0.52;
/// With the film's title in the middle of the bar: beside it.
export const HOVER_ASIDE = 0.78;

/**
 * `panel`: the same picks on a panel bar, for the box the panel waits in while the bar is the
 * classic one. `row`: the preview's time and chapter in one row.
 */
export function lookPicture(look: Appearance, panel: Appearance, row: boolean): LookPicture {
  const classic = look.bar === 'minimal';
  const box = panelBox(classic ? panel : look);
  const compact = look.density === 'compact';
  const h = compact ? 46 : 62;
  const from = classic ? { x: PAD, w: PICTURE_W - 2 * PAD, y: PICTURE_H - h - 4 } : { x: box.x + PAD, w: box.w - 2 * PAD, y: box.y };
  const trackY = from.y + (compact ? 15 : 31);
  const rowY = from.y + (compact ? 33 : 46);
  const timeY = compact ? trackY - TIME_H / 2 : from.y + 9;
  const side = compact ? TIME_W + 4 : 0;
  const track = { x: from.x + side, y: trackY, w: from.w - 2 * side };

  const left = look.transport === 'left';
  const transport = { x: left ? from.x : from.x + (from.w - TRANSPORT_W) / 2, y: rowY };
  const volume = { x: left ? from.x + TRANSPORT_W + 16 : from.x, y: rowY };

  const x = track.x + track.w * (titleInBar(look.title) ? HOVER_ASIDE : HOVER);
  const textH = row ? LINE : 2 * LINE;
  const top = classic ? from.y + 2 : from.y;
  let frameBottom: number;
  let textY: number;
  if (look.preview === 'overlap') {
    frameBottom = top;
    textY = row ? top + 8 : top + 1;
  } else {
    // Over the bar's edge, or down by the track on the plate.
    textY = (look.preview === 'near' ? trackY - 13 : top - 8) - textH;
    frameBottom = textY - 4;
  }
  const frame = { x: x - FRAME.w / 2, y: frameBottom - FRAME.h, ...FRAME };
  const plate = { x: frame.x - 5, y: frame.y - 5, w: FRAME.w + 10, h: textY + textH + 4 - frame.y + 5 };

  return {
    panel: box,
    elapsed: { x: from.x, y: timeY },
    total: { right: from.x + from.w, y: timeY },
    track,
    volume,
    transport,
    rest: { x: from.x + from.w - REST_W, y: rowY },
    plate,
    frame,
    text: { x, y: textY, h: textH },
    title: { x: from.x + from.w / 2, y: timeY },
    titleLeft: { x: from.x + TIME_W + 8, y: timeY },
  };
}

function panelBox(look: Appearance): Box {
  const w = look.width === 'floating' ? FLOATING_W : PICTURE_W - 2 * INSET;
  const h = look.density === 'compact' ? 46 : 62;
  return { x: (PICTURE_W - w) / 2, y: PICTURE_H - INSET - h, w, h };
}
