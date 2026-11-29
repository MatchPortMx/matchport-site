# Monitoring & alerting (PR-9 / plan §10, LP-5b)

What is watched after launch, by which mechanism, at what cost — and what is
deliberately **not** watched. The design target is the failure mode this whole
landing packet exists to prevent: the old page silently lost **every**
submission for weeks while looking healthy. Two independent signals cover it:

| Signal            | Mechanism                                                          | Catches                                                                      | Plan ID |
| ----------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ------- |
| Site availability | UptimeRobot free, `GET /` + `GET /api/health`                      | Worker down, zone/DNS breakage, prod misconfiguration (via the health guard) | ⚙️H4    |
| Form errors       | Analytics Engine data points → retention cron query → Resend email | Dead Resend key, Neon outage, Turnstile failure, validation storms           | ⚙️H5    |

Both alert to **`contacto@matchport.mx`**. Combined run cost: **$0/mo**.

## 1. Uptime monitoring — UptimeRobot free (⚙️H4)

**Choice.** Cloudflare Health Checks were considered and **removed**: the free
zone plan ships **0** health checks, so the feature would cost money. The
plan's replacement is **UptimeRobot's forever-free tier**, re-verified
2026-11-29 against the live pages:

- **50 monitors at a 5-minute check interval**, HTTP(S)/keyword/ping/port
  monitor types — <https://uptimerobot.com/pricing/>
- **Commercial use is allowed** by the terms ("UptimeRobot is available for
  any use, including commercial and business use", Fair-Use section) —
  <https://uptimerobot.com/terms/>
- Email alerts plus integrations (Slack among them) on the free tier.

Two monitors only are needed; 50 is headroom, not a target.

**Monitors.**

1. `GET https://www.matchport.com.mx/` — the landing itself. A plain
   HTTP(S) monitor asserting a 200. Catches: Worker down, assets broken, DNS
   cut-over problems.
2. `GET https://www.matchport.com.mx/api/health` — the lightweight health
   route created in PR-5. It returns `200 {ok:true}` with **no database
   round-trip** and additionally runs the **production fail-closed guard**
   (🔐R2-N4): in production it answers 500 if `RESEND_MODE` is not `live` or
   if either Turnstile key is a documented test constant (`1x…`/`2x…`/`3x…`).
   The uptime monitor therefore doubles as a tripwire for exactly the
   preview-config-leaking-to-prod failure that would silently disable email
   delivery or bot protection.

Neither monitor proves the **form** works end-to-end (that would need a
database and a live email send every 5 minutes); the form-error alert below
covers that class of failure.

**Alerting.** Both monitors alert the email contact
`contacto@matchport.mx` on **2 consecutive failed checks**; with the 5-minute
interval, detection latency is ≤ ~10 minutes. A Slack integration can be
added later as a second channel (free tier) — email is the launch baseline.

### Setup runbook (Daniel — the dashboard is operator-owned; this doc is the runbook)

1. Create the UptimeRobot account (sign-up at <https://uptimerobot.com>, free
   plan; account creation is Daniel's, never in this repo).
2. **Add the alert contact**: `contacto@matchport.mx` (email). Confirm the
   verification email UptimeRobot sends to that inbox.
3. Optional now or later: connect the Slack integration and route both
   monitors to it as a second channel.
4. **Add monitor 1** — type _HTTP(s)_, URL
   `https://www.matchport.com.mx/`, interval _5 minutes_.
5. **Add monitor 2** — type _HTTP(s)_, URL
   `https://www.matchport.com.mx/api/health`, interval _5 minutes_.
6. **Prove the alert path**: use UptimeRobot's _test alert_ (or pause a
   monitor for >2 checks) and confirm the notification lands at
   `contacto@matchport.mx`. Do not skip this — an untested contact is how
   alerting silently dies.
7. Timing: create the monitors once the production Worker URL exists (LP-6
   pre-cutover deploy), pointed at the URLs above; they only go meaningful
   green when `www` is cut over to the Worker (LP-6 step 4 re-confirms both
   active). Before the cutover, expect monitor 1 to report the old Vercel
   page — that is not an outage.

## 2. Form-error alert — AE data point → cron GraphQL → Resend (⚙️H5)

Workers **Analytics Engine has no native alerting**, so the plan binds an
explicit delivery mechanism, built across PR-5 and PR-7:

1. **Emit.** Every `POST /api/pre-register` outcome that is 4xx, 5xx or
   `success:false` (validation, captcha, rate-limited, method, server,
   `email_failed`) writes **one AE data point** via
   `env.AE.writeDataPoint(...)` inside `ctx.waitUntil(...)` — dataset
   `landing_events`, index = request path, blob = the outcome string, double
   = 1. Success responses write nothing; the dataset never carries personal
   data (no email, no IP — path + outcome + count only).
2. **Query.** The retention cron Worker (`matchport-retention-cron`, daily
   **04:17 UTC**) queries the AE dataset through the **GraphQL Analytics
   API** (`CF_ANALYTICS_API_TOKEN`, scoped to _Account Analytics: Read_) for
   non-success outcomes on `/api/pre-register` over the last **24 hours**.
3. **Decide.** If the error count is **above the threshold — default 10 per
   24 h**, configurable via the cron Worker's `FORM_ERROR_ALERT_THRESHOLD`
   var — send exactly **one** alert email.
4. **Deliver.** The email goes via **Resend** to `contacto@matchport.mx`,
   sent with the cron Worker's **own alert-only `RESEND_API_KEY`** (a
   separate Worker cannot read the landing Worker's secret; least privilege
   — the cron also holds no `EMAIL_HASH_SALT`). Subject states the count,
   window and threshold; body says where to look (Workers Logs, Turnstile /
   Neon / Resend status).

