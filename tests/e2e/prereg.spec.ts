import { readFileSync } from 'node:fs'
import { expect } from '@playwright/test'
import landing from '../../src/content/copy/landing.es.json' with {
  type: 'json',
}
import { expectFormSuccess, fillForm, openForm } from '../support/browser-form'
import {
  confirmLink,
  resetMailsink,
  waitForEmailMatching,
} from '../support/mailsink'
import {
  confirm,
  evidenceRows,
  fixtureUserAgent,
  issue,
  leadRow,
  test,
} from '../support/worker'

test.beforeAll(resetMailsink)

test('e2e.submit_shows_generic_success', async ({ page, email, db }) => {
  await openForm(page)
  await fillForm(page, email)
  await page.locator('form button[type="submit"]').click()
  await expectFormSuccess(page)
  expect(await leadRow(db, email)).toMatchObject({ status: 'pending' })
})

test('e2e.confirmation_email_captured', async ({ request, ip, email }) => {
  await issue(request, ip, email)
  const mail = await waitForEmailMatching((capture) => capture.to === email)
  expect(mail.subject).not.toBe('')
  expect(mail.html).toContain(confirmLink(mail).href)
})

test('e2e.confirm_interstitial_renders_without_mutating', async ({
  page,
  request,
  db,
  ip,
  email,
}) => {
  const link = await issue(request, ip, email)
  const before = await leadRow(db, email)
  expect((await page.goto(link.href))?.status()).toBe(200)
  const copy = landing['landing.es'].confirm.interstitial
  await expect(page.getByRole('heading', { name: copy.heading })).toBeVisible()
  await expect(page.getByRole('button', { name: copy.submit })).toBeVisible()
  expect(await leadRow(db, email)).toEqual(before)
})

test('e2e.confirm_post_marks_confirmed', async ({ request, db, ip, email }) => {
  const link = await issue(request, ip, email)
  const response = await confirm(request, link)
  expect(response.status()).toBe(302)
  expect(response.headers().location).toBe('/confirmado')
  expect(await leadRow(db, email)).toMatchObject({
    status: 'confirmed',
    confirmed_at: expect.any(Date),
    confirmation_token_hash: null,
  })
})

test('e2e.row_has_consent_version_ip_ua', async ({
  request,
  db,
  ip,
  email,
}) => {
  const version = (slug: string) => {
    const document = readFileSync(
      new URL(`../../src/content/legal/${slug}.md`, import.meta.url),
      'utf8',
    )
    const stamp = /^version:\s*["']?([^\r\n"']+)/m
      .exec(document.split('---')[1] ?? '')?.[1]
      .trim()
    if (!stamp) throw new Error(`Missing legal version for ${slug}`)
    return stamp
  }
  await issue(request, ip, email)
  const consent = {
    consent_aviso_version: version('aviso-de-privacidad'),
    consent_terms_version: version('terminos'),
    consent_user_agent: fixtureUserAgent,
    consent_at: expect.any(Date),
  }
  const lead = await leadRow(db, email)
  const evidence = await evidenceRows(db, email)
  expect(lead).toMatchObject(consent)
  expect(evidence).toMatchObject([consent])
  // Postgres inet can compress IPv6 and omit leading zeroes.
  const normalized = (address: string) =>
    new URL(`http://[${address}]/`).hostname
  expect(normalized(lead.consent_ip)).toBe(normalized(ip))
  expect(normalized(evidence[0].consent_ip)).toBe(normalized(ip))
})

test('csp.island_hydrates_under_enforced_csp', async ({ page, db, email }) => {
  const violations: string[] = []
  page.on('console', (message) => {
    if (/content.security.policy|\bCSP violation\b/i.test(message.text()))
      violations.push(message.text())
  })
  await page.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (event) => {
      const source = event.sourceFile
        ? new URL(event.sourceFile, location.href).pathname
        : '(none)'
      console.error(
        `CSP violation: ${location.origin} ${event.disposition} ${event.violatedDirective} ${event.blockedURI === 'inline' || event.blockedURI === 'eval' ? event.blockedURI : 'external'} ${source}:${event.lineNumber}:${event.columnNumber}`,
      )
    }),
  )
  await openForm(page)
  const csp = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content')
  const script = csp
    ?.split(';')
    .find((value) => value.trim().startsWith('script-src '))
  expect(script).toContain("'sha256-")
  expect(script).not.toMatch(/unsafe-inline|unsafe-eval/)
  await fillForm(page, email)
  await page.locator('form button[type="submit"]').click()
  await expectFormSuccess(page)
  expect(await leadRow(db, email)).toMatchObject({ status: 'pending' })
  expect(violations).toEqual([])
})
