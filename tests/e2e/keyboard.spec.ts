import { expect } from '@playwright/test'
import {
  expectFormSuccess,
  openForm,
  waitForWidget,
} from '../support/browser-form'
import {
  fixtureCompany,
  fixtureName,
  fixturePhone,
  leadRow,
  test,
} from '../support/worker'

test('a11y.form_keyboard_only_submit', async ({ page, db, email }) => {
  await openForm(page)
  async function tabTo(selector: string) {
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab')
      if (await page.locator(`${selector}:focus`).count()) return
    }
    await expect(page.locator(selector)).toBeFocused()
  }

  await tabTo('[name="role_hint"]')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(
    page.locator('[name="role_hint"][value="forwarder"]'),
  ).toBeChecked()
  for (const [field, value] of [
    ['organization', fixtureCompany],
    ['name', fixtureName],
    ['email', email],
    ['tel-national', fixturePhone],
  ]) {
    await tabTo(`[autocomplete="${field}"]`)
    await page.keyboard.type(value)
  }
  for (const field of ['aviso', 'terms']) {
    await tabTo(`[id$="-consent-${field}"]`)
    await page.keyboard.press('Space')
    await expect(page.locator(`[id$="-consent-${field}"]`)).toBeChecked()
  }
  await waitForWidget(page)
  // Review fold 🖥️M1 (round-1): the widget must PARTICIPATE in the tab
  // order — focus has to reach the Turnstile container (or its iframe
  // host) BEFORE the submit button. Turnstile keeps its iframe inside a
  // closed shadow root, so while focus is inside the widget the page's
  // document.activeElement retargets to the shadow host: membership is
  // assertable even though the internals are not. In-widget keyboard
  // OPERATION is delegated to Turnstile's own accessibility (it is
  // first-party Cloudflare UI, unreachable through the closed shadow root)
  // — noted for the manual LP-5 gate-ritual check.
  let widgetReached = false
  for (let i = 0; i < 25 && !widgetReached; i++) {
    await page.keyboard.press('Tab')
    const focus = await page.evaluate(() => {
      const active = document.activeElement
      return {
        inWidget:
          active instanceof Element &&
          active.closest('.turnstile-wrap') !== null,
        onSubmit:
          active === document.querySelector('form button[type="submit"]'),
      }
    })
    if (focus.inWidget) widgetReached = true
    else
      expect(
        focus.onSubmit,
        'Tab order reached Submit without passing through the Turnstile widget',
      ).toBe(false)
  }
  expect(
    widgetReached,
    'focus must reach the Turnstile widget container before Submit',
  ).toBe(true)
  await tabTo('form button[type="submit"]')
  await page.keyboard.press('Enter')
  await expectFormSuccess(page)
  expect(await leadRow(db, email)).toMatchObject({ status: 'pending' })
})
