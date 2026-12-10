import { listedToolSpecsV1 } from "@karst/authoring-surface/diagnostic-guide";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { modelToolContentV1 } from "@karst/authoring-surface/model-tool-text";
import { sourceTargetToolSpecsV1 } from "@karst/authoring-surface/source-target-tools";
import { expect, it } from "vitest";
import {
  AGENT_PI_MCP_BRIDGE_SCHEMA,
  createAgentPiMcpExtension,
  type PiExtensionApi,
} from "../src/project/pi-mcp-extension.js";
import { PI_JSON_WHITESPACE_STALL_LIMIT } from "../src/project/pi-json-whitespace-stall.js";

function send(response: ServerResponse, event: Record<string, unknown>): void {
  response.write(`data: ${JSON.stringify(event)}\n\n`);
}
function completed(id: string, output: readonly Record<string, unknown>[]) {
  return {
    id,
    object: "response",
    status: "completed",
    created_at: 0,
    output,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      total_tokens: 2,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  };
}
function functionStart(response: ServerResponse, id: string) {
  const item = {
    type: "function_call",
    id: `item_${id}`,
    call_id: id,
    name: "source_edit",
    arguments: "",
    status: "completed",
  };
  send(response, { type: "response.created", response: { id: `response_${id}` } });
  send(response, { type: "response.output_item.added", output_index: 0, item });
  return item;
}
function delta(response: ServerResponse, id: string, value: string) {
  send(response, {
    type: "response.function_call_arguments.delta",
    output_index: 0,
    item_id: `item_${id}`,
    delta: value,
  });
}
function functionEnd(
  response: ServerResponse,
  item: ReturnType<typeof functionStart>,
  args: string,
) {
  const full = { ...item, arguments: args };
  send(response, {
    type: "response.function_call_arguments.done",
    output_index: 0,
    item_id: item.id,
    arguments: args,
  });
  send(response, { type: "response.output_item.done", output_index: 0, item: full });
  send(response, {
    type: "response.completed",
    response: completed(`response_${item.call_id}`, [full]),
  });
  response.end("data: [DONE]\n\n");
}
function finalText(response: ServerResponse) {
  const item = {
    id: "message_done",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "Saved", annotations: [], logprobs: [] }],
  };
  send(response, { type: "response.created", response: { id: "response_done" } });
  send(response, {
    type: "response.output_item.added",
    output_index: 0,
    item: { ...item, content: [] },
  });
  send(response, {
    type: "response.output_text.delta",
    output_index: 0,
    content_index: 0,
    delta: "Saved",
  });
  send(response, { type: "response.output_item.done", output_index: 0, item });
  send(response, { type: "response.completed", response: completed("response_done", [item]) });
  response.end("data: [DONE]\n\n");
}

