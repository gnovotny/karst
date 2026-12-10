import { authoredSiteHandleTag } from "@karst/atlas";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServerForSurface } from "../src/mcp-server-for-surface.js";
import { serveMcp } from "../src/stdio-transport.js";
import { SOURCE_TARGET_RESULT_SCHEMAS_V1 } from "../src/source-target-results.schemas.js";
import { expect, test, vi } from "vitest";
import {
  ownCatalogInstanceUpdateQueryV1,
  ownSourceTargetBlueprintParamsV1,
  ownSourceTargetTemplateFillsV1,
  type SourceTargetBasisV1,
  type SourceTargetResultV1,
} from "../src/source-target-contract.js";
import {
  createSourceTargetToolSurfaceV1,
  sourceTargetToolSpecsV1,
  type SourceTargetToolHostV1,
} from "../src/source-target-tools.js";
import {
  longArmHintsV1,
  modelToolParametersV1,
  namedShapesV1,
  shapeDeclarationsV1,
  toolArgumentDiagnosticsV1,
  toolArgumentViolationsV1,
} from "../src/final-authoring-surface.js";

const target = { kind: "project" } as const;
const basis: SourceTargetBasisV1 = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: {
      acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
      acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
    },
    head: {
      sessionId: "templates",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"c".repeat(32)}`,
    },
    derivationContextId: `dc1_b3:${"d".repeat(32)}`,
  },
};
const draft = { generation: 0, dirty: false, invalidated: false };
const context = {
  revision: 1 as const,
  transport: "mcp" as const,
  invocationId: `ati1_b3:${"e".repeat(32)}` as const,
  attachment: { revision: 1 as const, client: "pi" as const, key: "project-conversation" },
};
/** The whole result: `structuredContent`; the model's text is checked where it matters. */
const unwrap = (value: unknown) =>
  (value as { structuredContent: Record<string, any> }).structuredContent;

test("template_search and template_read default to the project", async () => {
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>();
  const templates = vi.fn<NonNullable<SourceTargetToolHostV1["templates"]>>(async (_, input) => ({
    basis,
    draftBasis: basis,
    draft,
    result:
      input.query.kind === "list"
        ? {
            kind: "listed",
            templates: [{ template: { library: "RecordList" } }],
            blueprints: [],
            diagnostics: [],
          }
        : input.query.kind === "read"
          ? {
              kind: "read",
              template: input.query.template,
              description: "Records",
              slots: [],
              diagnostics: [],
            }
          : { kind: "refused", diagnostics: [] },
  }));
  const host: SourceTargetToolHostV1 = {
    mutate,
    templates,
    recover: async () => null,
    observe: async () => {
      throw new Error("Template calls use their owning catalog");
    },
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  expect(unwrap(await surface.call("template_search", {}, context))).toMatchObject({
    target,
    outcome: "listed",
  });
  expect(
    unwrap(
      await surface.call("template_read", { target, template: { library: "RecordList" } }, context),
    ),
  ).toMatchObject({ target, outcome: "read" });
  expect(templates.mock.calls.map(([selected]) => selected)).toEqual([target, target]);
  expect(mutate).not.toHaveBeenCalled();
});

test("template_read reports anyTemplate for a child slot with a long list, and keeps a short one", async () => {
  const listed = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ value: { library: `T${index}` } }));
  const slots = [
    { id: "rowActions", kind: "child-list", required: false, candidates: listed(9) },
    { id: "toolbarActions", kind: "child-template", required: false, candidates: listed(9) },
    { id: "views", kind: "child-list", required: false, candidates: listed(8) },
    { id: "noList", kind: "child-list", required: false },
    {
      id: "field",
      kind: "field-path",
      required: true,
      candidates: Array.from({ length: 9 }, (_, index) => ({ value: `f${index}` })),
    },
  ];
  const templates = vi.fn(async () => ({
    basis,
    draftBasis: basis,
    draft,
    result: {
      kind: "read",
      template: { library: "A" },
      description: "A.",
      slots,
      diagnostics: [],
    },
  }));
  const surface = createSourceTargetToolSurfaceV1({
    host: { templates, mutate: vi.fn(), recover: async () => null, observe: vi.fn() } as never,
  });
  const read = unwrap(await surface.call("template_read", { template: { library: "A" } }, context));
  expect(read.slots).toEqual([
    { id: "rowActions", kind: "child-list", required: false, anyTemplate: true },
    { id: "toolbarActions", kind: "child-template", required: false, anyTemplate: true },
    slots[2],
    slots[3],
    slots[4],
  ]);
});

test("template_search lists a template's first sentence; template_read gives the whole description", async () => {
  const whole =
    "Lists records of a `Books` collection, e.g. as cards. Use it as a page's child. (A note.)";
  const templates = vi.fn(async (_selected: unknown, input: { query: { kind: string } }) => ({
    basis,
    draftBasis: basis,
    draft,
    result:
      input.query.kind === "list"
        ? {
            kind: "listed",
            templates: [
              { template: { library: "A" }, description: whole, slots: [] },
              { template: { library: "B" }, description: "One sentence, no stop" },
              { template: { library: "C" } },
            ],
            blueprints: [{ blueprint: "D", description: "First. Second.", params: [] }],
            diagnostics: [],
          }
        : {
            kind: "read",
            template: { library: "A" },
            description: whole,
            slots: [],
            diagnostics: [],
          },
  }));
  const surface = createSourceTargetToolSurfaceV1({
    host: { templates, mutate: vi.fn(), recover: async () => null, observe: vi.fn() } as never,
  });
  const listed = unwrap(await surface.call("template_search", {}, context)) as {
    templates: readonly { description?: string }[];
  };
  expect(listed.templates.map((row) => row.description)).toEqual([
    "First. Second.",
    "Lists records of a `Books` collection, e.g. as cards.",
    "One sentence, no stop",
    undefined,
  ]);
  expect(
    unwrap(await surface.call("template_read", { template: { library: "A" } }, context)),
  ).toMatchObject({ description: whole });
});

test("template_search and template_read describe a blueprint, and application_write assembly.create creates its assembly", async () => {
  const listedBlueprint = {
    blueprint: "MasterDetail",
    description: "A list beside the selected record's detail.",
    params: [
      { name: "collection", kind: "collection" },
      { name: "withRemove", kind: "toggle", default: true },
    ],
    targets: ["project", "program"],
  };
  const readBlueprint = {
    kind: "blueprint" as const,
    blueprint: "MasterDetail",
    description: listedBlueprint.description,
    params: [
      // A required parameter shows neither `default` nor `optional`.
      { name: "collection", kind: "collection", candidates: [{ value: "tasks" }] },
      { name: "presentation", kind: "enum", default: "table", values: ["table", "grid"] },
      { name: "picker", kind: "component", optional: true },
      {
        name: "titleField",
        kind: "field",
        of: "collection",
        waitingFor: ["collection"],
      },
    ],
    parts: [{ part: "main", template: "Selection", placement: "component" }],
    targets: ["project", "program"] as ("project" | "program")[],
    diagnostics: [],
  };
  const templates = vi.fn<NonNullable<SourceTargetToolHostV1["templates"]>>(async (_, input) => ({
    basis,
    draftBasis: basis,
    draft,
    result:
      input.query.kind === "list"
        ? {
            kind: "listed",
            templates: [
              {
                template: { library: "RecordList" },
                description: null,
                slots: [{ id: "collection", kind: "collection", required: true }],
              },
            ],
            blueprints: [listedBlueprint],
            diagnostics: [],
          }
        : readBlueprint,
  }));
  // A created part, and a collection part that borrowed an existing collection.
  const parts = [
    { part: "main", instance: "i:main", name: "TasksSelection", declared: [] },
    { part: "store", state: "borrowed" as const, collection: "tasks" },
  ];
  // The create's result names the assembly itself and its parts; no part's name stands for it.
  const assembly = {
    id: "a:tasks",
    path: "src/Tasks.assembly.ts",
    blueprint: { name: "MasterDetail", version: `v:${"a".repeat(32)}` },
    params: { collection: "tasks", withRemove: false },
  };
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => ({
    revision: 1,
    target,
    basis,
    savedBasis: basis,
    draft,
    diagnostics: [],
    status: "saved",
    routed: "assembly.create",
    assembly,
    parts,
    covered: true,
  }));
  const host: SourceTargetToolHostV1 = {
    mutate,
    templates,
    recover: async () => null,
    observe: async () => {
      throw new Error("Template calls use their owning catalog");
    },
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  const validator = new AjvJsonSchemaValidator();
  const valid = (name: string, result: unknown) =>
    expect(
      validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1[name] as never)(result),
    ).toMatchObject({ valid: true });

  // Search lists blueprints first, each row tagged with its kind; a template's slots are template_read's.
  const listed = unwrap(await surface.call("template_search", {}, context));
  expect(listed.templates).toEqual([
    { kind: "blueprint", ...listedBlueprint },
    { kind: "template", template: { library: "RecordList" }, description: null },
  ]);
  valid("template_search", listed);

  // Search has no filter, so no call can hide the recipes and blueprints: a kind is refused.
  const filtered = unwrap(await surface.call("template_search", { kind: "template" }, context));
  expect(filtered).toMatchObject({
    outcome: "refused",
    diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
  });

  // A blueprint read takes partial params instead of fills.
  const read = unwrap(
    await surface.call(
      "template_read",
      { template: { blueprint: "MasterDetail" }, params: { collection: "tasks" } },
      context,
    ),
  );
  expect(templates.mock.calls.at(-1)![1].query).toEqual({
    kind: "read-blueprint",
    blueprint: "MasterDetail",
    params: { collection: "tasks" },
  });
  const { kind: _kind, ...domain } = readBlueprint;
  expect(read).toEqual({
    revision: 1,
    target,
    basis,
    draftBasis: basis,
    draft,
    outcome: "read",
    ...domain,
  });
  valid("template_read", read);
  expect(
    unwrap(
      await surface.call("template_read", { template: { blueprint: "MasterDetail" } }, context),
    ).outcome,
  ).toBe("read");
  expect(templates.mock.calls.at(-1)![1].query).toEqual({
    kind: "read-blueprint",
    blueprint: "MasterDetail",
    params: {},
  });

  // The create carries the blueprint's name, params and placements by part key to the host as one routable entry.
  const placement = { kind: "new-module", path: "src/Tasks.tsx" };
  const call = {
    blueprint: "MasterDetail",
    params: { collection: "tasks", withRemove: false },
    placements: { main: placement },
  };
  const created = unwrap(
    await surface.call(
      "application_write",
      { operations: [{ kind: "assembly.create", ...call }] },
      context,
    ),
  );
  expect(created).toMatchObject({
    status: "saved",
    entries: [{ index: 0, outcome: "changed", assembly, parts, covered: true }],
  });
  for (const moved of ["template", "assembly", "parts", "covered", "routed"])
    expect(created, moved).not.toHaveProperty(moved);
  valid("application_write", created);
  expect(mutate.mock.calls[0]).toEqual([
    target,
    expect.objectContaining({
      operation: "application-write",
      applicationWrite: { operations: [{ kind: "assembly.create", ...call }] },
      routable: true,
    }),
  ]);

  // A definition of the other kind refuses before the host.
  const refusals = [
    ["template_read", { template: { blueprint: "MasterDetail" }, fills: {} }],
    ["template_read", { template: { library: "RecordList" }, params: {} }],
    ["template_read", { template: { blueprint: "MasterDetail", library: "RecordList" } }],
  ] as const;
  const reads = templates.mock.calls.length;
  for (const [name, args] of refusals) {
    expect(
      unwrap(await surface.call(name, args as never, context)),
      JSON.stringify(args),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { component: name } } },
      ],
    });
  }
  expect(templates).toHaveBeenCalledTimes(reads);
  expect(mutate).toHaveBeenCalledTimes(1);
});

test("template_search lists recipes first, and template_read reads one with or without params", async () => {
  const listedRecipe = {
    recipe: "TaskArea",
    description: "A task area.",
    params: [
      { name: "area", kind: "area", default: "tasks" },
      { name: "assignees", kind: "collection", optional: true },
    ],
  };
  const params = [
    { name: "area", kind: "area", default: "tasks" },
    {
      name: "assignees",
      kind: "collection",
      optional: true,
      fromArea: true,
      candidates: [{ value: "people" }],
    },
  ];
  const entries = [
    { kind: "area.create", slug: "tasks" },
    {
      kind: "instance.create",
      template: { library: "Tasks" },
      fills: {},
      placement: { kind: "new-module", path: "src/tasks/tasks.ts" },
      area: { ref: 0 },
    },
  ];
  const templates = vi.fn<NonNullable<SourceTargetToolHostV1["templates"]>>(async (_, input) => ({
    basis,
    draftBasis: basis,
    draft,
    result:
      input.query.kind === "list"
        ? {
            kind: "listed",
            templates: [{ template: { library: "RecordList" }, description: null, slots: [] }],
            blueprints: [],
            recipes: [listedRecipe],
            diagnostics: [],
          }
        : {
            kind: "recipe",
            recipe: "TaskArea",
            description: "A task area.",
            area: { create: "area" },
            params,
            ...(input.query.kind === "read-recipe" && input.query.params !== undefined
              ? { entries, keys: { 1: "tasks" } }
              : {}),
            diagnostics: [],
          },
  }));
  const host: SourceTargetToolHostV1 = {
    mutate: vi.fn(),
    templates,
    recover: async () => null,
    observe: async () => {
      throw new Error("Template calls use their owning catalog");
    },
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  const validator = new AjvJsonSchemaValidator();
  const valid = (name: string, result: unknown) =>
    expect(
      validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1[name] as never)(result),
    ).toMatchObject({ valid: true });

  const listed = unwrap(await surface.call("template_search", {}, context));
  expect(listed.templates.map((row: { kind: string }) => row.kind)).toEqual(["recipe", "template"]);
  expect(listed.templates[0]).toEqual({ kind: "recipe", ...listedRecipe });
  valid("template_search", listed);

  const described = unwrap(
    await surface.call("template_read", { template: { recipe: "TaskArea" } }, context),
  );
  expect(templates.mock.calls.at(-1)![1].query).toEqual({
    kind: "read-recipe",
    recipe: "TaskArea",
  });
  expect(described).toEqual({
    revision: 1,
    target,
    basis,
    draftBasis: basis,
    draft,
    outcome: "read",
    recipe: "TaskArea",
    description: "A task area.",
    area: { create: "area" },
    params,
    diagnostics: [],
  });
  valid("template_read", described);
  const read = unwrap(
    await surface.call(
      "template_read",
      { template: { recipe: "TaskArea" }, params: { assignees: "people" } },
      context,
    ),
  );
  expect(templates.mock.calls.at(-1)![1].query).toEqual({
    kind: "read-recipe",
    recipe: "TaskArea",
    params: { assignees: "people" },
  });
  expect(read).toMatchObject({ outcome: "read", entries, keys: { 1: "tasks" } });
  valid("template_read", read);

  // A recipe read takes params, not fills; a recipe reference is its name alone.
  const reads = templates.mock.calls.length;
  for (const args of [
    { template: { recipe: "TaskArea" }, fills: {} },
    { template: { recipe: "TaskArea", blueprint: "CRUD" } },
    { template: { recipe: "" } },
  ]) {
    expect(
      unwrap(await surface.call("template_read", args as never, context)),
      JSON.stringify(args),
    ).toMatchObject({ outcome: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
  }
  expect(templates).toHaveBeenCalledTimes(reads);
  const readSpec = sourceTargetToolSpecsV1().find((row) => row.name === "template_read")!;
  expect(
    validator.getValidator(readSpec.inputSchema as never)({
      template: { recipe: "TaskArea" },
      params: { area: "chores" },
    }),
  ).toMatchObject({ valid: true });
});

test("template fill decoding preserves child keys through nested lists and refuses malformed keys", () => {
  const fills = {
    body: {
      kind: "child-template",
      key: "c:body",
      template: { library: "RecordList" },
      fills: {
        rowActions: {
          kind: "child-list",
          items: [{ key: "c:remove", template: { library: "RemoveRecordAction" }, fills: {} }],
        },
      },
    },
  };
  expect(ownSourceTargetTemplateFillsV1(fills)).toEqual(fills);
  for (const key of ["body", "c:", "c:UPPER", 1]) {
    expect(() => ownSourceTargetTemplateFillsV1({ body: { ...fills.body, key } })).toThrow(/key/u);
  }
});

test("a fill expression holding a control character other than tab, LF and CR refuses", () => {
  expect(() =>
    ownSourceTargetTemplateFillsV1({ pattern: { kind: "expression", source: '"^\u0000d$"' } }),
  ).toThrow(
    "pattern.source holds U+0000 at line:column 1:3; only tab, line feed and carriage return are allowed.",
  );
  const kept = { total: { kind: "expression", source: "[\t1,\r\n2]" } };
  expect(ownSourceTargetTemplateFillsV1(kept)).toEqual(kept);
});

// A literal string fill lands in JSX text or a string literal as written (`escapeJsxText` keeps
// U+0000 to U+001F raw).
test("a literal string fill or blueprint param holding a control character other than tab, LF and CR refuses", () => {
  expect(() =>
    ownSourceTargetTemplateFillsV1({
      title: { kind: "literal", value: { heading: ["ok", "a\u0001b"] } },
    }),
  ).toThrow(
    "title.value.heading[1] holds U+0001 at line:column 1:2; only tab, line feed and carriage return are allowed.",
  );
  expect(() => ownSourceTargetBlueprintParamsV1({ area: "chores\u007f" })).toThrow(
    "params.area holds U+007F at line:column 1:7;",
  );
  const kept = { title: { kind: "literal", value: "Line\tone\r\ntwo" } };
  expect(ownSourceTargetTemplateFillsV1(kept)).toEqual(kept);
  expect(ownSourceTargetBlueprintParamsV1({ area: "chores", count: 2 })).toEqual({
    area: "chores",
    count: 2,
  });
});

test("a retained catalog update is one object's id with the request's changes, decoded field by field", () => {
  const own = ownCatalogInstanceUpdateQueryV1;
  const query = own({
    kind: "update",
    id: "i:tools",
    fills: {
      body: {
        kind: "child-template",
        key: "c:body",
        template: { library: "RecordList" },
        fills: {
          actions: {
            kind: "child-list",
            items: [{ key: "c:edit", template: { library: "EditRecordAction" }, fills: {} }],
          },
        },
      },
    },
    repair: { kind: "upgrade", versions: "current" },
  });
  expect(query).toMatchObject({
    kind: "update",
    id: "i:tools",
    repair: { kind: "upgrade", versions: "current" },
  });
  expect(Object.isFrozen(query)).toBe(true);
  expect(Object.isFrozen(query.fills!.body)).toBe(true);
  const rebind = {
    kind: "update",
    id: "i:tools",
    repair: { kind: "rebind", item: "project:src/Card.tsx#Card" },
  } as const;
  expect(own(rebind)).toEqual(rebind);
  for (const kind of ["skip", "recreate"] as const) {
    expect(
      own({ kind: "assembly-update", id: "a:tools", repair: { kind, part: "record" } }),
    ).toEqual({ kind: "assembly-update", id: "a:tools", repair: { kind, part: "record" } });
    expect(() =>
      own({ kind: "assembly-update", id: "a:tools", repair: { kind, part: "" } }),
    ).toThrow(/assembly part key/u);
  }
  const shared = {
    kind: "assembly-update",
    id: "a:tools",
    params: { withRecordPage: false },
    resolutions: { "main:root/title": "keep" },
    placements: { record: { kind: "route", path: "src/TaskRecord.tsx" } },
    repair: { kind: "upgrade", versions: "current" },
  } as const;
  expect(own(shared)).toEqual(shared);
  expect(Object.isFrozen(own(shared))).toBe(true);
  // `replace` on an assembly restores its missing record (KST_ASSEMBLY_RECORD_MISSING) and takes nothing else.
  expect(own({ kind: "assembly-update", id: "a:tools", repair: { kind: "replace" } })).toEqual({
    kind: "assembly-update",
    id: "a:tools",
    repair: { kind: "replace" },
  });
  // A change the other object takes is carried as given: the catalog-instance module refuses it, naming where it belongs.
  for (const field of ["params", "placements", "resolutions"])
    expect(own({ kind: "update", id: "i:tools", [field]: {} })).toEqual({
      kind: "update",
      id: "i:tools",
      [field]: {},
    });
  expect(own({ kind: "update", id: "i:tools", repair: { kind: "skip", part: "record" } })).toEqual({
    kind: "update",
    id: "i:tools",
    repair: { kind: "skip", part: "record" },
  });
  expect(own({ kind: "assembly-update", id: "a:tools", fills: {}, override: true })).toEqual({
    kind: "assembly-update",
    id: "a:tools",
    fills: {},
    override: true,
  });
  expect(own({ kind: "assembly-update", id: "a:tools", repair: rebind.repair })).toEqual({
    kind: "assembly-update",
    id: "a:tools",
    repair: rebind.repair,
  });
  // Each field's value is still decoded.
  expect(() => own({ kind: "update", id: "i:tools", fills: {}, override: false })).toThrow(
    /override is true or absent/u,
  );
  expect(() =>
    own({ kind: "assembly-update", id: "a:tools", resolutions: { "main:root/title": "drop" } }),
  ).toThrow(/"keep" or "take"/u);
  expect(() =>
    own({ kind: "update", id: "i:tools", repair: { kind: "replace", discardEdits: false } }),
  ).toThrow();
  expect(() => own({ kind: "update", id: "i:tools", relation: { catalogPairs: [] } })).toThrow(
    /not relation/u,
  );
  // A child without its key passes: the host names the recorded keys it may mean.
  const keyless = {
    body: { kind: "child-template", template: { library: "RecordList" }, fills: {} },
  } as const;
  expect(own({ kind: "update", id: "i:tools", fills: keyless })).toEqual({
    kind: "update",
    id: "i:tools",
    fills: keyless,
  });
  // Each kind takes only its own id.
  expect(() => own({ kind: "assembly-update", id: "i:tools" })).toThrow(/assembly id \(a:/u);
  expect(() => own({ kind: "update", id: "a:tools" })).toThrow(/template-instance id \(i:/u);
  expect(() => own({ kind: "update", id: "invalid" })).toThrow(/template-instance id \(i:/u);
});

const CATALOG_TOOLS = [
  "template_search",
  "template_read",
  "template_instance_list",
  "template_instance_read",
  "assembly_list",
  "assembly_read",
] as const;

const catalogRecord = {
  id: "i:tools",
  item: "project:src/Templates.tsx#Card",
  version: `v:${"a".repeat(32)}`,
  seal: `b3:${"b".repeat(32)}`,
  fills: {},
};
// An assembly part reports its assembly and part key.
const backlink = { id: "a:tools", part: "main" } as const;
const catalogAssembly = {
  id: "a:tools",
  path: "src/Tools.assembly.ts",
  blueprint: { name: "MasterDetail", version: catalogRecord.version },
  params: { collection: "tasks", withRecordPage: true },
  integrity: "clean" as const,
  upgrade: "none" as const,
  parts: {
    main: {
      state: "present" as const,
      instance: catalogRecord.id,
      placement: { kind: "new-module", path: "src/Tools.tsx" },
    },
    record: { state: "missing" as const, instance: "i:gone" },
    store: { state: "borrowed" as const },
  },
  borrowed: { store: "tasks" },
};
const REPLACEMENT = "project:src/Renamed.tsx#Card";
const CHANGED_FILLS = {
  columns: {
    kind: "child-list",
    items: [
      {
        key: "c:due",
        template: { library: "FieldColumn" },
        fills: { field: { kind: "field-path", path: ["dueDate"] } },
      },
    ],
  },
};
// An append names the node's template and slot and gives the new children in create form.
const APPEND = {
  template: { library: "RecordDetail" },
  slot: "actions",
  children: [
    {
      template: { library: "RemoveRecordAction" },
      fills: { rowId: { kind: "scope-binding", name: "rowId" } },
    },
  ],
};
test("template_instance_read over MCP serves the record without the prints and private names only the filler reads", async () => {
  const stored = {
    ...catalogRecord,
    prints: {
      places: { "root/0": [{ slot: "title", path: [1], kind: "text" as const }] },
      decides: [],
    },
    privateNames: { "root/0": { item: "item2" } },
  };
  const status = { integrity: "clean", item: "resolved", upgrade: "none" } as const;
  const host: SourceTargetToolHostV1 = {
    instances: async () => ({
      basis,
      draftBasis: basis,
      draft,
      result: {
        kind: "read",
        instance: {
          record: stored,
          root: { name: "Card", path: "src/App.tsx" },
          members: [{ key: "root", use: 0, name: "Card", path: "src/App.tsx" }],
          status,
        },
      },
    }),
    mutate: vi.fn<SourceTargetToolHostV1["mutate"]>(),
    recover: async () => null,
    observe: async () => {
      throw new Error("Catalog calls use their owning catalog");
    },
  };
  const server = createMcpServerForSurface(createSourceTargetToolSurfaceV1({ host }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "template-tools", version: "0" });
  await serveMcp(server, serverSide);
  await client.connect(clientSide);
  try {
    // The client checks the result against the tool's output schema, as an MCP host does.
    await client.listTools();
    const result = await client.callTool({
      name: "template_instance_read",
      arguments: { id: stored.id },
      _meta: {
        "io.karst/invocation": { revision: 1, id: context.invocationId },
        "io.karst/attachment": context.attachment,
      },
    });
    expect(result.isError).not.toBe(true);
    expect(unwrap(result)).toMatchObject({ outcome: "read", instance: { record: catalogRecord } });
    expect(Object.keys(unwrap(result).instance.record).sort()).toEqual(
      Object.keys(catalogRecord).sort(),
    );
  } finally {
    await client.close();
    await server.close();
  }
});

const INSTANCE_CHANGES = [
  { repair: { kind: "rebind", item: REPLACEMENT } },
  { fills: CHANGED_FILLS },
  { fills: CHANGED_FILLS, override: true },
  { repair: { kind: "replace", discardEdits: true } },
  { repair: { kind: "upgrade", versions: "current" } },
  { append: APPEND },
];
const ASSEMBLY_PARAMS = { withRecordPage: false };
const ASSEMBLY_PLACEMENTS = {
  record: { kind: "route", path: "src/TaskRecord.tsx", routePath: "/task-records/:id" },
};
const ASSEMBLY_RESOLUTIONS = { "main:c:6iraqn/presentation": "keep" };
const ASSEMBLY_CHANGES = [
  { params: ASSEMBLY_PARAMS, placements: ASSEMBLY_PLACEMENTS, resolutions: ASSEMBLY_RESOLUTIONS },
  { params: ASSEMBLY_PARAMS, repair: { kind: "upgrade", versions: "current" } },
  { repair: { kind: "skip", part: "record" } },
  { repair: { kind: "recreate", part: "record" }, resolutions: ASSEMBLY_RESOLUTIONS },
  { repair: { kind: "replace" } },
  { append: APPEND },
];

test("each catalog observation tool reaches its own query, and an id of the other object refuses naming the tool that takes it", async () => {
  const record = catalogRecord;
  const assembly = catalogAssembly;
  const status = { integrity: "clean", item: "resolved", upgrade: "none" } as const;
  const instances = vi.fn<NonNullable<SourceTargetToolHostV1["instances"]>>(async (_, input) => ({
    basis,
    draftBasis: basis,
    draft,
    result:
      input.query.kind === "list"
        ? {
            kind: "listed",
            instances: [
              {
                id: record.id,
                item: record.item,
                name: "Card",
                path: "src/App.tsx",
                status,
                assembly: backlink,
              },
            ],
          }
        : {
            kind: "read",
            instance: {
              record,
              root: { name: "Card", path: "src/App.tsx" },
              members: [{ key: "root", use: 0, name: "Card", path: "src/App.tsx" }],
              status,
              assembly: backlink,
            },
          },
  }));
  const assemblies = vi.fn<NonNullable<SourceTargetToolHostV1["assemblies"]>>(async (_, input) => ({
    basis,
    draftBasis: basis,
    draft,
    result:
      input.query.kind === "assembly-list"
        ? { kind: "assemblies", assemblies: [assembly] }
        : { kind: "assembly", assembly },
  }));
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>();
  const host: SourceTargetToolHostV1 = {
    instances,
    assemblies,
    mutate,
    recover: async () => null,
    observe: async () => {
      throw new Error("Catalog calls use their owning catalog");
    },
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  const validator = new AjvJsonSchemaValidator();
  const valid = (name: string, result: unknown) =>
    expect(
      validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1[name] as never)(result),
      name,
    ).toMatchObject({ valid: true });
  const call = async (name: string, args: unknown) =>
    unwrap(await surface.call(name, args as never, context));

  // The surface is these tools and no predecessor; each has an exact input schema and a served result schema.
  const specs = new Map(sourceTargetToolSpecsV1().map((row) => [row.name, row]));
  expect([...specs.keys()].filter((name) => /^(template|assembly)_/u.test(name)).sort()).toEqual(
    [...CATALOG_TOOLS].sort(),
  );
  for (const name of CATALOG_TOOLS) {
    expect(
      (specs.get(name)!.inputSchema as { additionalProperties?: unknown }).additionalProperties,
      name,
    ).toBe(false);
    expect(SOURCE_TARGET_RESULT_SCHEMAS_V1[name], name).toBeDefined();
    expect(specs.get(name)!.description, name).not.toMatch(/main part|catalog instance|group/u);
  }
  expect(
    Object.keys(SOURCE_TARGET_RESULT_SCHEMAS_V1)
      .filter((name) => /^(template|assembly)_/u.test(name))
      .sort(),
  ).toEqual([...CATALOG_TOOLS].sort());
  for (const name of ["list_templates", "read_template", "fill_template"])
    expect(surface.has(name), name).toBe(false);

  // Observations: one query kind per tool, and the served result is what the host returned.
  const listedInstances = await call("template_instance_list", {});
  expect(listedInstances).toEqual({
    revision: 1,
    target,
    basis,
    draftBasis: basis,
    draft,
    outcome: "listed",
    diagnostics: [],
    instances: [
      {
        id: record.id,
        item: record.item,
        name: "Card",
        path: "src/App.tsx",
        status,
        assembly: backlink,
      },
    ],
  });
  const readInstance = await call("template_instance_read", { id: record.id });
  expect(readInstance).toMatchObject({ outcome: "read", instance: { record, assembly: backlink } });
  const listedAssemblies = await call("assembly_list", {});
  expect(listedAssemblies).toEqual({
    revision: 1,
    target,
    basis,
    draftBasis: basis,
    draft,
    outcome: "listed",
    diagnostics: [],
    assemblies: [assembly],
  });
  const readAssembly = await call("assembly_read", { id: assembly.id });
  expect(readAssembly).toEqual({
    revision: 1,
    target,
    basis,
    draftBasis: basis,
    draft,
    outcome: "read",
    diagnostics: [],
    assembly,
  });
  valid("template_instance_list", listedInstances);
  valid("template_instance_read", readInstance);
  valid("assembly_list", listedAssemblies);
  valid("assembly_read", readAssembly);
  expect(instances.mock.calls.map(([, input]) => input.query)).toEqual([
    { kind: "list" },
    { kind: "read", id: record.id },
  ]);
  expect(assemblies.mock.calls.map(([, input]) => input.query)).toEqual([
    { kind: "assembly-list" },
    { kind: "assembly-read", id: assembly.id },
  ]);
  // Neither read answers the other's shape.
  expect(
    validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.template_instance_read as never)(
      readAssembly,
    ).valid,
  ).toBe(false);
  expect(
    validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.assembly_list as never)(listedInstances)
      .valid,
  ).toBe(false);

  // An id of the other object refuses before the host, naming the read that takes it.
  const observations = [instances.mock.calls.length, assemblies.mock.calls.length];
  for (const [name, id, counterpart] of [
    ["template_instance_read", assembly.id, "assembly_read"],
    ["assembly_read", record.id, "template_instance_read"],
  ] as const) {
    const refused = await call(name, { id });
    expect(refused, name).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message: expect.stringContaining(`which ${counterpart} takes`),
          repair: {
            id: "fix-source-request",
            params: { component: name, reason: "request-shape", field: "id" },
          },
        },
      ],
    });
    valid(name, refused);
    expect(validator.getValidator(specs.get(name)!.inputSchema as never)({ id }).valid, name).toBe(
      false,
    );
    // A client that validates arguments against the schema first (Pi) refuses the same id, and its refusal names the same tool.
    expect(
      toolArgumentDiagnosticsV1(
        name,
        specs.get(name)!.inputSchema,
        { id },
        "id: must match pattern",
      ).diagnostics,
      name,
    ).toMatchObject([
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        message: expect.stringContaining(`${counterpart}'s`),
        repair: {
          id: "fix-source-request",
          params: { component: name, reason: "request-shape", field: "id" },
        },
      },
    ]);
  }
  for (const name of ["template_instance_read", "assembly_read"]) {
    expect(await call(name, { id: "g:tools" }), name).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { component: name, field: "id" } },
        },
      ],
    });
  }
  // Fields a read or a list does not take refuse too.
  for (const [name, args] of [
    ["template_instance_read", { id: record.id, part: "main" }],
    ["assembly_list", { id: assembly.id }],
  ] as const) {
    expect(await call(name, args), `${name} ${JSON.stringify(args)}`).toMatchObject({
      outcome: "refused",
      diagnostics: [
        { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { component: name } } },
      ],
    });
  }
  expect([instances.mock.calls.length, assemblies.mock.calls.length]).toEqual(observations);
  expect(mutate).not.toHaveBeenCalled();
});

