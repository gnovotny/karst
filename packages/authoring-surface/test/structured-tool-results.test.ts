import { authoredSiteHandleTag, joinAuthoredSiteHandle } from "@karst/atlas";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { readFileSync } from "node:fs";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { sourceContentHashSync } from "@karst/nf-transform/project-correspondence";
import { describe, expect, test } from "vitest";
import {
  APP_ACT_TOOL_SPEC,
  APP_OBSERVE_TOOL_SPEC,
  createCoreAuthoringSurfaceDefinition,
} from "../src/agent-protocol-core.js";
import { diagnosticGuideStopsV1 } from "../src/diagnostic-guide.js";
import { createMcpServerForSurface } from "../src/mcp-server-for-surface.js";
import { modelToolContentV1 } from "../src/model-tool-text.js";
import { projectionFor } from "../src/serving.js";
import type { ToolSurface } from "../src/final-authoring-surface.js";
import {
  AUTHORING_RESULT_LIMITS_V2,
  AUTHORING_MUTATION_RESULT_SCHEMA_V2,
  AuthoringResultBoundError,
  authoringResultMcpWrapperBytes,
  canonicalJson,
  jsonDomainMcpResultV1,
  ownAuthoringMutationResultV2,
} from "../src/authoring-results-v2.js";
import {
  LIST_SOURCE_RESULT_SCHEMA_V3,
  READ_SOURCE_RESULT_SCHEMA_V3,
  SEARCH_SOURCE_RESULT_SCHEMA_V3,
} from "../src/authoring-results-v3.schemas.js";
import { PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1 } from "../src/program-contract.schemas.js";
import {
  CLEANUP_RESULT_SCHEMA_V1,
  DATA_CREATE_RESULT_SCHEMA_V1,
} from "../src/agent-protocol-core.schemas.js";
import {
  dataChangeNoMatchNoticeV1,
  relationNameAsStoredKeyNoticeV1,
} from "../src/data-tools-contract.js";

const NOTICE = relationNameAsStoredKeyNoticeV1("data_create", "orders", [
  { from: "customer", to: "customerId", at: ["data"] },
]);
import { READ_HISTORY_RESULT_SCHEMA_V1 } from "../src/project-history-contract.schemas.js";
import {
  createSourceTargetToolSurfaceV1,
  framedSourceTargetWriteResultV1,
  type SourceTargetToolHostV1,
} from "../src/source-target-tools.js";
import { SOURCE_TARGET_RESULT_SCHEMAS_V1 } from "../src/source-target-results.schemas.js";
import {
  ownCallerSourceTargetBasisV1,
  ownSourceTargetBasisV1,
  ownSourceTargetV1,
  type SourceTargetBasisV1,
  type SourceTargetResultV1,
} from "../src/source-target-contract.js";
import type { ToolInvocationContextV1 } from "../src/tool-invocation-context-v1.js";
import { PATCH_LIMITS_V1 } from "../src/agent-protocol-patch.js";
import { lazyJsonSchemaValidator } from "../src/lazy-json-schema-validator.js";

const head = {
  sessionId: "structured-session",
  walEpoch: "structured-epoch",
  seq: 0,
  projectId: `npr2_b3:${"a".repeat(32)}` as const,
};
const snapshot = {
  revision: 3 as const,
  accepted: {
    acceptedRevisionId: `apr2_b3:${"b".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"c".repeat(32)}` as const,
  },
  head,
  derivationContextId: `dc1_b3:${"d".repeat(32)}` as const,
};
const bytes = new TextEncoder().encode('export const label = "café 🌳";\n');
const source = {
  revision: 1 as const,
  snapshot,
  files: [{ path: "src/main.ts", bytes, contentHash: sourceContentHashSync(bytes) }],
};
const meta = {
  "io.karst/invocation": { revision: 1, id: `ati1_b3:${"e".repeat(32)}` },
  "io.karst/attachment": { revision: 1, client: "other", key: "structured-domain" },
};

async function withClient(
  surface: ToolSurface,
  exercise: (client: Client) => Promise<void>,
): Promise<void> {
  const server = createMcpServerForSurface(surface);
  const client = new Client(
    { name: "structured-domain-test", version: "1" },
    { jsonSchemaValidator: lazyJsonSchemaValidator() },
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const tools = (await client.listTools()).tools;
    expect(tools.every((tool) => tool.outputSchema !== undefined)).toBe(true);
    await exercise(client);
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args, _meta: meta });
  expect(result.isError).toBeFalsy();
  if (!Array.isArray(result.content)) throw new Error("missing MCP content");
  // The model's text is derived from the whole structured result.
  expect(result.content).toEqual(modelToolContentV1(result.structuredContent));
  return result.structuredContent;
}

describe("the templates a model reads of a listing", () => {
  const library = (name: string, fields: Record<string, unknown> = {}) => ({
    kind: "template",
    template: { library: name },
    description: `${name} does one thing.`,
    ...fields,
  });
  const recipe = { kind: "recipe", recipe: "Comments", description: "Comments.", params: [] };
  const project = {
    kind: "template",
    template: { project: { path: "src/a.tsx", export: "A" } },
    description: null,
  };
  const texts = (templates: readonly unknown[]) =>
    modelToolContentV1({ outcome: "listed", templates, diagnostics: [] }).map(
      (block) => block.text,
    );

  test("library templates are lines under a heading; other rows stay in the JSON, in order", () => {
    const [json, lines] = texts([recipe, project, library("A"), library("B")]);
    expect(JSON.parse(json!).templates).toEqual([recipe, project]);
    expect(lines).toBe(
      'Library templates; pass one as template {"library":"<name>"}:\nA: A does one thing.\nB: B does one thing.',
    );
  });

  test("a row's other fields stay on its line, and a template without a description is its name", () => {
    const [, lines] = texts([
      library("Page", { page: { kind: "layout" } }),
      library("Bare", { description: null }),
    ]);
    expect(lines!.split("\n").slice(1)).toEqual([
      'Page: Page does one thing. {"page":{"kind":"layout"}}',
      "Bare",
    ]);
  });

  test("only library templates leave templates out of the JSON; an empty listing keeps it", () => {
    expect(JSON.parse(texts([library("A")])[0]!)).not.toHaveProperty("templates");
    const empty = texts([]);
    expect(empty).toHaveLength(1);
    expect(JSON.parse(empty[0]!).templates).toEqual([]);
  });
});

describe("the slots a model reads of a template", () => {
  const slot = (fields: Record<string, unknown>) => ({
    id: "s",
    kind: "field-path",
    type: null,
    required: false,
    dependsOn: [],
    ...fields,
  });
  const modelSlots = (slots: readonly unknown[]) =>
    JSON.parse(modelToolContentV1({ outcome: "read", slots })[0]!.text).slots;

  test("an optional slot without upstream carries neither field", () => {
    expect(modelSlots([slot({})])).toEqual([{ id: "s", kind: "field-path" }]);
  });

  test("a required slot says so", () => {
    expect(modelSlots([slot({ required: true })])[0].required).toBe(true);
  });

  test("dependsOn shows only what waitingFor does not already list", () => {
    const [unfilled, partial, filled] = modelSlots([
      slot({ dependsOn: ["a", "b"], waitingFor: ["a", "b"] }),
      slot({ dependsOn: ["a", "b"], waitingFor: ["b"] }),
      slot({ dependsOn: ["a"] }),
    ]);
    expect(unfilled).toMatchObject({ waitingFor: ["a", "b"] });
    expect(unfilled).not.toHaveProperty("dependsOn");
    expect(partial).toMatchObject({ dependsOn: ["a", "b"], waitingFor: ["b"] });
    expect(filled).toMatchObject({ dependsOn: ["a"] });
  });

  test("a slot keeps one statement of each fact, and what only the host uses goes", () => {
    const [waiting, listed, opaque, literal, date] = modelSlots([
      slot({
        of: "collection",
        from: "row-keys",
        dependsOn: ["collection"],
        waitingFor: ["collection"],
      }),
      slot({
        dependsOn: ["collection"],
        of: "collection",
        type: '"a"',
        candidates: [{ value: "a", type: "string", typeChecked: false }],
      }),
      slot({ kind: "literal", of: "other", type: "readonly string[]", candidates: [] }),
      slot({ kind: "literal", type: "boolean", literal: { kind: "boolean" } }),
      slot({ kind: "literal", type: "string", literal: { kind: "date" } }),
    ]);
    expect(waiting).toEqual({ id: "s", kind: "field-path", waitingFor: ["collection"] });
    expect(listed).toEqual({
      id: "s",
      kind: "field-path",
      dependsOn: ["collection"],
      candidates: [{ value: "a", type: "string" }],
    });
    expect(opaque).toEqual({
      id: "s",
      kind: "literal",
      of: "other",
      type: "readonly string[]",
      candidates: [],
    });
    expect(literal).toEqual({ id: "s", kind: "literal", type: "boolean" });
    expect(date.literal).toEqual({ kind: "date" });
  });

  test("a list an earlier slot holds is named, and a where slot's type states its fields", () => {
    const rows = [
      { value: "a", type: "string" },
      { value: "b", type: "number" },
    ];
    const [first, same, reordered, other, where, shaped] = modelSlots([
      slot({ id: "first", candidates: rows }),
      slot({ id: "same", candidates: rows }),
      slot({ id: "reordered", candidates: [rows[1], rows[0]] }),
      slot({ id: "other", candidates: [rows[0]] }),
      slot({
        id: "where",
        kind: "literal",
        from: "where",
        type: "type Where = {}",
        whereFields: [{ name: "a" }],
      }),
      slot({ id: "shaped", kind: "literal", type: "readonly {}[]", rowKeys: { kind: "array" } }),
    ]);
    expect(first.candidates).toEqual(rows);
    expect(same).toMatchObject({ candidatesOf: "first" });
    expect(same).not.toHaveProperty("candidates");
    expect(reordered).toMatchObject({ candidatesOf: "first" });
    expect(other.candidates).toEqual([rows[0]]);
    expect(where).toEqual({ id: "where", kind: "literal", type: "type Where = {}" });
    expect(shaped).toEqual({ id: "shaped", kind: "literal", rowKeys: { kind: "array" } });
    const unfilled = modelSlots([
      slot({ kind: "literal", whereFields: [{ name: "a" }], from: "filter-fields" }),
    ])[0];
    expect(unfilled.whereFields).toEqual([{ name: "a" }]);
  });

  test("another outcome's slots and a row without both fields stay whole", () => {
    const whole = slot({ dependsOn: ["a"], waitingFor: ["a"] });
    expect(
      JSON.parse(modelToolContentV1({ outcome: "ran", slots: [whole] })[0]!.text).slots,
    ).toEqual([whole]);
    const member = { id: "other", required: false };
    expect(modelSlots([member])).toEqual([member]);
  });
});

