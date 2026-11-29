import type { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { seedLead, superClient } from './fixtures'

/**
 * DDL behaviour of drizzle/0000_init.sql (PR-4 / plan §8): CHECK constraints
 * and the citext unique key, asserted against the real Postgres the global
 * setup migrated. Test names are the plan-mandated dotted names.
 *
 * Skipped (green, zero failures) when DATABASE_URL is unset, so a bare
 * `npx vitest run` stays green — CI always provides the postgres service
 * (tests/db/global-setup.ts prints the skip message; vitest.config.ts).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'drizzle migrations: pre_registrations DDL (tests/db)',
  () => {
    let client: Client

    beforeEach(async () => {
      client = superClient()
      await client.connect()
      // Each test seeds its own rows on a clean pair of tables.
      await client.query('TRUNCATE pre_registrations, consent_evidence')
    })

    afterEach(async () => {
      await client.end()
    })

    it('schema.role_hint_rejects_unknown', async () => {
      // Locked bridge contract (plan §5): exactly these four values.
      await expect(
        client.query(
          `INSERT INTO pre_registrations
           (email, full_name, phone, role_hint,
            consent_aviso_version, consent_terms_version,
            consent_at, consent_ip, consent_user_agent)
         VALUES ('unknown-role@example.com', 'X', '+52 5512345678',
                 'agente_aduanero', 'v0', 'v0', now(), '192.0.2.1', 'ua')`,
        ),
      ).rejects.toMatchObject({ code: '23514' }) // check_violation

      // A locked enum member is accepted.
      await seedLead(client, {
        email: 'valid-role@example.com',
        roleHint: 'forwarder',
      })
      const res = await client.query(
        'SELECT role_hint FROM pre_registrations WHERE email = $1',
        ['valid-role@example.com'],
      )
      expect(res.rows).toHaveLength(1)
      expect(res.rows[0].role_hint).toBe('forwarder')
    })

    it('schema.volumen_check_enum', async () => {
      await expect(
        client.query(
          `INSERT INTO pre_registrations
           (email, full_name, phone, role_hint, volumen,
            consent_aviso_version, consent_terms_version,
            consent_at, consent_ip, consent_user_agent)
         VALUES ('bad-volumen@example.com', 'X', '+52 5512345678',
                 'transportista_empresa', '5-10', 'v0', 'v0',
                 now(), '192.0.2.1', 'ua')`,
        ),
      ).rejects.toMatchObject({ code: '23514' })

      // Locked enum accepted; NULL (not answering) stays allowed.
      const id = await seedLead(client, {
        email: 'volumen-ok@example.com',
        volumen: '21-80',
      })
      await seedLead(client, { email: 'volumen-null@example.com' })
      const res = await client.query(
        'SELECT volumen FROM pre_registrations WHERE id = $1',
        [id],
      )
      expect(res.rows[0].volumen).toBe('21-80')
    })

    it('schema.email_citext_unique_case_insensitive', async () => {
      await seedLead(client, { email: 'Maria.Garcia@Example.COM' })
      // citext: same address in different case hits the UNIQUE constraint.
      await expect(
        seedLead(client, { email: 'maria.garcia@example.com' }),
      ).rejects.toMatchObject({ code: '23505' }) // unique_violation
      // A genuinely different address is still insertable.
      await seedLead(client, { email: 'otro.correo@example.com' })
    })

    it('schema.status_check_rejects_invited', async () => {
      // Proves the invite/convert states are GONE (plan §5): landing statuses
      // are only pending → confirmed (+ suppressed for ARCO/cancellation).
      await expect(
        client.query(
          `INSERT INTO pre_registrations
           (email, full_name, phone, role_hint, status,
            consent_aviso_version, consent_terms_version,
            consent_at, consent_ip, consent_user_agent)
         VALUES ('invited@example.com', 'X', '+52 5512345678',
                 'transportista_empresa', 'invited', 'v0', 'v0',
                 now(), '192.0.2.1', 'ua')`,
        ),
      ).rejects.toMatchObject({ code: '23514' })

      // New rows default to 'pending' …
      const id = await seedLead(client, { email: 'status-default@example.com' })
      let res = await client.query(
        'SELECT status FROM pre_registrations WHERE id = $1',
        [id],
      )
      expect(res.rows[0].status).toBe('pending')
      // … the CHECK also guards UPDATEs (not just INSERTs) …
      await expect(
        client.query(
          "UPDATE pre_registrations SET status = 'invited' WHERE id = $1",
          [id],
        ),
      ).rejects.toMatchObject({ code: '23514' })
      // … while 'suppressed' (ARCO/cancellation) remains a legal landing state.
      await client.query(
        "UPDATE pre_registrations SET status = 'suppressed' WHERE id = $1",
        [id],
      )
      res = await client.query(
        'SELECT status FROM pre_registrations WHERE id = $1',
        [id],
      )
      expect(res.rows[0].status).toBe('suppressed')
    })
  },
)
