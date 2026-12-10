/**
 * Served CSP is `script-src 'self'`. A bundle that references `WebAssembly` at
 * evaluation is refused. Asserted here against the built artifact — no browser,
 * no `PLAYWRIGHT=1` gate.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "esbuild";

import {
  assertSolidOnlyCensus,
  browserShellBuildOptions,
  FORBIDDEN_EMITTED_IDENTIFIERS,
  FORBIDDEN_EMITTED_TEXT,
  FORBIDDEN_RUNTIME_INPUTS,
} from "../build.mjs";

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = join(PACKAGE_DIR, "src", "entry.ts");

mkdirSync(join(PACKAGE_DIR, "dist"), { recursive: true });

/**
 * The exact header `packages/app-host/src/host.ts` serves. Duplicated as a
 * literal on purpose: this test's subject is what the browser will be told, and
 * importing the constant would make the test pass automatically if the host ever
 * widened its own policy.
 */
const SERVED_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src * data: blob:; frame-ancestors 'none'; base-uri 'none'";

async function buildShell(): Promise<string> {
  const result = await build({
    ...browserShellBuildOptions,
    entryPoints: [ENTRY],
    write: false,
    outfile: join(PACKAGE_DIR, "dist", "assets", "shell.js"),
  });
  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error("esbuild produced no output file");
  return output.text;
}

describe("the served shell bundle can run under the policy it is served with", () => {
  it("references WebAssembly nowhere", async () => {
    const bundle = await buildShell();
    // `WebAssembly.compile`/`.instantiate` need `wasm-unsafe-eval`, which the
    // served policy does not grant. One occurrence is one dead boot.
    const occurrences = bundle.match(/WebAssembly/g) ?? [];
    expect(occurrences).toEqual([]);
  });

  it("never reaches the wasm hashing binding", async () => {
    const bundle = await buildShell();
    // `@karst/crypto`'s `browser` export condition is invisible at every call
    // site, so assert the branch that actually shipped rather than trusting the
    // resolver.
    expect(bundle).not.toMatch(/hash-wasm/);
    expect(bundle).not.toMatch(/base64.*wasm|wasm.*base64/i);
  });

  it("evaluates with no top-level await, in the whole browser graph", async () => {
    // Not a style rule: a module that awaits at EVALUATION time takes its whole
    // module graph down with it and cannot be caught by anything downstream —
    // which is exactly why #433 surfaced as a frozen placeholder rather than as
    // a coded diagnostic. `project-declarations.ts`'s top-level
    // `await createBLAKE3(256)` was the instance.
    //
    // A review panel showed the first version of this check — a regex
    // `/^const \w+ = await /m` against that ONE file — was a toy: it missed
    // `let x = await`, `export const x = await`, `const x=await`, any indented
    // form, a bare top-level `await`, and a `$` in the name. So ask esbuild
    // instead. `iife` cannot express top-level await, so a build that succeeds
    // in that format is a graph that has none, anywhere, in any spelling.
    const built = await build({
      ...browserShellBuildOptions,
      format: "iife",
      entryPoints: [ENTRY],
      write: false,
      outfile: join(PACKAGE_DIR, "dist", "assets", "shell.iife.js"),
    });
    expect(built.outputFiles?.[0]?.text.length ?? 0).toBeGreaterThan(0);
  });

  it("REGRESSION CONTROL: the iife check fails on a reintroduced top-level await", async () => {
    // Without this the check above passes just as happily against an entry that
    // imports nothing.
    const probe = join(PACKAGE_DIR, "dist", "tla-probe.ts");
    writeFileSync(probe, `await Promise.resolve();\nexport {};\n`);
    try {
      await expect(
        build({
          ...browserShellBuildOptions,
          format: "iife",
          entryPoints: [probe],
          write: false,
          outfile: join(PACKAGE_DIR, "dist", "assets", "tla-probe.js"),
          logLevel: "silent",
        }),
      ).rejects.toThrow(/Top-level await is currently not supported/);
    } finally {
      rmSync(probe, { force: true });
    }
  });

  it("pins the policy this test is written against", () => {
    // If the host's policy changes, this test's premise changes with it and the
    // change should be deliberate.
    const host = readFileSync(join(PACKAGE_DIR, "..", "app-host", "src", "host.ts"), "utf8");
    expect(host).toContain(SERVED_CSP);
  });
});

