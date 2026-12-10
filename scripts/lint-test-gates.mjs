#!/usr/bin/env node
/**
 * lint-test-gates.mjs — the "skipped ≠ green" guard (leg ②).
 *
 * A test suite can fail to run in two structurally different ways, and BOTH report green:
 *
 *   (a) ENV-GATED SKIP.  `const live = process.env.X === "1" ? describe : describe.skip`.
 *       vitest counts the cases as *skipped*; the run exits 0. This is how `auth-flows`'
 *       live legs hid two broken tests for a day, and how `rpc-shell` went unrun in CI
 *  from stage 4 until 2026-07-10 while a plan rested on it "staying green".
 *
 *   (b) COLLECTION EXCLUSION.  A file no lane collects — historically because a package's script
 *       was a positional name-filter (`vitest run kernel fixtures …`), now because a vitest
 *       config's `include`/`exclude` omits it. Such a file reports as neither passed nor
 *       skipped, but as NOTHING AT ALL.
 *
 * (b) is the reason a per-test skip-count gate cannot work: a file that produced no report
 * entry has no skip event to count. So this lint asserts over SETS DERIVED FROM THE TREE,
 * never over test outcomes, and never over a hand-maintained list of lanes. A census of
 * gated families written by the person closest to this work was wrong within the hour
 * (it missed `PLAYWRIGHT`); a guard built on such a list inherits that error rate.
 *
 * Three checks, all default-deny:
 *
 *   1. GATE CENSUS      — gates discovered in the tree == gates in the registry
 *                         (bidirectional: a stale registry row is an error too, so the
 *                         file self-prunes rather than accreting).
 *   2. GATE WIRING      — every non-waived gate names a real ci.yml job; that job really
 *                         sets the var; and that job's package filter really covers every
 *                         package whose tests read it. Waived gates cite a tracked file
 *                         that mentions them.
 *   3. COLLECTION CENSUS — collection is expressed in vitest CONFIG, not in `test`-script CLI
 *  tokens (so every lane reads one definition); and the UNION of
 *                         the lanes (default + slow + browser + solid-kernel, each naming its
 *                         ci.yml job) matches the tree BOTH ways
 *                         — every package `*.test.ts` / `*.test.tsx` / `*.test.mjs` on disk is
 *                         collected by some lane or is a cited
 *                         `uncollected` row, and nothing collected is untracked (a stale `dist/`
 *                         artifact re-run as its own suite). Unioning is what makes the slow-lane
 *                         split safe: it can RESCHEDULE a file onto a concurrent CI job but cannot
 *                         drop one, because a file falling out of every lane fails here.
 *                         Ground truth comes from `vitest list --filesOnly`, not a regex: once
 *                         collection lives in config, a model over script strings goes blind
 *                         exactly where it matters, calling a cited exclusion "covered".
 *
 * The lint never decides "accident vs recorded decision". It forces a human to DECLARE it
 * in a reviewable diff. Converting silent omission into a visible declaration is the win.
 *
 * Run: node scripts/lint-test-gates.mjs   (wired into the `checks` CI job, beside lint-diagnostics)
 */
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { checkProductionImportClosure } from "./lint-production-import-closure.mjs";
import { checkScriptTestLane } from "./script-test-wiring.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const errors = [];
const err = (msg) => errors.push(msg);
const read = (p) => readFileSync(join(REPO, p), "utf8");
/**
 * Every test file git can see: tracked, PLUS untracked-and-not-ignored (`--others
 * --exclude-standard`). The untracked half is load-bearing — a brand-new gated suite is
 * invisible to `git ls-files` alone, so the lint would first go red only after the commit
 * that introduced the silence. We want it red while the file is still being written.
 * Filtered to files that actually exist: `ls-files` still lists a path deleted in the working
 * tree (a parallel session mid-rename), and this must not explode on a coworker's in-flight edit.
 */
const tracked = (glob) =>
  [
    ...execFileSync("git", ["ls-files", glob], { cwd: REPO, encoding: "utf8" }).split("\n"),
    ...execFileSync("git", ["ls-files", "--others", "--exclude-standard", glob], {
      cwd: REPO,
      encoding: "utf8",
    }).split("\n"),
  ]
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((f, i, a) => a.indexOf(f) === i)
    .filter((f) => existsSync(join(REPO, f)));

