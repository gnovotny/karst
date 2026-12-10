#!/usr/bin/env bash
# invoke-codex.sh — Codex CLI as a Claude Code subagent worker + job registry.
#
# Commands:
#   run|consult|review|implement   start a job (foreground or --background)
#   list | status [id] | result [id] | cancel [id] | wait [id] | tail [id]
#   reconcile                      mark dead "running" jobs failed
#
# Job state lives under ~/.codex/jobs/ (never in the repo).
set -euo pipefail

CODEX_BIN="${CODEX_BIN:-codex}"
JOBS_ROOT="${CODEX_JOBS_ROOT:-$HOME/.codex/jobs}"
MODE=""
FLAVOR="standard"
LENS="code"
SCOPE=""
BASE="origin/main"
MODEL=""
EFFORT=""
TIMEOUT_MS="${CODEX_TIMEOUT_MS:-1800000}"
CWD=""
PROMPT=""
PROMPT_FILE=""
OUT_FORMAT="json"
WEB="auto"
ALWAYS_APPROVE=0
SANDBOX=""          # explicit -s override; empty = per-mode default
BACKGROUND=0
STREAMING=0
FOLLOW=0
HERDR_MODE="auto"   # auto | on | off
NO_SETSID=0         # internal: keep codex on the pane tty so herdr detects it
ATTACH_JOB=""       # internal: reuse an already-minted job dir
BRIEF=""
LABEL=""
PROBE_JOB_ID=""     # set by `run` before build_body; namespaces probe filenames
STALL_MS="${CODEX_STALL_MS:-300000}"   # 5m no log growth while pid alive → stalled hint
EXTRA_FILES=()
CMD=""
JOB_ID_ARG=""
LIMIT=20

usage() {
  cat <<'EOF'
Usage:
  invoke-codex.sh run --mode <consult|review|implement> [options] -- <prompt>
  invoke-codex.sh <consult|review|implement> [options] -- <prompt>   # shorthand
  invoke-codex.sh list [--cwd DIR] [--state STATE] [-n N]
  invoke-codex.sh status [job-id] [--cwd DIR]
  invoke-codex.sh result [job-id]
  invoke-codex.sh cancel [job-id]
  invoke-codex.sh wait [job-id] [--timeout-ms N]
  invoke-codex.sh tail [job-id] [-f]
  invoke-codex.sh reconcile [--cwd DIR]

Run options:
  --mode MODE              consult | review | implement
  --flavor F               review: standard | adversarial (default: standard)
  --lens L                 review: code | design | plan (default: code)
  --scope S                review: working-tree | branch
  --base REF               branch base (default: origin/main)
  --file PATH              attach file (repeatable; consult/review)
  --brief TEXT             one-line summary for the job ledger
  --label TEXT             short label (defaults from brief/mode)
  --model ID               codex exec -m
  --effort LEVEL           model reasoning effort (minimal|low|medium|high)
  --timeout-ms N           wall-clock timeout (default: 1800000)
  --cwd DIR                working directory (default: pwd)
  --output-format FMT      plain | json | streaming-json (default: json;
                           json and streaming-json both map to codex --json JSONL)
  --streaming              shorthand: --output-format streaming-json
  --follow                 outside herdr: decode agent messages to stdout live;
                           inside herdr: place in a pane and wait for completion
  --herdr / --no-herdr     run the job in its own herdr pane so it shows up as a
                           live 'codex' agent (default whenever HERDR_ENV=1;
                           --no-herdr is the explicit opt-out)
  --web on|off|auto        consult default on; review default off
  --always-approve         grant the worker write + command execution in ANY mode,
                           via --dangerously-bypass-approvals-and-sandbox (which
                           `codex exec` also accepts, undocumented, as --yolo).
                           implement: as before (default sandbox otherwise:
                           workspace-write).
                           consult/review: replaces the read-only sandbox so the
                           worker can WRITE PROBE FILES AND RUN THEM. Probe rules
                           (probe-<job-id>-* names, never touch a file it did not
                           create, clean up, report executed evidence) are pinned
                           into the prompt. Omit it for a reasoning-only worker.
  --sandbox MODE           explicit codex -s override for any mode:
                           read-only | workspace-write | danger-full-access.
                           Wins over --always-approve. workspace-write buys
                           confinement at the cost of probes that need the network
                           or host-level imports — those die on the sandbox, not on
                           the defect.
  --prompt-file PATH
  --background             return immediately; inside herdr the job still gets
                           a pane (start a separate 'wait' follower for completion)
  --stall-ms N             status heuristic: no log growth (default: 300000)

Job registry: $CODEX_JOBS_ROOT (default ~/.codex/jobs). Never written into the repo.

Exit codes (run, foreground):
  0 ok · 1 usage · 2 codex failed · 124 timeout · 130 cancelled
EOF
}

die() { echo "invoke-codex: $*" >&2; exit 1; }
log() { echo "invoke-codex: $*" >&2; }
warn() { echo "invoke-codex: $*" >&2; }

# Absolute path to this script, so a herdr pane can re-invoke it from any cwd.
SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}" 2>/dev/null || echo "${BASH_SOURCE[0]}")"

need_codex() {
  command -v "$CODEX_BIN" >/dev/null 2>&1 || die "codex CLI not on PATH ($CODEX_BIN). Install the Codex CLI; run: codex login"
}

abs_cwd() {
  local d="${1:-.}"
  (cd "$d" && pwd -P) 2>/dev/null || die "cannot resolve cwd: $d"
}

job_dir() { echo "$JOBS_ROOT/$1"; }

now_iso() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }

gen_job_id() {
  if command -v uuidgen >/dev/null 2>&1; then
    echo "j-$(uuidgen | tr '[:upper:]' '[:lower:]')"
  else
    echo "j-$(date +%s)-$RANDOM$RANDOM"
  fi
}

ensure_jobs_root() {
  mkdir -p "$JOBS_ROOT"
}

# --- JSON helpers (no jq required for write; jq optional for pretty) ---
json_escape() {
  # Escape a string for JSON
  python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()), end="")' <<<"$1"
}

write_meta() {
  # write_meta <job_id> <python-dict-update-as-json-object-fields...>
  # Simpler: write_meta_file via python
  local jid="$1"
  shift
  local dir
  dir="$(job_dir "$jid")"
  META_PATH="$dir/meta.json" python3 - "$@" <<'PY'
import json, os, sys
path = os.environ["META_PATH"]
meta = {}
if os.path.isfile(path):
    with open(path) as f:
        meta = json.load(f)
# argv: key value key value ...
args = sys.argv[1:]
i = 0
while i < len(args):
    k, v = args[i], args[i+1]
    i += 2
    if v == "__true__":
        meta[k] = True
    elif v == "__false__":
        meta[k] = False
    elif v.isdigit() or (v.startswith("-") and v[1:].isdigit()):
        meta[k] = int(v)
    elif v in ("null", "__null__"):
        meta[k] = None
    else:
        try:
            if v.startswith("{") or v.startswith("["):
                meta[k] = json.loads(v)
            else:
                meta[k] = v
        except Exception:
            meta[k] = v
meta["updated_at"] = __import__("datetime").datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
tmp = f"{path}.tmp.{os.getpid()}"
with open(tmp, "w") as f:
    json.dump(meta, f, indent=2, sort_keys=True)
    f.write("\n")
os.replace(tmp, path)
PY
}

read_meta_field() {
  local jid="$1" field="$2"
  python3 - "$JOBS_ROOT/$jid/meta.json" "$field" <<'PY'
import json,sys
p, field = sys.argv[1], sys.argv[2]
try:
    with open(p) as f:
        m = json.load(f)
    v = m.get(field, "")
    if v is None:
        print("")
    elif isinstance(v, bool):
        print("true" if v else "false")
    else:
        print(v)
except Exception:
    sys.exit(1)
PY
}

