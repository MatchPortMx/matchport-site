import { defineConfig } from '@playwright/test'

/**
 * Playwright base config — created in PR-3, first exercised by the a11y
 * spec (tests/a11y.spec.ts); e2e specs arrive in PR-8 (plan §7 PR-3).
 *
 * The webServer serves the LOCAL build (dist/client) through the
 * dependency-free scripts/serve-dist.mjs — no `serve`/`http-server` dep.
 */
export default defineConfig({
  testDir: 'tests',
  // Playwright owns *.spec.ts only; vitest owns *.test.ts (vitest.config.ts).
  testMatch: /.*\.spec\.ts/,
  timeout: 30_000,
  fullyParallel: true,
  use: {
    baseURL: 'http://127.0.0.1:4321',
  },
  webServer: {
    command: 'node scripts/serve-dist.mjs',
    url: 'http://127.0.0.1:4321',
    reuseExistingServer: !process.env.CI,
    timeout: 10_000,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
})
