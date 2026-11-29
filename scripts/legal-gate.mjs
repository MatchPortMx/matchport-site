import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const notice = 'aviso-de-privacidad'
const terms = 'terminos'

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
}

function legalDoc(slug) {
  const source = read(`src/content/legal/${slug}.md`)
  const frontmatter =
    /^\uFEFF?---[^\S\r\n]*\r?\n([\s\S]*?)^---[^\S\r\n]*(?:\r?\n|$)/m.exec(
      source,
    )
  if (frontmatter?.index !== 0) throw new Error('missing frontmatter')

  function field(key) {
    const fields = frontmatter[1]
      .split(/\r?\n/)
      .filter((line) => line.startsWith(`${key}:`))
    if (fields.length !== 1) throw new Error(`expected one ${key} field`)
    const value = /^(?:"([\w.-]+)"|'([\w.-]+)'|([\w.-]+))(?:\s+#.*)?$/.exec(
      fields[0].slice(key.length + 1).trim(),
    )
    return value?.[1] ?? value?.[2] ?? value?.[3]
  }

  return { status: field('status'), version: field('version') }
}

/**
 * The version clause, shared by both documents.
 *
 * The shape rules (a digit is present, no placeholder token, not a bare
 * zero) apply to every status. The release floor (round-1 fold 🏛️L1)
 * applies ONLY to `status: approved`: an approved legal version must look
 * like a real release (e.g. `AP-2026-12-v1.0`) — no internal `-INT-`
 * marker and no `v0.`/`0.` major. Drafts may keep internal/pre-release
 * labels; the status check blocks them on main either way.
 *
 * Returns null when the clause passes, else the problem message.
 */
export function versionProblem(status, version) {
  if (!version || !/[0-9]/.test(version))
    return 'missing or placeholder version'
  if (/^v?0(?:[._-]0)*$/i.test(version)) return 'missing or placeholder version'
  if (
    /(?:^|[._-])(?:draft|placeholder|tbd|todo|pending|changeme|xxx)(?:$|[._-])/i.test(
      version,
    )
  )
    return 'missing or placeholder version'
  if (
    status === 'approved' &&
    (/(?:^|[._-])int(?:$|[._-])/i.test(version) ||
      // Pre-release major: `v0.` anywhere (any delimiter style), or a bare
      // `0.` major at the string start / a dash-underscore segment start —
      // never the minor/patch 0 inside `v1.0` or `1.0.5`.
      /v0\.\d|(?:^|[-_])0\./i.test(version))
  )
    return 'approved version must look like a real release (internal or pre-release labels are draft-only)'
  return null
}

function gateProblems() {
  const docs = new Map()
  const problems = []

  for (const slug of [notice, terms]) {
    try {
      const doc = legalDoc(slug)
      docs.set(slug, doc)
      if (doc.status !== 'approved')
        problems.push(
          `${slug}: status is ${doc.status ?? 'invalid'}; expected approved`,
        )
      const problem = versionProblem(doc.status, doc.version)
      if (problem) problems.push(`${slug}: ${problem}`)
    } catch (error) {
      problems.push(`${slug}: ${error.message}`)
    }
  }

  try {
    // The endpoint stamps the Astro collection entry directly, not a duplicate
    // constant. Check both the lookup and the value handed to the DB write.
    const endpoint = read('src/pages/api/pre-register.ts')
    const lookup =
      /const\s+\[\s*aviso\s*,[^\]]+\]\s*=\s*await\s+Promise\.all\(\[\s*getEntry\(\s*['"]legal['"]\s*,\s*['"]([\w-]+)['"]\s*\)/.exec(
        endpoint,
      )
    const stamp = /\bavisoVersion\s*:\s*aviso\.data\.version\s*,/.test(endpoint)
    const version = docs.get(lookup?.[1])?.version
    if (
      lookup?.[1] !== notice ||
      !stamp ||
      !version ||
      version !== docs.get(notice)?.version
    )
      problems.push(
        'consent_aviso_version: endpoint source does not match aviso frontmatter',
      )
    else
      console.log(
        `legal-gate: consent_aviso_version matches aviso (${version})`,
      )
  } catch (error) {
    problems.push(`consent_aviso_version: ${error.message}`)
  }

  return problems
}

function main() {
  const problems = gateProblems()
  const args = process.argv.slice(2)
  const report = args.length === 1 && args[0] === '--report'
  if (args.length && !report) {
    console.error('Usage: node scripts/legal-gate.mjs [--report]')
    process.exitCode = 2
  } else if (problems.length) {
    for (const problem of problems) console.error(`legal-gate: ${problem}`)
    console.log(
      report
        ? 'legal-gate: REPORT ONLY — enforced on main and tags'
        : 'legal-gate: BLOCKED',
    )
    if (!report) process.exitCode = 1
  } else
    console.log(
      'legal-gate: approved legal documents and matching consent version',
    )
}

// CLI entry point (`node scripts/legal-gate.mjs [--report]`); importing the
// module (scripts/legal-gate.test.mjs) must NOT execute the gate.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main()
