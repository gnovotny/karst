/**
 * Durable program store.
 *
 * Layout under `.karst/state/programs/`:
 *
 *   units/<unitId>.json                  immutable, create-only, content-addressed
 *   records/<nfRecordId>.json       immutable, create-only, content-addressed
 *   catalog-records/<digest>.json        immutable, create-only, content-addressed
 *   revisions/<revisionId>.json          immutable, create-only, content-addressed
 *   compatibility/<compatibilityId>.json immutable, create-only, keyed by (revision, selector)
 *   programs/<programId>.json            mutable head pointer — the only commit point
 *   suspensions/<programId>.json         mutable, separate from the head
 *
 * **One write is the commit point.** A save writes the units and program
 * records of the revision's client and server projections, then the revision record naming those records, then the
 * compatibility record, then compare-and-replaces the program pointer. A
 * crash before the pointer write leaves unreferenced immutable records, which
 * are harmless: the head never moved and nothing was acknowledged. Retrying
 * the identical request recomputes the same ids, finds the records already
 * present, and either advances the pointer or observes that it already names
 * the revision (`resumed: true`). Nothing is deleted.
 *
 * **The pointer write checks the unit closure.** Before the pointer names a
 * revision, the store reads the revision's NF records back from durable
 * state and checks that every unit they name is stored; a missing one refuses
 * KST_PROGRAM_STORE_RECORD_INVALID `missing-unit` and the head does not move. The same check requires
 * every catalog record the revision's module texts name (`r:` digests), which
 * `writeCatalogRecords` stores before any saved text names them. Reading a
 * revision's program (`interpreted`) loads the recorded units as stored and
 * refuses a missing one the same way: nothing is relinked or recompiled to
 * recreate it.
 *
 * **No lock spans this store and accepted history.** Every mutation runs in
 * this store's own `underExactMutationLease` namespace and never calls
 * accepted history there. The store does not decide whether a selector is
 * durable: callers pass only a selector they obtained from
 * `accepted()` / `loadAcceptedRevision`, and the store records
 * what it is given. A record for a selector that source has since overtaken
 * is harmless; "current" gates activation, never saving.
 *
 * **No acknowledgement before durable settlement.** A failed or uncertain
 * write is resolved by re-reading durable state (and re-syncing the record's
 * directory) before any result is returned. If that cannot settle the
 * outcome, the operation throws KST_PROGRAM_SAVE_UNSETTLED and the caller retries the identical
 * request, which settles idempotently.
 *
 * **Every failure is coded.** A public operation throws only
 * `ProgramStoreError`: KST_PROGRAM_STORE_RECORD_INVALID for a malformed request or a refused or
 * unreadable record, KST_PROGRAM_SAVE_UNSETTLED for a write that did not settle. Typed head and
 * scope refusals (KST_PROGRAM_HEAD_CONFLICT, KST_USER_PROGRAM_REQUIRES_AUTH) are results.
 */
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { workCount } from "@karst/crypto/work";

import {
  parseAcceptedProjectRevisionSelectorV2,
  parseSourceInvocationKeyV1,
  type SourceInvocationKeyV1,
} from "@karst/authoring/project-history-metadata";
import type { CatalogRecordReadsV1 } from "@karst/authoring/program-admission";
import {
  catalogRecordDigestOfTextV1,
  catalogRecordOfTextV1,
  catalogRecordDigestsInTextV1,
  catalogRecordDigestsInTextsV1,
  catalogRecordTextV1,
  decodeNfRecordV1,
  isCatalogRecordDigestV1,
  NfRecordPartMissingError,
  NO_CATALOG_RECORDS_V1,
  type CatalogRecordResolverV1,
  type CatalogRecordRowV1,
  type CatalogRecordV1,
  type NfRecordV1,
} from "@karst/nf-core";
import type { NfRecordId, NfUnitId } from "@karst/atlas";
import { InterpretedClosureMissingError } from "@karst/app-host/publication";

import {
  AtomicRecordError,
  AtomicWriteError,
  FsAtomicEnvelopeStore,
  canonicalJson,
  decodeAtomicEnvelope,
  encodeAtomicEnvelope,
  nodeAtomicFileSystem,
  type AtomicEnvelopeCodec,
  type AtomicEnvelopeStoreOptions,
  type AtomicFileSystem,
} from "./atomic-store.js";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import {
  PROGRAM_STORE_FORMAT,
  issuedProgramNfRecord,
  programNfRecordOfText,
  programNfRecordText,
  issuedProgramUnitRecord,
  programCodecs,
  programCompatibilityId,
  programRevisionId,
  verifiedProgramCatalogRecord,
  ownProgramName,
  ownProgramMaterial,
  ownProgramProjectId,
  ownProgramRevisionId,
  ownProgramOwner,
  ownProgramScope,
  ownProgramVerdict,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramCatalogRecord,
  type ProgramCodecs,
  type ProgramCompatibilityRecord,
  type ProgramDiagnostic,
  type ProgramInterpretedIdsV1,
  type ProgramMaterialCodec,
  type ProgramPointerRecord,
  type ProgramNfRecord,
  type ProgramRevisionId,
  type ProgramRevisionOrigin,
  type ProgramRevisionRecord,
  type ProgramScope,
  type ProgramSuspension,
  type ProgramSuspensionRecord,
  type ProgramUnitRecord,
  type ProgramVerdict,
  type ProjectInstanceId,
} from "./program-records.js";
import {
  nodeProjectMutationLeaseDependencies,
  underExactMutationLease,
  verifyProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseDependencies,
  type ProjectMutationLeaseRoot,
} from "./mutation-lease.js";

export * from "./program-records.js";

export const PROGRAM_STORE_DIRECTORY = "state/programs" as const;
export const PROGRAM_REVISION_DIRECTORY = "revisions" as const;
export const PROGRAM_COMPATIBILITY_DIRECTORY = "compatibility" as const;
export const PROGRAM_POINTER_DIRECTORY = "programs" as const;
export const PROGRAM_SUSPENSION_DIRECTORY = "suspensions" as const;
export const PROGRAM_UNIT_DIRECTORY = "units" as const;
export const PROGRAM_NF_RECORD_DIRECTORY = "records" as const;
export const PROGRAM_CATALOG_RECORD_DIRECTORY = "catalog-records" as const;

/** This store's own write queue under an acquired lease; see `underExactMutationLease`. */
const PROGRAM_STORE_WRITE_NAMESPACE = "program-store" as const;

export const PROGRAM_HEAD_CONFLICT = "KST_PROGRAM_HEAD_CONFLICT" as const;
export const PROGRAM_SCOPE_REFUSED = "KST_USER_PROGRAM_REQUIRES_AUTH" as const;
export const PROGRAM_STORE_FAULT = "KST_PROGRAM_STORE_RECORD_INVALID" as const;
export const PROGRAM_SAVE_UNSETTLED = "KST_PROGRAM_SAVE_UNSETTLED" as const;

export type ProgramRecordName =
  | "program"
  | "revision"
  | "compatibility"
  | "suspension"
  | "unit"
  | "nf-record"
  | "catalog-record"
  | "store"
  | "request";
type ProgramRecordDirectory =
  | "program"
  | "revision"
  | "compatibility"
  | "suspension"
  | "unit"
  | "nf-record"
  | "catalog-record";
export type ProgramHeadConflictReason = "exists" | "missing" | "stale-head";
export type ProgramStoreFaultReason =
  | "malformed-record"
  | "foreign-project"
  | "identity-mismatch"
  | "missing-record"
  | "record-conflict"
  | "read-failed"
  | "malformed-request"
  | "state-directory"
  /** A revision's NF record, one of its units or a catalog record its source names is not stored. */
  | "missing-unit";
/** `not-committed`: the preceding durable head stands. `unknown`: reopen or retry resolves it. */
export type ProgramSettlementOutcome = "not-committed" | "unknown";

export type ProgramStoreDiagnostic =
  | {
      readonly code: typeof PROGRAM_HEAD_CONFLICT;
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "refresh-program-head";
        readonly params: {
          readonly reason: ProgramHeadConflictReason;
          readonly programId: ProgramId;
          readonly currentHead: ProgramRevisionId | null;
        };
      };
    }
  | {
      readonly code: typeof PROGRAM_SCOPE_REFUSED;
      readonly fault: "user";
      readonly message: string;
      readonly repair: {
        readonly id: "use-project-program-scope";
        readonly params: { readonly scope: "user" };
      };
    }
  | {
      readonly code: typeof PROGRAM_STORE_FAULT;
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: {
          readonly reason: ProgramStoreFaultReason;
          readonly record: ProgramRecordName;
        };
      };
    }
  | {
      readonly code: typeof PROGRAM_SAVE_UNSETTLED;
      readonly fault: "system";
      readonly message: string;
      readonly repair: {
        readonly id: "retry-program-save";
        readonly params: {
          readonly outcome: ProgramSettlementOutcome;
          /** Null only when the failure preceded identifying the program. */
          readonly programId: ProgramId | null;
        };
      };
    };

/** A store fault (KST_PROGRAM_STORE_RECORD_INVALID) or an unsettled write (KST_PROGRAM_SAVE_UNSETTLED). Typed refusals are results, not throws. */
export class ProgramStoreError extends Error {
  constructor(
    readonly diagnostic: ProgramStoreDiagnostic,
    options?: { readonly cause?: unknown },
  ) {
    super(`${diagnostic.code}: ${diagnostic.message}`, options);
    this.name = "ProgramStoreError";
  }
}

function storeFault(
  reason: ProgramStoreFaultReason,
  record: ProgramRecordName,
  message: string,
  cause?: unknown,
): ProgramStoreError {
  return new ProgramStoreError(
    Object.freeze({
      code: PROGRAM_STORE_FAULT,
      fault: "system" as const,
      message:
        record === "request"
          ? `Program store request refused (${reason}): ${message}`
          : `Program ${record} record refused (${reason}): ${message}`,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({ reason, record }),
      }),
    }),
    cause === undefined ? undefined : { cause },
  );
}

function unsettled(
  outcome: ProgramSettlementOutcome,
  programId: ProgramId | null,
  cause: unknown,
): ProgramStoreError {
  const subject = programId === null ? "Program" : `Program ${programId}`;
  return new ProgramStoreError(
    Object.freeze({
      code: PROGRAM_SAVE_UNSETTLED,
      fault: "system" as const,
      message:
        outcome === "not-committed"
          ? `${subject} write failed; the preceding durable state stands`
          : `${subject} write outcome is not confirmed; retry the identical request to settle it`,
      repair: Object.freeze({
        id: "retry-program-save" as const,
        params: Object.freeze({ outcome, programId }),
      }),
    }),
    { cause },
  );
}

function headRefusal(
  reason: ProgramHeadConflictReason,
  programId: ProgramId,
  currentHead: ProgramRevisionId | null,
): ProgramRefusal {
  const message =
    reason === "exists"
      ? `Program ${programId} already exists with head ${String(currentHead)}; update it instead`
      : reason === "missing"
        ? `Program ${programId} does not exist; create it instead`
        : `Program ${programId} head is ${String(currentHead)}, not the expected head`;
  return Object.freeze({
    kind: "refused" as const,
    reason,
    currentHead,
    diagnostic: Object.freeze({
      code: PROGRAM_HEAD_CONFLICT,
      fault: "user" as const,
      message,
      repair: Object.freeze({
        id: "refresh-program-head" as const,
        params: Object.freeze({ reason, programId, currentHead }),
      }),
    }),
  });
}

function scopeRefusal(currentHead: ProgramRevisionId | null): ProgramRefusal {
  return Object.freeze({
    kind: "refused" as const,
    reason: "scope" as const,
    currentHead,
    diagnostic: Object.freeze({
      code: PROGRAM_SCOPE_REFUSED,
      fault: "user" as const,
      message: "A user's private program needs auth enabled",
      repair: Object.freeze({
        id: "use-project-program-scope" as const,
        params: Object.freeze({ scope: "user" as const }),
      }),
    }),
  });
}

