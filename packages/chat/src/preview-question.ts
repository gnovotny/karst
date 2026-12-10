// A streamed call's preview question as the person reads and answers it on the call's tool row:
// the admission subjects grouped by path ("Already allowed", then what Allow covers, with the
// full count), the rename and misfit forms seeded from the question's prefill and from what the
// person picked on the question it replaced, readiness, the `answer_preview` command and its
// outcome. Pure, except for the context the chat provides; `misfit-form.tsx` renders it.

import { createContext } from "solid-js";
import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeMisfitV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
} from "@karst/authoring-surface/project-history-contract";
import type { HelmCommandResult } from "./binding";
import {
  choicesOf,
  renameAnswersOf,
  renameSelectionsOfAnswers,
  selectionsOfChoices,
  type MisfitSelection,
  type MisfitSelections,
  type RenameSelections,
} from "./misfit-choices";
import type {
  HelmCommandV1,
  HelmPreviewAnswerV1,
  HelmPreviewQuestion,
  HelmPreviewSubjectLabelV1,
} from "./protocol";

type Choices = Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
type Renames = Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
type Admission = NonNullable<HelmPreviewQuestion["admission"]>;
export type AnswerPreviewCommand = Extract<HelmCommandV1, { readonly type: "answer_preview" }>;

const code = (text: string): string => `\`${text}\``;

// ---------------------------------------------------------------------------------------------
// Admission
// ---------------------------------------------------------------------------------------------

const REASON_TEXT: Readonly<Record<string, string>> = {
  "removes-authored-objects": "remove code",
  "blast-radius-budget-exceeded": "change or remove more code than the budget allows",
  "external-auth-effect-widening": "give code new external effects",
  "impact-gaps-relevant": "change code whose impact Karst cannot trace",
};

/** One subject as a line under its path: "`Home.title`", "element `e3` in `Home`". */
export function previewLabelText(label: HelmPreviewSubjectLabelV1): string {
  const owner = label.name === undefined ? "" : ` in ${code(label.name)}`;
  switch (label.kind) {
    case "file":
      return "the whole file";
    case "declaration":
      return code(label.name ?? label.path);
    case "element":
      return `element ${code(label.site ?? "")}${owner}`;
    case "binding":
      return `${label.event === undefined ? "" : `${code(label.event)} `}binding ${code(label.site ?? "")}${owner}`;
    case "callable":
      return label.edge === undefined
        ? code(label.name ?? label.path)
        : `${code(label.name ?? label.path)} gains ${label.edge.kind} ${code(label.edge.subject)}`;
    case "gap":
      return `untraced: ${label.name ?? "unknown"}`;
  }
}

export interface PreviewLabelGroup {
  readonly path: string;
  readonly items: readonly string[];
}

/** Labels grouped by path, paths and items in the order the question lists them. */
export function previewLabelGroups(
  labels: readonly HelmPreviewSubjectLabelV1[],
): readonly PreviewLabelGroup[] {
  const groups = new Map<string, string[]>();
  for (const label of labels) {
    const items = groups.get(label.path) ?? [];
    items.push(previewLabelText(label));
    groups.set(label.path, items);
  }
  return [...groups].map(([path, items]) => ({ path, items }));
}

export interface PreviewAdmissionView {
  /** "This change needs your OK to remove code." */
  readonly sentence: string;
  /** Subjects the person allowed earlier in this call; empty when none. */
  readonly allowed: readonly PreviewLabelGroup[];
  /** "Removes" or "Affects", "Also removes" beside an allowed list. */
  readonly askedHeading: string;
  readonly asked: readonly PreviewLabelGroup[];
  /** "and 6 more", or null when every subject asked is listed. */
  readonly more: string | null;
  /** What Allow covers, the full count included (Q30). */
  readonly cover: string;
}

/** The admission part of a preview question as the card words it. */
export function previewAdmissionView(admission: Admission): PreviewAdmissionView {
  const removes = admission.reasons.every((reason) => reason === "removes-authored-objects");
  const verb = removes ? "removes" : "affects";
  const reasons = admission.reasons.map((reason) => REASON_TEXT[reason] ?? code(reason));
  return {
    sentence: `This change needs your OK to ${reasons.join(", and to ")}.`,
    allowed: previewLabelGroups(admission.allowed),
    askedHeading:
      admission.allowed.length > 0 ? `Also ${verb}` : `${verb[0]!.toUpperCase()}${verb.slice(1)}`,
    asked: previewLabelGroups(admission.asked),
    more: admission.more > 0 ? `and ${String(admission.more)} more` : null,
    cover:
      admission.more > 0
        ? `Allow covers all ${String(admission.total)}: the ${String(admission.asked.length)} listed and ${String(admission.more)} more not listed.`
        : admission.total === 1
          ? "Allow covers the one listed."
          : `Allow covers the ${String(admission.total)} listed.`,
  };
}

