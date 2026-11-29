import { z } from 'zod'

/**
 * SERVER-side pre-registration payload schema (PR-5 / plan §8, verbatim).
 *
 * This is the plan's zod schema exactly — `.strict()` (unknown keys are
 * rejected) + the company_name superRefine rule — extended with the
 * Turnstile token on top of the locked field set (§5): no RFC, no bank
 * data, no cards, no documents anywhere. The client-side island schema
 * (src/lib/schema.ts) deliberately does NOT know about `turnstileToken`;
 * the server NEVER trusts consent versions from the client —
 * consent_*_version is stamped from the legal content frontmatter in the
 * route (plan §4).
 */
export const preRegisterServerSchema = z
  .object({
    role_hint: z.enum([
      'transportista_empresa',
      'transportista_independiente',
      'forwarder',
      'agencia_aduanal',
    ]),
    full_name: z.string().trim().min(2).max(120),
    company_name: z.string().trim().min(1).max(160).optional(),
    email: z.string().trim().toLowerCase().email().max(254),
    phone: z
      .string()
      .trim()
      .regex(/^\+?52\s?\d{10}$/)
      .transform((s) => s.replace(/\s/g, '')),
    tractocamiones: z.coerce.number().int().min(0).max(100000).optional(),
    gps: z.boolean().optional(),
    volumen: z.enum(['1-20', '21-80', '81-200', '200+']).optional(),
    consent_aviso: z.literal(true), // required checkbox
    consent_terms: z.literal(true), // required checkbox
    consent_marketing: z.boolean().default(false), // optional
    honeypot: z.string().max(0).optional(), // must be empty
    form_rendered_at: z.coerce.number().int(), // epoch ms, time-trap (🔐L1)
    turnstileToken: z.string().min(1).max(2048),
  })
  .strict()
  .superRefine((v, ctx) => {
    // company_name required for all but transportista_independiente
    if (v.role_hint !== 'transportista_independiente' && !v.company_name) {
      ctx.addIssue({
        code: 'custom',
        path: ['company_name'],
        message: 'required',
      })
    }
  })

export type PreRegisterServerInput = z.input<typeof preRegisterServerSchema>
export type PreRegisterServerPayload = z.output<typeof preRegisterServerSchema>

/** Read at most 8 KiB, including when Content-Length is missing or inaccurate. */
export async function readPreRegisterJson(request: Request): Promise<unknown> {
  const maxBytes = 8 * 1024
  if (
    Number(request.headers.get('content-length')) > maxBytes ||
    !request.body
  ) {
    throw new Error('Invalid request body')
  }
  const reader = request.body.getReader()
  const bytes = new Uint8Array(maxBytes)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.byteLength > maxBytes) {
        void reader.cancel().catch(() => {})
        throw new Error('Invalid request body')
      }
      bytes.set(value, length)
      length += value.byteLength
    }
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        bytes.subarray(0, length),
      ),
    )
  } finally {
    reader.releaseLock()
  }
}
