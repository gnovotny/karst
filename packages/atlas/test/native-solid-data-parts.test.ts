import { describe, expect, it, vi } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  admitNativeSolidDataOperationsArtifact,
  admitNativeSolidDataOperationsPieceV1,
  bindNativeSolidDataOperationsPiecesV1,
  decodeNativeSolidDataOperations,
  nativeSolidDataOperationsEntryBytesOf,
  nativeSolidDataOperationsEntryDigestV1,
  nativeSolidDataOperationsPiecesV1,
  nativeSolidDataOperationsServingBytesV1,
  type NativeSolidDataOperations,
  type NativeSolidDataOperationsPieceV1,
} from "../src/index";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const operations: NativeSolidDataOperations = {
  revision: 5,
  serverReferences: [
    {
      serverReferenceId: "ref",
      transport: "query",
      callableId: "load",
      declarationId: "load-decl",
      callableVersion: "load-v1",
      modulePath: "data.ts",
      exportName: "load",
    },
  ],
  queries: [
    {
      queryId: "query",
      queryVersion: "query-v1",
      declarationId: "query-decl",
      sourceServerReferenceId: "ref",
      routerKey: "query",
      modulePath: "query.ts",
      exportName: "query",
    },
  ],
  actions: [],
  router: {
    rootRouteId: "root",
    routes: [{ routeId: "root", pathContract: "/", children: [], preloadQueryUseSiteIds: ["use"] }],
  },
  routes: [{ routeId: "root", pathContract: "/" }],
  reads: [
    {
      queryUseSiteId: "use",
      ownerId: "App",
      occurrence: "read",
      queryId: "query",
      queryVersion: "query-v1",
      ownerRouteIds: ["root"],
      settlement: "route-preload",
      arguments: [],
    },
  ],
  activeView: [{ leafRouteId: "root", queryUseSiteId: "use" }],
  exports: [],
};
function fixture() {
  const artifact = admitNativeSolidDataOperationsArtifact(operations);
  const index = nativeSolidDataOperationsEntryBytesOf(artifact);
  return { artifact, index, pieces: nativeSolidDataOperationsPiecesV1(index) };
}
function copied(pieces: readonly NativeSolidDataOperationsPieceV1[]) {
  return pieces.map((piece) => ({ id: piece.id, bytes: piece.bytes }));
}
function changedPart(
  index: Uint8Array,
  pieces: readonly NativeSolidDataOperationsPieceV1[],
  edit: (rows: { reads: { queryVersion: string }[] }) => void,
) {
  const changed = copied(pieces);
  const at = changed.findIndex(
    (piece) => JSON.parse(decoder.decode(piece.bytes)).rows.reads.length > 0,
  );
  const body = JSON.parse(decoder.decode(changed[at]!.bytes));
  edit(body.rows);
  const bytes = encoder.encode(JSON.stringify(body));
  const id = hashCanonicalId("b3:", bytes);
  const root = JSON.parse(decoder.decode(index));
  root.parts[root.parts.indexOf(changed[at]!.id)] = id;
  changed[at] = { id, bytes };
  return { index: encoder.encode(JSON.stringify(root)), pieces: changed };
}

