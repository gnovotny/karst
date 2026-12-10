/**
 * A new collection's questions: name
 * normalization, the phrases classifier reads, the order the plan is settled in, its forms and their check,
 * and the two fill sets of a settled plan.
 */
import { describe, expect, it } from "vitest";
import { ownHelmClassifierPendingV2, type ClassifierFormV1 } from "@karst/chat/protocol";

import { buildClassifierSpanPool } from "../src/spans.js";
import { decideNoul, CLASSIFIER_TIE_RULE, QuestionBook } from "../src/rounds.js";
import {
  answerCollectionRowsV1,
  answerCollectionStepV1,
  askCollectionAddV1,
  askCollectionLayoutV1,
  askCollectionV1,
  collectionDefaultValuesV1,
  collectionFieldAddListV1,
  collectionFieldKeyV1,
  collectionFieldsFormV1,
  collectionFillsV1,
  collectionKeyV1,
  collectionKindOptionsV1,
  collectionPagesFormV1,
  collectionPhrasesV1,
  collectionReviewV1,
  collectionRowsFormV1,
  interpretCollectionAddV1,
  interpretCollectionLayoutV1,
  interpretCollectionV1,
  nextCollectionStepV1,
  ownCollectionPlanV1,
  type CollectionPlanV1,
} from "../src/collection-questions.js";
import type { ClassifierConstruction } from "../src/construction-pool.js";

describe("a request that names no fields", () => {
  /** The plan read from `message` with these probabilities of yes by field or pool name, and the name pick by phrase. */
  const planOf = (message: string, yes: Record<string, number>, named?: string) => {
    const book = new QuestionBook();
    const phrases = collectionPhrasesV1(buildClassifierSpanPool(message).spans, message);
    const asked = askCollectionV1(
      book,
      { id: "c0", name: "Collection" } as ClassifierConstruction,
      phrases,
      [],
    );
    const member = new Map([
      ...asked.phrases.map((row) => [row.member, yes[row.key] ?? 0.02] as const),
      ...asked.pool.map((row) => [row.member, yes[row.field.name] ?? 0.02] as const),
    ]);
    const name = named === undefined ? "none" : `n${phrases.findIndex((row) => row.key === named)}`;
    const picks = new Map<string, string>([
      [asked.name, name],
      [asked.page!, "none"],
      [asked.presentation!, "table"],
      [asked.sort!, "false"],
    ]);
    const read = interpretCollectionV1(
      asked,
      {
        choice: (id) => ({ pick: picks.get(id) ?? "text" }),
        noul: (id) => decideNoul(member.get(id)!, CLASSIFIER_TIE_RULE),
        yes: (id) => member.get(id),
        decide: (p) => decideNoul(p, CLASSIFIER_TIE_RULE),
      },
      [],
      255,
      message,
    );
    if (!("plan" in read)) throw new Error(read.unanswered);
    return { asked, book, plan: read.plan };
  };

  it("asks what the collection stores, and per pool field the request does not name whether it is typical", () => {
    const { asked, book } = planOf("a contacts app with notes", {});
    expect(book.entries.get(asked.name)!.question.instructions).toMatch(
      /which phrase of the request names the kind of record the collection stores/u,
    );
    expect(asked.pool.map((row) => row.field.name)).toEqual([
      "description",
      "status",
      "category",
      "priority",
      "date",
      "dueDate",
      "done",
      "quantity",
      "price",
      "rating",
      "url",
      "email",
      "phone",
      "tags",
    ]);
  });

  it("opens the fields form with title and the typical pool fields, or title and description when none is typical", () => {
    // A tied pool field is left out, as an unsure field is.
    expect(
      planOf("a simple recipe app", { notes: 0.9, rating: 0.8, category: 0.5 }).plan.fields,
    ).toEqual([
      { name: "title", kind: "text" },
      { name: "notes", kind: "text" },
      { name: "rating", kind: "number" },
    ]);
    expect(planOf("a simple recipe app", { status: 0.9 }).plan.fields).toEqual([
      { name: "title", kind: "text" },
      { name: "status", kind: "enum", values: ["to do", "in progress", "done"] },
    ]);
    expect(planOf("a simple recipe app", {}).plan.fields).toEqual([
      { name: "title", kind: "text" },
      { name: "description", kind: "text" },
    ]);
    // Fields the request names are the only ones.
    expect(
      planOf("a contacts app with name and email", { name: 0.9, email: 0.9, notes: 0.9 }).plan
        .fields,
    ).toEqual([
      { name: "name", kind: "text" },
      { name: "email", kind: "text" },
    ]);
  });

  it("prefills the name only with the classifier's pick", () => {
    const unnamed = planOf("a simple recipe app", {}).plan;
    expect(unnamed.suggestions).toEqual([]);
    expect(collectionFieldsFormV1(unnamed, []).values).toMatchObject({ name: "" });
    const named = planOf("a simple recipe app", {}, "recipe").plan;
    expect(collectionFieldsFormV1(named, []).values).toMatchObject({ name: "recipe" });
  });
});

describe("collectionKeyV1", () => {
  it.each([
    ["my notes", "myNotes"],
    ["URL list", "urlList"],
    ["Reading-List", "readingList"],
    ["  due   date ", "dueDate"],
    ["task2", "task2"],
    ["notes", "notes"],
    ["_rev", "rev"],
    // A typed key is kept, inner capitals included.
    ["myNotes", "myNotes"],
    ["  dueDate ", "dueDate"],
    ["urlList2", "urlList2"],
  ])("normalizes %j to %s", (text, key) => {
    expect(collectionKeyV1(text)).toBe(key);
  });

  // A non-ASCII letter is a word character for the split but not an identifier character.
  it.each(["", "   ", "2 notes", "!!!", "Café orders"])("refuses %j", (text) => {
    expect(collectionKeyV1(text)).toBeUndefined();
  });

  it("keeps id out of field names only", () => {
    expect(collectionKeyV1("ID")).toBe("id");
    expect(collectionFieldKeyV1("ID")).toBeUndefined();
    expect(collectionFieldKeyV1("due date")).toBe("dueDate");
  });
});

