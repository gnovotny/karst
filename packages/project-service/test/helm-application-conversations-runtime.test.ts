/**
 * Application and program chats on the real project runtime.
 * `helm-application-conversations.test.ts` proves the conversation set with fake grant, writer and
 * program ports; this file proves the runtime's wiring of those ports.
 *
 * Real: the project runtime (native folder binding, accepted history, programs, questions,
 * agent server) and its browser gateway, driven through `/__karst/conversations*` as a page
 * does. Scripted: Pi is `fake-pi-rpc.mjs`, whose tool turns this file owns through
 * `PI_FAKE_TOOL_URL`; each scripted call runs on the real agent socket with the credential the
 * launch wrote for the app chat's Pi, keyed by its session id (= the conversation id) as Pi's
 * Karst extension keys it.
 *
 * Helm's projection routes run on the same runtime: a repair's
 * revision in history, and the writer hold it takes against a folder-mode hand save.
 *
 * The cases share one runtime and one app chat and run in order.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { appendFile, chmod, cp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import {
  APPLICATION_PROJECTION_PATHS_V1,
  isApplicationProjectionPathV1,
  parseApplicationProjectionReplyV1,
  type ApplicationProjectionPathV1,
} from "@karst/helm/projection-protocol";
import { digestAgentPromptBytes } from "@karst/authoring-surface/agent-prompt-compiler";
import { encodeOperationResult } from "@karst/server-operation";

import type { ProjectHelmPort } from "../src/helm-port.js";
import { createProjectActivityBus, type ProjectActivityEventV1 } from "../src/activity.js";
import { programGenerationDirectory } from "../src/program-generation-store.js";
import { conversationStoreDirectory } from "../src/conversation-store.js";
import { agentClient, type CallResult, type PiCall } from "./helpers/pi-agent-client.js";
import {
  gatewayPort,
  openConversationTab,
  type ConversationTab,
} from "./helpers/conversation-tab.js";
import {
  cleanupLifecycle,
  lifecycleFixture,
  selectorOf,
  startRuntime,
  stop,
  waitForServed,
  type Fixture,
  type Lane,
  type Overrides,
} from "./helpers/program-lifecycle.js";

type Json = Record<string, any>;

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi-rpc.mjs", import.meta.url));
const APP_V1 = "export default function App() { return <main>one</main>; }\n";
const APP_V2 = "export default function App() { return <main>two</main>; }\n";
const EPHEMERAL_CREATE = {
  kind: "program",
  intent: "create",
  head: null,
  persistence: "ephemeral",
} as const;
const createProgram = (slug: string): PiCall => ({
  name: "source_edit",
  arguments: {
    target: { kind: "program" },
    basis: EPHEMERAL_CREATE,
    files: [
      {
        kind: "write",
        path: `karst-programs/${slug}/Row.tsx`,
        source: `export function Row(scope: { row: string }) {\n  return <b>${slug} {scope.row}</b>;\n}\n`,
      },
    ],
  },
});

/** One scripted turn: the call for each step, undefined to end the turn. */
type Turn = (
  step: number,
  results: readonly CallResult[],
) => Promise<PiCall | undefined> | PiCall | undefined;

// ---------------------------------------------------------------------------------------------
// The gateway's conversation routes as the port a tab reduces (`conversation-tab.ts`)

async function bootstrapClient(base: string): Promise<string> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const html = await (await fetch(base)).text();
      const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
      if (payload === undefined) throw new Error("project bootstrap is absent");
      return (JSON.parse(payload) as { readonly browserClientId: string }).browserClientId;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// One runtime, one app chat

let fixture: Fixture;
/** The runtime's dependencies, kept for a restart on the same project. */
let overrides: Overrides;
let lane: Lane;
let bridge: Server;
let tab: ConversationTab;
let port: ProjectHelmPort;
let conversation: string;
/** The program chat the program chats' first case linked, for the restart cases. */
let linkedProgram: { readonly chat: string; readonly program: string } | undefined;
const turns: Turn[] = [];
/** Every scripted call's result, in call order. */
const results: CallResult[] = [];
/** Each Pi launch's MCP client file, by the launch's `--session-id`. */
const launches = new Map<string, string>();
/** Each Pi launch's `--system-prompt`, by the launch's `--session-id`. */
const prompts = new Map<string, string>();
const clients = new Map<string, Awaited<ReturnType<typeof agentClient>>>();
/** The runtime's project activity, from the first attach on. */
const activity = createProjectActivityBus();
const attached: Extract<ProjectActivityEventV1, { kind: "agent-attached" }>[] = [];
activity.subscribe((event) => {
  if (event.kind === "agent-attached") attached.push(event);
});
/** Each `agent-editing` event's `editing`: a service conversation's hold of the writer began or ended. */
const editing: boolean[] = [];
activity.subscribe((event) => {
  if (event.kind === "agent-editing") editing.push(event.editing);
});
/** Each library swap the runtime ran after its call returned (a deferred one). */
const deferredSwaps: unknown[] = [];
activity.subscribe((event) => {
  if (
    event.kind === "note" &&
    event.component === "library-swap" &&
    event.message.startsWith("deferred")
  )
    deferredSwaps.push(event.detail);
});
let sends = 0;

/** A page's POST to a Helm route with the tab's client; a projection route's reply is parsed. */
async function pagePost(path: string, body: unknown): Promise<{ status: number; body: Json }> {
  const response = await fetch(new URL(path, lane.runtime.browserUrl), {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      origin: new URL(lane.runtime.browserUrl).origin,
      "content-type": "application/json",
      [PROJECT_BROWSER_CLIENT_HEADER]: tab.clientId,
    },
  });
  const value = (await response.json()) as unknown;
  return {
    status: response.status,
    body: (isApplicationProjectionPathV1(path)
      ? parseApplicationProjectionReplyV1(path, value)
      : value) as Json,
  };
}

async function until(
  label: string,
  probe: () => boolean | Promise<boolean>,
  timeoutMs = 90_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await probe())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The client of the conversation's current launch (a relaunch writes a new credential). */
async function clientFor(sessionId: string) {
  const path = launches.get(sessionId);
  if (path === undefined) throw new Error(`no Pi launch of ${sessionId}`);
  const key = `${sessionId}:${path}`;
  let client = clients.get(key);
  if (client === undefined) {
    client = await agentClient(join(dirname(path), "mcp-client.json"), sessionId);
    clients.set(key, client);
  }
  return client;
}