export interface ProgramCompatibilityInput {
  readonly verdict: ProgramVerdict;
  /** Empty exactly when qualified; at least one when suspended. */
  readonly diagnostics: readonly ProgramDiagnostic[];
}

/**
 * One projection's admitted NF record as the store writes and reads it: its decoded record and the
 * canonical bytes of the units the record names. The successor issuer's `IssuedRecordV1` carries
 * a roster instead of the decoded record, so a cold preparation passes its issued record with
 * `record` added (`program-service.ts`).
 */
export interface ProgramIssuedRecordV1 {
  readonly id: NfRecordId;
  readonly record: NfRecordV1;
  readonly recordBytes: Uint8Array;
  /** The host-binding parts the record root names, by content id. */
  readonly recordParts: ReadonlyMap<`b3:${string}`, Uint8Array>;
  /** The units' canonical bytes, by id. */
  readonly units: ReadonlyMap<NfUnitId, Uint8Array>;
}

/** A revision's admitted client and server NF records. */
export interface ProgramInterpretedV1 {
  readonly client: ProgramIssuedRecordV1;
  readonly server: ProgramIssuedRecordV1;
}

export interface ProgramCreateRequest<M> {
  readonly name?: string;
  readonly programId: ProgramId;
  readonly scope: ProgramScope;
  /** Exactly when `scope` is `user`. An update and a resumed save keep the pointer's. */
  readonly ownerUserId?: string;
  readonly material: M;
  /** A durable accepted selector; see the module comment. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly compatibility: ProgramCompatibilityInput;
  /** The admitted NF records; written with their units before the revision. */
  readonly interpreted: ProgramInterpretedV1;
  /** The source-target save this is: the revision records it (`invocation`). */
  readonly invocation?: SourceInvocationKeyV1;
}

export interface ProgramUpdateRequest<M> {
  readonly programId: ProgramId;
  /** The head this update was formed from; it becomes the new revision's base. */
  readonly expectedHead: ProgramRevisionId;
  readonly material: M;
  /** A durable accepted selector; see the module comment. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly compatibility: ProgramCompatibilityInput;
  /** The admitted NF records; written with their units before the revision. */
  readonly interpreted: ProgramInterpretedV1;
  /** Set only by program requalification writing the head's successor; otherwise an author's save. */
  readonly origin?: "requalification";
  /** An author save's source-target key: the revision records it (`invocation`). */
  readonly invocation?: SourceInvocationKeyV1;
}

/**
 * Save an ephemeral program's whole revision chain under its existing IDs.
 * The chain is head first, each record exactly as the program's memory store holds it; the head's
 * verdicts are written after the revisions and before the pointer, the last being the save's own.
 */
export interface ProgramAdoptRequest<M> {
  readonly name?: string;
  readonly programId: ProgramId;
  /** Exactly when the chain's scope is `user`. An existing pointer keeps its own. */
  readonly ownerUserId?: string;
  readonly chain: readonly ProgramRevisionRecord<M>[];
  /** Each selector must be durable; see the module comment. */
  readonly compatibility: readonly {
    readonly selector: AcceptedProjectRevisionSelectorV2;
    readonly verdict: ProgramVerdict;
    readonly diagnostics: readonly ProgramDiagnostic[];
  }[];
  /**
   * The programs one chain revision names (its `interpreted` ids), read from the store the chain
   * comes from. Called only for the revisions this adoption writes, each before its revision.
   */
  interpreted(revision: ProgramRevisionRecord<M>): Promise<ProgramInterpretedV1>;
  /**
   * The catalog records the chain's source names, read from the store the chain comes from
   * (its `readCatalogRecords`). Called only for records this store does not hold durably yet.
   */
  catalogRecords(digests: readonly string[]): Promise<ReadonlyMap<string, CatalogRecordV1>>;
}

export interface Program<M> {
  readonly name?: string;
  readonly programId: ProgramId;
  readonly projectId: ProjectInstanceId;
  readonly scope: ProgramScope;
  /** Present exactly when `scope` is `user`. */
  readonly ownerUserId?: string;
  readonly rowRevision: number;
  readonly head: ProgramRevisionRecord<M>;
}

/** One revision of a program's committed chain, without its material. */
export interface ProgramChainLinkV1 {
  readonly revisionId: ProgramRevisionId;
  readonly origin: ProgramRevisionOrigin;
  readonly invocation: SourceInvocationKeyV1 | null;
}

export interface ProgramRefusal {
  readonly kind: "refused";
  readonly reason: ProgramHeadConflictReason | "scope";
  /** The current durable head, or null when the program does not exist. */
  readonly currentHead: ProgramRevisionId | null;
  readonly diagnostic: ProgramStoreDiagnostic;
}

export type ProgramSaveResult<M> =
  | {
      readonly kind: "saved";
      /** The program as durably settled. */
      readonly program: Program<M>;
      readonly revision: ProgramRevisionRecord<M>;
      /**
       * Whether `revision` is the program's current head. False only for a
       * resumed retry whose revision committed and was later superseded: the
       * save stands in history, but `program.head` is the current revision.
       */
      readonly isHead: boolean;
      readonly compatibility: ProgramCompatibilityRecord;
      /** True when durable state already held this exact save and nothing was reapplied. */
      readonly resumed: boolean;
    }
  | ProgramRefusal;

export interface ProgramClearSuspensionRequest {
  readonly programId: ProgramId;
  readonly revisionId: ProgramRevisionId;
  readonly selector: AcceptedProjectRevisionSelectorV2;
}

export interface ProgramSettleCompatibilityRequest {
  readonly programId: ProgramId;
  /** The head the verdict was prepared for; any other current head settles nothing. */
  readonly expectedHead: ProgramRevisionId;
  /** A durable accepted selector; see the module comment. */
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly verdict: ProgramVerdict;
  /** Empty exactly when qualified; at least one when suspended. */
  readonly diagnostics: readonly ProgramDiagnostic[];
}

export type ProgramSettleCompatibilityResult =
  | {
      readonly kind: "settled";
      readonly compatibility: ProgramCompatibilityRecord;
      /** The program's suspension after settlement: the head at `selector` when suspended, else null. */
      readonly suspension: ProgramSuspension | null;
      /** True when durable state already held this exact settlement and nothing was written. */
      readonly resumed: boolean;
    }
  /** The head moved (or the program is gone) since preparation; nothing was written. */
  | { readonly kind: "overtaken"; readonly currentHead: ProgramRevisionId | null };

export type ProgramClearSuspensionResult =
  | { readonly kind: "cleared" }
  | { readonly kind: "not-suspended" }
  /** The program is suspended at a different (revision, selector); nothing changed. */
  | { readonly kind: "mismatch"; readonly suspension: ProgramSuspension };

export interface ProgramStore<M> {
  readonly projectId: ProjectInstanceId;
  /** Whether this store admits `user` programs: auth is enabled. */
  readonly admitsUserScope: boolean;
  /** Create a new program. Refuses `exists` (KST_PROGRAM_HEAD_CONFLICT), or user scope with auth disabled (KST_USER_PROGRAM_REQUIRES_AUTH). */
  create(request: ProgramCreateRequest<M>): Promise<ProgramSaveResult<M>>;
  /** Advance an existing head. A stale expected head refuses with the current head; never overwrites. */
  update(request: ProgramUpdateRequest<M>): Promise<ProgramSaveResult<M>>;
  /**
   * Write a chain with its existing IDs in this store's order: the revisions
   * oldest first, then the head's compatibility records, then the pointer as the commit point. The
   * pointer must be absent; one that already names the head resumes, and one naming an ancestor
   * in the chain (an earlier uncertain save) advances to the head. Any other pointer refuses
   * `exists` (KST_PROGRAM_HEAD_CONFLICT). No create check applies: the program already exists.
   */
  adopt(request: ProgramAdoptRequest<M>): Promise<ProgramSaveResult<M>>;
  open(programId: ProgramId): Promise<Program<M> | null>;
  list(): Promise<readonly Program<M>[]>;
  detachName(programId: ProgramId): Promise<void>;
  /** Head first, following `baseRevisionId` to the creating revision; null when absent. */
  history(programId: ProgramId): Promise<readonly ProgramRevisionRecord<M>[] | null>;
  /**
   * `history(programId)` without material, head first: each record is decoded once per store
   * (its link), so a walk after the first reads no record.
   */
  chain(programId: ProgramId): Promise<readonly ProgramChainLinkV1[] | null>;
  /**
   * One revision of the program's committed chain, or null when the program is absent or its chain
   * does not reach it: `history(programId)` filtered to that revision, decoding only that record.
   */
  revision(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
  }): Promise<ProgramRevisionRecord<M> | null>;
  /**
   * The recorded programs of one revision of `programId`, loaded as stored: every unit's bytes are
   * read and verified against its id; nothing is linked or prepared. A missing NF record or
   * unit refuses KST_PROGRAM_STORE_RECORD_INVALID `missing-unit`; an unknown revision KST_PROGRAM_STORE_RECORD_INVALID `missing-record`.
   */
  interpreted(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
  }): Promise<ProgramInterpretedV1>;
  /** Null when no verdict is recorded; refuses a revision of another program. */
  compatibilityFor(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
    readonly selector: AcceptedProjectRevisionSelectorV2;
  }): Promise<ProgramCompatibilityRecord | null>;
  /** Clear only the named suspension. */
  clearSuspension(request: ProgramClearSuspensionRequest): Promise<ProgramClearSuspensionResult>;
  suspensionFor(programId: ProgramId): Promise<ProgramSuspension | null>;
  /**
   * Settle one prepared requalification in one write-queue section: only
   * while the head is still `expectedHead`, record the verdict at `selector`
   * (create-only) and then suspend the head (suspended) or clear any
   * suspension (qualified). Idempotent; never writes a revision or moves the
   * head.
   */
  settleCompatibility(
    request: ProgramSettleCompatibilityRequest,
  ): Promise<ProgramSettleCompatibilityResult>;
  /**
   * Store catalog records, create-only: each digest is recomputed from its text and a mismatch
   * refuses KST_PROGRAM_STORE_RECORD_INVALID `malformed-request` before anything is written; a stored digest is skipped.
   * Write before saving any text that names them.
   */
  writeCatalogRecords(rows: readonly CatalogRecordRowV1[]): Promise<void>;
  /**
   * The stored records of `digests`, verified against their digest on first read and then held
   * for the store's lifetime. An unstored digest is absent from the map; a stored record whose
   * text does not hash to its digest refuses KST_PROGRAM_STORE_RECORD_INVALID `malformed-record`.
   */
  readCatalogRecords(digests: readonly string[]): Promise<ReadonlyMap<string, CatalogRecordV1>>;
}

/** A batched read of a program store's records (`ProgramStore.readCatalogRecords`). */
export type ProgramCatalogRecordReadsV1 = Pick<ProgramStore<unknown>, "readCatalogRecords">;

/**
 * The resolver of a parse of program `texts` (catalog records design 3.4): a scan of exactly the
 * texts the parse reads, one batched read of the records they name (none when they name none),
 * then a map lookup, so the parse stays synchronous. `app` is given when application text is parsed
 * with them: a digest the application texts name, and only such a digest, falls back to the project
 * history, so program text resolves exactly as program assembly and the save's closure check do.
 */
export async function programCatalogRecordResolverV1(
  store: ProgramCatalogRecordReadsV1,
  texts: Iterable<string>,
  app?: { readonly reads: CatalogRecordReadsV1; readonly texts: Iterable<string> },
): Promise<CatalogRecordResolverV1> {
  const digests = catalogRecordDigestsInTextsV1(texts);
  const program = digests.length === 0 ? undefined : await store.readCatalogRecords(digests);
  const appDigests = app === undefined ? [] : catalogRecordDigestsInTextsV1(app.texts);
  if (appDigests.length === 0)
    return program === undefined ? NO_CATALOG_RECORDS_V1 : (digest) => program.get(digest);
  const named = new Set(appDigests);
  return (digest) =>
    program?.get(digest) ??
    (named.has(digest) ? app!.reads.readCatalogRecords([digest]).get(digest) : undefined);
}