function syntheticCensusResult(
  graphInputs: readonly string[],
  outputInputs: Record<string, { bytesInOutput: number }>,
): Parameters<typeof assertSolidOnlyCensus>[0] {
  return {
    errors: [],
    warnings: [],
    metafile: {
      inputs: Object.fromEntries(graphInputs.map((file) => [file, {}])),
      outputs: {
        "out.js": { inputs: outputInputs },
      },
    },
  } as unknown as Parameters<typeof assertSolidOnlyCensus>[0];
}

const CLEAN_EMITTED = "const x=1;";

describe("product and author bundles contain no old executor", () => {
  it("pins the census subjects the task named", () => {
    expect(FORBIDDEN_RUNTIME_INPUTS).toEqual(
      expect.arrayContaining([
        "/component-instances.ts",
        "/packages/client-runtime/src/index.ts",
        "/packages/nf-transform/",
        "/packages/authoring/",
      ]),
    );
    expect(FORBIDDEN_RUNTIME_INPUTS).not.toContain("/legacy.ts");
    expect(FORBIDDEN_RUNTIME_INPUTS).not.toContain("/packages/nf-transform/src/");
    expect(FORBIDDEN_EMITTED_IDENTIFIERS).toEqual(
      expect.arrayContaining(["ProjectRuntime", "SignalStore", "renderApp"]),
    );
    expect(FORBIDDEN_EMITTED_TEXT).toEqual(
      expect.arrayContaining([
        "accepted-component-runtime",
        "accepted-forest-runtime",
        "bootBrowserShell",
        "/assets/nf.json",
      ]),
    );
  });

  it("product shell compile graph and emitted JS refuse the old runtime", async () => {
    const result = await build({
      ...browserShellBuildOptions,
      entryPoints: [ENTRY],
      write: false,
      outfile: join(PACKAGE_DIR, "dist", "assets", "shell.js"),
    });
    const text = result.outputFiles?.[0]?.text;
    if (typeof text !== "string" || text.length === 0) {
      throw new Error("product shell build emitted no JavaScript");
    }
    expect(Object.keys(result.metafile?.inputs ?? {}).length).toBe(3);
    assertSolidOnlyCensus(result, text, "product shell");
  });

  it("REGRESSION CONTROL: reachable forbidden input fails the census", async () => {
    const probe = join(PACKAGE_DIR, "dist", "census-probe.ts");
    writeFileSync(probe, `export { InvocationRuntime } from "@karst/client-runtime";\n`);
    try {
      const result = await build({
        ...browserShellBuildOptions,
        entryPoints: [probe],
        write: false,
        outfile: join(PACKAGE_DIR, "dist", "assets", "census-probe.js"),
        logLevel: "silent",
      });
      const text = result.outputFiles?.[0]?.text ?? "";
      expect(() => assertSolidOnlyCensus(result, text, "probe")).toThrow(/census admitted/);
    } finally {
      rmSync(probe, { force: true });
    }
  });

  it("a client-runtime leaf subpath compiles without the barrel", async () => {
    const probe = join(PACKAGE_DIR, "dist", "census-leaf-probe.ts");
    writeFileSync(
      probe,
      `export { asStyleRevisionId } from "@karst/client-runtime/style-revision";\n`,
    );
    try {
      const result = await build({
        ...browserShellBuildOptions,
        entryPoints: [probe],
        write: false,
        outfile: join(PACKAGE_DIR, "dist", "assets", "census-leaf-probe.js"),
        logLevel: "silent",
      });
      const text = result.outputFiles?.[0]?.text;
      if (typeof text !== "string" || text.length === 0) {
        throw new Error("leaf probe emitted no JavaScript");
      }
      assertSolidOnlyCensus(result, text, "leaf-probe");
    } finally {
      rmSync(probe, { force: true });
    }
  });

  it("omitted forbidden inputs pass; zero-byte DCE of a parsed forbidden input fails", () => {
    const live = "packages/browser-shell/src/entry.ts";
    expect(() =>
      assertSolidOnlyCensus(
        syntheticCensusResult([live], { [live]: { bytesInOutput: 12 } }),
        CLEAN_EMITTED,
        "omitted",
      ),
    ).not.toThrow();

    const shaken = "packages/client-runtime/src/index.ts";
    expect(() =>
      assertSolidOnlyCensus(
        syntheticCensusResult([live, shaken], {
          [live]: { bytesInOutput: 12 },
          [shaken]: { bytesInOutput: 0 },
        }),
        CLEAN_EMITTED,
        "dce",
      ),
    ).toThrow(/census admitted compile-graph input/);
  });

  it.each([
    "packages/browser-shell/src/component-instances.ts",
    "/home/user/karst/packages/client-runtime/src/index.ts",
    String.raw`packages\client-runtime\src\index.ts`,
    "packages/nf-interpreter/src/evaluator/interp.ts",
    "../nf-interpreter/src/evaluator/interp.ts",
    "../nf-interpreter/src/record/index.ts",
    "node_modules/@karst/nf-interpreter/evaluator",
    "node_modules/@karst/nf-interpreter/evaluator/src/index.ts",
    "../client-runtime/src/index.tsx",
    "packages/client-runtime/src/index.mts",
    "packages/client-runtime/src/index.cts",
    "packages/browser-shell/src/component-instances/index.ts",
    "packages/client-runtime/src/index.ts",
    "node_modules/@karst/client-runtime/src/index.ts",
    "../client-runtime/src/index.ts",
    "packages/client-runtime/src/index.tsx",
    "packages/nf-transform/index.ts",
    "packages/nf-transform/src/index.ts",
    "packages/authoring/src/module.ts",
    "node_modules/@karst/nf-transform",
    "../nf-transform/index.ts",
    "packages/client-runtime/src/index.ts?commonjs-proxy",
    "packages/client-runtime/dist/index.js",
    ".pnpm/@karst+client-runtime@0.0.0/node_modules/@karst/client-runtime/src/index.ts",
    String.raw`..\nf-interpreter\src\evaluator\interp.ts`,
    String.raw`..\nf-interpreter\src\record\index.ts`,
  ])("compile-graph path matching refuses %s", (graphInput) => {
    const live = "packages/browser-shell/src/entry.ts";
    expect(() =>
      assertSolidOnlyCensus(
        syntheticCensusResult([live, graphInput], { [live]: { bytesInOutput: 12 } }),
        CLEAN_EMITTED,
        "path",
      ),
    ).toThrow(/census admitted compile-graph input/);
  });

  it.each([
    "packages/foo/src/legacy.ts",
    "packages/foo/src/legacy.tsx",
    "packages/foo/legacy.ts",
    "packages/nf-core/src/index.ts",
    "node_modules/@karst/nf-core/src/index.ts",
    "packages/client-runtime/src/style-revision.ts",
    "packages/client-runtime/src/query-transport.ts",
  ])("compile-graph path matching admits %s", (graphInput) => {
    const live = "packages/browser-shell/src/entry.ts";
    expect(() =>
      assertSolidOnlyCensus(
        syntheticCensusResult([live, graphInput], {
          [live]: { bytesInOutput: 12 },
          [graphInput]: { bytesInOutput: 4 },
        }),
        CLEAN_EMITTED,
        "admit",
      ),
    ).not.toThrow();
  });

  it("REGRESSION CONTROL: type-only barrel import is erased from the compile graph", async () => {
    const probe = join(PACKAGE_DIR, "dist", "census-type-erasure-probe.ts");
    writeFileSync(
      probe,
      `import type { InvocationDiagnostic } from "@karst/client-runtime";\nexport type D = InvocationDiagnostic;\nexport const n = 1;\n`,
    );
    try {
      const result = await build({
        ...browserShellBuildOptions,
        entryPoints: [probe],
        write: false,
        outfile: join(PACKAGE_DIR, "dist", "assets", "census-type-erasure-probe.js"),
        logLevel: "silent",
      });
      const text = result.outputFiles?.[0]?.text ?? "";
      const graph = Object.keys(result.metafile?.inputs ?? {}).map((file) =>
        file.replace(/\\/g, "/"),
      );
      expect(graph.some((file) => file.endsWith("/client-runtime/src/index.ts"))).toBe(false);
      expect(() => assertSolidOnlyCensus(result, text, "type-erasure")).not.toThrow();
    } finally {
      rmSync(probe, { force: true });
    }
  });

  it("REGRESSION CONTROL: unused barrel value import still parses the barrel", async () => {
    const probe = join(PACKAGE_DIR, "dist", "census-unused-erasure-probe.ts");
    writeFileSync(
      probe,
      `import { InvocationRuntime } from "@karst/client-runtime";\nexport const n = 1;\n`,
    );
    try {
      const result = await build({
        ...browserShellBuildOptions,
        entryPoints: [probe],
        write: false,
        outfile: join(PACKAGE_DIR, "dist", "assets", "census-unused-erasure-probe.js"),
        logLevel: "silent",
      });
      const text = result.outputFiles?.[0]?.text ?? "";
      const graph = Object.keys(result.metafile?.inputs ?? {}).map((file) =>
        file.replace(/\\/g, "/"),
      );
      expect(graph.some((file) => file.endsWith("/client-runtime/src/index.ts"))).toBe(true);
      expect(() => assertSolidOnlyCensus(result, text, "unused-erasure")).toThrow(
        /census admitted compile-graph input/,
      );
    } finally {
      rmSync(probe, { force: true });
    }
  });

  it("product source has no @karst/client-runtime barrel specifier", () => {
    const srcDir = join(PACKAGE_DIR, "src");
    const BARREL_IMPORT =
      /(?:from|import)\s+["']@karst\/client-runtime["']|import\s*\(\s*["']@karst\/client-runtime["']\s*\)/;
    const productFiles = readdirSync(srcDir).filter(
      (name) => name.endsWith(".ts") && !name.startsWith("authoring-"),
    );
    expect(productFiles.length).toBeGreaterThan(0);
    const hits = productFiles.flatMap((name) => {
      const text = readFileSync(join(srcDir, name), "utf8");
      return BARREL_IMPORT.test(text) ? [name] : [];
    });
    expect(hits).toEqual([]);
  });
});

describe("no package source outside the hashing seam binds a wasm hash", () => {
  it("keeps the `hash-wasm` import edges to the hashing seam and browser-node's argon2", async () => {
    const { execFileSync } = await import("node:child_process");
    const repoRoot = join(PACKAGE_DIR, "..", "..");
    // Tracked files only, and IMPORT EDGES only — the word appears in comments
    // and ADRs all over the repo, and prose is not a bundle. `dist/` is
    // generated from `src/`, so `src/` is the whole surface.
    const tracked = execFileSync("git", ["ls-files", "packages"], {
      cwd: repoRoot,
      encoding: "utf8",
    })
      .split("\n")
      .filter(
        (path) =>
          /^packages\/[^/]+\/src\/.*\.[cm]?tsx?$/.test(path) && existsSync(join(repoRoot, path)),
      );
    expect(tracked.length).toBeGreaterThan(100);

    const IMPORT_EDGE = /(?:from|import|require\()\s*["']hash-wasm["']/;
    const importers = tracked.filter((path) =>
      IMPORT_EDGE.test(readFileSync(join(repoRoot, path), "utf8")),
    );
    // The second edge is not a hash: browser-node's `crypto.argon2` (ruling R10,
    // docs/specs/browser-runtime.md). It ships only in the browser runtime's node.js bundle,
    // which runs on the sandbox origin, whose CSP grants `'unsafe-eval'` and so WebAssembly
    // (`packages/browser-runtime/src/headers.ts`); the app-host served bundles never reach it.
    expect(importers).toEqual([
      "packages/browser-runtime/src/node/guest/node-core/internal-binding/crypto.ts",
      "packages/crypto/src/node.ts",
    ]);
  });
});