beforeAll(async () => {
  let current: Turn = () => undefined;
  const turnResults: CallResult[] = [];
  bridge = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on(
      "end",
      () =>
        void (async () => {
          const session = new URL(request.url ?? "/", "http://bridge").searchParams.get("session")!;
          const payload = JSON.parse(body) as {
            phase: string;
            step?: number;
            name?: string;
            arguments?: Json;
          };
          let reply: unknown;
          if (payload.phase === "next") {
            if (payload.step === 0) {
              current = turns.shift() ?? (() => undefined);
              turnResults.splice(0);
            }
            const call = await current(payload.step!, turnResults);
            reply = call === undefined ? { end: {} } : { call };
          } else {
            const result = await (await clientFor(session)).call(payload.name!, payload.arguments!);
            results.push(result);
            turnResults.push(result);
            reply = result.value;
          }
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify(reply));
        })().catch((error: unknown) => {
          response.writeHead(500).end(String(error));
        }),
    );
  });
  await new Promise<void>((resolve) => bridge.listen(0, "127.0.0.1", resolve));
  const toolUrl = `http://127.0.0.1:${String((bridge.address() as AddressInfo).port)}/`;

  fixture = await lifecycleFixture(
    { "src/app.tsx": APP_V1 },
    { agent: { protocols: ["source-edit"] } },
  );
  overrides = {
    activity,
    helmLaunch: {
      preferences: {
        read: async () => ({
          harness: "pi",
          model: "fake/fake-model",
          reasoning: "low",
        }),
        replace: async () => undefined,
      },
      ambientEnv: { PATH: process.env.PATH, HOME: fixture.project.root },
      spawn: (command, env) => {
        const sessionId = command.argv[command.argv.indexOf("--session-id") + 1]!;
        launches.set(sessionId, env.KARST_PI_MCP_CONFIG!);
        // The launch file holds the prompt only while its launch directory exists.
        prompts.set(
          sessionId,
          readFileSync(command.argv[command.argv.indexOf("--system-prompt") + 1]!, "utf8"),
        );
        return spawn(process.execPath, [FAKE_PI, ...command.argv], {
          cwd: command.cwd,
          env: {
            ...env,
            PI_FAKE_TOOL_URL: `${toolUrl}?session=${encodeURIComponent(sessionId)}`,
            PI_FAKE_SCENARIO: JSON.stringify({
              initialThinkingLevel: "off",
              availableThinkingLevels: ["off"],
            }),
          },
          stdio: ["pipe", "pipe", "pipe"],
        });
      },
      piExtensionPath: () => "/opt/karst/pi-mcp-extension.js",
      stopGraceMs: 300,
    },
  };
  lane = await startRuntime(fixture, overrides);
  // `expect.poll` is unavailable outside a test.
  await until(
    "the first serving",
    async () => (await lane.runtime.status()).delivery.kind === "served",
  );
  port = gatewayPort(lane.runtime.browserUrl);
  tab = await openConversationTab(port, await bootstrapClient(lane.runtime.browserUrl));
  const created = await port.create(tab.clientId, {
    id: "create-1",
    kind: "app",
    name: "orders-chat",
    route: "agent",
  });
  if (!created.ok) throw new Error(JSON.stringify(created.error));
  conversation = created.conversationId;
  await until("the app chat's snapshot", () => tab.has(conversation));
}, 300_000);

afterAll(async () => {
  for (const client of clients.values()) client.close();
  tab?.close();
  await cleanupLifecycle();
  await new Promise<void>((resolve) =>
    bridge === undefined ? resolve() : bridge.close(() => resolve()),
  );
}, 120_000);

const settledTurns = (id = conversation) =>
  tab.records.filter(
    (record) =>
      record.conversationId === id &&
      record.kind === "event" &&
      record.event.type === "agent_settled",
  ).length;

/** Send one message on a chat (the app chat by default); resolves once admitted, returning the turn's settlement. */
async function send(message: string, turn: Turn, id = conversation): Promise<() => Promise<void>> {
  const before = settledTurns(id);
  turns.push(turn);
  const sent = await port.command(tab.clientId, id, {
    id: `send-${String(++sends)}`,
    command: { type: "send", message },
  });
  expect(sent, JSON.stringify(sent)).toMatchObject({
    ok: true,
    command: "send",
    data: { queued: false },
  });
  return async () => {
    await expect.poll(() => settledTurns(id), { timeout: 60_000 }).toBeGreaterThan(before);
  };
}

/** Answer an open question as the page does. */
async function answer(questionId: string, value: unknown): Promise<unknown> {
  const encoded = encodeOperationResult(value);
  if (!encoded.ok) throw new Error(encoded.failure.reason);
  const response = await fetch(
    new URL(
      `/__karst/program/questions/${encodeURIComponent(questionId)}/submit`,
      lane.runtime.browserUrl,
    ),
    {
      method: "POST",
      headers: {
        origin: new URL(lane.runtime.browserUrl).origin,
        "content-type": "application/json",
        [PROJECT_BROWSER_CLIENT_HEADER]: tab.clientId,
      },
      body: JSON.stringify({ mountId: "chat", encodedValue: encoded.encoded }),
    },
  );
  return response.json();
}

/** Helm's catalogue, as the page's GET reads it. */
async function catalogue(): Promise<Json[]> {
  const listed = await fetch(new URL("/__karst/conversations", lane.runtime.browserUrl), {
    headers: { [PROJECT_BROWSER_CLIENT_HEADER]: tab.clientId },
  });
  return ((await listed.json()) as { sessions: Json[] }).sessions;
}

/** The steps of a turn that makes `calls` in order and ends. */
const script =
  (...calls: ((results: readonly CallResult[]) => PiCall)[]): Turn =>
  (step, turnResults) =>
    calls[step]?.(turnResults);

