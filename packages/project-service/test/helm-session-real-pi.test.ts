// Helm against the pinned Pi in RPC mode, run as sessions of the service's Pi Worker, on a
// real checkout project service and through the real gateway conversation routes: direct and
// nested Karst reads through the Karst Pi extension, driven by the scripted Responses
// provider. It checks that `notify` and tool-result `details` arrive under RPC while a terminal
// attachment coexists with the browser's Pi conversation. A further case runs the eight data tools
// over several prompts, with the person answering their row holds from Helm while the calls wait.
// The image cases run a stored chat of 36 MB of images, and a run with image steers, on Karst's
// RPC loop and on Pi's own CLI loop: only Karst's keeps every line under the service's bound.
//
// Set KARST_RECORD_HELM_FIXTURES=1 to (re)write Pi's raw stdout to
// `packages/chat/test/fixtures/pi-rpc-read-source.jsonl`, and to run the scripted Helm scenarios
// (`helpers/helm-scenarios.ts`) that write `pi-rpc-<scenario>.jsonl` there. `state.test.ts`
// replays every fixture.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { loadavg, tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  CONVERSATION_CURSORS_HEADER,
  CONVERSATION_PATHS_V1,
  conversationCommandsPathV1,
  conversationFilePathV1,
  conversationImagePathV1,
  HELM_CONTINUATION_CUSTOM_TYPE,
  ownHelmConversationRecordV1,
  ownHelmTurnEndDetailsV2,
  ownConversationCreateReplyV1,
  type HelmCommandResponseV1,
  type HelmConversationRecordV1,
  type HelmRowHoldQuestion,
} from "@karst/chat/protocol";
import { type HelmState, type HelmToolPart } from "@karst/chat/state";
import { readClassifierContextBlock } from "@karst/chat/classifier-context-block";
import { appendPageContextBlock, pageContextBlock } from "@karst/chat/page-context-block";
import {
  appendAttachmentsBlock,
  attachmentsBlock,
  listedImageIndex,
} from "@karst/chat/attachments-block";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";

import { nodePiWorkerSpawn } from "../src/pi-worker-host.js";
import { replayResponder, type ReplayRequestRow, type Scenario } from "../src/replay-responses.js";
import { nodeProjectRootFileSystem, validateProjectRoot } from "../src/index.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  TEST_RUNTIME_PACKAGE_ROOT,
} from "./project-dependencies-fixture.js";
import { sourceTreeHelmLaunch } from "./helpers/source-helm-launch.js";
import { embeddedTemplate, materializeTemplate } from "../../cli/src/create.js";
import { attachAgentControl, detachAgentControl } from "../../cli/src/project/control-client.js";
import {
  SCRIPTED_PI_RESPONSES_MODEL,
  SCRIPTED_PI_RESPONSES_MODEL_REF,
  SCRIPTED_PI_RESPONSES_VISION_MODEL,
  SCRIPTED_PI_RESPONSES_VISION_MODEL_REF,
  bridgeToolNames,
  createScriptedPiResponsesProvider,
} from "../../cli/test/helpers/scripted-pi-responses-provider.js";
import {
  startScriptedPiResponsesServer,
  type ScriptedPiResponsesServer,
  type ScriptedPiResponsesTurn,
} from "../../../tools/replay/scripted-provider.mjs";
import {
  HELM_SCENARIO_NAMES,
  helmScenario,
  helmScenarioFixturePath,
  launchBridgeRoster,
  startHelmScenarioService,
  type HelmScenarioService,
} from "./helpers/helm-scenarios.js";
import { nodeDuplexChannel } from "@karst/os/node";
import { noisePngBase64 } from "./helpers/test-png.js";

const NOTIFY_PROBE = fileURLToPath(
  new URL("./helpers/notify-probe-extension.mjs", import.meta.url),
);
/** Pi's CLI, whose `--mode rpc` runs Pi's own RPC loop, without Karst's changes. */
const PI_CLI = fileURLToPath(
  new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")),
);
const FIXTURE = fileURLToPath(
  new URL("../../chat/test/fixtures/pi-rpc-read-source.jsonl", import.meta.url),
);
const RECORD = process.env.KARST_RECORD_HELM_FIXTURES === "1";
const PROMPT = "Read src/app.tsx with the attached Karst tool, then stop.";
const FINAL_TEXT = "Read the app source.";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