export interface ProgramStoreOptions<M> {
  /** The Project Instance this store belongs to; a record naming another refuses. */
  readonly projectId: ProjectInstanceId;
  readonly material: ProgramMaterialCodec<M>;
  /** `auth.enabled`: admit `user` programs. Off, their saves refuse KST_USER_PROGRAM_REQUIRES_AUTH. */
  readonly admitUserScope?: boolean;
}

function ownSelectorInput(value: unknown, at: string): AcceptedProjectRevisionSelectorV2 {
  try {
    return parseAcceptedProjectRevisionSelectorV2(value);
  } catch (error) {
    throw new TypeError(`${at} must be an exact accepted selector`, { cause: error });
  }
}

/** Own a save's admitted NF records: one per projection, with the bytes of its units. */
function ownInterpretedInput(value: unknown, at: string): ProgramInterpretedV1 {
  if (value === null || typeof value !== "object")
    throw new TypeError(`${at} must name the client and server NF records`);
  const { client, server } = value as ProgramInterpretedV1;
  for (const [projection, program] of [
    ["client", client],
    ["server", server],
  ] as const) {
    if (
      program === null ||
      typeof program !== "object" ||
      typeof program.id !== "string" ||
      !ArrayBuffer.isView(program.recordBytes) ||
      !(program.recordParts instanceof Map) ||
      !(program.units instanceof Map) ||
      program.record?.projection !== projection ||
      !Array.isArray(program.record.units)
    ) {
      throw new TypeError(`${at}.${projection} must be a ${projection} NF record with its units`);
    }
  }
  return Object.freeze({ client, server });
}

function interpretedIds(interpreted: ProgramInterpretedV1): ProgramInterpretedIdsV1 {
  return Object.freeze({ client: interpreted.client.id, server: interpreted.server.id });
}

const textDecoder = new TextDecoder("utf-8", { fatal: true });
const textEncoder = new TextEncoder();

function sameSelector(
  left: AcceptedProjectRevisionSelectorV2,
  right: AcceptedProjectRevisionSelectorV2,
): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

type MutableWrite = "written" | "conflict";

/** Revision records a store keeps after reading or writing them: a head and its recent bases. */
const RECENT_REVISION_RECORDS = 4;

abstract class ProgramStoreBase<M> implements ProgramStore<M> {
  readonly projectId: ProjectInstanceId;
  readonly admitsUserScope: boolean;
  readonly #material: ProgramMaterialCodec<M>;
  protected readonly codecs: ProgramCodecs<M>;
  /**
   * Each revision's program, scope and base, from revision records this store verified on read or
   * wrote. Revision records are create-only, never deleted, and their id derives from these
   * fields, so a link never changes: walking a chain reads links instead of decoding records.
   */
  readonly #links = new Map<
    ProgramRevisionId,
    Readonly<{
      programId: ProgramId;
      scope: ProgramScope;
      base: ProgramRevisionId | null;
      origin: ProgramRevisionOrigin;
      invocation: SourceInvocationKeyV1 | null;
    }>
  >();
  /**
   * The most recently read or written revision records, oldest first. A record is immutable and
   * was verified when read or owned when written, so a later read of the same id (every `open`
   * reads the head) returns it without decoding the stored bytes again.
   */
  readonly #recent = new Map<ProgramRevisionId, ProgramRevisionRecord<M>>();
  /** Catalog records verified on read. Immutable and never deleted, so held without invalidation. */
  readonly #catalogRecords = new Map<string, CatalogRecordV1>();
  /** Catalog records this store wrote or confirmed durable: a later write skips them. */
  readonly #durableCatalogRecords = new Set<string>();
  /** Catalog records observed stored by a probe or a read: the closure check skips them. */
  readonly #observedCatalogRecords = new Set<string>();

  protected constructor(options: ProgramStoreOptions<M>) {
    this.projectId = ownProgramProjectId(options.projectId, "program store projectId");
    this.admitsUserScope = options.admitUserScope === true;
    this.#material = options.material;
    this.codecs = programCodecs(options.material);
  }

  protected abstract readPointer(programId: ProgramId): Promise<ProgramPointerRecord | null>;
  protected abstract listPointerIds(): Promise<readonly ProgramId[]>;
  protected abstract writePointer(
    programId: ProgramId,
    expectedRowRevision: number | null,
    record: ProgramPointerRecord,
  ): Promise<MutableWrite>;
  protected abstract readRevision(
    revisionId: ProgramRevisionId,
  ): Promise<ProgramRevisionRecord<M> | null>;
  protected abstract createRevision(
    record: ProgramRevisionRecord<M>,
  ): Promise<"created" | "exists">;
  protected abstract readCompatibility(
    compatibilityId: ProgramCompatibilityRecord["compatibilityId"],
  ): Promise<ProgramCompatibilityRecord | null>;
  protected abstract createCompatibility(
    record: ProgramCompatibilityRecord,
  ): Promise<"created" | "exists">;
  protected abstract readUnit(unitId: NfUnitId): Promise<ProgramUnitRecord | null>;
  /** Whether a unit record exists, without reading it (its content is verified on read). */
  protected abstract hasUnit(unitId: NfUnitId): Promise<boolean>;
  protected abstract createUnit(record: ProgramUnitRecord): Promise<"created" | "exists">;
  protected abstract readNfRecord(recordId: NfRecordId): Promise<ProgramNfRecord | null>;
  /** Whether an NF record exists, without reading it (its content is verified on read). */
  protected abstract hasNfRecord(recordId: NfRecordId): Promise<boolean>;
  protected abstract createNfRecord(record: ProgramNfRecord): Promise<"created" | "exists">;
  protected abstract readCatalogRecord(digest: string): Promise<ProgramCatalogRecord | null>;
  /** Whether a catalog record exists, without reading it (its content is verified on read). */
  protected abstract hasCatalogRecord(digest: string): Promise<boolean>;
  protected abstract createCatalogRecord(
    record: ProgramCatalogRecord,
  ): Promise<"created" | "exists">;
  protected abstract readSuspension(programId: ProgramId): Promise<ProgramSuspensionRecord | null>;
  protected abstract writeSuspension(
    programId: ProgramId,
    expectedRowRevision: number | null,
    record: ProgramSuspensionRecord,
  ): Promise<MutableWrite>;
  /** Make the named record directory's entries durable (directory fsync). */
  protected abstract confirmDurable(record: ProgramRecordDirectory): Promise<void>;
  /** Refuse unless the store root is a real directory. */
  protected abstract checkRoot(): Promise<void>;
  protected abstract underWriteAuthority<T>(operation: () => Promise<T>): Promise<T>;

  // ---- bound loads: decode faults, identity and project binding ----

