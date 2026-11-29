import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { APIContext } from 'astro'
import type { Client } from 'pg'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import landing from '../../src/content/copy/landing.es.json'
import { connectPreRegistrationDb } from '../../src/lib/db'
import {
  capturedConfirmationEmails,
  sendConfirmationEmail,
} from '../../src/lib/email'
import { ALL as confirm } from '../../src/pages/api/confirm'
import { env } from '../stubs/cloudflare-workers'
import { roleClient, seedLead, superClient } from './fixtures'

/**
 * PR-6 (plan §8, LP-3c): /api/confirm — the 🔐H2 GET-must-not-mutate
 * interstitial, the atomic single-use POST confirm, the result pages and
 * the confirmation-email contract inherited from PR-5.
 *
 * Structure mirrors tests/db/prereg.test.ts: the mocked-runtime tests at
 * the top always run; the `PR-6 against ephemeral Postgres` block runs the
 * REAL conditional UPDATE through the landing_rw role and skips cleanly
 * (green) when DATABASE_URL is unset (tests/db/global-setup.ts).
 */

vi.mock('../../src/lib/db', { spy: true })

const copy = landing['landing.es'].confirm
const host = 'preview.example.test'
const TOKEN = 'a'.repeat(64) // valid 64-hex shape
const connect = vi.mocked(connectPreRegistrationDb)
const executed: Array<{ statement: string; params: unknown[] }> = []

function hash(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function requestContext(request: Request): APIContext {
  return {
    request,
    url: new URL(request.url),
    site: new URL('https://www.matchport.com.mx'),
    locals: { cfContext: { waitUntil: () => {} } },
  } as unknown as APIContext
}

function getInterstitial(
  token: string | null,
  method: 'GET' | 'HEAD' = 'GET',
): Request {
  const url = new URL(`https://${host}/api/confirm`)
  if (token !== null) url.searchParams.set('token', token)
  return new Request(url, { method })
}

function postForm(fields: Record<string, string>, urlToken?: string): Request {
  const url = new URL(`https://${host}/api/confirm`)
  if (urlToken !== undefined) url.searchParams.set('token', urlToken)
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  })
}

async function call(request: Request): Promise<Response> {
  return confirm(requestContext(request))
}

beforeEach(() => {
  executed.length = 0
  capturedConfirmationEmails.length = 0
  connect
    .mockReset()
    .mockReturnValue(async (statement: string, params: unknown[]) => {
      executed.push({ statement, params })
      return []
    })
  Object.assign(env, { NEON_DATABASE_URL_RW: 'unused-in-tests' })
})

// ─── GET interstitial ────────────────────────────────────────────────────────

it('headers.interstitial_sets_frame_ancestors_and_no_store', async () => {
  const response = await call(getInterstitial(TOKEN))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
  // 🔐R2-N3 — `_headers` does not cover Worker responses; the route sets the
  // full baseline itself. no-store: the interstitial carries the single-use
  // token, so it must never be cached.
  expect(response.headers.get('content-security-policy')).toBe(
    "frame-ancestors 'none'",
  )
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  const body = await response.text()
  expect(body).toContain('<form method="POST" action="/api/confirm">')
  expect(body).toContain(`name="token" value="${TOKEN}"`)
  expect(body).toContain(copy.interstitial.submit)
  // The GET branch never touches the database — nothing to mutate or probe.
  expect(connect).not.toHaveBeenCalled()
})

it('confirm.get_renders_generic_interstitial_without_echo', async () => {
  // A malformed token still gets the SAME page (no error text, no
  // reflection of attacker input, no DB read — enumeration-safe on GET).
  const payload = '<script>alert(1)</script>zzzz'
  const response = await call(getInterstitial(payload))
  expect(response.status).toBe(200)
  const body = await response.text()
  expect(body).toContain('name="token" value=""')
  expect(body).not.toContain('<script')
  expect(body).not.toContain('alert')
  expect(body).not.toContain('zzzz')
  expect(connect).not.toHaveBeenCalled()
})

// ─── POST confirm (mocked executor) ─────────────────────────────────────────

it('confirm.non_hex_token_rejected', async () => {
  for (const bad of [
    'zz-not-hex',
    'A'.repeat(64), // uppercase never matches the generated lowercase form
    'a'.repeat(63),
    'a'.repeat(65),
    '',
  ]) {
    const response = await call(postForm({ token: bad }))
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/enlace-no-valido')
  }
  // Every POST follows the uniform SHA-256 → conditional-UPDATE path — no
  // shape shortcut, so the outcome (and its timing) never reveals WHY a
  // link is invalid; garbage simply hashes to a hash nothing matches.
  expect(executed).toHaveLength(5)
  expect(executed.map((run) => run.params[0])).toEqual(
    ['zz-not-hex', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), ''].map(
      hash,
    ),
  )
})

