// Misfit choices for a restore confirmation: the sentence and option labels the person
// reads, the choice state, value parsing, and the `choices` object a resubmission carries. Rename
// questions likewise: their sentence, labels and the `renames` answers. Pure; the Undo/Redo
// dialog, the History panel and the agent change card share it (`misfit-form.tsx` renders it).

import type {
  HistoryShapeMisfitChoiceV1,
  HistoryShapeRenameAnswerV1,
  HistoryShapeRenameQuestionV1,
  RestoreConfirmationAnswerV1,
} from "@karst/authoring-surface/project-history-contract";
import type { BrowserRestoreConfirmationV1 } from "@karst/authoring-surface/project-history-browser";

type Misfit = NonNullable<BrowserRestoreConfirmationV1["misfits"]>[number];
export type MisfitOption = Misfit["options"][number];
/** `values`: a multiple enum's set, ticked from the option's `values`, its text the JSON array. */
export type MisfitInputKind = "string" | "number" | "boolean" | "date" | "json" | "values";

/** A person's pick for one misfit: an index into its `options`, and the typed value if it asks for one. */
export interface MisfitSelection {
  readonly option: number;
  readonly text: string;
}
/** Selections by misfit id; a misfit with no entry has no pick yet. */
export type MisfitSelections = Readonly<Record<string, MisfitSelection>>;

/** The value bytes the contract accepts for a `set-value` choice (project-history-contract). */
const VALUE_BYTES_MAX = 4096;

const code = (text: string): string => `\`${text}\``;
const rowsOf = (count: number): string => `${count} ${count === 1 ? "row" : "rows"}`;

/** "3 Todo rows have status `archived`, which this revision does not allow" */
export function misfitSentence(misfit: Misfit): string {
  const rows = misfit.rows;
  const have = rows === 1 ? "has" : "have";
  const subject = `${rows} ${code(misfit.entity)} ${rows === 1 ? "row" : "rows"}`;
  switch (misfit.kind) {
    case "enum":
      return `${subject} ${have} ${code(misfit.field)} ${code(misfit.value ?? "")}, which this revision does not allow`;
    case "not-null":
      return `${subject} ${have} no value for ${code(misfit.field)}, which this revision requires`;
    case "unique":
      return `${subject} ${rows === 1 ? "shares" : "share"} a ${code(misfit.field)} value with another row, which this revision requires to be unique`;
    case "retained-collision":
      return (
        `${code(misfit.entity)} keeps a column ${code(misfit.field)} of type ${code(misfit.retainedType ?? "unknown")} (${rowsOf(rows)} with values) ` +
        `that this revision declares as ${code(misfit.declaredType ?? "unknown")}`
      );
    case "removed-data":
      return misfit.field === ""
        ? `This revision removes ${code(misfit.entity)}; removed data is set to be deleted, and its table holds ${rowsOf(rows)}`
        : `This revision removes ${code(misfit.entity)}.${code(misfit.field)}; removed data is set to be deleted, and ${rowsOf(rows)} ${rows === 1 ? "holds" : "hold"} a value`;
  }
}

/** "Change to `done` (3 rows)", "Delete these rows (3 rows)", "Keep one row per value, delete 2". */
export function optionLabel(misfit: Misfit, option: MisfitOption): string {
  const rows = rowsOf(option.rows);
  switch (option.action) {
    case "map-value":
      return `Change to ${code(option.to)} (${rows})`;
    case "remove-value":
      return `Remove ${code(misfit.value ?? "")} from these rows (${rows})`;
    case "set-value":
      return !("input" in option)
        ? `Set to ${code(option.value)} (${rows})`
        : option.input === "values"
          ? `Set to values you choose (${rows})`
          : `Set to ${option.input === "date" ? "a date" : `a ${option.input}`} you enter (${rows})`;
    case "delete-rows":
      return `Delete these rows (${rows})`;
    case "keep-one":
      return `Keep one row per value, delete ${option.rows}`;
    case "delete-retained-column":
      return `Delete the retained column ${code(misfit.field)} (${rows})`;
    case "delete-removed":
      return misfit.field === ""
        ? `Delete the table and its ${rows}`
        : `Delete the column and its values (${rows})`;
  }
}

/** Why Delete is not offered, or null when nothing blocks it. */
export function blockedNote(misfit: Misfit): string | null {
  const blocks = misfit.blockedBy;
  if (blocks === undefined || blocks.length === 0) return null;
  return `Delete is unavailable: ${blocks
    .map(
      (block) =>
        `${rowsOf(block.rows)} of ${code(block.entity)} reference these rows through ${code(block.field)}`,
    )
    .join("; ")}`;
}

