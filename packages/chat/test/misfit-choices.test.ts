import { describe, expect, it } from "vitest";

import {
  blockedNote,
  choiceOf,
  chosenValues,
  emptyingNote,
  toggleSetValue,
  choicesOf,
  inputKind,
  misfitSentence,
  optionLabel,
  parseTypedValue,
  renameAnswersOf,
  renameConflict,
  renameOptionLabel,
  renameQuestionSentence,
  renameSelectionsOfAnswers,
  restoreAnswer,
  selectionsOfChoices,
  selectOption,
  selectRename,
  typeValue,
  type MisfitSelections,
} from "../src/misfit-choices";

type Confirmation = Parameters<typeof restoreAnswer>[0];
type Misfit = NonNullable<Confirmation["misfits"]>[number];

const archived: Misfit = {
  id: "enum/Todo/status/archived",
  kind: "enum",
  entity: "Todo",
  field: "status",
  value: "archived",
  rows: 3,
  options: [
    { action: "map-value", to: "open", rows: 3 },
    { action: "map-value", to: "done", rows: 3 },
    { action: "delete-rows", rows: 3 },
  ],
  blockedBy: [{ entity: "Comment", field: "todoId", rows: 2 }],
};
const note: Misfit = {
  id: "not-null/Todo/note",
  kind: "not-null",
  entity: "Todo",
  field: "note",
  rows: 1,
  options: [
    { action: "set-value", input: "number", rows: 1 },
    { action: "set-value", value: "n/a", rows: 1 },
  ],
};
const slug: Misfit = {
  id: "unique/Todo/slug",
  kind: "unique",
  entity: "Todo",
  field: "slug",
  rows: 4,
  options: [{ action: "keep-one", keep: "lowest-id", rows: 2 }],
};
const collision: Misfit = {
  id: "retained-collision/Todo/x",
  kind: "retained-collision",
  entity: "Todo",
  field: "x",
  retainedType: "text",
  declaredType: "number",
  rows: 5,
  options: [{ action: "delete-retained-column", rows: 5 }],
};
const removedTable: Misfit = {
  id: "removed-data/Todo/",
  kind: "removed-data",
  entity: "Todo",
  field: "",
  rows: 2,
  options: [{ action: "delete-removed", rows: 2 }],
};
const shared: Misfit = {
  id: "enum/Expense/sharedBy/Ben",
  kind: "enum",
  entity: "Expense",
  field: "sharedBy",
  value: "Ben",
  rows: 2,
  options: [
    { action: "map-value", to: "Ana", rows: 2 },
    { action: "remove-value", rows: 2 },
    { action: "delete-rows", rows: 2 },
  ],
};
const tags: Misfit = {
  id: "not-null/Expense/tags",
  kind: "not-null",
  entity: "Expense",
  field: "tags",
  rows: 3,
  options: [
    { action: "set-value", input: "values", values: ["home", "work"], rows: 3 },
    { action: "delete-rows", rows: 3 },
  ],
};
const removedField: Misfit = {
  id: "removed-data/Todo/note",
  kind: "removed-data",
  entity: "Todo",
  field: "note",
  rows: 1,
  options: [{ action: "delete-removed", rows: 1 }],
};