describe("application chats on the real runtime", () => {
  it("lists the program the app chat created until it ends", async () => {
    const settled = await send(
      "make a row",
      script(() => createProgram("rows")),
    );
    await settled();
    const created = results.at(-1) as CallResult;
    expect(created, JSON.stringify(created)).toMatchObject({
      isError: false,
      value: { status: "saved", persistence: "ephemeral" },
    });

    // Creation is attributed to the chat's Pi session key, so the chat's state lists the program.
    const programId = created.value.target.programId as string;
    await expect
      .poll(() => tab.state(conversation).programs, { timeout: 30_000 })
      .toEqual([programId]);
    // Ending the program drops it.
    const ended = await lane.runtime.programLifetimes!.end(programId as never, "discarded");
    expect(ended, JSON.stringify(ended)).toMatchObject({ ok: true, persistence: "ephemeral" });
    await expect.poll(() => tab.state(conversation).programs, { timeout: 30_000 }).toEqual([]);
  }, 120_000);

  it("opens the app chat's chat-placed await_program question in its own conversation and refuses the workspace placement", async () => {
    let asked!: () => void;
    const askedChat = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const settled = await send(
      "ask me",
      script(
        () => createProgram("form"),
        (turnResults) => ({
          name: "await_program",
          arguments: {
            programId: turnResults[0]!.value.target.programId,
            result: "string",
            placement: "workspace",
          },
        }),
        (turnResults) => {
          asked();
          return {
            name: "await_program",
            arguments: { programId: turnResults[0]!.value.target.programId, result: "string" },
          };
        },
      ),
    );
    await askedChat;
    const question = await expect
      .poll(() => tab.state(conversation).openQuestions, { timeout: 30_000 })
      .toHaveLength(1)
      .then(() => tab.state(conversation).openQuestions[0]!);
    const [form, workspace] = results.slice(-2) as [CallResult, CallResult];
    expect(workspace).toMatchObject({
      isError: true,
      value: {
        reason: "KST_QUESTION_REQUEST_INVALID",
        repair: { id: "fix-question-request", params: { reason: "placement" } },
      },
    });
    expect(question).toMatchObject({
      sessionId: conversation,
      programId: form.value.target.programId,
      placement: "chat",
    });
    expect(
      tab.records
        .filter((record) => record.kind === "action" && record.action.type === "question-opened")
        .map((record) => record.conversationId),
    ).toEqual([conversation]);

    // The page answers in the chat; the tool call returns the answer and the turn settles.
    expect(await answer(question.questionId, "yes")).toEqual({ ok: true });
    await settled();
    expect(results.at(-1)).toMatchObject({ name: "await_program", isError: false });
    expect(tab.state(conversation).openQuestions).toEqual([]);
  }, 120_000);

  it("holds a human save while the app chat's turn runs and accepts it once the turn settles", async () => {
    await expect
      .poll(async () => (await lane.runtime.status()).bindingMode, { timeout: 30_000 })
      .toBe("filesystem-writer");
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const turnStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const settled = await send("wait", async () => {
      started();
      await held;
      return undefined;
    });
    await turnStarted;
    expect((await lane.runtime.status()).bindingMode).toBe("agent-writer");
    // Helm's edit lock: the browser status names it, and a new projection write saves nothing.
    expect(editing.at(-1)).toBe(true);
    expect(
      await pagePost("/__karst/history/commands", {
        kind: "read_history",
        query: { kind: "status" },
      }),
    ).toMatchObject({ status: 200, body: { value: { status: { agentEditing: true } } } });
    const graph = await pagePost(APPLICATION_PROJECTION_PATHS_V1.graph, {});
    expect(
      await pagePost(APPLICATION_PROJECTION_PATHS_V1.write, {
        requestId: "during-turn",
        basis: graph.body.basis,
        operations: [{ kind: "member.tag", node: "decl:app#App", area: "orders" }],
      }),
    ).toMatchObject({
      status: 409,
      body: { diagnostics: [{ code: "KST_HELM_EDIT_DURING_AGENT_TURN" }] },
    });

    // The human saves while the turn runs: the paused folder binding accepts nothing. Outside a
    // turn the same save was accepted in about 130 ms (measured on this file), so 1.5 s suffices.
    const before = lane.history.accepted()!;
    await writeFile(join(fixture.project.root, "src/app.tsx"), APP_V2);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(lane.history.accepted()!.acceptedRecordId).toBe(before.acceptedRecordId);

    // The source watcher's rebuilt Helm waits for the turn too: a library revision accepted
    // inside it would end the turn's streaming previews and reload the page.
    const overlay = join(fixture.project.root, "helm-overlay");
    for (const library of ["helm", "catalog"])
      await cp(
        join(fixture.project.root, "node_modules/karst/dist", library),
        join(overlay, "dist", library),
        { recursive: true },
      );
    await appendFile(join(overlay, "dist/helm/index.js"), "\nexport const rebuilt = 1;\n");
    expect(await lane.runtime.swapInstalledLibraries({ overlayRoot: overlay })).toMatchObject({
      outcome: "deferred",
    });
    expect(lane.history.accepted()!.acceptedRecordId).toBe(before.acceptedRecordId);

    // The turn settles: the writer hold ends and the saved file is accepted.
    release();
    await settled();
    await expect
      .poll(async () => (await lane.runtime.status()).bindingMode, { timeout: 30_000 })
      .toBe("filesystem-writer");
    expect(editing.at(-1)).toBe(false);
    await expect
      .poll(() => deferredSwaps.at(-1), { timeout: 60_000 })
      .toMatchObject({ outcome: "accepted", libraries: ["helm"], servingOverlayRoot: overlay });
    await waitForServed(lane, before.head.seq + 2);
    const loaded = await lane.history.loadAcceptedRevision(lane.history.accepted()!);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(
      new TextDecoder().decode(
        loaded.material.source.files.find((file) => file.path === "src/app.tsx")!.bytes,
      ),
    ).toBe(APP_V2);

    // A Helm Helm chat attaches without entering the agent writer: between its turns the
    // folder binding stays the filesystem writer.
    const dev = await port.create(tab.clientId, { id: "create-dev", kind: "helm" });
    if (!dev.ok) throw new Error(JSON.stringify(dev.error));
    await until("the Helm chat's snapshot", () => tab.has(dev.conversationId));
    await (
      await send("hello", () => undefined, dev.conversationId)
    )();
    // The turn's hold ends once its tool work drained; the chat keeps its attachment.
    await expect
      .poll(async () => (await lane.runtime.status()).bindingMode, { timeout: 30_000 })
      .toBe("filesystem-writer");
    expect(tab.state(dev.conversationId)).toMatchObject({
      connection: "idle",
      attachment: "browser",
    });
  }, 120_000);

  it("grants the row's policy and restarts an idle chat whose reopen changed it before the next turn", async () => {
    const history = (): PiCall => ({
      name: "read_history",
      arguments: { query: { kind: "status" } },
    });
    const reduced = await port.create(tab.clientId, {
      id: "create-reduced",
      kind: "app",
      name: "reduced-chat",
      route: "agent",
      policy: "reduced",
    });
    if (!reduced.ok) throw new Error(JSON.stringify(reduced.error));
    const chat = reduced.conversationId;
    await until("the reduced chat's snapshot", () => tab.has(chat));
    await (
      await send("history", script(history), chat)
    )();
    // The reduced grant omits the history tools; the agent server refuses them.
    expect(results.at(-1)).toMatchObject({
      isError: true,
      value: {
        reason: "KST_TOOL_OUTSIDE_CONVERSATION_GRANT",
        repair: {
          id: "use-conversation-tools",
          params: { tool: "read_history", preset: "reduced" },
        },
      },
    });
    const launched = launches.get(chat);

    // Reopened without a policy, the idle chat restarts before its next turn with the default grant.
    expect(
      await port.create(tab.clientId, {
        id: "create-default",
        kind: "app",
        name: "reduced-chat",
        route: "agent",
      }),
    ).toMatchObject({ ok: true, conversationId: chat });
    await (
      await send("history again", script(history), chat)
    )();
    expect(launches.get(chat)).not.toBe(launched);
    expect(results.at(-1)).toMatchObject({ name: "read_history", isError: false });
  }, 120_000);
});

const rowSource = (label: string) =>
  `export function Row(scope: { row: string }) {\n  return <i>${label} {scope.row}</i>;\n}\n`;
const write = (programId: string, label: string, target?: Json): PiCall => ({
  name: "source_edit",
  arguments: {
    ...(target === undefined ? {} : { target }),
    files: [
      { kind: "write", path: `karst-programs/${programId}/Row.tsx`, source: rowSource(label) },
    ],
  },
});

