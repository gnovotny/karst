// Application and program chats in the conversation set: the host queue, the app chat kind, its
// route, grant, writer holds and created programs, the commands it refuses, and the program conversation kind, its queue and
// writer holds. Real fake-Pi children; the grant, writer and program ports are fakes.
import { withOpenQuestions } from "./helpers/open-questions";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";

import { createProjectActivityBus } from "../src/activity.js";
import type { AppRequestResultV1, AppRequestV1 } from "@karst/authoring-surface/app-tools-contract";
import { APP_UNKNOWN_OBSERVATION_TOKEN } from "@karst/chat/protocol";
import {
  HelmSessionSet,
  type HelmAttachmentPort,
  type HelmClassifierOptions,
  type HelmProgramConversations,
  type HelmSession,
  type HelmSessionOptions,
} from "../src/helm-session.js";
import { FIXTURE_INSTRUCTION_SET, TWO_HELM_INSTRUCTION_SETS } from "./fixtures/instruction-sets.js";
import { HelmProgramRecordMissingError } from "../src/helm-program-record-missing.js";
import { collectionFieldsFormV1 } from "@karst/classifier/collection-questions";
import { inputQuestion } from "@karst/classifier/forms";
import {
  classifierDraftOnlyPort,
  createClassifierDraftOnlyModes,
  type ClassifierDraftOnlyModes,
} from "@karst/classifier/draft-only";
import { ROUTE_SETTINGS_FILE } from "@karst/classifier/route-settings";
import { classifierStoresAt, piAgentDirectoryPaths } from "../src/classifier-stores.js";
import { savePiApiKey } from "./helpers/classifier-test-stores.js";
import {
  PROGRAM_GENERATION_CANNOT_ASK,
  type ClassifierTurnInput,
  type ClassifierTurnOutcome,
} from "@karst/classifier/turn";
import {
  ConversationIndex,
  listStoredConversations,
  readConversationIndex,
} from "../src/conversation-store.js";
import { createAgentAttachmentRegistry } from "../src/attachment.js";
import { DocumentCarrierTable } from "../src/gateway/carriers.js";
import { programRunPorts } from "./helpers/program-run-ports.js";
import { registryAttachmentPort } from "./helpers/registry-attachment-port.js";
import type { ProjectAgentAttachmentGrant } from "../src/control-protocol.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { openProviderSessionClaims } from "../src/provider-session-claims.js";
import { openHelmRunMarkers } from "../src/helm-run-marker.js";
import type { LocatedProjectRoot } from "../src/project-root.js";
import { openConversationTab, type ConversationTab } from "./helpers/conversation-tab.js";
import { resolveResultType } from "@karst/nf-transform";
import {
  createProgramGeneration,
  helmProgramRunPorts,
  type ProgramChildRequestV1,
  type ProgramGeneration,
  type ProgramGenerationPorts,
} from "../src/program-generation.js";
import { PROGRAM_CHILD_MEMBERS, crossingProgramChild } from "./helpers/program-child.js";
import {
  FsProgramGenerationStore,
  ProgramGenerationStoreError,
} from "../src/program-generation-store.js";
import type { ProgramIds } from "../src/program-ids.js";
import { conversationQuestionAsk, createProgramQuestions } from "../src/program-questions.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { permissiveCreateCheckForTest } from "./permissive-ids.js";
import {
  H3,
  ORDERS_USE,
  RUNNING_VERSION,
  exact,
  pagePort,
  pageSnapshot,
} from "./helpers/page-context.js";

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi-rpc.mjs", import.meta.url));
const HEAD = { sessionId: "head", walEpoch: "epoch", seq: 1, projectId: "project" };
const CLIENT_A = "pbc1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const CLIENT_B = "pbc1_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

type Outcome =
  | ClassifierTurnOutcome
  | ((input: ClassifierTurnInput) => Promise<ClassifierTurnOutcome>);
const DONE: ClassifierTurnOutcome = {
  summary: "Saved a RecordList",
  trace: {},
  next: { kind: "done" },
};

/** A controller turn held until `release`. */
function heldOutcome(outcome: ClassifierTurnOutcome) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    run: async () => {
      await held;
      return outcome;
    },
  };
}

async function appHarness(
  options: {
    readonly scenario?: Record<string, unknown>;
    readonly outcomes?: Outcome[];
    readonly key?: boolean;
    readonly root?: string;
    /** The project's instruction set (`agent.instructionSet`); `default` unless named. */
    readonly projectDefault?: readonly string[];
    /** A model of the runner's claimed runs (`programRunPorts`). */
    readonly programRun?: (programId: string) => string | null;
    /** The model's cancel, as Stop in a program conversation reaches it. */
    readonly programRunCancel?: (programId: string) => Promise<void>;
    /** In place of the model: the ports onto a real runner (`helmProgramRunPorts`). */
    readonly programRuns?: Pick<HelmSessionOptions, "programRunCancel" | "programTurns">;
    /** Awaited before launch `n` (1-based) reads its preferences, so a test can act while Pi starts. */
    readonly launchGate?: (launch: number) => Promise<void> | undefined;
    /** Awaited inside each writer hold's begin. */
    readonly beginGate?: () => Promise<void> | undefined;
    readonly createdPrograms?: (conversationId: string) => Promise<readonly string[]>;
    readonly programEnded?: (
      programId: string,
    ) => Promise<"discarded" | "released" | "restart" | null>;
    /** `agent.programChatProjectSource`: program chat turns hold the writer. */
    readonly programProjectSource?: boolean;
    /** A program that exists but whose record cannot be read. */
    readonly unreadable?: string;
    /** The host's page-context port: sends may carry page context. */
    readonly pageContext?: HelmSessionOptions["pageContext"];
    /** The gateway's feed clients: a subscribed one is a counted page. */
    readonly feedClients?: HelmSessionOptions["feedClients"];
    /** The question registry a typed message answers. */
    readonly questions?: HelmSessionOptions["questions"];
    /** The person's confirmation path. */
    readonly confirmOperation?: HelmSessionOptions["confirmOperation"];
    /** The streamed calls' preview questions `answer_preview` answers. */
    readonly previewQuestions?: HelmSessionOptions["previewQuestions"];
    /** The draft-only modes the service holds for handoff turns. */
    readonly draftOnly?: ClassifierDraftOnlyModes;
    /** Called with each binding before its grant; a throw refuses the attach. */
    readonly attachGate?: (
      binding: Parameters<HelmAttachmentPort["attachConversation"]>[0],
    ) => void;
    /** Called before each run-marker `markActive`, with the markers it writes to. */
    readonly onMarkActive?: (
      sessionId: string,
      markers: ReturnType<typeof openHelmRunMarkers>,
    ) => void;
  } = {},
) {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), "karst-helm-app-")));
  const karstDirectory = join(root, ".karst");
  for (const directory of ["sockets", "state", "tmp"])
    await mkdir(join(karstDirectory, directory), { recursive: true });
  const project: LocatedProjectRoot = {
    root,
    karstDirectory,
    configurationPath: join(root, "karst.json"),
    socketsDirectory: join(karstDirectory, "sockets"),
    controlSocketPath: join(karstDirectory, "sockets", "control.sock"),
  };
  const registry = createAgentAttachmentRegistry(join(project.socketsDirectory, "agent.sock"));
  const claims = await openProviderSessionClaims(karstDirectory);
  const openedMarkers = openHelmRunMarkers(karstDirectory);
  const runMarkers =
    options.onMarkActive === undefined
      ? openedMarkers
      : Object.freeze({
          ...openedMarkers,
          markActive(sessionId: string) {
            options.onMarkActive!(sessionId, openedMarkers);
            openedMarkers.markActive(sessionId);
          },
        });
  const links = new Map<string, { sessionId: string; path?: string }>();
  const programs: HelmProgramConversations = {
    async conversation(programId) {
      if (programId === options.unreadable)
        throw new Error("the generation record does not decode");
      if (programId !== "orders") throw new HelmProgramRecordMissingError(programId);
      return links.get(programId) ?? null;
    },
    ...(options.unreadable === undefined
      ? {}
      : {
          exists: async (programId: string) =>
            programId === "orders" || programId === options.unreadable,
        }),
    async link(programId, conversation) {
      links.set(programId, conversation);
    },
  };
  /** Every application grant minted: the conversation and the instructions its prompt carries. */
  const appGrants: { conversationId: string; instructions: string | undefined }[] = [];
  const attachment: HelmAttachmentPort = {
    async attachConversation(binding) {
      options.attachGate?.(binding);
      if (binding.boundProgram !== undefined) {
        const grant = registry.attach(HEAD);
        return {
          ...grant,
          prompt: "PROGRAM PROMPT",
          manifest: {
            tools: [
              { name: "source_edit", description: "Edit source.", inputSchema: { type: "object" } },
            ],
          },
        } as unknown as ProjectAgentAttachmentGrant;
      }
      if (binding.owner === "helm") {
        return {
          ...registry.attach(HEAD),
          prompt: "DEVELOPMENT PROMPT",
          manifest: {
            tools: [
              {
                name: "apply_patch",
                description: "Patch source.",
                inputSchema: { type: "object" },
              },
            ],
          },
        } as unknown as ProjectAgentAttachmentGrant;
      }
      const {
        conversationId,
        policy: { instructions },
      } = binding;
      appGrants.push({ conversationId, instructions });
      return {
        ...registry.attach(HEAD),
        prompt: `APPLICATION PROMPT${instructions === undefined ? "" : `\n## Application instructions\n${instructions}`}`,
        manifest: {
          tools: [
            { name: "apply_patch", description: "Patch source.", inputSchema: { type: "object" } },
            { name: "await_program", description: "Ask.", inputSchema: { type: "object" } },
          ],
        },
      } as unknown as ProjectAgentAttachmentGrant;
    },
    ...registryAttachmentPort(registry),
  };
  /** Writer holds as the runtime sees them: begin and end per conversation turn or run. */
  const turns: string[] = [];
  const created = new Map<string, string[]>();
  const programListeners = new Set<() => void>();
  const log = join(root, "pi.log");
  const launches: string[][] = [];
  // Each launch's system prompt, read from its launch file while the launch directory exists.
  const prompts: string[] = [];
  const spawned: ChildProcess[] = [];
  const indexAtSpawn: string[][] = [];
  const classifierStores = classifierStoresAt(
    { path: join(karstDirectory, "state", "classifier.json") },
    piAgentDirectoryPaths(join(root, "agent")),
  );
  if (options.key === true) await savePiApiKey(root, "classifier-test-key");
  const outcomes = [...(options.outcomes ?? [])];
  const classifierInputs: ClassifierTurnInput[] = [];
  let starts = 0;
  const classifier: HelmClassifierOptions = {
    controller: {
      async run(input) {
        classifierInputs.push(input);
        const next = outcomes.shift();
        if (next === undefined) throw new Error("no scripted outcome left");
        return typeof next === "function" ? next(input) : next;
      },
    },
    mintTurnId: (() => {
      let next = 0;
      return () => `classifier_${String(++next)}`;
    })(),
    ...(options.draftOnly === undefined
      ? {}
      : { draftOnly: classifierDraftOnlyPort(options.draftOnly) }),
  };
  const conversations = await ConversationIndex.open(karstDirectory);
  const activity = createProjectActivityBus();
  /** The gateway's carrier record, which the set reads. */
  const carriers = new DocumentCarrierTable();
  const set = new HelmSessionSet({
    project,
    projectFs: nodeProjectRootFileSystem,
    activity,
    carriers,
    attachment,
    claims,
    programs,
    programLinks: () =>
      [...links].map(([programId, conversation]) => ({ programId, ...conversation })),
    conversations,
    instructionSets:
      options.projectDefault === undefined
        ? TWO_HELM_INSTRUCTION_SETS
        : { ...TWO_HELM_INSTRUCTION_SETS, projectDefault: options.projectDefault },
    runMarkers,
    classifier,
    ...(options.programRuns ??
      (options.programRun === undefined
        ? {}
        : (() => {
            const ports = programRunPorts(options.programRun!, options.programRunCancel);
            return { programRunCancel: ports.programRunCancel, programTurns: ports.programTurns };
          })())),
    ...(options.programEnded === undefined ? {} : { programEnded: options.programEnded }),
    ...(options.programProjectSource === undefined
      ? {}
      : { programProjectSource: options.programProjectSource }),
    ...(options.pageContext === undefined ? {} : { pageContext: options.pageContext }),
    ...(options.feedClients === undefined ? {} : { feedClients: options.feedClients }),
    ...(options.questions === undefined ? {} : { questions: options.questions }),
    ...(options.confirmOperation === undefined
      ? {}
      : { confirmOperation: options.confirmOperation }),
    ...(options.previewQuestions === undefined
      ? {}
      : { previewQuestions: options.previewQuestions }),
    writerHolds: {
      async begin(conversationId) {
        turns.push(`begin ${conversationId}`);
        await options.beginGate?.();
      },
      async end(conversationId) {
        turns.push(`end ${conversationId}`);
      },
    },
    createdPrograms:
      options.createdPrograms ?? (async (conversationId) => created.get(conversationId) ?? []),
    observeCreatedPrograms: (listener) => {
      programListeners.add(listener);
      return () => {
        programListeners.delete(listener);
      };
    },
    launch: {
      classifierStores: () => classifierStores,
      preferences: {
        read: async () => {
          await options.launchGate?.(++starts);
          return { harness: "pi", model: "fake/fake-model", reasoning: "low" };
        },
        replace: async () => undefined,
      },
      ambientEnv: { PATH: process.env.PATH, HOME: root },
      spawn: (command, env) => {
        launches.push([...command.argv]);
        prompts.push(
          readFileSync(command.argv[command.argv.indexOf("--system-prompt") + 1]!, "utf8"),
        );
        indexAtSpawn.push(conversations.rows().map((row) => row.id));
        const child = spawn(process.execPath, [FAKE_PI, ...command.argv], {
          cwd: command.cwd,
          env: {
            ...env,
            PI_FAKE_LOG: log,
            PI_FAKE_SCENARIO: JSON.stringify({
              initialThinkingLevel: "off",
              availableThinkingLevels: ["off", "low"],
              settleDelayMs: 0,
              ...options.scenario,
            }),
          },
          stdio: ["pipe", "pipe", "pipe"],
        });
        spawned.push(child);
        return child;
      },
      piExtensionPath: () => "/opt/karst/pi-mcp-extension.js",
      stopGraceMs: 300,
    },
  });
  const close = async () => {
    await set.close();
  };
  cleanup = async () => {
    await close();
    await rm(root, { recursive: true, force: true });
  };
  const flag = (argv: readonly string[], name: string) => argv[argv.indexOf(name) + 1];
  const stdin = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as { kind: string; record?: { type: string; message?: string } },
          )
          .flatMap((entry) =>
            entry.kind === "stdin" && entry.record !== undefined ? [entry.record] : [],
          )
      : [];
  /** Prompts Pi received as conversation turns (not reserved record commands). */
  const piPrompts = () =>
    stdin()
      .filter(
        (record) =>
          record.type === "prompt" &&
          !record.message!.startsWith("/karst-classifier-record ") &&
          !record.message!.startsWith("/karst-page-record "),
      )
      .map((record) => record.message!);
  let requests = 0;
  const command = (
    client: string,
    conversationId: string,
    body: Record<string, unknown>,
    contextToken?: string | null,
  ) =>
    set.command(client, conversationId, {
      id: `r-${String(++requests)}`,
      command: body as never,
      ...(contextToken === undefined || contextToken === null
        ? {}
        : { expectedContextToken: contextToken }),
    });
  /** Creates a Helm chat in `tab` and subscribes it. */
  const createDevelopment = async (tab: ConversationTab) => {
    const created = await set.create(tab.clientId, {
      id: `create-${String(++requests)}`,
      kind: "helm",
    });
    if (!created.ok) throw new Error(JSON.stringify(created));
    await tab.subscribe(created.conversationId);
    return created.conversationId;
  };
  /** Opens (or creates) an application chat in `tab` and subscribes it. */
  const open = async (tab: ConversationTab, request: Record<string, unknown> = {}) => {
    const opened = await set.create(tab.clientId, {
      id: `open-${String(++requests)}`,
      kind: "app",
      ...request,
    } as never);
    if (!opened.ok) throw new Error(JSON.stringify(opened));
    await tab.subscribe(opened.conversationId);
    return opened.conversationId;
  };
  const programsChanged = (conversationId: string, ids: string[]) => {
    created.set(conversationId, ids);
    for (const listener of programListeners) listener();
  };
  return {
    root,
    karstDirectory,
    registry,
    conversations,
    set,
    launches,
    prompts,
    spawned,
    indexAtSpawn,
    appGrants,
    turns,
    classifierStores,
    classifierInputs,
    flag,
    stdin,
    piPrompts,
    command,
    open,
    createDevelopment,
    programsChanged,
    runMarkers,
    links,
    activity,
    close,
    carriers,
    /** As the gateway's carrier hooks do for a document that reached Helm: its record, then the set. */
    carrierOpened(clientId: string, tabId: string | undefined) {
      carriers.opened(clientId, tabId);
      set.carrierOpened(clientId);
    },
    carrierEnded(clientId: string) {
      if (carriers.ended(clientId)) set.carrierEnded(clientId);
    },
  };
}

/** A gate a test opens: `reached` resolves once the gated step waits on it. */
function gate() {
  let open!: () => void;
  let reach!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return {
    open,
    reached,
    wait: () => {
      reach();
      return opened;
    },
  };
}

const settled = (tab: ConversationTab, id: string, turns: number) =>
  vi.waitFor(
    () =>
      expect(tab.state(id)).toMatchObject({
        connection: "idle",
        queue: { host: [] },
        tree: { entries: Array.from({ length: turns * 2 }, () => ({})) },
      }),
    { timeout: 15_000 },
  );

// ---------------------------------------------------------------------------------------------
// The application chat kind
// ---------------------------------------------------------------------------------------------

test("an application chat opens by name once, joins concurrent opens, writes its row before Pi and starts Pi on first send", async () => {
  const h = await appHarness();
  const tab = await openConversationTab(h.set, CLIENT_A);
  const [first, joined] = await Promise.all([
    h.open(tab, { name: "support" }),
    h.open(tab, { name: "support" }),
  ]);
  expect(joined).toBe(first);
  expect(await h.open(tab, { name: "support" })).toBe(first);
  expect(await readConversationIndex(h.karstDirectory)).toEqual([
    { id: first, owner: "application", name: "support", createdAt: expect.any(String) },
  ]);
  // Opening does not start Pi: an empty idle conversation with its route request, the project default without a key.
  expect(h.launches).toHaveLength(0);
  expect(tab.state(first)).toMatchObject({
    connection: "idle",
    messages: [],
    session: { id: first },
    programs: [],
    queue: { host: [] },
    route: { requested: "agent", effective: null },
  });

  // An unnamed open is a new chat each time.
  const unnamed = await h.open(tab);
  expect(unnamed).not.toBe(first);
  expect(await h.open(tab)).not.toBe(unnamed);

  expect(await h.command(CLIENT_A, first, { type: "send", message: "hello" })).toMatchObject({
    ok: true,
    command: "send",
    data: { queued: false },
  });
  await settled(tab, first, 1);
  expect(h.launches).toHaveLength(1);
  expect(h.indexAtSpawn[0]).toContain(first);
  expect(h.flag(h.launches[0]!, "--session-id")).toBe(first);
  expect(h.flag(h.launches[0]!, "--tools")).toBe("apply_patch,await_program,update_plan");
  expect(h.appGrants).toEqual([{ conversationId: first, instructions: undefined }]);
  // No key saved: the project default is agent.
  expect(h.piPrompts()).toEqual(["hello"]);
  expect(tab.state(first).route).toEqual({ requested: "agent", effective: "agent" });

  // `?kind=app` lists application chats only; the catalogue shows them as application rows.
  const apps = (await h.set.list("app")).sessions;
  expect(apps).toHaveLength(3);
  expect(apps.map((row) => row.id)).toEqual(expect.arrayContaining([first, unnamed]));
  expect(apps.find((row) => row.id === first)).toMatchObject({
    owner: { kind: "application", name: "support" },
    persisted: true,
  });
  expect(apps.find((row) => row.id === unnamed)).toMatchObject({
    owner: { kind: "application" },
    persisted: false,
  });
  const catalogue = (await h.set.list()).sessions;
  expect(catalogue.filter((row) => row.owner?.kind === "application")).toHaveLength(3);
});

