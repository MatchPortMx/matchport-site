import { Resend } from 'resend'
import type { WorkerEnv } from './worker-env'

type Settings = Pick<
  WorkerEnv,
  | 'PUBLIC_SITE_URL'
  | 'RESEND_API_KEY'
  | 'RESEND_MODE'
  | 'CAPTURE_SINK_BRIDGE_URL'
  | 'RESEND_FROM'
  | 'RESEND_REPLY_TO'
>
export type ConfirmationTemplate = {
  subject: string
  text: string
  html: string
}
type ConfirmationMessage = ConfirmationTemplate & {
  from: string
  to: string
  replyTo: string
}

export const capturedConfirmationEmails: ConfirmationMessage[] = []
const captureLimit = 50
const placeholder =
  /MATCHPORT_FULL_NAME|MATCHPORT_CONFIRM_URL|MATCHPORT_AVISO_URL/g

function stripNewlines(value: string): string {
  return value.replace(/[\r\n]/g, '')
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

export async function sendConfirmationEmail(
  settings: Settings,
  template: ConfirmationTemplate,
  recipient: { email: string; fullName: string },
  token: string,
): Promise<void> {
  const link = new URL('/api/confirm', settings.PUBLIC_SITE_URL)
  if (link.protocol !== 'https:' && link.protocol !== 'http:')
    throw new Error('Invalid confirmation origin')
  link.searchParams.set('token', token)
  // L-3: the Aviso de Privacidad footer link is interpolated from the SAME
  // validated PUBLIC_SITE_URL origin (never a hardcoded production URL) —
  // preview/local sends point at their own host.
  const avisoLink = new URL('/aviso-de-privacidad', link)
  const name = stripNewlines(recipient.fullName)
  const interpolate = (field: string) =>
    field === 'MATCHPORT_FULL_NAME'
      ? name
      : field === 'MATCHPORT_AVISO_URL'
        ? avisoLink.href
        : link.href
  const message: ConfirmationMessage = {
    from: stripNewlines(settings.RESEND_FROM),
    to: stripNewlines(recipient.email),
    replyTo: stripNewlines(settings.RESEND_REPLY_TO),
    subject: stripNewlines(template.subject),
    text: template.text.replace(placeholder, interpolate),
    html: template.html.replace(placeholder, (field) => {
      const value = escapeHtml(interpolate(field))
      // The Markdown template places the URL markers in a text node.
      return field === 'MATCHPORT_CONFIRM_URL' ||
        field === 'MATCHPORT_AVISO_URL'
        ? `<a href="${value}">${value}</a>`
        : value
    }),
  }
  if (settings.RESEND_MODE === 'capture') {
    if (capturedConfirmationEmails.length === captureLimit)
      capturedConfirmationEmails.shift()
    capturedConfirmationEmails.push(message)
    if (settings.CAPTURE_SINK_BRIDGE_URL) {
      // The route already runs email delivery in waitUntil, off the response
      // path. Keep that task alive through the best-effort local bridge POST.
      try {
        await fetch(settings.CAPTURE_SINK_BRIDGE_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(message),
          redirect: 'manual',
          signal: AbortSignal.timeout(2000),
        })
      } catch {
        // The in-memory capture is authoritative even if the bridge is down.
      }
    }
    return
  }
  if (settings.RESEND_MODE !== 'live' || !settings.RESEND_API_KEY)
    throw new Error('Email not configured')
  const { error } = await new Resend(settings.RESEND_API_KEY).emails.send(
    message,
  )
  if (error) throw new Error('Confirmation delivery failed')
}
