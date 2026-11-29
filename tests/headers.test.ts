import { expect, it } from 'vitest'
import {
  withBaselineHeaders,
  workerJson,
  workerResponse,
} from '../src/lib/headers'

// F-L2: the baseline must land on ANY Worker response, not just JSON.
it('headers.worker_response_sets_baseline_on_html', () => {
  const response = workerResponse(
    '<!doctype html><html lang="es-MX"><body><form method="POST"></form></body></html>',
    {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'public, max-age=60',
      },
    },
  )
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(response.headers.get('content-security-policy')).toBe(
    "frame-ancestors 'none'",
  )
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  // The baseline overrides caller-supplied conflicting headers.
  expect(response.headers.get('cache-control')).toBe('no-store')
})

it('headers.with_baseline_headers_merges_any_headersinit', () => {
  const headers = withBaselineHeaders({ allow: 'POST' })
  expect(headers).toBeInstanceOf(Headers)
  expect(headers.get('allow')).toBe('POST')
  expect(headers.get('x-frame-options')).toBe('DENY')
  expect(headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
  expect(headers.get('x-content-type-options')).toBe('nosniff')
  expect(headers.get('referrer-policy')).toBe('no-referrer')
  expect(headers.get('cache-control')).toBe('no-store')
  expect(withBaselineHeaders().get('x-frame-options')).toBe('DENY')
})

// The JSON wrapper keeps the same contract (regression guard for the
// refactor; the route-level assertions live in prereg tests).
it('headers.worker_json_keeps_baseline', () => {
  const response = workerJson({ ok: false, error: 'server' }, 500, {
    allow: 'POST',
  })
  expect(response.status).toBe(500)
  expect(response.headers.get('allow')).toBe('POST')
  expect(response.headers.get('x-frame-options')).toBe('DENY')
  expect(response.headers.get('cache-control')).toBe('no-store')
})
