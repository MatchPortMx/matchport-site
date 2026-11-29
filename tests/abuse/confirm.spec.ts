import { expect } from '@playwright/test'
import { confirm, issue, leadRow, test } from '../support/worker'

test('abuse.token_replay_rejected', async ({ request, db, ip, email }) => {
  const link = await issue(request, ip, email)
  const initial = await confirm(request, link)
  expect(initial.status()).toBe(302)
  expect(initial.headers().location).toBe('/confirmado')
  const before = await leadRow(db, email)
  const replay = await confirm(request, link)
  expect(replay.status()).toBe(302)
  expect(replay.headers().location).toBe('/enlace-no-valido')
  expect(await leadRow(db, email)).toEqual(before)
})

test('abuse.token_expiry_rejected', async ({ request, db, ip, email }) => {
  const link = await issue(request, ip, email)
  await db.query(
    "UPDATE pre_registrations SET confirmation_expires_at = now() - interval '1 min' WHERE email = $1",
    [email],
  )
  const before = await leadRow(db, email)
  expect(before.status).toBe('pending')
  const expired = await confirm(request, link)
  expect(expired.status()).toBe(302)
  expect(expired.headers().location).toBe('/enlace-no-valido')
  expect(await leadRow(db, email)).toEqual(before)
})