describe("misfit text", () => {
  it("names entity, field, problem and row count", () => {
    expect(misfitSentence(archived)).toBe(
      "3 `Todo` rows have `status` `archived`, which this revision does not allow",
    );
    expect(misfitSentence({ ...archived, rows: 1 })).toContain("1 `Todo` row has");
    expect(misfitSentence(note)).toBe(
      "1 `Todo` row has no value for `note`, which this revision requires",
    );
    expect(misfitSentence(slug)).toContain("4 `Todo` rows share a `slug` value");
    expect(misfitSentence(collision)).toContain("`text`");
    expect(misfitSentence(collision)).toContain("`number`");
    expect(misfitSentence(removedTable)).toBe(
      "This revision removes `Todo`; removed data is set to be deleted, and its table holds 2 rows",
    );
    expect(misfitSentence(removedField)).toBe(
      "This revision removes `Todo`.`note`; removed data is set to be deleted, and 1 row holds a value",
    );
  });

  it("labels each option with its row count", () => {
    expect(archived.options.map((option) => optionLabel(archived, option))).toEqual([
      "Change to `open` (3 rows)",
      "Change to `done` (3 rows)",
      "Delete these rows (3 rows)",
    ]);
    expect(optionLabel(note, note.options[0]!)).toBe("Set to a number you enter (1 row)");
    expect(optionLabel(note, note.options[1]!)).toBe("Set to `n/a` (1 row)");
    expect(optionLabel(slug, slug.options[0]!)).toBe("Keep one row per value, delete 2");
    expect(optionLabel(collision, collision.options[0]!)).toBe(
      "Delete the retained column `x` (5 rows)",
    );
    expect(optionLabel(removedTable, removedTable.options[0]!)).toBe(
      "Delete the table and its 2 rows",
    );
    expect(optionLabel(removedField, removedField.options[0]!)).toBe(
      "Delete the column and its values (1 row)",
    );
    expect(optionLabel(shared, shared.options[1]!)).toBe("Remove `Ben` from these rows (2 rows)");
    expect(choiceOf(shared, { option: 1, text: "" })).toEqual({ action: "remove-value" });
    expect(selectionsOfChoices([shared], { [shared.id]: { action: "remove-value" } })).toEqual({
      [shared.id]: { option: 1, text: "" },
    });
  });

  it("explains a remove left out of a required set, and says nothing otherwise", () => {
    expect(emptyingNote({ ...shared, emptying: 1 })).toBe(
      "Remove is unavailable: 1 row holds no value that stays, and `sharedBy` is required",
    );
    expect(emptyingNote({ ...shared, emptying: 2 })).toContain("2 rows hold no value that stays");
    expect(emptyingNote(shared)).toBeNull();
  });

  it("sets a required multiple enum to the values the person ticks, in the listed order", () => {
    expect(optionLabel(tags, tags.options[0]!)).toBe("Set to values you choose (3 rows)");
    let selections = selectOption({}, tags, 0);
    expect(inputKind(tags, selections[tags.id])).toBe("values");
    expect(choiceOf(tags, selections[tags.id])).toBeNull();
    selections = toggleSetValue(selections, tags, "work");
    selections = toggleSetValue(selections, tags, "home");
    expect(choiceOf(tags, selections[tags.id])).toEqual({
      action: "set-value",
      value: ["home", "work"],
    });
    expect(chosenValues(selections[tags.id])).toEqual(["home", "work"]);
    selections = toggleSetValue(toggleSetValue(selections, tags, "home"), tags, "work");
    expect(choiceOf(tags, selections[tags.id])).toBeNull();
    expect(
      selectionsOfChoices([tags], { [tags.id]: { action: "set-value", value: ["work"] } }),
    ).toEqual({ [tags.id]: { option: 0, text: '["work"]' } });
    expect(parseTypedValue("values", "[]")).toMatchObject({ ok: false });
    expect(parseTypedValue("values", '"home"')).toMatchObject({ ok: false });
  });

  it("explains a blocked delete and says nothing otherwise", () => {
    expect(blockedNote(archived)).toBe(
      "Delete is unavailable: 2 rows of `Comment` reference these rows through `todoId`",
    );
    expect(blockedNote(slug)).toBeNull();
  });
});

describe("typed values", () => {
  it("validates per kind", () => {
    expect(parseTypedValue("string", "  ")).toMatchObject({ ok: false });
    expect(parseTypedValue("string", "hi")).toEqual({ ok: true, value: "hi" });
    expect(parseTypedValue("number", "")).toMatchObject({ ok: false });
    expect(parseTypedValue("number", "abc")).toMatchObject({ ok: false });
    expect(parseTypedValue("number", "Infinity")).toMatchObject({ ok: false });
    expect(parseTypedValue("number", "-2.5")).toEqual({ ok: true, value: -2.5 });
    expect(parseTypedValue("boolean", "")).toMatchObject({ ok: false });
    expect(parseTypedValue("boolean", "false")).toEqual({ ok: true, value: false });
    expect(parseTypedValue("json", "{")).toMatchObject({ ok: false });
    expect(parseTypedValue("json", "null")).toMatchObject({ ok: false });
    expect(parseTypedValue("json", '{"a":[1]}')).toEqual({ ok: true, value: { a: [1] } });
  });

  it("converts a date to UTC epoch milliseconds and rejects impossible dates", () => {
    expect(parseTypedValue("date", "2024-02-29")).toEqual({
      ok: true,
      value: Date.UTC(2024, 1, 29),
    });
    expect(parseTypedValue("date", "2023-02-29")).toMatchObject({ ok: false });
    expect(parseTypedValue("date", "")).toMatchObject({ ok: false });
  });

  it("refuses a value over the contract's byte limit", () => {
    expect(parseTypedValue("string", "x".repeat(5000))).toMatchObject({ ok: false });
  });
});

