import { compile } from "tailwindcss";
import { beforeAll, describe, expect, test } from "vitest";
import postcss from "postcss";

import { checkComposedStyleOutputV1 } from "../src/cold-style-runtime-internal.js";
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value.js";
import { inspectFinalCss } from "../src/css-inspect.js";
import { optimizeCss } from "../src/optimizer.js";
import type { StyleRuleKey } from "../src/style-rule-key.js";
import {
  composePrebuiltStyleRules,
  markGeneratedUtilityOwners,
  markGeneratedUtilitySource,
} from "../src/style-rule-normalization.js";
import { loadStyleDesignSystem, styleRuleKeys } from "../src/tailwind-style-order.js";
import { STARTER_APP_CSS, STOCK_PACKAGE_CSS } from "./catalog-theme-fixture.js";
import { styleCompileNativeAuthority } from "./native-fixture.js";
import { virtualTailwindLoadStylesheet } from "./support/virtual-tailwind-loader";

const contract = CATALOG_CANDIDATE_STYLE_CONTRACT;
const catalog = contract.stylesheet.css;
const compileInputId = `sci2_b3:${"a".repeat(32)}` as const;
const otherRoute = `/__karst/style/sci2_b3:${"b".repeat(32)}/${"c".repeat(32)}`;
const trust = [
  { logicalPath: "@karst/catalog/full.css", trustClass: "catalog-owned" as const },
  { logicalPath: "src/app.css", trustClass: "open-workspace" as const },
];
const generated = (rows: string) =>
  `@layer utilities{.local{color:red}@supports (--host-generated-utilities:1){:root{--host-generated-utilities-slot:0}${rows}}.after{color:blue}}`;
const DATA = "url(data:image/png;base64,AA)";
const EXTERNAL = "url(https://x.test/a.png)";

/** Real pinned Tailwind and Lightning output for `source` and `classes`, as the frozen compiler builds it. */
async function projectOutput(source: string, classes: readonly string[]) {
  const loader = virtualTailwindLoadStylesheet(STOCK_PACKAGE_CSS);
  const options = {
    ...loader,
    async loadStylesheet(id: string, base: string) {
      const loaded = await loader.loadStylesheet(id, base);
      return id === "tailwindcss"
        ? { ...loaded, content: markGeneratedUtilitySource(loaded.content) }
        : loaded;
    },
  };
  const ds = await loadStyleDesignSystem(source, options);
  const keys = styleRuleKeys(ds, [...contract.candidates, ...classes]);
  const native = styleCompileNativeAuthority();
  const optimized = optimizeCss({
    css: markGeneratedUtilityOwners((await compile(source, options)).build([...classes]), keys),
    compile: {
      toolchain: { lightningcssVersion: "1.32.0" },
      optimizerPreset: "lightning-two-pass-v1",
      selectedNative: native,
    },
    expectedNative: native,
  });
  if (!optimized.ok) throw new Error(JSON.stringify(optimized));
  return { css: optimized.css, keys };
}

/** The split check and the whole-output check of one composition. */
function checks(project: string, keys: ReadonlyMap<string, StyleRuleKey>) {
  const composed = composePrebuiltStyleRules(catalog, project, keys);
  const input = { css: composed.css, compileInputId, trust };
  return {
    composed,
    split: checkComposedStyleOutputV1({ ...input, projectPart: composed.projectPart }),
    whole: checkComposedStyleOutputV1({ ...input, projectPart: undefined }),
  };
}

/** Every at-rule (name and params) and declaration (property, value, importance) of `css`. */
function items(css: string): Set<string> {
  const out = new Set<string>();
  const root = postcss.parse(css);
  root.walkAtRules((rule) => {
    out.add(`@${rule.name} ${rule.params}`);
  });
  root.walkDecls((decl) => {
    out.add(`${decl.prop}:${decl.value}${decl.important ? "!" : ""}`);
  });
  return out;
}

const AUTHORED = `
.hero { background-image: linear-gradient(red, blue); }
@media (width >= 40rem) { .hero, .banner { padding: 3px; } }
@supports (display: grid) { .grid-x { display: grid; } }
@property --hero-x { syntax: "<length>"; inherits: false; initial-value: 0px; }
@keyframes hero-in { from { opacity: 0; } to { opacity: 1; } }
@layer components { .card { border: 1px solid var(--border); } }
`;
const CLASSES = ["w-13", "p-[101px]", "md:w-auto", "hover:p-[7px]", "dark:p-3", "[padding:19px]"];

