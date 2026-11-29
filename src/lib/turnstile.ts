import type { WorkerEnv } from './worker-env'

type Settings = Pick<
  WorkerEnv,
  'ENVIRONMENT' | 'TURNSTILE_SECRET_KEY' | 'TURNSTILE_EXPECTED_ACTION'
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
  const testingKeyResult = result?.metadata?.result_with_testing_key === true
  if (testingKeyResult && settings.ENVIRONMENT === 'production') {
    // F-L1 (Security Architect round-1): refuse the testing-key bypass
    // HERE, inside the lib — the flag proves a documented Turnstile test
    // secret signed this result, so it must never verify in a
    // production-shaped env. Prod-safety no longer depends on the route
    // calling requestBindingsSafe before verifyTurnstile: a future route
    // invoking this function alone cannot re-open a prod bypass. Fail
    // closed even when hostname/action would happen to match.
    return false
  }
  return (
    result?.success === true &&
    !(
      Array.isArray(result['error-codes']) &&
      result['error-codes'].includes('timeout-or-duplicate')
    ) &&
    // Siteverify returns a fixed hostname and no action for testing keys,
    // so the flag substitutes for those checks in non-prod scopes only
    // (guards.ts additionally fails closed in production with any
    // documented testing key).
    (testingKeyResult ||
      (typeof result.hostname === 'string' &&
        hosts.has(result.hostname.toLowerCase()) &&
        result.action === settings.TURNSTILE_EXPECTED_ACTION))
  )
}
