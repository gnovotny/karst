import { describe, expect, it } from "vitest";

import type { JsonValue } from "@karst/chat/protocol";
import type { ExpressionSlotFact } from "@karst/nf-core";
import { collectionFieldsFormV1, type CollectionPlanV1 } from "../src/collection-questions.js";
import type { ClassifierConstruction, ClassifierSlot } from "../src/construction-pool.js";
import {
  askSlots,
  decisionAnswer,
  formEditQuestions,
  interpretSlots,
  CLASSIFIER_TIE_RULE,
  QuestionBook,
  type Interpreted,
  type ClassifierEditDecisions,
} from "../src/rounds.js";
import {
  buildClassifierSpanPool,
  decodeClassifierTextOption,
  CLASSIFIER_QUOTED_MAX,
  CLASSIFIER_QUOTED_MAX_LENGTH,
  classifierTextOptions,
} from "../src/spans.js";
import { askWhereQuestions, interpretWhereQuestions } from "../src/where-questions.js";

const optionsOf = (message: string) => classifierTextOptions(buildClassifierSpanPool(message));

describe("quoted strings in the span pool", () => {
  it("keeps the exact quoted text that the word spans alter", () => {
    const welcome = buildClassifierSpanPool(
      'Make the card title bigger and make it say "Welcome home!"',
    );
    expect(welcome.quoted).toEqual(["Welcome home!"]);
    expect(welcome.spans).toContain("Welcome home");
    expect(optionsOf('call the page "The Orders, 2026!"')[0]).toBe("The Orders, 2026!");
    const title = "one two three four five six seven eight nine ten eleven twelve thirteen";
    expect(buildClassifierSpanPool(`title it "${title}"`).spans).not.toContain(title);
    expect(optionsOf(`title it "${title}"`)[0]).toBe(title);
  });

  it("keeps every quoted string in message order, before the spans, with inner punctuation and filler words", () => {
    const options = optionsOf('say "the end, or not." then "to be" and "  padded  "');
    expect(options.slice(0, 3)).toEqual(["the end, or not.", "to be", "  padded  "]);
    expect(options.slice(3)).toContain("padded");
  });

  it("offers a quoted string equal to a span once, as the quoted text", () => {
    const options = optionsOf('name it "Orders"');
    expect(options.filter((option) => option === "Orders")).toEqual(["Orders"]);
    expect(options[0]).toBe("Orders");
  });

  it("skips fenced code, empty quotes and repeats, and does not recognize an apostrophe inside single quotes", () => {
    expect(buildClassifierSpanPool('show ```const a = "x"``` now').quoted).toEqual([]);
    expect(buildClassifierSpanPool('say "" and "   " and "a" and "a"').quoted).toEqual(["a"]);
    const apostrophe = buildClassifierSpanPool("say 'Don't stop'");
    expect(apostrophe.quoted).toEqual([]);
    expect(apostrophe.spans).toContain("Don't stop");
    expect(buildClassifierSpanPool("say 'Stop now'").quoted).toEqual(["Stop now"]);
  });

  it("bounds the count and length of quoted strings and counts what it leaves out", () => {
    const many = Array.from(
      { length: CLASSIFIER_QUOTED_MAX + 2 },
      (_, index) => `"q${index}"`,
    ).join(" ");
    const pool = buildClassifierSpanPool(many, { maxSpans: 1000 });
    expect(pool.quoted).toHaveLength(CLASSIFIER_QUOTED_MAX);
    expect(pool.omitted).toBe(2);
    const long = "x".repeat(CLASSIFIER_QUOTED_MAX_LENGTH + 1);
    const bounded = buildClassifierSpanPool(
      `say "${long}" and "${"y".repeat(CLASSIFIER_QUOTED_MAX_LENGTH)}"`,
      { maxSpans: 1000 },
    );
    expect(bounded.quoted).toEqual(["y".repeat(CLASSIFIER_QUOTED_MAX_LENGTH)]);
    expect(bounded.omitted).toBe(1);
  });

  it("keeps a straight quote escaped with a backslash inside the quoted text", () => {
    expect(buildClassifierSpanPool('make it say "He said \\"hi\\"" now').quoted).toEqual([
      'He said "hi"',
    ]);
    expect(buildClassifierSpanPool("say 'it\\'s fine'").quoted).toEqual(["it's fine"]);
  });

  it("decodes a Choice key against the listed options", () => {
    const options = optionsOf('say "Hi, you"');
    expect(decodeClassifierTextOption(options, "s0")).toBe("Hi, you");
    expect(decodeClassifierTextOption(options, "o1")).toBe(options[1]);
    expect(decodeClassifierTextOption(options, "none")).toBeUndefined();
    expect(decodeClassifierTextOption(options, "s999")).toBeUndefined();
  });
});