pid_alive() {
  local pid="${1:-}"
  [[ -n "$pid" && "$pid" != "null" ]] || return 1
  kill -0 "$pid" 2>/dev/null
}

# Kill a pid and its descendants without touching unrelated processes that share
# a pane process group. Setsid jobs have pgid == pid and can use a group signal;
# pane jobs do not, so recurse through the process tree instead.
process_tree_pids() {
  local pid="$1" child
  [[ -n "$pid" ]] || return 0
  while read -r child; do
    [[ -n "$child" ]] || continue
    process_tree_pids "$child"
  done < <(ps -eo pid=,ppid= | awk -v parent="$pid" '$2 == parent { print $1 }')
  printf '%s\n' "$pid"
}

kill_process_tree() {
  local pid="$1" sig="${2:-TERM}" target
  [[ -n "$pid" ]] || return 0
  while read -r target; do
    [[ -n "$target" ]] || continue
    kill -"$sig" "$target" 2>/dev/null || true
  done < <(process_tree_pids "$pid")
}

kill_job_tree() {
  local pid="$1" sig="${2:-TERM}" pgid="${3:-$1}"
  [[ -n "$pid" ]] || return 0
  if [[ -n "$pgid" && "$pgid" != "null" && "$pgid" == "$pid" ]] \
      && kill -"$sig" -- "-$pgid" 2>/dev/null; then
    return 0
  fi
  kill_process_tree "$pid" "$sig"
}

file_mtime_ms() {
  local f="$1"
  if [[ ! -e "$f" ]]; then echo 0; return; fi
  # GNU stat
  stat -c %Y "$f" 2>/dev/null | awk '{print $1 * 1000}' || echo 0
}

file_size() {
  local f="$1"
  if [[ -f "$f" ]]; then stat -c %s "$f" 2>/dev/null || wc -c <"$f"; else echo 0; fi
}

reconcile_job() {
  local jid="$1"
  local dir state pid
  dir="$(job_dir "$jid")"
  [[ -f "$dir/meta.json" ]] || return 0
  state="$(read_meta_field "$jid" state || echo unknown)"
  [[ "$state" == "running" || "$state" == "starting" ]] || return 0
  pid="$(read_meta_field "$jid" pid || true)"
  if [[ -z "$pid" || "$pid" == "null" ]]; then
    # No pid yet: the pane-/worker-side process may still be booting. Without a
    # grace window from created_at, a status/wait issued right after launch
    # races the pid write and marks a healthy job "failed".
    local created created_s age
    created="$(read_meta_field "$jid" created_at || true)"
    created_s="$(date -d "$created" +%s 2>/dev/null || echo 0)"
    if [[ "$created_s" -gt 0 ]]; then
      age=$(( $(date +%s) - created_s ))
      [[ "$age" -lt "${CODEX_START_GRACE_S:-15}" ]] && return 0
    fi
  fi
  if ! pid_alive "$pid"; then
    local ec=1
    if [[ -f "$dir/exit_code" ]]; then
      ec="$(cat "$dir/exit_code")"
    fi
    local final="failed"
    if [[ "$ec" == "0" ]]; then final="done"
    elif [[ "$ec" == "124" ]]; then final="timeout"
    elif [[ "$ec" == "130" ]]; then final="cancelled"
    fi
    # If exit_code missing and pid dead → failed/orphan
    if [[ ! -f "$dir/exit_code" ]]; then final="failed"; ec=1; fi
    write_meta "$jid" state "$final" exit_code "$ec" ended_at "$(now_iso)" error "process exited (reconciled)"
  fi
}

# True when a consult/review worker has been granted write + execution, i.e. it
# can probe. The sandbox is the enforcement; probe_rules() is the etiquette.
probing_posture() {
  case "$SANDBOX" in
    workspace-write|danger-full-access) return 0 ;;
    read-only) return 1 ;;
  esac
  [[ "$ALWAYS_APPROVE" -eq 1 ]]
}

# The behavioural fence for a consult/review worker that can write and execute.
# The grant exists so findings can be EXECUTED; it is not a licence to touch the
# tree under review, which may be another session's live working copy.
probe_rules() {
  # Short, per-job prefix: unique enough that two concurrent reviewers of the same
  # tree cannot collide, short enough to type. j-d8d171cd-… -> probe-d8d171cd
  local short="${PROBE_JOB_ID#j-}"
  short="${short:0:8}"
  local tag="probe-${short:-job}"
  cat <<EOF
## You can write and execute — use it to prove, not to fix

Write and shell are available to you. Use them to turn claims into evidence:

- **Run the probe.** For every finding you can test, write a probe (a test, a
  script, a one-off harness) and execute it. A claim you could have run but only
  reasoned about is weak — mark such claims explicitly as UNVERIFIED.
- **Probe files are new files you own**, named \`${tag}-*\` (e.g.
  \`packages/<pkg>/test/${tag}-authz.test.ts\`). Put a probe wherever it will
  actually run — a vitest probe usually has to live inside the package's test dir.
- **Never modify or delete a file you did not create.** Not source, not existing
  tests, not config, not docs, not generated bundles. If a probe needs the code
  under review to change (mutation testing, fault injection), copy the file to a
  \`${tag}-\` scratch path and mutate the copy, or describe the mutation — do not
  edit in place. The tree you are reviewing may be another agent's uncommitted
  work.
- **No writing git commands.** No commit, add, checkout, stash, reset, revert,
  clean, branch, or push. Read-only git (status, diff, log, show) is fine.
- **Clean up.** Delete every probe file you created before you finish. In your
  report, list any you deliberately left behind and exactly where they are.
- **Report what you ran.** Commands + real output (trimmed), not paraphrase.
  Distinguish EXECUTED findings from UNVERIFIED ones.
- **The harness can be the failure.** If a probe dies on the sandbox, the network,
  or a worker that cannot import a host module — rather than on the code under
  review — say so and mark that finding UNVERIFIED. Never report a harness
  artifact as a defect.
- **You are still not the fixer.** Do not apply fixes to the reviewed code. If a
  fix is obvious, describe it; the orchestrator decides.
- **Findings still go in your final message**, in full. A findings file you write
  is not collected.
EOF
}

# ---------- build prompt body (same as before) ----------
build_body() {
  local body=""
  if [[ -n "$PROMPT_FILE" ]]; then
    [[ -f "$PROMPT_FILE" ]] || die "prompt file not found: $PROMPT_FILE"
    body="$(cat "$PROMPT_FILE")"
  elif [[ -n "$PROMPT" ]]; then
    body="$PROMPT"
  else
    die "provide a prompt after -- or --prompt-file"
  fi

  attach_files() {
    local f content
    for f in "${EXTRA_FILES[@]+"${EXTRA_FILES[@]}"}"; do
      [[ -f "$f" ]] || die "file not found: $f"
      content="$(cat "$f")"
      body+=$'\n\n'"--- file: $f ---"$'\n'"$content"
    done
  }

  git_review_context() {
    case "$SCOPE" in
      working-tree)
        local status
        status="$(git status --short 2>/dev/null || true)"
        body+=$'\n\n'"## Git context (working tree)"$'\n'
        body+=$'```\n'"${status:-"(clean or not a git repo)"}"$'\n```\n'
        body+=$'\n'"## Diff (working tree vs HEAD)"$'\n```diff\n'
        body+="$(git diff HEAD 2>/dev/null || git diff 2>/dev/null || echo "(no diff)")"
        body+=$'\n```\n'
        body+=$'\n'"## Staged"$'\n```diff\n'
        body+="$(git diff --cached 2>/dev/null || echo "(none)")"
        body+=$'\n```\n'
        ;;
      branch)
        body+=$'\n\n'"## Git context (branch vs $BASE)"$'\n'
        body+=$'```\n'"$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"$'\n```\n'
        body+=$'\n'"## Diff $BASE...HEAD"$'\n```diff\n'
        body+="$(git diff "${BASE}...HEAD" 2>/dev/null || echo "(no diff vs $BASE)")"
        body+=$'\n```\n'
        ;;
      "") ;;
      *) die "invalid scope: $SCOPE" ;;
    esac
  }

  case "$MODE" in
    consult)
      attach_files
      if probing_posture; then
        body="You are a consultant who can write and execute inside the workspace. Answer the question. Be concrete and cite paths/symbols. Where the answer depends on how the code actually behaves, find out by running it rather than by reading alone."$'\n\n'"$(probe_rules)"$'\n\n'"## Question"$'\n'"$body"
      else
        body="You are a read-only consultant. Answer the question. Do not edit files or run mutating commands (you cannot). Be concrete and cite paths/symbols when relevant."$'\n\n'"$body"
      fi
      [[ "$WEB" == "auto" ]] && WEB="on"
      ;;
    review)
      attach_files
      git_review_context
      local flavor_line="Perform a ${FLAVOR} review."
      if [[ "$FLAVOR" == "adversarial" ]]; then
        flavor_line+=" Challenge assumptions, preferred designs, and hidden failure modes. Prefer alternative approaches when the chosen one is weak."
      fi
      local lens_line=""
      case "$LENS" in
        code) lens_line="Lens: CODE — correctness, tests, edge cases, regressions, API misuse, security-relevant defects." ;;
        design) lens_line="Lens: DESIGN — module boundaries, seams, depth, invariants, coupling." ;;
        plan) lens_line="Lens: PLAN — sequencing, exit criteria, scope, blockers, missing tasks, process fit." ;;
      esac
      local role_line="You are a read-only reviewer."
      local evidence_line="Do not edit files. Do not apply fixes."
      local structure_evidence=""
      if probing_posture; then
        role_line="You are a reviewer who can write probe files and execute them."
        evidence_line="$(probe_rules)"
        structure_evidence="
