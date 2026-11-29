#!/usr/bin/env bash
# dns-verify.sh — PR-9 (LP-5b): DNS / email-domain verification tool for LP-4
# (plan §9 step 6 + §10 PR-9). This is the LP-4 verification tool, NOT a CI
# gate: it is intentionally not wired into ci.yml, because until Daniel
# executes LP-4 every check below is expected to FAIL.
#
# Usage:
#   bash scripts/dns-verify.sh            # checks live public DNS (DoH)
#
# Method: DNS-over-HTTPS via dns.google (independent of the local resolver),
# exactly the plan's §9 step-6 queries, with assertions on the answers:
#
#   0.  NS delegation      — matchport.com.mx must be delegated to Cloudflare
#                            nameservers (the LP-4 completion marker).
#   1.  MX                 — mail exchangers resolve FROM the Cloudflare zone.
#   2.  SPF TXT            — a "v=spf1 …" record at the apex (include chain
#                            compared by Daniel against the pre-switch zone
#                            export — the export, not this script, is the
#                            content authority).
#   3.  _dmarc TXT         — v=DMARC1 with p=quarantine and a rua=mailto:…
#   4.  CAA (⚙️M2)         — issue permits for CF Universal SSL's CA set:
#                            letsencrypt.org, pki.goog, ssl.com, sectigo.com.
#   5.  autodiscover CNAME — present (M365 connectivity).
#   6.  Resend SPF         — notificaciones.matchport.com.mx TXT
#                            "v=spf1 include:_spf.resend.com ~all".
#   7.  Resend DKIM        — resend._domainkey.notificaciones… TXT or CNAME.
#   8.  external-rua authz — notificaciones.matchport.com.mx._report._dmarc.
#                            matchport.mx TXT "v=DMARC1" (🔐M5/⚙️M1 — without
#                            it, receivers discard the subdomain's DMARC
#                            aggregate reports).
#
# Why the root-zone checks (1–5) are anchored on the NS check: before the
# nameserver switch, DoH resolves records from the OLD GoDaddy zone — a
# resolving MX/SPF/DMARC there proves nothing about the Cloudflare copy, and
# would be exactly the false positive this verification must not produce. The
# subdomain + external-rua records never existed at GoDaddy, so their mere
# resolution already proves the new zone.
#
# Expected today (pre-LP-4): every check FAILs; the script still runs cleanly
# and exits non-zero with the summary. After LP-4 (and Resend setup), all
# checks must PASS before the LP-5 gate (docs/lp5-readiness-checklist.md).

set -euo pipefail

DOH='https://dns.google/resolve'
ZONE='matchport.com.mx'
RESEND_SUB="notificaciones.$ZONE"
DKIM="resend._domainkey.$RESEND_SUB"
EXTERNAL_RUA="${RESEND_SUB}._report._dmarc.matchport.mx"

for tool in curl jq; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "dns-verify: FAIL — $tool is required but not on PATH" >&2
    exit 1
  }
done

failures=0
total=0

pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; failures=$((failures + 1)); }

