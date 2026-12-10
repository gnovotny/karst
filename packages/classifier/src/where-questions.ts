// Factored Where questions. Every branch is asked in one batch;
// interpretation reads only branches selected by their membership and condition answers.
import type { JsonValue } from "@karst/nf-core";
import type { WhereFieldFact } from "./host-types.js";
import type { Decision, Interpreted, QuestionBook } from "./rounds.js";
import {
  decodeClassifierTextOption,
  classifierTextOptions,
  type ClassifierSpanPool,
} from "./spans.js";

interface WhereSlot {
  readonly slot: string;
  readonly path: string;
  readonly doc: string | null;
  readonly required: boolean;
}
type Condition =
  | {
      readonly kind: "fixed";
      readonly operator: "equals" | "not_equals" | "exists";
      readonly value: string | boolean;
    }
  | {
      readonly kind: "literal";
      readonly operator: "equals" | "contains" | "greater_than_equal" | "less_than_equal";
    }
  | { readonly kind: "in" }
  | { readonly kind: "range" };
interface Choice {
  readonly id: string;
  readonly labels: Readonly<Record<string, string>>;
}
interface Operand {
  readonly choice?: Choice;
  readonly values: readonly (string | number)[];
  readonly unavailable?: string;
}
interface FieldQuestions {
  readonly name: string;
  readonly path: string;
  readonly membership: string;
  readonly detail?: Choice;
  readonly conditions: readonly Condition[];
  readonly operand?: Operand;
  readonly upper?: Operand;
  readonly included: readonly { readonly value: string; readonly membership: string }[];
  readonly unavailable?: string;
}
export interface WhereQuestions {
  readonly slot: WhereSlot;
  readonly fields: readonly FieldQuestions[];
}

/** Membership, per-type condition and operand questions, without a Cartesian product. */
export function askWhereQuestions(input: {
  readonly book: QuestionBook;
  readonly group: string;
  readonly slot: WhereSlot;
  readonly fields: readonly WhereFieldFact[];
  readonly spans: ClassifierSpanPool;
  readonly instructions: (what: string) => string;
}): WhereQuestions {
  const { book, group, slot } = input;
  const choice = (
    path: string,
    instructions: string,
    labels: Readonly<Record<string, string>>,
  ): Choice => ({
    id: book.add(
      group,
      path,
      { type: "choice", instructions: input.instructions(instructions), criteria: labels },
      labels,
    ),
    labels,
  });
  const operand = (
    path: string,
    instructions: string,
    values: readonly (string | number)[],
  ): Operand => {
    if (values.length === 0) return { values };
    if (values.length + 1 > book.maxChoiceOptions)
      return {
        values: [],
        unavailable: `request values exceed one Choice (${book.maxChoiceOptions})`,
      };
    return {
      values,
      choice: choice(path, instructions, {
        none: "The request does not state a value",
        ...Object.fromEntries(values.map((value, index) => [`s${index}`, JSON.stringify(value)])),
      }),
    };
  };
  const fields = input.fields.map((field): FieldQuestions => {
    const path = `${slot.path}/${field.name}`;
    const membership = book.add(group, path, {
      type: "noul",
      instructions: input.instructions(
        `Does the latest request ask for a condition on ${field.name}?`,
      ),
    });
    const conditions: Condition[] = [];
    const labels: string[] = [];
    const push = (condition: Condition, label: string): void => {
      conditions.push(condition);
      labels.push(`${field.name} ${label}`);
    };
    switch (field.kind) {
      case "enum":
        for (const value of field.values ?? []) {
          push({ kind: "fixed", operator: "equals", value }, `equals ${JSON.stringify(value)}`);
          push(
            { kind: "fixed", operator: "not_equals", value },
            `not_equals ${JSON.stringify(value)}`,
          );
        }
        if ((field.values?.length ?? 0) > 0) push({ kind: "in" }, "in the selected listed values");
        break;
      case "boolean":
        for (const value of [true, false])
          push({ kind: "fixed", operator: "equals", value }, `equals ${value}`);
        break;
      case "text":
      case "relationship":
        push({ kind: "literal", operator: "equals" }, "equals <text from request>");
        if (field.kind === "text")
          push({ kind: "literal", operator: "contains" }, "contains <text from request>");
        break;
      case "number":
        for (const operator of ["equals", "greater_than_equal", "less_than_equal"] as const)
          push({ kind: "literal", operator }, `${operator} <number from request>`);
        push(
          { kind: "range" },
          "greater_than_equal <lower number> and less_than_equal <upper number>",
        );
        break;
      case "blob":
      case "date":
      case "json":
        break;
    }
    if (!field.required)
      for (const value of [true, false])
        push({ kind: "fixed", operator: "exists", value }, `exists ${value}`);
    const base = { name: field.name, path, membership, conditions, included: [] };
    if (conditions.length === 0)
      return {
        ...base,
        unavailable: `no classifier Where conditions for a required ${field.kind} field`,
      };
    if (conditions.length + 1 > book.maxChoiceOptions)
      return {
        ...base,
        unavailable: `field conditions exceed one Choice (${book.maxChoiceOptions})`,
      };
    const detail = choice(
      path,
      `If the request constrains ${field.name}, which condition does it ask for?`,
      {
        none: "The request does not state a condition",
        ...Object.fromEntries(labels.map((label, index) => [`o${index}`, label])),
      },
    );
    const values =
      field.kind === "number" ? input.spans.numbers : classifierTextOptions(input.spans);
    return {
      ...base,
      detail,
      ...(conditions.some((condition) => condition.kind === "literal" || condition.kind === "range")
        ? {
            operand: operand(
              `${path}/value`,
              `If ${field.name} uses a request value, which part of the request is its value?`,
              values,
            ),
          }
        : {}),
      ...(field.kind === "number"
        ? {
            upper: operand(
              `${path}/upper`,
              `If ${field.name} uses a range, which number is its upper bound?`,
              values,
            ),
          }
        : {}),
      included: conditions.some((condition) => condition.kind === "in")
        ? (field.values ?? []).map((value) => ({
            value,
            membership: book.add(group, `${path}/in/${value}`, {
              type: "noul",
              instructions: input.instructions(
                `If ${field.name} uses in, does the request include ${JSON.stringify(value)}?`,
              ),
            }),
          }))
        : [],
    };
  });
  return { slot, fields };
}

