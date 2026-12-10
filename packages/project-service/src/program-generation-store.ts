/**
 * Program/run record for application- and helm-driven program generation.
 * One durable record per program id, outside revision identity:
 *
 *   .karst/state/programs/generation/<programId>.json
 *
 * It holds the reservation of a program id by a generation run, the program's own conversation
 * link, the creating conversation, the bounded run (initial submission plus at most two repairs)
 * and, for a host-minted create, its marker: the persistence and the
 * creating invocation, never source. It never decides admission; the program store's head pointer
 * stays the only commit point for program content.
 *
 * Fulfilment is not stored. A reservation names the run that reserved the id; whether it is
 * pending, fulfilled or unfulfilled is derived from the program store's head and the run status
 * (`programReservationState`), so the two stores cannot disagree about it.
 *
 * Every write is a compare-and-set on `version` under the project mutation lease, reusing the
 * atomic envelope primitives (`FsAtomicEnvelopeStore`) and lease conventions of the program store.
 * A malformed file refuses `record-malformed`; it is never reset, so no record is lost silently.
 * `list` reports such a file as an unreadable entry instead of failing the whole listing.
 *
 * `exclusive` is an in-process lock per program id, shared by every store instance over the same
 * directory. `reserve` and `startRun` take it, and the generation runner's `conclude` takes it to
 * settle a run; callers do not hold it across a program save. It is not reentrant: never call `reserve` or `startRun` inside `exclusive` for the same id.
 * Under it, with no durable head, `reserve` and `startRun` ask `createCheck` (the ID registry,
 * `program-ids.ts`) whether the ID may run at all; a refusal is `id-refused`.
 *
 * Failures are `ProgramGenerationStoreError` with a `reason`; diagnostic codes are mapped
 * by the caller.
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import type { ProgramDiagnosticV1 } from "@karst/authoring-surface/program-contract";

import {
  AtomicRecordError,
  AtomicWriteError,
  FsAtomicEnvelopeStore,
  exactOwnRecord,
  nodeAtomicFileSystem,
  nonNegativeInteger,
  type AtomicEnvelopeCodec,
  type AtomicEnvelopeStoreOptions,
  type AtomicFileSystem,
} from "./atomic-store.js";
import { ownProgramId, type ProgramId } from "@karst/authoring-surface/program-id";
import {
  ownProgramOwnerUserId,
  ownProgramRevisionId,
  type ProgramRevisionId,
} from "./program-records.js";
import { PROGRAM_STORE_DIRECTORY } from "./program-store.js";
import {
  nodeProjectMutationLeaseDependencies,
  underExactMutationLease,
  verifyProjectMutationLease,
  type ProjectMutationLease,
  type ProjectMutationLeaseDependencies,
  type ProjectMutationLeaseRoot,
} from "./mutation-lease.js";

const PROGRAM_GENERATION_DIRECTORY = "generation" as const;

const WRITE_NAMESPACE = "program-generation-store" as const;
const RECORD_FORMAT = 5;
const RECORD_KIND = "program-generation";
const RECORD_MAX_BYTES = 256 * 1024;
const TEXT_MAX = 4096;
const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/u;

/** Derived, never stored: see `programReservationState`. */
export type ProgramReservationState = "pending" | "fulfilled" | "unfulfilled";
export type ProgramRunOrigin = "application" | "helm-repair";
type ProgramRunStatus =
  | "running"
  | "settled"
  | "exhausted"
  | "cancelled"
  | "interrupted"
  | "failed";
type ProgramSettledStatus = Exclude<ProgramRunStatus, "running">;

export interface ProgramGenerationDiagnostic {
  /** A `KST_` diagnostic code; the reader serving it checks registration. */
  readonly code: string;
  readonly reason?: string;
  /** Bounded free text kept with the record (for example Pi's error); never a reason slug. */
  readonly detail?: string;
}

export interface ProgramConversationLink {
  readonly sessionId: string;
  /** Pi's session file; absent while the conversation is minted but its Pi has not started. */
  readonly path?: string;
}

export interface ProgramCreatingConversation {
  readonly attachmentKey: string;
}

/**
 * The durable marker of a host-minted Program ID: its persistence,
 * the invocation that created it (a conversation invocation ID; null for an application create)
 * and, for a user's private program, its owner, decided here once for the ID's life.
 * Named create invocations that joined this program keep durable aliases to the same ID. It never records source. After a restart an `ephemeral` marker
 * without a durable head means the program ended (KST_PROGRAM_ENDED).
 */
