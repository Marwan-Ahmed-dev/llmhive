/// <reference types="vitest" />
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

// R7 (2026-07-12) — client test infrastructure. The dashboard has zero
// tests today; this wires up Vitest + Testing Library + jsdom so the new
// shell components (KeyPasteInput, AuthGate, Sidebar, CommandPalette,
// LiveStats, Toast) can be regression-tested in isolation.
//
// Mirrors the vite.config.ts setup: same React plugin, same @/* alias,
// same env. The actual app's index.html is not loaded; each test renders
// the components it cares about directly.

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    // Run in jsdom so React can mount and we can stub localStorage / window.
    environment: 'jsdom',
    // Match the server's serial policy — parallel file runs can race on
    // the global router state. Keep it small and predictable.
    fileParallelism: false,
    // A single test file rarely needs more than 5s. The global default is
    // 5s; we keep it explicit so the timeout is visible in this config.
    testTimeout: 5000,
    // Path to the setup file that registers @testing-library/jest-dom
    // matchers and any other global test setup.
    setupFiles: ['./src/test/setup.ts'],
    // CSS modules: many of our components import .css; jsdom doesn't
    // need real styles, just stub them.
    css: false,
  },
})
