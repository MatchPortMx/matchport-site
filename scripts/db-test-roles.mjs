// Create the three Postgres LOGIN roles migration 0001 grants to —
// landing_rw, landing_cron, app_ro — BEFORE `npx drizzle-kit migrate` runs.
//
// ORDERING INVARIANT (docs/migrations.md): drizzle/0001_app_read_access.sql
// references the roles (GRANT … TO landing_rw/landing_cron/app_ro and ALTER
// DEFAULT PRIVILEGES … FROM … app_ro, landing_cron). When they are missing at
// migrate time Postgres raises `ERROR: role "landing_rw" does not exist` and
// drizzle-kit — which applies the whole pending batch in ONE transaction —
// rolls the entire run back, 0000 included.
//
// LOCAL TEST FIXTURES ONLY: these roles and passwords exist for the
// ephemeral local/CI Postgres. In production the three LOGIN roles are
// created once in the NEON CONSOLE by Daniel (real passwords there, never in
// this repo) BEFORE 0001 is applied — see docs/migrations.md. Never point
// this script at a production database.
//
// Idempotent against a FRESH database (the CI service container, a newly
// started docker container, or after tests/db/global-setup.ts reset the
// schema): DROP ROLE IF EXISTS no-ops and each CREATE runs once. On an
// already-migrated database Postgres refuses the DROP (`role … cannot be
// dropped because some objects depend on it`) — use a fresh container; the
// vitest global setup resets its own ephemeral database first.
//
// Usage:
//   DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres \
//     node scripts/db-test-roles.mjs
//
// The passwords below MUST stay in sync with tests/db/fixtures.ts (the test
// files connect as these roles) and tests/db/global-setup.ts (which re-runs
// this drop/create pattern after its schema reset).
import { Client } from 'pg'

const url = process.env.DATABASE_URL
if (!url) {
  console.error(
    'db-test-roles: DATABASE_URL is not set — export it first, e.g.',
    'DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres',
  )
  process.exit(1)
}

// Throwaway local values, not secrets: they only ever authenticate against a
// local throwaway container (see docs/migrations.md).
const ROLES = [
  { name: 'landing_rw', password: 'landing_rw-local-test' },
  { name: 'landing_cron', password: 'landing_cron-local-test' },
  { name: 'app_ro', password: 'app_ro-local-test' },
]

const client = new Client({ connectionString: url })
await client.connect()
for (const role of ROLES) {
  // Names/passwords are the constants defined right above — never user input.
  await client.query(`DROP ROLE IF EXISTS ${role.name}`)
  await client.query(
    `CREATE ROLE ${role.name} WITH LOGIN PASSWORD '${role.password}'`,
  )
  console.log(`db-test-roles: created ${role.name} (local test fixture)`)
}
await client.end()