  async #guard<T>(record: ProgramRecordName, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof ProgramStoreError) throw error;
      if (error instanceof AtomicRecordError || error instanceof TypeError) {
        throw storeFault("malformed-record", record, "durable record does not decode", error);
      }
      throw storeFault("read-failed", record, "durable record could not be read", error);
    }
  }

  /** Own a request's inputs; a malformed internal request is a coded system fault. */
  #request<T>(own: () => T): T {
    try {
      return own();
    } catch (error) {
      if (error instanceof ProgramStoreError) throw error;
      throw storeFault(
        "malformed-request",
        "request",
        error instanceof Error ? error.message : "request does not decode",
        error,
      );
    }
  }

  /** Run one read-only operation; any uncoded failure is a KST_PROGRAM_STORE_RECORD_INVALID read fault. */
  async #reading<T>(operation: () => Promise<T>): Promise<T> {
    try {
      await this.checkRoot();
      return await operation();
    } catch (error) {
      if (error instanceof ProgramStoreError) throw error;
      throw storeFault("read-failed", "store", "store read failed", error);
    }
  }

  /**
   * Run one mutation in this store's write queue. Each durable write maps its
   * own failures; anything uncoded that still reaches here (a lease or queue
   * failure) has an outcome the store cannot prove, so it is `unknown`.
   */
  async #writing<T>(programId: ProgramId | null, operation: () => Promise<T>): Promise<T> {
    try {
      await this.checkRoot();
      return await this.underWriteAuthority(operation);
    } catch (error) {
      if (error instanceof ProgramStoreError) throw error;
      throw unsettled("unknown", programId, error);
    }
  }

  #bind(projectId: ProjectInstanceId, record: ProgramRecordName): void {
    if (projectId !== this.projectId) {
      throw storeFault("foreign-project", record, "record belongs to another project instance");
    }
  }

  async #pointer(programId: ProgramId): Promise<ProgramPointerRecord | null> {
    const record = await this.#guard("program", () => this.readPointer(programId));
    if (record === null) return null;
    this.#bind(record.projectId, "program");
    if (record.programId !== programId) {
      throw storeFault("identity-mismatch", "program", "pointer does not name its own program");
    }
    return record;
  }

  async #revision(revisionId: ProgramRevisionId): Promise<ProgramRevisionRecord<M> | null> {
    const recent = this.#recent.get(revisionId);
    if (recent !== undefined) {
      this.#retain(recent);
      return recent;
    }
    const record = await this.#guard("revision", () => this.readRevision(revisionId));
    if (record === null) return null;
    this.#bind(record.projectId, "revision");
    if (record.revisionId !== revisionId) {
      throw storeFault(
        "identity-mismatch",
        "revision",
        "record does not carry its own revision id",
      );
    }
    this.#retain(record);
    return record;
  }

  /** Link a revision this store verified or wrote and keep it among the recent records. */
  #retain(record: ProgramRevisionRecord<M>): void {
    this.#links.set(
      record.revisionId,
      Object.freeze({
        programId: record.programId,
        scope: record.scope,
        base: record.baseRevisionId,
        origin: record.origin,
        invocation: record.invocation,
      }),
    );
    this.#recent.delete(record.revisionId);
    this.#recent.set(record.revisionId, record);
    if (this.#recent.size > RECENT_REVISION_RECORDS)
      this.#recent.delete(this.#recent.keys().next().value!);
  }

  /** The base of a revision the pointer's chain names, from its link or, once, its record. */
  async #baseOf(
    pointer: ProgramPointerRecord,
    revisionId: ProgramRevisionId,
  ): Promise<ProgramRevisionId | null> {
    const link = this.#links.get(revisionId);
    if (link === undefined) return (await this.#revisionOf(pointer, revisionId)).baseRevisionId;
    if (link.programId !== pointer.programId || link.scope !== pointer.scope) {
      throw storeFault(
        "identity-mismatch",
        "revision",
        `${revisionId} does not belong to ${pointer.programId}`,
      );
    }
    return link.base;
  }

  /** Whether the pointer's chain reaches `revisionId`. */
  async #reaches(pointer: ProgramPointerRecord, revisionId: ProgramRevisionId): Promise<boolean> {
    let cursor: ProgramRevisionId | null = pointer.headRevisionId;
    while (cursor !== null) {
      if (cursor === revisionId) return true;
      cursor = await this.#baseOf(pointer, cursor);
    }
    return false;
  }

  /** A revision the pointer's chain names: it must exist and belong to that program. */
  async #revisionOf(
    pointer: ProgramPointerRecord,
    revisionId: ProgramRevisionId,
  ): Promise<ProgramRevisionRecord<M>> {
    const record = await this.#revision(revisionId);
    if (record === null)
      throw storeFault("missing-record", "revision", `${revisionId} is not in the store`);
    if (record.programId !== pointer.programId || record.scope !== pointer.scope) {
      throw storeFault(
        "identity-mismatch",
        "revision",
        `${revisionId} does not belong to ${pointer.programId}`,
      );
    }
    return record;
  }

  async #compatibility(
    programId: ProgramId,
    revisionId: ProgramRevisionId,
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<ProgramCompatibilityRecord | null> {
    const compatibilityId = programCompatibilityId(revisionId, selector);
    const record = await this.#guard("compatibility", () =>
      this.readCompatibility(compatibilityId),
    );
    if (record === null) return null;
    this.#bind(record.projectId, "compatibility");
    if (record.compatibilityId !== compatibilityId) {
      throw storeFault("identity-mismatch", "compatibility", "record does not carry its own id");
    }
    if (record.programId !== programId) {
      throw storeFault(
        "identity-mismatch",
        "compatibility",
        `record belongs to ${record.programId}, not ${programId}`,
      );
    }
    return record;
  }

  async #suspension(programId: ProgramId): Promise<ProgramSuspensionRecord | null> {
    const record = await this.#guard("suspension", () => this.readSuspension(programId));
    if (record === null) return null;
    this.#bind(record.projectId, "suspension");
    if (record.programId !== programId) {
      throw storeFault("identity-mismatch", "suspension", "record does not name its own program");
    }
    return record;
  }

  async #nfRecord(recordId: NfRecordId): Promise<{
    readonly record: NfRecordV1;
    readonly bytes: Uint8Array;
    readonly parts: ReadonlyMap<`b3:${string}`, Uint8Array>;
  } | null> {
    const stored = await this.#guard("nf-record", () => this.readNfRecord(recordId));
    if (stored === null) return null;
    if (stored.recordId !== recordId) {
      throw storeFault("identity-mismatch", "nf-record", "record does not carry its own id");
    }
    // The id was verified against these bytes when the record was owned.
    try {
      const { bytes, parts } = programNfRecordOfText(stored.text);
      return { record: decodeNfRecordV1(bytes, { verify: "issuer" }, parts), bytes, parts };
    } catch (error) {
      // A part the stored root names but the stored text lacks is a missing closure (KST_HISTORY_INTEGRITY_FAILED).
      if (error instanceof NfRecordPartMissingError)
        throw new InterpretedClosureMissingError(recordId, error.partId);
      throw storeFault("malformed-record", "nf-record", `${recordId} does not decode`, error);
    }
  }

  async #unit(unitId: NfUnitId): Promise<Uint8Array | null> {
    const stored = await this.#guard("unit", () => this.readUnit(unitId));
    if (stored === null) return null;
    if (stored.unitId !== unitId)
      throw storeFault("identity-mismatch", "unit", "record does not carry its own id");
    return textEncoder.encode(stored.text);
  }

  #missingRecord(recordId: NfRecordId): ProgramStoreError {
    return storeFault("missing-unit", "nf-record", `NF record ${recordId} is not in the store`);
  }

  #missingUnit(recordId: NfRecordId, unitId: NfUnitId): ProgramStoreError {
    return storeFault(
      "missing-unit",
      "unit",
      `unit ${unitId} of NF record ${recordId} is not in the store`,
    );
  }

  /** Load a revision's recorded programs as stored; every unit is read and verified. */
  async #loadInterpreted(ids: ProgramInterpretedIdsV1): Promise<ProgramInterpretedV1> {
    const load = async (recordId: NfRecordId): Promise<ProgramIssuedRecordV1> => {
      const stored = await this.#nfRecord(recordId);
      if (stored === null) throw this.#missingRecord(recordId);
      const units = new Map<NfUnitId, Uint8Array>();
      for (const { unitId } of stored.record.units) {
        if (units.has(unitId)) continue;
        const bytes = await this.#unit(unitId);
        if (bytes === null) throw this.#missingUnit(recordId, unitId);
        units.set(unitId, bytes);
      }
      return Object.freeze({
        id: recordId,
        record: stored.record,
        recordBytes: stored.bytes,
        recordParts: stored.parts,
        units,
      });
    };
    return Object.freeze({ client: await load(ids.client), server: await load(ids.server) });
  }

  /**
   * The pointer-write check: the revision's NF records and every unit
   * they name must be stored, else KST_PROGRAM_STORE_RECORD_INVALID `missing-unit`. A record this save wrote and still holds
   * (`held`) is checked for presence and its roster read from memory: its id is bound to the bytes
   * this process issued, so they are not read back and hashed.
   * Any other record (one a crashed earlier save left) is read back and verified. A unit this save
   * found already stored (`present`) is not probed again; one it wrote is, which catches a lost
   * write.
   */
  async #checkClosure(
    ids: ProgramInterpretedIdsV1,
    held: ReadonlyMap<string, ProgramIssuedRecordV1>,
    present: ReadonlySet<string>,
  ): Promise<void> {
    for (const recordId of [ids.client, ids.server]) {
      let units: NfRecordV1["units"];
      const program = held.get(recordId);
      if (program !== undefined) {
        if (!(await this.#guard("nf-record", () => this.hasNfRecord(recordId))))
          throw this.#missingRecord(recordId);
        units = program.record.units;
      } else {
        const stored = await this.#nfRecord(recordId);
        if (stored === null) throw this.#missingRecord(recordId);
        units = stored.record.units;
      }
      for (const { unitId } of units) {
        if (present.has(unitId)) continue;
        if (!(await this.#guard("unit", () => this.hasUnit(unitId))))
          throw this.#missingUnit(recordId, unitId);
      }
    }
  }

  /** The catalog record digests a material's module texts name. */
  #namedCatalogRecords(material: M): ReadonlySet<string> {
    const named = new Set<string>();
    for (const text of this.#material.moduleTexts(material))
      for (const digest of catalogRecordDigestsInTextV1(text)) named.add(digest);
    return named;
  }

  /**
   * The pointer-write check for catalog records: every record the revision's source names must be
   * stored, else KST_PROGRAM_STORE_RECORD_INVALID `missing-unit`. A record this store observed stored is not probed again;
   * one it wrote is, which catches a lost write.
   */
  async #checkCatalogRecords(material: M): Promise<void> {
    for (const digest of this.#namedCatalogRecords(material)) {
      if (this.#observedCatalogRecords.has(digest)) continue;
      if (!(await this.#guard("catalog-record", () => this.hasCatalogRecord(digest)))) {
        throw storeFault(
          "missing-unit",
          "catalog-record",
          `catalog record ${digest} named by the revision's source is not in the store`,
        );
      }
      this.#observedCatalogRecords.add(digest);
    }
  }

  /**
   * Write verified catalog record rows create-only, skipping those already stored; then re-sync
   * the directory when one existed, since a prior attempt may have left it unconfirmed.
   */
  async #putCatalogRecords(
    programId: ProgramId | null,
    rows: readonly CatalogRecordRowV1[],
  ): Promise<void> {
    let existed = false;
    const written: string[] = [];
    for (const { digest, text } of rows) {
      if (this.#durableCatalogRecords.has(digest)) continue;
      let stored: boolean;
      try {
        stored = await this.hasCatalogRecord(digest);
      } catch (error) {
        if (error instanceof ProgramStoreError) throw error;
        throw unsettled("not-committed", programId, error);
      }
      if (stored) {
        existed = true;
        this.#observedCatalogRecords.add(digest);
      } else if (
        await this.#putContent(
          "catalog-record",
          programId,
          () => this.createCatalogRecord(verifiedProgramCatalogRecord(digest, text)),
          () => this.hasCatalogRecord(digest),
        )
      ) {
        existed = true;
      }
      written.push(digest);
    }
    if (existed) await this.#confirm("catalog-record", programId, "not-committed");
    for (const digest of written) this.#durableCatalogRecords.add(digest);
  }

  async #view(pointer: ProgramPointerRecord): Promise<Program<M>> {
    return Object.freeze({
      programId: pointer.programId,
      projectId: pointer.projectId,
      scope: pointer.scope,
      ...(pointer.ownerUserId === undefined ? {} : { ownerUserId: pointer.ownerUserId }),
      rowRevision: pointer.rowRevision,
      ...(pointer.name === undefined ? {} : { name: pointer.name }),
      head: await this.#revisionOf(pointer, pointer.headRevisionId),
    });
  }

  // ---- settled writes ----

  async #confirm(
    record: ProgramRecordDirectory,
    programId: ProgramId | null,
    outcome: ProgramSettlementOutcome,
  ): Promise<void> {
    try {
      await this.confirmDurable(record);
    } catch (error) {
      throw unsettled(outcome, programId, error);
    }
  }

  /**
   * Create one immutable record, or accept an identical existing one. A write
   * error is resolved by reading the record back: present and identical means
   * the write landed, so re-sync its directory and continue.
   */
  async #putImmutable<T>(
    record: "revision" | "compatibility",
    programId: ProgramId,
    create: () => Promise<"created" | "exists">,
    read: () => Promise<T | null>,
    same: (existing: T) => boolean,
  ): Promise<{ readonly value: T | null; readonly existed: boolean }> {
    let outcome: "created" | "exists";
    try {
      outcome = await create();
    } catch (error) {
      if (error instanceof ProgramStoreError) throw error;
      // Anything but an atomic write error failed before a temporary file could publish.
      if (!(error instanceof AtomicWriteError)) throw unsettled("not-committed", programId, error);
      let observed: T | null;
      try {
        observed = await read();
      } catch (readError) {
        throw unsettled("not-committed", programId, new AggregateError([error, readError]));
      }
      if (observed === null || !same(observed)) throw unsettled("not-committed", programId, error);
      await this.#confirm(record, programId, "not-committed");
      return { value: observed, existed: false };
    }
    if (outcome === "created") return { value: null, existed: false };
    const existing = await read();
    if (existing === null || !same(existing)) {
      throw storeFault(
        "record-conflict",
        record,
        "an existing record disagrees with its recomputed content",
      );
    }
    await this.#confirm(record, programId, "not-committed");
    return { value: existing, existed: true };
  }

  /**
   * Compare-and-replace one mutable record. A write error is resolved by
   * re-reading it: the target means committed (after a directory re-sync),
   * the prior row means not committed, anything else is unknown.
   */
  async #replaceMutable<T extends { readonly rowRevision: number }>(
    record: "program" | "suspension",
    programId: ProgramId,
    write: () => Promise<MutableWrite>,
    read: () => Promise<T | null>,
    expectedRowRevision: number | null,
    target: T,
  ): Promise<MutableWrite> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof ProgramStoreError) throw error;
      // Anything but an atomic write error failed before the replacing rename.
      if (!(error instanceof AtomicWriteError)) throw unsettled("not-committed", programId, error);
      let observed: T | null;
      try {
        observed = await read();
      } catch (readError) {
        throw unsettled("unknown", programId, new AggregateError([error, readError]));
      }
      if (observed !== null && canonicalJson(observed) === canonicalJson(target)) {
        await this.#confirm(record, programId, "unknown");
        return "written";
      }
      if ((observed?.rowRevision ?? null) === expectedRowRevision)
        throw unsettled("not-committed", programId, error);
      throw unsettled("unknown", programId, error);
    }
  }

  #compatibilityRecord(
    programId: ProgramId,
    revisionId: ProgramRevisionId,
    selector: AcceptedProjectRevisionSelectorV2,
    verdict: {
      readonly verdict: ProgramVerdict;
      readonly diagnostics: readonly ProgramDiagnostic[];
    },
  ): ProgramCompatibilityRecord {
    return this.codecs.compatibility.own({
      format: PROGRAM_STORE_FORMAT,
      recordKind: "program-compatibility",
      compatibilityId: programCompatibilityId(revisionId, selector),
      programId,
      projectId: this.projectId,
      revisionId,
      selector,
      verdict: verdict.verdict,
      diagnostics: verdict.diagnostics,
    });
  }

  /**
   * Create one content-addressed record (a unit or NF record), or accept an existing one:
   * the same file name is the same id, and its content is verified when it is read. A write error
   * is resolved by observing the file. Returns whether it already existed.
   */
  async #putContent(
    record: "unit" | "nf-record" | "catalog-record",
    programId: ProgramId | null,
    create: () => Promise<"created" | "exists">,
    present: () => Promise<boolean>,
  ): Promise<boolean> {
    try {
      return (await create()) === "exists";
    } catch (error) {
      if (error instanceof ProgramStoreError) throw error;
      if (!(error instanceof AtomicWriteError)) throw unsettled("not-committed", programId, error);
      let landed: boolean;
      try {
        landed = await present();
      } catch (readError) {
        throw unsettled("not-committed", programId, new AggregateError([error, readError]));
      }
      if (!landed) throw unsettled("not-committed", programId, error);
      await this.#confirm(record, programId, "not-committed");
      return false;
    }
  }

  /**
   * Write a revision's programs, units first, each create-only; then re-sync what existed. The
   * programs are this process's issuer data or records verified when read, so their ids
   * are not hashed again here; a later read from storage verifies them. A unit already stored (an
   * unchanged module's) is only probed, never decoded or encoded, and is added to `present`.
   */
  async #putInterpreted(
    programId: ProgramId,
    interpreted: ProgramInterpretedV1,
    present: Set<string>,
  ): Promise<void> {
    const existed = new Set<"unit" | "nf-record">();
    const seen = new Set<string>();
    for (const program of [interpreted.client, interpreted.server]) {
      for (const { unitId } of program.record.units) {
        if (present.has(unitId) || seen.has(unitId)) continue;
        seen.add(unitId);
        const bytes = program.units.get(unitId);
        if (bytes === undefined) {
          throw storeFault(
            "malformed-request",
            "request",
            `NF record ${program.id} names unit ${unitId} without its bytes`,
          );
        }
        let stored: boolean;
        try {
          stored = await this.hasUnit(unitId);
        } catch (error) {
          if (error instanceof ProgramStoreError) throw error;
          throw unsettled("not-committed", programId, error);
        }
        workCount(
          stored
            ? "project-service.program-store.unit-present"
            : "project-service.program-store.unit-written",
        );
        if (
          stored ||
          (await this.#putContent(
            "unit",
            programId,
            () => this.createUnit(issuedProgramUnitRecord(unitId, textDecoder.decode(bytes))),
            () => this.hasUnit(unitId),
          ))
        ) {
          existed.add("unit");
        }
        if (stored) present.add(unitId);
      }
      const record = issuedProgramNfRecord(
        program.id,
        programNfRecordText(program.recordBytes, program.recordParts),
      );
      if (
        await this.#putContent(
          "nf-record",
          programId,
          () => this.createNfRecord(record),
          async () => (await this.readNfRecord(program.id)) !== null,
        )
      )
        existed.add("nf-record");
    }
    // A prior attempt may have left an existing entry unconfirmed.
    for (const record of existed) await this.#confirm(record, programId, "not-committed");
  }

  async #putCompatibility(record: ProgramCompatibilityRecord): Promise<{
    readonly compatibility: ProgramCompatibilityRecord;
    readonly existed: boolean;
  }> {
    const expected = canonicalJson(record);
    const put = await this.#putImmutable(
      "compatibility",
      record.programId,
      () => this.createCompatibility(record),
      () => this.#compatibility(record.programId, record.revisionId, record.selector),
      (existing) => canonicalJson(existing) === expected,
    );
    return { compatibility: put.value ?? record, existed: put.existed };
  }

  /** The revision is committed exactly when the pointer's chain reaches it. */
  async #committed(pointer: ProgramPointerRecord, revisionId: ProgramRevisionId): Promise<boolean> {
    if ((await this.#revision(revisionId)) === null) return false;
    return this.#reaches(pointer, revisionId);
  }

  async #resume(
    pointer: ProgramPointerRecord,
    revisionId: ProgramRevisionId,
    selector: AcceptedProjectRevisionSelectorV2,
    verdict: {
      readonly verdict: ProgramVerdict;
      readonly diagnostics: readonly ProgramDiagnostic[];
    },
  ): Promise<ProgramSaveResult<M>> {
    const revision = await this.#revisionOf(pointer, revisionId);
    let compatibility: ProgramCompatibilityRecord;
    try {
      ({ compatibility } = await this.#putCompatibility(
        this.#compatibilityRecord(pointer.programId, revisionId, selector, verdict),
      ));
    } catch (error) {
      if (error instanceof ProgramStoreError && error.diagnostic.code === PROGRAM_SAVE_UNSETTLED) {
        throw unsettled("unknown", pointer.programId, error);
      }
      throw error;
    }
    // A prior attempt may have ended with any of these entries unconfirmed.
    for (const record of ["revision", "program"] as const)
      await this.#confirm(record, pointer.programId, "unknown");
    return Object.freeze({
      kind: "saved" as const,
      program: await this.#view(pointer),
      revision,
      isHead: pointer.headRevisionId === revisionId,
      compatibility,
      resumed: true,
    });
  }

  async #commit(input: {
    readonly programId: ProgramId;
    readonly scope: ProgramScope;
    readonly ownerUserId?: string;
    readonly baseRevisionId: ProgramRevisionId | null;
    readonly revisionId: ProgramRevisionId;
    readonly material: M;
    readonly selector: AcceptedProjectRevisionSelectorV2;
    readonly verdict: {
      readonly verdict: ProgramVerdict;
      readonly diagnostics: readonly ProgramDiagnostic[];
    };
    readonly interpreted: ProgramInterpretedV1;
    readonly expectedRowRevision: number | null;
    readonly name?: string;
    readonly origin?: "requalification";
    readonly invocation: SourceInvocationKeyV1 | null;
  }): Promise<ProgramSaveResult<M>> {
    // Units and NF records first: a revision record names only a stored closure.
    const present = new Set<string>();
    await this.#putInterpreted(input.programId, input.interpreted, present);
    const candidate = this.codecs.revision.own({
      format: PROGRAM_STORE_FORMAT,
      recordKind: "program-revision",
      revisionId: input.revisionId,
      programId: input.programId,
      scope: input.scope,
      projectId: this.projectId,
      baseRevisionId: input.baseRevisionId,
      material: input.material,
      admittedAgainst: input.selector,
      interpreted: interpretedIds(input.interpreted),
      origin: input.origin ?? "author",
      invocation: input.invocation,
    });
    // Same id means same program, scope, project, base and material: the id is
    // verified against content on every decode. An existing record keeps the
    // selector and NF records of the admission that first wrote it.
    const put = await this.#putImmutable(
      "revision",
      input.programId,
      () => this.createRevision(candidate),
      () => this.#revision(candidate.revisionId),
      () => true,
    );
    const revision = put.value ?? candidate;
    this.#retain(revision);
    const { compatibility } = await this.#putCompatibility(
      this.#compatibilityRecord(
        input.programId,
        revision.revisionId,
        input.selector,
        input.verdict,
      ),
    );
    await this.#checkClosure(revision.interpreted, heldRecords([input.interpreted]), present);
    await this.#checkCatalogRecords(revision.material);
    const target = this.codecs.pointer.own({
      format: PROGRAM_STORE_FORMAT,
      recordKind: "program",
      programId: input.programId,
      projectId: this.projectId,
      scope: input.scope,
      ...(input.ownerUserId === undefined ? {} : { ownerUserId: input.ownerUserId }),
      rowRevision: (input.expectedRowRevision ?? -1) + 1,
      headRevisionId: revision.revisionId,
      ...(input.name === undefined ? {} : { name: input.name }),
    });
    const written = await this.#replaceMutable(
      "program",
      input.programId,
      () => this.writePointer(input.programId, input.expectedRowRevision, target),
      () => this.#pointer(input.programId),
      input.expectedRowRevision,
      target,
    );
    if (written === "conflict") {
      const current = await this.#pointer(input.programId);
      return current === null
        ? headRefusal("missing", input.programId, null)
        : headRefusal(
            input.expectedRowRevision === null ? "exists" : "stale-head",
            input.programId,
            current.headRevisionId,
          );
    }
    return Object.freeze({
      kind: "saved" as const,
      program: Object.freeze({
        programId: target.programId,
        projectId: target.projectId,
        scope: target.scope,
        ...(target.ownerUserId === undefined ? {} : { ownerUserId: target.ownerUserId }),
        rowRevision: target.rowRevision,
        ...(target.name === undefined ? {} : { name: target.name }),
        head: revision,
      }),
      revision,
      isHead: true,
      compatibility,
      resumed: false,
    });
  }

  #ownSaveInput(request: {
    readonly material: unknown;
    readonly selector: unknown;
    readonly compatibility: ProgramCompatibilityInput;
    readonly interpreted: ProgramInterpretedV1;
  }) {
    if (request.compatibility === null || typeof request.compatibility !== "object") {
      throw new TypeError("program save compatibility must be an object");
    }
    return {
      material: ownProgramMaterial(this.#material, request.material),
      selector: ownSelectorInput(request.selector, "program save selector"),
      verdict: ownProgramVerdict(
        request.compatibility.verdict,
        request.compatibility.diagnostics,
        "program save compatibility",
      ),
      interpreted: ownInterpretedInput(request.interpreted, "program save interpreted"),
    };
  }

  // ---- public operations ----

  async create(request: ProgramCreateRequest<M>): Promise<ProgramSaveResult<M>> {
    const { programId, scope, input, name, invocation } = this.#request(() => ({
      programId: ownProgramId(request.programId),
      scope: ownProgramScope(request.scope),
      name: request.name === undefined ? undefined : ownProgramName(request.name),
      input: this.#ownSaveInput(request),
      invocation:
        request.invocation === undefined ? null : parseSourceInvocationKeyV1(request.invocation),
    }));
    if (scope === "user" && !this.admitsUserScope) return scopeRefusal(null);
    const ownerUserId = this.#request(() => ownProgramOwner(scope, request.ownerUserId));
    const revisionId = programRevisionId({
      programId,
      scope,
      projectId: this.projectId,
      baseRevisionId: null,
      material: input.material,
      invocation,
    });
    return this.#writing(programId, async () => {
      const pointer = await this.#pointer(programId);
      if (pointer !== null) {
        if (await this.#committed(pointer, revisionId)) {
          return this.#resume(pointer, revisionId, input.selector, input.verdict);
        }
        return headRefusal("exists", programId, pointer.headRevisionId);
      }
      return this.#commit({
        programId,
        scope,
        ...(ownerUserId === undefined ? {} : { ownerUserId }),
        baseRevisionId: null,
        revisionId,
        ...input,
        expectedRowRevision: null,
        ...(name === undefined ? {} : { name }),
        invocation,
      });
    });
  }

  async update(request: ProgramUpdateRequest<M>): Promise<ProgramSaveResult<M>> {
    const { programId, expectedHead, input, origin, invocation } = this.#request(() => ({
      programId: ownProgramId(request.programId),
      expectedHead: ownProgramRevisionId(request.expectedHead, "program update expectedHead"),
      input: this.#ownSaveInput(request),
      invocation:
        request.invocation === undefined ? null : parseSourceInvocationKeyV1(request.invocation),
      origin:
        request.origin === undefined || request.origin === "requalification"
          ? request.origin
          : (() => {
              throw new TypeError("program update origin must be requalification");
            })(),
    }));
    return this.#writing(programId, async () => {
      const pointer = await this.#pointer(programId);
      if (pointer === null) return headRefusal("missing", programId, null);
      if (pointer.scope === "user" && !this.admitsUserScope)
        return scopeRefusal(pointer.headRevisionId);
      const revisionId = programRevisionId({
        programId,
        scope: pointer.scope,
        projectId: this.projectId,
        baseRevisionId: expectedHead,
        material: input.material,
        invocation: origin === "requalification" ? null : invocation,
      });
      if (pointer.headRevisionId !== expectedHead) {
        if (await this.#committed(pointer, revisionId)) {
          return this.#resume(pointer, revisionId, input.selector, input.verdict);
        }
        return headRefusal("stale-head", programId, pointer.headRevisionId);
      }
      return this.#commit({
        programId,
        scope: pointer.scope,
        ...(pointer.ownerUserId === undefined ? {} : { ownerUserId: pointer.ownerUserId }),
        baseRevisionId: expectedHead,
        revisionId,
        ...input,
        expectedRowRevision: pointer.rowRevision,
        ...(pointer.name === undefined ? {} : { name: pointer.name }),
        ...(origin === undefined ? {} : { origin }),
        invocation: origin === "requalification" ? null : invocation,
      });
    });
  }

  async adopt(request: ProgramAdoptRequest<M>): Promise<ProgramSaveResult<M>> {
    const { programId, chain, verdicts, name } = this.#request(() => {
      const programId = ownProgramId(request.programId);
      if (!Array.isArray(request.chain) || request.chain.length === 0)
        throw new TypeError("program chain must name its head");
      if (!Array.isArray(request.compatibility) || request.compatibility.length === 0) {
        throw new TypeError("program chain needs the head's compatibility");
      }
      if (typeof request.interpreted !== "function")
        throw new TypeError("program chain needs its programs' source");
      if (typeof request.catalogRecords !== "function")
        throw new TypeError("program chain needs its catalog records' source");
      const chain = request.chain.map((record) => this.codecs.revision.own(record));
      chain.forEach((record, index) => {
        if (
          record.programId !== programId ||
          record.projectId !== this.projectId ||
          record.scope !== chain[0]!.scope
        ) {
          throw new TypeError("program chain revision belongs to another program");
        }
        if (record.baseRevisionId !== (chain[index + 1]?.revisionId ?? null)) {
          throw new TypeError("program chain is not one program's history, head first");
        }
      });
      const verdicts = request.compatibility.map((row) => ({
        selector: ownSelectorInput(row.selector, "program chain compatibility selector"),
        verdict: ownProgramVerdict(row.verdict, row.diagnostics, "program chain compatibility"),
      }));
      return {
        programId,
        chain,
        verdicts,
        name: request.name === undefined ? undefined : ownProgramName(request.name),
      };
    });
    const head = chain[0]!;
    if (head.scope === "user" && !this.admitsUserScope) return scopeRefusal(null);
    const requestedOwner = this.#request(() => ownProgramOwner(head.scope, request.ownerUserId));
    return this.#writing(programId, async () => {
      const pointer = await this.#pointer(programId);
      const committed =
        pointer === null
          ? chain.length
          : chain.findIndex((row) => row.revisionId === pointer.headRevisionId);
      if (committed < 0) return headRefusal("exists", programId, pointer!.headRevisionId);
      const putVerdicts = async () => {
        let compatibility!: ProgramCompatibilityRecord;
        for (const { selector, verdict } of verdicts) {
          ({ compatibility } = await this.#putCompatibility(
            this.#compatibilityRecord(programId, head.revisionId, selector, verdict),
          ));
        }
        return compatibility;
      };
      if (committed === 0) {
        // The pointer already names the head: the chain committed earlier, possibly unconfirmed.
        let compatibility: ProgramCompatibilityRecord;
        try {
          compatibility = await putVerdicts();
        } catch (error) {
          if (
            error instanceof ProgramStoreError &&
            error.diagnostic.code === PROGRAM_SAVE_UNSETTLED
          ) {
            throw unsettled("unknown", programId, error);
          }
          throw error;
        }
        for (const record of ["revision", "program"] as const)
          await this.#confirm(record, programId, "unknown");
        return Object.freeze({
          kind: "saved" as const,
          program: await this.#view(pointer!),
          revision: head,
          isHead: true,
          compatibility,
          resumed: true,
        });
      }
      // Oldest first, each revision after its units and NF records, so a crash leaves only
      // unreferenced immutable records. An identical record left by a crashed earlier save is
      // accepted: the ID is verified against content on decode.
      const adopted: ProgramInterpretedV1[] = [];
      const present = new Set<string>();
      for (const revision of chain.slice(0, committed).reverse()) {
        const programs = await request.interpreted(revision);
        adopted.push(programs);
        this.#request(() => {
          const owned = ownInterpretedInput(programs, "program chain interpreted");
          if (
            owned.client.id !== revision.interpreted.client ||
            owned.server.id !== revision.interpreted.server
          ) {
            throw new TypeError(
              `program chain programs are not the ones ${revision.revisionId} names`,
            );
          }
        });
        await this.#putInterpreted(programId, programs, present);
        await this.#copyCatalogRecords(programId, revision.material, request);
        await this.#putImmutable(
          "revision",
          programId,
          () => this.createRevision(revision),
          () => this.#revision(revision.revisionId),
          () => true,
        );
      }
      const compatibility = await putVerdicts();
      await this.#checkClosure(head.interpreted, heldRecords(adopted), present);
      await this.#checkCatalogRecords(head.material);
      const expectedRowRevision = pointer?.rowRevision ?? null;
      const ownerUserId = pointer === null ? requestedOwner : pointer.ownerUserId;
      const target = this.codecs.pointer.own({
        format: PROGRAM_STORE_FORMAT,
        recordKind: "program",
        programId,
        projectId: this.projectId,
        scope: head.scope,
        ...(ownerUserId === undefined ? {} : { ownerUserId }),
        rowRevision: (expectedRowRevision ?? -1) + 1,
        headRevisionId: head.revisionId,
        ...(name === undefined ? {} : { name }),
      });
      const written = await this.#replaceMutable(
        "program",
        programId,
        () => this.writePointer(programId, expectedRowRevision, target),
        () => this.#pointer(programId),
        expectedRowRevision,
        target,
      );
      if (written === "conflict") {
        return headRefusal(
          "exists",
          programId,
          (await this.#pointer(programId))?.headRevisionId ?? null,
        );
      }
      return Object.freeze({
        kind: "saved" as const,
        program: Object.freeze({
          programId,
          projectId: this.projectId,
          scope: head.scope,
          ...(ownerUserId === undefined ? {} : { ownerUserId }),
          rowRevision: target.rowRevision,
          head,
          ...(target.name === undefined ? {} : { name: target.name }),
        }),
        revision: head,
        isHead: true,
        compatibility,
        resumed: false,
      });
    });
  }

  /** Copy the catalog records an adopted revision's source names from the chain's store. */
  async #copyCatalogRecords(
    programId: ProgramId,
    material: M,
    request: ProgramAdoptRequest<M>,
  ): Promise<void> {
    const digests = [...this.#namedCatalogRecords(material)].filter(
      (digest) => !this.#durableCatalogRecords.has(digest),
    );
    if (digests.length === 0) return;
    const records = await request.catalogRecords(digests);
    const rows = digests.map((digest) => {
      const record = records.get(digest);
      if (record === undefined) {
        throw storeFault(
          "missing-unit",
          "catalog-record",
          `catalog record ${digest} is not in the adopted chain's store`,
        );
      }
      const text = catalogRecordTextV1(record);
      if (catalogRecordDigestOfTextV1(text) !== digest) {
        throw storeFault(
          "malformed-request",
          "request",
          `adopted catalog record ${digest} does not hash to its digest`,
        );
      }
      return { digest, text };
    });
    await this.#putCatalogRecords(programId, rows);
  }

  async writeCatalogRecords(rows: readonly CatalogRecordRowV1[]): Promise<void> {
    const owned = this.#request(() => {
      if (!Array.isArray(rows)) throw new TypeError("catalog record rows must be an array");
      const unique = new Map<string, CatalogRecordRowV1>();
      for (const [index, row] of rows.entries()) {
        const { digest, text } = (row ?? {}) as Partial<CatalogRecordRowV1>;
        if (typeof digest !== "string" || !isCatalogRecordDigestV1(digest))
          throw new TypeError(`catalog record rows[${index}].digest must be a record digest`);
        // Stored and verified already: no rehash, no lease.
        if (this.#durableCatalogRecords.has(digest)) continue;
        if (typeof text !== "string" || text.length === 0)
          throw new TypeError(`catalog record rows[${index}].text must be non-empty`);
        if (catalogRecordDigestOfTextV1(text) !== digest)
          throw new TypeError(`catalog record ${digest} text does not hash to its digest`);
        if (catalogRecordOfTextV1(text) === undefined)
          throw new TypeError(`catalog record ${digest} is not a canonical record`);
        unique.set(digest, Object.freeze({ digest, text }));
      }
      return [...unique.values()];
    });
    if (owned.length === 0) return;
    await this.#writing(null, () => this.#putCatalogRecords(null, owned));
  }

  async readCatalogRecords(
    digests: readonly string[],
  ): Promise<ReadonlyMap<string, CatalogRecordV1>> {
    const owned = this.#request(() => {
      if (!Array.isArray(digests)) throw new TypeError("catalog record digests must be an array");
      for (const digest of digests) {
        if (typeof digest !== "string" || !isCatalogRecordDigestV1(digest))
          throw new TypeError("catalog record digests must be record digests");
      }
      return digests;
    });
    const found = new Map<string, CatalogRecordV1>();
    const missing: string[] = [];
    for (const digest of owned) {
      const held = this.#catalogRecords.get(digest);
      if (held === undefined) missing.push(digest);
      else found.set(digest, held);
    }
    if (missing.length === 0) return found;
    return this.#reading(async () => {
      for (const digest of missing) {
        if (found.has(digest)) continue;
        const stored = await this.#guard("catalog-record", () => this.readCatalogRecord(digest));
        if (stored === null) continue;
        if (stored.digest !== digest) {
          throw storeFault(
            "identity-mismatch",
            "catalog-record",
            "record does not carry its own digest",
          );
        }
        let record: CatalogRecordV1;
        try {
          record = freezeJson(JSON.parse(stored.text)) as CatalogRecordV1;
        } catch (error) {
          throw storeFault("malformed-record", "catalog-record", `${digest} does not parse`, error);
        }
        this.#catalogRecords.set(digest, record);
        this.#observedCatalogRecords.add(digest);
        found.set(digest, record);
      }
      return found;
    });
  }

  async detachName(programId: ProgramId): Promise<void> {
    const owned = this.#request(() => ownProgramId(programId));
    await this.#writing(owned, async () => {
      const pointer = await this.#pointer(owned);
      if (pointer === null || pointer.name === undefined) return;
      const { name: _name, ...remaining } = pointer;
      const target = this.codecs.pointer.own({
        ...remaining,
        rowRevision: pointer.rowRevision + 1,
      });
      const written = await this.#replaceMutable(
        "program",
        owned,
        () => this.writePointer(owned, pointer.rowRevision, target),
        () => this.#pointer(owned),
        pointer.rowRevision,
        target,
      );
      if (written === "conflict")
        throw storeFault("record-conflict", "program", "name detach lost its write authority");
    });
  }

  async open(programId: ProgramId): Promise<Program<M> | null> {
    const owned = this.#request(() => ownProgramId(programId));
    return this.#reading(async () => {
      const pointer = await this.#pointer(owned);
      return pointer === null ? null : this.#view(pointer);
    });
  }

  async list(): Promise<readonly Program<M>[]> {
    return this.#reading(async () => {
      const ids = await this.#guard("program", () => this.listPointerIds());
      const programs: Program<M>[] = [];
      for (const programId of [...ids].sort()) {
        const pointer = await this.#pointer(programId);
        if (pointer === null)
          throw storeFault("missing-record", "program", `${programId} vanished while listing`);
        programs.push(await this.#view(pointer));
      }
      return Object.freeze(programs);
    });
  }

  async history(programId: ProgramId): Promise<readonly ProgramRevisionRecord<M>[] | null> {
    const owned = this.#request(() => ownProgramId(programId));
    return this.#reading(async () => {
      const pointer = await this.#pointer(owned);
      if (pointer === null) return null;
      const chain: ProgramRevisionRecord<M>[] = [];
      let cursor: ProgramRevisionId | null = pointer.headRevisionId;
      while (cursor !== null) {
        const revision = await this.#revisionOf(pointer, cursor);
        chain.push(revision);
        cursor = revision.baseRevisionId;
      }
      return Object.freeze(chain);
    });
  }

  async chain(programId: ProgramId): Promise<readonly ProgramChainLinkV1[] | null> {
    const owned = this.#request(() => ownProgramId(programId));
    return this.#reading(async () => {
      const pointer = await this.#pointer(owned);
      if (pointer === null) return null;
      const chain: ProgramChainLinkV1[] = [];
      let cursor: ProgramRevisionId | null = pointer.headRevisionId;
      while (cursor !== null) {
        // `#baseOf` checks the link's program and decodes an unlinked record once.
        const base = await this.#baseOf(pointer, cursor);
        const { origin, invocation } = this.#links.get(cursor)!;
        chain.push(Object.freeze({ revisionId: cursor, origin, invocation }));
        cursor = base;
      }
      return Object.freeze(chain);
    });
  }

  async revision(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
  }): Promise<ProgramRevisionRecord<M> | null> {
    const { programId, revisionId } = this.#request(() => ({
      programId: ownProgramId(request.programId),
      revisionId: ownProgramRevisionId(request.revisionId),
    }));
    return this.#reading(async () => {
      const pointer = await this.#pointer(programId);
      if (pointer === null) return null;
      const record = await this.#revision(revisionId);
      if (record === null) return null;
      return (await this.#reaches(pointer, revisionId)) ? record : null;
    });
  }

  async interpreted(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
  }): Promise<ProgramInterpretedV1> {
    const { programId, revisionId } = this.#request(() => ({
      programId: ownProgramId(request.programId),
      revisionId: ownProgramRevisionId(request.revisionId),
    }));
    return this.#reading(async () => {
      const revision = await this.#revision(revisionId);
      if (revision === null)
        throw storeFault("missing-record", "revision", `${revisionId} is not in the store`);
      if (revision.programId !== programId) {
        throw storeFault(
          "identity-mismatch",
          "revision",
          `${revisionId} belongs to ${revision.programId}, not ${programId}`,
        );
      }
      return this.#loadInterpreted(revision.interpreted);
    });
  }

  async compatibilityFor(request: {
    readonly programId: ProgramId;
    readonly revisionId: ProgramRevisionId;
    readonly selector: AcceptedProjectRevisionSelectorV2;
  }): Promise<ProgramCompatibilityRecord | null> {
    const { programId, revisionId, selector } = this.#request(() => ({
      programId: ownProgramId(request.programId),
      revisionId: ownProgramRevisionId(request.revisionId),
      selector: ownSelectorInput(request.selector, "program compatibility selector"),
    }));
    return this.#reading(async () => {
      const revision = await this.#revision(revisionId);
      if (revision === null) return null;
      if (revision.programId !== programId) {
        throw storeFault(
          "identity-mismatch",
          "revision",
          `${revisionId} belongs to ${revision.programId}, not ${programId}`,
        );
      }
      return this.#compatibility(programId, revisionId, selector);
    });
  }

  async clearSuspension(
    request: ProgramClearSuspensionRequest,
  ): Promise<ProgramClearSuspensionResult> {
    const { programId, revisionId, selector } = this.#request(() => ({
      programId: ownProgramId(request.programId),
      revisionId: ownProgramRevisionId(request.revisionId),
      selector: ownSelectorInput(request.selector, "program suspension selector"),
    }));
    return this.#writing(programId, async () => {
      const current = await this.#suspension(programId);
      if (current === null || current.suspended === null)
        return Object.freeze({ kind: "not-suspended" as const });
      if (
        current.suspended.revisionId !== revisionId ||
        !sameSelector(current.suspended.selector, selector)
      ) {
        return Object.freeze({ kind: "mismatch" as const, suspension: current.suspended });
      }
      await this.#writeSuspensionSettled(
        programId,
        current,
        this.codecs.suspension.own({
          format: PROGRAM_STORE_FORMAT,
          recordKind: "program-suspension",
          programId,
          projectId: this.projectId,
          rowRevision: current.rowRevision + 1,
          suspended: null,
        }),
      );
      return Object.freeze({ kind: "cleared" as const });
    });
  }

  async settleCompatibility(
    request: ProgramSettleCompatibilityRequest,
  ): Promise<ProgramSettleCompatibilityResult> {
    const { programId, expectedHead, selector, verdict } = this.#request(() => ({
      programId: ownProgramId(request.programId),
      expectedHead: ownProgramRevisionId(request.expectedHead, "program settlement expectedHead"),
      selector: ownSelectorInput(request.selector, "program settlement selector"),
      verdict: ownProgramVerdict(request.verdict, request.diagnostics, "program settlement"),
    }));
    return this.#writing(programId, async () => {
      const pointer = await this.#pointer(programId);
      if (pointer === null || pointer.headRevisionId !== expectedHead) {
        return Object.freeze({
          kind: "overtaken" as const,
          currentHead: pointer?.headRevisionId ?? null,
        });
      }
      const { compatibility, existed } = await this.#putCompatibility(
        this.#compatibilityRecord(programId, expectedHead, selector, verdict),
      );
      const current = await this.#suspension(programId);
      const suspended =
        verdict.verdict === "qualified"
          ? null
          : Object.freeze({ revisionId: expectedHead, selector, diagnostics: verdict.diagnostics });
      const unchanged =
        (current?.suspended ?? null) === null
          ? suspended === null
          : suspended !== null && canonicalJson(current!.suspended) === canonicalJson(suspended);
      if (!unchanged) {
        await this.#writeSuspensionSettled(
          programId,
          current,
          this.codecs.suspension.own({
            format: PROGRAM_STORE_FORMAT,
            recordKind: "program-suspension",
            programId,
            projectId: this.projectId,
            rowRevision: (current?.rowRevision ?? -1) + 1,
            suspended,
          }),
        );
      }
      return Object.freeze({
        kind: "settled" as const,
        compatibility,
        suspension: unchanged ? (current?.suspended ?? null) : suspended,
        resumed: existed && unchanged,
      });
    });
  }

  async #writeSuspensionSettled(
    programId: ProgramId,
    current: ProgramSuspensionRecord | null,
    target: ProgramSuspensionRecord,
  ): Promise<void> {
    const expected = current?.rowRevision ?? null;
    const written = await this.#replaceMutable(
      "suspension",
      programId,
      () => this.writeSuspension(programId, expected, target),
      () => this.#suspension(programId),
      expected,
      target,
    );
    if (written === "conflict") {
      throw storeFault(
        "record-conflict",
        "suspension",
        "suspension row moved outside this store's write queue",
      );
    }
  }

  async suspensionFor(programId: ProgramId): Promise<ProgramSuspension | null> {
    const owned = this.#request(() => ownProgramId(programId));
    return this.#reading(async () => (await this.#suspension(owned))?.suspended ?? null);
  }
}

