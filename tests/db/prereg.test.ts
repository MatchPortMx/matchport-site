import { createHash, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { APIContext } from 'astro'
import type { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import copy from '../../src/content/copy/pre-register-response.es.json'
import { connectPreRegistrationDb } from '../../src/lib/db'
import { capturedConfirmationEmails } from '../../src/lib/email'
import { productionBindingsSafe } from '../../src/lib/guards'
import { expectedHostnames, verifyTurnstile } from '../../src/lib/turnstile'
import { preRegisterServerSchema } from '../../src/lib/validation'
import { ALL as health } from '../../src/pages/api/health'
import { ALL as preRegister } from '../../src/pages/api/pre-register'
import { env } from '../stubs/cloudflare-workers'
import { roleClient, seedLead, superClient } from './fixtures'

vi.mock('../../src/lib/db', { spy: true })
vi.mock('astro:content', () => ({
  getEntry: async (collection: string, id: string) => {
    if (collection === 'email' && id !== 'confirmes') return undefined
    const file = collection === 'email' ? 'confirm.es' : id
    const { version, subject, body } = markdownEntry(collection, file)
    // The Worker receives HTML pre-rendered by the Astro glob loader.
    return {
      data: { version, subject },
      body,
      rendered: { html: `<p>${body}</p>` },
    }
  },
}))

function markdownEntry(collection: string, id: string) {
  const source = readFileSync(
    new URL(`../../src/content/${collection}/${id}.md`, import.meta.url),
    'utf8',
  )
  const [, frontmatter, body] = source.split(/^---\r?$/m)
  return {
    version: /^version: (.+)$/m.exec(frontmatter)?.[1],
    subject: /^subject: (.+)$/m.exec(frontmatter)?.[1],
    body: body.trim(),
  }
}

const host = 'preview.example.test'
const ip = '192.0.2.10'
const email = 'preregister@example.invalid'
const salt = 'placeholder-local-vitest'
const generic = { ok: true, message: copy.success }
const sendStatus = { success: true, hostname: host, action: 'pre-register' }
const ipLimit = vi.fn(async (_input: { key: string }) => ({ success: true }))
const emailLimit = vi.fn(async (_input: { key: string }) => ({ success: true }))
const analytics = vi.fn<(event: AnalyticsEngineDataPoint) => void>()
const siteverify = vi.fn<typeof fetch>()
const connect = vi.mocked(connectPreRegistrationDb)

function payload() {
  return {
    full_name: 'Persona de prueba',
    company_name: 'Empresa de prueba',
    role_hint: 'transportista_empresa',
    email: ' PreRegister@Example.Invalid ',
    phone: '+52 0000000000',
    consent_aviso: true,
    consent_terms: true,
    honeypot: '',
    form_rendered_at: Date.now() - 3000,
    turnstileToken: 'synthetic-turnstile-response',
  }
}

function requestContext(request: Request) {
  const pending: Promise<unknown>[] = []
  const context = {
    request,
    url: new URL(request.url),
    site: new URL('https://www.matchport.com.mx'),
    locals: {
      cfContext: { waitUntil: (work: Promise<unknown>) => pending.push(work) },
    },
  } as unknown as APIContext
  return { context, finish: () => Promise.all(pending) }
}

function makeRequest(raw: string, extra: HeadersInit = {}): Request {
  const headers = new Headers(extra)
  headers.set('content-type', 'application/json')
  headers.set('origin', `https://${host}`)
  headers.set('cf-connecting-ip', ip)
  headers.set('user-agent', 'prereg-vitest')
  return new Request(`https://${host}/api/pre-register`, {
    method: 'POST',
    headers,
    body: raw,
  })
}

async function submit(data: unknown = payload()) {
  const { context, finish } = requestContext(makeRequest(JSON.stringify(data)))
  const response = await preRegister(context)
  await finish()
  return response
}

function tokenFromCapture(index = 0): string | null {
  const link = capturedConfirmationEmails[index].text.match(/https:\/\/[^\s]+/)
  return link ? new URL(link[0]).searchParams.get('token') : null
}

beforeEach(() => {
  ipLimit.mockClear()
  emailLimit.mockClear()
  analytics.mockClear()
  siteverify
    .mockReset()
    .mockImplementation(async () => Response.json(sendStatus))
  connect.mockReset().mockImplementation(() => {
    throw new Error('Do not connect without an injected test executor')
  })
  vi.stubGlobal('fetch', siteverify)
  capturedConfirmationEmails.length = 0
  Object.assign(env, {
    ENVIRONMENT: 'test',
    TURNSTILE_EXPECTED_HOSTNAMES: `www.matchport.com.mx, ${host}`,
    TURNSTILE_EXPECTED_ACTION: sendStatus.action,
    TURNSTILE_SECRET_KEY: 'placeholder-turnstile-secret',
    IP_LIMITER: { limit: ipLimit },
    EMAIL_LIMITER: { limit: emailLimit },
    AE: { writeDataPoint: analytics },
    RESEND_MODE: 'capture',
    RESEND_FROM: 'no-reply@example.invalid',
    RESEND_REPLY_TO: 'contact@example.invalid',
    PUBLIC_SITE_URL: `https://${host}`,
    NEON_DATABASE_URL_RW: 'unused-in-tests',
    EMAIL_HASH_SALT: salt,
  })
})

afterEach(() => vi.unstubAllGlobals())

it('prereg.rejects_unknown_keys', async () => {
  expect((await submit({ ...payload(), unexpected: true })).status).toBe(400)
  expect(connect).not.toHaveBeenCalled()
})

it('prereg.rejects_missing_aviso_consent', async () => {
  expect(
    (await submit({ ...payload(), consent_aviso: undefined })).status,
  ).toBe(400)
})

it('prereg.rejects_missing_terms_consent', async () => {
  expect(
    (await submit({ ...payload(), consent_terms: undefined })).status,
  ).toBe(400)
})

it('prereg.marketing_defaults_false', () => {
  expect(preRegisterServerSchema.parse(payload()).consent_marketing).toBe(false)
})

it('prereg.phone_normalises_mx', () => {
  expect(preRegisterServerSchema.parse(payload()).phone).toBe('+520000000000')
})

it('prereg.company_required_except_independiente', () => {
  for (const role_hint of [
    'transportista_empresa',
    'forwarder',
    'agencia_aduanal',
    'transportista_independiente',
  ]) {
    expect(
      preRegisterServerSchema.safeParse({
        ...payload(),
        role_hint,
        company_name: undefined,
      }).success,
    ).toBe(role_hint === 'transportista_independiente')
  }
})

it('prereg.volumen_enum_only', () => {
  for (const volumen of ['1-20', '21-80', '81-200', '200+']) {
    expect(
      preRegisterServerSchema.parse({ ...payload(), volumen }).volumen,
    ).toBe(volumen)
  }
  expect(
    preRegisterServerSchema.safeParse({ ...payload(), volumen: '0-20' })
      .success,
  ).toBe(false)
})

it('prereg.honeypot_filled_returns_generic_200_no_write', async () => {
  // LOW-1: the opaque 200 fires whenever the honeypot is filled — even
  // when OTHER fields are also invalid (garbage email, empty name) — with
  // nothing written and no side effects consumed.
  const garbage = await submit({
    ...payload(),
    email: 'not-an-email',
    full_name: '',
    honeypot: 'filled',
  })
  expect(garbage.status).toBe(200)
  expect(await garbage.json()).toEqual(generic)
  const response = await submit({ ...payload(), honeypot: 'filled' })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual(generic)
  expect(siteverify).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
  expect(emailLimit).not.toHaveBeenCalled()
  expect(capturedConfirmationEmails).toHaveLength(0)
})

it('prereg.time_trap_fast_submit_dropped', async () => {
  for (const form_rendered_at of [Date.now(), Date.now() - 1_800_001]) {
    const response = await submit({ ...payload(), form_rendered_at })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(generic)
  }
  expect(siteverify).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
})

it('prereg.turnstile_fail_returns_400_captcha', async () => {
  for (const success of [false, true]) {
    siteverify.mockResolvedValueOnce(
      Response.json({
        ...sendStatus,
        success,
        'error-codes': ['timeout-or-duplicate'],
      }),
    )
    const response = await submit()
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ ok: false, error: 'captcha' })
  }
  expect(connect).not.toHaveBeenCalled()
})