describe("phrases", () => {
  it("normalizes request phrases of up to three words, distinct and without id", () => {
    const message = "a reading tracker with title, author name, id and a finished flag please";
    const phrases = collectionPhrasesV1(buildClassifierSpanPool(message).spans, message);
    expect(phrases.map((row) => row.key)).toEqual(
      expect.arrayContaining(["reading", "title", "authorName", "finishedFlag"]),
    );
    expect(phrases.some((row) => row.key === "id")).toBe(false);
    expect(phrases.every((row) => row.phrase.split(" ").length <= 3)).toBe(true);
    expect(new Set(phrases.map((row) => row.key)).size).toBe(phrases.length);
    // In request order, so fields keep it; the cap keeps the shortest phrases.
    const keys = phrases.map((row) => row.key);
    expect(keys.indexOf("title")).toBeLessThan(keys.indexOf("authorName"));
    expect(keys.indexOf("authorName")).toBeLessThan(keys.indexOf("finished"));
    expect(
      collectionPhrasesV1(buildClassifierSpanPool(message).spans, message, 2).map((row) => row.key),
    ).toEqual(["reading", "tracker"]);
  });

  it("reads overlapping yes phrases of a new collection as one field, named by the surer answer", () => {
    const message = "a contacts collection with a phone number and a home phone and a work phone";
    const book = new QuestionBook();
    const asked = askCollectionV1(
      book,
      { id: "c0", name: "Collection" } as ClassifierConstruction,
      collectionPhrasesV1(buildClassifierSpanPool(message).spans, message),
      [],
    );
    const yes: Record<string, number> = {
      phone: 0.9,
      phoneNumber: 0.7,
      homePhone: 0.8,
      workPhone: 0.8,
    };
    const member = new Map(asked.phrases.map((row) => [row.member, yes[row.key] ?? 0]));
    const picks = new Map<string, string>([
      [asked.name, "none"],
      [asked.page!, "none"],
      [asked.presentation!, "table"],
      [asked.sort!, "false"],
    ]);
    const read = interpretCollectionV1(
      asked,
      {
        choice: (id) => ({ pick: picks.get(id) ?? "text" }),
        noul: (id) => (member.get(id)! > 0.5 ? "yes" : "no"),
        yes: (id) => member.get(id),
        decide: (yes) => (yes > 0.5 ? "yes" : "no"),
      },
      [],
      255,
      message,
    );
    if (!("plan" in read)) throw new Error(read.unanswered);
    // "phone" is a part of three names here, so it names none of them, though the classifier is surest of it.
    expect(read.plan.fields).toEqual([
      { name: "phoneNumber", kind: "text" },
      { name: "homePhone", kind: "text" },
      { name: "workPhone", kind: "text" },
    ]);
  });

  it("reads unsure overlapping phrases as one field when their probabilities together say yes", () => {
    const fields = (message: string, yes: Record<string, number>) => {
      const book = new QuestionBook();
      const asked = askCollectionV1(
        book,
        { id: "c0", name: "Collection" } as ClassifierConstruction,
        collectionPhrasesV1(buildClassifierSpanPool(message).spans, message),
        [],
      );
      const member = new Map(asked.phrases.map((row) => [row.member, yes[row.key] ?? 0.02]));
      const picks = new Map<string, string>([
        [asked.name, "none"],
        [asked.page!, "none"],
        [asked.presentation!, "table"],
        [asked.sort!, "false"],
      ]);
      const read = interpretCollectionV1(
        asked,
        {
          choice: (id) => ({ pick: picks.get(id) ?? "text" }),
          noul: (id) => decideNoul(member.get(id)!, CLASSIFIER_TIE_RULE),
          yes: (id) => member.get(id),
          decide: (p) => decideNoul(p, CLASSIFIER_TIE_RULE),
        },
        [],
        255,
        message,
      );
      if (!("plan" in read)) throw new Error(read.unanswered);
      return read.plan.fields.map((field) => field.name);
    };
    const live =
      "a contacts collection with a phone number, a birthday date and a newsletter checkbox";
    // The live answers on tags: both newsletter names unsure, one field together, named by the surer.
    expect(
      fields(live, {
        phone: 0.86,
        phoneNumber: 0.7,
        birthday: 0.8,
        birthdayDate: 0.68,
        newsletter: 0.43,
        newsletterCheckbox: 0.45,
      }),
    ).toEqual(["phone", "birthday", "newsletterCheckbox"]);
    // One unsure name alone is still left out.
    expect(fields(live, { phone: 0.86, birthday: 0.8, newsletter: 0.45 })).toEqual([
      "phone",
      "birthday",
    ]);
    // An unsure phrase around a yes phrase is no candidate: another name of that field, or several fields' words.
    expect(
      fields("a contacts collection with phone and email", {
        phone: 0.9,
        email: 0.9,
        phoneAndEmail: 0.45,
      }),
    ).toEqual(["phone", "email"]);
    expect(
      fields(live, {
        phone: 0.86,
        phoneNumber: 0.45,
        number: 0.44,
        birthday: 0.8,
        birthdayDate: 0.55,
        date: 0.45,
      }),
    ).toEqual(["phone", "birthday"]);
    expect(
      fields("a notes collection with a field called notes", {
        notes: 0.9,
        calledNotes: 0.45,
        fieldCalledNotes: 0.45,
      }),
    ).toEqual(["notes"]);
  });

  it("reads the collection a link targets as that target, not as a second link field", () => {
    const rowsOf = (message: string, yes: Record<string, number>) => {
      const book = new QuestionBook();
      const asked = askCollectionAddV1(
        book,
        "col0",
        "customers",
        collectionPhrasesV1(buildClassifierSpanPool(message).spans, message),
        ["customers", "name"],
        ["tags"],
        [],
      );
      const member = new Map(asked.phrases.map((row) => [row.member, yes[row.key] ?? 0.02]));
      const kinds = new Set(asked.phrases.map((row) => row.kind));
      const read = interpretCollectionAddV1(
        asked,
        {
          choice: (id) => ({ pick: kinds.has(id) ? "l0" : "missing" }),
          noul: (id) => decideNoul(member.get(id) ?? 0.02, CLASSIFIER_TIE_RULE),
          yes: (id) => member.get(id),
          decide: (p) => decideNoul(p, CLASSIFIER_TIE_RULE),
        },
        ["tags"],
        255,
        message,
      );
      if (!("prefill" in read)) throw new Error(read.unanswered);
      return read.prefill.rows.map((row) => [row.name, row.kind]);
    };
    // The live answers: tag .90 and tags .61, both links to tags.
    expect(
      rowsOf("add a tag field to customers that links to tags", { tag: 0.9, tags: 0.61 }),
    ).toEqual([["tag", "link:tags"]]);
    // A link field named as its target, with no other, is the field.
    expect(rowsOf("add a tags field to customers that links to tags", { tags: 0.9 })).toEqual([
      ["tags", "link:tags"],
    ]);
  });

  it("offers a request's numbers and dates as typed as default values", () => {
    expect(
      collectionDefaultValuesV1(
        buildClassifierSpanPool("add priority, 3 by default, or 1,000 or -2.5 from 2026-01-31"),
      ),
    ).toEqual(["2026-01-31", "3", "1,000", "-2.5"]);
  });

  it("offers links only to accepted collections and never for a name ending in Id", () => {
    expect(collectionKindOptionsV1("owner", ["people"], 254).map((row) => row.kind)).toEqual([
      "text",
      "number",
      "boolean",
      "date",
      "enum",
      "link:people",
    ]);
    expect(
      collectionKindOptionsV1("ownerId", ["people"], 254).map((row) => row.kind),
    ).not.toContain("link:people");
  });
});

const empty: CollectionPlanV1 = {
  suggestions: ["notes", "title"],
  fields: [],
  fieldsDone: false,
  layoutAsked: false,
  pagesDone: false,
};
const STARTER = {
  name: "CRUD",
  description: "A new collection with its pages.",
  collection: "collection",
  fields: "fields",
  fieldParams: [{ name: "titleField", doc: "The field shown as each record's title." }],
  params: {},
};
/** The plan with a form's answer; throws on issues. */
const answered = (
  plan: CollectionPlanV1,
  step: "fields" | "pages",
  value: unknown,
  existing: readonly string[] = [],
) => {
  const next = answerCollectionStepV1(plan, step, existing, value as never);
  if (!("plan" in next)) throw new Error(JSON.stringify(next.issues));
  return next.plan;
};
const issuesOf = (
  plan: CollectionPlanV1,
  step: "fields" | "pages",
  value: unknown,
  existing: readonly string[] = [],
) => {
  const next = answerCollectionStepV1(plan, step, existing, value as never);
  return "issues" in next ? next.issues : [];
};
/** A form as the record carries it: the strict decoder admits it. */
const decoded = (form: ClassifierFormV1) =>
  ownHelmClassifierPendingV2({ question: "q", form, state: null }).form;

