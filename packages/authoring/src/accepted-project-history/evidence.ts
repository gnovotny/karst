/** Detached accepted-history evidence. Export is a cold, post-quiescence operation. */
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { RuntimePaths } from "@karst/os";
import { nodeRuntimePaths } from "@karst/os/node";
import type { FinalProjectHeadRefV2 } from "../project-preparation-foundation.js";
import type { AcceptedProjectRevisionSelectorV2 } from "../project-revision-values.js";
import {
  decodeFinalAcceptedHistoryWalEntryV3,
  type FinalAcceptedHistoryWalEntryV3,
} from "./codec.js";
import {
  acceptedHistoryDurableReference,
  decodeAcceptedHistoryObject,
  durableObjectKey,
  encodeAcceptedHistoryObject,
  type AcceptedHistoryDurableRecordV1,
  type AcceptedHistoryMode,
  type AcceptedHistoryObjectV1,
  type DurableCanonicalObjectV1,
} from "./objects.js";
import { createAcceptedProjectHistory } from "./history.js";
import type { HistoryAnnotationSnapshotV1 } from "./annotations.js";
import {
  sqliteAcceptedHistoryDurableObject,
  sqliteAcceptedHistoryObject,
  SqliteAcceptedHistoryStore,
} from "./sqlite-store.js";

export interface AcceptedHistoryEvidenceSelector extends AcceptedProjectRevisionSelectorV2 {
  readonly head: FinalProjectHeadRefV2;
}

/** The canonical prefix and its exact transitive closure, without a mutable history capability. */
export interface AcceptedHistoryEvidenceV2 {
  readonly revision: 2;
  readonly mode: AcceptedHistoryMode;
  readonly selector: AcceptedHistoryEvidenceSelector;
  readonly records: readonly AcceptedHistoryDurableRecordV1[];
  readonly objects: readonly AcceptedHistoryObjectV1[];
  readonly durableObjects: readonly DurableCanonicalObjectV1[];
}

/** User-history export keeps mutable display state associated with exact execution evidence. */
export interface AcceptedUserHistoryEvidenceV1 {
  readonly revision: 1;
  readonly execution: AcceptedHistoryEvidenceV2;
  readonly annotations: HistoryAnnotationSnapshotV1;
}

function sameSelector(
  left: AcceptedHistoryEvidenceSelector,
  right: AcceptedHistoryEvidenceSelector,
): boolean {
  return (
    left.acceptedRecordId === right.acceptedRecordId &&
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.head.sessionId === right.head.sessionId &&
    left.head.walEpoch === right.head.walEpoch &&
    left.head.seq === right.head.seq &&
    left.head.projectId === right.head.projectId
  );
}

function fail(message: string): never {
  throw new TypeError(`accepted history evidence: ${message}`);
}

/** A capture that found stored history absent or inconsistent, with its integrity reason. */
export class AcceptedHistoryEvidenceCaptureError extends TypeError {
  constructor(
    readonly reason: "history-gap" | "missing-closure" | "divergent-closure",
    message: string,
  ) {
    super(`accepted history evidence: ${message}`);
    this.name = "AcceptedHistoryEvidenceCaptureError";
  }
}

