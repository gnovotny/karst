/**
 * Program requalification on demand and the activation gate.
 *
 * Accepted history reports every commit path (authoring, restore, upgrade,
 * opening) as progress events. Nothing here re-assembles a program on those
 * events, at startup, or for a read: requalification of a program against a
 * changed source occurrence runs only for an activation, the first time the
 * program is activated there (a page opening it, a mounted program's reveal
 * or head update, an attachment succession). Status reads (MCP, generation,
 * mounted pages) report `pending` without work and never write. No lock spans
 * the two stores, and nothing here can veto or delay source.
 *
 * - `acceptance` of S (after its COMMIT): wakes eligibility waiters and runs the
 *   standing demands (activations that found no settled record) against S, if S
 *   is still current.
 * - `recover()` marks startup recovery complete; until then every program is
 *   `pending`. It reconciles nothing.
 *
 * Activation: `eligibility` is `eligible` only when a `qualified` record exists
 * for (head, the accepted occurrence) and no suspension names the head. A suspension naming another
 * revision neither suspends nor qualifies the head. An activation that finds
 * no record leaves a standing demand for that program and answers `pending`;
 * `waitMs` waits for it. The demand targets the current occurrence, follows it
 * when it is overtaken, ends once the program
 * is settled at the current occurrence, and retries a fault after its backoff
 * a bounded number of times. Reconciliation
 * re-admits the head's unchanged source there (`prepareRequalification`):
 * identical material records `qualified`; a refusal records `suspended` with
 * the refusal's diagnostics; different material saves a qualified successor
 * through `savePrepared` under the head check, whose own record makes it
 * eligible. A suspended record whose suspension row is missing (an unconfirmed
 * write before a crash) answers `suspended`; an activation restores the row.
 * One that faults (KST_PROGRAM_RECONCILIATION_FAILED) is not run again for the same
 * (program, occurrence, head) until a doubling backoff passed.
 * `activationBasis` is the one gate; the activation owner
 * (`program-activations.ts`) issues client and server successors
 * through it.
 *
 * Ephemeral programs: every read and write here goes
 * through the service, which selects the store holding the program. A live
 * ephemeral program is therefore requalified and gated exactly as a durable
 * one, but its compatibility records, successors and suspension live in its
 * memory store, never on disk. An ended program's eligibility is `ended` with
 * its KST_PROGRAM_ENDED, which is terminal, never KST_PROGRAM_HEAD_CONFLICT `missing`.
 *
 * Failures never throw into history or serving: a reconciliation fault is a
 * coded KST_PROGRAM_RECONCILIATION_FAILED diagnostic on the program's status, the program stays
 * ineligible, and the standing demand retries after the backoff; once its
 * retries are spent, the next activation starts a new demand, which runs when
 * the backoff has passed. A store
 * write whose outcome is unknown (KST_PROGRAM_SAVE_UNSETTLED) is resolved from durable state
 * before it is retried.
 */
import type {
  AcceptedProjectProgressEventV1,
  NativeAcceptedProjectHistory,
} from "@karst/authoring/project-session";

import { canonicalJson } from "./atomic-store.js";
import {
  systemProjectBootstrapClock,
  type ProjectBootstrapClock,
} from "./project-bootstrap-lifetime.js";
import type { ProgramMaterialV1 } from "./program-assembly.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import {
  ProgramStoreError,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramCompatibilityRecord,
  type ProgramDiagnostic,
  type ProgramRevisionId,
  type ProgramRevisionRecord,
  type ProgramSuspension,
  type ProgramVerdict,
} from "./program-store.js";
import {
  acceptedLoadDiagnostics,
  type LoadedAcceptedOccurrence,
  type ProgramPreparedRequalification,
  type ProgramService,
  type ProgramSettlementResult,
} from "./program-service.js";

const PROGRAM_ACTIVATION_PENDING = "KST_PROGRAM_ACTIVATION_NOT_READY" as const;
const PROGRAM_IMAGE_NOT_CURRENT = "KST_PROGRAM_IMAGE_NOT_CURRENT" as const;
const PROGRAM_ACTIVATION_SUSPENDED = "KST_PROGRAM_SUSPENDED" as const;
const PROGRAM_RECONCILIATION_FAULT = "KST_PROGRAM_RECONCILIATION_FAILED" as const;

/** KST_PROGRAM_ACTIVATION_NOT_READY reasons: activation must wait; KST_PROGRAM_IMAGE_NOT_CURRENT (`image-not-current`): ask again against the current image. */
export type ProgramActivationPendingReason =
  /** Startup reconciliation has not completed. */
  | "recovery-pending"
  /** No source revision is accepted yet. */
  | "accepted-source-absent"
  /** No settled compatibility for (head, current occurrence), or a settlement is incomplete. */
  | "compatibility-pending"
  /** The requested image is not the one delivered from the current occurrence. */
  | "image-not-current"
  /**
   * The page runs the gateway's current release, but the gate is at another
   * occurrence: promotion of the newer source has not landed yet. Raised by
   * the activation owner.
   */
  | "release-pending"
  /** The saved head or its occurrence moved while an activation was being opened. */
  | "head-moved"
  /**
   * The revision a mount runs re-admits at the occurrence to different material: it runs there only
   * through the head's qualified successor, which this activation writes; the mount reopens on it.
   * Raised by the activation owner for a rebind or head update.
   */
  | "successor-pending";

