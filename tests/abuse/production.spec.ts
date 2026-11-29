import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

const health = 'http://127.0.0.1:8788/api/health'
const safeBindings: Record<string, string> = {
  ENVIRONMENT: 'production',
  RESEND_MODE: 'live',
  PUBLIC_TURNSTILE_SITE_KEY: '0x-browser-sitekey-fixture',
  TURNSTILE_SECRET_KEY: '0x-siteverify-key-fixture',
  TURNSTILE_EXPECTED_HOSTNAMES: 'www.example.test',
  TURNSTILE_EXPECTED_ACTION: 'pre-register',
  PUBLIC_SITE_URL: 'https://www.example.test',
  RESEND_API_KEY: 'inactive-fixture',
  RESEND_FROM: 'sender@example.test',
  RESEND_REPLY_TO: 'reply@example.test',
}

async function healthWith(overrides: Record<string, string>, status: number) {
  const state = await mkdtemp('.wrangler/prod-guard-')
  // The explicit env file disables Wrangler's default .dev.vars lookup,
  // which would otherwise override these vars with Astro's copied dev values.
  const envFile = resolve(state, 'empty.env')
  await writeFile(envFile, '')
  const config = 'dist/server/wrangler.pr8-guard.json'
  await writeFile(
    config,
    JSON.stringify({
      name: 'matchport-site-prod-guard-test',
      main: 'entry.mjs',
      compatibility_date: '2026-11-01',
      compatibility_flags: ['nodejs_compat', 'global_fetch_strictly_public'],
      vars: { ...safeBindings, ...overrides },
    }),
  )
  const child = spawn(
    process.execPath,
    [
      resolve('node_modules/wrangler/bin/wrangler.js'),
      'dev',
      '--local',
      '--config',
      config,
      '--ip',
      '127.0.0.1',
      '--port',
      '8788',
      '--persist-to',
      state,
      '--show-interactive-dev-session=false',
      '--env-file',
      envFile,
    ],
    {
      env: { ...process.env, CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  )
  const closed = once(child, 'close')
  try {
    let response: Response | undefined
    await expect
      .poll(
        async () => {
          try {
            response = await fetch(health, { signal: AbortSignal.timeout(500) })
          } catch {
            return false
          }
          return response !== undefined
        },
        { timeout: 8000 },
      )
      .toBe(true)
    expect(response?.status).toBe(status)
    expect(await response?.json()).toEqual(
      status === 200 ? { ok: true } : { ok: false, error: 'server' },
    )
  } finally {
    child.kill('SIGTERM')
    await closed
    await Promise.all([
      rm(state, { recursive: true, force: true }),
      rm(config, { force: true }),
    ])
  }
}

test('prod.rejects_turnstile_test_keys_and_capture_mode', async () => {
  await healthWith({}, 200)
  await healthWith(
    { PUBLIC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA' },
    500,
  )
  await healthWith(
    { TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' },
    500,
  )
  await healthWith({ RESEND_MODE: 'capture' }, 500)
})

test('prod.rejects_capture_sink_bridge', async () => {
  await healthWith({}, 200)
  await healthWith({ CAPTURE_SINK_BRIDGE_URL: 'http://127.0.0.1:8789/' }, 500)
})
