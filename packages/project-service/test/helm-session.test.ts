// HelmSession against a scripted fake `pi --mode rpc`
// (`helpers/fake-pi-rpc.mjs`): lazy start, JSONL relay, allowlist, dialog auto-cancel, the lease
// lifecycle in every exit path, shutdown, and seq-ring resume.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import {
  formatHelmEventIdV1,
  ownHelmCommandRequestV1,
  type HelmCommandResponseV1,
  type HelmSseRecordV1,
} from "@karst/chat/protocol";
import { karstKeyExhausted, karstOutputCapRetry } from "@karst/chat/karst-provider";
import { retryableReply } from "@karst/chat/retry-turn";
import { helmInputOfSseRecord, reduceHelm, type HelmState } from "@karst/chat/state";

import { createProjectActivityBus, type ProjectActivityBus } from "../src/activity.js";
import { appRequestRefusedV1 } from "../src/app-request-result.js";
import { appSenderOf, type AppSenderV1 } from "../src/app-requests.js";
import {
  HELM_SEQ_RING_SIZE,
  HelmSession,
  type HelmAttachmentPort,
  type HelmLaunchDependencies,
  type HelmSessionOptions,
} from "../src/helm-session.js";
import { TWO_HELM_INSTRUCTION_SETS } from "./fixtures/instruction-sets.js";
import { karstErrorMessages } from "./helpers/karst-key-errors.js";
import type { KarstKeys } from "../src/karst-keys.js";
import {
  karstboxProviderPolicy,
  karstboxProviderPolicyWithoutNodeEgress,
} from "../src/browser-helm-launch.js";
import {
  conversationPolicyV1,
  type ConversationOwner,
  type ConversationPolicyV1,
} from "../src/conversation-policy.js";
import type { TurnRecord } from "../src/helm-turn-metrics.js";
import type { NextStepsModels } from "../src/next-steps.js";
import {
  listDevelopmentConversations,
  type HelmSessionCatalogEntry,
} from "../src/conversation-store.js";
import { ProviderCommandError } from "../src/agent-provider-command-error.js";
import {
  createAgentAttachmentRegistry,
  releaseAgentGrant,
  type AgentAttachmentRegistry,
} from "../src/attachment.js";
import { openHelmRunMarkers, type HelmRunMarkers } from "../src/helm-run-marker.js";
import { homePlaceholderMessageV1 } from "../src/home-placeholder-notice.js";
import type { ProjectAgentAttachmentGrant } from "../src/control-protocol.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import type { LocatedProjectRoot } from "../src/project-root.js";
import { RENDER_EVIDENCE_WAIT_MS, type RenderReport } from "../src/render-evidence.js";

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi-rpc.mjs", import.meta.url));
const HEAD = Object.freeze({ sessionId: "s", walEpoch: "e", seq: 1, projectId: "p" });
const TOOLS = Object.freeze([
  Object.freeze({
    name: "inspect",
    description: "Inspect the project.",
    inputSchema: Object.freeze({ type: "object" }),
  }),
]);
const SECRET = "sk-helm-test-secret-4242";

interface Harness {
  readonly session: HelmSession;
  readonly registry: AgentAttachmentRegistry;
  readonly activity: ProjectActivityBus;
  /** The durable run markers, when the harness was asked for them. */
  readonly runMarkers: HelmRunMarkers | undefined;
  readonly calls: string[];
  readonly records: HelmSseRecordV1[];
  /** The snapshot the always-subscribed collector started from. */
  initial: HelmSseRecordV1;
  /** Unsubscribes the collector, leaving the child with no subscriber. */
  stopCollecting(): void;
  readonly responses: HelmCommandResponseV1[];
  readonly project: LocatedProjectRoot;
  readonly logPath: string;
  spawns: number;
  readonly children: { pid: number | undefined; exited: Promise<void> }[];
  state(): HelmState;
  send(command: unknown): Promise<HelmCommandResponseV1>;
  log(): { kind: string; argv?: string[]; names?: string[]; record?: Record<string, unknown> }[];
  grant(): ProjectAgentAttachmentGrant | undefined;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const STANDARD_POLICY = conversationPolicyV1("standard");

/** Remembered preferences selecting `model` (the fake Pi's default level is `low`). */
const selecting = (model: string): HelmLaunchDependencies["preferences"] => ({
  read: async () => ({ harness: "pi", model, reasoning: "low" }),
  replace: async () => undefined,
});

async function harness(
  options: {
    readonly scenario?: Record<string, unknown>;
    readonly launch?: Partial<HelmLaunchDependencies>;
    readonly sourceView?: "accepted" | "draft";
    /** The set's configuration revision; a child started under an older one is pending-apply. */
    readonly configurationRevision?: () => number;
    readonly listSource?: (
      request: {
        readonly view?: "accepted" | "draft";
        readonly pathPrefix?: string;
        readonly limit?: number;
        readonly cursor?: string;
      },
      sessionId: string | undefined,
    ) => Promise<import("@karst/chat/protocol").JsonValue>;
    readonly catalogComponents?: () => import("@karst/chat/protocol").HelmCatalogComponentsV1;
    readonly listSessions?: (
      projectRoot: string,
      karstDirectory: string,
    ) => Promise<readonly HelmSessionCatalogEntry[]>;
    readonly confirmOperation?: HelmSessionOptions["confirmOperation"];
    /** Extra ambient variables, such as a temporary `PI_CODING_AGENT_DIR`. */
    readonly env?: Readonly<Record<string, string>>;
    readonly runMarkers?: true;
    /** Who opened the conversation (default a Helm chat). */
    readonly owner?: ConversationOwner;
    /** The conversation's writer holds and its question registry. */
    readonly writerHolds?: HelmSessionOptions["writerHolds"];
    readonly questions?: HelmSessionOptions["questions"];
    /** The gateway's feed clients render evidence counts. */
    readonly feedClients?: HelmSessionOptions["feedClients"];
    /** The tab a document's latest carrier named. */
    readonly clientTab?: HelmSessionOptions["clientTab"];
    /** The conversation's current policy (default standard). */
    readonly policy?: () => ConversationPolicyV1;
    /** The scenario of the n-th launch (from 1), when it differs from `scenario`. */
    readonly launchScenario?: (launch: number) => Record<string, unknown> | undefined;
    /** The saved Karst keys a run's exhausted `karst` request switches. */
    readonly karstKeys?: HelmSessionOptions["karstKeys"];
    /** Provider session claims (none by default). */
    readonly claims?: HelmSessionOptions["claims"];
  } = {},
): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), "karst-helm-session-"));
  const karstDirectory = join(root, ".karst");
  for (const directory of ["tmp", "state", "sockets"]) {
    await mkdir(join(karstDirectory, directory), { recursive: true, mode: 0o700 });
  }
  const project: LocatedProjectRoot = Object.freeze({
    root,
    configurationPath: join(root, "karst.json"),
    karstDirectory,
    socketsDirectory: join(karstDirectory, "sockets"),
    controlSocketPath: join(karstDirectory, "sockets", "control.sock"),
  });
  const logPath = join(root, "fake-pi.log");
  const activity = createProjectActivityBus();
  const registry = createAgentAttachmentRegistry(join(project.socketsDirectory, "agent.sock"));
  const calls: string[] = [];
  let lastGrant: ProjectAgentAttachmentGrant | undefined;
  const conversationOf = new Map<string, string>();
  // The runtime's handlers, minus composition: the real registry and the same activity events.
  const attachment: HelmAttachmentPort = {
    async attachConversation(binding) {
      calls.push("attach");
      const lease = registry.attach(HEAD);
      conversationOf.set(lease.attachmentId, binding.conversationId);
      activity.emit({
        kind: "agent-attached",
        attachmentId: lease.attachmentId,
        conversation: binding.conversationId,
        preset: binding.policy.preset,
        instructionSet: binding.instructionSet,
        promptDigest: "sha256:5e1f",
      });
      lastGrant = {
        ...lease,
        prompt: "SYSTEM PROMPT",
        manifest: { tools: TOOLS },
      } as unknown as ProjectAgentAttachmentGrant;
      return lastGrant;
    },
    releaseAgent: (grant) =>
      releaseAgentGrant(
        registry,
        {
          rollbackAgent(request) {
            calls.push("rollback");
            if (!registry.rollback(request)) throw new Error("rollback mismatch");
            activity.emit({
              kind: "agent-detached",
              attachmentId: request.attachmentId,
              conversation: conversationOf.get(request.attachmentId),
              preset: "standard",
              reason: "detached",
            });
          },
          async detachAgent(request) {
            calls.push("detach");
            if (!(await registry.detach(request))) return;
            activity.emit({
              kind: "agent-detached",
              attachmentId: request.attachmentId,
              conversation: conversationOf.get(request.attachmentId),
              preset: "standard",
              reason: "detached",
            });
          },
        },
        grant,
      ),
    liveAttachment: (attachmentId) =>
      (attachmentId === undefined ? registry.live : registry.get(attachmentId))?.attachmentId ??
      null,
  };
  const records: HelmSseRecordV1[] = [];
  const responses: HelmCommandResponseV1[] = [];
  const children: Harness["children"] = [];
  const runMarkers = options.runMarkers ? openHelmRunMarkers(karstDirectory) : undefined;
  const h: Harness = {
    session: undefined as unknown as HelmSession,
    registry,
    activity,
    runMarkers,
    calls,
    records,
    initial: undefined as unknown as HelmSseRecordV1,
    stopCollecting: () => undefined,
    responses,
    project,
    logPath,
    spawns: 0,
    children,
    state() {
      const subscription = h.session.subscribe(undefined, () => undefined);
      subscription.unsubscribe();
      const snapshot = subscription.initial[0];
      if (snapshot?.kind !== "snapshot") throw new Error("expected a snapshot");
      return snapshot.state;
    },
    async send(command) {
      const type = (command as { type?: string }).type;
      const contextSensitive =
        [
          "prompt",
          "steer",
          "follow_up",
          "fork",
          "navigate_tree",
          "set_session_name",
          "retry",
        ].includes(type ?? "") ||
        (type === "source_list" &&
          ((command as { request?: { view?: string } }).request?.view ?? options.sourceView) ===
            "draft");
      const response = await h.session.command({
        id: `r${String(responses.length)}`,
        command: command as never,
        ...(contextSensitive ? { expectedContextToken: h.state().contextToken ?? undefined } : {}),
      });
      responses.push(response);
      return response;
    },
    log() {
      if (!existsSync(logPath)) return [];
      return readFileSync(logPath, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line));
    },
    grant: () => lastGrant,
  };
  const session = new HelmSession({
    project,
    projectFs: nodeProjectRootFileSystem,
    instructionSets: TWO_HELM_INSTRUCTION_SETS,
    attachment,
    activity,
    ...(runMarkers === undefined ? {} : { runMarkers }),
    // A Helm chat the set minted: its first start launches Pi under this id.
    conversation: {
      conversationId: globalThis.crypto.randomUUID(),
      owner: options.owner ?? "helm",
      policy: options.policy ?? (() => STANDARD_POLICY),
    },
    ...(options.listSource === undefined
      ? {}
      : { listSource: options.listSource, sourceView: options.sourceView }),
    ...(options.listSessions === undefined ? {} : { listSessions: options.listSessions }),
    ...(options.catalogComponents === undefined
      ? {}
      : { catalogComponents: options.catalogComponents }),
    ...(options.confirmOperation === undefined
      ? {}
      : { confirmOperation: options.confirmOperation }),
    ...(options.configurationRevision === undefined
      ? {}
      : { configurationRevision: options.configurationRevision }),
    ...(options.writerHolds === undefined ? {} : { writerHolds: options.writerHolds }),
    ...(options.questions === undefined ? {} : { questions: options.questions }),
    ...(options.feedClients === undefined ? {} : { feedClients: options.feedClients }),
    ...(options.clientTab === undefined ? {} : { clientTab: options.clientTab }),
    ...(options.karstKeys === undefined ? {} : { karstKeys: options.karstKeys }),
    ...(options.claims === undefined ? {} : { claims: options.claims }),
    launch: {
      // Every launch applies its selection; the fake Pi starts on this model and level unless a scenario says otherwise.
      preferences: selecting("fake/fake-model"),
      ambientEnv: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        PI_FAKE_SCENARIO: JSON.stringify(options.scenario ?? {}),
        PI_FAKE_LOG: logPath,
        UNRELATED_SECRET: SECRET,
        // An empty agent directory: the machine's `~/.pi/agent/auth.json` must not choose the route.
        PI_CODING_AGENT_DIR: join(root, "pi-agent"),
        ...options.env,
      },
      spawn: (command, env) => {
        h.spawns += 1;
        const scenario = options.launchScenario?.(h.spawns);
        const child = spawn(process.execPath, [FAKE_PI, ...command.argv], {
          cwd: command.cwd,
          env: {
            ...env,
            ...(scenario === undefined ? {} : { PI_FAKE_SCENARIO: JSON.stringify(scenario) }),
          },
          stdio: ["pipe", "pipe", "pipe"],
        });
        children.push({
          pid: child.pid,
          exited: new Promise((resolve) => child.once("exit", () => resolve())),
        });
        return child;
      },
      piExtensionPath: () => "/opt/karst/pi-mcp-extension.js",
      stopGraceMs: 500,
      ...options.launch,
    },
  });
  (h as { session: HelmSession }).session = session;
  const collector = session.subscribe(undefined, (record) => records.push(record));
  h.initial = collector.initial[0]!;
  h.stopCollecting = collector.unsubscribe;
  cleanups.push(async () => {
    await session.close();
    await Promise.all(children.map((child) => child.exited));
    await rm(root, { recursive: true, force: true });
  });
  return h;
}

async function until(label: string, probe: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function actionTypes(records: readonly HelmSseRecordV1[]): string[] {
  return records.flatMap((record) => (record.kind === "action" ? [record.action.type] : []));
}

function replay(initial: HelmSseRecordV1, rest: readonly HelmSseRecordV1[]): HelmState {
  if (initial.kind !== "snapshot") throw new Error("expected a snapshot");
  let state = initial.state;
  for (const record of rest) {
    const input = helmInputOfSseRecord(record);
    if (input !== null) state = reduceHelm(state, input);
  }
  return state;
}

/** `.karst/tmp/agent`, with each per-launch directory's files listed as `<launch>/<name>`. */
function agentFiles(project: LocatedProjectRoot): string[] {
  const directory = join(project.karstDirectory, "tmp", "agent");
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? readdirSync(join(directory, entry.name)).map((name) => `<launch>/${name}`)
        : [entry.name],
    )
    .sort();
}

describe("HelmSession lifecycle", () => {
  it("starts Pi lazily on the first prompt, over RPC argv, and relays the run until settled", async () => {
    const h = await harness({ scenario: { text: "line separated" } });
    expect(h.state()).toMatchObject({ connection: "idle", attachment: "none" });
    expect(h.spawns).toBe(0);

    const response = await h.send({ type: "prompt", message: "build it" });
    expect(response).toStrictEqual({ id: "r0", ok: true, command: "prompt" });
    await until(
      "settled reply and tree",
      () =>
        h.state().messages.length === 2 &&
        h.state().connection === "idle" &&
        h.state().tree?.entries.length === 2,
    );

    // The new chat's id, minted by Karst before the start, names the file Pi creates in the project store.
    const argv = h.log().find((entry) => entry.kind === "argv")!.argv!;
    const minted = argv[argv.indexOf("--session-id") + 1]!;
    expect(minted).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    expect(argv.slice(-6)).toStrictEqual([
      "--mode",
      "rpc",
      "--session-id",
      minted,
      "--session-dir",
      join(h.project.karstDirectory, "state", "conversations"),
    ]);
    expect(argv).not.toContain("build it");
    const env = h.log().find((entry) => entry.kind === "env")!.names!;
    expect(env).toContain("KARST_PI_MCP_CONFIG");
    expect(env).not.toContain("UNRELATED_SECRET");
    expect(
      h
        .log()
        .filter((entry) => entry.kind === "stdin")
        .map((entry) => entry.record!.type),
    ).toStrictEqual([
      "get_state",
      "get_state",
      "get_state",
      "get_messages",
      "get_tree",
      "get_session_stats",
      "prompt",
      "get_session_stats",
      "get_tree",
    ]);

    // The turn's route is published first, then the start.
    expect(
      actionTypes(h.records)
        .filter((type) => type !== "notice" && type !== "route-updated")
        .slice(0, 6),
    ).toStrictEqual([
      "attachment",
      "starting",
      "replace-conversation",
      "started",
      // The settle's continuation decision, then the tree Pi is asked for after it.
      "continuation",
      "tree-updated",
    ]);
    expect(actionTypes(h.records)[0]).toBe("route-updated");
    const state = h.state();
    expect(state).toMatchObject({
      attachment: "browser",
      session: { id: minted, name: "Fake" },
      model: { provider: "fake", id: "fake-model", thinking: "low" },
    });
    // LF-only framing keeps U+2028 inside the JSON string.
    expect(JSON.stringify(state.messages[1])).toContain("line separated");
    expect(state.notices).toContainEqual({ kind: "notify", level: "info", message: "tool ready" });
    expect(h.calls).toStrictEqual(["attach"]);
    expect(agentFiles(h.project)).toStrictEqual([
      "<launch>/mcp-client.json",
      "<launch>/pi-mcp-bridge.json",
      "<launch>/system-prompt.md",
    ]);
    // A browser that started from the first snapshot and applied every record agrees.
    const fresh = h.session.subscribe(undefined, () => undefined);
    fresh.unsubscribe();
    expect(replay(h.initial, h.records)).toStrictEqual(
      (fresh.initial[0] as { state: HelmState }).state,
    );
    // A second start is a no-op while Pi runs.
    expect(await h.send({ type: "start" })).toStrictEqual({ id: "r1", ok: true, command: "start" });
    expect(h.spawns).toBe(1);
  });

  it("re-checks the allowlist and refuses Pi commands while no Pi runs, without spawning", async () => {
    const h = await harness({ scenario: { unsupportedCommands: ["get_commands"] } });
    const bash = await h.send({ type: "bash", command: "ls" });
    expect(bash).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
    });
    const early = await h.send({ type: "get_state" });
    expect(early).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_HELM_SESSION_ENDED" } },
    });
    expect(h.spawns).toBe(0);
    expect(h.calls).toStrictEqual([]);

    await h.send({ type: "start" });
    const refused = await h.send({ type: "export_html" });
    expect(refused).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
    });
    const piError = await h.send({ type: "get_commands" });
    expect(piError).toMatchObject({
      ok: false,
      failure: { kind: "pi", command: "get_commands", error: "unsupported command: get_commands" },
    });
    expect(
      h
        .log()
        .filter((entry) => entry.kind === "stdin")
        .map((entry) => entry.record!.type),
    ).toStrictEqual([
      "get_state",
      "get_state",
      "get_state",
      "get_messages",
      "get_tree",
      "get_session_stats",
      "get_commands",
    ]);
    expect(h.state().notices.filter((notice) => notice.kind === "command-refused")).toHaveLength(3);
  });

  it("retains a blocking dialog across reconnect and accepts one matching answer", async () => {
    const h = await harness({ scenario: { dialog: "confirm" } });
    await h.send({ type: "prompt", message: "go" });
    await until("pending dialog", () => h.state().pendingUi.length === 1);
    expect(h.session.subscribe(undefined, () => undefined).initial[0]).toMatchObject({
      kind: "snapshot",
      state: { pendingUi: [{ id: "dlg-1", method: "confirm" }] },
    });
    expect(
      await h.send({ type: "extension_ui_response", id: "dlg-1", value: "yes" }),
    ).toMatchObject({ ok: false, failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } } });
    expect(
      await h.send({ type: "extension_ui_response", id: "dlg-1", confirmed: true }),
    ).toMatchObject({ ok: true });
    await until(
      "settled reply",
      () => h.state().messages.length === 2 && h.state().connection === "idle",
    );
    const answer = h
      .log()
      .find((entry) => entry.kind === "stdin" && entry.record!.type === "extension_ui_response");
    expect(answer?.record).toStrictEqual({
      type: "extension_ui_response",
      id: "dlg-1",
      confirmed: true,
    });
    const state = h.state();
    expect(state.pendingUi).toStrictEqual([]);
    expect(
      await h.send({ type: "extension_ui_response", id: "dlg-1", confirmed: true }),
    ).toMatchObject({ ok: false, failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } } });
  });

  it.each([
    ["select", { value: "alpha" }],
    ["input", { value: "Ada" }],
    ["editor", { value: "line 1\nline 2" }],
    ["confirm", { cancelled: true }],
  ] as const)("answers or cancels a %s dialog with its Pi shape", async (method, response) => {
    const h = await harness({ scenario: { dialog: method } });
    await h.send({ type: "prompt", message: "go" });
    await until("pending dialog", () => h.state().pendingUi.length === 1);
    expect(await h.send({ type: "extension_ui_response", id: "dlg-1", ...response })).toMatchObject(
      { ok: true },
    );
    await until(
      "settled",
      () => h.state().connection === "idle" && h.state().messages.length === 2,
    );
    expect(h.state().pendingUi).toStrictEqual([]);
    if ("cancelled" in response)
      expect(h.state().notices).toContainEqual({
        kind: "dialog-cancelled",
        requestId: "dlg-1",
        method,
        title: "Proceed?",
      });
  });

  it("refuses an invalid selection and fences two tabs racing to answer", async () => {
    const h = await harness({ scenario: { dialog: "select" } });
    await h.send({ type: "prompt", message: "go" });
    await until("pending dialog", () => h.state().pendingUi.length === 1);
    expect(
      await h.send({ type: "extension_ui_response", id: "dlg-1", value: "gamma" }),
    ).toMatchObject({ ok: false, failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } } });
    const answers = await Promise.all([
      h.session.command({
        id: "tab-a",
        command: { type: "extension_ui_response", id: "dlg-1", value: "alpha" },
      }),
      h.session.command({
        id: "tab-b",
        command: { type: "extension_ui_response", id: "dlg-1", value: "beta" },
      }),
    ]);
    expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
    expect(answers.filter((answer) => !answer.ok)).toMatchObject([
      { failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } } },
    ]);
    await until(
      "settled",
      () => h.state().connection === "idle" && h.state().messages.length === 2,
    );
    expect(
      h
        .log()
        .filter(
          (entry) => entry.kind === "stdin" && entry.record!.type === "extension_ui_response",
        ),
    ).toHaveLength(1);
  });

  it("expires a timed dialog and clears an untimed dialog on abort or child exit", async () => {
    const timed = await harness({ scenario: { dialog: "input", dialogTimeoutMs: 40 } });
    await timed.send({ type: "prompt", message: "go" });
    await until("timeout", () =>
      timed.state().notices.some((notice) => notice.kind === "dialog-timed-out"),
    );
    expect(timed.state().pendingUi).toStrictEqual([]);
    expect(
      await timed.send({ type: "extension_ui_response", id: "dlg-1", value: "late" }),
    ).toMatchObject({ ok: false, failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } } });

    const aborted = await harness({ scenario: { dialog: "editor" } });
    await aborted.send({ type: "prompt", message: "go" });
    await until("pending editor", () => aborted.state().pendingUi.length === 1);
    expect(await aborted.send({ type: "abort" })).toMatchObject({ ok: true });
    expect(aborted.state().pendingUi).toStrictEqual([]);
    await until(
      "Pi settled after editor cancellation",
      () => aborted.state().messages.length === 2 && aborted.state().connection === "idle",
    );
    expect(
      aborted
        .log()
        .filter(
          (entry) =>
            entry.kind === "stdin" &&
            ["extension_ui_response", "abort"].includes(String(entry.record!.type)),
        )
        .map((entry) => entry.record),
    ).toStrictEqual([
      { type: "extension_ui_response", id: "dlg-1", cancelled: true },
      { type: "abort", id: expect.any(String) },
    ]);
    expect(
      await aborted.send({ type: "extension_ui_response", id: "dlg-1", value: "late" }),
    ).toMatchObject({ ok: false, failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } } });

    const exited = await harness({ scenario: { dialog: "confirm" } });
    await exited.send({ type: "prompt", message: "go" });
    await until("pending confirm", () => exited.state().pendingUi.length === 1);
    await exited.send({ type: "stop" });
    expect(exited.state().pendingUi).toStrictEqual([]);
  });

  it("retains editor text as an explicit offer until the matching dismissal", async () => {
    const h = await harness({ scenario: { editorText: "suggested text" } });
    await h.send({ type: "prompt", message: "go" });
    await until("editor text request", () => h.state().editorRequest !== null);
    expect(h.state().editorRequest).toStrictEqual({ id: "editor-1", text: "suggested text" });
    expect(await h.send({ type: "dismiss_editor_request", id: "other" })).toMatchObject({
      ok: false,
      failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
    });
    expect(await h.send({ type: "dismiss_editor_request", id: "editor-1" })).toMatchObject({
      ok: true,
    });
    expect(h.state().editorRequest).toBeNull();
  });

  it("surfaces an undecodable Pi line as a malformed notice and keeps relaying", async () => {
    const h = await harness({
      scenario: {
        rawLines: ["{not json", JSON.stringify({ type: "tool_execution_end", toolCallId: 7 })],
      },
    });
    await h.send({ type: "prompt", message: "go" });
    await until(
      "settled reply",
      () => h.state().messages.length === 2 && h.state().connection === "idle",
    );
    expect(h.state().notices.filter((notice) => notice.kind === "unknown-pi-event")).toStrictEqual([
      { kind: "unknown-pi-event", reason: "malformed", rawType: null },
      { kind: "unknown-pi-event", reason: "malformed", rawType: "tool_execution_end" },
    ]);
  });

  it("rolls back an unconsumed grant when Pi exits before its extension connects", async () => {
    const h = await harness({ scenario: { exitOnPrompt: 3, stderr: SECRET } });
    await h.send({ type: "prompt", message: "go" });
    await until("ended", () => h.state().connection === "ended" && h.state().attachment === "none");
    expect(h.calls).toStrictEqual(["attach", "rollback"]);
    expect(h.registry.live).toBeNull();
    expect(h.state().notices).toContainEqual(
      expect.objectContaining({
        kind: "session-ended",
        exitCode: 3,
        signal: null,
        diagnostic: expect.objectContaining({ code: "KST_HELM_SESSION_ENDED" }),
      }),
    );
    await until("files removed", () => agentFiles(h.project).length === 0);
    // No lease leak: the next start attaches again.
    await h.send({ type: "start" });
    expect(h.calls).toStrictEqual(["attach", "rollback", "attach"]);
    expect(h.state()).toMatchObject({ connection: "idle", attachment: "browser" });
    // Pi's stderr reaches no record and no response.
    expect(JSON.stringify([h.records, h.responses])).not.toContain(SECRET);
  });

  it("refuses start and rolls back when Pi exits before answering hydration", async () => {
    const h = await harness({ scenario: { exitOnStart: 9 } });
    const response = await h.send({ type: "start" });
    expect(response).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_HELM_SESSION_ENDED" } },
    });
    expect(h.calls).toStrictEqual(["attach", "rollback"]);
    expect(h.registry.live).toBeNull();
    expect(h.state()).toMatchObject({ connection: "ended", attachment: "none" });
  });

  it("detaches its exact grant on exit without releasing a newer terminal grant", async () => {
    const h = await harness({ scenario: { exitOnPrompt: 4 } });
    await h.send({ type: "start" });
    h.registry.consume(h.grant()!.credential);
    await h.send({ type: "prompt", message: "crash" });
    await until("ended", () => h.state().connection === "ended" && h.state().attachment === "none");
    expect(h.calls).toStrictEqual(["attach", "detach"]);
    expect(h.registry.live).toBeNull();

    await h.send({ type: "start" });
    const consumed = h.registry.consume(h.grant()!.credential);
    await h.registry.release(consumed.incarnation);
    const terminal = h.registry.attach(HEAD);
    h.activity.emit({
      kind: "agent-attached",
      attachmentId: terminal.attachmentId,
      preset: "standard",
      instructionSet: [],
      promptDigest: "sha256:5e1f",
    });
    expect(h.state()).toMatchObject({ attachment: "none", contextReady: false });
    expect(await h.send({ type: "prompt", message: "must not run" })).toMatchObject({
      ok: false,
      failure: { diagnostic: { repair: { params: { reason: "context-stale" } } } },
    });
    expect(
      h.log().some((entry) => entry.kind === "stdin" && entry.record?.message === "must not run"),
    ).toBe(false);
    await h.send({ type: "stop" });
    expect(h.state()).toMatchObject({ connection: "ended", attachment: "none" });
    expect(h.calls).toStrictEqual(["attach", "detach", "attach", "detach"]);
    expect(h.registry.live?.attachmentId).toBe(terminal.attachmentId);
  });

  it("stop releases the lease, ends Pi without a diagnostic, removes files, and refuses later Pi commands", async () => {
    const h = await harness();
    await h.send({ type: "start" });
    // Consumed just before the release: authoring detaches it; Helm's copy carries no consume.
    h.registry.consume(h.grant()!.credential);
    expect(await h.send({ type: "stop" })).toStrictEqual({ id: "r1", ok: true, command: "stop" });
    expect(h.calls).toStrictEqual(["attach", "detach"]);
    expect(h.registry.live).toBeNull();
    expect(agentFiles(h.project)).toStrictEqual([]);
    const ended = h.state().notices.find((notice) => notice.kind === "session-ended");
    expect(ended).toStrictEqual({ kind: "session-ended", exitCode: 0, signal: null });
    expect(h.state()).toMatchObject({ connection: "ended", attachment: "none" });
    expect(await h.send({ type: "abort" })).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_HELM_SESSION_ENDED" } },
    });
    expect(await h.send({ type: "stop" })).toMatchObject({ ok: true });
  });

  it("a release of a grant already gone answers done, with no fault", async () => {
    const h = await harness();
    await h.send({ type: "start" });
    const grant = h.grant()!;
    h.registry.consume(grant.credential);
    // Released elsewhere first (a terminal detach): authoring holds no grant by this id.
    expect(await h.registry.detach(grant)).toBe(true);
    const faults: string[] = [];
    h.activity.subscribe((event) => {
      if (event.kind === "note" && event.level === "error") faults.push(event.message);
    });
    expect(await h.send({ type: "stop" })).toMatchObject({ ok: true });
    expect(h.calls).toStrictEqual(["attach", "detach"]);
    expect(h.registry.attachmentIds).toStrictEqual([]);
    expect(faults).toStrictEqual([]);
    expect(h.state()).toMatchObject({ connection: "ended", attachment: "none" });
  });

  it("a release with a wrong credential refuses: only an absent grant answers done", async () => {
    const registry = createAgentAttachmentRegistry("/tmp/agent.sock");
    const grant = registry.attach(HEAD);
    registry.consume(grant.credential);
    const release = (credential: string) =>
      releaseAgentGrant(
        registry,
        {
          rollbackAgent: () => {
            throw new Error("a consumed grant never rolls back");
          },
          detachAgent: async (request) => {
            registry.authorize(request);
            await registry.detach(request);
          },
        },
        { attachmentId: grant.attachmentId, credential },
      );
    await expect(release("wrong")).rejects.toMatchObject({
      code: "KST_AGENT_ATTACHMENT_REFUSED",
      repair: { params: { reason: "invalid-credential" } },
    });
    expect(registry.attachmentIds).toStrictEqual([grant.attachmentId]);
    await release(grant.credential);
    expect(registry.attachmentIds).toStrictEqual([]);
    await release(grant.credential);
  });

  it("shutdown ends Pi, releases its exact lease after close, and is idempotent", async () => {
    const h = await harness();
    await h.send({ type: "start" });
    const child = h.children[0]!;
    await Promise.all([h.session.close(), h.session.close()]);
    await child.exited;
    expect(() => process.kill(child.pid!, 0)).toThrow();
    expect(h.calls).toStrictEqual(["attach", "rollback"]);
    expect(h.registry.live).toBeNull();
    expect(agentFiles(h.project)).toStrictEqual([]);
    expect(await h.send({ type: "start" })).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_AGENT_ATTACHMENT_REFUSED" } },
    });
  });
});

