#!/usr/bin/env node
// scripts/nf-perf-compare-cases.mjs — side-local timed cases for the NF perf comparison.
//
//   node --expose-gc --import tsx scripts/nf-perf-compare-cases.mjs \
//     --root <checkout> --group micro|interp [--scale S]
//
// `scripts/nf-perf-compare.mjs` runs this file from the gate's own checkout against each compared
// checkout (`--root`). Every product import is an absolute path into `--root`, so one entry file
// measures both sides even when only one of them contains it. Inputs are source text owned by
// this file or read from the gate's checkout, never stored NF: the compared sides may store
// different formats, so each side normalizes the same bytes itself.
//
// One JSON object is written to stdout. Each case reports the median and mean wall time of one
// iteration (one pass over the whole corpus or workload), measured after warmup iterations and
// one forced collection. The gate uses the median: it keeps the typical scavenge cost of an
// iteration but not a transient stall from another process, which the mean absorbed in the A/A run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const GATE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const MICRO_CASES = Object.freeze(["normalize", "hash", "validateNode", "codec", "print"]);
export const INTERP_CASES = Object.freeze(["interp-strict", "interp-relaxed"]);
export const INTERP_WORKLOAD_NAME = "interp-constructs-v2";

/**
 * Measured and warmup iterations per case at `--scale 1`, sized so each measured loop takes
 * about 1.5 s on the reference laptop: short loops let one scheduler stall move the median.
 */
export const CASE_ITERATIONS = Object.freeze({
  normalize: [10, 3],
  hash: [30, 8],
  validateNode: [120, 30],
  codec: [60, 15],
  print: [80, 20],
  "interp-strict": [40, 10],
  "interp-relaxed": [40, 10],
});

/**
 * The 60-file `panels` fixture of the installed milestone runner
 * (docs/receipts/preparation-performance/edit-milestones-2026-09-13/probes/run.mjs), byte for
 * byte: `src/App.tsx` importing and rendering 59 panels. The opening App label is used.
 */
const PANEL_COUNT = 60;
const panel = (i) => `import { For, createMemo, createSignal } from "solid-js";

type Item${i} = { id: number; label: string; done: boolean };

export function Panel${i}(props: { title: string }) {
  const [items, setItems] = createSignal<Item${i}[]>([]);
  const [draft, setDraft] = createSignal("");
  const remaining = createMemo(() => items().filter(item => !item.done).length);
  let nextId = 1;
  function add() {
    const label = draft().trim();
    if (!label) return;
    setItems(list => [...list, { id: nextId, label, done: false }]);
    nextId = nextId + 1;
    setDraft("");
  }
  function toggle(id: number) {
    setItems(list => list.map(item => item.id === id ? { ...item, done: !item.done } : item));
  }
  return (
    <section id="panel-${i}">
      <h2>{props.title} ({remaining()})</h2>
      <input value={draft()} onInput={event => setDraft(event.currentTarget.value)} />
      <button onClick={add}>Add</button>
      <ul>
        <For each={items()}>
          {item => <li class={item.done ? "done" : ""} onClick={() => toggle(item.id)}>{item.label}</li>}
        </For>
      </ul>
    </section>
  );
}
`;
const panelIds = Array.from({ length: PANEL_COUNT - 1 }, (_, i) => i + 1);
const panelsApp = (
  label,
) => `${panelIds.map((i) => `import { Panel${i} } from "./Panel${i}";`).join("\n")}

export default function App() {
  return (
    <main>
      <h1>${label}</h1>
${panelIds.map((i) => `      <Panel${i} title="Panel ${i}" />`).join("\n")}
    </main>
  );
}
`;

/**
 * Fixed source corpus: the 60 panels files plus the installed TODO fixture, which carries more
 * type syntax (type aliases, generic calls, `as const`). Read from the gate's checkout so both
 * sides receive identical bytes.
 */
export function microCorpus(gateRoot = GATE_ROOT) {
  const todoTest = readFileSync(
    join(gateRoot, "packages/cli/test/client-todo-product.test.ts"),
    "utf8",
  );
  const todo = todoTest.match(/^const TODO_APP = `([\s\S]*?)^`;$/mu)?.[1];
  if (todo === undefined || !todo.includes("No todos")) {
    throw new Error(
      "TODO fixture source is missing from packages/cli/test/client-todo-product.test.ts",
    );
  }
  return [
    { path: "src/App.tsx", source: panelsApp("T0 opening") },
    ...panelIds.map((i) => ({ path: `src/Panel${i}.tsx`, source: panel(i) })),
    { path: "todo/App.tsx", source: todo },
  ];
}

