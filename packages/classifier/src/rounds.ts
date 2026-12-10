// Round 1 questions and their interpretation (after jev-chat `turn/request.ts` and
// `classifier/questions.ts`).
//
// One request holds the request kind, one membership Noul per construction, the leftover check
// and every construction's slot questions, asked speculatively: a construction's slots are asked
// before the classifier says whether the construction is wanted, and a set-field value is asked for every
// field option, as jev-chat asks every tool's arguments before knowing the tool. Answers of
// constructions or options not chosen are ignored (and marked so in the trace).
//
// Question ids are `q1`, `q2`, ... and option keys `o0`, `o1`, ... (`s<n>` for spans); the book
// maps them back to slot paths for the trace.
import {
  assembleConjunction,
  enumerateExpressionSlot,
  type ConjunctionFactoring,
  type ConjunctionSelection,
  type ExpressionCandidate,
} from "@karst/nf-transform/template/expression-enumeration";
import { parseTemplateDateLiteral } from "@karst/nf-core";

import type { JsonValue } from "@karst/chat/protocol";

import type {
  ClassifierAnswer,
  ClassifierChoiceAnswer,
  ClassifierChoiceQuestion,
  ClassifierQuestion,
} from "./client.js";
import {
  EDIT_TARGETS_MAX,
  TARGETS_NOT_LISTED,
  replyOptions,
  type ClassifierInputFormV1,
} from "./forms.js";
import type { ClassifierPendingQuestion } from "./turn.js";
import {
  CLASSIFIER_NEW_COLLECTION,
  classifierRoleSubjectV1,
  constructionLabel,
  type ClassifierCaseKind,
  type ClassifierChildPlan,
  type ClassifierConstruction,
  type ClassifierFill,
  type ClassifierSlot,
  type ClassifierSlotOption,
} from "./construction-pool.js";
import {
  decodeClassifierTextOption,
  classifierTextOptions,
  type ClassifierSpanPool,
} from "./spans.js";
import {
  askWhereQuestions,
  interpretWhereQuestions,
  whereQuestionIds,
  type WhereQuestions,
} from "./where-questions.js";

/** jev-chat's `CONFIDENT` and `CLOSE_MARGIN`. */
export interface ClassifierTieRule {
  readonly confident: number;
  readonly margin: number;
}
export const CLASSIFIER_TIE_RULE: ClassifierTieRule = Object.freeze({
  confident: 0.5,
  margin: 0.15,
});

export interface BookEntry {
  readonly question: ClassifierQuestion;
  /** `kind`, `leftover`, `member`, `placement`, `spelling` or the construction id of a slot question. */
  readonly group: string;
  /** Human label: the slot path or the question's role. */
  readonly label: string;
  /** Option key to human label. */
  readonly labels: Readonly<Record<string, string>>;
  /** The question as the user reads it when the classifier cannot decide; `label` names it otherwise. */
  readonly asked?: string;
}

/**
 * Every question of a turn, by id. Numbered ids (`q1`, `q2`, ...) follow the order questions are
 * built, so the same basis, message and answers rebuild the same ids (a resumed turn relies on it).
 * Named ids (`addAs`) take no number: a question that exists only sometimes, such as the typed
 * reply's answer question, does not shift the others.
 */
export class QuestionBook {
  constructor(readonly maxChoiceOptions = 255) {}
  readonly entries = new Map<string, BookEntry>();
  private next = 1;
  private namespace: string | undefined;
  private readonly counters = new Map<string, number>();
  private readonly subjects: {
    readonly prefix: string;
    readonly instructions: (text: string) => string;
  }[] = [];
  /**
   * Every question added after this whose id starts with `prefix` is about one thing:
   * `instructions` says which, in each question's own instructions.
   */
  about(prefix: string, instructions: (text: string) => string): void {
    this.subjects.push({ prefix, instructions });
  }
  /** The instructions question `id` is sent with when added with `text`: `about`'s naming of its thing, when it has one. */
  instructionsFor(id: string, text: string): string {
    const subject = this.subjects.find((row) => id.startsWith(row.prefix));
    return subject === undefined ? text : subject.instructions(text);
  }
  /** Selected children get stable ids independent of which other branches a replay selects. */
  within<T>(namespace: string, build: () => T): T {
    const previous = this.namespace;
    this.namespace = namespace;
    try {
      return build();
    } finally {
      this.namespace = previous;
    }
  }
  add(
    group: string,
    label: string,
    question: ClassifierQuestion,
    labels: Readonly<Record<string, string>> = {},
  ): string {
    if (this.namespace === undefined)
      return this.addAs(`q${this.next++}`, group, label, question, labels);
    const next = (this.counters.get(this.namespace) ?? 0) + 1;
    this.counters.set(this.namespace, next);
    return this.addAs(`${this.namespace}-q${next}`, group, label, question, labels);
  }
  addAs(
    id: string,
    group: string,
    label: string,
    question: ClassifierQuestion,
    labels: Readonly<Record<string, string>> = {},
  ): string {
    if (this.entries.has(id)) throw new Error(`question ${id} is already in the book`);
    const instructions = this.instructionsFor(id, question.instructions);
    this.entries.set(id, {
      question: instructions === question.instructions ? question : { ...question, instructions },
      group,
      label,
      labels,
    });
    return id;
  }
  /** Gives question `id` the text the user reads when the classifier cannot decide it. */
  phrase(id: string, asked: string): void {
    const entry = this.entries.get(id);
    if (entry !== undefined) this.entries.set(id, { ...entry, asked });
  }
}

/** Probabilities arrive as decimals: 0.575 against 0.425 is within 0.15 even if the subtraction rounds up. */
const EPSILON = 1e-9;

export type Decision = { readonly pick: string } | { readonly tie: readonly string[] };

/**
 * The top option, or the tied options. A Choice of three or more options ties when the top is under
 * `confident` and others are within `margin`. A two-option Choice ties when the
 * two are within `margin` (for yes/no decisions uncertainty is the margin alone).
 */
export function decide(answer: ClassifierChoiceAnswer, rule: ClassifierTieRule): Decision {
  const ranked = Object.entries(answer.probabilities).sort((left, right) => right[1] - left[1]);
  const [top, second] = ranked;
  if (top === undefined) return { pick: answer.choice };
  const close = second !== undefined && top[1] - second[1] <= rule.margin + EPSILON;
  if (close && (ranked.length === 2 || top[1] < rule.confident)) {
    return {
      tie: ranked
        .filter(([, probability]) => top[1] - probability <= rule.margin + EPSILON)
        .map(([key]) => key),
    };
  }
  return { pick: top[0] };
}

/** Whether two probabilities `gap` apart are within the rule's margin, as `decide` reads a tie. */
export function withinMargin(gap: number, rule: ClassifierTieRule): boolean {
  return gap <= rule.margin + EPSILON;
}

/** A yes/no Noul: yes or no, or a tie when yes and no are within `margin` (yes in [0.425, 0.575] at 0.15). */
export function decideNoul(yes: number, rule: ClassifierTieRule): "yes" | "no" | "tie" {
  if (Math.abs(yes - (1 - yes)) <= rule.margin + EPSILON) return "tie";
  return yes > 0.5 ? "yes" : "no";
}

// ---------------------------------------------------------------------------------------------
// Request kind and leftover

export const REQUEST_KINDS = {
  new: "A new request to build something in this program",
  edit:
    "Changes something that already exists in this program: removes, moves or hides an existing element, changes its text, color, size or another value of it, " +
    "changes a value the code starts with (such as a number or a counter's start value), changes a slot of an existing template instance " +
    "(such as making its delete button destructive), adds an action or another item to an existing template instance's list (such as a create button " +
    "on an existing list), or changes an existing collection by adding fields to it, including a field that links to another collection",
  answer:
    "Answers the pending_question, including a request to edit its open form: add, remove or change fields or values before submitting it. " +
    "The form describes work still being configured, not something already saved in the program.",
  cancel:
    "Drops the question Studio just asked without asking for anything else (never mind, cancel, forget it)",
  unsupported:
    "Asks for nothing that changes this program's interface: a question, small talk, or work outside the program",
} as const;
export type ClassifierRequestKind = keyof typeof REQUEST_KINDS;

export const LEFTOVER_NOTHING = "nothing";
export const LEFTOVER_UNLISTED = "unlisted";

/** Shared scope for selecting application features and checking their coverage. */
const APPLICATION_REQUEST =
  "Count only features requested in the finished application. " +
  "'Ask me to define the fields before creating it' tells Studio to ask an authoring question; " +
  "it does not request an application Form or Wizard and is not an uncovered feature. " +
  "'Build a form for users to enter issues' requests an application form. " +
  "Attached route context describes the current screen; it does not request routing features.";

/** `answer` and `cancel` are offered only while a question is pending. */
export function kindQuestion(book: QuestionBook, pending: boolean): string {
  const criteria: Record<string, string> = {
    new: REQUEST_KINDS.new,
    edit: REQUEST_KINDS.edit,
    unsupported: REQUEST_KINDS.unsupported,
  };
  if (pending) {
    criteria.answer = REQUEST_KINDS.answer;
    criteria.cancel = REQUEST_KINDS.cancel;
  }
  return book.add(
    "kind",
    "request kind",
    { type: "choice", instructions: "What is the latest message doing?", criteria },
    Object.fromEntries(Object.keys(criteria).map((key) => [key, key])),
  );
}

/**
 * The typed reply's answer to the pending question, asked beside round 1: a pick form's
 * options, a confirm form's two buttons, or for an input form only "edits the form".
 */
const PENDING_ANSWER_ID = "answer";
export function pendingAnswerQuestion(
  book: QuestionBook,
  pending: ClassifierPendingQuestion,
): string {
  const { question } = pending;
  const labels: Record<string, string> = Object.fromEntries(
    replyOptions(pending.form).map((option) => [option.key, option.label]),
  );
  const criteria = { ...labels };
  return book.addAs(
    PENDING_ANSWER_ID,
    "answer",
    "pending answer",
    {
      type: "choice",
      criteria,
      instructions: `If the latest message answers the pending_question ("${question}"): which option does it choose?`,
    },
    labels,
  );
}

// ---------------------------------------------------------------------------------------------
// Form edits

/** Rows one edit may add to one array of a form. */
const FORM_EDIT_ADDS = 2;
/** Candidate list values one edit asks about. */
const FORM_EDIT_MAX_CANDIDATES = 16;
const KEEP = "keep";

/** The classifier's decisions, read by question id; undefined for a question with no answer. */
export interface ClassifierEditDecisions {
  choice(id: string): Decision | undefined;
  noul(id: string): "yes" | "no" | "tie" | undefined;
}

export interface ClassifierFormEdit {
  /** The questions, in the order they were built. */
  readonly ids: readonly string[];
  /**
   * The values with every decided part applied, whether they changed, the parts classifier left
   * undecided (a tie, no answer, an added row whose name the form already has), and the parts of
   * the message no question covered or a cap cut off; both name the form's note.
   */
  apply(decisions: ClassifierEditDecisions): {
    readonly values: JsonValue;
    readonly changed: boolean;
    readonly undecided: readonly string[];
    readonly skipped: readonly string[];
  };
}