Every must-fix item carries an EXECUTED or UNVERIFIED tag and, when executed, the
command + observed output that proves it."
      fi
      body="${role_line} ${flavor_line} ${lens_line}
Structure your answer as:
1. Verdict (one line)
2. Must-fix / must-address (severity-ordered)
3. Should-fix / improve
4. Optional nits
5. Open questions${structure_evidence}

${evidence_line}

## Review target / instructions
$body"
      [[ "$WEB" == "auto" ]] && WEB="off"
      ;;
    implement)
      body="You are an implementer agent running under Codex CLI. Execute the task in this repository.
Rules:
- Stay inside the stated scope (paths / packages). Do not expand scope without saying so.
- Prefer small, reviewable changes. Run the success checks named in the task when possible.
- Do not invent a second issue tracker or edit process docs unless the task says so.
- When done, summarize: what changed, files touched, commands run, residual risks.

## Task
$body"
      ;;
  esac
  printf '%s' "$body"
}

build_codex_args() {
  # sets global array CODEX_ARGS; prompt file path is $1. The prompt is fed on
  # stdin (`-` placeholder) at the spawn sites — codex exec has no --prompt-file,
  # and argv would hit ARG_MAX on big review diffs. `-o` writes the agent's
  # final message verbatim next to the logs: a far more robust result channel
  # than scraping the event stream.
  local prompt_path="$1" dir
  dir="$(dirname "$prompt_path")"
  CODEX_ARGS=(exec --skip-git-repo-check --color never -o "$dir/last_message.txt")
  case "$OUT_FORMAT" in
    plain) ;;
    *) CODEX_ARGS+=(--json) ;;   # json / streaming-json → JSONL event stream
  esac
  if [[ -n "$MODEL" ]]; then CODEX_ARGS+=(-m "$MODEL"); fi
  if [[ -n "$EFFORT" ]]; then CODEX_ARGS+=(-c "model_reasoning_effort=\"$EFFORT\""); fi
  case "$MODE" in
    consult|review)
      # The sandbox enforces the posture at the OS level — stronger than tool
      # denies. read-only is reasoning-only; workspace-write is the PROBING
      # posture: the worker can write probe files and execute them, still
      # confined to the workspace. The behavioural fence (probe-only writes,
      # never touch a file it did not create) is prompt-level — see build_body().
      if [[ -n "$SANDBOX" ]]; then
        CODEX_ARGS+=(-s "$SANDBOX")
      elif [[ "$ALWAYS_APPROVE" -eq 1 ]]; then
        # Same grant as implement: --yolo is the hidden alias of this flag.
        # Not workspace-write — this repo's own sandbox failure mode kills
        # host-importing workers, so a confined probe fails on the sandbox
        # instead of on the defect. Narrow it back with --sandbox when you
        # want confinement more than working probes.
        CODEX_ARGS+=(--dangerously-bypass-approvals-and-sandbox)
      else
        CODEX_ARGS+=(-s read-only)
      fi
      if [[ "$WEB" == "on" ]]; then CODEX_ARGS+=(-c "tools.web_search=true"); fi
      ;;
    implement)
      if [[ -n "$SANDBOX" ]]; then
        CODEX_ARGS+=(-s "$SANDBOX")
      elif [[ "$ALWAYS_APPROVE" -eq 1 ]]; then
        CODEX_ARGS+=(--dangerously-bypass-approvals-and-sandbox)
      else
        CODEX_ARGS+=(-s workspace-write)
      fi
      ;;
  esac
  CODEX_ARGS+=(-)   # read the prompt from stdin
}

# Extract text from json envelope if possible
# --- herdr integration ------------------------------------------------------
# Inside herdr, a job can run in its own pane. herdr labels a pane with an agent
# when it finds that agent's process on the pane's tty -- which is exactly why
# such jobs must NOT be setsid'd away from it (see --no-setsid).
herdr_available() {
  [[ "${HERDR_ENV:-}" == "1" ]] && command -v herdr >/dev/null 2>&1
}

# Decide whether this run should be placed in a herdr pane.
herdr_should_place() {
  case "$HERDR_MODE" in
    off) return 1 ;;
    on)
      herdr_available || die "--herdr given but not running inside herdr (HERDR_ENV=1 + herdr on PATH required)"
      ;;
    auto)
      # Inside herdr, visibility is independent of whether the caller waits for
      # completion or returns immediately. Only internal attachment avoids
      # recursively creating another pane.
      herdr_available || return 1
      [[ -n "$ATTACH_JOB" ]] && return 1
      [[ "${CODEX_IN_HERDR_PANE:-}" == "1" ]] && return 1
      ;;
  esac
  return 0
}

# Resolve OUR workspace id. herdr renumbers workspaces when they close, so the
# env var can name a workspace that no longer exists. Prefer the pane id we were
# started in (`wB:p1` -> `wB`), fall back to the env var, and verify the result
# is live. Prints nothing if it cannot be resolved.
herdr_my_workspace() {
  # ":-" defaults matter: under set -u an unset HERDR_PANE_ID would abort this
  # subshell before the HERDR_WORKSPACE_ID fallback line could ever run.
  local cand="${HERDR_PANE_ID:-}"
  cand="${cand%%:*}"
  [[ -n "$cand" && "$cand" != "${HERDR_PANE_ID:-}" ]] || cand="${HERDR_WORKSPACE_ID:-}"
  [[ -n "$cand" ]] || return 1
  herdr workspace list 2>/dev/null | python3 -c '
import sys, json
want = sys.argv[1]
try:
    ws = [w["workspace_id"] for w in json.load(sys.stdin)["result"]["workspaces"]]
except Exception:
    sys.exit(1)
if want in ws:
    print(want)
else:
    sys.exit(1)
' "$cand"
}

# Create a tab in OUR workspace and return "<tab_id> <pane_id>".
# --workspace is never omitted: without it herdr targets the *focused* workspace,
# which may belong to another session.
herdr_new_pane() {
  local label="$1" ws
  ws="$(herdr_my_workspace)" || return 1
  herdr tab create --label "$label" --workspace "$ws" 2>/dev/null | python3 -c '
import sys, json
try:
    r = json.load(sys.stdin)["result"]
except Exception:
    sys.exit(1)
print(r["tab"]["tab_id"], r["root_pane"]["pane_id"])
'
}

