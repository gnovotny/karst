// Opt-in cost of reference reach (KARST_MEASURE_REFERENCE_REACH=1), never in routine lanes.
//
// Rebuilds the shapes of the throwaway probe in the design's "Reference reach" section
// (`c0ba4b38d`). Per shape and run: "mentions" derives every module's mentions without the cache;
// "reach" builds the graph and walks every root; "one root" builds the graph and walks one, which
// is about the cost of the graph alone. Normalization is excluded, as in the probe.
// After one unrecorded pass over every shape, lowest of 5 runs. Run with `--silent=false` to see the
// table.
import { cpus, hostname, loadavg } from "node:os";
import { performance } from "node:perf_hooks";

import { normalizeProjectModules } from "@karst/nf-transform";
import { describe, expect, it } from "vitest";

import {
  analyzeReferenceReach,
  deriveModuleReferenceMentions,
  type ReferenceReachFile,
} from "../src/index";
import type { ProjectCallableRoot } from "../src/index";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

interface Shape {
  readonly name: string;
  readonly sources: Readonly<Record<string, string>>;
  readonly roots: readonly ProjectCallableRoot[];
  /** The probe's times, ms: mentions, reach. */
  readonly probe: readonly [number, number];
}

const MAIN = "app/main.ts";

/** One module: `roots` server exports, each calling its own chain of `depth` arrows. */
function chains(roots: number, depth: number, probe: readonly [number, number]): Shape {
  const lines: string[] = [];
  for (let root = 0; root < roots; root += 1) {
    for (let step = 0; step < depth; step += 1) {
      const next = step + 1 < depth ? `a${root}_${step + 1}()` : "0";
      lines.push(`const a${root}_${step} = () => ${next};`);
    }
    lines.push(`export async function r${root}() { "use server"; return a${root}_0(); }`);
  }
  return {
    name: `${roots} arrows, depth ${depth}`,
    sources: { [MAIN]: `${lines.join("\n")}\n` },
    roots: Array.from({ length: roots }, (_, root) => ({
      modulePath: MAIN,
      localName: `r${root}`,
    })),
    probe,
  };
}

/** One module: `roots` server exports sharing one chain of `length` arrows. */
function sharedChain(roots: number, length: number, probe: readonly [number, number]): Shape {
  const lines: string[] = [];
  for (let step = 0; step < length; step += 1) {
    lines.push(`const c${step} = () => ${step + 1 < length ? `c${step + 1}()` : "0"};`);
  }
  for (let root = 0; root < roots; root += 1) {
    lines.push(`export async function r${root}() { "use server"; return c0(); }`);
  }
  return {
    name: `${roots} roots sharing one chain of ${length}`,
    sources: { [MAIN]: `${lines.join("\n")}\n` },
    roots: Array.from({ length: roots }, (_, root) => ({
      modulePath: MAIN,
      localName: `r${root}`,
    })),
    probe,
  };
}

/** {@link chains} whose last arrows all read and write one module `Map`. */
function sharedHolder(roots: number, depth: number, probe: readonly [number, number]): Shape {
  const lines = ["const holder = new Map<string, number>();"];
  for (let root = 0; root < roots; root += 1) {
    for (let step = 0; step < depth; step += 1) {
      const next =
        step + 1 < depth
          ? `a${root}_${step + 1}()`
          : `holder.set("k${root}", ${root}).get("k0") ?? 0`;
      lines.push(`const a${root}_${step} = () => ${next};`);
    }
    lines.push(`export async function r${root}() { "use server"; return a${root}_0(); }`);
  }
  return {
    name: `${roots} arrows, depth ${depth}, sharing one holder`,
    sources: { [MAIN]: `${lines.join("\n")}\n` },
    roots: Array.from({ length: roots }, (_, root) => ({
      modulePath: MAIN,
      localName: `r${root}`,
    })),
    probe,
  };
}

/** `modules` modules of `functions` server exports; each calls its namesake in the next module. */
function importChain(modules: number, functions: number, probe: readonly [number, number]): Shape {
  const sources: Record<string, string> = {};
  const roots: ProjectCallableRoot[] = [];
  for (let module = 0; module < modules; module += 1) {
    const path = `app/m${module}.ts`;
    const last = module + 1 === modules;
    const lines: string[] = [];
    if (!last) {
      const names = Array.from({ length: functions }, (_, fn) => `m${module + 1}f${fn}`);
      lines.push(`import { ${names.join(", ")} } from "./m${module + 1}";`);
    }
    for (let fn = 0; fn < functions; fn += 1) {
      const body = last ? "return 0;" : `return m${module + 1}f${fn}();`;
      lines.push(`export async function m${module}f${fn}() { "use server"; ${body} }`);
      roots.push({ modulePath: path, localName: `m${module}f${fn}` });
    }
    sources[path] = `${lines.join("\n")}\n`;
  }
  return {
    name: `${modules} modules of ${functions} functions, import depth ${modules}`,
    sources,
    roots,
    probe,
  };
}

