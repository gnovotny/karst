/**
 * The classifier handoff to Pi and its draft-only mode.
 *
 * Real: the classifier controller and client (the classifier answers scripted through an injected fetch), the shipped
 * library templates, the program service and source target, the standard source
 * coordinator and tool surface, and Helm session set driving a fake Pi process whose tool
 * turns are scripted through `PI_FAKE_TOOL_URL`. Pi's tool calls run on the same source target host
 * the classifier controller writes through, keyed by Pi's session id, as the runtime composes them.
 */
import { permissiveProgramIdsForTest } from "./permissive-ids.js";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";

import type { AcceptedProjectRevisionV3 } from "@karst/authoring";
import { authoredSiteRoster } from "@karst/atlas";
import {
  acceptedSourceAuthorImportableMembership,
  deriveAuthenticatedAuthoredSiteRows,
  normalizeProjectSourcesForDerive,
} from "@karst/authoring/program-admission";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import type { AcceptedProjectRevisionSelectorV2 } from "@karst/authoring/project-history-metadata";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import { createSourceTargetToolSurfaceV1 } from "@karst/authoring-surface/source-target-tools";
import { createProjectActivityBus } from "../src/activity.js";
import {
  HelmSessionSet,
  type HelmAttachmentPort,
  type HelmProgramConversations,
} from "../src/helm-session.js";
import { TWO_HELM_INSTRUCTION_SETS } from "./fixtures/instruction-sets.js";
import { createAgentAttachmentRegistry } from "../src/attachment.js";
import { registryAttachmentPort } from "./helpers/registry-attachment-port.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import type { ProjectAgentAttachmentGrant } from "../src/control-protocol.js";
import type { LibraryTemplateRecordV1 } from "../src/library-templates.js";
import { programMaterialCodecV1, type ProgramHostAuthority } from "../src/program-assembly.js";
import { createProgramService, type ProgramServicePorts } from "../src/program-service.js";
import { MemoryProgramStore, type ProjectInstanceId } from "../src/program-store.js";
import {
  createProgramSourceTargetAdapterV1,
  resolveBatchPlacements,
} from "../src/program-source-target.js";
import { createProjectTemplateFillerV1 } from "../src/program-template-fill.js";
import { ownRetainedApplicationBatchV1 } from "../src/application-write.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import type { LocatedProjectRoot } from "../src/project-root.js";
import { ConversationIndex } from "../src/conversation-store.js";
import { openProviderSessionClaims } from "../src/provider-session-claims.js";
import { openConversationTab } from "./helpers/conversation-tab.js";
import {
  createMemorySourceTargetAuthoringBackingV1,
  createSourceTargetAuthoringCoordinatorV1,
  type SourceTargetAdapterV1,
} from "../src/source-target-authoring.js";
import { createSourceTargetToolHostV1 } from "../src/source-target-tool-host.js";
import { createClassifierClient, CLASSIFIER_CONFIGURATION } from "@karst/classifier/client";
import { createClassifierController } from "@karst/classifier/controller";
import { classifierHost, programClassifierCatalog } from "./helpers/classifier-catalog.js";
import {
  classifierDraftOnlyPort,
  createClassifierDraftOnlyModes,
  withClassifierDraftOnly,
} from "@karst/classifier/draft-only";
import { classifierStoresAt, piAgentDirectoryPaths } from "../src/classifier-stores.js";
import { savePiApiKey } from "./helpers/classifier-test-stores.js";
import type { Route } from "@karst/classifier/route-settings";
import type { ClassifierController, ClassifierTurnOutcome } from "@karst/classifier/turn";
import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../src/session-catalog-values.js";
import { apiKeySelection } from "./helpers/api-key-selection.js";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { templateProgramDependencies } from "./helpers/template-program-dependencies.js";

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi-rpc.mjs", import.meta.url));
const HEAD = { sessionId: "head", walEpoch: "epoch", seq: 1, projectId: "project" };
const CLIENT = "pbc1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const UTF8 = new TextEncoder();

const PROGRAM = "orders";
const MAIN = `karst-programs/${PROGRAM}/Main.tsx`;
const MAIN_SOURCE =
  "export default function Main() {\n  return <main><h1>Projects</h1></main>;\n}\n";
const target = { kind: "program" as const, programId: PROGRAM };
const APP: Readonly<Record<string, string>> = {
  "src/schema.ts": `import { collection } from "karst/db";
export const Projects = collection("projects", {
  title: { type: "text", required: true },
  status: { type: "enum", values: ["active", "archived"], required: true },
  priority: { type: "number" },
});
`,
};
const SELECTOR = Object.freeze({
  acceptedRevisionId: `apr2_b3:${"a".repeat(32)}`,
  acceptedRecordId: `aprr3_b3:${"b".repeat(32)}`,
}) as AcceptedProjectRevisionSelectorV2;
const HOST: ProgramHostAuthority = Object.freeze({
  clientLibraryId: `b3:${"c".repeat(32)}`,
  clientEcosystem: new Map([
    ["karst/catalog", `b3:${"d".repeat(32)}`],
    ["@solidjs/router", `b3:${"e".repeat(32)}`],
    ["karst/reactive-data", `b3:${"f".repeat(32)}`],
  ]),
  serverModules: Object.freeze({}),
});
// A new project's client packages (`cli/src/create-templates.ts`): the catalog views load through Router queries.
const CLIENT_PACKAGES: ReadonlySet<string> = new Set([
  "solid-js",
  "@solidjs/router",
  "karst/catalog",
  "karst/reactive-data",
]);

