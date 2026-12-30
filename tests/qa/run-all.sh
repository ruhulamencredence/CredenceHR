#!/usr/bin/env bash
# Runs the QA suites (docs/test-logs/2026-10-25/scripts) one after another,
# each against a brand-new empty database and a freshly started server, so
# no suite leans on what another left behind. Used by the "QA tests"
# workflow (.github/workflows/qa-tests.yml); runs the same on a laptop with
# a local MariaDB/MySQL:
#
#   DB_HOST=127.0.0.1 DB_USER=root DB_PASSWORD=... bash tests/qa/run-all.sh
#
# It DROPS and re-creates the database named mpr_tracker_db — never point it
# at a server holding real data.
#
# Needs: mysql client (logged in via ~/.my.cnf), Node >= 22, Playwright + Chromium (PLAYWRIGHT_FROM
# points at the folder that has it), pdftoppm (poppler-utils).
# Results: one JSON per suite and the server log in $QA_OUT.
# Suites: all of them, or only those named in $QA_SUITES (space separated).
set -u
cd "$(dirname "$0")/../.."
S=docs/test-logs/2026-10-25/scripts
export DB_NAME=mpr_tracker_db # the suites read the database by this name
export PORT=${PORT:-3100} BASE=${BASE:-http://localhost:${PORT:-3100}}
export ADMIN_NAME=${ADMIN_NAME:-System Admin} ADMIN_EMAIL=${ADMIN_EMAIL:-admin@credence.test} ADMIN_PASSWORD=${ADMIN_PASSWORD:-AdminPass123}
export JWT_SECRET=${JWT_SECRET:-qa-only-secret-not-for-production}
export MAIL_ENCRYPTION_KEY=${MAIL_ENCRYPTION_KEY:-0000000000000000000000000000000000000000000000000000000000000000}
export ESIGN_SEAL_KEY=${ESIGN_SEAL_KEY:-qa-only-seal-key}
export NODE_ENV=${NODE_ENV:-development}
QA_OUT=${QA_OUT:-qa-results}
mkdir -p "$QA_OUT"
# The suites call plain `mysql`: its login comes from ~/.my.cnf or the
# MYSQL_HOST / MYSQL_TCP_PORT / MYSQL_PWD variables (the workflow writes one).
mysql_() { mysql "$@"; }

SERVER_PID=""
stop_server() {
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null && wait "$SERVER_PID" 2>/dev/null
  SERVER_PID=""
  for _ in $(seq 1 20); do curl -s -o /dev/null "$BASE/" || break; sleep 0.5; done
}
trap stop_server EXIT
fresh() { # $1: extra server environment, e.g. "A=1 B=2"
  stop_server
  mysql_ -e "DROP DATABASE IF EXISTS $DB_NAME; CREATE DATABASE $DB_NAME CHARACTER SET utf8mb4"
  env ${1:-} ./node_modules/.bin/tsx server.ts >> "$QA_OUT/server.log" 2>&1 &
  SERVER_PID=$!
  # Ready once the workspace answers (tables made, company seeded).
  for _ in $(seq 1 120); do curl -sf -o /dev/null "$BASE/api/public/workspaces/credence" && break; sleep 1; done
  # The server makes the tables, the company and the Superadmin; the suites
  # also expect the usual departments.
  for _ in $(seq 1 30); do mysql_ -N "$DB_NAME" -e "SELECT 1 FROM departments LIMIT 0" >/dev/null 2>&1 && break; sleep 1; done
  mysql_ "$DB_NAME" -e "INSERT IGNORE INTO departments (id, name) VALUES (1,'Admin'),(2,'Finance'),(3,'HR'),(4,'MIS'),(5,'Transport')"
  # Every account here is new, so the first-sign-in welcome slides
  # (WelcomeSlidesRoutes.ts) would cover the page the browser suites click on.
  mysql_ "$DB_NAME" -e "UPDATE welcome_slides_settings SET enabled = 0 WHERE id = 1"
}

# The AI Assistant suite asks ~250 questions per account, far above the
# assistant's normal per-user rate limit; in Gemini mode the server talks to a
# stub the suite itself runs on 127.0.0.1:4599 (no real Google call).
AI_ENV="ASSISTANT_RATE_PER_MIN=5000 ASSISTANT_RATE_PER_HOUR=50000 ASSISTANT_GLOBAL_PER_MIN=50000"
A=docs/test-logs/2026-12-07/scripts

# name | needs a fresh server | command | extra server environment (optional)
SUITES=(
  "unit|1|ONB_TEST_BASE=$BASE ONB_TEST_ADMIN_EMAIL=$ADMIN_EMAIL ONB_TEST_ADMIN_PASSWORD=$ADMIN_PASSWORD npm run -s test:onboarding && ONB_TEST_BASE=$BASE ONB_TEST_ADMIN_EMAIL=$ADMIN_EMAIL ONB_TEST_ADMIN_PASSWORD=$ADMIN_PASSWORD npm run -s test:hr-linkage && npm run -s test:fingerprint && npm run -s test:apk"
  "bangla-excel|0|npx tsx $S/qa-bangla-excel.mts $QA_OUT/bangla-excel.json"
  "bangla-esign|0|npx tsx $S/qa-bangla-esign.mts $QA_OUT/esign-bangla.pdf"
  "concurrency|1|node $S/qa-concurrency.mjs $QA_OUT/concurrency.json"
  "companies|1|node $S/qa-companies.mjs $QA_OUT/companies.json"
  "group-hr|1|node $S/qa-group-hr.mjs $QA_OUT/group-hr.json"
  "dates|1|node $S/qa-dates.mjs $QA_OUT/dates.json"
  "month-reconcile|1|node $S/qa-month-reconcile.mjs $QA_OUT/month-reconcile"
  "supervisor-chain|1|node $S/supervisor-chain.mjs $QA_OUT/supervisor-chain.json"
  "e2e-forms|1|node $S/qa-e2e-forms.mjs $QA_OUT/e2e"
  "pickers|1|node $S/qa-e2e-pickers.mjs $QA_OUT/pickers"
  "bangla-pdf|1|node $S/qa-bangla-pdf.mjs $QA_OUT/bangla-pdf"
  "bigdata|1|N=${BIGDATA_N:-2000} node $S/qa-bigdata.mjs $QA_OUT/bigdata.json"
  "assistant-local|1|EXPECT_MODE=local node $A/assistant-phase3.cjs $QA_OUT/assistant-local.json|$AI_ENV GEMINI_API_KEYS="
  "assistant-gemini|1|EXPECT_MODE=gemini node $A/assistant-phase3.cjs $QA_OUT/assistant-gemini.json|$AI_ENV GEMINI_API_KEYS=test-key-1,test-key-2 GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:4599"
)

failed=()
for entry in "${SUITES[@]}"; do
  IFS='|' read -r name needs cmd srvenv <<< "$entry"
  if [ -n "${QA_SUITES:-}" ] && [[ " $QA_SUITES " != *" $name "* ]]; then continue; fi
  echo "::group::$name"
  [ "$needs" = 1 ] && fresh "$srvenv"
  out=$(NODE_OPTIONS="${NODE_OPTIONS:-} --import=$PWD/tests/qa/new-employee.mjs" bash -c "$cmd" 2>&1); code=$?
  echo "$out" > "$QA_OUT/$name.log"
  echo "$out" | grep -aE '^(PASS|FAIL|INFO|SUMMARY|# (pass|fail|skipped))|not ok' | tail -80
  # A suite fails on a non-zero exit, on "FAIL" lines or on a SUMMARY with failures.
  if [ $code -ne 0 ] || echo "$out" | grep -qE '^FAIL |"FAIL":[1-9]|# fail [1-9]'; then failed+=("$name"); echo "::error::$name failed"; fi
  echo "::endgroup::"
done
stop_server
if [ ${#failed[@]} -gt 0 ]; then echo "Failed suites: ${failed[*]}"; exit 1; fi
echo "All QA suites passed."