/** Tests owned by repository Vitest projects; script/tool self-tests use separate lanes. */
const repositoryVitestTests = () =>
  [...tracked("*.test.ts"), ...tracked("*.test.tsx"), ...tracked("*.test.mjs")].filter((file) =>
    file.startsWith("packages/"),
  );

// Measurement benches under docs/receipts are run manually through their own Vitest config
// to reproduce recorded evidence; neither lane collects them.
const isIgnoredCensusTest = (file) => file.startsWith("docs/receipts/");

/**
 * Gate idioms in this tree are heterogeneous — a single regex would be pattern-lucky, and a
 * missed gate is exactly the silence we are hunting. Three forms, all anchored on an env read
 * that decides whether a describe/it RUNS:
 *   `process.env.X === "1" ? describe : describe.skip`   ternary
 *   `const LIVE = process.env.X === "1"` + `describe.skip` / `skipIf(!LIVE)`
 *   `it.skipIf(...)` / `describe.skipIf(...)`
 * Filename is NOT a signal: gated blocks also live outside `*.live.test.ts`.
 */
const GATE_READ = /process\.env(?:\.([A-Z][A-Z0-9_]+)|\[\s*["']([A-Z][A-Z0-9_]+)["']\s*\])/g;
const SKIP_NEARBY = /describe\.skip|\.skipIf\(|it\.skip\b/;
/** `const LIVE = process.env.X === "1"` — the boolean-gate assignment form. */
const BOOL_ASSIGN = /(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=[^\n]*===\s*["'](?:1|true)["']/;
/** The line itself decides execution: `… ? describe : describe.skip`, `skipIf(…)`. */
const DECIDES_HERE = /\?\s*describe\b|describe\.skip|\.skipIf\(/;

/**
 * A gate is an env var that DECIDES WHETHER A SUITE RUNS. Precision matters in both directions:
 * a missed gate is the silence we hunt, but a false positive gets the lint disabled, which is
 * the same failure wearing a different hat. Two shapes count, and nothing else:
 *   · the env read sits on a line that itself skips (`… === "1" ? describe : describe.skip`)
 *   · the env read is assigned to a const that is later consumed by a skip construct
 * Deliberately NOT gates: tuning knobs (`Number(process.env.ZERO_SETTLE_MS ?? "3500")` — the `??`
 * fooled an earlier draft of this regex) and golden-REWRITE flags (`if (UPDATE) writeFileSync(…)`,
 * which change what an assertion does, not whether it runs).
 */
export function discoverGates() {
  const found = new Map(); // gate -> { pkgs: Set<dir>, files: Set<repo-relative path> }
  for (const file of [...new Set(repositoryVitestTests())]
    .filter((file) => !isIgnoredCensusTest(file))
    .sort()) {
    const src = read(file);
    if (!SKIP_NEARBY.test(src)) continue;
    const pkg = file.split("/").slice(0, 2).join("/");

    for (const name of discoverGateNames(src)) {
      if (!found.has(name)) found.set(name, { pkgs: new Set(), files: new Set() });
      found.get(name).pkgs.add(pkg);
      found.get(name).files.add(file);
    }
  }
  return found;
}

/**
 * Positions in `src` that are inside a string/template literal or a comment
 * — i.e. text that DESCRIBES code rather than being it.
 *
 * WHY (cause 3). `harness/test/v0.1/s20c-hardening-ledger.test.ts`
 * contains no gating construct at all: it is one deliberate `it.skip` (a
 * hardening-ledger proving test) whose assertion body QUOTES the
 * gate idiom in order to assert a production file does not contain it —
 *
 *   ).not.toContain('process.env["V01_LIVE"] === "1" ? describe : describe.skip');
 *
 * Discovery registered that file as V01_LIVE-gated, and `assert-live-ran` then
 * demanded it run for real — which it can never do, because it is skipped by the
 * very rule that filed it. The ledger discipline and the ran-not-skipped guard
 * were in structural conflict at exactly one file, and neither was wrong.
 *
 * FAIL-SAFE DIRECTION, and it is deliberate. A missed gate is the silence this
 * whole script exists to abolish; a false positive is merely noisy. So the
 * scanner never guesses: if it reaches the end of the file still inside a string
 * — which is what a regex literal containing a quote would do to it — it
 * discards the mask entirely and every match counts, exactly as before this
 * function existed. Under-masking degrades to the old behaviour; over-masking
 * cannot happen silently.
 */
/**
 * Does the `/` at `index` open a regex literal rather than a division?
 *
 * The standard heuristic: a regex may only start where an expression may start,
 * so look back at the last significant character. Ambiguity resolves toward
 * DIVISION, which leaves the old desync-and-fail-safe behaviour in place — the
 * conservative direction, since a missed regex costs a false positive and a
 * wrongly-claimed regex could mask real code.
 */
function startsRegex(src, index) {
  let j = index - 1;
  while (j >= 0 && /\s/.test(src[j])) j -= 1;
  if (j < 0) return true;
  const prev = src[j];
  if ("(,=:[!&|?{};+-*%~^<>".includes(prev)) return true;
  // A keyword operand position: `return /…/`, `typeof /…/`, `case /…/`, …
  const word = /[A-Za-z$_][\w$]*$/.exec(src.slice(0, j + 1))?.[0];
  return (
    word !== undefined &&
    [
      "return",
      "typeof",
      "case",
      "in",
      "of",
      "new",
      "delete",
      "void",
      "do",
      "else",
      "yield",
      "await",
      "instanceof",
    ].includes(word)
  );
}

/** Index of the closing `/` of the regex literal opening at `start`, or -1. */
function regexEnd(src, start) {
  let inClass = false;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      i += 1;
      continue;
    }
    if (c === "\n") return -1;
    if (inClass) {
      if (c === "]") inClass = false;
      continue;
    }
    if (c === "[") {
      inClass = true;
      continue;
    }
    if (c === "/") return i;
  }
  return -1;
}

function maskedPositions(src) {
  const masked = new Uint8Array(src.length);
  // A stack, because a template interpolation contains CODE and that code may
  // open another template. `${…}` is not string content and must NOT be masked:
  // a gate read whose only occurrence is inside an interpolation would otherwise
  // vanish, the scan would NOT desync, and the fail-safe below would never fire.
  // That is the silence this whole script exists to abolish, so it is the one
  // case the scanner has to get right rather than approximate.
  const stack = [];
  let state = "code";
  let braces = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1];
    if (state === "code") {
      if (c === "/" && next === "/") {
        state = "line-comment";
        masked[i] = 1;
        continue;
      }
      if (c === "/" && next === "*") {
        state = "block-comment";
        masked[i] = 1;
        continue;
      }
      if (c === "/" && startsRegex(src, i)) {
        // A REGEX LITERAL, skipped as an opaque span.
        //
        // Without this the scanner walks into `/["']/` and treats the quote as
        // opening a string, desyncs, and discards the whole mask. That is the
        // fail-safe working, but it has a COST a review panel measured: with the
        // mask gone, a quoted gate idiom counts as a real gate, and a false
        // V01_LIVE registration makes `assert-live-ran` demand a file that never
        // runs live. It happened to this script's own proving-check file, whose
        // regexes contain quotes — reintroducing the very defect #434(3) closed,
        // one level up. Skipping regexes removes the desync at its source.
        const end = regexEnd(src, i);
        if (end === -1) return null;
        for (let j = i; j <= end; j++) masked[j] = 1;
        i = end;
        continue;
      }
      if (c === '"') {
        state = "double";
        masked[i] = 1;
        continue;
      }
      if (c === "'") {
        state = "single";
        masked[i] = 1;
        continue;
      }
      if (c === "`") {
        state = "template";
        masked[i] = 1;
        continue;
      }
      if (stack.length > 0) {
        // Inside a `${…}`: track nesting so the matching brace closes it.
        if (c === "{") braces += 1;
        else if (c === "}") {
          if (braces === 0) {
            masked[i] = 1;
            state = "template";
            braces = stack.pop();
            continue;
          }
          braces -= 1;
        }
      }
      continue;
    }
    masked[i] = 1;
    if (state === "line-comment") {
      if (c === "\n") state = "code";
      continue;
    }
    if (state === "block-comment") {
      if (c === "*" && next === "/") {
        masked[i + 1] = 1;
        i += 1;
        state = "code";
      }
      continue;
    }
    // Inside a quoted or template literal.
    if (c === "\\") {
      if (i + 1 < src.length) masked[i + 1] = 1;
      i += 1;
      continue;
    }
    if (state === "template" && c === "$" && next === "{") {
      // Leave the literal: what follows is code until the matching brace.
      masked[i + 1] = 1;
      i += 1;
      stack.push(braces);
      braces = 0;
      state = "code";
      continue;
    }
    if (state === "double" && c === '"') state = "code";
    else if (state === "single" && c === "'") state = "code";
    else if (state === "template" && c === "`") state = "code";
    else if (state !== "template" && c === "\n") {
      // An unterminated quote on one line means the scan has desynced (a regex
      // literal, most likely). Give up rather than mask real code.
      return null;
    }
  }
  return state === "code" && stack.length === 0 ? masked : null;
}

export function discoverGateNames(src) {
  const found = new Set();
  const masked = maskedPositions(src);
  for (const m of src.matchAll(GATE_READ)) {
    const name = m[1] ?? m[2];
    const index = m.index ?? 0;
    // `process.env[` is the anchor, and in a real read that anchor is code even
    // though the gate NAME sits in a string. A match whose anchor is itself
    // inside a string or comment is prose about a gate, not a gate.
    if (masked !== null && masked[index] === 1) continue;
    const lineStart = src.lastIndexOf("\n", index) + 1;
    const lineEndIndex = src.indexOf("\n", index);
    const lineEnd = lineEndIndex === -1 ? src.length : lineEndIndex;
    const line = src.slice(lineStart, lineEnd);
    const statementEndIndex = src.indexOf(";", index);
    const statementEnd = statementEndIndex === -1 ? lineEnd : statementEndIndex + 1;
    const statement = src.slice(lineStart, statementEnd);
    let isGate = DECIDES_HERE.test(statement);
    if (!isGate) {
      const assign = BOOL_ASSIGN.exec(line);
      // Consumed by a skip construct downstream: `LIVE ? describe : …`, `skipIf(!LIVE)`, `!LIVE`.
      if (assign) {
        const v = assign[1].replace(/[$]/g, "\\$");
        // Five consumer idioms live in this tree:
        //   `LIVE ? describe : describe.skip`  ·  `(LIVE ? it : it.skip)(…)`  ·  `it.skipIf(!LIVE)`  ·  `!LIVE`
        //   `if (LIVE) { describe(…) } else { describe.skip(…) }`   ← rpc-shell, contract-live
        isGate = new RegExp(
          `${v}\\s*\\?\\s*(?:describe|it)\\b|skipIf\\(\\s*!?\\s*${v}\\b|!\\s*${v}\\b|if\\s*\\(\\s*!?\\s*${v}\\s*\\)`,
        ).test(src);
      }
    }
    if (isGate) found.add(name);
  }
  return [...found];
}

export const loadRegistry = () => JSON.parse(read("scripts/test-gate-registry.json"));

/**
 * Is this package's `test` script a BARE `vitest run`, with no positional filters?
 *
 * Positional args are substring filters over the file path, and a filter written there applies to
 * `pnpm --filter <pkg> test` and to NOTHING ELSE — not to the root lane, not to the live jobs'
 * `exec vitest run`. Two lanes then both claim to be authoritative while collecting different
 * sets, which is the drift this file exists to prevent. Collection belongs in vitest config, where
 * every lane reads one definition.
 */
const isBareVitestRun = (testScript) => /^vitest\s+run$/.test((testScript ?? "").trim());

/**
 * The collected set, ASKED OF VITEST rather than modelled.
 *
 * This used to be a regex over the `test` script string. That model could only ever see CLI
 * positional filters, so the moment collection moved into config it went blind in the
 * most dangerous direction: it reported `harness/test/e2e.test.ts` as COLLECTED because the script
 * stopped naming filters, while the config excludes it — a cited exclusion silently reclassified
 * as covered. `vitest list` sees `include`, `exclude`, and `projects` because it IS the collector.
 *
 * `--filesOnly` globs and resolves configs; it never imports a test file, so this cannot execute a
 * suite and costs ~0.3s on this tree — cheap enough for the fast `checks` job.
 */
/**
 * The lanes whose UNION must cover the tree, each with the ci.yml job that runs it. The default,
 * slow and browser lanes run in the `test` job; the solid-kernel lane runs in its own job, on
 * workflow dispatch only (HUMAN, 2026-11-12), and locally when that package changes (HUMAN, 2026-11-09).
 *
 * The slow lane exists because a file cannot split across workers or shards, so one ~143s file
 * floors the whole suite; moving such files to a concurrent job reschedules them
 * without dropping them. Unioning here is what makes that guarantee real rather than asserted — the
 * default lane excludes exactly what the other lanes include, and a file that fell out of EVERY lane is a
 * hard failure, precisely as it was before the split existed.
 */
export const COLLECTION_LANES = [
  { label: "default", job: "test", args: ["list", "--filesOnly", "--json"] },
  {
    label: "slow",
    job: "test",
    args: ["list", "--filesOnly", "--json", "-c", "vitest.slow.config.ts"],
  },
  {
    label: "browser",
    job: "test",
    args: ["list", "--filesOnly", "--json", "-c", "vitest.browser.config.ts"],
  },
  {
    label: "solid-kernel",
    job: "solid-kernel",
    // `--root` loads the package's own vitest.config.ts; a `-c` path would resolve against it.
    args: ["list", "--filesOnly", "--json", "--root", "packages/solid-kernel"],
  },
];

/**
 * Ask vitest what every lane collects. One implementation —
 * lint-test-gates' census and assert-test-lane-ran both import this; a second
 * `vitest list --filesOnly` would drift.
 *
 * `files` is null when listing could not be verified. That is a failure, not a skip.
 * `job` narrows the union to the lanes that ci.yml job runs.
 */
export function listCollectedTestFiles(repo = REPO, { job } = {}) {
  const errors = [];
  const bin = join(repo, "node_modules/.bin/vitest");
  if (!existsSync(bin)) {
    errors.push(
      `vitest not found at node_modules/.bin/vitest, so collection could not be verified. Run \`pnpm install\`.\n` +
        `  This check FAILS rather than skipping: "could not verify" must never read as "verified".`,
    );
    return { files: null, errors };
  }
  const union = new Set();
  for (const lane of COLLECTION_LANES) {
    if (job !== undefined && lane.job !== job) continue;
    let raw;
    try {
      raw = execFileSync(bin, lane.args, {
        cwd: repo,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (e) {
      errors.push(
        `the \`${lane.label}\` lane failed to enumerate its files, so collection could not be verified:\n` +
          `${String(e.stderr || e.message)
            .trim()
            .split("\n")
            .slice(-8)
            .map((l) => `    ${l}`)
            .join("\n")}\n` +
          `  A config that cannot even list its files collects nothing, and nothing reports green.`,
      );
      return { files: null, errors };
    }
    let entries;
    try {
      entries = JSON.parse(raw);
    } catch {
      errors.push(
        `the \`${lane.label}\` lane produced output that is not JSON. Cannot verify collection.`,
      );
      return { files: null, errors };
    }
    // An empty lane is always a bug: every lane in COLLECTION_LANES exists to carry files, so a
    // silently empty one means a broken `include` and a whole set of tests that now run nowhere.
    if (entries.length === 0) {
      errors.push(
        `the \`${lane.label}\` lane collected ZERO files. A lane that carries nothing is a broken\n` +
          `  \`include\`, and every file it was supposed to run now runs nowhere.`,
      );
      return { files: null, errors };
    }
    for (const entry of entries) {
      const file = relative(repo, entry.file).split(sep).join("/");
      if (!isIgnoredCensusTest(file)) union.add(file);
    }
  }
  return { files: union, errors };
}

function collectedByVitest() {
  const { files, errors } = listCollectedTestFiles(REPO);
  for (const message of errors) err(message);
  return files;
}

const pkgName = (dir) => JSON.parse(read(`${dir}/package.json`)).name;
const pkgTestScript = (dir) => JSON.parse(read(`${dir}/package.json`)).scripts?.test ?? null;

function main() {
  const reg = loadRegistry();
  const wf = parse(read(".github/workflows/ci.yml"));
  const rootPackage = JSON.parse(read("package.json"));
  const scriptTests = [
    ...tracked("scripts/*.test.mjs"),
    ...tracked("tools/*.test.mjs"),
    ...tracked("deploy/*.test.mjs"),
  ];
  const discovered = discoverGates();
  const productionImportClosure = checkProductionImportClosure(REPO);

  // ── 0. PRODUCTION IMPORT CLOSURE ─────────────────────────────────────────────────
  // Kept in the existing fast gate runner so a caller cannot run the skip/collection
  // checks while silently omitting the static V0.1 host-boundary check.
  for (const failure of productionImportClosure.failures) {
    err(
      `PRODUCTION IMPORT CLOSURE \`${failure}\`.\n` +
        "  Production host/runtime/launcher code must not depend on evaluation-owned Todo surfaces.",
    );
  }
  for (const failure of checkScriptTestLane({ rootPackage, workflow: wf, scriptTests })) {
    err(`SCRIPT SELF-TEST LANE ${failure}`);
  }

  // ── 1. GATE CENSUS (bidirectional) ────────────────────────────────────────────────
  const registered = new Set([...Object.keys(reg.gates), ...Object.keys(reg.waived)]);
  for (const gate of discovered.keys()) {
    if (!registered.has(gate)) {
      err(
        `UNREGISTERED GATE \`${gate}\` (found in ${[...discovered.get(gate).pkgs].join(", ")}).\n` +
          `  Every env-gated suite must declare itself. Either wire it to a ci.yml job under \`gates\`,\n` +
          `  or add a \`waived\` row with a reason and a \`cite\` to a tracked file that explains why.\n` +
          `  Default-deny: a new gated family is red on sight. That is the point — RPC_SHELL_LIVE sat\n` +
          `  unrun for weeks because nothing forced this declaration.`,
      );
    }
  }
  for (const gate of registered) {
    if (!discovered.has(gate)) {
      err(
        `STALE REGISTRY ROW \`${gate}\` — no env-gated test in the tree reads it. Remove the row.\n` +
          `  (Bidirectional on purpose: an accreting exemption list rots into a rubber stamp.)`,
      );
    }
  }

  // ── 2. GATE WIRING ────────────────────────────────────────────────────────────────
  for (const [gate, row] of Object.entries(reg.gates)) {
    const job = wf.jobs?.[row.job];
    if (!job) {
      err(`gate \`${gate}\` names job \`${row.job}\`, which does not exist in ci.yml.`);
      continue;
    }

    const setsVar =
      (job.steps ?? []).some((s) => s.env && Object.hasOwn(s.env, gate)) ||
      (job.env && Object.hasOwn(job.env, gate));
    if (!setsVar) {
      err(
        `gate \`${gate}\` claims job \`${row.job}\`, but that job never sets ${gate} in any step's \`env:\`.\n` +
          `  This is failure mode 3: the var silently dropped during an unrelated edit; suites skip; green.`,
      );
    }

    // Every package whose tests read this gate must be reachable by that job's run commands.
    const runText = (job.steps ?? []).map((s) => s.run ?? "").join("\n");
    const recursive = /pnpm\s+-r\b/.test(runText);
    const bypassesScript = /exec\s+vitest\s+run/.test(runText);
    for (const dir of discovered.get(gate)?.pkgs ?? []) {
      if (recursive) continue;
      const name = pkgName(dir);
      if (!runText.includes(name)) {
        err(
          `gate \`${gate}\` is read by tests in \`${dir}\` (${name}), but job \`${row.job}\` never runs that package.\n` +
            `  Its run steps filter to other packages, so those gated suites never execute even with the flag set.`,
        );
        continue;
      }
      // The live jobs invoke `pnpm --filter X exec vitest run …` to get a JSON report, which
      // BYPASSES the package's own `test` script. Sound only while that script is a bare
      // `vitest run`. If a package later adopts a positional name-filter,
      // the bypass would silently run a DIFFERENT, larger set than `pnpm -r test` does —
      // collection drift between two lanes that both claim to be authoritative.
      const script = pkgTestScript(dir) ?? "";
      if (bypassesScript && !isBareVitestRun(script)) {
        err(
          `job \`${row.job}\` runs \`exec vitest run\` (to emit a JSON report), which bypasses ` +
            `\`${dir}\`'s test script — and that script is not a bare \`vitest run\` (it is \`${script}\`).\n` +
            `  The job would collect a different file set than \`pnpm -r test\` does. Align them.`,
        );
      }
    }
  }

  for (const [gate, row] of Object.entries(reg.waived)) {
    if (!row.reason?.trim())
      err(`waived gate \`${gate}\` has no \`reason\`. A waiver must state why.`);
    // NO CITE VALIDATION. This gate's job is skipped-≠-green — an executable property of the test
    // tree. It used to also require every waiver's `cite` to name a tracked file that mentions the
    // gate, which coupled a CODE gate to the DOC tree: archiving a plan doc turned `lint-test-gates`
    // red, and because it is an early step in the fail-fast `checks` job, that red switched off
    // every product lint behind it. Observed 2026-08-12: a docs cleanup deleted the file
    // `CC_API_LIVE` cited, and steps 11-31 of `checks` stopped running. The reason string stays
    // required — a waiver still may not be a bare assertion — but where the reason was written
    // down is not this gate's business.
  }

  // ── 3. COLLECTION CENSUS ──────────────────────────────────────────────────────────
  const allTests = [...new Set(repositoryVitestTests())]
    .filter((file) => !isIgnoredCensusTest(file))
    .sort();
  const allTestSet = new Set(allTests);
  const byPkg = new Map();
  for (const f of allTests) {
    const dir = f.split("/").slice(0, 2).join("/");
    if (!byPkg.has(dir)) byPkg.set(dir, []);
    byPkg.get(dir).push(f);
  }

  // 3a. COLLECTION IS CONFIG, NEVER CLI TOKENS. Keeping every `test` script a bare `vitest run` is
  // what makes the per-package lane and the root lane agree BY CONSTRUCTION: both resolve the same
  // per-package vitest config, so there is no second definition to drift. It also keeps the live
  // jobs' `exec vitest run` bypass sound (check 2 above relies on the same property).
  for (const [dir, files] of byPkg) {
    const script = pkgTestScript(dir);
    if (!script) {
      err(
        `package \`${dir}\` has ${files.length} test file(s) but no \`test\` script — nothing runs them.`,
      );
      continue;
    }
    if (!isBareVitestRun(script)) {
      err(
        `package \`${dir}\`'s test script is \`${script}\`, not a bare \`vitest run\`.\n` +
          `  Positional filters there bind ONLY to \`pnpm --filter ${dir} test\`; the root lane and the\n` +
          `  live jobs' \`exec vitest run\` never see them, so the two lanes collect different sets while both\n` +
          `  claim authority. Move the filter into \`${dir}/vitest.config.ts\` as \`include\`/\`exclude\`, where every\n` +
          `  lane reads one definition. (A genuinely separate lane gets its OWN config plus its own script.)`,
      );
    }
  }

  // 3b. THE CENSUS ITSELF, BIDIRECTIONAL, against what vitest actually collects.
  //   tracked but NOT collected  → a SILENCE: the file reports as neither passed nor skipped, but
  //                                as nothing at all, so no skip-count assertion can ever see it.
  //   collected but NOT tracked  → a PHANTOM: vitest 4's default `exclude` is only node_modules and
  //                                .git, and its default `include` matches `.js`, so a stale
  //                                gitignored `dist/**/*.test.js` gets run as its own suite against
  //                                old output. The root config excludes `dist`; this keeps it shut,
  //                                and catches any other untracked file that sneaks into a lane.
  for (const lane of COLLECTION_LANES) {
    if (!wf.jobs?.[lane.job]) {
      err(
        `the \`${lane.label}\` lane names job \`${lane.job}\`, which does not exist in ci.yml.\n` +
          `  Its files are collected by NOTHING in CI. Wire the lane to a live job.`,
      );
    }
  }
  const collected = collectedByVitest();
  const allowed = new Set(Object.keys(reg.uncollected ?? {}));
  const seenUncollected = new Set();

  if (collected !== null) {
    for (const f of allTests) {
      if (collected.has(f)) continue;
      if (allowed.has(f)) {
        seenUncollected.add(f);
        continue;
      }
      err(
        `UNCOLLECTED TEST FILE \`${f}\`.\n` +
          `  No lane collects it — vitest was asked directly (\`vitest list --filesOnly\`) and did not list it,\n` +
          `  so it reports as neither passed nor skipped, but as nothing at all. Usually an \`exclude\` in a\n` +
          `  vitest config, or a file outside every project's root. Fix the config or add a cited\n` +
          `  \`uncollected\` row.`,
      );
    }
    for (const f of [...collected].sort()) {
      if (allTestSet.has(f)) continue;
      err(
        `PHANTOM COLLECTED FILE \`${f}\` — vitest collects it, but git does not track it and it is not an\n` +
          `  untracked working file either (it is gitignored). Almost always stale build output: a \`dist/\`\n` +
          `  copy of a test that now runs a SECOND time against old code, reporting failures that belong to\n` +
          `  no source file. Delete the artifact, or exclude it in the config that collects it.`,
      );
    }
    for (const f of allowed) {
      if (!seenUncollected.has(f)) {
        err(`STALE \`uncollected\` ROW \`${f}\` — it is collected now (or gone). Remove the row.`);
      }
      const row = reg.uncollected[f];
      if (row && !row.reason?.trim()) err(`\`uncollected\` row \`${f}\` has no \`reason\`.`);
      // A FILE OUTSIDE EVERY LANE MUST NAME A LIVING JOB THAT RUNS IT. This is the one real
      // property lost when the waiver `cite` check was dropped on 2026-08-12, and it cost
      // something immediately: `harness/test/e2e.test.ts` — Chrome aliveness, 5 fixtures x 3
      // families, the leak oracle and machine-stop — sat excluded from both lanes on the grounds
      // that the `latency` job ran it, and that job had been deleted. Nothing collected the file
      // at all and nothing noticed. Restored here as a CODE-vs-CODE check (registry against
      // ci.yml) rather than the old code-vs-prose one: an exclusion is only honest if something
      // still executes the file, and that is checkable without reading a document.
      if (row && !row.job) {
        err(
          `\`uncollected\` row \`${f}\` names no \`job\`.\n` +
            `  A file outside every lane is only excluded, not skipped, if some job runs it. Name that job.`,
        );
      } else if (row && !wf.jobs?.[row.job]) {
        err(
          `\`uncollected\` row \`${f}\` names job \`${row.job}\`, which does not exist in ci.yml.\n` +
            `  The file is collected by NOTHING. Wire it to a live job or delete the file.`,
        );
      }
    }
  }

  // ── report ────────────────────────────────────────────────────────────────────────
  const wired = Object.keys(reg.gates).length;
  const waived = Object.keys(reg.waived).length;
  if (errors.length === 0) {
    console.log(
      `lint-test-gates: ${discovered.size} gate(s) discovered · ${wired} wired to CI · ${waived} waived (cited) · ` +
        `${allTests.length} test files, ${collected?.size ?? "?"} collected across ${COLLECTION_LANES.length} lane(s) ` +
        `(${COLLECTION_LANES.map((l) => l.label).join(" + ")}), ${allowed.size} uncollected (cited) · ` +
        `${scriptTests.length} script self-test(s) inventoried; package/CI connected`,
    );
    console.log(
      `lint-test-gates: production import closure confined (${productionImportClosure.productionModules} roots, ` +
        `${productionImportClosure.resolvedEdges} resolved edges).`,
    );
    console.log("lint-test-gates: gate registry ↔ tree ↔ ci.yml consistent.");
    return 0;
  }
  for (const e of errors) console.error(`\nlint-test-gates: ${e}`);
  console.error(
    `\nlint-test-gates: ${errors.length} problem(s). A suite that does not run must never report green.`,
  );
  return 1;
}

// Only run the lint when invoked directly. Importers reuse the discovery and collection
// helpers rather than re-implementing them — a second copy would drift.
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) process.exit(main());
