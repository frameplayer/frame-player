import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRepoStars, readStars, ARCH, arch } from './stars.ts'

test('a count is a positive whole number or nothing', () => {
  assert.equal(readRepoStars({ stargazers_count: 145 }), 145)
  assert.equal(readRepoStars({ message: 'API rate limit exceeded' }), null)
  assert.equal(readStars({ stars: 146 }), 146)
  for (const bad of [null, {}, { stars: '145' }, { stars: 0 }, { stars: 1.5 }]) assert.equal(readStars(bad), null)
})

test('the arch has a mark for each star, and one more star moves none of them', () => {
  for (const layout of ['wide', 'phone'] as const) {
    const now = arch(145, layout)
    assert.equal(now.match(/#v2-(dot|spark)"/g)?.length, 145)
    assert.ok(arch(146, layout).startsWith(now))
    for (const [, x, y] of now.matchAll(/translate\(([\d.-]+) ([\d.-]+)\)/g)) {
      assert.ok(Number(x) > 0 && Number(x) < ARCH[layout].width && Number(y) > 0 && Number(y) < ARCH[layout].height)
    }
  }
})
