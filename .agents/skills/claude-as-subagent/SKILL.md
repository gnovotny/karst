---
name: claude-as-subagent
description: Use when a NON-Claude-Code agent (Grok, Codex, …) should delegate to the Claude Code CLI as a headless subagent worker — free-form consult, structured review (code/design/plan, optional adversarial), or implement a task; also when tracking background Claude worker jobs (status, stall, cancel). Triggers include second opinion, Claude worker review, hand off to a claude job, job board, or run claude on a plan item. NEVER use this skill if you ARE Claude Code — use the built-in Agent/Task tool instead.
---

# Claude Code as subagent (CLI only)

**Not for Claude Code itself.** If you are Claude Code, do **not** invoke this skill — shelling out to `claude -p` from inside Claude Code is pure recursion. Use the built-in `Agent`/`Task` tool for subagents, or `grok-as-subagent` / `codex-as-subagent` for a genuinely different worker.

**Status:** in-repo **temporarily for sharing** (until further notice). Canonical tree: `.agents/skills/claude-as-subagent/`. Sibling of `codex-as-subagent` — same job-registry design, different worker.

**Orchestrator:** any main agent that is **not** Claude Code (Grok, Codex, …).  
**Worker:** **Claude Code CLI** (`claude` on PATH, non-interactive `claude -p`) — not the Anthropic HTTP API.

Core rule: same binary, two postures — **read-only tool set** (consult / review) vs **write-approved** (implement). Unlike Codex there is **no OS sandbox**: read-only means the mutating tools are absent from the session; implement means edits/Bash are auto-approved. Fence scope in the brief.  
**Overview:** job registry under `~/.claude/subagent-jobs/` (never in the repo; **not** `~/.claude/jobs/`, Claude Code owns that) + native session resume (`claude -p --resume <session_id>`).

## Prerequisites

```bash
command -v claude && claude --version
# if needed: run `claude` once interactively to authenticate
SCRIPT=.agents/skills/claude-as-subagent/scripts/invoke-claude.sh
"$SCRIPT" --help
```

## Mode picker

| Need | Mode | Posture |
|------|------|---------|
| Open question / tradeoff | **consult** | read-only tool set |
| Grade artifact or change set | **review** | read-only tool set |
| Do the work | **implement** | acceptEdits + Bash allowed |

**Review** = target + **flavor** (`standard` \| `adversarial`) + **lens** (`code` \| `design` \| `plan`). Not code-only — plans and design docs are first-class.

| Prefer **consult** | Prefer **review** |
|--------------------|-------------------|
| No fixed artifact to grade | Diff, plan, ADR, design to evaluate |

## Script commands

```bash
S=.agents/skills/claude-as-subagent/scripts/invoke-claude.sh

# Foreground OUTSIDE herdr (blocks; prints only when done). Inside herdr these
# auto-place into a pane and return immediately -- see the herdr block below.
# `run` needs --mode; the consult/review/implement shorthands set it themselves.
$S run --mode consult --brief "retry loop" -- "Is this retry loop sound?"
$S review --flavor adversarial --lens plan --file plan.md -- "Sequencing?"
$S implement --brief "parity P3" -- "Task: … Success: …"

# Inside herdr (HERDR_ENV=1): a plain `run` auto-places the job in its own
# herdr pane, where it appears as a live `claude` agent the human can watch.
# Returns immediately with { job_id, herdr: { tab_id, pane_id } }.
$S run --mode consult --brief "cow snapshots" -- "How does COW snapshotting work?"
$S wait j-…            # collect when it finishes
herdr pane read w7:p3 --source visible --lines 40   # watch it

# Outside herdr ONLY: run in the FOREGROUND with --follow, under a Claude Code
# background task (Bash run_in_background:true). Assistant messages stream into
# the task output as they complete; the harness notifies on exit. Inside herdr,
# --follow suppresses pane placement — no `claude` agent appears in the sidebar.
$S run --mode consult --follow --brief "cow snapshots" -- "How does COW snapshotting work?"

# Background fleet (detached; poll with list/status/tail)
$S run --mode review --background --streaming --brief "wt review" --scope working-tree -- "Focus authz"
# → prints JSON { job_id, state, dir, commands }

$S list --cwd .                 # board for this repo
$S status                       # same as list
$S status j-…                   # one job + stalled_hint + paths
$S tail j-… -f                  # stream stdout log (JSONL events)
$S wait j-…                     # block until terminal state, print result
$S result j-…                   # final text (errors if still running)
$S cancel j-…                   # SIGTERM process group
$S reconcile --cwd .            # mark dead "running" jobs failed/timeout/…
```