describe("the plan", () => {
  it("is settled by the fields form, the classifier's layout, the pages form, then the review", () => {
    const steps: string[] = [];
    let plan: CollectionPlanV1 = { ...empty, fields: [{ name: "status", kind: "enum" }] };
    for (;;) {
      const step = nextCollectionStepV1(plan);
      steps.push(step.kind);
      if (step.kind === "review") break;
      if (step.kind === "layout") plan = { ...plan, layoutAsked: true };
      else if (step.kind === "fields")
        plan = answered(plan, "fields", {
          name: "My Notes",
          fields: [{ name: "status", kind: "enum", values: ["open", "done"] }],
        });
      else
        plan = answered(plan, "pages", {
          page: "both",
          presentation: "cards",
          sort: "descending",
          title: "status",
          detail: "status",
        });
    }
    expect(steps).toEqual(["fields", "layout", "pages", "review"]);
    expect(plan).toMatchObject({
      name: "myNotes",
      fields: [{ name: "status", kind: "enum", values: ["open", "done"] }],
      page: "both",
      presentation: "cards",
      sortDescending: true,
      titleField: "status",
      detailField: "status",
    });
  });

  it("skips the layout and the pages form of a blueprint without field parameters", () => {
    const fielded = {
      ...empty,
      name: "contacts",
      fields: [{ name: "name", kind: "text" }],
      fieldsDone: true,
    };
    expect(
      nextCollectionStepV1({ ...fielded, blueprint: { ...STARTER, fieldParams: [] } }).kind,
    ).toBe("review");
    expect(nextCollectionStepV1({ ...fielded, blueprint: STARTER }).kind).toBe("layout");
    expect(nextCollectionStepV1({ ...fielded, blueprint: STARTER, layoutAsked: true }).kind).toBe(
      "pages",
    );
  });

  it("skips a blueprint's pages form when the layout settled every field parameter", () => {
    const fielded = {
      ...empty,
      name: "recipes",
      fields: [
        { name: "title", kind: "text" },
        { name: "notes", kind: "text" },
      ],
      fieldsDone: true,
      blueprint: STARTER,
    };
    expect(
      nextCollectionStepV1({ ...fielded, layoutAsked: true, fieldParams: { titleField: "title" } })
        .kind,
    ).toBe("review");
    expect(
      nextCollectionStepV1({ ...fielded, layoutAsked: true, fieldParams: { titleField: "gone" } })
        .kind,
    ).toBe("pages");
    // A field parameter only one field fits takes it, whatever the classifier said.
    const book = new QuestionBook();
    const single = { ...fielded, fields: [{ name: "title", kind: "text" }] };
    const asked = askCollectionLayoutV1(book, "c0", single);
    const read = interpretCollectionLayoutV1(
      asked,
      {
        choice: () => ({ pick: "missing" }),
        noul: () => undefined,
        yes: () => undefined,
        decide: () => "no",
      },
      single,
    );
    if (!("plan" in read)) throw new Error(read.unanswered);
    expect(read.plan.fieldParams).toEqual({ titleField: "title" });
    expect(nextCollectionStepV1(read.plan).kind).toBe("review");
  });

  it("asks the fields form again with a note for a name the save refused", () => {
    expect(
      nextCollectionStepV1({
        ...empty,
        taken: "notes",
        fieldsDone: false,
        layoutAsked: true,
        pagesDone: true,
      }),
    ).toEqual({ kind: "fields", note: "notes already exists; choose another name." });
  });
});

describe("the forms", () => {
  it("prefills the fields form with the name guess, the rows and their kinds, a list field's values as rows", () => {
    const form = collectionFieldsFormV1(
      {
        ...empty,
        taken: "notes",
        fields: [
          { name: "title", kind: "text" },
          { name: "status", kind: "enum" },
          { name: "owner" },
        ],
      },
      ["people"],
    );
    expect(decoded(form)).toEqual(form);
    expect(form.values).toEqual({
      name: "title",
      fields: [
        { name: "title", kind: "text" },
        { name: "status", kind: "enum", values: [] },
        { name: "owner" },
      ],
    });
    expect(
      form.definition.nodes.map(
        (node) => `${node.parent}:${node.name}:${node.kind}:${String(node.required)}`,
      ),
    ).toEqual([
      "-1::object:true",
      "0:name:text:true",
      "0:fields:array:true",
      "2::object:true",
      "3:name:text:true",
      "3:kind:choice:true",
      "3:values:array:false",
      "6::text:true",
    ]);
    expect(form.definition.nodes[5]!.options).toEqual([
      "text",
      "number",
      "boolean",
      "date",
      "enum",
      "link:people",
    ]);
    expect(form.optionLabels).toContainEqual({
      path: "fields.*.kind",
      option: "link:people",
      label: "link to people",
    });
  });

  it("offers the plan's fields in the pages form, prefilled with the classifier's guesses; a blueprint's form asks its field parameters", () => {
    const plan = {
      ...empty,
      name: "notes",
      fieldsDone: true,
      layoutAsked: true,
      fields: [
        { name: "title", kind: "text" },
        { name: "due", kind: "date" },
      ],
      page: "collection" as const,
      presentation: "table" as const,
      sortDescending: false,
      titleField: "title",
      detailField: "gone",
    };
    const form = collectionPagesFormV1(plan);
    expect(decoded(form)).toEqual(form);
    expect(form.values).toEqual({
      page: "collection",
      presentation: "table",
      sort: "ascending",
      title: "title",
    });
    expect(
      form.definition.nodes
        .filter((node) => node.name === "title" || node.name === "detail")
        .map((node) => [node.options, node.required]),
    ).toEqual([
      [["title", "due"], false],
      [["title", "due"], false],
    ]);
    const starter = collectionPagesFormV1({
      ...plan,
      blueprint: STARTER,
      fieldParams: { titleField: "due" },
    });
    expect(starter.values).toEqual({ titleField: "due" });
    expect(starter.definition.nodes.slice(1)).toEqual([
      expect.objectContaining({
        kind: "choice",
        name: "titleField",
        required: true,
        options: ["title", "due"],
      }),
    ]);
    expect(starter.labels).toEqual([
      { path: "titleField", label: "titleField: The field shown as each record's title." },
    ]);
  });
});