it('confirm.post_reads_token_from_body_not_url', async () => {
  // 🔐R2: the mutating request takes the token from the BODY — a token
  // sitting in the URL alone can never confirm.
  connect.mockReturnValueOnce(async (statement: string, params: unknown[]) => {
    executed.push({ statement, params })
    return [{ id: 1 }]
  })
  const response = await call(postForm({ token: TOKEN }, 'f'.repeat(64)))
  expect(response.headers.get('location')).toBe('/confirmado')
  expect(executed[0]?.params[0]).toEqual(hash(TOKEN))
  const urlOnly = await call(postForm({}, 'f'.repeat(64)))
  expect(urlOnly.headers.get('location')).toBe('/enlace-no-valido')
  expect(executed[1]?.params[0]).toEqual(hash(''))
})

it('confirm.method_guard_returns_405_for_other_methods', async () => {
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const request = new Request(`https://${host}/api/confirm`, { method })
    const response = await call(request)
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('GET, POST')
    // The 405 keeps the full in-route baseline (mirrors PR-5's INFO-1).
    expect(response.headers.get('x-frame-options')).toBe('DENY')
    expect(response.headers.get('cache-control')).toBe('no-store')
  }
  expect(executed).toHaveLength(0)
})

it('confirm.oversized_post_body_rejected_generic', async () => {
  const response = await call(postForm({ token: 'x'.repeat(8 * 1024) }))
  expect(response.status).toBe(302)
  expect(response.headers.get('location')).toBe('/enlace-no-valido')
  expect(executed).toHaveLength(0)
})

it('confirm.internal_error_returns_500_without_stacktrace', async () => {
  connect.mockReset().mockImplementation(() => {
    throw new Error('driver detail with secret-host.internal')
  })
  const response = await call(postForm({ token: TOKEN }))
  expect(response.status).toBe(500)
  const body = await response.text()
  expect(JSON.parse(body)).toEqual({ ok: false, error: 'server' })
  expect(body).not.toContain('secret-host')
  expect(response.headers.get('cache-control')).toBe('no-store')
  // A missing DB binding fails closed with the same generic 500.
  delete env.NEON_DATABASE_URL_RW
  expect((await call(postForm({ token: TOKEN }))).status).toBe(500)
})

// ─── static result pages: _headers policy (PR-3, verified not duplicated) ────

it('headers.referrer_policy_no_referrer_on_confirm_pages', () => {
  // The STATIC pages get Referrer-Policy: no-referrer from public/_headers
  // (shipped in PR-3); this pins the rules so they cannot silently regress
  // (the Worker-rendered interstitial sets it in-route instead — above).
  const rules = staticHeaderRules()
  for (const path of ['/api/confirm', '/confirmado', '/enlace-no-valido']) {
    expect(rules.get(path), `${path} block`).toContain(
      'referrer-policy: no-referrer',
    )
  }
})

function staticHeaderRules(): Map<string, string[]> {
  const text = readFileSync(
    new URL('../../public/_headers', import.meta.url),
    'utf8',
  )
  const rules = new Map<string, string[]>()
  let path: string | null = null
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (!/^\s/.test(line)) {
      path = trimmed
      rules.set(path, [])
    } else if (path) {
      rules.get(path)?.push(trimmed.toLowerCase())
    }
  }
  return rules
}

// ─── confirmation email contract (PR-5 lib, verified for PR-6) ──────────────

