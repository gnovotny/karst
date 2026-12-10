// node-worker, the thin layer's builtin provider, against Node itself on
// the builtin behavior the fidelity audit found diverging silently. Each script under
// ../harness/node-conformance runs once under this Node and once in node-worker from the image;
// their results must agree.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { openHarness } from "../harness/src/harness.js";
import { headerTable } from "../src/headers.js";
import { dynamicImportOffsets } from "../src/lowering.js";

const DIR = fileURLToPath(new URL("../harness/runtime/node-conformance", import.meta.url));
const SHARED = "common.cjs";
/** The Node whose `lib/` browser-node runs; the oracle must be the same release. */
const PINNED_NODE = (
  JSON.parse(readFileSync(new URL("../node-pins.json", import.meta.url), "utf8")) as {
    nodeCore: { version: string };
  }
).nodeCore.version;

/**
 * Divergences no JavaScript layer can close, by script and case. `isPromise` has no
 * side-effect-free slot check: a non-proxy object whose prototype chain reaches
 * `Promise.prototype` passes it, and every promise operation then throws on it.
 */
const ACCEPTED: Record<string, readonly string[]> = { "types-url.cjs": ["isPromise fake"] };

/**
 * Cases where node-worker refuses with a code what Node does. A CommonJS source with an `import(`
 * that es-module-lexer rejects never runs (V8 would send its `import()` to the browser's loader),
 * so Node's `SyntaxError` is node-worker's coded refusal. The page keeps no times on a link, so
 * `lutimes` of one refuses ENOTSUP. File watching is not in the runtime: each watch member
 * refuses KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE. `child_process` runs only `spawn`: every other form, and `shell`, `timeout`,
 * `signal`, `detached` and a descriptor other than 0-2, refuse KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE. `util.parseArgs` is cut
 * from the build and refuses KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE. `node:crypto` keeps hashes, HMAC, randomness and secret
 * keys: its KDF, asymmetric key, signature, cipher, ECDH and X.509 members refuse KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE.
 * The browser evaluates no ES module synchronously: `require` of one refuses ERR_REQUIRE_ESM,
 * naming the file, where Node returns its namespace (or refuses ERR_REQUIRE_ASYNC_MODULE).
 */
const CODED: Record<string, Record<string, readonly [unknown, unknown]>> = {
  "crypto.cjs": {
    "KDF, asymmetric key, signature, cipher, ECDH and X.509 members": [
      { value: [...Array(11).fill("ok"), "ERR_OSSL_PEM_NO_START_LINE", "ok"] },
      { value: Array(13).fill("KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE") },
    ],
  },
  "child-process.cjs": {
    "exec, execFile, execSync, execFileSync, spawnSync and fork": [
      { value: Array(6).fill("started") },
      { value: Array(6).fill("KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE") },
    ],
    "shell, timeout, signal, detached, a descriptor other than 0-2 and a fourth stdio": [
      { value: Array(6).fill("started") },
      { value: Array(6).fill("KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE") },
    ],
  },
  "fs.cjs": {
    "lutimesSync on a link": [{ value: 2_000_000 }, { code: "ENOTSUP" }],
    "watch, watchFile, unwatchFile and promises.watch": [
      { value: ["started", "started", "started", "started"] },
      {
        value: [
          "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
          "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
          "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
          "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
        ],
      },
    ],
  },
  "process.cjs": {
    "util.parseArgs": [
      { value: ["values", "positionals"] },
      { code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" },
    ],
  },
  "modules.cjs": {
    "import in a source that does not parse": [
      { code: "SyntaxError" },
      { code: "ERR_BROWSER_NODE_CJS_REWRITE" },
    ],
  },
  "module-detection.cjs": {
    "require a detected ES module": [
      { value: ["undefined"] },
      { value: ["ERR_REQUIRE_ESM", true] },
    ],
    "require an .mjs": [{ value: ["mjs"] }, { value: ["ERR_REQUIRE_ESM", true] }],
    "require an ES module with top-level await": [
      { value: ["ERR_REQUIRE_ASYNC_MODULE", true] },
      { value: ["ERR_REQUIRE_ESM", true] },
    ],
  },
};

/** Loads every node builtin; node-worker may refuse one it does not implement, coded (patch 0016). */
const UNSUPPORTED_LOADS = "builtins-load.cjs";

/** HTTP/1 over loopback, which node-worker refuses to parse: coded, on the request and the server. */
const HTTP_REFUSAL = "http-refusal.cjs";

interface Run {
  readonly exitCode: number | string;
  readonly stdout: string;
  readonly stderr: string;
}

function result(stdout: string): Record<string, unknown> | undefined {
  const line = stdout.split("\n").find((text) => text.startsWith("RESULT "));
  return line === undefined
    ? undefined
    : (JSON.parse(line.slice("RESULT ".length)) as Record<string, unknown>);
}

/** node-worker's `process.umask()` is 0o022, so Node runs under the same mask. */
function underNode(script: string): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(
      "sh",
      ["-c", `umask 022 && exec "${process.execPath}" "${join(DIR, script)}"`],
      { cwd: DIR },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
    child.on("error", (error) => resolve({ exitCode: `spawn ${error.message}`, stdout, stderr }));
    child.on("close", (code, signal) =>
      resolve({ exitCode: code ?? `signal ${signal}`, stdout, stderr }),
    );
  });
}

