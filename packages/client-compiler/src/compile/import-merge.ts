import { transformSync, types as t } from "@babel/core";
import type { NodePath } from "@babel/core";
import { reuseAssertEnabled, workCount } from "@karst/crypto/work";
import type { SlotId } from "@karst/atlas";

import {
  clientTransformPort,
  decodeClientTransformChunkScanV1,
  type ClientTransformInput,
  type ClientTransformOutput,
} from "./client-transform-port";
import {
  clientChunkRenameKeyV1,
  clientChunkScanKeyV1,
  restoredClientChunkRenameV1,
  restoredClientChunkScanV1,
  clientMergedModuleCheckKeyV1,
  restoredClientMergedModuleCheckV1,
  type ClientChunkRenameV1,
  type ClientChunkScanRecordV1,
} from "./compile-job-restore";
import type { DroppedName } from "./contracts";
import {
  CLIENT_METHODS,
  WRAP_API_KEYS,
  chunkScanJob,
  mergeFail as fail,
  type ChunkOccupancy,
  type ChunkParts,
  type ChunkScanV1,
  type MergedModuleCheckJobV1,
  type MergedModuleCheckV1,
  type NamedImport,
  type SourceSlice,
} from "./merge-job";
import { pickOccupiedLocal, type TakenNames } from "./occupancy";
import { normalizeClientWrapperWithMap } from "./specifier-rewrite";

export interface MergePlacement {
  readonly chunkIndex: number;
  readonly isolatedStart: number;
  readonly isolatedEnd: number;
  readonly finalStart: number;
  readonly finalEnd: number;
}

export interface MergeOptions {
  /** SSR owner factory: return scope and declaration registration phases, with per-install locals. */
  readonly ownerScopeChunks?: ReadonlySet<number>;
  readonly scans?: ClientChunkScanSessionV1;
  /** Reusable maps for the corresponding chunk texts, before allocation renames. */
  readonly maps?: readonly unknown[];
  /** Final-link maps are optional; declaration/site transforms keep their own maps. */
  readonly sourceMaps?: boolean;
  /**
   * Drop hoisted import bindings that the merged module never references. A
   * projected island selects some of a file's declarations; the file's shared
   * import statement must not carry bindings only its other declarations use.
   * Authored side-effect-only imports are kept.
   */
  readonly pruneUnreferencedImports?: boolean;
  /**
   * Source the link appends verbatim after the merged module, parsed and
   * checked with it. A failure to build it surfaces after the merge checks'.
   */
  readonly trailer?: () => string;
  /** Names the linked module must not reference. */
  readonly droppedNames?: readonly DroppedName[];
  /** Other chunks' names the module spells without sharing their scope (`MergedModuleCheckJobV1`). */
  readonly foreignNames?: readonly string[];
  /** The slot a linked-module failure names. */
  readonly diagnosticSlot?: SlotId;
}

export interface MergeInitializer {
  readonly statements: (contextBinding: string) => readonly string[];
  readonly registerBindings?: (contextBinding: string) => readonly Readonly<{
    parameter: string;
    argument: string;
  }>[];
}

/**
 * Two files may bind one local to different exports: `Card` from one package in one and `Card`
 * from another package in another. Each chunk is valid alone; the collision exists only because their
 * imports hoist into one header. The first chunk keeps the spelling. A later chunk's binding takes
 * a spelling no chunk uses, shared by every later chunk that imports the same export under that
 * local. Returns each such chunk's renames; `taken` receives the new spellings.
 */
function collidingImportLocalRenames(
  chunks: readonly ChunkParts[],
  taken: Set<string>,
): ReadonlyMap<number, ReadonlyMap<string, string>> {
  const owners = new Map<string, { readonly specifier: string; readonly imported: string }>();
  const chosen = new Map<string, string>();
  const renames = new Map<number, Map<string, string>>();
  chunks.forEach((chunk, index) => {
    for (const imp of chunk.imports) {
      for (const spec of imp.named) {
        const owner = owners.get(spec.local);
        if (owner === undefined) {
          owners.set(spec.local, { specifier: imp.specifier, imported: spec.imported });
          continue;
        }
        if (owner.specifier === imp.specifier && owner.imported === spec.imported) continue;
        const key = JSON.stringify([imp.specifier, spec.imported, spec.local]);
        let local = chosen.get(key);
        if (local === undefined) {
          local = pickOccupiedLocal(taken, spec.local);
          taken.add(local);
          chosen.set(key, local);
          owners.set(local, { specifier: imp.specifier, imported: spec.imported });
        }
        let chunkRenames = renames.get(index);
        if (chunkRenames === undefined) renames.set(index, (chunkRenames = new Map()));
        chunkRenames.set(spec.local, local);
      }
    }
  });
  return renames;
}