test("application_write's instance and assembly entries reach the host as written, and each serves its one entry", async () => {
  const record = catalogRecord;
  const assembly = catalogAssembly;
  const saved = {
    revision: 1 as const,
    target,
    basis,
    savedBasis: basis,
    draft,
    diagnostics: [],
    status: "saved" as const,
  };
  // What a removal took and left.
  const instanceRemoval = {
    instances: [record.id],
    declarations: [{ instance: record.id, path: "src/App.tsx", name: "Card" }],
    routes: [],
    collections: [],
    kept: [{ path: "src/App.tsx", reason: "code" as const }],
    deadLinks: [],
  };
  const assemblyRemoval = {
    ...instanceRemoval,
    routes: ["/tasks"],
    collections: ["tasks"],
    references: "advisory" as const,
    kept: [],
    menu: [{ instance: "i:nav", how: "fills" as const }],
    deadLinks: [{ from: "decl:home#Home", to: "route:/tasks" }],
    assembly: {
      id: assembly.id,
      removed: ["main"],
      kept: [{ part: "store", state: "borrowed" as const }],
    },
  };
  // The host says which object the one routed entry changed.
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(async (_, input) => {
    const [entry] = input.applicationWrite!.operations as unknown as [Record<string, any>];
    const fields =
      entry.kind === "instance.update"
        ? { instance: entry.id }
        : entry.kind === "instance.detach"
          ? { instance: entry.id, assembly: backlink }
          : entry.kind === "instance.remove"
            ? { instance: entry.id, removal: instanceRemoval }
            : entry.kind === "assembly.remove"
              ? { assembly: { id: entry.id }, removal: assemblyRemoval }
              : {
                  assembly: {
                    id: entry.id,
                    ...(entry.part === undefined ? {} : { part: entry.part }),
                  },
                };
    return { ...saved, routed: entry.kind, ...fields } as SourceTargetResultV1;
  });
  const host: SourceTargetToolHostV1 = {
    mutate,
    recover: async () => null,
    observe: async () => {
      throw new Error("Catalog calls use their owning catalog");
    },
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  const validator = new AjvJsonSchemaValidator();
  const valid = (result: unknown) =>
    expect(
      validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.application_write as never)(result),
    ).toMatchObject({ valid: true });
  const write = async (entry: object) =>
    unwrap(await surface.call("application_write", { operations: [entry] }, context));
  const sent = () =>
    mutate.mock.calls.map(([, input]) => [input.operation, input.applicationWrite, input.routable]);

  // Instance updates: the result names the instance, never an assembly, and a part's detach also its released membership.
  for (const changes of INSTANCE_CHANGES) {
    const result = await write({ kind: "instance.update", id: record.id, changes });
    expect(result).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed", instance: { id: record.id } }],
    });
    expect(result.entries[0].assembly).toBeUndefined();
    valid(result);
  }
  const detached = await write({ kind: "instance.detach", id: record.id });
  expect(detached.entries).toEqual([
    { index: 0, outcome: "changed", instance: { id: record.id }, assembly: backlink },
  ]);
  valid(detached);
  expect(sent()).toEqual([
    ...INSTANCE_CHANGES.map((changes) => [
      "application-write",
      { operations: [{ kind: "instance.update", id: record.id, changes }] },
      true,
    ]),
    ["application-write", { operations: [{ kind: "instance.detach", id: record.id }] }, true],
  ]);

  // Assembly updates: params, placements and resolutions, an upgrade with params, the missing-part repairs, the record's replace, and both detaches. The result names the assembly.
  const before = mutate.mock.calls.length;
  for (const changes of ASSEMBLY_CHANGES) {
    const result = await write({ kind: "assembly.update", id: assembly.id, changes });
    expect(result).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed", assembly: { id: assembly.id } }],
    });
    expect(result.entries[0].instance).toBeUndefined();
    valid(result);
  }
  const whole = await write({ kind: "assembly.detach", id: assembly.id });
  expect(whole.entries).toEqual([{ index: 0, outcome: "changed", assembly: { id: assembly.id } }]);
  const part = await write({ kind: "assembly.detach", id: assembly.id, part: "record" });
  expect(part.entries).toEqual([
    { index: 0, outcome: "changed", assembly: { id: assembly.id, part: "record" } },
  ]);
  valid(whole);
  valid(part);
  expect(sent().slice(before)).toEqual([
    ...ASSEMBLY_CHANGES.map((changes) => [
      "application-write",
      { operations: [{ kind: "assembly.update", id: assembly.id, changes }] },
      true,
    ]),
    ["application-write", { operations: [{ kind: "assembly.detach", id: assembly.id }] }, true],
    [
      "application-write",
      { operations: [{ kind: "assembly.detach", id: assembly.id, part: "record" }] },
      true,
    ],
  ]);

  // Removals: each takes its own id and collections, and the result names the object removed and reports in removal what went and what stayed.
  const removing = mutate.mock.calls.length;
  const removedInstance = await write({ kind: "instance.remove", id: record.id });
  expect(removedInstance.entries).toEqual([
    { index: 0, outcome: "changed", instance: { id: record.id }, removal: instanceRemoval },
  ]);
  const removedAssembly = await write({
    kind: "assembly.remove",
    id: assembly.id,
    collections: "remove",
  });
  expect(removedAssembly.entries).toEqual([
    { index: 0, outcome: "changed", assembly: { id: assembly.id }, removal: assemblyRemoval },
  ]);
  valid(removedInstance);
  valid(removedAssembly);
  expect(sent().slice(removing)).toEqual([
    ["application-write", { operations: [{ kind: "instance.remove", id: record.id }] }, true],
    [
      "application-write",
      { operations: [{ kind: "assembly.remove", id: assembly.id, collections: "remove" }] },
      true,
    ],
  ]);
  // The report's rows are closed.
  expect(
    validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.application_write as never)({
      ...removedAssembly,
      entries: [
        {
          ...removedAssembly.entries[0],
          removal: { ...assemblyRemoval, kept: [{ path: "src/App.tsx", reason: "other" }] },
        },
      ],
    }).valid,
  ).toBe(false);

  // A change the other object takes passes the owner and is the catalog-instance module's refusal, which names where it belongs;
  // so is a rebind sent with fills: the module refuses it instead of dropping the fills.
  const calls = mutate.mock.calls.length;
  const rebind = { kind: "rebind", item: REPLACEMENT };
  await write({ kind: "instance.update", id: record.id, changes: { params: ASSEMBLY_PARAMS } });
  await write({ kind: "assembly.update", id: assembly.id, changes: { fills: CHANGED_FILLS } });
  await write({
    kind: "instance.update",
    id: record.id,
    changes: { repair: rebind, fills: CHANGED_FILLS },
  });
  expect(
    sent()
      .slice(calls)
      .map(([, applicationWrite]) => (applicationWrite as { operations: unknown[] }).operations),
  ).toEqual([
    [{ kind: "instance.update", id: record.id, changes: { params: ASSEMBLY_PARAMS } }],
    [{ kind: "assembly.update", id: assembly.id, changes: { fills: CHANGED_FILLS } }],
    [
      {
        kind: "instance.update",
        id: record.id,
        changes: { repair: rebind, fills: CHANGED_FILLS },
      },
    ],
  ]);
});