export interface ProgramMarker {
  readonly persistence: "ephemeral" | "durable";
  readonly invocation: string | null;
  readonly joinedInvocations?: readonly string[];
  /** The user a `user` program belongs to; absent for a project program. */
  readonly ownerUserId?: string;
}

/** The generation run that reserved a program id before it had a saved head. */
interface ProgramReservation {
  readonly runId: string;
}

export interface ProgramRun {
  readonly runId: string;
  readonly origin: ProgramRunOrigin;
  readonly status: ProgramRunStatus;
  readonly submissions: number;
  readonly expectedHead: ProgramRevisionId | null;
  readonly requestingBrowserClientId: string | null;
  /** Who started this run: its own caller on a retry or continue. Absent with auth disabled. */
  readonly startedByUserId?: string;
  readonly startedAt: string;
  readonly settledAt: string | null;
  /**
   * The run's latest own settled revision: saved, or in memory for an ephemeral program (one
   * revision ID domain; the store holding the program says which).
   */
  readonly settledRevisionId: ProgramRevisionId | null;
  readonly diagnostics: readonly ProgramGenerationDiagnostic[];
}

export interface ProgramGenerationRecord {
  readonly programId: ProgramId;
  /** `null` when no generation run ever reserved the id (for example an attached-agent create). */
  readonly reservation: ProgramReservation | null;
  readonly conversation: ProgramConversationLink | null;
  readonly creatingConversation: ProgramCreatingConversation | null;
  readonly run: ProgramRun | null;
  /** Absent unless the host minted the ID; never removed once written. */
  readonly marker?: ProgramMarker;
  /** Monotonic compare-and-set counter; the first write is version 1. */
  readonly version: number;
}

/**
 * Reservation state from the record and the program store's current head: fulfilled once a head
 * exists; otherwise pending while a run is running, else unfulfilled. Null without a reservation.
 */
export function programReservationState(
  record: Pick<ProgramGenerationRecord, "reservation" | "run"> | null | undefined,
  head: string | null,
): ProgramReservationState | null {
  if (record == null || record.reservation === null) return null;
  if (head !== null) return "fulfilled";
  return record.run?.status === "running" ? "pending" : "unfulfilled";
}

export type ProgramGenerationRefusalReason =
  | "program-exists"
  | "stale-head"
  | "busy"
  | "exhausted"
  | "run-not-running"
  | "not-found"
  | "conflict"
  | "record-malformed"
  | "invalid-request"
  | "write-failed"
  | "read-failed"
  /** `createCheck` refused the ID; `diagnostic` says why (KST_PROGRAM_ENDED, KST_PROGRAM_GENERATION_RECORD_UNREADABLE or KST_PROGRAM_GENERATION_REFUSED). */
  | "id-refused";

export class ProgramGenerationStoreError extends Error {
  readonly programId: string | null;
  readonly diagnostic: ProgramDiagnosticV1 | null;

  constructor(
    readonly reason: ProgramGenerationRefusalReason,
    message: string,
    options?: {
      readonly cause?: unknown;
      readonly programId?: string;
      readonly diagnostic?: ProgramDiagnosticV1;
    },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ProgramGenerationStoreError";
    this.programId = options?.programId ?? null;
    this.diagnostic = options?.diagnostic ?? null;
  }
}

/** One `list` row: a decoded record, or a file that does not decode (never a failed listing). */
export type ProgramGenerationListEntry =
  | { readonly kind: "record"; readonly record: ProgramGenerationRecord }
  | {
      readonly kind: "unreadable";
      /** Null when the file name is not a canonical program id. */
      readonly programId: ProgramId | null;
      readonly file: string;
      readonly error: ProgramGenerationStoreError;
    };

// ---- exact record parsing ----

function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > TEXT_MAX) {
    throw new TypeError(`${at} must be a non-empty string of at most ${TEXT_MAX} characters`);
  }
  return value;
}

function nullable<T>(value: unknown, own: (value: unknown) => T): T | null {
  return value === null ? null : own(value);
}

function oneOf<const T extends string>(value: unknown, allowed: readonly T[], at: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new TypeError(`${at} must be one of ${allowed.join(", ")}`);
  }
  return value as T;
}

function ownDiagnostic(value: unknown, at: string): ProgramGenerationDiagnostic {
  const row = exactOwnRecord(value, ["code"], ["reason", "detail"], at);
  const code = text(row.code, `${at}.code`);
  if (!DIAGNOSTIC_CODE.test(code)) throw new TypeError(`${at}.code must be a KST_ diagnostic code`);
  return Object.freeze({
    code,
    ...(Object.hasOwn(row, "reason") ? { reason: text(row.reason, `${at}.reason`) } : {}),
    ...(Object.hasOwn(row, "detail") ? { detail: text(row.detail, `${at}.detail`) } : {}),
  });
}

