/**
 * Live placement of one attached program.
 * Part of the lazily loaded program runtime asset; nothing
 * here loads while the page has no attachment selection.
 *
 * One attachment runs one selection entry (one program at one exact revision) through one issued
 * client successor message, bound and installed once in this page. The program's operations resolve against
 * the compiled support tables of the client image the page runs, never by DOM search or name:
 * anchor → declaration slot, host ordinal, retained-element slot or handler slot. Every operation
 * of a program resolves to one host (KST_ATTACHED_PROGRAM_SPANS_HOSTS at admission), so the program activates per native
 * registration of that host (`_$attach` instance, `image/attachment-port.ts`).
 *
 * ENVIRONMENT. One per (native owner, program), created at the later of the owner's hydration end
 * (`settled`) and this attachment: a program client instance (`createClientInterpreterInstance`,
 * `multipleViews`), whose module top-level statements run once at creation and whose effects sit
 * behind an error boundary of this environment. Then placements render, then handlers install.
 * Different owners (a table and its rows) get separate environments; a row sees table state only
 * through its own scope.
 *
 * OWNERSHIP. An environment's root and each placement's root belong to this attachment,
 * not to the native owner, and read the native owner's context. The native owner's disposal
 * disposes them, except during a native reveal: then the environment or placement is only
 * orphaned, and the reveal's settlement pairs it with the successor owner or disposes it. A body
 * swap re-creates the host's owner; the successor continues the environment when it carries the
 * same continuity token (`continuity()`, handed over by the patch loader's reveal at the same
 * native position). Placement nodes then move between the successor element's markers; nothing
 * re-renders for the move.
 *
 * PLACEMENT. Per retained element of the operation's slot: a root renders the
 * entry (`render(entryId, scope, key)`) and inserts it between two comment markers placed before
 * the element or after it, with the end marker as the insert's explicit marker (Solid's
 * multi-node path; text and arrays become nodes). Several placements at one position keep the
 * selection's order: priority, Program ID, operation ID. The served library records each range
 * (`markAttachmentPlacementRange`), so a native insert in the same parent never takes its nodes
 * as its current children. Closing removes the marked range; the native nodes are never touched.
 * An element a settled host retains later (a re-shown branch) is placed when it is announced.
 *
 * HANDLERS. `read` the entry function and occupy the instance's replacement slot with a function
 * that calls it as `entry(scope, ...args)` with the native receiver, returning and throwing what it
 * does. A slot whose lowering received a non-function refuses KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE `no-dispatcher`; detaching
 * empties the slot, so dispatch returns to the base handler.
 *
 * SCOPE. Each operation receives a scope object narrowed to its contract's dependencies: a getter
 * for a read or call, a setter only for an assignment. A host function called as `scope.f()`
 * therefore receives this narrowed object as `this`, never the full accessor. The narrowed object
 * reads through its environment's current native instance, so a settled reveal re-points it. A
 * rendered view keeps its scope object across in-place updates, so an update re-shapes it: to both
 * contracts while it applies (the adapter may revert to the running bodies inside `begin`), then
 * exactly to the target's at commit or the running one's at abort.
 *
 * SETTLEMENT. A native reveal with a successor follows it (`rebind`) and orphans instead of
 * disposing. `settle(entry)` then runs against the image installed afterwards (the successor, or
 * the restored predecessor after a failed reveal) and the selection entry installed with it:
 * operations resolve again, each environment pairs with its successor owner or is disposed (an
 * owner the base renders twice at its position pairs with neither: KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS), its
 * scope re-points, its placements move and its handlers re-install, and every environment whose
 * scope or imports were re-created prepares a refresh of its rendered entries
 * (`ClientInterpreterInstance.beginRefresh`). The refreshes commit together; one that fails disposes
 * only its environment (KST_ATTACHED_PROGRAM_OWNER_FAILED `refresh`). Predecessor interpreted callbacks retire: a callback or
 * `await` continuation of a retired run refuses KST_INTERPRETER_EVALUATION_INVALID without stopping the instance, reported as
 * a `callback-refused` event (KST_ATTACHED_PROGRAM_RETIRED_CALLBACK).
 * Without a settle call (a reveal no participant joined), the attachment settles itself at the
 * next microtask against the entry it runs.
 *
 * REVISION UPDATE. `prepareRevision` binds and installs another revision's successor
 * message, issued against the record the attachment runs (`recordId`), whose units it retains; its
 * `begin` prepares an in-place update of every environment (`beginUpdate`, state carried by
 * origin), committed or aborted together by the caller.
 *
 * CONTAINMENT. Any failure in an environment (top-level statements, an effect, a render, a
 * placement, a handler install, a refresh) disposes that whole environment: handler slots empty
 * at once, placements, effects and state go at the next microtask (at once in a settlement).
 * Native output and other owners stay; the attachment keeps running. Each failure is reported
 * once per environment (KST_ATTACHED_PROGRAM_OWNER_FAILED/KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE); the page aggregates them per program and cause.
 *
 * SUPERSESSION. A supersession with no successor (a cold replacement, a live apply) disposes every
 * environment synchronously, before a successor body is visible, and the attachment stops; the
 * page opens it again against the image it then runs.
 *
 * INTERPRETED BASES. An entry whose anchors sit in a declaration the image runs interpreted runs
 * on that image's registrations (`interpreted-attachment-registry.ts`); the page receives no table
 * for it. The entry's `host` site ref names the registrations: an environment opens in each
 * live host at that site once it settled, whether or not its anchored elements rendered yet. Each
 * anchor resolves by site ref to that host's element records, existing and announced later. Per
 * element, a placement renders and a replaced handler runs with that element's own accessor, so a
 * repeated element (`.map`, a loop) reads its own scope. A placement stays with its element record:
 * one whose element was replaced (a re-evaluated `.map` inside a reveal) closes and renders afresh
 * beside the new record, never moves. Per element, activation refuses KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE without disposing
 * the environment: `no-dispatcher` when the element's own operand for the event got no dispatcher,
 * `skeleton-mismatch` when its skeleton facts contradict the operation's placement (no intrinsic
 * parent in its template, a parent spread, or a tail position the placement case denies). The page
 * hears the number of live elements refusing each operation per reason, at a microtask, when it
 * changes (`elements-refused`).
 *
 * INTERPRETED CONTINUITY. An interpreted host carries the token the adapter's pairing handed it
 * (the registry's CONTINUITY), never a position, and the settlement pairs by it as on ESM: an
 * environment continues in the one live successor host with its token, keeping its program state;
 * its narrowed scopes then read the successor elements' accessors, and its rendered entries
 * refresh. Per insert operation, a placement whose anchor has one live element in the host, before
 * and after, moves to the successor element; at an anchor with more than one (a `.map`, a loop),
 * index order would decide identity, so its placements close and render afresh at each successor
 * element, reported once per environment (KST_ATTACHED_PROGRAM_CONTINUITY_LOST `placement`, `repeated-element`). An
 * environment without a successor closes, reported (KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun`), unless its token is
 * held: then it waits, its placements kept and its replacements removed (dispatch returns to the
 * base), until a render claims the token (it continues there) or the adapter drops it (closed,
 * KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-dropped`); a claiming host its own app removes before it settles closes it
 * unreported. A moved environment's narrowed scopes move with it: per anchor, those of the one
 * element it had read the one successor element from then on, and any others are retired, every
 * member refusing KST_INTERPRETER_EVALUATION_INVALID, so a scope a program kept never answers from the retired run. A held
 * environment whose program calls a base closure of the retired run fails (KST_INTERPRETER_EVALUATION_INVALID, reported)
 * and the claiming host opens a fresh one. A host whose executor a reveal changed never pairs
 * (`host-rerun`); a host its own app removed (a deleted row) closes unreported, as on ESM. A
 * failed reveal re-runs the predecessor bodies, whose hosts take back their tokens, so its
 * settlement returns every environment to its predecessor. Outside a reveal and a hold nothing
 * settles: an environment whose host an in-place update re-ran closes, reported (`host-rerun`), as
 * does an ESM host an interpreted update (or a preview) re-ran. The registrations come from the
 * page's own runtime (`ProgramClientImagePort.interpretedAttachmentBase`), never from a copy this
 * asset bundles.
 *
 * HOLD. While a preview is open on the interpreted base (it runs unaccepted source) or a `hold()`
 * is open (the page waits for its selection's requalification after a release), nothing settles:
 * a `settle` call and the reveal's microtask self-settlement only record the entry, no environment
 * opens or is claimed, and an interpreted host the held update re-runs orphans its environment
 * (program state kept, replacements removed so dispatch reaches the base, placements kept but out
 * of the document with the host's old elements); so does every host of a held reveal. Hosts the
 * update does not re-run keep running. When the last hold ends, the recorded settlement runs (a
 * reveal begun since settles itself), else one against the running entry: a reverted preview's
 * hosts took back their tokens, so each environment continues on its restored host with its state;
 * a release that ended the preview settles in its own reveal, pairing as above. An in-place
 * revision update committed while an environment is orphaned or held reaches it only once it
 * continues on a successor host, its scopes carried, so the new revision never renders against the
 * retired run; a second such update before then closes it (KST_ATTACHED_PROGRAM_UPDATE_REFUSED).
 */
import type {
  AttachmentEntryV1,
  AttachmentOperationV1,
  AttachmentPlacementCase,
  AuthoredSiteRef,
} from "@karst/atlas";
import { kernelBoundaryOf, markSystemErrorBoundary } from "./component-error-handoff";
import { authoredSiteRefKey } from "@karst/atlas";
import { InterpError, runtimeErrorOrigin } from "@karst/nf-interpreter/evaluator";
import { workCount } from "@karst/crypto/work";

import type { DecodedNfUnitV1, NfRecordView } from "@karst/nf-core";
import type { NfUnitId } from "@karst/atlas";

import {
  prepareProgramClientSuccessor,
  type ProgramClientBinding,
  type ProgramClientCrossHostDispatchPort,
  type ProgramClientImagePort,
  type ProgramClientImageSuccessor,
} from "./program-client-binding";
import {
  programClientStateCorrespondenceV1,
  qualifyProgramClientBinding,
  type ProgramClientSuccessorMessage,
} from "./program-client-mount";
import type {
  InterpretedAttachmentElementV1,
  InterpretedAttachmentHostV1,
  InterpretedAttachmentBaseV1,
  InterpretedAttachmentSkeletonV1,
} from "./interpreted-attachment-registry";
import { siteKey } from "./occurrence-rows";
import {
  createClientInterpreterInstance,
  clientSolidWebOf,
  type ClientInterpreterFailure,
  type ClientInterpreterInstance,
  type ClientInterpreterInstanceUpdate,
  type ClientInterpreterUpdateResult,
  type ClientInterpreterUpdateTransaction,
  type ClientSolidWeb,
  type PreparedInterpreterInstance,
} from "./shared-client-adapter";

// ── Support tables as the page receives them ────────────────────────────────────────────────────
// Restated from `client-compiler` `compile/attachment-hooks.ts` (`AttachmentSupportTableV1`), the
// one definition; only the fields placement reads. The client-compiler activation test passes the
// compiler's own tables through these types.

export type AttachmentPositionSupportViewV1 =
  | { readonly placement: "static-sibling" | "parent-tail" }
  | { readonly refused: string };

export type AttachmentHandlerSupportViewV1 =
  | { readonly event: string; readonly handler: number }
  | { readonly event: string; readonly refused: string };

export interface AttachmentAnchorSupportViewV1 {
  readonly ref: AuthoredSiteRef;
  readonly host: number | null;
  readonly element: number | null;
  readonly before: AttachmentPositionSupportViewV1;
  readonly after: AttachmentPositionSupportViewV1;
  readonly handlers: readonly AttachmentHandlerSupportViewV1[];
}

export interface AttachmentSupportTableViewV1 {
  readonly revision: 2;
  readonly anchors: readonly AttachmentAnchorSupportViewV1[];
}

/** One client image's tables by declaration slot (`modulePath#localName`). */
export type AttachmentSupportTablesV1 = ReadonlyMap<string, AttachmentSupportTableViewV1>;

/**
 * What the page asks of an image's attachment support: one anchor's compiled row, with its hook
 * ABI (host ordinal, element and handler slots). The page reads no binding facts: a running
 * program sees bindings through its host's accessor.
 */
interface AttachmentPageSupport {
  anchor(
    ref: AuthoredSiteRef,
  ): AttachmentAnchorSupportViewV1 | { readonly refused: "no-support-table" | "unknown-anchor" };
}

/** Image tables are immutable once received, so each is indexed once. */
const PAGE_SUPPORT = new WeakMap<AttachmentSupportTablesV1, AttachmentPageSupport>();

function pageSupportOf(tables: AttachmentSupportTablesV1 | undefined): AttachmentPageSupport {
  if (tables === undefined) return { anchor: () => ({ refused: "no-support-table" }) };
  let support = PAGE_SUPPORT.get(tables);
  if (support !== undefined) return support;
  const rows = new Map<string, ReadonlyMap<string, AttachmentAnchorSupportViewV1>>();
  support = {
    anchor(ref) {
      const slot = declarationSlotOf(ref);
      const table = slot === null ? undefined : tables.get(slot);
      if (slot === null || table === undefined) return { refused: "no-support-table" };
      let byRef = rows.get(slot);
      if (byRef === undefined) {
        byRef = new Map(table.anchors.map((row) => [authoredSiteRefKey(row.ref), row] as const));
        rows.set(slot, byRef);
      }
      return byRef.get(authoredSiteRefKey(ref)) ?? { refused: "unknown-anchor" };
    },
  };
  PAGE_SUPPORT.set(tables, support);
  return support;
}

