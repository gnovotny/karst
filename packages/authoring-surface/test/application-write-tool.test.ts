import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { authoredSiteHandleTag } from "@karst/atlas";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModulesSync } from "@karst/nf-transform";
import {
  nfLineDiffHunksV1,
  nfModuleTextV1,
  nfStatementLinesV1,
  renderNfModuleHunksV1,
} from "@karst/nf-transform/nf-operations";
import { describe, expect, test, vi } from "vitest";
import { AUTHORING_MATCH_INPUTS_V3 } from "../src/authoring-results-v3.js";
import { toolArgumentViolationsV1 } from "../src/final-authoring-surface.js";
import { preparePatchSourceDeltaV1 } from "./patch-source-delta";
import type { SourceTargetBasisV1, SourceTargetResultV1 } from "../src/source-target-contract.js";
import { SOURCE_TARGET_RESULT_SCHEMAS_V1 } from "../src/source-target-results.schemas.js";
import {
  createSourceTargetToolSurfaceV1,
  sourceTargetToolSpecsV1,
  type SourceTargetScopeV1,
  type SourceTargetToolHostV1,
} from "../src/source-target-tools.js";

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
      sessionId: "application",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"c".repeat(32)}`,
    },
    derivationContextId: `dc1_b3:${"d".repeat(32)}`,
  },
};
const draft = { generation: 2, dirty: false, invalidated: false };
const context = {
  revision: 1 as const,
  transport: "mcp" as const,
  invocationId: `ati1_b3:${"e".repeat(32)}` as const,
  attachment: { revision: 1 as const, client: "pi" as const, key: "conversation" },
};
const unwrap = (value: unknown) =>
  (value as { structuredContent: Record<string, any> }).structuredContent;
const operations = [
  { kind: "area.create", slug: "billing", name: "Billing" },
  { kind: "member.tag", node: "decl:billing/Invoice#Invoice", area: "billing" },
];
const saved: SourceTargetResultV1 = {
  revision: 1,
  target,
  basis,
  status: "saved",
  draft,
  diagnostics: [],
  savedBasis: basis,
  application: {
    entries: [
      { index: 0, outcome: "changed", created: ["area:billing"] },
      { index: 1, outcome: "changed", area: "billing", rule: "tag" },
    ],
    areaDiagnostics: [
      {
        code: "KST_AREA_INCONSISTENT",
        reason: "near-duplicate-slug",
        nodes: ["area:billing", "area:biling"],
        repair: {
          id: "apply-application-operation",
          params: { operation: "member.move", area: "billing" },
        },
      },
    ],
  },
};
const validate = (name: string, value: unknown) =>
  new AjvJsonSchemaValidator().getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1[name] as never)(value);

function surface(methods: Partial<SourceTargetToolHostV1> = {}, scope?: SourceTargetScopeV1) {
  const mutate = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => saved);
  const host: SourceTargetToolHostV1 = {
    observe: async () => {
      throw new Error("unused");
    },
    mutate,
    recover: async () => saved,
    ...methods,
  };
  const tools = createSourceTargetToolSurfaceV1({
    host,
    ...(scope === undefined ? {} : { scope }),
  });
  return {
    mutate,
    call: async (name: string, args: object) =>
      unwrap(await tools.call(name, args as never, context)),
  };
}

test("application_write dispatches the owned operations and serves each entry beside the mutation envelope", async () => {
  const h = surface();
  const result = await h.call("application_write", { operations });
  expect(h.mutate.mock.calls).toEqual([
    [
      target,
      {
        context: expect.objectContaining({ invocationId: context.invocationId }),
        operation: "application-write",
        applicationWrite: { operations },
        routable: true,
      },
    ],
  ]);
  const { application, ...envelope } = saved;
  expect(result).toEqual({
    ...envelope,
    entries: application!.entries,
    areaDiagnostics: application!.areaDiagnostics,
  });
  expect(validate("application_write", result)).toMatchObject({ valid: true });
  // The host's explicit basis still reaches the write, though the declaration omits it.
  await h.call("application_write", { operations, basis });
  expect(h.mutate.mock.calls[1]![1]).toMatchObject({ basis });
  const spec = sourceTargetToolSpecsV1().find((row) => row.name === "application_write")!;
  expect(Object.keys((spec.inputSchema as { properties: object }).properties).sort()).toEqual([
    "base",
    "confirmation",
    "dryRun",
    "metadata",
    "operations",
    "target",
  ]);
});

test("an oversized dry run sheds its modules and names no paths: its arm has none", async () => {
  const modules = Array.from({ length: 24 }, (_, index) => ({
    path: `src/routes/page-${index}.tsx`,
    change: "spliced" as const,
    lineCount: 400,
    changedLines: [[1, 40]] as [number, number][],
    diff: `@@\n${`+${"x".repeat(99)}\n`.repeat(40)}`,
  }));
  const h = surface({
    dryRunApplicationWrite: async () => ({
      revision: 1,
      target,
      basis,
      draft,
      diagnostics: [],
      outcome: "previewed",
      confirmation: { required: false },
      modules,
    }),
  });
  const result = await h.call("application_write", { operations, dryRun: true });
  expect(result).toMatchObject({ outcome: "previewed", omitted: { fields: ["modules"] } });
  expect(result).not.toHaveProperty("paths");
  expect(validate("application_write", result)).toMatchObject({ valid: true });
});

test("application_write relays owned revision metadata to the host, and refuses a malformed one before it", async () => {
  const h = surface();
  await h.call("application_write", {
    operations,
    metadata: { title: "Add billing area", description: "Tag the invoice" },
  });
  expect(h.mutate.mock.calls[0]![1]).toMatchObject({
    applicationWrite: { operations },
    metadata: { title: "Add billing area", description: "Tag the invoice" },
  });
  await h.call("application_write", { operations });
  expect(h.mutate.mock.calls[1]![1]).not.toHaveProperty("metadata");
  const refused = await h.call("application_write", { operations, metadata: { summary: "x" } });
  expect(refused).toMatchObject({
    outcome: "refused",
    diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }],
  });
  expect(h.mutate).toHaveBeenCalledTimes(2);
});

test("a refused write is served with its diagnostics and no entries", async () => {
  const diagnostic = {
    code: "KST_SOURCE_OPERATION_INAPPLICABLE",
    fault: "user" as const,
    message: "the tag names area orders; member.move moves it",
    repair: {
      id: "fix-source-operation",
      params: {
        index: 1,
        operation: "member.tag",
        reason: "target",
        detail: "the tag names area orders",
      },
    },
  };
  const h = surface({
    mutate: async () => ({
      revision: 1,
      target,
      basis,
      status: "refused",
      draft,
      diagnostics: [diagnostic],
    }),
  });
  const result = await h.call("application_write", { operations });
  expect(result).toMatchObject({
    status: "refused",
    diagnostics: [{ code: "KST_SOURCE_OPERATION_INAPPLICABLE", repair: { params: { index: 1 } } }],
  });
  expect(result).not.toHaveProperty("entries");
  expect(validate("application_write", result)).toMatchObject({ valid: true });
});

test("recover_write serves a recovered write's entries beside its envelope", async () => {
  const result = await surface().call("recover_write", {});
  expect(result).toMatchObject({
    outcome: "recovered",
    result: { status: "saved", entries: saved.application!.entries },
  });
  expect(result.result).not.toHaveProperty("application");
  expect(validate("recover_write", result)).toMatchObject({ valid: true });
});

test.each([
  ["an unknown field", { operations, scope: "all" }, "scope"],
  ["no operations", { operations: [] }, "operations"],
  [
    "an area node as a member",
    { operations: [{ kind: "member.tag", node: "area:billing", area: "billing" }] },
    "operations[0].node",
  ],
  [
    "both node and module",
    { operations: [{ kind: "member.untag", node: "decl:a#A", module: "a" }] },
    "operations[0].module",
  ],
])(
  "%s refuses KST_SOURCE_REQUEST_INVALID request-shape before the host writes",
  async (_name, args, field) => {
    const h = surface();
    expect(await h.call("application_write", args)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: { component: "application_write", reason: "request-shape", field },
          },
        },
      ],
    });
    expect(h.mutate).not.toHaveBeenCalled();
  },
);

describe("a routed write's one result, live and recovered", () => {
  const removal = {
    instances: ["i:k1"],
    declarations: [],
    routes: [],
    collections: [],
    kept: [],
    deadLinks: [],
  };
  const declared = [{ slot: "title", name: "CardTitle", key: "c:title" }];
  const skippedChecks = { normalization: [], moduleTypeChecks: ["src/Card.tsx"] };
  const assembly = {
    id: "a:k1",
    path: "src/crud.assembly.ts",
    blueprint: { name: "Crud", version: `v:${"0".repeat(32)}` },
    params: { title: "Notes" },
  };
  const parts = [
    { part: "list", instance: "i:list", name: "List", declared: [] },
    { part: "collection", state: "borrowed", collection: "notes" },
  ];
  const shapes: readonly (readonly [string, Partial<SourceTargetResultV1>, object])[] = [
    [
      "instance.create",
      {
        template: {
          instance: "i:k1",
          name: "Card",
          covered: true,
          declared,
          link: "added",
          skippedChecks,
        },
      },
      { instance: { id: "i:k1" }, name: "Card", declared, covered: true, link: "added" },
    ],
    [
      "assembly.create",
      { assembly, parts, covered: false, skippedChecks } as never,
      { assembly, parts, covered: false },
    ],
    ["instance.update", { instance: "i:k1" }, { instance: { id: "i:k1" } }],
    [
      "assembly.update",
      { assembly: { id: "a:k1" }, dropped: { list: ["root/title"] } },
      { assembly: { id: "a:k1" }, dropped: { list: ["root/title"] } },
    ],
    ["instance.remove", { instance: "i:k1", removal }, { instance: { id: "i:k1" }, removal }],
    [
      "assembly.remove",
      { assembly: { id: "a:k1" }, removal },
      { assembly: { id: "a:k1" }, removal },
    ],
    ["instance.detach", { instance: "i:k1" }, { instance: { id: "i:k1" } }],
    [
      "assembly.detach",
      { assembly: { id: "a:k1", part: "list" } },
      { assembly: { id: "a:k1", part: "list" } },
    ],
    [
      "instance.detach",
      { instance: "i:k1", assembly: { id: "a:k1", part: "list" } },
      { instance: { id: "i:k1" }, assembly: { id: "a:k1", part: "list" } },
    ],
  ];
  /** A host answering with `result`, for a write and a recovery of it alike. */
  const answering = (result: SourceTargetResultV1) =>
    surface({ mutate: async () => result, recover: async () => result });
  const write = (h: ReturnType<typeof surface>) =>
    h.call("application_write", { operations: [{ kind: "instance.detach", id: "i:k1" }] });

  test.each(shapes)("%s: %j moves to its entry", async (routed, fields, entry) => {
    const result = {
      ...saved,
      application: undefined,
      ...fields,
      routed,
    } as unknown as SourceTargetResultV1;
    const { application: _application, ...plain } = result;
    const h = answering(plain);
    const live = await write(h);
    expect(live.entries).toEqual([{ index: 0, outcome: "changed", ...entry }]);
    for (const field of [
      "routed",
      "template",
      "instance",
      "assembly",
      "parts",
      "removal",
      "dropped",
      "covered",
    ])
      expect(live, field).not.toHaveProperty(field);
    const checked = validate("application_write", live);
    expect(checked, JSON.stringify(checked.errorMessage)).toMatchObject({ valid: true });
    const recovered = await h.call("recover_write", {});
    expect(recovered).toMatchObject({ outcome: "recovered" });
    expect(recovered.result).toEqual(live);
    const recoveredCheck = validate("recover_write", recovered);
    expect(recoveredCheck, JSON.stringify(recoveredCheck.errorMessage)).toMatchObject({
      valid: true,
    });
    // One assessment produces skippedChecks: it stays at the top, from a created instance too.
    if ("skippedChecks" in fields || "template" in fields)
      expect(live.skippedChecks).toEqual(skippedChecks);
  });

  test.each([
    ["saved", "changed"],
    ["drafted", "drafted"],
    ["unchanged", "unchanged"],
    ["refused", "refused"],
  ])("a status of %s reads %s", async (status, outcome) => {
    const { application: _application, ...envelope } = saved;
    const live = await write(
      answering({ ...envelope, status, routed: "instance.detach" } as SourceTargetResultV1),
    );
    expect(live.status).toBe(status);
    expect(live.entries).toEqual([{ index: 0, outcome }]);
    expect(validate("application_write", live)).toMatchObject({ valid: true });
  });

  test("a held or uncertain result carries no entries, the marker or a moved field", async () => {
    const { application: _application, ...envelope } = saved;
    for (const status of ["confirmation-required", "uncertain"]) {
      const live = await write(
        answering({
          ...envelope,
          status,
          routed: "instance.update",
          instance: "i:k1",
        } as SourceTargetResultV1),
      );
      expect(live.status).toBe(status);
      for (const field of ["entries", "routed", "instance"])
        expect(live, `${status} ${field}`).not.toHaveProperty(field);
    }
  });

  test("a batch entry takes no routed field, and no drafted outcome", () => {
    const { application: _application, ...envelope } = saved;
    expect(
      validate("application_write", {
        ...envelope,
        entries: [{ index: 0, outcome: "changed", instance: { root: "decl:app#App" }, parts: {} }],
      }),
    ).toMatchObject({ valid: false });
    expect(
      validate("application_write", {
        ...envelope,
        entries: [{ index: 0, outcome: "drafted", created: ["area:billing"] }],
      }),
    ).toMatchObject({ valid: false });
  });

  test("an oversized routed result stays saved in its material form, naming what it shed", async () => {
    const { application: _application, ...envelope } = saved;
    const large = {
      ...envelope,
      routed: "instance.remove",
      instance: "i:k1",
      removal: {
        ...removal,
        kept: Array.from({ length: 4_000 }, (_, index) => ({
          path: `src/modules/${"long/".repeat(5)}${index}.tsx`,
          reason: "code",
        })),
      },
    } as unknown as SourceTargetResultV1;
    const h = answering(large);
    const live = await h.call("application_write", {
      operations: [{ kind: "instance.remove", id: "i:k1" }],
    });
    expect(live).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed", instance: { id: "i:k1" } }],
      omitted: { fields: expect.arrayContaining(["entries[0].removal"]) },
    });
    expect(live.entries[0]).not.toHaveProperty("removal");
    expect(live).not.toHaveProperty("routed");
    const checked = validate("application_write", live);
    expect(checked, JSON.stringify(checked.errorMessage)).toMatchObject({ valid: true });
    // Recovery fits it the same way.
    const recovered = await h.call("recover_write", {});
    expect(recovered.result).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed", instance: { id: "i:k1" } }],
    });
    expect(validate("recover_write", recovered)).toMatchObject({ valid: true });
  });
});

describe("a program target", () => {
  const program = { kind: "program", programId: "orders" } as const;
  const create = {
    kind: "instance.create",
    template: { library: "BadgeElement" },
    fills: {},
    placement: { kind: "new-module", path: "karst-programs/orders/Badge.tsx" },
  };
  const update = { kind: "instance.update", id: "i:k1", changes: { fills: {} } };
  const scope = (projectTarget: boolean): SourceTargetScopeV1 => ({
    defaultTarget: program,
    projectTarget,
    admit: async () => undefined,
  });
  const programSaved: SourceTargetResultV1 = {
    ...saved,
    target: program,
    application: undefined,
    routed: "instance.update",
  };

  test("an omitted target is the scope's program, and application_write runs one routable entry there", async () => {
    const h = surface({}, scope(false));
    await h.call("application_write", { operations: [update] });
    expect(h.mutate.mock.calls[0]![0]).toEqual(program);
    expect(h.mutate.mock.calls[0]![1]).toMatchObject({
      operation: "application-write",
      applicationWrite: { operations: [update] },
      routable: true,
    });
    // An explicit target still wins.
    await h.call("application_write", { operations: [update], target });
    expect(h.mutate.mock.calls[1]![0]).toEqual(target);
    // Without a scope an omitted target stays the project.
    const unscoped = surface();
    await unscoped.call("application_write", { operations: [update] });
    expect(unscoped.mutate.mock.calls[0]![0]).toEqual(target);
  });

  test.each([
    ["an area write", operations, 0, "area.create is not supported on a program"],
    [
      "a node operation",
      [{ kind: "jsx.remove", target: "r1:src/panel.tsx#Panel:e3" }],
      0,
      "jsx.remove is not supported on a program",
    ],
    ["a refactor", [{ kind: "rename", target: "decl:a#A", name: "B" }], 0, "rename is not"],
    [
      "a recipe",
      [{ kind: "recipe.expand", recipe: "TaskArea", params: {} }],
      0,
      "recipe.expand is not",
    ],
    ["a routed kind with area", [{ ...create, area: "billing" }], 0, "takes no area"],
    ["two routed entries", [create, update], 1, "one operation per request"],
    ["a routed entry beside another", [create, operations[0]], 1, "area.create is not"],
  ])("%s refuses unsupported-operation naming its entry", async (_name, rows, index, text) => {
    const h = surface();
    const result = await h.call("application_write", { operations: rows, target: program });
    expect(result).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message: expect.stringContaining(text),
          repair: {
            id: "fix-source-request",
            params: {
              component: "application_write",
              reason: "unsupported-operation",
              field: `operations[${index}]`,
              index,
            },
          },
        },
      ],
    });
    expect(h.mutate).not.toHaveBeenCalled();
  });

  test("the refusal names the project target only when the conversation has it", async () => {
    const refused = (projectTarget: boolean) =>
      surface({}, scope(projectTarget)).call("application_write", { operations });
    const withProject = await refused(true);
    expect(withProject.diagnostics[0]).toMatchObject({
      message: expect.stringContaining('target: {kind: "project"}'),
      repair: { params: { expected: 'target: {kind: "project"}' } },
    });
    const without = await refused(false);
    expect(without.diagnostics[0].message).not.toContain("project");
    expect(without.diagnostics[0].repair.params).not.toHaveProperty("expected");
    // A project conversation may name a program; it still has the project.
    const unscoped = await surface().call("application_write", {
      operations,
      target: program,
    });
    expect(unscoped.diagnostics[0].message).toContain('target: {kind: "project"}');
  });

  test("owning comes first: a forward reference and a malformed field keep their own refusals", async () => {
    const h = surface();
    expect(
      await h.call("application_write", {
        target: program,
        operations: [{ kind: "instance.update", id: { ref: 0 }, changes: {} }],
      }),
    ).toMatchObject({ diagnostics: [{ code: "KST_APPLICATION_REFERENCE_UNRESOLVED" }] });
    expect(
      await h.call("application_write", {
        target: program,
        operations: [{ kind: "area.create", slug: "NOT A SLUG" }],
      }),
    ).toMatchObject({ diagnostics: [{ repair: { params: { reason: "request-shape" } } }] });
    expect(h.mutate).not.toHaveBeenCalled();
  });

  describe("a routed not-found refusal", () => {
    const refusing = (diagnostic: Record<string, unknown>) => {
      const result = {
        ...programSaved,
        status: "refused",
        savedBasis: undefined,
        diagnostics: [diagnostic],
      } as unknown as SourceTargetResultV1;
      return { mutate: async () => result, recover: async () => result };
    };
    const instanceNotFound = {
      code: "KST_TEMPLATE_INSTANCE_NOT_FOUND",
      fault: "user",
      message: "Template instance i:k1 was not found; template_instance_list lists them",
      repair: {
        id: "reread-catalog-instances",
        params: { id: "i:k1", reason: "instance-not-found" },
      },
    };
    const assemblyNotFound = {
      code: "KST_ASSEMBLY_RECORD_MISSING",
      fault: "user",
      message: "No module holds an assembly record a:k1 and no template instance names it",
      repair: { id: "reread-catalog-instances", params: { id: "a:k1" } },
    };

    test.each([
      ["an instance", instanceNotFound],
      ["an assembly", assemblyNotFound],
    ])("of %s names the project target, live and recovered", async (_name, diagnostic) => {
      const h = surface(refusing(diagnostic), scope(true));
      for (const served of [
        await h.call("application_write", { operations: [update] }),
        (await h.call("recover_write", {})).result,
      ])
        expect(served.diagnostics[0].message).toContain('target: {kind: "project"}');
    });

    test("names nothing without the project target, on a project, or for another refusal", async () => {
      const without = await surface(refusing(instanceNotFound), scope(false)).call(
        "application_write",
        { operations: [update] },
      );
      expect(without.diagnostics[0].message).toBe(instanceNotFound.message);
      const other = await surface(
        refusing({
          code: "KST_TEMPLATE_NOT_FOUND",
          fault: "user",
          message: "karst/templates has no template Nope",
          repair: {
            id: "fix-template-source",
            params: { template: "Nope", reason: "template-not-found" },
          },
        }),
        scope(true),
      ).call("application_write", { operations: [create] });
      expect(other.diagnostics[0].message).toBe("karst/templates has no template Nope");
      const project = await surface({
        mutate: async () =>
          ({
            ...saved,
            application: undefined,
            routed: "instance.update",
            status: "refused",
            savedBasis: undefined,
            diagnostics: [instanceNotFound],
          }) as unknown as SourceTargetResultV1,
      }).call("application_write", { operations: [update] });
      expect(project.diagnostics[0].message).toBe(instanceNotFound.message);
    });
  });
});

test("application_write relays a person's confirmation to the host, and refuses one carrying misfit choices", async () => {
  const h = surface();
  const confirmation = {
    assessmentId: `aa2_b3:${"f".repeat(32)}`,
    reasons: ["Removes stored rows of deals"],
  };
  const removal = [{ kind: "instance.remove", id: "i:k1", collections: "remove" }];
  await h.call("application_write", { operations: removal, confirmation });
  expect(h.mutate.mock.calls[0]![1]).toEqual({
    context: expect.anything(),
    operation: "application-write",
    applicationWrite: { operations: removal },
    routable: true,
    confirmation,
  });
  expect(
    await h.call("application_write", {
      operations: removal,
      confirmation: { ...confirmation, choices: {} },
    }),
  ).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          params: {
            component: "application_write",
            reason: "unsupported-field",
            field: "confirmation.choices",
          },
        },
      },
    ],
  });
  expect(h.mutate).toHaveBeenCalledTimes(1);
});

test("a misfit-only confirmation relayed as given passes argument validation and refuses with the person-only message", async () => {
  // A misfit-only `confirmation-required` result carries `reasons: []`; the model relays it as told.
  const assessmentId = `aa2_b3:${"f".repeat(32)}`;
  const confirmation = { assessmentId, reasons: [] };
  for (const tool of ["accept_draft", "application_write"]) {
    const spec = sourceTargetToolSpecsV1().find((row) => row.name === tool)!;
    const args = tool === "accept_draft" ? { confirmation } : { operations, confirmation };
    // Pi's bridge validates against the whole schema before the tool runs.
    expect(toolArgumentViolationsV1(spec.inputSchema, args)).toEqual([]);
    expect(
      new AjvJsonSchemaValidator().getValidator(spec.inputSchema as never)(args),
    ).toMatchObject({ valid: true });
    const h = surface();
    expect(await h.call(tool, args)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message: `${tool} cannot answer misfit rows: only the person chooses what happens to them, in Studio or with karst confirm <operationId> --choices`,
          repair: { params: { component: tool, field: "confirmation.reasons" } },
        },
      ],
    });
    expect(h.mutate).not.toHaveBeenCalled();
    // A confirmation carrying misfits or choices refuses at validation: they are undeclared.
    for (const extra of ["misfits", "choices"]) {
      const sent = { ...confirmation, [extra]: extra === "misfits" ? [] : {} };
      expect(
        toolArgumentViolationsV1(
          spec.inputSchema,
          tool === "accept_draft" ? { confirmation: sent } : { operations, confirmation: sent },
        ),
      ).toMatchObject([{ field: `confirmation.${extra}`, problem: "unknown" }]);
    }
  }
});

test("a forward reference refuses KST_APPLICATION_REFERENCE_UNRESOLVED before the host writes", async () => {
  const h = surface();
  expect(
    await h.call("application_write", {
      operations: [{ kind: "instance.update", id: { ref: 0 }, changes: {} }],
    }),
  ).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_APPLICATION_REFERENCE_UNRESOLVED",
        repair: {
          id: "fix-application-reference",
          params: { reason: "forward", index: 0, field: "operations[0].id", ref: 0 },
        },
      },
    ],
  });
  expect(h.mutate).not.toHaveBeenCalled();
});

test("NF operations naming their element, parent and sibling by address reach the host as written, for the coordinator to resolve and group", async () => {
  const h = surface();
  const move = {
    kind: "jsx.move",
    target: "r1:src/panel.tsx#Panel:e3",
    parent: "r1:src/panel.tsx#Panel:e1",
    placement: { kind: "before", sibling: "r1:src/panel.tsx#Panel:e2" },
  };
  const value = {
    kind: "expression.replace",
    target: "r1:src/panel.tsx#Panel:d1",
    source: '"Heading"',
    scope: "all",
  };
  await h.call("application_write", { operations: [move, value] });
  expect(h.mutate.mock.calls[0]![1].applicationWrite).toEqual({ operations: [move, value] });
});

describe("short handles beside base", () => {
  const base = `b3:${"1".repeat(32)}:src/routes/tasks/[id].tsx`;
  const other = `b3:${"1".repeat(32)}:src/components/task-filters.tsx`;
  /** `rest` as a read prints it in `base`'s block: with its handle's `@` tag. */
  const printed = (rest: string) => `${rest}@${authoredSiteHandleTag(`${base}${rest}`)}`;
  const move = (parent: string, sibling: string) => ({
    kind: "jsx.move",
    target: `${other}#TaskFilters:s2`,
    parent,
    placement: { kind: "after", sibling },
  });

  test("application_write joins each short handle to base; a whole handle passes as written", async () => {
    const h = surface();
    await h.call("application_write", {
      base,
      operations: [move(printed("#Task:s1"), printed("#Task:s3"))],
    });
    expect(h.mutate.mock.calls[0]![1].applicationWrite).toEqual({
      operations: [move(`${base}#Task:s1`, `${base}#Task:s3`)],
    });
  });

  test.each([
    ["without base on a project", {}, "operations[0].parent"],
    ["without base in a project dry run", { dryRun: true }, "operations[0].parent"],
    [
      "without base on a program",
      { target: { kind: "program", programId: "p" } },
      "operations[0].parent",
    ],
    ["with a base that is a handle", { base: `${base}#Task:s1` }, "base"],
    ["with a list of bases", { base: [base] }, "base"],
  ])("a short handle %s refuses KST_SOURCE_REQUEST_INVALID", async (_name, extra, field) => {
    const dryRunApplicationWrite = vi.fn<
      NonNullable<SourceTargetToolHostV1["dryRunApplicationWrite"]>
    >(async () => {
      throw new Error("unused");
    });
    const h = surface({ dryRunApplicationWrite });
    expect(
      await h.call("application_write", {
        ...extra,
        operations: [move(printed("#Task:s1"), printed("#Task:s3"))],
      }),
    ).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field } } }],
    });
    expect(h.mutate).not.toHaveBeenCalled();
    expect(dryRunApplicationWrite).not.toHaveBeenCalled();
  });

  test("set_program_attachment joins its anchors to base, and refuses a short anchor without it", async () => {
    const h = surface();
    const attachment = (anchor: string) => ({
      operations: [
        {
          operationId: "mark",
          kind: "insert-after",
          anchor,
          entry: { modulePath: "karst-programs/p/p.tsx", exportName: "Mark" },
        },
      ],
    });
    const program = { kind: "program", programId: "p" };
    await h.call("set_program_attachment", {
      target: program,
      base,
      attachment: attachment(printed("#Task:s3")),
    });
    await h.call("set_program_attachment", {
      target: program,
      attachment: attachment(`${base}#Task:s3`),
    });
    const [short, whole] = h.mutate.mock.calls.map(([, request]) => request);
    expect(short).toMatchObject({ operation: "set-program-attachment" });
    expect((short as { programAttachment: unknown }).programAttachment).toEqual(
      (whole as { programAttachment: unknown }).programAttachment,
    );
    for (const [args, field] of [
      [
        { target: program, attachment: attachment(printed("#Task:s3")) },
        "attachment.operations[0].anchor",
      ],
      [{ target: program, base: [base], attachment: attachment(printed("#Task:s3")) }, "base"],
    ] as const)
      expect(await h.call("set_program_attachment", args)).toMatchObject({
        outcome: "refused",
        diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field } } }],
      });
    expect(h.mutate).toHaveBeenCalledTimes(2);
  });
});

