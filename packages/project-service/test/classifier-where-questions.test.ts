import { describe, expect, test } from "vitest";
import { prepareTemplate } from "@karst/nf-transform";
import {
  libraryTemplateSourceV1,
  normalizeLibraryTemplateModuleV1,
  type LibraryTemplateSourceFactsV1,
} from "../src/library-templates.js";
import { QuestionBook } from "@karst/classifier/rounds";
import type { WhereFieldFact } from "@karst/classifier/host-types";
import {
  askWhereQuestions,
  interpretWhereQuestions,
  whereQuestionIds,
  type WhereQuestions,
} from "@karst/classifier/where-questions";

const fields: readonly WhereFieldFact[] = [
  { name: "status", kind: "enum", required: true, values: ["active", "archived"] },
  { name: "done", kind: "boolean", required: false },
  { name: "title", kind: "text", required: true },
  { name: "priority", kind: "number", required: false },
  { name: "ownerId", kind: "relationship", required: false },
  { name: "due", kind: "date", required: false },
  { name: "payload", kind: "json", required: true },
];
const spans = {
  quoted: [],
  spans: ["invoice", "Alice"],
  numbers: [3, 10],
  dates: [],
  words: [],
  omitted: 0,
};
const schema: LibraryTemplateSourceFactsV1 = {
  routeLinks: [],
  generation: "where",
  collections: {
    projects: {
      key: "projects",
      descriptors: {
        status: { type: "enum", values: ["active", "archived"], required: true },
        done: { type: "boolean", required: false },
        title: { type: "text", required: true },
        priority: { type: "number", required: false },
        owner: { type: "relationship", collection: "users", required: false },
        due: { type: "date", required: false },
        payload: { type: "json", required: true },
      },
    },
  },
};
const prepared = prepareTemplate(
  normalizeLibraryTemplateModuleV1(
    "templates/where.tsx",
    `
  import { type CollectionName, type Where } from "karst/db";
  import { hole } from "karst/templates";
  export function WhereTest() { return <div data-collection={hole<CollectionName>("collection")}
    data-where={hole<Where<CollectionName>>("where", { kind: "literal", from: "where", of: "collection" })} />; }
`,
  ),
  "WhereTest",
  { templateOrigin: "library" },
);
if (!prepared.ok) throw new Error(JSON.stringify(prepared));
const table = prepared.table;
function validated(result: ReturnType<typeof interpretWhereQuestions>) {
  const fill = result.fills.where;
  if (fill?.kind !== "literal") throw new Error("expected Where literal");
  return libraryTemplateSourceV1(
    table,
    table.slots.find((slot) => slot.id === "where")!,
    { collection: { kind: "literal", value: "projects" }, where: fill },
    schema,
  );
}
function questions(
  chosen: readonly WhereFieldFact[] = fields,
  maxChoiceOptions = 255,
  values = spans,
) {
  const book = new QuestionBook(maxChoiceOptions);
  const plan = askWhereQuestions({
    book,
    group: "c0",
    slot: { slot: "where", path: "views[0]/where", doc: null, required: false },
    fields: chosen,
    spans: values,
    instructions: (what) => what,
  });
  return { book, plan };
}
function field(plan: WhereQuestions, name: string) {
  return plan.fields.find((field) => field.name === name)!;
}
function pick(labels: Readonly<Record<string, string>>, criterion: string): string {
  const key = Object.entries(labels).find(([, label]) => label === criterion)?.[0];
  if (key === undefined) throw new Error(`no criterion ${criterion}`);
  return key;
}