async function until<T>(
  label: string,
  probe: () => T | undefined | Promise<T | undefined>,
  timeoutMs: number,
  failure?: () => Error | undefined,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    const terminalFailure = failure?.();
    if (terminalFailure !== undefined) throw terminalFailure;
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`, { cause: last });
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** A bootstrapped browser client id. */
async function bootstrapClient(browserUrl: string): Promise<string> {
  const html = await (await fetch(browserUrl)).text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("project browser bootstrap is absent");
  return (JSON.parse(payload) as { readonly browserClientId: string }).browserClientId;
}

/**
 * One browser: its client id, a live SSE collector of its conversation, and the conversation
 * routes. Fresh snapshots are read through a second client, so they never replace the collector.
 */
async function browserClient(browserUrl: string) {
  const clientId = await bootstrapClient(browserUrl);
  const readerId = await bootstrapClient(browserUrl);
  const origin = new URL(browserUrl).origin;
  const headers = { [PROJECT_BROWSER_CLIENT_HEADER]: clientId };
  const records: HelmConversationRecordV1[] = [];
  let conversation: string | undefined;
  let streamAbort: AbortController | undefined;
  const cursorsFor = (id: string | undefined): Record<string, string> =>
    id === undefined ? {} : { [CONVERSATION_CURSORS_HEADER]: `${encodeURIComponent(id)}=` };
  const subscribe = async (): Promise<void> => {
    streamAbort?.abort();
    const abort = new AbortController();
    streamAbort = abort;
    const events = await fetch(new URL(CONVERSATION_PATHS_V1.events, browserUrl), {
      headers: { ...headers, accept: "text/event-stream", ...cursorsFor(conversation) },
      signal: abort.signal,
    });
    expect(events.status).toBe(200);
    void (async () => {
      const decoder = new TextDecoder();
      let buffered = "";
      try {
        for await (const chunk of events.body as unknown as AsyncIterable<Uint8Array>) {
          buffered += decoder.decode(chunk, { stream: true });
          for (let end = buffered.indexOf("\n\n"); end !== -1; end = buffered.indexOf("\n\n")) {
            const frame = buffered.slice(0, end);
            buffered = buffered.slice(end + 2);
            if (frame.split("\n").includes("event: history")) continue;
            const data = frame.split("\n").find((line) => line.startsWith("data: "));
            if (data !== undefined)
              records.push(ownHelmConversationRecordV1(JSON.parse(data.slice(6))));
          }
        }
      } catch {
        // Aborted on reconnect or during cleanup.
      }
    })();
  };
  await subscribe();
  cleanups.push(async () => streamAbort?.abort());
  let requests = 0;
  /** A fresh snapshot of the conversation, read on the reader client's own stream. */
  const state = async (): Promise<HelmState> => {
    if (conversation === undefined) throw new Error("no conversation yet");
    const fresh = await fetch(new URL(CONVERSATION_PATHS_V1.events, browserUrl), {
      headers: {
        [PROJECT_BROWSER_CLIENT_HEADER]: readerId,
        accept: "text/event-stream",
        ...cursorsFor(conversation),
      },
    });
    const reader = fresh.body!.getReader();
    let text = "";
    let record: HelmConversationRecordV1 | undefined;
    while (record === undefined) {
      const { value, done } = await reader.read();
      if (done) throw new Error("stream ended before a snapshot");
      text += new TextDecoder().decode(value);
      for (
        let end = text.indexOf("\n\n");
        end !== -1 && record === undefined;
        end = text.indexOf("\n\n")
      ) {
        const frame = text.slice(0, end);
        text = text.slice(end + 2);
        const data = frame.split("\n").find((line) => line.startsWith("data: "));
        if (data !== undefined && !frame.split("\n").includes("event: history"))
          record = ownHelmConversationRecordV1(JSON.parse(data.slice(6)));
      }
    }
    await reader.cancel();
    if (record.kind !== "snapshot") throw new Error("expected a snapshot first");
    return record.state;
  };
  return {
    records,
    reconnect: subscribe,
    conversation: () => conversation,
    /** Creates a Helm conversation, then resubscribes the collector to it. */
    async create(): Promise<string> {
      requests += 1;
      const response = await fetch(new URL(CONVERSATION_PATHS_V1.collection, browserUrl), {
        method: "POST",
        headers: { ...headers, origin, "content-type": "application/json" },
        body: JSON.stringify({ id: `c${String(requests)}`, kind: "helm" }),
      });
      const reply = ownConversationCreateReplyV1(await response.json());
      if (!reply.ok) throw new Error(JSON.stringify(reply.error));
      conversation = reply.conversationId;
      await subscribe();
      return conversation;
    },
    /** Subscribes the collector to an existing conversation, as opening a catalogue row does. */
    async open(id: string): Promise<void> {
      conversation = id;
      await subscribe();
    },
    /** `posting` runs after the snapshot read, just before the command's POST (a timed send). */
    async command(
      command: Record<string, unknown>,
      posting?: () => void,
    ): Promise<HelmCommandResponseV1> {
      if (conversation === undefined) throw new Error("no conversation yet");
      requests += 1;
      const current = await state();
      posting?.();
      const response = await fetch(new URL(conversationCommandsPathV1(conversation), browserUrl), {
        method: "POST",
        headers: { ...headers, origin, "content-type": "application/json" },
        body: JSON.stringify({
          id: `c${String(requests)}`,
          command,
          ...(current.contextToken === null ? {} : { expectedContextToken: current.contextToken }),
        }),
      });
      return (await response.json()) as HelmCommandResponseV1;
    },
    /** The person's Decline on an open question's card: the question route's `cancel`. */
    async cancelQuestion(questionId: string): Promise<unknown> {
      const path = `/__karst/program/questions/${encodeURIComponent(questionId)}/cancel`;
      const response = await fetch(new URL(path, browserUrl), {
        method: "POST",
        headers: { ...headers, origin, "content-type": "application/json" },
        body: JSON.stringify({ mountId: randomUUID() }),
      });
      return response.json();
    },
    state,
  };
}

/**
 * Pi's stdout so far, up to its last LF: the complete JSONL records. Pi keeps writing after the
 * panel settles (the service's post-settle `get_tree` answer is ~190 KB), so a trailing line can
 * still be in flight across pipe reads; it is not yet a record.
 */
/** The command lines of every live process that names `text`; Linux `/proc`. */
async function processesNaming(text: string): Promise<readonly string[]> {
  const found: string[] = [];
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/u.test(entry)) continue;
    const command = await readFile(join("/proc", entry, "cmdline"), "utf8").catch(() => "");
    if (command.includes(text)) found.push(command.replaceAll("\0", " "));
  }
  return found;
}

function completePiStdout(stdout: readonly Buffer[]): string {
  const raw = Buffer.concat(stdout).toString("utf8");
  return raw.slice(0, raw.lastIndexOf("\n") + 1);
}

function piRecords(complete: string): Record<string, unknown>[] {
  return complete
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function toolParts(state: HelmState): readonly HelmToolPart[] {
  return state.messages
    .flatMap((message) => ("parts" in message ? message.parts : []))
    .filter((part): part is HelmToolPart => part.kind === "tool");
}

/**
 * A loopback relay in front of one scripted Responses server at a time. Pi reads its base URL once
 * per launch, and a scripted server covers one prompt, so a conversation of several prompts points
 * Pi here and swaps the server behind it per prompt.
 */
async function startResponsesRelay() {
  let target: URL | undefined;
  const relay = createServer((request, response) => {
    if (target === undefined) {
      response.writeHead(503).end();
      return;
    }
    const upstream = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        path: request.url,
        method: request.method,
        // One upstream connection per request, so a closed server has none left open.
        headers: { ...request.headers, connection: "close" },
        agent: false,
      },
      (reply) => {
        response.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(response);
      },
    );
    upstream.on("error", () => response.destroy());
    request.pipe(upstream);
  });
  relay.listen(0, "127.0.0.1");
  await new Promise((resolve) => relay.once("listening", resolve));
  const address = relay.address();
  if (address === null || typeof address === "string") throw new Error("relay did not bind TCP");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    point(server: ScriptedPiResponsesServer) {
      target = new URL(server.baseUrl);
    },
    async close() {
      relay.closeAllConnections();
      await new Promise((resolve) => relay.close(resolve));
    },
  };
}

type Json = Record<string, any>;

const DATA_TOOLS = [
  "data_find",
  "data_count",
  "data_distinct",
  "data_aggregate",
  "data_create",
  "data_update",
  "data_remove",
  "data_schema",
] as const;

const DATA_SCHEMA = `import { collection } from "karst/db";
export const Customers = collection("customers", {
  name: { type: "text", required: true },
}, { title: "name" });
export const Orders = collection("orders", {
  customer: { type: "relationship", collection: "customers", required: true },
  description: { type: "text", required: true },
  status: { type: "enum", values: ["open", "paid"], required: true, default: "open" },
  createdAt: { type: "date", required: true },
});
`;

/** A text cell past the 1,024-byte listing cap. */
const LONG_NOTES = `Care notes: ${"Hand wash only, dry flat, keep away from the oven. ".repeat(60)}`;

describe("native assistant over the pinned Pi in RPC mode", () => {
  // Both profiles share one project service: Pi reads its presentation profile from the
  // launch environment, and the scripted model's base URL from models.json, on each launch.
  const shared: (() => Promise<void>)[] = [];
  const ambientEnv: Record<string, string | undefined> = { ...process.env };
  let provider: Awaited<ReturnType<typeof createScriptedPiResponsesProvider>>;
  let found: Awaited<ReturnType<typeof validateProjectRoot>>;
  let service: RunningNodeProjectService;
  let appSource: string;
  let stdout: Buffer[] = [];
  /** Which RPC loop the next launch runs: Karst's copy in the Pi Worker, or Pi's own CLI. */
  let piLoop: "worker" | "pi-cli" = "worker";
  /** Called with each launched Pi. */
  let onPiSpawn: ((child: ChildProcessWithoutNullStreams) => void) | undefined;

  beforeAll(async () => {
    const parent = await mkdtemp(join(tmpdir(), "karst-helm-real-pi-"));
    shared.push(() => rm(parent, { recursive: true, force: true }));
    const root = join(parent, "hello-app");
    await materializeTemplate(
      root,
      embeddedTemplate(
        "hello-app",
        `0.0.0-dev.g${"0".repeat(40)}`,
        "npm",
        "11.18.0",
        "http://127.0.0.1:1/",
        [],
        true,
        "empty",
      ),
    );
    appSource = await readFile(join(root, "src/app.tsx"), "utf8");
    // The base URL is rewritten per case, before that case's Pi launches.
    provider = await createScriptedPiResponsesProvider({ baseUrl: "http://127.0.0.1:1/v1" });
    shared.push(() => rm(provider.root, { recursive: true, force: true }));
    Object.assign(ambientEnv, provider.environmentOverlay);
    found = await validateProjectRoot(root, nodeProjectRootFileSystem);
    await installTestReleasePackages(root);
    const installed = await installTestDependencies(root);
    service = await startNodeProjectService(
      found,
      { browserPort: await reserveLoopbackPort() },
      {
        projectDependencies: installed,
        installedRuntimePackageRoot: TEST_RUNTIME_PACKAGE_ROOT,
        serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
        pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
        localProcessReadinessTimeoutMs:
          TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
        helmLaunch: {
          // The same source-tree entries `startDev` uses for a checkout `karst start`.
          ...sourceTreeHelmLaunch(),
          responseTimeoutMs: 240_000,
          ambientEnv,
          spawn: (command, env) => {
            // The production launch (a session of the Pi Worker) plus the test-only notify probe,
            // or, for a case that sets `piLoop`, Pi's own CLI on the same argv and its RPC loop.
            const child =
              piLoop === "pi-cli"
                ? spawn(
                    process.execPath,
                    ["--import", import.meta.resolve("tsx"), PI_CLI, ...command.argv],
                    { cwd: command.cwd, env, stdio: ["pipe", "pipe", "pipe"] },
                  )
                : nodePiWorkerSpawn(
                    {
                      ...command,
                      piRpcSession: { ...command.piRpcSession!, extensionPaths: [NOTIFY_PROBE] },
                    },
                    env,
                  );
            // Each Pi writes into the case that launched it.
            const sink = stdout;
            child.stdout.on("data", (chunk: Buffer) => sink.push(chunk));
            onPiSpawn?.(child);
            return child;
          },
        },
      },
    );
    shared.push(() => service.close());
    await until(
      "served bootstrap",
      async () => {
        const status = await service.status();
        return status.promotion.kind === "served" && status.application.kind === "active"
          ? status
          : undefined;
      },
      240_000,
    );
    // The panel reuses the terminal's remembered selection: here the scripted model.
    await writeFile(
      join(found.karstDirectory, "state", "agent-provider.json"),
      `${JSON.stringify({ format: 1, harness: "pi", model: SCRIPTED_PI_RESPONSES_MODEL_REF, reasoning: "low" })}\n`,
      { mode: 0o600 },
    );
  }, 600_000);

  afterAll(async () => {
    for (const cleanup of shared.splice(0).reverse()) await cleanup().catch(() => undefined);
  });

  it.each(["direct", "codemode"] as const)(
    "relays %s tools through RPC/SSE with truthful reconnect and Stop",
    async (profile) => {
      let roster: readonly string[] = [];
      let releaseSecondTurn!: () => void;
      const secondTurn = new Promise<void>((resolve) => {
        releaseSecondTurn = resolve;
      });
      cleanups.push(async () => releaseSecondTurn());
      const server = await startScriptedPiResponsesServer({
        model: SCRIPTED_PI_RESPONSES_MODEL,
        userPrompt: PROMPT,
        // Read once Pi is up: the attached roster is whatever the created configuration serves.
        get expectedToolNames() {
          return roster;
        },
        finalAssistantText: FINAL_TEXT,
        turns:
          profile === "direct"
            ? [
                {
                  call: {
                    id: "fc_source_read",
                    callId: "call_source_read",
                    name: "source_read",
                    arguments: {
                      target: { kind: "project" },
                      selections: [{ path: "src/app.tsx" }],
                    },
                  },
                  // The model reads the outcome as JSON without the envelope or rows, then the
                  // row as numbered lines.
                  expectResult: (read, text) => {
                    expect(read).toEqual({
                      revision: 1,
                      target: { kind: "project" },
                      outcome: "read",
                      diagnostics: [],
                      nextCursor: null,
                    });
                    const lines = appSource.replace(/\n$/u, "").split("\n");
                    expect(text).toBe(
                      [
                        `src/app.tsx  ${lines.length} lines, showing 1-${lines.length}`,
                        ...lines.map((line, index) => `${index + 1}\t${line}`),
                      ].join("\n"),
                    );
                  },
                },
              ]
            : [
                {
                  call: {
                    id: "fc_composed",
                    callId: "call_composed",
                    name: "codemode",
                    arguments: {
                      code: `
          const reads = await Promise.allSettled([
            tools.source_read({ target: { kind: "project" }, selections: [{ path: "src/app.tsx" }] }),
            tools.source_read({ target: { kind: "project" }, selections: [] })
          ]);
          text({ statuses: reads.map(read => read.status),
            text: reads[0].status === "fulfilled" ? reads[0].value.rows[0].text : null,
            refused: reads[1].status === "fulfilled" ? reads[1].value : null });
        `,
                    },
                  },
                  textResult: true,
                  expectResult: (result) => {
                    // An argument refusal (KST_SOURCE_REQUEST_INVALID) is a non-error result, so its call fulfills.
                    expect(result.text).toContain('"statuses":["fulfilled","fulfilled"]');
                    expect(result.text).toContain('"refused":{"revision":1,"outcome":"refused"');
                    expect(result.text).toContain('"code":"KST_SOURCE_REQUEST_INVALID"');
                    expect(result.text).toContain(JSON.stringify(appSource));
                  },
                  afterResult: () => secondTurn,
                },
                {
                  call: {
                    id: "fc_stop",
                    callId: "call_stop",
                    name: "codemode",
                    arguments: {
                      code: `
          await tools.source_read({ target: { kind: "project" }, selections: [{ path: "src/app.tsx" }] });
          while (true) {}
        `,
                    },
                  },
                  textResult: true,
                  expectResult: () => {
                    throw new Error("Stopped script must not continue to a provider retry");
                  },
                },
              ],
      });
      cleanups.push(async () => {
        releaseSecondTurn();
        await server.close();
      });
      // This case's Pi talks to this case's scripted server.
      const modelsPath = join(provider.agentDir, "models.json");
      const models = JSON.parse(await readFile(modelsPath, "utf8")) as {
        providers: Record<string, { baseUrl: string }>;
      };
      for (const entry of Object.values(models.providers)) entry.baseUrl = server.baseUrl;
      await writeFile(modelsPath, `${JSON.stringify(models, null, 2)}\n`);
      ambientEnv.KARST_PI_PRESENTATION_PROFILE = profile;
      stdout = [];

      const earlierLaunches = new Set(
        await readdir(join(found.karstDirectory, "tmp", "agent")).catch(() => []),
      );
      const browser = await browserClient(service.browserUrl);
      const conversationId = await browser.create();
      expect(conversationId).toEqual(expect.any(String));
      // Creating a conversation writes its row without starting Pi; `start` launches it.
      expect(await browser.command({ type: "start" })).toMatchObject({
        id: "c2",
        ok: true,
        command: "start",
      });
      // The session's Pi materializes into its own launch directory under `.karst/tmp/agent`.
      const agentDirectory = join(found.karstDirectory, "tmp", "agent");
      const launches = (await readdir(agentDirectory, { withFileTypes: true })).filter(
        (entry) => entry.isDirectory() && !earlierLaunches.has(entry.name),
      );
      expect(launches).toHaveLength(1);
      const bridge = JSON.parse(
        await readFile(join(agentDirectory, launches[0]!.name, "pi-mcp-bridge.json"), "utf8"),
      ) as {
        readonly agentClientPath?: string;
        readonly server?: unknown;
        readonly expectedTools: readonly { readonly name: string }[];
        readonly planTool?: boolean;
        readonly sourceRecoveryRecordPath: string;
      };
      // Karst's extension runs the agent MCP proxy in the Pi Worker, from this launch's descriptor.
      const descriptor = join(agentDirectory, launches[0]!.name, "mcp-client.json");
      expect(bridge.agentClientPath).toBe(descriptor);
      expect(bridge.server).toBeUndefined();
      // Source-mutation recovery stays per project, in the shared parent.
      expect(bridge.sourceRecoveryRecordPath).toBe(
        join(agentDirectory, "source-mutation-recovery.json"),
      );
      // A Helm chat has the project role, so its launch registers `update_plan`.
      expect(bridge.planTool).toBe(true);
      roster = bridgeToolNames(bridge);
      if (profile === "codemode") roster = [...roster, "codemode"];
      expect(roster).toContain("source_read");

      await until(
        "conversation context ready",
        async () => {
          const current = await browser.state();
          return current.contextReady && current.contextToken !== null ? true : undefined;
        },
        30_000,
      );
      // The live conversation is connected to agent.sock, and no proxy process names its descriptor.
      expect(await processesNaming(descriptor)).toEqual([]);

      // The terminal gets its own attachment while the browser's Pi conversation remains live.
      const terminal = await attachAgentControl(found, nodeDuplexChannel);
      try {
        expect(await browser.command({ type: "prompt", message: PROMPT })).toMatchObject({
          id: "c3",
          ok: true,
          command: "prompt",
        });
        if (profile === "codemode") {
          const completed = await until(
            "completed nested parent",
            async () => {
              const state = await browser.state();
              return toolParts(state).find((part) => part.toolName === "codemode")?.status ===
                "completed"
                ? state
                : undefined;
            },
            240_000,
            () => server.failure,
          );
          const parent = toolParts(completed)[0]!;
          expect(parent.toolName).toBe("codemode");
          expect(parent.nestedCalls).toHaveLength(2);
          // The argument-refused read completes with the refusal as its result.
          expect(parent.nestedCalls?.map((child) => child.status)).toEqual([
            "completed",
            "completed",
          ]);
          expect(JSON.stringify(parent.nestedCalls![1]!.result)).toContain('"outcome":"refused"');
          expect(new Set(parent.nestedCalls?.map((child) => child.toolCallId)).size).toBe(2);
          for (const child of parent.nestedCalls!) {
            expect(child.parentToolCallId).toBe(parent.toolCallId);
            expect(child.toolCallId).not.toBe(parent.toolCallId);
            expect(child.result).toBeDefined();
            expect(child.summaryOnly).toBeUndefined();
          }
          expect(JSON.stringify(parent.result)).toContain("fulfilled");
          await browser.reconnect();
          const reconnected = await browser.state();
          expect(toolParts(reconnected)).toEqual([parent]);
          // Reconnect gets retained child bodies rather than manufacturing them from Pi's summary.
          expect(
            reconnected.notices.filter((notice) => notice.kind === "unknown-pi-event"),
          ).toEqual([]);
          releaseSecondTurn();
          const running = await until(
            "busy parent with completed read",
            async () => {
              const state = await browser.state();
              const second = toolParts(state)[1];
              return second?.status === "running" && second.nestedCalls?.[0]?.status === "completed"
                ? state
                : undefined;
            },
            30_000,
          );
          const busy = toolParts(running)[1]!;
          expect(busy.nestedCalls).toHaveLength(1);
          expect(busy.nestedCalls?.[0]?.parentToolCallId).toBe(busy.toolCallId);
          expect(await browser.command({ type: "stop" })).toMatchObject({
            ok: true,
            command: "stop",
          });
          const stopped = await until(
            "stopped native Pi",
            async () => {
              const state = await browser.state();
              return state.connection === "ended" ? state : undefined;
            },
            30_000,
          );
          expect(toolParts(stopped)[0]).toEqual(parent);
          expect(toolParts(stopped)[1]).toMatchObject({
            toolCallId: busy.toolCallId,
            status: "error",
            interruption: "session-ended",
          });
          expect(toolParts(stopped)[1]?.nestedCalls).toEqual(busy.nestedCalls);
          await browser.reconnect();
          expect(toolParts(await browser.state())).toEqual(toolParts(stopped));
          expect(server.failure).toBeUndefined();
          expect(server.calls).toHaveLength(1);
          const lines = piRecords(completePiStdout(stdout));
          const children = lines.filter(
            (line) => line.type === "tool_execution_start" && line.parentToolCallId !== undefined,
          );
          expect(children).toHaveLength(3);
          expect(new Set(children.map((child) => child.toolCallId)).size).toBe(3);
          expect(children.map((child) => child.parentToolCallId)).toEqual([
            parent.toolCallId,
            parent.toolCallId,
            busy.toolCallId,
          ]);
          await until(
            "SSE child execution records",
            () =>
              browser.records.filter(
                (record) =>
                  record.kind === "event" &&
                  record.event.type === "tool_execution_start" &&
                  record.event.parentToolCallId !== undefined,
              ).length === 3
                ? true
                : undefined,
            30_000,
          );
          await until(
            "SSE child completion records",
            () => {
              const endedIds = new Set(
                browser.records
                  .filter(
                    (record) =>
                      record.kind === "event" &&
                      record.event.type === "tool_execution_end" &&
                      record.event.parentToolCallId !== undefined,
                  )
                  .map((record) =>
                    record.kind === "event" && record.event.type === "tool_execution_end"
                      ? record.event.toolCallId
                      : undefined,
                  ),
              );
              return children.every(
                (child) => typeof child.toolCallId === "string" && endedIds.has(child.toolCallId),
              )
                ? true
                : undefined;
            },
            30_000,
          );
          const childEnds = browser.records
            .filter(
              (record) =>
                record.kind === "event" &&
                record.event.type === "tool_execution_end" &&
                record.event.parentToolCallId !== undefined,
            )
            .map((record) =>
              record.kind === "event" && record.event.type === "tool_execution_end"
                ? record.event
                : undefined,
            )
            .filter((event) => event !== undefined);
          const childEndById = new Map(childEnds.map((event) => [event.toolCallId, event]));
          expect(childEndById.size).toBe(3);
          for (const child of [...parent.nestedCalls!, ...busy.nestedCalls!]) {
            const end = childEndById.get(child.toolCallId);
            expect(end).toBeDefined();
            expect(end).toMatchObject({
              parentToolCallId: child.parentToolCallId,
              isError: child.status === "error",
            });
          }
          expect(toolParts(stopped).map((part) => part.toolName)).toEqual(["codemode", "codemode"]);
          expect(stopped.session?.id).toBe(conversationId);
          return;
        }
        const settled = await until(
          "settled run",
          async () => {
            const state = await browser.state();
            const last = state.messages.filter((message) => message.role !== "custom").at(-1);
            return state.connection === "idle" &&
              last?.role === "assistant" &&
              JSON.stringify(last).includes(FINAL_TEXT)
              ? state
              : undefined;
          },
          240_000,
          () => server.failure,
        );
        server.assertComplete();
        // The run's Karst tool calls went through the in-process proxy: still no proxy process.
        expect(await processesNaming(descriptor)).toEqual([]);
        // The extension appends the run's end record before Pi reports the settle.
        const answer = settled.messages.filter((message) => message.role === "assistant").at(-1)!;
        expect(settled.messages.at(-1)).toMatchObject({
          role: "custom",
          customType: "karst-turn-end",
          display: false,
          details: { v: 2 },
        });
        const end = settled.messages.at(-1);
        // The run's last reply is named by its timestamp, with an end after its start.
        const run = ownHelmTurnEndDetailsV2(end?.role === "custom" ? end.details : undefined);
        const last = run.ends.at(-1)!;
        expect(last.reply).toBe(answer.timestamp);
        expect(last.endedAt).toBeGreaterThanOrEqual(answer.timestamp);
        expect(run.runStartedAt).toBeLessThanOrEqual(answer.timestamp);

        const raw = completePiStdout(stdout);
        const lines = piRecords(raw);
        // notify is fire-and-forget under RPC and reaches the panel as a notice.
        expect(lines).toContainEqual(
          expect.objectContaining({
            type: "extension_ui_request",
            method: "notify",
            message: "notify probe saw source_read",
          }),
        );
        expect(settled.notices).toContainEqual({
          kind: "notify",
          level: "info",
          message: "notify probe saw source_read",
        });
        // Tool-result details arrive under RPC, on the execution end and the toolResult message.
        const executionEnd = lines.find((line) => line.type === "tool_execution_end") as
          | { readonly result?: { readonly details?: unknown } }
          | undefined;
        expect(executionEnd?.result?.details).toBeDefined();
        const tool = settled.messages
          .flatMap((message) => ("parts" in message ? message.parts : []))
          .find((part) => part.kind === "tool");
        expect(tool).toMatchObject({ toolName: "source_read", status: "completed" });
        expect(
          (tool as { readonly result?: { readonly details?: unknown } }).result?.details,
        ).toBeDefined();
        expect(
          settled.notices.filter((notice) => notice.kind === "unknown-pi-event"),
        ).toStrictEqual([]);
        await until(
          "agent_settled event",
          () =>
            browser.records.some(
              (record) => record.kind === "event" && record.event.type === "agent_settled",
            )
              ? true
              : undefined,
          30_000,
        );

        // Pi's own count after the turn, in the scripted model's window, compacting at Pi's default
        // reserve (the agent directory has no settings.json).
        const usage = await until(
          "context usage",
          async () => (await browser.state()).contextUsage ?? undefined,
          30_000,
        );
        expect(usage).toMatchObject({ contextWindow: 128_000, autoCompactAt: 128_000 - 16_384 });
        expect(usage.tokens).toBeGreaterThan(0);

        if (RECORD) {
          await mkdir(dirname(FIXTURE), { recursive: true });
          await writeFile(FIXTURE, raw);
        }

        expect(settled.session?.id).toBe(conversationId);
        expect(settled.attachment).toBe("browser");
      } finally {
        await detachAgentControl(found, nodeDuplexChannel, terminal.attachment);
      }
      expect((await browser.state()).attachment).toBe("browser");
    },
    600_000,
  );

  // The data tools over the Pi bridge, and the person's answers to their holds from Helm. One chat
  // creates the rows; a second chat's prompts change them: a held `data_remove` or `data_update`
  // keeps its call open on a row-hold question; the person confirms through the Helm command route,
  // declines on the card or types a message, the call returns that outcome and the turn goes on to
  // settle. A change to a row the second chat created itself writes at once, asking no one.
  it("relays the data tools through RPC and confirms their row holds from Helm", async () => {
    let roster: readonly string[] = [];
    const relay = await startResponsesRelay();
    cleanups.push(() => relay.close());
    const modelsPath = join(provider.agentDir, "models.json");
    const models = JSON.parse(await readFile(modelsPath, "utf8")) as {
      providers: Record<string, { baseUrl: string }>;
    };
    for (const entry of Object.values(models.providers)) entry.baseUrl = relay.baseUrl;
    await writeFile(modelsPath, `${JSON.stringify(models, null, 2)}\n`);
    ambientEnv.KARST_PI_PRESENTATION_PROFILE = "direct";
    stdout = [];

    const earlierLaunches = new Set(
      await readdir(join(found.karstDirectory, "tmp", "agent")).catch(() => []),
    );
    const browser = await browserClient(service.browserUrl);
    /** A new chat, started and ready for a prompt. */
    const startChat = async () => {
      await browser.create();
      expect(await browser.command({ type: "start" })).toMatchObject({
        ok: true,
        command: "start",
      });
      await until(
        "conversation context ready",
        async () => {
          const current = await browser.state();
          return current.contextReady && current.contextToken !== null ? true : undefined;
        },
        30_000,
      );
    };
    await startChat();
    const agentDirectory = join(found.karstDirectory, "tmp", "agent");
    const launches = (await readdir(agentDirectory, { withFileTypes: true })).filter(
      (entry) => entry.isDirectory() && !earlierLaunches.has(entry.name),
    );
    expect(launches).toHaveLength(1);
    const bridge = JSON.parse(
      await readFile(join(agentDirectory, launches[0]!.name, "pi-mcp-bridge.json"), "utf8"),
    ) as {
      readonly expectedTools: readonly { readonly name: string }[];
      readonly planTool?: boolean;
    };
    roster = bridgeToolNames(bridge);
    expect(roster).toEqual(expect.arrayContaining([...DATA_TOOLS]));

    let invocations = 0;
    /** One scripted call; `args` is read when the server sends it, after earlier results. */
    const turn = (
      name: string,
      args: () => Json,
      expectResult: (body: Json, text: string) => void,
      afterResult?: () => Promise<void>,
    ): ScriptedPiResponsesTurn => {
      invocations += 1;
      const n = invocations;
      return {
        call: {
          id: `fc_data_${n}`,
          callId: `call_data_${n}`,
          name,
          get arguments() {
            return args();
          },
        },
        expectResult,
        ...(afterResult === undefined ? {} : { afterResult }),
      };
    };
    let priorCalls = 0;
    let advertised: readonly string[] = [];
    /**
     * One prompt: its own scripted server behind the relay, run until the panel settles. `answer`
     * acts as the person on the prompt's row-hold question while its call waits; `after` then acts
     * on the settled panel, before the next prompt.
     */
    const prompt = async (
      message: string,
      turns: readonly ScriptedPiResponsesTurn[],
      finalText: string,
      person: {
        readonly answer?: (question: HelmRowHoldQuestion) => Promise<void>;
        readonly after?: () => Promise<void>;
      } = {},
    ): Promise<void> => {
      const server = await startScriptedPiResponsesServer({
        model: SCRIPTED_PI_RESPONSES_MODEL,
        userPrompt: message,
        get expectedToolNames() {
          return roster;
        },
        turns,
        finalAssistantText: finalText,
        priorCalls,
      });
      relay.point(server);
      try {
        expect(await browser.command({ type: "prompt", message })).toMatchObject({
          ok: true,
          command: "prompt",
        });
        let settled = false;
        let answering: unknown;
        const { answer } = person;
        const answered =
          answer === undefined
            ? undefined
            : until(
                `row-hold question: ${message}`,
                async () =>
                  (await browser.state()).openQuestions.find(
                    (question): question is HelmRowHoldQuestion => question.kind === "row-hold",
                  ),
                240_000,
                () =>
                  settled ? new Error("the prompt settled before its hold was asked") : undefined,
              )
                .then(answer)
                .catch((error: unknown) => {
                  answering = error;
                });
        await until(
          `settled prompt: ${message}`,
          async () => {
            const state = await browser.state();
            const last = state.messages.filter((message) => message.role !== "custom").at(-1);
            return state.connection === "idle" &&
              last?.role === "assistant" &&
              JSON.stringify(last).includes(finalText)
              ? state
              : undefined;
          },
          240_000,
          () =>
            server.failure ??
            (answering === undefined
              ? undefined
              : new Error("the person's answer failed", { cause: answering })),
        );
        settled = true;
        await answered;
        if (answering !== undefined) throw answering;
        expect((await browser.state()).openQuestions).toEqual([]);
        server.assertComplete();
        if (advertised.length === 0) advertised = server.advertisedTools.map(({ name }) => name);
        priorCalls += turns.length;
        await person.after?.();
      } finally {
        await server.close();
      }
    };
    /** The person's confirmation from the panel, and the reply it must get. */
    const confirm = async (operationId: string, data: Json) => {
      const reply = await browser.command({ type: "confirm_operation", operationId });
      expect(reply, JSON.stringify(reply)).toMatchObject({
        ok: true,
        command: "confirm_operation",
        data,
      });
    };
    /** An order row read through a second SQLite connection while the service runs. */
    const storedOrder = (id: string) => {
      const database = new DatabaseSync(join(found.karstDirectory, "runtime", "sqlite"), {
        readOnly: true,
      });
      try {
        return database.prepare("SELECT description, status FROM orders WHERE id = ?").get(id);
      } finally {
        database.close();
      }
    };
    const savedState = async () => {
      const status = await service.status();
      return {
        session: status.session,
        // The saved files' content; a Helm turn advances the generation with the content unchanged.
        saved: status.saved.kind === "captured" ? status.saved.revision.contentId : null,
        schema: await readFile(join(found.root, "src/schema.ts"), "utf8"),
        app: await readFile(join(found.root, "src/app.tsx"), "utf8"),
      };
    };
    const heldCleanup = async () => (await service.status()).data.cleanup.operation;
    const fetched = (body: Json) => {
      expect(body, JSON.stringify(body)).toMatchObject({ revision: 1, outcome: "fetched" });
      return body;
    };
    /** The hold the open call's question shows; answers its operation id. */
    const held = (question: HelmRowHoldQuestion, scope: "row-remove" | "row-update") => {
      const body = question.hold as unknown as Json;
      expect(body, JSON.stringify(body).slice(0, 2_000)).toMatchObject({
        revision: 1,
        outcome: "confirmation-required",
        operationId: expect.stringMatching(/^dbc1_/u),
        preview: { plan: { scope, collection: expect.any(String) } },
        diagnostics: [],
      });
      return body.operationId as string;
    };
    /** The held call's result: the outcome the person gave its hold `operationId`. */
    const answeredWith = (body: Json, operationId: string | undefined, outcome: Json) =>
      expect(body, JSON.stringify(body).slice(0, 2_000)).toMatchObject({
        revision: 1,
        operationId,
        ...outcome,
      });
    const planOf = (question: HelmRowHoldQuestion): Json =>
      (question.hold as unknown as Json).preview.plan;
    const steer = async (message: string) =>
      expect(await browser.command({ type: "steer", message })).toMatchObject({
        ok: true,
        command: "steer",
        data: { disposition: "handled" },
      });
    const byId = (rows: readonly Json[]) =>
      [...rows].sort((left, right) => (left.id < right.id ? -1 : 1));

    let before: Awaited<ReturnType<typeof savedState>> | undefined;
    const ids: Record<string, string> = {};
    const holds: Record<string, string> = {};
    const order = (description: string, customer: string, status: string, createdAt: string) => ({
      customerId: ids[customer],
      description,
      status,
      createdAt,
    });
    const orders = () => [
      order("Stoneware dinner set", "priya", "open", "2026-11-04"),
      order("Teapot", "elliot", "paid", "2026-10-01T09:30:00+02:00"),
      order("Linen napkins", "priya", "open", "2026-11-01"),
    ];

    // 1-2. Save the collections, describe them, then create and read rows.
    await prompt(
      "Add customers and orders, with two sample customers and their orders.",
      [
        turn(
          "source_edit",
          () => ({ files: [{ kind: "write", path: "src/schema.ts", source: DATA_SCHEMA }] }),
          (body) => expect(body, JSON.stringify(body)).toMatchObject({ status: "saved" }),
          async () => {
            before = await savedState();
          },
        ),
        // The data tools are deferred: the model loads their group before the first call.
        turn(
          "load_tools",
          () => ({ groups: ["data"] }),
          (body) =>
            expect(body, JSON.stringify(body)).toMatchObject({
              outcome: "loaded",
              loaded: expect.arrayContaining([...DATA_TOOLS]),
              alreadyLoaded: [],
            }),
        ),
        turn(
          "data_schema",
          () => ({}),
          (body) =>
            expect(body).toEqual({
              revision: 1,
              outcome: "described",
              collections: [
                { name: "customers", title: "name", fieldCount: 2 },
                { name: "orders", fieldCount: 5 },
              ],
            }),
        ),
        turn(
          "data_schema",
          () => ({ collection: "orders" }),
          (body) => {
            expect(body, JSON.stringify(body)).toMatchObject({
              outcome: "described",
              collection: "orders",
            });
            expect(body.fields).toContainEqual({
              key: "customerId",
              type: "relationship",
              required: true,
              unique: false,
              target: "customers",
              relation: "customer",
            });
            expect(body.fields).toContainEqual({
              key: "createdAt",
              type: "date",
              required: true,
              unique: false,
            });
          },
        ),
        turn(
          "data_count",
          () => ({ collection: "orders" }),
          (body) =>
            expect(body).toEqual({
              revision: 1,
              outcome: "fetched",
              collection: "orders",
              count: 0,
            }),
        ),
        turn(
          "data_create",
          () => ({
            collection: "customers",
            data: [{ name: "Priya Natarajan" }, { name: "Elliot Brand" }],
          }),
          (body) => {
            expect(body, JSON.stringify(body)).toMatchObject({
              revision: 1,
              outcome: "created",
              collection: "customers",
              ids: [expect.any(String), expect.any(String)],
            });
            [ids.priya, ids.elliot] = body.ids;
          },
        ),
        turn(
          "data_create",
          () => ({ collection: "orders", data: orders() }),
          (body) => {
            expect(body, JSON.stringify(body)).toMatchObject({ outcome: "created" });
            expect(body.ids).toHaveLength(3);
            [ids.dinner, ids.teapot, ids.napkins] = body.ids;
          },
        ),
        // A repeat adds the rows again, with new ids.
        turn(
          "data_create",
          () => ({ collection: "orders", data: orders() }),
          (body) => {
            expect(body, JSON.stringify(body)).toMatchObject({ outcome: "created" });
            expect(body.ids).toHaveLength(3);
            [ids.dinner2, ids.teapot2, ids.napkins2] = body.ids;
            expect(new Set(Object.values(ids)).size).toBe(8);
          },
        ),
        // A bad reference refuses the batch, writing nothing.
        turn(
          "data_create",
          () => ({
            collection: "orders",
            data: [
              order("Butter dish", "priya", "open", "2026-11-04"),
              { ...order("Ghost order", "priya", "open", "2026-11-04"), customerId: randomUUID() },
            ],
          }),
          (body) => {
            expect(body, JSON.stringify(body)).toMatchObject({ revision: 1, outcome: "refused" });
            expect(body.diagnostics.map((row: Json) => row.code)).toEqual([
              "KST_REFERENCE_CONSTRAINT_VIOLATED",
            ]);
          },
        ),
        turn(
          "data_find",
          () => ({
            collection: "orders",
            where: {
              and: [
                { customer: { name: { equals: "Priya Natarajan" } } },
                { createdAt: { greater_than_equal: "2026-11-02" } },
              ],
            },
          }),
          (body) =>
            expect(fetched(body)).toEqual({
              revision: 1,
              outcome: "fetched",
              collection: "orders",
              rowCount: 2,
              rows: byId(
                [ids.dinner, ids.dinner2].map((id) => ({
                  id,
                  customerId: ids.priya,
                  description: "Stoneware dinner set",
                  status: "open",
                  createdAt: "2026-11-04T00:00:00.000Z",
                })),
              ),
              nextOffset: null,
              omittedFields: [],
              cutCells: [],
            }),
        ),
        turn(
          "data_distinct",
          () => ({ collection: "orders", field: "status" }),
          (body) => expect(fetched(body).values).toEqual(["open", "paid"]),
        ),
        // Six orders: the repeat doubled them, and the refused batch added none.
        turn(
          "data_aggregate",
          () => ({
            collection: "orders",
            groupBy: ["status"],
            measures: { orders: { count: true }, latest: { max: "createdAt" } },
          }),
          (body) =>
            expect(fetched(body).rows).toEqual([
              { status: "open", orders: 4, latest: "2026-11-04T00:00:00.000Z" },
              { status: "paid", orders: 2, latest: "2026-10-01T07:30:00.000Z" },
            ]),
        ),
      ],
      "Added two customers and their orders.",
    );

    // The rows so far are the first chat's: in a second chat every change to them asks the person.
    await startChat();
    priorCalls = 0;
    await prompt(
      "Remove the teapot order.",
      [
        turn(
          "load_tools",
          () => ({ groups: ["data"] }),
          (body) =>
            expect(body, JSON.stringify(body)).toMatchObject({
              outcome: "loaded",
              loaded: expect.arrayContaining([...DATA_TOOLS]),
            }),
        ),
        // 3. A remove the person declines by typing a message while the call waits.
        turn(
          "data_remove",
          () => ({ collection: "orders", where: { id: { in: [ids.teapot] } } }),
          (body) =>
            answeredWith(body, holds.teapot, {
              outcome: "declined",
              reply: "Keep the teapot order.",
              diagnostics: [],
            }),
        ),
      ],
      "Kept the teapot order.",
      {
        async answer(question) {
          holds.teapot = held(question, "row-remove");
          expect(planOf(question).rows).toEqual([
            expect.objectContaining({
              id: ids.teapot,
              cells: expect.objectContaining({ description: "Teapot", status: "paid" }),
            }),
          ]);
          expect(await heldCleanup()).toMatchObject({
            outcome: "confirmation-required",
            operationId: holds.teapot,
          });
          await steer("Keep the teapot order.");
        },
        async after() {
          expect(storedOrder(ids.teapot!)).toEqual({ description: "Teapot", status: "paid" });
          expect(await heldCleanup()).toMatchObject({
            outcome: "declined",
            operationId: holds.teapot,
          });
          // No consent lands after the decline.
          await confirm(holds.teapot!, { status: "refused" });
          expect(storedOrder(ids.teapot!)).toEqual({ description: "Teapot", status: "paid" });
        },
      },
    );

    await prompt(
      "Remove Elliot's other teapot order.",
      [
        turn(
          "data_find",
          () => ({ collection: "orders", where: { id: { equals: ids.teapot } } }),
          (body) =>
            expect(fetched(body)).toMatchObject({
              rowCount: 1,
              rows: [
                {
                  id: ids.teapot,
                  customerId: ids.elliot,
                  description: "Teapot",
                  status: "paid",
                  createdAt: "2026-10-01T07:30:00.000Z",
                },
              ],
            }),
        ),
        // 4. A remove by `where` the person confirms on the card while the call waits.
        turn(
          "data_remove",
          () => ({
            collection: "orders",
            where: {
              and: [
                { customer: { name: { equals: "Elliot Brand" } } },
                { id: { not_equals: ids.teapot } },
              ],
            },
          }),
          (body) => answeredWith(body, holds.teapot2, { outcome: "completed", diagnostics: [] }),
        ),
      ],
      "Removed the second teapot order.",
      {
        async answer(question) {
          holds.teapot2 = held(question, "row-remove");
          expect(holds.teapot2).not.toBe(holds.teapot);
          expect(planOf(question).rows.map((row: Json) => row.id)).toEqual([ids.teapot2]);
          // The replaced hold's id changes nothing; the held one removes exactly its row.
          await confirm(holds.teapot!, { status: "unavailable", diagnostics: [] });
          expect(storedOrder(ids.teapot2!)).toBeDefined();
          await confirm(holds.teapot2, { status: "saved", diagnostics: [] });
        },
        async after() {
          expect(storedOrder(ids.teapot2!)).toBeUndefined();
          expect(storedOrder(ids.teapot!)).toEqual({ description: "Teapot", status: "paid" });
        },
      },
    );

    await prompt(
      "Now remove Elliot Brand.",
      [
        turn(
          "data_find",
          () => ({ collection: "orders", select: { id: true } }),
          (body) => {
            expect(fetched(body).rowCount).toBe(5);
            expect(body.rows).toEqual(
              byId(
                [ids.dinner, ids.teapot, ids.napkins, ids.dinner2, ids.napkins2].map((id) => ({
                  id,
                })),
              ),
            );
          },
        ),
        // A referenced customer cannot be deleted: the confirmation refuses and removes nothing.
        turn(
          "data_remove",
          () => ({ collection: "customers", where: { name: { equals: "Elliot Brand" } } }),
          (body) =>
            answeredWith(body, holds.elliot, {
              outcome: "not-eligible",
              diagnostics: [expect.objectContaining({ code: "KST_DATA_CHANGE_REFUSED" })],
            }),
        ),
      ],
      "Elliot Brand still has orders, so he stays.",
      {
        async answer(question) {
          holds.elliot = held(question, "row-remove");
          expect(planOf(question).rows.map((row: Json) => row.id)).toEqual([ids.elliot]);
          await confirm(holds.elliot, {
            status: "refused",
            diagnostics: [{ code: "KST_DATA_CHANGE_REFUSED" }],
          });
        },
        async after() {
          expect(await heldCleanup()).toMatchObject({
            outcome: "not-eligible",
            operationId: holds.elliot,
          });
        },
      },
    );

    // 5. Long values: cut in a listing, whole on request, and two updates.
    await prompt(
      "Keep Elliot. Add an order with Priya's full care notes, then revise them.",
      [
        turn(
          "data_find",
          () => ({ collection: "customers", where: { id: { equals: ids.elliot } } }),
          (body) =>
            expect(fetched(body)).toMatchObject({
              rowCount: 1,
              rows: [{ id: ids.elliot, name: "Elliot Brand" }],
            }),
        ),
        turn(
          "data_create",
          () => ({
            collection: "orders",
            data: [order(LONG_NOTES, "priya", "open", "2026-11-05T08:00:00Z")],
          }),
          (body) => {
            expect(body, JSON.stringify(body)).toMatchObject({ outcome: "created" });
            [ids.notes] = body.ids;
          },
        ),
        turn(
          "data_find",
          () => ({ collection: "orders", where: { id: { equals: ids.notes } } }),
          (body) => {
            const [row] = fetched(body).rows as Json[];
            expect(row!.description.length).toBeLessThan(LONG_NOTES.length);
            expect(LONG_NOTES.startsWith(row!.description)).toBe(true);
            expect(body.cutCells).toEqual([
              { path: "rows.0", field: "description", bytes: LONG_NOTES.length },
            ]);
          },
        ),
        turn(
          "data_find",
          () => ({ collection: "orders", where: { id: { equals: ids.notes } }, wholeCells: true }),
          (body) =>
            expect(fetched(body)).toMatchObject({
              rows: [{ id: ids.notes, description: LONG_NOTES }],
              cutCells: [],
            }),
        ),
        // This chat created the notes order: its update writes at once, asking no one.
        turn(
          "data_update",
          () => ({
            collection: "orders",
            where: { id: { in: [ids.notes] } },
            data: { description: `${LONG_NOTES}Revised.` },
          }),
          (body) =>
            expect(body, JSON.stringify(body).slice(0, 2_000)).toMatchObject({
              revision: 1,
              outcome: "completed",
              operationId: expect.stringMatching(/^dbc1_/u),
              preview: {
                dataLossWarning: "Changes only rows this chat created.",
                plan: { scope: "row-update", rows: [{ id: ids.notes }] },
              },
              diagnostics: [],
            }),
        ),
        // An update of the first chat's row, which the person declines on the card.
        turn(
          "data_update",
          () => ({
            collection: "orders",
            where: { id: { in: [ids.napkins] } },
            data: { description: "Linen napkins, set of six" },
          }),
          (body) => answeredWith(body, holds.napkins, { outcome: "declined", diagnostics: [] }),
        ),
      ],
      "Revised the care notes; you declined renaming the napkins.",
      {
        async answer(question) {
          holds.napkins = held(question, "row-update");
          expect(planOf(question)).toMatchObject({
            after: { description: "Linen napkins, set of six" },
            rows: [{ id: ids.napkins, before: { description: "Linen napkins" } }],
          });
          expect(await browser.cancelQuestion(question.questionId)).toEqual({ ok: true });
        },
      },
    );

    await prompt(
      "Leave the napkins as they are, and mark the first dinner set paid.",
      [
        turn(
          "data_find",
          () => ({ collection: "orders", where: { id: { equals: ids.napkins } } }),
          (body) => expect(fetched(body).rows).toMatchObject([{ description: "Linen napkins" }]),
        ),
        turn(
          "data_update",
          () => ({
            collection: "orders",
            where: {
              and: [
                { description: { equals: "Stoneware dinner set" } },
                { id: { not_equals: ids.dinner2 } },
              ],
            },
            data: { status: "paid" },
          }),
          (body) => answeredWith(body, holds.dinner, { outcome: "completed", diagnostics: [] }),
        ),
        turn(
          "data_find",
          () => ({
            collection: "orders",
            where: { id: { in: [ids.dinner, ids.dinner2, ids.notes] } },
            wholeCells: true,
          }),
          (body) =>
            expect(fetched(body).rows).toEqual(
              byId([
                {
                  ...order("Stoneware dinner set", "priya", "paid", "2026-11-04T00:00:00.000Z"),
                  id: ids.dinner,
                },
                {
                  ...order("Stoneware dinner set", "priya", "open", "2026-11-04T00:00:00.000Z"),
                  id: ids.dinner2,
                },
                {
                  ...order(`${LONG_NOTES}Revised.`, "priya", "open", "2026-11-05T08:00:00.000Z"),
                  id: ids.notes,
                },
              ]),
            ),
        ),
      ],
      "The first dinner set is paid.",
      {
        async answer(question) {
          holds.dinner = held(question, "row-update");
          expect(planOf(question)).toMatchObject({
            after: { status: "paid" },
            rows: [{ id: ids.dinner, before: { status: "open" } }],
          });
          await confirm(holds.napkins!, { status: "unavailable" });
          await confirm(holds.dinner, { status: "saved", diagnostics: [] });
        },
      },
    );

    expect(advertised).toEqual(expect.arrayContaining([...DATA_TOOLS]));
    // Rows changed; the accepted head and the saved source did not.
    expect(before).toBeDefined();
    expect(await savedState()).toEqual(before);
  }, 900_000);

  it("starts a plan continuation on Pi; a typed answer and a steer join it, and the chain ends", async () => {
    const relay = await startResponsesRelay();
    cleanups.push(() => relay.close());
    const modelsPath = join(provider.agentDir, "models.json");
    const models = JSON.parse(await readFile(modelsPath, "utf8")) as {
      providers: Record<string, { baseUrl: string }>;
    };
    for (const entry of Object.values(models.providers)) entry.baseUrl = relay.baseUrl;
    await writeFile(modelsPath, `${JSON.stringify(models, null, 2)}\n`);
    ambientEnv.KARST_PI_PRESENTATION_PROFILE = "direct";
    stdout = [];
    const browser = await browserClient(service.browserUrl);
    await browser.create();
    expect(await browser.command({ type: "start" })).toMatchObject({ ok: true, command: "start" });
    await until(
      "conversation context ready",
      async () => {
        const current = await browser.state();
        return current.contextReady && current.contextToken !== null ? true : undefined;
      },
      30_000,
    );

    const plan = (footer: "in_progress" | "completed", style: "pending" | "completed") => ({
      call: {
        id: `fc_plan_${footer}`,
        callId: `call_plan_${footer}`,
        name: "update_plan",
        arguments: {
          title: "Footer",
          todos: [
            { content: "Add the footer", status: footer },
            { content: "Style the footer", status: style },
          ],
        },
      },
      textResult: true,
      expectResult: (body: Json) =>
        expect(body.text).toBe(`Plan updated: ${footer === "completed" ? "2" : "0"} of 2 done.`),
    });
    const answer = "Every other Monday";
    const asked = {
      call: {
        id: "fc_continuation_question",
        callId: "call_continuation_question",
        name: "ask_questions",
        arguments: {
          questions: [
            {
              question: "How often should the stories refresh?",
              options: [{ label: "Daily" }, { label: "Weekly", recommended: true }],
              allow_custom: false,
            },
          ],
        },
      },
      expectResult: (body: Json) =>
        expect(body, JSON.stringify(body)).toEqual({ status: "replied", text: answer }),
    };
    const steer = "Keep the footer short.";
    const read: ScriptedPiResponsesTurn = {
      call: {
        id: "fc_continuation_read",
        callId: "call_continuation_read",
        name: "source_read",
        arguments: { target: { kind: "project" }, selections: [{ path: "src/app.tsx" }] },
      },
      expectResult: (body) => expect(body, JSON.stringify(body)).toMatchObject({ outcome: "read" }),
      steer,
    };
    let reading = false;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    cleanups.push(async () => release());
    // The continuation's request holds Karst's message as the user's text, after the person's turn.
    const continuation = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_MODEL,
      userPrompt: "Automatic continuation; the person did not write this message.",
      get expectedToolNames() {
        return launchBridgeRoster(found.karstDirectory);
      },
      turns: [asked, read, plan("completed", "completed")],
      finalAssistantText: "Added a short footer.",
      priorCalls: 1,
      async beforeArgumentsEnd(call) {
        if (call.callId !== read.call.callId) return;
        reading = true;
        await held;
      },
    });
    cleanups.push(() => continuation.close());
    // The person's turn leaves both steps open; Pi asks for the continuation once it settled.
    const person = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_MODEL,
      userPrompt: "Add a footer.",
      get expectedToolNames() {
        return launchBridgeRoster(found.karstDirectory);
      },
      turns: [plan("in_progress", "pending")],
      finalAssistantText: "Planned the footer.",
      beforeFinal: async () => relay.point(continuation),
    });
    cleanups.push(() => person.close());
    relay.point(person);
    const failure = () => person.failure ?? continuation.failure;

    expect(await browser.command({ type: "prompt", message: "Add a footer." })).toMatchObject({
      ok: true,
      command: "prompt",
    });
    // The continuation's question: the person's typed answer replies to it and steers nothing.
    await until(
      "the continuation's question",
      async () => ((await browser.state()).openQuestions.length === 1 ? true : undefined),
      240_000,
      failure,
    );
    expect(await browser.command({ type: "steer", message: answer })).toMatchObject({
      ok: true,
      data: { disposition: "handled" },
    });
    // A steer while the continuation's call runs joins the continuation.
    await until(
      "the continuation's read held",
      () => (reading ? true : undefined),
      240_000,
      failure,
    );
    expect(await browser.command({ type: "steer", message: steer })).toMatchObject({
      ok: true,
      command: "steer",
    });
    release();
    const settled = await until(
      "settled continuation",
      async () => {
        const state = await browser.state();
        const last = state.messages.filter((message) => message.role !== "custom").at(-1);
        return state.connection === "idle" &&
          last?.role === "assistant" &&
          JSON.stringify(last).includes("Added a short footer.")
          ? state
          : undefined;
      },
      240_000,
      failure,
    );
    const continuations = settled.messages.flatMap((message) =>
      message.role === "custom" && message.customType === HELM_CONTINUATION_CUSTOM_TYPE
        ? [(message as unknown as { readonly details: Json }).details]
        : [],
    );
    expect(continuations).toMatchObject([{ kind: "plan", count: 1 }]);
    person.assertComplete();
    continuation.assertComplete();
    // Nothing further runs: a second continuation would reach the provider within ~100 ms of the
    // settle, as an extra request the completed server records as a failure.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(failure()).toBeUndefined();
  }, 900_000);

  // ---------------------------------------------------------------------------------------------
  // Images and the 32 MiB line (plan helm-attachments, ruling 10). Each case runs on Karst's copy
  // of the RPC loop and on Pi's own: the copy writes image `data` as "" in the bulk replies and in
  // `agent_end`; Pi's loop writes the base64, and those lines pass the service's bound.
  // ---------------------------------------------------------------------------------------------

  /** One Pi stdout line: its byte length and its text. */
  interface PiLine {
    readonly bytes: number;
    readonly text: string;
  }

  /** Collects every complete stdout line of each Pi launched from now on, and the latest Pi. */
  function collectPiLines() {
    const lines: PiLine[] = [];
    let latest: ChildProcessWithoutNullStreams | undefined;
    onPiSpawn = (child) => {
      latest = child;
      let parts: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => {
        let start = 0;
        for (let lf = chunk.indexOf(0x0a); lf !== -1; lf = chunk.indexOf(0x0a, start)) {
          parts.push(chunk.subarray(start, lf));
          const line = Buffer.concat(parts);
          parts = [];
          lines.push({ bytes: line.length, text: line.toString("utf8") });
          start = lf + 1;
        }
        if (start < chunk.length) parts.push(chunk.subarray(start));
      });
    };
    cleanups.push(async () => {
      onPiSpawn = undefined;
    });
    return { lines, latest: () => latest };
  }

  /** A line's record kind from its head: `response/<command>` or the event type. */
  function lineKind(line: PiLine): string {
    const head = line.text.slice(0, 256);
    const type = /"type":"([^"]+)"/u.exec(head)?.[1] ?? "?";
    return type === "response" ? `response/${/"command":"([^"]+)"/u.exec(head)?.[1] ?? "?"}` : type;
  }

  /** The image blocks of every `content` array in a record, in serialization order. */
  function imageBlocks(value: unknown, found: Json[] = []): Json[] {
    if (Array.isArray(value)) for (const item of value) imageBlocks(item, found);
    else if (value !== null && typeof value === "object") {
      const record = value as Json;
      if (record.type === "image" && "data" in record) found.push(record);
      else for (const item of Object.values(record)) imageBlocks(item, found);
    }
    return found;
  }

  /** The service's Pi line bound (`HELM_PI_LINE_MAX_BYTES` in `helm-session.ts`). */
  const PI_LINE_MAX_BYTES = 32 * 1024 * 1024;
  /** The records Karst's copy writes without image bytes. */
  const TRIMMED_KINDS = new Set([
    "response/get_messages",
    "response/get_tree",
    "response/get_entries",
    "agent_end",
  ]);

  /**
   * What the lines show against ruling 10: the kinds of lines over the bound, and the kinds of
   * trimmed records that hold image base64. Empty on Karst's copy.
   */
  function lineFindings(lines: readonly PiLine[]) {
    const oversize = lines.filter((line) => line.bytes > PI_LINE_MAX_BYTES).map(lineKind);
    const holdingBase64 = lines
      .filter((line) => TRIMMED_KINDS.has(lineKind(line)))
      .filter((line) => imageBlocks(JSON.parse(line.text)).some((block) => block.data !== ""))
      .map(lineKind);
    return { oversize, holdingBase64 };
  }

  /** The base64 lengths a trimmed record lists (`dataLength`), in order. */
  function listedLengths(line: PiLine): number[] {
    return imageBlocks(JSON.parse(line.text)).map((block) => {
      expect(block.data).toBe("");
      return block.dataLength as number;
    });
  }

  /** The image base64 a Responses request carries, in order. */
  function requestImages(items: readonly Readonly<Record<string, unknown>>[]): string[] {
    return items.flatMap((item) =>
      item.role === "user" && Array.isArray(item.content)
        ? (item.content as Json[]).flatMap((part) =>
            part.type === "input_image"
              ? [String(part.image_url).slice(String(part.image_url).indexOf(",") + 1)]
              : [],
          )
        : [],
    );
  }

  /** The image base64 a session file holds, in file order. */
  async function fileImages(path: string): Promise<string[]> {
    const text = await readFile(path, "utf8");
    return text
      .split("\n")
      .filter((line) => line.length > 0)
      .flatMap((line) => imageBlocks(JSON.parse(line)).map((block) => String(block.data)));
  }

  /**
   * A case on the vision model behind a relay, with `loop` launching. Restores the panel's
   * remembered model and the Worker launch afterwards.
   */
  async function visionCase(loop: "worker" | "pi-cli") {
    const relay = await startResponsesRelay();
    cleanups.push(() => relay.close());
    const modelsPath = join(provider.agentDir, "models.json");
    const models = JSON.parse(await readFile(modelsPath, "utf8")) as {
      providers: Record<string, { baseUrl: string }>;
    };
    for (const entry of Object.values(models.providers)) entry.baseUrl = relay.baseUrl;
    await writeFile(modelsPath, `${JSON.stringify(models, null, 2)}\n`);
    ambientEnv.KARST_PI_PRESENTATION_PROFILE = "direct";
    stdout = [];
    const preference = join(found.karstDirectory, "state", "agent-provider.json");
    const remember = (model: string) =>
      writeFile(
        preference,
        `${JSON.stringify({ format: 1, harness: "pi", model, reasoning: "low" })}\n`,
        { mode: 0o600 },
      );
    await remember(SCRIPTED_PI_RESPONSES_VISION_MODEL_REF);
    piLoop = loop;
    cleanups.push(async () => {
      piLoop = "worker";
      await remember(SCRIPTED_PI_RESPONSES_MODEL_REF);
    });
    const earlierLaunches = new Set(
      await readdir(join(found.karstDirectory, "tmp", "agent")).catch(() => []),
    );
    /** The tools the launch since the case began declares (its `pi-mcp-bridge.json`). */
    const roster = async (): Promise<readonly string[]> => {
      const agentDirectory = join(found.karstDirectory, "tmp", "agent");
      const launches = (await readdir(agentDirectory, { withFileTypes: true })).filter(
        (entry) => entry.isDirectory() && !earlierLaunches.has(entry.name),
      );
      expect(launches).toHaveLength(1);
      return bridgeToolNames(
        JSON.parse(
          await readFile(join(agentDirectory, launches[0]!.name, "pi-mcp-bridge.json"), "utf8"),
        ) as { readonly expectedTools: readonly { readonly name: string }[] },
      );
    };
    const { lines, latest } = collectPiLines();
    return { relay, roster, lines, latest };
  }

  /** One source read, the scripted turn every image prompt runs before its final text. */
  const READ_TURN: ScriptedPiResponsesTurn = {
    call: {
      id: "fc_image_read",
      callId: "call_image_read",
      name: "source_read",
      arguments: { target: { kind: "project" }, selections: [{ path: "src/app.tsx" }] },
    },
    expectResult: (body) => expect(body, JSON.stringify(body)).toMatchObject({ outcome: "read" }),
  };

  /** Waits for the panel to settle on an assistant message holding `text`. */
  async function settledOn(
    browser: Awaited<ReturnType<typeof browserClient>>,
    text: string,
    failure: () => Error | undefined,
  ): Promise<HelmState> {
    return until(
      `settled on "${text}"`,
      async () => {
        const state = await browser.state();
        const last = state.messages.filter((message) => message.role !== "custom").at(-1);
        return state.connection === "idle" &&
          last?.role === "assistant" &&
          JSON.stringify(last).includes(text)
          ? state
          : undefined;
      },
      240_000,
      failure,
    );
  }

  /**
   * A stored Helm chat of three user messages with 8 images each, 24 images of 1.5 MB base64:
   * 36 MB, past the 32 MiB line bound in every bulk reply. Written as Pi writes it, on the vision
   * model, so a launch reopens it there.
   */
  function storedImageChat(id: string): { readonly path: string; readonly images: string[] } {
    const images = Array.from({ length: 24 }, () => randomBytes(1_125_000).toString("base64"));
    const manager = SessionManager.create(
      found.root,
      join(found.karstDirectory, "state", "conversations"),
      { id },
    );
    for (let set = 0; set < 3; set += 1) {
      manager.appendMessage({
        role: "user",
        content: [
          { type: "text", text: `Picture set ${String(set + 1)}.` },
          ...images
            .slice(set * 8, set * 8 + 8)
            .map((data) => ({ type: "image" as const, mimeType: "image/png", data })),
        ],
        timestamp: Date.now(),
      });
      manager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: `Saw picture set ${String(set + 1)}.` }],
        api: "openai-responses",
        provider: SCRIPTED_PI_RESPONSES_VISION_MODEL_REF.split("/")[0]!,
        model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      });
    }
    return { path: manager.getSessionFile()!, images };
  }

  it.each(["worker", "pi-cli"] as const)(
    "a stored chat holding 36 MB of images hydrates on Karst's loop, and its model call and fork keep the bytes (%s)",
    async (loop) => {
      const { relay, roster, lines } = await visionCase(loop);
      const id = randomUUID();
      const stored = storedImageChat(id);
      const browser = await browserClient(service.browserUrl);
      await browser.open(id);
      const started = await browser.command({ type: "start" });
      if (loop === "pi-cli") {
        // Pi's own loop: the replies hold the base64, their lines pass the bound, and the start
        // fails its hydration.
        expect(started, JSON.stringify(started)).toMatchObject({
          ok: false,
          failure: { kind: "diagnostic", diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
        });
        expect(JSON.stringify(started)).toContain("hydration-failed");
        expect(lineFindings(lines).oversize).toEqual(
          expect.arrayContaining(["response/get_messages", "response/get_tree"]),
        );
        await browser.command({ type: "stop" });
        return;
      }
      expect(started).toMatchObject({ ok: true, command: "start" });
      const hydrated = await until(
        "stored chat context ready",
        async () => {
          const state = await browser.state();
          return state.contextReady && state.session?.id === id ? state : undefined;
        },
        60_000,
      );
      const shown = hydrated.messages.flatMap((message) =>
        message.role === "user" ? message.parts.filter((part) => part.kind === "image") : [],
      );
      expect(shown).toHaveLength(24);
      expect(shown.every((part) => "mimeType" in part && part.mimeType === "image/png")).toBe(true);
      // `get_entries` answers trimmed too.
      expect(await browser.command({ type: "get_entries" })).toMatchObject({
        ok: true,
        command: "get_entries",
      });
      const lengths = stored.images.map((data) => data.length);
      for (const kind of ["response/get_messages", "response/get_tree", "response/get_entries"]) {
        const line = lines.find((candidate) => lineKind(candidate) === kind);
        expect(line, kind).toBeDefined();
        expect(listedLengths(line!), kind).toEqual(lengths);
      }

      // The next model call still carries every stored image: Pi's live messages were not trimmed.
      const message = "Which of the stored pictures is brightest?";
      const inputs: (readonly Readonly<Record<string, unknown>>[])[] = [];
      const server = await startScriptedPiResponsesServer({
        model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
        userPrompt: message,
        expectedToolNames: await roster(),
        turns: [READ_TURN],
        finalAssistantText: "The third set.",
        onInput: (items, request) => {
          if (request === 0) inputs.push(items);
        },
      });
      cleanups.push(() => server.close());
      relay.point(server);
      expect(await browser.command({ type: "prompt", message })).toMatchObject({
        ok: true,
        command: "prompt",
      });
      const answered = await settledOn(browser, "The third set.", () => server.failure);
      server.assertComplete();
      expect(requestImages(inputs[0]!)).toEqual(stored.images);
      expect(lines.filter((line) => lineKind(line) === "agent_end")).toHaveLength(1);
      expect(lineFindings(lines)).toEqual({ oversize: [], holdingBase64: [] });

      // A fork before that prompt branches the stored file: it holds every image whole, and the
      // fork hydrates on Karst's loop as its parent did.
      const asked = answered.tree?.entries.find(
        (entry) => entry.role === "user" && entry.preview === message,
      );
      expect(asked).toBeDefined();
      expect(await browser.command({ type: "fork", entryId: asked!.id })).toMatchObject({
        ok: true,
        command: "fork",
      });
      const store = join(found.karstDirectory, "state", "conversations");
      const forks: string[] = [];
      for (const name of await readdir(store)) {
        if (!name.endsWith(".jsonl")) continue;
        const path = join(store, name);
        const header = (await readFile(path, "utf8")).slice(0, 4096).split("\n")[0]!;
        if ((JSON.parse(header) as Json).parentSession === stored.path) forks.push(path);
      }
      expect(forks).toHaveLength(1);
      expect(await fileImages(forks[0]!)).toEqual(stored.images);
      expect(lineFindings(lines)).toEqual({ oversize: [], holdingBase64: [] });
      // The parent's own file is unchanged: Pi wrote the bytes, not the trimmed copies.
      expect(await fileImages(stored.path)).toEqual(stored.images);
    },
    600_000,
  );

  it.each(["worker", "pi-cli"] as const)(
    "a run with five steers of 4 images each ends with every event line under the bound on Karst's loop (%s)",
    async (loop) => {
      const { relay, roster, lines, latest } = await visionCase(loop);
      const browser = await browserClient(service.browserUrl);
      await browser.create();
      expect(await browser.command({ type: "start" })).toMatchObject({ ok: true });
      await until(
        "conversation context ready",
        async () => ((await browser.state()).contextReady ? true : undefined),
        60_000,
      );
      // The steers go to Pi as raw RPC commands (Helm's protocol carries no images yet), on the
      // launched Pi's stdin; the service ignores answers to ids it did not send.
      const pi = latest()!;
      const raw = async (command: Json): Promise<Json> => {
        pi.stdin.write(`${JSON.stringify(command)}\n`);
        return until(
          `Pi's answer to ${String(command.id)}`,
          () => {
            const line = lines.find((candidate) =>
              candidate.text.startsWith(`{"id":${JSON.stringify(command.id)},"type":"response"`),
            );
            return line === undefined ? undefined : (JSON.parse(line.text) as Json);
          },
          60_000,
        );
      };
      // All five steers join the next model call, so the scripted plan has one request for them.
      expect(
        await raw({ id: "image-steering", type: "set_steering_mode", mode: "all" }),
      ).toMatchObject({ success: true });
      // 20 images of 700 x 700 random pixels, ~1.96 MB of base64 each: 39 MB in the run's
      // messages. Each decodes, and is under Pi's resize limits, so Pi forwards it unchanged.
      const steers = Array.from({ length: 5 }, (_, index) => ({
        message: `Steer ${String(index + 1)}: look at these too.`,
        images: Array.from({ length: 4 }, () => noisePngBase64(700)),
      }));
      const message = "Read the app source, then look at the pictures I send.";
      let afterSteers: readonly Readonly<Record<string, unknown>>[] | undefined;
      const server = await startScriptedPiResponsesServer({
        model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
        userPrompt: message,
        expectedToolNames: await roster(),
        turns: [READ_TURN],
        finalAssistantText: "Seen all twenty.",
        // The steers arrive while the read is streaming, so Pi delivers them after its result.
        beforeArgumentsEnd: async () => {
          for (const [index, steer] of steers.entries())
            expect(
              await raw({
                id: `image-steer-${String(index + 1)}`,
                type: "steer",
                message: steer.message,
                images: steer.images.map((data) => ({
                  type: "image",
                  mimeType: "image/png",
                  data,
                })),
              }),
            ).toMatchObject({ success: true });
        },
        onInput: (items, request) => {
          if (request === 1) afterSteers = items;
        },
      });
      cleanups.push(() => server.close());
      relay.point(server);
      expect(await browser.command({ type: "prompt", message })).toMatchObject({
        ok: true,
        command: "prompt",
      });
      await settledOn(browser, "Seen all twenty.", () => server.failure);
      server.assertComplete();
      /** Waits for the tree the service reads once the latest run settles (`refreshTree`). */
      const treeReadAfterRun = () =>
        until(
          "the tree read after the run",
          () => {
            const kinds = lines.map(lineKind);
            const ended = kinds.lastIndexOf("agent_end");
            return ended !== -1 && kinds.includes("response/get_tree", ended + 1)
              ? true
              : undefined;
          },
          60_000,
        );
      await treeReadAfterRun();
      const sent = steers.flatMap((steer) => steer.images);
      // Pi's model call carries every steer's image as sent.
      expect(requestImages(afterSteers!)).toEqual(sent);
      const findings = lineFindings(lines);
      if (loop === "pi-cli") {
        // Pi's own `agent_end` holds the run's messages whole, and the tree read after it holds
        // every entry whole: two lines past the bound.
        expect(findings.oversize).toEqual(["agent_end", "response/get_tree"]);
        return;
      }
      expect(findings).toEqual({ oversize: [], holdingBase64: [] });
      const ended = lines.filter((line) => lineKind(line) === "agent_end");
      expect(ended).toHaveLength(1);
      expect(listedLengths(ended[0]!)).toEqual(sent.map((data) => data.length));

      // The next prompt's model call still carries the 20 images: trimming `agent_end` left Pi's
      // live messages whole.
      const next = "Which of the steered pictures is brightest?";
      let nextInput: readonly Readonly<Record<string, unknown>>[] | undefined;
      const following = await startScriptedPiResponsesServer({
        model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
        userPrompt: next,
        expectedToolNames: await roster(),
        priorCalls: 1,
        turns: [
          {
            ...READ_TURN,
            call: { ...READ_TURN.call, id: "fc_image_read_2", callId: "call_image_read_2" },
          },
        ],
        finalAssistantText: "The fourth one.",
        onInput: (items, request) => {
          if (request === 0) nextInput = items;
        },
      });
      cleanups.push(() => following.close());
      relay.point(following);
      expect(await browser.command({ type: "prompt", message: next })).toMatchObject({
        ok: true,
        command: "prompt",
      });
      await settledOn(browser, "The fourth one.", () => following.failure);
      following.assertComplete();
      await treeReadAfterRun();
      expect(requestImages(nextInput!)).toEqual(sent);
      expect(lineFindings(lines)).toEqual({ oversize: [], holdingBase64: [] });
    },
    600_000,
  );

  // ---------------------------------------------------------------------------------------------
  // Message attachments over Helm's protocol (plan helm-attachments, stage B): a prompt's, a
  // steer's and a follow-up's images reach the vision model as sent, each message lists its
  // attachments, the files' record precedes the message, and a switch to a text model warns.
  // ---------------------------------------------------------------------------------------------

  /** The text of every user item a Responses request carries, joined. */
  function requestUserText(items: readonly Readonly<Record<string, unknown>>[]): string {
    return items
      .flatMap((item) =>
        item.role === "user" && Array.isArray(item.content)
          ? (item.content as Json[]).flatMap((part) =>
              typeof part.text === "string" ? [part.text] : [],
            )
          : [],
      )
      .join("\n");
  }

  /** A source read with its own call ids: each scripted server replays the earlier ones. */
  const readTurn = (n: number): ScriptedPiResponsesTurn => ({
    ...READ_TURN,
    call: {
      ...READ_TURN.call,
      id: `fc_attach_read_${String(n)}`,
      callId: `call_attach_read_${String(n)}`,
    },
  });

  it("sends a prompt's, a steer's and a follow-up's images and files to the vision model, listed after each message; a text model warns and refuses images", async () => {
    const { relay, roster } = await visionCase("worker");
    const browser = await browserClient(service.browserUrl);
    await browser.create();
    expect(await browser.command({ type: "start" })).toMatchObject({ ok: true });
    await until(
      "conversation context ready",
      async () => ((await browser.state()).contextReady ? true : undefined),
      60_000,
    );
    const tools = await roster();
    const image = (side: number) =>
      ({ type: "image", mimeType: "image/png", data: noisePngBase64(side) }) as const;
    const prompted = [image(32), image(48)];
    const steered = [image(40)];
    const followed = [image(24)];
    const file = { name: "notes.md", text: "# Notes\n" };
    const message = "Read the app source, then compare it with my pictures.";
    const steerMessage = "Also this picture.";
    const followMessage = "And this last one.";
    const inputs: (readonly Readonly<Record<string, unknown>>[])[] = [];
    let followInput: readonly Readonly<Record<string, unknown>>[] | undefined;
    const following = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
      userPrompt: followMessage,
      expectedToolNames: tools,
      priorCalls: 1,
      turns: [readTurn(2)],
      finalAssistantText: "Seen the last one.",
      onInput: (items, request) => {
        if (request === 0) followInput = items;
      },
    });
    cleanups.push(() => following.close());
    const server = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
      userPrompt: message,
      expectedToolNames: tools,
      turns: [readTurn(1)],
      finalAssistantText: "Seen three.",
      beforeArgumentsEnd: async () => {
        const steer = await browser.command({
          type: "steer",
          message: steerMessage,
          images: steered,
        });
        expect(steer, JSON.stringify(steer)).toMatchObject({ ok: true });
      },
      beforeFinal: async () => {
        const follow = await browser.command({
          type: "follow_up",
          message: followMessage,
          images: followed,
        });
        expect(follow, JSON.stringify(follow)).toMatchObject({ ok: true });
        relay.point(following);
      },
      onInput: (items, request) => {
        inputs[request] = items;
      },
    });
    cleanups.push(() => server.close());
    relay.point(server);
    const sent = await browser.command({
      type: "prompt",
      message,
      images: prompted,
      files: [file],
    });
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, command: "prompt" });
    await settledOn(browser, "Seen the last one.", () => server.failure ?? following.failure);
    server.assertComplete();
    following.assertComplete();
    const data = (images: readonly { readonly data: string }[]) => images.map((one) => one.data);
    // Each model call carries every image the conversation holds, as sent.
    expect(requestImages(inputs[0]!)).toEqual(data(prompted));
    expect(requestImages(inputs[1]!)).toEqual(data([...prompted, ...steered]));
    expect(requestImages(followInput!)).toEqual(data([...prompted, ...steered, ...followed]));
    const listed = requestUserText(inputs[0]!);
    expect(listed).toMatch(
      /<karst-attachments>\n.*\n- image 1 image\/png 32x32 id [0-9a-f]{12}\n- image 2 image\/png 48x48 id [0-9a-f]{12}\n- file id ([0-9a-f]{12}) 8 bytes \/attachments\/\1\/notes\.md\n<\/karst-attachments>/u,
    );
    expect(requestUserText(inputs[1]!)).toMatch(
      /Also this picture\.\n\n<karst-attachments>\n.*\n- image 1 image\/png 40x40 id [0-9a-f]{12}\n<\/karst-attachments>/u,
    );
    expect(requestUserText(followInput!)).toMatch(/And this last one\.\n\n<karst-attachments>\n/u);
    // The panel shows the typed text, the images and the listing.
    const state = await browser.state();
    const users = state.messages.filter((one) => one.role === "user");
    expect(users.map((one) => one.parts.filter((part) => part.kind === "image").length)).toEqual([
      2, 1, 1,
    ]);
    const first = readClassifierContextBlock(
      users[0]!.parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join(""),
    );
    expect(first).toMatchObject({
      message,
      attachments: { files: [{ name: "notes.md", bytes: 8 }] },
    });

    // The files' record lands in the session file before the message that lists them.
    const store = join(found.karstDirectory, "state", "conversations");
    const sessionId = state.session!.id;
    let entries: Json[] = [];
    for (const name of await readdir(store)) {
      if (!name.endsWith(".jsonl")) continue;
      const lines = (await readFile(join(store, name), "utf8")).split("\n").filter(Boolean);
      if ((JSON.parse(lines[0]!) as Json).id === sessionId)
        entries = lines.map((line) => JSON.parse(line) as Json);
    }
    const recorded = entries.findIndex((entry) => entry.customType === "karst-attachments");
    const asked = entries.findIndex(
      (entry) =>
        entry.type === "message" &&
        (entry.message as Json).role === "user" &&
        JSON.stringify(entry.message).includes(message),
    );
    expect(recorded).toBeGreaterThanOrEqual(0);
    expect(recorded).toBeLessThan(asked);
    const fileId = /- file id ([0-9a-f]{12}) /u.exec(listed)![1];
    expect(entries[recorded]!.data).toEqual({ files: [{ id: fileId, ...file }] });

    // An image Pi cannot decode is dropped, with Pi's hint after the block; the listing still
    // reads, and its image ids no longer name bytes.
    const broken = {
      type: "image",
      mimeType: "image/png",
      data: Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(64, 7),
      ]).toString("base64"),
    } as const;
    const brokenMessage = "Can you see this one?";
    let brokenInput: readonly Readonly<Record<string, unknown>>[] | undefined;
    const third = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
      userPrompt: brokenMessage,
      expectedToolNames: tools,
      priorCalls: 2,
      turns: [readTurn(3)],
      finalAssistantText: "Nothing arrived.",
      onInput: (items, request) => {
        if (request === 0) brokenInput = items;
      },
    });
    cleanups.push(() => third.close());
    relay.point(third);
    expect(
      await browser.command({ type: "prompt", message: brokenMessage, images: [broken] }),
    ).toMatchObject({ ok: true });
    const afterBroken = await settledOn(browser, "Nothing arrived.", () => third.failure);
    third.assertComplete();
    expect(requestImages(brokenInput!)).toEqual(data([...prompted, ...steered, ...followed]));
    const brokenUser = afterBroken.messages.filter((one) => one.role === "user").at(-1)!;
    const brokenText = brokenUser.parts
      .flatMap((part) => (part.kind === "text" ? [part.text] : []))
      .join("");
    expect(brokenText).toMatch(/\n<\/karst-attachments>\n\n\[Image omitted: [^\n]*\]$/u);
    const brokenListing = readClassifierContextBlock(brokenText)?.attachments;
    expect(brokenListing?.images).toHaveLength(1);
    expect(
      listedImageIndex(
        brokenListing!,
        brokenUser.parts.filter((part) => part.kind === "image").length,
        brokenListing!.images[0]!.id,
      ),
    ).toBe("count-mismatch");

    // A model that cannot see: the switch warns, and an image is refused before Pi gets it.
    const [textProvider, textModel] = SCRIPTED_PI_RESPONSES_MODEL_REF.split("/");
    expect(
      await browser.command({ type: "set_model", provider: textProvider, modelId: textModel }),
    ).toMatchObject({ ok: true });
    const warned = await until(
      "the warning",
      async () =>
        (await browser.state()).notices.find(
          (notice) => notice.kind === "notify" && notice.message.includes("cannot see images"),
        ),
      30_000,
    );
    expect(warned).toMatchObject({
      level: "warning",
      message: `${SCRIPTED_PI_RESPONSES_MODEL_REF} cannot see images; it gets a placeholder instead.`,
    });
    expect(
      await browser.command({ type: "prompt", message: "and now?", images: [image(16)] }),
    ).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_HELM_ATTACHMENT_REFUSED",
          repair: { params: { reason: "no-vision" } },
        },
      },
    });
  }, 600_000);

  // ---------------------------------------------------------------------------------------------
  // Reading attachments back (plan helm-attachments, stage C, and stage B's `/attachments`): the
  // read routes answer from Pi's session file whether a child holds the chat or not, and in a fork;
  // Karst's `bash` reads the calling chat's files, and only its own.
  // ---------------------------------------------------------------------------------------------

  const ATTACHED_NOTES = {
    id: "8e1d44a0c2f9",
    name: "notes.md",
    text: "# Notes\n</karst-attachments>\nend \u00e9\n",
  };

  /**
   * A stored chat on the vision model: the files' entry, then a message listing `images` and them.
   * `dropLastImageOfSet`: that set's message lists all its images and holds all but the last, as
   * when Pi drops one it cannot decode.
   */
  function storedAttachmentChat(
    id: string,
    sets: readonly (readonly string[])[],
    files: readonly { readonly id: string; readonly name: string; readonly text: string }[],
    options: { readonly dropLastImageOfSet?: number } = {},
  ): { readonly path: string; readonly timestamps: number[] } {
    const manager = SessionManager.create(
      found.root,
      join(found.karstDirectory, "state", "conversations"),
      { id },
    );
    const timestamps: number[] = [];
    for (const [set, images] of sets.entries()) {
      if (set === 0 && files.length > 0) manager.appendCustomEntry("karst-attachments", { files });
      const listing = {
        images: images.map((_, index) => ({
          id: `${String(set).padStart(6, "0")}${String(index).padStart(6, "0")}`,
          mimeType: "image/png",
        })),
        files:
          set === 0 ? files.map((file) => ({ ...file, bytes: Buffer.byteLength(file.text) })) : [],
      };
      const timestamp = Date.now() + set;
      timestamps.push(timestamp);
      manager.appendMessage({
        role: "user",
        content: [
          {
            type: "text",
            text: appendAttachmentsBlock(`Set ${String(set + 1)}.`, attachmentsBlock(listing)),
          },
          ...(options.dropLastImageOfSet === set ? images.slice(0, -1) : images).map((data) => ({
            type: "image" as const,
            mimeType: "image/png",
            data,
          })),
        ],
        timestamp,
      });
      manager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: `Saw set ${String(set + 1)}.` }],
        api: "openai-responses",
        provider: SCRIPTED_PI_RESPONSES_VISION_MODEL_REF.split("/")[0]!,
        model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: timestamp + 1,
      });
    }
    return { path: manager.getSessionFile()!, timestamps };
  }

  /** A client's GET of an attachment route. */
  async function attachmentReader() {
    const clientId = await bootstrapClient(service.browserUrl);
    return (path: string) =>
      fetch(new URL(path, service.browserUrl), {
        headers: { [PROJECT_BROWSER_CLIENT_HEADER]: clientId },
      });
  }

  /** Every image the panel shows in user messages, named as the panel names it. */
  function shownImages(state: HelmState): { timestamp: number; index: number }[] {
    return state.messages.flatMap((message) =>
      message.role === "user"
        ? message.parts.flatMap((part) =>
            part.kind === "image"
              ? [{ timestamp: message.timestamp, index: Number(part.key.split(":").at(-1)) }]
              : [],
          )
        : [],
    );
  }

  /** A scripted `bash` call whose stdout must equal `stdout`. */
  const bashTurn = (n: number, script: string, stdout: string): ScriptedPiResponsesTurn => ({
    call: {
      id: `fc_attachments_bash_${String(n)}`,
      callId: `call_attachments_bash_${String(n)}`,
      name: "bash",
      arguments: { script },
    },
    expectResult: (body) =>
      expect((body.rows as Json[])[0], JSON.stringify(body)).toMatchObject({
        exitCode: 0,
        stdout,
      }),
  });

  it("reads a chat's images and files back over the routes, stored, live and forked; bash's /attachments holds the chat's own files", async () => {
    const { relay, roster } = await visionCase("worker");
    const id = randomUUID();
    const images = [noisePngBase64(24), noisePngBase64(32)];
    const stored = storedAttachmentChat(id, [images], [ATTACHED_NOTES]);
    const [sentAt] = stored.timestamps;
    const read = await attachmentReader();
    const expectImages = async (conversationId: string) => {
      for (const [index, data] of images.entries()) {
        const response = await read(conversationImagePathV1(conversationId, sentAt!, index + 1));
        expect(response.status, `${conversationId} image ${String(index + 1)}`).toBe(200);
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(Buffer.from(await response.arrayBuffer()).toString("base64")).toBe(data);
      }
    };
    const expectNotes = async (conversationId: string) => {
      const response = await read(conversationFilePathV1(conversationId, ATTACHED_NOTES.id));
      expect(response.status, conversationId).toBe(200);
      expect(Object.fromEntries(response.headers)).toMatchObject({
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": "attachment; filename*=UTF-8''notes.md",
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
      });
      expect(await response.text()).toBe(ATTACHED_NOTES.text);
    };

    // Stored, with no child: found by a listing of the store.
    await expectImages(id);
    await expectNotes(id);
    expect((await read(conversationImagePathV1(id, sentAt!, 0))).status).toBe(404);
    expect((await read(conversationImagePathV1(id, sentAt! + 1, 1))).status).toBe(404);

    // Live: a child holds the chat; the images the panel shows are the ones the route serves.
    const browser = await browserClient(service.browserUrl);
    await browser.open(id);
    expect(await browser.command({ type: "start" })).toMatchObject({ ok: true });
    const hydrated = await until(
      "stored chat context ready",
      async () => {
        const state = await browser.state();
        return state.contextReady && state.session?.id === id ? state : undefined;
      },
      60_000,
    );
    expect(shownImages(hydrated)).toEqual([
      { timestamp: sentAt, index: 1 },
      { timestamp: sentAt, index: 2 },
    ]);
    await expectImages(id);
    await expectNotes(id);
    const tools = await roster();
    expect(tools).toContain("bash");

    // bash reads the stored file and the one this prompt attaches, as sent, then the file a steer
    // sent during the first call carries.
    const fresh = { name: "fresh.md", text: "fresh\n" };
    const steered = { name: "steered.md", text: "steered\n" };
    const message = "Read the notes I attached.";
    const server = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
      userPrompt: message,
      expectedToolNames: tools,
      turns: [
        bashTurn(
          1,
          "cat /attachments/*/notes.md /attachments/*/fresh.md",
          `${ATTACHED_NOTES.text}${fresh.text}`,
        ),
        bashTurn(4, "cat /attachments/*/steered.md", steered.text),
      ],
      finalAssistantText: "Read both.",
      beforeArgumentsEnd: async (call) => {
        if (call.callId !== "call_attachments_bash_1") return;
        const steer = await browser.command({
          type: "steer",
          message: "And this file.",
          files: [steered],
        });
        expect(steer, JSON.stringify(steer)).toMatchObject({ ok: true });
      },
    });
    cleanups.push(() => server.close());
    relay.point(server);
    expect(await browser.command({ type: "prompt", message, files: [fresh] })).toMatchObject({
      ok: true,
    });
    const answered = await settledOn(browser, "Read both.", () => server.failure);
    server.assertComplete();

    // A fork at that prompt still reads the stored chat's images and file, over the routes and in bash.
    const asked = answered.tree?.entries.find(
      (entry) => entry.role === "user" && entry.preview?.startsWith(message) === true,
    );
    expect(asked).toBeDefined();
    const forked = await browser.command({ type: "fork", entryId: asked!.id });
    expect(forked, JSON.stringify(forked)).toMatchObject({ ok: true, command: "fork" });
    const forkId = (forked as unknown as { data: { conversationId: string } }).data.conversationId;
    expect(forkId).not.toBe(id);
    await expectImages(forkId);
    await expectNotes(forkId);
    // The parent, now without a child, still reads.
    await expectImages(id);
    await browser.open(forkId);
    const forkMessage = "Read the notes again.";
    const onFork = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
      userPrompt: forkMessage,
      expectedToolNames: tools,
      turns: [bashTurn(2, "cat /attachments/*/notes.md", ATTACHED_NOTES.text)],
      finalAssistantText: "Read it again.",
    });
    cleanups.push(() => onFork.close());
    relay.point(onFork);
    expect(await browser.command({ type: "prompt", message: forkMessage })).toMatchObject({
      ok: true,
    });
    await settledOn(browser, "Read it again.", () => onFork.failure);
    onFork.assertComplete();

    // Another chat's bash sees none of these files, only the one its first message attaches, and
    // its routes answer 404 for them.
    const other = await browserClient(service.browserUrl);
    const otherId = await other.create();
    expect((await read(conversationFilePathV1(otherId, ATTACHED_NOTES.id))).status).toBe(404);
    expect(await other.command({ type: "start" })).toMatchObject({ ok: true });
    await until(
      "other chat context ready",
      async () => ((await other.state()).contextReady ? true : undefined),
      60_000,
    );
    const otherMessage = "Anything attached here?";
    const own = { name: "own.md", text: "own\n" };
    const onOther = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
      userPrompt: otherMessage,
      expectedToolNames: tools,
      turns: [
        bashTurn(
          3,
          "find /attachments -type f | wc -l; cat /attachments/*/own.md",
          `1\n${own.text}`,
        ),
      ],
      finalAssistantText: "Only my own.",
    });
    cleanups.push(() => onOther.close());
    relay.point(onOther);
    expect(
      await other.command({ type: "prompt", message: otherMessage, files: [own] }),
    ).toMatchObject({
      ok: true,
    });
    await settledOn(other, "Only my own.", () => onOther.failure);
    onOther.assertComplete();
  }, 600_000);

  // ---------------------------------------------------------------------------------------------
  // Agent asset writes stage B: attachment_save saves an attachment of the calling chat by its id,
  // and refuses another chat's id, an unknown id, a message whose images Pi dropped, and every path
  // the tool checks. The saved public/ files are served on the project's origin.
  // ---------------------------------------------------------------------------------------------

  it("saves a chat's attached images and files by id with attachment_save, served on the page; refuses other ids and bad paths", async () => {
    const { relay, roster } = await visionCase("worker");
    const id = randomUUID();
    const [storedA, storedB, listedC, droppedD] = [24, 32, 40, 48].map(noisePngBase64) as [
      string,
      string,
      string,
      string,
    ];
    const feed = { id: "f00dfeed0001", name: "feed.csv", text: "name,count\napples,3\n" };
    // Set 1 lists two images and holds one: none of its ids resolves.
    storedAttachmentChat(
      id,
      [
        [storedA, storedB],
        [listedC, droppedD],
      ],
      [feed],
      {
        dropLastImageOfSet: 1,
      },
    );
    const otherFile = { id: "0b0b0b0b0b0b", name: "other.csv", text: "x\n1\n" };
    storedAttachmentChat(randomUUID(), [[]], [otherFile]);

    const browser = await browserClient(service.browserUrl);
    await browser.open(id);
    expect(await browser.command({ type: "start" })).toMatchObject({ ok: true });
    await until(
      "stored chat context ready",
      async () => {
        const state = await browser.state();
        return state.contextReady && state.session?.id === id ? state : undefined;
      },
      60_000,
    );
    // Helm's own chat holds the tool (an application chat does not: configuration-resolution.test.ts).
    const tools = await roster();
    expect(tools).toContain("attachment_save");

    const liveImage = noisePngBase64(56);
    const liveFile = { name: "live.csv", text: "a,b\n1,2\n" };
    /** The ids this prompt's attachments block lists, read from the first model request. */
    const live: { image?: string; file?: string } = {};
    const served = async (path: string, bytes: Uint8Array) =>
      until(
        `${path} served`,
        async () => {
          const response = await fetch(new URL(path, service.browserUrl));
          if (response.status !== 200) return undefined;
          const body = new Uint8Array(await response.arrayBuffer());
          return Buffer.compare(Buffer.from(body), Buffer.from(bytes)) === 0 ? body : undefined;
        },
        60_000,
      );
    const png = (base64: string) => Uint8Array.from(Buffer.from(base64, "base64"));
    let n = 0;
    const save = (
      args: () => Readonly<Record<string, unknown>>,
      expectResult: ScriptedPiResponsesTurn["expectResult"],
      afterResult?: () => Promise<void>,
    ): ScriptedPiResponsesTurn => {
      n += 1;
      return {
        call: {
          id: `fc_attachment_save_${String(n)}`,
          callId: `call_attachment_save_${String(n)}`,
          name: "attachment_save",
          // Read when the call is sent, after the first request named the live ids.
          get arguments() {
            return args();
          },
        },
        expectResult,
        ...(afterResult === undefined ? {} : { afterResult }),
      };
    };
    const saved =
      (status: "saved" | "unchanged", reload = false): ScriptedPiResponsesTurn["expectResult"] =>
      (body) => {
        expect(body, JSON.stringify(body)).toMatchObject({ status, diagnostics: [] });
        expect(Object.hasOwn(body, "reload"), JSON.stringify(body)).toBe(reload);
      };
    const refused =
      (code: string, params: Readonly<Record<string, unknown>>, text?: string) =>
      (body: Readonly<Record<string, unknown>>) => {
        expect(body, JSON.stringify(body)).toMatchObject({
          status: "refused",
          diagnostics: [{ code, repair: { params } }],
        });
        if (text !== undefined) expect(JSON.stringify(body)).toContain(text);
      };
    const notSaved = (reason: string, extra: Readonly<Record<string, unknown>> = {}) =>
      refused("KST_ATTACHMENT_SAVE_REFUSED", { reason, ...extra });
    const imageId = (set: number, index: number) =>
      `${String(set).padStart(6, "0")}${String(index).padStart(6, "0")}`;
    const turns = [
      // An image and a file this prompt attaches, by the ids its block lists.
      save(
        () => ({ attachment: live.image, path: "public/logo.png" }),
        saved("saved"),
        async () => void (await served("/logo.png", png(liveImage))),
      ),
      save(
        () => ({ attachment: live.file, path: "public/data/live.csv" }),
        saved("saved"),
        async () => void (await served("/data/live.csv", new TextEncoder().encode(liveFile.text))),
      ),
      // A stored image to src/, which a stylesheet url() reads, and a stored file.
      save(() => ({ attachment: imageId(0, 0), path: "src/hero.png" }), saved("saved")),
      save(() => ({ attachment: feed.id, path: "public/feed.csv" }), saved("saved")),
      // The same bytes again write nothing; other bytes replace the file, which a reload shows.
      save(() => ({ attachment: live.image, path: "public/logo.png" }), saved("unchanged")),
      save(
        () => ({ attachment: imageId(0, 1), path: "public/logo.png" }),
        saved("saved", true),
        async () => void (await served("/logo.png", png(storedB))),
      ),
      // Ids this chat cannot resolve: none, another chat's file, an image of the message Pi dropped one of.
      save(
        () => ({ attachment: "abcdefabcdef", path: "public/x.png" }),
        notSaved("unknown-attachment"),
      ),
      save(
        () => ({ attachment: otherFile.id, path: "public/other.csv" }),
        notSaved("unknown-attachment"),
      ),
      save(
        () => ({ attachment: imageId(1, 0), path: "public/c.png" }),
        refused("KST_HELM_ATTACHMENT_UNREADABLE", { reason: "count-mismatch" }),
      ),
      // Paths: outside src/ and public/, a host URL, source, no asset suffix, an unservable name,
      // a suffix the bytes are not.
      ...["../x.png", "public/../src/a.ts", "logo.png", ".karst/x.png"].map((path) =>
        save(() => ({ attachment: imageId(0, 0), path }), notSaved("outside-roots")),
      ),
      save(
        () => ({ attachment: imageId(0, 0), path: "public/health" }),
        notSaved("reserved-path", { reserved: "health" }),
      ),
      save(
        () => ({ attachment: feed.id, path: "public/assets/catalog.json" }),
        notSaved("reserved-path", { reserved: "assets" }),
      ),
      save(
        () => ({ attachment: feed.id, path: "src/app.css" }),
        refused("KST_ATTACHMENT_SAVE_REFUSED", { reason: "source-file" }, "source_edit"),
      ),
      save(() => ({ attachment: imageId(0, 0), path: "public/logo.bmp" }), notSaved("suffix")),
      save(() => ({ attachment: feed.id, path: "src/feed.csv" }), notSaved("suffix")),
      save(
        () => ({ attachment: imageId(0, 0), path: "public/Banner.png" }),
        notSaved("public-path", { suggestedPath: "public/banner.png" }),
      ),
      save(
        () => ({ attachment: live.image, path: "public/logo.jpg" }),
        refused(
          "KST_ATTACHMENT_SAVE_REFUSED",
          { reason: "bytes-mismatch", expected: ".png" },
          "public/logo.png",
        ),
      ),
    ];
    const message = "Use my logo and my data.";
    const server = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_VISION_MODEL,
      userPrompt: message,
      expectedToolNames: tools,
      priorCalls: 0,
      turns,
      finalAssistantText: "Saved them.",
      onInput: (items, request) => {
        if (request !== 0) return;
        const listed = requestUserText(items);
        live.image = /- image 1 image\/png 56x56 id ([0-9a-f]{12})/u.exec(listed)?.[1];
        live.file = /- file id ([0-9a-f]{12}) \d+ bytes \/attachments\/\1\/live\.csv/u.exec(
          listed,
        )?.[1];
      },
    });
    cleanups.push(() => server.close());
    relay.point(server);
    expect(
      await browser.command({
        type: "prompt",
        message,
        images: [{ type: "image", mimeType: "image/png", data: liveImage }],
        files: [liveFile],
      }),
    ).toMatchObject({ ok: true });
    await settledOn(browser, "Saved them.", () => server.failure);
    server.assertComplete();
    expect(live.image).toMatch(/^[0-9a-f]{12}$/u);
    expect(live.file).toMatch(/^[0-9a-f]{12}$/u);
    // The page serves the latest logo and the saved data files exactly as sent.
    await served("/logo.png", png(storedB));
    await served("/feed.csv", new TextEncoder().encode(feed.text));
  }, 600_000);

  // Measurement only: a reload of a chat holding 80 images, 24 MiB as sent, then every image
  // fetched through the route, under 30 s (Helm: Limits).
  it.runIf(process.env.KARST_RECORD_MEASUREMENTS === "1")(
    "measures a reload of a chat of 80 images, 24 MiB, fetching every image through the route",
    async () => {
      await visionCase("worker");
      const id = randomUUID();
      const raw = Math.floor((24 * 1024 * 1024) / 80);
      const sets = Array.from({ length: 10 }, () =>
        Array.from({ length: 8 }, () => randomBytes(raw).toString("base64")),
      );
      const stored = storedAttachmentChat(id, sets, [ATTACHED_NOTES]);
      const fileBytes = (await readFile(stored.path)).byteLength;
      const read = await attachmentReader();
      const fetchAll = async (names: readonly { timestamp: number; index: number }[]) => {
        const each: number[] = [];
        for (const [at, name] of names.entries()) {
          const started = performance.now();
          const response = await read(conversationImagePathV1(id, name.timestamp, name.index));
          const body = Buffer.from(await response.arrayBuffer());
          each.push(performance.now() - started);
          expect(response.status).toBe(200);
          expect(body.toString("base64")).toBe(sets[Math.floor(at / 8)]![at % 8]);
        }
        const sorted = [...each].sort((a, b) => a - b);
        return {
          totalMs: Math.round(each.reduce((sum, ms) => sum + ms, 0)),
          medianMs: Math.round(sorted[Math.floor(sorted.length / 2)]!),
          maxMs: Math.round(sorted.at(-1)!),
        };
      };
      const named = stored.timestamps.flatMap((timestamp) =>
        Array.from({ length: 8 }, (_, index) => ({ timestamp, index: index + 1 })),
      );
      const cpu = process.cpuUsage();
      const noChild = await fetchAll(named);
      const reloadStarted = performance.now();
      const browser = await browserClient(service.browserUrl);
      await browser.open(id);
      expect(await browser.command({ type: "start" })).toMatchObject({ ok: true });
      const hydrated = await until(
        "stored chat context ready",
        async () => {
          const state = await browser.state();
          return state.contextReady && state.session?.id === id ? state : undefined;
        },
        120_000,
      );
      const hydratedMs = Math.round(performance.now() - reloadStarted);
      expect(shownImages(hydrated)).toEqual(named);
      const live = await fetchAll(shownImages(hydrated));
      const reloadMs = Math.round(performance.now() - reloadStarted);
      const testCpu = process.cpuUsage(cpu);
      // The record goes to KARST_MEASUREMENT_OUTPUT (default the OS temp directory), outside the tree.
      const record = join(
        process.env.KARST_MEASUREMENT_OUTPUT ?? tmpdir(),
        "helm-attachments-stage-c.json",
      );
      await writeFile(
        record,
        `${JSON.stringify({
          images: 80,
          rawBytesPerImage: raw,
          rawMiB: (raw * 80) / 1024 / 1024,
          sessionFileBytes: fileBytes,
          noChild,
          hydratedMs,
          live,
          reloadMs,
          testProcessCpuMs: Math.round((testCpu.user + testCpu.system) / 1000),
          loadavg: loadavg(),
        })}\n`,
      );
      expect(reloadMs).toBeLessThan(30_000);
      await browser.command({ type: "stop" });
    },
    600_000,
  );

  it("opens a text chat whose session file is past the 32 MiB reply line, and sends in it", async () => {
    const browser = await browserClient(service.browserUrl);
    const conversationId = await browser.create();
    // Before its first start: 70 rounds, each a message with its 495 KiB page record and a reply.
    const manager = SessionManager.create(
      found.root,
      join(found.karstDirectory, "state", "conversations"),
      { id: conversationId },
    );
    const page = {
      rows: Array.from({ length: 4_500 }, (_, row) => ({ row, text: "x".repeat(90) })),
    };
    for (let round = 0; round < 70; round += 1) {
      manager.appendMessage({
        role: "user",
        content: [
          {
            type: "text",
            text: appendPageContextBlock(
              `Earlier request ${String(round)}`,
              pageContextBlock(["main > header: Site title"]),
            ),
          },
        ],
        timestamp: Date.now(),
      });
      manager.appendCustomEntry("karst-page-context", page);
      manager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: `Earlier reply ${String(round)}` }],
        api: "openai-responses",
        provider: "test",
        model: "test",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      });
    }
    expect((await stat(manager.getSessionFile()!)).size).toBeGreaterThan(32 * 1024 * 1024);

    const relay = await startResponsesRelay();
    cleanups.push(() => relay.close());
    const modelsPath = join(provider.agentDir, "models.json");
    const models = JSON.parse(await readFile(modelsPath, "utf8")) as {
      providers: Record<string, { baseUrl: string }>;
    };
    for (const entry of Object.values(models.providers)) entry.baseUrl = relay.baseUrl;
    await writeFile(modelsPath, `${JSON.stringify(models, null, 2)}\n`);
    ambientEnv.KARST_PI_PRESENTATION_PROFILE = "direct";
    stdout = [];
    const message = "Read the app source again.";
    const server = await startScriptedPiResponsesServer({
      model: SCRIPTED_PI_RESPONSES_MODEL,
      userPrompt: message,
      get expectedToolNames() {
        return launchBridgeRoster(found.karstDirectory);
      },
      turns: [
        {
          call: {
            id: "fc_long_read",
            callId: "call_long_read",
            name: "source_read",
            arguments: { target: { kind: "project" }, selections: [{ path: "src/app.tsx" }] },
          },
          expectResult: (body) => expect(body).toMatchObject({ outcome: "read" }),
        },
      ],
      finalAssistantText: "Read it again.",
    });
    cleanups.push(() => server.close());
    relay.point(server);

    // Hydration reads get_tree: every entry of the file, page records included.
    expect(await browser.command({ type: "start" })).toMatchObject({ ok: true, command: "start" });
    const opened = await until(
      "conversation context ready",
      async () => {
        const current = await browser.state();
        return current.contextReady && current.contextToken !== null ? current : undefined;
      },
      60_000,
    );
    expect(opened.session?.id).toBe(conversationId);
    expect(opened.messages.filter((item) => item.role === "user")).toHaveLength(70);
    expect(opened.tree?.entries.filter((entry) => entry.type === "custom")).toHaveLength(70);

    expect(await browser.command({ type: "prompt", message })).toMatchObject({
      ok: true,
      command: "prompt",
    });
    await until(
      "the reply",
      async () => {
        const state = await browser.state();
        const last = state.messages.filter((item) => item.role !== "custom").at(-1);
        return state.connection === "idle" &&
          last?.role === "assistant" &&
          JSON.stringify(last).includes("Read it again.")
          ? true
          : undefined;
      },
      240_000,
      () => server.failure,
    );
    server.assertComplete();
    // The tree after the turn is read again, still under the line.
    expect((await browser.state()).contextReady).toBe(true);
  }, 900_000);
});

