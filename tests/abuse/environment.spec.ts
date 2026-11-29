import { resolveTxt } from 'node:dns/promises'
import { expect } from '@playwright/test'
import { expectedHostnames, verifyTurnstile } from '../../src/lib/turnstile'
import { roleClient, test } from '../support/worker'

test('grants.public_role_has_no_table_privileges', async ({ db }) => {
  const acl = await db.query(`SELECT table_name, privilege_type
    FROM information_schema.table_privileges
    WHERE grantee = 'PUBLIC' AND table_schema = 'public'
      AND table_name IN ('pre_registrations', 'consent_evidence', 'confirmed_leads')`)
  expect(acl.rows).toEqual([])
})

test('grants.app_ro_cannot_select_consent_evidence', async ({ db }) => {
  // The db fixture first validates that DATABASE_URL is loopback only.
  expect((await db.query('SELECT 1')).rowCount).toBe(1)
  const reader = roleClient('app_ro')
  await reader.connect()
  try {
    await expect(
      reader.query('SELECT count(*) FROM consent_evidence'),
    ).rejects.toMatchObject({ code: '42501' })
  } finally {
    await reader.end()
  }
})

test('assets.worker_internals_return_404', async ({ request }) => {
  for (const path of ['/_worker.js/index.js', '/_routes.json'])
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(
      404,
    )
})

test('dns.dmarc_rua_external_authorization_present', async () => {
  test.skip(
    process.env.REAL_DNS !== '1',
    'REAL_DNS=1 is required after the operator completes LP-4 DNS changes.',
  )
  const records = await resolveTxt(
    'notificaciones.matchport.com.mx._report._dmarc.matchport.mx',
  )
  expect(records.map((parts) => parts.join(''))).toEqual(
    expect.arrayContaining([expect.stringMatching(/^v=DMARC1(?:\s*;|$)/i)]),
  )
})

const preview = 'preview.example.test'
const hosts = expectedHostnames(` localhost, ${preview.toUpperCase()} `)
const settings = {
  ENVIRONMENT: 'development',
  TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
  TURNSTILE_EXPECTED_ACTION: 'pre-register',
}

function verify(
  result: Record<string, unknown>,
  environment = settings.ENVIRONMENT,
) {
  const siteverify: typeof fetch = async () =>
    Response.json({ success: true, ...result })
  return verifyTurnstile(
    { ...settings, ENVIRONMENT: environment },
    hosts,
    'fixture-token',
    '192.0.2.10',
    siteverify,
  )
}

test('turnstile.hostname_allowlist_includes_preview', async () => {
  expect(hosts.has(preview)).toBe(true)
  await expect(
    verify({ hostname: preview, action: 'pre-register' }),
  ).resolves.toBe(true)
  await expect(
    verify({ hostname: 'outside.example.test', action: 'pre-register' }),
  ).resolves.toBe(false)
  await expect(
    verify({
      hostname: 'outside.example.test',
      metadata: { result_with_testing_key: true },
    }),
  ).resolves.toBe(true)
})

test('turnstile.action_mismatch_rejected', async () => {
  const result = { hostname: preview, action: 'another-action' }
  await expect(verify(result)).resolves.toBe(false)
  const testKeyResult = {
    ...result,
    metadata: { result_with_testing_key: true },
  }
  await expect(verify(testKeyResult)).resolves.toBe(true)
  await expect(verify(testKeyResult, 'production')).resolves.toBe(false)
})