// ---- memory twin ----

/** In-memory durable substrate. A second store over the same backing is a process restart. */
export class MemoryProgramBacking {
  readonly #records = new Map<string, Uint8Array>();
  #tail: Promise<void> = Promise.resolve();

  /** Raw record bytes by `<directory>/<file>` path; exposed for fault and tamper tests. */
  get(path: string): Uint8Array | undefined {
    const bytes = this.#records.get(path);
    return bytes === undefined ? undefined : bytes.slice();
  }

  set(path: string, bytes: Uint8Array): void {
    this.#records.set(path, bytes.slice());
  }

  has(path: string): boolean {
    return this.#records.has(path);
  }

  delete(path: string): void {
    this.#records.delete(path);
  }

  paths(directory: string): readonly string[] {
    return Object.freeze(
      [...this.#records.keys()].filter((path) => path.startsWith(`${directory}/`)).sort(),
    );
  }

  async serialized<T>(operation: () => Promise<T>): Promise<T> {
    const prior = this.#tail;
    let release!: () => void;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prior;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

/** The programs a save wrote, by record id: the closure check reads their rosters from memory. */
function heldRecords(
  written: readonly ProgramInterpretedV1[],
): ReadonlyMap<string, ProgramIssuedRecordV1> {
  return new Map(
    written.flatMap(
      ({ client, server }) =>
        [
          [client.id, client],
          [server.id, server],
        ] as const,
    ),
  );
}

function freezeJson<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) freezeJson(entry);
    Object.freeze(value);
  }
  return value;
}

