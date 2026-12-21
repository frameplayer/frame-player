import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRepoStars, readStars, sky } from './stars.ts'

test('a count is a positive whole number or nothing', () => {
  assert.equal(readRepoStars({ stargazers_count: 145 }), 145)
  assert.equal(readRepoStars({ message: 'API rate limit exceeded' }), null)
  assert.equal(readStars({ stars: 146 }), 146)
  for (const bad of [null, {}, { stars: '145' }, { stars: 0 }, { stars: 1.5 }]) assert.equal(readStars(bad), null)
})

test('the sky has a spark for each star, and one more star moves none of them', () => {
  for (const layout of ['wide', 'phone'] as const) {
    const now = sky(145, layout)
    assert.equal(now.match(/<use /g)?.length, 145)
    assert.ok(sky(146, layout).startsWith(now))
  }
})