describe("choice state", () => {
  const misfits = [archived, note, slug];
  const pick = (selections: MisfitSelections, misfit: Misfit, option: number) =>
    selectOption(selections, misfit, option);

  it("is not ready until every misfit has a valid choice", () => {
    let s: MisfitSelections = {};
    expect(choicesOf(misfits, s)).toBeNull();
    s = pick(s, archived, 1);
    s = pick(s, slug, 0);
    expect(choicesOf(misfits, s)).toBeNull();
    s = pick(s, note, 0);
    expect(choicesOf(misfits, s)).toBeNull(); // the typed number is still empty
    s = typeValue(s, note, "abc");
    expect(choicesOf(misfits, s)).toBeNull();
    s = typeValue(s, note, "7");
    expect(choicesOf(misfits, s)).toEqual({
      "enum/Todo/status/archived": { action: "map-value", to: "done" },
      "not-null/Todo/note": { action: "set-value", value: 7 },
      "unique/Todo/slug": { action: "keep-one" },
    });
  });

  it("carries a fixed value and ignores text typed for another option", () => {
    let s = typeValue(pick({}, note, 0), note, "7");
    s = pick(s, note, 1);
    expect(choiceOf(note, s[note.id])).toEqual({ action: "set-value", value: "n/a" });
    expect(inputKind(note, s[note.id])).toBeNull();
    expect(inputKind(note, pick({}, note, 0)[note.id])).toBe("number");
  });

  it("does not type into a misfit with no pick", () => {
    expect(typeValue({}, note, "7")).toEqual({});
  });

  it("is never ready for a misfit with no options", () => {
    const stuck: Misfit = { ...archived, options: [] };
    expect(choicesOf([stuck], pick({}, stuck, 0))).toBeNull();
  });

  it("maps delete options and the retained column", () => {
    expect(choiceOf(archived, { option: 2, text: "" })).toEqual({ action: "delete-rows" });
    expect(choiceOf(collision, { option: 0, text: "" })).toEqual({
      action: "delete-retained-column",
    });
    expect(choiceOf(removedTable, { option: 0, text: "" })).toEqual({ action: "delete-removed" });
  });
});

describe("a form seeded from earlier choices", () => {
  const due: Misfit = {
    id: "not-null/Todo/due",
    kind: "not-null",
    entity: "Todo",
    field: "due",
    rows: 2,
    options: [
      { action: "set-value", input: "date", rows: 2 },
      { action: "set-value", input: "json", rows: 2 },
    ],
  };
  const misfits = [archived, note, slug, collision, removedTable, due];

  it("picks the option each choice names, and those selections make the same choices", () => {
    const choices = {
      [archived.id]: { action: "map-value" as const, to: "done" },
      [note.id]: { action: "set-value" as const, value: 7 },
      [slug.id]: { action: "keep-one" as const },
      [collision.id]: { action: "delete-retained-column" as const },
      [removedTable.id]: { action: "delete-removed" as const },
      [due.id]: { action: "set-value" as const, value: Date.UTC(2026, 10, 13) },
    };
    const selections = selectionsOfChoices(misfits, choices);
    expect({ ...selections }).toEqual({
      [archived.id]: { option: 1, text: "" },
      [note.id]: { option: 0, text: "7" },
      [slug.id]: { option: 0, text: "" },
      [collision.id]: { option: 0, text: "" },
      [removedTable.id]: { option: 0, text: "" },
      [due.id]: { option: 0, text: "2026-11-13" },
    });
    expect(choicesOf(misfits, selections)).toEqual(choices);
  });

  it("prefers a fixed value over typing the same value, and types only what reads back the same", () => {
    // `note` offers a typed number before the fixed `n/a`; a string never fits the number input.
    expect(
      selectionsOfChoices([note], { [note.id]: { action: "set-value", value: "n/a" } }),
    ).toEqual({ [note.id]: { option: 1, text: "" } });
    // A time that is not UTC midnight is no date the input can show: the JSON input takes it.
    const noon = Date.UTC(2026, 10, 13, 12);
    expect(selectionsOfChoices([due], { [due.id]: { action: "set-value", value: noon } })).toEqual({
      [due.id]: { option: 1, text: String(noon) },
    });
    const object = { a: [1, "b"] };
    const typed = selectionsOfChoices([due], { [due.id]: { action: "set-value", value: object } });
    expect(typed).toEqual({ [due.id]: { option: 1, text: JSON.stringify(object) } });
    expect(choicesOf([due], typed)).toEqual({ [due.id]: { action: "set-value", value: object } });
  });

  it("leaves unpicked a misfit whose choice is no longer offered, and ignores ids it does not list", () => {
    const choices = {
      [archived.id]: { action: "map-value" as const, to: "archived-again" },
      [slug.id]: { action: "delete-rows" as const },
      "enum/Other/x/y": { action: "delete-rows" as const },
    };
    expect({ ...selectionsOfChoices([archived, slug], choices) }).toEqual({});
    // Only a listed misfit's own key is read, never an inherited one.
    const inherited = Object.create({ [archived.id]: { action: "delete-rows" } }) as Record<
      string,
      { action: "delete-rows" }
    >;
    expect({ ...selectionsOfChoices([archived], inherited) }).toEqual({});
  });

  it("seeds rename picks from earlier answers by question id and option", () => {
    const question = {
      id: "rename/field/Todo/title",
      kind: "field" as const,
      entity: "Todo",
      from: "title",
      options: [
        { action: "rename" as const, to: "name" },
        { action: "rename" as const, to: "label" },
        { action: "unrelated" as const },
      ],
    };
    expect({
      ...renameSelectionsOfAnswers([question], {
        [question.id]: { action: "rename", to: "label" },
      }),
    }).toEqual({ [question.id]: 1 });
    expect({
      ...renameSelectionsOfAnswers([question], { [question.id]: { action: "unrelated" } }),
    }).toEqual({ [question.id]: 2 });
    expect({
      ...renameSelectionsOfAnswers([question], {
        [question.id]: { action: "rename", to: "gone" },
        "rename/field/Todo/other": { action: "unrelated" },
      }),
    }).toEqual({});
  });
});