**Job files** (per id): `~/.claude/subagent-jobs/<id>/{meta.json,prompt.txt,stdout.log,stderr.log,result.txt,pid,exit_code}`. The final text comes from the stream-json `result` event (the CLI's own final-answer channel), with the last assistant text message as fallback; `result.txt` holds it.

### Run flags (summary)

| Flag | Notes |
|------|--------|
| `--background` | Detach; return `job_id` immediately |
| `--streaming` | JSONL event log (`claude -p --output-format stream-json --verbose`) for richer logs / stall detection |
| `--follow` | Foreground: decode assistant messages to stdout **live** (implies `--streaming`). Raw JSONL still lands in `stdout.log`; thinking/tool/hook events are dropped. Mutually exclusive with `--background`. |
| `--herdr` / `--no-herdr` | Run the job in its own herdr pane so it shows as a live `claude` agent. **Auto** when `HERDR_ENV=1` and neither `--follow` nor `--background` was given. Returns immediately; collect with `wait` / `result`. |
| `--brief` / `--label` | Ledger one-liners for `list` |
| `--timeout-ms` | Wall-clock (default 480000); becomes exit 124 / state `timeout` |
| `--stall-ms` | `status` idle-stdout heuristic (default 300000) |
| `--scope working-tree\|branch` | Review git context |
| `--model` / `--effort` | `claude --model` (alias or full id) / `claude --effort low\|medium\|high\|xhigh\|max`. **No `--model` means the user's default model — possibly the most expensive one. Pass `--model sonnet` or `haiku` for cheap consults.** |
| `--always-approve` | Implement only: `--dangerously-skip-permissions` (default implement posture is `--permission-mode acceptEdits` + Bash allowed — prefer the default) |

No `--check` / `--max-turns` (not wired). `claude -w` (worktrees) exists but is not wired either: isolation for parallel implement jobs stays the orchestrator's job (git worktrees).

### Claude-specific caveats (vs the codex sibling)

- **No OS sandbox.** Consult/review read-only is a `--tools` whitelist (mutating tools absent from the session) + `--disallowedTools` belt-and-braces — strong, but not kernel-enforced. Implement's default is approval-level only: `acceptEdits` + all Bash auto-allowed. Nothing blocks `git push` or network at the OS level — the brief must fence scope, and the implement preamble forbids git mutations by default.
- **The worker inherits the user's Claude Code config**: repo CLAUDE.md, settings, hooks, plugins, skills. In house repos that is a feature (house rules apply to the worker); it also means startup context is heavier than a bare API call.
- **Cost:** worker sessions bill like any Claude Code session; default model is whatever the user last set. Say `--model` explicitly for fleets.

## Orchestrator protocol

### Single job (simple) — default: make it visible

**There is no default `--mode`.** `run` without it exits 1. Either pass
`--mode consult|review|implement`, or use the shorthand `$S consult …` /
`$S review …` / `$S implement …`, which sets the mode from the subcommand.

1. Pick mode; write a **self-contained** brief.  
2. Launch it so a human can watch. **Branch on `HERDR_ENV`** — do not mix the
   two recipes:
   - **`HERDR_ENV=1`** → plain `run` with **no** `--follow` and **no**
     `--background`. Either flag silently suppresses pane placement, and no
     `claude` agent appears in the sidebar. Plain `run` auto-places the job in a
     new pane as a live `claude` agent and returns immediately with `job_id` +
     `herdr.pane_id`. Collect with `wait` / `result`, then close the tab.
   - **`HERDR_ENV` unset** → `run --follow` under Bash
     `run_in_background: true`. Prose streams into the Claude Code task output;
     the harness re-invokes you on exit.
3. Consult/review → synthesize; **do not auto-apply**.  
4. Implement → **re-run success checks** yourself; keep charter/worklog on the orchestrator.

**Do not** pair `--follow` with the script's own `--background`: that detaches the
job, leaving no stdout to follow, and puts the process under two supervisors.
The orchestrator supervises; `~/.claude/subagent-jobs/` is the artifact store.

If herdr placement fails (workspace renumbered or gone), the script warns and
degrades to `--follow` rather than a silent blocking run — you always get one
surface or the other. **Never** let a job run with neither.

### Fleet / long jobs (maintain the overview)

> `--background` is **blind by design**: it detaches, so there is no pane and no
> streaming output — only the registry. Use it for fleets you intend to poll, not
> for a single job a human is waiting on. Inside herdr it also **suppresses**
> auto-placement, so no `claude` agent appears.

1. **Spawn** with `--background --brief "…" --streaming`. Record `job_id` in your notes.  
2. **Poll** `$S status j-…` or `$S list --cwd .` every few minutes (or when the user asks).  
3. **Stalled:** `stalled_hint: true` or state `running` + pid dead → `$S reconcile`, then `cancel` / re-dispatch.  
4. **Progress:** `$S tail j-…` (or `-f` in a monitored shell).  
5. **Collect:** `$S result j-…` when state is `done` / `failed` / `timeout` / `cancelled`.  
6. **Cancel:** `$S cancel j-…` if superseding work.  
7. **Native Claude Code view (human or extra signal):**  
   - `meta.session_id` when present → `claude -p --resume <id> "<follow-up>"`  
   - session transcripts under `~/.claude/projects/<cwd-slug>/`  

### Job states

| state | Meaning |
|-------|---------|
| `starting` / `running` | In flight |
| `done` | exit 0 |
| `failed` | non-zero |
| `timeout` | wall-clock |
| `cancelled` | `cancel` command |
| `running` + `stalled_hint` | pid alive, stdout idle > `--stall-ms` |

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

- **No `setsid`.** It strips claude's controlling terminal and herdr stops seeing it.
  Pane jobs pass `--no-setsid`; `cancel` still works via the recorded `pgid`.
- **No `timeout` wrapper.** herdr descends through shells (`bash`) but **not**
  through `timeout`, so `timeout … claude` hides the agent. Pane jobs enforce the
  wall-clock with a watchdog instead, preserving exit 124 / state `timeout`.

Caveats — the agent label is **process-based and lives only as long as claude**:

- `agent_status` reads `idle` (not `working`) for these jobs — claude -p is
  non-interactive, so herdr's status heuristics do not fire.
- Detection appears a few seconds in, once claude has actually spawned; a very
  short job may never show a `claude` agent at all.
- The moment claude exits, the agent label **disappears entirely** (it never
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
| API "ask Anthropic" / MCP | `claude` CLI + this script only |
| Implement for a design question | consult / review |
| Background with no `list`/`status` | You lose the overview — always keep `job_id` |
| Trusting `running` without reconcile | Dead pid → `reconcile` |
| Auto-merging consult findings | Orchestrator/human decides |
| Skipping re-test after implement | Re-run success checks |
| `--always-approve` by default | acceptEdits + Bash is already permissive; skipping ALL permission checks is for externally-sandboxed environments only |
| Fleet without `--model` | Every worker bills at the user's default model — pin `--model sonnet`/`haiku` unless the task needs more |

## Red flags

- "Quick opinion" + `--always-approve` → wrong mode  
- Empty result / exit 124 → timeout; report, don't invent answer  
- Multiple implement jobs on the same paths without isolation → conflict risk  
