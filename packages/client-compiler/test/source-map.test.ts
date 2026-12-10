import { describe, expect, it } from "vitest";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import { GenMapping, addSegment, toEncodedMap } from "@jridgewell/gen-mapping";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import { authoredMapInput, AUTHORED_MAP_SOURCES } from "./authored-source-map-fixture";
import type { ClientSourceMapWarningV1, ClientSourceOriginsV1 } from "../src/compile/contracts";
import {
  applySourceMapEditsV1,
  bindSourceMapOriginsV1,
  canonicalInputSourceMapV1,
  canonicalSourceKeyV1,
  materializeSourceMapDebugArtifactsV1,
  mergeSourceMapFragmentsV1,
  projectSourceOrigins,
  rebindClientSourceOriginsV1,
  sourceMapLineStartsV1,
} from "../src/compile/source-map";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

function at(map: unknown, line: number, column: number) {
  return originalPositionFor(new TraceMap(map as ConstructorParameters<typeof TraceMap>[0]), {
    line,
    column,
  });
}

function origins(
  text: string,
  canonicalSource = "save(); save();",
  path = "src/Card.tsx",
): ClientSourceOriginsV1 {
  const first = text.indexOf("save()"),
    second = text.indexOf("save()", first + 1);
  return {
    canonicalSource,
    source: { path, text, fingerprint: text },
    generatedRanges: [],
    spans: [first, second]
      .filter((start) => start >= 0)
      .map((start, index) => ({
        generatedStart: index * 8,
        generatedEnd: index * 8 + 6,
        authoredStart: start,
        authoredEnd: start + 6,
        occurrencePath: `${index}`,
      })),
  };
}

function compilerMap(
  code: string,
  slot: string,
  segments: readonly [number, number][] = [
    [0, 0],
    [8, 8],
  ],
) {
  const map = new GenMapping();
  for (const [generated, original] of segments)
    addSegment(map, 0, generated, canonicalSourceKeyV1(slot), 0, original, null, code);
  return toEncodedMap(map);
}

describe("canonical authored coordinates", () => {
  it("counts tabs and astral UTF-16 units across every ECMAScript line separator", () => {
    const text = "// 😀\r\n// two\r// three\n// four\u2028// five\u2029\t/*😀*/ save(); save();";
    const binding = origins(text);
    const map = canonicalInputSourceMapV1(binding);
    expect(sourceMapLineStartsV1(text)).toHaveLength(6);
    expect(at(map, 1, 0)).toMatchObject({ source: "src/Card.tsx", line: 6, column: 8 });
    expect(at(map, 1, 8)).toMatchObject({ line: 6, column: 16 });
    expect(at(map, 1, 6).source).toBeNull();
  });

  it("maps canonicalized literals to their authored start without interpolation", () => {
    const binding: ClientSourceOriginsV1 = {
      canonicalSource: '("a\\nb")',
      source: { path: "x.ts", text: "  `a\nb`", fingerprint: "literal" },
      spans: [
        {
          generatedStart: 1,
          generatedEnd: 7,
          authoredStart: 2,
          authoredEnd: 7,
          occurrencePath: "0",
        },
      ],
      generatedRanges: [
        { start: 0, end: 1 },
        { start: 7, end: 8 },
      ],
    };
    const map = canonicalInputSourceMapV1(binding);
    expect(at(map, 1, 0).source).toBeNull();
    expect(at(map, 1, 5)).toMatchObject({ line: 1, column: 2 });
    expect(at(map, 1, 7).source).toBeNull();
  });

  it("preserves explicit projection origins and leaves injected nodes unmapped", () => {
    const binding = origins("// comment\nsave(); save();");
    const map = new GenMapping();
    addSegment(map, 0, 0, "host-generated", 0, 0, null, "helper();");
    addSegment(map, 0, 10, canonicalSourceKeyV1("x#f"), 0, 8, null, binding.canonicalSource);
    addSegment(map, 0, 16);
    const projected = projectSourceOrigins(binding, toEncodedMap(map), "helper(); save();");
    const final = canonicalInputSourceMapV1(projected);
    expect(at(final, 1, 0).source).toBeNull();
    expect(at(final, 1, 10)).toMatchObject({ line: 2, column: 8 });
    expect(at(final, 1, 16).source).toBeNull();
    expect(Object.isFrozen(projected.spans[0])).toBe(true);
  });
});