/** Why Remove is not offered on a required set, or null when it is. */
export function emptyingNote(misfit: Misfit): string | null {
  const rows = misfit.emptying;
  return rows === undefined || rows === 0
    ? null
    : `Remove is unavailable: ${rowsOf(rows)} ${rows === 1 ? "holds" : "hold"} no value that stays, and ${code(misfit.field)} is required`;
}

/** Why some value options are missing, or null. */
export function duplicatingNote(misfit: Misfit): string | null {
  return misfit.duplicating === undefined || misfit.duplicating.length === 0
    ? null
    : `Some value options are unavailable: they would give several rows the same ${code(misfit.field)} value`;
}

/** The input kind of the option a selection picks, or null when it takes no typed value. */
export function inputKind(
  misfit: Misfit,
  selection: MisfitSelection | undefined,
): MisfitInputKind | null {
  const option = selection === undefined ? undefined : misfit.options[selection.option];
  return option !== undefined && option.action === "set-value" && "input" in option
    ? option.input
    : null;
}

export type ParsedValue =
  | { readonly ok: true; readonly value: string | number | boolean | object }
  | { readonly ok: false; readonly reason: string };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses a typed value of `kind`. A date is `YYYY-MM-DD` (a date input) and becomes UTC epoch milliseconds. */
export function parseTypedValue(kind: MisfitInputKind, text: string): ParsedValue {
  let value: string | number | boolean | object;
  switch (kind) {
    case "string":
      if (text.trim() === "") return { ok: false, reason: "Enter a value" };
      value = text;
      break;
    case "number": {
      const number = text.trim() === "" ? Number.NaN : Number(text);
      if (!Number.isFinite(number)) return { ok: false, reason: "Enter a number" };
      value = number;
      break;
    }
    case "boolean":
      if (text !== "true" && text !== "false") return { ok: false, reason: "Choose true or false" };
      value = text === "true";
      break;
    case "date": {
      const match = DATE.exec(text);
      if (match === null) return { ok: false, reason: "Enter a date" };
      const epoch = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      const day = new Date(epoch);
      if (
        Number.isNaN(epoch) ||
        day.getUTCFullYear() !== Number(match[1]) ||
        day.getUTCMonth() !== Number(match[2]) - 1 ||
        day.getUTCDate() !== Number(match[3])
      )
        return { ok: false, reason: "Enter a real date" };
      value = epoch;
      break;
    }
    case "json": {
      try {
        value = JSON.parse(text) as string | number | boolean | object;
      } catch {
        return { ok: false, reason: "Enter valid JSON" };
      }
      if (value === null) return { ok: false, reason: "null is not a value" };
      break;
    }
    case "values": {
      const chosen = valuesOfText(text);
      if (chosen === null || chosen.length === 0) return { ok: false, reason: "Choose a value" };
      value = chosen;
      break;
    }
  }
  if (new TextEncoder().encode(JSON.stringify(value)).length > VALUE_BYTES_MAX)
    return { ok: false, reason: "Value is too long" };
  return { ok: true, value };
}

/** The choice a selection makes, or null while the pick is missing or its typed value is invalid. */
export function choiceOf(
  misfit: Misfit,
  selection: MisfitSelection | undefined,
): HistoryShapeMisfitChoiceV1 | null {
  const option = selection === undefined ? undefined : misfit.options[selection.option];
  if (selection === undefined || option === undefined) return null;
  switch (option.action) {
    case "map-value":
      return { action: "map-value", to: option.to };
    case "remove-value":
      return { action: "remove-value" };
    case "set-value": {
      if (!("input" in option)) return { action: "set-value", value: option.value };
      const parsed = parseTypedValue(option.input, selection.text);
      return parsed.ok
        ? {
            action: "set-value",
            value: parsed.value as Extract<
              HistoryShapeMisfitChoiceV1,
              { action: "set-value" }
            >["value"],
          }
        : null;
    }
    case "delete-rows":
      return { action: "delete-rows" };
    case "keep-one":
      return { action: "keep-one" };
    case "delete-retained-column":
      return { action: "delete-retained-column" };
    case "delete-removed":
      return { action: "delete-removed" };
  }
}

/** One choice per misfit, or null while any misfit lacks a valid choice. */
export function choicesOf(
  misfits: readonly Misfit[],
  selections: MisfitSelections,
): Record<string, HistoryShapeMisfitChoiceV1> | null {
  const choices: Record<string, HistoryShapeMisfitChoiceV1> = Object.create(null);
  for (const misfit of misfits) {
    const choice = choiceOf(misfit, selections[misfit.id]);
    if (choice === null) return null;
    choices[misfit.id] = choice;
  }
  return choices;
}