// ── The served library's dormant port, as activation reads it ───────────────────────────────────
// Restated from `image/attachment-port.ts`.

interface RetainedElementView {
  readonly slot: number;
  readonly node: Node;
  readonly owner: unknown;
}

interface AttachmentInstanceView {
  readonly slot: string;
  readonly host: number;
  readonly owner: unknown;
  readonly scope: () => object;
  readonly settled: boolean;
  readonly r: ReadonlySet<RetainedElementView> | null;
  o: ((...args: unknown[]) => unknown)[] | null;
  dispatches(slot: number): boolean | undefined;
  /** Equal across the native body swaps a prepared reveal paired. */
  continuity(): object;
}

type AttachmentStore = { readonly _$attach: unknown };

interface AttachmentPortFunctions {
  liveAttachmentInstances(store: AttachmentStore): ReadonlySet<AttachmentInstanceView>;
  onAttachmentInstancesSettled(
    store: AttachmentStore,
    listener: (instances: readonly AttachmentInstanceView[]) => void,
  ): () => void;
  onAttachmentElementRetained(
    store: AttachmentStore,
    listener: (instance: AttachmentInstanceView, element: RetainedElementView) => void,
  ): () => void;
  /** Keeps the range's nodes out of every native slot's children (stable-host `noteInsert`). */
  markAttachmentPlacementRange(start: Node, end: Node): void;
}

const PORT_FUNCTIONS = [
  "liveAttachmentInstances",
  "onAttachmentInstancesSettled",
  "onAttachmentElementRetained",
  "markAttachmentPlacementRange",
] as const;

// ── Diagnostics (docs/specs/diagnostics.md KST_ATTACHED_PROGRAM_OWNER_FAILED–KST_ATTACHED_PROGRAM_START_FAILED, KST_ATTACHED_PROGRAM_UPDATE_REFUSED, KST_ATTACHED_PROGRAM_RETIRED_CALLBACK) ───────────────────────────

export type AttachmentEnvironmentPhaseV1 =
  | "statements"
  | "effect"
  | "render"
  | "placement"
  | "handler"
  | "cleanup"
  | "refresh";

/**
 * KST_ATTACHED_PROGRAM_CONTINUITY_LOST causes (the header's INTERPRETED CONTINUITY): `host-rerun`, the base re-ran
 * the host and no verified successor continues it, a reveal changed its executor, or the page
 * closed the program because its release no longer selects it; `host-dropped`, the adapter dropped
 * the held host before a render claimed it; `repeated-element`, placements at a repeated anchor
 * reopened fresh on a base edit.
 */
export type AttachmentContinuityCauseV1 = "host-rerun" | "host-dropped" | "repeated-element";

export type AttachmentPageDiagnosticV1 =
  | {
      readonly code: "KST_ATTACHED_PROGRAM_OWNER_FAILED";
      readonly fault: "user";
      readonly message: string;
      readonly repairId: "repair-attached-program";
      readonly params: {
        readonly programId: string;
        readonly revisionId: string;
        readonly phase: AttachmentEnvironmentPhaseV1;
        /** The instance's stop code (KST_PROGRAM_CLIENT_INSTANCE_STOPPED, ...), or `none` when the activation itself caught it. */
        readonly stopCode: string;
        /** The thrown value's own code, else its error name, else `unknown`. */
        readonly cause: string;
      };
    }
  | {
      readonly code: "KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS";
      readonly fault: "user";
      readonly message: string;
      readonly repairId: "render-attachment-host-once";
      readonly params: {
        readonly programId: string;
        readonly revisionId: string;
        readonly phase: "refresh";
      };
    }
  | {
      readonly code: "KST_ATTACHED_PROGRAM_CONTINUITY_LOST";
      readonly fault: "user";
      readonly message: string;
      readonly repairId: null;
      readonly params: {
        readonly programId: string;
        readonly revisionId: string;
        readonly phase: "refresh" | "placement";
        readonly cause: AttachmentContinuityCauseV1;
      };
    }
  | {
      readonly code: "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE";
      readonly fault: "user";
      readonly message: string;
      readonly repairId: "repair-attached-program";
      readonly params: {
        readonly programId: string;
        readonly revisionId: string;
        readonly operationId: string;
        readonly reason:
          | "no-support-table"
          | "unknown-anchor"
          | "unsupported"
          | "multi-host"
          | "entry-missing"
          | "entry-not-function"
          | "no-dispatcher"
          | "skeleton-mismatch";
      };
    }
  | {
      readonly code: "KST_ATTACHED_PROGRAM_START_FAILED";
      readonly fault: "system";
      readonly message: string;
      readonly repairId: "reload-current-release";
      readonly params: {
        readonly programId: string;
        readonly revisionId: string;
        readonly reason:
          | "bind"
          | "qualify"
          | "library-incomplete"
          | "revision-mismatch"
          | "superseded"
          | "gateway"
          | "runtime"
          | "prepare"
          | "commit";
        /** Codes of the underlying diagnostics, in order. */
        readonly causes: readonly string[];
      };
    }
  | {
      readonly code: "KST_ATTACHED_PROGRAM_RETIRED_CALLBACK";
      readonly fault: "user";
      readonly message: string;
      readonly repairId: "repair-attached-program";
      readonly params: {
        readonly programId: string;
        /** The revision the environment runs now. */
        readonly revisionId: string;
        /** The refusal's code (KST_INTERPRETER_EVALUATION_INVALID). */
        readonly cause: string;
      };
    }
  | {
      readonly code: "KST_ATTACHED_PROGRAM_UPDATE_REFUSED";
      readonly fault: "user";
      readonly message: string;
      readonly repairId: "repair-attached-program";
      readonly params: {
        readonly programId: string;
        /** The revision the update targeted. */
        readonly revisionId: string;
        /** The revision every environment still runs. */
        readonly runningRevisionId: string;
        /** `update-refused`: an environment cannot take the target in place; `update-failed`: a re-run threw. */
        readonly reason: "update-refused" | "update-failed";
        readonly causes: readonly string[];
      };
    };

export function attachmentStartDiagnosticV1(
  entry: Pick<AttachmentEntryV1, "programId" | "revisionId">,
  reason: Extract<
    AttachmentPageDiagnosticV1,
    { code: "KST_ATTACHED_PROGRAM_START_FAILED" }
  >["params"]["reason"],
  causes: readonly string[],
): Extract<AttachmentPageDiagnosticV1, { code: "KST_ATTACHED_PROGRAM_START_FAILED" }> {
  return Object.freeze({
    code: "KST_ATTACHED_PROGRAM_START_FAILED",
    fault: "system",
    repairId: "reload-current-release",
    message: `attached program ${entry.programId} could not start on this page (${reason})`,
    params: Object.freeze({
      programId: entry.programId,
      revisionId: entry.revisionId,
      reason,
      causes: Object.freeze([...causes]),
    }),
  });
}

function refusal(
  entry: AttachmentEntryV1,
  operationId: string,
  reason: Extract<
    AttachmentPageDiagnosticV1,
    { code: "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE" }
  >["params"]["reason"],
): AttachmentPageDiagnosticV1 {
  return Object.freeze({
    code: "KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE",
    fault: "user",
    repairId: "repair-attached-program",
    message: `attachment operation ${operationId} of ${entry.programId} cannot activate on this page (${reason})`,
    params: Object.freeze({
      programId: entry.programId,
      revisionId: entry.revisionId,
      operationId,
      reason,
    }),
  });
}

function updateDiagnostic(
  entry: AttachmentEntryV1,
  runningRevisionId: string,
  reason: "update-refused" | "update-failed",
  causes: readonly string[],
): AttachmentPageDiagnosticV1 {
  return Object.freeze({
    code: "KST_ATTACHED_PROGRAM_UPDATE_REFUSED",
    fault: "user",
    repairId: "repair-attached-program",
    message: `attached program ${entry.programId} could not update in place to ${entry.revisionId} (${reason}); it still runs ${runningRevisionId}`,
    params: Object.freeze({
      programId: entry.programId,
      revisionId: entry.revisionId,
      runningRevisionId,
      reason,
      causes: Object.freeze([...causes]),
    }),
  });
}

