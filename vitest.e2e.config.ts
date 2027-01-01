import { defineConfig } from 'vitest/config'

export default defineConfig({
  root: import.meta.dirname,
  test: {
    name: 'twitter-filter:e2e',
    environment: 'node',
    include: ['e2e/**/*.e2e.test.ts'],
    exclude: ['node_modules/**', '.output/**'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    sequence: {
      concurrent: false,
    },
  },
})
