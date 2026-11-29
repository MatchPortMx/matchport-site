import { createHmac, randomUUID } from 'node:crypto'
import { type APIRequestContext, test as base, expect } from '@playwright/test'
import type { Client } from 'pg'
import copy from '../../src/content/copy/pre-register-response.es.json' with {
  type: 'json',
}
import { roleClient, superClient } from '../db/fixtures'
import { confirmLink, waitForEmailMatching } from './mailsink'

export const test = base.extend<{ db: Client; email: string; ip: string }>({
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixture dependencies.
  db: async ({}, use) => {
    const dsn = new URL(process.env.DATABASE_URL ?? 'invalid:')
    if (!['localhost', '127.0.0.1'].includes(dsn.hostname))
      throw new Error('DATABASE_URL must point to ephemeral loopback Postgres')
    const db = superClient()
    await db.connect()
    try {
      await use(db)
    } finally {
      await db.end()
    }
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixture dependencies.
  email: async ({}, use) => {
    await use(`pr8-${randomUUID()}@example.test`)
  },
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires destructured fixture dependencies.
  ip: async ({}, use) => {
    const suffix = randomUUID()
      .replaceAll('-', '')
      .match(/.{4}/g)
      ?.slice(0, 6)
      .join(':')
    await use(`2001:db8:${suffix}`)
  },
})

export const genericSuccess = JSON.stringify({
  ok: true,
  message: copy.success,
})
export const fixtureUserAgent = 'Matchport-Playwright-fixture'
export const fixtureSalt = 'fixture-only-consent-salt'
export const fixtureName = 'Fixture Lead'
export const fixtureCompany = 'Fixture Company'
export const fixturePhone = '0000000000'

export function emailHash(email: string) {
  return createHmac('sha256', fixtureSalt).update(email).digest()
}

export async function leadRow(db: Client, email: string) {
  return (
    await db.query('SELECT * FROM pre_registrations WHERE email = $1', [email])
  ).rows[0]
}

export async function evidenceRows(db: Client, email: string) {
  return (
    await db.query('SELECT * FROM consent_evidence WHERE email_sha256 = $1', [
      emailHash(email),
    ])
  ).rows
}

export function leadPayload(email: string) {
  return {
    email,
    role_hint: 'forwarder',
    full_name: fixtureName,
    company_name: fixtureCompany,
    phone: `+52${fixturePhone}`,
    consent_aviso: true,
    consent_terms: true,
    consent_marketing: false,
    form_rendered_at: Date.now() - 3000,
    turnstileToken: 'fixture-token',
  }
}

export function submit(request: APIRequestContext, ip: string, data: unknown) {
  return request.post('/api/pre-register', {
    headers: {
      'cf-connecting-ip': ip,
      'user-agent': fixtureUserAgent,
      'content-type': 'application/json',
    },
    data,
  })
}

export async function issue(
  request: APIRequestContext,
  ip: string,
  email: string,
) {
  const response = await submit(request, ip, leadPayload(email))
  expect(response.status()).toBe(200)
  expect(await response.text()).toBe(genericSuccess)
  return confirmLink(await waitForEmailMatching((mail) => mail.to === email))
}

export function confirm(request: APIRequestContext, link: URL) {
  return request.post('/api/confirm', {
    maxRedirects: 0,
    form: { token: link.searchParams.get('token') ?? '' },
  })
}

export { roleClient }