/** The selections after the person picks option `option` of `misfit`; the typed text is kept. */
export function selectOption(
  selections: MisfitSelections,
  misfit: Misfit,
  option: number,
): MisfitSelections {
  return { ...selections, [misfit.id]: { option, text: selections[misfit.id]?.text ?? "" } };
}

/** The values a `values` text holds, or null when it is no array of strings. */
function valuesOfText(text: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) && parsed.every((entry) => typeof entry === "string")
      ? parsed
      : null;
  } catch {
    return null;
  }
}

/** The values a `values` selection has ticked, none when it has no valid text. */
export function chosenValues(selection: MisfitSelection | undefined): readonly string[] {
  return selection === undefined ? [] : (valuesOfText(selection.text) ?? []);
}

/**
 * The selections after the person ticks or unticks `value` of the `values` option picked for
 * `misfit`: the ticked values in the option's order, and no text once none is ticked.
 */
export function toggleSetValue(
  selections: MisfitSelections,
  misfit: Misfit,
  value: string,
): MisfitSelections {
  const current = selections[misfit.id];
  const option = current === undefined ? undefined : misfit.options[current.option];
  if (option?.action !== "set-value" || !("input" in option) || option.input !== "values")
    return selections;
  const ticked = new Set(chosenValues(current));
  if (!ticked.delete(value)) ticked.add(value);
  const next = option.values.filter((entry) => ticked.has(entry));
  return typeValue(selections, misfit, next.length === 0 ? "" : JSON.stringify(next));
}

/** The selections after the person types `text` into the value of the option picked for `misfit`. */
export function typeValue(
  selections: MisfitSelections,
  misfit: Misfit,
  text: string,
): MisfitSelections {
  const current = selections[misfit.id];
  return current === undefined
    ? selections
    : { ...selections, [misfit.id]: { option: current.option, text } };
}

type RenameAnswers = Readonly<Record<string, HistoryShapeRenameAnswerV1>>;
/** A person's pick for each rename question: an index into its `options`. */
export type RenameSelections = Readonly<Record<string, number>>;

/** "`Todo.title` is removed, and `name` is added" or "Collection `Todo` is removed, and `Task` is added" */
export function renameQuestionSentence(question: HistoryShapeRenameQuestionV1): string {
  const added = question.options.flatMap((option) =>
    option.action === "rename" ? [code(option.to)] : [],
  );
  const subject =
    question.kind === "field"
      ? `Field ${code(`${question.entity ?? ""}.${question.from}`)}`
      : `Collection ${code(question.from)}`;
  return `${subject} is removed, and ${added.join(" or ")} ${added.length === 1 ? "is" : "are"} added. Is it a rename?`;
}

/** "Rename to `name`: its values move" or "Unrelated: `title` is kept, `name` starts empty". */
export function renameOptionLabel(
  question: HistoryShapeRenameQuestionV1,
  option: HistoryShapeRenameAnswerV1,
): string {
  const moved = question.kind === "field" ? "its values move" : "its rows and references move";
  if (option.action === "rename") return `Rename to ${code(option.to)}: ${moved}`;
  return `Unrelated: ${code(question.from)} is kept, the new ${question.kind === "field" ? "field starts" : "collection starts"} empty`;
}

/** The selections after the person picks option `option` of `question`. */
export function selectRename(
  selections: RenameSelections,
  question: HistoryShapeRenameQuestionV1,
  option: number,
): RenameSelections {
  return { ...selections, [question.id]: option };
}

/** The scope a rename takes its `to` in: the collection names, or the field names of one collection. */
const renameScope = (question: HistoryShapeRenameQuestionV1, to: string): string =>
  question.kind === "entity"
    ? `entity\u0000${to}`
    : `field\u0000${question.entity ?? ""}\u0000${to}`;

/**
 * Why the picks cannot be sent, or null: two questions renaming onto one name. Only one may take
 * a name; the service refuses the pair (KST_RENAME_ANSWERS_INVALID) as well.
 */
export function renameConflict(
  questions: readonly HistoryShapeRenameQuestionV1[],
  selections: RenameSelections,
): string | null {
  const taken = new Map<string, HistoryShapeRenameQuestionV1>();
  for (const question of questions) {
    const option =
      selections[question.id] === undefined
        ? undefined
        : question.options[selections[question.id]!];
    if (option?.action !== "rename") continue;
    const other = taken.get(renameScope(question, option.to));
    if (other !== undefined)
      return `${code(other.from)} and ${code(question.from)} cannot both be renamed to ${code(option.to)}; choose it for one of them`;
    taken.set(renameScope(question, option.to), question);
  }
  return null;
}

