---
name: codex-as-subagent
description: Use when a NON-Codex agent (Claude Code, Grok, …) should delegate to the OpenAI Codex CLI as a subagent — free-form consult, structured review (code/design/plan, optional adversarial), or implement a task; also when tracking background Codex jobs (status, stall, cancel). Triggers include second opinion, Codex review, hand off to Codex, job board, or run codex on a plan item. NEVER use this skill if you ARE the Codex CLI — use your own subagents instead.
---

# Codex as subagent (CLI only)

**Not for Codex itself.** If you are the OpenAI Codex CLI, do **not** invoke this skill — self-delegation buys no second opinion and no fresh context. Use your own subagent mechanism, or `claude-as-subagent` / `grok-as-subagent` for a genuinely different worker.

**Status:** in-repo **temporarily for sharing** (until further notice). Canonical tree: `.agents/skills/codex-as-subagent/`. Sibling of `claude-as-subagent` — same job-registry design, different worker.

**Orchestrator:** any main agent that is **not** Codex (Claude Code Opus / Fable, Grok, …).  
**Worker:** **OpenAI Codex CLI** (`codex` on PATH, non-interactive `codex exec`) — not the OpenAI HTTP API.

Core rule: same binary, **mode picks the job, `--always-approve` picks the powers**. Without it, consult / review sit behind an OS-level `read-only` sandbox. With it, every mode can write and execute — for consult / review that means the worker can **write probe files and run them**, so findings are executed rather than argued (see [Probing reviews](#probing-reviews)). `--sandbox` overrides the posture explicitly in any mode.  
**Overview:** job registry under `~/.codex/jobs/` (never in the repo) + native session resume (`codex exec resume <id>`).

## Prerequisites

```bash
command -v codex && codex --version
# if needed: codex login
SCRIPT=.agents/skills/codex-as-subagent/scripts/invoke-codex.sh
"$SCRIPT" --help
```

## Mode picker

| Need | Mode | Sandbox (default → with `--always-approve`) |
|------|------|---------|
| Open question / tradeoff | **consult** | read-only → bypassed, probes only |
| Grade artifact or change set | **review** | read-only → bypassed, probes only |
| Do the work | **implement** | workspace-write → bypassed |

"Probes only" is a **prompt-level fence, not a sandbox**: the worker is told to write
only `probe-<short-job-id>-*` files, never to touch a file it did not create, never to
run a writing git command, and to clean up. Under the grant it has real write access —
so check `git status` after collecting.

**Review** = target + **flavor** (`standard` \| `adversarial`) + **lens** (`code` \| `design` \| `plan`). Not code-only — plans and design docs are first-class.

| Prefer **consult** | Prefer **review** |
|--------------------|-------------------|
| No fixed artifact to grade | Diff, plan, ADR, design to evaluate |

## Script commands

```bash
S=.agents/skills/codex-as-subagent/scripts/invoke-codex.sh

# Without --follow, a foreground launch outside herdr blocks and prints when
# done; inside herdr it auto-places into a pane and returns after launch.
# `run` needs --mode; the consult/review/implement shorthands set it themselves.
$S run --mode consult --brief "retry loop" -- "Is this retry loop sound?"
$S review --flavor adversarial --lens plan --file plan.md -- "Sequencing?"
$S implement --brief "parity P3" -- "Task: … Success: …"

# Inside herdr (HERDR_ENV=1), preferred for one job: --follow places the job
# in a visible pane and keeps the caller open until completion, so the agent
# harness reliably wakes up with the result.
$S run --mode consult --follow --brief "cow snapshots" -- "How does COW snapshotting work?"
herdr pane read w7:p3 --source visible --lines 40   # watch it

# Outside herdr, run in the FOREGROUND with --follow under a Claude Code
# background task (Bash run_in_background:true). Agent messages stream into the
# task output as they complete; Claude Code notifies on exit.
$S run --mode consult --follow --brief "cow snapshots" -- "How does COW snapshotting work?"

# Background fleet: inside herdr every job still gets a pane. Start a managed
# `wait` follower for each returned job_id so the harness wakes on completion.
$S run --mode review --background --streaming --brief "wt review" --scope working-tree -- "Focus authz"
# → prints JSON { job_id, state, dir, commands }
$S wait j-…            # run as a harness-managed background task

$S list --cwd .                 # board for this repo
$S status                       # same as list
$S status j-…                   # one job + stalled_hint + paths
$S tail j-… -f                  # stream stdout log (JSONL events)
$S wait j-…                     # block until terminal state, print result
$S result j-…                   # final text (errors if still running)
$S cancel j-…                   # SIGTERM process group
$S reconcile --cwd .            # mark dead "running" jobs failed/timeout/…
```

**Job files** (per id): `~/.codex/jobs/<id>/{meta.json,prompt.txt,stdout.log,stderr.log,last_message.txt,result.txt,pid,exit_code}`. `last_message.txt` is written verbatim by `codex exec -o` and is the preferred result channel; `result.txt` is derived from it.

### Run flags (summary)

| Flag | Notes |
|------|--------|
| `--background` | Return `job_id` immediately. Inside herdr the job still gets a pane; start a separate managed `wait` follower for completion notification. Outside herdr it detaches. |
| `--streaming` | JSONL event log (`codex exec --json`) for richer logs / stall detection |
| `--follow` | Preferred for one job. Inside herdr: place in a pane and wait until completion, keeping the harness follower alive. Outside herdr: decode agent messages to stdout live. Implies `--streaming`; mutually exclusive with `--background`. |
| `--herdr` / `--no-herdr` | Inside `HERDR_ENV=1`, every job gets its own visible `codex` pane by default, including `--follow` and `--background`; only `--no-herdr` opts out. |
| `--brief` / `--label` | Ledger one-liners for `list` |
| `--timeout-ms` | Wall-clock (default 1800000); becomes exit 124 / state `timeout` |
| `--stall-ms` | `status` idle-stdout heuristic (default 300000) |
| `--scope working-tree\|branch` | Review git context |
| `--model` / `--effort` | `codex exec -m` / `model_reasoning_effort` config |
| `--always-approve` | **All modes.** Passes `--dangerously-bypass-approvals-and-sandbox` (`codex exec` also accepts this, undocumented, as `--yolo`). Consult/review additionally swap in the probe fence + EXECUTED/UNVERIFIED reporting contract. Omit for a reasoning-only worker. |
| `--sandbox read-only\|workspace-write\|danger-full-access` | Explicit `codex -s` override, any mode. **Wins over `--always-approve`.** `--sandbox read-only` also drops the probe fence — no point promising probes the worker cannot run. |

No `--check` / `--worktree` / `--max-turns`: the Codex CLI has no equivalents. Isolation for parallel implement jobs is the orchestrator's job (git worktrees).

## Orchestrator protocol (Claude)

### Single job (simple) — default: make it visible

**There is no default `--mode`.** `run` without it exits 1. Either pass
`--mode consult|review|implement`, or use the shorthand `$S consult …` /
`$S review …` / `$S implement …`, which sets the mode from the subcommand.

1. Pick mode; write a **self-contained** brief.  
2. Launch it so a human can watch and the harness resumes on completion:
   - **`HERDR_ENV=1`, one job** → use `--follow` under Bash
     `run_in_background: true`. The job runs in a new visible `codex` pane while
     the outer follower waits on the registry; when it exits, the harness
     re-invokes you with the result. This is the preferred path.
   - **`HERDR_ENV=1`, fleet** → use `--background` for each launch. Every job
     still gets a pane and returns its `job_id` immediately. Start a separate
     Bash `run_in_background: true` call running `$S wait <job_id>` for each job;
     those waiters, not herdr callbacks or polling, provide completion delivery.
   - **`HERDR_ENV=1`, plain run** → also gets a pane and returns immediately,
     but has no completion follower. Use it only when you will explicitly manage
     `wait`; `--no-herdr` is the sole pane opt-out.
   - **`HERDR_ENV` unset** → `run --follow` under Bash
     `run_in_background: true`. Prose streams into the Claude Code task output;
     the harness re-invokes you on exit.
3. Consult/review → synthesize; **do not auto-apply**. If it ran with
   `--always-approve`, also re-run the UNVERIFIED claims yourself and `git status`
   the tree — see [Probing reviews](#probing-reviews).  
4. Implement → **re-run success checks** yourself; keep charter/worklog on Claude.

**Do not** pair `--follow` with the script's own `--background`: that detaches the
job, leaving no stdout to follow, and puts the process under two supervisors.
Claude Code supervises; `~/.codex/jobs/` is the artifact store.

If herdr placement fails (workspace renumbered or gone), the script warns and
degrades to live `--follow` for a waiting caller or to a detached registry job
for explicit `--background`. **Never** let a job run with neither a pane,
follower, nor a recorded background job.

### Fleet / long jobs (maintain the overview)

> `--background` returns immediately. Inside herdr it still creates a visible
> pane; outside herdr only the registry remains. It does not itself notify the
> orchestrator on completion, so pair every fleet job with a managed `wait`
> follower. Prefer `--follow` for a single job.

1. **Spawn** with `--background --brief "…" --streaming`. Record `job_id` in your notes.  
2. **Follow completion** with `$S wait j-…` under the harness's background-task mechanism. Use `$S status j-…` or `$S list --cwd .` only for diagnostics or user-requested progress.
3. **Stalled:** `stalled_hint: true` or state `running` + pid dead → `$S reconcile`, then `cancel` / re-dispatch.  
4. **Progress:** `$S tail j-…` (or `-f` in a monitored shell).  
5. **Collect:** `$S result j-…` when state is `done` / `failed` / `timeout` / `cancelled`.  
6. **Cancel:** `$S cancel j-…` if superseding work.  
7. **Native Codex view (human or extra signal):**  
   - `meta.session_id` (the thread id) when present → `codex exec resume <id>`  
   - session transcripts under `~/.codex/sessions/`  

### Job states

| state | Meaning |
|-------|---------|
| `starting` / `running` | In flight |
| `done` | exit 0 |
| `failed` | non-zero |
| `timeout` | wall-clock |
| `cancelled` | `cancel` command |
| `running` + `stalled_hint` | pid alive, stdout idle > `--stall-ms` |

### Probing reviews

```bash
$S review --always-approve --flavor adversarial --scope working-tree \
  --brief "authz seam" -- "Can the fail-closed guard be defeated? Prove it."
```

**Why this is the default posture for anything security- or invariant-shaped.** A
sandboxed reviewer can only reason over source: it cannot run the suite, reproduce the
state, or execute the attack — and reasoning systematically under-rates live fail-opens.
Ask for the property to be *defeated*, executably, and make the probe the deliverable.

**Why the grant bypasses the sandbox rather than using `workspace-write`.** In this repo
the codex sandbox is itself a failure source: workers die importing `server-host`'s
`host.ts`, and git-dependent lints fail under it. A confined probe then fails on the
sandbox instead of on the defect, which reads as a false negative. Pass
`--sandbox workspace-write` when you want confinement more than working probes.

What the grant adds to the prompt:

- probe files named `probe-<short-job-id>-*` (unique per job, so two concurrent
  reviewers of one tree cannot collide);
- **never modify or delete a file it did not create** — mutation testing goes through a
  scratch copy, because the tree may be another session's uncommitted work;
- no writing git commands (`commit`/`add`/`checkout`/`stash`/`reset`/`clean`/…);
- delete probes before finishing; report any deliberately left behind;
- every must-fix tagged **EXECUTED** (command + real output) or **UNVERIFIED**, with
  harness failures (sandbox, network, host imports) explicitly not counted as defects;
- findings still go **in the final message** — a findings file it writes is not
  collected (only `last_message.txt` is).

**Collecting one:** treat UNVERIFIED items as candidate claims and run them yourself.
Then `git status` before you commit anything — a leftover `probe-*` file is the expected
residue, an edit to a tracked file is an **incident** (re-verify that file against
`git diff` and tell its owner).

### Implement brief recipe

```text
Goal: …
Scope (paths/packages only): …
Constraints: …
Success checks (commands): …
Out of scope: …
```

### herdr placement (how it works, and how to not break it)

herdr labels a pane with an agent by walking that pane's **process tree**. Two
constraints follow, both load-bearing:

- **No `setsid`.** It strips codex's controlling terminal and herdr stops seeing it.
  Pane jobs pass `--no-setsid`; `cancel` still works via the recorded `pgid`.
- **No `timeout` wrapper.** herdr descends through shells (`bash`) but **not**
  through `timeout`, so `timeout … codex` hides the agent. Pane jobs enforce the
  wall-clock with a watchdog instead, preserving exit 124 / state `timeout`.

Caveats — the agent label is **process-based and lives only as long as codex**:

- `agent_status` reads `idle` (not `working`) for these jobs — codex exec is
  non-interactive, so herdr's status heuristics do not fire.
- Detection appears a few seconds in, once codex has actually spawned; a very
  short job may never show a `codex` agent at all.
- The moment codex exits, the agent label **disappears entirely** (it never
  reaches `done`), while the pane is **not** auto-closed. A finished job
  therefore looks like "a tab with no agent" — that is normal, not a failure.
  Judge the job by `status`/`result`, never by the sidebar. After collecting,
  close with `herdr tab close <tab_id>`.
- herdr ids compact when tabs close — always re-read them, never reuse a
  remembered id.
- `herdr pane read --source recent` returns nothing until the pane has actually
  scrolled; use `--source visible` for fresh panes.

**`$HERDR_WORKSPACE_ID` goes stale.** herdr renumbers workspaces as they close,
so a long-lived session's env var can name a workspace that no longer exists.
The script resolves its workspace from `$HERDR_PANE_ID` and verifies it is live.
It always passes `--workspace` explicitly: `herdr tab create` without it targets
the **focused** workspace, which may belong to a different session.

### House repos (Karst)

Never invent GitHub issues / `.scratch/` when backlog/charter/worklog is the tracker.

## Common mistakes

| Mistake | Fix |
|---------|-----|
| API "ask OpenAI" / MCP | `codex` CLI + this script only |
| Implement for a design question | consult / review |
| Background with no `list`/`status` | You lose the overview — always keep `job_id` |
| Trusting `running` without reconcile | Dead pid → `reconcile` |
| Auto-merging consult findings | Orchestrator/human decides |
| Skipping re-test after implement | Re-run success checks |
| Reporting a sandbox/network failure as a defect | Harness artifact — mark UNVERIFIED, re-run unconfined |

## Red flags

- Security / fail-closed review **without** `--always-approve` → the reviewer can only argue, not attack; its findings are unverified by construction  
- A probing reviewer's report with **no commands run** → treat every finding as UNVERIFIED and run the probes yourself  
- Tracked files modified after a probing review → **incident**, not cleanup: the fence was crossed  
- Empty result / exit 124 → timeout; report, don't invent answer  
- Multiple implement jobs on the same paths without isolation → conflict risk  
