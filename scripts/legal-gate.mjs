import { readFileSync } from 'node:fs'

const notice = 'aviso-de-privacidad'
const terms = 'terminos'
const docs = new Map()
const problems = []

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

function validVersion(version) {
  return (
    version &&
    /[0-9]/.test(version) &&
    !/^v?0(?:[._-]0)*$/i.test(version) &&
    !/(?:^|[._-])(?:draft|placeholder|tbd|todo|pending|changeme|xxx)(?:$|[._-])/i.test(
      version,
    )
  )
}

for (const slug of [notice, terms]) {
  try {
    const doc = legalDoc(slug)
    docs.set(slug, doc)
    if (doc.status !== 'approved')
      problems.push(
        `${slug}: status is ${doc.status ?? 'invalid'}; expected approved`,
      )
    if (!validVersion(doc.version))
      problems.push(`${slug}: missing or placeholder version`)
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
    console.log(`legal-gate: consent_aviso_version matches aviso (${version})`)
} catch (error) {
  problems.push(`consent_aviso_version: ${error.message}`)
}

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
