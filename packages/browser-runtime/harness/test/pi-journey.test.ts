// Helm's Pi runs on the browser runtime in the Pi Worker: a guest thread of the service process
// (pid 1) that loads the image's Pi bundle and holds each conversation as a Pi SDK session with
// Pi's RPC loop. Pi's model requests reach the service process's model bridge over runtime HTTP
// through the browser runtime's process-wide `fetch`, the bridge reaches the provider through the
// page's network, and Karst's extension runs the agent MCP proxy inside the Pi Worker, connected
// to the service's agent socket over a broker channel. `/home/karstbox/.pi` and
// `/workspace/.karst/outcomes` are storage-backed folders: after the stop they hold the login, the
// chosen model, the conversation, its draft and its source-target invocation evidence.
// karstbox-journey.test.ts's Reset case reads login, model and conversation back after a reload.
//
// Gate B in karstbox (plan agent-bash-protocol, Gate P): the same Pi and the service process run
// the `bash` protocol's five-step session (the starter selects `bash`, Patch and Source Edit). The
// native gate (project-service agent-bash-real-pi.test.ts) and the Chrome driver journey (agent-bash-journey.test.ts) own the
// tool, runner and network matrices; this case proves karstbox's Pi and service process compose:
// bash explores and edits, a drafted script edit is repaired by `source_edit`, a reply the proxy
// loses (a fault injected into the Pi Worker over Chrome's debugger) is recovered with
// `recover_write` without rerunning, and a script is previewed. Each script appends a unique
// line, so a lost or doubled write shows in the accepted source.
//
// App observation: the project's preview document (karstbox's editor frame) sends a turn
// whose save changes a page it does not show. The save names that route to observe, and
// `app_observe` runs in the document that sent the turn and answers the route's new rows. The
// native journey (project-service app-observe-browser.test.ts) owns the request's cases; this one
// proves the browser runtime's carrier, tab id, page port and executor compose with its Pi.
//
// One harness (one Chrome) for the file; each case starts its own service process run.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Frame, Page } from "playwright";

import { KARSTBOX_PI_AGENT_SUBDIRECTORY } from "@karst/os/browser-storage";
import { hashCanonicalId } from "@karst/crypto";
import {
  startScriptedPiResponsesServer,
  type ScriptedPiResponsesServer,
} from "../../../../tools/replay/scripted-provider.mjs";
import { serveRegisteredDiagnosticV1 } from "../../../authoring-surface/src/final-authoring-surface.js";
import {
  diagnosticGuideCodesV1,
  diagnosticGuideV1,
} from "../../../authoring-surface/src/diagnostic-guide.js";
import { registeredDiagnosticGuide } from "../../../authoring-surface/src/serving.js";
import { decodeAtomicEnvelope, slotCodec } from "../../../project-service/src/atomic-store.js";
import {
  BROWSER_DIRECT_MODEL_ORIGINS,
  browserModelRouteOrigins,
} from "../../../project-service/src/browser-helm-launch.js";
import {
  ownSourceTargetAuthoringStateV1,
  SOURCE_TARGET_AUTHORING_STATE_CODEC_V2,
  sourceTargetAuthoringKeyV1,
  sourceTargetInvocationCodecV1,
  type SourceTargetAuthoringStateV1,
} from "../../../project-service/src/source-target-authoring.js";
import { headerTable } from "../../src/headers.js";
import { imageTree } from "../../src/image.js";
import { openHarness, type Harness } from "../src/harness.js";
import {
  PI_WORKER_SELECTOR,
  agentProxyReplyDropExpression,
  injectWorkerFault,
  type WorkerFault,
} from "../src/worker-fault.js";
import { OPENAI_CHAT_TITLE, observedProjectMutations } from "./scripted-project-source.js";
import { EMPTY_STARTER_PAGE } from "./starter-page.js";

const MODEL = "gpt-4.1";
/** A type error: the gate refuses it and the draft keeps it. */
const DRAFT = 'export const draft: number = "kept across the reopen";\n';
const FIRST_PROMPT = "Create src/Draft.tsx with the attached Karst tool.";
const FIRST_ANSWER = "The draft is saved; it has a type error to fix.";
const TOOLS = [
  "accept_draft",
  "app_act",
  "app_observe",
  "application_read",
  "application_write",
  "apply_patch",
  "ask_questions",
  "assembly_list",
  "assembly_read",
  "attachment_save",
  "await_program",
  "bash",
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
  "discard_draft",
  "explain_diagnostic",
  "get_guidance",
  "read_history",
  "read_page_context",
  "read_programs",
  "read_server_failures",
  "recover_write",
  "reprint",
  "restore_program",
  "restore_revision",
  "save_program",
  "set_program_profile",
  "source_edit",
  "source_list",
  "source_read",
  "source_search",
  "template_instance_list",
  "template_instance_read",
  "template_read",
  "template_search",
  "update_history",
  "update_plan",
  "view_revision",
] as const;
const TOKEN = "sk-thin-pi-scripted-model-token";
/** The Pi Worker, which runs the agent proxy, is reached over this debugging port (worker-fault.ts). */
const DEBUGGING_PORT = 9341;
/** One line per landed script write; each must appear in the accepted source exactly once. */
const LINE = {
  edit: 'export const stepEdit = "edit";',
  drafted: 'export const stepDrafted = "drafted";',
  dropped: 'export const stepDropped = "dropped";',
} as const;
/** A script carrying this comment loses its reply in the agent proxy. */
const DROP_MARKER = "karst-test-drop-reply";
const BASH_PROMPT = "Log each step in src/log.ts and retitle the app.";
const BASH_ANSWER = "Logged and retitled.";
/** The Pi Worker's entry, a release module of the image. */
const PI_WORKER_ENTRY = "/runtime/karst/dist/pi-worker.js";
const OBSERVE_PROMPT = "Fix the settings page and check it.";
const OBSERVE_ANSWER = "The settings page shows the fix.";
/**
 * A page under a parameter route: a save's release follows the document to a page it changes, but
 * a parameter route is no page to follow to, so the document stays on `/` (Source previews).
 */