test("a saved mutation too large for one result keeps its status and says what it left out (#1155)", async () => {
  // An assembly upgrade resets every part's state sites (KST_CLIENT_STATE_RESET) and splices several modules.
  const resets = Array.from({ length: 900 }, (_, index) => ({
    code: "KST_CLIENT_STATE_RESET",
    fault: "user" as const,
    message: `State site ${index} of CustomersList resets`,
    repair: {
      id: "inspect-state-reset",
      params: { declaration: "src/CustomersCollectionPage.tsx#CustomersList", index },
    },
  }));
  const modules = Array.from({ length: 4 }, (_, index) => ({
    path: `src/M${index}.tsx`,
    change: "spliced" as const,
    lineCount: 1,
    changedLines: [[1, 1] as const],
    diff: "x".repeat(20_000),
  }));
  let result: SourceTargetResultV1 = {
    revision: 1,
    target,
    basis,
    savedBasis: basis,
    draft,
    status: "saved",
    routed: "assembly.update",
    assembly: { id: "a:tools" },
    modules,
    diagnostics: resets,
  };
  const host: SourceTargetToolHostV1 = {
    mutate: async () => result,
    recover: async () => null,
    observe: async () => {
      throw new Error("A mutation observes nothing here");
    },
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  const validator = new AjvJsonSchemaValidator();
  const upgrade = async () =>
    unwrap(
      await surface.call(
        "application_write",
        {
          operations: [
            {
              kind: "assembly.update",
              id: "a:tools",
              changes: { repair: { kind: "upgrade", versions: "current" } },
            },
          ],
        } as never,
        context,
      ),
    );
  const fitted = await upgrade();
  expect(fitted).toMatchObject({
    status: "saved",
    savedBasis: basis,
    entries: [{ index: 0, outcome: "changed", assembly: { id: "a:tools" } }],
    omitted: { fields: ["modules"] },
  });
  expect(fitted.modules).toBeUndefined();
  // Diagnostics go from the end; the count says how many.
  expect(fitted.omitted.diagnostics).toBeGreaterThan(0);
  expect(fitted.diagnostics.length + fitted.omitted.diagnostics).toBe(resets.length);
  expect(fitted.diagnostics.map((row: { message: string }) => row.message)).toEqual(
    resets.slice(0, fitted.diagnostics.length).map((row) => row.message),
  );
  expect(
    validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.application_write as never)(fitted),
  ).toMatchObject({ valid: true });
  // Leaving out the module diffs is enough when the diagnostics fit.
  result = { ...result, diagnostics: resets.slice(0, 3) };
  expect(await upgrade()).toMatchObject({
    status: "saved",
    diagnostics: resets.slice(0, 3).map((row) => ({ code: row.code })),
    omitted: { fields: ["modules"], diagnostics: 0 },
  });
  // A result that fits is sent whole.
  result = { ...result, modules: modules.slice(0, 1) };
  const whole = await upgrade();
  expect(whole.modules).toHaveLength(1);
  expect(whole.omitted).toBeUndefined();
  // The dropped overrides cannot be read again, so diagnostics go before them.
  result = { ...result, modules, diagnostics: resets, dropped: { record: ["c:z65jtg/id"] } };
  expect(await upgrade()).toMatchObject({
    status: "saved",
    entries: [{ dropped: { record: ["c:z65jtg/id"] } }],
    omitted: { fields: ["modules"] },
  });
  // Material facts alone are kept when even one diagnostic does not fit, and the status is still the host's.
  result = {
    ...result,
    diagnostics: [{ ...resets[0]!, message: "y".repeat(70_000) }],
    dropped: { record: ["z".repeat(70_000)] },
  };
  const material = await upgrade();
  expect(material).toMatchObject({
    status: "saved",
    savedBasis: basis,
    entries: [{ index: 0, outcome: "changed", assembly: { id: "a:tools" } }],
    diagnostics: [],
    omitted: { fields: ["modules", "entries[0].dropped"], diagnostics: 1 },
  });
  expect(material.entries[0]).not.toHaveProperty("dropped");
  expect(
    validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.application_write as never)(material),
  ).toMatchObject({ valid: true });
  // A refused result keeps its first diagnostic.
  result = {
    revision: 1,
    target,
    basis,
    draft,
    status: "refused",
    routed: "assembly.update",
    modules,
    diagnostics: resets,
  };
  const refused = await upgrade();
  expect(refused).toMatchObject({
    status: "refused",
    entries: [{ index: 0, outcome: "refused" }],
    omitted: { fields: ["modules"] },
  });
  expect(refused.diagnostics[0]).toMatchObject({ message: resets[0]!.message });
});