describe("final CSS check of a prebuilt composition", () => {
  let keys: ReadonlyMap<string, StyleRuleKey>;
  beforeAll(async () => {
    const ds = await loadStyleDesignSystem(
      STARTER_APP_CSS,
      virtualTailwindLoadStylesheet(STOCK_PACKAGE_CSS),
    );
    keys = styleRuleKeys(ds, [...contract.candidates, "w-13", "md:w-auto"]);
  });

  test("the catalog stylesheet passes inspection and holds no style route", () => {
    expect(inspectFinalCss({ css: catalog, trust })).toEqual({ ok: true });
    expect(catalog).not.toContain("/__karst/style/");
  });

  test("copies every at-rule and declaration of real Tailwind and Lightning output verbatim", async () => {
    const project = await projectOutput(`${STARTER_APP_CSS}${AUTHORED}`, CLASSES);
    const { composed, split, whole } = checks(project.css, project.keys);
    expect(composed.projectPart).toBeDefined();
    const parts = new Set([...items(catalog), ...items(composed.projectPart!)]);
    const outside = [...items(composed.css)].filter((item) => !parts.has(item));
    expect(outside).toEqual([]);
    // The project's generated rows and authored rules are all in the final CSS.
    expect(composed.css).toContain("padding:101px");
    expect(composed.css).toContain("@keyframes hero-in");
    expect(split).toBeUndefined();
    expect(whole).toBeUndefined();
  });

  test("real Tailwind output with a refused URL refuses with the whole output's diagnostics", async () => {
    for (const [source, classes] of [
      [`${STARTER_APP_CSS}.hero{background:${EXTERNAL}}`, ["w-13"]],
      [STARTER_APP_CSS, ["bg-[url(https://x.test/a.png)]"]],
      [`${STARTER_APP_CSS}@font-face{font-family:x;src:local(Arial)}`, ["w-13"]],
      [`${STARTER_APP_CSS}.hero{background:${DATA}}`, ["md:w-auto"]],
    ] as const) {
      const project = await projectOutput(source, classes);
      const { composed, split, whole } = checks(project.css, project.keys);
      expect(composed.projectPart, source).toBeDefined();
      expect(whole, source).toBeDefined();
      expect(split, source).toEqual(whole);
    }
  });

  test("split and whole checks agree on verdict and diagnostics for adversarial project parts", () => {
    const route = `/__karst/style/${compileInputId}/${"c".repeat(32)}`;
    const cases: readonly (readonly [project: string, code: string | undefined])[] = [
      [generated(".w-13{width:calc(var(--spacing)*13)}"), undefined],
      [generated(`.w-13{background:${DATA}}`), "KST_STYLE_DATA_URL"],
      [generated(`.w-13{background:url("javascript:void")}`), "KST_FINAL_CSS_EXTERNAL_URL"],
      [generated(`.w-13{background:url(/a.png)}`), "KST_STYLE_ASSET_URL_ESCAPE"],
      [
        generated(`@media (width>=48rem){.md\\:w-auto{background:${EXTERNAL}}}`),
        "KST_FINAL_CSS_EXTERNAL_URL",
      ],
      [generated(`.w-13,.local{background:${DATA}}`), "KST_STYLE_DATA_URL"],
      [
        `@layer utilities{.pre{background:${EXTERNAL}}${generated("")}}`,
        "KST_FINAL_CSS_EXTERNAL_URL",
      ],
      [`${generated("")}.post{background:url(/a.png)}`, "KST_STYLE_ASSET_URL_ESCAPE"],
      [`@supports (background:${EXTERNAL}){.a{color:red}}`, "KST_FINAL_CSS_EXTERNAL_URL"],
      [`@media screen{.a{background:${DATA}}}`, "KST_STYLE_DATA_URL"],
      [".a{\\62 ehavior:url(x.htc)}", "KST_STYLE_EXECUTABLE_CSS"],
      [".a{width:expression(alert(1))}", "KST_STYLE_EXECUTABLE_CSS"],
      [".a{background:u/**/rl(https://x.test/a.png)}", undefined],
      ["@font-face{font-family:x;src:local(Arial)}", "KST_STYLE_LOCAL_FONT"],
      ['@import "./x.css";', "KST_FINAL_CSS_UNRESOLVED_IMPORT"],
      ['.a{color:red}@import url("./x.css");', "KST_FINAL_CSS_UNRESOLVED_IMPORT"],
      ['@import "./x.css" layer(a);.a{color:red}', "KST_FINAL_CSS_UNRESOLVED_IMPORT"],
      ['@config "./tailwind.config.js";', "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED"],
      ['@plugin "./p.js";', "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED"],
      ["@foo{.a{color:red}}", undefined],
      [`@foo ${EXTERNAL};`, "KST_FINAL_CSS_EXTERNAL_URL"],
      ['@property --tw-x{syntax:"*";inherits:false}', undefined],
      [`@property --tw-x{syntax:"*";inherits:false;initial-value:${DATA}}`, "KST_STYLE_DATA_URL"],
      ["@layer theme{:root,:host{--color-red-500:red}}", undefined],
      [`@layer theme{:root,:host{--hero:${EXTERNAL}}}`, "KST_FINAL_CSS_EXTERNAL_URL"],
      [`.a{--x:${DATA}}`, "KST_STYLE_DATA_URL"],
      [`.a{background:url(${route})}`, undefined],
      [`.a{background:url(${otherRoute})}`, "KST_STYLE_TRANSFER_INVARIANT_BROKEN"],
      [".a{*zoom:1;color:red}", undefined],
      // Two faults whose first diagnostic differs between the parts and the composition: the
      // composition moves the utilities layer before the project's unlayered rule.
      [
        `.z{background:${DATA}}${generated(`.w-13{background:${EXTERNAL}}`)}`,
        "KST_FINAL_CSS_EXTERNAL_URL",
      ],
    ];
    for (const [project, code] of cases) {
      const { composed, split, whole } = checks(project, keys);
      expect(composed.projectPart, project).toBeDefined();
      expect(whole?.diagnostics[0].code, project).toBe(code);
      expect(split, project).toEqual(whole);
    }
    // The reorder case: the project part alone reports another first diagnostic.
    const reorder = checks(
      `.z{background:${DATA}}${generated(`.w-13{background:${EXTERNAL}}`)}`,
      keys,
    );
    expect(
      checkComposedStyleOutputV1({
        css: reorder.composed.projectPart!,
        projectPart: undefined,
        compileInputId,
        trust,
      })?.diagnostics[0].code,
    ).toBe("KST_STYLE_DATA_URL");
  });

  test("a composition over the concatenation is checked whole", () => {
    for (const [project, code] of [
      [`;.a{background:${DATA}}`, "KST_STYLE_DATA_URL"],
      [";.a{color:red}", undefined],
    ] as const) {
      const { composed, split, whole } = checks(project, keys);
      expect(composed.projectPart).toBeUndefined();
      expect(whole?.diagnostics[0].code).toBe(code);
      expect(split).toEqual(whole);
    }
  });
});
