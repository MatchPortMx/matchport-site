/**
 * Confirmation-token utilities (PR-5 / plan §4, §8).
 *
 * Token: 256-bit CSPRNG, hex-encoded (64 chars). Stored ONLY as SHA-256 —
 * a 256-bit random preimage is not brute-forceable, so no pepper is needed.
 * Expiry: 48 h from issue.
 *
 * All crypto goes through `globalThis.crypto` (WebCrypto): identical API in
 * the Workers runtime and in Node ≥ 20, so the same code runs in production
 * and under vitest.
 *
 * Digest results are converted to `Buffer` because BOTH drivers serialise
 * Buffer parameters as Postgres `bytea` (neon HTTP: "\x<hex>" text — see
 * @neondatabase/serverless prepareQuery; node-postgres: binary). `Buffer`
 * exists in the Worker via nodejs_compat.
 */

const TOKEN_BYTES = 32 // 256 bits → 64 hex chars

/** Fresh 256-bit CSPRNG confirmation token, 64 lowercase hex chars. */
export function generateConfirmationToken(): string {
  const bytes = new Uint8Array(TOKEN_BYTES)
  globalThis.crypto.getRandomValues(bytes)
  return bufferToHex(bytes)
}

/** SHA-256(input) as a Buffer (bytea parameter) — token hash at rest. */
export async function sha256Buffer(input: string): Promise<Buffer> {
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(input),
  )
  return Buffer.from(digest)
}

/** SHA-256(input) as lowercase hex (email limiter key). */
export async function sha256Hex(input: string): Promise<string> {
  return bufferToHex(await sha256Buffer(input))
}

/**
 * HMAC-SHA-256(message, secret) as a Buffer (bytea parameter) — the
 * consent_evidence.email_sha256 keyed hash (EMAIL_HASH_SALT, 🔐L2).
 */
export async function hmacSha256Buffer(
  secret: string,
  message: string,
): Promise<Buffer> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(message),
  )
  return Buffer.from(mac)
}

function bufferToHex(bytes: Uint8Array): string {
  let out = ''
  for (const b of bytes) {
    out += b.toString(16).padStart(2, '0')
  }
  return out
}
