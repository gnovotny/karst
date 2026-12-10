# AGENTS.md

This repo builds **Karst** per `docs/specs/`. You are the **builder agent**. The **product agent** — the model *inside*
Karst that authors projects through MCP — is a different actor; never conflate the two.

**Karst is** a system in which an AI agent builds and changes a running full-stack Solid application. Every change to
project or program source takes **edit → gate → deliver**: the gate admits and records the candidate revision or refuses
it, and an accepted revision reaches the server and every open browser. Database rows and `.env` secrets change outside
the gate.

## Conversational Style

- Keep answers short and concise
- No emojis in commits, issues, PR comments, or code
- No fluff or cheerful filler text
- Technical prose only, be direct
- Use concise, clear, simple language. Define unavoidable jargon before using it.
- Explain non-trivial designs and problems as: problem, concrete example or short trace, then solution. State why the
  solution is necessary and distinguish it from optional complexity.
- Prefer concrete behavior and small illustrations over abstract summaries, dense terminology, or unexplained lists of
  changes.
- When the user asks a question, answer it first before making edits or running implementation commands.
- When responding to user feedback or an analysis, explicitly say whether you agree or disagree before saying what you
  changed.

## Session start

Find the package you are touching in the routing table of **`docs/specs/README.md`**:

    grep -nF '@karst/<package>' docs/specs/README.md

Read only the spec sections its rows name; the rows also name the package's conformance tests. The overview in
`docs/specs/README.md` names the owning spec for each stage of the product loop.

Before editing a file, read the nearest `AGENTS.md` at or above its directory (`packages/helm/AGENTS.md`,
`packages/authoring-surface/AGENTS.md`); it holds that area's procedure.

Everything else — what happened in session N, why a decision was made, what an old plan said — is in
`git log` and each spec's Decisions section. Go there when you need it, not by default.


## Non-negotiable product invariants

`docs/specs/product-invariants.md` lists them; a violation stops the task. Before changing an area one governs, read
that invariant and find its owning spec through `docs/specs/README.md`.

## Build discipline