test("a saved move serves the moved element's address as its handle, which a later operation takes", async () => {
  const address = {
    rosterId: `b3:${"1".repeat(32)}`,
    ref: {
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "src/app.tsx", localName: "App" },
      },
      siteId: "s4",
    },
  } as const;
  const moved: SourceTargetResultV1 = {
    ...saved,
    application: {
      entries: [
        { index: 0, outcome: "changed" },
        { index: 1, outcome: "changed", moved: { address } },
      ],
    },
  };
  const write = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => moved);
  const h = surface({ mutate: write });
  const result = await h.call("application_write", { operations });
  expect(result.entries).toEqual([
    { index: 0, outcome: "changed" },
    { index: 1, outcome: "changed", moved: { address: `b3:${"1".repeat(32)}:src/app.tsx#App:s4` } },
  ]);
  const checked = validate("application_write", result);
  expect(checked, JSON.stringify(checked.errorMessage)).toMatchObject({ valid: true });
  // The handle is the target spelling a jsx operation takes.
  const edit = { kind: "jsx.remove", target: result.entries[1].moved.address };
  await h.call("application_write", { operations: [edit] });
  expect(write.mock.lastCall![1].applicationWrite).toEqual({ operations: [edit] });
});

test("an nf-edit envelope is no application_write operation", async () => {
  const h = surface();
  expect(
    await h.call("application_write", {
      operations: [
        {
          kind: "nf-edit",
          nfEdit: { operations: [{ kind: "jsx.remove", target: "r1:src/panel.tsx#Panel:e3" }] },
        },
      ],
    }),
  ).toMatchObject({
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { field: "operations[0].kind", index: 0 } },
      },
    ],
  });
  expect(h.mutate).not.toHaveBeenCalled();
});