**Why threshold 10.** Individual visitors mistyping a phone or failing a
captcha happen and are not incidents; ten-plus error outcomes in a day means
something systemic — a dead Resend key, a Neon outage, a Turnstile key
problem, or an abuse burst worth looking at. Every error datapoint is a
possible lost lead; the threshold is deliberately low.

**Failure isolation.** The alert step never throws: an AE or Resend failure
is logged to Workers Logs and skipped, so a broken alert can never fail the
retention deletes that ran first in the same invocation.

**Verifying it is live** (the LP-5 checklist item): deploy the cron Worker
with its three secrets, then check Workers Logs after any daily run for
`[cron] form-error alert:` lines (`below threshold` in the quiet case). For a
live-fire proof of the email path: temporarily set
`FORM_ERROR_ALERT_THRESHOLD=0`, submit one deliberately invalid
pre-registration (a single 400 writes one AE data point), wait for the next
04:17 UTC run, confirm the alert arrives at `contacto@matchport.mx`, then
restore the threshold. The over-threshold send logic itself is unit-tested
(`cron.error_alert_emails_over_threshold`).

## 3. Neon cold start (⚙️L1 + ⚙️R2-N5)

Neon's **free tier autosuspends compute after ~5 minutes of inactivity**
(scale-to-zero; it cannot be disabled on the free plan). The first
database-touching request after an idle period pays a **cold start**: the
compute has to be woken before the query runs.

- **The `/api/health` uptime ping does NOT keep Neon warm — by design.** It
  returns 200 without a database round-trip, so the 5-minute poll never
  touches Postgres. The earlier "keeps it warm-ish" idea from round-1 review
  is **dropped** as wrong: a 200-only route cannot warm anything.
- Adding a `SELECT 1` to `/api/health` _would_ keep compute always-on, but
  it would burn compute-hours (CU-h) on every 5-minute poll around the clock
  — precisely the usage pattern Neon's free allowance exists to prevent. Not
  worth it at $0/mo.
- **Stated plainly: expect the first submit after an idle gap to pay a cold
  start measured in seconds, not milliseconds** — plan for a cold-start p95
  in the seconds on that first request, versus tens of milliseconds once
  warm. Every request inside the ~5-minute activity window is warm.
- User impact is bounded: the pre-registration response is generic and the
  email send already runs detached (`ctx.waitUntil`), so a multi-second first
  submit is slow but succeeds; the uptime monitor on `/api/health` stays
  fast regardless because it never waits on the database.

## 4. What is intentionally not monitored

- **`/api/confirm` POST success rate** — confirm failures land in the same
  AE error dataset as pre-register failures only when they 4xx/5xx; the
  double-opt-in funnel's deeper health is a Phase-2 concern (real app).
- **Email deliverability beyond the sending domain** (bounces, spam
  placement) — Resend's dashboard covers this; DMARC aggregate reports
  (LP-4's external-rua authorization) cover spoofing.
- **Workers Logs retention** — free-tier Logs retention is short; the AE
  dataset (90-day retention, numbers only) is the durable error signal.

## 5. Related artifacts

- `scripts/header-scan.sh` — asserts the security-header/CSP baseline this
  monitoring complements (runbook: `bash scripts/header-scan.sh <base-url>`).
- `scripts/dns-verify.sh` — the LP-4 DNS/email verification tool.
- `docs/lp5-readiness-checklist.md` — where "uptime monitor + form-error
  alert live" is gated before launch.
