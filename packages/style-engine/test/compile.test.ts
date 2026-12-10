import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { hashCanonicalId } from "@karst/crypto";
import {
  type CandidateDiscoveryMode,
  type StyleDependencyEdge,
  type StyleDependencySource,
  type StyleResolutionKind,
} from "@karst/nf-transform";
import { describe, expect, test, vi } from "vitest";
import { readStarter } from "../../catalog/src/starters.js";

import { INTERNAL_CSS_ENTRY_PATH } from "../src/index";
import { compileFrozenForTest, type FrozenCompileInput } from "./frozen-compile-fixture";
import { TAILWIND_COMPILES } from "./tailwind-compile-observer";
import { resolveCssGraph, type ResolverResult, type ResolverUserDiagnostic } from "../src/resolver";

// Observe what the production frozen compiler hands pinned Tailwind (no loader beyond the closure).
vi.mock("tailwindcss", async (importOriginal) =>
  (await import("./tailwind-compile-observer")).observeTailwindCompile(
    await importOriginal<typeof import("tailwindcss")>(),
  ),
);

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(new URL("../../karst/package.json", import.meta.url));
const utf8 = new TextEncoder();
const utf8Text = new TextDecoder();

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

describe("style refuse-before-load chokepoint", () => {
  test("root @config quoted params refuse KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED before sibling import or module load", async () => {
    const css = `@config "tailwind.config.js";\n@import "./ok.css";\n`;
    const compiled = await refusedBeforeTailwind(() =>
      compileFrozenForTest(
        snapshot({
          "style.css": css,
          "ok.css": `.ok { color: green; }\n`,
        }),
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
      relatedSites: [{ path: INTERNAL_CSS_ENTRY_PATH }],
    });
    const slice = utf8Slice(css, spanOf(diagnostic));
    expect(slice).toMatch(/@config/i);
    expect(slice).toContain("tailwind.config.js");
    expect(slice).not.toContain("@import");
    expect(compiled.ok).toBe(false);
    if (!compiled.ok) {
      expect(JSON.stringify(compiled.diagnostics)).not.toContain("ok.css");
    }
    const resolved = resolveCssGraph(
      snapshot({
        "style.css": css,
        "ok.css": `.ok { color: green; }\n`,
      }),
    );
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      expect(resolved.diagnostics[0]?.code).toBe("KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED");
    }
  });

  test("root @plugin quoted, unquoted, and url params refuse KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED", () => {
    for (const params of ['"x"', "'x'", "x", 'url("x.js")', "url(x.js)"]) {
      const css = `@plugin ${params};\n@import "./ok.css";\n`;
      const diagnostic = expectCode(
        resolveCssGraph(
          snapshot({
            "style.css": css,
            "ok.css": `.ok { color: green; }\n`,
          }),
        ),
        "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
      );
      expect(diagnostic.repair).toMatchObject({
        id: "replace-plugin-with-native-css",
        params: { path: "style.css" },
      });
      expect(utf8Slice(css, spanOf(diagnostic))).toMatch(/@plugin/i);
    }
  });

  test("nested imported CSS @config keeps import-chain and does not load a later sibling", () => {
    const evil = `@config "evil.js";\n@import "./after.css";\n`;
    const diagnostic = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `@import "./evil.css";\n`,
          "evil.css": evil,
          "after.css": `.after { color: red; }\n`,
        }),
      ),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(diagnostic.repair).toMatchObject({
      id: "replace-config-with-native-css",
      params: { path: "evil.css" },
    });
    expect(diagnostic.primarySite).toMatchObject({ path: "evil.css" });
    expect(diagnostic.relatedSites).toEqual([
      expect.objectContaining({ path: INTERNAL_CSS_ENTRY_PATH }),
      expect.objectContaining({ path: "style.css" }),
      expect.objectContaining({ path: "base.css" }),
    ]);
    expect(utf8Slice(evil, spanOf(diagnostic))).toContain("@config");
    expect(JSON.stringify(diagnostic)).not.toContain("after.css");
  });

  test("@reference, package, catalog, and virtual CSS refuse config/plugin at the same chokepoint", () => {
    const reference = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": `@reference "./theme.css";\n`,
          "theme.css": `@plugin "x";\n`,
        }),
      ),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(reference.repair).toMatchObject({ params: { path: "theme.css" } });
    expect(reference.relatedSites).toEqual([
      expect.objectContaining({ path: INTERNAL_CSS_ENTRY_PATH }),
      expect.objectContaining({ path: "style.css" }),
    ]);

    const pkg = cssSource("pkg/theme.css", `@config "pkg.config.js";\n`, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const packageHit = expectCode(
      resolveCssGraph({
        ...snapshot({ "style.css": `@import "pkg/theme.css";\n` }, [pkg]),
      }),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(packageHit.repair).toMatchObject({ params: { path: "pkg/theme.css" } });

    const catalog = cssSource("catalog/extra.css", `@plugin "catalog-plugin";\n`, {
      resolutionKind: "catalog",
      trustClass: "catalog-owned",
    });
    const catalogHit = expectCode(
      resolveCssGraph({
        ...snapshot({ "style.css": `@import "catalog/extra.css";\n` }, [catalog]),
      }),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(catalogHit.repair).toMatchObject({ params: { path: "catalog/extra.css" } });
  });

  test("nested rule and at-rule placement still refuse before later imports", () => {
    const placements = [
      `@media (min-width: 1px) { @config "x.js"; }\n@import "./ok.css";\n`,
      `@layer base { @plugin "x"; }\n@import "./ok.css";\n`,
      `.card { @config "x.js"; }\n@import "./ok.css";\n`,
    ];
    expect(placements[0]).toContain("@config");
    const media = expectCode(
      resolveCssGraph(
        snapshot({ "style.css": placements[0]!, "ok.css": `.ok { color: green; }\n` }),
      ),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(utf8Slice(placements[0]!, spanOf(media))).toMatch(/@config/i);

    const layer = expectCode(
      resolveCssGraph(
        snapshot({ "style.css": placements[1]!, "ok.css": `.ok { color: green; }\n` }),
      ),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(utf8Slice(placements[1]!, spanOf(layer))).toMatch(/@plugin/i);

    const rule = expectCode(
      resolveCssGraph(
        snapshot({ "style.css": placements[2]!, "ok.css": `.ok { color: green; }\n` }),
      ),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(utf8Slice(placements[2]!, spanOf(rule))).toMatch(/@config/i);
  });

  test("case and CSS-escaped directive names refuse without treating params as specifiers", () => {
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

    const pluginCase = expectCode(
      resolveCssGraph(snapshot({ "style.css": `@Plugin x;\n` })),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(pluginCase.repair).toMatchObject({ id: "replace-plugin-with-native-css" });

    const escapedConfig = `@c\\6fnfig "tailwind.config.js";\n@import "./ok.css";\n`;
    const escaped = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": escapedConfig,
          "ok.css": `.ok { color: green; }\n`,
          "tailwind.config.js": `.decoy { color: red; }\n`,
        }),
      ),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(utf8Slice(escapedConfig, spanOf(escaped))).toMatch(/c\\6fnfig/i);
    expect(JSON.stringify(escaped)).not.toContain("decoy");

    const escapedPlugin = expectCode(
      resolveCssGraph(snapshot({ "style.css": `@pl\\75gin "x";\n` })),
      "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
    );
    expect(escapedPlugin.repair).toMatchObject({ id: "replace-plugin-with-native-css" });
  });

  test("comments and string literals are not config/plugin matches", () => {
    const css = `/* @config "x.js" */\n.card { content: "@plugin y"; }\n@import "./ok.css";\n`;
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
      /KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED|KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED|KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED/,
    );
  });

  test("config params are never resolved as CSS specifiers even when a same-named file exists", async () => {
    const compiled = await refusedBeforeTailwind(() =>
      compileFrozenForTest(
        snapshot({
          "style.css": `@config "tailwind.config.js";\n`,
          "tailwind.config.js": `.decoy { display: grid; }\n`,
        }),
      ),
    );
    expectCode(compiled, "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED");
  });
});

