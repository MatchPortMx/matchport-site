import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

/**
 * a11y smoke gate (the `ci / a11y` job) — plan §6.1: WCAG 2.1 AA, zero
 * serious/critical axe violations on every public page. Runs against the
 * locally served build (dist/client) via playwright.config.ts webServer.
 */
const PAGES = [
  { name: 'landing', path: '/' },
  { name: 'aviso-de-privacidad', path: '/aviso-de-privacidad/' },
  { name: 'terminos', path: '/terminos/' },
] as const

for (const page of PAGES) {
  test.describe(`a11y — ${page.name} (${page.path})`, () => {
    test('has zero serious/critical axe violations', async ({
      page: browserPage,
    }) => {
      const response = await browserPage.goto(page.path)
      expect(response?.status(), `${page.path} must respond 200`).toBe(200)

      const results = await new AxeBuilder({ page: browserPage }).analyze()
      const violations = results.violations.filter(
        (violation) =>
          violation.impact === 'serious' || violation.impact === 'critical',
      )
      // Count assertion + rule ids in the message so a failure is readable.
      expect(
        violations.length,
        `serious/critical violations: ${violations.map((violation) => violation.id).join(', ')}`,
      ).toBe(0)
    })
  })
}