function causeOf(value: unknown): string {
  const origin = runtimeErrorOrigin(value);
  if (origin !== undefined) return origin.code;
  if (typeof value === "object" && value !== null) {
    const code = (value as { readonly code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    if (value instanceof Error) return value.name;
  }
  return "unknown";
}

/** A failed update or refresh result's cause: the value it threw, else its first diagnostic. */
function resultCause(result: Extract<ClientInterpreterUpdateResult, { ok: false }>): string {
  return result.cause !== undefined
    ? causeOf(result.cause)
    : (result.diagnostics[0]?.code ?? "unknown");
}

function environmentFailure(
  entry: AttachmentEntryV1,
  phase: AttachmentEnvironmentPhaseV1,
  cause: unknown,
  stopCode: string | null,
  code = causeOf(cause),
): AttachmentPageDiagnosticV1 {
  return Object.freeze({
    code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
    fault: "user",
    repairId: "repair-attached-program",
    message: `attached program ${entry.programId} failed in one owner (${phase}: ${code}); its environment there was disposed`,
    params: Object.freeze({
      programId: entry.programId,
      revisionId: entry.revisionId,
      phase,
      stopCode: stopCode ?? "none",
      cause: code,
    }),
  });
}

/**
 * KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS: the base renders an environment's host twice at its position, so no single
 * successor continues it; the environment is disposed as a failing owner.
 */
function ownerAmbiguous(entry: AttachmentEntryV1): AttachmentPageDiagnosticV1 {
  return Object.freeze({
    code: "KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS",
    fault: "user",
    repairId: "render-attachment-host-once",
    message: `attached program ${entry.programId} failed in one owner (refresh): the base renders its host twice at one position, so no single successor continues its environment; it was disposed`,
    params: Object.freeze({
      programId: entry.programId,
      revisionId: entry.revisionId,
      phase: "refresh",
    }),
  });
}

/**
 * KST_ATTACHED_PROGRAM_CONTINUITY_LOST: nothing threw, but an environment (`host-rerun`, `host-dropped`) or its
 * placements (`repeated-element`) did not continue across a change of its host and start fresh.
 */
function continuityLost(
  entry: AttachmentEntryV1,
  cause: AttachmentContinuityCauseV1,
): AttachmentPageDiagnosticV1 {
  return Object.freeze({
    code: "KST_ATTACHED_PROGRAM_CONTINUITY_LOST",
    fault: "user",
    repairId: null,
    message:
      cause === "repeated-element"
        ? `attached program ${entry.programId} reopened its placements at a repeated element in one owner (placement: ${cause}): the base re-ran that host; the placements render afresh, the environment keeps running`
        : `attached program ${entry.programId} closed its environment in one owner (refresh: ${cause}): no successor of that host continues it; it reopens fresh on the accepted base, with its state reset`,
    params: Object.freeze({
      programId: entry.programId,
      revisionId: entry.revisionId,
      phase: cause === "repeated-element" ? "placement" : "refresh",
      cause,
    }),
  });
}

// ── Public surface ──────────────────────────────────────────────────────────────────────────────

export type ProgramAttachmentEventV1 =
  /**
   * One environment (one owner) was disposed after a failure or a refused operation
   * (KST_ATTACHED_PROGRAM_OWNER_FAILED, KST_ATTACHED_PROGRAM_OWNER_AMBIGUOUS), or closed because no successor continues its host (KST_ATTACHED_PROGRAM_CONTINUITY_LOST
   * `host-rerun`, `host-dropped`), or its placements at a repeated element reopened
   * (`repeated-element`; it keeps running).
   */
  | { readonly kind: "environment-failed"; readonly diagnostic: AttachmentPageDiagnosticV1 }
  /**
   * The number of live interpreted elements refusing one operation for one reason (KST_ATTACHMENT_OPERATION_REFUSED_ON_PAGE
   * `no-dispatcher`, `skeleton-mismatch`) changed; 0 when none is left. Those elements keep their
   * native output and dispatch; their environments keep running.
   */
  | {
      readonly kind: "elements-refused";
      readonly diagnostic: AttachmentPageDiagnosticV1;
      readonly elements: number;
    }
  /**
   * A callback or `await` continuation of a run an in-place update or settled reveal retired was
   * refused (KST_INTERPRETER_EVALUATION_INVALID) and did not run; the environment keeps running.
   */
  | { readonly kind: "callback-refused"; readonly diagnostic: AttachmentPageDiagnosticV1 }
  /** The attachment stopped (no successor image, or its operations no longer resolve); every environment is gone. */
  | { readonly kind: "stopped"; readonly diagnostic: AttachmentPageDiagnosticV1 };

export interface ProgramAttachmentInputV1 {
  readonly image: ProgramClientImagePort;
  readonly dispatch?: ProgramClientCrossHostDispatchPort;
  /** The selection entry this message was issued for. */
  /**
   * Units the page still holds by the issuer's ids: a fresh open from a message issued against the
   * record a running attachment of the program runs (a replace) takes them from here.
   */
  readonly retained?: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
  readonly entry: AttachmentEntryV1;
  /**
   * The support tables of the client image `releaseImageId` (the one the page runs). An entry
   * whose anchors sit in a declaration the image runs interpreted needs none: it runs on the
   * registrations `image.interpretedAttachmentBase` names (the header's INTERPRETED BASES).
   */
  readonly supportTables: (releaseImageId: string) => AttachmentSupportTablesV1 | undefined;
  /** Called at a microtask, never during a render or a reveal. A throw is ignored. */
  readonly onEvent: (event: ProgramAttachmentEventV1) => void;
}

/** An in-place update of every environment, prepared and not yet visible to the caller's commit. */
export type ProgramAttachmentUpdateBeginV1 =
  | { readonly ok: true; commit(): void; abort(): void }
  | { readonly ok: false; readonly diagnostics: readonly AttachmentPageDiagnosticV1[] };

/** Another revision, bound and qualified against the running image for an in-place update. */
export interface PreparedProgramAttachmentRevisionV1 {
  readonly activationId: string;
  readonly programRevisionId: string;
  /** False once the image moved, a reveal is open, or the attachment detached. */
  valid(): boolean;
  /** Prepare every live environment's update (`beginUpdate`); all or none. */
  begin(): ProgramAttachmentUpdateBeginV1;
}

export type ProgramAttachmentRevisionResultV1 =
  | { readonly ok: true; readonly revision: PreparedProgramAttachmentRevisionV1 }
  | { readonly ok: false; readonly diagnostics: readonly AttachmentPageDiagnosticV1[] };

export interface ProgramAttachmentV1 {
  /** The activation whose cross-host cells the running revision dispatches through. */
  readonly activationId: string;
  readonly programRevisionId: string;
  /** The NF record every environment runs: the basis a revision request names. */
  readonly recordId: string;
  /** The units of `recordId`, by the issuer's ids. */
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
  /** Live environments (owners) right now. */
  environments(): number;
  /** Idempotent. Restores native dispatch and removes every placement; native output is untouched. */
  detach(): void;
  /**
   * Settle against the image now installed and `entry`, the selection entry of the same revision
   * installed with it (see the header's SETTLEMENT). Synchronous.
   */
  settle(entry: AttachmentEntryV1): void;
  /**
   * Hold the attachment (the header's HOLD) until the returned release, called once; holds nest,
   * and an open preview holds as well. `settle` while held only records its entry.
   */
  hold(): () => void;
  /**
   * Bind and install `message`, a successor message of `entry`'s revision issued against
   * `recordId`, for an in-place update.
   */
  prepareRevision(
    message: ProgramClientSuccessorMessage,
    entry: AttachmentEntryV1,
  ): Promise<ProgramAttachmentRevisionResultV1>;
}

/** A program bound, qualified and resolved, not yet activated anywhere. */
export interface PreparedProgramAttachmentV1 {
  readonly activationId: string;
  readonly programRevisionId: string;
  /** False once the image it was prepared against was superseded, or after `commit`/`abort`. */
  valid(): boolean;
  /** Activate in every matching native owner. */
  commit(): ProgramAttachmentV1;
  abort(): void;
}

export type ProgramAttachmentResultV1 =
  | { readonly ok: true; readonly attachment: ProgramAttachmentV1 }
  | { readonly ok: false; readonly diagnostics: readonly AttachmentPageDiagnosticV1[] };

export type PreparedProgramAttachmentResultV1 =
  | { readonly ok: true; readonly prepared: PreparedProgramAttachmentV1 }
  | { readonly ok: false; readonly diagnostics: readonly AttachmentPageDiagnosticV1[] };

// ── Resolution ──────────────────────────────────────────────────────────────────────────────────

type InsertOperation = {
  readonly op: AttachmentOperationV1;
  readonly kind: "insert";
  readonly side: "before" | "after";
  readonly placement: AttachmentPlacementCase;
  /** The retained-element slot on ESM; null on an interpreted base. */
  readonly element: number | null;
  /** `siteKey` of the anchor: an interpreted element record's `key`. */
  readonly anchor: string;
  readonly entryId: string;
  readonly order: readonly [number, string, string];
};
type HandlerOperation = {
  readonly op: AttachmentOperationV1;
  readonly kind: "handler";
  /** The handler slot on ESM; null on an interpreted base. */
  readonly handler: number | null;
  readonly anchor: string;
  /** The DOM event (`click` for `onClick`), as an interpreted element records its dispatcher. */
  readonly event: string;
  readonly localName: string;
};
type ResolvedOperation = InsertOperation | HandlerOperation;

/** The one host of an entry: an ESM registration ordinal, or an interpreted host's site. */
type ResolvedHost =
  | { readonly kind: "esm"; readonly slot: string; readonly host: number }
  | { readonly kind: "interpreted"; readonly site: AuthoredSiteRef; readonly key: string };

interface Resolution {
  readonly host: ResolvedHost;
  readonly inserts: readonly InsertOperation[];
  readonly handlers: readonly HandlerOperation[];
}

function declarationSlotOf(ref: AuthoredSiteRef): string | null {
  const container = ref.container;
  if (container.kind !== "declaration" || container.declaration.scope !== "module") return null;
  return `${container.declaration.modulePath}#${container.declaration.localName}`;
}

/** The placement cases an interpreted element's skeleton can confirm, per side. */
const INTERPRETED_PLACEMENTS = Object.freeze({
  before: new Set<string>(["static-sibling"]),
  after: new Set<string>(["static-sibling", "parent-tail"]),
});

/**
 * Resolve `entry` against the image's tables, or, when `interpreted` runs its first anchor's
 * declaration, against nothing: an interpreted anchor resolves to element records by site ref when
 * an environment opens (the header's INTERPRETED BASES). On an interpreted base every anchor must
 * sit in that declaration, and the host in it (`multi-host` otherwise; admission's KST_ATTACHED_PROGRAM_SPANS_HOSTS).
 */
function resolveOperations(
  entry: AttachmentEntryV1,
  tables: AttachmentSupportTablesV1 | undefined,
  view: NfRecordView,
  interpreted: InterpretedAttachmentBaseV1 | undefined,
):
  | { readonly ok: true; readonly resolution: Resolution }
  | { readonly ok: false; readonly diagnostics: readonly AttachmentPageDiagnosticV1[] } {
  const refusals: AttachmentPageDiagnosticV1[] = [];
  const operations: ResolvedOperation[] = [];
  const support = pageSupportOf(tables);
  const first = entry.operations[0];
  const firstSlot = first === undefined ? null : declarationSlotOf(first.anchor);
  const onInterpreted = firstSlot !== null && interpreted?.runs(firstSlot) === true;
  /** The host's own declaration: a `For` row's, or the module of a component's declaration row. */
  const hostIn = (slot: string): boolean => {
    const container = entry.host.container;
    return container.kind === "module"
      ? slot.startsWith(`${container.modulePath}#`)
      : declarationSlotOf(entry.host) === slot;
  };
  let host: ResolvedHost | undefined = onInterpreted
    ? { kind: "interpreted", site: entry.host, key: siteKey(entry.host) }
    : undefined;
  for (const op of entry.operations) {
    const slot = declarationSlotOf(op.anchor);
    /** The anchor's ESM table row; null on an interpreted base, where admission proved support. */
    let row: AttachmentAnchorSupportViewV1 | null = null;
    if (onInterpreted) {
      if (slot === null || slot !== firstSlot || !hostIn(slot)) {
        refusals.push(
          refusal(entry, op.operationId, slot === null ? "unknown-anchor" : "multi-host"),
        );
        continue;
      }
    } else {
      const answered = support.anchor(op.anchor);
      if ("refused" in answered) {
        refusals.push(refusal(entry, op.operationId, answered.refused));
        continue;
      }
      if (answered.host === null) {
        refusals.push(refusal(entry, op.operationId, "unsupported"));
        continue;
      }
      // An answered anchor sits in a module-level declaration.
      if (
        host !== undefined &&
        (host.kind !== "esm" || host.slot !== slot || host.host !== answered.host)
      ) {
        refusals.push(refusal(entry, op.operationId, "multi-host"));
        continue;
      }
      host ??= { kind: "esm", slot: slot!, host: answered.host };
      row = answered;
    }
    const anchor = siteKey(op.anchor);
    if (op.kind === "replace-handler") {
      let handler: number | null = null;
      if (row !== null) {
        const support = row.handlers.find((handler) => handler.event === op.event);
        if (support === undefined || !("handler" in support)) {
          refusals.push(refusal(entry, op.operationId, "unsupported"));
          continue;
        }
        handler = support.handler;
      }
      // The export name resolves through the module's export table: `export { real as edit }`
      // runs `real`, never a local that happens to be named `edit`.
      const localName = view.modules
        .find((module) => module.path === op.entry.modulePath)
        ?.exports.find((row) => row.exportName === op.entry.exportName)?.localName;
      const owned =
        localName !== undefined &&
        view.partition.owned.some(
          (cell) => cell.modulePath === op.entry.modulePath && cell.localName === localName,
        );
      if (!owned) {
        refusals.push(refusal(entry, op.operationId, "entry-missing"));
        continue;
      }
      operations.push({
        op,
        kind: "handler",
        handler,
        anchor,
        event: op.event.slice(2).toLowerCase(),
        localName,
      });
      continue;
    }
    const side = op.kind === "insert-before" ? "before" : "after";
    if (row !== null) {
      const position = row[side];
      if (
        !("placement" in position) ||
        position.placement !== op.placement ||
        row.element === null
      ) {
        refusals.push(refusal(entry, op.operationId, "unsupported"));
        continue;
      }
    } else if (!INTERPRETED_PLACEMENTS[side].has(op.placement)) {
      refusals.push(refusal(entry, op.operationId, "unsupported"));
      continue;
    }
    const programEntry = view.partition.entries.find(
      (candidate) =>
        candidate.modulePath === op.entry.modulePath &&
        candidate.exportName === op.entry.exportName,
    );
    if (programEntry === undefined) {
      refusals.push(refusal(entry, op.operationId, "entry-missing"));
      continue;
    }
    operations.push({
      op,
      kind: "insert",
      side,
      placement: op.placement,
      element: row?.element ?? null,
      anchor,
      entryId: programEntry.entryId,
      order: [op.priority, entry.programId, op.operationId],
    });
  }
  if (refusals.length > 0 || host === undefined) {
    return {
      ok: false,
      diagnostics: Object.freeze(
        refusals.length > 0
          ? refusals
          : [refusal(entry, entry.operations[0]?.operationId ?? "", "unsupported")],
      ),
    };
  }
  operations.sort(
    (left, right) =>
      left.op.priority - right.op.priority ||
      (left.op.operationId < right.op.operationId
        ? -1
        : left.op.operationId > right.op.operationId
          ? 1
          : 0),
  );
  return {
    ok: true,
    resolution: Object.freeze({
      host,
      inserts: Object.freeze(
        operations.filter((op): op is InsertOperation => op.kind === "insert"),
      ),
      handlers: Object.freeze(
        operations.filter((op): op is HandlerOperation => op.kind === "handler"),
      ),
    }),
  };
}

/**
 * Whether an interpreted element's skeleton facts confirm `op`'s placement: an element child of
 * an intrinsic parent in its template without a parent spread, last exactly when the placement is
 * `parent-tail`.
 */
function skeletonConfirms(skeleton: InterpretedAttachmentSkeletonV1, op: InsertOperation): boolean {
  const parent = skeleton.parent;
  // An element child means its parent has no marker-less (sole) hole.
  if (parent === null || parent.spread || parent.slots[skeleton.index] !== "element") return false;
  return (
    op.side === "before" ||
    (op.placement === "parent-tail") === (skeleton.index === parent.slots.length - 1)
  );
}

// ── Placement ranges, shared by every attachment in this document ──────────────────────────────

interface PlacementRange {
  readonly order: readonly [number, string, string];
  readonly start: Comment;
  readonly end: Comment;
}

/** Live ranges beside each target element, per side, in selection order. */
const rangesByTarget = new WeakMap<Node, { before: PlacementRange[]; after: PlacementRange[] }>();

function compareOrder(
  left: readonly [number, string, string],
  right: readonly [number, string, string],
): number {
  return (
    left[0] - right[0] ||
    (left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0) ||
    (left[2] < right[2] ? -1 : left[2] > right[2] ? 1 : 0)
  );
}

/** The nodes of `range`, markers included, in document order. */
function rangeNodes(range: PlacementRange): Node[] {
  const nodes: Node[] = [];
  for (let node: Node | null = range.start; node !== null; node = node.nextSibling) {
    nodes.push(node);
    if (node === range.end) return nodes;
  }
  // A detached start marker: only the markers are known.
  return [range.start, range.end];
}

/** Insert `nodes` beside `target`, ordered among the other ranges on that side; false without a parent. */
function placeRange(
  target: Node,
  side: "before" | "after",
  range: PlacementRange,
  nodes: readonly Node[],
): boolean {
  const parent = target.parentNode;
  if (parent === null) return false;
  let lists = rangesByTarget.get(target);
  if (lists === undefined) rangesByTarget.set(target, (lists = { before: [], after: [] }));
  const list = lists[side];
  let index = list.findIndex((other) => compareOrder(range.order, other.order) < 0);
  if (index === -1) index = list.length;
  const reference =
    side === "before"
      ? index < list.length
        ? list[index]!.start
        : target
      : index > 0
        ? list[index - 1]!.end.nextSibling
        : target.nextSibling;
  for (const node of nodes) parent.insertBefore(node, reference);
  list.splice(index, 0, range);
  return true;
}

function forgetRange(target: Node, side: "before" | "after", range: PlacementRange): void {
  const list = rangesByTarget.get(target)?.[side];
  const at = list?.indexOf(range) ?? -1;
  if (at !== -1) list!.splice(at, 1);
}

/** Open a marked range beside `target`, ordered among the other ranges on that side. */
function openRange(
  target: Node,
  side: "before" | "after",
  order: readonly [number, string, string],
): PlacementRange | undefined {
  const document = target.ownerDocument;
  if (document === null) return undefined;
  const range: PlacementRange = {
    order,
    start: document.createComment(""),
    end: document.createComment(""),
  };
  return placeRange(target, side, range, [range.start, range.end]) ? range : undefined;
}

/** Remove a range's nodes, markers included, and forget it. Idempotent. */
function closeRange(target: Node, side: "before" | "after", range: PlacementRange): void {
  forgetRange(target, side, range);
  const parent = range.start.parentNode;
  if (parent === null) return;
  for (const node of rangeNodes(range)) if (node.parentNode === parent) parent.removeChild(node);
}

// ── Attach ──────────────────────────────────────────────────────────────────────────────────────

/** What activation reads of a host registration: an ESM `_$attach` instance or an interpreted host. */
type NativeHostView = AttachmentInstanceView | InterpretedAttachmentHostV1;
/** What a placement sits beside: an ESM retained element or an interpreted element record. */
type AnchoredElementView = RetainedElementView | InterpretedAttachmentElementV1;

/** The interpreted host `instance` is, or undefined for an ESM instance. */
const interpretedHostOf = (instance: NativeHostView): InterpretedAttachmentHostV1 | undefined =>
  "records" in instance ? instance : undefined;

interface Placement {
  readonly env: Environment;
  op: InsertOperation;
  /** The element the range sits beside; another one after a move. */
  element: AnchoredElementView;
  readonly range: PlacementRange;
  /** The placement root's owner, under which the insert is (re)mounted. */
  owner: unknown;
  view: unknown;
  disposeRoot: (() => void) | undefined;
  disposeInsert: (() => void) | undefined;
  /** The element's native owner went during a reveal: the settlement moves or closes it. */
  orphaned: boolean;
  closed: boolean;
}

interface Environment {
  /** The native instance it runs in; its successor after a settled reveal. */
  instance: NativeHostView;
  /** ESM: `instance.scope()`, read on the first scope access after each (re)pairing. */
  accessor: object | undefined;
  /**
   * ESM: narrowed scopes by operation id; they read through `instance`, so they never change.
   * An interpreted element's narrowed scopes are kept with the element (`elementScopes`).
   */
  readonly scopes: Map<string, object>;
  readonly placements: Set<Placement>;
  /** ESM: installed replacements, each as the function that removes it if still installed. */
  readonly handlers: Set<() => void>;
  /** Interpreted: the same per element record, dropped when the record is released. */
  readonly elementHandlers: Map<InterpretedAttachmentElementV1, Set<() => void>>;
  /** Interpreted: records whose release this environment watches (once each). */
  readonly watched: WeakSet<InterpretedAttachmentElementV1>;
  /**
   * Interpreted: elements this environment handed narrowed scopes for, kept through a reveal so a
   * move can carry their scopes to the successor elements (`carryScopes`).
   */
  scoped: Set<InterpretedAttachmentElementV1>;
  /** ESM: stable dispatch wrappers by operation id; the entry functions every wrapper calls. */
  readonly wrappers: Map<string, (...args: unknown[]) => unknown>;
  readonly entries: Map<string, (...args: unknown[]) => unknown>;
  program: ClientInterpreterInstance | undefined;
  disposeRoot: (() => void) | undefined;
  /**
   * Set at the first failure: its handlers are cleared at once and nothing more is placed or
   * installed; disposal follows at the next microtask and removes it from `environments`.
   */
  failed: boolean;
  disposed: boolean;
  /** The native owner went during a reveal: the settlement pairs it with a successor or disposes it. */
  orphaned: boolean;
  /**
   * Interpreted: orphaned and its token held for a later claim (the header's INTERPRETED
   * CONTINUITY): placements kept, no replacement installed, not settled until claimed or dropped.
   */
  held: boolean;
  /** Set while the settlement prepares (or aborts) this environment's refresh. */
  refreshing: boolean;
  /**
   * An in-place revision update committed while this environment was orphaned or held: it still
   * runs `from` and takes the update once it continues on a successor host, its scopes carried
   * (the header's HOLD).
   */
  pending:
    | { readonly update: ClientInterpreterInstanceUpdate; readonly from: Resolution }
    | undefined;
}

interface Revision {
  readonly entry: AttachmentEntryV1;
  readonly binding: ProgramClientBinding;
  /** The installed record: execution, view, host registry and origins. */
  readonly prepared: PreparedInterpreterInstance;
  /** The record's units, retained for the next revision's message. */
  readonly units: ReadonlyMap<NfUnitId, DecodedNfUnitV1>;
  readonly resolution: Resolution;
}

interface Context {
  readonly web: ClientSolidWeb;
  readonly port: AttachmentPortFunctions;
  readonly store: AttachmentStore;
  readonly input: ProgramAttachmentInputV1;
  readonly revision: Revision;
  /** The image's interpreted application instance; undefined when it runs none. */
  readonly interpreted: InterpretedAttachmentBaseV1 | undefined;
}

type Refusal = { readonly ok: false; readonly diagnostics: readonly AttachmentPageDiagnosticV1[] };

/** Bind, install and resolve one selection entry's successor message; nothing activates until `commit`. */
export async function prepareProgramAttachment(
  message: ProgramClientSuccessorMessage,
  input: ProgramAttachmentInputV1,
): Promise<PreparedProgramAttachmentResultV1> {
  const entry = input.entry;
  const refuse = (
    reason: Extract<
      AttachmentPageDiagnosticV1,
      { code: "KST_ATTACHED_PROGRAM_START_FAILED" }
    >["params"]["reason"],
    causes: readonly string[],
  ): Refusal => ({
    ok: false,
    diagnostics: Object.freeze([attachmentStartDiagnosticV1(entry, reason, causes)]),
  });
  const bound = await prepareProgramClientSuccessor(message, {
    image: input.image,
    ...(input.dispatch === undefined ? {} : { dispatch: input.dispatch }),
    ...(input.retained === undefined ? {} : { retained: input.retained }),
  });
  if (!bound.ok)
    return refuse(
      "bind",
      bound.diagnostics.map((row) => row.code),
    );
  const binding = bound.binding;
  if (binding.programRevisionId !== entry.revisionId) {
    binding.release();
    return refuse("revision-mismatch", []);
  }
  const installed = input.image.current();
  const library = installed?.library;
  const web = library === undefined ? undefined : clientSolidWebOf(library);
  const port =
    library === undefined
      ? undefined
      : PORT_FUNCTIONS.every((name) => typeof library[name] === "function")
        ? (library as unknown as AttachmentPortFunctions)
        : undefined;
  if (installed === undefined || web === undefined || !web.ok || port === undefined) {
    binding.release();
    return refuse("library-incomplete", web !== undefined && !web.ok ? [web.diagnostic.code] : []);
  }
  // Prepared against this image: any reveal before `commit` makes it stale.
  let stale = false;
  const unsubscribe = binding.onSuperseded(() => {
    stale = true;
  });
  const qualified = await qualifyProgramClientBinding(binding);
  if (!qualified.ok || stale) {
    unsubscribe();
    binding.release();
    return qualified.ok
      ? refuse("superseded", [])
      : refuse(
          "qualify",
          qualified.diagnostics.map((row) => row.code),
        );
  }
  const interpreted = input.image.interpretedAttachmentBase?.(installed.installation);
  const resolved = resolveOperations(
    entry,
    input.supportTables(binding.releaseImageId),
    qualified.prepared.view,
    interpreted,
  );
  if (!resolved.ok) {
    unsubscribe();
    binding.release();
    return { ok: false, diagnostics: resolved.diagnostics };
  }
  let closed = false;
  return {
    ok: true,
    prepared: Object.freeze({
      activationId: binding.activationId,
      programRevisionId: binding.programRevisionId,
      valid: () => !closed && !stale,
      commit(): ProgramAttachmentV1 {
        if (closed || stale)
          throw new TypeError(
            "a prepared attachment commits once, against the image it was prepared for",
          );
        closed = true;
        unsubscribe();
        return activate({
          web: web.web,
          port,
          store: installed.installation as AttachmentStore,
          input,
          interpreted,
          revision: {
            entry,
            binding,
            prepared: qualified.prepared,
            units: qualified.units,
            resolution: resolved.resolution,
          },
        });
      },
      abort(): void {
        if (closed) return;
        closed = true;
        unsubscribe();
        binding.release();
      },
    }),
  };
}

function activate(context: Context): ProgramAttachmentV1 {
  const { web, port, store, input } = context;
  /** The revision every environment runs; an in-place update replaces it. */
  let running: Revision = context.revision;
  const binding = running.binding;
  /**
   * The binding application imports resolve through: the running revision's, or an update
   * target's while that update applies (its re-evaluation may import what only the target names).
   */
  let externalBinding = running.binding;
  /** Update targets' bindings: the attachment follows reveals for them and releases them at detach. */
  const followers = new Set<ProgramClientBinding>();
  /** Environments by the native instance each runs in now. */
  const environments = new Map<NativeHostView, Environment>();
  /** Native instances whose environment failed: they get no other one. */
  const failedOwners = new WeakSet<NativeHostView>();
  /** Held environments by their host's token, for the claim (the header's INTERPRETED CONTINUITY). */
  const heldByToken = new Map<object, Environment>();
  /** Interpreted bases: each element's narrowed scopes by operation id, read through its accessor. */
  const elementScopes = new WeakMap<InterpretedAttachmentElementV1, Map<string, object>>();
  /** Interpreted bases: operations each element refused, so each refusal is reported once. */
  const refusedElements = new WeakMap<InterpretedAttachmentElementV1, Set<string>>();
  let detached = false;
  /** Set while a reveal this attachment followed is not settled: the scope rows it re-ran. */
  let revealing:
    | { readonly touched: Map<string, { readonly modulePath: string; readonly localName: string }> }
    | undefined;
  /** Counts followed reveals; a prepared revision is valid only within the count it saw. */
  let reveals = 0;
  /** Open `hold()`s (the header's HOLD). */
  let holds = 0;
  /** The last settlement asked for while held, and the reveal count then; run when the hold ends. */
  let deferred: { readonly entry: AttachmentEntryV1; readonly at: number } | undefined;
  /**
   * Per server entry, the binding row whose cell dispatches it: an update keeps the cell of an
   * entry its target still names (one cell per entry, as the instance requires) and serves a
   * changed or added entry from the target's binding.
   */
  type CrossHostServer = { readonly binding: ProgramClientBinding; readonly slot: string };
  const crossHostLinks = (of: ProgramClientBinding) => of.crossHostLinks;
  let crossHostServing: ReadonlyMap<string, CrossHostServer> = new Map(
    crossHostLinks(binding).map((link) => [link.entryId, { binding, slot: link.localSlot }]),
  );
  const crossHostFor = (target: ProgramClientBinding): Map<string, CrossHostServer> => {
    const next = new Map<string, CrossHostServer>();
    for (const link of crossHostLinks(target)) {
      if (next.has(link.entryId)) continue;
      next.set(
        link.entryId,
        crossHostServing.get(link.entryId) ?? { binding: target, slot: link.localSlot },
      );
    }
    return next;
  };

  const notify = (event: ProgramAttachmentEventV1): void => {
    queueMicrotask(() => {
      try {
        input.onEvent(event);
      } catch {
        /* a listener cannot affect placement */
      }
    });
  };
  const matchesHost = (instance: NativeHostView): boolean => {
    const host = running.resolution.host;
    return host.kind === "esm"
      ? !("records" in instance) && instance.slot === host.slot && instance.host === host.host
      : "records" in instance && instance.key === host.key;
  };
  /** The interpreted image's registrations; undefined when the image runs none. */
  const registry = context.interpreted?.registry;
  /** Held (the header's HOLD): by `hold()`, or by a preview open on the interpreted base. */
  const holding = (): boolean => holds > 0 || registry?.previewing === true;
  /** Held while an update re-runs owners: what goes now goes for the held update. */
  const heldRerun = (): boolean => holding() && registry?.rerunning === true;
  /** The live registrations of the running host's kind; `matchesHost` narrows them. */
  const hostsNow = (): readonly NativeHostView[] => {
    const host = running.resolution.host;
    return host.kind === "esm"
      ? [...port.liveAttachmentInstances(store)]
      : [...(registry?.hostsAt(host.site) ?? [])];
  };

  /** Run `gone` when `owner` is disposed. */
  const watch = (owner: unknown, gone: () => void): void => {
    if (owner === null || owner === undefined) return;
    web.runWithOwner(owner, () => web.onCleanup(gone));
  };
  /**
   * A root this attachment owns, outside every native owner, that reads `owner`'s context (the
   * providers around the anchor) as a root created under it would.
   */
  const detachedRoot = <T>(owner: unknown, run: (dispose: () => void) => T): T =>
    web.runWithOwner(null, () =>
      web.createRoot((dispose) => {
        const self = web.getOwner() as { _context?: unknown } | null;
        const context = (owner as { _context?: unknown } | null)?._context;
        if (self !== null && context !== undefined) self._context = context;
        return run(dispose);
      }),
    );

  /**
   * Shape `scope` to a dependency table: a getter per read or call, a setter per assignment,
   * nothing else. Names not in the table are removed, so a dependency an update drops stops being
   * reachable and one it adds becomes readable (see the header's SCOPE).
   */
  const shapeScope = (
    scope: Record<string, unknown>,
    accessor: () => Record<string, unknown>,
    dependencies: readonly AttachmentOperationV1["dependencies"][number][],
  ): void => {
    const wanted = new Map<string, Set<string>>();
    for (const dependency of dependencies) {
      const uses = wanted.get(dependency.binding.name) ?? new Set<string>();
      for (const use of dependency.uses) uses.add(use);
      wanted.set(dependency.binding.name, uses);
    }
    for (const name of Object.keys(scope)) if (!wanted.has(name)) delete scope[name];
    for (const [name, uses] of wanted) {
      const descriptor: PropertyDescriptor = { enumerable: true, configurable: true };
      if (uses.has("read") || uses.has("call")) descriptor.get = () => accessor()[name];
      if (uses.has("assign"))
        descriptor.set = (value: unknown) => {
          accessor()[name] = value;
        };
      Object.defineProperty(scope, name, descriptor);
    }
  };
  const operationOf = (
    resolution: Resolution,
    operationId: string,
  ): AttachmentOperationV1 | undefined =>
    (
      resolution.inserts.find((op) => op.op.operationId === operationId) ??
      resolution.handlers.find((op) => op.op.operationId === operationId)
    )?.op;
  /**
   * Re-shape every scope the environment handed out to the union of `resolutions`' operations:
   * one resolution once settled; the running and the target one while an update applies, since
   * the adapter re-runs the target's bodies and, when they fail, the running ones inside `begin`.
   */
  const reshapeScopes = (environment: Environment, ...resolutions: readonly Resolution[]): void => {
    const reshape = (scopes: Map<string, object>, accessor: () => Record<string, unknown>) => {
      for (const [operationId, scope] of scopes) {
        shapeScope(
          scope as Record<string, unknown>,
          accessor,
          resolutions.flatMap(
            (resolution) => operationOf(resolution, operationId)?.dependencies ?? [],
          ),
        );
      }
    };
    reshape(environment.scopes, environmentAccessor(environment));
    const host = interpretedHostOf(environment.instance);
    if (host === undefined) return;
    for (const record of host.records) {
      const scopes = elementScopes.get(record);
      if (scopes !== undefined) reshape(scopes, elementAccessor(record));
    }
  };
  /** ESM: the environment's accessor, read on first use after each (re)pairing. */
  const environmentAccessor = (environment: Environment) => (): Record<string, unknown> =>
    (environment.accessor ??= (environment.instance as AttachmentInstanceView).scope()) as Record<
      string,
      unknown
    >;
  /** Interpreted: the accessor of the element an operation is attached to. */
  const elementAccessor = (record: InterpretedAttachmentElementV1) => (): Record<string, unknown> =>
    record.accessor() as Record<string, unknown>;

  /**
   * The operation's scope, shaped to its dependency table: one object per operation and
   * environment on ESM, per operation and element on an interpreted base (`element`).
   */
  const scopeFor = (
    environment: Environment,
    op: AttachmentOperationV1,
    element?: InterpretedAttachmentElementV1,
  ): object => {
    let scopes = environment.scopes;
    if (element !== undefined) {
      const own = elementScopes.get(element);
      if (own === undefined) elementScopes.set(element, (scopes = new Map()));
      else scopes = own;
      if (!environment.scoped.has(element)) {
        environment.scoped.add(element);
        // An element its own app removes is forgotten; one a reveal releases waits for the move.
        watch(element.owner, () => {
          if (revealing === undefined && !environment.held && !heldRerun())
            environment.scoped.delete(element);
        });
      }
    }
    let scope = scopes.get(op.operationId);
    if (scope !== undefined) return scope;
    const narrowed: Record<string, unknown> = {};
    shapeScope(
      narrowed,
      element === undefined ? environmentAccessor(environment) : elementAccessor(element),
      op.dependencies,
    );
    scope = narrowed;
    scopes.set(op.operationId, scope);
    return scope;
  };

  const clearHandlers = (environment: Environment): void => {
    for (const clear of environment.handlers) clear();
    environment.handlers.clear();
    for (const clears of environment.elementHandlers.values()) for (const clear of clears) clear();
    environment.elementHandlers.clear();
  };

  /** Live interpreted elements refusing each operation, by `operationId` and reason. */
  const refusing = new Map<
    string,
    {
      readonly operationId: string;
      readonly reason: "no-dispatcher" | "skeleton-mismatch";
      readonly records: Set<InterpretedAttachmentElementV1>;
      /** The count the page last heard. */
      reported: number;
    }
  >();
  let refusalReport = false;
  /** Report every changed refusal count at the next microtask, once however many changes. */
  const reportRefusals = (): void => {
    if (refusalReport) return;
    refusalReport = true;
    queueMicrotask(() => {
      refusalReport = false;
      if (detached) return;
      for (const row of refusing.values()) {
        const elements = row.records.size;
        if (elements === row.reported) continue;
        row.reported = elements;
        notify({
          kind: "elements-refused",
          diagnostic: refusal(running.entry, row.operationId, row.reason),
          elements,
        });
      }
    });
  };

  /** One interpreted element refuses one operation: counted while it lives, once per element. */
  const refuseElement = (
    record: InterpretedAttachmentElementV1,
    operationId: string,
    reason: "no-dispatcher" | "skeleton-mismatch",
  ): void => {
    let refused = refusedElements.get(record);
    if (refused === undefined) refusedElements.set(record, (refused = new Set()));
    if (refused.has(operationId)) return;
    refused.add(operationId);
    const key = `${operationId}\0${reason}`;
    let row = refusing.get(key);
    if (row === undefined)
      refusing.set(key, (row = { operationId, reason, records: new Set(), reported: 0 }));
    const records = row.records;
    records.add(record);
    watch(record.owner, () => {
      if (records.delete(record)) reportRefusals();
    });
    reportRefusals();
  };

  /** An environment that goes stops counting its host's refusing elements. */
  const forgetRefusals = (environment: Environment): void => {
    for (const row of refusing.values())
      for (const record of row.records)
        if (record.host === environment.instance && row.records.delete(record)) reportRefusals();
  };

  /** Whether `record`'s skeleton confirms `op`'s placement; a mismatch is reported. */
  const confirms = (op: InsertOperation, record: InterpretedAttachmentElementV1): boolean => {
    if (skeletonConfirms(record.skeleton, op)) return true;
    refuseElement(record, op.op.operationId, "skeleton-mismatch");
    return false;
  };

  /** The elements `op` places at in the environment's host, in creation order. */
  const elementsFor = (environment: Environment, op: InsertOperation): AnchoredElementView[] => {
    const host = interpretedHostOf(environment.instance);
    if (host === undefined)
      return op.element === null
        ? []
        : [...((environment.instance as AttachmentInstanceView).r ?? [])].filter(
            (element) => element.slot === op.element,
          );
    return op.element !== null
      ? []
      : [...host.elementsAt(op.op.anchor)].filter((record) => confirms(op, record));
  };

  const closePlacement = (placement: Placement): void => {
    if (placement.closed) return;
    placement.closed = true;
    placement.env.placements.delete(placement);
    const root = placement.disposeRoot;
    placement.disposeRoot = undefined;
    placement.disposeInsert = undefined;
    try {
      root?.();
    } finally {
      closeRange(placement.element.node, placement.op.side, placement.range);
    }
  };

  /**
   * Dispose one environment: handlers, then placements and the environment root inside the
   * instance's own disposal walk, which completes whatever a cleanup throws and reports the first
   * throw (KST_PROGRAM_CLIENT_INSTANCE_STOPPED `cleanup-failed`); then the placements' ranges leave the document. A throw is
   * possible only without an instance, and only after every step ran.
   */
  const dispose = (environment: Environment): void => {
    if (environment.disposed) return;
    environment.disposed = true;
    unhold(environment);
    if (environments.get(environment.instance) === environment)
      environments.delete(environment.instance);
    clearHandlers(environment);
    forgetRefusals(environment);
    const placements = [...environment.placements];
    environment.placements.clear();
    const owners: (() => void)[] = [];
    for (const placement of placements) {
      placement.closed = true;
      if (placement.disposeRoot !== undefined) owners.push(placement.disposeRoot);
      placement.disposeRoot = undefined;
      placement.disposeInsert = undefined;
    }
    if (environment.disposeRoot !== undefined) owners.push(environment.disposeRoot);
    environment.disposeRoot = undefined;
    let failure: { readonly error: unknown } | undefined;
    try {
      const program = environment.program;
      if (program !== undefined && !program.disposed) program.dispose(owners);
      else
        for (const owner of owners) {
          try {
            owner();
          } catch (error) {
            failure ??= { error };
          }
        }
    } finally {
      for (const placement of placements)
        closeRange(placement.element.node, placement.op.side, placement.range);
    }
    if (failure !== undefined) throw failure.error;
  };
  /** Dispose without a throw escaping: a throwing cleanup reports itself (KST_PROGRAM_CLIENT_INSTANCE_STOPPED `cleanup-failed`). */
  const disposeQuietly = (environment: Environment): void => {
    try {
      dispose(environment);
    } catch (error) {
      notify({
        kind: "environment-failed",
        diagnostic: environmentFailure(running.entry, "cleanup", error, null),
      });
    }
  };

  /** Contain one failure: native dispatch at once, the rest at the next microtask, reported once. */
  const fail = (environment: Environment, diagnostic: AttachmentPageDiagnosticV1): void => {
    if (environment.failed || environment.disposed) return;
    environment.failed = true;
    failedOwners.add(environment.instance);
    clearHandlers(environment);
    queueMicrotask(() => disposeQuietly(environment));
    notify({ kind: "environment-failed", diagnostic });
  };
  /** Contain one failure outside any render: everything goes now. */
  const failNow = (environment: Environment, diagnostic: AttachmentPageDiagnosticV1): void => {
    if (environment.failed || environment.disposed) return;
    environment.failed = true;
    failedOwners.add(environment.instance);
    disposeQuietly(environment);
    notify({ kind: "environment-failed", diagnostic });
  };
  /**
   * Close an environment no successor of its host continues, reported (KST_ATTACHED_PROGRAM_CONTINUITY_LOST `host-rerun`, or
   * `host-dropped` for a held one); a host at its site opens a fresh one. Never silent: state is
   * lost here.
   */
  const closeRerun = (
    environment: Environment,
    cause: "host-rerun" | "host-dropped" = "host-rerun",
  ): void => {
    if (environment.failed || environment.disposed) return;
    disposeQuietly(environment);
    notify({ kind: "environment-failed", diagnostic: continuityLost(running.entry, cause) });
  };
  /**
   * Hold an orphaned interpreted environment whose token the adapter holds: its placements stay,
   * its replacements go (dispatch returns to the base) until a render claims the token.
   */
  const holdEnvironment = (environment: Environment): void => {
    environment.held = true;
    heldByToken.set(environment.instance.continuity(), environment);
    clearHandlers(environment);
  };
  /** The environment no longer waits for a claim: it continues, or it closed. */
  const unhold = (environment: Environment): void => {
    if (!environment.held) return;
    environment.held = false;
    const token = environment.instance.continuity();
    if (heldByToken.get(token) === environment) heldByToken.delete(token);
  };

  /** Mount the placement's insert between its markers; `initial` are the nodes already there. */
  const mountInsert = (placement: Placement, initial: readonly Node[] | undefined): void => {
    placement.disposeInsert?.();
    placement.disposeInsert = undefined;
    const parent = placement.range.end.parentNode;
    if (parent === null) return;
    // The served library's `insert` treats an empty initial run as unknown and scans back from the
    // marker for the native host's live run, which would claim (and replace) the range's own start
    // marker. Always hand it the run between the markers, opening an empty text node as Solid does.
    let run = initial === undefined ? [] : [...initial];
    if (run.length === 0)
      run = [parent.insertBefore(parent.ownerDocument!.createTextNode(""), placement.range.end)];
    web.runWithOwner(placement.owner, () =>
      web.createRoot((disposeInsert) => {
        placement.disposeInsert = disposeInsert;
        web.insert(parent, () => placement.view, placement.range.end, run);
      }),
    );
  };

  const elementGone = (placement: Placement, element: AnchoredElementView): void => {
    if (placement.closed || placement.element !== element) return;
    if (revealing !== undefined || heldRerun()) {
      placement.orphaned = true;
      return;
    }
    try {
      closePlacement(placement);
    } catch (error) {
      fail(placement.env, environmentFailure(running.entry, "cleanup", error, null));
    }
  };

  const place = (
    environment: Environment,
    op: InsertOperation,
    element: AnchoredElementView,
  ): void => {
    if (environment.failed || environment.disposed || environment.program === undefined) return;
    const program = environment.program;
    const range = openRange(element.node, op.side, op.order);
    if (range === undefined) {
      fail(
        environment,
        environmentFailure(
          running.entry,
          "placement",
          new TypeError("the anchor element has no parent"),
          null,
        ),
      );
      return;
    }
    port.markAttachmentPlacementRange(range.start, range.end);
    const placement: Placement = {
      env: environment,
      op,
      element,
      range,
      owner: undefined,
      view: undefined,
      disposeRoot: undefined,
      disposeInsert: undefined,
      orphaned: false,
      closed: false,
    };
    environment.placements.add(placement);
    watch(element.owner, () => elementGone(placement, element));
    try {
      detachedRoot(element.owner, (disposeRoot) => {
        placement.disposeRoot = disposeRoot;
        placement.owner = web.getOwner();
        placement.view = program.render(
          op.entryId,
          scopeFor(
            environment,
            op.op,
            op.element === null ? (element as InterpretedAttachmentElementV1) : undefined,
          ),
          placement,
          // An attached view is its program's entry.
          "entry",
        );
        mountInsert(placement, undefined);
      });
    } catch (error) {
      fail(environment, environmentFailure(running.entry, "placement", error, null));
    }
  };

  /** Move a placement's nodes beside `element` (the successor of its own); nothing re-renders. */
  const movePlacement = (
    placement: Placement,
    op: InsertOperation,
    element: AnchoredElementView,
  ): void => {
    placement.disposeInsert?.();
    placement.disposeInsert = undefined;
    const nodes = rangeNodes(placement.range);
    forgetRange(placement.element.node, placement.op.side, placement.range);
    placement.element = element;
    placement.op = op;
    placement.orphaned = false;
    if (!placeRange(element.node, op.side, placement.range, nodes)) {
      fail(
        placement.env,
        environmentFailure(
          running.entry,
          "placement",
          new TypeError("the anchor element has no parent"),
          null,
        ),
      );
      return;
    }
    watch(element.owner, () => elementGone(placement, element));
    mountInsert(placement, nodes.slice(1, -1));
  };

  /**
   * Interpreted: carry the narrowed scopes `environment` handed out to its new host's elements
   * (the header's INTERPRETED CONTINUITY). Per anchor, the scopes of the one element it had move to
   * the one live successor element at that anchor and read its accessor from now on, wherever the
   * program kept them; scopes at an anchor with more or fewer elements on either side are retired:
   * every read or assignment through them refuses KST_INTERPRETER_EVALUATION_INVALID, never answering from the retired run.
   */
  const carryScopes = (environment: Environment, successor: InterpretedAttachmentHostV1): void => {
    const byAnchor = new Map<string, InterpretedAttachmentElementV1[]>();
    for (const element of environment.scoped) {
      const list = byAnchor.get(element.key);
      if (list === undefined) byAnchor.set(element.key, [element]);
      else list.push(element);
    }
    const carried = new Set<InterpretedAttachmentElementV1>();
    for (const from of byAnchor.values()) {
      const to = from.length === 1 ? [...successor.elementsAt(from[0]!.site)] : [];
      if (to.length === 1) {
        const scopes = elementScopes.get(from[0]!);
        carried.add(to[0]!);
        if (scopes === undefined || from[0] === to[0]) continue;
        elementScopes.delete(from[0]!);
        elementScopes.set(to[0]!, scopes);
        for (const [operationId, scope] of scopes)
          shapeScope(
            scope as Record<string, unknown>,
            elementAccessor(to[0]!),
            operationOf(running.resolution, operationId)?.dependencies ?? [],
          );
        continue;
      }
      for (const element of from) {
        const scopes = elementScopes.get(element);
        if (scopes === undefined || !environment.scoped.has(element)) continue;
        elementScopes.delete(element);
        for (const scope of scopes.values()) retireScope(scope as Record<string, unknown>);
      }
    }
    environment.scoped = carried;
  };
  /** A retired scope: each member refuses KST_INTERPRETER_EVALUATION_INVALID, as a retired run's closure does. */
  const retireScope = (scope: Record<string, unknown>): void => {
    const refuse = (): never => {
      throw new InterpError(
        "KST_INTERPRETER_EVALUATION_INVALID",
        "attachment scope of an element the base re-ran without a successor",
      );
    };
    for (const name of Object.keys(scope))
      Object.defineProperty(scope, name, {
        enumerable: true,
        configurable: true,
        get: refuse,
        set: refuse,
      });
  };

  /**
   * Bring the environment's placements to its instance's retained elements, one per element.
   * `moved`: the environment just continued in a successor host (interpreted placements move only
   * at single-element anchors; the header's INTERPRETED CONTINUITY).
   */
  const reconcilePlacements = (environment: Environment, moved = false): void => {
    const operations = new Set(running.resolution.inserts.map((op) => op.op.operationId));
    for (const placement of [...environment.placements]) {
      if (!operations.has(placement.op.op.operationId)) closePlacement(placement);
    }
    let reopened = false;
    for (const op of running.resolution.inserts) {
      if (environment.failed || environment.disposed) break;
      const elements = elementsFor(environment, op);
      const placements = [...environment.placements].filter(
        (placement) => placement.op.op.operationId === op.op.operationId,
      );
      if (op.element === null) {
        if (reconcileElements(environment, op, elements, placements, moved)) reopened = true;
        continue;
      }
      for (let index = 0; index < Math.max(elements.length, placements.length); index += 1) {
        const element = elements[index];
        const placement = placements[index];
        if (placement === undefined) {
          place(environment, op, element!);
          continue;
        }
        if (element === undefined) {
          closePlacement(placement);
          continue;
        }
        if (placement.op.side !== op.side || compareOrder(placement.op.order, op.order) !== 0) {
          // Another position: render it there afresh.
          closePlacement(placement);
          place(environment, op, element);
          continue;
        }
        if (placement.element !== element || placement.orphaned)
          movePlacement(placement, op, element);
        else placement.op = op;
      }
    }
    if (reopened && !environment.failed && !environment.disposed)
      notify({
        kind: "environment-failed",
        diagnostic: continuityLost(running.entry, "repeated-element"),
      });
  };

  /**
   * Interpreted: pair placements to element records by identity, never by index. A placement whose
   * record is gone or was orphaned closes; a record without one gets a fresh placement rendered
   * with its own scope. In an environment that just `moved` to a successor host, a placement at an
   * anchor with one element before and after moves to the successor element; at a repeated anchor
   * every placement closes and each element gets a fresh one. Returns true when placements
   * reopened that way (reported by the caller).
   */
  const reconcileElements = (
    environment: Environment,
    op: InsertOperation,
    elements: readonly AnchoredElementView[],
    placements: readonly Placement[],
    moved: boolean,
  ): boolean => {
    if (moved && placements.length > 0) {
      const [placement] = placements;
      const element = elements[0];
      if (
        placements.length === 1 &&
        elements.length === 1 &&
        placement!.op.side === op.side &&
        compareOrder(placement!.op.order, op.order) === 0
      ) {
        if (placement!.element !== element || placement!.orphaned)
          movePlacement(placement!, op, element!);
        else placement!.op = op;
        return false;
      }
      for (const placement of placements) closePlacement(placement);
      for (const element of elements) {
        if (environment.failed || environment.disposed) break;
        place(environment, op, element);
      }
      return elements.length > 0 && (placements.length > 1 || elements.length > 1);
    }
    const live = new Set(elements);
    const placed = new Set<AnchoredElementView>();
    for (const placement of placements) {
      const same =
        live.has(placement.element) &&
        !placement.orphaned &&
        placement.op.side === op.side &&
        compareOrder(placement.op.order, op.order) === 0;
      if (!same) closePlacement(placement);
      else {
        placement.op = op;
        placed.add(placement.element);
      }
    }
    for (const element of elements) {
      if (environment.failed || environment.disposed) break;
      if (!placed.has(element)) place(environment, op, element);
    }
    return false;
  };

  /** (Re)install the environment's handler replacements on its instance or its elements. */
  const installHandlers = (environment: Environment): void => {
    clearHandlers(environment);
    const instance = environment.instance;
    const host = interpretedHostOf(instance);
    for (const op of running.resolution.handlers) {
      if (environment.failed || environment.disposed || environment.program === undefined) return;
      if (
        host === undefined &&
        op.handler !== null &&
        (instance as AttachmentInstanceView).dispatches(op.handler) === false
      ) {
        fail(environment, refusal(running.entry, op.op.operationId, "no-dispatcher"));
        return;
      }
      let fn: unknown;
      try {
        fn = environment.program.read(op.op.entry.modulePath, op.localName);
      } catch (error) {
        fail(environment, environmentFailure(running.entry, "handler", error, null));
        return;
      }
      if (typeof fn !== "function") {
        fail(environment, refusal(running.entry, op.op.operationId, "entry-not-function"));
        return;
      }
      const operationId = op.op.operationId;
      environment.entries.set(operationId, fn as (...args: unknown[]) => unknown);
      if (host !== undefined) {
        if (op.handler === null)
          for (const record of host.elementsAt(op.op.anchor))
            overrideElement(environment, op, record);
        continue;
      }
      if (op.handler === null) continue;
      const slot = op.handler;
      let wrapper = environment.wrappers.get(operationId);
      if (wrapper === undefined) {
        const scope = scopeFor(environment, op.op);
        // A throw propagates as a native handler's would, and disposes this environment: the
        // owner's next event reaches native dispatch (KST_ATTACHED_PROGRAM_OWNER_FAILED `handler`).
        wrapper = function attachedHandler(this: unknown, ...args: unknown[]): unknown {
          try {
            return Reflect.apply(environment.entries.get(operationId)!, this, [scope, ...args]);
          } catch (error) {
            fail(environment, environmentFailure(running.entry, "handler", error, null));
            throw error;
          }
        };
        environment.wrappers.set(operationId, wrapper);
      }
      const installed = wrapper;
      const esm = instance as AttachmentInstanceView;
      (esm.o ??= [])[slot] = installed;
      environment.handlers.add(() => {
        const slots = esm.o;
        if (slots !== null && slots[slot] === installed) slots[slot] = undefined as never;
      });
    }
  };

  /**
   * Install `op`'s replacement on one interpreted element, running with that element's scope, or
   * refuse it there (`no-dispatcher`) when the element's own operand got no dispatcher.
   */
  const overrideElement = (
    environment: Environment,
    op: HandlerOperation,
    record: InterpretedAttachmentElementV1,
  ): void => {
    const operationId = op.op.operationId;
    if (record.dispatches(op.event) !== true) {
      refuseElement(record, operationId, "no-dispatcher");
      return;
    }
    const scope = scopeFor(environment, op.op, record);
    // A throw propagates as a native handler's would, and disposes this environment.
    const wrapper = function attachedHandler(this: unknown, ...args: unknown[]): unknown {
      try {
        return Reflect.apply(environment.entries.get(operationId)!, this, [scope, ...args]);
      } catch (error) {
        fail(environment, environmentFailure(running.entry, "handler", error, null));
        throw error;
      }
    };
    record.override(op.event, wrapper);
    let clears = environment.elementHandlers.get(record);
    if (clears === undefined) environment.elementHandlers.set(record, (clears = new Set()));
    clears.add(() => {
      if (record.overrideOf(op.event) === wrapper) record.override(op.event, undefined);
    });
    // A released element forgets its replacements; watched once per environment and record.
    if (!environment.watched.has(record)) {
      environment.watched.add(record);
      watch(record.owner, () => environment.elementHandlers.delete(record));
    }
  };

  const instanceGone = (environment: Environment, instance: NativeHostView): void => {
    if (environment.disposed || environment.instance !== instance) return;
    if (revealing !== undefined) {
      environment.orphaned = true;
      return;
    }
    // A host an interpreted update re-ran (an edit outside a reveal, a preview, their revert; an
    // ESM host under an interpreted parent included) closes reported, but an interpreted one waits
    // orphaned while held, for the settlement the hold's end runs; one its own app removed (a
    // deleted row, a hidden branch) closes unreported.
    const host = interpretedHostOf(instance);
    const rerun = host?.rerun ?? registry?.rerunning === true;
    if (rerun && host !== undefined && holding()) {
      environment.orphaned = true;
      clearHandlers(environment);
      return;
    }
    if (rerun) closeRerun(environment);
    else disposeQuietly(environment);
  };
  /** Follow `instance`'s end: an interpreted host through its release, which says whether an update re-ran it. */
  const watchInstance = (environment: Environment, instance: NativeHostView): void => {
    const gone = () => instanceGone(environment, instance);
    const host = interpretedHostOf(instance);
    if (host === undefined) watch(instance.owner, gone);
    else host.onReleased(gone);
  };
  /** Continue `environment` in `successor`, its instance's successor; its handlers re-install later. */
  const moveEnvironment = (environment: Environment, successor: NativeHostView): void => {
    clearHandlers(environment);
    const host = interpretedHostOf(successor);
    if (host !== undefined) carryScopes(environment, host);
    if (environments.get(environment.instance) === environment)
      environments.delete(environment.instance);
    environment.instance = successor;
    environment.accessor = undefined;
    environments.set(successor, environment);
    watchInstance(environment, successor);
  };

  const activateInstance = (instance: NativeHostView): void => {
    if (
      detached ||
      revealing !== undefined ||
      !instance.settled ||
      // Held: no host opens until the hold ends (a preview runs unaccepted source).
      holding() ||
      environments.has(instance) ||
      failedOwners.has(instance) ||
      !matchesHost(instance)
    )
      return;
    // A held environment whose token this host claimed continues here (INTERPRETED CONTINUITY).
    const held =
      heldByToken.size === 0 || interpretedHostOf(instance) === undefined
        ? undefined
        : heldByToken.get(instance.continuity());
    if (held !== undefined) {
      unhold(held);
      if (!held.failed && !held.disposed) {
        held.orphaned = false;
        moveEnvironment(held, instance);
        continueEnvironments([{ environment: held, moved: true }], []);
        return;
      }
    }
    const revision = running;
    const environment: Environment = {
      instance,
      accessor: undefined,
      scopes: new Map(),
      placements: new Set(),
      handlers: new Set(),
      elementHandlers: new Map(),
      watched: new WeakSet(),
      scoped: new Set(),
      wrappers: new Map(),
      entries: new Map(),
      program: undefined,
      disposeRoot: undefined,
      failed: false,
      disposed: false,
      orphaned: false,
      held: false,
      refreshing: false,
      pending: undefined,
    };
    environments.set(instance, environment);
    watchInstance(environment, instance);
    // 1. The environment: a root this attachment owns, reading the native owner's context.
    detachedRoot(instance.owner, (disposeRoot) => {
      environment.disposeRoot = disposeRoot;
      web.onCleanup(() => {
        environment.program?.dispose();
      });
      // 2. Top-level statements, their effects behind this environment's boundary.
      web.createErrorBoundary(
        () =>
          web.untrack(() => {
            // A system boundary: a component error never counts it as an authored `Errored`.
            markSystemErrorBoundary(kernelBoundaryOf(web.boundaryKey, web.getOwner()));
            const target = revision.binding;
            const created = createClientInterpreterInstance({
              web,
              execution: revision.prepared.execution,
              hostRegistry: revision.prepared.registry,
              ...(input.image.current()?.runtimeTracking === false
                ? { runtimeTracking: false }
                : {}),
              ...(revision.prepared.sourceOrigins === undefined
                ? {}
                : { sourceOrigins: revision.prepared.sourceOrigins }),
              view: revision.prepared.view,
              profile: revision.prepared.profile,
              identity: {
                activationId: target.activationId,
                revisionId: target.programRevisionId,
              },
              multipleViews: true,
              resolveEnvironment: (slot) => target.resolveEnvironment(slot),
              resolveExternal: (slot) => externalBinding.externalBindings.resolve(slot),
              resolveCrossHost: (slot) => target.resolveCrossHost(slot),
              hostDiagnostic: (error) => input.image.hostDiagnostic(error),
              onRefused: (refusal) => {
                notify({
                  kind: "callback-refused",
                  diagnostic: Object.freeze({
                    code: "KST_ATTACHED_PROGRAM_RETIRED_CALLBACK",
                    fault: "user",
                    repairId: "repair-attached-program",
                    message: `attached program ${running.entry.programId} refused a callback of a retired run (${causeOf(refusal)}); it did not run`,
                    params: Object.freeze({
                      programId: running.entry.programId,
                      revisionId: running.entry.revisionId,
                      cause: causeOf(refusal),
                    }),
                  }),
                });
              },
              onFailure: (failure: ClientInterpreterFailure) => {
                // Reported after the disposal it interrupted completed (KST_PROGRAM_CLIENT_INSTANCE_STOPPED `cleanup-failed`).
                if (failure.diagnostic.reason === "cleanup-failed") {
                  // An environment that already failed reported once; its disposal adds nothing.
                  if (environment.failed) return;
                  notify({
                    kind: "environment-failed",
                    diagnostic: environmentFailure(
                      running.entry,
                      "cleanup",
                      failure.cause,
                      failure.diagnostic.code,
                    ),
                  });
                  return;
                }
                // A refresh the settlement prepares reports its own outcome (its revert re-runs the bodies).
                if (environment.refreshing) return;
                fail(
                  environment,
                  environmentFailure(
                    running.entry,
                    "render",
                    failure.cause,
                    failure.diagnostic.code,
                  ),
                );
              },
            });
            if (!created.ok) {
              fail(
                environment,
                environmentFailure(
                  running.entry,
                  "statements",
                  created.failure.cause,
                  created.failure.diagnostic.code,
                ),
              );
              return undefined;
            }
            environment.program = created.instance;
            return undefined;
          }),
        (error) => {
          fail(environment, environmentFailure(running.entry, "effect", error(), null));
          return undefined;
        },
      );
    });
    if (environment.failed || environment.program === undefined) return;
    // 3. Placements, which may read the state the statements created.
    reconcilePlacements(environment);
    // 4. Handlers.
    if (!environment.failed) installHandlers(environment);
  };

  const live = (): Environment[] =>
    [...environments.values()].filter(
      (environment) =>
        !environment.failed && !environment.disposed && environment.program !== undefined,
    );

  /** The declarations of the entries this revision renders: a refresh re-runs their instances. */
  const entryDeclarations = (): readonly {
    readonly modulePath: string;
    readonly localName: string;
  }[] => {
    const ids = new Set(running.resolution.inserts.map((op) => op.entryId));
    return running.prepared.view.entries
      .filter((entry) => ids.has(entry.entryId))
      .map((entry) =>
        Object.freeze({ modulePath: entry.target.modulePath, localName: entry.target.localName }),
      );
  };

  const settle = (entry: AttachmentEntryV1): void => {
    if (holding() && !detached) {
      deferred = { entry, at: reveals };
      return;
    }
    deferred = undefined;
    workCount("program-attachment.settle");
    const touched = [...(revealing?.touched.values() ?? [])];
    revealing = undefined;
    if (detached) return;
    const now = input.image.current();
    if (now === undefined) {
      stop(
        attachmentStartDiagnosticV1(entry, "superseded", ["KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT"]),
      );
      return;
    }
    const resolved = resolveOperations(
      entry,
      input.supportTables(now.releaseImageId),
      running.prepared.view,
      context.interpreted,
    );
    if (!resolved.ok) {
      // The entry cannot run on the image installed now: everything goes, coded.
      for (const diagnostic of resolved.diagnostics.slice(1))
        notify({ kind: "environment-failed", diagnostic });
      stop(resolved.diagnostics[0]!);
      return;
    }
    running = { ...running, entry, resolution: resolved.resolution };
    // One still running an older revision reads both contracts until its update (`pending`).
    for (const environment of environments.values())
      if (environment.pending === undefined) reshapeScopes(environment, running.resolution);
      else reshapeScopes(environment, environment.pending.from, running.resolution);
    // An interpreted host registered during the reveal settles at a microtask, but its body has
    // returned by now: it can continue an environment.
    const instances = hostsNow().filter(
      (instance) =>
        (instance.settled || interpretedHostOf(instance) !== undefined) && matchesHost(instance),
    );
    const byToken = new Map<object, NativeHostView[]>();
    for (const instance of instances) {
      const token = instance.continuity();
      const list = byToken.get(token);
      if (list === undefined) byToken.set(token, [instance]);
      else list.push(instance);
    }
    const kept = new Set<NativeHostView>();
    const paired: { readonly environment: Environment; readonly moved: boolean }[] = [];
    for (const environment of [...environments.values()]) {
      if (environment.failed || environment.disposed) continue;
      const own = environment.instance;
      let successor: NativeHostView | undefined;
      if (!environment.orphaned && instances.includes(own)) {
        successor = own;
      } else if (
        (interpretedHostOf(own) === undefined) !==
        (running.resolution.host.kind === "esm")
      ) {
        // A host whose executor changed never pairs: its environment closes, reported, and the
        // successor host opens a fresh one.
        closeRerun(environment);
        continue;
      } else {
        const candidates = (byToken.get(own.continuity()) ?? []).filter(
          (candidate) => candidate !== own,
        );
        if (candidates.length > 1) {
          failNow(environment, ownerAmbiguous(running.entry));
          continue;
        }
        const candidate = candidates[0];
        if (
          candidate !== undefined &&
          !kept.has(candidate) &&
          !(environments.has(candidate) && environments.get(candidate) !== environment)
        ) {
          successor = candidate;
        }
      }
      if (successor === undefined) {
        const host = interpretedHostOf(own);
        // A held host waits for its claim; an interpreted host the base re-ran without a verified
        // successor, or a held one dropped, closes reported (INTERPRETED CONTINUITY).
        if (host !== undefined && registry?.isHeld(own.continuity()) === true)
          holdEnvironment(environment);
        else if (host !== undefined && (host.rerun || environment.held))
          closeRerun(environment, environment.held ? "host-dropped" : "host-rerun");
        // The owner went with the reveal (a removed row): nothing continues it.
        else disposeQuietly(environment);
        continue;
      }
      kept.add(successor);
      const moved = successor !== own;
      if (moved) moveEnvironment(environment, successor);
      environment.orphaned = false;
      unhold(environment);
      paired.push({ environment, moved });
    }
    continueEnvironments(paired, touched);
    // Owners the reveal created that continue no environment activate now; an owner whose
    // environment this settlement disposed stays without one.
    for (const instance of instances) if (!kept.has(instance)) activateInstance(instance);
  };

  /**
   * Environments that continue (`moved`: in a successor instance): scopes re-point, placements move
   * and handlers re-install before any refresh reads them; then every environment whose scope or
   * imports (`touched`) were re-created refreshes its entries in place. The refreshes commit
   * together, and one that fails disposes only its environment.
   */
  /** Apply an environment's deferred revision update; false when it failed (disposed, reported). */
  const applyPending = (environment: Environment): boolean => {
    const pending = environment.pending!;
    environment.pending = undefined;
    if (environment.program === undefined) return false;
    let transaction: ClientInterpreterUpdateTransaction | undefined;
    let cause: unknown;
    environment.refreshing = true;
    try {
      transaction = environment.program.beginUpdate(pending.update);
      if (transaction.result.ok) transaction.commit();
      else {
        const result = transaction.result;
        transaction.abort();
        cause = result.cause ?? new TypeError(resultCause(result));
        transaction = undefined;
      }
    } catch (error) {
      cause = error;
      transaction = undefined;
    } finally {
      environment.refreshing = false;
    }
    if (transaction === undefined) {
      failNow(environment, environmentFailure(running.entry, "refresh", cause, null));
      return false;
    }
    reshapeScopes(environment, running.resolution);
    return true;
  };

  const continueEnvironments = (
    paired: readonly { readonly environment: Environment; readonly moved: boolean }[],
    touched: readonly { readonly modulePath: string; readonly localName: string }[],
  ): void => {
    for (const { environment, moved } of paired) {
      // An update deferred while it was orphaned or held applies first, on the carried scopes, so
      // the target revision never renders against the retired run.
      if (environment.pending !== undefined && !applyPending(environment)) continue;
      try {
        reconcilePlacements(environment, moved);
      } catch (error) {
        failNow(environment, environmentFailure(running.entry, "placement", error, null));
        continue;
      }
      if (!environment.failed) installHandlers(environment);
    }
    const rerun = entryDeclarations();
    const transactions: ClientInterpreterUpdateTransaction[] = [];
    for (const { environment, moved } of paired) {
      if (environment.failed || environment.disposed || environment.program === undefined) continue;
      if (!moved && touched.length === 0) continue;
      let transaction: ClientInterpreterUpdateTransaction;
      environment.refreshing = true;
      try {
        transaction = environment.program.beginRefresh({ rerun, externals: touched });
      } catch (error) {
        environment.refreshing = false;
        failNow(environment, environmentFailure(running.entry, "refresh", error, null));
        continue;
      }
      if (!transaction.result.ok) {
        const result = transaction.result;
        // The revert re-ran the running bodies against the same new scope; a throw there is this
        // failure, not another one.
        try {
          transaction.abort();
        } catch {
          /* the environment goes either way */
        }
        environment.refreshing = false;
        failNow(
          environment,
          environmentFailure(running.entry, "refresh", result.cause, null, resultCause(result)),
        );
        continue;
      }
      environment.refreshing = false;
      transactions.push(transaction);
    }
    for (const transaction of transactions) transaction.commit();
  };

  const unsubscribeSettled = port.onAttachmentInstancesSettled(store, (instances) => {
    for (const instance of instances) activateInstance(instance);
  });
  const unsubscribeRetained = port.onAttachmentElementRetained(store, (instance, element) => {
    const environment = environments.get(instance);
    if (environment === undefined || revealing !== undefined) return;
    for (const op of running.resolution.inserts)
      if (op.element === element.slot) place(environment, op, element);
  });
  // Interpreted bases: hosts settle as `_$attach` instances do; an element announced after its
  // environment opened gets its placements and replacements then (the header's INTERPRETED BASES).
  const unsubscribeHosts =
    registry?.onHostsSettled((hosts) => {
      for (const host of hosts) activateInstance(host);
    }) ?? (() => undefined);
  /**
   * The hold ended: the settlement it deferred runs now, unless a newer reveal began (it settles
   * itself); without one, a settlement returns the environments the hold orphaned to their hosts.
   */
  const resume = (): void => {
    if (detached || holding()) return;
    if (deferred !== undefined && deferred.at === reveals) settle(deferred.entry);
    else if (revealing === undefined) settle(deferred?.entry ?? running.entry);
  };
  const unsubscribePreview = registry?.onPreviewEnded(resume) ?? (() => undefined);
  // A held token the adapter stopped holding without a claim: its environment closes, reported.
  // One a live host carries waits for that host to settle (`activateInstance` claims it).
  const unsubscribeHolds =
    registry?.onHoldsReleased(() => {
      if (revealing !== undefined || detached || holding() || heldByToken.size === 0) return;
      const carried = new Set(
        hostsNow()
          .filter(matchesHost)
          .map((instance) => instance.continuity()),
      );
      for (const [token, environment] of [...heldByToken])
        if (!registry.isHeld(token) && !carried.has(token)) closeRerun(environment, "host-dropped");
    }) ?? (() => undefined);
  // A host that claimed a held token and was removed by its own app before it settled: the
  // environment it would have continued closes unreported, as the app's own removal does.
  const unsubscribeClaims =
    registry?.onClaimLost((token) => {
      const environment = heldByToken.get(token);
      if (environment !== undefined && !detached) disposeQuietly(environment);
    }) ?? (() => undefined);
  const unsubscribeAnnounced =
    registry?.onElementsAnnounced((records) => {
      if (revealing !== undefined || heldRerun()) return;
      for (const record of records) {
        const environment = environments.get(record.host);
        if (environment === undefined || environment.program === undefined) continue;
        for (const op of running.resolution.inserts) {
          if (environment.failed || environment.disposed) break;
          if (op.element === null && op.anchor === record.key && confirms(op, record))
            place(environment, op, record);
        }
        for (const op of running.resolution.handlers) {
          if (environment.failed || environment.disposed) break;
          if (
            op.handler === null &&
            op.anchor === record.key &&
            environment.entries.has(op.op.operationId)
          )
            overrideElement(environment, op, record);
        }
      }
    }) ?? (() => undefined);

  /** Stops observing the binding's supersession; set once the attachment is live. */
  let unsubscribe: () => void = () => undefined;
  // A replaced public environment: an environment's instance holds the object it activated with,
  // and this adapter has no in-place refresh for it (a host the application re-runs closes its
  // environment), so an attachment with a live environment refuses and the page reloads.
  const unsubscribeEnvironment =
    input.image.onEnvironmentReplaced?.(() =>
      detached || (environments.size === 0 && heldByToken.size === 0)
        ? undefined
        : { ok: false, commit: () => undefined, abort: () => undefined },
    ) ?? (() => undefined);
  const detachAll = (): void => {
    if (detached) return;
    detached = true;
    revealing = undefined;
    unsubscribeEnvironment();
    unsubscribeSettled();
    unsubscribeRetained();
    unsubscribeHosts();
    unsubscribePreview();
    unsubscribeHolds();
    unsubscribeClaims();
    unsubscribeAnnounced();
    unsubscribe();
    for (const environment of [...environments.values()]) disposeQuietly(environment);
    environments.clear();
    binding.release();
    for (const follower of followers) follower.release();
    followers.clear();
  };
  /** Stop synchronously: no successor slot body may become visible to an environment. */
  function stop(diagnostic: AttachmentPageDiagnosticV1): void {
    if (detached) return;
    try {
      detachAll();
    } finally {
      notify({ kind: "stopped", diagnostic });
    }
  }

  unsubscribe = binding.onSuperseded((successor?: ProgramClientImageSuccessor) => {
    if (detached) return;
    if (successor === undefined) {
      stop(
        attachmentStartDiagnosticV1(running.entry, "superseded", [
          "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
        ]),
      );
      return;
    }
    // Follow the successor: nothing is disposed; native owners the reveal disposes orphan their
    // environments and placements until the settlement.
    try {
      binding.rebind(successor);
      for (const follower of followers) follower.rebind(successor);
    } catch {
      stop(
        attachmentStartDiagnosticV1(running.entry, "superseded", [
          "KST_PROGRAM_CLIENT_IMAGE_NOT_CURRENT",
        ]),
      );
      return;
    }
    reveals += 1;
    const touched =
      revealing?.touched ??
      new Map<string, { readonly modulePath: string; readonly localName: string }>();
    for (const row of [binding, ...followers].flatMap((bound) =>
      bound.touchedRows(successor.changedSlots),
    )) {
      if (row.kind === "scope")
        touched.set(
          `${row.modulePath}#${row.localName}`,
          Object.freeze({ modulePath: row.modulePath, localName: row.localName }),
        );
    }
    const pending = { touched };
    revealing = pending;
    // A reveal no participant settles settles here, against the entry this attachment runs.
    queueMicrotask(() => {
      if (revealing === pending) settle(deferred?.entry ?? running.entry);
    });
  });

  for (const instance of hostsNow()) activateInstance(instance);

  const prepareRevision = async (
    message: ProgramClientSuccessorMessage,
    entry: AttachmentEntryV1,
  ): Promise<ProgramAttachmentRevisionResultV1> => {
    const start = (
      reason: Extract<
        AttachmentPageDiagnosticV1,
        { code: "KST_ATTACHED_PROGRAM_START_FAILED" }
      >["params"]["reason"],
      causes: readonly string[],
    ): ProgramAttachmentRevisionResultV1 => ({
      ok: false,
      diagnostics: Object.freeze([attachmentStartDiagnosticV1(entry, reason, causes)]),
    });
    if (detached) return start("superseded", []);
    const at = reveals;
    const bound = await prepareProgramClientSuccessor(message, {
      image: input.image,
      ...(input.dispatch === undefined ? {} : { dispatch: input.dispatch }),
      retained: running.units,
    });
    if (!bound.ok)
      return start(
        "bind",
        bound.diagnostics.map((row) => row.code),
      );
    const target = bound.binding;
    // This attachment follows reveals for it (`rebind`) once it serves; until then it is stale at one.
    target.release();
    if (target.programRevisionId !== entry.revisionId) return start("revision-mismatch", []);
    // The running record's preparation: unchanged units keep their facts.
    const qualified = await qualifyProgramClientBinding(target, running.prepared);
    if (!qualified.ok)
      return start(
        "qualify",
        qualified.diagnostics.map((row) => row.code),
      );
    // A held reveal is not settling: an update may prepare and commit under the hold.
    const valid = (): boolean =>
      !detached && reveals === at && (revealing === undefined || holds > 0);
    if (!valid()) return start("superseded", []);
    const runningRevisionId = running.binding.programRevisionId;
    if (target.executionKey !== running.binding.executionKey) {
      return {
        ok: false,
        diagnostics: Object.freeze([
          updateDiagnostic(entry, runningRevisionId, "update-refused", ["profile-changed"]),
        ]),
      };
    }
    const now = input.image.current();
    const resolved = resolveOperations(
      entry,
      now === undefined ? undefined : input.supportTables(now.releaseImageId),
      qualified.prepared.view,
      context.interpreted,
    );
    if (!resolved.ok) return { ok: false, diagnostics: resolved.diagnostics };
    return {
      ok: true,
      revision: Object.freeze({
        activationId: target.activationId,
        programRevisionId: target.programRevisionId,
        valid,
        begin(): ProgramAttachmentUpdateBeginV1 {
          if (!valid())
            return {
              ok: false,
              diagnostics: Object.freeze([attachmentStartDiagnosticV1(entry, "superseded", [])]),
            };
          const from = running;
          const targetCrossHost = crossHostFor(target);
          const targetEntries = new Map(
            crossHostLinks(target).map((link) => [link.localSlot, link.entryId]),
          );
          // State carries by origin only on the issuer's evidence from the record every environment runs.
          const targetOrigins = qualified.prepared.sourceOrigins;
          const stateCorrespondence = programClientStateCorrespondenceV1(
            { recordId: from.binding.recordId, origins: from.prepared.sourceOrigins },
            { recordId: target.recordId, origins: targetOrigins, evidence: target.correspondence },
          );
          const update: ClientInterpreterInstanceUpdate = {
            execution: qualified.prepared.execution,
            view: qualified.prepared.view,
            revisionId: target.programRevisionId,
            ...(targetOrigins === undefined ? {} : { sourceOrigins: targetOrigins }),
            ...(stateCorrespondence === undefined ? {} : { stateCorrespondence }),
            resolveEnvironment: (slot) => target.resolveEnvironment(slot),
            resolveCrossHost: (slot) => {
              const entryId = targetEntries.get(slot);
              const server = entryId === undefined ? undefined : targetCrossHost.get(entryId);
              // A slot the target lacks resolves as the target binding refuses it.
              return server === undefined
                ? target.resolveCrossHost(slot)
                : server.binding.resolveCrossHost(server.slot);
            },
          };
          const begun: ClientInterpreterUpdateTransaction[] = [];
          // An orphaned or held environment's scopes still read the retired run: it takes the update
          // when it continues on a successor host (`pending`, applied by `continueEnvironments`).
          const updating = live().filter(
            (environment) => !environment.orphaned && !environment.held,
          );
          const abortAll = (): void => {
            externalBinding = from.binding;
            for (const environment of updating) reshapeScopes(environment, from.resolution);
            for (const transaction of begun.reverse()) {
              try {
                transaction.abort();
              } catch {
                /* a revert that throws stops its instance; the rest still revert */
              }
            }
          };
          // The target's re-runs read the target's scopes and imports; a revert inside \`begin\` re-runs
          // the running bodies, so both contracts stay readable until commit or abort narrows them.
          externalBinding = target;
          for (const environment of updating)
            reshapeScopes(environment, from.resolution, resolved.resolution);
          for (const environment of updating) {
            let transaction: ClientInterpreterUpdateTransaction;
            try {
              transaction = environment.program!.beginUpdate(update);
            } catch (error) {
              abortAll();
              return {
                ok: false,
                diagnostics: Object.freeze([
                  updateDiagnostic(entry, runningRevisionId, "update-failed", [causeOf(error)]),
                ]),
              };
            }
            if (!transaction.result.ok) {
              const result = transaction.result;
              transaction.abort();
              abortAll();
              // KST_PROGRAM_CLIENT_UPDATE_FAILED: the target ran and failed, then reverted; KST_INTERPRETED_CLIENT_UPDATE_REFUSED/KST_PROGRAM_CLIENT_UPDATE_NOT_IN_PLACE: it never ran.
              const failed = result.diagnostics.some(
                (row) => row.code === "KST_PROGRAM_CLIENT_UPDATE_FAILED",
              );
              return {
                ok: false,
                diagnostics: Object.freeze([
                  updateDiagnostic(
                    entry,
                    runningRevisionId,
                    failed ? "update-failed" : "update-refused",
                    [resultCause(result), ...result.diagnostics.map((row) => row.code)],
                  ),
                ]),
              };
            }
            begun.push(transaction);
          }
          let settled = false;
          return {
            ok: true,
            commit() {
              if (settled) return;
              settled = true;
              for (const transaction of begun) transaction.commit();
              followers.add(target);
              crossHostServing = targetCrossHost;
              running = {
                entry,
                binding: target,
                prepared: qualified.prepared,
                units: qualified.units,
                resolution: resolved.resolution,
              };
              for (const environment of updating) reshapeScopes(environment, resolved.resolution);
              for (const environment of live()) {
                if (!environment.orphaned && !environment.held) continue;
                // A second update before it continued: its state evidence is for the update it
                // missed, so it closes (KST_ATTACHED_PROGRAM_UPDATE_REFUSED) rather than carry state by the wrong evidence.
                if (environment.pending !== undefined)
                  failNow(
                    environment,
                    updateDiagnostic(entry, runningRevisionId, "update-refused", [
                      "update-pending",
                    ]),
                  );
                else environment.pending = { update, from: from.resolution };
              }
              // Entry functions and positions are the target's from here on. A cleanup that throws
              // while a moved or dropped placement closes disposes only its environment.
              for (const environment of live()) {
                // A held or orphaned environment's elements are gone; its claim or settlement
                // reconciles it.
                if (environment.held || environment.orphaned) continue;
                try {
                  reconcilePlacements(environment);
                  if (!environment.failed) installHandlers(environment);
                } catch (error) {
                  failNow(environment, environmentFailure(running.entry, "placement", error, null));
                }
              }
            },
            abort() {
              if (settled) return;
              settled = true;
              abortAll();
            },
          };
        },
      }),
    };
  };

  return Object.freeze({
    get activationId() {
      return running.binding.activationId;
    },
    get programRevisionId() {
      return running.binding.programRevisionId;
    },
    get recordId() {
      return running.binding.recordId;
    },
    get units() {
      return running.units;
    },
    environments: () => live().length,
    detach: detachAll,
    settle,
    hold(): () => void {
      if (detached) return () => undefined;
      holds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
        resume();
      };
    },
    prepareRevision,
  });
}