describe("style NF-mode source forms", () => {
  test("NF mode refuses path-backed @source and import source(path) as KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED", () => {
    const atSource = `@source "../app";\n@import "./ok.css";\n`;
    const pathHit = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": atSource,
          "ok.css": `.ok { color: green; }\n`,
        }),
      ),
      "KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED",
    );
    expect(pathHit).toMatchObject({
      fault: "user",
      repair: { id: "select-tailwind-scanner", params: { form: "@source" } },
      primarySite: { path: "style.css" },
    });
    expect(utf8Slice(atSource, spanOf(pathHit))).toContain("@source");

    const importSource = expectCode(
      resolveCssGraph(
        snapshot({
          "style.css": `@import "tailwindcss" source("../app");\n@import "./ok.css";\n`,
          "ok.css": `.ok { color: green; }\n`,
        }),
      ),
      "KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED",
    );
    expect(importSource.repair).toMatchObject({
      id: "select-tailwind-scanner",
      params: { form: "source(path)" },
    });
  });

  test("NF mode admits source(none) and core inline @source", () => {
    const admitted = resolveCssGraph(
      snapshot({
        "style.css": `@import "tailwindcss" source(none);\n@source inline("flex grid");\n.card { display: grid; }\n`,
      }),
    );
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) throw new Error("expected admit");
    expect(JSON.stringify(admitted)).not.toMatch(/KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED/);
    const root = admitted.value.files.find((file) => file.logicalPath === "style.css");
    expect(root?.graph.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "import",
          specifier: "tailwindcss",
          modifiers: [expect.objectContaining({ kind: "source", value: { type: "none" } })],
        }),
        expect.objectContaining({ kind: "at-rule", name: "source", params: 'inline("flex grid")' }),
      ]),
    );
  });

  test("scanner mode records path-backed source forms without KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED", () => {
    const result = resolveCssGraph(
      snapshot(
        {
          "style.css": `@import "tailwindcss" source("../app");\n@source "./pages";\n`,
        },
        [],
        "tailwind-scanner",
      ),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected admit");
    expect(JSON.stringify(result)).not.toMatch(
      /KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED|KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED|KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED/,
    );
  });
});

