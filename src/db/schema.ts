import { sql } from 'drizzle-orm'
import {
  boolean,
  check,
  customType,
  index,
  inet,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

/**
 * Database schema for the Matchport pre-registration funnel (PR-4 / plan §8).
 *
 * The drizzle-kit-generated migration `drizzle/0000_init.sql` mirrors the
 * plan's locked DDL exactly — same columns, CHECKs and index names. The two
 * extensions (`citext`, `pgcrypto`) are hand-added at the top of that file:
 * drizzle-kit does not emit `CREATE EXTENSION` statements (plan ⚙️M3).
 *
 * INVITE / CONVERT COLUMNS ARE INTENTIONALLY ABSENT: the landing never
 * writes invite state — invitation and conversion live in the real app
 * (OPERATOR-LOCKED bridge contract, plan §5). Landing statuses are only
 * 'pending' → 'confirmed' (+ 'suppressed' for ARCO/cancellation). Do NOT add
 * invited/converted columns or statuses here without a locked plan change.
 */

/**
 * citext — case-insensitive text (requires `CREATE EXTENSION citext`, added
 * in drizzle/0000_init.sql). Used for the email uniqueness key: `Test@…` and
 * `test@…` are the same lead.
 */
const citext = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'citext'
  },
})

/** bytea — raw bytes (confirmation_token_hash, consent_evidence.email_sha256). */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea'
  },
})

export const preRegistrations = pgTable(
  'pre_registrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: citext('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    // Required unless transportista_independiente (app-level rule, not SQL)
    companyName: text('company_name'),
    phone: text('phone').notNull(),
    roleHint: text('role_hint').notNull(),
    tractocamiones: integer('tractocamiones'),
    gps: boolean('gps'),
    volumen: text('volumen'),
    status: text('status').notNull().default('pending'),
    // SHA-256(token) — never the token itself
    confirmationTokenHash: bytea('confirmation_token_hash'),
    confirmationSentAt: timestamp('confirmation_sent_at', {
      withTimezone: true,
    }),
    confirmationExpiresAt: timestamp('confirmation_expires_at', {
      withTimezone: true,
    }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    consentAvisoVersion: text('consent_aviso_version').notNull(),
    consentTermsVersion: text('consent_terms_version').notNull(),
    consentMarketing: boolean('consent_marketing').notNull().default(false),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    consentIp: inet('consent_ip').notNull(),
    consentUserAgent: text('consent_user_agent').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check(
      'pre_registrations_role_hint_check',
      sql`${t.roleHint} IN ('transportista_empresa','transportista_independiente','forwarder','agencia_aduanal')`,
    ),
    check(
      'pre_registrations_tractocamiones_check',
      sql`${t.tractocamiones} IS NULL OR (${t.tractocamiones} >= 0 AND ${t.tractocamiones} <= 100000)`,
    ),
    check(
      'pre_registrations_volumen_check',
      sql`${t.volumen} IS NULL OR ${t.volumen} IN ('1-20','21-80','81-200','200+')`,
    ),
    check(
      'pre_registrations_status_check',
      sql`${t.status} IN ('pending','confirmed','suppressed')`,
    ),
    // Retention-cron lookups (pending > 30 d / confirmed > 12 mo)
    index('ix_prereg_status_sent').on(t.status, t.confirmationSentAt),
    index('ix_prereg_status_confirmed').on(t.status, t.confirmedAt),
    // Single-use tokens: at most one live row per outstanding token
    uniqueIndex('ux_prereg_token')
      .on(t.confirmationTokenHash)
      .where(sql`${t.confirmationTokenHash} IS NOT NULL`),
  ],
)

/**
 * Minimized consent evidence (legal L-D5): survives the row purge. The email
 * is stored only as `email_sha256` — an HMAC-SHA-256(email, EMAIL_HASH_SALT),
 * never the address itself.
 */
export const consentEvidence = pgTable('consent_evidence', {
  id: uuid('id').primaryKey().defaultRandom(),
  // HMAC-SHA256(email, EMAIL_HASH_SALT); not the address
  emailSha256: bytea('email_sha256').notNull(),
  consentAvisoVersion: text('consent_aviso_version').notNull(),
  consentTermsVersion: text('consent_terms_version').notNull(),
  consentMarketing: boolean('consent_marketing').notNull(),
  consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
  consentIp: inet('consent_ip').notNull(),
  consentUserAgent: text('consent_user_agent').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
})
