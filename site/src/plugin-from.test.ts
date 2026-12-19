import assert from 'node:assert/strict'
import { test } from 'node:test'
import { namedBy, repositoryLink } from './plugin-from.ts'

test('the fragment names a repository, and nothing else is taken for one', () => {
  for (const good of ['#anna/shelf', '#Anna-1/frameplayer-plugin.shelf_2', '#anna%2Fshelf', '#anna/shelf/']) assert.equal(namedBy(good, []).kind, 'repository', good)
  for (const bad of ['', '#', '#anna', '#/shelf', '#anna/..', '#anna/shelf/releases', '#-anna/shelf', '#anna/shelf?x=1', '#anna/shelf&url=x', '#anna/<b>', '#javascript:alert(1)', '#https://github.com/anna/shelf', '#anna/%', '#top']) {
    assert.equal(namedBy(bad, []).kind, 'none', bad)
  }
})

test('a repository, or all of an owner, can be taken off the page', () => {
  assert.equal(namedBy('#Anna/Shelf', ['anna/shelf']).kind, 'blocked')
  assert.equal(namedBy('#anna/other', ['anna/shelf']).kind, 'repository')
  assert.equal(namedBy('#anna/other', ['Anna/*']).kind, 'blocked')
  assert.equal(namedBy('#annabel/other', ['anna/*']).kind, 'repository')
})

test('the button names the repository alone', () => {
  assert.equal(repositoryLink('anna/shelf'), 'frameplayer2://plugin/install?github=anna/shelf')
})
