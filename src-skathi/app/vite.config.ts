// The Skathi CLI builds through Vite when the app root has this file. `$lib` is spelled out here
// because this build is not SvelteKit's; `$host` is the layer the page reaches the host through.
//
// No `dedupe`: every module of the page is under this folder and resolves its packages from this
// folder's node_modules, so nothing can arrive twice.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // FP_ONBOARDING=always at build time: a payload that opens onboarding at every start without a
  // file (src/shell/look.ts).
  define: {
    __FP_ONBOARDING__: JSON.stringify(process.env.FP_ONBOARDING ?? ''),
  },
  resolve: {
    alias: [
      { find: /^\$lib$/, replacement: here('src/lib') },
      { find: /^\$lib\/(.*)$/, replacement: `${here('src/lib')}/$1` },
      { find: /^\$host\/(.*)$/, replacement: `${here('src/host')}/$1` },
    ],
  },
});