describe("edits and fragment boundaries", () => {
  it("retains first source content and surviving name tables after removing earlier uses", () => {
    const code = "first second third fourth";
    const map = {
      version: 3,
      sources: ["removed", "shared", "shared", "other"],
      sourcesContent: [
        "removed content",
        "first shared content",
        "later shared content",
        "other content",
      ],
      names: ["first", "second", "third", "fourth"],
      mappings: [
        [
          [0, 0, 0, 0, 0],
          [6, 1, 0, 6, 1],
          [13, 2, 0, 13, 2],
          [19, 3, 0, 19, 3],
        ],
      ],
    };
    const result = applySourceMapEditsV1(code, map, [
      { start: 0, end: 6, text: "", origin: "unmapped" },
      { start: 13, end: 18, text: "expandedThird" },
    ]);
    const trace = new TraceMap(result.map as ConstructorParameters<typeof TraceMap>[0]);
    expect(trace.sources).toEqual(["shared", "other"]);
    expect(trace.sourcesContent).toEqual(["first shared content", "other content"]);
    expect(trace.names).toEqual(["second", "third", "fourth"]);
    expect(at(result.map, 1, 0)).toMatchObject({ source: "shared", column: 6, name: "second" });
    expect(at(result.map, 1, result.code.indexOf("expandedThird"))).toMatchObject({
      source: "shared",
      column: 13,
      name: "third",
    });
    expect(at(result.map, 1, result.code.indexOf("fourth"))).toMatchObject({
      source: "other",
      column: 19,
      name: "fourth",
    });
  });

  it("preserves invalid-map warning stages when text edits cannot retain origins", () => {
    const warnings: ClientSourceMapWarningV1[] = [];
    const result = applySourceMapEditsV1(
      "call();",
      { version: 3, sources: [], names: [], mappings: "AAAA" },
      [{ start: 0, end: 4, text: "renamed" }],
      (warning) => warnings.push(warning),
    );
    expect(warnings.map((warning) => warning.params)).toEqual([
      { stage: "merge", path: "<module>", reason: "invalid-map" },
      { stage: "transform", path: "<module>", reason: "invalid-map" },
    ]);
    expect(at(result.map, 1, 0).source).toBeNull();
  });

  it("retains arguments through generated replacement fragments and restores the following mapping", () => {
    const code = "import(arg); next();";
    const map = new GenMapping();
    addSegment(map, 0, 0, "input", 0, 0, "load", code);
    addSegment(map, 0, 7, "input", 0, 7, "arg", code);
    addSegment(map, 0, 13, "input", 0, 13, "next", code);
    const result = applySourceMapEditsV1(code, toEncodedMap(map), [
      {
        start: 0,
        end: 11,
        text: "helper(arg, table)",
        origin: "unmapped",
        fragments: [{ start: 7, end: 10, offset: 7 }],
      },
    ]);
    expect(at(result.map, 1, 0).source).toBeNull();
    expect(at(result.map, 1, 7)).toMatchObject({ source: "input", column: 7, name: "arg" });
    expect(at(result.map, 1, 12).source).toBeNull();
    expect(at(result.map, 1, result.code.indexOf("next"))).toMatchObject({
      source: "input",
      column: 13,
      name: "next",
    });
  });

  it("preserves source/name tables across reordered fragments and discards missing placements", () => {
    const a = new GenMapping(),
      b = new GenMapping();
    addSegment(a, 0, 0, "first", 2, 3, "alpha", "alpha");
    addSegment(b, 0, 0, "second", 4, 5, "beta", "beta");
    const map = mergeSourceMapFragmentsV1("generated beta gap alpha end", [
      {
        code: "alpha",
        map: toEncodedMap(a),
        placements: [{ isolatedStart: 0, isolatedEnd: 5, finalStart: 19 }],
      },
      {
        code: "beta",
        map: toEncodedMap(b),
        placements: [{ isolatedStart: 0, isolatedEnd: 4, finalStart: 10 }],
      },
      { code: "removed", map: toEncodedMap(a), placements: [] },
    ]);
    expect(at(map, 1, 10)).toMatchObject({ source: "second", line: 5, column: 5, name: "beta" });
    expect(at(map, 1, 19)).toMatchObject({ source: "first", line: 3, column: 3, name: "alpha" });
    for (const col of [0, 14, 24]) expect(at(map, 1, col).source).toBeNull();
  });

  it("includes equal-offset rows in overlapping fragments regardless of placement order", () => {
    const warnings: ClientSourceMapWarningV1[] = [];
    const map = mergeSourceMapFragmentsV1(
      " ".repeat(40),
      [
        {
          code: "abcdefghijklmno",
          map: {
            version: 3,
            sources: ["a.ts", "b.ts"],
            sourcesContent: ["a source", "b source"],
            names: ["a", "b"],
            mappings: [
              [
                [10, 1, 0, 10, 1],
                [0, 0, 0, 0, 0],
                [5, 0, 0, 5, 0],
                [5, 1, 0, 5, 1],
              ],
            ],
          },
          placements: [
            { isolatedStart: 5, isolatedEnd: 12, finalStart: 20 },
            { isolatedStart: 0, isolatedEnd: 10, finalStart: 0 },
            { isolatedStart: 3, isolatedEnd: 8, finalStart: 2 },
          ],
        },
      ],
      (warning) => warnings.push(warning),
    );
    expect(at(map, 1, 0)).toMatchObject({ source: "a.ts", column: 0, name: "a" });
    expect(at(map, 1, 2)).toMatchObject({ source: "a.ts", column: 0, name: "a" });
    expect(at(map, 1, 25)).toMatchObject({ source: "b.ts", column: 10, name: "b" });
    for (const column of [4, 5, 7, 20, 27]) expect(at(map, 1, column).source).toBeNull();
    expect(warnings.map((warning) => warning.params)).toEqual(
      Array.from({ length: 3 }, () => ({
        stage: "merge",
        path: "<module>",
        reason: "conflicting-origin",
      })),
    );
  });
});

