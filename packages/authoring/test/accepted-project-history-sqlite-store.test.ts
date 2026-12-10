import { DatabaseSync } from "node:sqlite";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AcceptedHistoryDatabase, AcceptedHistoryOpenMode } from "@karst/os";
import { nodeAcceptedHistoryDatabase } from "@karst/os/node";
import { BrowserAcceptedHistoryBusyError } from "@karst/os/browser-sqlite";
import { nodeBackedBrowserHistoryDatabase } from "@karst/os/testing";

import { hashCanonicalId } from "@karst/crypto";
import {
  acceptedProjectCorrespondence,
  authoredSiteRoster,
  programAuthoredSiteRosterV1,
  decodeAcceptedProjectCorrespondence,
  decodeAuthoredSiteRosterIndexV1,
  decodeAuthoredSiteRosterPartV1,
  decodeSourceAuthoredSiteRosterV1,
  encodeAcceptedProjectCorrespondence,
  encodeAuthoredSiteRosterIndexV1,
  authoredSiteRosterTreeV1,
  partTreeObjectsV1,
} from "@karst/atlas";

const decodedEntries = vi.hoisted(() => new Map<number, ReturnType<typeof fakeDecodedEntry>>());
const decodeEntryCalls = vi.hoisted(() => vi.fn());

// Pass-through spy: count full decodes of retained correspondence certificates.
vi.mock("@karst/atlas", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/atlas")>();
  return {
    ...actual,
    decodeAcceptedProjectCorrespondence: vi.fn(actual.decodeAcceptedProjectCorrespondence),
  };
});

// Pass-through spy: count catalog record hashes.
vi.mock("@karst/nf-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@karst/nf-core")>();
  return { ...actual, catalogRecordDigestOfTextV1: vi.fn(actual.catalogRecordDigestOfTextV1) };
});

vi.mock("../src/accepted-project-history/codec.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/accepted-project-history/codec.js")>();
  return {
    ...actual,
    decodeFinalAcceptedHistoryWalEntryV3(bytes: Uint8Array) {
      decodeEntryCalls(bytes);
      const value = decodedEntries.get(bytes[0]!);
      if (value === undefined) throw new TypeError("unknown test WAL entry");
      return value;
    },
  };
});

import {
  createAcceptedProjectCheckpointDescriptorV2,
  decodeAcceptedHistorySchema,
  decodeAcceptedProjectCheckpointDescriptorV2,
  encodeAcceptedHistorySchema,
  encodeAcceptedProjectCheckpointDescriptorV2,
} from "../src/accepted-project-history/codec.js";
import {
  SqliteAcceptedHistoryIndeterminateCommitError,
  SqliteAcceptedHistoryIntegrityError,
  SqliteAcceptedHistoryPendingDeliveryError,
  SqliteAcceptedHistoryStaleBasisError,
  SqliteAcceptedHistoryStore,
  sqliteAcceptedHistoryObject,
  sqliteAcceptedHistoryDurableObject,
  issuedSqliteAcceptedHistoryObjectPositions,
  type SqliteAcceptedHistoryCommitInput,
  type SqliteAcceptedHistoryCurrentBasis,
  type SqliteAcceptedHistoryObjectInput,
} from "../src/accepted-project-history/sqlite-store.js";
import { createAcceptedProjectHistory } from "../src/accepted-project-history/history.js";
import {
  openAcceptedProjectHistoryReadOnlyInternal,
  checkpointBrowserAcceptedHistoryWalInternal,
} from "../src/accepted-project-history/read-only-internal.js";
import {
  HistoryMetadataError,
  HistoryRefAmbiguousError,
} from "../src/accepted-project-history/annotations.js";
import { REVISION_ORIGINS_V1, type RevisionOriginV1 } from "../src/project-history-metadata.js";
import {
  admitDurableCanonicalObject,
  admitDurableCanonicalObjectForStaging,
  createAcceptedHistoryObject,
  decodeRetainedAcceptedProjectCorrespondence,
  encodeAcceptedHistoryObject,
  decodeRetainedAuthoredSiteRoster,
  DurableObjectIntegrityError,
  encodeDurableProgramObject,
  stageVerifiedArtifactPiece,
} from "../src/accepted-project-history/objects.js";
import { encodeProjectAnalysisValueV1 } from "../src/project-analysis-snapshot.js";
import type { AcceptedProjectRevisionSelectorV2 } from "../src/project-revision-values.js";
import {
  catalogRecordDigestOfTextV1,
  catalogRecordTextV1,
  type CatalogRecordRowV1,
} from "@karst/nf-core";

type FaultPoint =
  | "before-begin"
  | "after-begin"
  | "after-object-inserts"
  | "before-commit"
  | "at-commit"
  | "after-commit";

const roots: string[] = [];
/** Revision ids a test fixes by sequence, in place of the generated ones. */
const revisionIds = new Map<number, `apr2_b3:${string}`>();

afterEach(() => {
  decodedEntries.clear();
  revisionIds.clear();
  decodeEntryCalls.mockClear();
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true });
});

const hex = (value: number): string => value.toString(16).padStart(2, "0").repeat(16);
const named = <P extends string>(prefix: P, value: number): `${P}${string}` =>
  `${prefix}${hex(value)}`;

function fakeDecodedEntry(
  sequence: number,
  deliveryIntentId?: string,
  retentionRootId = named("aho1_b3:", 91),
) {
  const endpoint = (value: number) =>
    Object.freeze({
      acceptedRevisionId: revisionIds.get(value) ?? named("apr2_b3:", 20 + value),
      sourceManifestId: named("sm1_b3:", 70 + value),
      projectAssetManifestId: named("pam1_b3:", 75 + value),
      normalizedProjectRevisionId: named("npr2_b3:", 40 + value),
      head: Object.freeze({
        sessionId: "sqlite-history",
        walEpoch: "epoch",
        seq: value,
        projectId: named("npr2_b3:", 40 + value),
      }),
    });
  const acceptedEndpoint = endpoint(sequence);
  return Object.freeze({
    kind: "final-accept" as const,
    revision: 2 as const,
    entryId: named("scw3_b3:", 10 + sequence),
    acceptedRevision: Object.freeze({
      acceptedRevisionId: acceptedEndpoint.acceptedRevisionId,
      acceptedRecordId: named("aprr3_b3:", 30 + sequence),
      head: acceptedEndpoint.head,
      sourceManifestId: acceptedEndpoint.sourceManifestId,
      projectAssetManifestId: acceptedEndpoint.projectAssetManifestId,
      normalizedProjectRevisionId: acceptedEndpoint.normalizedProjectRevisionId,
      ...(deliveryIntentId === undefined ? {} : { deliveryIntentId }),
    }),
    transition:
      sequence === 0
        ? Object.freeze({ kind: "opening" as const, from: null })
        : Object.freeze({
            kind: "successor" as const,
            from: endpoint(sequence - 1),
          }),
    assessment: Object.freeze({
      assessmentId: named("aa2_b3:", 50 + sequence),
      occurrence: Object.freeze({
        requestId: named("paor2_b3:", 60 + sequence),
      }),
    }),
    ...(deliveryIntentId === undefined
      ? {}
      : { deliveryIntent: Object.freeze({ intentId: deliveryIntentId }) }),
    recordObjectId: retentionRootId,
  });
}

function temporaryRoot(): string {
  const parent = mkdtempSync(join(tmpdir(), "karst-history-sqlite-"));
  roots.push(parent);
  return join(parent, "history");
}

function store(
  root = temporaryRoot(),
  fault?: (point: FaultPoint) => void,
  mode: "offline" | "serving" = "offline",
): SqliteAcceptedHistoryStore {
  const identity = {
    sessionId: "sqlite-history",
    walEpoch: "epoch",
    mode,
  };
  return fault === undefined
    ? SqliteAcceptedHistoryStore.create(root, identity)
    : SqliteAcceptedHistoryStore.createForTest(root, identity, fault);
}

function commitInput(
  sequence: number,
  expectedCurrent: SqliteAcceptedHistoryCurrentBasis | null,
  input: {
    readonly entryBytes?: Uint8Array;
    readonly objectBytes?: Uint8Array;
    readonly deliveryIntentId?: string;
    readonly origin?: RevisionOriginV1;
  } = {},
): SqliteAcceptedHistoryCommitInput {
  const canonicalObject = sqliteAcceptedHistoryObject({
    kind: "source",
    roots: [],
    bytes: Uint8Array.of(1, 2, 3),
  });
  const entry = fakeDecodedEntry(sequence, input.deliveryIntentId, canonicalObject.objectId);
  const entryBytes = input.entryBytes ?? Uint8Array.of(100 + sequence);
  decodedEntries.set(entryBytes[0]!, entry);
  return {
    expectedCurrent,
    entry: {
      sequence,
      entryId: entry.entryId,
      acceptedRevisionId: entry.acceptedRevision.acceptedRevisionId,
      acceptedRecordId: entry.acceptedRevision.acceptedRecordId,
      occurrenceRequestId: entry.assessment.occurrence.requestId,
      assessmentId: entry.assessment.assessmentId,
      headSessionId: entry.acceptedRevision.head.sessionId,
      headWalEpoch: entry.acceptedRevision.head.walEpoch,
      headSequence: sequence,
      headProjectId: entry.acceptedRevision.head.projectId,
      entryBytes,
    },
    objects: [
      input.objectBytes === undefined
        ? canonicalObject
        : { ...canonicalObject, bytes: input.objectBytes },
    ],
    origin: input.origin ?? (sequence === 0 ? "opening" : "agent"),
  };
}

function basisOf(
  value: ReturnType<SqliteAcceptedHistoryStore["readCurrentSnapshot"]>,
): SqliteAcceptedHistoryCurrentBasis {
  if (value === null) throw new Error("expected current accepted entry");
  return {
    sequence: value.sequence,
    entryId: value.entry.entryId,
    acceptedRevisionId: value.entry.acceptedRevision.acceptedRevisionId,
    acceptedRecordId: value.entry.acceptedRevision.acceptedRecordId,
  };
}

