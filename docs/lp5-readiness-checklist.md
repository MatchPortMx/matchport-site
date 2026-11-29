# LP-5 publish-readiness checklist (PR-9 / plan §10)

The gate artifact for the LP-5 publish-readiness decision. **Every box must be
ticked at the exact gate head SHA** before the routed reviewers (🔐 🏛️ 🖐️ ⚙️ ⚖️
🛡️) approve and Daniel makes the go/no-go (the "gate ritual", plan §10). A new
commit invalidates approvals — re-run the evidence and re-tick.

Status legend (as of PR-9, 2026-11-29):

- **runnable today** — the evidence command runs against the current tree and
  already passes; only re-confirmation at the gate SHA remains.
- **blocked: PR-8** — the evidence lands with PR-8 (`e2e` + `legal-gate`),
  currently in review on `feat/pr-8-e2e-legal-gate`, not yet on `main`.
- **blocked: LP-0** — needs the Cloudflare/Neon/Resend account work (secrets,
  accounts) that LP-0 owns.
- **blocked: LP-4** — needs the DNS/email cut-over Daniel executes.
- **blocked: Daniel** — needs Daniel's own accounts, counsel sign-off, or a
  human rehearsal.

## Checklist

- [ ] **1. Full CI green at head SHA**
  - Evidence: the `ci` workflow run on the gate commit —
    `https://github.com/MatchPortMx/matchport-site/actions` → the newest run
    for the SHA; all jobs green (`gitleaks`, `lint`, `typecheck`, `unit`,
    `audit`, `lighthouse`, `a11y`, and — once PR-8 merges — `e2e`,
    `legal-gate`).
  - Status: **runnable today** (CI is live on every push; `ci / preview`
    self-skips until LP-0 adds `CF_API_TOKEN`/`CF_ACCOUNT_ID` — that skip is
    by design, not a gap).

- [ ] **2. e2e + abuse suite green**
  - Evidence: `ci / e2e` job on the gate SHA; locally
    `npx playwright test --project=e2e --project=abuse` against the local
    Worker (`wrangler dev`, capture sink, Turnstile test keys).
  - Status: **blocked: PR-8** — the suites exist on
    `feat/pr-8-e2e-legal-gate`, not yet on `main`.

- [ ] **3. Lighthouse ≥ 90 ×4 (Performance, Accessibility, Best-Practices, SEO)**
  - Evidence: `ci / lighthouse` job; locally `npm run build && npx lhci
    autorun` (budgets in `.lighthouserc.json`, every category ≥ 0.9).
  - Status: **runnable today** (against the local `dist/` build; re-check on
    the preview/production URL once previews are live).

- [ ] **4. axe: zero serious/critical violations**
  - Evidence: `ci / a11y` job; locally `npm run build && npx playwright test
    --project=chromium` (scans `/`, `/aviso-de-privacidad/`, `/terminos/`).
  - Status: **runnable today** (local `dist/`; re-check on preview at LP-5).

- [ ] **5. Header/CSP scan clean (meta + `_headers` split correct)**
  - Evidence: `bash scripts/header-scan.sh <base-url>` → exit 0, all PASS —
    HSTS/X-CTO/Referrer-Policy on `GET /`, meta CSP `script-src` hash-based
    with **no** `'unsafe-inline'`/`'unsafe-eval'` (style-src MAY carry
    `'unsafe-inline'`, plan 🔐R2-N1), `_headers` carries only
    `frame-ancestors 'none'`, in-route baseline on `/api/health` +
    `/api/confirm`, worker internals 404.
  - Status: **runnable today** against local `wrangler dev`
    (`http://localhost:8787`); re-run against
    `https://www.matchport.com.mx` after the LP-6 cut-over. Dev-server vs
    production differences are documented in the script's header comment.

- [ ] **6. `npm audit`: prod clean + dev-dep audit reviewed**
  - Evidence: `npm audit --omit=dev --audit-level=high` → 0 vulnerabilities
    (blocking); `npm audit --audit-level=high` over all deps reviewed,
    findings recorded (gate ritual artifact, `.private/reviews/`). CI runs
    both (the `audit` job) plus the hermetic probe
    (`scripts/audit-probe.test.mjs` from PR-8 proves the gate trips).
  - Status: **runnable today** (`npm audit` locally; probe lands with PR-8).

- [ ] **7. gitleaks (CLI) clean, including full-history scan**
  - Evidence: `ci / gitleaks` job (git mode, `fetch-depth: 0`, pinned image,
    explicit `--config`); locally the same command the job runs:
    `docker run --rm -v "$PWD:/repo" zricethezav/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f git /repo --config /repo/.gitleaks.toml --redact --verbose`;
    rule efficacy: `bash scripts/gitleaks-probe.sh` → PASS.
  - Status: **runnable today**.

- [ ] **8. legal-gate green (approved aviso + terms, versions wired)**
  - Evidence: `ci / legal-gate` on the gate SHA; locally
    `node scripts/legal-gate.mjs` → both legal documents
    `status: approved`, real `version` (counsel's `v1.0` — replaces the
    `status: draft` placeholders), and the endpoint-stamped
    `consent_aviso_version` equals the approved frontmatter version.
  - Status: **blocked: Daniel** — needs counsel sign-off (D11 / LP-1 open
    item); the check itself lands with **PR-8**.