describe("the check", () => {
  it("normalizes the collection and field names", () => {
    expect(
      answered(empty, "fields", {
        name: " My Notes ",
        fields: [
          { name: "due date", kind: "date" },
          { name: "Status", kind: "enum", values: [" open ", "done"] },
        ],
      }),
    ).toMatchObject({
      name: "myNotes",
      fieldsDone: true,
      fields: [
        { name: "dueDate", kind: "date" },
        { name: "status", kind: "enum", values: ["open", "done"] },
      ],
    });
  });

  it("returns issues at array paths: unusable, taken and repeated names, missing values, a link for a name ending in Id", () => {
    expect(issuesOf(empty, "fields", { name: "2 notes", fields: [] })).toEqual([
      {
        path: ["name"],
        expected: "a name of letters and digits that starts with a letter, such as myNotes",
      },
      { path: ["fields"], expected: "at least one field" },
    ]);
    expect(
      issuesOf(empty, "fields", { name: "Projects", fields: [{ name: "title", kind: "text" }] }, [
        "projects",
      ]),
    ).toEqual([{ path: ["name"], expected: "a new name: projects already exists" }]);
    expect(
      issuesOf({ ...empty, taken: "notes" }, "fields", {
        name: "notes",
        fields: [{ name: "title", kind: "text" }],
      }),
    ).toEqual([{ path: ["name"], expected: "a new name: notes already exists" }]);
    expect(
      issuesOf(
        empty,
        "fields",
        {
          name: "notes",
          fields: [
            { name: "id", kind: "text" },
            { name: "title", kind: "text" },
            { name: "Title", kind: "number" },
            { name: "owner id", kind: "link:people" },
            { name: "owner", kind: "link:people" },
            { name: "status", kind: "enum" },
            { name: "phase", kind: "enum", values: ["a", " ", "a"] },
            { name: "size", kind: "huge" },
          ],
        },
        ["people"],
      ),
    ).toEqual([
      {
        path: ["fields", 0, "name"],
        expected: "a field name of letters and digits that starts with a letter, other than id",
      },
      {
        path: ["fields", 2, "name"],
        expected: "a name no other field has: title is already a field",
      },
      {
        path: ["fields", 3, "name"],
        expected: "a name other than ownerId: the link field owner stores its record there",
      },
      {
        path: ["fields", 3, "kind"],
        expected: "a kind other than a link: a field name ending in Id cannot link",
      },
      { path: ["fields", 5, "values"], expected: "at least one value for a list of values" },
      { path: ["fields", 6, "values", 1], expected: "a value" },
      {
        path: ["fields", 6, "values", 2],
        expected: "a value that is not repeated: a is listed twice",
      },
      { path: ["fields", 7, "kind"], expected: "one of the offered kinds" },
    ]);
    // Values apply only to a list field: elsewhere they are dropped, not checked.
    expect(
      answered(empty, "fields", {
        name: "notes",
        fields: [{ name: "title", kind: "text", values: ["x", "x"] }],
      }).fields,
    ).toEqual([{ name: "title", kind: "text" }]);
  });

  it("reports a repeated field name even when its first row has a bad kind", () => {
    expect(
      issuesOf(empty, "fields", {
        name: "notes",
        fields: [
          { name: "title", kind: "huge" },
          { name: "Title", kind: "text" },
        ],
      }),
    ).toEqual([
      { path: ["fields", 0, "kind"], expected: "one of the offered kinds" },
      {
        path: ["fields", 1, "name"],
        expected: "a name no other field has: title is already a field",
      },
    ]);
  });

  it("refuses a field named like a link field's generated Id field, wherever the link row is", () => {
    const issues = (rows: unknown[]) =>
      issuesOf(empty, "fields", { name: "notes", fields: rows }, ["people"]);
    expect(
      issues([
        { name: "owner", kind: "link:people" },
        { name: "ownerId", kind: "text" },
      ]),
    ).toEqual([
      {
        path: ["fields", 1, "name"],
        expected: "a name other than ownerId: the link field owner stores its record there",
      },
    ]);
    expect(
      issues([
        { name: "ownerId", kind: "number" },
        { name: "owner", kind: "link:people" },
      ]),
    ).toEqual([
      {
        path: ["fields", 0, "name"],
        expected: "a name other than ownerId: the link field owner stores its record there",
      },
    ]);
    // Without a link field the name is free.
    expect(
      issues([
        { name: "owner", kind: "text" },
        { name: "ownerId", kind: "text" },
      ]),
    ).toEqual([]);
  });

  it("bounds the issues to what the wire decoder holds: at most 256, each expected at most 1024 characters", () => {
    const rows = Array.from({ length: 300 }, () => ({ name: "a b", kind: "huge" }));
    const issues = issuesOf(empty, "fields", { name: "notes", fields: rows });
    expect(issues).toHaveLength(256);
    const long = "x".repeat(2000);
    const clipped = issuesOf(empty, "fields", {
      name: "notes",
      fields: [{ name: "t", kind: "enum", values: [long, long] }],
    });
    expect(clipped).toHaveLength(1);
    expect(clipped[0]!.path).toEqual(["fields", 0, "values", 1]);
    expect(clipped[0]!.expected).toHaveLength(1024);
    expect(clipped[0]!.expected.endsWith("…")).toBe(true);
  });

  it("lets a blueprint borrow an existing collection, but not a name its save refused", () => {
    const starter = { ...empty, blueprint: STARTER };
    expect(
      answered(starter, "fields", { name: "people", fields: [{ name: "name", kind: "text" }] }, [
        "people",
      ]),
    ).toMatchObject({ name: "people" });
    expect(
      issuesOf(
        { ...starter, taken: "people" },
        "fields",
        { name: "people", fields: [{ name: "name", kind: "text" }] },
        ["people"],
      ),
    ).toEqual([{ path: ["name"], expected: "a new name: people already exists" }]);
  });

  it("requires the list page's choices only for a list page", () => {
    const plan = {
      ...empty,
      name: "notes",
      fieldsDone: true,
      layoutAsked: true,
      fields: [{ name: "title", kind: "text" }],
      presentation: "table" as const,
      titleField: "title",
    };
    expect(
      issuesOf(plan, "pages", { page: "both", title: "gone" }).map((issue) => issue.path),
    ).toEqual([["presentation"], ["sort"], ["title"], ["detail"]]);
    expect(issuesOf(plan, "pages", {})).toEqual([{ path: ["page"], expected: "a page choice" }]);
    const record = answered(plan, "pages", { page: "record" });
    expect(record).toMatchObject({ page: "record", pagesDone: true });
    expect(record).not.toHaveProperty("titleField");
    expect(issuesOf({ ...plan, blueprint: STARTER }, "pages", { titleField: "gone" })).toEqual([
      { path: ["titleField"], expected: "one of the collection's fields" },
    ]);
    expect(
      answered({ ...plan, blueprint: STARTER }, "pages", { titleField: "title" }),
    ).toMatchObject({ fieldParams: { titleField: "title" }, pagesDone: true });
  });

  it("keeps the page choices of a form asked again while the field names are unchanged", () => {
    const settled = {
      ...empty,
      taken: "notes",
      fields: [{ name: "title", kind: "text" }],
      layoutAsked: true,
      pagesDone: true,
      page: "none" as const,
    };
    expect(
      answered(settled, "fields", { name: "memos", fields: [{ name: "title", kind: "number" }] }),
    ).toMatchObject({ layoutAsked: true, pagesDone: true });
    expect(
      answered(settled, "fields", { name: "memos", fields: [{ name: "headline", kind: "text" }] }),
    ).toMatchObject({ layoutAsked: false, pagesDone: false });
  });

  it("drops the choices that name fields when the field names change, and keeps them otherwise", () => {
    const settled = {
      ...empty,
      taken: "notes",
      fields: [{ name: "title", kind: "text" }],
      layoutAsked: true,
      pagesDone: true,
      page: "collection" as const,
      titleField: "title",
      detailField: "title",
      fieldParams: { titleField: "title" },
    };
    const renamed = answered(settled, "fields", {
      name: "memos",
      fields: [{ name: "headline", kind: "text" }],
    });
    expect(renamed).not.toHaveProperty("titleField");
    expect(renamed).not.toHaveProperty("detailField");
    expect(renamed).not.toHaveProperty("fieldParams");
    expect(
      answered(settled, "fields", { name: "memos", fields: [{ name: "title", kind: "number" }] }),
    ).toMatchObject({
      titleField: "title",
      detailField: "title",
      fieldParams: { titleField: "title" },
    });
  });
});

