// Classifier question forms. Every pending question the
// controller asks is one `ClassifierFormV1`: ties, missing slots, dirty draft, partial and instance repair
// are `pick`; approvals and the new collection's review are `confirm` with a summary; the new
// collection's fields and pages are `input` (built by the collection flow), and so is the list of
// things an edit changes (step `targets`), which also asks an edit's tied target. An edit that adds
// fields to an existing collection asks two more `input` forms per collection: the new fields (step
// `rows`, built by the collection flow) and the places that show them (step `places`), which is a
// `confirm` when no place can take them. The answer reaches the controller as the option key its
// resume reads: a pick's key, or `approve`/`reject` for a confirm.
import type {
  HelmClassifierOptionV1,
  ClassifierAnswerIssueV1,
  ClassifierAnswerV1,
  ClassifierFormV1,
  ClassifierInputFormNodeV1,
  JsonValue,
} from "@karst/chat/protocol";

import type { ClassifierPendingQuestion } from "./turn.js";

/** A confirm form's answer as a resume key. */
export const CONFIRM_APPROVE = "approve";
export const CONFIRM_REJECT = "reject";
/** The typed-reply option of an `input` form: the message edits the form. */
export const FORM_EDIT = "edit-form";

/** A `pick` question over `options`. */
export function pickQuestion(
  question: string,
  options: readonly HelmClassifierOptionV1[],
  state: JsonValue,
  note?: string,
): ClassifierPendingQuestion {
  return {
    question,
    form: {
      kind: "pick",
      options: options.map((option) => ({ key: option.key, label: option.label })),
    },
    ...(note === undefined ? {} : { note }),
    state,
  };
}

/** A `confirm` question: `summary` is what Approve does. */
export function confirmQuestion(
  question: string,
  summary: string,
  state: JsonValue,
  labels: { readonly approve: string; readonly reject: string } = {
    approve: "Approve",
    reject: "Reject",
  },
): ClassifierPendingQuestion {
  return {
    question,
    form: { kind: "confirm", summary, approve: labels.approve, reject: labels.reject },
    state,
  };
}

/** An `input` form: its definition, labels and prefilled values as `InputForm` takes them. */
export type ClassifierInputFormV1 = Extract<ClassifierFormV1, { kind: "input" }>;

/** An `input` question; `note` says why it is asked again. */
export function inputQuestion(
  question: string,
  form: ClassifierInputFormV1,
  state: JsonValue,
  note?: string,
): ClassifierPendingQuestion {
  return { question, form, ...(note === undefined ? {} : { note }), state };
}

/** One definition node; a choice's options are strings. */
export function formNode(
  kind: ClassifierInputFormNodeV1["kind"],
  parent: number,
  name: string,
  required: boolean,
  options: readonly string[] = [],
): ClassifierInputFormNodeV1 {
  return { kind, parent, name, required, options, optionKinds: options.map(() => "string") };
}

/** One edit request changes at most this many existing things. */
export const EDIT_TARGETS_MAX = 3;
/** The `targets` form's one node, and its last switch: the request changes something that is not listed. */
export const TARGETS_FIELD = "targets";
export const TARGETS_NOT_LISTED = "not-listed";

/**
 * The form that asks which listed things an edit changes: one switch
 * per option in the order given, then "something not listed"; `on` are the switches it starts with.
 */
export function targetsForm(
  options: readonly HelmClassifierOptionV1[],
  on: readonly string[],
): ClassifierInputFormV1 {
  return {
    kind: "input",
    step: "targets",
    definition: {
      wrapped: false,
      nodes: [
        formNode("object", -1, "", true),
        formNode("multi-choice", 0, TARGETS_FIELD, true, [
          ...options.map((option) => option.key),
          TARGETS_NOT_LISTED,
        ]),
      ],
    },
    labels: [{ path: TARGETS_FIELD, label: "Things to change" }],
    optionLabels: [
      ...options.map((option) => ({
        path: TARGETS_FIELD,
        option: option.key,
        label: option.label,
      })),
      { path: TARGETS_FIELD, option: TARGETS_NOT_LISTED, label: "Something not listed" },
    ],
    values: {
      [TARGETS_FIELD]: options.flatMap((option) => (on.includes(option.key) ? [option.key] : [])),
    },
  };
}

/**
 * A `targets` form's answer over the keys it offered: the switched-on things in the order offered
 * and whether "something not listed" is on, or the form's issue. One to three things pass, and so
 * does "something not listed" alone or beside them: that switch is the controller's to read.
 */