const SETTINGS_PAGE = "src/routes/settings/[section].tsx";
const SETTINGS_ROUTE = "/settings/general";
const settingsPage = (text: string) =>
  `export default function Settings() {\n  return <main><h1>Settings</h1><p id="settings">${text}</p></main>;\n}\n`;

/** `atMs`: when the request was sent, in the run's broker event time base. */
interface Reply {
  readonly status: number;
  readonly text: string;
  readonly ms: number;
  readonly atMs: number;
}
interface BrokerRow {
  readonly type: string;
  readonly pid: number;
  readonly ppid?: number;
  readonly argv?: readonly string[];
  readonly entry?: string;
  readonly workerId?: number;
  readonly code?: number | null;
  readonly signal?: string | null;
  readonly atMs: number;
}
interface Stopped {
  readonly stopMs: number;
  readonly locksAfterStop: string[];
  readonly events: BrokerRow[];
  readonly diagnostics: unknown[];
}
type Folders = Record<string, string[]>;

const call = <T>(harness: Harness, name: string, args: unknown = {}): Promise<T> =>
  harness.page.evaluate(
    `import('/host/pi-page.js').then((page) => page.${name}(${JSON.stringify(args)}))`,
  ) as Promise<T>;

async function json(
  harness: Harness,
  path: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const reply = await call<Reply>(harness, "request", {
    path,
    ...(body === undefined ? {} : { body }),
  });
  if (reply.status < 200 || reply.status >= 300)
    throw new Error(`${path} HTTP ${reply.status}: ${reply.text.slice(0, 1_024)}`);
  return reply.text.length === 0 ? {} : (JSON.parse(reply.text) as Record<string, unknown>);
}

async function command(
  harness: Harness,
  conversationId: string,
  commandValue: Record<string, unknown>,
  contextToken?: string,
): Promise<Record<string, unknown> & { ms: number; atMs: number }> {
  const reply = await call<Reply>(harness, "request", {
    path: `/__karst/conversations/${encodeURIComponent(conversationId)}/commands`,
    body: {
      id: crypto.randomUUID(),
      command: commandValue,
      ...(contextToken === undefined ? {} : { expectedContextToken: contextToken }),
    },
  });
  return { ...(JSON.parse(reply.text) as Record<string, unknown>), ms: reply.ms, atMs: reply.atMs };
}

