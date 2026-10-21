import { defineConfig } from '@playwright/test'

export default defineConfig({
  timeout: 60_000,
  reporter: process.env.CI ? 'github' : 'list',
  projects: [
    // Plain Node tests for pure logic (segmenter, prompts, storage).
    { name: 'unit', testDir: 'tests/unit' },
    // Drives the built Electron app. Run `pnpm build` first (pnpm test:e2e does this).
    { name: 'e2e', testDir: 'tests/e2e', workers: 1 },
  ],
})
