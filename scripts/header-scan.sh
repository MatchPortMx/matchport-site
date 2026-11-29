#!/usr/bin/env bash
# header-scan.sh — PR-9 (LP-5b): security-header + CSP scan for the Matchport
# landing (plan §10 PR-9).
#
# Usage:
#   bash scripts/header-scan.sh [BASE_URL]     # default http://localhost:8787
#
#   Against the local dev server:  npm run build && npx wrangler dev
#   (a throwaway .dev.vars with test constants — see .dev.vars.example),
#   then:  bash scripts/header-scan.sh
#   Against production (LP-6 step 4):  bash scripts/header-scan.sh https://www.matchport.com.mx
#
# What it asserts (curl -sS + header/body parsing; the plan's "online scanner
# note" is printed at the end):
#
#   GET /                      HTTP 200; HSTS max-age=31536000; includeSubDomains;
#                              preload; X-Content-Type-Options: nosniff;
#                              Referrer-Policy: strict-origin-when-cross-origin;
#                              header CSP is EXACTLY "frame-ancestors 'none'"
#                              (the 🔐H1 CSP split: _headers carries only
#                              frame-ancestors, never script-src/style-src);
#                              meta CSP present with a hash-based script-src
#                              (≥1 'sha256-…' source) and NO 'unsafe-inline' /
#                              'unsafe-eval' in script-src. style-src MAY carry
#                              'unsafe-inline' (Turnstile/React runtime inline
#                              styles — plan 🔐R2-N1); reported as a NOTE, not
#                              asserted.
#   GET /api/health            HTTP 200; the in-route baseline (🔐R2-N3 —
#                              _headers never applies to Worker responses):
#                              X-Frame-Options: DENY, CSP frame-ancestors
#                              'none', X-Content-Type-Options: nosniff,
#                              Referrer-Policy: no-referrer, Cache-Control:
#                              no-store. Also the UptimeRobot target: 200 with
#                              no DB round-trip (docs/monitoring.md).
#   GET /api/confirm?token=…   HTTP 200 (GET is the non-mutating interstitial,
#                              🔐H2 — the token below is a fixed test constant
#                              and is never checked against the database);
#                              same in-route baseline as /api/health.
#   GET /_worker.js/index.js   HTTP 404 (⚙️R2-N3 — public/.assetsignore keeps
#                              the adapter's worker internals out of the
#                              static assets).
#   GET /_routes.json          HTTP 404 (⚙️R2-N3).
#
# Dev-server vs production — documented differences (expected, NOT FAILs):
#   * wrangler dev serves plain HTTP. The HSTS header is asserted as present,
#     but HSTS is only browser-enforced over HTTPS; production is TLS-only.
#   * The local asset runtime adds ETag / CF-Cache-Status /
#     "Cache-Control: public, max-age=0, must-revalidate" artifacts on "/"
#     and sets "Cache-Control: no-store" only on Worker responses; the
#     production edge adds its own caching headers. None of those are
#     asserted except no-store on the two API routes.
#   * Header-name casing differs between the static-assets path (lowercase)
#     and the in-route baseline (mixed case) — all matching here is
#     case-insensitive.
#
# Exits non-zero on any FAIL.

set -euo pipefail

BASE_URL="${1:-http://localhost:8787}"
BASE_URL="${BASE_URL%/}"

command -v curl >/dev/null 2>&1 || {
  echo 'header-scan: FAIL — curl is required but not on PATH' >&2
  exit 1
}

failures=0
checks=0

pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; failures=$((failures + 1)); }

# --- fetch one path: sets STATUS (http code), HEADERS, BODY (when asked) -----

STATUS=''
HEADERS=''
BODY=''

fetch() {
  # $1 = path incl. query string, $2 = 'body' to also capture the response body
  local tmp out
  tmp="$(mktemp)"
  out=/dev/null
  BODY=''
  if [ "${2:-}" = body ]; then out="$tmp.body"; fi
  if ! STATUS="$(curl -sS --max-time 20 -o "$out" -D "$tmp" -w '%{http_code}' \
    "$BASE_URL$1" 2>/dev/null)"; then
    STATUS=000
  fi
  HEADERS="$(cat "$tmp" 2>/dev/null || true)"
  if [ "${2:-}" = body ]; then
    BODY="$(cat "$tmp.body" 2>/dev/null || true)"
    rm -f "$tmp.body"
  fi
  rm -f "$tmp"
}

# --- helpers ------------------------------------------------------------------

# First value of header $1 (name in any case) from block $2, lowercased.
header() {
  printf '%s\n' "$2" | tr 'A-Z' 'a-z' |
    { grep -m1 "^$(printf '%s' "$1" | tr 'A-Z' 'a-z'):" || true; } |
    sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r'
}

assert_status() {
  # $1 = expected code, $2 = label
  checks=$((checks + 1))
  if [ "$STATUS" = "$1" ]; then
    pass "$2 — HTTP $STATUS"
  else
    fail "$2 — expected HTTP $1, got ${STATUS:-<none>}"
  fi
}

expect_header() {
  # $1 = header name, $2 = expected value (lowercase), $3 = label
  local value
  value="$(header "$1" "$HEADERS")"
  checks=$((checks + 1))
  if [ "$value" = "$2" ]; then
    pass "$3 — $1: $2"
  else
    fail "$3 — expected $1: $2, got: ${value:-<absent>}"
  fi
}

# --- pre-flight: is anything listening? ---------------------------------------

if ! curl -sS --max-time 10 -o /dev/null "$BASE_URL/api/health" 2>/dev/null; then
  echo "header-scan: FAIL — target unreachable: $BASE_URL (is the dev server / site running?)" >&2
  exit 1
fi

