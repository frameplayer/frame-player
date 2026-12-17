import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keepsTheKey } from './target.ts'

test('the key goes out encrypted, or stays on this machine', () => {
  for (const ok of ['wss://relay.example', 'ws://localhost:8787', 'ws://127.0.0.1:8080', 'ws://[::1]:1']) {
    assert.equal(keepsTheKey(ok), true, ok)
  }
  for (const no of ['ws://relay.example', 'ws://localhost:@relay.example', 'ws://localhost.relay.example', 'wss://a:b@relay.example', 'http://localhost', 'relay']) {
    assert.equal(keepsTheKey(no), false, no)
  }
})
