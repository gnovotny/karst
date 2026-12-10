#!/usr/bin/env node
// scripts/lint-typecheck-coverage.test.mjs — self-test for the typecheck-coverage gate.
//
// Collected by `run-script-tests.mjs` (`pnpm test:scripts`), which is outside vitest by design:
// a checker over the repo's tsconfigs cannot depend on the lane those tsconfigs gate.
//
// VERIFIED IN THE FAILING DIRECTION. This gate is default-deny and lands with its population at
// zero, so a green run proves nothing on its own — every refusal below is exercised: an unclaimed
// file, a stale exemption, a rewritten root script, a member with no `typecheck`, and a member
// whose `typecheck` is not a `tsrs -p` invocation or the retired repository TypeScript.
//
// The workspace-shape cases use THROWAWAY trees under the OS temp dir, never this worktree:
// sessions share one tree here, and a fixture file written mid-run can be swept into a neighbour's
// commit. Exact workspace members keep parser fixtures independent of Git; the live-tree case
// below covers the real workspace-glob census.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";

import {
  EXEMPT,
  declaredRoots,
  evaluate,
  gateConfigs,
  isExempt,
  parseMemberTypecheck,
  trackedTypeScript,
} from "./lint-typecheck-coverage.mjs";

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${err.message}`);
  }
};
const eq = (actual, expected, what) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what}: expected ${e}, got ${a}`);
};
const throws = (fn, fragment, what) => {
  let message = null;
  try {
    fn();
  } catch (err) {
    message = err.message;
  }
  if (message === null) throw new Error(`${what}: expected a throw, got none`);
  if (!message.includes(fragment)) {
    throw new Error(
      `${what}: expected message containing ${JSON.stringify(fragment)}, got ${message}`,
    );
  }
};