describe("SQLite accepted-history store", () => {
  it("accepts only the combined authored-sites schema codec", () => {
    const current = encodeAcceptedHistorySchema({
      revision: 6,
      history: "source-complete-incremental-basis+authored-sites/6",
      mode: "offline",
      nativeFilesystem: true,
    });
    expect(decodeAcceptedHistorySchema(current)).toEqual({
      revision: 6,
      history: "source-complete-incremental-basis+authored-sites/6",
      mode: "offline",
      nativeFilesystem: true,
    });
    const domain = new TextEncoder().encode("accepted-history-schema-selection-v6");
    const old = Uint8Array.from(current);
    const offset = old.findIndex((_, index) =>
      domain.every((byte, inner) => old[index + inner] === byte),
    );
    expect(offset).toBeGreaterThanOrEqual(0);
    old[offset + domain.length - 1] = "5".charCodeAt(0);
    expect(() => decodeAcceptedHistorySchema(old)).toThrow(/unsupported/);
    // The history tag follows the domain and its codec revision; tag 5 names the retired
    // `source-complete-incremental-basis+authored-sites/5`.
    const tag = offset + domain.length + 1;
    expect(current[tag]).toBe(6);
    const olderHistory = Uint8Array.from(current);
    olderHistory[tag] = 5;
    expect(() => decodeAcceptedHistorySchema(olderHistory)).toThrow(/unsupported/);
  });

  it("owns producer-created accepted-object bytes", () => {
    const inputBytes = Uint8Array.of(1, 2, 3);
    const object = sqliteAcceptedHistoryObject({
      kind: "source",
      roots: [],
      bytes: inputBytes,
    });
    const expected = Uint8Array.from(object.bytes);

    inputBytes.fill(7);
    object.bytes.fill(9);

    expect(object.bytes).toEqual(expected);
  });

  it("stores one body behind closure references and verifies it after restart", () => {
    const root = temporaryRoot();
    const value = store(root);
    const bytes = new TextEncoder().encode("one immutable publication piece".repeat(4_000));
    const piece = admitDurableCanonicalObjectForStaging({
      family: "artifact-piece",
      id: hashCanonicalId("b3:", bytes),
      bytes,
    });
    const opening = commitInput(0, null);
    const first = sqliteAcceptedHistoryObject({ kind: "artifact", roots: [], bytes }, piece);
    const second = sqliteAcceptedHistoryObject(
      { kind: "artifact", roots: [first.objectId], bytes },
      piece,
    );
    expect(first.codec).toBe("accepted-history-reference/2");
    expect(first.bytes.byteLength).toBeLessThan(200);
    value.commitAcceptance({
      ...opening,
      objects: [...opening.objects, first, second, sqliteAcceptedHistoryDurableObject(piece)],
    });
    value.close();
    const inspection = new DatabaseSync(join(root, "history.sqlite"));
    // The one body is a compressed row; the references are small rows.
    expect(
      inspection
        .prepare(
          "SELECT COUNT(*) AS count FROM canonical_objects WHERE codec = 'artifact-piece+zstd/1'",
        )
        .get(),
    ).toMatchObject({ count: 1 });
    const { largest } = inspection
      .prepare("SELECT MAX(length(bytes)) AS largest FROM canonical_objects")
      .get() as { largest: number };
    expect(largest).toBeLessThan(bytes.byteLength / 10);
    inspection.close();
    const reopened = SqliteAcceptedHistoryStore.open(root);
    for (const reference of [first, second]) {
      const loaded = reopened.readVerifiedObject({
        namespace: reference.namespace,
        objectId: reference.objectId,
        codec: "accepted-history-object/1",
      });
      expect(loaded).toMatchObject({
        kind: "accepted-history-object",
        object: {
          objectId: reference.objectId,
          kind: "artifact",
          bytes,
        },
      });
    }
    reopened.close();
    // A load resolves the reference under its stored id without admitting the piece.
    const trusting = SqliteAcceptedHistoryStore.open(root);
    expect(trusting.readStoredHistoryObject(second.objectId)).toMatchObject({
      objectId: second.objectId,
      kind: "artifact",
      roots: [first.objectId],
      bytes,
    });
    trusting.close();
    const tamper = new DatabaseSync(join(root, "history.sqlite"));
    tamper.prepare("DELETE FROM canonical_objects WHERE namespace = 'artifact-piece'").run();
    tamper.close();
    const missing = SqliteAcceptedHistoryStore.open(root);
    expect(() =>
      missing.readVerifiedObject({
        namespace: first.namespace,
        objectId: first.objectId,
        codec: "accepted-history-object/1",
      }),
    ).toThrow(DurableObjectIntegrityError);
    expect(() => missing.readStoredHistoryObject(first.objectId)).toThrow(
      DurableObjectIntegrityError,
    );
    missing.close();
  });

  it("rolls back a reference and its piece together and refuses a substituted reference", () => {
    const root = temporaryRoot();
    const value = store(root, (point) => {
      if (point === "after-object-inserts") throw new Error("cut after pieces");
    });
    const bytes = Uint8Array.of(11, 19, 23);
    const piece = admitDurableCanonicalObjectForStaging({
      family: "artifact-piece",
      id: hashCanonicalId("b3:", bytes),
      bytes,
    });
    const reference = sqliteAcceptedHistoryObject({ kind: "artifact", roots: [], bytes }, piece);
    const opening = commitInput(0, null);
    const objects = [...opening.objects, reference, sqliteAcceptedHistoryDurableObject(piece)];
    expect(() => value.commitAcceptance({ ...opening, objects })).toThrow("cut after pieces");
    expect(value.readObject(reference)).toBeNull();
    expect(value.readObject({ namespace: piece.family, objectId: piece.id })).toBeNull();
    expect(value.readCurrentSnapshot()).toBeNull();
    value.close();
    const reopened = SqliteAcceptedHistoryStore.open(root);
    const descriptor = JSON.parse(new TextDecoder().decode(reference.bytes));
    descriptor[1] = "source";
    expect(() =>
      reopened.commitAcceptance({
        ...opening,
        objects: [
          ...opening.objects,
          { ...reference, bytes: new TextEncoder().encode(JSON.stringify(descriptor)) },
          sqliteAcceptedHistoryDurableObject(piece),
        ],
      }),
    ).toThrow("reference identity differs");
    expect(reopened.readCurrentSnapshot()).toBeNull();
    // A self-consistent reference whose kind belongs to another family than the admitted target.
    const misfiled = sqliteAcceptedHistoryObject({ kind: "style-object", roots: [], bytes }, piece);
    // A copy is supplied input, not this process's own row, so commit verifies it.
    expect(() =>
      reopened.commitAcceptance({
        ...opening,
        objects: [...opening.objects, { ...misfiled }, sqliteAcceptedHistoryDurableObject(piece)],
      }),
    ).toThrow("reference identity differs");
    reopened.close();
  });

  it("derives an artifact reference's id from its piece id and refuses a changed piece or reference on a verified read", () => {
    const root = temporaryRoot();
    const value = store(root);
    const encoder = new TextEncoder();
    const bytes = encoder.encode("artifact piece one");
    const other = encoder.encode("artifact piece two");
    const admit = (payload: Uint8Array) =>
      admitDurableCanonicalObjectForStaging({
        family: "artifact-piece",
        id: hashCanonicalId("b3:", payload),
        bytes: payload,
      });
    const piece = admit(bytes);
    const otherPiece = admit(other);
    const reference = sqliteAcceptedHistoryObject({ kind: "artifact", roots: [], bytes }, piece);
    const otherReference = sqliteAcceptedHistoryObject(
      { kind: "artifact", roots: [], bytes: other },
      otherPiece,
    );
    // The id is the artifact rule's, computed from the piece id; the envelope is not hashed.
    expect(reference.objectId).toBe(
      createAcceptedHistoryObject({ kind: "artifact", roots: [], bytes }).objectId,
    );
    expect(reference.objectId).not.toBe(
      hashCanonicalId(
        "aho1_b3:",
        encodeAcceptedHistoryObject({ kind: "artifact", roots: [], bytes }),
      ),
    );
    const opening = commitInput(0, null);
    value.commitAcceptance({
      ...opening,
      objects: [
        ...opening.objects,
        reference,
        otherReference,
        sqliteAcceptedHistoryDurableObject(piece),
        sqliteAcceptedHistoryDurableObject(otherPiece),
      ],
    });
    value.close();
    const read = () => {
      const reopened = SqliteAcceptedHistoryStore.open(root);
      try {
        return reopened.readVerifiedObject({
          namespace: "accepted-history-object",
          objectId: reference.objectId,
          codec: "accepted-history-object/1",
        });
      } finally {
        reopened.close();
      }
    };
    // After a restart the same rule names the same object.
    expect(read()).toMatchObject({
      kind: "accepted-history-object",
      object: { objectId: reference.objectId, kind: "artifact", roots: [], bytes },
    });
    const update = (namespace: string, objectId: string, row: Uint8Array) => {
      const database = new DatabaseSync(join(root, "history.sqlite"));
      database
        .prepare("UPDATE canonical_objects SET bytes = ? WHERE namespace = ? AND object_id = ?")
        .run(row, namespace, objectId);
      database.close();
    };
    const descriptor = JSON.parse(new TextDecoder().decode(reference.bytes));
    const rewritten = (index: number, field: unknown) =>
      encoder.encode(
        JSON.stringify(descriptor.map((x: unknown, i: number) => (i === index ? field : x))),
      );
    // The reference names another stored piece of the same length.
    update("accepted-history-object", reference.objectId, rewritten(4, otherPiece.id));
    expect(read).toThrow("reference identity differs");
    // The reference names a root its id does not bind.
    update("accepted-history-object", reference.objectId, rewritten(2, [otherReference.objectId]));
    expect(read).toThrow("reference identity differs");
    update("accepted-history-object", reference.objectId, reference.bytes);
    expect(read()).toMatchObject({ object: { bytes } });
    // The piece's bytes change at the same length: they no longer hash to the piece id.
    update("artifact-piece", piece.id, other);
    let refusal: unknown;
    try {
      read();
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(DurableObjectIntegrityError);
    expect(refusal).toMatchObject({ code: "KST_HISTORY_INTEGRITY_FAILED", objectId: piece.id });
  });

  it("fully verifies copied accepted-object carriers", () => {
    const value = store();
    const opening = commitInput(0, null);
    expect(() =>
      value.commitAcceptance({
        ...opening,
        objects: [
          {
            ...opening.objects[0]!,
            bytes: Uint8Array.of(9),
          },
        ],
      }),
    ).toThrow(SqliteAcceptedHistoryIntegrityError);
    expect(value.readCurrentSnapshot()).toBeNull();
    value.close();
  });

  it("encodes equivalent analysis records canonically", () => {
    expect(encodeProjectAnalysisValueV1({ z: 1, a: { y: 2, b: 3 } })).toEqual(
      encodeProjectAnalysisValueV1({ a: { b: 3, y: 2 }, z: 1 }),
    );
  });

  it.each(["-journal", "-wal", "-shm"] as const)(
    "refuses canonical creation beside an orphan browser %s without touching it",
    (suffix) => {
      const root = temporaryRoot();
      const path = join(root, "history.sqlite");
      const bytes = Uint8Array.of(7, 11, 13);
      const files = new Map([[`${path}${suffix}`, bytes]]);
      const open = vi.fn(() => {
        throw new Error("orphan pool must not open SQLite");
      });
      const database = {
        kind: "opfs-sahpool" as const,
        hasFiles: () => files.size !== 0,
        hasFile: (file: string) => files.has(file),
        readFileHead: (file: string, length: number) => {
          const bytes = files.get(file)!;
          return bytes.byteLength < length ? undefined : bytes.slice(0, length);
        },
        open,
      };
      expect(() =>
        SqliteAcceptedHistoryStore.create(
          root,
          {
            sessionId: "sqlite-history",
            walEpoch: "epoch",
            mode: "offline",
          },
          database,
        ),
      ).toThrow("accepted history already exists");
      expect(open).not.toHaveBeenCalled();
      expect([...files]).toEqual([[`${path}${suffix}`, bytes]]);
      expect(existsSync(path)).toBe(false);
    },
  );

  it("creates the exact marked schema and reopens with selected configuration", () => {
    const root = temporaryRoot();
    const created = store(root);
    expect(created.readCurrentSnapshot()).toBeNull();
    created.close();

    const header = readFileSync(join(root, "history.sqlite"));
    expect(header.subarray(0, 16).toString()).toBe("SQLite format 3\0");
    expect(header.readUInt32BE(60)).toBe(14);
    expect(header.readUInt32BE(68)).toBe(0x54524831);

    const reopened = SqliteAcceptedHistoryStore.open(root, {
      sessionId: "sqlite-history",
      walEpoch: "epoch",
      mode: "offline",
    });
    const inspection = new DatabaseSync(join(root, "history.sqlite"));
    expect(inspection.prepare("PRAGMA journal_mode").get()).toMatchObject({
      journal_mode: "wal",
    });
    expect(inspection.prepare("PRAGMA user_version").get()).toMatchObject({
      user_version: 14,
    });
    expect(
      inspection
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all()
        .map((row) => row.name),
    ).toEqual([
      "accepted_entries",
      "analysis_snapshots",
      "canonical_objects",
      "catalog_records",
      "delivery_acknowledgements",
      "dependency_derivations",
      "history_control",
      "history_milestones",
      "history_operation_receipts",
      "logical_archives",
      "revision_annotations",
      "revision_initial_annotations",
      "store_meta",
    ]);
    inspection.close();
    reopened.close();

    const beforeWrongIdentity = readFileSync(join(root, "history.sqlite"));
    expect(() =>
      SqliteAcceptedHistoryStore.open(root, {
        sessionId: "wrong-history",
        walEpoch: "epoch",
        mode: "offline",
      }),
    ).toThrow(SqliteAcceptedHistoryIntegrityError);
    expect(readFileSync(join(root, "history.sqlite"))).toEqual(beforeWrongIdentity);
    const discovered = SqliteAcceptedHistoryStore.open(root);
    expect(discovered.identity).toMatchObject({
      sessionId: "sqlite-history",
      walEpoch: "epoch",
    });
    expect(discovered.readCurrentSnapshot()).toBeNull();
    discovered.close();
  });

  it("refuses entries whose lineage or delivery intent differs from store metadata", () => {
    const offline = store();
    expect(() =>
      offline.commitAcceptance(commitInput(0, null, { deliveryIntentId: named("pdi4_b3:", 90) })),
    ).toThrow("delivery intent differs from history mode");
    expect(offline.readCurrentSnapshot()).toBeNull();
    offline.close();

    const serving = store(temporaryRoot(), undefined, "serving");
    expect(() => serving.commitAcceptance(commitInput(0, null))).toThrow(
      "delivery intent differs from history mode",
    );
    expect(serving.readCurrentSnapshot()).toBeNull();
    serving.close();

    const root = temporaryRoot();
    const writable = store(root);
    writable.commitAcceptance(commitInput(0, null));
    writable.close();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database
      .prepare("UPDATE store_meta SET session_id = ? WHERE singleton = 1")
      .run("foreign-history");
    database.close();
    const reopened = SqliteAcceptedHistoryStore.open(root);
    expect(() => reopened.readCurrentSnapshot()).toThrow(
      "accepted entry belongs to another history",
    );
    reopened.close();
  });

  it("rejects every unselected schema member including triggers", () => {
    const root = temporaryRoot();
    store(root).close();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database.exec(`CREATE TRIGGER rogue_meta AFTER INSERT ON accepted_entries
      BEGIN UPDATE store_meta SET current_sequence = NULL WHERE singleton = 1; END`);
    database.close();
    expect(() => SqliteAcceptedHistoryStore.open(root)).toThrow(
      SqliteAcceptedHistoryIntegrityError,
    );
  });

  it("rolls back every member before commit and refuses same identity with different bytes", () => {
    let cut = true;
    const root = temporaryRoot();
    let value = store(root, (point) => {
      if (cut && point === "before-commit") throw new Error("precommit cut");
    });
    const opening = commitInput(0, null);
    expect(() => value.commitAcceptance(opening)).toThrow("precommit cut");
    expect(value.readCurrentSnapshot()).toBeNull();
    expect(
      value.readObject({
        namespace: "accepted-history-object",
        objectId: opening.objects[0]!.objectId,
      }),
    ).toBeNull();

    cut = false;
    const accepted = value.commitAcceptance(opening);
    value.close();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database
      .prepare(
        `UPDATE canonical_objects SET bytes = ?
        WHERE namespace = ? AND object_id = ?`,
      )
      .run(Uint8Array.of(9), opening.objects[0]!.namespace, opening.objects[0]!.objectId);
    database.close();
    value = SqliteAcceptedHistoryStore.open(root);
    const successor = commitInput(1, basisOf(accepted));
    // The insert finds the row present, so the COMMIT reads it and the bytes diverge.
    const objectsRead = value.workSnapshot().objectsRead;
    let thrown: unknown;
    try {
      value.commitAcceptance(successor);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(SqliteAcceptedHistoryIntegrityError);
    expect(thrown).toMatchObject({
      reason: "divergent",
      message: expect.stringContaining("canonical object identity resolves to different bytes"),
    });
    expect(value.workSnapshot().objectsRead).toBe(objectsRead + 1);
    expect(value.readCurrentSnapshot()?.sequence).toBe(0);
    value.close();
  });

  it("keeps a committed row in its verified cache, unchanged by its caller's later writes", () => {
    // The cache keeps each committed row's bytes without a copy: a carrier's private bytes, or the
    // copy the store made of any other row, issued (`[0]`) or not. A caller that writes its array
    // after the COMMIT reaches neither.
    for (const issued of [[], [0]]) {
      const value = store();
      const opening = commitInput(0, null);
      const carrier = opening.objects[0]!;
      const bytes = Uint8Array.from(carrier.bytes);
      const plain = {
        namespace: carrier.namespace,
        objectId: carrier.objectId,
        codec: carrier.codec,
        bytes,
      };
      const accepted = value.commitAcceptance({ ...opening, objects: [plain] }, issued);
      bytes.fill(9);
      // A successor naming the row with its committed bytes takes it from the cache, without a
      // read: had the cache kept the caller's array, it would compare different and refuse.
      const before = value.workSnapshot();
      expect(
        value.commitAcceptance(commitInput(1, basisOf(accepted))).sequence,
        `issued [${issued.join()}]`,
      ).toBe(1);
      expect(value.workSnapshot().objectsRead).toBe(before.objectsRead);
      expect(value.workSnapshot().objectsReused).toBeGreaterThan(before.objectsReused);
      value.close();
    }
  });

  it("counts a reference row's target in its verified cache entry, from its carrier or its bytes", () => {
    // A carrier gives the target's length; a plain row with the same bytes gives it from the
    // reference JSON. Both entries count the row and its target twice.
    const body = new TextEncoder().encode("one referenced body".repeat(100));
    const piece = admitDurableCanonicalObjectForStaging({
      family: "artifact-piece",
      id: hashCanonicalId("b3:", body),
      bytes: body,
    });
    const reference = sqliteAcceptedHistoryObject(
      { kind: "artifact", roots: [], bytes: body },
      piece,
    );
    const cached = (row: SqliteAcceptedHistoryObjectInput) => {
      const value = store();
      const opening = commitInput(0, null);
      value.commitAcceptance({ ...opening, objects: [...opening.objects] });
      const before = value.workSnapshot().verifiedCacheBytes;
      value.close();
      const other = store();
      other.commitAcceptance({
        ...opening,
        objects: [...opening.objects, row, sqliteAcceptedHistoryDurableObject(piece)],
      });
      const after = other.workSnapshot().verifiedCacheBytes;
      other.close();
      return after - before;
    };
    const expected = (reference.bytes.byteLength + body.byteLength) * 2;
    expect(cached(reference)).toBeGreaterThanOrEqual(expected);
    expect(
      cached({
        namespace: reference.namespace,
        objectId: reference.objectId,
        codec: reference.codec,
        bytes: reference.bytes,
      }),
    ).toBe(cached(reference));
  });

  it("commits one closed publication and serves every logical lookup from its index", () => {
    const value = store();
    const opening = commitInput(0, null);
    const accepted = value.commitAcceptance(opening);
    const selector = accepted.entry.acceptedRevision;

    expect(
      value.readEntryBySelector({
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      })?.entry.entryId,
    ).toBe(accepted.entry.entryId);
    expect(value.readEntryById(accepted.entry.entryId)?.entry.entryId).toBe(accepted.entry.entryId);
    expect(
      value.readEntryByOccurrenceRequest(opening.entry.occurrenceRequestId)?.entry.entryId,
    ).toBe(accepted.entry.entryId);
    expect(value.readEntriesByAssessment(opening.entry.assessmentId)).toHaveLength(1);
    expect(value.readEntryByHead(selector.head)?.entry.entryId).toBe(accepted.entry.entryId);

    const detached = value.readObject({
      namespace: "accepted-history-object",
      objectId: opening.objects[0]!.objectId,
    });
    expect(detached?.bytes).toEqual(opening.objects[0]!.bytes);
    const independent = value.readObject({
      namespace: "accepted-history-object",
      objectId: opening.objects[0]!.objectId,
    });
    detached!.bytes.fill(99);
    expect(independent?.bytes).toEqual(opening.objects[0]!.bytes);
    independent!.bytes.fill(77);
    expect(
      value.readObject({
        namespace: "accepted-history-object",
        objectId: opening.objects[0]!.objectId,
      })?.bytes,
    ).toEqual(opening.objects[0]!.bytes);
    value.close();
  });

  it("retains one verified accepted entry while acknowledgements remain fresh", () => {
    const root = temporaryRoot();
    const value = store(root, undefined, "serving");
    const intentId = named("pdi4_b3:", 90);
    const opening = commitInput(0, null, { deliveryIntentId: intentId });
    const accepted = value.commitAcceptance(opening);
    const decodeCountAfterCommit = decodeEntryCalls.mock.calls.length;
    expect(decodeCountAfterCommit).toBe(1);

    accepted.entryBytes[0] = 255;
    const selector = {
      acceptedRevisionId: opening.entry.acceptedRevisionId,
      acceptedRecordId: opening.entry.acceptedRecordId,
    };
    expect(value.readCurrentSnapshot()?.entryBytes).toEqual(opening.entry.entryBytes);
    expect(value.readEntryBySelector(selector)?.entry.entryId).toBe(opening.entry.entryId);
    expect(value.readEntryByHead(accepted.entry.acceptedRevision.head)?.entry.entryId).toBe(
      opening.entry.entryId,
    );
    expect(decodeEntryCalls).toHaveBeenCalledTimes(decodeCountAfterCommit);
    expect(value.workSnapshot()).toMatchObject({
      entriesRead: 3,
      entriesDecoded: 0,
    });

    value.acknowledgeDelivery({
      ...selector,
      deliveryIntentId: intentId,
    });
    expect(value.readCurrentSnapshot()?.deliveryAcknowledgement).toEqual({
      ...selector,
      deliveryIntentId: intentId,
    });
    expect(decodeEntryCalls).toHaveBeenCalledTimes(decodeCountAfterCommit);
    value.close();

    const reopened = SqliteAcceptedHistoryStore.open(root);
    expect(reopened.readCurrentSnapshot()?.entry.entryId).toBe(opening.entry.entryId);
    expect(decodeEntryCalls).toHaveBeenCalledTimes(decodeCountAfterCommit + 1);
    expect(reopened.workSnapshot().entriesDecoded).toBe(1);
    expect(reopened.readCurrentSnapshot()?.deliveryAcknowledgement?.deliveryIntentId).toBe(
      intentId,
    );
    expect(decodeEntryCalls).toHaveBeenCalledTimes(decodeCountAfterCommit + 1);
    reopened.close();
  });

  it("verifies corrupted accepted-entry bytes after reopen", () => {
    const root = temporaryRoot();
    const value = store(root);
    value.commitAcceptance(commitInput(0, null));
    value.close();

    const database = new DatabaseSync(join(root, "history.sqlite"));
    database
      .prepare("UPDATE accepted_entries SET entry_bytes = ? WHERE sequence = 0")
      .run(Uint8Array.of(255));
    database.close();

    const reopened = SqliteAcceptedHistoryStore.open(root);
    expect(() => reopened.readCurrentSnapshot()).toThrow("unknown test WAL entry");
    reopened.close();
  });

  it("shares one bounded cache across physical values and decoded views", () => {
    const value = store();
    value.commitAcceptance(commitInput(0, null));
    let largeViewEvicted = false;
    expect(
      value.retainVerifiedDecodedView({
        key: "large-view",
        bytes: 64 * 1024 * 1024,
        evict: () => {
          largeViewEvicted = true;
        },
      }),
    ).toBe(true);
    expect(value.workSnapshot().verifiedCacheBytes).toBe(64 * 1024 * 1024);

    expect(
      value.retainVerifiedDecodedView({
        key: "next-view",
        bytes: 1,
        evict: () => {},
      }),
    ).toBe(true);
    expect(largeViewEvicted).toBe(true);
    expect(value.workSnapshot().verifiedCacheBytes).toBe(1);
    value.close();
  });

  it("reuses resident immutable values and reads no unchanged object on a successor", () => {
    const value = store();
    const opening = commitInput(0, null);
    const accepted = value.commitAcceptance(opening);
    const decoded = value.readVerifiedObject({
      namespace: "accepted-history-object",
      objectId: opening.objects[0]!.objectId,
      codec: "accepted-history-object/1",
    });
    expect(decoded?.kind).toBe("accepted-history-object");
    expect(decoded?.object.bytes).toEqual(Uint8Array.of(1, 2, 3));
    const before = value.workSnapshot();
    const successor = commitInput(1, basisOf(accepted));
    value.commitAcceptance(successor);
    const after = value.workSnapshot();
    expect(after.objectsRead - before.objectsRead).toBe(0);
    expect(after.objectsWritten - before.objectsWritten).toBe(0);
    expect(after.objectsReused - before.objectsReused).toBe(2);
    expect(after.verifiedCacheBytes).toBe(
      opening.objects[0]!.bytes.byteLength * 2 +
        opening.entry.entryBytes.byteLength * 2 +
        successor.entry.entryBytes.byteLength * 2,
    );
    expect(
      value
        .readTransitionInterval({
          sessionId: "sqlite-history",
          walEpoch: "epoch",
          afterSequence: 0,
          throughSequence: 1,
        })
        .map((row) => row.sequence),
    ).toEqual([1]);
    value.close();
  });

  it("compares admitted bytes only with a resident verified copy, never reading storage", () => {
    const root = temporaryRoot();
    const value = store(root);
    const roster = (seq: number) =>
      admitDurableCanonicalObjectForStaging(
        encodeDurableProgramObject({
          family: "authored-site-roster",
          value: authoredSiteRoster({
            revision: 1,
            head: {
              sessionId: "session",
              walEpoch: "epoch",
              seq,
              projectId: hashCanonicalId("npr2_b3:", new Uint8Array([seq])) as never,
            },
            rows: [],
          }),
        }),
      );
    const [stored, other] = [1, 2].map(roster);
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database
      .prepare(
        `INSERT INTO canonical_objects (namespace, object_id, codec, bytes) VALUES (?, ?, ?, ?)`,
      )
      .run(stored!.family, stored!.id, `${stored!.family}/1`, stored!.bytes);
    database.close();
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => undefined,
      mark: () => undefined,
    };
    try {
      // A stored id without a resident copy is left to the acceptance transaction.
      expect(value.compareResidentDurableObject(stored!)).toBeUndefined();
      expect(value.workSnapshot().objectsRead).toBe(0);
      // A verified read makes it resident; comparing with it reads nothing.
      expect(
        value.readVerifiedObject({
          namespace: stored!.family,
          objectId: stored!.id,
          codec: `${stored!.family}/1`,
        })?.kind,
      ).toBe("durable-object");
      const read = value.workSnapshot().objectsRead;
      expect(value.compareResidentDurableObject(stored!)).toBe("equal");
      expect(value.compareResidentDurableObject({ ...stored!, bytes: other!.bytes })).toBe(
        "different",
      );
      expect(value.workSnapshot().objectsRead).toBe(read);
    } finally {
      delete global.__karstWorkSinkV1;
      value.close();
    }
    expect(counts.get("history.sqlite.durable-byte-compares")).toBe(2);
  });

  it("rejects a successor whose canonical transition does not bind current", () => {
    const value = store();
    const accepted = value.commitAcceptance(commitInput(0, null));
    const successor = commitInput(1, basisOf(accepted));
    const decoded = decodedEntries.get(successor.entry.entryBytes[0]!)!;
    decodedEntries.set(
      successor.entry.entryBytes[0]!,
      Object.freeze({
        ...decoded,
        transition: Object.freeze({
          kind: "successor" as const,
          from: Object.freeze({
            ...decoded.transition.from!,
            sourceManifestId: named("sm1_b3:", 99),
          }),
        }),
      }),
    );
    expect(() => value.commitAcceptance(successor)).toThrow(SqliteAcceptedHistoryStaleBasisError);
    expect(value.readCurrentSnapshot()?.sequence).toBe(0);
    value.close();
  });

  it("refuses a successor while the current delivery is neither acknowledged nor superseded", () => {
    const value = store(undefined, undefined, "serving");
    const intentId = named("pdi4_b3:", 90);
    const accepted = value.commitAcceptance(commitInput(0, null, { deliveryIntentId: intentId }));
    const successor = () =>
      commitInput(1, basisOf(accepted), { deliveryIntentId: named("pdi4_b3:", 91) });
    expect(() => value.commitAcceptance(successor())).toThrow(
      SqliteAcceptedHistoryPendingDeliveryError,
    );
    value.acknowledgeDelivery({
      acceptedRevisionId: accepted.entry.acceptedRevision.acceptedRevisionId,
      acceptedRecordId: accepted.entry.acceptedRevision.acceptedRecordId,
      deliveryIntentId: intentId,
    });
    const committed = successor();
    value.commitAcceptance(committed);
    expect(value.readCurrentSnapshot()?.entry.entryId).toBe(committed.entry.entryId);
    // The stored current basis is checked under the write lock.
    expect(() => value.commitAcceptance(successor())).toThrow(SqliteAcceptedHistoryStaleBasisError);
    value.close();
  });

  it("returns detached cold and cached verified values without rereading backing rows", () => {
    const root = temporaryRoot();
    const created = store(root);
    const opening = commitInput(0, null);
    created.commitAcceptance(opening);
    created.close();
    // Reopen to exercise the physical-read miss, rather than the commit-populated cache.
    const value = SqliteAcceptedHistoryStore.open(root);
    expect(value.workSnapshot().verifiedCacheBytes).toBe(0);
    const first = value.readVerifiedObject({
      namespace: opening.objects[0]!.namespace,
      objectId: opening.objects[0]!.objectId,
      codec: opening.objects[0]!.codec,
    });
    if (first?.kind !== "accepted-history-object") {
      throw new Error("expected verified accepted-history object");
    }
    expect(first.object.bytes).toEqual(Uint8Array.of(1, 2, 3));
    first.object.bytes.fill(99);
    const before = value.workSnapshot();
    expect(before.objectsRead).toBe(1);
    expect(before.verifiedCacheBytes).toBe(opening.objects[0]!.bytes.byteLength * 2);
    const detached = value.readObject(opening.objects[0]!);
    expect(detached?.bytes).toEqual(opening.objects[0]!.bytes);
    detached!.bytes.fill(77);
    const afterRawRead = value.workSnapshot();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database
      .prepare(
        `UPDATE canonical_objects SET bytes = ?
        WHERE namespace = ? AND object_id = ?`,
      )
      .run(Uint8Array.of(9), opening.objects[0]!.namespace, opening.objects[0]!.objectId);
    database.close();
    const second = value.readVerifiedObject({
      namespace: opening.objects[0]!.namespace,
      objectId: opening.objects[0]!.objectId,
      codec: opening.objects[0]!.codec,
    });
    expect(second?.kind).toBe("accepted-history-object");
    expect(second?.object.bytes).toEqual(Uint8Array.of(1, 2, 3));
    expect(value.workSnapshot().objectsRead).toBe(afterRawRead.objectsRead);
    expect(value.workSnapshot().verifiedCacheBytes).toBe(before.verifiedCacheBytes);
    if (second?.kind !== "accepted-history-object") {
      throw new Error("expected cached accepted-history object");
    }
    second.object.bytes.fill(55);
    expect(
      value.readVerifiedObject({
        namespace: opening.objects[0]!.namespace,
        objectId: opening.objects[0]!.objectId,
        codec: opening.objects[0]!.codec,
      })?.object.bytes,
    ).toEqual(Uint8Array.of(1, 2, 3));
    expect(value.workSnapshot().objectsRead).toBe(afterRawRead.objectsRead);
    value.close();

    // A fresh owner must verify the corrupted backing row rather than trust the prior cache.
    const reopened = SqliteAcceptedHistoryStore.open(root);
    try {
      expect(() =>
        reopened.readVerifiedObject({
          namespace: opening.objects[0]!.namespace,
          objectId: opening.objects[0]!.objectId,
          codec: opening.objects[0]!.codec,
        }),
      ).toThrow();
      expect(reopened.workSnapshot().verifiedCacheBytes).toBe(0);
    } finally {
      reopened.close();
    }
  });

  it("poisons an ambiguous acknowledgement cut and resolves the exact committed state", () => {
    let cut = true;
    const value = store(temporaryRoot(), (point) => {
      if (cut && point === "after-commit") throw new Error("lost response");
    });
    const opening = commitInput(0, null);
    const before = Date.now();
    expect(() => value.commitAcceptance(opening)).toThrow(
      SqliteAcceptedHistoryIndeterminateCommitError,
    );
    const after = Date.now();
    expect(() => value.readCurrentSnapshot()).toThrow(/closed/u);
    cut = false;
    const resolved = value.resolveIndeterminateAcceptance();
    expect(resolved.kind).toBe("committed");
    if (resolved.kind === "committed") {
      expect(resolved.snapshot.entry.entryId).toBe(opening.entry.entryId);
      // The resolving read returns the time the landed transaction recorded.
      expect(resolved.snapshot.acceptedAt).toBeGreaterThanOrEqual(before);
      expect(resolved.snapshot.acceptedAt).toBeLessThanOrEqual(after);
    }
    value.close();
  });

  it("opens every connection through the injected AcceptedHistoryDatabase", () => {
    const opens: Array<readonly [string, string]> = [];
    const recording: AcceptedHistoryDatabase = {
      open(path, mode) {
        opens.push([path, mode]);
        return nodeAcceptedHistoryDatabase.open(path, mode);
      },
    };
    const root = temporaryRoot();
    const database = join(root, "history.sqlite");
    let cut = true;
    const created = SqliteAcceptedHistoryStore.createForTest(
      root,
      { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" },
      (point) => {
        if (cut && point === "after-commit") throw new Error("lost response");
      },
      recording,
    );
    expect(() => created.commitAcceptance(commitInput(0, null))).toThrow(
      SqliteAcceptedHistoryIndeterminateCommitError,
    );
    cut = false;
    expect(created.resolveIndeterminateAcceptance().kind).toBe("committed");
    created.close();
    SqliteAcceptedHistoryStore.open(root, undefined, recording).close();
    SqliteAcceptedHistoryStore.openReadOnly(root, recording).close();
    expect(opens).toEqual([
      [database, "create"],
      [database, "readWrite"],
      [database, "readWrite"],
      [database, "readOnlyImmutable"],
    ]);
  });

  it("resolves an at-COMMIT exception only when the complete prior state remains", () => {
    let cut = true;
    const value = store(temporaryRoot(), (point) => {
      if (cut && point === "at-commit") throw new Error("commit outcome lost");
    });
    expect(() => value.commitAcceptance(commitInput(0, null))).toThrow(
      SqliteAcceptedHistoryIndeterminateCommitError,
    );
    cut = false;
    expect(value.resolveIndeterminateAcceptance()).toEqual({
      kind: "not-committed",
    });
    expect(value.readCurrentSnapshot()).toBeNull();
    value.close();
  });

  it("never acknowledges an acceptance whose browser write is refused for quota", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const browser = nodeBackedBrowserHistoryDatabase();
      const root = temporaryRoot();
      const value = SqliteAcceptedHistoryStore.create(
        root,
        { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" },
        browser.database,
      );
      const quota = {
        code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
        fault: "user",
        repair: { id: "free-browser-storage", params: { component: "accepted-history" } },
      };
      // Before COMMIT: the statement is refused, the transaction rolls back, nothing is current.
      browser.failNext((sql) => sql.includes("INSERT INTO accepted_entries"));
      expect(() => value.commitAcceptance(commitInput(0, null))).toThrow(
        expect.objectContaining(quota),
      );
      expect(value.readCurrentSnapshot()).toBeNull();
      // At COMMIT: the outcome settles by read-back, which finds nothing committed.
      // Earlier read transactions also COMMIT; fail the one that closes the acceptance write.
      let written = false;
      browser.failNext((sql) => {
        written ||= sql.startsWith("UPDATE store_meta SET current_sequence");
        return written && sql === "COMMIT";
      });
      let indeterminate: unknown;
      try {
        value.commitAcceptance(commitInput(0, null));
      } catch (error) {
        indeterminate = error;
      }
      expect(indeterminate).toBeInstanceOf(SqliteAcceptedHistoryIndeterminateCommitError);
      expect((indeterminate as SqliteAcceptedHistoryIndeterminateCommitError).reason).toMatchObject(
        quota,
      );
      expect(value.resolveIndeterminateAcceptance()).toEqual({ kind: "not-committed" });
      expect(value.readCurrentSnapshot()).toBeNull();
      value.close();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("holds when an ambiguous commit resolves to mixed state", () => {
    const root = temporaryRoot();
    const value = store(root, (point) => {
      if (point === "after-commit") throw new Error("lost response");
    });
    expect(() => value.commitAcceptance(commitInput(0, null))).toThrow(
      SqliteAcceptedHistoryIndeterminateCommitError,
    );
    // The entry row is present but the current pointer never moved to it.
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database.exec("UPDATE store_meta SET current_sequence = NULL WHERE singleton = 1");
    database.close();
    expect(() => value.resolveIndeterminateAcceptance()).toThrow(
      SqliteAcceptedHistoryIntegrityError,
    );
  });

  it("retains old selectors after a successor", () => {
    const value = store();
    const opening = commitInput(0, null);
    const first = value.commitAcceptance(opening);
    const successor = commitInput(1, basisOf(first));
    value.commitAcceptance(successor);
    expect(
      value.readEntryBySelector({
        acceptedRevisionId: opening.entry.acceptedRevisionId,
        acceptedRecordId: opening.entry.acceptedRecordId,
      })?.sequence,
    ).toBe(0);
    expect(value.workSnapshot().acceptanceTransactions).toBe(2);
    value.close();
  });

  it("raises the short hash length past each shared id prefix, equal to a cold open after each accept", () => {
    /** Revision `sequence`'s id: its 32 hex digits start with `digits`. */
    const fix = (sequence: number, digits: string) =>
      revisionIds.set(sequence, `apr2_b3:${digits.padEnd(32, "0")}`);
    fix(0, "a49aeaf0");
    // 2 shares seven digits with 0 (its lower neighbour), 3 shares eight with 2 (its lower).
    fix(2, "a49aeaf1c1");
    fix(3, "a49aeaf1d");
    // 4 sorts just below 2 and shares nine digits with it: the upper neighbour raises the length.
    fix(4, "a49aeaf1c0");
    // 5 would share ten digits with 2, but its commit is cut before COMMIT.
    fix(5, "a49aeaf1c10");
    const root = temporaryRoot();
    let cut = false;
    const value = store(root, (point) => {
      if (cut && point === "before-commit") throw new Error("precommit cut");
    });
    const cold = () => {
      const reopened = SqliteAcceptedHistoryStore.openReadOnly(root);
      try {
        return reopened.revisionShortLength();
      } finally {
        reopened.close();
      }
    };
    expect(value.revisionShortLength()).toBe(7);
    const lengths: number[] = [];
    let current = value.commitAcceptance(commitInput(0, null));
    lengths.push(value.revisionShortLength());
    expect(cold()).toBe(value.revisionShortLength());
    for (const sequence of [1, 2, 3, 4]) {
      current = value.commitAcceptance(commitInput(sequence, basisOf(current)));
      lengths.push(value.revisionShortLength());
      expect(cold()).toBe(value.revisionShortLength());
    }
    expect(lengths).toEqual([7, 7, 8, 9, 10]);
    cut = true;
    expect(() => value.commitAcceptance(commitInput(5, basisOf(current)))).toThrow("precommit cut");
    expect(value.revisionShortLength()).toBe(10);
    expect(cold()).toBe(10);
    value.close();
    const reopened = SqliteAcceptedHistoryStore.open(root);
    expect(reopened.revisionShortLength()).toBe(10);
    reopened.close();
  });

  it("recomputes the short hash length when a lost commit response resolves as committed", () => {
    revisionIds.set(0, `apr2_b3:a49aeaf0${"0".repeat(24)}`);
    revisionIds.set(1, `apr2_b3:a49aeaf1${"0".repeat(24)}`);
    const root = temporaryRoot();
    let cut = false;
    const value = store(root, (point) => {
      if (cut && point === "after-commit") throw new Error("lost response");
    });
    const opening = value.commitAcceptance(commitInput(0, null));
    cut = true;
    expect(() => value.commitAcceptance(commitInput(1, basisOf(opening)))).toThrow(
      SqliteAcceptedHistoryIndeterminateCommitError,
    );
    cut = false;
    expect(value.resolveIndeterminateAcceptance().kind).toBe("committed");
    expect(value.revisionShortLength()).toBe(8);
    value.close();
    const reopened = SqliteAcceptedHistoryStore.openReadOnly(root);
    expect(reopened.revisionShortLength()).toBe(8);
    reopened.close();
  });

  it("resolves a #N or hex-prefix ref to one entry and refuses a ref that names none or several", () => {
    // Sequences 0 and 2 share the four hex digits a49a; sequence 1 starts b.
    revisionIds.set(0, `apr2_b3:a49aeaf0${"0".repeat(24)}`);
    revisionIds.set(1, `apr2_b3:b${"1".repeat(31)}`);
    revisionIds.set(2, `apr2_b3:a49a0000${"2".repeat(24)}`);
    const value = store();
    const selectors: AcceptedProjectRevisionSelectorV2[] = [];
    let basis: SqliteAcceptedHistoryCurrentBasis | null = null;
    for (const sequence of [0, 1, 2]) {
      const input = commitInput(sequence, basis);
      basis = basisOf(
        value.commitAcceptance({
          ...input,
          revisionMetadata: {
            title: `Revision ${sequence}`,
            description: null,
            milestoneId: null,
            titleSource: "supplied",
            titleFormatVersion: null,
          },
        }),
      );
      selectors.push({
        acceptedRevisionId: input.entry.acceptedRevisionId,
        acceptedRecordId: input.entry.acceptedRecordId,
      } as AcceptedProjectRevisionSelectorV2);
    }
    const resolve = (ref: string) =>
      value.readTransaction(() => value.annotations.resolveRef(ref, value.revisionShortLength()));
    expect(resolve("#1")).toEqual(selectors[1]);
    expect(resolve("a49ae")).toEqual(selectors[0]);
    expect(resolve("b111")).toEqual(selectors[1]);
    expect(resolve(`a49a0000${"2".repeat(24)}`)).toEqual(selectors[2]);
    for (const missing of ["#3", "c0de", "a49b"])
      expect(() => resolve(missing)).toThrowError(
        expect.objectContaining({
          name: "HistoryMetadataError",
          reason: "missing-revision",
          message: `Revision ref ${JSON.stringify(missing)} names no accepted revision.`,
        }),
      );
    let ambiguous: unknown;
    try {
      resolve("a49a");
    } catch (error) {
      ambiguous = error;
    }
    expect(ambiguous).toBeInstanceOf(HistoryRefAmbiguousError);
    expect(ambiguous).toMatchObject({
      code: "KST_HISTORY_REF_AMBIGUOUS",
      fault: "user",
      repair: {
        id: "disambiguate-history-ref",
        params: {
          ref: "a49a",
          matches: [
            { sequence: 0, short: "a49aeaf", title: "Revision 0" },
            { sequence: 2, short: "a49a000", title: "Revision 2" },
          ],
        },
      },
    });
    expect((ambiguous as Error).message).toContain(
      '#0 a49aeaf "Revision 0", #2 a49a000 "Revision 2"',
    );
    expect(() => resolve("a49")).toThrowError(TypeError);
    expect(() => resolve("#x")).toThrowError(TypeError);
    value.close();
  });

  it("lists at most ten matches of an ambiguous ref", () => {
    for (let sequence = 0; sequence < 12; sequence += 1)
      revisionIds.set(
        sequence,
        `apr2_b3:beef${sequence.toString(16).padStart(2, "0")}${"0".repeat(26)}`,
      );
    const value = store();
    let basis: SqliteAcceptedHistoryCurrentBasis | null = null;
    for (let sequence = 0; sequence < 12; sequence += 1)
      basis = basisOf(value.commitAcceptance(commitInput(sequence, basis)));
    expect(() => value.annotations.resolveRef("beef", value.revisionShortLength())).toThrowError(
      expect.objectContaining({
        message: expect.stringMatching(/^Revision ref "beef" matches more than 10 revisions: #0 /u),
        repair: expect.objectContaining({
          params: expect.objectContaining({
            matches: expect.toSatisfy((matches: unknown[]) => matches.length === 10),
          }),
        }),
      }),
    );
    value.close();
  });

  it("records an exact delivery acknowledgement and logical checkpoint", () => {
    const value = store(temporaryRoot(), undefined, "serving");
    const intentId = named("pdi4_b3:", 90);
    const opening = commitInput(0, null, { deliveryIntentId: intentId });
    const accepted = value.commitAcceptance(opening);
    expect(accepted.deliveryAcknowledgement).toBeNull();
    value.acknowledgeDelivery({
      acceptedRevisionId: opening.entry.acceptedRevisionId,
      acceptedRecordId: opening.entry.acceptedRecordId,
      deliveryIntentId: intentId,
    });
    expect(value.readCurrentSnapshot()?.deliveryAcknowledgement).toMatchObject({
      deliveryIntentId: intentId,
    });

    const descriptor = createAcceptedProjectCheckpointDescriptorV2({
      revision: 2,
      sessionId: "sqlite-history",
      walEpoch: "epoch",
      acceptedSchema: "source-complete-incremental-basis+authored-sites/6",
      accepted: {
        acceptedRevisionId: opening.entry.acceptedRevisionId,
        acceptedRecordId: opening.entry.acceptedRecordId,
      },
      head: accepted.entry.acceptedRevision.head,
      entryId: accepted.entry.entryId,
    });
    const bytes = encodeAcceptedProjectCheckpointDescriptorV2(descriptor);
    expect(decodeAcceptedProjectCheckpointDescriptorV2(bytes)).toEqual(descriptor);
    value.writeLogicalCheckpoint(descriptor);
    value.writeLogicalCheckpoint(descriptor);
    expect(value.readLogicalCheckpoint(descriptor.checkpointId)).toEqual(descriptor);
    value.close();
  });

  it("retains exact lifecycle state across an acceptance past 1,000 pages and reopen", () => {
    const root = temporaryRoot();
    let value = store(root, undefined, "serving");
    const openingIntentId = named("pdi4_b3:", 90);
    const largeEntryBytes = new Uint8Array(5 * 1024 * 1024);
    largeEntryBytes.fill(100);
    const openingInput = commitInput(0, null, {
      entryBytes: largeEntryBytes,
      deliveryIntentId: openingIntentId,
    });
    const opening = value.commitAcceptance(openingInput);
    value.acknowledgeDelivery({
      acceptedRevisionId: openingInput.entry.acceptedRevisionId,
      acceptedRecordId: openingInput.entry.acceptedRecordId,
      deliveryIntentId: openingIntentId,
    });

    const successorIntentId = named("pdi4_b3:", 91);
    const successorInput = commitInput(1, basisOf(opening), {
      deliveryIntentId: successorIntentId,
    });
    const successor = value.commitAcceptance(successorInput);
    value.acknowledgeDelivery({
      acceptedRevisionId: successorInput.entry.acceptedRevisionId,
      acceptedRecordId: successorInput.entry.acceptedRecordId,
      deliveryIntentId: successorIntentId,
    });
    const descriptor = createAcceptedProjectCheckpointDescriptorV2({
      revision: 2,
      sessionId: "sqlite-history",
      walEpoch: "epoch",
      acceptedSchema: "source-complete-incremental-basis+authored-sites/6",
      accepted: {
        acceptedRevisionId: successorInput.entry.acceptedRevisionId,
        acceptedRecordId: successorInput.entry.acceptedRecordId,
      },
      head: successor.entry.acceptedRevision.head,
      entryId: successor.entry.entryId,
    });
    value.writeLogicalCheckpoint(descriptor);
    value.close();

    const inspection = new DatabaseSync(join(root, "history.sqlite"), {
      readOnly: true,
    });
    const pageCount = inspection.prepare("PRAGMA page_count").get()!.page_count as number;
    expect(pageCount).toBeGreaterThan(1_000);
    expect(
      inspection.prepare("SELECT COUNT(*) AS count FROM accepted_entries").get(),
    ).toMatchObject({ count: 2 });
    inspection.close();

    value = SqliteAcceptedHistoryStore.open(root, {
      sessionId: "sqlite-history",
      walEpoch: "epoch",
      mode: "serving",
    });
    expect(value.readCurrentSnapshot()).toMatchObject({
      sequence: 1,
      deliveryAcknowledgement: { deliveryIntentId: successorIntentId },
    });
    expect(
      value.readEntryBySelector({
        acceptedRevisionId: openingInput.entry.acceptedRevisionId,
        acceptedRecordId: openingInput.entry.acceptedRecordId,
      })?.sequence,
    ).toBe(0);
    expect(
      value.readObject({
        namespace: openingInput.objects[0]!.namespace,
        objectId: openingInput.objects[0]!.objectId,
      })?.bytes,
    ).toEqual(openingInput.objects[0]!.bytes);
    expect(value.readLogicalCheckpoint(descriptor.checkpointId)).toEqual(descriptor);

    const firstAfterRestartIntentId = named("pdi4_b3:", 92);
    const firstAfterRestart = commitInput(2, basisOf(value.readCurrentSnapshot()), {
      deliveryIntentId: firstAfterRestartIntentId,
    });
    expect(value.commitAcceptance(firstAfterRestart).sequence).toBe(2);
    value.acknowledgeDelivery({
      acceptedRevisionId: firstAfterRestart.entry.acceptedRevisionId,
      acceptedRecordId: firstAfterRestart.entry.acceptedRecordId,
      deliveryIntentId: firstAfterRestartIntentId,
    });
    expect(value.readCurrentSnapshot()?.sequence).toBe(2);
    expect(
      value.readEntryBySelector({
        acceptedRevisionId: openingInput.entry.acceptedRevisionId,
        acceptedRecordId: openingInput.entry.acceptedRecordId,
      })?.sequence,
    ).toBe(0);
    value.close();

    const finalInspection = new DatabaseSync(join(root, "history.sqlite"), {
      readOnly: true,
    });
    expect(
      finalInspection.prepare("SELECT COUNT(*) AS count FROM accepted_entries").get(),
    ).toMatchObject({ count: 3 });
    finalInspection.close();
  });

  it("opens read-only without mutating the database and rejects every write", () => {
    const root = temporaryRoot();
    const writable = store(root);
    const opening = commitInput(0, null);
    writable.commitAcceptance(opening);
    writable.close();
    const before = readdirSync(root)
      .sort()
      .map((name) =>
        Object.freeze({
          name,
          bytes: readFileSync(join(root, name)),
        }),
      );

    const readonly = SqliteAcceptedHistoryStore.openReadOnly(root);
    expect(readonly.readCurrentSnapshot()?.sequence).toBe(0);
    expect(() => readonly.commitAcceptance(opening)).toThrow("read-only");
    expect(() =>
      readonly.acknowledgeDelivery({
        acceptedRevisionId: opening.entry.acceptedRevisionId,
        acceptedRecordId: opening.entry.acceptedRecordId,
        deliveryIntentId: named("pdi4_b3:", 99),
      }),
    ).toThrow("read-only");
    readonly.close();
    expect(readdirSync(root).sort()).toEqual(before.map(({ name }) => name));
    for (const file of before) {
      expect(readFileSync(join(root, file.name))).toEqual(file.bytes);
    }

    const readOnlyInspection = new DatabaseSync(join(root, "history.sqlite"), {
      readOnly: true,
    });
    expect(readOnlyInspection.prepare("PRAGMA journal_mode").get()).toMatchObject({
      journal_mode: "wal",
    });
    expect(readOnlyInspection.prepare("PRAGMA synchronous").get()).toMatchObject({
      synchronous: 2,
    });
    expect(readOnlyInspection.prepare("PRAGMA wal_autocheckpoint").get()).toMatchObject({
      wal_autocheckpoint: 1000,
    });
    // cache_size is connection-local; the store verifies -8192 on its own
    // read-only connection, while this independent inspection keeps SQLite's default.
    expect(readOnlyInspection.prepare("PRAGMA cache_size").get()).toMatchObject({
      cache_size: -2000,
    });
    expect(readOnlyInspection.prepare("PRAGMA foreign_keys").get()).toMatchObject({
      foreign_keys: 1,
    });
    readOnlyInspection.close();
  });

  it.each(["retained", "absent"] as const)(
    "reads the exact committed head from a crash-retained WAL with %s shared-memory index without changing durable bytes",
    (sharedMemory) => {
      const source = temporaryRoot();
      const writable = store(source);
      const opening = commitInput(0, null);
      writable.commitAcceptance(opening);
      const pending = new DatabaseSync(join(source, "history.sqlite"));
      const root = temporaryRoot();
      mkdirSync(root);
      try {
        pending.exec("PRAGMA cache_size=2; BEGIN IMMEDIATE");
        pending.exec("UPDATE store_meta SET current_sequence = NULL");
        pending.exec(
          `INSERT INTO canonical_objects VALUES ('uncommitted', 'uncommitted', 'source', randomblob(100000))`,
        );
        for (const suffix of ["", "-wal", "-shm"]) {
          copyFileSync(
            join(source, `history.sqlite${suffix}`),
            join(root, `history.sqlite${suffix}`),
          );
        }
      } finally {
        pending.exec("ROLLBACK");
        pending.close();
        writable.close();
      }
      if (sharedMemory === "absent") rmSync(join(root, "history.sqlite-shm"));
      const durable = ["history.sqlite", "history.sqlite-wal"].map((name) => ({
        name,
        bytes: readFileSync(join(root, name)),
      }));
      expect(durable[1]!.bytes.byteLength).toBeGreaterThan(32);
      const corruptedWal = Buffer.from(durable[1]!.bytes);
      corruptedWal[16] ^= 1;
      writeFileSync(join(root, "history.sqlite-wal"), corruptedWal);
      expect(() => SqliteAcceptedHistoryStore.openReadOnly(root)).toThrow(
        "SQLite WAL header is invalid",
      );
      expect(readFileSync(join(root, "history.sqlite-wal"))).toEqual(corruptedWal);
      writeFileSync(join(root, "history.sqlite-wal"), durable[1]!.bytes);
      const readonly = SqliteAcceptedHistoryStore.openReadOnly(root);
      try {
        expect(existsSync(join(root, "history.sqlite-shm"))).toBe(true);
        expect(readonly.readCurrentSnapshot()?.entry.entryId).toBe(opening.entry.entryId);
        expect(
          readonly.readVerifiedObject({
            ...opening.objects[0]!,
            codec: "accepted-history-object/1",
          }),
        ).toMatchObject({
          kind: "accepted-history-object",
          object: { bytes: Uint8Array.of(1, 2, 3) },
        });
        expect(
          readonly.readObject({ namespace: "uncommitted", objectId: "uncommitted" }),
        ).toBeNull();
        expect(() => readonly.commitAcceptance(opening)).toThrow("read-only");
      } finally {
        readonly.close();
      }
      for (const file of durable) expect(readFileSync(join(root, file.name))).toEqual(file.bytes);
    },
  );

  it.each(["-wal", "-journal"] as const)(
    "refuses a read-only database with a %s sidecar without mutating it",
    (suffix) => {
      const root = temporaryRoot();
      const writable = store(root);
      writable.commitAcceptance(commitInput(0, null));
      writable.close();
      const sidecar = join(root, `history.sqlite${suffix}`);
      writeFileSync(sidecar, Uint8Array.of(7, 11, 13));
      const before = readdirSync(root)
        .sort()
        .map((name) =>
          Object.freeze({
            name,
            bytes: readFileSync(join(root, name)),
          }),
        );

      expect(() => SqliteAcceptedHistoryStore.openReadOnly(root)).toThrow(
        suffix === "-wal"
          ? "accepted history SQLite WAL header is invalid"
          : "accepted history SQLite read-only state is not quiescent",
      );
      expect(readdirSync(root).sort()).toEqual(before.map(({ name }) => name));
      for (const file of before) {
        expect(readFileSync(join(root, file.name))).toEqual(file.bytes);
      }
    },
  );

  // The browser store runs WAL under exclusive locking in an OPFS SAH pool, and its read-only open
  // is a plain "r" open. The preflight refuses any `-journal` the pool lists and a non-empty
  // `-wal`, before SQLite sees the file; `checkpointBrowserAcceptedHistoryWalInternal` clears the
  // WAL first.
  describe("browser read-only open over an OPFS SAH pool", () => {
    function browserPool(
      root: string,
      sidecars: Readonly<Record<string, Uint8Array>>,
      journalByte = 2,
    ) {
      const writable = store(root);
      writable.commitAcceptance(commitInput(0, null));
      writable.close();
      const path = join(root, "history.sqlite");
      const main = Uint8Array.from(readFileSync(path));
      main[18] = journalByte;
      main[19] = journalByte;
      const files = new Map<string, Uint8Array>([[path, main]]);
      for (const [suffix, bytes] of Object.entries(sidecars)) files.set(`${path}${suffix}`, bytes);
      const opened: string[] = [];
      const database = {
        kind: "opfs-sahpool",
        hasFiles: () => files.size !== 0,
        hasFile: (file: string) => files.has(file),
        readFileHead: (file: string, length: number) => {
          const bytes = files.get(file);
          if (bytes === undefined) throw new Error(`no ${file}`);
          return bytes.byteLength < length ? undefined : bytes.slice(0, length);
        },
        open: (file: string) => {
          opened.push(file);
          throw new Error("a non-quiescent browser database must not be opened");
        },
      } as unknown as AcceptedHistoryDatabase;
      return { database, opened };
    }

    it.each([
      ["a -journal", { "-journal": new Uint8Array() }],
      ["a non-empty -wal", { "-wal": Uint8Array.of(7, 11, 13) }],
    ] as const)("refuses %s before SQLite opens the file", async (_label, sidecars) => {
      const root = temporaryRoot();
      const { database, opened } = browserPool(root, sidecars);
      expect(() => SqliteAcceptedHistoryStore.openReadOnly(root, database)).toThrow(
        "accepted history SQLite read-only state is not quiescent",
      );
      await expect(
        openAcceptedProjectHistoryReadOnlyInternal(root, database),
      ).rejects.toMatchObject({
        diagnostics: [
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            repair: { params: { reason: "corrupt-closure" } },
          },
        ],
      });
      expect(opened).toEqual([]);
    });

    it("refuses a rollback-mode header in the browser pool", () => {
      const root = temporaryRoot();
      const { database, opened } = browserPool(root, {}, 1);
      expect(() => SqliteAcceptedHistoryStore.openReadOnly(root, database)).toThrow(
        "accepted history SQLite format marker differs",
      );
      expect(opened).toEqual([]);
    });
  });

  // An export after a crash (the browser supervisor's export-only sandbox, no service process)
  // reads history through `checkpointBrowserAcceptedHistoryWalInternal` first: the writer open and
  // close the service process runs on restart replays the WAL a killed Worker left, checkpoints it
  // and deletes it, so the read-only open that follows reads the database file alone.
  describe("browser WAL checkpoint before a read-only open", () => {
    const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined);
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** A browser-mode store with one accepted entry, over `node:sqlite` files at their real paths. */
    function committedBrowserStore(options: { readonly killed?: boolean } = {}) {
      const browser = nodeBackedBrowserHistoryDatabase();
      const root = temporaryRoot();
      const created = SqliteAcceptedHistoryStore.create(
        root,
        { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" },
        browser.database,
      );
      created.commitAcceptance(commitInput(0, null));
      const path = join(root, "history.sqlite");
      // The files a Worker killed after an acknowledged acceptance leaves: its frames are still
      // in the WAL, which the close below would have checkpointed and deleted.
      const killed = options.killed
        ? { main: readFileSync(path), wal: readFileSync(`${path}-wal`) }
        : undefined;
      created.close();
      if (killed !== undefined) {
        writeFileSync(path, killed.main);
        writeFileSync(`${path}-wal`, killed.wal);
      }
      return { browser, root, path };
    }

    it("checkpoints the WAL a killed writer left, then reads the acknowledged revision", async () => {
      const { browser, root, path } = committedBrowserStore({ killed: true });
      expect(statSync(`${path}-wal`).size).toBeGreaterThan(0);
      expect(() => SqliteAcceptedHistoryStore.openReadOnly(root, browser.database)).toThrow(
        "accepted history SQLite read-only state is not quiescent",
      );

      expect(checkpointBrowserAcceptedHistoryWalInternal(root, browser.database)).toBe(true);
      expect(existsSync(`${path}-wal`)).toBe(false);
      expect([...readFileSync(path).subarray(18, 20)]).toEqual([2, 2]);
      const reader = await openAcceptedProjectHistoryReadOnlyInternal(root, browser.database);
      expect(reader.currentSelector()?.head.seq).toBe(0);
      await reader.close();
      // The exclusive read-only connection removes the WAL it opened.
      expect(existsSync(`${path}-wal`)).toBe(false);

      // The history still takes the next write.
      const writable = SqliteAcceptedHistoryStore.open(root, undefined, browser.database);
      writable.commitAcceptance(commitInput(1, basisOf(writable.readCurrentSnapshot())));
      expect(writable.readCurrentSnapshot()?.sequence).toBe(1);
      writable.close();
    });

    it("leaves a pool without a WAL unopened", () => {
      const { browser, root } = committedBrowserStore();
      const opens: string[] = [];
      const recording = {
        ...browser.database,
        open: (file: string, mode: AcceptedHistoryOpenMode) => {
          opens.push(file);
          return browser.database.open(file, mode);
        },
      };
      expect(checkpointBrowserAcceptedHistoryWalInternal(root, recording)).toBe(false);
      expect(opens).toEqual([]);
    });

    it("keeps the WAL when the writer open refuses the database", () => {
      const { browser, root, path } = committedBrowserStore({ killed: true });
      const damaged = Uint8Array.from(readFileSync(path));
      damaged[60] ^= 1;
      writeFileSync(path, damaged);
      const wal = Uint8Array.from(readFileSync(`${path}-wal`));
      expect(() => checkpointBrowserAcceptedHistoryWalInternal(root, browser.database)).toThrow(
        expect.objectContaining({
          diagnostics: [
            expect.objectContaining({
              code: "KST_HISTORY_INTEGRITY_FAILED",
              repair: expect.objectContaining({
                params: expect.objectContaining({ reason: "corrupt-closure" }),
              }),
            }),
          ],
        }),
      );
      expect(new Uint8Array(readFileSync(`${path}-wal`))).toEqual(wal);
    });

    // The caller pauses the OPFS pool right after close; SQLite refuses to pause it while the
    // history file is open (SQLITE_MISUSE "has opened files").
    it("closes the reader's connection before a refused open settles", async () => {
      const { browser, root, path } = committedBrowserStore();
      // Recovery selects the head from its row alone, so damage that row's entry bytes.
      const tamper = new DatabaseSync(path);
      tamper.prepare("UPDATE accepted_entries SET entry_bytes = ?").run(Uint8Array.of(9, 9, 9));
      tamper.close();
      let open = 0;
      const counting = {
        ...browser.database,
        open: (file: string, mode: AcceptedHistoryOpenMode) => {
          const connection = browser.database.open(file, mode);
          open += 1;
          return {
            ...connection,
            close: () => {
              connection.close();
              open -= 1;
            },
          };
        },
      };
      const settled = await openAcceptedProjectHistoryReadOnlyInternal(root, counting).then(
        () => "opened",
        (error: unknown) => ({ open, error }),
      );
      expect(settled).toMatchObject({
        open: 0,
        error: { diagnostics: [{ code: "KST_HISTORY_INTEGRITY_FAILED" }] },
      });
    });

    // The checkpoint's database writes fail in the browser pool as its statement does here. The
    // pool's close then fails its own checkpoint too and keeps the WAL; this stand-in's close
    // succeeds, so the case checks the code and that history survives.
    it("keeps a quota refusal of the checkpoint coded", async () => {
      quiet();
      const { browser, root } = committedBrowserStore({ killed: true });
      const statements: string[] = [];
      browser.failNext((sql) => (statements.push(sql), sql.includes("wal_checkpoint")));
      expect(() => checkpointBrowserAcceptedHistoryWalInternal(root, browser.database)).toThrow(
        expect.objectContaining({ code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" }),
      );
      // The writer open's reads ran first: the refusal is the checkpoint's.
      expect(statements.at(-1)).toBe("PRAGMA wal_checkpoint(TRUNCATE)");
      expect(statements.length).toBeGreaterThan(1);
      checkpointBrowserAcceptedHistoryWalInternal(root, browser.database);
      const reader = await openAcceptedProjectHistoryReadOnlyInternal(root, browser.database);
      expect(reader.currentSelector()?.head.seq).toBe(0);
      await reader.close();
    });

    it("keeps the adapter's KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT refusal through the checkpoint and the read-only open", async () => {
      quiet();
      const { browser, root } = committedBrowserStore({ killed: true });
      const refusing = {
        ...browser.database,
        open: () => {
          throw new BrowserAcceptedHistoryBusyError("writer-lock-not-held");
        },
      };
      const refusal = expect.objectContaining({
        code: "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT",
        repair: expect.objectContaining({
          params: expect.objectContaining({ reason: "writer-lock-not-held" }),
        }),
      });
      expect(() => checkpointBrowserAcceptedHistoryWalInternal(root, refusing)).toThrow(refusal);
      // Without a WAL the read-only open reaches the adapter itself.
      const clean = committedBrowserStore();
      const refusingClean = { ...clean.browser.database, open: refusing.open };
      await expect(
        openAcceptedProjectHistoryReadOnlyInternal(clean.root, refusingClean),
      ).rejects.toThrow(refusal);
    });
  });

  it("opens an immutable read-only database with an empty WAL and residual shared-memory index", () => {
    const root = temporaryRoot();
    const writable = store(root);
    const opening = commitInput(0, null);
    writable.commitAcceptance(opening);
    writable.close();
    writeFileSync(join(root, "history.sqlite-wal"), new Uint8Array());
    writeFileSync(join(root, "history.sqlite-shm"), Uint8Array.of(7, 11, 13));

    const readonly = SqliteAcceptedHistoryStore.openReadOnly(root);
    expect(readonly.readCurrentSnapshot()?.sequence).toBe(0);
    readonly.close();
  });

  it("refuses read-only state when a selected persistent PRAGMA cannot take effect", () => {
    const root = temporaryRoot();
    const writable = store(root);
    writable.close();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database.exec("PRAGMA journal_mode=DELETE");
    database.close();
    expect(() => SqliteAcceptedHistoryStore.openReadOnly(root)).toThrow(
      SqliteAcceptedHistoryIntegrityError,
    );
  });

  // Recovery reads the current row only. A corrupt closure object holds
  // the first load that reads it (accepted-project-history.contract.test.ts), not recovery.
  it("recovers the current row without reading a corrupt current retained object", async () => {
    const root = temporaryRoot();
    const writable = store(root);
    const opening = commitInput(0, null);
    writable.commitAcceptance(opening);
    writable.close();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database
      .prepare(
        `UPDATE canonical_objects SET bytes = ?
        WHERE namespace = ? AND object_id = ?`,
      )
      .run(Uint8Array.of(9, 9, 9), "accepted-history-object", opening.objects[0]!.objectId);
    database.close();

    const history = createAcceptedProjectHistory({
      store: SqliteAcceptedHistoryStore.open(root),
    });
    await expect(history.recover()).resolves.toMatchObject({
      kind: "recovered",
      accepted: { head: { seq: 0 } },
    });
    await history.close();
  });

  it("keeps one dependency derivation per identity and rejects bytes that fail their id", async () => {
    const root = temporaryRoot();
    store(root).close();
    const open = () =>
      createAcceptedProjectHistory({ store: SqliteAcceptedHistoryStore.open(root) });
    const bytes = new TextEncoder().encode('{"derived":1}');
    let history = open();
    expect(history.readDependencyDerivation("b3:one")).toEqual({ kind: "missing" });
    await history.writeDependencyDerivation("b3:one", bytes);
    await history.close();

    // Reopened: the row reads back under its identity only.
    history = open();
    expect(history.readDependencyDerivation("b3:one")).toEqual({ kind: "loaded", bytes });
    expect(history.readDependencyDerivation("b3:two")).toEqual({ kind: "missing" });
    // A write replaces the one retained row.
    await history.writeDependencyDerivation("b3:two", bytes);
    expect(history.readDependencyDerivation("b3:one")).toEqual({ kind: "missing" });
    await history.close();

    // Changed bytes, or the row moved under another identity, fail the hash check on read.
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database
      .prepare("UPDATE dependency_derivations SET derivation_bytes = ?")
      .run(new TextEncoder().encode('{"derived":2}'));
    database.close();
    history = open();
    expect(history.readDependencyDerivation("b3:two")).toEqual({ kind: "rejected" });
    await history.writeDependencyDerivation("b3:two", bytes);
    await history.close();
    const moved = new DatabaseSync(join(root, "history.sqlite"));
    moved.prepare("UPDATE dependency_derivations SET dependency_identity = ?").run("b3:three");
    moved.close();
    history = open();
    expect(history.readDependencyDerivation("b3:three")).toEqual({ kind: "rejected" });
    await history.close();
  });

  it("reads current and historical selectors with work independent of history length", () => {
    const root = temporaryRoot();
    const writable = store(root);
    let current = writable.commitAcceptance(commitInput(0, null));
    const opening = current.entry.acceptedRevision;
    for (let sequence = 1; sequence < 64; sequence += 1) {
      current = writable.commitAcceptance(commitInput(sequence, basisOf(current)));
    }
    writable.close();

    const reopened = SqliteAcceptedHistoryStore.open(root);
    const beforeCurrent = reopened.workSnapshot();
    expect(reopened.readCurrentSnapshot()?.sequence).toBe(63);
    const afterCurrent = reopened.workSnapshot();
    expect(afterCurrent.entriesRead - beforeCurrent.entriesRead).toBe(1);
    const beforeHistorical = reopened.workSnapshot();
    expect(
      reopened.readEntryBySelector({
        acceptedRevisionId: opening.acceptedRevisionId,
        acceptedRecordId: opening.acceptedRecordId,
      })?.sequence,
    ).toBe(0);
    const afterHistorical = reopened.workSnapshot();
    expect(afterHistorical.entriesRead - beforeHistorical.entriesRead).toBe(1);
    reopened.close();
  });

  it("stores annotations and milestone control apart from canonical accepted bytes", () => {
    const root = temporaryRoot();
    const value = store(root);
    const openingInput = commitInput(0, null);
    const opening = value.commitAcceptance({
      ...openingInput,
      revisionMetadata: {
        title: "Start",
        description: null,
        milestoneId: null,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      fallbackTitle: "Initialize project",
    });
    const first = {
      acceptedRevisionId: openingInput.entry.acceptedRevisionId,
      acceptedRecordId: openingInput.entry.acceptedRecordId,
    };
    const created = value.annotations.mutate("create-one", {
      kind: "create-milestone",
      title: "First release",
    });
    const milestone = created.value as { id: string };
    expect(
      value.annotations.mutate("create-one", { kind: "create-milestone", title: "First release" }),
    ).toEqual(created);
    expect(value.annotations.milestonePage({ limit: 10 }).entries).toHaveLength(1);
    value.annotations.mutate("default-one", {
      kind: "set-default-milestone",
      milestoneId: milestone.id,
    });
    const successorInput = commitInput(1, basisOf(opening));
    const successor = value.commitAcceptance({
      ...successorInput,
      revisionMetadata: {
        title: "Add settings",
        description: "Account controls",
        milestoneId: milestone.id,
        titleSource: "supplied",
        titleFormatVersion: null,
      },
      fallbackTitle: "Update settings.ts",
    });
    const second = {
      acceptedRevisionId: successorInput.entry.acceptedRevisionId,
      acceptedRecordId: successorInput.entry.acceptedRecordId,
    };
    expect(value.annotations.annotation(second)).toMatchObject({
      title: "Add settings",
      milestoneId: milestone.id,
    });
    const member = value.annotations.milestone(milestone.id)!;
    expect(member.memberCount).toBe(1);
    expect(
      value.annotations
        .milestoneMembersPage({ milestoneId: milestone.id, limit: 10 })
        .entries.map((entry) => entry.selector),
    ).toEqual([second]);
    const completed = value.annotations.mutate("complete-one", {
      kind: "complete-milestone",
      milestoneId: milestone.id,
      expectedVersion: 0,
    });
    expect(completed.value).toMatchObject({ status: "completed", returnTarget: second });
    expect(value.annotations.defaultMilestoneId()).toBeNull();
    value.annotations.mutate("regroup-old", {
      kind: "annotate-revision",
      selector: first,
      expectedVersion: 0,
      metadata: { milestoneId: milestone.id },
    });
    expect(value.annotations.milestone(milestone.id)).toMatchObject({
      returnTarget: second,
      memberCount: 2,
    });
    expect(
      value.annotations
        .milestoneMembersPage({ milestoneId: milestone.id, limit: 10 })
        .entries.map((entry) => entry.selector),
    ).toEqual([first, second]);
    const viewed = value.annotations.mutate("view-one", {
      kind: "view-milestone",
      milestoneId: milestone.id,
    });
    expect(viewed.value).toMatchObject({
      mode: "historical",
      target: second,
      origin: { kind: "milestone", milestoneTitle: "First release" },
    });
    expect(
      value.annotations.mutate("delete-one", {
        kind: "delete-milestone",
        milestoneId: milestone.id,
        expectedVersion: 1,
      }).value,
    ).toEqual({ deletedMilestoneId: milestone.id, ungroupedCount: 2 });
    expect(value.annotations.annotation(second)?.milestoneId).toBeNull();
    expect(value.annotations.viewSelection()).toMatchObject({ mode: "historical", target: second });
    const beforeBytes = value.readEntryBySelector(first)!.entryBytes;
    value.close();
    const reopened = SqliteAcceptedHistoryStore.open(root);
    expect(reopened.readEntryBySelector(first)!.entryBytes).toEqual(beforeBytes);
    expect(reopened.annotations.annotation(second)).toMatchObject({
      title: "Add settings",
      milestoneId: null,
    });
    expect(reopened.annotations.viewSelection()).toMatchObject({
      mode: "historical",
      target: second,
    });
    expect(reopened.readCurrentSnapshot()?.sequence).toBe(successor.sequence);
    reopened.close();
  });

  it("records each origin and the accepting transaction's time beside the annotation", () => {
    const root = temporaryRoot();
    const events: string[] = [];
    let cut: FaultPoint | null = null;
    let clock = Date.UTC(2026, 10, 30, 12, 0);
    const now = vi.spyOn(Date, "now").mockImplementation(() => {
      events.push("clock");
      return clock;
    });
    const value = store(root, (point) => {
      events.push(point);
      if (point === cut) throw new Error("cut before commit");
    });
    try {
      let current: ReturnType<SqliteAcceptedHistoryStore["commitAcceptance"]> | null = null;
      const selectors = [];
      for (const [sequence, origin] of REVISION_ORIGINS_V1.entries()) {
        clock += 60_000;
        events.length = 0;
        current = value.commitAcceptance(
          commitInput(sequence, current === null ? null : basisOf(current), { origin }),
        );
        // The time is read once, inside the accepting transaction.
        expect(events).toEqual([
          "before-begin",
          "after-begin",
          "after-object-inserts",
          "clock",
          "before-commit",
          "at-commit",
          "after-commit",
        ]);
        expect(current.acceptedAt).toBe(clock);
        const selector = {
          acceptedRevisionId: current.entry.acceptedRevision.acceptedRevisionId,
          acceptedRecordId: current.entry.acceptedRevision.acceptedRecordId,
        };
        selectors.push(selector);
        expect(value.annotations.annotation(selector)).toMatchObject({
          sequence,
          origin,
          acceptedAt: clock,
        });
      }
      // Opening is the opening's alone.
      expect(() =>
        value.commitAcceptance(commitInput(10, basisOf(current), { origin: "opening" })),
      ).toThrow(TypeError);
      // A rolled-back acceptance records no annotation and no time.
      cut = "before-commit";
      clock += 60_000;
      const rolledBack = commitInput(10, basisOf(current), { origin: "agent" });
      expect(() => value.commitAcceptance(rolledBack)).toThrow("cut before commit");
      cut = null;
      expect(
        value.annotations.annotation({
          acceptedRevisionId: rolledBack.entry.acceptedRevisionId,
          acceptedRecordId: rolledBack.entry.acceptedRecordId,
        }),
      ).toBeNull();
      clock += 60_000;
      const later = value.commitAcceptance(commitInput(10, basisOf(current), { origin: "agent" }));
      expect(later.acceptedAt).toBe(clock);
      value.close();
      const reopened = SqliteAcceptedHistoryStore.open(root);
      expect(
        reopened.annotations
          .historyPage({ limit: 20 })
          .entries.map((entry) => [entry.annotation.origin, entry.annotation.acceptedAt]),
      ).toEqual(
        [...REVISION_ORIGINS_V1, "agent"]
          .map((origin, index) => [
            origin,
            Date.UTC(2026, 10, 30, 12, 0) + (index + 1) * 60_000 + (index === 10 ? 60_000 : 0),
          ])
          .reverse(),
      );
      expect(reopened.annotations.initialAnnotation(selectors[3]!)?.origin).toBe("folder");
      reopened.close();
    } finally {
      now.mockRestore();
    }
  });

  it("uses exact idempotent receipts, stale edit checks, and observation-stable paging", () => {
    const root = temporaryRoot();
    const value = store(root);
    let current = value.commitAcceptance(commitInput(0, null));
    for (let sequence = 1; sequence < 3; sequence += 1)
      current = value.commitAcceptance(commitInput(sequence, basisOf(current)));
    const firstPage = value.annotations.historyPage({ limit: 1 });
    expect(firstPage.entries.map((entry) => entry.sequence)).toEqual([2]);
    const secondPage = value.annotations.historyPage({ limit: 1, cursor: firstPage.nextCursor! });
    expect(secondPage.entries.map((entry) => entry.sequence)).toEqual([1]);
    const selector = firstPage.entries[0]!.annotation.accepted;
    const initial = value.annotations.initialAnnotation(selector);
    const original = value.annotations.mutate("edit-a", {
      kind: "annotate-revision",
      selector,
      expectedVersion: 0,
      metadata: { title: "First edit" },
    });
    value.annotations.mutate("edit-b", {
      kind: "annotate-revision",
      selector,
      expectedVersion: 1,
      metadata: { title: "Second edit" },
    });
    expect(
      value.annotations.mutate("edit-a", {
        kind: "annotate-revision",
        selector,
        expectedVersion: 0,
        metadata: { title: "First edit" },
      }),
    ).toEqual(original);
    expect(value.annotations.annotation(selector)?.title).toBe("Second edit");
    expect(value.annotations.initialAnnotation(selector)).toEqual(initial);
    expect(value.annotations.initialAnnotation(selector)?.version).toBe(0);
    expect(() =>
      value.annotations.mutate("edit-c", {
        kind: "annotate-revision",
        selector,
        expectedVersion: 0,
        metadata: { title: "Stale" },
      }),
    ).toThrowError(HistoryMetadataError);
    expect(() =>
      value.annotations.historyPage({ limit: 1, cursor: firstPage.nextCursor! }),
    ).toThrowError(HistoryMetadataError);
    value.close();
    const reopened = SqliteAcceptedHistoryStore.open(root);
    expect(reopened.annotations.annotation(selector)?.title).toBe("Second edit");
    expect(reopened.annotations.initialAnnotation(selector)).toEqual(initial);
    reopened.close();
  });

  it("pages long annotations and exact milestone members within the control reply budget", () => {
    const value = store();
    const milestone = value.annotations.mutate("group", {
      kind: "create-milestone",
      title: "Group",
    }).value as { id: string };
    let basis: SqliteAcceptedHistoryCurrentBasis | null = null;
    const selectors: { acceptedRevisionId: string; acceptedRecordId: string }[] = [];
    for (let sequence = 0; sequence < 14; sequence += 1) {
      const input = commitInput(sequence, basis);
      basis = basisOf(
        value.commitAcceptance({
          ...input,
          revisionMetadata: {
            title: `Revision ${sequence}`,
            description: "x".repeat(4096),
            milestoneId: milestone.id,
            titleSource: "supplied",
            titleFormatVersion: null,
          },
        }),
      );
      selectors.push({
        acceptedRevisionId: input.entry.acceptedRevisionId,
        acceptedRecordId: input.entry.acceptedRecordId,
      });
    }
    const seen: number[] = [];
    let cursor: { observationVersion: number; beforeSequence: number } | undefined;
    do {
      const page = value.annotations.historyPage({
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      });
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(65536);
      if (seen.length === 0) expect(page.nextCursor).not.toBeNull();
      seen.push(...page.entries.map((entry) => entry.sequence));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual(Array.from({ length: 14 }, (_, index) => 13 - index));
    expect(value.annotations.milestone(milestone.id)?.memberCount).toBe(14);
    const first = value.annotations.milestoneMembersPage({ milestoneId: milestone.id, limit: 4 });
    expect(first.entries.map((entry) => entry.selector)).toEqual(selectors.slice(0, 4));
    expect(
      value.annotations
        .milestoneMembersPage({ milestoneId: milestone.id, limit: 100, cursor: first.nextCursor! })
        .entries.map((entry) => entry.selector),
    ).toEqual(selectors.slice(4));
    value.close();
  });

  it("pins restore source and title in a receipt and settles against durable provenance", () => {
    const value = store();
    const openingInput = commitInput(0, null);
    const opening = value.commitAcceptance(openingInput);
    const first = {
      acceptedRevisionId: openingInput.entry.acceptedRevisionId,
      acceptedRecordId: openingInput.entry.acceptedRecordId,
    };
    const create = value.annotations.mutate("create-restore", {
      kind: "create-milestone",
      title: "Original title",
    });
    const id = (create.value as { id: string }).id;
    value.annotations.mutate("finish-restore", {
      kind: "complete-milestone",
      milestoneId: id,
      expectedVersion: 0,
      target: first,
    });
    value.annotations.mutate("view-before-restore", { kind: "view-revision", selector: first });
    const bound = value.annotations.mutate("bind-restore-one", {
      kind: "bind-restore",
      source: { kind: "milestone", milestoneId: id },
    });
    expect(bound.value).toMatchObject({
      selectionGeneration: 1,
      current: first,
      target: first,
      provenance: {
        kind: "milestone",
        operationId: "bind-restore-one",
        milestoneTitle: "Original title",
      },
      metadata: { milestoneId: null },
    });
    value.annotations.mutate("rename-restore", {
      kind: "edit-milestone",
      milestoneId: id,
      expectedVersion: 1,
      title: "Changed title",
    });
    value.annotations.mutate("view-after-restore", { kind: "view-latest" });
    expect(
      value.annotations.mutate("bind-restore-one", {
        kind: "bind-restore",
        source: { kind: "milestone", milestoneId: id },
      }),
    ).toEqual(bound);
    const successorInput = commitInput(1, basisOf(opening));
    const second = {
      acceptedRevisionId: successorInput.entry.acceptedRevisionId,
      acceptedRecordId: successorInput.entry.acceptedRecordId,
    };
    value.commitAcceptance({
      ...successorInput,
      restoreProvenance: (bound.value as { provenance: never }).provenance,
      revisionMetadata: {
        title: "Restore milestone: Original title",
        description: null,
        milestoneId: null,
        titleSource: "generated",
        titleFormatVersion: 1,
      },
    });
    expect(value.annotations.restoreAcceptance("bind-restore-one")?.accepted).toEqual(second);
    value.annotations.mutate("edit-restore-title", {
      kind: "annotate-revision",
      selector: second,
      expectedVersion: 0,
      metadata: { title: "Later label" },
    });
    expect(value.annotations.restoreAcceptance("bind-restore-one")?.title).toBe(
      "Restore milestone: Original title",
    );
    const settle = {
      kind: "settle-restore" as const,
      restoreOperationId: "bind-restore-one",
      outcome: "accepted" as const,
      accepted: second,
      delivery: {
        sourceSynchronization: { kind: "synchronized" as const },
        application: { kind: "active" as const },
        servedPromotion: { kind: "held" as const },
      },
    };
    const settled = value.annotations.mutate("settle-restore-one", settle);
    expect(settled.value).toEqual({
      outcome: "accepted",
      target: first,
      targetSequence: 0,
      accepted: second,
      acceptedSequence: 1,
      revisionAnnotation: value.annotations.initialAnnotation(second),
      delivery: settle.delivery,
    });
    expect(value.annotations.mutate("settle-restore-one", settle)).toEqual(settled);
    expect(value.annotations.operationReceipt("settle-restore-one")).toEqual(settled);
    expect(() =>
      value.annotations.mutate("invalid-delivery", {
        ...settle,
        delivery: {
          ...settle.delivery,
          application: { kind: "active", detail: "not a phase kind" },
        },
      } as never),
    ).toThrow(/unknown field/);
    expect(value.annotations.operationReceipt("invalid-delivery")).toBeNull();
    value.close();
  });

  it("rolls back metadata before commit and replays a committed response loss", () => {
    const root = temporaryRoot();
    let cut: "before-commit" | "after-commit" | null = "before-commit";
    const value = store(root, (point) => {
      if (point === cut) throw new Error("lost metadata response");
    });
    expect(() =>
      value.annotations.mutate("create-fault", { kind: "create-milestone", title: "Safe" }),
    ).toThrow("lost metadata response");
    expect(value.annotations.milestonePage({ limit: 10 }).entries).toEqual([]);
    cut = "after-commit";
    expect(() =>
      value.annotations.mutate("create-fault", { kind: "create-milestone", title: "Safe" }),
    ).toThrow("lost metadata response");
    cut = null;
    const replay = value.annotations.mutate("create-fault", {
      kind: "create-milestone",
      title: "Safe",
    });
    expect(value.annotations.milestonePage({ limit: 10 }).entries).toHaveLength(1);
    expect(replay.value).toMatchObject({ title: "Safe" });
    value.close();
    const reopened = SqliteAcceptedHistoryStore.open(root);
    expect(reopened.annotations.operationReceipt("create-fault")).toEqual(replay);
    reopened.close();
  });

  it("the read-only open refuses another user_version as an invalid closure", async () => {
    const root = temporaryRoot();
    const value = store(root);
    value.commitAcceptance(commitInput(0, null));
    value.close();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database.exec("PRAGMA user_version=999");
    database.close();
    await expect(openAcceptedProjectHistoryReadOnlyInternal(root)).rejects.toMatchObject({
      diagnostics: [
        { code: "KST_HISTORY_INTEGRITY_FAILED", repair: { params: { reason: "corrupt-closure" } } },
      ],
    });
  });
});

// The Node writer stores a row of 4 KB or more as a zstd frame (level 3, content checksum) when
// that is smaller; ids stay the hashes of the raw bytes. The browser writes and reads raw rows only.
describe("compressed canonical object rows", () => {
  /** Compressible bytes of exactly `length`. */
  const text = (length: number, seed = "row") =>
    new TextEncoder()
      .encode(`${seed} `.repeat(Math.ceil(length / (seed.length + 1))))
      .slice(0, length);
  const piece = (bytes: Uint8Array) =>
    sqliteAcceptedHistoryDurableObject(
      admitDurableCanonicalObjectForStaging({
        family: "artifact-piece",
        id: hashCanonicalId("b3:", bytes),
        bytes,
      }),
    );
  const source = (bytes: Uint8Array) =>
    sqliteAcceptedHistoryObject({ kind: "source", roots: [], bytes });
  const rows = (root: string) => {
    const database = new DatabaseSync(join(root, "history.sqlite"), { readOnly: true });
    try {
      return new Map(
        (
          database.prepare("SELECT object_id, codec, bytes FROM canonical_objects").all() as {
            object_id: string;
            codec: string;
            bytes: Uint8Array;
          }[]
        ).map((row) => [row.object_id, { codec: row.codec, bytes: row.bytes }]),
      );
    } finally {
      database.close();
    }
  };
  const tamper = (root: string, objectId: string, codec: string, bytes: Uint8Array) => {
    const database = new DatabaseSync(join(root, "history.sqlite"));
    try {
      expect(
        database
          .prepare("UPDATE canonical_objects SET codec = ?, bytes = ? WHERE object_id = ?")
          .run(codec, bytes, objectId).changes,
      ).toBe(1);
    } finally {
      database.close();
    }
  };
  const random = (length: number) => {
    const bytes = new Uint8Array(length);
    for (let offset = 0; offset < length; offset += 65_536)
      crypto.getRandomValues(bytes.subarray(offset, offset + 65_536));
    return bytes;
  };

  it("compresses rows of 4 KB or more that zstd shrinks after the commit and reads them back raw", async () => {
    const root = temporaryRoot();
    const value = store(root);
    const below = piece(text(4_095, "below"));
    const at = piece(text(4_096, "at"));
    const incompressible = piece(random(65_536));
    const object = source(text(32_768, "manifest"));
    const opening = commitInput(0, null);
    value.commitAcceptance({
      ...opening,
      objects: [...opening.objects, below, at, incompressible, object],
    });
    // The acceptance commits every row raw; reads see the same bytes before and after the rewrite.
    for (const row of [below, at, incompressible, object])
      expect(rows(root).get(row.objectId)?.codec).toBe(row.codec);
    expect(value.hasUncompressedRows()).toBe(true);
    const frames = await value.compressCommittedRows();
    expect(frames.map(({ row }) => row.objectId).sort()).toEqual(
      [at, incompressible, object].map((row) => row.objectId).sort(),
    );
    value.writeCompressedRows(frames);
    expect(value.hasUncompressedRows()).toBe(false);
    for (const row of [below, at, incompressible, object])
      expect(value.readObject(row)).toEqual({ codec: row.codec, bytes: row.bytes });
    const stored = rows(root);
    expect(stored.get(below.objectId)?.codec).toBe("artifact-piece/1");
    expect(stored.get(incompressible.objectId)?.codec).toBe("artifact-piece/1");
    expect(stored.get(opening.objects[0]!.objectId)?.codec).toBe("accepted-history-object/1");
    expect(stored.get(at.objectId)?.codec).toBe("artifact-piece+zstd/1");
    expect(stored.get(object.objectId)?.codec).toBe("accepted-history-object+zstd/1");
    for (const compressed of [at, object]) {
      const row = stored.get(compressed.objectId)!.bytes;
      expect(row.byteLength).toBeLessThan(compressed.bytes.byteLength / 4);
      // A zstd frame whose header sets Content_Checksum_flag.
      expect([...row.subarray(0, 4)]).toEqual([0x28, 0xb5, 0x2f, 0xfd]);
      expect(row[4]! & 0x04).toBe(0x04);
    }
    value.close();
    const reopened = SqliteAcceptedHistoryStore.open(root);
    for (const row of [below, at, incompressible, object]) {
      expect(reopened.readObject(row)).toEqual({ codec: row.codec, bytes: row.bytes });
    }
    expect(reopened.readVerifiedObject({ ...at, codec: "artifact-piece/1" })?.object.bytes).toEqual(
      at.bytes,
    );
    expect(reopened.readStoredHistoryObject(object.objectId)?.bytes).toEqual(
      text(32_768, "manifest"),
    );
    reopened.close();
  });

  it("leaves a crash before the rewrite with raw rows that read, verify and dedup", () => {
    const root = temporaryRoot();
    const value = store(root);
    const bytes = text(65_536, "crash");
    const opening = commitInput(0, null);
    const accepted = value.commitAcceptance({
      ...opening,
      objects: [...opening.objects, piece(bytes)],
    });
    // The process dies after the COMMIT, before any rewrite: its database and WAL as they are.
    const crashed = temporaryRoot();
    mkdirSync(crashed, { recursive: true });
    for (const name of ["history.sqlite", "history.sqlite-wal"])
      copyFileSync(join(root, name), join(crashed, name));
    value.close();
    const id = hashCanonicalId("b3:", bytes);
    expect(rows(crashed).get(id)).toEqual({ codec: "artifact-piece/1", bytes });
    const reopened = SqliteAcceptedHistoryStore.open(crashed);
    try {
      expect(reopened.readCurrentSnapshot()?.entry.entryId).toBe(accepted.entry.entryId);
      expect(
        reopened.readVerifiedObject({
          namespace: "artifact-piece",
          objectId: id,
          codec: "artifact-piece/1",
        })?.object.bytes,
      ).toEqual(bytes);
      // The reopened writer finds the raw row stored and compares it; nothing waits to compress.
      const successor = commitInput(1, basisOf(accepted));
      reopened.commitAcceptance({ ...successor, objects: [...successor.objects, piece(bytes)] });
      expect(reopened.hasUncompressedRows()).toBe(false);
    } finally {
      reopened.close();
    }
    expect(rows(crashed).get(id)).toEqual({ codec: "artifact-piece/1", bytes });
    // The clean close rewrote the first store's row.
    expect(rows(root).get(id)?.codec).toBe("artifact-piece+zstd/1");
  });

  it("leaves a crash after the rewrite, before a checkpoint, with a zstd row that reads raw", async () => {
    const root = temporaryRoot();
    const value = store(root);
    const bytes = text(65_536, "rewritten");
    const opening = commitInput(0, null);
    value.commitAcceptance({ ...opening, objects: [...opening.objects, piece(bytes)] });
    value.writeCompressedRows(await value.compressCommittedRows());
    // The rewrite's frames are only in the WAL: the process dies before any checkpoint.
    const crashed = temporaryRoot();
    mkdirSync(crashed, { recursive: true });
    for (const name of ["history.sqlite", "history.sqlite-wal"])
      copyFileSync(join(root, name), join(crashed, name));
    value.close();
    const id = hashCanonicalId("b3:", bytes);
    expect(rows(crashed).get(id)?.codec).toBe("artifact-piece+zstd/1");
    const reopened = SqliteAcceptedHistoryStore.open(crashed);
    try {
      expect(reopened.readObject({ namespace: "artifact-piece", objectId: id })).toEqual({
        codec: "artifact-piece/1",
        bytes,
      });
      expect(
        reopened.readVerifiedObject({
          namespace: "artifact-piece",
          objectId: id,
          codec: "artifact-piece/1",
        })?.object.bytes,
      ).toEqual(bytes);
    } finally {
      reopened.close();
    }
  });

  it("stores a compressed row once across revisions and compares it raw after reopen", () => {
    const root = temporaryRoot();
    const bytes = text(65_536, "shared");
    const first = store(root);
    const opening = commitInput(0, null);
    const accepted = first.commitAcceptance({
      ...opening,
      objects: [...opening.objects, piece(bytes)],
    });
    first.close();
    // A fresh process holds no verified copy: the commit inserts, conflicts and decompresses the
    // stored row to compare it with the supplied bytes.
    const second = SqliteAcceptedHistoryStore.open(root);
    const successor = commitInput(1, basisOf(accepted));
    const before = second.workSnapshot();
    second.commitAcceptance({ ...successor, objects: [...successor.objects, piece(bytes)] });
    expect(second.workSnapshot().objectsWritten - before.objectsWritten).toBe(0);
    second.close();
    const stored = rows(root);
    expect(stored.get(hashCanonicalId("b3:", bytes))?.codec).toBe("artifact-piece+zstd/1");
    expect([...stored.keys()].filter((id) => id.startsWith("b3:"))).toHaveLength(1);
  });

  it("refuses a compressed row whose frame is damaged or decodes to other bytes", async () => {
    const root = temporaryRoot();
    const value = store(root);
    const bytes = text(65_536, "damaged");
    const row = piece(bytes);
    const opening = commitInput(0, null);
    value.commitAcceptance({ ...opening, objects: [...opening.objects, row] });
    value.close();
    const frame = rows(root).get(row.objectId)!.bytes;
    const flipped = Uint8Array.from(frame);
    flipped[Math.floor(flipped.byteLength / 2)]! ^= 0x10;
    const { zstdCompressSync } = await import("node:zlib");
    // The frame checksum refuses a damaged or truncated frame at the read.
    for (const damaged of [flipped, frame.subarray(0, frame.byteLength - 1)]) {
      tamper(root, row.objectId, "artifact-piece+zstd/1", damaged);
      const reopened = SqliteAcceptedHistoryStore.open(root);
      try {
        expect(() => reopened.readObject(row)).toThrow(SqliteAcceptedHistoryIntegrityError);
        expect(() => reopened.readObject(row)).toThrow(
          expect.objectContaining({ reason: "corrupt" }),
        );
      } finally {
        reopened.close();
      }
    }
    // A well-formed frame of other bytes decompresses; the verified read's id hash refuses it.
    const other = text(65_536, "another");
    tamper(root, row.objectId, "artifact-piece+zstd/1", new Uint8Array(zstdCompressSync(other)));
    const substituted = SqliteAcceptedHistoryStore.open(root);
    try {
      expect(substituted.readObject(row)?.bytes).toEqual(other);
      expect(() => substituted.readVerifiedObject({ ...row, codec: "artifact-piece/1" })).toThrow(
        DurableObjectIntegrityError,
      );
    } finally {
      substituted.close();
    }
  });

  it("gives a small decompressed row a buffer of exactly its length", () => {
    const root = temporaryRoot();
    const value = store(root);
    const row = piece(text(5_000, "small"));
    const opening = commitInput(0, null);
    value.commitAcceptance({ ...opening, objects: [...opening.objects, row] });
    value.close();
    expect(rows(root).get(row.objectId)?.codec).toBe("artifact-piece+zstd/1");
    const reopened = SqliteAcceptedHistoryStore.open(root);
    try {
      const read = reopened.readObject(row)!.bytes;
      expect(read).toEqual(row.bytes);
      expect(read.buffer.byteLength).toBe(read.byteLength);
    } finally {
      reopened.close();
    }
  });

  it("stores a row larger than the read cap (17 MiB) raw", () => {
    const root = temporaryRoot();
    const value = store(root);
    const cap = 17 * 1024 * 1024;
    // History stages admitted artifact pieces without the 16 MiB object check.
    const staged = (bytes: Uint8Array) =>
      sqliteAcceptedHistoryDurableObject(
        stageVerifiedArtifactPiece({
          family: "artifact-piece",
          id: hashCanonicalId("b3:", bytes),
          bytes,
        }),
      );
    const atCap = staged(text(cap, "cap"));
    const overCap = staged(text(cap + 1, "over"));
    const opening = commitInput(0, null);
    const objects = [...opening.objects, atCap, overCap];
    value.commitAcceptance(
      { ...opening, objects },
      issuedSqliteAcceptedHistoryObjectPositions(objects),
    );
    value.close();
    const stored = rows(root);
    expect(stored.get(atCap.objectId)?.codec).toBe("artifact-piece+zstd/1");
    expect(stored.get(overCap.objectId)?.codec).toBe("artifact-piece/1");
    const reopened = SqliteAcceptedHistoryStore.open(root);
    try {
      expect(reopened.readObject(atCap)?.bytes.byteLength).toBe(cap);
      expect(reopened.readObject(overCap)?.bytes.byteLength).toBe(cap + 1);
    } finally {
      reopened.close();
    }
  });

  it("dedups across codecs: a compressing writer keeps a raw row, a raw writer a zstd row", async () => {
    const identity = { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" } as const;
    const bytes = text(65_536, "mixed");
    // A raw row, written by a raw-rows store, then supplied again to a compressing writer: the
    // writer finds the id stored and compares it without compressing.
    const rawRoot = temporaryRoot();
    const raw = SqliteAcceptedHistoryStore.create(rawRoot, identity, nodeAcceptedHistoryDatabase, {
      rawRows: true,
    });
    const opening = commitInput(0, null);
    const accepted = raw.commitAcceptance({
      ...opening,
      objects: [...opening.objects, piece(bytes)],
    });
    raw.close();
    const compressing = SqliteAcceptedHistoryStore.open(rawRoot);
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    global.__karstWorkSinkV1 = {
      count: (name: string, amount = 1) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1),
      mark: () => undefined,
    };
    try {
      const successor = commitInput(1, basisOf(accepted));
      compressing.commitAcceptance({ ...successor, objects: [...successor.objects, piece(bytes)] });
    } finally {
      delete global.__karstWorkSinkV1;
      compressing.close();
    }
    expect(counts.get("history.sqlite.row-compress")).toBeUndefined();
    // The record object and the piece, both stored and not resident, are read back.
    expect(counts.get("history.sqlite.commit.object-selects")).toBe(2);
    expect(rows(rawRoot).get(hashCanonicalId("b3:", bytes))).toEqual({
      codec: "artifact-piece/1",
      bytes,
    });

    // A zstd row read back by a raw-rows writer, which decompresses it to compare.
    const zstdRoot = temporaryRoot();
    const rawWriter = SqliteAcceptedHistoryStore.create(
      zstdRoot,
      identity,
      nodeAcceptedHistoryDatabase,
      { rawRows: true },
    );
    const { constants, zstdCompressSync } = await import("node:zlib");
    const database = new DatabaseSync(join(zstdRoot, "history.sqlite"));
    database
      .prepare(
        "INSERT INTO canonical_objects (namespace, object_id, codec, bytes) VALUES (?, ?, ?, ?)",
      )
      .run(
        "artifact-piece",
        hashCanonicalId("b3:", bytes),
        "artifact-piece+zstd/1",
        zstdCompressSync(bytes, { params: { [constants.ZSTD_c_checksumFlag]: 1 } }),
      );
    database.close();
    const first = commitInput(0, null);
    const before = rawWriter.workSnapshot();
    rawWriter.commitAcceptance({ ...first, objects: [...first.objects, piece(bytes)] });
    expect(rawWriter.workSnapshot().objectsReused - before.objectsReused).toBe(1);
    rawWriter.close();
    expect(rows(zstdRoot).get(hashCanonicalId("b3:", bytes))?.codec).toBe("artifact-piece+zstd/1");
  });

  it("keeps rows raw in a store created for raw rows (the starter seed)", () => {
    const root = temporaryRoot();
    const value = SqliteAcceptedHistoryStore.create(
      root,
      { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" },
      nodeAcceptedHistoryDatabase,
      { rawRows: true },
    );
    const row = piece(text(65_536, "seed"));
    const opening = commitInput(0, null);
    value.commitAcceptance({ ...opening, objects: [...opening.objects, row] });
    value.close();
    expect(rows(root).get(row.objectId)).toEqual({ codec: "artifact-piece/1", bytes: row.bytes });
  });

  it("writes raw rows in the browser and refuses a compressed one as an unsupported codec", async () => {
    const root = temporaryRoot();
    const browser = nodeBackedBrowserHistoryDatabase();
    const value = SqliteAcceptedHistoryStore.create(
      root,
      { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" },
      browser.database,
    );
    const bytes = text(65_536, "browser");
    const row = piece(bytes);
    const opening = commitInput(0, null);
    value.commitAcceptance({ ...opening, objects: [...opening.objects, row] });
    value.close();
    expect(rows(root).get(row.objectId)).toEqual({ codec: "artifact-piece/1", bytes });
    const { zstdCompressSync } = await import("node:zlib");
    tamper(root, row.objectId, "artifact-piece+zstd/1", new Uint8Array(zstdCompressSync(bytes)));
    const reopened = SqliteAcceptedHistoryStore.open(root, undefined, browser.database);
    try {
      expect(() => reopened.readObject(row)).toThrow(
        "accepted history canonical object codec is unsupported",
      );
      expect(() => reopened.readObject(row)).toThrow(
        expect.objectContaining({ reason: "corrupt" }),
      );
    } finally {
      reopened.close();
    }
  });
});

describe("catalog records", () => {
  const row = (key: string): CatalogRecordRowV1 => {
    const text = catalogRecordTextV1({
      id: `i:${key}`,
      item: "library:CollectionPage",
      version: `v:${"a".repeat(32)}`,
      seal: `b3:${"b".repeat(32)}`,
      fills: {},
    });
    return { digest: catalogRecordDigestOfTextV1(text), text };
  };
  const open = (root: string) =>
    createAcceptedProjectHistory({ store: SqliteAcceptedHistoryStore.open(root) });
  const hashes = vi.mocked(catalogRecordDigestOfTextV1);

  it("reads written rows back after reopen and from a read-only open; an absent digest is absent", async () => {
    const root = temporaryRoot();
    store(root).close();
    const [one, two] = [row("one"), row("two")];
    let history = open(root);
    await history.writeCatalogRecords([one, two]);
    // A stored digest keeps its row.
    await history.writeCatalogRecords([one]);
    await history.close();
    const expected = new Map([
      [one.digest, JSON.parse(one.text)],
      [two.digest, JSON.parse(two.text)],
    ]);
    const absent = row("absent").digest;
    history = open(root);
    expect(history.readCatalogRecords([one.digest, absent, two.digest])).toEqual(expected);
    await history.close();
    const readOnly = await openAcceptedProjectHistoryReadOnlyInternal(root);
    expect(readOnly.readCatalogRecords([one.digest, two.digest, absent])).toEqual(expected);
    await readOnly.close();
  });

  it("holds a row whose bytes do not hash to its digest with KST_HISTORY_INTEGRITY_FAILED divergent-closure", async () => {
    const root = temporaryRoot();
    store(root).close();
    const one = row("one");
    let history = open(root);
    await history.writeCatalogRecords([one]);
    await history.close();
    const database = new DatabaseSync(join(root, "history.sqlite"));
    database
      .prepare("UPDATE catalog_records SET bytes = ? WHERE digest = ?")
      .run(new TextEncoder().encode(row("other").text), one.digest);
    database.close();
    history = open(root);
    expect(() => history.readCatalogRecords([one.digest])).toThrow(
      expect.objectContaining({
        code: "KST_HISTORY_INTEGRITY_FAILED",
        repair: {
          id: "report-system-fault",
          params: {
            component: "accepted-history-integrity",
            reason: "divergent-closure",
            artifactId: one.digest,
          },
        },
      }),
    );
    await history.close();
  });

  it("refuses a write whose text does not hash to its digest and stores none of its rows", async () => {
    const root = temporaryRoot();
    store(root).close();
    const history = open(root);
    const [one, two] = [row("one"), row("two")];
    await expect(
      history.writeCatalogRecords([one, { digest: two.digest, text: one.text }]),
    ).rejects.toMatchObject({ code: "KST_AUTHORING_COORDINATION_FAILED" });
    expect(history.readCatalogRecords([one.digest, two.digest]).size).toBe(0);
    await history.close();
  });

  it("propagates a failed write and stores none of its rows", async () => {
    const browser = nodeBackedBrowserHistoryDatabase();
    const root = temporaryRoot();
    const history = createAcceptedProjectHistory({
      store: SqliteAcceptedHistoryStore.create(
        root,
        { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" },
        browser.database,
      ),
    });
    const [one, two] = [row("one"), row("two")];
    browser.failNext((sql) => sql.includes("INSERT OR IGNORE INTO catalog_records"));
    await expect(history.writeCatalogRecords([one, two])).rejects.toMatchObject({
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
    });
    expect(history.readCatalogRecords([one.digest, two.digest]).size).toBe(0);
    await history.writeCatalogRecords([one, two]);
    expect(history.readCatalogRecords([one.digest, two.digest]).size).toBe(2);
    await history.close();
  });

  it("a write commits under journal_mode=WAL and synchronous=NORMAL, on Node and in the browser", async () => {
    /** Each COMMIT's journal mode and synchronous level, read on the committing connection. */
    const recording = (
      inner: AcceptedHistoryDatabase,
      commits: unknown[],
    ): AcceptedHistoryDatabase => ({
      ...inner,
      open(path, mode) {
        const connection = inner.open(path, mode);
        return {
          exec(sql) {
            if (sql === "COMMIT")
              commits.push({
                ...connection.prepare("PRAGMA journal_mode").get(),
                ...connection.prepare("PRAGMA synchronous").get(),
              });
            connection.exec(sql);
          },
          prepare: (sql) => connection.prepare(sql),
          close: () => connection.close(),
        };
      },
    });
    const root = temporaryRoot();
    store(root).close();
    const browser = nodeBackedBrowserHistoryDatabase();
    const browserRoot = temporaryRoot();
    SqliteAcceptedHistoryStore.create(
      browserRoot,
      { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" },
      browser.database,
    ).close();
    for (const [historyRoot, database] of [
      [root, nodeAcceptedHistoryDatabase],
      [browserRoot, browser.database],
    ] as const) {
      const commits: unknown[] = [];
      const history = createAcceptedProjectHistory({
        store: SqliteAcceptedHistoryStore.open(
          historyRoot,
          undefined,
          recording(database, commits),
        ),
      });
      await history.writeCatalogRecords([row("one")]);
      expect(commits).toEqual([{ journal_mode: "wal", synchronous: 1 }]);
      expect(history.readCatalogRecords([row("one").digest]).size).toBe(1);
      await history.close();
    }
  });

  it("hashes each row once per process: a repeated or post-write read does not rehash", async () => {
    const root = temporaryRoot();
    store(root).close();
    const [one, two] = [row("one"), row("two")];
    let history = open(root);
    hashes.mockClear();
    await history.writeCatalogRecords([one, two]);
    expect(hashes).toHaveBeenCalledTimes(2);
    expect(history.readCatalogRecords([one.digest, two.digest]).size).toBe(2);
    expect(hashes).toHaveBeenCalledTimes(2);
    await history.close();

    history = open(root);
    hashes.mockClear();
    expect(history.readCatalogRecords([one.digest]).size).toBe(1);
    expect(history.readCatalogRecords([one.digest, two.digest]).size).toBe(2);
    expect(history.readCatalogRecords([one.digest, two.digest]).size).toBe(2);
    expect(hashes).toHaveBeenCalledTimes(2);
    await history.close();
  });
});

describe("retained roster and certificate decoding", () => {
  const head = (seq: number) => ({
    sessionId: "decode-session",
    walEpoch: "decode-epoch",
    seq,
    projectId: hashCanonicalId("npr2_b3:", new Uint8Array([seq])) as never,
  });
  const certificateDecodes = vi.mocked(decodeAcceptedProjectCorrespondence);

  it("loads retained roster indices from their canonical module parts and refuses tampered bytes", () => {
    const roster = authoredSiteRoster({ revision: 1, head: head(41), rows: [] });
    const bytes = encodeAuthoredSiteRosterIndexV1(roster);
    const parts = partTreeObjectsV1(authoredSiteRosterTreeV1(roster)).parts;
    const partBytes = new Map<string, Uint8Array>(parts.map((part) => [part.partId, part.bytes]));
    const load = (id: string) => partBytes.get(id);
    const first = decodeRetainedAuthoredSiteRoster(bytes, load);
    const again = decodeRetainedAuthoredSiteRoster(Uint8Array.from(bytes), load);
    const admitted = admitDurableCanonicalObject({
      family: "authored-site-roster",
      id: first.rosterId,
      bytes: Uint8Array.from(bytes),
    });
    expect(admitted.bytes).toEqual(bytes);
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
    expect(Object.isFrozen(again) && Object.isFrozen(again.rows)).toBe(true);

    const otherRoster = authoredSiteRoster({ revision: 1, head: head(42), rows: [] });
    const other = encodeAuthoredSiteRosterIndexV1(otherRoster);
    expect(decodeRetainedAuthoredSiteRoster(other, () => undefined).head.seq).toBe(42);

    // The index carrier owns its parsed fields; caller mutation cannot change a prior value.
    const carrier = Uint8Array.from(bytes);
    carrier[carrier.length - 1] ^= 1;
    expect(() => decodeAuthoredSiteRosterIndexV1(carrier)).toThrow();
    expect(decodeRetainedAuthoredSiteRoster(bytes, load)).toEqual(first);
  });

  it("admits roster module parts as separate durable objects", () => {
    const rows = [
      {
        kind: "statement",
        ref: { container: { kind: "module", modulePath: "src/App.tsx" }, siteId: "s0" },
        sourceParent: null,
        occurrencePath: [{ parentKind: "Module", role: "statement", index: 0 }],
        contentId: hashCanonicalId("b3:", new TextEncoder().encode("statement")) as `b3:${string}`,
        span: { start: 0, end: 1 },
        nfKind: "ExprStmt",
      },
    ] as const;
    const roster = authoredSiteRoster({ revision: 1, head: head(43), rows });
    const part = partTreeObjectsV1(authoredSiteRosterTreeV1(roster)).parts[0]!;
    const durable = encodeDurableProgramObject({
      family: "authored-site-roster-part",
      value: part,
    });
    const admitted = admitDurableCanonicalObject({
      ...durable,
      bytes: Uint8Array.from(durable.bytes),
    });
    const copied = { ...part, bytes: part.bytes };
    expect(
      encodeDurableProgramObject({ family: "authored-site-roster-part", value: copied }),
    ).toEqual(durable);
    copied.bytes[copied.bytes.length - 1] ^= 1;
    expect(() =>
      encodeDurableProgramObject({ family: "authored-site-roster-part", value: copied }),
    ).toThrow();
    expect(
      encodeDurableProgramObject({ family: "authored-site-roster-part", value: part }),
    ).toEqual(durable);

    expect(admitted.id).toBe(part.partId);
    expect(admitted.bytes).toEqual(part.bytes);
    expect(decodeAuthoredSiteRosterPartV1(admitted.bytes, admitted.id).modulePath).toBe(
      "src/App.tsx",
    );
    expect(
      decodeRetainedAuthoredSiteRoster(encodeAuthoredSiteRosterIndexV1(roster), (id) =>
        id === part.partId ? admitted.bytes : undefined,
      ),
    ).toEqual(roster);

    const program = programAuthoredSiteRosterV1({
      basis: {
        kind: "program",
        programId: "demo",
        revisionId: null,
        sourceId: hashCanonicalId(
          "b3:",
          new TextEncoder().encode("program source"),
        ) as `b3:${string}`,
      },
      rows,
    });
    const programIndex = admitDurableCanonicalObject(
      encodeDurableProgramObject({
        family: "authored-site-roster",
        value: program,
      }),
    );
    const programPart = partTreeObjectsV1(authoredSiteRosterTreeV1(program)).parts[0]!;
    const programDurablePart = admitDurableCanonicalObject(
      encodeDurableProgramObject({
        family: "authored-site-roster-part",
        value: programPart,
      }),
    );
    expect(
      decodeSourceAuthoredSiteRosterV1(programIndex.bytes, (id) =>
        id === programPart.partId ? programDurablePart.bytes : undefined,
      ),
    ).toEqual(program);
  });

  // A load decodes each index once and hands the value to its readers on the loaded material
  // (accepted-project-history.contract.test.ts), so the decode keeps no cache.
  it("decodes a correspondence index without its matcher rows and refuses changed bytes", () => {
    const previous = authoredSiteRoster({ revision: 1, head: head(51), rows: [] });
    const next = authoredSiteRoster({ revision: 1, head: head(52), rows: [] });
    const bytes = encodeAcceptedProjectCorrespondence(
      acceptedProjectCorrespondence({
        fromHead: previous.head,
        toHead: next.head,
        previousRosterId: previous.rosterId,
        nextRosterId: next.rosterId,
        declarations: [],
        authoredSites: [],
      }),
    );
    certificateDecodes.mockClear();
    const first = decodeRetainedAcceptedProjectCorrespondence(bytes, () => undefined);
    expect(certificateDecodes).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveProperty("authoredSites");
    expect(
      decodeRetainedAcceptedProjectCorrespondence(Uint8Array.from(bytes), () => undefined),
    ).toEqual(first);

    const tampered = Uint8Array.from(bytes);
    tampered[0] ^= 1;
    expect(() => decodeRetainedAcceptedProjectCorrespondence(tampered, () => undefined)).toThrow();
  });
});

describe("SQLite analysis snapshot writes", () => {
  const NAMESPACE = "project-analysis-entry";
  const entryOf = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    return { objectId: hashCanonicalId("b3:", bytes), bytes };
  };
  const snapshotOf = (texts: readonly string[], accepted = commitInput(0, null).entry) => {
    const rootBytes = new TextEncoder().encode(JSON.stringify(texts));
    return {
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      derivationContextId: "context",
      epoch: "project-analysis/test",
      rootId: hashCanonicalId("b3:", rootBytes),
      rootBytes,
      namespace: NAMESPACE,
      codec: "project-analysis-entry/test",
      entries: texts.map(entryOf),
    };
  };
  const storedIds = (root: string) => {
    const database = new DatabaseSync(join(root, "history.sqlite"), { readOnly: true });
    try {
      return (
        database
          .prepare(
            "SELECT namespace, object_id FROM canonical_objects WHERE namespace LIKE 'project-analysis%' " +
              "ORDER BY namespace, object_id",
          )
          .all() as { namespace: string; object_id: string }[]
      ).map((row) => `${row.namespace} ${row.object_id}`);
    } finally {
      database.close();
    }
  };
  const expected = (texts: readonly string[]) =>
    texts.map((text) => `${NAMESPACE} ${entryOf(text).objectId}`).sort();
  const rootOf = (value: SqliteAcceptedHistoryStore) => {
    const accepted = commitInput(0, null).entry;
    const stored = value.readAnalysisSnapshot({ ...accepted, namespace: NAMESPACE });
    return stored === null ? null : new TextDecoder().decode(stored.rootBytes);
  };

  it("inserts only new entries and deletes only dropped ones", () => {
    const root = temporaryRoot();
    const value = store(root);
    value.commitAcceptance(commitInput(0, null));
    expect(value.writeAnalysisSnapshot(snapshotOf(["a", "b", "c"]))).toBe("written");
    expect(storedIds(root)).toEqual(expected(["a", "b", "c"]));
    const first = value.workSnapshot();
    expect(first.analysisPagesWritten).toBe(3);
    expect(value.writeAnalysisSnapshot(snapshotOf(["b", "c", "d", "d"]))).toBe("written");
    const second = value.workSnapshot();
    expect(second.analysisPagesWritten - first.analysisPagesWritten).toBe(1);
    expect(second.analysisPagesReused - first.analysisPagesReused).toBe(2);
    expect(storedIds(root)).toEqual(expected(["b", "c", "d"]));
    expect(rootOf(value)).toBe(JSON.stringify(["b", "c", "d", "d"]));
    // A snapshot of a revision that is no longer current changes nothing.
    expect(value.writeAnalysisSnapshot(snapshotOf(["e"], commitInput(1, null).entry))).toBe(
      "stale",
    );
    expect(storedIds(root)).toEqual(expected(["b", "c", "d"]));
    value.close();
  });

  it("stores a large entry as a smaller zstd row and reads its raw bytes back", () => {
    const root = temporaryRoot();
    const value = store(root);
    value.commitAcceptance(commitInput(0, null));
    const large = `${"analysis ".repeat(1_000)}end`;
    expect(value.writeAnalysisSnapshot(snapshotOf(["small", large]))).toBe("written");
    const database = new DatabaseSync(join(root, "history.sqlite"), { readOnly: true });
    try {
      const rows = database
        .prepare(
          "SELECT object_id, codec, length(bytes) AS size FROM canonical_objects WHERE namespace = ?",
        )
        .all(NAMESPACE) as { object_id: string; codec: string; size: number }[];
      const byId = new Map(rows.map((row) => [row.object_id, row]));
      expect(byId.get(entryOf("small").objectId)?.codec).toBe("project-analysis-entry/test");
      const stored = byId.get(entryOf(large).objectId)!;
      expect(stored.codec).toBe("project-analysis-entry/test+zstd");
      expect(stored.size).toBeLessThan(large.length / 10);
    } finally {
      database.close();
    }
    const read = value.readAnalysisSnapshot({
      ...commitInput(0, null).entry,
      namespace: NAMESPACE,
    });
    expect(new TextDecoder().decode(read!.readEntry(entryOf(large).objectId)!)).toBe(large);
    expect(new TextDecoder().decode(read!.readEntry(entryOf("small").objectId)!)).toBe("small");
    // A damaged frame fails its checksum: the entry is refused, never read as other bytes.
    const writer = new DatabaseSync(join(root, "history.sqlite"));
    try {
      const row = writer
        .prepare("SELECT bytes FROM canonical_objects WHERE namespace = ? AND object_id = ?")
        .get(NAMESPACE, entryOf(large).objectId) as { bytes: Uint8Array };
      const damaged = Uint8Array.from(row.bytes);
      damaged[damaged.length - 6]! ^= 1;
      writer
        .prepare("UPDATE canonical_objects SET bytes = ? WHERE namespace = ? AND object_id = ?")
        .run(damaged, NAMESPACE, entryOf(large).objectId);
    } finally {
      writer.close();
    }
    expect(() => read!.readEntry(entryOf(large).objectId)).toThrow("does not decompress");
    value.close();
  });

  it("keeps the previous snapshot when a write fails and reads the stored ids again after it", () => {
    const root = temporaryRoot();
    const value = store(root);
    value.commitAcceptance(commitInput(0, null));
    expect(value.writeAnalysisSnapshot(snapshotOf(["a", "b"]))).toBe("written");
    const failing = snapshotOf(["c", "d"]);
    // The second insert fails after the first went in: the transaction rolls both back.
    const broken = {
      ...failing,
      entries: [
        failing.entries[0]!,
        {
          objectId: failing.entries[1]!.objectId,
          get bytes(): Uint8Array {
            throw new Error("interrupted flush");
          },
        },
      ],
    };
    expect(() => value.writeAnalysisSnapshot(broken)).toThrow("interrupted flush");
    expect(storedIds(root)).toEqual(expected(["a", "b"]));
    expect(rootOf(value)).toBe(JSON.stringify(["a", "b"]));
    // Another connection removes a stored entry; the store forgot its ids, so it writes it again.
    const external = new DatabaseSync(join(root, "history.sqlite"));
    external
      .prepare("DELETE FROM canonical_objects WHERE namespace = ? AND object_id = ?")
      .run(NAMESPACE, entryOf("a").objectId);
    external.close();
    expect(value.writeAnalysisSnapshot(snapshotOf(["a", "c"]))).toBe("written");
    expect(storedIds(root)).toEqual(expected(["a", "c"]));
    value.close();
    // A reopened store reads the stored ids on its first write.
    const reopened = SqliteAcceptedHistoryStore.open(root);
    expect(reopened.writeAnalysisSnapshot(snapshotOf(["c", "e"]))).toBe("written");
    expect(reopened.workSnapshot().analysisPagesWritten).toBe(1);
    expect(storedIds(root)).toEqual(expected(["c", "e"]));
    reopened.close();
  });
});

describe("SQLite WAL checkpoint policy", () => {
  // A checkpoint copies WAL pages into the main file, so its size shows whether one ran.
  const mainFileBytes = (root: string) => statSync(join(root, "history.sqlite")).size;
  // `count` one-page entries.
  const snapshotOf = (count: number) => {
    const accepted = commitInput(0, null).entry;
    const entries = Array.from({ length: count }, (_, index) => {
      const bytes = new TextEncoder().encode(`${index}:${"x".repeat(3_900)}`);
      return { objectId: hashCanonicalId("b3:", bytes), bytes };
    });
    const rootBytes = Uint8Array.of(count % 256);
    return {
      acceptedRevisionId: accepted.acceptedRevisionId,
      acceptedRecordId: accepted.acceptedRecordId,
      derivationContextId: "context",
      epoch: "project-analysis/test",
      rootId: hashCanonicalId("b3:", rootBytes),
      rootBytes,
      namespace: "project-analysis-entry",
      codec: "project-analysis-entry/test",
      entries,
    };
  };

  it.each(["node", "browser"] as const)(
    "keeps a commit's frames in the WAL until 1,000 are uncopied (walCheckpointDue, checkpointWal; %s)",
    (host) => {
      const root = temporaryRoot();
      const value =
        host === "node"
          ? store(root)
          : SqliteAcceptedHistoryStore.create(
              root,
              { sessionId: "sqlite-history", walEpoch: "epoch", mode: "offline" },
              nodeBackedBrowserHistoryDatabase().database,
            );
      value.commitAcceptance(commitInput(0, null));
      const before = mainFileBytes(root);
      expect(value.writeAnalysisSnapshot(snapshotOf(500))).toBe("written");
      expect(value.walCheckpointDue()).toBe(false);
      value.checkpointWal();
      expect(mainFileBytes(root)).toBe(before);
      // Past 1,000 pages and below the 10,000-page backstop: the commit itself copies nothing.
      expect(value.writeAnalysisSnapshot(snapshotOf(1_500))).toBe("written");
      expect(mainFileBytes(root)).toBe(before);
      expect(value.walCheckpointDue()).toBe(true);
      value.checkpointWal();
      expect(mainFileBytes(root)).toBeGreaterThan(before + 1_000 * 4_096);
      expect(value.walCheckpointDue()).toBe(false);
      value.close();
    },
  );
});