it("stops an actual Pi JSON stream without submitting it and resumes only on explicit continuation", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-real-pi-whitespace-"));
  const prefix = await readFile(
    new URL("./fixtures/pi-json-whitespace/captured-prefix.json.txt", import.meta.url),
    "utf8",
  );
  const specs = sourceTargetToolSpecsV1({ protocols: ["source-edit"] })
    .filter((tool) => ["source_edit", "recover_write"].includes(tool.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const sourcePath = join(root, "src/App.tsx");
  const firstSource = "export const saved = 1;\n";
  const continuedSource = "export const saved = 2;\n";
  const quotedSource = `export const text = '${" ".repeat(PI_JSON_WHITESPACE_STALL_LIMIT * 2)}';\n`;
  const basis = {
    kind: "project",
    snapshot: {
      revision: 3,
      accepted: {
        acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
        acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
      },
      head: {
        sessionId: "fixture",
        walEpoch: "fixture",
        seq: 0,
        projectId: `npr2_b3:${"c".repeat(32)}`,
      },
      derivationContextId: `dc1_b3:${"d".repeat(32)}`,
    },
  };
  const requestFor = (source: string, previous?: string) => ({
    target: { kind: "project" },
    files: [
      previous === undefined
        ? { kind: "write", path: "src/App.tsx", source }
        : {
            kind: "replace",
            path: "src/App.tsx",
            replacements: [{ oldText: previous, newText: source }],
          },
    ],
  });
  const calls: { source: string; invocation: unknown }[] = [];
  const previews: Readonly<Record<string, unknown>>[] = [];
  const requests: Record<string, unknown>[] = [];
  const providerErrors: unknown[] = [];
  let phase: "initial" | "continue" | "quoted" = "initial";
  let streamClosed = false;
  let streamClose: Promise<unknown> | undefined;
  let safetyExpired = false;
  let safetyTimer: ReturnType<typeof setTimeout> | undefined;
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      requests.push(payload);
      expect(request.url).toBe("/v1/responses");
      expect(payload.stream).toBe(true);
      expect(
        (payload.tools as { name: string; type: string }[]).map((tool) => [tool.name, tool.type]),
      ).toEqual(specs.map((tool) => [tool.name, "function"]));
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      if (phase === "initial" && requests.length === 1) {
        const item = functionStart(response, "first-write");
        const args = JSON.stringify(requestFor(firstSource));
        delta(response, "first-write", args);
        functionEnd(response, item, args);
      } else if (phase === "initial" && requests.length === 2) {
        expect(await readFile(sourcePath, "utf8")).toBe(firstSource);
        streamClose = once(response, "close");
        response.on("close", () => {
          streamClosed = true;
        });
        functionStart(response, "stalled-write");
        delta(response, "stalled-write", prefix);
        // Each provider delta travels through Pi's real Responses parser and extension events.
        delta(response, "stalled-write", " ".repeat(PI_JSON_WHITESPACE_STALL_LIMIT - 1));
        delta(response, "stalled-write", "\n");
        // Bound a broken guard too: ending the incomplete JSON cannot count as a successful stop.
        safetyTimer = setTimeout(() => {
          safetyExpired = true;
          response.end("data: [DONE]\n\n");
        }, 2_000);
      } else if (
        (phase === "continue" && requests.length === 3) ||
        (phase === "quoted" && requests.length === 5)
      ) {
        const id = phase === "continue" ? "explicit-write" : "quoted-write";
        const item = functionStart(response, id);
        const args = JSON.stringify(
          phase === "continue"
            ? requestFor(continuedSource, firstSource)
            : requestFor(quotedSource, continuedSource),
        );
        for (let at = 0; at < args.length; at += 1024)
          delta(response, id, args.slice(at, at + 1024));
        functionEnd(response, item, args);
      } else if (
        (phase === "continue" && requests.length === 4) ||
        (phase === "quoted" && requests.length === 6)
      ) {
        finalText(response);
      } else {
        throw new Error(
          `Unexpected provider request ${requests.length} in ${phase}: automatic retry is forbidden`,
        );
      }
    } catch (error) {
      providerErrors.push(error);
      response.destroy();
    }
  };
  // The handler records its own failures; nothing awaits the request.
  const server = createServer((request, response) => void handle(request, response));
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("Missing loopback provider address");
    const settingsManager = SettingsManager.inMemory({
      retry: { enabled: false },
      compaction: { enabled: false },
    });
    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir: root,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noPromptTemplates: true,
      noContextFiles: true,
      systemPrompt: "Use the attached ordinary JSON source tools.",
      extensionFactories: [
        (pi) =>
          createAgentPiMcpExtension({
            ownerEpoch: "00112233445566778899aabbccddeeff",
            presentationProfile: () => "direct",
            loadConfig: async () => ({
              schema: AGENT_PI_MCP_BRIDGE_SCHEMA,
              server: { command: "unused", args: [], env: {} },
              expectedTools: specs,
            }),
            connect: async () => ({
              listTools: async () => ({ tools: listedToolSpecsV1(specs) }),
              close: async () => {},
              notifySourcePreview: async (input) => {
                previews.push(input.event);
              },
              callTool: async (input) => {
                expect(input.name).toBe("source_edit");
                const file = (
                  input.arguments.files as (
                    | { kind: "write"; source: string }
                    | { kind: "replace"; replacements: { oldText: string; newText: string }[] }
                  )[]
                )[0]!;
                const source = file.kind === "write" ? file.source : file.replacements[0]!.newText;
                if (file.kind === "replace")
                  expect(await readFile(sourcePath, "utf8")).toBe(file.replacements[0]!.oldText);
                calls.push({ source, invocation: input._meta["io.karst/invocation"] });
                await mkdir(join(root, "src"), { recursive: true });
                await writeFile(sourcePath, source);
                const value = {
                  revision: 1,
                  target: { kind: "project" },
                  basis,
                  savedBasis: basis,
                  status: "saved",
                  draft: { generation: calls.length, dirty: false, invalidated: false },
                  diagnostics: [],
                };
                // Framed as the server frames it: the model text omits the envelope.
                return {
                  content: modelToolContentV1(value).map((block) => ({ ...block })),
                  structuredContent: value,
                };
              },
            }),
          })(pi as unknown as PiExtensionApi),
      ],
    });
    await loader.reload();
    expect(loader.getExtensions().errors).toEqual([]);
    const modelRuntime = await ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: join(root, "models.json"),
      modelsStorePath: join(root, "models-store.json"),
      refreshOnCreate: false,
    });
    modelRuntime.registerProvider("stall-local", {
      api: "openai-responses",
      apiKey: "local-fixture-only",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      models: [
        {
          id: "stream",
          name: "Loopback stall fixture",
          reasoning: false,
          input: ["text"],
          compat: { supportsDeveloperRole: false, supportsStore: false, supportsStrictMode: false },
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 128000,
          maxTokens: 16384,
        },
      ],
    });
    const model = modelRuntime.getModels("stall-local")[0]!;
    ({ session } = await createAgentSession({
      cwd: root,
      agentDir: root,
      settingsManager,
      resourceLoader: loader,
      modelRuntime,
      model,
      sessionManager: SessionManager.inMemory(root),
      noTools: "builtin",
    }));
    const extensionErrors: unknown[] = [];
    await session.bindExtensions({ onError: (error) => extensionErrors.push(error) });
    await session.prompt("Write the first source then generate the next edit.");
    await session.waitForIdle();
    expect(extensionErrors).toEqual([]);
    expect(providerErrors).toEqual([]);
    expect(streamClose).toBeDefined();
    await streamClose;
    expect(streamClosed).toBe(true);
    expect(safetyExpired).toBe(false);
    clearTimeout(safetyTimer);
    expect(requests).toHaveLength(2);
    expect(calls.map((call) => call.source)).toEqual([firstSource]);
    expect(await readFile(sourcePath, "utf8")).toBe(firstSource);
    const diagnostics = session.messages.filter(
      (message) =>
        message.role === "custom" && message.customType === "karst-source-generation-diagnostic",
    );
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      display: true,
      details: {
        code: "KST_TOOL_ARGUMENT_WHITESPACE_STALL",
        fault: "system",
        repair: {
          id: "retry-agent-tool-generation",
          params: { reason: "json-whitespace-stall", toolName: "source_edit" },
        },
      },
    });
    const stopped = session.messages.find(
      (message) => message.role === "assistant" && message.stopReason === "aborted",
    );
    expect(stopped).toMatchObject({
      content: [
        expect.objectContaining({ type: "toolCall", id: expect.stringContaining("stalled-write") }),
      ],
    });
    expect(previews.some((event) => event.phase === "cancel")).toBe(true);
    expect(session.isIdle).toBe(true);
    // The settled turn has no queued retry; only this explicit prompt can make request three.
    phase = "continue";
    await session.prompt("Continue explicitly with a new complete source request.");
    await session.waitForIdle();
    expect(requests).toHaveLength(4);
    expect(calls.map((call) => call.source)).toEqual([firstSource, continuedSource]);
    expect(calls[0]!.invocation).not.toEqual(calls[1]!.invocation);
    expect(await readFile(sourcePath, "utf8")).toBe(continuedSource);
    phase = "quoted";
    await session.prompt("Write source containing large literal whitespace.");
    await session.waitForIdle();
    expect(providerErrors).toEqual([]);
    expect(extensionErrors).toEqual([]);
    expect(requests).toHaveLength(6);
    expect(calls.map((call) => call.source)).toEqual([firstSource, continuedSource, quotedSource]);
    expect(await readFile(sourcePath, "utf8")).toBe(quotedSource);
    expect(
      session.messages.filter(
        (message) =>
          message.role === "custom" && message.customType === "karst-source-generation-diagnostic",
      ),
    ).toHaveLength(1);
    expect(providerErrors).toEqual([]);
    expect(extensionErrors).toEqual([]);
  } finally {
    if (safetyTimer !== undefined) clearTimeout(safetyTimer);
    if (session !== undefined) {
      await session.abort();
      session.dispose();
    }
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
