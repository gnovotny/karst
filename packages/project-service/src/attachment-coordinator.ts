/**
 * Attachment coordinator: the one host-owned succession sequence of Attachment Execution
 * Selections for one project instance ("Patch delivery", "Succession order").
 *
 * One in-process promise chain owns every succession: source reconciliation (`forAccepted`),
 * attach, update, detach, expiry, retry and repair. The setting-off suspension is applied by the
 * opening, since the setting changes only at restart. It serializes within this
 * host; it is not a cross-store lock and it never runs inside the program store's or the facts
 * store's write namespace. `admitAttachmentExecutionSelectionV1` is the only minting path.
 *
 * TWO VERDICTS. An entry executes only when its exact program revision is `qualified` at the base
 * AND its contract requalifies there. Either failing suspends the entry with
 * a coded diagnostic; source acceptance is never refused or delayed by a failure, and a throw
 * inside requalification becomes a KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE condition, never a throw into history or delivery.
 *
 * FORWARD ONLY. A contract is derived once, when the program revision is saved, at its
 * `admittedAgainst` base, and recorded in revision material. Every path (opening after restart,
 * retry, source succession, attach or update of an older revision) requalifies the entry's last
 * qualified contract forward through correspondence (`attachment-qualification.ts`), comparing
 * binding kinds and binder positions with the recorded ones. Nothing re-derives at a later base.
 *
 * SUCCESSORS. A succession is the attached
 * program's activation at its base. When the entry's revision only needs the program's
 * qualified successor there (KST_PROGRAM_SUCCESSOR_REQUIRED `successor-required`: its unchanged source re-admits to
 * different material), the entry stops in host memory with KST_PROGRAM_ACTIVATION_NOT_READY `successor-pending`, the
 * verdict's activation writes that successor once the base is durable, and a request succession
 * moves the entry to it, once the coordinator's base is the successor's occurrence or a later one,
 * when it requalifies (its last qualified contract walked forward, run with
 * the contract the successor records, walked forward from its own base). A successor is a newer
 * revision reached from the entry's only through revisions requalification wrote (their `origin`);
 * an author's save is never followed. When no successor can come (the entry's revision is behind an
 * author's save), the entry is suspended (`program-suspended`, KST_PROGRAM_SUCCESSOR_REQUIRED following) and its repair
 * moves it to the saved head. A requalification that fails suspends the entry as any other; the
 * program is suspended only when its own re-admission fails.
 *
 * PREPARED COMPATIBILITY. The coordinator builds the `(revision, base)` compatibility record in
 * memory from the program verdict (same id and owner as a stored one) and hands it to admission.
 * It never writes it. Reconciliation writes a record with that id only for the program's head at
 * durable accepted selectors; for an older revision or a logical base it stays host memory.
 *
 * DURABLE FACTS. Only durable entries are written (`attachment-selection-store.ts`): Program ID,
 * exact revision, expiry, and either the base it last qualified at with that contract (active) or
 * the suspension's diagnostics and repair basis (suspended). Persistence is derived from the store
 * that holds the program when it is attached (`programs.persistence`) and kept in host memory, never
 * in selection identity. Suspension is durable: restoring source never resumes an
 * entry. A condition that cannot be computed (KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE), including an admission refusal that is
 * not the program's own contract, stops the entry in host memory only and is retried. Facts are
 * written before a request's selection is committed, and a source succession computes every
 * suspension (including admission conflicts) before writing.
 *
 * REPAIR. A suspended entry keeps its revision, expiry and program history and
 * contributes no executable branch. `repairOffers()` describes, for the current selection, what an
 * explicit `repair` may do: requalify the same revision at the current base (its cause is gone:
 * the setting is back on, the source was restored) or move to the program's saved head, which
 * re-declared its operations against the current roster. Nothing resumes on its own: neither a
 * source succession, a restart nor a restored source. Moving to a qualified successor is not a
 * resumption: the entry was not suspended (SUCCESSORS). A repair names the selection, base and
 * revision its offer was computed for; a stale one is refused. Entries suspended because the
 * setting was off get one bulk offer once it is on again; one explicit request requalifies them
 * all, resumes those that pass and re-suspends the rest with their current cause. A repair admits
 * a fresh activation: the page's transient attachment state (confirmation) starts over, native
 * state is untouched.
 *
 * UNSAVED ENTRIES. An entry whose program is a live ephemeral one
 * is held only here: the facts never name it, so a restart rebuilds the selection without it. It is
 * project-scoped and reaches every viewer like any other entry. `programEnded` removes it by the
 * same detach succession as expiry; `programSaved`, called once the save's pointer committed and
 * the program's store is the durable one, marks it durable and writes the facts. Revision and
 * selection are unchanged by a save, since persistence is not selection identity.
 *
 * FIRST RENDER `[HUMAN]` 2026-10-15. Requalification runs only when a page asks for the selection of
 * the current accepted base (`check`, from the gateway's snapshot) or when a request acts on an
 * entry; never at acceptance or startup, and source delivery never waits for it. The opening
 * (`open`) and a request's move to the current base only read the durable facts: every entry that
 * is not suspended stays `unchecked` (in the selection's history, not running) until a check. A
 * request requalifies only its own program.
 *
 * Host incarnation: a fresh UUID per coordinator (one per runtime start).
 *
 * SERVING. The coordinator sits with authoring. Serving holds only what `post` sends it at
 * creation (`opening`), at each succession, at the hooks-off opening and at close: whole states,
 * never deltas, so a later post replaces an earlier one. A page's check of its release's base (`checkAt`) is a request; its
 * answer comes after the state it produced was posted.
 */

import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import type {
  AttachmentQualifiedContractV1,
  AttachmentRequalificationReasonV1,
  AttachmentSupportV1,
} from "@karst/client-compiler";
import { PROJECT_ATTACHMENTS_MAX_BYTES } from "@karst/browser-shell/project-browser-protocol";
import { RELAXED_PROFILE_ID } from "@karst/nf-core";
import {
  ATTACHMENT_HOOKS_SETTING,
  AttachmentSelectionErrorV1,
  attachmentCompositionWitnessV1,
  attachmentExecutionSelectionV1,
  type AttachmentEntryV1,
  type AttachmentExecutionSelectionId,
  type AttachmentExecutionSelectionV1,
  type AuthoredSiteRef,
} from "@karst/atlas";

import { canonicalJson, type JsonValue } from "./atomic-store.js";
import type {
  AttachmentDisconnectedReasonV1,
  AttachmentRebaseResultV1,
} from "./attachment-correspondence.js";
import {
  attachmentRequestRefusalV1,
  disconnectedRefusalV1,
  disconnectedSuspensionV1,
  requalificationDiagnosticV1,
  requalificationFaultDiagnosticV1,
  requalifyAttachmentContractV1,
} from "./attachment-qualification.js";
import {
  AdmittedAttachmentSelectionV1,
  admitAttachmentExecutionSelectionV1,
  attachmentHookAbiForAcceptedRevisionV1,
  attachmentSelectionBaseForAcceptedRevisionV1,
} from "./attachment-selection-admission.js";
import {
  AttachmentSelectionStoreError,
  type AttachmentSelectionFactV1,
  type AttachmentSelectionFactsStore,
  type AttachmentSuspensionFactV1,
} from "./attachment-selection-store.js";
import type { ProgramMaterialV1 } from "./program-assembly.js";
import type { ProgramId } from "@karst/authoring-surface/program-id";
import {
  PROGRAM_STORE_FORMAT,
  programCompatibilityId,
  ownProgramCompatibilityRecord,
  ownProgramDiagnostic,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramCompatibilityRecord,
  type ProgramDiagnostic,
  type ProgramRevisionId,
  type ProgramRevisionRecord,
  type ProgramVerdict,
  type ProjectInstanceId,
} from "./program-records.js";
import { pendingDiagnostic } from "./program-reconciler.js";
import { isSuccessorRequired, type ProgramService } from "./program-service.js";

const ATTACHMENT_ENTRY_SUSPENDED = "KST_ATTACHMENT_SUSPENDED" as const;
const ATTACHMENT_SETTING_SUSPENDED = "KST_ATTACHMENT_SUSPENDED_HOOKS_OFF" as const;
const ATTACHMENT_BASIS_DISCONNECTED = "KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED" as const;
export const ATTACHMENT_REQUALIFICATION_FAULT =
  "KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE" as const;
export const ATTACHMENT_REQUEST_REFUSED = "KST_ATTACHMENT_REQUEST_REFUSED" as const;

/**
 * A user-actionable suspension other than KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST's operation contract: KST_ATTACHMENT_SUSPENDED_HOOKS_OFF `setting-off`,
 * KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED `basis-disconnected`, KST_ATTACHMENT_SUSPENDED the rest.
 */
type AttachmentSuspensionReasonV1 =
  | "program-suspended"
  | "setting-off"
  | "program-missing"
  | "contract-refused"
  | "selection-too-large"
  | "basis-disconnected";
/** KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE: requalification could not be computed; the entry stops in host memory and is retried. */
type AttachmentFaultReasonV1 =
  | "basis-unavailable"
  | "support-unavailable"
  | "program-unavailable"
  | "requalification-fault"
  | "admission-fault"
  | "facts-unavailable";
/**
 * An attach, update, detach or repair request refused; the running selection is unchanged. KST_ATTACHMENT_REQUEST_REFUSED,
 * or KST_ATTACHMENT_REFUSED_HOOKS_OFF `hooks-off`, KST_ATTACHMENT_REQUEST_STALE `stale-selection` and `stale-revision`, KST_ATTACHMENT_OPERATIONS_INVALID `basis-disconnected`.
 */
type AttachmentRequestRefusalReasonV1 =
  | "not-ready"
  | "hooks-off"
  | "stale-selection"
  | "stale-revision"
  | "program-missing"
  | "not-attachment-program"
  | "already-attached"
  | "not-attached"
  | "invalid-expiry"
  | "repair-not-available"
  | "suspended-use-repair"
  | "selection-too-large"
  | "basis-disconnected"
  | "not-suspended"
  | "expired"
  | "still-suspended";

type Selector = AcceptedProjectRevisionSelectorV2;
type Revision = ProgramRevisionRecord<ProgramMaterialV1>;

/** Where an entry's program is held: the durable program store or a live ephemeral program's memory store. */
type AttachmentEntryPersistenceV1 = "durable" | "ephemeral";

