/**
 * Restart analysis snapshot.
 *
 * Derived state for one accepted revision and derivation context, written
 * outside acceptance and trusted on restart when its hashes match. The root
 * names the exact accepted selector and its entries by content id.
 * Large lists are paged: the entry ids of each unit list and the server and UI rows are cut into
 * pages at content-defined boundaries, so a page whose elements are unchanged keeps its bytes and
 * id. Each client compile unit, each server module emission unit and each module's
 * normalization unit is opaque bytes owned by its producer. A server artifact module piece is its
 * own entry, whose content id is the piece id. A decode never re-encodes to compare; the content
 * hash is the check.
 */
import { bindContentIdToBytes, contentIdBoundTo } from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import { publishInstalledMeasurement } from "./installed-measurement.js";

import type { ProjectNormalizationSnapshotV1 } from "./project-normalization-restore.js";
import type { AcceptedProjectRevisionSelectorV2 } from "./project-revision-values.js";

export const PROJECT_ANALYSIS_SNAPSHOT_EPOCH_V2 = "project-analysis/69";
export const PROJECT_ANALYSIS_ENTRY_NAMESPACE_V2 = "project-analysis-entry";
export const PROJECT_ANALYSIS_ENTRY_CODEC_V2 = "project-analysis-entry/3";

const ROOT_REVISION = 24;
/** A page ends after an element whose boundary hash has these bits clear: 64 elements on average. */
const PAGE_BOUNDARY_MASK = 63;
/** A run without a content boundary ends here; the cut moves only when that run changes. */
const PAGE_MAX_ELEMENTS = 256;

/** One piece of the accepted server artifact: its row and the bytes of its own entry. */
export interface ProjectAnalysisServerPieceV2 {
  /**
   * A top-level statement of the module `moduleId` (a module's rows are in statement order), or
   * with `callableId` an operation row and `moduleId` its operation version.
   */
  readonly row: readonly [
    path: string,
    moduleId: string,
    pieceId: `b3:${string}`,
    callableId?: string,
  ];
  readonly bytes: Uint8Array;
}

export interface ProjectAnalysisSnapshotV2 {
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
  readonly derivationContextId: string;
  /**
   * Compile outputs and pure link scans in opaque producer-owned units.
   * Restart binds partitions and the linked module to accepted history before
   * promoting restored scans (`@karst/client-compiler` owns the format).
   */
  readonly clientCompileUnits: readonly Uint8Array[];
  /**
   * The accepted server artifact's module emissions, one opaque unit per module. Restart admits
   * them only when the server artifact they link is the accepted one (`publish.ts` owns the
   * format).
   */
  readonly serverEmissionUnits: readonly Uint8Array[];
  /**
   * The accepted revision's server-analysis frame, one opaque hash-checked unit
   * (`project-executable-projection.ts` owns the format). Absent when it could not be encoded.
   */
  readonly serverAnalysisFrame?: Uint8Array;
  /**
   * The accepted server artifact's module statement and operation-row pieces. The artifact
   * references each by its id, so
   * restart uses them only when the artifact they encode into is the accepted one.
   */
  readonly serverPieces: readonly ProjectAnalysisServerPieceV2[];
  /** The accepted server artifact's route metadata rows, `[path, version, metadata]` (`publish.ts`). */
  readonly serverRoutes: readonly (readonly [path: string, version: string, metadata: unknown])[];
  /** The accepted UI plan's owner pieces, `[path, piece]` (`ui-plan-emission.ts`). */
  readonly uiOwnerPieces: readonly (readonly [path: string, piece: unknown])[];
  /** The accepted normal form beside its NF; absent when it cannot be restored. */
  readonly normalization?: ProjectNormalizationSnapshotV1;
}

export type ProjectAnalysisSnapshotLoadV2 =
  | { readonly kind: "missing" }
  | { readonly kind: "loaded"; readonly snapshot: ProjectAnalysisSnapshotV2 }
  | { readonly kind: "rejected"; readonly reason: string };