describe("HelmSession run marker", () => {
  it("clears the marker and reads idle when one settle ends a turn Pi auto-retried", async () => {
    const h = await harness({ scenario: { autoRetries: 2 }, runMarkers: true });
    const markedAtRetry: (readonly string[])[] = [];
    let starts = 0;
    h.session.subscribe(undefined, (record) => {
      if (record.kind !== "event") return;
      if (record.event.type === "agent_start") starts += 1;
      if (record.event.type === "auto_retry_start") markedAtRetry.push(h.runMarkers!.ids());
    });

    await h.send({ type: "prompt", message: "go" });
    await until("settled", () => starts === 3 && h.state().connection === "idle");

    const id = h.state().session!.id;
    expect(markedAtRetry).toStrictEqual([[id], [id]]);
    expect(h.runMarkers!.ids()).toStrictEqual([]);
    expect(h.session.turnInProgress()).toBe(false);
    const idle = h.session.turnsIdle().then(() => "idle");
    const waited = new Promise((resolve) => setTimeout(() => resolve("waiting"), 1000));
    expect(await Promise.race([idle, waited])).toBe("idle");
  });
});

describe("HelmSession turn records", () => {
  /** The `agent-turn` notes from the moment this is called. */
  function turnRecords(h: Harness): TurnRecord[] {
    const records: TurnRecord[] = [];
    h.activity.subscribe((event) => {
      if (event.kind === "note" && event.component === "agent-turn")
        records.push(event.detail as TurnRecord);
    });
    return records;
  }

  const refused = {
    content: [{ type: "text", text: "RESULT-TEXT" }],
    details: {
      mcpTool: "source_edit",
      result: { structuredContent: { outcome: "refused" } },
    },
  };
  const toolLines = [
    { type: "agent_start" }, // Pi's retry: agent_start again, still one turn.
    { type: "tool_execution_start", toolCallId: "c1", toolName: "source_edit", args: { a: "ARG" } },
    {
      type: "tool_execution_end",
      toolCallId: "c1",
      toolName: "source_edit",
      result: refused,
      isError: false,
    },
    { type: "tool_execution_start", toolCallId: "c2", toolName: "source_read" },
    { type: "tool_execution_end", toolCallId: "c2", toolName: "source_read", isError: true },
  ].map((line) => JSON.stringify(line));

  it("writes one record per settled turn, with counts and no message content", async () => {
    const h = await harness({ scenario: { text: "REPLY-TEXT", rawLines: toolLines } });
    const records = turnRecords(h);
    await h.send({ type: "prompt", message: "PROMPT-TEXT" });
    await until("first turn", () => records.length === 1);
    const conversationId = h.state().session!.id;
    expect(records[0]).toMatchObject({
      conversationId,
      model: "fake/fake-model",
      outcome: "finished",
      lastStopReason: "stop",
      steps: 1,
      tokens: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 },
      toolCalls: 2,
      toolFailures: 1,
      refusedCalls: 1,
    });
    expect(records[0]).not.toHaveProperty("exit");
    expect(JSON.stringify(records[0])).not.toMatch(/PROMPT-TEXT|REPLY-TEXT|RESULT-TEXT|ARG/u);

    await until("idle", () => h.state().connection === "idle");
    await h.send({ type: "prompt", message: "again" });
    await until("second turn", () => records.length === 2);
    await h.session.close();
    expect(records).toHaveLength(2);
  });

  it.each([
    ["error", "error"],
    ["aborted", "aborted"],
  ])("records a turn Pi settled after a reply that ended as %s", async (stopReason, outcome) => {
    const h = await harness({ scenario: { stopReason } });
    const records = turnRecords(h);
    await h.send({ type: "prompt", message: "go" });
    await until("record", () => records.length === 1);
    await h.session.close();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ outcome, lastStopReason: stopReason });
  });

  it("records a turn the service stopped once, as session-ended", async () => {
    const h = await harness({ scenario: { dialog: "confirm" } });
    const records = turnRecords(h);
    await h.send({ type: "prompt", message: "go" });
    await until("turn running", () => h.state().pendingUi.length === 1);
    expect(records).toHaveLength(0);
    await h.send({ type: "stop" });
    await until("ended", () => h.state().connection === "ended");
    await h.session.close();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      conversationId: expect.any(String),
      model: "fake/fake-model",
      outcome: "session-ended",
      lastStopReason: null,
      steps: 0,
      exit: { requested: true },
    });
    expect(records[0]!.exit).not.toHaveProperty("diagnostic");
  });

  it("adds the render evidence wait of a request made during the turn", async () => {
    const page = "pbc1_page";
    const cursor = { epoch: "e", seq: 4 };
    const h = await harness({
      scenario: { dialog: "confirm" },
      feedClients: () => new Set([page]),
    });
    const records = turnRecords(h);
    h.session.observeSubscribers(new Set([page]));
    h.activity.emit({
      kind: "serving",
      revision: 4,
      acceptedRecordId: "aprr3_b3:saved",
      acceptedRevisionId: "apr2_b3:saved",
      acceptedHead: HEAD,
      publicationRef: "pp1_saved",
      versionId: "v",
      promotionCursor: cursor,
    });
    await h.send({ type: "prompt", message: "go" });
    await until("turn running", () => h.state().pendingUi.length === 1);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const answer = h.session.renderEvidence({
        acceptedRecordId: "aprr3_b3:saved",
        paths: ["src/app.tsx"],
      });
      vi.advanceTimersByTime(300);
      h.session.observeRenderReport(page, {
        cursor,
        state: "installed",
        page: "/",
        modules: ["src/app.tsx"],
        loading: 0,
        diagnostics: [],
      });
      await expect(answer).resolves.toMatchObject({ outcome: "shown" });
    } finally {
      vi.useRealTimers();
    }
    await h.send({ type: "stop" });
    await until("ended", () => h.state().connection === "ended");
    await h.session.close();
    expect(records).toHaveLength(1);
    expect(records[0]!.evidenceWaitMs).toBe(300);
  });

  it("records a turn whose child died once, with the exit and its code", async () => {
    const h = await harness({ scenario: { dialog: "confirm" } });
    const records = turnRecords(h);
    await h.send({ type: "prompt", message: "go" });
    await until("turn running", () => h.state().pendingUi.length === 1);
    process.kill(h.children[0]!.pid!, "SIGKILL");
    await until("ended", () => h.state().connection === "ended");
    await h.session.close();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      outcome: "session-ended",
      exit: {
        exitCode: null,
        signal: "SIGKILL",
        requested: false,
        diagnostic: "KST_HELM_SESSION_ENDED",
      },
    });
  });

  it("writes no record for a prompt that started no turn", async () => {
    const h = await harness({ scenario: { refusePromptNumber: 1 } });
    const records = turnRecords(h);
    expect(await h.send({ type: "prompt", message: "go" })).toMatchObject({ ok: false });
    await h.session.close();
    expect(records).toHaveLength(0);
  });
});

describe("HelmSession context usage", () => {
  const stdinTypes = (h: Harness) =>
    h
      .log()
      .filter((entry) => entry.kind === "stdin")
      .map((entry) => entry.record!.type as string);

  it("asks Pi when it attaches, after a turn, a model change and a compaction, with Pi's compaction point", async () => {
    let reads = 0;
    const h = await harness({
      scenario: { sessionStats: true },
      launch: {
        // Pi's settings: the fake model compacts 16,384 tokens before its window; the other model never.
        compactionSettings: async () => {
          reads += 1;
          return async (model) =>
            model.provider === "other"
              ? { enabled: false, reserveTokens: 16_384 }
              : { enabled: true, reserveTokens: 16_384 };
        },
      },
    });
    expect(h.state().contextUsage).toBeNull();

    await h.send({ type: "start" });
    await until("usage at attach", () => h.state().contextUsage !== null);
    expect(h.state().contextUsage).toStrictEqual({
      tokens: 0,
      contextWindow: 200_000,
      autoCompactAt: 183_616,
    });

    await h.send({ type: "prompt", message: "build it" });
    await until("usage after the turn", () => h.state().contextUsage?.tokens === 2000);

    await h.send({ type: "set_model", provider: "other", modelId: "another" });
    await until("usage on the new model", () => h.state().contextUsage?.contextWindow === 100_000);
    expect(h.state().contextUsage).toStrictEqual({
      tokens: 2000,
      contextWindow: 100_000,
      autoCompactAt: "off",
    });

    // Right after a compaction Pi does not know the count: the usage is unknown, not estimated.
    expect(await h.send({ type: "compact" })).toMatchObject({ ok: true, command: "compact" });
    await until("usage unknown after compaction", () => h.state().contextUsage === null);

    // One stats read at each of the four points, each written where it was asked; Pi's settings once.
    expect(stdinTypes(h)).toStrictEqual([
      "get_state",
      "get_state",
      "get_state",
      "get_messages",
      "get_tree",
      "get_session_stats",
      "prompt",
      "get_session_stats",
      "get_tree",
      "set_model",
      "get_state",
      "get_session_stats",
      "compact",
      "get_session_stats",
    ]);
    expect(reads).toBe(1);
    const fresh = h.session.subscribe(undefined, () => undefined);
    fresh.unsubscribe();
    expect(replay(h.initial, h.records)).toStrictEqual(
      (fresh.initial[0] as { state: HelmState }).state,
    );
  });

  it("marks the compaction point unknown when Pi's settings cannot be read", async () => {
    const h = await harness({
      scenario: { sessionStats: true },
      launch: { compactionSettings: async () => undefined },
    });
    await h.send({ type: "start" });
    await until("usage at attach", () => h.state().contextUsage !== null);
    expect(h.state().contextUsage).toStrictEqual({
      tokens: 0,
      contextWindow: 200_000,
      autoCompactAt: "unknown",
    });
  });

  const usageUpdates = (h: Harness) =>
    h.records.flatMap((record) =>
      record.kind === "action" && record.action.type === "context-usage-updated"
        ? [record.action.usage]
        : [],
    );

  it("applies only the latest answer: an older one that arrives after a model change is dropped", async () => {
    // Each answer carries the count as it was when asked, 300 ms later: the attach's ask is
    // still unanswered when the model changes and the service asks again.
    const h = await harness({
      scenario: { sessionStats: true, sessionStatsDelayMs: 300 },
      launch: {
        compactionSettings: async () => async () => ({ enabled: true, reserveTokens: 16_384 }),
      },
    });
    await h.send({ type: "start" });
    await h.send({ type: "set_model", provider: "other", modelId: "another" });
    await until("usage on the new model", () => h.state().contextUsage !== null);
    // Both answers are in once the later one applied; the older window never showed.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(stdinTypes(h).filter((type) => type === "get_session_stats")).toHaveLength(2);
    expect(usageUpdates(h)).toStrictEqual([
      { tokens: 0, contextWindow: 100_000, autoCompactAt: 83_616 },
    ]);
  });

  it("reports a malformed answer and shows no count", async () => {
    const h = await harness({ scenario: { sessionStats: true, sessionStatsAnswer: "malformed" } });
    await h.send({ type: "start" });
    await until("notice", () =>
      h.state().notices.some((notice) => notice.kind === "unknown-pi-event"),
    );
    expect(h.state().notices).toContainEqual({
      kind: "unknown-pi-event",
      reason: "malformed",
      rawType: "get_session_stats",
    });
    expect(h.state().contextUsage).toBeNull();
    expect(usageUpdates(h)).toStrictEqual([]);
  });

  it("applies nothing when Pi exits before it answers", async () => {
    let reads = 0;
    const h = await harness({
      scenario: { sessionStats: true, sessionStatsAnswer: "exit" },
      launch: {
        compactionSettings: async () => {
          reads += 1;
          return async () => ({ enabled: true, reserveTokens: 16_384 });
        },
      },
    });
    await h.send({ type: "start" });
    await until("ended", () => h.state().connection === "ended");
    expect(stdinTypes(h)).toContain("get_session_stats");
    expect(h.state().contextUsage).toBeNull();
    expect(usageUpdates(h)).toStrictEqual([]);
    expect(h.state().notices.filter((notice) => notice.kind === "unknown-pi-event")).toEqual([]);
    expect(reads).toBe(0);
  });

  it("reads Pi's settings again after a failed read, and keeps a read that succeeded", async () => {
    let reads = 0;
    const h = await harness({
      scenario: { sessionStats: true },
      launch: {
        // The first read fails (Pi held its settings lock); later ones succeed.
        compactionSettings: async () => {
          reads += 1;
          if (reads === 1) throw new Error("settings lock held");
          return async () => ({ enabled: true, reserveTokens: 16_384 });
        },
      },
    });
    await h.send({ type: "start" });
    await until("usage at attach", () => h.state().contextUsage !== null);
    expect(h.state().contextUsage?.autoCompactAt).toBe("unknown");
    await h.send({ type: "prompt", message: "build it" });
    await until("usage after the turn", () => h.state().contextUsage?.tokens === 2000);
    expect(h.state().contextUsage?.autoCompactAt).toBe(183_616);
    await h.send({ type: "set_model", provider: "other", modelId: "another" });
    await until("usage on the new model", () => h.state().contextUsage?.contextWindow === 100_000);
    expect(reads).toBe(2);
  });
});

const FAKE_USAGE = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

const HEX = "0".repeat(32);
/** The project basis every `edit` result names. */
const EDIT_BASIS = {
  kind: "project",
  snapshot: {
    revision: 3,
    accepted: { acceptedRevisionId: `apr2_b3:${HEX}`, acceptedRecordId: `aprr3_b3:${HEX}` },
    head: { sessionId: "session", walEpoch: "epoch", seq: 7, projectId: `npr2_b3:${HEX}` },
    derivationContextId: `dc1_b3:${HEX}`,
  },
};
let edits = 0;
/**
 * One writer call (`apply_patch` unless `tool` names another) and its result ending `status`, as Pi
 * relays them.
 */
function edit(
  status: "saved" | "refused" | "drafted" | "discarded",
  options: {
    readonly tool?: string;
    readonly diagnostics?: readonly Record<string, unknown>[];
    readonly paths?: readonly string[];
    /** Paths of an NF batch's `modules`, each `spliced`. */
    readonly modules?: readonly string[];
  } = {},
): string[] {
  edits += 1;
  const id = `edit-${String(edits)}`;
  const tool = options.tool ?? "apply_patch";
  const value = {
    revision: 1,
    target: { kind: "project" },
    basis: EDIT_BASIS,
    status,
    draft: {
      generation: 1,
      dirty: status !== "saved" && status !== "discarded",
      invalidated: false,
    },
    diagnostics: options.diagnostics ?? [],
    ...(options.paths === undefined ? {} : { paths: options.paths }),
    ...(options.modules === undefined
      ? {}
      : { modules: options.modules.map((path) => ({ path, change: "spliced", lines: [] })) }),
    ...(status === "saved" ? { savedBasis: EDIT_BASIS } : {}),
  };
  const content = [{ type: "text", text: JSON.stringify(value) }];
  const call = {
    role: "assistant",
    content: [{ type: "toolCall", id, name: tool, arguments: { patch: "*** Begin Patch" } }],
    api: "openai-responses",
    provider: "fake",
    model: "fake-model",
    usage: FAKE_USAGE,
    stopReason: "toolUse",
    timestamp: 2,
  };
  const result = {
    role: "toolResult",
    toolCallId: id,
    toolName: tool,
    content,
    details: { mcpTool: tool, result: { content, structuredContent: value } },
    isError: false,
    timestamp: 2,
  };
  return [
    { type: "message_start", message: { ...call, content: [] } },
    { type: "message_end", message: call },
    { type: "message_start", message: result },
    { type: "message_end", message: result },
  ].map((line) => JSON.stringify(line));
}