export interface AttachmentHostEntryV1 {
  readonly programId: ProgramId;
  readonly revisionId: ProgramRevisionId;
  readonly status: "active" | "suspended";
  readonly persistence: AttachmentEntryPersistenceV1;
  readonly expiresAt: number | null;
  readonly suspension: AttachmentSuspensionFactV1 | null;
  /** The accepted base the entry last qualified at (active entries). */
  readonly qualifiedAt: Selector | null;
  /** Whether the entry is in the current selection (executes). */
  readonly running: boolean;
  /** Host memory only: not yet requalified at the current base; a page's check runs it (FIRST RENDER). */
  readonly unchecked: boolean;
  /**
   * Host memory only: why a durably active entry is not running (KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE, requalification could
   * not be computed). It is retried at the next succession and on a backoff, never written.
   */
  readonly unavailable: readonly ProgramDiagnostic[] | null;
}

interface AttachmentProgramVerdictV1 {
  readonly verdict: ProgramVerdict;
  readonly diagnostics: readonly ProgramDiagnostic[];
}

/**
 * The coordinator's state as serving holds it: data a message port can carry. `opening`: no
 * selection is built yet, so a page's check is pending. `hooks-off`: no selection ever, nothing
 * pending. `selection`: the current admitted selection (its scope names the host incarnation), and
 * whether every entry is checked at its base (FIRST RENDER). Serving attaches a selection only to a
 * release of exactly its base.
 */
export type AttachmentStateV1 =
  | { readonly kind: "opening" }
  | { readonly kind: "hooks-off" }
  | {
      readonly kind: "selection";
      readonly selection: AttachmentExecutionSelectionV1;
      readonly settled: boolean;
    };

