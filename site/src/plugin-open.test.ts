import assert from 'node:assert/strict'
import { test } from 'node:test'
import { opensItself, type Arrival } from './plugin-open.ts'

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const at = (over: Partial<Arrival> = {}): Arrival => ({ type: 'navigate', referrer: 'https://github.com/', here: 'https://frameplayer.app/plugins/org.example.shelf/install', userAgent: MAC, touch: 0, ...over })

test('a link from anywhere opens the player, and so does the address typed in or loaded again', () => {
  assert.equal(opensItself(at()), true)
  assert.equal(opensItself(at({ referrer: '' })), true)
  assert.equal(opensItself(at({ type: 'reload', referrer: 'https://frameplayer.app/ru/plugins/org.example.shelf/install' })), true)
  assert.equal(opensItself(at({ referrer: 'https://frameplayer.app/plugins/org.example.shelf' })), true)
  assert.equal(opensItself(at({ referrer: 'https://frameplayer.app/plugins/org.example.other/install' })), true)
})

test('coming back and changing the language do not ask a second time', () => {
  assert.equal(opensItself(at({ type: 'back_forward' })), false)
  assert.equal(opensItself(at({ referrer: 'https://frameplayer.app/ru/plugins/org.example.shelf/install' })), false)
  assert.equal(opensItself(at({ here: 'https://frameplayer.app/zh/plugins/org.example.shelf/install', referrer: 'https://frameplayer.app/plugins/org.example.shelf/install' })), false)
})

test('a phone or a tablet has no player to open', () => {
  assert.equal(opensItself(at({ touch: 5 })), false)
  assert.equal(opensItself(at({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1' })), false)
  assert.equal(opensItself(at({ userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36' })), false)
})