- **Trust class.** The only profile is disposable dogfood: local runs plus test and dev deployments whose browser port
  is publicly reachable, unauthenticated ([trust class](docs/specs/product-invariants.md#trust-class)). There are no
  production deployments; production serving admission is untriggered. Per seam you owe exactly **the three
  guarantees**: never silently succeed wrong · identity invariants hold · no data loss. The edge-case tail belongs to
  the authoring model via coded diagnostics and typed repair.
- **Authority policy.** The current open client tier permits ordinary browser authority; the permissive server-module
  tier permits Node ambient authority, and its project routes hold only the Karst capabilities effects analysis derives
  for them, unless the project sets
  `admission.effectsAnalysis: false`, which gives every route every Karst capability. Interpretation defaults to
  relaxed. Strict interpretation retains its injected-only rules; relaxed interpretation binds only its exact admitted
  ambient table, independently of the source owner. Apply restrictions only to the executor and tier they govern. These
  default-tier permissions are accepted policy, stated in `docs/specs/execution.md` (Ambient authority policies);
  confinement requirements in older decisions are superseded.
- **Scope discipline.** Implement the simplest design that satisfies accepted product requirements and the three
  guarantees. Existing behavior, machinery, fixtures, and compatibility do not survive by default; retain them only when
  the active task's accepted requirements or an explicit HUMAN ruling require them. Historical specs, decisions, code,
  and tests do not establish a retention obligation merely by existing. Do not add speculative infrastructure,
  exhaustive handling of exotic cases, duplicated proof, or hardening for unselected future profiles. Defer that work
  until a concrete requirement, failure, or measured risk brings it into scope.
- **Runtime efficiency.** Establish invariants at their owning boundary and preserve them by construction in internal
  code. Use validated values directly for their defined lifetime. Tie recomputation to explicit invalidation conditions
  in the current contract. Prefer removing redundant work to caching it.
- **Reuse and skip rules.** Before adding a cache, reuse path or skip rule, read
  `docs/guides/reuse-and-skip-rules.md`: a skip rule ships with a warm = cold test.
- **Package graph.** The production package graph is acyclic; `scripts/lint-package-cycles.mjs` enforces it.
- **Security review:** When a task identifies a security-shaped finding, read
  `docs/guides/security-finding-triage.md` and classify it as `FIX NOW` or `FILE` before proceeding.
- **Tests.** Group tests by the behavior they exercise. Use an existing file when it fits; a new file has no minimum
  case count. Verify that the test configuration selects it and that its cases meaningfully cover the changed behavior.
- **Worked examples.** An example walked through in a design discussion illustrates a capability; it is not the spec or
  the done criteria. Designs and plans state the general capability and its rules as the goal and cite the example as
  one test case; design for the capability, not the example's exact shape. Implementation surfaces further cases and may
  revise the design.
- **Decisions** are recorded only when irreversible or surprising, not for every choice. A decision is a bullet in the
  owning spec's Decisions section: one or two sentences naming the choice, the reason, and the rejected alternative.
- **Specs follow the code.** A spec in `docs/specs/` states what the code does now. A code change rewrites the spec
  sentences it changes, in place, and puts the history in the commit message;
  read [Writing a spec](docs/specs/README.md#writing-a-spec) before editing one. A rule the code does not implement, or
  a spec/code conflict, goes to HUMAN.

## Verification

Before writing or running tests, or reporting CI/tree status, read `docs/guides/testing.md`.

- Verify code changes with the smallest deterministic command that exercises the changed behavior.
- `pnpm test` selects tests from current worktree changes; report the printed scope.
- Default and slow tests are separate lanes.
- `node scripts/ci-local.mjs test` is the authority for a full CI-test claim.
- CI gates `pnpm format:check` (oxfmt) and `pnpm lint` (type-aware oxlint). The pre-commit hook formats staged files; a
  fresh clone's `pnpm install` enables it, an existing clone `pnpm run prepare`.

## Code Quality

- Read files in full before wide-ranging changes, before editing files you have not fully inspected (over 2,000 lines:
  read everything the edit can affect, or the whole file if you cannot bound that), and when asked to investigate or
  audit. Do not rely on search snippets for broad changes. For specs and reference documents, read the
  relevant sections in full instead; read the whole document only when the task requires it.
- **Removal authority.** Ask before removing functionality required by the active task's accepted requirements or an
  explicit HUMAN ruling, or when a concrete conflict with those requirements remains unresolved. Within the task's
  scope, code, tests, fixtures, and compatibility paths superseded, obsolete, or disposable under those requirements may
  be removed without additional confirmation. Preserve required invariants and durable data.
- **Backward compatibility.** Preserve it only when the active task's accepted requirements or an explicit HUMAN ruling
  require it. No Karst projects, histories, images or caches exist, so old data is disposable and compatibility code is
  pure cost. When a stored format, policy or path changes, convert callers and tests directly, bump the format's version
  constant, regenerate fixtures, and stop: no migration, dual format, shim, re-derivation on open, or dedicated refusal
  for old data, and no old-data decision put to the user.

## Dependency and secret safety

- Dependencies follow `docs/ENVIRONMENT.md`; treat lockfile changes as reviewed code.
- Secrets never enter the repository or logs.
- Spending money, creating external accounts and publishing packages need HUMAN sign-off first.

## Git

Multiple agent sessions may be running in this cwd at the same time, each modifying different files. Git operations that
touch unstaged, staged, or untracked files outside your own changes will stomp on other sessions' work. Follow these
rules:

Committing:

- Commit only files owned by the current task, including delegated changes you reviewed.
- Inspect `git status`, stage explicit paths, and verify `git diff --cached --name-only` contains exactly the intended
  files before committing.
- Use an informative conventional commit message (`feat:`, `fix:`, `refactor:`, `docs:`, `purge:`,
  `test:`, or `chore:`).

Never run (destroys other agents' work or bypasses checks):

- `git reset --hard`, `git checkout .`, `git clean -fd`, `git stash`, `git add -A`, `git add .`,
  `git commit --no-verify`.

If rebase conflicts occur:

- Resolve conflicts only in files you modified.
- If a conflict is in a file you did not modify, abort and ask the user.
- Never force push.
- Never rewrite history while a peer session is live.

## Shared agent skills

Cross-CLI subagent skills live in `.agents/skills/`. Never invoke the `*-as-subagent` skill for your own CLI.

## User Override

If the user's instructions conflict with any rule in this document, ask for confirmation before overriding.
