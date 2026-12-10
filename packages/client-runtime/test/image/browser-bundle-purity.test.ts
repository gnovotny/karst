/**
 * Browser-bundle purity. A passing browser test cannot distinguish a clean
 * graph from a stubbed import. This suite is adversarial: the real surface
 * bundles with no `node:` input; re-adding a barrel `export * from "./lint"`
 * breaks the build; a bare `import "node:fs"` breaks it (vacuity); IIFE
 * fails on top-level await. Namespace imports defeat tree-shaking.
 */
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import { build, type BuildFailure, type Plugin } from "esbuild";
import { describe, expect, test } from "vitest";
import { solidForkEsbuild } from "../../../client-compiler/test/solid-fork-esbuild";

/** This package's directory — resolves `@karst/*` through its declared dependencies. */
const RESOLVE_DIR = fileURLToPath(new URL("./", import.meta.url));

/**
 * The browser surface: the catalog contract authority + the whole client-runtime
 * barrel, both as namespaces so nothing is shaken out.
 */
const ENTRY = `
import * as catalog from "@karst/catalog";
import * as clientRuntime from "@karst/client-runtime";
globalThis.__karstBundlePurityProbe = { catalog, clientRuntime };
`;

interface BundleResult {
  readonly text: string;
  readonly inputs: readonly string[];
}

async function bundle(
  opts: { format?: "esm" | "iife"; entry?: string; plugins?: Plugin[] } = {},
): Promise<BundleResult> {
  const fork = solidForkEsbuild("client");
  const result = await build({
    ...fork,
    stdin: {
      contents: opts.entry ?? ENTRY,
      resolveDir: RESOLVE_DIR,
      sourcefile: "browser-bundle-purity-entry.ts",
      loader: "ts",
    },
    bundle: true,
    format: opts.format ?? "esm",
    platform: "browser",
    target: "es2022",
    write: false,
    metafile: true,
    logLevel: "silent",
    plugins: [...fork.plugins, ...(opts.plugins ?? [])],
  });
  const output = result.outputFiles?.[0];
  if (output === undefined) throw new Error("bundle produced no output");
  return { text: output.text, inputs: Object.keys(result.metafile?.inputs ?? {}) };
}

/** Asserts the build FAILS and hands back esbuild's rendered error text. */
async function expectBundleFailure(opts: Parameters<typeof bundle>[0]): Promise<string> {
  try {
    await bundle(opts);
  } catch (error) {
    const failure = error as BuildFailure;
    const rendered = (failure.errors ?? [])
      .map((e) => `${e.location?.file ?? "?"}:${e.location?.line ?? "?"}: ${e.text}`)
      .join("\n");
    return rendered.length > 0 ? rendered : String(failure.message ?? failure);
  }
  throw new Error("expected the bundle to FAIL, but it built");
}