export function whereQuestionIds(plan: WhereQuestions): readonly string[] {
  return plan.fields.flatMap((field) => [
    field.membership,
    ...[field.detail, field.operand?.choice, field.upper?.choice].flatMap((choice) =>
      choice === undefined ? [] : [choice.id],
    ),
    ...field.included.map((value) => value.membership),
  ]);
}

/** Selected sibling field conditions form a conjunction; numeric range operators share one field. */
export function interpretWhereQuestions(
  plan: WhereQuestions,
  reader: {
    readonly choice: (id: string) => Decision | undefined;
    readonly noul: (id: string) => "yes" | "no" | "tie" | undefined;
  },
): Interpreted {
  const out: Interpreted = { fills: {}, interpretations: [], problems: [] };
  const records: [string, Record<string, JsonValue>][] = [];
  const unanswered = (id: string, label: string): void => {
    out.problems.push({
      kind: "uncovered",
      label,
      code: "unanswered",
      reason: `no answer for ${id}`,
    });
  };
  const choiceOf = (choice: Choice, label: string): string | undefined => {
    const decision = reader.choice(choice.id);
    if (decision === undefined) {
      unanswered(choice.id, label);
      return undefined;
    }
    if ("tie" in decision) {
      out.problems.push({
        kind: "tie",
        question: choice.id,
        label,
        required: true,
        options: decision.tie.map((key) => ({ key, label: choice.labels[key] ?? key })),
      });
      return undefined;
    }
    if (decision.pick === "none") {
      out.problems.push({
        kind: "missing",
        question: choice.id,
        label,
        required: true,
        options: Object.entries(choice.labels)
          .filter(([key]) => key !== "none")
          .map(([key, label]) => ({ key, label })),
      });
      return undefined;
    }
    return decision.pick;
  };
  const operandOf = (operand: Operand | undefined, label: string): string | number | undefined => {
    if (operand?.unavailable !== undefined) {
      out.problems.push({
        kind: "uncovered",
        label,
        code: "unfillable",
        reason: operand.unavailable,
      });
      return undefined;
    }
    if (operand?.choice === undefined) {
      out.problems.push({ kind: "missing", question: null, label, required: true, options: [] });
      return undefined;
    }
    const key = choiceOf(operand.choice, label);
    if (key === undefined) return undefined;
    const value = decodeClassifierTextOption(operand.values, key);
    if (value === undefined) unanswered(operand.choice.id, label);
    return value;
  };
  for (const field of plan.fields) {
    const member = reader.noul(field.membership);
    if (member === undefined) {
      unanswered(field.membership, field.path);
      continue;
    }
    if (member === "tie") {
      out.problems.push({
        kind: "tie",
        question: field.membership,
        label: field.path,
        required: true,
        options: [
          { key: "yes", label: `Constrain ${field.name}` },
          { key: "no", label: `No condition on ${field.name}` },
        ],
      });
      continue;
    }
    if (member === "no") continue;
    if (field.detail === undefined) {
      out.problems.push({
        kind: "uncovered",
        label: field.path,
        code: "unfillable",
        reason: field.unavailable!,
      });
      continue;
    }
    const key = choiceOf(field.detail, field.path);
    if (key === undefined) continue;
    const condition = field.conditions[Number(key.slice(1))];
    if (condition === undefined) {
      unanswered(field.detail.id, field.path);
      continue;
    }
    let operators: Record<string, JsonValue>;
    if (condition.kind === "fixed") operators = { [condition.operator]: condition.value };
    else if (condition.kind === "literal") {
      const value = operandOf(field.operand, `${field.path}/value`);
      if (value === undefined) continue;
      operators = { [condition.operator]: value };
    } else if (condition.kind === "range") {
      const lower = operandOf(field.operand, `${field.path}/value`);
      const upper = operandOf(field.upper, `${field.path}/upper`);
      if (lower === undefined || upper === undefined) continue;
      operators = { greater_than_equal: lower, less_than_equal: upper };
    } else {
      const values: string[] = [];
      const before = out.problems.length;
      for (const included of field.included) {
        const member = reader.noul(included.membership);
        if (member === undefined)
          unanswered(included.membership, `${field.path}/in/${included.value}`);
        else if (member === "tie")
          out.problems.push({
            kind: "tie",
            question: included.membership,
            label: `${field.path}/in/${included.value}`,
            required: true,
            options: [
              { key: "yes", label: included.value },
              { key: "no", label: `Exclude ${included.value}` },
            ],
          });
        else if (member === "yes") values.push(included.value);
      }
      if (out.problems.length !== before) continue;
      if (values.length === 0) {
        out.problems.push({
          kind: "missing",
          question: null,
          label: `${field.path}/in`,
          required: true,
          options: [],
        });
        continue;
      }
      operators = { in: values };
    }
    records.push([field.name, operators]);
  }
  if (out.problems.length === 0 && (records.length > 0 || plan.slot.required)) {
    const value = Object.fromEntries(records);
    out.fills[plan.slot.slot] = { kind: "literal", value };
    out.interpretations.push(`${plan.slot.path}: ${JSON.stringify(value)}`);
  }
  return out;
}
