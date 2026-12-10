// Value edits of declarations.
//
// A value classifier may change is a declaration the catalog's value facts read: a `const` with a literal
// initializer, or a `const` whose initializer is `solid-js` `createSignal(<literal>)`. The edit
// round asks the new value before the target is known, among the request's numbers, its quoted
// texts, true and false. Once the declaration is chosen the value's kind must match its literal's.
// The change is one `expression.replace` of the literal. A signal's result says what the module's
// executor does with the new start value.
import type { SourceTargetNfEditOperationV1 } from "@karst/authoring-surface/source-target-contract";

import type { HostDeclarationFactsV1, HostLiteralV1 } from "./host-types.js";
import {
  EDIT_ONE_TARGET,
  editCapabilityQuestion,
  type EditQuestionTarget,
  type ClassifierEditDecisions,
  type QuestionBook,
} from "./rounds.js";
import type { ClassifierSpanPool } from "./spans.js";
import { DECLARATION_LITERAL_CHARS, type DeclarationCandidateV1 } from "./target-candidates.js";

/** The change in plain words: a row of the edit round's `changes`, which its leftover check reads. */
export const DECLARATION_VALUE_CRITERION =
  "Change a value written in the code: what a constant is set to, such as a page size, " +
  "or the value a signal starts at, such as where a counter starts";

const NONE = "none";

/**
 * Whether the request asks for a value change at all, asked of the whole request in every edit
 * round while values are listed: a value changes only on its own, so an element's change, or the
 * changes of several things, must not drop a value part the leftover check counts as listed.
 */
export function askValueMember(book: QuestionBook): string {
  return editCapabilityQuestion(
    book,
    {
      id: "value",
      criterion: DECLARATION_VALUE_CRITERION,
      label: "a value change",
      include: "changes a value written in the code",
      omit: "changes no value written in the code",
    },
    EDIT_ONE_TARGET,
  );
}

/** The new value as the edit round's answers give it. */
export type DeclarationValueArguments =
  | { readonly kind: "tie"; readonly question: string; readonly keys: readonly string[] }
  /** The request states no value the classifier can offer (KST_CLASSIFIER_REQUEST_UNCOVERED `missing-value`). */
  | { readonly kind: "missing"; readonly detail: string }
  | { readonly kind: "unanswered" }
  | { readonly kind: "settled"; readonly value: HostLiteralV1 };

/** A literal as source writes it. */
function written(value: HostLiteralV1): string {
  return value.kind === "string" ? JSON.stringify(value.value) : String(value.value);
}

/** A literal as a sentence shows it, clipped as a label clips it. */
function shown(value: HostLiteralV1): string {
  const text = written(value);
  return text.length <= DECLARATION_LITERAL_CHARS
    ? text
    : `${text.slice(0, DECLARATION_LITERAL_CHARS - 1)}…`;
}

/**
 * The new value's question: each number of the request (the span pool's), each quoted text exactly
 * as quoted, true and false, or none. Asked before the target is known, so every kind is offered.
 */
export function askDeclarationValue(
  book: QuestionBook,
  spans: ClassifierSpanPool,
  about: EditQuestionTarget,
): {
  readonly ids: readonly string[];
  read(decisions: ClassifierEditDecisions): DeclarationValueArguments;
} {
  const id = about.id("edit-decl-value");
  const options: {
    readonly key: string;
    readonly value: HostLiteralV1;
    readonly criterion: string;
  }[] = [
    ...spans.numbers.map((number, index) => ({
      key: `n${index}`,
      value: { kind: "number" as const, value: number },
      criterion: `The number ${String(number)}`,
    })),
    ...spans.quoted.map((text, index) => ({
      key: `q${index}`,
      value: { kind: "string" as const, value: text },
      criterion: `The text ${JSON.stringify(text)}`,
    })),
    { key: "true", value: { kind: "boolean", value: true }, criterion: "True: on, yes or enabled" },
    {
      key: "false",
      value: { kind: "boolean", value: false },
      criterion: "False: off, no or disabled",
    },
  ];
  book.addAs(
    id,
    "edit",
    "new value",
    {
      type: "choice",
      instructions:
        "If the latest request changes a value written in the code, such as what a constant is set to or the value a signal starts at: " +
        "which value does it ask for? A text value is one of the request's quoted texts, exactly as quoted. " +
        'A change by an amount, such as "increase it by 10" or "double it", states no new value: None of these.',
      criteria: {
        ...Object.fromEntries(options.map((option) => [option.key, option.criterion])),
        [NONE]: "None of these: the request states no new value",
      },
    },
    {
      ...Object.fromEntries(options.map((option) => [option.key, written(option.value)])),
      [NONE]: "not stated",
    },
  );
  return {
    ids: [id],
    read(decisions) {
      const decision = decisions.choice(id);
      if (decision === undefined) return { kind: "unanswered" };
      if ("tie" in decision) return { kind: "tie", question: id, keys: decision.tie };
      if (decision.pick === NONE)
        return {
          kind: "missing",
          detail: "the request states no new value as a number, a quoted text, true or false",
        };
      const option = options.find((row) => row.key === decision.pick);
      return option === undefined
        ? { kind: "unanswered" }
        : { kind: "settled", value: option.value };
    },
  };
}