/** The service process wires Helm after serving starts; until then its routes answer 404. */
async function helmReady(harness: Harness): Promise<number> {
  const started = Date.now();
  for (;;) {
    const reply = await call<Reply>(harness, "request", { path: "/__karst/settings" });
    if (reply.status === 200) return Date.now() - started;
    if (reply.status !== 404 || Date.now() - started > 120_000) {
      throw new Error(`helm settings HTTP ${reply.status}: ${reply.text.slice(0, 512)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** Settings → API key for `openai`, then this journey's model. */
async function login(harness: Harness, key: string): Promise<void> {
  const settings = (path: string, body?: Record<string, unknown>) => json(harness, path, body);
  const started = await settings("/__karst/settings/commands", {
    revision: 1,
    id: "thin-login",
    op: "start-login",
    provider: "openai",
    loginType: "api-key",
  });
  expect(started).toMatchObject({ ok: true, status: "pending-login" });
  const attemptId = String(started.attemptId);
  for (let reads = 0; ; reads += 1) {
    if (reads > 20) throw new Error("API-key login did not finish");
    const event = await settings(
      `/__karst/settings/login?attemptId=${encodeURIComponent(attemptId)}`,
    );
    if (event.kind === "prompt") {
      expect(event).toMatchObject({ promptType: "secret" });
      expect(
        await settings("/__karst/settings/login/answer", {
          revision: 1,
          attemptId,
          promptId: event.promptId,
          value: key,
        }),
      ).toMatchObject({ ok: true });
    } else if (event.kind === "done") {
      expect(event).toMatchObject({ outcome: "saved" });
      break;
    }
  }
  expect(
    await settings("/__karst/settings/commands", {
      revision: 1,
      id: "thin-default",
      op: "save-defaults",
      provider: "openai",
      modelId: MODEL,
    }),
  ).toMatchObject({ ok: true });
  await expectLoginAndModel(harness);
}

/** The saved login and the chosen model, as Settings reports them. */
async function expectLoginAndModel(harness: Harness): Promise<void> {
  const snapshot = await json(harness, "/__karst/settings");
  expect(snapshot).toMatchObject({ projectSelection: { model: `openai/${MODEL}` } });
  expect(
    (snapshot.providers as { id: string; credential: string }[]).find(
      (provider) => provider.id === "openai",
    ),
  ).toMatchObject({ credential: "saved" });
}

/** The preview document's frame (`pi-page.js` `preview`) once its shell named its client. */
async function previewFrame(harness: Harness): Promise<Frame> {
  const handle = await harness.page.waitForSelector("iframe#pi-preview", { timeout: 60_000 });
  const frame = await handle.contentFrame();
  if (frame === null) throw new Error("the preview frame has no document");
  await frame.waitForSelector("html[data-project-client]", { state: "attached", timeout: 180_000 });
  return frame;
}

/** One JSON request from the preview document, with its client id, as its Helm panel sends it. */
async function frameJson(
  frame: Frame,
  path: string,
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return await frame.evaluate(
    async ({ path, body }) => {
      const response = await fetch(path, {
        method: body === undefined ? "GET" : "POST",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          "x-karst-project-client":
            document.documentElement.getAttribute("data-project-client") ?? "",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`${path} HTTP ${response.status}: ${text.slice(0, 1_024)}`);
      return text.length === 0 ? {} : (JSON.parse(text) as Record<string, unknown>);
    },
    { path, body },
  );
}

/**
 * The conversation's state through the preview document's conversations channel: the first read
 * subscribes the document to the conversation for the rest of its life, as a panel selection does.
 */
async function frameSnapshot(
  frame: Frame,
  conversationId: string,
): Promise<Record<string, unknown>> {
  return await frame.evaluate(async (conversationId) => {
    type View = { state(): Record<string, unknown> | null; failure(): { kind: string } | null };
    const holder = globalThis as unknown as Record<
      symbol,
      { subscribe(id: string): View } | undefined
    > & { karstJourneyViews?: Map<string, View> };
    const deadline = Date.now() + 60_000;
    let channel = holder[Symbol.for("karst.helm.page-channel.v2")];
    while (channel === undefined) {
      if (Date.now() > deadline) throw new Error("the document has no conversations channel");
      await new Promise((resolve) => setTimeout(resolve, 50));
      channel = holder[Symbol.for("karst.helm.page-channel.v2")];
    }
    const views = (holder.karstJourneyViews ??= new Map());
    let view = views.get(conversationId);
    if (view === undefined) {
      view = channel.subscribe(conversationId);
      views.set(conversationId, view);
    }
    while (view.state() === null) {
      const failure = view.failure();
      if (failure?.kind === "diagnostic")
        throw new Error(`conversation ${conversationId} refused: ${JSON.stringify(failure)}`);
      if (Date.now() > deadline)
        throw new Error(`conversation ${conversationId} delivered no snapshot`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return view.state()!;
  }, conversationId);
}

/**
 * Send one prompt and wait until the scripted provider finished its plan. `requests` counts the
 * model requests the provider origin received. The wait fails at once when the turn ended in error,
 * or after 30s when no model request arrived: neither turn can still finish. With `frame`, the
 * preview document sends the prompt and reads the state, so it is the turn's sender.
 */
async function converse(
  harness: Harness,
  provider: ScriptedPiResponsesServer,
  requests: () => number,
  conversationId: string,
  prompt: string,
  answer: string,
  deadlineMs = 240_000,
  frame?: Frame,
): Promise<void> {
  const snapshot = () =>
    frame === undefined
      ? call<Record<string, unknown>>(harness, "snapshot", { conversationId })
      : frameSnapshot(frame, conversationId);
  const opening = await snapshot();
  const contextToken = typeof opening.contextToken === "string" ? opening.contextToken : undefined;
  const prompted = { type: "prompt", message: prompt };
  const reply =
    frame === undefined
      ? await command(harness, conversationId, prompted, contextToken)
      : await frameJson(
          frame,
          `/__karst/conversations/${encodeURIComponent(conversationId)}/commands`,
          {
            id: crypto.randomUUID(),
            command: prompted,
            ...(contextToken === undefined ? {} : { expectedContextToken: contextToken }),
          },
        );
  expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true, command: "prompt" });
  let final: Record<string, unknown> = {};
  const started = Date.now();
  while (Date.now() < started + deadlineMs) {
    if (provider.failure) throw provider.failure;
    final = await snapshot();
    const text = JSON.stringify(final);
    if (text.includes(answer)) break;
    const ended =
      text.includes('"isStreaming":false') && /"stopReason":"(?:error|aborted)"/u.test(text);
    if (ended || (requests() === 0 && Date.now() - started > 30_000)) {
      throw new Error(
        `the turn ${ended ? "ended without the answer" : "sent no model request in 30s"}` +
          ` (${requests()} model requests): ${text.slice(0, 8_192)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  provider.assertComplete();
  expect(JSON.stringify(final)).toContain(answer);
}

/** Each storage-backed folder's paths, while no runtime runs. */
async function folders(page: Page): Promise<Folders> {
  return (await page.evaluate(
    "import('/host/host-folders.js').then((folders) => folders.listHostFolders())",
  )) as Folders;
}

/** Reopen the stopped runtime's actual folder volume and read one record of its `outcomes` folder. */
async function outcomeRecord(page: Page, path: string): Promise<Uint8Array> {
  const bytes = await page.evaluate(async (path) => {
    const script = `self.onmessage = ({ data }) => {
      const read = async () => {
        const { openFolders, closeFolders } = await import(data.volumeUrl);
        const { KARSTBOX_FOLDER_ROOT, KARSTBOX_HOST_FOLDERS } = await import(data.foldersUrl);
        const entries = await openFolders({ storage: await navigator.storage.getDirectory(),
          locks: navigator.locks, root: KARSTBOX_FOLDER_ROOT,
          mounts: KARSTBOX_HOST_FOLDERS.filter(({ name }) => name === "outcomes") });
        try {
          return await entries[0].volume.readFile(data.path);
        } finally { await closeFolders(entries); }
      };
      read().then(bytes => self.postMessage({ bytes }, [bytes.buffer]),
        error => self.postMessage({ error: String(error?.stack ?? error) }));
    };`;
    const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
    const worker = new Worker(url, { type: "module" });
    try {
      return await new Promise<number[]>((resolve, reject) => {
        worker.onmessage = ({ data }) =>
          data.error === undefined
            ? resolve(Array.from(data.bytes as Uint8Array))
            : reject(new Error(data.error));
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage({
          path,
          volumeUrl: new URL("/host/host-folder-volume.js", location.href).href,
          foldersUrl: new URL("/host/host-folders.js", location.href).href,
        });
      });
    } finally {
      worker.terminate();
      URL.revokeObjectURL(url);
    }
  }, path);
  return Uint8Array.from(bytes);
}

/**
 * The project target's authoring state: its state record (the slot with the higher sequence), which
 * holds the pending invocation, and the invocation records it names. Its drafts are as stored: a
 * dirty one holds its `changes` against its basis, not its files.
 */
async function sourceTargetState(
  page: Page,
  directory: string,
): Promise<
  Omit<SourceTargetAuthoringStateV1, "drafts"> & {
    readonly drafts: Readonly<Record<string, Record<string, unknown>>>;
  }
> {
  const slots = [];
  for (const slot of [0, 1]) {
    // A slot's first write may not have happened yet.
    const bytes = await outcomeRecord(page, `${directory}/state.${slot}.json`).catch(() => null);
    if (bytes !== null)
      slots.push(decodeAtomicEnvelope(bytes, slotCodec(SOURCE_TARGET_AUTHORING_STATE_CODEC_V2)));
  }
  const stored = slots.sort((left, right) => right.sequence - left.sequence)[0]!.value;
  const codec = sourceTargetInvocationCodecV1({ kind: "project" });
  const invocations: Record<string, unknown> = {};
  for (const [id, digest] of Object.entries(stored.invocations)) {
    invocations[id] = decodeAtomicEnvelope(
      await outcomeRecord(page, `${directory}/invocations/${digest.slice(3)}.json`),
      codec,
    ).invocation;
  }
  const drafts = stored.drafts as Record<string, Record<string, unknown>>;
  // A stored dirty draft has no files to own; its status and changes are asserted as stored.
  const owned = ownSourceTargetAuthoringStateV1({
    ...stored,
    drafts: Object.fromEntries(
      Object.entries(drafts).map(([key, { basis, generation, metadata }]) => [
        key,
        {
          basis,
          generation,
          ...(metadata === undefined ? {} : { metadata }),
          dirty: false,
          invalidated: false,
        },
      ]),
    ),
    invocations,
  });
  return { ...owned, drafts };
}

let harness: Harness;
let version = "";
/** The case's scripted provider; Pi's requests to api.openai.com reach it. */
let provider: ScriptedPiResponsesServer | undefined;
/** The model requests the provider origin received in the current case, as `METHOD path`. */
const routed: string[] = [];

beforeAll(async () => {
  const connect = { providers: browserModelRouteOrigins() };
  harness = await openHarness({
    image: true,
    originMode: "separate",
    embedding: false,
    connect,
    expected: (origins) => headerTable(origins, connect, "separate"),
    webRoots: [fileURLToPath(new URL("../runtime", import.meta.url))],
    karstbox: () => ({ imageVersion: version }),
    args: [`--remote-debugging-port=${DEBUGGING_PORT}`],
  });
  version = harness.boot!.version;
  // Pi's request to api.openai.com leaves through the page's own fetch; the scripted server answers it.
  await harness.page.context().route(`${BROWSER_DIRECT_MODEL_ORIGINS.openai}/**`, async (route) => {
    const target = new URL(route.request().url());
    routed.push(`${route.request().method()} ${target.pathname}`);
    if (provider === undefined) {
      await route.abort();
      return;
    }
    await route.fulfill({
      response: await route.fetch({
        url: `${new URL(provider.baseUrl).origin}${target.pathname}${target.search}`,
      }),
    });
  });
  await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
}, 600_000);

afterAll(async () => {
  await harness?.close();
}, 120_000);

/** The service process's output and the provider's progress, for a failed case. */
async function reportFailure(scripted: ScriptedPiResponsesServer): Promise<void> {
  const out = await call<{ stderr: string; output: string; events: unknown[] }>(
    harness,
    "output",
  ).catch(() => undefined);
  process.stderr.write(
    `T10_PI_BROWSER_FAILURE ${JSON.stringify({
      calls: scripted.calls.length,
      failure: scripted.failure?.message,
      routed,
      stderr: out?.stderr.slice(-6_000),
      output: out?.output
        .split("\n")
        .filter((line) => !line.startsWith("[3:"))
        .join("\n")
        .slice(-12_000),
      events: out?.events.slice(-40),
    })}\n`,
  );
}

it("runs Helm's Pi in the Pi Worker on the browser runtime and stores login, model, conversation, draft and ledger in its folders", async () => {
  routed.length = 0;
  const scripted = await startScriptedPiResponsesServer(
    {
      model: MODEL,
      userPrompt: FIRST_PROMPT,
      expectedToolNames: TOOLS,
      finalAssistantText: FIRST_ANSWER,
      turns: observedProjectMutations([
        {
          call: {
            id: "fc_draft",
            callId: "call_draft",
            name: "source_edit",
            arguments: { files: [{ kind: "write", path: "src/Draft.tsx", source: DRAFT }] },
          },
          // The model's text leaves the draft envelope to structuredContent.
          expectResult: (result) => {
            expect(result).toMatchObject({ status: "drafted" });
            expect(result).not.toHaveProperty("draft");
          },
        },
      ]),
    },
    { corsOrigin: "*", bearerToken: TOKEN, chatTitle: OPENAI_CHAT_TITLE },
  );
  provider = scripted;
  let running = false;
  try {
    // Log in, choose the model, and leave a draft in a conversation.
    await call(harness, "start", { imageVersion: version, previewOrigin: harness.origins.preview });
    running = true;
    await helmReady(harness);
    await login(harness, TOKEN);
    // New conversation: the collection creates a Helm conversation and starts its child.
    const started = await call<Reply>(harness, "request", {
      path: "/__karst/conversations",
      body: { id: crypto.randomUUID(), kind: "helm" },
    });
    const created = JSON.parse(started.text) as Record<string, unknown>;
    expect(created, started.text).toMatchObject({ ok: true, conversationId: expect.any(String) });
    const sessionId = String(created.conversationId);
    await converse(harness, scripted, () => routed.length, sessionId, FIRST_PROMPT, FIRST_ANSWER);
    expect(scripted.calls[1]?.result).toMatchObject({ status: "drafted" });
    expect(scripted.calls[1]?.result).not.toHaveProperty("savedBasis");
    // The chat's first message also asked OpenAI's cheap model for the chat's title.
    await expect
      .poll(
        async () =>
          (
            (
              await call<Record<string, unknown>>(harness, "snapshot", {
                conversationId: sessionId,
              })
            ).session as { name?: string } | undefined
          )?.name,
        { timeout: 30_000, interval: 250 },
      )
      .toBe(OPENAI_CHAT_TITLE.title);
    expect(scripted.titleRequests).toBe(1);
    // All four model requests (two tool calls, the answer and the title) went page fetch → provider
    // origin.
    expect(routed).toEqual(Array.from({ length: 4 }, () => "POST /v1/responses"));

    const run = await call<{ events: BrokerRow[] }>(harness, "output");
    const launches = run.events.filter((event) => event.type === "process-launch");
    // One Pi Worker, a thread of the service process; no Pi or agent proxy process.
    const workers = run.events.filter((event) => event.type === "worker-spawn");
    expect(
      workers.filter((event) => event.entry === PI_WORKER_ENTRY).map((event) => event.pid),
    ).toEqual([1]);
    expect(
      launches.filter((event) =>
        event.argv?.some(
          (arg) => arg.includes("/pi-coding-agent/") || arg.endsWith("/agent-mcp-proxy-main.js"),
        ),
      ),
    ).toEqual([]);
    // The image ships the Pi Worker's entry, but not `karst agent`'s stdio proxy.
    expect(existsSync(join(imageTree(), "karst/dist/pi-worker.js"))).toBe(true);
    expect(existsSync(join(imageTree(), "karst/dist/agent-mcp-proxy-main.js"))).toBe(false);
    // The service process serves the model bridge (pid 1), but OpenAI keeps Pi's built-in base URL: Pi's requests
    // skip the bridge and leave through the page's fetch (`routed` above).
    const bridge = run.events.find(
      (event) =>
        event.type === "http-serve" &&
        event.pid === 1 &&
        (event as unknown as { port: number }).port === 47821,
    );
    expect(bridge).toBeDefined();
    expect(
      run.events.filter(
        (event) =>
          event.type === "http-connect" && (event as unknown as { port: number }).port === 47821,
      ),
    ).toHaveLength(0);

    const stopped = await call<Stopped>(harness, "stop");
    running = false;
    expect(stopped.locksAfterStop).toEqual([]);
    expect(stopped.diagnostics).toEqual([]);
    // Teardown ended every process, and the Pi Worker thread with the service process.
    const ended = new Set(
      stopped.events.filter((event) => event.type === "process-exit").map((event) => event.pid),
    );
    for (const launch of stopped.events.filter((event) => event.type === "process-launch")) {
      expect(
        ended.has(launch.pid),
        `pid ${launch.pid} ${JSON.stringify(launch.argv)} survived the stop`,
      ).toBe(true);
    }
    const piWorkers = stopped.events.filter(
      (event) => event.type === "worker-spawn" && event.entry === PI_WORKER_ENTRY,
    );
    expect(piWorkers).toHaveLength(1);
    expect(
      stopped.events.filter(
        (event) =>
          event.type === "worker-exit" &&
          event.pid === piWorkers[0]!.pid &&
          event.workerId === piWorkers[0]!.workerId,
      ),
      "the Pi Worker survived the stop",
    ).toHaveLength(1);
    const stored = await folders(harness.page);
    expect(stored.pi).toEqual(
      expect.arrayContaining([
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/auth.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/settings.json`,
        `${KARSTBOX_PI_AGENT_SUBDIRECTORY}/agent-provider.json`,
      ]),
    );
    // Conversations live in the project store's durable folder, not under Pi's agent directory.
    expect(
      stored.conversations!.some((path) => !path.includes("/") && path.endsWith(".jsonl")),
    ).toBe(true);
    expect(stored.pi!.some((path) => path.endsWith(".jsonl"))).toBe(false);
    // Unified source authoring persists each target's drafts and invocation evidence together.
    const targetDirectory = `source-targets/${sourceTargetAuthoringKeyV1({ kind: "project" })}`;
    // The first state write creates slot 0.
    expect(stored.outcomes).toContain(`${targetDirectory}/state.0.json`);
    const persisted = await sourceTargetState(harness.page, targetDirectory);
    expect(persisted.target).toEqual({ kind: "project" });
    // The commit records the invocation key, so the state holds no pending invocation.
    expect(persisted).not.toHaveProperty("pending");
    const attachment = hashCanonicalId("b3:", new TextEncoder().encode(sessionId));
    expect(persisted.drafts[attachment]).toMatchObject({
      dirty: true,
      invalidated: false,
      changes: [{ path: "src/Draft.tsx", source: DRAFT }],
    });
    expect(persisted.drafts[attachment]).not.toHaveProperty("files");
    const invocations = Object.entries(persisted.invocations).filter(
      ([, row]) => row.attachment === attachment,
    );
    expect(invocations).toHaveLength(1);
    const [, invocation] = invocations[0]!;
    expect(invocation.result).toBeDefined();
    // The record keeps the whole result, envelope included; the model read it without the envelope,
    // with the paths its own edit wrote and the drafted result's note, which the tool adds, and with
    // the diagnosticGuide the MCP handler adds: each code's fix, stop and topic.
    const { basis, draft, ...recorded } = invocation.result!;
    const { paths, note, diagnosticGuide, ...seen } = scripted.calls[1]!.result;
    expect(basis).toMatchObject({ kind: "project" });
    expect(draft).toMatchObject({ dirty: true });
    expect(paths).toEqual(["src/Draft.tsx"]);
    expect(note).toMatch(/^Not saved\. The working draft keeps your files: /u);
    expect({
      ...recorded,
      diagnostics: recorded.diagnostics.map(serveRegisteredDiagnosticV1),
    }).toEqual(seen);
    const codes = diagnosticGuideCodesV1(recorded, registeredDiagnosticGuide);
    expect([...codes.keys()]).toEqual(["KST_TYPE_ERROR"]);
    expect(diagnosticGuide).toEqual(diagnosticGuideV1(codes, registeredDiagnosticGuide));
    expect(invocation.result).not.toHaveProperty("savedBasis");
  } catch (error) {
    await reportFailure(scripted);
    throw error;
  } finally {
    if (running) await call(harness, "stop").catch(() => undefined);
    provider = undefined;
    await scripted.close();
  }
}, 900_000);

type Json = Record<string, any>;

it("runs Gate B's bash session through karstbox's Pi and the service process", async () => {
  routed.length = 0;
  let fault: WorkerFault | undefined;
  const run = (result: Json): Json => {
    expect(result.outcome, JSON.stringify(result)).toBe("ran");
    expect(result.rows).toHaveLength(1);
    return result.rows[0] as Json;
  };
  const steps: {
    readonly name: string;
    readonly args: Json;
    readonly textResult?: true;
    readonly check: (result: Json) => void;
    readonly after?: () => Promise<void>;
  }[] = [
    // 1. Explore: the draft home page and the real application graph; nothing is submitted.
    {
      name: "bash",
      args: {
        script: "rg -n min-h-screen src/routes/index.tsx\njq -r type /app/application.json\n",
      },
      check: (result) => {
        const row = run(result);
        expect(row, JSON.stringify(row)).toMatchObject({ exitCode: 0, stderr: "" });
        expect(row).not.toHaveProperty("edit");
        expect(row.stdout).toMatch(/min-h-screen.*\nobject\n$/su);
      },
    },
    // 2. Edit: the script's write set is saved.
    {
      name: "bash",
      args: { script: `echo '${LINE.edit}' >> src/log.ts` },
      check: (result) => {
        expect(run(result).edit, JSON.stringify(result)).toMatchObject({ status: "saved" });
      },
    },
    // 3. A script edit admission refuses stays in the draft; `source_edit` repairs it without the script.
    {
      name: "bash",
      args: {
        script: `sed -i 's/<main /<main title={} /' src/routes/index.tsx && echo '${LINE.drafted}' >> src/log.ts`,
      },
      check: (result) => {
        expect(run(result).edit, JSON.stringify(result)).toMatchObject({ status: "drafted" });
      },
    },
    {
      name: "source_edit",
      args: {
        files: [
          {
            kind: "replace",
            path: "src/routes/index.tsx",
            replacements: [{ oldText: "title={}", newText: 'title="v1"' }],
          },
        ],
      },
      check: (result) => expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" }),
      // Pi and its in-process proxy are running and idle: arm the fault for the next marked script.
      after: async () => {
        fault = await injectWorkerFault({
          port: DEBUGGING_PORT,
          urlIncludes: "host/browser-node/node.js",
          select: PI_WORKER_SELECTOR,
          binding: "gateBDroppedReply",
          expression: agentProxyReplyDropExpression(DROP_MARKER, "gateBDroppedReply"),
        });
      },
    },
    // 4. The proxy loses this reply after the service process saved; recover_write settles it from the record.
    {
      name: "bash",
      args: { script: `echo '${LINE.dropped}' >> src/log.ts # ${DROP_MARKER}` },
      textResult: true,
      check: (result) => expect(result.text).toContain("bash call failed"),
      after: async () => {
        const lost = JSON.parse(await fault!.receipt(30_000)) as Json;
        const text = (lost.result.content as Json[]).find((part) => part.type === "text")!
          .text as string;
        expect(run(JSON.parse(text) as Json).edit, text).toMatchObject({ status: "saved" });
      },
    },
    {
      name: "recover_write",
      args: {},
      check: (result) => {
        expect(result, JSON.stringify(result)).toMatchObject({
          outcome: "recovered",
          target: { kind: "project" },
          result: { status: "saved" },
        });
      },
    },
    // 5. Dry run: the script's change is assessed and nothing is saved or drafted.
    {
      name: "bash",
      args: { dryRun: true, script: `sed -i 's/title="v1"/title="v2"/' src/routes/index.tsx` },
      check: (result) => {
        expect(result, JSON.stringify(result)).toMatchObject({
          outcome: "previewed",
          exitCode: 0,
          changed: { created: [], deleted: [], updated: ["src/routes/index.tsx"] },
        });
        expect(result.sourcePreview.items[0].after).toContain('title="v2"');
      },
    },
    // No write was lost or applied twice: each script's line is saved once, and the dry run saved nothing.
    {
      name: "bash",
      args: {
        script: "cat /accepted/src/log.ts\ngrep -c 'title=\"v1\"' /accepted/src/routes/index.tsx\n",
      },
      check: (result) => {
        const row = run(result);
        expect(row, JSON.stringify(row)).toMatchObject({
          exitCode: 0,
          stdout: `${LINE.edit}\n${LINE.drafted}\n${LINE.dropped}\n1\n`,
        });
        expect(row).not.toHaveProperty("edit");
      },
    },
  ];
  const scripted = await startScriptedPiResponsesServer(
    {
      model: MODEL,
      userPrompt: BASH_PROMPT,
      expectedToolNames: TOOLS,
      finalAssistantText: BASH_ANSWER,
      turns: steps.map((step, index) => ({
        call: {
          id: `fc_bash_${index}`,
          callId: `call_bash_${index}`,
          name: step.name,
          arguments: step.args,
        },
        expectResult: (result: Json) => {
          step.check(result);
        },
        ...(step.textResult === undefined ? {} : { textResult: true }),
        ...(step.after === undefined ? {} : { afterResult: step.after }),
      })),
    },
    { corsOrigin: "*", bearerToken: TOKEN, chatTitle: OPENAI_CHAT_TITLE },
  );
  provider = scripted;
  let running = false;
  try {
    await call(harness, "start", { imageVersion: version, previewOrigin: harness.origins.preview });
    running = true;
    await helmReady(harness);
    await login(harness, TOKEN);
    const started = await call<Reply>(harness, "request", {
      path: "/__karst/conversations",
      body: { id: crypto.randomUUID(), kind: "helm" },
    });
    const created = JSON.parse(started.text) as Json;
    expect(created, started.text).toMatchObject({ ok: true, conversationId: expect.any(String) });
    await converse(
      harness,
      scripted,
      () => routed.length,
      String(created.conversationId),
      BASH_PROMPT,
      BASH_ANSWER,
      480_000,
    );
    expect(scripted.calls.map((row) => row.name)).toEqual(steps.map((step) => step.name));
  } catch (error) {
    await reportFailure(scripted);
    throw error;
  } finally {
    if (running) await call(harness, "stop").catch(() => undefined);
    provider = undefined;
    await scripted.close();
  }
}, 900_000);

it("runs app_observe of another route after a save in the preview document that sent the turn", async () => {
  routed.length = 0;
  const edit = (id: string, text: string) => ({
    call: {
      id: `fc_${id}`,
      callId: `call_${id}`,
      name: "source_edit",
      arguments: {
        files: [{ kind: "write", path: SETTINGS_PAGE, source: settingsPage(text) }],
      },
    },
    expectResult: (result: Json) =>
      expect(result, JSON.stringify(result)).toMatchObject({ status: "saved" }),
  });
  const scripted = await startScriptedPiResponsesServer(
    {
      model: MODEL,
      userPrompt: OBSERVE_PROMPT,
      expectedToolNames: TOOLS,
      finalAssistantText: OBSERVE_ANSWER,
      turns: [
        // The page is added, then changed while the document shows `/`.
        ...observedProjectMutations([edit("add", "Settings 0"), edit("fix", "Settings saved")]),
        {
          call: {
            id: "fc_observe",
            callId: "call_observe",
            name: "app_observe",
            arguments: { intent: "Check the saved settings page", route: SETTINGS_ROUTE },
          },
          expectResult: () => undefined,
        },
      ],
    },
    { corsOrigin: "*", bearerToken: TOKEN, chatTitle: OPENAI_CHAT_TITLE },
  );
  provider = scripted;
  let running = false;
  try {
    await call(harness, "start", { imageVersion: version, previewOrigin: harness.origins.preview });
    running = true;
    await helmReady(harness);
    await login(harness, TOKEN);
    await call(harness, "preview");
    const frame = await previewFrame(harness);
    await frame.locator(EMPTY_STARTER_PAGE).waitFor({ state: "visible", timeout: 180_000 });
    const created = await frameJson(frame, "/__karst/conversations", {
      id: crypto.randomUUID(),
      kind: "helm",
    });
    expect(created, JSON.stringify(created)).toMatchObject({
      ok: true,
      conversationId: expect.any(String),
    });
    await converse(
      harness,
      scripted,
      () => routed.length,
      String(created.conversationId),
      OBSERVE_PROMPT,
      OBSERVE_ANSWER,
      480_000,
      frame,
    );
    const [, , fixed, observed] = scripted.calls.map((row) => row.result as Json);
    // The document on `/` mounts nothing of the saved page; a parameter route is not named.
    expect(fixed, JSON.stringify(fixed)).toMatchObject({
      status: "saved",
      rendered: {
        outcome: "not-observed",
        reason: "not-shown",
        observe: { routes: [] },
      },
    });
    expect(observed, JSON.stringify(observed).slice(0, 2_000)).toMatchObject({
      outcome: "ok",
      ended: "completed",
      from: "/",
      page: { route: SETTINGS_ROUTE },
    });
    // A current release and a valid page are the unwritten defaults.
    expect(observed!.release).toBeUndefined();
    expect(observed!.page.status).toBeUndefined();
    // The rows of the saved release, captured on the route the call opened: `"<text>" @ <site>`.
    const rows = (observed!.page.text as string[]).map((row) => /^"([^"]*)"/u.exec(row)?.[1]);
    expect(rows).toContain("Settings saved");
    expect(rows).not.toContain("Settings 0");
    // The document stays where the agent finished.
    expect(new URL(frame.url()).pathname).toBe(SETTINGS_ROUTE);
    expect(await frame.textContent("#settings")).toBe("Settings saved");
  } catch (error) {
    await reportFailure(scripted);
    throw error;
  } finally {
    if (running) await call(harness, "stop").catch(() => undefined);
    provider = undefined;
    await scripted.close();
  }
}, 900_000);

// Replays (plan karstbox-replays stage 3): a start that carries a replay file registers
// `karst-replay` in the Pi Worker, whose Responses requests the service process's model bridge
// answers from the file; nothing leaves the page and no login is needed.
const REPLAY_PROMPT = "List the project's files.";
const REPLAY_ANSWER = "Listed from the replay.";

it("replays a scenario through karst-replay on the model bridge", async () => {
  routed.length = 0;
  const replay = {
    scenario: {
      source: { model: "openai/gpt-6.1-terra" },
      start: { starter: "empty" },
      turns: [
        {
          prompt: REPLAY_PROMPT,
          messages: [
            { text: "Looking.", calls: [{ id: "t1.s1", tool: "source_list", arguments: {} }] },
            { text: REPLAY_ANSWER },
          ],
        },
      ],
    },
    options: { onDivergence: "continue", intervalMs: 1 },
  };
  let running = false;
  try {
    await call(harness, "start", {
      imageVersion: version,
      previewOrigin: harness.origins.preview,
      replay,
    });
    running = true;
    await helmReady(harness);
    const view = await json(harness, "/__karst/project/replay");
    expect(view).toMatchObject({ model: "openai/gpt-6.1-terra", prompts: [REPLAY_PROMPT] });
    const started = await call<Reply>(harness, "request", {
      path: "/__karst/conversations",
      body: { id: crypto.randomUUID(), kind: "helm" },
    });
    const created = JSON.parse(started.text) as Record<string, unknown>;
    expect(created, started.text).toMatchObject({ ok: true, conversationId: expect.any(String) });
    const conversationId = String(created.conversationId);
    const opening = await call<Record<string, unknown>>(harness, "snapshot", { conversationId });
    const selected = await command(
      harness,
      conversationId,
      { type: "set_model", provider: "karst-replay", modelId: "replay" },
      typeof opening.contextToken === "string" ? opening.contextToken : undefined,
    );
    expect(selected, JSON.stringify(selected)).toMatchObject({ ok: true, command: "set_model" });
    const settled = await call<Record<string, unknown>>(harness, "snapshot", { conversationId });
    const prompted = await command(
      harness,
      conversationId,
      { type: "prompt", message: REPLAY_PROMPT },
      typeof settled.contextToken === "string" ? settled.contextToken : undefined,
    );
    expect(prompted, JSON.stringify(prompted)).toMatchObject({ ok: true, command: "prompt" });
    let text = "";
    const deadline = Date.now() + 240_000;
    while (!text.includes(REPLAY_ANSWER)) {
      if (Date.now() > deadline) throw new Error(`no replayed answer: ${text.slice(0, 8_192)}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
      text = JSON.stringify(await call(harness, "snapshot", { conversationId }));
      if (text.includes('"isStreaming":false') && /"stopReason":"(?:error|aborted)"/u.test(text))
        throw new Error(`the replayed turn ended in error: ${text.slice(0, 8_192)}`);
    }
    // The call ran: its result is in the conversation, and no request left for a provider.
    expect(text).toContain("call_t1_m1_c1");
    expect(routed).toEqual([]);
  } catch (error) {
    const out = await call<{ stderr: string }>(harness, "output").catch(() => undefined);
    process.stderr.write(`REPLAY_FAILURE ${out?.stderr.slice(-8_000) ?? ""}\n`);
    throw error;
  } finally {
    if (running) await call(harness, "stop").catch(() => undefined);
  }
}, 600_000);
