# What of Svelte works

Each line is a test in `test/svelte-features.test.mjs`.

| Works | |
|---|---|
| Runes | `$state` (also deep, in lists and objects given to a prop), `$derived`, `$effect`, `$props`, `$bindable` |
| Blocks | `{#if}`, `{#each}` keyed or not and with `{:else}`, `{#key}`, `{#await}`, `{#snippet}`, `{@render}`, `{@const}` |
| Components | children, snippets, context, `bind:` between your own components, a component in a variable, `<svelte:element>`, `<svelte:boundary>`, a spread |
| Modules | stores, classes with `$state` fields, `.svelte.ts`, TypeScript, `onMount`, `tick` |

| Refused by the build | Instead |
|---|---|
| `bind:` on a tag, `bind:this` | `value={text} oninput={(e) => (text = e.value)}` |
| `transition:`, `in:`, `out:`, `animate:` | nothing: the player moves things itself |
| `use:`, `{@attach}` | nothing: there is no element |
| `<svelte:window>`, `<svelte:document>`, `<svelte:body>`, `<svelte:head>` | nothing: there is no page |
| `{@html}`, HTML tags | the `fp-` tags; the message names the nearest |
| `<style>`, `class`, `style` | the props of the tag: `tone`, `size`, `gap` |
| `on:press`, `onclick` | `onpress` |
| `export let` | `$props()` |
| Node's modules | `fetch`, `storage` |

What the build cannot see, a tag or a prop worked out while running, is left out by the player and counted.

Two things differ from a page:

- **A field's text belongs to the player.** The viewer's typing is never held up by the plugin. `oninput` comes
  with the newest text, so a slow handler misses the steps between, never the end. Setting `value` to something
  else (clearing it, changing its case) works. Do it in the handler itself. After an `await` the viewer may have typed on,
  and the player cannot tell a late answer from a new one: keep `e.value` at once, and set the answer only when the
  text is still the one you asked about.
- **An error outside a `<svelte:boundary>` while drawing ends that page**, and the player offers to start it again. An
  error in a handler is written to the log and changes nothing.
