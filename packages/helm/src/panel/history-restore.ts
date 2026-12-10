// One restore, whoever starts it: History's Restore as latest, Undo/Redo, and the project restore of
// Rewind and Fork. It sends `restore_revision` (its `expectedLatest` names the newest revision the
// restore was planned against, so a revision saved since refuses it), asks the person when the
// server answers `confirmation-required`, resends with the answer, and settles. The caller renders
// `RestoreConfirmDialog` (`history-restore-confirm.tsx`) from a `createRestoreQuestion`. Plain TS.

import type {
  BrowserHistoryRequestV1,
  BrowserHistoryValueV1,
} from "@karst/authoring-surface/project-history-browser";
import type { RestoreConfirmationAnswerV1 } from "@karst/authoring-surface/project-history-contract";
import { type Accessor, createSignal } from "solid-js";

import type { HistoryCommandResult } from "./history-channel";
import type { RestoreAssessment } from "./history-restore-confirm";
import { revisionPager, type RevisionPageRead } from "./history-undo";

export type RestoreRequest = Extract<BrowserHistoryRequestV1, { kind: "restore_revision" }>;
/** A served `confirmation-required`: what the restore asks before it goes on. */
export type RestoreQuestion = Extract<
  BrowserHistoryValueV1,
  { kind: "restore"; outcome: "confirmation-required" }
>;
type RevisionEntry = Extract<
  BrowserHistoryValueV1,
  { kind: "revisions" }
>["page"]["entries"][number];

export interface RestorePorts {
  readonly send: (request: RestoreRequest) => Promise<HistoryCommandResult>;
  /** Asks `question`; null cancels the restore. */
  readonly ask: (question: RestoreQuestion) => Promise<RestoreConfirmationAnswerV1 | null>;
}

/** The settled outcome: anything but `confirmation-required`; null when its confirmation was cancelled. */
export async function runRestore(
  request: RestoreRequest,
  ports: RestorePorts,
): Promise<HistoryCommandResult | null> {
  for (;;) {
    const outcome = await ports.send(request);
    if (
      outcome.kind !== "served" ||
      outcome.value.kind !== "restore" ||
      outcome.value.outcome !== "confirmation-required"
    )
      return outcome;
    const answer = await ports.ask(outcome.value);
    if (answer === null) return null;
    request = { ...request, confirmation: answer };
  }
}

/** A settled restore's `accepted` or `unchanged`; null for a refusal or an unknown outcome. */
export function restored(outcome: HistoryCommandResult): "accepted" | "unchanged" | null {
  return outcome.kind === "served" &&
    outcome.value.kind === "restore" &&
    outcome.value.outcome !== "confirmation-required"
    ? outcome.value.outcome
    : null;
}

/** A fresh operation id, prefixed `prefix` (Undo's `undo:`). */
export function operationId(prefix = ""): string {
  return `${prefix}${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
}

/** A `restore_revision` request with a fresh operation id prefixed `prefix`. */
export function restoreRequest(
  target: RestoreRequest["target"],
  expectedLatest: RestoreRequest["expectedLatest"],
  prefix = "",
): RestoreRequest {
  return { kind: "restore_revision", operationId: operationId(prefix), target, expectedLatest };
}

/**
 * The question a running restore waits on, for its dialog. `ask` opens it (a question still open
 * is cancelled); `answer` replies, and the dialog stays open while the answer runs; null cancels
 * and closes it. `close` clears it once the restore settles.
 */
export interface RestoreQuestionState {
  readonly question: Accessor<RestoreQuestion | null>;
  readonly assessment: () => RestoreAssessment | null;
  readonly ask: (next: RestoreQuestion) => Promise<RestoreConfirmationAnswerV1 | null>;
  readonly answer: (value: RestoreConfirmationAnswerV1 | null) => void;
  readonly close: () => void;
}

export function createRestoreQuestion(): RestoreQuestionState {
  const [question, setQuestion] = createSignal<RestoreQuestion | null>(null);
  let reply: ((answer: RestoreConfirmationAnswerV1 | null) => void) | null = null;
  const answer = (value: RestoreConfirmationAnswerV1 | null): void => {
    const pending = reply;
    reply = null;
    if (value === null) setQuestion(null);
    pending?.(value);
  };
  return {
    question,
    assessment: (): RestoreAssessment | null => {
      const current = question();
      return current === null
        ? null
        : { confirmation: current.confirmation, rejected: current.rejectedConfirmation === true };
    },
    ask: (next: RestoreQuestion): Promise<RestoreConfirmationAnswerV1 | null> => {
      reply?.(null);
      return new Promise((resolve) => {
        reply = resolve;
        setQuestion(next);
      });
    },
    answer,
    close: (): void => answer(null),
  };
}

/**
 * History's revisions, newest first, read page by page until they list `revisionId`; null when
 * history is unreadable, changed between pages, or does not list it.
 */
export async function readRevisionsTo(
  read: RevisionPageRead,
  revisionId: string,
): Promise<readonly RevisionEntry[] | null> {
  const pager = revisionPager(read);
  for (let page = await pager.more(); page !== null; page = await pager.more())
    if (page.some((entry) => entry.annotation.accepted.acceptedRevisionId === revisionId))
      return pager.entries;
  return null;
}