describe("HelmSession next-step ideas", () => {
  type Reply = Awaited<ReturnType<NextStepsModels["completeSimple"]>>;
  const IDEAS = [
    { label: "Add task filters", prompt: "Add a filter for overdue tasks on the Tasks page." },
  ];
  function reply(stopReason: Reply["stopReason"] = "stop"): Reply {
    return {
      role: "assistant",
      content: [{ type: "text", text: JSON.stringify({ suggestions: IDEAS }) }],
      api: "openai-codex-responses",
      provider: "openai-codex",
      model: "gpt-6-luna",
      usage: FAKE_USAGE,
      stopReason,
      timestamp: 0,
    } as unknown as Reply;
  }

  /** A turn that saves and answers on `openai-codex`, while Pi reports `fake/fake-model`. */
  const saved = () => ({ rawLines: edit("saved"), provider: "openai-codex", text: "Added." });
  const answer = { provider: "openai-codex", text: "The page lists tasks." };

  interface IdeaPort {
    readonly calls: {
      readonly provider: string;
      readonly model: string;
      readonly signal: AbortSignal;
      /** `agent_settled` events relayed before the call. */
      readonly settles: number;
    }[];
    created: number;
    settles: number;
  }

  async function ideas(
    turns: readonly Record<string, unknown>[],
    options: {
      readonly auth?: boolean;
      readonly reply?: (signal: AbortSignal, index: number) => Promise<Reply>;
      readonly owner?: ConversationOwner;
    } = {},
  ) {
    const port: IdeaPort = { calls: [], created: 0, settles: 0 };
    const models: NextStepsModels = {
      getModel: ((provider: string, id: string) => ({ provider, id })) as never,
      checkAuth: (async () => (options.auth === false ? undefined : { type: "oauth" })) as never,
      completeSimple: (async (
        model: { provider: string; id: string },
        _context: unknown,
        request: { readonly signal: AbortSignal },
      ) => {
        const { signal } = request;
        port.calls.push({
          provider: model.provider,
          model: model.id,
          signal,
          settles: port.settles,
        });
        return (options.reply ?? (async () => reply()))(signal, port.calls.length - 1);
      }) as never,
    };
    const h = await harness({
      scenario: { turns },
      launch: {
        nextStepModels: async () => {
          port.created += 1;
          return models;
        },
      },
      ...(options.owner === undefined ? {} : { owner: options.owner }),
    });
    h.session.observePi(
      () => (port.settles += 1),
      (event) => event.type === "agent_settled",
    );
    await setting(h, true);
    const notes: string[] = [];
    h.activity.subscribe((event) => {
      if (event.kind === "note" && event.component === "next-steps") notes.push(event.message);
    });
    return { h, port, notes };
  }

  const setting = (h: Harness, nextSteps: boolean) =>
    h.session.classifier.settings.update((current) => ({ ...current, nextSteps }));

  /** Sends a prompt or an application send and waits until its turn settled. */
  async function turn(
    h: Harness,
    port: IdeaPort,
    command: Record<string, unknown> = { type: "prompt", message: "Add due dates" },
  ) {
    const before = port.settles;
    expect(await h.send(command)).toMatchObject({ ok: true });
    await until("settled", () => port.settles > before && h.state().connection === "idle");
  }

  /** The decision for a turn that makes no call is synchronous; this only lets a wrong one show. */
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 250));

  it("calls once on the last message's provider, not the model Pi reports", async () => {
    const { h, port, notes } = await ideas([saved()]);
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    expect(h.state().nextSteps).toStrictEqual(IDEAS);
    expect(h.state().model).toMatchObject({ provider: "fake", id: "fake-model" });
    expect(port.calls).toMatchObject([{ provider: "openai-codex", model: "gpt-6-luna" }]);
    expect(notes).toStrictEqual(["ideas"]);
    // Relayed through the reducer: a replay of the records holds the same ideas.
    expect(replay(h.initial, h.records).nextSteps).toStrictEqual(IDEAS);
  });

  it("keeps ideas over an answer-only turn, without a call", async () => {
    const { h, port, notes } = await ideas([saved(), answer]);
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    await turn(h, port);
    await until("note", () => notes.length === 2);
    expect(notes).toStrictEqual(["ideas", "not-saved"]);
    expect(port.calls).toHaveLength(1);
    expect(h.state().nextSteps).toStrictEqual(IDEAS);
  });

  it("a retried failure that ends saved calls once, after its settle", async () => {
    const { h, port, notes } = await ideas([{ ...saved(), autoRetries: 1 }]);
    await turn(h, port);
    await until("note", () => notes.length === 1);
    await quiet();
    expect(notes).toStrictEqual(["ideas"]);
    expect(port.calls).toHaveLength(1);
    expect(port.calls[0]!.settles).toBe(1);
  });

  it.each([
    ["stopped", { ...answer, stopReason: "aborted" }],
    ["failed", { ...answer, stopReason: "error" }],
    ["refused", { rawLines: edit("refused"), provider: "openai-codex", text: "Not finished." }],
    ["Stop after a clean saved reply", { ...saved(), settledAborted: true }],
  ])("clears ideas without a call after a %s turn", async (_label, second) => {
    const { h, port, notes } = await ideas([saved(), second]);
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    await turn(h, port);
    await until("note", () => notes.length === 2);
    expect(notes).toStrictEqual(["ideas", "not-clean"]);
    expect(port.calls).toHaveLength(1);
    expect(h.state().nextSteps).toStrictEqual([]);
  });

  it("asks nothing for a settle with no start", async () => {
    const { h, port, notes } = await ideas([saved(), { settleOnly: true }]);
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    await turn(h, port);
    await quiet();
    expect(port.calls).toHaveLength(1);
    expect(notes).toStrictEqual(["ideas"]);
    expect(h.state().nextSteps).toStrictEqual(IDEAS);
  });

  it("asks in an application chat", async () => {
    const { h, port, notes } = await ideas([saved()], { owner: "application" });
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    expect(h.state().nextSteps).toStrictEqual(IDEAS);
    expect(notes).toStrictEqual(["ideas"]);
  });

  it("never asks in a program chat", async () => {
    const { h, port, notes } = await ideas([saved()], { owner: "program" });
    await turn(h, port);
    await quiet();
    expect(port.created).toBe(0);
    expect(notes).toStrictEqual([]);
    expect(h.state().nextSteps).toStrictEqual([]);
  });

  it("clears without a call when a queued send waits at the settle", async () => {
    const { h, port, notes } = await ideas([saved(), { ...saved(), settleDelayMs: 300 }, answer]);
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    expect(await h.send({ type: "prompt", message: "Add more" })).toMatchObject({ ok: true });
    await until("running", () => h.state().connection === "running");
    expect(await h.send({ type: "send", message: "Then this" })).toMatchObject({
      ok: true,
      data: { queued: true },
    });
    // The second turn settles with the send queued; the queued send then runs as the third.
    await until("note", () => notes.length === 2);
    expect(notes).toStrictEqual(["ideas", "not-saved"]);
    expect(port.calls).toHaveLength(1);
    expect(h.state().nextSteps).toStrictEqual([]);
  });

  it("clears without a call when nobody subscribes", async () => {
    const { h, port, notes } = await ideas([saved(), saved()]);
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    h.stopCollecting();
    await turn(h, port);
    await quiet();
    expect(port.calls).toHaveLength(1);
    expect(notes).toStrictEqual(["ideas", "not-admitted"]);
    expect(h.state().nextSteps).toStrictEqual([]);
  });

  it("clears without a call or a note when the setting is off", async () => {
    const { h, port, notes } = await ideas([saved(), saved()]);
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    await setting(h, false);
    await turn(h, port);
    await until("cleared", () => h.state().nextSteps.length === 0);
    await quiet();
    expect(port.calls).toHaveLength(1);
    expect(port.created).toBe(1);
    expect(notes).toStrictEqual(["ideas"]);
  });

  it("asks nothing without a credential or a table row", async () => {
    const missing = await ideas([saved()], { auth: false });
    await turn(missing.h, missing.port);
    await until("note", () => missing.notes.length === 1);
    expect(missing.notes).toStrictEqual(["missing-key"]);
    expect(missing.port.calls).toHaveLength(0);

    const unlisted = await ideas([{ rawLines: edit("saved") }]);
    await turn(unlisted.h, unlisted.port);
    await until("note", () => unlisted.notes.length === 1);
    expect(unlisted.notes).toStrictEqual(["no-listed-model"]);
    expect(unlisted.port.created).toBe(0);
  });

  it("shows no ideas after a failed call", async () => {
    const { h, port, notes } = await ideas([saved()], { reply: async () => reply("error") });
    await turn(h, port);
    await until("note", () => notes.length === 1);
    expect(notes).toStrictEqual(["call-failed"]);
    expect(port.calls).toHaveLength(1);
    expect(h.state().nextSteps).toStrictEqual([]);
  });

  /** A reply that answers with ideas only when the test releases it, whatever its signal says. */
  function held() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { release, reply: async () => gate.then(() => reply()) };
  }

  it("a new send aborts the call and drops its answer", async () => {
    const answerLater = held();
    const { h, port, notes } = await ideas([saved(), answer], { reply: answerLater.reply });
    await turn(h, port);
    await until("call", () => port.calls.length === 1);
    await turn(h, port);
    expect(port.calls[0]!.signal.aborted).toBe(true);
    answerLater.release();
    await until("notes", () => notes.length === 2);
    expect([...notes].sort()).toStrictEqual(["not-saved", "superseded"]);
    expect(port.calls).toHaveLength(1);
    expect(h.state().nextSteps).toStrictEqual([]);
  });

  it("a saved turn clears the old ideas at its settle, before and without its answer", async () => {
    const answerLater = held();
    const { h, port, notes } = await ideas([saved(), saved(), answer], {
      reply: (_signal, index) => (index === 0 ? Promise.resolve(reply()) : answerLater.reply()),
    });
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    await turn(h, port);
    await until("call", () => port.calls.length === 2);
    expect(h.state().nextSteps).toStrictEqual([]);
    await turn(h, port);
    answerLater.release();
    await until("notes", () => notes.length === 3);
    expect(h.state().nextSteps).toStrictEqual([]);
  });

  it("a tree navigation aborts the call and clears the ideas", async () => {
    const answerLater = held();
    const { h, port, notes } = await ideas([saved(), saved()], {
      reply: (_signal, index) => (index === 0 ? Promise.resolve(reply()) : answerLater.reply()),
    });
    await turn(h, port);
    await until("ideas", () => h.state().nextSteps.length > 0);
    await turn(h, port);
    await until("call", () => port.calls.length === 2);
    await until("tree", () => h.state().tree?.entries.length === 4);
    const first = h.state().tree!.entries.find((entry) => entry.role === "assistant")!;
    expect(await h.send({ type: "navigate_tree", entryId: first.id })).toMatchObject({ ok: true });
    expect(port.calls[1]!.signal.aborted).toBe(true);
    expect(h.state().nextSteps).toStrictEqual([]);
    answerLater.release();
    await until("notes", () => notes.length === 2);
    expect(h.state().nextSteps).toStrictEqual([]);
  });
});

describe("HelmSession chat titles", () => {
  type Reply = Awaited<ReturnType<NextStepsModels["completeSimple"]>>;
  const titleReply = (text: string): Reply =>
    ({
      role: "assistant",
      content: [{ type: "text", text }],
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 0,
    }) as unknown as Reply;

  async function titled(
    options: {
      readonly named?: boolean;
      readonly owner?: ConversationOwner;
      readonly enabled?: boolean;
      readonly reply?: () => Promise<Reply>;
      readonly turns?: readonly Record<string, unknown>[];
    } = {},
  ) {
    const calls: { provider: string; model: string; content: string }[] = [];
    const signals: AbortSignal[] = [];
    const models: NextStepsModels = {
      getModel: ((provider: string, id: string) => ({ provider, id })) as never,
      checkAuth: (async () => ({ type: "oauth" })) as never,
      completeSimple: (async (
        model: { provider: string; id: string },
        context: { messages: { content: string }[] },
        request: { readonly signal: AbortSignal },
      ) => {
        calls.push({
          provider: model.provider,
          model: model.id,
          content: context.messages[0]!.content,
        });
        signals.push(request.signal);
        return (options.reply ?? (async () => titleReply("Mortgage calculator")))();
      }) as never,
    };
    const h = await harness({
      scenario: {
        turns: options.turns ?? [{ text: "Built it." }, { text: "Done." }],
        initialModel: { provider: "anthropic", id: "claude-sonnet-5-5" },
        ...(options.named === true ? {} : { sessionName: null }),
      },
      launch: {
        chatTitleModels: async () => models,
        preferences: selecting("anthropic/claude-sonnet-5-5"),
      },
      ...(options.owner === undefined ? {} : { owner: options.owner }),
    });
    await h.session.classifier.settings.update((current) => ({
      ...current,
      chatTitles: options.enabled ?? true,
    }));
    const notes: string[] = [];
    h.activity.subscribe((event) => {
      if (event.kind === "note" && event.component === "chat-titles") notes.push(event.message);
    });
    return { h, calls, signals, notes };
  }

  const prompt = async (h: Harness, message: string) => {
    expect(await h.send({ type: "prompt", message })).toMatchObject({ ok: true });
    await until("idle", () => h.state().connection === "idle" && h.state().messages.length > 0);
  };
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 250));

  it("names a new Helm chat once, from its first message, on the provider's cheap model", async () => {
    const { h, calls, notes } = await titled();
    await prompt(h, "build a mortgage calculator");
    await until("named", () => h.state().session?.name === "Mortgage calculator");
    await prompt(h, "add dark mode");
    await quiet();
    expect(calls).toStrictEqual([
      { provider: "anthropic", model: "claude-haiku-5-5", content: "build a mortgage calculator" },
    ]);
    expect(notes).toStrictEqual(["titled"]);
  });

  it.each([true, false])(
    "names a new Helm chat from its first turn's plan title, with no call (setting on: %s)",
    async (enabled) => {
      const { h, calls, notes } = await titled({
        enabled,
        turns: [
          { rawLines: planning("p1", ["completed"]), text: "Built it." },
          { rawLines: planning("p2", ["completed"]), text: "Done." },
        ],
      });
      await prompt(h, "build a mortgage calculator");
      await until("named", () => h.state().session?.name === PLAN_TITLE);
      await quiet();
      expect(calls).toHaveLength(0);
      expect(notes).toStrictEqual([]);
    },
  );

  it("a later turn's plan names nothing; a chat named by the title call keeps its name", async () => {
    const { h, calls } = await titled({
      turns: [{ text: "Built it." }, { rawLines: planning("p1", ["completed"]), text: "Done." }],
    });
    await prompt(h, "build a mortgage calculator");
    await until("named", () => h.state().session?.name === "Mortgage calculator");
    await prompt(h, "add dark mode");
    await quiet();
    expect(calls).toHaveLength(1);
    expect(h.state().session?.name).toBe("Mortgage calculator");
  });

  it.each<[string, Parameters<typeof titled>[0]]>([
    ["a named chat", { named: true }],
    ["an application chat", { owner: "application" }],
    ["the setting off", { enabled: false }],
  ])("asks nothing for %s", async (_label, options = {}) => {
    const { h, calls } = await titled(options);
    await prompt(h, "build a mortgage calculator");
    await quiet();
    expect(calls).toHaveLength(0);
    expect(h.state().session?.name).toBe(options.named === true ? "Fake" : undefined);
  });

  it("a rename while the call runs wins", async () => {
    let release!: () => void;
    const later = new Promise<void>((resolve) => (release = resolve));
    const { h, calls, signals, notes } = await titled({
      reply: async () => {
        await later;
        return titleReply("Mortgage calculator");
      },
    });
    await prompt(h, "build a mortgage calculator");
    await until("call", () => calls.length === 1);
    expect(
      await h.send({
        type: "set_session_name",
        name: "Loans",
        expectedContextToken: h.state().contextToken!,
      }),
    ).toMatchObject({ ok: true });
    await until("renamed", () => h.state().session?.name === "Loans");
    expect(signals[0]!.aborted).toBe(true);
    release();
    await quiet();
    expect(h.state().session?.name).toBe("Loans");
    expect(notes).toStrictEqual(["superseded"]);
  });

  it("the child's close aborts the call and names nothing", async () => {
    const { h, calls, signals } = await titled({ reply: () => new Promise(() => undefined) });
    await prompt(h, "build a mortgage calculator");
    await until("call", () => calls.length === 1);
    await h.session.close();
    expect(signals[0]!.aborted).toBe(true);
  });
});

describe("HelmSession against an unresponsive or garbled Pi", () => {
  it("ends Pi with a coded KST_HELM_SESSION_ENDED when it does not answer hydration, and releases everything", async () => {
    const h = await harness({
      scenario: { hang: ["get_state"] },
      launch: { responseTimeoutMs: 300 },
    });
    const response = await h.send({ type: "start" });
    expect(response).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_HELM_SESSION_ENDED",
          message: expect.stringContaining("did not answer get_state"),
        },
      },
    });
    expect(h.calls).toStrictEqual(["attach", "rollback"]);
    expect(h.registry.live).toBeNull();
    expect(agentFiles(h.project)).toStrictEqual([]);
    expect(h.state()).toMatchObject({ connection: "ended", attachment: "none" });
    expect(h.state().notices).toContainEqual(
      expect.objectContaining({
        kind: "session-ended",
        diagnostic: expect.objectContaining({
          code: "KST_HELM_SESSION_ENDED",
          message: expect.stringContaining("get_state"),
        }),
      }),
    );
    // A later Pi command names the same cause, and a retry starts cleanly.
    expect(await h.send({ type: "abort" })).toMatchObject({
      failure: {
        diagnostic: {
          code: "KST_HELM_SESSION_ENDED",
          message: expect.stringContaining("get_state"),
        },
      },
    });
  });

  it("stop cancels a start stuck in hydration instead of waiting behind it", async () => {
    const h = await harness({ scenario: { hang: ["get_state"] } });
    const starting = h.session.command({ id: "start-1", command: { type: "start" } });
    await until("Pi asked for state", () =>
      h.log().some((entry) => entry.kind === "stdin" && entry.record!.type === "get_state"),
    );
    const began = Date.now();
    expect(await h.session.command({ id: "stop-1", command: { type: "stop" } })).toStrictEqual({
      id: "stop-1",
      ok: true,
      command: "stop",
    });
    expect(Date.now() - began).toBeLessThan(10_000);
    expect(await starting).toMatchObject({
      ok: false,
      failure: { diagnostic: { code: "KST_HELM_SESSION_ENDED" } },
    });
    expect(h.calls).toStrictEqual(["attach", "rollback"]);
    expect(h.registry.live).toBeNull();
    expect(agentFiles(h.project)).toStrictEqual([]);
    // A requested stop is not a fault.
    expect(h.state().notices.find((notice) => notice.kind === "session-ended")).not.toHaveProperty(
      "diagnostic",
    );
  });

  it("close ends a Pi whose start is stuck in hydration and never hangs", async () => {
    const h = await harness({ scenario: { hang: ["get_state"] } });
    const starting = h.session.command({ id: "start-1", command: { type: "start" } });
    await until("Pi asked for state", () =>
      h.log().some((entry) => entry.kind === "stdin" && entry.record!.type === "get_state"),
    );
    const child = h.children[0]!;
    const began = Date.now();
    await h.session.close();
    expect(Date.now() - began).toBeLessThan(10_000);
    await child.exited;
    expect(await starting).toMatchObject({
      ok: false,
      failure: { diagnostic: { code: "KST_AGENT_ATTACHMENT_REFUSED" } },
    });
    expect(h.calls).toStrictEqual(["attach", "rollback"]);
    expect(agentFiles(h.project)).toStrictEqual([]);
  });

  it("fails every waiting command with Pi's id-less failure instead of leaving it pending", async () => {
    const h = await harness({ scenario: { idlessFailure: "get_commands" } });
    await h.send({ type: "start" });
    expect(await h.send({ type: "get_commands" })).toMatchObject({
      ok: false,
      failure: { kind: "pi", command: "get_commands", error: "Failed to parse command: injected" },
    });
    expect(await h.send({ type: "prompt", message: "still here" })).toMatchObject({ ok: true });
  });

  it("fails a command whose response line exceeds the line bound, and keeps relaying", async () => {
    const h = await harness({ scenario: { oversizeResponse: "get_commands" } });
    await h.send({ type: "start" });
    expect(await h.send({ type: "get_commands" })).toMatchObject({
      ok: false,
      failure: {
        kind: "pi",
        command: "get_commands",
        error: "Pi's response exceeded the Pi output line bound",
      },
    });
    expect(h.state().notices).toContainEqual({
      kind: "unknown-pi-event",
      reason: "malformed",
      rawType: null,
    });
    expect(await h.send({ type: "prompt", message: "go" })).toMatchObject({ ok: true });
    await until(
      "settled reply",
      () => h.state().messages.length === 2 && h.state().connection === "idle",
    );
  }, 60_000);

  it("fails a command whose response line does not decode", async () => {
    const h = await harness({ scenario: { malformedResponse: "get_available_models" } });
    await h.send({ type: "start" });
    expect(await h.send({ type: "get_available_models" })).toMatchObject({
      ok: false,
      failure: {
        kind: "pi",
        command: "get_available_models",
        error: "Pi's response did not decode",
      },
    });
    expect(h.state().notices).toContainEqual({
      kind: "unknown-pi-event",
      reason: "malformed",
      rawType: "response",
    });
  });
});

