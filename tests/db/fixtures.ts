import { Client } from 'pg'

/**
 * Shared fixtures for the tests/db suite (PR-4 / plan §8).
 *
 * The suite runs against an ephemeral Postgres (docker container locally,
 * postgres:17 service in CI) prepared by tests/db/global-setup.ts in this
 * exact order: connect as superuser → reset the ephemeral schema → create
 * the three test roles → `npx drizzle-kit migrate` (child_process). Every
 * test file skips itself when DATABASE_URL is unset, so a bare
 * `npx vitest run` stays green — CI always provides the service.
 */

/**
 * Passwords for the local test LOGIN roles. MUST stay in sync with
 * scripts/db-test-roles.mjs (CI / runbook role creation) and the
 * drop/create pattern in tests/db/global-setup.ts. Local throwaway
 * fixtures, not secrets: they only ever authenticate against a local
 * ephemeral container — production roles come from the Neon console
 * (docs/migrations.md).
 */
export const TEST_ROLE_PASSWORDS = {
  landing_rw: 'landing_rw-local-test',
  landing_cron: 'landing_cron-local-test',
  app_ro: 'app_ro-local-test',
} as const

export type TestRole = keyof typeof TEST_ROLE_PASSWORDS

/** Superuser connection (the migration/seed/reset identity). */
export function superClient(): Client {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set')
  return new Client({ connectionString: url })
}

/** Login as one of the test roles (host/port/database taken from DATABASE_URL). */
export function roleClient(role: TestRole): Client {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set')
  const parsed = new URL(url)
  return new Client({
    host: parsed.hostname,
    port: Number(parsed.port || 5432),
    database: parsed.pathname.replace(/^\//, ''),
    user: role,
    password: TEST_ROLE_PASSWORDS[role],
  })
}

/** Minimal valid pre_registration seed (tests override what they need). */
export async function seedLead(
  client: Client,
  lead: {
    email: string
    status?: 'pending' | 'confirmed' | 'suppressed'
    roleHint?: string
    volumen?: string
  },
): Promise<string> {
  const confirmedAt =
    lead.status === 'confirmed' ? new Date().toISOString() : null
  const res = await client.query(
    `INSERT INTO pre_registrations
       (email, full_name, company_name, phone, role_hint, status, volumen,
        confirmed_at, consent_aviso_version, consent_terms_version,
        consent_at, consent_ip, consent_user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, now(), '192.0.2.10', 'vitest')
     RETURNING id`,
    [
      lead.email,
      'Prueba Vitest',
      'Empresa Vitest SA de CV',
      '+52 5512345678',
      lead.roleHint ?? 'transportista_empresa',
      lead.status ?? 'pending',
      lead.volumen ?? null,
      confirmedAt,
      'AP-INT-2026-11-v0.1',
    ],
  )
  return res.rows[0].id
}