# doh NAME TYPE — prints one answer data value per line (TXT values with the
# surrounding quotes stripped); prints nothing on NXDOMAIN / no answer / a
# transport failure (a network-down run must still "run cleanly").
doh() {
  local out
  out="$(curl -sS --max-time 20 "$DOH?name=$1&type=$2" 2>/dev/null || true)"
  [ -n "$out" ] || return 0
  printf '%s' "$out" | jq -r '
    if .Status == 0 then
      (.Answer // [] | map(.data | ltrimstr("\"") | rtrimstr("\""))[])
    else
      empty
    end' 2>/dev/null || true
}

# answers_contain ANSWERS PATTERN — case-insensitive substring match.
answers_contain() {
  printf '%s\n' "$1" | grep -qi "$2"
}

short() {
  # First few answer lines for FAIL context, or a placeholder when empty.
  [ -n "$1" ] || { printf '<no answer>'; return; }
  printf '%s\n' "$1" | head -n 3 | paste -sd';' -
}

echo "dns-verify: querying public DNS over HTTPS (dns.google) for $ZONE"
echo

# --- 0. NS delegation — the LP-4 completion marker -----------------------------

ns_answers="$(doh "$ZONE" NS)"
on_cloudflare=0
if answers_contain "$ns_answers" 'ns\.cloudflare\.com'; then
  on_cloudflare=1
fi
total=$((total + 1))
if [ "$on_cloudflare" -eq 1 ]; then
  pass "NS — $ZONE delegated to Cloudflare ($(short "$ns_answers"))"
else
  fail "NS — $ZONE is NOT delegated to Cloudflare (observed: $(short "$ns_answers")) — the LP-4 nameserver move has not happened"
fi

# Root-zone checks that resolve pre-switch from the OLD GoDaddy zone are
# FAILs by design until the delegation is Cloudflare's (see header comment).
if [ "$on_cloudflare" -eq 1 ]; then
  zone_reason='records missing from the Cloudflare zone — re-create them (plan §9 steps 2–3)'
else
  zone_reason='answers still come from the old GoDaddy zone — they prove nothing about the Cloudflare copy'
fi

# --- 1. MX -----------------------------------------------------------------------

mx_answers="$(doh "$ZONE" MX)"
total=$((total + 1))
if [ "$on_cloudflare" -eq 1 ] && [ -n "$mx_answers" ]; then
  pass "MX — mail exchangers resolve from the Cloudflare zone ($(short "$mx_answers")) — compare against the pre-switch export"
else
  fail "MX — no MX from the Cloudflare zone ($zone_reason; observed: $(short "$mx_answers"))"
fi

# --- 2. SPF (apex TXT) ------------------------------------------------------------

spf_answers="$(doh "$ZONE" TXT | grep -i '^v=spf1' || true)"
total=$((total + 1))
if [ "$on_cloudflare" -eq 1 ] && [ -n "$spf_answers" ]; then
  pass "SPF — apex v=spf1 record resolves from the Cloudflare zone ($spf_answers) — compare the include chain against the export"
else
  fail "SPF — no apex v=spf1 record from the Cloudflare zone ($zone_reason; observed: $(short "$spf_answers"))"
fi

# --- 3. _dmarc --------------------------------------------------------------------

dmarc_answers="$(doh "_dmarc.$ZONE" TXT | grep -i '^v=DMARC1' || true)"
total=$((total + 1))
if [ "$on_cloudflare" -eq 1 ] && answers_contain "$dmarc_answers" 'p=quarantine' &&
  answers_contain "$dmarc_answers" 'rua=mailto:'; then
  pass "DMARC — _dmarc TXT v=DMARC1, p=quarantine, rua present ($dmarc_answers)"
else
  fail "DMARC — _dmarc TXT missing or not v=DMARC1/p=quarantine/rua ($zone_reason; observed: $(short "$dmarc_answers"))"
fi

# --- 4. CAA permits CF Universal SSL's CA set (⚙️M2) -------------------------------

caa_answers="$(doh "$ZONE" CAA)"
total=$((total + 1))
caa_missing=''
for ca in letsencrypt.org pki.goog ssl.com sectigo.com; do
  if ! printf '%s\n' "$caa_answers" | grep -qi "issue.*$ca"; then
    caa_missing="$caa_missing $ca"
  fi
done
if [ "$on_cloudflare" -eq 1 ] && [ -z "$caa_missing" ]; then
  pass "CAA — CF Universal SSL CA set permitted ($(short "$caa_answers"))"
else
  fail "CAA — missing issue permits for:${caa_missing:- all} ($zone_reason; observed: $(short "$caa_answers")) — cert issuance fails without them (⚙️M2)"
fi

# --- 5. autodiscover ----------------------------------------------------------------

autodiscover_answers="$(doh "autodiscover.$ZONE" CNAME)"
total=$((total + 1))
if [ "$on_cloudflare" -eq 1 ] && [ -n "$autodiscover_answers" ]; then
  pass "autodiscover — CNAME resolves from the Cloudflare zone ($autodiscover_answers)"
else
  fail "autodiscover — no CNAME from the Cloudflare zone ($zone_reason; observed: $(short "$autodiscover_answers"))"
fi

# --- 6. Resend subdomain SPF --------------------------------------------------------

resend_spf="$(doh "$RESEND_SUB" TXT | grep -i '^v=spf1' || true)"
total=$((total + 1))
if printf '%s' "$resend_spf" | grep -qi '^v=spf1 include:_spf\.resend\.com ~all$'; then
  pass "Resend SPF — $RESEND_SUB TXT 'v=spf1 include:_spf.resend.com ~all'"
else
  fail "Resend SPF — $RESEND_SUB TXT must be 'v=spf1 include:_spf.resend.com ~all' (observed: $(short "$resend_spf")) — add it with the Resend domain in the Cloudflare zone (plan §9 step 5)"
fi

# --- 7. Resend DKIM ------------------------------------------------------------------

dkim_answers="$(doh "$DKIM" TXT)"
if [ -z "$dkim_answers" ]; then
  dkim_answers="$(doh "$DKIM" CNAME)"
fi
total=$((total + 1))
if [ -n "$dkim_answers" ]; then
  pass "Resend DKIM — $DKIM TXT/CNAME present ($(short "$dkim_answers"))"
else
  fail "Resend DKIM — no TXT/CNAME at $DKIM (observed: <no answer>) — copy the record Resend shows for the sending domain"
fi

# --- 8. External-rua DMARC authorization (🔐M5/⚙️M1) -----------------------------------

rua_auth="$(doh "$EXTERNAL_RUA" TXT | grep -i '^v=DMARC1' || true)"
total=$((total + 1))
if [ -n "$rua_auth" ]; then
  pass "external-rua — $EXTERNAL_RUA TXT 'v=DMARC1' (aggregate reports authorized)"
else
  fail "external-rua — no 'v=DMARC1' TXT at $EXTERNAL_RUA (observed: $(short "$rua_auth")) — publish it on the matchport.mx zone or the subdomain's DMARC reports are discarded (RFC 7489 §7.1)"
fi

# --- summary ---------------------------------------------------------------------------

echo
printf 'dns-verify: %d check(s): %d PASS, %d FAIL\n' \
  "$total" "$((total - failures))" "$failures"
if [ "$failures" -gt 0 ]; then
  if [ "$on_cloudflare" -ne 1 ]; then
    echo 'dns-verify: summary — DNS has NOT moved to Cloudflare yet (LP-4 is pending,' >&2
    echo 'Daniel executes it). Pre-LP-4 failures here are EXPECTED, not incidents:' >&2
    echo 'root-zone records still resolve from the old GoDaddy zone; the Resend' >&2
    echo 'subdomain + external-rua records do not exist yet. Re-run after LP-4.' >&2
  else
    echo "dns-verify: FAIL — $failures check(s) failed with the zone already on Cloudflare — fix the records above before the LP-5 gate" >&2
  fi
  exit 1
fi
echo 'dns-verify: PASS — LP-4 DNS/email verification complete (still compare MX/SPF/DKIM against the pre-switch export)'