test("refactor entries reach the host as written, one per request; a saved refactor serves its renamed and created node ids (its changed modules are the envelope's)", async () => {
  const renamed: SourceTargetResultV1 = {
    ...saved,
    application: {
      entries: [
        {
          index: 0,
          outcome: "changed",
          renamed: [{ from: "decl:billing/invoice#Invoice", to: "decl:billing/invoice#Bill" }],
        },
      ],
    },
  };
  const write = vi.fn<SourceTargetToolHostV1["mutate"]>(async () => renamed);
  const h = surface({ mutate: write });
  const rename = { kind: "rename", target: "decl:billing/invoice#Invoice", name: "Bill" };
  const result = await h.call("application_write", { operations: [rename] });
  expect(result).toMatchObject({
    status: "saved",
    entries: [{ renamed: [{ to: "decl:billing/invoice#Bill" }] }],
  });
  const checked = validate("application_write", result);
  expect(checked, JSON.stringify(checked.errorMessage)).toMatchObject({ valid: true });
  for (const operation of [
    {
      kind: "parameter.add",
      target: "decl:pricing#price",
      name: "rate",
      type: "number",
      value: "1",
      placement: { kind: "last" },
    },
    { kind: "parameter.remove", target: "collection:notes", name: "rate" },
    {
      kind: "component.extract",
      target: "r1:src/panel.tsx#Panel:e3",
      name: "Header",
      destination: { kind: "new-module", path: "src/header.tsx" },
    },
  ]) {
    await h.call("application_write", { operations: [operation] });
    expect(write.mock.lastCall![1].applicationWrite).toEqual({ operations: [operation] });
  }
  const created = {
    ...saved,
    application: { entries: [{ index: 0, outcome: "changed", created: ["decl:header#Header"] }] },
  };
  const { application: _application, ...rest } = created;
  expect(
    validate("application_write", {
      ...rest,
      entries: created.application.entries,
    }),
  ).toMatchObject({ valid: true });
});

