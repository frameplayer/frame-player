/** `bun run test`: the version order the beta page's links are chosen by. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareVersions, newestInFeed } from './release-v2.ts'

test('versions in semantic order, pre-releases numerically', () => {
  assert.ok(compareVersions('2.0.0-beta.100', '2.0.0-beta.99') > 0)
  assert.ok(compareVersions('2.0.0-beta.9', '2.0.0-beta.10') < 0)
  assert.ok(compareVersions('2.0.0', '2.0.0-beta.100') > 0)
  assert.ok(compareVersions('2.0.1-beta.1', '2.0.0') > 0)
  assert.ok(compareVersions('2.0.0-beta.1', '2.0.0-beta') > 0)
  assert.ok(compareVersions('2.0.0-beta.1', '2.0.0-alpha.5') > 0)
  assert.equal(compareVersions('2.0.0-beta.7', '2.0.0-beta.7'), 0)
})

test('the newest version a feed lists, whatever the order', () => {
  const feed = {
    Assets: [
      { Version: '2.0.0-beta.100', Type: 'Full' },
      { Version: '2.0.0-beta.98', Type: 'Full' },
      { Version: '2.0.0-beta.99', Type: 'Delta' },
    ],
  }
  assert.equal(newestInFeed(feed), '2.0.0-beta.100')
})

test('a feed with nothing usable names no version', () => {
  for (const feed of [null, {}, { Assets: [] }, { Assets: 'x' }, { Assets: [{ Version: 7 }, { Version: '../x' }] }]) {
    assert.equal(newestInFeed(feed), null)
  }
})
