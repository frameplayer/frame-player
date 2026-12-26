import { describe, expect, it } from 'vitest';
import { BAR_STYLES, DENSITIES, PREVIEW_PLACES, TRANSPORTS, WIDTHS, resolve, withPick, type Picks } from './appearance';
import { PICTURE_H, PICTURE_W, REST_W, TITLE_W, TRANSPORT_W, VOLUME_W, lookPicture } from './look-picture';

const picture = (picks: Picks, row = true) => lookPicture(resolve(picks), resolve(withPick(picks, 'bar', 'glass')), row);

const all: Picks[] = BAR_STYLES.flatMap((bar) =>
  WIDTHS.flatMap((width) =>
    PREVIEW_PLACES.flatMap((preview) =>
      TRANSPORTS.flatMap((transport) => DENSITIES.map((density): Picks => ({ bar, width, preview, transport, density }))),
    ),
  ),
);

describe("the settings' small player", () => {
  it('keeps every part inside the picture, and the clusters apart, in every look', () => {
    for (const picks of all) {
      for (const row of [true, false]) {
        const p = picture(picks, row);
        const name = JSON.stringify({ ...picks, row });
        for (const b of [p.panel, p.plate, p.frame]) {
          expect(b.x, name).toBeGreaterThanOrEqual(0);
          expect(b.y, name).toBeGreaterThanOrEqual(0);
          expect(b.x + b.w, name).toBeLessThanOrEqual(PICTURE_W);
          expect(b.y + b.h, name).toBeLessThanOrEqual(PICTURE_H);
        }
        const spans = [
          [p.volume.x, VOLUME_W],
          [p.transport.x, TRANSPORT_W],
          [p.rest.x, REST_W],
        ].sort((a, b) => a[0] - b[0]);
        for (let i = 1; i < spans.length; i++) expect(spans[i][0] - spans[i - 1][0] - spans[i - 1][1], name).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it("keeps the seek preview off the film's title in the bar", () => {
    for (const width of WIDTHS) {
      const p = picture({ width, title: 'both' });
      expect(p.title.x).toBe(p.panel.x + p.panel.w / 2);
      expect(p.text.x - p.title.x, width).toBeGreaterThanOrEqual(80);
      expect(p.titleLeft.x).toBeGreaterThan(p.elapsed.x);
      expect(p.frame.x - p.titleLeft.x - TITLE_W, width).toBeGreaterThanOrEqual(8);
    }
  });

  it('fades the panel in where it stands: the classic bar has the box its panel will have', () => {
    for (const picks of all) {
      const classic = picture({ ...picks, bar: 'minimal' });
      for (const bar of ['glass', 'matte'] as const) expect(classic.panel).toEqual(picture({ ...picks, bar }).panel);
    }
  });

  it('hardly moves the row between the classic bar and a panel across the window', () => {
    const a = picture({ bar: 'minimal' });
    const b = picture({ bar: 'glass' });
    expect(Math.abs(a.transport.y - b.transport.y)).toBeLessThanOrEqual(8);
    expect(a.transport.x).toBe(b.transport.x);
  });

  it('never runs the edge of the panel through the text of the preview', () => {
    for (const picks of all) {
      const look = resolve(picks);
      if (look.bar === 'minimal' || look.preview === 'near') continue;
      for (const row of [true, false]) {
        const { text, panel, track } = picture(picks, row);
        if (look.preview === 'above') expect(text.y + text.h).toBeLessThan(panel.y);
        else {
          expect(text.y).toBeGreaterThan(panel.y);
          expect(text.y + text.h).toBeLessThan(track.y);
        }
      }
    }
  });
});
