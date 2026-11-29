/** Worker-generated responses do not receive the static `_headers` policy. */
export function workerJson(
  body: object,
  status = 200,
  extra?: HeadersInit,
): Response {
  const headers = new Headers(extra)
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Content-Security-Policy', "frame-ancestors 'none'")
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('Cache-Control', 'no-store')
  return Response.json(body, { status, headers })
}