describe("program chats on the real runtime", () => {
  let program: string;
  let chat: string;
  /** The form the program chat created; answering its question releases it. */
  let subform: string;

  it("opens one conversation per program and runs its sends with the program grant and targets", async () => {
    const made = await send(
      "make a board",
      script(() => createProgram("board")),
    );
    await made();
    program = results.at(-1)!.value.target.programId as string;
    const opened = await port.create(tab.clientId, {
      id: "program-create-1",
      kind: "program",
      programId: program,
    });
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    chat = opened.conversationId;
    await until("the program chat's snapshot", () => tab.has(chat));
    expect(
      await port.create(tab.clientId, {
        id: "program-create-2",
        kind: "program",
        programId: program,
      }),
    ).toEqual(opened);
    expect(
      await port.create(tab.clientId, {
        id: "program-create-3",
        kind: "program",
        programId: "never-made",
      }),
    ).toMatchObject({ ok: false, error: { code: "KST_PROGRAM_HEAD_CONFLICT" } });
    expect(launches.has(chat)).toBe(false);

    const settled = await send(
      "edit it",
      script(
        () => write(program, "own"),
        () => createProgram("subform"),
        (turnResults) =>
          write(turnResults[1]!.value.target.programId as string, "repaired", {
            kind: "program",
            programId: turnResults[1]!.value.target.programId,
          }),
        () => write("unrelated", "foreign", { kind: "program", programId: "unrelated" }),
        () => ({
          name: "source_edit",
          arguments: {
            target: { kind: "project" },
            files: [
              {
                kind: "write",
                path: "src/app.tsx",
                source: "export default function App() { return <main>three</main>; }\n",
              },
            ],
          },
        }),
        () => ({ name: "read_history", arguments: { query: { kind: "status" } } }),
      ),
      chat,
    );
    await settled();
    expect(launches.has(chat)).toBe(true);
    // Authoring posted the link Helm made as a `program-links` event before the link's reply
    // (R1, R3), so the next catalogue lists the program's row from serving's copy, unpolled.
    expect(await catalogue()).toContainEqual(
      expect.objectContaining({ id: chat, owner: { kind: "program", programId: program } }),
    );
    linkedProgram = { chat, program };
    const [own, form, repaired, foreign, project, history] = results.slice(-6) as CallResult[];
    subform = form!.value.target.programId as string;
    // An omitted target is the conversation's own program.
    expect(own, JSON.stringify(own)).toMatchObject({
      isError: false,
      value: { status: "saved", target: { kind: "program", programId: program } },
    });
    // A form it creates is its own to repair.
    expect(form, JSON.stringify(form)).toMatchObject({
      isError: false,
      value: { status: "saved", persistence: "ephemeral" },
    });
    expect(repaired, JSON.stringify(repaired)).toMatchObject({
      isError: false,
      value: { status: "saved" },
    });
    expect(foreign).toMatchObject({
      isError: false,
      value: {
        outcome: "refused",
        diagnostics: [
          {
            code: "KST_TARGET_OUTSIDE_PROGRAM_GRANT",
            repair: {
              id: "use-program-conversation-tools",
              params: {
                reason: "target-not-granted",
                programId: program,
                tool: "source_edit",
                target: { kind: "program", programId: "unrelated" },
              },
            },
          },
        ],
      },
    });
    // The project target is granted by default (agent.programChatProjectSource).
    expect(project, JSON.stringify(project)).toMatchObject({
      isError: false,
      value: { status: "saved", target: { kind: "project" } },
    });
    expect(history).toMatchObject({
      isError: true,
      value: {
        reason: "KST_TOOL_OUTSIDE_CONVERSATION_GRANT",
        repair: { params: { tool: "read_history", preset: "program" } },
      },
    });
    // A chat turn is not a generation run: nothing records a run or a failure.
    expect(
      (await lane.runtime.programGeneration!.status({ programId: program as never })).run ?? null,
    ).toBeNull();
  }, 180_000);

  it("points a write its program cannot take at the project target: an area write, and an update of an id application_read returned", async () => {
    const madeInProject = await send(
      "make a collection in the project",
      script(() => ({
        name: "application_write",
        arguments: {
          target: { kind: "project" },
          operations: [
            {
              kind: "instance.create",
              template: { library: "Collection" },
              fills: {
                name: { kind: "literal", value: "ledgers" },
                fields: { kind: "literal", value: { name: { type: "text", required: true } } },
                title: { kind: "literal", value: "name" },
              },
              placement: { kind: "new-module", path: "src/collections/ledgers.ts" },
            },
          ],
        },
      })),
      chat,
    );
    await madeInProject();
    const made = results.at(-1)!;
    expect(made.value, JSON.stringify(made)).toMatchObject({
      status: "saved",
      target: { kind: "project" },
    });
    const instance = made.value.entries[0].instance.id as string;
    const settled = await send(
      "write without naming a target",
      script(
        () => ({ name: "application_read", arguments: {} }),
        () => ({
          name: "application_write",
          arguments: { operations: [{ kind: "area.create", slug: "billing" }] },
        }),
        () => ({
          name: "application_write",
          arguments: {
            operations: [{ kind: "instance.update", id: instance, changes: { fills: {} } }],
          },
        }),
      ),
      chat,
    );
    await settled();
    const [read, area, update] = results.slice(-3) as CallResult[];
    expect(JSON.stringify(read!.value), JSON.stringify(read)).toContain(instance);
    const hint = 'target: {kind: "project"}';
    expect(area!.value, JSON.stringify(area)).toMatchObject({
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_SOURCE_REQUEST_INVALID",
          message: expect.stringContaining(hint),
          repair: {
            params: { reason: "unsupported-operation", field: "operations[0]", expected: hint },
          },
        },
      ],
    });
    expect(update!.value, JSON.stringify(update)).toMatchObject({
      status: "refused",
      target: { kind: "program", programId: program },
      diagnostics: [
        { code: "KST_TEMPLATE_INSTANCE_NOT_FOUND", message: expect.stringContaining(hint) },
      ],
    });
  }, 180_000);

  it("asks an application-sent turn's question in the program's conversation and refuses workspace", async () => {
    let asked!: () => void;
    const askedChat = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const settled = await send(
      "ask me",
      script(
        () => ({
          name: "await_program",
          arguments: { programId: subform, result: "string", placement: "workspace" },
        }),
        () => {
          asked();
          return {
            name: "await_program",
            arguments: { programId: subform, result: "string", placement: "dialog" },
          };
        },
      ),
      chat,
    );
    await askedChat;
    await expect.poll(() => tab.state(chat).openQuestions, { timeout: 30_000 }).toHaveLength(1);
    const question = tab.state(chat).openQuestions[0]!;
    expect(results.at(-1)).toMatchObject({
      isError: true,
      value: {
        reason: "KST_QUESTION_REQUEST_INVALID",
        repair: { params: { reason: "placement" } },
      },
    });
    expect(question).toMatchObject({ sessionId: chat, programId: subform, placement: "dialog" });
    expect(await answer(question.questionId, "yes")).toEqual({ ok: true });
    await settled();
    expect(results.at(-1)).toMatchObject({ name: "await_program", isError: false });
    // The chat created the form, so its answer ended it.
    await expect
      .poll(
        async () => (await lane.runtime.programGeneration!.status({ programId: subform })).head,
        { timeout: 30_000 },
      )
      .toBeNull();
  }, 120_000);

  it("refuses its own program and another chat's program as forms; an answer ends only a form the asking chat created", async () => {
    const madeLedger = await send(
      "make a ledger",
      script(() => createProgram("ledger")),
    );
    await madeLedger();
    const ledger = results.at(-1)!.value.target.programId as string;
    const refusals = await send(
      "ask with them",
      script(
        () => createProgram("chatform"),
        () => ({ name: "await_program", arguments: { programId: program, result: "string" } }),
        () => ({ name: "await_program", arguments: { programId: ledger, result: "string" } }),
      ),
      chat,
    );
    await refusals();
    const [made, own, foreign] = results.slice(-3) as CallResult[];
    const chatform = made!.value.target.programId as string;
    for (const [refused, refusedProgram] of [
      [own, program],
      [foreign, ledger],
    ] as const) {
      expect(refused, JSON.stringify(refused)).toMatchObject({
        isError: true,
        value: {
          reason: "KST_TARGET_OUTSIDE_PROGRAM_GRANT",
          repair: {
            id: "use-program-conversation-tools",
            params: {
              reason: "target-not-granted",
              programId: program,
              tool: "await_program",
              target: { kind: "program", programId: refusedProgram },
            },
          },
        },
      });
    }
    expect(tab.state(chat).openQuestions).toEqual([]);

    // The app chat asks with the program chat's form: answering it leaves the form live.
    let asked!: () => void;
    const askedChat = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const settledAsk = await send(
      "ask with their form",
      script(() => {
        asked();
        return { name: "await_program", arguments: { programId: chatform, result: "string" } };
      }),
    );
    await askedChat;
    await expect
      .poll(() => tab.state(conversation).openQuestions, { timeout: 30_000 })
      .toHaveLength(1);
    expect(await answer(tab.state(conversation).openQuestions[0]!.questionId, "no")).toEqual({
      ok: true,
    });
    await settledAsk();
    expect(results.at(-1)).toMatchObject({ name: "await_program", isError: false });
    // A release would land right after the answer; 1.5 s leaves it ample time.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await lane.runtime.programGeneration!.status({ programId: chatform })).toMatchObject({
      persistence: "ephemeral",
      head: expect.any(String),
    });
  }, 180_000);

  it("a generation run refuses await_program KST_QUESTION_REQUEST_INVALID non-interactive and saves to a form it created; the program create kind opens a record-only program", async () => {
    const generation = lane.runtime.programGeneration!;
    let opened: unknown;
    turns.push(
      script(
        () => ({ name: "await_program", arguments: { programId: "drafted", result: "string" } }),
        () => createProgram("runform"),
        (turnResults) =>
          write(turnResults[1]!.value.target.programId as string, "run form", {
            kind: "program",
            programId: turnResults[1]!.value.target.programId,
          }),
        () => write("drafted", "drafted"),
      ),
    );
    const original = turns[turns.length - 1]!;
    // Before its first save the program has only its generation record.
    turns[turns.length - 1] = async (step, turnResults) => {
      if (step === 0)
        opened = await port.create(tab.clientId, {
          id: "program-create-run",
          kind: "program",
          programId: "drafted",
        });
      return original(step, turnResults);
    };
    const started = await generation.generate({
      origin: "application",
      programId: "drafted",
      prompt: "build the drafted program",
    });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true, programId: "drafted" });
    await expect
      .poll(async () => (await generation.status({ programId: "drafted" })).run?.status, {
        timeout: 90_000,
      })
      .not.toBe("running");
    const status = await generation.status({ programId: "drafted" });
    expect(status.run, JSON.stringify({ status, results: results.slice(-4) })).toMatchObject({
      status: "settled",
    });
    const [asked, form, formWrite, own] = results.slice(-4) as CallResult[];
    expect(opened).toMatchObject({ ok: true, conversationId: expect.any(String) });
    expect(asked).toMatchObject({
      isError: true,
      value: {
        reason: "KST_QUESTION_REQUEST_INVALID",
        repair: { params: { reason: "non-interactive" } },
      },
    });
    expect(form, JSON.stringify(form)).toMatchObject({
      isError: false,
      value: { status: "saved", persistence: "ephemeral" },
    });
    expect(formWrite, JSON.stringify(formWrite)).toMatchObject({
      isError: false,
      value: {
        status: "saved",
        target: { kind: "program", programId: form!.value.target.programId },
      },
    });
    expect(own, JSON.stringify(own)).toMatchObject({
      isError: false,
      value: { status: "saved", target: { kind: "program", programId: "drafted" } },
    });
  }, 180_000);

  it("an interactive run asks in its program's conversation with its run id, reports asking, and continues with the answer", async () => {
    const generation = lane.runtime.programGeneration!;
    const opened = await port.create(tab.clientId, {
      id: "program-create-ask",
      kind: "program",
      programId: "drafted",
    });
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    const draftedChat = opened.conversationId;
    await until("the drafted chat's snapshot", () => tab.has(draftedChat));
    let asked!: () => void;
    const askedRun = new Promise<void>((resolve) => {
      asked = resolve;
    });
    let form = "";
    turns.push(
      script(
        () => createProgram("askform"),
        (turnResults) => {
          form = turnResults[0]!.value.target.programId as string;
          asked();
          return {
            name: "await_program",
            arguments: { programId: form, result: "string", placement: "dialog" },
          };
        },
        () => write("drafted", "after the answer"),
      ),
    );
    const started = await generation.generate({
      origin: "application",
      programId: "drafted",
      prompt: "a refund form",
      interactive: true,
    });
    if (!started.ok) throw new Error(JSON.stringify(started));
    await askedRun;
    await expect
      .poll(() => tab.state(draftedChat).openQuestions, { timeout: 30_000 })
      .toHaveLength(1);
    const question = tab.state(draftedChat).openQuestions[0]!;
    expect(question).toMatchObject({
      sessionId: draftedChat,
      programId: form,
      placement: "dialog",
      runId: started.runId,
    });
    expect(await generation.status({ programId: "drafted" })).toMatchObject({
      asking: true,
      run: { runId: started.runId, status: "running" },
    });
    expect(await answer(question.questionId, "Damaged item")).toEqual({ ok: true });
    await expect
      .poll(async () => (await generation.status({ programId: "drafted" })).run?.status, {
        timeout: 90_000,
      })
      .not.toBe("running");
    const status = await generation.status({ programId: "drafted" });
    expect(status, JSON.stringify({ status, results: results.slice(-3) })).toMatchObject({
      asking: false,
      run: { runId: started.runId, status: "settled" },
    });
    const [, reply, own] = results.slice(-3) as CallResult[];
    expect(reply).toMatchObject({
      name: "await_program",
      isError: false,
      value: { status: "answered", value: "Damaged item" },
    });
    expect(own, JSON.stringify(own)).toMatchObject({
      isError: false,
      value: { status: "saved", target: { kind: "program", programId: "drafted" } },
    });
    expect(tab.state(draftedChat).openQuestions).toEqual([]);
  }, 180_000);

  it("holds a human save while a program chat's turn runs and accepts it between turns", async () => {
    await expect
      .poll(async () => (await lane.runtime.status()).bindingMode, { timeout: 30_000 })
      .toBe("filesystem-writer");
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const turnStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const settled = await send(
      "wait",
      async () => {
        started();
        await held;
        return undefined;
      },
      chat,
    );
    await turnStarted;
    expect((await lane.runtime.status()).bindingMode).toBe("agent-writer");
    const before = lane.history.accepted()!;
    const human = "export default function App() { return <main>four</main>; }\n";
    await writeFile(join(fixture.project.root, "src/app.tsx"), human);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(lane.history.accepted()!.acceptedRecordId).toBe(before.acceptedRecordId);
    release();
    await settled();
    await expect
      .poll(async () => (await lane.runtime.status()).bindingMode, { timeout: 30_000 })
      .toBe("filesystem-writer");
    await waitForServed(lane, before.head.seq + 1);
    const loaded = await lane.history.loadAcceptedRevision(lane.history.accepted()!);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    expect(
      new TextDecoder().decode(
        loaded.material.source.files.find((file) => file.path === "src/app.tsx")!.bytes,
      ),
    ).toBe(human);
  }, 120_000);

  it("names every launch's conversation, preset and prompt on its agent-attached event and keeps the prompt under logs/agent-prompts", async () => {
    // The two grant paths differ: the app chat's development-derived prompt and the program chat's.
    const [application, programChat] = [prompts.get(conversation), prompts.get(chat)];
    expect(typeof application).toBe("string");
    expect(typeof programChat).toBe("string");
    expect(application).not.toBe(programChat);
    for (const [conversationId, prompt] of prompts) {
      const copy = join(
        fixture.project.karstDirectory,
        "logs",
        "agent-prompts",
        `${digestAgentPromptBytes(prompt).slice("sha256:".length)}.md`,
      );
      expect((await readFile(copy)).equals(Buffer.from(prompt, "utf8"))).toBe(true);
      expect(attached).toContainEqual(
        expect.objectContaining({
          conversation: conversationId,
          // Every conversation here attaches with the project's instruction set.
          instructionSet: [],
          promptDigest: digestAgentPromptBytes(prompt),
        }),
      );
    }
    // Every attach is a service conversation's, and each preset launched here names itself.
    expect(attached.every((event) => event.conversation !== undefined)).toBe(true);
    expect(new Set(attached.map((event) => event.preset))).toEqual(
      new Set(["standard", "reduced", "program"]),
    );
    expect(attached.find((event) => event.conversation === chat)?.preset).toBe("program");
  });
});