# Live decoder for --follow. Reads codex exec --json JSONL on stdin, writes
# readable prose on stdout as items complete. Wire format (codex-cli 0.144):
#   {"type":"thread.started","thread_id":...}
#   {"type":"item.completed","item":{"type":"agent_message","text":...}}
#   {"type":"turn.completed","usage":{...}}
# Only agent_message text is emitted; reasoning/command items stay in the log.
# Unparseable lines pass through so a plain format degrades to cat, not silence.
stream_decoder() {
  python3 -u -c '
import json, sys
wrote = False
for line in sys.stdin:
    s = line.strip()
    if not s:
        continue
    try:
        obj = json.loads(s)
    except Exception:
        sys.stdout.write(line); wrote = True; continue
    if not isinstance(obj, dict):
        sys.stdout.write(line); wrote = True; continue
    if obj.get("type") == "item.completed":
        item = obj.get("item") or {}
        if item.get("type") == "agent_message" and item.get("text"):
            sys.stdout.write(item["text"]); sys.stdout.write("\n"); wrote = True
    # thread/turn/reasoning/command events: no live output
if not wrote:
    pass
'
}

# Fallback when result.txt is empty. Never dump structured logs: they carry
# token-by-token deltas and the model's "thought" events. Plain-text stdout is
# safe to echo; JSON/NDJSON gets a pointer to the log instead.
emit_raw_fallback() {
  local stdout_file="$1"
  if [[ ! -s "$stdout_file" ]]; then
    echo "invoke-codex: no result text and empty stdout log ($stdout_file)" >&2
    return 0
  fi
  if [[ "$(head -c 1 "$stdout_file")" == "{" ]]; then
    echo "invoke-codex: could not extract result text from structured output;" \
         "raw log ($(stat -c%s "$stdout_file") bytes) at $stdout_file" >&2
    return 0
  fi
  cat "$stdout_file"
}

extract_result_text() {
  # Prefer last_message.txt (written verbatim by codex exec -o); fall back to
  # parsing the JSONL event stream for the final agent_message. Either way,
  # scrape the thread id for meta.session_id (`codex exec resume <id>`).
  local stdout_file="$1"
  python3 - "$stdout_file" <<'PY'
import json,os,sys
p=sys.argv[1]
d=os.path.dirname(p)
sid=None
last_text=None
try:
    raw=open(p).read().strip()
except Exception:
    raw=""
for line in raw.splitlines():
    line=line.strip()
    if not line: continue
    try:
        obj=json.loads(line)
    except Exception:
        continue
    if not isinstance(obj, dict):
        continue
    if obj.get("type")=="thread.started" and obj.get("thread_id"):
        sid=obj["thread_id"]
    elif obj.get("type")=="item.completed":
        item=obj.get("item") or {}
        if item.get("type")=="agent_message" and item.get("text"):
            last_text=item["text"]
last_path=os.path.join(d,"last_message.txt")
text=None
try:
    if os.path.getsize(last_path) > 0:
        text=open(last_path).read()
except Exception:
    pass
text=text or last_text
if text:
    print(text, end="")
elif raw and not raw.startswith("{"):
    print(raw, end="")
if sid:
    open(p+".session_id","w").write(sid)
PY
}

run_job_foreground() {
  local jid="$1" dir="$2" prompt_path="$3"
  local timeout_s=$(( (TIMEOUT_MS + 999) / 1000 ))
  [[ "$timeout_s" -ge 1 ]] || timeout_s=1

  # Attached pane-side runs inherit the exact args the outer process built,
  # so model/web/implement flags survive the hop into the pane.
  if [[ -n "$ATTACH_JOB" && -f "$dir/codex_args.null" ]]; then
    mapfile -d '' CODEX_ARGS < "$dir/codex_args.null"
  else
    build_codex_args "$prompt_path"
  fi
  write_meta "$jid" state running started_at "$(now_iso)"

  # --follow: tee the raw stream to stdout.log (extract/tail depend on it being
  # verbatim) while a copy is decoded to our stdout for live viewing. A FIFO is
  # used rather than process substitution so the tee|decoder pipeline has a real
  # pid we can wait on -- procsub children are not reaped by `wait`, which would
  # let finalize_job read a half-flushed stdout.log.
  # setsid detaches codex from the controlling terminal. That is what we want for
  # ordinary jobs (clean process-group kill), but inside a herdr pane it makes
  # codex invisible to herdr's agent detection, which scans the pane's tty.
  local SETSID=(setsid)
  [[ "$NO_SETSID" -eq 1 ]] && SETSID=()

  local fifo="" tee_pid="" follow_fd="" watchdog_pid="" timeout_flag="$dir/.timed_out"
  local job_pid=""
  local timed_pid=""
  local -a timed_pids=()
  rm -f "$timeout_flag"
  if [[ "$FOLLOW" -eq 1 ]]; then
    fifo="$dir/.follow.fifo"
    rm -f "$fifo"; mkfifo "$fifo"
    # Reader first: opening the FIFO for write blocks until a reader attaches.
    { tee "$dir/stdout.log" <"$fifo" | stream_decoder; } &
    tee_pid=$!
    # Keep-alive writer held by this script. Without it, a codex that fails to
    # exec would leave tee blocked on open() forever and hang the wait below.
    exec {follow_fd}>"$fifo"
    if [[ "$NO_SETSID" -eq 1 ]]; then
      # Pane mode. herdr finds an agent by walking the pane's process tree,
      # descending through shells -- but it does not descend through `timeout`,
      # so wrapping codex in it hides the agent. Run codex as a direct child and
      # enforce the wall-clock with a watchdog instead.
      "$CODEX_BIN" "${CODEX_ARGS[@]}" <"$prompt_path" >"$fifo" 2>"$dir/stderr.log" &
      job_pid=$!
    elif command -v timeout >/dev/null 2>&1; then
      "${SETSID[@]}" timeout --signal=TERM --kill-after=5 "${timeout_s}s" \
        "$CODEX_BIN" "${CODEX_ARGS[@]}" \
        <"$prompt_path" >"$fifo" 2>"$dir/stderr.log" &
      job_pid=$!
    else
      "${SETSID[@]}" "$CODEX_BIN" "${CODEX_ARGS[@]}" \
        <"$prompt_path" >"$fifo" 2>"$dir/stderr.log" &
      job_pid=$!
    fi
  elif command -v timeout >/dev/null 2>&1; then
    # setsid so we can kill the process group later if needed
    "${SETSID[@]}" timeout --signal=TERM --kill-after=5 "${timeout_s}s" \
      "$CODEX_BIN" "${CODEX_ARGS[@]}" \
      <"$prompt_path" >"$dir/stdout.log" 2>"$dir/stderr.log" &
    job_pid=$!
  else
    "${SETSID[@]}" "$CODEX_BIN" "${CODEX_ARGS[@]}" \
      <"$prompt_path" >"$dir/stdout.log" 2>"$dir/stderr.log" &
    job_pid=$!
  fi
  # NOT $! -- in pane mode the last background job is the watchdog, not codex.
  local pid="$job_pid"
  echo "$pid" >"$dir/pid"
  # setsid makes the child its own group leader (pgid == pid). In pane mode it
  # joins this script's group instead, so read the real pgid for `cancel`.
  local pgid="$pid"
  [[ "$NO_SETSID" -eq 1 ]] && pgid="$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d ' ')"
  write_meta "$jid" pid "$pid" pgid "${pgid:-$pid}"
  if [[ "$NO_SETSID" -eq 1 && "$FOLLOW" -eq 1 ]]; then
    # The watchdog must not inherit the keep-alive FIFO fd, or tee never sees
    # EOF and the drain below hangs. Close it in the subshell.
    (
      exec {follow_fd}>&-
      sleep "$timeout_s"
      if kill -0 "$pid" 2>/dev/null; then
        : >"$timeout_flag"
        mapfile -t timed_pids < <(process_tree_pids "$pid")
        kill_job_tree "$pid" TERM "${pgid:-$pid}"
        sleep 5
        kill_job_tree "$pid" KILL "${pgid:-$pid}"
        for timed_pid in "${timed_pids[@]}"; do
          kill_process_tree "$timed_pid" KILL
        done
      fi
    ) >/dev/null 2>&1 &
    watchdog_pid=$!
  fi
  local rc=0
  if wait "$pid"; then
    rc=0
  else
    rc=$?
  fi
  # Watchdog (pane mode) kills with SIGTERM -> rc 143. Normalize to the same
  # exit 124 / state `timeout` contract the `timeout` wrapper produces.
  if [[ -n "$watchdog_pid" ]]; then
    if [[ -f "$timeout_flag" ]]; then
      wait "$watchdog_pid" 2>/dev/null || true
    else
      kill_process_tree "$watchdog_pid" TERM
      wait "$watchdog_pid" 2>/dev/null || true
    fi
    if [[ -f "$timeout_flag" ]]; then rc=124; rm -f "$timeout_flag"; fi
  fi
  echo "$rc" >"$dir/exit_code"

  # The tee|decoder pipeline is async: codex can exit before the last tokens are
  # flushed to stdout.log. finalize_job reads that file, so drain before it runs.
  # codex's exit closes the FIFO's only writer, so tee sees EOF and the pipeline
  # terminates on its own; this wait just makes the ordering explicit.
  if [[ "$FOLLOW" -eq 1 && -n "$tee_pid" ]]; then
    exec {follow_fd}>&-          # drop keep-alive; codex already closed its end
    wait "$tee_pid" 2>/dev/null  # real drain: tee has flushed stdout.log
    rm -f "$fifo"
  fi

  finalize_job "$jid" "$rc"
  # Print result to caller stdout. With --follow the text already streamed live,
  # so re-printing it here would duplicate the whole answer.
  if [[ "$FOLLOW" -eq 1 ]]; then
    [[ -s "$dir/result.txt" ]] || emit_raw_fallback "$dir/stdout.log" || true
  elif [[ -s "$dir/result.txt" ]]; then
    cat "$dir/result.txt"
    echo
  else
    emit_raw_fallback "$dir/stdout.log" || true
  fi
  return "$rc"
}