test("a refactor beside another entry, on a program target or with a malformed field refuses KST_SOURCE_REQUEST_INVALID before the host writes", async () => {
  const h = surface();
  const rename = { kind: "rename", target: "decl:pricing#price", name: "cost" };
  expect(await h.call("application_write", { operations: [...operations, rename] })).toMatchObject({
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          params: {
            component: "application_write",
            reason: "request-shape",
            field: "operations[2].kind",
            index: 2,
          },
        },
      },
    ],
  });
  expect(
    await h.call("application_write", {
      operations: [rename],
      target: { kind: "program", programId: "orders" },
    }),
  ).toMatchObject({
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { reason: "unsupported-operation", field: "operations[0]", index: 0 } },
      },
    ],
  });
  expect(
    await h.call("application_write", {
      operations: [{ kind: "rename", target: "decl:pricing#price" }],
    }),
  ).toMatchObject({
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { reason: "request-shape", field: "operations[0].name", index: 0 } },
      },
    ],
  });
  expect(
    await h.call("application_write", { operations: [{ kind: "nf-refactor", refactor: rename }] }),
  ).toMatchObject({
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { field: "operations[0].kind", index: 0 } },
      },
    ],
  });
  expect(h.mutate).not.toHaveBeenCalled();
});

/** The top-level statement lines of `source` as `src/app.tsx`, from its normalization. */
const statementLines = (source: string) =>
  nfStatementLinesV1(
    normalizeProjectModulesSync([{ path: "src/app.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    }).files[0]!,
  );

describe("host-written modules in a write result", () => {
  // The todo run's `src/app.tsx` before and after a recipe wraps its routes and imports the shell.
  const OLD = [
    'import { Chat, conversations, type Conversation } from "karst/chat";',
    'import { Route, Router } from "@solidjs/router";',
    "",
    "export function first(rows: readonly Conversation[]) {",
    "  return rows[0];",
    "}",
    "",
    "export default function App() {",
    "  const opened = first(conversations);",
    "  return (",
    "    <Chat conversations={conversations} />",
    "  );",
    "}",
    "",
  ].join("\n");
  const NEW = OLD.replace(
    'from "@solidjs/router";\n',
    'from "@solidjs/router";\nimport { AppShell } from "./app-shell";\n',
  ).replace(
    "    <Chat conversations={conversations} />\n",
    "    <AppShell>\n      <Chat conversations={conversations} />\n    </AppShell>\n",
  );
  const SHELL =
    "export function AppShell(props: { children?: unknown }) {\n  return props.children;\n}\n";
  const LONG = `export const rows = [\n${'  "row",\n'.repeat(1200)}];\n`;
  const spliced = {
    path: "src/app.tsx",
    change: "spliced" as const,
    lineCount: NEW.split("\n").length - 1,
    ...renderNfModuleHunksV1(OLD, nfLineDiffHunksV1(OLD, NEW), statementLines(OLD)),
  };
  const modules = [
    spliced,
    { path: "src/app-shell.tsx", change: "created" as const, ...nfModuleTextV1(SHELL) },
    { path: "src/tasks/rows.ts", change: "created" as const, ...nfModuleTextV1(LONG) },
  ];
  const written = { ...saved, modules };
  const patchOf = (path: string, body: string) =>
    `*** Begin Patch\n*** Update File: ${path}\n${body}\n*** End Patch`;
  const applied = async (patch: string, source: string) => {
    const result = await preparePatchSourceDeltaV1(
      patch,
      [{ path: "src/app.tsx", source }],
      AUTHORING_MATCH_INPUTS_V3,
    );
    if (!result.ok || result.value.kind !== "prepared")
      throw new Error(`patch did not apply: ${JSON.stringify(result)}`);
    return result.value.prospectiveSource.find((file) => file.path === "src/app.tsx")!.source;
  };

  test("each module the host wrote follows the JSON: an update as patch text, a created module as one line; the JSON holds no basis", async () => {
    const tools = createSourceTargetToolSurfaceV1({
      host: {
        observe: async () => {
          throw new Error("unused");
        },
        mutate: async () => written,
        recover: async () => written,
      },
    });
    const framed = (await tools.call(
      "application_write",
      { operations: [{ kind: "recipe.expand", recipe: "TaskArea", params: {} }] },
      context,
    )) as { content: readonly { text: string }[]; structuredContent: Record<string, unknown> };
    expect(framed.structuredContent).toMatchObject({ basis, savedBasis: basis, draft, modules });
    const json = JSON.parse(framed.content[0]!.text);
    for (const field of ["basis", "savedBasis", "draftBasis", "draft", "modules"])
      expect(json, field).not.toHaveProperty(field);
    expect(json).toMatchObject({ status: "saved", diagnostics: [], entries: expect.any(Array) });
    const [update, shell, rows] = framed.content.slice(1).map((block) => block.text);
    expect(update).toBe(
      [
        "src/app.tsx  16 lines, changed 3, 12-14",
        "*** Update File: src/app.tsx",
        "@@",
        ' import { Chat, conversations, type Conversation } from "karst/chat";',
        ' import { Route, Router } from "@solidjs/router";',
        '+import { AppShell } from "./app-shell";',
        " ",
        " export function first(rows: readonly Conversation[]) {",
        "@@ export default function App() {",
        "   const opened = first(conversations);",
        "   return (",
        "-    <Chat conversations={conversations} />",
        "+    <AppShell>",
        "+      <Chat conversations={conversations} />",
        "+    </AppShell>",
        "   );",
        " }",
      ].join("\n"),
    );
    expect(shell).toBe(`src/app-shell.tsx  3 lines, ${SHELL.length} bytes, generated`);
    expect(rows).toBe(`src/tasks/rows.ts  1202 lines, ${LONG.length} bytes, generated`);
    // The same projection serves a recovered write.
    const recovered = (await tools.call("recover_write", {}, context)) as {
      content: readonly { text: string }[];
    };
    expect(recovered.content.slice(1).map((block) => block.text)).toEqual([update, shell, rows]);
    expect(JSON.parse(recovered.content[0]!.text).result).not.toHaveProperty("basis");
  });

  /** `[old, new]` pairs whose hunks need more than the default context to land in one place. */
  const repeated = (count: number) =>
    [
      "export function App() {",
      "  const items: unknown[] = [];",
      ...Array.from({ length: count }, () => [
        "  items.push(",
        "    <div><span /></div>",
        "  );",
      ]).flat(),
      "  return items;",
      "}",
      "",
    ].join("\n");
  const closers = [
    "function A() {",
    "  return (",
    "    <div />",
    "  );",
    "}",
    "function B() {",
    "  return (",
    "    <div />",
    "  );",
    "}",
    "",
  ].join("\n");
  const PAIRS: readonly (readonly [string, string])[] = [
    [OLD, NEW],
    // The second of four identical pushes inside one declaration changes.
    [
      repeated(4),
      repeated(4).replace(
        /(<div><span \/><\/div>[^]*?)<div><span \/><\/div>/u,
        "$1<div><b /></div>",
      ),
    ],
    // Both functions end `  );` `}`; a declaration appended at the end of the file.
    [closers, `${closers}const z = 1;\n`],
    // Changes in both functions.
    [closers, closers.replaceAll("<div />", "<p />")],
  ];

  test("each diff applies in both Patch modes, and each hunk copied into a Patch edits the one place it was written", async () => {
    const withMode = (patch: string, mode: "ordered" | "original") =>
      patch.replace("*** Begin Patch\n", `*** Begin Patch\n*** Mode: ${mode}\n`);
    const anchors: string[] = [];
    for (const [before, after] of PAIRS) {
      const { diff, changedLines } = renderNfModuleHunksV1(
        before,
        nfLineDiffHunksV1(before, after),
        statementLines(before),
      );
      for (const mode of ["ordered", "original"] as const)
        expect(await applied(withMode(patchOf("src/app.tsx", diff), mode), before), mode).toBe(
          after,
        );
      // Copy each block onto the written text, replacing the first line its first adding change
      // wrote with a marker: the marker lands on exactly that line.
      let change = 0;
      for (const block of diff.split(/\n(?=@@)/u)) {
        const [head, ...rows] = block.split("\n");
        anchors.push(head!);
        let marked: number | undefined;
        const copied: string[] = [];
        for (const [index, row] of rows.entries()) {
          const opens = row[0] !== " " && (index === 0 || rows[index - 1]![0] === " ");
          if (opens) change += 1;
          if (row.startsWith("-")) continue;
          if (row.startsWith("+") && marked === undefined) {
            marked = changedLines[change - 1]![0];
            copied.push(`-${row.slice(1)}`, "+// marker");
          } else copied.push(` ${row.slice(1)}`);
        }
        if (marked === undefined) continue;
        const expected = after.split("\n");
        expected[marked - 1] = "// marker";
        for (const mode of ["ordered", "original"] as const)
          expect(
            await applied(
              withMode(patchOf("src/app.tsx", [head, ...copied].join("\n")), mode),
              after,
            ),
            `${mode}\n${block}`,
          ).toBe(expected.join("\n"));
      }
      expect(change).toBe(changedLines.length);
    }
    expect(anchors).toContain("@@ export default function App() {");
    expect(anchors).toContain("@@");
  });

  test("a Patch that landed as sent returns its paths and no diff", async () => {
    const patch = patchOf("src/app.tsx", spliced.diff);
    const tools = createSourceTargetToolSurfaceV1({
      host: {
        observe: async () => {
          throw new Error("unused");
        },
        mutate: async () => ({ ...saved, application: undefined }),
        recover: async () => null,
      },
    });
    const framed = (await tools.call("apply_patch", { patch }, context)) as {
      content: readonly { text: string }[];
      structuredContent: Record<string, unknown>;
    };
    expect(framed.content).toHaveLength(1);
    expect(JSON.parse(framed.content[0]!.text)).toMatchObject({
      status: "saved",
      paths: ["src/app.tsx"],
    });
    expect(framed.content[0]!.text).not.toContain("@@");
    expect(validate("apply_patch", framed.structuredContent)).toMatchObject({ valid: true });
  });

  test("a refused apply_patch and source_edit return the paths they submitted; an unparseable patch returns none", async () => {
    const refused: SourceTargetResultV1 = {
      revision: 1,
      target,
      basis,
      status: "refused",
      draft,
      diagnostics: [],
    };
    const tools = createSourceTargetToolSurfaceV1({
      host: {
        observe: async () => {
          throw new Error("unused");
        },
        mutate: async () => refused,
        recover: async () => null,
      },
    });
    const served = async (name: string, args: object) => {
      const framed = (await tools.call(name, args as never, context)) as {
        structuredContent: Record<string, unknown>;
      };
      expect(validate(name, framed.structuredContent)).toMatchObject({ valid: true });
      return framed.structuredContent;
    };
    expect(
      await served("apply_patch", { patch: patchOf("src/app.tsx", spliced.diff) }),
    ).toMatchObject({
      status: "refused",
      paths: ["src/app.tsx"],
    });
    const edit = await served("source_edit", {
      files: [
        { kind: "write", path: "src/b.ts", source: "export {};\n" },
        { kind: "write", path: "src/a.ts", source: "export {};\n" },
      ],
    });
    expect(edit).toMatchObject({ status: "refused", paths: ["src/a.ts", "src/b.ts"] });
    expect(await served("apply_patch", { patch: "not a patch" })).not.toHaveProperty("paths");
  });
});
