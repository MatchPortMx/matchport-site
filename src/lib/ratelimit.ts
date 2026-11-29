import { sha256Hex } from './token'
import type { WorkerEnv } from './worker-env'

/**
 * Thin wrappers over the Workers Rate Limiting bindings (plan §8 PR-5,
 * Layer B — wrangler.jsonc has declared `ratelimits` since PR-1).
 *
 * Per-IP namespace IP_LIMITER (8 / 60 s): key = CF-Connecting-IP.
 * Per-email namespace EMAIL_LIMITER (4 / 60 s): key = sha256(email) — the
 * address itself never becomes the counter key (it would leak into binding
 * metrics).
 *
 * Limits are per-Cloudflare-location and approximate; the Postgres ON
 * CONFLICT throttle (src/lib/db.ts, Layer C) is the authoritative control.
 */

/** Per-IP flood gate. `true` = allowed. */
export async function checkIpLimit(
  env: Pick<WorkerEnv, 'IP_LIMITER'>,
  ip: string,
): Promise<boolean> {
  const outcome = await env.IP_LIMITER.limit({ key: ip })
  return outcome.success === true
}

/**
 * Short per-email flood gate. `email` must already be normalised
 * (lower-cased by the zod schema); the binding key is sha256(email).
 */
export async function checkEmailLimit(
  env: Pick<WorkerEnv, 'EMAIL_LIMITER'>,
  email: string,
): Promise<boolean> {
  const key = await sha256Hex(email)
  const outcome = await env.EMAIL_LIMITER.limit({ key })
  return outcome.success === true
}
