import type { WorkerEnv } from './worker-env'

type Settings = Pick<
  WorkerEnv,
  'TURNSTILE_SECRET_KEY' | 'TURNSTILE_EXPECTED_ACTION'
>

export function expectedHostnames(value: string): Set<string> {
  return new Set(
    value
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean),
  )
}

export async function verifyTurnstile(
  settings: Settings,
  hosts: ReadonlySet<string>,
  token: string,
  ip: string,
  request: typeof fetch = fetch,
): Promise<boolean> {
  if (!settings.TURNSTILE_SECRET_KEY || !settings.TURNSTILE_EXPECTED_ACTION)
    return false
  const response = await request(
    'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    {
      method: 'POST',
      body: new URLSearchParams({
        secret: settings.TURNSTILE_SECRET_KEY,
        response: token,
        remoteip: ip,
        idempotency_key: globalThis.crypto.randomUUID(),
      }),
      signal: AbortSignal.timeout(5000),
    },
  )
  if (!response.ok) return false
  const result: {
    success?: unknown
    hostname?: unknown
    action?: unknown
    metadata?: { result_with_testing_key?: unknown }
    'error-codes'?: unknown
  } | null = await response.json()
  return (
    result?.success === true &&
    !(
      Array.isArray(result['error-codes']) &&
      result['error-codes'].includes('timeout-or-duplicate')
    ) &&
    // Siteverify returns a fixed hostname and no action for testing keys.
    // guards.ts fails closed in production with any documented testing key.
    (result.metadata?.result_with_testing_key === true ||
      (typeof result.hostname === 'string' &&
        hosts.has(result.hostname.toLowerCase()) &&
        result.action === settings.TURNSTILE_EXPECTED_ACTION))
  )
}
