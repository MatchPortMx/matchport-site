import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Vitest owns *.test.ts (the `ci / unit` job); Playwright owns *.spec.ts
    // (the `ci / a11y` job — see playwright.config.ts). Without this include
    // vitest would also try to run the Playwright specs.
    include: ['tests/**/*.test.ts'],
  },
})