/** History-owned restart snapshot storage the preparation composition reads and writes. */
export interface ProjectAnalysisSnapshotStoreV2 {
  load(selector: AcceptedProjectRevisionSelectorV2): Promise<ProjectAnalysisSnapshotLoadV2>;
  write(snapshot: ProjectAnalysisSnapshotV2): Promise<"written" | "stale">;
}

interface ProjectAnalysisSnapshotEntryV2 {
  readonly objectId: `b3:${string}`;
  readonly byteLength: number;
  /** An analysis part retained from an earlier flush encodes its bytes again on each read. */
  readonly bytes: Uint8Array;
}

export interface EncodedProjectAnalysisSnapshotV2 {
  readonly rootId: `b3:${string}`;
  readonly rootBytes: Uint8Array;
  readonly entries: readonly ProjectAnalysisSnapshotEntryV2[];
}

interface PageRecord {
  readonly elements: readonly unknown[];
  readonly counts: readonly number[] | undefined;
  readonly entry: ProjectAnalysisSnapshotEntryV2;
}

/**
 * The pages of the previous encode, by section and first element. A page whose elements are the
 * same values (state elements carried forward keep their objects) reuses its bytes and id
 * without encoding or hashing. It is a cache of a pure function: any input encodes correctly.
 */
export interface ProjectAnalysisSnapshotPagesV2 {
  sections: ReadonlyMap<string, ReadonlyMap<unknown, PageRecord>>;
  readonly boundaries: WeakMap<object, boolean>;
}

export function createProjectAnalysisSnapshotPagesV2(): ProjectAnalysisSnapshotPagesV2 {
  return { sections: new Map(), boundaries: new WeakMap() };
}

interface NormalizationJsonV2 {
  readonly units: readonly string[];
  readonly analysis: {
    readonly projectUnit: string;
    readonly units: readonly string[];
    readonly projectParts: readonly string[];
    /** Pages of `[path, nfId, partId, byteLength]` rows; each part id is an entry. */
    readonly closureParts: readonly string[];
  };
}

interface RootJsonV2 {
  readonly revision: typeof ROOT_REVISION;
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
  readonly derivationContextId: string;
  /** Index pages listing the entry ids of each unit list. */
  readonly compiled: readonly string[];
  readonly emitted: readonly string[];
  /** The server-analysis frame entry id; null without one. */
  readonly serverFrame: string | null;
  /** Pages of `[path, moduleId, pieceId, callableId?]` rows; each piece id is an entry. */
  readonly serverPieces: readonly string[];
  /** Pages of `[path, version, metadata]` rows. */
  readonly serverRoutes: readonly string[];
  /** Pages of `[path, piece]` rows. */
  readonly uiOwnerPieces: readonly string[];
  readonly normalization: NormalizationJsonV2 | null;
}

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function entryOf(value: unknown): ProjectAnalysisSnapshotEntryV2 {
  const bytes = jsonBytes(value);
  const objectId = hashCanonicalId("b3:", bytes) as `b3:${string}`;
  return Object.freeze({ objectId, byteLength: bytes.byteLength, bytes });
}

/**
 * Unit bytes are retained per compiled partition, so an unchanged unit is hashed once. Restored
 * entries arrive bound to the id decode verified (`contentIdBoundTo`) and are not hashed here.
 */
function unitEntryOf(bytes: Uint8Array): ProjectAnalysisSnapshotEntryV2 {
  let objectId = contentIdBoundTo(bytes) as `b3:${string}` | undefined;
  if (objectId === undefined) {
    objectId = hashCanonicalId("b3:", bytes);
    bindContentIdToBytes(bytes, objectId);
  }
  return Object.freeze({ objectId, byteLength: bytes.byteLength, bytes });
}

