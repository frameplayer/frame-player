import assert from 'node:assert/strict'
import { test } from 'node:test'
import { namedBy, releaseOf, repositoryLink } from './plugin-from.ts'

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

test('the page offers the button only where a release has the plugin, as the player takes it', () => {
  const release = (names: string[], more = {}) => ({ assets: names.map((name) => ({ name })), ...more })
  assert.equal(releaseOf([]), 'none')
  assert.equal(releaseOf({ message: 'API rate limit exceeded' }), 'none')
  assert.equal(releaseOf([release(['source.zip'])]), 'none', 'a release without a package')
  assert.equal(releaseOf([release(['shelf-0.1.0.fpplugin'], { draft: true })]), 'none', 'a draft nobody can download')
  assert.equal(releaseOf([release(['notes.txt']), release(['Shelf-0.1.0.FPPLUGIN'])]), 'ready', 'an older release with one')
  assert.equal(releaseOf([release(['shelf-0.2.0-beta.1.fpplugin'], { prerelease: true })]), 'ready', 'a plugin still in its betas')
  assert.equal(releaseOf([release(['a.fpplugin', 'b.fpplugin'])]), 'several')
  // A full release comes before a newer pre-release.
  assert.equal(releaseOf([release(['a.fpplugin', 'b.fpplugin'], { prerelease: true }), release(['shelf-0.1.0.fpplugin'])]), 'ready')
  // GitHub's latest, pinned by its author, is taken before the list.
  assert.equal(releaseOf([release(['a.fpplugin', 'b.fpplugin'])], release(['shelf-0.1.0.fpplugin'])), 'ready')
  assert.equal(releaseOf([release(['shelf-0.2.0.fpplugin'])], release(['a.fpplugin', 'b.fpplugin'])), 'several')
  assert.equal(releaseOf([release(['shelf-0.2.0.fpplugin'])], release(['notes.txt'])), 'ready', 'a latest without one goes to the list')
  // One the player would take and refuse: too big, or a digest it does not read. No older release stands in.
  const one = (asset: object) => [{ assets: [{ name: 'shelf-0.2.0.fpplugin', ...asset }] }, release(['shelf-0.1.0.fpplugin'])]
  assert.equal(releaseOf(one({ size: 17 * 1024 * 1024 })), 'unusable')
  assert.equal(releaseOf(one({ digest: 'sha512:00' })), 'unusable')
  assert.equal(releaseOf(one({ size: 12, digest: `sha256:${'AB'.repeat(32)}` })), 'ready')
  assert.equal(releaseOf(one({ size: 12, digest: null })), 'ready', 'an upload from before GitHub gave digests')
})