/**
 * `interp-constructs-v2`: one module drawn from the interpreter test sources and exercising the
 * constructs the kind splits touch where the interpreter evaluates them:
 * - loop declarations with per-iteration closures (`for-declarations.test.ts`),
 * - `switch` with `case`, a block clause and `default` (`t262-statements.test.ts`),
 * - default and rest parameters (`optional-server-parameters.test.ts`),
 * - object rest destructuring and array-pattern parameters (`t262-statements.test.ts`),
 * - `while` back-edges, owned array walks and template literals (`fuel-determinism.test.ts`).
 * Object methods throw KST_INTERPRETER_EVALUATION_INVALID under both profiles, so they are absent. `expr!` evaluates only
 * under the relaxed profile (strict throws KST_INTERPRETER_EVALUATION_INVALID for `AsExpr`), so it sits in
 * {@link INTERP_RELAXED_EXTENSION}, which only the relaxed case loads and invokes.
 * Type annotations are present so type-representation changes reach the measured module.
 */
export const INTERP_WORKLOAD = `function classify(value: number): string {
  switch (value % 4) {
    case 0: return "zero";
    case 1: return "one";
    case 2: { const label = "two"; return label; }
    default: return "many";
  }
}
function total(first: number, fallback = 1, ...rest: number[]): number {
  let sum = first + fallback;
  for (const value of rest) sum += value;
  return sum;
}
function pick(record: { a: number; b?: number; c: number; d: number }): number {
  const { a, ...others } = record;
  return a + (others.b ?? 0) + others.c + (typeof others.a === "undefined" ? 1 : 0);
}
export function run(n: number) {
  const fs: Array<() => number[]> = [];
  const out: string[] = [];
  for (let i = 0, j = i + 10; i < n; i++) {
    fs.push(() => [i, j]);
    j += 2;
    if (i % 3 === 1) continue;
    out.push(classify(i));
  }
  const pairs = fs.map(f => f());
  const counts: Record<string, number> = { zero: 0, one: 0, two: 0, many: 0 };
  for (const label of out) counts[label] = counts[label] + 1;
  let acc = 0;
  let k = 0;
  while (k < n) {
    acc = acc + total(k, undefined, k, k + 1) + pick({ a: k, b: 2, c: 3, d: 4 });
    k = k + 1;
  }
  const squares = pairs.filter(([i]) => i % 2 === 0).map(([i, j]) => i * j);
  const joined = \`\${squares.length}:\${squares.slice(0, 3).join("-")}\`;
  return [acc, counts.zero, counts.one, counts.two, counts.many, joined, squares.reduce((a, b) => a + b, 0)];
}
`;
/** Relaxed-only: `expr!` (non-null assertion), which the strict profile refuses. */
export const INTERP_RELAXED_EXTENSION = `export function runNonNull(n: number): number {
  const values: Array<number | undefined> = [];
  for (let i = 0; i < n; i++) values.push(i);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += values[i]! + 1;
  return sum;
}
`;
const INTERP_ARGUMENT = 200;
const INTERP_INVOKES_PER_ITERATION = 5;
const INTERP_EXPECTED = Object.freeze([81200, 33, 33, 34, 33, "100:0-32-80", 2745600]);
const INTERP_NON_NULL_EXPECTED = 20100;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
/** A compared checkout keeps the source coordinates from its own revision. */
export function benchmarkSourcePath(root, currentPath, historicalPath) {
  const paths = [currentPath, historicalPath].filter((path) => path !== undefined);
  for (const path of paths) {
    const absolute = join(root, path);
    if (existsSync(absolute)) return absolute;
  }
  throw new Error(`benchmark source missing in ${root}: ${paths.join(" or ")}`);
}

// Select the path before importing: an import failure in a present module must
// remain a failure, never trigger a retry through historical code.
const importFrom = (root, path, historicalPath) =>
  import(pathToFileURL(benchmarkSourcePath(root, path, historicalPath)).href);

function countNodes(node) {
  let count = 1;
  for (const child of node.children) count += countNodes(child);
  return count;
}

function collect() {
  if (typeof globalThis.gc === "function") globalThis.gc();
}

/** Milliseconds per iteration of `body` after `warmup` untimed iterations. */
function measure(name, body, scale) {
  const [iterations, warmup] = CASE_ITERATIONS[name].map((count) =>
    Math.max(1, Math.round(count * scale)),
  );
  for (let i = 0; i < warmup; i++) body();
  collect();
  const samples = Array.from({ length: iterations });
  const started = performance.now();
  for (let i = 0; i < iterations; i++) {
    const before = performance.now();
    body();
    samples[i] = performance.now() - before;
  }
  const totalMs = performance.now() - started;
  const sorted = [...samples].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return {
    iterations,
    warmup,
    medianMs: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    meanMs: totalMs / iterations,
    minMs: sorted[0],
    maxMs: sorted.at(-1),
  };
}