export interface AttachmentCoordinatorPortsV1 {
  readonly projectInstanceId: ProjectInstanceId;
  /** Defaults to a fresh `globalThis.crypto.randomUUID()`. */
  readonly hostIncarnation?: string;
  readonly facts: AttachmentSelectionFactsStore;
  /**
   * `persistence` is read when an entry is attached or updated (before `open`), and again by
   * `programSaved`; `ended` names an ended ephemeral program a request found missing (KST_PROGRAM_ENDED).
   */
  readonly programs: Pick<ProgramService, "open" | "history" | "persistence" | "ended">;
  /**
   * A program's owner (`ProgramIds.ownerOf`), with auth enabled; throws while owners are unknown. A
   * user's program never enters the selection, which every page's release and snapshot name.
   */
  readonly programOwner?: (programId: ProgramId) => string | null;
  /**
   * The program verdict of exactly `revision` at exactly `accepted` (a settled record or a
   * preparation; the reconciler's `occurrenceVerdict`), or null when none can be computed.
   */
  verdict(input: {
    readonly programId: ProgramId;
    readonly revision: Revision;
    readonly accepted: AcceptedProjectRevisionV3;
  }): Promise<AttachmentProgramVerdictV1 | null>;
  /**
   * Resolves once the program's activation at `accepted` settled (its successor written, or not),
   * bounded; the reconciler's activating `eligibility`. Absent: only the retry backoff looks again.
   */
  successorSettled?(input: {
    readonly programId: ProgramId;
    readonly accepted: AcceptedProjectRevisionV3;
  }): Promise<unknown>;
  /** The base's attachment support, or undefined when this process holds none. */
  support(accepted: AcceptedProjectRevisionV3): AttachmentSupportV1 | undefined;
  /** Site pairing from one base to a later one for exactly `refs` (`createAttachmentSiteRebaserV1`). */
  rebase(request: {
    readonly from: AcceptedProjectRevisionV3;
    readonly to: AcceptedProjectRevisionV3;
    readonly refs: readonly AuthoredSiteRef[];
  }): Promise<AttachmentRebaseResultV1>;
  /** The accepted record of a selector (a last-qualified base or `admittedAgainst`), or null. */
  loadAccepted(selector: Selector): Promise<AcceptedProjectRevisionV3 | null>;
  /** The current accepted revision; requests and `check` move the selection to it. */
  currentAccepted(): AcceptedProjectRevisionV3 | null;
  /**
   * Receives the state at creation, after each admitted succession and at the hooks-off opening,
   * and null at close (no coordinator runs). Never called after close; a failure is ignored.
   */
  post?(state: AttachmentStateV1 | null): void;
  readonly clock?: {
    now(): number;
    setTimeout(callback: () => void, delayMs: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

export type AttachmentSuccessionResultV1 =
  | { readonly kind: "admitted" | "unchanged"; readonly selection: AdmittedAttachmentSelectionV1 }
  /**
   * An attach or update formed against a selection a source edit overtook, whose contract does
   * not requalify at the new base: the entry is recorded durably suspended, as the source
   * succession would have suspended it, and the selection is unchanged.
   */
  | {
      readonly kind: "suspended";
      readonly selection: AdmittedAttachmentSelectionV1;
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly ProgramDiagnostic[] };

interface AttachmentRequestV1 {
  readonly programId: ProgramId;
  /** The selection the request was formed against. */
  readonly expectedSelectionId: AttachmentExecutionSelectionId;
  /** The program head the caller expects to attach; omitted takes the current head. */
  readonly expectedRevisionId?: ProgramRevisionId;
  /** Optional absolute host-clock expiry (epoch ms). */
  readonly expiresAt?: number | null;
}

/** An explicit repair of one suspended entry, formed from its `AttachmentRepairOfferV1`. */
interface AttachmentRepairRequestV1 {
  readonly programId: ProgramId;
  /** The offer's selection: it must still be current, or name the same base and entry state. */
  readonly expectedSelectionId: AttachmentExecutionSelectionId;
  /** The suspended entry's revision, as the offer named it. */
  readonly expectedRevisionId: ProgramRevisionId;
  /**
   * The revision to resume with: omitted (or the expected one) requalifies the suspended revision;
   * otherwise it must be the program's saved head, typically one whose operations were
   * re-declared against the offer's roster.
   */
  readonly revisionId?: ProgramRevisionId;
}

/**
 * What an explicit repair of one suspended entry may do, computed for one selection.
 * The repair requalifies at `base`; it never picks a rebase candidate or changes a contract itself.
 */
export interface AttachmentRepairOfferV1 {
  readonly programId: ProgramId;
  readonly expectedSelectionId: AttachmentExecutionSelectionId;
  /** The suspended entry's revision. */
  readonly expectedRevisionId: ProgramRevisionId;
  /** The accepted base a repair qualifies at; re-declared operations name its `rosterId`. */
  readonly base: Selector & { readonly rosterId: string };
  /** Where the entry was suspended and why (the durable suspension). */
  readonly suspendedAt: Selector;
  readonly cause: readonly ProgramDiagnostic[];
  /**
   * `requalify`: nothing in the program is at fault (the setting was off, an admission conflict
   * or the size bound); the same revision may resume. `revise`: its contract or program revision
   * fails; save a revision that re-declares its operations against `base.rosterId` (or restore the
   * source) and repair with it.
   */
  readonly remedy: "requalify" | "revise";
  /** The program's saved head when it is another attachment revision a repair may move to. */
  readonly headRevisionId: ProgramRevisionId | null;
  /**
   * Exact anchors and bindings that failed (KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST reasons): the anchor or binding site, the
   * anchor's new site when its operation lost support, and kind or binder-position changes. Empty
   * when the cause names none.
   */
  readonly changes: readonly AttachmentRequalificationReasonV1[];
}

/** One request for every entry the setting suspended, offered while the setting is on. */
interface AttachmentBulkRepairOfferV1 {
  readonly expectedSelectionId: AttachmentExecutionSelectionId;
  readonly base: Selector & { readonly rosterId: string };
  readonly programIds: readonly ProgramId[];
}

export interface AttachmentRepairOffersV1 {
  /** The selection the offers were computed for; null before the opening or with hooks off. */
  readonly selectionId: AttachmentExecutionSelectionId | null;
  readonly entries: readonly AttachmentRepairOfferV1[];
  readonly bulk: AttachmentBulkRepairOfferV1 | null;
}

type AttachmentBulkRepairResultV1 =
  | {
      readonly kind: "admitted";
      readonly selection: AdmittedAttachmentSelectionV1;
      readonly resumed: readonly ProgramId[];
      /** Still failing: durably re-suspended with the current cause, which their offers now name. */
      readonly suspended: readonly {
        readonly programId: ProgramId;
        readonly diagnostics: readonly ProgramDiagnostic[];
      }[];
      /** Could not be computed (KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE): left suspended as before. */
      readonly unavailable: readonly {
        readonly programId: ProgramId;
        readonly diagnostics: readonly ProgramDiagnostic[];
      }[];
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly ProgramDiagnostic[] };

export interface AttachmentCoordinatorV1 {
  /** The host's current admitted selection; null before the opening succession or with hooks off. */
  current(): AdmittedAttachmentSelectionV1 | null;
  /** Host-memory entries, including persistence; for inspection. */
  entries(): readonly AttachmentHostEntryV1[];
  /** Coded faults recorded outside a request (an unreadable facts record, an unsettled write). */
  diagnostics(): readonly ProgramDiagnostic[];
  /**
   * The successor for one accepted revision, rebased onto the current selection, with every entry
   * requalified there. Never rejects; null with hooks off or while the opening cannot be built (it
   * is retried). Without a prior `open`, the first call is the opening.
   */
  forAccepted(accepted: AcceptedProjectRevisionV3): Promise<AdmittedAttachmentSelectionV1 | null>;
  /**
   * `forAccepted` of the current accepted revision: the product agent asked (FIRST RENDER). With
   * `programId`, only that program is requalified; the others stay as they are.
   */
  check(programId?: string): Promise<AdmittedAttachmentSelectionV1 | null>;
  /**
   * `forAccepted` of `base`, the release a page asked about (FIRST RENDER): serving's request.
   * Never rejects; a state it changes is posted before it resolves.
   */
  checkAt(base: Selector): Promise<AdmittedAttachmentSelectionV1 | null>;
  /**
   * The opening from durable facts at `accepted`, requalifying nothing: entries not suspended are
   * `unchecked`. Never rejects; a failure is retried like a failed opening.
   */
  open(accepted: AcceptedProjectRevisionV3): Promise<AdmittedAttachmentSelectionV1 | null>;
  attach(request: AttachmentRequestV1): Promise<AttachmentSuccessionResultV1>;
  /** Move an active entry to the program's current head. */
  update(request: AttachmentRequestV1): Promise<AttachmentSuccessionResultV1>;
  /** Idempotent: an absent program answers `unchanged`. */
  detach(
    request: Pick<AttachmentRequestV1, "programId" | "expectedSelectionId">,
  ): Promise<AttachmentSuccessionResultV1>;
  /**
   * Explicit repair of one suspended entry: requalify at the current base and admit it. Refused
   * on a stale offer (KST_ATTACHMENT_REQUEST_STALE), hooks off (KST_ATTACHMENT_REFUSED_HOOKS_OFF), an active or expired entry, or a requalification
   * that still fails (KST_ATTACHMENT_REQUEST_REFUSED; `still-suspended`, followed by the failures); nothing changes then.
   */
  repair(request: AttachmentRepairRequestV1): Promise<AttachmentSuccessionResultV1>;
  /** The current selection's repair offers; read-only. */
  repairOffers(): Promise<AttachmentRepairOffersV1>;
  /** Apply the bulk offer: requalify every entry the setting suspended, as one succession. */
  repairSettingSuspensions(request: {
    readonly expectedSelectionId: AttachmentExecutionSelectionId;
  }): Promise<AttachmentBulkRepairResultV1>;
  /**
   * An ephemeral program ended: detach its entry as expiry does, as one
   * succession. Rejects only when that succession cannot be admitted.
   */
  programEnded(programId: ProgramId): Promise<void>;
  /**
   * An ephemeral program was saved and is now held by the durable store: its
   * entry becomes durable and the facts are written. No new selection; a failed write is recorded
   * and retried on the backoff (or rewritten by an earlier succession).
   */
  programSaved(programId: ProgramId): Promise<void>;
  /** Resolves when the sequence has drained. */
  idle(): Promise<void>;
  close(): void;
}

// ---------------------------------------------------------------------------------------------
// Diagnostics

const MAX_REASONS = 32;
/** `setTimeout` holds a signed 32-bit delay; a later expiry re-arms on wake. */
const MAX_TIMER_MS = 2 ** 31 - 1;

function suspensionDiagnostic(
  reason: AttachmentSuspensionReasonV1,
  programId: string,
  detail?: string,
): ProgramDiagnostic {
  const code = reason === "setting-off" ? ATTACHMENT_SETTING_SUSPENDED : ATTACHMENT_ENTRY_SUSPENDED;
  return ownProgramDiagnostic({
    code,
    fault: "user",
    message: `${code} attached program ${programId} suspended (${reason})${detail === undefined ? "" : `: ${detail.slice(0, 512)}`}`,
    repair: {
      id: reason === "setting-off" ? "enable-attachment-hooks" : "repair-attached-program",
      params:
        reason === "setting-off"
          ? { reason, programId, setting: ATTACHMENT_HOOKS_SETTING }
          : { reason, programId },
    },
  });
}

const faultDiagnostic = (
  reason: AttachmentFaultReasonV1,
  programId: string | null,
  detail?: string,
): ProgramDiagnostic => requalificationFaultDiagnosticV1(reason, programId, detail);

function refused(diagnostics: readonly ProgramDiagnostic[]): {
  readonly kind: "refused";
  readonly diagnostics: readonly ProgramDiagnostic[];
} {
  return Object.freeze({ kind: "refused" as const, diagnostics: Object.freeze([...diagnostics]) });
}

function refusal(
  reason: AttachmentRequestRefusalReasonV1,
  programId: string | null,
  detail?: string,
): AttachmentSuccessionResultV1 & { readonly kind: "refused" } {
  const extra: { readonly [key: string]: JsonValue } =
    reason === "hooks-off" ? { setting: ATTACHMENT_HOOKS_SETTING } : {};
  return Object.freeze({
    kind: "refused" as const,
    diagnostics: Object.freeze([attachmentRequestRefusalV1(reason, programId, extra, detail)]),
  });
}

function storeDiagnostic(error: unknown): ProgramDiagnostic {
  if (error instanceof AttachmentSelectionStoreError) {
    return ownProgramDiagnostic(JSON.parse(JSON.stringify(error.diagnostic)) as ProgramDiagnostic);
  }
  return faultDiagnostic("facts-unavailable", null, errorDetail(error));
}

function codedDiagnostic(error: AttachmentSelectionErrorV1): ProgramDiagnostic {
  return ownProgramDiagnostic({
    code: error.code,
    fault: error.fault,
    message: error.message,
    repair: {
      id: error.repair.id,
      params: JSON.parse(JSON.stringify(error.params)) as { readonly [key: string]: JsonValue },
    },
  });
}

/**
 * The program whose own operation contract the composition refused: KST_ATTACHMENT_HANDLER_CONFLICT blames the later
 * replacement of a handler slot, KST_ATTACHMENT_OPERATION_UNSUPPORTED an operation V1 does not support. Null for every other
 * refusal: those judge evidence the coordinator built (base, hook ABI, profile, compatibility
 * record, predecessor, epoch) and are host faults.
 */
function programRefusal(error: unknown): string | null {
  if (!(error instanceof AttachmentSelectionErrorV1)) return null;
  if (error.code === "KST_ATTACHMENT_HANDLER_CONFLICT")
    return (error.params as { readonly second: { readonly programId: string } }).second.programId;
  if (error.code === "KST_ATTACHMENT_OPERATION_UNSUPPORTED")
    return (error.params as { readonly programId: string }).programId;
  return null;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------------------------
// Entries

/** Where an entry last qualified; `accepted` is resolved lazily from durable facts. */
interface Qualified {
  readonly basis: Selector;
  readonly accepted: AcceptedProjectRevisionV3 | null;
  readonly contract: AttachmentQualifiedContractV1;
}

interface Entry {
  readonly programId: ProgramId;
  readonly revisionId: ProgramRevisionId;
  readonly status: "active" | "suspended";
  readonly persistence: AttachmentEntryPersistenceV1;
  readonly expiresAt: number | null;
  readonly suspension: AttachmentSuspensionFactV1 | null;
  /** Null only when the program store could not be read: the fact is kept, nothing runs. */
  readonly revision: Revision | null;
  /** Present exactly when active. */
  readonly qualified: Qualified | null;
  /** Present exactly when running at the current base. */
  readonly compatibility: ProgramCompatibilityRecord | null;
  readonly unavailable: readonly ProgramDiagnostic[] | null;
  /** Not requalified at the current base yet (FIRST RENDER); never running. */
  readonly unchecked: boolean;
}

interface BaseState {
  readonly accepted: AcceptedProjectRevisionV3;
  readonly selection: AdmittedAttachmentSelectionV1;
  readonly entries: ReadonlyMap<ProgramId, Entry>;
}

type Outcome =
  | {
      readonly kind: "active";
      readonly qualified: Qualified;
      readonly compatibility: ProgramCompatibilityRecord;
    }
  /** A real incompatibility (KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST, KST_ATTACHMENT_SUSPENDED): durable. */
  | { readonly kind: "suspended"; readonly diagnostics: readonly ProgramDiagnostic[] }
  /** No walkable history reaches the base: durable KST_ATTACHMENT_SUSPENDED_HISTORY_DISCONNECTED for an entry, KST_ATTACHMENT_OPERATIONS_INVALID for a request. */
  | {
      readonly kind: "disconnected";
      readonly reason: AttachmentDisconnectedReasonV1;
      readonly to: AcceptedProjectRevisionV3;
    }
  /** Could not be computed (KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE): host memory only, retried. */
  | { readonly kind: "unavailable"; readonly diagnostics: readonly ProgramDiagnostic[] }
  /** Runs only as the program's qualified successor (KST_PROGRAM_ACTIVATION_NOT_READY `successor-pending`): host memory, moved when written. */
  | { readonly kind: "successor"; readonly diagnostics: readonly ProgramDiagnostic[] };

const RETAINED_BASES = 16;
const RETAINED_SELECTIONS = 32;
const RETRY_FIRST_MS = 2_000;
const RETRY_CAP_MS = 60_000;

function selectorOf(accepted: Selector): Selector {
  return Object.freeze({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
}

function sameSelector(left: Selector, right: Selector): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId
  );
}

function interpreterOf(material: ProgramMaterialV1): "relaxed" | "strict" {
  return (material.programProfile ?? material.admissionConfiguration.interpreterProfile) ===
    "strict"
    ? "strict"
    : "relaxed";
}

function fact(entry: Entry): AttachmentSelectionFactV1 {
  return Object.freeze({
    programId: entry.programId,
    revisionId: entry.revisionId,
    status: entry.status,
    qualified:
      entry.qualified === null
        ? null
        : Object.freeze({ basis: entry.qualified.basis, contract: entry.qualified.contract }),
    expiresAt: entry.expiresAt,
    suspension: entry.suspension,
  });
}

function factsJson(entries: Iterable<Entry>): string {
  return canonicalJson(
    [...entries]
      .filter((entry) => entry.persistence === "durable")
      .map(fact)
      .sort((left, right) =>
        left.programId < right.programId ? -1 : left.programId > right.programId ? 1 : 0,
      ) as unknown as JsonValue,
  );
}

function running(entry: Entry): boolean {
  return entry.compatibility !== null;
}

/** The state of one program a request's expected selection must still name. */
function signature(entry: Entry | undefined): string | undefined {
  return entry === undefined
    ? undefined
    : `${entry.revisionId}\0${entry.status}\0${entry.suspension === null ? "" : canonicalJson(entry.suspension as unknown as JsonValue)}`;
}

function suspensionReason(diagnostic: ProgramDiagnostic): unknown {
  return diagnostic.repair.params?.reason;
}

/** The setting suspended it: the bulk repair applies. */
function settingSuspended(entry: Entry): boolean {
  return (
    entry.status === "suspended" &&
    entry.suspension!.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === ATTACHMENT_SETTING_SUSPENDED &&
        suspensionReason(diagnostic) === "setting-off",
    )
  );
}

/** Causes that only a new revision (or restored source) clears; anything else may requalify as is. */
function revisionAtFault(diagnostic: ProgramDiagnostic): boolean {
  if (
    diagnostic.code === "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST" ||
    diagnostic.code === ATTACHMENT_BASIS_DISCONNECTED
  )
    return true;
  const reason = suspensionReason(diagnostic);
  return (
    diagnostic.code === ATTACHMENT_ENTRY_SUSPENDED &&
    (reason === "program-suspended" || reason === "contract-refused")
  );
}

/**
 * Whether a succession requalifies `programId`: every program (`true`), none (`false`, a request
 * moving to the current base), or the one a check names (FIRST RENDER).
 */
type Check = boolean | string;
const checks = (check: Check, programId: string): boolean => check === true || check === programId;

/** Carried to a new base without requalifying it: not running until a check (FIRST RENDER). */
function unchecked(entry: Entry): Entry {
  return Object.freeze({ ...entry, compatibility: null, unavailable: null, unchecked: true });
}

function suspend(
  entry: Entry,
  diagnostics: readonly ProgramDiagnostic[],
  accepted: Selector,
): Entry {
  return Object.freeze({
    ...entry,
    status: "suspended" as const,
    qualified: null,
    compatibility: null,
    unavailable: null,
    unchecked: false,
    suspension: Object.freeze({
      diagnostics: Object.freeze(diagnostics.slice(0, MAX_REASONS)),
      basis: selectorOf(accepted),
    }),
  });
}

function withOutcome(entry: Entry, outcome: Outcome, accepted: Selector): Entry {
  if (outcome.kind === "suspended") return suspend(entry, outcome.diagnostics, accepted);
  if (outcome.kind === "disconnected")
    return suspend(
      entry,
      [disconnectedSuspensionV1(entry.programId, outcome.to, outcome.reason)],
      accepted,
    );
  if (outcome.kind === "unavailable" || outcome.kind === "successor") {
    return Object.freeze({
      ...entry,
      compatibility: null,
      unavailable: outcome.diagnostics,
      unchecked: false,
    });
  }
  return Object.freeze({
    ...entry,
    qualified: outcome.qualified,
    compatibility: outcome.compatibility,
    unavailable: null,
    unchecked: false,
  });
}

export function createAttachmentCoordinatorV1(
  ports: AttachmentCoordinatorPortsV1,
): AttachmentCoordinatorV1 {
  const hostIncarnation = ports.hostIncarnation ?? globalThis.crypto.randomUUID();
  const clock = ports.clock ?? {
    now: Date.now,
    setTimeout: (callback: () => void, delayMs: number) => {
      const handle = setTimeout(callback, delayMs);
      (handle as { unref?: () => void }).unref?.();
      return handle;
    },
    clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  let tail: Promise<unknown> = Promise.resolve();
  let state: BaseState | null = null;
  let closed = false;
  /** The opening found `execution.attachmentHooks` off; the setting changes only at restart. */
  let hooksOff = false;
  let factsRow: number | null | undefined;
  /** Canonical durable facts as last read or written; undefined after a failure (rewrite next). */
  let factsWritten: string | undefined;
  const faults: ProgramDiagnostic[] = [];
  const byAccepted = new Map<string, Promise<AdmittedAttachmentSelectionV1 | null>>();
  /** Running entries per base, so a rollback to a retained base reuses that base's exact contract. */
  const bases = new Map<
    string,
    ReadonlyMap<
      string,
      {
        readonly revisionId: string;
        readonly qualified: Qualified;
        readonly compatibility: ProgramCompatibilityRecord;
      }
    >
  >();
  /** Base and entry state per recent selection id, for expected-selection checks. */
  const recentSelections = new Map<
    string,
    { readonly base: string; readonly entries: ReadonlyMap<string, string> }
  >();
  let expiryTimer: unknown;
  let retryTimer: unknown;
  let retryDelayMs = RETRY_FIRST_MS;
  /** The newest accepted revision whose opening failed; retried on the backoff. */
  let pendingOpening: AcceptedProjectRevisionV3 | null = null;

  const sequence = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = tail.then(operation, operation);
    tail = run.catch(() => undefined);
    return run;
  };

  const record = (diagnostic: ProgramDiagnostic): void => {
    faults.push(diagnostic);
    while (faults.length > 32) faults.shift();
  };

  // ---- verdicts ----

  /** Programs whose successor at a base is awaited; one wait each. */
  const awaitingSuccessors = new Set<string>();
  /**
   * Once the program's activation at `accepted` settled, look again at its pending entry, but only
   * on progress: a successor of `revision` now heads the program. Otherwise the entry stays pending
   * and the backoff retry, or the next succession, judges it again; a settlement that answers at
   * once (the reconciler is at another occurrence) never loops back into a verdict.
   */
  function awaitSuccessor(
    programId: ProgramId,
    revision: Revision,
    accepted: AcceptedProjectRevisionV3,
  ): void {
    const key = `${programId}\0${accepted.acceptedRecordId}`;
    if (ports.successorSettled === undefined || awaitingSuccessors.has(key)) return;
    awaitingSuccessors.add(key);
    void (async () => {
      await ports.successorSettled!({ programId, accepted }).catch(() => undefined);
      awaitingSuccessors.delete(key);
      if (closed || (await successorOf(programId, revision).catch(() => null)) === null) return;
      await sequence(retryUnavailable);
    })().catch((error: unknown) =>
      record(faultDiagnostic("requalification-fault", programId, errorDetail(error))),
    );
  }

  /**
   * Whether `successor` (requalification wrote it at its `admittedAgainst`) can run at `base`: its
   * occurrence is `base` or behind it. One written at a later occurrence than this coordinator has
   * delivered is followed at that occurrence's succession; walking its contract back to `base`
   * would only disconnect.
   */
  async function followableAt(
    successor: Revision,
    base: AcceptedProjectRevisionV3,
  ): Promise<boolean> {
    if (sameSelector(successor.admittedAgainst, base)) return true;
    const at = await ports.loadAccepted(successor.admittedAgainst);
    if (at === null) return true;
    // `base` an ancestor of the successor's occurrence means that occurrence is later.
    const later = await ports.rebase({ from: base, to: at, refs: [] });
    return later.kind !== "paired";
  }

  /**
   * The program's head when every revision from it back to `revision` was written by program
   * requalification (`origin`), else null: an author's save is never followed.
   */
  async function successorOf(programId: ProgramId, revision: Revision): Promise<Revision | null> {
    const chain = await ports.programs.history(programId);
    const head = chain?.[0];
    if (head === undefined || head.revisionId === revision.revisionId) return null;
    const byId = new Map(chain!.map((item) => [item.revisionId, item] as const));
    for (
      let at: Revision | undefined = head;
      at !== undefined;
      at = at.baseRevisionId === null ? undefined : byId.get(at.baseRevisionId)
    ) {
      if (at.revisionId === revision.revisionId) return head;
      if (at.origin !== "requalification") return null;
    }
    return null;
  }

  /**
   * Whether a requalification successor of `revision` can still be written: it is the head (its
   * activation writes one) or the head is already one. Behind an author's save none can come; the
   * entry is then suspended (`program-suspended`, KST_PROGRAM_SUCCESSOR_REQUIRED following), and its repair moves it to the
   * saved head.
   */
  async function successorCanCome(programId: ProgramId, revision: Revision): Promise<boolean> {
    const program = await ports.programs.open(programId);
    if (program === null) return false;
    return (
      program.head.revisionId === revision.revisionId ||
      (await successorOf(programId, revision)) !== null
    );
  }

  /** The in-memory compatibility record admission consumes. */
  async function programForm(
    programId: string,
    revision: Revision,
    accepted: AcceptedProjectRevisionV3,
  ): Promise<ProgramCompatibilityRecord | Outcome> {
    const verdict = await ports.verdict({ programId, revision, accepted });
    if (verdict === null)
      return {
        kind: "unavailable",
        diagnostics: Object.freeze([faultDiagnostic("program-unavailable", programId)]),
      };
    const selector = selectorOf(accepted);
    const compatibility = ownProgramCompatibilityRecord({
      format: PROGRAM_STORE_FORMAT,
      recordKind: "program-compatibility",
      compatibilityId: programCompatibilityId(revision.revisionId, selector),
      programId,
      projectId: ports.projectInstanceId,
      revisionId: revision.revisionId,
      selector,
      verdict: verdict.verdict,
      diagnostics: verdict.diagnostics,
    });
    if (
      compatibility.verdict !== "qualified" &&
      isSuccessorRequired(compatibility.diagnostics) &&
      (await successorCanCome(programId as ProgramId, revision))
    ) {
      awaitSuccessor(programId as ProgramId, revision, accepted);
      return {
        kind: "successor",
        diagnostics: Object.freeze([
          pendingDiagnostic("successor-pending", programId as ProgramId, selector),
        ]),
      };
    }
    if (compatibility.verdict !== "qualified") {
      return {
        kind: "suspended",
        diagnostics: Object.freeze([
          suspensionDiagnostic("program-suspended", programId),
          ...compatibility.diagnostics.slice(0, MAX_REASONS - 1),
        ]),
      };
    }
    return compatibility;
  }

  /**
   * Both verdicts for one entry at `accepted`, requalifying forward from `qualified` (its last
   * qualified contract) or, without one, from the revision's recorded contract at its
   * `admittedAgainst` base. Never throws.
   */
  async function qualify(
    programId: string,
    revision: Revision,
    qualified: Qualified | null,
    accepted: AcceptedProjectRevisionV3,
  ): Promise<Outcome> {
    try {
      if (interpreterOf(revision.material) === "strict") {
        // Strict client execution has no admitted program host profile.
        return {
          kind: "suspended",
          diagnostics: Object.freeze([
            suspensionDiagnostic(
              "contract-refused",
              programId,
              "strict client attachment has no admitted host profile",
            ),
          ]),
        };
      }
      // Start at the last-qualified contract; when that base is gone or its walk does not reach
      // `accepted`, fall back to the revision's recorded contract at `admittedAgainst`.
      const recorded = revision.material.attachment?.contract;
      const starts: Qualified[] = [
        ...(qualified === null ? [] : [qualified]),
        ...(recorded === undefined ||
        (qualified !== null && sameSelector(qualified.basis, revision.admittedAgainst))
          ? []
          : [{ basis: revision.admittedAgainst, accepted: null, contract: recorded }]),
      ];
      if (starts.length === 0) {
        return {
          kind: "suspended",
          diagnostics: Object.freeze([
            suspensionDiagnostic(
              "contract-refused",
              programId,
              "the revision records no attachment contract",
            ),
          ]),
        };
      }
      let failure: Outcome | null = null;
      let forward: Extract<
        Awaited<ReturnType<typeof requalifyAttachmentContractV1>>,
        { kind: "requalified" | "suspended" }
      > | null = null;
      for (const start of starts) {
        const from = start.accepted ?? (await ports.loadAccepted(start.basis));
        if (from === null) {
          failure ??= {
            kind: "unavailable",
            diagnostics: Object.freeze([faultDiagnostic("basis-unavailable", programId)]),
          };
          continue;
        }
        const result = await requalifyAttachmentContractV1(ports, {
          programId,
          contract: start.contract,
          from,
          to: accepted,
        });
        if (result.kind === "requalified" || result.kind === "suspended") {
          forward = result;
          break;
        }
        // A transient failure outranks a disconnection: retrying may still connect.
        const outcome: Outcome =
          result.kind === "unavailable"
            ? {
                kind: "unavailable",
                diagnostics: Object.freeze([faultDiagnostic(result.reason, programId)]),
              }
            : { kind: "disconnected", reason: result.reason, to: accepted };
        if (failure === null || (failure.kind === "disconnected" && outcome.kind === "unavailable"))
          failure = outcome;
      }
      if (forward === null) return failure!;
      if (forward.kind === "suspended")
        return {
          kind: "suspended",
          diagnostics: Object.freeze([requalificationDiagnosticV1(programId, forward.reasons)]),
        };
      const program = await programForm(programId, revision, accepted);
      if ("kind" in program) return program as Outcome;
      return {
        kind: "active",
        compatibility: program as ProgramCompatibilityRecord,
        qualified: Object.freeze({
          basis: selectorOf(accepted),
          accepted,
          contract: forward.contract,
        }),
      };
    } catch (error) {
      return {
        kind: "unavailable",
        diagnostics: Object.freeze([
          faultDiagnostic("requalification-fault", programId, errorDetail(error)),
        ]),
      };
    }
  }

  // ---- composition and admission ----

  function entryRow(entry: Entry): AttachmentEntryV1 {
    return {
      programId: entry.programId,
      revisionId: entry.revisionId,
      compatibilityId: entry.compatibility!.compatibilityId,
      profile: { interpreter: "relaxed", hostProfileId: RELAXED_PROFILE_ID },
      host: entry.qualified!.contract.host,
      operations: entry.qualified!.contract.operations,
    };
  }

  /** Bytes the selection takes on a release event or snapshot. */
  function deliveredBytes(selection: AdmittedAttachmentSelectionV1): number {
    return Buffer.byteLength(JSON.stringify({ hostIncarnation, selection: selection.selection }));
  }

  /**
   * Admit the successor of the current selection for `entries` at `accepted`. Throws the coded
   * admission or composition refusal; nothing changes until the caller commits the result.
   */
  function admit(
    accepted: AcceptedProjectRevisionV3,
    entries: ReadonlyMap<string, Entry>,
  ): AdmittedAttachmentSelectionV1 {
    const current = state?.selection ?? null;
    const active = [...entries.values()].filter(running);
    const composition = attachmentCompositionWitnessV1({
      revision: 1,
      base: attachmentSelectionBaseForAcceptedRevisionV1(accepted),
      hookAbi: attachmentHookAbiForAcceptedRevisionV1(accepted),
      entries: active.map(entryRow),
    });
    const candidate: AttachmentExecutionSelectionV1 = attachmentExecutionSelectionV1({
      scope: {
        projectInstanceId: ports.projectInstanceId,
        scope: "project",
        hostIncarnation,
        epoch: current === null ? 0 : current.selection.scope.epoch + 1,
        predecessorId: current?.selection.selectionId ?? null,
      },
      composition,
    });
    return admitAttachmentExecutionSelectionV1(
      candidate,
      {
        projectInstanceId: ports.projectInstanceId,
        hostIncarnation,
        accepted,
        compatibility: active.map((entry) => entry.compatibility!),
      },
      current,
    );
  }

  /**
   * Admit a succession. An entry whose own operation contract the composition refuses (a handler
   * conflict, an unsupported operation) or that pushes the selection over its delivery bound is
   * suspended durably. Any other refusal is the host's (uncoded, or a coded refusal of state the
   * coordinator built itself): every running entry stops in host memory (KST_ATTACHMENT_REQUALIFICATION_UNAVAILABLE
   * `admission-fault`) and is retried on the backoff. Mutates `entries`; throws only when nothing
   * runs and admission still refuses.
   */
  function admitSuspending(
    accepted: AcceptedProjectRevisionV3,
    entries: Map<string, Entry>,
  ): AdmittedAttachmentSelectionV1 {
    for (;;) {
      let selection: AdmittedAttachmentSelectionV1;
      try {
        selection = admit(accepted, entries);
      } catch (error) {
        const runningIds = [...entries.values()].filter(running).map((entry) => entry.programId);
        if (runningIds.length === 0) throw error;
        const blamed = programRefusal(error);
        if (blamed !== null && runningIds.includes(blamed)) {
          entries.set(
            blamed,
            suspend(
              entries.get(blamed)!,
              [codedDiagnostic(error as AttachmentSelectionErrorV1)],
              accepted,
            ),
          );
          continue;
        }
        for (const programId of runningIds) {
          entries.set(
            programId,
            withOutcome(
              entries.get(programId)!,
              {
                kind: "unavailable",
                diagnostics: Object.freeze([
                  faultDiagnostic("admission-fault", programId, errorDetail(error)),
                ]),
              },
              accepted,
            ),
          );
        }
        continue;
      }
      if (deliveredBytes(selection) <= PROJECT_ATTACHMENTS_MAX_BYTES) return selection;
      const victim = [...entries.values()]
        .filter(running)
        .map((entry) => entry.programId)
        .sort()
        .at(-1)!;
      entries.set(
        victim,
        suspend(
          entries.get(victim)!,
          [suspensionDiagnostic("selection-too-large", victim)],
          accepted,
        ),
      );
    }
  }

  function send(posted: AttachmentStateV1 | null): void {
    if (closed) return;
    try {
      ports.post?.(posted === null ? null : Object.freeze(posted));
    } catch {
      /* observation never changes the succession */
    }
  }

  /** Serving's copy of the state; posted whole, so a later post replaces an earlier one. */
  function publish(): void {
    send(
      hooksOff
        ? { kind: "hooks-off" }
        : state === null
          ? { kind: "opening" }
          : {
              kind: "selection",
              selection: state.selection.selection,
              settled: !uncheckedIn(state.entries, true),
            },
    );
  }

  function commit(next: BaseState): AdmittedAttachmentSelectionV1 {
    state = next;
    const forms = new Map<
      string,
      {
        readonly revisionId: string;
        readonly qualified: Qualified;
        readonly compatibility: ProgramCompatibilityRecord;
      }
    >();
    for (const entry of next.entries.values()) {
      if (running(entry))
        forms.set(entry.programId, {
          revisionId: entry.revisionId,
          qualified: entry.qualified!,
          compatibility: entry.compatibility!,
        });
    }
    bases.delete(next.accepted.acceptedRecordId);
    bases.set(next.accepted.acceptedRecordId, forms);
    while (bases.size > RETAINED_BASES) bases.delete(bases.keys().next().value!);
    recentSelections.set(next.selection.selection.selectionId, {
      base: next.accepted.acceptedRecordId,
      entries: new Map(
        [...next.entries.values()].map((entry) => [entry.programId, signature(entry)!]),
      ),
    });
    while (recentSelections.size > RETAINED_SELECTIONS)
      recentSelections.delete(recentSelections.keys().next().value!);
    scheduleExpiry();
    scheduleRetry();
    publish();
    return next.selection;
  }

  // ---- durable facts ----

  async function readFacts(): Promise<readonly AttachmentSelectionFactV1[]> {
    const current = await ports.facts.read();
    factsRow = current?.rowRevision ?? null;
    const entries = current?.entries ?? [];
    factsWritten = canonicalJson(entries as unknown as JsonValue);
    return entries;
  }

  /** Write the durable entries when they differ from the record; throws KST_ATTACHMENT_FACTS_WRITE_UNSETTLED or KST_ATTACHMENT_FACTS_STORE_FAILED when unsettled. */
  async function writeFacts(entries: ReadonlyMap<string, Entry>): Promise<void> {
    const wanted = factsJson(entries.values());
    if (factsRow === undefined) await readFacts();
    if (wanted === factsWritten) return;
    const durable = [...entries.values()]
      .filter((entry) => entry.persistence === "durable")
      .map(fact);
    try {
      factsRow = (await ports.facts.replace(factsRow!, durable)).rowRevision;
      factsWritten = wanted;
    } catch (error) {
      // Re-read before any retry; an unknown outcome is settled there.
      factsRow = undefined;
      factsWritten = undefined;
      throw error;
    }
  }

  /**
   * Write a request's entries. A write the store could not settle is re-read once here: durable
   * facts equal to the request admit it; otherwise the request is refused (KST_ATTACHMENT_FACTS_WRITE_UNSETTLED, KST_ATTACHMENT_FACTS_STORE_FAILED) and the next
   * succession rewrites host memory, which still holds the predecessor.
   */
  async function writeRequested(
    entries: ReadonlyMap<string, Entry>,
  ): Promise<AttachmentSuccessionResultV1 | null> {
    try {
      await writeFacts(entries);
      return null;
    } catch (error) {
      const refused = Object.freeze({
        kind: "refused" as const,
        diagnostics: Object.freeze([storeDiagnostic(error)]),
      });
      const reason =
        error instanceof AttachmentSelectionStoreError
          ? error.diagnostic.repair.params.reason
          : null;
      if (reason !== "unknown") return refused;
      try {
        await readFacts();
        if (factsWritten === factsJson(entries.values())) return null;
      } catch {
        /* still unsettled */
      }
      factsWritten = undefined;
      return refused;
    }
  }

  /** A source succession's facts: best effort, never blocking source; rewritten at the next one. */
  async function writeFactsBestEffort(entries: ReadonlyMap<string, Entry>): Promise<void> {
    try {
      await writeFacts(entries);
    } catch (error) {
      record(storeDiagnostic(error));
    }
  }

  // ---- timers ----

  function scheduleExpiry(): void {
    if (expiryTimer !== undefined) clock.clearTimeout(expiryTimer);
    expiryTimer = undefined;
    if (closed || state === null) return;
    const next = Math.min(
      ...[...state.entries.values()].flatMap((entry) =>
        entry.expiresAt === null ? [] : [entry.expiresAt],
      ),
    );
    if (!Number.isFinite(next)) return;
    expiryTimer = clock.setTimeout(
      () => {
        expiryTimer = undefined;
        void sequence(expire).catch((error: unknown) =>
          record(faultDiagnostic("requalification-fault", null, errorDetail(error))),
        );
      },
      Math.min(MAX_TIMER_MS, Math.max(0, next - clock.now())),
    );
  }

  function scheduleRetry(): void {
    if (retryTimer !== undefined) clock.clearTimeout(retryTimer);
    retryTimer = undefined;
    // Unwritten facts (a failed best-effort write) are retried too, so a saved entry or a detach
    // reaches the durable record without waiting for a succession that may not come before restart.
    const wanted =
      pendingOpening !== null ||
      (state !== null &&
        (factsWritten === undefined ||
          [...state.entries.values()].some((entry) => entry.unavailable !== null)));
    if (closed || !wanted) {
      retryDelayMs = RETRY_FIRST_MS;
      return;
    }
    const delayMs = retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 2, RETRY_CAP_MS);
    retryTimer = clock.setTimeout(() => {
      retryTimer = undefined;
      const opening = pendingOpening;
      if (opening !== null) {
        // A retried opening reads the facts only; a page's check requalifies (FIRST RENDER).
        void open(opening);
        return;
      }
      void sequence(retryUnavailable).catch((error: unknown) =>
        record(faultDiagnostic("requalification-fault", null, errorDetail(error))),
      );
    }, delayMs);
  }

  /** Detach every entry whose expiry passed, as one succession. */
  async function expire(): Promise<void> {
    if (closed || state === null) return;
    const now = clock.now();
    await removeEntries((entry) => entry.expiresAt !== null && entry.expiresAt <= now);
  }

  /**
   * Detach the entries `gone` selects without an expected selection (expiry, program end), as one
   * succession. They stop executing now; a failed facts write is rewritten at the next succession.
   */
  async function removeEntries(gone: (entry: Entry) => boolean): Promise<void> {
    if (closed || state === null) return;
    const entries = new Map([...state.entries].filter(([, entry]) => !gone(entry)));
    if (entries.size === state.entries.size) {
      scheduleExpiry();
      return;
    }
    const selection = admitSuspending(state.accepted, entries);
    await writeFactsBestEffort(entries);
    commit({ ...state, entries, selection });
  }

  /** The program's store is durable now (its save committed): its entry joins the facts. */
  async function markSaved(programId: ProgramId): Promise<void> {
    if (closed || state === null) return;
    const entry = state.entries.get(programId);
    if (
      entry === undefined ||
      entry.persistence === "durable" ||
      ports.programs.persistence(programId) !== "durable"
    )
      return;
    const entries = new Map(state.entries).set(
      programId,
      Object.freeze({ ...entry, persistence: "durable" as const }),
    );
    // Persistence is not selection identity: the running selection and its epoch stay.
    state = { ...state, entries };
    await writeFactsBestEffort(entries);
    scheduleRetry();
  }

  async function retryUnavailable(): Promise<void> {
    if (closed || state === null) return;
    const base = state;
    const entries = new Map(base.entries);
    let changed = false;
    for (const entry of base.entries.values()) {
      if (entry.unavailable === null || entry.status !== "active") continue;
      let revision = entry.revision;
      if (revision === null) {
        try {
          revision =
            (await ports.programs.history(entry.programId))?.find(
              (item) => item.revisionId === entry.revisionId,
            ) ?? null;
        } catch {
          continue;
        }
        if (revision === null) {
          entries.delete(entry.programId);
          record(suspensionDiagnostic("program-missing", entry.programId));
          changed = true;
          continue;
        }
      }
      // An entry waiting for its program's successor moves to it once written (SUCCESSORS).
      let successor: Revision | null = null;
      try {
        successor = await successorOf(entry.programId, revision);
      } catch {
        /* looked at again on the backoff */
      }
      try {
        // A successor written ahead of this base waits for that occurrence's succession.
        if (successor !== null && !(await followableAt(successor, base.accepted))) {
          entries.set(entry.programId, Object.freeze({ ...entry, revision }));
          continue;
        }
      } catch {
        continue;
      }
      const target = successor ?? revision;
      // A successor runs exactly the contract it records, walked forward from its own base.
      const outcome = await qualify(
        entry.programId,
        target,
        successor === null ? entry.qualified : null,
        base.accepted,
      );
      if (outcome.kind === "unavailable" || outcome.kind === "successor") {
        entries.set(
          entry.programId,
          Object.freeze({ ...entry, revision, unavailable: outcome.diagnostics }),
        );
        continue;
      }
      changed = true;
      entries.set(
        entry.programId,
        withOutcome(
          Object.freeze({ ...entry, revisionId: target.revisionId, revision: target }),
          outcome,
          base.accepted,
        ),
      );
    }
    if (!changed) {
      state = { ...base, entries };
      if (factsWritten === undefined) await writeFactsBestEffort(entries);
      scheduleRetry();
      return;
    }
    const selection = admitSuspending(base.accepted, entries);
    await writeFactsBestEffort(entries);
    // A fault that persists (admission still refusing) changes nothing a page or a request sees:
    // keep the selection and its epoch, so retries neither broadcast nor evict recent selections.
    const same =
      selection.selection.composition.witnessId ===
        base.selection.selection.composition.witnessId &&
      entries.size === base.entries.size &&
      [...entries.values()].every(
        (entry) => signature(entry) === signature(base.entries.get(entry.programId)),
      );
    if (same) {
      state = { ...base, entries };
      scheduleRetry();
      return;
    }
    commit({ ...base, entries, selection });
  }

  // ---- successions ----

  /** Entries a succession does not check stay `unchecked`; the opening reads only facts for them. */
  async function opening(
    accepted: AcceptedProjectRevisionV3,
    check: Check,
  ): Promise<AdmittedAttachmentSelectionV1 | null> {
    // Unreadable facts fail the opening (retried); attaching nothing would hide durable entries.
    const facts = await readFacts();
    const hooks = attachmentHookAbiForAcceptedRevisionV1(accepted).attachmentHooks;
    const now = clock.now();
    const entries = new Map<string, Entry>();
    for (const row of facts) {
      if (row.expiresAt !== null && row.expiresAt <= now) continue;
      let revision: Revision | null | undefined;
      try {
        revision = (await ports.programs.history(row.programId))?.find(
          (item) => item.revisionId === row.revisionId,
        );
      } catch (error) {
        // A program store fault keeps the durable fact unchanged; nothing runs for it until a retry reads it.
        record(faultDiagnostic("program-unavailable", row.programId, errorDetail(error)));
        revision = null;
      }
      if (revision === undefined) {
        // The program or its exact revision no longer exists: nothing remains to attach or repair.
        record(suspensionDiagnostic("program-missing", row.programId));
        continue;
      }
      const base: Entry = Object.freeze({
        programId: row.programId,
        revisionId: row.revisionId,
        status: row.status,
        persistence: "durable" as const,
        expiresAt: row.expiresAt,
        suspension: row.suspension,
        revision,
        compatibility: null,
        qualified:
          row.qualified === null ? null : Object.freeze({ ...row.qualified, accepted: null }),
        unavailable:
          revision === null && row.status === "active"
            ? Object.freeze([faultDiagnostic("program-unavailable", row.programId)])
            : null,
        unchecked: false,
      });
      if (row.status === "suspended") {
        entries.set(row.programId, base);
        continue;
      }
      // With the setting off every active row suspends, readable revision or not.
      if (!hooks) {
        entries.set(
          row.programId,
          suspend(base, [suspensionDiagnostic("setting-off", row.programId)], accepted),
        );
        continue;
      }
      if (revision === null) {
        entries.set(row.programId, base);
        continue;
      }
      entries.set(
        row.programId,
        checks(check, row.programId)
          ? withOutcome(
              base,
              await qualify(row.programId, revision, base.qualified, accepted),
              accepted,
            )
          : unchecked(base),
      );
    }
    if (!hooks) {
      // The setting-off suspensions must be durable before requests stop: a failed write throws,
      // leaves the opening unbuilt and retries it, so a later hooks-on start cannot resume them.
      await writeFacts(entries);
      hooksOff = true;
      publish();
      return null;
    }
    const selection = admitSuspending(accepted, entries);
    await writeFactsBestEffort(entries);
    return commit({ accepted, selection, entries });
  }

  /**
   * Move the selection to `accepted`, requalifying the entries not suspended that `check` names
   * and carrying the rest `unchecked`, so nothing else is re-admitted. A same-base call
   * requalifies only named entries still unchecked.
   */
  async function sourceSuccession(
    accepted: AcceptedProjectRevisionV3,
    check: Check = true,
  ): Promise<AdmittedAttachmentSelectionV1 | null> {
    if (hooksOff) return null;
    const prior = state;
    if (prior === null) return opening(accepted, check);
    const sameBase = sameSelector(prior.accepted, accepted);
    if (sameBase && !uncheckedIn(prior.entries, check)) return prior.selection;
    const retained = bases.get(accepted.acceptedRecordId);
    const now = clock.now();
    const entries = new Map<string, Entry>();
    for (const entry of prior.entries.values()) {
      if (entry.expiresAt !== null && entry.expiresAt <= now) continue;
      if (
        entry.status === "suspended" ||
        entry.revision === null ||
        (sameBase && !entry.unchecked)
      ) {
        entries.set(entry.programId, entry);
        continue;
      }
      // A rollback or re-delivery to a base this host already qualified reuses that exact contract.
      const reused = retained?.get(entry.programId);
      if (reused !== undefined && reused.revisionId === entry.revisionId) {
        entries.set(
          entry.programId,
          withOutcome(
            entry,
            { kind: "active", qualified: reused.qualified, compatibility: reused.compatibility },
            accepted,
          ),
        );
        continue;
      }
      entries.set(
        entry.programId,
        checks(check, entry.programId)
          ? withOutcome(
              entry,
              await qualify(entry.programId, entry.revision, entry.qualified, accepted),
              accepted,
            )
          : unchecked(entry),
      );
    }
    const selection = admitSuspending(accepted, entries);
    await writeFactsBestEffort(entries);
    return commit({ accepted, selection, entries });
  }

  /** Some entry `check` names is still unchecked. */
  const uncheckedIn = (entries: ReadonlyMap<string, Entry>, check: Check): boolean =>
    [...entries.values()].some((entry) => entry.unchecked && checks(check, entry.programId));

  /**
   * A request acts at the current accepted base: move there without requalifying (FIRST RENDER).
   * A failure leaves the selection where it was; the request then judges it as before.
   */
  async function toCurrent(): Promise<void> {
    const accepted = ports.currentAccepted();
    if (accepted === null || closed) return;
    try {
      await sourceSuccession(accepted, false);
      if (state !== null) pendingOpening = null;
    } catch (error) {
      record(
        faultDiagnostic(
          state === null ? "facts-unavailable" : "requalification-fault",
          null,
          errorDetail(error),
        ),
      );
      if (state === null && !hooksOff) {
        pendingOpening = accepted;
        scheduleRetry();
      }
    }
  }

  /** The request's expected selection names the same state of `programId` as the current one. */
  function expectedHolds(
    request: Pick<AttachmentRequestV1, "programId" | "expectedSelectionId">,
  ): boolean {
    if (state === null) return false;
    if (request.expectedSelectionId === state.selection.selection.selectionId) return true;
    const seen = recentSelections.get(request.expectedSelectionId);
    if (seen === undefined) return false;
    return seen.entries.get(request.programId) === signature(state.entries.get(request.programId));
  }

  /**
   * A repair offer still holds: its selection is current, or names the same base and the same
   * state of every program it covers.
   */
  function offerHolds(expectedSelectionId: string, programIds: readonly string[]): boolean {
    if (state === null) return false;
    if (expectedSelectionId === state.selection.selection.selectionId) return true;
    const seen = recentSelections.get(expectedSelectionId);
    if (seen === undefined || seen.base !== state.accepted.acceptedRecordId) return false;
    return programIds.every(
      (programId) => seen.entries.get(programId) === signature(state!.entries.get(programId)),
    );
  }

  /** Whether a source succession committed after the request's expected selection. */
  function overtaken(request: Pick<AttachmentRequestV1, "expectedSelectionId">): boolean {
    const seen = recentSelections.get(request.expectedSelectionId);
    return state !== null && seen !== undefined && seen.base !== state.accepted.acceptedRecordId;
  }

  /** A request found no program: KST_PROGRAM_ENDED when it is an ended ephemeral one, else KST_ATTACHMENT_REQUEST_REFUSED. */
  async function missing(programId: string): Promise<AttachmentSuccessionResultV1> {
    let ended: ProgramDiagnostic | null;
    try {
      ended = await ports.programs.ended(programId as ProgramId);
    } catch (error) {
      return refused([faultDiagnostic("program-unavailable", programId, errorDetail(error))]);
    }
    return ended === null ? refusal("program-missing", programId) : refused([ended]);
  }

  /** Attach or update: requalify the program's head forward to the current base, write, then commit. */
  async function admitProgram(
    request: AttachmentRequestV1,
    mode: "attach" | "update",
  ): Promise<AttachmentSuccessionResultV1> {
    const { programId } = request;
    if (hooksOff) return refusal("hooks-off", programId);
    if (state === null) return refusal("not-ready", programId);
    if (!expectedHolds(request)) return refusal("stale-selection", programId);
    const existing = state.entries.get(programId);
    if (mode === "attach" && existing !== undefined) return refusal("already-attached", programId);
    if (mode === "update" && existing === undefined) return refusal("not-attached", programId);
    if (mode === "update" && existing!.status === "suspended")
      return refusal("suspended-use-repair", programId);
    const expiresAt =
      request.expiresAt === undefined ? (existing?.expiresAt ?? null) : request.expiresAt;
    if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= clock.now()))
      return refusal("invalid-expiry", programId);
    // Read before `open`: an ephemeral program saved meanwhile is flipped by its queued
    // `programSaved`, and one ended meanwhile opens as missing. Read later, a program that ended
    // after `open` returned would read durable and its entry would reach the facts.
    const persistence = ports.programs.persistence(programId);
    let program: Awaited<ReturnType<typeof ports.programs.open>>;
    try {
      if ((ports.programOwner?.(programId) ?? null) !== null)
        return refusal("program-missing", programId);
      program = await ports.programs.open(programId);
    } catch (error) {
      return refused([faultDiagnostic("program-unavailable", programId, errorDetail(error))]);
    }
    if (program === null) return missing(programId);
    if (
      request.expectedRevisionId !== undefined &&
      request.expectedRevisionId !== program.head.revisionId
    ) {
      return refusal("stale-revision", programId);
    }
    const revision = program.head;
    if (revision.material.attachment === undefined)
      return refusal("not-attachment-program", programId);
    const base = state;
    const outcome = await qualify(programId, revision, null, base.accepted);
    const entry: Entry = withOutcome(
      Object.freeze({
        programId,
        revisionId: revision.revisionId,
        status: "active" as const,
        persistence,
        expiresAt,
        suspension: null,
        revision,
        qualified: null,
        compatibility: null,
        unavailable: null,
        unchecked: false,
      }),
      outcome,
      base.accepted,
    );
    if (outcome.kind === "unavailable" || outcome.kind === "successor")
      return Object.freeze({ kind: "refused", diagnostics: outcome.diagnostics });
    const entries = new Map(base.entries);
    entries.set(programId, entry);
    if (outcome.kind === "disconnected" && !overtaken(request)) {
      return Object.freeze({
        kind: "refused",
        diagnostics: Object.freeze([
          disconnectedRefusalV1(programId, base.accepted, outcome.reason),
        ]),
      });
    }
    if (outcome.kind === "suspended" || outcome.kind === "disconnected") {
      // Formed before a source edit that breaks it: it lands suspended, as that edit would have left it.
      if (!overtaken(request))
        return Object.freeze({
          kind: "refused",
          diagnostics: (outcome as { readonly diagnostics: readonly ProgramDiagnostic[] })
            .diagnostics,
        });
      const written = await writeRequested(entries);
      if (written !== null) return written;
      // Committed like any succession (expiry re-armed); the composition is unchanged, so a new
      // epoch carries the same running entries.
      const selection = admitSuspending(base.accepted, entries);
      commit({ ...base, selection, entries });
      return Object.freeze({
        kind: "suspended",
        selection,
        diagnostics: entry.suspension!.diagnostics,
      });
    }
    let selection: AdmittedAttachmentSelectionV1;
    try {
      selection = admit(base.accepted, entries);
    } catch (error) {
      if (!(error instanceof AttachmentSelectionErrorV1)) throw error;
      return Object.freeze({
        kind: "refused",
        diagnostics: Object.freeze([codedDiagnostic(error)]),
      });
    }
    if (deliveredBytes(selection) > PROJECT_ATTACHMENTS_MAX_BYTES)
      return refusal("selection-too-large", programId);
    const written = await writeRequested(entries);
    if (written !== null) return written;
    return Object.freeze({
      kind: "admitted",
      selection: commit({ ...base, selection, entries }),
    });
  }

