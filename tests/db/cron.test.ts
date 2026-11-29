import type { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
// cron.ts (not the thin index.ts entrypoint): workerd only allows handler
// exports from the main module, so every testable export lives there.
import { connectCronDb, runRetention } from '../../worker-cron/src/cron'
import { superClient, TEST_ROLE_PASSWORDS } from './fixtures'

/**
 * PR-7 (plan §8, LP-3d): the retention cron's two DELETEs against the
 * ephemeral-PG harness (tests/db/global-setup.ts applied the migrations +
 * created the roles). Every run goes through the PRODUCTION code path —
 * `runRetention(connectCronDb(dsn))` with a localhost DSN → the `pg` branch
 * of the dual-driver pattern — authenticated as the REAL `landing_cron`
 * role (0001 grants: SELECT, DELETE on pre_registrations; nothing on
 * consent_evidence).
 *
 * Dated rows are seeded with EXPLICIT timestamps (no fake clock): margins
 * of ±1 day / ±1 month around the 30-day and 12-month boundaries, so DB
 * now() vs JS clock skew can never flip an expectation.
 *
 * Skips cleanly (green) when DATABASE_URL is unset — CI always provides
 * the postgres:17 service (tests/db/global-setup.ts).
 */
describe.skipIf(!process.env.DATABASE_URL)(
  'PR-7 retention cron (tests/db)',
  () => {
    let admin: Client

    const DAY = 86_400_000
    const daysAgo = (n: number) => new Date(Date.now() - n * DAY)
    const monthsAgo = (n: number) => {
      const date = new Date()
      date.setMonth(date.getMonth() - n)
      return date
    }

    /** The whole date matrix: what the cron must purge vs keep. */
    const matrix: Array<{
      email: string
      status: 'pending' | 'confirmed' | 'suppressed'
      createdAt: Date
      sentAt: Date | null
      confirmedAt: Date | null
      purged: boolean
    }> = [
      // pending > 30 d (confirmation_sent_at) → purged
      {
        email: 'old-pending@example.invalid',
        status: 'pending',
        createdAt: daysAgo(31),
        sentAt: daysAgo(31),
        confirmedAt: null,
        purged: true,
      },
      // pending within 30 d → kept
      {
        email: 'recent-pending@example.invalid',
        status: 'pending',
        createdAt: daysAgo(29),
        sentAt: daysAgo(29),
        confirmedAt: null,
        purged: false,
      },
      // 🔐L5 orphan: pending with NULL confirmation_sent_at, created > 30 d → purged
      {
        email: 'orphan-pending@example.invalid',
        status: 'pending',
        createdAt: daysAgo(31),
        sentAt: null,
        confirmedAt: null,
        purged: true,
      },
      // orphan within 30 d (created_at) → kept — the safety net stays bounded
      {
        email: 'orphan-recent@example.invalid',
        status: 'pending',
        createdAt: daysAgo(29),
        sentAt: null,
        confirmedAt: null,
        purged: false,
      },
      // confirmed > 12 mo → purged
      {
        email: 'old-confirmed@example.invalid',
        status: 'confirmed',
        createdAt: monthsAgo(14),
        sentAt: monthsAgo(14),
        confirmedAt: monthsAgo(13),
        purged: true,
      },
      // confirmed within 12 mo → kept
      {
        email: 'recent-confirmed@example.invalid',
        status: 'confirmed',
        createdAt: monthsAgo(12),
        sentAt: monthsAgo(6),
        confirmedAt: monthsAgo(11),
        purged: false,
      },
      // suppressed (ARCO) — older than every threshold, but NEVER touched
      {
        email: 'suppressed-old@example.invalid',
        status: 'suppressed',
        createdAt: monthsAgo(14),
        sentAt: null,
        confirmedAt: monthsAgo(13),
        purged: false,
      },
    ]

    async function seedLead(row: (typeof matrix)[number]): Promise<void> {
      await admin.query(
        `INSERT INTO pre_registrations
           (email, full_name, phone, role_hint, status,
            confirmation_sent_at, confirmed_at,
            consent_aviso_version, consent_terms_version,
            consent_at, consent_ip, consent_user_agent,
            created_at, updated_at)
         VALUES ($1, 'Prueba Cron', '+52 5512345678', 'forwarder', $2,
                 $3, $4, 'AP-INT-2026-11-v0.1', 'AP-INT-2026-11-v0.1',
                 $5, '192.0.2.10', 'vitest-cron', $6, $6)`,
        [
          row.email,
          row.status,
          row.sentAt,
          row.confirmedAt,
          row.createdAt,
          row.createdAt,
        ],
      )
    }

    /** L-D5 material — must survive every purge untouched. */
    async function seedEvidence(count: number): Promise<void> {
      for (let i = 0; i < count; i += 1) {
        await admin.query(
          `INSERT INTO consent_evidence
             (email_sha256, consent_aviso_version, consent_terms_version,
              consent_marketing, consent_at, consent_ip, consent_user_agent)
           VALUES ($1, 'AP-INT-2026-11-v0.1', 'AP-INT-2026-11-v0.1',
                   false, now(), '192.0.2.10', 'vitest-cron')`,
          [Buffer.from([i + 1])],
        )
      }
    }

    /** DSN for the real landing_cron LOGIN role (fixtures create it). */
    function cronDsn(): string {
      const url = new URL(process.env.DATABASE_URL ?? '')
      url.username = 'landing_cron'
      url.password = TEST_ROLE_PASSWORDS.landing_cron
      return url.toString()
    }

    /** The production entry: dual-driver + landing_cron role + the two DELETEs. */
    async function runCron() {
      return runRetention(connectCronDb(cronDsn()))
    }

    async function remainingCount(where: string): Promise<number> {
      const { rows } = await admin.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM pre_registrations WHERE ${where}`,
      )
      return rows[0].count
    }

    async function leadRow(email: string): Promise<
      | {
          status: string
          confirmation_sent_at: Date | null
          confirmed_at: Date | null
          created_at: Date
        }
      | undefined
    > {
      const { rows } = await admin.query(
        `SELECT status, confirmation_sent_at, confirmed_at, created_at
           FROM pre_registrations WHERE email = $1`,
        [email],
      )
      return rows[0]
    }

    beforeEach(async () => {
      admin = superClient()
      await admin.connect()
      await admin.query('TRUNCATE pre_registrations, consent_evidence')
      for (const row of matrix) await seedLead(row)
      await seedEvidence(2)
    })

    afterEach(async () => {
      await admin.end()
    })

    it('cron.purges_pending_older_than_30d', async () => {
      const counts = await runCron()
      console.info('[cron dry-run] counts =', counts)
      // The pending DELETE removes exactly the two 30d+ pending rows of the
      // matrix: the sent-at one here + the 🔐L5 NULL-sent_at orphan below.
      expect(counts.pendingDeleted).toBe(2)
      expect(await leadRow('old-pending@example.invalid')).toBeUndefined()
      expect(await leadRow('recent-pending@example.invalid')).toBeDefined()
    })

    it('cron.keeps_pending_within_30d', async () => {
      await runCron()
      expect(await leadRow('recent-pending@example.invalid')).toMatchObject({
        status: 'pending',
      })
      expect(await leadRow('orphan-recent@example.invalid')).toMatchObject({
        status: 'pending',
      })
      expect(await remainingCount("status = 'pending'")).toBe(2)
    })

    it('cron.purges_pending_with_null_sent_at_after_30d', async () => {
      // 🔐L5: a NULL confirmation_sent_at must fall back to created_at —
      // without the orphan clause these rows would pile up forever.
      const counts = await runCron()
      expect(counts.pendingDeleted).toBe(2)
      expect(await leadRow('orphan-pending@example.invalid')).toBeUndefined()
      expect(await leadRow('orphan-recent@example.invalid')).toMatchObject({
        status: 'pending',
      })
    })

    it('cron.purges_confirmed_older_than_12mo', async () => {
      const counts = await runCron()
      expect(counts.confirmedDeleted).toBe(1)
      expect(await leadRow('old-confirmed@example.invalid')).toBeUndefined()
    })

    it('cron.keeps_confirmed_within_12mo', async () => {
      await runCron()
      expect(await leadRow('recent-confirmed@example.invalid')).toMatchObject({
        status: 'confirmed',
      })
      expect(await remainingCount("status = 'confirmed'")).toBe(1)
    })

    it('cron.never_touches_consent_evidence', async () => {
      // L-D5: consent evidence outlives the row purge. Counted as the
      // SUPERUSER because landing_cron deliberately holds no grant on
      // consent_evidence (drizzle/0001).
      const before = await admin.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM consent_evidence',
      )
      await runCron()
      const after = await admin.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM consent_evidence',
      )
      expect(after.rows[0].count).toBe(before.rows[0].count)
      expect(after.rows[0].count).toBe(2)
    })

    it('cron.leaves_suppressed_rows', async () => {
      // ARCO: suppressed rows are manual handling — neither DELETE's
      // status filter can ever match them, even past every date threshold.
      const counts = await runCron()
      expect(counts.pendingDeleted + counts.confirmedDeleted).toBe(3)
      const row = await leadRow('suppressed-old@example.invalid')
      expect(row).toMatchObject({ status: 'suppressed' })
      // Untouched, not just present: the seeded dates survive verbatim.
      expect(row?.created_at).toEqual(matrix[6].createdAt)
      expect(row?.confirmed_at).toEqual(matrix[6].confirmedAt)
      expect(row?.confirmation_sent_at).toBeNull()
    })
  },
)
