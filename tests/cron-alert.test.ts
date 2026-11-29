import { afterEach, beforeEach, expect, it, vi } from 'vitest'
// cron.ts (not the thin index.ts entrypoint): workerd only allows handler
// exports from the main module, so every testable export lives there.
import {
  buildFormErrorAlertQuery,
  DEFAULT_FORM_ERROR_ALERT_THRESHOLD,
  parseFormErrorAlertThreshold,
  runFormErrorAlertStep,
} from '../worker-cron/src/cron'

/**
 * PR-7 (plan §8, LP-3d) — the ⚙️H5 form-error alert: the cron queries the
 * landing Worker's `landing_events` Analytics Engine dataset through the
 * GraphQL Analytics API and, above a threshold, sends ONE alert email via
 * Resend to contacto@matchport.mx.
 *
 * fetch is stubbed for BOTH hops (AE GraphQL + Resend REST) — no network,
 * no real tokens. The retention side is covered by tests/db/cron.test.ts.
 */

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql'
const RESEND_URL = 'https://api.resend.com/emails'

const env = {
  NEON_DATABASE_URL_CRON: 'postgres://unused@localhost/unused',
  CF_ANALYTICS_API_TOKEN: 'token-analytics-de-prueba',
  RESEND_API_KEY: 'clave-de-resend-de-prueba',
  RESEND_FROM: 'no-reply@notificaciones.matchport.com.mx',
  RESEND_REPLY_TO: 'contacto@matchport.mx',
}

type FetchCall = { url: string; init: RequestInit }

const fetchCalls: FetchCall[] = []
const resendSink: Array<Record<string, unknown>> = []
let aeStatus = 200
let aeBody: unknown
let resendStatus = 200

/** GraphQL response body: one group per distinct outcome (blob1). */
function okGroups(outcomes: Record<string, number>): unknown {
  return {
    data: {
      viewer: {
        accounts: [
          {
            landing_eventsAdaptiveGroups: Object.entries(outcomes).map(
              ([blob1, count]) => ({ count, dimensions: { blob1 } }),
            ),
          },
        ],
      },
    },
    errors: null,
  }
}