function mergeNamed(chunks: readonly ChunkParts[]): Map<string, NamedImport[]> {
  const bySpec = new Map<string, NamedImport[]>();
  const pairSeen = new Map<string, Set<string>>();
  const localOwner = new Map<string, { readonly specifier: string; readonly imported: string }>();
  for (const chunk of chunks) {
    for (const imp of chunk.imports) {
      let named = bySpec.get(imp.specifier);
      if (named === undefined) {
        named = [];
        bySpec.set(imp.specifier, named);
      }
      let seen = pairSeen.get(imp.specifier);
      if (seen === undefined) {
        seen = new Set();
        pairSeen.set(imp.specifier, seen);
      }
      for (const spec of imp.named) {
        const owner = localOwner.get(spec.local);
        if (
          owner !== undefined &&
          (owner.specifier !== imp.specifier || owner.imported !== spec.imported)
        ) {
          fail(
            `mergeImports: local ${JSON.stringify(spec.local)} binds ${JSON.stringify(owner.imported)} from ${JSON.stringify(owner.specifier)} and ${JSON.stringify(spec.imported)} from ${JSON.stringify(imp.specifier)}`,
          );
        }
        localOwner.set(spec.local, { specifier: imp.specifier, imported: spec.imported });
        const key = `${spec.imported}\0${spec.local}`;
        if (seen.has(key)) continue;
        seen.add(key);
        named.push(spec);
      }
    }
  }
  const out = new Map<string, NamedImport[]>();
  for (const [spec, named] of bySpec) {
    named.sort((a, b) => {
      if (a.imported !== b.imported) return a.imported < b.imported ? -1 : 1;
      const aPlain = a.local === a.imported ? 0 : 1;
      const bPlain = b.local === b.imported ? 0 : 1;
      if (aPlain !== bPlain) return aPlain - bPlain;
      return a.local < b.local ? -1 : a.local > b.local ? 1 : 0;
    });
    out.set(spec, named);
  }
  return out;
}

function printNamed(named: NamedImport): string {
  if (named.imported === "*") return `* as ${named.local}`;
  if (named.imported === "default") return named.local;
  return named.local === named.imported ? named.imported : `${named.imported} as ${named.local}`;
}

function printImportHeader(merged: Map<string, NamedImport[]>): string {
  const specifiers = [...merged.keys()].sort();
  const lines: string[] = [];
  for (const spec of specifiers) {
    const named = merged.get(spec)!;
    if (named.length === 0) {
      lines.push(`import ${JSON.stringify(spec)};`);
      continue;
    }
    const star = named.filter((n) => n.imported === "*");
    const def = named.filter((n) => n.imported === "default");
    const rest = named.filter((n) => n.imported !== "*" && n.imported !== "default");
    if (star.length > 0) {
      for (const binding of star)
        lines.push(`import ${printNamed(binding)} from ${JSON.stringify(spec)};`);
    }
    const clause: string[] = [];
    if (def.length > 0) clause.push(printNamed(def[0]!));
    if (rest.length > 0) clause.push(`{ ${rest.map(printNamed).join(", ")} }`);
    if (clause.length > 0) {
      lines.push(`import ${clause.join(", ")} from ${JSON.stringify(spec)};`);
    }
  }
  return lines.join("\n");
}

/**
 * Chunk scans depend only on the chunk text, and unchanged components emit identical chunks on
 * every edit. Successful scans are kept, least recently used first out; failures are not cached.
 */
const CHUNK_SCAN_CACHE_LIMIT = 1024;