function recordFileName(id: string): string {
  return `${encodeURIComponent(id)}.json`;
}

export class MemoryProgramStore<M> extends ProgramStoreBase<M> {
  readonly #backing: MemoryProgramBacking;

  constructor(options: ProgramStoreOptions<M> & { readonly backing?: MemoryProgramBacking }) {
    super(options);
    this.#backing = options.backing ?? new MemoryProgramBacking();
  }

  get backing(): MemoryProgramBacking {
    return this.#backing;
  }

  #read<T>(path: string, codec: AtomicEnvelopeCodec<T>): T | null {
    const bytes = this.#backing.get(path);
    return bytes === undefined ? null : decodeAtomicEnvelope(bytes, codec);
  }

  #create<T>(path: string, codec: AtomicEnvelopeCodec<T>, record: T): "created" | "exists" {
    if (this.#backing.has(path)) return "exists";
    this.#backing.set(path, encodeAtomicEnvelope(record, codec));
    return "created";
  }

  #replace<T extends { readonly rowRevision: number }>(
    path: string,
    codec: AtomicEnvelopeCodec<T>,
    expectedRowRevision: number | null,
    record: T,
  ): MutableWrite {
    if ((this.#read(path, codec)?.rowRevision ?? null) !== expectedRowRevision) return "conflict";
    this.#backing.set(path, encodeAtomicEnvelope(record, codec));
    return "written";
  }

  protected override async readPointer(programId: ProgramId) {
    return this.#read(
      `${PROGRAM_POINTER_DIRECTORY}/${recordFileName(programId)}`,
      this.codecs.pointer,
    );
  }

  protected override async listPointerIds(): Promise<readonly ProgramId[]> {
    return Object.freeze(
      this.#backing
        .paths(PROGRAM_POINTER_DIRECTORY)
        .map((path) =>
          ownProgramId(path.slice(PROGRAM_POINTER_DIRECTORY.length + 1, -".json".length)),
        ),
    );
  }

  protected override async writePointer(
    programId: ProgramId,
    expectedRowRevision: number | null,
    record: ProgramPointerRecord,
  ) {
    return this.#replace(
      `${PROGRAM_POINTER_DIRECTORY}/${recordFileName(programId)}`,
      this.codecs.pointer,
      expectedRowRevision,
      record,
    );
  }

  protected override async readRevision(revisionId: ProgramRevisionId) {
    return this.#read(
      `${PROGRAM_REVISION_DIRECTORY}/${recordFileName(revisionId)}`,
      this.codecs.revision,
    );
  }

  protected override async createRevision(record: ProgramRevisionRecord<M>) {
    return this.#create(
      `${PROGRAM_REVISION_DIRECTORY}/${recordFileName(record.revisionId)}`,
      this.codecs.revision,
      record,
    );
  }

  protected override async readCompatibility(
    compatibilityId: ProgramCompatibilityRecord["compatibilityId"],
  ) {
    return this.#read(
      `${PROGRAM_COMPATIBILITY_DIRECTORY}/${recordFileName(compatibilityId)}`,
      this.codecs.compatibility,
    );
  }

  protected override async createCompatibility(record: ProgramCompatibilityRecord) {
    return this.#create(
      `${PROGRAM_COMPATIBILITY_DIRECTORY}/${recordFileName(record.compatibilityId)}`,
      this.codecs.compatibility,
      record,
    );
  }

  protected override async readUnit(unitId: NfUnitId) {
    return this.#read(`${PROGRAM_UNIT_DIRECTORY}/${recordFileName(unitId)}`, this.codecs.unit);
  }

  protected override async hasUnit(unitId: NfUnitId) {
    return this.#backing.has(`${PROGRAM_UNIT_DIRECTORY}/${recordFileName(unitId)}`);
  }

  protected override async createUnit(record: ProgramUnitRecord) {
    return this.#create(
      `${PROGRAM_UNIT_DIRECTORY}/${recordFileName(record.unitId)}`,
      this.codecs.unit,
      record,
    );
  }

  protected override async readNfRecord(recordId: NfRecordId) {
    return this.#read(
      `${PROGRAM_NF_RECORD_DIRECTORY}/${recordFileName(recordId)}`,
      this.codecs.nfRecord,
    );
  }

  protected override async hasNfRecord(recordId: NfRecordId) {
    return this.#backing.has(`${PROGRAM_NF_RECORD_DIRECTORY}/${recordFileName(recordId)}`);
  }

  protected override async createNfRecord(record: ProgramNfRecord) {
    return this.#create(
      `${PROGRAM_NF_RECORD_DIRECTORY}/${recordFileName(record.recordId)}`,
      this.codecs.nfRecord,
      record,
    );
  }

  protected override async readCatalogRecord(digest: string) {
    return this.#read(
      `${PROGRAM_CATALOG_RECORD_DIRECTORY}/${recordFileName(digest)}`,
      this.codecs.catalogRecord,
    );
  }

  protected override async hasCatalogRecord(digest: string) {
    return this.#backing.has(`${PROGRAM_CATALOG_RECORD_DIRECTORY}/${recordFileName(digest)}`);
  }

  /**
   * Every record this store holds. Persisting an ephemeral program copies them all: a fill into a
   * draft or a held plan names records its chain does not name yet.
   */
  catalogRecordDigests(): readonly string[] {
    const prefix = `${PROGRAM_CATALOG_RECORD_DIRECTORY}/`;
    return this.#backing
      .paths(PROGRAM_CATALOG_RECORD_DIRECTORY)
      .map((path) => decodeURIComponent(path.slice(prefix.length, -".json".length)));
  }

  protected override async createCatalogRecord(record: ProgramCatalogRecord) {
    return this.#create(
      `${PROGRAM_CATALOG_RECORD_DIRECTORY}/${recordFileName(record.digest)}`,
      this.codecs.catalogRecord,
      record,
    );
  }

  protected override async readSuspension(programId: ProgramId) {
    return this.#read(
      `${PROGRAM_SUSPENSION_DIRECTORY}/${recordFileName(programId)}`,
      this.codecs.suspension,
    );
  }

  protected override async writeSuspension(
    programId: ProgramId,
    expectedRowRevision: number | null,
    record: ProgramSuspensionRecord,
  ) {
    return this.#replace(
      `${PROGRAM_SUSPENSION_DIRECTORY}/${recordFileName(programId)}`,
      this.codecs.suspension,
      expectedRowRevision,
      record,
    );
  }

  protected override async confirmDurable(): Promise<void> {}

  protected override async checkRoot(): Promise<void> {}

  protected override underWriteAuthority<T>(operation: () => Promise<T>): Promise<T> {
    return this.#backing.serialized(operation);
  }
}

