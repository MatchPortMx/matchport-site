import { defineConfig } from 'drizzle-kit'

/**
 * drizzle-kit configuration (PR-4 / plan §8, ⚙️M3).
 *
 * - `npx drizzle-kit generate` (schema → SQL) never opens a connection: the
 *   DATABASE_URL fallback below only exists so generation works without any
 *   env var set.
 * - `npx drizzle-kit migrate` (applying the journaled migrations) connects
 *   using DATABASE_URL from the environment — local dev and CI point it at
 *   an ephemeral/throwaway Postgres (see docs/migrations.md for the local
 *   docker command).
 * - PRODUCTION applies use the Neon owner DSN supplied by the operator at
 *   apply time — passed as DATABASE_URL on the command line, never stored in
 *   this file, the repo, or any committed artifact. LOGIN roles
 *   (landing_rw / landing_cron / app_ro) are created once in the Neon
 *   console by Daniel, never in SQL or in this repo.
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url:
      process.env.DATABASE_URL ??
      'postgres://postgres:postgres@localhost:5432/postgres',
  },
})