export function readTargetsAnswer(
  offered: readonly string[],
  value: JsonValue,
):
  | { readonly picks: readonly string[]; readonly notListed: boolean }
  | { readonly issues: readonly ClassifierAnswerIssueV1[] } {
  const issue = (expected: string) => ({ issues: [{ path: [TARGETS_FIELD], expected }] });
  const on =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as { readonly [key: string]: JsonValue })[TARGETS_FIELD]
      : undefined;
  if (
    !Array.isArray(on) ||
    !on.every(
      (key) => typeof key === "string" && (key === TARGETS_NOT_LISTED || offered.includes(key)),
    )
  ) {
    return issue("only the things this form lists");
  }
  const picks = offered.filter((key) => on.includes(key));
  const notListed = on.includes(TARGETS_NOT_LISTED);
  if (picks.length === 0 && !notListed) return issue("at least one thing to change");
  if (picks.length > EDIT_TARGETS_MAX)
    return issue(`at most ${EDIT_TARGETS_MAX} things to change in one request`);
  return { picks, notListed };
}

/** The `places` form's one node. */
const PLACES_FIELD = "places";

/**
 * The form that asks which places show the fields an edit adds to a collection: one switch per
 * option in the order given; `on` are the switches it starts with.
 */
export function placesForm(
  options: readonly HelmClassifierOptionV1[],
  on: readonly string[],
): ClassifierInputFormV1 {
  return {
    kind: "input",
    step: "places",
    definition: {
      wrapped: false,
      nodes: [
        formNode("object", -1, "", true),
        formNode(
          "multi-choice",
          0,
          PLACES_FIELD,
          true,
          options.map((option) => option.key),
        ),
      ],
    },
    labels: [{ path: PLACES_FIELD, label: "Places that show the new fields" }],
    optionLabels: options.map((option) => ({
      path: PLACES_FIELD,
      option: option.key,
      label: option.label,
    })),
    values: {
      [PLACES_FIELD]: options.flatMap((option) => (on.includes(option.key) ? [option.key] : [])),
    },
  };
}

/** A `places` form's answer over the keys it offered: the switched-on places in the order offered (none is an answer), or the form's issue. */
export function readPlacesAnswer(
  offered: readonly string[],
  value: JsonValue,
): { readonly on: readonly string[] } | { readonly issues: readonly ClassifierAnswerIssueV1[] } {
  const on =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as { readonly [key: string]: JsonValue })[PLACES_FIELD]
      : undefined;
  if (!Array.isArray(on) || !on.every((key) => typeof key === "string" && offered.includes(key))) {
    return { issues: [{ path: [PLACES_FIELD], expected: "only the places this form lists" }] };
  }
  return { on: offered.filter((key) => on.includes(key)) };
}

/** The answer kind each form takes. `{ cancel: true }` fits every form. */
export function answerFitsForm(
  form: ClassifierFormV1,
  answer: ClassifierAnswerV1,
): "ok" | "wrong-answer-kind" | "unknown-option" {
  if ("cancel" in answer) return "ok";
  switch (form.kind) {
    case "pick":
      if (!("option" in answer)) return "wrong-answer-kind";
      return form.options.some((option) => option.key === answer.option) ? "ok" : "unknown-option";
    case "confirm":
      return "confirm" in answer ? "ok" : "wrong-answer-kind";
    case "input":
      return "value" in answer ? "ok" : "wrong-answer-kind";
  }
}

/** The resume key of a `pick` or `confirm` answer; undefined for `value`, `cancel` or a mismatched kind. */
export function answerKey(form: ClassifierFormV1, answer: ClassifierAnswerV1): string | undefined {
  if (form.kind === "pick" && "option" in answer)
    return form.options.some((option) => option.key === answer.option) ? answer.option : undefined;
  if (form.kind === "confirm" && "confirm" in answer)
    return answer.confirm ? CONFIRM_APPROVE : CONFIRM_REJECT;
  return undefined;
}

/** The answer's text, recorded as the answering turn's request (the user's bubble). `answer` fits `form` (`answerFitsForm`). */
export function answerText(form: ClassifierFormV1, answer: ClassifierAnswerV1): string {
  if ("cancel" in answer) return "Cancelled the question";
  switch (form.kind) {
    case "input":
      return "Submitted the form";
    case "confirm":
      return (answer as { readonly confirm: boolean }).confirm ? form.approve : form.reject;
    case "pick": {
      const key = (answer as { readonly option: string }).option;
      return form.options.find((option) => option.key === key)!.label;
    }
  }
}

/**
 * The options a typed reply to the question may choose: a pick's options, a confirm's two
 * buttons, and for an input form only "edits the form", which leads to the edit round; for a
 * `targets` form that round reads which listed things the reply names,
 * and a `places` form is shown again as it was.
 */
export function replyOptions(form: ClassifierFormV1): readonly HelmClassifierOptionV1[] {
  switch (form.kind) {
    case "pick":
      return form.options;
    case "confirm":
      return [
        { key: CONFIRM_APPROVE, label: form.approve },
        { key: CONFIRM_REJECT, label: form.reject },
      ];
    case "input":
      return [
        {
          key: FORM_EDIT,
          label:
            form.step === "targets"
              ? "The message says which of the listed things to change"
              : form.step === "places"
                ? "The message says which of the listed places show the new fields"
                : "The message changes values of the form",
        },
      ];
  }
}