test("a write result's module rows are closed arms, and the list is omitted when empty", () => {
  const saved = {
    revision: 1 as const,
    target,
    basis,
    savedBasis: basis,
    draft,
    diagnostics: [],
    status: "saved" as const,
  };
  const valid = new AjvJsonSchemaValidator().getValidator(
    SOURCE_TARGET_RESULT_SCHEMAS_V1.application_write as never,
  );
  expect(valid(saved)).toMatchObject({ valid: true });
  for (const rows of [
    [],
    [{ path: "src/App.tsx", change: "spliced" }],
    [{ path: "src/App.tsx", change: "spliced", diff: "@@" }],
    [{ path: "src/App.tsx", change: "created", lineCount: 1, changedLines: [], diff: "@@" }],
    [{ path: "src/App.tsx", change: "created" }],
    [{ path: "src/App.tsx", change: "reprinted", lineCount: 1, changedLines: [], diff: "@@" }],
    [{ path: "src/App.tsx", change: "moved" }],
  ]) {
    expect(valid({ ...saved, modules: rows }).valid, JSON.stringify(rows)).toBe(false);
  }
});

// The classifier's several-targets batch carries `partFills`; no model tool takes them.
test("partFills are a host input: application_write takes none", async () => {
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => {
    throw new Error("unused");
  });
  const host: SourceTargetToolHostV1 = {
    mutate,
    recover: async () => null,
    observe: async () => {
      throw new Error("unused");
    },
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  const specs = sourceTargetToolSpecsV1();
  const update = (partFills: unknown) => ({
    operations: [
      {
        kind: "assembly.update",
        id: "a:tools",
        changes: { params: { withRemove: false }, partFills },
      },
    ],
  });
  const args = update({ main: { fills: {} } });
  // The tool refuses the field before the host, and its schema does not admit it.
  expect(unwrap(await surface.call("application_write", args as never, context))).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          id: "fix-source-request",
          params: {
            component: "application_write",
            reason: "request-shape",
            field: "operations[0].changes.partFills",
          },
        },
      },
    ],
  });
  expect(mutate).not.toHaveBeenCalled();
  expect(
    new AjvJsonSchemaValidator().getValidator(
      specs.find((row) => row.name === "application_write")!.inputSchema as never,
    )(args).valid,
  ).toBe(false);
  // No tool's name, description or schema names either.
  const served = JSON.stringify(specs);
  for (const name of ["partFills", "change-set", "change_set", "changeSet"])
    expect(served, name).not.toContain(name);
  // The host's decoder, whose value the save plans keep for replay, owns the field in its closed form.
  const query = { kind: "assembly-update", id: "a:tools", params: { withRemove: false } };
  const owned = ownCatalogInstanceUpdateQueryV1({
    ...query,
    partFills: {
      main: { fills: { title: { kind: "literal", value: "Tasks" } }, override: true },
      form: { fills: {} },
    },
  });
  expect(owned.partFills).toEqual({
    main: { fills: { title: { kind: "literal", value: "Tasks" } }, override: true },
    form: { fills: {} },
  });
  expect(ownCatalogInstanceUpdateQueryV1(JSON.parse(JSON.stringify(owned)))).toEqual(owned);
  for (const partFills of [
    [],
    { main: {} },
    { main: { fills: {}, override: false } },
    { main: { fills: {}, repair: { kind: "upgrade" } } },
    { main: { fills: [] } },
  ]) {
    expect(
      () => ownCatalogInstanceUpdateQueryV1({ ...query, partFills }),
      JSON.stringify(partFills),
    ).toThrow(TypeError);
  }
  // A part's other form names addresses inside it: no model tool takes it either.
  const label = { kind: "literal", value: "Tasks" };
  const child = {
    kind: "child-template",
    key: "c:own",
    template: { library: "Item" },
    fills: { label },
  };
  expect(
    unwrap(
      await surface.call(
        "application_write",
        update({ main: { at: { "root/title": label } } }) as never,
        context,
      ),
    ),
  ).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          params: {
            component: "application_write",
            reason: "request-shape",
            field: "operations[0].changes.partFills",
          },
        },
      },
    ],
  });
  expect(mutate).not.toHaveBeenCalled();
  const addressed = ownCatalogInstanceUpdateQueryV1({
    ...query,
    partFills: {
      main: {
        at: {
          "c:ggbpev/fields": { kind: "literal", value: [{ name: "phone" }] },
          "root/footer": child,
        },
      },
      form: { fills: {} },
    },
  });
  expect(addressed.partFills).toEqual({
    main: {
      at: {
        "c:ggbpev/fields": { kind: "literal", value: [{ name: "phone" }] },
        "root/footer": child,
      },
    },
    form: { fills: {} },
  });
  expect(ownCatalogInstanceUpdateQueryV1(JSON.parse(JSON.stringify(addressed)))).toEqual(addressed);
  // One form per part, no override beside an address, an address of a node and a slot, and a child with its key.
  for (const part of [
    { at: { "root/title": label }, override: true },
    { at: { "root/title": label }, fills: {} },
    { at: [] },
    { at: { title: label } },
    { at: { "main/title": label } },
    { at: { "c:one/": label } },
    { at: { "c:one/a/b": label } },
    { at: { "root/title": { kind: "nope" } } },
    { at: { "root/footer": { ...child, key: undefined } } },
  ]) {
    expect(
      () => ownCatalogInstanceUpdateQueryV1({ ...query, partFills: { main: part } }),
      JSON.stringify(part),
    ).toThrow(TypeError);
  }
});

