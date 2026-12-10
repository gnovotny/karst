import { beforeAll, describe, expect, it, vi } from "vitest";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import {
  AUTHORED_MAP_SOURCES,
  authoredMapInput,
  emitAuthoredMapFixture,
} from "./authored-source-map-fixture";
import {
  clientCompiledOwnerLinkInputsV1,
  emitCompiledChunks,
  materializeClientLinkCompositionV1,
  retainedClientLinkMaterializationV1,
  remapMapToFinal,
} from "../src/compile/emit-revision-core";
import * as sourceMaps from "../src/compile/source-map";
import { clientChunkScanSessionV1 } from "../src/compile/import-merge";
import { installClientTransformPort } from "../src/compile/client-transform-port";

function position(text: string, offset: number) {
  const before = text.slice(0, offset).split(/\r\n|\r|\n|\u2028|\u2029/u);
  return { line: before.length, column: before.at(-1)!.length };
}

describe("authored source maps at the production input boundary", () => {
  let fixture: Awaited<ReturnType<typeof emitAuthoredMapFixture>>;
  beforeAll(async () => {
    fixture = await emitAuthoredMapFixture();
  });

  function sourceText(source: string | null) {
    const suffix = source?.replace(/^\.\//u, "");
    const asset = fixture.emitted.cold.debugArtifacts?.find(
      (asset) => asset.kind === "source" && asset.url.endsWith(`/${suffix}`),
    );
    expect(asset, `immutable source ${source}`).toBeDefined();
    return new TextDecoder().decode(asset!.bytes);
  }

  function map() {
    expect(
      fixture.emitted.cold.map.byteLength,
      "the actual cold module needs a complete map",
    ).toBeGreaterThan(0);
    return new TraceMap(JSON.parse(new TextDecoder().decode(fixture.emitted.cold.map)));
  }

  it("omits authored provenance and final debug work when the setting is disabled", async () => {
    const off = await authoredMapInput(AUTHORED_MAP_SOURCES, false);
    expect(off.sourceOrigins).toBeUndefined();
    expect(off.generatedSourceSlots).toBeUndefined();
    expect(off.authoredSiteRoster?.rows.length).toBeGreaterThan(0);
    const bind = vi.spyOn(sourceMaps, "bindSourceMapOriginsV1");
    const merge = vi.spyOn(sourceMaps, "mergeSourceMapFragmentsV1");
    const debug = vi.spyOn(sourceMaps, "materializeSourceMapDebugArtifactsV1");
    try {
      const disabled = await emitAuthoredMapFixture(AUTHORED_MAP_SOURCES, false);
      expect(disabled.emitted.cold.map.byteLength).toBe(0);
      expect(disabled.emitted.cold.debugArtifacts).toBeUndefined();
      expect(new TextDecoder().decode(disabled.emitted.cold.bytes)).not.toContain(
        "sourceMappingURL=",
      );
      expect(disabled.emitted.authoredSiteBindings.length).toBeGreaterThan(0);
      expect(
        [...disabled.materialized.deltas.values()].every(
          (module) => module.map.byteLength === 0 && module.debugArtifacts === undefined,
        ),
      ).toBe(true);
      expect(bind).not.toHaveBeenCalled();
      expect(merge).not.toHaveBeenCalled();
      expect(debug).not.toHaveBeenCalled();
    } finally {
      bind.mockRestore();
      merge.mockRestore();
      debug.mockRestore();
    }
  });

  it("separates final link cache modes without changing executable owner authority", async () => {
    const input = {
      owners: fixture.emitted.linkOwners,
      entry: fixture.input.entry,
      libraryUrl: fixture.emitted.library.url,
      sourceOrigins: fixture.input.sourceOrigins,
      generatedSourceSlots: fixture.input.generatedSourceSlots,
      projectId: fixture.input.projectId,
    };
    expect(retainedClientLinkMaterializationV1(fixture.emitted.cold, input)).toBeUndefined();
    const off = await materializeClientLinkCompositionV1(input);
    expect(off.module.map.byteLength).toBe(0);
    expect(off.module.hash).not.toBe(fixture.emitted.cold.hash);
    const on = await materializeClientLinkCompositionV1({ ...input, authoredSourceMaps: true });
    expect(on.module.hash).toBe(fixture.emitted.cold.hash);
    expect(on.module.map).toEqual(fixture.emitted.cold.map);
    expect(
      retainedClientLinkMaterializationV1(off.module, { ...input, authoredSourceMaps: true }),
    ).toBeUndefined();
    expect((await materializeClientLinkCompositionV1(input)).module.hash).toBe(off.module.hash);
  });

  it("makes the exact emitted cold bytes discoverable and retains both original snapshots", () => {
    const code = new TextDecoder().decode(fixture.emitted.cold.bytes);
    expect(code.match(/sourceMappingURL=/gu) ?? []).toHaveLength(1);
    const actual = map();
    expect(actual.sources.map(sourceText)).toEqual(
      expect.arrayContaining(AUTHORED_MAP_SOURCES.map((row) => row.source)),
    );
    expect(actual.sourcesContent).toBeUndefined();
    expect(actual.sources.every((source) => source !== null && !source.startsWith("/home/"))).toBe(
      true,
    );
  });

  it("maps the planted throw to its noncanonical CRLF/tab expression start", () => {
    const code = new TextDecoder().decode(fixture.emitted.cold.bytes);
    const generated = code.indexOf('new Error("authored-map-planted-throw")');
    expect(generated).toBeGreaterThan(-1);
    const source = AUTHORED_MAP_SOURCES[0]!.source;
    const expected = position(source, source.indexOf("new Error("));
    const actual = map();
    const original = originalPositionFor(actual, position(code, generated));
    expect(original).toMatchObject(expected);
    expect(sourceText(original.source)).toBe(source);
  });

  it("distinguishes two equal calls on the same authored line", () => {
    const code = new TextDecoder().decode(fixture.emitted.cold.bytes);
    const calls = [...code.matchAll(/\bsave\(\);/gu)];
    expect(calls).toHaveLength(2);
    const source = AUTHORED_MAP_SOURCES[0]!.source;
    const sourceLine = source.indexOf("save(); save();");
    const actual = map();
    expect(calls.map((call) => originalPositionFor(actual, position(code, call.index!)))).toEqual(
      [0, 8].map((delta) => expect.objectContaining(position(source, sourceLine + delta))),
    );
  });

  it("keeps coordinates after project import removal, binding rename and scope type stripping", () => {
    const code = new TextDecoder().decode(fixture.emitted.cold.bytes);
    // `label` becomes a content-qualified lexical name in production; its type is erased.
    expect(code).toMatch(/label\$[0-9a-f]+/u);
    expect(code).not.toContain(": string");
    expect(code).not.toContain("'./Card'");
    expect(code).not.toContain('"./Card"');
    const generated = code.indexOf('"source-map"');
    expect(generated).toBeGreaterThan(-1);
    const source = AUTHORED_MAP_SOURCES[1]!.source;
    const actual = map();
    const original = originalPositionFor(actual, position(code, generated));
    expect(original).toMatchObject(position(source, source.indexOf("'source-map'")));
    expect(sourceText(original.source)).toBe(source);
  });

  it("does not give generated registration code an authored location", () => {
    const code = new TextDecoder().decode(fixture.emitted.cold.bytes);
    const generated = code.indexOf("function _$registerClientModule");
    expect(generated).toBeGreaterThan(-1);
    expect(originalPositionFor(map(), position(code, generated)).source).toBeNull();
  });

  function freshCardChunk() {
    const retained = fixture.emitted.linkOwners
      .flatMap((owner) => clientCompiledOwnerLinkInputsV1(owner).chunks)
      .find((chunk) => chunk.slot === "src/Card.tsx#Card")!;
    expect(retained).toBeDefined();
    return { ...retained };
  }

  it("replays only a cached layout's consumed scans from a shared populated session", async () => {
    const emit = (
      chunk: ReturnType<typeof freshCardChunk>,
      scans: ReturnType<typeof clientChunkScanSessionV1>,
    ) =>
      emitCompiledChunks(
        [chunk],
        chunk.slot,
        fixture.emitted.library.url,
        [],
        [],
        [],
        undefined,
        undefined,
        false,
        false,
        scans,
        fixture.input.sourceOrigins,
        fixture.input.projectId,
        undefined,
        "",
        true,
      );
    const clean = clientChunkScanSessionV1();
    const independentlyLinked = (await emit(freshCardChunk(), clean)).module;
    expect(clean.records.size).toBeGreaterThan(0);
    // The required scans already exist: a collector must record cache hits, not key additions.
    const shared = clientChunkScanSessionV1();
    for (const [key, record] of clean.records) shared.records.set(key, record);
    const app = fixture.emitted.linkOwners
      .flatMap((owner) => clientCompiledOwnerLinkInputsV1(owner).chunks)
      .find((chunk) => chunk.slot === "src/App.tsx#App")!;
    expect(app).toBeDefined();
    await emit({ ...app }, shared);
    expect(shared.records.size).toBeGreaterThan(clean.records.size);
    const card = freshCardChunk();
    const first = (await emit(card, shared)).module;
    expect(first.bytes).toEqual(independentlyLinked.bytes);
    expect(first.map).toEqual(independentlyLinked.map);
    const bytes = first.bytes,
      map = first.map;
    const replay = clientChunkScanSessionV1();
    const restore = installClientTransformPort({
      run: async () => {
        throw new Error("cached layout issued compiler work");
      },
    });
    try {
      const cached = (await emit(card, replay)).module;
      expect(cached).toBe(first);
      expect(replay.records).toEqual(clean.records);
      cached.bytes.fill(0);
      cached.map.fill(0);
      expect(first.bytes).toEqual(bytes);
      expect(first.map).toEqual(map);
    } finally {
      restore();
    }
  });

  it("reuses an unchanged delta across unrelated source changes and binds relevant formatting", async () => {
    const chunk = freshCardChunk();
    const origins = new Map(fixture.input.sourceOrigins);
    const original = origins.get(chunk.slot)!;
    const bind = vi.spyOn(sourceMaps, "bindSourceMapOriginsV1");
    const merge = vi.spyOn(sourceMaps, "mergeSourceMapFragmentsV1");
    const materialize = vi.spyOn(sourceMaps, "materializeSourceMapDebugArtifactsV1");
    const emit = () =>
      emitCompiledChunks(
        [chunk],
        chunk.slot,
        fixture.emitted.library.url,
        [],
        [],
        [],
        undefined,
        undefined,
        false,
        false,
        undefined,
        origins,
        fixture.input.projectId,
        undefined,
        "",
        true,
      );
    try {
      const first = (await emit()).module;
      const firstBytes = first.bytes,
        firstMap = first.map;
      const unrelated = [...origins].find(([slot]) => slot !== chunk.slot)!;
      origins.set(unrelated[0], { ...unrelated[1] });
      const unchanged = (await emit()).module;
      expect(unchanged).toBe(first);
      expect(bind).toHaveBeenCalledTimes(1);
      expect(merge).toHaveBeenCalledTimes(1);
      expect(materialize).toHaveBeenCalledTimes(1);
      // Consumers cannot corrupt cached bytes or a module already held by an earlier revision.
      unchanged.bytes.fill(0);
      unchanged.map.fill(0);
      expect((await emit()).module.bytes).toEqual(firstBytes);
      expect(first.map).toEqual(firstMap);
      const prefix = "// B\n";
      origins.set(chunk.slot, {
        ...original,
        source: {
          ...original.source,
          text: prefix + original.source.text,
          fingerprint: "current-B",
        },
        spans: original.spans.map((span) => ({
          ...span,
          authoredStart: span.authoredStart + prefix.length,
          authoredEnd: span.authoredEnd + prefix.length,
        })),
      });
      const current = (await emit()).module;
      expect(current.hash).not.toBe(first.hash);
      expect(bind).toHaveBeenCalledTimes(2);
      expect(merge).toHaveBeenCalledTimes(1);
      expect(materialize).toHaveBeenCalledTimes(2);
      const generated = new TextDecoder().decode(current.bytes);
      const at = position(generated, generated.indexOf('new Error("authored-map-planted-throw")'));
      const consumer = new TraceMap(JSON.parse(new TextDecoder().decode(current.map)));
      expect(originalPositionFor(consumer, at)).toMatchObject(
        position(
          prefix + original.source.text,
          (prefix + original.source.text).indexOf("new Error("),
        ),
      );
      expect(current.debugArtifacts!.filter((asset) => asset.kind === "source")).toHaveLength(1);
      expect(
        new TextDecoder().decode(
          current.debugArtifacts!.find((asset) => asset.kind === "source")!.bytes,
        ),
      ).toBe(prefix + original.source.text);
      expect(first.bytes).toEqual(firstBytes);
      expect(first.map).toEqual(firstMap);
    } finally {
      bind.mockRestore();
      merge.mockRestore();
      materialize.mockRestore();
    }
  });

  it("invalidates final emission for scope, project and synthetic code changes", async () => {
    const chunk = freshCardChunk();
    const bind = vi.spyOn(sourceMaps, "bindSourceMapOriginsV1");
    const emit = (scope?: string, projectId = fixture.input.projectId, suffix = "") =>
      emitCompiledChunks(
        [chunk],
        chunk.slot,
        fixture.emitted.library.url,
        [],
        [],
        [],
        undefined,
        scope,
        false,
        false,
        undefined,
        fixture.input.sourceOrigins,
        projectId,
        undefined,
        suffix,
        true,
      );
    try {
      const first = (await emit()).module;
      const scoped = (await emit("new-scope")).module;
      const otherProject = (await emit("new-scope", "other-project")).module;
      const suffixed = (await emit("new-scope", "other-project", "// synthetic trailer\n")).module;
      expect(new Set([first.hash, scoped.hash, otherProject.hash, suffixed.hash]).size).toBe(4);
      expect(bind).toHaveBeenCalledTimes(4);
      expect(
        otherProject.debugArtifacts!.every((asset) =>
          asset.url.startsWith("/m/debug/p-other-project/"),
        ),
      ).toBe(true);
      expect((await emit("new-scope", "other-project", "// synthetic trailer\n")).module).toBe(
        suffixed,
      );
      expect(bind).toHaveBeenCalledTimes(4);
    } finally {
      bind.mockRestore();
    }
  });

  it("replays immutable missing-origin warnings and notices generated or restored origins", async () => {
    const chunk = freshCardChunk();
    const origins = new Map(fixture.input.sourceOrigins);
    const original = origins.get(chunk.slot)!;
    origins.delete(chunk.slot);
    const bind = vi.spyOn(sourceMaps, "bindSourceMapOriginsV1");
    const emit = (generated = new Set<string>()) =>
      emitCompiledChunks(
        [chunk],
        chunk.slot,
        fixture.emitted.library.url,
        [],
        [],
        [],
        undefined,
        undefined,
        false,
        false,
        undefined,
        origins,
        fixture.input.projectId,
        generated,
        "",
        true,
      );
    try {
      const missing = (await emit()).module;
      expect(missing.sourceMapWarnings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            params: expect.objectContaining({ reason: "missing-origin" }),
          }),
        ]),
      );
      expect((await emit()).module).toBe(missing);
      expect(Object.isFrozen(missing.sourceMapWarnings)).toBe(true);
      expect(
        missing.sourceMapWarnings!.every(
          (warning) => Object.isFrozen(warning.params) && Object.isFrozen(warning.repair.params),
        ),
      ).toBe(true);
      expect(bind).toHaveBeenCalledTimes(1);
      expect((await emit(new Set([chunk.slot]))).module.sourceMapWarnings).toEqual([]);
      expect(bind).toHaveBeenCalledTimes(2);
      origins.set(chunk.slot, original);
      const restored = (await emit()).module;
      expect(restored.sourceMapWarnings).toEqual([]);
      expect(restored.map.byteLength).toBeGreaterThan(0);
      expect(bind).toHaveBeenCalledTimes(3);
      expect(
        missing.sourceMapWarnings!.some((warning) => warning.params.reason === "missing-origin"),
      ).toBe(true);
    } finally {
      bind.mockRestore();
    }
  });
});

describe("final placement source-map boundaries", () => {
  it("preserves nonzero source indexes and explicitly unmapped segments", () => {
    const raw = {
      version: 3 as const,
      sources: ["first.ts", "second.ts"],
      sourcesContent: ["first", "second"],
      names: [],
      mappings: "ACAA,E",
    };
    const mapped = remapMapToFinal(raw, "abcd", "abcd", [
      { chunkIndex: 0, isolatedStart: 0, isolatedEnd: 4, finalStart: 0, finalEnd: 4 },
    ]);
    const consumer = new TraceMap(mapped as typeof raw);
    expect(originalPositionFor(consumer, { line: 1, column: 0 }).source).toBe("second.ts");
    expect(originalPositionFor(consumer, { line: 1, column: 2 }).source).toBeNull();
  });

  it("drops every mapping when its fragment has no surviving placement", () => {
    const raw = {
      version: 3 as const,
      sources: ["removed.ts"],
      sourcesContent: ["removed"],
      names: [],
      mappings: "AAAA",
    };
    const mapped = remapMapToFinal(raw, "removed", "generated", []);
    expect(
      originalPositionFor(new TraceMap(mapped as typeof raw), { line: 1, column: 0 }).source,
    ).toBeNull();
  });
});
