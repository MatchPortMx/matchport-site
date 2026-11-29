import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, test } from '@playwright/test'

async function scan(page: Page, path: string, all = false) {
  expect((await page.goto(path))?.status()).toBe(200)
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(
    violations
      .filter(
        ({ impact }) => all || impact === 'serious' || impact === 'critical',
      )
      .map(({ id, impact }) => ({ id, impact })),
    path,
  ).toEqual([])
}

test('a11y.home_no_serious_violations', async ({ page }) => scan(page, '/'))

test('a11y.legal_pages_no_violations', async ({ page }) => {
  for (const path of ['/aviso-de-privacidad/', '/terminos/'])
    await test.step(path, () => scan(page, path, true))
})