type Edit = (decisions: ClassifierEditDecisions, undecided: string[]) => JsonValue | undefined;
const plain = (value: unknown): value is { readonly [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const ORDINALS = ["first", "second", "third", "fourth"];

/**
 * The questions a typed chat edit of an open `input` form asks, built from the form's
 * definition over `values` (the values sent with the message, else the saved ones): per
 * scalar, whether the message changes it and to which option or request phrase (the span pool);
 * per row of an array of objects, whether the message removes it, its own scalars, and up to
 * `FORM_EDIT_ADDS` added rows, named by a request phrase with their choices; per list of strings,
 * one yes/no question per candidate value from the message's comma-separated parts, and
 * whether they replace or extend a non-empty list. Number, date and boolean scalars take the
 * pool's numbers and dates or yes/no; other node kinds are kept as they are. One leftover question
 * asks whether the message asks for more than these questions can apply (a single list value, a
 * third added row). A question over the classifier's option limit is built anyway: the request packing
 * refuses it, and the caller asks the user.
 */
export function formEditQuestions(
  book: QuestionBook,
  form: ClassifierInputFormV1,
  values: JsonValue,
  message: string,
  spans: ClassifierSpanPool,
): ClassifierFormEdit {
  const nodes = form.definition.nodes;
  const children = nodes.map((): number[] => []);
  nodes.forEach((node, index) => {
    if (node.parent >= 0) children[node.parent]!.push(index);
  });
  const labels = new Map(form.labels.map((entry) => [entry.path, entry.label]));
  const labelOf = (path: readonly (string | number)[], fallback: string): string =>
    labels.get(indexFree(path)) ?? fallback;
  const optionLabel = (path: readonly (string | number)[], option: string): string =>
    form.optionLabels.find((entry) => entry.path === indexFree(path) && entry.option === option)
      ?.label ?? option;
  // Distinct parts between commas; a colon or a line also separates them, so "status: to do, done" offers "to do".
  const listed = [
    ...new Set(
      message
        .split(/[,:;\n]/u)
        .map((part) => part.trim())
        .filter((part) => part !== ""),
    ),
  ];
  const candidates = listed.length >= 2 ? listed.slice(0, FORM_EDIT_MAX_CANDIDATES) : [];
  let listsAsked = false;
  const ids: string[] = [];
  const ask = (
    label: string,
    question: ClassifierQuestion,
    optionLabels: Readonly<Record<string, string>> = {},
  ): string => {
    const id = book.add("form-edit", label, question, optionLabels);
    ids.push(id);
    return id;
  };
  const shown = (value: JsonValue | undefined): string =>
    value === undefined || value === null || value === "" ? "not set" : JSON.stringify(value);
  const picked = (
    decisions: ClassifierEditDecisions,
    id: string,
    what: string,
    undecided: string[],
    tied: (keys: readonly string[]) => string,
  ): string | undefined => {
    const decision = decisions.choice(id);
    if (decision === undefined) {
      undecided.push(what);
      return undefined;
    }
    if ("tie" in decision) {
      undecided.push(`${what} (${tied(decision.tie)})`);
      return undefined;
    }
    return decision.pick;
  };

  /** A scalar: kept, or set to an option, a request phrase, a number, a date or yes/no. */
  const scalar = (
    index: number,
    value: JsonValue | undefined,
    path: readonly (string | number)[],
    what: string,
  ): Edit => {
    const node = nodes[index]!;
    let options: readonly {
      readonly criterion: string;
      readonly label: string;
      readonly value: JsonValue;
    }[];
    switch (node.kind) {
      case "choice":
        options = node.options.map((option) => ({
          criterion: optionLabel(path, option),
          label: optionLabel(path, option),
          value: option,
        }));
        break;
      case "boolean":
        options = [
          { criterion: "yes", label: "yes", value: true },
          { criterion: "no", label: "no", value: false },
        ];
        break;
      case "text":
        options = classifierTextOptions(spans).map((span) => ({
          criterion: JSON.stringify(span),
          label: span,
          value: span,
        }));
        break;
      case "number":
        options = spans.numbers.map((number) => ({
          criterion: String(number),
          label: String(number),
          value: number,
        }));
        break;
      case "date":
        options = spans.dates.map((date) => ({
          criterion: JSON.stringify(date),
          label: date,
          value: date,
        }));
        break;
      default:
        options = [];
    }
    if (options.length === 0) return () => value;
    const current =
      node.kind === "choice" && typeof value === "string" ? optionLabel(path, value) : shown(value);
    const criteria: Record<string, string> = {
      [KEEP]: `The message does not change ${what} (now ${current})`,
    };
    const optionLabels: Record<string, string> = { [KEEP]: "unchanged" };
    options.forEach((option, at) => {
      criteria[`o${at}`] = option.criterion;
      optionLabels[`o${at}`] = option.label;
    });
    const id = ask(
      what,
      {
        type: "choice",
        criteria,
        instructions: `Does the latest message change ${what} in the form? If so, to which value?`,
      },
      optionLabels,
    );
    return (decisions, undecided) => {
      const pick = picked(decisions, id, what, undecided, (keys) =>
        keys.map((key) => optionLabels[key] ?? key).join(" or "),
      );
      return pick === undefined || pick === KEEP
        ? value
        : (options[Number(pick.slice(1))]?.value ?? value);
    };
  };

  /** A list of strings: the candidates the message gives, replacing or extending a non-empty list. */
  const list = (value: JsonValue | undefined, what: string, current: readonly string[]): Edit => {
    if (candidates.length === 0) return () => value;
    listsAsked = true;
    const asked = candidates.map((candidate) => ({
      candidate,
      id: ask(`${what}: ${candidate}`, {
        type: "noul",
        instructions: `Does the latest message give ${JSON.stringify(candidate)} as one of the ${what}?`,
      }),
    }));
    const mode =
      current.length === 0
        ? undefined
        : ask(
            `${what}: replace or add`,
            {
              type: "choice",
              criteria: {
                replace: `The values the message gives replace the current ${what} (${current.join(", ")})`,
                add: `The values the message gives are added to the current ${what}`,
              },
              instructions: `If the latest message gives values for the ${what}: do they replace the current ones or add to them?`,
            },
            { replace: "replace", add: "add" },
          );
    return (decisions, undecided) => {
      const given: string[] = [];
      for (const { candidate, id } of asked) {
        const decision = decisions.noul(id);
        if (decision === "yes") given.push(candidate);
        else if (decision !== "no")
          undecided.push(`whether ${JSON.stringify(candidate)} is one of the ${what}`);
      }
      if (given.length === 0) return value;
      if (mode === undefined) return given;
      const how = picked(
        decisions,
        mode,
        `whether the values replace the ${what}`,
        undecided,
        () => "replace or add",
      );
      return how === "replace"
        ? given
        : how === "add"
          ? [...new Set([...current, ...given])]
          : value;
    };
  };

  /** An object's children; a row's scalars name the row in `of`. */
  const object = (
    index: number,
    value: JsonValue | undefined,
    path: readonly (string | number)[],
    of: string,
  ): Edit => {
    const fields = plain(value) ? value : {};
    const edits = children[index]!.map((child) => {
      const name = nodes[child]!.name;
      return {
        name,
        edit: at(child, fields[name], [...path, name], `${labelOf([...path, name], name)}${of}`),
      };
    });
    return (decisions, undecided) => {
      const out: { [key: string]: JsonValue } = {};
      for (const { name, edit } of edits) {
        const next = edit(decisions, undecided);
        if (next !== undefined) out[name] = next;
      }
      return out;
    };
  };

  /** An array of objects: removed rows, each row's own edits, and added rows named by a request phrase. */
  const rows = (
    index: number,
    value: JsonValue | undefined,
    path: readonly (string | number)[],
    what: string,
  ): Edit => {
    const element = children[index]![0]!;
    const items = Array.isArray(value) ? value : [];
    const item = labelOf([...path, 0], "item");
    const name = children[element]!.find((child) => nodes[child]!.kind === "text");
    const key = name === undefined ? undefined : nodes[name]!.name;
    const nameOf = (row: JsonValue, position: number): string => {
      const text = key !== undefined && plain(row) ? row[key] : undefined;
      return typeof text === "string" && text !== "" ? text : `${position + 1}`;
    };
    const existing = items.map((row, position) => {
      const rowName = nameOf(row, position);
      return {
        row,
        rowName,
        remove: ask(`remove ${item} ${rowName}`, {
          type: "noul",
          instructions: `Does the latest message remove the ${item} ${JSON.stringify(rowName)} from the ${what}?`,
        }),
        edit: object(element, row, [...path, position], ` of ${item} ${JSON.stringify(rowName)}`),
      };
    });
    const phrases = classifierTextOptions(spans);
    const adds =
      key === undefined || phrases.length === 0
        ? []
        : Array.from({ length: FORM_EDIT_ADDS }, (_, position) => {
            const ordinal = ORDINALS[position] ?? `${position + 1}th`;
            const criteria: Record<string, string> = {
              none: `The message adds no ${position === 0 ? "" : `${ordinal} `}${item}`,
            };
            const optionLabels: Record<string, string> = { none: "none" };
            phrases.forEach((span, at) => {
              criteria[`s${at}`] = JSON.stringify(span);
              optionLabels[`s${at}`] = span;
            });
            const named = ask(
              `added ${item} ${position + 1}`,
              {
                type: "choice",
                criteria,
                instructions: `Does the latest message add a new ${item} to the ${what}? Which phrase names the ${ordinal} one it adds (in the message's order)?`,
              },
              optionLabels,
            );
            const lead = `the ${ordinal} ${item} the latest message adds`;
            type Part = { readonly node: (typeof nodes)[number]; readonly childLabel: string } & (
              | { readonly kind: "choice"; readonly id: string }
              | { readonly kind: "list"; readonly edit: Edit }
            );
            const parts = children[element]!.filter((child) => child !== name).flatMap(
              (child): Part[] => {
                const node = nodes[child]!;
                const childLabel = labelOf([...path, 0, node.name], node.name);
                if (node.kind === "choice") {
                  const choiceLabels: Record<string, string> = { missing: "not stated" };
                  const choiceCriteria: Record<string, string> = {
                    missing: "The message does not say",
                  };
                  node.options.forEach((option, at) => {
                    choiceCriteria[`o${at}`] = optionLabel([...path, 0, node.name], option);
                    choiceLabels[`o${at}`] = choiceCriteria[`o${at}`]!;
                  });
                  const id = ask(
                    `added ${item} ${position + 1} ${node.name}`,
                    {
                      type: "choice",
                      criteria: choiceCriteria,
                      instructions: `If the latest message adds a ${item}: which ${childLabel} does it give ${lead}?`,
                    },
                    choiceLabels,
                  );
                  return [{ node, childLabel, kind: "choice", id }];
                }
                const listed = node.kind === "array" ? nodes[children[child]![0]!]! : undefined;
                if (listed?.kind === "text")
                  return [
                    {
                      node,
                      childLabel,
                      kind: "list",
                      edit: list(undefined, `${childLabel} of ${lead}`, []),
                    },
                  ];
                return [];
              },
            );
            return { named, optionLabels, parts };
          });
    return (decisions, undecided) => {
      const out: JsonValue[] = [];
      for (const row of existing) {
        const removed = decisions.noul(row.remove);
        if (removed === "yes") continue;
        if (removed !== "no")
          undecided.push(`whether to remove the ${item} ${JSON.stringify(row.rowName)}`);
        out.push(row.edit(decisions, undecided)!);
      }
      // Names after removes and renames: an added row may take a removed row's name, never a kept one's.
      const taken = new Set(
        out.flatMap((row) =>
          plain(row) && typeof row[key!] === "string" ? [(row[key!] as string).toLowerCase()] : [],
        ),
      );
      for (const add of adds) {
        const pick = picked(decisions, add.named, `the name of a new ${item}`, undecided, (keys) =>
          keys.map((at) => add.optionLabels[at] ?? at).join(" or "),
        );
        if (pick === undefined || pick === "none") continue;
        const phrase = decodeClassifierTextOption(phrases, pick);
        if (phrase === undefined) {
          undecided.push(`the name of a new ${item}`);
          continue;
        }
        if (taken.has(phrase.toLowerCase())) {
          undecided.push(
            `a new ${item} ${JSON.stringify(phrase)}: the form already has one of that name`,
          );
          continue;
        }
        taken.add(phrase.toLowerCase());
        const row: { [name: string]: JsonValue } = { [key!]: phrase };
        for (const part of add.parts) {
          if (part.kind === "list") {
            const given = part.edit(decisions, undecided);
            if (given !== undefined) row[part.node.name] = given;
            continue;
          }
          const what = `${part.childLabel} of ${item} ${JSON.stringify(phrase)}`;
          const option = picked(decisions, part.id, what, undecided, () => "tied");
          if (option === "missing" && part.node.required) undecided.push(what);
          const value =
            option === undefined || option === "missing"
              ? undefined
              : part.node.options[Number(option.slice(1))];
          if (value !== undefined) row[part.node.name] = value;
        }
        out.push(row);
      }
      return out;
    };
  };

  function at(
    index: number,
    value: JsonValue | undefined,
    path: readonly (string | number)[],
    what: string,
  ): Edit {
    const node = nodes[index]!;
    if (node.kind === "object") return object(index, value, path, "");
    if (node.kind !== "array") return scalar(index, value, path, what);
    const element = nodes[children[index]![0]!]!;
    if (element.kind === "object") return rows(index, value, path, what);
    if (element.kind !== "text") return () => value;
    const current = Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === "string")
      : [];
    return list(value, what, current);
  }

  // `values` is the answer as `InputForm` submits it: a wrapped definition's root holds it as `value`.
  const root = form.definition.wrapped ? children[0]![0]! : 0;
  const edit = book.within("form-edit", () => at(root, values, [], labelOf([], "value")));
  const leftover = book.within("form-edit", () =>
    ask("leftover", {
      type: "noul",
      instructions:
        "Does the latest message ask for a change " +
        `to the form that is not a value set to a phrase of the message, a removed row, one of at most ${FORM_EDIT_ADDS} added rows, ` +
        "or list values given as two or more comma-separated parts? For example a single list value, or a third new row.",
    }),
  );
  return {
    ids,
    apply(decisions) {
      const undecided: string[] = [];
      const skipped: string[] = [];
      const next = edit(decisions, undecided) ?? null;
      const more = decisions.noul(leftover);
      if (more === "yes") skipped.push("a part of the message these edits do not cover");
      else if (more !== "no") undecided.push("whether the message asks for more than was applied");
      if (listsAsked && listed.length > FORM_EDIT_MAX_CANDIDATES)
        skipped.push(
          `list values after the first ${FORM_EDIT_MAX_CANDIDATES} parts of the message`,
        );
      return {
        values: next,
        changed: JSON.stringify(next) !== JSON.stringify(values),
        undecided,
        skipped,
      };
    },
  };
}

/** Index-free label path of a value path: array indices become `*` (`fields.0.kind` is `fields.*.kind`). */
const indexFree = (path: readonly (string | number)[]): string =>
  path.map((part) => (typeof part === "number" ? "*" : part)).join(".");

// ---------------------------------------------------------------------------------------------
// Review

/** "Nothing is missing": key `none`, as for every "not stated" option. */
export const REVIEW_NOTHING = "none";
export const REVIEW_UNLISTED = "unlisted";
export const REVIEW_UNSUPPORTED = "unsupported";

/** Collection additions are reviewed before the user confirms their rows and places. */
const REVIEW_FIELD_FORMS =
  "When built says the user will set new fields and their places in forms that follow, " +
  "those forms cover field names, kinds, values, required/optional, defaults, and showing the fields in existing lists, create/edit forms and detail views. " +
  "Do not count details awaiting those forms as missing work, or the forms themselves as an unasked feature. Adding fields keeps existing fields and records. " +
  "Still count other requested changes, such as renaming/removing existing fields, changing their kinds, or changing a page's color, as missing unless built covers them.";

/**
 * Round `round`'s two review questions against the built result (state `built`): the leftover
 * question over the span pool, and the next step over the buildable constructions. Named ids, so
 * a resumed turn finds the answers it already has.
 */
export function reviewQuestions(
  book: QuestionBook,
  round: number,
  spans: ClassifierSpanPool,
  constructions: readonly ClassifierConstruction[],
): { readonly leftover: string; readonly next: string } {
  const criteria: Record<string, string> = {
    [REVIEW_NOTHING]: "Nothing: the built result does everything the latest request asks for",
  };
  const labels: Record<string, string> = { [REVIEW_NOTHING]: "nothing" };
  spans.spans.forEach((span, index) => {
    criteria[`s${index}`] = span;
    labels[`s${index}`] = span;
  });
  criteria[REVIEW_UNLISTED] = "A part of the request that is not listed here";
  labels[REVIEW_UNLISTED] = "a part not listed here";
  const leftover = book.addAs(
    `review${round}-leftover`,
    "review",
    `review ${round} leftover`,
    {
      type: "choice",
      criteria,
      instructions:
        "Which part of the latest request does the built result (see built) not do? " +
        APPLICATION_REQUEST +
        " " +
        REVIEW_FIELD_FORMS,
    },
    labels,
  );
  const steps: Record<string, string> = {
    [REVIEW_NOTHING]: "Nothing is missing: the built result is complete",
  };
  const stepLabels: Record<string, string> = { [REVIEW_NOTHING]: "nothing missing" };
  for (const construction of constructions) {
    steps[construction.id] = describeConstruction(construction);
    stepLabels[construction.id] = constructionLabel(construction);
  }
  steps[REVIEW_UNSUPPORTED] = "What is missing cannot be built with these building blocks";
  stepLabels[REVIEW_UNSUPPORTED] = "unsupported";
  const next = book.addAs(
    `review${round}-next`,
    "review",
    `review ${round} next step`,
    {
      type: "choice",
      criteria: steps,
      instructions:
        "What should be built or changed next so the result does what the latest request asks? A building block already in built means changing it. " +
        APPLICATION_REQUEST +
        " " +
        REVIEW_FIELD_FORMS,
    },
    stepLabels,
  );
  return { leftover, next };
}

/**
 * The review of a result that changes several things also asks
 * the other direction: the leftover question can only name a part the result does not do, so a
 * change one thing took from another's part of the request would pass it. A tie is the user's yes or no.
 */
export function reviewUnaskedQuestion(book: QuestionBook, round: number): string {
  return book.addAs(
    `review${round}-unasked`,
    "review",
    `review ${round} unasked change`,
    {
      type: "noul",
      instructions:
        "Does the built result (see built) change something the latest request does not ask to change, " +
        "such as a change the request asks of one thing made to another thing? " +
        REVIEW_FIELD_FORMS,
    },
    { yes: "Yes, something the request did not ask for", no: "No, only what the request asks for" },
  );
}

// ---------------------------------------------------------------------------------------------
// Decisions: what a pending question's state keeps of the classifier's answers

/**
 * A Choice's pick or its tied keys; a Noul's `yes`, `no` or `tie`, with its probability of yes
 * after a space ("yes 0.86") when the word alone does not give it back: a field name's overlap is
 * settled by which yes is surer (`collection-questions.ts`), on a resumed turn too.
 */
export type ClassifierDecision = string | readonly string[];

const NOUL_WORD_YES: Readonly<Record<string, number>> = { yes: 1, no: 0, tie: 0.5 };

/** The decisions of every answered question; enough to rebuild each answer's `decide` result. */
export function encodeDecisions(
  book: QuestionBook,
  answers: ReadonlyMap<string, ClassifierAnswer>,
  rule: ClassifierTieRule,
): Record<string, ClassifierDecision> {
  const out: Record<string, ClassifierDecision> = {};
  for (const [id, answer] of answers) {
    if (!book.entries.has(id)) continue;
    if (answer.type === "noul") {
      const word = decideNoul(answer.noul, rule);
      out[id] = NOUL_WORD_YES[word] === answer.noul ? word : `${word} ${answer.noul}`;
      continue;
    }
    const decision = decide(answer, rule);
    out[id] = "tie" in decision ? [...decision.tie] : decision.pick;
  }
  return out;
}

/**
 * An answer whose decision under any tie rule with margin < 0.5 is `decision`. A Noul's recorded
 * probability is its answer when `rule` decides it as recorded; otherwise the word's own.
 */
export function decisionAnswer(
  type: ClassifierQuestion["type"],
  decision: ClassifierDecision,
  rule?: ClassifierTieRule,
): ClassifierAnswer {
  if (type === "noul") {
    const [word = "", recorded] = typeof decision === "string" ? decision.split(" ") : [];
    const yes = recorded === undefined ? Number.NaN : Number(recorded);
    const kept =
      Number.isFinite(yes) &&
      yes >= 0 &&
      yes <= 1 &&
      (rule === undefined || decideNoul(yes, rule) === word);
    return { type: "noul", noul: kept ? yes : (NOUL_WORD_YES[word] ?? 0.5) };
  }
  const keys = typeof decision === "string" ? [decision] : decision;
  const probabilities = Object.fromEntries(keys.map((key) => [key, 1 / keys.length]));
  return { type: "choice", choice: keys[0]!, confidence: 1 / keys.length, probabilities };
}

export function leftoverQuestion(book: QuestionBook, spans: ClassifierSpanPool): string {
  const criteria: Record<string, string> = {};
  const labels: Record<string, string> = {};
  spans.spans.forEach((span, index) => {
    criteria[`s${index}`] = span;
    labels[`s${index}`] = span;
  });
  criteria[LEFTOVER_NOTHING] =
    "Nothing: every part of the request can be built with the listed building blocks";
  criteria[LEFTOVER_UNLISTED] = "A part of the request that is not listed here";
  labels[LEFTOVER_NOTHING] = "nothing";
  labels[LEFTOVER_UNLISTED] = "a part not listed here";
  return book.add(
    "leftover",
    "leftover",
    {
      type: "choice",
      criteria,
      instructions:
        "Which part of the latest request asks for something none of the building_blocks can do? " +
        APPLICATION_REQUEST,
    },
    labels,
  );
}

// ---------------------------------------------------------------------------------------------
// The edit round: asked once the request kind is `edit`
//
// How many things the request changes is asked first, on its own. For one thing, one request holds
// the target, one include-or-omit Noul per element capability, each capability's arguments
// (`element-edits.ts`) and this round's own leftover check; the component and element questions
// follow "none of these", and a tied target or element is the user's form of switches. For more
// than one, one Noul per candidate and their count choose the targets. Each target chosen that way
// is then asked its own capabilities and arguments, or its own slot, under ids that carry the
// target's key and with instructions that name the target (`editQuestionTarget`). Named ids, so a
// resumed turn finds the answers it already has.

export const EDIT_TARGET_ID = "edit-target";
/**
 * The target question's tiers before the project-wide one (`EDIT_TARGET_ID`), each over fewer
 * candidates: the links of the user's explicit picks, source in components mounted on the page,
 * and the source of a page the request names; else the closure of the scope nodes the request is
 * about. "None" on a tier goes on to the next.
 */
export const EDIT_TARGET_SELECTED_ID = "edit-target-selected";
export const EDIT_TARGET_ON_PAGE_ID = "edit-target-on-page";
export const EDIT_TARGET_PAGE_ID = "edit-target-page";
export const EDIT_TARGET_SCOPED_ID = "edit-target-scoped";
/** Every tier's target question, in the order a request reaches them. A request reaches the page tier or the scoped tier, never both. */
export const EDIT_TARGET_TIER_IDS = Object.freeze([
  EDIT_TARGET_SELECTED_ID,
  EDIT_TARGET_ON_PAGE_ID,
  EDIT_TARGET_PAGE_ID,
  EDIT_TARGET_SCOPED_ID,
  EDIT_TARGET_ID,
]);
export const EDIT_TARGET_COMPONENT_ID = "edit-target-component";
export const EDIT_TARGET_ELEMENT_ID = "edit-target-element";
const EDIT_LEFTOVER_ID = "edit-leftover";
const EDIT_SEVERAL_ID = "edit-several";
export const EDIT_NONE = "none";
/** The slot question's answer for a page chosen beside its collection: the page is no target. */
export const EDIT_SLOT_SHOWS = "only-shows";
export const EDIT_SLOT_SHOWS_LABEL =
  "nothing of its own: the request names it only as a place to show the new fields";
/** An enclosing element's source also holds the elements inside it (as `TARGET_ELEMENT_INSTRUCTIONS_V1`). */
const EDIT_INNERMOST =
  "An element's source includes the elements written inside it: when several listed elements contain what the request names, " +
  "choose the innermost element that the request names.";
/** What changing an existing thing covers beside its text, color, size and slots. */
const EDIT_CHANGES =
  "Removing, moving or hiding an element changes it, and so does changing a value of it.";
export const EDIT_TARGET_INSTRUCTIONS =
  "Which existing collection, template instance or element does the latest request ask to change? " +
  `${EDIT_CHANGES} A collection is listed for adding fields to it. ${EDIT_INNERMOST}`;
/** The target question's instructions when values written in the code are listed beside the rest. */
export const EDIT_TARGET_VALUE_INSTRUCTIONS = `${EDIT_TARGET_INSTRUCTIONS} A constant or a signal is listed for changing the value it is set to or starts at.`;
export const EDIT_TARGET_NONE =
  "None of these: the request asks to change something that is not listed";
export const EDIT_COMPONENT_INSTRUCTIONS =
  "Each option lists JSX elements written in one component, with the text they render. " +
  "Which option's elements include the one the latest request asks to change?";
export const EDIT_COMPONENT_NONE =
  "No listed option holds the element the latest request asks to change";
export const EDIT_ELEMENT_INSTRUCTIONS = `Which listed element does the latest request ask to change? ${EDIT_INNERMOST}`;

/**
 * Whether the request names more than one existing thing to change. Asked before the target
 * question is built: a no settles one target, a yes asks the candidate questions. A tie
 * is the user's yes or no.
 */
export function editSeveralQuestion(book: QuestionBook): string {
  return book.addAs(
    EDIT_SEVERAL_ID,
    "edit",
    "how many things to change",
    {
      type: "noul",
      instructions:
        "Does the latest request ask to change more than one existing thing, such as two different elements, two template instances, or a collection and an element? " +
        "Several changes to the same thing count as one thing.",
    },
    { yes: "More than one thing", no: "One thing" },
  );
}

/**
 * Whether the request is about one scope node of the application projection. Its id is named from
 * the node's id, never numbered, so a replay at the same basis recalls it whatever else the turn
 * asks.
 */
export function scopeNodeQuestion(
  book: QuestionBook,
  node: { readonly id: string; readonly description: string },
): string {
  const [id, question] = scopeNodeQuestionOf(node);
  return book.addAs(id, "scope", node.description, question, {
    yes: "About it",
    no: "Not about it",
  });
}

/** A scope node's question and its id, as `scopeNodeQuestion` adds them: what a request's packing is checked with before the round is asked. */
export function scopeNodeQuestionOf(node: {
  readonly id: string;
  readonly description: string;
}): readonly [string, ClassifierQuestion] {
  return [
    `scope:${node.id}`,
    { type: "noul", instructions: `Is the latest request about ${node.description}?` },
  ];
}

/** A thing an edit may change, as the candidate questions and the user's form name it. */
export interface EditCandidate {
  /** The option key the target question gives it: a collection's `col<n>` in the read's order, an instance's id, or an element's `e<n>` in the facts' order. */
  readonly key: string;
  /** What the user's form shows for it. */
  readonly label: string;
  /** What a classifier question says of it: "the element …", "the template instance …" or "the collection …", with its bounded source or contents. */
  readonly description: string;
  /** Its own candidate question, for a thing classifier changes in one way only: a collection, by adding fields. */
  readonly asks?: string;
}

/** Whether the request changes one candidate: its own question with its own description, so the candidates split over requests. */
export function editCandidateQuestion(book: QuestionBook, candidate: EditCandidate): string {
  return book.addAs(`edit-candidate-${candidate.key}`, "edit", candidate.label, {
    type: "noul",
    instructions:
      candidate.asks ??
      `Does the latest request ask to change this existing thing? ${EDIT_CHANGES} An element's source includes the elements written inside it: ` +
        `answer yes for the innermost thing the request names, not for one that only contains it.\nThe thing: ${candidate.description}`,
  });
}

export const EDIT_COUNT_ID = "edit-count";
/** The count question's options: `EDIT_TARGETS_MAX` counts, the nth meaning n things, then more than that. */
export const EDIT_COUNTS = ["one", "two", "three"] as const satisfies {
  readonly length: typeof EDIT_TARGETS_MAX;
};
export const EDIT_COUNT_MORE = "more";

/** How many existing things the request changes: the cross-check of the candidate answers. */
export function editCountQuestion(book: QuestionBook): string {
  return book.addAs(
    EDIT_COUNT_ID,
    "edit",
    "number of things to change",
    {
      type: "choice",
      instructions:
        "How many existing things, such as elements, template instances or collections, does the latest request ask to change? " +
        "Several changes to the same thing count as one thing. " +
        "A page or form that shows a collection whose fields the request adds counts with that collection.",
      criteria: {
        one: "One thing",
        two: "Two things",
        three: "Three things",
        [EDIT_COUNT_MORE]: "More than three things",
      },
    },
    { one: "one", two: "two", three: "three", [EDIT_COUNT_MORE]: "more than three" },
  );
}

/**
 * The focused round: one request asked before the user's `targets` form when the count is decided,
 * which asks which of the form's nested things the request changes itself.
 */
export const EDIT_FOCUS_PURPOSE = "classifier-edit-focus";
export const EDIT_FOCUS_NONE = "none";
/**
 * The probability a focused pick of a holder (not its question's innermost thing) must reach to
 * settle: on the live A/B the wrong holder picks came at 0.51 and 0.59, the right ones at 0.84 and
 * above.
 */
export const EDIT_FOCUS_HOLDER_CONFIDENT = 0.6;
export const EDIT_FOCUS_INSTRUCTIONS =
  "The latest request changes one or more existing things. Each option is an existing thing, and an option that holds or shows another option says so. " +
  "Which one of them does the latest request change itself? " +
  "A change to a part (a title, a button, an icon) changes only that part, not the thing that holds it; " +
  "a change to the whole thing (its background, its place, hiding it) changes the thing itself. " +
  "Choose none when the request changes none of them itself.";

/** A candidate as the focused round names it. */
export interface EditFocusCandidate {
  readonly key: string;
  readonly kind: "collection" | "instance" | "element";
  /** What an option says of it: its candidate description without its source. */
  readonly thing: string;
  /** How another option names it (`editFocusShortName`). */
  readonly short: string;
  /** The candidates that hold it (`EditCandidateAnswer.within`). */
  readonly within: readonly string[];
  /**
   * The collections a template instance shows or declares (`EditCandidateAnswer.shows`); an option
   * says it shows them either way.
   */
  readonly shows: readonly string[];
}

/** One focused question: a listed thing that holds no other listed thing, then the listed things that hold it, nearest first. */
export interface EditFocusGroup {
  readonly id: string;
  readonly members: readonly string[];
}

/**
 * How a focused option names another: an element by its text and tag (its label up to its
 * component), an instance by its name, a collection by its name.
 */
export function editFocusShortName(
  kind: EditFocusCandidate["kind"],
  label: string,
  name?: string,
): string {
  if (kind === "collection") return `the collection ${name ?? label}`;
  if (kind === "instance") {
    const at = label.indexOf(" (");
    return `the template instance ${at < 0 ? label : label.slice(0, at)}`;
  }
  const at = label.indexOf("> in ");
  return `the ${at < 0 ? label : label.slice(0, at + 1)}`;
}

/** Whether `outer` holds `inner`: `inner` is written inside it, or is a collection `outer` shows or declares. */
function focusHolds(byKey: ReadonlyMap<string, EditFocusCandidate>) {
  return (outer: string, inner: string): boolean => {
    const row = byKey.get(inner);
    return (
      row !== undefined &&
      (row.within.includes(outer) ||
        (row.kind === "collection" && byKey.get(outer)?.shows.includes(inner) === true))
    );
  };
}

/**
 * The focused questions over a form's listed things: one per listed thing that holds no other
 * listed thing, its members that thing and every listed thing holding it. Undefined when a listed
 * thing is no candidate (a value), which nothing describes, or is in no question (it holds a
 * listed thing only through one it does not hold): the form is asked as it is.
 */
export function editFocusGroups(
  byKey: ReadonlyMap<string, EditFocusCandidate>,
  listed: readonly string[],
): readonly EditFocusGroup[] | undefined {
  if (listed.some((key) => !byKey.has(key))) return undefined;
  const holds = focusHolds(byKey);
  const keys = [...new Set(listed)];
  const groups = keys
    .filter((key) => !keys.some((other) => other !== key && holds(key, other)))
    .map((key) => {
      const near = byKey.get(key)!.within;
      const rank = (other: string) => {
        const at = near.indexOf(other);
        return at < 0 ? near.length : at;
      };
      const holders = keys
        .filter((other) => other !== key && holds(other, key))
        .sort((left, right) => rank(left) - rank(right));
      return { id: `edit-focus-${key}`, members: [key, ...holders] };
    });
  const asked = new Set(groups.flatMap((group) => group.members));
  return keys.every((key) => asked.has(key)) ? groups : undefined;
}

/** A focused question: a Choice of its members, each holder saying which member it holds or shows, and none. */
export function editFocusQuestion(
  byKey: ReadonlyMap<string, EditFocusCandidate>,
  group: EditFocusGroup,
): ClassifierChoiceQuestion {
  const holds = focusHolds(byKey);
  const criteria: Record<string, string> = {};
  for (const [index, key] of group.members.entries()) {
    const candidate = byKey.get(key)!;
    // The nearest member before it that it holds (two instances may both show one collection).
    const held = group.members
      .slice(0, index)
      .reverse()
      .find((other) => holds(key, other));
    const inner = held === undefined ? undefined : byKey.get(held)!;
    const verb =
      inner?.kind === "collection" && candidate.shows.includes(inner.key) ? "shows" : "holds";
    criteria[key] =
      inner === undefined ? candidate.thing : `${candidate.thing}, which ${verb} ${inner.short}`;
  }
  criteria[EDIT_FOCUS_NONE] = "None of these: the request changes none of them itself";
  return { type: "choice", instructions: EDIT_FOCUS_INSTRUCTIONS, criteria };
}

/** What the focused answers come to. */
export type EditFocusReading =
  /** The things chosen: as many as the count, none holding another, in `order`. */
  | { readonly kind: "settled"; readonly targets: readonly string[] }
  /**
   * A missing answer, a tie, a holder chosen below `EDIT_FOCUS_HOLDER_CONFIDENT`, too many or too
   * few chosen, one holding another, or one inside a thing the user picked on the page that was
   * not chosen: the user's form stands.
   */
  | { readonly kind: "unsettled" };

/**
 * The focused answers read: each question by the tie rule, a holder chosen over the question's
 * innermost thing only at `EDIT_FOCUS_HOLDER_CONFIDENT`; settled when the things chosen number
 * `count`, none holds another, and none is inside a listed thing in `selected` (picked by the user
 * on the page) that was not chosen. `order` is the candidates' order.
 */
export function readEditFocus(
  groups: readonly EditFocusGroup[],
  answers: ReadonlyMap<string, ClassifierAnswer>,
  rule: ClassifierTieRule,
  count: number,
  byKey: ReadonlyMap<string, EditFocusCandidate>,
  order: readonly string[],
  selected: ReadonlySet<string> = new Set(),
): EditFocusReading {
  const unsettled = { kind: "unsettled" } as const;
  const picks = new Set<string>();
  for (const group of groups) {
    const answer = answers.get(group.id);
    if (answer?.type !== "choice") return unsettled;
    const decision = decide(answer, rule);
    if ("tie" in decision) return unsettled;
    if (decision.pick === EDIT_FOCUS_NONE) continue;
    if (
      decision.pick !== group.members[0] &&
      (answer.probabilities[decision.pick] ?? 0) < EDIT_FOCUS_HOLDER_CONFIDENT
    )
      return unsettled;
    picks.add(decision.pick);
  }
  const holds = focusHolds(byKey);
  const listed = new Set(groups.flatMap((group) => group.members));
  const targets = order.filter((key) => picks.has(key));
  if (
    targets.length !== count ||
    targets.some((key) => targets.some((other) => other !== key && holds(other, key))) ||
    targets.some((key) =>
      [...listed].some((other) => selected.has(other) && !picks.has(other) && holds(other, key)),
    )
  )
    return unsettled;
  return { kind: "settled", targets };
}

/** What the candidate answers and the count come to. */
export type EditTargetsReading =
  /** The request leaves the classifier: it names more than `EDIT_TARGETS_MAX` things, or none of the candidates. */
  | { readonly kind: "leave"; readonly why: "too-many" | "none" }
  /** The answers agree: one target, or two or three with none inside another, in the candidates' order. */
  | { readonly kind: "targets"; readonly targets: readonly string[] }
  /**
   * The user is asked: the candidates answered yes or unsure, and the switches the form starts
   * with: the yes answers that contain no other yes answer, or none when more than
   * `EDIT_TARGETS_MAX` of those remain.
   */
  | { readonly kind: "ask"; readonly offered: readonly string[]; readonly on: readonly string[] };

/** One candidate's answer, as the reading takes it. */
export interface EditCandidateAnswer {
  readonly key: string;
  readonly answer: "yes" | "no" | "tie";
  /** The classifier's probability of yes, which `answer` decides. */
  readonly yes: number;
  /** The user picked this candidate on the page: the request means it, never only what it holds. */
  readonly picked?: boolean;
  /**
   * The candidates that hold this one: elements its source is written in, the use of its
   * component when that component is used in one place only, and what holds that use.
   */
  readonly within: readonly string[];
  /**
   * The collection candidates this template instance counts with: the collections it holds a place
   * of, and the one whose declaration it owns.
   */
  readonly shows?: readonly string[];
}

/**
 * The table's rows, first match first. `count` is the classifier's count, `more` or `unsure` (a tied count).
 * An unsure answer never chooses a target: it sends the request to the user.
 *
 * The count is compared twice. First with the innermost answers: a candidate answered yes or
 * unsure is left out when it counts with a collection answered yes, and, on a count of two or
 * three, when it holds a yes answer answered at least as high (the classifier answers yes for the
 * card around the title the request names, too) and the user did not pick it. Then with the
 * answers as given, which also decide what the user is asked when the first reading chooses no
 * targets: the form keeps every container, since the request may mean one. A count of one reads
 * no container out: a one-target request that the answers do not settle goes to the classifier's
 * own target question (row 5), so leaving one out would only risk saving its inner element.
 */
export function readEditTargets(
  count: number | typeof EDIT_COUNT_MORE | "unsure",
  candidates: readonly EditCandidateAnswer[],
): EditTargetsReading {
  const yes = candidates.filter((candidate) => candidate.answer === "yes");
  const keys = new Set(yes.map((candidate) => candidate.key));
  const several = typeof count === "number" && count > 1;
  /** A container of a yes answer the classifier is at least as sure of. */
  const holds = (candidate: EditCandidateAnswer): boolean =>
    several &&
    candidate.picked !== true &&
    yes.some((inner) => inner.within.includes(candidate.key) && inner.yes >= candidate.yes);
  const innermost = candidates.filter(
    (candidate) =>
      candidate.answer === "no" ||
      !(holds(candidate) || candidate.shows?.some((key) => keys.has(key)) === true),
  );
  // A yes answer left in that holds any yes answer, one folded into its collection included, is
  // a container still: the first reading chooses no targets beside it.
  const holding = new Set(yes.flatMap((candidate) => candidate.within));
  const first =
    innermost.length === candidates.length ||
    innermost.some((candidate) => candidate.answer === "yes" && holding.has(candidate.key))
      ? undefined
      : readEditTargetsAsGiven(count, innermost);
  return first?.kind === "targets" ? first : readEditTargetsAsGiven(count, candidates);
}

function readEditTargetsAsGiven(
  count: number | typeof EDIT_COUNT_MORE | "unsure",
  candidates: readonly EditCandidateAnswer[],
): EditTargetsReading {
  if (count === EDIT_COUNT_MORE) return { kind: "leave", why: "too-many" };
  const offered = candidates.filter((candidate) => candidate.answer !== "no");
  if (offered.length === 0) return { kind: "leave", why: "none" };
  const yes = offered.filter((candidate) => candidate.answer === "yes");
  const keys = yes.map((candidate) => candidate.key);
  // The classifier answers yes for each element that encloses the one the request names, too; the form starts
  // with the innermost alone.
  const containers = new Set(
    yes.flatMap((candidate) => candidate.within.filter((key) => keys.includes(key))),
  );
  if (count === yes.length && yes.length === offered.length && containers.size === 0)
    return { kind: "targets", targets: keys };
  const inner = keys.filter((key) => !containers.has(key));
  return {
    kind: "ask",
    offered: offered.map((candidate) => candidate.key),
    on: inner.length > EDIT_TARGETS_MAX ? [] : inner,
  };
}

/**
 * A typed reply to the `targets` form: one yes/no per thing the form
 * lists, by its label there. "Something not listed" is the user's own switch.
 */
export function targetsReplyQuestions(
  book: QuestionBook,
  form: ClassifierInputFormV1,
): readonly { readonly key: string; readonly id: string }[] {
  return form.optionLabels
    .filter((entry) => entry.option !== TARGETS_NOT_LISTED)
    .map((entry) => ({
      key: entry.option,
      id: book.addAs(`form-target-${entry.option}`, "form-edit", entry.label, {
        type: "noul",
        instructions: `Does the latest message say that the request changes this listed thing: ${entry.label}?`,
      }),
    }));
}

/**
 * The thing a per-target question of the edit path is about. On the single path (`EDIT_ONE_TARGET`,
 * the target classifier picks in the target question) ids and texts stay as they are. For a target chosen
 * among the candidates an id carries the candidate key, so a
 * changed target set recalls no other target's answers, and a text for the user names the target.
 */
export interface EditQuestionTarget {
  /** The target's own id for a question the single path names `base`. */
  id(base: string): string;
  /** A label or a sentence for the user, with the target named. */
  named(text: string): string;
}
export const EDIT_ONE_TARGET: EditQuestionTarget = Object.freeze({
  id: (base: string) => base,
  named: (text: string) => text,
});

/** The id a target chosen among the candidates gives the single path's question `base`: the candidate key first. */
export function editTargetQuestionId(key: string, base: string): string {
  return `${key}-${base}`;
}

/**
 * A target chosen among the candidates: one of several, or the one left of the things a request
 * names. Every question later added under its ids ends by naming it: asked without that, a
 * question such as "does the request change the color" is answered for the whole request, and
 * the target takes every change the request asks of anything.
 */
export function editQuestionTarget(
  book: QuestionBook,
  candidate: EditCandidate,
): EditQuestionTarget {
  book.about(
    editTargetQuestionId(candidate.key, ""),
    (text) =>
      `${text}\nThis question is about one existing thing alone, whatever else the latest request names: ` +
      `answer what the request asks of this thing.\nThe thing: ${candidate.description}`,
  );
  return {
    id: (base) => editTargetQuestionId(candidate.key, base),
    named: (text) => `${text} (${candidate.label})`,
  };
}

/**
 * Whether the request asks for one capability's change. A tie is the user's yes or no, unless
 * `editCapabilityTieIsNo` reads it as no.
 */
export function editCapabilityQuestion(
  book: QuestionBook,
  capability: {
    readonly id: string;
    readonly criterion: string;
    readonly label: string;
    readonly include: string;
    readonly omit: string;
  },
  about: EditQuestionTarget,
): string {
  return book.addAs(
    about.id(`edit-cap-${capability.id}`),
    "edit",
    about.named(capability.label),
    {
      type: "noul",
      instructions: `Does the latest request ask for this change to something that already exists: ${capability.criterion}?`,
    },
    { yes: capability.include, no: capability.omit },
  );
}

/**
 * Whether one target's tied capability answer reads as no. A setting (`prop`) tied beside a colour
 * or size answered yes, on a target that renders as a catalog component (`catalog`): a catalog
 * component's colour and size write its variant prop themselves. A capability whose `missing`
 * argument means only that the request states no value (`missingIsUnstated`), when its argument
 * read (`argument`) is `missing`: a yes could only refuse (`missing-value`). `yes` holds the ids of
 * the target's capabilities answered yes. A change this drops that the request did ask is the
 * review's leftover question to catch.
 */
export function editCapabilityTieIsNo(
  capability: { readonly id: string; readonly missingIsUnstated?: boolean },
  yes: ReadonlySet<string>,
  catalog: () => boolean,
  argument: () => { readonly kind: string },
): boolean {
  return (
    (capability.id === "prop" && (yes.has("color") || yes.has("size")) && catalog()) ||
    (capability.missingIsUnstated === true && argument().kind === "missing")
  );
}

/** The edit round's leftover check, against the listed changes (state `changes`), not the building blocks. */
export function editLeftoverQuestion(book: QuestionBook, spans: ClassifierSpanPool): string {
  const criteria: Record<string, string> = {
    [LEFTOVER_NOTHING]: "Nothing: the listed changes do everything the request asks for",
  };
  const labels: Record<string, string> = { [LEFTOVER_NOTHING]: "nothing" };
  spans.spans.forEach((span, index) => {
    criteria[`s${index}`] = span;
    labels[`s${index}`] = span;
  });
  criteria[LEFTOVER_UNLISTED] = "A part of the request that is not listed here";
  labels[LEFTOVER_UNLISTED] = "a part not listed here";
  return book.addAs(
    EDIT_LEFTOVER_ID,
    "edit",
    "uncovered part",
    {
      type: "choice",
      criteria,
      instructions:
        "Which part of the latest request asks for something none of the listed changes (see changes) does?",
    },
    labels,
  );
}

export function memberQuestion(book: QuestionBook, construction: ClassifierConstruction): string {
  return book.add("member", constructionLabel(construction), {
    type: "noul",
    instructions:
      `Does the latest request ask for this building block: ${describeConstruction(construction)}? ` +
      APPLICATION_REQUEST +
      " Select it for its requested behavior, not merely because it could help implement another building block. " +
      "A record page already handles its record's URL; requesting record pages does not also request a separate URL-parameter reader.",
  });
}

/**
 * The Choice between two or more selected blueprints over one collection;
 * named per collection, so a resumed tie finds its answer.
 */
/**
 * One Choice among selected constructions that fill the same role over one collection
 * (`classifierRoleGroupsV1`): blueprints and recipes (`blueprint:<collection>`), or templates
 * (`template:<collection>`); `(new)` names a collection a question names, `(new:<name>)` one they create by name, and `*` none.
 */
export function constructionChoiceQuestion(
  book: QuestionBook,
  kind: "blueprint" | "template",
  constructions: readonly ClassifierConstruction[],
): string {
  const subject =
    constructions.map(classifierRoleSubjectV1).find((value) => value !== undefined) ?? "*";
  /** What the constructions are over, as the question names it. */
  const over =
    subject === "*"
      ? "the request"
      : subject === CLASSIFIER_NEW_COLLECTION
        ? "a new collection"
        : subject.startsWith("(new:")
          ? `the new collection ${subject.slice(5, -1)}`
          : subject;
  const about = subject === "*" ? "" : ` of ${over}`;
  const shared = constructions[0]!.roles.filter((role) =>
    constructions.slice(1).some((other) => other.roles.includes(role)),
  );
  const base = `${kind}:${subject}`;
  let id = base;
  for (let n = 2; book.entries.has(id) && !sameGroup(book, id, constructions); n += 1)
    id = `${base}:${String(n)}`;
  return book.entries.has(id)
    ? id
    : book.addAs(
        id,
        "member",
        `${kind} of ${over}`,
        {
          type: "choice",
          instructions: `The latest request asks for more than one of these building blocks${about}${shared.length === 0 ? "" : ` that each build the ${shared.join(", ")}`}, but only one can be built: which one fits it best?`,
          criteria: Object.fromEntries(
            constructions.map((construction) => [
              construction.id,
              describeConstruction(construction),
            ]),
          ),
        },
        Object.fromEntries(
          constructions.map((construction) => [construction.id, constructionLabel(construction)]),
        ),
      );
}

/** Whether the Choice `id` already offers exactly `constructions`. */
function sameGroup(
  book: QuestionBook,
  id: string,
  constructions: readonly ClassifierConstruction[],
): boolean {
  const labels = Object.keys(book.entries.get(id)!.labels);
  return (
    labels.length === constructions.length &&
    constructions.every((construction) => labels.includes(construction.id))
  );
}

export function describeConstruction(construction: ClassifierConstruction): string {
  return `${constructionLabel(construction)}${construction.description === null ? "" : ` (${firstSentence(construction.description)})`}`;
}

function firstSentence(text: string): string {
  const end = text.search(/\.\s/u);
  return (end < 0 ? text : text.slice(0, end + 1)).trim();
}

// ---------------------------------------------------------------------------------------------
// Slot questions

/** A question set for one slot, built against the span pool. */
export type Asked =
  | {
      readonly kind: "choice";
      readonly slot: ClassifierSlot & { kind: "choice" };
      readonly id: string;
      readonly dependents: ReadonlyMap<number, readonly Asked[]>;
      readonly missing: boolean;
    }
  | {
      readonly kind: "text";
      readonly slot: ClassifierSlot & { kind: "text" };
      readonly id: string | null;
      readonly values: readonly (string | number)[];
    }
  | {
      readonly kind: "expression";
      readonly slot: ClassifierSlot & { kind: "expression" };
      readonly id: string;
      readonly candidates: readonly ExpressionCandidate[];
    }
  | {
      readonly kind: "conjunction";
      readonly slot: ClassifierSlot & { kind: "expression" };
      readonly factoring: ConjunctionFactoring;
      readonly parts: readonly {
        readonly id: string;
        readonly literal: { readonly string?: string; readonly number?: string };
      }[];
    }
  | {
      readonly kind: "uncovered";
      readonly slot: ClassifierSlot;
      readonly code: string;
      readonly reason: string;
    }
  | { readonly kind: "fixed"; readonly slot: ClassifierSlot & { kind: "fixed" } }
  | {
      readonly kind: "child";
      readonly slot: ClassifierSlot & { kind: "child" };
      readonly id: string;
      readonly children: readonly { plan: ClassifierChildPlan; asked: readonly Asked[] }[];
    }
  | {
      readonly kind: "child-list";
      readonly slot: ClassifierSlot & { kind: "child-list" };
      bounded?: true;
      readonly positions: {
        readonly id: string;
        chosen?: {
          readonly option: number;
          readonly plan: ClassifierChildPlan;
          readonly asked: readonly Asked[];
        };
      }[];
    }
  | {
      readonly kind: "where";
      readonly slot: ClassifierSlot & { kind: "where" };
      readonly questions: WhereQuestions;
    }
  | {
      readonly kind: "field-tones";
      readonly slot: ClassifierSlot & { kind: "field-tones" };
      readonly fields: readonly {
        readonly name: string;
        readonly membership: string;
        readonly values: readonly { readonly value: string; readonly asked: Asked }[];
      }[];
    }
  /**
   * `id` asks the case kind and subject shared by every case; once it is decided, `positions`
   * holds that subject's per-position comparison (`end` first) and, once a comparison is chosen,
   * that position's content.
   */
  | {
      readonly kind: "cases";
      readonly slot: ClassifierSlot & { kind: "cases" };
      readonly id: string;
      readonly context: string;
      readonly subjects: readonly {
        readonly kind: ClassifierCaseKind;
        readonly option: ClassifierSlotOption;
      }[];
      bounded?: true;
      positions?: {
        readonly subject: number;
        readonly items: { readonly asked: Asked; content?: Asked }[];
      };
    }
  | {
      readonly kind: "row-keys";
      readonly slot: ClassifierSlot & { kind: "row-keys" };
      readonly fields: readonly {
        readonly name: string;
        readonly membership: string;
        readonly details: readonly Asked[];
        readonly fixed?: Readonly<Record<string, import("@karst/chat/protocol").JsonValue>>;
      }[];
      readonly object?: Asked;
    };

const MISSING = "missing";
const NONE = "none";
/** A case position's first option: no more cases. */
const END_CASE = "o0";

/** Case `index`'s comparison for one case subject: end, or one of the subject's operators with its value. */
function caseComparison(
  slot: ClassifierSlot & { kind: "cases" },
  subject: { readonly option: ClassifierSlotOption },
  index: number,
): ClassifierSlot & { kind: "choice" } {
  const operator = subject.option.dependents!.find(
    (dependent): dependent is ClassifierSlot & { kind: "choice" } =>
      dependent.kind === "choice" && dependent.comparison === true,
  )!;
  // The subject was read at the first position; questions and the trace name this one.
  const at = (path: string): string => path.replace(`${slot.path}[0]/`, `${slot.path}[${index}]/`);
  const moved = (row: ClassifierSlot): ClassifierSlot =>
    row.kind === "choice"
      ? {
          ...row,
          path: at(row.path),
          options: row.options.map((option) =>
            option.dependents === undefined
              ? option
              : { ...option, dependents: option.dependents.map(moved) },
          ),
        }
      : { ...row, path: at(row.path) };
  const own = moved(operator) as ClassifierSlot & { kind: "choice" };
  return {
    ...own,
    options: [
      { criterion: "End: the request asks for no more cases", label: "end" },
      ...own.options,
    ],
  };
}

/** `context` names the child a slot belongs to: "with SetFieldAction as rowAction". */
function prompt(
  construction: ClassifierConstruction,
  context: string,
  slot: ClassifierSlot,
  what: string,
): string {
  return `If the request asks for ${constructionLabel(construction)}${context}: ${slot.doc ?? slot.path} ${what}`;
}

function literalChoice(
  book: QuestionBook,
  group: string,
  label: string,
  instructions: string,
  values: readonly (string | number)[],
  none: string,
): string {
  const criteria: Record<string, string> = {};
  const labels: Record<string, string> = {};
  values.forEach((value, index) => {
    criteria[`s${index}`] = JSON.stringify(value);
    labels[`s${index}`] = String(value);
  });
  criteria[NONE] = none;
  labels[NONE] = "not stated";
  return book.add(group, label, { type: "choice", instructions, criteria }, labels);
}

export function askSlots(
  book: QuestionBook,
  construction: ClassifierConstruction,
  slots: readonly ClassifierSlot[],
  spans: ClassifierSpanPool,
  context = "",
  positions = 4,
): Asked[] {
  return slots.map((slot) => {
    const asked = askSlot(book, construction, slot, spans, context, positions);
    // The slot's own words, not its path: "MasterDetail of habit: Include the Remove row action?"
    if ("id" in asked && typeof asked.id === "string")
      book.phrase(
        asked.id,
        `${constructionLabel(construction)}${context}: ${(slot.doc ?? slot.path).split(/\.(?:\s|$)/u)[0]}?`,
      );
    return asked;
  });
}

function askSlot(
  book: QuestionBook,
  construction: ClassifierConstruction,
  slot: ClassifierSlot,
  spans: ClassifierSpanPool,
  context: string,
  positions: number,
): Asked {
  const group = construction.id;
  switch (slot.kind) {
    case "unfillable":
      return { kind: "uncovered", slot, code: "unfillable", reason: slot.reason };
    case "fixed":
      return { kind: "fixed", slot };
    case "choice": {
      const criteria: Record<string, string> = {};
      const labels: Record<string, string> = {};
      slot.options.forEach((option, index) => {
        criteria[`o${index}`] = option.criterion;
        labels[`o${index}`] = option.label;
      });
      const missing = slot.valueFor !== undefined;
      if (missing) {
        criteria[MISSING] = "The request does not say which";
        labels[MISSING] = "not stated";
      }
      const id = book.add(
        group,
        slot.path,
        {
          type: "choice",
          criteria,
          instructions: prompt(construction, context, slot, "Which option fits the request best?"),
        },
        labels,
      );
      const dependents = new Map<number, readonly Asked[]>();
      slot.options.forEach((option, index) => {
        if (option.dependents !== undefined) {
          dependents.set(
            index,
            askSlots(
              book,
              construction,
              option.dependents,
              spans,
              `${context} and ${slot.path} ${option.label}`,
              positions,
            ),
          );
        }
      });
      return { kind: "choice", slot, id, dependents, missing };
    }
    case "text": {
      // A date literal is strict ISO text: relative words and other spellings of the pool refuse at fill.
      const values =
        slot.literal === "string"
          ? classifierTextOptions(spans)
          : slot.literal === "date"
            ? spans.dates.filter((date) => parseTemplateDateLiteral(date).ok)
            : spans.numbers;
      if (values.length === 0) return { kind: "text", slot, id: null, values };
      const id = literalChoice(
        book,
        group,
        slot.path,
        prompt(
          construction,
          context,
          slot,
          `Which ${
            slot.literal === "string"
              ? "phrase of the request is the text"
              : slot.literal === "date"
                ? "date of the request is the value"
                : "number of the request is the value"
          }?`,
        ),
        values,
        "None of these: the request does not give it",
      );
      return { kind: "text", slot, id, values };
    }
    case "expression": {
      const literals = [...classifierTextOptions(spans), ...spans.numbers];
      const enumerated = enumerateExpressionSlot({ slot: slot.fact, scope: slot.scope, literals });
      if (enumerated.kind === "uncovered")
        return { kind: "uncovered", slot, code: enumerated.code, reason: enumerated.reason };
      if (enumerated.kind === "complete") {
        const criteria: Record<string, string> = {};
        const labels: Record<string, string> = {};
        enumerated.candidates.forEach((candidate, index) => {
          criteria[`o${index}`] = candidate.description;
          labels[`o${index}`] = candidate.source;
        });
        const id = book.add(
          group,
          slot.path,
          {
            type: "choice",
            criteria,
            instructions: prompt(
              construction,
              context,
              slot,
              "Which records does the request want?",
            ),
          },
          labels,
        );
        return { kind: "expression", slot, id, candidates: enumerated.candidates };
      }
      const factoring = enumerated.factoring;
      const parts = factoring.parts.map((part) => {
        const criteria: Record<string, string> = {};
        const labels: Record<string, string> = {};
        part.options.forEach((option, index) => {
          criteria[`o${index}`] = option.description;
          labels[`o${index}`] = option.description;
        });
        const id = book.add(
          group,
          `${slot.path}/${part.subject}`,
          {
            type: "choice",
            criteria,
            instructions: `If the request asks for ${constructionLabel(construction)}${context}: which condition on ${part.subject} does it want for the records shown?`,
          },
          labels,
        );
        const literal: { string?: string; number?: string } = {};
        for (const kind of ["string", "number"] as const) {
          if (
            !part.options.some(
              (option) => option.kind === "literal-condition" && option.literal === kind,
            )
          )
            continue;
          literal[kind] = literalChoice(
            book,
            group,
            `${slot.path}/${part.subject} value`,
            `If the request asks for ${constructionLabel(construction)}${context} with a condition on ${part.subject} that compares it to a ${kind}: which ${kind} of the request is it compared to?`,
            factoring.literals[kind],
            "None of these",
          );
        }
        return { id, literal };
      });
      return { kind: "conjunction", slot, factoring, parts };
    }
    case "cases": {
      // Every case shares one kind and subject; per-position questions follow once it is decided.
      const subjects = slot.kinds.flatMap((kind) =>
        kind.subject.options.map((option) => ({ kind, option })),
      );
      const criteria: Record<string, string> = {};
      const labels: Record<string, string> = {};
      if (!slot.required) {
        criteria[NONE] = "None: the request asks for no cases";
        labels[NONE] = "none";
      }
      subjects.forEach(({ kind, option }, index) => {
        criteria[`o${index}`] = `${kind.plan.name} cases comparing ${option.criterion}`;
        labels[`o${index}`] = `${kind.plan.name} on ${option.label}`;
      });
      const id = book.add(
        group,
        slot.path,
        {
          type: "choice",
          criteria,
          instructions: prompt(construction, context, slot, "What does every case compare?"),
        },
        labels,
      );
      return { kind: "cases", slot, id, context, subjects };
    }
    case "where":
      return {
        kind: "where",
        slot,
        questions: askWhereQuestions({
          book,
          group,
          slot,
          fields: slot.fields,
          spans,
          instructions: (what) => prompt(construction, context, slot, what),
        }),
      };
    case "field-tones": {
      const fields = slot.fields.map((field) => ({
        name: field.name,
        membership: book.add(group, `${slot.path}/${field.name} membership`, {
          type: "noul",
          instructions: prompt(
            construction,
            context,
            slot,
            `Does the request ask for badge tones on ${field.name}?`,
          ),
        }),
        values: field.values.map((value) => {
          const at = {
            slot: "tone",
            path: `${slot.path}/${field.name}/${value}`,
            required: false,
            doc: `Badge tone for ${field.name} equal to ${JSON.stringify(value)}.`,
          };
          const choices: ClassifierSlot =
            slot.tones.length + 1 <= book.maxChoiceOptions
              ? {
                  ...at,
                  kind: "choice",
                  options: [
                    {
                      criterion: "No tone: the request does not ask to badge this value",
                      label: "no tone",
                    },
                    ...slot.tones.map((tone) => ({
                      criterion: tone,
                      label: tone,
                      fill: { kind: "literal" as const, value: tone },
                    })),
                  ],
                }
              : {
                  ...at,
                  kind: "unfillable",
                  required: true,
                  reason: `tone choices exceed one Choice (${book.maxChoiceOptions})`,
                };
          return { value, asked: askSlot(book, construction, choices, spans, context, positions) };
        }),
      }));
      return { kind: "field-tones", slot, fields };
    }
    case "row-keys": {
      // A column's header, a menu link's or a filter input's label: the default text or a phrase of the request.
      const members = slot.shape.members.filter((member) => member.name !== slot.key);
      const details = ({
        name: field,
        label,
        fixed,
      }: (typeof slot.fields)[number]): ClassifierSlot[] =>
        members.flatMap<ClassifierSlot>((member) => {
          if (fixed !== undefined && Object.hasOwn(fixed, member.name)) return [];
          const at = {
            slot: member.name,
            path: `${slot.path}/${field}/${member.name}`,
            doc: `${member.name} for ${field}`,
            required: member.required,
          };
          if (
            (member.name === "header" || member.name === "label") &&
            /^string(?: \| undefined)?$/u.test(member.type)
          ) {
            const options = [...new Set([label ?? field, ...classifierTextOptions(spans)])].map(
              (text) => ({
                criterion: JSON.stringify(text),
                label: text,
                fill: { kind: "literal" as const, value: text },
              }),
            );
            return options.length > book.maxChoiceOptions
              ? [
                  {
                    ...at,
                    kind: "unfillable",
                    required: true,
                    reason: `${options.length} header choices exceed one Choice (${book.maxChoiceOptions})`,
                  },
                ]
              : [{ ...at, kind: "choice", options }];
          }
          if (member.name === "descending" && /boolean|true|false/u.test(member.type))
            return [
              {
                ...at,
                kind: "choice" as const,
                options: [
                  {
                    criterion: "ascending order, smallest or earliest first",
                    label: "ascending",
                    fill: { kind: "literal" as const, value: false },
                  },
                  {
                    criterion: "descending order, largest or latest first",
                    label: "descending",
                    fill: { kind: "literal" as const, value: true },
                  },
                ],
              },
            ];
          // A literal union (a group key's date bucket) is one Choice over its values; an optional one may be left out.
          if (member.values !== undefined) {
            const options = [
              ...(member.required
                ? []
                : [
                    {
                      criterion: `No ${member.name}: the request does not ask for one`,
                      label: `no ${member.name}`,
                    },
                  ]),
              ...member.values.map((value) => ({
                criterion: JSON.stringify(value),
                label: String(value),
                fill: { kind: "literal" as const, value },
              })),
            ];
            // Over one Choice, an optional member is left out; a required one cannot be filled.
            if (options.length <= book.maxChoiceOptions)
              return [{ ...at, kind: "choice", options }];
            return member.required
              ? [
                  {
                    ...at,
                    kind: "unfillable",
                    reason: `${options.length} ${member.name} choices exceed one Choice (${book.maxChoiceOptions})`,
                  },
                ]
              : [];
          }
          // Other declared members remain ordinary scalar questions; optional unsupported members stay omitted.
          const family = member.type
            .split("|")
            .map((part) => part.trim())
            .filter((part) => part !== "undefined")
            .join(" | ");
          if (family === "string" || family === "number")
            return [{ ...at, kind: "text" as const, literal: family }];
          if (!member.required) return [];
          return [
            {
              ...at,
              kind: "unfillable" as const,
              reason: `row-key member ${member.name} of type ${member.type} is not enumerable`,
            },
          ];
        });
      if (slot.shape.kind === "object") {
        const key: ClassifierSlot & { kind: "choice" } = {
          ...slot,
          kind: "choice",
          options: [
            ...(slot.required
              ? []
              : [
                  {
                    criterion: "No ordering asked for: leave it to the template default",
                    label: "template default",
                  },
                ]),
            ...slot.fields.map((field) => ({
              criterion: `sort by the field ${field.name}`,
              label: field.name,
              fill: { kind: "literal" as const, value: field.name },
              dependents: details(field),
            })),
          ],
        };
        return {
          kind: "row-keys",
          slot,
          fields: [],
          object: askSlot(book, construction, key, spans, context, positions),
        };
      }
      // Membership, then that item's details, per candidate: the request holds them together.
      const fields = slot.fields.map((field) => ({
        name: field.name,
        membership: book.add(group, `${slot.path}/${field.name} membership`, {
          type: "noul",
          instructions: prompt(
            construction,
            context,
            slot,
            slot.key === "href"
              ? `Does the request ask for a link to the page ${field.name} (${field.label ?? field.name})?`
              : slot.key === "name"
                ? `Does the request ask to filter by ${field.name}?`
                : `Does the request ask for a ${field.name} column?`,
          ),
        }),
        details: askSlots(book, construction, details(field), spans, context, positions),
        ...(field.fixed === undefined ? {} : { fixed: field.fixed }),
      }));
      return { kind: "row-keys", slot, fields };
    }
    case "child-list": {
      const criteria: Record<string, string> = { end: "End: the request asks for no more items" };
      const labels: Record<string, string> = { end: "end" };
      slot.children.forEach((child, index) => {
        criteria[`o${index}`] =
          `${child.name}${child.description === null ? "" : `: ${firstSentence(child.description)}`}`;
        labels[`o${index}`] = child.name;
      });
      return {
        kind: "child-list",
        slot,
        positions: Array.from({ length: positions }, (_, index) => ({
          id: book.add(
            group,
            `${slot.path}[${index}]`,
            {
              type: "choice",
              criteria,
              instructions: prompt(
                construction,
                context,
                slot,
                `Which item does the request ask for at ${slot.path}[${index}], or end?`,
              ),
            },
            labels,
          ),
        })),
      };
    }
    case "child": {
      const criteria: Record<string, string> = {};
      const labels: Record<string, string> = {};
      if (!slot.required) {
        criteria[NONE] = "None: the request does not ask for one";
        labels[NONE] = "none";
      }
      slot.children.forEach((child, index) => {
        criteria[`o${index}`] =
          `${child.name}${child.description === null ? "" : `: ${firstSentence(child.description)}`}`;
        labels[`o${index}`] = child.name;
      });
      const id = book.add(
        group,
        slot.path,
        {
          type: "choice",
          criteria,
          instructions: prompt(construction, context, slot, "Which one does the request ask for?"),
        },
        labels,
      );
      return {
        kind: "child",
        slot,
        id,
        children: slot.children.map((plan) => ({
          plan,
          asked: askSlots(
            book,
            construction,
            plan.slots,
            spans,
            `${context} with ${plan.name} as ${slot.path}`,
            positions,
          ),
        })),
      };
    }
  }
}

/**
 * The literals the classifier's decided answers give a plan's own Choice slots. A selected child is read under
 * them: a RelatedRecordList section reads RecordDetail's chosen collection.
 */
function decidedLiterals(
  asked: readonly Asked[],
  reader: AnswerReader,
): Record<string, ClassifierFill> {
  const fills: Record<string, ClassifierFill> = {};
  for (const item of asked) {
    if (item.kind !== "choice") continue;
    const answer = choiceOf(reader, item.id);
    const decision = answer === undefined ? undefined : decide(answer, reader.rule);
    if (decision === undefined || "tie" in decision) continue;
    const fill = item.slot.options[Number(decision.pick.slice(1))]?.fill;
    if (fill?.kind === "literal") fills[item.slot.slot] = fill;
  }
  return fills;
}

/** Add only selected children's questions. The controller asks the resulting ids in a later request. */
export async function resolveSelectedChildren(
  book: QuestionBook,
  construction: ClassifierConstruction,
  asked: readonly Asked[],
  spans: ClassifierSpanPool,
  reader: AnswerReader,
  positions: number,
): Promise<void> {
  for (const item of asked) {
    if (item.kind === "choice") {
      const answer = choiceOf(reader, item.id);
      if (answer === undefined) continue;
      const decision = decide(answer, reader.rule);
      if ("tie" in decision) continue;
      const children = item.dependents.get(Number(decision.pick.slice(1)));
      if (children !== undefined)
        await resolveSelectedChildren(book, construction, children, spans, reader, positions);
    } else if (item.kind === "child") {
      const answer = choiceOf(reader, item.id);
      if (answer === undefined) continue;
      const decision = decide(answer, reader.rule);
      if ("tie" in decision || decision.pick === NONE) continue;
      const chosen = item.children[Number(decision.pick.slice(1))];
      if (chosen === undefined) continue;
      if (chosen.plan.deferred && chosen.plan.load !== undefined) {
        const plan = await chosen.plan.load(0, decidedLiterals(asked, reader));
        chosen.plan = plan ?? {
          ...chosen.plan,
          deferred: undefined,
          slots: [
            {
              slot: item.slot.slot,
              path: item.slot.path,
              doc: null,
              required: true,
              kind: "unfillable",
              reason: "selected child does not fit this slot",
            },
          ],
        };
        chosen.asked = book.within(`${item.id}-${decision.pick}`, () =>
          askSlots(
            book,
            construction,
            chosen.plan.slots,
            spans,
            ` with ${chosen.plan.name} as ${item.slot.path}`,
            positions,
          ),
        );
      }
      await resolveSelectedChildren(book, construction, chosen.asked, spans, reader, positions);
    } else if (item.kind === "cases") {
      const answer = choiceOf(reader, item.id);
      const decision = answer === undefined ? undefined : decide(answer, reader.rule);
      if (decision === undefined || "tie" in decision || decision.pick === NONE) continue;
      const index = Number(decision.pick.slice(1));
      const subject = item.subjects[index];
      if (subject === undefined) continue;
      if (item.positions?.subject !== index) {
        item.positions = {
          subject: index,
          items: book.within(`${item.id}-${decision.pick}`, () =>
            Array.from({ length: positions }, (_, at) => ({
              asked: askSlot(
                book,
                construction,
                caseComparison(item.slot, subject, at),
                spans,
                `${item.context} with ${subject.kind.plan.name} on ${subject.option.label} as ${item.slot.path}[${at}]`,
                positions,
              ),
            })),
          ),
        };
      }
      let occupied = 0;
      for (const [at, position] of item.positions.items.entries()) {
        const picked = choiceOf(reader, (position.asked as Asked & { kind: "choice" }).id);
        const chosen = picked === undefined ? undefined : decide(picked, reader.rule);
        if (
          chosen === undefined ||
          "tie" in chosen ||
          chosen.pick === END_CASE ||
          chosen.pick === MISSING
        )
          break;
        occupied += 1;
        if (position.content === undefined) {
          const plan = await subject.kind.plan.load?.(at, decidedLiterals(asked, reader));
          const content = plan?.slots.find((slot) => slot.slot === subject.kind.content);
          const slot: ClassifierSlot = content ?? {
            slot: subject.kind.content,
            path: `${item.slot.path}[${at}]/${subject.kind.content}`,
            doc: null,
            required: true,
            kind: "unfillable",
            reason: "the case does not fit this position",
          };
          position.content = book.within(
            `${(position.asked as Asked & { kind: "choice" }).id}-content`,
            () =>
              askSlot(
                book,
                construction,
                slot,
                spans,
                `${item.context} with ${subject.kind.plan.name} as ${item.slot.path}[${at}]`,
                positions,
              ),
          );
        }
        await resolveSelectedChildren(
          book,
          construction,
          [position.content],
          spans,
          reader,
          positions,
        );
      }
      if (occupied === item.positions.items.length) item.bounded = true;
    } else if (item.kind === "child-list") {
      let occupied = 0;
      for (const position of item.positions) {
        const answer = choiceOf(reader, position.id);
        if (answer === undefined) break;
        const decision = decide(answer, reader.rule);
        if ("tie" in decision || decision.pick === "end") break;
        occupied += 1;
      }
      if (occupied === item.positions.length) {
        item.bounded = true;
        continue;
      }
      for (const [index, position] of item.positions.entries()) {
        const answer = choiceOf(reader, position.id);
        if (answer === undefined) break;
        const decision = decide(answer, reader.rule);
        if ("tie" in decision || decision.pick === "end") break;
        const option = Number(decision.pick.slice(1));
        const offered = item.slot.children[option];
        if (offered === undefined) break;
        if (position.chosen === undefined) {
          const plan =
            (await offered.load?.(index, decidedLiterals(asked, reader))) ??
            (index === 0 && !offered.deferred ? offered : undefined);
          const picked = plan ?? {
            ...offered,
            slots: [
              {
                slot: item.slot.slot,
                path: `${item.slot.path}[${index}]`,
                doc: null,
                required: true,
                kind: "unfillable" as const,
                reason: "selected child does not fit this position",
              },
            ],
          };
          position.chosen = {
            option,
            plan: picked,
            asked: book.within(`${position.id}-${decision.pick}`, () =>
              askSlots(
                book,
                construction,
                picked.slots,
                spans,
                ` with ${picked.name} as ${item.slot.path}[${index}]`,
                positions,
              ),
            ),
          };
        }
        await resolveSelectedChildren(
          book,
          construction,
          position.chosen.asked,
          spans,
          reader,
          positions,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Interpretation

/** Something the classifier's answers leave open for a construction. */
export type ClassifierProblem =
  | {
      readonly kind: "tie";
      readonly question: string;
      readonly label: string;
      readonly required: boolean;
      readonly options: readonly { readonly key: string; readonly label: string }[];
    }
  | {
      readonly kind: "missing";
      readonly question: string | null;
      readonly label: string;
      readonly required: boolean;
      /** The slot's finite candidates, when it has them. */
      readonly options: readonly { readonly key: string; readonly label: string }[];
    }
  | {
      readonly kind: "uncovered";
      readonly label: string;
      readonly code: string;
      readonly reason: string;
    };

export interface Interpreted {
  readonly fills: Record<string, ClassifierFill>;
  /** "slot: value" lines, labelled interpretations for the trace and the handoff. */
  readonly interpretations: string[];
  readonly problems: ClassifierProblem[];
}

export interface AnswerReader {
  /** The answer, recording the question as used. */
  get(id: string): ClassifierAnswer | undefined;
  readonly rule: ClassifierTieRule;
}

function choiceOf(reader: AnswerReader, id: string): ClassifierChoiceAnswer | undefined {
  const answer = reader.get(id);
  return answer?.type === "choice" ? answer : undefined;
}

function optionsOf(
  book: QuestionBook,
  id: string,
  keys: readonly string[],
): { key: string; label: string }[] {
  const labels = book.entries.get(id)?.labels ?? {};
  return keys.map((key) => ({ key, label: labels[key] ?? key }));
}

export function interpretSlots(
  book: QuestionBook,
  reader: AnswerReader,
  asked: readonly Asked[],
  out: Interpreted,
): void {
  for (const item of asked) interpretSlot(book, reader, item, out);
}

function interpretSlot(
  book: QuestionBook,
  reader: AnswerReader,
  item: Asked,
  out: Interpreted,
): void {
  const { slot } = item;
  const required = slot.required;
  const unanswered = (id: string): void => {
    out.problems.push({
      kind: "uncovered",
      label: slot.path,
      code: "unanswered",
      reason: `no answer for ${id}`,
    });
  };
  switch (item.kind) {
    case "uncovered":
      if (required)
        out.problems.push({
          kind: "uncovered",
          label: slot.path,
          code: item.code,
          reason: item.reason,
        });
      return;
    case "fixed":
      out.fills[slot.slot] = item.slot.fill;
      out.interpretations.push(`${slot.path}: ${item.slot.label} (only candidate)`);
      return;
    case "choice": {
      const answer = choiceOf(reader, item.id);
      if (answer === undefined) return unanswered(item.id);
      const decision = decide(answer, reader.rule);
      if ("tie" in decision) {
        out.problems.push({
          kind: "tie",
          question: item.id,
          label: slot.path,
          required,
          options: optionsOf(book, item.id, decision.tie),
        });
        return;
      }
      if (decision.pick === MISSING) {
        out.problems.push({
          kind: "missing",
          question: item.id,
          label: slot.path,
          required,
          options: optionsOf(
            book,
            item.id,
            item.slot.options.map((_, index) => `o${index}`),
          ),
        });
        return;
      }
      const index = Number(decision.pick.slice(1));
      const option: ClassifierSlotOption | undefined = item.slot.options[index];
      if (option === undefined) return unanswered(item.id);
      if (option.fill !== undefined) {
        out.fills[slot.slot] = option.fill;
        out.interpretations.push(`${slot.path}: ${option.label}`);
      }
      const dependents = item.dependents.get(index);
      if (dependents !== undefined) interpretSlots(book, reader, dependents, out);
      return;
    }
    case "text": {
      if (item.id === null) {
        out.problems.push({
          kind: "missing",
          question: null,
          label: slot.path,
          required,
          options: [],
        });
        return;
      }
      const answer = choiceOf(reader, item.id);
      if (answer === undefined) return unanswered(item.id);
      const decision = decide(answer, reader.rule);
      if ("tie" in decision) {
        out.problems.push({
          kind: "tie",
          question: item.id,
          label: slot.path,
          required,
          options: optionsOf(book, item.id, decision.tie),
        });
        return;
      }
      if (decision.pick === NONE) {
        out.problems.push({
          kind: "missing",
          question: item.id,
          label: slot.path,
          required,
          options: [],
        });
        return;
      }
      const value = decodeClassifierTextOption(item.values, decision.pick);
      if (value === undefined) return unanswered(item.id);
      out.fills[slot.slot] = { kind: "literal", value };
      out.interpretations.push(`${slot.path}: ${JSON.stringify(value)} (from the request)`);
      return;
    }
    case "expression": {
      const answer = choiceOf(reader, item.id);
      if (answer === undefined) return unanswered(item.id);
      const decision = decide(answer, reader.rule);
      if ("tie" in decision) {
        out.problems.push({
          kind: "tie",
          question: item.id,
          label: slot.path,
          required,
          options: optionsOf(book, item.id, decision.tie),
        });
        return;
      }
      const candidate = item.candidates[Number(decision.pick.slice(1))];
      if (candidate === undefined) return unanswered(item.id);
      out.fills[slot.slot] = { kind: "expression", source: candidate.source };
      out.interpretations.push(`${slot.path}: ${candidate.description}`);
      return;
    }
    case "conjunction": {
      const selection: ConjunctionSelection[] = [];
      for (const [index, part] of item.parts.entries()) {
        const answer = choiceOf(reader, part.id);
        if (answer === undefined) return unanswered(part.id);
        const decision = decide(answer, reader.rule);
        if ("tie" in decision) {
          out.problems.push({
            kind: "tie",
            question: part.id,
            label: `${slot.path}/${item.factoring.parts[index]!.subject}`,
            required,
            options: optionsOf(book, part.id, decision.tie),
          });
          return;
        }
        const at = Number(decision.pick.slice(1));
        const option = item.factoring.parts[index]!.options[at];
        if (option?.kind !== "literal-condition") {
          selection.push({ option: at });
          continue;
        }
        const literalId = part.literal[option.literal];
        const literalAnswer = literalId === undefined ? undefined : choiceOf(reader, literalId);
        if (literalId === undefined || literalAnswer === undefined) return unanswered(part.id);
        const literalDecision = decide(literalAnswer, reader.rule);
        if ("tie" in literalDecision) {
          out.problems.push({
            kind: "tie",
            question: literalId,
            label: `${slot.path}/${item.factoring.parts[index]!.subject} value`,
            required,
            options: optionsOf(book, literalId, literalDecision.tie),
          });
          return;
        }
        if (literalDecision.pick === NONE) {
          out.problems.push({
            kind: "missing",
            question: literalId,
            label: `${slot.path}/${item.factoring.parts[index]!.subject} value`,
            required,
            options: [],
          });
          return;
        }
        const literal = decodeClassifierTextOption<string | number>(
          item.factoring.literals[option.literal],
          literalDecision.pick,
        );
        selection.push({ option: at, ...(literal === undefined ? {} : { literal }) });
      }
      const assembled = assembleConjunction(item.factoring, selection);
      if (!assembled.ok) {
        out.problems.push({
          kind: "uncovered",
          label: slot.path,
          code: assembled.code,
          reason: assembled.reason,
        });
        return;
      }
      if (assembled.value.fields.length > 0 || required) {
        out.fills[slot.slot] = { kind: "expression", source: assembled.value.source };
        out.interpretations.push(`${slot.path}: ${assembled.value.description}`);
      }
      return;
    }
    case "where": {
      const interpreted = interpretWhereQuestions(item.questions, {
        choice: (id) => {
          const answer = choiceOf(reader, id);
          return answer === undefined ? undefined : decide(answer, reader.rule);
        },
        noul: (id) => {
          const answer = reader.get(id);
          return answer?.type === "noul" ? decideNoul(answer.noul, reader.rule) : undefined;
        },
      });
      Object.assign(out.fills, interpreted.fills);
      out.interpretations.push(...interpreted.interpretations);
      out.problems.push(...interpreted.problems);
      return;
    }
    case "field-tones": {
      const rules: { key: string; value: string; tone: string }[] = [];
      for (const field of item.fields) {
        const answer = reader.get(field.membership);
        if (answer?.type !== "noul") return unanswered(field.membership);
        const decision = decideNoul(answer.noul, reader.rule);
        if (decision === "tie") {
          out.problems.push({
            kind: "tie",
            question: field.membership,
            label: `${slot.path}/${field.name}`,
            required,
            options: [
              { key: "yes", label: `Tone ${field.name}` },
              { key: "no", label: `No tones for ${field.name}` },
            ],
          });
          continue;
        }
        if (decision === "no") continue;
        for (const value of field.values) {
          const inner: Interpreted = { fills: {}, interpretations: [], problems: [] };
          interpretSlot(book, reader, value.asked, inner);
          const tone = inner.fills.tone;
          if (tone?.kind === "literal" && typeof tone.value === "string")
            rules.push({ key: field.name, value: value.value, tone: tone.value });
          out.problems.push(...inner.problems);
          out.interpretations.push(...inner.interpretations);
        }
      }
      if (rules.length > 0) out.fills[slot.slot] = { kind: "literal", value: rules };
      return;
    }
    case "row-keys": {
      if (item.object !== undefined) {
        const inner: Interpreted = { fills: {}, interpretations: [], problems: [] };
        interpretSlot(book, reader, item.object, inner);
        const key = inner.fills[slot.slot];
        if (key?.kind === "literal") {
          const value = {
            key: key.value,
            ...Object.fromEntries(
              Object.entries(inner.fills)
                .filter(([name, fill]) => name !== slot.slot && fill.kind === "literal")
                .map(([name, fill]) => [
                  name,
                  (fill as ClassifierFill & { kind: "literal" }).value,
                ]),
            ),
          };
          out.fills[slot.slot] = { kind: "literal", value };
        }
        out.interpretations.push(...inner.interpretations);
        out.problems.push(...inner.problems);
        return;
      }
      const columns: Record<string, import("@karst/chat/protocol").JsonValue>[] = [];
      for (const field of item.fields) {
        const answer = reader.get(field.membership);
        if (answer?.type !== "noul") return unanswered(field.membership);
        const decision = decideNoul(answer.noul, reader.rule);
        if (decision === "tie") {
          out.problems.push({
            kind: "tie",
            question: field.membership,
            label: `${slot.path}/${field.name}`,
            required,
            options: [
              { key: "yes", label: `Include ${field.name}` },
              { key: "no", label: `No ${field.name}` },
            ],
          });
          continue;
        }
        if (decision === "no") continue;
        const inner: Interpreted = { fills: {}, interpretations: [], problems: [] };
        interpretSlots(book, reader, field.details, inner);
        // Members in the slot type's order; one left without a value is omitted.
        const values: Record<string, import("@karst/chat/protocol").JsonValue> = {
          [item.slot.key]: field.name,
          ...field.fixed,
          ...Object.fromEntries(
            Object.entries(inner.fills).flatMap(([name, fill]) =>
              fill.kind === "literal" ? [[name, fill.value]] : [],
            ),
          ),
        };
        columns.push(
          Object.fromEntries(
            item.slot.shape.members.flatMap(({ name }) =>
              Object.hasOwn(values, name) ? [[name, values[name]!]] : [],
            ),
          ),
        );
        out.problems.push(...inner.problems);
        out.interpretations.push(`${slot.path}: ${field.name}`, ...inner.interpretations);
      }
      if (columns.length > 0) out.fills[slot.slot] = { kind: "literal", value: columns };
      return;
    }
    case "cases": {
      const answer = choiceOf(reader, item.id);
      if (answer === undefined) return unanswered(item.id);
      const decision = decide(answer, reader.rule);
      if ("tie" in decision) {
        out.problems.push({
          kind: "tie",
          question: item.id,
          label: slot.path,
          required,
          options: optionsOf(book, item.id, decision.tie),
        });
        return;
      }
      if (decision.pick === NONE) return;
      const index = Number(decision.pick.slice(1));
      const subject = item.subjects[index];
      if (subject === undefined || item.positions?.subject !== index) return unanswered(item.id);
      if (item.bounded) {
        out.problems.push({
          kind: "uncovered",
          label: slot.path,
          code: "unfillable",
          reason: `all ${item.positions.items.length} case positions are occupied; an end choice is required to establish the complete list`,
        });
        return;
      }
      out.interpretations.push(
        `${slot.path}: ${subject.kind.plan.name} on ${subject.option.label}`,
      );
      const items: Extract<ClassifierFill, { kind: "child-list" }>["items"][number][] = [];
      for (const [at, position] of item.positions.items.entries()) {
        const id = (position.asked as Asked & { kind: "choice" }).id;
        const picked = choiceOf(reader, id);
        if (picked === undefined) return unanswered(id);
        const chosen = decide(picked, reader.rule);
        if (!("tie" in chosen) && chosen.pick === END_CASE) {
          out.fills[slot.slot] = { kind: "child-list", items };
          return;
        }
        // The subject is filled into every case; a tie or missing comparison is reported as for any Choice.
        const inner: Interpreted = {
          fills: { ...subject.kind.plan.fixed, [subject.kind.subject.slot]: subject.option.fill! },
          interpretations: [],
          problems: [],
        };
        for (const row of subject.kind.plan.slots)
          if (row.kind === "fixed") inner.fills[row.slot] = row.fill;
        interpretSlot(book, reader, position.asked, inner);
        if (inner.problems.length > 0) {
          out.problems.push(...inner.problems);
          return;
        }
        if (position.content === undefined) return unanswered(id);
        interpretSlot(book, reader, position.content, inner);
        items.push({ template: subject.kind.plan.template, fills: inner.fills });
        out.interpretations.push(
          `${slot.path}[${at}]: ${subject.kind.plan.name}`,
          ...inner.interpretations,
        );
        out.problems.push(...inner.problems);
      }
      out.problems.push({
        kind: "uncovered",
        label: slot.path,
        code: "unfillable",
        reason: `all ${item.positions.items.length} case positions are occupied; an end choice is required to establish the complete list`,
      });
      return;
    }
    case "child-list": {
      if (item.bounded) {
        out.problems.push({
          kind: "uncovered",
          label: slot.path,
          code: "unfillable",
          reason: `all ${item.positions.length} child-list positions are occupied; an end choice is required to establish the complete list`,
        });
        return;
      }
      const items: Extract<ClassifierFill, { kind: "child-list" }>["items"][number][] = [];
      let ended = false;
      for (const [index, position] of item.positions.entries()) {
        const answer = choiceOf(reader, position.id);
        if (answer === undefined) return unanswered(position.id);
        const decision = decide(answer, reader.rule);
        if ("tie" in decision) {
          out.problems.push({
            kind: "tie",
            question: position.id,
            label: `${slot.path}[${index}]`,
            required,
            options: optionsOf(book, position.id, decision.tie),
          });
          return;
        }
        if (decision.pick === "end") {
          ended = true;
          break;
        }
        const chosen = position.chosen;
        if (chosen === undefined) return unanswered(position.id);
        const inner: Interpreted = {
          fills: { ...chosen.plan.fixed },
          interpretations: [],
          problems: [],
        };
        interpretSlots(book, reader, chosen.asked, inner);
        items.push({ template: chosen.plan.template, fills: inner.fills });
        out.interpretations.push(
          `${slot.path}[${index}]: ${chosen.plan.name}`,
          ...inner.interpretations,
        );
        out.problems.push(...inner.problems);
      }
      if (!ended) {
        out.problems.push({
          kind: "uncovered",
          label: slot.path,
          code: "unfillable",
          reason: `all ${item.positions.length} child-list positions are occupied; an end choice is required to establish the complete list`,
        });
        return;
      }
      out.fills[slot.slot] = { kind: "child-list", items };
      return;
    }
    case "child": {
      const answer = choiceOf(reader, item.id);
      if (answer === undefined) return unanswered(item.id);
      const decision = decide(answer, reader.rule);
      if ("tie" in decision) {
        out.problems.push({
          kind: "tie",
          question: item.id,
          label: slot.path,
          required,
          options: optionsOf(book, item.id, decision.tie),
        });
        return;
      }
      if (decision.pick === NONE) return;
      const chosen = item.children[Number(decision.pick.slice(1))];
      if (chosen === undefined) return unanswered(item.id);
      const inner: Interpreted = {
        fills: { ...chosen.plan.fixed },
        interpretations: [],
        problems: [],
      };
      interpretSlots(book, reader, chosen.asked, inner);
      out.fills[slot.slot] = {
        kind: "child-template",
        template: chosen.plan.template,
        fills: inner.fills,
      };
      out.interpretations.push(`${slot.path}: ${chosen.plan.name}`, ...inner.interpretations);
      out.problems.push(...inner.problems);
      return;
    }
  }
}

/** Every question id of `asked`, recursively: a construction's questions, for "ignored" in the trace. */
export function questionIds(asked: readonly Asked[]): string[] {
  const ids: string[] = [];
  const walk = (items: readonly Asked[]): void => {
    for (const item of items) {
      if (item.kind === "choice") {
        ids.push(item.id);
        for (const dependents of item.dependents.values()) walk(dependents);
      } else if (item.kind === "text" && item.id !== null) ids.push(item.id);
      else if (item.kind === "expression") ids.push(item.id);
      else if (item.kind === "conjunction")
        for (const part of item.parts) ids.push(part.id, ...Object.values(part.literal));
      else if (item.kind === "child") {
        ids.push(item.id);
        for (const child of item.children) walk(child.asked);
      } else if (item.kind === "child-list")
        for (const position of item.positions) {
          ids.push(position.id);
          if (position.chosen !== undefined) walk(position.chosen.asked);
        }
      else if (item.kind === "where") ids.push(...whereQuestionIds(item.questions));
      else if (item.kind === "field-tones")
        for (const field of item.fields) {
          ids.push(field.membership);
          for (const value of field.values) walk([value.asked]);
        }
      else if (item.kind === "cases") {
        ids.push(item.id);
        for (const position of item.positions?.items ?? [])
          walk(
            position.content === undefined ? [position.asked] : [position.asked, position.content],
          );
      } else if (item.kind === "row-keys") {
        if (item.object !== undefined) walk([item.object]);
        for (const field of item.fields) {
          ids.push(field.membership);
          walk(field.details);
        }
      }
    }
  };
  walk(asked);
  return ids;
}
