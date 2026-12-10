# Verification

Read this before writing or running tests, or reporting CI/tree status.

## Evidence and status

- Ordinary task completion needs the smallest deterministic command that exercises the changed
  behavior, plus affected tests when source changed. A selected run is task evidence; report it as
  a subset, never as "the suite is green."
- Run full CI only when the user asks for CI/tree status, when changing CI/job execution or test
  collection (`.github/workflows/ci.yml`, `scripts/ci-local.mjs`, `scripts/test-select.mjs`, root or
  Vitest configs), or at a merge/integration checkpoint.
- A local CI job is green only when it executes and passes on the exact named tree. A push is not
  required. Ordinary task completion does not imply whole-tree status.
- Avoid duplicate evidence on one tree. Re-run when relevant inputs changed, a failure needs
  diagnosis, or the command answers a different question.
- After a targeted fix, rerun its owning and directly affected test files. A full default lane, with
  a `main` baseline, runs once per checkpoint to find hidden regressions; repeating it (about 20
  minutes) after each small fix adds no evidence.
- A subagent runs only the test files that own the changed behavior, plus the touched packages'
  `pnpm --filter <package> typecheck` (tsrs, as CI runs; plain `tsc --noEmit` on project-service
  exceeds Node's default heap), and reports them as a subset. Full lanes (`pnpm test:all`, `pnpm test:slow`,
  `pnpm test:browser`, `node scripts/test-select.mjs --full`, `node scripts/ci-local.mjs test`)
  run only from the main session when the user asks: one takes up to an hour, and the subagent
  receives no messages until it ends. When `pnpm test` prints `FULL` in a subagent, it runs the
  owning files instead. A brief that may run tests states this rule and names those files.
- A change to a contract (what an operation returns, aborts, reuses or delivers) also reruns the tests that
  encode the old behavior: name it, grep every lane's tests (default, slow, browser) for fakes and assertions built on
  it, and run those files in their lanes. Focused tests miss them; a full CI replay finds them late.
- A test run leaves tracked files unchanged. Measurement tests run only under
  `KARST_RECORD_MEASUREMENTS=1` and print their numbers or write them outside the tree; set it only
  when a task asks for a measurement.
- Test files have no minimum case count. Choose boundaries by behavior and verify collection through
  the existing test configuration. A quota of assertions or cases is not evidence of coverage.
- Prompt changes need editorial review, factual/example checks, and exact current-byte delivery
  checks. The compiler owns readable prompt snapshots; downstream tests verify correspondence
  without maintaining another copy of the prose or a manually pinned digest.

## Test commands

- `pnpm test` selects staged, unstaged, and untracked worktree paths against `HEAD`. It runs tests
  whose import graph reaches live source/test changes, ignores prose that is not executable input,
  and projects proven prose file reads onto their graph-visible executable readers. It widens when
  that projection cannot prove a safe subset. Report its `SUBSET` banner. The conservative legacy
  scope is `node scripts/test-select.mjs --since-full`.