/**
 * A loopback Responses server over the replay core (`replayResponder`) for `scenario`; `onRequest`
 * sees each request once it is placed, and `log` holds the core's row per request.
 */
const startScenarioResponsesServer = async (
  scenario: Scenario,
  options: { model: string; onRequest: (row: ReplayRequestRow) => void },
) => {
  const responder = replayResponder({ scenario }, options.model);
  const log: ReplayRequestRow[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      const sink = (event: unknown) => response.write(`data: ${JSON.stringify(event)}\n\n`);
      const body = Buffer.concat(chunks).toString("utf8");
      void responder
        .answer(body, sink, { placed: options.onRequest }, log)
        .then(() => response.end("data: [DONE]\n\n"));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}/v1`,
    log,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

// Rewind restore plan D7: an admitted send's time from the panel's prompt POST to Pi's
// `agent_start` (and to the model's first request), 20 timed sends after one warm-up, in a fresh
// conversation per variant: no save between sends, and a save (`source_edit`, one accepted
// revision) in every turn, so each timed send follows a save. Authoring runs in its Worker
// (`boundaryMode: "worker"`, `karst start`'s default), so a revision read crosses that boundary.
// The record goes to KARST_MEASUREMENT_OUTPUT (default the OS temp directory), outside the tree.
describe.runIf(process.env.KARST_RECORD_MEASUREMENTS === "1")("admitted send cost", () => {
  const shared: (() => Promise<void>)[] = [];
  let service: RunningNodeProjectService;
  let modelsPath: string;
  let appSource: string;
  /** Each Pi stdout `agent_start` line's arrival (`performance.now()`). */
  const agentStarts: number[] = [];

  beforeAll(async () => {
    const parent = await mkdtemp(join(tmpdir(), "karst-send-cost-"));
    shared.push(() => rm(parent, { recursive: true, force: true }));
    const root = join(parent, "hello-app");
    await materializeTemplate(
      root,
      embeddedTemplate(
        "hello-app",
        `0.0.0-dev.g${"0".repeat(40)}`,
        "npm",
        "11.18.0",
        "http://127.0.0.1:1/",
        [],
        true,
        "empty",
      ),
    );
    appSource = await readFile(join(root, "src/app.tsx"), "utf8");
    const provider = await createScriptedPiResponsesProvider({ baseUrl: "http://127.0.0.1:1/v1" });
    shared.push(() => rm(provider.root, { recursive: true, force: true }));
    modelsPath = join(provider.agentDir, "models.json");
    const ambientEnv: Record<string, string | undefined> = {
      ...process.env,
      ...provider.environmentOverlay,
      KARST_PI_PRESENTATION_PROFILE: "direct",
    };
    const found = await validateProjectRoot(root, nodeProjectRootFileSystem);
    await installTestReleasePackages(root);
    // A Worker's input is data: the service reads the installed dependencies from the root.
    await installTestDependencies(root);
    service = await startNodeProjectService(
      found,
      { browserPort: await reserveLoopbackPort() },
      {
        boundaryMode: "worker",
        installedRuntimePackageRoot: TEST_RUNTIME_PACKAGE_ROOT,
        serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
        pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
        localProcessReadinessTimeoutMs:
          TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
        helmLaunch: {
          ...sourceTreeHelmLaunch(),
          responseTimeoutMs: 240_000,
          ambientEnv,
          spawn: (command, env) => {
            // The production launch: a session of the Pi Worker.
            const child = nodePiWorkerSpawn(command, env);
            let line = "";
            child.stdout.on("data", (chunk: Buffer) => {
              const at = performance.now();
              const lines = (line + chunk.toString("utf8")).split("\n");
              line = lines.pop()!;
              for (const complete of lines)
                if (complete.startsWith('{"type":"agent_start"')) agentStarts.push(at);
            });
            return child;
          },
        },
      },
    );
    shared.push(() => service.close());
    await until(
      "served bootstrap",
      async () => {
        const status = await service.status();
        return status.promotion.kind === "served" && status.application.kind === "active"
          ? status
          : undefined;
      },
      240_000,
    );
    await writeFile(
      join(found.karstDirectory, "state", "agent-provider.json"),
      `${JSON.stringify({ format: 1, harness: "pi", model: SCRIPTED_PI_RESPONSES_MODEL_REF, reasoning: "low" })}\n`,
      { mode: 0o600 },
    );
  }, 600_000);

  afterAll(async () => {
    for (const cleanup of shared.splice(0).reverse()) await cleanup().catch(() => undefined);
  });

  it("times 20 admitted sends with and without a save between them", async () => {
    const SENDS = 20;
    const served = async () => {
      const status = await service.status();
      return status.promotion.kind === "served" && status.application.kind === "active"
        ? status.promotion.acceptedRevisionId
        : undefined;
    };
    const variant = async (saves: boolean) => {
      const prompt = (turn: number) => `Timed send [${String(turn).padStart(2, "0")}].`;
      const reply = (turn: number) => `Reply [${String(turn).padStart(2, "0")}].`;
      const turns = Array.from({ length: SENDS + 1 }, (_, index) => ({
        prompt: prompt(index + 1),
        messages: [
          ...(saves
            ? [
                {
                  calls: [
                    {
                      id: `save_${String(index + 1)}`,
                      tool: "source_edit",
                      arguments: {
                        files: [
                          {
                            kind: "write",
                            path: "src/app.tsx",
                            source: `${appSource}\n// save ${String(index + 1)}\n`,
                          },
                        ],
                      },
                    },
                  ],
                },
              ]
            : []),
          { text: reply(index + 1) },
        ],
      }));
      /** The first model request of each turn (`performance.now()`). */
      const firstRequests = new Map<number, number>();
      const server = await startScenarioResponsesServer(
        { start: {}, turns },
        {
          model: SCRIPTED_PI_RESPONSES_MODEL,
          onRequest: (row) => {
            if (row.kind === "scripted" && row.position === 0 && !firstRequests.has(row.turn!))
              firstRequests.set(row.turn!, performance.now());
          },
        },
      );
      let open = true;
      cleanups.push(async () => {
        if (open) await server.close();
      });
      const models = JSON.parse(await readFile(modelsPath, "utf8")) as {
        providers: Record<string, { baseUrl: string }>;
      };
      for (const entry of Object.values(models.providers)) entry.baseUrl = server.baseUrl;
      await writeFile(modelsPath, `${JSON.stringify(models, null, 2)}\n`);
      const browser = await browserClient(service.browserUrl);
      await browser.create();
      expect(await browser.command({ type: "start" })).toMatchObject({ ok: true });
      await until(
        "conversation context ready",
        async () => {
          const current = await browser.state();
          return current.contextReady && current.contextToken !== null ? true : undefined;
        },
        60_000,
      );
      const sends: {
        turn: number;
        toAgentStartMs: number;
        toModelRequestMs: number;
        toCommandReplyMs: number;
        afterSave: boolean;
      }[] = [];
      for (let turn = 1; turn <= SENDS + 1; turn += 1) {
        const before = await served();
        const startsBefore = agentStarts.length;
        let posted = 0;
        const answer = await browser.command({ type: "prompt", message: prompt(turn) }, () => {
          posted = performance.now();
        });
        const answered = performance.now();
        expect(answer).toMatchObject({ ok: true, command: "prompt" });
        await until(
          "the reply",
          async () => {
            const state = await browser.state();
            const last = state.messages.filter((item) => item.role !== "custom").at(-1);
            return state.connection === "idle" &&
              last?.role === "assistant" &&
              JSON.stringify(last).includes(reply(turn))
              ? true
              : undefined;
          },
          120_000,
        );
        expect(agentStarts.length).toBe(startsBefore + 1);
        // Quiet before the next send: the turn's save delivered, the model idle for 750 ms.
        if (saves)
          await until(
            "the save served",
            async () => {
              const now = await served();
              return now !== undefined && now !== before ? true : undefined;
            },
            120_000,
          );
        let requests = -1;
        await until(
          "a quiet model",
          async () => {
            const count = server.log.length;
            const quiet =
              count === requests && server.log.every((row) => row.finishedAt !== undefined);
            requests = count;
            await new Promise((resolve) => setTimeout(resolve, 750));
            return quiet ? true : undefined;
          },
          60_000,
        );
        // Turn 1 is the warm-up: the chat's first launch-side work and its title request.
        if (turn > 1)
          sends.push({
            turn,
            toAgentStartMs: agentStarts[startsBefore]! - posted,
            toModelRequestMs: firstRequests.get(turn)! - posted,
            toCommandReplyMs: answered - posted,
            afterSave: saves,
          });
      }
      const state = await browser.state();
      // The candidate's `karst-revision` records: one per send, a new revision after each save.
      const recorded = (state.tree?.entries ?? []).flatMap((entry) =>
        entry.acceptedRevisionId === undefined ? [] : [entry.acceptedRevisionId],
      );
      await browser.command({ type: "stop" });
      open = false;
      await server.close();
      const stats = (key: "toAgentStartMs" | "toModelRequestMs" | "toCommandReplyMs") => {
        const sorted = sends.map((send) => send[key]).sort((a, b) => a - b);
        const rank = (q: number) => sorted[Math.ceil(q * sorted.length) - 1]!;
        return {
          medianMs: (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2,
          p95Ms: rank(0.95),
          minMs: sorted[0]!,
          maxMs: sorted.at(-1)!,
        };
      };
      return {
        saves,
        revisionRecords: recorded.length,
        distinctRevisions: new Set(recorded).size,
        agentStart: stats("toAgentStartMs"),
        modelRequest: stats("toModelRequestMs"),
        commandReply: stats("toCommandReplyMs"),
        sends,
      };
    };
    const startLoad = loadavg();
    const cpu = process.cpuUsage();
    const noSave = await variant(false);
    const withSave = await variant(true);
    const testCpu = process.cpuUsage(cpu);
    const record = join(
      process.env.KARST_MEASUREMENT_OUTPUT ?? tmpdir(),
      `send-cost-${new Date().toISOString().replaceAll(/[:.]/gu, "-")}.json`,
    );
    await writeFile(
      record,
      `${JSON.stringify(
        {
          boundaryMode: "worker",
          sends: SENDS,
          startLoad,
          endLoad: loadavg(),
          testProcessCpuMs: Math.round((testCpu.user + testCpu.system) / 1000),
          noSave,
          withSave,
        },
        null,
        2,
      )}\n`,
    );
  }, 1_800_000);
});

