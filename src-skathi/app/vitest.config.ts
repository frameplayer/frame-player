/** Version 2's unit tests, run from this folder. Separate from `vite.config.ts`, which `sk` reads. */
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  plugins: [svelte({ compilerOptions: { hmr: false } })],
  resolve: {
    alias: {
      $lib: here('src/lib'),
      $host: here('src/host'),
      // Node has none of the host's modules (`src/host/native-absent.ts` says what stands in).
      'native:mpv': here('src/host/native-absent.ts'),
      'native:cast': here('src/host/native-absent.ts'),
      'native:torrents': here('src/host/native-absent.ts'),
      'native:catalog': here('src/host/native-absent.ts'),
      'native:subtitles': here('src/host/native-absent.ts'),
      'native:neural': here('src/host/native-absent.ts'),
      'native:ytdlp': here('src/host/native-absent.ts'),
      'native:share': here('src/host/native-absent.ts'),
      'native:plugins': here('src/host/native-absent.ts'),
      'native:importv1': here('src/host/native-absent.ts'),
      '@skathi-native/runtime': here('src/host/native-absent.ts'),
      'skathi:app': here('src/host/native-absent.ts'),
      'skathi:os': here('src/host/native-absent.ts'),
      'skathi:runtime': here('src/host/native-absent.ts'),
      'skathi:isolator': here('src/host/native-absent.ts'),
      'skathi:network': here('src/host/native-absent.ts'),
      'skathi:power': here('src/host/native-absent.ts'),
    },
    // The browser build of svelte: `svelte/internal/client`, which is what a
    // compiled `.svelte.ts` imports. Without it node resolves the server build
    // and `$state` becomes a no-op that silently reports stale values.
    conditions: ['browser'],
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['src/lib/test-setup.ts'],
  },
});
