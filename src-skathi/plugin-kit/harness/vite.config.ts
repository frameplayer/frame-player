// The player's own components, from its own folder: `$lib` and `$host` mean what they mean there.
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const app = (path: string) => fileURLToPath(new URL(`../../app/src/${path}`, import.meta.url));

export default defineConfig({
  define: { __FP_ONBOARDING__: '""' },
  resolve: {
    alias: [
      { find: /^\$lib\/(.*)$/, replacement: `${app('lib')}/$1` },
      { find: /^\$host\/(.*)$/, replacement: `${app('host')}/$1` },
    ],
  },
});