# Background: spawn a detached worker that owns timeout + finalize
run_job_background() {
  local jid="$1" dir="$2" prompt_path="$3"
  local timeout_s=$(( (TIMEOUT_MS + 999) / 1000 ))
  [[ "$timeout_s" -ge 1 ]] || timeout_s=1

  build_codex_args "$prompt_path"
  # Serialize args for worker
  printf '%s\0' "${CODEX_ARGS[@]}" >"$dir/codex_args.null"

  local worker="$dir/worker.sh"
  cat >"$worker" <<WORKER
#!/usr/bin/env bash
set -euo pipefail
DIR="$dir"
JID="$jid"
CODEX_BIN=$(printf '%q' "$CODEX_BIN")
TIMEOUT_S=$timeout_s
JOBS_ROOT=$(printf '%q' "$JOBS_ROOT")
cd $(printf '%q' "$CWD")
mapfile -d '' CODEX_ARGS < "\$DIR/codex_args.null"
# re-open meta helper by sourcing nothing — inline finalize
finalize() {
  local rc="\$1"
  echo "\$rc" > "\$DIR/exit_code"
  python3 - "\$DIR" "\$rc" <<'PY'
import json, os, sys, datetime
d, rc = sys.argv[1], int(sys.argv[2])
meta_path = os.path.join(d, "meta.json")
with open(meta_path) as f:
    meta = json.load(f)
stdout_path = os.path.join(d, "stdout.log")
result_path = os.path.join(d, "result.txt")
last_path = os.path.join(d, "last_message.txt")
text = ""
session_id = None
try:
    raw = open(stdout_path).read().strip()
except Exception:
    raw = ""
# codex exec --json emits JSONL events; the final answer also lands verbatim in
# last_message.txt via -o, which is the preferred result channel.
last_text = None
for line in raw.splitlines():
    line = line.strip()
    if not line: continue
    try:
        obj = json.loads(line)
    except Exception:
        continue
    if not isinstance(obj, dict):
        continue
    if obj.get("type") == "thread.started" and obj.get("thread_id"):
        session_id = obj["thread_id"]
    elif obj.get("type") == "item.completed":
        item = obj.get("item") or {}
        if item.get("type") == "agent_message" and item.get("text"):
            last_text = item["text"]
try:
    if os.path.getsize(last_path) > 0:
        text = open(last_path).read()
except Exception:
    pass
text = text or last_text or ""
if not text and raw and not raw.lstrip().startswith("{"):
    text = raw
open(result_path, "w").write(text or "")
if session_id:
    meta["session_id"] = session_id
if rc == 0:
    state = "done"
elif rc == 124:
    state = "timeout"
elif rc == 130:
    state = "cancelled"
else:
    state = "failed"
meta["state"] = state
meta["exit_code"] = rc
meta["ended_at"] = datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
meta["updated_at"] = meta["ended_at"]
if state != "done":
    err = ""
    try:
        err = open(os.path.join(d, "stderr.log")).read().strip().splitlines()
        err = next((l for l in err if l), "")
    except Exception:
        pass
    meta["error"] = err or state
else:
    meta["error"] = None
tmp = f"{meta_path}.tmp.{os.getpid()}"
with open(tmp, "w") as f:
    json.dump(meta, f, indent=2, sort_keys=True)
    f.write("\\n")
os.replace(tmp, meta_path)
PY
}
set +e
if command -v timeout >/dev/null 2>&1; then
  setsid timeout --signal=TERM --kill-after=5 "\${TIMEOUT_S}s" \
    "\$CODEX_BIN" "\${CODEX_ARGS[@]}" \
    <"\$DIR/prompt.txt" >"\$DIR/stdout.log" 2>"\$DIR/stderr.log" &
else
  setsid "\$CODEX_BIN" "\${CODEX_ARGS[@]}" \
    <"\$DIR/prompt.txt" >"\$DIR/stdout.log" 2>"\$DIR/stderr.log" &
fi
PID=\$!
echo "\$PID" > "\$DIR/pid"
python3 - "\$DIR/meta.json" "\$PID" <<'PY'
import json,sys,datetime
p, pid = sys.argv[1], sys.argv[2]
with open(p) as f: m=json.load(f)
m["pid"]=int(pid); m["pgid"]=int(pid); m["state"]="running"
m["started_at"]=m.get("started_at") or datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
m["updated_at"]=datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")
open(p,"w").write(json.dumps(m,indent=2,sort_keys=True)+"\\n")
PY
wait "\$PID"
RC=\$?
set -e
finalize "\$RC"
WORKER
  chmod +x "$worker"

  write_meta "$jid" state starting
  # Detach worker from this shell
  setsid bash "$worker" >/dev/null 2>"$dir/worker.stderr" &
  local wpid=$!
  echo "$wpid" >"$dir/worker_pid"
  write_meta "$jid" worker_pid "$wpid" state starting

  # Wait briefly for pid file
  local i=0
  while [[ $i -lt 50 ]]; do
    if [[ -f "$dir/pid" ]]; then break; fi
    sleep 0.1
    i=$((i+1))
  done
  if [[ -f "$dir/pid" ]]; then
    write_meta "$jid" pid "$(cat "$dir/pid")" pgid "$(cat "$dir/pid")" state running started_at "$(now_iso)"
  fi

  # Machine-readable launch line for orchestrators
  python3 - "$jid" "$dir" <<'PY'
import json,sys
jid, d = sys.argv[1], sys.argv[2]
print(json.dumps({
  "job_id": jid,
  "state": "running",
  "dir": d,
  "commands": {
    "status": f"invoke-codex.sh status {jid}",
    "result": f"invoke-codex.sh result {jid}",
    "cancel": f"invoke-codex.sh cancel {jid}",
    "tail": f"invoke-codex.sh tail {jid} -f",
  }
}, indent=2))
PY
}