beforeEach(() => {
  fetchCalls.length = 0
  resendSink.length = 0
  aeStatus = 200
  aeBody = okGroups({})
  resendStatus = 200
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      fetchCalls.push({ url, init: init ?? {} })
      if (url === GRAPHQL_URL) {
        return new Response(JSON.stringify(aeBody), {
          status: aeStatus,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url === RESEND_URL) {
        resendSink.push(JSON.parse(String(init?.body ?? '{}')))
        return new Response(JSON.stringify({ id: 'resend-email-id' }), {
          status: resendStatus,
          headers: { 'content-type': 'application/json' },
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function headers(call: FetchCall): Record<string, string> {
  return call.init.headers as Record<string, string>
}

it('cron.error_alert_emails_over_threshold', async () => {
  // 12 error outcomes; the success-ish 'accepted' group (5) must be
  // excluded from the count — the total with it would be 17.
  aeBody = okGroups({ validation: 7, captcha: 4, server: 1, accepted: 5 })

  const outcome = await runFormErrorAlertStep(env)
  expect(outcome).toBe('sent')

  // Exactly ONE AE query and ONE alert email — nothing else.
  expect(fetchCalls.map((call) => call.url)).toEqual([GRAPHQL_URL, RESEND_URL])

  // The AE hop: authenticated with the scoped analytics token…
  const aeCall = fetchCalls[0]
  expect(aeCall.init.method).toBe('POST')
  expect(headers(aeCall).authorization).toBe('Bearer token-analytics-de-prueba')
  // …querying the landing_events dataset for /api/pre-register outcomes…
  const aeRequest = JSON.parse(String(aeCall.init.body))
  expect(aeRequest.query).toContain('landing_eventsAdaptiveGroups')
  expect(aeRequest.query).toContain('dimensions')
  expect(aeRequest.query).toContain('index1: "/api/pre-register"')
  // …over a 24 h window ending at "now".
  const start = new Date(aeRequest.variables.start).getTime()
  const end = new Date(aeRequest.variables.end).getTime()
  expect(end - start).toBe(24 * 3600_000)

  // The Resend hop: the cron's OWN alert-only key (⚙️R2-N4/🔐R2-N5)…
  const resendCall = fetchCalls[1]
  expect(headers(resendCall).authorization).toBe(
    'Bearer clave-de-resend-de-prueba',
  )
  // …one email to contacto@matchport.mx with the plan's From/Reply-To…
  const email = resendSink[0]
  expect(email.to).toEqual(['contacto@matchport.mx'])
  expect(email.from).toBe(env.RESEND_FROM)
  expect(email.reply_to).toBe(env.RESEND_REPLY_TO)
  // …summarizing the ERROR count (12), not the success-ish total (17).
  expect(String(email.subject)).toContain('12')
  expect(String(email.text)).toContain('12')
  expect(String(email.subject)).not.toContain('17')
  expect(String(email.text)).not.toContain('17')
})

it('cron.no_alert_under_threshold', async () => {
  // Exactly AT the default threshold (10) is not ABOVE it → no email.
  aeBody = okGroups({ validation: 6, captcha: 4 })
  const outcome = await runFormErrorAlertStep(env)
  expect(outcome).toBe('below_threshold')
  expect(fetchCalls.map((call) => call.url)).toEqual([GRAPHQL_URL])
  expect(resendSink).toHaveLength(0)

  // The threshold is vars-configurable with default 10; unparseable or
  // negative values fall back to the default rather than alerting wildly.
  expect(parseFormErrorAlertThreshold(undefined)).toBe(
    DEFAULT_FORM_ERROR_ALERT_THRESHOLD,
  )
  expect(parseFormErrorAlertThreshold('')).toBe(
    DEFAULT_FORM_ERROR_ALERT_THRESHOLD,
  )
  expect(parseFormErrorAlertThreshold('5')).toBe(5)
  expect(parseFormErrorAlertThreshold('garbage')).toBe(
    DEFAULT_FORM_ERROR_ALERT_THRESHOLD,
  )
  expect(parseFormErrorAlertThreshold('-3')).toBe(
    DEFAULT_FORM_ERROR_ALERT_THRESHOLD,
  )
})

it('cron.ae_query_failure_skips_alert_without_throwing', async () => {
  // ⚙️H5 dispatch rule: an AE or Resend failure logs + skips — it must
  // NEVER throw the whole scheduled run after retention succeeded.
  // Not configured → skipped.
  await expect(
    runFormErrorAlertStep({ ...env, CF_ANALYTICS_API_TOKEN: '' }),
  ).resolves.toBe('skipped')
  // GraphQL errors (HTTP 200 + errors array) → skipped, no email attempted.
  aeBody = { data: null, errors: [{ message: 'Cannot query field' }] }
  await expect(runFormErrorAlertStep(env)).resolves.toBe('skipped')
  // Non-2xx from the GraphQL API → skipped, no email attempted.
  aeStatus = 403
  aeBody = okGroups({})
  await expect(runFormErrorAlertStep(env)).resolves.toBe('skipped')
  expect(resendSink).toHaveLength(0)
  // Resend delivery failure with an over-threshold count → skipped, still
  // no throw (the single over-threshold attempt is logged, not retried).
  aeStatus = 200
  aeBody = okGroups({ server: 11 })
  resendStatus = 500
  await expect(runFormErrorAlertStep(env)).resolves.toBe('skipped')
  expect(resendSink).toHaveLength(1)

  // The query builder pinned with a FIXED clock: a 24 h window and the
  // dataset/path of the landing Worker's writeDataPoint emission.
  const { query, variables } = buildFormErrorAlertQuery(
    new Date('2026-11-29T04:17:00.000Z'),
  )
  expect(variables).toEqual({
    start: '2026-11-28T04:17:00.000Z',
    end: '2026-11-29T04:17:00.000Z',
  })
  expect(query).toContain('landing_eventsAdaptiveGroups')
  expect(query).toContain('index1: "/api/pre-register"')
})
