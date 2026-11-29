/**
 * Full in-route security baseline for Worker-generated responses (plan
 * PR-5/PR-6, R2-N3): the static `_headers` policy never applies to them,
 * so every route sets these itself. The baseline always wins over
 * caller-supplied headers with the same name.
 */
export function withBaselineHeaders(init?: HeadersInit): Headers {
  const headers = new Headers(init)
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Content-Security-Policy', "frame-ancestors 'none'")
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('Cache-Control', 'no-store')
  return headers
}

/**
 * HTML/text Worker response carrying the baseline — the shape PR-6's GET
 * interstitial needs (`_headers` cannot cover a Worker-rendered page).
 */
export function workerResponse(
  body: BodyInit,
  init: ResponseInit = {},
): Response {
  return new Response(body, {
    ...init,
    headers: withBaselineHeaders(init.headers),
  })
}

/** Worker-generated responses do not receive the static `_headers` policy. */
export function workerJson(
  body: object,
  status = 200,
  extra?: HeadersInit,
): Response {
  return Response.json(body, { status, headers: withBaselineHeaders(extra) })
}