describe("restore answer", () => {
  const base = { assessmentId: "aa2_b3:abc", reasons: ["policy"] };

  it("resubmits the reasons alone when there are no misfits", () => {
    expect(restoreAnswer(base, null)).toEqual({ assessmentId: "aa2_b3:abc", reasons: ["policy"] });
  });

  it("needs choices when there are misfits and carries them", () => {
    const confirmation = { ...base, misfits: [archived] };
    expect(restoreAnswer(confirmation, null)).toBeNull();
    const choices = choicesOf([archived], selectOption({}, archived, 2))!;
    expect(restoreAnswer(confirmation, choices)).toEqual({
      ...base,
      choices: { [archived.id]: { action: "delete-rows" } },
    });
  });
});

describe("rename questions", () => {
  type Question = NonNullable<Confirmation["renameQuestions"]>[number];
  const title: Question = {
    id: "rename/field/Todo/title",
    kind: "field",
    entity: "Todo",
    from: "title",
    options: [
      { action: "rename", to: "name" },
      { action: "rename", to: "label" },
      { action: "unrelated" },
    ],
  };
  const heading: Question = {
    id: "rename/field/Todo/heading",
    kind: "field",
    entity: "Todo",
    from: "heading",
    options: [
      { action: "rename", to: "name" },
      { action: "rename", to: "label" },
      { action: "unrelated" },
    ],
  };
  const todo: Question = {
    id: "rename/entity/Todo",
    kind: "entity",
    from: "Todo",
    options: [{ action: "rename", to: "Task" }],
  };

  it("says what is removed and added, and what each answer does", () => {
    expect(renameQuestionSentence(title)).toBe(
      "Field `Todo.title` is removed, and `name` or `label` are added. Is it a rename?",
    );
    expect(renameQuestionSentence(todo)).toBe(
      "Collection `Todo` is removed, and `Task` is added. Is it a rename?",
    );
    expect(renameOptionLabel(title, title.options[0]!)).toBe("Rename to `name`: its values move");
    expect(renameOptionLabel(title, title.options[2]!)).toBe(
      "Unrelated: `title` is kept, the new field starts empty",
    );
    expect(renameOptionLabel(todo, todo.options[0]!)).toBe(
      "Rename to `Task`: its rows and references move",
    );
  });

  it("is not ready until every question has a pick, nor while two picks take one name", () => {
    const questions = [title, heading];
    let picks = selectRename({}, title, 0);
    expect(renameAnswersOf(questions, picks)).toBeNull();
    picks = selectRename(picks, heading, 0);
    expect(renameConflict(questions, picks)).toBe(
      "`title` and `heading` cannot both be renamed to `name`; choose it for one of them",
    );
    expect(renameAnswersOf(questions, picks)).toBeNull();
    picks = selectRename(picks, heading, 2);
    expect(renameConflict(questions, picks)).toBeNull();
    expect(renameAnswersOf(questions, picks)).toEqual({
      [title.id]: { action: "rename", to: "name" },
      [heading.id]: { action: "unrelated" },
    });
  });

  it("answers rename questions first and alone, then carries the answers taken with the choices", () => {
    const base = { assessmentId: "aa2_b3:abc", reasons: [] };
    const asking = { ...base, renameQuestions: [title] };
    expect(restoreAnswer(asking, null, null)).toBeNull();
    const answers = { [title.id]: { action: "rename" as const, to: "name" } };
    expect(restoreAnswer(asking, null, answers)).toEqual({ ...base, renames: answers });
    const listed = { ...base, misfits: [archived], renames: answers };
    expect(restoreAnswer(listed, null)).toBeNull();
    const choices = choicesOf([archived], selectOption({}, archived, 0))!;
    expect(restoreAnswer(listed, choices)).toEqual({ ...base, choices, renames: answers });
  });
});