describe('src/lib/email.ts confirmation contract', () => {
  // Plan §6.1 EMAIL-2026-11-v0.1: From notificaciones.matchport.com.mx /
  // Reply-To contacto@matchport.mx — the deployed scope vars carry these
  // and the lib must forward them verbatim.
  const settings = {
    PUBLIC_SITE_URL: 'https://www.matchport.com.mx',
    RESEND_API_KEY: 'placeholder-unused-in-capture',
    RESEND_MODE: 'capture',
    RESEND_FROM: 'no-reply@notificaciones.matchport.com.mx',
    RESEND_REPLY_TO: 'contacto@matchport.mx',
  }
  const recipient = { email: 'usuario@example.invalid', fullName: 'Prueba' }

  function template() {
    const source = readFileSync(
      new URL('../../src/content/email/confirm.es.md', import.meta.url),
      'utf8',
    )
    const [, frontmatter, body] = source.split(/^---\r?$/m)
    const text = body.trim()
    return {
      // The subject comes from the file's frontmatter (L-1: brand case),
      // so this template can never silently diverge from the content pack.
      subject: /^subject: (.+)$/m.exec(frontmatter)?.[1] ?? '',
      text,
      html: `<p>${text}</p>`,
    }
  }

  it('email.confirm_link_uses_site_url_and_cleartext_token', async () => {
    await sendConfirmationEmail(settings, template(), recipient, TOKEN)
    const message = capturedConfirmationEmails.at(-1)
    const link = `https://www.matchport.com.mx/api/confirm?token=${TOKEN}`
    // The link opens the GET interstitial, host pinned to PUBLIC_SITE_URL
    // (never a Host header), carrying the CLEARTEXT token — the SHA-256
    // form exists only at rest in pre_registrations.
    expect(new URL(link).origin).toBe(settings.PUBLIC_SITE_URL)
    expect(message?.text).toContain(`Confirmar mi correo: ${link}`)
    expect(message?.html).toContain(`href="${link}"`)
    expect(message?.text).toContain(TOKEN)
  })

  it('email.aviso_link_uses_site_url', async () => {
    // L-3 (legal round 1): the Aviso de Privacidad footer link must be one
    // click away and interpolated by the renderer from PUBLIC_SITE_URL —
    // the SAME mechanism as the confirm link — so preview/local sends point
    // at their own host, never a hardcoded production URL.
    await sendConfirmationEmail(settings, template(), recipient, TOKEN)
    const message = capturedConfirmationEmails.at(-1)
    const aviso = `${settings.PUBLIC_SITE_URL}/aviso-de-privacidad`
    expect(new URL(aviso).origin).toBe(settings.PUBLIC_SITE_URL)
    expect(message?.text).toContain(`Aviso de Privacidad: ${aviso}`)
    expect(message?.html).toContain(`href="${aviso}"`)
  })

  it('email.html_escapes_user_supplied_name', async () => {
    // 🔐M6: the name is attacker-controlled (zod allows any 2–120 chars).
    const fullName = 'Atacante <img src=x onerror=alert(1)> & "cita"'
    await sendConfirmationEmail(
      settings,
      template(),
      { ...recipient, fullName },
      TOKEN,
    )
    const message = capturedConfirmationEmails.at(-1)
    expect(message?.html).toContain(
      '&lt;img src=x onerror=alert(1)&gt; &amp; &quot;cita&quot;',
    )
    expect(message?.html).not.toContain('<img')
    // The plain-text part keeps the raw name (no HTML to escape there)…
    expect(message?.text).toContain(fullName)
    // …and CR/LF is stripped from the name everywhere (header-injection
    // shape: no line may start with an injected header).
    capturedConfirmationEmails.length = 0
    await sendConfirmationEmail(
      settings,
      template(),
      { ...recipient, fullName: 'Ana\r\nBcc: victima@example.invalid' },
      TOKEN,
    )
    const folded = capturedConfirmationEmails.at(-1)
    expect(folded?.html.includes('\r')).toBe(false)
    expect(folded?.text.includes('\r')).toBe(false)
    expect(
      folded?.text.split('\n').every((line) => !line.startsWith('Bcc:')),
    ).toBe(true)
  })

  it('email.reply_to_is_contacto_matchport_mx', async () => {
    await sendConfirmationEmail(settings, template(), recipient, TOKEN)
    const message = capturedConfirmationEmails.at(-1)
    expect(message?.replyTo).toBe('contacto@matchport.mx')
    expect(message?.from).toBe('no-reply@notificaciones.matchport.com.mx')
  })
})

// ─── real ephemeral Postgres (landing_rw, real conditional UPDATE) ───────────

