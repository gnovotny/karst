// The person's answer to an agent's held source change: a confirmation that lists
// misfit rows is answered here or with `karst confirm`, never by the agent. Rename questions
// are answered here too (the agent may answer them by declaring renames). Pure, except for the
// context the panel provides; `tool-card.tsx` renders it with `RenameForm` and `MisfitForm`.

import { createContext } from "solid-js";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeMisfitV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
} from "@karst/authoring-surface/project-history-contract";
import {
  parseHistoryShapeMisfitsV1,
  parseHistoryShapePrefilledChoicesV1,
  parseHistoryShapeRenameQuestionsV1,
} from "@karst/authoring-surface/project-history-shape";
import type { HelmCommandV1, HelmOperationConfirmationV1 } from "./protocol";
import type { HelmCommandResult } from "./binding";

type Choices = Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
type Renames = Readonly<Record<string, HistoryShapeRenameAnswerV1>>;

/** Sends the person's confirmation through the panel's session. */
export type ConfirmOperation = (
  operationId: string,
  choices: Choices,
  renames?: Renames,
) => Promise<OperationConfirmOutcome>;
/** The context's value outside any provider. */
const NO_PROVIDER = (): ConfirmOperation | null => null;

/**
 * The chat's confirmation, or null where it has none (a host outside the chat, or the
 * conversation's policy refuses `confirm_operation`). Helm's panel provides it, and an application
 * chat provides its own where no host did. An accessor: the provider reads its value once, and the
 * selected conversation, hence the answer, changes while a card is mounted.
 */
export const OperationConfirmContext = createContext<() => ConfirmOperation | null>(NO_PROVIDER);

/** Whether a host above provided {@link OperationConfirmContext}, null included. */
export function providesOperationConfirm(value: () => ConfirmOperation | null): boolean {
  return value !== NO_PROVIDER;
}

export { pendingMisfitConfirmation, type PendingMisfitConfirmation } from "./misfit-confirmation";

/**
 * What a Decline shows: nothing once sent; a refusal (`send` threw, such as Send's return to the
 * latest revision keeping it unsent) says why where a refused confirm does, and the hold stays.
 */
export async function declineOutcome(
  send: () => Promise<void>,
): Promise<OperationConfirmOutcome | null> {
  try {
    await send();
    return null;
  } catch (error) {
    return { kind: "refused", message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The panel command that confirms `operationId`: rename answers while rename questions are listed,
 * else one choice per misfit with the rename answers already taken.
 */
export function confirmOperationCommand(
  operationId: string,
  choices: Choices,
  renames?: Renames,
): HelmCommandV1 {
  return {
    type: "confirm_operation",
    operationId,
    ...(Object.keys(choices).length === 0 ? {} : { choices }),
    ...(renames === undefined || Object.keys(renames).length === 0 ? {} : { renames }),
  };
}

export type OperationConfirmOutcome =
  | { readonly kind: "saved" }
  /** Still asks: the misfits or rename questions now listed (they may have changed), the answers taken, and why. */
  | {
      readonly kind: "asks-again";
      readonly misfits: readonly HistoryShapeMisfitV1[];
      readonly renameQuestions: readonly HistoryShapeRenameQuestionV1[];
      readonly renames?: Renames;
      readonly prefilledChoices?: Choices;
      readonly message: string;
    }
  | { readonly kind: "refused"; readonly message: string };

function messageOf(
  diagnostics: HelmOperationConfirmationV1["diagnostics"],
  fallback: string,
): string {
  return diagnostics.length === 0
    ? fallback
    : diagnostics.map((row) => `${row.code}: ${row.message}`).join("; ");
}

/** What the person sees after a confirm: never shown as saved unless the reply says so. */
export function operationConfirmOutcome(
  result: HelmCommandResult,
  failureText: (failure: Extract<HelmCommandResult, { ok: false }>["failure"]) => string,
): OperationConfirmOutcome {
  if (!result.ok) return { kind: "refused", message: failureText(result.failure) };
  const data = result.response.data as Partial<HelmOperationConfirmationV1> | undefined;
  const diagnostics = Array.isArray(data?.diagnostics) ? data.diagnostics : [];
  switch (data?.status) {
    case "saved":
      return { kind: "saved" };
    case "confirmation-required": {
      let misfits: readonly HistoryShapeMisfitV1[] = [];
      let renameQuestions: readonly HistoryShapeRenameQuestionV1[] = [];
      let prefilledChoices: Choices | undefined;
      try {
        misfits =
          data.confirmation?.misfits === undefined
            ? []
            : parseHistoryShapeMisfitsV1(data.confirmation.misfits);
        renameQuestions =
          data.confirmation?.renameQuestions === undefined
            ? []
            : parseHistoryShapeRenameQuestionsV1(data.confirmation.renameQuestions);
        prefilledChoices =
          data.confirmation?.prefilledChoices === undefined
            ? undefined
            : parseHistoryShapePrefilledChoicesV1(data.confirmation.prefilledChoices, misfits);
      } catch (error) {
        return {
          kind: "refused",
          message: `The confirmation reply is malformed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      const renames = data.confirmation?.renames;
      return {
        kind: "asks-again",
        misfits,
        renameQuestions,
        ...(renames === undefined ? {} : { renames }),
        ...(prefilledChoices === undefined ? {} : { prefilledChoices }),
        message: messageOf(
          diagnostics,
          renameQuestions.length === 0 && misfits.length > 0 && renames !== undefined
            ? "Renames taken; now choose what happens to the rows that do not fit"
            : "The change still needs confirmation",
        ),
      };
    }
    case "uncertain":
      return {
        kind: "refused",
        message: messageOf(diagnostics, "The save outcome is unknown; it is being reconciled"),
      };
    case "unavailable":
      return { kind: "refused", message: "Nothing is waiting for this confirmation any more" };
    case "refused":
      return { kind: "refused", message: messageOf(diagnostics, "The change was refused") };
    default:
      return { kind: "refused", message: "The confirmation reply is malformed" };
  }
}
