import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { landingCopySchema } from '../src/lib/copy-schema'

/**
 * Unit smoke test for the content system (the `ci / unit` job).
 *
 * PR-2 validated the landing copy + legal frontmatter only at build time
 * (Astro content collections). This test keeps validating them on every PR
 * even when a change does not rebuild the site — content drift fails fast
 * with a readable diff instead of a broken page.
 */

const LEGAL_FILES = ['aviso-de-privacidad.md', 'terminos.md'] as const

function readRepoFile(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')
}

/** Minimal frontmatter reader (the only shape the legal collection uses). */
function readLegalFrontmatter(file: string): Record<string, string> {
  const text = readRepoFile(`src/content/legal/${file}`)
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!block) throw new Error(`${file}: missing frontmatter block`)

  const frontmatter: Record<string, string> = {}
  for (const line of block[1].split(/\r?\n/)) {
    const entry = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(line)
    if (entry) frontmatter[entry[1]] = entry[2].trim()
  }
  return frontmatter
}

describe('src/content/copy/landing.es.json', () => {
  it('parses against the landing copy zod schema', () => {
    // The Astro `file()` loader keys entries by filename: the copy payload is
    // the value under "landing.es" (mirrors getEntry('copy', 'landing.es')).
    const raw = JSON.parse(readRepoFile('src/content/copy/landing.es.json'))
    const copy = landingCopySchema.parse(raw['landing.es'])
    // A couple of spot checks so the parsed object is actually used.
    expect(copy.meta.title.length).toBeGreaterThan(0)
    expect(copy.form.roles.options.length).toBeGreaterThan(0)
  })
})

describe('src/content/legal (frontmatter)', () => {
  it.each(LEGAL_FILES)(
    '%s carries status "draft" and a non-empty version',
    (file) => {
      const frontmatter = readLegalFrontmatter(file)
      // Legal pages ship as draft until counsel approves (AGENTS.md); the
      // legal-gate CI job (PR-8) is what later enforces "approved" on main.
      expect(frontmatter.status).toBe('draft')
      expect(frontmatter.version ?? '').not.toBe('')
    },
  )
})