describe("the span pool's numbers are the values the request types", () => {
  it("reads thousands commas, digit underscores, signs and decimals as one number each", () => {
    expect(
      buildClassifierSpanPool("set it to 1_000, then 2,500, then -10 and 0.25 or 1.50").numbers,
    ).toEqual([1000, 2500, -10, 0.25, 1.5]);
  });

  it("leaves out a number no JavaScript number holds exactly, and counts it as left out", () => {
    const pool = buildClassifierSpanPool(
      "set it to 12345678901234567890 or 0.1000000000000000055511151231257827 or 7",
    );
    expect(pool.numbers).toEqual([7]);
    expect(pool.omitted).toBe(buildClassifierSpanPool("set it to 1 or 2 or 7").omitted + 2);
    expect(buildClassifierSpanPool(`set it to ${Number.MAX_SAFE_INTEGER}`).numbers).toEqual([
      Number.MAX_SAFE_INTEGER,
    ]);
  });
});

describe("every reader of text options offers and decodes the exact quoted text", () => {
  const WELCOME = "Welcome home!";
  const ORDERS = "The Orders, 2026!";
  const keyOfLabel = (book: QuestionBook, id: string, label: string): string => {
    const found = Object.entries(book.entries.get(id)!.labels).find(
      ([, text]) => text === label,
    )?.[0];
    if (found === undefined)
      throw new Error(`no option ${label} in ${book.entries.get(id)!.label}`);
    return found;
  };
  const readerOf = (book: QuestionBook, decisions: Readonly<Record<string, string>>) => ({
    rule: CLASSIFIER_TIE_RULE,
    get: (id: string) => {
      const picked = decisions[id];
      return picked === undefined
        ? undefined
        : decisionAnswer(book.entries.get(id)!.question.type, picked);
    },
  });
  const result = (): Interpreted => ({ fills: {}, interpretations: [], problems: [] });
  const shell = (slots: readonly ClassifierSlot[]): ClassifierConstruction => ({
    id: "c0",
    template: { library: "Layout" },
    name: "Layout",
    description: null,
    roles: [],
    fixed: {},
    slots,
  });
  const base = { path: "p", doc: null, required: true };

  it("literalChoice: a text slot", () => {
    const slot: ClassifierSlot = { ...base, kind: "text", slot: "text", literal: "string" };
    const book = new QuestionBook();
    const asked = askSlots(
      book,
      shell([slot]),
      [slot],
      buildClassifierSpanPool(`make it say "${WELCOME}"`),
    );
    const out = result();
    interpretSlots(book, readerOf(book, { q1: keyOfLabel(book, "q1", WELCOME) }), asked, out);
    expect(out.fills).toEqual({ text: { kind: "literal", value: WELCOME } });
    expect(out.problems).toEqual([]);
  });

  it("column labels: a row-keys header", () => {
    const shape = {
      kind: "array" as const,
      members: [
        { name: "key", type: "string", required: true },
        { name: "header", type: "string", required: true },
      ],
    };
    const slot: ClassifierSlot = {
      ...base,
      kind: "row-keys",
      key: "key",
      slot: "columns",
      path: "columns",
      fields: [{ name: "title" }],
      shape,
    };
    const book = new QuestionBook();
    const asked = askSlots(
      book,
      shell([slot]),
      [slot],
      buildClassifierSpanPool(`show the title column as "${ORDERS}"`),
    );
    const header = [...book.entries].find(
      ([, entry]) => entry.label === "columns/title/header",
    )![0];
    const out = result();
    interpretSlots(
      book,
      readerOf(book, { q1: "yes", [header]: keyOfLabel(book, header, ORDERS) }),
      asked,
      out,
    );
    expect(out.problems).toEqual([]);
    expect(out.fills.columns).toEqual({
      kind: "literal",
      value: [{ key: "title", header: ORDERS }],
    });
  });

  it("expression literals: a condition on a text field", () => {
    const fact: ExpressionSlotFact = {
      params: [{ name: "row", type: { kind: "object", members: { title: { kind: "string" } } } }],
      result: { kind: "boolean" },
    };
    const slot: ClassifierSlot = {
      ...base,
      kind: "expression",
      slot: "where",
      path: "where",
      fact,
      scope: [],
    };
    const book = new QuestionBook();
    const asked = askSlots(
      book,
      shell([slot]),
      [slot],
      buildClassifierSpanPool(`only rows titled "${ORDERS}"`),
    );
    const item = asked[0]!;
    const sources =
      item.kind === "expression"
        ? item.candidates.map((candidate) => candidate.source)
        : item.kind === "conjunction"
          ? [...item.factoring.literals.string]
          : [];
    expect(sources.some((source) => source.includes(ORDERS))).toBe(true);
  });

  it("filter operands: a text field condition", () => {
    const book = new QuestionBook();
    const plan = askWhereQuestions({
      book,
      group: "c0",
      slot: { slot: "where", path: "where", doc: null, required: false },
      fields: [{ name: "title", kind: "text", required: true }],
      spans: buildClassifierSpanPool(`titled "${ORDERS}"`),
      instructions: (what) => what,
    });
    const title = plan.fields[0]!;
    const result = interpretWhereQuestions(plan, {
      noul: (id) => (id === title.membership ? "yes" : "no"),
      choice: (id) =>
        id === title.detail!.id
          ? { pick: keyOfLabel(book, id, "title equals <text from request>") }
          : id === title.operand!.choice!.id
            ? { pick: keyOfLabel(book, id, JSON.stringify(ORDERS)) }
            : undefined,
    });
    expect(result.problems).toEqual([]);
    expect(result.fills.where).toEqual({ kind: "literal", value: { title: { equals: ORDERS } } });
  });

  const PLAN: CollectionPlanV1 = {
    suggestions: ["tasks"],
    fields: [
      { name: "title", kind: "text" },
      { name: "status", kind: "enum", values: [] },
    ],
    fieldsDone: false,
    layoutAsked: true,
    pagesDone: false,
    name: "tasks",
    page: "collection",
    presentation: "table",
    sortDescending: false,
    titleField: "title",
    detailField: "status",
  };
  const FIELDS = collectionFieldsFormV1(PLAN, ["projects"]);
  function edited(message: string, answers: ReadonlyMap<RegExp, string>) {
    const book = new QuestionBook();
    const edit = formEditQuestions(
      book,
      FIELDS,
      FIELDS.values as JsonValue,
      message,
      buildClassifierSpanPool(message),
    );
    const decisions: ClassifierEditDecisions = {
      choice(id) {
        const entry = book.entries.get(id)!;
        const rule = [...answers].find(([label]) => label.test(entry.label));
        return {
          pick: rule === undefined ? Object.keys(entry.labels)[0]! : keyOfLabel(book, id, rule[1]),
        };
      },
      noul: () => "no",
    };
    return edit.apply(decisions);
  }

  it("form-edit text: a text value of the form", () => {
    const out = edited(
      `call the collection "${ORDERS}"`,
      new Map([[/^Collection name$/u, ORDERS]]),
    );
    expect(out).toMatchObject({ changed: true, undecided: [], values: { name: ORDERS } });
  });

  it("added-row names: a new row named by a quoted string", () => {
    const out = edited(`add a field called "${WELCOME}"`, new Map([[/^added Field 1$/u, WELCOME]]));
    expect(out.values).toMatchObject({ fields: [{}, {}, { name: WELCOME }] });
  });
});