it('prereg.turnstile_hostname_mismatch_rejected', async () => {
  siteverify.mockResolvedValueOnce(
    Response.json({ ...sendStatus, hostname: 'other.example.invalid' }),
  )
  const response = await submit()
  expect(response.status).toBe(400)
  expect(await response.json()).toEqual({ ok: false, error: 'captcha' })
})

const turnstileSettings = {
  // Non-production scope: the testing-key bypass is non-prod-only (F-L1).
  ENVIRONMENT: 'test',
  TURNSTILE_SECRET_KEY: 'placeholder-turnstile-secret',
  TURNSTILE_EXPECTED_ACTION: sendStatus.action,
}

it('turnstile.hostname_allowlist_includes_preview', async () => {
  expect(
    await verifyTurnstile(
      turnstileSettings,
      expectedHostnames(` www.matchport.com.mx, ${host}`),
      'synthetic-token',
      ip,
      siteverify,
    ),
  ).toBe(true)
  const [url, init] = siteverify.mock.calls[0]
  expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify')
  expect(init?.method).toBe('POST')
  const body = init?.body as URLSearchParams
  expect(body.get('response')).toBe('synthetic-token')
  expect(body.get('remoteip')).toBe(ip)
  expect(body.get('idempotency_key')).toMatch(/^[\da-f-]{36}$/)

  const otherHost = { ...sendStatus, hostname: 'example.com' }
  for (const flagged of [false, true]) {
    siteverify.mockResolvedValueOnce(
      Response.json({
        ...otherHost,
        metadata: { result_with_testing_key: flagged },
      }),
    )
    expect(
      await verifyTurnstile(
        turnstileSettings,
        new Set([host]),
        'synthetic-token',
        ip,
        siteverify,
      ),
    ).toBe(flagged)
  }
})