/** FNV-1a over UTF-16 code units, then the murmur3 finalizer so the low bits mix. */
function boundaryAt(key: string): boolean {
  let hash = 0x811c9dc5;
  for (let at = 0; at < key.length; at += 1) {
    hash ^= key.charCodeAt(at);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return (hash & PAGE_BOUNDARY_MASK) === 0;
}

interface PageStats {
  encoded: number;
  reused: number;
}

/** Unit entries of `units`, one per id in first-occurrence order (a later one replaces it). */
function uniqueUnitEntries(units: readonly Uint8Array[]): ProjectAnalysisSnapshotEntryV2[] {
  const entries = new Map<string, ProjectAnalysisSnapshotEntryV2>();
  for (const bytes of units) {
    const entry = unitEntryOf(bytes);
    entries.set(entry.objectId, entry);
  }
  return Array.from(entries.values());
}

/**
 * Cut one section into pages. A page ends after an element whose content key is a boundary, or at
 * the size cap; the cut depends only on the elements, so unchanged runs produce the same pages.
 */
function paged<E>(
  elements: readonly E[],
  counts: readonly number[] | undefined,
  boundary: (element: E) => boolean,
  encode: (elements: readonly E[], counts: readonly number[] | undefined) => unknown,
  previous: ReadonlyMap<unknown, PageRecord> | undefined,
  next: Map<unknown, PageRecord>,
  stats: PageStats,
): ProjectAnalysisSnapshotEntryV2[] {
  const pages: ProjectAnalysisSnapshotEntryV2[] = [];
  let start = 0;
  for (let at = 0; at < elements.length; at += 1) {
    if (at + 1 < elements.length && at + 1 - start < PAGE_MAX_ELEMENTS && !boundary(elements[at]!))
      continue;
    const end = at + 1;
    const known = previous?.get(elements[start]);
    let record: PageRecord;
    if (known !== undefined && sameRun(known, elements, counts, start, end)) {
      record = known;
      stats.reused += 1;
    } else {
      const pageElements = elements.slice(start, end);
      const pageCounts = counts?.slice(start, end);
      record = {
        elements: pageElements,
        counts: pageCounts,
        entry: entryOf(encode(pageElements, pageCounts)),
      };
      stats.encoded += 1;
      if (!pageElements.every(immutable)) {
        pages.push(record.entry);
        start = end;
        continue;
      }
    }
    next.set(elements[start], record);
    pages.push(record.entry);
    start = end;
  }
  return pages;
}

/** Identity stands for content only for values that can never change. */
function immutable(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return (
    Object.isFrozen(value) &&
    Object.values(value).every(
      (field) => typeof field !== "object" || field === null || Object.isFrozen(field),
    )
  );
}

function sameRun(
  known: PageRecord,
  elements: readonly unknown[],
  counts: readonly number[] | undefined,
  start: number,
  end: number,
): boolean {
  if (known.elements.length !== end - start) return false;
  for (let at = start; at < end; at += 1) {
    if (known.elements[at - start] !== elements[at]) return false;
    if (counts !== undefined && known.counts?.[at - start] !== counts[at]) return false;
  }
  return true;
}

export function encodeProjectAnalysisSnapshotV2(
  snapshot: ProjectAnalysisSnapshotV2,
  pages: ProjectAnalysisSnapshotPagesV2 = createProjectAnalysisSnapshotPagesV2(),
): EncodedProjectAnalysisSnapshotV2 {
  const stats: PageStats = { encoded: 0, reused: 0 };
  const sections = new Map<string, Map<unknown, PageRecord>>();
  const section = <E>(
    label: string,
    elements: readonly E[],
    counts: readonly number[] | undefined,
    key: (element: E) => string,
    encode: (elements: readonly E[], counts: readonly number[] | undefined) => unknown,
  ): ProjectAnalysisSnapshotEntryV2[] => {
    const next = new Map<unknown, PageRecord>();
    sections.set(label, next);
    const boundary = (element: E): boolean => {
      if (typeof element !== "object" || element === null) return boundaryAt(key(element));
      let known = pages.boundaries.get(element);
      if (known === undefined) {
        known = boundaryAt(key(element));
        if (immutable(element)) pages.boundaries.set(element, known);
      }
      return known;
    };
    return paged(elements, counts, boundary, encode, pages.sections.get(label), next, stats);
  };
  const indexPages = (label: string, units: readonly ProjectAnalysisSnapshotEntryV2[]) =>
    section(
      label,
      units.map((entry) => entry.objectId),
      undefined,
      (id) => id,
      (ids) => ids,
    );
  const units = uniqueUnitEntries(snapshot.clientCompileUnits);
  const emittedUnits = uniqueUnitEntries(snapshot.serverEmissionUnits);
  const frameUnit =
    snapshot.serverAnalysisFrame === undefined
      ? undefined
      : unitEntryOf(snapshot.serverAnalysisFrame);
  const normalizationUnits = (snapshot.normalization?.units ?? []).map(unitEntryOf);
  const analysis = snapshot.normalization?.analysis;
  const analysisProject = analysis === undefined ? undefined : unitEntryOf(analysis.projectUnit);
  const analysisUnits = (analysis?.units ?? []).map(unitEntryOf);
  // Parts carry their ids; a retained part's bytes are read only when the store lacks it.
  const analysisParts = analysis?.projectParts ?? [];
  // A part carries its id and row (kept by object, so an unchanged part keeps its page); its
  // bytes, which a restored part reads from the store, are read only when the store lacks them.
  const closureParts = analysis?.closureParts ?? [];
  const compiledIndex = indexPages("compiled", units);
  const emittedIndex = indexPages("emitted", emittedUnits);
  // A row is kept by object across flushes while its module is unchanged, so its page is reused.
  const rowPages = <R extends readonly [string, ...unknown[]]>(label: string, rows: readonly R[]) =>
    section(
      label,
      rows,
      undefined,
      ([path]) => path,
      (elements) => elements,
    );
  const serverPieceRows = rowPages(
    "server-pieces",
    snapshot.serverPieces.map((piece) => piece.row),
  );
  // The entry id is the piece id the artifact already hashed; the same bytes are not hashed again.
  const serverPieces = snapshot.serverPieces.map(({ row, bytes }) =>
    Object.freeze({ objectId: row[2], byteLength: bytes.byteLength, bytes }),
  );
  const serverRouteRows = rowPages("server-routes", snapshot.serverRoutes);
  const uiOwnerPieceRows = rowPages("ui-owner-pieces", snapshot.uiOwnerPieces);
  const normalizationIndex =
    snapshot.normalization === undefined
      ? undefined
      : {
          units: indexPages("normalization", normalizationUnits),
          analysisUnits: indexPages("analysis-units", analysisUnits),
          analysisParts: indexPages("analysis-parts", analysisParts),
          closureParts: rowPages(
            "closure-parts",
            closureParts.map((part) => part.row),
          ),
        };
  pages.sections = sections;
  const ids = (entries: readonly ProjectAnalysisSnapshotEntryV2[]) =>
    entries.map((entry) => entry.objectId);
  const root: RootJsonV2 = {
    revision: ROOT_REVISION,
    acceptedRevisionId: snapshot.acceptedRevisionId,
    acceptedRecordId: snapshot.acceptedRecordId,
    derivationContextId: snapshot.derivationContextId,
    compiled: ids(compiledIndex),
    emitted: ids(emittedIndex),
    serverFrame: frameUnit?.objectId ?? null,
    serverPieces: ids(serverPieceRows),
    serverRoutes: ids(serverRouteRows),
    uiOwnerPieces: ids(uiOwnerPieceRows),
    normalization:
      normalizationIndex === undefined
        ? null
        : {
            units: ids(normalizationIndex.units),
            analysis: {
              projectUnit: analysisProject!.objectId,
              units: ids(normalizationIndex.analysisUnits),
              projectParts: ids(normalizationIndex.analysisParts),
              closureParts: ids(normalizationIndex.closureParts),
            },
          },
  };
  const rootBytes = jsonBytes(root);
  // One entry per id, in first-occurrence order; a later entry under the same id replaces it.
  const entries = new Map<string, ProjectAnalysisSnapshotEntryV2>();
  const add = (list: readonly ProjectAnalysisSnapshotEntryV2[]) => {
    for (const entry of list) entries.set(entry.objectId, entry);
  };
  add(compiledIndex);
  add(emittedIndex);
  add(serverPieceRows);
  add(serverRouteRows);
  add(uiOwnerPieceRows);
  add(serverPieces);
  if (normalizationIndex !== undefined) {
    add(normalizationIndex.units);
    add(normalizationIndex.analysisUnits);
    add(normalizationIndex.analysisParts);
    add(normalizationIndex.closureParts);
  }
  add(units);
  add(emittedUnits);
  if (frameUnit !== undefined) entries.set(frameUnit.objectId, frameUnit);
  add(normalizationUnits);
  add(analysisUnits);
  add(analysisParts);
  for (const part of closureParts)
    entries.set(
      part.objectId,
      Object.freeze({
        objectId: part.objectId as `b3:${string}`,
        byteLength: part.row[3],
        get bytes() {
          return part.bytes;
        },
      }),
    );
  if (analysisProject !== undefined) entries.set(analysisProject.objectId, analysisProject);
  const encoded = Object.freeze({
    rootId: hashCanonicalId("b3:", rootBytes) as `b3:${string}`,
    rootBytes,
    entries: Object.freeze(Array.from(entries.values())),
  });
  publishInstalledMeasurement(() => ({
    kind: "analysis-snapshot-encoded",
    acceptedRevisionId: snapshot.acceptedRevisionId,
    acceptedRecordId: snapshot.acceptedRecordId,
    entryCount: encoded.entries.length,
    pagesEncoded: stats.encoded,
    pagesReused: stats.reused,
    rootBytes: rootBytes.byteLength,
    totalBytes:
      rootBytes.byteLength + encoded.entries.reduce((sum, entry) => sum + entry.byteLength, 0),
  }));
  return encoded;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a record`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${label} must be text`);
  return value;
}

