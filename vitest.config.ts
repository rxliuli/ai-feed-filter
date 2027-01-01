import { defineConfig, type TestProjectConfiguration } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { playwright } from '@vitest/browser-playwright'

export const projects: TestProjectConfiguration[] = [
  {
    root: import.meta.dirname,
    plugins: [react()] as any,
    resolve: {
      tsconfigPaths: true,
    },
    optimizeDeps: {
      include: ['@webext-core/messaging', '@webext-core/messaging/page'],
    },
    test: {
      name: 'twitter-filter:browser',
      exclude: ['**/*.unit.test.ts', '**/*.e2e.test.{ts,tsx}', 'node_modules/**'],
      browser: {
        provider: playwright(),
        enabled: true,
        // https://vitest.dev/guide/browser/playwright
        instances: [{ browser: 'chromium', headless: true }],
      },
    },
  },
  {
    root: import.meta.dirname,
    resolve: {
      tsconfigPaths: true,
    },
    optimizeDeps: {
      include: ['@webext-core/messaging', '@webext-core/messaging/page'],
    },
    test: {
      name: 'twitter-filter:unit',
      include: ['**/*.unit.test.ts'],
      exclude: ['*.test.ts', '**/*.e2e.test.{ts,tsx}', 'node_modules/**'],
    },
  },
]

export default defineConfig({
  test: {
    projects,
  },
})