// ---------------------------------------------------------------------------------------------
// Shape
// ---------------------------------------------------------------------------------------------

/** The rename questions a preview question lists, or null when it lists none. */
export function previewRenameQuestions(
  question: HelmPreviewQuestion,
): readonly HistoryShapeRenameQuestionV1[] | null {
  return question.shape !== undefined && "renameQuestions" in question.shape
    ? question.shape.renameQuestions
    : null;
}

/** The misfits a preview question lists, or null when it lists none. */
export function previewMisfits(
  question: HelmPreviewQuestion,
): readonly HistoryShapeMisfitV1[] | null {
  return question.shape !== undefined && "misfits" in question.shape
    ? question.shape.misfits
    : null;
}

/** What the person picked on a question's forms, kept with what it listed. */
export interface PreviewSelections {
  readonly misfits: readonly HistoryShapeMisfitV1[];
  readonly misfitSelections: MisfitSelections;
  readonly renameQuestions: readonly HistoryShapeRenameQuestionV1[];
  readonly renameSelections: RenameSelections;
}

/** An option's identity across questions: everything but its row count. */
const optionKey = (option: object): string =>
  JSON.stringify(Object.entries(option).filter(([key]) => key !== "rows"));

/**
 * The person's picks on a replaced question that still apply to `next`: per misfit id still
 * listed, the same option (by action and value, not position), typed text kept.
 */
export function carryMisfitSelections(
  previous: readonly HistoryShapeMisfitV1[],
  selections: MisfitSelections,
  next: readonly HistoryShapeMisfitV1[],
): MisfitSelections {
  const before = new Map(previous.map((misfit) => [misfit.id, misfit]));
  const carried: Record<string, MisfitSelection> = Object.create(null);
  for (const misfit of next) {
    const old = before.get(misfit.id);
    const selection = Object.hasOwn(selections, misfit.id) ? selections[misfit.id] : undefined;
    const option = selection === undefined ? undefined : old?.options[selection.option];
    if (selection === undefined || option === undefined) continue;
    const index = misfit.options.findIndex((offered) => optionKey(offered) === optionKey(option));
    if (index >= 0) carried[misfit.id] = { option: index, text: selection.text };
  }
  return carried;
}

/** As {@link carryMisfitSelections}, for rename questions. */
export function carryRenameSelections(
  previous: readonly HistoryShapeRenameQuestionV1[],
  selections: RenameSelections,
  next: readonly HistoryShapeRenameQuestionV1[],
): RenameSelections {
  const before = new Map(previous.map((question) => [question.id, question]));
  const carried: Record<string, number> = Object.create(null);
  for (const question of next) {
    const index = Object.hasOwn(selections, question.id) ? selections[question.id] : undefined;
    const option = index === undefined ? undefined : before.get(question.id)?.options[index];
    if (option === undefined) continue;
    const at = question.options.findIndex((offered) => optionKey(offered) === optionKey(option));
    if (at >= 0) carried[question.id] = at;
  }
  return carried;
}

/**
 * What the person picked on the question `question` replaced, for the ids `question` still lists,
 * the same option by action and value.
 */
export function carryPreviewSelections(
  question: HelmPreviewQuestion,
  carried: PreviewSelections | undefined,
): PreviewSelections {
  const misfits = previewMisfits(question) ?? [];
  const renameQuestions = previewRenameQuestions(question) ?? [];
  return {
    misfits,
    misfitSelections:
      carried === undefined
        ? {}
        : carryMisfitSelections(carried.misfits, carried.misfitSelections, misfits),
    renameQuestions,
    renameSelections:
      carried === undefined
        ? {}
        : carryRenameSelections(carried.renameQuestions, carried.renameSelections, renameQuestions),
  };
}

/**
 * The selections a question's forms start from: its prefill (earlier answers still offered), then
 * what the person picked on the question it replaced ({@link carryPreviewSelections}).
 */