function ownConversation(value: unknown, at: string): ProgramConversationLink {
  const row = exactOwnRecord(value, ["sessionId"], ["path"], at);
  return Object.freeze({
    sessionId: text(row.sessionId, `${at}.sessionId`),
    ...(Object.hasOwn(row, "path") ? { path: text(row.path, `${at}.path`) } : {}),
  });
}

function ownCreatingConversation(value: unknown, at: string): ProgramCreatingConversation {
  const row = exactOwnRecord(value, ["attachmentKey"], [], at);
  return Object.freeze({ attachmentKey: text(row.attachmentKey, `${at}.attachmentKey`) });
}

function ownMarker(value: unknown, at: string): ProgramMarker {
  const row = exactOwnRecord(
    value,
    ["persistence", "invocation"],
    ["joinedInvocations", "ownerUserId"],
    at,
  );
  let joinedInvocations: readonly string[] | undefined;
  if (row.joinedInvocations !== undefined) {
    if (!Array.isArray(row.joinedInvocations))
      throw new TypeError(`${at}.joinedInvocations must be an array`);
    joinedInvocations = Object.freeze(
      row.joinedInvocations.map((entry, index) => text(entry, `${at}.joinedInvocations[${index}]`)),
    );
    if (
      new Set(joinedInvocations).size !== joinedInvocations.length ||
      joinedInvocations.includes(String(row.invocation))
    ) {
      throw new TypeError(`${at}.joinedInvocations must name distinct joining invocations`);
    }
  }
  return Object.freeze({
    ...(joinedInvocations === undefined ? {} : { joinedInvocations }),
    ...(Object.hasOwn(row, "ownerUserId")
      ? { ownerUserId: ownProgramOwnerUserId(row.ownerUserId, `${at}.ownerUserId`) }
      : {}),
    persistence: oneOf(row.persistence, ["ephemeral", "durable"], `${at}.persistence`),
    invocation: nullable(row.invocation, (v) => text(v, `${at}.invocation`)),
  });
}

function ownReservation(value: unknown, at: string): ProgramReservation {
  const row = exactOwnRecord(value, ["runId"], [], at);
  return Object.freeze({ runId: text(row.runId, `${at}.runId`) });
}

function ownRun(value: unknown, at: string): ProgramRun {
  const row = exactOwnRecord(
    value,
    [
      "runId",
      "origin",
      "status",
      "submissions",
      "expectedHead",
      "requestingBrowserClientId",
      "startedAt",
      "settledAt",
      "settledRevisionId",
      "diagnostics",
    ],
    ["startedByUserId"],
    at,
  );
  const submissions = nonNegativeInteger(row.submissions, `${at}.submissions`);
  if (!Array.isArray(row.diagnostics)) throw new TypeError(`${at}.diagnostics must be an array`);
  const run: ProgramRun = Object.freeze({
    runId: text(row.runId, `${at}.runId`),
    origin: oneOf(row.origin, ["application", "helm-repair"], `${at}.origin`),
    status: oneOf(
      row.status,
      ["running", "settled", "exhausted", "cancelled", "interrupted", "failed"],
      `${at}.status`,
    ),
    submissions,
    expectedHead: nullable(row.expectedHead, (v) => ownProgramRevisionId(v, `${at}.expectedHead`)),
    requestingBrowserClientId: nullable(row.requestingBrowserClientId, (v) =>
      text(v, `${at}.requestingBrowserClientId`),
    ),
    ...(Object.hasOwn(row, "startedByUserId")
      ? { startedByUserId: ownProgramOwnerUserId(row.startedByUserId, `${at}.startedByUserId`) }
      : {}),
    startedAt: text(row.startedAt, `${at}.startedAt`),
    settledAt: nullable(row.settledAt, (v) => text(v, `${at}.settledAt`)),
    settledRevisionId: nullable(row.settledRevisionId, (v) =>
      ownProgramRevisionId(v, `${at}.settledRevisionId`),
    ),
    diagnostics: Object.freeze(
      (row.diagnostics as unknown[]).map((entry, index) =>
        ownDiagnostic(entry, `${at}.diagnostics[${index}]`),
      ),
    ),
  });
  if ((run.status === "running") !== (run.settledAt === null)) {
    throw new TypeError(`${at}.settledAt must be set exactly when the run is settled`);
  }
  if (
    (run.status === "settled" && run.settledRevisionId === null) ||
    (run.status !== "settled" && run.status !== "running" && run.settledRevisionId !== null)
  ) {
    throw new TypeError(`${at}.settledRevisionId must identify the settled revision when settled`);
  }
  return run;
}