describe("source snapshot binding and delivery", () => {
  it("rebinds parser occurrence paths without reprinting retained canonical inputs", async () => {
    const input = await authoredMapInput();
    const modified = AUTHORED_MAP_SOURCES.map((row) => ({
      ...row,
      source: `// moved\n${row.source}`,
    }));
    const project = await normalizeProjectModules(modified, {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const file = project.files.find((file) => file.path === "src/Card.tsx")!;
    const original = input.sourceOrigins!.get("src/Card.tsx#Card")!;
    const projectionMap = new GenMapping();
    for (const span of original.spans) {
      const lines = original.canonicalSource.slice(0, span.generatedStart).split("\n");
      addSegment(
        projectionMap,
        lines.length - 1,
        lines.at(-1)!.length,
        "canonical",
        lines.length - 1,
        lines.at(-1)!.length,
        null,
        original.canonicalSource,
      );
    }
    const projection = projectSourceOrigins(
      original,
      toEncodedMap(projectionMap),
      original.canonicalSource,
    );
    expect(projection.spans.length).toBeGreaterThan(0);
    const rebound = rebindClientSourceOriginsV1(
      file,
      new Map([
        ["Card", original],
        ["projected", projection],
      ]),
    );
    for (const [key, prior] of [
      ["Card", original],
      ["projected", projection],
    ] as const) {
      const current = rebound.get(key)!;
      expect(current.canonicalSource).toBe(prior.canonicalSource);
      expect(current.spans.map((span) => span.occurrencePath)).toEqual(
        prior.spans.map((span) => span.occurrencePath),
      );
      expect(current.spans.map((span) => span.authoredStart)).toEqual(
        prior.spans.map((span) => span.authoredStart + 9),
      );
      expect(current.warnings).toEqual([]);
      expect(current.source.text).toBe(modified[0]!.source);
    }
  });

  it("binds reused compiler maps to distinct immutable snapshots and emits mount-relative assets", async () => {
    const first = origins("save(); save();", undefined, "src/a space/#Card.tsx");
    const second = origins("// current\n\tsave(); save();", undefined, first.source.path);
    const code = first.canonicalSource,
      map = compilerMap(code, "file#View");
    const a = await bindSourceMapOriginsV1(
      code,
      map,
      new Map([["file#View", first]]),
      "project / name",
    );
    const b = await bindSourceMapOriginsV1(
      code,
      map,
      new Map([["file#View", second]]),
      "project / name",
    );
    expect(at(a.map, 1, 8)).toMatchObject({ line: 1, column: 8 });
    expect(at(b.map, 1, 8)).toMatchObject({ line: 2, column: 9 });
    const artifact = await materializeSourceMapDebugArtifactsV1("project / name", code, b);
    const moduleUrl = "https://local.test/projects/one/m/example.js";
    const mapUrl = new URL(artifact.code.split("sourceMappingURL=")[1]!.trim(), moduleUrl);
    expect(mapUrl.pathname).toContain("/projects/one/m/debug/p-project%20%2F%20name/");
    const external = JSON.parse(new TextDecoder().decode(artifact.map));
    expect(external).not.toHaveProperty("sourcesContent");
    expect(external).not.toHaveProperty("file");
    expect(new URL(external.sources[0], mapUrl).pathname).toContain("/src/a%20space/%23Card.tsx");
    for (const item of artifact.debugArtifacts)
      expect(hashCanonicalId("b3:", item.bytes)).toBe(item.hash);
    expect(new TextDecoder().decode(b.sources[0]!.bytes)).toBe(second.source.text);
    expect(a.sources[0]!.hash).not.toBe(b.sources[0]!.hash);
    b.sources[0]!.bytes.fill(0);
    artifact.map.fill(0);
    const repeated = await bindSourceMapOriginsV1(
      code,
      map,
      new Map([["file#View", second]]),
      "project / name",
    );
    expect(repeated.sources[0]).toBe(b.sources[0]);
    expect(new TextDecoder().decode(repeated.sources[0]!.bytes)).toBe(second.source.text);
    const otherScope = await bindSourceMapOriginsV1(
      code,
      map,
      new Map([["file#View", second]]),
      "other scope",
    );
    expect(Object.isFrozen(otherScope.sources[0])).toBe(true);
    expect(otherScope.sources[0]!.url).toContain("/p-other%20scope/");
    expect(otherScope.sources[0]!.hash).toBe(b.sources[0]!.hash);
    expect(otherScope.sources[0]!.bytes).not.toBe(otherScope.sources[0]!.bytes);
    otherScope.sources[0]!.bytes.fill(0);
    for (const item of [a.sources[0]!, b.sources[0]!, otherScope.sources[0]!]) {
      expect(hashCanonicalId("b3:", item.bytes)).toBe(item.hash);
    }
    expect(hashCanonicalId("b3:", artifact.debugArtifacts.at(-1)!.bytes)).toBe(
      artifact.debugArtifacts.at(-1)!.hash,
    );
  });

  it("does not mix snapshots for the same path or accept another canonical input", async () => {
    const one = origins("save(); save();"),
      two = origins("// second\nsave(); save();");
    const a = compilerMap(one.canonicalSource, "one"),
      b = compilerMap(two.canonicalSource, "two");
    const code = `${one.canonicalSource} ${two.canonicalSource}`;
    const merged = mergeSourceMapFragmentsV1(code, [
      {
        code: one.canonicalSource,
        map: a,
        placements: [{ isolatedStart: 0, isolatedEnd: 14, finalStart: 0 }],
      },
      {
        code: two.canonicalSource,
        map: b,
        placements: [{ isolatedStart: 0, isolatedEnd: 14, finalStart: 15 }],
      },
    ]);
    const result = await bindSourceMapOriginsV1(
      code,
      merged,
      new Map([
        ["one", one],
        ["two", two],
      ]),
      "p",
    );
    expect(result.sources).toHaveLength(0);
    expect(result.warnings.map((w) => w.params.reason)).toEqual(["conflicting-origin"]);
    expect(at(result.map, 1, 0).source).toBeNull();
    const mismatch = await bindSourceMapOriginsV1(
      one.canonicalSource,
      a,
      new Map([["one", { ...one, canonicalSource: "different" }]]),
      "p",
    );
    expect(mismatch.warnings[0]?.params.reason).toBe("canonical-mismatch");
  });

  it("replays cached warnings deterministically and distinguishes generated inputs", async () => {
    const binding = origins("save(); save();");
    const invalid = { ...binding, spans: [{ ...binding.spans[0]!, authoredStart: -1 }] };
    const first: ClientSourceMapWarningV1[] = [],
      second: ClientSourceMapWarningV1[] = [];
    canonicalInputSourceMapV1(invalid, (warning) => first.push(warning));
    canonicalInputSourceMapV1(invalid, (warning) => second.push(warning));
    expect(first).toEqual(second);
    expect(first[0]).toMatchObject({
      code: "KST_CLIENT_SOURCE_MAP_PARTIAL",
      severity: "warning",
      params: { reason: "invalid-span" },
    });
    const malformed = projectSourceOrigins(binding, { mappings: "??" }, binding.canonicalSource);
    expect(malformed.warnings?.[0]?.params.reason).toBe("invalid-map");
    const generated = await bindSourceMapOriginsV1(
      binding.canonicalSource,
      compilerMap(binding.canonicalSource, "generated"),
      new Map(),
      "p",
      undefined,
      new Set(["generated"]),
    );
    expect(generated.warnings).toEqual([]);
    expect(at(generated.map, 1, 0).source).toBeNull();
  });
});
