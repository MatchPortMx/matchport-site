import cronWorker from './cron'

/**
 * Thin entrypoint for `worker-cron/wrangler.jsonc` (`main: src/index.ts`).
 *
 * workerd accepts ONLY handler exports from the main module (fetch,
 * scheduled, … or the default handler object) — the testable named exports
 * (`runRetention`, the alert helpers, the SQL constants, …) live in
 * `./cron.ts` and the tests import them from there. This file must stay a
 * pass-through: it re-exports the default `scheduled` handler and NOTHING
 * else, or `wrangler dev` rejects the worker at startup.
 */
export default cronWorker
