import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { hashCanonicalId } from "@karst/crypto";
import {
  type CandidateDiscoveryMode,
  type StyleDependencyEdge,
  type StyleDependencySource,
  type StyleInputTrustClass,
  type StyleResolutionKind,
} from "@karst/nf-transform";
import { describe, expect, test, vi } from "vitest";

import { INTERNAL_CSS_ENTRY_PATH } from "../src/index";
import { compileFrozenForTest, type FrozenCompileInput } from "./frozen-compile-fixture";
import { TAILWIND_COMPILES } from "./tailwind-compile-observer";
import { inspectFinalCss } from "../src/css-inspect";
import { classifyOracleDifference, normalizeSemanticCss } from "../src/oracle";
import { resolveCssGraph, type ResolverResult, type ResolverUserDiagnostic } from "../src/resolver";
import { CSS_ENTRY_ACCEPTANCE_MANIFEST } from "./support/acceptance-manifest";

// Observe what the production frozen compiler hands pinned Tailwind (no loader beyond the closure).
vi.mock("tailwindcss", async (importOriginal) =>
  (await import("./tailwind-compile-observer")).observeTailwindCompile(
    await importOriginal<typeof import("tailwindcss")>(),
  ),
);

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const utf8 = new TextEncoder();
const utf8Text = new TextDecoder();
const PLANTED_JS = `throw new Error("executed-js");\nprocess.exit(99);\n`;

function contentIdOf(bytes: Uint8Array): `b3:${string}` {
  return hashCanonicalId("b3:", bytes);
}

function cssSource(
  logicalPath: string,
  css: string,
  extra: Partial<Pick<StyleDependencySource, "kind" | "trustClass" | "resolutionKind">> = {},
): { readonly source: StyleDependencySource; readonly bytes: Uint8Array } {
  const bytes = utf8.encode(css);
  return {
    bytes,
    source: {
      logicalPath,
      contentId: contentIdOf(bytes),
      byteLength: bytes.byteLength,
      kind: extra.kind ?? "css",
      trustClass: extra.trustClass ?? "open-workspace",
      resolutionKind: extra.resolutionKind ?? "project-relative",
    },
  };
}

function edge(
  importer: string,
  logicalPath: string,
  resolutionKind: StyleResolutionKind = "project-relative",
): StyleDependencyEdge {
  return { importer, logicalPath, resolutionKind };
}

function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("./") ||
    specifier.startsWith("../")
  );
}

function dirname(logicalPath: string): string {
  const index = logicalPath.lastIndexOf("/");
  return index === -1 ? "" : logicalPath.slice(0, index);
}

function joinRelative(importer: string, specifier: string): string | undefined {
  const base = dirname(importer);
  const parts = base === "" ? [] : base.split("/");
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join("/");
  return joined === "" ? undefined : joined;
}

const VIRTUAL_SPECIFIERS = new Set([
  "tailwindcss",
  "tailwindcss/theme.css",
  "tailwindcss/preflight.css",
  "tailwindcss/utilities.css",
]);

function extractSpecifiers(css: string): readonly string[] {
  const specifiers: string[] = [];
  const pattern = /@(?:import|reference)\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css))) {
    specifiers.push(match[1] ?? match[2] ?? "");
  }
  return specifiers;
}

