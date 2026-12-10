/**
 * `@karst/nf-transform` browser-boundary purity after the v4 styling cutover.
 *
 * Graph legitimately owns TypeScript parsing, but browser consumers also reach
 * its compiler-independent CSS-value policy and content-identity leaves. Those
 * public imports must remain small and compiler-free; asking for the parser must
 * remain measurably compiler-bearing so the clean assertions cannot pass
 * vacuously. Output bytes and emitted inputs are the decoded-asset metrics.
 */
import { fileURLToPath } from "node:url";
import path from "node:path";

import { build } from "esbuild";
import { describe, expect, test } from "vitest";
import { browserShellBuildOptions } from "../../browser-shell/build.mjs";

/** This package's directory — resolves `@karst/*` through its declared dependencies. */
const RESOLVE_DIR = fileURLToPath(new URL("./", import.meta.url));
const NF_SRC = path.resolve(RESOLVE_DIR, "../../nf-transform/src");
const HASHING_SRC = path.resolve(RESOLVE_DIR, "../../crypto/src");

/** The decoded-asset budget the shell is measured against (`artifact.ts:352`). */
const ASSET_SIZE_BUDGET = 2 * 1024 * 1024;

const isTypescript = (input: string) => /\btypescript\b/i.test(input);

interface Measurement {
  /** Minified output size — the figure the decoded-asset budget is enforced on. */
  readonly bytes: number;
  /** TypeScript that survived tree-shaking INTO the bundle. The budget metric. */
  readonly emittedTypescript: readonly string[];
  /** TypeScript esbuild resolved at all, emitted or not. The stricter metric. */
  readonly parsedTypescript: readonly string[];
  readonly nodeBuiltins: readonly string[];
}

/**
 * Bundle one entry with the browser shell's build settings, and read the
 * result off the METAFILE rather than off the fact that the build succeeded.
 */
async function measure(entry: string): Promise<Measurement> {
  const result = await build({
    ...browserShellBuildOptions,
    stdin: {
      contents: entry,
      resolveDir: RESOLVE_DIR,
      sourcefile: "nf-browser-subpath-entry.ts",
      loader: "ts",
    },
    write: false,
    logLevel: "silent",
  });
  const parsed = Object.keys(result.metafile.inputs);
  const emitted = Object.values(result.metafile.outputs).flatMap((output) =>
    Object.keys(output.inputs),
  );
  return {
    bytes: result.outputFiles[0]!.contents.length,
    emittedTypescript: emitted.filter(isTypescript),
    parsedTypescript: parsed.filter(isTypescript),
    nodeBuiltins: parsed.filter((input) => input.startsWith("node:")),
  };
}

const viaLiftIdentity = (symbol: string) =>
  `import { ${symbol} } from "${NF_SRC}/lift-identity";\nglobalThis.__probe = ${symbol};\n`;

const viaBarrel = (symbol: string) =>
  `import { ${symbol} } from "@karst/nf-transform";\nglobalThis.__probe = ${symbol};\n`;

describe("@karst/nf-transform browser boundary", () => {
  /**
   * Tier 1: the already-clean functions. `sideEffects: false`
   * alone makes these cheap through the barrel, which is why the planned subpath
   * re-export for them was dropped as ceremony. Asserted on the EMITTED metric —
   * `metafile.inputs` is non-empty here and that is fine.
   */
  test.each(["isMemoLiftRoot", "isHandlerLiftRoot"])(
    "tier 1 — %s stays small through the barrel",
    async (symbol) => {
      const m = await measure(viaBarrel(symbol));
      expect(m.emittedTypescript).toEqual([]);
      // The lift-root predicates read accessor objects, whose `build` carries content hashing and
      // that kind's own local-shape check (`ArrowLocalShape`), never the whole-kind table:
      // `isMemoLiftRoot` measured 29,800 bytes and `isHandlerLiftRoot` 20,384 (55,138 at an
      // earlier base and 70,795 before the per-kind split, when any accessor bundled every kind's check).
      expect(m.bytes).toBeLessThan(36 * 1024);
    },
  );

  /**
   * Tier 2 after the ownership move: generic content identity lives
   * in hashing while NF-specific ID assignment remains in NF. Both imports must
   * stay compiler-free.
   */
  test("tier 2 — sideEffects:false keeps the identity imports tiny", async () => {
    const hash = await measure(
      `import { hashContentBytes } from "${HASHING_SRC}/identity";\nglobalThis.__probe = hashContentBytes;\n`,
    );
    const ids = await measure(
      `import { assignIds } from "${NF_SRC}/hash";\nglobalThis.__probe = assignIds;\n`,
    );
    expect(hash.emittedTypescript).toEqual([]);
    expect(ids.emittedTypescript).toEqual([]);
    // Measured 34,761 and 35,964; the bound is generous so ordinary drift does
    // not fail the suite, but a lost `sideEffects` declaration (3.68 MB) does.
    expect(hash.bytes).toBeLessThan(128 * 1024);
    expect(ids.bytes).toBeLessThan(128 * 1024);
  });

  test.each([
    "memoLiftNameForAdmittedNf",
    "handlerLiftNameForAdmittedNf",
    "extendTemplateBinderEnv",
    "templateBinderEnv",
  ])("S20c — admitted-NF identity leaf keeps %s compiler-free", async (symbol) => {
    const deep = await measure(viaLiftIdentity(symbol));
    const barrel = await measure(viaBarrel(symbol));
    expect(deep.emittedTypescript).toEqual([]);
    expect(deep.parsedTypescript).toEqual([]);
    expect(barrel.emittedTypescript).toEqual([]);
    expect(deep.bytes).toBeLessThan(256 * 1024);
    expect(barrel.bytes).toBeLessThan(256 * 1024);
  });

  /**
   * A namespace import of the public specifier stays compiler-free. The NF
   * `parseToProto` vacuity below is the live opposite for the compiler claim.
   */
  test("the public client-runtime barrel emits no TypeScript", async () => {
    const m = await measure(
      `import * as m from "@karst/client-runtime";\nglobalThis.__probe = m;\n`,
    );
    expect(m.emittedTypescript).toEqual([]);
  });

  /**
   * The vacuity direction that keeps this suite honest about what `@karst/nf-transform`
   * IS. The package really does own the parser, and a consumer that asks for it
   * must still get it. If this ever goes clean, something has stubbed the
   * compiler out and every assertion above is worthless.
   */
  test("VACUITY — the barrel is still dirty for the symbols that genuinely parse", async () => {
    const m = await measure(viaBarrel("parseToProto"));
    expect(m.emittedTypescript.length).toBeGreaterThan(0);
    expect(m.bytes).toBeGreaterThan(ASSET_SIZE_BUDGET);
  });
});
