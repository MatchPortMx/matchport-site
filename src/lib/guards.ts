import type { WorkerEnv } from './worker-env'

type Settings = Pick<
  WorkerEnv,
  | 'ENVIRONMENT'
  | 'RESEND_MODE'
  | 'CAPTURE_SINK_BRIDGE_URL'
  | 'PUBLIC_TURNSTILE_SITE_KEY'
  | 'TURNSTILE_SECRET_KEY'
>

export function productionBindingsSafe(settings: Settings): boolean {
  const siteKey = settings.PUBLIC_TURNSTILE_SITE_KEY?.trim()
  const secretKey = settings.TURNSTILE_SECRET_KEY?.trim()
  // All documented dummy sitekeys (visible/invisible/interactive) and secrets
  // (pass/fail/duplicate) are covered by these prefixes.
  return (
    settings.RESEND_MODE === 'live' &&
    settings.CAPTURE_SINK_BRIDGE_URL === undefined &&
    !!siteKey &&
    !!secretKey &&
    !/^[123]x/i.test(siteKey) &&
    !/^[123]x/i.test(secretKey)
  )
}

let productionSafe: boolean | undefined

export function requestBindingsSafe(
  settings: Settings,
  url: URL,
  productionSite?: URL,
): boolean {
  // Canonical production traffic must stay guarded even if the deploy-scope
  // marker is missing. The marker covers other production Worker URLs.
  if (
    settings.ENVIRONMENT !== 'production' &&
    url.hostname !== productionSite?.hostname
  )
    return true
  productionSafe ??= productionBindingsSafe(settings)
  return productionSafe
}