export function seedPreviewSelections(
  question: HelmPreviewQuestion,
  carried?: PreviewSelections,
): PreviewSelections {
  const kept = carryPreviewSelections(question, carried);
  const shape = question.shape;
  const prefilled = shape !== undefined && "misfits" in shape ? shape.prefilledChoices : {};
  const earlier = shape !== undefined && "renameQuestions" in shape ? shape.renames : {};
  return {
    ...kept,
    misfitSelections: {
      ...selectionsOfChoices(kept.misfits, prefilled),
      ...kept.misfitSelections,
    },
    renameSelections: {
      ...renameSelectionsOfAnswers(kept.renameQuestions, earlier),
      ...kept.renameSelections,
    },
  };
}

/** The answers the selections make: null for a listed part not fully answered, {} for one not asked. */
export function previewShapeAnswers(selections: PreviewSelections): {
  readonly choices: Choices | null;
  readonly renames: Renames | null;
} {
  return {
    choices: choicesOf(selections.misfits, selections.misfitSelections),
    renames:
      selections.renameQuestions.length === 0
        ? {}
        : renameAnswersOf(selections.renameQuestions, selections.renameSelections),
  };
}

// ---------------------------------------------------------------------------------------------
// The answer
// ---------------------------------------------------------------------------------------------

export interface PreviewAnswerDraft {
  /** Allow (true) or Don't allow (false); only a question that asks admission takes one. */
  readonly consent?: boolean;
  /** {@link choicesOf}'s result for the listed misfits. */
  readonly choices: Choices | null;
  /** {@link renameAnswersOf}'s result for the listed rename questions. */
  readonly renames: Renames | null;
}

/** Whether the listed rename questions and misfits are all answered (a decline needs them too). */
export function previewShapeReady(
  question: HelmPreviewQuestion,
  draft: PreviewAnswerDraft,
): boolean {
  return (
    (previewRenameQuestions(question) === null || draft.renames !== null) &&
    (previewMisfits(question) === null || draft.choices !== null)
  );
}

/**
 * The `answer_preview` command for `question`, or null while it is not ready: `consent` exactly
 * when it asks admission, a choice for each listed misfit, an answer for each listed rename
 * question, and nothing it does not ask.
 */
export function answerPreviewCommand(
  question: HelmPreviewQuestion,
  draft: PreviewAnswerDraft,
): AnswerPreviewCommand | null {
  if ((question.admission !== undefined) !== (draft.consent !== undefined)) return null;
  if (!previewShapeReady(question, draft)) return null;
  const renames = previewRenameQuestions(question) === null ? null : draft.renames;
  const choices = previewMisfits(question) === null ? null : draft.choices;
  return {
    type: "answer_preview",
    questionId: question.questionId,
    ...(draft.consent === undefined ? {} : { consent: draft.consent }),
    ...(choices === null ? {} : { choices }),
    ...(renames === null ? {} : { renames }),
  };
}

export type PreviewAnswerOutcome =
  | { readonly kind: "taken" }
  | { readonly kind: "refused"; readonly message: string };

/** What the person sees after an answer: taken only when the reply says so; a refusal's own words. */
export function previewAnswerOutcome(
  result: HelmCommandResult,
  failureText: (failure: Extract<HelmCommandResult, { ok: false }>["failure"]) => string,
): PreviewAnswerOutcome {
  if (!result.ok) return { kind: "refused", message: failureText(result.failure) };
  const data = result.response.data as Partial<HelmPreviewAnswerV1> | undefined;
  return data?.status === "taken"
    ? { kind: "taken" }
    : { kind: "refused", message: "The answer reply is malformed" };
}

/**
 * Sends an answer after `gate` (`ChatController.answerGate`): a reason refuses with that line and
 * sends nothing; else the reply as `previewAnswerOutcome` says.
 */
export async function sendPreviewAnswer(
  gate: (() => Promise<string | null>) | undefined,
  send: () => Promise<HelmCommandResult>,
  failureText: (failure: Extract<HelmCommandResult, { ok: false }>["failure"]) => string,
): Promise<PreviewAnswerOutcome> {
  const unsent = gate === undefined ? null : await gate();
  if (unsent !== null) return { kind: "refused", message: unsent };
  return previewAnswerOutcome(await send(), failureText);
}

/** Sends the person's answer through the conversation that shows the question. */
export type AnswerPreview = (command: AnswerPreviewCommand) => Promise<PreviewAnswerOutcome>;

/**
 * The chat's preview answer, or null where the person cannot answer here: outside a chat log, or
 * where the conversation's policy refuses `confirm_operation` (it refuses `answer_preview` too).
 * The chat log provides it; it has no `karst confirm` form, so null shows no control.
 */
export const PreviewAnswerContext = createContext<() => AnswerPreview | null>(() => null);