- [ ] **9. LP-4 DNS/email verified (MX/SPF/DMARC/DKIM/CAA + external-rua
      authorization pass)**
  - Evidence: `bash scripts/dns-verify.sh` → exit 0, all checks PASS
    (today every check FAILs — the zone is still delegated to GoDaddy, which
    is expected pre-LP-4; the script is the LP-4 verification tool, not a CI
    gate). Human cross-check against the pre-switch zone export
    (`.private/reviews/lp4-godaddy-zone-export-*.txt`, plan §9).
  - Status: **blocked: LP-4** (Daniel executes; LP-0 prerequisite).

- [ ] **10. Resend sending-domain verified**
  - Evidence: Resend dashboard — domain `notificaciones.matchport.com.mx`
    shows **Verified**; a test send arrives with `DKIM=pass`, `SPF=pass`,
    `DMARC=pass` in the headers (plan §9 step 6), Reply-To
    `contacto@matchport.mx`.
  - Status: **blocked: LP-4** (the SPF/DKIM records live in the Cloudflare
    zone) + **Daniel** (Resend account is operator-owned).

- [ ] **11. Uptime monitor + form-error alert live (⚙️H4/H5)**
  - Evidence: UptimeRobot — both monitors (`GET /`, `GET /api/health`) UP,
    contact `contacto@matchport.mx`, test alert received
    (`docs/monitoring.md` runbook); cron Worker — Workers Logs show
    `[cron] form-error alert:` after the daily 04:17 UTC run (live-fire proof
    via `FORM_ERROR_ALERT_THRESHOLD=0` per `docs/monitoring.md`).
  - Status: **blocked: Daniel** (UptimeRobot account) + **LP-0** (cron Worker
    deploy + secrets; production Worker URL for the monitors, LP-6
    pre-cutover).

- [ ] **12. Preview env fully isolated from prod (B2, via the `previews`
      block — ⚙️R2-N1)**
  - Evidence: `wrangler.jsonc` `previews` block — preview Neon branch DSN,
    `RESEND_MODE=capture`, Turnstile **test** keys as Preview-scope secrets
    (never in the repo); preview-scoped Cloudflare Access protecting the
    preview URLs; e2e writing only to the preview branch (PR-8's job runs
    migrations there). Verify a preview deploy answers with capture mode +
    test keys and prod answers `live` + real keys.
  - Status: **blocked: LP-0** (CF account/secrets + Neon preview branch) —
    the config half is **runnable today** (review the `previews` block +
    `docs/monitoring.md`/PR-8 docs; runtime proof needs the first real
    preview).

- [ ] **13. Production fail-closed guard verified (prod rejects Turnstile
      test keys / capture mode — 🔐R2-N4)**
  - Evidence: `npm test` → `prod.rejects_turnstile_test_keys_and_capture_mode`
    and `health.serves_preview_without_db_and_fails_closed_on_production`
    green; PR-8's `tests/abuse/production.spec.ts` re-proves it against the
    running Worker; at LP-6 smoke, `/api/health` answers 200 on the
    production deploy (a 500 would mean the guard tripped).
  - Status: **runnable today** (unit tests on `main`).

- [ ] **14. Worker internals (`_worker.js`/`_routes.json`) return 404
      (⚙️R2-N3)**
  - Evidence: `bash scripts/header-scan.sh` → `GET /_worker.js/index.js` and
    `GET /_routes.json` both 404 (`.assetsignore` effective; the adapter
    never serves its internals as public assets).
  - Status: **runnable today** (local dev); re-check on the production URL at
    LP-6 step 4.

- [ ] **15. Cron Worker has its own alert-only Resend secret (⚙️R2-N4/🔐R2-N5)**
  - Evidence: `wrangler secret list` on `matchport-retention-cron` shows
    `RESEND_API_KEY` (its own alert-only key — distinct from the landing
    Worker's) + `CF_ANALYTICS_API_TOKEN` + `NEON_DATABASE_URL_CRON`, and
    **no** `EMAIL_HASH_SALT` (least privilege; see
    `worker-cron/wrangler.jsonc`).
  - Status: config **runnable today** (code review of
    `worker-cron/wrangler.jsonc` + `worker-cron/src/cron.ts`); runtime
    **blocked: LP-0/LP-6** (cron deploy + `wrangler secret put`).

- [ ] **16. Pre-migration Neon restore point rehearsed**
  - Evidence: a Neon branch/instant-restore point created before the
    production `drizzle-kit migrate` (⚙️M4), and **one restore actually
    exercised** on a scratch branch (free restore window) — record the run
    (screenshots/commands) under `.private/reviews/`.
  - Status: **blocked: Daniel** (Neon project/account, LP-0; region decision
    is an open item).

- [ ] **17. Old page still reachable**
  - Evidence: `curl -sI https://www.matchport.com.mx` → 200/3xx (the Vercel
    page) while `www` still points at Vercel DNS-only (grey cloud) — true
    throughout LP-4/LP-5, re-confirmed right before the LP-6 cut-over; after
    cut-over the old page stays reachable as the rollback target for the
    cool-off window.
  - Status: **runnable today** (true now — DNS untouched; must remain true at
    every later stage).

- [ ] **18. Rollback rehearsed**
  - Evidence: the LP-6 rollback runbook walked through once **before**
    cut-over — DNS repoint back to Vercel (TTL noted), Neon restore-point
    restore (ties to #16), forward-only migration rule restated
    (`docs/migrations.md`) — and the walkthrough recorded under
    `.private/reviews/`.
  - Status: **blocked: LP-4/LP-6** (Daniel executes the rehearsal before the
    real cut-over).

## At the gate

Collect the evidence outputs (CI links, scan output, dns-verify output, audit
report, rehearsal records) under `.private/reviews/` per the gate ritual,
tick every box above at the gate SHA, then run the reviewer approvals and
Daniel's go/no-go. **No box, no launch.**
