# Contributing to matchport-site

Public landing + pre-registration site for Matchport (www.matchport.com.mx).
Astro + one React island, Cloudflare Workers with static assets. Spanish-first
(es-MX); all user-facing copy lives in `src/content/` — never hardcode it in
components. See `AGENTS.md` for the repo ground rules.

## Branch model

- `main` is protected: **no direct pushes**. All changes land via pull request.
- PRs are **squash-merged** to keep a **linear history** (one commit per PR on
  `main`).
- Branch naming: `feat/pr-<n>-<slug>`, `fix/…`, `docs/…`, `chore/…`.
- Each PR requires the **routed persona reviewers' approval at the exact head
  SHA** — an approval on an earlier SHA does not count. Re-request review after
  pushing.

## CI and the required-check list (incremental)

The `ci` workflow (`.github/workflows/ci.yml`) runs on every pull request and
on pushes to `main`. Jobs: `gitleaks`, `lint`, `typecheck`, `unit`, `audit`,
`lighthouse`, `a11y`, `preview`.

Branch protection requires **only checks that can actually report** (⚙️H2 —
requiring a job that does not exist stalls every PR on
"Expected — waiting for status"). The list grows in the PR that introduces
each job:

| Required on `main`                                                                                        | Since | Notes                                               |
| --------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------- |
| `ci / typecheck`, `ci / lint`, `ci / unit`, `ci / gitleaks`, `ci / audit`, `ci / lighthouse`, `ci / a11y` | PR-3  | the PR-3 required list — exactly this, nothing more |
| `ci / e2e`, `ci / legal-gate`                                                                             | PR-8  | added to the list only when those jobs first exist  |

`ci / preview` is **never** in the required list (see below).

Job essentials:

- **gitleaks** — full git history (`fetch-depth: 0`, git mode), MIT CLI via a
  sha256-pinned Docker image; the repo's `.gitleaks.toml` is passed
  **explicitly** (`--config`) — auto-discovery would silently fall back to
  defaults-only if the file were ever renamed or moved. The job then runs
  `scripts/gitleaks-probe.sh` so rule **efficacy** is a CI gate, not a
  one-off. Fails the run on any leak — this is a **public repo**: no secrets,
  ever.
- **lint / typecheck / unit** — `biome ci .`, `astro check` + `tsc --noEmit`,
  `vitest run`. All installs use `npm ci` (never `npm install`).
- **audit** — blocking on high/critical in production deps
  (`npm audit --omit=dev --audit-level=high`); a second full audit over all
  deps (build toolchain included) is report-only.
- **lighthouse** — budgets: performance, accessibility, best-practices, seo
  each ≥ 0.9 (`.lighthouserc.json`), 3 runs per page (median smoothing).
  **Blocklist ↔ noindex coupling:** `autodiscoverUrlBlocklist` excludes
  `/aviso-de-privacidad/` and `/terminos/` **only because those pages carry
  `noindex` while their legal content is `status: draft`**. When counsel
  approves the legal texts and the `noindex` lifts, **remove the two blocklist
  entries** so Lighthouse audits the live pages again — otherwise they
  silently re-enter production scope unaudited. The coupling lives here, not
  in the config: `@lhci/cli` 0.16.1 parses `.lighthouserc.json` with plain
  `JSON.parse` (no JSON5 comments), so the file must stay comment-free.
- **a11y** — axe-core via Playwright: zero serious/critical violations on
  `/`, `/aviso-de-privacidad/`, `/terminos/`.

## Preview deploys (Cloudflare)

PR previews are **branch-isolated Cloudflare Previews** reading the `previews`
block of `wrangler.jsonc` (preview Neon branch, `RESEND_MODE=capture`,
Turnstile test keys) — produced by the `ci / preview` job via
`npx wrangler preview`, or by Workers Builds non-production branch builds.

- **`wrangler deploy` is never run on a PR.** It promotes the Worker to 100%
  production traffic and is reserved for `main` → production (LP-6).
- The `ci / preview` job **self-skips** until the `CF_API_TOKEN` and
  `CF_ACCOUNT_ID` repo secrets exist (LP-0 — Cloudflare account setup, still
  pending). It activates unchanged once Daniel adds them; until then it always
  reports success with a "skipped" notice, which is why it is not a required
  check.