  async function detach(
    request: Pick<AttachmentRequestV1, "programId" | "expectedSelectionId">,
  ): Promise<AttachmentSuccessionResultV1> {
    if (hooksOff) return refusal("hooks-off", request.programId);
    if (state === null) return refusal("not-ready", request.programId);
    if (!state.entries.has(request.programId))
      return Object.freeze({ kind: "unchanged", selection: state.selection });
    if (!expectedHolds(request)) return refusal("stale-selection", request.programId);
    const base = state;
    const entries = new Map(base.entries);
    entries.delete(request.programId);
    const selection = admitSuspending(base.accepted, entries);
    const written = await writeRequested(entries);
    if (written !== null) return written;
    return Object.freeze({
      kind: "admitted",
      selection: commit({ ...base, selection, entries }),
    });
  }

  // ---- repair ----

  /** The suspended entry's revision, read back when the opening could not read it; null when gone. */
  async function revisionOf(entry: Entry): Promise<Revision | null> {
    if (entry.revision !== null) return entry.revision;
    return (
      (await ports.programs.history(entry.programId))?.find(
        (item) => item.revisionId === entry.revisionId,
      ) ?? null
    );
  }

  function resumed(
    entry: Entry,
    revision: Revision,
    outcome: Extract<Outcome, { kind: "active" }>,
  ): Entry {
    return Object.freeze({
      ...entry,
      revisionId: revision.revisionId,
      revision,
      status: "active" as const,
      suspension: null,
      qualified: outcome.qualified,
      compatibility: outcome.compatibility,
      unavailable: null,
      unchecked: false,
    });
  }

