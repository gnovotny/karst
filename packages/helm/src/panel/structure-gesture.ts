/**
 * The inspector's and palette's gestures (§5.6 of the visual editor plan): one completed gesture,
 * a committed field or a submitted form, is one `application_write` under a fresh `requestId`, and
 * each reply settles only the gesture that sent it. Pure transitions; sending, timers and storage
 * belong to the inspector session (`structure-inspector-session.ts`).
 *
 * Problem: the person sets a button's text to "View", and while the save is out selects another
 * row. The reply, saved or refused, belongs to the button: shown on the new row it would claim the
 * new row's text was saved, or keep the button's input there. So a gesture binds its request, the
 * control it came from with the person's input there, and its owner (the selection's serial, kept
 * while the selection follows a save). A reply for an owner the person left is a notice only.
 *
 * - **Pending.** One gesture at a time: while one is out, or its outcome is unknown, or its
 *   misfits are being confirmed, every editing control is disabled and nothing is queued.
 * - **Saved, unchanged.** Done; the caller reads the graph again, and the selection follows the save.
 * - **Refused.** The diagnostics show; the input stays for a retry or Cancel. A stale basis
 *   (KST_SOURCE_TARGET_STALE) also has the caller read the graph again: the selection is rebased, then the facts
 *   are read again, and the kept input shows against them. A refusal is never resent by itself.
 * - **Unknown** (a failed fetch, a 5xx, `uncertain`). The same body and `requestId` are sent again
 *   until the route answers an outcome: a stored one returns, a save it lost is saved again or, if
 *   another write settled it first, refused (409, as above). Until then the gesture is shown as
 *   unknown, never as saved or refused. A resend the route does not answer (`unavailable`) stays
 *   unknown: the first send may have saved. Stopping is the person's word, a notice that it may
 *   have saved.
 * - **Confirmation required.** Nothing saved. Reasons only: sent again with `confirmation` and a
 *   fresh `requestId`. Misfits or rename questions: answered through `confirm_operation` by
 *   `operationId`; a transport failure or `uncertain` there is an unknown outcome, a notice.
 * - **Left.** A refused or confirmation-required gesture of a selection the person left ends with
 *   a notice that names the input.
 * - **Reload.** A pending, unknown or confirming gesture is the record kept. After a reload a
 *   pending or unknown one is sent again with the same body and `requestId`, with no owner, so its
 *   outcome shows as a notice. A confirming one is not sent again (`confirm_operation` answers a
 *   settled operation as unavailable): its outcome is a notice that it may have saved.
 */
import type { TemplateLiteralJsonV1 } from "@karst/authoring-surface/source-target-contract";
import type { HelmCommandResult } from "@karst/chat/binding";
import {
  operationConfirmOutcome,
  type OperationConfirmOutcome,
} from "@karst/chat/operation-confirmation";

import {
  parseApplicationProjectionWriteRequestV1,
  type ApplicationProjectionConfirmationV1,
  type ApplicationProjectionDiagnosticV1,
  type ApplicationProjectionWriteOutcomeV1,
  type ApplicationProjectionWriteRequestV1,
} from "../projection-protocol";
import { applicationDiagnosticsText, type ApplicationReply } from "./application-channel";
import { projectionConfirmationText } from "./projection-channel";
import { PROJECTION_STALE_CODE } from "./projection-model";

/** The route's refusal while an agent's turn holds the writer (D15). */
const STRUCTURE_AGENT_EDITING_CODE = "KST_HELM_EDIT_DURING_AGENT_TURN";

/** What the person entered at a control, kept through a refusal and a reload. */
export type StructureGestureInputV1 = TemplateLiteralJsonV1;

export interface StructureGestureV1 {
  /** The write as sent: its `requestId` names the gesture. */
  readonly request: ApplicationProjectionWriteRequestV1;
  /** The control it came from (`content`, `attribute:title`, `palette`, …). */
  readonly field: string;
  readonly input: StructureGestureInputV1;
  /** The selection serial it was made on; null after a reload. */
  readonly owner: number | null;
  /** What it changes, for notices: `Text of <button>`. */
  readonly what: string;
}