/** The product-agent calls of the CRUD transcript (2026-10-10), as Pi received them. */
const RECIPE_FIELDS = {
  name: { type: "text", required: true },
  description: { type: "text" },
  ingredients: { type: "text", required: true },
  instructions: { type: "text", required: true },
  prepMinutes: { type: "number", required: true, default: 0 },
};
const RECIPE_PLACEMENTS = {
  main: { kind: "route", path: "src/Recipes.tsx", routePath: "/recipes" },
  record: { kind: "route", path: "src/Recipe.tsx", routePath: "/recipes/:id" },
};
const RECIPE_METADATA = {
  title: "Build cute recipe app",
  description: "Durable recipe collection with create, edit, remove and detail pages.",
};

test("application_write takes revision metadata beside its operations, as source_edit does", async () => {
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => ({
    revision: 1,
    target,
    basis,
    savedBasis: basis,
    draft,
    diagnostics: [],
    status: "saved",
  }));
  const host: SourceTargetToolHostV1 = {
    mutate,
    recover: async () => null,
    observe: async () => {
      throw new Error("unused");
    },
  };
  const surface = createSourceTargetToolSurfaceV1({ host });
  const specs = sourceTargetToolSpecsV1();
  const validator = new AjvJsonSchemaValidator();
  const create = {
    kind: "assembly.create",
    blueprint: "CRUD",
    params: {
      collection: "recipe",
      fields: RECIPE_FIELDS,
      titleField: "name",
      withRemove: true,
      withRecordPage: true,
    },
    placements: RECIPE_PLACEMENTS,
  };
  // The transcript's first call, with its blueprint named as an assembly.create entry takes it, is a valid call.
  const writeSchema = specs.find((row) => row.name === "application_write")!.inputSchema;
  const call = { operations: [create], metadata: RECIPE_METADATA };
  expect(validator.getValidator(writeSchema as never)(call)).toMatchObject({ valid: true });
  expect(toolArgumentViolationsV1(writeSchema, call)).toEqual([]);
  expect(unwrap(await surface.call("application_write", call, context))).toMatchObject({
    status: "saved",
  });
  expect(mutate.mock.calls[0]![1]).toMatchObject({
    operation: "application-write",
    metadata: RECIPE_METADATA,
    applicationWrite: {
      operations: [{ kind: "assembly.create", blueprint: "CRUD", placements: RECIPE_PLACEMENTS }],
    },
  });
  const update = {
    operations: [
      { kind: "assembly.update", id: "a:main", changes: { params: { withRemove: false } } },
    ],
    metadata: { title: "Drop remove" },
  };
  expect(validator.getValidator(writeSchema as never)(update)).toMatchObject({ valid: true });
  await surface.call("application_write", update, context);
  expect(mutate.mock.calls[1]![1]).toMatchObject({
    operation: "application-write",
    applicationWrite: { operations: update.operations },
    metadata: { title: "Drop remove" },
  });
  // Metadata on an entry is no field of it, and malformed metadata refuses, before the host.
  for (const args of [
    { operations: [{ ...create, metadata: RECIPE_METADATA }] },
    { ...call, metadata: { title: 3 } },
  ]) {
    expect(unwrap(await surface.call("application_write", args, context))).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
    });
  }
  expect(mutate).toHaveBeenCalledTimes(2);
  // A blueprint read reports each part's default module path.
  const read = {
    revision: 1,
    target,
    basis,
    draftBasis: basis,
    draft,
    outcome: "read",
    blueprint: "CRUD",
    description: "",
    params: [],
    parts: [
      { part: "collection", template: "Collection", placement: "module", path: "src/Recipe.ts" },
    ],
    targets: ["project"],
    diagnostics: [],
  };
  expect(
    validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.template_read as never)(read),
  ).toMatchObject({ valid: true });
});