it('turnstile.action_mismatch_rejected', async () => {
  for (const flagged of [false, true]) {
    siteverify.mockResolvedValueOnce(
      Response.json({
        ...sendStatus,
        action: 'other',
        ...(flagged && { metadata: { result_with_testing_key: true } }),
      }),
    )
    expect(
      await verifyTurnstile(
        turnstileSettings,
        new Set([host]),
        'synthetic-token',
        ip,
        siteverify,
      ),
    ).toBe(flagged)
  }
})

it('turnstile.testing_key_flag_bypasses_hostname_and_action', async () => {
  // Non-production scopes only: the documented testing-key flag substitutes
  // for the hostname/action checks siteverify cannot supply with a test key.
  const verify = () =>
    verifyTurnstile(
      { ...turnstileSettings, ENVIRONMENT: 'preview' },
      new Set([host]),
      'synthetic-token',
      ip,
      siteverify,
    )
  const testing = {
    success: true,
    hostname: 'example.com',
    metadata: { result_with_testing_key: true },
  }
  siteverify.mockResolvedValueOnce(Response.json(testing))
  expect(await verify()).toBe(true)
  siteverify.mockResolvedValueOnce(
    Response.json({ ...testing, success: false }),
  )
  expect(await verify()).toBe(false)
  siteverify.mockResolvedValueOnce(
    Response.json({ ...testing, 'error-codes': ['timeout-or-duplicate'] }),
  )
  expect(await verify()).toBe(false)
})

it('turnstile.testing_key_bypass_refused_in_production', async () => {
  // F-L1: the refusal lives inside verifyTurnstile, not only in the route
  // guard — a flagged result never verifies when the injected env is
  // production-shaped, even when hostname AND action fully match.
  const settings = { ...turnstileSettings, ENVIRONMENT: 'production' }
  const hosts = new Set([host])
  siteverify.mockResolvedValueOnce(
    Response.json({
      ...sendStatus,
      metadata: { result_with_testing_key: true },
    }),
  )
  expect(
    await verifyTurnstile(settings, hosts, 'synthetic-token', ip, siteverify),
  ).toBe(false)
  // Unflagged, valid hostname/action responses still verify in production.
  siteverify.mockResolvedValueOnce(Response.json(sendStatus))
  expect(
    await verifyTurnstile(settings, hosts, 'synthetic-token', ip, siteverify),
  ).toBe(true)
})