describe("HelmSession controls and local source read", () => {
  it("projects configured Pi model data before any successful browser reply or reconnect record", async () => {
    const markers = ["authorization-marker", "base-url-marker", "nested-header-marker"];
    const h = await harness({
      scenario: {
        modelExtras: {
          headers: { Authorization: markers[0] },
          baseUrl: markers[1],
          nested: { transport: { headers: { "x-private": markers[2] } } },
        },
      },
    });
    await h.send({ type: "start" });
    const sessionId = h.state().session!.id;
    const models = await h.send({ type: "get_available_models" });
    expect(models).toStrictEqual({
      id: "r1",
      ok: true,
      command: "get_available_models",
      data: {
        models: [
          { provider: "fake", id: "fake-model", name: "Fake" },
          { provider: "other", id: "another", name: "Another" },
        ],
      },
    });
    const selected = await h.send({ type: "set_model", provider: "other", modelId: "another" });
    expect(selected).toStrictEqual({
      id: "r2",
      ok: true,
      command: "set_model",
      data: { provider: "other", id: "another", name: "another" },
    });
    const state = await h.send({ type: "get_state" });
    expect(state).toStrictEqual({
      id: "r3",
      ok: true,
      command: "get_state",
      data: {
        model: { provider: "other", id: "another" },
        thinkingLevel: "low",
        isStreaming: false,
        isCompacting: false,
        sessionId,
        sessionName: "Fake",
      },
    });
    const reconnect = h.session.subscribe(undefined, () => undefined);
    reconnect.unsubscribe();
    const browserMaterial = JSON.stringify([models, selected, state, h.records, reconnect.initial]);
    for (const marker of markers) expect(browserMaterial).not.toContain(marker);
  });

  it("offers only the karstbox policy's models in the running session's model list", async () => {
    const models = [
      {
        provider: "openrouter",
        id: "moonshotai/kimi-k2.6",
        name: "Kimi",
        api: "openai-completions",
      },
      {
        provider: "openrouter",
        id: "anthropic/claude-sonnet-4.6",
        name: "Sonnet via OpenRouter",
        api: "anthropic-messages",
      },
      { provider: "anthropic", id: "claude-sonnet-4-6", name: "Sonnet", api: "anthropic-messages" },
      { provider: "groq", id: "llama", name: "Llama", api: "openai-completions" },
      { provider: "openai", id: "no-api", name: "No API id" },
      { provider: "openai-codex", id: "gpt-5.5", name: "Codex", api: "openai-codex-responses" },
    ];
    const karstbox = await harness({
      scenario: { availableModels: models },
      launch: { providerPolicy: karstboxProviderPolicy },
    });
    await karstbox.send({ type: "start" });
    expect(await karstbox.send({ type: "get_available_models" })).toMatchObject({
      ok: true,
      data: {
        models: [
          { provider: "openrouter", id: "moonshotai/kimi-k2.6", name: "Kimi" },
          {
            provider: "openrouter",
            id: "anthropic/claude-sonnet-4.6",
            name: "Sonnet via OpenRouter",
          },
          { provider: "anthropic", id: "claude-sonnet-4-6", name: "Sonnet" },
          { provider: "openai-codex", id: "gpt-5.5", name: "Codex" },
        ],
      },
    });
    // Without Node networking, the browser runtime offers neither subscription-only provider models
    // nor OpenRouter's Anthropic-format ones, which go over the relay.
    const browserWithoutEgress = await harness({
      scenario: { availableModels: models },
      launch: { providerPolicy: karstboxProviderPolicyWithoutNodeEgress },
    });
    await browserWithoutEgress.send({ type: "start" });
    expect(await browserWithoutEgress.send({ type: "get_available_models" })).toMatchObject({
      ok: true,
      data: {
        models: [
          { provider: "openrouter", id: "moonshotai/kimi-k2.6", name: "Kimi" },
          { provider: "anthropic", id: "claude-sonnet-4-6", name: "Sonnet" },
        ],
      },
    });
    // Local runs have no policy and keep Pi's whole list.
    const local = await harness({ scenario: { availableModels: models } });
    await local.send({ type: "start" });
    expect(await local.send({ type: "get_available_models" })).toMatchObject({
      ok: true,
      data: {
        models: models.map(({ provider, id, name }) => ({ provider, id, name })),
      },
    });
  });

  it("offers karstbox's karst-replay model in the running session only while a replay is served", async () => {
    const models = [
      { provider: "anthropic", id: "claude-sonnet-4-6", name: "Sonnet", api: "anthropic-messages" },
      { provider: "karst-replay", id: "replay", name: "Replay", api: "openai-responses" },
    ];
    let served = false;
    const h = await harness({
      scenario: { availableModels: models },
      launch: { providerPolicy: karstboxProviderPolicy, replayServed: () => served },
    });
    await h.send({ type: "start" });
    const listed = async () =>
      (
        (await h.send({ type: "get_available_models" })) as unknown as {
          data: { models: { provider: string }[] };
        }
      ).data.models.map(({ provider }) => provider);
    expect(await listed()).toEqual(["anthropic"]);
    expect(
      await h.send({ type: "set_model", provider: "karst-replay", modelId: "replay" }),
    ).toMatchObject({
      ok: false,
      failure: { diagnostic: { repair: { params: { reason: "invalid-input" } } } },
    });
    served = true;
    expect(await listed()).toEqual(["anthropic", "karst-replay"]);
  });

  it("reopens a stored conversation on the model and level Pi restored while the session offers it, else sets the launch selection", async () => {
    // The second launch's Pi reports the model its file recorded (`pi-worker.ts` restores it).
    const reopen = async (
      first: Record<string, unknown>,
      restored: Record<string, unknown>,
      launch?: Partial<HelmLaunchDependencies>,
    ) => {
      const h = await harness({
        launchScenario: (spawns) => (spawns === 1 ? first : restored),
        ...(launch === undefined ? {} : { launch }),
      });
      await h.send({ type: "prompt", message: "build it" });
      await until(
        "settled reply",
        () => h.state().messages.length === 2 && h.state().connection === "idle",
      );
      await h.send({ type: "stop" });
      expect(await h.send({ type: "start" })).toMatchObject({ ok: true });
      const log = h.log();
      const commands = log
        .slice(log.map((entry) => entry.kind).lastIndexOf("argv"))
        .filter((entry) => entry.kind === "stdin")
        .map((entry) => entry.record!.type);
      return { h, commands };
    };
    // Locally every model Pi has is offered: the restored one stays, and nothing sets the launch's.
    const local = await reopen(
      {},
      { initialModel: { provider: "other", id: "another" }, initialThinkingLevel: "high" },
    );
    expect(local.h.state().model).toStrictEqual({
      provider: "other",
      id: "another",
      thinking: "high",
    });
    expect(local.commands).not.toContain("set_model");
    expect(local.commands).not.toContain("set_thinking_level");
    // The browser runtime without Node networking does not offer the restored Codex model: the
    // launch selection is set.
    const availableModels = [
      { provider: "anthropic", id: "claude-sonnet-4-6", name: "Sonnet", api: "anthropic-messages" },
      { provider: "openai-codex", id: "gpt-5.5", name: "Codex", api: "openai-codex-responses" },
    ];
    const browser = await reopen(
      { availableModels, initialModel: { provider: "anthropic", id: "claude-sonnet-4-6" } },
      {
        availableModels,
        initialModel: { provider: "openai-codex", id: "gpt-5.5" },
        initialThinkingLevel: "high",
      },
      {
        providerPolicy: karstboxProviderPolicyWithoutNodeEgress,
        preferences: selecting("anthropic/claude-sonnet-4-6"),
      },
    );
    expect(browser.h.state().model).toStrictEqual({
      provider: "anthropic",
      id: "claude-sonnet-4-6",
      thinking: "low",
    });
    expect(browser.commands).toContain("set_model");
  });

  it("refuses a prompt, coded and unsent, when the selected model needs Node networking the runtime lacks", async () => {
    const h = await harness({
      scenario: { initialModel: { provider: "openai-codex", id: "gpt-5.5" } },
      launch: {
        providerPolicy: karstboxProviderPolicyWithoutNodeEgress,
        preferences: selecting("openai-codex/gpt-5.5"),
      },
    });
    const response = await h.send({ type: "prompt", message: "build it" });
    expect(response).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_HELM_SETTINGS_FAILED",
          repair: {
            id: "review-helm-settings",
            params: { component: "helm-settings", reason: "guest-network-unavailable" },
          },
        },
      },
    });
    expect(
      h
        .log()
        .filter((entry) => entry.kind === "stdin")
        .map((entry) => entry.record!.type),
    ).not.toContain("prompt");
  });

  it("refuses turns on a remembered Anthropic-format OpenRouter or Karst model without Node networking", async () => {
    for (const provider of ["karst", "openrouter"]) {
      const sonnet = { provider, id: "anthropic/claude-sonnet-5.5", api: "anthropic-messages" };
      const h = await harness({
        scenario: { initialModel: sonnet },
        launch: {
          providerPolicy: karstboxProviderPolicyWithoutNodeEgress,
          preferences: selecting(`${provider}/anthropic/claude-sonnet-5.5`),
        },
      });
      const egress = {
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: "KST_HELM_SETTINGS_FAILED",
            repair: { params: { reason: "guest-network-unavailable" } },
          },
        },
      };
      expect(await h.send({ type: "prompt", message: "go" }), provider).toMatchObject(egress);
      // The refusal answers the request's own id, not the model's.
      const answer = { ...egress, id: expect.stringMatching(/^r\d+$/) };
      expect(await h.send({ type: "steer", message: "now" }), provider).toMatchObject(answer);
      expect(await h.send({ type: "follow_up", message: "later" }), provider).toMatchObject(answer);
      expect(
        h
          .log()
          .filter((entry) => entry.kind === "stdin")
          .map((entry) => entry.record!.type),
      ).not.toEqual(expect.arrayContaining(["prompt"]));
    }
  });

  it("refuses turns on an Anthropic subscription login without Node networking; an API key still runs", async () => {
    const agentDir = await mkdtemp(join(tmpdir(), "karst-helm-agent-"));
    onTestFinished(() => rm(agentDir, { recursive: true, force: true }));
    const oauth = { anthropic: { type: "oauth", access: "a", refresh: "r", expires: 1 } };
    await writeFile(join(agentDir, "auth.json"), JSON.stringify(oauth));
    const anthropic = { initialModel: { provider: "anthropic", id: "claude-sonnet-4-6" } };
    const h = await harness({
      scenario: anthropic,
      env: { PI_CODING_AGENT_DIR: agentDir },
      launch: {
        providerPolicy: karstboxProviderPolicyWithoutNodeEgress,
        preferences: selecting("anthropic/claude-sonnet-4-6"),
      },
    });
    const egress = {
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_HELM_SETTINGS_FAILED",
          repair: { params: { reason: "guest-network-unavailable" } },
        },
      },
    };
    expect(await h.send({ type: "prompt", message: "go" })).toMatchObject(egress);
    expect(await h.send({ type: "follow_up", message: "later" })).toMatchObject(egress);
    expect(
      h
        .log()
        .filter((entry) => entry.kind === "stdin")
        .map((entry) => entry.record!.type),
    ).not.toEqual(expect.arrayContaining(["prompt"]));
    await writeFile(
      join(agentDir, "auth.json"),
      JSON.stringify({ anthropic: { type: "api_key", key: "k" } }),
    );
    expect(await h.send({ type: "prompt", message: "go" })).toMatchObject({
      ok: true,
      command: "prompt",
    });
  });

  it("holds set_model to karstbox's model policy, coded, before Pi changes model", async () => {
    const h = await harness({
      launch: { providerPolicy: karstboxProviderPolicyWithoutNodeEgress },
    });
    await h.send({ type: "start" });
    expect(
      await h.send({ type: "set_model", provider: "openai-codex", modelId: "gpt-5.5" }),
    ).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_HELM_SETTINGS_FAILED",
          repair: { params: { reason: "guest-network-unavailable" } },
        },
      },
    });
    // `other/another` is in Pi's list but not karstbox's.
    expect(
      await h.send({ type: "set_model", provider: "other", modelId: "another" }),
    ).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_HELM_SETTINGS_FAILED",
          repair: { params: { reason: "invalid-input" } },
        },
      },
    });
    expect(
      h
        .log()
        .filter((entry) => entry.kind === "stdin")
        .map((entry) => entry.record!.type),
    ).not.toContain("set_model");
    expect(await h.send({ type: "get_state" })).toMatchObject({
      ok: true,
      data: { model: { provider: "fake", id: "fake-model" } },
    });
  });

  it("refuses set_model on an Anthropic-format OpenRouter or Karst model without the relay as Settings does", async () => {
    const models = [
      { provider: "fake", id: "fake-model", name: "Fake", api: "openai-completions" },
      {
        provider: "karst",
        id: "anthropic/claude-sonnet-5.5",
        name: "Sonnet",
        api: "anthropic-messages",
      },
      {
        provider: "openrouter",
        id: "anthropic/claude-sonnet-5.5",
        name: "Sonnet",
        api: "anthropic-messages",
      },
      { provider: "karst", id: "openai/gpt-6.1-terra", name: "Terra", api: "openai-completions" },
    ];
    const h = await harness({
      scenario: { availableModels: models },
      launch: { providerPolicy: karstboxProviderPolicyWithoutNodeEgress },
    });
    await h.send({ type: "start" });
    for (const provider of ["karst", "openrouter"]) {
      expect(
        await h.send({ type: "set_model", provider, modelId: "anthropic/claude-sonnet-5.5" }),
        provider,
      ).toMatchObject({
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: "KST_HELM_SETTINGS_FAILED",
            repair: { params: { reason: "guest-network-unavailable" } },
          },
        },
      });
    }
    expect(
      h
        .log()
        .filter((entry) => entry.kind === "stdin")
        .map((entry) => entry.record!.type),
    ).not.toContain("set_model");
    expect(
      await h.send({ type: "set_model", provider: "karst", modelId: "openai/gpt-6.1-terra" }),
    ).toMatchObject({ ok: true });
  });

  it("refuses a malformed successful model catalog with a coded system diagnostic", async () => {
    const h = await harness({ scenario: { malformedAvailableModels: true } });
    await h.send({ type: "start" });
    expect(await h.send({ type: "get_available_models" })).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_PROJECT_HOST_OPERATION_FAILED" } },
    });
  });

  it("confirms model and thinking choices, leaves a refused choice unchanged, and tracks Pi queues", async () => {
    const h = await harness();
    await h.send({ type: "start" });
    expect(await h.send({ type: "get_available_models" })).toMatchObject({
      ok: true,
      data: {
        models: [
          { provider: "fake", id: "fake-model" },
          { provider: "other", id: "another" },
        ],
      },
    });
    expect(await h.send({ type: "get_available_thinking_levels" })).toMatchObject({
      ok: true,
      data: { levels: ["off", "low", "high"] },
    });
    expect(
      await h.send({ type: "set_model", provider: "other", modelId: "another" }),
    ).toMatchObject({ ok: true });
    expect(h.state().model).toStrictEqual({ provider: "other", id: "another", thinking: "low" });
    expect(await h.send({ type: "set_model", provider: "missing", modelId: "no" })).toMatchObject({
      ok: false,
      failure: { kind: "pi" },
    });
    expect(h.state().model).toStrictEqual({ provider: "other", id: "another", thinking: "low" });
    expect(await h.send({ type: "set_thinking_level", level: "high" })).toMatchObject({ ok: true });
    expect(h.state().model).toStrictEqual({ provider: "other", id: "another", thinking: "high" });
    expect(await h.send({ type: "steer", message: "first" })).toMatchObject({ ok: true });
    expect(await h.send({ type: "follow_up", message: "later" })).toMatchObject({ ok: true });
    expect(h.state().queue).toStrictEqual({ steering: ["first"], followUp: ["later"], host: [] });
    expect(await h.send({ type: "clear_queue" })).toMatchObject({
      ok: true,
      data: { steering: ["first"], followUp: ["later"] },
    });
    expect(h.state().queue).toStrictEqual({ steering: [], followUp: [], host: [] });
    expect(await h.send({ type: "get_commands" })).toMatchObject({
      ok: true,
      // The reserved Karst commands are not offered; `/karst-tree` is a person's to run.
      data: {
        commands: [
          { name: "project-help", source: "extension" },
          { name: "karst-tree", source: "extension" },
        ],
      },
    });
    expect(await h.send({ type: "prompt", message: "/project-help" })).toMatchObject({ ok: true });
    expect(
      h
        .log()
        .some(
          (entry) =>
            entry.kind === "stdin" &&
            entry.record?.type === "prompt" &&
            entry.record.message === "/project-help",
        ),
    ).toBe(true);
  });

  it("reads configured source view without starting Pi for accepted, and binds draft to its Pi session", async () => {
    const acceptedCalls: unknown[] = [];
    const accepted = await harness({
      sourceView: "accepted",
      listSource: async (request, sessionId) => {
        acceptedCalls.push({ request, sessionId });
        return { protocolRevision: 2, outcome: "listed", files: [{ path: "src/App.tsx" }] };
      },
    });
    expect(
      await accepted.send({ type: "source_list", request: { pathPrefix: "src/" } }),
    ).toMatchObject({ ok: true, data: { files: [{ path: "src/App.tsx" }] } });
    expect(accepted.spawns).toBe(0);
    expect(acceptedCalls).toStrictEqual([
      { request: { view: "accepted", pathPrefix: "src/" }, sessionId: undefined },
    ]);
    expect(await accepted.send({ type: "source_list", request: { view: "draft" } })).toMatchObject({
      ok: false,
      failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
    });

    const draftCalls: unknown[] = [];
    const draft = await harness({
      sourceView: "draft",
      listSource: async (request, sessionId) => {
        draftCalls.push({ request, sessionId });
        return { protocolRevision: 3, view: "draft", outcome: "listed", files: [] };
      },
    });
    expect(await draft.send({ type: "source_list", request: {} })).toMatchObject({
      ok: false,
      failure: { diagnostic: { code: "KST_HELM_SESSION_ENDED" } },
    });
    expect(draft.spawns).toBe(0);
    await draft.send({ type: "start" });
    expect(await draft.send({ type: "source_list", request: {} })).toMatchObject({
      ok: true,
      data: { protocolRevision: 3, view: "draft" },
    });
    expect(draftCalls).toStrictEqual([
      { request: { view: "draft" }, sessionId: draft.state().session!.id },
    ]);
  });

  it("answers catalog_components from the served catalog without starting Pi; a service without one refuses", async () => {
    const components = { components: [{ name: "Button", description: "A button." }] };
    const served = await harness({ catalogComponents: () => components });
    expect(await served.send({ type: "catalog_components" })).toMatchObject({
      ok: true,
      command: "catalog_components",
      data: components,
    });
    expect(served.spawns).toBe(0);
    const none = await harness();
    expect(await none.send({ type: "catalog_components" })).toMatchObject({
      ok: false,
      failure: {
        diagnostic: {
          code: "KST_HELM_COMMAND_REFUSED",
          repair: { params: { reason: "not-allowlisted" } },
        },
      },
    });
  });

  it("confirms an agent's held change for the person without starting Pi, passing the decoded choices", async () => {
    const operationId = `ati1_b3:${"1".repeat(32)}`;
    const misfit = "enum/todo/status/archived";
    const calls: unknown[] = [];
    const h = await harness({
      confirmOperation: async (id, choices) => {
        calls.push({ id, choices });
        return { status: "saved", diagnostics: [] };
      },
    });
    // The browser's exact wire decode, then the session.
    const wire = (command: unknown) =>
      h.send(ownHelmCommandRequestV1({ id: "c", command }).command);
    expect(
      await wire({
        type: "confirm_operation",
        operationId,
        choices: { [misfit]: { action: "map-value", to: "done" } },
      }),
    ).toMatchObject({ ok: true, command: "confirm_operation", data: { status: "saved" } });
    expect(h.spawns).toBe(0);
    expect(calls).toStrictEqual([
      { id: operationId, choices: { [misfit]: { action: "map-value", to: "done" } } },
    ]);
    // The hold's notice points at surfaces that render the choices: the agent's change card and the CLI.
    h.activity.emit({
      kind: "confirmation-required",
      source: "agent-working-draft",
      operationId,
      reasons: [],
      misfits: 2,
    });
    await until("misfit notice", () =>
      h
        .state()
        .notices.some(
          (notice) => notice.kind === "activity" && notice.activityKind === "confirmation-required",
        ),
    );
    expect(h.state().notices).toContainEqual({
      kind: "activity",
      activityKind: "confirmation-required",
      level: "warn",
      summary: `confirmation needed (agent-working-draft): 2 misfit(s) of application data; answer on the agent's change card or run karst confirm ${operationId}`,
    });
    // A choice the contract does not define refuses before anything is confirmed.
    expect(
      await wire({
        type: "confirm_operation",
        operationId,
        choices: { [misfit]: { action: "rename" } },
      }),
    ).toMatchObject({ ok: false, failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } } });
    expect(calls).toHaveLength(1);
    expect(() =>
      ownHelmCommandRequestV1({
        id: "c",
        command: { type: "confirm_operation", operationId: "patch-1" },
      }),
    ).toThrow();
    // A project without the person path refuses.
    const none = await harness();
    expect(await none.send({ type: "confirm_operation", operationId })).toMatchObject({
      ok: false,
      failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
    });
  });

  it("reports pending-apply under a newer configuration revision without blocking, then applies on the exact persisted conversation", async () => {
    let selectedModel = "fake/fake-model";
    let revision = 0;
    const h = await harness({
      configurationRevision: () => revision,
      launch: {
        preferences: {
          read: async () => ({
            harness: "pi",
            command: "pi",
            model: selectedModel,
            reasoning: "low",
          }),
          replace: async () => undefined,
        },
      },
    });
    await h.send({ type: "start" });
    const sessionId = h.state().session!.id;
    const oldToken = h.state().contextToken!;
    expect(h.session.configurationState()).toMatchObject({ status: "running", sessionId });
    selectedModel = "other/another";
    revision += 1;
    expect(h.session.configurationState().status).toBe("pending-apply");
    expect(await h.send({ type: "prompt", message: "still allowed" })).toMatchObject({ ok: true });
    await until(
      "turn settled",
      () => h.state().connection === "idle" && h.state().tree?.entries.length === 2,
    );
    const applied = await h.session.applyConfiguration();
    expect(applied).toMatchObject({
      status: "running",
      sessionId,
      model: { provider: "other", id: "another" },
    });
    expect(h.spawns).toBe(2);
    const resumed = h
      .log()
      .filter((entry) => entry.kind === "argv")
      .at(-1)!.argv!;
    expect(resumed[resumed.indexOf("--session-id") + 1]).toBe(sessionId);
    expect(
      h
        .log()
        .some(
          (entry) =>
            entry.kind === "stdin" &&
            entry.record?.type === "set_model" &&
            entry.record.modelId === "another",
        ),
    ).toBe(true);
    expect(h.state().contextToken).not.toBe(oldToken);
    expect(
      await h.session.command({
        id: "stale-after-apply",
        expectedContextToken: oldToken,
        command: { type: "prompt", message: "stale" },
      }),
    ).toMatchObject({ ok: false });
  });

  it("refuses Apply without a unique persisted session and keeps the child and pending state", async () => {
    let revision = 0;
    const h = await harness({
      listSessions: async () => [],
      configurationRevision: () => revision,
    });
    await h.send({ type: "start" });
    revision += 1;
    await expect(h.session.applyConfiguration()).rejects.toMatchObject({
      code: "KST_HELM_COMMAND_REFUSED",
    });
    expect(h.session.configurationState().status).toBe("pending-apply");
    expect(h.spawns).toBe(1);
  });

  it("keeps an exact recovery target after the saved file disappears during Apply", async () => {
    let reads = 0;
    let revision = 0;
    const h = await harness({
      configurationRevision: () => revision,
      listSessions: async (root, karstDirectory) =>
        ++reads === 1 ? listDevelopmentConversations(root, karstDirectory) : [],
    });
    await h.send({ type: "start" });
    revision += 1;
    await expect(h.session.applyConfiguration()).rejects.toMatchObject({
      code: "KST_HELM_COMMAND_REFUSED",
    });
    expect(h.session.configurationState()).toMatchObject({
      status: "repair-required",
      sessionId: h.state().session!.id,
    });
    expect(h.spawns).toBe(1);
    revision += 1;
    expect(h.session.configurationState().status).toBe("repair-required");
    expect(await h.send({ type: "start" })).toMatchObject({ ok: false });
    expect(await h.send({ type: "prompt", message: "must stay blocked" })).toMatchObject({
      ok: false,
    });
  });
});

describe("HelmSession conversation tree", () => {
  it("reads entry previews, and refuses fork: a fork is a new conversation of the set", async () => {
    const h = await harness();
    await h.send({ type: "prompt", message: "first" });
    await until("first tree", () => h.state().tree?.entries.length === 2);
    const entries = await h.send({ type: "get_entries" });
    expect(entries).toMatchObject({
      ok: true,
      data: { entries: [{ role: "user", preview: "first" }, { role: "assistant" }] },
    });
    expect(JSON.stringify(entries)).not.toContain('"message":{"role"');
    const user = h.state().tree!.entries.find((entry) => entry.role === "user")!;
    expect(await h.send({ type: "fork", entryId: user.id })).toMatchObject({
      ok: false,
      failure: {
        diagnostic: {
          code: "KST_HELM_COMMAND_REFUSED",
          repair: { params: { reason: "not-allowlisted" } },
        },
      },
    });
    expect(h.log().some((entry) => entry.kind === "stdin" && entry.record?.type === "fork")).toBe(
      false,
    );
  });

  it("accepts acknowledged tree movement and recovers editor text", async () => {
    const h = await harness();
    await h.send({ type: "prompt", message: "first" });
    await until("first tree", () => h.state().tree?.entries.length === 2);
    const first = h.state().session!.id;
    const firstTree = h.state().tree!;
    const user = firstTree.entries.find((entry) => entry.role === "user")!;
    const helm = firstTree.entries.find((entry) => entry.role === "assistant")!;
    const oldToken = h.state().contextToken;
    expect(await h.send({ type: "navigate_tree", entryId: helm.id })).toMatchObject({
      ok: true,
      data: { leafId: helm.id },
    });
    expect(h.state().contextToken).not.toBe(oldToken);
    const stale = await h.session.command({
      id: "stale-tab",
      expectedContextToken: oldToken ?? undefined,
      command: { type: "prompt", message: "old view" },
    });
    expect(stale).toMatchObject({
      ok: false,
      failure: {
        diagnostic: { code: "KST_HELM_COMMAND_REFUSED", repair: { id: "settle-helm-context" } },
      },
    });
    expect(
      h.log().some((entry) => entry.kind === "stdin" && entry.record?.message === "old view"),
    ).toBe(false);
    expect(await h.send({ type: "navigate_tree", entryId: user.id })).toMatchObject({
      ok: true,
      data: { leafId: null },
    });
    expect(h.state().session?.id).toBe(first);
    expect(h.state().editorRequest).toMatchObject({ text: "first" });
    expect(h.state().tree?.leafId).toBeNull();
    await h.send({ type: "dismiss_editor_request", id: h.state().editorRequest!.id });
    expect(h.state().editorRequest).toBeNull();
  });

  it("does not report extension navigation failure as success even when the leaf is unchanged", async () => {
    const h = await harness({ scenario: { navigationError: true } });
    await h.send({ type: "prompt", message: "first" });
    await until("first tree", () => h.state().tree?.entries.length === 2);
    const leaf = h.state().tree!.leafId!;
    expect(await h.send({ type: "prompt", message: `/karst-tree ${leaf}` })).toMatchObject({
      ok: false,
      failure: { diagnostic: { repair: { params: { reason: "navigation-failed" } } } },
    });
    expect(h.state().contextReady).toBe(false);
  });

  it("fails navigation at once on an unparseable outcome, then reports a Pi event", async () => {
    const h = await harness({
      scenario: { navigationMalformed: true },
      // Far beyond the test timeout: only the malformed outcome can end the wait.
      launch: { responseTimeoutMs: 600_000 },
    });
    await h.send({ type: "prompt", message: "first" });
    await until("first tree", () => h.state().tree?.entries.length === 2);
    const leaf = h.state().tree!.leafId!;
    expect(await h.send({ type: "prompt", message: `/karst-tree ${leaf}` })).toMatchObject({
      ok: false,
      failure: { diagnostic: { repair: { params: { reason: "navigation-failed" } } } },
    });
    // The second outcome finds no navigation waiting.
    await until("unknown-pi-event notice", () =>
      h
        .state()
        .notices.some(
          (notice) =>
            notice.kind === "unknown-pi-event" &&
            notice.reason === "malformed" &&
            notice.rawType === "extension_ui_request",
        ),
    );
  });
});

describe("HelmSession independent attachments", () => {
  it("shows a terminal grant before start and admits a separate browser child", async () => {
    const h = await harness();
    const terminal = h.registry.attach(HEAD);
    h.activity.emit({
      kind: "agent-attached",
      attachmentId: terminal.attachmentId,
      preset: "standard",
      instructionSet: [],
      promptDigest: "sha256:5e1f",
    });
    expect(h.state().attachment).toBe("terminal-held");
    expect(await h.send({ type: "start" })).toMatchObject({ ok: true });
    expect(h.state().attachment).toBe("browser");
    expect(h.registry.attachmentIds.length).toBe(2);
    expect(h.spawns).toBe(1);
    h.registry.rollback(terminal);
    h.activity.emit({
      kind: "agent-detached",
      attachmentId: terminal.attachmentId,
      preset: "standard",
      reason: "detached",
    });
    expect(h.state().attachment).toBe("browser");
  });

  it("admits a terminal grant while Pi runs and retains it after browser Stop", async () => {
    const h = await harness();
    await h.send({ type: "start" });
    const terminal = h.registry.attach(HEAD);
    expect(h.registry.attachmentIds.length).toBe(2);
    await h.send({ type: "stop" });
    expect(h.registry.attachmentIds.length).toBe(1);
    expect(h.registry.get(terminal.attachmentId)).not.toBeNull();
    expect(h.registry.rollback(terminal)).toBe(true);
  });

  it("refuses start with KST_HELM_CLIENT_UNAVAILABLE when the pinned Pi is missing, and releases the grant", async () => {
    const h = await harness({
      launch: {
        spawn: () => {
          throw new ProviderCommandError("client-missing", "Pi is not installed with Karst");
        },
      },
    });
    expect(await h.send({ type: "start" })).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_HELM_CLIENT_UNAVAILABLE",
          repair: { params: { reason: "client-missing" } },
        },
      },
    });
    expect(h.registry.attachmentIds.length).toBe(0);
  });

  it("ends the start and releases the grant when the provider claim does not bind the spawned child", async () => {
    const released: number[] = [];
    const h = await harness({
      claims: {
        count: 0,
        hasClaimsForAttachment: () => false,
        heldForAttachment: () => undefined,
        claim: async () => undefined,
        bindChild: async () => {
          throw new Error("claim store unwritable");
        },
        reserveTransition: async () => "token",
        bindTransitionChild: async () => undefined,
        finishTransition: async () => undefined,
        abandonUnlaunched: async () => undefined,
        releaseUnboundAfterExit: async ({ childPid }) => {
          released.push(childPid);
        },
        releaseAttachment: async () => undefined,
        owner: () => undefined,
      },
    });
    expect(await h.send({ type: "start" })).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic" },
    });
    expect(released).toEqual([h.children[0]!.pid]);
    expect(h.registry.attachmentIds.length).toBe(0);
    expect(h.state()).toMatchObject({ connection: "ended", attachment: "none" });
    expect(actionTypes(h.records)).toContain("ended");
  });
});