describe("style frozen compile handoff", () => {
  test("the exact installed tw-animate-css export emits useful animation utilities", async () => {
    const packageCss = readFileSync(require.resolve("tw-animate-css"), "utf8");
    const animationPackage = cssSource("tw-animate-css", packageCss, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const compiled = await compileFrozenForTest({
      ...snapshot(
        {
          "style.css": '@import "tailwindcss";\n@import "tw-animate-css";\n',
        },
        [animationPackage],
      ),
      candidates: [
        "animate-in",
        "animate-out",
        "fade-in",
        "fade-out",
        "zoom-in-95",
        "zoom-out-95",
        "slide-in-from-left-2",
        "slide-out-to-right-2",
        "animate-caret-blink",
      ],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics[0]));
    expect(
      compiled.value.closure.files.find((file) => file.logicalPath === "tw-animate-css"),
    ).toMatchObject({
      contentId: animationPackage.source.contentId,
      origin: {
        source: "frozen",
        resolutionKind: "package",
        trustClass: "pinned-package",
      },
    });
    for (const selector of [
      "animate-in",
      "animate-out",
      "fade-in",
      "fade-out",
      "zoom-in-95",
      "zoom-out-95",
      "slide-in-from-left-2",
      "slide-out-to-right-2",
      "animate-caret-blink",
    ]) {
      expect(compiled.value.css).toContain(`.${selector}`);
    }
    expect(compiled.value.css).toMatch(/animation:\s*enter/);
    expect(compiled.value.css).toMatch(/animation:\s*exit/);
    expect(compiled.value.css).toMatch(/--tw-enter-opacity:\s*0/);
    expect(compiled.value.css).toMatch(/--tw-exit-opacity:\s*0/);
    expect(compiled.value.css).toMatch(/--tw-enter-scale:\s*\.95/);
    expect(compiled.value.css).toMatch(/--tw-exit-scale:\s*\.95/);
    expect(compiled.value.css).toMatch(/--tw-enter-translate-x:/);
    expect(compiled.value.css).toMatch(/--tw-exit-translate-x:/);
    expect(compiled.value.css).toMatch(/caret-blink 1\.25s ease-out infinite/);
  });

  test("root-absolute and remote CSS still refuse KST_STYLE_ROOT_ABSOLUTE_URL/KST_STYLE_REMOTE_IMPORT before load", async () => {
    const absolute = await refusedBeforeTailwind(() =>
      compileFrozenForTest(snapshot({ "style.css": `@import "/abs.css";\n` })),
    );
    expectCode(absolute, "KST_STYLE_ROOT_ABSOLUTE_URL");

    const remote = await refusedBeforeTailwind(() =>
      compileFrozenForTest(snapshot({ "style.css": `@import "https://evil.example/x.css";\n` })),
    );
    expectCode(remote, "KST_STYLE_REMOTE_IMPORT");
  });

  test("frozen multi-file ordinary CSS reaches pinned compile through the injected loader", async () => {
    const before = TAILWIND_COMPILES.length;
    const compiled = await compileFrozenForTest({
      ...snapshot({
        "style.css": `@import "tailwindcss" source(none);\n@import "./base.css";\n`,
        "base.css": `.card { display: grid; }\n`,
      }),
      candidates: [],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics[0]));
    expect(compiled.value.css).toContain(".card");
    expect(compiled.value.css).toMatch(/display:\s*grid/);
    expect(compiled.value.closure.files.map((file) => file.logicalPath)).toEqual(
      expect.arrayContaining(["style.css", "base.css", "tailwindcss"]),
    );
    const observed = TAILWIND_COMPILES.slice(before);
    expect(observed).toHaveLength(1);
    // Stylesheets only, from the resolved closure: no module loader reaches Tailwind.
    expect(observed[0]!.optionKeys).toEqual(["base", "loadStylesheet"]);
    expect(observed[0]!.stylesheets).toEqual(expect.arrayContaining(["tailwindcss", "./base.css"]));
  });

  test("the release starter theme compiles with the exact frozen package export", async () => {
    const starterCss = readStarter(
      "empty",
      fileURLToPath(new URL("../../catalog/starters/", import.meta.url)),
    ).files.find((file) => file.path === "src/app.css")?.content;
    if (starterCss === undefined) throw new Error("release starter CSS is missing");
    const packageCss = readFileSync(require.resolve("tw-animate-css"), "utf8");
    const animationPackage = cssSource("tw-animate-css", packageCss, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const themePackage = cssSource(
      "karst/catalog/theme.css",
      CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.theme.css,
      {
        resolutionKind: "package",
        trustClass: "pinned-package",
      },
    );
    const compiled = await compileFrozenForTest({
      ...snapshot({ "style.css": starterCss }, [themePackage, animationPackage]),
      candidates: [
        "animate-kb-collapsible-down",
        "animate-kb-collapsible-up",
        "animate-in",
        "fade-in",
        "zoom-in-95",
        "slide-in-from-left-2",
        "animate-caret-blink",
      ],
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics[0]));
    expect(compiled.value.css).toContain(".animate-kb-collapsible-down");
    expect(compiled.value.css).toContain("kb-collapsible-down 0.2s cubic-bezier(0.25, 1, 0.3, 1)");
    expect(compiled.value.css).toContain(".animate-kb-collapsible-up");
    expect(compiled.value.css).toContain(
      "kb-collapsible-up 0.2s cubic-bezier(0.25, 1, 0.3, 1) forwards",
    );
    expect(compiled.value.css).toContain(".animate-in");
    expect(compiled.value.css).toContain(".fade-in");
    expect(compiled.value.css).toContain(".zoom-in-95");
    expect(compiled.value.css).toContain(".slide-in-from-left-2");
    expect(compiled.value.css).toContain(".animate-caret-blink");
    expect(compiled.value.css).toMatch(
      /body\s*\{[^}]*background-color:\s*var\(--color-background\)/s,
    );
  });

  test("the catalog theme's full-height utilities stop above the dock's rest height", async () => {
    const packageCss = readFileSync(require.resolve("tw-animate-css"), "utf8");
    const compiled = await compileFrozenForTest({
      ...snapshot({ "style.css": `@import "tailwindcss";\n@import "karst/catalog/theme.css";\n` }, [
        cssSource(
          "karst/catalog/theme.css",
          CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.theme.css,
          {
            resolutionKind: "package",
            trustClass: "pinned-package",
          },
        ),
        cssSource("tw-animate-css", packageCss, {
          resolutionKind: "package",
          trustClass: "pinned-package",
        }),
      ]),
      candidates: [
        "h-dvh",
        "h-screen",
        "min-h-dvh",
        "min-h-screen",
        "max-h-dvh",
        "h-svh",
        "min-h-svh",
      ].flatMap((name) => [name, `md:${name}`]),
    });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics[0]));
    const css = compiled.value.css;
    /** The declarations of the last rule for the class: the one that wins the cascade. */
    const last = (className: string): string => {
      const selector = `.${className.replace(":", "\\:")}`;
      const at = css.lastIndexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf("}", at));
    };
    for (const [name, property] of [
      ["h-dvh", "height"],
      ["h-screen", "height"],
      ["min-h-dvh", "min-height"],
      ["min-h-screen", "min-height"],
      ["max-h-dvh", "max-height"],
      ["h-svh", "height"],
      ["min-h-svh", "min-height"],
    ] as const) {
      const calc = `${property}: calc(100dvh - var(--host-helm-dock-rest, 0px));`;
      expect(last(name)).toContain(calc);
      expect(last(`md:${name}`)).toMatch(/@media \(width >= 48rem\)/u);
      expect(last(`md:${name}`)).toContain(calc);
    }
  });

  test("the prebuilt catalog stylesheet serves the Sidebar's dock-shortened heights and its rest-height padding", () => {
    // `Sidebar`'s wrapper, gap, panel and inset main are catalog classes, served from the
    // contract's stylesheet.
    const css = CATALOG_CANDIDATE_STYLE_CONTRACT.stylesheet.css;
    /** The declarations of the last rule whose selector starts with `selector`. */
    const rule = (selector: string): string => {
      const at = css.lastIndexOf(selector);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf("}", at));
    };
    // The fixed panel's surface, the wrapper of the inset variant and AppNav's header sidebar pad
    // their content by the rest height (0 without a shown dock).
    for (const selector of [
      String.raw`.pb-\[var\(--host-helm-dock-rest\,0px\)\]{`,
      String.raw`.has-\[\[data-variant\=inset\]\]\:pb-\[var\(--host-helm-dock-rest\,0px\)\]:`,
    ])
      expect(rule(selector)).toContain("{padding-bottom:var(--host-helm-dock-rest,0px)");
    expect(css).toContain(String.raw`.h-\[calc\(100svh-3rem\)\]{height:calc(100svh - 3rem)}`);
    // The inset main ends above the dock inside that padded wrapper.
    expect(
      rule(
        String.raw`.peer-data-\[variant\=inset\]\:min-h-\[calc\(100svh-theme\(spacing\.4\)-var\(--host-helm-dock-rest\,0px\)\)\]:`,
      ),
    ).toContain("{min-height:calc(100svh - 1rem - var(--host-helm-dock-rest,0px))");
    for (const [name, property] of [
      ["h-svh", "height"],
      ["min-h-svh", "min-height"],
    ] as const) {
      const at = css.lastIndexOf(`.${name}{`);
      expect(at, name).toBeGreaterThanOrEqual(0);
      expect(css.slice(at, css.indexOf("}", at))).toMatch(
        new RegExp(
          `${property}:\\s*calc\\(100dvh - var\\(--host-helm-dock-rest,\\s*0px\\)\\)`,
          "u",
        ),
      );
    }
  });

  test("compile helper has no filesystem or module-discovery door and stays off the barrel", () => {
    const source = (file: string) => readFileSync(path.join(PACKAGE_ROOT, file), "utf8");
    // The selected and program compiles build through the frozen compiler; the Tailwind design
    // system loads only through the adapter, whose options type has no module loader.
    for (const file of [
      "src/frozen-style-compiler.ts",
      "src/program-style-compiler.ts",
      "src/catalog-theme.ts",
      "src/tailwind-style-order.ts",
    ]) {
      const compileSource = source(file);
      expect(compileSource).not.toContain("loadModule");
      expect(compileSource).not.toContain("node:fs");
      expect(compileSource).not.toContain("node:path");
      expect(compileSource).not.toContain("realpath");
      expect(compileSource).not.toContain("node_modules");
      expect(compileSource).not.toContain("process.cwd");
      expect(compileSource).not.toContain("createRequire");
    }
    const resolverSource = source("src/resolver.ts");
    expect(resolverSource).not.toContain("loadModule");
    const barrel = source("src/index.ts");
    expect(barrel).not.toMatch(/from ["']\.\/resolver(?:\.js)?["']/u);
    expect(barrel).not.toContain("frozen-style-compiler");
    expect(barrel).not.toContain("tailwind-style-order");
    expect(source("src/program-style-compiler.ts")).toContain("createFrozenStyleCompiler");
    expect(source("src/frozen-style-compiler.ts")).not.toContain("__unstable__loadDesignSystem");
  });
});
