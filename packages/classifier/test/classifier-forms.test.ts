import { describe, expect, it } from "vitest";

import type { ClassifierFormV1, JsonValue } from "@karst/chat/protocol";
import {
  answerCollectionStepV1,
  collectionFieldsFormV1,
  collectionPagesFormV1,
  type CollectionPlanV1,
} from "../src/collection-questions.js";
import {
  answerFitsForm,
  answerKey,
  answerText,
  confirmQuestion,
  classifierFormValuesFit,
  pendingQuestionView,
  pickQuestion,
  placesForm,
  readPlacesAnswer,
  replyOptions,
  type ClassifierInputFormV1,
} from "../src/forms.js";
import { formEditQuestions, QuestionBook, type ClassifierEditDecisions } from "../src/rounds.js";
import { buildClassifierSpanPool } from "../src/spans.js";

const pick: ClassifierFormV1 = {
  kind: "pick",
  options: [
    { key: "archived", label: "Archived" },
    { key: "active", label: "Active" },
  ],
};
const confirm: ClassifierFormV1 = {
  kind: "confirm",
  summary: "the change deletes records",
  approve: "Approve",
  reject: "Reject",
};
const fields: ClassifierFormV1 = {
  kind: "input",
  step: "fields",
  definition: {
    wrapped: false,
    nodes: [
      { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
      { kind: "text", parent: 0, name: "name", required: true, options: [], optionKinds: [] },
      { kind: "array", parent: 0, name: "fields", required: true, options: [], optionKinds: [] },
      { kind: "object", parent: 2, name: "", required: true, options: [], optionKinds: [] },
      { kind: "text", parent: 3, name: "name", required: true, options: [], optionKinds: [] },
      {
        kind: "choice",
        parent: 3,
        name: "kind",
        required: true,
        options: ["text", "date"],
        optionKinds: ["string", "string"],
      },
    ],
  },
  labels: [
    { path: "name", label: "Collection name" },
    { path: "fields", label: "Fields" },
    { path: "fields.*.name", label: "Field" },
    { path: "fields.*.kind", label: "Kind" },
  ],
  optionLabels: [{ path: "fields.*.kind", option: "date", label: "A date" }],
  values: {
    name: "notes",
    fields: [
      { name: "title", kind: "text" },
      { name: "due", kind: "date" },
    ],
  },
};

describe("Classifier question forms", () => {
  it("builds pick and confirm questions", () => {
    expect(
      pickQuestion("Which status?", [{ key: "a", label: "A" }], { slot: 1 }, "a note"),
    ).toEqual({
      question: "Which status?",
      form: { kind: "pick", options: [{ key: "a", label: "A" }] },
      note: "a note",
      state: { slot: 1 },
    });
    expect(confirmQuestion("Approve this change?", "s", {})).toEqual({
      question: "Approve this change?",
      form: { kind: "confirm", summary: "s", approve: "Approve", reject: "Reject" },
      state: {},
    });
  });

  it("takes each form's own answer kind; cancel fits every form", () => {
    expect(answerFitsForm(pick, { option: "active" })).toBe("ok");
    expect(answerFitsForm(pick, { option: "deleted" })).toBe("unknown-option");
    expect(answerFitsForm(pick, { confirm: true })).toBe("wrong-answer-kind");
    expect(answerFitsForm(confirm, { confirm: false })).toBe("ok");
    expect(answerFitsForm(confirm, { option: "approve" })).toBe("wrong-answer-kind");
    expect(answerFitsForm(fields, { value: {} })).toBe("ok");
    expect(answerFitsForm(fields, { option: "a" })).toBe("wrong-answer-kind");
    for (const form of [pick, confirm, fields])
      expect(answerFitsForm(form, { cancel: true })).toBe("ok");
    expect(answerKey(pick, { option: "active" })).toBe("active");
    expect(answerKey(confirm, { confirm: true })).toBe("approve");
    expect(answerKey(confirm, { confirm: false })).toBe("reject");
    expect(answerKey(fields, { value: {} })).toBeUndefined();
  });

  it("records the answer's text as the request", () => {
    expect(answerText(pick, { option: "active" })).toBe("Active");
    expect(answerText(confirm, { confirm: true })).toBe("Approve");
    expect(answerText(confirm, { confirm: false })).toBe("Reject");
    expect(answerText(fields, { value: {} })).toBe("Submitted the form");
    expect(answerText(pick, { cancel: true })).toBe("Cancelled the question");
  });

  it("shows round 1 the question, its kind and its current values with labels", () => {
    expect(pendingQuestionView({ question: "Which status?", form: pick, state: {} })).toEqual({
      question: "Which status?",
      kind: "pick",
      options: ["Archived", "Active"],
    });
    expect(
      pendingQuestionView({ question: "Approve this change?", form: confirm, state: {} }),
    ).toEqual({
      question: "Approve this change?",
      kind: "confirm",
      summary: "the change deletes records",
      options: ["Approve", "Reject"],
    });
    expect(
      pendingQuestionView({
        question: "Fields of the new collection",
        form: fields,
        note: "Pick a kind for due",
        state: {},
      }),
    ).toEqual({
      question: "Fields of the new collection",
      kind: "input",
      note: "Pick a kind for due",
      values: {
        "Collection name": "notes",
        Fields: [
          { Field: "title", Kind: "text" },
          { Field: "due", Kind: "A date" },
        ],
      },
    });
    expect(replyOptions(pick)).toEqual(pick.options);
    expect(replyOptions(confirm)).toEqual([
      { key: "approve", label: "Approve" },
      { key: "reject", label: "Reject" },
    ]);
    expect(replyOptions(fields)).toEqual([
      { key: "edit-form", label: "The message changes values of the form" },
    ]);
  });

  it("builds the places form of a collection's new fields and reads its answer over the switches it offered", () => {
    const options = [
      { key: "p1", label: "the edit form of ContactsPage" },
      { key: "p4", label: "the list of ReportPage" },
    ];
    const form = placesForm(options, ["p4", "p9"]);
    expect(form).toEqual({
      kind: "input",
      step: "places",
      definition: {
        wrapped: false,
        nodes: [
          { kind: "object", parent: -1, name: "", required: true, options: [], optionKinds: [] },
          {
            kind: "multi-choice",
            parent: 0,
            name: "places",
            required: true,
            options: ["p1", "p4"],
            optionKinds: ["string", "string"],
          },
        ],
      },
      labels: [{ path: "places", label: "Places that show the new fields" }],
      optionLabels: [
        { path: "places", option: "p1", label: "the edit form of ContactsPage" },
        { path: "places", option: "p4", label: "the list of ReportPage" },
      ],
      // A switch starts on only for a place the form offers.
      values: { places: ["p4"] },
    });
    // Any number of switches is a value of the form, none included; a key it does not offer is not.
    for (const places of [[], ["p1"], ["p4", "p1"]])
      expect(classifierFormValuesFit(form, { places }), places.join()).toBe(true);
    expect(classifierFormValuesFit(form, { places: ["p2"] })).toBe(false);
    expect(readPlacesAnswer(["p1", "p4"], { places: ["p4", "p1"] })).toEqual({ on: ["p1", "p4"] });
    expect(readPlacesAnswer(["p1", "p4"], { places: [] })).toEqual({ on: [] });
    const issues = [{ path: ["places"], expected: "only the places this form lists" }];
    for (const value of [
      { places: ["p2"] },
      { places: "p1" },
      { targets: ["p1"] },
      ["p1"],
      null,
    ] as JsonValue[])
      expect(readPlacesAnswer(["p1", "p4"], value)).toEqual({ issues });
    // A typed reply is read as naming places, which the controller answers by showing the form again.
    expect(replyOptions(form)).toEqual([
      {
        key: "edit-form",
        label: "The message says which of the listed places show the new fields",
      },
    ]);
    expect(answerText(form, { value: { places: ["p1"] } })).toBe("Submitted the form");
  });
});

// ---------------------------------------------------------------------------------------------
// Chat edits of an open form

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

/**
 * The edit of `values` by `message`, the classifier answering by question label: an option label (a Choice),
 * several (a tie), or yes/no/tie (a Noul). Unlisted Choices keep their first option (unchanged,
 * none, not stated, replace); unlisted Nouls answer no.
 */
function edited(
  form: ClassifierInputFormV1,
  values: JsonValue,
  message: string,
  rules: readonly (readonly [RegExp, string | readonly string[]])[],
) {
  const book = new QuestionBook();
  const edit = formEditQuestions(book, form, values, message, buildClassifierSpanPool(message));
  const rule = (id: string) =>
    rules.find(([label]) => label.test(book.entries.get(id)!.label))?.[1];
  const keyOf = (id: string, label: string) => {
    const found = Object.entries(book.entries.get(id)!.labels).find(
      ([, text]) => text === label,
    )?.[0];
    if (found === undefined)
      throw new Error(`no option ${label} in ${book.entries.get(id)!.label}`);
    return found;
  };
  const decisions: ClassifierEditDecisions = {
    choice(id) {
      const answer = rule(id);
      if (answer === undefined) return { pick: Object.keys(book.entries.get(id)!.labels)[0]! };
      return typeof answer === "string"
        ? { pick: keyOf(id, answer) }
        : { tie: answer.map((label) => keyOf(id, label)) };
    },
    noul(id) {
      return (rule(id) ?? "no") as "yes" | "no" | "tie";
    },
  };
  return {
    labels: [...book.entries.values()].map((entry) => entry.label),
    ...edit.apply(decisions),
  };
}

describe("chat edits of an open form", () => {
  it("adds a row with its kind, removes a row and renames one, from the request's phrases", () => {
    const result = edited(
      FIELDS,
      FIELDS.values,
      "add a priority field as a list of values, remove title, rename status to state",
      [
        [/^added Field 1$/u, "priority"],
        [/^added Field 1 kind$/u, "list of values"],
        [/^remove Field title$/u, "yes"],
        [/^Field name of Field "status"$/u, "state"],
      ],
    );
    expect(result).toMatchObject({
      changed: true,
      undecided: [],
      skipped: [],
      values: {
        name: "tasks",
        fields: [
          { name: "state", kind: "enum", values: [] },
          { name: "priority", kind: "enum" },
        ],
      },
    });
    expect(result.labels).toEqual(
      expect.arrayContaining([
        "Collection name",
        "remove Field title",
        'Kind of Field "title"',
        "added Field 2",
      ]),
    );
  });

  it("moves a titled collection's title switch from one row to another", () => {
    const plan: CollectionPlanV1 = {
      ...PLAN,
      titled: true,
      title: "title",
      fields: [
        { name: "title", kind: "text" },
        { name: "email", kind: "text" },
      ],
    };
    const form = collectionFieldsFormV1(plan, []);
    const result = edited(form, form.values, "make email the title", [
      [/^Record title \(at most one field; not a link\) of Field "email"$/u, "yes"],
      [/^Record title \(at most one field; not a link\) of Field "title"$/u, "no"],
    ]);
    expect(result).toMatchObject({
      changed: true,
      undecided: [],
      values: {
        fields: [
          { name: "title", title: false },
          { name: "email", title: true },
        ],
      },
    });
    expect(answerCollectionStepV1(plan, "fields", [], result.values)).toMatchObject({
      plan: { title: "email" },
    });
  });

  it("changes a kind and takes list values from the comma-separated parts, replacing or extending a list", () => {
    const message = "status: to do, in progress, done; and the title is a date";
    const values: JsonValue = {
      name: "tasks",
      fields: [
        { name: "title", kind: "text" },
        { name: "status", kind: "enum", values: ["open"] },
      ],
    };
    const rules = [
      [/^Kind of Field "title"$/u, "date"],
      [/^Values \(for a list of values\) of Field "status": (?:to do|in progress|done)$/u, "yes"],
    ] as const;
    const replaced = edited(FIELDS, values, message, rules);
    expect(replaced.labels).toContain('Values (for a list of values) of Field "status": status');
    expect(replaced).toMatchObject({
      undecided: [],
      values: {
        fields: [
          { name: "title", kind: "date" },
          { name: "status", kind: "enum", values: ["to do", "in progress", "done"] },
        ],
      },
    });
    const added = edited(FIELDS, values, message, [
      ...rules,
      [/of Field "status": replace or add$/u, "add"],
    ]);
    expect(added.values).toMatchObject({
      fields: [{}, { values: ["open", "to do", "in progress", "done"] }],
    });
    // Without a comma the message offers no candidate values.
    expect(
      edited(FIELDS, values, "the title is a date", []).labels.some((label) =>
        label.startsWith("Values"),
      ),
    ).toBe(false);
  });

  it("leaves a tie and an unstated kind of an added row undecided, applying the rest", () => {
    const result = edited(FIELDS, FIELDS.values, "add priority and make title a date", [
      [/^Kind of Field "title"$/u, ["date", "number"]],
      [/^added Field 1$/u, "priority"],
    ]);
    expect(result.undecided).toEqual([
      'Kind of Field "title" (date or number)',
      'Kind of Field "priority"',
    ]);
    expect(result.values).toEqual({
      name: "tasks",
      fields: [
        { name: "title", kind: "text" },
        { name: "status", kind: "enum", values: [] },
        { name: "priority" },
      ],
    });
    expect(edited(FIELDS, FIELDS.values, "nothing here", [])).toMatchObject({
      changed: false,
      undecided: [],
    });
  });

  it("takes the plan's typed list as the values of the list field the classifier names", () => {
    const result = edited(FIELDS, FIELDS.values, "to do, in progress, done", [
      [/^Values \(for a list of values\) of Field "status": (?:to do|in progress|done)$/u, "yes"],
    ]);
    // Every row's list is asked about; the classifier places the values on status.
    expect(result.labels).toEqual(
      expect.arrayContaining([
        'Values (for a list of values) of Field "title": to do',
        'Values (for a list of values) of Field "status": done',
      ]),
    );
    expect(result).toMatchObject({
      undecided: [],
      skipped: [],
      values: {
        fields: [
          { name: "title", kind: "text" },
          { name: "status", values: ["to do", "in progress", "done"] },
        ],
      },
    });
    expect(result.values).toEqual({
      name: "tasks",
      fields: [
        { name: "title", kind: "text" },
        { name: "status", kind: "enum", values: ["to do", "in progress", "done"] },
      ],
    });
  });

  it("de-duplicates repeated parts and says when the candidate cap cuts values off", () => {
    const repeated = edited(
      FIELDS,
      FIELDS.values,
      "low, medium, high and severity with low, high",
      [],
    );
    expect(
      repeated.labels.filter((label) =>
        label.startsWith('Values (for a list of values) of Field "status"'),
      ),
    ).toEqual([
      'Values (for a list of values) of Field "status": low',
      'Values (for a list of values) of Field "status": medium',
      'Values (for a list of values) of Field "status": high and severity with low',
      'Values (for a list of values) of Field "status": high',
    ]);
    const many = Array.from({ length: 17 }, (_, at) => `v${at}`).join(", ");
    expect(edited(FIELDS, FIELDS.values, many, []).skipped).toEqual([
      "list values after the first 16 parts of the message",
    ]);
  });

  it("names what no question covers, and an added row whose name a kept row has; a removed row's name may be reused", () => {
    const uncovered = edited(
      FIELDS,
      FIELDS.values,
      "add a priority field and add urgent to status",
      [
        [/^added Field 1$/u, "priority"],
        [/^added Field 1 kind$/u, "text"],
        [/^leftover$/u, "yes"],
      ],
    );
    expect(uncovered).toMatchObject({
      skipped: ["a part of the message these edits do not cover"],
      undecided: [],
    });
    expect(uncovered.values).toMatchObject({
      fields: [{}, {}, { name: "priority", kind: "text" }],
    });
    const replaced = edited(
      FIELDS,
      FIELDS.values,
      "replace the status field with a new status list, and add a title",
      [
        [/^remove Field status$/u, "yes"],
        [/^added Field 1$/u, "status"],
        [/^added Field 1 kind$/u, "list of values"],
        [/^added Field 2$/u, "title"],
      ],
    );
    expect(replaced.values).toEqual({
      name: "tasks",
      fields: [
        { name: "title", kind: "text" },
        { name: "status", kind: "enum" },
      ],
    });
    expect(replaced.undecided).toEqual([
      'a new Field "title": the form already has one of that name',
    ]);
  });

  it("sets page choices from their option labels", () => {
    const pages = collectionPagesFormV1({ ...PLAN, fieldsDone: true });
    const result = edited(pages, pages.values, "both pages, as cards, with status as the title", [
      [/^Page$/u, "Both"],
      [/^List page shows the records as$/u, "Cards"],
      [/^Title field \(list page\)$/u, "status"],
    ]);
    expect(result).toMatchObject({
      changed: true,
      undecided: [],
      values: {
        page: "both",
        presentation: "cards",
        sort: "ascending",
        title: "status",
        detail: "status",
      },
    });
  });

  it("checks sent values only for the form's shape; they may be incomplete", () => {
    expect(classifierFormValuesFit(FIELDS, {})).toBe(true);
    expect(
      classifierFormValuesFit(FIELDS, {
        name: "",
        fields: [{ name: "x" }, {}, { values: ["a", ""] }],
      }),
    ).toBe(true);
    expect(classifierFormValuesFit(FIELDS, { name: "tasks", extra: 1 })).toBe(false);
    expect(classifierFormValuesFit(FIELDS, { fields: [{ kind: "nope" }] })).toBe(false);
    expect(classifierFormValuesFit(FIELDS, { fields: { name: "x" } })).toBe(false);
    expect(classifierFormValuesFit(FIELDS, { name: null })).toBe(false);
    expect(classifierFormValuesFit(FIELDS, [])).toBe(false);
  });
});
