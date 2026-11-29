import { expect } from '@playwright/test'
import { issue, leadRow, test } from '../support/worker'

test('confirm.get_does_not_mutate', async ({ request, db, ip, email }) => {
  const link = await issue(request, ip, email)
  const before = await leadRow(db, email)
  expect(before).toMatchObject({
    status: 'pending',
    confirmation_token_hash: expect.any(Buffer),
  })
  expect((await request.get(link.href)).status()).toBe(200)
  expect(await leadRow(db, email)).toEqual(before)
})

test('confirm.scanner_prefetch_safe', async ({ request, db, ip, email }) => {
  const link = await issue(request, ip, email)
  const before = await leadRow(db, email)
  const head = await request.head(link.href)
  expect(head.status()).toBe(200)
  expect(await head.text()).toBe('')
  expect((await request.get(link.href)).status()).toBe(200)
  expect(await leadRow(db, email)).toEqual(before)
})

test('headers.referrer_policy_no_referrer_on_confirm_pages', async ({
  request,
}) => {
  for (const path of [
    '/api/confirm',
    '/confirmado',
    '/confirmado/',
    '/enlace-no-valido',
    '/enlace-no-valido/',
  ]) {
    const response = await request.get(path)
    expect(response.status(), path).toBe(200)
    // The last recognized policy wins when both wildcard and specific rules apply.
    expect(
      response.headers()['referrer-policy']?.split(',').at(-1)?.trim(),
      path,
    ).toBe('no-referrer')
  }
})

test('headers.interstitial_sets_frame_ancestors_and_no_store', async ({
  request,
}) => {
  const response = await request.get('/api/confirm')
  expect(response.status()).toBe(200)
  expect(response.headers()['content-security-policy']).toContain(
    "frame-ancestors 'none'",
  )
  expect(response.headers()['cache-control']).toContain('no-store')
})
