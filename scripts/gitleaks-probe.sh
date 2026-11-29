#!/usr/bin/env bash
# gitleaks-probe.sh — repeatable efficacy probe for the gitleaks gate (SFN-12).
#
# Answers one question: does the secret gate actually detect? It feeds
# synthetic samples of every secret shape the project cares about to the same
# sha256-pinned gitleaks image CI uses, mounted with the repo's
# .gitleaks.toml, and asserts that:
#   - the custom rules catch their shapes (resend-api-key — including the
#     underscore shapes widened in SFN-11 —, email-hash-salt,
#     neon-postgres-dsn);
#   - the DEFAULT rules inherited via [extend] useDefault = true are active
#     (aws-access-token, github-pat);
#   - the two Cloudflare-documented Turnstile test constants (public values
#     from the Turnstile docs, not secrets) produce ZERO findings.
#
# Every sample below is assembled at runtime by shell concatenation of inert
# pieces: no literal secret-shaped string ever appears in this file, so the
# repo's own gitleaks scan (which reads this script) stays clean.
#
# CI scans git history with the same pinned image in git mode (fetch-depth 0);
# this probe complements it in working-tree mode (--no-git) against the
# mounted repo config.

set -euo pipefail

# Same digest as .github/workflows/ci.yml (gitleaks v8.30.1).
GITLEAKS_IMAGE='zricethezav/gitleaks@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f'

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

for tool in docker node; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "gitleaks-probe: FAIL — $tool is required but not on PATH" >&2
    exit 1
  }
done
if [ ! -f "$REPO_ROOT/.gitleaks.toml" ]; then
  echo "gitleaks-probe: FAIL — $REPO_ROOT/.gitleaks.toml not found" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

# --- synthetic samples (inert pieces only; assembled at runtime) -------------

# Resend key WITH an underscore (SFN-11 shape; custom resend-api-key rule).
# 33 chars after "re_" — above the rule's 24-char floor, which sits at
# real-key length (appsec round-2 L1 closure: real Resend keys are well over
# 24 chars after "re_", so the probe must prove the floor catches them).
resend_value="$(printf 're_%s_%s' 'aB12Cd34eF56Gh78' 'iJ9kLm23nO4pq56R')"
printf 'RESEND_API_KEY=%s\n' "$resend_value" >"$WORK_DIR/01-resend.txt"

# HMAC salt for consent_evidence.email_sha256 (custom email-hash-salt rule;
# the rule regex wants 16+ chars of [A-Za-z0-9+/=] after the name).
salt_value="$(printf '%s%s' '9fKq2Zx7Rm4Tv8Wy' 'Ab3Cd4EfGh5Jk8Lm')"
printf 'EMAIL_HASH_SALT=%s\n' "$salt_value" >"$WORK_DIR/02-salt.txt"

# Neon connection string on *.neon.tech (custom neon-postgres-dsn rule).
neon_value="$(printf '%s%s%s' 'postgre' 'sql://u7k2m9:p9w3x8q2@ep-yellow-mist-482191.eu-central-1.aws' '.neon.tech/neondb?sslmode=require')"
printf '%s\n' "$neon_value" >"$WORK_DIR/03-neon.txt"

# AWS access key id (DEFAULT aws-access-token rule — proves useDefault is on).
# v8.30.1's default regex is AKIA followed by 16 chars of [A-Z2-7]: digits
# 0, 1, 8 and 9 fall outside the class, so the tail pieces below avoid them.
aws_value="$(printf 'AKIA%s%s' 'BXQ7LM4T' 'C5VW2YNP')"
printf '%s\n' "$aws_value" >"$WORK_DIR/04-aws.txt"

# GitHub PAT (DEFAULT github-pat rule — proves useDefault is on).
github_value="$(printf 'ghp_%s%s%s' 'Ab1cD3eF5gH7' 'iJ9kLm2nO4pq' 'Q6rS8tU0vW2y')"
printf '%s\n' "$github_value" >"$WORK_DIR/05-github.txt"

# Cloudflare's documented public Turnstile test constants (site key + the
# "always passes" secret) — public test values from the Turnstile docs, not
# secrets: they must produce ZERO findings.
turnstile_site="$(printf '1x%s%s' '00000000000000000000' 'AA')"
turnstile_secret="$(printf '1x%s%s' '0000000000000000000000000000000' 'AA')"
printf '%s\n%s\n' "$turnstile_site" "$turnstile_secret" >"$WORK_DIR/06-turnstile.txt"

# --- shape self-checks (guard against piece typos) ---------------------------