const SHAPES: readonly (() => Shape)[] = [
  () => chains(40, 2, [0.3, 0.0]),
  () => chains(40, 3, [0.3, 0.0]),
  () => chains(40, 50, [1.8, 0.1]),
  () => chains(100, 100, [12.7, 0.7]),
  () => chains(1000, 2, [3.2, 0.2]),
  () => sharedChain(1000, 1000, [2.0, 46.7]),
  () => sharedHolder(500, 3, [2.6, 18.5]),
  () => importChain(300, 20, [14.9, 52.5]),
];

const RUNS = 5;

interface Measured {
  readonly mentionsMs: number;
  readonly reachMs: number;
  readonly oneRootMs: number;
  readonly reached: number;
}

function measure(shape: Shape, files: readonly ReferenceReachFile[]): Measured {
  let mentionsMs = Infinity;
  let reachMs = Infinity;
  let oneRootMs = Infinity;
  let reached = 0;
  for (let run = 0; run < RUNS; run += 1) {
    const mentionsStart = performance.now();
    const withMentions = files.map((file) => ({
      ...file,
      mentions: deriveModuleReferenceMentions(file.path, file.module),
    }));
    mentionsMs = Math.min(mentionsMs, performance.now() - mentionsStart);
    const reachStart = performance.now();
    const closures = analyzeReferenceReach({ files: withMentions, roots: shape.roots });
    reachMs = Math.min(reachMs, performance.now() - reachStart);
    const oneRootStart = performance.now();
    analyzeReferenceReach({ files: withMentions, roots: shape.roots.slice(0, 1) });
    oneRootMs = Math.min(oneRootMs, performance.now() - oneRootStart);
    reached = closures.reduce((sum, closure) => sum + closure.reachedDeclarations.length, 0);
    expect(closures).toHaveLength(shape.roots.length);
  }
  return { mentionsMs, reachMs, oneRootMs, reached };
}

describe.skipIf(process.env.KARST_MEASURE_REFERENCE_REACH !== "1")("reference reach cost", () => {
  it("measures every probe shape", { timeout: 3_600_000 }, async () => {
    const inputs: (readonly [Shape, readonly ReferenceReachFile[]])[] = [];
    for (const make of SHAPES) {
      const shape = make();
      const project = await normalizeProjectModules(
        Object.entries(shape.sources).map(([path, source]) => ({ path, source })),
        { catalogRecords: NO_CATALOG_RECORDS_V1, admitsServerTierSpecifier: () => true },
      );
      inputs.push([
        shape,
        project.files.map((file) => ({ path: file.path, module: file.nf, imports: file.imports })),
      ]);
    }
    const loadBefore = loadavg();
    // One unrecorded pass over every shape, so no shape pays for compiling the code.
    for (const [shape, files] of inputs) measure(shape, files);
    const rows = inputs.map(([shape, files]) => {
      const { mentionsMs, reachMs, oneRootMs, reached } = measure(shape, files);
      const [probeMentions, probeReach] = shape.probe;
      return (
        `| ${shape.name} | ${shape.roots.length} | ${reached} | ${mentionsMs.toFixed(1)} ms ` +
        `(probe ${probeMentions}) | ${reachMs.toFixed(1)} ms (probe ${probeReach}) | ` +
        `${oneRootMs.toFixed(1)} ms |`
      );
    });
    const loadAfter = loadavg();
    console.log(
      [
        `host ${hostname()}, ${cpus()[0]?.model ?? "unknown CPU"}, ${cpus().length} logical CPUs`,
        `load before ${loadBefore.map((value) => value.toFixed(2)).join(" ")}, ` +
          `after ${loadAfter.map((value) => value.toFixed(2)).join(" ")}`,
        "| Shape | Roots | Reached rows, all roots | Mentions | Reach, all roots | Reach, one root |",
        "|---|---:|---:|---:|---:|---:|",
        ...rows,
      ].join("\n"),
    );
  });
});