describe("native operation indexed closure", () => {
  it("requires copied indices to bind the exact durable closure and owns external bytes", () => {
    const { artifact, index, pieces } = fixture();
    const restored = index.slice();
    expect(() => decodeNativeSolidDataOperations(restored)).toThrow(
      "KST_DATA_OPERATION_ARTIFACT_INVALID",
    );
    const supplied = copied(pieces);
    bindNativeSolidDataOperationsPiecesV1(restored, supplied);
    supplied[0]!.bytes.fill(0);
    expect(decodeNativeSolidDataOperations(restored)).toEqual(artifact.operations);
    expect(nativeSolidDataOperationsEntryDigestV1(restored)).toBe(hashCanonicalId("b3:", index));
    nativeSolidDataOperationsPiecesV1(restored)[0]!.bytes.fill(0);
    expect(decodeNativeSolidDataOperations(restored)).toEqual(artifact.operations);
    restored[0] = 0;
    expect(() => decodeNativeSolidDataOperations(restored)).toThrow(
      "KST_DATA_OPERATION_ARTIFACT_INVALID",
    );
  });

  it("refuses missing, duplicate, unreferenced and mismatched module parts", () => {
    const { index, pieces } = fixture();
    const extraBytes = encoder.encode("unreferenced");
    const invalid = [
      pieces.slice(1),
      [...pieces, pieces[0]!],
      [...pieces, { id: hashCanonicalId("b3:", extraBytes), bytes: extraBytes }],
      [{ id: pieces[0]!.id, bytes: extraBytes }, ...pieces.slice(1)],
    ];
    for (const supplied of invalid)
      expect(() => bindNativeSolidDataOperationsPiecesV1(index.slice(), supplied)).toThrow(
        expect.objectContaining({
          code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
          reason: "malformed-artifact",
        }),
      );
    const wrongId = JSON.parse(decoder.decode(index));
    wrongId.parts[0] = hashCanonicalId("b3:", extraBytes);
    expect(() =>
      bindNativeSolidDataOperationsPiecesV1(encoder.encode(JSON.stringify(wrongId)), pieces),
    ).toThrow("KST_DATA_OPERATION_ARTIFACT_INVALID");
    // The index names parts in module path order; any other order is not the canonical carrier.
    const reordered = JSON.parse(decoder.decode(index));
    reordered.parts.reverse();
    expect(pieces.length).toBeGreaterThan(1);
    expect(() =>
      bindNativeSolidDataOperationsPiecesV1(
        encoder.encode(JSON.stringify(reordered)),
        copied(pieces),
      ),
    ).toThrow("KST_DATA_OPERATION_ARTIFACT_INVALID");
  });

  it("performs authoritative cross-module validation after every changed closure", () => {
    const { index, pieces } = fixture();
    const changed = changedPart(index, pieces, (rows) => {
      rows.reads[0]!.queryVersion = "stale-query-version";
    });
    expect(() => bindNativeSolidDataOperationsPiecesV1(changed.index, changed.pieces)).toThrow(
      expect.objectContaining({
        code: "KST_DATA_OPERATION_ARTIFACT_INVALID",
        reason: "version-mismatch",
      }),
    );
  });

  it("serves an explicit self-contained closure whose authority is the small index", () => {
    const { artifact, index } = fixture();
    const served = nativeSolidDataOperationsServingBytesV1(index);
    expect(served.length).toBeGreaterThan(index.length);
    expect(nativeSolidDataOperationsEntryDigestV1(served.slice())).toBe(
      hashCanonicalId("b3:", index),
    );
    expect(decodeNativeSolidDataOperations(served.slice())).toEqual(artifact.operations);
    const corrupt = served.slice();
    corrupt[corrupt.length - 1] ^= 1;
    expect(() => nativeSolidDataOperationsEntryDigestV1(corrupt)).toThrow(
      "KST_DATA_OPERATION_ARTIFACT_INVALID",
    );
    expect(() => decodeNativeSolidDataOperations(served.slice(0, -1))).toThrow(
      "KST_DATA_OPERATION_ARTIFACT_INVALID",
    );
  });

  it("reuses the admitted closure when a copied index has the same owned piece tokens", () => {
    const { index, pieces } = fixture();
    const restored = index.slice();
    bindNativeSolidDataOperationsPiecesV1(restored, copied(pieces));
    const owned = nativeSolidDataOperationsPiecesV1(restored);
    const next = restored.slice();
    const counts = new Map<string, number>();
    const scope = globalThis as { __karstWorkSinkV1?: unknown };
    scope.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span() {},
      mark() {},
    };
    try {
      bindNativeSolidDataOperationsPiecesV1(next, owned);
      expect(decodeNativeSolidDataOperations(next)).toBe(decodeNativeSolidDataOperations(restored));
      expect(counts.get("program.native-data-closure.reused")).toBe(1);
      expect(counts.get("program.native-data-module-part.external-hashed.bytes") ?? 0).toBe(0);
      expect(counts.get("program.native-data-module-part.encoded") ?? 0).toBe(0);
    } finally {
      delete scope.__karstWorkSinkV1;
    }
  });

  it("reuses a module part whose encoded bytes equal the newest part of its module", () => {
    const first = nativeSolidDataOperationsPiecesV1(
      nativeSolidDataOperationsEntryBytesOf(admitNativeSolidDataOperationsArtifact(operations)),
    );
    // Equal rows in new objects: the successor's parts encode to the same bytes.
    const successor: NativeSolidDataOperations = {
      ...structuredClone(operations),
      queries: [{ ...operations.queries[0]!, queryVersion: "query-v2" }],
      reads: [{ ...operations.reads[0]!, queryVersion: "query-v2" }],
    };
    const counts = new Map<string, number>();
    const scope = globalThis as { __karstWorkSinkV1?: unknown };
    scope.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span() {},
      mark() {},
    };
    let second: readonly NativeSolidDataOperationsPieceV1[];
    try {
      second = nativeSolidDataOperationsPiecesV1(
        nativeSolidDataOperationsEntryBytesOf(admitNativeSolidDataOperationsArtifact(successor)),
      );
    } finally {
      delete scope.__karstWorkSinkV1;
    }
    const byPath = (pieces: readonly NativeSolidDataOperationsPieceV1[]) =>
      new Map(pieces.map((piece) => [JSON.parse(decoder.decode(piece.bytes)).modulePath, piece]));
    const before = byPath(first);
    const after = byPath(second);
    // data.ts holds only the unchanged server reference; the query version change reaches the rest.
    const changed = second.filter((piece) => !first.some((prior) => prior.id === piece.id));
    expect(after.get("data.ts")).toBe(before.get("data.ts"));
    expect(changed.length).toBeGreaterThan(0);
    for (const piece of second) {
      expect(piece.id).toBe(hashCanonicalId("b3:", piece.bytes));
      if (!changed.includes(piece)) expect(first).toContain(piece);
    }
    expect(counts.get("program.native-data-module-part.reused-by-bytes")).toBe(
      second.length - changed.length,
    );
    expect(counts.get("program.native-data-module-part.hashed.bytes")).toBe(
      changed.reduce((sum, piece) => sum + piece.bytes.length, 0),
    );
  });
});

