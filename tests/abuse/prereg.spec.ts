import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { expect } from '@playwright/test'
import { seedLead } from '../db/fixtures'
import { readMailsink, waitForEmailMatching } from '../support/mailsink'
import {
  evidenceRows,
  genericSuccess,
  issue,
  leadPayload,
  leadRow,
  submit,
  test,
} from '../support/worker'

async function capturedCount(email: string) {
  return (await readMailsink()).filter((mail) => mail.to === email).length
}

test('abuse.rate_limit_ip_burst_429', async ({ request, ip }) => {
  // Review fold ⚙️L2 = 🔐LOW-1 = 🏛️L2 (round-1): the pinned toolchain
  // (wrangler 4.168.0 dev / workerd) enforces the local IP binding —
  // proven live. If that ever stops holding, this test goes RED here
  // instead of self-skipping green; the deployed-preview companion below
  // keeps its designed LP-0 skip.
  const statuses = []
  for (let i = 0; i < 9; i++) {
    statuses.push((await submit(request, ip, { honeypot: 'fixture' })).status())
  }
  expect(statuses).toEqual([...Array(8).fill(200), 429])
})

test('abuse.rate_limit_ip_burst_429_on_preview', () => {
  test.skip(
    true,
    'Real Workers preview requires LP-0 Cloudflare and preview Neon; covered locally by abuse.rate_limit_ip_burst_429 when supported.',
  )
})

test('abuse.rate_limit_email_resend_throttled_generic200', async ({
  request,
  db,
  ip,
  email,
}) => {
  await issue(request, ip, email)
  const before = await leadRow(db, email)
  const response = await submit(request, ip, {
    ...leadPayload(email),
    full_name: 'Changed Fixture',
  })
  expect(response.status()).toBe(200)
  expect(await response.text()).toBe(genericSuccess)
  expect(await leadRow(db, email)).toEqual(before)
  expect(await evidenceRows(db, email)).toHaveLength(1)
  // The capture is asynchronous: allow a mistakenly issued second mail to arrive.
  await setTimeout(300)
  expect(await capturedCount(email)).toBe(1)
})

for (const [name, overrides, status] of [
  ['honeypot_filled_silently_dropped', { honeypot: 'fixture' }, 200],
  // Review fold 🔐INFO-1: no static form_rendered_at here — the per-run
  // Date.now() stamp below is the real fixture; a table constant was dead.
  ['time_trap_fast_submit_dropped', {}, 200],
  ['oversized_body_rejected', { full_name: 'x'.repeat(8 * 1024) }, 400],
  ['unknown_field_rejected', { unknown_field: true }, 400],
  ['attempt_set_status_rejected', { status: 'confirmed' }, 400],
  ['turnstile_missing_rejected', { turnstileToken: undefined }, 400],
  ['missing_consent_rejected', { consent_aviso: undefined }, 400],
] as const) {
  test(`abuse.${name}`, async ({ request, db, ip, email }) => {
    const response = await submit(request, ip, {
      ...leadPayload(email),
      ...overrides,
      ...(name === 'time_trap_fast_submit_dropped'
        ? { form_rendered_at: Date.now() }
        : {}),
    })
    expect(response.status()).toBe(status)
    expect(await response.text()).toBe(
      status === 200 ? genericSuccess : '{"ok":false,"error":"validation"}',
    )
    expect(await leadRow(db, email)).toBeUndefined()
    expect(await evidenceRows(db, email)).toEqual([])
    expect(await capturedCount(email)).toBe(0)
  })
}

test('abuse.sql_injection_strings_safe', async ({ request, db, ip, email }) => {
  const fullName = "Fixture '; SELECT 1; --"
  const response = await submit(request, ip, {
    ...leadPayload(email),
    full_name: fullName,
  })
  expect(response.status()).toBe(200)
  expect(await leadRow(db, email)).toMatchObject({
    full_name: fullName,
    status: 'pending',
  })
  expect(await evidenceRows(db, email)).toHaveLength(1)
})

const markupFixture = '<b>Fixture & "text"</b>'

test('abuse.html_xss_in_name_not_reflected', async ({ request, ip, email }) => {
  const response = await submit(request, ip, {
    ...leadPayload(email),
    full_name: markupFixture,
  })
  expect(response.status()).toBe(200)
  expect(await response.text()).toBe(genericSuccess)
})

