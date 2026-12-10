/**
 * The idle pre-build of a project's first catalog import (`prebuildCatalogStyleV1`): the design
 * material and catalog split it leaves give the catalog import's preparation and delivery the
 * output they compute cold (warm = cold); another Tailwind input misses it; a gate mutation pauses
 * it, and a compile that needs it meanwhile takes it without waiting for the pauses.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  buildColdStyleCorpus,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "../src/cold-style-runtime.js";
import { styleEpochForCorpus, type ColdStyleCorpusV1 } from "../src/cold-style-provider.js";
import { resolveCssGraph } from "../src/resolver.js";
import { finalProjectAssetContentIdV1, rewriteFrozenAssets } from "../src/assets.js";
import { CATALOG_CANDIDATE_STYLE_CONTRACT as contract } from "../src/catalog-style-contract-value";
import { CATALOG_THEME_ADMITTED_MANIFEST, STARTER_APP_CSS } from "./catalog-theme-fixture.js";
import { styleCompileNativeAuthority } from "./native-fixture.js";

const native = styleCompileNativeAuthority();
const encoder = new TextEncoder();
const PLAIN_CSS = '@import "tailwindcss";\n@utility custom-card { padding: 17px; }\n';
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const COMPILE_INPUT_ID = `sci2_b3:${"ab".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}` as const;

async function corpus(
  css: string,
  catalog: boolean,
  options: { readonly themed?: boolean; readonly logo?: boolean } = {},
): Promise<ColdStyleCorpusV1> {
  const built = await buildColdStyleCorpus({
    catalogContract: contract,
    sourceFiles: [{ path: "src/App.css", kind: "stylesheet", bytes: encoder.encode(css) }],
    selectedCssPaths: ["src/App.css"],
    // The corpus reads a module only for its `karst/catalog` import.
    modules: catalog ? [{ imports: [{ specifier: "karst/catalog" }] } as never] : [],
    assets: options.logo
      ? [
          {
            path: "src/logo.png",
            bytes: PNG,
            mimeType: "image/png",
            contentId: finalProjectAssetContentIdV1(PNG),
          },
        ]
      : [],
    candidateDiscovery: "nf",
    provenance: { origin: "session", generationTier: "workspace-author" },
    native,
    admitted: options.themed ? CATALOG_THEME_ADMITTED_MANIFEST : EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  });
  if (built.kind !== "selected" || built.corpus.catalogActive !== catalog)
    throw new Error(JSON.stringify(built));
  return built.corpus;
}

const counts = new Map<string, number>();
const count = (name: string) => counts.get(name) ?? 0;
const designSystems = () => count("style-engine.design-systems");
const sink = globalThis as { __karstWorkSinkV1?: unknown };
afterEach(() => {
  delete sink.__karstWorkSinkV1;
  counts.clear();
});
/** Fresh style-engine module instances: a process with no design material and no catalog split. */
async function freshProcess() {
  vi.resetModules();
  counts.clear();
  sink.__karstWorkSinkV1 = {
    count: (name: string, amount: number) => counts.set(name, count(name) + amount),
    span: () => undefined,
    mark: () => undefined,
  };
  return {
    frozen: await import("../src/frozen-style-compiler.js"),
    program: await import("../src/program-style-compiler.js"),
    normalization: await import("../src/style-rule-normalization.js"),
  };
}
type Process = Awaited<ReturnType<typeof freshProcess>>;

/** Project classes plus classes of catalog components a first catalog import renders. */
const CANDIDATES = ["flex", "p-4", "custom-card", "md:w-auto", ...contract.candidates.slice(0, 40)];
/**
 * What the first catalog import computes: its preparation's compiler (stylesheets as the asset
 * rewrite leaves them), build and catalog composition, and its delivery's epoch index.
 */
async function firstCatalogImport(process: Process, catalogCorpus: ColdStyleCorpusV1) {
  const facts = catalogCorpus.providerInput;
  const resolved = resolveCssGraph({
    sources: facts.sources,
    bytes: facts.bytes,
    edges: facts.edges,
    packageCssExports: facts.packageCssExports,
    candidateDiscovery: catalogCorpus.candidateDiscovery,
  });
  if (!resolved.ok) throw new Error(JSON.stringify(resolved));
  const rewritten = rewriteFrozenAssets({
    compileInputId: COMPILE_INPUT_ID,
    stylesheets: resolved.value.files.map((file) => ({
      logicalPath: file.logicalPath,
      css: file.text,
    })),
    assets: facts.frozenAssets,
  });
  if (!rewritten.ok) throw new Error(JSON.stringify(rewritten));
  const prepared = await process.frozen.createFrozenStyleCompiler(
    resolved.value,
    Object.fromEntries(rewritten.stylesheets.map((file) => [file.logicalPath, file.css])),
    true,
    "prebuilt",
    contract,
  );
  const css = prepared.build([...CANDIDATES]);
  const composed = process.normalization.composePrebuiltStyleRules(
    contract.stylesheet.css,
    css,
    prepared.keys(),
  );
  const delivered = await process.program.createProgramStyleCompiler({
    epochId: styleEpochForCorpus(catalogCorpus).epochId,
    corpus: catalogCorpus,
    native,
    catalogContract: contract,
  });
  return {
    css,
    keys: [...prepared.keys()],
    warnings: prepared.warnings,
    composed: { css: composed.css, rules: composed.rules },
    index: delivered.index(composed.css),
    compiled: delivered.compile(["bg-primary", "w-13"]),
  };
}
const idle = async () => undefined;

