import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CANONICAL_DIGEST_HEX_LENGTH, hashCanonicalId } from "@karst/crypto";
import {
  canonicalBytewiseCompare,
  type StyleDependencyEdge,
  type StyleDependencySource,
  type StyleResolutionKind,
} from "@karst/nf-transform";
import { describe, expect, test } from "vitest";

import { INTERNAL_CSS_ENTRY_PATH } from "../src/index";
import { STYLE_GRAPH_LIMITS } from "../src/identity";
import { resolveCssGraph, type ResolvedCssClosure, type ResolverInput } from "../src/resolver";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const utf8 = new TextEncoder();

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
): Pick<ResolverInput, "sources" | "bytes" | "edges"> {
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
  };
}

function withInternalRoot(input: ResolverInput): ResolverInput {
  const root = cssSource(INTERNAL_CSS_ENTRY_PATH, '@import "../../style.css";\n');
  return {
    ...input,
    sources: [root.source, ...input.sources],
    bytes: { [INTERNAL_CSS_ENTRY_PATH]: root.bytes, ...input.bytes },
    edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css"), ...input.edges],
  };
}

function expectOk(result: ReturnType<typeof resolveCssGraph>): ResolvedCssClosure {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error("expected ok");
  return result.value;
}

function expectFrozenMetadata(value: unknown): void {
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return;
  expect(Object.isFrozen(value)).toBe(true);
  for (const nested of Object.values(value)) expectFrozenMetadata(nested);
}

function expectCode(
  result: ReturnType<typeof resolveCssGraph>,
  code: string,
): NonNullable<Extract<ReturnType<typeof resolveCssGraph>, { ok: false }>["diagnostics"][number]> {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected refusal");
  expect(result.diagnostics[0]?.code).toBe(code);
  return result.diagnostics[0]!;
}