describe("the modules a model reads of a write result", () => {
  const diffRow = (diff: string) => ({
    path: "src/a.tsx",
    change: "spliced",
    lineCount: 40,
    changedLines: [[5, 6]],
    diff,
  });
  const createdRow = {
    path: "src/b.tsx",
    change: "created",
    lineCount: 3,
    utf8Bytes: 30,
    text: "const a = 1;\nconst b = 2;\n",
    shownLines: 2,
    continues: true,
  };
  const texts = (value: unknown) => modelToolContentV1(value).map((block) => block.text);

  test("a saved diff within the bound is whole; a longer one is cut at a line and says so", () => {
    const short = `@@\n-old\n+new\n`;
    expect(texts({ outcome: "changed", modules: [diffRow(short)] })[1]).toBe(
      `src/a.tsx  40 lines, changed 5-6\n*** Update File: src/a.tsx\n${short}`,
    );

    const line = `+${"x".repeat(99)}\n`;
    const long = `@@\n${line.repeat(50)}`;
    const [, block] = texts({ outcome: "changed", modules: [diffRow(long)] });
    const [head, ...rest] = block!.split("\n");
    expect(head).toBe("src/a.tsx  40 lines, changed 5-6, diff shows 4043 of 5053 bytes, continues");
    expect(rest[0]).toBe("*** Update File: src/a.tsx");
    expect(rest.at(-1)).toBe("");
    expect(long.startsWith(rest.slice(1).join("\n"))).toBe(true);
  });

  test("a previewed module is its header alone, while the structured result is unchanged", () => {
    const value = {
      outcome: "previewed",
      modules: [diffRow(`@@\n-old\n+new\n`), createdRow],
      entries: [{ index: 0, outcome: "changed" }],
    };
    const [json, diff, created] = texts(value);
    expect(diff).toBe("src/a.tsx  40 lines, changed 5-6");
    expect(created).toBe("src/b.tsx  3 lines, 30 bytes");
    expect(JSON.parse(json!)).toEqual({
      outcome: "previewed",
      entries: [{ index: 0, outcome: "changed" }],
    });
    expect(value.modules[0]).toMatchObject({ diff: `@@\n-old\n+new\n` });
  });

  const addedText =
    "src/b.tsx  3 lines, 30 bytes, showing 1-2, continues\n*** Add File: src/b.tsx\n+const a = 1;\n+const b = 2;";

  test("a module an application write created is one line; its update hunks are whole", () => {
    const hunk = `@@\n-old\n+new\n`;
    const instanceWrite = {
      status: "saved",
      modules: [diffRow(hunk), createdRow],
      entries: [{ index: 0, outcome: "changed", instance: { id: "i:k3f9a2c81d0" } }],
    };
    const extracted = { ...createdRow, path: "src/ui/card.tsx", lineCount: 12, utf8Bytes: 310 };
    const extractWrite = {
      status: "saved",
      modules: [extracted],
      entries: [{ index: 0, outcome: "changed" }],
    };
    expect(texts(instanceWrite).slice(1)).toEqual([
      `src/a.tsx  40 lines, changed 5-6\n*** Update File: src/a.tsx\n${hunk}`,
      "src/b.tsx  3 lines, 30 bytes, generated",
    ]);
    expect(texts(extractWrite)[1]).toBe("src/ui/card.tsx  12 lines, 310 bytes, generated");
    // A recovered write reads the same.
    expect(texts({ outcome: "recovered", result: instanceWrite }).slice(1)).toEqual(
      texts(instanceWrite).slice(1),
    );
    expect(instanceWrite.modules[1]).toMatchObject({ text: createdRow.text });
  });

  // sweep17 physio: one optional text field printed 17 KB of hunks that `places` already names.
  test("a field add's changed modules are their heads alone: its places name every list it wrote", () => {
    const places = [{ address: "list/columns", instance: "i:k1", outcome: "written" }];
    const marker = { ...diffRow(`@@\n-/** @assembly r:1 */\n+/** @assembly r:2 */`) };
    const fieldAdd = {
      status: "saved",
      modules: [diffRow(`@@\n-old\n+new\n`), { ...marker, change: "reprinted", reason: "m" }],
      entries: [{ index: 0, outcome: "changed", places }],
    };
    expect(texts(fieldAdd).slice(1)).toEqual([
      "src/a.tsx  40 lines, changed 5-6, generated",
      "src/a.tsx  40 lines, reprinted (m), changed 5-6, generated",
    ]);
    // Beside an entry with no places, the hunks print.
    const mixed = {
      ...fieldAdd,
      entries: [...fieldAdd.entries, { index: 1, outcome: "changed" }],
    };
    expect(texts(mixed)[1]).toBe(
      `src/a.tsx  40 lines, changed 5-6\n*** Update File: src/a.tsx\n@@\n-old\n+new\n`,
    );
    // A place merged with hand edits: Karst rewrote code the model wrote, so the hunks print.
    const merged = {
      ...fieldAdd,
      entries: [{ index: 0, outcome: "changed", places: [{ ...places[0], merged: true }] }],
    };
    expect(texts(merged)[1]).toBe(
      `src/a.tsx  40 lines, changed 5-6\n*** Update File: src/a.tsx\n@@\n-old\n+new\n`,
    );
  });

  test("a header with no changed line says line endings only; past 10 ranges it counts the rest", () => {
    const row = (changedLines: readonly (readonly [number, number])[]) => ({
      ...diffRow(""),
      changedLines,
    });
    expect(texts({ outcome: "previewed", modules: [row([])] })[1]).toBe(
      "src/a.tsx  40 lines, changed line endings only",
    );
    const many = Array.from({ length: 13 }, (_, at) => [at * 3 + 1, at * 3 + 1] as const);
    expect(texts({ outcome: "previewed", modules: [row(many)] })[1]).toBe(
      "src/a.tsx  40 lines, changed 1, 4, 7, 10, 13, 16, 19, 22, 25, 28 and 3 more",
    );
  });

  // BUGS #6451: a page moved onto the starter's placeholder read as created, its old module unlisted.
  test("a removed module is a Delete File block, and a replaced one says so", () => {
    const removedRow = { path: "src/routes/admin/index.tsx", change: "removed" };
    const replacedRow = { ...createdRow, path: "src/routes/index.tsx", change: "replaced" };
    const write = {
      status: "saved",
      modules: [replacedRow, removedRow],
      entries: [{ index: 0, outcome: "changed" }],
    };
    expect(texts(write).slice(1)).toEqual([
      "src/routes/index.tsx  3 lines, replaced, 30 bytes, generated",
      "src/routes/admin/index.tsx  removed\n*** Delete File: src/routes/admin/index.tsx",
    ]);
    expect(texts({ status: "saved", modules: [replacedRow] })[1]).toBe(
      "src/routes/index.tsx  3 lines, replaced, 30 bytes, showing 1-2, continues\n" +
        "*** Add File: src/routes/index.tsx\n+const a = 1;\n+const b = 2;",
    );
    expect(texts({ outcome: "previewed", modules: [removedRow] })[1]).toBe(
      "src/routes/admin/index.tsx  removed",
    );
  });

  test("a created module of a result without entries, an apply_patch, still shows its text", () => {
    expect(texts({ status: "saved", modules: [createdRow] })[1]).toBe(addedText);
    expect(texts({ outcome: "changed", modules: [createdRow] })[1]).toBe(addedText);
  });
});

describe("the site lists a model reads of a node or attachments read", () => {
  const roster = `b3:${"1".repeat(32)}`;
  const page = `${roster}:src/routes/tasks/[id].tsx`;
  const filters = `${roster}:src/components/task-filters.tsx`;
  /** A short handle as a read prints it in the block of `base`: with its handle's `@` tag. */
  const tagged = (base: string) => (rest: string) =>
    `${rest}@${authoredSiteHandleTag(`${base}${rest}`)}`;
  const [P, F] = [tagged(page), tagged(filters)];
  const texts = (value: unknown) => modelToolContentV1(value).map((block) => block.text);
  const node = { id: "decl:routes/tasks/[id]#TaskPage", kind: "screen" };
  const read = (lists: Record<string, unknown>) => ({
    outcome: "read",
    node,
    edges: [],
    sites: [`${page}#TaskPage:s0`],
    ...lists,
  });
  const element = (address: string, head: unknown, parent?: string, direct = true) => ({
    address,
    head,
    ...(parent === undefined ? {} : { parent }),
    direct: parent !== undefined && direct,
  });
  const binding = (modulePath: string, localName: string) => ({
    scope: "module",
    modulePath,
    localName,
  });

  test("a node read prints each list as one block per base, its rows by short handle", () => {
    const elements = [
      element(`${page}#TaskPage:s1`, { kind: "fragment" }),
      element(`${page}#TaskPage:s2`, { kind: "intrinsic", tag: "header" }, `${page}#TaskPage:s1`),
      element(
        `${page}#TaskPage:s3`,
        { kind: "control-flow", binding: "Show" },
        `${page}#TaskPage:s2`,
        false,
      ),
      element(
        `${page}#TaskPage:s4`,
        { kind: "component", binding: binding("src/routes/tasks/[id].tsx", "RecordList") },
        `${page}#TaskPage:s1`,
      ),
      element(
        `${page}#TaskPage:s5`,
        { kind: "component", binding: binding("src/components/task-filters.tsx", "TaskFilters") },
        `${page}#TaskPage:s1`,
      ),
      element(`${filters}#TaskFilters:s1`, { kind: "intrinsic", tag: "form" }),
      element(
        `${filters}#TaskFilters:s2`,
        { kind: "lexical", name: "Field", members: ["Input"] },
        `${filters}#TaskFilters:s1`,
      ),
      element(
        `${page}#TaskPage:s6`,
        {
          kind: "component",
          binding: {
            scope: "component",
            modulePath: "src/routes/tasks/[id].tsx",
            componentName: "TaskPage",
            localName: "Row",
          },
          members: ["Cell"],
        },
        `${page}#TaskPage:s1`,
      ),
    ];
    const value = read({
      counts: { elements: 8, values: 2, locals: 1 },
      elements,
      values: [
        { address: `${page}:s7`, names: ["pageSize"], form: "const", value: 20 },
        {
          address: `${page}#TaskPage:s8`,
          names: ["filter", "setFilter"],
          form: "signal",
          value: 'a "b"',
        },
      ],
      locals: [{ address: `${page}#TaskPage:s9`, names: ["filtered"] }],
    });
    const [json, ...blocks] = texts(value);
    expect(JSON.parse(json!)).toEqual({
      outcome: "read",
      node,
      edges: [],
      sites: [`${page}#TaskPage:s0`],
      counts: { elements: 8, values: 2, locals: 1 },
    });
    expect(blocks).toEqual([
      [
        `elements ${page}`,
        `${P("#TaskPage:s1")} <>`,
        `${P("#TaskPage:s2")} header in ${P("#TaskPage:s1")}`,
        `${P("#TaskPage:s3")} Show in ${P("#TaskPage:s2")}, not direct`,
        `${P("#TaskPage:s4")} RecordList in ${P("#TaskPage:s1")}`,
        `${P("#TaskPage:s5")} TaskFilters from src/components/task-filters.tsx in ${P("#TaskPage:s1")}`,
        `${P("#TaskPage:s6")} Row.Cell from src/routes/tasks/[id].tsx#TaskPage in ${P("#TaskPage:s1")}`,
      ].join("\n"),
      [
        `elements ${filters}`,
        `${F("#TaskFilters:s1")} form`,
        `${F("#TaskFilters:s2")} Field.Input (lexical) in ${F("#TaskFilters:s1")}`,
      ].join("\n"),
      [
        `values ${page}`,
        `${P(":s7")} const pageSize = 20`,
        `${P("#TaskPage:s8")} signal filter, setFilter = "a \\"b\\""`,
      ].join("\n"),
      [`locals ${page}`, `${P("#TaskPage:s9")} filtered`].join("\n"),
    ]);
    // Base and short handle join to the handle the structured result keeps.
    const [base, short] = [blocks[0]!.split("\n")[0]!.slice("elements ".length), P("#TaskPage:s2")];
    expect(joinAuthoredSiteHandle(base, short)).toEqual({
      ok: true,
      handle: elements[1]!.address,
    });
    // A recovery's nested write result is no node read; a list in the JSON stays there.
    expect(
      JSON.parse(texts({ outcome: "recovered", result: { outcome: "changed", elements } })[0]!),
    ).toMatchObject({ result: { elements } });
  });

  test("a list with an address that has no handle stays in the JSON", () => {
    const object = {
      rosterId: roster,
      ref: { container: { kind: "module", modulePath: "src/a:b.tsx" }, siteId: "s1" },
    };
    const locals = [
      { address: `${page}#TaskPage:s9`, names: ["filtered"] },
      { address: object, names: ["other"] },
    ];
    const [json, ...blocks] = texts(read({ locals }));
    expect(JSON.parse(json!)).toMatchObject({ locals });
    expect(blocks).toEqual([]);
  });

  test("an attachments read prints its anchors as blocks and keeps each declaration's slot", () => {
    const anchor = {
      address: `${page}#TaskPage:s2`,
      host: `${page}#TaskPage:s0`,
      bindings: [
        { name: "row", kind: "parameter", assignable: false, position: ["0"], targetable: true },
      ],
      operations: [{ kind: "insert-after", placement: "static-sibling", supported: true }],
    };
    const value = {
      outcome: "attachments",
      node: node.id,
      base: { acceptedRevisionId: "r", acceptedRecordId: "c", rosterId: roster },
      declarations: [
        { declaration: "src/routes/tasks/[id].tsx#TaskPage", anchors: [anchor] },
        {
          declaration: "src/components/task-filters.tsx#TaskFilters",
          anchors: [{ ...anchor, address: `${filters}#TaskFilters:s1`, host: null, bindings: [] }],
        },
      ],
    };
    const [json, ...blocks] = texts(value);
    expect(JSON.parse(json!).declarations).toEqual([
      { declaration: "src/routes/tasks/[id].tsx#TaskPage" },
      { declaration: "src/components/task-filters.tsx#TaskFilters" },
    ]);
    const operations = JSON.stringify(anchor.operations);
    expect(blocks).toEqual([
      `anchors ${page}\n${P("#TaskPage:s2")} {"bindings":[{"assignable":false,"kind":"parameter","name":"row","position":["0"],"targetable":true}],"host":"${P("#TaskPage:s0")}","operations":${operations}}`,
      `anchors ${filters}\n${F("#TaskFilters:s1")} {"bindings":[],"host":null,"operations":${operations}}`,
    ]);
    // One declaration's anchor without a handle keeps every declaration whole in the JSON.
    const object = {
      rosterId: roster,
      ref: { container: { kind: "module", modulePath: "src/a:b.tsx" }, siteId: "s1" },
    };
    const declarations = [
      value.declarations[0]!,
      { declaration: "src/a:b.tsx#B", anchors: [{ ...anchor, address: object, host: null }] },
    ];
    const [whole, ...none] = texts({ ...value, declarations });
    expect(JSON.parse(whole!).declarations).toEqual(declarations);
    expect(none).toEqual([]);
  });

  test("a parent or host under another base prints whole", () => {
    const [, elements] = texts(
      read({
        elements: [
          element(
            `${filters}#TaskFilters:s3`,
            { kind: "intrinsic", tag: "form" },
            `${page}#TaskPage:s1`,
          ),
        ],
      }),
    );
    expect(elements).toBe(
      `elements ${filters}\n${F("#TaskFilters:s3")} form in ${page}#TaskPage:s1`,
    );
    const [, anchors] = texts({
      outcome: "attachments",
      node: node.id,
      declarations: [
        {
          declaration: "src/components/task-filters.tsx#TaskFilters",
          anchors: [
            {
              address: `${filters}#TaskFilters:s1`,
              host: `${page}#TaskPage:s0`,
              bindings: [],
              operations: [],
            },
          ],
        },
      ],
    });
    expect(anchors).toBe(
      `anchors ${filters}\n${F("#TaskFilters:s1")} {"bindings":[],"host":"${page}#TaskPage:s0","operations":[]}`,
    );
  });

  test("a paged read prints the page's rows; its counts and continuation stay in the JSON", () => {
    const continuation = { node: node.id, elements: true, cursor: "ap1_x" };
    const [json, ...blocks] = texts(
      read({
        counts: { elements: 8, values: 0, locals: 0 },
        elements: [
          element(`${page}#TaskPage:s1`, { kind: "fragment" }),
          element(
            `${page}#TaskPage:s2`,
            { kind: "intrinsic", tag: "header" },
            `${page}#TaskPage:s1`,
          ),
        ],
        continuation,
      }),
    );
    expect(JSON.parse(json!)).toMatchObject({
      counts: { elements: 8, values: 0, locals: 0 },
      continuation,
    });
    expect(JSON.parse(json!)).not.toHaveProperty("elements");
    expect(blocks).toEqual([
      `elements ${page}\n${P("#TaskPage:s1")} <>\n${P("#TaskPage:s2")} header in ${P("#TaskPage:s1")}`,
    ]);
  });
});

