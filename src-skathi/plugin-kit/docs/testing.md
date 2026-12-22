# Testing a plugin

`@frameplayer/plugin/test` runs a plugin in a test, without the player. The plugin is built as `fp-plugin build`
builds it, and its module runs in the test's process as it runs in its isolate; what it draws is read into a tree of
nodes the test looks through and presses. The player around it is pretended: its stores and the keychain are kept in
memory, the films it is asked to play are kept in a list, and the network is a `fetch` the test gives, reached only at
`hosts` of `plugin.json` and the addresses the test allows; one to a host of `mediaHosts` alone is refused, as in the player.

It tests the plugin, not the player: nothing is drawn or laid out, and the player's own checks of each prop are not
made. `fp-plugin validate` and a run in the player are still the last word.

Requires `@frameplayer/plugin` 0.1.0-beta.2 or newer. In an older project, update it first:
`bun add -d @frameplayer/plugin@beta`.

```js
// tests/plugin.test.js — run with `bun test`
import { expect, test } from 'bun:test';
import { startPlugin } from '@frameplayer/plugin/test';

const films = [{ id: 'f1', title: 'The General' }];
const service = async (url) => {
  const { pathname } = new URL(url);
  if (pathname === '/films') return Response.json(films);
  return new Response('not found', { status: 404 });
};

test('a film is played from its card', async () => {
  const run = await startPlugin({ fetch: service });
  try {
    const page = await run.mount();                    // the first section of plugin.json
    await run.until(() => page.query('card'));         // its first request has been answered
    await page.press('card', 'The General');
    await page.press('button', run.strings.play);
    expect(run.opened[0].key).toBe('f1');
    expect(run.errors).toEqual([]);
  } finally {
    await run.stop();
  }
});
```

## Starting

`startPlugin(options)` builds the plugin in `dir` (the current folder unless said) and starts it:

| Option | What it is |
|---|---|
| `dir` | The plugin's folder. |
| `locale` | The viewer's language; `en` unless said. `t()` gives its words, English for what it lacks, as in the player. |
| `fetch` | Answers the plugin's requests. A request to anything but a host of `plugin.json` or of `origins` is refused before it gets here, as the player refuses it. The plugin's module has a `fetch` of its own, so this one may call the global `fetch`: a test server of your own on loopback. Cookies a server sets are kept by host and sent back. |
| `storage`, `synced`, `secrets` | What `storage`, `storage.synced` and `secrets` hold at the start. |
| `origins`, `granted` | Addresses the viewer has allowed (`app.origins`), and the one just allowed (`app.granted`). |
| `withhold` | Permissions of `plugin.json` the viewer did not allow: the plugin meets the refusal it would in the player, and `app.allowed` answers `false`. |
| `requestOrigin` | The viewer's answer when the plugin asks for an address; `false` unless said. |
| `capabilities` | What `player.capabilities()` answers. |
| `openExternal` | Called when the plugin opens a page in the browser. The address is checked by the player's rule, against `origins` and `granted`: an address in digits that an allowed name leads to counts only if the test lists it there too. The viewer's press and the limit of three a minute are not checked. |

What it gives back keeps what the plugin did: `opened` (every film given to `player.open`), `toasts`, `external`
(pages it opened), `asked` (addresses it asked for), `catalog`, `log`, `errors` (what the player would show as the
plugin's error), and `storage`, `synced` and `secrets` as they stand, which a test may also change between steps.
`strings` are the plugin's words in the language of the run, so a test finds a button by what it says in any language.

- `run.mount(target)` draws a section by its id (the first one of the manifest unless said), or
  `{ kind: 'settings' }`, or `{ kind: 'search', query: 'river' }`. It gives the surface.
- `run.open({ key, source })` asks `open` for a film, as the history and the queue do; `prepare: true` as the player
  asks for the next episode.
- `run.playback({ type: 'ended', key, source })` tells `playback` of a film; the other fields have defaults.
- `run.setLocale('ru')` is the viewer changing the player's language.
- `run.until(() => …)` waits until the function answers something true and gives it back, or fails after two seconds
  (`{ timeout }`). A function that throws counts as a no, so `until(() => page.find('card'))` waits for a card.
- `run.stop()` takes everything down. Call it at the end of every test, in a `finally`.

## Finding and pressing

A surface finds a node by its tag (`'button'` or `'fp-button'`) and, optionally, by its words, props it must have,
or a test of its own:

```js
page.find('button', run.strings.play)       // its label, title, name, value or the words in it
page.find('button', { icon: 'refresh' })    // these props
page.find('card', (card) => card.props.title.startsWith('The'))
page.query('message')                       // null when there is none; `find` throws and prints what is drawn
page.all('card').length
```

A node has its `tag`, its `props` as the player was sent them, the `text` in it, its `kids` and `parent`, and
`listens`, the events the plugin hears on it. `page.text` is the whole surface, one line a node: print it when a test
cannot find what it looks for.

Each action sends what the player sends, and settles once the plugin has drawn its answer. What the plugin then asks of
the network may take longer: wait for its result with `until`.

| Action | What the viewer did |
|---|---|
| `press(node)` | Pressed a button or a card. A button with `submit` sends its form, with the values of the named fields in it. A disabled or a busy one throws. |
| `type(node, text)` | Typed into an `fp-input`. |
| `choose(node, value)` | Chose in an `fp-select` or `fp-tabs`; a value that is not among the choices throws. |
| `action(node, id)` | Pressed one of the `actions` of an `fp-detail`; one that is not there, disabled or busy throws. |
| `menu(node, id)` | Chose an item of an `fp-card`'s `menu` in the card's menu. One that is not there throws, and so does a disabled card or one without `onmenu`, where the player opens no menu. |
| `toggle(node, checked)` | Turned an `fp-switch` on or off. |
| `submit(node)` | Sent a form, or pressed Enter in a field. |
| `fire(node, event, fields)` | Anything else: `fire('grid', 'end')` for the next page, `fire('detail', 'back')`. |

Each takes a node, or a tag and a match: `press('button', run.strings.play)`.