  const expired = (entry: Entry, now: number): boolean =>
    entry.expiresAt !== null && entry.expiresAt <= now;

  async function repairEntry(
    request: AttachmentRepairRequestV1,
  ): Promise<AttachmentSuccessionResultV1> {
    const { programId } = request;
    if (hooksOff) return refusal("hooks-off", programId);
    if (state === null) return refusal("not-ready", programId);
    const entry = state.entries.get(programId);
    if (entry === undefined) return refusal("not-attached", programId);
    if (expired(entry, clock.now())) {
      // Its expiry passed before the timer ran: it is detached now and never revived.
      await expire();
      return refusal("expired", programId);
    }
    if (!offerHolds(request.expectedSelectionId, [programId]))
      return refusal("stale-selection", programId);
    if (entry.status !== "suspended") return refusal("not-suspended", programId);
    if (request.expectedRevisionId !== entry.revisionId)
      return refusal("stale-revision", programId);
    let revision: Revision | null;
    try {
      if (request.revisionId === undefined || request.revisionId === entry.revisionId) {
        revision = await revisionOf(entry);
      } else {
        // Another revision only as the program's saved head (re-declared against this base's roster).
        const program = await ports.programs.open(programId);
        if (program === null) return missing(programId);
        if (program.head.revisionId !== request.revisionId)
          return refusal("stale-revision", programId);
        if (program.head.material.attachment === undefined)
          return refusal("not-attachment-program", programId);
        revision = program.head;
      }
    } catch (error) {
      return refused([faultDiagnostic("program-unavailable", programId, errorDetail(error))]);
    }
    if (revision === null) return missing(programId);
    const base = state;
    const outcome = await qualify(programId, revision, null, base.accepted);
    if (outcome.kind === "unavailable" || outcome.kind === "successor")
      return refused(outcome.diagnostics);
    if (outcome.kind === "disconnected")
      return refused([disconnectedRefusalV1(programId, base.accepted, outcome.reason)]);
    if (outcome.kind === "suspended") {
      return refused([
        attachmentRequestRefusalV1("still-suspended", programId),
        ...outcome.diagnostics.slice(0, MAX_REASONS - 1),
      ]);
    }
    const entries = new Map(base.entries);
    entries.set(programId, resumed(entry, revision, outcome));
    let selection: AdmittedAttachmentSelectionV1;
    try {
      selection = admit(base.accepted, entries);
    } catch (error) {
      if (!(error instanceof AttachmentSelectionErrorV1)) throw error;
      return refused([codedDiagnostic(error)]);
    }
    if (deliveredBytes(selection) > PROJECT_ATTACHMENTS_MAX_BYTES)
      return refusal("selection-too-large", programId);
    const written = await writeRequested(entries);
    if (written !== null) return written;
    return Object.freeze({
      kind: "admitted",
      selection: commit({ ...base, selection, entries }),
    });
  }