/** @internal Capture only through the exact selected occurrence after ordinary recovery. */
export function captureAcceptedHistoryEvidence(
  store: SqliteAcceptedHistoryStore,
  selector: AcceptedHistoryEvidenceSelector,
): AcceptedHistoryEvidenceV2 {
  const selected = store.readEntryBySelector(selector);
  if (selected === null)
    throw new AcceptedHistoryEvidenceCaptureError("history-gap", "selected record is absent");
  const rows = Array.from({ length: selected.sequence + 1 }, (_, sequence) => {
    const row = store.readEntryBySequence(sequence);
    if (row === null) {
      throw new AcceptedHistoryEvidenceCaptureError(
        "history-gap",
        `selected history has a gap at ${sequence}`,
      );
    }
    return row;
  });
  const records = rows.map((row) =>
    Object.freeze({
      recordId: row.entry.acceptedRevision.acceptedRecordId,
      bytes: new Uint8Array(row.entryBytes),
    }),
  );
  const final = rows.at(-1)!.entry.acceptedRevision;
  if (!sameSelector(final, selector)) {
    throw new AcceptedHistoryEvidenceCaptureError(
      "divergent-closure",
      "selected head and record disagree",
    );
  }
  // Each record object roots its entry's closure, which holds every other object the entry names.
  const pending = rows.map((row) => row.entry.recordObjectId as string);
  const closureIds = new Set<string>();
  const objectsById = new Map<string, AcceptedHistoryObjectV1>();
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (closureIds.has(id)) continue;
    const loaded = store.readVerifiedObject({
      namespace: "accepted-history-object",
      objectId: id,
      codec: "accepted-history-object/1",
    });
    if (loaded === null || loaded.kind !== "accepted-history-object") {
      throw new AcceptedHistoryEvidenceCaptureError(
        "missing-closure",
        `missing closure object ${id}`,
      );
    }
    closureIds.add(id);
    objectsById.set(id, loaded.object);
    pending.push(...loaded.object.roots);
  }
  const durableObjects = new Map<string, DurableCanonicalObjectV1>();
  const objects = [...closureIds].sort().map((id) => {
    const object = objectsById.get(id)!;
    const reference = acceptedHistoryDurableReference(object);
    if (reference !== null) {
      const value = store.readVerifiedObject({
        namespace: reference.family,
        objectId: reference.id,
        codec: `${reference.family}/1`,
      });
      if (value === null || value.kind !== "durable-object") {
        throw new AcceptedHistoryEvidenceCaptureError(
          "missing-closure",
          `missing durable closure object ${reference.family}/${reference.id}`,
        );
      }
      durableObjects.set(durableObjectKey(reference.family, reference.id), value.object);
    }
    return object;
  });
  return Object.freeze({
    revision: 2,
    mode: store.mode,
    selector: Object.freeze({
      head: final.head,
      acceptedRevisionId: final.acceptedRevisionId,
      acceptedRecordId: final.acceptedRecordId,
    }),
    records: Object.freeze(records),
    objects: Object.freeze(objects),
    durableObjects: Object.freeze(
      [...durableObjects.entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([, object]) => object),
    ),
  });
}

/**
 * Verify detached bytes with the same final recovery used by a stopped project. The
 * temporary SQLite database is private to this call; no authoring toolchain or workspace opens.
 */