/**
 * The oracle runs, one script at a time as each script is timing-sensitive, while the browser
 * side boots and runs: both are mostly timers and child processes.
 */
async function underNodeAll(scripts: readonly string[]): Promise<ReadonlyMap<string, Run>> {
  const runs = new Map<string, Run>();
  for (const script of scripts) runs.set(script, await underNode(script));
  return runs;
}

describe("browser-node builtin conformance", () => {
  it("matches Node on the audited builtin behavior", async () => {
    expect(process.version, "the oracle Node must be the pinned lib's release (.nvmrc)").toBe(
      PINNED_NODE,
    );
    const files = readdirSync(DIR).filter((file) => file.endsWith(".cjs"));
    const sources = Object.fromEntries(
      files.map((file) => [file, readFileSync(join(DIR, file), "utf8")]),
    );
    const scripts = files.filter((file) => file !== SHARED);
    const oracle = underNodeAll(scripts);
    let version = "";
    const harness = await openHarness({
      image: true,
      originMode: "separate",
      embedding: false,
      expected: (origins) => headerTable(origins, {}, "separate"),
      webRoots: [fileURLToPath(new URL("../harness/runtime", import.meta.url))],
      karstbox: () => ({ imageVersion: version }),
    });
    version = harness.boot!.version;
    try {
      await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
      const actual = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.runScripts(${JSON.stringify({
          imageVersion: version,
          scripts: sources,
          names: scripts,
        })}))`,
      )) as Record<string, Run>;
      const oracleRuns = await oracle;
      for (const script of scripts) {
        const expected = oracleRuns.get(script)!;
        const got = actual[script]!;
        const cases = result(expected.stdout);
        if (cases === undefined) {
          // Process-level behavior: exit code, output, and whether anything reached stderr.
          expect({
            script,
            exitCode: got.exitCode,
            stdout: got.stdout,
            stderr: got.stderr.length > 0,
          }).toEqual({
            script,
            exitCode: expected.exitCode,
            stdout: expected.stdout,
            stderr: expected.stderr.length > 0,
          });
          continue;
        }
        const observed = result(got.stdout);
        expect(
          observed,
          `${script}: no RESULT line; exit ${got.exitCode}; ${got.stderr}`,
        ).toBeDefined();
        if (script === "worker-threads.cjs") {
          // Output a thread was not asked to keep goes to the parent's stdout/stderr, as in Node.
          for (const run of [expected, got]) {
            expect(run.stdout).toContain("thread-printed 199 ");
            expect(run.stderr).toContain("thread-stderr");
          }
          // Final-message snapshots are taken in `exit`, with no post-exit delivery grace.
          const finalCases = [
            "thread final messages precede exit after close",
            "thread final messages precede process.exit",
          ];
          const complete = {
            value: { messages: Array.from({ length: 64 }, (_, index) => index), exit: 0 },
          };
          for (const name of finalCases)
            expect(cases[name], `Node oracle: ${name}`).toEqual(complete);
        }
        if (script === UNSUPPORTED_LOADS) {
          // Node loads every builtin; node-worker loads it or refuses one it lacks, coded. Never
          // the package of the same name that the script plants in node_modules. `require`
          // refuses with ERR_BROWSER_NODE_UNSUPPORTED_BUILTIN; an ES import reaches the image's
          // shim, whose loader refuses with KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE `module-unavailable`.
          for (const [name, value] of Object.entries(cases)) {
            expect({ script, name, value }).toEqual({ script, name, value: { value: "builtin" } });
            const refusal = name.includes("import ")
              ? { code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" }
              : { code: "ERR_BROWSER_NODE_UNSUPPORTED_BUILTIN" };
            expect([{ value: "builtin" }, refusal], `${script} :: ${name}`).toContainEqual(
              observed![name],
            );
          }
          expect(observed!["require inspector"], `${script} :: require inspector`).toEqual({
            code: "ERR_BROWSER_NODE_UNSUPPORTED_BUILTIN",
          });
          for (const name of ["import inspector", "import node:sqlite", "static import inspector"])
            expect(observed![name], `${script} :: ${name}`).toEqual({
              code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
            });
          continue;
        }
        if (script === HTTP_REFUSAL) {
          // Only parsing differs: the server binds, accepts and closes as Node's does.
          const parsed = ["client request", "server request"];
          expect(
            Object.fromEntries(parsed.map((name) => [name, cases[name]])),
            "Node oracle",
          ).toEqual({ "client request": { value: 200 }, "server request": { value: "request" } });
          expect(Object.fromEntries(parsed.map((name) => [name, observed![name]]))).toEqual({
            "client request": { code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" },
            "server request": { value: "clientError KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" },
          });
          for (const [name, value] of Object.entries(cases)) {
            if (!parsed.includes(name))
              expect({ script, name, value: observed![name] }).toEqual({ script, name, value });
          }
          continue;
        }
        for (const [name, value] of Object.entries(cases)) {
          if (ACCEPTED[script]?.includes(name)) {
            expect(observed![name], `${script} :: ${name} no longer diverges`).not.toEqual(value);
            continue;
          }
          const coded = CODED[script]?.[name];
          if (coded !== undefined) {
            expect({ script, name, node: value, browserNode: observed![name] }).toEqual({
              script,
              name,
              node: coded[0],
              browserNode: coded[1],
            });
            continue;
          }
          expect.soft({ script, name, value: observed![name] }).toEqual({ script, name, value });
        }
      }
      // Patch 0010, with no Node counterpart: terminating a Worker ends its threads and theirs,
      // and a Worker that fails before it can answer rejects instead of hanging.
      const ownership = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.threadOwnership(${JSON.stringify(
          { imageVersion: version },
        )}))`,
      )) as {
        started: boolean;
        exit: string;
        beating: boolean;
        stopped: string[];
        later: string[];
        failed: string;
        lateMount: string;
      };
      // The page's own `terminate()` carries no exit code, so the run rejects with its plain error.
      expect(ownership).toMatchObject({
        started: true,
        exit: "failed: Worker terminated",
        beating: true,
        later: ownership.stopped,
        failed: "exit 1",
        lateMount: "ERR_BROWSER_NODE_LATE_MOUNT",
      });
      // A throw while node.js evaluates, before the wire is attached, rejects the launch with
      // its message instead of leaving it pending.
      const thrown = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.evaluationThrow(${JSON.stringify(
          { imageVersion: version },
        )}))`,
      )) as { settled: string };
      expect(thrown.settled).toBe(
        "WorkerExitError: worker exited with code 1: Uncaught Error: injected load failure",
      );
      // Patch 0014: a flush at exit that never lands ends the run within its deadline, coded.
      const stuck = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.stuckFlush(${JSON.stringify({
          imageVersion: version,
        })}))`,
      )) as { settled: string; elapsedMs: number; stderr: string };
      expect(stuck.settled).toMatch(
        /^ERR_BROWSER_NODE_FD_FLUSH: buffered writes to open files were not saved: \/conformance\/out \(fd \d+\): timed out$/,
      );
      expect(stuck.elapsedMs).toBeLessThan(15_000);
      expect(stuck.stderr).toMatch(/\/conformance\/out \(fd \d+\): timed out/);
      // Patch 0017: the host's ES-module redirect imports a file's browser copy natively.
      const redirect = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.esmRedirect(${JSON.stringify({
          imageVersion: version,
        })}))`,
      )) as { exitCode: unknown; result: Record<string, unknown>; stderr: string };
      expect({ exitCode: redirect.exitCode, stderr: redirect.stderr }).toEqual({
        exitCode: 0,
        stderr: "",
      });
      const { redirectCalls, ...redirected } = redirect.result;
      expect(redirected).toEqual({
        // Set once; a second call, or a non-function, is refused.
        secondSet: "ERR_BROWSER_NODE_LOADER_REDIRECT_SET",
        notAFunction: "ERR_INVALID_ARG_TYPE",
        // The namespace keeps the module's shape: `default` only where it has one.
        counterKeys: ["inc", "n", "read"],
        defaultKeys: ["default", "named", "readCounter"],
        defaultValues: ["default-value", "named-value"],
        // One instance per URL: a redirected path, a URL imported directly and a native import
        // inside another browser module share the module and its state.
        sameInstance: true,
        sharedState: [1, 1, 1],
        // Exports are live bindings, as in Node: the native loader imports the redirected copy itself.
        snapshot: [1, 1],
        // A CommonJS file is never redirected: import() and require share one record.
        cjsOneInstance: true,
        // A filesystem ES module's static imports of a redirected path and of a URL.
        importer: {
          n: 2,
          read: 2,
          readCounter: 2,
          value: "default-value",
          named: "named-value",
          direct: "default-value",
        },
      });
      // Only files that are ES modules by their metadata reach the redirect; not the .cjs.
      expect([...new Set(redirectCalls as string[])].sort()).toEqual([
        "importer.mjs",
        "lowered/counter.mjs",
        "lowered/with-default.mjs",
      ]);
      // Patch 0018: a package linked from a read-only tree, as the server module executor links the
      // image's packages, is offered to the redirect at its real path, and importers through two
      // links share the one browser instance.
      const linked = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.linkedRedirect(${JSON.stringify(
          { imageVersion: version },
        )}))`,
      )) as { exitCode: unknown; result: unknown; stderr: string };
      expect(linked).toEqual({
        exitCode: 0,
        stderr: "",
        result: {
          realpath: "/image/node_modules/solid",
          oneInstance: true,
          state: [1, 1, 1],
          redirectCalls: [
            "/image/node_modules/solid/index.js",
            "/work/a/bundle.mjs",
            "/work/b/bundle.mjs",
          ],
        },
      });
      // Karst patch: the resolver's load set, written at exit. A second process
      // with the same install record reaches no package file; one after an install loads the new
      // files. A held package is read from the filesystem every time.
      const loadSet = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.loadSet(${JSON.stringify({
          imageVersion: version,
        })}))`,
      )) as Record<string, { packageCalls: number; heldCalls: number }>;
      expect(loadSet).toMatchObject({
        recorded: { exitCode: 0, result: "a:b1:h" },
        replayed: { exitCode: 0, result: "a:b1:h", packageCalls: 0 },
        installed: { exitCode: 0, result: "installed" },
        afterInstall: { exitCode: 0, result: "a:b2:h" },
        replayedAfterInstall: { exitCode: 0, result: "a:b2:h", packageCalls: 0 },
      });
      expect(loadSet.recorded!.packageCalls).toBeGreaterThan(0);
      expect(loadSet.afterInstall!.packageCalls).toBeGreaterThan(0);
      expect(loadSet.replayed!.heldCalls).toBeGreaterThan(0);
      // Patch 0019: the loader redirect applies only while no module hook is registered. With hooks,
      // a new load goes through node-worker so the hooks see its own imports (`./counter.mjs`), as
      // in node; a module the redirect loaded before registration is reused (`resolve` runs, `load`
      // does not); after the last `deregister()` new loads are redirected again. Patch 0020: a file URL
      // with a query is a module of its own and is never redirected.
      const hooked = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.hooksRedirect(${JSON.stringify(
          { imageVersion: version },
        )}))`,
      )) as { exitCode: unknown; result: unknown; stderr: string };
      expect(hooked).toEqual({
        exitCode: 0,
        stderr: "",
        result: {
          beforeHooks: "browser",
          queried: "filesystem",
          reused: ["browser", true],
          withHooks: ["filesystem default", "filesystem counter"],
          replaced: "from the hook",
          seen: [
            "resolve ./lowered/origin.mjs from main.cjs -> lowered/origin.mjs",
            "resolve ./lowered/with-default.mjs from main.cjs -> lowered/with-default.mjs",
            "load lowered/with-default.mjs",
            "resolve ./counter.mjs from lowered/with-default.mjs -> lowered/counter.mjs",
            "load lowered/counter.mjs",
            "resolve ./lowered/replaced.mjs from main.cjs -> lowered/replaced.mjs",
            "load lowered/replaced.mjs",
          ],
          afterDeregister: "browser",
          seenAfter: [],
        },
      });
      // The host's dynamic-import offsets, computed by
      // the image build's own function: the loader renames at them without lexing, and refuses, coded,
      // offsets that do not start an `import` keyword in the source; any other file is lexed.
      const real = 'module.exports = () => import("node:path");\n';
      const two = 'module.exports = [() => import("node:path"), () => import("node:path")];\n';
      const image = {
        "two.cjs": two,
        "bom.cjs": `﻿${real}`,
        "bin.cjs": `#!/usr/bin/env node\n${real}`,
        "none.cjs": real,
        "shifted.cjs": real,
        "invalid.cjs": real,
        "hooked.cjs": real,
      };
      const built = (name: keyof typeof image) => dynamicImportOffsets(image[name], name)!;
      expect(built("two.cjs")).toHaveLength(2);
      const offsets = {
        // Only the first import named: it alone loads through node-worker, so the source was not lexed.
        "two.cjs": built("two.cjs").slice(0, 1),
        // The build counts a BOM and drops a `#!` line as browser-node's source does.
        "bom.cjs": built("bom.cjs"),
        "bin.cjs": built("bin.cjs"),
        "none.cjs": [],
        "shifted.cjs": built("shifted.cjs").map((offset) => offset + 1),
        "invalid.cjs": true,
        "hooked.cjs": [],
      };
      const vouched = (await harness.page.evaluate(
        `import('/host/node-conformance-page.js').then((page) => page.dynamicImportOffsets(${JSON.stringify(
          { imageVersion: version, image, offsets },
        )}))`,
      )) as { exitCode: unknown; result: unknown; stderr: string };
      expect(vouched).toEqual({
        exitCode: 0,
        stderr: "",
        result: {
          secondSet: "ERR_BROWSER_NODE_LOADER_DYNAMIC_IMPORT_OFFSETS_SET",
          notAFunction: "ERR_INVALID_ARG_TYPE",
          image: {
            "two.cjs": ["node-worker", "browser TypeError"],
            "bom.cjs": ["node-worker"],
            "bin.cjs": ["node-worker"],
            "none.cjs": ["browser TypeError"],
            "shifted.cjs": "ERR_BROWSER_NODE_CJS_IMPORT_OFFSETS",
            "invalid.cjs": "ERR_BROWSER_NODE_CJS_IMPORT_OFFSETS",
          },
          // Not named by the host: lexed.
          replaced: "node-worker",
          // Lexed while a hook is registered: the host is not asked.
          hooked: ["node-worker"],
          // Only sources the pre-filter matches, outside hooks.
          asked: [
            "image/two.cjs",
            "image/bom.cjs",
            "image/bin.cjs",
            "image/none.cjs",
            "image/shifted.cjs",
            "image/invalid.cjs",
            "workspace/replaced.cjs",
          ],
        },
      });
    } finally {
      await harness.close();
    }
  }, 600_000);
});
