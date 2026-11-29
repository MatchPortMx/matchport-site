// Extract the Preview URL from `wrangler preview --json` stdout (SFN-13).
//
// The PINNED wrangler (4.168.0, package.json) prints exactly ONE JSON object
// on stdout for `preview --json` — verified against its bundled source:
//   { "preview": { ..., "urls": [...] }, "deployment": { ..., "urls": [...] } }
// Warnings go to stderr and the banner is suppressed, but stay tolerant of
// stray stdout log lines: brace-scan for the first complete top-level object
// instead of JSON.parse-ing the whole stream. The branch-stable Preview URL
// (preview.urls) wins over the per-deployment URL (deployment.urls) — same
// order wrangler prints them in human mode.
//
// Usage: node scripts/preview-url.mjs <wrangler-preview-stdout.json>
//   exit 0 + URL on stdout when found; exit 1 with a reason on stderr
//   (the caller should print the wrangler logs it kept).
import { readFileSync } from 'node:fs'

const file = process.argv[2]
if (!file) {
  console.error(
    'preview-url: usage: node scripts/preview-url.mjs <wrangler-preview-json-file>',
  )
  process.exit(2)
}

// First complete top-level {...} in the stream, string/escape aware.
function firstJsonObject(text) {
  const start = text.indexOf('{')
  if (start === -1) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}' && --depth === 0) return text.slice(start, i + 1)
  }
  return null
}

const raw = readFileSync(file, 'utf8')
let parsed
try {
  parsed = JSON.parse(firstJsonObject(raw) ?? raw)
} catch (err) {
  console.error(
    `preview-url: no parseable JSON object in ${file}: ${err.message}`,
  )
  process.exit(1)
}

const urls = [
  ...(parsed?.preview?.urls ?? []),
  ...(parsed?.deployment?.urls ?? []),
]
const url = urls.find((u) => typeof u === 'string' && u.startsWith('https://'))
if (!url) {
  console.error(
    'preview-url: no https:// URL in preview.urls or deployment.urls',
  )
  process.exit(1)
}
console.log(url)
