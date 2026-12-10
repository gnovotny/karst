#!/usr/bin/env node
/**
 * Whether the `dev --watch` generator worker writes what fresh processes write. In one worker: the catalog chain
 * twice (the second run on what the worker kept from the first; it says when the worker was
 * replaced between them), then the UI stylesheet generator, which must skip (its exact skip:
 * nothing changed); then the chain in fresh processes (`scripts/catalog.mjs`). Then a sequence of
 * edits, each kept for the next (`EDITS`), with the worker's chain and then the fresh chain on each:
 * a body edit, on which the worker must skip at least one recorded step (guidance, templates,
 * blueprints; none reads the edited file); a prop type that adds union literals; the first use of
 * literals other components' unions hold; a new catalog file no file imports. Then a type error in
 * that file, which the worker must refuse leaving every output as it was, and its fix; then every
 * edit undone, where the worker's chain must equal the first fresh chain. The worker keeps its
 * catalog program's syntax trees across the sequence (`warmCatalogProgram`) unless it retires; each replacement is noted.
 * Every generator output is compared by sha256. Not part of a test lane: it runs the chain fifteen
 * times. Exits 1 on any difference, and restores the edited files.
 */
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { GENERATED_FILES, GENERATED_TREES } from "../tools/source-watch/classify.mjs";
import { generatorWorker } from "../tools/source-watch/supervisor.mjs";

const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Every generator output on disk, with its hash. */
function outputs() {
  const listed = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "*.gen.*",
      ...GENERATED_TREES,
    ],
    { cwd: CHECKOUT, encoding: "utf8" },
  );
  const paths = [...new Set([...listed.split("\0").filter(Boolean), ...GENERATED_FILES])].sort();
  return new Map(
    paths.map((path) => {
      try {
        return [
          path,
          createHash("sha256")
            .update(readFileSync(join(CHECKOUT, path)))
            .digest("hex"),
        ];
      } catch {
        return [path, null];
      }
    }),
  );
}

function differences(expected, actual) {
  const paths = new Set([...expected.keys(), ...actual.keys()]);
  return [...paths].filter((path) => expected.get(path) !== actual.get(path)).sort();
}

const lines = [];
const worker = generatorWorker(CHECKOUT, (line) => {
  lines.push(line);
  process.stderr.write(`identity: ${line}\n`);
});
const timed = async (label, work) => {
  const started = performance.now();
  const result = await work();
  process.stderr.write(
    `identity: ${label} took ${((performance.now() - started) / 1000).toFixed(1)} s\n`,
  );
  return result;
};
const BUTTON = "packages/catalog/src/solid/ui/button.tsx";
const PROBE = "packages/catalog/src/solid/order-probe.ts";
/** `[label, path, from, to]`: each applies to the file as the edits before left it; a `null` `from` writes `to` as a new file. */
const EDITS = [
  // A repeated `omit` key (the catalog swap measurements' Button edit).
  [
    "body edit",
    BUTTON,
    'props as ButtonProps,\n    "variant",\n',
    'props as ButtonProps,\n    "variant",\n    "variant",\n',
  ],
  [
    "prop type edit",
    BUTTON,
    "children?: JSX.Element }",
    'children?: JSX.Element; zetaProbe?: "zeta" | "alpha" | "mid" }',
  ],
  [
    "first literal use",
    BUTTON,
    "const buttonVariants = cva(",
    'const ORDER_PROBE = ["vertical", "horizontal", "end", "start", "top", "bottom"] as const\nvoid ORDER_PROBE\n\nconst buttonVariants = cva(',
  ],
  [
    "new catalog file",
    PROBE,
    null,
    'export type OrderProbe = "zeta" | "vertical" | "start";\nexport const ORDER_PROBE_SIDES = ["bottom", "end"] as const;\n',
  ],
];
const ERROR = "export const ORDER_PROBE_ERROR: string = 1;\n";

function freshChain(label) {
  return timed(label, () =>
    spawnSync(process.execPath, ["scripts/catalog.mjs"], { cwd: CHECKOUT, stdio: "inherit" }),
  );
}