describe.skipIf(!process.env.DATABASE_URL)(
  'PR-6 against ephemeral Postgres',
  () => {
    let admin: Client
    const email = 'confirm-flow@example.invalid'
    let tokenCounter = 0

    beforeEach(async () => {
      admin = superClient()
      await admin.connect()
      await admin.query('TRUNCATE pre_registrations, consent_evidence')
      // Swap only the transport: every POST executes the production UPDATE
      // with the real landing_rw grants on a fresh connection.
      connect.mockReset().mockImplementation(() => {
        return async (statement: string, params: unknown[]) => {
          const client = roleClient('landing_rw')
          await client.connect()
          try {
            return (await client.query(statement, params)).rows
          } finally {
            await client.end()
          }
        }
      })
    })

    afterEach(async () => {
      await admin.end()
    })

    function freshToken(): { token: string; hash: Buffer } {
      const token = createHash('sha256')
        .update(`pr6-token-${++tokenCounter}`)
        .digest('hex')
      return { token, hash: hash(token) }
    }

    /** Pending lead with a real single-use token (+48 h) by default. */
    async function seedPending(
      lead: { status?: 'pending' | 'confirmed'; expiresAt?: Date } = {},
    ): Promise<{ token: string; tokenHash: Buffer; id: string }> {
      const id = await seedLead(admin, {
        email,
        status: lead.status ?? 'pending',
      })
      const { token, hash: tokenHash } = freshToken()
      await admin.query(
        `UPDATE pre_registrations
            SET confirmation_token_hash = $1,
                confirmation_sent_at = now(),
                confirmation_expires_at = $2
          WHERE id = $3`,
        [
          tokenHash,
          lead.expiresAt ?? new Date(Date.now() + 48 * 3600 * 1000),
          id,
        ],
      )
      return { token, tokenHash, id }
    }

    async function leadRow() {
      const { rows } = await admin.query(
        `SELECT status, confirmation_token_hash, confirmed_at, updated_at
           FROM pre_registrations WHERE email = $1`,
        [email],
      )
      return rows[0]
    }

    it('confirm.valid_token_sets_confirmed_and_nulls_hash', async () => {
      const { token } = await seedPending()
      const response = await call(postForm({ token }))
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe('/confirmado')
      const row = await leadRow()
      expect(row.status).toBe('confirmed')
      expect(row.confirmation_token_hash).toBeNull()
    })

    it('confirm.expired_token_rejected_generic', async () => {
      const { token } = await seedPending({
        expiresAt: new Date(Date.now() - 60_000),
      })
      const before = await leadRow()
      const response = await call(postForm({ token }))
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe('/enlace-no-valido')
      // Refused atomically: nothing changed, the token is intact.
      expect(await leadRow()).toEqual(before)
    })

    it('confirm.reused_token_rejected_generic', async () => {
      const { token } = await seedPending()
      expect((await call(postForm({ token }))).headers.get('location')).toBe(
        '/confirmado',
      )
      const replay = await call(postForm({ token }))
      expect(replay.status).toBe(302)
      expect(replay.headers.get('location')).toBe('/enlace-no-valido')
      const row = await leadRow()
      expect(row.status).toBe('confirmed')
      expect(row.confirmation_token_hash).toBeNull()
    })

    it('confirm.unknown_token_rejected_generic', async () => {
      const { tokenHash } = await seedPending()
      const stranger = freshToken().token
      const response = await call(postForm({ token: stranger }))
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe('/enlace-no-valido')
      const row = await leadRow()
      expect(row.status).toBe('pending')
      expect(row.confirmation_token_hash).toEqual(tokenHash)
    })

    it('confirm.already_confirmed_rejected_generic', async () => {
      // A confirmed row that still carries a matching, unexpired hash: the
      // status='pending' clause must refuse the re-confirm.
      const { token } = await seedPending({ status: 'confirmed' })
      const before = await leadRow()
      const response = await call(postForm({ token }))
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe('/enlace-no-valido')
      expect(await leadRow()).toEqual(before)
    })

    it('confirm.sets_confirmed_at', async () => {
      const { token } = await seedPending()
      expect((await leadRow()).confirmed_at).toBeNull()
      const before = Date.now()
      await call(postForm({ token }))
      const confirmedAt = (await leadRow()).confirmed_at as Date
      expect(confirmedAt).not.toBeNull()
      // Stamped by the UPDATE itself (DB now()), not the seed.
      expect(confirmedAt.getTime()).toBeGreaterThan(before - 2000)
      expect(confirmedAt.getTime()).toBeLessThan(Date.now() + 2000)
    })

    it('confirm.get_does_not_mutate', async () => {
      const { token } = await seedPending()
      const before = await leadRow()
      const response = await call(getInterstitial(token))
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('<form method="POST"')
      expect(await leadRow()).toEqual(before)
    })

    it('confirm.scanner_prefetch_safe', async () => {
      // 🔐H2: Proofpoint/M365 Safe Links & unfurlers pre-fetch GET/HEAD —
      // the row must survive both untouched; only the POST confirms.
      const { token, tokenHash } = await seedPending()
      for (const method of ['HEAD', 'GET'] as const) {
        const response = await call(getInterstitial(token, method))
        expect(response.status).toBe(200)
        const row = await leadRow()
        expect(row.status).toBe('pending')
        expect(row.confirmation_token_hash).toEqual(tokenHash)
      }
      expect((await call(postForm({ token }))).headers.get('location')).toBe(
        '/confirmado',
      )
      const row = await leadRow()
      expect(row.status).toBe('confirmed')
      expect(row.confirmation_token_hash).toBeNull()
    })
  },
)