echo "header-scan: scanning $BASE_URL"
echo

# --- 1. GET / — static page: _headers policy + meta CSP ------------------------

fetch / body
assert_status 200 'GET /'
expect_header strict-transport-security \
  'max-age=31536000; includesubdomains; preload' 'GET /'
expect_header x-content-type-options nosniff 'GET /'
expect_header referrer-policy strict-origin-when-cross-origin 'GET /'
expect_header content-security-policy "frame-ancestors 'none'" 'GET /'

# The CSP split (🔐H1): the _headers policy must constrain NOTHING but
# frame-ancestors — a script-src/style-src there would double-block the
# hydrated island together with the meta policy.
checks=$((checks + 1))
csp_header="$(header content-security-policy "$HEADERS")"
if printf '%s\n' "$csp_header" | grep -q 'script-src\|style-src'; then
  fail 'GET / — _headers CSP must not carry script-src/style-src (🔐H1 split), got: '"$csp_header"
else
  pass 'GET / — _headers CSP carries only frame-ancestors (🔐H1 split)'
fi

# Meta CSP (Astro security.csp — the single source of truth for script-src /
# style-src). Match case-insensitively but keep the original value: CSP hash
# sources are base64 and case-sensitive.
meta_csp="$(
  printf '%s\n' "$BODY" |
    { grep -io 'meta http-equiv="content-security-policy"[^>]*' || true; } |
    head -n 1 | sed -n 's/.*content="\([^"]*\)".*/\1/p'
)"
script_src="$(
  printf '%s\n' "$meta_csp" | tr ';' '\n' |
    sed -n 's/^[[:space:]]*script-src[[:space:]]\(.*\)$/\1/p'
)"
style_src="$(
  printf '%s\n' "$meta_csp" | tr ';' '\n' |
    sed -n 's/^[[:space:]]*style-src[[:space:]]\(.*\)$/\1/p'
)"

checks=$((checks + 1))
if [ -n "$meta_csp" ]; then
  pass 'GET / — meta CSP present (Astro security.csp)'
else
  fail 'GET / — meta CSP absent (expected <meta http-equiv="content-security-policy">)'
fi

checks=$((checks + 1))
if [ -n "$script_src" ]; then
  pass 'GET / — meta CSP has a script-src directive'
else
  fail 'GET / — meta CSP script-src directive missing'
fi

checks=$((checks + 1))
if printf '%s\n' "$script_src" | grep -qi "sha256-"; then
  pass 'GET / — script-src is hash-based (sha256 sources present)'
else
  fail 'GET / — script-src has no sha256 hash sources (not hash-based)'
fi

checks=$((checks + 1))
if printf '%s\n' "$script_src" | grep -q 'unsafe-inline\|unsafe-eval'; then
  fail "GET / — script-src must NOT carry unsafe-inline/unsafe-eval, got: $script_src"
else
  pass "GET / — script-src carries no 'unsafe-inline'/'unsafe-eval'"
fi

printf 'NOTE  GET / — style-src may legitimately carry unsafe-inline (🔐R2-N1): %s\n' \
  "${style_src:-<no style-src directive>}"

# --- 2. GET /api/health — Worker response: the in-route baseline --------------

fetch /api/health
assert_status 200 'GET /api/health'
expect_header x-frame-options deny 'GET /api/health'
expect_header content-security-policy "frame-ancestors 'none'" 'GET /api/health'
expect_header x-content-type-options nosniff 'GET /api/health'
expect_header referrer-policy no-referrer 'GET /api/health'
expect_header cache-control no-store 'GET /api/health'

# --- 3. GET /api/confirm?token=<64-hex> — interstitial baseline ----------------

# Fixed syntactically-valid test token (64 lowercase hex: the 16-char hex
# alphabet repeated four times), assembled at runtime from inert pieces so
# no secret-shaped literal appears in this file — the same convention as
# scripts/gitleaks-probe.sh (the repo's own gitleaks scan reads this
# script). GET is the NON-MUTATING interstitial (🔐H2): it renders the same
# page for any token and never touches the database — safe to probe with a
# constant.
CONFIRM_TEST_TOKEN="$(printf '0123456789abcdef%.0s' 1 2 3 4)"
fetch "/api/confirm?token=$CONFIRM_TEST_TOKEN"
assert_status 200 'GET /api/confirm (interstitial)'
expect_header x-frame-options deny 'GET /api/confirm (interstitial)'
expect_header content-security-policy "frame-ancestors 'none'" 'GET /api/confirm (interstitial)'
expect_header x-content-type-options nosniff 'GET /api/confirm (interstitial)'
expect_header referrer-policy no-referrer 'GET /api/confirm (interstitial)'
expect_header cache-control no-store 'GET /api/confirm (interstitial)'

# --- 4. Worker internals must not be served (⚙️R2-N3) ---------------------------

fetch /_worker.js/index.js
assert_status 404 'GET /_worker.js/index.js'

fetch /_routes.json
assert_status 404 'GET /_routes.json'

# --- summary -------------------------------------------------------------------

echo
printf 'header-scan: %d check(s): %d PASS, %d FAIL\n' \
  "$checks" "$((checks - failures))" "$failures"
if [ "$failures" -gt 0 ]; then
  echo "header-scan: FAIL — $failures assertion(s) failed against $BASE_URL" >&2
  exit 1
fi
echo 'header-scan: PASS — all header/CSP assertions green'
echo 'header-scan: online-scanner note (plan §10): once production DNS is live,'
echo 're-run against https://www.matchport.com.mx and optionally an external'
echo 'online header scanner (e.g. securityheaders.com) — local curl cannot see'
echo 'the edge TLS/HSTS behaviour over HTTPS.'