export type StructureGestureStateV1 =
  | { readonly phase: "idle" }
  | { readonly phase: "pending"; readonly gesture: StructureGestureV1 }
  /** The outcome is not known; `sending` while the same request is out again. */
  | {
      readonly phase: "unknown";
      readonly gesture: StructureGestureV1;
      readonly message: string;
      readonly sending: boolean;
    }
  /** Nothing saved. `stale`: KST_SOURCE_TARGET_STALE; `locked`: KST_HELM_EDIT_DURING_AGENT_TURN, an agent's turn held the writer. */
  | {
      readonly phase: "refused";
      readonly gesture: StructureGestureV1;
      readonly message: string;
      readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
      readonly stale: boolean;
      readonly locked: boolean;
    }
  /** Nothing saved yet; `confirming` while `confirm_operation` is out. */
  | {
      readonly phase: "confirm";
      readonly gesture: StructureGestureV1;
      readonly confirmation: ApplicationProjectionConfirmationV1;
      readonly confirming: boolean;
      readonly message: string | null;
    }
  | {
      readonly phase: "done";
      readonly gesture: StructureGestureV1;
      readonly outcome: "saved" | "unchanged";
    };

export interface StructureGestureSessionV1 {
  readonly state: StructureGestureStateV1;
  /** The outcome of a gesture whose owner the person left, or that a reload resumed. */
  readonly notice: string | null;
}

export const STRUCTURE_GESTURE_IDLE_V1: StructureGestureSessionV1 = Object.freeze({
  state: Object.freeze({ phase: "idle" }),
  notice: null,
});

/** A transition and what the caller does next. */
export interface StructureGestureStepV1 {
  readonly session: StructureGestureSessionV1;
  /** Send this write now. */
  readonly send?: ApplicationProjectionWriteRequestV1;
  /** Read the graph again: a save moved it, or the write's basis was stale. */
  readonly refresh?: true;
  /** The outcome is unknown: call `resendStructureGestureV1` later. */
  readonly retry?: true;
}

const IDLE = STRUCTURE_GESTURE_IDLE_V1.state;

/** Whether a gesture is unsettled: no other may start. */
export function structureGestureBusyV1(state: StructureGestureStateV1): boolean {
  return (
    state.phase === "pending" ||
    state.phase === "unknown" ||
    (state.phase === "confirm" && state.confirming)
  );
}

/** Start a gesture; refused (nothing sent) while another is unsettled. */
export function beginStructureGestureV1(
  session: StructureGestureSessionV1,
  gesture: StructureGestureV1,
): StructureGestureStepV1 {
  if (structureGestureBusyV1(session.state)) return { session };
  return { session: { state: { phase: "pending", gesture }, notice: null }, send: gesture.request };
}

type Settled =
  | { readonly kind: "done"; readonly outcome: "saved" | "unchanged" }
  | { readonly kind: "confirm"; readonly confirmation: ApplicationProjectionConfirmationV1 }
  | {
      readonly kind: "refused";
      readonly message: string;
      readonly diagnostics: readonly ApplicationProjectionDiagnosticV1[];
      readonly stale: boolean;
      readonly locked: boolean;
    }
  | { readonly kind: "unknown"; readonly message: string };

function settledOf(
  reply: ApplicationReply<ApplicationProjectionWriteOutcomeV1>,
  resent: boolean,
): Settled {
  switch (reply.kind) {
    case "served":
      return reply.value.outcome === "confirmation-required"
        ? { kind: "confirm", confirmation: reply.value.confirmation }
        : { kind: "done", outcome: reply.value.outcome };
    case "refused":
      return {
        kind: "refused",
        message: applicationDiagnosticsText(reply.diagnostics),
        diagnostics: reply.diagnostics,
        stale: reply.diagnostics.some((item) => item.code === PROJECTION_STALE_CODE),
        locked: reply.diagnostics.some((item) => item.code === STRUCTURE_AGENT_EDITING_CODE),
      };
    // A 404 or no client identity: the route did not run. On a resend the first send may have saved.
    case "unavailable":
      return resent
        ? { kind: "unknown", message: "The projection service is not available; asking again." }
        : {
            kind: "refused",
            message: "The projection service is not available; nothing was saved.",
            diagnostics: [],
            stale: false,
            locked: false,
          };
    case "unknown":
      return { kind: "unknown", message: reply.message };
  }
}