- The repo secrets keep the names `CF_API_TOKEN`/`CF_ACCOUNT_ID`, but the job
  **maps them to the canonical `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`**
  names wrangler reads — and only in the `wrangler` step's own `env:`. The
  secrets are never job-level env: `npm ci` and `npm run build` run dependency
  lifecycle scripts that must not see the token.
- The preview URL is parsed from `wrangler preview --json` structured output
  (`scripts/preview-url.mjs`), not scraped from human-readable text. The job
  gates on the URL answering **200 or a 301/302/303/307/308 redirect** — once
  preview-scoped Cloudflare Access protects the preview URLs (plan B2), the
  redirect IS the Access challenge: proof the preview is up and protected.
  PR-8 upgrades this to an **Access service-token authenticated gate**.
- While the preview job is skipped, `lighthouse` and `a11y` run against the
  **local `dist/` build** (real signal on every PR). PR-8 moves them to the
  per-PR Preview URL once previews are live.

## Fork PRs (secret-dependent jobs)

GitHub does not expose Actions secrets to fork pull requests, so
secret-dependent jobs (preview deploys now; e2e against the preview Neon
branch later) do not run on fork PRs (🔐L4). A maintainer re-runs the
workflow from the fork PR's head **after review** — review the code first,
then let CI touch secrets.

## Running the gates locally

```sh
npm ci                       # reproducible install (CI does exactly this)
npm run lint                 # biome check .
npm run check                # astro check (also run `npx tsc --noEmit`)
npm test                     # vitest run
npm run build                # build before lighthouse/a11y
npx lhci autorun             # Lighthouse budgets against dist/client
npx playwright test          # axe scans against dist/client (serve-dist.mjs)
```

## Monitoring & publish-readiness scans (PR-9)

Two operator scripts ship with the repo — they are verification tools, **not
CI gates**:

- `bash scripts/header-scan.sh [base-url]` — asserts the full security-header
  / CSP baseline: HSTS, X-Content-Type-Options, Referrer-Policy on `GET /`,
  the meta-vs-`_headers` CSP split (script-src hash-based, no
  `'unsafe-inline'`/`'unsafe-eval'`), the in-route baseline on
  `/api/health` + `/api/confirm`, and worker internals 404. Default target
  is the local `wrangler dev` at `http://localhost:8787` (build first, and
  give it a throwaway `.dev.vars` with test constants); re-run against
  `https://www.matchport.com.mx` after the LP-6 cut-over.
- `bash scripts/dns-verify.sh` — the LP-4 DNS/email verification tool
  (MX/SPF/DMARC/CAA/autodiscover, the Resend subdomain SPF/DKIM, the
  external-rua DMARC authorization). Before Daniel executes LP-4 every check
  fails **by design**; it is intentionally not wired into `ci.yml`.

The monitoring design and runbooks (UptimeRobot, the form-error alert, the
Neon cold-start note) live in `docs/monitoring.md`; the launch gate itself is
`docs/lp5-readiness-checklist.md`.

## Gitleaks efficacy probe (SFN-12)

The gitleaks gate's efficacy — the custom rules in `.gitleaks.toml` plus the
default rules inherited via `[extend] useDefault = true` — is provable any
time with:

```sh
bash scripts/gitleaks-probe.sh
```

The probe assembles synthetic samples for each secret shape the project
cares about (a Resend key with an underscore — 33 chars after `re_`, safely
above the rule's 24-char length floor — an `EMAIL_HASH_SALT` value, a Neon
DSN, an AWS access key id, a GitHub PAT), scans them with the same
sha256-pinned gitleaks image CI uses, and asserts every shape is caught —
while the two Cloudflare-documented Turnstile test constants (public values,
not secrets) stay unflagged. CI runs that pinned image in **git mode over
the full history** (`fetch-depth: 0`, explicit `--config`); the probe covers
working-tree mode against the mounted repo config — and **runs in CI as the
gitleaks job's second step**, so rule efficacy is continuously enforced, not
just locally provable.
