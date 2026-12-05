import { fileURLToPath } from 'node:url'

import { svelte, vitePreprocess } from '@sveltejs/vite-plugin-svelte'
import react from '@vitejs/plugin-react-swc'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

// Runs the co-located lifecycle tests of every workspace package. The core
// package also has its own vitest.config.ts for running its suite standalone.
// Alias the workspace package to its source so wrapper tests exercise the
// fixed core implementation without needing a rebuild first.
const coreSourceEntry = fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url))

// Svelte 4's package "exports" resolves the bare `svelte` entry to its SSR
// runtime under Node conditions (whose onMount is a no-op); the client
// runtime is only selected by the "browser" condition that Vitest's Node
// runner does not apply. Point the exact specifier at the client runtime so
// component lifecycle (onMount cleanup wiring) works in jsdom tests.
const svelteClientEntry = fileURLToPath(
  new URL('./node_modules/svelte/src/runtime/index.js', import.meta.url),
)

export default defineConfig({
  plugins: [react(), vue(), svelte({ hot: false, preprocess: vitePreprocess() })],
  resolve: {
    alias: [
      { find: /^@manapotion\/core$/, replacement: coreSourceEntry },
      { find: /^svelte$/, replacement: svelteClientEntry },
    ],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    // Broad default-style glob so co-located package tests and any
    // acceptance/spec files added by verification are all collected. The
    // built-in exclude still skips node_modules and dist.
    include: ['**/*.{test,spec}.{ts,tsx}'],
  },
})