const inputText = (input: StructureGestureInputV1): string => JSON.stringify(input) ?? "";
/** A gesture whose outcome is no longer asked for: it may have saved. */
const untrackedNotice = (gesture: StructureGestureV1, why: string): string =>
  `${gesture.what}: outcome not known; it may have saved. ${why} This change is no longer tracked; the graph is read again to show what did. Your input: ${inputText(gesture.input)}`;

function noticeOf(
  gesture: StructureGestureV1,
  settled: Exclude<Settled, { kind: "unknown" }>,
): string {
  switch (settled.kind) {
    case "done":
      return settled.outcome === "saved"
        ? `${gesture.what}: saved.`
        : `${gesture.what}: already so; nothing was saved.`;
    case "confirm":
      return `${gesture.what}: ${projectionConfirmationText(settled.confirmation)}. Make the change again to confirm it.`;
    case "refused":
      return `${gesture.what}: nothing was saved. ${settled.message} Your input: ${inputText(gesture.input)}`;
  }
}

/**
 * Settle the reply to `requestId`. `owner` is the selection serial now: a reply for a gesture whose
 * owner differs is a notice and the gesture ends, except an unknown outcome, which is asked again.
 * A reply for any other request changes nothing.
 */
export function settleStructureGestureV1(
  session: StructureGestureSessionV1,
  requestId: string,
  reply: ApplicationReply<ApplicationProjectionWriteOutcomeV1>,
  owner: number | null,
): StructureGestureStepV1 {
  const { state } = session;
  const out = state.phase === "pending" || (state.phase === "unknown" && state.sending);
  if (!out || state.gesture.request.requestId !== requestId) return { session };
  const { gesture } = state;
  const settled = settledOf(reply, state.phase === "unknown");
  if (settled.kind === "unknown") {
    return {
      session: {
        ...session,
        state: { phase: "unknown", gesture, message: settled.message, sending: false },
      },
      retry: true,
    };
  }
  const refresh =
    (settled.kind === "done" && settled.outcome === "saved") ||
    (settled.kind === "refused" && settled.stale)
      ? { refresh: true as const }
      : {};
  if (gesture.owner === null || gesture.owner !== owner)
    return { session: { state: IDLE, notice: noticeOf(gesture, settled) }, ...refresh };
  const next: StructureGestureStateV1 =
    settled.kind === "done"
      ? { phase: "done", gesture, outcome: settled.outcome }
      : settled.kind === "confirm"
        ? {
            phase: "confirm",
            gesture,
            confirmation: settled.confirmation,
            confirming: false,
            message: null,
          }
        : {
            phase: "refused",
            gesture,
            message: settled.message,
            diagnostics: settled.diagnostics,
            stale: settled.stale,
            locked: settled.locked,
          };
  return { session: { ...session, state: next }, ...refresh };
}

/** Send an unknown outcome's request again, same body and `requestId`. */
export function resendStructureGestureV1(
  session: StructureGestureSessionV1,
): StructureGestureStepV1 {
  const { state } = session;
  if (state.phase !== "unknown" || state.sending) return { session };
  return {
    session: { ...session, state: { ...state, sending: true } },
    send: state.gesture.request,
  };
}

/** Whether a confirmation asks only for its reasons: answered by sending the write again with `confirmation`. */
export function structureConfirmationReasonsOnlyV1(
  confirmation: ApplicationProjectionConfirmationV1,
): boolean {
  return (
    (confirmation.misfits?.length ?? 0) === 0 &&
    (confirmation.renameQuestions?.length ?? 0) === 0 &&
    confirmation.reasons.length > 0
  );
}