describe("fills and the review", () => {
  const construction = {
    id: "c0",
    template: { library: "Collection" },
    name: "Collection",
    description: null,
    roles: [],
    collection: { nameSlot: "name" },
    fixed: {},
    slots: [],
    newCollection: { nameSlot: "name", fieldsSlot: "fields", targets: ["projects"] },
  } as ClassifierConstruction & {
    newCollection: { nameSlot: string; fieldsSlot: string; targets: string[] };
  };
  const plan = {
    suggestions: [],
    name: "myNotes",
    fieldsDone: true,
    layoutAsked: true,
    pagesDone: true,
    page: "both" as const,
    presentation: "table" as const,
    sortDescending: false,
    titleField: "title",
    detailField: "status",
    fields: [
      { name: "title", kind: "text" },
      { name: "status", kind: "enum", values: ["open", "done"] },
      { name: "project", kind: "link:projects" },
    ],
  };

  it("gives the collection module, then a list page and a record page over its fields, in kebab-case modules", async () => {
    const fills = await collectionFillsV1(plan, construction, ["src/server/my-notes.ts"]);
    expect(fills.collection).toEqual({
      template: { library: "Collection" },
      placement: { kind: "new-module", path: "src/server/my-notes-2.ts" },
      fills: {
        name: { kind: "literal", value: "myNotes" },
        fields: {
          kind: "literal",
          value: {
            title: { type: "text" },
            status: { type: "enum", values: ["open", "done"] },
            project: { type: "relationship", collection: "projects" },
          },
        },
      },
    });
    expect(fills.pages).toEqual([
      {
        template: { library: "CollectionPage" },
        placement: { kind: "route", path: "src/my-notes-collection-page.tsx" },
        fills: {
          collection: { kind: "literal", value: "myNotes" },
          list: {
            kind: "child-template",
            template: { library: "RecordList" },
            fills: {
              titleField: { kind: "field-path", path: ["title"] },
              detailField: { kind: "field-path", path: ["status"] },
              presentation: { kind: "literal", value: "table" },
              sortDescending: { kind: "literal", value: false },
              pathname: { kind: "scope-binding", name: "pathname" },
            },
          },
        },
      },
      {
        template: { library: "RecordPage" },
        placement: { kind: "route", path: "src/my-notes-record-page.tsx" },
        fills: {
          collection: { kind: "literal", value: "myNotes" },
          detail: {
            kind: "child-template",
            template: { library: "RecordDetail" },
            fills: { id: { kind: "scope-binding", name: "id" } },
          },
        },
      },
    ]);
    expect((await collectionFillsV1({ ...plan, page: "none" }, construction, [])).pages).toEqual(
      [],
    );
    // A link field is stored as `<name>Id`, the key a field path names.
    expect(
      (
        await collectionFillsV1(
          { ...plan, titleField: "project", detailField: "title" },
          construction,
          [],
        )
      ).pages[0]!.fills.list,
    ).toMatchObject({
      fills: {
        titleField: { kind: "field-path", path: ["projectId"] },
        detailField: { kind: "field-path", path: ["title"] },
      },
    });
  });

  it("under file pages each page takes the route file the catalog places the set's pages in", async () => {
    const asked: unknown[] = [];
    // The catalog's answer for the whole set in order: no file for the collection, the route file for each page.
    const pageFiles = async (
      fills: readonly { readonly placement: { readonly kind: string } }[],
    ) => {
      asked.push(fills);
      return fills.map((_, index) =>
        index === 1
          ? "src/routes/my-notes/index.tsx"
          : index === 2
            ? "src/routes/my-notes/[id].tsx"
            : undefined,
      );
    };
    const fills = await collectionFillsV1(plan, construction, [], pageFiles);
    expect(asked).toEqual([
      [
        expect.objectContaining({ template: construction.template }),
        expect.objectContaining({ template: { library: "CollectionPage" } }),
        expect.objectContaining({ template: { library: "RecordPage" } }),
      ],
    ]);
    expect(fills.collection.placement).toEqual({
      kind: "new-module",
      path: "src/server/my-notes.ts",
    });
    expect(fills.pages.map((page) => [page.template, page.placement])).toEqual([
      [{ library: "CollectionPage" }, { kind: "route", path: "src/routes/my-notes/index.tsx" }],
      [{ library: "RecordPage" }, { kind: "route", path: "src/routes/my-notes/[id].tsx" }],
    ]);
    // A page the catalog gives no file (no file pages) keeps its module path.
    expect(
      (
        await collectionFillsV1(plan, construction, [], async (set) => set.map(() => undefined))
      ).pages.map((page) => page.placement),
    ).toEqual([
      { kind: "route", path: "src/my-notes-collection-page.tsx" },
      { kind: "route", path: "src/my-notes-record-page.tsx" },
    ]);
  });

  it("reviews the collection's fields and kinds and the pages' paths and fields", () => {
    expect(collectionReviewV1(plan)).toBe(
      "Create the collection myNotes with title (text), status (list of values: open, done), project (link to projects), " +
        "and a list page at /my-notes (title title, detail status, table, ascending) and a record page at /my-notes/:id? " +
        "They are saved together.",
    );
  });
});

