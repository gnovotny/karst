import { __unstable__loadDesignSystem, compile } from "tailwindcss";
import { describe, expect, test } from "vitest";
import postcss from "postcss";
import { normalizeProjectModules } from "@karst/nf-transform";
import {
  loadStyleDesignSystem,
  styleRuleKeys,
  type StyleDesignSystem,
} from "../src/tailwind-style-order.js";
import { compareStyleRuleKeys, type StyleRuleKey } from "../src/style-rule-key.js";
import {
  composePrebuiltStyleRules,
  markGeneratedUtilitySource,
  markGeneratedUtilityOwners,
  normalizeStyleRules,
} from "../src/style-rule-normalization.js";
import { virtualTailwindLoadStylesheet } from "./support/virtual-tailwind-loader";
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value.js";
import { createProgramStyleCompiler } from "../src/program-style-compiler.js";
import {
  buildColdStyleCorpus,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "../src/cold-style-runtime.js";
import { styleEpochForCorpus } from "../src/cold-style-provider.js";
import { styleCompileNativeAuthority } from "./native-fixture.js";
import { optimizeCss } from "../src/optimizer.js";
import {
  catalogCustomizationWarnings,
  catalogRuleOrderWarnings,
} from "../src/catalog-style-customization.js";
import { isCatalogThemeCss } from "../src/catalog-theme.js";
import { STARTER_APP_CSS, STOCK_PACKAGE_CSS } from "./catalog-theme-fixture.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
const source =
  '@import "tailwindcss" source(none); @theme { --breakpoint-phone: 37.5rem; --breakpoint-tablet: 70rem; }';
const options = virtualTailwindLoadStylesheet();
const extras = [
  "flex",
  "hidden",
  "w-13",
  "md:w-auto",
  "p-7",
  "px-4",
  "hover:!flex",
  "group-hover:flex",
  "peer-checked:flex",
  "not-hover:flex",
  "aria-expanded:flex",
  "data-[state=open]:flex",
  "[&>p]:flex",
  "[&>a]:hidden",
  "md:hover:flex",
  "phone:flex",
  "min-[55rem]:flex",
  "max-tablet:flex",
  "@md:flex",
  "@min-[33rem]:flex",
  "@max-lg:flex",
  "!flex",
  "[padding:19px]",
  "w-[2px]",
];

describe("stable Tailwind rule ordering", () => {
  test("keys from separate parse states and instances match a single stock candidate sort", async () => {
    const sheet = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet;
    const sortSource = `${sheet.compileCss}\n@theme { --breakpoint-phone: 37.5rem; --breakpoint-tablet: 70rem; }`;
    const sortOptions = virtualTailwindLoadStylesheet(STOCK_PACKAGE_CSS);
    const oracle = await __unstable__loadDesignSystem(sortSource, sortOptions);
    const candidates = [
      ...new Set([...CATALOG_CANDIDATE_STYLE_CONTRACT.candidates, ...extras]),
    ].filter((name) => oracle.candidatesToCss([name])[0] != null);
    const expected = oracle
      .getClassOrder(candidates)
      .filter((row) => row[1] !== null)
      .sort((a, b) => Number(a[1]! - b[1]!))
      .map((row) => row[0]);
    const left = await loadStyleDesignSystem(sortSource, sortOptions);
    const right = await loadStyleDesignSystem(sortSource, sortOptions);
    // Advance each instance's parse state differently; the adapter type hides parseCandidate.
    const parse = (ds: StyleDesignSystem, name: string) =>
      (ds as unknown as { parseCandidate(name: string): unknown }).parseCandidate(name);
    parse(left, "md:flex");
    parse(right, "[&>z]:flex");
    parse(right, "@max-xl:hidden");
    parse(right, "hover:focus:flex");
    const keys = new Map([
      ...styleRuleKeys(
        left,
        candidates.filter((_, i) => i % 2 === 0),
      ),
      ...styleRuleKeys(
        right,
        candidates.filter((_, i) => i % 2 === 1),
      ),
    ]);
    const actual = [...keys].sort((a, b) => compareStyleRuleKeys(a[1], b[1])).map((row) => row[0]);
    expect(actual).toEqual(expected);
    expect(styleRuleKeys(left, ["md:flex"]).get("md:flex")).toEqual(
      styleRuleKeys(right, ["md:flex"]).get("md:flex"),
    );
    expect(JSON.parse(JSON.stringify([...keys.values()])).sort(compareStyleRuleKeys)).toEqual(
      [...keys.values()].sort(compareStyleRuleKeys),
    );
  });
  test("normalized catalog utilities each carry one generated key and support stays intact", async () => {
    const sheet = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet;
    const ds = await loadStyleDesignSystem(
      STARTER_APP_CSS,
      virtualTailwindLoadStylesheet(STOCK_PACKAGE_CSS),
    );
    const keys = styleRuleKeys(ds, CATALOG_CANDIDATE_STYLE_CONTRACT.candidates);
    // Inspect the generated physical order before normalization has a chance to sort it.
    expect(catalogRuleOrderWarnings(sheet.utilityOrder, keys)).toEqual([]);
    const normalized = normalizeStyleRules(sheet.css, keys);
    expect(normalized.entries.length).toBeGreaterThan(700);
    // In order, normalization keeps the stylesheet's rule order: the contract's utility order is it.
    expect(
      normalized.rules
        .map((rule) => rule.class)
        .filter((name, i, all) => i === 0 || all[i - 1] !== name),
    ).toEqual(sheet.utilityOrder);
    expect(
      normalized.entries.every(
        (entry, i) =>
          i === 0 || compareStyleRuleKeys(normalized.entries[i - 1]!.key, entry.key) <= 0,
      ),
    ).toBe(true);
    expect(normalized.css).toContain("@property --tw-shadow");
    expect(normalized.css).toContain("@keyframes");
    const root = postcss.parse(normalized.css);
    const utilities = root.nodes.filter(
      (node) => node.type === "atrule" && node.name === "layer" && node.params === "utilities",
    );
    expect(utilities).toHaveLength(1);
    expect(normalized.rules.map((row) => row.cssRuleIndex)).toEqual(
      normalized.entries.map((_, i) => i),
    );
  });
  test("splits optimized media and selector groups and keeps authored rules after generated utilities", async () => {
    const ds = await loadStyleDesignSystem(source, options);
    const css =
      "@layer utilities{.flex,.hidden{display:block}@media(width>=48rem){.md\\:w-auto{width:auto}.md\\:hidden{display:none}}.authored{padding:11px}}";
    const result = normalizeStyleRules(
      css,
      styleRuleKeys(ds, ["flex", "hidden", "md:w-auto", "md:hidden"]),
    );
    expect(result.entries).toHaveLength(4);
    expect(result.entries.every((entry) => postcss.parse(entry.css).nodes.length === 1)).toBe(true);
    expect(result.css.indexOf(".authored")).toBeGreaterThan(result.css.indexOf("md\\:w-auto"));
  });
  test("preserves authored same-name overrides on both sides of the generated placeholder", async () => {
    const input =
      '@import "tailwindcss/theme.css"; @layer utilities { .p-7 { padding: 1px } @tailwind utilities; .p-7 { padding-left: 2px } }';
    const ds = await loadStyleDesignSystem(input, options);
    const compiler = await compile(markGeneratedUtilitySource(input), options);
    const native = styleCompileNativeAuthority();
    const optimized = optimizeCss({
      css: compiler.build(["p-7"]),
      compile: {
        toolchain: { lightningcssVersion: "1.32.0" },
        optimizerPreset: "lightning-two-pass-v1",
        selectedNative: native,
      },
      expectedNative: native,
    });
    if (!optimized.ok) throw new Error(JSON.stringify(optimized));
    const normalized = normalizeStyleRules(optimized.css, styleRuleKeys(ds, ["p-7"]), {
      generated: "marked",
    });
    expect(normalized.entries).toHaveLength(1);
    expect(normalized.rules[0]!.cssRuleIndex).toBe(1);
    const utility = postcss
      .parse(normalized.css)
      .nodes.find((node) => node.type === "atrule" && node.params === "utilities");
    if (utility?.type !== "atrule") throw new Error("missing utilities");
    const rules = utility.nodes!.filter((node) => node.type === "rule");
    expect(rules.map((node) => node.toString())).toEqual([
      ".p-7{padding:1px}",
      ".p-7{padding:calc(var(--spacing) * 7)}",
      ".p-7{padding-left:2px}",
    ]);
    const repeated = normalizeStyleRules(normalized.css, styleRuleKeys(ds, ["p-7"]), {
      generated: "marked",
    });
    expect(repeated.rules).toEqual(normalized.rules);
  });
  test("prebuilt composition keeps the project authored prefix before the merged generated rules", async () => {
    const input =
      '@import "tailwindcss/theme.css"; @layer utilities { .p-7 { padding: 1px } @tailwind utilities; .p-7 { padding-left: 2px } }';
    const ds = await loadStyleDesignSystem(input, options);
    const keys = styleRuleKeys(ds, ["p-7", "px-4"]);
    const native = styleCompileNativeAuthority();
    const optimize = (css: string) => {
      const optimized = optimizeCss({
        css,
        compile: {
          toolchain: { lightningcssVersion: "1.32.0" },
          optimizerPreset: "lightning-two-pass-v1",
          selectedNative: native,
        },
        expectedNative: native,
      });
      if (!optimized.ok) throw new Error(JSON.stringify(optimized));
      return optimized.css;
    };
    const catalogSource =
      '@import "tailwindcss/theme.css"; @layer utilities { @tailwind utilities; }';
    const catalog = normalizeStyleRules(
      optimize((await compile(markGeneratedUtilitySource(catalogSource), options)).build(["px-4"])),
      keys,
      { generated: "marked" },
    ).css;
    const project = optimize(
      (await compile(markGeneratedUtilitySource(input), options)).build(["p-7"]),
    );
    const composed = composePrebuiltStyleRules(catalog, project, keys);
    const utility = postcss
      .parse(composed.css)
      .nodes.find((node) => node.type === "atrule" && node.params === "utilities");
    if (utility?.type !== "atrule") throw new Error("missing utilities");
    // One stock build: authored prefix, generated p-7 then px-4 (shorthand first), authored suffix.
    expect(
      utility.nodes!.filter((node) => node.type === "rule").map((node) => node.toString()),
    ).toEqual([
      ".p-7{padding:1px}",
      ".p-7{padding:calc(var(--spacing) * 7)}",
      ".px-4{padding-inline:calc(var(--spacing) * 4)}",
      ".p-7{padding-left:2px}",
    ]);
    expect(composed.utilityInsertionIndex).toBe(1);
    expect(composed.rules.map((row) => [row.class, row.cssRuleIndex])).toEqual([
      ["p-7", 1],
      ["px-4", 2],
    ]);
    expect(normalizeStyleRules(composed.css, keys, { generated: "marked" }).rules).toEqual(
      composed.rules,
    );
  });
  test("prebuilt composition reuses the catalog's split and equals normalizing the concatenation", async () => {
    const sheet = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet;
    const ds = await loadStyleDesignSystem(
      STARTER_APP_CSS,
      virtualTailwindLoadStylesheet(STOCK_PACKAGE_CSS),
    );
    const keys = styleRuleKeys(ds, [...CATALOG_CANDIDATE_STYLE_CONTRACT.candidates, "w-13"]);
    // Authored rules around a generated block whose rows interleave with the catalog's by key.
    const project =
      "@layer utilities{.local{color:red}@supports (--host-generated-utilities:1){:root{--host-generated-utilities-slot:0}.flex{display:flex}.w-13{width:calc(var(--spacing)*13)}}.after{color:blue}}";
    const concatenated = (catalog: string, keys: ReadonlyMap<string, StyleRuleKey>) =>
      normalizeStyleRules(`${catalog}\n${project}`, keys, { generated: "marked" });
    const expected = concatenated(sheet.css, keys);
    expect(expected.rules.some((row) => row.class === "w-13")).toBe(true);
    // A composition from the kept split names the project part it appended.
    const split = (catalog: string, project: string, keys: ReadonlyMap<string, StyleRuleKey>) => {
      const { projectPart, ...rules } = composePrebuiltStyleRules(catalog, project, keys);
      expect(projectPart).toBeDefined();
      return rules;
    };
    expect(split(sheet.css, project, keys)).toEqual(expected);
    // A second composition clones the kept split; another project recomputes only its side.
    expect(split(sheet.css, project, keys)).toEqual(expected);
    expect(split(sheet.css, "", keys)).toEqual(
      normalizeStyleRules(`${sheet.css}\n`, keys, { generated: "marked" }),
    );
    // A key membership the catalog's split read changes: the split is redone, and refuses as the
    // concatenation does; restoring the key restores the composition.
    const owner = expected.entries[0]!.class;
    const withoutOwner = new Map([...keys].filter(([name]) => name !== owner));
    expect(() => concatenated(sheet.css, withoutOwner)).toThrow("KST_STYLE_COMPILER_PIN_MISMATCH");
    expect(() => composePrebuiltStyleRules(sheet.css, project, withoutOwner)).toThrow(
      "KST_STYLE_COMPILER_PIN_MISMATCH: generated rule owner is unavailable",
    );
    expect(split(sheet.css, project, keys)).toEqual(expected);
    // A catalog that does not end by closing a block composes over the concatenation itself.
    expect(composePrebuiltStyleRules(`${sheet.css}\n`, project, keys)).toEqual(
      concatenated(`${sheet.css}\n`, keys),
    );
  });
  test("prebuilt composition removes only repeated registrations, never a repeated cascaded rule", () => {
    const property = '@property --tw-x{syntax:"*";inherits:false}';
    const keyframes = "@keyframes spin{to{transform:rotate(360deg)}}";
    const catalog = `${property}${keyframes}:root{--primary:black}.dark{--primary:white}`;
    // A pasted theme with `:root` edited and `.dark` unchanged: dropping the project `.dark` would
    // let the project `:root` win over the catalog's earlier `.dark` on a dark page.
    const project = `${property}${keyframes}:root{--primary:red}.dark{--primary:white}`;
    const composed = postcss.parse(composePrebuiltStyleRules(catalog, project, new Map()).css);
    expect(composed.nodes.map((node) => node.toString())).toEqual([
      property,
      keyframes,
      ":root{--primary:black}",
      ".dark{--primary:white}",
      ":root{--primary:red}",
      ".dark{--primary:white}",
    ]);
  });
  test("marks directives without rewriting authored strings or comments", () => {
    const source =
      '.note:before{content:"@tailwind utilities;"} /* @tailwind utilities; */ @tailwind utilities;';
    const marked = markGeneratedUtilitySource(source);
    expect(marked).toContain('content:"@tailwind utilities;"');
    expect(marked).toContain("/* @tailwind utilities; */");
    expect(marked.match(/@supports/gu)).toHaveLength(1);
  });
  test("retains an empty generated slot before or after authored rules through reindexing", async () => {
    for (const before of [true, false]) {
      const authored = ".foo { color: red }";
      const source = `@import "tailwindcss/theme.css"; @utility foo { color: blue } @layer utilities { ${before ? authored : ""} @tailwind utilities; ${before ? "" : authored} }`;
      const ds = await loadStyleDesignSystem(source, options);
      const keys = styleRuleKeys(ds, ["foo"]);
      const compiler = await compile(markGeneratedUtilitySource(source), options);
      const native = styleCompileNativeAuthority();
      const optimized = optimizeCss({
        css: markGeneratedUtilityOwners(compiler.build([]), keys),
        compile: {
          toolchain: { lightningcssVersion: "1.32.0" },
          optimizerPreset: "lightning-two-pass-v1",
          selectedNative: native,
        },
        expectedNative: native,
      });
      if (!optimized.ok) throw new Error(JSON.stringify(optimized));
      const normalized = normalizeStyleRules(optimized.css, keys, { generated: "marked" });
      expect(normalized.rules).toEqual([]);
      expect(normalized.utilityInsertionIndex).toBe(before ? 1 : 0);
      expect(normalized.css).not.toContain("--host-generated-utilities-slot:");
      expect(
        normalizeStyleRules(normalized.css, keys, { generated: "marked" }).utilityInsertionIndex,
      ).toBe(normalized.utilityInsertionIndex);
    }
  });
  test("retains arbitrary and custom variant ownership through optimization and reindexing", async () => {
    const source =
      '@import "tailwindcss/theme.css"; @custom-variant x (& .bg-red-500); @layer utilities { @tailwind utilities; }';
    const candidates = [
      "flex",
      "bg-red-500",
      "sr-only",
      "[&>.sr-only]:w-auto",
      "[&_.flex]:bg-red-500",
      "[.flex_&]:bg-red-500",
      "x:p-2",
    ];
    const ds = await loadStyleDesignSystem(source, options);
    const keys = styleRuleKeys(ds, candidates);
    const compiler = await compile(markGeneratedUtilitySource(source), options);
    const native = styleCompileNativeAuthority();
    const optimized = optimizeCss({
      css: markGeneratedUtilityOwners(compiler.build(candidates), keys),
      compile: {
        toolchain: { lightningcssVersion: "1.32.0" },
        optimizerPreset: "lightning-two-pass-v1",
        selectedNative: native,
      },
      expectedNative: native,
    });
    if (!optimized.ok) throw new Error(JSON.stringify(optimized));
    const result = normalizeStyleRules(optimized.css, keys, { generated: "marked" });
    expect(result.entries.map((entry) => entry.class).sort()).toEqual([...candidates].sort());
    expect(
      catalogRuleOrderWarnings(
        result.rules.map((rule) => rule.class),
        keys,
      ),
    ).toEqual([]);
    expect(normalizeStyleRules(result.css, keys, { generated: "marked" }).rules).toEqual(
      result.rules,
    );
  });
  test("warns only for customizations prebuilt CSS cannot follow", () => {
    const warning = catalogCustomizationWarnings(
      [
        "@theme { --breakpoint-md:70rem; } @utility container {width:80%} @custom-variant hover (&:focus);",
      ],
      ["container", "hover:flex"],
    );
    expect(warning[0]).toMatchObject({
      code: "KST_PREBUILT_CATALOG_CSS_STALE",
      repair: { id: "set-catalog-css-compiled" },
    });
    expect(
      catalogCustomizationWarnings(["@theme { --color-primary:red; --spacing:0.3rem; }"], ["flex"]),
    ).toEqual([]);
  });
  test("A06 project variant definitions warn when they reach a catalog variant; the catalog theme is skipped by identity", () => {
    const catalog = CATALOG_CANDIDATE_STYLE_CONTRACT.candidates;
    const theme = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.theme.css;
    const reasons = (css: string) =>
      catalogCustomizationWarnings([css], catalog).flatMap(
        (row) => row.repair.params.reasons as string[],
      );
    expect(catalog).toEqual(expect.arrayContaining(["dark:bg-destructive/17", "hover:bg-accent"]));
    // The starter App.css only imports. The theme it imports defines `dark` for the catalog build;
    // callers recognize it by graph identity (formatting-insensitive) and pass only project CSS.
    expect(catalogCustomizationWarnings([STARTER_APP_CSS], catalog)).toEqual([]);
    expect(isCatalogThemeCss(theme, CATALOG_CANDIDATE_STYLE_CONTRACT)).toBe(true);
    expect(
      isCatalogThemeCss(theme.replaceAll("\n\n", "\n"), CATALOG_CANDIDATE_STYLE_CONTRACT),
    ).toBe(true);
    expect(
      isCatalogThemeCss(
        theme.replace("--radius: 0.5rem;", "--radius: 1rem;"),
        CATALOG_CANDIDATE_STYLE_CONTRACT,
      ),
    ).toBe(false);
    // Read as project CSS, the theme's `dark` and its `h-svh`/`min-h-svh` (Sidebar's classes) would
    // warn; recognized by identity, it does not.
    expect(reasons(theme)).toEqual(["catalog-utility", "custom-variant"]);
    // Definitions: @custom-variant, body-less root @variant, and root @variant with @slot.
    expect(reasons("@custom-variant dark (&:where(.night, .night *));")).toEqual([
      "custom-variant",
    ]);
    expect(reasons("@variant dark (&:where(.night *));")).toEqual(["custom-variant"]);
    expect(reasons("@variant hover { &:focus { @slot; } }")).toEqual(["custom-variant"]);
    expect(reasons("@custom-variant group-hover (&:is(.g:focus *));")).toEqual(["custom-variant"]);
    // A new variant no catalog class can resolve through does not change catalog CSS.
    expect(reasons("@custom-variant pointer-fine (@media (pointer: fine));")).toEqual([]);
    // Applying a variant inside a rule defines nothing.
    expect(
      reasons(".card { @variant hover { color: red; } } @variant dark { .x { color: red; } }"),
    ).toEqual([]);
  });
  test("A06 @utility matches a catalog class only through a Tailwind dash-boundary root", () => {
    const catalog = CATALOG_CANDIDATE_STYLE_CONTRACT.candidates;
    const reasons = (css: string) =>
      catalogCustomizationWarnings([css], catalog).flatMap(
        (row) => row.repair.params.reasons as string[],
      );
    expect(catalog).toEqual(expect.arrayContaining(["bg-background", "-translate-x-1/2"]));
    expect(reasons("@utility b { color: red; }")).toEqual([]);
    expect(reasons("@utility b-* { color: --value(integer); }")).toEqual([]);
    expect(reasons("@utility bg-* { color: --value(--color-*); }")).toEqual(["catalog-utility"]);
    expect(reasons("@utility -translate-x-* { translate: --value(integer); }")).toEqual([
      "catalog-utility",
    ]);
    expect(reasons("@utility tab-4 { tab-size: 4; }")).toEqual([]);
    expect(
      catalogCustomizationWarnings(
        ["@utility rotate-* { rotate: 1deg; }"],
        ["md:hover:!rotate-[calc(1deg:2)]"],
      ),
    ).toHaveLength(1);
    // Breakpoint keys outside @theme are ordinary custom properties.
    expect(reasons(":root { --breakpoint-md: 70rem; }")).toEqual([]);
  });
  test("warns when the physical catalog rules invert the epoch comparator", async () => {
    const ds = await loadStyleDesignSystem(source, options);
    const keys = styleRuleKeys(ds, ["flex", "md:flex"]);
    expect(catalogRuleOrderWarnings(["flex", "md:flex"], keys)).toEqual([]);
    expect(catalogRuleOrderWarnings(["md:flex", "flex"], keys)).toMatchObject([
      {
        code: "KST_PREBUILT_CATALOG_CSS_STALE",
        repair: { id: "set-catalog-css-compiled", params: { reasons: ["catalog-rule-order"] } },
      },
    ]);
    expect(() => catalogRuleOrderWarnings(["flex", "grid"], keys)).toThrow(
      "KST_STYLE_COMPILER_PIN_MISMATCH",
    );
  });
});

describe("per-epoch program style compilation", () => {
  test("emits inspected isolated rules with epoch support", async () => {
    const normalized = await normalizeProjectModules(
      [
        {
          path: "app.tsx",
          source: 'import "./style.css"; export const App=()=> <div class="flex" />;',
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    );
    const native = styleCompileNativeAuthority();
    const programSource = `${source} @custom-variant x (& .bg-red-500);`;
    const built = await buildColdStyleCorpus({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      sourceFiles: [
        { path: "style.css", kind: "stylesheet", bytes: new TextEncoder().encode(programSource) },
      ],
      selectedCssPaths: ["style.css"],
      modules: normalized.files,
      assets: [],
      candidateDiscovery: "tailwind-scanner",
      provenance: { origin: "session", generationTier: "workspace-author" },
      native,
      admitted: EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
    });
    if (built.kind !== "selected") throw new Error(JSON.stringify(built));
    const compiler = await createProgramStyleCompiler({
      catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
      epochId: styleEpochForCorpus(built.corpus).epochId,
      corpus: built.corpus,
      native,
    });
    const result = compiler.compile(["rotate-12", "shadow-md", "group", "w-13", "md:w-auto"]);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.entries.map((entry) => entry.class)).toEqual(
      expect.arrayContaining(["rotate-12", "shadow-md", "w-13", "md:w-auto"]),
    );
    expect(result.support.some((entry) => entry.css.includes("@property --tw-shadow"))).toBe(true);
    expect(compiler.compile(["rotate-12"], ["rotate-12"])).toMatchObject({
      entries: [],
      support: [],
    });
    expect(compiler.compile(["rotate-12"])).toEqual(compiler.compile(["rotate-12"]));
    compiler.compile(["flex", "bg-red-500"]);
    const descendant = compiler.compile(["[&_.flex]:bg-red-500", "[.flex_&]:bg-red-500", "x:p-2"]);
    if (!descendant.ok) throw new Error(JSON.stringify(descendant));
    expect(descendant.entries.map((entry) => entry.class)).toEqual([
      "[&_.flex]:bg-red-500",
      "[.flex_&]:bg-red-500",
      "x:p-2",
    ]);
    expect(
      descendant.entries.every((entry) =>
        entry.css.includes(entry.class === "x:p-2" ? ".bg-red-500" : ".flex"),
      ),
    ).toBe(true);
    const refused = compiler.compile(["bg-[url(https://external.test/a.png)]"]);
    expect(refused).toMatchObject({
      ok: false,
      diagnostics: [{ code: "KST_FINAL_CSS_EXTERNAL_URL" }],
    });
    const stock = await compile(source, options);
    const raw = stock.build(["flex", "md:w-auto"]);
    const optimized = optimizeCss({
      css: raw,
      compile: {
        toolchain: { lightningcssVersion: "1.32.0" },
        optimizerPreset: "lightning-two-pass-v1",
        selectedNative: native,
      },
      expectedNative: native,
    });
    if (!optimized.ok) throw new Error(JSON.stringify(optimized));
    const index = compiler.index(
      normalizeStyleRules(
        optimized.css,
        styleRuleKeys(await loadStyleDesignSystem(source, options), ["flex", "md:w-auto"]),
      ).css,
    );
    expect(index.rules.map((row) => row.class)).toEqual(["flex", "md:w-auto"]);
    expect(
      compareStyleRuleKeys(
        result.entries.find((entry) => entry.class === "w-13")!.key,
        index.rules[1]!.key,
      ),
    ).toBeLessThan(0);
  });
});
