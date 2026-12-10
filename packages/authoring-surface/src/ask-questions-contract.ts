/**
 * `ask_questions`: the questions an agent asks and the answers a person submits.
 *
 * Types and limits are ported from emdash-build `e072f0f92f35` `src/shared/questionnaire.ts` (MIT).
 * Upstream's parser drops malformed entries and repairs others; this owner refuses them instead,
 * since a dropped question is one the person never sees.
 */

/** Upstream's limits. Lengths count Unicode code points, as JSON Schema's `maxLength` does. */
export const ASK_QUESTIONS_LIMITS_V1 = Object.freeze({
  questions: 5,
  options: 5,
  question: 240,
  option: 160,
  /** An option's `description` and a question's `why`. */
  detail: 300,
  custom: 1_000,
});

export interface AskQuestionOptionV1 {
  readonly label: string;
  readonly description?: string;
  readonly recommended?: boolean;
}

export interface AskQuestionV1 {
  readonly question: string;
  readonly why?: string;
  readonly options?: readonly AskQuestionOptionV1[];
  readonly allow_multiple?: boolean;
  /** Absent allows custom text, as upstream. */
  readonly allow_custom?: boolean;
}

/** One question's answer: `selected` holds option labels, empty when only custom text was given. */
export interface AskQuestionAnswerV1 {
  readonly question: string;
  readonly selected: readonly string[];
  readonly custom: string;
}

export interface AskQuestionsIssueV1 {
  readonly path: readonly (string | number)[];
  readonly expected: string;
}

const L = ASK_QUESTIONS_LIMITS_V1;

function codePoints(value: string): number {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

function refuse(at: string, what: string): never {
  throw new TypeError(`${at} ${what}`);
}

function exact(
  value: unknown,
  at: string,
  required: readonly string[],
  optional: readonly string[],
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    refuse(at, "must be an object");
  const row = value as Record<string, unknown>;
  for (const key of required) if (!Object.hasOwn(row, key)) refuse(`${at}.${key}`, "is required");
  for (const key of Object.keys(row))
    if (!required.includes(key) && !optional.includes(key))
      refuse(`${at}.${key}`, "is not allowed");
  return row;
}

function line(value: unknown, at: string, max: number): string {
  if (typeof value !== "string") refuse(at, "must be a string");
  if (value.trim().length === 0) refuse(at, "must not be blank");
  if (codePoints(value) > max) refuse(at, `exceeds ${String(max)} characters`);
  return value;
}

function flag(value: unknown, at: string): boolean {
  if (typeof value !== "boolean") refuse(at, "must be a boolean");
  return value;
}

/** Case-insensitive, as upstream's duplicate keys. */
const key = (value: string): string => value.trim().toLowerCase();

function ownOption(value: unknown, at: string): AskQuestionOptionV1 {
  const row = exact(value, at, ["label"], ["description", "recommended"]);
  return Object.freeze({
    label: line(row.label, `${at}.label`, L.option),
    ...(row.description === undefined
      ? {}
      : { description: line(row.description, `${at}.description`, L.detail) }),
    ...(row.recommended === undefined
      ? {}
      : { recommended: flag(row.recommended, `${at}.recommended`) }),
  });
}

function ownQuestion(value: unknown, at: string): AskQuestionV1 {
  const row = exact(value, at, ["question"], ["why", "options", "allow_multiple", "allow_custom"]);
  const question = line(row.question, `${at}.question`, L.question);
  let options: readonly AskQuestionOptionV1[] | undefined;
  if (row.options !== undefined) {
    if (!Array.isArray(row.options) || row.options.length === 0 || row.options.length > L.options)
      refuse(`${at}.options`, `must hold 1..${String(L.options)} options`);
    options = Object.freeze(
      row.options.map((option, n) => ownOption(option, `${at}.options[${n}]`)),
    );
    const labels = new Set<string>();
    for (const [n, option] of options.entries()) {
      if (labels.has(key(option.label)))
        refuse(`${at}.options[${n}].label`, "repeats another option's label");
      labels.add(key(option.label));
    }
    if (options.filter((option) => option.recommended === true).length > 1)
      refuse(`${at}.options`, "may recommend at most one option");
  }
  const allowMultiple =
    row.allow_multiple === undefined ? undefined : flag(row.allow_multiple, `${at}.allow_multiple`);
  const allowCustom =
    row.allow_custom === undefined ? undefined : flag(row.allow_custom, `${at}.allow_custom`);
  if (options === undefined && allowCustom === false)
    refuse(at, "has no options and refuses custom text, so it cannot be answered");
  return Object.freeze({
    question,
    ...(row.why === undefined ? {} : { why: line(row.why, `${at}.why`, L.detail) }),
    ...(options === undefined ? {} : { options }),
    ...(allowMultiple === undefined ? {} : { allow_multiple: allowMultiple }),
    ...(allowCustom === undefined ? {} : { allow_custom: allowCustom }),
  });
}

/** The exact question list: 1..5 distinct questions. Throws `TypeError` naming the first fault. */
export function ownAskQuestionsV1(value: unknown, at = "questions"): readonly AskQuestionV1[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > L.questions)
    refuse(at, `must hold 1..${String(L.questions)} questions`);
  const questions = Object.freeze(value.map((row, n) => ownQuestion(row, `${at}[${n}]`)));
  const seen = new Set<string>();
  for (const [n, question] of questions.entries()) {
    if (seen.has(key(question.question)))
      refuse(`${at}[${n}].question`, "repeats another question");
    seen.add(key(question.question));
  }
  return questions;
}

