import { spawnSync } from 'node:child_process'
import { Client } from 'pg'
import { TEST_ROLE_PASSWORDS } from './fixtures'

/**
 * Global setup for the tests/db suite (PR-4 / plan §8) — runs ONCE, before
 * any test file, in EXACTLY this order:
 *
 *   (a) connect to DATABASE_URL as the superuser;
 *   (b) create the test roles FIRST — migration 0001's
 *       `GRANT … TO landing_rw/landing_cron/app_ro` and its
 *       `ALTER DEFAULT PRIVILEGES … FROM … app_ro, landing_cron` FAIL when
 *       the roles do not exist at migrate time
 *       (`ERROR: role "landing_rw" does not exist`), and drizzle-kit applies
 *       the whole pending batch in one transaction, so the entire migrate
 *       run — 0000 included — rolls back. Created idempotently
 *       (DROP ROLE IF EXISTS …; CREATE ROLE … WITH LOGIN PASSWORD '…');
 *       these are LOCAL fixtures only: in production the three LOGIN roles
 *       come from the NEON CONSOLE (created by Daniel) BEFORE 0001 is
 *       applied — see docs/migrations.md.
 *   (c) THEN apply the journaled migrations with `npx drizzle-kit migrate`
 *       via child_process — never `psql -f`, never `drizzle-kit push`
 *       (docs/migrations.md).
 *   (d) then the tests run (serially — vitest.config.ts fileParallelism).
 *
 * When DATABASE_URL is unset this setup no-ops with a clear message and
 * every tests/db suite skips itself: a bare `npx vitest run` stays green.
 * CI always provides the postgres:17 service (the `unit` job).
 */
export default async function setup(): Promise<void> {
  const url = process.env.DATABASE_URL
  if (!url) {
    console.info(
      '[tests/db] DATABASE_URL is not set — skipping the database suite. ' +
        'To run it: docker run -d --name matchport-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:17, ' +
        'then DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npx vitest run ' +
        '(see docs/migrations.md for the full local loop).',
    )
    return
  }

  const client = new Client({ connectionString: url })
  await client.connect()

  // Reset the ephemeral database to empty. This suite's contract is a
  // throwaway Postgres (local docker container or the CI service) — never a
  // shared or production database. The cascade also drops every grant the
  // roles hold (and the citext/pgcrypto extensions), which is exactly what
  // makes the DROP ROLE IF EXISTS below succeed on re-runs — Postgres
  // otherwise refuses to drop a role that still holds privileges.
  // `drizzle-kit migrate` re-creates everything: extensions (0000), tables
  // (0000), view + grants (0001), journal state.
  await client.query('DROP SCHEMA IF EXISTS drizzle CASCADE')
  await client.query('DROP SCHEMA public CASCADE')
  await client.query('CREATE SCHEMA public')

  // (b) test roles — BEFORE the migration apply; see the header comment.
  for (const [role, password] of Object.entries(TEST_ROLE_PASSWORDS)) {
    // Names/passwords come from TEST_ROLE_PASSWORDS — never user input.
    await client.query(`DROP ROLE IF EXISTS ${role}`)
    await client.query(`CREATE ROLE ${role} WITH LOGIN PASSWORD '${password}'`)
  }
  await client.end()

  // (c) journaled migration apply — the same command CI and the runbook use.
  const migrated = spawnSync('npx', ['drizzle-kit', 'migrate'], {
    stdio: 'inherit',
    env: process.env,
  })
  if ((migrated.status ?? 1) !== 0) {
    throw new Error(
      `drizzle-kit migrate failed (exit ${migrated.status}) — the tests/db ` +
        'suite requires the journaled migrations applied via drizzle-kit ' +
        '(never psql -f; see docs/migrations.md)',
    )
  }
}