function list(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be a list`);
  return value;
}

/** The one check binding stored entry bytes to their id; readers reuse it. */
function verified(bytes: Uint8Array, objectId: string, label: string): Uint8Array {
  if (hashCanonicalId("b3:", bytes) !== objectId) {
    throw new TypeError(`${label} bytes do not match their content id`);
  }
  bindContentIdToBytes(bytes, objectId);
  return bytes;
}

function parsed(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

/**
 * Decode a snapshot whose root and entries match their content ids. Any
 * mismatch or malformed value throws; the caller rebuilds cold. Each distinct
 * entry is read and verified once.
 */
export function decodeProjectAnalysisSnapshotV2(input: {
  readonly rootId: string;
  readonly rootBytes: Uint8Array;
  readonly readEntry: (objectId: string) => Uint8Array | null;
}): ProjectAnalysisSnapshotV2 {
  const root = record(
    parsed(verified(input.rootBytes, input.rootId, "analysis snapshot root")),
    "analysis snapshot root",
  );
  if (root.revision !== ROOT_REVISION) {
    throw new TypeError(`analysis snapshot root revision must be ${ROOT_REVISION}`);
  }
  const read = new Map<string, Uint8Array>();
  const entry = (value: unknown, label: string): Uint8Array => {
    const objectId = text(value, label);
    let bytes = read.get(objectId);
    if (bytes === undefined) {
      const stored = input.readEntry(objectId);
      if (stored === null) throw new TypeError(`analysis snapshot ${label} is missing`);
      bytes = verified(stored, objectId, `analysis snapshot ${label}`);
      read.set(objectId, bytes);
    }
    return bytes;
  };
  /** The unit ids an index page list names, in order. */
  const unitIds = (pageIds: unknown, label: string): readonly unknown[] =>
    list(pageIds, `${label} index`).flatMap((pageId) =>
      list(parsed(entry(pageId, `${label} index page`)), `${label} index page`),
    );
  const units = (pageIds: unknown, label: string): readonly Uint8Array[] =>
    Object.freeze(unitIds(pageIds, label).map((objectId, at) => entry(objectId, `${label} ${at}`)));
  const clientCompileUnits = units(root.compiled, "compile unit");
  const serverEmissionUnits = units(root.emitted, "server emission unit");
  const serverAnalysisFrame =
    root.serverFrame === null ? undefined : entry(root.serverFrame, "server-analysis frame");
  const serverPieces = Object.freeze(
    unitIds(root.serverPieces, "server piece").map((value) => {
      const [path, moduleId, pieceId, callableId] = list(value, "server piece row");
      const module = text(path, "server piece path");
      const id = text(moduleId, "server piece module id");
      const piece = text(pieceId, "server piece id") as `b3:${string}`;
      const row: ProjectAnalysisServerPieceV2["row"] = Object.freeze(
        callableId === undefined
          ? ([module, id, piece] as const)
          : ([module, id, piece, text(callableId, "server piece callable id")] as const),
      );
      return Object.freeze({ row, bytes: entry(pieceId, "server piece") });
    }),
  );
  const serverRoutes = Object.freeze(
    unitIds(root.serverRoutes, "server route").map((value) => {
      const [path, version, metadata] = list(value, "server route row");
      return Object.freeze([
        text(path, "server route path"),
        text(version, "server route version"),
        metadata,
      ] as const);
    }),
  );
  const uiOwnerPieces = Object.freeze(
    unitIds(root.uiOwnerPieces, "UI owner piece").map((value) => {
      const [path, piece] = list(value, "UI owner piece row");
      return Object.freeze([text(path, "UI owner piece path"), piece] as const);
    }),
  );
  let normalization: ProjectNormalizationSnapshotV1 | undefined;
  if (root.normalization !== null) {
    const value = record(root.normalization, "analysis snapshot normalization");
    const analysis = record(value.analysis, "project fact analysis");
    normalization = Object.freeze({
      units: units(value.units, "normalization unit"),
      analysis: Object.freeze({
        projectUnit: entry(analysis.projectUnit, "analysis project unit"),
        units: units(analysis.units, "analysis semantic unit"),
        projectParts: Object.freeze(
          unitIds(analysis.projectParts, "analysis project part").map((objectId, at) => {
            const bytes = entry(objectId, `analysis project part ${at}`);
            return Object.freeze({
              objectId: objectId as `b3:${string}`,
              byteLength: bytes.byteLength,
              bytes,
            });
          }),
        ),
        // Read and verified on first use, after the start, not here.
        closureParts: Object.freeze(
          unitIds(analysis.closureParts, "closure part").map((value) => {
            const [path, nfId, partId, byteLength] = list(value, "closure part row");
            const objectId = text(partId, "closure part id");
            if (!Number.isSafeInteger(byteLength) || (byteLength as number) < 0)
              throw new TypeError("closure part length must be a count");
            const row = Object.freeze([
              text(path, "closure part path"),
              text(nfId, "closure part module id"),
              objectId,
              byteLength as number,
            ] as const);
            let bytes: Uint8Array | undefined;
            return Object.freeze({
              path: row[0],
              nfId: row[1],
              objectId,
              row,
              get bytes(): Uint8Array {
                if (bytes === undefined) {
                  const stored = input.readEntry(objectId);
                  if (stored === null)
                    throw new TypeError("analysis snapshot closure part is missing");
                  bytes = verified(stored, objectId, "analysis snapshot closure part");
                }
                return bytes;
              },
            });
          }),
        ),
      }),
    });
  }
  return Object.freeze({
    acceptedRevisionId: text(root.acceptedRevisionId, "accepted revision id"),
    acceptedRecordId: text(root.acceptedRecordId, "accepted record id"),
    derivationContextId: text(root.derivationContextId, "derivation context id"),
    clientCompileUnits,
    serverEmissionUnits,
    ...(serverAnalysisFrame === undefined ? {} : { serverAnalysisFrame }),
    serverPieces,
    serverRoutes,
    uiOwnerPieces,
    ...(normalization === undefined ? {} : { normalization }),
  });
}