describe("Helm projection routes on the real runtime", () => {
  const post = (path: ApplicationProjectionPathV1, body: unknown) => pagePost(path, body);
  const acceptedSource = async (path: string) => {
    const loaded = await lane.history.loadAcceptedRevision(lane.history.accepted()!);
    if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
    const file = loaded.material.source.files.find((entry) => entry.path === path);
    return file === undefined ? undefined : new TextDecoder().decode(file.bytes);
  };
  const bindingMode = async () => (await lane.runtime.status()).bindingMode;
  /** The first case's save: its request, the revision it saved after, and its reply. */
  let tagApp: {
    readonly request: Json;
    readonly before: NonNullable<ReturnType<Lane["history"]["accepted"]>>;
    readonly saved: Json;
  };

  it("lists and reads the accepted source without launching Pi", async () => {
    const launched = launches.size;
    const listed = await post(APPLICATION_PROJECTION_PATHS_V1.sourceList, {});
    expect(listed, JSON.stringify(listed.body)).toMatchObject({
      status: 200,
      body: { protocolRevision: 2, outcome: "listed", nextCursor: null },
    });
    expect(listed.body.files).toContainEqual(expect.objectContaining({ path: "src/app.tsx" }));
    const read = await post(APPLICATION_PROJECTION_PATHS_V1.sourceRead, { path: "src/app.tsx" });
    expect(read, JSON.stringify(read.body)).toMatchObject({
      status: 200,
      body: { outcome: "read", rows: [{ path: "src/app.tsx", startLine: 1, endOfFile: true }] },
    });
    expect(read.body.rows[0].text).toBe(await acceptedSource("src/app.tsx"));
    expect(
      await post(APPLICATION_PROJECTION_PATHS_V1.sourceRead, { path: "src/none.tsx" }),
    ).toMatchObject({
      status: 409,
      body: { diagnostics: [{ code: "KST_SOURCE_PATH_CONFLICT" }] },
    });
    expect(launches.size).toBe(launched);
  });

  it("saves a member.tag as the next accepted revision, writes it to the folder and releases the writer", async () => {
    await expect.poll(bindingMode, { timeout: 30_000 }).toBe("filesystem-writer");
    const graph = await post(APPLICATION_PROJECTION_PATHS_V1.graph, {});
    expect(graph).toMatchObject({ status: 200, body: { outcome: "graph" } });
    const elements = async () =>
      (
        await post(APPLICATION_PROJECTION_PATHS_V1.read, {
          request: { node: "decl:app#App", elements: true },
        })
      ).body.result.elements;
    const [main] = await elements();
    const before = lane.history.accepted()!;
    const request = {
      requestId: "tag-app",
      basis: graph.body.basis,
      operations: [{ kind: "member.tag", node: "decl:app#App", area: "orders" }],
    };
    const saved = await post(APPLICATION_PROJECTION_PATHS_V1.write, request);
    tagApp = { request, before, saved };
    expect(saved, JSON.stringify(saved.body)).toMatchObject({
      status: 200,
      body: {
        outcome: "saved",
        application: { entries: [{ index: 0, outcome: "changed", area: "orders", rule: "tag" }] },
      },
    });
    expect(lane.history.accepted()!.head.seq).toBe(before.head.seq + 1);
    expect(await acceptedSource("src/app.tsx")).toContain("@area orders");
    await expect.poll(bindingMode, { timeout: 30_000 }).toBe("filesystem-writer");
    await expect
      .poll(() => readFile(join(fixture.project.root, "src/app.tsx"), "utf8"), { timeout: 30_000 })
      .toContain("@area orders");
    // The graph reads the saved head: App is in Orders.
    expect((await post(APPLICATION_PROJECTION_PATHS_V1.graph, {})).body.graph.rows).toContainEqual(
      expect.objectContaining({ id: "decl:app#App", area: "orders" }),
    );
    // A selection made before the save follows it to the element the saved head lists.
    const [next] = await elements();
    expect(next.address.rosterId).not.toBe(main.address.rosterId);
    expect(
      await post(APPLICATION_PROJECTION_PATHS_V1.rebase, {
        to: saved.body.basis,
        addresses: [main.address],
      }),
    ).toEqual({
      status: 200,
      body: {
        revision: 1,
        outcome: "rebased",
        basis: saved.body.basis,
        sites: [{ address: main.address, outcome: "preserve", next: next.address }],
      },
    });
  }, 120_000);

  it("a retry of a saved requestId while a historical revision is open returns the save; a new write refuses KST_HISTORY_STATE_CONFLICT", async () => {
    const view = (operationId: string, target: Json) =>
      pagePost("/__karst/history/commands", { kind: "view_revision", operationId, target });
    expect(
      (await view("view-before-tag", { kind: "revision", selector: selectorOf(tagApp.before) }))
        .status,
    ).toBe(200);
    try {
      expect((await lane.runtime.status()).viewing).toMatchObject({
        selection: { mode: "historical" },
      });
      // The reply was lost; Helm retries the same body and requestId.
      expect(await post(APPLICATION_PROJECTION_PATHS_V1.write, tagApp.request)).toEqual(
        tagApp.saved,
      );
      expect(
        await post(APPLICATION_PROJECTION_PATHS_V1.write, {
          ...tagApp.request,
          requestId: "tag-app-again",
          operations: [{ kind: "area.update", area: "orders", name: "Orders" }],
        }),
      ).toMatchObject({
        status: 409,
        body: {
          outcome: "refused",
          diagnostics: [
            {
              code: "KST_HISTORY_STATE_CONFLICT",
              repair: { params: { reason: "historical-mode" } },
            },
          ],
        },
      });
    } finally {
      expect((await view("view-latest-after-tag", { kind: "latest" })).status).toBe(200);
    }
    expect(lane.history.accepted()!.head.seq).toBe(tagApp.before.head.seq + 1);
    await expect.poll(bindingMode, { timeout: 30_000 }).toBe("filesystem-writer");
  }, 120_000);

  it("a hand save racing a repair is kept: the repair saves inside its hold or refuses coded, and the hand save is accepted", async () => {
    await expect.poll(bindingMode, { timeout: 30_000 }).toBe("filesystem-writer");
    const graph = await post(APPLICATION_PROJECTION_PATHS_V1.graph, {});
    const notes = "export const notes = 1;\n";
    const [, repaired] = await Promise.all([
      writeFile(join(fixture.project.root, "src/notes.ts"), notes),
      post(APPLICATION_PROJECTION_PATHS_V1.write, {
        requestId: "name-orders",
        basis: graph.body.basis,
        operations: [{ kind: "area.update", area: "orders", name: "Order desk" }],
      }),
    ]);
    // Saved while the hand save waited, or the hand save landed first and the repair's basis is stale
    // (or the writer could not be taken while it was being accepted): never a save over it. Either
    // order passes, so this proves no loss; the hold's ordering is proven with a recording writer in
    // application-projection-routes.test.ts.
    if (repaired.status === 200) expect(repaired.body).toMatchObject({ outcome: "saved" });
    else
      expect(repaired, JSON.stringify(repaired.body)).toMatchObject({
        status: 409,
        body: {
          diagnostics: [
            {
              code: expect.stringMatching(
                /^(?:KST_SOURCE_TARGET_STALE|KST_AGENT_ATTACHMENT_REFUSED)$/u,
              ),
            },
          ],
        },
      });
    await expect.poll(() => acceptedSource("src/notes.ts"), { timeout: 60_000 }).toBe(notes);
    if (repaired.status === 200)
      expect(
        (await post(APPLICATION_PROJECTION_PATHS_V1.graph, {})).body.graph.rows,
      ).toContainEqual(expect.objectContaining({ id: "area:orders", name: "Order desk" }));
    expect(await acceptedSource("src/app.tsx")).toContain("@area orders");
    await expect.poll(bindingMode, { timeout: 30_000 }).toBe("filesystem-writer");
  }, 120_000);
});