test("the schema a model reads drops only the strict markers, and only as schema keywords", () => {
  const whole = {
    type: "object",
    additionalProperties: false,
    required: ["minLength"],
    properties: {
      minLength: { type: "string", minLength: 1 },
      additionalProperties: { const: false },
      map: { type: "object", additionalProperties: { type: "string", minLength: 1 } },
      list: { type: "array", items: { oneOf: [{ type: "object", additionalProperties: false }] } },
    },
  };
  expect(modelToolParametersV1(whole)).toEqual({
    type: "object",
    required: ["minLength"],
    properties: {
      minLength: { type: "string" },
      additionalProperties: { const: false },
      map: { type: "object", additionalProperties: { type: "string" } },
      list: { type: "array", items: { anyOf: [{ type: "object" }] } },
    },
  });
  for (const spec of sourceTargetToolSpecsV1()) {
    const declared = JSON.stringify(modelToolParametersV1(spec.inputSchema));
    expect(declared, spec.name).not.toContain('"additionalProperties":false');
    expect(declared, spec.name).not.toContain('"minLength":');
  }
});

test("a union over the hint limit is a named type, and its arms' uses count one by one", () => {
  const use = (name: string) => ({ $ref: `#/$defs/T_${name}` });
  const shape = { type: "object", properties: { x: { type: "string" } } };
  const arm = (kind: string) => ({
    type: "object",
    properties: { kind: { const: kind }, [`${kind}_field`]: { type: "string" }, m: use("Merged") },
    required: ["kind"],
  });
  const long = { anyOf: Array.from({ length: 30 }, (_, index) => arm(`kind-${index}`)) };
  const short = { anyOf: [arm("a"), arm("b")] };
  const { application_write: write } = namedShapesV1({
    application_write: {
      type: "object",
      properties: { long: use("Long"), short: use("Short") },
      $defs: { T_Long: long, T_Short: short, T_Merged: shape },
    },
    template_read: { type: "object" },
  });
  const entries = (write as unknown as { $defs: Record<string, { title?: string }> }).$defs;
  expect(entries.T_Long?.title).toBe("Long");
  expect(entries.T_Short?.title).toBeUndefined();
  expect(entries.T_Merged?.title).toBe("Merged");
  const $defs = { T_Merged: shape };
  expect(longArmHintsV1({ type: "object", properties: { long }, $defs })).toEqual([
    "/properties/long",
  ]);
  expect(longArmHintsV1({ type: "object", properties: { short }, $defs })).toEqual([]);
});

test("every tool's merged hints stay under the limit", () => {
  expect(
    sourceTargetToolSpecsV1({ protocols: ["patch", "source-edit", "bash"] }).flatMap((spec) =>
      longArmHintsV1(spec.inputSchema).map((at) => `${spec.name}${at}`),
    ),
  ).toEqual([]);
});

test("application_write's Operation declares the operations and every description reaches the model", () => {
  const spec = sourceTargetToolSpecsV1().find((row) => row.name === "application_write")!;
  const schema = modelToolParametersV1(spec.inputSchema) as {
    properties: { operations: { items: object } };
  };
  expect(schema.properties.operations.items).toEqual({
    type: "object",
    description: "An Operation.",
  });
  expect(spec.description).toContain("such as BooksList");
  const validate = new AjvJsonSchemaValidator().getValidator(spec.inputSchema);
  expect(validate({ operations: [{ kind: "area.dissolve", area: "billing" }] }).valid).toBe(true);
  expect(validate({ operations: [{ kind: "area.dissolve" }] }).valid).toBe(false);
  const texts: string[] = [];
  const walk = (node: unknown, properties = false): void => {
    if (Array.isArray(node)) node.forEach((item) => walk(item));
    else if (node !== null && typeof node === "object")
      for (const [key, value] of Object.entries(node)) {
        if (!properties && key === "description" && typeof value === "string") texts.push(value);
        else if (properties || !["const", "enum", "default", "examples"].includes(key))
          walk(value, key === "properties" || key === "$defs");
      }
  };
  walk(spec.inputSchema);
  const read = `${spec.description}${JSON.stringify(schema)}`;
  expect(
    [...new Set(texts)].filter(
      (text) => !read.includes(text) && !read.includes(JSON.stringify(text).slice(1, -1)),
    ),
  ).toEqual([]);
});

test("the schema a model reads merges a union's object arms and hints which fields go with which kind", () => {
  const arm = (kind: string, fields: object, required: readonly string[]) => ({
    type: "object",
    additionalProperties: false,
    properties: { kind: { const: kind }, ...fields },
    required: ["kind", ...required],
  });
  const text = { type: "string", minLength: 1, maxLength: 8, pattern: "^a$" };
  expect(
    modelToolParametersV1({
      type: "object",
      properties: {
        placement: {
          description: "Where it goes.",
          oneOf: [
            arm("route", { path: text, parent: text }, ["path"]),
            arm("module", { path: text }, ["path"]),
          ],
        },
        target: {
          oneOf: [arm("project", {}, []), arm("program", { programId: text }, ["programId"])],
        },
        operations: {
          type: "array",
          items: { oneOf: [arm("a", { x: text }, []), arm("b", { y: { type: "integer" } }, [])] },
        },
        mixed: { oneOf: [{ type: "string" }, arm("c", {}, []), arm("d", {}, [])] },
      },
    }),
  ).toEqual({
    type: "object",
    properties: {
      placement: {
        description: "Where it goes. route: path, parent?; module: path",
        type: "object",
        properties: {
          kind: { enum: ["route", "module"] },
          path: { type: "string" },
          parent: { type: "string" },
        },
        required: ["kind", "path"],
      },
      target: {
        type: "object",
        properties: { kind: { enum: ["project", "program"] }, programId: { type: "string" } },
        required: ["kind"],
      },
      operations: {
        type: "array",
        items: {
          description: "a: x?; b: y?",
          type: "object",
          properties: {
            kind: { enum: ["a", "b"] },
            x: { type: "string" },
            y: { type: "integer" },
          },
          required: ["kind"],
        },
      },
      mixed: {
        anyOf: [
          {
            type: "object",
            properties: { kind: { enum: ["c", "d"] } },
            required: ["kind"],
          },
          { type: "string" },
        ],
      },
    },
  });
});

