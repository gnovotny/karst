#!/usr/bin/env node
// scripts/test-select.mjs — what `pnpm test` runs (backlog #586).
//
// WHY THIS EXISTS AS A SCRIPT AND NOT AS AN INSTRUCTION. already says `--changed` is the
// inner loop, and agents kept running the full lane anyway, because `pnpm test` was the obvious
// command and every plan's exit criteria names it. That is the same failure measured for the
// authoring bar: a prose preference does not bind, so the default has to move instead. `pnpm test`
// now selects; `pnpm test:all` is the default-project full lane. CI also runs `pnpm test:slow` and
// `pnpm test:browser`.
//
// THIS IS AN INNER-LOOP TOOL, NOT A GATE, AND THE DISTINCTION IS LOAD-BEARING. Vitest's `--changed`
// walks the MODULE GRAPH, which sees imports and nothing else. Measured on this repo: 259 of 1005
// test files (26%) read from the filesystem, 62 reference plan docs, and 46 spawn child
// processes. None of those dependencies are import edges. So a green selective run is evidence that
// what you touched still works — never evidence that the suite is green. CI runs `pnpm test:all`,
// `pnpm test:slow` and `pnpm test:browser`; no one command alone is the tree.
//
// NORMAL SELECTION IS THE CURRENT WORKTREE. An agent needs feedback on the files being changed now,
// not every commit that has landed since this machine last completed an eight-minute lane. The
// last-whole marker remains available through `--since-full`; `pnpm test:all` still advances it.
// This matters in the shared main worktree, where unrelated commits otherwise make the marker stale
// within minutes and turn the selector into a permanent alias for the full lane.
//
// EVERY UNCERTAINTY INSIDE THAT SCOPE WIDENS TO THE FULL LANE. The dangerous failure is not "ran too
// much", it is "ran a subset and reported green", so narrowing still requires every live changed
// path to sit under a package's `src/`, `test/` or `tests/` in TypeScript (optionally one directory
// deeper for a vendored tree). Declaration, type-test and benchmark files carry no runtime edge. A
// changed config, fixture, lockfile or script still runs everything. Prose with no executable test
// reader is excluded; a proven filesystem reader is substituted as a `vitest related` seed. An
// ambiguous or off-graph reader still runs everything.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MARKER_PATH = join(REPO, ".test-last-green.json");

/**
 * The only paths whose effect on the suite the module graph can be trusted to follow: TypeScript
 * under a package's own `src/` or `test/`.
 *
 * Deliberately NOT "any `.ts` under packages/" — package-root build scripts and every
 * `vitest.config.ts` are `.ts` files that change what the lane DOES rather than what it imports,
 * and a selector that treats a config edit as an ordinary source edit is exactly the silent-subset
 * failure this file exists to prevent.
 *
 * Widened 2026-08-15 by ONE optional segment: `@karst/solid-kernel` keeps upstream's shape
 * (`packages/solid-kernel/signals/tests/…`, `…/solid/test/…`), and `tests/` as well as `test/`.
 * Still rejects everything at a package root (`vitest.config.ts`, `build.d.mts`), and
 * rejects `*.d.ts`, `*.type-tests.ts` and `*.bench.ts` — none is on the runtime module graph, so an
 * edit to one must widen to FULL rather than SELECT nothing. `.bench.ts` is here because vitest's
 * default include is `*.{test,spec}.*`: a bench file is collected by no lane and imported by no
 * module, so a SELECT on one would run zero files and exit 0. It is upstream Solid's own suffix,
 * and the only reason none is tracked today is that the vendor tool omits them — a list this file
 * does not import. The predicate does not delegate its own safety.
 */
export const GRAPH_VISIBLE =
  /^packages\/[^/]+(?:\/[^/]+)?\/(?:src|tests?)\/(?!.*\.d\.ts$)(?!.*\.type-tests\.ts$)(?!.*\.bench\.ts$).+\.(?:ts|tsx|mts|cts)$/;

