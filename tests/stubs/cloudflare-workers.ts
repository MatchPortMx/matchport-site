/**
 * Vitest alias target for the `cloudflare:workers` virtual module.
 *
 * In the real Worker, `cloudflare:workers` is provided by
 * @cloudflare/vite-plugin. Under vitest (node)
 * there is no such module, so vitest.config.ts aliases it here: `env` is a
 * plain mutable object. Tests install local in-memory bindings and vars.
 */
export const env: Record<string, unknown> = {}