- There are four Vitest lanes. `pnpm test:all` runs the default project only. `pnpm test:slow`
  collects `SLOW_TESTS` and `pnpm test:browser` collects `BROWSER_TESTS`, both from
  `vitest.shared.ts`. `pnpm test:solid-kernel` runs every `@karst/solid-kernel` test (the vendored
  upstream Solid suite and Karst's kernel tests); the default lane collects none of them. Run it
  when that package changes; `pnpm test` prints the command when it sees a solid-kernel path. CI
  runs it, then the Solid ecosystem diff, in the `solid-kernel` job on workflow
  dispatch only, not on push or pull request; `node scripts/ci-local.mjs solid-kernel` replays the
  job. The `css-vite-oracle` job (Tailwind's Vite plugin against Karst's Oxide scan) is dispatch-only
  as well; `pnpm test` names it when a `packages/style-engine/`, `tools/tailwind-vite-oracle/` or NF
  printer path changes. `FULL` printed by `test-select.mjs` means the default project,
  not the other lanes. Every test that opens the browser harness (`openHarness`) or launches Chrome belongs
  in `BROWSER_TESTS`, even when it is skipped unless a flag is set; the default and slow lanes start
  no browsers. Each lane sizes its shared pool once, when its config loads
  (`memoryCappedWorkers`, `vitest.shared.ts`): a CPU share (75% for the default and slow lanes, 50%
  for the browser lane), narrowed to one worker per 1 GB (default, slow) or 3.5 GB (browser) of
  available memory. A CLI `--maxWorkers` replaces an off-default lane's cap.
  Passing tests' console output is dropped (`silent: "passed-only"`).
- Every lane's test workers, and the host children and Workers they start, share one Node compile
  cache that persists across runs: `.karst/test-fixtures/node-compile-cache`, or a
  `NODE_COMPILE_CACHE` the shell sets (`TEST_COMPILE_CACHE`, `vitest.shared.ts`). Node rejects an
  entry whose source changed; global setup removes entries written more than a day ago. For a cold
  module load, remove the directory or set `NODE_DISABLE_COMPILE_CACHE=1`.
  Inspect offline selection with `node scripts/test-select.mjs plan --files <paths>`; its cover
  line names every lane command the set needs.
- `pnpm test:loopback` (`vitest.loopback.config.ts`) is not a collection lane: it runs
  `LOOPBACK_TESTS` (`vitest.shared.ts`), which stay in their own lane too, again with
  `KARST_BOUNDARY_MODE=loopback`. Their runtimes then open in loopback boundary mode, where every
  authoring-serving member crosses a real `MessageChannel` (`boundary-mode.ts`,
  `test/helpers/boundary-mode.ts`). The config refuses a member that does not exist, since the
  lane census does not see this lane. A change to the boundary or to a member's arguments or answer runs both modes. CI runs it last in
  the `test` job. Every other lane sets `KARST_BOUNDARY_MODE=direct` (`sharedTest.env`), although
  `karst start` defaults to `worker`: a `worker` case names `boundaryMode: "worker"`, and an
  installed release's service runs its own default. In those lanes a mode set in the shell wins,
  but only the `WORKER_TESTS` files run under `KARST_BOUNDARY_MODE=worker`: most in-process suites
  pass function seams a Worker refuses, and `test/helpers/boundary-mode.ts` throws for `worker`.
  The browser lane's journeys inherit neither: the page's supervisor builds the service process's
  environment, so they run `worker` unless a step passes the supervisor's harness-only
  `boundaryMode`.
- `pnpm test:worker` (`vitest.worker.config.ts`) is the same kind of re-run: `WORKER_TESTS`
  (`vitest.shared.ts`), product journeys with data-only dependencies, again with
  `KARST_BOUNDARY_MODE=worker`, authoring in its Worker. A change to how the native service starts
  or to the Worker's input runs it. CI runs it after the loopback run.
- `node scripts/test-memory-sample.mjs --out <dir> -- <lane command>` reports each test file's peak
  memory (PSS of its worker, Chrome and other children).
- `node scripts/ci-local.mjs test` is the authority for a full CI-test claim, with
  `node scripts/ci-local.mjs solid-kernel` for the solid-kernel lane. It refuses to run on a Node other than the
  `.nvmrc` pin (exit 2), which hosted CI gets from `actions/setup-node`. The `test` job runs the
  default, slow and browser lanes and then the loopback and worker runs, in that order; each lane runs even when an earlier one is red
  (`if: always()`), and the job fails if any lane does. The `checks` job runs every check the same
  way.
- In the default lane, packages in `SHARED_WORKER_DIRS` (`vitest.config.ts`) share workers, so module
  state can carry between files; a test that changes shared state restores it. Any file there
  containing `vi.mock` or `vi.doMock` moves to `<package> (isolated)`, because a shared worker has
  already loaded the real module; `@isolated-worker` in a comment does the same and states why.
  Package-local `pnpm --filter <package> test` stays isolated.
- To run one package's default-lane files, use `pnpm vitest run --project <name>` from the root (as
  `@karst/chat`) or `vitest run` inside the package. `--config packages/<pkg>/vitest.config.ts` from
  the root also runs only that package: each package config sets `root` to its own directory.
- No `pnpm` test command runs the gates. `node scripts/ci-local.mjs checks` derives gate steps from
  `ci.yml`; `node scripts/ci-local.mjs --list` shows every replayable job.
- The script lane (`pnpm test:scripts`) runs every `scripts/*.test.mjs` and every
  `tools/**/*.test.mjs` outside `node_modules`; tools are not workspace packages, so no Vitest lane
  reaches their tests. After changes to `scripts/`, `tools/`, `package.json`, workflow, or
  configuration input, run `pnpm test:scripts:changed`. If it selects nothing, run the owning
  command directly. The full `pnpm test:scripts` lane belongs to full `checks` evidence.
