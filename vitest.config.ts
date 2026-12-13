import { configDefaults, defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'happy-dom',
    // Native Node transport tests patch built-ins and must run under node:test.
    exclude: [...configDefaults.exclude, 'tools/garmin-private-worker/*.test.mjs'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
})
