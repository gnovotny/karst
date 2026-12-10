import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { expect, test, vi } from "vitest";
import { formatAuthoredSiteHandle, parseAuthoredSiteHandle } from "@karst/atlas";
import {
  encodeApplicationCursorV1,
  type ApplicationNodeDetailV1,
} from "../src/application-projection-contract.js";
import { toolArgumentViolationsV1 } from "../src/final-authoring-surface.js";
import type { SourceTargetBasisV1 } from "../src/source-target-contract.js";
import { SOURCE_TARGET_RESULT_SCHEMAS_V1 } from "../src/source-target-results.schemas.js";
import {
  createSourceTargetToolSurfaceV1,
  sourceTargetToolSpecsV1,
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
const handle = `b3:${"f".repeat(32)}:src/a.tsx#A:s0`;
const site = (id: number) => `b3:${"f".repeat(32)}:src/a.tsx#A:s${id}`;
const address = (id: number) => parseAuthoredSiteHandle(site(id));
/** Every element head form, and a value of each literal type. */
const elements = [
  { address: address(1), head: { kind: "intrinsic", tag: "div" }, direct: false, line: 3 },
  {
    address: address(2),
    head: {
      kind: "component",
      binding: { scope: "module", modulePath: "src/b.tsx", localName: "B" },
    },
    parent: address(1),
    direct: true,
    line: 4,
  },
  {
    address: address(3),
    head: { kind: "control-flow", binding: "Show" },
    parent: address(1),
    direct: true,
    line: 5,
  },
  {
    address: address(4),
    head: { kind: "lexical", name: "props", members: ["icon"] },
    parent: address(3),
    direct: false,
    line: 6,
  },
  { address: address(5), head: { kind: "fragment" }, parent: address(1), direct: true, line: 0 },
] as const;
const values = [
  { address: address(6), names: ["count", "setCount"], form: "signal", value: 0 },
  { address: address(7), names: ["label"], form: "const", value: "Count" },
  { address: address(8), names: ["open"], form: "const", value: false },
] as const;
const detail: ApplicationNodeDetailV1 = {
  outcome: "read",
  node: { id: "decl:a#A", kind: "component", name: "A" },
  edges: [{ kind: "renders", from: "route:/", to: "decl:a#A" }],
  counts: { elements: elements.length, values: values.length, locals: 0 },
  elements,
  values,
  continuation: {
    node: "decl:a#A",
    elements: true,
    values: true,
    cursor: encodeApplicationCursorV1(basis, { node: "decl:a#A", elements: true, values: true }, 1),
  },
  sites: [parseAuthoredSiteHandle(handle)],
};

function surface(
  methods: Partial<SourceTargetToolHostV1> = {},
  scope?: Parameters<typeof createSourceTargetToolSurfaceV1>[0]["scope"],
) {
  const applicationProjection = vi.fn<NonNullable<SourceTargetToolHostV1["applicationProjection"]>>(
    async () => ({ kind: "read", basis, draftBasis: basis, draft, result: detail }),
  );
  const host: SourceTargetToolHostV1 = {
    observe: async () => {
      throw new Error("application_read observes through its own host method");
    },
    mutate: async () => {
      throw new Error("unused");
    },
    recover: async () => null,
    applicationProjection,
    ...methods,
  };
  const tools = createSourceTargetToolSurfaceV1({
    host,
    ...(scope === undefined ? {} : { scope }),
  });
  return {
    applicationProjection,
    call: async (args: object) =>
      unwrap(await tools.call("application_read", args as never, context)),
  };
}

test("application_read dispatches the owned request and serves the result in the observation envelope, addresses as handles", async () => {
  const h = surface();
  const result = await h.call(detail.continuation!);
  expect(h.applicationProjection.mock.calls).toEqual([
    [
      target,
      {
        attachmentKey: "conversation",
        request: {
          view: "detail",
          node: "decl:a#A",
          elements: true,
          values: true,
          cursor: { basis: expect.stringMatching(/^b3:/u), offset: 1 },
        },
      },
    ],
  ]);
  expect(result).toEqual({
    revision: 1,
    target,
    basis,
    draftBasis: basis,
    draft,
    diagnostics: [],
    ...detail,
    sites: [handle],
    elements: elements.map((element) => ({
      ...element,
      address: formatAuthoredSiteHandle(element.address),
      ...("parent" in element ? { parent: formatAuthoredSiteHandle(element.parent) } : {}),
    })),
    values: values.map((value) => ({ ...value, address: formatAuthoredSiteHandle(value.address) })),
  });
  expect(result.elements[1]).toEqual({
    address: site(2),
    head: elements[1].head,
    parent: site(1),
    direct: true,
    line: 4,
  });
  const validator = new AjvJsonSchemaValidator();
  expect(
    validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.application_read as never)(result),
  ).toMatchObject({ valid: true });
  expect(
    validator.getValidator(SOURCE_TARGET_RESULT_SCHEMAS_V1.application_read as never)({
      ...result,
      elements: [{ ...result.elements[0], head: { kind: "intrinsic" } }],
    }),
  ).toMatchObject({ valid: false });
  // The advertised input takes the target and the request's fields, and no basis.
  const spec = sourceTargetToolSpecsV1().find((row) => row.name === "application_read")!;
  expect(Object.keys((spec.inputSchema as { properties: object }).properties).sort()).toEqual([
    "area",
    "attachments",
    "cursor",
    "elements",
    "fills",
    "kind",
    "locals",
    "node",
    "parameter",
    "references",
    "target",
    "unassigned",
    "values",
  ]);
});

