import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { describe, expect, test } from "vitest";

import { normalizeStylesheetSyntax } from "../src/stylesheet-nf";
import {
  authoredSpanForNodePath,
  parseCssGraph,
  printCssGraph,
  utf8OffsetTable,
  CSS_GRAPH_VERSION,
  CSS_SPAN_MAP_VERSION,
  CssGraphError,
  cssGraphIdOf,
  type CssByteSpan,
  type CssGraph,
} from "../src/css-graph";

const utf8 = new TextEncoder();
const utf8Text = new TextDecoder();

function utf8Slice(source: string, span: CssByteSpan): string {
  return utf8Text.decode(utf8.encode(source).subarray(span.start, span.end));
}

function roundTripGraph(source: string) {
  const first = parseCssGraph({ source });
  expect(first.ok).toBe(true);
  if (!first.ok) return first;
  const printed = printCssGraph(first.value.graph);
  const second = parseCssGraph({ source: printed });
  expect(second.ok).toBe(true);
  if (!second.ok) return second;
  expect(second.value.graph).toEqual(first.value.graph);
  expect(cssGraphIdOf(second.value.graph)).toBe(cssGraphIdOf(first.value.graph));
  for (const entry of second.value.map.entries) {
    expect(entry.authored).toEqual(entry.canonical);
  }
  return first;
}