describe("SDK validation of owned domain result families", () => {
  test("target search returns bounded exact previews for long source lines through the SDK", async () => {
    const candidate = readFileSync(
      new URL("./fixtures/search-long-line/App.tsx.txt", import.meta.url),
      "utf8",
    );
    const query = "row.data.includes";
    const cases = [
      candidate,
      `${query}${"🌳é".repeat(1600)}${query}\r\nshort ${query}\n`,
      `${"🌳é".repeat(900)}${query}${"é🌳".repeat(900)}`,
    ];
    for (const sourceText of cases) {
      const target = { kind: "project" } as const;
      const basis = { kind: "project", snapshot } as const;
      const host: SourceTargetToolHostV1 = {
        observe: async () => ({
          target,
          basis,
          draftBasis: basis,
          draft: { generation: 1, dirty: true, invalidated: false },
          files: [{ path: "src/App.tsx", source: sourceText }],
          acceptedFiles: [],
        }),
        mutate: async () => {
          throw new Error("search must not mutate source");
        },
        recover: async () => null,
      };
      await withClient(createSourceTargetToolSurfaceV1({ host }), async (client) => {
        let cursor: string | undefined;
        const columns: number[] = [];
        do {
          const result = await call(client, "source_search", {
            target,
            query,
            limit: 1,
            ...(cursor === undefined ? {} : { cursor }),
          });
          expect(result).toMatchObject({
            outcome: "searched",
            basis,
            draftBasis: basis,
            draft: { generation: 1, dirty: true, invalidated: false },
            diagnostics: [],
          });
          if (
            result === null ||
            typeof result !== "object" ||
            !("rows" in result) ||
            !Array.isArray(result.rows) ||
            !("nextCursor" in result)
          )
            throw new Error("missing search rows");
          expect(result.rows).toHaveLength(1);
          const row = result.rows[0];
          const line = sourceText.split(/\r\n|\r|\n/u)[row.line - 1]!;
          expect(row.contentHash).toBe(sourceContentHashSync(new TextEncoder().encode(sourceText)));
          expect(line.slice(row.column - 1, row.endColumn - 1)).toBe(query);
          expect(row.preview.text).toBe(
            line.slice(row.preview.startColumn - 1, row.preview.endColumn - 1),
          );
          expect(row.preview.text.isWellFormed()).toBe(true);
          expect(Buffer.byteLength(row.preview.text)).toBeLessThanOrEqual(
            PATCH_LIMITS_V1.searchPreviewUtf8Bytes,
          );
          expect(row.preview.startColumn).toBeLessThanOrEqual(row.column);
          expect(row.preview.endColumn).toBeGreaterThanOrEqual(row.endColumn);
          expect(row.preview.completeLine).toBe(
            Buffer.byteLength(line) <= PATCH_LIMITS_V1.searchPreviewUtf8Bytes,
          );
          columns.push(row.column);
          if (result.nextCursor !== null && typeof result.nextCursor !== "string")
            throw new Error("invalid cursor");
          cursor = result.nextCursor ?? undefined;
        } while (cursor !== undefined);
        expect(columns).toEqual(
          sourceText
            .split(/\r\n|\r|\n/u)
            .flatMap((line) =>
              [...line.matchAll(/row\.data\.includes/gu)].map((match) => match.index + 1),
            ),
        );
      });
    }
  });

  test("standard target tools validate project and program-scoped program domains through the real SDK", async () => {
    const draft = { generation: 0, dirty: false, invalidated: false };
    let corrupt = false;
    const host: SourceTargetToolHostV1 = {
      async observe(target) {
        const basis: SourceTargetBasisV1 =
          target.kind === "project"
            ? { kind: "project", snapshot }
            : { kind: "program", intent: "create", head: null };
        return {
          target,
          basis,
          draftBasis: basis,
          draft: { ...draft, generation: corrupt ? -1 : 0 },
          files: [{ path: "src/main.ts", source: new TextDecoder().decode(bytes) }],
          acceptedFiles: [],
        };
      },
      async mutate(target, request) {
        return {
          revision: 1,
          target: ownSourceTargetV1(target),
          basis: request.basis!,
          status: "drafted",
          draft: { ...draft, dirty: true },
          diagnostics: [],
        };
      },
      recover: async () => null,
      preview: async (target, request) => ({
        revision: 1,
        target,
        basis: request.basis,
        draft,
        outcome: "unchanged",
        diagnostics: [],
      }),
    };
    const project = { kind: "project" } as const;
    await withClient(createSourceTargetToolSurfaceV1({ host }), async (client) => {
      expect(
        await call(client, "source_read", {
          target: project,
          selections: [{ path: "src/main.ts" }],
        }),
      ).toMatchObject({
        target: project,
        basis: { kind: "project", snapshot },
        rows: [{ text: new TextDecoder().decode(bytes) }],
      });
      expect(await call(client, "source_read", { selections: [] })).toMatchObject({
        outcome: "refused",
      });
      corrupt = true;
      await expect(
        client.callTool({ name: "source_list", arguments: { target: project }, _meta: meta }),
      ).rejects.toBeInstanceOf(McpError);
      corrupt = false;
    });
    const program = { kind: "program", programId: "structured-program" } as const;
    const basis = { kind: "program", intent: "create", head: null } as const;
    // A program conversation's scope: an omitted target is its program.
    await withClient(
      createSourceTargetToolSurfaceV1({
        host,
        scope: { defaultTarget: program, projectTarget: true, admit: async () => undefined },
      }),
      async (client) => {
        expect(await call(client, "source_edit", { files: [], basis })).toMatchObject({
          target: program,
          basis,
          status: "drafted",
          draft: { dirty: true },
        });
        expect(await call(client, "recover_write", {})).toEqual({
          revision: 1,
          target: program,
          outcome: "unknown-invocation",
          result: null,
        });
        // The MCP client validates this against source_edit's own output schema.
        expect(await call(client, "source_edit", { dryRun: true, files: [], basis })).toMatchObject(
          {
            target: program,
            basis,
            outcome: "unchanged",
          },
        );
      },
    );
  });

  test("rejects invalid identities, unsafe counts and invalid range minima across result families", async () => {
    const acceptedHead = {
      sessionId: head.sessionId,
      walEpoch: head.walEpoch,
      seq: head.seq,
      normalizedProjectId: head.projectId,
    };
    const diagnostics = { items: [], omittedCount: 0 };
    const listed = {
      protocolRevision: 2,
      outcome: "listed",
      acceptedHead,
      files: [
        {
          path: "src/main.ts",
          utf8Bytes: bytes.length,
          logicalLines: 1,
          contentHash: source.files[0]!.contentHash,
        },
      ],
      diagnostics,
      nextCursor: null,
    };
    const unchanged = {
      protocolRevision: 2,
      outcome: "unchanged",
      acceptedHead,
      sourceChanged: false,
      files: [{ path: "src/main.ts", state: "present", contentHash: source.files[0]!.contentHash }],
      changed: { created: [], updated: [], deleted: [] },
      diagnostics,
    };
    const cases: readonly {
      name: string;
      schema: object;
      value: unknown;
      corruptions: readonly [string, unknown][];
    }[] = [
      {
        name: "source3",
        schema: LIST_SOURCE_RESULT_SCHEMA_V3,
        value: { ...listed, protocolRevision: 3, view: "accepted" },
        corruptions: [
          ["files.0.utf8Bytes", 0.5],
          ["acceptedHead.seq", -1],
          ["acceptedHead.seq", -1.5],
          ["acceptedHead.seq", Number.MAX_SAFE_INTEGER + 1],
          ["acceptedHead.sessionId", ""],
          ["acceptedHead.sessionId", "x".repeat(257)],
          ["acceptedHead.walEpoch", ""],
          ["files.0.path", ""],
          ["files.0.path", "x".repeat(513)],
          ["files.0.utf8Bytes", -1],
          ["files.0.logicalLines", -2],
          ["diagnostics.omittedCount", -1],
        ],
      },
      {
        name: "read3",
        schema: READ_SOURCE_RESULT_SCHEMA_V3,
        value: {
          protocolRevision: 3,
          view: "accepted",
          outcome: "read",
          acceptedHead,
          diagnostics,
          nextCursor: null,
          rows: [
            {
              path: "src/main.ts",
              startLine: 1,
              endLine: 0,
              endOfFile: true,
              text: "",
              contentHash: source.files[0]!.contentHash,
            },
          ],
        },
        corruptions: [
          ["rows.0.startLine", 0],
          ["rows.0.endLine", -1],
        ],
      },
      {
        name: "search3",
        schema: SEARCH_SOURCE_RESULT_SCHEMA_V3,
        value: {
          protocolRevision: 3,
          view: "accepted",
          outcome: "searched",
          acceptedHead,
          diagnostics,
          nextCursor: null,
          stoppedBy: "none",
          matches: [
            {
              path: "src/main.ts",
              line: 1,
              column: 1,
              endColumn: 2,
              contentHash: source.files[0]!.contentHash,
              preview: { text: "x", startColumn: 1, endColumn: 2, completeLine: true },
            },
          ],
        },
        corruptions: [
          ["matches.0.line", 0],
          ["matches.0.column", 0],
          ["matches.0.preview.startColumn", 0],
        ],
      },
      {
        name: "mutation2",
        schema: AUTHORING_MUTATION_RESULT_SCHEMA_V2,
        value: unchanged,
        corruptions: [
          ["acceptedHead.seq", 0.5],
          ["files.0.path", ""],
          ["diagnostics.omittedCount", -1],
        ],
      },
      {
        name: "history",
        schema: READ_HISTORY_RESULT_SCHEMA_V1,
        value: {
          revision: 2,
          outcome: "served",
          value: { observationVersion: 0, order: "newest-first", entries: [], nextCursor: null },
        },
        corruptions: [
          ["value.observationVersion", -1],
          ["value.observationVersion", 0.5],
        ],
      },
      {
        name: "program",
        schema: PROGRAM_SUBMIT_RESPONSE_SCHEMA_V1,
        value: {
          revision: 1,
          outcome: "served",
          value: {
            kind: "unsettled",
            programId: "program",
            diagnostics: [
              {
                code: "KST_PROGRAM_SAVE_UNSETTLED",
                fault: "system",
                message: "unsettled",
                repair: { id: "resolve-managed-submission" },
              },
            ],
          },
        },
        corruptions: [
          ["value.programId", ""],
          ["value.programId", "UPPER"],
        ],
      },
      {
        name: "created-noticed",
        schema: DATA_CREATE_RESULT_SCHEMA_V1,
        value: {
          revision: 1,
          outcome: "created",
          collection: "orders",
          ids: ["a"],
          notices: [NOTICE],
        },
        corruptions: [
          ["notices", []],
          ["notices.0.code", "not a code"],
        ],
      },
      {
        name: "create-refused-noticed",
        schema: DATA_CREATE_RESULT_SCHEMA_V1,
        value: {
          revision: 1,
          outcome: "refused",
          diagnostics: [{ code: "KST_REFERENCE_CONSTRAINT_VIOLATED", fault: "user", message: "x" }],
          notices: [NOTICE],
        },
        corruptions: [["notices", []]],
      },
      {
        name: "held-noticed",
        schema: CLEANUP_RESULT_SCHEMA_V1,
        value: {
          revision: 1,
          outcome: "declined",
          operationId: "dbc1_x",
          preview: null,
          diagnostics: [],
          notices: [NOTICE],
        },
        corruptions: [["notices", []]],
      },
      {
        name: "unmatched",
        schema: CLEANUP_RESULT_SCHEMA_V1,
        value: {
          revision: 1,
          outcome: "completed",
          operationId: null,
          preview: null,
          diagnostics: [],
          notices: [dataChangeNoMatchNoticeV1("data_update", "volunteers", {})],
          matched: 0,
        },
        corruptions: [["matched", 1]],
      },
    ];
    let result: unknown;
    const specs = cases.map((row) => ({
      name: row.name,
      description: row.name,
      inputSchema: { type: "object" },
      outputSchema: row.schema,
    }));
    await withClient(
      { specs, has: (name) => specs.some((spec) => spec.name === name), call: async () => result },
      async (client) => {
        for (const row of cases) {
          result = row.value;
          await expect(
            client.callTool({ name: row.name, _meta: meta }),
            row.name,
          ).resolves.toMatchObject({ structuredContent: row.value });
          for (const [path, invalid] of row.corruptions) {
            const copy: Record<string, unknown> = JSON.parse(JSON.stringify(row.value));
            const keys = path.split(".");
            let target: Record<string, unknown> = copy;
            for (const key of keys.slice(0, -1)) target = target[key] as Record<string, unknown>;
            target[keys.at(-1)!] = invalid;
            result = copy;
            await expect(
              client.callTool({ name: row.name, _meta: meta }),
              `${row.name}.${path}`,
            ).rejects.toBeInstanceOf(McpError);
          }
        }
      },
    );
  });

  const SELECTION = `aes1_b3:${"e".repeat(32)}`;
  const HEAD_REVISION = `mpr1_b3:${"a".repeat(32)}`;
  const BASE = {
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}`,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}`,
  };
  const STALE_SELECTION = {
    code: "KST_ATTACHMENT_REQUEST_STALE",
    fault: "user",
    message: "stale",
    repair: {
      id: "refresh-attachment-selection",
      params: { reason: "stale-selection", programId: "orders" },
    },
  };
  const ATTACHMENT_VIEW = {
    selectionId: SELECTION,
    declared: {
      revisionId: HEAD_REVISION,
      contract: {
        base: BASE,
        host: { container: { kind: "module", modulePath: "src/OrdersTable.tsx" }, siteId: "s1" },
        operations: [
          {
            operationId: "delete-row",
            kind: "insert-after",
            placement: "parent-tail",
            priority: 0,
            anchor: {
              container: {
                kind: "declaration",
                declaration: {
                  scope: "module",
                  modulePath: "src/OrdersTable.tsx",
                  localName: "OrdersRow",
                },
              },
              siteId: "s4",
            },
            entry: { modulePath: "karst-programs/orders/Delete.tsx", exportName: "Delete" },
            dependencies: [{ name: "editing", kind: "signal-getter", uses: ["call"] }],
          },
        ],
      },
    },
    attached: {
      revisionId: HEAD_REVISION,
      isHead: true,
      state: "suspended",
      expiresAt: null,
      qualifiedAt: BASE,
      diagnostics: [STALE_SELECTION],
      offer: {
        expectedSelectionId: SELECTION,
        expectedRevisionId: HEAD_REVISION,
        remedy: "revise",
        headRevisionId: null,
        base: { ...BASE, rosterId: `b3:${"3".repeat(32)}` },
        changes: [{ kind: "anchor", reason: "removed" }],
      },
    },
    pages: {
      status: "reported",
      clients: 1,
      running: 0,
      draining: 2,
      failing: [
        {
          phase: "effect",
          cause: "TypeError",
          owners: 1,
          code: "KST_ATTACHED_PROGRAM_OWNER_FAILED",
        },
      ],
    },
  };
  const ATTACHMENT_SUMMARY = {
    selectionId: SELECTION,
    hooks: { running: true, configured: true, restartRequired: false },
    bulkRepair: { expectedSelectionId: SELECTION, programIds: ["orders"] },
    diagnostics: [],
  };

  test("core history and program reads validate both served and request-refused responses", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined), undefined, {
      attachedPrograms: true,
    }).createSurface({
      history: async () => ({
        revision: 2,
        outcome: "served",
        value: {
          observationVersion: 0,
          order: "newest-first",
          entries: [],
          nextCursor: null,
        },
      }),
      programs: async ({ request }) =>
        (request.kind === "read" && request.query.kind === "program"
          ? {
              kind: "program",
              programId: "orders",
              head: HEAD_REVISION,
              persistence: "ephemeral",
              generation: null,
              status: null,
              runningRevisions: [HEAD_REVISION],
              attachment: ATTACHMENT_VIEW,
            }
          : {
              kind: "list",
              programs: [],
              unreadable: [],
              attachments: ATTACHMENT_SUMMARY,
            }) as never,
      attachedPrograms: async () =>
        ({
          action: "update",
          programId: "orders",
          outcome: "refused",
          selectionId: SELECTION,
          diagnostics: [STALE_SELECTION],
        }) as never,
    });
    await withClient(surface, async (client) => {
      expect(
        await call(client, "read_programs", {
          query: { kind: "program", programId: "orders" },
        }),
      ).toMatchObject({ outcome: "served", value: { attachment: ATTACHMENT_VIEW } });
      expect(
        await call(client, "attach_program", {
          action: "update",
          programId: "orders",
          expectedSelectionId: SELECTION,
        }),
      ).toMatchObject({
        outcome: "served",
        value: { outcome: "refused", diagnostics: [{ code: "KST_ATTACHMENT_REQUEST_STALE" }] },
      });
      expect(
        await call(client, "attach_program", {
          action: "invented",
          expectedSelectionId: SELECTION,
        }),
      ).toMatchObject({ outcome: "refused" });
      expect(await call(client, "read_history", { query: { kind: "revisions" } })).toMatchObject({
        outcome: "served",
        value: { order: "newest-first" },
      });
      expect(await call(client, "read_history", { query: { kind: "invented" } })).toMatchObject({
        outcome: "refused",
      });
      expect(await call(client, "read_programs", { query: { kind: "list" } })).toMatchObject({
        outcome: "served",
        value: { kind: "list" },
      });
      expect(await call(client, "read_programs", { query: { kind: "invented" } })).toMatchObject({
        outcome: "refused",
      });
    });
  });

  test("source observations validate source rows and coded narrow-selection refusals", async () => {
    const target = { kind: "project" } as const;
    const basis = { kind: "project", snapshot } as const;
    const files = [{ path: "src/main.ts", source: new TextDecoder().decode(bytes) }];
    const host: SourceTargetToolHostV1 = {
      observe: async () => ({
        target,
        basis,
        draftBasis: basis,
        draft: { generation: 1, dirty: false, invalidated: false },
        files,
        acceptedFiles: files,
      }),
      mutate: async () => {
        throw new Error("a read does not mutate");
      },
      recover: async () => null,
    };
    await withClient(createSourceTargetToolSurfaceV1({ host }), async (client) => {
      expect(
        await call(client, "source_read", { selections: [{ path: "src/main.ts" }] }),
      ).toMatchObject({ outcome: "read", rows: [{ text: new TextDecoder().decode(bytes) }] });
      expect(await call(client, "source_read", { selections: [] })).toMatchObject({
        outcome: "refused",
      });
    });
  });
});

