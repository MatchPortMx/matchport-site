# Database migrations runbook (PR-4 / plan §8)

How migrations are produced, applied and reviewed — locally, in CI, and in
production (Neon). This is the operator runbook; the repo files it describes
are `src/db/schema.ts`, `drizzle.config.ts` and the `drizzle/` directory.

## Layout

| Path                                                                 | What it is                                                                |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `src/db/schema.ts`                                                   | drizzle pg-core schema — the source of truth `drizzle-kit generate` reads |
| `drizzle/0000_init.sql`                                              | `CREATE EXTENSION citext` + `pgcrypto`, both tables, CHECKs, 3 indexes    |
| `drizzle/0001_app_read_access.sql`                                   | `confirmed_leads` view + REVOKEs + GRANTs + `ALTER DEFAULT PRIVILEGES`    |
| `drizzle/meta/_journal.json` + `drizzle/meta/000{0,1}_snapshot.json` | the journal/snapshots `drizzle-kit migrate` consults — committed          |

`0000_init.sql` was **generated** from `src/db/schema.ts` with
`drizzle-kit generate` (the two `CREATE EXTENSION` lines are hand-added at
the top — drizzle-kit never emits them). `0001_app_read_access.sql` was
**authored** via `drizzle-kit generate --custom` so the view, grants and
default-privilege changes are a _journaled_ migration, exactly like a
generated one.

## Producing a new migration

- Table/column/index changes → edit `src/db/schema.ts`, then
  `npx drizzle-kit generate`. Review the emitted SQL before committing it.
- Anything drizzle-kit cannot express (views, roles/grants, extensions) →
  `npx drizzle-kit generate --custom` and author the SQL by hand. It lands in
  `meta/_journal.json` like any generated migration.

## Applying — the three rules

1. **Only `npx drizzle-kit migrate`** (with `DATABASE_URL` in the
   environment). It applies the journal atomically: drizzle-kit runs the
   whole pending batch in ONE transaction, so a single failing statement
   rolls the entire run back — 0000 included.
2. **Never `drizzle-kit push`** (ADR-005): push writes schema state directly,
   bypassing the journal, and permanently desyncs `migrate`.
3. **Never `psql -f drizzle/*.sql`**: a hand-dropped file also bypasses the
   journal — `migrate` would then either re-apply or skip statements whose
   effects already exist. (`psql` remains fine for read-only inspection.)

## Ordering: the LOGIN roles exist BEFORE 0001 is applied

`drizzle/0001_app_read_access.sql` references the three roles
(`GRANT … TO landing_rw/landing_cron/app_ro`, `ALTER DEFAULT PRIVILEGES …
FROM … app_ro, landing_cron`). Postgres raises
`ERROR: role "landing_rw" does not exist` when they are missing at migrate
time, and — because of the single-transaction batch — the whole apply fails.
Therefore:

- **Production (Neon):** Daniel creates `landing_rw`, `landing_cron` and
  `app_ro` **once, in the Neon console** (real passwords set there, never in
  SQL or in this repo) **before** the first `drizzle-kit migrate` against the
  production database. Roles are operational state, not migration content.
- **Local / CI:** `scripts/db-test-roles.mjs` creates the three roles as
  throwaway local fixtures (idempotent against a fresh database). CI's
  `unit` job runs it before its `npx drizzle-kit migrate` step; the vitest
  global setup (`tests/db/global-setup.ts`) runs the same drop/create
  pattern after resetting its ephemeral schema, then migrates.

Connection strings per role go into the Worker/app encrypted env (plan §4) —
never into the repo.

## Forward-only

drizzle emits no down migrations. A bad migration is **fixed by a new forward
migration** — never by editing an applied file, never by trying to roll back.
Because of that, take a **Neon branch / instant-restore point immediately
before every production apply** (plan ⚙️M4): that restore point is the
rollback posture for a forward-only toolchain.

## Production apply checklist (Neon — operator)

1. **Confirm the Neon Postgres major version** (dashboard). PG15+ already
   drops `CREATE`-to-`PUBLIC` on schema `public`; the explicit REVOKEs in
   0001 make the difference moot either way.
2. Create the restore point (branch or instant-restore) — see above.
3. Confirm the three LOGIN roles exist in the Neon console (ordering above).
4. Apply: `DATABASE_URL='<neon owner DSN>' npx drizzle-kit migrate` — the
   DSN is passed on the command line, never stored in the repo or in any
   committed artifact.
5. Verify: `\dp` in the Neon SQL editor (or a preview-branch run of the
   tests/db assertions) — app_ro holds only `SELECT` on `confirmed_leads`.

## Local dev loop

```sh
docker run -d --name matchport-pg -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:17
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres

node scripts/db-test-roles.mjs   # roles BEFORE migrate (ordering above)
npx drizzle-kit migrate          # applies the journal atomically

npx vitest run                   # tests/db: resets + re-migrates the
                                 # ephemeral DB itself, then asserts the
                                 # schema, view and grants
```

Any free host port works (e.g. `-p 5433:5432` when 5432 is already taken)
as long as `DATABASE_URL` matches it. When `DATABASE_URL` is unset the db
tests skip with a clear message — a bare `npx vitest run` stays green.
`.dev.vars.example` carries a commented `DATABASE_URL` placeholder for the
local loop (it is a CLI/test variable, not a Worker var — the Worker uses
`NEON_DATABASE_URL_RW`).

## Least-privilege map (what 0001 grants)

| Role                             | Granted                                                                                                  | Explicitly NOT                                                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `landing_rw` (Worker write path) | `USAGE` schema `public`; `SELECT, INSERT, UPDATE` on `pre_registrations`; `INSERT` on `consent_evidence` | no `DELETE`; nothing on the view                                                                            |
| `landing_cron` (retention cron)  | `USAGE` schema `public`; `SELECT, DELETE` on `pre_registrations`                                         | no writes; nothing on `consent_evidence` or the view                                                        |
| `app_ro` (real app, Phase 2)     | `USAGE` schema `public`; `SELECT` on `confirmed_leads`                                                   | **no privilege on either base table**                                                                       |
| `PUBLIC`                         | nothing                                                                                                  | all three relations revoked; `CREATE` on schema `public` revoked; default privileges revoke future defaults |

`app_ro` reads confirmed rows through the non-`security_invoker` view (owner
privileges) without base-table access. The `tests/db` suite enforces exactly
this: the view's 11 locked columns, only `status='confirmed'` rows, the
denials for `app_ro`/`PUBLIC`, and the CHECK constraints — see
`tests/db/*.test.ts`.