it('prereg.oversized_body_rejected_400', async () => {
  const body = JSON.stringify({ ...payload(), full_name: 'á'.repeat(4096) })
  for (const headers of [{}, { 'content-length': '9000' }]) {
    const request = makeRequest(body, headers as HeadersInit)
    const { context, finish } = requestContext(request)
    const response = await preRegister(context)
    await finish()
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ ok: false, error: 'validation' })
  }
  expect(emailLimit).not.toHaveBeenCalled()
  expect(connect).not.toHaveBeenCalled()
})

it('prereg.error_response_has_no_stacktrace', async () => {
  const response = await submit()
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ ok: false, error: 'server' })
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(response.headers.get('content-security-policy')).toBe(
    "frame-ancestors 'none'",
  )
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('cache-control')).toBe('no-store')
})

it('prod.rejects_turnstile_test_keys_and_capture_mode', () => {
  const settings = {
    ...turnstileSettings,
    RESEND_MODE: 'live',
    PUBLIC_TURNSTILE_SITE_KEY: 'placeholder-site-key',
  }
  expect(productionBindingsSafe(settings)).toBe(true)
  expect(productionBindingsSafe({ ...settings, RESEND_MODE: 'capture' })).toBe(
    false,
  )
  for (const prefix of ['1x', '2x', '3x']) {
    expect(
      productionBindingsSafe({
        ...settings,
        PUBLIC_TURNSTILE_SITE_KEY: `${prefix}test`,
      }),
    ).toBe(false)
    expect(
      productionBindingsSafe({
        ...settings,
        TURNSTILE_SECRET_KEY: `${prefix}test`,
      }),
    ).toBe(false)
  }
  expect(
    productionBindingsSafe({ ...settings, TURNSTILE_SECRET_KEY: '' }),
  ).toBe(false)
})

it('prereg.emits_ae_datapoint_on_error', async () => {
  siteverify.mockResolvedValueOnce(Response.json({ success: false }))
  await submit()
  expect(analytics).toHaveBeenCalledExactlyOnceWith({
    indexes: ['/api/pre-register'],
    blobs: ['captcha'],
    doubles: [1],
  })
})

it('prereg.method_and_origin_gates_do_not_call_limiters', async () => {
  const request = new Request(`https://${host}/api/pre-register`)
  const methodContext = requestContext(request)
  const response = await preRegister(methodContext.context)
  expect(response.status).toBe(405)
  expect(response.headers.get('allow')).toBe('POST')
  await methodContext.finish()
  // INFO-1: the 405 (guard now inside the try) carries the full baseline.
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(response.headers.get('content-security-policy')).toBe(
    "frame-ancestors 'none'",
  )
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('cache-control')).toBe('no-store')
  // INFO-1: a runtime WITHOUT cfContext still gets the baselined 405
  // (reject uses optional chaining) instead of Astro default error page.
  const bareContext = {
    request,
    url: new URL(request.url),
    site: new URL('https://www.matchport.com.mx'),
    locals: {},
  } as unknown as APIContext
  const bare = await preRegister(bareContext)
  expect(bare.status).toBe(405)
  expect(bare.headers.get('x-frame-options')).toBe('DENY')
  expect(bare.headers.get('cache-control')).toBe('no-store')
  const post = makeRequest(JSON.stringify(payload()))
  post.headers.set('origin', 'https://other.example.invalid')
  const originContext = requestContext(post)
  expect((await preRegister(originContext.context)).status).toBe(400)
  await originContext.finish()
  expect(ipLimit).not.toHaveBeenCalled()
})

it('prereg.rate_limiters_use_normalized_keys_in_order', async () => {
  ipLimit.mockResolvedValueOnce({ success: false })
  const request = makeRequest('not json')
  const { context, finish } = requestContext(request)
  expect((await preRegister(context)).status).toBe(429)
  expect(request.bodyUsed).toBe(false)
  await finish()
  expect(emailLimit).not.toHaveBeenCalled()
  expect(ipLimit).toHaveBeenCalledWith({ key: ip })
  emailLimit.mockResolvedValueOnce({ success: false })
  expect((await submit()).status).toBe(429)
  expect(emailLimit).toHaveBeenCalledExactlyOnceWith({
    key: createHash('sha256').update(email).digest('hex'),
  })
  expect(siteverify).not.toHaveBeenCalled()
})