test("a $defs entry is named exactly when the tools declared together use it more than once", () => {
  const use = (name: string) => ({ $ref: `#/$defs/T_${name}` });
  const arm = (kind: string, fields: object) => ({
    type: "object",
    properties: { kind: { const: kind }, ...fields },
    required: ["kind"],
  });
  const entry = (text: string) => ({
    type: "object",
    properties: { x: { type: "string", minLength: 1, description: text } },
  });
  const across = { T_Across: entry("across") };
  const { application_write: write, template_read: read } = namedShapesV1({
    application_write: {
      type: "object",
      properties: {
        once: use("Once"),
        // Two arms the model's merge folds into one property: one use.
        merged: {
          type: "array",
          items: { oneOf: [arm("a", { m: use("Merged") }), arm("b", { m: use("Merged") })] },
        },
        twice: use("Twice"),
        again: use("Twice"),
        across: use("Across"),
      },
      $defs: {
        T_Once: entry("once"),
        T_Merged: entry("merged"),
        T_Twice: entry("twice"),
        ...across,
      },
    },
    template_read: { type: "object", properties: { across: use("Across") }, $defs: across },
  });
  const titles = (schema: object) =>
    Object.fromEntries(
      Object.entries((schema as { $defs: Record<string, { title?: string }> }).$defs).map(
        ([name, definition]) => [name, definition.title],
      ),
    );
  expect(titles(write)).toEqual({
    T_Once: undefined,
    T_Merged: undefined,
    T_Twice: "Twice",
    T_Across: "Across",
  });
  expect(titles(read)).toEqual({ T_Across: "Across" });
  // An entry used once is written out with its members' descriptions; a named one is an object its use describes.
  const expanded = { type: "object", properties: { x: { type: "string", description: "once" } } };
  expect(modelToolParametersV1(write)).toEqual({
    type: "object",
    properties: {
      once: expanded,
      merged: {
        type: "array",
        items: {
          type: "object",
          properties: {
            kind: { enum: ["a", "b"] },
            m: { type: "object", properties: { x: { type: "string", description: "merged" } } },
          },
          required: ["kind"],
          description: "a: m?; b: m?",
        },
      },
      twice: { type: "object", description: "A Twice." },
      again: { type: "object", description: "A Twice." },
      across: { type: "object", description: "An Across." },
    },
  });
  expect(shapeDeclarationsV1(write)).toBe(
    "type Twice = {\n  /** twice */\n  x?: string;\n};\ntype Across = {\n  /** across */\n  x?: string;\n};",
  );
  // Only a whole set counts, and one name is one shape.
  expect(() => namedShapesV1({ application_write: write })).toThrow(/not one set/u);
  expect(() =>
    namedShapesV1({ application_write: write, template_read: { $defs: { T_Twice: entry("x") } } }),
  ).toThrow(/T_Twice differs/u);
  // application_write and template_read: the shapes the plans name.
  const specs = sourceTargetToolSpecsV1();
  const real = (name: string) => titles(specs.find((spec) => spec.name === name)!.inputSchema);
  expect(real("application_write")).toEqual({
    Application_Ref: "Ref",
    Application_Placement: "Placement",
    Application_Changes: "Changes",
    Application_Template: "Template",
    Application_Fill: "Fill",
    Application_Field: "Field",
    Application_Node: "Node",
    Application_RemoveCollections: "RemoveCollections",
    Application_Operation: "Operation",
  });
  expect(real("template_read")).toEqual({
    Application_Template: "Template",
    Application_Fill: "Fill",
  });
});

test("tool-argument schema violations name each offending argument path as KST_SOURCE_REQUEST_INVALID", () => {
  const writeSchema = sourceTargetToolSpecsV1().find(
    (row) => row.name === "application_write",
  )!.inputSchema;
  const args = {
    operations: [
      {
        kind: "assembly.create",
        blueprint: "CRUD",
        params: {},
        colour: "red",
        placements: { record: { kind: "route", routePath: "/r", extra: 1 } },
      },
    ],
  };
  const { diagnostics, omittedCount } = toolArgumentDiagnosticsV1(
    "application_write",
    writeSchema,
    args,
    "root: must not have additional properties",
  );
  expect(omittedCount).toBe(0);
  expect(diagnostics.map((row) => row.repair)).toEqual([
    {
      id: "fix-source-request",
      params: {
        component: "application_write",
        reason: "unsupported-field",
        field: "operations[0].colour",
        expected: "kind, blueprint, params, placements, area",
      },
    },
    // A route placement's path is optional: under file pages a create derives it.
    {
      id: "fix-source-request",
      params: {
        component: "application_write",
        reason: "unsupported-field",
        field: "operations[0].placements.record.extra",
        expected: "kind, path, routePath, parent",
      },
    },
  ]);
  expect(diagnostics.map((row) => row.message)).toEqual([
    "application_write argument operations[0].colour is not allowed there; allowed: kind, blueprint, params, placements, area",
    "application_write argument operations[0].placements.record.extra is not allowed there; allowed: kind, path, routePath, parent",
  ]);
  expect(
    diagnostics.every((row) => row.code === "KST_SOURCE_REQUEST_INVALID" && row.fault === "user"),
  ).toBe(true);
  // A discriminator outside every arm names the discriminator and its values.
  expect(
    toolArgumentViolationsV1(writeSchema, {
      operations: [
        {
          kind: "instance.create",
          template: { library: "AppShell" },
          fills: {},
          placement: { kind: "layout", path: "src/App.tsx" },
        },
      ],
    }),
  ).toEqual([
    {
      field: "operations[0].placement.kind",
      problem: "value",
      expected: 'one of "route", "new-module", "existing-module", "jsx"',
    },
  ]);
  // template_read's template is a Template or a blueprint or recipe: an undeclared field names the
  // whole union once.
  const readSchema = sourceTargetToolSpecsV1().find((row) => row.name === "template_read")!;
  expect(
    toolArgumentViolationsV1(readSchema.inputSchema, { template: { library: "X", extra: 1 } }),
  ).toEqual([
    {
      field: "template.extra",
      problem: "unknown",
      expected: `library (${(readSchema.inputSchema as { properties: { template: { description: string } } }).properties.template.description})`,
    },
  ]);
  // Arms sharing a discriminator value (member.tag by node or by module) name it once.
  const [kind] = toolArgumentViolationsV1(writeSchema, {
    operations: [{ kind: "entityRenames", from: "task2", to: "task" }],
  });
  expect(kind).toMatchObject({ field: "operations[0].kind", problem: "value" });
  const kinds = [...kind!.expected.matchAll(/"([^"]+)"/gu)].map((match) => match[1]);
  expect(kinds).toContain("member.tag");
  expect(new Set(kinds).size).toBe(kinds.length);
  // A union's description goes only with what breaks the union: a wrong value inside a matching arm keeps its own text.
  expect(
    toolArgumentViolationsV1(writeSchema, {
      operations: [
        {
          kind: "instance.update",
          id: "i:main",
          changes: { repair: { kind: "replace", discardEdits: false } },
        },
      ],
    }),
  ).toEqual([
    { field: "operations[0].changes.repair.discardEdits", problem: "value", expected: "true" },
  ]);
  // Nothing located: the validator's own text is kept.
  expect(
    toolArgumentDiagnosticsV1("template_search", {}, {}, "root: odd").diagnostics,
  ).toMatchObject([
    {
      code: "KST_SOURCE_REQUEST_INVALID",
      message: "template_search arguments do not match its input schema: root: odd",
      repair: { params: { component: "template_search", reason: "request-shape" } },
    },
  ]);
  // Only violations at the validator's reported paths are kept: it coerced "5", so only c is wrong.
  const closed = {
    type: "object",
    properties: { a: { type: "number" }, b: { type: "string" } },
    additionalProperties: false,
  };
  expect(
    toolArgumentDiagnosticsV1("t", closed, { a: "5", c: 1 }, "", [""]).diagnostics.map(
      (row) => row.repair?.params?.field,
    ),
  ).toEqual(["c"]);
  expect(
    toolArgumentDiagnosticsV1("t", closed, { a: "5", c: 1 }, "", ["elsewhere"]).diagnostics.map(
      (row) => row.repair?.params?.field,
    ),
  ).toEqual(["a", "c"]);
  // At most 20 diagnostics; the rest are counted.
  const many = toolArgumentDiagnosticsV1(
    "t",
    closed,
    Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`x${index}`, 1])),
    "",
    [""],
  );
  expect([many.diagnostics.length, many.omittedCount]).toEqual([20, 5]);
});

test("an object value is refused for the object arm its members fit, not a null or scalar arm", () => {
  const writeSchema = sourceTargetToolSpecsV1().find(
    (row) => row.name === "application_write",
  )!.inputSchema;
  // after.todo.1 of the 2026-11-25 scaffold-catalog run, refused then as "must be of type null":
  // an update fill is a child list, a Ref or null, and this child list lacks its kind. A child's
  // missing key is the host's to refuse, naming the recorded keys (catalog-instance.ts).
  const update = (actions: unknown) => ({
    operations: [{ kind: "instance.update", id: "i:kd1c084a9d6", changes: { fills: { actions } } }],
  });
  const item = { template: { library: "CreateRecordAction" }, fills: {} };
  expect(toolArgumentViolationsV1(writeSchema, update({ items: [item] }))).toEqual([
    {
      field: "operations[0].changes.fills.actions.kind",
      problem: "missing",
      expected: '"child-list"',
    },
  ]);
  // More violations inside the child list than in a Ref still name the child list its items fit.
  const odd = { ...item, label: "x" };
  expect(
    toolArgumentViolationsV1(writeSchema, update({ items: [odd, odd] })).map((row) => row.field),
  ).toEqual([
    "operations[0].changes.fills.actions.kind",
    "operations[0].changes.fills.actions.items[0].label",
    "operations[0].changes.fills.actions.items[1].label",
  ]);
  // The message names the constant a missing member takes.
  expect(
    toolArgumentDiagnosticsV1("application_write", writeSchema, update({ items: [item] }), "")
      .diagnostics[0]!.message,
  ).toBe(
    'application_write argument operations[0].changes.fills.actions.kind is required: "child-list"',
  );
  // A scalar arm stays the one a scalar meant.
  expect(toolArgumentViolationsV1(writeSchema, update("x"))).toEqual([
    { field: "operations[0].changes.fills.actions", problem: "type", expected: "object" },
  ]);
  // An object no object arm declares a member of, where a string or a Ref goes, is refused as
  // not the string, not as a Ref missing its ref.
  expect(
    toolArgumentViolationsV1(writeSchema, {
      operations: [{ kind: "instance.update", id: { id: "i:k1" }, changes: {} }],
    }),
  ).toEqual([{ field: "operations[0].id", problem: "type", expected: "string" }]);
});

