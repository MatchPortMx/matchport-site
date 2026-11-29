import type { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { roleClient, superClient } from './fixtures'

/**
 * drizzle/0001_app_read_access.sql least-privilege posture (plan §8, 🔐M4):
 * app_ro may not touch either base table, and PUBLIC holds nothing after the
 * explicit REVOKEs.
 *
 * Skipped (green, zero failures) when DATABASE_URL is unset, so a bare
 * `npx vitest run` stays green — CI always provides the postgres service
 * (tests/db/global-setup.ts prints the skip message; vitest.config.ts).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'drizzle migrations: least-privilege grants (tests/db)',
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

    it('grants.app_ro_cannot_select_base_table', async () => {
      const ro = roleClient('app_ro')
      await ro.connect()
      try {
        // The app reads leads ONLY through the confirmed_leads view — never
        // the pre_registrations base table.
        await expect(
          ro.query('SELECT count(*) FROM pre_registrations'),
        ).rejects.toMatchObject({ code: '42501' }) // insufficient_privilege
      } finally {
        await ro.end()
      }
    })

    it('grants.app_ro_cannot_select_consent_evidence', async () => {
      const ro = roleClient('app_ro')
      await ro.connect()
      try {
        // Consent evidence (hashed emails, IPs, user agents) is L-D5 material
        // reserved to the landing — invisible to the read-only app role.
        await expect(
          ro.query('SELECT count(*) FROM consent_evidence'),
        ).rejects.toMatchObject({ code: '42501' })
      } finally {
        await ro.end()
      }
    })

    it('grants.public_role_has_no_table_privileges', async () => {
      // 0001 revokes PUBLIC on every relation (🔐M4). information_schema
      // always lists grantee='PUBLIC' rows when they exist.
      const tables = await client.query(
        `SELECT table_name, privilege_type
         FROM information_schema.table_privileges
        WHERE grantee = 'PUBLIC'
          AND table_schema = 'public'
          AND table_name IN ('pre_registrations', 'consent_evidence', 'confirmed_leads')`,
      )
      expect(tables.rows).toEqual([])

      // …and PUBLIC cannot CREATE in schema public (REVOKE CREATE ON SCHEMA
      // public FROM PUBLIC — belt and braces; PG15+ already drops the default).
      // Postgres has NO information_schema.schema_privileges view — the
      // authoritative source is pg_namespace.nspacl through aclexplode(),
      // where grantee = 0 is the pseudo-role PUBLIC. (On initdb-style
      // databases PUBLIC keeps its harmless default USAGE; only CREATE was
      // ever revoked — so CREATE is exactly what is asserted here.)
      const schema = await client.query(
        `SELECT a.privilege_type
         FROM pg_namespace AS n
        CROSS JOIN LATERAL aclexplode(n.nspacl) AS a
        WHERE n.nspname = 'public'
          AND a.grantee = 0`,
      )
      expect(schema.rows.map((r) => r.privilege_type)).not.toContain('CREATE')
    })
  },
)