function readLaneList(source, name) {
  const block = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\];`).exec(source);
  if (!block) throw new Error(`${name} array not found`);
  const files = [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  if (files.length === 0) throw new Error(`${name} parsed empty — refusing to plan`);
  return files;
}

/** Membership of `pnpm test:slow`, parsed from `vitest.shared.ts`. Empty parse refuses. */
export const readSlowTests = (source) => readLaneList(source, "SLOW_TESTS");

/** Membership of `pnpm test:browser`, parsed from `vitest.shared.ts`. Empty parse refuses. */
export const readBrowserTests = (source) => readLaneList(source, "BROWSER_TESTS");

export function normalizeRepoPath(path) {
  return String(path).replaceAll("\\", "/").replace(/^\.\//, "");
}

/**
 * `@karst/solid-kernel` has its own lane, `pnpm test:solid-kernel`, run explicitly when the package
 * changes (HUMAN, 2026-11-09). The default lane collects none of its tests.
 */
export const SOLID_KERNEL_DIR = "packages/solid-kernel/";
export const SOLID_KERNEL_LANE = "pnpm test:solid-kernel";
const isSolidKernelPath = (path) => normalizeRepoPath(path).startsWith(SOLID_KERNEL_DIR);

/**
 * CI jobs that run on workflow dispatch only (HUMAN, 2026-11-25), by the paths that can move their
 * verdict. `pnpm test` runs none of them and names each one whose paths changed.
 */
const DISPATCH_JOB_NOTICES = Object.freeze([
  {
    what: "@karst/solid-kernel or ecosystem-diff",
    covers: (path) =>
      path.startsWith(SOLID_KERNEL_DIR) || path.startsWith("tools/solid-ecosystem-diff/"),
    run:
      `run \`${SOLID_KERNEL_LANE}\`; \`node scripts/ci-local.mjs solid-kernel\` also runs the ` +
      "ecosystem diff, as the dispatch-only CI job does",
  },
  {
    what: "Tailwind scan (style-engine, oracle tool or NF printer)",
    covers: (path) =>
      path.startsWith("packages/style-engine/") ||
      path.startsWith("tools/tailwind-vite-oracle/") ||
      /^packages\/nf-transform\/src\/print(-[a-z]+)?\.ts$/u.test(path),
    run: "run `node scripts/ci-local.mjs css-vite-oracle`, the dispatch-only Tailwind oracle job",
  },
]);

/** One line per dispatch-only job whose paths `changed` touches, naming how to run it. */
export function dispatchJobNotices(changed) {
  const paths = changed.map(normalizeRepoPath);
  return DISPATCH_JOB_NOTICES.flatMap(({ what, covers, run }) => {
    const hits = paths.filter(covers).length;
    return hits === 0
      ? []
      : [
          `test-select: ${hits} ${what} path(s) changed. This command does not run that job; ${run}.`,
        ];
  });
}

/**
 * Which collection lane sees each path. A SLOW_TESTS member is slow-only and a BROWSER_TESTS
 * member browser-only. A solid-kernel path is in the solid-kernel lane; its non-test files also
 * reach default-lane consumers of the fork. Everything else is default (`pnpm test` / `test:all`).
 * Does not guess import reachability into an off-default file.
 */
export function planLanes(files, lanes, inertPaths = []) {
  const slowSet = new Set(lanes.slow);
  const browserSet = new Set(lanes.browser);
  const inertSet = new Set(inertPaths.map(normalizeRepoPath));
  const defaultHits = [];
  const slowHits = [];
  const browserHits = [];
  const solidKernelHits = [];
  const inertHits = [];
  for (const raw of files) {
    const file = normalizeRepoPath(raw);
    if (file === "") continue;
    if (inertSet.has(file)) inertHits.push(file);
    else if (slowSet.has(file)) slowHits.push(file);
    else if (browserSet.has(file)) browserHits.push(file);
    else if (isSolidKernelPath(file)) solidKernelHits.push(file);
    else defaultHits.push(file);
  }
  const cover = [];
  if (defaultHits.length > 0 || solidKernelHits.some((file) => !/\.test\.[cm]?[jt]sx?$/.test(file)))
    cover.push("pnpm test:all");
  if (slowHits.length > 0) cover.push("pnpm test:slow");
  if (browserHits.length > 0) cover.push("pnpm test:browser");
  if (solidKernelHits.length > 0) cover.push(SOLID_KERNEL_LANE);
  return {
    default: defaultHits,
    slow: slowHits,
    browser: browserHits,
    solidKernel: solidKernelHits,
    inert: inertHits,
    cover,
  };
}

export function formatDecisionMode(mode) {
  if (mode === "full")
    return "FULL (default project; pnpm test:slow, test:browser and test:solid-kernel not collected)";
  return mode.toUpperCase();
}

export function renderPlan(plan) {
  const total =
    plan.default.length +
    plan.slow.length +
    plan.browser.length +
    plan.solidKernel.length +
    plan.inert.length;
  const list = (paths) => (paths.length === 0 ? "none" : paths.join(" "));
  return [
    `test-select: plan — ${total} file(s)`,
    `  default   ${plan.default.length}  (${list(plan.default)})`,
    `  slow      ${plan.slow.length}  (${list(plan.slow)})`,
    `  browser ${plan.browser.length}  (${list(plan.browser)})`,
    `  solid-kernel ${plan.solidKernel.length}  (${list(plan.solidKernel)})`,
    `  inert     ${plan.inert.length}  (${list(plan.inert)})`,
    "  FULL / pnpm test:all does not collect SLOW_TESTS, BROWSER_TESTS or @karst/solid-kernel.",
    `  To cover this set: ${plan.cover.length === 0 ? "nothing — empty set" : plan.cover.join(" AND ")}`,
  ].join("\n");
}