/** A throwaway tree with the given files; returns its path. Caller removes it. */
const scratchTree = (files) => {
  const root = mkdtempSync(join(tmpdir(), "karst-typecheck-coverage-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
};

const workspace = (...members) =>
  `packages:\n${members.map((member) => `  - ${member}\n`).join("")}`;
const rootManifest = (typecheck) => JSON.stringify({ scripts: { typecheck } });
let liveTracked;
let liveConfigs;
const trackedOnce = () => (liveTracked ??= trackedTypeScript());
const configsOnce = () => (liveConfigs ??= gateConfigs());

console.log("lint-typecheck-coverage.test: verdict");

check("an unclaimed tracked file is reported", () => {
  const { uncovered, stale } = evaluate(["a/kept.ts", "a/orphan.mts"], new Set(["a/kept.ts"]), [
    { prefix: "a/", suffix: ".fixture.ts", why: "x" },
  ]);
  eq(uncovered, ["a/orphan.mts"], "uncovered");
  eq(stale.length, 1, "stale count");
});

check("an exempt file is NOT reported even though nothing claims it", () => {
  const { uncovered } = evaluate(["a/orphan.ts", "goldens/snap.tsx"], new Set(["a/orphan.ts"]), [
    { prefix: "goldens/", why: "x" },
  ]);
  eq(uncovered, [], "uncovered");
});

check("a suffix narrows an exemption to one file shape", () => {
  const exempt = [{ prefix: "fx/", suffix: ".checkpoint.ts", why: "x" }];
  eq(isExempt("fx/a.checkpoint.ts", exempt), true, "checkpoint exempt");
  eq(isExempt("fx/a.ts", exempt), false, "sibling not exempt");
  const { uncovered } = evaluate(["fx/a.checkpoint.ts", "fx/a.ts"], new Set(), exempt);
  eq(uncovered, ["fx/a.ts"], "uncovered");
});

check("an exemption matching nothing is stale and refuses", () => {
  const { stale } = evaluate(["src/a.ts"], new Set(["src/a.ts"]), [
    { prefix: "deleted-corpus/", why: "x" },
  ]);
  eq(
    stale.map((e) => e.prefix),
    ["deleted-corpus/"],
    "stale",
  );
});

check("the repo's own EXEMPT entries all still describe tracked files", () => {
  const tracked = trackedOnce();
  const { stale } = evaluate(tracked, new Set(tracked), EXEMPT);
  eq(
    stale.map((e) => e.prefix),
    [],
    "stale",
  );
});

console.log("lint-typecheck-coverage.test: enumeration");

check("only TypeScript extensions are enumerated, and there are many", () => {
  const tracked = trackedOnce();
  const bad = tracked.filter((p) => !/\.(?:ts|mts|cts|tsx)$/.test(p));
  eq(bad, [], "non-TypeScript entries");
  if (tracked.length < 500) throw new Error(`expected a full tree, got ${tracked.length} files`);
});

check("the working-tree census includes live untracked source and ignores deleted paths", () => {
  const root = scratchTree({
    "kept.ts": "export const kept = 1;\n",
    "deleted.ts": "export const deleted = 1;\n",
    "live.mts": "export const live = 1;\n",
  });
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "kept.ts", "deleted.ts"], { cwd: root });
    rmSync(join(root, "deleted.ts"));
    eq(trackedTypeScript(root), ["kept.ts", "live.mts"], "visible TypeScript");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

console.log("lint-typecheck-coverage.test: gate shape");

check("the real repo's gate resolves to the root config plus every member", () => {
  const configs = configsOnce();
  eq(configs[0], { dir: ".", config: "tsconfig.json" }, "root entry");
  const dirs = configs.map((c) => c.dir);
  for (const expected of [
    "packages/catalog",
    "packages/client-runtime",
    "packages/nf-transform",
    "packages/nf-interpreter",
    "packages/authoring-surface",
  ]) {
    if (!dirs.includes(expected)) throw new Error(`missing member ${expected}`);
  }
  for (const deleted of [
    "packages/reactive-host",
    "packages/reactive-value",
    "packages/routing",
    "packages/runtime-ui",
  ]) {
    if (dirs.includes(deleted)) throw new Error(`deleted member still enrolled: ${deleted}`);
  }
  if (configs.length < 30) throw new Error(`expected every member, got ${configs.length}`);
});

check("a root script that drops either half refuses", () => {
  for (const script of [
    "tsrs -p tsconfig.json",
    "pnpm -r typecheck",
    "",
    "tsc -p tsconfig.json && pnpm -r typecheck",
  ]) {
    const root = scratchTree({
      "package.json": rootManifest(script),
      "pnpm-workspace.yaml": workspace(),
    });
    try {
      throws(() => gateConfigs(root), "must be", `root script ${JSON.stringify(script)}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

check(
  "a member declaring no typecheck script refuses — `pnpm -r run` would skip it silently",
  () => {
    const root = scratchTree({
      "package.json": rootManifest("tsrs -p tsconfig.json && pnpm -r typecheck"),
      "pnpm-workspace.yaml": workspace("packages/quiet"),
      "packages/quiet/package.json": JSON.stringify({ name: "quiet", scripts: { build: "tsc" } }),
    });
    try {
      throws(() => gateConfigs(root), "SKIPS it in silence", "silent member");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

check("a member whose typecheck is not `tsrs -p <config>` refuses", () => {
  const root = scratchTree({
    "package.json": rootManifest("tsrs -p tsconfig.json && pnpm -r typecheck"),
    "pnpm-workspace.yaml": workspace("packages/odd"),
    "packages/odd/package.json": JSON.stringify({ name: "odd", scripts: { typecheck: "echo ok" } }),
  });
  try {
    throws(() => gateConfigs(root), "must be `tsrs -p <config>`", "unreadable member script");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const splitFiles = {
  "package.json": rootManifest("tsrs -p tsconfig.json && pnpm -r typecheck"),
  "pnpm-workspace.yaml": workspace("packages/split"),
  "packages/split/package.json": JSON.stringify({
    name: "split",
    scripts: { typecheck: "tsrs -p tsconfig.json && tsrs -p tsconfig.test.json" },
  }),
  "packages/split/src/index.ts": "export const n = 1;\n",
  "packages/split/test/ok.test.ts": "export const t = 1;\n",
  "packages/split/tsconfig.json": JSON.stringify({
    compilerOptions: { noEmit: true },
    include: ["src"],
  }),
  "packages/split/tsconfig.test.json": JSON.stringify({
    compilerOptions: { noEmit: true },
    include: ["test"],
  }),
};

check("a member typecheck may compose multiple tsrs -p configs with &&", () => {
  eq(parseMemberTypecheck("tsrs -p tsconfig.json", "pkg"), ["tsconfig.json"], "single");
  const root = scratchTree(splitFiles);
  try {
    eq(
      parseMemberTypecheck(
        "tsrs -p tsconfig.json && tsrs -p tsconfig.test.json",
        "packages/split",
        root,
      ),
      ["tsconfig.json", "tsconfig.test.json"],
      "composed",
    );
    const split = gateConfigs(root).filter((c) => c.dir === "packages/split");
    eq(
      split,
      [
        { dir: "packages/split", config: "tsconfig.json" },
        { dir: "packages/split", config: "tsconfig.test.json" },
      ],
      "composed member configs",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check("tsrs programs cover separate merged subtrees", () => {
  const script =
    "tsrs -p tsconfig.json && tsrs -p browser-node/tsconfig.json && tsrs -p browser-node/tsconfig.test.json";
  const root = scratchTree({
    ...splitFiles,
    "packages/split/package.json": JSON.stringify({
      name: "split",
      scripts: { typecheck: script },
    }),
    "packages/split/browser-node/src/index.ts": "export const worker = 1;\n",
    "packages/split/browser-node/test/ok.test.ts": "export const test = 1;\n",
    "packages/split/browser-node/tsconfig.json": JSON.stringify({ include: ["src"] }),
    "packages/split/browser-node/tsconfig.test.json": JSON.stringify({ include: ["test"] }),
  });
  try {
    eq(
      gateConfigs(root).filter((entry) => entry.dir === "packages/split"),
      [
        { dir: "packages/split", config: "tsconfig.json" },
        { dir: "packages/split", config: "browser-node/tsconfig.json" },
        { dir: "packages/split", config: "browser-node/tsconfig.test.json" },
      ],
      "explicit compiler configs",
    );
    throws(
      () =>
        parseMemberTypecheck(
          script + " && node scripts/check.mjs -p tsconfig.json",
          "packages/split",
          root,
        ),
      "must be `tsrs -p <config>`",
      "an arbitrary node script cannot establish coverage",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check("a member typecheck on the retired repository TypeScript refuses", () => {
  // The repository carries one TypeScript 7, tsrs.
  for (const script of [
    "tsc -p tsconfig.json",
    "node ../../node_modules/typescript/bin/tsc -p tsconfig.json",
    "node node_modules/typescript/bin/tsc -p tsconfig.json",
  ]) {
    throws(() => parseMemberTypecheck(script, "pkg"), "must be `tsrs -p <config>`", script);
  }
});

check("a member typecheck that is only tsconfig.test.json refuses", () => {
  throws(
    () => parseMemberTypecheck("tsrs -p tsconfig.test.json", "pkg"),
    "tsconfig.test.json as its only program",
    "collapsed to the test program",
  );
});

check("two programs that share a root refuse", () => {
  const root = scratchTree({
    ...splitFiles,
    "packages/split/tsconfig.test.json": JSON.stringify({
      compilerOptions: { noEmit: true },
      include: ["src", "test"],
    }),
  });
  try {
    throws(
      () =>
        parseMemberTypecheck(
          "tsrs -p tsconfig.json && tsrs -p tsconfig.test.json",
          "packages/split",
          root,
        ),
      "both own packages/split/src/index.ts",
      "overlapping include",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

console.log("lint-typecheck-coverage.test: roots");

check("declaredRoots reads the roots include/exclude select, not what imports reach", () => {
  const roots = declaredRoots({ dir: ".", config: "tsconfig.json" });
  if (!roots.includes("vitest.shared.ts")) throw new Error("root vitest.shared.ts is not a root");
  // `packages/nf-core/src/payload.ts` IS in the root program — `scripts/` imports it — but it is
  // a root of `packages/nf-core`, never of this config. That distinction is the whole point.
  if (roots.includes("packages/nf-core/src/payload.ts")) {
    throw new Error("declaredRoots leaked a transitively-reached file");
  }
  if (roots.some((p) => p.startsWith("tools/style-cutover/generated/"))) {
    throw new Error("the staged cutover corpus is excluded and must not appear");
  }
});

check("declaredRoots refuses a malformed config instead of claiming zero roots", () => {
  const root = scratchTree({ "tsconfig.json": "{" });
  try {
    throws(
      () => declaredRoots({ dir: ".", config: "tsconfig.json" }, root),
      "cannot be read",
      "malformed config",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

check("the full declared-root sweep stays below the subprocess regression bound", () => {
  const configs = configsOnce();
  const started = performance.now();
  let roots = 0;
  for (const config of configs) roots += declaredRoots(config).length;
  const elapsed = performance.now() - started;
  if (roots < 2_000) throw new Error(`expected the full tree, got ${roots} roots`);
  if (elapsed >= 5_000) {
    throw new Error(
      `expected ${configs.length} configs below 5000ms, took ${elapsed.toFixed(0)}ms`,
    );
  }
});

if (failures > 0) {
  console.error(`lint-typecheck-coverage.test: ${failures} failure(s)`);
  process.exitCode = 1;
} else {
  console.log("lint-typecheck-coverage.test: all checks passed");
}
