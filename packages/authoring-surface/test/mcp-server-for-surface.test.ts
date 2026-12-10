import { PHOTO_TOOL_SPECS_V1 } from "../src/photo-tools";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, test } from "vitest";

import {
  createCoreAuthoringSurfaceDefinition,
  APP_ACT_TOOL_SPEC,
  APP_OBSERVE_TOOL_SPEC,
  ASK_QUESTIONS_TOOL_SPEC,
  AWAIT_PROGRAM_TOOL_SPEC,
  READ_PAGE_CONTEXT_TOOL_SPEC,
  READ_SERVER_FAILURES_TOOL_SPEC,
  encodeAwaitProgramProps,
  AWAIT_PROGRAM_PROPS_CODEC_META,
  decodeAwaitProgramResult,
} from "../src/agent-protocol-core.js";
import {
  AUTHORING_RESULT_LIMITS_V2,
  AuthoringResultBoundError,
  authoringResultMcpWrapperBytes,
  jsonDomainMcpResultV1,
  ownAuthoringDiagnosticV2,
} from "../src/authoring-results-v2.js";
import {
  ATTACHMENT_SAVE_TOOL_SPEC_V1,
  framedSourceTargetWriteResultV1,
} from "../src/source-target-tools.js";
import { AUTHORING_MUTATION_RESULT_SCHEMA_V2 } from "../src/authoring-results-v2.schemas.js";
import { DIAGNOSTIC_GUIDE_SCHEMA_V1, diagnosticGuideStopsV1 } from "../src/diagnostic-guide.js";
import { SOURCE_OBSERVATION_TOOL_SPECS_V3 } from "../src/source-observation-tools-v3.js";
import { SOURCE_TARGET_RESULT_SCHEMAS_V1 } from "../src/source-target-results.schemas.js";
import { REGISTRY } from "../src/registry/diagnostics.js";
import { ownAuthoringDiagnosticV3 } from "../src/authoring-results-v3.js";
import { projectPatchDiagnosticV1 } from "../src/patch-diagnostic-contract.js";
import { serveRegisteredDiagnosticV1 } from "../src/final-authoring-surface.js";
import type { ToolSurface } from "../src/final-authoring-surface.js";
import { createMcpServerForSurface } from "../src/mcp-server-for-surface.js";
import { projectionFor } from "../src/serving.js";
import { HistoryStateError } from "../../project-service/src/project-history-diagnostics.js";
import {
  browserStorageQuotaExceeded,
  storageFolderFailed,
} from "../../project-service/src/diagnostics.js";

const INVOCATION_ID = "ati1_b3:0123456789abcdef0123456789abcdef" as const;
const METADATA = Object.freeze({
  "io.karst/invocation": Object.freeze({ revision: 1 as const, id: INVOCATION_ID }),
});

const closeables: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(closeables.splice(0).map((value) => value.close()));
});

function stubSurface(input: {
  readonly specs?: ToolSurface["specs"];
  readonly call: ToolSurface["call"];
}): ToolSurface {
  const specs =
    input.specs ??
    Object.freeze([
      Object.freeze({
        name: "explain_diagnostic",
        description: "Explain one diagnostic",
        inputSchema: Object.freeze({ type: "object" }),
      }),
    ]);
  const names = new Set(specs.map(({ name }) => name));
  return Object.freeze({
    specs,
    has: (name: string) => names.has(name),
    call: input.call,
  });
}

