import { afterEach, expect, it, vi } from 'vitest'
import {
  capturedConfirmationEmails,
  sendConfirmationEmail,
} from '../src/lib/email'

const settings = {
  PUBLIC_SITE_URL: 'http://localhost:8787',
  RESEND_MODE: 'capture',
  RESEND_FROM: 'sender@example.test',
  RESEND_REPLY_TO: 'reply@example.test',
}
const template = {
  subject: 'Test',
  text: 'MATCHPORT_FULL_NAME: MATCHPORT_CONFIRM_URL',
  html: '<p>MATCHPORT_FULL_NAME: MATCHPORT_CONFIRM_URL</p>',
}
const recipient = { email: 'recipient@example.test', fullName: 'Test Lead' }

afterEach(() => {
  capturedConfirmationEmails.length = 0
  vi.unstubAllGlobals()
})

it('captures in memory without fetching when the bridge is unset', async () => {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  await sendConfirmationEmail(settings, template, recipient, 'fixture-token')
  expect(capturedConfirmationEmails).toHaveLength(1)
  expect(request).not.toHaveBeenCalled()
})

it.each(['500', 'network error'])(
  'posts the full capture and tolerates %s',
  async (failure) => {
    const request = vi.fn<typeof fetch>()
    if (failure === '500')
      request.mockResolvedValue(new Response(null, { status: 500 }))
    else request.mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', request)
    const url = 'http://127.0.0.1:8789'
    await sendConfirmationEmail(
      { ...settings, CAPTURE_SINK_BRIDGE_URL: url },
      template,
      recipient,
      'fixture-token',
    )
    expect(capturedConfirmationEmails).toHaveLength(1)
    expect(request).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({
        method: 'POST',
        redirect: 'manual',
        body: JSON.stringify(capturedConfirmationEmails[0]),
      }),
    )
  },
)