function cachedChunkScan<T>(cache: Map<string, T>, code: string, scan: () => T): T {
  const cached = cache.get(code);
  if (cached !== undefined) {
    cache.delete(code);
    cache.set(code, cached);
    return cached;
  }
  const value = scan();
  cache.set(code, value);
  if (cache.size > CHUNK_SCAN_CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return value;
}

const OCCUPANCY_BY_CHUNK = new Map<string, ChunkOccupancy>();
const PARTS_BY_CHUNK = new Map<string, ChunkParts>();
const IDENTIFIERS_BY_CHUNK = new Map<string, ReadonlySet<string>>();

/** Per-link scans. A restored session owns its caches until accepted history binds its module. */
export interface ClientChunkScanSessionV1 {
  readonly restored?: ReadonlyMap<string, unknown>;
  readonly records: Map<string, ClientChunkScanRecordV1>;
  readonly occupancy: Map<string, ChunkOccupancy>;
  readonly parts: Map<string, ChunkParts>;
  readonly identifiers: Map<string, ReadonlySet<string>>;
  readonly checks: Map<string, MergedModuleCheckV1>;
}

/** One merge's exact reads, independently of the complete link's shared snapshot. */
type MergeScanSession = ClientChunkScanSessionV1 & {
  readonly consumedRecords: Map<string, ClientChunkScanRecordV1>;
};

export function clientChunkScanSessionV1(
  restored?: ReadonlyMap<string, unknown>,
): ClientChunkScanSessionV1 {
  return {
    ...(restored === undefined ? {} : { restored }),
    records: new Map(),
    occupancy: restored === undefined ? OCCUPANCY_BY_CHUNK : new Map(),
    parts: restored === undefined ? PARTS_BY_CHUNK : new Map(),
    identifiers: restored === undefined ? IDENTIFIERS_BY_CHUNK : new Map(),
    checks: restored === undefined ? CHECKS_BY_JOB : new Map(),
  };
}

/** Called only after the candidate module equals the independently accepted served module. */
export function promoteClientChunkScansV1(session: ClientChunkScanSessionV1): void {
  for (const record of session.records.values()) {
    if (record.op === "checkMergedModule") {
      cachedChunkScan(CHECKS_BY_JOB, record.key, () => record.output);
      continue;
    }
    if (record.op === "renameChunk") {
      rememberChunkRename(record.chunk, record.output);
      continue;
    }
    const { op, job, output } = record;
    if (op === "chunkOccupancy")
      cachedChunkScan(OCCUPANCY_BY_CHUNK, job.code, () => output as ChunkOccupancy);
    else if (op === "chunkParts")
      cachedChunkScan(PARTS_BY_CHUNK, job.code, () => output as ChunkParts);
    else cachedChunkScan(IDENTIFIERS_BY_CHUNK, job.code, () => output as ReadonlySet<string>);
  }
}

/**
 * A merged-module check is a pure function of its job, and a link re-checks every unchanged slot's
 * delta module with the same job. Successful checks are kept by a digest of the whole job, so the
 * cache holds no module text; failures are not cached.
 */
const CHECKS_BY_JOB = new Map<string, MergedModuleCheckV1>();
let CHUNK_SCAN_CACHE_EPOCH = 0;

/** Layout reuse shares the test-reset lifetime of the scan/check caches it replaces. */
export function clientChunkScanCacheEpochV1(): number {
  return CHUNK_SCAN_CACHE_EPOCH;
}

async function checkedMerge(
  job: MergedModuleCheckJobV1,
  session: MergeScanSession,
): Promise<MergedModuleCheckV1> {
  const key = clientMergedModuleCheckKeyV1(job);
  const restored =
    session.restored === undefined
      ? undefined
      : restoredClientMergedModuleCheckV1(session.restored, key);
  const checked =
    restored ??
    session.checks.get(key) ??
    (await clientTransformPort().run("checkMergedModule", job));
  const record: ClientChunkScanRecordV1 = { op: "checkMergedModule", key, output: checked };
  session.records.set(key, record);
  session.consumedRecords.set(key, record);
  return cachedChunkScan(session.checks, key, () => checked);
}

/** Empty the chunk-scan and check caches, so a test observes a cold link. */
export function resetChunkScanCachesForTests(): void {
  CHUNK_SCAN_CACHE_EPOCH += 1;
  OCCUPANCY_BY_CHUNK.clear();
  PARTS_BY_CHUNK.clear();
  IDENTIFIERS_BY_CHUNK.clear();
  CHECKS_BY_JOB.clear();
  RENAMED_BY_CHUNK.clear();
  UNCOMPARED_IDLE_SCANS.clear();
}

type ChunkScanOp = "chunkOccupancy" | "chunkParts" | "chunkIdentifiers";

/**
 * `KARST_REUSE_ASSERT`: the parts of each idle scan the caches kept and no link has compared with
 * a cold scan yet, by chunk text (the cache key's own string). Bounded like the caches.
 */
const UNCOMPARED_IDLE_SCANS = new Map<string, Partial<ChunkScanV1>>();

/**
 * Keep an idle scan the transform worker made of a chunk it compiled under the chunk's text, as a
 * link's own scan of that text is kept. The link that merges the chunk then sends no scan job. A
 * part the scan could not produce is not kept, so the link's own job reports the failure.
 */
function rememberIdleChunkScan(code: string, scan: ChunkScanV1): void {
  const kept: { -readonly [K in keyof ChunkScanV1]?: ChunkScanV1[K] } = {};
  const { occupancy, parts, identifiers } = scan;
  if (
    occupancy !== null &&
    cachedChunkScan(OCCUPANCY_BY_CHUNK, code, () => occupancy) === occupancy
  )
    kept.occupancy = occupancy;
  if (parts !== null && cachedChunkScan(PARTS_BY_CHUNK, code, () => parts) === parts)
    kept.parts = parts;
  if (
    identifiers !== null &&
    cachedChunkScan(IDENTIFIERS_BY_CHUNK, code, () => identifiers) === identifiers
  )
    kept.identifiers = identifiers;
  if (!reuseAssertEnabled() || Object.keys(kept).length === 0) return;
  UNCOMPARED_IDLE_SCANS.set(code, kept);
  if (UNCOMPARED_IDLE_SCANS.size > CHUNK_SCAN_CACHE_LIMIT)
    UNCOMPARED_IDLE_SCANS.delete(UNCOMPARED_IDLE_SCANS.keys().next().value!);
}

/**
 * The most compile replies whose idle scan has not arrived; an older one is forgotten. Equal to
 * the worker's queue bound (`IDLE_SCANS_QUEUED_LIMIT`).
 */
const IDLE_SCAN_AWAITED_LIMIT = 64;

/**
 * Caller side of one transform worker's idle scans. `replied` notes each compile reply's chunk
 * text under its request id; `received` decodes an idle scan message (a coded boundary fault when
 * malformed) and keeps the scan under that text, the string the compile reply and the caller's
 * compile store already hold. The worker scans in reply order and only drops chunks, so a scan for
 * request `id` settles every earlier request too.
 */
export function createIdleChunkScanReceiverV1(): {
  replied(id: number, op: string, output: unknown): void;
  received(message: unknown): void;
} {
  const awaited = new Map<number, string>();
  return {
    replied(id, op, output) {
      if (op !== "compileDeclaration") return;
      awaited.set(id, (output as { readonly code: string }).code);
      if (awaited.size > IDLE_SCAN_AWAITED_LIMIT) awaited.delete(awaited.keys().next().value!);
    },
    received(message) {
      const { id, scan } = decodeClientTransformChunkScanV1(message);
      const code = awaited.get(id);
      for (const awaitedId of awaited.keys()) {
        if (awaitedId > id) break;
        awaited.delete(awaitedId);
      }
      if (code !== undefined) rememberIdleChunkScan(code, scan);
    },
  };
}

const scanView = (scan: unknown): string =>
  JSON.stringify(scan, (_key, value: unknown) =>
    value instanceof Set ? { set: [...(value as Set<unknown>)] } : value,
  );

/**
 * `KARST_REUSE_ASSERT`: the first link that meets `code` after an idle scan of it was kept
 * compares every kept part with a cold scan of the same text.
 */
function assertIdleScanIsCold(code: string): void {
  const kept = UNCOMPARED_IDLE_SCANS.get(code);
  if (kept === undefined) return;
  UNCOMPARED_IDLE_SCANS.delete(code);
  const cold = chunkScanJob({ code, filename: chunkFilename(0) });
  for (const part of ["occupancy", "parts", "identifiers"] as const) {
    if (kept[part] !== undefined && scanView(kept[part]) !== scanView(cold[part]))
      throw new Error(
        "an idle chunk scan differs from a cold scan of the same chunk (KARST_REUSE_ASSERT)",
      );
  }
}

/**
 * One `chunkScan` job, one parse, per distinct text the occupancy cache lacks,
 * issued before awaiting any reply. Its parts and identifiers are cached under
 * the same text, where the scans of chunks that allocation leaves unrenamed
 * find them; its occupancy is returned for the occupancy prefetch. A scan it
 * could not produce is left out, so that scan's own job runs and reports the
 * failure as before. An idle scan (`createIdleChunkScanReceiverV1`) is read only if it
 * has arrived; the link never waits for one, and its own job drops that chunk
 * from the worker's idle queue.
 */
async function prefetchCombinedChunkScans(
  modules: readonly string[],
  session: ClientChunkScanSessionV1,
): Promise<ReadonlyMap<string, ChunkOccupancy>> {
  const port = clientTransformPort();
  const pending = new Map<string, Promise<ChunkScanV1>>();
  modules.forEach((code, index) => {
    assertIdleScanIsCold(code);
    if (session.occupancy.has(code)) return;
    if (
      pending.has(code) ||
      (session.restored !== undefined &&
        session.restored.has(
          clientChunkScanKeyV1("chunkOccupancy", { code, filename: chunkFilename(index) }),
        ))
    )
      return;
    workCount("client-executor.chunk-scan.link");
    const reply = port.run("chunkScan", { code, filename: chunkFilename(index) });
    reply.catch(() => undefined);
    pending.set(code, reply);
  });
  const occupancy = new Map<string, ChunkOccupancy>();
  for (const [code, reply] of pending) {
    let scan: ChunkScanV1;
    try {
      scan = await reply;
    } catch {
      continue;
    }
    if (scan.occupancy !== null) occupancy.set(code, scan.occupancy);
    const { parts, identifiers } = scan;
    if (parts !== null) cachedChunkScan(session.parts, code, () => parts);
    if (identifiers !== null) cachedChunkScan(session.identifiers, code, () => identifiers);
  }
  return occupancy;
}

type SettledScan<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: unknown }>;