describe("browser bundle purity (#182)", () => {
  test("a partial named image import preserves the duplicate reactive-instance guard", async () => {
    // documentHydrationPending has no imports. Its named import must still
    // retain the image barrel's evaluation effect under package sideEffects.
    const { text } = await bundle({
      format: "iife",
      entry: `import { documentHydrationPending } from "@karst/client-runtime/image";
        globalThis.__karstPartialImageProbe = documentHydrationPending;`,
    });
    // The bundle keeps @karst/server-operation's module bodies (execution-error.ts imports its
    // query codes), which construct a TextEncoder and TextDecoder at load; a browser has both, a
    // bare vm realm neither.
    const browserGlobals = () => ({ TextEncoder, TextDecoder });
    const clean = runInNewContext(
      `${text}\n({ sentinel: globalThis[Symbol.for("karst.solid")], probe: globalThis.__karstPartialImageProbe });`,
      browserGlobals(),
    );
    expect(clean.sentinel).toEqual({ tag: "karst.client-executor" });
    expect(typeof clean.probe).toBe("function");
    expect(() =>
      runInNewContext(`globalThis[Symbol.for("karst.solid")] = {};\n${text}`, browserGlobals()),
    ).toThrowError(expect.objectContaining({ code: "KST_DUPLICATE_REACTIVE_LIBRARY" }));
  });

  test("the catalog + client-runtime browser surface bundles with no node: builtin in the graph", async () => {
    const { text, inputs } = await bundle();

    // (a) The emitted artifact's own input list — the bundle, not the source.
    expect(inputs.filter((p) => p.startsWith("node:"))).toEqual([]);

    // (b) No node builtin survives as an import/require form in the output.
    //     (Bare `"node:…"` STRING literals do appear — the bundled TypeScript
    //     compiler ships a builtin-module name table — so match import forms,
    //     not the substring.)
    const nodeImportForms = text.match(
      /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)["'](node:[^"']+)["']/g,
    );
    expect(nodeImportForms ?? []).toEqual([]);

    // (c) Sanity: the graph is the live catalog + client-runtime barrels.
    // Dying old-client projection (`project-views.ts`, `project-declarations.ts`)
    // must not re-enter this surface.
    expect(inputs.some((p) => p.includes("packages/catalog/src/index.ts"))).toBe(true);
    expect(inputs.some((p) => p.includes("packages/client-runtime/src/index.ts"))).toBe(true);
    expect(inputs.some((p) => p.includes("packages/client-runtime/src/project-views.ts"))).toBe(
      false,
    );
    expect(
      inputs.some((p) => p.includes("packages/client-runtime/src/project-declarations.ts")),
    ).toBe(false);
    expect(inputs.some((p) => p.includes("packages/catalog/src/lint.ts"))).toBe(false);
    expect(inputs.some((p) => p.includes("packages/catalog/src/provenance.ts"))).toBe(false);
  });

  test("VACUITY CONTROL: a node: builtin imported by the browser entry breaks the build", async () => {
    const rendered = await expectBundleFailure({
      entry: `import "node:fs";\n${ENTRY}`,
    });
    expect(rendered).toMatch(/Could not resolve "node:fs"/);
  });

  /**
   * INVERTED 2026-07-30. This test used to assert the
   * OPPOSITE: that `format: "iife"` must FAIL, because a dying old-client
   * module held a top-level `await createBLAKE3(256)` and esbuild cannot
   * express top-level await in an iife. #182 recorded that as a load-bearing
   * constraint, and the constraint is what killed the served shell — a module
   * that awaits at EVALUATION time takes its whole graph down, so
   * `script-src 'self'` refusing `WebAssembly.compile` left the mount frozen
   * on its placeholder for two entire legs.
   *
   * The hash is synchronous now, so the constraint is gone and the property
   * worth protecting is the reverse one. This is the stronger assertion: it
   * fails the moment anyone reintroduces a top-level await ANYWHERE in the
   * live browser surface. Vacuity is pinned to the live barrels below, not
   * to a dying source.
   */
  test("the browser surface has no top-level await: it bundles as iife", async () => {
    const built = await bundle({ format: "iife" });
    expect(built.text.length).toBeGreaterThan(0);
    // The bundles this repo ships are still ESM; what changed is that they are
    // no longer REQUIRED to be. Live entries must be in the graph so an
    // emptied surface cannot pass.
    expect(built.inputs.some((p) => p.includes("packages/catalog/src/index.ts"))).toBe(true);
    expect(built.inputs.some((p) => p.includes("packages/client-runtime/src/index.ts"))).toBe(true);
  });

  test("REGRESSION CONTROL: one top-level await anywhere breaks the iife build", async () => {
    const rendered = await expectBundleFailure({
      entry: `await Promise.resolve();\n${ENTRY}`,
      format: "iife",
    });
    expect(rendered).toMatch(
      /Top-level await is currently not supported with the "iife" output format/,
    );
  });
});