export function ownProgramGenerationRecord(value: unknown): ProgramGenerationRecord {
  const at = "program generation record";
  const row = exactOwnRecord(
    value,
    ["programId", "reservation", "conversation", "creatingConversation", "run", "version"],
    ["marker"],
    at,
  );
  const version = nonNegativeInteger(row.version, `${at}.version`);
  if (version < 1) throw new TypeError(`${at}.version must be at least 1`);
  return Object.freeze({
    programId: ownProgramId(row.programId, `${at}.programId`),
    reservation: nullable(row.reservation, (v) => ownReservation(v, `${at}.reservation`)),
    conversation: nullable(row.conversation, (v) => ownConversation(v, `${at}.conversation`)),
    creatingConversation: nullable(row.creatingConversation, (v) =>
      ownCreatingConversation(v, `${at}.creatingConversation`),
    ),
    run: nullable(row.run, (v) => ownRun(v, `${at}.run`)),
    ...(Object.hasOwn(row, "marker") ? { marker: ownMarker(row.marker, `${at}.marker`) } : {}),
    version,
  });
}

const codec: AtomicEnvelopeCodec<ProgramGenerationRecord> = {
  format: RECORD_FORMAT,
  kind: RECORD_KIND,
  maxBytes: RECORD_MAX_BYTES,
  own: ownProgramGenerationRecord,
};

// ---- requests ----

export interface ProgramReserveRequest {
  readonly programId: ProgramId;
  readonly runId: string;
  readonly origin: ProgramRunOrigin;
  readonly requestingBrowserClientId: string | null;
  readonly startedByUserId?: string;
  readonly creatingConversation?: ProgramCreatingConversation | null;
  readonly expectedHead?: ProgramRevisionId | null;
  /** Refuse `conflict` unless the stored record is at this version (`null`: no record). */
  readonly expectedVersion?: number | null;
  /** A host-minted create's marker, written with the reservation; an existing marker stands. */
  readonly marker?: ProgramMarker;
}

export interface ProgramStartRunRequest {
  readonly programId: ProgramId;
  readonly runId: string;
  readonly origin: ProgramRunOrigin;
  readonly requestingBrowserClientId: string | null;
  readonly startedByUserId?: string;
  readonly expectedHead: ProgramRevisionId | null;
  readonly expectedVersion?: number | null;
}

export interface ProgramSettleRequest {
  readonly status: ProgramSettledStatus;
  readonly settledRevisionId?: ProgramRevisionId;
  readonly diagnostics?: readonly ProgramGenerationDiagnostic[];
  readonly expectedVersion?: number;
}

export interface ProgramGenerationStoreOptions extends AtomicEnvelopeStoreOptions {
  /**
   * The program's settled head, read through the store holding it (in memory for a live ephemeral
   * program), or null when it has none. `reserve` and `startRun` read it.
   */
  readonly programHead: (programId: ProgramId) => Promise<string | null>;
  readonly mutationLeaseDependencies?: ProjectMutationLeaseDependencies;
  /**
   * Whether a program with no durable head may reserve or start a run (the ID registry's
   * `runRefusal`); a diagnostic refuses `id-refused`.
   */
  readonly createCheck: (programId: ProgramId) => ProgramDiagnosticV1 | null;
  /** ISO timestamp source; injectable for tests. */
  readonly now?: () => string;
}

export function programGenerationDirectory(karstDirectory: string): string {
  return join(karstDirectory, PROGRAM_STORE_DIRECTORY, PROGRAM_GENERATION_DIRECTORY);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

function fileName(programId: string): string {
  return `${encodeURIComponent(programId)}.json`;
}

function refusal(
  reason: ProgramGenerationRefusalReason,
  programId: string,
  message: string,
): ProgramGenerationStoreError {
  return new ProgramGenerationStoreError(reason, `Program ${programId}: ${message}`, { programId });
}

/** The link a write keeps: never another conversation's than the stored one (`conflict`). */
function keptConversation(
  id: string,
  stored: ProgramConversationLink | null,
  owned: ProgramConversationLink,
): ProgramConversationLink {
  if (stored !== null && stored.sessionId !== owned.sessionId) {
    throw refusal("conflict", id, `the program is linked to conversation ${stored.sessionId}`);
  }
  return owned;
}

/** Own a caller's input; a bad request is `invalid-request`, never a malformed durable record. */
function ownRequest<T>(own: () => T): T {
  try {
    return own();
  } catch (error) {
    throw new ProgramGenerationStoreError(
      "invalid-request",
      error instanceof Error ? error.message : "request does not decode",
      { cause: error },
    );
  }
}

/** In-process per-program locks, keyed by directory and id so every store instance shares them. */
const programLocks = new Map<string, Promise<unknown>>();

async function withProgramLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = programLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => held);
  programLocks.set(key, tail);
  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    release();
    if (programLocks.get(key) === tail) programLocks.delete(key);
  }
}

