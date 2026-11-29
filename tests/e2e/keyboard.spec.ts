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
  await tabTo('form button[type="submit"]')
  await page.keyboard.press('Enter')
  await expectFormSuccess(page)
  expect(await leadRow(db, email)).toMatchObject({ status: 'pending' })
})