finalize_job() {
  local jid="$1" rc="$2"
  local dir
  dir="$(job_dir "$jid")"
  extract_result_text "$dir/stdout.log" >"$dir/result.txt" || true
  if [[ -f "$dir/stdout.log.session_id" ]]; then
    write_meta "$jid" session_id "$(cat "$dir/stdout.log.session_id")"
    rm -f "$dir/stdout.log.session_id"
  fi
  local state="failed"
  if [[ "$rc" -eq 0 ]]; then state="done"
  elif [[ "$rc" -eq 124 ]]; then state="timeout"
  elif [[ "$rc" -eq 130 ]]; then state="cancelled"
  fi
  write_meta "$jid" state "$state" exit_code "$rc" ended_at "$(now_iso)"
  if [[ "$state" != "done" ]]; then
    local err
    err="$(head -n 5 "$dir/stderr.log" 2>/dev/null | tr '\n' ' ' || true)"
    write_meta "$jid" error "${err:-$state}"
  else
    # Clear any stale error (e.g. an early reconcile that raced startup).
    write_meta "$jid" error __null__
  fi
}

cmd_run() {
  need_codex
  ensure_jobs_root

  # --attach-job: the outer process already minted the job dir, prompt, meta,
  # index entry and codex args; we are the pane-side process. Reuse them verbatim.
  # Runs before flag validation: the outer already validated mode/flavor/lens.
  if [[ -n "$ATTACH_JOB" ]]; then
    local adir; adir="$(job_dir "$ATTACH_JOB")"
    [[ -f "$adir/meta.json" ]] || die "--attach-job: unknown job $ATTACH_JOB"
    [[ -f "$adir/prompt.txt" ]] || die "--attach-job: no prompt for $ATTACH_JOB"
    [[ -f "$adir/codex_args.null" ]] || die "--attach-job: no codex args for $ATTACH_JOB"
    CWD="$(abs_cwd "${CWD:-$(pwd)}")"; cd "$CWD"
    set +e
    run_job_foreground "$ATTACH_JOB" "$adir" "$adir/prompt.txt"
    local arc=$?
    set -e
    exit "$arc"
  fi

  [[ -n "$MODE" ]] || die "--mode is required (consult|review|implement)"
  case "$MODE" in consult|review|implement) ;; *) die "invalid mode: $MODE" ;; esac
  case "$FLAVOR" in standard|adversarial) ;; *) die "invalid flavor" ;; esac
  case "$LENS" in code|design|plan) ;; *) die "invalid lens" ;; esac
  CWD="$(abs_cwd "${CWD:-$(pwd)}")"
  cd "$CWD"

  if [[ "$STREAMING" -eq 1 ]]; then OUT_FORMAT="streaming-json"; fi
  # --follow streams to the caller's stdout; a detached job has no caller.
  # Supervise a --follow job from outside instead (e.g. a Claude Code background task).
  if [[ "$FOLLOW" -eq 1 && "$BACKGROUND" -eq 1 ]]; then
    die "--follow and --background are mutually exclusive: --background detaches, leaving no stdout to follow. Run --follow in the foreground under an external supervisor, or use --background + 'tail <job> -f'."
  fi

  local jid dir
  jid="$(gen_job_id)"
  dir="$(job_dir "$jid")"
  mkdir -p "$dir"

  local body_file="$dir/prompt.txt"
  PROBE_JOB_ID="$jid"
  build_body >"$body_file"

  local brief_val="$BRIEF"
  if [[ -z "$brief_val" ]]; then
    brief_val="$(head -c 120 <<<"${PROMPT:-$MODE}" | tr '\n' ' ')"
  fi
  local label_val="${LABEL:-$MODE}"

  # Initial meta
  python3 - "$dir/meta.json" "$jid" "$MODE" "$CWD" "$brief_val" "$label_val" "$FLAVOR" "$LENS" "$SCOPE" "$OUT_FORMAT" "$TIMEOUT_MS" "$BACKGROUND" <<'PY'
import json,sys,datetime
path,jid,mode,cwd,brief,label,flavor,lens,scope,fmt,timeout,bg = sys.argv[1:13]
meta = {
  "job_id": jid,
  "mode": mode,
  "cwd": cwd,
  "brief": brief,
  "label": label,
  "flavor": flavor,
  "lens": lens,
  "scope": scope or None,
  "output_format": fmt,
  "timeout_ms": int(timeout),
  "background": bg == "1",
  "state": "starting",
  "created_at": datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
  "updated_at": datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
  "pid": None,
  "pgid": None,
  "session_id": None,
  "exit_code": None,
  "error": None,
}
with open(path,"w") as f:
    json.dump(meta,f,indent=2,sort_keys=True)
    f.write("\n")
PY

  # Append to index
  python3 - "$JOBS_ROOT/index.json" "$jid" "$CWD" <<'PY'