/** A failed check, the value's change (absent when the declaration already has the value), or both said. */
export type DeclarationValuePlan =
  | { readonly kind: "unsupported"; readonly detail: string }
  /**
   * `line` is what the trace, the review and the scope question say; `done` is the summary;
   * `note` is the executor's result for a signal.
   */
  | {
      readonly kind: "ready";
      readonly line: string;
      readonly done: string;
      readonly note?: string;
      readonly operation?: SourceTargetNfEditOperationV1;
    };

const KINDS: Readonly<Record<HostLiteralV1["kind"], string>> = {
  number: "a number",
  string: "a text",
  boolean: "true or false",
};
const said = (value: HostLiteralV1): string =>
  value.kind === "number"
    ? `the number ${written(value)}`
    : value.kind === "string"
      ? `the text ${written(value)}`
      : written(value);

/**
 * The value's change of one declaration: an `expression.replace` of its literal with the new value.
 * The kinds must match. A signal outside any component has no component start for the result to
 * word, so it is unsupported.
 */
export function planDeclarationValue(
  { facts, name, literal }: DeclarationCandidateV1,
  value: HostLiteralV1,
): DeclarationValuePlan {
  if (value.kind !== facts.value.kind)
    return {
      kind: "unsupported",
      detail:
        `the request gives ${said(value)}, and the code holds ${KINDS[facts.value.kind]} there; ` +
        "the classifier changes a value only to another of the same kind",
    };
  const { scope } = facts;
  if (facts.form === "signal" && scope.kind === "module")
    return {
      kind: "unsupported",
      detail:
        "it is a signal written outside any component; the classifier changes the start value only of a signal inside a component",
    };
  const line = `${facts.form === "signal" ? "start value" : "value"}: ${shown(value)}`;
  const done = `Changed ${facts.form === "signal" ? "the start value of " : ""}${name} from ${literal} to ${shown(value)}`;
  if (value.value === facts.value.value) return { kind: "ready", line, done };
  // On ESM the next start takes the new value, and a mounted instance may keep its running value
  // (an in-place patch keeps a corresponding signal; a document reload, as server-owned SSR pages
  // do, restarts it); the interpreter (and every program) resets it.
  const note =
    facts.form !== "signal" || scope.kind !== "component"
      ? undefined
      : facts.executor === "esm"
        ? `The new value applies when ${scope.component.name} next starts; a ${scope.component.name} already on the page may keep its current value until then.`
        : "The signal resets to the new value.";
  return {
    kind: "ready",
    line,
    done,
    ...(note === undefined ? {} : { note }),
    operation: { kind: "expression.replace", target: facts.literal, source: written(value) },
  };
}

/**
 * Whether the change applies in more than one place, so the user says whether every place
 * changes: a module-level declaration always (every reader takes the value, and the
 * host's rule needs `scope: "all"` for it), and one in a component not proven to render once.
 */
export function declarationChangesEverywhere(facts: HostDeclarationFactsV1): boolean {
  return facts.scope.kind === "module" || facts.scope.renderScope.scope !== "once";
}

/**
 * The change-all question for a change that applies in more than one place: what the declaration
 * holds now, then where the change applies. A component inside a loop starts once for each item.
 */
export function declarationScopeText(
  { facts, name, literal }: DeclarationCandidateV1,
  line: string,
): string {
  const { scope } = facts;
  const holds =
    facts.form === "signal"
      ? `The signal ${name} starts at ${literal}.`
      : `The constant ${name} is set to ${literal}.`;
  if (scope.kind === "module") {
    const reads = facts.reads.length;
    if (reads === 0)
      return `${holds} It is written outside any component, and nothing reads it yet. Change it (${line}), or leave it?`;
    return (
      `${holds} It is written outside any component, and ${reads === 1 ? "1 place reads it" : `${reads} places read it`}. ` +
      `This change (${line}) applies to every place that reads it. Change all, or leave it?`
    );
  }
  const component = scope.component.name;
  const render = scope.renderScope;
  if (render.scope === "repeated" && render.reason === "loop") {
    return `${holds} ${component} is used inside a loop, so it starts once for each item. This change (${line}) applies to every item. Change all, or leave it?`;
  }
  return (
    `${holds} ${component} ${render.scope === "repeated" ? "is" : "may be"} used in more than one place. ` +
    `This change (${line}) applies to every use. Change all, or leave it?`
  );
}