describe("style frozen CSS resolver", () => {
  test("resolves nested importer-relative CSS and records edges", () => {
    const result = resolveCssGraph({
      ...snapshot({
        "style.css": `@import "./base.css";\n.card { display: grid; }\n`,
        "base.css": `@import "./nested.css";\n.base { color: red; }\n`,
        "nested.css": `.nested { color: blue; }\n`,
      }),
    });
    const closure = expectOk(result);
    expect(closure.root).toBe(INTERNAL_CSS_ENTRY_PATH);
    expect(closure.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "base.css",
      "nested.css",
      "style.css",
    ]);
    expect(closure.edges).toEqual([
      expect.objectContaining({
        importer: INTERNAL_CSS_ENTRY_PATH,
        specifier: "../../style.css",
        logicalPath: "style.css",
        resolutionKind: "project-relative",
        trustClass: "open-workspace",
        kind: "import",
      }),
      expect.objectContaining({
        importer: "base.css",
        specifier: "./nested.css",
        logicalPath: "nested.css",
        resolutionKind: "project-relative",
        trustClass: "open-workspace",
        kind: "import",
      }),
      expect.objectContaining({
        importer: "style.css",
        specifier: "./base.css",
        logicalPath: "base.css",
        resolutionKind: "project-relative",
        trustClass: "open-workspace",
        kind: "import",
      }),
    ]);
    const nested = closure.files.find((file) => file.logicalPath === "nested.css");
    expect(nested?.importChain).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "style.css",
      "base.css",
      "nested.css",
    ]);
    expect(nested?.origin).toEqual({
      source: "frozen",
      kind: "css",
      resolutionKind: "project-relative",
      trustClass: "open-workspace",
    });
  });

  test("same relative spelling from distinct importers yields two logical paths", () => {
    const result = resolveCssGraph({
      ...snapshot({
        "style.css": `@import "./app/a.css";\n@import "./lib/b.css";\n`,
        "app/a.css": `@import "./theme.css";\n`,
        "app/theme.css": `.app { color: red; }\n`,
        "lib/b.css": `@import "./theme.css";\n`,
        "lib/theme.css": `.lib { color: blue; }\n`,
      }),
    });
    const closure = expectOk(result);
    expect(closure.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "app/a.css",
      "app/theme.css",
      "lib/b.css",
      "lib/theme.css",
      "style.css",
    ]);
    expect(closure.edges.filter((edge) => edge.specifier === "./theme.css")).toEqual([
      expect.objectContaining({ importer: "app/a.css", logicalPath: "app/theme.css" }),
      expect.objectContaining({ importer: "lib/b.css", logicalPath: "lib/theme.css" }),
    ]);
  });

  test("resolves frozen package/subpath, catalog CSS, and virtual Tailwind paths", () => {
    const pkg = cssSource("pkg/theme.css", `.pkg { color: navy; }\n`, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const catalogCss = cssSource("catalog/extra.css", `.catalog { color: green; }\n`, {
      resolutionKind: "catalog",
      trustClass: "catalog-owned",
    });
    const css = `@import "tailwindcss";
@import "tailwindcss/theme.css";
@import "pkg/theme.css";
@import "catalog/extra.css";
@import "./local.css";
`;
    const result = resolveCssGraph(
      withInternalRoot({
        sources: [
          cssSource("style.css", css).source,
          cssSource("local.css", `.local { display: grid; }\n`).source,
          pkg.source,
          catalogCss.source,
        ],
        bytes: {
          "style.css": cssSource("style.css", css).bytes,
          "local.css": cssSource("local.css", `.local { display: grid; }\n`).bytes,
          "pkg/theme.css": pkg.bytes,
          "catalog/extra.css": catalogCss.bytes,
        },
        edges: [
          edge("style.css", "pkg/theme.css", "package"),
          edge("style.css", "catalog/extra.css", "catalog"),
          edge("style.css", "local.css"),
        ],
      }),
    );
    const closure = expectOk(result);
    expect(closure.files.map((file) => file.logicalPath)).toEqual(
      expect.arrayContaining([
        "tailwindcss",
        "tailwindcss/theme.css",
        "pkg/theme.css",
        "catalog/extra.css",
        "local.css",
      ]),
    );
    const packageFile = closure.files.find((file) => file.logicalPath === "pkg/theme.css");
    expect(packageFile?.origin).toEqual({
      source: "frozen",
      kind: "css",
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    expect(packageFile?.contentId).toBe(pkg.source.contentId);
    const catalogFile = closure.files.find((file) => file.logicalPath === "catalog/extra.css");
    expect(catalogFile?.origin).toEqual({
      source: "frozen",
      kind: "css",
      resolutionKind: "catalog",
      trustClass: "catalog-owned",
    });
  });

  test("resolves url() local imports, @reference, and import modifiers", () => {
    const result = resolveCssGraph({
      ...snapshot({
        "style.css": `@import url("./base.css") layer(base);\n@reference "./theme.css";\n@import "tailwindcss" source(none);\n`,
        "base.css": `.base { color: red; }\n`,
        "theme.css": `.theme { color: blue; }\n`,
      }),
    });
    const closure = expectOk(result);
    expect(closure.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          importer: "style.css",
          specifier: "./base.css",
          logicalPath: "base.css",
          kind: "import",
        }),
        expect.objectContaining({
          importer: "style.css",
          specifier: "./theme.css",
          logicalPath: "theme.css",
          kind: "reference",
        }),
        expect.objectContaining({
          importer: "style.css",
          specifier: "tailwindcss",
          logicalPath: "tailwindcss",
          resolutionKind: "package",
          trustClass: "pinned-package",
          kind: "import",
        }),
      ]),
    );
  });

  test("scanner-document and asset kinds are missing CSS edges, not host lookups", () => {
    const notes = cssSource("notes.md", `class="flex"\n`, { kind: "scanner-document" });
    const asset = cssSource("logo.png", "PNG", { kind: "asset" });
    const missing = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [
            cssSource("style.css", `@import "./notes.md";\n@import "./logo.png";\n`).source,
            notes.source,
            asset.source,
          ],
          bytes: {
            "style.css": cssSource("style.css", `@import "./notes.md";\n@import "./logo.png";\n`)
              .bytes,
            "notes.md": notes.bytes,
            "logo.png": asset.bytes,
          },
          edges: [edge("style.css", "notes.md"), edge("style.css", "logo.png")],
        }),
      ),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
    expect(missing).toMatchObject({
      repair: {
        id: "create-style-dependency",
        params: { logicalPath: "notes.md", importer: "style.css" },
      },
    });
  });

  test("missing frozen edge and poisoned host file refuse KST_STYLE_DEPENDENCY_MISSING, not KST_STYLE_IMPORT_INVALID", () => {
    const decoy = path.join(process.cwd(), "missing.css");
    writeFileSync(decoy, ".poison { color: red; }\n");
    try {
      const missing = expectCode(
        resolveCssGraph({
          ...snapshot({
            "style.css": `@import "./missing.css";\n`,
          }),
        }),
        "KST_STYLE_DEPENDENCY_MISSING",
      );
      expect(missing).toMatchObject({
        fault: "user",
        repair: {
          id: "create-style-dependency",
          params: { logicalPath: "missing.css", importer: "style.css" },
        },
      });
      expect(missing.code).not.toBe("KST_STYLE_IMPORT_INVALID");
    } finally {
      unlinkSync(decoy);
    }
  });

  test("recursion-stack cycles refuse KST_STYLE_IMPORT_CYCLE while diamonds succeed", () => {
    const cycle = expectCode(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./a.css";\n`,
          "a.css": `@import "./b.css";\n`,
          "b.css": `@import "./a.css";\n`,
        }),
      }),
      "KST_STYLE_IMPORT_CYCLE",
    );
    expect(cycle).toMatchObject({
      fault: "user",
      repair: {
        id: "break-style-import-cycle",
        params: { cycle: [INTERNAL_CSS_ENTRY_PATH, "style.css", "a.css", "b.css", "a.css"] },
      },
    });

    const diamond = expectOk(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./b.css";\n@import "./c.css";\n`,
          "b.css": `@import "./d.css";\n`,
          "c.css": `@import "./d.css";\n`,
          "d.css": `.leaf { color: green; }\n`,
        }),
      }),
    );
    expect(diamond.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "b.css",
      "c.css",
      "d.css",
      "style.css",
    ]);
  });

  test("classifies traversal, root-absolute, and remote imports", () => {
    const traversal = expectCode(
      resolveCssGraph({
        ...snapshot({ "style.css": `@import "../outside.css";\n` }),
      }),
      "KST_STYLE_PATH_ESCAPE",
    );
    expect(traversal).toMatchObject({
      repair: { id: "use-relative-style-path", params: { path: "../outside.css" } },
    });

    const nestedEscape = expectCode(
      resolveCssGraph({
        ...snapshot({ "style.css": `@import "./foo/../../outside.css";\n` }),
      }),
      "KST_STYLE_PATH_ESCAPE",
    );
    expect(nestedEscape).toMatchObject({
      repair: { id: "use-relative-style-path", params: { path: "./foo/../../outside.css" } },
    });

    const backslash = expectCode(
      resolveCssGraph({
        ...snapshot({ "style.css": `@import "./win\\\\path.css";\n` }),
      }),
      "KST_STYLE_PATH_ESCAPE",
    );
    expect(backslash).toMatchObject({
      repair: { id: "use-relative-style-path", params: { path: "./win\\path.css" } },
    });

    const absolute = expectCode(
      resolveCssGraph({
        ...snapshot({ "style.css": `@import "/abs.css";\n` }),
      }),
      "KST_STYLE_ROOT_ABSOLUTE_URL",
    );
    expect(absolute).toMatchObject({
      repair: { id: "use-relative-asset-url", params: { url: "/abs.css" } },
    });

    for (const specifier of [
      "https://example.com/x.css",
      "url(https://example.com/x.css)",
      "//cdn.example/x.css",
      "data:text/css,.x{}",
      "file:///etc/passwd",
      "blob:https://example.com/1",
    ]) {
      const css = specifier.startsWith("url(")
        ? `@import ${specifier};\n`
        : `@import "${specifier}";\n`;
      const remote = expectCode(
        resolveCssGraph({ ...snapshot({ "style.css": css }) }),
        "KST_STYLE_REMOTE_IMPORT",
      );
      expect(remote).toMatchObject({
        repair: { id: "remove-remote-style-import" },
      });
      expect(JSON.stringify(remote.repair)).toContain(
        specifier.startsWith("url(") ? "https://example.com/x.css" : specifier,
      );
    }
  });

  test("file, depth, and total-byte axes reuse KST_STYLE_GRAPH_TOO_LARGE", () => {
    const fileCount = expectCode(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `.x { color: red; }\n`,
        }),
        limits: { ...STYLE_GRAPH_LIMITS, fileCount: 1 },
      }),
      "KST_STYLE_GRAPH_TOO_LARGE",
    );
    expect(fileCount).toMatchObject({
      fault: "user",
      repair: {
        id: "reduce-style-graph",
        params: { axis: "fileCount", limit: 1, actual: 2 },
      },
    });

    const depth = expectCode(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `.x { color: red; }\n`,
        }),
        limits: { ...STYLE_GRAPH_LIMITS, graphDepth: 1 },
      }),
      "KST_STYLE_GRAPH_TOO_LARGE",
    );
    expect(depth.repair).toMatchObject({
      id: "reduce-style-graph",
      params: { axis: "graphDepth" },
    });

    const root = cssSource("style.css", `@import "./huge.css";\n`);
    const hugeCss = `.x { color: red; }\n`;
    const huge = cssSource("huge.css", hugeCss);
    const byteLimit = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [root.source, huge.source],
          bytes: { "style.css": root.bytes, "huge.css": huge.bytes },
          edges: [edge("style.css", "huge.css")],
          limits: { ...STYLE_GRAPH_LIMITS, totalBytes: root.bytes.byteLength },
        }),
      ),
      "KST_STYLE_GRAPH_TOO_LARGE",
    );
    expect(byteLimit.repair).toMatchObject({
      id: "reduce-style-graph",
      params: { axis: "totalBytes", limit: root.bytes.byteLength },
    });
  });

  test("missing and contradictory trust refuse KST_STYLE_TRUST_CLASS_MISSING/KST_STYLE_TRUST_CLASS_CONFLICT and are never inferred", () => {
    const honest = cssSource("style.css", `.x { color: red; }\n`);
    const missingTrust = {
      logicalPath: "style.css",
      contentId: honest.source.contentId,
      byteLength: honest.source.byteLength,
      kind: "css" as const,
      resolutionKind: "project-relative" as const,
    };
    const missing = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [missingTrust as unknown as StyleDependencySource],
          bytes: { "style.css": honest.bytes },
          edges: [],
        }),
      ),
      "KST_STYLE_TRUST_CLASS_MISSING",
    );
    expect(missing).toMatchObject({
      fault: "system",
      repair: { id: "classify-style-trust", params: { logicalPath: "style.css" } },
    });

    const mismatch = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [
            {
              ...honest.source,
              trustClass: "pinned-package",
            },
          ],
          bytes: { "style.css": honest.bytes },
          edges: [],
        }),
      ),
      "KST_STYLE_TRUST_CLASS_CONFLICT",
    );
    expect(mismatch).toMatchObject({
      fault: "system",
      repair: {
        id: "reconcile-style-trust",
        params: {
          logicalPath: "style.css",
          claimed: "pinned-package",
          recorded: "open-workspace",
        },
      },
    });
  });

  test("invalid UTF-8, digest, and length refuse before graph parse", () => {
    const invalidUtf8 = Uint8Array.of(0xff, 0xfe, 0xfd);
    const utf8Source = {
      logicalPath: "style.css",
      contentId: contentIdOf(invalidUtf8),
      byteLength: invalidUtf8.byteLength,
      kind: "css" as const,
      trustClass: "open-workspace" as const,
      resolutionKind: "project-relative" as const,
    };
    const utf8Refusal = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [utf8Source],
          bytes: { "style.css": invalidUtf8 },
          edges: [],
        }),
      ),
      "KST_STYLESHEET_SYNTAX_INVALID",
    );
    expect(utf8Refusal).toMatchObject({ primarySite: { path: "style.css" } });

    const honest = cssSource("style.css", `.x { color: red; }\n`);
    const digest = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [
            { ...honest.source, contentId: `b3:${"ab".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}` },
          ],
          bytes: { "style.css": honest.bytes },
          edges: [],
        }),
      ),
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    );
    expect(digest).toMatchObject({
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { component: "resolver", phase: "compile-input" },
      },
    });

    const length = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [{ ...honest.source, byteLength: honest.source.byteLength + 1 }],
          bytes: { "style.css": honest.bytes },
          edges: [],
        }),
      ),
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    );
    expect(length.repair).toMatchObject({
      id: "report-system-fault",
      params: { component: "resolver", phase: "compile-input" },
    });

    const unused = cssSource("unused.css", `.y { color: blue; }\n`);
    const unusedDigest = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [
            honest.source,
            { ...unused.source, contentId: `b3:${"cd".repeat(CANONICAL_DIGEST_HEX_LENGTH / 2)}` },
          ],
          bytes: { "style.css": honest.bytes, "unused.css": unused.bytes },
          edges: [],
        }),
      ),
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    );
    expect(unusedDigest).toMatchObject({
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { component: "resolver", phase: "compile-input" },
      },
    });
  });

  test("imported @config is KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED at the resolver chokepoint", () => {
    const refused = expectCode(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `@config "tailwind.config.js";\n@plugin "x";\n@source "../app";\n.x { color: red; }\n`,
        }),
      }),
      "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
    );
    expect(refused).toMatchObject({
      repair: {
        id: "replace-config-with-native-css",
        params: { path: "base.css" },
      },
      relatedSites: [
        expect.objectContaining({ path: INTERNAL_CSS_ENTRY_PATH }),
        expect.objectContaining({ path: "style.css" }),
      ],
    });
  });

  test("closure and edges are bytewise-deterministic and do not alias input bytes", () => {
    const input = snapshot({
      "style.css": `@import "./z.css";\n@import "./a.css";\n`,
      "z.css": `.z { color: red; }\n`,
      "a.css": `.a { color: blue; }\n`,
    });
    const first = expectOk(resolveCssGraph(input));
    const second = expectOk(resolveCssGraph(input));
    expect(first.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "a.css",
      "style.css",
      "z.css",
    ]);
    expect(first.edges.map((edge) => `${edge.importer}\0${edge.logicalPath}`)).toEqual(
      [...first.edges]
        .sort(
          (left, right) =>
            canonicalBytewiseCompare(left.importer, right.importer) ||
            canonicalBytewiseCompare(left.logicalPath, right.logicalPath),
        )
        .map((edge) => `${edge.importer}\0${edge.logicalPath}`),
    );
    expect(second).toEqual(first);
    const styleBytes = input.bytes["style.css"]!;
    const returned = first.files.find((file) => file.logicalPath === "style.css")!.bytes;
    const originalBytes = styleBytes.slice();
    expect(returned).not.toBe(styleBytes);
    expect(returned.buffer).not.toBe(styleBytes.buffer);
    styleBytes[0] = 0;
    expect(returned).toEqual(originalBytes);
    returned[1] = 0;
    expect(styleBytes[1]).toBe(originalBytes[1]);
    const independentlyReturned = second.files.find(
      (file) => file.logicalPath === "style.css",
    )!.bytes;
    expect(independentlyReturned.buffer).not.toBe(returned.buffer);
    expect(independentlyReturned).toEqual(originalBytes);
    const again = expectOk(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./z.css";\n@import "./a.css";\n`,
          "z.css": `.z { color: red; }\n`,
          "a.css": `.a { color: blue; }\n`,
        }),
      }),
    );
    expect(again.files.find((file) => file.logicalPath === "style.css")?.bytes[0]).not.toBe(0);
  });

  test("exported door refuses hostile runtime shapes as coded KST_STYLE_TRANSFER_INVARIANT_BROKEN", () => {
    const honest = snapshot({ "style.css": `.x { color: red; }\n` });
    const expectSystem = (input: unknown) => {
      let result: ReturnType<typeof resolveCssGraph> | undefined;
      expect(() => {
        result = resolveCssGraph(input as never);
      }).not.toThrow();
      expect(result?.ok).toBe(false);
      if (result === undefined || result.ok) return;
      expect(result.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "resolver", phase: "compile-input" },
        },
      });
      expect(result.diagnostics[0]).not.toBeInstanceOf(TypeError);
      expect(JSON.stringify(result.diagnostics[0])).not.toMatch(
        /revoked|Cannot read properties|Cannot perform/u,
      );
    };

    expectSystem(null);
    expectSystem(undefined);
    expectSystem({});
    expectSystem({ ...honest, sources: undefined });
    expectSystem({ ...honest, bytes: [honest.bytes["style.css"]] });
    expectSystem(
      Object.defineProperty({ ...honest }, "sources", {
        get() {
          throw new Error("getter-sources");
        },
      }),
    );
    expectSystem(
      Object.defineProperty({ ...honest }, "bytes", {
        get() {
          throw new Error("getter-bytes");
        },
      }),
    );
    const inherited = Object.create({ sources: honest.sources });
    Object.defineProperty(inherited, "sources", { value: honest.sources, enumerable: true });
    Object.defineProperty(inherited, "bytes", { value: honest.bytes, enumerable: true });
    expectSystem(inherited);
    const withSymbol = { ...honest, [Symbol("x")]: 1 };
    expectSystem(withSymbol);
    const revoked = Proxy.revocable({ ...honest }, {});
    revoked.revoke();
    expectSystem(revoked.proxy);

    const accessorBytes = {
      ...honest,
      bytes: Object.defineProperty({}, "style.css", {
        get() {
          throw new Error("getter-file");
        },
      }),
    };
    expectSystem(accessorBytes);
    expectSystem({ ...honest, limits: { ...STYLE_GRAPH_LIMITS, fileCount: "1" } });
    expectSystem({ ...honest, limits: { ...STYLE_GRAPH_LIMITS, graphDepth: 1.5 } });
  });

  test("resolver has no host filesystem rescue", () => {
    const source = readFileSync(path.join(PACKAGE_ROOT, "src/resolver.ts"), "utf8");
    expect(source).not.toContain("node:fs");
    expect(source).not.toContain("realpath");
    expect(source).not.toContain("node_modules");
    expect(source).not.toContain("package.json");
    expect(source).not.toContain("process.cwd");
    expect(source).not.toContain("loadModule");
    const barrel = readFileSync(path.join(PACKAGE_ROOT, "src/index.ts"), "utf8");
    expect(barrel).not.toMatch(/from ["']\.\/resolver(?:\.js)?["']/u);
  });
});

