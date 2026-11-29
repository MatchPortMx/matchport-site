import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // `cloudflare:workers` is a virtual module supplied by the
    // @cloudflare/vite-plugin worker build (and by workerd in production) —
    // vitest runs under node, so alias it to a mutable in-memory stub the
    // endpoint tests install their mock bindings into.
    alias: {
      'cloudflare:workers': new URL(
        './tests/stubs/cloudflare-workers.ts',
        import.meta.url,
      ).pathname,
    },
  },
  test: {
    // Vitest owns *.test.ts (the `ci / unit` job); Playwright owns *.spec.ts
    // (the `ci / a11y` job — see playwright.config.ts). Without this include
    // vitest would also try to run the Playwright specs.
    include: ['tests/**/*.test.ts'],
    // tests/db hits a real Postgres prepared by tests/db/global-setup.ts:
    // the three LOGIN roles are created and `npx drizzle-kit migrate` is
    // applied ONCE per run, before any test file, in exactly that order —
    // migration 0001's `GRANT … TO landing_rw/landing_cron/app_ro` fails
    // with `role "landing_rw" does not exist` when the roles are missing at
    // migrate time (and drizzle-kit rolls the whole batch back). The suite
    // also seeds/deletes shared rows, so test FILES run serially.
    fileParallelism: false,
    // Always registered: the setup itself no-ops with a clear message when
    // DATABASE_URL is unset and every tests/db suite skips — a bare
    // `npx vitest run` stays green. CI always provides the postgres:17
    // service in the `unit` job.
    globalSetup: ['tests/db/global-setup.ts'],
  },
})
