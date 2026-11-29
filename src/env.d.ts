/// <reference types="@cloudflare/workers-types" />

/**
 * Typed shape of the landing Worker's environment (plan §4).
 *
 * `cloudflare:workers` (from @cloudflare/workers-types) exports
 * `env: Cloudflare.Env`; this declaration merges our bindings + vars into
 * that ambient interface for the routes and their injected dependencies.
 *
 * Vars are set per-scope (production top-level vs the `previews` block of
 * wrangler.jsonc, or `.dev.vars` locally) — never in this repo.
 *
 * NOTE on `Astro.locals.runtime`: @astrojs/cloudflare 14.4.9 REMOVED it
 * (Astro v6+) — accessing `locals.runtime.ctx` throws. The runtime context
 * is `Astro.locals.cfContext` (ExecutionContext) and bindings come from
 * `import { env } from 'cloudflare:workers'` (in API routes only).
 */
declare namespace Cloudflare {
  interface Env {
    // ---- vars (§4 env-var table) ----
    /**
     * Deploy-scope indicator. Workers has no built-in NODE_ENV, so the
     * operator sets ENVIRONMENT=production in the PRODUCTION Worker vars
     * only (previews/dev leave it unset or non-production) — the fail-closed
     * guard (src/lib/guards.ts, 🔐R2-N4) keys off exactly this value.
     */
    ENVIRONMENT?: string
    /** Public site key, available to the production guard as a binding. */
    PUBLIC_TURNSTILE_SITE_KEY: string
    /** Turnstile secret — per-scope (prod real / preview testing key). */
    TURNSTILE_SECRET_KEY: string
    /** Comma-separated hostname allowlist (prod + preview hosts, 🔐M9). */
    TURNSTILE_EXPECTED_HOSTNAMES: string
    /** Expected Turnstile action string (🔐M9). */
    TURNSTILE_EXPECTED_ACTION: string
    /** Neon DSN for role landing_rw (prod vs preview branch, B2). */
    NEON_DATABASE_URL_RW: string
    /** Resend API key (production scope; previews run in capture mode). */
    RESEND_API_KEY?: string
    /** 'live' | 'capture' (in-memory sink — preview/local). */
    RESEND_MODE: string
    /** Opt-in local test mail collector; forbidden in production. */
    CAPTURE_SINK_BRIDGE_URL?: string
    RESEND_FROM: string
    RESEND_REPLY_TO: string
    /** Confirm-link base + OG/sitemap origin. */
    PUBLIC_SITE_URL: string
    /** HMAC key for consent_evidence.email_sha256 (landing Worker only). */
    EMAIL_HASH_SALT: string

    // ---- bindings (declared in wrangler.jsonc since PR-1) ----
    /** Per-IP rate limiter (8 / 60 s). */
    IP_LIMITER: RateLimit
    /** Per-email rate limiter (4 / 60 s, key = sha256(email)). */
    EMAIL_LIMITER: RateLimit
    /** Analytics Engine dataset (error-alert signal, ⚙️R2-N2). */
    AE: AnalyticsEngineDataset
    /** Static assets binding (adapter-provided). */
    ASSETS: Fetcher
  }
}