async function microGroup(root, options) {
  const nf = await importFrom(
    root,
    "packages/nf-transform/src/index.ts",
    "packages/nf/src/index.ts",
  );
  const schema = await importFrom(
    root,
    "packages/nf-core/src/index.ts",
    "packages/nf-schema/src/index.ts",
  );
  const corpus = microCorpus();
  // Current heads require the module path and project paths to spell import targets; older
  // checkouts take no print options.
  const printOptions =
    nf.SINGLE_SOURCE_PRINT_SPECIFIERS === undefined
      ? undefined
      : { specifiers: nf.SINGLE_SOURCE_PRINT_SPECIFIERS };
  // Untimed preparation and checks: every stage's output feeds the next stage's input. Current heads
  // require a parse options object; older checkouts ignore it.
  const protos = corpus.map((file) => nf.parseModuleToProto(file.source, {}).proto);
  const roots = protos.map((proto) => nf.assignIdsSync(proto));
  let nodes = 0;
  let wireBytes = 0;
  for (const [index, rootNode] of roots.entries()) {
    schema.validateNode(rootNode);
    const wire = schema.encodeToString(rootNode);
    const decoded = schema.decode(wire);
    assert.equal(decoded.id, rootNode.id, `${corpus[index].path}: decode changed the root id`);
    assert.ok(
      schema.deepEqualNode(decoded, rootNode),
      `${corpus[index].path}: decode changed the tree`,
    );
    assert.equal(typeof nf.printModule(rootNode, printOptions), "string");
    nodes += countNodes(rootNode);
    wireBytes += Buffer.byteLength(wire);
  }
  const bodies = {
    normalize: () => {
      for (const file of corpus) nf.parseModuleToProto(file.source, {});
    },
    hash: () => {
      for (const proto of protos) nf.assignIdsSync(proto);
    },
    validateNode: () => {
      for (const rootNode of roots) schema.validateNode(rootNode);
    },
    codec: () => {
      for (const rootNode of roots) schema.decode(schema.encodeToString(rootNode));
    },
    print: () => {
      for (const rootNode of roots) nf.printModule(rootNode, printOptions);
    },
  };
  const cases = {};
  for (const name of MICRO_CASES) cases[name] = measure(name, bodies[name], options.scale);
  return {
    cases,
    reported: {
      files: corpus.length,
      nodes,
      wireBytes,
      corpusSha256: sha256(JSON.stringify(corpus)),
    },
  };
}

async function interpGroup(root, options) {
  const harnessModule = await importFrom(
    root,
    "packages/nf-interpreter/test/evaluator/relaxed-harness.ts",
    "packages/interp/test/relaxed-harness.ts",
  );
  const harnesses = {
    "interp-strict": await harnessModule.relaxedHarness(INTERP_WORKLOAD, {}, { relaxed: false }),
    "interp-relaxed": await harnessModule.relaxedHarness(
      `${INTERP_WORKLOAD}${INTERP_RELAXED_EXTENSION}`,
      {},
    ),
  };
  const relaxedOnly = { "interp-strict": false, "interp-relaxed": true };
  try {
    for (const [name, harness] of Object.entries(harnesses)) {
      assert.deepEqual(
        harness.invoke("run", INTERP_ARGUMENT),
        INTERP_EXPECTED,
        `${name}: workload result`,
      );
      if (relaxedOnly[name]) {
        assert.equal(
          harness.invoke("runNonNull", INTERP_ARGUMENT),
          INTERP_NON_NULL_EXPECTED,
          `${name}: non-null result`,
        );
      }
    }
    const cases = {};
    for (const name of INTERP_CASES) {
      const harness = harnesses[name];
      const nonNull = relaxedOnly[name];
      cases[name] = measure(
        name,
        () => {
          for (let i = 0; i < INTERP_INVOKES_PER_ITERATION; i++) {
            harness.invoke("run", INTERP_ARGUMENT);
            if (nonNull) harness.invoke("runNonNull", INTERP_ARGUMENT);
          }
        },
        options.scale,
      );
    }
    return {
      cases,
      reported: {
        workload: INTERP_WORKLOAD_NAME,
        workloadSha256: sha256(INTERP_WORKLOAD),
        relaxedExtensionSha256: sha256(INTERP_RELAXED_EXTENSION),
        argument: INTERP_ARGUMENT,
        invokesPerIteration: INTERP_INVOKES_PER_ITERATION,
      },
    };
  } finally {
    for (const harness of Object.values(harnesses)) harness.instance.dispose();
  }
}

export function parseBenchArgs(argv) {
  const options = { root: undefined, group: undefined, scale: 1 };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--root") options.root = resolve(value);
    else if (flag === "--group") options.group = value;
    else if (flag === "--scale") options.scale = Number(value);
    else throw new Error(`unknown argument ${flag}`);
    i++;
  }
  if (options.root === undefined) throw new Error("--root <checkout> is required");
  if (!["micro", "interp"].includes(options.group))
    throw new Error("--group must be micro or interp");
  if (!Number.isFinite(options.scale) || options.scale <= 0) throw new Error("--scale must be > 0");
  return options;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const options = parseBenchArgs(process.argv.slice(2));
  const result =
    options.group === "micro"
      ? await microGroup(options.root, options)
      : await interpGroup(options.root, options);
  process.stdout.write(
    `${JSON.stringify({
      schema: "karst.nf-perf-compare-cases.v1",
      group: options.group,
      root: options.root,
      node: process.version,
      exposedGc: typeof globalThis.gc === "function",
      ...result,
    })}\n`,
  );
}