/**
 * A submitted answer list, one answer per question in order. A selection outside the options, a
 * second selection without `allow_multiple`, custom text that the question refuses, that exceeds
 * 1,000 characters or that comes with a selection, and any other shape are issues.
 */
export function checkAskQuestionAnswersV1(
  questions: readonly AskQuestionV1[],
  value: unknown,
):
  | { readonly ok: true; readonly answers: readonly AskQuestionAnswerV1[] }
  | { readonly ok: false; readonly issues: readonly AskQuestionsIssueV1[] } {
  const issues: AskQuestionsIssueV1[] = [];
  const issue = (path: readonly (string | number)[], expected: string) =>
    issues.push(Object.freeze({ path: Object.freeze([...path]), expected }));
  if (!Array.isArray(value) || value.length !== questions.length) {
    issue([], `an array of ${String(questions.length)} answers`);
    return { ok: false, issues };
  }
  const answers: AskQuestionAnswerV1[] = [];
  for (const [n, asked] of questions.entries()) {
    const raw: unknown = value[n];
    if (
      raw === null ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      Object.keys(raw).length !== 3 ||
      !["question", "selected", "custom"].every((name) => Object.hasOwn(raw, name))
    ) {
      issue([n], "{ question, selected, custom }");
      continue;
    }
    const row = raw as Record<string, unknown>;
    if (row.question !== asked.question) issue([n, "question"], "the question's text");
    const labels = new Set((asked.options ?? []).map((option) => option.label));
    const selected = row.selected;
    if (!Array.isArray(selected)) issue([n, "selected"], "an array of option labels");
    else {
      for (const [m, label] of selected.entries())
        if (typeof label !== "string" || !labels.has(label))
          issue([n, "selected", m], "one of the question's option labels");
      if (new Set(selected).size !== selected.length)
        issue([n, "selected"], "distinct option labels");
      if (asked.allow_multiple !== true && selected.length > 1)
        issue([n, "selected"], "at most one option label");
    }
    const custom = typeof row.custom === "string" ? row.custom.trim() : undefined;
    if (custom === undefined) issue([n, "custom"], "a string");
    else if (custom.length > 0) {
      if (asked.allow_custom === false)
        issue([n, "custom"], "empty: the question takes no custom text");
      else if (codePoints(custom) > L.custom)
        issue([n, "custom"], `at most ${String(L.custom)} characters`);
      else if (Array.isArray(selected) && selected.length > 0)
        issue([n, "custom"], "empty when options are selected");
    }
    if (Array.isArray(selected) && custom !== undefined)
      answers.push(
        Object.freeze({
          question: asked.question,
          selected: Object.freeze([...(selected as string[])]),
          custom,
        }),
      );
  }
  return issues.length === 0
    ? { ok: true, answers: Object.freeze(answers) }
    : { ok: false, issues: Object.freeze(issues) };
}