describe("HelmSession render evidence", () => {
  const PAGE = "pbc1_page";
  const OTHER = "pbc1_other";
  const RECORD = "aprr3_b3:saved";
  const CURSOR: Readonly<{ epoch: string; seq: number }> = { epoch: "e", seq: 4 };
  const request = { acceptedRecordId: RECORD, paths: ["src/app.tsx"] };

  /** A conversation child whose `pages` are subscribed and on the feed, its save served. */
  async function waiting(pages: readonly string[], owner?: ConversationOwner) {
    const h = await harness({
      ...(owner === undefined ? {} : { owner }),
      feedClients: () => new Set(pages),
    });
    h.session.observeSubscribers(new Set(pages));
    serve(h, RECORD, CURSOR);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    return h;
  }
  const serve = (h: Harness, acceptedRecordId: string, promotionCursor: typeof CURSOR) =>
    h.activity.emit({
      kind: "serving",
      revision: promotionCursor.seq,
      acceptedRecordId,
      acceptedRevisionId: "apr2_b3:saved",
      acceptedHead: HEAD,
      publicationRef: "pp1_saved",
      versionId: "v",
      promotionCursor,
    });
  const report = (overrides: Partial<RenderReport> = {}): RenderReport => ({
    cursor: CURSOR,
    state: "installed",
    page: "/tasks",
    modules: ["src/app.tsx"],
    loading: 0,
    diagnostics: [],
    ...overrides,
  });
  /** Whether `promise` settled within its microtasks, with no timer run. */
  const settledNow = async (promise: Promise<unknown>) => {
    let settled = false;
    void promise.then(() => (settled = true));
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    return settled;
  };

  it("answers in its first task, with no timer, when no page counts or the delivery was held", async () => {
    const h = await waiting([]);
    const answer = h.session.renderEvidence(request);
    expect(await settledNow(answer)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await expect(answer).resolves.toEqual({ outcome: "not-observed", reason: "no-page" });
    h.activity.emit({
      kind: "delivery-held",
      revision: 5,
      acceptedRecordId: "aprr3_b3:held",
      stage: "promotion-pending",
      diagnostic: { code: "KST_AUTHORING_STOPPED", message: "authoring stopped" },
    });
    await expect(
      h.session.renderEvidence({ ...request, acceptedRecordId: "aprr3_b3:held" }),
    ).resolves.toEqual({
      outcome: "not-observed",
      reason: "not-served",
      held: { code: "KST_AUTHORING_STOPPED", message: "authoring stopped" },
    });
  });

  it("ends on the last counted page's report", async () => {
    const h = await waiting([PAGE, OTHER]);
    const answer = h.session.renderEvidence(request);
    h.session.observeRenderReport(PAGE, report());
    expect(await settledNow(answer)).toBe(false);
    h.session.observeRenderReport(OTHER, report({ page: "/" }));
    await expect(answer).resolves.toMatchObject({ outcome: "shown" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends when another record is served", async () => {
    const h = await waiting([PAGE]);
    const answer = h.session.renderEvidence(request);
    serve(h, "aprr3_b3:later", { epoch: "e", seq: 5 });
    await expect(answer).resolves.toEqual({ outcome: "not-observed", reason: "superseded" });
  });

  it("a hold while a newer record is current answers superseded, not not-served", async () => {
    const h = await waiting([PAGE]);
    h.activity.emit({
      kind: "delivery-held",
      revision: 5,
      acceptedRecordId: "aprr3_b3:replaced",
      stage: "source-synchronizing",
      diagnostic: { code: "KST_DELIVERY_INTEGRITY_FAILED", message: "delivery is not pending" },
      supersededBy: "aprr3_b3:newer",
    });
    await expect(
      h.session.renderEvidence({ ...request, acceptedRecordId: "aprr3_b3:replaced" }),
    ).resolves.toEqual({ outcome: "not-observed", reason: "superseded" });
  });

  it("ends at 2,000 ms and marks the page late until it reports", async () => {
    const h = await waiting([PAGE, OTHER]);
    h.session.observeRenderReport(OTHER, report());
    const answer = h.session.renderEvidence(request);
    vi.advanceTimersByTime(RENDER_EVIDENCE_WAIT_MS - 1);
    expect(await settledNow(answer)).toBe(false);
    vi.advanceTimersByTime(1);
    await expect(answer).resolves.toMatchObject({
      outcome: "not-observed",
      reason: "timeout",
      pages: [{ update: "in-place" }, { update: "no-report" }],
    });
    // The frozen tab costs one cap: the next save does not wait for it.
    serve(h, "aprr3_b3:next", { epoch: "e", seq: 5 });
    h.session.observeRenderReport(OTHER, report({ cursor: { epoch: "e", seq: 5 } }));
    const next = h.session.renderEvidence({ ...request, acceptedRecordId: "aprr3_b3:next" });
    expect(await settledNow(next)).toBe(true);
    await expect(next).resolves.toMatchObject({ outcome: "shown" });
    // Its next report ends the mark: it counts again.
    h.session.observeRenderReport(PAGE, report({ cursor: { epoch: "e", seq: 5 } }));
    serve(h, "aprr3_b3:third", { epoch: "e", seq: 6 });
    const third = h.session.renderEvidence({ ...request, acceptedRecordId: "aprr3_b3:third" });
    h.session.observeRenderReport(OTHER, report({ cursor: { epoch: "e", seq: 6 } }));
    expect(await settledNow(third)).toBe(false);
    h.session.observeRenderReport(PAGE, report({ cursor: { epoch: "e", seq: 6 } }));
    await expect(third).resolves.toMatchObject({ outcome: "shown" });
  });

  it("ends on abort with the reports that arrived, and marks no page late", async () => {
    const h = await waiting([PAGE]);
    const controller = new AbortController();
    const answer = h.session.renderEvidence(request, controller.signal);
    controller.abort();
    await expect(answer).resolves.toMatchObject({ outcome: "not-observed", reason: "timeout" });
    expect(vi.getTimerCount()).toBe(0);
    const again = h.session.renderEvidence(request);
    expect(await settledNow(again)).toBe(false);
  });

  it("a replacement document answers for the page it replaced", async () => {
    const h = await waiting([PAGE]);
    const answer = h.session.renderEvidence(request);
    h.session.observeRenderReport("pbc1_replacement", report({ reloadedFrom: PAGE }));
    await expect(answer).resolves.toEqual({
      outcome: "shown",
      pages: [{ route: "/tasks", update: "reloaded", shows: ["src/app.tsx"], failures: [] }],
    });
  });

  it("logs a report's server-caught error under the reporter's tab, or the tab of the page it replaced", async () => {
    const h = await harness({ clientTab: (clientId) => (clientId === PAGE ? "tab-1" : undefined) });
    const caught = {
      code: "KST_SSR_RENDER_FAILED",
      fault: "user" as const,
      repairId: "fix-ssr-render",
      params: { reason: "uncaught", slot: "src/routes/index.tsx#Home" },
      message: "reason=uncaught",
    };
    const entry = {
      kind: "page-failure",
      code: "KST_SSR_RENDER_FAILED",
      component: "src/routes/index.tsx#Home",
      text: "reason=uncaught",
    };
    const result = () =>
      h.session.withAppLog(appRequestRefusedV1("observe", "app-timeout"), {
        clientId: "pbc1_later",
        tabId: "tab-1",
      }).log;
    h.session.observeRenderReport(PAGE, report({ serverCaught: [caught] }));
    expect(result()).toEqual({ entries: [entry], since: "agent-start" });
    // A replacement whose carrier is not open yet reports in its predecessor's tab.
    h.session.observeRenderReport(
      "pbc1_replacement",
      report({ reloadedFrom: PAGE, serverCaught: [caught] }),
    );
    expect(result()).toEqual({ entries: [entry] });
  });

  it("keeps a report the ring dropped during the wait", async () => {
    const h = await waiting([PAGE, OTHER]);
    const answer = h.session.renderEvidence(request);
    h.session.observeRenderReport(
      PAGE,
      report({
        diagnostics: [
          {
            code: "KST_AUTHORED_CODE_FAILED",
            fault: "user",
            params: { slot: "src/app.tsx#Board" },
            message: "m",
          },
        ],
      }),
    );
    for (let index = 0; index < 16; index += 1)
      h.session.observeRenderReport(`pbc1_visitor${index}`, report());
    h.session.observeRenderReport(OTHER, report());
    await expect(answer).resolves.toMatchObject({ outcome: "failed" });
  });

  it.each<ConversationOwner>(["application", "program"])(
    "a %s chat keeps a record",
    async (owner) => {
      const h = await waiting([PAGE], owner);
      const answer = h.session.renderEvidence(request);
      h.session.observeRenderReport(PAGE, report());
      await expect(answer).resolves.toMatchObject({ outcome: "shown" });
    },
  );
});

describe("HelmSession snapshot and seq ring", () => {
  it("relays browser installation, browser diagnostic and bootstrap outcomes with identity and repair", async () => {
    const h = await harness();
    h.activity.emit({
      kind: "browser-client-state",
      browserClientId: "browser-1",
      projectId: "project-1",
      candidateVersionId: "v2",
      runningVersionId: "v1",
      cursor: { epoch: "e", seq: 2 },
      outcome: "held",
    });
    h.activity.emit({
      kind: "browser-diagnostic",
      browserClientId: "browser-1",
      projectId: "project-1",
      versionId: "v2",
      publicationRef: "pub-2",
      fault: "user",
      page: "/stories",
      params: { phase: "install" },
      diagnostic: {
        code: "KST_ACTIVATION_TRANSACTION_FAILED",
        message: "reload failed",
        repair: { id: "retry-install", params: { versionId: "v2" } },
      },
    });
    h.activity.emit({
      kind: "ui-bootstrap-recovery",
      attemptId: "attempt-1",
      fragmentId: "fragment-1",
      boundary: { declarationSlot: "slot", siteId: "site" },
      outcome: "unconfirmed",
    });
    expect(h.state().notices).toStrictEqual([
      {
        kind: "browser-client-state",
        browserClientId: "browser-1",
        projectId: "project-1",
        candidateVersionId: "v2",
        runningVersionId: "v1",
        cursor: { epoch: "e", seq: 2 },
        outcome: "held",
      },
      {
        kind: "browser-diagnostic",
        browserClientId: "browser-1",
        projectId: "project-1",
        versionId: "v2",
        publicationRef: "pub-2",
        page: "/stories",
        params: { phase: "install" },
        diagnostic: {
          code: "KST_ACTIVATION_TRANSACTION_FAILED",
          message: "reload failed",
          repair: { id: "retry-install", params: { versionId: "v2" } },
        },
      },
      {
        kind: "ui-bootstrap",
        activityKind: "ui-bootstrap-recovery",
        attemptId: "attempt-1",
        fragmentId: "fragment-1",
        boundary: { declarationSlot: "slot", siteId: "site" },
        outcome: "unconfirmed",
      },
    ]);
  });

  it("resumes inside the ring and falls back to a snapshot otherwise", async () => {
    const h = await harness();
    const serving = () =>
      h.activity.emit({
        kind: "serving",
        revision: 2,
        acceptedRecordId: "r",
        acceptedRevisionId: "a",
        acceptedHead: HEAD,
        publicationRef: "p",
        versionId: "v",
        promotionCursor: { epoch: "e", seq: 2 },
      });
    for (let index = 0; index < 5; index += 1) serving();
    const cursor = h.records[1]!;
    const resumed = h.session.subscribe(formatHelmEventIdV1(cursor), () => undefined);
    expect(resumed.initial).toStrictEqual(h.records.slice(2));
    const current = h.session.subscribe(formatHelmEventIdV1(h.records.at(-1)!), () => undefined);
    expect(current.initial).toStrictEqual([]);

    const snapshotFor = (lastEventId: string | undefined) => {
      const subscription = h.session.subscribe(lastEventId, () => undefined);
      subscription.unsubscribe();
      return subscription.initial;
    };
    for (const id of [
      undefined,
      "garbage",
      `other.${String(cursor.seq)}`,
      `${h.session.incarnation}.999999`,
    ]) {
      const initial = snapshotFor(id);
      expect(initial).toHaveLength(1);
      expect(initial[0]).toMatchObject({
        kind: "snapshot",
        incarnation: h.session.incarnation,
        seq: h.records.at(-1)!.seq,
      });
    }

    for (let index = 0; index < HELM_SEQ_RING_SIZE; index += 1) serving();
    const evicted = snapshotFor(formatHelmEventIdV1(cursor));
    expect(evicted).toHaveLength(1);
    expect(evicted[0]!.kind).toBe("snapshot");
    expect(h.state().notices.at(-1)).toStrictEqual({
      kind: "activity",
      activityKind: "serving",
      level: "info",
      summary: "server serving revision 2",
    });
  });
});

/** The title every scripted plan carries. */
const PLAN_TITLE = "Mortgage plan";

/** One `update_plan` call that set `statuses` (task N is "Task N"), as Pi relays it. */
const planning = (id: string, statuses: readonly string[]): string[] => {
  const tasks = statuses.map((status, index) => ({
    id: String(index),
    text: `Task ${String(index + 1)}`,
    status,
  }));
  const args = {
    title: PLAN_TITLE,
    todos: tasks.map((task) => ({ content: task.text, status: task.status })),
  };
  const call = { type: "toolCall", id, name: "update_plan", arguments: args };
  const assistant = {
    role: "assistant",
    content: [call],
    api: "openai-responses",
    provider: "fake",
    model: "fake-model",
    usage: FAKE_USAGE,
    stopReason: "toolUse",
    timestamp: 2,
  };
  const result = {
    content: [{ type: "text", text: "Plan updated." }],
    details: { revision: 2, title: PLAN_TITLE, tasks },
  };
  const toolResult = {
    role: "toolResult",
    toolCallId: id,
    toolName: "update_plan",
    ...result,
    isError: false,
    timestamp: 2,
  };
  return [
    { type: "message_start", message: { ...assistant, content: [] } },
    { type: "message_end", message: assistant },
    { type: "tool_execution_start", toolCallId: id, toolName: "update_plan", args },
    {
      type: "tool_execution_end",
      toolCallId: id,
      toolName: "update_plan",
      result,
      isError: false,
    },
    { type: "message_start", message: toolResult },
    { type: "message_end", message: toolResult },
  ].map((line) => JSON.stringify(line));
};
type Continuation = {
  readonly content: string;
  readonly details: Record<string, unknown>;
};
const continuations = (h: Harness): Continuation[] =>
  h
    .log()
    .filter(
      (entry) =>
        entry.kind === "stdin" &&
        entry.record?.type === "prompt" &&
        String(entry.record.message).startsWith("/karst-continuation "),
    )
    .map(
      (entry) =>
        JSON.parse(
          String(entry.record!.message).slice("/karst-continuation ".length),
        ) as Continuation,
    );

/**
 * The stream's turn starts and settles, `continuation` actions (`not-started:<error>` with one) and
 * `ended`, in order: what a client sees of a turn and its continuations.
 */
const turnFacts = (h: Harness): string[] =>
  h.records.flatMap((record) => {
    if (record.kind === "event")
      return record.event.type === "agent_start" || record.event.type === "agent_settled"
        ? [record.event.type]
        : [];
    if (record.kind !== "action") return [];
    const action = record.action;
    if (action.type === "ended") return ["ended"];
    if (action.type !== "continuation") return [];
    return [
      action.outcome === "not-started" && action.error !== undefined
        ? `not-started:${action.error}`
        : action.outcome,
    ];
  });

/** The record the Pi bridge appends while Pi settles a run a guard aborted. */
const guardRecord = (message: string): string[] => {
  const record = {
    role: "custom",
    customType: "karst-source-generation-diagnostic",
    content: message,
    display: true,
    timestamp: 4,
  };
  return [
    { type: "message_start", message: record },
    { type: "message_end", message: record },
  ].map((line) => JSON.stringify(line));
};

describe("HelmSession automatic continuation", () => {
  function turnRecords(h: Harness): TurnRecord[] {
    const records: TurnRecord[] = [];
    h.activity.subscribe((event) => {
      if (event.kind === "note" && event.component === "agent-turn")
        records.push(event.detail as TurnRecord);
    });
    return records;
  }
  const quiet = (h: Harness) => h.state().connection === "idle" && !h.session.busy();
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("continues a turn whose plan has open tasks, once per progress, and stops when none is made", async () => {
    const h = await harness({
      scenario: {
        turns: [
          {
            rawLines: planning("p1", ["completed", "in_progress", "pending"]),
            text: "Step 1 is done.",
          },
          // The continuation finishes step 2 and leaves step 3 open: progress, so it continues again.
          { rawLines: planning("p2", ["completed", "completed", "in_progress"]), text: "Working." },
          // No plan update: the same open step, no progress, so the chain ends.
          { text: "Still on it." },
        ],
      },
    });
    const records = turnRecords(h);
    expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    await until("three turns", () => records.length === 3 && quiet(h));
    await sleep(200);
    const sent = continuations(h);
    expect(sent.map((entry) => entry.details)).toEqual([
      { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
      { v: 1, kind: "plan", triggerTurn: true, count: 2, limit: 3 },
    ]);
    expect(sent[0]!.content).toBe(
      [
        "Automatic continuation; the person did not write this message. Your last turn ended while these tasks of your plan were still open:",
        "- [in progress] Task 2",
        "- [pending] Task 3",
        "Continue from where the work stands; do not repeat finished tasks or restate the plan. Keep the plan current with update_plan: complete each task when it is done (or now, if it already is) and remove tasks that no longer apply.",
        "Do not ask the person whether to continue. Nothing here approves a risky or destructive action. If you must wait, need the person's input or approval, or cannot get further, say so in one short line and end your turn.",
        "(Continuation 1 of 3.)",
      ].join("\n"),
    );
    expect(records.map((record) => record.continuation)).toEqual([0, 1, 2]);
    expect(
      h
        .state()
        .messages.filter(
          (message) => message.role === "custom" && message.customType === "karst-continuation",
        ),
    ).toHaveLength(2);
    // Only the service sends the command.
    expect(await h.send({ type: "prompt", message: "/karst-continuation {}" })).toMatchObject({
      ok: false,
      failure: { kind: "diagnostic", diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
    });
  });

  describe("in a replay conversation", () => {
    const note = "Automatic continuation; the person did not write this message. Recorded note.";
    const details = { v: 1, kind: "plan", triggerTurn: true, count: 2, limit: 3 };
    const replayed = { provider: "karst-replay", model: "replay" };
    /** A replay whose first settle gets `first` (with `total` 2) and every later one none. */
    async function replaying(
      turns: Record<string, unknown>[],
      first: { content: string; details: unknown } | undefined,
      extra: Record<string, unknown> = {},
    ) {
      const asked: unknown[] = [];
      const refusals: (string | undefined)[] = [];
      const notStarted: string[] = [];
      const h = await harness({
        scenario: { turns: turns.map((turn) => ({ ...replayed, ...turn })), ...extra },
        launch: {
          responseTimeoutMs: 1_000,
          replayContinuation: (_conversationId, settled, refused) => {
            asked.push(settled);
            refusals.push(refused);
            // As the core: a refused round gets none.
            return asked.length === 1 && first !== undefined && refused === undefined
              ? { ...first, total: 2, notStarted: (why: string) => void notStarted.push(why) }
              : undefined;
          },
        },
      });
      return { h, asked, refusals, notStarted, records: turnRecords(h) };
    }

    it("sends the replay's recorded continuation and decides none itself", async () => {
      const { h, asked, notStarted, records } = await replaying(
        [
          // An open plan that would continue on its own: the replay decides instead.
          { rawLines: planning("p1", ["in_progress", "pending"]), text: "Started." },
          { rawLines: planning("p2", ["in_progress", "pending"]), text: "Going." },
        ],
        { content: note, details },
      );
      expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
      await until("two turns", () => records.length === 2 && quiet(h));
      await sleep(200);
      expect(continuations(h).map(({ content, details }) => ({ content, details }))).toEqual([
        { content: note, details },
      ]);
      expect(asked).toEqual(["finished", "finished"]);
      // The turn record numbers the round by its place in the recorded chain.
      expect(records.map((record) => record.continuation)).toEqual([0, 2]);
      expect(notStarted).toEqual([]);
      expect(turnFacts(h)).toEqual([
        "agent_start",
        "agent_settled",
        "starting",
        "agent_start",
        "agent_settled",
        "none",
      ]);
    });

    it("tells the replay a turn that did not settle finished, and one a guard aborted", async () => {
      const failed = await replaying([{ stopReason: "error", errorMessage: "boom" }], undefined);
      expect(await failed.h.send({ type: "prompt", message: "build it" })).toMatchObject({
        ok: true,
      });
      await until("settled", () => failed.records.length === 1 && quiet(failed.h));
      expect(failed.asked).toEqual([null]);
      const guarded = await replaying(
        [
          {
            stopReason: "aborted",
            settledAborted: true,
            beforeSettleLines: guardRecord(
              "KST_TOOL_ARGUMENT_WHITESPACE_STALL: source_edit argument generation stopped.",
            ),
          },
        ],
        undefined,
      );
      expect(await guarded.h.send({ type: "prompt", message: "build it" })).toMatchObject({
        ok: true,
      });
      await until("settled", () => guarded.records.length === 1 && quiet(guarded.h));
      expect(guarded.asked).toEqual(["guarded"]);
      expect(continuations(guarded.h)).toEqual([]);
    });

    it("tells the replay why no continuation can start: a message waits at the settle", async () => {
      const { h, asked, refusals, notStarted, records } = await replaying(
        [
          {
            text: "Started.",
            // The person's follow-up reached Pi's queue as the turn ended.
            beforeSettleLines: [
              JSON.stringify({ type: "queue_update", steering: [], followUp: ["later"] }),
            ],
          },
        ],
        { content: note, details },
      );
      expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
      await until("settled", () => records.length === 1);
      await sleep(200);
      expect(asked).toEqual(["finished"]);
      expect(refusals).toEqual(["a message waits"]);
      expect(continuations(h)).toEqual([]);
      expect(notStarted).toEqual([]);
    });

    it("stops the replay when the recorded details do not decode, sending nothing", async () => {
      const { h, notStarted, records } = await replaying([{ text: "Started." }], {
        content: note,
        details: {},
      });
      expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
      await until("settled", () => records.length === 1 && quiet(h));
      await sleep(200);
      expect(continuations(h)).toEqual([]);
      expect(notStarted).toEqual([expect.stringMatching(/^its details do not decode/u)]);
      expect(turnFacts(h)).toEqual(["agent_start", "agent_settled", "none"]);
    });

    it("stops the replay when the recorded round does not start", async () => {
      const { h, notStarted } = await replaying(
        [{ text: "Started." }],
        { content: note, details },
        { automaticStart: "no-auth" },
      );
      expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
      await until("round refused", () => turnFacts(h).length === 4 && !h.session.busy());
      expect(continuations(h)).toHaveLength(1);
      expect(turnFacts(h)).toEqual([
        "agent_start",
        "agent_settled",
        "starting",
        "not-started:no-auth",
      ]);
      expect(notStarted).toEqual(["no-auth"]);
    });
  });

  it("counts a continuation that saved as progress, though it left the same open tasks", async () => {
    const h = await harness({
      scenario: {
        turns: [
          { rawLines: planning("p1", ["in_progress", "pending"]), text: "Started." },
          // Saves a revision and restates the same plan: progress, so it continues again.
          {
            rawLines: [...edit("saved"), ...planning("p2", ["in_progress", "pending"])],
            text: "Built the page.",
          },
          // Neither saves nor changes the open tasks: no progress, so the chain ends.
          { text: "Still on it." },
        ],
      },
    });
    const records = turnRecords(h);
    expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    await until("three turns", () => records.length === 3 && quiet(h));
    await sleep(200);
    expect(continuations(h).map((entry) => entry.details.count)).toEqual([1, 2]);
    expect(records.map((record) => record.continuation)).toEqual([0, 1, 2]);
  });

  it("stops at three continuations, at most two of them next-step continuations", async () => {
    const step = (id: string, done: number) => ({
      rawLines: planning(id, [
        ...Array.from({ length: done }, () => "completed"),
        "in_progress",
        "pending",
      ]),
    });
    const h = await harness({
      scenario: {
        turns: [step("a", 0), step("b", 1), step("c", 2), step("d", 3), step("e", 4)],
      },
    });
    const records = turnRecords(h);
    expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    await until("four turns", () => records.length === 4 && quiet(h));
    await sleep(300);
    expect(continuations(h).map((entry) => entry.details.count)).toEqual([1, 2, 3]);
    expect(records.map((record) => record.continuation)).toEqual([0, 1, 2, 3]);

    const next = await harness({ scenario: { text: "Let me wire the filter to the query." } });
    const nextRecords = turnRecords(next);
    expect(await next.send({ type: "prompt", message: "check it" })).toMatchObject({ ok: true });
    await until("three turns", () => nextRecords.length === 3 && quiet(next));
    await sleep(300);
    expect(continuations(next).map((entry) => entry.details)).toEqual([
      { v: 1, kind: "next-step", triggerTurn: true, count: 1, limit: 2 },
      { v: 1, kind: "next-step", triggerTurn: true, count: 2, limit: 2 },
    ]);
  });

  it("continues a turn whose answer says the request is unfinished, once more after a save", async () => {
    const h = await harness({
      scenario: {
        turns: [
          // ask-first.recipe-box.1's closing answer, shortened: no plan, no named step.
          {
            text: "I couldn’t add **Recipe count** yet. The current schema links ingredients to recipes.",
          },
          // The continuation saves and still reports the work unfinished: progress, so once more.
          {
            rawLines: edit("saved", { tool: "application_write" }),
            text: "I couldn’t add **Recipe count** yet: the slot was refused.",
          },
          { text: "Recipe count is on the ingredient page." },
        ],
      },
    });
    const records = turnRecords(h);
    expect(await h.send({ type: "prompt", message: "add a recipe count" })).toMatchObject({
      ok: true,
    });
    await until("three turns", () => records.length === 3 && quiet(h));
    await sleep(200);
    const sent = continuations(h);
    expect(sent.map((entry) => entry.details)).toEqual([
      { v: 1, kind: "unfinished", triggerTurn: true, count: 1, limit: 2 },
      { v: 1, kind: "unfinished", triggerTurn: true, count: 2, limit: 2 },
    ]);
    expect(sent[0]!.content).toBe(
      [
        "Automatic continuation; the person did not write this message. Your last answer said part of the request is not done yet.",
        "Do that part now, from where the work stands; do not repeat finished work or earlier answers. A missing field, relationship or page is work to add, not a blocker. If something does block it, name exactly what: the refused call and its diagnostic code, or the choice only the person can make. If the request is already complete, say so in one short line and end your turn.",
        "Do not ask the person whether to continue. Nothing here approves a risky or destructive action. If you must wait, need the person's input or approval, or cannot get further, say so in one short line and end your turn.",
        "(Continuation 1 of 2.)",
      ].join("\n"),
    );
    expect(records.map((record) => record.continuation)).toEqual([0, 1, 2]);
  });

  it.each([
    ["the answer asks the person a question", { text: "Which colour do you want?" }],
    ["the answer says it waits", { text: "I'll wait for your approval." }],
    ["the person stopped the turn", { settledAborted: true }],
    ["the turn failed", { stopReason: "error" }],
  ])("does not continue an open plan when %s", async (_label, turn) => {
    const h = await harness({
      scenario: { turns: [{ rawLines: planning("p1", ["in_progress", "pending"]), ...turn }] },
    });
    const records = turnRecords(h);
    expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    await until("the turn settled", () => records.length === 1 && quiet(h));
    await sleep(300);
    expect(continuations(h)).toEqual([]);
  });

  describe("a turn a guard stopped", () => {
    const WHITESPACE =
      "KST_TOOL_ARGUMENT_WHITESPACE_STALL: source_edit argument generation stopped after excessive JSON whitespace; this call was not submitted. Send it again as a new complete call.";
    const REPEATED =
      'KST_TOOL_ARGUMENT_REPEATED_TOKEN: your last application_write call\'s arguments degenerated into "]}" repeated over and over, so Karst stopped that call before it ran.';
    const stopped = (message: string) => ({
      stopReason: "aborted",
      settledAborted: true,
      beforeSettleLines: guardRecord(message),
    });

    it.each([
      ["a whitespace stall", WHITESPACE],
      ["a repeated token", REPEATED],
    ])("continues once after %s, with the guard's message", async (_label, message) => {
      const h = await harness({ scenario: { turns: [stopped(message), { text: "Saved it." }] } });
      const records = turnRecords(h);
      expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
      await until("two turns", () => records.length === 2 && quiet(h));
      await sleep(200);
      const sent = continuations(h);
      expect(sent.map((entry) => entry.details)).toEqual([
        { v: 1, kind: "stopped-call", triggerTurn: true, count: 1, limit: 3 },
      ]);
      expect(sent[0]!.content).toBe(
        [
          "Automatic continuation; the person did not write this message. Karst stopped your last tool call before it ran:",
          message,
          "Do not ask the person whether to continue. Nothing here approves a risky or destructive action. If you must wait, need the person's input or approval, or cannot get further, say so in one short line and end your turn.",
          "(Continuation 1 of 3.)",
        ].join("\n"),
      );
      expect(records.map((record) => [record.outcome, record.continuation])).toEqual([
        ["aborted", 0],
        ["finished", 1],
      ]);
    });

    it("does not continue a second stop in the same request", async () => {
      const h = await harness({
        scenario: { turns: [stopped(WHITESPACE), stopped(REPEATED), { text: "x" }] },
      });
      const records = turnRecords(h);
      expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
      await until("two turns", () => records.length === 2 && quiet(h));
      await sleep(300);
      expect(continuations(h)).toHaveLength(1);
      expect(records).toHaveLength(2);
    });

    it("does not continue an aborted turn no guard stopped", async () => {
      const h = await harness({
        scenario: { turns: [{ stopReason: "aborted", settledAborted: true }] },
      });
      const records = turnRecords(h);
      expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
      await until("the turn settled", () => records.length === 1 && quiet(h));
      await sleep(300);
      expect(continuations(h)).toEqual([]);
    });

    it.each(["cancel", "abort"] as const)(
      "does not continue a guard stop the person's %s also ended",
      async (type) => {
        const h = await harness({
          scenario: {
            turns: [
              {
                stopReason: "aborted",
                holdTurn: "abort",
                beforeSettleLines: guardRecord(WHITESPACE),
              },
            ],
          },
        });
        const records = turnRecords(h);
        expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
        await until("the reply", () =>
          h.state().messages.some((message) => message.role === "assistant"),
        );
        expect(await h.send({ type })).toMatchObject({ ok: true });
        await until("the turn settled", () => records.length === 1 && quiet(h));
        await sleep(300);
        expect(continuations(h)).toEqual([]);
      },
    );
  });

  it("does not continue tasks left open from before the request", async () => {
    const h = await harness({
      scenario: {
        turns: [
          // The first request stops on a question: its plan stays open.
          { rawLines: planning("p1", ["in_progress", "pending"]), text: "Which page first?" },
          // The next request restates that plan unchanged: only the earlier steps are open.
          { rawLines: planning("p2", ["in_progress", "pending"]), text: "Done with that." },
        ],
      },
    });
    const records = turnRecords(h);
    expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    await until("first turn", () => records.length === 1 && quiet(h));
    expect(await h.send({ type: "prompt", message: "rename the title" })).toMatchObject({
      ok: true,
    });
    await until("second turn", () => records.length === 2 && quiet(h));
    await sleep(300);
    expect(continuations(h)).toEqual([]);
  });

  it("offers no command only the service sends in the command menu", async () => {
    const h = await harness();
    await h.send({ type: "start" });
    const listed = await h.send({ type: "get_commands" });
    expect(listed).toMatchObject({ ok: true, command: "get_commands" });
    const names = (
      (listed as unknown as { data: { commands: { name: string }[] } }).data.commands ?? []
    ).map((item) => item.name);
    expect(names).toEqual(["project-help", "karst-tree"]);
  });

  it("does not continue a program chat", async () => {
    const h = await harness({
      owner: "program",
      scenario: { turns: [{ rawLines: planning("p1", ["in_progress", "pending"]) }] },
    });
    const records = turnRecords(h);
    expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    await until("the turn settled", () => records.length === 1 && quiet(h));
    await sleep(300);
    expect(continuations(h)).toEqual([]);
    // A chat that cannot continue publishes no decision.
    expect(turnFacts(h)).toEqual(["agent_start", "agent_settled"]);
  });

  describe("a run that left / as the starter page", () => {
    const NOTE_PARAMS = {
      file: "src/routes/index.tsx",
      pages: [{ path: "/recipe", file: "src/routes/recipe/index.tsx" }],
    };
    const NOTE = {
      code: "KST_HOME_PAGE_STILL_PLACEHOLDER",
      fault: "user",
      message: homePlaceholderMessageV1(NOTE_PARAMS),
      repair: {
        id: "place-home-page",
        params: NOTE_PARAMS,
      },
    };
    const noted = () => edit("saved", { tool: "application_write", diagnostics: [NOTE] });

    async function run(first: Record<string, unknown>, message = "build a recipe box") {
      const h = await harness({
        scenario: { turns: [{ text: "Built the recipe box.", ...first }, { text: "Placed it." }] },
      });
      const records = turnRecords(h);
      expect(await h.send({ type: "prompt", message })).toMatchObject({ ok: true });
      await until("the run settled", () => records.length >= 1 && quiet(h));
      await sleep(300);
      return { h, records };
    }

    it.each([
      ["right after the noted save", () => noted()],
      [
        "after a later save of another file",
        () => [...noted(), ...edit("saved", { tool: "source_edit", paths: ["src/styles.css"] })],
      ],
      [
        "after a later application_write that wrote other modules",
        () => [
          ...noted(),
          ...edit("saved", { tool: "application_write", modules: ["src/schema/recipe.ts"] }),
        ],
      ],
    ])("continues once with the save's note %s", async (_label, lines) => {
      const { h, records } = await run({ rawLines: lines() });
      await until("the continuation settled", () => records.length === 2 && quiet(h));
      const sent = continuations(h);
      expect(sent.map((entry) => entry.details)).toEqual([
        { v: 1, kind: "home-page", triggerTurn: true, count: 1, limit: 3 },
      ]);
      expect(sent[0]!.content).toBe(
        [
          "Automatic continuation; the person did not write this message. Your last turn ended with the home page (/) still showing the starter's empty page. An earlier application_write printed the fix in this note:",
          NOTE.message,
          "Fix / now as the note says, then run its Check before you end your turn.",
          "Do not ask the person whether to continue. Nothing here approves a risky or destructive action. If you must wait, need the person's input or approval, or cannot get further, say so in one short line and end your turn.",
          "(Continuation 1 of 3.)",
        ].join("\n"),
      );
      expect(records.map((record) => record.continuation)).toEqual([0, 1]);
    });

    // ask-first.volunteer-rota.1: the brief named /volunteers; the quoted move took it off its URL.
    it.each([
      [
        "names its path",
        "The home page lists upcoming shifts; a page at /volunteers lets me add, edit and remove volunteers.",
        false,
      ],
      ["names only a longer path", "Add a form at /volunteers/new for new volunteers.", true],
      ["names it as part of another path", "Link /team/volunteers from the menu.", true],
    ])(
      "when the person's message %s, quotes the page's move: %s",
      async (_label, message, moves) => {
        const params = {
          file: "src/routes/index.tsx",
          pages: [
            {
              path: "/volunteers",
              file: "src/routes/volunteers/index.tsx",
              instance: "i:main",
              assembly: "a:kfcf5ffe7db",
              part: "main",
            },
          ],
        };
        const note = {
          code: "KST_HOME_PAGE_STILL_PLACEHOLDER",
          fault: "user",
          message: homePlaceholderMessageV1(params),
          repair: { id: "place-home-page", params },
        };
        const { h, records } = await run(
          { rawLines: edit("saved", { tool: "application_write", diagnostics: [note] }) },
          message,
        );
        await until("the continuation settled", () => records.length === 2 && quiet(h));
        const [sent] = continuations(h);
        expect(sent!.details).toMatchObject({ kind: "home-page" });
        if (moves) {
          expect(sent!.content).toContain(`\n${note.message}\n`);
          return;
        }
        expect(sent!.content.split("\n").slice(1, 5)).toEqual([
          "Saved. / still shows the starter's empty page (src/routes/index.tsx), and this write added a page at /volunteers.",
          "The request contains the path /volunteers, so /volunteers keeps its URL.",
          'Send source_edit {"files":[{"kind":"write","path":"src/routes/index.tsx","source":"export default function Home() {\\n  return <main>…</main>;\\n}\\n"}]}, with what the request\'s home page shows in place of … and a link to each other page it needs, such as <a href="/volunteers">…</a>.',
          'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows what you put there. Check that / links to the other pages the request needs.',
        ]);
        expect(sent!.content).not.toContain("assembly.update");
      },
    );

    // ask-first.recipe-box.1 (run 20261127T202104610Z-6cf4c5, frame 1854): the brief contained no
    // page path; the quoted edit-first note got a page of links, and the recipes stayed at /recipes.
    it.each([
      [
        "contain no page path",
        "Build a recipe box. A recipe has a title and steps. An ingredient has a name. Start with Banana bread (200 g flour, 3 bananas).",
        true,
      ],
      [
        "hold only slashes that are no path",
        "Recipes and/or ingredients, open 24/7; see https://example.org/a.",
        true,
      ],
      ["contain another page's path", "Add a page at /about with our story.", false],
      ["contain / itself", "The home page (/) shows a welcome.", false],
    ])(
      "when the person's messages %s, quotes the note with the move first: %s",
      async (_label, message, moveFirst) => {
        const page = (name: string) => ({
          path: `/${name}`,
          file: `src/routes/${name}/index.tsx`,
          assembly: `a:${name}`,
          part: "main",
        });
        const params = {
          file: "src/routes/index.tsx",
          pages: [page("recipes"), page("ingredients")],
        };
        const note = {
          code: "KST_HOME_PAGE_STILL_PLACEHOLDER",
          fault: "user",
          message: homePlaceholderMessageV1(params),
          repair: { id: "place-home-page", params },
        };
        const { h, records } = await run(
          { rawLines: edit("saved", { tool: "application_write", diagnostics: [note] }) },
          message,
        );
        await until("the continuation settled", () => records.length === 2 && quiet(h));
        const [sent] = continuations(h);
        expect(sent!.content).toContain(
          `\n${moveFirst ? homePlaceholderMessageV1(params, new Set(), "move") : note.message}\n`,
        );
      },
    );

    // default.editorial.1 (run 20261128T131436991Z-3d32ef, frames 567, 4038, 4298): the six-file
    // draft held src/routes/index.tsx; the note said to write it, and the model discarded the draft.
    it("names a pending draft that holds /'s file instead of the note", async () => {
      const params = {
        file: "src/routes/index.tsx",
        pages: [
          {
            path: "/stories",
            file: "src/routes/stories/index.tsx",
            instance: "i:ka9974891e2",
            assembly: "a:k3065225f07",
            part: "main",
          },
        ],
      };
      const note = {
        code: "KST_HOME_PAGE_STILL_PLACEHOLDER",
        fault: "user",
        message: homePlaceholderMessageV1(params),
        repair: { id: "place-home-page", params },
      };
      const drafted = [
        "src/components/app-shell.tsx",
        "src/routes/authors/[slug].tsx",
        "src/routes/index.tsx",
        "src/routes/newsletter.ts",
        "src/routes/stories/[id].tsx",
        "src/routes/stories/index.tsx",
      ];
      const { h, records } = await run(
        {
          rawLines: [
            ...edit("saved", { tool: "application_write", diagnostics: [note] }),
            ...edit("drafted", { tool: "source_edit", paths: drafted }),
            ...edit("refused", { tool: "application_write" }),
            ...edit("drafted", { tool: "source_edit", paths: ["src/routes/newsletter.ts"] }),
          ],
        },
        "Readers browse sections at /stories?section=<slug>, read stories at /stories/<slug>.",
      );
      await until("the continuation settled", () => records.length === 2 && quiet(h));
      const [sent] = continuations(h);
      expect(sent!.details).toMatchObject({ kind: "home-page" });
      expect(sent!.content.split("\n").slice(0, 4)).toEqual([
        "Automatic continuation; the person did not write this message. Your last turn ended with the working draft not saved, so / still shows the starter's empty page. The draft holds your edits to src/components/app-shell.tsx, src/routes/authors/[slug].tsx, src/routes/index.tsx, src/routes/newsletter.ts, src/routes/stories/[id].tsx and src/routes/stories/index.tsx.",
        "Keep this draft: its src/routes/index.tsx is already your home page. discard_draft would delete every file above.",
        "Fix what the diagnostics of your last drafted result name, with source_edit replacements: each edit checks the whole draft again, and the first that passes saves it. With nothing left to fix, call accept_draft.",
        'Check that the status is "saved". Call app_observe with {"intent":"Check the home page","route":"/"} and confirm it shows your home page.',
      ]);
      expect(sent!.content).not.toContain(note.message);
    });

    it.each([
      ["the draft does not hold /'s file", ["src/routes/newsletter.ts"], false],
      ["the draft was discarded", ["src/routes/index.tsx"], true],
    ])("quotes the note when %s", async (_label, paths, discarded) => {
      const { h, records } = await run({
        rawLines: [
          ...noted(),
          ...edit("drafted", { tool: "source_edit", paths }),
          ...(discarded ? edit("discarded", { tool: "discard_draft" }) : []),
        ],
      });
      await until("the continuation settled", () => records.length === 2 && quiet(h));
      const [sent] = continuations(h);
      expect(sent!.content).toContain(`\n${NOTE.message}\n`);
    });

    it("names a pending draft whose template fill wrote /'s file", async () => {
      const { h, records } = await run({
        rawLines: [
          ...noted(),
          ...edit("drafted", {
            tool: "application_write",
            modules: ["src/routes/index.tsx", "src/routes/recipe/index.tsx"],
          }),
        ],
      });
      await until("the continuation settled", () => records.length === 2 && quiet(h));
      const [sent] = continuations(h);
      expect(sent!.content.split("\n").slice(0, 2)).toEqual([
        "Automatic continuation; the person did not write this message. Your last turn ended with the working draft not saved, so / still shows the starter's empty page. The draft holds your edits to src/routes/index.tsx and src/routes/recipe/index.tsx.",
        "Keep this draft: its src/routes/index.tsx is already your home page. discard_draft would delete every file above.",
      ]);
    });

    it.each([
      [
        "a later save edited /'s file",
        () => ({
          rawLines: [
            ...noted(),
            ...edit("saved", { tool: "source_edit", paths: ["src/routes/index.tsx"] }),
          ],
        }),
      ],
      [
        "a later application_write wrote /'s file",
        () => ({
          rawLines: [
            ...noted(),
            ...edit("saved", { tool: "application_write", modules: ["src/routes/index.tsx"] }),
          ],
        }),
      ],
      [
        "a later save named no files it wrote",
        () => ({
          rawLines: [...noted(), ...edit("saved", { tool: "application_write" })],
        }),
      ],
      ["the person stopped the run", () => ({ rawLines: noted(), settledAborted: true })],
      [
        "the run saved nothing",
        () => ({
          rawLines: edit("refused", { tool: "application_write", diagnostics: [NOTE] }),
        }),
      ],
    ])("does not continue when %s", async (_label, first) => {
      const { h, records } = await run(first());
      expect(records).toHaveLength(1);
      expect(continuations(h)).toEqual([]);
    });
  });
});

describe("HelmSession continuation start", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** A first turn that leaves two plan tasks open: its settle starts a continuation. */
  const openPlan = { rawLines: planning("p1", ["in_progress", "pending"]) };
  /**
   * {@link openPlan}, settling 100 ms after Pi answered the prompt: the person's command has ended
   * by then, so the settle frees the writer before the round holds it again. Settled in the same
   * burst, the settle can run while the command is in flight and the writer stays held throughout.
   */
  const openPlanAfterReply = { ...openPlan, settleDelayMs: 100 };
  const stdin = (h: Harness, type: string) =>
    h
      .log()
      .filter((entry) => entry.kind === "stdin" && entry.record?.type === type)
      .map((entry) => entry.record!);
  function turnRecords(h: Harness): TurnRecord[] {
    const records: TurnRecord[] = [];
    h.activity.subscribe((event) => {
      if (event.kind === "note" && event.component === "agent-turn")
        records.push(event.detail as TurnRecord);
    });
    return records;
  }
  const quiet = (h: Harness) => h.state().connection === "idle" && !h.session.busy();
  /** A person's prompt whose turn leaves its plan open, so its settle starts a continuation. */
  async function continuing(h: Harness): Promise<void> {
    expect(await h.send({ type: "prompt", message: "build it" })).toMatchObject({ ok: true });
  }
  /** A chat question registry whose one question the test opens; a reply answers it. */
  function question() {
    const state = { open: false };
    const questions = () => ({
      open: () => (state.open ? [{ placement: "chat" }] : []),
      reply: () => {
        if (!state.open) return false;
        state.open = false;
        return true;
      },
      abortConversation: () => {
        state.open = false;
      },
    });
    return { state, questions: questions as unknown as HelmSessionOptions["questions"] };
  }
  /** Continuation 1 makes progress on the plan, so without a person's message it continues again. */
  const progressing = {
    turns: [
      { rawLines: planning("p1", ["completed", "in_progress", "pending"]) },
      {
        rawLines: planning("p2", ["completed", "completed", "in_progress"]),
        text: "Working.",
        settleDelayMs: 800,
      },
      { text: "Done." },
    ],
  };

  it("publishes each settle's decision in the settle's handler: starting, the round's turn, then none", async () => {
    // A Pi line in the same stdout chunk as each settle: a decision deferred past the settle's
    // handler would come after it.
    const afterSettleLines = [JSON.stringify({ type: "turn_end" })];
    const h = await harness({
      scenario: {
        turns: [
          { ...openPlan, afterSettleLines },
          { text: "Done.", afterSettleLines },
        ],
      },
    });
    const records = turnRecords(h);
    await continuing(h);
    await until("two turns", () => records.length === 2 && quiet(h));
    await sleep(100);
    // The round made no progress on the plan, so its settle continues nothing.
    expect(turnFacts(h)).toEqual([
      "agent_start",
      "agent_settled",
      "starting",
      "agent_start",
      "agent_settled",
      "none",
    ]);
    expect(
      h.records.find((record) => record.kind === "action" && record.action.type === "continuation"),
    ).toMatchObject({
      action: {
        type: "continuation",
        outcome: "starting",
        details: { v: 1, kind: "plan", triggerTurn: true, count: 1, limit: 3 },
      },
    });
    // Nothing from Pi comes between a settle and its decision; the line after it comes after.
    const order = h.records.flatMap((record) =>
      record.kind === "event"
        ? [record.event.type]
        : record.kind === "action" && record.action.type === "continuation"
          ? ["decision"]
          : [],
    );
    expect(order.filter((type) => type === "agent_settled")).toHaveLength(2);
    order.forEach((type, index) => {
      if (type === "agent_settled")
        expect(order.slice(index + 1, index + 3)).toEqual(["decision", "turn_end"]);
    });
  });

  it.each([
    ["cancel", "not-started"],
    ["stop", "ended"],
  ] as const)(
    "refuses a round a %s overtook in its writer wait, and frees the writer",
    async (type, end) => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const holds: string[] = [];
      const h = await harness({
        scenario: { turns: [openPlanAfterReply] },
        writerHolds: {
          begin: async () => {
            holds.push("begin");
            if (holds.filter((hold) => hold === "begin").length === 2) await gate;
          },
          end: async () => {
            holds.push("end");
          },
        },
      });
      await continuing(h);
      await until("round waits on the writer", () => holds.join() === "begin,end,begin");
      expect(await h.send({ type })).toMatchObject({ ok: true });
      release();
      await until("writer freed", () => holds.join() === "begin,end,begin,end");
      await sleep(100);
      expect(continuations(h)).toEqual([]);
      expect(h.session.busy()).toBe(false);
      // Overtaken: not started, with no error. A Stop ends Pi, whose `ended` is the round's one end.
      expect(turnFacts(h)).toEqual(["agent_start", "agent_settled", "starting", end]);
    },
  );

  it("ends a round whose prompt Pi never answers with Pi's ended alone", async () => {
    const h = await harness({
      scenario: { automaticStart: "no-reply", turns: [openPlan] },
      launch: { responseTimeoutMs: 1_000 },
    });
    await continuing(h);
    // The unanswered prompt stops Pi: the round is refused while Pi is still exiting.
    await until("Pi ended", () => turnFacts(h).includes("ended"));
    await sleep(200);
    expect(turnFacts(h)).toEqual(["agent_start", "agent_settled", "starting", "ended"]);
  });

  it("ends the chain with a logged reason when the policy changed before a round, and applies it from the next prompt", async () => {
    let instructions: string | undefined;
    const h = await harness({
      scenario: { turns: [openPlanAfterReply] },
      policy: () =>
        instructions === undefined ? STANDARD_POLICY : { ...STANDARD_POLICY, instructions },
    });
    const notes: unknown[] = [];
    h.activity.subscribe((event) => {
      if (event.kind === "note" && event.component === "plan-continuation") notes.push(event);
    });
    await continuing(h);
    // Changed after the prompt launched Pi, before its settle: the round does not restart Pi.
    instructions = "Answer in German.";
    await until("the round ended", () => turnFacts(h).length >= 4 && !h.session.busy());
    expect(h.spawns).toBe(1);
    expect(continuations(h)).toEqual([]);
    expect(turnFacts(h)).toEqual([
      "agent_start",
      "agent_settled",
      "starting",
      "not-started:policy-changed",
    ]);
    expect(notes).toMatchObject([{ message: "not-started", detail: { error: "policy-changed" } }]);
    // The person's next prompt restarts Pi under the changed policy.
    expect(await h.send({ type: "prompt", message: "go on" })).toMatchObject({ ok: true });
    expect(h.spawns).toBe(2);
  });

  it("refuses a round whose policy changed while its admission waited on the writer", async () => {
    let instructions: string | undefined;
    let begins = 0;
    const h = await harness({
      scenario: { turns: [openPlanAfterReply] },
      policy: () =>
        instructions === undefined ? STANDARD_POLICY : { ...STANDARD_POLICY, instructions },
      writerHolds: {
        begin: async () => {
          // The round's hold: the change lands after its admission's earlier steps.
          if (++begins === 2) instructions = "Answer in German.";
        },
        end: async () => {},
      },
    });
    await continuing(h);
    await until("the round ended", () => turnFacts(h).length >= 4 && !h.session.busy());
    expect(begins).toBe(2);
    expect(h.spawns).toBe(1);
    expect(continuations(h)).toEqual([]);
    expect(turnFacts(h)).toEqual([
      "agent_start",
      "agent_settled",
      "starting",
      "not-started:policy-changed",
    ]);
  });

  it("retires an unacknowledged round Pi refused with an id-less reply: a held prompt runs and its settle continues", async () => {
    const h = await harness({
      scenario: {
        automaticStart: "uncorrelated-refusal",
        // The person's next prompt (Pi's third) progresses the plan, so its settle continues.
        turns: [
          openPlanAfterReply,
          {},
          { rawLines: planning("p2", ["completed", "in_progress", "pending"]) },
        ],
      },
      launch: { responseTimeoutMs: 1_000 },
    });
    await continuing(h);
    await until("round sent", () => continuations(h).length === 1);
    // Held on the round's offer until its acknowledgement times out, not until Pi exits.
    const reply = h.send({ type: "prompt", message: "do this next" });
    const answered = await Promise.race([reply, sleep(3_000).then(() => "held" as const)]);
    expect(answered).toMatchObject({ ok: true, command: "prompt" });
    // It ran as the prompt it was: the round never started.
    expect(stdin(h, "prompt").map((record) => record.message)).toContain("do this next");
    expect(stdin(h, "steer")).toEqual([]);
    await until("second round refused", () => turnFacts(h).length >= 8 && !h.session.busy());
    expect(continuations(h)).toHaveLength(2);
    expect(turnFacts(h)).toEqual([
      "agent_start",
      "agent_settled",
      "starting",
      "not-started:start-failed",
      "agent_start",
      "agent_settled",
      "starting",
      "not-started:start-failed",
    ]);
  });

  // With Pi's lines read in one chunk (as on a loaded host), the round has started and settled
  // before `startRound` reads the failure: the failure still does not end it.
  it.each([
    ["", false],
    [", its lines read in one chunk", true],
  ])(
    "runs a round Pi acknowledges after an id-less failure as the continuation, under the writer hold%s",
    async (_, burst) => {
      // Each writer end, with the number of settles the stream had published by then.
      const ends: number[] = [];
      let settles = () => 0;
      const h = await harness({
        scenario: {
          automaticStart: "uncorrelated-refusal-then-start",
          automaticStartBurst: burst,
          turns: [openPlanAfterReply, { text: "Done." }],
        },
        writerHolds: {
          begin: async () => {},
          end: async () => {
            ends.push(settles());
          },
        },
      });
      settles = () => turnFacts(h).filter((fact) => fact === "agent_settled").length;
      const records = turnRecords(h);
      await continuing(h);
      await until("round settled", () => records.length === 2 && quiet(h));
      await sleep(100);
      // The id-less failure did not end the round: its acknowledgement proved Pi took it.
      expect(turnFacts(h)).toEqual([
        "agent_start",
        "agent_settled",
        "starting",
        "agent_start",
        "agent_settled",
        "none",
      ]);
      expect(records.map((record) => record.continuation)).toEqual([0, 1]);
      // The writer stayed held from the round's admission through its settle.
      expect(ends).toEqual([1, 2]);
    },
  );

  it("holds a prompt sent in a round's start gap and joins it to the round as a steer", async () => {
    const h = await harness({ scenario: { automaticStartDelayMs: 600, turns: [openPlan] } });
    await continuing(h);
    await until("round sent", () => continuations(h).length === 1);
    const reply = h.send({ type: "prompt", message: "also add a title" });
    await sleep(200);
    // Held: nothing reached Pi before the round started.
    expect(stdin(h, "steer")).toEqual([]);
    expect(await reply).toMatchObject({ ok: true, command: "prompt" });
    expect(stdin(h, "steer").map((record) => record.message)).toEqual(["also add a title"]);
    expect(stdin(h, "prompt").map((record) => record.message)).not.toContain("also add a title");
  });

  it("ends the chain at once when the model has no auth, and frees the writer", async () => {
    const holds: string[] = [];
    const h = await harness({
      scenario: { automaticStart: "no-auth", turns: [openPlanAfterReply] },
      writerHolds: {
        begin: async () => {
          holds.push("begin");
        },
        end: async () => {
          holds.push("end");
        },
      },
    });
    const notes: unknown[] = [];
    h.activity.subscribe((event) => {
      if (event.kind === "note" && event.component === "plan-continuation") notes.push(event);
    });
    const started = Date.now();
    await continuing(h);
    await until("the start failed", () => notes.length === 1);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(notes[0]).toMatchObject({ message: "not-started", detail: { error: "no-auth" } });
    await until("writer freed", () => holds.join() === "begin,end,begin,end");
    // The error acknowledgement frees the writer; the round's command ends on Pi's reply after it.
    await until("round command ended", () => !h.session.busy());
    expect(continuations(h)).toHaveLength(1);
    expect(turnFacts(h)).toEqual([
      "agent_start",
      "agent_settled",
      "starting",
      "not-started:no-auth",
    ]);
  });

  it("runs a prompt held in the gap as a prompt when the round fails to start", async () => {
    const h = await harness({
      scenario: {
        automaticStart: "extension-error",
        automaticStartDelayMs: 600,
        turns: [openPlan],
      },
    });
    await continuing(h);
    await until("round sent", () => continuations(h).length === 1);
    const sent = Date.now();
    const reply = await h.send({ type: "prompt", message: "never mind, do this" });
    expect(reply).toMatchObject({ ok: true, command: "prompt" });
    // Held until the round's start failed, 600 ms after its acknowledgement.
    expect(Date.now() - sent).toBeGreaterThanOrEqual(400);
    // The person's prompt runs as itself.
    expect(
      stdin(h, "prompt")
        .map((record) => String(record.message))
        .at(-1),
    ).toBe("never mind, do this");
    expect(stdin(h, "steer")).toEqual([]);
    expect(continuations(h)).toHaveLength(1);
    expect(turnFacts(h).slice(0, 4)).toEqual([
      "agent_start",
      "agent_settled",
      "starting",
      "not-started:start-failed",
    ]);
  });

  it("ends an unresponsive Pi that never starts an accepted round, and runs a held prompt on a new one", async () => {
    const h = await harness({
      scenario: { automaticStart: "no-start", turns: [openPlan] },
      launch: { responseTimeoutMs: 1_500 },
    });
    await continuing(h);
    await until("round sent", () => continuations(h).length === 1);
    const reply = await h.send({ type: "prompt", message: "do this instead" });
    // The round's start timer ended Pi as an unanswered command does; the prompt ran on a new Pi.
    expect(reply).toMatchObject({ ok: true, command: "prompt" });
    expect(h.spawns).toBe(2);
    expect(
      h.records.some(
        (record) =>
          record.kind === "action" &&
          record.action.type === "ended" &&
          JSON.stringify(record.action).includes("did not start the automatic continuation"),
      ),
    ).toBe(true);
    // The child's `ended` ends the round for a client; no `not-started` repeats it.
    expect(turnFacts(h).slice(0, 4)).toEqual(["agent_start", "agent_settled", "starting", "ended"]);
    expect(turnFacts(h).filter((fact) => fact.startsWith("not-started"))).toEqual([]);
  });

  it.each(["stop", "abort"] as const)(
    "refuses a prompt held in a round's start gap when %s arrives",
    async (type) => {
      const h = await harness({ scenario: { automaticStartDelayMs: 600, turns: [openPlan] } });
      await continuing(h);
      await until("round sent", () => continuations(h).length === 1);
      const reply = h.send({ type: "prompt", message: "held then stopped" });
      await sleep(100);
      await h.send({ type });
      expect(await reply).toMatchObject({
        ok: false,
        failure: { kind: "diagnostic", diagnostic: { code: "KST_SEND_CANCELLED" } },
      });
      await sleep(800);
      const sent = [...stdin(h, "prompt"), ...stdin(h, "steer")].map((record) => record.message);
      expect(sent).not.toContain("held then stopped");
    },
  );

  it("joins a prompt that reaches a started round to it as a steer at once", async () => {
    const h = await harness({
      scenario: { turns: [openPlan, { text: "Working.", settleDelayMs: 800 }] },
    });
    await continuing(h);
    await until(
      "round running",
      () => continuations(h).length === 1 && h.state().connection === "running",
    );
    expect(await h.send({ type: "prompt", message: "and a title" })).toMatchObject({
      ok: true,
      command: "prompt",
    });
    expect(stdin(h, "steer").map((record) => record.message)).toEqual(["and a title"]);
    expect(stdin(h, "prompt").map((record) => record.message)).not.toContain("and a title");
  });

  it("decides per message whether it answered the question: a concurrent steer ends the chain", async () => {
    const asked = question();
    const h = await harness({ questions: asked.questions, scenario: progressing });
    const records = turnRecords(h);
    await continuing(h);
    await until(
      "continuation 1 running",
      () => continuations(h).length === 1 && h.state().connection === "running",
    );
    asked.state.open = true;
    // Two tabs at once: one answers the question, the other is the person steering the round.
    const replies = await Promise.all([
      h.send({ type: "steer", message: "the answer" }),
      h.send({ type: "steer", message: "also fix the footer" }),
    ]);
    expect(replies).toMatchObject([{ ok: true }, { ok: true }]);
    expect(stdin(h, "steer")).toHaveLength(1);
    await until("continuation 1 settled", () => records.length === 2 && quiet(h));
    await sleep(300);
    expect(continuations(h)).toHaveLength(1);
  });

  it("runs a held prompt before a send queued behind a round that failed to start", async () => {
    const h = await harness({
      scenario: {
        automaticStart: "extension-error",
        automaticStartDelayMs: 600,
        turns: [openPlan],
      },
    });
    await continuing(h);
    await until("round sent", () => continuations(h).length === 1);
    const held = h.send({ type: "prompt", message: "the held prompt" });
    await sleep(100);
    expect(await h.send({ type: "send", message: "the queued send" })).toMatchObject({
      ok: true,
      data: { queued: true },
    });
    expect(await held).toMatchObject({ ok: true, command: "prompt" });
    await until("both ran", () =>
      stdin(h, "prompt").some((record) => String(record.message).includes("the queued send")),
    );
    const order = stdin(h, "prompt")
      .map((record) => String(record.message))
      .filter(
        (message) => message.includes("the held prompt") || message.includes("the queued send"),
      );
    expect(order).toHaveLength(2);
    expect(order[0]).toContain("the held prompt");
  });

  it.each([
    ["a steer", { type: "steer", message: "use the blue one" }],
    [
      "a send joining the round",
      { type: "send", message: "use the blue one", whileRunning: "steer" },
    ],
  ] as const)(
    "keeps the chain when the person's answer to the agent's question is %s",
    async (_, answer) => {
      const asked = question();
      const h = await harness({ questions: asked.questions, scenario: progressing });
      await continuing(h);
      await until(
        "continuation 1 running",
        () => continuations(h).length === 1 && h.state().connection === "running",
      );
      // The round asks; the person's typed answer replies to it and reaches Pi as nothing.
      asked.state.open = true;
      expect(await h.send(answer)).toMatchObject({ ok: true });
      expect(stdin(h, "steer")).toEqual([]);
      await until("continuation 2", () => continuations(h).length === 2);
      expect(continuations(h)[1]!.details).toMatchObject({ kind: "plan", count: 2 });
    },
  );
});

// The sender of the message a turn began with (`turnSender`): the document and tab the turn's app
// requests run in. The set hands it in with each message command.
describe("HelmSession turn sender", () => {
  const X = appSenderOf("pbc1_x", "tab-x", {});
  const Y = appSenderOf("pbc1_y", "tab-y", { noApp: true });
  let sent = 0;
  /** `command` as the set passes it on: with the sender of its message. */
  const from = (
    h: Harness,
    sender: AppSenderV1,
    command: { readonly type: string; readonly message: string },
  ) =>
    h.session.command(
      {
        id: `sender-${String(++sent)}`,
        command: command as never,
        ...(command.type === "send"
          ? {}
          : { expectedContextToken: h.state().contextToken ?? undefined }),
      },
      sender,
    );
  const prompts = (h: Harness) =>
    h
      .log()
      .filter((entry) => entry.kind === "stdin" && entry.record?.type === "prompt")
      .map((entry) => String(entry.record!.message));
  const settled = (h: Harness) =>
    until("settled", () => h.state().connection === "idle" && !h.session.busy());

  it("is a prompt's sender until the turn settles; a steer or follow-up from another tab that joins the turn leaves it", async () => {
    const h = await harness({ scenario: { settleDelayMs: 300 } });
    expect(h.session.turnSender()).toBeUndefined();
    expect(await from(h, X, { type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    expect(h.session.turnSender()).toBe(X);
    for (const type of ["steer", "follow_up"]) {
      expect(await from(h, Y, { type, message: `joined by ${type}` })).toMatchObject({
        ok: true,
      });
      expect(h.session.turnSender()).toBe(X);
    }
    await until("settled", () => h.state().connection === "idle");
    expect(h.session.turnSender()).toBeUndefined();
  });

  it("reads the switch at each message that joins the turn: the sender's own document sets it either way, another's only turns it off", async () => {
    const h = await harness({ scenario: { settleDelayMs: 1_500 } });
    const own = (appUse?: false) =>
      appSenderOf("pbc1_x", "tab-x", appUse === undefined ? {} : { appUse });
    const other = (appUse?: false) =>
      appSenderOf("pbc1_y", "tab-y", { noApp: true, ...(appUse === undefined ? {} : { appUse }) });
    const off = { clientId: "pbc1_x", tabId: "tab-x", appUse: false };
    expect(await from(h, X, { type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    for (const [type, joining, turn] of [
      // Another document turns it off for the turn; the turn's document and tab stay.
      ["steer", other(false), off],
      // Nobody else's switch turns it back on.
      ["follow_up", other(), off],
      // The sender's own next message does, and turns it off again.
      ["steer", own(), X],
      ["follow_up", own(false), off],
      ["steer", own(false), off],
    ] as const) {
      expect(await from(h, joining, { type, message: `joined by ${type}` })).toMatchObject({
        ok: true,
      });
      expect(h.session.turnSender()).toEqual(turn);
    }
  });

  it.each(["steer", "follow_up"])(
    "is the sender of a %s that finds no turn: the first message of the turn Pi queues it for",
    async (type) => {
      // The queued message's turn must still run when the later messages join it.
      const h = await harness({ scenario: { settleDelayMs: 1_500 } });
      expect(await h.send({ type: "start" })).toMatchObject({ ok: true });
      expect(await from(h, Y, { type, message: "first" })).toMatchObject({ ok: true });
      expect(h.session.turnSender()).toBe(Y);
      // Later messages join that turn, also the prompt that starts it: its switch is read as a
      // joining message's is.
      expect(await from(h, X, { type: "steer", message: "second" })).toMatchObject({ ok: true });
      expect(h.session.turnSender()).toBe(Y);
      expect(
        await from(h, appSenderOf("pbc1_x", "tab-x", { appUse: false }), {
          type: "prompt",
          message: "go",
        }),
      ).toMatchObject({ ok: true });
      expect(h.session.turnSender()).toEqual({ ...Y, appUse: false });
    },
  );

  it("is a send's sender for the turn it runs as: at once, from the host queue, and from a queue a restart restored", async () => {
    const h = await harness({ scenario: { settleDelayMs: 300 } });
    // A restart read this entry back with the sender stored beside it.
    h.session.restoreHostQueue([{ message: "restored", sender: Y }] as never);
    expect(await from(h, X, { type: "send", message: "queued" })).toMatchObject({
      ok: true,
      data: { queued: true },
    });
    await until("the restored send's turn", () => prompts(h).length === 1);
    expect([prompts(h), h.session.turnSender()]).toEqual([["restored"], Y]);
    await until("the queued send's turn", () => prompts(h).length === 2);
    expect([prompts(h)[1], h.session.turnSender()]).toEqual(["queued", X]);
    await settled(h);
    expect(h.session.turnSender()).toBeUndefined();
    // With nothing queued a send runs at once as its sender's turn.
    expect(await from(h, Y, { type: "send", message: "direct" })).toMatchObject({
      ok: true,
      data: { queued: false },
    });
    expect(h.session.turnSender()).toBe(Y);
  });

  it("passes to the turn's automatic continuation rounds", async () => {
    const h = await harness({
      scenario: {
        turns: [
          { rawLines: planning("p1", ["completed", "in_progress"]), text: "Step 1 is done." },
          // No plan update: no progress, so the chain ends after this round.
          { text: "Still on it.", settleDelayMs: 300 },
        ],
      },
    });
    expect(await from(h, X, { type: "prompt", message: "build it" })).toMatchObject({ ok: true });
    await until("the continuation round", () => continuations(h).length === 1);
    expect(h.session.turnSender()).toBe(X);
    await settled(h);
    expect(h.session.turnSender()).toBeUndefined();
  });

  it.each([
    ["Continue on a stopped turn", { stopReason: "aborted", text: "partial" }],
    ["Retry on a failed turn", { stopReason: "error", errorMessage: "529 overloaded", text: "" }],
  ])(
    "passes to the re-run a person's %s starts, which carries no sender",
    async (_label, ended) => {
      const h = await harness({
        scenario: { turnEndRecord: true, turns: [ended, { text: "went on", settleDelayMs: 300 }] },
      });
      expect(await from(h, X, { type: "prompt", message: "build it" })).toMatchObject({ ok: true });
      await until("the ended turn", () => retryableReply(h.state()) !== null);
      expect(h.session.turnSender()).toBeUndefined();
      expect(await h.send({ type: "retry" })).toMatchObject({ ok: true, command: "retry" });
      expect(h.session.turnSender()).toBe(X);
      await settled(h);
      expect(h.session.turnSender()).toBeUndefined();
    },
  );
});

describe("HelmSession message attachments", () => {
  /** A PNG's signature and IHDR chunk: what the protocol checks and the block's size is read from. */
  const png = (width: number, height: number) => {
    const bytes = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
    bytes.writeUInt32BE(13, 8);
    bytes.write("IHDR", 12, "latin1");
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return { type: "image", mimeType: "image/png", data: bytes.toString("base64") } as const;
  };
  const VISION = { modelInputs: { "fake/fake-model": ["text", "image"] } };
  const notBlocked = { imagesBlocked: async () => false };
  const stdin = (h: Harness, type: string) =>
    h
      .log()
      .flatMap((entry) =>
        entry.kind === "stdin" && entry.record?.type === type ? [entry.record] : [],
      ) as { message: string; images?: unknown[] }[];
  const turns = (h: Harness) =>
    stdin(h, "prompt").filter((record) => !record.message.startsWith("/karst-page-record "));
  const refused = (reason: string) => ({
    ok: false,
    failure: {
      kind: "diagnostic",
      diagnostic: {
        code: "KST_HELM_ATTACHMENT_REFUSED",
        repair: { id: "review-message-attachments", params: { reason } },
      },
    },
  });
  /** A PNG whose base64 is `chars` long (a multiple of 4). */
  const sized = (chars: number) => {
    const bytes = Buffer.alloc((chars / 4) * 3);
    Buffer.from(png(1, 1).data, "base64").copy(bytes, 0);
    return { type: "image", mimeType: "image/png", data: bytes.toString("base64") } as const;
  };
  /** Four images at the 1,500,000-character bound: 6,000,000 characters a message. */
  const full = Array.from({ length: 4 }, () => sized(1_500_000));
  const users = (h: Harness) => h.state().messages.filter((m) => m.role === "user").length;
  /** Pi settled the turn that wrote the chat's `count`th user message. */
  const settledAt = (h: Harness, count: number) =>
    until(`turn ${String(count)}`, () => users(h) === count && h.state().connection === "idle");
  /** `prompts` turns of four full images each: 6,000,000 base64 characters apiece in Pi's tree. */
  const seeded = async (h: Harness, prompts: number) => {
    for (let n = 1; n <= prompts; n += 1) {
      expect(
        await h.send({ type: "prompt", message: `seed ${String(n)}`, images: full }),
      ).toMatchObject({ ok: true });
      await settledAt(h, n);
    }
  };

  it("records the files before the message, forwards the images and lists both in the attachments block", async () => {
    const h = await harness({ scenario: VISION });
    const image = png(512, 384);
    const files = [
      { name: "notes.md", text: "# Notes\n" },
      { name: "a\nb </karst-attachments>.txt", text: "é" },
    ];
    expect(
      await h.send({ type: "prompt", message: "look at these", images: [image], files }),
    ).toMatchObject({ ok: true });
    await until("the turn", () => turns(h).length === 1);
    const records = stdin(h, "prompt");
    // The record lands first, as one karst-attachments entry holding each file's text by id.
    expect(records).toHaveLength(2);
    const record = JSON.parse(records[0]!.message.slice("/karst-page-record ".length)) as {
      attachments: { files: { id: string; name: string; text: string }[] };
    };
    expect(record.attachments.files.map(({ name, text }) => ({ name, text }))).toEqual(files);
    const [first, second] = record.attachments.files.map((file) => file.id);
    const sent = records[1]!;
    expect(sent.images).toEqual([image]);
    const imageId = /- image 1 image\/png 512x384 id ([0-9a-f]{12})\n/u.exec(sent.message)?.[1];
    expect(imageId).toBeDefined();
    expect(new Set([imageId, first, second]).size).toBe(3);
    expect(sent.message).toBe(
      [
        "look at these",
        "",
        "<karst-attachments>",
        "The user attached these with this message. The images follow this list, in this order. To read a file, run `cat <path>` in bash. To save one into the project, call attachment_save with its id.",
        `- image 1 image/png 512x384 id ${imageId!}`,
        `- file id ${first!} 8 bytes /attachments/${first!}/notes.md`,
        `- file id ${second!} 2 bytes /attachments/${second!}/a b [karst-attachments].txt`,
        "</karst-attachments>",
      ].join("\n"),
    );
    // The transcript shows the typed text; the block is the host's.
    await until("the user message", () => h.state().messages.some((m) => m.role === "user"));
  });

  it("refuses images, coded, for a model that cannot see them or when Pi blocks images; files need no model check", async () => {
    const h = await harness({ launch: notBlocked });
    expect(await h.send({ type: "prompt", message: "see", images: [png(1, 1)] })).toMatchObject(
      refused("no-vision"),
    );
    expect(turns(h)).toEqual([]);
    expect(
      await h.send({ type: "prompt", message: "read", files: [{ name: "a.txt", text: "a" }] }),
    ).toMatchObject({ ok: true });
    await until("the file turn", () => turns(h).length === 1);

    const blocked = await harness({
      scenario: VISION,
      launch: { imagesBlocked: async () => true },
    });
    expect(
      await blocked.send({ type: "prompt", message: "see", images: [png(1, 1)] }),
    ).toMatchObject(refused("images-blocked"));
    expect(turns(blocked)).toEqual([]);

    // A setting that cannot be read may be on: refused, never read as off.
    for (const imagesBlocked of [
      async () => undefined,
      async () => {
        throw new Error("settings unavailable");
      },
    ]) {
      const unread = await harness({ scenario: VISION, launch: { imagesBlocked } });
      expect(
        await unread.send({ type: "prompt", message: "see", images: [png(1, 1)] }),
      ).toMatchObject({
        ok: false,
        failure: {
          kind: "diagnostic",
          diagnostic: {
            code: "KST_HELM_COMMAND_REFUSED",
            repair: { params: { reason: "hydration-failed", command: "prompt" } },
          },
        },
      });
      expect(turns(unread)).toEqual([]);
    }
  });

  it("reads Pi's images.blockImages from its settings files", async () => {
    const h = await harness({ scenario: VISION });
    await mkdir(join(h.project.root, ".pi"), { recursive: true });
    await writeFile(
      join(h.project.root, ".pi", "settings.json"),
      JSON.stringify({ images: { blockImages: true } }),
    );
    expect(await h.send({ type: "prompt", message: "see", images: [png(1, 1)] })).toMatchObject(
      refused("images-blocked"),
    );
    await writeFile(
      join(h.project.root, ".pi", "settings.json"),
      JSON.stringify({ images: { blockImages: false } }),
    );
    expect(await h.send({ type: "prompt", message: "see", images: [png(1, 1)] })).toMatchObject({
      ok: true,
    });
  });

  it("refuses attachments on arrival in an owned chat, on a slash command and while a chat question is open", async () => {
    const files = [{ name: "a.txt", text: "a" }];
    for (const owner of ["application", "program"] as const) {
      const owned = await harness({ owner, scenario: VISION, launch: notBlocked });
      expect(await owned.send({ type: "prompt", message: "read", files })).toMatchObject(
        refused("owned-conversation"),
      );
      expect(owned.spawns).toBe(0);
    }
    const open = { value: false };
    const questions = (() => ({
      open: () => (open.value ? [{ placement: "chat" }] : []),
      reply: () => false,
      abortConversation: () => undefined,
    })) as unknown as HelmSessionOptions["questions"];
    const h = await harness({ scenario: VISION, launch: notBlocked, questions });
    expect(
      await h.send({ type: "prompt", message: " /project-help", images: [png(1, 1)] }),
    ).toMatchObject(refused("slash-command"));
    expect(h.spawns).toBe(0);
    await h.send({ type: "start" });
    open.value = true;
    for (const type of ["prompt", "steer", "follow_up"] as const)
      expect(await h.send({ type, message: "here", files })).toMatchObject(
        refused("chat-question"),
      );
    expect(stdin(h, "prompt")).toEqual([]);
    expect(stdin(h, "steer")).toEqual([]);
  });

  it("refuses an attachments record that does not land, sending nothing", async () => {
    const h = await harness({
      scenario: { ...VISION, pageRecord: "no-ack" },
      // The record waits for its acknowledgement up to Pi's response timeout.
      launch: { ...notBlocked, responseTimeoutMs: 500 },
    });
    expect(
      await h.send({
        type: "prompt",
        message: "read",
        files: [{ name: "a.txt", text: "a" }],
      }),
    ).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_PAGE_CONTEXT_NOT_RECORDED",
          repair: { params: { component: "attachments-record", reason: "timeout" } },
        },
      },
    });
    expect(turns(h)).toEqual([]);
  });

  it("forwards a steer's and a follow-up's images, counting them toward the cap until Pi delivers them", async () => {
    const h = await harness({ scenario: VISION, launch: notBlocked });
    await h.send({ type: "start" });
    const four = [png(2, 2), png(2, 2), png(2, 2), png(2, 2)];
    // Pi queues them while idle here and never delivers: each stays pending.
    for (let message = 0; message < 20; message += 1)
      expect(
        await h.send({
          type: message % 2 === 0 ? "steer" : "follow_up",
          message: `look ${String(message)}`,
          images: four,
        }),
      ).toMatchObject({ ok: true });
    expect(stdin(h, "steer")[0]!.images).toEqual(four);
    expect(stdin(h, "steer")[0]!.message).toMatch(/^look 0\n\n<karst-attachments>\n/u);
    expect(await h.send({ type: "steer", message: "one more", images: [png(2, 2)] })).toMatchObject(
      refused("conversation-images"),
    );
    // Text alone is never counted.
    expect(await h.send({ type: "steer", message: "no image" })).toMatchObject({ ok: true });
    // Clearing the queue while Pi has no run drops what it held: Pi delivers only inside a run.
    expect(await h.send({ type: "clear_queue" })).toMatchObject({ ok: true });
    expect(await h.send({ type: "steer", message: "one more", images: [png(2, 2)] })).toMatchObject(
      { ok: true },
    );
  });

  it("counts the images Pi's tree holds: a chat past 80 images refuses more", async () => {
    const h = await harness({ scenario: VISION, launch: notBlocked });
    const four = [png(2, 2), png(2, 2), png(2, 2), png(2, 2)];
    for (let message = 0; message < 20; message += 1) {
      const reply = await h.send({
        type: "prompt",
        message: `look ${String(message)}`,
        images: four,
      });
      expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true });
      await settledAt(h, message + 1);
    }
    expect(
      await h.send({ type: "prompt", message: "one more", images: [png(2, 2)] }),
    ).toMatchObject(refused("conversation-images"));
    expect(await h.send({ type: "prompt", message: "text only" })).toMatchObject({ ok: true });
  }, 60_000);

  it("warns when the chat holds images and the selected model cannot see them", async () => {
    const h = await harness({ scenario: VISION, launch: notBlocked });
    await h.send({ type: "start" });
    expect(
      await h.send({ type: "set_model", provider: "other", modelId: "another" }),
    ).toMatchObject({ ok: true });
    const warnings = () =>
      h
        .state()
        .notices.filter(
          (notice) => notice.kind === "notify" && notice.message.includes("cannot see images"),
        );
    // No image in the chat yet: nothing to warn about.
    expect(warnings()).toEqual([]);
    expect(
      await h.send({ type: "set_model", provider: "fake", modelId: "fake-model" }),
    ).toMatchObject({ ok: true });
    expect(await h.send({ type: "prompt", message: "see", images: [png(1, 1)] })).toMatchObject({
      ok: true,
    });
    await until("the image in the transcript", () =>
      h.state().messages.some((m) => m.role === "user" && m.parts.some((p) => p.kind === "image")),
    );
    await until("idle", () => h.state().connection === "idle");
    expect(
      await h.send({ type: "set_model", provider: "other", modelId: "another" }),
    ).toMatchObject({ ok: true });
    expect(warnings()).toMatchObject([
      {
        level: "warning",
        message: "other/another cannot see images; it gets a placeholder instead.",
      },
    ]);
  });

  it("warns at a start that selects a model which cannot see the chat's images", async () => {
    let model = "fake/fake-model";
    const h = await harness({
      scenario: VISION,
      launch: {
        ...notBlocked,
        preferences: {
          read: async () => ({ harness: "pi", model, reasoning: "low" }),
          replace: async () => undefined,
        },
      },
    });
    const warnings = () =>
      h
        .state()
        .notices.filter(
          (notice) => notice.kind === "notify" && notice.message.includes("cannot see images"),
        );
    expect(await h.send({ type: "prompt", message: "see", images: [png(1, 1)] })).toMatchObject({
      ok: true,
    });
    await settledAt(h, 1);
    await h.send({ type: "stop" });
    await until("ended", () => h.state().connection === "ended");
    expect(warnings()).toEqual([]);
    model = "other/another";
    expect(await h.send({ type: "start" })).toMatchObject({ ok: true });
    expect(warnings()).toMatchObject([
      {
        level: "warning",
        message: "other/another cannot see images; it gets a placeholder instead.",
      },
    ]);
  });

  /** A chat question port whose question opens once `opens()` holds; its replies are recorded. */
  const questionOpening = (opens: () => boolean, replies: string[]) =>
    (() => ({
      open: () => (opens() ? [{ placement: "chat" }] : []),
      reply: async (_conversationId: string, text: string) => {
        replies.push(text);
        return true;
      },
      abortConversation: () => undefined,
    })) as unknown as HelmSessionOptions["questions"];

  it("refuses a steer's or a follow-up's files when a chat question opens while they are recorded, answering nothing", async () => {
    for (const type of ["steer", "follow_up"] as const) {
      const replies: string[] = [];
      let h: Harness | undefined;
      const recorded = () =>
        h !== undefined &&
        stdin(h, "prompt").some((record) => record.message.startsWith("/karst-page-record "));
      h = await harness({
        scenario: VISION,
        launch: notBlocked,
        questions: questionOpening(recorded, replies),
      });
      await h.send({ type: "start" });
      expect(
        await h.send({ type, message: "here", files: [{ name: "a.txt", text: "a" }] }),
      ).toMatchObject(refused("chat-question"));
      // Refused after the record reached Pi, before Pi or the question got the message.
      expect(recorded()).toBe(true);
      expect(replies).toEqual([]);
      expect(stdin(h, type)).toEqual([]);
    }
  });

  it("refuses a steer's images when a chat question opens during their image check", async () => {
    const replies: string[] = [];
    let trees: number | undefined;
    let h: Harness | undefined;
    const opened = () =>
      h !== undefined && trees !== undefined && stdin(h, "get_tree").length > trees;
    h = await harness({
      scenario: VISION,
      launch: notBlocked,
      questions: questionOpening(opened, replies),
    });
    await h.send({ type: "start" });
    trees = stdin(h, "get_tree").length;
    expect(await h.send({ type: "steer", message: "here", images: [png(1, 1)] })).toMatchObject(
      refused("chat-question"),
    );
    expect(stdin(h, "get_tree").length).toBeGreaterThan(trees);
    expect(replies).toEqual([]);
    expect(stdin(h, "steer")).toEqual([]);
  });

  it("counts a steer Pi is delivering through a clear_queue until its tree holds it; a chat holds 24 MiB of image base64", async () => {
    // The cap is 25,165,824 characters; three seeded turns hold 18,000,000.
    const h = await harness({
      scenario: { ...VISION, turns: [{}, {}, {}, { holdTurn: "steer" }] },
      launch: notBlocked,
    });
    await seeded(h, 3);
    expect(await h.send({ type: "prompt", message: "go" })).toMatchObject({ ok: true });
    await until("the held turn", () => users(h) === 4 && h.state().connection === "running");
    expect(await h.send({ type: "steer", message: "these", images: full })).toMatchObject({
      ok: true,
    });
    // Pi took the steer off its queue (a `queue_update` without it) and normalises its images; its
    // `message_start` and `message_end` come later, written while Pi answers the next `get_tree`
    // with the tree before them.
    await until("the delivery", () => h.state().queue.steering.length === 0);
    expect(users(h)).toBe(4);
    // A clear_queue in that window leaves it counted: Pi still writes it to the tree.
    expect(await h.send({ type: "clear_queue" })).toMatchObject({ ok: true });
    expect(
      await h.send({ type: "steer", message: "past the cap", images: [sized(1_200_000)] }),
    ).toMatchObject(refused("conversation-images"));
    await settledAt(h, 5);
    // In the tree now, and no longer pending: 24,000,000 held.
    expect(
      await h.send({ type: "steer", message: "under the cap", images: [sized(1_100_000)] }),
    ).toMatchObject({ ok: true });
    expect(
      await h.send({ type: "steer", message: "one more", images: [sized(100_000)] }),
    ).toMatchObject(refused("conversation-images"));
  }, 60_000);

  it("counts a steer a clear_queue removes during a run until that run settles", async () => {
    const h = await harness({
      scenario: { ...VISION, turns: [{}, {}, {}, { holdTurn: "abort" }] },
      launch: notBlocked,
    });
    await seeded(h, 3);
    expect(await h.send({ type: "prompt", message: "go" })).toMatchObject({ ok: true });
    await until("the held turn", () => users(h) === 4 && h.state().connection === "running");
    expect(await h.send({ type: "steer", message: "these", images: full })).toMatchObject({
      ok: true,
    });
    // During the run the clear may land while Pi delivers the steer: it stays counted.
    expect(await h.send({ type: "clear_queue" })).toMatchObject({ ok: true });
    await until("the cleared queue", () => h.state().queue.steering.length === 0);
    expect(
      await h.send({ type: "steer", message: "past the cap", images: [sized(1_200_000)] }),
    ).toMatchObject(refused("conversation-images"));
    // The run's settle with Pi's queue empty drops it.
    expect(await h.send({ type: "abort" })).toMatchObject({ ok: true });
    await until("the aborted settle", () => h.state().connection === "idle");
    expect(
      await h.send({ type: "prompt", message: "again", images: [sized(1_200_000)] }),
    ).toMatchObject({ ok: true });
  }, 60_000);

  it("keeps counting a steer an abort leaves in Pi's queue until an idle cancel clears it", async () => {
    const h = await harness({
      scenario: { ...VISION, turns: [{}, {}, {}, { holdTurn: "abort" }] },
      launch: notBlocked,
    });
    await seeded(h, 3);
    expect(await h.send({ type: "prompt", message: "go" })).toMatchObject({ ok: true });
    await until("the held turn", () => users(h) === 4 && h.state().connection === "running");
    expect(await h.send({ type: "steer", message: "these", images: full })).toMatchObject({
      ok: true,
    });
    expect(await h.send({ type: "abort" })).toMatchObject({ ok: true });
    await until(
      "the aborted settle",
      () => h.state().connection === "idle" && h.state().queue.steering.length === 1,
    );
    // 18,000,000 in the tree and 6,000,000 queued: the next prompt's image passes the cap.
    expect(
      await h.send({ type: "prompt", message: "again", images: [sized(1_200_000)] }),
    ).toMatchObject(refused("conversation-images"));
    // A cancel with Pi idle clears Pi's queue, and no run will deliver the steer: it leaves.
    expect(await h.send({ type: "cancel" })).toMatchObject({ ok: true });
    expect(h.state().queue.steering).toHaveLength(0);
    expect(
      await h.send({ type: "prompt", message: "again", images: [sized(1_200_000)] }),
    ).toMatchObject({ ok: true });
  }, 60_000);

  it("withdraws images Pi refused by its own reply, and keeps those whose reply names no command", async () => {
    const h = await harness({
      scenario: { ...VISION, refusePromptNumber: 3, idlessFailure: "steer" },
      launch: notBlocked,
    });
    await seeded(h, 2);
    // Pi refuses the start with the prompt's id: its images never count.
    expect(await h.send({ type: "prompt", message: "refused", images: full })).toMatchObject({
      ok: false,
      failure: { kind: "pi", command: "prompt" },
    });
    // Pi's id-less failure does not say Pi refused this steer: it stays counted.
    expect(await h.send({ type: "steer", message: "unknown", images: full })).toMatchObject({
      ok: false,
    });
    // 12,000,000 held, 6,000,000 pending, 6,000,000 sent: at the cap, not past it.
    expect(await h.send({ type: "prompt", message: "fits", images: full })).toMatchObject({
      ok: true,
    });
    await settledAt(h, 3);
    expect(
      await h.send({ type: "prompt", message: "past", images: [sized(1_200_000)] }),
    ).toMatchObject(refused("conversation-images"));
  }, 60_000);
});

describe("Karst key exhaustion", () => {
  // Each failure's text as Pi gives it, from pi-ai's own request code (`karst-key-errors.ts`).
  const errors = karstErrorMessages();

  it("reads exhaustion from a 403 or 402 key limit only, for both request formats", async () => {
    const all = await errors;
    for (const api of ["openai-completions", "anthropic-messages"] as const) {
      expect(
        [all[api]["402-no-source"], all[api]["403-other-source"]].map(karstKeyExhausted),
      ).toEqual([false, false]);
      expect(
        [all[api]["403"], all[api]["402"], all[api]["404"], all[api]["200"]].map(karstKeyExhausted),
      ).toEqual([true, true, false, false]);
      // OpenRouter's 402 for an output cap the key cannot afford: exhausted when it names fewer
      // than the floor's tokens or none; otherwise the request is re-run under a lower cap.
      expect(
        [all[api]["402-afford-low"], all[api]["402-afford-no-n"], all[api]["402-afford"]].map(
          karstKeyExhausted,
        ),
      ).toEqual([true, true, false]);
      expect(
        [
          all[api]["402-afford"],
          all[api]["402-afford-low"],
          all[api]["402-afford-no-n"],
          all[api]["402"],
          all[api]["402-no-source"],
        ].map(karstOutputCapRetry),
      ).toEqual([8_550, undefined, undefined, undefined, undefined]);
    }
  });

  /**
   * Keys whose switch answers `switches` in turn (then false), counting the calls and the switch
   * count each passed; the count is 7 until a switch, or `bump` (another conversation's switch).
   * With `gate`, each switch answers once it resolves.
   */
  function keys(switches: readonly boolean[], gate?: Promise<void>) {
    let calls = 0;
    let count = 7;
    const since: number[] = [];
    let aborted = false;
    const store: KarstKeys = {
      list: async () => [],
      add: async () => [],
      remove: async () => [],
      switches: () => count,
      switchFromActive: async (seen, signal) => {
        since.push(seen);
        const switched = switches[calls++] ?? false;
        await Promise.race([
          gate,
          new Promise((_resolve, reject) =>
            signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("aborted"));
            }),
          ),
        ]);
        if (switched) count += 1;
        return switched;
      },
    };
    return {
      karstKeys: () => store,
      calls: () => calls,
      aborted: () => aborted,
      since,
      bump: () => {
        count += 1;
      },
    };
  }
  function opened() {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { gate, open };
  }
  const failing = (errorMessage: string, provider = "karst") => ({
    provider,
    stopReason: "error",
    errorMessage,
    text: "",
  });
  const sentTypes = (h: Harness) =>
    h
      .log()
      .filter((entry) => entry.kind === "stdin")
      .map((entry) => entry.record!.type as string);
  const balanceEmpty = (h: Harness) =>
    h
      .state()
      .notices.filter(
        (notice) =>
          notice.kind === "command-refused" &&
          notice.diagnostic.code === "KST_HELM_SETTINGS_FAILED" &&
          (notice.diagnostic.repair?.params as { reason?: string } | undefined)?.reason ===
            "karst-balance-empty",
      );
  const switchPhases = (h: Harness) =>
    h.records.flatMap((record) =>
      record.kind === "action" && record.action.type === "karst-key-switch"
        ? [record.action.phase]
        : [],
    );
  const settles = (h: Harness) =>
    h.records.filter((record) => record.kind === "event" && record.event.type === "agent_settled")
      .length;

  it.each(["403", "402"] as const)(
    "a %s key limit on a karst request switches the key and re-runs the request once",
    async (status) => {
      const message = (await errors)["openai-completions"][status];
      const keyStore = keys([true]);
      const h = await harness({
        scenario: {
          turnEndRecord: true,
          turns: [failing(message), { text: "answered on the next key" }],
        },
        karstKeys: keyStore.karstKeys,
      });
      await h.send({ type: "prompt", message: "build it" });
      await until("the retried reply", () =>
        h
          .state()
          .messages.some((entry) => JSON.stringify(entry).includes("answered on the next key")),
      );
      expect(keyStore.calls()).toBe(1);
      // The switch count when the failure was seen, so another conversation's switch is not redone.
      expect(keyStore.since).toEqual([7]);
      expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(1);
      expect(sentTypes(h).filter((type) => type === "prompt")).toHaveLength(1);
      expect(balanceEmpty(h)).toEqual([]);
      // `switched` has open settings views read the keys again; the retry's start ends the hold.
      expect(switchPhases(h)).toEqual(["switching", "switched"]);
    },
  );

  it("passes the settled turn's sender to the re-run", async () => {
    const message = (await errors)["openai-completions"]["402"];
    const h = await harness({
      scenario: {
        turnEndRecord: true,
        turns: [failing(message), { text: "answered on the next key", settleDelayMs: 300 }],
      },
      karstKeys: keys([true]).karstKeys,
    });
    const sender = appSenderOf("pbc1_x", "tab-x", {});
    await h.session.command(
      {
        id: "from-x",
        command: { type: "prompt", message: "build it" },
        expectedContextToken: h.state().contextToken ?? undefined,
      },
      sender,
    );
    await until("the retried reply", () =>
      h
        .state()
        .messages.some((entry) => JSON.stringify(entry).includes("answered on the next key")),
    );
    expect(h.session.turnSender()).toBe(sender);
  });

  it.each([
    ["a 404 outside the guardrail", "404", "karst"],
    ["an error in a 200 stream", "200", "karst"],
    ["a 402 without a limit source", "402-no-source", "karst"],
    ["a 403 with another limit source", "403-other-source", "karst"],
    ["a key limit on another provider's request", "403", "openrouter"],
  ] as const)("%s does not switch the key", async (_label, status, provider) => {
    const message = (await errors)["anthropic-messages"][status];
    const keyStore = keys([true]);
    const h = await harness({
      scenario: { turns: [failing(message, provider)] },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until(
      "the failed turn's settle",
      () => settles(h) >= 1 && h.state().connection === "idle",
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(keyStore.calls()).toBe(0);
    expect(sentTypes(h)).not.toContain("karst_retry");
    expect(balanceEmpty(h)).toEqual([]);
  });

  it("a 402 for an affordable lower output cap re-runs the request once on the same key", async () => {
    const message = (await errors)["anthropic-messages"]["402-afford"];
    const keyStore = keys([true]);
    const h = await harness({
      scenario: {
        turnEndRecord: true,
        turns: [failing(message), { text: "answered under the lower cap" }],
      },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the retried reply", () =>
      h
        .state()
        .messages.some((entry) => JSON.stringify(entry).includes("answered under the lower cap")),
    );
    expect(keyStore.calls()).toBe(0);
    expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(1);
    expect(sentTypes(h).filter((type) => type === "prompt")).toHaveLength(1);
    expect(balanceEmpty(h)).toEqual([]);
    // The turn holds as running until the re-run starts; no key changed.
    expect(switchPhases(h)).toEqual(["switching"]);
  });

  it("a second unaffordable 402 on the re-run ends the turn with karst-balance-empty", async () => {
    const message = (await errors)["openai-completions"]["402-afford"];
    const keyStore = keys([true]);
    const h = await harness({
      scenario: { turns: [failing(message), failing(message)] },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("karst-balance-empty", () => balanceEmpty(h).length === 1);
    await until("idle", () => h.state().connection === "idle");
    expect(keyStore.calls()).toBe(0);
    expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(1);
  });

  // A reply that called a tool: the run's next request follows it, as Pi runs one after a tool.
  const toolUse = {
    role: "assistant",
    content: [{ type: "text", text: "reading" }],
    api: "anthropic-messages",
    provider: "karst",
    model: "anthropic/claude-sonnet-5.5",
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 3,
  };
  const toolUseLines = [
    { type: "message_start", message: { ...toolUse, content: [] } },
    { type: "message_end", message: toolUse },
    { type: "turn_end" },
    { type: "turn_start" },
  ].map((line) => JSON.stringify(line));

  it("a re-run that succeeded leaves a later refusal in the run its own re-run", async () => {
    const message = (await errors)["anthropic-messages"]["402-afford"];
    const keyStore = keys([true]);
    const h = await harness({
      scenario: {
        turnEndRecord: true,
        turns: [
          failing(message),
          { ...failing(message), rawLines: toolUseLines },
          { text: "the final reply" },
        ],
      },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the final reply", () =>
      h.state().messages.some((entry) => JSON.stringify(entry).includes("the final reply")),
    );
    expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(2);
    expect(keyStore.calls()).toBe(0);
    expect(balanceEmpty(h)).toEqual([]);
  });

  it.each([
    ["an exhausted key, then an unaffordable cap on the next key", "403", "402-afford"],
    ["an unaffordable cap, then an exhausted key", "402-afford", "403"],
  ] as const)("%s re-runs the request once for each", async (_label, first, second) => {
    const all = (await errors)["openai-completions"];
    const keyStore = keys([true]);
    const h = await harness({
      scenario: {
        turnEndRecord: true,
        turns: [failing(all[first]), failing(all[second]), { text: "the final reply" }],
      },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the final reply", () =>
      h.state().messages.some((entry) => JSON.stringify(entry).includes("the final reply")),
    );
    expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(2);
    expect(keyStore.calls()).toBe(1);
    expect(balanceEmpty(h)).toEqual([]);
  });

  it("an error Pi retries inside the re-run keeps its kind retried", async () => {
    const message = (await errors)["anthropic-messages"]["402-afford"];
    const keyStore = keys([true]);
    const h = await harness({
      scenario: {
        // The re-run fails once with an overload Pi retries, then is refused again.
        turns: [failing(message), { ...failing(message), autoRetries: 1 }, { text: "unused" }],
      },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("karst-balance-empty", () => balanceEmpty(h).length === 1);
    await until("idle", () => h.state().connection === "idle");
    expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(1);
  });

  it("a switch, a cap, then a second exhaustion ends the turn with karst-balance-empty", async () => {
    const all = (await errors)["openai-completions"];
    const keyStore = keys([true, true]);
    const h = await harness({
      scenario: {
        turns: [failing(all["403"]), failing(all["402-afford"]), failing(all["403"])],
      },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("karst-balance-empty", () => balanceEmpty(h).length === 1);
    await until("idle", () => h.state().connection === "idle");
    expect(keyStore.calls()).toBe(1);
    expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(2);
  });

  it.each(["402-afford-low", "402-afford-no-n"] as const)(
    "a %s 402 counts as an exhausted key and switches it",
    async (status) => {
      const message = (await errors)["anthropic-messages"][status];
      const keyStore = keys([true]);
      const h = await harness({
        scenario: {
          turnEndRecord: true,
          turns: [failing(message), { text: "answered on the next key" }],
        },
        karstKeys: keyStore.karstKeys,
      });
      await h.send({ type: "prompt", message: "build it" });
      await until("the retried reply", () =>
        h
          .state()
          .messages.some((entry) => JSON.stringify(entry).includes("answered on the next key")),
      );
      expect(keyStore.calls()).toBe(1);
      expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(1);
      expect(switchPhases(h)).toEqual(["switching", "switched"]);
    },
  );

  it("a second exhaustion in the turn ends it with karst-balance-empty", async () => {
    const message = (await errors)["anthropic-messages"]["403"];
    const keyStore = keys([true, true]);
    const h = await harness({
      scenario: { turns: [failing(message), failing(message)] },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("karst-balance-empty", () => balanceEmpty(h).length === 1);
    expect(keyStore.calls()).toBe(1);
    expect(sentTypes(h).filter((type) => type === "karst_retry")).toHaveLength(1);
  });

  it("a refused karst_retry ends the turn with karst-retry-failed", async () => {
    const message = (await errors)["openai-completions"]["403"];
    const keyStore = keys([true]);
    const h = await harness({
      scenario: { turnEndRecord: true, refuseKarstRetry: true, turns: [failing(message)] },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    const retryFailed = () =>
      h
        .state()
        .notices.filter(
          (notice) =>
            notice.kind === "command-refused" &&
            (notice.diagnostic.repair?.params as { reason?: string } | undefined)?.reason ===
              "karst-retry-failed",
        );
    await until("karst-retry-failed", () => retryFailed().length === 1);
    expect(retryFailed()[0]).toMatchObject({
      diagnostic: { code: "KST_HELM_SETTINGS_FAILED" },
    });
    expect(balanceEmpty(h)).toEqual([]);
  });

  it("with no other key with balance, the turn ends with karst-balance-empty at once", async () => {
    const message = (await errors)["openai-completions"]["403"];
    const keyStore = keys([false]);
    const h = await harness({
      scenario: { turns: [failing(message)] },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("karst-balance-empty", () => balanceEmpty(h).length === 1);
    expect(keyStore.calls()).toBe(1);
    expect(sentTypes(h)).not.toContain("karst_retry");
  });

  it("keeps the switch count from the request's start, so a switch made meanwhile is not redone", async () => {
    const message = (await errors)["openai-completions"]["403"];
    const keyStore = keys([true]);
    const h = await harness({
      scenario: {
        turns: [{ ...failing(message), dialog: "confirm" }, { text: "answered on the next key" }],
      },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the request in flight", () => h.state().pendingUi.length === 1);
    // Another conversation's request ran out and switched the key while this one ran.
    keyStore.bump();
    await h.send({ type: "extension_ui_response", id: "dlg-1", confirmed: true });
    await until("the retried reply", () =>
      h
        .state()
        .messages.some((entry) => JSON.stringify(entry).includes("answered on the next key")),
    );
    expect(keyStore.since).toEqual([7]);
  });

  it("while the key switches the turn shows running, and a queued send runs after the retry", async () => {
    const message = (await errors)["openai-completions"]["403"];
    const { gate, open } = opened();
    const keyStore = keys([true], gate);
    const h = await harness({
      scenario: {
        turnEndRecord: true,
        turns: [failing(message), { text: "answered on the next key" }, { text: "then this" }],
      },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the switch", () => keyStore.calls() === 1 && settles(h) === 1);
    expect(h.state().connection).toBe("running");
    expect(retryableReply(h.state())).toBeNull();
    expect(await h.send({ type: "send", message: "the queued send" })).toMatchObject({
      ok: true,
      data: { queued: true },
    });
    open();
    await until("the queued send's reply", () =>
      h.state().messages.some((entry) => JSON.stringify(entry).includes("then this")),
    );
    expect(sentTypes(h).filter((type) => type === "prompt" || type === "karst_retry")).toEqual([
      "prompt",
      "karst_retry",
      "prompt",
    ]);
  });

  it("a send the composer would steer while the key switches waits, then runs after the re-run", async () => {
    const message = (await errors)["openai-completions"]["403"];
    const { gate, open } = opened();
    const keyStore = keys([true], gate);
    const h = await harness({
      scenario: {
        turnEndRecord: true,
        turns: [failing(message), { text: "answered on the next key" }, { text: "and this ran" }],
      },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the switch", () => keyStore.calls() === 1 && settles(h) === 1);
    // An idle Pi would only enqueue a steer, which no run then takes.
    expect(
      await h.send({ type: "send", message: "and this", whileRunning: "steer" }),
    ).toMatchObject({ ok: true, data: { queued: true } });
    open();
    await until("the send's reply", () =>
      h.state().messages.some((entry) => JSON.stringify(entry).includes("and this ran")),
    );
    expect(sentTypes(h)).not.toContain("steer");
    expect(sentTypes(h)).not.toContain("follow_up");
    expect(sentTypes(h).filter((type) => type === "prompt" || type === "karst_retry")).toEqual([
      "prompt",
      "karst_retry",
      "prompt",
    ]);
    await until("idle", () => h.state().connection === "idle");
  });

  it("an abort during the switch ends it at once and drops the re-run without a notice", async () => {
    const message = (await errors)["openai-completions"]["403"];
    const { gate, open } = opened();
    const keyStore = keys([true], gate);
    const h = await harness({
      scenario: { turnEndRecord: true, turns: [failing(message), { text: "unused" }] },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the switch", () => keyStore.calls() === 1 && settles(h) === 1);
    expect(h.state().connection).toBe("running");
    await h.send({ type: "abort" });
    await until("the switch's end", () => h.state().connection === "idle");
    expect(keyStore.aborted()).toBe(true);
    open();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sentTypes(h)).not.toContain("karst_retry");
    expect(h.state().notices.filter((notice) => notice.kind === "command-refused")).toEqual([]);
  });

  it("a switch that leaves no retry ends the running state", async () => {
    const message = (await errors)["openai-completions"]["403"];
    const keyStore = keys([false]);
    const h = await harness({
      scenario: { turns: [failing(message)] },
      karstKeys: keyStore.karstKeys,
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("karst-balance-empty", () => balanceEmpty(h).length === 1);
    await until("idle", () => h.state().connection === "idle");
    expect(retryableReply(h.state())).not.toBeNull();
    expect(switchPhases(h)).toEqual(["switching", "ended"]);
  });
});

describe("a person's Retry", () => {
  const sent = (h: Harness) =>
    h
      .log()
      .filter((entry) => entry.kind === "stdin")
      .map((entry) => entry.record as { readonly type: string; readonly by?: string });
  const failedTurn = { stopReason: "error", errorMessage: "529 overloaded", text: "" };

  it("re-runs the failed request in the same turn, with no new user message", async () => {
    const h = await harness({
      scenario: { turnEndRecord: true, turns: [failedTurn, { text: "answered on retry" }] },
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the failed turn", () => retryableReply(h.state()) !== null);
    expect(await h.send({ type: "retry" })).toMatchObject({ ok: true, command: "retry" });
    await until("the re-run's reply", () =>
      h.state().messages.some((entry) => JSON.stringify(entry).includes("answered on retry")),
    );
    await until("idle", () => h.state().connection === "idle");
    expect(sent(h).filter((record) => record.type === "karst_retry")).toEqual([
      expect.objectContaining({ by: "person" }),
    ]);
    expect(h.state().messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(
      h
        .state()
        .messages.filter(
          (message) => message.role === "custom" && message.customType === "karst-retry",
        ),
    ).toHaveLength(1);
    expect(retryableReply(h.state())).toBeNull();
  });

  it("continues a stopped turn the same way: no new user message, the re-run's reply after the record", async () => {
    const h = await harness({
      scenario: {
        turnEndRecord: true,
        turns: [{ stopReason: "aborted", text: "partial" }, { text: "went on" }],
      },
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the stopped turn", () => retryableReply(h.state()) !== null);
    expect(await h.send({ type: "retry" })).toMatchObject({ ok: true, command: "retry" });
    await until("the re-run's reply", () =>
      h.state().messages.some((entry) => JSON.stringify(entry).includes("went on")),
    );
    await until("idle", () => h.state().connection === "idle");
    expect(h.state().messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(retryableReply(h.state())).toBeNull();
  });

  it("refuses while a turn runs and when the last turn neither failed nor stopped, sending Pi nothing", async () => {
    const h = await harness({
      scenario: { turns: [{ text: "done", holdTurn: "abort" }, { text: "unused" }] },
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("running", () => h.state().connection === "running");
    expect(await h.send({ type: "retry" })).toMatchObject({
      ok: false,
      failure: {
        diagnostic: {
          code: "KST_HELM_COMMAND_REFUSED",
          repair: { params: { reason: "transition-busy", command: "retry" } },
        },
      },
    });
    await h.send({ type: "abort" });
    await until("idle", () => h.state().connection === "idle");
    expect(await h.send({ type: "retry" })).toMatchObject({
      ok: false,
      failure: {
        diagnostic: { repair: { params: { reason: "context-stale", command: "retry" } } },
      },
    });
    expect(sent(h).map((record) => record.type)).not.toContain("karst_retry");
  });

  it("Pi's refusal comes back as the command's, and the conversation stays free", async () => {
    const h = await harness({
      scenario: { refuseKarstRetry: true, turns: [failedTurn, { text: "then this" }] },
    });
    await h.send({ type: "prompt", message: "build it" });
    await until("the failed turn", () => retryableReply(h.state()) !== null);
    const refused = await h.send({ type: "retry" });
    expect(refused).toMatchObject({
      ok: false,
      failure: { diagnostic: { repair: { params: { reason: "context-stale" } } } },
    });
    expect(JSON.stringify(refused)).toContain("No failed request to retry");
    expect(h.state().connection).toBe("idle");
    expect(await h.send({ type: "prompt", message: "go on" })).toMatchObject({ ok: true });
    await until("the next reply", () =>
      h.state().messages.some((entry) => JSON.stringify(entry).includes("then this")),
    );
  });
});