/** Each distinct chunk text's scan: the cached result, or the port's reply. */
type ChunkScans<T> = ReadonlyMap<string, SettledScan<T>>;

/**
 * Issue one port job per distinct text `cache` lacks, before awaiting any
 * reply, and settle them all. A text's first index names its job, as the
 * first scan of it would. Cached results are taken into the snapshot too, so
 * the merge reads every scan from it even if a concurrent merge evicts one.
 * Nothing is stored or thrown here: the merge reads the snapshot in its own
 * order through `scannedChunk`, which caches successes and throws the first
 * failure it meets.
 */
async function prefetchChunkScans<K extends ChunkScanOp>(
  op: K,
  cache: { get(code: string): ClientTransformOutput<K> | undefined },
  codes: readonly string[],
  filenameOf: (index: number) => string,
  session: ClientChunkScanSessionV1,
): Promise<ChunkScans<ClientTransformOutput<K>>> {
  const port = clientTransformPort();
  const scans = new Map<
    string,
    SettledScan<ClientTransformOutput<K>> | Promise<ClientTransformOutput<K>>
  >();
  codes.forEach((code, index) => {
    if (scans.has(code)) return;
    const job = { code, filename: filenameOf(index) };
    const restored =
      session.restored === undefined
        ? undefined
        : restoredClientChunkScanV1(session.restored, op, job);
    const cached = restored ?? cache.get(code);
    if (cached !== undefined) {
      scans.set(code, { ok: true, value: cached });
      return;
    }
    const reply = port.run(op, { code, filename: filenameOf(index) } as ClientTransformInput<K>);
    reply.catch(() => undefined);
    scans.set(code, reply);
  });
  const settled = new Map<string, SettledScan<ClientTransformOutput<K>>>();
  for (const [code, scan] of scans) {
    if (!(scan instanceof Promise)) {
      settled.set(code, scan);
      continue;
    }
    try {
      settled.set(code, { ok: true, value: await scan });
    } catch (error) {
      settled.set(code, { ok: false, error });
    }
  }
  return settled;
}

