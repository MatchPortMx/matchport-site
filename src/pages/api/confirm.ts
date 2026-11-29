import { env } from 'cloudflare:workers'
import type { APIRoute } from 'astro'
import landing from '../../content/copy/landing.es.json'
import { connectPreRegistrationDb } from '../../lib/db'
import { workerJson, workerResponse } from '../../lib/headers'
import { sha256Buffer } from '../../lib/token'

export const prerender = false

const copy = landing['landing.es'].confirm

/**
 * 🔐H2 (plan §8 PR-6): scanners and link unfurlers (Proofpoint / M365 Safe
 * Links) pre-fetch confirmation links with GET/HEAD — never POST. Only the
 * POST branch below mutates, so a prefetch can NEVER burn the single-use
 * token. HEAD renders the same interstitial as GET (RFC 9110 §9.3.2: HEAD
 * mirrors GET minus the body — the runtime strips it), which is what a
 * `curl -I` on the emailed link sees: 200, zero state change.
 */
const READ_METHODS = new Set(['GET', 'HEAD'])

/** Generated tokens are exactly 64 lowercase hex chars (src/lib/token.ts). */
const TOKEN_PATTERN = /^[a-f0-9]{64}$/

const MAX_FORM_BYTES = 8 * 1024

/**
 * The single authority for confirmation (plan §8 PR-6, verbatim). Atomic
 * and conditional: a row flips to `confirmed` ONLY while the token hash is
 * still present, unexpired and pending — and the hash is nulled in the same
 * statement, so a replay can never match again (single-use). Runs as the
 * `landing_rw` role (UPDATE granted in migration 0001).
 */
const CONFIRM = `
UPDATE pre_registrations
   SET status = 'confirmed',
       confirmed_at = now(),
       confirmation_token_hash = NULL
 WHERE confirmation_token_hash = $1
   AND confirmation_expires_at > now()
   AND status = 'pending'
RETURNING id
`

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

/**
 * The non-mutating interstitial. NEVER reads the database — the page is
 * byte-identical whether the token is valid, expired, used or garbage, so a
 * GET leaks nothing (enumeration-safe) and mutates nothing (🔐H2). Only a
 * well-formed 64-hex token is reflected into the hidden field; anything
 * else renders the same page with an empty value (no error echo, no
 * unbounded reflection).
 */
function interstitial(tokenParam: string | null): Response {
  const token =
    tokenParam !== null && TOKEN_PATTERN.test(tokenParam) ? tokenParam : ''
  const page = copy.interstitial
  const html = `<!doctype html>
<html lang="es-MX">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.title)}</title>
<style>
*{box-sizing:border-box}
body{background:#07112a;color:#fafbff;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;padding:24px}
main{background:#0d1e40;border:1px solid #112252;border-radius:16px;max-width:420px;padding:32px;text-align:center}
h1{font-size:1.5rem;margin:0 0 12px}
p{color:#8b96b0;font-size:.95rem;line-height:1.6;margin:0 0 24px}
button{background:#2055d4;border:none;border-radius:10px;color:#fafbff;cursor:pointer;font-size:1rem;font-weight:600;padding:14px 24px;width:100%}
button:hover{background:#3a6ef0}
button:focus-visible{outline:2px solid #3a6ef0;outline-offset:3px}
.note{font-size:.8rem;margin:16px 0 0}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(page.heading)}</h1>
<p>${escapeHtml(page.body)}</p>
<form method="POST" action="/api/confirm">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<button type="submit">${escapeHtml(page.submit)}</button>
</form>
<p class="note">${escapeHtml(page.expiry_note)}</p>
</main>
</body>
</html>
`
  // 🔐R2-N3: `_headers` never covers Worker responses — the full baseline
  // (incl. `Cache-Control: no-store`: a cacheable interstitial carrying the
  // single-use token would be a poison) is set in-route.
  return workerResponse(html, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}

/** 302 to a static result page, carrying the same in-route baseline. */
function redirectTo(location: string): Response {
  // Empty-string body (BodyInit): the runtime drops bodies on 3xx anyway.
  return workerResponse('', { status: 302, headers: { location } })
}

/**
 * Read at most 8 KiB of the urlencoded form body (mirrors PR-5's capped
 * reader). Returns null when the body is oversized or not decodable — the
 * caller treats that as a generic invalid link, like any other garbage.
 */
async function readConfirmForm(
  request: Request,
): Promise<URLSearchParams | null> {
  if (Number(request.headers.get('content-length')) > MAX_FORM_BYTES)
    return null
  if (!request.body) return new URLSearchParams()
  const reader = request.body.getReader()
  const bytes = new Uint8Array(MAX_FORM_BYTES)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.byteLength > MAX_FORM_BYTES) {
        void reader.cancel().catch(() => {})
        return null
      }
      bytes.set(value, length)
      length += value.byteLength
    }
    try {
      return new URLSearchParams(
        new TextDecoder('utf-8', { fatal: true }).decode(
          bytes.subarray(0, length),
        ),
      )
    } catch {
      return null
    }
  } finally {
    reader.releaseLock()
  }
}

export const ALL: APIRoute = async ({ request, url }) => {
  // Bindings are read inside the handler (request-scoped, never at module
  // scope); the flow has no post-response work, so `locals.cfContext` is
  // not needed here.
  const bindings = env
  try {
    if (READ_METHODS.has(request.method))
      return interstitial(url.searchParams.get('token'))
    if (request.method !== 'POST')
      return workerJson({ ok: false, error: 'method' }, 405, {
        Allow: 'GET, POST',
      })

    // The token comes from the form BODY, never the URL — the mutating
    // request keeps the secret out of platform logs (🔐R2). Every POST
    // follows the same hash → UPDATE path regardless of token shape, so
    // the outcome (and its timing) never reveals WHY a link is invalid.
    const form = await readConfirmForm(request)
    if (form === null) return redirectTo('/enlace-no-valido')
    if (!bindings.NEON_DATABASE_URL_RW)
      return workerJson({ ok: false, error: 'server' }, 500)
    const rows = await connectPreRegistrationDb(bindings.NEON_DATABASE_URL_RW)(
      CONFIRM,
      [await sha256Buffer(form.get('token') ?? '')],
    )
    // Unknown / expired / used / already-confirmed / garbage all land on
    // the same generic page — no state echo (enumeration-safe).
    return rows.length > 0
      ? redirectTo('/confirmado')
      : redirectTo('/enlace-no-valido')
  } catch {
    // T-ERRLEAK: no stack trace, the same generic shape as PR-5.
    return workerJson({ ok: false, error: 'server' }, 500)
  }
}