test('email.html_escapes_user_supplied_name', async ({
  request,
  ip,
  email,
}) => {
  expect(
    (
      await submit(request, ip, {
        ...leadPayload(email),
        full_name: markupFixture,
      })
    ).status(),
  ).toBe(200)
  const mail = await waitForEmailMatching((capture) => capture.to === email)
  expect(mail.text).toContain(markupFixture)
  expect(mail.html).toContain(
    '&lt;b&gt;Fixture &amp; &quot;text&quot;&lt;/b&gt;',
  )
  expect(mail.html).not.toContain(markupFixture)
})

test('abuse.email_enumeration_identical_responses', async ({
  request,
  ip,
  email,
  db,
}) => {
  const data = leadPayload(email)
  const fresh = await submit(request, ip, data)
  const pending = await submit(request, ip, data)
  expect(await leadRow(db, email)).toMatchObject({ status: 'pending' })
  await db.query(
    "UPDATE pre_registrations SET status = 'confirmed', confirmed_at = now() WHERE email = $1",
    [email],
  )
  const confirmed = await submit(request, ip, data)
  const expected = Buffer.from(genericSuccess)
  for (const response of [fresh, pending, confirmed]) {
    expect(response.status()).toBe(200)
    expect(await response.body()).toEqual(expected)
  }
})

test('prereg.response_timing_uniform_across_branches', async ({
  request,
  db,
  ip,
}) => {
  const groups = {
    fresh: [] as number[],
    pending: [] as number[],
    confirmed: [] as number[],
  }
  for (let i = 0; i < 5; i++) {
    // Each round uses the same IP for all three branches but an independent
    // bucket per round; limiter windows cannot distort the timing comparison.
    const roundIp = `${ip.slice(0, ip.lastIndexOf(':'))}:${i + 1}`
    const candidates = Object.keys(groups) as (keyof typeof groups)[]
    const emails = candidates.map(() => `timing-${randomUUID()}@example.test`)
    await seedLead(db, { email: emails[1] })
    await seedLead(db, { email: emails[2], status: 'confirmed' })
    for (let offset = 0; offset < candidates.length; offset++) {
      const index = (i + offset) % candidates.length
      const start = performance.now()
      const response = await submit(
        request,
        roundIp,
        leadPayload(emails[index]),
      )
      expect(response.status()).toBe(200)
      expect(await response.text()).toBe(genericSuccess)
      groups[candidates[index]].push(performance.now() - start)
    }
  }
  // Smoke guard, not a constant-time proof: allow HTTP and Siteverify jitter.
  const medians = Object.values(groups).map(
    (values) => values.sort((a, b) => a - b)[2],
  )
  expect(Math.max(...medians) - Math.min(...medians)).toBeLessThan(500)
})

test('prereg.concurrent_new_email_sends_once', async ({
  request,
  db,
  ip,
  email,
}) => {
  const responses = await Promise.all(
    Array.from({ length: 3 }, () => submit(request, ip, leadPayload(email))),
  )
  for (const response of responses) {
    expect(response.status()).toBe(200)
    expect(await response.text()).toBe(genericSuccess)
  }
  await waitForEmailMatching((mail) => mail.to === email)
  expect(await leadRow(db, email)).toMatchObject({ status: 'pending' })
  expect(await evidenceRows(db, email)).toHaveLength(1)
  await setTimeout(300)
  expect(await capturedCount(email)).toBe(1)
})

test('prereg.upsert_and_consent_evidence_atomic', async ({
  request,
  db,
  ip,
  email,
}) => {
  // Reject evidence only for this fixture, then verify its lead rolled back.
  await db.query(`ALTER TABLE consent_evidence ADD CONSTRAINT pr8_evidence_probe
    CHECK (consent_user_agent <> 'Matchport-Playwright-fixture') NOT VALID`)
  try {
    const response = await submit(request, ip, leadPayload(email))
    expect(response.status()).toBe(500)
    expect(await leadRow(db, email)).toBeUndefined()
    expect(await evidenceRows(db, email)).toEqual([])
    expect(await capturedCount(email)).toBe(0)
  } finally {
    await db.query(
      'ALTER TABLE consent_evidence DROP CONSTRAINT pr8_evidence_probe',
    )
  }
  await issue(request, ip, email)
  expect(await leadRow(db, email)).toMatchObject({ status: 'pending' })
  expect(await evidenceRows(db, email)).toHaveLength(1)
})