function scannedChunk<T>(cache: Map<string, T>, code: string, scans: ChunkScans<T>): T {
  const scan = scans.get(code)!;
  if (!scan.ok) throw scan.error;
  cache.delete(code);
  return cachedChunkScan(cache, code, () => scan.value);
}

function recordConsumedScan<K extends ChunkScanOp>(
  session: MergeScanSession,
  op: K,
  code: string,
  filename: string,
  output: ClientTransformOutput<K>,
): void {
  const job = { code, filename };
  const key = clientChunkScanKeyV1(op, job);
  const record: ClientChunkScanRecordV1 = { op, job, output };
  session.records.set(key, record);
  session.consumedRecords.set(key, record);
}

const chunkFilename = (index: number): string => `chunk-${index}.js`;

/**
 * Without source maps a rename rewrite depends only on the chunk text and the names chosen for
 * it, and an unchanged chunk is allocated the same names until a chunk before it changes. The
 * latest rewrite of each text is kept, least recently used first out.
 */
const RENAME_CACHE_LIMIT = 4096;
const RENAMED_BY_CHUNK = new Map<string, ClientChunkRenameV1>();

function rememberChunkRename(chunk: string, rename: ClientChunkRenameV1): void {
  RENAMED_BY_CHUNK.delete(chunk);
  RENAMED_BY_CHUNK.set(chunk, rename);
  if (RENAMED_BY_CHUNK.size > RENAME_CACHE_LIMIT)
    RENAMED_BY_CHUNK.delete(RENAMED_BY_CHUNK.keys().next().value!);
}

function babelRename(
  code: string,
  map: unknown,
  filename: string,
  moduleRenames: ReadonlyMap<string, string>,
  wrapRenames: ReadonlyMap<string, string>,
  sourceMaps: boolean,
): { readonly code: string; readonly map: unknown } {
  workCount("client-executor.merge-rename.applied");
  const result = transformSync(code, {
    babelrc: false,
    configFile: false,
    ast: false,
    code: true,
    sourceMaps,
    inputSourceMap: (map ?? undefined) as import("@babel/core").TransformOptions["inputSourceMap"],
    filename,
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    plugins: [
      (): { visitor: object } => ({
        visitor: {
          Program(path: NodePath<t.Program>) {
            for (const [from, to] of moduleRenames) {
              if (from !== to && path.scope.hasBinding(from)) path.scope.rename(from, to);
            }
            const exported = path.get("body").find((s) => s.isExportDefaultDeclaration());
            if (exported === undefined) return;
            const decl = exported.get("declaration");
            if (Array.isArray(decl) || !decl.isArrowFunctionExpression()) return;
            for (const [from, to] of wrapRenames) {
              if (from !== to && decl.scope.hasBinding(from)) decl.scope.rename(from, to);
            }
          },
        },
      }),
    ],
  });
  if (result?.code == null) fail("mergeImports: occupancy rewrite produced no code");
  return { code: result.code, map: result.map ?? null };
}

/**
 * Rewrite one chunk under the names allocated to it. A rewrite with source maps runs Babel every
 * time, over the chunk's input map: it reads and writes no row and no cache. Without maps the
 * rewrite is the session's stored row, then the kept rewrite, then Babel, and the link records it
 * as a row. A restored session's own rewrite waits for acceptance like its scans.
 */