type NextRecord = Omit<ProgramGenerationRecord, "version">;

export class FsProgramGenerationStore {
  readonly #project: ProjectMutationLeaseRoot;
  readonly #lease: ProjectMutationLease;
  readonly #leaseDependencies: ProjectMutationLeaseDependencies;
  readonly #atomicOptions: AtomicEnvelopeStoreOptions;
  readonly #fileSystem: AtomicFileSystem;
  readonly #directory: string;
  readonly #now: () => string;
  readonly #programHead: (programId: ProgramId) => Promise<string | null>;
  readonly #createCheck: (programId: ProgramId) => ProgramDiagnosticV1 | null;
  #directoryDurable = false;

  constructor(
    project: ProjectMutationLeaseRoot,
    lease: ProjectMutationLease,
    options: ProgramGenerationStoreOptions,
  ) {
    this.#project = project;
    this.#lease = lease;
    this.#leaseDependencies =
      options.mutationLeaseDependencies ?? nodeProjectMutationLeaseDependencies;
    this.#fileSystem = options.fileSystem ?? nodeAtomicFileSystem;
    this.#atomicOptions = {
      fileSystem: this.#fileSystem,
      ...(options.mintTemporaryToken === undefined
        ? {}
        : { mintTemporaryToken: options.mintTemporaryToken }),
    };
    this.#directory = programGenerationDirectory(project.karstDirectory);
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#programHead = options.programHead;
    this.#createCheck = options.createCheck;
  }

  /** Run `operation` holding this program's in-process lock. Not reentrant. */
  exclusive<T>(programId: ProgramId, operation: () => Promise<T>): Promise<T> {
    const id = this.#id(programId);
    return withProgramLock(`${this.#directory}\0${id}`, operation);
  }

  // ---- reads ----

  async open(programId: ProgramId): Promise<ProgramGenerationRecord | undefined> {
    return (await this.#read(this.#id(programId))) ?? undefined;
  }

  /** Every record file in program-id order; a file that does not decode is an `unreadable` entry. */
  list(): Promise<readonly ProgramGenerationListEntry[]> {
    return this.#listEntries();
  }

  // ---- writes ----

  /**
   * Reserve a program id that has no saved head and start its first run. A running run refuses
   * `busy`; a head in the program store refuses `program-exists`; `createCheck` refuses
   * `id-refused`. A reservation whose run ended without a head may be reserved again.
   */
  async reserve(request: ProgramReserveRequest): Promise<ProgramGenerationRecord> {
    const id = this.#id(request.programId);
    const marker =
      request.marker === undefined
        ? undefined
        : ownRequest(() => ownMarker(request.marker, "marker"));
    return this.exclusive(id, async () => {
      const head = await this.#programHead(id);
      if (head === null) this.#check(id);
      return this.#mutate(id, request.expectedVersion, (current) => {
        if (current?.run?.status === "running")
          throw refusal("busy", id, "a run is already running");
        if (head !== null) throw refusal("program-exists", id, "the program already exists");
        const kept = current?.marker ?? marker;
        return {
          ...(kept === undefined ? {} : { marker: kept }),
          programId: id,
          reservation: { runId: request.runId },
          conversation: current?.conversation ?? null,
          creatingConversation:
            request.creatingConversation === undefined
              ? (current?.creatingConversation ?? null)
              : ownRequest(() =>
                  nullable(request.creatingConversation ?? null, (v) =>
                    ownCreatingConversation(v, "creatingConversation"),
                  ),
                ),
          run: this.#newRun(
            request.runId,
            request.origin,
            request.expectedHead ?? null,
            request.requestingBrowserClientId,
            request.startedByUserId,
          ),
        };
      });
    });
  }

  /**
   * Start a run for a program; the reservation, if any, is kept. The program store's head is
   * re-read under the program's lock and must be the run's `expectedHead` (`stale-head`
   * otherwise), so a run never starts against a head another writer already moved.
   */
  async startRun(request: ProgramStartRunRequest): Promise<ProgramGenerationRecord> {
    const id = this.#id(request.programId);
    return this.exclusive(id, async () => {
      const head = await this.#programHead(id);
      if (head === null) this.#check(id);
      return this.#mutate(id, request.expectedVersion, (current) => {
        if (current?.run?.status === "running")
          throw refusal("busy", id, "a run is already running");
        if (head !== request.expectedHead) {
          throw refusal(
            "stale-head",
            id,
            `the head is ${String(head)}, not ${String(request.expectedHead)}`,
          );
        }
        return {
          ...(current?.marker === undefined ? {} : { marker: current.marker }),
          programId: id,
          reservation: current?.reservation ?? null,
          conversation: current?.conversation ?? null,
          creatingConversation: current?.creatingConversation ?? null,
          run: this.#newRun(
            request.runId,
            request.origin,
            request.expectedHead,
            request.requestingBrowserClientId,
            request.startedByUserId,
          ),
        };
      });
    });
  }

  /** Count one standard mutation of the running turn. Turn budgets govern completion. */
  async recordSubmission(
    programId: ProgramId,
    runId: string,
    expectedVersion?: number,
  ): Promise<number> {
    const id = this.#id(programId);
    const record = await this.#mutate(id, expectedVersion, (current) => {
      const run = this.#runningRun(current, id, runId);
      return { ...current!, run: { ...run, submissions: run.submissions + 1 } };
    });
    return record.run!.submissions;
  }

  /**
   * Persist this run's confirmed settlement (a save, or an ephemeral program's unsaved settlement)
   * without ending its turn or adopting another writer's head.
   */
  async recordSave(
    programId: ProgramId,
    runId: string,
    revisionId: ProgramRevisionId,
  ): Promise<ProgramGenerationRecord> {
    const id = this.#id(programId);
    return this.#mutate(id, undefined, (current) => {
      const run = this.#runningRun(current, id, runId);
      return {
        ...current!,
        run: { ...run, settledRevisionId: ownProgramRevisionId(revisionId) },
      };
    });
  }

  /** Settle the running run. Reservation state follows from the program head, not from this. */
  async settle(
    programId: ProgramId,
    runId: string,
    request: ProgramSettleRequest,
  ): Promise<ProgramGenerationRecord> {
    const id = this.#id(programId);
    return this.#mutate(id, request.expectedVersion, (current) => {
      const run = this.#runningRun(current, id, runId);
      const status = ownRequest(() =>
        oneOf(
          request.status,
          ["settled", "exhausted", "cancelled", "interrupted", "failed"],
          "settle status",
        ),
      );
      const settled = ownRequest(() =>
        ownRun(
          {
            ...run,
            status,
            settledAt: this.#now(),
            settledRevisionId: request.settledRevisionId ?? null,
            diagnostics: request.diagnostics ?? [],
          },
          "run",
        ),
      );
      return { ...current!, run: settled };
    });
  }

  /**
   * Link the program's conversation. `createRecord` gives a program without a record (one no run or
   * recorded create touched) a record holding only the link; the caller has checked the program exists.
   * A record linked to another conversation refuses `conflict`.
   */
  async linkConversation(
    programId: ProgramId,
    conversation: ProgramConversationLink,
    expectedVersion?: number,
    options: { readonly createRecord?: boolean } = {},
  ): Promise<ProgramGenerationRecord> {
    const id = this.#id(programId);
    return this.#mutate(id, expectedVersion, (current) => {
      const owned = ownRequest(() => ownConversation(conversation, "conversation"));
      if (current === null) {
        if (options.createRecord !== true) throw refusal("not-found", id, "no generation record");
        return {
          programId: id,
          reservation: null,
          conversation: owned,
          creatingConversation: null,
          run: null,
        };
      }
      // The same conversation may gain its path; another conversation's link is never replaced.
      return { ...current, conversation: keptConversation(id, current.conversation, owned) };
    });
  }

  /**
   * Link the conversation that created a program through the attached agent. The
   * first link stands: a later save from another conversation does not re-attribute the program.
   * A program without a record gets one with no reservation and no run.
   */
  async recordCreatingConversation(
    programId: ProgramId,
    creatingConversation: ProgramCreatingConversation,
  ): Promise<ProgramGenerationRecord> {
    const id = this.#id(programId);
    const owned = ownRequest(() =>
      ownCreatingConversation(creatingConversation, "creatingConversation"),
    );
    const current = await this.#read(id);
    if (current?.creatingConversation != null) return current;
    return this.#mutate(id, undefined, (latest) =>
      latest === null
        ? {
            programId: id,
            reservation: null,
            conversation: null,
            creatingConversation: owned,
            run: null,
          }
        : { ...latest, creatingConversation: latest.creatingConversation ?? owned },
    );
  }

  /**
   * Write the marker of a host-minted ID that has no generation run (a conversation's create). The
   * ID must have no record yet (`conflict` otherwise). `appendInvocations` extends an existing
   * marker under the write queue while preserving its creator and every existing alias.
   */
  async mark(
    programId: ProgramId,
    marker: ProgramMarker,
    options?: { readonly appendInvocations: true },
  ): Promise<ProgramGenerationRecord> {
    const id = this.#id(programId);
    const owned = ownRequest(() => ownMarker(marker, "marker"));
    return this.#mutate(id, options?.appendInvocations === true ? undefined : null, (current) => {
      if (current === null)
        return {
          programId: id,
          reservation: null,
          conversation: null,
          creatingConversation: null,
          run: null,
          marker: owned,
        };
      const previous = current.marker;
      if (
        previous === undefined ||
        previous.persistence !== owned.persistence ||
        previous.invocation !== owned.invocation
      ) {
        throw refusal(
          "conflict",
          id,
          "a marker extension cannot change creating invocation identity",
        );
      }
      return {
        ...current,
        marker: {
          ...previous,
          joinedInvocations: [
            ...new Set([...(previous.joinedInvocations ?? []), ...(owned.joinedInvocations ?? [])]),
          ],
        },
      };
    });
  }

  /**
   * Startup recovery (the service runs it before serving): every running run becomes interrupted,
   * with `diagnostic` appended when given; returns the changed records. An unreadable record is
   * left untouched and stays reported by `list` and `open`.
   */
  interruptRunning(
    diagnostic?: ProgramGenerationDiagnostic,
  ): Promise<readonly ProgramGenerationRecord[]> {
    const appended =
      diagnostic === undefined ? [] : [ownRequest(() => ownDiagnostic(diagnostic, "diagnostic"))];
    return this.#locked(async () => {
      const changed: ProgramGenerationRecord[] = [];
      for (const entry of await this.#listEntries()) {
        if (entry.kind !== "record") continue;
        const record = entry.record;
        if (record.run?.status !== "running") continue;
        changed.push(
          await this.#write(record.programId, record, {
            ...record,
            run: {
              ...record.run,
              status: "interrupted",
              settledAt: this.#now(),
              diagnostics: [...record.run.diagnostics, ...appended],
            },
          }),
        );
      }
      return Object.freeze(changed);
    });
  }

  // ---- internals ----

  #id(programId: unknown): ProgramId {
    return ownRequest(() => ownProgramId(programId));
  }

  #check(programId: ProgramId): void {
    const diagnostic = this.#createCheck(programId);
    if (diagnostic !== null) {
      throw new ProgramGenerationStoreError(
        "id-refused",
        `Program ${programId}: ${diagnostic.message}`,
        { programId, diagnostic },
      );
    }
  }

  #newRun(
    runId: string,
    origin: ProgramRunOrigin,
    expectedHead: string | null,
    requestingBrowserClientId: string | null,
    startedByUserId: string | undefined,
  ): ProgramRun {
    return ownRequest(() =>
      ownRun(
        {
          runId,
          origin,
          status: "running",
          submissions: 0,
          expectedHead,
          requestingBrowserClientId,
          ...(startedByUserId === undefined ? {} : { startedByUserId }),
          startedAt: this.#now(),
          settledAt: null,
          settledRevisionId: null,
          diagnostics: [],
        },
        "run",
      ),
    );
  }

  #runningRun(
    current: ProgramGenerationRecord | null,
    programId: string,
    runId: string,
  ): ProgramRun {
    if (current === null) throw refusal("not-found", programId, "no generation record");
    if (current.run === null || current.run.status !== "running" || current.run.runId !== runId) {
      throw refusal("run-not-running", programId, `run ${runId} is not the running run`);
    }
    return current.run;
  }

  #store(programId: string): FsAtomicEnvelopeStore<ProgramGenerationRecord> {
    return new FsAtomicEnvelopeStore(
      join(this.#directory, fileName(programId)),
      codec,
      this.#atomicOptions,
    );
  }

  async #read(programId: string): Promise<ProgramGenerationRecord | null> {
    let record: ProgramGenerationRecord | null;
    try {
      record = await this.#store(programId).read();
    } catch (error) {
      if (error instanceof AtomicRecordError || error instanceof TypeError) {
        throw new ProgramGenerationStoreError(
          "record-malformed",
          `generation record for ${programId} does not decode`,
          { cause: error, programId },
        );
      }
      throw new ProgramGenerationStoreError(
        "read-failed",
        `generation record for ${programId} could not be read`,
        { cause: error, programId },
      );
    }
    if (record !== null && record.programId !== programId) {
      throw new ProgramGenerationStoreError(
        "record-malformed",
        `generation record file ${programId} names ${record.programId}`,
        { programId },
      );
    }
    return record;
  }

  async #listEntries(): Promise<readonly ProgramGenerationListEntry[]> {
    let names: string[];
    try {
      names = await readdir(this.#directory);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return Object.freeze([]);
      throw new ProgramGenerationStoreError(
        "read-failed",
        "generation directory could not be read",
        { cause: error },
      );
    }
    const entries: ProgramGenerationListEntry[] = [];
    for (const name of names.sort()) {
      if (!name.endsWith(".json")) continue;
      let programId: string;
      try {
        programId = ownProgramId(decodeURIComponent(name.slice(0, -".json".length)));
        if (fileName(programId) !== name) throw new TypeError("filename is not canonical");
      } catch (error) {
        entries.push(
          Object.freeze({
            kind: "unreadable" as const,
            programId: null,
            file: name,
            error: new ProgramGenerationStoreError(
              "record-malformed",
              `generation record filename ${name} is not a canonical program id`,
              { cause: error },
            ),
          }),
        );
        continue;
      }
      try {
        const record = await this.#read(programId);
        if (record !== null) entries.push(Object.freeze({ kind: "record" as const, record }));
      } catch (error) {
        if (!(error instanceof ProgramGenerationStoreError)) throw error;
        entries.push(Object.freeze({ kind: "unreadable" as const, programId, file: name, error }));
      }
    }
    return Object.freeze(entries);
  }

  #locked<T>(operation: () => Promise<T>): Promise<T> {
    return underExactMutationLease(WRITE_NAMESPACE, this.#lease, async () => {
      await verifyProjectMutationLease(this.#project, this.#lease, this.#leaseDependencies);
      return operation();
    });
  }

  /** Read inside the write queue, derive the next record, and write it at `version + 1`. */
  #mutate(
    programId: string,
    expectedVersion: number | null | undefined,
    derive: (current: ProgramGenerationRecord | null) => NextRecord,
  ): Promise<ProgramGenerationRecord> {
    return this.#locked(async () => {
      const current = await this.#read(programId);
      if (expectedVersion !== undefined && (current?.version ?? null) !== expectedVersion) {
        throw refusal(
          "conflict",
          programId,
          `record version is ${String(current?.version ?? null)}, not ${String(expectedVersion)}`,
        );
      }
      return this.#write(programId, current, derive(current));
    });
  }

  async #write(
    programId: string,
    current: ProgramGenerationRecord | null,
    next: NextRecord,
  ): Promise<ProgramGenerationRecord> {
    const record = ownProgramGenerationRecord({
      programId: next.programId,
      reservation: next.reservation,
      conversation: next.conversation,
      creatingConversation: next.creatingConversation,
      run: next.run,
      ...(next.marker === undefined ? {} : { marker: next.marker }),
      version: (current?.version ?? 0) + 1,
    });
    const store = this.#store(programId);
    try {
      await this.#ensureDirectory();
      if (current === null) {
        if ((await store.createNew(record)).kind === "exists") {
          throw refusal("conflict", programId, "record was created during the write");
        }
      } else {
        // Re-check at the write point so a record changed by an unexpected writer refuses.
        if ((await store.read())?.version !== current.version) {
          throw refusal("conflict", programId, "record changed during the write");
        }
        await store.replace(record);
      }
    } catch (error) {
      if (error instanceof ProgramGenerationStoreError) throw error;
      if (error instanceof AtomicRecordError) {
        throw new ProgramGenerationStoreError(
          "record-malformed",
          `generation record for ${programId} does not decode`,
          { cause: error, programId },
        );
      }
      throw new ProgramGenerationStoreError(
        "write-failed",
        error instanceof AtomicWriteError && error.outcome === "durable-but-unconfirmed"
          ? `generation record for ${programId} was written but not confirmed durable`
          : `generation record for ${programId} was not written`,
        { cause: error, programId },
      );
    }
    return record;
  }

  /** Create the record directory and make its entry durable before the first record in it. */
  async #ensureDirectory(): Promise<void> {
    if (this.#directoryDurable) return;
    await this.#fileSystem.mkdir(this.#directory);
    const root = join(this.#project.karstDirectory, PROGRAM_STORE_DIRECTORY);
    for (const path of [this.#directory, root, join(this.#project.karstDirectory, "state")]) {
      const handle = await this.#fileSystem.open(path, "r");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    this.#directoryDurable = true;
  }
}
