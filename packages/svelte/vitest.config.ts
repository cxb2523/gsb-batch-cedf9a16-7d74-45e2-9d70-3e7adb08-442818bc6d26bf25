import { fileURLToPath } from 'node:url'

import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

// See the root vitest.config.mts for why the bare `svelte` specifier is
// aliased to the client runtime (Svelte 4's exports map selects the SSR
// runtime under Node conditions, whose onMount is a no-op). The core alias
// points at source so this standalone suite does not depend on a prior build.
const svelteClientEntry = fileURLToPath(
  new URL('../../node_modules/svelte/src/runtime/index.js', import.meta.url),
)
const coreSourceEntry = fileURLToPath(new URL('../core/src/index.ts', import.meta.url))

export default defineConfig({
  plugins: [svelte({ hot: false, preprocess: vitePreprocess() })],
  resolve: {
    alias: [
      { find: /^svelte$/, replacement: svelteClientEntry },
      { find: /^@manapotion\/core$/, replacement: coreSourceEntry },
    ],
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.{test,spec}.ts'],
  },
})