/** Reasons only `activationBasis` or the activation owner raise, never an `eligibility` answer. */
type ActivationOnlyReason =
  | "image-not-current"
  | "release-pending"
  | "head-moved"
  | "successor-pending";

/** KST_PROGRAM_RECONCILIATION_FAILED reasons: reconciliation could not settle one program. */
type ProgramReconciliationFaultReason =
  /** Accepted history held the occurrence's load. */
  | "occurrence-unavailable"
  /** Preparation had no basis (KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE, KST_PROGRAM_SUBMISSION_BASIS_FAILED), e.g. the dependency authority failed. */
  | "preparation-refused"
  /** A store write stayed unconfirmed after resolving from durable state (KST_PROGRAM_SAVE_UNSETTLED). */
  | "settlement-unsettled"
  /** A store fault (KST_PROGRAM_STORE_RECORD_INVALID). */
  | "store-fault"
  /** Any other failure. */
  | "unexpected";

export type ProgramEligibility =
  | {
      readonly kind: "eligible";
      readonly programId: ProgramId;
      readonly head: ProgramRevisionId;
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly revision: ProgramRevisionRecord<ProgramMaterialV1>;
    }
  | {
      readonly kind: "pending";
      readonly programId: ProgramId;
      readonly reason: Exclude<ProgramActivationPendingReason, ActivationOnlyReason>;
      readonly head: ProgramRevisionId;
      /** The accepted occurrence this answer judged; null before any acceptance. */
      readonly selector: AcceptedProjectRevisionSelectorV2 | null;
      /** KST_PROGRAM_ACTIVATION_NOT_READY, then the program's reconciliation fault (KST_PROGRAM_RECONCILIATION_FAILED) if one is recorded. */
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  | {
      readonly kind: "suspended";
      readonly programId: ProgramId;
      readonly head: ProgramRevisionId;
      readonly selector: AcceptedProjectRevisionSelectorV2;
      /** KST_PROGRAM_SUSPENDED, then the settled suspension's own coded diagnostics. */
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  | {
      readonly kind: "missing";
      readonly programId: ProgramId;
      /** KST_PROGRAM_HEAD_CONFLICT `missing`. */
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  | {
      /** An ephemeral program that ended (Discard, release or a restart); terminal. */
      readonly kind: "ended";
      readonly programId: ProgramId;
      /** KST_PROGRAM_ENDED `program-ended`. */
      readonly diagnostics: readonly ProgramDiagnostic[];
    };

/** The verdict a rebind decision reads for one exact occurrence. */
export interface ProgramOccurrenceVerdict {
  readonly programId: ProgramId;
  readonly revisionId: ProgramRevisionId;
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly verdict: ProgramVerdict;
  readonly diagnostics: readonly ProgramDiagnostic[];
  /** True when read from a durable compatibility record; false for a preparation. */
  readonly settled: boolean;
}

export interface ProgramStatus {
  readonly programId: ProgramId;
  /** The settled head: saved for a durable program, in memory for a live ephemeral one. */
  readonly head: ProgramRevisionId;
  /** The accepted occurrence activation is judged against; null before any acceptance. */
  readonly selector: AcceptedProjectRevisionSelectorV2 | null;
  /** A program that does not exist or ended has no status (`status` answers null). */
  readonly eligibility: Exclude<ProgramEligibility["kind"], "missing" | "ended">;
  /** The settled verdict for (head, selector), or null while none is recorded. */
  readonly compatibility: {
    readonly verdict: ProgramVerdict;
    readonly diagnostics: readonly ProgramDiagnostic[];
  } | null;
  /** The suspension naming the head, or null. One naming another revision is not reported. */
  readonly suspension: ProgramSuspension | null;
  /** Why the program is not eligible, coded with typed repairs; empty when eligible. */
  readonly diagnostics: readonly ProgramDiagnostic[];
}

export type ProgramActivationBasis =
  | {
      readonly ok: true;
      readonly revision: ProgramRevisionRecord<ProgramMaterialV1>;
      readonly selector: AcceptedProjectRevisionSelectorV2;
    }
  | { readonly ok: false; readonly diagnostics: readonly ProgramDiagnostic[] };

export interface ProgramReconcilerPorts {
  readonly service: ProgramService;
  readonly history: Pick<NativeAcceptedProjectHistory, "accepted" | "loadAcceptedRevision">;
  /** First wait before a faulted on-demand reconciliation is scheduled again; doubles to 60 s. Default 5 s. */
  readonly faultBackoffMs?: number;
  /** Clock for that backoff and its retry timers; defaults to the system clock. */
  readonly clock?: ProjectBootstrapClock;
}

export interface ProgramReconciler {
  /** Accepted-history progress listener. Only schedules work; never throws. */
  readonly observe: (event: AcceptedProjectProgressEventV1) => void;
  /**
   * Enable activation once history has recovered. Reconciles nothing: each program is
   * requalified at its first activation. Never rejects; returns the KST_PROGRAM_RECONCILIATION_FAILED faults recorded so far.
   */
  recover(): Promise<readonly ProgramDiagnostic[]>;
  /**
   * A read unless `activate`: only an activation requalifies the program.
   * `waitMs` bounds how long a `pending` answer waits for that requalification to settle.
   */
  eligibility(
    programId: ProgramId,
    options?: { readonly waitMs?: number; readonly activate?: boolean },
  ): Promise<ProgramEligibility>;
  /**
   * The only activation gate: the eligible head, provided `selector` is the
   * occurrence it is eligible at. Client and server issuers share it. An activation: it
   * requalifies the head at the current occurrence when no record exists.
   */
  activationBasis(request: {
    readonly programId: ProgramId;
    readonly selector: AcceptedProjectRevisionSelectorV2;
    readonly waitMs?: number;
  }): Promise<ProgramActivationBasis>;
  /** The settled verdict of the current head at exactly `selector`; null when no record exists. */
  preparedVerdict(
    programId: ProgramId,
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<ProgramOccurrenceVerdict | null>;
  /**
   * `preparedVerdict`, and when no record exists, the head judged on demand at the
   * occurrence `selector`, writing nothing (`judgeRevision`). Every call is the program's
   * activation (a reveal, head update or attachment succession): it leaves a standing demand that
   * requalifies the head at the current occurrence (see `eligibility`), which reuses the
   * judgement's assembly when `selector` is current. With `revision` other than the head (a live
   * mount behind the saved head, or one running a streamed candidate), that revision is judged
   * instead, and the head is still requalified. A revision that re-admits there to different material is not qualified (KST_PROGRAM_SUCCESSOR_REQUIRED
   * `successor-required`). Single-flight per (program, occurrence, judged revision), at most 32
   * kept. `missing` when the program does not exist; null when the occurrence cannot be loaded or
   * judgement refused.
   */
  occurrenceVerdict(
    programId: ProgramId,
    selector: AcceptedProjectRevisionSelectorV2,
    revision?: { readonly revisionId: string; readonly material: ProgramMaterialV1 },
  ): Promise<ProgramOccurrenceVerdict | "missing" | null>;
  /** A read: never requalifies or writes. Null for a program that does not exist or ended. */
  status(programId: ProgramId): Promise<ProgramStatus | null>;
  /** Resolves once scheduled reconciliation work has drained. */
  idle(): Promise<void>;
  /**
   * Called when a program's saved head, compatibility or suspension may have
   * changed: each service save or settlement, and each reconciliation of the
   * program (including a reused record or a recorded fault). No state is
   * carried; readers re-read `status`.
   */
  observeChanges(listener: (programId: ProgramId) => void): () => void;
  /**
   * Runtime stop: drop standing demands and their retry timers; nothing new is demanded, and
   * `eligibility` waiters return their coded pending answer at once.
   */
  close(): void;
  /**
   * Program end: forget the ended program's recorded fault and on-demand
   * backoff and verdicts. Its eligibility is `ended` from then on, so nothing records them again.
   */
  programEnded(programId: ProgramId): void;
}

type Selector = AcceptedProjectRevisionSelectorV2;
/** A head that keeps moving is left to the saves that move it; each records its own compatibility. */
const SETTLE_ATTEMPTS = 3;
/** Bound on verdicts kept from on-demand preparation. */
const ON_DEMAND_VERDICTS = 32;
/** Default first wait after a faulted on-demand reconciliation, and the cap it doubles to. */
const FAULT_BACKOFF_MS = 5_000;
const FAULT_BACKOFF_CAP_MS = 60_000;
/** Retries of a faulted standing demand, each after its doubled backoff. */
const DEMAND_RETRIES = 4;

function selectorOf(value: Selector): Selector {
  return Object.freeze({
    acceptedRevisionId: value.acceptedRevisionId,
    acceptedRecordId: value.acceptedRecordId,
  });
}

function sameSelector(left: Selector | null, right: Selector | null): boolean {
  return (
    left !== null &&
    right !== null &&
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

function selectorKey(selector: Selector): string {
  return `${selector.acceptedRevisionId}\0${selector.acceptedRecordId}`;
}

function sameDiagnostics(
  left: readonly ProgramDiagnostic[],
  right: readonly ProgramDiagnostic[],
): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

/** KST_PROGRAM_ACTIVATION_NOT_READY, or KST_PROGRAM_IMAGE_NOT_CURRENT for `image-not-current`, for `programId`; `selector` is the occurrence activation is judged at. */
export function pendingDiagnostic(
  reason: ProgramActivationPendingReason,
  programId: ProgramId,
  selector: Selector | null,
): ProgramDiagnostic {
  return Object.freeze({
    code: reason === "image-not-current" ? PROGRAM_IMAGE_NOT_CURRENT : PROGRAM_ACTIVATION_PENDING,
    fault: "system" as const,
    message:
      reason === "image-not-current"
        ? `Program ${programId} activates only against the image delivered from the current accepted source`
        : reason === "release-pending"
          ? `Program ${programId} activates once the current accepted source is promoted to this page's release`
          : reason === "head-moved"
            ? `Program ${programId} changed while the activation was being opened; open it again`
            : reason === "successor-pending"
              ? `Program ${programId} runs against this accepted source only through a qualified successor of ` +
                "the same source, which this activation writes; the mount reopens on it"
              : `Program ${programId} cannot activate until compatibility with the current accepted source settles (${reason})`,
    repair: Object.freeze({
      // Retrying the same image never succeeds; the browser must install the current release.
      id: reason === "image-not-current" ? "reload-current-release" : "retry-after",
      params: Object.freeze({
        reason,
        programId,
        acceptedRevisionId: selector?.acceptedRevisionId ?? null,
        acceptedRecordId: selector?.acceptedRecordId ?? null,
      }),
    }),
  });
}

/** KST_PROGRAM_SUSPENDED for `head` suspended at `selector`; the activation owner reuses it for a rebind verdict. */
export function suspendedDiagnostic(
  programId: ProgramId,
  head: ProgramRevisionId,
  selector: Selector,
): ProgramDiagnostic {
  return Object.freeze({
    code: PROGRAM_ACTIVATION_SUSPENDED,
    fault: "user" as const,
    message:
      `Program ${programId} head ${head} is suspended against the current accepted source; ` +
      "an admitted update repairs it",
    repair: Object.freeze({
      id: "resubmit-program",
      params: Object.freeze({
        reason: "program-suspended",
        programId,
        revisionId: head,
        acceptedRevisionId: selector.acceptedRevisionId,
        acceptedRecordId: selector.acceptedRecordId,
      }),
    }),
  });
}

/** KST_PROGRAM_HEAD_CONFLICT `missing`; the activation owner reuses it for a rebind verdict. */
export function missingProgramDiagnostic(programId: ProgramId): ProgramDiagnostic {
  return Object.freeze({
    code: "KST_PROGRAM_HEAD_CONFLICT",
    fault: "user" as const,
    message: `Program ${programId} does not exist`,
    repair: Object.freeze({
      id: "refresh-program-head",
      params: Object.freeze({ reason: "missing", programId, currentHead: null }),
    }),
  });
}

/** No program: KST_PROGRAM_ENDED when the ID's ephemeral program ended, else KST_PROGRAM_HEAD_CONFLICT `missing`. */
async function missing(
  service: Pick<ProgramService, "ended">,
  programId: ProgramId,
): Promise<ProgramEligibility> {
  const ended = await service.ended(programId);
  return ended === null
    ? Object.freeze({
        kind: "missing" as const,
        programId,
        diagnostics: Object.freeze([missingProgramDiagnostic(programId)]),
      })
    : Object.freeze({ kind: "ended" as const, programId, diagnostics: Object.freeze([ended]) });
}

/** `JSON.stringify(value)`, or its `[object Tag]` when it has no JSON text or cannot be serialized
 *  (a BigInt, a cycle, a throwing `toJSON`): building a diagnostic must never throw. */
function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value) ?? Object.prototype.toString.call(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function faultDiagnostic(
  reason: ProgramReconciliationFaultReason,
  programId: ProgramId,
  selector: Selector | null,
  cause: unknown,
): ProgramDiagnostic {
  const causes = Array.isArray(cause) ? (cause as readonly ProgramDiagnostic[]) : undefined;
  const causeCode =
    causes?.[0]?.code ?? (cause instanceof ProgramStoreError ? cause.diagnostic.code : null);
  const detail =
    causes?.[0]?.message ??
    (cause instanceof Error
      ? cause.message
      : cause === undefined
        ? null
        : typeof cause === "string"
          ? cause
          : jsonText(cause));
  return Object.freeze({
    code: PROGRAM_RECONCILIATION_FAULT,
    fault: "system" as const,
    message:
      `Program ${programId} compatibility not settled (${reason})` +
      (detail === null ? "" : `: ${detail.slice(0, 1024)}`),
    repair: Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({
        reason,
        programId,
        causeCode,
        acceptedRevisionId: selector?.acceptedRevisionId ?? null,
        acceptedRecordId: selector?.acceptedRecordId ?? null,
      }),
    }),
  });
}

/** Thrown inside reconciliation; the catch codes it as KST_PROGRAM_RECONCILIATION_FAILED for its program. */
class ReconciliationFault extends Error {
  constructor(
    readonly reason: ProgramReconciliationFaultReason,
    readonly causes: readonly ProgramDiagnostic[] | Error,
  ) {
    super(reason);
  }
}

function codedFault(
  error: unknown,
  programId: ProgramId,
  selector: Selector | null,
): ProgramDiagnostic {
  if (error instanceof ReconciliationFault)
    return faultDiagnostic(error.reason, programId, selector, error.causes);
  return faultDiagnostic(
    error instanceof ProgramStoreError ? "store-fault" : "unexpected",
    programId,
    selector,
    error,
  );
}

export function createProgramReconciler(ports: ProgramReconcilerPorts): ProgramReconciler {
  const { service, history } = ports;
  let recovered = false;
  /** On-demand reconciliations in flight, by program, occurrence and head. */
  const onDemand = new Set<string>();
  /** Faulted on-demand reconciliations by the same key: not scheduled again before `until`. */
  const onDemandBackoff = new Map<string, { readonly until: number; readonly delayMs: number }>();
  const time = ports.clock ?? systemProjectBootstrapClock;
  const clock = () => time.now();
  const faultBackoffMs = Math.max(0, ports.faultBackoffMs ?? FAULT_BACKOFF_MS);
  /** Verdicts judged on demand for a rebind, by program and occurrence; dropped when the program ends. */
  const onDemandVerdicts = new Map<string, Promise<ProgramOccurrenceVerdict | null>>();
  /** The latest unresolved reconciliation fault per program. */
  const faults = new Map<ProgramId, ProgramDiagnostic>();
  /**
   * Programs an activation asked to requalify, until settled at the current occurrence. A demand
   * always targets the current occurrence: one asked at an occurrence since overtaken, or
   * overtaken while queued, moves to the newer one. A faulted
   * one is retried after its backoff, `DEMAND_RETRIES` times, then left to its coded fault.
   */
  const demanded = new Map<ProgramId, { retries: number; cancel: (() => void) | undefined }>();
  let closed = false;
  const outstanding = new Set<Promise<unknown>>();
  /** Reconciliations run one at a time, in scheduling order. */
  let tail: Promise<unknown> = Promise.resolve();
  let wake: () => void = () => undefined;
  let changed = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const changeListeners = new Set<(programId: ProgramId) => void>();

  function programChanged(programId: ProgramId): void {
    for (const listener of [...changeListeners]) {
      try {
        listener(programId);
      } catch {
        // Observation never changes reconciliation.
      }
    }
  }
  service.observeChanges(programChanged);

  function notify(): void {
    const resolve = wake;
    changed = new Promise<void>((next) => {
      wake = next;
    });
    resolve();
  }

  function track<T>(work: Promise<T>): Promise<T> {
    outstanding.add(work);
    void work.finally(() => outstanding.delete(work)).catch(() => undefined);
    return work;
  }

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = tail.then(operation, operation);
    tail = run.catch(() => undefined);
    return track(run);
  }

  // ---- reconciliation (against an accepted occurrence, on demand) ----

  function occurrenceLoader(selector: Selector): () => Promise<LoadedAcceptedOccurrence> {
    let loading: Promise<LoadedAcceptedOccurrence> | undefined;
    return () =>
      (loading ??= (async () => {
        const loaded = await history.loadAcceptedRevision(selector);
        if (loaded.kind !== "loaded")
          throw new ReconciliationFault("occurrence-unavailable", acceptedLoadDiagnostics(loaded));
        if (!sameSelector(loaded.value, selector)) {
          throw new ReconciliationFault(
            "occurrence-unavailable",
            new Error("accepted history loaded another occurrence"),
          );
        }
        return loaded;
      })());
  }

  /** Whether the suspension already matches a settled record for the head. */
  function suspensionMatches(
    record: ProgramCompatibilityRecord,
    suspension: ProgramSuspension | null,
  ): boolean {
    if (record.verdict === "qualified") return suspension === null;
    return (
      suspension !== null &&
      suspension.revisionId === record.revisionId &&
      sameSelector(suspension.selector, record.selector) &&
      sameDiagnostics(suspension.diagnostics, record.diagnostics)
    );
  }

  /**
   * Settle once; an unconfirmed write is resolved from durable state first
   * and retried only if durable state does not already hold it. A successor
   * that committed moved the head: that answers `overtaken`.
   */
  async function settle(
    prepared: ProgramPreparedRequalification,
  ): Promise<ProgramSettlementResult> {
    const first = await service.settleRequalification(prepared);
    if (first.kind !== "unsettled") return first;
    const program = await service.open(prepared.programId);
    if (program === null || program.head.revisionId !== prepared.expectedHead) {
      return Object.freeze({
        kind: "overtaken" as const,
        currentHead: program?.head.revisionId ?? null,
      });
    }
    const record = await service.compatibilityFor({
      programId: prepared.programId,
      revisionId: prepared.expectedHead,
      selector: prepared.selector,
    });
    const suspension = await service.suspensionFor(prepared.programId);
    if (
      prepared.successor === null &&
      record !== null &&
      record.verdict === prepared.verdict &&
      suspensionMatches(record, suspension)
    ) {
      return Object.freeze({
        kind: "settled" as const,
        compatibility: record,
        suspension,
        resumed: true,
      });
    }
    return service.settleRequalification(prepared);
  }

  /**
   * Requalify one program at an accepted occurrence; records a fault instead of throwing. A
   * successor it saves is the head the next attempt finds, with its own qualified record.
   */
  async function reconcileProgram(programId: ProgramId, selector: Selector): Promise<void> {
    const loadOccurrence = occurrenceLoader(selector);
    try {
      for (let attempt = 0; attempt < SETTLE_ATTEMPTS; attempt += 1) {
        const program = await service.open(programId);
        if (program === null) return;
        const head = program.head.revisionId;
        const record = await service.compatibilityFor({ programId, revisionId: head, selector });
        let verdict: ProgramPreparedRequalification;
        if (record !== null) {
          // A settled record is durable fact: reuse it, repairing only the suspension row.
          if (suspensionMatches(record, await service.suspensionFor(programId))) {
            faults.delete(programId);
            return;
          }
          verdict = {
            programId,
            expectedHead: head,
            selector,
            verdict: record.verdict,
            diagnostics: record.diagnostics,
            successor: null,
          };
        } else {
          const prepared = await service.prepareRequalification({
            programId,
            occurrence: await loadOccurrence(),
          });
          if (prepared.kind === "refused") {
            // The program is gone: deleted (KST_PROGRAM_HEAD_CONFLICT) or an ephemeral program that ended (KST_PROGRAM_ENDED).
            const code = prepared.diagnostics[0]?.code;
            if (code === "KST_PROGRAM_HEAD_CONFLICT" || code === "KST_PROGRAM_ENDED") return;
            throw new ReconciliationFault("preparation-refused", prepared.diagnostics);
          }
          verdict = prepared.prepared;
        }
        const settled = await settle(verdict);
        if (settled.kind === "unsettled") {
          throw new ReconciliationFault("settlement-unsettled", [settled.diagnostic]);
        }
        if (settled.kind === "settled") {
          faults.delete(programId);
          return;
        }
        // Overtaken: a successor or another save moved the head. Qualify the new head next.
      }
    } catch (error) {
      faults.set(programId, codedFault(error, programId, selector));
    } finally {
      programChanged(programId);
    }
  }

  /**
   * Reconcile one program at the current accepted occurrence that evaluation
   * found unsettled; single-flight per (program, occurrence, head), one at a
   * time. Waiters are woken only when it settles. A fault backs the key off
   * (doubling from `faultBackoffMs` to 60 s), so a persistent fault is not
   * re-run by every evaluation of every waiting mount.
   */
  function reconcileOnDemand(
    programId: ProgramId,
    selector: Selector,
    head: ProgramRevisionId,
    retry = false,
  ): void {
    const key = `${programId}\0${selectorKey(selector)}\0${head}`;
    if (onDemand.has(key)) return;
    const backoff = onDemandBackoff.get(key);
    // A demand's retry timer is that backoff; any other demand waits it out on its own timer.
    if (!retry && backoff !== undefined && clock() < backoff.until) {
      armRetry(programId, backoff.until - clock());
      return;
    }
    onDemand.add(key);
    void enqueue(async () => {
      let delayMs: number | null = null;
      try {
        // Acceptance moved past `selector` while this was queued; its `advanced()` ran the demand there.
        if (!sameSelector(history.accepted(), selector)) return;
        await reconcileProgram(programId, selector);
        if (faults.has(programId)) {
          delayMs =
            backoff === undefined
              ? faultBackoffMs
              : Math.min(backoff.delayMs * 2, FAULT_BACKOFF_CAP_MS);
          onDemandBackoff.set(key, Object.freeze({ until: clock() + delayMs, delayMs }));
          while (onDemandBackoff.size > ON_DEMAND_VERDICTS)
            onDemandBackoff.delete(onDemandBackoff.keys().next().value!);
        } else {
          onDemandBackoff.delete(key);
        }
      } finally {
        onDemand.delete(key);
      }
      demandSettled(programId, selector, delayMs);
      if (delayMs === null) notify();
    });
  }

  /**
   * An activation's demand to requalify `programId` at the current occurrence:
   * now. It stands until a reconciliation settles the
   * program at the then-current occurrence; see `demanded`.
   */
  function demand(programId: ProgramId): void {
    if (closed) return;
    if (!demanded.has(programId)) demanded.set(programId, { retries: 0, cancel: undefined });
    runDemand(programId);
  }

  function forgetDemand(programId: ProgramId): void {
    const entry = demanded.get(programId);
    entry?.cancel?.();
    demanded.delete(programId);
  }

  /** Run a standing demand against the current occurrence. */
  function runDemand(programId: ProgramId, retry = false): void {
    if (!recovered || closed || !demanded.has(programId)) return;
    const accepted = history.accepted();
    if (accepted === null) {
      forgetDemand(programId);
      return;
    }
    const current = selectorOf(accepted);
    void track(
      (async () => {
        const program = await service.open(programId);
        if (program === null) forgetDemand(programId);
        else reconcileOnDemand(programId, current, program.head.revisionId, retry);
      })().catch(() => undefined),
    );
  }

  /**
   * A demand's reconciliation at `selector` finished: settled at the current occurrence ends it;
   * settled at an overtaken one keeps it for the newer occurrence's `advanced()`; a fault (`delayMs`,
   * its backoff) retries it.
   */
  function demandSettled(programId: ProgramId, selector: Selector, delayMs: number | null): void {
    const entry = demanded.get(programId);
    if (entry === undefined) return;
    if (delayMs === null) {
      if (sameSelector(history.accepted(), selector)) forgetDemand(programId);
      return;
    }
    // The fault stays on the program's status (KST_PROGRAM_RECONCILIATION_FAILED) once the retries are spent.
    if (entry.retries >= DEMAND_RETRIES) {
      forgetDemand(programId);
      return;
    }
    entry.retries += 1;
    armRetry(programId, delayMs);
  }

  /** Run a standing demand again after `delayMs` (its backoff), past the backoff check. */
  function armRetry(programId: ProgramId, delayMs: number): void {
    const entry = demanded.get(programId);
    if (entry === undefined) return;
    entry.cancel?.();
    entry.cancel = time.schedule(Math.max(0, delayMs), () => {
      entry.cancel = undefined;
      runDemand(programId, true);
    });
  }

  /** A newly accepted occurrence wakes waiters and runs the standing demands against it. */
  function advanced(): void {
    notify();
    for (const programId of [...demanded.keys()]) runDemand(programId);
  }

  function observe(event: AcceptedProjectProgressEventV1): void {
    try {
      if (event.kind === "acceptance") advanced();
    } catch {
      // Observation never changes accepted-history ownership.
    }
  }

  function recover(): Promise<readonly ProgramDiagnostic[]> {
    recovered = true;
    notify();
    for (const programId of [...demanded.keys()]) runDemand(programId);
    return Promise.resolve(Object.freeze([...faults.values()]));
  }

  // ---- activation ----

  function pending(
    programId: ProgramId,
    head: ProgramRevisionId,
    reason: Exclude<ProgramActivationPendingReason, ActivationOnlyReason>,
    selector: Selector | null,
  ): ProgramEligibility {
    const fault = faults.get(programId);
    return Object.freeze({
      kind: "pending" as const,
      programId,
      reason,
      head,
      selector,
      diagnostics: Object.freeze([
        pendingDiagnostic(reason, programId, selector),
        ...(fault === undefined ? [] : [fault]),
      ]),
    });
  }

  /** `activate`: an activation, which requalifies the head when no record settles it; else a read. */
  async function evaluate(programId: ProgramId, activate: boolean): Promise<ProgramEligibility> {
    // Source that moves while the store is read is judged again at its new occurrence.
    for (let attempt = 1; ; attempt += 1) {
      const answer = await evaluateOnce(programId, activate);
      if (answer !== "source-moved") return answer;
      if (attempt === SETTLE_ATTEMPTS) {
        const program = await service.open(programId);
        if (program === null) return missing(service, programId);
        const accepted = history.accepted();
        return pending(
          programId,
          program.head.revisionId,
          "compatibility-pending",
          accepted === null ? null : selectorOf(accepted),
        );
      }
    }
  }

  async function evaluateOnce(
    programId: ProgramId,
    activate: boolean,
  ): Promise<ProgramEligibility | "source-moved"> {
    const program = await service.open(programId);
    if (program === null) return missing(service, programId);
    const head = program.head.revisionId;
    const accepted = history.accepted();
    const current = accepted === null ? null : selectorOf(accepted);
    if (!recovered) return pending(programId, head, "recovery-pending", current);
    if (current === null) return pending(programId, head, "accepted-source-absent", null);
    const record = await service.compatibilityFor({
      programId,
      revisionId: head,
      selector: current,
    });
    if (record === null) {
      // The program's first activation at this occurrence (or after a save that predates it, or
      // a faulted settlement) requalifies it; a read reports pending.
      if (activate) demand(programId);
      return pending(programId, head, "compatibility-pending", current);
    }
    const suspension = await service.suspensionFor(programId);
    const suspended =
      record.verdict === "suspended"
        ? record.diagnostics
        : suspension !== null &&
            suspension.revisionId === head &&
            sameSelector(suspension.selector, current)
          ? suspension.diagnostics
          : null;
    if (suspended !== null) {
      // A suspended record whose suspension row did not survive (an unconfirmed write before a
      // crash): an activation restores the row, so its repair is published again.
      if (activate && record.verdict === "suspended" && !suspensionMatches(record, suspension))
        demand(programId);
      return Object.freeze({
        kind: "suspended" as const,
        programId,
        head,
        selector: current,
        diagnostics: Object.freeze([suspendedDiagnostic(programId, head, current), ...suspended]),
      });
    }
    // A suspension of the head at another occurrence means settlement has not
    // finished clearing it; one naming another revision is ignored.
    if (suspension !== null && suspension.revisionId === head) {
      if (activate) demand(programId);
      return pending(programId, head, "compatibility-pending", current);
    }
    if (!sameSelector(history.accepted(), current)) return "source-moved";
    return Object.freeze({
      kind: "eligible" as const,
      programId,
      head,
      selector: current,
      revision: program.head,
    });
  }

  async function eligibility(
    programId: ProgramId,
    options: { readonly waitMs?: number; readonly activate?: boolean } = {},
  ): Promise<ProgramEligibility> {
    const deadline = Date.now() + Math.max(0, options.waitMs ?? 0);
    for (;;) {
      const next = changed;
      const answer = await evaluate(programId, options.activate === true);
      const remaining = deadline - Date.now();
      // A closed reconciler settles nothing more: the coded pending answer is final.
      if (answer.kind !== "pending" || remaining <= 0 || closed) return answer;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        next,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, remaining);
          (timer as { unref?: () => void }).unref?.();
        }),
      ]);
      clearTimeout(timer);
    }
  }

  async function activationBasis(request: {
    readonly programId: ProgramId;
    readonly selector: Selector;
    readonly waitMs?: number;
  }): Promise<ProgramActivationBasis> {
    const answer = await eligibility(
      request.programId,
      request.waitMs === undefined
        ? { activate: true }
        : { waitMs: request.waitMs, activate: true },
    );
    if (answer.kind !== "eligible")
      return Object.freeze({ ok: false as const, diagnostics: answer.diagnostics });
    if (!sameSelector(request.selector, answer.selector)) {
      return Object.freeze({
        ok: false as const,
        diagnostics: Object.freeze([
          pendingDiagnostic("image-not-current", request.programId, answer.selector),
        ]),
      });
    }
    return Object.freeze({
      ok: true as const,
      revision: answer.revision,
      selector: answer.selector,
    });
  }

  async function preparedVerdict(
    programId: ProgramId,
    selector: Selector,
  ): Promise<ProgramOccurrenceVerdict | null> {
    const program = await service.open(programId);
    if (program === null) return null;
    const head = program.head.revisionId;
    const record = await service.compatibilityFor({ programId, revisionId: head, selector });
    if (record === null) return null;
    return Object.freeze({
      programId,
      revisionId: head,
      selector: record.selector,
      verdict: record.verdict,
      diagnostics: record.diagnostics,
      settled: true,
    });
  }

  /** Keep one on-demand verdict, bounded; a failed one is not cached, so the next caller tries again. */
  function keepVerdict(key: string, preparing: Promise<ProgramOccurrenceVerdict | null>): void {
    onDemandVerdicts.set(key, preparing);
    while (onDemandVerdicts.size > ON_DEMAND_VERDICTS)
      onDemandVerdicts.delete(onDemandVerdicts.keys().next().value!);
    void preparing.then((verdict) => {
      if (verdict === null && onDemandVerdicts.get(key) === preparing) onDemandVerdicts.delete(key);
    });
  }

  /** One revision (the head, or one a mount runs) judged at `selector` on demand, writing nothing. */
  function revisionVerdict(
    programId: ProgramId,
    selector: Selector,
    revision: { readonly revisionId: string; readonly material: ProgramMaterialV1 },
  ): Promise<ProgramOccurrenceVerdict | null> {
    const key = `${programId}\0${selectorKey(selector)}\0${revision.revisionId}`;
    let preparing = onDemandVerdicts.get(key);
    if (preparing === undefined) {
      preparing = (async (): Promise<ProgramOccurrenceVerdict | null> => {
        const loaded = await history.loadAcceptedRevision(selector);
        if (loaded.kind !== "loaded" || !sameSelector(loaded.value, selector)) return null;
        const judged = await service.judgeRevision({ programId, revision, occurrence: loaded });
        if (judged.kind !== "judged") return null;
        return Object.freeze({
          programId,
          revisionId: revision.revisionId as ProgramRevisionId,
          selector: judged.selector,
          verdict: judged.verdict,
          diagnostics: judged.diagnostics,
          settled: false,
        });
      })().catch(() => null);
      keepVerdict(key, preparing);
    }
    return preparing;
  }

  async function occurrenceVerdict(
    programId: ProgramId,
    selector: Selector,
    revision?: { readonly revisionId: string; readonly material: ProgramMaterialV1 },
  ): Promise<ProgramOccurrenceVerdict | "missing" | null> {
    const program = await service.open(programId);
    if (program === null) return "missing";
    // A reveal (or attachment succession) is the program's activation whatever revision it judges:
    // the head is requalified at the current occurrence, so a mount behind it can follow it.
    if (revision !== undefined && revision.revisionId !== program.head.revisionId) {
      demand(programId);
      return revisionVerdict(programId, selector, revision);
    }
    const found = await preparedVerdict(programId, selector);
    if (found !== null) return found;
    // Answer now with a write-nothing judgement of exactly the head read here, keyed by it (a later
    // head is judged anew); the requalification shares its re-admission when `selector` is current.
    demand(programId);
    return revisionVerdict(programId, selector, program.head);
  }

  async function status(programId: ProgramId): Promise<ProgramStatus | null> {
    const answer = await evaluate(programId, false);
    if (answer.kind === "missing" || answer.kind === "ended") return null;
    // The occurrence this eligibility was computed at, not a later re-read.
    const selector = answer.selector;
    const record =
      selector === null
        ? null
        : await service.compatibilityFor({ programId, revisionId: answer.head, selector });
    const suspension = await service.suspensionFor(programId);
    return Object.freeze({
      programId,
      head: answer.head,
      selector,
      eligibility: answer.kind,
      compatibility:
        record === null
          ? null
          : Object.freeze({ verdict: record.verdict, diagnostics: record.diagnostics }),
      suspension: suspension !== null && suspension.revisionId === answer.head ? suspension : null,
      diagnostics: answer.kind === "eligible" ? Object.freeze([]) : answer.diagnostics,
    });
  }

  async function idle(): Promise<void> {
    while (outstanding.size > 0) await Promise.allSettled([...outstanding]);
  }

  return Object.freeze({
    observe,
    recover,
    eligibility,
    activationBasis,
    preparedVerdict,
    occurrenceVerdict,
    status,
    idle,
    observeChanges(listener: (programId: ProgramId) => void): () => void {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },
    close(): void {
      closed = true;
      for (const programId of [...demanded.keys()]) forgetDemand(programId);
      // Waiters answer at once with their coded pending result.
      notify();
    },
    programEnded(programId: ProgramId): void {
      faults.delete(programId);
      forgetDemand(programId);
      const prefix = `${programId}\0`;
      for (const key of [...onDemandBackoff.keys()])
        if (key.startsWith(prefix)) onDemandBackoff.delete(key);
      for (const key of [...onDemandVerdicts.keys()])
        if (key.startsWith(prefix)) onDemandVerdicts.delete(key);
    },
  });
}
