import { getEntry } from 'astro:content'
import { env } from 'cloudflare:workers'
import type { APIRoute } from 'astro'
import copy from '../../content/copy/pre-register-response.es.json'
import { connectPreRegistrationDb, issuePreRegistration } from '../../lib/db'
import { sendConfirmationEmail } from '../../lib/email'
import { requestBindingsSafe } from '../../lib/guards'
import { workerJson } from '../../lib/headers'
import { checkEmailLimit, checkIpLimit } from '../../lib/ratelimit'
import {
  generateConfirmationToken,
  hmacSha256Buffer,
  sha256Buffer,
} from '../../lib/token'
import { expectedHostnames, verifyTurnstile } from '../../lib/turnstile'
import {
  preRegisterServerSchema,
  readPreRegisterJson,
} from '../../lib/validation'

export const prerender = false

function accepted(): Response {
  return workerJson({ ok: true, message: copy.success })
}

function originAllowed(
  origin: string | null,
  hosts: ReadonlySet<string>,
): boolean {
  if (origin === null) return true
  try {
    const url = new URL(origin)
    return (
      url.origin === origin &&
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      hosts.has(url.hostname)
    )
  } catch {
    return false
  }
}

function isHoneypotFilled(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false
  const honeypot = (body as Record<string, unknown>).honeypot
  return typeof honeypot === 'string' && honeypot.length > 0
}

export const ALL: APIRoute = async ({ request, locals, site, url }) => {
  // Astro's pinned adapter removed `locals.runtime`; bindings are read here
  // (never at module scope) and waitUntil comes from `locals.cfContext`.
  const bindings = env
  const ctx = locals.cfContext
  async function record(outcome: string) {
    try {
      // The native Analytics Engine API returns void, not a promise.
      bindings.AE.writeDataPoint({
        indexes: ['/api/pre-register'],
        blobs: [outcome],
        doubles: [1],
      })
    } catch {
      // A telemetry error must not change the response or leak provider details.
    }
  }
  function reject(status: number, error: string, extra?: HeadersInit) {
    // INFO-1: optional chaining — a runtime without `cfContext` must skip
    // telemetry, never the response itself (which carries the baseline).
    ctx?.waitUntil?.(record(error))
    return workerJson({ ok: false, error }, status, extra)
  }

  try {
    // INFO-1: the method guard lives INSIDE the try, so no pre-try throw
    // can swap this reject for Astro's default error page (which would
    // skip the in-route header baseline).
    if (request.method !== 'POST')
      return reject(405, 'method', { Allow: 'POST' })
    const hosts = expectedHostnames(bindings.TURNSTILE_EXPECTED_HOSTNAMES)
    if (!originAllowed(request.headers.get('origin'), hosts))
      return reject(400, 'validation')
    if (!requestBindingsSafe(bindings, url, site)) return reject(500, 'server')

    const ip = request.headers.get('cf-connecting-ip')
    if (!ip) return reject(500, 'server')
    if (!(await checkIpLimit(bindings, ip))) return reject(429, 'rate_limited')

    let body: unknown
    try {
      body = await readPreRegisterJson(request)
    } catch {
      return reject(400, 'validation')
    }
    // LOW-1: a FILLED honeypot always gets the silent generic 200 with
    // nothing written — detected on the raw parsed body BEFORE zod, so it
    // is opaque even when other fields are invalid too (a honeypot +
    // garbage payload is indistinguishable from a honeypot alone).
    if (isHoneypotFilled(body)) return accepted()
    const parsed = preRegisterServerSchema.safeParse(body)
    if (!parsed.success) return reject(400, 'validation')
    const lead = parsed.data
    if (!(await checkEmailLimit(bindings, lead.email)))
      return reject(429, 'rate_limited')

    const age = Date.now() - lead.form_rendered_at
    if (age < 2_000 || age > 1_800_000) return accepted()

    if (!(await verifyTurnstile(bindings, hosts, lead.turnstileToken, ip)))
      return reject(400, 'captcha')

    const token = generateConfirmationToken()
    if (!bindings.EMAIL_HASH_SALT) return reject(500, 'server')
    const [aviso, terms, tokenHash, emailHmac] = await Promise.all([
      getEntry('legal', 'aviso-de-privacidad'),
      getEntry('legal', 'terminos'),
      sha256Buffer(token),
      hmacSha256Buffer(bindings.EMAIL_HASH_SALT, lead.email),
    ])
    if (!aviso || !terms) return reject(500, 'server')
    const issue = await issuePreRegistration(
      connectPreRegistrationDb(bindings.NEON_DATABASE_URL_RW),
      lead,
      {
        avisoVersion: aviso.data.version,
        termsVersion: terms.data.version,
        ip,
        userAgent: request.headers.get('user-agent') ?? '',
        emailHmac,
      },
      tokenHash,
    )

    if (issue) {
      ctx.waitUntil(
        (async () => {
          // Astro's glob loader generates `confirmes` from `confirm.es.md`.
          const entry = await getEntry('email', 'confirmes')
          if (!entry?.body || !entry.rendered?.html)
            throw new Error('Missing confirmation template')
          await sendConfirmationEmail(
            bindings,
            {
              subject: entry.data.subject,
              text: entry.body,
              html: entry.rendered.html,
            },
            { email: lead.email, fullName: lead.full_name },
            token,
          )
        })().catch(() => record('email_failed')),
      )
    }

    return accepted()
  } catch {
    return reject(500, 'server')
  }
}