- `pnpm test:cost` is a sample, not status. It ranks the named Vitest reports and script-child
  timings under `.vitest-reports`; file-count exposure is an import-cost proxy, not measured time.

## Expensive tests

These rules apply to every test in every lane, existing files included. A file that breaks them is
a defect; fix it when you change the file.

- Start the real stack (project service, host child, installed checker, Chrome, Pi, browser runtime) once per
  file or `describe`, not per case. A case starts its own only when it needs fresh state, and says
  which. Share one browser per file with a fresh context per case. Memoize compiles and
  derivations of constant inputs. Configure production timers instead of waiting them out.
- A file joins `SLOW_TESTS` only for cost that remains after that, measured on an uncontended run
  and recorded in `KNOWN-SLOW.md`. A contended or failing run is not evidence.
- A product journey asserts only what lower layers cannot. Before adding a case, search for its
  behavior (diagnostic code, refusal, recovery step). If a test on the same or a larger stack
  already asserts it, extend that test or assert only the new part.
- When a production-path proof supersedes a feasibility or prototype proof, delete the older one
  in the same change.
- When a change removes machinery, delete the tests of the removed behavior instead of porting
  them; pruning old tests is a goal. Keep a test only when its behavior survives, changing only its
  input, and delete kept cases that become redundant. A plan says "delete" for tests of removed
  paths, and the commit lists the deleted files and case counts.
- Test production paths. A test of code with no production caller is skipped with a dated reason,
  or deleted with the code.
- Experiments, measurements and qualification run behind their opt-in flags
  (`KARST_RECORD_MEASUREMENTS`, `KARST_BROWSER_QUALIFICATION`), never in routine lanes.
- A `SLOW_TESTS` comment states why the file is slow now; update it when the file changes.

## Default test database

Ordinary database-backed tests use `ensureSharedTestPostgres()` and the isolated-database helpers
in `scripts/test-postgres*.ts`; app-host adds its `DatabasePort` adapter in
`packages/app-host/test/fixtures/postgres-test-database.ts`. The helpers lazily start or reuse
one repository-wide `postgres:16-alpine` Docker container, then create a uniquely named database
for each fixture. It publishes only an ephemeral loopback port and leaves the shared container
running across test commands; fixture cleanup drops the isolated database.

Tests that explicitly prove PGlite behavior instantiate PGlite directly. In app-host, `openFreshPGlite`
(`test/fixtures/fresh-pglite.ts`) opens an empty one from a per-worker dump, about five times faster
than `new PGlite()`, whose `initdb` takes about 1 s per open. PGlite runs PostgreSQL 18 and the
shared container 16: a DDL or catalog test keeps both rows, and any other engine matrix uses
`SQL_TEST_ENGINES`, leaving the PGlite adapter to `database-port-contract`. Tests that prove managed
PostgreSQL Docker provisioning or startup own their Docker lifecycle and do not use the shared
helper. Pure tests and those two explicit cohorts do not start the shared container merely because
Vitest started. Ambient `PG*` variables do not redirect ordinary tests away from the shared Docker
instance. Explicit managed-Docker provisioning/startup proofs remain opt-in under `DOCKER_PROOFS`.

This is a test-infrastructure default only. A newly created Karst project uses SQLite unless its
configuration selects PGlite or managed PostgreSQL. The project-service helpers that read
`KARST_TEST_DATABASE_KIND` use SQLite when it is unset, and `KARST_TEST_DATABASE_KIND=pglite` selects
PGlite. A fixture that writes its own database kind keeps it.

## Generated project-service runtime fixture

Project-service integration tests consume the same frozen browser assets and embedded runtime that
release assembly produces. Its marker records a digest of the source it was built from
(`packages/` and the root manifests, test files excluded). Test global setup rebuilds the fixture
once per run when that digest differs from the checkout: the cli and project-service package configs
in the default lane, and the app-host, authoring, browser-runtime, cli, client-compiler and project-service
projects in the slow and browser lanes, including for directly selected files. A rebuild takes seconds. To
rebuild it unconditionally:

    pnpm test:fixture:project-service-runtime

The command transactionally replaces only its marker-owned output under
`.karst/test-fixtures/project-service-runtime`. Do not copy release outputs into
`packages/project-service/{frozen,runtime}`; those checkout-distribution paths are retired.

