import { describe, expect, test } from "vitest";

import {
  APP_ACT_TOOL_SPEC,
  APP_OBSERVE_TOOL_SPEC,
  CORE_REQUEST_ARMS_V1,
  READ_PAGE_CONTEXT_TOOL_SPEC,
  createCoreAuthoringSurfaceDefinition,
} from "../src/agent-protocol-core.js";
import { patchProtocolDefinition } from "../src/agent-protocol-patch-definition.js";
import { sourceEditProtocolDefinition } from "../src/agent-protocol-source-edit-definition.js";
import { sourceTargetToolSpecsV1 } from "../src/source-target-tools.js";
import {
  createProtocolToolSurfaceV1,
  projectionFor,
  serveRegisteredDiagnosticV1,
  type AdvertisedToolSpecV1,
} from "../src/final-authoring-surface.js";
import type { ToolInvocationContextV1 } from "../src/tool-invocation-context-v1.js";

const CONTEXT = Object.freeze({}) as ToolInvocationContextV1;

describe("final authoring surface", () => {
  test("serves NF removal repair sites exactly as the host projects them", () => {
    // The host turns the executor's `<path>:<line>:<kind>` strings into {path, line, kind} (nfRefusalSitesV1).
    const sites = [
      { path: "src/pages/About.tsx", line: 4, kind: "jsx" },
      { path: "src/pages/Home.tsx", line: 12, kind: "call" },
    ];
    const producer = {
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      fault: "user" as const,
      message: "Promo is still used",
      repair: {
        id: "fix-source-operation",
        params: {
          index: 0,
          operation: "component.remove",
          reason: "still-referenced",
          detail: "Promo is still used",
          sites,
          siteCount: 2,
        },
      },
    };
    const served = serveRegisteredDiagnosticV1(producer);
    expect(served).toEqual(producer);
    expect(serveRegisteredDiagnosticV1(served)).toEqual(producer);
  });

  test("selected protocol and program profiles advertise concrete output schemas", () => {
    const core = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).toolSpecs;
    const profiles: readonly (readonly [string, readonly AdvertisedToolSpecV1[]])[] = [
      ["Core and program generation", core],
      // await_program is the session-owned extension; its result codec travels in `_meta`, not a schema.
      [
        "Source targets, read_page_context and the app tools",
        [
          ...sourceTargetToolSpecsV1({ resolveTarget: true }),
          READ_PAGE_CONTEXT_TOOL_SPEC,
          APP_OBSERVE_TOOL_SPEC,
          APP_ACT_TOOL_SPEC,
        ],
      ],
      ["Patch mutation protocol definition", patchProtocolDefinition.toolSpecs],
      ["Source Edit mutation protocol definition", sourceEditProtocolDefinition.toolSpecs],
    ];

    for (const [profile, specs] of profiles) {
      for (const spec of specs) {
        const schema = spec.outputSchema as Record<string, unknown> | undefined;
        expect(schema, `${profile}.${spec.name} outputSchema`).toBeDefined();
        if (schema === undefined) continue;
        expect(schema?.type, `${profile}.${spec.name} output schema type`).toBe("object");
        expect(
          ["properties", "oneOf", "anyOf", "allOf", "$ref"].some((key) => key in schema),
          `${profile}.${spec.name} output schema must describe a domain shape`,
        ).toBe(true);
      }
    }
  });

  test("history tools advertise closed operation arms and forward the same owned request", async () => {
    const calls: unknown[] = [];
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({
      history: async (request) => {
        calls.push(request);
        return { revision: 2, outcome: "served", value: { selection: "latest" } };
      },
    });
    const target = { kind: "latest" };
    const response = await surface.call(
      "view_revision",
      { operationId: "view-1", target },
      CONTEXT,
    );
    expect(response).toMatchObject({ outcome: "served", value: { selection: "latest" } });
    expect(calls).toEqual([{ kind: "view_revision", operationId: "view-1", target }]);
    const schema = CORE_REQUEST_ARMS_V1.update_history[0]!.properties.operation;
    expect(schema.oneOf.map((arm) => arm.properties.kind.const)).toEqual([
      "create-milestone",
      "edit-milestone",
      "complete-milestone",
      "reopen-milestone",
      "delete-milestone",
      "set-default-milestone",
      "annotate-revision",
    ]);
    const malformed = await surface.call(
      "update_history",
      {
        operationId: "edit-1",
        operation: {
          kind: "delete-milestone",
          milestoneId: "m1",
          expectedVersion: 1,
          title: "unexpected",
        },
      },
      CONTEXT,
    );
    expect(malformed).toMatchObject({
      outcome: "refused",
      diagnostics: [{ code: "KST_HISTORY_REQUEST_INVALID" }],
    });
    expect(calls).toHaveLength(1);
  });
  test("explains a missing client entry as author-repairable despite its automatic-repair grade", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface(
      {},
    );
    const result = await surface.call(
      "explain_diagnostic",
      { code: "KST_CLIENT_ENTRY_MISSING" },
      CONTEXT,
    );

    expect(result).toMatchObject({
      outcome: "served",
      value: {
        code: "KST_CLIENT_ENTRY_MISSING",
        fault: "user",
        repairId: "add-client-entry",
        agentAction: "continue-authoring",
      },
    });
  });

  test("a guidance or explain miss refuses KST_GUIDANCE_TOPIC_NOT_FOUND with the available names", async () => {
    const projection = projectionFor(undefined);
    const surface = createCoreAuthoringSurfaceDefinition(projection).createSurface({});
    const topic = projection.topicNames[0]!;
    const results = await Promise.all([
      surface.call("get_guidance", { topic: "State" }, CONTEXT),
      surface.call("get_guidance", { topic, section: "No such section" }, CONTEXT),
      surface.call("explain_diagnostic", { code: "KST_TEST_UNKNOWN" }, CONTEXT),
    ]);
    const missed = [
      { topic: "State", available: projection.topicNames },
      { topic: "No such section", available: expect.any(Array) },
      { topic: "KST_TEST_UNKNOWN", available: [] },
    ];
    for (const [index, result] of results.entries()) {
      expect(result).toEqual({
        revision: 1,
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
            fault: "user",
            message: expect.any(String),
            repair: { id: "choose-available-topic", params: missed[index] },
          },
        ],
      });
    }
  });

  test("explains a system fault without `retry` as a stop", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface(
      {},
    );
    const result = await surface.call(
      "explain_diagnostic",
      { code: "KST_CLIENT_COMPILE_FAILED" },
      CONTEXT,
    );
    expect(result).toMatchObject({
      outcome: "served",
      value: {
        code: "KST_CLIENT_COMPILE_FAILED",
        fault: "system",
        agentAction: "stop-for-review",
      },
    });
  });

  test.each([
    ["get_guidance", {}],
    ["explain_diagnostic", { code: 4510 }],
  ] as const)("attributes malformed %s input to the caller", async (name, args) => {
    const definition = createCoreAuthoringSurfaceDefinition(projectionFor(undefined));
    const result = await definition.createSurface({}).call(name, args, CONTEXT);

    expect(result).toMatchObject({
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_PROJECT_CHANGE_INVALID",
          fault: "user",
          repair: { id: "fix-project-change" },
        },
      ],
    });
  });

  test("keeps unexpected guidance-serving failures as system faults", async () => {
    const definition = createCoreAuthoringSurfaceDefinition(
      projectionFor(undefined),
      Object.freeze({
        topics: Object.freeze([]),
        topicNames: Object.freeze([]),
        serve(): never {
          throw new Error("serving failed");
        },
      }),
    );
    const result = await definition
      .createSurface({})
      .call("get_guidance", { topic: "catalog" }, CONTEXT);

    expect(result).toMatchObject({
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_INTERNAL_FAULT",
          fault: "system",
          repair: { id: "report-system-fault" },
        },
      ],
    });
  });

  test("forwards call cancellation only for a surface that explicitly selects it", async () => {
    const spec = Object.freeze({
      name: "bash",
      description: "Bash",
      inputSchema: Object.freeze({
        type: "object",
        properties: Object.freeze({}),
        additionalProperties: false,
      }),
    });
    const arms = Object.freeze({ bash: Object.freeze([spec.inputSchema]) });
    const controller = new AbortController();
    const observed: (AbortSignal | undefined)[] = [];
    const tools = {
      bash: async (
        _args: Record<string, unknown>,
        _context: ToolInvocationContextV1,
        signal?: AbortSignal,
      ) => {
        observed.push(signal);
        return Object.freeze({});
      },
    };
    await createProtocolToolSurfaceV1(tools, [spec], [spec.name], arms).call(
      spec.name,
      {},
      CONTEXT,
      controller.signal,
    );
    await createProtocolToolSurfaceV1(tools, [spec], [spec.name], arms, {
      forwardCallSignal: true,
    }).call(spec.name, {}, CONTEXT, controller.signal);
    expect(observed).toEqual([undefined, controller.signal]);
  });
});