/** Answer a reasons-only confirmation: the same entries and basis with `confirmation`, under the fresh `requestId`. */
export function confirmStructureGestureV1(
  session: StructureGestureSessionV1,
  requestId: string,
): StructureGestureStepV1 {
  const { state } = session;
  if (
    state.phase !== "confirm" ||
    state.confirming ||
    !structureConfirmationReasonsOnlyV1(state.confirmation)
  )
    return { session };
  const { gesture, confirmation } = state;
  const { assessmentId, reasons } = confirmation;
  const request: ApplicationProjectionWriteRequestV1 = {
    requestId,
    basis: gesture.request.basis,
    operations: gesture.request.operations,
    confirmation: { assessmentId, reasons: reasons as readonly [string, ...string[]] },
  };
  return {
    session: { state: { phase: "pending", gesture: { ...gesture, request } }, notice: null },
    send: request,
  };
}

/**
 * `confirm_operation`'s outcome as the inspector reads it: a failed request or `uncertain` is
 * unknown, since the operation may have saved; otherwise the chat's reading.
 */
export type StructureConfirmOutcomeV1 =
  | OperationConfirmOutcome
  | { readonly kind: "unknown"; readonly message: string };

export function structureConfirmOutcomeV1(
  result: HelmCommandResult,
  failureText: (failure: Extract<HelmCommandResult, { ok: false }>["failure"]) => string,
): StructureConfirmOutcomeV1 {
  if (!result.ok)
    return result.failure.kind === "transport"
      ? { kind: "unknown", message: result.failure.message }
      : operationConfirmOutcome(result, failureText);
  const status = (result.response.data as { readonly status?: unknown } | undefined)?.status;
  return status === "uncertain"
    ? { kind: "unknown", message: "The save outcome is not known yet." }
    : operationConfirmOutcome(result, failureText);
}

/** `confirm_operation` for the confirmation's `operationId` is out, or came back. */
export function confirmingStructureGestureV1(
  session: StructureGestureSessionV1,
  operationId: string,
): StructureGestureSessionV1 {
  const { state } = session;
  if (
    state.phase !== "confirm" ||
    state.confirming ||
    state.confirmation.operationId !== operationId
  )
    return session;
  return { ...session, state: { ...state, confirming: true } };
}

/**
 * Settle `confirm_operation`'s outcome for `operationId`. Saved is done (the graph is read again);
 * asking again or a refusal keeps the confirmation with its message, which the confirmation form
 * shows. For an owner the person left, the outcome is a notice. An unknown outcome is not asked
 * again (a settled operation answers unavailable): a notice, and the graph is read again.
 */
export function confirmedStructureGestureV1(
  session: StructureGestureSessionV1,
  operationId: string,
  outcome: StructureConfirmOutcomeV1,
  owner: number | null,
): StructureGestureStepV1 {
  const { state } = session;
  if (
    state.phase !== "confirm" ||
    !state.confirming ||
    state.confirmation.operationId !== operationId
  )
    return { session };
  const { gesture } = state;
  if (outcome.kind === "unknown")
    return {
      session: { state: IDLE, notice: untrackedNotice(gesture, outcome.message) },
      refresh: true,
    };
  const refresh = outcome.kind === "saved" ? { refresh: true as const } : {};
  if (gesture.owner === null || gesture.owner !== owner) {
    return {
      session: {
        state: IDLE,
        notice:
          outcome.kind === "saved"
            ? `${gesture.what}: confirmed and saved.`
            : `${gesture.what}: ${outcome.message}`,
      },
      ...refresh,
    };
  }
  if (outcome.kind === "saved")
    return {
      session: { ...session, state: { phase: "done", gesture, outcome: "saved" } },
      ...refresh,
    };
  return {
    session: { ...session, state: { ...state, confirming: false, message: outcome.message } },
  };
}

