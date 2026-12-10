/**
 * Analysis snapshot paging: an encode that reuses the previous
 * encode's pages produces exactly the bytes a fresh encode produces, and an edit changes only the
 * pages around the elements it changed.
 */
import { describe, expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import {
  createProjectAnalysisSnapshotPagesV2,
  decodeProjectAnalysisSnapshotV2,
  encodeProjectAnalysisSnapshotV2,
  type EncodedProjectAnalysisSnapshotV2,
  type ProjectAnalysisSnapshotV2,
} from "../src/project-analysis-snapshot-v2.js";

const E = new TextEncoder();
const units = new Map<string, Uint8Array>();
const unit = (module: number, version: number) => {
  const key = `${module}/${version}`;
  let value = units.get(key);
  if (value === undefined)
    units.set(key, (value = E.encode(JSON.stringify(["unit", module, version]))));
  return value;
};

/** `versions[m]` is module m's content version; absent modules are removed. */
function snapshotOf(versions: ReadonlyMap<number, number>): ProjectAnalysisSnapshotV2 {
  const modules = [...versions].sort(([left], [right]) => left - right);
  return Object.freeze({
    acceptedRevisionId: "revision",
    acceptedRecordId: "record",
    derivationContextId: "context",
    clientCompileUnits: Object.freeze(modules.map(([module, version]) => unit(module, version))),
    serverEmissionUnits: Object.freeze([]),
    serverPieces: Object.freeze([]),
    serverRoutes: Object.freeze([]),
    uiOwnerPieces: Object.freeze([]),
  });
}

const idsOf = (encoded: EncodedProjectAnalysisSnapshotV2) =>
  new Set(encoded.entries.map((entry) => entry.objectId));
const decode = (encoded: EncodedProjectAnalysisSnapshotV2) =>
  decodeProjectAnalysisSnapshotV2({
    rootId: encoded.rootId,
    rootBytes: encoded.rootBytes,
    readEntry: (id) => encoded.entries.find((entry) => entry.objectId === id)?.bytes ?? null,
  });

describe("analysis snapshot pages", () => {
  test("a carried encode equals a fresh encode, and edits change only nearby pages", () => {
    const versions = new Map(Array.from({ length: 2000 }, (_, module) => [module, 0] as const));
    const pages = createProjectAnalysisSnapshotPagesV2();
    let previous = encodeProjectAnalysisSnapshotV2(snapshotOf(versions), pages);
    // 2,000 compile units, 64 elements per page on average.
    expect(previous.entries.length).toBeGreaterThan(2000 + 20);
    const edits: readonly ((value: Map<number, number>) => void)[] = [
      (value) => value.set(700, 1),
      (value) => value.delete(1200),
      (value) => value.set(5000, 0),
      (value) => {
        value.set(3, 2);
        value.delete(1999);
        value.set(2500, 0);
      },
    ];
    for (const edit of edits) {
      edit(versions);
      const snapshot = snapshotOf(versions);
      const carried = encodeProjectAnalysisSnapshotV2(snapshot, pages);
      const fresh = encodeProjectAnalysisSnapshotV2(snapshot);
      expect(carried.rootId).toBe(fresh.rootId);
      expect(Buffer.from(carried.rootBytes).equals(Buffer.from(fresh.rootBytes))).toBe(true);
      expect(
        carried.entries.map((entry) => [entry.objectId, Buffer.from(entry.bytes).toString("hex")]),
      ).toEqual(
        fresh.entries.map((entry) => [entry.objectId, Buffer.from(entry.bytes).toString("hex")]),
      );
      expect(decode(carried)).toEqual(snapshot);
      // Each changed module adds its unit plus at most two pages of the compile index.
      const before = idsOf(previous);
      const added = [...idsOf(carried)].filter((id) => !before.has(id));
      expect(added.length).toBeGreaterThan(0);
      expect(added.length).toBeLessThanOrEqual(3 * 3);
      previous = carried;
    }
  });

  test("page ids are the content ids of their bytes and a missing page fails decode", () => {
    const encoded = encodeProjectAnalysisSnapshotV2(
      snapshotOf(
        new Map([
          [1, 0],
          [2, 0],
        ]),
      ),
    );
    const root = JSON.parse(new TextDecoder().decode(encoded.rootBytes)) as {
      compiled: string[];
    };
    expect(root).not.toHaveProperty("claims");
    expect(root.compiled).toHaveLength(1);
    const page = encoded.entries.find((entry) => entry.objectId === root.compiled[0])!;
    const unitIds = JSON.parse(new TextDecoder().decode(page.bytes)) as string[];
    expect(unitIds).toHaveLength(2);
    const second = encoded.entries.find((entry) => entry.objectId === unitIds[1])!;
    expect(new TextDecoder().decode(second.bytes)).toBe('["unit",2,0]');
    expect(() =>
      decodeProjectAnalysisSnapshotV2({
        rootId: encoded.rootId,
        rootBytes: encoded.rootBytes,
        readEntry: (id) =>
          id === page.objectId
            ? null
            : encoded.entries.find((entry) => entry.objectId === id)!.bytes,
      }),
    ).toThrow(/missing/u);
    expect(() =>
      decodeProjectAnalysisSnapshotV2({
        rootId: encoded.rootId,
        rootBytes: encoded.rootBytes,
        readEntry: (id) =>
          id === second.objectId
            ? E.encode('["unit",3,0]')
            : encoded.entries.find((entry) => entry.objectId === id)!.bytes,
      }),
    ).toThrow(/content id/u);
  });

  test("server pieces are entries under their piece ids; route and owner rows round-trip", () => {
    const bytes = E.encode('{"module":1}');
    const pieceId = hashCanonicalId("b3:", bytes);
    const parts = {
      ...snapshotOf(new Map([[1, 0]])),
      serverPieces: [{ row: ["app/a.ts", "nf1", pieceId] as const, bytes }],
      serverRoutes: [["app/a.ts", "v1", { routes: [], entities: [] }] as const],
      uiOwnerPieces: [["app/a.tsx", { sites: [], slots: [], regions: [] }] as const],
    };
    const encoded = encodeProjectAnalysisSnapshotV2(parts);
    expect(encoded.entries.find((entry) => entry.objectId === pieceId)?.bytes).toBe(bytes);
    const decoded = decode(encoded);
    expect(decoded.serverPieces).toEqual(parts.serverPieces);
    expect(decoded.serverRoutes).toEqual(parts.serverRoutes);
    expect(decoded.uiOwnerPieces).toEqual(parts.uiOwnerPieces);
    // The encode takes the piece id as the entry id without hashing; the decode's hash is the check.
    const wrongId = hashCanonicalId("b3:", E.encode("other"));
    expect(() =>
      decode(
        encodeProjectAnalysisSnapshotV2({
          ...parts,
          serverPieces: [{ row: ["app/a.ts", "nf1", wrongId] as const, bytes }],
        }),
      ),
    ).toThrow(/content id/u);
  });

  test("a closure part is read and verified on first use; an unread one is carried by id", () => {
    const bytes = E.encode('["closure-analysis-part/1"]');
    const partId = hashCanonicalId("b3:", bytes);
    const row = ["app/a.tsx", "b3:nf", partId, bytes.byteLength] as const;
    const part = { path: row[0], nfId: row[1], objectId: partId, row, bytes };
    const snapshot: ProjectAnalysisSnapshotV2 = {
      ...snapshotOf(new Map([[1, 0]])),
      normalization: {
        units: [],
        analysis: {
          projectUnit: E.encode("{}"),
          units: [],
          projectParts: [],
          closureParts: [part],
        },
      },
    };
    const encoded = encodeProjectAnalysisSnapshotV2(snapshot);
    const reads: string[] = [];
    const load = (damaged: boolean) =>
      decodeProjectAnalysisSnapshotV2({
        rootId: encoded.rootId,
        rootBytes: encoded.rootBytes,
        readEntry: (id) => {
          reads.push(id);
          const entry = encoded.entries.find((row) => row.objectId === id)!.bytes;
          return damaged && id === partId ? E.encode('["other"]') : entry;
        },
      }).normalization!.analysis.closureParts;
    const [restored] = load(false);
    // The load does not read the part.
    expect(reads).not.toContain(partId);
    expect(restored).toMatchObject({ path: part.path, nfId: part.nfId, objectId: partId });
    // An unread part is stored again under its id, without reading its bytes.
    const carried = encodeProjectAnalysisSnapshotV2({
      ...snapshot,
      normalization: {
        ...snapshot.normalization!,
        analysis: { ...snapshot.normalization!.analysis, closureParts: [restored!] },
      },
    });
    expect(carried.rootId).toBe(encoded.rootId);
    expect(reads).not.toContain(partId);
    expect(restored!.bytes).toEqual(bytes);
    const [damaged] = load(true);
    expect(() => damaged!.bytes).toThrow(/content id/u);
  });
});