describe("await_program template forms on the real runtime", () => {
  const TEMPLATES = ["Form", "Wizard"] as const;
  const RESULT = '{ name: string; plan: "basic" | "pro" }';
  const ANSWER = { name: "Ada", plan: "pro" };
  /** The form a question shows; the chat that asked it lists it until it ends. */
  const askedForm = async (id: string) => {
    await expect.poll(() => tab.state(id).openQuestions, { timeout: 60_000 }).toHaveLength(1);
    const question = tab.state(id).openQuestions[0]!;
    if (question.kind !== "program") throw new Error(JSON.stringify(question));
    expect(question.programId).toMatch(/^(form|wizard)-[0-9a-f]{16}$/u);
    return question;
  };
  const ended = async (programId: string) => {
    await expect
      .poll(async () => (await lane.runtime.programGeneration!.status({ programId })).head, {
        timeout: 30_000,
      })
      .toBeNull();
  };
  /**
   * Every form program the ID registry minted, live or ended, creator-linked or not: an unnamed
   * create writes its marker before anything else, and a marker outlives its program.
   */
  const mintedForms = async () =>
    (await readdir(programGenerationDirectory(fixture.project.karstDirectory)))
      .map((file) => decodeURIComponent(file.replace(/\.json$/u, "")))
      .filter((id) => /^(form|wizard)-[0-9a-f]{16}$/u.test(id));

  it.each(TEMPLATES)(
    "a Helm chat opens a %s from one call and returns the typed value; the form ends",
    async (template) => {
      const helm = await port.create(tab.clientId, {
        id: `create-helm-${template.toLowerCase()}`,
        kind: "helm",
      });
      if (!helm.ok) throw new Error(JSON.stringify(helm.error));
      await until("the Helm chat's snapshot", () => tab.has(helm.conversationId));
      const settled = await send(
        "ask me",
        script(() => ({ name: "await_program", arguments: { template, result: RESULT } })),
        helm.conversationId,
      );
      const question = await askedForm(helm.conversationId);
      expect(question).toMatchObject({ placement: "chat", sessionId: helm.conversationId });
      expect(question.programId.startsWith(`${template.toLowerCase()}-`)).toBe(true);
      await expect
        .poll(() => tab.state(helm.conversationId).programs, { timeout: 30_000 })
        .toEqual([question.programId]);
      expect(await answer(question.questionId, { name: "Ada", plan: "gold" })).toMatchObject({
        ok: false,
      });
      expect(await answer(question.questionId, ANSWER)).toEqual({ ok: true });
      await settled();
      expect(results.at(-1)).toMatchObject({
        name: "await_program",
        isError: false,
        value: { status: "answered", value: ANSWER },
      });
      await ended(question.programId);
    },
    180_000,
  );

  it.each(TEMPLATES)(
    "an app chat's refusals leave no program, its open project draft keeps its content, and a %s asks in a dialog",
    async (template) => {
      const broken =
        'export default function App() { const n: number = "x"; return <main>{n}</main>; }\n';
      const read: PiCall = {
        name: "source_read",
        arguments: { target: { kind: "project" }, selections: [{ path: "src/app.tsx" }] },
      };
      const form = (extra: Json): PiCall => ({
        name: "await_program",
        arguments: { template, result: RESULT, ...extra },
      });
      const programsBefore = [...tab.state(conversation).programs];
      const mintedBefore = new Set(await mintedForms());
      let asked!: () => void;
      const askedDialog = new Promise<void>((resolve) => {
        asked = resolve;
      });
      const settled = await send(
        "ask me with a form",
        script(
          () => ({
            name: "source_edit",
            arguments: {
              target: { kind: "project" },
              files: [{ kind: "write", path: "src/app.tsx", source: broken }],
            },
          }),
          () => read,
          () => form({ fills: { result: { kind: "literal", value: "string" } } }),
          () => form({ result: "Missing" }),
          () => form({ fills: { multiline: { kind: "literal", value: ["nowhere"] } } }),
          () => {
            asked();
            return form({ placement: "dialog" });
          },
          () => read,
          () => ({ name: "discard_draft", arguments: { target: { kind: "project" } } }),
        ),
      );
      await askedDialog;
      const question = await askedForm(conversation);
      expect(question.placement).toBe("dialog");
      const [drafted, before, suppliedResult, badResult, badFill] = results.slice(
        -5,
      ) as CallResult[];
      expect(drafted, JSON.stringify(drafted)).toMatchObject({ value: { status: "drafted" } });
      expect(before!.structured?.draft, JSON.stringify(before)).toMatchObject({ dirty: true });
      expect(suppliedResult).toMatchObject({
        isError: true,
        value: { reason: "KST_QUESTION_REQUEST_INVALID", repair: { params: { reason: "fills" } } },
      });
      expect(badResult).toMatchObject({
        isError: true,
        value: { reason: "KST_RESULT_TYPE_UNSUPPORTED" },
      });
      expect(badFill, JSON.stringify(badFill)).toMatchObject({
        isError: false,
        value: { status: "refused", diagnostics: [{ code: "KST_FORM_FIELD_PATH_INCOMPATIBLE" }] },
      });
      // The registry minted only the asked form: no refusal left a program, linked or not.
      expect((await mintedForms()).filter((id) => !mintedBefore.has(id))).toEqual([
        question.programId,
      ]);
      expect(question.programId.startsWith(`${template.toLowerCase()}-`)).toBe(true);
      const listed = () => [...tab.state(conversation).programs].sort();
      await expect
        .poll(listed, { timeout: 30_000 })
        .toEqual([...programsBefore, question.programId].sort());

      expect(await answer(question.questionId, ANSWER)).toEqual({ ok: true });
      await settled();
      const [reply, after, discarded] = results.slice(-3) as CallResult[];
      expect(reply).toMatchObject({ value: { status: "answered", value: ANSWER } });
      // The form's create touched no project draft: same generation, still dirty, same bytes.
      expect(after!.structured).toEqual(before!.structured);
      expect(JSON.stringify(after!.structured)).toContain('const n: number = \\"x\\"');
      expect(discarded, JSON.stringify(discarded)).toMatchObject({
        value: { status: "discarded" },
      });
      await ended(question.programId);
      await expect.poll(listed, { timeout: 30_000 }).toEqual([...programsBefore].sort());
    },
    180_000,
  );

  it.each(TEMPLATES)(
    "an interactive run asks a %s from one call and continues with the typed answer",
    async (template) => {
      const generation = lane.runtime.programGeneration!;
      const slug = template.toLowerCase();
      const survey = `survey-${slug}`;
      turns.push(
        script(
          () => ({
            name: "await_program",
            arguments: { template, result: RESULT, placement: "dialog" },
          }),
          () => write(survey, "after the answer"),
        ),
      );
      const started = await generation.generate({
        origin: "application",
        programId: survey,
        prompt: "a signup survey",
        interactive: true,
      });
      if (!started.ok) throw new Error(JSON.stringify(started));
      // The run's program now has its record, so its conversation opens.
      const opened = await port.create(tab.clientId, {
        id: `program-create-${slug}`,
        kind: "program",
        programId: survey,
      });
      if (!opened.ok) throw new Error(JSON.stringify(opened.error));
      const surveyChat = opened.conversationId;
      await until("the survey chat's snapshot", () => tab.has(surveyChat));
      const question = await askedForm(surveyChat);
      expect(question).toMatchObject({ runId: started.runId, placement: "dialog" });
      expect(question.programId.startsWith(`${slug}-`)).toBe(true);
      expect(await answer(question.questionId, ANSWER)).toEqual({ ok: true });
      await expect
        .poll(async () => (await generation.status({ programId: survey })).run?.status, {
          timeout: 90_000,
        })
        .not.toBe("running");
      const [reply, own] = results.slice(-2) as CallResult[];
      expect(reply).toMatchObject({
        name: "await_program",
        isError: false,
        value: { status: "answered", value: ANSWER },
      });
      expect(own, JSON.stringify(own)).toMatchObject({
        value: { status: "saved", target: { kind: "program", programId: survey } },
      });
      expect((await generation.status({ programId: survey })).run?.status).toBe("settled");
      await ended(question.programId);
    },
    180_000,
  );
});