/** Snapshots `[label, outputs, against]`: `against` names the fresh run they must equal. */
const snapshots = [];
const expected = new Map();
let failed = false;
const originals = new Map([
  [BUTTON, readFileSync(join(CHECKOUT, BUTTON), "utf8")],
  [PROBE, null],
]);
const texts = new Map(originals);
function write(path, text) {
  texts.set(path, text);
  if (text === null) rmSync(join(CHECKOUT, path), { force: true });
  else writeFileSync(join(CHECKOUT, path), text);
}
function restore() {
  for (const [path, text] of originals) write(path, text);
}
for (const [label, path, from] of EDITS) {
  if (from !== null && !texts.get(path).includes(from)) {
    process.stderr.write(`identity: ${path} no longer contains the ${label}'s anchor ${from}\n`);
    process.exit(1);
  }
}
const workerRun = async (label, kind, dirty, against, { refuse = false } = {}) => {
  const before = worker.starts();
  const { code, skipped, unchanged = [] } = await timed(label, () => worker.run(kind, dirty));
  if (refuse ? code === 0 : code !== 0)
    throw new Error(
      `${label} ${refuse ? "passed; it should have refused" : "failed"} (exit ${String(code)})`,
    );
  // The first run starts the first worker; any other start replaced one.
  if (worker.starts() - before > (before === 0 ? 1 : 0))
    process.stdout.write(
      `note: the worker was replaced during the ${label}; the next run starts in a new worker\n`,
    );
  if (kind === "catalog")
    process.stdout.write(
      `note: the ${label} skipped ${unchanged.length === 0 ? "no step" : unchanged.join(", ")} as unchanged\n`,
    );
  snapshots.push([label, outputs(), against]);
  return { skipped, unchanged };
};
try {
  await workerRun("worker catalog chain (first run)", "catalog", [], "fresh");
  await workerRun("worker catalog chain (second run)", "catalog", [], "fresh");
  const { skipped } = await workerRun("worker UI stylesheet", "ui", [], "fresh");
  if (!skipped) {
    failed = true;
    process.stdout.write(
      "FAILED: the worker UI stylesheet ran its build on an unchanged tree; its exact skip should have held\n",
    );
  }
  const fresh = await freshChain("fresh catalog chain");
  if (fresh.status !== 0)
    throw new Error(`the fresh catalog chain failed (exit ${String(fresh.status)})`);
  expected.set("fresh", outputs());
  for (const [label, path, from, to] of EDITS) {
    write(path, from === null ? to : texts.get(path).replace(from, to));
    const { unchanged } = await workerRun(
      `worker catalog chain (${label})`,
      "catalog",
      [path],
      `fresh after the ${label}`,
    );
    if (label === "body edit" && unchanged.length === 0) {
      failed = true;
      process.stdout.write(
        "FAILED: the worker catalog chain (body edit) skipped no recorded step; none of them reads the edited file\n",
      );
    }
    const edited = await freshChain(`fresh catalog chain (${label})`);
    if (edited.status !== 0)
      throw new Error(
        `the fresh catalog chain on the ${label} failed (exit ${String(edited.status)})`,
      );
    expected.set(`fresh after the ${label}`, outputs());
  }
  const last = `fresh after the ${EDITS.at(-1)[0]}`;
  const probe = texts.get(PROBE);
  write(PROBE, probe + ERROR);
  await workerRun("worker catalog chain (type error)", "catalog", [PROBE], last, { refuse: true });
  write(PROBE, probe);
  await workerRun("worker catalog chain (type error fixed)", "catalog", [PROBE], last);
  restore();
  await workerRun("worker catalog chain (edits undone)", "catalog", [...originals.keys()], "fresh");
} catch (error) {
  failed = true;
  process.stderr.write(`identity: ${error instanceof Error ? error.message : String(error)}\n`);
} finally {
  worker.stop();
  restore();
}
for (const [label, actual, against] of snapshots) {
  const want = expected.get(against);
  if (want === undefined) continue;
  const differ = differences(want, actual);
  if (differ.length === 0) {
    process.stdout.write(
      `identical: ${label} and the ${against} chain (${String(want.size)} outputs)\n`,
    );
  } else {
    failed = true;
    process.stdout.write(`DIFFERENT: ${label} and the ${against} chain: ${differ.join(", ")}\n`);
  }
}
process.exitCode = failed ? 1 : 0;