import datetime, fcntl, json, os, sys
idx_path, jid, cwd = sys.argv[1], sys.argv[2], sys.argv[3]
with open(idx_path + ".lock", "a+") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    idx = []
    if os.path.isfile(idx_path):
        try:
            with open(idx_path) as f: idx = json.load(f)
        except Exception:
            idx = []
    idx = [e for e in idx if e.get("job_id") != jid]
    idx.insert(0, {"job_id": jid, "cwd": cwd, "created_at": datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")})
    idx = idx[:200]
    tmp = f"{idx_path}.tmp.{os.getpid()}"
    with open(tmp,"w") as f:
        json.dump(idx,f,indent=2)
        f.write("\n")
    os.replace(tmp, idx_path)
PY

  # Place the job in its own herdr pane: codex runs on that pane's tty, so herdr
  # shows it as a live `codex` agent the human can watch. Background/plain runs
  # return after launch; --follow keeps this caller open on the registry.
  if herdr_should_place; then
    local tab_pane tab_id pane_id
    if ! tab_pane="$(herdr_new_pane "codex: ${brief_val:0:40}")"; then
      if [[ "$BACKGROUND" -eq 1 ]]; then
        warn "herdr: could not create a pane in this workspace (renumbered or gone?); falling back to a detached background job"
      else
        # Degrade to *visible*, never to silent. A plain foreground run prints
        # nothing until it ends, so stream to the caller when no pane exists.
        warn "herdr: could not create a pane in this workspace (renumbered or gone?); falling back to --follow so output stays visible"
        FOLLOW=1; STREAMING=1; OUT_FORMAT="streaming-json"
        write_meta "$jid" output_format "streaming-json"
      fi
    else
      tab_id="${tab_pane%% *}"; pane_id="${tab_pane##* }"
      write_meta "$jid" herdr_tab "$tab_id" herdr_pane "$pane_id" output_format "streaming-json"
      # The pane decodes a live stream, so force streaming-json and freeze the
      # arg vector here -- the pane-side process reads it rather than rebuilding.
      STREAMING=1; OUT_FORMAT="streaming-json"
      build_codex_args "$body_file"
      printf '%s\0' "${CODEX_ARGS[@]}" >"$dir/codex_args.null"
      local inner
      inner="$(printf 'CODEX_IN_HERDR_PANE=1 %q run --attach-job %q --follow --no-setsid --no-herdr --timeout-ms %q --cwd %q' \
        "$SCRIPT_PATH" "$jid" "$TIMEOUT_MS" "$CWD")"
      herdr pane run "$pane_id" "$inner" >/dev/null 2>&1 \
        || die "herdr: failed to start job in pane $pane_id"
      # Wait for the pane-side process to record codex's pid (like the
      # --background path does), so an immediate status/wait after we return
      # doesn't race the startup and misread the job as dead.
      local i=0
      while [[ $i -lt 50 ]]; do
        [[ -f "$dir/pid" ]] && break
        sleep 0.1
        i=$((i+1))
      done
      local jstate
      jstate="$(read_meta_field "$jid" state 2>/dev/null || echo starting)"
      python3 - "$jid" "$dir" "$tab_id" "$pane_id" "$jstate" <<'PY'
import json,sys
jid,d,tab,pane,state = sys.argv[1:6]
print(json.dumps({
  "job_id": jid, "state": state, "dir": d,
  "herdr": {"tab_id": tab, "pane_id": pane,
            "read": f"herdr pane read {pane} --source visible --lines 40",
            "focus": f"herdr tab focus {tab}"},
  "commands": {"status": f"invoke-codex.sh status {jid}",
               "wait": f"invoke-codex.sh wait {jid}",
               "result": f"invoke-codex.sh result {jid}",
               "cancel": f"invoke-codex.sh cancel {jid}"},
}, indent=2))
PY
      if [[ "$FOLLOW" -eq 1 ]]; then
        # The pane owns live output. Keeping this outer caller blocked on the
        # registry gives the agent harness a reliable completion notification.
        JOB_ID_ARG="$jid"
        cmd_wait
      fi
      exit 0
    fi
  fi

  if [[ "$BACKGROUND" -eq 1 ]]; then
    run_job_background "$jid" "$dir" "$body_file"
    exit 0
  else
    set +e
    run_job_foreground "$jid" "$dir" "$body_file"
    local rc=$?
    set -e
    if [[ "$rc" -eq 124 ]]; then
      log "timed out after ${TIMEOUT_MS}ms (job $jid)"
      exit 124
    fi
    if [[ "$rc" -ne 0 ]]; then
      log "codex exited $rc (job $jid) — status: $SCRIPT_NAME status $jid"
      exit 2
    fi
    exit 0
  fi
}

SCRIPT_NAME="invoke-codex.sh"

cmd_list() {
  ensure_jobs_root
  local filter_cwd=""
  if [[ -n "$CWD" ]]; then filter_cwd="$(abs_cwd "$CWD")"; fi
  python3 - "$JOBS_ROOT" "${filter_cwd}" "${STATE_FILTER:-}" "$LIMIT" "$STALL_MS" <<'PY'
import json, os, sys, time
root, fcwd, state_f, limit, stall_ms = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), int(sys.argv[5])
idx_path = os.path.join(root, "index.json")
ids = []
if os.path.isfile(idx_path):
    with open(idx_path) as f:
        for e in json.load(f):
            ids.append(e["job_id"])
# also scan dirs
for name in os.listdir(root):
    if name.startswith("j-") and os.path.isdir(os.path.join(root, name)):
        if name not in ids:
            ids.append(name)
rows = []
now = time.time()
for jid in ids:
    mp = os.path.join(root, jid, "meta.json")
    if not os.path.isfile(mp):
        continue
    with open(mp) as f:
        m = json.load(f)
    if fcwd and m.get("cwd") != fcwd:
        continue
    # reconcile dead pids
    st = m.get("state")
    pid = m.get("pid")
    if st in ("running", "starting") and pid:
        try:
            os.kill(int(pid), 0)
            alive = True
        except Exception:
            alive = False
        if not alive:
            ec_path = os.path.join(root, jid, "exit_code")
            if os.path.isfile(ec_path):
                ec = int(open(ec_path).read().strip() or "1")
            else:
                ec = 1
            st = {0:"done",124:"timeout",130:"cancelled"}.get(ec, "failed")
            m["state"] = st
            m["exit_code"] = ec
            with open(mp,"w") as f:
                json.dump(m,f,indent=2,sort_keys=True); f.write("\n")
    if state_f and m.get("state") != state_f:
        continue
    # stall hint
    stall = False
    if m.get("state") == "running" and pid:
        log = os.path.join(root, jid, "stdout.log")
        try:
            mtime = os.path.getmtime(log) if os.path.isfile(log) else 0
            if mtime and (now - mtime) * 1000 > stall_ms:
                stall = True
        except Exception:
            pass
    rows.append((m, stall))
rows = rows[:limit]
print(f"{'JOB_ID':<40} {'STATE':<12} {'MODE':<10} {'PID':<8} BRIEF")
for m, stall in rows:
    st = m.get("state","?")
    if stall:
        st = st + "/stall?"
    print(f"{m.get('job_id',''):<40} {st:<12} {m.get('mode',''):<10} {str(m.get('pid') or '-'):<8} {(m.get('brief') or '')[:60]}")
PY
}

cmd_status() {
  ensure_jobs_root
  if [[ -z "$JOB_ID_ARG" ]]; then
    cmd_list
    return
  fi
  local jid="$JOB_ID_ARG"
  local dir
  dir="$(job_dir "$jid")"
  [[ -f "$dir/meta.json" ]] || die "unknown job: $jid"
  reconcile_job "$jid"
  python3 - "$dir" "$STALL_MS" <<'PY'
import json, os, sys, time
d, stall_ms = sys.argv[1], int(sys.argv[2])
m = json.load(open(os.path.join(d,"meta.json")))
pid = m.get("pid")
alive = False
if pid:
    try:
        os.kill(int(pid), 0); alive = True
    except Exception:
        alive = False
stdout = os.path.join(d, "stdout.log")
stderr = os.path.join(d, "stderr.log")
size = os.path.getsize(stdout) if os.path.isfile(stdout) else 0
mtime = os.path.getmtime(stdout) if os.path.isfile(stdout) else 0
age_ms = int((time.time() - mtime) * 1000) if mtime else None
stalled = bool(m.get("state")=="running" and alive and age_ms is not None and age_ms > stall_ms)
out = {
  **m,
  "pid_alive": alive,
  "stdout_bytes": size,
  "stdout_idle_ms": age_ms,
  "stalled_hint": stalled,
  "paths": {
    "dir": d,
    "stdout": stdout,
    "stderr": stderr,
    "result": os.path.join(d, "result.txt"),
    "meta": os.path.join(d, "meta.json"),
  },
  "native_codex": {
    "resume": "codex exec resume <session_id>  (session_id in meta when captured)",
    "sessions_dir": "~/.codex/sessions",
  },
}
print(json.dumps(out, indent=2))
if stalled:
    sys.stderr.write("invoke-codex: STALLED HINT — pid alive but stdout idle > stall-ms\n")
PY
}

cmd_result() {
  ensure_jobs_root
  local jid="${JOB_ID_ARG:-}"
  if [[ -z "$jid" ]]; then
    # latest for cwd
    CWD="$(abs_cwd "${CWD:-$(pwd)}")"
    jid="$(python3 - "$JOBS_ROOT" "$CWD" <<'PY'
import json,os,sys
root,cwd=sys.argv[1],sys.argv[2]
best=None
for name in os.listdir(root):
    mp=os.path.join(root,name,"meta.json")
    if not os.path.isfile(mp): continue
    m=json.load(open(mp))
    if m.get("cwd")!=cwd: continue
    if best is None or m.get("created_at","")>best[0]:
        best=(m.get("created_at",""), m["job_id"])
print(best[1] if best else "")
PY
)"
    [[ -n "$jid" ]] || die "no jobs for cwd $CWD"
  fi
  reconcile_job "$jid"
  local dir state
  dir="$(job_dir "$jid")"
  [[ -f "$dir/meta.json" ]] || die "unknown job: $jid"
  state="$(read_meta_field "$jid" state)"
  if [[ "$state" == "running" || "$state" == "starting" ]]; then
    die "job $jid still $state — use: status $jid | wait $jid | tail $jid -f"
  fi
  if [[ -f "$dir/result.txt" && -s "$dir/result.txt" ]]; then
    cat "$dir/result.txt"
    echo
  else
    emit_raw_fallback "$dir/stdout.log" || true
  fi
  local ec
  ec="$(read_meta_field "$jid" exit_code || echo 1)"
  if [[ "$ec" == "0" ]]; then exit 0
  elif [[ "$ec" == "124" ]]; then exit 124
  else exit 2
  fi
}