/** Cancel a refused, confirmation-required or done gesture: its kept input goes. */
export function cancelStructureGestureV1(
  session: StructureGestureSessionV1,
): StructureGestureSessionV1 {
  const { state } = session;
  return state.phase === "refused" ||
    state.phase === "done" ||
    (state.phase === "confirm" && !state.confirming)
    ? { ...session, state: IDLE }
    : session;
}

/** Stop asking for an unknown outcome, at the person's word: a notice that it may have saved, and the graph is read again. */
export function discardStructureGestureV1(
  session: StructureGestureSessionV1,
): StructureGestureStepV1 {
  const { state } = session;
  if (state.phase !== "unknown" || state.sending) return { session };
  return {
    session: { state: IDLE, notice: untrackedNotice(state.gesture, "You stopped asking.") },
    refresh: true,
  };
}

/**
 * The person selected `owner`: a settled gesture of another owner ends, a refused or
 * confirmation-required one with a notice naming its input; an unsettled one stays to settle.
 */
export function leaveStructureGestureV1(
  session: StructureGestureSessionV1,
  owner: number | null,
): StructureGestureSessionV1 {
  const { state } = session;
  if (state.phase === "idle" || structureGestureBusyV1(state) || state.gesture.owner === owner)
    return session;
  if (state.phase === "done") return { ...session, state: IDLE };
  return {
    state: IDLE,
    notice: `${state.gesture.what}: nothing was saved, and the selection moved on. Your input: ${inputText(state.gesture.input)}`,
  };
}

// ---------------------------------------------------------------------------------------------
// Reload

/** An unsettled gesture as kept across a reload; `confirming`: the `operationId` whose `confirm_operation` was out. */
export interface StructureGestureRecordV1 {
  readonly request: ApplicationProjectionWriteRequestV1;
  readonly field: string;
  readonly input: StructureGestureInputV1;
  readonly what: string;
  readonly confirming?: string;
}

/** The record to keep: a pending, unknown or confirming gesture, else none. */
export function structureGestureRecordV1(
  state: StructureGestureStateV1,
): StructureGestureRecordV1 | null {
  if (
    state.phase !== "pending" &&
    state.phase !== "unknown" &&
    !(state.phase === "confirm" && state.confirming)
  )
    return null;
  const { request, field, input, what } = state.gesture;
  return {
    request,
    field,
    input,
    what,
    ...(state.phase === "confirm" ? { confirming: state.confirmation.operationId } : {}),
  };
}

/** A kept record's text, or null when it is not one (it is then dropped). */
export function parseStructureGestureRecordV1(text: string): StructureGestureRecordV1 | null {
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (
      typeof row.field !== "string" ||
      typeof row.what !== "string" ||
      !Object.hasOwn(row, "input")
    )
      return null;
    if (row.confirming !== undefined && typeof row.confirming !== "string") return null;
    // The envelope is the route's; the service owns the basis and the entries, as on the first send.
    parseApplicationProjectionWriteRequestV1(row.request);
    return {
      request: row.request as ApplicationProjectionWriteRequestV1,
      field: row.field,
      input: row.input as StructureGestureInputV1,
      what: row.what,
      ...(row.confirming === undefined ? {} : { confirming: row.confirming }),
    };
  } catch {
    return null;
  }
}

/**
 * Resume a kept gesture after a reload: sent again with the same body and `requestId`, owned by no
 * selection. A confirming one is a notice that it may have saved, and the graph is read again.
 */
export function resumeStructureGestureV1(record: StructureGestureRecordV1): StructureGestureStepV1 {
  const { confirming, ...kept } = record;
  const gesture: StructureGestureV1 = { ...kept, owner: null };
  if (confirming !== undefined) {
    return {
      session: {
        state: IDLE,
        notice: untrackedNotice(gesture, "The page reloaded while its confirmation was out."),
      },
      refresh: true,
    };
  }
  return {
    session: {
      state: {
        phase: "unknown",
        gesture,
        message: "The page reloaded before this change's outcome arrived; asking for it again.",
        sending: true,
      },
      notice: null,
    },
    send: record.request,
  };
}