shape_fail() {
  echo "gitleaks-probe: FAIL — assembled $1 does not match its expected shape" >&2
  exit 1
}
# Resend sample: 36 chars total = "re_" + 33 (>= the rule's 24-char floor).
[[ ${#resend_value} -eq 36 && "$resend_value" == re_* && "$resend_value" =~ ^re_[A-Za-z0-9_]{24,}$ ]] || shape_fail 'resend sample'
[[ ${#salt_value} -eq 32 && "$salt_value" =~ ^[A-Za-z0-9]{32}$ ]] || shape_fail 'salt sample'
[[ "$neon_value" == postgresql* && "$neon_value" == *".neon.tech"* ]] || shape_fail 'neon sample'
[[ "$aws_value" =~ ^AKIA[A-Z2-7]{16}$ ]] || shape_fail 'aws sample'
[[ "$github_value" =~ ^ghp_[0-9a-zA-Z]{36}$ ]] || shape_fail 'github sample'
[[ ${#turnstile_site} -eq 24 && ${#turnstile_secret} -eq 35 ]] || shape_fail 'turnstile sample'

# --- run the pinned image over the samples (working-tree mode) ----------------

echo "gitleaks-probe: work dir: $WORK_DIR"
echo "gitleaks-probe: pinned image: $GITLEAKS_IMAGE"

set +e
docker run --rm \
  -v "$WORK_DIR:/probe" \
  -v "$PWD/.gitleaks.toml:/cfg/.gitleaks.toml" \
  "$GITLEAKS_IMAGE" \
  detect --source=/probe --no-git --config=/cfg/.gitleaks.toml \
  --redact --verbose --report-path=/probe/report.json \
  >"$WORK_DIR/gitleaks.log" 2>&1
gitleaks_exit=$?
set -e

if [ "$gitleaks_exit" -ne 0 ] && [ "$gitleaks_exit" -ne 1 ]; then
  echo "gitleaks-probe: FAIL — docker/gitleaks exited $gitleaks_exit" >&2
  cat "$WORK_DIR/gitleaks.log" >&2
  exit 1
fi
if [ ! -f "$WORK_DIR/report.json" ]; then
  echo "gitleaks-probe: FAIL — gitleaks produced no report.json" >&2
  cat "$WORK_DIR/gitleaks.log" >&2
  exit 1
fi
echo "gitleaks-probe: gitleaks exit $gitleaks_exit (1 = leaks found, as expected)"

# --- assertions: every positive shape caught, Turnstile not flagged ----------

node_exit=0
PROBE_REPORT="$WORK_DIR/report.json" node <<'NODE' || node_exit=$?
'use strict';
const fs = require('fs');
const findings = JSON.parse(fs.readFileSync(process.env.PROBE_REPORT, 'utf8'));

const expected = [
  ['01-resend.txt', 'resend-api-key',    'Resend key with underscore (SFN-11; custom rule)'],
  ['02-salt.txt',   'email-hash-salt',   'EMAIL_HASH_SALT value (custom rule)'],
  ['03-neon.txt',   'neon-postgres-dsn', 'Neon DSN on *.neon.tech (custom rule)'],
  ['04-aws.txt',    'aws-access-token',  'AWS access key id (default rule — useDefault active)'],
  ['05-github.txt', 'github-pat',        'GitHub PAT (default rule — useDefault active)'],
];

let failures = 0;
for (const [file, rule, label] of expected) {
  const caught = findings.some((f) => String(f.File).endsWith(file) && f.RuleID === rule);
  if (caught) console.log(`PASS  ${file}  ${rule}  ${label}`);
  else { failures += 1; console.log(`FAIL  ${file}  ${rule}  ${label}`); }
}

const turnstile = findings.filter((f) => String(f.File).endsWith('06-turnstile.txt'));
if (turnstile.length === 0) {
  console.log('PASS  06-turnstile.txt  (no findings)  Cloudflare Turnstile public test constants stay unflagged');
} else {
  failures += 1;
  console.log(`FAIL  06-turnstile.txt  unexpected finding(s): ${turnstile.map((f) => f.RuleID).join(', ')}`);
}

console.log(`gitleaks-probe: ${findings.length} finding(s) in report`);
process.exit(failures === 0 ? 0 : 1);
NODE

echo
if [ "$node_exit" -eq 0 ] && [ "$gitleaks_exit" -eq 1 ]; then
  echo 'gitleaks-probe: PASS — custom rules and default rules (useDefault) all detected their shapes'
  exit 0
fi
echo 'gitleaks-probe: FAIL — see the shape summary above' >&2
exit 1