  /**
   * The bulk offer: requalify every entry the setting suspended, in Program ID order, adding each
   * that passes only when the selection still admits it (a conflict or the size bound re-suspends
   * that one, never an entry already running). One succession, one facts write.
   */
  async function repairSetting(request: {
    readonly expectedSelectionId: string;
  }): Promise<AttachmentBulkRepairResultV1> {
    if (hooksOff) return refusal("hooks-off", null) as AttachmentBulkRepairResultV1;
    if (state === null) return refusal("not-ready", null) as AttachmentBulkRepairResultV1;
    const base = state;
    const now = clock.now();
    const eligible = [...base.entries.values()]
      .filter((entry) => settingSuspended(entry) && !expired(entry, now))
      .sort((left, right) =>
        left.programId < right.programId ? -1 : left.programId > right.programId ? 1 : 0,
      );
    if (eligible.length === 0)
      return refusal("repair-not-available", null) as AttachmentBulkRepairResultV1;
    if (
      !offerHolds(
        request.expectedSelectionId,
        eligible.map((entry) => entry.programId),
      )
    ) {
      return refusal("stale-selection", null) as AttachmentBulkRepairResultV1;
    }
    const entries = new Map([...base.entries].filter(([, entry]) => !expired(entry, now)));
    const resumedIds: ProgramId[] = [];
    const suspended: {
      readonly programId: ProgramId;
      readonly diagnostics: readonly ProgramDiagnostic[];
    }[] = [];
    const unavailable: {
      readonly programId: ProgramId;
      readonly diagnostics: readonly ProgramDiagnostic[];
    }[] = [];
    for (const entry of eligible) {
      let revision: Revision | null;
      try {
        revision = await revisionOf(entry);
      } catch (error) {
        unavailable.push({
          programId: entry.programId,
          diagnostics: Object.freeze([
            faultDiagnostic("program-unavailable", entry.programId, errorDetail(error)),
          ]),
        });
        continue;
      }
      if (revision === null) {
        entries.delete(entry.programId);
        record(suspensionDiagnostic("program-missing", entry.programId));
        continue;
      }
      const outcome = await qualify(entry.programId, revision, null, base.accepted);
      if (outcome.kind === "unavailable" || outcome.kind === "successor") {
        unavailable.push({ programId: entry.programId, diagnostics: outcome.diagnostics });
        continue;
      }
      let next: Entry;
      if (outcome.kind === "active") {
        next = resumed(entry, revision, outcome);
        const trial = new Map(entries).set(entry.programId, next);
        try {
          if (deliveredBytes(admit(base.accepted, trial)) > PROJECT_ATTACHMENTS_MAX_BYTES) {
            next = suspend(
              entry,
              [suspensionDiagnostic("selection-too-large", entry.programId)],
              base.accepted,
            );
          }
        } catch (error) {
          // A refusal of a program's contract involves the candidate, which never displaces a
          // running entry; a host fault leaves the candidate suspended as before, under its offer.
          if (programRefusal(error) === null) {
            unavailable.push({
              programId: entry.programId,
              diagnostics: Object.freeze([
                faultDiagnostic("admission-fault", entry.programId, errorDetail(error)),
              ]),
            });
            continue;
          }
          next = suspend(
            entry,
            [codedDiagnostic(error as AttachmentSelectionErrorV1)],
            base.accepted,
          );
        }
      } else {
        next = withOutcome(entry, outcome, base.accepted);
      }
      entries.set(entry.programId, next);
      if (next.status === "active") resumedIds.push(entry.programId);
      else
        suspended.push({ programId: entry.programId, diagnostics: next.suspension!.diagnostics });
    }
    if (resumedIds.length === 0 && suspended.length === 0 && entries.size === base.entries.size) {
      // Nothing could be computed: no successor; the entries keep their bulk offer.
      return refused(unavailable.flatMap((row) => row.diagnostics).slice(0, MAX_REASONS));
    }
    let selection: AdmittedAttachmentSelectionV1;
    try {
      selection = admit(base.accepted, entries);
    } catch (error) {
      return refused([
        error instanceof AttachmentSelectionErrorV1
          ? codedDiagnostic(error)
          : faultDiagnostic("admission-fault", null, errorDetail(error)),
      ]);
    }
    const written = await writeRequested(entries);
    if (written !== null) return written as AttachmentBulkRepairResultV1;
    return Object.freeze({
      kind: "admitted",
      selection: commit({ ...base, selection, entries }),
      resumed: Object.freeze(resumedIds),
      suspended: Object.freeze(suspended),
      unavailable: Object.freeze(unavailable),
    });
  }