export async function verifyAcceptedHistoryEvidence(
  input: AcceptedHistoryEvidenceV2,
  annotationSnapshot?: HistoryAnnotationSnapshotV1,
  paths: RuntimePaths = nodeRuntimePaths,
) {
  if (
    input.revision !== 2 ||
    (input.mode !== "offline" && input.mode !== "serving") ||
    !Array.isArray(input.records) ||
    input.records.length === 0 ||
    !Array.isArray(input.objects) ||
    !Array.isArray(input.durableObjects)
  ) {
    fail("invalid evidence envelope");
  }
  const objects = new Map<string, AcceptedHistoryObjectV1>();
  for (const value of input.objects) {
    const object = decodeAcceptedHistoryObject(value.objectId, encodeAcceptedHistoryObject(value));
    if (objects.has(object.objectId)) fail("duplicate closure object");
    objects.set(object.objectId, object);
  }
  const records = input.records.map((record) => {
    const bytes = new Uint8Array(record.bytes);
    const row = decodeFinalAcceptedHistoryWalEntryV3(
      bytes,
      (objectId) => objects.get(objectId) ?? fail(`missing closure object ${objectId}`),
    );
    if (row.acceptedRevision.acceptedRecordId !== record.recordId)
      fail("record id disagrees with WAL");
    if ((row.deliveryIntent !== undefined) !== (input.mode === "serving")) {
      fail("evidence mode disagrees with canonical accepted delivery intent");
    }
    return { row, bytes };
  });
  if (new Set(input.records.map((row) => row.recordId)).size !== records.length)
    fail("duplicate WAL record");
  const final = records.at(-1)!.row.acceptedRevision;
  if (!sameSelector(final, input.selector)) fail("final selector disagrees with WAL");
  const durableKeys = new Set<string>();
  for (const object of input.durableObjects) {
    const key = durableObjectKey(object.family, object.id);
    if (durableKeys.has(key)) fail("duplicate durable object");
    durableKeys.add(key);
  }
  const visited = new Set<string>();
  for (const { row } of records) {
    const pending: string[] = [row.recordObjectId];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const object = objects.get(id);
      if (object === undefined) fail(`missing closure object ${id}`);
      visited.add(id);
      pending.push(...object.roots);
    }
  }
  if (visited.size !== objects.size) fail("unreachable closure object");
  const expectedDurable = new Set(
    [...objects.values()].flatMap((object) => {
      const reference = acceptedHistoryDurableReference(object);
      return reference === null ? [] : [durableObjectKey(reference.family, reference.id)];
    }),
  );
  if (
    expectedDurable.size !== durableKeys.size ||
    [...expectedDurable].some((key) => !durableKeys.has(key))
  ) {
    fail("durable object roster disagrees with closure");
  }
  const root = paths.scratchDirectory("evidence-");
  const historyRoot = join(root, "accepted-history");
  const store = SqliteAcceptedHistoryStore.create(historyRoot, {
    sessionId: final.head.sessionId,
    walEpoch: final.head.walEpoch,
    mode: input.mode,
  });
  let history: ReturnType<typeof createAcceptedProjectHistory> | undefined;
  try {
    const sqliteObjects = [
      ...[...objects.values()].map((object) =>
        sqliteAcceptedHistoryObject(
          {
            kind: object.kind,
            roots: object.roots,
            bytes: object.bytes,
          },
          acceptedHistoryDurableReference(object) ?? undefined,
        ),
      ),
      ...input.durableObjects.map(sqliteAcceptedHistoryDurableObject),
    ];
    let current: Parameters<SqliteAcceptedHistoryStore["commitAcceptance"]>[0]["expectedCurrent"] =
      null;
    let prior: FinalAcceptedHistoryWalEntryV3 | undefined;
    for (const { row, bytes } of records) {
      if (prior?.deliveryIntent !== undefined) {
        store.acknowledgeDelivery({
          acceptedRevisionId: prior.acceptedRevision.acceptedRevisionId,
          acceptedRecordId: prior.acceptedRevision.acceptedRecordId,
          deliveryIntentId: prior.deliveryIntent.intentId,
        });
      }
      store.commitAcceptance({
        expectedCurrent: current,
        entry: {
          sequence: row.acceptedRevision.head.seq,
          entryId: row.entryId,
          acceptedRevisionId: row.acceptedRevision.acceptedRevisionId,
          acceptedRecordId: row.acceptedRevision.acceptedRecordId,
          occurrenceRequestId: row.assessment.occurrence.requestId,
          assessmentId: row.assessment.assessmentId,
          headSessionId: row.acceptedRevision.head.sessionId,
          headWalEpoch: row.acceptedRevision.head.walEpoch,
          headSequence: row.acceptedRevision.head.seq,
          headProjectId: row.acceptedRevision.head.projectId,
          entryBytes: bytes,
        },
        objects: sqliteObjects,
        // The WAL records no origin. The annotation snapshot's import replaces it with the
        // recorded one; without a snapshot these rows go with this temporary store.
        origin: row.acceptedRevision.head.seq === 0 ? "opening" : "karst",
      });
      current = {
        sequence: row.acceptedRevision.head.seq,
        entryId: row.entryId,
        acceptedRevisionId: row.acceptedRevision.acceptedRevisionId,
        acceptedRecordId: row.acceptedRevision.acceptedRecordId,
      };
      prior = row;
    }
    if (annotationSnapshot !== undefined) store.annotations.importSnapshot(annotationSnapshot);
    // This store holds the supplied evidence, not history this process committed, so its loads
    // keep the full closure verification ordinary loads no longer run.
    history = createAcceptedProjectHistory({ store, verifyLoadedMaterial: true });
    const recovered = await history.recover();
    if (
      recovered.kind === "held" ||
      recovered.accepted === null ||
      !sameSelector(recovered.accepted, input.selector)
    ) {
      fail("final recovery refused the selected history");
    }
    let loaded:
      | Exclude<Awaited<ReturnType<typeof history.loadAcceptedRevision>>, { readonly kind: "held" }>
      | undefined;
    for (const { row } of records) {
      const candidate = await history.loadAcceptedRevision(row.acceptedRevision);
      if (candidate.kind === "held") {
        fail(`record ${row.acceptedRevision.head.seq} material failed verification`);
      }
      loaded = candidate;
    }
    if (loaded === undefined || !sameSelector(loaded.value, input.selector)) {
      fail("final material disagrees with selected history");
    }
    return Object.freeze({
      evidence: input,
      accepted: loaded.value,
      material: loaded.material,
      ...(annotationSnapshot === undefined
        ? {}
        : { annotations: store.annotations.exportSnapshot() }),
    });
  } finally {
    await history?.close();
    if (history === undefined) store.close();
    rmSync(root, { recursive: true, force: true });
  }
}

export async function verifyAcceptedUserHistoryEvidence(
  input: AcceptedUserHistoryEvidenceV1,
  paths?: RuntimePaths,
) {
  if (input.revision !== 1) fail("invalid user-history evidence envelope");
  return verifyAcceptedHistoryEvidence(input.execution, input.annotations, paths);
}