describe("blueprint field parameters with kinds", () => {
  const plan: CollectionPlanV1 = {
    name: "tasks",
    suggestions: [],
    fieldsDone: true,
    layoutAsked: true,
    pagesDone: false,
    fields: [
      { name: "title", kind: "text" },
      { name: "owner", kind: "link:people" },
      { name: "due", kind: "date" },
    ],
    blueprint: {
      name: "CRUD",
      description: "A starter.",
      collection: "collection",
      fields: "fields",
      params: {},
      fieldParams: [
        { name: "titleField", doc: null, kinds: ["text", "number", "date", "enum", "boolean"] },
        { name: "anyField", doc: null },
      ],
    },
  };

  it("offers the user only fields of the parameter's kinds; a parameter without kinds offers every field", () => {
    const form = collectionPagesFormV1({
      ...plan,
      fieldParams: { titleField: "owner", anyField: "owner" },
    });
    expect(decoded(form)).toEqual(form);
    const options = (param: string) =>
      form.definition.nodes.find((node) => node.name === param)!.options;
    expect(options("titleField")).toEqual(["title", "due"]);
    expect(options("anyField")).toEqual(["title", "owner", "due"]);
    // A prefill outside the parameter's kinds is dropped.
    expect(form.values).toEqual({ anyField: "owner" });
    // The check refuses a field outside the kinds.
    expect(issuesOf(plan, "pages", { titleField: "owner", anyField: "owner" })).toEqual([
      {
        path: ["titleField"],
        expected:
          "one of the collection's fields of kind text, number, date, list of values or yes/no",
      },
    ]);
    expect(answered(plan, "pages", { titleField: "due", anyField: "owner" })).toMatchObject({
      fieldParams: { titleField: "due", anyField: "owner" },
      pagesDone: true,
    });
  });

  it("refuses fields none of which a parameter's kinds admit, so the pages form is never empty", () => {
    const unfielded = { ...plan, name: undefined, fieldsDone: false };
    expect(
      issuesOf(
        unfielded,
        "fields",
        { name: "tasks", fields: [{ name: "owner", kind: "link:people" }] },
        ["people"],
      ),
    ).toEqual([
      {
        path: ["fields"],
        expected:
          "at least one field titleField can use: text, number, date, list of values or yes/no",
      },
    ]);
    expect(
      answered(
        unfielded,
        "fields",
        {
          name: "tasks",
          fields: [
            { name: "owner", kind: "link:people" },
            { name: "due", kind: "date" },
          ],
        },
        ["people"],
      ),
    ).toMatchObject({ fieldsDone: true });
  });

  it("asks the classifier each parameter over the fields of its kinds", () => {
    const book = new QuestionBook();
    const asked = askCollectionLayoutV1(book, "layout", { ...plan, layoutAsked: false });
    const criteria = (param: string) =>
      book.entries.get(asked[param]!)!.question as {
        readonly criteria: Readonly<Record<string, string>>;
      };
    expect(Object.keys(criteria("titleField").criteria)).toEqual(["f0", "f2", "missing"]);
    expect(Object.keys(criteria("anyField").criteria)).toEqual(["f0", "f1", "f2", "missing"]);
  });

  it("keeps a parameter's kinds in the persisted plan", () => {
    expect(
      ownCollectionPlanV1(JSON.parse(JSON.stringify(plan)))?.blueprint?.fieldParams[0],
    ).toEqual(plan.blueprint!.fieldParams[0]);
    expect(
      ownCollectionPlanV1({
        ...plan,
        blueprint: {
          ...plan.blueprint,
          fieldParams: [{ name: "titleField", doc: null, kinds: [1] }],
        },
      }),
    ).toBeUndefined();
  });
});

describe("the collection title in the fields form", () => {
  const titled: CollectionPlanV1 = { ...empty, titled: true };
  const rows = [
    { name: "title", kind: "text" },
    { name: "owner", kind: "link:people" },
    { name: "due", kind: "date" },
  ];

  it("adds a record-title switch per row to a titled preset's form, prefilled with the plan's title; a blueprint or an untitled preset has none", () => {
    const form = collectionFieldsFormV1({ ...titled, title: "due", fields: rows }, ["people"]);
    expect(decoded(form)).toEqual(form);
    expect(form.definition.nodes.at(-1)).toMatchObject({
      kind: "boolean",
      parent: 3,
      name: "title",
      required: false,
    });
    expect(form.labels).toContainEqual({
      path: "fields.*.title",
      label: "Record title (at most one field; not a link)",
    });
    expect((form.values as { fields: unknown[] }).fields).toEqual([
      { name: "title", kind: "text" },
      { name: "owner", kind: "link:people" },
      { name: "due", kind: "date", title: true },
    ]);
    const names = (plan: CollectionPlanV1) =>
      collectionFieldsFormV1(plan, ["people"]).definition.nodes.map((node) => node.name);
    expect(names(empty)).not.toContain("title");
    expect(names({ ...titled, blueprint: STARTER })).not.toContain("title");
  });

  it("takes at most one scalar title, or none; a blueprint or an untitled preset ignores the switch", () => {
    expect(
      answered(
        titled,
        "fields",
        {
          name: "tasks",
          fields: [{ ...rows[0], title: false }, rows[1], { ...rows[2], title: true }],
        },
        ["people"],
      ),
    ).toMatchObject({
      title: "due",
      fields: [{ name: "title" }, { name: "owner" }, { name: "due" }],
    });
    expect(
      answered({ ...titled, title: "due" }, "fields", { name: "tasks", fields: rows }, ["people"]),
    ).not.toHaveProperty("title");
    expect(
      issuesOf(
        titled,
        "fields",
        {
          name: "tasks",
          fields: [
            { ...rows[0], title: true },
            { ...rows[1], title: true },
            { ...rows[2], title: true },
          ],
        },
        ["people"],
      ),
    ).toEqual([
      {
        path: ["fields", 1, "title"],
        expected: "a title field that is not a link: text, number, date, list of values or yes/no",
      },
      { path: ["fields", 2, "title"], expected: "one title field: title is already the title" },
    ]);
    expect(
      answered(empty, "fields", { name: "tasks", fields: [{ ...rows[0], title: true }] }),
    ).not.toHaveProperty("title");
    expect(
      answered({ ...titled, blueprint: STARTER }, "fields", {
        name: "tasks",
        fields: [{ ...rows[0], title: true }],
      }),
    ).not.toHaveProperty("title");
  });

  it("moves a list page titled by the old collection title to the new one when a re-asked form keeps the field names", () => {
    const settled = {
      ...titled,
      taken: "tasks",
      fields: rows,
      title: "title",
      layoutAsked: true,
      pagesDone: true,
      page: "collection" as const,
      titleField: "title",
      detailField: "due",
    };
    const retitle = (plan: CollectionPlanV1) =>
      answered(
        plan,
        "fields",
        { name: "jobs", fields: [rows[0], rows[1], { ...rows[2], title: true }] },
        ["people"],
      );
    expect(retitle(settled)).toMatchObject({
      title: "due",
      titleField: "due",
      detailField: "due",
      pagesDone: true,
    });
    // A list page title the user chose apart from the collection title stays.
    expect(retitle({ ...settled, titleField: "owner" })).toMatchObject({
      title: "due",
      titleField: "owner",
    });
  });

  it("makes the title the list page's title field without asking the classifier, and fills the preset's title slot", async () => {
    const plan = { ...titled, name: "tasks", title: "title", fields: rows, fieldsDone: true };
    const book = new QuestionBook();
    const asked = askCollectionLayoutV1(book, "layout", plan);
    expect(Object.keys(asked)).toEqual(["detailField"]);
    const read = interpretCollectionLayoutV1(
      asked,
      {
        choice: () => ({ pick: "f2" }) as never,
        noul: () => undefined,
        yes: () => undefined,
        decide: () => "no",
      },
      plan,
    );
    expect(read).toMatchObject({
      plan: { titleField: "title", detailField: "due", layoutAsked: true },
    });
    const construction = {
      id: "c0",
      template: { library: "Collection" },
      name: "Collection",
      description: null,
      collection: { nameSlot: "name" },
      fixed: {},
      slots: [],
      newCollection: {
        nameSlot: "name",
        fieldsSlot: "fields",
        titleSlot: "title",
        targets: ["people"],
      },
    } as unknown as Parameters<typeof collectionFillsV1>[1];
    const settled = { ...plan, page: "none" as const, pagesDone: true };
    expect((await collectionFillsV1(settled, construction, [])).collection.fills).toMatchObject({
      title: { kind: "literal", value: "title" },
    });
    expect(
      (await collectionFillsV1({ ...settled, title: undefined }, construction, [])).collection
        .fills,
    ).not.toHaveProperty("title");
    expect(collectionReviewV1(settled)).toBe(
      "Create the collection tasks with title (text), owner (link to people), due (date), titled by title, without a page?",
    );
    expect(ownCollectionPlanV1(JSON.parse(JSON.stringify(settled)))).toMatchObject({
      titled: true,
      title: "title",
    });
    expect(ownCollectionPlanV1({ ...settled, titled: "yes" })).toBeUndefined();
  });
});