it('health.serves_preview_without_db_and_fails_closed_on_production', async () => {
  const preview = requestContext(new Request(`https://${host}/api/health`))
  const ok = await health(preview.context)
  expect(ok.status).toBe(200)
  expect(await ok.json()).toEqual({ ok: true })
  const production = requestContext(
    new Request('https://www.matchport.com.mx/api/health'),
  )
  expect((await health(production.context)).status).toBe(500)
  expect(connect).not.toHaveBeenCalled()
})

describe.skipIf(!process.env.DATABASE_URL)(
  'PR-5 against ephemeral Postgres',
  () => {
    let admin: Client

    beforeEach(async () => {
      admin = superClient()
      await admin.connect()
      await admin.query('TRUNCATE pre_registrations, consent_evidence')
      // Swap only the transport. Every POST executes the production CTE with
      // the real landing_rw grants, on a separate connection for each call.
      connect.mockReturnValue(async (statement, params) => {
        const client = roleClient('landing_rw')
        await client.connect()
        try {
          return (await client.query(statement, params)).rows
        } finally {
          await client.end()
        }
      })
    })

    afterEach(async () => admin.end())

    async function leadRows() {
      return (
        await admin.query('SELECT * FROM pre_registrations WHERE email = $1', [
          email,
        ])
      ).rows
    }

    async function evidenceRows() {
      return (await admin.query('SELECT * FROM consent_evidence')).rows
    }

    it('prereg.new_email_creates_pending_and_sends', async () => {
      const response = await submit({
        ...payload(),
        full_name: '<Prueba>\r\n & A',
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(generic)
      expect(await leadRows()).toMatchObject([{ email, status: 'pending' }])
      expect(await evidenceRows()).toHaveLength(1)
      expect(capturedConfirmationEmails).toHaveLength(1)
      const message = capturedConfirmationEmails[0]
      expect(message.to).toBe(email)
      expect(message.subject).toBe('Confirma tu correo — MatchPort')
      expect(message.html).toContain('&lt;Prueba&gt; &amp; A')
      expect(message.html).not.toContain('<Prueba>')
      expect(message.text).toContain('<Prueba> & A')
      expect(message.html).toContain(`href="https://${host}/api/confirm?token=`)
    })

    it('prereg.duplicate_pending_within_15min_no_resend_generic_200', async () => {
      expect((await submit()).status).toBe(200)
      const [before] = await leadRows()
      const response = await submit()
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(generic)
      expect(await leadRows()).toEqual([before])
      expect(await evidenceRows()).toHaveLength(1)
      expect(capturedConfirmationEmails).toHaveLength(1)
    })

    it('prereg.duplicate_pending_after_15min_resends', async () => {
      expect((await submit()).status).toBe(200)
      const [before] = await leadRows()
      await admin.query(
        "UPDATE pre_registrations SET confirmation_sent_at = now() - interval '16 min' WHERE id = $1",
        [before.id],
      )
      const response = await submit({ ...payload(), consent_marketing: true })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(generic)
      const [after] = await leadRows()
      expect(after.id).toBe(before.id)
      expect(after.confirmation_token_hash).not.toEqual(
        before.confirmation_token_hash,
      )
      expect(after.consent_marketing).toBe(true)
      expect(await evidenceRows()).toHaveLength(2)
      expect(capturedConfirmationEmails).toHaveLength(2)
      expect(tokenFromCapture(1)).not.toBe(tokenFromCapture())
    })

    it('prereg.confirmed_email_no_resend_generic_200', async () => {
      await seedLead(admin, { email, status: 'confirmed' })
      const [before] = await leadRows()
      const response = await submit()
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(generic)
      expect(await leadRows()).toEqual([before])
      expect(capturedConfirmationEmails).toHaveLength(0)
    })

    it('prereg.concurrent_new_email_sends_once', async () => {
      const responses = await Promise.all([submit(), submit()])
      for (const response of responses) {
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual(generic)
      }
      const leads = await leadRows()
      const tokens = leads.filter(
        (lead) => lead.confirmation_token_hash?.length === 32,
      )
      expect(leads).toHaveLength(1)
      expect(tokens).toHaveLength(1)
      expect(await evidenceRows()).toHaveLength(1)
      expect(capturedConfirmationEmails).toHaveLength(1)
      expect(tokens[0].confirmation_token_hash).toEqual(
        createHash('sha256')
          .update(tokenFromCapture() ?? '')
          .digest(),
      )
      console.info(
        `Two parallel submissions for the same new email → ${leads.length} row, ${tokens.length} token, ${capturedConfirmationEmails.length} send.`,
      )
    })

    it('prereg.upsert_and_consent_evidence_atomic', async () => {
      await admin.query(
        'ALTER TABLE consent_evidence ADD CONSTRAINT pr5_test_failure CHECK (false) NOT VALID',
      )
      try {
        expect((await submit()).status).toBe(500)
        expect(await leadRows()).toHaveLength(0)
        expect(await evidenceRows()).toHaveLength(0)
        expect(capturedConfirmationEmails).toHaveLength(0)
      } finally {
        await admin.query(
          'ALTER TABLE consent_evidence DROP CONSTRAINT pr5_test_failure',
        )
      }
      expect((await submit()).status).toBe(200)
      expect(await leadRows()).toHaveLength(1)
      expect(await evidenceRows()).toHaveLength(1)
    })

    it('prereg.response_timing_uniform_across_branches', async () => {
      const measure = async () => {
        const { context, finish } = requestContext(
          makeRequest(JSON.stringify(payload())),
        )
        const start = performance.now()
        const response = await preRegister(context)
        const duration = performance.now() - start
        await finish()
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual(generic)
        return duration
      }
      const fresh = await measure()
      const pending = await measure()
      await admin.query(
        "UPDATE pre_registrations SET status = 'confirmed', confirmed_at = now() WHERE email = $1",
        [email],
      )
      const confirmed = await measure()
      // Loose CI regression bound, not proof of production timing parity.
      expect(
        Math.max(fresh, pending, confirmed) -
          Math.min(fresh, pending, confirmed),
      ).toBeLessThan(250)
    })

    it('prereg.server_stamps_consent_version_ignores_client', async () => {
      const rejected = await submit({
        ...payload(),
        consent_aviso_version: 'client',
        consent_terms_version: 'client',
      })
      expect(rejected.status).toBe(400)
      expect(await leadRows()).toHaveLength(0)
      expect((await submit()).status).toBe(200)
      const stamp = {
        consent_aviso_version: markdownEntry('legal', 'aviso-de-privacidad')
          .version,
        consent_terms_version: markdownEntry('legal', 'terminos').version,
        consent_user_agent: 'prereg-vitest',
        consent_at: expect.any(Date),
      }
      expect(await leadRows()).toMatchObject([stamp])
      expect(await evidenceRows()).toMatchObject([stamp])
      const { rows } = await admin.query(
        'SELECT host(consent_ip) AS ip FROM pre_registrations UNION ALL SELECT host(consent_ip) AS ip FROM consent_evidence',
      )
      expect(rows).toEqual([{ ip }, { ip }])
    })

    it('prereg.token_stored_as_sha256_not_cleartext', async () => {
      expect((await submit()).status).toBe(200)
      const token = tokenFromCapture()
      expect(token).toMatch(/^[a-f0-9]{64}$/)
      const [lead] = await leadRows()
      expect(lead.confirmation_token_hash).toEqual(
        createHash('sha256')
          .update(token ?? '')
          .digest(),
      )
      expect(
        lead.confirmation_expires_at.getTime() -
          lead.confirmation_sent_at.getTime(),
      ).toBe(48 * 60 * 60 * 1000)
    })

    it('prereg.consent_evidence_row_written_hashed_email', async () => {
      expect((await submit()).status).toBe(200)
      const [evidence] = await evidenceRows()
      expect(evidence.email_sha256).toEqual(
        createHmac('sha256', salt).update(email).digest(),
      )
      expect(evidence.email_sha256).not.toEqual(
        createHash('sha256').update(email).digest(),
      )
    })

    it('prereg.consent_evidence_not_written_on_already_confirmed', async () => {
      await seedLead(admin, { email, status: 'confirmed' })
      expect((await submit()).status).toBe(200)
      expect(await evidenceRows()).toHaveLength(0)
    })

    it('prereg.injection_strings_safe', async () => {
      const full_name = "Prueba d'ejemplo (A; B) -- texto"
      expect((await submit({ ...payload(), full_name })).status).toBe(200)
      expect(await leadRows()).toMatchObject([{ full_name }])
      expect(await evidenceRows()).toHaveLength(1)
    })
  },
)