describe("style CSS graph", () => {
  test("keeps import modifiers and source(none) that v1 drops", () => {
    const source = `@import "tailwindcss" source(none);\n@import "./base.css" layer(base);\n`;
    const parsed = roundTripGraph(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.graph.version).toBe("css-graph-v1");
    expect(parsed.value.graph.version).toBe(CSS_GRAPH_VERSION);
    expect(parsed.value.graph.version).not.toBe("stylesheet-nf-v1");
    expect(parsed.value.graph.nodes).toEqual([
      {
        kind: "import",
        specifier: "tailwindcss",
        specifierForm: "string",
        modifiers: [{ kind: "source", value: { type: "none" } }],
      },
      {
        kind: "import",
        specifier: "./base.css",
        specifierForm: "string",
        modifiers: [{ kind: "layer", name: "base" }],
      },
    ]);

    const v1 = normalizeStylesheetSyntax(source);
    expect(v1.ok).toBe(true);
    if (!v1.ok) return;
    expect(v1.value.nf.version).toBe("stylesheet-nf-v1");
    expect(v1.value.nf.nodes.map((node) => node.kind)).toEqual(["at-rule", "at-rule"]);
    expect(v1.value.nf.nodes.some((node) => node.kind === "import")).toBe(false);
  });

  test("maps a nested at-rule with no params and no body: a block custom variant's @slot", () => {
    // Printed last in its block, `@slot` has no semicolon, and the reparse gives it no end.
    const source = `@custom-variant hocus {\n  &:where(:hover, :focus) {\n    @slot;\n  }\n}\n`;
    const parsed = roundTripGraph(source);
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    if (!parsed.ok) return;
    const slot = parsed.value.map.entries.find((entry) => entry.nodePath.join(".") === "0.0.0")!;
    expect(utf8Slice(source, slot.authored)).toBe("@slot;");
  });

  test("distinguishes url() imports from string @reference", () => {
    const source = `@import url("./base.css");\n@reference "./base.css";\n@reference "pkg/theme.css";\n`;
    const parsed = roundTripGraph(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.graph.nodes).toEqual([
      {
        kind: "import",
        specifier: "./base.css",
        specifierForm: "url",
        modifiers: [],
      },
      {
        kind: "reference",
        specifier: "./base.css",
        specifierForm: "string",
        modifiers: [],
      },
      {
        kind: "reference",
        specifier: "pkg/theme.css",
        specifierForm: "string",
        modifiers: [],
      },
    ]);
    expect(printCssGraph(parsed.value.graph)).toContain('url("./base.css")');
    expect(printCssGraph(parsed.value.graph)).not.toMatch(/@import\s+"\.\/base\.css"/);

    const v1 = normalizeStylesheetSyntax(source);
    expect(v1.ok).toBe(true);
    if (!v1.ok) return;
    expect(v1.value.nf.nodes.map((node) => node.kind)).toEqual(["at-rule", "at-rule", "at-rule"]);
  });

  test("round-trips ordinary nested CSS and standard at-rules with a stable graph id", () => {
    const source = `.card {
  display: grid;
  --color-accent: oklch(0.7 0.1 200);
  &:hover { color: var(--color-accent); }
}
@layer base { html { color: black; } }
@media (min-width: 600px) { .card { padding: 1rem; } }
@supports (display: grid) { .card { display: grid; } }
@container (min-width: 20rem) { .card { font-size: 1.2rem; } }
@keyframes fade { from { opacity: 0; } to { opacity: 1; } }
@font-face { font-family: Test; src: url("./test.woff2"); }
@property --color-accent {
  syntax: "<color>";
  inherits: false;
  initial-value: red;
}
`;
    const parsed = roundTripGraph(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const kinds = parsed.value.graph.nodes.map((node) =>
      node.kind === "at-rule" ? `@${node.name}` : node.kind,
    );
    expect(kinds).toEqual([
      "rule",
      "@layer",
      "@media",
      "@supports",
      "@container",
      "@keyframes",
      "@font-face",
      "@property",
    ]);
    const card = parsed.value.graph.nodes[0];
    expect(card).toMatchObject({
      kind: "rule",
      selector: ".card",
    });
    if (card?.kind !== "rule") return;
    expect(card.nodes).toEqual([
      { kind: "declaration", property: "display", value: "grid", important: false },
      {
        kind: "declaration",
        property: "--color-accent",
        value: "oklch(0.7 0.1 200)",
        important: false,
      },
      {
        kind: "rule",
        selector: "&:hover",
        nodes: [
          {
            kind: "declaration",
            property: "color",
            value: "var(--color-accent)",
            important: false,
          },
        ],
      },
    ]);
    const media = parsed.value.graph.nodes[2];
    expect(media).toMatchObject({ kind: "at-rule", name: "media", params: "(min-width: 600px)" });
    const id = cssGraphIdOf(parsed.value.graph);
    expect(id).toMatch(new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`));
    expect(cssGraphIdOf(parsed.value.graph)).toBe(id);
    expect(parsed.value.map.version).toBe(CSS_SPAN_MAP_VERSION);
    expect(parsed.value.map.logicalPath).toBe("style.css");
  });

  test("a repeated parse of one path and text returns the retained frozen result", () => {
    const source = ".a { color: red; }\n@media (width > 1px) { .b { color: blue; } }\n";
    const first = parseCssGraph({ source, logicalPath: "src/retained.css" });
    const bytes = parseCssGraph({
      source: new TextEncoder().encode(source),
      logicalPath: "src/retained.css",
    });
    const otherPath = parseCssGraph({ source, logicalPath: "src/other.css" });
    if (!first.ok || !otherPath.ok) throw new Error("expected accepted parses");
    expect(bytes).toBe(first);
    expect(otherPath).not.toBe(first);
    expect(otherPath.value.graph).toEqual(first.value.graph);
    expect(Object.isFrozen(first.value.graph.nodes[0])).toBe(true);
    expect(Object.isFrozen(first.value.map.entries)).toBe(true);
  });

  test("comments and layout trivia do not move graph identity", () => {
    const compact = `@import "tailwindcss";\n.card{display:grid}\n`;
    const formatted = `/* banner */
@import 'tailwindcss' ;
.card {
  /* nested */
  display : grid ;
}
`;
    const a = parseCssGraph({ source: compact });
    const b = parseCssGraph({ source: formatted });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(b.value.graph).toEqual(a.value.graph);
    expect(cssGraphIdOf(b.value.graph)).toBe(cssGraphIdOf(a.value.graph));
    expect(b.value.acceptedSource).toBe(formatted);
    expect(a.value.acceptedSource).toBe(compact);
    expect(b.value.map.entries.map((entry) => entry.authored)).not.toEqual(
      a.value.map.entries.map((entry) => entry.authored),
    );
    expect(b.value.map.authoredUtf8ByteLength).not.toBe(a.value.map.authoredUtf8ByteLength);
  });

  test("the span map keeps one exact authored span per declaration, even between duplicates", () => {
    const unique = parseCssGraph({ source: `.card {\n  color: blue;\n}\n` });
    expect(unique.ok).toBe(true);
    if (!unique.ok) return;
    const uniqueDecl = unique.value.map.entries.find(
      (entry) => entry.nodePath.length === 2 && entry.nodePath[0] === 0 && entry.nodePath[1] === 0,
    );
    expect(uniqueDecl).toBeDefined();
    expect(utf8Slice(unique.value.acceptedSource, uniqueDecl!.authored)).toBe("color: blue;");
    expect(authoredSpanForNodePath(unique.value.map, [0, 0])).toEqual(uniqueDecl!.authored);

    const duplicates = `.a { color: red; }\n/* color: red; nearby trivia */\n.b { color: red; }\n`;
    const parsed = parseCssGraph({ source: duplicates });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const first = authoredSpanForNodePath(parsed.value.map, [0, 0]);
    const second = authoredSpanForNodePath(parsed.value.map, [1, 0]);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first!.end).toBeLessThanOrEqual(second!.start);
    expect(utf8Slice(parsed.value.acceptedSource, first!)).toBe("color: red;");
    expect(utf8Slice(parsed.value.acceptedSource, second!)).toBe("color: red;");
  });

  test("authored spans are UTF-8 byte offsets, not JS string indices", () => {
    const source = `.hero { content: "café😀"; }`;
    expect(utf8.encode(source).byteLength).not.toBe(source.length);
    const parsed = parseCssGraph({ source, logicalPath: "app/hero.css" });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.map.authoredUtf8ByteLength).toBe(utf8.encode(source).byteLength);
    expect(parsed.value.map.authoredUtf8ByteLength).not.toBe(source.length);
    expect(parsed.value.map.logicalPath).toBe("app/hero.css");
    const decl = parsed.value.map.entries.find((entry) => entry.nodePath.length === 2);
    expect(decl).toBeDefined();
    expect(utf8Slice(parsed.value.acceptedSource, decl!.authored)).toContain("café😀");
    expect(decl!.authored.end).toBeGreaterThan(source.length);
  });

  test("the UTF-8 offset table equals encoding each UTF-16 prefix", () => {
    for (const source of [
      "",
      "abc",
      "caf\u00e9",
      "\u07ff\u0800",
      "a\ud83d\ude00b",
      "\ud83d\ude00\ud83d\ude00",
      "\ud800",
      "\udc00x",
      "x\ud800\ud800",
      "\udbff\udfff",
      `.hero { content: "caf\u00e9\ud83d\ude00"; }`,
    ]) {
      const table = utf8OffsetTable(source);
      expect(table.length).toBe(source.length + 1);
      for (let offset = 0; offset <= source.length; offset += 1) {
        expect(table[offset]).toBe(utf8.encode(source.slice(0, offset)).byteLength);
      }
    }
  });

  test("parses @config/@plugin/@source as syntax and leaves 2c refusals unemitted", () => {
    const source = `@config "tailwind.config.js";
@plugin "x";
@source "../app";
@source inline("a b");
`;
    const parsed = roundTripGraph(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.graph.nodes).toEqual([
      { kind: "at-rule", name: "config", params: '"tailwind.config.js"' },
      { kind: "at-rule", name: "plugin", params: '"x"' },
      { kind: "at-rule", name: "source", params: '"../app"' },
      { kind: "at-rule", name: "source", params: 'inline("a b")' },
    ]);
    expect(JSON.stringify(parsed)).not.toMatch(
      /KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED|KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED|KST_TAILWIND_SOURCE_DIRECTIVE_UNSUPPORTED/,
    );
  });

  test("invalid UTF-8 and CSS are KST_STYLESHEET_SYNTAX_INVALID without widening the live refusal surface", () => {
    const invalidCss = parseCssGraph({
      source: ".card {",
      logicalPath: "app/style.css",
    });
    expect(invalidCss.ok).toBe(false);
    if (invalidCss.ok) return;
    expect(invalidCss.diagnostics).toHaveLength(1);
    expect(invalidCss.diagnostics[0]).toMatchObject({
      code: "KST_STYLESHEET_SYNTAX_INVALID",
      fault: "user",
      category: "stylesheet-syntax",
      primarySite: { path: "app/style.css" },
      repair: {
        id: "fix-stylesheet-syntax",
        params: { path: "app/style.css" },
      },
    });
    expect(invalidCss.diagnostics[0]?.code).not.toBe("KST_STYLE_DEPENDENCY_MISSING");

    const invalidUtf8 = parseCssGraph({ source: Uint8Array.of(0xff) });
    expect(invalidUtf8.ok).toBe(false);
    if (invalidUtf8.ok) return;
    expect(invalidUtf8.diagnostics).toHaveLength(1);
    expect(invalidUtf8.diagnostics[0]).toMatchObject({
      code: "KST_STYLESHEET_SYNTAX_INVALID",
      fault: "user",
      category: "stylesheet-syntax",
      repair: { id: "fix-stylesheet-syntax" },
    });
    expect(invalidUtf8.diagnostics[0]?.message.toLowerCase()).toMatch(/utf-8/);
  });

  test("CSS hex escapes above U+10FFFF and surrogates become U+FFFD without RangeError", () => {
    const cases = [
      { source: `@import "\\110000";\n`, form: "string" as const },
      { source: `@import "\\FFFFFF";\n`, form: "string" as const },
      { source: `@import url(\\110000);\n`, form: "url" as const },
      { source: `@import "x" source("\\110000");\n`, form: "string" as const },
      { source: `@import "\\D800";\n`, form: "string" as const },
    ];
    for (const fixture of cases) {
      let parsed: ReturnType<typeof parseCssGraph> | undefined;
      expect(() => {
        parsed = parseCssGraph({ source: fixture.source });
      }).not.toThrow();
      expect(parsed?.ok).toBe(true);
      if (parsed === undefined || !parsed.ok) return;
      const node = parsed.value.graph.nodes[0];
      expect(node).toMatchObject({ kind: "import", specifierForm: fixture.form });
      if (node?.kind !== "import") return;
      if (fixture.source.includes("source(")) {
        expect(node.modifiers).toEqual([
          { kind: "source", value: { type: "path", path: "\uFFFD" } },
        ]);
      } else {
        expect(node.specifier).toBe("\uFFFD");
      }
      expect(printCssGraph(parsed.value.graph)).toBeDefined();
    }

    const validMax = parseCssGraph({ source: `@import "\\10FFFF";\n` });
    expect(validMax.ok).toBe(true);
    if (!validMax.ok) return;
    const maxNode = validMax.value.graph.nodes[0];
    expect(maxNode).toMatchObject({ kind: "import", specifier: "\u{10FFFF}" });

    const nul = parseCssGraph({ source: `@import "\\0";\n` });
    expect(nul.ok).toBe(true);
    if (!nul.ok) return;
    const nulNode = nul.value.graph.nodes[0];
    expect(nulNode).toMatchObject({ kind: "import", specifier: "\uFFFD" });
  });

  test("every span map entry has an ordered canonical range", () => {
    const source = `.a { color: red; }\n.b { color: blue; }\n`;
    const parsed = parseCssGraph({ source });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.map.entries.length).toBeGreaterThan(1);
    for (const entry of parsed.value.map.entries) {
      expect(entry.canonical).not.toEqual({ start: 0, end: 0 });
      expect(entry.canonical.end).toBeGreaterThanOrEqual(entry.canonical.start);
    }
  });

  test("exported parse/print/id/span doors refuse hostile input as coded KST_STYLE_TRANSFER_INVARIANT_BROKEN", () => {
    const honest = parseCssGraph({ source: `.x { color: red; }\n` });
    expect(honest.ok).toBe(true);
    if (!honest.ok) return;
    const honestGraph = honest.value.graph;
    const honestMap = honest.value.map;
    const honestPrint = printCssGraph(honestGraph);
    const honestId = cssGraphIdOf(honestGraph);

    const expectParseSystem = (input: unknown) => {
      let result: ReturnType<typeof parseCssGraph> | undefined;
      expect(() => {
        result = parseCssGraph(input as never);
      }).not.toThrow();
      expect(result?.ok).toBe(false);
      if (result === undefined || result.ok) return;
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]).toMatchObject({
        code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
        fault: "system",
        category: "transfer-coherence",
        repair: { id: "report-system-fault" },
      });
      expect(result.diagnostics[0]?.code).not.toBe("KST_STYLESHEET_SYNTAX_INVALID");
    };

    const expectHelperSystem = (run: () => unknown) => {
      let thrown: unknown;
      try {
        run();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({
        name: "CssGraphError",
        code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
        fault: "system",
        repair: { id: "report-system-fault" },
      });
      expect(thrown).not.toBeInstanceOf(RangeError);
      expect(thrown).not.toBeInstanceOf(TypeError);
      if (thrown instanceof Error) {
        expect(thrown.message).toMatch(/^KST_STYLE_TRANSFER_INVARIANT_BROKEN\b/);
        expect(thrown.message).not.toMatch(/revoked|Cannot read properties|Cannot perform/u);
      }
    };

    expectParseSystem(null);
    expectParseSystem(undefined);
    expectParseSystem({});
    expectParseSystem({ source: undefined });
    expectParseSystem({ source: 123 });
    expectParseSystem({ source: [0xff] });
    expectParseSystem({ source: { 0: 65 } });
    expectParseSystem({ source: Symbol("css") });
    expectParseSystem(
      Object.defineProperty({}, "source", {
        get() {
          throw new Error("getter-source");
        },
      }),
    );
    expectParseSystem(
      Object.defineProperty({ source: ".x{}" }, "logicalPath", {
        get() {
          throw new Error("getter-path");
        },
      }),
    );
    const revokedInput = Proxy.revocable({ source: ".x{}" }, {});
    revokedInput.revoke();
    expectParseSystem(revokedInput.proxy);

    expectHelperSystem(() => printCssGraph(null as never));
    expectHelperSystem(() => cssGraphIdOf(null as never));
    expectHelperSystem(() => authoredSpanForNodePath(null as never, [0]));
    const revokedGraph = Proxy.revocable({ ...honestGraph }, {});
    revokedGraph.revoke();
    expectHelperSystem(() => printCssGraph(revokedGraph.proxy as never));

    const unknownKind = {
      version: honestGraph.version,
      nodes: [...honestGraph.nodes, { kind: "not-a-node" }],
    };
    expectHelperSystem(() => printCssGraph(unknownKind as never));
    expectHelperSystem(() => cssGraphIdOf(unknownKind as never));
    expect(printCssGraph(honestGraph)).toBe(honestPrint);
    expect(cssGraphIdOf(honestGraph)).toBe(honestId);
    expect(authoredSpanForNodePath(honestMap, [0])).toEqual(honestMap.entries[0]?.authored);
  });

  test("CSS string encoding round-trips controls, NUL, quotes, and Unicode with stable graph ids", () => {
    const controls = [
      { hex: "a", char: "\n" },
      { hex: "9", char: "\t" },
      { hex: "c", char: "\f" },
      { hex: "10", char: "\u0010" },
    ] as const;
    const forms: ReadonlyArray<{
      readonly label: string;
      readonly source: (escaped: string) => string;
      readonly read: (graph: CssGraph) => string | undefined;
    }> = [
      {
        label: "import-string",
        source: (escaped) => `@import "${escaped}";\n`,
        read: (graph) => {
          const node = graph.nodes[0];
          return node?.kind === "import" && node.specifierForm === "string"
            ? node.specifier
            : undefined;
        },
      },
      {
        label: "import-url",
        source: (escaped) => `@import url("${escaped}");\n`,
        read: (graph) => {
          const node = graph.nodes[0];
          return node?.kind === "import" && node.specifierForm === "url"
            ? node.specifier
            : undefined;
        },
      },
      {
        label: "reference",
        source: (escaped) => `@reference "${escaped}";\n`,
        read: (graph) => {
          const node = graph.nodes[0];
          return node?.kind === "reference" ? node.specifier : undefined;
        },
      },
      {
        label: "source-path",
        source: (escaped) => `@import "x" source("${escaped}");\n`,
        read: (graph) => {
          const node = graph.nodes[0];
          if (node?.kind !== "import") return undefined;
          const modifier = node.modifiers[0];
          return modifier?.kind === "source" && modifier.value.type === "path"
            ? modifier.value.path
            : undefined;
        },
      },
    ];

    for (const control of controls) {
      const escaped = `\\${control.hex} `;
      for (const form of forms) {
        const parsed = roundTripGraph(form.source(escaped));
        expect(parsed.ok, `${form.label} ${control.hex}`).toBe(true);
        if (!parsed.ok) return;
        expect(form.read(parsed.value.graph), `${form.label} ${control.hex}`).toBe(control.char);
        const printed = printCssGraph(parsed.value.graph);
        expect(printed, `${form.label} ${control.hex}`).toContain(`\\${control.hex} `);
        expect(printed, `${form.label} ${control.hex}`).not.toContain(JSON.stringify(control.char));
      }
    }

    const literals = [
      { source: `@import "say \\"hi\\"";\n`, expected: 'say "hi"' },
      { source: `@import "a\\\\b";\n`, expected: "a\\b" },
      { source: `@import "\\a 0";\n`, expected: "\n0" },
      { source: `@import "\\a a";\n`, expected: "\na" },
      { source: `@import "café😀";\n`, expected: "café😀" },
    ] as const;
    for (const fixture of literals) {
      const parsed = roundTripGraph(fixture.source);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const node = parsed.value.graph.nodes[0];
      expect(node).toMatchObject({ kind: "import", specifier: fixture.expected });
    }

    const escapedNul = roundTripGraph(`@import "\\0";\n`);
    expect(escapedNul.ok).toBe(true);
    if (!escapedNul.ok) return;
    expect(escapedNul.value.graph.nodes[0]).toMatchObject({
      kind: "import",
      specifier: "\uFFFD",
    });

    const rawNulSource = `@import "${"\u0000"}";\n`;
    const rawNul = parseCssGraph({ source: rawNulSource });
    expect(rawNul.ok).toBe(true);
    if (!rawNul.ok) return;
    expect(rawNul.value.graph.nodes[0]).toMatchObject({
      kind: "import",
      specifier: "\uFFFD",
    });
    const rawPrinted = printCssGraph(rawNul.value.graph);
    expect(rawPrinted).not.toMatch(/\\u0000/);
    const rawSecond = parseCssGraph({ source: rawPrinted });
    expect(rawSecond.ok).toBe(true);
    if (!rawSecond.ok) return;
    expect(rawSecond.value.graph).toEqual(rawNul.value.graph);
    expect(cssGraphIdOf(rawSecond.value.graph)).toBe(cssGraphIdOf(rawNul.value.graph));

    const rawBytes = parseCssGraph({ source: utf8.encode(rawNulSource) });
    expect(rawBytes.ok).toBe(true);
    if (!rawBytes.ok) return;
    expect(rawBytes.value.graph.nodes[0]).toMatchObject({
      kind: "import",
      specifier: "\uFFFD",
    });
  });

  test("KST_STYLE_TRANSFER_INVARIANT_BROKEN repair includes registered phase and nonportable logicalPath never leaks into typed repair", () => {
    const hostile = "../not-portable.css";
    const parseRefused = parseCssGraph({
      source: `.x { color: red; }\n`,
      logicalPath: hostile,
    });
    expect(parseRefused.ok).toBe(false);
    if (parseRefused.ok) return;
    expect(parseRefused.diagnostics).toHaveLength(1);
    expect(parseRefused.diagnostics[0]).toMatchObject({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      fault: "system",
      category: "transfer-coherence",
      repair: {
        id: "report-system-fault",
        params: { component: "css-graph", phase: "compile-input" },
      },
    });
    expect(Object.keys(parseRefused.diagnostics[0]?.repair?.params ?? {}).sort()).toEqual([
      "component",
      "phase",
    ]);
    expect(JSON.stringify(parseRefused.diagnostics[0]?.repair)).not.toContain(hostile);
    expect(JSON.stringify(parseRefused)).not.toMatch(/"kind":"exact"/);

    const honest = parseCssGraph({ source: `.x { color: red; }\n` });
    expect(honest.ok).toBe(true);
    if (!honest.ok) return;
    expect(honest.value.map.logicalPath).toBe("style.css");
    const forged = { ...honest.value.map, logicalPath: hostile };
    let thrown: unknown;
    try {
      authoredSpanForNodePath(forged, honest.value.map.entries[0]!.nodePath);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CssGraphError);
    expect(thrown).toMatchObject({
      name: "CssGraphError",
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      fault: "system",
      reason: "invalid-text",
      field: "logicalPath",
      repair: {
        id: "report-system-fault",
        params: { component: "css-span-map", phase: "evidence" },
      },
    });
    expect(Object.keys((thrown as CssGraphError).repair.params).sort()).toEqual([
      "component",
      "phase",
    ]);
    expect(JSON.stringify(thrown)).not.toContain(hostile);

    const helperThrown = (() => {
      try {
        printCssGraph(null as never);
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(helperThrown).toMatchObject({
      repair: {
        id: "report-system-fault",
        params: { component: "css-graph", phase: "compile-input" },
      },
    });
    expect(Object.keys((helperThrown as CssGraphError).repair.params).sort()).toEqual([
      "component",
      "phase",
    ]);
  });
});