// ---------------------------------------------------------------------------------------------
// Scripted classifier: answers by the question's wording (as in classifier-controller.test.ts)

type Criteria = Readonly<Record<string, string | null>>;
interface Asked {
  readonly type: "choice" | "noul";
  readonly instructions: string;
  readonly criteria?: Criteria;
}
interface Script {
  readonly leftover: string;
  readonly members: readonly string[];
  readonly conditionFields?: readonly string[];
  readonly picks: readonly (readonly [RegExp, RegExp | string])[];
}

const ARCHIVE: Script = {
  leftover: "burndown chart",
  members: ["RecordList of projects"],
  conditionFields: ["status"],
  picks: [
    [/RecordList of projects: The field shown as each record's title/u, /the field title/u],
    [/RecordList of projects: The field shown as each record's detail/u, /the field status/u],
    [/RecordList of projects: The field records are sorted by/u, /the field priority/u],
    [/RecordList of projects: True sorts from the largest/u, "true"],
    [/RecordList of projects: Show the records as a table or as cards/u, '"table"'],
    [
      /If the request constrains status, which condition does it ask for\?/u,
      'status equals "archived"',
    ],
    [
      /RecordList of projects:.*Which item does the request ask for at rowActions\[0\], or end\?/u,
      /^SetFieldAction/u,
    ],
    [
      /RecordList of projects:.*Which item does the request ask for at rowActions\[1\], or end\?/u,
      "end",
    ],
    [
      /RecordList of projects with SetFieldAction as rowActions\[0\]: The field to set/u,
      /the field status/u,
    ],
    [
      /RecordList of projects with SetFieldAction as rowActions\[0\] and rowActions\[0\]\/field status: The value/u,
      '"archived"',
    ],
  ],
};
/** Nothing is buildable: the whole request is left to Pi and nothing is written. */
const NOTHING: Script = { leftover: "unlisted", members: [], picks: [] };

function choice(criteria: Criteria, key: string) {
  const keys = Object.keys(criteria);
  const probabilities = Object.fromEntries(
    keys.map((option) => [option, option === key ? 0.9 : 0.1 / Math.max(1, keys.length - 1)]),
  );
  return { type: "choice", choice: key, confidence: 0.9, probabilities };
}
function answer(script: Script, question: Asked) {
  if (question.type === "noul") {
    const field = /Does the latest request ask for a condition on (.+?)\?/u.exec(
      question.instructions,
    )?.[1];
    if (field !== undefined)
      return { type: "noul", noul: script.conditionFields?.includes(field) === true ? 0.95 : 0.03 };
    const member = /building block: (.+?)(?: \(|\?$)/u.exec(question.instructions)?.[1] ?? "";
    return { type: "noul", noul: script.members.includes(member) ? 0.95 : 0.03 };
  }
  const criteria = question.criteria!;
  const find = (pick: RegExp | string) =>
    Object.hasOwn(criteria, pick as string)
      ? (pick as string)
      : Object.entries(criteria).find(([key, criterion]) =>
          typeof pick === "string" ? criterion === pick : pick.test(criterion ?? key),
        )?.[0];
  const rule = script.picks.find(([q]) => q.test(question.instructions));
  let key: string | undefined;
  if (rule !== undefined) key = find(rule[1]);
  else if (question.instructions === "What is the latest message doing?") key = "new";
  else if (question.instructions.includes("building_blocks can do")) {
    key =
      script.leftover === "nothing" || script.leftover === "unlisted"
        ? script.leftover
        : find(script.leftover);
  } else
    key = Object.hasOwn(criteria, "keep")
      ? "keep"
      : Object.hasOwn(criteria, "none")
        ? "none"
        : Object.keys(criteria)[0];
  if (key === undefined)
    throw new Error(`no option for ${question.instructions} in ${JSON.stringify(criteria)}`);
  return choice(criteria, key);
}

// ---------------------------------------------------------------------------------------------
// Harness

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

interface PiCall {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}
interface CallRecord {
  readonly name: string;
  readonly status: unknown;
  readonly revisions: number;
  readonly draftOnly: boolean;
}

type Sources = readonly { readonly path: string; readonly source: string }[];
const PROJECT_FILES: Sources = [
  { path: "src/app.tsx", source: "export default function App() { return <main />; }\n" },
];
const normOf = (sources: Sources) =>
  normalizeProjectSourcesForDerive(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    authorImportableMembership: acceptedSourceAuthorImportableMembership(),
    nodeBuiltinImports: "admitted",
  });

/**
 * The project target Pi's `application_write` reaches (a program has no application projection), saved in
 * memory: its batch is planned and executed by the project's real filler, as in `application-write.test.ts`.
 */
async function projectOwner() {
  let files = PROJECT_FILES;
  let norm = await normOf(files);
  let seq = 0;
  const head = {
    sessionId: "handoff",
    walEpoch: "epoch",
    seq: 0,
    projectId: `npr2_b3:${"c".repeat(32)}` as const,
  };
  const snapshot = () => ({
    revision: 3,
    accepted: {
      acceptedRevisionId: `apr2_b3:${seq.toString(16).padStart(32, "a")}`,
      acceptedRecordId: `aprr3_b3:${seq.toString(16).padStart(32, "b")}`,
    },
    head: { ...head, seq },
    derivationContextId: `dc1_b3:${"d".repeat(32)}`,
  });
  const basis = () => ({ kind: "project", snapshot: snapshot() }) as SourceTargetBasisV1;
  const filler = createProjectTemplateFillerV1({
    templates: {
      library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
    entryModule: "src/app.tsx",
    currentSnapshot: snapshot as never,
    normalize: normOf,
    acceptedNormProject: async () => ({ kind: "available", project: norm }),
    history: {
      readCatalogRecords: () => new Map(),
      readHistoryPage: () => Promise.reject(new Error("no accepted history")),
      loadAcceptedRevision: async () =>
        ({
          kind: "loaded",
          value: {
            ...snapshot().accepted,
            head: { ...head, seq },
            derivationAuthority: { derivationContextId: snapshot().derivationContextId },
            admissionConfiguration: {
              defaultExecutor: { client: "esm", server: "esm" },
              interpreterProfile: "relaxed",
            },
          },
          material: {
            source: {
              files: files.map((file) => ({ path: file.path, bytes: UTF8.encode(file.source) })),
            },
          },
        }) as never,
    },
  });
  const adapter: SourceTargetAdapterV1 = {
    snapshot: async () => ({
      entryModule: "src/app.tsx",
      target: { kind: "project" },
      basis: basis(),
      files,
      context: files,
      roster: authoredSiteRoster({
        revision: 1,
        head: { ...head, seq },
        rows: deriveAuthenticatedAuthoredSiteRows(norm),
      }),
      comments: norm.files.flatMap((file) =>
        file.sourceComments === undefined ? [] : [file.sourceComments],
      ),
      norm,
    }),
    allowsWrite: () => true,
    prepare: async () => ({ kind: "prepared", plan: {} }),
    save: async (plan) => {
      files = (plan as { files: Sources }).files;
      norm = await normOf(files);
      seq += 1;
      return { kind: "saved", basis: basis() };
    },
    lookupInvocation: async () => ({ kind: "absent" }),
    savesSince: async () => null,
    heads: async () => null,
    ended: async () => null,
    prepareBatch: async (batch, observed) => {
      if (observed.basis.kind !== "project") throw new Error("project only");
      const placed = resolveBatchPlacements(
        ownRetainedApplicationBatchV1(JSON.parse(JSON.stringify(batch))),
        observed,
      );
      if (placed.kind === "refused") return placed;
      const set = await filler.applyBatch(
        {
          kind: "project",
          snapshot: observed.basis.snapshot,
          batch: ownRetainedApplicationBatchV1(JSON.parse(JSON.stringify(placed.batch))),
        },
        norm,
      );
      if (set.kind !== "applied")
        return set.kind === "unchanged" ? set : { kind: "refused", diagnostics: set.diagnostics };
      return {
        kind: "prepared",
        plan: { files: set.files } as never,
        modules: set.modules,
        entries: set.entries,
      };
    },
    confirmationPlan: (plan) => plan,
  };
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target: { kind: "project" },
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  return { owner: { adapter, coordinator }, saves: () => seq, close: () => filler.close() };
}

async function harness() {
  const root = await mkdtemp(join(tmpdir(), "karst-classifier-handoff-"));
  const karstDirectory = join(root, ".karst");
  for (const folder of ["sockets", "state", "tmp"])
    await mkdir(join(karstDirectory, folder), { recursive: true });
  const project: LocatedProjectRoot = {
    root,
    karstDirectory,
    configurationPath: join(root, "karst.json"),
    socketsDirectory: join(karstDirectory, "sockets"),
    controlSocketPath: join(karstDirectory, "sockets", "control.sock"),
  };

  // The program and its source target, wrapped by the draft-only modes as in the runtime.
  const { serverInterpreterEnvironmentModulePath } = await import("@karst/app-host/publication");
  const host: ProgramHostAuthority = {
    ...HOST,
    serverModules: {
      [serverInterpreterEnvironmentModulePath("karst/db")]:
        "export const find = 1; export const create = 1; export const update = 1; export const remove = 1;\n",
      [serverInterpreterEnvironmentModulePath("karst/auth")]: "export const currentUser = 1;\n",
      // Every server image publishes the catalog helpers' bridge.
      [serverInterpreterEnvironmentModulePath("karst/catalog/logic")]:
        "export const filterBarWhere = 1;\n",
    },
  };
  const files = Object.entries(APP).map(([path, source]) => ({
    path,
    kind: "module" as const,
    bytes: UTF8.encode(source),
  }));
  const history = {
    readCatalogRecords: () => new Map(),
    accepted: () => ({ ...SELECTOR }) as unknown as AcceptedProjectRevisionV3,
    loadAcceptedRevision: async (at: AcceptedProjectRevisionSelectorV2) =>
      ({
        kind: "loaded",
        value: {
          ...at,
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" },
            interpreterProfile: "relaxed",
            ssr: false,
            candidateDiscoveryMode: "nf",
          },
        },
        material: { source: { revision: 1, files } },
        work: {},
      }) as never,
  } satisfies ProgramServicePorts["history"];
  const service = createProgramService({
    ids: permissiveProgramIdsForTest,
    store: new MemoryProgramStore({
      projectId: "local-app:classifier-handoff" as ProjectInstanceId,
      material: programMaterialCodecV1(),
    }),
    history,
    hostAuthority: async () => host,
    dependencies: async () => templateProgramDependencies(CLIENT_PACKAGES),
    templates: {
      library: libraryTemplateRecords() as readonly LibraryTemplateRecordV1[],
      serving: createProjectCatalogServing().servingProjection,
      catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    },
  });
  const created = await service.create({
    programId: PROGRAM,
    files: [{ path: MAIN, source: MAIN_SOURCE }],
  });
  if (created.kind !== "saved") throw new Error(JSON.stringify(created));
  const adapter = createProgramSourceTargetAdapterV1({ programId: PROGRAM, service, history });
  const coordinator = createSourceTargetAuthoringCoordinatorV1({
    target,
    adapter,
    backing: createMemorySourceTargetAuthoringBackingV1(),
  });
  const modes = createClassifierDraftOnlyModes();
  const projectTarget = await projectOwner();
  const sourceHost = withClassifierDraftOnly(
    createSourceTargetToolHostV1({
      owner: (owned) => (owned.kind === "project" ? projectTarget.owner : { adapter, coordinator }),
    }),
    modes,
  );
  const surface = createSourceTargetToolSurfaceV1({ host: sourceHost });
  const revisions = async () => (await service.history(PROGRAM))?.length ?? 0;
  const draftMain = async (key: string) =>
    (await coordinator.observe(key, "draft")).files.find((file) => file.path === MAIN)?.source ??
    "";
  const headModule = async (path: string) =>
    (await service.open(PROGRAM))!.head.material.modules.find((module) => module.path === path)!
      .source;
  const headMain = () => headModule(MAIN);

  // The real controller over scripted classifier answers; every outcome is kept.
  let script = ARCHIVE;
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init!.body as string) as { questions: Record<string, Asked> };
    const answers = Object.fromEntries(
      Object.entries(body.questions).map(([id, question]) => [id, answer(script, question)]),
    );
    return new Response(
      JSON.stringify({
        model: "jev-1.13.0",
        answers,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200 },
    );
  }) as typeof globalThis.fetch;
  const real = createClassifierController({
    catalogValues: () => STATIC_SESSION_CATALOG_VALUES_V1,
    client: createClassifierClient({
      selection: apiKeySelection("k"),
      fetch,
      egressAvailable: true,
      configuration: CLASSIFIER_CONFIGURATION,
    }),
    host: () => classifierHost(sourceHost),
    catalog: programClassifierCatalog(() => service),
    spellCheck: async () => false,
  });
  const outcomes: ClassifierTurnOutcome[] = [];
  const controller: ClassifierController = {
    async run(input) {
      const outcome = await real.run(input);
      outcomes.push(outcome);
      return outcome;
    },
  };

  // Pi's tool turns: each prompt takes the next scripted list of calls; each call runs on the
  // source target with Pi's session id as attachment key, as the agent server binds it.
  const turns: ((draft: string) => PiCall[])[] = [];
  const calls: CallRecord[] = [];
  /** Each call's diagnostic codes, in call order. */
  const codes: string[][] = [];
  const toolDiagnostics: unknown[] = [];
  const draftsSeen: string[] = [];
  let duringCall: ((call: PiCall) => Promise<void>) | undefined;
  let sessionKey = "";
  let invocation = 0;
  let current: PiCall[] = [];
  /** One tool call on the source target, keyed by Pi's session id as the agent server binds it. */
  const callTool = async (call: PiCall): Promise<Record<string, unknown>> => {
    const result = (await surface.call(
      call.name,
      { target, ...call.arguments },
      {
        revision: 1,
        transport: "mcp",
        invocationId: `ati1_b3:${(++invocation).toString(16).padStart(32, "0")}`,
        attachment: { revision: 1, client: "pi", key: sessionKey },
      },
    )) as { structuredContent: Record<string, unknown> };
    return result.structuredContent;
  };
  const bridge = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on(
      "end",
      () =>
        void (async () => {
          const payload = JSON.parse(body) as {
            phase: string;
            step?: number;
            name?: string;
            arguments?: Record<string, unknown>;
          };
          let reply: unknown;
          if (payload.phase === "next") {
            if (payload.step === 0) {
              const draft = await draftMain(sessionKey);
              draftsSeen.push(draft);
              current = (turns.shift() ?? (() => []))(draft);
            }
            const call = current[payload.step!];
            reply = call === undefined ? { end: {} } : { call };
          } else {
            const call = { name: payload.name!, arguments: payload.arguments! };
            const draftOnly = modes.active(sessionKey);
            reply = await callTool(call);
            codes.push(
              ((reply as { diagnostics?: { code: string }[] }).diagnostics ?? []).map(
                (row) => row.code,
              ),
            );
            toolDiagnostics.push((reply as { diagnostics?: unknown }).diagnostics ?? []);
            calls.push({
              name: call.name,
              status: (reply as { status?: unknown }).status,
              revisions: await revisions(),
              draftOnly,
            });
            await duringCall?.(call);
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

  // Helm session set with a fake Pi (as in helm-session-set.test.ts).
  const registry = createAgentAttachmentRegistry(join(project.socketsDirectory, "agent.sock"));
  const links = new Map<string, { sessionId: string; path?: string }>();
  const programs: HelmProgramConversations = {
    async conversation(programId) {
      return links.get(programId) ?? null;
    },
    async link(programId, conversation) {
      links.set(programId, conversation);
    },
  };
  const attachment: HelmAttachmentPort = {
    async attachConversation(binding) {
      if (binding.boundProgram === undefined) throw new Error("no Helm conversation in this test");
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
    },
    ...registryAttachmentPort(registry),
  };
  const log = join(root, "pi.log");
  const spawned: ChildProcess[] = [];
  const classifierStores = classifierStoresAt(
    { path: join(karstDirectory, "state", "classifier.json") },
    piAgentDirectoryPaths(join(root, "agent")),
  );
  await savePiApiKey(root, "classifier-test-key");
  const set = new HelmSessionSet({
    project,
    projectFs: nodeProjectRootFileSystem,
    activity: createProjectActivityBus(),
    attachment,
    claims: await openProviderSessionClaims(karstDirectory),
    programs,
    programLinks: () =>
      [...links].map(([programId, conversation]) => ({ programId, ...conversation })),
    conversations: await ConversationIndex.open(karstDirectory),
    instructionSets: TWO_HELM_INSTRUCTION_SETS,
    classifier: {
      controller,
      draftOnly: classifierDraftOnlyPort(modes),
      mintTurnId: (() => {
        let next = 0;
        return () => `classifier_${String(++next)}`;
      })(),
    },
    launch: {
      classifierStores: () => classifierStores,
      preferences: {
        read: async () => ({
          harness: "pi",
          model: "fake/fake-model",
          reasoning: "low",
        }),
        replace: async () => undefined,
      },
      ambientEnv: { PATH: process.env.PATH, HOME: root },
      spawn: (command, env) => {
        const child = spawn(process.execPath, [FAKE_PI, ...command.argv], {
          cwd: command.cwd,
          env: {
            ...env,
            PI_FAKE_LOG: log,
            PI_FAKE_TOOL_URL: toolUrl,
            PI_FAKE_SCENARIO: JSON.stringify({
              initialThinkingLevel: "off",
              availableThinkingLevels: ["off"],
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
  cleanup = async () => {
    await set.close();
    await projectTarget.close();
    await new Promise<void>((resolve) => bridge.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  };

  const child = await set.ensureProgramChild(PROGRAM);
  sessionKey = child.currentState().session!.id;
  const conversation = sessionKey;
  const tab = await openConversationTab(set, CLIENT);
  await tab.subscribe(conversation);
  let requests = 0;
  const contextToken = () => tab.state(conversation).contextToken ?? undefined;
  /** Send a chat prompt on `route` (with `nodes`: application nodes) and wait until Pi's turn on it, if any, is over. */
  const prompt = async (
    route: Route,
    message: string,
    nodes?: readonly { readonly id: string; readonly kind: string; readonly name: string }[],
  ) => {
    await classifierStores.routes.update((current) => ({ ...current, route }));
    const sent = await set.command(CLIENT, conversation, {
      id: `prompt-${String(++requests)}`,
      command: {
        type: "prompt",
        message,
        ...(nodes === undefined ? {} : { applicationNodes: nodes as never }),
      },
      expectedContextToken: contextToken(),
    });
    expect(sent).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(child.classifierTurnActive()).toBe(false), { timeout: 60_000 });
    await child.turnsIdle();
  };
  const piPrompts = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map(
            (line) =>
              JSON.parse(line) as { kind: string; record?: { type: string; message?: string } },
          )
          .flatMap((entry) =>
            entry.kind === "stdin" &&
            entry.record?.type === "prompt" &&
            !entry.record.message!.startsWith("/karst-classifier-record ")
              ? [entry.record.message!]
              : [],
          )
      : [];
  const abort = () =>
    set.command(CLIENT, conversation, {
      id: `abort-${String(++requests)}`,
      command: { type: "abort" },
    });
  const followUp = (message: string) =>
    set.command(CLIENT, conversation, {
      id: `follow-${String(++requests)}`,
      command: { type: "follow_up", message },
      expectedContextToken: contextToken(),
    });
  const clearQueue = () =>
    set.command(CLIENT, conversation, {
      id: `clear-${String(++requests)}`,
      command: { type: "clear_queue" },
    });
  return {
    set,
    child,
    modes,
    abort,
    followUp,
    clearQueue,
    callTool,
    sessionKey,
    outcomes,
    turns,
    calls,
    codes,
    toolDiagnostics,
    draftsSeen,
    spawned,
    prompt,
    piPrompts,
    revisions,
    projectSaves: projectTarget.saves,
    headMain,
    headModule,
    draftMain,
    setScript: (next: Script) => {
      script = next;
    },
    setDuringCall: (next: typeof duringCall) => {
      duringCall = next;
    },
  };
}

/** An `application_write` on the project target: a program has no application projection. */
const AREA_WRITE: PiCall = {
  name: "application_write",
  arguments: {
    target: { kind: "project" },
    operations: [{ kind: "area.create", slug: "payments", name: "Payments" }],
  },
};
/** A `source_edit` call on Main; `from` must occur in Main's draft when the call runs. */
const replace = (from: string, to: string): PiCall => ({
  name: "source_edit",
  arguments: {
    files: [{ kind: "replace", path: MAIN, replacements: [{ oldText: from, newText: to }] }],
  },
});
/** As `replace`, checked against the draft Pi's turn began on (Main's closing tag survives a fill). */
const edit = (draft: string, from: string, to: string): PiCall => {
  if (!draft.includes(from)) throw new Error(`the draft lacks ${from}: ${draft}`);
  return replace(from, to);
};

test("a handoff writes the covered part to the draft, Pi's turn is draft-only until one accept_draft, and the next turn saves", async () => {
  const h = await harness();
  const request =
    "archived projects, highest priority first, with an archive button and a burndown chart";
  // Pi's handed-off turn: application_write (refused), two valid edits, accept_draft, then one more
  // edit, which saves directly.
  h.turns.push((draft) => [
    AREA_WRITE,
    edit(draft, "</main>", "<p>Burndown 1</p></main>"),
    replace("Burndown 1", "Burndown 2"),
    { name: "accept_draft", arguments: {} },
    replace("Burndown 2", "Burndown 3"),
  ]);
  await h.prompt("classifier-then-agent", request);

  // Pi received exactly the controller's packet, which states the request verbatim and the mode.
  expect(h.outcomes).toHaveLength(1);
  const packet = h.outcomes[0]!.next as { kind: string; prompt: string; draftOnly: boolean };
  expect(packet.kind).toBe("handoff");
  expect(packet.draftOnly).toBe(true);
  expect(h.piPrompts()).toEqual([packet.prompt]);
  expect(packet.prompt).toContain(`Original request (verbatim):\n\`\`\`\n${request}\n\`\`\`\n`);
  expect(packet.prompt).toContain("; the working draft has unsaved edits.");
  expect(packet.prompt).toContain('"burndown chart"');
  expect(packet.prompt).toContain(
    "The classifier's built part is in the working draft, not saved.",
  );
  expect(packet.prompt).toContain("This turn is draft-only");
  expect(packet.prompt).toContain(
    "An await_program template form saves its new form program directly and leaves this turn draft-only.",
  );
  // The draft held the covered part when Pi's turn began; nothing was saved by the classifier.
  expect(h.draftsSeen[0]).toContain("<ProjectsRecordList />");
  // application_write refused KST_DRAFT_TURN_WRITE_REFUSED, two valid edits drafted, accept_draft saved exactly one
  // revision and ended the mode.
  expect(h.calls).toEqual([
    { name: "application_write", status: "refused", revisions: 1, draftOnly: true },
    { name: "source_edit", status: "drafted", revisions: 1, draftOnly: true },
    { name: "source_edit", status: "drafted", revisions: 1, draftOnly: true },
    { name: "accept_draft", status: "saved", revisions: 2, draftOnly: true },
    { name: "source_edit", status: "saved", revisions: 3, draftOnly: false },
  ]);
  expect(h.codes[0]).toEqual(["KST_DRAFT_TURN_WRITE_REFUSED"]);
  expect(h.projectSaves()).toBe(0);
  const saved = await h.headMain();
  expect(saved).toContain("<ProjectsRecordList />");
  expect(saved).toContain("Burndown 3");
  // The covered part lives in its own module beside Main.
  const part = await h.headModule(`karst-programs/${PROGRAM}/projects-record-list.tsx`);
  expect(part).toContain('update({ collection: "projects"');
  expect(part).toContain('status: { equals: "archived" }');

  // The next ordinary turn saves its first valid edit.
  h.turns.push((draft) => [edit(draft, "Burndown 3", "Burndown 4")]);
  await h.prompt("agent", "rename the chart placeholder");
  expect(h.calls.at(-1)).toEqual({
    name: "source_edit",
    status: "saved",
    revisions: 4,
    draftOnly: false,
  });
}, 180_000);

test("a clean handoff runs as the agent route: the packet states no draft-only rule, and application_write and an edit save", async () => {
  const h = await harness();
  h.setScript(NOTHING);
  h.turns.push((draft) => [AREA_WRITE, edit(draft, "</main>", "<p>Chart</p></main>")]);
  await h.prompt("classifier-then-agent", "a burndown chart");
  const next = h.outcomes[0]!.next as { kind: string; prompt: string; draftOnly: boolean };
  expect(next.kind).toBe("handoff");
  expect(next.draftOnly).toBe(false);
  expect(next.prompt).toContain("The classifier wrote nothing to the working draft");
  expect(next.prompt).toContain("; the working draft is clean.");
  expect(next.prompt).not.toContain("draft-only");
  expect(h.piPrompts()).toEqual([next.prompt]);
  expect(h.calls, JSON.stringify(h.toolDiagnostics)).toEqual([
    { name: "application_write", status: "saved", revisions: 1, draftOnly: false },
    { name: "source_edit", status: "saved", revisions: 2, draftOnly: false },
  ]);
  expect(h.projectSaves()).toBe(1);
}, 180_000);

test("a message carrying application nodes skips the classifier and runs draft-only on a clean draft: a one-entry create drafts, set_program_profile and an area write refuse KST_DRAFT_TURN_WRITE_REFUSED", async () => {
  const h = await harness();
  h.setScript(NOTHING);
  h.turns.push(() => [
    { name: "set_program_profile", arguments: { programProfile: "strict" } },
    AREA_WRITE,
    {
      name: "application_write",
      arguments: {
        operations: [
          {
            kind: "instance.create",
            template: { library: "RecordList" },
            placement: { kind: "new-module", path: `karst-programs/${PROGRAM}/List.tsx` },
            fills: {
              collection: { kind: "literal", value: "projects" },
              titleField: { kind: "field-path", path: ["title"] },
              detailField: { kind: "field-path", path: ["status"] },
              sortDescending: { kind: "literal", value: false },
              presentation: { kind: "literal", value: "table" },
            },
          },
        ],
      },
    },
    { name: "accept_draft", arguments: {} },
  ]);
  await h.prompt("classifier-then-agent", "a burndown chart", [
    { id: "route:/", kind: "route", name: "Home" },
  ]);
  expect(h.outcomes).toEqual([]);
  expect(
    h.calls.map(({ name, status, draftOnly }) => ({ name, status, draftOnly })),
    JSON.stringify(h.toolDiagnostics),
  ).toEqual([
    { name: "set_program_profile", status: "refused", draftOnly: true },
    { name: "application_write", status: "refused", draftOnly: true },
    { name: "application_write", status: "drafted", draftOnly: true },
    { name: "accept_draft", status: "saved", draftOnly: true },
  ]);
  expect(h.codes).toEqual([
    ["KST_DRAFT_TURN_WRITE_REFUSED"],
    ["KST_DRAFT_TURN_WRITE_REFUSED"],
    [],
    [],
  ]);
  expect(h.calls.map((call) => call.revisions)).toEqual([1, 1, 1, 2]);
  expect(h.projectSaves()).toBe(0);
}, 180_000);

test("a draft-only turn's application_write reaches the coordinator draft-only, so it refuses KST_DRAFT_TURN_WRITE_REFUSED instead of saving", async () => {
  // The coordinator's own refusal of a draft-only application-write is covered in
  // source-target-authoring.test.ts; this proves the turn's mode reaches it through the tool host.
  const seen: { readonly attachmentKey: string; readonly draftOnly?: boolean }[] = [];
  const coordinator = {
    mutate: async (request: (typeof seen)[number]) => {
      seen.push({
        attachmentKey: request.attachmentKey,
        ...(request.draftOnly === undefined ? {} : { draftOnly: request.draftOnly }),
      });
      return { status: "refused", diagnostics: [] };
    },
  };
  const modes = createClassifierDraftOnlyModes();
  const host = withClassifierDraftOnly(
    createSourceTargetToolHostV1({ owner: () => ({ adapter: {}, coordinator }) as never }),
    modes,
  );
  const write = (key: string) =>
    host.mutate(
      { kind: "project" },
      {
        context: {
          revision: 1,
          transport: "mcp",
          invocationId: `ati1_b3:${"1".repeat(32)}`,
          attachment: { revision: 1, client: "pi", key },
        },
        operation: "application-write",
        applicationWrite: { operations: [] },
      },
    );
  modes.begin("handoff", "hold");
  await write("handoff");
  await write("other");
  modes.end("handoff", "hold");
  await write("handoff");
  expect(seen).toEqual([
    { attachmentKey: "handoff", draftOnly: true },
    { attachmentKey: "other" },
    { attachmentKey: "handoff" },
  ]);
});

test("a hold's end leaves a newer hold of the same conversation; a saved accept_draft ends any", () => {
  // A retired child's run-exit end can arrive after a new child of the conversation began its hold.
  const modes = createClassifierDraftOnlyModes();
  modes.begin("handoff", "old");
  modes.begin("handoff", "new");
  modes.end("handoff", "old");
  expect(modes.active("handoff")).toBe(true);
  modes.end("handoff", "new");
  expect(modes.active("handoff")).toBe(false);
  modes.begin("handoff", "next");
  modes.end("handoff");
  expect(modes.active("handoff")).toBe(false);
});

test("a host caller's saveDirectly mutation saves in a draft-only turn and leaves the mode held", async () => {
  // await_program's template form: its new program saves, and accepting nothing keeps the
  // project's edits of the turn drafting.
  const seen: { readonly draftOnly?: boolean; readonly saveDirectly?: true }[] = [];
  const modes = createClassifierDraftOnlyModes();
  const host = withClassifierDraftOnly(
    {
      observe: () => Promise.reject(new Error("unused")),
      recover: () => Promise.reject(new Error("unused")),
      mutate: async (_target, request) => {
        seen.push({
          ...(request.draftOnly === undefined ? {} : { draftOnly: request.draftOnly }),
          ...(request.saveDirectly === undefined ? {} : { saveDirectly: request.saveDirectly }),
        });
        return { status: "saved" } as never;
      },
    },
    modes,
  );
  const mutate = (saveDirectly: boolean) =>
    host.mutate(
      { kind: "program" },
      {
        context: {
          revision: 1,
          transport: "mcp",
          invocationId: `ati1_b3:${"2".repeat(32)}`,
          attachment: { revision: 1, client: "pi", key: "handoff" },
        },
        ...(saveDirectly ? { saveDirectly: true as const } : {}),
      },
    );
  modes.begin("handoff", "hold");
  await mutate(true);
  expect(modes.active("handoff")).toBe(true);
  await mutate(false);
  expect(seen).toEqual([{ saveDirectly: true }, { draftOnly: true }]);
  expect(modes.active("handoff")).toBe(true);
});

test("after an aborted handoff turn a late call still drafts; a queued follow-up and the next turn end the mode; Pi's exit releases it", async () => {
  const h = await harness();
  // The classifier writes its part to the draft, so the handed-off turn is draft-only.
  // Abort the handed-off turn while its first edit runs; Pi ends the turn before its next step.
  h.setDuringCall(async () => {
    h.setDuringCall(undefined);
    expect(await h.abort()).toMatchObject({ ok: true });
  });
  h.turns.push((draft) => [
    edit(draft, "</main>", "<p>Chart</p></main>"),
    replace("<p>Chart</p>", "<p>Never</p>"),
  ]);
  await h.prompt("classifier-then-agent", "a burndown chart");
  expect(h.calls).toEqual([
    { name: "source_edit", status: "drafted", revisions: 1, draftOnly: true },
  ]);
  // The turn is over, but no other turn has started: a tool call of that turn reaching the host
  // late is still drafted.
  expect(h.child.currentState().connection).toBe("idle");
  expect(h.modes.active(h.sessionKey)).toBe(true);
  expect(await h.callTool(replace("<p>Chart</p>", "<p>Late</p>"))).toMatchObject({
    status: "drafted",
  });
  expect(await h.revisions()).toBe(1);
  // A follow-up queued while Pi is idle does not keep the mode; the next turn's start ends it and
  // its first valid edit saves the pending draft.
  expect(await h.followUp("later")).toMatchObject({ ok: true });
  h.turns.push((draft) => [edit(draft, "<p>Late</p>", "<p>Chart 2</p>")]);
  await h.prompt("agent", "rename the chart");
  expect(h.calls.at(-1)).toEqual({
    name: "source_edit",
    status: "saved",
    revisions: 2,
    draftOnly: false,
  });
  expect(h.modes.active(h.sessionKey)).toBe(false);
  // The fake Pi never runs queued messages; a classifier turn starts only with an empty queue.
  expect(await h.clearQueue()).toMatchObject({ ok: true });

  // A new handoff holds the mode again; Pi's exit releases it.
  h.turns.push(() => []);
  await h.prompt("classifier-then-agent", "a burndown chart");
  expect(h.modes.active(h.sessionKey)).toBe(true);
  h.spawned.at(-1)!.kill("SIGKILL");
  await vi.waitFor(() => expect(h.modes.active(h.sessionKey)).toBe(false), { timeout: 10_000 });
}, 180_000);