cmd_cancel() {
  ensure_jobs_root
  local jid="${JOB_ID_ARG:-}"
  [[ -n "$jid" ]] || die "cancel requires job-id"
  local dir pid
  dir="$(job_dir "$jid")"
  [[ -f "$dir/meta.json" ]] || die "unknown job: $jid"
  pid="$(read_meta_field "$jid" pid || true)"
  local wpid pgid
  wpid="$(read_meta_field "$jid" worker_pid || true)"
  pgid="$(read_meta_field "$jid" pgid || true)"
  [[ -n "$pgid" && "$pgid" != "null" ]] || pgid="$pid"
  write_meta "$jid" state cancelling
  if pid_alive "$pid"; then
    kill_job_tree "$pid" TERM "$pgid"
    sleep 1
    if pid_alive "$pid"; then kill_job_tree "$pid" KILL "$pgid"; fi
  fi
  if pid_alive "$wpid"; then
    kill -TERM "$wpid" 2>/dev/null || true
  fi
  echo 130 >"$dir/exit_code"
  write_meta "$jid" state cancelled exit_code 130 ended_at "$(now_iso)" error cancelled
  echo "{\"job_id\":\"$jid\",\"state\":\"cancelled\"}"
}

cmd_wait() {
  ensure_jobs_root
  local jid="${JOB_ID_ARG:-}"
  [[ -n "$jid" ]] || die "wait requires job-id"
  # Optional ceiling via --timeout-ms on the wait command (0 / unset = until job ends).
  local deadline=0
  if [[ "${WAIT_TIMEOUT_MS:-}" =~ ^[1-9][0-9]*$ ]]; then
    deadline=$(( $(date +%s) + (WAIT_TIMEOUT_MS / 1000) ))
  fi
  while true; do
    reconcile_job "$jid"
    local st
    st="$(read_meta_field "$jid" state || echo missing)"
    case "$st" in
      done|failed|timeout|cancelled)
        cmd_result
        return
        ;;
      missing) die "unknown job: $jid" ;;
    esac
    if [[ "$deadline" -gt 0 && $(date +%s) -ge $deadline ]]; then
      die "wait timed out for job $jid (still $st)"
    fi
    sleep 2
  done
}

cmd_tail() {
  ensure_jobs_root
  local jid="${JOB_ID_ARG:-}"
  [[ -n "$jid" ]] || die "tail requires job-id"
  local dir f
  dir="$(job_dir "$jid")"
  f="$dir/stdout.log"
  [[ -d "$dir" ]] || die "unknown job: $jid"
  touch "$f"
  if [[ "$FOLLOW" -eq 1 ]]; then
    tail -n 50 -f "$f"
  else
    tail -n 80 "$f"
  fi
}

cmd_reconcile() {
  ensure_jobs_root
  local filter_cwd=""
  if [[ -n "$CWD" ]]; then filter_cwd="$(abs_cwd "$CWD")"; fi
  local n=0
  for d in "$JOBS_ROOT"/j-*; do
    [[ -d "$d" ]] || continue
    local jid
    jid="$(basename "$d")"
    if [[ -n "$filter_cwd" ]]; then
      local jc
      jc="$(read_meta_field "$jid" cwd 2>/dev/null || true)"
      [[ "$jc" == "$filter_cwd" ]] || continue
    fi
    local before after
    before="$(read_meta_field "$jid" state 2>/dev/null || true)"
    reconcile_job "$jid"
    after="$(read_meta_field "$jid" state 2>/dev/null || true)"
    if [[ "$before" != "$after" ]]; then
      echo "$jid: $before -> $after"
      n=$((n+1))
    fi
  done
  echo "reconciled_changes=$n"
}

# ----- arg parse -----
STATE_FILTER=""

if [[ $# -lt 1 ]]; then usage; exit 1; fi

case "$1" in
  -h|--help) usage; exit 0 ;;
  list|status|result|cancel|wait|tail|reconcile|run|consult|review|implement)
    CMD="$1"; shift
    ;;
  --mode)
    CMD="run"
    ;;
  *)
    # bare flags → run
    CMD="run"
    ;;
esac

# Shorthand: consult/review/implement set mode
case "$CMD" in
  consult|review|implement) MODE="$CMD"; CMD="run" ;;
esac

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="${2:-}"; shift 2 ;;
    --flavor) FLAVOR="${2:-}"; shift 2 ;;
    --lens) LENS="${2:-}"; shift 2 ;;
    --scope) SCOPE="${2:-}"; shift 2 ;;
    --base) BASE="${2:-}"; shift 2 ;;
    --file) EXTRA_FILES+=("${2:-}"); shift 2 ;;
    --model) MODEL="${2:-}"; shift 2 ;;
    --effort) EFFORT="${2:-}"; shift 2 ;;
    --timeout-ms)
      TIMEOUT_MS="${2:-}"
      WAIT_TIMEOUT_MS="${2:-}"
      shift 2
      ;;
    --cwd) CWD="${2:-}"; shift 2 ;;
    --output-format) OUT_FORMAT="${2:-}"; shift 2 ;;
    --streaming) STREAMING=1; shift ;;
    --follow) FOLLOW=1; STREAMING=1; shift ;;
    --herdr) HERDR_MODE="on"; shift ;;
    --no-herdr) HERDR_MODE="off"; shift ;;
    --no-setsid) NO_SETSID=1; shift ;;
    --attach-job) ATTACH_JOB="${2:-}"; shift 2 ;;
    --web) WEB="${2:-}"; shift 2 ;;
    --always-approve) ALWAYS_APPROVE=1; shift ;;
    --sandbox)
      SANDBOX="${2:-}"
      case "$SANDBOX" in
        read-only|workspace-write|danger-full-access) ;;
        *) die "invalid --sandbox: '${SANDBOX}' (read-only|workspace-write|danger-full-access)" ;;
      esac
      shift 2 ;;
    --prompt-file) PROMPT_FILE="${2:-}"; shift 2 ;;
    --background) BACKGROUND=1; shift ;;
    --brief) BRIEF="${2:-}"; shift 2 ;;
    --label) LABEL="${2:-}"; shift 2 ;;
    --stall-ms) STALL_MS="${2:-}"; shift 2 ;;
    --state) STATE_FILTER="${2:-}"; shift 2 ;;
    -n|--limit) LIMIT="${2:-}"; shift 2 ;;
    -f) FOLLOW=1; shift ;;   # tail -f (--follow is handled above, with --streaming)
    -h|--help) usage; exit 0 ;;
    --) shift; PROMPT="$*"; break ;;
    -*)
      die "unknown flag: $1"
      ;;
    *)
      # positional job id for status/result/cancel/wait/tail
      if [[ -z "$JOB_ID_ARG" && "$CMD" != "run" && "$CMD" != "list" && "$CMD" != "reconcile" ]]; then
        JOB_ID_ARG="$1"; shift
      elif [[ -z "$PROMPT" && -z "$PROMPT_FILE" && "$CMD" == "run" ]]; then
        PROMPT="$1"; shift
      else
        die "unexpected arg: $1"
      fi
      ;;
  esac
done

case "$CMD" in
  run) cmd_run ;;
  list) cmd_list ;;
  status) cmd_status ;;
  result) cmd_result ;;
  cancel) cmd_cancel ;;
  wait) cmd_wait ;;
  tail) cmd_tail ;;
  reconcile) cmd_reconcile ;;
  *) usage; die "unknown command: $CMD" ;;
esac