describe("accepted admission proof in read_history", () => {
  /** The `admission` property schema of the accepted record that read_history serves. */
  function admissionSchema(schema: unknown): unknown {
    if (schema === null || typeof schema !== "object") return undefined;
    const properties = (schema as { properties?: Record<string, unknown> }).properties;
    if (properties?.admission !== undefined) return properties.admission;
    for (const value of Object.values(schema)) {
      const found = admissionSchema(value);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  test("admits a confirmed restore's row rules and refuses malformed ones", () => {
    const selected = admissionSchema(READ_HISTORY_RESULT_SCHEMA_V1);
    expect(selected).toBeDefined();
    const valid = (value: unknown) =>
      new AjvJsonSchemaValidator().getValidator(selected as never)(value).valid;
    const proof = {
      revision: 3,
      proofId: `aap3_b3:${"a".repeat(32)}`,
      preparedRevisionId: `prep3_b3:${"b".repeat(32)}`,
      assessment: {
        kind: "admission-assessment",
        admissionAssessmentId: `aa2_b3:${"c".repeat(32)}`,
      },
    };
    const misfit = "enum/todo/status/archived";
    expect(valid(proof)).toBe(true);
    expect(
      valid({
        ...proof,
        confirmationId: "restore-confirmation-v1:x",
        rowRules: [
          { misfit, action: "map-value", to: "done" },
          { misfit: "not-null/todo/due", action: "set-value", value: 1_700_000_000_000 },
          { misfit: "unique/todo/code", action: "keep-one" },
          { misfit: "enum/todo/kind/old", action: "delete-rows" },
          { misfit: "enum/todo/tags/old", action: "remove-value" },
          { misfit: "retained-collision/todo/size", action: "delete-retained-column" },
          { misfit: "removed-data/todo/", action: "delete-removed" },
        ],
      }),
    ).toBe(true);
    for (const rowRules of [
      [],
      [{ misfit, action: "map-value" }],
      [{ misfit, action: "set-value", value: null }],
      [{ misfit, action: "rename" }],
      [{ action: "delete-rows" }],
      [{ misfit, action: "delete-rows", to: "done" }],
      [{ misfit: "removed-data/todo/", action: "delete-removed", to: "done" }],
    ]) {
      expect(
        valid({ ...proof, confirmationId: "restore-confirmation-v1:x", rowRules }),
        JSON.stringify(rowRules),
      ).toBe(false);
    }
  });
});

describe("accepted record in read_history", () => {
  /** The accepted record schema read_history serves: the object with a `clientArtifactAuthorityId`. */
  function recordSchema(schema: unknown): Record<string, unknown> | undefined {
    if (schema === null || typeof schema !== "object") return undefined;
    const properties = (schema as { properties?: Record<string, unknown> }).properties;
    if (properties?.clientArtifactAuthorityId !== undefined)
      return schema as Record<string, unknown>;
    for (const value of Object.values(schema)) {
      const found = recordSchema(value);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  test("requires both artifact authority ids as canonical b3 ids", () => {
    const selected = recordSchema(READ_HISTORY_RESULT_SCHEMA_V1) as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(selected).toBeDefined();
    for (const key of ["clientArtifactAuthorityId", "serverArtifactAuthorityId"]) {
      expect(selected.required).toContain(key);
      const valid = (value: unknown) =>
        new AjvJsonSchemaValidator().getValidator(selected.properties[key] as never)(value).valid;
      expect(valid(`b3:${"a".repeat(32)}`)).toBe(true);
      for (const value of ["", `b3:${"A".repeat(32)}`, `b3:${"a".repeat(31)}`, "sha256:a", 1]) {
        expect(valid(value), `${key} ${String(value)}`).toBe(false);
      }
    }
  });
});

describe("Program create persistence", () => {
  const HEAD = `mpr1_b3:${"a".repeat(32)}` as const;
  const named = { kind: "program", programId: "orders" } as const;
  const create = { kind: "program", intent: "create", head: null } as const;
  const ephemeral = { ...create, persistence: "ephemeral" } as const;
  const update = { kind: "program", intent: "update", head: HEAD } as const;
  const context: ToolInvocationContextV1 = {
    revision: 1,
    invocationId: `ati1_b3:${"c".repeat(32)}`,
    transport: "mcp",
    attachment: { revision: 1, client: "other", key: "persistence" },
  };
  const files = [
    {
      kind: "write",
      path: "karst-programs/orders/Main.tsx",
      source: "export function Main() { return <p>x</p>; }\n",
    },
  ];

  /** A host that mints an ID for an unnamed create and reports the program's persistence. */
  function minting() {
    const calls: { target: unknown; basis: unknown }[] = [];
    const host: SourceTargetToolHostV1 = {
      observe: async () => {
        throw new Error("unused");
      },
      recover: async () => null,
      async mutate(target, request) {
        calls.push({ target, basis: request.basis });
        const minted = target.kind === "program" && target.programId === undefined;
        const persistence =
          request.basis?.kind === "program" &&
          request.basis.intent === "create" &&
          request.basis.persistence === "ephemeral"
            ? ("ephemeral" as const)
            : ("durable" as const);
        return {
          revision: 1,
          target: minted
            ? { kind: "program", programId: "unsaved-7f3a9c" }
            : ownSourceTargetV1(target),
          basis: request.basis!,
          savedBasis: update,
          status: "saved",
          draft: { generation: 1, dirty: false, invalidated: false },
          diagnostics: [],
          persistence,
          settledHead: HEAD,
          savedHead: persistence === "ephemeral" ? null : HEAD,
        } satisfies SourceTargetResultV1;
      },
    };
    return { calls, surface: createSourceTargetToolSurfaceV1({ host }) };
  }
  const refused = async (surface: ToolSurface, args: Record<string, unknown>) => {
    const value = (await surface.call("source_edit", { files, ...args }, context)) as {
      content: [{ text: string }];
    };
    const result = JSON.parse(value.content[0].text) as {
      outcome: string;
      diagnostics: { code: string; message: string; repair: unknown }[];
    };
    expect(result.outcome).toBe("refused");
    return result.diagnostics[0]!;
  };

  test("basis codecs round-trip each persistence; omission and explicit durable own as one canonical create", () => {
    const own = (basis: unknown, target: Parameters<typeof ownSourceTargetBasisV1>[1] = named) =>
      ownSourceTargetBasisV1(JSON.parse(JSON.stringify(basis)), target);
    expect(own(create)).toEqual(create);
    expect(own({ ...create, persistence: "durable" })).toEqual(create);
    expect(own(ephemeral)).toEqual(ephemeral);
    expect(own(ephemeral, { kind: "program" })).toEqual(ephemeral);
    expect(own(update)).toEqual(update);
    expect(() => own({ ...create, persistence: "unsaved" })).toThrow(/ephemeral or durable/);
    expect(() => own(create, { kind: "program" })).toThrow(
      /target\.programId is missing\. Only a source edit/,
    );
    // A host-minted target binds its ephemeral create; only a caller naming the ID refuses.
    expect(own(ephemeral, { kind: "program", programId: "unsaved-7f3a9c" })).toEqual(ephemeral);
    expect(() => ownCallerSourceTargetBasisV1(ephemeral, named)).toThrow(
      expect.objectContaining({ code: "KST_PROGRAM_PERSISTENCE_REFUSED" }),
    );
  });

  test("an update basis cannot change persistence; it is a malformed basis, not KST_PROGRAM_PERSISTENCE_REFUSED", async () => {
    expect(() => ownSourceTargetBasisV1({ ...update, persistence: "durable" }, named)).toThrow(
      /Program update cannot change persistence; save_program/,
    );
    const { calls, surface } = minting();
    const diagnostic = await refused(surface, {
      target: named,
      basis: { ...update, persistence: "ephemeral" },
    });
    expect(diagnostic).toMatchObject({
      code: "KST_SOURCE_REQUEST_INVALID",
      repair: { id: "fix-source-request", params: { reason: "request-shape" } },
    });
    expect(diagnostic.message).toMatch(/cannot change persistence/);
    expect(calls).toEqual([]);
  });

  test("an ephemeral create naming a Program ID refuses KST_PROGRAM_PERSISTENCE_REFUSED before the host", async () => {
    const { calls, surface } = minting();
    expect(await refused(surface, { target: named, basis: ephemeral })).toMatchObject({
      code: "KST_PROGRAM_PERSISTENCE_REFUSED",
      repair: {
        id: "choose-program-persistence",
        params: {
          reason: "caller-named-id",
          programId: "orders",
          requested: "ephemeral",
          actual: null,
        },
      },
    });
    // An unnamed target is only a create's: without a basis, or on an observation, it refuses.
    expect(await refused(surface, { target: { kind: "program" } })).toMatchObject({
      code: "KST_SOURCE_REQUEST_INVALID",
    });
    const read = (await surface.call(
      "source_read",
      { target: { kind: "program" }, selections: [] },
      context,
    )) as { content: [{ text: string }] };
    expect(JSON.parse(read.content[0].text)).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
    expect(calls).toEqual([]);
  });

  test("an unnamed durable create is named from its source root's slug before the host", async () => {
    const { calls, surface } = minting();
    const unnamed = { kind: "program" } as const;
    await withClient(surface, async (client) => {
      expect(
        await call(client, "source_edit", { target: unnamed, basis: create, files }),
      ).toMatchObject({ target: named, basis: create, status: "saved", persistence: "durable" });
    });
    expect(calls).toEqual([{ target: named, basis: create }]);
    // The slug is the Program ID: a second root or an invalid slug refuses, as does a mount name or an update.
    expect(
      await refused(surface, {
        target: unnamed,
        basis: create,
        files: [
          ...files,
          {
            kind: "write",
            path: "karst-programs/other/Main.tsx",
            source: "export const x = 1;\n",
          },
        ],
      }),
    ).toMatchObject({
      code: "KST_PROGRAM_SOURCE_INVALID",
      repair: { params: { reason: "outside-program", path: "karst-programs/other/Main.tsx" } },
    });
    expect(
      await refused(surface, {
        target: unnamed,
        basis: create,
        files: [{ ...files[0], path: "karst-programs/Orders/Main.tsx" }],
      }),
    ).toMatchObject({
      code: "KST_PROGRAM_SOURCE_INVALID",
      repair: { params: { reason: "invalid-path" } },
    });
    const mount = await refused(surface, {
      target: { kind: "program", name: "dashboard" },
      basis: create,
    });
    expect(mount.code).toBe("KST_SOURCE_REQUEST_INVALID");
    expect(mount.message).toMatch(
      /target\.name is a mount name and needs the ephemeral create basis/,
    );
    expect((await refused(surface, { target: unnamed, basis: update })).message).toMatch(
      /An update names the program it edits/,
    );
    expect(calls).toHaveLength(1);
  });

  test("creates with each persistence and with it omitted validate through the SDK schemas", async () => {
    const { calls, surface } = minting();
    await withClient(surface, async (client) => {
      expect(
        await call(client, "source_edit", {
          target: { kind: "program" },
          basis: ephemeral,
          files,
        }),
      ).toMatchObject({
        target: { kind: "program", programId: "unsaved-7f3a9c" },
        basis: ephemeral,
        status: "saved",
        persistence: "ephemeral",
        settledHead: HEAD,
        savedHead: null,
      });
      for (const basis of [create, { ...create, persistence: "durable" }]) {
        expect(await call(client, "source_edit", { target: named, basis, files })).toMatchObject({
          target: named,
          basis: create,
          persistence: "durable",
          settledHead: HEAD,
          savedHead: HEAD,
        });
      }
    });
    expect(calls).toEqual([
      { target: { kind: "program" }, basis: ephemeral },
      { target: named, basis: create },
      { target: named, basis: create },
    ]);
  });
});

describe("source text capacity after structured framing", () => {
  test("a codec-owned mutation near the old text limit retains its complete source context", () => {
    const mutation = (length: number) => {
      const text = "x".repeat(length);
      const contentHash = sourceContentHashSync(new TextEncoder().encode(text));
      return {
        protocolRevision: 2,
        outcome: "unchanged",
        sourceChanged: false,
        acceptedHead: {
          sessionId: head.sessionId,
          walEpoch: head.walEpoch,
          seq: 0,
          normalizedProjectId: head.projectId,
        },
        files: [{ path: "src/main.ts", state: "present", contentHash }],
        changed: { created: [], updated: [], deleted: [] },
        diagnostics: { items: [], omittedCount: 0 },
        sourceContext: [{ path: "src/main.ts", text, contentHash, coverage: { kind: "file" } }],
      };
    };
    const capacity =
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes -
      authoringResultMcpWrapperBytes(mutation(0));
    const owned = ownAuthoringMutationResultV2(mutation(capacity));
    expect(authoringResultMcpWrapperBytes(owned)).toBe(
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes,
    );
    const framed = jsonDomainMcpResultV1(owned);
    expect(framed.structuredContent).toEqual(owned);
    expect(JSON.parse(framed.content[0].text)).toEqual(owned);
    expect(Buffer.byteLength(canonicalJson(framed))).toBeLessThanOrEqual(
      AUTHORING_RESULT_LIMITS_V2.completeMcpResultUtf8Bytes,
    );
    expect(() => ownAuthoringMutationResultV2(mutation(capacity + 1))).toThrow(
      AuthoringResultBoundError,
    );
  });

  test("escaped and multibyte near-limit payloads retain identical domain data", () => {
    for (const unit of ["x", '"\\n', "é🌳"]) {
      let low = 0;
      let high = 65_536;
      const domain = (length: number) => ({ outcome: "read", text: unit.repeat(length) });
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (
          authoringResultMcpWrapperBytes(domain(middle)) <=
          AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes
        )
          low = middle;
        else high = middle - 1;
      }
      const payload = domain(low);
      const framed = jsonDomainMcpResultV1(payload);
      expect(framed.content[0].text).toBe(canonicalJson(payload));
      expect(framed.structuredContent).toEqual(payload);
      expect(Buffer.byteLength(canonicalJson(framed))).toBeLessThanOrEqual(
        AUTHORING_RESULT_LIMITS_V2.completeMcpResultUtf8Bytes,
      );
      expect(() => jsonDomainMcpResultV1(domain(low + 1))).toThrow(/exceeds/u);
    }
  });
});

describe("declared renames on apply_patch and accept_draft", () => {
  const project = { kind: "project" } as const;
  const context: ToolInvocationContextV1 = {
    revision: 1,
    invocationId: `ati1_b3:${"c".repeat(32)}`,
    transport: "mcp",
    attachment: { revision: 1, client: "other", key: "renames" },
  };
  const basis = { kind: "project", snapshot } as unknown as SourceTargetBasisV1;
  const question = {
    id: "rename/field/Todo/title",
    kind: "field",
    entity: "Todo",
    from: "title",
    options: [{ action: "rename", to: "name" }, { action: "unrelated" }],
  };
  /** A host that records each mutation and asks one rename question until a declaration arrives. */
  function renaming() {
    const requests: Parameters<SourceTargetToolHostV1["mutate"]>[1][] = [];
    const host: SourceTargetToolHostV1 = {
      observe: async () => {
        throw new Error("unused");
      },
      recover: async () => null,
      async mutate(_target, request) {
        requests.push(request);
        const asked = request.renames === undefined && request.renameAnswers === undefined;
        return {
          revision: 1,
          target: project,
          basis,
          status: asked ? "confirmation-required" : "saved",
          draft: { generation: 1, dirty: asked, invalidated: false },
          diagnostics: [],
          ...(asked
            ? {
                confirmation: {
                  operationId: "op",
                  assessmentId: `aa2_b3:${"f".repeat(32)}`,
                  reasons: [],
                  renameQuestions: [question],
                },
              }
            : { savedBasis: basis }),
        } as SourceTargetResultV1;
      },
    };
    return { requests, surface: createSourceTargetToolSurfaceV1({ host }) };
  }

  test("a confirmation listing renameQuestions validates, and accept_draft's declarations reach the host canonical", async () => {
    const { requests, surface } = renaming();
    await withClient(surface, async (client) => {
      expect(await call(client, "accept_draft", {})).toMatchObject({
        status: "confirmation-required",
        confirmation: { renameQuestions: [question] },
      });
      expect(
        await call(client, "accept_draft", {
          fieldRenames: [
            { entity: "Todo", from: "z", to: "y" },
            { entity: "Todo", from: "title", to: "name" },
          ],
          entityRenames: [{ from: "Task", to: "Job" }],
        }),
      ).toMatchObject({ status: "saved" });
    });
    // Entity renames first, then field renames by collection and name: the order an agent wrote does not matter.
    expect(requests[1]).toMatchObject({
      operation: "accept-draft",
      renames: [
        { kind: "entity", from: "Task", to: "Job" },
        { kind: "field", entity: "Todo", from: "title", to: "name" },
        { kind: "field", entity: "Todo", from: "z", to: "y" },
      ],
    });
  });

  test("a confirmation's prefilledChoices validate beside misfits, and a choice outside the actions fails the output schema", async () => {
    const misfit = {
      id: "enum/todo/status/archived",
      kind: "enum",
      entity: "todo",
      field: "status",
      value: "archived",
      rows: 3,
      options: [{ action: "delete-rows", rows: 3 }],
    };
    const asking = (prefilledChoices: unknown): ToolSurface => {
      const host: SourceTargetToolHostV1 = {
        observe: async () => {
          throw new Error("unused");
        },
        recover: async () => null,
        mutate: async () =>
          ({
            revision: 1,
            target: project,
            basis,
            status: "confirmation-required",
            draft: { generation: 1, dirty: true, invalidated: false },
            diagnostics: [],
            confirmation: {
              operationId: "op",
              assessmentId: `aa2_b3:${"f".repeat(32)}`,
              reasons: [],
              misfits: [misfit],
              prefilledChoices,
            },
          }) as unknown as SourceTargetResultV1,
      };
      return createSourceTargetToolSurfaceV1({ host });
    };
    const chosen = { [misfit.id]: { action: "delete-rows" } };
    await withClient(asking(chosen), async (client) => {
      expect(await call(client, "accept_draft", {})).toMatchObject({
        confirmation: { prefilledChoices: chosen },
      });
    });
    for (const bad of [
      { [misfit.id]: { action: "rename", to: "x" } },
      { [misfit.id]: { action: "delete-rows", rows: 3 } },
      {},
    ]) {
      await withClient(asking(bad), async (client) => {
        await expect(
          client.callTool({ name: "accept_draft", arguments: {}, _meta: meta }),
        ).rejects.toBeInstanceOf(McpError);
      });
    }
  });

  test("apply_patch takes declarations beside its envelope; a malformed one refuses KST_SHAPE_RENAMES_INVALID before the host", async () => {
    const { requests, surface } = renaming();
    const patch = "*** Begin Patch\n*** Add File: src/x.ts\n+export const x = 1;\n*** End Patch";
    await surface.call(
      "apply_patch",
      { patch, fieldRenames: [{ entity: "Todo", from: "title", to: "name" }] },
      context,
    );
    expect(requests[0]).toMatchObject({
      renames: [{ kind: "field", entity: "Todo", from: "title", to: "name" }],
    });
    expect(requests[0]!.request).toEqual({ patch });
    const value = (await surface.call(
      "accept_draft",
      { fieldRenames: [{ entity: "Todo", from: "title" }] },
      context,
    )) as { content: [{ text: string }] };
    expect(JSON.parse(value.content[0].text)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SHAPE_RENAMES_INVALID",
          repair: { id: "fix-shape-rename-declaration", params: { reason: "malformed" } },
        },
      ],
    });
    expect(requests).toHaveLength(1);
  });

  test("accept_draft takes the answers map restore takes, unrelated included; a malformed one refuses KST_SHAPE_RENAMES_INVALID before the host", async () => {
    const { requests, surface } = renaming();
    await withClient(surface, async (client) => {
      expect(
        await call(client, "accept_draft", { renames: { [question.id]: { action: "unrelated" } } }),
      ).toMatchObject({ status: "saved" });
    });
    expect(requests[0]).toMatchObject({
      operation: "accept-draft",
      renameAnswers: { [question.id]: { action: "unrelated" } },
    });
    expect(requests[0]).not.toHaveProperty("renames");
    const value = (await surface.call(
      "accept_draft",
      { renames: { [question.id]: { action: "rename" } } },
      context,
    )) as { content: [{ text: string }] };
    expect(JSON.parse(value.content[0].text)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_SHAPE_RENAMES_INVALID", repair: { params: { reason: "malformed" } } },
      ],
    });
    expect(requests).toHaveLength(1);
  });

  test("accept_draft takes revision metadata as source_edit does and hands it to the host", async () => {
    const { requests, surface } = renaming();
    const metadata = { title: "Build a todo app", description: null, milestoneId: null };
    await withClient(surface, async (client) => {
      await call(client, "accept_draft", { metadata });
    });
    expect(requests[0]).toMatchObject({ operation: "accept-draft", metadata });
    const value = (await surface.call("accept_draft", { metadata: { summary: "x" } }, context)) as {
      content: [{ text: string }];
    };
    expect(JSON.parse(value.content[0].text)).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
    expect(requests).toHaveLength(1);
  });
});