describe("Helm's program links across a restart", () => {
  /**
   * Restart on the same project with a fresh tab; the old tab's stream ended with the service.
   * `stopped` runs while no service holds the project.
   */
  async function restart(stopped?: () => Promise<void>): Promise<void> {
    tab.close();
    await stop();
    await stopped?.();
    lane = await startRuntime(fixture, overrides);
    await until("serving after the restart", async () => {
      return (await lane.runtime.status()).delivery.kind === "served";
    });
    port = gatewayPort(lane.runtime.browserUrl);
    tab = await openConversationTab(port, await bootstrapClient(lane.runtime.browserUrl));
  }

  it("serves with no program rows when recovery cannot list the generation records", async () => {
    const directory = programGenerationDirectory(fixture.project.karstDirectory);
    const mode = (await stat(directory)).mode & 0o777;
    await chmod(directory, 0o000);
    try {
      await restart();
    } finally {
      await chmod(directory, mode);
    }
    // Recovery refused generation (KST_PROGRAM_GENERATION_REFUSED) and the link set is unknown: nothing was posted.
    expect((await catalogue()).filter((row) => row.owner?.kind === "program")).toEqual([]);
  }, 180_000);

  it("lists a linked program's row and refuses its fork from the records read at startup; a chat whose instruction set is gone refuses to attach", async () => {
    // An earlier build's Helm chat on an instruction set this build does not register.
    const gone = "44444444-4444-4444-8444-444444444444";
    await restart(async () => {
      const path = join(conversationStoreDirectory(fixture.project.karstDirectory), "index.json");
      const index = JSON.parse(await readFile(path, "utf8")) as { rows: unknown[] };
      index.rows.push({
        id: gone,
        owner: "helm",
        instructionSet: ["withdrawn"],
        createdAt: "2026-11-24T00:00:00.000Z",
      });
      await writeFile(path, JSON.stringify(index));
    });
    await tab.subscribe(gone);
    expect(
      await port.command(tab.clientId, gone, { id: "start-gone", command: { type: "start" } }),
    ).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_CONVERSATION_INSTRUCTION_SET_GONE",
          repair: { params: { conversationId: gone, instructionSet: ["withdrawn"] } },
        },
      },
    });
    expect(attached.some((event) => event.conversation === gone)).toBe(false);
    const { chat, program } = linkedProgram!;
    // No link was made since the restart: only the startup post names the program's conversation.
    expect(await catalogue()).toContainEqual(
      expect.objectContaining({ id: chat, owner: { kind: "program", programId: program } }),
    );
    expect(
      await port.command(tab.clientId, chat, {
        id: "fork-after-restart",
        command: { type: "fork", entryId: "entry-1" },
      }),
    ).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_CONVERSATION_COMMAND_REFUSED" } },
    });
  }, 180_000);
});