function applyRenames(
  code: string,
  map: unknown,
  filename: string,
  moduleRenames: ReadonlyMap<string, string>,
  wrapRenames: ReadonlyMap<string, string>,
  sourceMaps: boolean,
  session: MergeScanSession,
): { readonly code: string; readonly map: unknown } {
  if (sourceMaps) {
    const mapped = babelRename(code, map, filename, moduleRenames, wrapRenames, true);
    return normalizeClientWrapperWithMap(mapped.code, mapped.map);
  }
  const renames = JSON.stringify([[...moduleRenames], [...wrapRenames]]);
  const key = clientChunkRenameKeyV1(code, renames);
  const consumed = (output: ClientChunkRenameV1) => {
    const record: ClientChunkScanRecordV1 = { op: "renameChunk", key, chunk: code, output };
    session.records.set(key, record);
    session.consumedRecords.set(key, record);
    return { code: output.code, map: null };
  };
  const restored =
    session.restored === undefined
      ? undefined
      : restoredClientChunkRenameV1(session.restored, key, renames);
  if (restored !== undefined) {
    workCount("client-executor.merge-rename.restored");
    return consumed(restored);
  }
  const retained = RENAMED_BY_CHUNK.get(code);
  if (retained !== undefined && retained.renames === renames) {
    rememberChunkRename(code, retained);
    workCount("client-executor.merge-rename.reused");
    return consumed(retained);
  }
  const rewritten = babelRename(code, null, filename, moduleRenames, wrapRenames, false);
  const output: ClientChunkRenameV1 = Object.freeze({
    renames,
    code: rewritten.code.replace(/export default client =>/g, "export default (client) =>"),
  });
  if (session.restored === undefined) rememberChunkRename(code, output);
  return consumed(output);
}

/** Names taken by earlier picks, or by the chunk's own bindings other than `name`. */
function takenBesides(
  taken: ReadonlySet<string>,
  own: ReadonlySet<string>,
  name: string,
): TakenNames {
  return { has: (n) => taken.has(n) || (n !== name && own.has(n)) };
}

/**
 * Allocate module-scope and wrap-body names across the chunks that merge.
 * Per-chunk tags are not an allocation — two slots can share an 8-hex tag.
 */
function allocateMergedBindings(
  modules: readonly string[],
  occupancy: ChunkScans<ChunkOccupancy>,
  session: MergeScanSession,
  maps: readonly unknown[] = [],
  sourceMaps = true,
): { readonly code: string; readonly map: unknown }[] {
  const takenModule = new Set<string>();
  const takenWrap = new Set<string>();
  return modules.map((code, i) => {
    const filename = chunkFilename(i);
    const names = scannedChunk(session.occupancy, code, occupancy);
    recordConsumedScan(session, "chunkOccupancy", code, filename, names);
    const moduleRenames = new Map<string, string>();
    for (const name of names.moduleTop) {
      const chosen = pickOccupiedLocal(takenBesides(takenModule, names.moduleAll, name), name);
      takenModule.add(chosen);
      if (chosen !== name) moduleRenames.set(name, chosen);
    }
    for (const n of names.moduleAll) takenModule.add(n);
    const wrapRenames = new Map<string, string>();
    for (const name of names.wrapTop) {
      if (WRAP_API_KEYS.has(name)) continue;
      const chosen = pickOccupiedLocal(takenBesides(takenWrap, names.wrapAll, name), name);
      takenWrap.add(chosen);
      if (chosen !== name) wrapRenames.set(name, chosen);
    }
    for (const n of names.wrapAll) takenWrap.add(n);
    if (moduleRenames.size === 0 && wrapRenames.size === 0)
      return { code, map: sourceMaps ? (maps[i] ?? null) : null };
    return applyRenames(
      code,
      sourceMaps ? (maps[i] ?? null) : null,
      filename,
      moduleRenames,
      wrapRenames,
      sourceMaps,
      session,
    );
  });
}

function everyIdentifierName(
  modules: readonly string[],
  identifiers: ChunkScans<ReadonlySet<string>>,
  session: MergeScanSession,
): Set<string> {
  const names = new Set<string>();
  for (const [index, code] of modules.entries()) {
    const scanned = scannedChunk(session.identifiers, code, identifiers);
    recordConsumedScan(session, "chunkIdentifiers", code, `identifier-${index}.js`, scanned);
    for (const name of scanned) {
      names.add(name);
    }
  }
  return names;
}

function mergeEvents(chunks: readonly ChunkParts[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of chunks) {
    for (const ev of chunk.events) {
      if (seen.has(ev)) continue;
      seen.add(ev);
      out.push(ev);
    }
  }
  return out;
}

