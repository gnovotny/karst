/**
 * Durable attachment selection facts.
 *
 * One record per project instance:
 *
 *   .karst/state/programs/selection/<projectInstanceId>.json
 *
 * It holds only the DURABLE facts of the attachment set: per attached program its exact program
 * revision, `active` (with the accepted base it was last qualified at and the contract qualified
 * there) or `suspended` (with the suspension's coded diagnostics and repair basis) and an optional
 * absolute expiry. A restart requalifies each active entry forward from its last-qualified base, so
 * kind and binder-position changes made while the host was down are compared against what ran.
 * Host incarnation, epoch and
 * selection ids are host facts and are never stored, so a restart rebuilds a fresh selection
 * from these facts alone. Only entries whose program is held by a durable store are written; the
 * caller (the attachment coordinator) records each entry's persistence in host memory.
 *
 * The record is compare-and-replaced on its `rowRevision` inside this store's own
 * `underExactMutationLease` namespace. It is the coordinator's only durable write and never runs
 * inside the program store's namespace (no cross-store lock). A failed or uncertain write is
 * resolved by re-reading the record before anything is returned: the target means committed, the
 * prior row means not committed, anything else is unknown (KST_ATTACHMENT_FACTS_WRITE_UNSETTLED, `retry-attachment-selection`).
 * A malformed, foreign or unreadable record and a conflicting write are KST_ATTACHMENT_FACTS_STORE_FAILED system faults.
 */
import { join } from "node:path";