// Recording only: these runs exist to write fixtures, which the chat tests read.
describe.runIf(RECORD)("scripted Helm scenarios over the pinned Pi", () => {
  let harness: HelmScenarioService;
  let sink: Buffer[] = [];

  beforeAll(async () => {
    harness = await startHelmScenarioService({
      helm: false,
      // Each Pi writes into the case that launched it.
      onPiLaunch: (stdout) => {
        const target = sink;
        stdout.on("data", (chunk: Buffer) => target.push(chunk));
      },
    });
  }, 600_000);

  afterAll(async () => {
    await harness?.close();
  });

  it.each(HELM_SCENARIO_NAMES)(
    "records the %s scenario",
    async (name) => {
      const scenario = helmScenario(name);
      let held = false;
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      cleanups.push(async () => release());
      const server = await harness.arm(name, {
        steer: async () => {
          held = true;
          await released;
        },
      });
      const stdout: Buffer[] = [];
      sink = stdout;
      const browser = await browserClient(harness.service.browserUrl);
      await browser.create();
      expect(await browser.command({ type: "start" })).toMatchObject({ ok: true });
      await until(
        "conversation context ready",
        async () => {
          const current = await browser.state();
          return current.contextReady && current.contextToken !== null ? true : undefined;
        },
        30_000,
      );
      expect(await browser.command({ type: "prompt", message: scenario.prompt })).toMatchObject({
        ok: true,
        command: "prompt",
      });
      if (scenario.steer !== undefined) {
        await until(
          "held steered call",
          () => (held ? true : undefined),
          60_000,
          () => server.failure,
        );
        expect(await browser.command({ type: "steer", message: scenario.steer })).toMatchObject({
          ok: true,
          command: "steer",
        });
        release();
      }
      const settled = await until(
        "settled run",
        async () => {
          const state = await browser.state();
          const last = state.messages.filter((message) => message.role !== "custom").at(-1);
          return state.connection === "idle" &&
            last?.role === "assistant" &&
            JSON.stringify(last).includes(scenario.finalText)
            ? state
            : undefined;
        },
        240_000,
        () => server.failure,
      );
      server.assertComplete();
      expect(settled.notices.filter((notice) => notice.kind === "unknown-pi-event")).toStrictEqual(
        [],
      );
      await until(
        "agent_settled event",
        () =>
          browser.records.some(
            (record) => record.kind === "event" && record.event.type === "agent_settled",
          )
            ? true
            : undefined,
        30_000,
      );
      await writeFile(helmScenarioFixturePath(name), completePiStdout(stdout));
    },
    600_000,
  );
});
