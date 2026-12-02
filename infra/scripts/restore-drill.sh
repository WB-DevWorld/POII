#!/usr/bin/env bash
# Local restore drill (#16, docs/runbooks/backup-and-restore-drill.md). Needs TEST_DATABASE_URL (a role that may
# create databases), Node and installed dependencies. Steps:
#   1. fresh database poii_drill_<random>_src, migrated; API started on a random port
#   2. the three public fixtures loaded through that API with a small decision history (confirm, reject, supersede)
#   3. a backup taken with the backup runner (backup-cli) into a temporary local directory: a poii.backup v2 file
#      (gzip-compressed lines) encrypted with age to a TEST key pair made for this run (ADR-0015 §8), and latest.json
#   4. another empty database poii_drill_<random>_dst, migrated; a second API started on a random port
#   5. the file named by latest.json decrypted in a stream with the TEST private key, given on standard input as the
#      owner gives theirs at that moment, then checked on its own (size, SHA-256, every line against its trailer), sent
#      through the resumable upload API and restored by the restore job; counts checked against the manifest (and
#      counted again in the database); a known record resolves to its exact span; /health/ready reports ready
#   6. both databases dropped, elapsed time printed. Any mismatch exits non-zero.
# The TEST key pair lives only in this shell's memory: the private key is never written to disk, logged or committed.
# POII_DRILL_ENCRYPT=0 runs the drill without encryption.
set -euo pipefail

: "${TEST_DATABASE_URL:?TEST_DATABASE_URL is required (a PostgreSQL role allowed to create databases)}"
# Milliseconds since the epoch: bash 5's EPOCHREALTIME when present (decimal point or comma), else Node.
now_ms() {
  if [ -n "${EPOCHREALTIME:-}" ]; then
    local t=${EPOCHREALTIME/[.,]/}
    echo $(( 10#$t / 1000 ))
  else
    node -e 'process.stdout.write(String(Date.now()))'
  fi
}
started_ms=$(now_ms)
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
api_dir="$root/apps/api"
work=$(mktemp -d "${TMPDIR:-/tmp}/poii-drill.XXXXXX")
suffix=$(node -e "process.stdout.write(require('node:crypto').randomBytes(5).toString('hex'))")
src_db="poii_drill_${suffix}_src"
dst_db="poii_drill_${suffix}_dst"
pids=()

step() { printf '[drill %6ss] %s\n' "$(( ($(now_ms) - started_ms) / 1000 ))" "$*"; }
tool() { (cd "$api_dir" && node --import tsx src/ops/drill.ts "$@"); }

cleanup() {
  local status=$?
  set +e
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; done
  if [ "$status" -ne 0 ]; then
    for log in "$work"/api-*.log; do
      [ -f "$log" ] && { echo "--- last lines of $(basename "$log")"; tail -n 30 "$log"; }
    done
  fi
  if ! tool drop-db "$src_db" "$dst_db"; then
    echo "ERROR: could not drop $src_db / $dst_db; drop them by hand"
    [ "$status" -eq 0 ] && status=1
  fi
  rm -rf "$work"
  local elapsed_ms=$(( $(now_ms) - started_ms ))
  if [ "$status" -eq 0 ]; then
    echo "RESTORE DRILL PASSED in $((elapsed_ms / 1000)).$(printf '%03d' $((elapsed_ms % 1000))) s"
  else
    echo "RESTORE DRILL FAILED (exit $status) after $((elapsed_ms / 1000)).$(printf '%03d' $((elapsed_ms % 1000))) s"
  fi
  exit "$status"
}
trap cleanup EXIT

migrate() { (cd "$api_dir" && DATABASE_URL="$1" node --import tsx src/migrate.ts); }

# start_api <name> <database url> <port> <storage dir>
start_api() {
  mkdir -p "$4"
  (
    cd "$api_dir"
    export DATABASE_URL="$2" PORT="$3" POII_STORAGE_LOCAL_DIR="$4" GIT_SHA="drill" POII_AI_ENABLED="false" \
      POII_IDENTITY_ADAPTER="local-owner" WEB_BASE_URL="http://localhost:3000"
    exec node --import tsx src/main.ts
  ) >"$work/api-$1.log" 2>&1 &
  pids+=("$!")
  tool wait-ready "http://127.0.0.1:$3" 90
}

step "creating $src_db"
src_url=$(tool create-db "$src_db")
migrate "$src_url" >/dev/null
src_port=$(tool free-port)
start_api src "$src_url" "$src_port" "$work/storage-src"
step "source API ready on port $src_port; loading fixtures"
tool seed "http://127.0.0.1:$src_port" "$root/fixtures" "$work/state.json"

# A TEST key pair for this run only (ADR-0015 §8: CI uses a test key pair). Kept in a shell variable, never exported,
# never written to disk; the runner gets only the public key, as the server does.
test_identity=""
test_recipient=""
if [ "${POII_DRILL_ENCRYPT:-1}" != 0 ]; then
  test_identity=$(tool test-keypair)
  test_recipient=$(printf '%s\n' "$test_identity" | sed -n 's/^# public key: //p')
  [ -n "$test_recipient" ] || { echo "the drill could not make its test key pair"; exit 1; }
fi

step "taking a backup with the backup runner${test_recipient:+ (encrypted with age to the test key)}"
(
  cd "$api_dir"
  DATABASE_URL="$src_url" POII_STORAGE_LOCAL_DIR="$work/storage-src" POII_BACKUP_TARGET=local \
    POII_BACKUP_LOCAL_DIR="$work/backups" POII_BACKUP_KEEP=30 WEB_BASE_URL="http://localhost:3000" \
    POII_BACKUP_AGE_RECIPIENTS="$test_recipient" node --import tsx src/backup-cli.ts
) >"$work/backup.log"
grep -q '"status":"succeeded"' "$work/backup.log" || { cat "$work/backup.log"; exit 1; }
step "backup written: $(ls "$work/backups" | tr '\n' ' ')"

step "creating $dst_db (empty) and starting a second API"
dst_url=$(tool create-db "$dst_db")
migrate "$dst_url" >/dev/null
dst_port=$(tool free-port)
start_api dst "$dst_url" "$dst_port" "$work/storage-dst"
step "restoring into the empty install on port $dst_port and verifying"
if [ -n "$test_identity" ]; then
  # The private key goes in on standard input at this moment, as the owner gives theirs in a real drill.
  printf '%s\n' "$test_identity" | tool verify "http://127.0.0.1:$dst_port" "$work/backups" "$work/state.json" "$dst_url" --identity-stdin
else
  tool verify "http://127.0.0.1:$dst_port" "$work/backups" "$work/state.json" "$dst_url"
fi
