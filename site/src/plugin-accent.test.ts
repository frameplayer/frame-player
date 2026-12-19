import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contrast, installFill, installStyle, oklab, tileStyle } from './plugin-accent.ts'

const OWN = '#4d4ad7'
const white = (colour: string): number => contrast(colour, '#ffffff')
const hue = (colour: string): number => {
  const [, a, b] = oklab(colour)
  return (Math.atan2(b, a) * 180) / Math.PI
}

test('a light colour is darkened until white is legible on it, and no further', () => {
  for (const [accent, rest] of [['#22b8c9', '#008391'], ['#e5a00d', '#9f6d00'], ['#00a4dc', '#007fac'], ['#aa5cc3', '#a456bd'], ['#e91e63', '#e61860']] as const) {
    assert.equal(installFill(accent).rest, rest, accent)
    assert.ok(white(rest) >= 4.5 && white(rest) < 4.6, `${accent}: ${white(rest)}`)
    assert.ok(Math.abs(hue(accent) - hue(rest)) < 4, `${accent}: its hue is kept`)
  }
  // One white can be read on already is the author's own.
  for (const accent of ['#7a3cc8', '#c2185b', OWN]) assert.equal(installFill(accent).rest, accent)
})

test("a colour that would no longer be the plugin's gives way to the player's own, as no colour does", () => {
  for (const accent of ['#f5c518', '#a3e635', '#ffffff', '#ffb300', undefined]) assert.equal(installFill(accent).rest, OWN, accent)
  assert.match(installStyle(), /^--btn:#4d4ad7;--btn-fg:#ffffff;/)
})

test('white is legible on every colour there is, under the pointer and pressed too', () => {
  for (let i = 0; i < 4096; i++) {
    const accent = `#${[i >> 8, (i >> 4) & 15, i & 15].map((c) => c.toString(16).repeat(2)).join('')}`
    const { rest, hover, active } = installFill(accent)
    for (const fill of [rest, hover, active]) assert.match(fill, /^#[0-9a-f]{6}$/, accent)
    assert.ok(white(rest) >= 4.5, accent)
    assert.ok(white(hover) >= white(rest) && white(active) >= white(hover), accent)
  }
})

test("the tile takes the author's colour as it is, and has no style without one", () => {
  assert.equal(tileStyle('#f5c518'), '--accent:#f5c518')
  assert.equal(tileStyle(undefined), undefined)
})