describe("catalog style pre-build", () => {
  test("a first catalog import takes the pre-built material and computes the cold output", async () => {
    for (const [css, themed] of [
      [PLAIN_CSS, false],
      [STARTER_APP_CSS, true],
    ] as const) {
      const plain = await corpus(css, false, { themed });
      const catalog = await corpus(css, true, { themed });
      const cold = await firstCatalogImport(await freshProcess(), catalog);
      // Cold: the preparation and the delivery share one design system; the split runs once.
      expect(designSystems()).toBe(1);
      expect(count("style-engine.catalog-stylesheet.parses")).toBe(1);

      const process = await freshProcess();
      expect(await process.program.prebuildCatalogStyleV1(catalog, contract, idle)).toBe(false);
      expect(await process.program.prebuildCatalogStyleV1(plain, contract, idle)).toBe(true);
      expect(designSystems()).toBe(1);
      expect(count("style-engine.catalog-stylesheet.parses")).toBe(1);
      const warm = await firstCatalogImport(process, catalog);
      // Warm: neither is computed again, and every output is the cold one.
      expect(designSystems()).toBe(1);
      expect(count("style-engine.catalog-stylesheet.parses")).toBe(1);
      expect(warm).toEqual(cold);
      expect(warm.composed.css).toBe(cold.composed.css);
    }
  });

  test("an import whose stylesheet changed or names an asset misses the pre-build and computes the cold output", async () => {
    const plain = await corpus(PLAIN_CSS, false);
    for (const catalog of [
      // The import's call also edits the stylesheet.
      await corpus(`${PLAIN_CSS}@theme { --color-brand: #123456; }\n`, true),
      // A `url()` the preparation's asset rewrite routes under its compile input.
      await corpus(`${PLAIN_CSS}.logo { background: url("./logo.png"); }\n`, true, { logo: true }),
    ]) {
      const cold = await firstCatalogImport(await freshProcess(), catalog);
      // The asset's preparation and delivery see different `url()` texts: two loads.
      const coldLoads = designSystems();
      const process = await freshProcess();
      expect(await process.program.prebuildCatalogStyleV1(plain, contract, idle)).toBe(true);
      expect(designSystems()).toBe(1);
      expect(await firstCatalogImport(process, catalog)).toEqual(cold);
      expect(designSystems()).toBe(1 + coldLoads);
    }
  });

  test("a gate mutation pauses the pre-build; a compile that needs it takes it without the pauses", async () => {
    const plain = await corpus(PLAIN_CSS, false);
    const catalog = await corpus(PLAIN_CSS, true);
    const cold = await firstCatalogImport(await freshProcess(), catalog);

    for (const holdFrom of ["start", "load"] as const) {
      const process = await freshProcess();
      let held = 0;
      let quiet!: () => void;
      const mutationEnds = new Promise<void>((resolve) => (quiet = resolve));
      // An edit's gate mutation is in flight from the pre-build's start, or once its load began.
      const prebuild = process.program.prebuildCatalogStyleV1(plain, contract, async () => {
        if (holdFrom === "load" && designSystems() === 0) return;
        held += 1;
        await mutationEnds;
      });
      await vi.waitFor(() => expect(held).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(held).toBe(1);
      // The edit imports the catalog. Held at the start, it loads the material itself; held in the
      // load, it joins it and ends its pauses. The held catalog split leaves the edit its own.
      const joined = await firstCatalogImport(process, catalog);
      expect(joined).toEqual(cold);
      expect(designSystems()).toBe(1);
      expect(count("style-engine.catalog-stylesheet.parses")).toBe(1);
      quiet();
      await prebuild;
      expect(designSystems()).toBe(1);
      expect(count("style-engine.catalog-stylesheet.parses")).toBe(1);
    }
  });

  test("a pre-build stopped by the session's close leaves nothing; the next compile loads its own", async () => {
    const plain = await corpus(PLAIN_CSS, false);
    const catalog = await corpus(PLAIN_CSS, true);
    const cold = await firstCatalogImport(await freshProcess(), catalog);

    const process = await freshProcess();
    const closing = new Error("closing");
    await expect(
      process.program.prebuildCatalogStyleV1(plain, contract, async () => {
        if (designSystems() > 0) throw closing;
      }),
    ).rejects.toMatchObject({ cause: closing });
    expect(await firstCatalogImport(process, catalog)).toEqual(cold);
    expect(designSystems()).toBe(2);
  });

  test("a compile does not load again a design system whose Tailwind load failed", async () => {
    const broken = await corpus(`${PLAIN_CSS}.card { @apply not-a-utility; }\n`, true);
    const process = await freshProcess();
    await expect(firstCatalogImport(process, broken)).rejects.toThrow();
    expect(designSystems()).toBe(1);
  });
});