test("a JSX placement parent takes a component's decl: id; a parent of no form names the four forms", async () => {
  const writeSchema = sourceTargetToolSpecsV1().find(
    (row) => row.name === "application_write",
  )!.inputSchema;
  // Call 67 of the 2026-11-20 task tracker run, refused then as "must be of type object".
  const create = (parent: unknown) => ({
    kind: "instance.create",
    template: { library: "RecordKanban" },
    fills: {
      collection: { kind: "literal", value: "task" },
      statusField: { kind: "field-path", path: ["status"] },
      titleField: { kind: "field-path", path: ["title"] },
      columnOrder: { kind: "literal", value: ["todo", "doing", "done"] },
      cardActions: {
        kind: "child-list",
        items: [{ template: { library: "OpenRecordPageAction" }, fills: {} }],
      },
    },
    placement: { kind: "jsx", parent, placement: { kind: "last" } },
  });
  const call = {
    operations: [create("decl:routes/tasks/all/index#TaskCollectionPage")],
    metadata: { title: "Add task kanban board" },
  };
  expect(new AjvJsonSchemaValidator().getValidator(writeSchema as never)(call)).toMatchObject({
    valid: true,
  });
  expect(toolArgumentViolationsV1(writeSchema, call)).toEqual([]);
  const { diagnostics } = toolArgumentDiagnosticsV1(
    "application_write",
    writeSchema,
    { operations: [create("TaskCollectionPage")] },
    "fallback",
  );
  expect(diagnostics).toHaveLength(1);
  expect(diagnostics[0]).toMatchObject({
    code: "KST_SOURCE_REQUEST_INVALID",
    repair: { params: { field: "operations[0].placement.parent", reason: "request-shape" } },
  });
  for (const form of [
    'ComponentRef {kind: "component", path, name}',
    "decl:<module stem>#<Name>",
    "an element address",
    "a Ref",
  ])
    expect(diagnostics[0]!.message).toContain(form);
  // A union whose forms are all objects keeps the exact violation for a string.
  expect(
    toolArgumentViolationsV1(writeSchema, {
      operations: [{ ...create("decl:app#App"), template: "RecordKanban" }],
    }),
  ).toEqual([{ field: "operations[0].template", problem: "type", expected: "object" }]);
  // The contract keeps the id for the adapter; one whose stem is no module stem refuses there.
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => ({
    revision: 1,
    target,
    basis,
    savedBasis: basis,
    draft,
    diagnostics: [],
    status: "saved",
  }));
  const surface = createSourceTargetToolSurfaceV1({
    host: {
      mutate,
      recover: async () => null,
      observe: async () => {
        throw new Error("unused");
      },
    },
  });
  await surface.call("application_write", call, context);
  expect(mutate.mock.calls[0]![1]).toMatchObject({
    applicationWrite: {
      operations: [{ placement: { parent: "decl:routes/tasks/all/index#TaskCollectionPage" } }],
    },
  });
  expect(
    unwrap(
      await surface.call(
        "application_write",
        { operations: [create("decl:/src/tasks#TaskList")] },
        context,
      ),
    ),
  ).toMatchObject({ outcome: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });
  expect(mutate).toHaveBeenCalledTimes(1);
});

test("a JSX placement's parent and sibling take short handles beside base, which the schema admits", async () => {
  const writeSchema = sourceTargetToolSpecsV1().find(
    (row) => row.name === "application_write",
  )!.inputSchema;
  const base = `b3:${"7".repeat(32)}:src/routes/tasks/[id].tsx`;
  const create = (parent: string, sibling: string) => ({
    kind: "instance.create",
    template: { library: "CalloutElement" },
    fills: {},
    placement: { kind: "jsx", parent, placement: { kind: "before", sibling } },
  });
  const tag = (rest: string) => `${rest}@${authoredSiteHandleTag(`${base}${rest}`)}`;
  const short = { base, operations: [create(tag("#TaskPage:s5"), tag(":s0"))] };
  expect(toolArgumentViolationsV1(writeSchema, short)).toEqual([]);
  expect(
    toolArgumentViolationsV1(writeSchema, { base: [base], operations: short.operations }),
  ).toMatchObject([{ field: "base" }]);
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => ({
    revision: 1,
    target,
    basis,
    savedBasis: basis,
    draft,
    diagnostics: [],
    status: "saved",
  }));
  const surface = createSourceTargetToolSurfaceV1({
    host: {
      mutate,
      recover: async () => null,
      observe: async () => {
        throw new Error("unused");
      },
    },
  });
  await surface.call("application_write", short, context);
  await surface.call(
    "application_write",
    { operations: [create(`${base}#TaskPage:s5`, `${base}:s0`)] },
    context,
  );
  const [joined, whole] = mutate.mock.calls.map(([, request]) => request.applicationWrite);
  expect(joined).toEqual(whole);
  expect(
    unwrap(await surface.call("application_write", { operations: short.operations }, context)),
  ).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { field: "operations[0].placement" } },
      },
    ],
  });
  expect(mutate).toHaveBeenCalledTimes(2);
});

test("an instance.update with malformed nested fills reports the exact path and a small correct shape", async () => {
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>();
  const surface = createSourceTargetToolSurfaceV1({
    host: {
      mutate,
      recover: async () => null,
      observe: async () => {
        throw new Error("malformed fills never observe");
      },
    },
  });
  const nested = (fills: unknown, key: string | undefined) => ({
    list: {
      kind: "child-template",
      key: "c:list",
      template: { library: "RecordList" },
      fills: {
        toolbarActions: {
          kind: "child-list",
          items: [
            {
              ...(key === undefined ? {} : { key }),
              template: { library: "CreateRecordAction" },
              fills,
            },
          ],
        },
      },
    },
  });
  const prefix = "operations[0].changes.fills";
  const at = `${prefix}.list.fills.toolbarActions.items[0].fills`;
  const update = (fills: unknown) => ({
    operations: [{ kind: "instance.update", id: "i:main", changes: { fills } }],
  });
  const refused = unwrap(
    await surface.call(
      "application_write",
      update(nested({ kind: "literal", value: [] }, "c:create")),
      context,
    ),
  );
  expect(refused).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        message: expect.stringContaining(at + " must be a slot map"),
        repair: {
          id: "fix-source-request",
          params: {
            component: "application_write",
            reason: "request-shape",
            field: at,
            expected: 'a slot map, for example {"fields":{"kind":"literal","value":[]}}',
          },
        },
      },
    ],
  });
  const flat = unwrap(
    await surface.call(
      "application_write",
      update({ "list/columns": { kind: "literal", value: [] } }),
      context,
    ),
  );
  expect(flat).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          params: {
            field: `${prefix}["list/columns"]`,
            expected:
              "a top-level slot name; put descendant slots inside the child's fills map, keeping its recorded key",
          },
        },
      },
    ],
  });
  expect(mutate).not.toHaveBeenCalled();
});

test("a routed refusal keeps the repair its producer chose: an assembly's repair is not served under a template instance's name", async () => {
  const produced = [
    ["KST_ASSEMBLY_RECORD_MISSING", "replace-assembly-record", { id: "a:tools" }],
    ["KST_ASSEMBLY_RECORD_MISSING", "detach-assembly", { id: "a:tools" }],
    ["KST_ASSEMBLY_RECORD_MISSING", "reread-catalog-instances", { id: "a:tools" }],
    [
      "KST_TEMPLATE_VERSION_UNAVAILABLE",
      "upgrade-catalog-instance",
      { id: "i:tools", versions: "current" },
    ],
    [
      "KST_TEMPLATE_VERSION_UNAVAILABLE",
      "upgrade-assembly",
      { id: "a:tools", versions: "current" },
    ],
    ["KST_TEMPLATE_VERSION_UNAVAILABLE", "detach-assembly", { id: "a:tools" }],
    ["KST_ASSEMBLY_PART_MISSING", "recreate-assembly-part", { id: "a:tools", part: "record" }],
    ["KST_ASSEMBLY_PART_MISSING", "skip-assembly-part", { id: "a:tools", part: "record" }],
    ["KST_ASSEMBLY_PART_NOT_RECREATABLE", "detach-assembly", { id: "a:tools", part: "record" }],
    [
      "KST_REMOVAL_LEAVES_DEPENDENTS",
      "remove-assembly",
      {
        path: "src/app.tsx",
        reason: "assembly-part",
        id: "a:tools",
        part: "main",
        instance: "i:tools",
      },
    ],
    [
      "KST_ASSEMBLY_OVERRIDE_CONFLICT",
      "resolve-assembly-override",
      { part: "main", address: "root/title", options: ["keep", "take"] },
    ],
    [
      "KST_ASSEMBLY_PART_PLACEMENT_UNAVAILABLE",
      "fix-assembly-placement",
      { blueprint: "RecordPages", part: "record", reason: "missing" },
    ],
    [
      "KST_ASSEMBLY_SHARED_PARAM_SLOT",
      "update-assembly-params",
      {
        id: "a:tools",
        params: ["title"],
        instance: "i:tools",
        part: "main",
        slots: ["root/title"],
        parts: ["record"],
        override: true,
      },
    ],
    [
      "KST_ASSEMBLY_SHARED_PARAM_SLOT",
      "override-assembly-part",
      {
        id: "a:tools",
        unchangeable: ["collection"],
        instance: "i:tools",
        part: "main",
        slots: ["root/collection"],
        parts: ["record"],
        override: true,
      },
    ],
    [
      "KST_TEMPLATE_INSTANCE_NOT_FOUND",
      "reread-catalog-instances",
      { id: "i:tools", reason: "instance-not-found" },
    ],
  ] as const;
  let next = 0;
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => {
    const [code, id, params] = produced[next++]!;
    return {
      revision: 1,
      target,
      basis,
      draft,
      status: "refused",
      routed: "assembly.update",
      diagnostics: [{ code, fault: "user", message: `${code} refusal`, repair: { id, params } }],
    };
  });
  const surface = createSourceTargetToolSurfaceV1({
    host: {
      mutate,
      recover: async () => null,
      observe: async () => {
        throw new Error("unused");
      },
    },
  });
  for (const [code, id, params] of produced) {
    const result = unwrap(
      await surface.call(
        "application_write",
        { operations: [{ kind: "assembly.update", id: "a:tools", changes: { params: {} } }] },
        context,
      ),
    );
    expect(result.entries).toEqual([{ index: 0, outcome: "refused" }]);
    expect(result.diagnostics, `${code} ${id}`).toEqual([
      { code, fault: "user", message: `${code} refusal`, repair: { id, params } },
    ]);
  }
});
