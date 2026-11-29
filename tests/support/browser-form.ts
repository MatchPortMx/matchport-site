import { expect, type Page } from '@playwright/test'
import landing from '../../src/content/copy/landing.es.json' with {
  type: 'json',
}
import { fixtureCompany, fixtureName, fixturePhone } from './worker'

export const formCopy = landing['landing.es'].form

export async function openForm(page: Page) {
  const response = await page.goto('/')
  expect(response?.status()).toBe(200)
  await expect(
    page
      .locator('astro-island')
      .filter({ has: page.locator('form.form-island') }),
  ).not.toHaveAttribute('ssr', '')
}

export async function waitForWidget(page: Page) {
  // Turnstile keeps its iframe in a closed shadow root; check the actual
  // attached frame rather than attempting to select through that root.
  await expect
    .poll(
      () =>
        page
          .frames()
          .some((frame) =>
            frame.url().startsWith('https://challenges.cloudflare.com/'),
          ),
      { timeout: 15_000 },
    )
    .toBe(true)
  await expect(
    page.locator('input[name="cf-turnstile-response"]'),
  ).not.toHaveValue('', { timeout: 15_000 })
  // The real route drops submissions under two seconds, silently. Age the
  // actual rendered form, not a patched timestamp in the browser payload.
  await expect
    .poll(
      async () =>
        Date.now() -
        Number(await page.locator('[name="form_rendered_at"]').inputValue()),
    )
    .toBeGreaterThan(2100)
}

export async function fillForm(page: Page, email: string) {
  await page.locator('label[for$="-role-forwarder"]').click()
  await page.locator('[autocomplete="organization"]').fill(fixtureCompany)
  await page.locator('[autocomplete="name"]').fill(fixtureName)
  await page.locator('[autocomplete="email"]').fill(email)
  await page.locator('[autocomplete="tel-national"]').fill(fixturePhone)
  await page.locator('[id$="-consent-aviso"]').check()
  await page.locator('[id$="-consent-terms"]').check()
  await waitForWidget(page)
}

export async function expectFormSuccess(page: Page) {
  const status = page
    .getByRole('status')
    .filter({ hasText: formCopy.success.title })
  await expect(status).toContainText(formCopy.success.body)
  await expect(status).toBeFocused()
}