/** One answer per rename question, or null while any lacks a pick or two picks take one name. */
export function renameAnswersOf(
  questions: readonly HistoryShapeRenameQuestionV1[],
  selections: RenameSelections,
): Record<string, HistoryShapeRenameAnswerV1> | null {
  if (renameConflict(questions, selections) !== null) return null;
  const answers: Record<string, HistoryShapeRenameAnswerV1> = Object.create(null);
  for (const question of questions) {
    const option =
      selections[question.id] === undefined
        ? undefined
        : question.options[selections[question.id]!];
    if (option === undefined) return null;
    answers[question.id] = option;
  }
  return answers;
}

/**
 * The resubmission for a confirmation, or null when it is not ready: the same policy reasons, plus
 * `renames` while it lists rename questions (they are answered first, alone), else `choices` when it
 * lists misfits, with the rename answers it already took. `choices` is what {@link choicesOf}
 * returned, `renames` what {@link renameAnswersOf} returned.
 */
export function restoreAnswer(
  confirmation: BrowserRestoreConfirmationV1,
  choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>> | null,
  renames: RenameAnswers | null = null,
): RestoreConfirmationAnswerV1 | null {
  const base = {
    assessmentId: confirmation.assessmentId as `aa2_b3:${string}`,
    reasons: confirmation.reasons,
  };
  if (confirmation.renameQuestions !== undefined && confirmation.renameQuestions.length > 0) {
    return renames === null ? null : { ...base, renames: { ...confirmation.renames, ...renames } };
  }
  const withMisfits = confirmation.misfits !== undefined && confirmation.misfits.length > 0;
  if (withMisfits && choices === null) return null;
  return {
    ...base,
    ...(withMisfits && choices !== null ? { choices } : {}),
    ...(confirmation.renames === undefined ? {} : { renames: confirmation.renames }),
  };
}

/** The text a typed-value input shows for `value`, or null when `kind` cannot hold it. */
function typedText(kind: MisfitInputKind, value: unknown): string | null {
  switch (kind) {
    case "string":
      return typeof value === "string" ? value : null;
    case "number":
    case "boolean":
      return typeof value === kind ? String(value) : null;
    case "date": {
      if (typeof value !== "number" || !Number.isFinite(value)) return null;
      const day = new Date(value);
      return Number.isNaN(day.getTime()) ? null : day.toISOString().slice(0, 10);
    }
    case "json":
      return value === null || value === undefined ? null : JSON.stringify(value);
    case "values":
      return Array.isArray(value) ? JSON.stringify(value) : null;
  }
}

/**
 * The selection that makes `choice` for `misfit`, or null when no option makes it: a fixed option
 * before a typed one, and a typed one only when its text reads back as the same value (a date at
 * UTC midnight, a number as a number).
 */
function selectionOfChoice(
  misfit: Misfit,
  choice: HistoryShapeMisfitChoiceV1,
): MisfitSelection | null {
  const wanted = JSON.stringify(choice);
  const typed = (option: MisfitOption): boolean =>
    option.action === "set-value" && "input" in option;
  const order = misfit.options
    .map((option, index) => ({ option, index }))
    .sort((left, right) => Number(typed(left.option)) - Number(typed(right.option)));
  for (const { option, index } of order) {
    if (option.action !== choice.action) continue;
    const text =
      option.action === "set-value" && "input" in option && choice.action === "set-value"
        ? typedText(option.input, choice.value)
        : "";
    if (text === null) continue;
    const selection = { option: index, text };
    if (JSON.stringify(choiceOf(misfit, selection)) === wanted) return selection;
  }
  return null;
}

/**
 * The selections a form starts from for earlier `choices` (a result's or a preview question's
 * prefill): read by each listed misfit's own id, so a key no listed misfit has is ignored. A
 * choice no option still makes leaves its misfit unpicked.
 */
export function selectionsOfChoices(
  misfits: readonly Misfit[],
  choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>,
): MisfitSelections {
  const selections: Record<string, MisfitSelection> = Object.create(null);
  for (const misfit of misfits) {
    if (!Object.hasOwn(choices, misfit.id)) continue;
    const selection = selectionOfChoice(misfit, choices[misfit.id]!);
    if (selection !== null) selections[misfit.id] = selection;
  }
  return selections;
}

/** The rename selections a form starts from for earlier `answers`, read by each listed question's id. */
export function renameSelectionsOfAnswers(
  questions: readonly HistoryShapeRenameQuestionV1[],
  answers: RenameAnswers,
): RenameSelections {
  const selections: Record<string, number> = Object.create(null);
  for (const question of questions) {
    if (!Object.hasOwn(answers, question.id)) continue;
    const answer = answers[question.id]!;
    const index = question.options.findIndex(
      (option) =>
        option.action === answer.action &&
        (option.action !== "rename" || (answer.action === "rename" && option.to === answer.to)),
    );
    if (index >= 0) selections[question.id] = index;
  }
  return selections;
}
