// SvelteKit's shell, by hand: `+layout.ts`'s side effects and `load()`, then `+layout` around
// `+page` (Root.svelte).
//
// The runtime's entry is imported before the shell: it installs the document (`toggleAttribute` and
// the rest of the DOM surface) that the shell's first lines write to.
import { mount } from '@skathi-native/runtime/svelte';
// An import from version 1 that waits for this start, merged into the stores before any module reads one.
import './shell/import-first';
import './shell/start';
import { load } from './routes/+layout';
import Root from './shell/Root.svelte';
import { loadDeclaredFonts } from './shell/fonts';
import { installBarPin } from './dev/bar-pin';
import { loadChosenFaces } from './lib/face.svelte';

installBarPin();
void load().then(() => {
  mount(Root);
  loadDeclaredFonts();
  loadChosenFaces();
});