describe("the add-fields form", () => {
  const TAKEN = ["name", "teamId", "ownerId"];
  const fieldsOf = (
    rows: unknown[],
    existing: readonly string[] = ["people"],
    taken: readonly string[] = TAKEN,
  ) => {
    const next = answerCollectionRowsV1(existing, taken, { fields: rows } as never);
    if (!("fields" in next)) throw new Error(JSON.stringify(next.issues));
    return next.fields;
  };
  const rowIssues = (
    rows: unknown[],
    existing: readonly string[] = ["people"],
    taken: readonly string[] = TAKEN,
  ) => {
    const next = answerCollectionRowsV1(existing, taken, { fields: rows } as never);
    return "issues" in next ? next.issues : [];
  };

  it("is one array of rows with a required switch and a default input, prefilled from the rows given", () => {
    const form = collectionRowsFormV1(
      [
        { name: "phone", kind: "text" },
        { name: "status", kind: "enum", required: true, default: "open" },
        { name: "owner" },
        { name: "age", kind: "number", required: false, default: "3" },
      ],
      ["people"],
    );
    // The decoder admits the form once a step names it.
    const shown = { ...form, step: "fields" as const };
    expect(decoded(shown)).toEqual(shown);
    expect(form.values).toEqual({
      fields: [
        { name: "phone", kind: "text" },
        { name: "status", kind: "enum", values: [], required: true, default: "open" },
        { name: "owner" },
        { name: "age", kind: "number", default: "3" },
      ],
    });
    expect(
      form.definition.nodes.map(
        (node) => `${node.parent}:${node.name}:${node.kind}:${String(node.required)}`,
      ),
    ).toEqual([
      "-1::object:true",
      "0:fields:array:true",
      "1::object:true",
      "2:name:text:true",
      "2:kind:choice:true",
      "2:values:array:false",
      "5::text:true",
      "2:required:boolean:false",
      "2:default:text:false",
    ]);
    expect(form.definition.nodes[4]!.options).toEqual([
      "text",
      "number",
      "boolean",
      "date",
      "enum",
      "link:people",
    ]);
    expect(form.optionLabels).toContainEqual({
      path: "fields.*.kind",
      option: "link:people",
      label: "link to people",
    });
    // A kind the form does not offer is dropped from the prefill.
    expect(
      (
        collectionRowsFormV1([{ name: "owner", kind: "link:teams" }], ["people"]).values as {
          fields: object[];
        }
      ).fields,
    ).toEqual([{ name: "owner" }]);
  });

  it("takes every kind: optional fields carry no required and no default", () => {
    expect(
      fieldsOf([
        { name: "phone", kind: "text" },
        { name: "age", kind: "number" },
        { name: "active", kind: "boolean" },
        { name: "birthday", kind: "date" },
        { name: "status", kind: "enum", values: [" open ", "closed"] },
        { name: "Home Team", kind: "link:people" },
      ]),
    ).toEqual([
      { name: "phone", kind: "text" },
      { name: "age", kind: "number" },
      { name: "active", kind: "boolean" },
      { name: "birthday", kind: "date" },
      { name: "status", kind: "enum", values: ["open", "closed"] },
      { name: "homeTeam", kind: "link:people" },
    ]);
    // Empty switches and inputs are not a default.
    expect(
      fieldsOf([
        { name: "phone", kind: "text", required: false, default: "" },
        { name: "lead", kind: "link:people", default: "  " },
      ]),
    ).toEqual([
      { name: "phone", kind: "text" },
      { name: "lead", kind: "link:people" },
    ]);
  });

  it("requires list values for a list field and the shared name rules", () => {
    expect(
      rowIssues([
        { name: "status", kind: "enum" },
        { name: "phase", kind: "enum", values: ["a", " ", "a"] },
        { name: "size", kind: "huge" },
      ]),
    ).toEqual([
      { path: ["fields", 0, "values"], expected: "at least one value for a list of values" },
      { path: ["fields", 1, "values", 1], expected: "a value" },
      {
        path: ["fields", 1, "values", 2],
        expected: "a value that is not repeated: a is listed twice",
      },
      { path: ["fields", 2, "kind"], expected: "one of the offered kinds" },
    ]);
    expect(
      rowIssues([
        { name: "id", kind: "text" },
        { name: "!!!", kind: "text" },
      ]),
    ).toEqual([
      {
        path: ["fields", 0, "name"],
        expected: "a field name of letters and digits that starts with a letter, other than id",
      },
      {
        path: ["fields", 1, "name"],
        expected: "a field name of letters and digits that starts with a letter, other than id",
      },
    ]);
    expect(rowIssues([{ name: "phone", kind: "text" }, "phone"])).toEqual([
      { path: ["fields", 1], expected: "a field with a name and a kind" },
    ]);
  });

  it("refuses a duplicate row, a taken name, and the Id rules of a link", () => {
    expect(
      rowIssues([
        { name: "phone", kind: "text" },
        { name: "Phone", kind: "number" },
      ]),
    ).toEqual([
      {
        path: ["fields", 1, "name"],
        expected: "a name no other field has: phone is already a field",
      },
    ]);
    // A name the collection has, and the `teamId` a link `team` would store: the form is shown again.
    expect(
      rowIssues([
        { name: "name", kind: "text" },
        { name: "teamId", kind: "text" },
        { name: "owner", kind: "link:people" },
        { name: "ownerId", kind: "number" },
      ]),
    ).toEqual([
      {
        path: ["fields", 0, "name"],
        expected: "a name no other field has: name is already a field",
      },
      {
        path: ["fields", 1, "name"],
        expected: "a name no other field has: teamId is already a field",
      },
      {
        path: ["fields", 2, "name"],
        expected:
          "a name other than owner: the link would store its record in ownerId, which is already a field",
      },
      {
        path: ["fields", 3, "name"],
        expected: "a name no other field has: ownerId is already a field",
      },
    ]);
    // A link row `x` generates `xId`; no other new row takes it; a name ending in Id cannot link.
    expect(
      rowIssues([
        { name: "boss", kind: "link:people" },
        { name: "bossId", kind: "text" },
      ]),
    ).toEqual([
      {
        path: ["fields", 1, "name"],
        expected: "a name other than bossId: the link field boss stores its record there",
      },
    ]);
    expect(rowIssues([{ name: "bossId", kind: "link:people" }])).toEqual([
      {
        path: ["fields", 0, "kind"],
        expected: "a kind other than a link: a field name ending in Id cannot link",
      },
    ]);
    expect(rowIssues([{ name: "boss", kind: "link:offices" }])).toEqual([
      { path: ["fields", 0, "kind"], expected: "one of the offered kinds" },
    ]);
  });

  it("refuses an answer with no row, or that is not an object", () => {
    expect(rowIssues([])).toEqual([{ path: ["fields"], expected: "at least one field" }]);
    expect(answerCollectionRowsV1([], [], {})).toEqual({
      issues: [{ path: ["fields"], expected: "at least one field" }],
    });
    expect(answerCollectionRowsV1([], [], [] as never)).toEqual({
      issues: [{ path: [], expected: "the fields to add" }],
    });
  });

  it("converts a default by the row's kind: text as typed, a finite number, a boolean, a listed value", () => {
    expect(
      fieldsOf([
        { name: "phone", kind: "text", required: true, default: " n/a " },
        { name: "age", kind: "number", required: true, default: " -1.5 " },
        { name: "zero", kind: "number", required: true, default: "-0" },
        { name: "big", kind: "number", required: true, default: "1e3" },
        { name: "active", kind: "boolean", required: true, default: "No" },
        { name: "paid", kind: "boolean", required: true, default: "true" },
        {
          name: "status",
          kind: "enum",
          values: ["open", "closed"],
          required: true,
          default: " closed ",
        },
      ]),
    ).toEqual([
      { name: "phone", kind: "text", required: true, default: " n/a " },
      { name: "age", kind: "number", required: true, default: -1.5 },
      { name: "zero", kind: "number", required: true, default: 0 },
      { name: "big", kind: "number", required: true, default: 1000 },
      { name: "active", kind: "boolean", required: true, default: false },
      { name: "paid", kind: "boolean", required: true, default: true },
      {
        name: "status",
        kind: "enum",
        values: ["open", "closed"],
        required: true,
        default: "closed",
      },
    ]);
    // An optional field may carry a default too.
    expect(fieldsOf([{ name: "age", kind: "number", default: "7" }])).toEqual([
      { name: "age", kind: "number", default: 7 },
    ]);
  });

  it("refuses a default that does not fit its kind, wherever the row is required or not", () => {
    expect(
      rowIssues([
        { name: "age", kind: "number", default: "many" },
        { name: "big", kind: "number", required: true, default: "1e999" },
        { name: "hex", kind: "number", default: "0x10" },
        { name: "active", kind: "boolean", default: "maybe" },
        {
          name: "status",
          kind: "enum",
          values: ["open", "closed"],
          required: true,
          default: "later",
        },
      ]),
    ).toEqual([
      { path: ["fields", 0, "default"], expected: "a number, such as 3 or 2.5" },
      { path: ["fields", 1, "default"], expected: "a number, such as 3 or 2.5" },
      { path: ["fields", 2, "default"], expected: "a number, such as 3 or 2.5" },
      { path: ["fields", 3, "default"], expected: "true or false (or yes or no)" },
      { path: ["fields", 4, "default"], expected: "one of the listed values: open, closed" },
    ]);
    expect(
      rowIssues([
        { name: "age", kind: "number", default: 3 },
        { name: "ok", kind: "text", required: "yes" },
      ]),
    ).toEqual([
      { path: ["fields", 0, "default"], expected: "text" },
      { path: ["fields", 1, "required"], expected: "on or off" },
    ]);
  });

  it("refuses a required row without a default, for each kind that takes one", () => {
    expect(
      rowIssues([
        { name: "phone", kind: "text", required: true },
        { name: "age", kind: "number", required: true, default: "" },
        { name: "active", kind: "boolean", required: true, default: " " },
        { name: "status", kind: "enum", values: ["a"], required: true },
      ]),
    ).toEqual(
      [0, 1, 2, 3].map((index) => ({
        path: ["fields", index, "default"],
        expected: "a default: a required field needs a value for the records that already exist",
      })),
    );
  });

  it("takes no default for a link, which cannot be required", () => {
    expect(
      rowIssues([
        { name: "boss", kind: "link:people", required: true },
        { name: "lead", kind: "link:people", default: "p1" },
      ]),
    ).toEqual([
      {
        path: ["fields", 0, "required"],
        expected: "off: a link takes no default, so it cannot be required",
      },
      { path: ["fields", 1, "default"], expected: "empty: a link takes no default" },
    ]);
  });

  it("reads a date default as its UTC midnight, and gives a required date without one 1970-01-01", () => {
    expect(
      fieldsOf([
        { name: "due", kind: "date", default: " 2026-01-31 " },
        { name: "born", kind: "date", required: true, default: "2000-02-29" },
        { name: "joined", kind: "date", required: true },
        { name: "left", kind: "date", required: true, default: "  " },
        { name: "seen", kind: "date" },
      ]),
    ).toEqual([
      { name: "due", kind: "date", default: Date.UTC(2026, 0, 31) },
      { name: "born", kind: "date", required: true, default: Date.UTC(2000, 1, 29) },
      { name: "joined", kind: "date", required: true, default: 0 },
      { name: "left", kind: "date", required: true, default: 0 },
      { name: "seen", kind: "date" },
    ]);
    expect(
      rowIssues([
        { name: "due", kind: "date", default: "31/01/2026" },
        { name: "born", kind: "date", required: true, default: "2026-02-30" },
        { name: "joined", kind: "date", default: "0" },
      ]),
    ).toEqual(
      [0, 1, 2].map((index) => ({
        path: ["fields", index, "default"],
        expected: "a date as YYYY-MM-DD, such as 2026-01-31",
      })),
    );
  });

  describe("the value, for a mixed set of rows in row order", () => {
    const fields = fieldsOf([
      { name: "phone", kind: "text" },
      { name: "age", kind: "number", required: true, default: "18" },
      { name: "status", kind: "enum", values: ["open", "closed"], required: true, default: "open" },
      { name: "active", kind: "boolean", default: "false" },
      { name: "birthday", kind: "date" },
      { name: "boss", kind: "link:people" },
    ]);

    it("is the entries collection.field.add takes and a fields parameter holds: the name beside the descriptor's members", () => {
      const entries = collectionFieldAddListV1(fields);
      expect(entries).toEqual([
        { name: "phone", type: "text" },
        { name: "age", type: "number", required: true, default: 18 },
        {
          name: "status",
          type: "enum",
          values: ["open", "closed"],
          required: true,
          default: "open",
        },
        { name: "active", type: "boolean", default: false },
        { name: "birthday", type: "date" },
        { name: "boss", type: "relationship", collection: "people" },
      ]);
      // Members in the roster's order, as the operation writes them.
      expect(Object.keys(entries[2]!)).toEqual(["name", "type", "values", "required", "default"]);
      expect(JSON.parse(JSON.stringify(entries))).toEqual(entries);
      // A creation plan's fill writes a field the same way.
      expect(
        collectionFieldAddListV1(
          fieldsOf([
            { name: "status", kind: "enum", values: ["open"] },
            { name: "boss", kind: "link:people" },
          ]),
        ),
      ).toEqual([
        { name: "status", type: "enum", values: ["open"] },
        { name: "boss", type: "relationship", collection: "people" },
      ]);
    });
  });
});