describe("rendered on a saved project result", () => {
  const project = { kind: "project" } as const;
  const basis = { kind: "project", snapshot } as const;
  const draft = { generation: 1, dirty: false, invalidated: false };
  const saved = (fields: Record<string, unknown> = {}) => ({
    revision: 1,
    target: project,
    basis,
    status: "saved",
    draft,
    savedBasis: basis,
    diagnostics: [],
    paths: ["src/app.tsx"],
    ...fields,
  });
  const ran = (edit: unknown) => ({
    revision: 1,
    target: project,
    basis,
    draftBasis: basis,
    draft,
    diagnostics: [],
    outcome: "ran",
    rows: [{ stdout: "", stderr: "", exitCode: 0, truncated: false, edit }],
  });
  const recovered = (result: unknown) => ({
    revision: 1,
    target: project,
    outcome: "recovered",
    result,
  });
  const page = (fields: Record<string, unknown> = {}) => ({
    route: "/tasks",
    update: "in-place",
    shows: ["src/app.tsx"],
    failures: [],
    ...fields,
  });
  const failure = {
    component: "src/app.tsx#Board",
    code: "KST_AUTHORED_CODE_FAILED",
    cause: "KST_INTERPRETED_FORM_UNSUPPORTED",
    message: "board is undefined",
  };
  const outcomes: readonly (readonly [string, Record<string, unknown>])[] = [
    ["shown", { outcome: "shown", pages: [page()] }],
    [
      "partly-shown",
      {
        outcome: "partly-shown",
        pages: [page({ update: "reloaded", loading: 1 })],
        notShown: ["src/b.tsx"],
        omitted: { notShown: 2 },
      },
    ],
    [
      "failed",
      {
        outcome: "failed",
        pages: [{ update: "kept-previous", shows: [], failures: [failure] }],
        serverFailures: [{ entry: "src/server/tasks.ts#list", text: "boom" }],
        omitted: { pages: 1, shows: 1, failures: 3, serverFailures: 2 },
      },
    ],
    // Managed reads the host could not serve (BUGS #1615) or reach (BUGS #6606): the page failed,
    // Karst's fault.
    [
      "failed on a host fault",
      {
        outcome: "failed",
        pages: [
          page({
            failures: [
              {
                component: "src/app.tsx#Board",
                code: "KST_QUERY_PRODUCER_INVARIANT_BROKEN",
                cause: "KST_QUERY_HOST_AUTHORITY_FAILED",
                message: "managed query key matches no admitted producer",
                fault: "system",
              },
              {
                component: "src/app.tsx#Header",
                code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
                message: "server-operation transport failed with an unknown acceptance outcome",
                fault: "system",
              },
            ],
          }),
        ],
        serverFailures: [
          { entry: "src/server/tasks.ts#list", text: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN" },
        ],
      },
    ],
    [
      "not-observed",
      {
        outcome: "not-observed",
        reason: "timeout",
        pages: [{ update: "no-report", shows: [], failures: [] }],
        notShown: ["src/app.tsx"],
      },
    ],
    // A component Karst's preview lock refused: listed under the lock's code, failing nothing.
    [
      "preview-lock",
      {
        outcome: "not-observed",
        reason: "preview-lock",
        pages: [
          page({
            failures: [
              {
                component: "src/app.tsx#Board",
                code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
                message: "this request did not reach the app's data… reason=preview-in-progress",
                fault: "user",
              },
            ],
          }),
        ],
        notShown: ["src/app.tsx"],
      },
    ],
    [
      "no-component",
      {
        outcome: "not-observed",
        reason: "no-component",
        pages: [{ update: "in-place", shows: [], failures: [] }],
      },
    ],
    [
      "not-served, with the hold",
      {
        outcome: "not-observed",
        reason: "not-served",
        held: { code: "KST_AUTHORING_STOPPED", message: "Delivery held: the host did not start" },
      },
    ],
    [
      "not-shown, with the routes to observe",
      {
        outcome: "not-observed",
        reason: "not-shown",
        pages: [page({ shows: [] })],
        notShown: ["src/routes/settings.tsx", "src/header.tsx"],
        observe: { routes: ["/settings", "/tasks", "/", "/about"] },
      },
    ],
    [
      "partly-shown, with no route to name",
      {
        outcome: "partly-shown",
        pages: [page()],
        notShown: ["src/b.tsx"],
        observe: { routes: [] },
      },
    ],
  ];
  /** The write tools that save, each answering what the test sets, under its own output schema. */
  const writes = ["apply_patch", "source_edit", "application_write", "accept_draft", "bash"];
  const tools = [...writes, "recover_write"];
  const surfaceAnswering = (answer: (name: string) => unknown): ToolSurface => {
    const specs = tools.map((name) => ({
      name,
      description: name,
      inputSchema: { type: "object" },
      outputSchema: SOURCE_TARGET_RESULT_SCHEMAS_V1[name]!,
    }));
    return {
      specs,
      has: (name) => tools.includes(name),
      call: async (name) => answer(name),
    };
  };
  const domainOf = (name: string, rendered: unknown) =>
    name === "bash"
      ? ran(saved({ rendered }))
      : name === "recover_write"
        ? recovered(saved({ rendered }))
        : saved({ rendered });
  const mutationOf = (name: string, value: Record<string, unknown>) =>
    (name === "bash"
      ? (value.rows as readonly Record<string, unknown>[])[0]!.edit
      : name === "recover_write"
        ? value.result
        : value) as Record<string, unknown>;

  test("every outcome validates through the real SDK on each write tool, and the model text carries it", async () => {
    let answer: unknown;
    await withClient(
      surfaceAnswering(() => answer),
      async (client) => {
        for (const name of tools)
          for (const [label, rendered] of outcomes) {
            answer = framedSourceTargetWriteResultV1(domainOf(name, rendered));
            const structured = (await call(client, name, {})) as Record<string, unknown>;
            expect(mutationOf(name, structured).rendered, `${name} ${label}`).toEqual(rendered);
            // A page's failure, system fault or not, never says stop: the write saved (BUGS #6606).
            expect(diagnosticGuideStopsV1(structured), `${name} ${label}`).toBe(false);
            // The first block is the result's JSON: rendered is in it, where the mutation is.
            const result = await client.callTool({ name, arguments: {}, _meta: meta });
            const [block] = result.content as readonly { readonly text: string }[];
            const first = JSON.parse(block!.text) as Record<string, unknown>;
            expect(mutationOf(name, first).rendered, `${name} ${label}`).toEqual(rendered);
            expect(mutationOf(name, first)).not.toHaveProperty("savedBasis");
          }
      },
    );
  });

  test("a code the write itself reports still stops, beside the same code on a page", async () => {
    const rendered = outcomes.find(([label]) => label === "failed on a host fault")![1];
    const own = {
      code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
      fault: "system",
      message: "server-operation transport failed with an unknown acceptance outcome",
      repair: { id: "report-system-fault", params: {} },
    };
    let answer: unknown;
    await withClient(
      surfaceAnswering(() => answer),
      async (client) => {
        for (const name of writes) {
          answer = framedSourceTargetWriteResultV1(
            name === "bash"
              ? ran(saved({ rendered, diagnostics: [own] }))
              : saved({ rendered, diagnostics: [own] }),
          );
          const structured = (await call(client, name, {})) as Record<string, unknown>;
          expect(structured.diagnosticGuide, name).toEqual({
            KST_SERVER_OPERATION_OUTCOME_UNKNOWN: { stop: true },
          });
        }
      },
    );
  });

  test("the field is closed: an unknown member, a partial or uncoded hold, an unknown outcome refuse", async () => {
    const corrupt: readonly (readonly [string, unknown])[] = [
      ["an unknown member", { outcome: "shown", seen: true }],
      ["an unknown page member", { outcome: "shown", pages: [page({ title: "Tasks" })] }],
      [
        "an unknown failure member",
        { outcome: "failed", pages: [page({ failures: [{ ...failure, stack: "x" }] })] },
      ],
      [
        "a failure claiming a user fault",
        { outcome: "failed", pages: [page({ failures: [{ ...failure, fault: "user" }] })] },
      ],
      [
        "a preview lock failure with a cause",
        {
          outcome: "not-observed",
          reason: "preview-lock",
          pages: [
            page({
              failures: [{ ...failure, code: "KST_PREVIEW_BLOCKS_DATA_ACCESS", fault: "user" }],
            }),
          ],
        },
      ],
      ["an unknown outcome", { outcome: "rendered" }],
      ["an unknown reason", { outcome: "not-observed", reason: "closed" }],
      ["an unknown update", { outcome: "shown", pages: [page({ update: "patched" })] }],
      [
        "a hold without its message",
        { outcome: "not-observed", reason: "not-served", held: { code: "KST_AUTHORING_STOPPED" } },
      ],
      [
        "a hold without its code",
        { outcome: "not-observed", reason: "not-served", held: { message: "x" } },
      ],
      [
        "an uncoded hold",
        { outcome: "not-observed", reason: "not-served", held: { code: "ENOENT", message: "x" } },
      ],
      [
        "a hold with another member",
        {
          outcome: "not-observed",
          reason: "not-served",
          held: { code: "KST_AUTHORING_STOPPED", message: "x", stage: "promotion-pending" },
        },
      ],
      [
        "a hold message over 240 characters",
        {
          outcome: "not-observed",
          reason: "not-served",
          held: { code: "KST_AUTHORING_STOPPED", message: "x".repeat(241) },
        },
      ],
      ["five pages", { outcome: "shown", pages: Array.from({ length: 5 }, () => page()) }],
      ["an unknown omitted count", { outcome: "shown", omitted: { routes: 1 } }],
      [
        "five routes to observe",
        { outcome: "partly-shown", observe: { routes: ["/a", "/b", "/c", "/d", "/e"] } },
      ],
      ["observe without its routes", { outcome: "partly-shown", observe: {} }],
      ["an empty route", { outcome: "partly-shown", observe: { routes: [""] } }],
      [
        "an unknown observe member",
        { outcome: "partly-shown", observe: { routes: [], tab: "tab-1" } },
      ],
      ["no outcome", { reason: "no-page" }],
    ];
    let answer: unknown;
    await withClient(
      surfaceAnswering(() => answer),
      async (client) => {
        for (const name of ["source_edit", "bash", "recover_write"])
          for (const [label, rendered] of corrupt) {
            answer = jsonDomainMcpResultV1(domainOf(name, rendered));
            await expect(
              client.callTool({ name, arguments: {}, _meta: meta }),
              `${name} ${label}`,
            ).rejects.toBeInstanceOf(McpError);
          }
      },
    );
  });

  test("a result fitted down to its material fields keeps rendered", async () => {
    const rendered = outcomes[2]![1];
    // `paths` is no material field: past the modules, replacements and diagnostics it goes.
    const paths = Array.from({ length: 900 }, (_, index) => `src/${"p".repeat(80)}${index}.tsx`);
    const value = saved({ paths, rendered });
    expect(authoringResultMcpWrapperBytes(value)).toBeGreaterThan(
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes,
    );
    for (const [where, framed, mutationOf] of [
      ["a mutation", framedSourceTargetWriteResultV1(value), (domain: any) => domain],
      [
        "a bash row",
        framedSourceTargetWriteResultV1(ran(value)),
        (domain: any) => domain.rows[0].edit,
      ],
      [
        "a recovery",
        framedSourceTargetWriteResultV1(recovered(value)),
        (domain: any) => domain.result,
      ],
    ] as const) {
      const mutation = mutationOf(framed.structuredContent);
      expect(mutation, where).toMatchObject({ status: "saved", rendered });
      expect(mutation, where).not.toHaveProperty("paths");
      expect(mutation.omitted.fields, where).toContain("paths");
    }
  });

  test("a result that sheds its modules keeps rendered and the modules' paths", async () => {
    const rendered = outcomes[1]![1];
    const modules = Array.from({ length: 24 }, (_, index) => ({
      path: `src/routes/page-${index}.tsx`,
      change: "spliced",
      lineCount: 400,
      changedLines: [[1, 40]],
      diff: `@@\n${`+${"x".repeat(99)}\n`.repeat(40)}`,
    }));
    const value = saved({ modules, rendered });
    expect(authoringResultMcpWrapperBytes(value)).toBeGreaterThan(
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes,
    );
    const framed = framedSourceTargetWriteResultV1(value);
    expect(framed.structuredContent).toMatchObject({
      status: "saved",
      rendered,
      paths: ["src/app.tsx", ...modules.map((module) => module.path)],
      omitted: { fields: ["modules"], diagnostics: 0 },
    });
    expect(framed.structuredContent).not.toHaveProperty("modules");
    // The same in a bash row's edit and a recovery's result.
    const edit = (
      framedSourceTargetWriteResultV1(ran(value)).structuredContent.rows as readonly {
        edit: unknown;
      }[]
    )[0]!.edit;
    expect(edit).toMatchObject({ rendered, omitted: { fields: ["modules"] } });
    expect(
      framedSourceTargetWriteResultV1(recovered(value)).structuredContent.result,
    ).toMatchObject({ rendered, paths: expect.arrayContaining([modules[0]!.path]) });
    let answer: unknown = framed;
    await withClient(
      surfaceAnswering(() => answer),
      async (client) => {
        expect(await call(client, "application_write", {})).toMatchObject({ rendered });
        answer = framedSourceTargetWriteResultV1(recovered(value));
        expect(await call(client, "recover_write", {})).toMatchObject({ result: { rendered } });
      },
    );
  });

  test("framing again with rendered keeps the first fit's omitted fields and adds its diagnostic counts", () => {
    const modules = Array.from({ length: 4 }, (_, index) => ({
      path: `src/routes/page-${index}.tsx`,
      change: "spliced",
      lineCount: 400,
      changedLines: [[1, 40]],
      diff: `@@\n${`+${"x".repeat(99)}\n`.repeat(40)}`,
    }));
    const diagnostics = Array.from({ length: 300 }, (_, index) => ({
      code: "KST_LINK_PATH_UNROUTED",
      fault: "user",
      message: `${String(index).padStart(3, "0")} ${"m".repeat(260)}`,
    }));
    const first = framedSourceTargetWriteResultV1(saved({ modules, diagnostics }))
      .structuredContent as Record<string, unknown> & {
      diagnostics: readonly unknown[];
      omitted: { fields: readonly string[]; diagnostics: number };
    };
    expect(first.omitted.fields).toEqual(["modules"]);
    expect(first.omitted.diagnostics).toBeGreaterThan(0);
    const rendered = outcomes[2]![1];
    const again = framedSourceTargetWriteResultV1({ ...first, rendered })
      .structuredContent as typeof first;
    expect(again.rendered).toEqual(rendered);
    expect(again.paths).toEqual(first.paths);
    expect(again.omitted.fields).toEqual(["modules"]);
    // The second fit dropped more rows, and the counts still add up to every row.
    expect(again.omitted.diagnostics).toBeGreaterThan(first.omitted.diagnostics);
    expect(again.diagnostics.length + again.omitted.diagnostics).toBe(300);
    // A result that fits is framed again unchanged but for the field.
    const small = framedSourceTargetWriteResultV1(saved()).structuredContent;
    expect(framedSourceTargetWriteResultV1({ ...small, rendered }).structuredContent).toEqual({
      ...small,
      rendered,
    });
  });
});

describe("a page failure in an app call's log", () => {
  const tools = [APP_OBSERVE_TOOL_SPEC, APP_ACT_TOOL_SPEC];
  const entry = {
    kind: "page-failure",
    code: "KST_SERVER_OPERATION_OUTCOME_UNKNOWN",
    component: "src/app.tsx#Board",
    text: "server-operation transport failed with an unknown acceptance outcome",
    fault: "system",
  };
  test("is reported with its code and fault and never says stop; the call's own diagnostic does (BUGS #6606)", async () => {
    let answer: unknown;
    const surface: ToolSurface = {
      specs: tools.map(({ name, description, inputSchema, outputSchema }) => ({
        name,
        description,
        inputSchema,
        outputSchema,
      })),
      has: (name) => tools.some((tool) => tool.name === name),
      call: async () => answer,
    };
    await withClient(surface, async (client) => {
      for (const { name } of tools) {
        answer = { outcome: "ok", log: { entries: [entry] } };
        const observed = (await call(client, name, {})) as Record<string, unknown>;
        expect(observed.log, name).toEqual({ entries: [entry] });
        expect(diagnosticGuideStopsV1(observed), name).toBe(false);
        answer = {
          outcome: "refused",
          diagnostics: [{ code: entry.code, fault: "system", message: entry.text }],
          log: { entries: [entry] },
        };
        const refused = (await call(client, name, {})) as Record<string, unknown>;
        expect(refused.diagnosticGuide, name).toEqual({ [entry.code]: { stop: true } });
      }
    });
  });
});

describe("a refused result's repeat under the result bound", () => {
  const repeat = {
    draftUnchanged: true,
    note: "Nothing changed: this draft was already refused with these diagnostics. Change the code they name before you save it again.",
  };
  /** A refused write whose `paths` hold `size` characters. */
  const refused = (size: number) => ({
    revision: 1,
    target: { kind: "project" },
    basis: { kind: "project", snapshot },
    status: "refused",
    draft: { generation: 2, dirty: true, invalidated: false },
    diagnostics: Array.from({ length: 3 }, (_, index) => ({
      code: "KST_ROUTER_QUERY_SOURCE_INVALID",
      fault: "user",
      message: `managed Router query refused: lost-reference at src/app.tsx:${2151 + index}`,
    })),
    paths: Array.from({ length: Math.ceil(size / 100) }, (_, index) =>
      `src/${index}`.padEnd(Math.min(100, size - index * 100), "x"),
    ),
  });
  /** The smallest refused write that passes the bound with `repeat`. */
  const atBound = () => {
    let [fits, over] = [0, 70_000];
    while (over - fits > 1) {
      const middle = Math.floor((fits + over) / 2);
      if (
        authoringResultMcpWrapperBytes({ ...refused(middle), repeat }) <=
        AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes
      )
        fits = middle;
      else over = middle;
    }
    return refused(over);
  };

  test("sheds repeat first, names it in omitted.fields, and keeps every diagnostic", async () => {
    const value = atBound();
    const noted = { ...value, repeat };
    expect(authoringResultMcpWrapperBytes(noted)).toBeGreaterThan(
      AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes,
    );
    const framed = framedSourceTargetWriteResultV1(noted);
    expect(framed).not.toHaveProperty("isError");
    expect(framed.structuredContent).toMatchObject({
      status: "refused",
      paths: value.paths,
      diagnostics: framedSourceTargetWriteResultV1(value).structuredContent.diagnostics,
      omitted: { fields: ["repeat"], diagnostics: 0 },
    });
    expect(framed.structuredContent).not.toHaveProperty("repeat");
    expect(JSON.stringify(framed)).not.toContain("KST_INTERNAL_FAULT");
    // A result within the bound keeps it, and both validate through the SDK.
    const small = framedSourceTargetWriteResultV1({ ...refused(100), repeat });
    expect(small.structuredContent).toMatchObject({ repeat });
    let answer: unknown = framed;
    const specs = [
      {
        name: "source_edit",
        description: "source_edit",
        inputSchema: { type: "object" },
        outputSchema: SOURCE_TARGET_RESULT_SCHEMAS_V1.source_edit!,
      },
    ];
    await withClient(
      { specs, has: (name) => name === "source_edit", call: async () => answer },
      async (client) => {
        expect(await call(client, "source_edit", {})).toMatchObject({
          omitted: { fields: ["repeat"] },
        });
        answer = small;
        expect(await call(client, "source_edit", {})).toMatchObject({ repeat });
      },
    );
  });
});

describe("a saved write whose result its tool cannot serve whole", () => {
  const project = { kind: "project" } as const;
  const projectBasis: SourceTargetBasisV1 = { kind: "project", snapshot };
  const draft = { generation: 0, dirty: false, invalidated: false };
  const settings = {
    config: {
      name: "Equipment tracker",
      description: null,
      tagline: null,
      footer: null,
      navLayout: null,
    },
    theme: {
      path: "src/app.css",
      preset: "vercool",
      mode: "system",
      colors: {},
      darkColors: {},
      fonts: {},
      radius: "0.5rem",
    },
  };
  /** A saved `app.update` whose `app` or diagnostics make its served form throw or fail the output schema. */
  const saved = (app: unknown, extra: object = {}): SourceTargetResultV1 =>
    ({
      revision: 1,
      target: project,
      basis: projectBasis,
      savedBasis: projectBasis,
      status: "saved",
      draft,
      diagnostics: [],
      routed: "app.update",
      app,
      ...extra,
    }) as SourceTargetResultV1;
  const hostOf = (result: SourceTargetResultV1): SourceTargetToolHostV1 => ({
    observe: async () => {
      throw new Error("not observed");
    },
    mutate: async () => result,
    recover: async () => result,
    preview: async () => {
      throw new Error("not previewed");
    },
  });
  const write = { operations: [{ kind: "app.update", name: "Equipment tracker" }] };
  const written = (client: Client) =>
    client.callTool({ name: "application_write", arguments: write, _meta: meta });

  // What the live call answers: the client refuses a result that does not conform, which keeps
  // the bridge's recovery record; a served form that throws is sent as its material fields.
  const refusedByClient = "refused by the client";
  test.each([
    // The served `app` holds a field the output schema does not list.
    [
      "does not conform",
      saved({ settings: { ...settings, extra: true }, lowContrast: [] }),
      refusedByClient,
      { fields: ["entries[0].app"], diagnostics: 0 },
      [],
    ],
    // A low-contrast row the note builder cannot read: building the served form throws after the save.
    [
      "throws",
      saved({ settings, lowContrast: [null] }),
      { status: "saved", omitted: { fields: ["routed", "app"], diagnostics: 0 } },
      { fields: ["routed", "app"], diagnostics: 0 },
      [],
    ],
    // A diagnostic outside the closed diagnostic form: serving it throws, and only the envelope conforms.
    [
      "holds a diagnostic the schema refuses",
      saved({ settings, lowContrast: [] }, { diagnostics: [{ code: "lower_case" }] }),
      refusedByClient,
      { fields: ["entries"], diagnostics: 1 },
      [],
    ],
  ])(
    "when its served form %s, the write never reports a refusal and recover_write reports it saved with what it could serve, naming what it left out",
    async (_case, result, live, omitted, diagnostics) => {
      await withClient(
        createSourceTargetToolSurfaceV1({ host: hostOf(result) }),
        async (client) => {
          if (typeof live === "string")
            await expect(written(client)).rejects.toBeInstanceOf(McpError);
          else expect(await call(client, "application_write", write)).toMatchObject(live);
          // The recovery reports what happened, so the record settles.
          expect(await call(client, "recover_write", {})).toEqual({
            revision: 1,
            target: project,
            outcome: "recovered",
            result: expect.objectContaining({
              status: "saved",
              savedBasis: projectBasis,
              diagnostics,
              omitted: {
                fields: expect.arrayContaining(omitted.fields),
                diagnostics: omitted.diagnostics,
              },
            }),
          });
        },
      );
    },
  );

  test("a settled write whose material fields exceed the result bound is sent as its envelope, not as a refusal", async () => {
    const held = {
      revision: 1,
      target: project,
      basis: projectBasis,
      status: "confirmation-required",
      draft: { ...draft, dirty: true },
      diagnostics: [],
      confirmation: {
        operationId: "op",
        assessmentId: `aa2_b3:${"f".repeat(32)}`,
        reasons: ["x".repeat(70_000)],
      },
    } as unknown as SourceTargetResultV1;
    await withClient(createSourceTargetToolSurfaceV1({ host: hostOf(held) }), async (client) => {
      const served = await call(client, "accept_draft", {});
      expect(served).toMatchObject({
        status: "confirmation-required",
        omitted: { fields: ["confirmation"] },
      });
      expect(served).not.toHaveProperty("confirmation");
    });
  });

  test("a recovered result whose envelope does not conform is KST_INTERNAL_FAULT mutation-result-schema", async () => {
    const broken = { ...saved({ settings, lowContrast: [] }), draft: { generation: -1 } };
    await withClient(
      createSourceTargetToolSurfaceV1({ host: hostOf(broken as SourceTargetResultV1) }),
      async (client) => {
        const recovered = await client.callTool({
          name: "recover_write",
          arguments: {},
          _meta: meta,
        });
        // A host fault is served as a coded refusal of the recovery, not as a recovered result.
        expect(recovered.structuredContent).toMatchObject({
          outcome: "refused",
          diagnostics: [
            {
              code: "KST_INTERNAL_FAULT",
              repair: { params: { reason: "mutation-result-schema" } },
            },
          ],
        });
      },
    );
  });
});