describe("factored Where questions", () => {
  test("asks deterministic per-field branches and uses runtime-supported scalar menus", () => {
    const { book, plan } = questions();
    expect(whereQuestionIds(plan)).toEqual([...book.entries.keys()]);
    expect(questions().plan).toEqual(plan);
    expect(book.entries.get(field(plan, "status").membership)!.question).toMatchObject({
      type: "noul",
      instructions: "Does the latest request ask for a condition on status?",
    });
    expect(Object.values(field(plan, "status").detail!.labels)).toEqual([
      "The request does not state a condition",
      'status equals "active"',
      'status not_equals "active"',
      'status equals "archived"',
      'status not_equals "archived"',
      "status in the selected listed values",
    ]);
    expect(Object.values(field(plan, "title").detail!.labels)).toContain(
      "title contains <text from request>",
    );
    expect(Object.values(field(plan, "ownerId").detail!.labels)).not.toContain(
      "ownerId contains <text from request>",
    );
    expect(Object.values(field(plan, "due").detail!.labels)).toEqual([
      "The request does not state a condition",
      "due exists true",
      "due exists false",
    ]);
  });

  test("assembles enum, boolean, text, numeric range and optional existence as one conjunction", () => {
    const { plan } = questions();
    const choices = new Map<string, string>();
    const members = new Set<string>();
    const select = (name: string, criterion: string): void => {
      const selected = field(plan, name);
      members.add(selected.membership);
      choices.set(selected.detail!.id, pick(selected.detail!.labels, criterion));
    };
    select("status", 'status equals "archived"');
    select("done", "done equals false");
    select("title", "title contains <text from request>");
    select(
      "priority",
      "priority greater_than_equal <lower number> and less_than_equal <upper number>",
    );
    select("ownerId", "ownerId exists false");
    select("due", "due exists true");
    choices.set(field(plan, "title").operand!.choice!.id, "s0");
    choices.set(field(plan, "priority").operand!.choice!.id, "s0");
    choices.set(field(plan, "priority").upper!.choice!.id, "s1");
    const result = interpretWhereQuestions(plan, {
      noul: (id) => (members.has(id) ? "yes" : "no"),
      choice: (id) => (choices.has(id) ? { pick: choices.get(id)! } : undefined),
    });
    expect(result).toEqual({
      fills: {
        where: {
          kind: "literal",
          value: {
            status: { equals: "archived" },
            done: { equals: false },
            title: { contains: "invoice" },
            priority: { greater_than_equal: 3, less_than_equal: 10 },
            ownerId: { exists: false },
            due: { exists: true },
          },
        },
      },
      interpretations: [
        'views[0]/where: {"status":{"equals":"archived"},"done":{"equals":false},"title":{"contains":"invoice"},"priority":{"greater_than_equal":3,"less_than_equal":10},"ownerId":{"exists":false},"due":{"exists":true}}',
      ],
      problems: [],
    });
    expect(validated(result)).toMatchObject({ ok: true, fill: result.fills.where });
  });

  test("enum in selects a subset without enumerating its powerset; unselected branches are ignored", () => {
    const { plan } = questions();
    const status = field(plan, "status");
    const used: string[] = [];
    const result = interpretWhereQuestions(plan, {
      noul: (id) => {
        used.push(id);
        return id === status.membership || id === status.included[1]!.membership ? "yes" : "no";
      },
      choice: (id) => {
        used.push(id);
        if (id !== status.detail!.id) throw new Error("read an ignored detail");
        return { pick: pick(status.detail!.labels, "status in the selected listed values") };
      },
    });
    expect(result.fills).toEqual({
      where: { kind: "literal", value: { status: { in: ["archived"] } } },
    });
    expect(result.problems).toEqual([]);
    expect(validated(result)).toMatchObject({ ok: true });
    expect(used).not.toContain(field(plan, "priority").operand!.choice!.id);
  });

  test("no field selected omits optional Where without reading speculative details", () => {
    const { plan } = questions();
    expect(
      interpretWhereQuestions(plan, {
        noul: () => "no",
        choice: () => {
          throw new Error("ignored detail");
        },
      }),
    ).toEqual({ fills: {}, interpretations: [], problems: [] });
  });

  test("ties and missing selected operands carry existing typed problems and emit no partial filter", () => {
    const { plan } = questions();
    const title = field(plan, "title");
    const tied = interpretWhereQuestions(plan, {
      noul: (id) => (id === title.membership ? "tie" : "no"),
      choice: () => undefined,
    });
    expect(tied).toMatchObject({
      fills: {},
      problems: [{ kind: "tie", question: title.membership, required: true }],
    });
    const missing = interpretWhereQuestions(plan, {
      noul: (id) => (id === title.membership ? "yes" : "no"),
      choice: (id) =>
        id === title.detail!.id
          ? { pick: pick(title.detail!.labels, "title equals <text from request>") }
          : { pick: "none" },
    });
    expect(missing).toMatchObject({
      fills: {},
      problems: [
        {
          kind: "missing",
          question: title.operand!.choice!.id,
          required: true,
          options: [
            { key: "s0", label: '"invoice"' },
            { key: "s1", label: '"Alice"' },
          ],
        },
      ],
    });
    const status = field(plan, "status");
    expect(
      interpretWhereQuestions(plan, {
        noul: (id) => (id === status.membership ? "yes" : "no"),
        choice: () => ({
          pick: pick(status.detail!.labels, "status in the selected listed values"),
        }),
      }),
    ).toMatchObject({ fills: {}, problems: [{ kind: "missing", question: null, options: [] }] });
  });

  test("unsupported or over-bound selected branches remain visible instead of silently dropping conditions", () => {
    const { plan } = questions([{ name: "payload", kind: "json", required: true }]);
    expect(
      interpretWhereQuestions(plan, { noul: () => "yes", choice: () => undefined }),
    ).toMatchObject({
      fills: {},
      problems: [{ kind: "uncovered", label: "views[0]/where/payload", code: "unfillable" }],
    });
    const bounded = questions([fields[0]!], 3);
    expect(bounded.book.entries.size).toBe(1);
    expect(
      interpretWhereQuestions(bounded.plan, { noul: () => "yes", choice: () => undefined }),
    ).toMatchObject({
      fills: {},
      problems: [
        { kind: "uncovered", code: "unfillable", reason: "field conditions exceed one Choice (3)" },
      ],
    });
    const operandBound = questions([fields[2]!], 3, { ...spans, spans: ["one", "two", "three"] });
    const title = operandBound.plan.fields[0]!;
    expect(
      interpretWhereQuestions(operandBound.plan, {
        noul: () => "yes",
        choice: () => ({ pick: pick(title.detail!.labels, "title contains <text from request>") }),
      }),
    ).toMatchObject({
      fills: {},
      problems: [
        { kind: "uncovered", code: "unfillable", reason: "request values exceed one Choice (3)" },
      ],
    });
  });
});