import {
  AtomicRecordError,
  AtomicWriteError,
  FsAtomicEnvelopeStore,
  canonicalJson,
  exactOwnRecord,
  nodeAtomicFileSystem,
  nonNegativeInteger,
  type AtomicEnvelopeCodec,
  type AtomicEnvelopeStoreOptions,
  type AtomicFileSystem,
} from "./atomic-store.js";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import {
  ownProgramDiagnostics,
  ownProgramProjectId,
  ownProgramRevisionId,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramDiagnostic,
  type ProgramRevisionId,
  type ProjectInstanceId,
} from "./program-records.js";
import { PROGRAM_STORE_DIRECTORY } from "./program-store.js";
import { ownAttachmentQualifiedContractV1 } from "./program-attachment.js";
import type { AttachmentQualifiedContractV1 } from "@karst/client-compiler";
import {
  nodeProjectMutationLeaseDependencies,
  underExactMutationLease,
  verifyProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseDependencies,
  type ProjectMutationLeaseRoot,
} from "./mutation-lease.js";
import { parseAcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";

const ATTACHMENT_SELECTION_FACTS_DIRECTORY = "selection" as const;
const ATTACHMENT_SELECTION_FACTS_FORMAT = 3 as const;
const ATTACHMENT_SELECTION_FACTS_KIND = "attachment-selection-facts-v2" as const;
const ATTACHMENT_SELECTION_WRITE_UNSETTLED = "KST_ATTACHMENT_FACTS_WRITE_UNSETTLED" as const;
const ATTACHMENT_SELECTION_STORE_FAULT = "KST_ATTACHMENT_FACTS_STORE_FAILED" as const;
const WRITE_NAMESPACE = "attachment-selection-store" as const;
const MAX_ENTRIES = 256;
const MAX_RECORD_BYTES = 4 * 1024 * 1024;

type AttachmentEntryStatusV1 = "active" | "suspended";

/** Why an entry is suspended and what an explicit repair must name. */
export interface AttachmentSuspensionFactV1 {
  /**
   * Coded diagnostics: KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST requalification, KST_ATTACHMENT_SUSPENDED program, KST_ATTACHMENT_SUSPENDED_HOOKS_OFF setting, KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED
   * disconnected basis, KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE fault.
   */
  readonly diagnostics: readonly ProgramDiagnostic[];
  /** Repair basis: the accepted base the entry was suspended against. */
  readonly basis: AcceptedProjectRevisionSelectorV2;
}

/** Where an active entry last qualified and the contract it qualified with there. */
interface AttachmentQualifiedFactV1 {
  readonly basis: AcceptedProjectRevisionSelectorV2;
  readonly contract: AttachmentQualifiedContractV1;
}

export interface AttachmentSelectionFactV1 {
  readonly programId: ProgramId;
  readonly revisionId: ProgramRevisionId;
  readonly status: AttachmentEntryStatusV1;
  /** Present exactly when active. */
  readonly qualified: AttachmentQualifiedFactV1 | null;
  /** Absolute host-clock expiry in epoch milliseconds, or null. A restart never extends it. */
  readonly expiresAt: number | null;
  /** Present exactly when suspended. */
  readonly suspension: AttachmentSuspensionFactV1 | null;
}

export interface AttachmentSelectionFactsRecordV1 {
  readonly format: typeof ATTACHMENT_SELECTION_FACTS_FORMAT;
  readonly recordKind: "attachment-selection-facts";
  readonly projectId: ProjectInstanceId;
  readonly rowRevision: number;
  /** Sorted by Program ID; one per program. */
  readonly entries: readonly AttachmentSelectionFactV1[];
}

type AttachmentSelectionStoreFaultReason =
  | "malformed-record"
  | "foreign-project"
  | "read-failed"
  | "not-committed"
  | "unknown"
  | "conflict";

export interface AttachmentSelectionStoreDiagnostic {
  readonly code:
    | typeof ATTACHMENT_SELECTION_WRITE_UNSETTLED
    | typeof ATTACHMENT_SELECTION_STORE_FAULT;
  readonly fault: "system";
  readonly message: string;
  readonly repair: {
    readonly id: "retry-attachment-selection" | "report-system-fault";
    readonly params: { readonly reason: AttachmentSelectionStoreFaultReason };
  };
}

/** Every store failure: a malformed or foreign record, or a write that did not settle. */
export class AttachmentSelectionStoreError extends Error {
  constructor(
    readonly diagnostic: AttachmentSelectionStoreDiagnostic,
    options?: { readonly cause?: unknown },
  ) {
    super(`${diagnostic.code}: ${diagnostic.message}`, options);
    this.name = "AttachmentSelectionStoreError";
  }
}

function storeError(
  reason: AttachmentSelectionStoreFaultReason,
  message: string,
  cause?: unknown,
): AttachmentSelectionStoreError {
  const retry = reason === "not-committed" || reason === "unknown";
  return new AttachmentSelectionStoreError(
    Object.freeze({
      code: retry ? ATTACHMENT_SELECTION_WRITE_UNSETTLED : ATTACHMENT_SELECTION_STORE_FAULT,
      fault: "system" as const,
      message: `attachment selection facts ${message} (${reason})`,
      repair: Object.freeze({
        id: retry ? ("retry-attachment-selection" as const) : ("report-system-fault" as const),
        params: Object.freeze({ reason }),
      }),
    }),
    cause === undefined ? undefined : { cause },
  );
}

function ownFact(value: unknown, at: string): AttachmentSelectionFactV1 {
  const row = exactOwnRecord(
    value,
    ["programId", "revisionId", "status", "qualified", "expiresAt", "suspension"],
    [],
    at,
  );
  if (row.status !== "active" && row.status !== "suspended")
    throw new TypeError(`${at}.status is invalid`);
  const expiresAt =
    row.expiresAt === null ? null : nonNegativeInteger(row.expiresAt, `${at}.expiresAt`);
  let suspension: AttachmentSuspensionFactV1 | null = null;
  if (row.suspension !== null) {
    const fact = exactOwnRecord(row.suspension, ["diagnostics", "basis"], [], `${at}.suspension`);
    const diagnostics = ownProgramDiagnostics(fact.diagnostics, `${at}.suspension.diagnostics`);
    if (diagnostics.length === 0)
      throw new TypeError(`${at}.suspension carries at least one diagnostic`);
    exactOwnRecord(
      fact.basis,
      ["acceptedRevisionId", "acceptedRecordId"],
      [],
      `${at}.suspension.basis`,
    );
    suspension = Object.freeze({
      diagnostics,
      basis: parseAcceptedProjectRevisionSelectorV2(fact.basis),
    });
  }
  if ((row.status === "suspended") !== (suspension !== null)) {
    throw new TypeError(`${at}.suspension is present exactly when suspended`);
  }
  let qualified: AttachmentQualifiedFactV1 | null = null;
  if (row.qualified !== null) {
    const fact = exactOwnRecord(row.qualified, ["basis", "contract"], [], `${at}.qualified`);
    exactOwnRecord(
      fact.basis,
      ["acceptedRevisionId", "acceptedRecordId"],
      [],
      `${at}.qualified.basis`,
    );
    qualified = Object.freeze({
      basis: parseAcceptedProjectRevisionSelectorV2(fact.basis),
      contract: ownAttachmentQualifiedContractV1(fact.contract, `${at}.qualified.contract`),
    });
  }
  if ((row.status === "active") !== (qualified !== null)) {
    throw new TypeError(`${at}.qualified is present exactly when active`);
  }
  return Object.freeze({
    programId: ownProgramId(row.programId, `${at}.programId`),
    revisionId: ownProgramRevisionId(row.revisionId, `${at}.revisionId`),
    status: row.status,
    qualified,
    expiresAt,
    suspension,
  });
}

function ownAttachmentSelectionFactsRecordV1(value: unknown): AttachmentSelectionFactsRecordV1 {
  const at = "attachment selection facts";
  const row = exactOwnRecord(
    value,
    ["format", "recordKind", "projectId", "rowRevision", "entries"],
    [],
    at,
  );
  if (
    row.format !== ATTACHMENT_SELECTION_FACTS_FORMAT ||
    row.recordKind !== "attachment-selection-facts"
  ) {
    throw new TypeError(`${at} format or kind is invalid`);
  }
  if (!Array.isArray(row.entries) || row.entries.length > MAX_ENTRIES)
    throw new TypeError(`${at}.entries is invalid`);
  const entries = row.entries.map((entry, index) => ownFact(entry, `${at}.entries[${index}]`));
  for (let index = 1; index < entries.length; index += 1) {
    if (entries[index - 1]!.programId >= entries[index]!.programId)
      throw new TypeError(`${at}.entries must be sorted and unique`);
  }
  return Object.freeze({
    format: ATTACHMENT_SELECTION_FACTS_FORMAT,
    recordKind: "attachment-selection-facts",
    projectId: ownProgramProjectId(row.projectId, `${at}.projectId`),
    rowRevision: nonNegativeInteger(row.rowRevision, `${at}.rowRevision`),
    entries: Object.freeze(entries),
  });
}

const CODEC: AtomicEnvelopeCodec<AttachmentSelectionFactsRecordV1> = Object.freeze({
  format: ATTACHMENT_SELECTION_FACTS_FORMAT,
  kind: ATTACHMENT_SELECTION_FACTS_KIND,
  maxBytes: MAX_RECORD_BYTES,
  own: ownAttachmentSelectionFactsRecordV1,
});

export interface AttachmentSelectionFactsStore {
  readonly projectId: ProjectInstanceId;
  /** The current record, or null before the first write. KST_ATTACHMENT_FACTS_STORE_FAILED on a malformed or foreign one. */
  read(): Promise<AttachmentSelectionFactsRecordV1 | null>;
  /**
   * Replace the entries when the record is still at `expectedRowRevision` (null: absent). A
   * failed write or an outcome that re-reading cannot settle throws KST_ATTACHMENT_FACTS_WRITE_UNSETTLED; a conflict KST_ATTACHMENT_FACTS_STORE_FAILED.
   */
  replace(
    expectedRowRevision: number | null,
    entries: readonly AttachmentSelectionFactV1[],
  ): Promise<AttachmentSelectionFactsRecordV1>;
}

export interface FsAttachmentSelectionFactsStoreOptions extends AtomicEnvelopeStoreOptions {
  readonly projectId: ProjectInstanceId;
  readonly mutationLeaseDependencies?: ProjectMutationLeaseDependencies;
}

export function attachmentSelectionFactsPath(
  karstDirectory: string,
  projectId: ProjectInstanceId,
): string {
  return join(
    karstDirectory,
    PROGRAM_STORE_DIRECTORY,
    ATTACHMENT_SELECTION_FACTS_DIRECTORY,
    `${encodeURIComponent(projectId)}.json`,
  );
}

export class FsAttachmentSelectionFactsStore implements AttachmentSelectionFactsStore {
  readonly projectId: ProjectInstanceId;
  readonly #project: ProjectMutationLeaseRoot;
  readonly #lease: ProjectMutationLease;
  readonly #leaseDependencies: ProjectMutationLeaseDependencies;
  readonly #fileSystem: AtomicFileSystem;
  readonly #store: FsAtomicEnvelopeStore<AttachmentSelectionFactsRecordV1>;
  #directoryDurable = false;

  constructor(
    project: ProjectMutationLeaseRoot,
    lease: ProjectMutationLease,
    options: FsAttachmentSelectionFactsStoreOptions,
  ) {
    this.projectId = ownProgramProjectId(options.projectId, "attachment selection facts projectId");
    this.#project = project;
    this.#lease = lease;
    this.#leaseDependencies =
      options.mutationLeaseDependencies ?? nodeProjectMutationLeaseDependencies;
    this.#fileSystem = options.fileSystem ?? nodeAtomicFileSystem;
    this.#store = new FsAtomicEnvelopeStore(
      attachmentSelectionFactsPath(project.karstDirectory, this.projectId),
      CODEC,
      {
        fileSystem: this.#fileSystem,
        ...(options.mintTemporaryToken === undefined
          ? {}
          : { mintTemporaryToken: options.mintTemporaryToken }),
      },
    );
  }

  async #read(): Promise<AttachmentSelectionFactsRecordV1 | null> {
    let record: AttachmentSelectionFactsRecordV1 | null;
    try {
      record = await this.#store.read();
    } catch (error) {
      if (error instanceof AtomicRecordError || error instanceof TypeError)
        throw storeError("malformed-record", "record does not decode", error);
      throw storeError("read-failed", "record could not be read", error);
    }
    if (record !== null && record.projectId !== this.projectId) {
      throw storeError("foreign-project", "record belongs to another project instance");
    }
    return record;
  }

  read(): Promise<AttachmentSelectionFactsRecordV1 | null> {
    return this.#read();
  }

  async #syncDirectory(path: string): Promise<void> {
    const directory = await this.#fileSystem.open(path, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  /** Create the facts directory and make its entry durable once per store instance. */
  async #ensureDirectory(): Promise<void> {
    if (this.#directoryDurable) return;
    const directory = join(
      this.#project.karstDirectory,
      PROGRAM_STORE_DIRECTORY,
      ATTACHMENT_SELECTION_FACTS_DIRECTORY,
    );
    await this.#fileSystem.mkdir(directory);
    for (const path of [
      directory,
      join(directory, ".."),
      join(this.#project.karstDirectory, "state"),
    ]) {
      await this.#syncDirectory(path);
    }
    this.#directoryDurable = true;
  }

  async replace(
    expectedRowRevision: number | null,
    entries: readonly AttachmentSelectionFactV1[],
  ): Promise<AttachmentSelectionFactsRecordV1> {
    let target: AttachmentSelectionFactsRecordV1;
    try {
      target = ownAttachmentSelectionFactsRecordV1({
        format: ATTACHMENT_SELECTION_FACTS_FORMAT,
        recordKind: "attachment-selection-facts",
        projectId: this.projectId,
        rowRevision: (expectedRowRevision ?? -1) + 1,
        entries: JSON.parse(
          JSON.stringify(
            [...entries].sort((left, right) =>
              left.programId < right.programId ? -1 : left.programId > right.programId ? 1 : 0,
            ),
          ),
        ),
      });
    } catch (error) {
      throw storeError("malformed-record", "request does not decode", error);
    }
    try {
      return await underExactMutationLease(WRITE_NAMESPACE, this.#lease, async () => {
        await verifyProjectMutationLease(this.#project, this.#lease, this.#leaseDependencies);
        const current = await this.#read();
        if ((current?.rowRevision ?? null) !== expectedRowRevision) {
          throw storeError("conflict", "row moved outside the attachment coordinator");
        }
        try {
          await this.#ensureDirectory();
          if (expectedRowRevision === null) {
            if ((await this.#store.createNew(target)).kind === "exists") {
              throw storeError("conflict", "record appeared outside the attachment coordinator");
            }
          } else {
            await this.#store.replace(target);
          }
          return target;
        } catch (error) {
          if (error instanceof AttachmentSelectionStoreError) throw error;
          return this.#settle(error, expectedRowRevision, target);
        }
      });
    } catch (error) {
      if (error instanceof AttachmentSelectionStoreError) throw error;
      // A lease or queue failure: the store cannot prove the outcome.
      throw storeError("unknown", "write outcome is not confirmed", error);
    }
  }

  /** Resolve a failed write from durable state: target written, prior row not committed, else unknown. */
  async #settle(
    error: unknown,
    expectedRowRevision: number | null,
    target: AttachmentSelectionFactsRecordV1,
  ): Promise<AttachmentSelectionFactsRecordV1> {
    if (!(error instanceof AtomicWriteError))
      throw storeError("not-committed", "write failed before publishing", error);
    let observed: AttachmentSelectionFactsRecordV1 | null;
    try {
      observed = await this.#read();
    } catch (readError) {
      throw storeError(
        "unknown",
        "write outcome is not confirmed",
        new AggregateError([error, readError]),
      );
    }
    if (observed !== null && canonicalJson(observed) === canonicalJson(target)) {
      try {
        await this.#syncDirectory(
          join(
            this.#project.karstDirectory,
            PROGRAM_STORE_DIRECTORY,
            ATTACHMENT_SELECTION_FACTS_DIRECTORY,
          ),
        );
      } catch (syncError) {
        throw storeError("unknown", "written record could not be confirmed durable", syncError);
      }
      return target;
    }
    if ((observed?.rowRevision ?? null) === expectedRowRevision)
      throw storeError("not-committed", "write failed", error);
    throw storeError("unknown", "write outcome is not confirmed", error);
  }
}