/** Index-free label path of an answer path: array indices become `*` (`fields.0.kind` is `fields.*.kind`). */
const indexFree = (path: readonly (string | number)[]): string =>
  path.map((part) => (typeof part === "number" ? "*" : part)).join(".");

/** An `input` form's values with its labels as keys and option labels for choices. */
function labelledValues(form: Extract<ClassifierFormV1, { kind: "input" }>): JsonValue {
  const nodes = form.definition.nodes;
  const children = nodes.map((): number[] => []);
  nodes.forEach((node, index) => {
    if (node.parent >= 0) children[node.parent]!.push(index);
  });
  const labels = new Map(form.labels.map((entry) => [entry.path, entry.label]));
  const optionLabel = (path: string, option: string) =>
    form.optionLabels.find((entry) => entry.path === path && entry.option === option)?.label;
  const at = (
    index: number,
    value: JsonValue | undefined,
    path: readonly (string | number)[],
  ): JsonValue => {
    const node = nodes[index]!;
    if (value === undefined) return null;
    if (
      node.kind === "object" &&
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value)
    ) {
      const fields = value as { readonly [key: string]: JsonValue };
      return Object.fromEntries(
        children[index]!.flatMap((child) => {
          const name = nodes[child]!.name;
          if (!Object.hasOwn(fields, name)) return [];
          const childPath = [...path, name];
          return [[labels.get(indexFree(childPath)) ?? name, at(child, fields[name], childPath)]];
        }),
      );
    }
    if (node.kind === "array" && Array.isArray(value))
      return value.map((item, position) => at(children[index]![0]!, item, [...path, position]));
    if (
      (node.kind === "choice" || node.kind === "constant") &&
      value !== null &&
      typeof value !== "object"
    ) {
      return optionLabel(indexFree(path), String(value)) ?? value;
    }
    if (node.kind === "multi-choice" && Array.isArray(value)) {
      return value.map((item) =>
        item !== null && typeof item !== "object"
          ? (optionLabel(indexFree(path), String(item)) ?? item)
          : item,
      );
    }
    return value;
  };
  // `values` is the answer as `InputForm` submits it: a wrapped definition's root holds it as `value`.
  return form.definition.wrapped ? at(children[0]![0]!, form.values, []) : at(0, form.values, []);
}

/**
 * Round 1's view of the pending question (`state.pending_question`): its text, its form kind
 * and its current values with labels.
 */
export function pendingQuestionView(pending: ClassifierPendingQuestion): JsonValue {
  const { question, form } = pending;
  const view: { [key: string]: JsonValue } =
    form.kind === "pick"
      ? { question, kind: "pick", options: form.options.map((option) => option.label) }
      : form.kind === "confirm"
        ? { question, kind: "confirm", summary: form.summary, options: [form.approve, form.reject] }
        : { question, kind: "input", values: labelledValues(form) };
  if (pending.note !== undefined) view.note = pending.note;
  return view;
}

/**
 * Whether `values` (sent with a chat message) have the shape of the `input` form's
 * definition: objects hold only their children (each may be absent), arrays hold elements of their
 * element node, a choice holds one of its options, other scalars their type, null only where the node
 * is nullable. Values may be incomplete; nothing else of the form's rules is checked.
 */
export function classifierFormValuesFit(form: ClassifierInputFormV1, values: JsonValue): boolean {
  const nodes = form.definition.nodes;
  const children = nodes.map((): number[] => []);
  nodes.forEach((node, index) => {
    if (node.parent >= 0) children[node.parent]!.push(index);
  });
  const fits = (index: number, value: JsonValue): boolean => {
    const node = nodes[index]!;
    if (value === null) return node.nullable === true;
    switch (node.kind) {
      case "object": {
        if (typeof value !== "object" || Array.isArray(value)) return false;
        const named = new Map(children[index]!.map((child) => [nodes[child]!.name, child]));
        return Object.entries(value).every(
          ([name, item]) => named.has(name) && fits(named.get(name)!, item),
        );
      }
      case "array":
        return Array.isArray(value) && value.every((item) => fits(children[index]![0]!, item));
      case "choice":
      case "constant":
        return typeof value !== "object" && node.options.includes(String(value));
      case "multi-choice":
        return (
          Array.isArray(value) &&
          value.every((item) => typeof item !== "object" && node.options.includes(String(item)))
        );
      case "text":
      case "date":
        return typeof value === "string";
      case "number":
        return typeof value === "number";
      case "boolean":
        return typeof value === "boolean";
    }
  };
  return fits(form.definition.wrapped ? children[0]![0]! : 0, values);
}