function deriveEdges(
  files: Record<string, string>,
  extras: readonly { readonly source: StyleDependencySource; readonly bytes: Uint8Array }[],
): StyleDependencyEdge[] {
  const known = new Set<string>([
    ...Object.keys(files),
    ...extras.map((extra) => extra.source.logicalPath),
  ]);
  const extraCss = extras
    .filter((extra) => extra.source.kind === "css")
    .map((extra) => [extra.source.logicalPath, new TextDecoder().decode(extra.bytes)] as const);
  const documents: Record<string, string> = { ...files };
  for (const [logicalPath, css] of extraCss) documents[logicalPath] = css;
  const edges: StyleDependencyEdge[] = [];
  const seen = new Set<string>();
  const add = (importer: string, logicalPath: string, resolutionKind: StyleResolutionKind) => {
    const key = `${importer}\0${logicalPath}\0${resolutionKind}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push(edge(importer, logicalPath, resolutionKind));
  };
  for (const [importer, css] of Object.entries(documents)) {
    for (const specifier of extractSpecifiers(css)) {
      if (VIRTUAL_SPECIFIERS.has(specifier)) continue;
      if (isRelativeSpecifier(specifier)) {
        const joined = joinRelative(importer, specifier);
        if (joined === undefined || !known.has(joined)) continue;
        add(importer, joined, "project-relative");
        continue;
      }
      const extra = extras.find((item) => item.source.logicalPath === specifier);
      if (extra === undefined) continue;
      add(importer, specifier, extra.source.resolutionKind);
    }
  }
  return edges;
}

function snapshot(
  files: Record<string, string>,
  extras: readonly { readonly source: StyleDependencySource; readonly bytes: Uint8Array }[] = [],
  candidateDiscovery: CandidateDiscoveryMode = "nf",
): FrozenCompileInput {
  const rootedFiles = Object.hasOwn(files, INTERNAL_CSS_ENTRY_PATH)
    ? files
    : {
        [INTERNAL_CSS_ENTRY_PATH]: '@import "../../style.css";\n',
        ...files,
      };
  const sources: StyleDependencySource[] = [];
  const bytes: Record<string, Uint8Array> = {};
  for (const [logicalPath, css] of Object.entries(rootedFiles)) {
    const item = cssSource(logicalPath, css);
    sources.push(item.source);
    bytes[logicalPath] = item.bytes;
  }
  for (const extra of extras) {
    sources.push(extra.source);
    bytes[extra.source.logicalPath] = extra.bytes;
  }
  return {
    sources,
    bytes,
    edges: deriveEdges(rootedFiles, extras),
    candidateDiscovery,
  };
}

function expectCode<T>(result: ResolverResult<T>, code: string): ResolverUserDiagnostic {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected refusal");
  const diagnostic = result.diagnostics[0];
  expect(diagnostic?.code).toBe(code);
  expect(diagnostic).toMatchObject({ fault: "user", primarySite: expect.any(Object) });
  return diagnostic as ResolverUserDiagnostic;
}

function utf8Slice(source: string, span: { readonly start: number; readonly end: number }): string {
  return utf8Text.decode(utf8.encode(source).subarray(span.start, span.end));
}

function spanOf(diagnostic: {
  readonly repair?: { readonly params?: Readonly<Record<string, unknown>> };
}): {
  readonly start: number;
  readonly end: number;
} {
  const span = diagnostic.repair?.params?.span as
    | { readonly start: number; readonly end: number }
    | undefined;
  expect(span).toEqual(
    expect.objectContaining({ start: expect.any(Number), end: expect.any(Number) }),
  );
  expect(span!.end).toBeGreaterThan(span!.start);
  return span!;
}

/** Run `compile` and require that it never reached pinned Tailwind (refused before any load). */
async function refusedBeforeTailwind<T>(compile: () => Promise<T>): Promise<T> {
  const before = TAILWIND_COMPILES.length;
  const result = await compile();
  expect(TAILWIND_COMPILES.length).toBe(before);
  return result;
}

function expectNoJsAuthority(serialized: string): void {
  expect(serialized).not.toContain("executed-js");
  expect(serialized).not.toContain("process.exit");
}

describe("style no-JS closure", () => {
  test("root @config and @plugin refuse before planted JS bytes or poisoned loaders", async () => {
    const planted = cssSource("tailwind.config.js", PLANTED_JS);
    const pluginJs = cssSource("plugin.js", PLANTED_JS);
    const configCss = `@config "./tailwind.config.js";\n@import "./ok.css";\n`;
    const compiled = await refusedBeforeTailwind(() =>
      compileFrozenForTest(
        snapshot(
          {
            "style.css": configCss,
            "ok.css": `.ok { color: green; }\n`,
          },
          [planted],
        ),
      ),
    );
    const diagnostic = expectCode(compiled, "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED");
    expect(diagnostic).toMatchObject({
      fault: "user",
      category: "import-resolution",
      repair: {
        id: "replace-config-with-native-css",
        params: { path: "style.css" },
      },
      primarySite: { path: "style.css" },
      relatedSites: [expect.objectContaining({ path: INTERNAL_CSS_ENTRY_PATH })],
    });
    const slice = utf8Slice(configCss, spanOf(diagnostic));
    expect(slice).toMatch(/@config/i);
    expect(slice).toContain("tailwind.config.js");
    expect(slice).not.toContain("@import");
    expectNoJsAuthority(JSON.stringify(compiled));

    const pluginCss = `@plugin url("./plugin.js");\n@import "./ok.css";\n`;
    const pluginCompiled = await refusedBeforeTailwind(() =>
      compileFrozenForTest(
        snapshot(
          {
            "style.css": pluginCss,
            "ok.css": `.ok { color: green; }\n`,
          },
          [pluginJs],
        ),
      ),
    );
    const pluginHit = expectCode(pluginCompiled, "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED");
    expect(pluginHit.repair).toMatchObject({
      id: "replace-plugin-with-native-css",
      params: { path: "style.css" },
    });
    expect(utf8Slice(pluginCss, spanOf(pluginHit))).toMatch(/@plugin/i);
    expectNoJsAuthority(JSON.stringify(pluginCompiled));
  });

  test("imported nested package catalog reference and virtual hits keep path span and import-chain", () => {
    const evil = `@plugin "nested-plugin";\n@import "./after.css";\n`;
    const nested = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `@import "./evil.css";\n`,
          "evil.css": evil,
          "after.css": `.after { color: red; }\n`,
        }),
      ),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(nested.repair).toMatchObject({
      id: "replace-plugin-with-native-css",
      params: { path: "evil.css" },
    });
    expect(nested.primarySite).toMatchObject({ path: "evil.css" });
    expect(nested.relatedSites).toEqual([
      expect.objectContaining({ path: INTERNAL_CSS_ENTRY_PATH }),
      expect.objectContaining({ path: "style.css" }),
      expect.objectContaining({ path: "base.css" }),
    ]);
    expect(utf8Slice(evil, spanOf(nested))).toContain("@plugin");
    expect(JSON.stringify(nested)).not.toContain("after.css");

    const reference = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": `@reference "./theme.css";\n`,
          "theme.css": `@config "theme.config.js";\n`,
        }),
      ),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(reference.repair).toMatchObject({ params: { path: "theme.css" } });
    expect(reference.relatedSites).toEqual([
      expect.objectContaining({ path: INTERNAL_CSS_ENTRY_PATH }),
      expect.objectContaining({ path: "style.css" }),
    ]);

    const pkg = cssSource("pkg/theme.css", `@plugin "pkg-plugin";\n`, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const packageHit = expectCode(
      resolveCssGraph(snapshot({ "style.css": `@import "pkg/theme.css";\n` }, [pkg])),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(packageHit.repair).toMatchObject({ params: { path: "pkg/theme.css" } });

    const catalog = cssSource("catalog/extra.css", `@config "catalog.config.js";\n`, {
      resolutionKind: "catalog",
      trustClass: "catalog-owned",
    });
    const catalogHit = expectCode(
      resolveCssGraph(snapshot({ "style.css": `@import "catalog/extra.css";\n` }, [catalog])),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(catalogHit.repair).toMatchObject({ params: { path: "catalog/extra.css" } });
  });

  test("case CSS-escape quoted url empty data and file arguments refuse without treating params as specifiers", () => {
    const configCase = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": `@CONFIG "tailwind.config.js";\n@import "./ok.css";\n`,
          "ok.css": `.ok { color: green; }\n`,
        }),
      ),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(configCase.repair).toMatchObject({ params: { path: "style.css" } });

    const escapedConfig = `@c\\6fnfig url("./tailwind.config.js");\n@import "./ok.css";\n`;
    const escaped = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": escapedConfig,
          "ok.css": `.ok { color: green; }\n`,
          "tailwind.config.js": PLANTED_JS,
        }),
      ),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(utf8Slice(escapedConfig, spanOf(escaped))).toMatch(/c\\6fnfig/i);
    expectNoJsAuthority(JSON.stringify(escaped));

    for (const params of [
      '"x"',
      "'x'",
      "x",
      'url("x.js")',
      "url(x.js)",
      "data:text/javascript,alert(1)",
      "file:///etc/passwd",
    ]) {
      const css = `@plugin ${params};\n`;
      const diagnostic = expectCode(
        resolveCssGraph(snapshot({ "style.css": css })),
        "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
      );
      expect(diagnostic.repair).toMatchObject({
        id: "replace-plugin-with-native-css",
        params: { path: "style.css" },
      });
      expect(utf8Slice(css, spanOf(diagnostic))).toMatch(/@plugin/i);
    }
    const empty = resolveCssGraph(snapshot({ "style.css": `@plugin;\n` }));
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect([
        "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
        "KST_STYLESHEET_SYNTAX_INVALID",
        "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      ]).toContain(empty.diagnostics[0]?.code);
    }
  });

  test("comments strings custom properties and class names are not config or plugin matches", () => {
    const css = `/* @config "x.js" */\n/* @plugin y */\n.plugin { content: "@plugin"; --plugin: 1; --config: 2; }\n@import "./ok.css";\n`;
    const result = resolveCssGraph(
      snapshot({
        "style.css": css,
        "ok.css": `.ok { color: green; }\n`,
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected admit");
    expect(result.value.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "ok.css",
      "style.css",
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED|KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED/,
    );
  });

  test("controls BOM charset nesting and first of two directives refuse as coded KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED/KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED", () => {
    const bom = expectCode(
      resolveCssGraph(snapshot({ "style.css": `\uFEFF@config "x.js";\n` })),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(bom.repair).toMatchObject({ id: "replace-config-with-native-css" });

    const charset = expectCode(
      resolveCssGraph(snapshot({ "style.css": `@charset "utf-8";\n@plugin "x";\n` })),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(charset.repair).toMatchObject({ id: "replace-plugin-with-native-css" });

    const control = `@plugin "x\u0000y";\n@import "./ok.css";\n`;
    const controlHit = expectCode(
      resolveCssGraph(snapshot({ "style.css": control, "ok.css": `.ok { color: green; }\n` })),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(utf8Slice(control, spanOf(controlHit))).toMatch(/@plugin/i);
    expect(JSON.stringify(controlHit)).not.toContain("ok.css");

    const nested = [
      `@theme { @plugin "x"; }\n@import "./ok.css";\n`,
      `@media (min-width: 1px) { @config "x.js"; }\n@import "./ok.css";\n`,
      `.card { @plugin "x"; }\n@import "./ok.css";\n`,
    ];
    expectCode(
      resolveCssGraph(snapshot({ "style.css": nested[0]!, "ok.css": `.ok { color: green; }\n` })),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expectCode(
      resolveCssGraph(snapshot({ "style.css": nested[1]!, "ok.css": `.ok { color: green; }\n` })),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expectCode(
      resolveCssGraph(snapshot({ "style.css": nested[2]!, "ok.css": `.ok { color: green; }\n` })),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );

    const both = `@config "a.js";\n@plugin "b.js";\n`;
    const first = expectCode(
      resolveCssGraph(snapshot({ "style.css": both })),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(utf8Slice(both, spanOf(first))).toMatch(/@config/i);
    expect(utf8Slice(both, spanOf(first))).not.toContain("@plugin");
  });

  test("leftover config and plugin use KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED/KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED for every trust class", () => {
    const trusts: readonly StyleInputTrustClass[] = [
      "open-workspace",
      "pinned-package",
      "catalog-owned",
    ];
    for (const trustClass of trusts) {
      const trust = [{ logicalPath: "style.css", trustClass }];
      const config = inspectFinalCss({ css: '@config "./tailwind.config.js";', trust });
      expect(config.ok).toBe(false);
      if (config.ok) throw new Error("expected leftover @config refuse");
      expect(config.diagnostics[0]).toMatchObject({
        code: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
        fault: "user",
        repair: { id: "replace-config-with-native-css" },
      });

      const plugin = inspectFinalCss({ css: '@plugin "./plugin.js";', trust });
      expect(plugin.ok).toBe(false);
      if (plugin.ok) throw new Error("expected leftover @plugin refuse");
      expect(plugin.diagnostics[0]).toMatchObject({
        code: "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
        fault: "user",
        repair: { id: "replace-plugin-with-native-css" },
      });
    }

    const leftoverImport = inspectFinalCss({
      css: '@import "./extra.css"; .ok { color: red; }',
      trust: [{ logicalPath: "style.css", trustClass: "open-workspace" }],
    });
    expect(leftoverImport.ok).toBe(false);
    if (!leftoverImport.ok)
      expect(leftoverImport.diagnostics[0]?.code).toBe("KST_FINAL_CSS_UNRESOLVED_IMPORT");

    const future = inspectFinalCss({
      css: "@foo { color: red; } .ok { color: blue; }",
      trust: [{ logicalPath: "style.css", trustClass: "open-workspace" }],
    });
    expect(future).toEqual({ ok: true });
  });

  test("production style compile options omit loadModule and have no JS or host FS authority", async () => {
    // The frozen compiler is the production compile; the adapter loads its design system.
    const compileSource = readFileSync(
      path.join(PACKAGE_ROOT, "src/frozen-style-compiler.ts"),
      "utf8",
    );
    const optionsLiteral = compileSource.slice(
      compileSource.indexOf("const options = {"),
      compileSource.indexOf("const source = textOf("),
    );
    expect(compileSource).toContain("compile(source, options)");
    expect(compileSource).toContain("loadStyleDesignSystem(source, options)");
    expect(optionsLiteral).not.toContain("loadModule");
    expect(optionsLiteral).toContain("loadStylesheet");
    for (const file of ["src/frozen-style-compiler.ts", "src/tailwind-style-order.ts"]) {
      const text = readFileSync(path.join(PACKAGE_ROOT, file), "utf8");
      expect(text).not.toContain("loadModule");
      expect(text).not.toContain("node:fs");
      expect(text).not.toContain("node:module");
      expect(text).not.toContain("node:path");
      expect(text).not.toContain("realpath");
      expect(text).not.toContain("node_modules");
      expect(text).not.toContain("process.cwd");
      expect(text).not.toContain("createRequire");
      expect(text).not.toContain("jiti");
    }

    const resolverSource = readFileSync(path.join(PACKAGE_ROOT, "src/resolver.ts"), "utf8");
    expect(resolverSource).not.toContain("loadModule");
    expect(resolverSource).not.toContain("node:fs");
    expect(resolverSource).not.toContain("createRequire");
    expect(resolverSource).not.toContain("jiti");

    const inspectSource = readFileSync(path.join(PACKAGE_ROOT, "src/css-inspect.ts"), "utf8");
    expect(inspectSource).not.toContain("loadModule");
    expect(inspectSource).not.toContain("node:fs");

    const barrel = readFileSync(path.join(PACKAGE_ROOT, "src/index.ts"), "utf8");
    expect(barrel).not.toMatch(/from ["']\.\/resolver(?:\.js)?["']/u);
    expect(barrel).toContain("css-inspect");

    const before = TAILWIND_COMPILES.length;
    const compiled = await compileFrozenForTest({
      ...snapshot({
        "style.css": `@import "tailwindcss" source(none);\n.card { display: grid; }\n`,
      }),
      candidates: [],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics[0]));
    // At runtime the production compile hands Tailwind a stylesheet loader and nothing else.
    const observed = TAILWIND_COMPILES.slice(before);
    expect(observed).toHaveLength(1);
    expect(observed[0]!.optionKeys).toEqual(["base", "loadStylesheet"]);
    expect(observed[0]!.stylesheets.every((id) => !id.endsWith(".js"))).toBe(true);
    expect(compiled.value.closure.files.every((file) => !file.logicalPath.endsWith(".js"))).toBe(
      true,
    );
  });

  test("benign native CSS compiles and oracle refusals stay explicit", async () => {
    const compiled = await compileFrozenForTest({
      ...snapshot({
        "style.css": `@import "tailwindcss" source(none);\n@theme { --color-brand: #111; }\n@layer utilities { .card { display: grid; color: var(--color-brand); } }\n@media (min-width: 1px) { .card { gap: 1rem; } }\n`,
      }),
      candidates: [],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics[0]));
    expect(compiled.value.css).toContain(".card");
    expect(normalizeSemanticCss(compiled.value.css)).toBe(normalizeSemanticCss(compiled.value.css));

    const configOracle = classifyOracleDifference({
      fixtureId: "policy.config-directive",
      kind: "refusal",
      karst: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
      vite: "emitted",
    });
    expect(configOracle.ok).toBe(true);
    expect(configOracle.rosterEntry?.diagnostic).toBe("KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED");
    const pluginOracle = classifyOracleDifference({
      fixtureId: "policy.plugin-directive",
      kind: "refusal",
      karst: "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
      vite: "emitted",
    });
    expect(pluginOracle.ok).toBe(true);
    expect(pluginOracle.rosterEntry?.diagnostic).toBe("KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED");
    expect(() =>
      classifyOracleDifference({
        fixtureId: "policy.config-directive",
        kind: "css",
        karst: ".a{color:red}",
        vite: ".a{color:blue}",
      }),
    ).toThrow(/unclassified oracle difference/i);

    const cfg = CSS_ENTRY_ACCEPTANCE_MANIFEST.cases.find(
      (row) => row.id === "cfg.root-and-imported",
    );
    expect(cfg).toMatchObject({
      owningTask: "task-5",
      classification: "task-5-executable",
      diagnostic: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
      repair: "replace-config-with-native-css",
    });
  });
});