// ---- filesystem store ----

export interface FsProgramStoreOptions<M>
  extends ProgramStoreOptions<M>, AtomicEnvelopeStoreOptions {
  readonly mutationLeaseDependencies?: ProjectMutationLeaseDependencies;
}

export function programStoreDirectory(karstDirectory: string): string {
  return join(karstDirectory, PROGRAM_STORE_DIRECTORY);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

export class FsProgramStore<M> extends ProgramStoreBase<M> {
  readonly #stateDirectory: string;
  readonly #root: string;
  readonly #project: ProjectMutationLeaseRoot;
  readonly #lease: ProjectMutationLease;
  readonly #mutationLeaseDependencies: ProjectMutationLeaseDependencies;
  readonly #atomicOptions: AtomicEnvelopeStoreOptions;
  readonly #fileSystem: AtomicFileSystem;
  readonly #durableDirectories = new Set<string>();

  constructor(
    project: ProjectMutationLeaseRoot,
    lease: ProjectMutationLease,
    options: FsProgramStoreOptions<M>,
  ) {
    super(options);
    this.#stateDirectory = join(project.karstDirectory, "state");
    this.#root = programStoreDirectory(project.karstDirectory);
    this.#project = project;
    this.#lease = lease;
    this.#mutationLeaseDependencies =
      options.mutationLeaseDependencies ?? nodeProjectMutationLeaseDependencies;
    this.#fileSystem = options.fileSystem ?? nodeAtomicFileSystem;
    this.#atomicOptions = {
      fileSystem: this.#fileSystem,
      ...(options.mintTemporaryToken === undefined
        ? {}
        : { mintTemporaryToken: options.mintTemporaryToken }),
    };
  }

  #directory(record: ProgramRecordDirectory): string {
    return join(
      this.#root,
      {
        program: PROGRAM_POINTER_DIRECTORY,
        revision: PROGRAM_REVISION_DIRECTORY,
        compatibility: PROGRAM_COMPATIBILITY_DIRECTORY,
        suspension: PROGRAM_SUSPENSION_DIRECTORY,
        unit: PROGRAM_UNIT_DIRECTORY,
        "nf-record": PROGRAM_NF_RECORD_DIRECTORY,
        "catalog-record": PROGRAM_CATALOG_RECORD_DIRECTORY,
      }[record],
    );
  }

  #store<T>(record: ProgramRecordDirectory, id: string, codec: AtomicEnvelopeCodec<T>) {
    return new FsAtomicEnvelopeStore(
      join(this.#directory(record), recordFileName(id)),
      codec,
      this.#atomicOptions,
    );
  }

  async #verifyLease(): Promise<void> {
    await verifyProjectMutationLease(this.#project, this.#lease, this.#mutationLeaseDependencies);
  }

  async #syncDirectory(path: string): Promise<void> {
    const directory = await this.#fileSystem.open(path, "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  /**
   * Create a record directory and make its entry durable before the first
   * record in it: sync the directory, the store root and `.karst/state`, so
   * a crash cannot drop a directory whose record was acknowledged. Once per
   * directory per store instance; a restarted store syncs again, which also
   * covers directories a crashed process created but never synced.
   */
  async #ensureDirectory(record: ProgramRecordDirectory): Promise<void> {
    const directory = this.#directory(record);
    if (this.#durableDirectories.has(directory)) return;
    await this.#fileSystem.mkdir(directory);
    for (const path of [directory, this.#root, this.#stateDirectory])
      await this.#syncDirectory(path);
    this.#durableDirectories.add(directory);
  }

  async #create<T>(
    record: ProgramRecordDirectory,
    store: FsAtomicEnvelopeStore<T>,
    value: T,
  ): Promise<"created" | "exists"> {
    await this.#verifyLease();
    await this.#ensureDirectory(record);
    return (await store.createNew(value)).kind;
  }

  async #replace<T extends { readonly rowRevision: number }>(
    directory: ProgramRecordDirectory,
    store: FsAtomicEnvelopeStore<T>,
    expectedRowRevision: number | null,
    record: T,
  ): Promise<MutableWrite> {
    if (((await store.read())?.rowRevision ?? null) !== expectedRowRevision) return "conflict";
    await this.#verifyLease();
    await this.#ensureDirectory(directory);
    if (expectedRowRevision === null)
      return (await store.createNew(record)).kind === "exists" ? "conflict" : "written";
    await store.replace(record);
    return "written";
  }

  protected override readPointer(programId: ProgramId) {
    return this.#store("program", programId, this.codecs.pointer).read();
  }

  protected override async listPointerIds(): Promise<readonly ProgramId[]> {
    let names: string[];
    try {
      names = await readdir(this.#directory("program"));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return Object.freeze([]);
      throw error;
    }
    return Object.freeze(
      names
        .filter((name) => name.endsWith(".json"))
        .map((name) => {
          const programId = ownProgramId(
            name.slice(0, -".json".length),
            "program pointer filename",
          );
          if (recordFileName(programId) !== name)
            throw new TypeError("program pointer filename is not canonical");
          return programId;
        }),
    );
  }

  protected override writePointer(
    programId: ProgramId,
    expectedRowRevision: number | null,
    record: ProgramPointerRecord,
  ) {
    return this.#replace(
      "program",
      this.#store("program", programId, this.codecs.pointer),
      expectedRowRevision,
      record,
    );
  }

  protected override readRevision(revisionId: ProgramRevisionId) {
    return this.#store("revision", revisionId, this.codecs.revision).read();
  }

  protected override createRevision(record: ProgramRevisionRecord<M>) {
    return this.#create(
      "revision",
      this.#store("revision", record.revisionId, this.codecs.revision),
      record,
    );
  }

  protected override readCompatibility(
    compatibilityId: ProgramCompatibilityRecord["compatibilityId"],
  ) {
    return this.#store("compatibility", compatibilityId, this.codecs.compatibility).read();
  }

  protected override createCompatibility(record: ProgramCompatibilityRecord) {
    return this.#create(
      "compatibility",
      this.#store("compatibility", record.compatibilityId, this.codecs.compatibility),
      record,
    );
  }

  protected override readUnit(unitId: NfUnitId) {
    return this.#store("unit", unitId, this.codecs.unit).read();
  }

  protected override hasUnit(unitId: NfUnitId): Promise<boolean> {
    return this.#has("unit", unitId);
  }

  protected override hasNfRecord(recordId: NfRecordId): Promise<boolean> {
    return this.#has("nf-record", recordId);
  }

  async #has(record: "unit" | "nf-record" | "catalog-record", id: string): Promise<boolean> {
    let stats;
    try {
      stats = await this.#fileSystem.lstat(join(this.#directory(record), recordFileName(id)));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
    if (!stats.isFile() || stats.isSymbolicLink())
      throw new TypeError(`${record} ${id} is not a regular file`);
    return true;
  }

  protected override async createUnit(record: ProgramUnitRecord) {
    // An unchanged unit is already stored under its id: skip encoding it again.
    if (await this.hasUnit(record.unitId)) return "exists" as const;
    return this.#create("unit", this.#store("unit", record.unitId, this.codecs.unit), record);
  }

  protected override readNfRecord(recordId: NfRecordId) {
    return this.#store("nf-record", recordId, this.codecs.nfRecord).read();
  }

  protected override createNfRecord(record: ProgramNfRecord) {
    return this.#create(
      "nf-record",
      this.#store("nf-record", record.recordId, this.codecs.nfRecord),
      record,
    );
  }

  protected override readCatalogRecord(digest: string) {
    return this.#store("catalog-record", digest, this.codecs.catalogRecord).read();
  }

  protected override hasCatalogRecord(digest: string): Promise<boolean> {
    return this.#has("catalog-record", digest);
  }

  protected override createCatalogRecord(record: ProgramCatalogRecord) {
    return this.#create(
      "catalog-record",
      this.#store("catalog-record", record.digest, this.codecs.catalogRecord),
      record,
    );
  }

  protected override readSuspension(programId: ProgramId) {
    return this.#store("suspension", programId, this.codecs.suspension).read();
  }

  protected override writeSuspension(
    programId: ProgramId,
    expectedRowRevision: number | null,
    record: ProgramSuspensionRecord,
  ) {
    return this.#replace(
      "suspension",
      this.#store("suspension", programId, this.codecs.suspension),
      expectedRowRevision,
      record,
    );
  }

  protected override confirmDurable(record: ProgramRecordDirectory): Promise<void> {
    return this.#syncDirectory(this.#directory(record));
  }

  protected override async checkRoot(): Promise<void> {
    for (const [path, required] of [
      [this.#stateDirectory, true],
      [this.#root, false],
    ] as const) {
      let stats;
      try {
        stats = await lstat(path);
      } catch (error) {
        if (!required && errorCode(error) === "ENOENT") continue;
        throw storeFault("state-directory", "store", `${path} is unavailable`, error);
      }
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        throw storeFault("state-directory", "store", `${path} must be a real directory`);
      }
    }
  }

  protected override underWriteAuthority<T>(operation: () => Promise<T>): Promise<T> {
    return underExactMutationLease(PROGRAM_STORE_WRITE_NAMESPACE, this.#lease, async () => {
      await this.#verifyLease();
      return operation();
    });
  }
}