The fixture ships no library partition. A test start through `testRuntimeAuthority` or
`TEST_NODE_PROJECT_SERVICE_DEPENDENCIES` takes one from `.karst/test-fixtures/library-partitions`
(`library-partition-test-store.ts`): each distinct installed tree compiles once (3.5-6 s) and later starts of an
equal tree under another root reuse it while every answer its compile read, rewritten to the new root, holds and
the compiler's source is unchanged (about 1 s per start instead of 4.5-10 s). A compile that read a path outside
its root (an import that resolves nowhere in the tree) or whose partition names its root is not stored, so such a
tree compiles at every start. Remove the directory for cold compiles.

The browser lane's browser-runtime project also prepares and verifies the runtime image
in Vitest global setup, including for directly selected files. Browser journeys and Node differential
conformance run on the single browser runtime image.
Cold image assembly can rebuild the pinned release; it finishes before any browser case starts its
timeout. The image builds its release from the workspace source, so any source edit outside
`docs/` rebuilds it (about 3–5 minutes). Setup selects one source snapshot for the whole run
(`KARST_BROWSER_PAYLOAD_SOURCE`, printed), so edits made during the run do not rebuild it under
running cases. A failed download, install or assembly fails setup with its cause instead of consuming
every case's runtime budget. Setup prints preparation start, completion time and image identity. Non-browser subsets do not prepare it.

The edit journey runs one error/revert pair under the browser checker (Strada) with its failure, retry and durable-reopen assertions; it has no timing budget. Long browser qualification is opt-in with
`KARST_BROWSER_QUALIFICATION=1`: it runs both 10-minute browser inactivity cases. Routine CI
skips them; its pass is not long-inactivity evidence. The full real-time waits remain unchanged.

Run the qualification explicitly after preparing the fixture:

    KARST_BROWSER_QUALIFICATION=1 pnpm exec vitest run -c vitest.browser.config.ts packages/browser-runtime/harness/test/karstbox-journey.test.ts

This flag does not write measurement records; that separately requires
`KARST_RECORD_MEASUREMENTS=1`.

After code changes, cite the real exit code and scope of the verification command. When a test file
changes, run it and iterate until it passes. `pnpm test` discharges that obligation when its banner
shows the file ran; do not rerun the same file merely to duplicate evidence.

## Disposable installed test project

The repository has one installed-release proof, `packages/cli/test/installed-product.gate.test.ts`.
The browser lane collects and skips it; it runs only under `INSTALLED_PROOF=1` in the
`installed-proof` CI job (`node scripts/ci-local.mjs installed-proof`). The same job runs
`packages/cli/test/export-install.gate.test.ts` under `EXPORT_INSTALL_PROOF=1` from the same
release: native exports installed with npm from the registry (network) and served against the
Docker PostgreSQL that `scripts/test-postgres.ts` starts. `EXPORT_INSTALL_COMMIT` selects another
release commit for a hand run. Every other product journey runs on the checkout project service.
The proof builds or reuses one verified archive per HEAD commit. On a cache miss, one caller assembles and packs it while others wait on a `flock` lock.
The builder clones the selected commit into a temporary checkout and assembles there, so unrelated
dirty working-tree files neither block nor enter the archive. The proof creates its own temporary
pnpm project; it neither requires nor changes the global Karst CLI.

Set up the immutable local release for the current HEAD once:

    pnpm release:local

That command assembles, packs, caches and installs the matching `karst` executable, printing each
phase with its elapsed time on stderr. Build units are reused across commits from
`~/.local/share/karst/release-build` (about 0.5 GB), so a release after a source edit rebuilds only
the units that read the edited files. A new build keeps the ten most recently built or reused
release archives in `~/.local/share/karst/releases`, any used within 24 hours (a live-brief run marks
its arms' releases at each trial) and always the globally installed one; it
deletes the rest, with their free `<version>.lock` files. The build runs the repository's pinned
npm whatever `PATH` holds, so every caller shares one cache key. Afterwards, from any directory:

    karst create my-test-project

No Verdaccio process, environment variables or additional release command is required. The created
project copies the verified archive to `.karst-release/karst.tgz` and records a project-local
`file:` dependency. pnpm is the default manager; pass `--use-npm` only when an npm project is
specifically required. This path is only for disposable local testing. Release evidence must use the
explicit registry-backed `release-qualification` job documented in `ENVIRONMENT.md`, which proves a
pnpm project only; routine CI does not run it.