function parsePlanFiles(argv) {
  const files = [];
  for (const arg of argv) {
    if (arg === "--files") continue;
    if (arg.startsWith("--")) {
      throw new Error(`unknown plan flag ${JSON.stringify(arg)}`);
    }
    files.push(...arg.split(",").filter((part) => part.length > 0));
  }
  return files;
}

export function planMain(argv, { slowSource } = {}) {
  let files;
  try {
    files = parsePlanFiles(argv);
  } catch (err) {
    console.error(`test-select: ${err.message}`);
    return 1;
  }
  if (files.length === 0) {
    console.error("test-select: plan requires --files <path>… ; refusing an empty plan.");
    return 1;
  }
  const source = slowSource ?? readFileSync(join(REPO, "vitest.shared.ts"), "utf8");
  let lanes;
  try {
    lanes = { slow: readSlowTests(source), browser: readBrowserTests(source) };
  } catch (err) {
    console.error(`test-select: ${err.message}`);
    return 1;
  }
  const prose = projectTestProse(files);
  const handled = new Set(prose.handledPaths);
  const inputs = [
    ...files.filter((path) => !handled.has(path)),
    ...prose.relatedPaths,
    ...prose.inertPaths,
  ];
  console.log(renderPlan(planLanes([...new Set(inputs)].sort(), lanes, prose.inertPaths)));
  return 0;
}

/**
 * Flip `CORE_BRIDGE_PACKAGE_MODE` in the same commit as the core-package
 * ownership move. Both layouts stay named so the selector never treats the
 * inactive coordinates as the live owners.
 */
export const CORE_BRIDGE_PACKAGE_MODE = "post-move";
export const CORE_BRIDGE_PACKAGE_LAYOUTS = Object.freeze({
  "pre-move": Object.freeze({
    required: Object.freeze({
      "packages/ir": "@karst/ir",
    }),
    absent: Object.freeze([
      "packages/nf-schema",
      "packages/nf-core",
      "packages/nf",
      "packages/nf-transform",
      "packages/interp",
      "packages/linked-nf",
      "packages/nf-interpreter",
      "packages/atlas",
      "packages/program",
    ]),
  }),
  "post-move": Object.freeze({
    required: Object.freeze({
      "packages/nf-core": "@karst/nf-core",
      "packages/nf-transform": "@karst/nf-transform",
      "packages/nf-interpreter": "@karst/nf-interpreter",
      "packages/atlas": "@karst/atlas",
    }),
    absent: Object.freeze([
      "packages/ir",
      "packages/nf-schema",
      "packages/nf",
      "packages/interp",
      "packages/linked-nf",
      "packages/program",
    ]),
  }),
});

export function coreBridgePackageLayoutFailures(manifests, mode) {
  const layout = CORE_BRIDGE_PACKAGE_LAYOUTS[mode];
  if (layout === undefined) return [`unknown core-bridge package mode ${JSON.stringify(mode)}`];
  const failures = [];
  for (const [packagePath, expectedName] of Object.entries(layout.required)) {
    const actualName = manifests[packagePath];
    if (actualName === expectedName) continue;
    failures.push(
      `${mode} requires ${packagePath}/package.json to name ${expectedName}; found ${actualName ?? "absent"}`,
    );
  }
  for (const packagePath of layout.absent) {
    if (manifests[packagePath] === undefined) continue;
    failures.push(
      `${mode} requires inactive package path ${packagePath} to be absent; found ${manifests[packagePath]}`,
    );
  }
  return failures;
}

function readCoreBridgePackageManifests() {
  const manifests = {};
  const paths = new Set(
    Object.values(CORE_BRIDGE_PACKAGE_LAYOUTS).flatMap((layout) => [
      ...Object.keys(layout.required),
      ...layout.absent,
    ]),
  );
  for (const packagePath of paths) {
    const manifestPath = join(REPO, packagePath, "package.json");
    if (!existsSync(manifestPath)) continue;
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifests[packagePath] = parsed?.name;
  }
  return manifests;
}

/**
 * Pure decision, so the fail-closed direction can be exercised without a git tree
 * (`test-select.test.mjs`). Returns `full`, `selected`, or `none` — never a silent narrowing.
 */