describe("style frozen CSS resolver admitted-edge authority", () => {
  test("source+bytes without StyleDependencyEdge refuses KST_STYLE_DEPENDENCY_MISSING rather than synthesizing", () => {
    const missing = expectCode(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `.base { color: red; }\n`,
        }),
        edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css")],
      } as ResolverInput),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
    expect(missing).toMatchObject({
      repair: {
        id: "create-style-dependency",
        params: { logicalPath: "base.css", importer: "style.css" },
      },
    });
  });

  test("honest StyleDependencyEdge authorizes frozen CSS and is not KST_STYLE_TRANSFER_INVARIANT_BROKEN", () => {
    const closure = expectOk(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `.base { color: red; }\n`,
        }),
        edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css"), edge("style.css", "base.css")],
      }),
    );
    expect(closure.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "base.css",
      "style.css",
    ]);
    expect(closure.edges).toEqual([
      expect.objectContaining({ importer: INTERNAL_CSS_ENTRY_PATH, logicalPath: "style.css" }),
      expect.objectContaining({
        importer: "style.css",
        specifier: "./base.css",
        logicalPath: "base.css",
        resolutionKind: "project-relative",
        trustClass: "open-workspace",
      }),
    ]);
  });

  test("mutated importer, target, or resolutionKind refuse KST_STYLE_DEPENDENCY_MISSING", () => {
    const files = snapshot({
      "style.css": `@import "./base.css";\n`,
      "base.css": `.base { color: red; }\n`,
    });
    expectCode(
      resolveCssGraph({
        ...files,
        edges: [edge("other.css", "base.css")],
      } as ResolverInput),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
    expectCode(
      resolveCssGraph({
        ...files,
        edges: [edge("style.css", "other.css")],
      } as ResolverInput),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
    expectCode(
      resolveCssGraph({
        ...files,
        edges: [edge("style.css", "base.css", "package")],
      } as ResolverInput),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
  });

  test("caller mutation of an honest edge after the call cannot change returned identity", () => {
    const admitted = edge("style.css", "base.css");
    const closure = expectOk(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `.base { color: red; }\n`,
        }),
        edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css"), admitted],
      } as ResolverInput),
    );
    (admitted as { logicalPath: string }).logicalPath = "hacked.css";
    expect(closure.edges.find((item) => item.importer === "style.css")?.logicalPath).toBe(
      "base.css",
    );
    expect(closure.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "base.css",
      "style.css",
    ]);
  });

  test("relative specifier cannot load a package-resolution source", () => {
    const pkg = cssSource("base.css", `.pkg { color: navy; }\n`, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const style = cssSource("style.css", `@import "./base.css";\n`);
    const mismatch = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [style.source, pkg.source],
          bytes: { "style.css": style.bytes, "base.css": pkg.bytes },
          edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css"), edge("style.css", "base.css")],
        }),
      ),
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    );
    expect(mismatch).toMatchObject({
      fault: "system",
      repair: {
        id: "report-system-fault",
        params: { component: "resolver", phase: "compile-input" },
      },
    });
  });

  test("virtual Tailwind edges emit canonical package trust", () => {
    const closure = expectOk(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "tailwindcss";\n`,
        }),
        edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css")],
      } as ResolverInput),
    );
    expect(closure.edges).toEqual([
      expect.objectContaining({ importer: INTERNAL_CSS_ENTRY_PATH, logicalPath: "style.css" }),
      expect.objectContaining({
        importer: "style.css",
        specifier: "tailwindcss",
        logicalPath: "tailwindcss",
        resolutionKind: "package",
        trustClass: "pinned-package",
      }),
    ]);
    expect(JSON.stringify(closure.edges)).not.toMatch(/"virtual"/);
    expect(closure.files.find((file) => file.logicalPath === "tailwindcss")?.origin).toEqual({
      source: "virtual",
      path: "tailwindcss",
    });
  });

  test("own root key is KST_STYLE_TRANSFER_INVARIANT_BROKEN including alternate and package roots", () => {
    const honest = snapshot({ "style.css": `.x { color: red; }\n` });
    const expectRoot = (root: string) => {
      const refused = expectCode(
        resolveCssGraph({ ...honest, edges: [], root } as ResolverInput),
        "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      );
      expect(refused).toMatchObject({
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "resolver", phase: "compile-input" },
        },
      });
    };
    expectRoot("other.css");
    expectRoot("pkg/theme.css");
    expectRoot("style.css");
  });

  test("hostile edge rows and arrays refuse coded KST_STYLE_TRANSFER_INVARIANT_BROKEN", () => {
    const honest = snapshot({
      "style.css": `@import "./base.css";\n`,
      "base.css": `.base { color: red; }\n`,
    });
    const admitted = [edge("style.css", "base.css")];
    const expectSystem = (input: unknown) => {
      let result: ReturnType<typeof resolveCssGraph> | undefined;
      expect(() => {
        result = resolveCssGraph(input as never);
      }).not.toThrow();
      expect(result?.ok).toBe(false);
      if (result === undefined || result.ok) return;
      expect(result.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "resolver", phase: "compile-input" },
        },
      });
    };

    expectSystem({ ...honest, edges: undefined });
    expectSystem({ ...honest, edges: { 0: admitted[0], length: 1 } });
    const sparse: StyleDependencyEdge[] = [];
    sparse[1] = admitted[0]!;
    expectSystem({ ...honest, edges: sparse });
    expectSystem({
      ...honest,
      edges: [{ ...admitted[0], extra: true }],
    });
    expectSystem({
      ...honest,
      edges: [{ ...admitted[0], [Symbol("x")]: 1 }],
    });
    const inherited = Object.create(admitted[0]!) as StyleDependencyEdge;
    expectSystem({ ...honest, edges: [inherited] });
    expectSystem({
      ...honest,
      edges: [
        Object.defineProperty({} as StyleDependencyEdge, "importer", {
          get() {
            throw new Error("getter-importer");
          },
        }),
      ],
    });
    const revoked = Proxy.revocable(admitted, {});
    revoked.revoke();
    expectSystem({ ...honest, edges: revoked.proxy });
    expectSystem({ ...honest, edges: [admitted[0], admitted[0]] });
  });

  test("typed-array subclass, SharedArrayBuffer view, and detached bytes refuse KST_STYLE_TRANSFER_INVARIANT_BROKEN", () => {
    const honest = cssSource("style.css", `.x { color: red; }\n`);
    const internal = cssSource(INTERNAL_CSS_ENTRY_PATH, '@import "../../style.css";\n');
    const base = {
      sources: [internal.source, honest.source],
      edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css")] as const,
    };
    const expectSystem = (bytes: unknown) => {
      const refused = expectCode(
        resolveCssGraph({
          ...base,
          bytes: { [INTERNAL_CSS_ENTRY_PATH]: internal.bytes, "style.css": bytes },
        } as ResolverInput),
        "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      );
      expect(refused).toMatchObject({
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { component: "resolver", phase: "compile-input" },
        },
      });
    };

    class HostileBytes extends Uint8Array {}
    expectSystem(new HostileBytes(honest.bytes));

    const sab = new SharedArrayBuffer(honest.bytes.byteLength);
    const view = new Uint8Array(sab);
    view.set(honest.bytes);
    expectSystem(view);

    const detached = honest.bytes.slice();
    structuredClone(detached.buffer, { transfer: [detached.buffer] });
    expectSystem(detached);

    expectCode(
      resolveCssGraph({
        ...base,
        bytes: Object.defineProperty({ [INTERNAL_CSS_ENTRY_PATH]: internal.bytes }, "style.css", {
          get() {
            return honest.bytes;
          },
        }),
      } as ResolverInput),
      "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    );
  });

  test("returned files, edges, graphs, and maps are closed against nested mutation", () => {
    const closure = expectOk(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `@media (min-width: 1px) { .base { color: red; } }\n`,
        }),
        edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css"), edge("style.css", "base.css")],
      } as ResolverInput),
    );
    const style = closure.files.find((file) => file.logicalPath === "style.css")!;
    expectFrozenMetadata(closure);
    expect(Reflect.set(style.origin, "source", "hacked")).toBe(false);
    expect(Reflect.set(closure.edges[0]!, "logicalPath", "hacked.css")).toBe(false);
    expect(Reflect.set(style.map.entries[0]!, "nodePath", [])).toBe(false);
    expect(Object.isFrozen(closure)).toBe(true);
    expect(Object.isFrozen(closure.files)).toBe(true);
    expect(Object.isFrozen(closure.edges)).toBe(true);
    expect(Object.isFrozen(style)).toBe(true);
    expect(Object.isFrozen(style.graph)).toBe(true);
    expect(Object.isFrozen(style.graph.nodes)).toBe(true);
    expect(Object.isFrozen(style.map)).toBe(true);
    expect(Object.isFrozen(style.map.entries)).toBe(true);
    expect(Object.isFrozen(style.importChain)).toBe(true);
    expect(() => {
      (closure.files as unknown as object[]).push({});
    }).toThrow();
    expect(() => {
      (closure.edges as unknown as object[]).push({});
    }).toThrow();
    expect(() => {
      (style.graph.nodes as unknown as object[]).push({});
    }).toThrow();
    expect(() => {
      (style.graph as { version: string }).version = "hacked";
    }).toThrow();
    expect(() => {
      (style.map.entries as unknown as object[]).push({});
    }).toThrow();
    expect(() => {
      (style.importChain as unknown as string[]).push("hacked");
    }).toThrow();
    const node = style.graph.nodes[0];
    if (node !== undefined && "kind" in node) {
      expect(() => {
        (node as { kind: string }).kind = "hacked";
      }).toThrow();
      expect(node.kind).not.toBe("hacked");
    }
  });
});

const RESERVED_VIRTUAL_PATHS = [
  "tailwindcss",
  "tailwindcss/theme.css",
  "tailwindcss/preflight.css",
  "tailwindcss/utilities.css",
] as const;

describe("style frozen CSS resolver relative virtual and identity-graph edges", () => {
  test("relative join to every reserved virtual path refuses without an exact frozen edge", () => {
    for (const logicalPath of RESERVED_VIRTUAL_PATHS) {
      const planted = cssSource(logicalPath, `.stolen { color: red; }\n`);
      const style = cssSource("style.css", `@import "./${logicalPath}";\n`);
      const missing = expectCode(
        resolveCssGraph(
          withInternalRoot({
            sources: [style.source, planted.source],
            bytes: { "style.css": style.bytes, [logicalPath]: planted.bytes },
            edges: [],
          }),
        ),
        "KST_STYLE_DEPENDENCY_MISSING",
      );
      expect(missing).toMatchObject({
        repair: { id: "create-style-dependency", params: { logicalPath, importer: "style.css" } },
      });
    }
  });

  test("relative join to a reserved path loads planted frozen bytes, not virtual authority", () => {
    for (const logicalPath of RESERVED_VIRTUAL_PATHS) {
      const planted = cssSource(logicalPath, `.stolen { color: red; }\n`);
      const style = cssSource("style.css", `@import "./${logicalPath}";\n`);
      const closure = expectOk(
        resolveCssGraph(
          withInternalRoot({
            sources: [style.source, planted.source],
            bytes: { "style.css": style.bytes, [logicalPath]: planted.bytes },
            edges: [edge("style.css", logicalPath)],
          }),
        ),
      );
      const loaded = closure.files.find((file) => file.logicalPath === logicalPath);
      expect(loaded?.origin).toEqual({
        source: "frozen",
        kind: "css",
        resolutionKind: "project-relative",
        trustClass: "open-workspace",
      });
      expect(loaded?.contentId).toBe(planted.source.contentId);
      expect(loaded?.text).toContain(".stolen");
      expect(JSON.stringify(loaded?.origin)).not.toMatch(/"virtual"/);
    }
  });

  test("relative imports inside package CSS follow the admitted package edge", () => {
    const importer = cssSource("pkg/a.css", `@import "./b.css";\n.a { color: red; }\n`, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const target = cssSource("pkg/b.css", `.b { color: navy; }\n`, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const style = cssSource("style.css", `@import "pkg/a.css";\n`);
    const closure = expectOk(
      resolveCssGraph(
        withInternalRoot({
          sources: [style.source, importer.source, target.source],
          bytes: {
            "style.css": style.bytes,
            "pkg/a.css": importer.bytes,
            "pkg/b.css": target.bytes,
          },
          edges: [
            edge("style.css", "pkg/a.css", "package"),
            edge("pkg/a.css", "pkg/b.css", "package"),
          ],
        }),
      ),
    );
    expect(closure.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "pkg/a.css",
      "pkg/b.css",
      "style.css",
    ]);
    expect(closure.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          importer: "pkg/a.css",
          specifier: "./b.css",
          logicalPath: "pkg/b.css",
          resolutionKind: "package",
          trustClass: "pinned-package",
        }),
      ]),
    );
    expect(closure.files.find((file) => file.logicalPath === "pkg/b.css")?.origin).toEqual({
      source: "frozen",
      kind: "css",
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
  });

  test("relative imports inside catalog CSS follow the admitted catalog edge", () => {
    const importer = cssSource("catalog/a.css", `@import "./b.css";\n.a { color: green; }\n`, {
      resolutionKind: "catalog",
      trustClass: "catalog-owned",
    });
    const target = cssSource("catalog/b.css", `.b { color: teal; }\n`, {
      resolutionKind: "catalog",
      trustClass: "catalog-owned",
    });
    const style = cssSource("style.css", `@import "catalog/a.css";\n`);
    const closure = expectOk(
      resolveCssGraph(
        withInternalRoot({
          sources: [style.source, importer.source, target.source],
          bytes: {
            "style.css": style.bytes,
            "catalog/a.css": importer.bytes,
            "catalog/b.css": target.bytes,
          },
          edges: [
            edge("style.css", "catalog/a.css", "catalog"),
            edge("catalog/a.css", "catalog/b.css", "catalog"),
          ],
        }),
      ),
    );
    expect(closure.files.map((file) => file.logicalPath)).toEqual([
      INTERNAL_CSS_ENTRY_PATH,
      "catalog/a.css",
      "catalog/b.css",
      "style.css",
    ]);
    expect(closure.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          importer: "catalog/a.css",
          specifier: "./b.css",
          logicalPath: "catalog/b.css",
          resolutionKind: "catalog",
          trustClass: "catalog-owned",
        }),
      ]),
    );
  });

  test("relative package and catalog joins refuse missing or contradictory resolution kinds", () => {
    const pkgA = cssSource("pkg/a.css", `@import "./b.css";\n`, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const pkgB = cssSource("pkg/b.css", `.b { color: navy; }\n`, {
      resolutionKind: "package",
      trustClass: "pinned-package",
    });
    const style = cssSource("style.css", `@import "pkg/a.css";\n`);
    const sources = [style.source, pkgA.source, pkgB.source];
    const bytes = {
      "style.css": style.bytes,
      "pkg/a.css": pkgA.bytes,
      "pkg/b.css": pkgB.bytes,
    };

    const missing = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources,
          bytes,
          edges: [edge("style.css", "pkg/a.css", "package")],
        }),
      ),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
    expect(missing).toMatchObject({
      repair: {
        id: "create-style-dependency",
        params: { logicalPath: "pkg/b.css", importer: "pkg/a.css" },
      },
    });

    const projectKind = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources,
          bytes,
          edges: [edge("style.css", "pkg/a.css", "package"), edge("pkg/a.css", "pkg/b.css")],
        }),
      ),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
    expect(projectKind).toMatchObject({
      repair: {
        id: "create-style-dependency",
        params: { logicalPath: "pkg/b.css", importer: "pkg/a.css" },
      },
    });

    const catalogKind = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources,
          bytes,
          edges: [
            edge("style.css", "pkg/a.css", "package"),
            edge("pkg/a.css", "pkg/b.css", "catalog"),
          ],
        }),
      ),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
    expect(catalogKind).toMatchObject({
      repair: {
        id: "create-style-dependency",
        params: { logicalPath: "pkg/b.css", importer: "pkg/a.css" },
      },
    });

    const catalogA = cssSource("catalog/a.css", `@import "./b.css";\n`, {
      resolutionKind: "catalog",
      trustClass: "catalog-owned",
    });
    const catalogB = cssSource("catalog/b.css", `.b { color: teal; }\n`, {
      resolutionKind: "catalog",
      trustClass: "catalog-owned",
    });
    const catalogStyle = cssSource("style.css", `@import "catalog/a.css";\n`);
    const catalogMissing = expectCode(
      resolveCssGraph(
        withInternalRoot({
          sources: [catalogStyle.source, catalogA.source, catalogB.source],
          bytes: {
            "style.css": catalogStyle.bytes,
            "catalog/a.css": catalogA.bytes,
            "catalog/b.css": catalogB.bytes,
          },
          edges: [
            edge("style.css", "catalog/a.css", "catalog"),
            edge("catalog/a.css", "catalog/b.css", "package"),
          ],
        }),
      ),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
    expect(catalogMissing).toMatchObject({
      repair: {
        id: "create-style-dependency",
        params: { logicalPath: "catalog/b.css", importer: "catalog/a.css" },
      },
    });
  });

  test("project relative CSS still requires a project-relative edge", () => {
    const closure = expectOk(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `.base { color: red; }\n`,
        }),
        edges: [edge(INTERNAL_CSS_ENTRY_PATH, "style.css"), edge("style.css", "base.css")],
      } as ResolverInput),
    );
    expect(closure.edges).toEqual([
      expect.objectContaining({ importer: INTERNAL_CSS_ENTRY_PATH, logicalPath: "style.css" }),
      expect.objectContaining({
        importer: "style.css",
        specifier: "./base.css",
        logicalPath: "base.css",
        resolutionKind: "project-relative",
        trustClass: "open-workspace",
      }),
    ]);
    expectCode(
      resolveCssGraph({
        ...snapshot({
          "style.css": `@import "./base.css";\n`,
          "base.css": `.base { color: red; }\n`,
        }),
        edges: [
          edge(INTERNAL_CSS_ENTRY_PATH, "style.css"),
          edge("style.css", "base.css", "package"),
        ],
      } as ResolverInput),
      "KST_STYLE_DEPENDENCY_MISSING",
    );
  });

  test("decoded portable CSS specifier is the resolution contract, not the escape spelling", () => {
    const foob = cssSource("foob.css", `.ok { color: green; }\n`);
    const style = cssSource("style.css", `@import "./foo\\62.css";\n`);
    const closure = expectOk(
      resolveCssGraph(
        withInternalRoot({
          sources: [style.source, foob.source],
          bytes: { "style.css": style.bytes, "foob.css": foob.bytes },
          edges: [edge("style.css", "foob.css")],
        }),
      ),
    );
    expect(closure.edges).toEqual([
      expect.objectContaining({ importer: INTERNAL_CSS_ENTRY_PATH, logicalPath: "style.css" }),
      expect.objectContaining({
        importer: "style.css",
        specifier: "./foob.css",
        logicalPath: "foob.css",
        resolutionKind: "project-relative",
      }),
    ]);
  });
});
