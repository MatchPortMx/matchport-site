import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'

export type CapturedEmail = {
  from: string
  to: string
  replyTo: string
  subject: string
  text: string
  html: string
}

export async function readMailsink(): Promise<CapturedEmail[]> {
  const contents = await readFile(
    new URL('../../.wrangler/capture-sink.jsonl', import.meta.url),
    'utf8',
  )
  return contents
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

export async function resetMailsink(): Promise<void> {
  const port = process.env.CAPTURE_SINK_PORT ?? '8789'
  const response = await fetch(`http://127.0.0.1:${port}/reset`, {
    method: 'POST',
  })
  expect(response.status).toBe(204)
}

export async function waitForEmailMatching(
  predicate: (email: CapturedEmail) => boolean,
): Promise<CapturedEmail> {
  let match: CapturedEmail | undefined
  await expect
    .poll(
      async () => {
        match = (await readMailsink()).find(predicate)
        return match !== undefined
      },
      { message: 'matching email captured', timeout: 6000 },
    )
    .toBe(true)
  if (!match) throw new Error('No matching email capture')
  return match
}

export function confirmLink(email: CapturedEmail): URL {
  const link = /https?:\/\/[^\s<>]+\/api\/confirm\?token=[a-f0-9]{64}\b/.exec(
    email.text,
  )
  if (!link) throw new Error('Missing confirmation link in capture')
  const url = new URL(link[0])
  if (url.origin !== 'http://localhost:8787')
    throw new Error('Confirmation link is not local')
  return url
}