test("a host refusal is served as a refused result", async () => {
  const diagnostic = {
    code: "KST_WORKING_DRAFT_PENDING",
    fault: "user" as const,
    message: "Settle this conversation's working draft before reading the application",
    repair: { id: "settle-working-draft", params: { tool: "application_read", pendingCount: 1 } },
  };
  const h = surface({
    applicationProjection: async () => ({ kind: "refused", diagnostics: [diagnostic] }),
  });
  expect(await h.call({})).toEqual({ revision: 1, outcome: "refused", diagnostics: [diagnostic] });
});

test.each([
  ["node and kind together", { node: "decl:a#A", kind: "code" }, "kind"],
  ["a malformed node id", { node: "src/a.tsx#A" }, "node"],
  ["a cursor alone", { cursor: encodeApplicationCursorV1(basis, { kind: "code" }, 1) }, "cursor"],
  [
    "another kind's cursor",
    { kind: "screen", cursor: encodeApplicationCursorV1(basis, { kind: "code" }, 1) },
    "cursor",
  ],
  ["an unknown field", { domain: "tasks" }, "domain"],
  [
    "a list cursor without its list",
    { node: "decl:a#A", values: true, cursor: detail.continuation!.cursor },
    "cursor",
  ],
  [
    "elements beside references",
    { node: "decl:a#A", references: true, elements: true },
    "elements",
  ],
])(
  "%s refuses KST_SOURCE_REQUEST_INVALID request-shape before the host reads",
  async (_name, args, field) => {
    const h = surface();
    expect(await h.call(args)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: {
            id: "fix-source-request",
            params: { component: "application_read", reason: "request-shape", field },
          },
        },
      ],
    });
    expect(h.applicationProjection).not.toHaveBeenCalled();
  },
);

test("an omitted target is the project in every scope; a program target refuses KST_SOURCE_REQUEST_INVALID naming the project target", async () => {
  // A program conversation's scope defaults other tools to its program; application_read serves only the project.
  const admitted: unknown[] = [];
  const scoped = surface(
    {},
    {
      defaultTarget: { kind: "program", programId: "orders" },
      projectTarget: true,
      admit: async (requested) => {
        admitted.push(requested);
      },
    },
  );
  expect(await scoped.call({})).toMatchObject({ outcome: "read", target });
  expect(admitted).toEqual([{ kind: "project" }]);
  expect(scoped.applicationProjection.mock.calls[0]![0]).toEqual(target);
  const h = surface();
  expect(await h.call({ target: { kind: "program", programId: "orders" } })).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: {
          id: "fix-source-request",
          params: {
            component: "application_read",
            reason: "request-shape",
            field: "target",
            expected: "project",
          },
        },
      },
    ],
  });
  expect(h.applicationProjection).not.toHaveBeenCalled();
});

// Sweep10 default.customers-orders and hand-written.reading-list sent `node: "i:..."`, and argument
// validation answered with the node id pattern.
test("a template-instance id as node passes argument validation and refuses naming template_instance_read", async () => {
  const spec = sourceTargetToolSpecsV1().find((row) => row.name === "application_read")!;
  const args = { node: "i:k87ebb19350", fills: true };
  expect(toolArgumentViolationsV1(spec.inputSchema, args)).toEqual([]);
  expect(new AjvJsonSchemaValidator().getValidator(spec.inputSchema as never)(args)).toMatchObject({
    valid: true,
  });
  const h = surface();
  expect(await h.call(args)).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        message:
          'node i:k87ebb19350 is a template-instance id: read it with template_instance_read {"id":"i:k87ebb19350"}, or send application_read the decl: node it generated, with fills: true',
        repair: {
          id: "fix-source-request",
          params: {
            component: "application_read",
            reason: "request-shape",
            field: "node",
            expected: 'template_instance_read {"id":"i:k87ebb19350"}',
          },
        },
      },
    ],
  });
  expect(h.applicationProjection).not.toHaveBeenCalled();
  // Any other malformed id still refuses at validation.
  expect(toolArgumentViolationsV1(spec.inputSchema, { node: "i:K1" })).toMatchObject([
    { field: "node", problem: "value" },
  ]);
});

test("a host without the projection refuses KST_INTERNAL_FAULT", async () => {
  const h = surface({ applicationProjection: undefined });
  expect(await h.call({})).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_INTERNAL_FAULT",
        fault: "system",
        repair: {
          id: "report-system-fault",
          params: { reason: "application-projection-unavailable" },
        },
      },
    ],
  });
});

test("a result that exceeds the bound even with one edge refuses KST_SOURCE_TARGET_READ_TOO_LARGE with its measured size", async () => {
  const h = surface({
    applicationProjection: async () => ({
      kind: "read",
      basis,
      draftBasis: basis,
      draft,
      result: { ...detail, doc: "x".repeat(70_000) },
    }),
  });
  const result = await h.call({ node: "decl:a#A" });
  expect(result).toMatchObject({
    revision: 1,
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_TARGET_READ_TOO_LARGE",
        fault: "user",
        repair: {
          id: "narrow-read",
          params: { component: "application_read", reason: "result-bytes", limit: 65_536 },
        },
      },
    ],
  });
  expect(result.diagnostics[0].repair.params.actual).toBeGreaterThan(70_000);
  expect(
    new AjvJsonSchemaValidator().getValidator(
      SOURCE_TARGET_RESULT_SCHEMAS_V1.application_read as never,
    )(result),
  ).toMatchObject({ valid: true });
});
