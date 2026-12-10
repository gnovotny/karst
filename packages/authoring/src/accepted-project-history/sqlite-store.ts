import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
} from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { constants as zlib, zstdCompress, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { workCount, workTimed } from "@karst/crypto/work";
import type {
  AcceptedHistoryConnection,
  AcceptedHistoryDatabase,
  AcceptedHistoryOpenMode,
  AcceptedHistoryStatement,
} from "@karst/os";
import type { BrowserAcceptedHistoryDatabase } from "@karst/os/browser-sqlite";
import { nodeAcceptedHistoryDatabase } from "@karst/os/node";
import { ANNOTATION_SCHEMA_STATEMENTS, HistoryAnnotations } from "./annotations.js";
import {
  formatRevisionTitleV1,
  parseRevisionOriginV1,
  parseSourceInvocationKeyV1,
  revisionShortLengthBetween,
  revisionShortLengthOf,
  type ResolvedRevisionMetadataV1,
  type RestoreProvenanceV1,
  type RevisionOriginV1,
  type SourceInvocationKeyV1,
} from "../project-history-metadata.js";

import {
  decodeAcceptedHistorySchema,
  decodeAcceptedProjectCheckpointDescriptorV2,
  decodeFinalAcceptedHistoryWalEntryV3,
  encodeAcceptedHistorySchema,
  encodeAcceptedProjectCheckpointDescriptorV2,
  encodeFinalAcceptedHistoryWalEntryV3,
  retainedFinalAcceptedHistoryWalEntryBytes,
  type AcceptedHistoryWalObjectReaderV1,
  type AcceptedProjectCheckpointDescriptorV2,
  type FinalAcceptedHistoryWalEntryV3,
} from "./codec.js";
import type {
  AcceptedHistoryIdentityV1,
  AcceptedHistoryMode,
  AcceptedHistoryObjectV1,
  AcceptedHistoryObjectInputV1,
  AcceptedHistorySchemaSelection,
  DurableCanonicalObjectV1,
  DurableObjectFamily,
} from "./objects.js";
import { createProjectAnalysisCacheOwnerV1 } from "../project-analysis-cache.js";
import {
  DurableObjectIntegrityError,
  isAcceptedHistoryReferenceOfAdmitted,
  requireDurableObjectFamily,
  admitDurableCanonicalObject,
  cloneDurableCanonicalObject,
  createAcceptedHistoryObject,
  decodeStoredAcceptedHistoryObject,
  storedAcceptedHistoryReferenceObject,
  retainedAcceptedHistoryObjectEnvelope,
  retainedAcceptedHistoryObjectPayload,
  reuseAdmittedDurableCanonicalObject,
} from "./objects.js";

const DATABASE_NAME = "history.sqlite";
const SQLITE_APPLICATION_ID = 0x54524831;
/** `browser-runtime/producer/admitted-starter-worker.js` checks the same value. */
const SQLITE_USER_VERSION = 14;
const STORAGE_EPOCH = "accepted-history-sqlite/1";
const VERIFIED_VALUE_CACHE_BYTES = 64 * 1024 * 1024;
const SQLITE_HEADER = Uint8Array.from(new TextEncoder().encode("SQLite format 3\0"));
/** WAL frames not yet in the database file at which `checkpointWal` copies them. */
const WAL_CHECKPOINT_PAGES = 1_000;
/**
 * SQLite's automatic checkpoint, run inside the commit that crosses it, is only a backstop: it
 * bounds the WAL when no delivery completes. Serving runs `checkpointWal` far below it.
 */
const WAL_AUTOCHECKPOINT_PAGES = 10_000;

function browserDatabase(
  database: AcceptedHistoryDatabase,
): database is BrowserAcceptedHistoryDatabase {
  return "kind" in database && database.kind === "opfs-sahpool";
}

const SQLITE_ACCEPTED_HISTORY_OBJECT_CODECS = Object.freeze([
  "accepted-history-object/1",
  "accepted-history-reference/2",
  "artifact-piece/1",
  "style-object/1",
  "authored-site-roster/1",
  "authored-site-roster-part/1",
  "part-tree-node/1",
  "project-correspondence/1",
  "project-correspondence-part/1",
  "authored-site-lineage-witness/1",
] as const);

export type SqliteAcceptedHistoryObjectCodec =
  (typeof SQLITE_ACCEPTED_HISTORY_OBJECT_CODECS)[number];

/**
 * The Node writer stores a row of at least this many bytes as a zstd frame when the frame is
 * smaller. Below it a call costs more than the bytes it saves.
 */
const COMPRESSED_ROW_MIN_BYTES = 4096;
/**
 * The largest raw row a read decompresses: a frame that claims more is corrupt. A larger row is
 * stored raw, so every stored zstd row opens.
 */
const COMPRESSED_ROW_MAX_RAW_BYTES = 17 * 1024 * 1024;
const ZSTD_ROW_OPTIONS = Object.freeze({
  params: { [zlib.ZSTD_c_compressionLevel]: 3, [zlib.ZSTD_c_checksumFlag]: 1 },
});
/** zstd on the libuv pool: `compressCommittedRows` keeps the calling thread free. */
const zstdCompressOnPool = promisify(zstdCompress);

/** A row an acceptance committed raw that a zstd frame may replace. */
interface UncompressedRow {
  readonly namespace: string;
  readonly objectId: string;
  readonly codec: SqliteAcceptedHistoryObjectCodec;
  readonly bytes: Uint8Array;
}

/** Each row `compressCommittedRows` took with its frame; `undefined` where zstd does not shrink it. */
export type CompressedRowsV1 = readonly {
  readonly key: string;
  readonly row: UncompressedRow;
  readonly frame: Uint8Array | undefined;
}[];
/**
 * Each zstd row codec and the codec of its raw bytes: the two codecs that hold nearly every large
 * row. The frame's content checksum refuses a damaged payload on read.
 */
const ZSTD_ROW_CODECS: ReadonlyMap<string, SqliteAcceptedHistoryObjectCodec> = new Map([
  ["accepted-history-object+zstd/1", "accepted-history-object/1"],
  ["artifact-piece+zstd/1", "artifact-piece/1"],
]);
/**
 * The suffix of an analysis entry's codec when its row is a zstd frame. Entries are rewritten as
 * the project changes, so they follow the history rows' size rule under the codec their writer
 * names.
 */
const ANALYSIS_ZSTD_SUFFIX = "+zstd";
const ZSTD_STORED_CODECS: ReadonlyMap<string, string> = new Map(
  [...ZSTD_ROW_CODECS].map(([stored, codec]) => [codec, stored]),
);

const CODEC_EPOCHS_BYTES = Uint8Array.from(
  new TextEncoder().encode(
    `accepted-history-sqlite-codecs/5\n${[...SQLITE_ACCEPTED_HISTORY_OBJECT_CODECS, ...ZSTD_ROW_CODECS.keys(), `analysis-entry${ANALYSIS_ZSTD_SUFFIX}`].join("\n")}\n`,
  ),
);

const SCHEMA_STATEMENTS = Object.freeze([
  `CREATE TABLE accepted_entries (
    sequence INTEGER PRIMARY KEY CHECK(sequence >= 0),
    entry_id TEXT NOT NULL UNIQUE COLLATE BINARY,
    accepted_revision_id TEXT NOT NULL COLLATE BINARY,
    accepted_record_id TEXT NOT NULL COLLATE BINARY,
    occurrence_request_id TEXT NOT NULL UNIQUE COLLATE BINARY,
    assessment_id TEXT NOT NULL COLLATE BINARY,
    head_session_id TEXT NOT NULL COLLATE BINARY,
    head_wal_epoch TEXT NOT NULL COLLATE BINARY,
    head_sequence INTEGER NOT NULL CHECK(head_sequence = sequence),
    head_project_id TEXT NOT NULL COLLATE BINARY,
    entry_bytes BLOB NOT NULL,
    UNIQUE(accepted_revision_id, accepted_record_id),
    UNIQUE(head_session_id, head_wal_epoch, head_sequence, head_project_id)
  ) STRICT`,
  `CREATE INDEX accepted_entries_assessment
    ON accepted_entries(assessment_id)`,
  `CREATE TABLE store_meta (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    storage_epoch TEXT NOT NULL,
    session_id TEXT NOT NULL COLLATE BINARY,
    wal_epoch TEXT NOT NULL COLLATE BINARY,
    accepted_schema_bytes BLOB NOT NULL,
    codec_epochs_bytes BLOB NOT NULL,
    current_sequence INTEGER REFERENCES accepted_entries(sequence)
  ) STRICT`,
  // A rowid table: its key index holds ids alone. Without one the rows, most near 500 bytes and
  // some megabytes, sit in the key tree itself, about five to a page and eight levels deep after
  // 80 edits of a 161-module project.
  `CREATE TABLE canonical_objects (
    namespace TEXT NOT NULL COLLATE BINARY,
    object_id TEXT NOT NULL COLLATE BINARY,
    codec TEXT NOT NULL COLLATE BINARY,
    bytes BLOB NOT NULL,
    PRIMARY KEY(namespace, object_id)
  ) STRICT`,
  `CREATE TABLE delivery_acknowledgements (
    accepted_revision_id TEXT NOT NULL COLLATE BINARY,
    accepted_record_id TEXT NOT NULL COLLATE BINARY,
    delivery_intent_id TEXT NOT NULL COLLATE BINARY,
    PRIMARY KEY(accepted_revision_id, accepted_record_id),
    FOREIGN KEY(accepted_revision_id, accepted_record_id)
      REFERENCES accepted_entries(accepted_revision_id, accepted_record_id)
  ) STRICT, WITHOUT ROWID`,
  `CREATE TABLE analysis_snapshots (
    accepted_revision_id TEXT NOT NULL COLLATE BINARY,
    accepted_record_id TEXT NOT NULL COLLATE BINARY,
    derivation_context_id TEXT NOT NULL COLLATE BINARY,
    analysis_codec_epoch TEXT NOT NULL COLLATE BINARY,
    analysis_root_id TEXT NOT NULL COLLATE BINARY,
    binding_bytes BLOB NOT NULL,
    PRIMARY KEY(accepted_revision_id, accepted_record_id),
    FOREIGN KEY(accepted_revision_id, accepted_record_id)
      REFERENCES accepted_entries(accepted_revision_id, accepted_record_id)
  ) STRICT, WITHOUT ROWID`,
  `CREATE TABLE dependency_derivations (
    dependency_identity TEXT PRIMARY KEY COLLATE BINARY,
    derivation_id TEXT NOT NULL COLLATE BINARY,
    derivation_bytes BLOB NOT NULL
  ) STRICT, WITHOUT ROWID`,
  // Catalog record bodies by digest, outside acceptance: no closure names a row. A rowid table,
  // as for canonical_objects: rows are a few kilobytes.
  `CREATE TABLE catalog_records (
    digest TEXT PRIMARY KEY COLLATE BINARY,
    bytes BLOB NOT NULL
  ) STRICT`,
  `CREATE TABLE logical_archives (
    archive_id TEXT PRIMARY KEY COLLATE BINARY,
    accepted_revision_id TEXT COLLATE BINARY,
    accepted_record_id TEXT COLLATE BINARY,
    descriptor_bytes BLOB NOT NULL,
    CHECK((accepted_revision_id IS NULL) = (accepted_record_id IS NULL)),
    FOREIGN KEY(accepted_revision_id, accepted_record_id)
      REFERENCES accepted_entries(accepted_revision_id, accepted_record_id)
  ) STRICT, WITHOUT ROWID`,
]);

type SqlitePrimitive = string | number | bigint | null | Uint8Array;
type SqliteRow = Record<string, SqlitePrimitive>;

export interface SqliteAcceptedHistoryObjectInput {
  readonly namespace: string;
  readonly objectId: string;
  readonly codec: SqliteAcceptedHistoryObjectCodec;
  /** Bytes already verified by the canonical producing owner. */
  readonly bytes: Uint8Array;
}

interface OwnedSqliteAcceptedHistoryObject {
  readonly bytes: Uint8Array;
  readonly object: AcceptedHistoryObjectV1;
  /** A reference row's target length; 0 for an envelope row. */
  readonly referencedBytes: number;
}

const OWNED_SQLITE_ACCEPTED_HISTORY_OBJECTS = new WeakMap<
  object,
  OwnedSqliteAcceptedHistoryObject
>();

/**
 * Preserve semantic aho1 identity; durable families persist only their payload reference.
 * `reference` names the durable object of exactly `input.bytes`: an artifact's id is derived from
 * its piece id, not from hashing the bytes again.
 */
export function sqliteAcceptedHistoryObject(
  input: AcceptedHistoryObjectInputV1,
  reference?: { readonly family: DurableObjectFamily; readonly id: string },
): SqliteAcceptedHistoryObjectInput & {
  readonly namespace: "accepted-history-object";
  readonly objectId: `aho1_b3:${string}`;
  readonly codec: "accepted-history-object/1" | "accepted-history-reference/2";
} {
  const object = createAcceptedHistoryObject(input, artifactPieceIdOf(input.kind, reference));
  const referencedBytes = reference === undefined ? 0 : input.bytes.byteLength;
  // The object's private envelope: the carrier copies it for every reader and never changes it.
  const bytes =
    reference === undefined
      ? retainedAcceptedHistoryObjectEnvelope(object)!
      : new TextEncoder().encode(
          JSON.stringify([
            "history-reference-v2",
            object.kind,
            object.roots,
            reference.family,
            reference.id,
            referencedBytes,
          ]),
        );
  const value = Object.freeze({
    namespace: "accepted-history-object",
    objectId: object.objectId,
    codec:
      reference === undefined
        ? ("accepted-history-object/1" as const)
        : ("accepted-history-reference/2" as const),
    get bytes() {
      return new Uint8Array(bytes);
    },
  });
  OWNED_SQLITE_ACCEPTED_HISTORY_OBJECTS.set(value, {
    bytes,
    object,
    referencedBytes,
  });
  return value;
}

/**
 * Durable object carriers this process admitted (their bytes were verified against their id when
 * admitted), with their private bytes. Kept by carrier object, so a copy or a spread with other
 * bytes is not one.
 */
const ISSUED_SQLITE_DURABLE_OBJECTS = new WeakMap<object, Uint8Array>();

/**
 * Positions of `objects` this process produced: accepted-history objects it encoded and durable
 * objects it admitted. The store does not verify those positions again; every other object is
 * verified as before.
 */
export function issuedSqliteAcceptedHistoryObjectPositions(
  objects: readonly SqliteAcceptedHistoryObjectInput[],
): readonly number[] {
  const positions: number[] = [];
  objects.forEach((object, position) => {
    if (
      OWNED_SQLITE_ACCEPTED_HISTORY_OBJECTS.has(object) ||
      ISSUED_SQLITE_DURABLE_OBJECTS.has(object)
    ) {
      positions.push(position);
    }
  });
  return Object.freeze(positions);
}

interface IssuedEntryInput {
  readonly entry: FinalAcceptedHistoryWalEntryV3;
  /** The bytes `createFinalAcceptedHistoryWalEntryV3` retained for `entry`, as encoded. */
  readonly bytes: Uint8Array;
}

/** Entry inputs `issuedSqliteAcceptedHistoryEntry` built, by input object. */
const ISSUED_ENTRY_INPUTS = new WeakMap<object, IssuedEntryInput>();

/**
 * The commit row of `entry`, a canonical entry this process created, whose columns and bytes come
 * from that value. The store committing it uses `entry` instead of decoding the bytes.
 */
export function issuedSqliteAcceptedHistoryEntry(
  entry: FinalAcceptedHistoryWalEntryV3,
): SqliteAcceptedHistoryEntryInput {
  const accepted = entry.acceptedRevision;
  const bytes = encodeFinalAcceptedHistoryWalEntryV3(entry);
  const retained = retainedFinalAcceptedHistoryWalEntryBytes(entry)!;
  const input = Object.freeze({
    sequence: accepted.head.seq,
    entryId: entry.entryId,
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
    occurrenceRequestId: entry.assessment.occurrence.requestId,
    assessmentId: entry.assessment.assessmentId,
    headSessionId: accepted.head.sessionId,
    headWalEpoch: accepted.head.walEpoch,
    headSequence: accepted.head.seq,
    headProjectId: accepted.head.projectId,
    entryBytes: bytes,
  });
  ISSUED_ENTRY_INPUTS.set(
    input,
    Object.freeze({
      entry,
      bytes: retained,
    }),
  );
  return input;
}

/**
 * @internal The payload a producer-owned carrier was encoded from: a view of its private envelope
 * that the caller must neither change nor expose.
 */
export function retainedSqliteAcceptedHistoryObjectPayload(
  input: SqliteAcceptedHistoryObjectInput,
): Uint8Array | undefined {
  const owned = OWNED_SQLITE_ACCEPTED_HISTORY_OBJECTS.get(input);
  return owned === undefined ? undefined : retainedAcceptedHistoryObjectPayload(owned.object);
}

/** Return the accepted object retained by this exact producer-owned carrier. */
export function ownedSqliteAcceptedHistoryObjectValue(
  input: SqliteAcceptedHistoryObjectInput,
): AcceptedHistoryObjectV1 | undefined {
  return OWNED_SQLITE_ACCEPTED_HISTORY_OBJECTS.get(input)?.object;
}

/** Preserve durable object ids while placing their bytes in SQLite. */
export function sqliteAcceptedHistoryDurableObject(
  input: DurableCanonicalObjectV1,
): SqliteAcceptedHistoryObjectInput {
  const reused = reuseAdmittedDurableCanonicalObject(input);
  const object = reused ?? admitDurableCanonicalObject(input);
  const codec = `${object.family}/1` as SqliteAcceptedHistoryObjectCodec;
  requiredCodec(codec);
  // A reused admission is its private copy, which no caller changes.
  const bytes = reused === undefined ? new Uint8Array(object.bytes) : reused.bytes;
  // The carrier keeps its bytes private, as `sqliteAcceptedHistoryObject` does, so no reader can
  // change the bytes of a carrier named as issued.
  const carrier = Object.freeze({
    namespace: object.family,
    objectId: object.id,
    codec,
    get bytes() {
      return new Uint8Array(bytes);
    },
  });
  ISSUED_SQLITE_DURABLE_OBJECTS.set(carrier, bytes);
  return carrier;
}

export interface SqliteAcceptedHistoryCurrentBasis {
  readonly sequence: number;
  readonly entryId: `scw3_b3:${string}`;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
}

export interface SqliteAcceptedHistoryEntryInput {
  readonly sequence: number;
  readonly entryId: `scw3_b3:${string}`;
  readonly acceptedRevisionId: `apr2_b3:${string}`;
  readonly acceptedRecordId: `aprr3_b3:${string}`;
  readonly occurrenceRequestId: `paor2_b3:${string}`;
  readonly assessmentId: `aa2_b3:${string}`;
  readonly headSessionId: string;
  readonly headWalEpoch: string;
  readonly headSequence: number;
  readonly headProjectId: `npr2_b3:${string}`;
  readonly entryBytes: Uint8Array;
}

export interface SqliteAcceptedHistoryCommitInput {
  readonly expectedCurrent: SqliteAcceptedHistoryCurrentBasis | null;
  readonly entry: SqliteAcceptedHistoryEntryInput;
  readonly objects: readonly SqliteAcceptedHistoryObjectInput[];
  readonly revisionMetadata?: ResolvedRevisionMetadataV1;
  readonly fallbackTitle?: string;
  readonly restoreProvenance?: RestoreProvenanceV1 | null;
  /** What made the revision, stored beside the annotation (`opening` exactly for sequence 0). */
  readonly origin: RevisionOriginV1;
  /** A source-target save's key, stored beside the annotation; a second commit of its id fails. */
  readonly invocation?: SourceInvocationKeyV1;
  readonly supersededPendingDelivery?: Readonly<{
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
    readonly deliveryIntentId: string;
  }>;
}

type SqliteAcceptedHistoryFaultPoint =
  | "before-begin"
  | "after-begin"
  | "after-object-inserts"
  | "before-commit"
  | "at-commit"
  | "after-commit";

/** A committed acceptance: its entry and the time its transaction recorded (epoch ms). */
export type SqliteAcceptedHistoryAcceptance = SqliteAcceptedHistorySnapshot & {
  readonly acceptedAt: number;
};

export interface SqliteAcceptedHistorySnapshot {
  readonly sequence: number;
  readonly entry: FinalAcceptedHistoryWalEntryV3;
  readonly entryBytes: Uint8Array;
  readonly deliveryAcknowledgement: Readonly<{
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
    readonly deliveryIntentId: string;
  }> | null;
}

export interface SqliteAcceptedHistoryWork {
  readonly readTransactions: number;
  readonly acceptanceTransactions: number;
  readonly acknowledgementTransactions: number;
  readonly objectsRead: number;
  readonly objectsReused: number;
  readonly objectsWritten: number;
  readonly entriesRead: number;
  /** Accepted-entry rows decoded after a resident snapshot cache miss. */
  readonly entriesDecoded: number;
  readonly entriesWritten: number;
  readonly bytesRead: number;
  readonly bytesWritten: number;
  readonly verifiedCacheBytes: number;
  readonly analysisPagesRead: number;
  readonly analysisPagesReused: number;
  readonly analysisPagesWritten: number;
}

export class SqliteAcceptedHistoryStaleBasisError extends Error {
  constructor() {
    super("accepted history current basis moved");
    this.name = "SqliteAcceptedHistoryStaleBasisError";
  }
}

export class SqliteAcceptedHistoryPendingDeliveryError extends Error {
  constructor() {
    super("accepted history current delivery remains pending");
    this.name = "SqliteAcceptedHistoryPendingDeliveryError";
  }
}

export class SqliteAcceptedHistoryIndeterminateCommitError extends Error {
  constructor(readonly reason: unknown) {
    super(
      reason instanceof Error
        ? `accepted history commit outcome is indeterminate: ${reason.message}`
        : "accepted history commit outcome is indeterminate",
    );
    this.name = "SqliteAcceptedHistoryIndeterminateCommitError";
  }
}

export class SqliteAcceptedHistoryIntegrityError extends Error {
  /**
   * `divergent`: a stored object's id names other bytes than the commit supplies under it (the
   * absent-insert or exact-equality check). `missing`: an accepted entry names an absent object.
   * Every other integrity failure is `corrupt`.
   */
  readonly reason: "divergent" | "missing" | "corrupt";
  constructor(message: string, reason: "divergent" | "missing" | "corrupt" = "corrupt") {
    super(message);
    this.name = "SqliteAcceptedHistoryIntegrityError";
    this.reason = reason;
  }
}

interface CacheEntry {
  readonly referencedBytes?: number;
  readonly bytes: Uint8Array;
  readonly decoded: SqliteAcceptedHistoryVerifiedValue;
}

interface AcceptedEntryCache {
  readonly bytes: Uint8Array;
  readonly entry: FinalAcceptedHistoryWalEntryV3;
}

export type SqliteAcceptedHistoryVerifiedValue =
  | Readonly<{
      readonly kind: "accepted-history-object";
      readonly object: AcceptedHistoryObjectV1;
    }>
  | Readonly<{
      readonly kind: "durable-object";
      readonly object: DurableCanonicalObjectV1;
    }>;

interface IndeterminateAcceptance {
  readonly input: CanonicalSqliteAcceptedHistoryCommitInput;
}

/**
 * Where a commit's entry comes from: decoded from bytes another owner supplied (`bytes`), or the
 * canonical value this process issued with its retained bytes (`decoded`).
 */
type CommitEntrySource =
  | Readonly<{ kind: "bytes" }>
  | Readonly<{ kind: "decoded"; entry: FinalAcceptedHistoryWalEntryV3; bytes: Uint8Array }>;

type CanonicalSqliteAcceptedHistoryObjectInput = SqliteAcceptedHistoryObjectInput & {
  readonly verified: SqliteAcceptedHistoryVerifiedValue;
  /** A reference row's target length, which the verified cache counts; 0 for any other row. */
  readonly referencedBytes: number;
};

type CanonicalSqliteAcceptedHistoryCommitInput = Omit<
  SqliteAcceptedHistoryCommitInput,
  "objects"
> & {
  readonly objects: readonly CanonicalSqliteAcceptedHistoryObjectInput[];
  readonly decodedEntry: FinalAcceptedHistoryWalEntryV3;
};

/**
 * Creation identity. `nativeFilesystem` is the project's source mode; absent records a
 * folder-sourced project.
 */
export interface AcceptedHistoryCreateIdentity {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly mode: AcceptedHistoryMode;
  readonly nativeFilesystem?: boolean;
}

export interface AcceptedHistoryCreateOptions {
  /**
   * Store every row raw: the starter seed history, which the browser, having no zstd, opens. The
   * browser store always writes raw rows.
   */
  readonly rawRows?: boolean;
}

/** The catalog record lookup, prepared once per connection. */
const catalogRecordSelects = new WeakMap<AcceptedHistoryConnection, AcceptedHistoryStatement>();

/**
 * Package-private physical owner for one accepted-history database.
 * AcceptedHistoryConnection and SQLite BLOB views never leave this class.
 */
export class SqliteAcceptedHistoryStore {
  private connection: AcceptedHistoryConnection | null;
  readonly annotations: HistoryAnnotations;
  /** Node stores read zstd rows. The browser has no zstd: a zstd row there is an unsupported codec. */
  private readonly readsCompressedRows: boolean;
  private readonly compressesRows: boolean;
  private poisoned: IndeterminateAcceptance | null = null;
  /**
   * The short revision id length (`revisionShortLength`): computed at open from every revision id
   * and raised by each acceptance against its id's neighbours; it never shrinks.
   */
  private shortLength: number;
  private readonly verifiedHistoryCache = createProjectAnalysisCacheOwnerV1(
    VERIFIED_VALUE_CACHE_BYTES,
  );
  private readonly verifiedValues = new Map<string, CacheEntry>();
  private readonly verifiedEntries = new Map<string, AcceptedEntryCache>();
  /**
   * Rows acceptance committed raw that zstd may shrink, by cache key. The commit leaves them raw
   * so no compression runs before its COMMIT; `compressCommittedRows` and `writeCompressedRows`
   * rewrite them later, and `close` rewrites what is left.
   */
  private readonly uncompressedRows = new Map<string, UncompressedRow>();
  private uncompressedRowBytes = 0;
  /**
   * Ids of the stored analysis snapshot entries, once this store has written one, each with the
   * write that last retained it: a write updates the map in place instead of building a new set.
   */
  private storedAnalysisEntries:
    | { readonly namespace: string; readonly ids: Map<string, number>; write: number }
    | undefined;
  private work = {
    readTransactions: 0,
    acceptanceTransactions: 0,
    acknowledgementTransactions: 0,
    objectsRead: 0,
    objectsReused: 0,
    objectsWritten: 0,
    entriesRead: 0,
    entriesDecoded: 0,
    entriesWritten: 0,
    bytesRead: 0,
    bytesWritten: 0,
    analysisPagesRead: 0,
    analysisPagesReused: 0,
    analysisPagesWritten: 0,
  };

  static create(
    root: string,
    identity: AcceptedHistoryCreateIdentity,
    database: AcceptedHistoryDatabase = nodeAcceptedHistoryDatabase,
    options: AcceptedHistoryCreateOptions = {},
  ): SqliteAcceptedHistoryStore {
    return this.createInternal(root, identity, undefined, database, options);
  }

  /** @internal Fault seam for this module's transaction tests only. */
  static createForTest(
    root: string,
    identity: AcceptedHistoryCreateIdentity,
    fault: (point: SqliteAcceptedHistoryFaultPoint) => void,
    database: AcceptedHistoryDatabase = nodeAcceptedHistoryDatabase,
  ): SqliteAcceptedHistoryStore {
    return this.createInternal(root, identity, fault, database);
  }

  private static createInternal(
    root: string,
    identity: AcceptedHistoryCreateIdentity,
    fault?: (point: SqliteAcceptedHistoryFaultPoint) => void,
    database: AcceptedHistoryDatabase = nodeAcceptedHistoryDatabase,
    options: AcceptedHistoryCreateOptions = {},
  ): SqliteAcceptedHistoryStore {
    requireIdentity(identity);
    const nativeFilesystem = identity.nativeFilesystem ?? true;
    prepareEmptyDurableRoot(root, database);
    const path = join(root, DATABASE_NAME);
    const connection = database.open(path, "create");
    try {
      connection.exec("PRAGMA journal_mode=DELETE");
      connection.exec("PRAGMA synchronous=FULL");
      connection.exec("BEGIN IMMEDIATE");
      try {
        connection.exec(`PRAGMA application_id=${SQLITE_APPLICATION_ID}`);
        connection.exec(`PRAGMA user_version=${SQLITE_USER_VERSION}`);
        for (const statement of SCHEMA_STATEMENTS) connection.exec(statement);
        HistoryAnnotations.initialize(connection);
        const schema: AcceptedHistorySchemaSelection = Object.freeze({
          revision: 6,
          history: "source-complete-incremental-basis+authored-sites/6",
          mode: identity.mode,
          nativeFilesystem,
        });
        connection
          .prepare(
            `INSERT INTO store_meta (
              singleton, storage_epoch, session_id, wal_epoch,
              accepted_schema_bytes, codec_epochs_bytes, current_sequence
            ) VALUES (1, ?, ?, ?, ?, ?, NULL)`,
          )
          .run(
            STORAGE_EPOCH,
            identity.sessionId,
            identity.walEpoch,
            encodeAcceptedHistorySchema(schema),
            CODEC_EPOCHS_BYTES,
          );
        connection.exec("COMMIT");
      } catch (error) {
        rollback(connection);
        throw error;
      }
      if (!browserDatabase(database)) fsyncPath(root);
      configureConnection(connection, false);
      verifyOpenedDatabase(connection, identity);
      return new SqliteAcceptedHistoryStore(
        root,
        Object.freeze({
          revision: 1,
          sessionId: identity.sessionId,
          walEpoch: identity.walEpoch,
        }),
        identity.mode,
        nativeFilesystem,
        connection,
        false,
        fault,
        database,
        options.rawRows === true,
      );
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  static open(
    root: string,
    expected?: {
      readonly sessionId: string;
      readonly walEpoch: string;
      readonly mode: AcceptedHistoryMode;
    },
    database: AcceptedHistoryDatabase = nodeAcceptedHistoryDatabase,
  ): SqliteAcceptedHistoryStore {
    if (expected !== undefined) requireIdentity(expected);
    preflightSelectedDatabase(root, database);
    const connection = database.open(join(root, DATABASE_NAME), "readWrite");
    try {
      const stored = readAndVerifyOpenedDatabase(connection);
      if (
        expected !== undefined &&
        (stored.identity.sessionId !== expected.sessionId ||
          stored.identity.walEpoch !== expected.walEpoch ||
          stored.mode !== expected.mode)
      ) {
        throw new SqliteAcceptedHistoryIntegrityError("accepted history metadata differs");
      }
      configureConnection(connection, false);
      return new SqliteAcceptedHistoryStore(
        root,
        stored.identity,
        stored.mode,
        stored.nativeFilesystem,
        connection,
        false,
        undefined,
        database,
      );
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  static openReadOnly(
    root: string,
    database: AcceptedHistoryDatabase = nodeAcceptedHistoryDatabase,
  ): SqliteAcceptedHistoryStore {
    preflightSelectedDatabase(root, database);
    const mode = readOnlyDatabaseMode(root, database);
    const connection = database.open(join(root, DATABASE_NAME), mode);
    try {
      const stored = readAndVerifyOpenedDatabase(connection);
      configureConnection(connection, true, mode === "readOnlyImmutable");
      return new SqliteAcceptedHistoryStore(
        root,
        stored.identity,
        stored.mode,
        stored.nativeFilesystem,
        connection,
        true,
        undefined,
        database,
      );
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  /**
   * A tab close or Worker death leaves the browser store's `-wal` in the OPFS pool, which
   * `openReadOnly` refuses. This runs the writer open the service process runs on restart, which
   * replays the WAL, then a TRUNCATE checkpoint as a statement, so its failure reaches the caller
   * (a quota refusal coded as one; SQLite ignores a failed checkpoint at close), and the close,
   * which deletes the emptied WAL. The caller holds the pool's exclusive writer lock. Returns
   * whether the writer open ran; a pool without a non-empty `-wal` is untouched.
   */
  static checkpointBrowserWal(root: string, database: BrowserAcceptedHistoryDatabase): boolean {
    const wal = `${join(root, DATABASE_NAME)}-wal`;
    if (!database.hasFile(wal) || database.readFileHead(wal, 1) === undefined) return false;
    const store = SqliteAcceptedHistoryStore.open(root, undefined, database);
    try {
      const result = store.requiredDatabase().prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
      if (result?.busy !== 0 || result.log !== result.checkpointed)
        throw new SqliteAcceptedHistoryIntegrityError(
          "accepted history SQLite WAL checkpoint did not complete",
        );
    } finally {
      store.close();
    }
    return true;
  }

  private constructor(
    private readonly root: string,
    readonly identity: AcceptedHistoryIdentityV1,
    readonly mode: AcceptedHistoryMode,
    /** The source mode recorded when this history was created. */
    readonly nativeFilesystem: boolean,
    connection: AcceptedHistoryConnection,
    private readonly readOnly = false,
    private readonly fault?: (point: SqliteAcceptedHistoryFaultPoint) => void,
    private readonly databaseImplementation: AcceptedHistoryDatabase = nodeAcceptedHistoryDatabase,
    rawRows = false,
  ) {
    this.connection = connection;
    this.readsCompressedRows = !browserDatabase(databaseImplementation);
    this.compressesRows = this.readsCompressedRows && !rawRows;
    this.annotations = new HistoryAnnotations(() => this.requiredDatabase(), fault);
    this.shortLength = this.scanShortLength();
  }

  /**
   * The fewest hex characters (at least 7) that tell every revision id in this history apart:
   * `shortRevisionId`'s length for this project.
   */
  revisionShortLength(): number {
    return this.shortLength;
  }

  /** One ordered scan of the revision id index, comparing neighbours. */
  private scanShortLength(): number {
    const rows = this.requiredDatabase()
      .prepare("SELECT accepted_revision_id FROM accepted_entries ORDER BY accepted_revision_id")
      .all() as SqliteRow[];
    return revisionShortLengthOf(rows.map((row) => row.accepted_revision_id as string));
  }

  /** The short length once `revisionId`, just inserted, is told apart from its index neighbours. */
  private raisedShortLength(database: AcceptedHistoryConnection, revisionId: string): number {
    let length = this.shortLength;
    for (const query of [
      "SELECT accepted_revision_id FROM accepted_entries WHERE accepted_revision_id < ? ORDER BY accepted_revision_id DESC LIMIT 1",
      "SELECT accepted_revision_id FROM accepted_entries WHERE accepted_revision_id > ? ORDER BY accepted_revision_id LIMIT 1",
    ]) {
      const neighbour = database.prepare(query).get(revisionId) as SqliteRow | undefined;
      if (neighbour !== undefined)
        length = Math.max(
          length,
          revisionShortLengthBetween(neighbour.accepted_revision_id as string, revisionId),
        );
    }
    return length;
  }

  workSnapshot(): SqliteAcceptedHistoryWork {
    return Object.freeze({
      ...this.work,
      verifiedCacheBytes: this.verifiedHistoryCache.status().retainedBytes,
    });
  }

  /** @internal Share the history/proof byte budget with owner-retained decoded views. */
  retainVerifiedDecodedView(
    input: Readonly<{
      key: string;
      bytes: number;
      evict: () => void;
    }>,
  ): boolean {
    if (input.bytes > VERIFIED_VALUE_CACHE_BYTES) return false;
    let retained = true;
    this.verifiedHistoryCache.retain({
      key: `history-view\0${input.key}`,
      class: "decoded",
      bytes: input.bytes,
      evict: () => {
        retained = false;
        input.evict();
      },
    });
    return retained;
  }

  /** @internal Refresh owner-retained decoded-view recency. */
  touchVerifiedDecodedView(key: string): void {
    this.verifiedHistoryCache.touch(`history-view\0${key}`);
    this.work.objectsReused += 1;
  }

  readCurrentSnapshot(): SqliteAcceptedHistorySnapshot | null {
    return this.readTransaction(() => this.queryCurrentSnapshot());
  }

  readEntryBySelector(selector: {
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
  }): SqliteAcceptedHistorySnapshot | null {
    return this.readOneEntry(`WHERE e.accepted_revision_id = ? AND e.accepted_record_id = ?`, [
      selector.acceptedRevisionId,
      selector.acceptedRecordId,
    ]);
  }

  readEntryById(entryId: string): SqliteAcceptedHistorySnapshot | null {
    return this.readOneEntry("WHERE e.entry_id = ?", [entryId]);
  }

  readEntryBySequence(sequence: number): SqliteAcceptedHistorySnapshot | null {
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new TypeError("accepted history sequence is invalid");
    }
    return this.readOneEntry("WHERE e.sequence = ?", [sequence]);
  }

  readEntryByOccurrenceRequest(requestId: string): SqliteAcceptedHistorySnapshot | null {
    return this.readOneEntry("WHERE e.occurrence_request_id = ?", [requestId]);
  }

  readEntryByHead(head: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: string;
  }): SqliteAcceptedHistorySnapshot | null {
    return this.readOneEntry(
      `WHERE e.head_session_id = ? AND e.head_wal_epoch = ?
         AND e.head_sequence = ? AND e.head_project_id = ?`,
      [head.sessionId, head.walEpoch, head.seq, head.projectId],
    );
  }

  /**
   * The highest-sequence entry with a delivery acknowledgement. `snapshotFromRow` refuses an
   * acknowledgement that does not name the entry's exact delivery intent.
   */
  readNewestDeliveredEntry(): SqliteAcceptedHistorySnapshot | null {
    return this.readOneEntry(
      "WHERE a.delivery_intent_id IS NOT NULL ORDER BY e.sequence DESC LIMIT 1",
      [],
    );
  }

  readEntriesByAssessment(assessmentId: string): readonly SqliteAcceptedHistorySnapshot[] {
    return this.readTransaction(() => {
      const rows = this.requiredDatabase()
        .prepare(`${entrySelect()} WHERE e.assessment_id = ? ORDER BY e.sequence`)
        .all(assessmentId) as SqliteRow[];
      return Object.freeze(rows.map((row) => this.snapshotFromRow(row)));
    });
  }

  readTransitionInterval(input: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly afterSequence: number;
    readonly throughSequence: number;
  }): readonly SqliteAcceptedHistorySnapshot[] {
    if (
      !Number.isSafeInteger(input.afterSequence) ||
      !Number.isSafeInteger(input.throughSequence) ||
      input.afterSequence < -1 ||
      input.throughSequence < input.afterSequence
    ) {
      throw new TypeError("accepted history interval is invalid");
    }
    return this.readTransaction(() => {
      const rows = this.requiredDatabase()
        .prepare(
          `${entrySelect()} WHERE e.head_session_id = ? AND e.head_wal_epoch = ?
             AND e.sequence > ? AND e.sequence <= ? ORDER BY e.sequence`,
        )
        .all(
          input.sessionId,
          input.walEpoch,
          input.afterSequence,
          input.throughSequence,
        ) as SqliteRow[];
      const snapshots = rows.map((row) => this.snapshotFromRow(row));
      if (snapshots.length !== input.throughSequence - input.afterSequence) {
        throw new SqliteAcceptedHistoryIntegrityError(
          "accepted history transition interval contains a gap",
        );
      }
      let predecessor =
        input.afterSequence < 0
          ? null
          : this.readOneEntryWithoutTransaction("WHERE e.sequence = ?", [input.afterSequence]);
      if (input.afterSequence >= 0 && predecessor === null) {
        throw new SqliteAcceptedHistoryIntegrityError(
          "accepted history transition interval predecessor is absent",
        );
      }
      for (const snapshot of snapshots) {
        if (!transitionFollowsCurrent(snapshot.entry, predecessor)) {
          throw new SqliteAcceptedHistoryIntegrityError(
            "accepted history transition interval is discontinuous",
          );
        }
        predecessor = snapshot;
      }
      return Object.freeze(snapshots);
    });
  }

  readObject(input: {
    readonly namespace: string;
    readonly objectId: string;
  }): Readonly<{ codec: SqliteAcceptedHistoryObjectCodec; bytes: Uint8Array }> | null {
    const row = this.requiredDatabase()
      .prepare(
        `SELECT codec, bytes FROM canonical_objects
           WHERE namespace = ? AND object_id = ?`,
      )
      .get(input.namespace, input.objectId) as SqliteRow | undefined;
    if (row === undefined) return null;
    const stored = blobBytes(row.bytes, "canonical object");
    this.work.objectsRead += 1;
    this.work.bytesRead += stored.byteLength;
    return Object.freeze(this.rawRow(row.codec, stored));
  }

  /**
   * The codec and raw bytes of one stored row. A zstd row is decompressed; its frame checksum
   * refuses a damaged payload. Readers bind the bytes to the id as for a raw row.
   */
  private rawRow(
    storedCodec: unknown,
    bytes: Uint8Array,
  ): { readonly codec: SqliteAcceptedHistoryObjectCodec; readonly bytes: Uint8Array } {
    const codec = typeof storedCodec === "string" ? ZSTD_ROW_CODECS.get(storedCodec) : undefined;
    if (codec === undefined || !this.readsCompressedRows)
      return { codec: requiredCodec(storedCodec), bytes };
    return { codec, bytes: this.decompressedRow(bytes) };
  }

  /** The raw bytes of a zstd row; its frame checksum refuses a damaged payload. */
  private decompressedRow(bytes: Uint8Array): Uint8Array {
    if (!this.readsCompressedRows)
      throw new SqliteAcceptedHistoryIntegrityError("canonical object row does not decompress");
    let raw: Buffer;
    try {
      raw = workTimed("history.sqlite.row-decompress", () =>
        zstdDecompressSync(bytes, { maxOutputLength: COMPRESSED_ROW_MAX_RAW_BYTES }),
      )!;
    } catch {
      throw new SqliteAcceptedHistoryIntegrityError("canonical object row does not decompress");
    }
    // A small output is a view of a shared pool buffer; the verified cache counts a value by its
    // own length, so it gets a buffer of exactly that length.
    return raw.byteLength === raw.buffer.byteLength
      ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
      : new Uint8Array(raw);
  }

  /** Whether this store writes `bytes` under `codec` as a zstd row (when zstd shrinks them). */
  private compressible(codec: SqliteAcceptedHistoryObjectCodec, bytes: Uint8Array): boolean {
    return (
      this.compressesRows &&
      ZSTD_STORED_CODECS.has(codec) &&
      bytes.byteLength >= COMPRESSED_ROW_MIN_BYTES &&
      bytes.byteLength <= COMPRESSED_ROW_MAX_RAW_BYTES
    );
  }

  /** A zstd frame of `bytes` when it is smaller than they are. */
  private smallerFrame(bytes: Uint8Array): Uint8Array | undefined {
    return smallerOf(
      workTimed("history.sqlite.row-compress", () => zstdCompressSync(bytes, ZSTD_ROW_OPTIONS))!,
      bytes,
    );
  }

  /** Whether committed rows wait for `compressCommittedRows`. */
  hasUncompressedRows(): boolean {
    return this.uncompressedRows.size > 0;
  }

  /** The raw bytes of the rows that wait for `compressCommittedRows`. */
  uncompressedBytes(): number {
    return this.uncompressedRowBytes;
  }

  /**
   * A zstd frame of each row acceptance committed raw, made on the libuv pool so the calling
   * thread stays free. Nothing is written: `writeCompressedRows` stores the frames.
   */
  async compressCommittedRows(): Promise<CompressedRowsV1> {
    const rows = [...this.uncompressedRows];
    if (rows.length === 0) return [];
    const frames = await Promise.all(
      rows.map(([, row]) => zstdCompressOnPool(row.bytes, ZSTD_ROW_OPTIONS)),
    );
    return rows.map(([key, row], index) => ({
      key,
      row,
      frame: smallerOf(frames[index]!, row.bytes),
    }));
  }

  /**
   * Replace each still-raw row of `rows` by its frame under its zstd codec, in one transaction.
   * Ids and every reader's bytes are the raw bytes, so a row reads the same before and after.
   * The update matches the raw codec and length the commit stored; a row no longer raw keeps its
   * bytes.
   */
  writeCompressedRows(rows: CompressedRowsV1): void {
    if (this.connection === null || this.poisoned !== null || this.readOnly) return;
    const pending = rows.filter(({ key, row }) => this.uncompressedRows.get(key) === row);
    if (pending.length === 0) return;
    const database = this.connection;
    workTimed("history.sqlite.row-rewrite", () => {
      database.exec("BEGIN IMMEDIATE");
      try {
        const update = database.prepare(
          `UPDATE canonical_objects SET codec = ?, bytes = ?
             WHERE namespace = ? AND object_id = ? AND codec = ? AND length(bytes) = ?`,
        );
        let rewritten = 0;
        let bytes = 0;
        for (const { row, frame } of pending) {
          if (frame === undefined) continue;
          const changed = update.run(
            ZSTD_STORED_CODECS.get(row.codec)!,
            frame,
            row.namespace,
            row.objectId,
            row.codec,
            row.bytes.byteLength,
          ).changes;
          if (Number(changed) !== 1) continue;
          rewritten += 1;
          bytes += frame.byteLength;
        }
        database.exec("COMMIT");
        workCount("history.sqlite.objects-compressed", rewritten);
        workCount("history.sqlite.objects-compressed.bytes", bytes);
      } catch (error) {
        rollback(database);
        throw error;
      }
    });
    for (const { key, row } of pending) {
      this.uncompressedRows.delete(key);
      this.uncompressedRowBytes -= row.bytes.byteLength;
    }
  }

  /**
   * An analysis entry's stored codec and bytes: a zstd frame under `codec` + {@link
   * ANALYSIS_ZSTD_SUFFIX} under the history rows' size rule, when the frame is smaller.
   */
  private storedAnalysisEntry(
    codec: string,
    bytes: Uint8Array,
  ): { readonly codec: string; readonly bytes: Uint8Array } {
    const frame =
      this.compressesRows &&
      bytes.byteLength >= COMPRESSED_ROW_MIN_BYTES &&
      bytes.byteLength <= COMPRESSED_ROW_MAX_RAW_BYTES
        ? this.smallerFrame(bytes)
        : undefined;
    return frame === undefined
      ? { codec, bytes }
      : { codec: `${codec}${ANALYSIS_ZSTD_SUFFIX}`, bytes: frame };
  }

  readVerifiedObject(input: {
    readonly namespace: string;
    readonly objectId: string;
    readonly codec: SqliteAcceptedHistoryObjectCodec;
  }): SqliteAcceptedHistoryVerifiedValue | null;
  readVerifiedObject(input: {
    readonly namespace: string;
    readonly objectId: string;
    readonly codec: SqliteAcceptedHistoryObjectCodec;
  }): SqliteAcceptedHistoryVerifiedValue | null;
  readVerifiedObject(input: {
    readonly namespace: string;
    readonly objectId: string;
    readonly codec: SqliteAcceptedHistoryObjectCodec;
  }): SqliteAcceptedHistoryVerifiedValue | null {
    const key = objectCacheKey(input.namespace, input.objectId, input.codec);
    const cached = this.verifiedValues.get(key);
    if (cached !== undefined) {
      this.verifiedValues.delete(key);
      this.verifiedValues.set(key, cached);
      this.verifiedHistoryCache.touch(`history-object\0${key}`);
      this.work.objectsReused += 1;
      return cloneVerifiedValue(cached.decoded);
    }
    const stored = this.readObject(input);
    if (stored === null) return null;
    if (
      stored.codec !== input.codec &&
      !(
        input.codec === "accepted-history-object/1" &&
        stored.codec === "accepted-history-reference/2"
      )
    ) {
      throw new SqliteAcceptedHistoryIntegrityError(
        `canonical object codec differs: ${input.namespace}/${input.objectId}`,
      );
    }
    // readObject detached these bytes from SQLite; this local result has no external owner.
    const owned = stored.bytes;
    const decoded = verifyObjectValue({ ...input, codec: stored.codec }, owned, (family, id) => {
      const value = this.readVerifiedObject({
        namespace: family,
        objectId: id,
        codec: `${family}/1`,
      });
      return value?.kind === "durable-object" ? value.object : null;
    });
    this.rememberVerifiedValue(key, {
      bytes: owned,
      decoded,
      referencedBytes:
        stored.codec === "accepted-history-reference/2" ? decoded.object.bytes.byteLength : 0,
    });
    return cloneVerifiedValue(decoded);
  }

  /** The stored history object an accepted entry names; its absence is a missing closure. */
  private requireStoredHistoryObject(objectId: string): AcceptedHistoryObjectV1 {
    const object = this.readStoredHistoryObject(objectId);
    if (object === null)
      throw new SqliteAcceptedHistoryIntegrityError(
        `accepted entry names an absent object: ${objectId}`,
        "missing",
      );
    return object;
  }

  /**
   * One accepted-history object under its stored id: a reference row resolves its target
   * by family, id and length without admitting the target or deriving its id again. The result is
   * not remembered as verified, so a later verified read of either object still admits it.
   */
  readStoredHistoryObject(objectId: string): AcceptedHistoryObjectV1 | null {
    const codec = "accepted-history-object/1";
    const cached = this.verifiedValues.get(
      objectCacheKey("accepted-history-object", objectId, codec),
    );
    if (cached !== undefined) {
      this.work.objectsReused += 1;
      return cloneVerifiedValue(cached.decoded).object as AcceptedHistoryObjectV1;
    }
    workCount("history.sqlite.history-object-selects");
    const stored = this.readObject({ namespace: "accepted-history-object", objectId });
    if (stored === null) return null;
    if (stored.codec === codec) return decodeStoredAcceptedHistoryObject(objectId, stored.bytes);
    if (stored.codec !== "accepted-history-reference/2") {
      throw new SqliteAcceptedHistoryIntegrityError(
        `canonical object codec differs: accepted-history-object/${objectId}`,
      );
    }
    const value: unknown = JSON.parse(new TextDecoder().decode(stored.bytes));
    if (
      !Array.isArray(value) ||
      value.length !== 6 ||
      value[0] !== "history-reference-v2" ||
      typeof value[1] !== "string" ||
      !Array.isArray(value[2]) ||
      !value[2].every((root) => typeof root === "string") ||
      typeof value[3] !== "string" ||
      typeof value[4] !== "string" ||
      !Number.isSafeInteger(value[5]) ||
      value[5] < 0
    )
      throw new SqliteAcceptedHistoryIntegrityError("history reference is malformed");
    const family = requireDurableObjectFamily(value[3] as DurableObjectFamily);
    const target = this.readObject({ namespace: family, objectId: value[4] });
    if (target === null) throw new DurableObjectIntegrityError("missing", family, value[4]);
    if (target.codec !== `${family}/1`) {
      throw new SqliteAcceptedHistoryIntegrityError(
        `canonical object codec differs: ${family}/${value[4]}`,
      );
    }
    if (target.bytes.byteLength !== value[5])
      throw new SqliteAcceptedHistoryIntegrityError("history reference length differs");
    return storedAcceptedHistoryReferenceObject(
      objectId as `aho1_b3:${string}`,
      {
        kind: value[1] as AcceptedHistoryObjectInputV1["kind"],
        roots: value[2],
        bytes: target.bytes,
      },
      { family, id: value[4] },
    );
  }

  /**
   * `object` compared with this store's resident verified copy of its id, without a read;
   * `undefined` when no copy is resident. Equal bytes are that verified object. An id with no
   * resident copy is checked by the acceptance transaction that writes it.
   */
  compareResidentDurableObject(
    object: DurableCanonicalObjectV1,
  ): "equal" | "different" | undefined {
    const key = objectCacheKey(object.family, object.id, `${object.family}/1`);
    const cached = this.verifiedValues.get(key);
    if (cached === undefined) return undefined;
    workCount("history.sqlite.durable-byte-compares");
    this.verifiedValues.delete(key);
    this.verifiedValues.set(key, cached);
    this.verifiedHistoryCache.touch(`history-object\0${key}`);
    this.work.objectsReused += 1;
    return sameBytes(cached.bytes, object.bytes) ? "equal" : "different";
  }

  /**
   * `issued` lists positions of `input.objects` this process produced
   * (`issuedSqliteAcceptedHistoryObjectPositions`); their bytes are decoded only when read.
   */
  commitAcceptance(
    input: SqliteAcceptedHistoryCommitInput,
    issued: readonly number[] = [],
  ): SqliteAcceptedHistoryAcceptance {
    const registered = ISSUED_ENTRY_INPUTS.get(input.entry);
    return workTimed("history.sqlite.commit-acceptance", () =>
      this.commitAcceptanceUntimed(
        input,
        issued,
        registered === undefined
          ? { kind: "bytes" }
          : { kind: "decoded", entry: registered.entry, bytes: registered.bytes },
      ),
    )!;
  }

  private commitAcceptanceUntimed(
    input: SqliteAcceptedHistoryCommitInput,
    issued: readonly number[],
    source: CommitEntrySource,
  ): SqliteAcceptedHistoryAcceptance {
    this.assertWritable();
    const canonical = workTimed("history.sqlite.canonical-commit-input", () =>
      canonicalCommitInput(
        input,
        this.identity,
        this.mode,
        new Set(issued),
        (family, id) => {
          const value = this.readVerifiedObject({
            namespace: family,
            objectId: id,
            codec: `${family}/1`,
          });
          return value?.kind === "durable-object" ? value.object : null;
        },
        (objectId) => this.requireStoredHistoryObject(objectId),
        source,
      ),
    );
    const residentCurrent = this.readCurrentSnapshot();
    if (
      !sameCurrentBasis(residentCurrent, canonical.expectedCurrent) ||
      !transitionFollowsCurrent(canonical.decodedEntry, residentCurrent)
    ) {
      throw new SqliteAcceptedHistoryStaleBasisError();
    }
    const database = this.requiredDatabase();
    this.fault?.("before-begin");
    database.exec("BEGIN IMMEDIATE");
    let commitAttempted = false;
    const knownAfterCommit = new Map<string, CanonicalSqliteAcceptedHistoryObjectInput>();
    const insertedRaw: string[] = [];
    try {
      this.fault?.("after-begin");
      const lockedCurrent = this.queryCurrentBasis();
      if (!sameBasisValues(lockedCurrent, canonical.expectedCurrent)) {
        throw new SqliteAcceptedHistoryStaleBasisError();
      }
      const currentDelivery = deliveryOf(residentCurrent);
      if (
        currentDelivery !== null &&
        currentDelivery.deliveryIntentId !== null &&
        !this.hasExactDeliveryAcknowledgement(currentDelivery) &&
        !samePendingDelivery(currentDelivery, canonical.supersededPendingDelivery)
      ) {
        throw new SqliteAcceptedHistoryPendingDeliveryError();
      }
      for (const object of canonical.objects) {
        const key = objectCacheKey(object.namespace, object.objectId, object.codec);
        const known = this.verifiedValues.get(key)?.bytes;
        if (known !== undefined) {
          if (!sameBytes(known, object.bytes)) {
            throw new SqliteAcceptedHistoryIntegrityError(
              `canonical object identity resolves to different bytes: ${object.namespace}/${object.objectId}`,
              "divergent",
            );
          }
          this.work.objectsReused += 1;
          knownAfterCommit.set(key, object);
          continue;
        }
        // An absent id is inserted raw; only an id storage already holds is read back and
        // compared. A row zstd may shrink is compressed after the COMMIT, off the acceptance.
        const inserted = Number(
          database
            .prepare(
              `INSERT INTO canonical_objects (namespace, object_id, codec, bytes)
                 VALUES (?, ?, ?, ?) ON CONFLICT (namespace, object_id) DO NOTHING`,
            )
            .run(object.namespace, object.objectId, object.codec, object.bytes).changes,
        );
        if (inserted === 1) {
          this.work.objectsWritten += 1;
          this.work.bytesWritten += object.bytes.byteLength;
          workCount("history.sqlite.objects-written");
          workCount("history.sqlite.objects-written.bytes", object.bytes.byteLength);
          if (this.compressible(object.codec, object.bytes)) insertedRaw.push(key);
        } else {
          workCount("history.sqlite.commit.object-selects");
          const existing = database
            .prepare(
              `SELECT codec, bytes FROM canonical_objects
                 WHERE namespace = ? AND object_id = ?`,
            )
            .get(object.namespace, object.objectId) as SqliteRow;
          const storedBytes = blobBytes(existing.bytes, "canonical object");
          this.work.objectsRead += 1;
          this.work.bytesRead += storedBytes.byteLength;
          // Equal raw bytes bind a decompressed row to the supplied object's id.
          const { codec: existingCodec, bytes: existingBytes } = this.rawRow(
            existing.codec,
            storedBytes,
          );
          if (existingCodec !== object.codec || !sameBytes(existingBytes, object.bytes)) {
            throw new SqliteAcceptedHistoryIntegrityError(
              `canonical object identity resolves to different bytes: ${object.namespace}/${object.objectId}`,
              "divergent",
            );
          }
          this.work.objectsReused += 1;
        }
        knownAfterCommit.set(key, object);
      }
      this.fault?.("after-object-inserts");
      const entry = canonical.entry;
      database
        .prepare(
          `INSERT INTO accepted_entries (
             sequence, entry_id, accepted_revision_id, accepted_record_id,
             occurrence_request_id, assessment_id, head_session_id,
             head_wal_epoch, head_sequence, head_project_id, entry_bytes
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          entry.sequence,
          entry.entryId,
          entry.acceptedRevisionId,
          entry.acceptedRecordId,
          entry.occurrenceRequestId,
          entry.assessmentId,
          entry.headSessionId,
          entry.headWalEpoch,
          entry.headSequence,
          entry.headProjectId,
          entry.entryBytes,
        );
      const acceptedAt = this.annotations.insertAccepted(
        entry.sequence,
        {
          acceptedRevisionId: entry.acceptedRevisionId,
          acceptedRecordId: entry.acceptedRecordId,
        },
        canonical.revisionMetadata ?? {
          title:
            entry.sequence === 0
              ? formatRevisionTitleV1({ kind: "opening" })
              : "Update project revision",
          description: null,
          milestoneId: null,
          titleSource: "generated",
          titleFormatVersion: 1,
        },
        canonical.restoreProvenance ?? null,
        canonical.origin,
        canonical.fallbackTitle,
        canonical.invocation ?? null,
      );
      this.work.entriesWritten += 1;
      this.work.bytesWritten += entry.entryBytes.byteLength;
      database
        .prepare("UPDATE store_meta SET current_sequence = ? WHERE singleton = 1")
        .run(entry.sequence);
      const shortLength = this.raisedShortLength(database, entry.acceptedRevisionId);
      this.fault?.("before-commit");
      commitAttempted = true;
      this.fault?.("at-commit");
      database.exec("COMMIT");
      this.fault?.("after-commit");
      // A commit whose outcome is lost raises it on resolution (`resolveIndeterminateAcceptance`).
      this.shortLength = shortLength;
      this.work.acceptanceTransactions += 1;
      // Each row's bytes are private to this store or its carrier (`canonicalCommitInput`) and
      // the cache only compares them, so it keeps them without a copy, as does the list of rows
      // to compress.
      workTimed("history.sqlite.remember", () => {
        for (const [key, object] of knownAfterCommit)
          this.rememberVerifiedValue(key, {
            bytes: object.bytes,
            decoded: object.verified,
            referencedBytes: object.referencedBytes,
          });
        for (const key of insertedRaw) {
          const { namespace, objectId, codec, bytes } = knownAfterCommit.get(key)!;
          this.uncompressedRows.set(key, { namespace, objectId, codec, bytes });
          this.uncompressedRowBytes += bytes.byteLength;
        }
      });
      const acceptedEntry = this.rememberVerifiedEntry(
        canonical.decodedEntry,
        canonical.entry.entryBytes,
      );
      return Object.freeze({
        sequence: entry.sequence,
        entry: acceptedEntry.entry,
        entryBytes: new Uint8Array(acceptedEntry.bytes),
        deliveryAcknowledgement: null,
        acceptedAt,
      });
    } catch (error) {
      if (!commitAttempted) {
        rollback(database);
        throw error;
      }
      this.poisoned = { input: canonical };
      this.closeDatabase();
      throw new SqliteAcceptedHistoryIndeterminateCommitError(error);
    }
  }

  resolveIndeterminateAcceptance():
    | Readonly<{ kind: "committed"; snapshot: SqliteAcceptedHistoryAcceptance }>
    | Readonly<{ kind: "not-committed" }> {
    const pending = this.poisoned;
    if (pending === null) {
      throw new Error("accepted history writer has no indeterminate commit");
    }
    preflightSelectedDatabase(this.root, this.databaseImplementation);
    const connection = this.databaseImplementation.open(
      join(this.root, DATABASE_NAME),
      "readWrite",
    );
    this.connection = connection;
    try {
      verifyOpenedDatabase(connection, {
        sessionId: this.identity.sessionId,
        walEpoch: this.identity.walEpoch,
        mode: this.mode,
      });
      configureConnection(connection, false);
      const result = this.readTransaction(() => this.queryIndeterminateOutcome(pending.input));
      this.poisoned = null;
      if (result.kind === "committed") {
        this.shortLength = this.scanShortLength();
        this.work.acceptanceTransactions += 1;
        for (const object of pending.input.objects) {
          this.rememberVerifiedValue(
            objectCacheKey(object.namespace, object.objectId, object.codec),
            {
              bytes: object.bytes,
              decoded: object.verified,
              referencedBytes: object.referencedBytes,
            },
          );
        }
      }
      return result;
    } catch (error) {
      this.closeDatabase();
      throw error;
    }
  }

  acknowledgeDelivery(input: {
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
    readonly deliveryIntentId: string;
  }): void {
    this.assertWritable();
    const database = this.requiredDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
      const row = database
        .prepare(`${entrySelect()} WHERE e.accepted_revision_id = ? AND e.accepted_record_id = ?`)
        .get(input.acceptedRevisionId, input.acceptedRecordId) as SqliteRow | undefined;
      if (row === undefined) {
        throw new SqliteAcceptedHistoryIntegrityError(
          "delivery acknowledgement selector is absent",
        );
      }
      const snapshot = this.snapshotFromRow(row);
      if (snapshot.entry.deliveryIntent?.intentId !== input.deliveryIntentId) {
        throw new SqliteAcceptedHistoryIntegrityError(
          "delivery acknowledgement does not bind the accepted intent",
        );
      }
      if (snapshot.deliveryAcknowledgement !== null) {
        if (snapshot.deliveryAcknowledgement.deliveryIntentId !== input.deliveryIntentId) {
          throw new SqliteAcceptedHistoryIntegrityError(
            "delivery acknowledgement identity differs",
          );
        }
      } else {
        database
          .prepare(
            `INSERT INTO delivery_acknowledgements (
               accepted_revision_id, accepted_record_id, delivery_intent_id
             ) VALUES (?, ?, ?)`,
          )
          .run(input.acceptedRevisionId, input.acceptedRecordId, input.deliveryIntentId);
      }
      database.exec("COMMIT");
      this.work.acknowledgementTransactions += 1;
    } catch (error) {
      rollback(database);
      throw error;
    }
  }

  /**
   * Replace the one retained analysis snapshot in its own short
   * transaction, only while the selected revision is still current. Entries are
   * content-addressed, so only ids absent from the stored snapshot are inserted
   * and only stored ids the new snapshot does not name are deleted.
   * The stored id set is read once, by the first write
   * of this open store, which also deletes the pages of retired namespaces; it
   * is updated in place and kept only after a commit. A failed write forgets it,
   * so the next write reads it again. The transaction makes the old or the new snapshot
   * current, never a mix.
   */
  writeAnalysisSnapshot(input: {
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
    readonly derivationContextId: string;
    readonly epoch: string;
    readonly rootId: string;
    readonly rootBytes: Uint8Array;
    readonly namespace: string;
    readonly codec: string;
    readonly entries: readonly { readonly objectId: string; readonly bytes: Uint8Array }[];
  }): "written" | "stale" {
    this.assertWritable();
    return workTimed("history.sqlite.analysis-snapshot-write", () =>
      this.writeAnalysisSnapshotUntimed(input),
    );
  }

  private writeAnalysisSnapshotUntimed(
    input: Parameters<SqliteAcceptedHistoryStore["writeAnalysisSnapshot"]>[0],
  ): "written" | "stale" {
    const database = this.requiredDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
      const current = this.queryCurrentSnapshot();
      if (
        current?.entry.acceptedRevision.acceptedRevisionId !== input.acceptedRevisionId ||
        current.entry.acceptedRevision.acceptedRecordId !== input.acceptedRecordId
      ) {
        rollback(database);
        return "stale";
      }
      let known = this.storedAnalysisEntries;
      if (known?.namespace !== input.namespace) {
        const ids = new Map<string, number>();
        for (const row of database
          .prepare("SELECT object_id FROM canonical_objects WHERE namespace = ?")
          .all(input.namespace) as SqliteRow[])
          ids.set(row.object_id as string, 0);
        known = { namespace: input.namespace, ids, write: 0 };
      }
      const stored = known.ids;
      const write = (known.write += 1);
      const insert = database.prepare(
        `INSERT INTO canonical_objects (namespace, object_id, codec, bytes)
           VALUES (?, ?, ?, ?)`,
      );
      let inserted = 0;
      let insertedBytes = 0;
      for (const entry of input.entries) {
        const last = stored.get(entry.objectId);
        if (last === write) continue;
        stored.set(entry.objectId, write);
        if (last !== undefined) {
          this.work.analysisPagesReused += 1;
          continue;
        }
        const row = this.storedAnalysisEntry(input.codec, entry.bytes);
        insert.run(input.namespace, entry.objectId, row.codec, row.bytes);
        this.work.analysisPagesWritten += 1;
        inserted += 1;
        insertedBytes += row.bytes.byteLength;
      }
      const remove = database.prepare(
        "DELETE FROM canonical_objects WHERE namespace = ? AND object_id = ?",
      );
      let deleted = 0;
      // forEach, not entries(): no [id, write] pair per entry. Deleting the visited key is safe.
      stored.forEach((last, objectId) => {
        if (last === write) return;
        remove.run(input.namespace, objectId);
        stored.delete(objectId);
        deleted += 1;
      });
      database.exec("DELETE FROM analysis_snapshots");
      database
        .prepare(
          `INSERT INTO analysis_snapshots (
           accepted_revision_id, accepted_record_id, derivation_context_id,
           analysis_codec_epoch, analysis_root_id, binding_bytes
         ) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.acceptedRevisionId,
          input.acceptedRecordId,
          input.derivationContextId,
          input.epoch,
          input.rootId,
          input.rootBytes,
        );
      database.exec("COMMIT");
      this.storedAnalysisEntries = known;
      this.work.bytesWritten += insertedBytes + input.rootBytes.byteLength;
      workCount("history.sqlite.analysis-snapshot.entries-inserted", inserted);
      workCount(
        "history.sqlite.analysis-snapshot.bytes-written",
        insertedBytes + input.rootBytes.byteLength,
      );
      workCount("history.sqlite.analysis-snapshot.entries-deleted", deleted);
      return "written";
    } catch (error) {
      this.storedAnalysisEntries = undefined;
      rollback(database);
      throw error;
    }
  }

  /** The retained analysis snapshot of one accepted revision, unverified. */
  readAnalysisSnapshot(selector: {
    readonly acceptedRevisionId: string;
    readonly acceptedRecordId: string;
    readonly namespace: string;
  }): {
    readonly derivationContextId: string;
    readonly epoch: string;
    readonly rootId: string;
    readonly rootBytes: Uint8Array;
    readonly readEntry: (objectId: string) => Uint8Array | null;
  } | null {
    const database = this.requiredDatabase();
    const row = database
      .prepare(
        `SELECT derivation_context_id, analysis_codec_epoch, analysis_root_id, binding_bytes
         FROM analysis_snapshots WHERE accepted_revision_id = ? AND accepted_record_id = ?`,
      )
      .get(selector.acceptedRevisionId, selector.acceptedRecordId) as SqliteRow | undefined;
    if (row === undefined) return null;
    const rootBytes = blobBytes(row.binding_bytes, "analysis snapshot root");
    this.work.analysisPagesRead += 1;
    return Object.freeze({
      derivationContextId: row.derivation_context_id as string,
      epoch: row.analysis_codec_epoch as string,
      rootId: row.analysis_root_id as string,
      rootBytes,
      readEntry: (objectId: string) => {
        const entry = database
          .prepare(
            "SELECT codec, bytes FROM canonical_objects WHERE namespace = ? AND object_id = ?",
          )
          .get(selector.namespace, objectId) as SqliteRow | undefined;
        if (entry === undefined) return null;
        this.work.analysisPagesRead += 1;
        const bytes = blobBytes(entry.bytes, "analysis snapshot entry");
        return typeof entry.codec === "string" && entry.codec.endsWith(ANALYSIS_ZSTD_SUFFIX)
          ? this.decompressedRow(bytes)
          : bytes;
      },
    });
  }

  /**
   * Replace the one retained dependency derivation in its own transaction. The history produces
   * the bytes and their id and checks them on read; the store keeps them as given.
   */
  writeDependencyDerivation(input: {
    readonly dependencyIdentity: string;
    readonly derivationId: string;
    readonly bytes: Uint8Array;
  }): void {
    this.assertWritable();
    const database = this.requiredDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
      database.exec("DELETE FROM dependency_derivations");
      database
        .prepare(
          `INSERT INTO dependency_derivations (
             dependency_identity, derivation_id, derivation_bytes
           ) VALUES (?, ?, ?)`,
        )
        .run(input.dependencyIdentity, input.derivationId, input.bytes);
      database.exec("COMMIT");
      this.work.bytesWritten += input.bytes.byteLength;
    } catch (error) {
      rollback(database);
      throw error;
    }
  }

  /** The retained dependency derivation of one dependency identity, unverified. */
  readDependencyDerivation(dependencyIdentity: string): {
    readonly derivationId: string;
    readonly bytes: Uint8Array;
  } | null {
    const row = this.requiredDatabase()
      .prepare(
        `SELECT derivation_id, derivation_bytes
           FROM dependency_derivations WHERE dependency_identity = ?`,
      )
      .get(dependencyIdentity) as SqliteRow | undefined;
    if (row === undefined) return null;
    const bytes = blobBytes(row.derivation_bytes, "dependency derivation");
    this.work.bytesRead += bytes.byteLength;
    return Object.freeze({ derivationId: row.derivation_id as string, bytes });
  }

  /**
   * Insert catalog record rows in one transaction; a stored digest keeps its row. The history
   * checks each row's digest against its bytes before calling this.
   */
  writeCatalogRecords(
    rows: readonly { readonly digest: string; readonly bytes: Uint8Array }[],
  ): void {
    this.assertWritable();
    const database = this.requiredDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
      const insert = database.prepare(
        "INSERT OR IGNORE INTO catalog_records (digest, bytes) VALUES (?, ?)",
      );
      let bytes = 0;
      for (const row of rows) {
        if (insert.run(row.digest, row.bytes).changes !== 0) bytes += row.bytes.byteLength;
      }
      database.exec("COMMIT");
      this.work.bytesWritten += bytes;
    } catch (error) {
      rollback(database);
      throw error;
    }
  }

  /**
   * Whether the WAL holds `WAL_CHECKPOINT_PAGES` frames not yet in the database file (a NOOP
   * checkpoint reads the count).
   */
  walCheckpointDue(): boolean {
    this.assertWritable();
    const wal = this.requiredDatabase().prepare("PRAGMA wal_checkpoint(NOOP)").get()!;
    return (wal.log as number) - (wal.checkpointed as number) >= WAL_CHECKPOINT_PAGES;
  }

  /**
   * One PASSIVE checkpoint while `walCheckpointDue`. History runs it after a delivery completes,
   * past `serving`. It changes no committed content; frames it cannot copy stay in the WAL for the
   * next one.
   */
  checkpointWal(): void {
    if (!this.walCheckpointDue()) return;
    const database = this.requiredDatabase();
    const copied = workTimed("history.sqlite.wal-checkpoint", () =>
      database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get()!,
    );
    workCount("history.sqlite.wal-checkpoint.frames", copied.checkpointed as number);
  }

  /**
   * fsync the WAL, off the service thread, so every transaction committed so far survives an OS
   * crash; under `synchronous=NORMAL` SQLite syncs it only at a checkpoint. The browser opens
   * only history-sourced projects, which never wait for it. An absent WAL was checkpointed into
   * the synced database file at close.
   */
  async syncWal(): Promise<void> {
    if (browserDatabase(this.databaseImplementation)) return;
    let wal: FileHandle;
    try {
      wal = await open(`${join(this.root, DATABASE_NAME)}-wal`, "r");
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return;
      throw error;
    }
    try {
      await wal.sync();
    } finally {
      await wal.close();
    }
  }

  /** The stored bytes of each present digest, unverified. */
  readCatalogRecords(digests: readonly string[]): ReadonlyMap<string, Uint8Array> {
    const rows = new Map<string, Uint8Array>();
    if (digests.length === 0) return rows;
    const database = this.requiredDatabase();
    let select = catalogRecordSelects.get(database);
    if (select === undefined) {
      select = database.prepare("SELECT bytes FROM catalog_records WHERE digest = ?");
      catalogRecordSelects.set(database, select);
    }
    for (const digest of digests) {
      const row = select.get(digest);
      if (row === undefined) continue;
      const bytes = blobBytes(row.bytes, "catalog record");
      this.work.bytesRead += bytes.byteLength;
      rows.set(digest, bytes);
    }
    return rows;
  }

  writeLogicalCheckpoint(descriptor: AcceptedProjectCheckpointDescriptorV2): void {
    this.assertWritable();
    const canonical = decodeAcceptedProjectCheckpointDescriptorV2(
      encodeAcceptedProjectCheckpointDescriptorV2(descriptor),
    );
    if (
      canonical.sessionId !== this.identity.sessionId ||
      canonical.walEpoch !== this.identity.walEpoch
    ) {
      throw new SqliteAcceptedHistoryIntegrityError(
        "logical checkpoint belongs to another history",
      );
    }
    const bytes = encodeAcceptedProjectCheckpointDescriptorV2(canonical);
    const database = this.requiredDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
      const current = this.queryCurrentSnapshot();
      if (!sameCheckpointPoint(canonical, current)) {
        throw new SqliteAcceptedHistoryIntegrityError(
          "logical checkpoint does not describe the current accepted point",
        );
      }
      const existing = database
        .prepare(
          `SELECT accepted_revision_id, accepted_record_id, descriptor_bytes
             FROM logical_archives WHERE archive_id = ?`,
        )
        .get(canonical.checkpointId) as SqliteRow | undefined;
      if (existing !== undefined) {
        const existingBytes = blobBytes(existing.descriptor_bytes, "logical checkpoint");
        if (
          !sameBytes(existingBytes, bytes) ||
          existing.accepted_revision_id !== (canonical.accepted?.acceptedRevisionId ?? null) ||
          existing.accepted_record_id !== (canonical.accepted?.acceptedRecordId ?? null)
        ) {
          throw new SqliteAcceptedHistoryIntegrityError(
            "logical checkpoint identity resolves to different bytes",
          );
        }
      } else {
        database
          .prepare(
            `INSERT INTO logical_archives (
               archive_id, accepted_revision_id, accepted_record_id, descriptor_bytes
             ) VALUES (?, ?, ?, ?)`,
          )
          .run(
            canonical.checkpointId,
            canonical.accepted?.acceptedRevisionId ?? null,
            canonical.accepted?.acceptedRecordId ?? null,
            bytes,
          );
        this.work.bytesWritten += bytes.byteLength;
      }
      database.exec("COMMIT");
    } catch (error) {
      rollback(database);
      throw error;
    }
  }

  readLogicalCheckpoint(checkpointId: string): AcceptedProjectCheckpointDescriptorV2 | null {
    const row = this.requiredDatabase()
      .prepare(
        `SELECT accepted_revision_id, accepted_record_id, descriptor_bytes
           FROM logical_archives WHERE archive_id = ?`,
      )
      .get(checkpointId) as SqliteRow | undefined;
    if (row === undefined) return null;
    const bytes = blobBytes(row.descriptor_bytes, "logical checkpoint");
    const value = decodeAcceptedProjectCheckpointDescriptorV2(bytes);
    if (
      value.checkpointId !== checkpointId ||
      row.accepted_revision_id !== (value.accepted?.acceptedRevisionId ?? null) ||
      row.accepted_record_id !== (value.accepted?.acceptedRecordId ?? null)
    ) {
      throw new SqliteAcceptedHistoryIntegrityError("logical checkpoint row identity differs");
    }
    return value;
  }

  close(): void {
    // A clean close leaves no row raw that the commit would once have compressed. A crash
    // before this leaves those rows raw, which read the same.
    try {
      if (this.connection !== null && this.poisoned === null)
        this.writeCompressedRows(
          [...this.uncompressedRows].map(([key, row]) => ({
            key,
            row,
            frame: this.smallerFrame(row.bytes),
          })),
        );
    } catch {}
    this.uncompressedRows.clear();
    this.uncompressedRowBytes = 0;
    this.poisoned = null;
    this.closeDatabase();
    this.verifiedHistoryCache.clearClass("raw");
    this.verifiedHistoryCache.clearClass("decoded");
    this.verifiedValues.clear();
    this.verifiedEntries.clear();
  }

  private queryCurrentSnapshot(): SqliteAcceptedHistorySnapshot | null {
    const row = this.requiredDatabase()
      .prepare(
        `${entrySelect()}
           JOIN store_meta m ON m.singleton = 1 AND e.sequence = m.current_sequence`,
      )
      .get() as SqliteRow | undefined;
    if (row !== undefined) return this.snapshotFromRow(row);
    const meta = this.requiredDatabase()
      .prepare("SELECT current_sequence FROM store_meta WHERE singleton = 1")
      .get() as SqliteRow | undefined;
    if (meta === undefined) {
      throw new SqliteAcceptedHistoryIntegrityError("accepted history metadata is absent");
    }
    if (meta.current_sequence !== null) {
      throw new SqliteAcceptedHistoryIntegrityError("current accepted entry is absent");
    }
    return null;
  }

  private queryCurrentBasis(): SqliteAcceptedHistoryCurrentBasis | null {
    const row = this.requiredDatabase()
      .prepare(
        `SELECT m.current_sequence AS meta_current_sequence,
                e.sequence, e.entry_id, e.accepted_revision_id,
                e.accepted_record_id
           FROM store_meta m
           LEFT JOIN accepted_entries e ON e.sequence = m.current_sequence
          WHERE m.singleton = 1`,
      )
      .get() as SqliteRow | undefined;
    if (row === undefined) {
      throw new SqliteAcceptedHistoryIntegrityError("accepted history metadata is absent");
    }
    if (row.meta_current_sequence === null) return null;
    if (row.sequence === null) {
      throw new SqliteAcceptedHistoryIntegrityError("current accepted entry is absent");
    }
    return Object.freeze({
      sequence: requiredNumber(row.sequence, "accepted sequence"),
      entryId: requiredText(row.entry_id, "accepted entry id") as `scw3_b3:${string}`,
      acceptedRevisionId: requiredText(
        row.accepted_revision_id,
        "accepted revision id",
      ) as `apr2_b3:${string}`,
      acceptedRecordId: requiredText(
        row.accepted_record_id,
        "accepted record id",
      ) as `aprr3_b3:${string}`,
    });
  }

  private hasExactDeliveryAcknowledgement(delivery: EntryDelivery): boolean {
    const intentId = delivery.deliveryIntentId;
    if (intentId === null) return true;
    const row = this.requiredDatabase()
      .prepare(
        `SELECT delivery_intent_id FROM delivery_acknowledgements
          WHERE accepted_revision_id = ? AND accepted_record_id = ?`,
      )
      .get(delivery.acceptedRevisionId, delivery.acceptedRecordId) as SqliteRow | undefined;
    return row?.delivery_intent_id === intentId;
  }

  private readOneEntry(
    where: string,
    parameters: readonly SqlitePrimitive[],
  ): SqliteAcceptedHistorySnapshot | null {
    return this.readTransaction(() => {
      const row = this.requiredDatabase()
        .prepare(`${entrySelect()} ${where}`)
        .get(...parameters) as SqliteRow | undefined;
      return row === undefined ? null : this.snapshotFromRow(row);
    });
  }

  private snapshotFromRow(row: SqliteRow): SqliteAcceptedHistorySnapshot {
    const entryId = requiredText(row.entry_id, "accepted entry id");
    const selectedBytes = requireBytes(row.entry_bytes, "accepted entry bytes");
    this.work.entriesRead += 1;
    this.work.bytesRead += selectedBytes.byteLength;
    const cached = this.verifiedEntries.get(entryId);
    let verified: AcceptedEntryCache;
    if (cached === undefined) {
      const bytes = new Uint8Array(selectedBytes);
      const entry = decodeFinalAcceptedHistoryWalEntryV3(bytes, (objectId) =>
        this.requireStoredHistoryObject(objectId),
      );
      verifyEntryStoreCorrespondence(entry, this.identity, this.mode);
      verified = this.rememberVerifiedEntry(entry, bytes);
      this.work.entriesDecoded += 1;
    } else {
      verified = cached;
      this.verifiedHistoryCache.touch(`history-entry\0${entryId}`);
      this.work.objectsReused += 1;
    }
    const { entry, bytes } = verified;
    const accepted = entry.acceptedRevision;
    const sequence = requiredNumber(row.sequence, "accepted sequence");
    if (
      row.entry_id !== entry.entryId ||
      row.accepted_revision_id !== accepted.acceptedRevisionId ||
      row.accepted_record_id !== accepted.acceptedRecordId ||
      row.occurrence_request_id !== entry.assessment.occurrence.requestId ||
      row.assessment_id !== entry.assessment.assessmentId ||
      row.head_session_id !== accepted.head.sessionId ||
      row.head_wal_epoch !== accepted.head.walEpoch ||
      requiredNumber(row.head_sequence, "accepted head sequence") !== accepted.head.seq ||
      row.head_project_id !== accepted.head.projectId ||
      sequence !== accepted.head.seq
    ) {
      throw new SqliteAcceptedHistoryIntegrityError(
        "accepted entry indexes disagree with canonical bytes",
      );
    }
    const acknowledgement =
      row.ack_delivery_intent_id === null
        ? null
        : Object.freeze({
            acceptedRevisionId: requiredText(row.ack_accepted_revision_id, "acknowledged revision"),
            acceptedRecordId: requiredText(row.ack_accepted_record_id, "acknowledged record"),
            deliveryIntentId: requiredText(row.ack_delivery_intent_id, "acknowledged intent"),
          });
    if (
      acknowledgement !== null &&
      (acknowledgement.acceptedRevisionId !== accepted.acceptedRevisionId ||
        acknowledgement.acceptedRecordId !== accepted.acceptedRecordId ||
        acknowledgement.deliveryIntentId !== entry.deliveryIntent?.intentId)
    ) {
      throw new SqliteAcceptedHistoryIntegrityError(
        "delivery acknowledgement disagrees with canonical entry",
      );
    }
    return Object.freeze({
      sequence,
      entry,
      entryBytes: new Uint8Array(bytes),
      deliveryAcknowledgement: acknowledgement,
    });
  }

  private queryIndeterminateOutcome(
    input: SqliteAcceptedHistoryCommitInput,
  ):
    | Readonly<{ kind: "committed"; snapshot: SqliteAcceptedHistoryAcceptance }>
    | Readonly<{ kind: "not-committed" }> {
    const entry = input.entry;
    const current = this.queryCurrentSnapshot();
    const candidateRows = [
      this.readOneEntryWithoutTransaction("WHERE e.entry_id = ?", [entry.entryId]),
      this.readOneEntryWithoutTransaction(
        "WHERE e.accepted_revision_id = ? AND e.accepted_record_id = ?",
        [entry.acceptedRevisionId, entry.acceptedRecordId],
      ),
      this.readOneEntryWithoutTransaction("WHERE e.occurrence_request_id = ?", [
        entry.occurrenceRequestId,
      ]),
      this.readOneEntryWithoutTransaction("WHERE e.sequence = ?", [entry.sequence]),
    ];
    const allRowsPresent = candidateRows.every((row) => row?.entry.entryId === entry.entryId);
    const noRowsPresent = candidateRows.every((row) => row === null);
    if (allRowsPresent && current !== null && current.entry.entryId === entry.entryId) {
      // The acceptance's time, read in the same transaction as the entry it landed beside.
      const annotation = this.requiredDatabase()
        .prepare(
          "SELECT accepted_at FROM revision_annotations WHERE accepted_revision_id = ? AND accepted_record_id = ?",
        )
        .get(entry.acceptedRevisionId, entry.acceptedRecordId) as SqliteRow | undefined;
      if (typeof annotation?.accepted_at !== "number")
        throw new SqliteAcceptedHistoryIntegrityError(
          "indeterminate acceptance landed without its annotation",
        );
      return Object.freeze({
        kind: "committed" as const,
        snapshot: Object.freeze({ ...candidateRows[0]!, acceptedAt: annotation.accepted_at }),
      });
    }
    if (noRowsPresent && sameCurrentBasis(current, input.expectedCurrent)) {
      return Object.freeze({ kind: "not-committed" as const });
    }
    throw new SqliteAcceptedHistoryIntegrityError(
      "indeterminate acceptance resolved to mixed state",
    );
  }

  private readOneEntryWithoutTransaction(
    where: string,
    parameters: readonly SqlitePrimitive[],
  ): SqliteAcceptedHistorySnapshot | null {
    const row = this.requiredDatabase()
      .prepare(`${entrySelect()} ${where}`)
      .get(...parameters) as SqliteRow | undefined;
    return row === undefined ? null : this.snapshotFromRow(row);
  }

  /** @internal Group synchronous history reads; never cross an await or nest transactions. */
  readTransaction<T>(read: () => T): T {
    const database = this.requiredDatabase();
    database.exec("BEGIN");
    try {
      const value = read();
      database.exec("COMMIT");
      this.work.readTransactions += 1;
      return value;
    } catch (error) {
      rollback(database);
      throw error;
    }
  }

  private rememberVerifiedValue(key: string, value: CacheEntry): void {
    const valueBytes = cacheEntryBytes(value);
    if (valueBytes > VERIFIED_VALUE_CACHE_BYTES) return;
    this.verifiedValues.set(key, value);
    this.verifiedHistoryCache.retain({
      key: `history-object\0${key}`,
      class: "raw",
      bytes: valueBytes,
      evict: () => {
        if (this.verifiedValues.get(key) === value) {
          this.verifiedValues.delete(key);
        }
      },
    });
  }

  private rememberVerifiedEntry(
    entry: FinalAcceptedHistoryWalEntryV3,
    bytesValue: Uint8Array,
  ): AcceptedEntryCache {
    const key = entry.entryId;
    const value = Object.freeze({
      bytes: new Uint8Array(bytesValue),
      entry,
    });
    this.verifiedEntries.set(key, value);
    this.verifiedHistoryCache.retain({
      key: `history-entry\0${key}`,
      class: "raw",
      bytes: value.bytes.byteLength * 2,
      evict: () => {
        if (this.verifiedEntries.get(key) === value) {
          this.verifiedEntries.delete(key);
        }
      },
    });
    return value;
  }

  private assertWritable(): void {
    if (this.readOnly) throw new Error("accepted history store is read-only");
    if (this.poisoned !== null) {
      throw new Error("accepted history writer is unresolved");
    }
    this.requiredDatabase();
  }

  private requiredDatabase(): AcceptedHistoryConnection {
    if (this.connection === null) throw new Error("accepted history store is closed");
    return this.connection;
  }

  private closeDatabase(): void {
    const connection = this.connection;
    this.connection = null;
    connection?.close();
  }
}

function entrySelect(): string {
  return `SELECT
    e.sequence, e.entry_id, e.accepted_revision_id, e.accepted_record_id,
    e.occurrence_request_id, e.assessment_id, e.head_session_id,
    e.head_wal_epoch, e.head_sequence, e.head_project_id, e.entry_bytes,
    a.accepted_revision_id AS ack_accepted_revision_id,
    a.accepted_record_id AS ack_accepted_record_id,
    a.delivery_intent_id AS ack_delivery_intent_id
  FROM accepted_entries e
  LEFT JOIN delivery_acknowledgements a
    ON a.accepted_revision_id = e.accepted_revision_id
   AND a.accepted_record_id = e.accepted_record_id`;
}

function canonicalCommitInput(
  input: SqliteAcceptedHistoryCommitInput,
  identity: AcceptedHistoryIdentityV1,
  mode: AcceptedHistoryMode,
  issued: ReadonlySet<number>,
  loadStored: LoadDurableReference,
  readStoredObject: AcceptedHistoryWalObjectReaderV1,
  source: CommitEntrySource,
): CanonicalSqliteAcceptedHistoryCommitInput {
  // The bytes the store writes: an issued entry keeps its retained bytes; bytes from another owner
  // are this commit's own copy.
  const entryBytes =
    source.kind === "decoded"
      ? source.bytes
      : new Uint8Array(requireBytes(input.entry.entryBytes, "accepted entry bytes"));
  let supplied: Map<string, SqliteAcceptedHistoryObjectInput> | undefined;
  const load: LoadDurableReference = (family, id) => {
    supplied ??= new Map(
      input.objects.map((object) => [`${object.namespace}\0${object.objectId}`, object]),
    );
    const suppliedObject = supplied.get(`${family}\0${id}`);
    if (suppliedObject === undefined) return loadStored(family, id);
    const value = verifyObjectValue(suppliedObject, suppliedObject.bytes);
    return value.kind === "durable-object" ? value.object : null;
  };
  const objects = input.objects.map((object, position) => {
    requireText(object.namespace, "canonical object namespace");
    requireText(object.objectId, "canonical object id");
    requiredCodec(object.codec);
    const owned = OWNED_SQLITE_ACCEPTED_HISTORY_OBJECTS.get(object);
    // A carrier's private bytes are never changed, so they are not copied; any other row is. So
    // every row's bytes are private to this store or to its carrier, and the verified cache keeps
    // them after the COMMIT without a copy.
    const privateBytes = owned?.bytes ?? ISSUED_SQLITE_DURABLE_OBJECTS.get(object);
    const canonical = Object.freeze({
      namespace: object.namespace,
      objectId: object.objectId,
      codec: object.codec,
      bytes: privateBytes ?? new Uint8Array(requireBytes(object.bytes, "canonical object bytes")),
    });
    let verified: SqliteAcceptedHistoryVerifiedValue;
    if (owned !== undefined) {
      verified = Object.freeze({
        kind: "accepted-history-object",
        object: owned.object,
      });
    } else if (issued.has(position)) {
      // The deferred read runs after commit and loads one target from storage; it must not
      // retain the entire worker input and all of its unrelated piece bytes.
      verified = issuedVerifiedValue(canonical, loadStored);
    } else {
      workCount("history.sqlite.commit-object-verify");
      workCount("history.sqlite.commit-object-verify.bytes", canonical.bytes.byteLength);
      try {
        verified = verifyObjectValue(canonical, canonical.bytes, load);
      } catch (error) {
        if (error instanceof SqliteAcceptedHistoryIntegrityError) throw error;
        throw new SqliteAcceptedHistoryIntegrityError(
          `canonical object failed codec verification: ${canonical.namespace}/${canonical.objectId}`,
        );
      }
    }
    return Object.freeze({
      ...canonical,
      verified,
      referencedBytes:
        owned?.referencedBytes ??
        (canonical.codec === "accepted-history-reference/2"
          ? JSON.parse(new TextDecoder().decode(canonical.bytes))[5]
          : 0),
    });
  });
  const objectIdentities = new Set<string>();
  for (const object of objects) {
    const identityKey = `${object.namespace}\0${object.objectId}`;
    if (objectIdentities.has(identityKey)) {
      throw new TypeError("acceptance contains duplicate canonical object identity");
    }
    objectIdentities.add(identityKey);
  }
  // Bytes from another owner name their objects among the supplied or the stored ones.
  const decoded =
    source.kind === "decoded"
      ? source.entry
      : decodeFinalAcceptedHistoryWalEntryV3(entryBytes, (objectId) => {
          const object = objects.find(
            (candidate) =>
              candidate.namespace === "accepted-history-object" && candidate.objectId === objectId,
          );
          if (object?.verified.kind === "accepted-history-object") return object.verified.object;
          return readStoredObject(objectId);
        });
  // The record object holds this sequence's head, so it is new and the COMMIT carries it; checking
  // that needs no read of the store.
  if (!objectIdentities.has(`accepted-history-object\0${decoded.recordObjectId}`))
    throw new SqliteAcceptedHistoryIntegrityError(
      `accepted entry does not supply its record object: ${decoded.recordObjectId}`,
      "missing",
    );
  const accepted = decoded.acceptedRevision;
  const expectedEntry: Omit<SqliteAcceptedHistoryEntryInput, "entryBytes"> = {
    sequence: accepted.head.seq,
    entryId: decoded.entryId,
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
    occurrenceRequestId: decoded.assessment.occurrence.requestId,
    assessmentId: decoded.assessment.assessmentId,
    headSessionId: accepted.head.sessionId,
    headWalEpoch: accepted.head.walEpoch,
    headSequence: accepted.head.seq,
    headProjectId: accepted.head.projectId,
  };
  for (const key of Object.keys(expectedEntry) as (keyof typeof expectedEntry)[]) {
    if (input.entry[key] !== expectedEntry[key]) {
      throw new SqliteAcceptedHistoryIntegrityError(
        `accepted entry column disagrees with canonical bytes: ${String(key)}`,
      );
    }
  }
  verifyEntryStoreCorrespondence(decoded, identity, mode);
  const nextSequence = input.expectedCurrent === null ? 0 : input.expectedCurrent.sequence + 1;
  if (input.entry.sequence !== nextSequence) {
    throw new SqliteAcceptedHistoryIntegrityError(
      "accepted entry sequence is not the exact successor",
    );
  }
  return Object.freeze({
    decodedEntry: decoded,
    ...(input.revisionMetadata === undefined
      ? {}
      : { revisionMetadata: structuredClone(input.revisionMetadata) }),
    ...(input.fallbackTitle === undefined
      ? {}
      : { fallbackTitle: requireText(input.fallbackTitle, "revision fallback title") }),
    ...(input.restoreProvenance === undefined
      ? {}
      : {
          restoreProvenance:
            input.restoreProvenance === null ? null : structuredClone(input.restoreProvenance),
        }),
    origin: parseRevisionOriginV1(input.origin),
    ...(input.invocation === undefined
      ? {}
      : { invocation: parseSourceInvocationKeyV1(input.invocation) }),
    expectedCurrent:
      input.expectedCurrent === null ? null : Object.freeze({ ...input.expectedCurrent }),
    entry: Object.freeze({ ...input.entry, entryBytes }),
    objects: Object.freeze(objects),
    ...(input.supersededPendingDelivery === undefined
      ? {}
      : {
          supersededPendingDelivery: Object.freeze({
            acceptedRevisionId: requireText(
              input.supersededPendingDelivery.acceptedRevisionId,
              "superseded accepted revision",
            ),
            acceptedRecordId: requireText(
              input.supersededPendingDelivery.acceptedRecordId,
              "superseded accepted record",
            ),
            deliveryIntentId: requireText(
              input.supersededPendingDelivery.deliveryIntentId,
              "superseded delivery intent",
            ),
          }),
        }),
  });
}

function verifyEntryStoreCorrespondence(
  entry: FinalAcceptedHistoryWalEntryV3,
  identity: AcceptedHistoryIdentityV1,
  mode: AcceptedHistoryMode,
): void {
  if (
    entry.acceptedRevision.head.sessionId !== identity.sessionId ||
    entry.acceptedRevision.head.walEpoch !== identity.walEpoch
  ) {
    throw new SqliteAcceptedHistoryIntegrityError("accepted entry belongs to another history");
  }
  if ((entry.deliveryIntent !== undefined) !== (mode === "serving")) {
    throw new SqliteAcceptedHistoryIntegrityError(
      "accepted entry delivery intent differs from history mode",
    );
  }
}

function sameCurrentBasis(
  snapshot: SqliteAcceptedHistorySnapshot | null,
  basis: SqliteAcceptedHistoryCurrentBasis | null,
): boolean {
  if (snapshot === null || basis === null) return snapshot === null && basis === null;
  return (
    snapshot.sequence === basis.sequence &&
    snapshot.entry.entryId === basis.entryId &&
    snapshot.entry.acceptedRevision.acceptedRevisionId === basis.acceptedRevisionId &&
    snapshot.entry.acceptedRevision.acceptedRecordId === basis.acceptedRecordId
  );
}

/** An accepted entry's selector and delivery intent. */
interface EntryDelivery {
  readonly acceptedRevisionId: string;
  readonly acceptedRecordId: string;
  readonly deliveryIntentId: string | null;
}

function deliveryOf(snapshot: SqliteAcceptedHistorySnapshot | null): EntryDelivery | null {
  return snapshot === null
    ? null
    : Object.freeze({
        acceptedRevisionId: snapshot.entry.acceptedRevision.acceptedRevisionId,
        acceptedRecordId: snapshot.entry.acceptedRevision.acceptedRecordId,
        deliveryIntentId: snapshot.entry.deliveryIntent?.intentId ?? null,
      });
}

function samePendingDelivery(
  delivery: EntryDelivery,
  superseded: SqliteAcceptedHistoryCommitInput["supersededPendingDelivery"],
): boolean {
  return (
    superseded !== undefined &&
    superseded.acceptedRevisionId === delivery.acceptedRevisionId &&
    superseded.acceptedRecordId === delivery.acceptedRecordId &&
    superseded.deliveryIntentId === delivery.deliveryIntentId
  );
}

function sameBasisValues(
  left: SqliteAcceptedHistoryCurrentBasis | null,
  right: SqliteAcceptedHistoryCurrentBasis | null,
): boolean {
  if (left === null || right === null) return left === null && right === null;
  return (
    left.sequence === right.sequence &&
    left.entryId === right.entryId &&
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

function transitionFollowsCurrent(
  entry: FinalAcceptedHistoryWalEntryV3,
  current: SqliteAcceptedHistorySnapshot | null,
): boolean {
  if (current === null) {
    return entry.transition.kind === "opening" && entry.transition.from === null;
  }
  if (entry.transition.kind !== "successor") return false;
  const from = entry.transition.from;
  const accepted = current.entry.acceptedRevision;
  return (
    from.acceptedRevisionId === accepted.acceptedRevisionId &&
    from.sourceManifestId === accepted.sourceManifestId &&
    from.projectAssetManifestId === accepted.projectAssetManifestId &&
    from.normalizedProjectRevisionId === accepted.normalizedProjectRevisionId &&
    from.head.sessionId === accepted.head.sessionId &&
    from.head.walEpoch === accepted.head.walEpoch &&
    from.head.seq === accepted.head.seq &&
    from.head.projectId === accepted.head.projectId
  );
}

function sameCheckpointPoint(
  descriptor: AcceptedProjectCheckpointDescriptorV2,
  snapshot: SqliteAcceptedHistorySnapshot | null,
): boolean {
  if (snapshot === null) {
    return descriptor.accepted === null && descriptor.head === null && descriptor.entryId === null;
  }
  const accepted = snapshot.entry.acceptedRevision;
  return (
    descriptor.accepted?.acceptedRevisionId === accepted.acceptedRevisionId &&
    descriptor.accepted.acceptedRecordId === accepted.acceptedRecordId &&
    descriptor.entryId === snapshot.entry.entryId &&
    descriptor.head?.sessionId === accepted.head.sessionId &&
    descriptor.head.walEpoch === accepted.head.walEpoch &&
    descriptor.head.seq === accepted.head.seq &&
    descriptor.head.projectId === accepted.head.projectId
  );
}

function configureConnection(
  database: AcceptedHistoryConnection,
  readOnly: boolean,
  immutable = readOnly,
): void {
  const settings = [
    [
      "journal_mode",
      readOnly ? null : "PRAGMA journal_mode=WAL",
      // Immutable reads have no journal; normal read-only reads retain the selected WAL.
      immutable ? "delete" : "wal",
    ],
    // WAL under NORMAL syncs only at checkpoints: an OS crash may drop the latest commits, a
    // process crash none.
    ["synchronous", "PRAGMA synchronous=NORMAL", 1],
    [
      "wal_autocheckpoint",
      `PRAGMA wal_autocheckpoint=${WAL_AUTOCHECKPOINT_PAGES}`,
      WAL_AUTOCHECKPOINT_PAGES,
    ],
    ["cache_size", "PRAGMA cache_size=-8192", -8192],
    ["foreign_keys", "PRAGMA foreign_keys=ON", 1],
  ] as const;
  for (const [name, statement, expectedValue] of settings) {
    if (statement !== null) database.exec(statement);
    const row = database.prepare(`PRAGMA ${name}`).get() as SqliteRow | undefined;
    if (row === undefined || row[name] !== expectedValue) {
      throw new SqliteAcceptedHistoryIntegrityError(
        `accepted history SQLite ${name} configuration differs`,
      );
    }
  }
}

function verifyOpenedDatabase(
  database: AcceptedHistoryConnection,
  expected: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly mode: AcceptedHistoryMode;
  },
): void {
  const stored = readAndVerifyOpenedDatabase(database);
  if (
    stored.identity.sessionId !== expected.sessionId ||
    stored.identity.walEpoch !== expected.walEpoch ||
    stored.mode !== expected.mode
  ) {
    throw new SqliteAcceptedHistoryIntegrityError("accepted history metadata differs");
  }
}

function readAndVerifyOpenedDatabase(database: AcceptedHistoryConnection): Readonly<{
  identity: AcceptedHistoryIdentityV1;
  mode: AcceptedHistoryMode;
  nativeFilesystem: boolean;
}> {
  const application = database.prepare("PRAGMA application_id").get() as SqliteRow;
  const version = database.prepare("PRAGMA user_version").get() as SqliteRow;
  if (
    application.application_id !== SQLITE_APPLICATION_ID ||
    version.user_version !== SQLITE_USER_VERSION
  ) {
    throw new SqliteAcceptedHistoryIntegrityError("accepted history SQLite marker differs");
  }
  verifySchema(database);
  const row = database
    .prepare(
      `SELECT storage_epoch, session_id, wal_epoch,
              accepted_schema_bytes, codec_epochs_bytes
         FROM store_meta WHERE singleton = 1`,
    )
    .get() as SqliteRow | undefined;
  if (row === undefined) {
    throw new SqliteAcceptedHistoryIntegrityError("accepted history metadata is absent");
  }
  if (
    row.storage_epoch !== STORAGE_EPOCH ||
    !sameBytes(blobBytes(row.codec_epochs_bytes, "codec epochs"), CODEC_EPOCHS_BYTES)
  ) {
    throw new SqliteAcceptedHistoryIntegrityError("accepted history metadata differs");
  }
  const schemaBytes = blobBytes(row.accepted_schema_bytes, "accepted schema");
  const schema = decodeAcceptedHistorySchema(schemaBytes);
  if (!sameBytes(encodeAcceptedHistorySchema(schema), schemaBytes)) {
    throw new SqliteAcceptedHistoryIntegrityError("accepted history schema bytes differ");
  }
  return Object.freeze({
    identity: Object.freeze({
      revision: 1,
      sessionId: requiredText(row.session_id, "accepted history session"),
      walEpoch: requiredText(row.wal_epoch, "accepted history WAL epoch"),
    }),
    mode: schema.mode,
    nativeFilesystem: schema.nativeFilesystem,
  });
}

function verifySchema(database: AcceptedHistoryConnection): void {
  verifySchemaMembers(database, [...SCHEMA_STATEMENTS, ...ANNOTATION_SCHEMA_STATEMENTS]);
}

function verifySchemaMembers(
  database: AcceptedHistoryConnection,
  statements: readonly string[],
): void {
  const expected = new Map(
    statements.map((sql) => {
      const match = /^CREATE (TABLE|INDEX)\s+([a-z_]+)/u.exec(sql);
      if (match === null) throw new Error("invalid accepted history schema source");
      return [match[2]!, { type: match[1]!.toLowerCase(), sql: normalizeSql(sql) }] as const;
    }),
  );
  const rows = database
    .prepare(
      `SELECT type, name, sql FROM sqlite_schema
         WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
    )
    .all() as SqliteRow[];
  if (rows.length !== expected.size) {
    throw new SqliteAcceptedHistoryIntegrityError(
      "accepted history SQLite schema member count differs",
    );
  }
  for (const row of rows) {
    const name = requiredText(row.name, "SQLite schema name");
    const sql = requiredText(row.sql, "SQLite schema SQL");
    const member = expected.get(name);
    if (member === undefined || row.type !== member.type || member.sql !== normalizeSql(sql)) {
      throw new SqliteAcceptedHistoryIntegrityError(
        `accepted history SQLite schema differs: ${name}`,
      );
    }
  }
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/gu, " ").replace(/;$/u, "").trim();
}

function prepareEmptyDurableRoot(root: string, database: AcceptedHistoryDatabase): void {
  const parent = dirname(root);
  ensureDurableDirectory(parent, database);
  if (browserDatabase(database) && database.hasFiles()) {
    throw new Error("accepted history already exists");
  }
  if (existsSync(root)) {
    if (readdirSync(root).length !== 0) {
      throw new Error("accepted history already exists");
    }
    return;
  }
  mkdirSync(root);
  if (!browserDatabase(database)) fsyncPath(parent);
}

function ensureDurableDirectory(path: string, database: AcceptedHistoryDatabase): void {
  if (existsSync(path)) return;
  const parent = dirname(path);
  if (parent === path) throw new Error(`cannot create durable directory: ${path}`);
  ensureDurableDirectory(parent, database);
  mkdirSync(path);
  if (!browserDatabase(database)) fsyncPath(parent);
}

function fsyncPath(path: string): void {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Why a root's `history.sqlite` is not this release's selected format. A marker mismatch names the
 * value found in the header and the value this runtime writes.
 */
export type AcceptedHistoryFormatProbe =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "absent" | "header-invalid" }
  | {
      readonly ok: false;
      readonly reason: "application-id" | "user-version" | "journal-mode";
      readonly found: number;
      readonly expected: number;
    };

/** Bounded read of the 100-byte header; never decodes, opens or repairs the database. */
export function probeSelectedAcceptedHistoryFormat(
  root: string,
  database: AcceptedHistoryDatabase = nodeAcceptedHistoryDatabase,
): AcceptedHistoryFormatProbe {
  const path = join(root, DATABASE_NAME);
  const browser = browserDatabase(database);
  if (!(browser ? database.hasFile(path) : existsSync(path))) {
    return { ok: false, reason: "absent" };
  }
  const header = new Uint8Array(100);
  let count: number;
  if (browser) {
    // A file shorter than the header reads as `undefined` and refuses below.
    const head = database.readFileHead(path, header.byteLength);
    count = head?.byteLength ?? 0;
    if (head !== undefined) header.set(head);
  } else {
    const descriptor = openSync(path, "r");
    try {
      count = readSync(descriptor, header, 0, header.byteLength, 0);
    } finally {
      closeSync(descriptor);
    }
  }
  if (
    count !== header.byteLength ||
    !sameBytes(header.subarray(0, SQLITE_HEADER.byteLength), SQLITE_HEADER)
  ) {
    return { ok: false, reason: "header-invalid" };
  }
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const applicationId = view.getUint32(68, false);
  if (applicationId !== SQLITE_APPLICATION_ID) {
    return {
      ok: false,
      reason: "application-id",
      found: applicationId,
      expected: SQLITE_APPLICATION_ID,
    };
  }
  const userVersion = view.getUint32(60, false);
  if (userVersion !== SQLITE_USER_VERSION) {
    return { ok: false, reason: "user-version", found: userVersion, expected: SQLITE_USER_VERSION };
  }
  // Write and read format versions: 1 is the rollback journal, 2 is WAL.
  const found = header[18] !== 2 ? header[18]! : header[19]!;
  if (found !== 2) return { ok: false, reason: "journal-mode", found, expected: 2 };
  return { ok: true };
}

function preflightSelectedDatabase(root: string, database: AcceptedHistoryDatabase): void {
  const probe = probeSelectedAcceptedHistoryFormat(root, database);
  if (probe.ok) return;
  throw new SqliteAcceptedHistoryIntegrityError(
    probe.reason === "absent"
      ? "accepted history SQLite database is absent"
      : probe.reason === "header-invalid"
        ? "accepted history SQLite header is invalid"
        : "accepted history SQLite format marker differs",
  );
}

/**
 * Read the committed WAL after a crash; immutable mode would ignore that durable tail.
 * Keep the immutable optimization when there is no tail, and never read past a journal. The
 * browser pool's read-only open reads no WAL (`SqliteAcceptedHistoryStore.checkpointBrowserWal`
 * clears it first) and is never immutable.
 */
function readOnlyDatabaseMode(
  root: string,
  database: AcceptedHistoryDatabase,
): AcceptedHistoryOpenMode {
  const path = join(root, DATABASE_NAME);
  const browser = browserDatabase(database);
  const hasWal = browser
    ? database.hasFile(`${path}-wal`) && database.readFileHead(`${path}-wal`, 1) !== undefined
    : existsSync(`${path}-wal`) && statSync(`${path}-wal`).size !== 0;
  if (
    (browser && hasWal) ||
    (browser ? database.hasFile(`${path}-journal`) : existsSync(`${path}-journal`))
  ) {
    throw new SqliteAcceptedHistoryIntegrityError(
      "accepted history SQLite read-only state is not quiescent",
    );
  }
  if (browser) return "readOnly";
  if (!hasWal) return "readOnlyImmutable";
  verifyNodeWalHeader(`${path}-wal`);
  return "readOnly";
}

/** SQLite ignores malformed WAL headers; refuse that silent fallback before its normal reader. */
function verifyNodeWalHeader(path: string): void {
  // Fixed format/checksum: https://www.sqlite.org/fileformat2.html#wal_header_format
  const header = new Uint8Array(32);
  const descriptor = openSync(path, "r");
  let count: number;
  try {
    count = readSync(descriptor, header, 0, header.byteLength, 0);
  } finally {
    closeSync(descriptor);
  }
  const view = new DataView(header.buffer);
  const magic = view.getUint32(0, false);
  const pageSize = view.getUint32(8, false);
  let first = 0;
  let second = 0;
  for (let offset = 0; offset < 24; offset += 8) {
    first = (first + view.getUint32(offset, magic === 0x377f0682) + second) >>> 0;
    second = (second + view.getUint32(offset + 4, magic === 0x377f0682) + first) >>> 0;
  }
  // Only the fixed header is inspected. SQLite owns frame checksums and committed-tail recovery,
  // including partial trailing frames left by an interrupted transaction.
  if (
    count !== 32 ||
    (magic !== 0x377f0682 && magic !== 0x377f0683) ||
    view.getUint32(4, false) !== 3007000 ||
    pageSize < 512 ||
    pageSize > 65536 ||
    (pageSize & (pageSize - 1)) !== 0 ||
    view.getUint32(24, false) !== first ||
    view.getUint32(28, false) !== second
  ) {
    throw new SqliteAcceptedHistoryIntegrityError("accepted history SQLite WAL header is invalid");
  }
}

/** `frame` as a view of its own bytes when it is smaller than `raw`. */
function smallerOf(frame: Buffer, raw: Uint8Array): Uint8Array | undefined {
  return frame.byteLength < raw.byteLength
    ? new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength)
    : undefined;
}

function rollback(database: AcceptedHistoryConnection): void {
  try {
    database.exec("ROLLBACK");
  } catch {
    // The transaction may already have ended at SQLite's commit boundary.
  }
}

/** The piece id an `artifact` object's id is derived from, when its reference names its piece. */
function artifactPieceIdOf(
  kind: AcceptedHistoryObjectInputV1["kind"],
  reference: { readonly family: DurableObjectFamily; readonly id: string } | undefined,
): string | undefined {
  return kind === "artifact" && reference?.family === "artifact-piece" ? reference.id : undefined;
}

function objectCacheKey(namespace: string, objectId: string, codec: string): string {
  return `${namespace}\0${objectId}\0${codec === "accepted-history-reference/2" ? "accepted-history-object/1" : codec}`;
}

type LoadDurableReference = (
  family: DurableObjectFamily,
  id: string,
) => DurableCanonicalObjectV1 | null;

function verifyObjectValue(
  input: Pick<SqliteAcceptedHistoryObjectInput, "namespace" | "objectId" | "codec">,
  bytes: Uint8Array,
  load?: LoadDurableReference,
): SqliteAcceptedHistoryVerifiedValue {
  if (input.codec === "accepted-history-reference/2") {
    if (input.namespace !== "accepted-history-object" || load === undefined)
      throw new SqliteAcceptedHistoryIntegrityError("history reference lacks its loader");
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (
      !Array.isArray(value) ||
      value.length !== 6 ||
      value[0] !== "history-reference-v2" ||
      typeof value[1] !== "string" ||
      !Array.isArray(value[2]) ||
      !value[2].every((root) => typeof root === "string") ||
      typeof value[3] !== "string" ||
      typeof value[4] !== "string" ||
      !Number.isSafeInteger(value[5]) ||
      value[5] < 0 ||
      !sameBytes(bytes, new TextEncoder().encode(JSON.stringify(value)))
    )
      throw new SqliteAcceptedHistoryIntegrityError("history reference is malformed");
    const family = requireDurableObjectFamily(value[3] as DurableObjectFamily);
    const target = load(family, value[4]);
    if (target === null) throw new DurableObjectIntegrityError("missing", family, value[4]);
    if (target.bytes.byteLength !== value[5])
      throw new SqliteAcceptedHistoryIntegrityError("history reference length differs");
    const kind = value[1] as AcceptedHistoryObjectInputV1["kind"];
    // `target` was admitted under `family`/`value[4]`, which binds the id to its bytes, so an
    // artifact's id is checked from that piece id.
    const object = createAcceptedHistoryObject(
      { kind, roots: value[2], bytes: target.bytes },
      artifactPieceIdOf(kind, { family, id: value[4] }),
    );
    if (
      object.objectId !== input.objectId ||
      !isAcceptedHistoryReferenceOfAdmitted(object, family) ||
      object.roots.some((root, index) => root !== value[2][index])
    )
      throw new SqliteAcceptedHistoryIntegrityError("history reference identity differs");
    return Object.freeze({ kind: "accepted-history-object", object });
  }
  if (input.codec === "accepted-history-object/1") {
    if (input.namespace !== "accepted-history-object") {
      throw new SqliteAcceptedHistoryIntegrityError(
        "accepted-history object namespace differs from codec",
      );
    }
    return Object.freeze({
      kind: "accepted-history-object" as const,
      object: decodeStoredAcceptedHistoryObject(input.objectId, bytes),
    });
  }
  const family = input.codec.slice(0, -2) as DurableObjectFamily;
  workCount(`history.sqlite.durable-verifies.${family}`);
  if (input.namespace !== family) {
    throw new SqliteAcceptedHistoryIntegrityError("durable object namespace differs from codec");
  }
  return Object.freeze({
    kind: "durable-object" as const,
    object: admitDurableCanonicalObject({
      family,
      id: input.objectId,
      bytes,
    }),
  });
}

/** The value of an object this process produced, decoded on first read rather than at commit. */
function issuedVerifiedValue(
  input: Pick<SqliteAcceptedHistoryObjectInput, "namespace" | "objectId" | "codec"> & {
    readonly bytes: Uint8Array;
  },
  load: LoadDurableReference,
): SqliteAcceptedHistoryVerifiedValue {
  let decoded: SqliteAcceptedHistoryVerifiedValue | undefined;
  const decode = () => (decoded ??= verifyObjectValue(input, input.bytes, load));
  return input.codec === "accepted-history-object/1" ||
    input.codec === "accepted-history-reference/2"
    ? Object.freeze({
        kind: "accepted-history-object" as const,
        get object() {
          return decode().object as AcceptedHistoryObjectV1;
        },
      })
    : Object.freeze({
        kind: "durable-object" as const,
        get object() {
          return decode().object as DurableCanonicalObjectV1;
        },
      });
}

function cloneVerifiedValue(
  value: SqliteAcceptedHistoryVerifiedValue,
): SqliteAcceptedHistoryVerifiedValue {
  if (value.kind === "durable-object") {
    return Object.freeze({
      kind: value.kind,
      object: cloneDurableCanonicalObject(value.object),
    });
  }
  const object = value.object;
  return Object.freeze({
    kind: value.kind,
    object: Object.freeze({
      revision: 1 as const,
      kind: object.kind,
      objectId: object.objectId,
      roots: Object.freeze([...object.roots]),
      bytes: new Uint8Array(object.bytes),
    }),
  });
}

function cacheEntryBytes(value: CacheEntry): number {
  // The cache owns the canonical bytes and a decoded value that usually holds its own
  // detached byte array; an admitted object's entry shares one, so this over-reserves for it.
  // Count both allocations against the fixed bound.
  return (value.bytes.byteLength + (value.referencedBytes ?? 0)) * 2;
}

function requireIdentity(input: {
  readonly sessionId: string;
  readonly walEpoch: string;
  readonly mode: AcceptedHistoryMode;
}): void {
  requireText(input.sessionId, "session id");
  requireText(input.walEpoch, "WAL epoch");
  if (input.mode !== "offline" && input.mode !== "serving") {
    throw new TypeError("accepted history mode is invalid");
  }
}

function requiredCodec(value: unknown): SqliteAcceptedHistoryObjectCodec {
  if (
    typeof value !== "string" ||
    !SQLITE_ACCEPTED_HISTORY_OBJECT_CODECS.includes(value as SqliteAcceptedHistoryObjectCodec)
  ) {
    throw new SqliteAcceptedHistoryIntegrityError(
      "accepted history canonical object codec is unsupported",
    );
  }
  return value as SqliteAcceptedHistoryObjectCodec;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${field} must be non-empty text`);
  }
  return value;
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new SqliteAcceptedHistoryIntegrityError(`${field} is invalid`);
  }
  return value;
}

function requireBytes(value: unknown, field: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new TypeError(`${field} must be Uint8Array`);
  }
  return value;
}

function blobBytes(value: unknown, field: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new SqliteAcceptedHistoryIntegrityError(`${field} is not a SQLite BLOB`);
  }
  return value;
}

function requiredNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new SqliteAcceptedHistoryIntegrityError(`${field} is invalid`);
  }
  return value;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  // An indexed loop: `every` calls its callback once per byte.
  for (let index = 0; index < left.byteLength; index += 1)
    if (left[index] !== right[index]) return false;
  return true;
}
