/** What the activity worker takes (activity/report.ts), against the report the player writes. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readReport } from '../activity/report.ts'

/** The player's own test writes this very report (`src-skathi/src/activity.rs`). */
const REPORT = JSON.parse(readFileSync(new URL('../../src-skathi/shared/activity-report.json', import.meta.url), 'utf8'))
const NOON = Date.parse('2026-12-20T12:00:00Z')

test('the player’s report is taken as it is', () => {
  assert.deepEqual(readReport(REPORT, NOON), REPORT)
})

test('a day either side of the server’s is taken, one further is not', () => {
  for (const day of ['2026-12-19', '2026-12-21']) assert.equal(typeof readReport({ ...REPORT, day }, NOON), 'object', day)
  for (const day of ['2026-12-18', '2026-12-22', '20.12.2026', 20261220]) assert.equal(readReport({ ...REPORT, day }, NOON), 'day')
})

test('only releases of version 2 have a number to count under', () => {
  assert.equal(typeof readReport({ ...REPORT, version: '2.0.1' }, NOON), 'object')
  for (const version of ['2.0.0-dev', '1.53.1', '2.0.0-beta.1; DROP', '', null]) {
    assert.equal(readReport({ ...REPORT, version }, NOON), 'version')
  }
})

test('a field outside its list, missing or unknown refuses the report', () => {
  assert.equal(readReport({ ...REPORT, platform: 'linux' }, NOON), 'platform')
  assert.equal(readReport({ ...REPORT, age: '12 days' }, NOON), 'age')
  assert.equal(readReport({ ...REPORT, first: 1 }, NOON), 'first')
  assert.equal(readReport({ ...REPORT, newWeek: undefined }, NOON), 'newWeek')
  assert.equal(readReport({ ...REPORT, v: 2 }, NOON), 'v')
  assert.equal(readReport({ ...REPORT, id: 'x' }, NOON), 'unknown field')
  for (const body of [null, [], 'x']) assert.equal(readReport(body, NOON), 'not an object')
})