// A host keeps one admitted token per part it holds (`HostContent.retainedNativePiece`). A bind
// takes the admitted rows of a token an earlier bind proved, and parses only the other parts.
describe("native closure bind reusing proven module parts (warm = cold)", () => {
  let fixtures = 0;
  /** `operations` with every id unique to `tag`, plus one server reference per extra module. */
  function closure(tag: string, extra: Readonly<Record<string, string>>) {
    const rename = (value: string) => `${tag}:${value}`;
    const value: NativeSolidDataOperations = {
      ...operations,
      serverReferences: [
        { ...operations.serverReferences[0]!, serverReferenceId: rename("ref") },
        ...Object.entries(extra).map(([modulePath, callableVersion]) => ({
          serverReferenceId: rename(`extra:${modulePath}`),
          transport: "operation" as const,
          callableId: rename(`save:${modulePath}`),
          declarationId: "save-decl",
          callableVersion,
          modulePath,
          exportName: "save",
        })),
      ],
      queries: [
        {
          ...operations.queries[0]!,
          queryId: rename("query"),
          sourceServerReferenceId: rename("ref"),
        },
      ],
      reads: [{ ...operations.reads[0]!, queryId: rename("query") }],
    };
    const index = nativeSolidDataOperationsEntryBytesOf(
      admitNativeSolidDataOperationsArtifact(value),
    );
    return { index, pieces: copied(nativeSolidDataOperationsPiecesV1(index)) };
  }
  /** The host's tokens by part id: one per content it holds. */
  function host() {
    const tokens = new Map<string, NativeSolidDataOperationsPieceV1>();
    return (pieces: readonly NativeSolidDataOperationsPieceV1[]) =>
      pieces.map((piece) => {
        let token = tokens.get(piece.id);
        if (token === undefined)
          tokens.set(piece.id, (token = admitNativeSolidDataOperationsPieceV1(piece)));
        return token;
      });
  }
  type Atlas = Pick<
    typeof import("../src/index"),
    | "bindNativeSolidDataOperationsPiecesV1"
    | "decodeNativeSolidDataOperations"
    | "nativeSolidDataOperationsPiecesV1"
    | "nativeSolidDataOperationsEntryDigestV1"
  >;
  const warmAtlas: Atlas = {
    bindNativeSolidDataOperationsPiecesV1,
    decodeNativeSolidDataOperations,
    nativeSolidDataOperationsPiecesV1,
    nativeSolidDataOperationsEntryDigestV1,
  };
  /** A fresh instance of the module: none of this process's retained carriers, parts or rows. */
  async function coldAtlas(): Promise<Atlas> {
    vi.resetModules();
    return await import("../src/index");
  }
  function bound(
    atlas: Atlas,
    index: Uint8Array,
    supplied: readonly NativeSolidDataOperationsPieceV1[],
  ) {
    const counts = new Map<string, number>();
    const scope = globalThis as { __karstWorkSinkV1?: unknown };
    scope.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span() {},
      mark() {},
    };
    try {
      const copy = index.slice();
      atlas.bindNativeSolidDataOperationsPiecesV1(copy, supplied);
      return {
        operations: atlas.decodeNativeSolidDataOperations(copy),
        parts: atlas.nativeSolidDataOperationsPiecesV1(copy).map((piece) => piece.id),
        digest: atlas.nativeSolidDataOperationsEntryDigestV1(copy),
        parsed: counts.get("program.native-data-module-part.rows-parsed") ?? 0,
        reused: counts.get("program.native-data-module-part.rows-reused") ?? 0,
      };
    } finally {
      delete scope.__karstWorkSinkV1;
    }
  }
  /** Warm on the host's tokens against cold: the same bytes in a fresh instance of the module. */
  async function warmAndCold(
    tokensOf: ReturnType<typeof host>,
    next: ReturnType<typeof closure>,
    expectParsed: number,
  ) {
    const warm = bound(warmAtlas, next.index, tokensOf(next.pieces));
    const cold = bound(await coldAtlas(), next.index, copied(next.pieces));
    expect(warm.operations).toEqual(cold.operations);
    expect(warm.parts).toEqual(cold.parts);
    expect(warm.digest).toBe(cold.digest);
    expect(warm.digest).toBe(hashCanonicalId("b3:", next.index));
    expect({ parsed: warm.parsed, reused: warm.reused }).toEqual({
      parsed: expectParsed,
      reused: next.pieces.length - expectParsed,
    });
    expect({ parsed: cold.parsed, reused: cold.reused }).toEqual({
      parsed: next.pieces.length,
      reused: 0,
    });
  }

  it("parses only the changed, added or moved parts and equals a cold bind", async () => {
    const tag = `warm${++fixtures}`;
    const tokensOf = host();
    const base = closure(tag, { "extra.ts": "v1", "other.ts": "v1" });
    // The host's first bind of a closure parses every part.
    expect(bound(warmAtlas, base.index, tokensOf(base.pieces)).parsed).toBe(base.pieces.length);
    // One part changes.
    await warmAndCold(tokensOf, closure(tag, { "extra.ts": "v2", "other.ts": "v1" }), 1);
    // One part is added and one removed.
    await warmAndCold(tokensOf, closure(tag, { "added.ts": "v1", "other.ts": "v1" }), 1);
    // A part that sorts first moves every other part's place in the index.
    await warmAndCold(
      tokensOf,
      closure(tag, { "aaa.ts": "v1", "added.ts": "v1", "other.ts": "v1" }),
      1,
    );
    // A closure of proven parts only, never bound in this combination: none is parsed.
    await warmAndCold(tokensOf, closure(tag, { "aaa.ts": "v1", "extra.ts": "v2" }), 0);
  });

  it("refuses with proven parts what a cold bind refuses", async () => {
    const tag = `warm${++fixtures}`;
    const tokensOf = host();
    const base = closure(tag, { "extra.ts": "v1" });
    bound(warmAtlas, base.index, tokensOf(base.pieces));
    const cold = await coldAtlas();
    const binds = (pieces: readonly NativeSolidDataOperationsPieceV1[]) =>
      [
        [bindNativeSolidDataOperationsPiecesV1, tokensOf(pieces)],
        [cold.bindNativeSolidDataOperationsPiecesV1, copied(pieces)],
      ] as const;
    const invalid = { code: "KST_DATA_OPERATION_ARTIFACT_INVALID" };
    // Rows that disagree across modules: the changed part's read names a query version the
    // proven part of the query does not have. The checks across rows run on every bind.
    const stale = changedPart(base.index, base.pieces, (rows) => {
      rows.reads[0]!.queryVersion = "stale-query-version";
    });
    for (const [bind, supplied] of binds(stale.pieces))
      expect(() => bind(stale.index.slice(), supplied)).toThrow(
        expect.objectContaining({ ...invalid, reason: "version-mismatch" }),
      );
    // The proven parts in another order than the index's canonical one.
    const reordered = JSON.parse(decoder.decode(base.index));
    reordered.parts.reverse();
    const reorderedIndex = encoder.encode(JSON.stringify(reordered));
    for (const [bind, supplied] of binds(base.pieces))
      expect(() => bind(reorderedIndex.slice(), supplied)).toThrow(
        expect.objectContaining({ ...invalid, reason: "malformed-artifact" }),
      );
    // A proven part missing from the supplied closure.
    for (const [bind, supplied] of binds(base.pieces))
      expect(() => bind(base.index.slice(), supplied.slice(1))).toThrow(
        expect.objectContaining({ ...invalid, reason: "malformed-artifact" }),
      );
    // The refusals changed nothing: a closure still binds, and equals a cold bind.
    await warmAndCold(tokensOf, closure(tag, { "extra.ts": "v2" }), 1);
  });
});