  async function repairOffers(): Promise<AttachmentRepairOffersV1> {
    const base = state;
    if (base === null || closed)
      return Object.freeze({ selectionId: null, entries: Object.freeze([]), bulk: null });
    const selectionId = base.selection.selection.selectionId;
    const at = Object.freeze({
      ...selectorOf(base.accepted),
      rosterId: base.accepted.authoredSites.rosterId,
    });
    const now = clock.now();
    const offers: AttachmentRepairOfferV1[] = [];
    const suspendedEntries = [...base.entries.values()]
      .filter((entry) => entry.status === "suspended" && !expired(entry, now))
      .sort((left, right) =>
        left.programId < right.programId ? -1 : left.programId > right.programId ? 1 : 0,
      );
    for (const entry of suspendedEntries) {
      const cause = entry.suspension!.diagnostics;
      let headRevisionId: ProgramRevisionId | null = null;
      try {
        const program = await ports.programs.open(entry.programId);
        if (
          program !== null &&
          program.head.revisionId !== entry.revisionId &&
          program.head.material.attachment !== undefined
        ) {
          headRevisionId = program.head.revisionId;
        }
      } catch {
        /* the head is unknown now; the offer still names the suspended revision */
      }
      offers.push(
        Object.freeze({
          programId: entry.programId,
          expectedSelectionId: selectionId,
          expectedRevisionId: entry.revisionId,
          base: at,
          suspendedAt: entry.suspension!.basis,
          cause,
          remedy: cause.some(revisionAtFault) ? ("revise" as const) : ("requalify" as const),
          headRevisionId,
          changes: Object.freeze(
            cause.flatMap((diagnostic) =>
              diagnostic.code === "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST"
                ? ((diagnostic.repair.params?.reasons ??
                    []) as unknown as AttachmentRequalificationReasonV1[])
                : [],
            ),
          ),
        }),
      );
    }
    const setting = suspendedEntries.filter(settingSuspended).map((entry) => entry.programId);
    return Object.freeze({
      selectionId,
      entries: Object.freeze(offers),
      bulk:
        setting.length === 0
          ? null
          : Object.freeze({
              expectedSelectionId: selectionId,
              base: at,
              programIds: Object.freeze(setting),
            }),
    });
  }

