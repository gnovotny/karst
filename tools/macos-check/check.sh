#!/usr/bin/env bash
# Verifies Karst on a real Mac: stages 1-2 of the macOS hosts design.
# Run from the repository root:  bash tools/macos-check/check.sh
# It runs pnpm install and build, the @karst/os port probe and tests, `pnpm release:local`
# (which REPLACES any global `karst`), then creates, starts, edits and restarts a project under
# $KARST_MAC_CHECK_DIR (default ~/karst-macos-check, deleted and recreated). It prints one
# PASS/FAIL line per step; send back the summary and the archive it names at the end.
set -u
ROOT=$(pwd)
DIR=${KARST_MAC_CHECK_DIR:-$HOME/karst-macos-check}
LOGS=$DIR/logs
rm -rf "$DIR" && mkdir -p "$LOGS"
FAILED=0
START_PID=""

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1${2:+: $2}"; FAILED=$((FAILED + 1)); }
step() { echo; echo "== $1"; }
# step_run <name> <log> <command...>: runs a command, PASS on exit 0.
step_run() {
  local name=$1 log=$2; shift 2
  if "$@" >"$LOGS/$log" 2>&1; then pass "$name"; else fail "$name" "exit $?, see logs/$log"; fi
}
# wait_for <file> <regex> <seconds>: 0 when the regex appears, 1 on timeout, 2 when a hold appears.
wait_for() {
  local deadline=$(($(date +%s) + $3))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    grep -Eq "$2" "$1" 2>/dev/null && return 0
    grep -Eq 'held (revision|at)|KST_[A-Z_]+_(BROKEN|FAILED|UNSUPPORTED)' "$1" 2>/dev/null && return 2
    if [ -n "$START_PID" ] && ! kill -0 "$START_PID" 2>/dev/null; then return 1; fi
    sleep 2
  done
  return 1
}
start_project() { # start_project <log>
  set -m
  (cd "$DIR/app" && exec pnpm start) >"$LOGS/$1" 2>&1 &
  START_PID=$!
  set +m
}
stop_project() {
  [ -z "$START_PID" ] && return
  kill -INT -- "-$START_PID" 2>/dev/null
  for _ in $(seq 1 30); do kill -0 "$START_PID" 2>/dev/null || break; sleep 1; done
  kill -KILL -- "-$START_PID" 2>/dev/null
  START_PID=""
}
trap stop_project EXIT

step "Host"
echo "macOS $(sw_vers -productVersion 2>/dev/null) $(uname -m); node $(node -v); pnpm $(pnpm -v); npm $(npm -v)"
[ "$(uname -s)" = Darwin ] && pass "host is macOS" || fail "host is macOS" "$(uname -s)"

step "Build"
step_run "pnpm install" install.log pnpm install --frozen-lockfile
step_run "pnpm build" build.log pnpm build

step "@karst/os ports on this Mac"
node --import tsx tools/macos-check/probe.mts 2>&1 | tee "$LOGS/probe.log" | grep -E '^(PASS|FAIL)'
[ "${PIPESTATUS[0]}" -eq 0 ] || FAILED=$((FAILED + 1))
step_run "os port tests" os-tests.log sh -c "cd packages/os && npx vitest run test/process-locks.test.ts test/process-facts.test.ts test/path-owned-directory.test.ts"

step "Release"
step_run "pnpm release:local" release.log pnpm release:local
echo "karst $(karst create --version 2>/dev/null)"

step "Create"
cd "$DIR"
karst create "My App" >"$LOGS/create-space.log" 2>&1
[ $? -eq 2 ] && pass "create refuses a path with a space" || fail "create refuses a path with a space" "see logs/create-space.log"
step_run "karst create app" create.log karst create app

step "Start"
start_project start.log
wait_for "$LOGS/start.log" 'serving revision 0|revision 0 serving' 300
case $? in
  0) pass "start serves revision 0" ;;
  2) fail "start serves revision 0" "held, see logs/start.log" ;;
  *) fail "start serves revision 0" "timeout or exit, see logs/start.log" ;;
esac
URL=$(grep -Eo 'http://(127\.0\.0\.1|localhost):[0-9]+/?' "$LOGS/start.log" | head -1)
CODE=$(curl -s -o "$LOGS/page.html" -w '%{http_code}' --max-time 60 "${URL:-http://127.0.0.1:3000/}")
[ "$CODE" = 200 ] && pass "page loads ($URL)" || fail "page loads" "HTTP $CODE"

step "Edit"
FILE=$(ls "$DIR/app/src/routes/index.tsx" 2>/dev/null || find "$DIR/app/src" -name '*.tsx' | head -1)
node -e 'const fs=require("fs");const f=process.argv[1];fs.writeFileSync(f,fs.readFileSync(f,"utf8").replace("min-h-screen","min-h-screen mac-check"))' "$FILE"
grep -q mac-check "$FILE" || echo "note: no min-h-screen in $FILE; the edit changed nothing"
wait_for "$LOGS/start.log" 'revision 1 (serving|accepted)' 180
case $? in
  0) pass "edit becomes revision 1" ;;
  2) fail "edit becomes revision 1" "held, see logs/start.log" ;;
  *) fail "edit becomes revision 1" "timeout, see logs/start.log" ;;
esac

step "Restart"
stop_project
start_project restart.log
wait_for "$LOGS/restart.log" 'serving revision 1|revision 1 serving' 300
case $? in
  0) pass "restart serves revision 1" ;;
  2) fail "restart serves revision 1" "held, see logs/restart.log" ;;
  *) fail "restart serves revision 1" "timeout or exit, see logs/restart.log" ;;
esac
stop_project

step "Summary"
cp -R "$DIR/app/.karst/logs" "$LOGS/project-logs" 2>/dev/null
tar -czf "$DIR/macos-check-logs.tgz" -C "$DIR" logs
cd "$ROOT"
if [ "$FAILED" -eq 0 ]; then echo "ALL PASSED"; else echo "$FAILED FAILED"; fi
echo "logs: $DIR/macos-check-logs.tgz"
exit $((FAILED > 0))