export function decide({
  marker,
  markerIsAncestor,
  changed,
  forceFull,
  explicitArgs = false,
  packageLayoutFailures = [],
  inertPaths = [],
  handledProsePaths = inertPaths,
  relatedPaths = [],
  selectionScope = "last-full",
}) {
  // Only an UNFILTERED full lane may advance the last-green marker. `--full packages/crypto` is
  // also mode `full` and runs one file; marking HEAD green on that basis would licence every later
  // run to narrow against a base nothing verified — a silent subset with a paper trail saying
  // otherwise. This is a property of the decision, not of the runner, so it is decided here.
  const advancesMarker = (mode) => mode === "full" && !explicitArgs;
  const full = (reason, extra = {}) => ({
    mode: "full",
    reason,
    advancesMarker: advancesMarker("full"),
    ...extra,
  });
  if (forceFull) return full("the full lane was requested");
  if (packageLayoutFailures.length > 0) {
    return full(
      `core-bridge ${CORE_BRIDGE_PACKAGE_MODE} package layout is inconsistent: ${packageLayoutFailures.join("; ")}`,
      { packageLayoutFailures },
    );
  }
  if (!marker || typeof marker.commit !== "string" || marker.commit === "") {
    return full("no lane marker exists yet — there is nothing to diff against");
  }
  if (!markerIsAncestor) {
    // Vitest resolves `--changed <ref>` as `git diff <ref>...HEAD` — the MERGE-BASE form. A marker
    // written on another branch would quietly diff against a common ancestor and under-select.
    return full(`lane marker ${marker.commit} is not an ancestor of HEAD`);
  }
  if (changed.length === 0) {
    const base =
      selectionScope === "worktree"
        ? `HEAD (${marker.commit})`
        : `the lane was last seen whole (${marker.commit})`;
    return { mode: "none", reason: `nothing has changed since ${base}`, advancesMarker: false };
  }
  // TEST-INERT PROSE NEITHER NARROWS NOR WIDENS. A prose file that no Vitest-reachable executable
  // input reads cannot change any test's outcome, so widening the whole lane for it buys nothing. This mattered:
  // the pre-2026-08-12 session-close protocol mandated 4-6 doc writes per session, and because every
  // `docs/**` path fails GRAPH_VISIBLE below, EVERY session ended with a full 667s lane it did not
  // need — the single largest recurring compute cost in the repo.
  //
  // The set is DERIVED, never listed. The caller finds file-read expressions for each changed prose
  // path, follows executable script/tool callers, and substitutes graph-visible package
  // readers. A doc read only by standalone scripts or CI is inert for this command. A reader that
  // cannot be mapped into Vitest's graph still widens. A hand-maintained allow-list here would be
  // the drift class this repo keeps rediscovering.
  const handledProse = new Set(handledProsePaths.map(normalizeRepoPath));
  const liveChanged = changed.filter((path) => !handledProse.has(normalizeRepoPath(path)));
  const live = [...new Set([...liveChanged, ...relatedPaths].map(normalizeRepoPath))].sort();
  if (live.length === 0) {
    return {
      mode: "none",
      reason: `only test-inert prose changed since ${marker.commit} (${changed.length} file(s), read by no Vitest-reachable executable input)`,
      advancesMarker: false,
    };
  }
  const offGraph = live.filter((path) => !GRAPH_VISIBLE.test(path));
  if (offGraph.length > 0) {
    const shown = offGraph.slice(0, 3).join(", ");
    const more = offGraph.length > 3 ? ` (+${offGraph.length - 3} more)` : "";
    return full(`changed paths the module graph cannot follow: ${shown}${more}`, { offGraph });
  }
  // Report `live`, not `changed`: the banner is what an agent is instructed to believe over the
  // tick, so a count that silently included skipped inert docs would misstate what actually ran.
  const ignoredProse = inertPaths.length;
  return {
    mode: "selected",
    reason:
      `${live.length} source/test input(s) changed since ${marker.commit}` +
      (relatedPaths.length > 0
        ? ` (${relatedPaths.length} executable prose reader(s) substituted)`
        : "") +
      (ignoredProse > 0 ? ` (${ignoredProse} test-inert prose file(s) ignored)` : ""),
    since: marker.commit,
    changed: live,
    relatedPaths: [...new Set(relatedPaths.map(normalizeRepoPath))].sort(),
    advancesMarker: false,
  };
}

const git = (args) =>
  execFileSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const lines = (out) => out.split("\n").filter((s) => s !== "");

function readMarker() {
  try {
    if (!existsSync(MARKER_PATH)) return null;
    const parsed = JSON.parse(readFileSync(MARKER_PATH, "utf8"));
    return typeof parsed?.commit === "string" && parsed.commit !== "" ? parsed : null;
  } catch {
    return null; // A marker we cannot read is a marker we do not have. Widen.
  }
}

/**
 * Choose the import-graph base without consulting Git. The default is deliberately HEAD: it scopes
 * feedback to staged, unstaged and untracked work. `--since-full` preserves the conservative legacy
 * mode for callers that explicitly want every commit since the last whole default lane.
 */
export function selectionBase({ head, marker, markerIsAncestor, sinceFull = false }) {
  if (sinceFull) {
    return {
      marker,
      markerIsAncestor,
      includeCommitted: true,
      scope: "last-full",
    };
  }
  return {
    marker: { commit: head },
    markerIsAncestor: true,
    includeCommitted: false,
    scope: "worktree",
  };
}