  function forAccepted(
    accepted: AcceptedProjectRevisionV3,
    check: Check = true,
  ): Promise<AdmittedAttachmentSelectionV1 | null> {
    const key = `${String(check)}\0${accepted.acceptedRecordId}`;
    const known = byAccepted.get(key);
    // A rollback re-delivery of an earlier record must rebase the current selection again, and a
    // request that moved here since leaves entries unchecked.
    if (
      known !== undefined &&
      state !== null &&
      sameSelector(state.accepted, accepted) &&
      !uncheckedIn(state.entries, check)
    )
      return known;
    const run = sequence(async () => {
      if (closed) return state?.selection ?? null;
      const opened = state !== null || hooksOff;
      try {
        const result = await sourceSuccession(accepted, check);
        if (!opened) pendingOpening = null;
        return result;
      } catch (error) {
        record(
          faultDiagnostic(
            opened ? "requalification-fault" : "facts-unavailable",
            null,
            errorDetail(error),
          ),
        );
        byAccepted.delete(key);
        if (!opened && state === null) {
          // The opening could not be built: nothing is attached until a retry builds it.
          pendingOpening = accepted;
          scheduleRetry();
        }
        return state?.selection ?? null;
      }
    });
    byAccepted.set(key, run);
    while (byAccepted.size > RETAINED_BASES) byAccepted.delete(byAccepted.keys().next().value!);
    return run;
  }

  function open(
    accepted: AcceptedProjectRevisionV3,
  ): Promise<AdmittedAttachmentSelectionV1 | null> {
    return forAccepted(accepted, false);
  }

  function check(programId?: string): Promise<AdmittedAttachmentSelectionV1 | null> {
    const accepted = ports.currentAccepted();
    return accepted === null
      ? Promise.resolve(state?.selection ?? null)
      : forAccepted(accepted, programId ?? true);
  }

  async function checkAt(base: Selector): Promise<AdmittedAttachmentSelectionV1 | null> {
    if (hooksOff) return null;
    let accepted: AcceptedProjectRevisionV3 | null;
    try {
      accepted = await ports.loadAccepted(base);
    } catch (error) {
      record(faultDiagnostic("requalification-fault", null, errorDetail(error)));
      return state?.selection ?? null;
    }
    return accepted === null ? (state?.selection ?? null) : forAccepted(accepted);
  }

  /** A request runs at the current accepted base (FIRST RENDER). */
  const request = <T>(operation: () => Promise<T>): Promise<T> =>
    sequence(async () => {
      await toCurrent();
      return operation();
    });

  publish();
  return Object.freeze({
    current: () => state?.selection ?? null,
    entries: () =>
      Object.freeze(
        [...(state?.entries.values() ?? [])].map((entry): AttachmentHostEntryV1 =>
          Object.freeze({
            programId: entry.programId,
            revisionId: entry.revisionId,
            status: entry.status,
            persistence: entry.persistence,
            expiresAt: entry.expiresAt,
            suspension: entry.suspension,
            qualifiedAt: entry.qualified?.basis ?? null,
            running: running(entry),
            unavailable: entry.unavailable,
            unchecked: entry.unchecked,
          }),
        ),
      ),
    diagnostics: () => Object.freeze([...faults]),
    forAccepted: (accepted: AcceptedProjectRevisionV3) => forAccepted(accepted),
    check,
    checkAt,
    open,
    attach: (attachment: AttachmentRequestV1) => request(() => admitProgram(attachment, "attach")),
    update: (attachment: AttachmentRequestV1) => request(() => admitProgram(attachment, "update")),
    detach: (attachment: Pick<AttachmentRequestV1, "programId" | "expectedSelectionId">) =>
      request(() => detach(attachment)),
    repair: (attachment: AttachmentRepairRequestV1) => request(() => repairEntry(attachment)),
    repairOffers,
    repairSettingSuspensions: (attachment: {
      readonly expectedSelectionId: AttachmentExecutionSelectionId;
    }) => request(() => repairSetting(attachment)),
    programEnded: (programId: ProgramId) =>
      sequence(() => removeEntries((entry) => entry.programId === programId)),
    programSaved: (programId: ProgramId) => sequence(() => markSaved(programId)),
    async idle() {
      for (;;) {
        const observed = tail;
        await observed;
        if (observed === tail) return;
      }
    },
    close() {
      send(null);
      closed = true;
      if (expiryTimer !== undefined) clock.clearTimeout(expiryTimer);
      if (retryTimer !== undefined) clock.clearTimeout(retryTimer);
      expiryTimer = undefined;
      retryTimer = undefined;
    },
  });
}