test("a panel prompt starting a never-run application chat keeps the idle view's context token though Pi records its model first", async () => {
  const h = await appHarness({ scenario: { newSessionEntries: true } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  expect(tab.state(id)).toMatchObject({ messages: [], tree: { leafId: null } });
  expect(
    await h.command(CLIENT_A, id, { type: "prompt", message: "hello" }, tab.state(id).contextToken),
  ).toMatchObject({ ok: true, command: "prompt" });
  await vi.waitFor(
    () =>
      expect(tab.state(id)).toMatchObject({
        connection: "idle",
        messages: [{ role: "user" }, { role: "assistant" }],
      }),
    { timeout: 15_000 },
  );
  expect(h.piPrompts()).toEqual(["hello"]);
});

test("a Helm chat Pi never saved is listed while shown; once nobody shows it, its row goes; a saved one stays", async () => {
  // Pi writes a conversation's file with its first message.
  const h = await appHarness({ scenario: { lazySessionFile: true } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const ids = async () => (await h.set.list()).sessions.map((row) => row.id);
  // Created and left before any send: no Pi, no file.
  const idle = await h.createDevelopment(tab);
  // Its first send is refused (classifier-only without a key) after Pi started: still no file.
  const routed = await h.set.create(CLIENT_A, {
    id: "routed",
    kind: "helm",
    route: "classifier-only",
  });
  if (!routed.ok) throw new Error(JSON.stringify(routed));
  await tab.subscribe(routed.conversationId);
  await h.command(CLIENT_A, routed.conversationId, { type: "send", message: "hello" });
  expect(h.launches).toHaveLength(1);
  // A chat with a turn is saved by Pi.
  const saved = await h.createDevelopment(tab);
  await h.command(CLIENT_A, saved, { type: "send", message: "hello" });
  await settled(tab, saved, 1);
  expect(await ids()).toEqual(expect.arrayContaining([idle, routed.conversationId, saved]));

  for (const id of [idle, routed.conversationId, saved]) await tab.unsubscribe(id);
  await vi.waitFor(
    () => {
      expect(h.conversations.row(idle)).toBeUndefined();
      expect(h.conversations.row(routed.conversationId)).toBeUndefined();
    },
    { timeout: 10_000 },
  );
  const listed = await ids();
  expect(listed).not.toContain(idle);
  expect(listed).not.toContain(routed.conversationId);
  expect(listed).toContain(saved);
  expect(h.conversations.row(saved)).toMatchObject({ owner: "helm" });
});

test("opening by id reopens only an application chat; unknown or development ids refuse KST_APP_CONVERSATION_NOT_FOUND", async () => {
  const h = await appHarness();
  const tab = await openConversationTab(h.set, CLIENT_A);
  const app = await h.open(tab, { name: "support" });
  expect(await h.open(tab, { conversationId: app })).toBe(app);
  // The reply names a named chat, also when it is opened by id; an unnamed chat's reply has no name.
  expect(await h.set.create(CLIENT_A, { id: "by-name", kind: "app", name: "support" })).toEqual({
    ok: true,
    conversationId: app,
    name: "support",
  });
  expect(await h.set.create(CLIENT_A, { id: "by-id", kind: "app", conversationId: app })).toEqual({
    ok: true,
    conversationId: app,
    name: "support",
  });
  expect(await h.set.create(CLIENT_A, { id: "unnamed", kind: "app" })).toEqual({
    ok: true,
    conversationId: expect.any(String),
  });
  const dev = await h.set.create(CLIENT_A, { id: "dev", kind: "helm" });
  if (!dev.ok) throw new Error(JSON.stringify(dev));
  for (const id of [dev.conversationId, "no-such-conversation"]) {
    const refused = await h.set.create(CLIENT_A, {
      id: "open-by-id",
      kind: "app",
      conversationId: id,
      instructions: "x",
    });
    expect(refused).toEqual({
      ok: false,
      error: expect.objectContaining({
        code: "KST_APP_CONVERSATION_NOT_FOUND",
        fault: "user",
        repair: { id: "open-app-conversation", params: { id } },
      }),
    });
  }
  // The Helm chat's row, written at create, is unchanged.
  expect(h.conversations.row(dev.conversationId)).toEqual({
    id: dev.conversationId,
    owner: "helm",
    instructionSet: [],
    createdAt: expect.any(String),
  });
  const listed = (await h.set.list("app")).sessions.map((row) => row.id);
  expect(listed).toContain(app);
  expect(listed).not.toContain(dev.conversationId);
});

test("changed instructions apply from the next turn: the idle child restarts with the new prompt", async () => {
  const h = await appHarness();
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  // The application stores instructions by reopening its chat.
  const instruct = async (instructions: string) =>
    expect(await h.open(tab, { conversationId: id, route: "agent", instructions })).toBe(id);
  const prompt = (instructions: string) =>
    `APPLICATION PROMPT\n## Application instructions\n${instructions}`;
  await instruct("Answer in English.");
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await settled(tab, id, 1);
  expect(h.prompts[0]).toBe(prompt("Answer in English."));

  // Stored now; the running child keeps its prompt until the next turn.
  await instruct("Answer in German.");
  expect(h.launches).toHaveLength(1);
  await h.command(CLIENT_A, id, { type: "send", message: "two" });
  await settled(tab, id, 2);
  expect(h.launches).toHaveLength(2);
  expect(h.flag(h.launches[1]!, "--session-id")).toBe(id);
  expect(h.prompts[1]).toBe(prompt("Answer in German."));
  expect(h.piPrompts()).toEqual(["one", "two"]);
  // The same conversation continues: both turns are in its transcript.
  expect(tab.state(id).messages.filter((message) => message.role === "user")).toHaveLength(2);

  // Unchanged instructions do not restart.
  await instruct("Answer in German.");
  await h.command(CLIENT_A, id, { type: "send", message: "three" });
  await settled(tab, id, 3);
  expect(h.launches).toHaveLength(2);
});

test("an application chat stores policy reduced in its row; reopening without it clears it", async () => {
  const h = await appHarness();
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", policy: "reduced" });
  expect(h.conversations.row(id)).toMatchObject({ owner: "application", policy: "reduced" });
  expect(await readConversationIndex(h.karstDirectory)).toEqual([
    {
      id,
      owner: "application",
      name: "support",
      policy: "reduced",
      createdAt: expect.any(String),
    },
  ]);
  // Reopened by name or by id with the same value: unchanged.
  expect(await h.open(tab, { conversationId: id, policy: "reduced" })).toBe(id);
  expect(h.conversations.row(id)?.policy).toBe("reduced");
  // Omitted means the default policy: the stored value is cleared, other fields stay.
  expect(await h.open(tab, { name: "support", instructions: "Be brief." })).toBe(id);
  expect(h.conversations.row(id)).toMatchObject({ instructions: "Be brief." });
  expect(h.conversations.row(id)?.policy).toBeUndefined();
  expect(await h.open(tab, { name: "support", policy: "reduced" })).toBe(id);
  expect(h.conversations.row(id)).toMatchObject({ policy: "reduced", instructions: "Be brief." });
  // No policy change writes an instruction set: an application row has none.
  expect(h.conversations.row(id)).not.toHaveProperty("instructionSet");
  // A new unnamed chat without a policy has none.
  expect(h.conversations.row(await h.open(tab))?.policy).toBeUndefined();
  // The catalogue publishes each row's refused commands; a fixed route adds classifier_route.
  const fixed = await h.open(tab, { name: "fixed", route: "agent", policy: "reduced" });
  const rows = (await h.set.list()).sessions;
  expect(rows.find((row) => row.id === id)?.policy).toEqual({
    refusedCommands: [
      "fork",
      "set_session_name",
      "navigate_tree",
      "confirm_operation",
      "answer_preview",
    ],
  });
  expect(rows.find((row) => row.id === fixed)?.policy.refusedCommands).toContain(
    "classifier_route",
  );
  expect(
    rows.find((row) => row.owner?.kind === "application" && row.id !== id && row.id !== fixed)
      ?.policy,
  ).toEqual({ refusedCommands: [] });
});

test("program and application rows store no instruction set and attach with the project's at each attach; a Helm row keeps its own", async () => {
  const bindings: Parameters<HelmAttachmentPort["attachConversation"]>[0][] = [];
  // The project's set is the fixture now, whatever it was when a row was written.
  const h = await appHarness({
    projectDefault: FIXTURE_INSTRUCTION_SET.selection,
    attachGate: (binding) => {
      bindings.push(binding);
    },
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const program = await h.set.create(CLIENT_A, {
    id: "program-1",
    kind: "program",
    programId: "orders",
  });
  if (!program.ok) throw new Error(JSON.stringify(program));
  await tab.subscribe(program.conversationId);
  const app = await h.open(tab, { name: "support" });
  const helm = await h.set.create(CLIENT_A, {
    id: "helm-1",
    kind: "helm",
    instructionSet: [],
  });
  if (!helm.ok) throw new Error(JSON.stringify(helm));
  await tab.subscribe(helm.conversationId);
  for (const id of [program.conversationId, app]) {
    expect(h.conversations.row(id)).not.toHaveProperty("instructionSet");
  }
  expect(h.conversations.row(helm.conversationId)?.instructionSet).toEqual([]);
  for (const [id, instructionSet] of [
    [program.conversationId, FIXTURE_INSTRUCTION_SET.selection],
    [app, FIXTURE_INSTRUCTION_SET.selection],
    [helm.conversationId, []],
  ] as const) {
    expect(await h.command(CLIENT_A, id, { type: "send", message: "hello" })).toMatchObject({
      ok: true,
    });
    await settled(tab, id, 1);
    expect(bindings.find((entry) => entry.conversationId === id)?.instructionSet).toEqual(
      instructionSet,
    );
  }
});

test("one child per preset: the same turn runs on the binding its owner and policy give; refusals, notices and route follow the policy", async () => {
  const bindings: Parameters<HelmAttachmentPort["attachConversation"]>[0][] = [];
  const h = await appHarness({
    attachGate: (binding) => {
      bindings.push(binding);
    },
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const program = await h.set.create(CLIENT_A, {
    id: "program-1",
    kind: "program",
    programId: "orders",
  });
  if (!program.ok) throw new Error(JSON.stringify(program));
  await tab.subscribe(program.conversationId);
  const rows = [
    {
      id: await h.createDevelopment(tab),
      owner: "helm",
      preset: "standard",
      refusesRename: false,
      notices: true,
    },
    {
      id: await h.open(tab, { name: "support", policy: "reduced" }),
      owner: "application",
      preset: "reduced",
      refusesRename: true,
      notices: false,
    },
    {
      id: program.conversationId,
      owner: "program",
      preset: "program",
      refusesRename: false,
      notices: true,
      boundProgram: "orders",
    },
  ];
  for (const row of rows) {
    expect(await h.command(CLIENT_A, row.id, { type: "send", message: "hello" })).toMatchObject({
      ok: true,
    });
    await settled(tab, row.id, 1);
    const binding = bindings.find((entry) => entry.conversationId === row.id);
    expect(binding).toMatchObject({ owner: row.owner, policy: { preset: row.preset } });
    expect(binding?.boundProgram).toBe(row.boundProgram);
    // Every conversation publishes its route: here the unset project route without a key.
    expect(tab.state(row.id).route).toMatchObject({ requested: "agent", effective: "agent" });
    const renamed = await h.command(
      CLIENT_A,
      row.id,
      { type: "set_session_name", name: "renamed" },
      tab.state(row.id).contextToken,
    );
    expect(renamed).toMatchObject(
      row.refusesRename
        ? {
            ok: false,
            failure: {
              diagnostic: {
                code: "KST_CONVERSATION_COMMAND_REFUSED",
                repair: { params: { command: "set_session_name", preset: row.preset } },
              },
            },
          }
        : { ok: true },
    );
  }
  h.activity.emit({
    kind: "delivery-started",
    revision: 7,
    acceptedRecordId: "rec-7",
    acceptedRevisionId: `apr2_b3:${"0".repeat(32)}`,
    shortLength: 7,
  });
  const activity = (id: string) =>
    tab.state(id).notices.filter((notice) => notice.kind === "activity");
  await vi.waitFor(() => {
    for (const row of rows) if (row.notices) expect(activity(row.id)).toHaveLength(1);
  });
  for (const row of rows) if (!row.notices) expect(activity(row.id)).toEqual([]);
});

test("a database hold answers only a conversation whose policy grants cleanup_database: a program chat gets unavailable", async () => {
  const reached: string[] = [];
  const h = await appHarness({
    confirmOperation: async (operationId) => {
      reached.push(operationId);
      return { status: "saved", diagnostics: [] };
    },
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const program = await h.set.create(CLIENT_A, {
    id: "program-1",
    kind: "program",
    programId: "orders",
  });
  if (!program.ok) throw new Error(JSON.stringify(program));
  await tab.subscribe(program.conversationId);
  const confirm = (conversationId: string, operationId: string) =>
    h.command(CLIENT_A, conversationId, { type: "confirm_operation", operationId });
  expect(await confirm(program.conversationId, "dbc1_rows")).toMatchObject({
    ok: true,
    data: { status: "unavailable", diagnostics: [] },
  });
  // The program chat still answers its own source change.
  expect(await confirm(program.conversationId, "ati1_change")).toMatchObject({
    ok: true,
    data: { status: "saved" },
  });
  for (const id of [await h.createDevelopment(tab), await h.open(tab, { name: "support" })])
    expect(await confirm(id, "dbc1_rows")).toMatchObject({ ok: true, data: { status: "saved" } });
  expect(reached).toEqual(["ati1_change", "dbc1_rows", "dbc1_rows"]);
});

test("every service conversation's turn holds the agent writer from its start until it settles; a program run holds it for the run", async () => {
  const h = await appHarness({ programProjectSource: true, scenario: { settleDelayMs: 300 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const app = await h.open(tab, { name: "support", route: "agent" });
  const dev = await h.set.create(CLIENT_A, { id: "dev-1", kind: "helm" });
  const program = await h.set.create(CLIENT_A, {
    id: "program-1",
    kind: "program",
    programId: "orders",
  });
  if (!dev.ok || !program.ok) throw new Error(JSON.stringify([dev, program]));
  for (const id of [app, dev.conversationId, program.conversationId]) {
    await tab.subscribe(id);
    h.turns.splice(0);
    await h.command(CLIENT_A, id, { type: "send", message: "one" });
    expect(h.turns).toEqual([`begin ${id}`]);
    await settled(tab, id, 1);
    await vi.waitFor(() => expect(h.turns).toEqual([`begin ${id}`, `end ${id}`]));
    // Between turns no hold; the next turn holds again.
    await h.command(CLIENT_A, id, { type: "send", message: "two" });
    await settled(tab, id, 2);
    await vi.waitFor(() =>
      expect(h.turns).toEqual([`begin ${id}`, `end ${id}`, `begin ${id}`, `end ${id}`]),
    );
  }
  // A generation run holds the writer for the whole run, apart from the turn holds.
  const child = await h.set.ensureProgramChild("orders");
  expect(await child.holdRunWriter()).toBeUndefined();
  expect(h.turns.at(-1)).toBe(`begin ${program.conversationId}`);
  child.releaseRunWriter();
  await vi.waitFor(() => expect(h.turns.at(-1)).toBe(`end ${program.conversationId}`));
});

test("a fork of a default-policy application chat is an unnamed application chat with the parent's row; a refused fork leaves nothing", async () => {
  let refuse = false;
  const h = await appHarness({
    attachGate: () => {
      if (refuse) throw new Error("attach refused");
    },
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const parent = await h.open(tab, { name: "support", route: "agent", instructions: "Be brief." });
  await h.command(CLIENT_A, parent, { type: "send", message: "one" });
  await settled(tab, parent, 1);
  const entry = tab.state(parent).tree!.entries.find((row) => row.role === "user")!.id;
  const forked = await h.command(
    CLIENT_A,
    parent,
    { type: "fork", entryId: entry },
    tab.state(parent).contextToken,
  );
  if (!forked.ok) throw new Error(JSON.stringify(forked));
  const fork = (forked.data as { conversationId: string }).conversationId;
  expect(fork).not.toBe(parent);
  expect(h.conversations.row(fork)).toEqual({
    id: fork,
    owner: "application",
    route: "agent",
    instructions: "Be brief.",
    createdAt: expect.any(String),
  });
  expect(h.appGrants.at(-1)).toEqual({ conversationId: fork, instructions: "Be brief." });
  // The application reaches it by id; it lists as an application chat.
  expect(await h.open(tab, { conversationId: fork, route: "agent" })).toBe(fork);
  expect(tab.state(fork)).toMatchObject({
    session: { id: fork },
    attachment: "browser",
    route: { requested: "agent", fixed: true },
  });
  expect((await h.set.list("app")).sessions.map((row) => row.id)).toContain(fork);

  // A fork whose attach is refused leaves neither a stored conversation nor a row.
  const stored = async () =>
    (await listStoredConversations(h.root, h.karstDirectory)).map((row) => row.id).sort();
  const before = await stored();
  refuse = true;
  expect(
    await h.command(
      CLIENT_A,
      parent,
      { type: "fork", entryId: entry },
      tab.state(parent).contextToken,
    ),
  ).toMatchObject({ ok: false });
  expect(await stored()).toEqual(before);
  expect(
    h.conversations
      .rows()
      .map((row) => row.id)
      .sort(),
  ).toEqual([fork, parent].sort());
});

// ---------------------------------------------------------------------------------------------
// Fixed routes and the reduced policy's refused commands
// ---------------------------------------------------------------------------------------------

test("an application chat without a route follows its override and the project route; a route given to open fixes it", async () => {
  const h = await appHarness();
  await h.classifierStores.routes.update((current) => ({ ...current, route: "classifier-only" }));
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support" });
  expect(tab.state(id).route).toEqual({ requested: "classifier-only", effective: null });
  expect(await h.command(CLIENT_A, id, { type: "classifier_route" })).toMatchObject({
    ok: true,
    data: { route: "classifier-only", projectRoute: "classifier-only", sessionRoute: null },
  });
  // The override is the chat's route from the next turn; the view shows it at once.
  expect(
    await h.command(CLIENT_A, id, { type: "classifier_route", route: "classifier-then-agent" }),
  ).toMatchObject({
    ok: true,
    data: { route: "classifier-then-agent", sessionRoute: "classifier-then-agent" },
  });
  expect(tab.state(id).route).toEqual({ requested: "classifier-then-agent", effective: null });
  expect(h.conversations.row(id)?.route).toBeUndefined();

  // A route given to open fixes it, and the view says so: the override is refused and ignored.
  expect(await h.open(tab, { name: "support", route: "agent" })).toBe(id);
  expect(
    await h.command(CLIENT_A, id, { type: "classifier_route", route: "classifier-only" }),
  ).toMatchObject({
    ok: false,
    failure: {
      diagnostic: {
        code: "KST_CONVERSATION_COMMAND_REFUSED",
        message: expect.stringContaining("the application fixed this conversation's route"),
        repair: { params: { command: "classifier_route", preset: "standard" } },
      },
    },
  });
  expect(tab.state(id).route).toMatchObject({ requested: "agent", fixed: true });
  // Opening without one again follows the stored override.
  expect(await h.open(tab, { name: "support" })).toBe(id);
  expect(tab.state(id).route).toMatchObject({ requested: "classifier-then-agent" });
  expect(tab.state(id).route.fixed).toBeUndefined();
});

// The context ring hides on `route.requested === "classifier-only"` (`context-usage.test.ts`).
test("a chat that follows the project route shows a new one at once, idle or with Pi", async () => {
  const h = await appHarness({ scenario: { sessionStats: true } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const idle = await h.open(tab, { name: "idle" });
  const live = await h.open(tab, { name: "live" });
  expect(await h.command(CLIENT_A, live, { type: "send", message: "hello" })).toMatchObject({
    ok: true,
  });
  await settled(tab, live, 1);
  await vi.waitFor(() => expect(tab.state(live).contextUsage).not.toBeNull());
  expect(tab.state(live).route.requested).toBe("agent");
  const saved = await h.set.settingsCommand(CLIENT_A, {
    revision: 1,
    id: "r1",
    op: "save-route",
    route: "classifier-only",
  });
  expect(saved).toMatchObject({ ok: true, status: "saved" });
  // Neither chat has an override: each follows the project route, idle or with Pi.
  await vi.waitFor(() => {
    expect(tab.state(idle).route.requested).toBe("classifier-only");
    expect(tab.state(live).route.requested).toBe("classifier-only");
  });
  // Pi's last count stays in the state; the ring hides by the route the chat follows.
  expect(tab.state(live).contextUsage).not.toBeNull();
});

test("a reopen that drops the fixed route clears fixed also when the route file is unreadable, idle and with Pi", async () => {
  const h = await appHarness();
  const tab = await openConversationTab(h.set, CLIENT_A);
  const unreadable = () =>
    writeFile(join(h.karstDirectory, "state", ROUTE_SETTINGS_FILE), "not json\n");
  // Idle (no Pi): each reopen updates the idle view.
  const idle = await h.open(tab, { name: "idle", route: "agent" });
  expect(tab.state(idle).route).toEqual({ requested: "agent", effective: null, fixed: true });
  expect(await h.open(tab, { name: "idle", route: "classifier-then-agent" })).toBe(idle);
  await vi.waitFor(() =>
    expect(tab.state(idle).route).toEqual({
      requested: "classifier-then-agent",
      effective: null,
      fixed: true,
    }),
  );
  // With Pi.
  const live = await h.open(tab, { name: "live", route: "agent" });
  expect(await h.command(CLIENT_A, live, { type: "send", message: "hello" })).toMatchObject({
    ok: true,
  });
  await settled(tab, live, 1);
  expect(tab.state(live).route).toEqual({ requested: "agent", effective: "agent", fixed: true });

  // The application's route no longer applies and the chat's own route cannot be read: unknown, not fixed.
  await unreadable();
  expect(await h.open(tab, { name: "idle" })).toBe(idle);
  await vi.waitFor(() =>
    expect(tab.state(idle).route).toEqual({ requested: null, effective: null }),
  );
  expect(h.launches).toHaveLength(1);
  expect(await h.open(tab, { name: "live" })).toBe(live);
  await vi.waitFor(() =>
    expect(tab.state(live).route).toEqual({ requested: null, effective: "agent" }),
  );
});

test("the reduced policy refuses fork, rename, tree navigation, confirm_operation, answer_preview and a fixed route's override with KST_CONVERSATION_COMMAND_REFUSED; compact and model changes work", async () => {
  const h = await appHarness();
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent", policy: "reduced" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await settled(tab, id, 1);
  const entry = tab.state(id).tree!.entries[0]!.id;
  const token = () => tab.state(id).contextToken;
  for (const body of [
    { type: "fork", entryId: entry },
    { type: "set_session_name", name: "renamed" },
    { type: "navigate_tree", entryId: entry },
    { type: "confirm_operation", operationId: "op-1" },
    { type: "answer_preview", questionId: "epoch-1:1", consent: true },
    { type: "classifier_route", route: "agent" },
    { type: "classifier_route" },
  ]) {
    expect(await h.command(CLIENT_A, id, body, token())).toMatchObject({
      ok: false,
      failure: {
        kind: "diagnostic",
        diagnostic: {
          code: "KST_CONVERSATION_COMMAND_REFUSED",
          fault: "user",
          repair: {
            id: "use-supported-conversation-command",
            params: { command: body.type, preset: "reduced" },
          },
        },
      },
    });
  }
  // The reserved tree prompt is tree navigation too.
  expect(
    await h.command(CLIENT_A, id, { type: "prompt", message: `/karst-tree ${entry}` }, token()),
  ).toMatchObject({
    ok: false,
    failure: {
      diagnostic: {
        code: "KST_CONVERSATION_COMMAND_REFUSED",
        repair: { params: { command: "navigate_tree", preset: "reduced" } },
      },
    },
  });
  const records = h.stdin().map((record) => record.type);
  expect(records).not.toContain("set_session_name");
  expect(records).not.toContain("fork");
  expect(h.launches).toHaveLength(1);

  expect(
    await h.command(CLIENT_A, id, { type: "set_thinking_level", level: "low" }, token()),
  ).toMatchObject({ ok: true });
  expect(tab.state(id).model).toMatchObject({ thinking: "low" });
  expect(
    await h.command(
      CLIENT_A,
      id,
      { type: "set_model", provider: "other", modelId: "another" },
      token(),
    ),
  ).toMatchObject({ ok: true });
  expect(await h.command(CLIENT_A, id, { type: "compact" }, token())).toMatchObject({
    ok: true,
    command: "compact",
  });
  expect(h.stdin().map((record) => record.type)).toEqual(
    expect.arrayContaining(["set_thinking_level", "set_model", "compact"]),
  );
});

const NODES = [{ id: "route:/orders", kind: "route", name: "Orders" }];
const NODES_BLOCK =
  "\n\n<karst-context>\nContext attached by Karst when this message was sent, not written by the user. An application-node entry is a node the user " +
  "selected in Studio, written as its kind, its id and its display name; the id is an application_read node id.\n- application-node route route:/orders Orders\n</karst-context>";

test("an application chat takes application nodes: a plain turn on the agent route, Pi under the handoff's draft-only hold on a classifier route", async () => {
  const held: string[] = [];
  const inner = createClassifierDraftOnlyModes();
  const modes: ClassifierDraftOnlyModes = {
    ...inner,
    begin: (key, holdId) => {
      held.push(key);
      return inner.begin(key, holdId);
    },
  };
  const h = await appHarness({ key: true, outcomes: [DONE], draftOnly: modes });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const agent = await h.open(tab, { name: "support", route: "agent" });
  expect(
    await h.command(CLIENT_A, agent, { type: "send", message: "rename", applicationNodes: NODES }),
  ).toMatchObject({ ok: true, data: { queued: false } });
  await settled(tab, agent, 1);
  expect(h.piPrompts()).toEqual([`rename${NODES_BLOCK}`]);
  expect(held).toEqual([]);

  const routed = await h.open(tab, { name: "builder", route: "classifier-then-agent" });
  expect(
    await h.command(CLIENT_A, routed, {
      type: "send",
      message: "rename too",
      applicationNodes: NODES,
    }),
  ).toMatchObject({ ok: true, data: { queued: false } });
  await settled(tab, routed, 1);
  // The classifier was skipped; Pi's turn holds the draft-only mode a handoff takes, under the same key.
  expect(h.classifierInputs).toEqual([]);
  expect(h.piPrompts()).toEqual([`rename${NODES_BLOCK}`, `rename too${NODES_BLOCK}`]);
  expect(held).toEqual([routed]);
  expect(modes.active(routed)).toBe(true);

  // Without nodes the same chat still runs the classifier.
  expect(await h.command(CLIENT_A, routed, { type: "send", message: "now a chart" })).toMatchObject(
    { ok: true },
  );
  await vi.waitFor(() => expect(h.classifierInputs).toHaveLength(1));
});

test("a queued send keeps its nodes until it runs as its own turn", async () => {
  const h = await appHarness({ scenario: { settleDelayMs: 300 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "one" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "two", applicationNodes: NODES }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  await vi.waitFor(() => expect(h.piPrompts()).toEqual(["one", `two${NODES_BLOCK}`]), {
    timeout: 10_000,
  });
});

test("an application chat refuses nodes on classifier-only and with an open question's form values, on arrival, before any turn starts", async () => {
  const h = await appHarness({ key: true, outcomes: [DONE] });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const only = await h.open(tab, { name: "strict", route: "classifier-only" });
  const routed = await h.open(tab, { name: "builder", route: "classifier-then-agent" });
  expect(
    await h.command(CLIENT_A, only, { type: "send", message: "rename", applicationNodes: NODES }),
  ).toMatchObject({
    ok: false,
    failure: {
      kind: "diagnostic",
      diagnostic: {
        code: "KST_CLASSIFIER_ROUTE_REFUSED",
        repair: { params: { reason: "application-nodes-route" } },
      },
    },
  });
  expect(
    await h.command(CLIENT_A, routed, {
      type: "send",
      message: "rename",
      applicationNodes: NODES,
      classifierForm: { turnId: "classifier_9", values: {} },
    }),
  ).toMatchObject({
    ok: false,
    failure: {
      diagnostic: {
        code: "KST_CLASSIFIER_ANSWER_REFUSED",
        repair: { params: { reason: "application-nodes-question", turnId: "classifier_9" } },
      },
    },
  });
  expect(h.classifierInputs).toEqual([]);
  // Pi may already run for the conversation; neither refusal sent it a turn or queued one.
  expect(h.piPrompts()).toEqual([]);
  expect(tab.state(only).queue.host).toEqual([]);
  expect(tab.state(routed).queue.host).toEqual([]);
});

// ---------------------------------------------------------------------------------------------
// The host queue
// ---------------------------------------------------------------------------------------------

test("sends during a Pi turn queue on the host and run FIFO as their own turns; a reload shows the queue", async () => {
  const h = await appHarness({ scenario: { settleDelayMs: 500 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "one" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "two" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "three" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  expect(tab.state(id).queue).toEqual({ steering: [], followUp: [], host: ["two", "three"] });
  // A second client subscribing now sees the same queue in its snapshot.
  const other = await openConversationTab(h.set, CLIENT_B);
  await other.subscribe(id);
  expect(other.state(id).queue.host).toEqual(["two", "three"]);
  expect(h.runMarkers.queued(id)).toBe(2);
  await settled(tab, id, 3);
  expect(h.piPrompts()).toEqual(["one", "two", "three"]);
  expect(other.state(id).queue.host).toEqual([]);
  expect(h.runMarkers.queued(id)).toBe(0);
  // Back-to-back queued turns keep the writer held until the queue has drained.
  await vi.waitFor(() => expect(h.turns).toEqual([`begin ${id}`, `end ${id}`]));
});

// Page context on an application send: received once on arrival, then
// summarized for Pi on the routed turn, the host queue's turn and a joined Pi turn alike.
const PAGE_PICK = pageSnapshot({
  selections: [{ resolution: exact(H3, ORDERS_USE), text: "Orders" }],
});
const PAGE_BLOCK =
  /\n\n<karst-page-context>\nPage context attached by Karst[^]*\n<\/karst-page-context>$/u;

test("a send's page context reaches Pi on the routed turn, from the host queue and when it joins a running turn; a refused one sends nothing", async () => {
  const ports = pagePort();
  const h = await appHarness({ scenario: { settleDelayMs: 1_000 }, pageContext: ports.port });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "one", pageContext: PAGE_PICK }),
  ).toMatchObject({ ok: true, data: { queued: false } });
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "two", pageContext: PAGE_PICK }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  await vi.waitFor(() => expect(h.piPrompts()).toHaveLength(2), { timeout: 15_000 });
  expect(h.piPrompts().map((prompt) => prompt.split("\n")[0])).toEqual(["one", "two"]);
  expect(
    h
      .piPrompts()
      .every((prompt) => PAGE_BLOCK.test(prompt) && prompt.includes('Selected "Orders"')),
  ).toBe(true);

  // A stale pick refuses coded on arrival, before Pi or the host queue.
  ports.state.version = `b3:${"2".repeat(32)}`;
  expect(
    await h.command(CLIENT_A, id, {
      type: "send",
      message: "stale",
      whileRunning: "steer",
      pageContext: PAGE_PICK,
    }),
  ).toMatchObject({
    ok: false,
    failure: {
      kind: "diagnostic",
      diagnostic: {
        code: "KST_PAGE_SELECTION_STALE",
        repair: { id: "reselect-page-element", params: { selections: [0] } },
      },
    },
  });
  ports.state.version = RUNNING_VERSION;

  // Joining the running turn: Pi's steer carries the summary.
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  expect(
    await h.command(CLIENT_A, id, {
      type: "send",
      message: "joined",
      whileRunning: "steer",
      pageContext: PAGE_PICK,
    }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  const steer = h.stdin().filter((record) => record.type === "steer");
  expect(steer.map((record) => record.message!.split("\n")[0])).toEqual(["joined"]);
  expect(PAGE_BLOCK.test(steer[0]!.message!)).toBe(true);
  expect(h.piPrompts()).toHaveLength(2);
});

// Pi takes a steer only after a tool result, so a message typed while a held question
// tool waits answers the conversation's open chat-placement question instead of reaching Pi.
const fakeQuestions = (runQuestionsChanged?: (runId: string) => void) =>
  withOpenQuestions(
    createProgramQuestions({
      ownerOf: () => null,
      programExists: async () => true,
      lower: resolveResultType,
      isEphemeral: () => false,
      endEphemeral: () => undefined,
      creatingConversation: async () => undefined,
      ...(runQuestionsChanged === undefined ? {} : { runQuestionsChanged }),
    }),
  );
const DIRECTION = {
  questions: [{ question: "Which direction?", options: [{ label: "Warm" }, { label: "Minimal" }] }],
};

test("a typed message answers the open chat question once, with its page context and nodes, instead of reaching Pi: a compact send, a joined steer, a panel steer and follow-up; a dialog question keeps waiting", async () => {
  const ports = pagePort();
  const questions = fakeQuestions();
  const h = await appHarness({
    scenario: { settleDelayMs: 30_000 },
    pageContext: ports.port,
    questions: () => questions,
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  // A send queued before the question opened stays queued.
  expect(await h.command(CLIENT_A, id, { type: "send", message: "before" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  const attachmentId = h.registry.attachmentIds.find(
    (attachment) => h.set.conversationForAttachment(attachment)?.conversationId === id,
  )!;
  const tools = conversationQuestionAsk({
    questions: () => questions,
    conversation: async () => h.set.conversationForAttachment(attachmentId),
  });
  const ask = async (toolCallId: string) => {
    const held = tools.askQuestions(DIRECTION, { toolCallId });
    await vi.waitFor(() => expect(questions.open(id)).toMatchObject([{ toolCallId }]));
    // Wrapped: an async function returning the held promise would wait for its answer.
    return { held };
  };

  // <CompactChat>'s queue-mode send, with a page pick and application nodes.
  let { held } = await ask("ask-1");
  expect(
    await h.command(CLIENT_A, id, {
      type: "send",
      message: "warm",
      pageContext: PAGE_PICK,
      applicationNodes: NODES,
    }),
  ).toMatchObject({ ok: true, data: { queued: false } });
  const compact = (await held) as { status: string; text: string };
  expect(compact.status).toBe("replied");
  expect(compact.text.startsWith(`warm${NODES_BLOCK}`)).toBe(true);
  expect(PAGE_BLOCK.test(compact.text) && compact.text.includes('Selected "Orders"')).toBe(true);
  expect(h.set.conversationForAttachment(attachmentId)?.origin).toBe("app");

  // A send with whileRunning joins the held turn and answers there.
  ({ held } = await ask("ask-2"));
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "minimal", whileRunning: "steer" }),
  ).toMatchObject({ ok: true, data: { queued: false } });
  expect(await held).toEqual({ status: "replied", text: "minimal" });

  // Helm's Steer and Follow-up; the panel becomes the turn's origin.
  for (const [type, message] of [
    ["steer", "steered"],
    ["follow_up", "followed"],
  ] as const) {
    ({ held } = await ask(`ask-${type}`));
    expect(
      await h.command(CLIENT_A, id, { type, message }, tab.state(id).contextToken),
    ).toMatchObject({ ok: true, command: type, data: { disposition: "handled" } });
    expect(await held).toEqual({ status: "replied", text: message });
    expect(h.set.conversationForAttachment(attachmentId)?.origin).toBe("panel");
  }
  // A chat-placement await_program is answered the same way.
  const form = tools.awaitProgram(
    { programId: "form", result: "number", placement: "chat" },
    { toolCallId: "ask-form" },
  );
  await vi.waitFor(() =>
    expect(questions.open(id)).toMatchObject([{ kind: "program", placement: "chat" }]),
  );
  expect(await h.command(CLIENT_A, id, { type: "send", message: "typed" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  expect(await form).toEqual({ status: "replied", text: "typed" });
  // None of it reached Pi, and nothing waits in Pi's queues.
  expect(
    h.stdin().filter((record) => record.type === "steer" || record.type === "follow_up"),
  ).toEqual([]);
  expect(h.piPrompts()).toEqual(["one"]);

  // A dialog question keeps waiting: the steer joins Pi's queue behind the held call.
  const dialog = tools.awaitProgram(
    { programId: "form", result: "number", placement: "dialog" },
    { toolCallId: "ask-dialog" },
  );
  await vi.waitFor(() => expect(questions.open(id)).toMatchObject([{ placement: "dialog" }]));
  expect(
    await h.command(CLIENT_A, id, { type: "steer", message: "to Pi" }, tab.state(id).contextToken),
  ).toMatchObject({ ok: true, command: "steer" });
  await vi.waitFor(() => expect(tab.state(id).queue.steering).toEqual(["to Pi"]));
  expect(questions.open(id)).toHaveLength(1);
  questions.cancel(questions.open(id)[0]!.questionId);
  expect(await dialog).toEqual({ status: "cancelled", reason: "user" });
  expect(tab.state(id).queue.host).toEqual(["before"]);
});

test("a reply is authoring's to take: a message Helm's stale copy offers goes on once the question closed, a reply taken before a Stop stays taken, and a cancel during a refused reply refuses KST_SEND_CANCELLED", async () => {
  // Authoring decides each reply in one step, in the order Helm sent it; Helm learns the answer
  // later (`gate`) and its copy of the open questions may lag (`stale`).
  const questions = fakeQuestions();
  let stale: ReturnType<typeof questions.open> | undefined;
  let gate = Promise.resolve();
  let replies = 0;
  const port = {
    open: (id: string) => stale ?? questions.open(id),
    reply: (id: string, text: string) => {
      replies += 1;
      const taken = questions.reply(id, text);
      return gate.then(() => taken);
    },
    abortConversation: questions.abortConversation,
  };
  const h = await appHarness({ scenario: { settleDelayMs: 30_000 }, questions: () => port });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  const attachmentId = h.registry.attachmentIds.find(
    (attachment) => h.set.conversationForAttachment(attachment)?.conversationId === id,
  )!;
  const tools = conversationQuestionAsk({
    questions: () => questions,
    conversation: async () => h.set.conversationForAttachment(attachmentId),
  });
  const ask = async (toolCallId: string) => {
    const held = tools.askQuestions(DIRECTION, { toolCallId });
    await vi.waitFor(() => expect(questions.open(id)).toMatchObject([{ toolCallId }]));
    return { held };
  };

  // Another tab answered first; Helm's copy still shows the question: the message is queued.
  let { held } = await ask("ask-stale");
  stale = questions.open(id);
  questions.skip(stale[0]!.questionId);
  expect(await held).toEqual({ status: "skipped" });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "late" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  stale = undefined;
  expect(tab.state(id).queue.host).toEqual(["late"]);

  // The reply was taken before the Stop arrived: it stays the answer, and the Stop finds nothing.
  ({ held } = await ask("ask-stop"));
  let open!: () => void;
  gate = new Promise((resolve) => {
    open = resolve;
  });
  const replied = h.command(CLIENT_A, id, { type: "send", message: "warm" });
  await vi.waitFor(() => expect(questions.open(id)).toEqual([]));
  questions.abortConversation(id);
  open();
  expect(await held).toEqual({ status: "replied", text: "warm" });
  expect(await replied).toMatchObject({ ok: true, data: { queued: false } });

  // Refused (the copy lags) and overtaken by a cancel while Helm waited for the answer.
  ({ held } = await ask("ask-cancel"));
  stale = questions.open(id);
  questions.skip(stale[0]!.questionId);
  gate = new Promise((resolve) => {
    open = resolve;
  });
  const overtaken = h.command(CLIENT_A, id, { type: "send", message: "cold" });
  await vi.waitFor(() => expect(replies).toBe(3));
  const cancelled = h.command(CLIENT_A, id, { type: "cancel" });
  open();
  expect(await overtaken).toMatchObject({
    ok: false,
    failure: { diagnostic: { code: "KST_SEND_CANCELLED" } },
  });
  await cancelled;
  expect(h.piPrompts()).toEqual(["one"]);
});

test("of two sends offered as replies together the first takes the question and the second is queued; a reply taken before Helm's cancel command stays the answer", async () => {
  // Authoring records each reply as it is issued; Helm learns the answers only after `gate`, and
  // its copy of the open questions may lag (`stale`).
  const questions = fakeQuestions();
  let stale: ReturnType<typeof questions.open> | undefined;
  let gate = Promise.resolve();
  let replies = 0;
  let aborts = 0;
  const port = {
    open: (id: string) => stale ?? questions.open(id),
    reply: (id: string, text: string) => {
      replies += 1;
      const taken = questions.reply(id, text);
      return gate.then(() => taken);
    },
    abortConversation: (id: string) => {
      aborts += 1;
      questions.abortConversation(id);
    },
  };
  const hold = () => {
    let open!: () => void;
    gate = new Promise((resolve) => {
      open = resolve;
    });
    return open;
  };
  const h = await appHarness({ scenario: { settleDelayMs: 30_000 }, questions: () => port });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  const attachmentId = h.registry.attachmentIds.find(
    (attachment) => h.set.conversationForAttachment(attachment)?.conversationId === id,
  )!;
  const tools = conversationQuestionAsk({
    questions: () => questions,
    conversation: async () => h.set.conversationForAttachment(attachmentId),
  });
  const ask = async (toolCallId: string) => {
    const held = tools.askQuestions(DIRECTION, { toolCallId });
    await vi.waitFor(() => expect(questions.open(id)).toMatchObject([{ toolCallId }]));
    return { held };
  };

  // Two sends issued together: the child admits them in order, and both see the question in
  // Helm's lagging copy. Authoring takes the first; the second's reply is refused and it is queued.
  let { held } = await ask("ask-both");
  stale = questions.open(id);
  let open = hold();
  const first = h.command(CLIENT_A, id, { type: "send", message: "warm" });
  const second = h.command(CLIENT_A, id, { type: "send", message: "minimal" });
  await vi.waitFor(() => expect(replies).toBe(1));
  open();
  expect(await held).toEqual({ status: "replied", text: "warm" });
  expect(await first).toMatchObject({ ok: true, data: { queued: false } });
  expect(await second).toMatchObject({ ok: true, data: { queued: true } });
  expect(replies).toBe(2);
  stale = undefined;
  expect(tab.state(id).queue.host).toEqual(["minimal"]);

  // The panel's Stop arrives while Helm waits for a reply authoring already took.
  ({ held } = await ask("ask-stop"));
  open = hold();
  const replied = h.command(CLIENT_A, id, { type: "send", message: "cold" });
  await vi.waitFor(() => expect(replies).toBe(3));
  const stopped = h.command(CLIENT_A, id, { type: "cancel" });
  await vi.waitFor(() => expect(aborts).toBe(1));
  open();
  expect(await held).toEqual({ status: "replied", text: "cold" });
  expect(await replied).toMatchObject({ ok: true, data: { queued: false } });
  expect(await stopped).toMatchObject({ ok: true });
  expect(h.piPrompts()).toEqual(["one"]);
});

test("a preview question shows on its call's row in the conversation the call's key names; only answer_preview from that conversation answers it, and typed text still reaches Pi", async () => {
  const questions = fakeQuestions();
  const answers: unknown[] = [];
  let open: { key: string; questionId: string } | undefined;
  const closed = {
    code: "KST_PREVIEW_ANSWER_NOT_RECORDED",
    fault: "user" as const,
    message: "This answer was not recorded: the question is no longer open",
    repair: { id: "answer-current-preview-question", params: { reason: "closed" } },
  };
  // The coordinator's answer as the set calls it: keyed by the answering conversation's id.
  const previews = {
    async answer(key: string, questionId: string, answer: unknown) {
      answers.push({ key, questionId, answer });
      return open?.key === key && open.questionId === questionId ? undefined : closed;
    },
  };
  const h = await appHarness({
    scenario: { settleDelayMs: 30_000 },
    questions: () => questions,
    previewQuestions: () => previews,
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  const other = await h.open(tab, { name: "other", route: "agent" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  const call = { attachmentKey: id, invocationId: "inv-1", epoch: "epoch-1", toolCallId: "call-1" };
  const label = { kind: "declaration" as const, path: "src/app.tsx", name: "B" };
  const asked = {
    questionId: "epoch-1:1",
    admission: {
      reasons: ["removes-authored-objects"],
      allowed: [],
      asked: [label],
      more: 0,
      total: 1,
    },
  };

  // No tool call id, or a key that names no conversation (a terminal attachment's own): nothing shows.
  const { toolCallId: _toolCallId, ...anonymous } = call;
  expect(h.set.askPreview(anonymous, asked)).toBe(false);
  expect(h.set.askPreview({ ...call, attachmentKey: "terminal-session" }, asked)).toBe(false);
  expect(tab.state(id).openQuestions).toEqual([]);

  expect(h.set.askPreview(call, asked)).toBe(true);
  open = { key: id, questionId: asked.questionId };
  await vi.waitFor(() =>
    expect(tab.state(id).openQuestions).toEqual([
      {
        kind: "preview",
        questionId: "epoch-1:1",
        toolCallId: "call-1",
        sessionId: id,
        placement: "chat",
        admission: asked.admission,
      },
    ]),
  );
  // Not a typed-answer target: a steer and a follow-up reach Pi while it is open.
  expect(questions.open(id)).toEqual([]);
  for (const [type, message] of [
    ["steer", "to Pi"],
    ["follow_up", "then Pi"],
  ] as const)
    expect(
      await h.command(CLIENT_A, id, { type, message }, tab.state(id).contextToken),
    ).toMatchObject({ ok: true, command: type });
  await vi.waitFor(() =>
    expect(
      h.stdin().filter((record) => record.type === "steer" || record.type === "follow_up"),
    ).toMatchObject([
      { type: "steer", message: "to Pi" },
      { type: "follow_up", message: "then Pi" },
    ]),
  );
  expect(tab.state(id).openQuestions).toHaveLength(1);

  // Another conversation's answer finds no call under its own key.
  expect(
    await h.command(CLIENT_A, other, {
      type: "answer_preview",
      questionId: "epoch-1:1",
      consent: true,
    }),
  ).toMatchObject({ ok: false, failure: { kind: "diagnostic", diagnostic: closed } });
  // Malformed choices refuse before the coordinator sees them.
  expect(
    await h.command(CLIENT_A, id, {
      type: "answer_preview",
      questionId: "epoch-1:1",
      choices: { "enum/todo/status/archived": { action: "rename" } },
    }),
  ).toMatchObject({ ok: false, failure: { diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } } });
  expect(
    await h.command(CLIENT_A, id, {
      type: "answer_preview",
      questionId: "epoch-1:1",
      consent: true,
    }),
  ).toEqual({
    id: expect.any(String),
    ok: true,
    command: "answer_preview",
    data: { status: "taken" },
  });
  expect(answers).toEqual([
    { key: other, questionId: "epoch-1:1", answer: { consent: true } },
    { key: id, questionId: "epoch-1:1", answer: { consent: true } },
  ]);
  // The coordinator resolves it; the row stops showing it. No answer reached Pi.
  h.set.resolvePreview(call, "epoch-1:1");
  await vi.waitFor(() => expect(tab.state(id).openQuestions).toEqual([]));
  expect(h.stdin().some((record) => record.type === "answer_preview")).toBe(false);
  expect(h.piPrompts()).toEqual(["one"]);

  // A conversation with no child is asked too: the set holds the question, its idle view shows it,
  // a view built later (another tab's hydrate) shows it, and a child that starts receives it.
  const idle = { ...call, attachmentKey: other, epoch: "epoch-2", toolCallId: "call-2" };
  const idleAsked = { ...asked, questionId: "epoch-2:1" };
  expect(h.set.askPreview(idle, idleAsked)).toBe(true);
  open = { key: other, questionId: "epoch-2:1" };
  const shown = {
    kind: "preview",
    questionId: "epoch-2:1",
    toolCallId: "call-2",
    sessionId: other,
    placement: "chat",
    admission: asked.admission,
  };
  await vi.waitFor(() => expect(tab.state(other).openQuestions).toEqual([shown]));
  expect(tab.state(other).connection).not.toBe("running");
  const late = await openConversationTab(h.set, CLIENT_B);
  await late.subscribe(other);
  await vi.waitFor(() => expect(late.state(other).openQuestions).toEqual([shown]));
  await h.command(CLIENT_A, other, { type: "send", message: "wake" });
  await vi.waitFor(() => expect(tab.state(other).connection).toBe("running"));
  expect(tab.state(other).openQuestions).toEqual([shown]);
  expect(
    await h.command(CLIENT_A, other, {
      type: "answer_preview",
      questionId: "epoch-2:1",
      consent: false,
    }),
  ).toMatchObject({ ok: true, data: { status: "taken" } });
  h.set.resolvePreview(idle, "epoch-2:1");
  await vi.waitFor(() => expect(tab.state(other).openQuestions).toEqual([]));
  expect(late.state(other).openQuestions).toEqual([]);

  // A conversation whose policy refuses answer_preview is never asked.
  const reduced = await h.open(tab, { name: "reduced", route: "agent", policy: "reduced" });
  await h.command(CLIENT_A, reduced, { type: "send", message: "two" });
  await vi.waitFor(() => expect(tab.state(reduced).connection).toBe("running"));
  expect(h.set.askPreview({ ...call, attachmentKey: reduced }, asked)).toBe(false);
  expect(tab.state(reduced).openQuestions).toEqual([]);
});

test("a streamed call's preview type-error count reaches its row in the conversation the call's key names, and a clean paint's 0 clears it", async () => {
  const h = await appHarness({ scenario: { settleDelayMs: 30_000 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  const other = await h.open(tab, { name: "other", route: "agent" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  const call = { attachmentKey: id, invocationId: "inv-1", epoch: "epoch-1", toolCallId: "call-1" };

  h.set.previewTypeErrors(call, 3);
  await vi.waitFor(() =>
    expect(tab.state(id).previewTypeErrors).toEqual([{ toolCallId: "call-1", count: 3 }]),
  );
  h.set.previewTypeErrors(call, 1);
  await vi.waitFor(() =>
    expect(tab.state(id).previewTypeErrors).toEqual([{ toolCallId: "call-1", count: 1 }]),
  );
  // A tab that subscribes later reads it from the conversation's snapshot.
  const late = await openConversationTab(h.set, CLIENT_B);
  await late.subscribe(id);
  await vi.waitFor(() =>
    expect(late.state(id).previewTypeErrors).toEqual([{ toolCallId: "call-1", count: 1 }]),
  );
  // No tool call id, or a conversation with no running child: nothing shows.
  const { toolCallId: _toolCallId, ...anonymous } = call;
  h.set.previewTypeErrors(anonymous, 2);
  h.set.previewTypeErrors({ ...call, attachmentKey: other }, 2);
  h.set.previewTypeErrors({ ...call, attachmentKey: "terminal-session" }, 2);
  // A clean paint clears it.
  h.set.previewTypeErrors(call, 0);
  await vi.waitFor(() => expect(tab.state(id).previewTypeErrors).toEqual([]));
  await vi.waitFor(() => expect(late.state(id).previewTypeErrors).toEqual([]));
  expect(tab.state(other).previewTypeErrors).toEqual([]);
});

test("a cancel or an abort ends the conversation's questions when it arrives, so a send or a steer typed before each call's own abort reaches the host queue or Pi, not the stopped question", async () => {
  const questions = fakeQuestions();
  const h = await appHarness({ scenario: { settleDelayMs: 30_000 }, questions: () => questions });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  const attachmentId = () =>
    h.registry.attachmentIds.find(
      (attachment) => h.set.conversationForAttachment(attachment)?.conversationId === id,
    )!;
  // No abort signal reaches these held calls, as before the MCP cancellation arrives.
  const askBoth = async () => {
    const tools = conversationQuestionAsk({
      questions: () => questions,
      conversation: async () => h.set.conversationForAttachment(attachmentId()),
    });
    // Settled now: the Stop rejects it before the test awaits it.
    const choices = tools.askQuestions(DIRECTION, { toolCallId: "ask-choices" }).then(
      (result) => result,
      (error: Error) => error.name,
    );
    const form = tools.awaitProgram(
      { programId: "form", result: "number", placement: "dialog" },
      { toolCallId: "ask-form" },
    );
    await vi.waitFor(() => expect(questions.open(id)).toHaveLength(2));
    return { choices, form };
  };
  const stopped = async (asked: Awaited<ReturnType<typeof askBoth>>) => {
    expect(await asked.choices).toBe("AbortError");
    expect(await asked.form).toEqual({ status: "cancelled", reason: "aborted" });
    expect(questions.open(id)).toEqual([]);
  };

  // The application's cancel, then a send: it runs or waits as after any Stop.
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  let asked = await askBoth();
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({ ok: true });
  await stopped(asked);
  const sent = await h.command(CLIENT_A, id, { type: "send", message: "try this instead" });
  expect(sent).toMatchObject({ ok: true });
  await vi.waitFor(() =>
    expect([...h.piPrompts(), ...tab.state(id).queue.host]).toContain("try this instead"),
  );

  // Helm's Stop (abort), then a steer: it reaches Pi.
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  asked = await askBoth();
  expect(
    await h.command(CLIENT_A, id, { type: "abort" }, tab.state(id).contextToken),
  ).toMatchObject({ ok: true, command: "abort" });
  await stopped(asked);
  expect(
    await h.command(
      CLIENT_A,
      id,
      { type: "steer", message: "steer after Stop" },
      tab.state(id).contextToken,
    ),
  ).toMatchObject({ ok: true, command: "steer" });
  expect(
    h
      .stdin()
      .filter((record) => record.type === "steer")
      .map((record) => record.message),
  ).toEqual(["steer after Stop"]);
});

test("in an interactive generation run a send and a Helm steer answer the run's chat question; a prompt still refuses KST_PROGRAM_GENERATION_REFUSED, and so does a steer that arrives once the question is answered", async () => {
  let running: string | null = null;
  const questions = fakeQuestions();
  const h = await appHarness({
    programRun: (programId) => (programId === "orders" ? running : null),
    questions: () => questions,
  });
  const child = await h.set.ensureProgramChild("orders");
  const id = child.currentState().session!.id;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  running = "run-1";
  expect(await h.command(CLIENT_A, id, { type: "send", message: "queued first" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  const tools = conversationQuestionAsk({
    questions: () => questions,
    conversation: async () => ({ conversationId: id, origin: "app", ownerUserId: null }),
    boundProgram: {
      programId: "orders",
      run: () => (running === null ? null : { runId: running, interactive: true }),
    },
  });
  const ask = async (toolCallId: string) => {
    const held = tools.askQuestions(DIRECTION, { toolCallId });
    await vi.waitFor(() =>
      expect(questions.open(id)).toMatchObject([{ toolCallId, runId: "run-1" }]),
    );
    return { held };
  };
  let { held } = await ask("ask-1");
  expect(await h.command(CLIENT_A, id, { type: "send", message: "warm" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  expect(await held).toEqual({ status: "replied", text: "warm" });

  ({ held } = await ask("ask-2"));
  expect(
    await h.command(
      CLIENT_A,
      id,
      { type: "prompt", message: "a prompt" },
      tab.state(id).contextToken,
    ),
  ).toMatchObject({
    ok: false,
    failure: { diagnostic: { code: "KST_PROGRAM_GENERATION_REFUSED" } },
  });
  expect(
    await h.command(
      CLIENT_A,
      id,
      { type: "steer", message: "minimal" },
      tab.state(id).contextToken,
    ),
  ).toMatchObject({ ok: true, data: { disposition: "handled" } });
  expect(await held).toEqual({ status: "replied", text: "minimal" });

  // Another tab answered first: the set refuses a later steer, and the child one it already admitted.
  const busy = { ok: false, failure: { diagnostic: { code: "KST_PROGRAM_GENERATION_REFUSED" } } };
  expect(
    await h.command(CLIENT_A, id, { type: "steer", message: "late" }, tab.state(id).contextToken),
  ).toMatchObject(busy);
  expect(
    await child.command({
      id: "admitted",
      command: { type: "steer", message: "admitted" },
      expectedContextToken: tab.state(id).contextToken!,
    }),
  ).toMatchObject({
    ok: false,
    failure: { kind: "diagnostic", diagnostic: { code: "KST_PROGRAM_GENERATION_REFUSED" } },
  });
  expect(h.stdin().filter((record) => record.type === "steer")).toEqual([]);
  expect(tab.state(id).queue.host).toEqual(["queued first"]);
  expect(h.piPrompts()).toEqual([]);
});

test("cancel aborts the running turn and clears the host queue and Pi's queue", async () => {
  const h = await appHarness({ scenario: { settleDelayMs: 2_000 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await h.command(CLIENT_A, id, { type: "send", message: "two" });
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  expect(
    await h.command(
      CLIENT_A,
      id,
      { type: "follow_up", message: "later" },
      tab.state(id).contextToken,
    ),
  ).toMatchObject({ ok: true });
  await vi.waitFor(() =>
    expect(tab.state(id).queue).toEqual({ steering: [], followUp: ["later"], host: ["two"] }),
  );
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({
    ok: true,
    command: "cancel",
  });
  expect(tab.state(id).queue.host).toEqual([]);
  const types = h.stdin().map((record) => record.type);
  expect(types).toContain("clear_queue");
  expect(types).toContain("abort");
  await vi.waitFor(() =>
    expect(tab.state(id).queue).toEqual({ steering: [], followUp: [], host: [] }),
  );
  expect(h.piPrompts()).toEqual(["one"]);
  expect(h.runMarkers.queued(id)).toBe(0);
});

test("a send with whileRunning joins a running Pi turn through Pi's queue; with no turn to join it runs as its own turn", async () => {
  const h = await appHarness({ scenario: { settleDelayMs: 1_000 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "one" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  await settled(tab, id, 1);
  // The turn ended before this arrived (a client that still saw it running): a routed turn, nothing waits in Pi's queue.
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "two", whileRunning: "steer" }),
  ).toMatchObject({ ok: true, command: "send", data: { queued: false } });
  expect(h.piPrompts()).toEqual(["one", "two"]);
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "use bars", whileRunning: "steer" }),
  ).toMatchObject({ ok: true, command: "send", data: { queued: true } });
  expect(
    await h.command(CLIENT_A, id, {
      type: "send",
      message: "then a table",
      whileRunning: "follow-up",
    }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  await vi.waitFor(() =>
    expect(tab.state(id).queue).toEqual({
      steering: ["use bars"],
      followUp: ["then a table"],
      host: [],
    }),
  );
  expect(
    h.stdin().filter((record) => record.type === "steer" || record.type === "follow_up"),
  ).toEqual([
    expect.objectContaining({ type: "steer", message: "use bars" }),
    expect.objectContaining({ type: "follow_up", message: "then a table" }),
  ]);
  expect(h.piPrompts()).toEqual(["one", "two"]);
});

test("the sender of a turn's latest message decides its workspace placement: a panel steer allows it, an application steer refuses it", async () => {
  const h = await appHarness({ scenario: { settleDelayMs: 1_000 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "one" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"));
  const attachmentId = h.registry.attachmentIds.find(
    (attachment) => h.set.conversationForAttachment(attachment)?.conversationId === id,
  )!;
  const questions = withOpenQuestions(
    createProgramQuestions({
      ownerOf: () => null,
      programExists: async () => true,
      lower: resolveResultType,
      isEphemeral: () => false,
      endEphemeral: () => undefined,
      creatingConversation: async () => undefined,
    }),
  );
  const workspace = (toolCallId: string) =>
    conversationQuestionAsk({
      questions: () => questions,
      conversation: async () => h.set.conversationForAttachment(attachmentId),
    }).awaitProgram(
      { programId: "form", result: "number", placement: "workspace" },
      { toolCallId },
    );
  // The panel steers the application's turn: the panel sent its latest message.
  expect(
    await h.command(
      CLIENT_A,
      id,
      { type: "steer", message: "panel steer" },
      tab.state(id).contextToken,
    ),
  ).toMatchObject({ ok: true });
  const held = workspace("ask-panel");
  await vi.waitFor(() => expect(questions.open(id)).toMatchObject([{ placement: "workspace" }]));
  questions.cancel(questions.open(id)[0]!.questionId);
  expect(await held).toEqual({ status: "cancelled", reason: "user" });
  // The application steers it next: its page has no Helm workspace.
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "app steer", whileRunning: "steer" }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  await expect(workspace("ask-app")).rejects.toMatchObject({
    code: "KST_QUESTION_REQUEST_INVALID",
    repair: { params: { reason: "placement" } },
  });
  expect(questions.open(id)).toEqual([]);
});

test("a send during a classifier turn queues and, on classifier-then-agent, its dequeued turn reaches the classifier too", async () => {
  const held = heldOutcome(DONE);
  const h = await appHarness({ key: true, outcomes: [held.run, DONE] });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "builder", route: "classifier-then-agent" });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "orders table" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  await vi.waitFor(() => expect(h.classifierInputs).toHaveLength(1));
  // Steer has no Pi turn to join: it waits in the host queue as a send.
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "and a chart", whileRunning: "steer" }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  expect(tab.state(id).queue.host).toEqual(["and a chart"]);
  held.release();
  await vi.waitFor(() => expect(h.classifierInputs).toHaveLength(2), { timeout: 10_000 });
  expect(h.classifierInputs.map((input) => input.message)).toEqual(["orders table", "and a chart"]);
  expect(h.classifierInputs[1]).toMatchObject({
    route: "classifier-then-agent",
    target: { kind: "project" },
    sessionId: id,
  });
  await vi.waitFor(
    () => expect(tab.state(id)).toMatchObject({ classifierTurn: null, queue: { host: [] } }),
    { timeout: 10_000 },
  );
  expect(h.piPrompts()).toEqual([]);
});

test("a send to a program conversation during its generation run queues and runs once the run ends; other turns still refuse KST_PROGRAM_GENERATION_REFUSED", async () => {
  let running: string | null = null;
  const h = await appHarness({
    programRun: (programId) => (programId === "orders" ? running : null),
  });
  const child = await h.set.ensureProgramChild("orders");
  const id = child.currentState().session!.id;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  running = "run-1";
  expect(await h.command(CLIENT_A, id, { type: "send", message: "after the run" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  // The application's Steer and Follow-up never join the run's turn: they wait as sends.
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "steered", whileRunning: "steer" }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  expect(tab.state(id).queue.host).toEqual(["after the run", "steered"]);
  // The application's generate and the panel's prompt and steer are unchanged: busy while the run runs.
  for (const command of [
    { type: "prompt", message: "panel prompt" },
    { type: "steer", message: "panel steer" },
  ]) {
    expect(await h.command(CLIENT_A, id, command, tab.state(id).contextToken)).toMatchObject({
      ok: false,
      failure: { diagnostic: { code: "KST_PROGRAM_GENERATION_REFUSED" } },
    });
  }
  expect(h.piPrompts()).toEqual([]);
  running = null;
  expect(await h.set.releaseProgramChild("orders")).toBe(false);
  await vi.waitFor(() => expect(h.piPrompts()).toEqual(["after the run", "steered"]), {
    timeout: 10_000,
  });
  await vi.waitFor(
    () => expect(tab.state(id)).toMatchObject({ connection: "idle", queue: { host: [] } }),
    { timeout: 10_000 },
  );
});

test("a send's form values are checked on arrival and kept with it in the host queue", async () => {
  const plan = {
    suggestions: ["notes"],
    fields: [{ name: "title", kind: "text" }],
    fieldsDone: false,
    layoutAsked: false,
    pagesDone: false,
  };
  const fields: ClassifierTurnOutcome = {
    summary: "Asked: Name the new collection and its fields",
    trace: {},
    next: { kind: "pending" },
    pending: inputQuestion(
      "Name the new collection and its fields",
      collectionFieldsFormV1(plan, []),
      {
        format: 6,
        kind: "collection",
        fingerprint: { head: "create", draft: "clean", catalog: "c" },
        request: "notes",
        plan,
        step: "fields",
        existing: [],
        interpretations: [],
      },
    ),
  };
  let running: string | null = null;
  const h = await appHarness({
    key: true,
    outcomes: [fields, DONE],
    programRun: (programId) => (programId === "orders" ? running : null),
  });
  await h.classifierStores.routes.update((current) => ({ ...current, route: "classifier-only" }));
  // A first run launched the child and ended; its viewer keeps it.
  const child = await h.set.ensureProgramChild("orders");
  const id = child.currentState().session!.id;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  expect(await h.set.releaseProgramChild("orders")).toBe(false);
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "a notes collection" }),
  ).toMatchObject({ ok: true, data: { queued: false } });
  await vi.waitFor(
    () =>
      expect(
        tab
          .state(id)
          .messages.some(
            (message) => message.role === "custom" && message.customType === "karst-classifier",
          ),
      ).toBe(true),
    { timeout: 10_000 },
  );
  await vi.waitFor(() => expect(child.classifierTurnActive()).toBe(false));
  running = "run-1";
  await h.set.ensureProgramChild("orders");
  const values = { name: "My Notes", fields: [{ name: "title", kind: "text" }] };
  // Values that do not fit the open form refuse on arrival and never join the queue.
  expect(
    await h.command(CLIENT_A, id, {
      type: "send",
      message: "and a priority",
      classifierForm: { turnId: "classifier_1", values: { name: 1 } },
    }),
  ).toMatchObject({
    ok: false,
    failure: {
      diagnostic: {
        code: "KST_CLASSIFIER_ANSWER_REFUSED",
        repair: { params: { reason: "form-values" } },
      },
    },
  });
  expect(
    await h.command(CLIENT_A, id, {
      type: "send",
      message: "and a priority",
      classifierForm: { turnId: "classifier_1", values },
    }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  expect(tab.state(id).queue.host).toEqual(["and a priority"]);
  running = null;
  expect(await h.set.releaseProgramChild("orders")).toBe(false);
  await vi.waitFor(() => expect(h.classifierInputs).toHaveLength(2), { timeout: 10_000 });
  expect(h.classifierInputs[1]).toMatchObject({
    message: "and a priority",
    classifierForm: { turnId: "classifier_1", values },
    pending: { turnId: "classifier_1" },
  });
  await vi.waitFor(() => expect(tab.state(id).queue.host).toEqual([]));
});

test("a queued send whose form was replaced before it runs is refused form-values with its text, not run on the new form", async () => {
  const plan = {
    suggestions: ["notes"],
    fields: [{ name: "title", kind: "text" }],
    fieldsDone: false,
    layoutAsked: false,
    pagesDone: false,
  };
  const fields: ClassifierTurnOutcome = {
    summary: "Asked: Name the new collection and its fields",
    trace: {},
    next: { kind: "pending" },
    pending: inputQuestion(
      "Name the new collection and its fields",
      collectionFieldsFormV1(plan, []),
      {
        format: 6,
        kind: "collection",
        fingerprint: { head: "create", draft: "clean", catalog: "c" },
        request: "notes",
        plan,
        step: "fields",
        existing: [],
        interpretations: [],
      },
    ),
  };
  const held = heldOutcome(fields);
  const h = await appHarness({ key: true, outcomes: [fields, held.run] });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "builder", route: "classifier-then-agent" });
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "a notes collection" }),
  ).toMatchObject({ ok: true, data: { queued: false } });
  await vi.waitFor(() => expect(tab.state(id).classifierTurn).toBeNull(), { timeout: 10_000 });
  // A second turn asks a new form (classifier_2) while a send with classifier_1's values waits in the queue.
  expect(
    await h.command(CLIENT_A, id, { type: "send", message: "another collection" }),
  ).toMatchObject({ ok: true, data: { queued: false } });
  await vi.waitFor(() => expect(h.classifierInputs).toHaveLength(2));
  expect(
    await h.command(CLIENT_A, id, {
      type: "send",
      message: "and a priority",
      classifierForm: { turnId: "classifier_1", values: { name: "notes" } },
    }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  held.release();
  await vi.waitFor(
    () =>
      expect(JSON.stringify(tab.state(id).notices)).toContain(
        "A queued message was not sent (KST_CLASSIFIER_ANSWER_REFUSED",
      ),
    { timeout: 10_000 },
  );
  expect(JSON.stringify(tab.state(id).notices)).toContain("and a priority");
  expect(h.classifierInputs).toHaveLength(2);
  expect(tab.state(id).queue.host).toEqual([]);
});

test("a cancel on a program conversation during its run cancels the run and clears the host queue; abort still refuses KST_PROGRAM_GENERATION_REFUSED", async () => {
  let running: string | null = null;
  const cancelled: string[] = [];
  const h = await appHarness({
    programRun: (programId) => (programId === "orders" ? running : null),
    programRunCancel: async (programId) => {
      cancelled.push(programId);
      running = null;
    },
  });
  const child = await h.set.ensureProgramChild("orders");
  const id = child.currentState().session!.id;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  running = "run-1";
  expect(await h.command(CLIENT_A, id, { type: "send", message: "after the run" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  expect(tab.state(id).queue.host).toEqual(["after the run"]);
  expect(await h.command(CLIENT_A, id, { type: "abort" })).toMatchObject({
    ok: false,
    failure: { diagnostic: { code: "KST_PROGRAM_GENERATION_REFUSED" } },
  });
  expect(cancelled).toEqual([]);
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({
    ok: true,
    command: "cancel",
  });
  expect(cancelled).toEqual(["orders"]);
  await vi.waitFor(() => expect(tab.state(id).queue.host).toEqual([]));
  // The run's end drains nothing: the cancelled send never reaches Pi.
  expect(await h.set.releaseProgramChild("orders")).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(h.piPrompts()).toEqual([]);
});

/**
 * A real runner on the harness's Helm, wired as the runtime wires it: Stop's cancel and viewers'
 * claims are its own (`helmProgramRunPorts`). `settle` replaces the store's settlement, and
 * `sessions` wraps the runner's requests to Helm's children, which cross a structured clone.
 */
async function runnerHarness(options: {
  readonly scenario?: Record<string, unknown>;
  readonly settle?: (
    store: FsProgramGenerationStore,
  ) => ProgramGenerationPorts["generation"]["settle"];
  readonly sessions?: (helm: ProgramChildRequestV1) => ProgramChildRequestV1;
  /** As for `appHarness`: program chat turns and runs hold the writer, each begin awaiting this. */
  readonly writerHolds?: () => Promise<void> | undefined;
}) {
  let runner!: ProgramGeneration;
  const h = await appHarness({
    ...(options.scenario === undefined ? {} : { scenario: options.scenario }),
    ...(options.writerHolds === undefined
      ? {}
      : { programProjectSource: true, beginGate: options.writerHolds }),
    programRuns: (() => {
      const ports = helmProgramRunPorts(
        {
          runningRunId: (programId) => runner.runningRunId(programId),
          cancel: (request) => runner.cancel(request),
          beginTurn: (programId, claimId) => runner.beginTurn(programId, claimId),
          endTurn: (programId, claimId) => runner.endTurn(programId, claimId),
        },
        (_programId, error) => {
          throw error;
        },
      );
      return { programRunCancel: ports.cancel, programTurns: ports.turns };
    })(),
  });
  const lease = await acquireProjectMutationLease({
    root: h.root,
    karstDirectory: h.karstDirectory,
  });
  const store = new FsProgramGenerationStore(
    { root: h.root, karstDirectory: h.karstDirectory },
    lease,
    { programHead: async () => null, createCheck: permissiveCreateCheckForTest },
  );
  const generation: ProgramGenerationPorts["generation"] = {
    open: (id) => store.open(id),
    list: () => store.list(),
    reserve: (request) => store.reserve(request),
    startRun: (request) => store.startRun(request),
    recordSave: (...args) => store.recordSave(...args),
    interruptRunning: (diagnostic) => store.interruptRunning(diagnostic),
    exclusive: (id, operation) => store.exclusive(id, operation),
    settle: options.settle?.(store) ?? ((id, runId, request) => store.settle(id, runId, request)),
  };
  const questions = withOpenQuestions(
    createProgramQuestions({
      ownerOf: () => null,
      programExists: async () => true,
      lower: resolveResultType,
      isEphemeral: () => false,
      endEphemeral: () => undefined,
      creatingConversation: async () => undefined,
      runQuestionsChanged: (runId) => runner.runQuestionsChanged(runId),
    }),
  );
  let runs = 0;
  const children = crossingProgramChild(
    options.sessions?.(h.set.programChildRequest) ?? h.set.programChildRequest,
    new Set(),
  );
  runner = createProgramGeneration({
    service: { open: async () => null, persistence: () => "durable", ended: async () => null },
    generation,
    sessions: () => children,
    runQuestions: (runId) => questions.runCount(runId),
    mintRunId: () => `run-${String(++runs)}`,
    ids: {
      ended: () => null,
      runRefusal: () => null,
      ownerOf: () => null,
      recover: () => undefined,
      recoverNames: async () => undefined,
    } as unknown as ProgramIds,
  });
  const close = cleanup;
  cleanup = async () => {
    runner.close();
    questions.close();
    await h.close();
    await lease.close();
    await close?.();
  };
  await runner.recover();
  return { h, runner, store, questions };
}

test("Stop finds the run authoring claimed before Helm's child knows of it: the run settles cancelled and none runs", async () => {
  // The run's child is held starting, so Helm has no record of the run when Stop arrives.
  const starting = gate();
  const { h, runner, store } = await runnerHarness({
    sessions:
      (helm) =>
      (member, ...args) =>
        member === "hold"
          ? (starting.wait().then((): unknown => helm(member, ...args)) as never)
          : helm(member, ...args),
  });
  // A viewer opened the program's conversation earlier.
  const child = await h.set.ensureProgramChild("orders");
  const id = child.currentState().session!.id;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  expect(await h.set.releaseProgramChild("orders")).toBe(false);

  const started = runner.generate({
    origin: "application",
    programId: "orders",
    prompt: "orders table",
  });
  await vi.waitFor(() => expect(runner.runningRunId("orders")).toBe("run-1"));
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({
    ok: true,
    command: "cancel",
  });
  starting.open();
  expect(await started).toMatchObject({ ok: true, runId: "run-1" });
  await runner.idle();
  expect(runner.runningRunId("orders")).toBeNull();
  expect((await store.open("orders"))?.run).toMatchObject({ runId: "run-1", status: "cancelled" });
  expect(h.piPrompts()).toEqual([]);
});

test("every program child request and its answer cross a structured clone; the turn's settlement carries Pi's error", async () => {
  let writerTaken = true;
  const { h } = await runnerHarness({
    scenario: { stopReason: "error" },
    writerHolds: () => (writerTaken ? Promise.reject(new Error("the writer is taken")) : undefined),
  });
  const crossed = new Set<string>();
  const child = crossingProgramChild(h.set.programChildRequest, crossed);
  const { state } = await child("hold", "orders");
  expect(state).toMatchObject({ connection: "idle" });
  // A refusal is an error in Helm; its code and message cross as data.
  const { refusal } = await child("holdWriter", "orders");
  expect(refusal).toEqual({
    code: expect.stringMatching(/^KST_[A-Z0-9_]+$/),
    message: expect.stringContaining("the writer is taken"),
  });
  writerTaken = false;
  expect(await child("holdWriter", "orders")).toMatchObject({ refusal: null });
  const turn = new AbortController();
  expect(
    await child(
      "classifierTurn",
      "orders",
      {
        mode: "generation",
        requestId: "program-generation-run-x",
        runId: "run-x",
        prompt: "orders table",
        generation: {
          kind: "generate",
          origin: "application",
          instructions: "orders table",
          runLine: PROGRAM_GENERATION_CANNOT_ASK,
        },
      },
      turn.signal,
    ),
  ).toMatchObject({ step: { kind: "pi" } });
  turn.abort();
  expect(
    await child("awaitClassifierReply", "orders", { runId: "run-x", turnId: "t" }, turn.signal),
  ).toMatchObject({ reply: null });
  expect(
    await child("routedCommand", "orders", {
      id: "program-generation-run-x",
      command: { type: "prompt", message: "orders table" },
      ...(state.contextToken === null ? {} : { expectedContextToken: state.contextToken }),
    }),
  ).toMatchObject({ response: { ok: true } });
  expect(await child("turnsIdle", "orders")).toMatchObject({ piError: "Pi reported an error" });
  expect(await child("abortTurn", "orders")).toHaveProperty("state");
  expect(await child("releaseWriter", "orders")).toHaveProperty("state");
  await child("release", "orders");
  expect([...crossed].sort()).toEqual([...PROGRAM_CHILD_MEMBERS].sort());
  // No run holds the child any more: a member that reaches it refuses.
  await expect(child("turnsIdle", "orders")).rejects.toThrow("no generation run holds");
});

test("a run that never reaches its child still releases the sends its claim made wait, also after a Stop cleared them", async () => {
  // The run's child never starts: its start fails once the test opens `starting`.
  const starting = gate();
  const { h, runner } = await runnerHarness({
    sessions:
      (helm) =>
      (member, ...args) =>
        member === "hold"
          ? (starting.wait().then(() => {
              throw new Error("the child could not start");
            }) as never)
          : helm(member, ...args),
  });
  const child = await h.set.ensureProgramChild("orders");
  const id = child.currentState().session!.id;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  expect(await h.set.releaseProgramChild("orders")).toBe(false);

  const started = runner.generate({
    origin: "application",
    programId: "orders",
    prompt: "orders table",
  });
  await vi.waitFor(() => expect(runner.runningRunId("orders")).toBe("run-1"));
  // The run's claim refuses the send's, so the send waits for the run.
  expect(await h.command(CLIENT_A, id, { type: "send", message: "before" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  // Stop cancels the run and clears the queue.
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(tab.state(id).queue.host).toEqual([]));
  starting.open();
  expect(await started).toMatchObject({ ok: true, runId: "run-1" });
  await runner.idle();
  expect(runner.runningRunId("orders")).toBeNull();
  // The run's end released the wait: the next send runs at once.
  expect(await h.command(CLIENT_A, id, { type: "send", message: "after" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  await vi.waitFor(() => expect(h.piPrompts()).toEqual(["after"]), { timeout: 10_000 });
});

test("Stop during an interactive run's question aborts it, settles the run cancelled and clears the host queue, also while an earlier settlement writes slowly", async () => {
  // run-1's settlement lands unconfirmed until the slow phase (written, then a write fault), so it
  // stays pending while run-2 runs; then its retried write waits for `slow`.
  let firstRun: "failing" | "slow" = "failing";
  const slow = gate();
  const { h, runner, store, questions } = await runnerHarness({
    scenario: { settleDelayMs: 1_500 },
    settle: (store) => async (id, runId, request) => {
      if (runId === "run-1" && firstRun === "failing") {
        await store.settle(id, runId, request).catch(() => undefined);
        throw new ProgramGenerationStoreError("write-failed", "injected write fault", {
          programId: id,
        });
      }
      if (runId === "run-1") await slow.wait();
      return store.settle(id, runId, request);
    },
  });

  // run-1 ends unsaved and its settlement is unconfirmed: pending, retried by every later start and cancel.
  expect(
    await runner.generate({ origin: "application", programId: "orders", prompt: "orders table" }),
  ).toMatchObject({ ok: true, runId: "run-1" });
  await runner.idle();
  expect(await runner.status({ programId: "orders" })).toMatchObject({
    run: { runId: "run-1", status: "failed" },
    generationUnavailable: { code: "KST_PROGRAM_GENERATION_RECORD_UNREADABLE" },
  });

  const started = await runner.generate({
    origin: "application",
    programId: "orders",
    prompt: "a refund form",
    interactive: true,
  });
  expect(started).toMatchObject({ ok: true, runId: "run-2" });
  const id = (await h.set.ensureProgramChild("orders")).currentState().session!.id;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  await vi.waitFor(() => expect(h.piPrompts()).toHaveLength(2), { timeout: 10_000 });
  // Pi's await_program call during the run; Pi's abort cancels the call, as its MCP extension does.
  const call = new AbortController();
  const asked = conversationQuestionAsk({
    questions: () => questions,
    conversation: async () => ({ conversationId: id, origin: "app", ownerUserId: null }),
    boundProgram: { programId: "orders", run: () => runner.activeRun("orders") },
  }).awaitProgram({ programId: "form", result: "number" }, { toolCallId: "ask-1" }, call.signal);
  await vi.waitFor(() => expect(questions.open(id)).toMatchObject([{ runId: "run-2" }]));
  expect(await runner.status({ programId: "orders" })).toMatchObject({ asking: true });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "after the run" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });

  firstRun = "slow";
  const stopped = h.command(CLIENT_A, id, { type: "cancel" });
  await vi.waitFor(() => expect(h.stdin().some((record) => record.type === "abort")).toBe(true), {
    timeout: 10_000,
  });
  call.abort();
  expect(await asked).toEqual({ status: "cancelled", reason: "aborted" });
  // run-2's turn ends while the cancel still writes run-1's pending settlement.
  await vi.waitFor(
    async () =>
      expect((await store.open("orders"))?.run).toMatchObject({
        runId: "run-2",
        status: "cancelled",
      }),
    { timeout: 10_000 },
  );
  slow.open();
  expect(await stopped).toMatchObject({ ok: true, command: "cancel" });
  await runner.idle();
  expect(await runner.status({ programId: "orders" })).toMatchObject({
    asking: false,
    run: { runId: "run-2", status: "cancelled" },
  });
  expect(questions.open(id)).toEqual([]);
  await vi.waitFor(() => expect(tab.state(id).queue.host).toEqual([]));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(h.piPrompts()).not.toContain("after the run");
});

test("a restart restores the host queue: the idle view shows it and the next start runs it first", async () => {
  const first = await appHarness({ scenario: { settleDelayMs: 60_000 } });
  const tab = await openConversationTab(first.set, CLIENT_A);
  const id = await first.open(tab, { name: "support", route: "agent" });
  await first.command(CLIENT_A, id, { type: "send", message: "one" });
  await first.command(CLIENT_A, id, { type: "send", message: "two" });
  await first.command(CLIENT_A, id, { type: "send", message: "three" });
  expect(tab.state(id).queue.host).toEqual(["two", "three"]);
  // The service stops with the queue held: the marker keeps the count, the queue file the text.
  await first.close();
  const markers = readFileSync(
    join(first.karstDirectory, "state", "browser-helm-runs.json"),
    "utf8",
  );
  expect(JSON.parse(markers)).toMatchObject({ queued: { [id]: 2 } });
  expect(markers).not.toContain("two");

  cleanup = undefined;
  const second = await appHarness({ root: first.root, scenario: { settleDelayMs: 200 } });
  const restored = await openConversationTab(second.set, CLIENT_A);
  await restored.subscribe(id);
  expect(restored.state(id)).toMatchObject({
    connection: "idle",
    queue: { host: ["two", "three"] },
  });
  // The next start runs the restored sends in order before the new one; the log keeps the first service's prompts.
  const prior = second.piPrompts().length;
  expect(await second.command(CLIENT_A, id, { type: "send", message: "again" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  await vi.waitFor(
    () => expect(second.piPrompts().slice(prior)).toEqual(["two", "three", "again"]),
    { timeout: 15_000 },
  );
  await vi.waitFor(() => expect(second.runMarkers.queued(id)).toBe(0));
  expect(
    restored
      .state(id)
      .notices.filter((notice) => notice.kind === "notify" && notice.level !== "info"),
  ).toEqual([]);
});

test("a dequeued send leaves the stored queue only once the run marker records its turn", async () => {
  // What the store holds each time a conversation's marker becomes active: a crash before that
  // point restores the send, a crash after it reports the interrupted turn.
  const stored: string[][] = [];
  const h = await appHarness({
    scenario: { settleDelayMs: 500 },
    onMarkActive: (sessionId, markers) => {
      if (markers.has(sessionId)) return;
      const queue = markers.readQueue(
        sessionId,
        (value) => (value as { request: { command: { message: string } } }).request.command.message,
      );
      stored.push(queue.kind === "entries" ? [...queue.entries] : ["lost"]);
    },
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "two" })).toMatchObject({
    data: { queued: true },
  });
  await settled(tab, id, 2);
  expect(stored).toEqual([[], ["two"]]);
  await vi.waitFor(() => expect(h.runMarkers.queued(id)).toBe(0));
});

test("a restart that cannot read the stored host queue says how many messages were lost", async () => {
  const first = await appHarness({ scenario: { settleDelayMs: 60_000 } });
  const tab = await openConversationTab(first.set, CLIENT_A);
  const id = await first.open(tab, { name: "support", route: "agent" });
  for (const message of ["one", "two", "three"])
    await first.command(CLIENT_A, id, { type: "send", message });
  await first.close();
  const queues = join(first.karstDirectory, "state", "browser-helm-queues");
  const [stored] = readdirSync(queues);
  writeFileSync(join(queues, stored!), "{");

  cleanup = undefined;
  const second = await appHarness({ root: first.root });
  const restored = await openConversationTab(second.set, CLIENT_A);
  await restored.subscribe(id);
  expect(restored.state(id)).toMatchObject({ connection: "idle", queue: { host: [] } });
  expect(restored.state(id).notices).toEqual(
    expect.arrayContaining([
      {
        kind: "notify",
        level: "warning",
        message: "2 queued messages were lost when the project service restarted",
      },
    ]),
  );
  // The next start says it once more in the live view, then forgets the count.
  expect(await second.command(CLIENT_A, id, { type: "send", message: "again" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  await vi.waitFor(() => expect(second.runMarkers.queued(id)).toBe(0));
  await vi.waitFor(() => expect(second.piPrompts()).toContain("again"));
  expect(readdirSync(queues)).toEqual([]);
});

// ---------------------------------------------------------------------------------------------
// Changed instructions, cancel and the host queue's edges
// ---------------------------------------------------------------------------------------------

const promptOf = (h: Awaited<ReturnType<typeof appHarness>>, launch: number) => h.prompts[launch];
/** The records `tab` received for `id` that would show the chat as ended or replaced by another child. */
const endings = (tab: ConversationTab, id: string) =>
  tab.records.filter(
    (record) =>
      record.conversationId === id && record.kind === "action" && record.action.type === "ended",
  );
const incarnations = (tab: ConversationTab, id: string, after: number) =>
  new Set(
    tab.records
      .slice(after)
      .filter((record) => record.conversationId === id)
      .map((record) => record.incarnation),
  );

test("a send queued before an instructions change runs on the new prompt; later turns keep it", async () => {
  const h = await appHarness({ scenario: { settleDelayMs: 800 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent", instructions: "OLD" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  expect(await h.open(tab, { name: "support", instructions: "NEW" })).toBe(id);
  expect(await h.command(CLIENT_A, id, { type: "send", message: "two" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  await settled(tab, id, 2);
  expect(h.piPrompts()).toEqual(["one", "two"]);
  expect(h.launches.map((_, launch) => promptOf(h, launch))).toEqual([
    "APPLICATION PROMPT\n## Application instructions\nOLD",
    "APPLICATION PROMPT\n## Application instructions\nNEW",
  ]);
  await h.command(CLIENT_A, id, { type: "send", message: "three" });
  await settled(tab, id, 3);
  expect(h.launches).toHaveLength(2);
});

test("the instructions restart keeps the live child: a send during it queues, nothing ends, no second child starts", async () => {
  const restart = gate();
  const h = await appHarness({
    scenario: { settleDelayMs: 100 },
    launchGate: (launch) => (launch === 2 ? restart.wait() : undefined),
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent", instructions: "OLD" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await settled(tab, id, 1);
  const before = tab.records.length;
  await h.open(tab, { name: "support", instructions: "NEW" });
  const two = h.command(CLIENT_A, id, { type: "send", message: "two" });
  await restart.reached;
  // The old Pi is gone and the new one not yet launched: the chat is still this child's.
  await vi.waitFor(() =>
    expect(h.spawned[0]!.exitCode !== null || h.spawned[0]!.signalCode !== null).toBe(true),
  );
  const three = h.command(CLIENT_A, id, { type: "send", message: "three" });
  restart.open();
  expect(await two).toMatchObject({ ok: true, data: { queued: false } });
  expect(await three).toMatchObject({ ok: true, data: { queued: true } });
  await settled(tab, id, 3);
  expect(h.piPrompts()).toEqual(["one", "two", "three"]);
  expect(h.launches).toHaveLength(2);
  expect(promptOf(h, 1)).toBe("APPLICATION PROMPT\n## Application instructions\nNEW");
  expect(endings(tab, id)).toEqual([]);
  expect(
    tab
      .state(id)
      .notices.filter(
        (notice) => notice.kind === "session-ended" || notice.kind === "command-refused",
      ),
  ).toEqual([]);
  expect(incarnations(tab, id, before).size).toBe(1);
  // The writer hold spans the restart and the queued turn.
  await vi.waitFor(() =>
    expect(h.turns).toEqual([`begin ${id}`, `end ${id}`, `begin ${id}`, `end ${id}`]),
  );
});

test("cancel during a send's Pi start refuses that send KST_SEND_CANCELLED; nothing reaches Pi and the next send runs", async () => {
  const start = gate();
  const h = await appHarness({ launchGate: (launch) => (launch === 1 ? start.wait() : undefined) });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  const sending = h.command(CLIENT_A, id, { type: "send", message: "one" });
  await start.reached;
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({
    ok: true,
    command: "cancel",
  });
  start.open();
  expect(await sending).toMatchObject({
    ok: false,
    failure: {
      kind: "diagnostic",
      diagnostic: {
        code: "KST_SEND_CANCELLED",
        fault: "user",
        repair: { id: "resend-prompt", params: {} },
      },
    },
  });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "again" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  await settled(tab, id, 1);
  expect(h.piPrompts()).toEqual(["again"]);
});

test("cancel during the instructions restart or the writer hold's entry refuses the send KST_SEND_CANCELLED", async () => {
  const restart = gate();
  const hold = gate();
  let holding = false;
  const h = await appHarness({
    scenario: { settleDelayMs: 50 },
    launchGate: (launch) => (launch === 2 ? restart.wait() : undefined),
    beginGate: () => (holding ? hold.wait() : undefined),
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent", instructions: "OLD" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  await settled(tab, id, 1);
  await h.open(tab, { name: "support", instructions: "NEW" });
  const restarting = h.command(CLIENT_A, id, { type: "send", message: "during restart" });
  await restart.reached;
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({ ok: true });
  restart.open();
  expect(await restarting).toMatchObject({
    ok: false,
    failure: { diagnostic: { code: "KST_SEND_CANCELLED" } },
  });
  // The restart itself completed: the chat runs on the new prompt.
  await vi.waitFor(() => expect(tab.state(id).connection).toBe("idle"));
  expect(promptOf(h, 1)).toBe("APPLICATION PROMPT\n## Application instructions\nNEW");

  await vi.waitFor(() => expect(h.turns.at(-1)).toBe(`end ${id}`));
  holding = true;
  const entering = h.command(CLIENT_A, id, { type: "send", message: "during hold" });
  await hold.reached;
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({ ok: true });
  hold.open();
  expect(await entering).toMatchObject({
    ok: false,
    failure: { diagnostic: { code: "KST_SEND_CANCELLED" } },
  });
  // The hold taken for the cancelled send is released.
  await vi.waitFor(() => expect(h.turns.at(-1)).toBe(`end ${id}`));
  expect(h.piPrompts()).toEqual(["one"]);
});

test("cancel drops a send already taken off the queue silently; it counted toward the queue until it reached Pi", async () => {
  const restart = gate();
  const h = await appHarness({
    scenario: { settleDelayMs: 600 },
    launchGate: (launch) => (launch === 2 ? restart.wait() : undefined),
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent", instructions: "OLD" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "two" })).toMatchObject({
    data: { queued: true },
  });
  await h.open(tab, { name: "support", instructions: "NEW" });
  // "one" settles, "two" is dequeued and waits for the restart that applies the new instructions.
  await restart.reached;
  expect(tab.state(id).queue.host).toEqual([]);
  expect(h.runMarkers.queued(id)).toBe(1);
  const three = h.command(CLIENT_A, id, { type: "send", message: "three" });
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({ ok: true });
  restart.open();
  expect(await three).toMatchObject({
    ok: false,
    failure: { diagnostic: { code: "KST_SEND_CANCELLED" } },
  });
  await vi.waitFor(() =>
    expect(tab.state(id)).toMatchObject({ connection: "idle", queue: { host: [] } }),
  );
  await vi.waitFor(() => expect(h.runMarkers.queued(id)).toBe(0));
  expect(h.piPrompts()).toEqual(["one"]);
  expect(
    tab.state(id).notices.filter((notice) => notice.kind === "notify" && notice.level === "error"),
  ).toEqual([]);
});

test("a queued send refused when dequeued leaves one notice with its diagnostic and whole text; the queue is bounded", async () => {
  // "one" stays running until the 33 sends and the route change below have landed: under load they
  // take about half a second, and a send dequeued before the route change would run, not refuse.
  const h = await appHarness({ scenario: { settleDelayMs: 4_000 } });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  await h.command(CLIENT_A, id, { type: "send", message: "one" });
  const long = `two ${"x".repeat(10_000)}`;
  expect(await h.command(CLIENT_A, id, { type: "send", message: long })).toMatchObject({
    data: { queued: true },
  });
  for (let index = 2; index <= 32; index += 1) {
    expect(
      await h.command(CLIENT_A, id, { type: "send", message: `queued ${String(index)}` }),
    ).toMatchObject({ data: { queued: true } });
  }
  expect(await h.command(CLIENT_A, id, { type: "send", message: "overflow" })).toMatchObject({
    ok: false,
    failure: {
      diagnostic: {
        code: "KST_HELM_COMMAND_REFUSED",
        repair: { params: { reason: "transition-busy", command: "send" } },
      },
    },
  });
  expect(h.runMarkers.queued(id)).toBe(32);
  // The route changes to one that cannot run without a key: the dequeued send is refused.
  await h.open(tab, { name: "support", route: "classifier-only" });
  await vi.waitFor(
    () =>
      expect(tab.state(id).notices).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "notify",
            level: "error",
            message: expect.stringContaining("KST_CLASSIFIER_UNAVAILABLE"),
          }),
        ]),
      ),
    { timeout: 15_000 },
  );
  const notice = tab
    .state(id)
    .notices.find((item) => item.kind === "notify" && item.message.includes(long));
  expect(notice).toBeDefined();
  // That refusal is not noticed twice.
  expect(
    tab
      .state(id)
      .notices.filter(
        (item) => item.kind === "command-refused" && item.requestId?.startsWith("host-queue-"),
      ),
  ).toEqual([]);
  expect(await h.command(CLIENT_A, id, { type: "cancel" })).toMatchObject({ ok: true });
  expect(h.piPrompts()).toEqual(["one"]);
});

test.each(["helm", "application"] as const)(
  "a %s chat's programs list the live programs it created: idle and live views follow, a starting child keeps the list, an older read never wins",
  async (owner) => {
    const reads: { conversationId: string; resolve: (ids: string[]) => void }[] = [];
    let immediate: string[] | undefined;
    const h = await appHarness({
      createdPrograms: (conversationId) =>
        immediate !== undefined
          ? Promise.resolve(immediate)
          : new Promise((resolve) => {
              reads.push({ conversationId, resolve });
            }),
    });
    const tab = await openConversationTab(h.set, CLIENT_A);
    immediate = [];
    const id =
      owner === "application"
        ? await h.open(tab, { name: "support", route: "agent" })
        : await h.createDevelopment(tab);
    // The idle view (no child) follows creates.
    immediate = ["orders"];
    h.programsChanged(id, []);
    await vi.waitFor(() => expect(tab.state(id).programs).toEqual(["orders"]));
    // The first send starts the child: no snapshot or record shows an empty list meanwhile.
    const before = tab.records.length;
    await h.command(CLIENT_A, id, { type: "send", message: "one" });
    await settled(tab, id, 1);
    const shown = tab.records
      .slice(before)
      .filter((record) => record.conversationId === id && record.kind === "snapshot");
    expect(shown.length).toBeGreaterThan(0);
    for (const record of shown)
      if (record.kind === "snapshot") expect(record.state.programs).toEqual(["orders"]);
    expect(tab.state(id).programs).toEqual(["orders"]);
    // The live child follows creates and ends.
    immediate = ["refunds"];
    h.programsChanged(id, []);
    await vi.waitFor(() => expect(tab.state(id).programs).toEqual(["refunds"]));

    // Two overlapping reads of the live child: the older one answers last and is discarded.
    immediate = undefined;
    h.programsChanged(id, []);
    h.programsChanged(id, []);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1]!.resolve(["orders", "refunds"]);
    await vi.waitFor(() => expect(tab.state(id).programs).toEqual(["orders", "refunds"]));
    reads[0]!.resolve(["orders"]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tab.state(id).programs).toEqual(["orders", "refunds"]);
    // The bound is the reducer's: at most 256 entries.
    immediate = Array.from({ length: 300 }, (_, index) => `p${String(index).padStart(3, "0")}`);
    h.programsChanged(id, []);
    await vi.waitFor(() => expect(tab.state(id).programs).toHaveLength(256));
  },
);

// ---------------------------------------------------------------------------------------------
// Program conversations
// ---------------------------------------------------------------------------------------------

test("the program create kind mints one linked conversation without starting Pi; a send starts it there; unknown and ended programs refuse", async () => {
  let ended: "discarded" | null = null;
  const h = await appHarness({
    programEnded: async (programId) => (programId === "orders" ? ended : null),
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const [first, second] = await Promise.all([
    h.set.create(CLIENT_A, { id: "program-1", kind: "program", programId: "orders" }),
    h.set.create(CLIENT_B, { id: "program-2", kind: "program", programId: "orders" }),
  ]);
  if (!first.ok) throw new Error(JSON.stringify(first));
  // Two mounts of one program share its conversation.
  expect(second).toEqual(first);
  const id = first.conversationId;
  expect(h.links.get("orders")).toEqual({ sessionId: id });
  expect(h.conversations.row(id)).toMatchObject({ id, owner: "program" });
  expect(h.launches).toEqual([]);
  await tab.subscribe(id);
  expect(tab.state(id)).toMatchObject({ messages: [], session: { id } });
  // Opening again returns the linked conversation.
  expect(
    await h.set.create(CLIENT_A, { id: "program-3", kind: "program", programId: "orders" }),
  ).toEqual(first);

  // A send is a chat turn on that conversation: Pi starts on the minted id and the link gains its file.
  expect(await h.command(CLIENT_A, id, { type: "send", message: "add a chart" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  expect(h.launches).toHaveLength(1);
  expect(h.flag(h.launches[0]!, "--session-id")).toBe(id);
  await settled(tab, id, 1);
  expect(h.links.get("orders")).toMatchObject({ sessionId: id, path: expect.stringContaining(id) });
  expect(h.piPrompts()).toEqual(["add a chart"]);
  // Without agent.programChatProjectSource a program chat turn holds no writer.
  expect(h.turns).toEqual([]);

  expect(
    await h.set.create(CLIENT_A, { id: "program-4", kind: "program", programId: "missing" }),
  ).toMatchObject({
    ok: false,
    error: {
      code: "KST_PROGRAM_HEAD_CONFLICT",
      repair: {
        id: "refresh-program-head",
        params: { reason: "missing", programId: "missing" },
      },
    },
  });
  ended = "discarded";
  expect(
    await h.set.create(CLIENT_A, { id: "program-5", kind: "program", programId: "orders" }),
  ).toMatchObject({
    ok: false,
    error: {
      code: "KST_PROGRAM_ENDED",
      repair: { params: { reason: "discarded", programId: "orders" } },
    },
  });
  expect(await h.command(CLIENT_A, id, { type: "send", message: "too late" })).toMatchObject({
    ok: false,
    failure: { diagnostic: { code: "KST_PROGRAM_ENDED" } },
  });
});

test("a program chat whose linked file is gone (moved aside with an unreadable index) starts by its id and is relinked", async () => {
  const h = await appHarness();
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = globalThis.crypto.randomUUID();
  const gone = join(h.karstDirectory, "state", "conversations", `2026-10-01_${id}.jsonl`);
  h.links.set("orders", { sessionId: id, path: gone });
  const created = await h.set.create(CLIENT_A, {
    id: "program-1",
    kind: "program",
    programId: "orders",
  });
  expect(created).toMatchObject({ ok: true, conversationId: id });
  await tab.subscribe(id);
  expect(await h.command(CLIENT_A, id, { type: "send", message: "add a chart" })).toMatchObject({
    ok: true,
  });
  expect(h.flag(h.launches[0]!, "--session-id")).toBe(id);
  await settled(tab, id, 1);
  const relinked = h.links.get("orders")!;
  expect(relinked).toMatchObject({ sessionId: id, path: expect.stringContaining(id) });
  expect(relinked.path).not.toBe(gone);
});

test("an unreadable program record refuses the program create kind coded and mints no conversation over its link", async () => {
  const h = await appHarness({ unreadable: "broken" });
  const refused = await h.set.create(CLIENT_A, {
    id: "program-1",
    kind: "program",
    programId: "broken",
  });
  expect(refused).toMatchObject({
    ok: false,
    error: { fault: "system", code: expect.stringMatching(/^KST_[A-Z0-9_]+$/u) },
  });
  expect(h.links.has("broken")).toBe(false);
  expect(h.conversations.rows().filter((row) => row.owner === "program")).toEqual([]);
  expect(h.launches).toEqual([]);
});

test("a send queued during the program's run and dequeued after the program ended is refused KST_PROGRAM_ENDED with its text in a notice", async () => {
  let running: string | null = null;
  let ended: "discarded" | null = null;
  const h = await appHarness({
    programRun: (programId) => (programId === "orders" ? running : null),
    programEnded: async (programId) => (programId === "orders" ? ended : null),
  });
  const created = await h.set.create(CLIENT_A, {
    id: "program-1",
    kind: "program",
    programId: "orders",
  });
  if (!created.ok) throw new Error(JSON.stringify(created));
  const id = created.conversationId;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  running = "run-1";
  expect(await h.command(CLIENT_A, id, { type: "send", message: "after the run" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  // The program ends with its run; the run's release drains the queue.
  ended = "discarded";
  running = null;
  expect(await h.set.releaseProgramChild("orders")).toBe(false);
  await vi.waitFor(
    () =>
      expect(tab.state(id).notices).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "notify",
            level: "error",
            message: expect.stringMatching(/KST_PROGRAM_ENDED[^]*after the run/u),
          }),
        ]),
      ),
    { timeout: 10_000 },
  );
  expect(tab.state(id).queue.host).toEqual([]);
  expect(h.piPrompts()).toEqual([]);
});

test("a program chat turn's origin decides its placements", async () => {
  const h = await appHarness({ scenario: { settleDelayMs: 300 } });
  const created = await h.set.create(CLIENT_A, {
    id: "program-1",
    kind: "program",
    programId: "orders",
  });
  if (!created.ok) throw new Error(JSON.stringify(created));
  const id = created.conversationId;
  const tab = await openConversationTab(h.set, CLIENT_A);
  await tab.subscribe(id);
  await h.command(CLIENT_A, id, { type: "send", message: "from the application" });
  const child = await h.set.ensureProgramChild("orders");
  const attachmentId = child.currentAttachmentId()!;
  expect(h.set.conversationForAttachment(attachmentId)).toMatchObject({
    conversationId: id,
    origin: "app",
    binding: { owner: "program", boundProgram: "orders", policy: { preset: "program" } },
  });
  await settled(tab, id, 1);
  // A panel prompt is a panel-origin turn.
  expect(
    await h.command(
      CLIENT_A,
      id,
      { type: "prompt", message: "from the panel" },
      tab.state(id).contextToken,
    ),
  ).toMatchObject({ ok: true });
  expect(h.set.conversationForAttachment(attachmentId)).toMatchObject({
    conversationId: id,
    origin: "panel",
  });
  await settled(tab, id, 2);
});

// ---------------------------------------------------------------------------------------------
// App requests: a turn's `app_observe` call runs in the document that sent the turn's message
// ---------------------------------------------------------------------------------------------

const CLIENT_C = "pbc1_cccccccccccccccccccccccccccccccc";
const CLIENT_D = "pbc1_dddddddddddddddddddddddddddddddd";
const OBSERVE: AppRequestV1 = {
  kind: "observe",
  intent: "List the second page of orders",
  route: "/orders?page=2",
};
/** A document's command for a request that is not its to answer. */
const NOT_HEARD = {
  ok: false,
  failure: { kind: "diagnostic", diagnostic: { code: "KST_HELM_COMMAND_REFUSED" } },
};
/** How a call ended: its refusal's reason and message, or `ended`. */
const endOf = (result: AppRequestResultV1) =>
  result.outcome === "ok"
    ? result.ended
    : `${result.diagnostics[0].repair.params.reason}: ${result.diagnostics[0].message}`;
const observed = (result: AppRequestResultV1) => {
  if (result.outcome !== "ok") throw new Error(endOf(result));
  return result.page.snapshotId;
};

/** Application chats whose turns stay running, over the documents `feed` counts as pages. */
async function appRequests(
  feed: Set<string>,
  options: NonNullable<Parameters<typeof appHarness>[0]> = {},
) {
  const ports = pagePort();
  const h = await appHarness({
    scenario: { settleDelayMs: 60_000 },
    pageContext: ports.port,
    feedClients: () => feed,
    ...options,
  });
  const attachmentOf = (id: string) =>
    h.registry.attachmentIds.find(
      (attachment) => h.set.conversationForAttachment(attachment)?.conversationId === id,
    )!;
  /** The request `tab` shows open in `id`, once it shows one for `clientId`. */
  const opened = async (tab: ConversationTab, id: string, clientId = tab.clientId) => {
    await vi.waitFor(() =>
      expect(tab.state(id).appRequests.map((open) => open.clientId)).toEqual([clientId]),
    );
    return tab.state(id).appRequests[0]!;
  };
  const actions = (tab: ConversationTab, id: string) =>
    tab.records.flatMap((record) =>
      record.conversationId === id &&
      record.kind === "action" &&
      (record.action.type === "app-request-opened" || record.action.type === "app-request-closed")
        ? [record.action]
        : [],
    );
  /** A send from `tab` that starts `id`'s turn. */
  const running = async (tab: ConversationTab, id: string, body: Record<string, unknown> = {}) => {
    expect(
      await h.command(tab.clientId, id, { type: "send", message: "look at it", ...body }),
    ).toMatchObject({ ok: true, data: { queued: false } });
    await vi.waitFor(() => expect(tab.state(id).connection).toBe("running"), { timeout: 15_000 });
  };
  return { ...h, ports, attachmentOf, opened, actions, running };
}

test("an app_observe call runs in the document that sent the turn's message: only it is heard, its snapshot is received and rendered, and the newest four are kept in memory", async () => {
  const h = await appRequests(new Set([CLIENT_A, CLIENT_B]));
  const tab = await openConversationTab(h.set, CLIENT_A);
  const other = await openConversationTab(h.set, CLIENT_B);
  const id = await h.open(tab, { name: "support", route: "agent" });
  await other.subscribe(id);
  h.carrierOpened(CLIENT_A, "tab-a");
  h.carrierOpened(CLIENT_B, "tab-b");
  await h.running(tab, id);
  // Another tab steers the running turn: the turn stays its first sender's.
  expect(
    await h.command(CLIENT_B, id, { type: "send", message: "and totals", whileRunning: "steer" }),
  ).toMatchObject({ ok: true });
  const attachmentId = h.attachmentOf(id);
  const notices = tab.state(id).notices.length;

  const call = h.set.appRequest(attachmentId, OBSERVE);
  const open = await h.opened(tab, id);
  expect(open).toEqual({
    requestId: expect.stringMatching(/^app_[A-Za-z0-9_-]{16}$/u),
    clientId: CLIENT_A,
    kind: "observe",
    intent: OBSERVE.intent,
    route: "/orders?page=2",
  });
  const { requestId } = open;
  const result = (token: string, request = requestId) => ({
    type: "app_result",
    requestId: request,
    visibility: "visible",
    token,
    release: "current",
    pageContext: PAGE_PICK,
  });
  const started = (request = requestId) => ({
    type: "app_started",
    requestId: request,
    from: "/tasks?filter=open",
    visibility: "visible",
  });
  // Another document, another request, a result before its start: none is heard.
  expect(await h.command(CLIENT_B, id, started())).toMatchObject(NOT_HEARD);
  expect(await h.command(CLIENT_A, id, started("app_other"))).toMatchObject(NOT_HEARD);
  expect(await h.command(CLIENT_A, id, result("token-1"))).toMatchObject({
    ...NOT_HEARD,
    failure: { diagnostic: { message: expect.stringContaining("app_started must precede") } },
  });
  expect(await h.command(CLIENT_A, id, started())).toMatchObject({
    ok: true,
    command: "app_started",
  });
  expect(await h.command(CLIENT_B, id, result("token-1"))).toMatchObject(NOT_HEARD);
  expect(await h.command(CLIENT_B, id, { type: "app_stop", requestId })).toMatchObject(NOT_HEARD);
  expect(await h.command(CLIENT_A, id, result("token-1"))).toMatchObject({
    ok: true,
    command: "app_result",
  });
  const answered = await call;
  // A current release and a visible tab are left out.
  for (const member of ["revision", "release", "visibility"])
    expect(answered).not.toHaveProperty(member);
  expect(answered).toMatchObject({
    outcome: "ok",
    ended: "completed",
    from: "/tasks?filter=open",
    page: {
      snapshotId: expect.stringMatching(/^page_/u),
      route: "/orders?page=2",
      title: "Orders",
      picks: [expect.anything()],
    },
  });
  // Both subscribed documents saw it open and close; the closed request hears nothing more.
  for (const view of [tab, other])
    await vi.waitFor(() => {
      expect(h.actions(view, id)).toEqual([
        { type: "app-request-opened", request: open },
        { type: "app-request-closed", requestId, reason: "completed" },
      ]);
      expect(view.state(id).appRequests).toEqual([]);
    });
  expect(await h.command(CLIENT_A, id, result("token-1"))).toMatchObject(NOT_HEARD);
  // An observation is no message's page context: no session entry, no notice.
  expect(h.stdin().some((record) => record.message?.startsWith("/karst-page-record "))).toBe(false);
  expect(tab.state(id).notices).toHaveLength(notices);

  /** One more call, answered by `answer` once started. */
  const round = async (answer: (requestId: string) => Record<string, unknown>) => {
    const next = h.set.appRequest(attachmentId, OBSERVE);
    const { requestId: nextId } = await h.opened(tab, id);
    expect(await h.command(CLIENT_A, id, started(nextId))).toMatchObject({ ok: true });
    expect(await h.command(CLIENT_A, id, answer(nextId))).toMatchObject({ ok: true });
    return next;
  };
  // The newest four observations stay, each with its document and the token it captured under.
  const tokens = ["token-2", "token-3", "token-4", "token-5"];
  const kept = [observed(answered)];
  for (const token of tokens) kept.push(observed(await round((nextId) => result(token, nextId))));
  expect(new Set(kept).size).toBe(5);
  const child = (h.set as unknown as { children: Map<string, HelmSession> }).children.get(id)!;
  expect(kept.map((snapshotId) => child.observation(snapshotId))).toEqual([
    undefined,
    ...tokens.map((token, at) => ({ snapshotId: kept[at + 1], token, clientId: CLIENT_A })),
  ]);

  // A document that could not capture ends the call detached, and so does a snapshot whose
  // receipt refuses; neither is kept. The message is the host's and says the tab answered: the
  // document sends a token, and nothing asks for a page to be opened.
  expect(
    endOf(
      await round((nextId) => ({
        type: "app_result",
        requestId: nextId,
        visibility: "hidden",
        unavailable: "no-app",
      })),
    ),
  ).toBe("app-detached: The tab answered, but its page shows no running app to observe.");
  h.ports.state.version = `b3:${"2".repeat(32)}`;
  const refused = await round((nextId) => result("token-6", nextId));
  expect(endOf(refused)).toMatch(
    /^app-detached: The tab answered, but the service did not take its snapshot\. \S/u,
  );
  expect(refused).toMatchObject({ from: "/tasks?filter=open" });
  h.ports.state.version = RUNNING_VERSION;
  expect(kept.map((snapshotId) => child.observation(snapshotId) !== undefined)).toEqual([
    false,
    true,
    true,
    true,
    true,
  ]);

  // The frame's Stop ends the call; the turn goes on.
  const stopped = h.set.appRequest(attachmentId, OBSERVE);
  const last = await h.opened(tab, id);
  expect(await h.command(CLIENT_A, id, { type: "app_stop", requestId: last.requestId })).toEqual({
    id: expect.any(String),
    ok: true,
    command: "app_stop",
  });
  expect(endOf(await stopped)).toMatch(/^stopped-by-user: /u);
  await vi.waitFor(() =>
    expect(h.actions(tab, id).at(-1)).toEqual({
      type: "app-request-closed",
      requestId: last.requestId,
      reason: "stopped-by-user",
    }),
  );
  expect(tab.state(id).connection).toBe("running");
  // The call's signal cancels an open request.
  const controller = new AbortController();
  const cancelled = h.set.appRequest(attachmentId, OBSERVE, controller.signal);
  await h.opened(tab, id);
  controller.abort();
  expect(endOf(await cancelled)).toMatch(/^app-timeout: .*cancelled before the tab answered/u);
  await vi.waitFor(() => expect(h.actions(tab, id).at(-1)).toMatchObject({ reason: "cancelled" }));
});

test("an app_act call sends the token of the kept observation its snapshotId names, hears app_step from its document without publishing it, and answers the steps", async () => {
  const h = await appRequests(new Set([CLIENT_A, CLIENT_B]));
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  h.carrierOpened(CLIENT_A, "tab-a");
  await h.running(tab, id);
  const attachmentId = h.attachmentOf(id);
  const started = (requestId: string) => ({
    type: "app_started",
    requestId,
    from: "/orders",
    visibility: "visible",
  });
  const result = (requestId: string, token: string, more: Record<string, unknown> = {}) => ({
    type: "app_result",
    requestId,
    visibility: "visible",
    token,
    release: "current",
    pageContext: PAGE_PICK,
    ...more,
  });
  const looked = h.set.appRequest(attachmentId, { kind: "observe", intent: "Look" });
  const first = await h.opened(tab, id);
  await h.command(CLIENT_A, id, started(first.requestId));
  await h.command(CLIENT_A, id, result(first.requestId, "token-1"));
  const snapshotId = observed(await looked);

  const steps = [{ kind: "click", t: 1 }, { kind: "back" }] as const;
  const acting = h.set.appRequest(attachmentId, {
    kind: "act",
    intent: "Open and leave",
    snapshotId,
    steps,
  });
  const open = await h.opened(tab, id);
  // The document's own token for that observation, never the host's snapshot id.
  expect(open).toEqual({
    requestId: expect.stringMatching(/^app_/u),
    clientId: CLIENT_A,
    kind: "act",
    intent: "Open and leave",
    token: "token-1",
    steps,
  });
  const step = (index: number, done: readonly unknown[]) => ({
    type: "app_step",
    requestId: open.requestId,
    index,
    steps: done,
  });
  const clicked = { kind: "click", target: "Orders", outcome: "ok" };
  const back = { kind: "back", outcome: "ok" };
  // Before its start, from another document, or for a step the list lacks: not heard.
  expect(await h.command(CLIENT_A, id, step(0, []))).toMatchObject(NOT_HEARD);
  await h.command(CLIENT_A, id, started(open.requestId));
  expect(await h.command(CLIENT_A, id, step(0, []))).toEqual({
    id: expect.any(String),
    ok: true,
    command: "app_step",
  });
  expect(await h.command(CLIENT_B, id, step(1, [clicked]))).toMatchObject(NOT_HEARD);
  expect(await h.command(CLIENT_A, id, step(1, [clicked]))).toMatchObject({ ok: true });
  expect(await h.command(CLIENT_A, id, step(2, [clicked, back]))).toMatchObject(NOT_HEARD);
  expect(
    await h.command(
      CLIENT_A,
      id,
      result(open.requestId, "token-2", {
        steps: [clicked, back],
        interrupted: true,
        settled: false,
        pending: ["calls"],
      }),
    ),
  ).toMatchObject({ ok: true });
  expect(await acting).toMatchObject({
    outcome: "ok",
    ended: "interrupted-by-user",
    from: "/orders",
    settled: false,
    pending: ["calls"],
    steps: [clicked, back],
  });
  // The steps reach every subscriber when the request closes; app_step published nothing.
  await vi.waitFor(() =>
    expect(h.actions(tab, id).slice(-2)).toEqual([
      { type: "app-request-opened", request: open },
      {
        type: "app-request-closed",
        requestId: open.requestId,
        reason: "interrupted-by-user",
        steps: [clicked, back],
      },
    ]),
  );

  // A snapshot id the conversation does not keep names a token no document minted: the document
  // refuses the list.
  const blind = h.set.appRequest(attachmentId, {
    kind: "act",
    intent: "Open and leave",
    snapshotId: "page_gone",
    steps,
  });
  const unknown = await h.opened(tab, id);
  expect(unknown).toEqual({
    requestId: unknown.requestId,
    clientId: CLIENT_A,
    kind: "act",
    intent: "Open and leave",
    token: APP_UNKNOWN_OBSERVATION_TOKEN,
    steps,
  });
  await h.command(CLIENT_A, id, started(unknown.requestId));
  const stale = [{ kind: "click", outcome: "target-stale" }];
  await h.command(CLIENT_A, id, result(unknown.requestId, "token-3", { steps: stale }));
  expect(await blind).toMatchObject({ outcome: "ok", ended: "completed", steps: stale });
});

test("a call refuses when the message turned app use off, came from a page with no app, or its tab shows no counted page; a tab runs one conversation's request at a time", async () => {
  const h = await appRequests(new Set([CLIENT_A]));
  const tab = await openConversationTab(h.set, CLIENT_A);
  const uncounted = await openConversationTab(h.set, CLIENT_B);
  h.carrierOpened(CLIENT_A, "tab-a");
  h.carrierOpened(CLIENT_B, "tab-b");
  const ask = async (id: string) => endOf(await h.set.appRequest(h.attachmentOf(id), OBSERVE));

  const off = await h.open(tab, { name: "off", route: "agent" });
  await h.running(tab, off, { appUse: false });
  expect(await ask(off)).toMatch(/^app-use-off: /u);
  // The switch is read at each message: one that joins a running turn turns app use off for the
  // turn's later calls.
  const joined = await h.open(tab, { name: "joined", route: "agent" });
  await h.running(tab, joined);
  expect(
    await h.command(CLIENT_A, joined, {
      type: "send",
      message: "leave the app alone",
      whileRunning: "steer",
      appUse: false,
    }),
  ).toMatchObject({ ok: true });
  expect(await ask(joined)).toMatch(/^app-use-off: /u);

  // The standalone panel's prompt says its page shows no app.
  const panel = await h.open(tab, { name: "panel", route: "agent" });
  expect(
    await h.command(
      CLIENT_A,
      panel,
      { type: "prompt", message: "look", noApp: true },
      tab.state(panel).contextToken,
    ),
  ).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(tab.state(panel).connection).toBe("running"), { timeout: 15_000 });
  expect(await ask(panel)).toMatch(/^app-detached: .*shows no app/u);

  // A subscribed document that is not on the gateway's feed is no counted page.
  const detached = await h.open(uncounted, { name: "detached", route: "agent" });
  await h.running(uncounted, detached);
  expect(await ask(detached)).toMatch(/^app-detached: .*no open page showing this chat/u);
  expect(endOf(await h.set.appRequest("no-such-attachment", OBSERVE))).toMatch(
    /^app-detached: This call comes from no chat\. /u,
  );
  for (const [view, id] of [
    [tab, off],
    [tab, joined],
    [tab, panel],
    [uncounted, detached],
  ] as const)
    expect(h.actions(view, id)).toEqual([]);

  // Two conversations of one tab: the second one's call refuses while the first one's is open,
  // and the first conversation's own second call waits its turn. The frame's Stop ends both.
  const first = await h.open(tab, { name: "first", route: "agent" });
  const second = await h.open(tab, { name: "second", route: "agent" });
  await h.running(tab, first);
  await h.running(tab, second);
  const open = h.set.appRequest(h.attachmentOf(first), OBSERVE);
  const { requestId } = await h.opened(tab, first);
  const waiting = h.set.appRequest(h.attachmentOf(first), { kind: "observe", intent: "Look" });
  expect(await ask(second)).toMatch(/^tab-busy: /u);
  expect(tab.state(first).appRequests).toHaveLength(1);
  expect(await h.command(CLIENT_A, first, { type: "app_stop", requestId })).toMatchObject({
    ok: true,
  });
  expect(endOf(await open)).toMatch(/^stopped-by-user: /u);
  expect(endOf(await waiting)).toMatch(/^stopped-by-user: /u);
  await vi.waitFor(() => expect(tab.state(first).appRequests).toEqual([]));
  // A call after the Stop opens. Closing the service answers it.
  const later = h.set.appRequest(h.attachmentOf(first), { kind: "observe", intent: "Look" });
  await vi.waitFor(() =>
    expect(tab.state(first).appRequests).toEqual([
      {
        requestId: expect.not.stringMatching(requestId),
        clientId: CLIENT_A,
        kind: "observe",
        intent: "Look",
      },
    ]),
  );
  await h.close();
  expect(endOf(await later)).toMatch(/^app-timeout: /u);
});

test("an app request's result carries the driven tab's event log since the previous result: what its documents posted and reported while the conversation's agent lives; a refusal carries it when it holds something", async () => {
  const h = await appRequests(new Set([CLIENT_A, CLIENT_B]));
  const tab = await openConversationTab(h.set, CLIENT_A);
  const other = await openConversationTab(h.set, CLIENT_B);
  const id = await h.open(tab, { name: "support", route: "agent" });
  await other.subscribe(id);
  h.carrierOpened(CLIENT_A, "tab-a");
  h.carrierOpened(CLIENT_B, "tab-b");
  const thrown = { kind: "error", text: "TypeError: x is undefined" } as const;
  const opened = { kind: "document", address: "/tasks?filter=open" } as const;
  // The log lives with the conversation's agent: before it started, nothing keeps an entry.
  h.set.pageEvents(CLIENT_A, [{ kind: "error", text: "before the agent started" }], 0);
  await h.running(tab, id);
  h.set.pageEvents(CLIENT_A, [opened, thrown], 0);
  h.set.pageEvents(CLIENT_B, [{ kind: "error", text: "another tab's" }], 0);
  // A document subscribed to no conversation is not heard.
  h.set.pageEvents(CLIENT_C, [{ kind: "error", text: "a visitor's" }], 5);
  // What the project's activity says of a subscribed document: a counted failure and a release.
  for (const browserClientId of [CLIENT_A, CLIENT_C]) {
    h.activity.emit({
      kind: "browser-diagnostic",
      browserClientId,
      projectId: "npr2_b3:project",
      versionId: "v",
      publicationRef: "pp1_saved",
      fault: "user",
      params: { slot: "src/app.tsx#Board", location: "src/app.tsx:12" },
      diagnostic: {
        code: "KST_AUTHORED_CODE_FAILED",
        message: "KST_AUTHORED_CODE_FAILED: Board threw at src/app.tsx:12",
      },
    });
    h.activity.emit({
      kind: "browser-client-state",
      browserClientId,
      projectId: "npr2_b3:project",
      candidateVersionId: "v",
      cursor: { epoch: "epoch-1", seq: 7 },
      outcome: "reloading",
      reason: "user-fault",
    });
  }
  const attachmentId = h.attachmentOf(id);
  /** One call from the turn, answered by `answer` once the tab started it. */
  const round = async (answer: (requestId: string) => Record<string, unknown>) => {
    const call = h.set.appRequest(attachmentId, OBSERVE);
    const { requestId } = await h.opened(tab, id);
    expect(
      await h.command(CLIENT_A, id, {
        type: "app_started",
        requestId,
        from: "/tasks",
        visibility: "visible",
      }),
    ).toMatchObject({ ok: true });
    expect(await h.command(CLIENT_A, id, answer(requestId))).toMatchObject({ ok: true });
    return call;
  };
  const observe = (token: string) =>
    round((requestId) => ({
      type: "app_result",
      requestId,
      visibility: "visible",
      token,
      release: "current",
      pageContext: PAGE_PICK,
    }));
  const stop = () => round((requestId) => ({ type: "app_stop", requestId }));

  // The first result: tab A's entries in order, and the sentence that the log starts here.
  const first = await observe("token-1");
  expect(first).toMatchObject({ outcome: "ok" });
  expect(first.log).toEqual({
    entries: [
      opened,
      thrown,
      {
        kind: "page-failure",
        code: "KST_AUTHORED_CODE_FAILED",
        component: "src/app.tsx#Board",
        location: "src/app.tsx:12",
        text: "KST_AUTHORED_CODE_FAILED: Board threw",
      },
      { kind: "release", state: "reloading", reason: "user-fault" },
    ],
    since: "agent-start",
  });
  // Nothing since: a log that says nothing is left out, of an observation and of a refusal.
  expect(await observe("token-2")).not.toHaveProperty("log");
  const quiet = await stop();
  expect(endOf(quiet)).toMatch(/^stopped-by-user: /u);
  expect(quiet).not.toHaveProperty("log");

  // A cancelled call returns to no model: the log keeps its entries for the next result, which
  // here is a refusal.
  const moved = { kind: "route", address: "/orders?page=2#totals" } as const;
  h.set.pageEvents(CLIENT_A, [moved], 3);
  const controller = new AbortController();
  const cancelled = h.set.appRequest(attachmentId, OBSERVE, controller.signal);
  await h.opened(tab, id);
  controller.abort();
  expect(await cancelled).not.toHaveProperty("log");
  await vi.waitFor(() => expect(tab.state(id).appRequests).toEqual([]));
  const refused = await stop();
  expect(endOf(refused)).toMatch(/^stopped-by-user: /u);
  expect(refused.log).toEqual({ entries: [moved], dropped: 3 });
  expect(await observe("token-3")).not.toHaveProperty("log");
});

test("an empty first log is not returned: `since` arrives with the first log a result carries", async () => {
  const h = await appRequests(new Set([CLIENT_A]));
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  h.carrierOpened(CLIENT_A, "tab-a");
  await h.running(tab, id);
  const attachmentId = h.attachmentOf(id);
  const observe = async (token: string) => {
    const call = h.set.appRequest(attachmentId, OBSERVE);
    const { requestId } = await h.opened(tab, id);
    for (const command of [
      { type: "app_started", requestId, from: "/tasks", visibility: "visible" },
      {
        type: "app_result",
        requestId,
        visibility: "visible",
        token,
        release: "current",
        pageContext: PAGE_PICK,
      },
    ])
      expect(await h.command(CLIENT_A, id, command)).toMatchObject({ ok: true });
    return call;
  };
  expect(await observe("token-1")).not.toHaveProperty("log");
  const thrown = { kind: "error", text: "TypeError: x is undefined" } as const;
  h.set.pageEvents(CLIENT_A, [thrown], 0);
  expect((await observe("token-2")).log).toEqual({ entries: [thrown], since: "agent-start" });
});

test("a saved write's render evidence hints at observing only when the turn's sender could run app_observe now and the pages showed too little", async () => {
  const feed = new Set([CLIENT_A]);
  const h = await appRequests(feed);
  const tab = await openConversationTab(h.set, CLIENT_A);
  const uncounted = await openConversationTab(h.set, CLIENT_B);
  h.carrierOpened(CLIENT_A, "tab-a");
  h.carrierOpened(CLIENT_B, "tab-b");
  const SETTINGS = "src/routes/settings.tsx";
  const TASKS = "src/routes/tasks.tsx";
  const cursor = { epoch: "epoch-1", seq: 7 };
  /**
   * The conversation's answer for a save of `paths` once the save is served and tab A's page on
   * `/tasks` reported it.
   */
  const answer = (id: string, paths: readonly string[]) => {
    h.activity.emit({
      kind: "serving",
      revision: 7,
      acceptedRecordId: "record",
      acceptedRevisionId: "apr2_b3:saved",
      acceptedHead: HEAD,
      publicationRef: "pp1_saved",
      versionId: "v",
      promotionCursor: cursor,
    });
    h.set.renderReport(CLIENT_A, {
      cursor,
      state: "installed",
      page: "/tasks",
      modules: [TASKS],
      loading: 0,
      diagnostics: [],
    });
    return h.set.renderEvidence(h.attachmentOf(id), { acceptedRecordId: "record", paths });
  };
  const page = { route: "/tasks", update: "in-place", failures: [] };

  // The sender's tab shows the chat: an answer that showed too little carries the hint, its routes
  // for authoring to name; one that showed everything does not.
  const id = await h.open(tab, { name: "support", route: "agent" });
  await h.running(tab, id);
  expect(await answer(id, [SETTINGS])).toEqual({
    outcome: "not-observed",
    reason: "not-shown",
    pages: [{ ...page, shows: [] }],
    notShown: [SETTINGS],
    observe: { routes: [] },
  });
  expect(await answer(id, [TASKS, SETTINGS])).toEqual({
    outcome: "partly-shown",
    pages: [{ ...page, shows: [TASKS] }],
    notShown: [SETTINGS],
    observe: { routes: [] },
  });
  expect(await answer(id, [TASKS])).toEqual({
    outcome: "shown",
    pages: [{ ...page, shows: [TASKS] }],
  });
  // A busy tab can run the next request: an open request of the conversation keeps the hint.
  void h.set.appRequest(h.attachmentOf(id), OBSERVE);
  await h.opened(tab, id);
  expect(await answer(id, [SETTINGS])).toMatchObject({ observe: { routes: [] } });

  // A message that turned app use off: no hint.
  const off = await h.open(tab, { name: "off", route: "agent" });
  await h.running(tab, off, { appUse: false });
  expect(await answer(off, [SETTINGS])).toEqual({
    outcome: "not-observed",
    reason: "not-shown",
    pages: [{ ...page, shows: [] }],
    notShown: [SETTINGS],
  });
  // The standalone panel's message: its page shows no app.
  const panel = await h.open(tab, { name: "panel", route: "agent" });
  expect(
    await h.command(
      CLIENT_A,
      panel,
      { type: "prompt", message: "look", noApp: true },
      tab.state(panel).contextToken,
    ),
  ).toMatchObject({ ok: true });
  await vi.waitFor(() => expect(tab.state(panel).connection).toBe("running"), { timeout: 15_000 });
  expect(await answer(panel, [SETTINGS])).not.toHaveProperty("observe");
  // The turn's sender is a tab with no counted page, though tab A's page counts and reports.
  const elsewhere = await h.open(uncounted, { name: "elsewhere", route: "agent" });
  await tab.subscribe(elsewhere);
  await h.running(uncounted, elsewhere);
  expect(await answer(elsewhere, [SETTINGS])).toEqual({
    outcome: "not-observed",
    reason: "not-shown",
    pages: [{ ...page, shows: [] }],
    notShown: [SETTINGS],
  });
  await h.close();
});

test("a call follows its tab to the document that replaced the one it ran in, and answers what that document observes", async () => {
  const feed = new Set([CLIENT_A]);
  const h = await appRequests(feed);
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "support", route: "agent" });
  h.carrierOpened(CLIENT_A, "tab-a");
  await h.running(tab, id);
  /** The server serves a release under promotion cursor `seq`: the conversation's record keeps it. */
  const serve = (seq: number) =>
    h.activity.emit({
      kind: "serving",
      revision: seq,
      acceptedRecordId: "record",
      acceptedRevisionId: "apr2_b3:saved",
      acceptedHead: HEAD,
      publicationRef: "pp1_saved",
      versionId: "v",
      promotionCursor: { epoch: "epoch-1", seq },
    });
  serve(6);
  serve(7);
  const call = h.set.appRequest(h.attachmentOf(id), OBSERVE);
  const open = await h.opened(tab, id);
  const { requestId } = open;
  // The request names the newest release the conversation's record saw served.
  expect(open).toEqual({
    requestId,
    clientId: CLIENT_A,
    kind: "observe",
    intent: OBSERVE.intent,
    route: "/orders?page=2",
    cursor: { epoch: "epoch-1", seq: 7 },
  });
  expect(
    await h.command(CLIENT_A, id, {
      type: "app_started",
      requestId,
      from: "/tasks",
      visibility: "visible",
    }),
  ).toMatchObject({ ok: true });
  // The document navigated: its carrier ends, and a new document of the same tab opens one. That
  // document has not reached Helm yet, so only the gateway's record has its carrier.
  h.carrierEnded(CLIENT_A);
  h.carriers.opened(CLIENT_C, "tab-a");
  feed.add(CLIENT_C);
  const replacement = await openConversationTab(h.set, CLIENT_C);
  expect(tab.state(id).appRequests).toEqual([open]);
  serve(8);
  // Subscribing makes it a counted page: the same request names it, as an observation where it
  // is with the call's intent, of the release served by then.
  await replacement.subscribe(id);
  const retargeted = await h.opened(tab, id, CLIENT_C);
  expect(retargeted).toEqual({
    requestId,
    clientId: CLIENT_C,
    kind: "observe",
    intent: OBSERVE.intent,
    cursor: { epoch: "epoch-1", seq: 8 },
  });
  expect(replacement.state(id).appRequests).toEqual([retargeted]);
  const result = {
    type: "app_result",
    requestId,
    visibility: "visible",
    token: "token-1",
    release: "current",
    pageContext: PAGE_PICK,
  };
  expect(await h.command(CLIENT_A, id, result)).toMatchObject(NOT_HEARD);
  expect(
    await h.command(CLIENT_C, id, {
      type: "app_started",
      requestId,
      from: "/orders",
      visibility: "visible",
    }),
  ).toMatchObject({ ok: true });
  expect(await h.command(CLIENT_C, id, result)).toMatchObject({ ok: true });
  expect(await call).toMatchObject({
    outcome: "ok",
    ended: "document-replaced",
    from: "/tasks",
    page: { route: "/orders?page=2" },
  });
  await vi.waitFor(() =>
    expect(h.actions(tab, id)).toEqual([
      { type: "app-request-opened", request: open },
      { type: "app-request-opened", request: retargeted },
      { type: "app-request-closed", requestId, reason: "document-replaced" },
    ]),
  );
  // A client the gateway forgot is an ended carrier. A document of the tab that had connected
  // before is no replacement; the tab's next new document takes the request.
  h.carrierOpened(CLIENT_A, "tab-a");
  void h.set.appRequest(h.attachmentOf(id), OBSERVE);
  await h.opened(replacement, id, CLIENT_A);
  h.set.releaseClient(CLIENT_A);
  h.carrierOpened(CLIENT_C, "tab-a");
  expect(replacement.state(id).appRequests.map((open) => open.clientId)).toEqual([CLIENT_A]);
  h.carrierOpened(CLIENT_D, "tab-a");
  feed.add(CLIENT_D);
  await (await openConversationTab(h.set, CLIENT_D)).subscribe(id);
  await h.opened(replacement, id, CLIENT_D);
});

test("a classifier handoff's Pi turn keeps the sender of the message the classifier took", async () => {
  const h = await appRequests(new Set([CLIENT_A]), {
    key: true,
    outcomes: [
      {
        summary: "Handing the request to the agent",
        trace: {},
        next: { kind: "handoff", prompt: "Build the orders table.", draftOnly: false },
      },
    ],
  });
  const tab = await openConversationTab(h.set, CLIENT_A);
  const id = await h.open(tab, { name: "builder", route: "classifier-then-agent" });
  h.carrierOpened(CLIENT_A, "tab-a");
  expect(await h.command(CLIENT_A, id, { type: "send", message: "orders table" })).toMatchObject({
    ok: true,
    data: { queued: false },
  });
  await vi.waitFor(() => expect(h.piPrompts()).toEqual(["Build the orders table."]), {
    timeout: 15_000,
  });
  void h.set.appRequest(h.attachmentOf(id), OBSERVE);
  expect(await h.opened(tab, id)).toMatchObject({ clientId: CLIENT_A, kind: "observe" });
});

test("a queued send keeps its sender: its turn's calls are its own, also after a restart restored the queue", async () => {
  const feed = new Set([CLIENT_A, CLIENT_B]);
  const first = await appRequests(feed);
  const tab = await openConversationTab(first.set, CLIENT_A);
  const other = await openConversationTab(first.set, CLIENT_B);
  const id = await first.open(tab, { name: "support", route: "agent" });
  await other.subscribe(id);
  first.carrierOpened(CLIENT_B, "tab-b");
  await first.running(tab, id);
  expect(
    await first.command(CLIENT_B, id, { type: "send", message: "two", appUse: false }),
  ).toMatchObject({ ok: true, data: { queued: true } });
  await first.close();
  expect(first.runMarkers.readQueue(id, (stored) => stored)).toMatchObject({
    kind: "entries",
    entries: [{ sender: { clientId: CLIENT_B, tabId: "tab-b", appUse: false } }],
  });

  cleanup = undefined;
  const second = await appRequests(feed, { root: first.root });
  const restored = await openConversationTab(second.set, CLIENT_A);
  await restored.subscribe(id);
  const prior = second.piPrompts().length;
  // The next start runs the restored send first: its turn is the tab's that queued it.
  expect(await second.command(CLIENT_A, id, { type: "send", message: "again" })).toMatchObject({
    ok: true,
    data: { queued: true },
  });
  await vi.waitFor(() => expect(second.piPrompts().slice(prior)).toEqual(["two"]), {
    timeout: 15_000,
  });
  expect(endOf(await second.set.appRequest(second.attachmentOf(id), OBSERVE))).toMatch(
    /^app-use-off: /u,
  );
});