/** The same three sets vitest itself unions for `--changed <ref>`: committed, staged, unstaged. */
function gatherFacts({ sinceFull = false } = {}) {
  const head = git(["rev-parse", "HEAD"]).trim();
  const storedMarker = readMarker();
  let markerIsAncestor = false;
  if (sinceFull && storedMarker) {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", storedMarker.commit, "HEAD"], {
        cwd: REPO,
        stdio: "ignore",
      });
      markerIsAncestor = true;
    } catch {
      markerIsAncestor = false;
    }
  }
  const base = selectionBase({
    head,
    marker: storedMarker,
    markerIsAncestor,
    sinceFull,
  });
  const changed = new Set();
  if (base.includeCommitted && base.marker && base.markerIsAncestor) {
    for (const path of lines(git(["diff", "--name-only", `${base.marker.commit}...HEAD`])))
      changed.add(path);
  }
  for (const path of lines(git(["diff", "--cached", "--name-only"]))) changed.add(path);
  for (const path of lines(git(["ls-files", "--other", "--modified", "--exclude-standard"])))
    changed.add(path);
  // Captured BEFORE the lane runs, and this is not a detail. Commits can land during an 11-minute
  // run (they did, on the very first one), and a marker written from HEAD *afterwards* names a
  // commit the lane never tested — every later run would then diff from it and silently skip that
  // work. Recording the head the run actually started from is the conservative direction: a later
  // selection re-includes anything committed mid-run.
  return {
    marker: base.marker,
    markerIsAncestor: base.markerIsAncestor,
    changed: [...changed].sort(),
    head,
    selectionScope: base.scope,
    packageLayoutFailures: coreBridgePackageLayoutFailures(
      readCoreBridgePackageManifests(),
      CORE_BRIDGE_PACKAGE_MODE,
    ),
  };
}

/**
 * Vitest's own summary is the authority on what happened: `Test Files  922 passed … (998)`.
 *
 * Returning `undefined` is the COMPLETION signal, not an error signal — a lane that never printed a
 * summary did not finish, and a marker must never be written from a run that did not finish.
 */
export function summaryFromOutput(text) {
  let files;
  let failedFiles = 0;
  for (const match of text.matchAll(/Test Files([^\n]*)\((\d+)\)/g)) {
    // A file can fail with no failed test: a timed-out beforeAll leaves the Tests line clean.
    failedFiles = Number(/(\d+) failed/.exec(match[1])?.[1] ?? 0);
    files = Number(match[2]);
  }
  if (!Number.isFinite(files)) return undefined;
  let failedTests = 0;
  for (const match of text.matchAll(/\n\s+Tests\s+(?:(\d+) failed)?/g)) {
    if (match[1] !== undefined) failedTests = Number(match[1]);
  }
  return { files, failedFiles, failedTests };
}

/**
 * A marker records THE LAST TIME THE WHOLE LANE WAS SEEN — not the last time it was green.
 *
 * Requiring green sounds safer and is worse here: this lane carries filed, long-lived reds (#339,
 * #360, #605's intermittent bin race), so a green-only rule would leave the selector permanently
 * inert and every run would be the full lane. What honesty requires is not a green base but a
 * DECLARED one, so the marker carries the base's failure count and every selected run reprints it.
 */
export function mayWriteMarker(decision, summary) {
  return Boolean(decision.advancesMarker && summary);
}

/** JSON report the test-job collection checker consumes. */
export const DEFAULT_LANE_REPORT = ".vitest-reports/test-all.json";

/**
 * The unfiltered full lane: one vitest run over the root config, writing the collection report.
 * Extra CLI arguments replace this with a plain `vitest run`, so the reporters live here rather
 * than as `pnpm test:all -- --reporter=…`. (The lane ran as two concurrent `--project` halves
 * while the harness workspace member existed; it was removed 2026-10-05.)
 */
export function fullLaneVitestArgs(repo = REPO) {
  return [
    "run",
    "--reporter=default",
    "--reporter=json",
    `--outputFile.json=${join(repo, DEFAULT_LANE_REPORT)}`,
  ];
}

// Each Vitest project's Vite server retains its own copy of every module it loads, about 0.16 MB each
// in the main process: 3.5 GB across 27 projects and 4.4 GB across 39, measured after a forced GC.
// Node's default heap limit is 4.19 GB.
const LANE_HEAP_MB = 8192;

function runVitest(args) {
  return new Promise((done) => {
    const child = spawn(join(REPO, "node_modules", ".bin", "vitest"), args, {
      cwd: REPO,
      env: {
        ...process.env,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, `--max-old-space-size=${LANE_HEAP_MB}`]
          .filter(Boolean)
          .join(" "),
      },
    });
    let tail = "";
    const pump = (source, sink) =>
      source.on("data", (chunk) => {
        sink.write(chunk);
        tail = (tail + chunk.toString()).slice(-16384);
      });
    pump(child.stdout, process.stdout);
    pump(child.stderr, process.stderr);
    const finish = (result) => done({ ...result, summary: summaryFromOutput(result.tail) });
    child.on("error", (err) => finish({ code: 1, tail: `${tail}\n${err.message}` }));
    child.on("close", (code) => finish({ code: code ?? 1, tail }));
  });
}

