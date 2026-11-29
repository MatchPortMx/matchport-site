import type { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { roleClient, seedLead, superClient } from './fixtures'

/**
 * drizzle/0001_app_read_access.sql: the confirmed_leads view as the real app
 * (role app_ro) sees it — exactly the 11 locked columns (plan §5) and only
 * status='confirmed' rows. The view is NOT security_invoker, so app_ro reads
 * confirmed rows through the owner's privileges without any base-table
 * access.
 *
 * Skipped (green, zero failures) when DATABASE_URL is unset, so a bare
 * `npx vitest run` stays green — CI always provides the postgres service
 * (tests/db/global-setup.ts prints the skip message; vitest.config.ts).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'drizzle migrations: confirmed_leads view (tests/db)',
  () => {
    let client: Client

    beforeEach(async () => {
      client = superClient()
      await client.connect()
      await client.query('TRUNCATE pre_registrations, consent_evidence')
    })

    afterEach(async () => {
      await client.end()
    })

    it('view.confirmed_leads_columns_exact', async () => {
      const ro = roleClient('app_ro')
      await ro.connect()
      try {
        // Column metadata comes back even from an empty view.
        const res = await ro.query('SELECT * FROM confirmed_leads')
        expect(res.fields.map((f) => f.name)).toEqual([
          'id',
          'email',
          'full_name',
          'company_name',
          'phone',
          'role_hint',
          'tractocamiones',
          'gps',
          'volumen',
          'consent_aviso_version',
          'confirmed_at',
        ])
        // Explicit negatives: consent evidence and token material must NOT be
        // exposed through the view (locked column set, plan §5).
        const names = res.fields.map((f) => f.name)
        expect(names).not.toContain('consent_ip')
        expect(names).not.toContain('consent_user_agent')
        expect(names).not.toContain('confirmation_token_hash')
      } finally {
        await ro.end()
      }
    })

    it('view.confirmed_leads_returns_only_confirmed_rows_as_app_ro', async () => {
      // One pending lead (with outstanding token material) …
      await client.query(
        `INSERT INTO pre_registrations
         (email, full_name, phone, role_hint, status,
          confirmation_token_hash, confirmation_sent_at, confirmation_expires_at,
          consent_aviso_version, consent_terms_version,
          consent_at, consent_ip, consent_user_agent)
       VALUES ('pendiente@example.com', 'Pendiente', '+52 5512345678',
               'transportista_empresa', 'pending',
               decode('a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90','hex'),
               now(), now() + interval '48 hours',
               'AP-INT-2026-11-v0.1', 'TC-2026-11-v0.1',
               now(), '192.0.2.10', 'vitest')`,
      )
      // … and one confirmed lead the app may see.
      await seedLead(client, {
        email: 'confirmado@example.com',
        status: 'confirmed',
      })
      // Suppressed rows are equally invisible to the app.
      await seedLead(client, {
        email: 'suprimido@example.com',
        status: 'suppressed',
      })

      const ro = roleClient('app_ro')
      await ro.connect()
      try {
        const res = await ro.query(
          'SELECT email FROM confirmed_leads ORDER BY email',
        )
        expect(res.rows.map((r) => r.email)).toEqual(['confirmado@example.com'])
      } finally {
        await ro.end()
      }
    })
  },
)
