import { compile } from "tailwindcss";
import { describe, expect, test } from "vitest";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  createProgramStyleCompiler,
  type ProgramStyleCompiler,
} from "../src/program-style-compiler.js";
import {
  buildColdStyleCorpus,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "../src/cold-style-runtime.js";
import { styleEpochForCorpus } from "../src/cold-style-provider.js";
import { styleCompileNativeAuthority } from "./native-fixture.js";
import { optimizeCss } from "../src/optimizer.js";
import { normalizeStyleRules } from "../src/style-rule-normalization.js";
import { loadStyleDesignSystem, styleRuleKeys } from "../src/tailwind-style-order.js";
import { virtualTailwindLoadStylesheet } from "./support/virtual-tailwind-loader";
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value";
import { EDITED_CATALOG_CONTRACT } from "./edited-catalog-contract";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const native = styleCompileNativeAuthority();
const source = '@import "tailwindcss" source(none); @utility custom-card { padding: 17px; }';
const PROPERTY = /^@property /u;

async function programCompiler(
  modules: Awaited<ReturnType<typeof normalizeProjectModules>>["files"] = [],
  css = source,
): Promise<ProgramStyleCompiler> {
  const built = await buildColdStyleCorpus({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    sourceFiles: [{ path: "style.css", kind: "stylesheet", bytes: new TextEncoder().encode(css) }],
    selectedCssPaths: ["style.css"],
    modules,
    assets: [],
    candidateDiscovery: "nf",
    provenance: { origin: "session", generationTier: "workspace-author" },
    native,
    admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  });
  if (built.kind !== "selected" || built.corpus.catalogActive !== modules.length > 0)
    throw new Error(JSON.stringify(built));
  return createProgramStyleCompiler({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    epochId: styleEpochForCorpus(built.corpus).epochId,
    corpus: built.corpus,
    native,
  });
}
function compiled(compiler: ProgramStyleCompiler, classes: readonly string[]) {
  const result = compiler.compile(classes);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result;
}

describe("per-class program style compilation", () => {
  test("refuses a corpus built under another catalog style contract", async () => {
    const built = await buildColdStyleCorpus({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      sourceFiles: [
        { path: "style.css", kind: "stylesheet", bytes: new TextEncoder().encode(source) },
      ],
      selectedCssPaths: ["style.css"],
      modules: [],
      assets: [],
      candidateDiscovery: "nf",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const epochId = styleEpochForCorpus(built.corpus).epochId;
    await expect(
      createProgramStyleCompiler({
        catalogContract: EDITED_CATALOG_CONTRACT,
        epochId,
        corpus: built.corpus,
        native,
      }),
    ).rejects.toThrow(
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN: program style corpus names another catalog style contract",
    );
    await expect(
      createProgramStyleCompiler({
        catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        epochId,
        corpus: built.corpus,
        native,
      }),
    ).resolves.toBeDefined();
  });

  test("a class's entries and support do not depend on earlier compiles in the epoch", async () => {
    const fresh = await programCompiler(),
      used = await programCompiler();
    compiled(used, ["shadow-md", "animate-spin", "bg-red-500", "text-sm", "md:w-auto"]);
    for (const name of ["m-13", "rotate-12", "w-13"])
      expect(compiled(used, [name])).toEqual(compiled(fresh, [name]));
    expect(compiled(fresh, ["shadow-md"])).toEqual(
      compiled(await programCompiler(), ["shadow-md"]),
    );
  });

  test("support holds exactly the class's own @property, theme variables and keyframes", async () => {
    const compiler = await programCompiler();
    expect(compiled(compiler, ["m-13"]).support.map((entry) => entry.css)).toEqual([
      "@layer theme{:root,:host{--spacing:.25rem}}",
    ]);
    expect(compiled(compiler, ["rotate-12"]).support).toEqual([]);
    expect(compiled(compiler, ["custom-card"]).support).toEqual([]);
    const spin = compiled(compiler, ["animate-spin"]).support.map((entry) => entry.css);
    expect(spin).toHaveLength(2);
    expect(spin[0]).toMatch(
      /^@layer theme\{:root,:host\{--animate-spin:spin 1s linear infinite\}\}$/u,
    );
    expect(spin[1]).toMatch(/^@keyframes spin\{/u);
    const text = compiled(compiler, ["text-sm"]).support.map((entry) => entry.css);
    expect(text).toHaveLength(1);
    expect(text[0]).toContain("--text-sm:");
    expect(text[0]).toContain("--text-sm--line-height:");
    const shadow = compiled(compiler, ["shadow-md"]).support.map((entry) => entry.css);
    expect(shadow.every((css) => PROPERTY.test(css))).toBe(true);
    expect(shadow.map((css) => css.split(/[ {]/u)[1]).sort()).toEqual([
      "--tw-inset-ring-color",
      "--tw-inset-ring-shadow",
      "--tw-inset-shadow",
      "--tw-inset-shadow-alpha",
      "--tw-inset-shadow-color",
      "--tw-ring-color",
      "--tw-ring-inset",
      "--tw-ring-offset-color",
      "--tw-ring-offset-shadow",
      "--tw-ring-offset-width",
      "--tw-ring-shadow",
      "--tw-shadow",
      "--tw-shadow-alpha",
      "--tw-shadow-color",
    ]);
    const batch = compiled(compiler, ["m-13", "shadow-md", "w-13"]);
    expect(batch.support.map((entry) => entry.id).sort()).toEqual(
      [
        ...new Set(
          [
            ...compiled(compiler, ["m-13"]).support,
            ...compiled(compiler, ["shadow-md"]).support,
            ...compiled(compiler, ["w-13"]).support,
          ].map((entry) => entry.id),
        ),
      ].sort(),
    );
  });

  test("entries match a fresh single-class Tailwind build and carry its stable key", async () => {
    const compiler = await programCompiler();
    const options = virtualTailwindLoadStylesheet();
    const ds = await loadStyleDesignSystem(source, options);
    for (const name of [
      "m-13",
      "md:w-auto",
      "[&_.flex]:bg-red-500",
      "shadow-md",
      "animate-spin",
      "custom-card",
      "group-hover:flex",
    ]) {
      const optimized = optimizeCss({
        css: (await compile(source, options)).build([name]),
        compile: {
          toolchain: { lightningcssVersion: "1.32.0" },
          optimizerPreset: "lightning-two-pass-v1",
          selectedNative: native,
        },
        expectedNative: native,
      });
      if (!optimized.ok) throw new Error(JSON.stringify(optimized));
      const stock = normalizeStyleRules(optimized.css, styleRuleKeys(ds, [name]));
      const program = compiled(compiler, [name]);
      expect(program.entries).toEqual(stock.entries);
      const stockSupport = stock.support.filter((css) => /^@(?:property|keyframes) /u.test(css));
      expect(
        program.support.map((entry) => entry.css).filter((css) => !css.startsWith("@layer theme")),
      ).toEqual(stockSupport);
      const theme =
        program.support
          .find((entry) => entry.css.startsWith("@layer theme"))
          ?.css.match(/--[^:;{}]+:[^;}]+/gu) ?? [];
      const stockTheme = stock.support.find((css) => css.startsWith("@layer theme")) ?? "";
      for (const declaration of theme) expect(stockTheme).toContain(declaration);
    }
  });

  test("tokens that produce no rule are absent; a final-CSS inspection refusal is coded and refuses the batch", async () => {
    const compiler = await programCompiler();
    expect(compiled(compiler, ["bogus", "flex", "group"])).toMatchObject({
      classes: ["flex", "group"],
      entries: [{ class: "flex" }],
    });
    const refused = compiler.compile(["flex", "bg-[url(https://evil.example/x.png)]"]);
    expect(refused).toEqual({
      ok: false,
      diagnostics: [
        {
          code: "KST_FINAL_CSS_EXTERNAL_URL",
          fault: "user",
          message: expect.any(String),
          repair: { id: "remove-external-ref", params: { url: "https://evil.example/x.png" } },
        },
      ],
    });
    expect(compiler.compile(["bg-[url(https://evil.example/x.png)]"])).toEqual(refused);
  });

  test("an epoch without Tailwind styles no class and refuses no catalog class name", async () => {
    // `p-4` and `bg-primary` are catalog classes; here they are the project's authored class names.
    const compiler = await programCompiler([], ".p-4 { padding: 1rem; }");
    expect(compiled(compiler, ["p-4", "bg-primary"])).toMatchObject({ classes: [], entries: [] });
  });

  test("a prebuilt catalog epoch compiles a class without composing the catalog", async () => {
    // Compiler-boundary fixture: rebind a normalized import to the catalog specifier.
    const normalized = await normalizeProjectModules(
      [
        {
          path: "app.tsx",
          source: 'import { Button } from "./button"; export const App = () => <Button />;',
        },
        { path: "button.tsx", source: "export const Button = () => <button />;" },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const compiler = await programCompiler(
      normalized.files.map((file) => ({
        ...file,
        imports: file.imports.map((binding) =>
          binding.specifier === "./button.tsx"
            ? { ...binding, specifier: "karst/catalog" }
            : binding,
        ),
      })),
    );
    const result = compiled(compiler, ["m-13"]);
    expect(result.entries.map((entry) => entry.class)).toEqual(["m-13"]);
    expect(result.support.map((entry) => entry.css)).toEqual([
      "@layer theme{:root,:host{--spacing:.25rem}}",
    ]);
  });
});