/**
 * Changed Markdown that no Vitest-reachable executable input reads. Derived per run, never listed.
 *
 * FAIL CLOSED, LIKE EVERY OTHER JUDGEMENT HERE: a path is inert only when the search runs cleanly
 * AND returns no hit. Any error or any hit means the normal widening rule still applies. The
 * dangerous failure is "ran a subset and reported green", so an unreadable tree
 * must never look like an empty result set.
 *
 * Both the full path and the bare basename are searched: readers spell these both ways
 * (`readFileSync(join(REPO, "docs/specs/dialect.md"))` and `resolve(DOCS, "dialect.md")`). A
 * standalone script reader is not itself a Vitest dependency: this command never runs the script
 * lane. It remains live when a package executable names that reader, including through
 * another script/tool reader. That reverse walk is conservative and any unreadable edge widens.
 */
const TEXT_READER_ROOTS = [
  "packages",
  "scripts",
  "tools",
  ".github",
  "vitest.config.ts",
  "vitest.shared.ts",
];

export function hasExecutableReference(source, needles) {
  return source.split("\n").some((line) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
      return false;
    }
    return needles.some((needle) => line.includes(needle));
  });
}

const FILE_READ_CALL = /\b(?:readFile|readFileSync|createReadStream|open|openSync)\s*\(/;
const MODULE_READ_CALL = /\b(?:import|require)\s*\(/;
const PATH_CONSTRUCTOR = /\b(?:new\s+URL|(?:path\.)?(?:join|resolve))\s*\(/;
const EXECUTABLE_CALL = /\b(?:spawn|spawnSync|execFile|execFileSync|fork|import|require)\s*\(/;

function containingStatement(sourceLines, index) {
  let start = index;
  while (start > 0 && !/[;{}]\s*$/.test(sourceLines[start - 1])) start -= 1;
  let end = index + 1;
  while (end < sourceLines.length && !/[;{}]\s*$/.test(sourceLines[end - 1])) end += 1;
  return sourceLines.slice(start, end).join("\n");
}

/** True only for a path used as a file/module input, not a diagnostic or fixture label. */
export function hasExecutableFileReadReference(source, path, base) {
  const sourceLines = source.split("\n");
  for (let index = 0; index < sourceLines.length; index += 1) {
    const line = sourceLines[index];
    if (!hasExecutableReference(line, [path, base])) continue;
    const statement = containingStatement(sourceLines, index);
    if (!line.includes(path)) {
      const parents = path.split("/").slice(0, -1);
      if (
        !parents.some((part) => {
          const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return new RegExp(`\\b${escaped}\\b`, "i").test(statement);
        })
      )
        continue;
    }
    if (FILE_READ_CALL.test(statement) || MODULE_READ_CALL.test(statement)) return true;
    if (!PATH_CONSTRUCTOR.test(line)) continue;
    const binding = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(line)?.[1];
    if (binding === undefined) continue;
    const escaped = binding.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (
      new RegExp(
        `\\b(?:readFile|readFileSync|createReadStream|open|openSync)\\s*\\(\\s*${escaped}\\b`,
      ).test(source)
    ) {
      return true;
    }
  }
  return false;
}

/** True only when a textual script reference occurs in an invocation/import statement. */
export function hasExecutableCallerReference(source, needles) {
  const sourceLines = source.split("\n");
  for (let index = 0; index < sourceLines.length; index += 1) {
    if (!hasExecutableReference(sourceLines[index], needles)) continue;
    const statement = containingStatement(sourceLines, index);
    if (EXECUTABLE_CALL.test(statement) || /\bfrom\s+["']/.test(statement)) return true;
  }
  return false;
}

function textReaders(needles, matches = hasExecutableReference) {
  try {
    const hit = execFileSync(
      "git",
      [
        "grep",
        "-l",
        "-I",
        "--untracked",
        "--fixed-strings",
        ...needles.flatMap((needle) => ["-e", needle]),
        "--",
        ...TEXT_READER_ROOTS,
        ":!*.md",
        ":!*.mdx",
      ],
      { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return lines(hit)
      .map(normalizeRepoPath)
      .filter((path) => matches(readFileSync(join(REPO, path), "utf8"), needles));
  } catch (err) {
    // git grep exits 1 for "no matches". Any other error is not authority to skip anything.
    if (err?.status === 1) return [];
    throw err;
  }
}

const isVitestExecutable = (path) =>
  path === "vitest.config.ts" || path === "vitest.shared.ts" || path.startsWith("packages/");

/** Whether an executable reader reaches the Vitest lane, following derived textual caller edges. */
export function readerReachesVitest(readers, findCallers) {
  const seen = new Set();
  const pending = [...readers];
  while (pending.length > 0) {
    const reader = normalizeRepoPath(pending.pop());
    if (seen.has(reader)) continue;
    seen.add(reader);
    if (isVitestExecutable(reader)) return true;
    if (!reader.startsWith("scripts/") && !reader.startsWith("tools/")) continue;
    const base = reader.slice(reader.lastIndexOf("/") + 1);
    for (const caller of findCallers(reader, base)) {
      if (!seen.has(caller)) pending.push(caller);
    }
  }
  return false;
}

/**
 * Resolve filesystem prose inputs to graph-visible executable inputs. `undefined` means the
 * reverse walk reached a Vitest input the module graph cannot safely follow, so callers widen.
 */
export function vitestReaderSeeds(readers, findCallers) {
  const seen = new Set();
  const pending = [...readers];
  const seeds = new Set();
  while (pending.length > 0) {
    const reader = normalizeRepoPath(pending.pop());
    if (seen.has(reader)) continue;
    seen.add(reader);
    if (reader === "vitest.config.ts" || reader === "vitest.shared.ts") return undefined;
    if (reader.startsWith("packages/")) {
      if (!GRAPH_VISIBLE.test(reader)) return undefined;
      seeds.add(reader);
      continue;
    }
    if (!reader.startsWith("scripts/") && !reader.startsWith("tools/")) continue;
    const base = reader.slice(reader.lastIndexOf("/") + 1);
    for (const caller of findCallers(reader, base)) {
      if (!seen.has(caller)) pending.push(caller);
    }
  }
  return [...seeds].sort();
}

function proseVitestReaderSeeds(path, base) {
  const readers = textReaders([path, base], (source) =>
    hasExecutableFileReadReference(source, path, base),
  );
  return vitestReaderSeeds(readers, (reader, readerBase) =>
    textReaders([reader, readerBase], hasExecutableCallerReference),
  );
}

function proseHasExecutableReader(path, base) {
  const seeds = proseVitestReaderSeeds(path, base);
  return seeds === undefined || seeds.length > 0;
}

/** Map deterministically understood prose to either no test input or graph-visible reader seeds. */
export function projectTestProse(changed, readerSeeds = proseVitestReaderSeeds) {
  const handledPaths = [];
  const inertPaths = [];
  const relatedPaths = new Set();
  for (const path of changed.filter((candidate) => /\.(?:md|mdx)$/i.test(candidate))) {
    const base = path.slice(path.lastIndexOf("/") + 1);
    try {
      const seeds = readerSeeds(path, base);
      if (seeds === undefined) continue;
      handledPaths.push(path);
      if (seeds.length === 0) inertPaths.push(path);
      for (const seed of seeds) relatedPaths.add(normalizeRepoPath(seed));
    } catch {
      // Fail closed: leave the prose unhandled so decide() widens on its off-graph path.
    }
  }
  return {
    handledPaths: handledPaths.sort(),
    inertPaths: inertPaths.sort(),
    relatedPaths: [...relatedPaths].sort(),
  };
}

export function inertTestProse(changed, hasReader = proseHasExecutableReader) {
  const prose = changed.filter((path) => /\.(?:md|mdx)$/i.test(path));
  if (prose.length === 0) return [];
  const inert = [];
  for (const path of prose) {
    const base = path.slice(path.lastIndexOf("/") + 1);
    try {
      if (!hasReader(path, base)) inert.push(path);
    } catch {
      // Fail closed: an unreadable tree is not evidence that prose is inert.
    }
  }
  return inert;
}

export async function main(argv = []) {
  if (argv[0] === "plan") return planMain(argv.slice(1));

  const passthrough = argv.filter(
    (arg) => arg !== "--full" && arg !== "--explain" && arg !== "--since-full",
  );
  // An explicit vitest argument is a request for something specific; combining it with `--changed`
  // would intersect two filters and quietly run less than either. Widen and forward instead.
  const forceFull = argv.includes("--full") || passthrough.length > 0;

  let facts;
  try {
    facts = gatherFacts({ sinceFull: argv.includes("--since-full") });
  } catch (err) {
    console.error(
      `\ntest-select: could not read git state (${err.message}) — running the FULL lane.\n`,
    );
    const failed = await runVitest(["run", ...passthrough]);
    return failed.code;
  }

  const prose = projectTestProse(facts.changed ?? []);
  const decision = decide({
    ...facts,
    forceFull,
    explicitArgs: passthrough.length > 0,
    inertPaths: prose.inertPaths,
    handledProsePaths: prose.handledPaths,
    relatedPaths: prose.relatedPaths,
  });
  if (argv.includes("--explain")) {
    console.log(
      `test-select: would run ${formatDecisionMode(decision.mode)} — ${decision.reason} ` +
        `(scope: ${facts.selectionScope})`,
    );
    for (const path of facts.changed.slice(0, 20)) console.log(`  changed: ${path}`);
    if (facts.changed.length > 20) console.log(`  changed: (+${facts.changed.length - 20} more)`);
    return 0;
  }
  if (passthrough.length > 0) {
    console.log(
      `test-select: explicit vitest arguments supplied (${passthrough.join(" ")}) — running the FULL lane.`,
    );
  }
  console.log(
    `test-select: ${formatDecisionMode(decision.mode)} — ${decision.reason} ` +
      `(scope: ${facts.selectionScope})`,
  );

  const notices = dispatchJobNotices(facts.changed ?? []);
  const dispatchNotice = () => {
    if (notices.length > 0) console.log(`${notices.join("\n")}\n`);
  };

  if (decision.mode === "none") {
    console.log("test-select: nothing to run. `pnpm test:all` forces the full lane.\n");
    dispatchNotice();
    return 0;
  }

  if (decision.mode === "selected") {
    for (const path of decision.changed.slice(0, 10)) console.log(`  changed: ${path}`);
    if (decision.changed.length > 10)
      console.log(`  changed: (+${decision.changed.length - 10} more)`);
  }

  const { code, summary } = await runVitest(
    decision.mode === "full"
      ? passthrough.length === 0
        ? fullLaneVitestArgs()
        : ["run", ...passthrough]
      : decision.relatedPaths.length > 0
        ? ["related", ...decision.changed, "--run", "--passWithNoTests"]
        : ["run", "--changed", decision.since, "--passWithNoTests"],
  );
  const ran = summary?.files;

  if (decision.mode === "full") {
    // ONLY an unfiltered full lane may advance the marker. `--full packages/crypto` also reports
    // mode `full`, but it ran one file: marking HEAD green on that basis would licence every later
    // run to select against a base that was never actually verified.
    if (mayWriteMarker(decision, summary)) writeMarker(facts.head, summary);
    else if (decision.advancesMarker) {
      console.log(
        "\ntest-select: the lane did not report a summary, so the marker is NOT advanced.\n",
      );
    } else if (passthrough.length > 0) {
      console.log(
        "\ntest-select: explicit arguments were supplied, so the marker is NOT advanced.\n",
      );
    }
  } else {
    const of = facts.marker?.files ? ` of ~${facts.marker.files}` : "";
    const baseFailedFiles = facts.marker?.failedFiles ?? 0;
    console.log(
      `\ntest-select: SUBSET — ran ${ran ?? "?"}${of} test files, selected by import graph from changes since ` +
        `${decision.since}.\n` +
        "  This is NOT a green suite. The graph sees imports; changed prose is additionally projected\n" +
        "  through proven file readers. Other filesystem and child-process dependencies remain invisible.\n" +
        "  `pnpm test:all` is the default project. `pnpm test:slow`, `pnpm test:browser` and\n" +
        "  `pnpm test:solid-kernel` are the other lanes. CI runs the first three on\n" +
        "  push; the solid-kernel lane runs only on workflow dispatch.\n",
    );
    if (baseFailedFiles > 0) {
      // The base is declared rather than required to be green — see `mayWriteMarker`. A subset that
      // stayed silent about an already-failing base would read as "the suite is fine except here".
      console.log(
        `test-select: THE BASE WAS NOT GREEN — ${baseFailedFiles} test file(s) were failing at ${decision.since} and this\n` +
          "  run did not re-check them. Green here means your change is clean, not that the lane is.\n",
      );
    }
    if (ran === 0) {
      console.log(
        "test-select: 0 files selected — nothing imports what you changed. That is not a pass.\n",
      );
    }
  }
  dispatchNotice();
  return code;
}

export function markerPayload(head, summary, at) {
  return {
    commit: head,
    files: summary.files,
    failedFiles: summary.failedFiles,
    failedTests: summary.failedTests,
    at,
  };
}

function writeMarker(head, summary) {
  try {
    const commit = head;
    const payload = markerPayload(head, summary, new Date().toISOString());
    writeFileSync(MARKER_PATH, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    const state =
      summary.failedFiles > 0
        ? `${summary.failedFiles} file(s) and ${summary.failedTests} test(s) FAILING`
        : "all green";
    console.log(
      `\ntest-select: whole lane seen at ${commit.slice(0, 8)} (${summary.files} files, ${state}) — marker set.\n`,
    );
  } catch (err) {
    // A marker we cannot write costs a future run some time; it never costs correctness, because a
    // missing marker widens.
    console.error(
      `test-select: could not write the last-green marker (${err.message}); the next run widens.`,
    );
  }
}

if (process.argv[1] && process.argv[1].endsWith("test-select.mjs")) {
  process.exit(await main(process.argv.slice(2)));
}