/**
 * Hoist-and-dedupe import headers, merge `_$delegateEvents` (set-add, idempotent),
 * concatenate module-scope templates, and wrap every declaration body in one
 * ClientModuleInitializer default export. Both merge passes are load-bearing.
 *
 * Babel work runs through the client transform port: chunk scans the caches
 * lack, then one check of the assembled module. Renames, assembly and every
 * cache stay on the calling thread.
 */
export async function mergeImports(
  modules: readonly string[],
  initializer?: MergeInitializer,
  options: MergeOptions = {},
): Promise<{
  readonly code: string;
  readonly placements: readonly MergePlacement[];
  readonly allocated: readonly { readonly code: string; readonly map: unknown }[];
  readonly records: ReadonlyMap<string, ClientChunkScanRecordV1>;
}> {
  if (modules.length === 0) {
    fail("mergeImports: no modules to merge");
  }
  const session = options.scans ?? clientChunkScanSessionV1();
  const records = new Map<string, ClientChunkScanRecordV1>();
  // Each restored link resolves complete job keys before using locally computed scans.
  // Concurrent delta links get independent lookup maps but share the consumed-record set.
  const scans: MergeScanSession =
    session.restored === undefined
      ? { ...session, consumedRecords: records }
      : {
          ...session,
          consumedRecords: records,
          occupancy: new Map<string, ChunkOccupancy>(),
          parts: new Map<string, ChunkParts>(),
          identifiers: new Map<string, ReadonlySet<string>>(),
        };
  const combined = await prefetchCombinedChunkScans(modules, scans);
  const occupancy = await prefetchChunkScans(
    "chunkOccupancy",
    { get: (code) => scans.occupancy.get(code) ?? combined.get(code) },
    modules,
    chunkFilename,
    scans,
  );
  const sourceMaps = options.sourceMaps !== false;
  let allocated = allocateMergedBindings(modules, occupancy, scans, options.maps, sourceMaps);
  let allocatedCodes = allocated.map((chunk) => chunk.code);
  const [parts, identifierScans] = await Promise.all([
    prefetchChunkScans("chunkParts", scans.parts, allocatedCodes, chunkFilename, scans),
    prefetchChunkScans(
      "chunkIdentifiers",
      scans.identifiers,
      allocatedCodes,
      (index) => `identifier-${index}.js`,
      scans,
    ),
  ]);
  const partsOf = (codes: readonly string[], scanned: ChunkScans<ChunkParts>) =>
    codes.map((code, index) => {
      const value = scannedChunk(scans.parts, code, scanned);
      recordConsumedScan(scans, "chunkParts", code, chunkFilename(index), value);
      return value;
    });
  let chunks = partsOf(allocatedCodes, parts);
  const identifiers = everyIdentifierName(allocatedCodes, identifierScans, scans);
  const importRenames = collidingImportLocalRenames(chunks, identifiers);
  if (importRenames.size > 0) {
    allocated = allocated.map((chunk, index) => {
      const renames = importRenames.get(index);
      return renames === undefined
        ? chunk
        : applyRenames(
            chunk.code,
            chunk.map,
            chunkFilename(index),
            renames,
            new Map(),
            sourceMaps,
            scans,
          );
    });
    allocatedCodes = allocated.map((chunk) => chunk.code);
    chunks = partsOf(
      allocatedCodes,
      await prefetchChunkScans("chunkParts", scans.parts, allocatedCodes, chunkFilename, scans),
    );
  }
  const named = mergeNamed(chunks);
  const scopeGroups = chunks
    .map((c, i) => ({ chunkIndex: i, slices: c.scopeSlices }))
    .filter((g) => g.slices.length > 0);
  const scope = scopeGroups.map((g) => g.slices.map((s) => s.text).join("\n")).join("\n");
  const events = mergeEvents(chunks);
  const bodySlices = chunks
    .map((c, i) =>
      c.body !== undefined && c.body.text.length > 0 ? { chunkIndex: i, slice: c.body } : undefined,
    )
    .filter((b): b is { chunkIndex: number; slice: SourceSlice } => b !== undefined);
  const bodies = bodySlices.map((b) => b.slice.text).join("\n");
  const registerName = pickOccupiedLocal(identifiers, "_$registerClientModule");
  const contextBinding = "client";
  // Only caller-derived, narrowed bindings cross this seam. The broad client
  // context remains in the outer initializer and is never a register argument.
  const additionalBindings = initializer?.registerBindings?.(contextBinding) ?? [];
  const registerParams = [
    ...CLIENT_METHODS,
    ...additionalBindings.map((binding) => binding.parameter),
  ].join(", ");
  const registerArgs = [
    ...CLIENT_METHODS.map((name) => `${contextBinding}.${name}`),
    ...additionalBindings.map((binding) => binding.argument),
  ].join(", ");
  const initializerStatements = initializer?.statements(contextBinding) ?? [];
  const footer =
    events.length === 0
      ? ""
      : `\n_$delegateEvents([${events.map((e) => JSON.stringify(e)).join(", ")}]);`;
  const registerPrefix = `function ${registerName}(${registerParams}) {\n`;
  const register = `${registerPrefix}${bodies}\n}`;
  const initialize = [
    `export default (${contextBinding}) => {`,
    ...initializerStatements,
    `  ${registerName}(${registerArgs});`,
    `};${footer}`,
  ].join("\n");
  const wrap = `${register}\n${initialize}`;
  const assemble = (imports: Map<string, NamedImport[]>) => {
    if (options.ownerScopeChunks !== undefined) {
      if (sourceMaps || events.length > 0)
        fail("SSR owner factories require unmapped server chunks");
      const phase = (scopePhase: boolean) =>
        bodySlices
          .filter((body) => options.ownerScopeChunks!.has(body.chunkIndex) === scopePhase)
          .map((body) => body.slice.text)
          .join("\n");
      return {
        code: [
          printImportHeader(imports),
          `export default (${contextBinding}) => {`,
          scope,
          ...initializerStatements,
          registerPrefix,
          `return [() => {\n${phase(true)}\n}, () => {\n${phase(false)}\n}];`,
          `}`,
          `return ${registerName}(${registerArgs});`,
          `};\n`,
        ].join("\n"),
        placements: [],
      };
    }
    return assembleMerged(
      printImportHeader(imports),
      scope,
      scopeGroups,
      wrap,
      bodies,
      bodySlices,
      registerPrefix,
    );
  };
  let assembled = assemble(named);
  let trailer: string | null = null;
  let trailerFailure: { readonly error: unknown } | undefined;
  try {
    trailer = options.trailer?.() ?? "";
  } catch (error) {
    trailerFailure = { error };
  }
  const check = (code: string, census: boolean) =>
    checkedMerge(
      {
        code,
        trailer,
        census,
        slot: options.diagnosticSlot ?? "<merge>",
        droppedNames: options.droppedNames ?? [],
        foreignNames: options.foreignNames ?? [],
      },
      scans,
    );
  const checked = await check(assembled.code, options.pruneUnreferencedImports === true);
  if (checked.kind === "unreferenced") {
    const unused = new Set(checked.locals);
    const pruned = new Map<string, NamedImport[]>();
    for (const [specifier, rows] of named) {
      const kept = rows.filter((row) => !unused.has(row.local));
      if (rows.length === 0 || kept.length > 0) pruned.set(specifier, kept);
    }
    assembled = assemble(pruned);
    await check(assembled.code, false);
  }
  // The trailer is built after the merge checks, so their failures come first.
  if (trailerFailure !== undefined) throw trailerFailure.error;
  return {
    code: `${assembled.code}${trailer!}`,
    placements: assembled.placements,
    allocated,
    records,
  };
}

