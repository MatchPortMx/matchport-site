import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'

const fixture = parseEnv(readFileSync('.dev.vars', 'utf8'))
const port = process.env.CAPTURE_SINK_PORT ?? '8789'
const db = new URL(fixture.NEON_DATABASE_URL_RW ?? 'invalid:')
const dbHost = new URL(process.env.DATABASE_URL ?? 'invalid:')
if (
  fixture.ENVIRONMENT !== 'development' ||
  fixture.RESEND_MODE !== 'capture' ||
  fixture.PUBLIC_SITE_URL !== 'http://localhost:8787' ||
  fixture.PUBLIC_TURNSTILE_SITE_KEY !== '1x00000000000000000000AA' ||
  fixture.TURNSTILE_SECRET_KEY !== '1x0000000000000000000000000000000AA' ||
  fixture.CAPTURE_SINK_BRIDGE_URL !== `http://127.0.0.1:${port}/` ||
  !['localhost', '127.0.0.1'].includes(db.hostname) ||
  !['localhost', '127.0.0.1'].includes(dbHost.hostname) ||
  db.port !== dbHost.port ||
  db.pathname !== dbHost.pathname ||
  db.username !== 'landing_rw'
) {
  throw new Error(
    'The Playwright Worker requires CI-shaped .dev.vars and ephemeral loopback Postgres',
  )
}

// Local binding state must not survive successive suites. Keep production
// compatibility flags unchanged; the loopback bridge works under pinned dev.
const state = mkdtempSync('.wrangler/e2e-state-')
const worker = spawn(
  process.execPath,
  [
    resolve('node_modules/wrangler/bin/wrangler.js'),
    'dev',
    '--local',
    '--ip',
    '127.0.0.1',
    '--port',
    '8787',
    '--persist-to',
    state,
    '--show-interactive-dev-session=false',
    '--log-level',
    'error',
  ],
  { stdio: 'inherit' },
)
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, () => worker.kill(signal))
worker.once('exit', (code, signal) => {
  rmSync(state, { recursive: true, force: true })
  process.exitCode = code ?? (signal ? 1 : 0)
})
