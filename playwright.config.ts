import { defineConfig } from '@playwright/test'

const staticURL = 'http://127.0.0.1:4321'
const workerURL = 'http://localhost:8787'
const sinkPort = Number(process.env.CAPTURE_SINK_PORT ?? 8789)
if (!Number.isInteger(sinkPort) || sinkPort < 1024 || sinkPort > 65535)
  throw new Error('Invalid CAPTURE_SINK_PORT')
// Playwright's webServer setting is global. Start only the needed server(s)
// when running the documented exact-project commands, both on a bare run.
const selected = process.argv.flatMap((arg, index, args) =>
  arg === '--project'
    ? [args[index + 1]]
    : arg.startsWith('--project=')
      ? [arg.slice(10)]
      : [],
)
const staticOnly =
  selected.length > 0 && selected.every((name) => name === 'chromium')
const workerOnly =
  selected.length > 0 &&
  selected.every((name) => name === 'e2e' || name === 'abuse')

export default defineConfig({
  testDir: 'tests',
  testMatch: /.*\.spec\.ts/,
  timeout: 30_000,
  use: {
    actionTimeout: 5000,
    // Review fold ⚙️M2 (e2e diagnostics): traces are retained on failure and
    // screenshots captured only on failure (both land in test-results/);
    // the HTML reporter below writes playwright-report/. The e2e CI job
    // uploads both directories as artifacts, so a red run leaves evidence.
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // 'list' keeps the terminal output; the HTML report gives CI failures a
  // reviewable artifact. open: 'never' — never spawn a browser tab (CI).
  reporter: [['list'], ['html', { open: 'never' }]],
  // Browser traffic shares the local IP bucket; the suite itself tests
  // concurrent requests explicitly. A single worker also isolates sink resets.
  workers: 1,
  webServer: [
    ...(workerOnly
      ? []
      : [{ command: 'node scripts/serve-dist.mjs', url: staticURL }]),
    ...(staticOnly
      ? []
      : [
          {
            command: 'node tests/support/capture-sink-server.mjs',
            url: `http://127.0.0.1:${sinkPort}/health`,
          },
          {
            command: 'node tests/support/wrangler-dev.mjs',
            url: `${workerURL}/api/health`,
            timeout: 45_000,
            gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5000 },
          },
        ]),
  ],
  projects: [
    {
      name: 'chromium',
      testMatch: /[/\\]tests[/\\]a11y\.spec\.ts$/,
      use: { browserName: 'chromium', baseURL: staticURL },
    },
    {
      name: 'e2e',
      testMatch: '**/e2e/*.spec.ts',
      use: { browserName: 'chromium', baseURL: workerURL },
    },
    {
      name: 'abuse',
      testMatch: '**/abuse/*.spec.ts',
      use: { browserName: 'chromium', baseURL: workerURL },
    },
  ],
})
