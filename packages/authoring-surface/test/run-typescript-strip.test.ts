// just-bash's `run` strips types in `transformSource` (run/dist/utils/source-cache.js). Without
// `module.stripTypeScriptTypes` it calls `ts.transpileModule` on the TypeScript its optional peer
// resolves: the workspace's one TypeScript, patched for the JSDoc scan hang
// (`patches/typescript@6.0.3.patch`). Each call runs in a Worker that hides
// `stripTypeScriptTypes`, under a deadline, so a hang fails the test instead of the runner.
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";

const requireFrom = (from: string, specifier: string) => createRequire(from).resolve(specifier);
const RUN_PACKAGE = requireFrom(requireFrom(import.meta.filename, "just-bash"), "run/package.json");
/** run's own module: its package exports only `.`, which does not export `transformSource`. */
const SOURCE_CACHE = pathToFileURL(join(dirname(RUN_PACKAGE), "dist/utils/source-cache.js")).href;
/** The `typescript` that source-cache.js requires. */
const RUN_TYPESCRIPT = requireFrom(RUN_PACKAGE, "typescript");
/** The `typescript` behind `@typescript/typescript6`, whose lib/typescript.js re-exports it. */
const KARST_TYPESCRIPT = requireFrom(
  requireFrom(import.meta.filename, "@typescript/typescript6"),
  "typescript",
);
const TRANSFORM_DEADLINE_MS = 3_000;
const LOAD_DEADLINE_MS = 60_000;

const WORKER = `
const nodeModule = require("node:module");
const { parentPort, workerData } = require("node:worker_threads");
nodeModule.stripTypeScriptTypes = undefined;
nodeModule.syncBuiltinESMExports();
require(workerData.typescript);
import(workerData.sourceCache).then(({ transformSource }) => {
  parentPort.postMessage({ ready: true });
  parentPort.once("message", ({ source, moduleMode }) => {
    parentPort.postMessage({ output: transformSource(source, moduleMode) });
  });
});
`;

function transformInWorker(source: string, moduleMode: boolean): Promise<string> {
  const worker = new Worker(WORKER, {
    eval: true,
    workerData: { typescript: RUN_TYPESCRIPT, sourceCache: SOURCE_CACHE },
  });
  return new Promise<string>((resolve, reject) => {
    let timer = setTimeout(() => reject(new Error("run did not load")), LOAD_DEADLINE_MS);
    worker.on("error", reject);
    worker.on("message", (message: { readonly ready?: true; readonly output?: string }) => {
      clearTimeout(timer);
      if (message.ready) {
        timer = setTimeout(
          () =>
            reject(new Error(`transformSource did not return within ${TRANSFORM_DEADLINE_MS} ms`)),
          TRANSFORM_DEADLINE_MS,
        );
        worker.postMessage({ source, moduleMode });
      } else resolve(message.output!);
    });
  }).finally(() => void worker.terminate());
}

const packageDirectory = (entry: string) => realpathSync(dirname(dirname(entry)));

describe("run's TypeScript type stripping", () => {
  it("resolves the workspace's one TypeScript", () => {
    expect(packageDirectory(RUN_TYPESCRIPT)).toBe(packageDirectory(KARST_TYPESCRIPT));
  });

  it("returns on a JSDoc word ending in `-` right before the comment closes", async () => {
    const source = "/** a-*/ const x = 1;";
    await expect(transformInWorker(source, true)).resolves.toBe(`"use strict";\n${source}\n`);
    await expect(transformInWorker(source, false)).resolves.toBe(source);
  });

  it("strips type annotations from a module", async () => {
    await expect(
      transformInWorker("interface P { x: number }\nexport const p: P = { x: 1 };\n", true),
    ).resolves.toBe("export const p = { x: 1 };\n");
  });

  // TypeScript 6 turns `strict` on by default, so transpileModule prefixes the wrapped snippet with
  // `"use strict";`. run's extractTransformedFunctionBody then finds text before its wrapper and
  // returns the snippet unstripped. TypeScript 5.9.3 gave `    const n = 1;\n    return n;`.
  // Unreachable in Karst: the agent's bash registers neither `js-exec` nor `node`, and every
  // supported Node has `module.stripTypeScriptTypes`, which run prefers; accepted [HUMAN] 2026-12-08.
  it.fails("strips type annotations from a function-body snippet", async () => {
    await expect(
      transformInWorker("const n: number = 1;\nreturn n as number;", false),
    ).resolves.toBe("    const n = 1;\n    return n;");
  });
});