function assembleMerged(
  header: string,
  scope: string,
  scopeGroups: readonly { readonly chunkIndex: number; readonly slices: readonly SourceSlice[] }[],
  wrap: string,
  bodies: string,
  bodySlices: readonly { readonly chunkIndex: number; readonly slice: SourceSlice }[],
  registerPrefix: string,
): { readonly code: string; readonly placements: readonly MergePlacement[] } {
  const parts: { kind: "header" | "scope" | "wrap"; text: string }[] = [];
  if (header.length > 0) parts.push({ kind: "header", text: header });
  if (scope.length > 0) parts.push({ kind: "scope", text: scope });
  parts.push({ kind: "wrap", text: wrap });
  const code = `${parts.map((p) => p.text).join("\n")}\n`;

  const placements: MergePlacement[] = [];
  let cursor = 0;
  let scopeStart = -1;
  let wrapStart = -1;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.kind === "scope") scopeStart = cursor;
    if (part.kind === "wrap") wrapStart = cursor;
    cursor += part.text.length;
    if (i < parts.length - 1) cursor += 1;
  }
  if (scopeStart >= 0) {
    let s = scopeStart;
    for (const group of scopeGroups) {
      let t = s;
      for (const slice of group.slices) {
        placements.push({
          chunkIndex: group.chunkIndex,
          isolatedStart: slice.start,
          isolatedEnd: slice.end,
          finalStart: t,
          finalEnd: t + slice.text.length,
        });
        t += slice.text.length + 1;
      }
      s += group.slices.map((x) => x.text).join("\n").length + 1;
    }
  }
  if (bodies.length > 0 && wrapStart >= 0) {
    let b = wrapStart + registerPrefix.length;
    for (const body of bodySlices) {
      placements.push({
        chunkIndex: body.chunkIndex,
        isolatedStart: body.slice.start,
        isolatedEnd: body.slice.end,
        finalStart: b,
        finalEnd: b + body.slice.text.length,
      });
      b += body.slice.text.length + 1;
    }
  }
  return { code, placements };
}