async function connect(
  surface: ToolSurface,
  options?: Parameters<typeof createMcpServerForSurface>[1],
) {
  const server = createMcpServerForSurface(surface, options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "final-surface-test", version: "0.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  closeables.push(client, server);
  return { client, server };
}

function toolText(result: unknown): string {
  return (result as { readonly content: readonly { readonly text: string }[] }).content[0]!.text;
}

/** The `diagnosticGuide` entry every result carries for `code`, read from its registry row. */
function guideEntry(code: string): Record<string, unknown> {
  const row = REGISTRY[code]!;
  return {
    ...(row.fix === undefined ? {} : { fix: row.fix }),
    ...(row.fault === "system" && row.retry !== true && row.notice !== true ? { stop: true } : {}),
    ...(typeof row.topic === "string" ? { topic: row.topic } : {}),
  };
}

describe("MCP server for one retained final surface", () => {
  test("await_program carries Date answers through the ordinary codec with matching model projections", async () => {
    const value = { when: new Date("2026-10-08T14:30:00Z"), amount: 40 };
    const received: unknown[] = [];
    const { client } = await connect(
      stubSurface({
        specs: [AWAIT_PROGRAM_TOOL_SPEC],
        call: async (_name, args) => {
          received.push(args);
          return { status: "answered", value };
        },
      }),
    );
    const props = encodeAwaitProgramProps({ when: value.when });
    const result = await client.callTool({
      name: "await_program",
      arguments: { programId: "refund", result: "Date", props: props.modelValue },
      _meta: { ...METADATA, [AWAIT_PROGRAM_PROPS_CODEC_META]: props.encoded },
    });
    expect(received).toEqual([
      { programId: "refund", result: "Date", props: { when: value.when } },
    ]);
    const mismatched = await client.callTool({
      name: "await_program",
      arguments: { props: { when: "different" } },
      _meta: { ...METADATA, [AWAIT_PROGRAM_PROPS_CODEC_META]: props.encoded },
    });
    expect(mismatched.isError).toBe(true);
    expect(JSON.parse(toolText(mismatched))).toMatchObject({
      reason: "KST_QUESTION_REQUEST_INVALID",
      repair: { params: { reason: "props-codec" } },
    });
    expect(received).toHaveLength(1);
    expect(JSON.parse(toolText(result))).toEqual({
      status: "answered",
      value: { amount: 40, when: value.when.toISOString() },
    });
    expect(decodeAwaitProgramResult(result)).toEqual({ status: "answered", value });
    expect(() =>
      decodeAwaitProgramResult({
        ...result,
        structuredContent: {
          status: "answered",
          value: { amount: 41, when: value.when.toISOString() },
        },
      }),
    ).toThrow(/differs/);
  });

  test.each([
    {
      code: "KST_QUESTION_REQUEST_INVALID",
      fault: "user",
      message: "props cannot name submit",
      repair: { id: "fix-question-request", params: { reason: "props" } },
    },
    {
      code: "KST_PROGRAM_SAVE_UNSETTLED",
      fault: "system",
      message: "The save is uncertain",
      repair: {
        id: "retry-program-save",
        params: { outcome: "unknown", programId: "refund" },
      },
    },
  ] as const)("await_program $fault failures preserve their coded repair", async (diagnostic) => {
    const { client } = await connect(
      stubSurface({
        specs: [AWAIT_PROGRAM_TOOL_SPEC],
        call: async () => {
          throw Object.assign(new Error(diagnostic.message), {
            name: "ProgramQuestionError",
            ...diagnostic,
          });
        },
      }),
    );
    const result = await client.callTool({ name: "await_program", arguments: {}, _meta: METADATA });
    expect(result.isError).toBe(true);
    expect(JSON.parse(toolText(result))).toMatchObject({
      reason: diagnostic.code,
      fault: diagnostic.fault,
      repair: diagnostic.repair,
    });
  });

  test("KST_UNRESOLVED_IDENTIFIER, KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE and KST_DUPLICATE_DECLARATION repairs retain their parameter contracts and reject unsupported repairs", () => {
    const owners = [
      serveRegisteredDiagnosticV1,
      projectPatchDiagnosticV1,
      ownAuthoringDiagnosticV2,
      ownAuthoringDiagnosticV3,
    ];
    const diagnostic = (code: string, repair: object) => ({
      code,
      fault: "user",
      message: "authored shape refused",
      repair,
    });
    const restructure = {
      id: "restructure-for-statement-lane",
      params: { reason: "entity-field-not-representable" },
    };
    const admitted = [
      diagnostic("KST_UNRESOLVED_IDENTIFIER", {
        id: "declare-element-reference",
        params: { name: "handler" },
      }),
      diagnostic("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE", restructure),
      diagnostic("KST_DUPLICATE_DECLARATION", {
        id: "rename-declaration",
        params: { name: "repeated" },
      }),
    ];
    const refused = [
      diagnostic("KST_UNRESOLVED_IDENTIFIER", { id: "invented-repair", params: { reason: "x" } }),
      diagnostic("KST_UNRESOLVED_IDENTIFIER", restructure),
      diagnostic("KST_UNRESOLVED_IDENTIFIER", {
        id: "rename-declaration",
        params: { name: "repeated" },
      }),
      diagnostic("KST_UNRESOLVED_IDENTIFIER", {
        id: "declare-element-reference",
        params: { reason: "entity-field-not-representable" },
      }),
      diagnostic("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE", {
        id: "restructure-for-statement-lane",
        params: { name: "handler" },
      }),
      diagnostic("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE", {
        id: "restructure-for-statement-lane",
        params: { reason: 7 },
      }),
      diagnostic("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE", {
        id: "restructure-for-statement-lane",
        params: { reason: "invented-reason" },
      }),
      diagnostic("KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE", {
        id: "declare-element-reference",
        params: { name: "handler" },
      }),
      diagnostic("KST_DUPLICATE_DECLARATION", { id: "rename-declaration", params: { name: 7 } }),
      diagnostic("KST_DUPLICATE_DECLARATION", {
        id: "rename-declaration",
        params: { name: "repeated", paths: [7] },
      }),
      diagnostic("KST_DUPLICATE_DECLARATION", restructure),
    ];
    for (const own of owners) {
      for (const value of admitted) expect(own(value)).toEqual(value);
      for (const value of refused) expect(() => own(value)).toThrow(TypeError);
    }
  });

  test("KST_RESERVED_WORD_REFERENCE reserved references and KST_RESERVED_BINDING_NAME reserved bindings keep their repairs through every owner", () => {
    const base = {
      code: "KST_RESERVED_WORD_REFERENCE",
      fault: "user",
      message: "reference name is reserved",
    };
    const reference = {
      ...base,
      repair: {
        id: "fix-parse-error",
        params: {
          name: "implements",
          candidateDeclaration: "read",
          candidateFile: "app/u.ts",
        },
      },
    };
    const binding = {
      code: "KST_RESERVED_BINDING_NAME",
      fault: "user",
      message: "binding name is reserved",
      repair: { id: "rename-declaration", params: { name: "interface" } },
    };
    for (const own of [
      serveRegisteredDiagnosticV1,
      projectPatchDiagnosticV1,
      ownAuthoringDiagnosticV2,
      ownAuthoringDiagnosticV3,
    ]) {
      expect(own(reference)).toEqual(reference);
      expect(own(binding)).toEqual(binding);
      for (const repair of [
        { id: "fix-parse-error" },
        { id: "fix-parse-error", params: { name: "" } },
        { id: "fix-parse-error", params: { name: 7 } },
        { id: "fix-import", params: { name: "implements" } },
      ])
        expect(() => own({ ...base, repair })).toThrow(TypeError);
    }
  });

  test("KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE in generated library template code is served as the producer's system fault", () => {
    const params = { tsCode: 2367, candidateFile: "src/app.tsx", candidateLine: 3 };
    const generated = {
      code: "KST_TYPE_ERROR_IN_GENERATED_TEMPLATE_CODE",
      fault: "system",
      message: "no overlap",
      repair: {
        id: "report-system-fault",
        params: { ...params, reason: "generated-template-code" },
      },
    };
    expect(serveRegisteredDiagnosticV1(generated)).toEqual(generated);
    // A KST_TYPE_ERROR is the caller's, whatever its producer claimed.
    expect(
      serveRegisteredDiagnosticV1({
        ...generated,
        code: "KST_TYPE_ERROR",
        repair: { id: "report-system-fault", params },
      }),
    ).toMatchObject({ fault: "user", repair: { id: "resolve-type-error", params } });
  });

  test("advertises and dispatches the surface's exact roster with private invocation identity", async () => {
    let observed: unknown;
    const surface = stubSurface({
      specs: Object.freeze([
        Object.freeze({
          name: "alpha",
          description: "Alpha",
          inputSchema: Object.freeze({ type: "object" }),
          privateBridgeMetadata: Object.freeze({ secretProjectionFact: "withheld" }),
        }),
        Object.freeze({
          name: "beta",
          description: "Beta",
          inputSchema: Object.freeze({ type: "object" }),
        }),
      ]),
      async call(name, args, context) {
        observed = { name, args, context };
        return { ok: true };
      },
    });
    const { client } = await connect(surface);

    expect(client.getServerVersion()).toEqual({ name: "karst-agent-surface", version: "0.1.0" });
    const advertised = (await client.listTools()).tools;
    expect(advertised.map(({ name }) => name)).toEqual(["alpha", "beta"]);
    expect(JSON.stringify(advertised)).not.toContain("secretProjectionFact");
    const result = await client.callTool({
      name: "beta",
      arguments: { value: 1 },
      _meta: METADATA,
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.parse(toolText(result))).toEqual({ ok: true });
    expect(result.structuredContent).toEqual({ ok: true });
    expect(observed).toEqual({
      name: "beta",
      args: { value: 1 },
      context: { revision: 1, invocationId: INVOCATION_ID, transport: "mcp" },
    });
  });

  test("forwards SDK cancellation separately from durable invocation identity", async () => {
    let observedContext: unknown;
    let observedSignal: AbortSignal | undefined;
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const surface = stubSurface({
      async call(_name, _args, context, signal) {
        observedContext = context;
        observedSignal = signal;
        started();
        await new Promise<never>((_resolve, reject) => {
          if (signal === undefined) return reject(new Error("missing cancellation signal"));
          if (signal.aborted) return reject(signal.reason);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      },
    });
    const { client } = await connect(surface);
    const controller = new AbortController();
    const pending = client.callTool(
      { name: "explain_diagnostic", arguments: {}, _meta: METADATA },
      undefined,
      { signal: controller.signal },
    );
    await running;
    controller.abort(new DOMException("cancelled by test", "AbortError"));

    await expect(pending).rejects.toThrow(/AbortError/u);
    expect(observedSignal).toBeInstanceOf(AbortSignal);
    expect(observedSignal?.aborted).toBe(true);
    expect(observedContext).toEqual({ revision: 1, invocationId: INVOCATION_ID, transport: "mcp" });
    expect(observedContext).not.toHaveProperty("signal");
  });

  test("refuses missing private invocation metadata before dispatch", async () => {
    let calls = 0;
    const { client } = await connect(
      stubSurface({
        async call() {
          calls += 1;
          return { ok: true };
        },
      }),
    );

    const result = await client.callTool({ name: "explain_diagnostic", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.parse(toolText(result))).toMatchObject({
      reason: "KST_TOOL_INVOCATION_CONTEXT_INVALID",
      fault: "system",
      repair: { id: "restore-tool-invocation-context" },
    });
    expect(calls).toBe(0);
  });

  test("model-authored metadata cannot replace the private transport identity", async () => {
    let observed: unknown;
    const { client } = await connect(
      stubSurface({
        async call(_name, args, context) {
          observed = { args, context };
          return { ok: true };
        },
      }),
    );
    const authored = {
      _meta: { "io.karst/invocation": { revision: 1, id: "ati1_b3:" + "f".repeat(32) } },
    };

    await client.callTool({ name: "explain_diagnostic", arguments: authored, _meta: METADATA });
    expect(observed).toEqual({
      args: authored,
      context: { revision: 1, invocationId: INVOCATION_ID, transport: "mcp" },
    });
  });

  test("passes one structural result through without a second MCP envelope", async () => {
    const { client } = await connect(
      stubSurface({
        async call() {
          return { content: [{ type: "text" as const, text: '{"kind":"structural"}' }] };
        },
      }),
    );

    const result = await client.callTool({
      name: "explain_diagnostic",
      arguments: {},
      _meta: METADATA,
    });
    expect(result.content).toEqual([{ type: "text", text: '{"kind":"structural"}' }]);
    expect(result.structuredContent).toEqual({ kind: "structural" });
  });

  test("preserves family capacity while decorating both result projections once", async () => {
    const text = "x".repeat(70_000);
    const seen: unknown[] = [];
    const { client } = await connect(
      stubSurface({
        async call(_name, args) {
          return args.source === true ? { protocolRevision: 2, text } : { revision: 1, text };
        },
      }),
      {
        decorateToolResult(_name, domain) {
          seen.push(domain);
          return domain;
        },
      },
    );
    const result = await client.callTool({
      name: "explain_diagnostic",
      arguments: {},
      _meta: METADATA,
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toEqual({ revision: 1, text });
    expect(JSON.parse(toolText(result))).toEqual(result.structuredContent);
    const bounded = await client.callTool({
      name: "explain_diagnostic",
      arguments: { source: true },
      _meta: METADATA,
    });
    expect(bounded.isError).toBe(true);
    expect(seen).toEqual([
      { revision: 1, text },
      { protocolRevision: 2, text },
    ]);
  });

  test("SDK output validation refuses missing or invalid structured data and exempts host errors", async () => {
    const outputSchema = {
      type: "object",
      properties: { outcome: { enum: ["served", "refused"] } },
      required: ["outcome"],
      additionalProperties: false,
    };
    const { client, server } = await connect(
      stubSurface({
        specs: [
          { name: "read", description: "Read", inputSchema: { type: "object" }, outputSchema },
        ],
        async call() {
          return { outcome: "refused" };
        },
      }),
    );
    expect((await client.listTools()).tools[0]?.outputSchema).toEqual({
      ...outputSchema,
      properties: { ...outputSchema.properties, diagnosticGuide: DIAGNOSTIC_GUIDE_SCHEMA_V1 },
    });
    const domain = await client.callTool({ name: "read", _meta: METADATA });
    expect(domain.isError).toBeFalsy();
    expect(domain.structuredContent).toEqual({ outcome: "refused" });
    expect(JSON.parse(toolText(domain))).toEqual(domain.structuredContent);

    server.server.setRequestHandler(CallToolRequestSchema, () => ({
      content: [{ type: "text", text: "{}" }],
    }));
    await expect(client.callTool({ name: "read" })).rejects.toBeInstanceOf(McpError);
    server.server.setRequestHandler(CallToolRequestSchema, () => ({
      content: [{ type: "text", text: "{}" }],
      structuredContent: { outcome: "invented" },
    }));
    await expect(client.callTool({ name: "read" })).rejects.toBeInstanceOf(McpError);
    server.server.setRequestHandler(CallToolRequestSchema, () => ({
      isError: true,
      content: [{ type: "text", text: "host failed" }],
    }));
    expect(await client.callTool({ name: "read" })).toMatchObject({ isError: true });
  });

  test("keeps unknown names and coded host faults distinct", async () => {
    const { client } = await connect(
      stubSurface({
        async call() {
          const failure = new Error("view unavailable") as Error & { code: string; fault: "user" };
          failure.name = "ViewStateError";
          failure.code = "KST_ELEMENT_BINDING_INVALID";
          failure.fault = "user";
          throw failure;
        },
      }),
    );

    const unknown = await client.callTool({ name: "missing", arguments: {}, _meta: METADATA });
    expect(JSON.parse(toolText(unknown))).toEqual({
      reason: "unknown-tool",
      message: expect.stringContaining("missing"),
    });
    const fault = await client.callTool({
      name: "explain_diagnostic",
      arguments: {},
      _meta: METADATA,
    });
    expect(JSON.parse(toolText(fault))).toEqual({
      reason: "KST_ELEMENT_BINDING_INVALID",
      fault: "user",
      message: "view unavailable",
    });
  });

  test("preserves the typed historical authoring refusal at the MCP boundary", async () => {
    const { client } = await connect(
      stubSurface({
        async call() {
          throw new HistoryStateError(
            "historical-mode",
            "Return to latest before changing authored source.",
          );
        },
      }),
    );

    const result = await client.callTool({
      name: "explain_diagnostic",
      arguments: {},
      _meta: METADATA,
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(toolText(result))).toEqual({
      reason: "KST_HISTORY_STATE_CONFLICT",
      fault: "user",
      repair: { id: "resolve-history-state", params: { reason: "historical-mode" } },
      message: "Return to latest before changing authored source.",
    });
  });

  test("preserves a storage-backed folder refusal (KST_BROWSER_STORAGE_QUOTA_EXCEEDED, KST_STORAGE_FOLDER_UNAVAILABLE) at the MCP boundary", async () => {
    let refusal: Error = browserStorageQuotaExceeded("storage-folder");
    const { client } = await connect(
      stubSurface({
        async call() {
          throw refusal;
        },
      }),
    );

    const quota = await client.callTool({
      name: "explain_diagnostic",
      arguments: {},
      _meta: METADATA,
    });
    expect(quota.isError).toBe(true);
    expect(JSON.parse(toolText(quota))).toEqual({
      reason: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
      fault: "user",
      repair: { id: "free-browser-storage", params: { component: "storage-folder" } },
      message: refusal.message,
    });

    refusal = storageFolderFailed("/workspace/.karst/outcomes", "commit-failed");
    const failed = await client.callTool({
      name: "explain_diagnostic",
      arguments: {},
      _meta: METADATA,
    });
    expect(JSON.parse(toolText(failed))).toMatchObject({
      reason: "KST_STORAGE_FOLDER_UNAVAILABLE",
      fault: "user",
      repair: {
        id: "restore-storage-folder",
        params: {
          component: "storage-folder",
          mount: "/workspace/.karst/outcomes",
          reason: "commit-failed",
        },
      },
    });

    // Other project diagnostics keep the message-only fault channel.
    refusal = browserStorageQuotaExceeded("accepted-history");
    const other = await client.callTool({
      name: "explain_diagnostic",
      arguments: {},
      _meta: METADATA,
    });
    expect(toolText(other)).toBe(refusal.message);
  });

  test("decorates only successful non-structural results", async () => {
    const seen: string[] = [];
    const { client } = await connect(
      stubSurface({
        async call() {
          return { ok: true };
        },
      }),
      {
        decorateToolResult(name, result) {
          seen.push(name);
          return { name, result };
        },
      },
    );

    const result = await client.callTool({
      name: "explain_diagnostic",
      arguments: {},
      _meta: METADATA,
    });
    expect(JSON.parse(toolText(result))).toEqual({
      name: "explain_diagnostic",
      result: { ok: true },
    });
    await client.callTool({ name: "missing", arguments: {}, _meta: METADATA });
    expect(seen).toEqual(["explain_diagnostic"]);
  });

  test("serves final guidance and diagnostic projection over the same advertised core surface", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface(
      {},
    );
    const { client } = await connect(surface);

    expect((await client.listTools()).tools.map(({ name }) => name)).toEqual([
      "cleanup_database",
      "data_aggregate",
      "data_count",
      "data_create",
      "data_distinct",
      "data_find",
      "data_remove",
      "data_schema",
      "data_update",
      "dependency_add",
      "dependency_remove",
      "dependency_update",
      "explain_diagnostic",
      "get_guidance",
      "read_history",
      "read_programs",
      "reprint",
      "restore_program",
      "restore_revision",
      "save_program",
      "update_history",
      "view_revision",
    ]);
    const explained = await client.callTool({
      name: "explain_diagnostic",
      arguments: { code: "KST_ACCEPTED_HEAD_CHANGED" },
      _meta: METADATA,
    });
    expect(JSON.parse(toolText(explained))).toMatchObject({
      revision: 1,
      outcome: "served",
      value: { code: "KST_ACCEPTED_HEAD_CHANGED", repairId: "reprepare-revision" },
    });
    const guidance = await client.callTool({
      name: "get_guidance",
      arguments: { topic: "not-a-topic" },
      _meta: METADATA,
    });
    expect(guidance.isError).not.toBe(true);
    expect(JSON.parse(toolText(guidance))).toEqual({
      revision: 1,
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_GUIDANCE_TOPIC_NOT_FOUND",
          fault: "user",
          message: 'unknown guidance topic "not-a-topic"',
          repair: {
            id: "choose-available-topic",
            params: { topic: "not-a-topic", available: expect.any(Array) },
          },
        },
      ],
      diagnosticGuide: {
        KST_GUIDANCE_TOPIC_NOT_FOUND: guideEntry("KST_GUIDANCE_TOPIC_NOT_FOUND"),
      },
    });
  });

  test("the source-only owner has no Session or predecessor-surface edge", () => {
    const source = readFileSync(
      fileURLToPath(new URL("../src/mcp-server-for-surface.ts", import.meta.url)),
      "utf8",
    );
    expect(source).not.toContain("project-authoring-surface-v1");
    expect(source).not.toContain("protocol-host-session");
    expect(source).not.toMatch(/from ["'][^"']*(?:session-core|project-session)[^"']*["']/u);
    expect(source).not.toMatch(/from ["']@karst\/authoring["']/u);
  });

  test("cleanup delegates only a plan request and rejects model-authored confirmation", async () => {
    const calls: string[] = [];
    const response = Object.freeze({
      revision: 1 as const,
      outcome: "confirmation-required" as const,
      operationId: "held-cleanup",
      preview: Object.freeze({
        projectRoot: "/project",
        database: Object.freeze({ kind: "pglite" as const, identity: "database-A" }),
        acceptedRevisionId: "revision-B",
        acceptedRecordId: "record-B",
        activeVersionId: "version-B",
        activeManifestDigest: "manifest-B",
        workspaceRevision: "workspace-B",
        plan: Object.freeze({
          revision: 1 as const,
          cleanupId: "drop-note",
          entity: "Task",
          scope: "columns" as const,
          columns: Object.freeze([{ field: "note", physical: "note" }]),
        }),
        blockingRevisions: Object.freeze([]),
        dataLossWarning: "Permanently deletes note and its values.",
      }),
      diagnostics: Object.freeze([]),
    });
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({
      cleanupDatabase: async (cleanupId) => {
        calls.push(cleanupId);
        return response;
      },
    });
    const { client } = await connect(surface);
    const held = await client.callTool({
      name: "cleanup_database",
      arguments: { cleanupId: "drop-note" },
      _meta: METADATA,
    });
    expect(JSON.parse(toolText(held))).toEqual(response);
    const invalid = await client.callTool({
      name: "cleanup_database",
      arguments: { cleanupId: "drop-note", confirmed: true },
      _meta: METADATA,
    });
    expect(JSON.parse(toolText(invalid))).toMatchObject({ outcome: "refused" });
    expect(calls).toEqual(["drop-note"]);
  });

  test("dependency tools hand the owned operation to the host and own its result", async () => {
    const operations: unknown[] = [];
    const accepted = (origin: "add" | "remove" | "update") => ({
      revision: 2 as const,
      outcome: "accepted" as const,
      changeId: "change-1",
      origin,
      dependencyIdentity: "deps-1",
      acceptedRevisionId: "revision-1",
      changed: [],
      newPackages: [],
      warnings: [],
      diagnostics: [],
    });
    let result: unknown;
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({
      dependencyChange: async (operation) => {
        operations.push(operation);
        return result as never;
      },
    });
    const { client } = await connect(surface);
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(toolText(await client.callTool({ name, arguments: args, _meta: METADATA })));

    result = accepted("add");
    expect(await call("dependency_add", { name: "zod", range: "^3.0.0", dev: true })).toEqual(
      result,
    );
    result = accepted("remove");
    expect(await call("dependency_remove", { name: "zod" })).toEqual(result);
    result = accepted("update");
    expect(await call("dependency_update", {})).toEqual(result);
    expect(await call("dependency_update", { name: "zod", range: "^4.0.0" })).toEqual(result);
    expect(operations).toEqual([
      { kind: "add", name: "zod", range: "^3.0.0", dev: true },
      { kind: "remove", name: "zod" },
      { kind: "update" },
      { kind: "update", name: "zod", range: "^4.0.0" },
    ]);

    expect(await call("dependency_update", { range: "^4.0.0" })).toMatchObject({
      outcome: "refused",
    });
    expect(await call("dependency_add", { name: "Not A Name" })).toMatchObject({
      outcome: "refused",
    });
    result = { ...accepted("add"), acceptedRevisionId: null };
    expect(await call("dependency_add", { name: "zod" })).toMatchObject({ outcome: "refused" });
    expect(operations).toHaveLength(5);
  });

  test("dependency tools refuse without a project host", async () => {
    const surface = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface(
      {},
    );
    const { client } = await connect(surface);
    const absent = await client.callTool({
      name: "dependency_add",
      arguments: { name: "zod" },
      _meta: METADATA,
    });
    expect(JSON.parse(toolText(absent))).toMatchObject({ outcome: "refused" });
  });
});

describe("the diagnostic guide of one connection", () => {
  const CODE = "KST_UNSUPPORTED_SOURCE_FORM";
  const OTHER = "KST_PARSE_ERROR";
  /** A system row without `retry`: it stops. */
  const STOP = "KST_INTERNAL_FAULT";
  /** A row with a guidance topic. */
  const TOPIC = Object.keys(REGISTRY).find((code) => typeof REGISTRY[code]!.topic === "string")!;
  const outputSchema = Object.freeze({
    type: "object",
    properties: {
      protocolRevision: { const: 2 },
      outcome: { type: "string" },
      diagnostics: {
        type: "array",
        items: {
          type: "object",
          properties: {
            code: { type: "string" },
            fault: { enum: ["user", "system"] },
            message: { type: "string" },
          },
          required: ["code", "fault", "message"],
          additionalProperties: false,
        },
      },
      text: { type: "string" },
    },
    required: ["outcome"],
    additionalProperties: false,
  });
  const refused = (codes: readonly string[], text?: string) => ({
    protocolRevision: 2,
    outcome: "refused",
    diagnostics: codes.map((code) => ({
      code,
      fault: REGISTRY[code]!.fault,
      message: `${code} refused`,
    })),
    ...(text === undefined ? {} : { text }),
  });
  /** A surface whose `read` answers the next queued value and whose `explain_diagnostic` serves `args.code`. */
  function guideSurface(answers: unknown[]): ToolSurface {
    return stubSurface({
      specs: Object.freeze([
        Object.freeze({
          name: "explain_diagnostic",
          description: "Explain",
          inputSchema: Object.freeze({ type: "object" }),
        }),
        Object.freeze({
          name: "read",
          description: "Read",
          inputSchema: Object.freeze({ type: "object" }),
          outputSchema,
        }),
        Object.freeze({
          name: "fail",
          description: "Fail",
          inputSchema: Object.freeze({ type: "object" }),
        }),
        Object.freeze({
          name: "find",
          description: "Find",
          inputSchema: Object.freeze({ type: "object" }),
        }),
      ]),
      async call(name, args) {
        if (name === "explain_diagnostic")
          return { revision: 1, outcome: "served", value: { ...REGISTRY[args.code as string]! } };
        if (name === "fail") {
          throw Object.assign(new Error("view unavailable"), {
            name: "ViewStateError",
            code: CODE,
            fault: "user",
          });
        }
        return answers.shift();
      },
    });
  }
  /** `_meta` of a Pi call in the conversation `key`. */
  const keyed = (key: string) => ({
    ...METADATA,
    "io.karst/attachment": { revision: 1, client: "pi", key },
  });
  const read = async (client: Client, _meta: Readonly<Record<string, unknown>> = METADATA) => {
    const result = await client.callTool({ name: "read", arguments: {}, _meta });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(toolText(result))).toEqual(result.structuredContent);
    return result.structuredContent as Record<string, unknown>;
  };

  test("every result carries each code's fix, stop and topic, and no meaning", async () => {
    const answers: unknown[] = [];
    const surface = guideSurface(answers);
    const { client } = await connect(surface);
    answers.push(refused([CODE, TOPIC, CODE]), refused([TOPIC, CODE]), refused([]));
    const first = (await read(client)).diagnosticGuide as Record<string, Record<string, unknown>>;
    expect(first).toEqual({ [CODE]: guideEntry(CODE), [TOPIC]: guideEntry(TOPIC) });
    expect(first[TOPIC]!.topic).toBe(REGISTRY[TOPIC]!.topic);
    for (const entry of Object.values(first)) expect(entry).not.toHaveProperty("meaning");
    expect((await read(client)).diagnosticGuide).toEqual({
      [TOPIC]: guideEntry(TOPIC),
      [CODE]: guideEntry(CODE),
    });
    expect(await read(client)).not.toHaveProperty("diagnosticGuide");

    // A second conversation of the connection gets the same entries.
    answers.push(refused([CODE]));
    expect((await read(client, keyed("second"))).diagnosticGuide).toEqual({
      [CODE]: guideEntry(CODE),
    });
  });

  test("a result over its bound drops the map, and the next result carries it", async () => {
    /** The longest text whose result, framed without the map, is within the bound. */
    let [fits, over] = [0, 70_000];
    while (over - fits > 1) {
      const middle = Math.floor((fits + over) / 2);
      try {
        jsonDomainMcpResultV1(refused([CODE], "x".repeat(middle)), true);
        fits = middle;
      } catch (error) {
        if (!(error instanceof AuthoringResultBoundError)) throw error;
        over = middle;
      }
    }
    const answers: unknown[] = [refused([CODE], "x".repeat(fits)), refused([CODE])];
    const { client } = await connect(guideSurface(answers));

    expect(await read(client)).not.toHaveProperty("diagnosticGuide");
    expect((await read(client)).diagnosticGuide).toEqual({ [CODE]: guideEntry(CODE) });
  });

  test("an error result carries the map, and a stopping system code says stop", async () => {
    const { client } = await connect(guideSurface([]));
    for (let call = 0; call < 2; call += 1) {
      const failed = await client.callTool({ name: "fail", arguments: {}, _meta: METADATA });
      expect(failed.isError).toBe(true);
      expect(JSON.parse(toolText(failed))).toEqual({
        reason: CODE,
        fault: "user",
        message: "view unavailable",
        diagnosticGuide: { [CODE]: guideEntry(CODE) },
      });
    }

    const unbound = await client.callTool({ name: "read", arguments: {} });
    const guide = JSON.parse(toolText(unbound)).diagnosticGuide;
    expect(guide).toEqual({
      KST_TOOL_INVOCATION_CONTEXT_INVALID: guideEntry("KST_TOOL_INVOCATION_CONTEXT_INVALID"),
    });
    expect(guide.KST_TOOL_INVOCATION_CONTEXT_INVALID.stop).toBe(true);
  });

  test("await_program's guide is in its model JSON only; the codec decodes the domain value", async () => {
    const value = {
      status: "refused",
      when: new Date("2026-10-08T14:30:00Z"),
      diagnostics: [{ code: CODE, fault: "user", message: "refused" }],
    };
    const { client } = await connect(
      stubSurface({ specs: [AWAIT_PROGRAM_TOOL_SPEC], call: async () => value }),
    );
    const result = await client.callTool({ name: "await_program", arguments: {}, _meta: METADATA });
    expect(result.structuredContent).toMatchObject({
      diagnosticGuide: { [CODE]: guideEntry(CODE) },
    });
    expect(JSON.parse(toolText(result))).toEqual(result.structuredContent);
    expect(decodeAwaitProgramResult(result)).toEqual(value);
  });

  test("explain_diagnostic serves the whole row, meaning included, and gets no map", async () => {
    const answers: unknown[] = [refused([CODE])];
    const { client } = await connect(guideSurface(answers));
    const explained = await client.callTool({
      name: "explain_diagnostic",
      arguments: { code: CODE },
      _meta: METADATA,
    });
    const served = JSON.parse(toolText(explained));
    expect(served).not.toHaveProperty("diagnosticGuide");
    expect(served.value.meaning).toBe(REGISTRY[CODE]!.meaning);
    expect((await read(client)).diagnosticGuide).toEqual({ [CODE]: guideEntry(CODE) });
  });

  test("only a diagnostic names a code: a data row holding a registered code gets no entry", async () => {
    const answers: unknown[] = [
      {
        revision: 1,
        rows: [
          { id: "r1", code: STOP },
          { id: "r2", code: OTHER, message: "a row's message" },
        ],
        diagnostics: [{ code: CODE, fault: "user", message: "refused" }],
        repaired: { code: OTHER, message: "refused", repair: { id: "repair-authored-source" } },
      },
    ];
    const { client } = await connect(guideSurface(answers));
    const found = await client.callTool({ name: "find", arguments: {}, _meta: METADATA });
    expect(JSON.parse(toolText(found)).diagnosticGuide).toEqual({
      [CODE]: guideEntry(CODE),
      [OTHER]: guideEntry(OTHER),
    });
  });

  test("a result that fits only with the stop entries keeps them, and its stop fences Pi", async () => {
    const stopOnly = { [STOP]: { stop: true } };
    /** The longest text whose result, with `guide`, is within the bound. */
    const longest = (guide: unknown) => {
      let [fits, over] = [0, 70_000];
      while (over - fits > 1) {
        const middle = Math.floor((fits + over) / 2);
        try {
          jsonDomainMcpResultV1(
            { ...refused([CODE, STOP], "x".repeat(middle)), diagnosticGuide: guide },
            true,
          );
          fits = middle;
        } catch (error) {
          if (!(error instanceof AuthoringResultBoundError)) throw error;
          over = middle;
        }
      }
      return "x".repeat(fits);
    };
    const text = longest(stopOnly);
    expect(text.length).toBeGreaterThan(
      longest({ [CODE]: guideEntry(CODE), [STOP]: guideEntry(STOP) }).length,
    );
    const answers: unknown[] = [refused([CODE, STOP], text), refused([CODE, STOP])];
    const { client } = await connect(guideSurface(answers));
    const fitted = await read(client);
    expect(fitted.diagnosticGuide).toEqual(stopOnly);
    expect(diagnosticGuideStopsV1(fitted)).toBe(true);
    expect((await read(client)).diagnosticGuide).toEqual({
      [CODE]: guideEntry(CODE),
      [STOP]: guideEntry(STOP),
    });
  });

  test("a code with nothing to carry has no entry and its result no map", async () => {
    const quiet = Object.keys(REGISTRY).find((code) => Object.keys(guideEntry(code)).length === 0)!;
    expect(REGISTRY[quiet]!.meaning.length).toBeGreaterThan(0);
    const { client } = await connect(guideSurface([refused([quiet])]));
    expect(await read(client)).not.toHaveProperty("diagnosticGuide");
  });

  test("a codemode script's call gets no map", async () => {
    const answers: unknown[] = [refused([CODE]), refused([CODE])];
    const { client } = await connect(guideSurface(answers));
    const scripted = await read(client, { ...METADATA, "io.karst/script-call": true });
    expect(scripted).not.toHaveProperty("diagnosticGuide");
    expect((await read(client)).diagnosticGuide).toEqual({ [CODE]: guideEntry(CODE) });
  });

  test("every live output schema is objects at its root or in each root arm, each extended with the map", async () => {
    const core = createCoreAuthoringSurfaceDefinition(projectionFor(undefined)).createSurface({});
    const specs = new Map<
      string,
      { name: string; description: string; inputSchema: object; outputSchema?: object }
    >();
    const add = (name: string, outputSchema: object | undefined) => {
      if (outputSchema !== undefined && !specs.has(name))
        specs.set(name, { name, description: name, inputSchema: { type: "object" }, outputSchema });
    };
    for (const spec of [
      ...core.specs,
      AWAIT_PROGRAM_TOOL_SPEC,
      ASK_QUESTIONS_TOOL_SPEC,
      READ_PAGE_CONTEXT_TOOL_SPEC,
      APP_OBSERVE_TOOL_SPEC,
      APP_ACT_TOOL_SPEC,
      READ_SERVER_FAILURES_TOOL_SPEC,
      ATTACHMENT_SAVE_TOOL_SPEC_V1,
      ...PHOTO_TOOL_SPECS_V1,
      ...SOURCE_OBSERVATION_TOOL_SPECS_V3,
    ])
      add(spec.name, (spec as { readonly outputSchema?: object }).outputSchema);
    for (const [name, schema] of Object.entries(SOURCE_TARGET_RESULT_SCHEMAS_V1)) add(name, schema);
    add("source_edit (revision 2)", AUTHORING_MUTATION_RESULT_SCHEMA_V2);
    const { client } = await connect(
      stubSurface({ specs: [...specs.values()], call: async () => ({}) }),
    );
    const tools = (await client.listTools()).tools;
    expect(tools.length).toBe(specs.size);
    for (const { name, outputSchema } of tools) {
      const schema = outputSchema as Record<string, unknown>;
      const arms = (schema.anyOf ?? schema.oneOf) as Record<string, unknown>[] | undefined;
      const objects = arms ?? [schema];
      expect(objects.length, name).toBeGreaterThan(0);
      for (const node of objects) {
        expect(node.type, name).toBe("object");
        expect(Object.keys(node.properties as object).length, name).toBeGreaterThan(1);
        expect((node.properties as Record<string, unknown>).diagnosticGuide, name).toEqual(
          DIAGNOSTIC_GUIDE_SCHEMA_V1,
        );
      }
    }
  });
});

describe("a refused write's repeat at the result bound", () => {
  test("served with its diagnosticGuide, the fitted result is no error", async () => {
    const CODE = "KST_ROUTER_QUERY_SOURCE_INVALID";
    const repeat = {
      draftUnchanged: true,
      note: "Nothing changed: this draft was already refused with these diagnostics. Change the code they name before you save it again.",
    };
    const refused = (size: number) => ({
      revision: 1,
      target: { kind: "project" },
      basis: {
        kind: "project",
        snapshot: {
          revision: 3,
          accepted: {
            acceptedRevisionId: `apr2_b3:${"b".repeat(32)}`,
            acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
          },
          head: { sessionId: "s", walEpoch: "e", seq: 0, projectId: `npr2_b3:${"a".repeat(32)}` },
          derivationContextId: `dc1_b3:${"d".repeat(32)}`,
        },
      },
      status: "refused",
      draft: { generation: 2, dirty: true, invalidated: false },
      diagnostics: [{ code: CODE, fault: "user", message: "managed Router query refused" }],
      repeat,
      paths: Array.from({ length: Math.ceil(size / 100) }, (_, index) =>
        `src/${index}`.padEnd(Math.min(100, size - index * 100), "x"),
      ),
    });
    // The smallest such result over the bound with its repeat.
    let [fits, over] = [0, 70_000];
    while (over - fits > 1) {
      const middle = Math.floor((fits + over) / 2);
      if (
        authoringResultMcpWrapperBytes(refused(middle)) <=
        AUTHORING_RESULT_LIMITS_V2.resultMcpWrapperUtf8Bytes
      )
        fits = middle;
      else over = middle;
    }
    const framed = framedSourceTargetWriteResultV1(refused(over));
    const { client } = await connect(
      stubSurface({
        specs: [
          {
            name: "source_edit",
            description: "source_edit",
            inputSchema: { type: "object" },
            outputSchema: SOURCE_TARGET_RESULT_SCHEMAS_V1.source_edit!,
          },
        ],
        call: async () => framed,
      }),
    );
    const served = await client.callTool({ name: "source_edit", arguments: {}, _meta: METADATA });
    expect(served.isError).toBeFalsy();
    expect(served.structuredContent).toMatchObject({
      status: "refused",
      diagnostics: [{ code: CODE }],
      omitted: { fields: ["repeat"], diagnostics: 0 },
    });
    expect(served.structuredContent).not.toHaveProperty("repeat");
    expect(toolText(served)).not.toContain("KST_INTERNAL_FAULT");
  });
});
