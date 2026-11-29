import { neon } from '@neondatabase/serverless'
import type { PreRegisterServerPayload } from './validation'

export type ExecuteQuery = (
  statement: string,
  params: unknown[],
) => Promise<Record<string, unknown>[]>

export function connectPreRegistrationDb(url: string): ExecuteQuery {
  const host = new URL(url).hostname.toLowerCase()
  // Local Postgres has no Neon HTTP SQL proxy. Use pg over TCP only for
  // loopback DSNs; all non-local DSNs keep the Neon HTTP path and the same CTE.
  if (host === 'localhost' || host === '127.0.0.1') {
    return async (statement, params) => {
      const { Client } = await import('pg')
      const client = new Client({ connectionString: url })
      try {
        await client.connect()
        return (await client.query<Record<string, unknown>>(statement, params))
          .rows
      } finally {
        await client.end()
      }
    }
  }
  return neon(url).query
}

type ConsentStamp = {
  avisoVersion: string
  termsVersion: string
  ip: string
  userAgent: string
  emailHmac: Buffer
}

// The conditional upsert is the only authority for (re)issue. The evidence
// insert consumes its RETURNING rows in the same atomic statement.
const UPSERT = `
WITH up AS (
  INSERT INTO pre_registrations (
    email, full_name, company_name, phone, role_hint, tractocamiones, gps, volumen,
    consent_aviso_version, consent_terms_version, consent_marketing, consent_at,
    consent_ip, consent_user_agent, status,
    confirmation_token_hash, confirmation_sent_at, confirmation_expires_at
  ) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), $12, $13, 'pending',
    $14, now(), now() + interval '48 h'
  )
  ON CONFLICT (email) DO UPDATE SET
    full_name = EXCLUDED.full_name, company_name = EXCLUDED.company_name,
    phone = EXCLUDED.phone, role_hint = EXCLUDED.role_hint,
    tractocamiones = EXCLUDED.tractocamiones, gps = EXCLUDED.gps, volumen = EXCLUDED.volumen,
    consent_aviso_version = EXCLUDED.consent_aviso_version,
    consent_terms_version = EXCLUDED.consent_terms_version,
    consent_marketing = EXCLUDED.consent_marketing, consent_at = EXCLUDED.consent_at,
    consent_ip = EXCLUDED.consent_ip, consent_user_agent = EXCLUDED.consent_user_agent,
    updated_at = now(), confirmation_token_hash = EXCLUDED.confirmation_token_hash,
    confirmation_sent_at = now(), confirmation_expires_at = now() + interval '48 h'
  WHERE pre_registrations.status = 'pending'
    AND pre_registrations.confirmation_sent_at < now() - interval '15 min'
  RETURNING id, (xmax = 0) AS created, confirmation_sent_at
), ev AS (
  INSERT INTO consent_evidence (
    email_sha256, consent_aviso_version, consent_terms_version,
    consent_marketing, consent_at, consent_ip, consent_user_agent
  )
  SELECT $15::bytea, $9, $10, $11, now(), $12, $13 FROM up
)
SELECT created, confirmation_sent_at FROM up;
`

export async function issuePreRegistration(
  execute: ExecuteQuery,
  lead: PreRegisterServerPayload,
  consent: ConsentStamp,
  tokenHash: Buffer,
): Promise<boolean> {
  const rows = await execute(UPSERT, [
    lead.email,
    lead.full_name,
    lead.company_name ?? null,
    lead.phone,
    lead.role_hint,
    lead.tractocamiones ?? null,
    lead.gps ?? null,
    lead.volumen ?? null,
    consent.avisoVersion,
    consent.termsVersion,
    lead.consent_marketing,
    consent.ip,
    consent.userAgent,
    tokenHash,
    consent.emailHmac,
  ])
  return rows.length > 0
}
