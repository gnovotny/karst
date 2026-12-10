import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import type { ProjectHistoryRequestV1 } from "@karst/authoring-surface/project-history-contract";
import type {
  ProjectMilestoneSummaryV1,
  RestoreDeliveryObservationV1,
  RevisionAnnotationV1,
  RevisionMetadataInputV1,
} from "@karst/authoring/project-history-metadata";
import {
  PROJECT_BROWSER_CLIENT_HEADER,
  ownProjectBrowserSnapshotV1,
} from "@karst/browser-shell/project-browser-protocol";
import { ownProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import { verifyAcceptedHistoryEvidence } from "@karst/authoring/accepted-project-history";
import {
  abandonProjectAuthoringAttemptV1,
  type BoundProjectChange,
  type SourceChangeV1,
} from "@karst/authoring/project-session";
import { hashCanonicalId } from "@karst/crypto";
import { sourceContentHash } from "@karst/nf-transform";
import { buildCanonicalProjectSource, projectSourceManifestId } from "@karst/atlas";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { inspectStoppedProject } from "../src/inspect-stopped.js";
import { openProjectAcceptedHistoryReadOnly } from "../src/accepted-history-read-only.js";
import { openProjectSourceStores } from "../src/bootstrap.js";
import { retainedAcceptedStylesheetV2 } from "../src/publication-api.js";
import { createProjectService, type RunningProjectService } from "../src/project-service.js";
import {
  createProjectRuntimeOpening,
  type ProjectRuntimeDependencies,
  type ProjectRuntimeState,
} from "../src/runtime.js";
import { createProjectActivityBus, type ProjectActivityEventV1 } from "../src/activity.js";
import { gatewayPort, openConversationTab } from "./helpers/conversation-tab.js";
import { browserClient } from "./helpers/program-lifecycle.js";
import {
  FsPgliteInfrastructureStore,
  pgliteInfrastructureStatePath,
} from "../src/pglite-infrastructure.js";
import { projectInstanceIdentityPath } from "../src/project-instance-identity.js";
import { projectSessionReadinessV1 } from "../src/project-readiness.js";
import type { WorkspaceRevisionRefV2 } from "../../authoring/src/project-preparation-foundation.js";
import type { NativeWorkspaceSnapshotterV2 } from "@karst/authoring/project-workspace";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createProjectAgentCompositionMaterial } from "../src/agent-composition.js";
import {
  decodeProjectControlReply,
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  type ProjectControlRequest,
  type ProjectControlStatus,
} from "../src/control-protocol.js";
import { encodeProjectMcpSocketFrame, ProjectMcpFrameDecoder } from "../src/mcp-framing.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  installTestHelmExport,
  TEST_KARST_SOLID_PEER_EDGES,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  TEST_LIBRARY_PARTITION_STORE,
  TEST_RUNTIME_PACKAGE_ROOT,
  testRuntimeAuthority,
} from "./project-dependencies-fixture.js";

let root: string | undefined;
let service: RunningNodeProjectService | undefined;
let resourceService: RunningProjectService | undefined;
const journeyContexts: JourneyContext<unknown>[] = [];
let journeyAgent: Awaited<ReturnType<typeof openHistoryAgent>> | undefined;

interface JourneyContext<Page> {
  newPage(): Promise<Page>;
  close(): Promise<void>;
}
interface SharedChrome {
  newContext(): Promise<JourneyContext<unknown>>;
  close(): Promise<void>;
}
let sharedChrome: Promise<SharedChrome> | undefined;

/** One Chrome per file, launched on first use; each case opens fresh contexts, closed after it. */
async function openJourneyContext<Page>(): Promise<JourneyContext<Page>> {
  sharedChrome ??= (
    createRequire(join(import.meta.dirname, "../../client-compiler/package.json"))(
      "playwright",
    ) as {
      chromium: {
        launch(options: {
          channel: "chrome";
          headless: true;
          args: readonly string[];
        }): Promise<SharedChrome>;
      };
    }
  ).chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
  const context = await (await sharedChrome).newContext();
  journeyContexts.push(context);
  return context as JourneyContext<Page>;
}

afterAll(async () => {
  const chrome = sharedChrome;
  sharedChrome = undefined;
  await (await chrome?.catch(() => undefined))?.close();
});

afterEach(async () => {
  journeyAgent?.close();
  journeyAgent = undefined;
  for (const context of journeyContexts.splice(0)) await context.close();
  await service?.close();
  service = undefined;
  await resourceService?.close();
  resourceService = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

const source = (value: string) =>
  `export default function App() { return <main>${value}</main>; }\n`;

const styledSource = (value: string, classes: string, statement = "") =>
  `import "./App.css";\n${statement}export default function App() { return <main class="${classes}">${value}</main>; }\n`;

const STYLE_SOURCE =
  '@import "tailwindcss";\n.logo { background-image: url("../public/logo.png"); }\n';
const PNG_A = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
);
const PNG_B = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII=",
    "base64",
  ),
);

async function fixture(
  options: {
    readonly styled?: boolean;
    /**
     * `admission.confirmations` is off by default, so the gate allows a
     * widening and reports its reasons instead of holding. A case that proves a
     * real confirmation hold has to ask for the strict setting.
     */
    readonly removalConfirmations?: boolean;
    readonly ssr?: boolean;
    readonly defaultExecutor?: "esm" | { readonly client: "interpreter"; readonly server: "esm" };
    readonly readinessTimeoutMs?: number;
    /** The real panel in place of the `karst/helm` stand-in, for the shell's History. */
    readonly helm?: boolean;
    /** `data.database.removedData`. */
    readonly removedData?: "delete";
  } = {},
) {
  root = await mkdtemp(join(tmpdir(), "karst-final-runtime-"));
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: {
        database: {
          kind: "pglite",
          ...(options.removedData === undefined ? {} : { removedData: options.removedData }),
        },
      },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
      ...(options.defaultExecutor === undefined
        ? {}
        : {
            execution: { defaultExecutor: options.defaultExecutor },
          }),
      ...(options.ssr === true ? { delivery: { ssr: true } } : {}),
      ...(options.removalConfirmations === true
        ? {
            admission: {
              confirmations: { enabled: true, removals: true },
            },
          }
        : {}),
    }),
  );
  await writeFile(
    join(root, "src/app.tsx"),
    options.styled ? styledSource("Opening", "p-4 logo") : source("Opening"),
  );
  if (options.styled) {
    await mkdir(join(root, "public"));
    await writeFile(join(root, "src/App.css"), STYLE_SOURCE);
    await writeFile(join(root, "public/logo.png"), PNG_A);
  }
  let installed;
  if (options.helm) {
    // The Helm export's packages and lock edges differ from the shared template's.
    await installTestReleasePackages(root);
    await installTestHelmExport(root);
    installed = await installTestDependencies(root, TEST_KARST_SOLID_PEER_EDGES);
  } else {
    await installTestReleasePackages(root);
    installed = await installTestDependencies(root);
  }
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  const dependencies = {
    projectDependencies: installed,
    installedRuntimePackageRoot: TEST_RUNTIME_PACKAGE_ROOT,
    installedLibraryPartitionStore: TEST_LIBRARY_PARTITION_STORE,
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs:
      options.readinessTimeoutMs ??
      TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
  };
  return { project, dependencies, installed, browserPort: await reserveLoopbackPort() };
}

async function startRuntime(
  selected: Awaited<ReturnType<typeof fixture>>,
  overrides: Partial<
    Pick<
      ProjectRuntimeDependencies,
      | "activity"
      | "createSourceStores"
      | "deliveryFaults"
      | "onHostProcessCreated"
      | "onRuntimeSuccessorActivated"
    >
  >,
) {
  const { project, dependencies, installed, browserPort } = selected;
  const catalog = createProjectCatalogServing();
  const createOpening = createProjectRuntimeOpening({
    projectDependencies: installed,
    installedRuntimeAuthority: testRuntimeAuthority(installed),
    serverHostChildEntryPath: dependencies.serverHostChildEntryPath,
    pgliteWorkerEntryPath: dependencies.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs: dependencies.localProcessReadinessTimeoutMs,
    browserPort,
    agentCompositionMaterial: createProjectAgentCompositionMaterial({
      admissionRuntime: "native",
      configuration: project.configuration,
      configurationPath: project.configurationPath,
      clientEnabled: true,
      servingProjection: catalog.servingProjection,
      guidanceServing: catalog.guidanceServing,
      guidanceFor: catalog.forGuidance,
    }),
    ...overrides,
  });
  let runtime: ProjectRuntimeState | undefined;
  resourceService = await createProjectService({
    createMutableStateOpening(root, lease) {
      const opening = createOpening(root, lease);
      return {
        async open() {
          runtime = (await opening.open()) as ProjectRuntimeState;
          return runtime;
        },
        rollback: () => opening.rollback(),
      };
    },
  }).start({ project });
  if (runtime === undefined) throw new Error("fixture did not open its project runtime");
  return runtime;
}

function exactAcceptedIdentity(accepted: Awaited<ReturnType<typeof acceptedMaterial>>["accepted"]) {
  return Object.freeze({
    acceptedHead: accepted.head,
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
}

function expectExactRuntimeIdentity(
  status: ProjectControlStatus,
  accepted: Awaited<ReturnType<typeof acceptedMaterial>>["accepted"],
) {
  const exact = exactAcceptedIdentity(accepted);
  expect(status.session).toEqual({ kind: "accepted", head: exact.acceptedHead });
  expect(status.delivery).toEqual({ kind: "served", ...exact });
  expect(status.application).toMatchObject({ kind: "active", ...exact });
  expect(status.promotion).toMatchObject({
    kind: "served",
    availability: "active",
    ...exact,
  });
}

async function acceptedMaterial(runtime: ProjectRuntimeState) {
  if (runtime.session.kind !== "ready") throw new Error("fixture final history is unavailable");
  const accepted = runtime.session.acceptedHistory.accepted();
  if (accepted === null) throw new Error("fixture has no accepted revision");
  const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const retained = Object.freeze({ accepted: loaded.value, material: loaded.material });
  return Object.freeze({
    ...retained,
    stylesheet: await retainedAcceptedStylesheetV2(retained),
  });
}

async function waitForServed(runtime: ProjectRuntimeState, seq: number) {
  try {
    await expect
      .poll(async () => (await runtime.status()).delivery, {
        timeout: 60_000,
        interval: 100,
      })
      .toMatchObject({ kind: "served", acceptedHead: { seq } });
  } catch (error) {
    throw new Error(
      `delivery did not serve sequence ${seq}: ${JSON.stringify(await runtime.status())}`,
      { cause: error },
    );
  }
  return acceptedMaterial(runtime);
}

async function activeBrowserRelease(browserUrl: string) {
  const bootstrapResponse = await fetch(browserUrl);
  const html = await bootstrapResponse.text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("production browser bootstrap is absent");
  const bootstrap = ownProjectBrowserBootstrapV1(JSON.parse(payload));
  const snapshotResponse = await fetch(new URL(bootstrap.paths.snapshot, browserUrl), {
    headers: { [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId },
  });
  if (!snapshotResponse.ok)
    throw new Error(`production browser snapshot failed ${snapshotResponse.status}`);
  const snapshot = ownProjectBrowserSnapshotV1(await snapshotResponse.json());
  const stylesheetResponse = await fetch(new URL(snapshot.release.stylesheet.path, browserUrl));
  if (!stylesheetResponse.ok)
    throw new Error(`production stylesheet failed ${stylesheetResponse.status}`);
  const assetResponse = await fetch(new URL("/logo.png", browserUrl));
  if (!assetResponse.ok) throw new Error(`production asset failed ${assetResponse.status}`);
  return Object.freeze({
    release: snapshot.release,
    stylesheet: new Uint8Array(await stylesheetResponse.arrayBuffer()),
    stylesheetContentType: stylesheetResponse.headers.get("content-type"),
    asset: new Uint8Array(await assetResponse.arrayBuffer()),
    assetContentType: assetResponse.headers.get("content-type"),
  });
}

async function activeBrowserReleaseIdentity(browserUrl: string) {
  const bootstrapResponse = await fetch(browserUrl);
  const html = await bootstrapResponse.text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("production browser bootstrap is absent");
  const bootstrap = ownProjectBrowserBootstrapV1(JSON.parse(payload));
  const snapshotResponse = await fetch(new URL(bootstrap.paths.snapshot, browserUrl), {
    headers: { [PROJECT_BROWSER_CLIENT_HEADER]: bootstrap.browserClientId },
  });
  if (!snapshotResponse.ok)
    throw new Error(`production browser snapshot failed ${snapshotResponse.status}`);
  return ownProjectBrowserSnapshotV1(await snapshotResponse.json()).release;
}

async function confirmWorkspace(
  path: string,
  confirmation: Extract<ProjectControlStatus["confirmation"], { readonly kind: "required" }>,
) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () =>
      socket.end(
        encodeProjectControlRequest({
          protocol: PROJECT_CONTROL_PROTOCOL,
          revision: PROJECT_CONTROL_REVISION,
          method: "confirm",
          patchId: confirmation.patchId,
          candidateKey: confirmation.candidateKey,
        }),
      ),
    );
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  const reply = decodeProjectControlReply(bytes);
  if (!reply.ok || reply.result.kind !== "confirmation") {
    throw new Error(`workspace confirmation failed: ${JSON.stringify(reply)}`);
  }
  return reply.result;
}

async function submitSourceChange(
  runtime: ProjectRuntimeState,
  input: Readonly<{
    nextSource: string;
    label: string;
    metadata?: RevisionMetadataInputV1;
  }>,
) {
  return submitSourceUnitsChange(runtime, {
    changes: Object.freeze([
      { path: "src/app.tsx", source: new TextEncoder().encode(input.nextSource) },
    ]),
    label: input.label,
    ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
  });
}

async function submitSourceUnitsChange(
  runtime: ProjectRuntimeState,
  input: Readonly<{
    changes: readonly Readonly<{ path: string; source: Uint8Array }>[];
    label: string;
    metadata?: RevisionMetadataInputV1;
  }>,
) {
  if (runtime.session.kind !== "ready") throw new Error("fixture final history is unavailable");
  const snapshot = runtime.session.acceptedSnapshot();
  const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const priorByPath = new Map(loaded.material.source.files.map((file) => [file.path, file]));
  const change: BoundProjectChange = Object.freeze({
    kind: "source-change",
    version: 1,
    basis: snapshot,
    changes: Object.freeze(
      await Promise.all(
        input.changes.map(async (next) => {
          const prior = priorByPath.get(next.path);
          if (prior === undefined)
            throw new Error(`accepted source is unavailable at ${JSON.stringify(next.path)}`);
          return Object.freeze({
            operation: "replace-source-unit" as const,
            path: prior.path,
            expectedContentHash: await sourceContentHash(prior.bytes),
            source: next.source,
          });
        }),
      ),
    ) as SourceChangeV1["changes"],
  });
  return runtime.session.useAuthoring(({ engine }) =>
    engine.run({
      toolName: "patch.apply",
      transport: "mcp",
      invocationId: hashCanonicalId("ati1_b3:", new TextEncoder().encode(input.label)),
      requestBytes: new TextEncoder().encode(input.label),
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      plan: async () => ({ kind: "changes", changes: change.changes as never }),
    }),
  );
}

/** Assess `nextSource` as App's successor without committing it, releasing its candidate. */
async function previewSourceChange(runtime: ProjectRuntimeState, nextSource: string) {
  if (runtime.session.kind !== "ready") throw new Error("fixture final history is unavailable");
  const snapshot = runtime.session.acceptedSnapshot();
  const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision(snapshot.accepted);
  if (loaded.kind !== "loaded") throw new Error(JSON.stringify(loaded));
  const prior = loaded.material.source.files.find((file) => file.path === "src/app.tsx");
  if (prior === undefined) throw new Error("fixture App source is unavailable");
  const change: BoundProjectChange = Object.freeze({
    kind: "source-change",
    version: 1,
    basis: snapshot,
    changes: Object.freeze([
      Object.freeze({
        operation: "replace-source-unit" as const,
        path: prior.path,
        expectedContentHash: await sourceContentHash(prior.bytes),
        source: new TextEncoder().encode(nextSource),
      }),
    ]) as SourceChangeV1["changes"],
  });
  return runtime.session.useAuthoring(async ({ host, derivationContext }) => {
    const assessed = await host.authoring.assess(
      {
        kind: "project-source",
        change,
        derivationContext: await derivationContext(snapshot),
        metadata: Object.freeze({ milestoneId: null }),
      } as never,
      new AbortController().signal,
    );
    if (assessed.kind === "ready" || assessed.kind === "confirmation-required")
      await abandonProjectAuthoringAttemptV1(host.authoring, assessed.candidate);
    return {
      kind: assessed.kind,
      ...(assessed.kind === "ready" ? { assessment: assessed.candidate.gate.assessment } : {}),
      work: assessed.work,
    };
  });
}

async function projectControl(path: string, request: ProjectControlRequest) {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(encodeProjectControlRequest(request)));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

async function historyControl<T>(path: string, request: ProjectHistoryRequestV1): Promise<T> {
  const reply = await projectControl(path, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "history",
    request,
  });
  if (!reply.ok || reply.result.kind !== "history" || reply.result.result.outcome !== "served") {
    throw new Error(`history request failed: ${JSON.stringify(reply)}`);
  }
  return reply.result.result.value as T;
}

/** `firstId` starts the call ids, so a reattached agent does not repeat an earlier invocation id. */
async function openHistoryAgent(path: string, credential: string, firstId = 2) {
  const socket: Socket = createConnection(path);
  socket.setNoDelay(true);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const decoder = new ProjectMcpFrameDecoder();
  const queued: JSONRPCMessage[] = [];
  const waiting: Array<(message: JSONRPCMessage) => void> = [];
  let handshakeBytes = Buffer.alloc(0);
  let handshakeDone = false;
  let handshakeResolve!: (reply: ReturnType<typeof decodeProjectAgentHandshakeReply>) => void;
  const handshake = new Promise<ReturnType<typeof decodeProjectAgentHandshakeReply>>((resolve) => {
    handshakeResolve = resolve;
  });
  socket.on("data", (chunk: Buffer) => {
    let framed = chunk;
    if (!handshakeDone) {
      handshakeBytes = Buffer.concat([handshakeBytes, chunk]);
      const newline = handshakeBytes.indexOf(0x0a);
      if (newline < 0) return;
      handshakeDone = true;
      handshakeResolve(decodeProjectAgentHandshakeReply(handshakeBytes.subarray(0, newline + 1)));
      framed = handshakeBytes.subarray(newline + 1);
    }
    for (const frame of decoder.push(framed)) {
      const receive = waiting.shift();
      if (receive === undefined) queued.push(frame.message);
      else receive(frame.message);
    }
  });
  socket.write(encodeProjectAgentHandshake(credential));
  const reply = await handshake;
  if (!reply.ok) throw new Error(`agent handshake failed: ${JSON.stringify(reply)}`);
  const receive = () => {
    const ready = queued.shift();
    if (ready !== undefined) return Promise.resolve(ready);
    return new Promise<JSONRPCMessage>((resolve, reject) => {
      waiting.push(resolve);
      socket.once("close", () => reject(new Error("agent socket closed before MCP reply")));
    });
  };
  const send = (message: JSONRPCMessage) =>
    socket.write(
      encodeProjectMcpSocketFrame({
        revision: 1,
        kind: "jsonrpc",
        message,
      }),
    );
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "history-journey-test", version: "0.0.0" },
    },
  });
  const initialized = await receive();
  if (!("result" in initialized))
    throw new Error(`MCP initialize failed: ${JSON.stringify(initialized)}`);
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  let nextId = firstId;
  return Object.freeze({
    close: () => socket.destroy(),
    async call(name: string, args: Record<string, unknown>) {
      const id = nextId++;
      send({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.karst/invocation": {
              revision: 1,
              id: `ati1_b3:${id.toString(16).padStart(32, "0")}`,
            },
            "io.karst/attachment": {
              revision: 1,
              client: "other",
              key: "history-journey",
            },
          },
        },
      });
      let result: JSONRPCMessage;
      do result = await receive();
      while (!("id" in result) || result.id !== id);
      if (!("result" in result)) throw new Error(`MCP tool failed: ${JSON.stringify(result)}`);
      const body = result.result as { content?: Array<{ text?: string }>; isError?: boolean };
      const content = body.content;
      if (content?.[0]?.text === undefined)
        throw new Error(`MCP tool has no text: ${JSON.stringify(result)}`);
      const text = content[0].text;
      let value: Record<string, unknown> | undefined;
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          value = parsed as Record<string, unknown>;
        }
      } catch {
        /* SDK error content is plain text. */
      }
      const structured = (result.result as { structuredContent?: unknown }).structuredContent;
      return {
        isError: body.isError === true,
        text,
        // The whole result; the text omits its envelope.
        value: (structured as Record<string, unknown> | undefined) ?? value,
        structured,
      };
    },
    /** The advertised tools with their output schemas. */
    async tools() {
      const id = nextId++;
      send({ jsonrpc: "2.0", id, method: "tools/list", params: {} });
      let result: JSONRPCMessage;
      do result = await receive();
      while (!("id" in result) || result.id !== id);
      if (!("result" in result))
        throw new Error(`MCP tools/list failed: ${JSON.stringify(result)}`);
      return (result.result as { tools: Array<{ name: string; outputSchema?: unknown }> }).tools;
    },
  });
}

it("saves a program against durable source under the identity PGlite adopted", async () => {
  const selected = await fixture({ styled: true, readinessTimeoutMs: 120_000 });
  const appPath = join(selected.project.root, "src/app.tsx");
  // A collection makes the application start the project's PGlite database.
  const app =
    'import "./App.css";\nimport { collection } from "karst/db";\n' +
    'export const Note = collection("note", { value: { type: "text", required: true } });\n' +
    'export default function App() { return <main class="p-4 logo">Opening</main>; }\n';
  await writeFile(appPath, app);
  let runtime = await startRuntime(selected, {});
  const opening = await waitForServed(runtime, 0);
  const files = [
    {
      path: "karst-programs/hello/Hello.tsx",
      source: "export function Hello() { return <p>hello</p>; }\n",
    },
  ];
  // Only "not durable yet" may be retried; any other outcome settles the poll.
  let created: Awaited<ReturnType<NonNullable<typeof runtime.programs>["create"]>> | undefined;
  await expect
    .poll(
      async () => {
        const result = await runtime.programs!.create({ programId: "hello", files });
        if (
          result.kind === "refused" &&
          result.diagnostics.length > 0 &&
          result.diagnostics.every(
            (row) =>
              row.code === "KST_PROGRAM_SUBMISSION_BASIS_UNAVAILABLE" &&
              row.repair.params?.reason === "accepted-source-absent",
          )
        )
          return "waiting";
        created = result;
        return "settled";
      },
      { timeout: 60_000, interval: 100 },
    )
    .toBe("settled");
  const durable = {
    acceptedRevisionId: opening.accepted.acceptedRevisionId,
    acceptedRecordId: opening.accepted.acceptedRecordId,
  };
  expect(created).toMatchObject({
    kind: "saved",
    isHead: true,
    selector: durable,
    compatibility: { verdict: "qualified", selector: durable },
  });
  const program = await runtime.programs!.open("hello");
  const identityPath = projectInstanceIdentityPath(selected.project.karstDirectory);
  const pgliteStore = new FsPgliteInfrastructureStore(
    pgliteInfrastructureStatePath(selected.project.karstDirectory),
  );
  expect(await readFile(identityPath, "utf8")).toContain(
    `"projectInstanceId":"${program!.projectId}"`,
  );
  expect((await pgliteStore.read())?.projectInstanceId).toBe(program!.projectId);
  // Saving touched no application source.
  expect(await readFile(appPath, "utf8")).toBe(app);

  // An upgraded project has a PGlite record but no identity record: the owner adopts PGlite's id,
  // so the program store opens as the same Project Instance.
  await resourceService!.close();
  resourceService = undefined;
  await rm(identityPath);
  runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  expect(await readFile(identityPath, "utf8")).toContain(
    `"projectInstanceId":"${program!.projectId}"`,
  );
  expect((await runtime.programs!.open("hello"))?.head.revisionId).toBe(program?.head.revisionId);
}, 300_000);

it("views retained versions and restores one as a new complete successor", async () => {
  const selected = await fixture({
    styled: true,
    ssr: true,
    defaultExecutor: "esm",
    readinessTimeoutMs: 120_000,
  });
  const appPath = join(selected.project.root, "src/app.tsx");
  const assetPath = join(selected.project.root, "public/logo.png");
  const rowId = "61616161-6161-4161-8161-616161616161";
  const app = (label: string) =>
    [
      'import "./App.css";',
      'import { collection } from "karst/db";',
      'export const Note = collection("note", { value: { type: "text", required: true } });',
      `export default function App() { return <main class="p-4 logo">${label}</main>; }`,
      "",
    ].join("\n");
  await writeFile(appPath, app("Opening"));
  let runtime = await startRuntime(selected, {});
  const controlPath = resourceService!.controlSocketPath;
  const opening = await waitForServed(runtime, 0);
  const selector = (accepted: typeof opening.accepted) => ({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  const readRevision = (accepted: typeof opening.accepted) =>
    historyControl<{ revision: RevisionAnnotationV1 }>(controlPath, {
      kind: "read_history",
      query: { kind: "revision", selector: selector(accepted) },
    });
  // Milestone create, complete, rename and delete run through the browser journey below.
  const attached = await projectControl(controlPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
  if (!attached.ok || attached.result.kind !== "attachment") {
    throw new Error(`agent attachment failed: ${JSON.stringify(attached)}`);
  }
  journeyAgent = await openHistoryAgent(
    resourceService!.agentSocketPath,
    attached.result.attachment.credential,
  );
  const earlySource = await journeyAgent.call("source_list", {});
  expect(earlySource.isError, earlySource.text).toBe(false);
  expect(earlySource.value).toMatchObject({
    revision: 1,
    outcome: "listed",
    target: { kind: "project" },
    basis: { kind: "project", snapshot: { head: { seq: 0 } } },
    draft: { dirty: false },
  });

  const member = await submitSourceChange(runtime, {
    nextSource: app("Member one"),
    label: "history-member-one",
    metadata: { title: "Add filtering", description: "Show the first filter control" },
  });
  if (member.kind !== "accepted") throw new Error(JSON.stringify(member));
  await waitForServed(runtime, 1);
  expect((await readRevision(member.accepted)).revision).toMatchObject({
    title: "Add filtering",
    description: "Show the first filter control",
  });
  const interlude = await submitSourceChange(runtime, {
    nextSource: app("Interlude"),
    label: "history-interlude",
  });
  if (interlude.kind !== "accepted") throw new Error(JSON.stringify(interlude));
  await waitForServed(runtime, 2);
  const detached = await projectControl(controlPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "detach-agent",
    attachmentId: attached.result.attachment.attachmentId,
    credential: attached.result.attachment.credential,
  });
  expect(detached.ok).toBe(true);
  journeyAgent?.close();
  journeyAgent = undefined;
  await expect
    .poll(async () => (await runtime.status()).agent, {
      timeout: 30_000,
      interval: 100,
    })
    .toMatchObject({ kind: "none" });

  await writeFile(appPath, app("Target"));
  const targetSource = await waitForServed(runtime, 3);
  expect((await readRevision(targetSource.accepted)).revision).toMatchObject({
    title: "Update src/app.tsx",
    titleSource: "generated",
  });
  await writeFile(assetPath, PNG_B);
  const target = await waitForServed(runtime, 4);
  expect((await readRevision(target.accepted)).revision).toMatchObject({
    title: "Update public/logo.png",
  });
  expect(target.material.assets.assets).toEqual([{ path: "public/logo.png", bytes: PNG_B }]);

  // Change a real application row while the service is stopped, then retain it across
  // latest, historical activation, and source restoration.
  await resourceService!.close();
  resourceService = undefined;
  const database = new PGlite(join(selected.project.karstDirectory, "runtime", "pglite"));
  try {
    await database.query("insert into public.note (id, value) values ($1, $2)", [
      rowId,
      "current data",
    ]);
    expect(
      (await database.query("select value from public.note where id = $1", [rowId])).rows,
    ).toEqual([{ value: "current data" }]);
  } finally {
    await database.close();
  }
  runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 4);
  expect((await readRevision(member.accepted)).revision.description).toBe(
    "Show the first filter control",
  );
  const latestAuthored = await submitSourceChange(runtime, {
    nextSource: app("Latest"),
    label: "history-latest",
  });
  if (latestAuthored.kind !== "accepted") throw new Error(JSON.stringify(latestAuthored));
  await waitForServed(runtime, 5);
  await writeFile(assetPath, PNG_A);
  const latest = await waitForServed(runtime, 6);
  const latestBytes = await readFile(appPath);
  const latestBrowser = await activeBrowserRelease(runtime.browserUrl);
  expect(latestBrowser.asset).toEqual(PNG_A);
  const openedBrowser = await openJourneyContext<{
    goto(url: string): Promise<unknown>;
    evaluate<T>(fn: () => T): Promise<T>;
    close(): Promise<void>;
  }>();
  let page = await openedBrowser.newPage();
  let documentOrigin: number | undefined;
  const attachMcp = async () => {
    const reply = await projectControl(controlPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "attach-agent",
    });
    if (!reply.ok || reply.result.kind !== "attachment") {
      throw new Error(`agent attachment failed: ${JSON.stringify(reply)}`);
    }
    journeyAgent = await openHistoryAgent(
      resourceService!.agentSocketPath,
      reply.result.attachment.credential,
    );
    return reply.result.attachment;
  };
  const toolResult = async (name: string, args: Record<string, unknown>) => {
    if (journeyAgent === undefined) {
      throw new Error("history journey agent is not connected");
    }
    return journeyAgent.call(name, args);
  };
  const patchApp = (before: string, after: string) =>
    [
      "*** Begin Patch",
      "*** Update File: src/app.tsx",
      "@@",
      ...before.split("\n").map((line) => `-${line}`),
      ...after.split("\n").map((line) => `+${line}`),
      "*** End Patch",
    ].join("\n");
  const expectRunningVersion = async (
    label: string,
    asset: Uint8Array,
    navigation: "initial" | "reload" | "stable" | "restart" = "reload",
  ) => {
    const response = await fetch(runtime.browserUrl);
    const serverDocument = await response.text();
    expect(response.status, serverDocument).toBe(200);
    expect(serverDocument).toContain("data-ssr-root");
    expect(serverDocument).toContain(label);
    if (navigation === "restart") {
      await page.close();
      page = await openedBrowser.newPage();
    }
    if (navigation === "initial" || navigation === "restart") await page.goto(runtime.browserUrl);
    await expect
      .poll(
        async () => {
          try {
            const current = await page.evaluate(() => ({
              label: document.querySelector("[data-project-application] main")?.textContent,
              origin: performance.timeOrigin,
            }));
            if (
              navigation === "reload" &&
              (documentOrigin === undefined || current.origin <= documentOrigin)
            )
              return undefined;
            if (navigation === "stable" && current.origin !== documentOrigin) return undefined;
            return current.label;
          } catch {
            return undefined;
          } // A reload destroys the prior evaluation context.
        },
        {
          timeout: 30_000,
          interval: 100,
        },
      )
      .toBe(label);
    const currentOrigin = await page.evaluate(() => performance.timeOrigin);
    if (navigation === "stable") expect(currentOrigin).toBe(documentOrigin);
    documentOrigin = currentOrigin;
    expect((await activeBrowserRelease(runtime.browserUrl)).asset).toEqual(asset);
  };
  await expectRunningVersion("Latest", PNG_A, "initial");

  const historicalAgent = await attachMcp();

  const viewMember = await historyControl<{
    selection: { generation: number };
    activation: { kind: string };
  }>(controlPath, {
    kind: "view_revision",
    operationId: "view-member",
    target: { kind: "revision", selector: selector(member.accepted) },
  });
  expect(viewMember.activation, JSON.stringify(viewMember)).toMatchObject({ kind: "active" });
  expect((await runtime.status()).viewing).toMatchObject({
    selection: { mode: "historical", target: selector(member.accepted) },
    activation: { kind: "active" },
  });
  await expectRunningVersion("Member one", PNG_A);
  const guarded = await toolResult("apply_patch", {
    patch: patchApp(
      'export default function App() { return <main class="p-4 logo">Latest</main>; }',
      'export default function App() { return <main class="p-4 logo">Guarded edit</main>; }',
    ),
  });
  expect(guarded).toMatchObject({
    isError: false,
    value: {
      outcome: "refused",
      diagnostics: [
        {
          code: "KST_HISTORY_STATE_CONFLICT",
          fault: "user",
          repair: { id: "resolve-history-state", params: { reason: "historical-mode" } },
        },
      ],
    },
  });
  expect(await readFile(appPath)).toEqual(latestBytes);
  const detachedHistorical = await projectControl(controlPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "detach-agent",
    attachmentId: historicalAgent.attachmentId,
    credential: historicalAgent.credential,
  });
  expect(detachedHistorical.ok).toBe(true);
  journeyAgent = undefined;
  const viewTarget = await historyControl<{
    selection: { generation: number };
    activation: { kind: string };
  }>(controlPath, {
    kind: "view_revision",
    operationId: "view-work",
    target: { kind: "revision", selector: selector(target.accepted) },
  });
  expect(viewTarget.activation, JSON.stringify(viewTarget)).toMatchObject({ kind: "active" });
  expect(viewTarget.selection.generation).toBeGreaterThan(viewMember.selection.generation);
  await expectRunningVersion("Target", PNG_B);
  expect((await runtime.status()).session).toMatchObject({
    kind: "accepted",
    head: latest.accepted.head,
  });
  expect(await readFile(appPath)).toEqual(latestBytes);

  const returnedLatest = await historyControl<{
    selection: { generation: number };
    activation: { kind: string };
  }>(controlPath, {
    kind: "view_revision",
    operationId: "return-latest",
    target: { kind: "latest" },
  });
  expect(returnedLatest.activation, JSON.stringify(returnedLatest)).toMatchObject({
    kind: "active",
  });
  expect(returnedLatest.selection.generation).toBeGreaterThan(viewTarget.selection.generation);
  await expectRunningVersion("Latest", PNG_A);

  // The browser journey below covers a dirty-workspace restore refusal (KST_HISTORY_STATE_CONFLICT) and an
  // unavailable retained target held while the proven application keeps running.
  const selectedAgain = await historyControl<{
    selection: { generation: number };
    activation: { kind: string };
  }>(controlPath, {
    kind: "view_revision",
    operationId: "view-work-again",
    target: { kind: "revision", selector: selector(target.accepted) },
  });
  expect(selectedAgain.activation, JSON.stringify(selectedAgain)).toMatchObject({ kind: "active" });
  expect(selectedAgain.selection.generation).toBeGreaterThan(returnedLatest.selection.generation);
  await expectRunningVersion("Target", PNG_B);

  await resourceService!.close();
  resourceService = undefined;
  runtime = await startRuntime(selected, {});
  await expect
    .poll(async () => (await runtime.status()).viewing, {
      timeout: 60_000,
      interval: 100,
    })
    .toMatchObject({
      selection: {
        mode: "historical",
        generation: selectedAgain.selection.generation,
        target: selector(target.accepted),
      },
      activation: { kind: "active" },
    });
  await expectRunningVersion("Target", PNG_B, "restart");
  expect((await runtime.status()).session).toMatchObject({
    kind: "accepted",
    head: latest.accepted.head,
  });
  expect(await readFile(appPath)).toEqual(latestBytes);

  const restored = await historyControl<{
    outcome: string;
    target: unknown;
    accepted: ReturnType<typeof selector>;
    delivery: RestoreDeliveryObservationV1;
  }>(controlPath, {
    kind: "restore_revision",
    operationId: "restore-view",
    target: { kind: "view" },
  });
  expect(restored).toMatchObject({ outcome: "accepted", target: selector(target.accepted) });
  expect(restored.delivery.sourceSynchronization).toMatchObject({ kind: "synchronized" });
  expect(restored.delivery.application.kind).not.toBe("unknown");
  expect(restored.delivery.servedPromotion.kind).not.toBe("unknown");
  const restoredMaterial = await waitForServed(runtime, 7);
  expect(restored.accepted).toEqual(selector(restoredMaterial.accepted));
  expect(restoredMaterial.material.source).toEqual(target.material.source);
  expect(restoredMaterial.material.assets).toEqual(target.material.assets);
  expect(await readFile(appPath)).toEqual(Buffer.from(app("Target")));
  expect(await readFile(assetPath)).toEqual(Buffer.from(PNG_B));
  expect((await runtime.status()).viewing).toMatchObject({ selection: { mode: "latest" } });
  expect(await runtime.status()).toMatchObject({
    application: { kind: "active" },
    promotion: { kind: "served" },
  });
  await expectRunningVersion("Target", PNG_B);
  expect((await readRevision(restoredMaterial.accepted)).revision).toMatchObject({
    title: "Restore revision: Update public/logo.png",
    restoreProvenance: { kind: "revision", target: selector(target.accepted) },
  });
  const noop = await historyControl<{ outcome: string; accepted: ReturnType<typeof selector> }>(
    controlPath,
    {
      kind: "restore_revision",
      operationId: "restore-again",
      target: { kind: "revision", selector: selector(target.accepted) },
    },
  );
  expect(noop).toMatchObject({
    outcome: "unchanged",
    accepted: selector(restoredMaterial.accepted),
  });
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 7 } });
  expect((await readRevision(latest.accepted)).revision).toMatchObject({
    title: "Update public/logo.png",
    restoreProvenance: null,
  });

  await attachMcp();
  // Other writers and history restoration moved this conversation's retained basis.
  const restoredSource = await toolResult("source_read", { selections: [{ path: "src/app.tsx" }] });
  expect(restoredSource.value).toMatchObject({
    outcome: "read",
    rows: [{ text: expect.stringContaining("Target") }],
  });

  const invalid = await toolResult("apply_patch", {
    patch: patchApp(
      'export default function App() { return <main class="p-4 logo">Target</main>; }',
      'const invalidAssignment: string = 1;\nexport default function App() { return <main class="p-4 logo">Repaired draft</main>; }',
    ),
    metadata: { title: "Repair draft after restore", description: "Keep the pending intent" },
  });
  expect(invalid.value).toMatchObject({ status: "drafted", draft: { dirty: true } });
  expect(await readFile(appPath, "utf8")).toBe(app("Target"));
  // While an agent's working draft is dirty, restore and reprint refuse and nothing moves.
  const dirtyRestore = await projectControl(controlPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "history",
    request: {
      kind: "restore_revision",
      operationId: "restore-dirty",
      target: { kind: "revision", selector: selector(latest.accepted) },
    },
  });
  expect(dirtyRestore, JSON.stringify(dirtyRestore)).toMatchObject({
    ok: true,
    result: {
      kind: "history",
      result: {
        outcome: "refused",
        diagnostics: [
          { code: "KST_HISTORY_STATE_CONFLICT", repair: { params: { reason: "dirty-draft" } } },
        ],
      },
    },
  });
  const dirtyReprint = await toolResult("reprint", { paths: ["src/app.tsx"] });
  expect(dirtyReprint.value, dirtyReprint.text).toMatchObject({
    outcome: "served",
    value: {
      kind: "refused",
      diagnostics: [
        { code: "KST_HISTORY_STATE_CONFLICT", repair: { params: { reason: "dirty-draft" } } },
      ],
    },
  });
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 7 } });
  const repaired = await toolResult("apply_patch", {
    patch: patchApp(
      "const invalidAssignment: string = 1;",
      'const validAssignment: string = "ok";',
    ),
  });
  expect(repaired.value).toMatchObject({
    status: "saved",
    savedBasis: { kind: "project", snapshot: { head: { seq: 8 } } },
  });
  const repairedMaterial = await waitForServed(runtime, 8);
  expect((await readRevision(repairedMaterial.accepted)).revision).toMatchObject({
    title: "Repair draft after restore",
    description: "Keep the pending intent",
  });
  // The saved draft is clean, so a restore proceeds.
  await expect(
    vi.waitFor(
      () =>
        historyControl<{ outcome: string }>(controlPath, {
          kind: "restore_revision",
          operationId: "restore-after-repair",
          target: { kind: "revision", selector: selector(target.accepted) },
        }),
      { timeout: 30_000, interval: 100 },
    ),
  ).resolves.toMatchObject({ outcome: "accepted" });
  await waitForServed(runtime, 9);

  // A discarded dirty draft also lets a restore proceed.
  await toolResult("source_read", { selections: [{ path: "src/app.tsx" }] });
  const dirtyAgain = await toolResult("apply_patch", {
    patch: patchApp(
      'export default function App() { return <main class="p-4 logo">Target</main>; }',
      'const invalidAssignment: string = 1;\nexport default function App() { return <main class="p-4 logo">Discarded draft</main>; }',
    ),
  });
  expect(dirtyAgain.value, dirtyAgain.text).toMatchObject({
    status: "drafted",
    draft: { dirty: true },
  });
  const discarded = await toolResult("discard_draft", {});
  expect(discarded.value, discarded.text).toMatchObject({
    status: "discarded",
    draft: { dirty: false },
  });
  await expect(
    vi.waitFor(
      () =>
        historyControl<{ outcome: string }>(controlPath, {
          kind: "restore_revision",
          operationId: "restore-after-discard",
          target: { kind: "revision", selector: selector(repairedMaterial.accepted) },
        }),
      { timeout: 30_000, interval: 100 },
    ),
  ).resolves.toMatchObject({ outcome: "accepted" });
  await waitForServed(runtime, 10);

  await resourceService!.close();
  resourceService = undefined;
  const persisted = new PGlite(join(selected.project.karstDirectory, "runtime", "pglite"));
  try {
    expect(
      (await persisted.query("select value from public.note where id = $1", [rowId])).rows,
    ).toEqual([{ value: "current data" }]);
  } finally {
    await persisted.close();
  }
}, 1_200_000);

it("drives browser history with Pi stopped, two tabs, preserved input and a complete restore", async () => {
  const selected = await fixture({
    styled: true,
    ssr: true,
    defaultExecutor: "esm",
    readinessTimeoutMs: 120_000,
    helm: true,
  });
  const appPath = join(selected.project.root, "src/app.tsx");
  const assetPath = join(selected.project.root, "public/logo.png");
  const app = (label: string) =>
    'import "./App.css";\nimport { collection } from "karst/db";\n' +
    'export const Note = collection("note", { value: { type: "text", required: true } });\n' +
    `export default function App() { return <main class="p-4 logo">${label}</main>; }\n`;
  const laterSourcePath = join(selected.project.root, "src/Extra.tsx");
  const laterAssetPath = join(selected.project.root, "public/extra.png");
  await writeFile(appPath, app("History opening"));
  const runtime = await startRuntime(selected, {});
  const opening = await waitForServed(runtime, 0);
  // Files added after the opening; restoring the opening removes them.
  await writeFile(laterSourcePath, "export function Extra() { return <aside>extra</aside>; }\n");
  await waitForServed(runtime, 1);
  await writeFile(laterAssetPath, PNG_B);
  await waitForServed(runtime, 2);
  await writeFile(appPath, app("History latest"));
  await waitForServed(runtime, 3);
  await writeFile(assetPath, PNG_B);
  const latest = await waitForServed(runtime, 4);
  const controlPath = resourceService!.controlSocketPath;
  const selector = (accepted: typeof opening.accepted) => ({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  const openingSelector = selector(opening.accepted);
  const revision = () =>
    historyControl<{ revision: RevisionAnnotationV1 }>(controlPath, {
      kind: "read_history",
      query: { kind: "revision", selector: openingSelector },
    });
  const milestones = () =>
    historyControl<{ entries: ProjectMilestoneSummaryV1[]; defaultMilestoneId: string | null }>(
      controlPath,
      { kind: "read_history", query: { kind: "milestones", limit: 25 } },
    );
  interface Locator {
    click(): Promise<void>;
    fill(value: string): Promise<void>;
    inputValue(): Promise<string>;
    count(): Promise<number>;
    textContent(): Promise<string | null>;
    getAttribute(name: string): Promise<string | null>;
    locator(selector: string): Locator;
    first(): Locator;
    getByRole(role: "button", options: { name: string; exact: boolean }): Locator;
  }
  interface RoutedResponse {
    status(): number;
    json(): Promise<unknown>;
  }
  interface Route {
    request(): { postDataJSON(): unknown };
    fetch(): Promise<RoutedResponse>;
    abort(reason: string): Promise<void>;
    continue(): Promise<void>;
    fulfill(options: { response: RoutedResponse }): Promise<void>;
  }
  interface Page {
    route(pattern: string, handler: (route: Route) => Promise<void>): Promise<void>;
    goto(url: string): Promise<unknown>;
    locator(selector: string): Locator;
    evaluate<T>(fn: () => T): Promise<T>;
  }
  // Each tab in its own context, so the two tabs share no browser storage.
  const page = await (await openJourneyContext<Page>()).newPage();
  const second = await (await openJourneyContext<Page>()).newPage();
  const action = (tab: Page, name: string) => tab.locator(`[data-history-action="${name}"]`);
  const field = (tab: Page, name: string) => tab.locator(`[data-history-input="${name}"]`);
  // A milestone's rarer actions are items of its "…" menu.
  const menuAction = async (tab: Page, name: string) => {
    // The menu button shows `loading` while the last menu action's refresh runs.
    await expect
      .poll(() => action(tab, "milestone-menu").getAttribute("aria-busy"))
      .not.toBe("true");
    await action(tab, "milestone-menu").click();
    await action(tab, name).click();
  };
  // Details open in the row and a second click closes them: open only a closed row.
  const openMilestone = async (tab: Page, id: string) => {
    const details = tab
      .locator(`[data-history-milestone="${id}"]`)
      .locator('[data-history-action="milestone-detail"]');
    if ((await details.getAttribute("aria-expanded")) !== "true") await details.click();
  };
  // The revision's milestone is the catalog Select: open it, then choose the option.
  const chooseMilestone = async (tab: Page, id: string) => {
    await field(tab, "revision-milestone").click();
    await tab.locator(`[role="option"][data-key="${id}"]`).click();
  };
  const waitApp = async (tab: Page, label: string) => {
    await expect
      .poll(
        async () => {
          try {
            return await tab.evaluate(
              () => document.querySelector("[data-project-application] main")?.textContent,
            );
          } catch {
            return null;
          }
        },
        { timeout: 30_000, interval: 100 },
      )
      .toBe(label);
    await expect
      .poll(() => tab.locator("[data-history-installed]").getAttribute("data-history-installed"), {
        timeout: 30_000,
        interval: 100,
      })
      .toBe("active");
    await expect
      .poll(
        async () =>
          (await tab.locator("[data-history-pending]").count()) === 0 ||
          (await action(tab, "retry-operation").count()) > 0,
      )
      .toBe(true);
    if ((await action(tab, "retry-operation").count()) > 0) {
      await action(tab, "retry-operation").click();
      await expect.poll(() => tab.locator("[data-history-pending]").count()).toBe(0);
    }
  };
  const origins = () =>
    Promise.all([page, second].map((tab) => tab.evaluate(() => performance.timeOrigin)));
  const waitReloads = async (before: readonly number[], label: string) => {
    for (const [index, tab] of [page, second].entries()) {
      await expect
        .poll(
          async () => {
            try {
              return await tab.evaluate(() => performance.timeOrigin);
            } catch {
              return before[index];
            }
          },
          { timeout: 30_000, interval: 100 },
        )
        .not.toBe(before[index]);
      await waitApp(tab, label);
    }
  };
  for (const tab of [page, second]) {
    await tab.goto(runtime.browserUrl);
    // Helm starts closed in a fresh tab; the tab keeps it open across the reloads below.
    await tab
      .locator(
        '[data-helm-dock-place]:not([data-helm-standalone]) [data-helm-dock-action="studio"], [data-helm-shell-action="open"]',
      )
      .first()
      .click();
    await tab.locator('[data-helm-tab="history"]').click();
    await waitApp(tab, "History latest");
  }
  const createRequests: ProjectHistoryRequestV1[] = [];
  const restoreReplies: unknown[] = [];
  await page.route("**/__karst/history/commands", async (route) => {
    const request = route.request().postDataJSON() as ProjectHistoryRequestV1;
    if (request.kind === "update_history" && request.operation.kind === "create-milestone") {
      createRequests.push(request);
      if (createRequests.length === 1) {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort("failed");
        return;
      }
    }
    if (request.kind === "restore_revision") {
      const response = await route.fetch();
      restoreReplies.push(await response.json());
      await route.fulfill({ response });
    } else await route.continue();
  });
  await action(page, "milestones").click();
  await action(page, "new-milestone").click();
  await field(page, "new-title").fill("Browser checkpoint");
  await field(page, "new-description").fill("Created without starting Pi");
  await action(page, "create-milestone").click();
  await expect.poll(async () => (await milestones()).entries.length).toBe(1);
  await expect.poll(() => action(page, "retry-operation").count()).toBe(1);
  // The committed response was lost. A fresh document must reconcile the exact saved request.
  await page.goto(runtime.browserUrl);
  await waitApp(page, "History latest");
  expect(createRequests).toHaveLength(2);
  expect(createRequests[1]).toEqual(createRequests[0]);
  expect((await milestones()).entries).toHaveLength(1);
  const group = (await milestones()).entries[0]!;
  await openMilestone(page, group.id);
  await menuAction(page, "set-default-milestone");
  await expect.poll(async () => (await milestones()).defaultMilestoneId).toBe(group.id);
  // An empty milestone needs an explicit target; no member is invented.
  await menuAction(page, "complete-milestone-latest");
  await expect
    .poll(async () => (await milestones()).entries[0])
    .toMatchObject({
      status: "completed",
      memberCount: 0,
      returnTarget: selector(latest.accepted),
    });
  expect((await milestones()).defaultMilestoneId).toBeNull();

  await menuAction(page, "reopen-milestone");
  await expect
    .poll(async () => (await milestones()).entries[0])
    .toMatchObject({ status: "open", returnTarget: selector(latest.accepted) });
  await field(page, "milestone-title").fill("Browser checkpoint renamed");
  await field(page, "milestone-description").fill("Edited from the browser");
  await action(page, "save-milestone").click();
  await expect
    .poll(async () => (await milestones()).entries[0])
    .toMatchObject({ title: "Browser checkpoint renamed", description: "Edited from the browser" });

  // The same controls also work while the real MCP agent attachment is held.
  const attached = await projectControl(controlPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
  if (!attached.ok || attached.result.kind !== "attachment")
    throw new Error(JSON.stringify(attached));
  journeyAgent = await openHistoryAgent(
    resourceService!.agentSocketPath,
    attached.result.attachment.credential,
  );
  // Details expand in the row and a second click collapses them: open only a collapsed row.
  const selectOpening = async (tab: Page) => {
    await action(tab, "revisions").click();
    const details = tab
      .locator(
        `[data-history-revision="${openingSelector.acceptedRevisionId}/${openingSelector.acceptedRecordId}"]`,
      )
      .locator('[data-history-action="revision-detail"]');
    if ((await details.getAttribute("aria-expanded")) !== "true") await details.click();
    // The detail it replaced slides shut before the next control is looked up.
    await expect.poll(() => tab.locator("[data-history-revision-detail]").count()).toBe(1);
  };
  await selectOpening(page);
  await field(page, "revision-title").fill("Browser annotated opening");
  await action(page, "save-revision").click();
  await expect
    .poll(async () => (await revision()).revision.title)
    .toBe("Browser annotated opening");
  await expect
    .poll(() => second.locator("[data-history-panel]").textContent())
    .toContain("Browser annotated opening");
  // Nonconsecutive members retain their accepted order; deletion only ungroups them.
  await chooseMilestone(page, group.id);
  await action(page, "save-revision").click();
  await expect.poll(async () => (await revision()).revision.milestoneId).toBe(group.id);
  await page
    .locator(
      `[data-history-revision="${latest.accepted.acceptedRevisionId}/${latest.accepted.acceptedRecordId}"]`,
    )
    .locator('[data-history-action="revision-detail"]')
    .click();
  await expect.poll(() => page.locator("[data-history-revision-detail]").count()).toBe(1);
  await chooseMilestone(page, group.id);
  await action(page, "save-revision").click();
  await expect.poll(async () => (await milestones()).entries[0]?.memberCount).toBe(2);
  await action(page, "milestones").click();
  await openMilestone(page, group.id);
  await menuAction(page, "complete-milestone");
  await expect
    .poll(async () => (await milestones()).entries[0])
    .toMatchObject({ status: "completed", returnTarget: selector(latest.accepted) });
  await menuAction(page, "reopen-milestone");
  await expect.poll(async () => (await milestones()).entries[0]?.status).toBe("open");
  await menuAction(page, "set-default-milestone");
  await expect.poll(async () => (await milestones()).defaultMilestoneId).toBe(group.id);
  await menuAction(page, "delete-milestone");
  // Deleting asks first, in a destructive confirmation dialog.
  await action(page, "confirm-delete-milestone").click();
  await expect.poll(async () => (await milestones()).entries.length).toBe(0);
  // With no row left, focus goes to the section's New milestone.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-history-action")))
    .toBe("new-milestone");
  expect((await milestones()).defaultMilestoneId).toBeNull();
  expect((await revision()).revision.milestoneId).toBeNull();
  await selectOpening(page);
  await selectOpening(second);
  await field(second, "revision-description").fill("My unsaved note");
  await historyControl(controlPath, {
    kind: "update_history",
    operationId: "external-annotation",
    operation: {
      kind: "annotate-revision",
      selector: openingSelector,
      expectedVersion: (await revision()).revision.version,
      metadata: { description: "External note" },
    },
  });
  await action(second, "save-revision").click();
  await expect
    .poll(() => second.locator("[data-history-error]").textContent())
    .toMatch(/KST_[A-Z0-9_]+/u);
  expect(await field(second, "revision-description").inputValue()).toBe("My unsaved note");
  expect((await revision()).revision.description).toBe("External note");

  for (const [tab, message] of [
    [page, "tab one unsent"],
    [second, "tab two unsent"],
  ] as const) {
    await tab.locator('[data-helm-tab="chat"]').click();
    await tab.locator("#helm-section-chat [data-conversation-input]").fill(message);
    await tab.locator('[data-helm-tab="history"]').click();
  }
  await action(page, "view-revision").click();
  await waitApp(page, "History opening");
  await waitApp(second, "History opening");
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 4 } });
  expect(await readFile(appPath, "utf8")).toBe(app("History latest"));
  for (const [tab, message] of [
    [page, "tab one unsent"],
    [second, "tab two unsent"],
  ] as const) {
    await tab.locator('[data-helm-tab="chat"]').click();
    expect(await tab.locator("#helm-section-chat [data-conversation-input]").textContent()).toBe(
      message,
    );
    await tab.locator('[data-helm-tab="history"]').click();
  }
  await selectOpening(second);
  expect(await field(second, "revision-description").inputValue()).toBe("My unsaved note");
  await action(page, "return-latest").click();
  await waitApp(page, "History latest");
  await waitApp(second, "History latest");
  await selectOpening(page);
  if (runtime.session.kind !== "ready") throw new Error("history session is unavailable");
  const unavailable = vi
    .spyOn(runtime.session.acceptedHistory, "loadAcceptedRevision")
    .mockRejectedValueOnce(new Error("injected retained material outage"));
  try {
    await action(page, "view-revision").click();
    await expect
      .poll(async () => (await runtime.status()).viewing)
      .toMatchObject({
        selection: { mode: "historical", target: openingSelector },
        activation: { kind: "held", reason: "unavailable" },
      });
    await expect
      .poll(() => page.locator("[data-history-summary]").textContent())
      .toContain("Start held");
    await waitApp(page, "History latest");
  } finally {
    unavailable.mockRestore();
  }
  const beforeRecovery = await origins();
  await action(page, "return-latest").click();
  await expect
    .poll(async () => (await runtime.status()).viewing)
    .toMatchObject({ selection: { mode: "latest" } });
  await waitReloads(beforeRecovery, "History latest");
  await selectOpening(page);
  await action(page, "view-revision").click();
  await waitApp(page, "History opening");
  await waitApp(second, "History opening");
  // A saved editor change stays in the latest workspace while historical mode runs.
  await writeFile(appPath, app("Unaccepted local work"));
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect((await runtime.status()).session).toMatchObject({
    kind: "accepted",
    head: latest.accepted.head,
  });
  await action(page, "restore-view").click();
  await action(page, "confirm-restore").click();
  await expect
    .poll(() => page.locator("[data-history-error]").textContent())
    .toContain("KST_HISTORY_STATE_CONFLICT");
  expect(restoreReplies.at(-1)).toMatchObject({
    outcome: "refused",
    diagnostics: [
      { code: "KST_HISTORY_STATE_CONFLICT", repair: { params: { reason: "dirty-workspace" } } },
    ],
  });
  expect(await readFile(appPath, "utf8")).toBe(app("Unaccepted local work"));
  await writeFile(appPath, app("History latest"));
  const beforeRestore = await origins();
  await action(page, "restore-view").click();
  await action(page, "confirm-restore").click();
  const restored = await waitForServed(runtime, 5);
  expect(restored.material.source).toEqual(opening.material.source);
  expect(restored.material.assets).toEqual(opening.material.assets);
  await expect(readFile(laterSourcePath)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(laterAssetPath)).rejects.toMatchObject({ code: "ENOENT" });
  await waitReloads(beforeRestore, "History opening");
  expect((await runtime.status()).viewing).toMatchObject({ selection: { mode: "latest" } });
  const restoredAnnotation = await historyControl<{ revision: RevisionAnnotationV1 }>(controlPath, {
    kind: "read_history",
    query: { kind: "revision", selector: selector(restored.accepted) },
  });
  expect(restoredAnnotation.revision.restoreProvenance).toMatchObject({
    kind: "revision",
    target: openingSelector,
  });
  const later = await historyControl<{ revision: RevisionAnnotationV1 }>(controlPath, {
    kind: "read_history",
    query: { kind: "revision", selector: selector(latest.accepted) },
  });
  expect(later.revision.accepted).toEqual(selector(latest.accepted));
  journeyAgent.close();
  journeyAgent = undefined;
  // Application rows across historical activation and restore: the control-plane journey above.
}, 600_000);

it("serves final opening and native successor, then reopens the exact accepted record", async () => {
  const { project, dependencies, browserPort } = await fixture({ styled: true });
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const opening = await service.status();
  expect(opening, JSON.stringify(opening)).toMatchObject({
    sourceSynchronization: { kind: "synchronized" },
    application: { kind: "active" },
    promotion: { kind: "served", availability: "active" },
    delivery: { kind: "served", acceptedHead: { seq: 0 } },
  });

  await writeFile(join(project.root, "src/app.tsx"), styledSource("Successor", "p-4 logo"));
  try {
    await expect
      .poll(async () => service!.status(), {
        timeout: 60_000,
        interval: 100,
      })
      .toMatchObject({ delivery: { kind: "served", acceptedHead: { seq: 1 } } });
  } catch (error) {
    throw new Error(`successor did not serve: ${JSON.stringify(await service.status())}`, {
      cause: error,
    });
  }
  const successor = await service.status();
  expect(successor.session.kind).toBe("accepted");
  expect(successor.acknowledgement.kind).toBe("present");
  expect(successor.sourceSynchronization).toMatchObject({ kind: "synchronized" });
  expect(await readFile(join(project.root, "src/app.tsx"), "utf8")).toBe(
    styledSource("Successor", "p-4 logo"),
  );
  const servedBeforeRestart = await activeBrowserRelease(service.browserUrl);
  expect(servedBeforeRestart.asset).toEqual(PNG_A);
  expect(servedBeforeRestart.assetContentType).toBe("image/png");
  expect(servedBeforeRestart.stylesheetContentType).toBe("text/css");
  expect(new TextDecoder().decode(servedBeforeRestart.stylesheet)).toContain(".p-4");

  await service.close();
  service = undefined;
  const history = await openProjectAcceptedHistoryReadOnly(project);
  const selector = history.currentSelector();
  if (selector === null) throw new Error("fixture has no accepted successor");
  const evidence = await history.loadEvidence(selector);
  const retained = await history.loadAcceptedRevisionMaterial(selector);
  await history.close();
  expect(evidence.records).toHaveLength(2);
  const detached = await verifyAcceptedHistoryEvidence(evidence);
  const retainedApp = detached.material.source.files.find((file) => file.path === "src/app.tsx");
  const retainedStyle = detached.material.source.files.find((file) => file.path === "src/App.css");
  if (retainedApp === undefined || retainedStyle === undefined) {
    throw new Error("detached accepted source closure is incomplete");
  }
  expect(detached.accepted.head).toEqual(selector.head);
  expect(detached.accepted.acceptedRecordId).toBe(selector.acceptedRecordId);
  expect(new TextDecoder().decode(retainedApp.bytes)).toBe(styledSource("Successor", "p-4 logo"));
  expect(new TextDecoder().decode(retainedStyle.bytes)).toBe(STYLE_SOURCE);
  expect(detached.material.assets.assets).toEqual([{ path: "public/logo.png", bytes: PNG_A }]);
  expect(detached.accepted.styleRoot).toMatchObject({ kind: "accepted-style-state" });
  expect(detached.material.stylePublication?.acceptedStyleStateId).toBe(
    detached.accepted.styleRoot?.acceptedStyleStateId,
  );
  const retainedStylesheet = await retainedAcceptedStylesheetV2(retained);
  expect(retainedStylesheet?.bytes).toEqual(servedBeforeRestart.stylesheet);
  expect(detached.material.deliveryIntent?.intentId).toBe(detached.accepted.deliveryIntentId);
  expect(detached.material).toEqual(retained.material);
  const stopped = await inspectStoppedProject(project);
  expect(stopped.session).toEqual(successor.session);
  expect(stopped.acknowledgement).toEqual(successor.acknowledgement);
  expect(stopped.saved).toEqual({ kind: "unavailable", reason: "service-stopped" });
  expect(stopped.statusRevision).toBe(successor.statusRevision);
  expect(stopped.sourceSynchronization).toMatchObject({ kind: "held" });
  expect(stopped.delivery).toEqual(successor.delivery);
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  const restarted = service;
  // Status reports held while startup assessment runs (620c731a4); wait for it to settle.
  const reopened = await vi.waitFor(
    async () => {
      const status = await restarted.status();
      expect(status.sourceSynchronization).toMatchObject({ kind: "synchronized" });
      return status;
    },
    { timeout: 30_000, interval: 100 },
  );
  expect(reopened.delivery, JSON.stringify(reopened)).toEqual(successor.delivery);
  expect(reopened.sourceSynchronization).toMatchObject({ kind: "synchronized" });
  expect(reopened.application).toMatchObject({ kind: "active" });
  expect(reopened.promotion).toMatchObject({ kind: "served", availability: "active" });
  expect(await readFile(join(project.root, "src/app.tsx"), "utf8")).toBe(
    styledSource("Successor", "p-4 logo"),
  );
  const servedAfterRestart = await activeBrowserRelease(service.browserUrl);
  expect(servedAfterRestart.release).toEqual(servedBeforeRestart.release);
  expect(servedAfterRestart.stylesheet).toEqual(servedBeforeRestart.stylesheet);
  expect(servedAfterRestart.asset).toEqual(PNG_A);
  expect(servedAfterRestart.assetContentType).toBe("image/png");
}, 180_000);

it("relaunches the served revision when its host dies after restart without an edit", async () => {
  // Fresh state isolates boot settlement: no live edit may mark this host as browser-served.
  const selected = await fixture();
  const hostProcesses: number[] = [];
  const hooks = { onHostProcessCreated: (processId: number) => hostProcesses.push(processId) };
  let runtime = await startRuntime(selected, hooks);
  const opening = await waitForServed(runtime, 0);
  const release = await activeBrowserReleaseIdentity(runtime.browserUrl);
  await resourceService!.close();
  resourceService = undefined;

  runtime = await startRuntime(selected, hooks);
  await waitForServed(runtime, 0);
  expect(hostProcesses).toHaveLength(2);
  const restarted = await runtime.status();
  expectExactRuntimeIdentity(restarted, opening.accepted);
  if (restarted.application.kind !== "active" || restarted.promotion.kind !== "served") {
    throw new Error("restarted host was not admitted");
  }
  const manifestDigest = restarted.application.manifestDigest;
  const cursor = restarted.promotion.promotionCursor;
  process.kill(hostProcesses[1]!, "SIGKILL");

  await vi.waitFor(
    async () => {
      expect(hostProcesses).toHaveLength(3);
      const recovered = await runtime.status();
      expectExactRuntimeIdentity(recovered, opening.accepted);
      if (recovered.application.kind !== "active" || recovered.promotion.kind !== "served") {
        throw new Error("lost host has not recovered");
      }
      expect(recovered.application.manifestDigest).not.toBe(manifestDigest);
      expect(recovered.promotion.promotionCursor.epoch).toBe(cursor.epoch);
      expect(recovered.promotion.promotionCursor.seq).toBeGreaterThan(cursor.seq);
    },
    { timeout: 60_000, interval: 100 },
  );
  expect(new Set(hostProcesses).size).toBe(3);
  expect(await activeBrowserReleaseIdentity(runtime.browserUrl)).toEqual(release);
  expect((await acceptedMaterial(runtime)).accepted).toEqual(opening.accepted);
}, 180_000);

it("joins retained assessment, interrupted delivery, restart, and an immediate successor", async () => {
  const selected = await fixture();
  const hostProcesses: number[] = [];
  const successorExecutions: ("none" | "created" | "reused" | "updated")[] = [];
  let interruptDelivery = false;
  let runtime = await startRuntime(selected, {
    onHostProcessCreated: (processId) => hostProcesses.push(processId),
    onRuntimeSuccessorActivated: (disposition) => successorExecutions.push(disposition),
    deliveryFaults: {
      async afterPublicationActivation() {
        if (!interruptDelivery) return;
        throw new Error("injected joined delivery interruption");
      },
    },
  });
  const appPath = join(selected.project.root, "src/app.tsx");
  const opening = await waitForServed(runtime, 0);
  expect(hostProcesses, "opening must launch one application host").toHaveLength(1);
  const openingStatus = await runtime.status();
  expectExactRuntimeIdentity(openingStatus, opening.accepted);
  expect(
    await projectSourceManifestId(
      (await buildCanonicalProjectSource(opening.material.source)).manifest,
    ),
  ).toBe(opening.accepted.sourceManifestId);
  expect(openingStatus.acknowledgement).toMatchObject({
    kind: "present",
    acknowledgement: { head: opening.accepted.head },
  });

  if (runtime.session.kind !== "ready") throw new Error("fixture final history is unavailable");
  const staleSnapshot = runtime.session.acceptedSnapshot();
  const staleLoaded = await runtime.session.acceptedHistory.loadAcceptedRevision(
    staleSnapshot.accepted,
  );
  if (staleLoaded.kind !== "loaded") throw new Error(JSON.stringify(staleLoaded));
  const stalePrior = staleLoaded.material.source.files.find((file) => file.path === "src/app.tsx");
  if (stalePrior === undefined) throw new Error("fixture App source is unavailable");
  const staleChange: BoundProjectChange = Object.freeze({
    kind: "source-change",
    version: 1,
    basis: staleSnapshot,
    changes: Object.freeze([
      Object.freeze({
        operation: "replace-source-unit",
        path: stalePrior.path,
        expectedContentHash: await sourceContentHash(stalePrior.bytes),
        source: new TextEncoder().encode(source("Stale successor")),
      }),
    ]) as SourceChangeV1["changes"],
  });

  const preview = await previewSourceChange(runtime, source("Assessed successor"));
  expect(preview.kind).toBe("ready");
  expect(preview.assessment?.outcome).toBe("allow");
  expect(preview.work.preparation).toHaveLength(1);
  expect(preview.work.gate).toHaveLength(1);
  expect(runtime.session.acceptedHistory.accepted()).toEqual(opening.accepted);
  expectExactRuntimeIdentity(await runtime.status(), opening.accepted);

  const committed = await submitSourceChange(runtime, {
    nextSource: source("Committed successor"),
    label: "joined-production-commit",
  });
  expect(committed.kind).toBe("accepted");
  if (committed.kind !== "accepted") throw new Error(JSON.stringify(committed));
  expect(committed.accepted.head.seq).toBe(1);
  const assessmentWork = committed.work.find((row) => row.phase === "assessment");
  const commitWork = committed.work.find((row) => row.phase === "commit");
  if (assessmentWork?.phase !== "assessment" || commitWork?.phase !== "commit") {
    throw new Error("joined mutation omitted assessment or commit work");
  }
  expect(assessmentWork.work.preparation).toHaveLength(1);
  expect(assessmentWork.work.gate).toHaveLength(1);
  expect(commitWork.work).toMatchObject({
    nativeInput: [],
    preparation: [],
    gate: [],
  });
  // The invocation answers after its publication. The folder step settles on its own and may
  // still be `pending` then (a slow folder write under load); status reports it synchronized.
  expect(["pending", "synchronized"]).toContain(committed.delivery.sourceSynchronization.kind);
  expect(committed.delivery.sourceSynchronization).toMatchObject({
    acceptedHead: committed.accepted.head,
  });
  expect(runtime.session.acceptedHistory.accepted()).toEqual(committed.accepted);
  const committedMaterial = await waitForServed(runtime, 1);
  await expect
    .poll(async () => (await runtime.status()).sourceSynchronization, {
      timeout: 30_000,
      interval: 100,
    })
    .toMatchObject({ kind: "synchronized", acceptedHead: committed.accepted.head });
  expect(
    hostProcesses,
    `ordinary successor must retain the opening host: ${JSON.stringify({ hostProcesses, successorExecutions })}`,
  ).toHaveLength(1);
  expect(committedMaterial.accepted).toEqual(committed.accepted);
  expect(
    await projectSourceManifestId(
      (await buildCanonicalProjectSource(committedMaterial.material.source)).manifest,
    ),
  ).toBe(committed.accepted.sourceManifestId);
  expect(
    new TextDecoder().decode(
      committedMaterial.material.source.files.find((file) => file.path === "src/app.tsx")?.bytes,
    ),
  ).toBe(source("Committed successor"));
  const committedStatus = await runtime.status();
  expectExactRuntimeIdentity(committedStatus, committed.accepted);
  expect(committedStatus.acknowledgement).toMatchObject({
    kind: "present",
    acknowledgement: { head: committed.accepted.head },
  });

  interruptDelivery = true;
  const interruptedSuccessor = await submitSourceChange(runtime, {
    nextSource: source("Interrupted successor"),
    label: "joined-production-interrupted-successor",
  });
  expect(interruptedSuccessor.kind).toBe("accepted");
  if (interruptedSuccessor.kind !== "accepted") {
    throw new Error(JSON.stringify(interruptedSuccessor));
  }
  expect(interruptedSuccessor.accepted.head.seq).toBe(2);
  expect(runtime.session.acceptedHistory.accepted()).toEqual(interruptedSuccessor.accepted);
  const pendingMaterial = await acceptedMaterial(runtime);
  expect(pendingMaterial.accepted).toEqual(interruptedSuccessor.accepted);
  expect(
    await projectSourceManifestId(
      (await buildCanonicalProjectSource(pendingMaterial.material.source)).manifest,
    ),
  ).toBe(interruptedSuccessor.accepted.sourceManifestId);
  expect(
    new TextDecoder().decode(
      pendingMaterial.material.source.files.find((file) => file.path === "src/app.tsx")?.bytes,
    ),
  ).toBe(source("Interrupted successor"));
  await expect
    .poll(async () => (await runtime.status()).acknowledgement, {
      timeout: 60_000,
      interval: 100,
    })
    .toMatchObject({
      kind: "present",
      acknowledgement: { head: interruptedSuccessor.accepted.head },
    });
  await expect
    .poll(async () => (await runtime.status()).application, {
      timeout: 60_000,
      interval: 100,
    })
    .toMatchObject({
      kind: "active",
      ...exactAcceptedIdentity(committed.accepted),
    });
  const interrupted = await runtime.status();
  expect(hostProcesses, "interrupted delivery must not launch a successor host").toHaveLength(1);
  expect(interrupted.session).toEqual({
    kind: "accepted",
    head: interruptedSuccessor.accepted.head,
  });
  expect(interrupted.acknowledgement).toMatchObject({ kind: "present" });
  expect(interrupted.delivery).toEqual({
    kind: "held",
    stage: "publication-pending",
    ...exactAcceptedIdentity(interruptedSuccessor.accepted),
    diagnostic: {
      code: "KST_PROMOTION_STATE_FAILED",
      fault: "system",
      message: "accepted application activation is held: injected joined delivery interruption",
      repair: { id: "report-system-fault", params: { component: "project-delivery" } },
    },
  });
  expect(interrupted.application).toMatchObject({ kind: "active" });
  expect(interrupted.promotion).toMatchObject({
    kind: "served",
    ...exactAcceptedIdentity(committed.accepted),
  });

  await resourceService!.close();
  resourceService = undefined;
  runtime = await startRuntime(selected, {
    onHostProcessCreated: (processId) => hostProcesses.push(processId),
    onRuntimeSuccessorActivated: (disposition) => successorExecutions.push(disposition),
  });
  if (runtime.session.kind !== "ready") throw new Error("fixture final history is unavailable");
  const restartedReadiness = projectSessionReadinessV1(runtime.session).readiness;
  const reopened = await waitForServed(runtime, 2);
  expect(hostProcesses, "restart must launch exactly one replacement host").toHaveLength(2);
  expect(reopened.accepted).toEqual(interruptedSuccessor.accepted);
  expect(reopened.material.source).toEqual(pendingMaterial.material.source);
  expectExactRuntimeIdentity(await runtime.status(), interruptedSuccessor.accepted);
  const immediate = await submitSourceChange(runtime, {
    nextSource: source("Immediate successor"),
    label: "joined-production-immediate-successor",
  });
  expect(immediate.kind).toBe("accepted");
  if (immediate.kind !== "accepted") throw new Error(JSON.stringify(immediate));
  expect(immediate.accepted.head.seq).toBe(3);
  const served = await waitForServed(runtime, 3);
  expect(hostProcesses, "post-restart successor must retain the replacement host").toHaveLength(2);
  expect(served.accepted).toEqual(immediate.accepted);
  expect(
    await projectSourceManifestId(
      (await buildCanonicalProjectSource(served.material.source)).manifest,
    ),
  ).toBe(immediate.accepted.sourceManifestId);
  expect(
    new TextDecoder().decode(
      served.material.source.files.find((file) => file.path === "src/app.tsx")?.bytes,
    ),
  ).toBe(source("Immediate successor"));
  expect(await readFile(appPath, "utf8")).toBe(source("Immediate successor"));
  expectExactRuntimeIdentity(await runtime.status(), immediate.accepted);
  // A change planned against the opening bytes no longer matches the head's source.
  const stale = await runtime.session.useAuthoring(({ engine }) =>
    engine.run({
      toolName: "patch.apply",
      transport: "mcp",
      invocationId: hashCanonicalId(
        "ati1_b3:",
        new TextEncoder().encode("joined-production-stale"),
      ),
      requestBytes: new TextEncoder().encode("joined-production-stale"),
      plan: async () => ({ kind: "changes", changes: staleChange.changes as never }),
    }),
  );
  expect(stale.kind).toBe("refused");
  expect(runtime.session.acceptedHistory.accepted()).toEqual(immediate.accepted);
  expectExactRuntimeIdentity(await runtime.status(), immediate.accepted);
  expect(hostProcesses).toHaveLength(2);
  expect(new Set(hostProcesses).size).toBe(2);
  expect(successorExecutions).toEqual(["none", "none"]);

  await restartedReadiness.authoringReady;
  expect(restartedReadiness.observe()).toMatchObject({
    milestones: {
      "accepted-ready": { state: "ready" },
      "serving-ready": { state: "ready" },
      "authoring-ready": { state: "ready" },
    },
    work: {
      acceptedCurrentRows: 1,
      servingAttempts: 1,
      servingCompletions: 1,
      authoringAttempts: 1,
      authoringCompletions: 1,
      firstEditSubmissions: 2,
      firstEditCompletions: 2,
    },
  });
  const restartObservation = restartedReadiness.observe();
  expect(restartObservation.work.analysisPagesRead).toBeGreaterThan(0);
  expect(restartObservation.firstEditSubmittedAtMs).not.toBeNull();
  expect(restartObservation.firstEditCompletedAtMs).not.toBeNull();
  expect(restartObservation.milestones["serving-ready"].completedAtMs).toBeLessThanOrEqual(
    restartObservation.firstEditSubmittedAtMs!,
  );
}, 300_000);

it("returns to an immutable server version with a new exact image on the retained host", async () => {
  // An ES module server, whose body edits re-import into the retained Worker.
  const selected = await fixture({
    styled: true,
    defaultExecutor: { client: "interpreter", server: "esm" },
  });
  const app = (value: string) =>
    [
      'import "./App.css";',
      `export async function serverValue(): Promise<string> { "use server"; return ${JSON.stringify(value)}; }`,
      'export default function App() { return <main class="p-4 logo">Opening</main>; }',
      "",
    ].join("\n");
  await writeFile(join(selected.project.root, "src/app.tsx"), app("A"));
  const hostProcesses: number[] = [];
  const successorExecutions: ("none" | "created" | "reused" | "updated")[] = [];
  const runtime = await startRuntime(selected, {
    onHostProcessCreated: (processId) => hostProcesses.push(processId),
    onRuntimeSuccessorActivated: (disposition) => successorExecutions.push(disposition),
  });
  const firstA = await waitForServed(runtime, 0);
  const firstAStatus = await runtime.status();
  if (firstAStatus.application.kind !== "active") throw new Error(JSON.stringify(firstAStatus));
  if (firstA.accepted.styleRoot === undefined) throw new Error("opening style identity is absent");

  const b = await submitSourceUnitsChange(runtime, {
    changes: Object.freeze([{ path: "src/app.tsx", source: new TextEncoder().encode(app("B")) }]),
    label: "server-version-b",
  });
  if (b.kind !== "accepted") throw new Error(JSON.stringify(b));
  const servedB = await waitForServed(runtime, 1);
  expect(servedB.accepted).toEqual(b.accepted);
  const bStatus = await runtime.status();
  if (bStatus.application.kind !== "active") throw new Error(JSON.stringify(bStatus));
  expect(bStatus.application.versionId).not.toBe(firstAStatus.application.versionId);

  const returned = await submitSourceUnitsChange(runtime, {
    changes: Object.freeze([
      { path: "src/app.tsx", source: new TextEncoder().encode(app("A")) },
      {
        path: "src/App.css",
        source: new TextEncoder().encode(`${STYLE_SOURCE}.returned-image { color: red; }\n`),
      },
    ]),
    label: "server-version-a-new-image",
  });
  if (returned.kind !== "accepted") throw new Error(JSON.stringify(returned));
  const secondA = await waitForServed(runtime, 2);
  const secondAStatus = await runtime.status();
  if (secondAStatus.application.kind !== "active") throw new Error(JSON.stringify(secondAStatus));
  expect(secondAStatus.application.versionId).toBe(firstAStatus.application.versionId);
  if (secondA.accepted.styleRoot === undefined)
    throw new Error("successor style identity is absent");
  expect(secondA.accepted.styleRoot.acceptedStyleStateId).not.toBe(
    firstA.accepted.styleRoot.acceptedStyleStateId,
  );
  expect(secondAStatus.application.publicationRef).not.toBe(
    firstAStatus.application.publicationRef,
  );
  expectExactRuntimeIdentity(secondAStatus, secondA.accepted);
  const browser = await activeBrowserRelease(runtime.browserUrl);
  expect(new TextDecoder().decode(browser.stylesheet)).toContain(".returned-image");
  expect(browser.asset).toEqual(PNG_A);
  expect(hostProcesses).toHaveLength(1);
  // Both body edits re-import into the retained Worker.
  expect(successorExecutions).toEqual(["updated", "updated"]);
}, 240_000);

it("preserves final style history and isolates refused candidates through production", async () => {
  const selected = await fixture({ styled: true });
  const hostProcesses: number[] = [];
  const successorExecutions: ("none" | "created" | "reused" | "updated")[] = [];
  const hooks = {
    onHostProcessCreated: (processId: number) => hostProcesses.push(processId),
    onRuntimeSuccessorActivated: (disposition: "none" | "created" | "reused" | "updated") =>
      successorExecutions.push(disposition),
  };
  let runtime = await startRuntime(selected, hooks);
  const appPath = join(selected.project.root, "src/app.tsx");
  const assetPath = join(selected.project.root, "public/logo.png");

  const opening = await waitForServed(runtime, 0);
  if (
    opening.stylesheet === null ||
    opening.accepted.styleRoot === undefined ||
    opening.material.deliveryIntent?.style === undefined
  ) {
    throw new Error("styled opening did not retain its final style closure");
  }

  await writeFile(appPath, styledSource("Opening", "p-4 logo skew-x-3"));
  const added = await waitForServed(runtime, 1);
  if (
    added.stylesheet === null ||
    added.accepted.styleRoot === undefined ||
    added.material.deliveryIntent?.style === undefined
  ) {
    throw new Error("style addition did not retain its final style closure");
  }
  expect(added.accepted.styleRoot.acceptedStyleStateId).not.toBe(
    opening.accepted.styleRoot.acceptedStyleStateId,
  );
  expect(new TextDecoder().decode(added.stylesheet.bytes)).toContain(".skew-x-3");

  await writeFile(appPath, styledSource("Opening", "p-4 logo"));
  const returned = await waitForServed(runtime, 2);
  if (
    returned.stylesheet === null ||
    returned.accepted.styleRoot === undefined ||
    returned.material.deliveryIntent?.style === undefined
  ) {
    throw new Error("style deletion did not retain its final style closure");
  }
  expect(returned.accepted.normalizedProjectRevisionId).toBe(
    opening.accepted.normalizedProjectRevisionId,
  );
  expect(returned.accepted.acceptedRevisionId).not.toBe(opening.accepted.acceptedRevisionId);
  expect(returned.accepted.styleRoot.acceptedStyleStateId).not.toBe(
    opening.accepted.styleRoot.acceptedStyleStateId,
  );

  await resourceService!.close();
  resourceService = undefined;
  runtime = await startRuntime(selected, hooks);
  const reopened = await waitForServed(runtime, 2);
  expect(reopened.accepted).toEqual(returned.accepted);
  expect(reopened.stylesheet).toEqual(returned.stylesheet);
  const reopenedBrowser = await activeBrowserRelease(runtime.browserUrl);
  expect(reopenedBrowser.stylesheet).toEqual(returned.stylesheet.bytes);
  expect(reopenedBrowser.asset).toEqual(PNG_A);

  // The asset-only successor activates on the restarted production host.
  const executionsBeforeAssetEdit = successorExecutions.length;
  await writeFile(assetPath, PNG_B);
  const assetEdited = await waitForServed(runtime, 3);
  expectExactRuntimeIdentity(await runtime.status(), assetEdited.accepted);
  expect(hostProcesses).toHaveLength(2);
  expect(new Set(hostProcesses).size).toBe(2);
  expect(successorExecutions.slice(executionsBeforeAssetEdit)).toEqual(["none"]);
  if (assetEdited.stylesheet === null || assetEdited.material.deliveryIntent?.style === undefined) {
    throw new Error("reachable asset edit did not retain its final style closure");
  }
  expect(assetEdited.accepted.projectAssetManifestId).not.toBe(
    returned.accepted.projectAssetManifestId,
  );
  expect(assetEdited.material.deliveryIntent.style.styleArtifactId).not.toBe(
    returned.material.deliveryIntent.style.styleArtifactId,
  );
  expect(assetEdited.stylesheet.contentId).not.toBe(returned.stylesheet.contentId);
  const assetBrowser = await activeBrowserRelease(runtime.browserUrl);
  expect(assetBrowser.stylesheet).toEqual(assetEdited.stylesheet.bytes);
  expect(assetBrowser.asset).toEqual(PNG_B);
  expect(assetBrowser.assetContentType).toBe("image/png");

  const refused = await submitSourceChange(runtime, {
    nextSource: styledSource(
      "Refused addition",
      "p-4 logo rotate-45",
      "const invalidAssignment: string = 1;\n",
    ),
    label: "final-runtime-refused-style-addition",
  });
  expect(refused.kind).toBe("refused");
  const refusedAssessment = refused.work.find((row) => row.phase === "assessment");
  if (refusedAssessment?.phase !== "assessment") {
    throw new Error("refused candidate omitted its assessment work");
  }
  // The assessment runs style generation alongside the checker, then discards the refused candidate.
  // The sibling below proves that its speculative rotate-45 never enters accepted CSS.
  expect(refusedAssessment.work.preparation[0]?.candidateSourceUnitsScanned).toBe(1);
  // Oxide also scans source tokens: addition, const, invalidAssignment, rotate-45, string.
  expect(refusedAssessment.work.preparation[0]?.candidateAdditions).toBe(5);
  expect(refusedAssessment.work.preparation[0]?.tailwindBuilds).toBe(1);
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 3 } });

  await writeFile(appPath, styledSource("Accepted sibling", "p-4 logo p-8"));
  const sibling = await waitForServed(runtime, 4);
  if (sibling.stylesheet === null || sibling.material.deliveryIntent?.style === undefined) {
    throw new Error("accepted sibling did not retain its final style closure");
  }
  const siblingCss = new TextDecoder().decode(sibling.stylesheet.bytes);
  expect(siblingCss).toContain(".p-8");
  expect(siblingCss).not.toContain("rotate-45");
  expect(sibling.accepted.projectAssetManifestId).toBe(assetEdited.accepted.projectAssetManifestId);
  const siblingBrowser = await activeBrowserRelease(runtime.browserUrl);
  expect(siblingBrowser.stylesheet).toEqual(sibling.stylesheet.bytes);
  expect(siblingBrowser.asset).toEqual(PNG_B);

  await writeFile(appPath, styledSource("sibling Accepted", "p-4 logo p-8"));
  const moduleEdited = await waitForServed(runtime, 5);
  if (
    moduleEdited.stylesheet === null ||
    moduleEdited.material.deliveryIntent?.style === undefined
  ) {
    throw new Error("module-only successor did not retain its final style closure");
  }
  expect(moduleEdited.accepted.normalizedProjectRevisionId).not.toBe(
    sibling.accepted.normalizedProjectRevisionId,
  );
  expect(moduleEdited.accepted.acceptedRevisionId).not.toBe(sibling.accepted.acceptedRevisionId);
  expect(moduleEdited.accepted.projectAssetManifestId).toBe(
    sibling.accepted.projectAssetManifestId,
  );
  expect(moduleEdited.stylesheet).toEqual(sibling.stylesheet);
  expect(moduleEdited.material.deliveryIntent.style.styleArtifactId).toBe(
    sibling.material.deliveryIntent.style.styleArtifactId,
  );
  const moduleBrowser = await activeBrowserRelease(runtime.browserUrl);
  expect(moduleBrowser.release.stylesheet.digest).toBe(siblingBrowser.release.stylesheet.digest);
  expect(moduleBrowser.stylesheet).toEqual(sibling.stylesheet.bytes);
  expect(moduleBrowser.asset).toEqual(PNG_B);
}, 300_000);

it("opens with the control socket when an edit lands between revision 0 serving and Ready", async () => {
  // BUG-008: the edit promoted revision 1 before startup recovery reconciled revision 0's durable
  // promotion entry, recovery failed with KST_PROMOTION_HELD lifecycle-mismatch, and open never finished.
  const selected = await fixture();
  const appPath = join(selected.project.root, "src/app.tsx");
  const activity = createProjectActivityBus();
  let edited = false;
  activity.subscribe((event) => {
    if (edited || event.kind !== "serving" || event.revision !== 0) return;
    edited = true;
    writeFileSync(appPath, source("Edited during startup"));
  });
  const runtime = await startRuntime(selected, { activity });
  // Open awaits revision 0's delivery, so no serving event means it was held or failed.
  expect(edited, JSON.stringify(await runtime.status())).toBe(true);
  await lstat(join(selected.project.socketsDirectory, "control.sock"));
  await waitForServed(runtime, 1);
  expect((await runtime.status()).diagnostics).not.toContainEqual(
    expect.objectContaining({ code: "KST_PROMOTION_HELD" }),
  );
}, 120_000);

it("serves saves made at restart serving or while stopped without holding serving readiness", async () => {
  // A save newer than the restarted, already served revision made the restart's
  // re-settlement of that revision report KST_SOURCE_INSTALL_HELD and hold serving-ready for the session.
  const selected = await fixture();
  let runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  const appPath = join(selected.project.root, "src/app.tsx");
  const restartServes = async (
    seq: number,
    whileStopped: () => Promise<void>,
    activity?: ReturnType<typeof createProjectActivityBus>,
  ) => {
    await resourceService!.close();
    resourceService = undefined;
    await whileStopped();
    runtime = await startRuntime(selected, activity === undefined ? {} : { activity });
    if (runtime.session.kind !== "ready") throw new Error("restarted session is not ready");
    const readiness = projectSessionReadinessV1(runtime.session).readiness;
    await Promise.allSettled([readiness.servingReady, readiness.authoringReady]);
    expect(readiness.observe().milestones).toMatchObject({
      "serving-ready": { state: "ready", diagnostics: [] },
      "authoring-ready": { state: "ready", diagnostics: [] },
    });
    await waitForServed(runtime, seq);
    const status = await runtime.status();
    expect(status.sourceSynchronization).toMatchObject({ kind: "synchronized" });
    expect(status.diagnostics.map((row) => row.code)).not.toContain("KST_SOURCE_INSTALL_HELD");
  };

  // Saved at serving, after the restart capture: the acknowledgement settles, then the folder changes.
  const activity = createProjectActivityBus();
  let edited = false;
  activity.subscribe((event) => {
    if (edited || event.kind !== "serving" || event.revision !== 0) return;
    edited = true;
    writeFileSync(appPath, source("Edited at restart serving"));
  });
  await restartServes(1, async () => undefined, activity);
  expect(edited).toBe(true);

  // Saved while stopped: the restart capture already differs from the acknowledged revision.
  await restartServes(2, () => writeFile(appPath, source("Edited while stopped")));
}, 240_000);

it("admits agent authoring after human edits land during restart authoring activation", async () => {
  // BUG-017: authoring readiness sampled the binding while it assessed these edits, reported
  // held, and every later agent authoring call failed for the rest of the session.
  const selected = await fixture({ styled: true });
  let runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  const assetPath = join(selected.project.root, "public/logo.png");
  await resourceService!.close();
  resourceService = undefined;
  runtime = await startRuntime(selected, {});
  if (runtime.session.kind !== "ready") throw new Error("restarted session is not ready");
  let settled = false;
  const authoring = projectSessionReadinessV1(runtime.session).readiness.authoringReady.finally(
    () => {
      settled = true;
    },
  );
  authoring.catch(() => undefined);
  let edits = 0;
  while (!settled && edits < 40) {
    edits += 1;
    await writeFile(assetPath, edits % 2 === 0 ? PNG_A : PNG_B);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  await authoring;
  await vi.waitFor(
    async () => {
      expect((await runtime.status()).sourceSynchronization).toMatchObject({
        kind: "synchronized",
      });
    },
    { timeout: 60_000, interval: 100 },
  );
  const preview = await previewSourceChange(
    runtime,
    styledSource("After activation edits", "p-4 logo"),
  );
  expect(preview.kind).toBe("ready");
}, 180_000);

it("reports no workspace save failure on a clean restart, but keeps a real save refusal", async () => {
  // BUG-025: the restarted workspace observer called through the authoring readiness gate before
  // the accepted serving closure was restored and reported the refusal as a KST_PROJECT_HOST_OPERATION_FAILED save hold.
  const selected = await fixture();
  let runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  const stop = async () => {
    await resourceService!.close();
    resourceService = undefined;
  };
  const restart = async () => {
    const activity = createProjectActivityBus();
    const workspace: Extract<ProjectActivityEventV1, { kind: "workspace-status" }>[] = [];
    activity.subscribe((event) => {
      if (event.kind === "workspace-status") workspace.push(event);
    });
    runtime = await startRuntime(selected, { activity });
    if (runtime.session.kind !== "ready") throw new Error("restarted session is not ready");
    await projectSessionReadinessV1(runtime.session).readiness.authoringReady.catch(
      () => undefined,
    );
    return workspace;
  };

  await stop();
  const clean = await restart();
  await vi.waitFor(
    async () => {
      expect((await runtime.status()).sourceSynchronization).toMatchObject({
        kind: "synchronized",
      });
    },
    { timeout: 60_000, interval: 100 },
  );
  expect(clean, JSON.stringify(clean)).toEqual([]);

  await stop();
  await writeFile(
    join(selected.project.root, "src/app.tsx"),
    "export default function App() { return <main>{missingName}</main>; }\n",
  );
  const refused = await restart();
  // The save made while stopped is assessed once authoring is ready and keeps its own refusal.
  await vi.waitFor(
    () => {
      expect(refused).toContainEqual(
        expect.objectContaining({
          phase: "refused",
          diagnostics: [expect.objectContaining({ code: "KST_UNRESOLVED_IDENTIFIER" })],
        }),
      );
    },
    { timeout: 60_000, interval: 100 },
  );
  expect(
    refused.flatMap((event) => event.diagnostics.map((row) => row.code)),
    JSON.stringify(refused),
  ).not.toContain("KST_PROJECT_HOST_OPERATION_FAILED");
  // The restart's delivery holds over the save for a moment; only the save's own result is news.
  expect(
    refused.flatMap((event) => event.diagnostics.map((row) => row.code)),
    JSON.stringify(refused),
  ).not.toContain("KST_SOURCE_INSTALL_HELD");
}, 240_000);

it("serves a collection removal saved while stopped, retains its rows, and rebinds them on redeclaration, undo and redo", async () => {
  const NOTE =
    'import { collection } from "karst/db";\n' +
    'export const Note = collection("note", { value: { type: "text", required: true } });\n';
  const selected = await fixture({ styled: true });
  const appPath = join(selected.project.root, "src/app.tsx");
  await writeFile(appPath, NOTE + source("Opening"));
  let runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  await resourceService!.close();
  resourceService = undefined;

  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const rowId = "72727272-7272-4272-8272-727272727272";
  const database = new PGlite(databasePath);
  try {
    await database.query("INSERT INTO public.note (id, value) VALUES ($1, $2)", [
      rowId,
      "Retained after declaration removal",
    ]);
  } finally {
    await database.close();
  }
  const removed = source("After removal");
  await writeFile(appPath, removed);
  const workspace: Extract<ProjectActivityEventV1, { kind: "workspace-status" }>[] = [];
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "workspace-status") workspace.push(event);
  });
  runtime = await startRuntime(selected, { activity });
  // Removing a collection retains its table and rows; the removal serves.
  const removal = await waitForServed(runtime, 1);
  expect(
    workspace.flatMap((event) => event.diagnostics.map((row) => row.code)),
    JSON.stringify(workspace),
  ).not.toContain("KST_PROJECT_HOST_OPERATION_FAILED");
  expect(await readFile(appPath, "utf8")).toBe(removed);

  // Declaring the collection again rebinds its retained table and rows; undo
  // and redo through history restore remove and rebind it again.
  const redeclared = await submitSourceChange(runtime, {
    nextSource: NOTE + source("Notes again"),
    label: "notes-again",
  });
  expect(redeclared.kind, JSON.stringify(redeclared)).toBe("accepted");
  const rebound = await waitForServed(runtime, 2);
  const controlPath = resourceService!.controlSocketPath;
  const selector = (accepted: typeof rebound.accepted) => ({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  // A refusal fails at once.
  const restore = (operationId: string, accepted: typeof rebound.accepted) =>
    vi.waitFor(
      () =>
        historyControl<{ outcome: string }>(controlPath, {
          kind: "restore_revision",
          operationId,
          target: { kind: "revision", selector: selector(accepted) },
        }).catch((error: unknown) => {
          return { outcome: String(error) };
        }),
      { timeout: 30_000, interval: 100 },
    );
  await expect(restore("undo-notes", removal.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  await waitForServed(runtime, 3);
  await expect(restore("redo-notes", rebound.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  await waitForServed(runtime, 4);
  await resourceService!.close();
  resourceService = undefined;
  const reopened = new PGlite(databasePath);
  try {
    expect(
      (await reopened.query("SELECT value FROM public.note WHERE id = $1", [rowId])).rows,
    ).toEqual([{ value: "Retained after declaration removal" }]);
    expect((await reopened.query("SELECT entity, field FROM karst.retained_storage")).rows).toEqual(
      [],
    );
  } finally {
    await reopened.close();
  }
}, 240_000);

it("deletes a removed collection after asking, once its predecessor drains, and redo starts it empty", async () => {
  const NOTE =
    'import { collection } from "karst/db";\n' +
    'export const Note = collection("note", { value: { type: "text", required: true } });\n';
  const selected = await fixture({ removedData: "delete" });
  const notes: Extract<ProjectActivityEventV1, { kind: "note" }>[] = [];
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "note" && event.component === "database-cleanup") notes.push(event);
  });
  let runtime = await startRuntime(selected, { activity });
  const opening = await waitForServed(runtime, 0);
  // "Make notes durable": the next revision declares Note.
  const durable = await submitSourceChange(runtime, {
    nextSource: NOTE + source("Notes"),
    label: "make-notes-durable",
  });
  expect(durable.kind, JSON.stringify(durable)).toBe("accepted");
  await waitForServed(runtime, 1);
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  await resourceService!.close();
  resourceService = undefined;
  let database = new PGlite(databasePath);
  try {
    await database.query("INSERT INTO public.note (id, value) VALUES ($1, 'one'), ($2, 'two')", [
      "71717171-7171-4171-8171-717171717171",
      "72727272-7272-4272-8272-727272727272",
    ]);
  } finally {
    await database.close();
  }
  runtime = await startRuntime(selected, { activity });
  const notesServed = await waitForServed(runtime, 1);
  const selector = (accepted: typeof opening.accepted) => ({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  const restore = <T>(
    operationId: string,
    accepted: typeof opening.accepted,
    confirmation?: unknown,
  ) =>
    historyControl<T>(resourceService!.controlSocketPath, {
      kind: "restore_revision",
      operationId,
      target: { kind: "revision", selector: selector(accepted) },
      ...(confirmation === undefined ? {} : { confirmation }),
    } as ProjectHistoryRequestV1);

  // Undo asks to delete the removed collection and names its rows.
  type Held = {
    outcome: string;
    confirmation: {
      assessmentId: string;
      reasons: string[];
      misfits: Array<{ id: string; kind: string; entity: string; field: string; rows: number }>;
    };
  };
  const held = await restore<Held>("undo-notes", opening.accepted);
  expect(held).toMatchObject({
    outcome: "confirmation-required",
    confirmation: {
      misfits: [
        {
          id: "removed-data/note/",
          kind: "removed-data",
          entity: "note",
          field: "",
          rows: 2,
          options: [{ action: "delete-removed", rows: 2 }],
        },
      ],
    },
  });
  expect(notes).toEqual([]);
  await expect(
    restore("undo-notes", opening.accepted, {
      assessmentId: held.confirmation.assessmentId,
      reasons: held.confirmation.reasons,
      choices: { "removed-data/note/": { action: "delete-removed" } },
    }),
  ).resolves.toMatchObject({ outcome: "accepted" });
  await waitForServed(runtime, 2);
  // The drop follows the delivery that retired the predecessor.
  await vi.waitFor(
    () => {
      expect(notes.map((event) => event.message)).toEqual(["deleted removed data: entity note"]);
    },
    { timeout: 30_000, interval: 100 },
  );

  await expect(restore("redo-notes", notesServed.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  await waitForServed(runtime, 3);
  await resourceService!.close();
  resourceService = undefined;
  database = new PGlite(databasePath);
  try {
    expect((await database.query("SELECT count(*)::int AS n FROM public.note")).rows).toEqual([
      { n: 0 },
    ]);
    expect((await database.query("SELECT entity FROM karst.retained_storage")).rows).toEqual([]);
  } finally {
    await database.close();
  }
}, 240_000);

it("asks the person about misfit rows before an undo is accepted and activates their choice across restart", async () => {
  const TODO = (values: readonly string[]) =>
    'import { collection } from "karst/db";\n' +
    'export const Todo = collection("todo", { title: { type: "text", required: true }, ' +
    `status: { type: "enum", values: ${JSON.stringify(values)} } });\n` +
    'export const Comment = collection("comment", { body: { type: "text" }, ' +
    'todo: { type: "relationship", collection: "todo" } });\n';
  // `admission.confirmations` stays off: the policy allows, and misfits still ask.
  const selected = await fixture();
  await writeFile(
    join(selected.project.root, "src/app.tsx"),
    TODO(["open", "done"]) + source("Todos"),
  );
  // Interrupts delivery after acceptance, before the lifecycle activation commits the rules.
  let interrupt = false;
  const overrides = {
    deliveryFaults: {
      async afterPublicationActivation() {
        if (interrupt) throw new Error("injected interruption before the row-rule activation");
      },
    },
  };
  let runtime = await startRuntime(selected, overrides);
  const opening = await waitForServed(runtime, 0);
  const archivingChange = await submitSourceChange(runtime, {
    nextSource: TODO(["open", "done", "archived"]) + source("Archive"),
    label: "archive-todos",
  });
  expect(archivingChange.kind, JSON.stringify(archivingChange)).toBe("accepted");
  const archiving = await waitForServed(runtime, 1);
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  // Rows are written while the service is stopped, as the project database has one writer.
  const insert = async (...statements: ReadonlyArray<readonly [string, readonly unknown[]]>) => {
    await resourceService!.close();
    resourceService = undefined;
    const database = new PGlite(databasePath);
    try {
      for (const [sql, values] of statements) await database.query(sql, [...values]);
    } finally {
      await database.close();
    }
    runtime = await startRuntime(selected, overrides);
  };
  const ids = [1, 2, 3, 4, 5].map((n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`);
  await insert([
    "INSERT INTO public.todo (id, title, status) VALUES ($1, 'open one', 'open')",
    [ids[0]],
  ]);
  await waitForServed(runtime, 1);
  const selector = (accepted: typeof opening.accepted) => ({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  const restore = <T>(
    operationId: string,
    accepted: typeof opening.accepted,
    confirmation?: unknown,
  ) =>
    historyControl<T>(resourceService!.controlSocketPath, {
      kind: "restore_revision",
      operationId,
      target: { kind: "revision", selector: selector(accepted) },
      ...(confirmation === undefined ? {} : { confirmation }),
    } as ProjectHistoryRequestV1);

  // No archived rows: the undo is accepted without a prompt.
  await expect(restore("undo-clean", opening.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  await waitForServed(runtime, 2);
  await expect(restore("redo-clean", archiving.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  await waitForServed(runtime, 3);

  await insert(
    [
      "INSERT INTO public.todo (id, title, status) VALUES ($1, 'b', 'archived'), ($2, 'c', 'archived'), ($3, 'd', 'archived')",
      [ids[1], ids[2], ids[3]],
    ],
    [`INSERT INTO public.comment (id, body, "todoId") VALUES ($1, 'why', $2)`, [ids[4], ids[1]]],
  );
  const latest = await waitForServed(runtime, 3);

  type Held = {
    outcome: string;
    rejectedConfirmation?: boolean;
    confirmation: {
      assessmentId: string;
      reasons: string[];
      misfits: Array<{
        id: string;
        rows: number;
        options: Array<{ action: string; to?: string; rows: number }>;
        blockedBy?: Array<{ entity: string; field: string; rows: number }>;
      }>;
    };
  };
  const held = await restore<Held>("undo-archived", opening.accepted);
  expect(held).toMatchObject({
    outcome: "confirmation-required",
    confirmation: {
      reasons: [],
      misfits: [
        {
          kind: "enum",
          field: "status",
          value: "archived",
          rows: 3,
          options: [
            { action: "map-value", to: "open", rows: 3 },
            { action: "map-value", to: "done", rows: 3 },
          ],
          // The reference is named by its declared field: `todo` lowers to `todoId`.
          blockedBy: [{ field: "todoId", rows: 1 }],
        },
      ],
    },
  });
  const misfit = held.confirmation.misfits[0]!;
  // A blocked delete is not offered; the confirmation names the reference that blocks it.
  expect(misfit.options.map((option) => option.action)).not.toContain("delete-rows");
  expect(misfit.blockedBy).toHaveLength(1);
  const answer = (choices: Record<string, unknown>) => ({
    assessmentId: held.confirmation.assessmentId,
    reasons: [],
    choices,
  });

  // Cancel is no resubmission: latest is unchanged and still serves.
  const unchanged = async () => {
    const status = await runtime.status();
    expect(status.session).toEqual({ kind: "accepted", head: latest.accepted.head });
    expect(status.delivery).toMatchObject({
      kind: "served",
      acceptedRecordId: latest.accepted.acceptedRecordId,
    });
  };
  await unchanged();

  // The agent can read the misfits but cannot answer them.
  const attached = await projectControl(resourceService!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
  if (!attached.ok || attached.result.kind !== "attachment")
    throw new Error(JSON.stringify(attached));
  journeyAgent = await openHistoryAgent(
    resourceService!.agentSocketPath,
    attached.result.attachment.credential,
  );
  const agentArgs = {
    operationId: "agent-undo",
    target: { kind: "revision", selector: selector(opening.accepted) },
  };
  const agentHeld = await journeyAgent.call("restore_revision", agentArgs);
  expect(agentHeld.value, agentHeld.text).toMatchObject({
    outcome: "served",
    value: {
      outcome: "confirmation-required",
      confirmation: { misfits: [{ id: misfit.id, rows: 3 }] },
    },
  });
  const agentAnswer = await journeyAgent.call("restore_revision", {
    ...agentArgs,
    confirmation: answer({ [misfit.id]: { action: "map-value", to: "done" } }),
  });
  expect(agentAnswer.value, agentAnswer.text).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_HISTORY_REQUEST_INVALID",
        repair: { params: { reason: "unsupported-operation", field: "confirmation.choices" } },
      },
    ],
  });
  journeyAgent.close();
  journeyAgent = undefined;
  await unchanged();

  // The person maps archived to done. Acceptance stores the rules in the record; delivery is
  // interrupted before the activation commits, so restart must replay them from the record.
  interrupt = true;
  const interrupted = await projectControl(resourceService!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "history",
    request: {
      kind: "restore_revision",
      operationId: "undo-archived",
      target: { kind: "revision", selector: selector(opening.accepted) },
      confirmation: answer({ [misfit.id]: { action: "map-value", to: "done" } }),
    } as ProjectHistoryRequestV1,
  });
  await vi.waitFor(
    async () => {
      expect((await runtime.status()).session, JSON.stringify(interrupted)).toMatchObject({
        kind: "accepted",
        head: { seq: 4 },
      });
    },
    { timeout: 60_000, interval: 100 },
  );
  expect((await runtime.status()).delivery).not.toMatchObject({
    kind: "served",
    acceptedHead: { seq: 4 },
  });
  await resourceService!.close();
  resourceService = undefined;
  const readRows = async () => {
    const database = new PGlite(databasePath);
    try {
      return {
        todos: (await database.query("SELECT id, status FROM public.todo ORDER BY id")).rows,
        applications: (
          await database.query(
            'SELECT "acceptedRecordId" FROM karst.row_rule_applications ORDER BY "acceptedRecordId"',
          )
        ).rows,
      };
    } finally {
      await database.close();
    }
  };
  const before = await readRows();
  expect(before.todos).toEqual([
    { id: ids[0], status: "open" },
    ...ids.slice(1, 4).map((id) => ({ id, status: "archived" })),
  ]);
  expect(before.applications).toEqual([]);

  // Restart activates the accepted record's rules without asking.
  interrupt = false;
  runtime = await startRuntime(selected, overrides);
  const undone = await waitForServed(runtime, 4);
  expect(undone.accepted.admission.rowRules).toEqual([
    { misfit: misfit.id, action: "map-value", to: "done" },
  ]);
  expect((await runtime.status()).confirmation).toEqual({ kind: "none" });

  // The agent's read of the record carrying rules validates against the advertised output schema.
  const reattached = await projectControl(resourceService!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
  if (!reattached.ok || reattached.result.kind !== "attachment")
    throw new Error(JSON.stringify(reattached));
  journeyAgent = await openHistoryAgent(
    resourceService!.agentSocketPath,
    reattached.result.attachment.credential,
  );
  const readSchema = (await journeyAgent.tools()).find(
    (tool) => tool.name === "read_history",
  )?.outputSchema;
  expect(readSchema).toBeDefined();
  const status = await journeyAgent.call("read_history", { query: { kind: "status" } });
  expect(JSON.stringify(status.structured), status.text).toContain('"rowRules"');
  const validation = new AjvJsonSchemaValidator().getValidator(readSchema as never)(
    status.structured,
  );
  expect(validation, JSON.stringify(validation)).toMatchObject({ valid: true });
  journeyAgent.close();
  journeyAgent = undefined;

  // After a source-only successor, view the confirmed record: its activation matches the
  // recorded rules. (A view needs the database's current shapes, so the successor keeps them.)
  const successor = await submitSourceChange(runtime, {
    nextSource: TODO(["open", "done"]) + source("After undo"),
    label: "after-undo",
  });
  expect(successor.kind, JSON.stringify(successor)).toBe("accepted");
  await waitForServed(runtime, 5);
  const viewed = await vi.waitFor(
    () =>
      historyControl<{ activation: unknown }>(resourceService!.controlSocketPath, {
        kind: "view_revision",
        operationId: "view-undone",
        target: { kind: "revision", selector: selector(undone.accepted) },
      }).catch((error: unknown) => {
        return { failed: String(error) } as { activation: unknown; failed?: string };
      }),
    { timeout: 30_000, interval: 100 },
  );
  expect(viewed.activation, JSON.stringify(viewed)).toMatchObject({ kind: "active" });
  const returned = await historyControl<{ activation: unknown }>(
    resourceService!.controlSocketPath,
    {
      kind: "view_revision",
      operationId: "view-latest",
      target: { kind: "latest" },
    },
  );
  expect(returned.activation, JSON.stringify(returned)).toMatchObject({ kind: "active" });
  await resourceService!.close();
  resourceService = undefined;

  // The rules ran once, for the confirmed record, and mapped the rows.
  const after = await readRows();
  expect(after.todos).toEqual([
    { id: ids[0], status: "open" },
    ...ids.slice(1, 4).map((id) => ({ id, status: "done" })),
  ]);
  expect(after.applications).toEqual([{ acceptedRecordId: undone.accepted.acceptedRecordId }]);
}, 360_000);

it("asks the person about misfit rows before an agent patch is accepted, and only the person answers", async () => {
  const TODO_LINE = (values: readonly string[]) =>
    'export const Todo = collection("todo", { title: { type: "text", required: true }, ' +
    `status: { type: "enum", values: ${JSON.stringify(values)} } });`;
  const app = (values: readonly string[]) =>
    `import { collection } from "karst/db";\n${TODO_LINE(values)}\n${source("Todos")}`;
  const patch = (before: readonly string[], after: readonly string[]) =>
    [
      "*** Begin Patch",
      "*** Update File: src/app.tsx",
      "@@",
      `-${TODO_LINE(before)}`,
      `+${TODO_LINE(after)}`,
      "*** End Patch",
    ].join("\n");
  // `admission.confirmations` stays off: the policy allows, and misfits still ask.
  const selected = await fixture();
  await writeFile(
    join(selected.project.root, "src/app.tsx"),
    app(["open", "done", "archived", "stale"]),
  );
  let runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  // Rows are written while the service is stopped, as the project database has one writer.
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const ids = [1, 2, 3, 4].map((n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`);
  await resourceService!.close();
  resourceService = undefined;
  const database = new PGlite(databasePath);
  try {
    await database.query(
      "INSERT INTO public.todo (id, title, status) VALUES ($1, 'a', 'open'), ($2, 'b', 'archived'), " +
        "($3, 'c', 'archived'), ($4, 'd', 'archived')",
      ids,
    );
  } finally {
    await database.close();
  }
  runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  const attached = await projectControl(resourceService!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
  if (!attached.ok || attached.result.kind !== "attachment")
    throw new Error(JSON.stringify(attached));
  journeyAgent = await openHistoryAgent(
    resourceService!.agentSocketPath,
    attached.result.attachment.credential,
  );
  const agent = journeyAgent;

  // No row holds "stale": removing it is accepted without a prompt.
  const clean = await agent.call("apply_patch", {
    patch: patch(["open", "done", "archived", "stale"], ["open", "done", "archived"]),
  });
  expect(clean.value, clean.text).toMatchObject({ status: "saved" });
  await waitForServed(runtime, 1);

  // Removing "archived" misfits three rows: it asks, with the typed misfit, and accepts nothing.
  const held = await agent.call("apply_patch", {
    patch: patch(["open", "done", "archived"], ["open", "done"]),
  });
  type Held = {
    status: string;
    confirmation: {
      operationId: string;
      assessmentId: string;
      reasons: string[];
      misfits: Array<{ id: string; rows: number }>;
    };
  };
  expect(held.value, held.text).toMatchObject({
    status: "confirmation-required",
    draft: { dirty: true },
    confirmation: {
      reasons: [],
      misfits: [
        {
          kind: "enum",
          entity: "todo",
          field: "status",
          value: "archived",
          rows: 3,
          options: expect.arrayContaining([{ action: "map-value", to: "done", rows: 3 }]),
        },
      ],
    },
  });
  const asked = (held.value as unknown as Held).confirmation;
  const misfit = asked.misfits[0]!;
  const unchanged = async () => {
    const status = await runtime.status();
    expect(status.session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
    expect(status.delivery).toMatchObject({ kind: "served", acceptedHead: { seq: 1 } });
  };
  await unchanged();

  // The agent cannot answer: choices and a copied confirmation refuse coded; a retry asks again.
  const withChoices = await agent.call("accept_draft", {
    confirmation: {
      assessmentId: asked.assessmentId,
      reasons: [],
      choices: { [misfit.id]: { action: "map-value", to: "done" } },
    },
  });
  expect(withChoices.value, withChoices.text).toMatchObject({
    outcome: "refused",
    diagnostics: [
      {
        code: "KST_SOURCE_REQUEST_INVALID",
        repair: { params: { reason: "unsupported-field", field: "confirmation.choices" } },
      },
    ],
  });
  const copied = await agent.call("accept_draft", {
    confirmation: { assessmentId: asked.assessmentId, reasons: [], misfits: asked.misfits },
  });
  expect(copied.value, copied.text).toMatchObject({
    outcome: "refused",
    diagnostics: [
      { code: "KST_SOURCE_REQUEST_INVALID", repair: { params: { field: "confirmation.misfits" } } },
    ],
  });
  const retried = await agent.call("accept_draft", {});
  expect(retried.value, retried.text).toMatchObject({
    status: "confirmation-required",
    confirmation: { misfits: [{ id: misfit.id }] },
  });
  await unchanged();

  // The project lists the operation with its misfits for the person.
  const listed = (await runtime.status()).confirmation;
  expect(listed).toMatchObject({ kind: "agent-working-draft" });
  if (listed.kind !== "agent-working-draft") throw new Error(JSON.stringify(listed));
  const operation = listed.operations.find((row) => row.operationId === asked.operationId);
  expect(operation?.classification).toMatchObject({
    reasons: [],
    misfits: [{ id: misfit.id, rows: 3 }],
  });
  const confirm = (choices?: Record<string, unknown>) =>
    projectControl(resourceService!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm",
      operationId: asked.operationId as never,
      ...(choices === undefined ? {} : { choices: choices as never }),
    });

  // Choices for another set of misfits ask again, marked; nothing is accepted.
  const stale = await confirm({ [`${misfit.id}-stale`]: { action: "map-value", to: "done" } });
  expect(stale, JSON.stringify(stale)).toMatchObject({
    ok: true,
    result: {
      kind: "confirmation",
      outcome: {
        kind: "confirmation-required",
        diagnostics: [
          { code: "KST_CONFIRMATION_STALE", repair: { params: { reason: "misfits-changed" } } },
        ],
      },
    },
  });
  await unchanged();

  // Through the runtime's real gateway, a reduced application chat cannot confirm it.
  const helm = gatewayPort(runtime.browserUrl);
  const client = await browserClient(runtime.browserUrl);
  const tab = await openConversationTab(helm, client.clientId);
  try {
    const created = await helm.create(client.clientId, {
      id: "create-1",
      kind: "app",
      name: "misfit-chat",
      policy: "reduced",
    });
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    const viaApp = await helm.command(client.clientId, created.conversationId, {
      id: "confirm-1",
      command: {
        type: "confirm_operation",
        operationId: asked.operationId,
        choices: { [misfit.id]: { action: "map-value", to: "done" } },
      },
    });
    expect(viaApp, JSON.stringify(viaApp)).toMatchObject({
      ok: false,
      failure: {
        diagnostic: {
          code: "KST_CONVERSATION_COMMAND_REFUSED",
          repair: { params: { command: "confirm_operation", preset: "reduced" } },
        },
      },
    });
  } finally {
    tab.close();
  }
  await unchanged();

  // The person maps archived to done: the patch is accepted with the rule in its record, and served.
  const confirmed = await confirm({ [misfit.id]: { action: "map-value", to: "done" } });
  expect(confirmed, JSON.stringify(confirmed)).toMatchObject({
    ok: true,
    result: {
      kind: "confirmation",
      outcome: {
        kind: "accepted",
        acceptedHead: { seq: 2 },
      },
    },
  });
  const accepted = await waitForServed(runtime, 2);
  expect(accepted.accepted.admission.rowRules).toEqual([
    { misfit: misfit.id, action: "map-value", to: "done" },
  ]);
  expect((await runtime.status()).confirmation).toEqual({ kind: "none" });
  journeyAgent.close();
  journeyAgent = undefined;
  await resourceService!.close();
  resourceService = undefined;
  const after = new PGlite(databasePath);
  try {
    expect((await after.query("SELECT id, status FROM public.todo ORDER BY id")).rows).toEqual([
      { id: ids[0], status: "open" },
      ...ids.slice(1).map((id) => ({ id, status: "done" })),
    ]);
  } finally {
    await after.close();
  }
}, 360_000);

it("renames a field by the agent's declaration and the person's answer, and undo and redo carry the values", async () => {
  const LINE = (fields: string) => `export const Todo = collection("todo", { ${fields} });`;
  const app = (fields: string, label: string) =>
    `import { collection } from "karst/db";\n${LINE(fields)}\n${source(label)}`;
  const patch = (before: string, after: string) =>
    [
      "*** Begin Patch",
      "*** Update File: src/app.tsx",
      "@@",
      `-${LINE(before)}`,
      `+${LINE(after)}`,
      "*** End Patch",
    ].join("\n");
  const fields = (name: string) => `${name}: { type: "text" }, note: { type: "text" }`;
  // `admission.confirmations` stays off: rename questions ask regardless.
  const selected = await fixture();
  await writeFile(join(selected.project.root, "src/app.tsx"), app(fields("title"), "Todos"));
  let runtime = await startRuntime(selected, {});
  const opening = await waitForServed(runtime, 0);
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const ids = [1, 2].map((n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`);
  // Rows are written and read while the service is stopped, as the project database has one writer.
  const stopped = async <T>(work: (database: PGlite) => Promise<T>, restart = true): Promise<T> => {
    await resourceService!.close();
    resourceService = undefined;
    const database = new PGlite(databasePath);
    try {
      return await work(database);
    } finally {
      await database.close();
      if (restart) runtime = await startRuntime(selected, {});
    }
  };
  await stopped((database) =>
    database.query("INSERT INTO public.todo (id, title, note) VALUES ($1, 'first', 'n1')", [
      ids[0],
    ]),
  );
  await waitForServed(runtime, 0);
  const selector = (accepted: typeof opening.accepted) => ({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  const restore = <T>(operationId: string, accepted: typeof opening.accepted) =>
    vi.waitFor(
      () =>
        historyControl<T>(resourceService!.controlSocketPath, {
          kind: "restore_revision",
          operationId,
          target: { kind: "revision", selector: selector(accepted) },
        } as ProjectHistoryRequestV1),
      { timeout: 30_000, interval: 100 },
    );
  const confirm = (operationId: string, renames: Record<string, unknown>) =>
    projectControl(resourceService!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "confirm",
      operationId: operationId as never,
      renames: renames as never,
    });
  let attachments = 0;
  const attach = async () => {
    const attached = await projectControl(resourceService!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "attach-agent",
    });
    if (!attached.ok || attached.result.kind !== "attachment")
      throw new Error(JSON.stringify(attached));
    journeyAgent = await openHistoryAgent(
      resourceService!.agentSocketPath,
      attached.result.attachment.credential,
      2 + 100 * attachments++,
    );
    return journeyAgent;
  };
  type Asked = {
    status: string;
    confirmation: { operationId: string; renameQuestions: Array<{ id: string }> };
  };
  let agent = await attach();

  // Removing `title` and adding `name` asks whether it is a rename; unanswered, nothing is accepted.
  const held = await agent.call("apply_patch", { patch: patch(fields("title"), fields("name")) });
  expect(held.value, held.text).toMatchObject({
    status: "confirmation-required",
    draft: { dirty: true },
    confirmation: {
      reasons: [],
      renameQuestions: [
        {
          id: "rename/field/todo/title",
          kind: "field",
          entity: "todo",
          from: "title",
          options: [{ action: "rename", to: "name" }, { action: "unrelated" }],
        },
      ],
    },
  });
  expect((held.value as { confirmation: Record<string, unknown> }).confirmation).not.toHaveProperty(
    "misfits",
  );
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 0 } });

  // The agent's declaration answers it: the record stores the rename, and the value moves.
  const declared = await agent.call("accept_draft", {
    fieldRenames: [{ entity: "todo", from: "title", to: "name" }],
  });
  expect(declared.value, declared.text).toMatchObject({ status: "saved" });
  const named = await waitForServed(runtime, 1);
  expect(named.accepted.admission.renames).toEqual([
    { kind: "field", entity: "todo", from: "title", to: "name" },
  ]);

  // The person answers the next one: `name` becomes `label`.
  const asked = await agent.call("apply_patch", { patch: patch(fields("name"), fields("label")) });
  const question = (asked.value as unknown as Asked).confirmation;
  expect(
    question.renameQuestions.map((row) => row.id),
    asked.text,
  ).toEqual(["rename/field/todo/name"]);
  const answered = await confirm(question.operationId, {
    "rename/field/todo/name": { action: "rename", to: "label" },
  });
  expect(answered, JSON.stringify(answered)).toMatchObject({
    ok: true,
    result: { kind: "confirmation", outcome: { kind: "accepted" } },
  });
  const labeled = await waitForServed(runtime, 2);
  expect(labeled.accepted.admission.renames).toEqual([
    { kind: "field", entity: "todo", from: "name", to: "label" },
  ]);
  journeyAgent!.close();
  journeyAgent = undefined;
  // One stop reads the moved value, then adds a row under the new name.
  expect(
    await stopped(async (database) => {
      const rows = (await database.query("SELECT id, label FROM public.todo")).rows;
      await database.query(
        "INSERT INTO public.todo (id, label, note) VALUES ($1, 'second', 'n2')",
        [ids[1]],
      );
      return rows;
    }),
  ).toEqual([{ id: ids[0], label: "first" }]);
  await waitForServed(runtime, 2);

  // Undo carries the values back under `name` without asking: the record's rename runs backwards.
  await expect(restore("undo-label", named.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  const undone = await waitForServed(runtime, 3);
  expect(undone.accepted.admission.renames).toEqual([
    { kind: "field", entity: "todo", from: "label", to: "name" },
  ]);
  // A successor after the undo, then redo: it crosses both and renames `name` to `label` again.
  const successor = await submitSourceChange(runtime, {
    nextSource: app(fields("name"), "After undo"),
    label: "after-undo",
  });
  expect(successor.kind, JSON.stringify(successor)).toBe("accepted");
  await waitForServed(runtime, 4);
  await expect(restore("redo-label", labeled.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  const redone = await waitForServed(runtime, 5);
  expect(redone.accepted.admission.renames).toEqual([
    { kind: "field", entity: "todo", from: "name", to: "label" },
  ]);
  expect(
    await stopped((database) =>
      database.query("SELECT id, label FROM public.todo ORDER BY id").then((result) => result.rows),
    ),
  ).toEqual([
    { id: ids[0], label: "first" },
    { id: ids[1], label: "second" },
  ]);
  await waitForServed(runtime, 5);

  // A historical view of a rename record activates: its activation carries the record's renames.
  const viewed = await vi.waitFor(
    () =>
      historyControl<{ activation: unknown }>(resourceService!.controlSocketPath, {
        kind: "view_revision",
        operationId: "view-labeled",
        target: { kind: "revision", selector: selector(labeled.accepted) },
      }).catch((error: unknown) => {
        return { failed: String(error) } as { activation: unknown; failed?: string };
      }),
    { timeout: 30_000, interval: 100 },
  );
  expect(viewed.activation, JSON.stringify(viewed)).toMatchObject({ kind: "active" });
  const returned = await historyControl<{ activation: unknown }>(
    resourceService!.controlSocketPath,
    {
      kind: "view_revision",
      operationId: "view-latest",
      target: { kind: "latest" },
    },
  );
  expect(returned.activation, JSON.stringify(returned)).toMatchObject({ kind: "active" });

  // The chain title → name → label, undone to the opening revision, composes label → title.
  await expect(restore("undo-to-title", opening.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  const titled = await waitForServed(runtime, 6);
  expect(titled.accepted.admission.renames).toEqual([
    { kind: "field", entity: "todo", from: "label", to: "title" },
  ]);
  expect(
    await stopped((database) =>
      database.query("SELECT id, title FROM public.todo ORDER BY id").then((result) => result.rows),
    ),
  ).toEqual([
    { id: ids[0], title: "first" },
    { id: ids[1], title: "second" },
  ]);
  await waitForServed(runtime, 6);

  // Two removed fields cannot both take one added name (KST_RENAME_ANSWERS_INVALID); answered unrelated, both are
  // retained with their values and the added field starts empty.
  agent = await attach();
  // History moved the basis since this attachment's last save: the agent rereads first.
  const reread = await agent.call("source_read", {
    target: { kind: "project" },
    selections: [{ path: "src/app.tsx" }],
  });
  expect(reread.isError, reread.text).toBe(false);
  const two = await agent.call("apply_patch", {
    patch: patch(fields("title"), 'body: { type: "text" }'),
  });
  expect(two.value, two.text).toMatchObject({ status: "confirmation-required" });
  const pair = (two.value as unknown as Asked).confirmation;
  expect(
    pair.renameQuestions.map((row) => row.id),
    two.text,
  ).toEqual(["rename/field/todo/note", "rename/field/todo/title"]);
  const exclusive = await confirm(pair.operationId, {
    "rename/field/todo/note": { action: "rename", to: "body" },
    "rename/field/todo/title": { action: "rename", to: "body" },
  });
  expect(exclusive, JSON.stringify(exclusive)).toMatchObject({
    ok: true,
    result: {
      kind: "confirmation",
      outcome: {
        kind: "confirmation-required",
        diagnostics: [
          {
            code: "KST_RENAME_ANSWERS_INVALID",
            repair: {
              id: "answer-shape-rename-questions",
              params: { reason: "duplicate-to", to: "body" },
            },
          },
        ],
      },
    },
  });
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 6 } });
  const unrelated = await confirm(pair.operationId, {
    "rename/field/todo/note": { action: "unrelated" },
    "rename/field/todo/title": { action: "unrelated" },
  });
  expect(unrelated, JSON.stringify(unrelated)).toMatchObject({
    ok: true,
    result: { kind: "confirmation", outcome: { kind: "accepted" } },
  });
  const bodied = await waitForServed(runtime, 7);
  expect(bodied.accepted.admission.renames).toBeUndefined();
  journeyAgent!.close();
  journeyAgent = undefined;
  expect(
    await stopped(
      async (database) => ({
        rows: (await database.query("SELECT id, title, note, body FROM public.todo ORDER BY id"))
          .rows,
        retained: (
          await database.query("SELECT entity, field FROM karst.retained_storage ORDER BY field")
        ).rows,
      }),
      false,
    ),
  ).toEqual({
    rows: [
      { id: ids[0], title: "first", note: "n1", body: null },
      { id: ids[1], title: "second", note: "n2", body: null },
    ],
    retained: [
      { entity: "todo", field: "note" },
      { entity: "todo", field: "title" },
    ],
  });
}, 600_000);

it("renames an entity a reference names and one of its fields in one record, and undo and redo keep rows and references across restart", async () => {
  const SCHEMA = (name: string, field: string) =>
    'import { collection } from "karst/db";\n' +
    `export const Items = collection("${name}", { ${field}: { type: "text" } });\n` +
    `export const Comment = collection("comment", { body: { type: "text" }, todo: { type: "relationship", collection: "${name}" } });\n`;
  const selected = await fixture();
  await writeFile(
    join(selected.project.root, "src/app.tsx"),
    SCHEMA("todo", "title") + source("Todos"),
  );
  let runtime = await startRuntime(selected, {});
  const opening = await waitForServed(runtime, 0);
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const [todoId, commentId] = [1, 2].map(
    (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`,
  );
  const stopped = async <T>(work: (database: PGlite) => Promise<T>): Promise<T> => {
    await resourceService!.close();
    resourceService = undefined;
    const database = new PGlite(databasePath);
    try {
      return await work(database);
    } finally {
      await database.close();
      runtime = await startRuntime(selected, {});
    }
  };
  await stopped(async (database) => {
    await database.query("INSERT INTO public.todo (id, title) VALUES ($1, 'first')", [todoId]);
    await database.query(`INSERT INTO public.comment (id, body, "todoId") VALUES ($1, 'why', $2)`, [
      commentId,
      todoId,
    ]);
  });
  await waitForServed(runtime, 0);
  // Each check restarts: the restarted service activates the latest record with its renames.
  const joined = (table: string, field: string) =>
    stopped((database) =>
      database
        .query(
          `SELECT t.${field} AS value, c.body FROM public.comment c JOIN public.${table} t ON t.id = c."todoId"`,
        )
        .then((result) => result.rows),
    );

  const attached = await projectControl(resourceService!.controlSocketPath, {
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
  if (!attached.ok || attached.result.kind !== "attachment")
    throw new Error(JSON.stringify(attached));
  journeyAgent = await openHistoryAgent(
    resourceService!.agentSocketPath,
    attached.result.attachment.credential,
  );
  const lines = (name: string, field: string) => SCHEMA(name, field).split("\n").slice(1, 3);
  const renamePatch = [
    "*** Begin Patch",
    "*** Update File: src/app.tsx",
    "@@",
    ...lines("todo", "title").map((line) => `-${line}`),
    ...lines("task", "name").map((line) => `+${line}`),
    "*** End Patch",
  ].join("\n");
  // Unequal fields offer no entity question: the declarations alone rename the collection and its field.
  const saved = await journeyAgent.call("apply_patch", {
    patch: renamePatch,
    entityRenames: [{ from: "todo", to: "task" }],
    fieldRenames: [{ entity: "task", from: "title", to: "name" }],
  });
  expect(saved.value, saved.text).toMatchObject({ status: "saved" });
  const renamed = await waitForServed(runtime, 1);
  expect(renamed.accepted.admission.renames).toEqual([
    { kind: "entity", from: "todo", to: "task" },
    { kind: "field", entity: "task", from: "title", to: "name" },
  ]);
  journeyAgent.close();
  journeyAgent = undefined;
  expect(await joined("task", "name")).toEqual([{ value: "first", body: "why" }]);
  await waitForServed(runtime, 1);

  const selector = (accepted: typeof opening.accepted) => ({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  const restore = (operationId: string, accepted: typeof opening.accepted) =>
    vi.waitFor(
      () =>
        historyControl<{ outcome: string }>(resourceService!.controlSocketPath, {
          kind: "restore_revision",
          operationId,
          target: { kind: "revision", selector: selector(accepted) },
        } as ProjectHistoryRequestV1),
      { timeout: 30_000, interval: 100 },
    );
  await expect(restore("undo-task", opening.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  const undone = await waitForServed(runtime, 2);
  expect(undone.accepted.admission.renames).toEqual([
    { kind: "entity", from: "task", to: "todo" },
    { kind: "field", entity: "todo", from: "name", to: "title" },
  ]);
  expect(await joined("todo", "title")).toEqual([{ value: "first", body: "why" }]);
  await waitForServed(runtime, 2);
  await expect(restore("redo-task", renamed.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  const redone = await waitForServed(runtime, 3);
  expect(redone.accepted.admission.renames).toEqual(renamed.accepted.admission.renames);
  expect(await joined("task", "name")).toEqual([{ value: "first", body: "why" }]);
  await waitForServed(runtime, 3);
}, 600_000);

it("refuses an editor save and an engine save that leave a rename question open", async () => {
  const app = (field: string, label: string) =>
    'import { collection } from "karst/db";\n' +
    `export const Todo = collection("todo", { ${field}: { type: "text" } });\n${source(label)}`;
  const selected = await fixture();
  const appPath = join(selected.project.root, "src/app.tsx");
  await writeFile(appPath, app("title", "Todos"));
  let runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const id = `${"1".repeat(8)}-0000-4000-8000-000000000000`;
  await resourceService!.close();
  resourceService = undefined;
  const database = new PGlite(databasePath);
  try {
    await database.query("INSERT INTO public.todo (id, title) VALUES ($1, 'first')", [id]);
  } finally {
    await database.close();
  }

  // The person renames `title` to `name` in the editor while the service is stopped.
  await writeFile(appPath, app("name", "Renamed"));
  const workspace: Extract<ProjectActivityEventV1, { kind: "workspace-status" }>[] = [];
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "workspace-status") workspace.push(event);
  });
  runtime = await startRuntime(selected, { activity });
  await vi.waitFor(
    () => {
      expect(workspace, JSON.stringify(workspace)).toContainEqual(
        expect.objectContaining({
          phase: "refused",
          diagnostics: [
            expect.objectContaining({
              code: "KST_RENAME_ANSWERS_INVALID",
              repair: {
                id: "answer-shape-rename-questions",
                params: {
                  reason: "unanswered-rename-questions",
                  questions: ["rename/field/todo/title"],
                  ways: ["agent-declares-renames", "separate-saves"],
                },
              },
            }),
          ],
        }),
      );
    },
    { timeout: 60_000, interval: 100 },
  );
  // Nothing is accepted: latest still declares `title`, and its values are where they were.
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 0 } });

  // The invocation engine (the objects composition's saves) refuses the same change, coded.
  const engine = await submitSourceChange(runtime, {
    nextSource: app("name", "Engine"),
    label: "engine-rename",
  });
  expect(engine.kind, JSON.stringify(engine)).not.toBe("accepted");
  expect(JSON.stringify(engine)).toContain('"reason":"unanswered-rename-questions"');
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 0 } });
  await resourceService!.close();
  resourceService = undefined;
  const after = new PGlite(databasePath);
  try {
    expect((await after.query("SELECT id, title FROM public.todo")).rows).toEqual([
      { id, title: "first" },
    ]);
  } finally {
    await after.close();
  }
}, 300_000);

it("refuses a save whose access rule names a role auth.roles does not list, on the composed runtime", async () => {
  const app = (rule: string, label: string) =>
    'import { collection } from "karst/db";\n' +
    `export const Todo = collection("todo", { title: { type: "text" } }, { access: { read: ${rule} } });\n${source(label)}`;
  const selected = await fixture();
  await writeFile(join(selected.project.root, "src/app.tsx"), app('"public"', "Todos"));
  const runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);

  const refused = await submitSourceChange(runtime, {
    nextSource: app('{ role: "ghost" }', "Ghost"),
    label: "unknown-role",
  });
  expect(refused.kind, JSON.stringify(refused)).not.toBe("accepted");
  expect(JSON.stringify(refused)).toContain('"code":"KST_COLLECTION_ACCESS_INVALID"');
  expect(JSON.stringify(refused)).toContain('"reason":"unknown-role"');
  expect(JSON.stringify(refused)).not.toContain("ghost");
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 0 } });

  const admitted = await submitSourceChange(runtime, {
    nextSource: app('{ role: "admin" }', "Admin"),
    label: "platform-role",
  });
  expect(admitted.kind, JSON.stringify(admitted)).toBe("accepted");
}, 300_000);

it("keeps an accepted rule's removed role accepted: a start and an unrelated save proceed, a second rule refuses", async () => {
  const app = (rule: string, label: string) =>
    'import { collection } from "karst/db";\n' +
    `export const Todo = collection("todo", { title: { type: "text" } }, { access: { read: ${rule} } });\n${source(label)}`;
  const FINANCE = '{ role: "finance" }';
  const selected = await fixture();
  const withRoles = async (roles: readonly string[], authoredSourceMaps: boolean) => {
    await writeFile(
      selected.project.configurationPath,
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        authoring: { nativeFilesystem: true },
        execution: { defaultExecutor: "esm" },
        auth: { roles },
        delivery: { authoredSourceMaps },
      }),
    );
    return {
      ...selected,
      project: await validateProjectRoot(selected.project.root, nodeProjectRootFileSystem),
    };
  };
  await writeFile(join(selected.project.root, "src/app.tsx"), app(FINANCE, "Todos"));
  let runtime = await startRuntime(await withRoles(["finance"], false), {});
  await waitForServed(runtime, 0);
  await resourceService!.close();
  resourceService = undefined;

  // The moved admission configuration makes this start re-admit the accepted source, rule included.
  runtime = await startRuntime(await withRoles([], true), {});
  await waitForServed(runtime, 1);

  const unrelated = await submitSourceChange(runtime, {
    nextSource: app(FINANCE, "Unrelated"),
    label: "unrelated",
  });
  expect(unrelated.kind, JSON.stringify(unrelated)).toBe("accepted");
  const head = (await runtime.status()).session;

  const second = await submitSourceChange(runtime, {
    nextSource: app(`{ any: [${FINANCE}, ${FINANCE}] }`, "Second"),
    label: "second-rule",
  });
  expect(second.kind, JSON.stringify(second)).not.toBe("accepted");
  expect(JSON.stringify(second)).toContain('"reason":"unknown-role"');
  expect((await runtime.status()).session).toEqual(head);
}, 300_000);

it("carries values back across a record that removed the renamed field, and warns when a composed rename cannot apply", async () => {
  const LINE = (fields: string) =>
    `export const Todo = collection("todo", { keep: { type: "text" }${fields} });`;
  const app = (fields: string) =>
    `import { collection } from "karst/db";\n${LINE(fields)}\n${source("Todos")}`;
  const patch = (before: string, after: string) =>
    [
      "*** Begin Patch",
      "*** Update File: src/app.tsx",
      "@@",
      `-${LINE(before)}`,
      `+${LINE(after)}`,
      "*** End Patch",
    ].join("\n");
  const field = (name: string) => `, ${name}: { type: "text" }`;
  const selected = await fixture();
  await writeFile(join(selected.project.root, "src/app.tsx"), app(field("a")));
  const notes: Extract<ProjectActivityEventV1, { kind: "note" }>[] = [];
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "note" && event.component === "history-restore") notes.push(event);
  });
  let runtime = await startRuntime(selected, { activity });
  const opening = await waitForServed(runtime, 0);
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const id = `${"1".repeat(8)}-0000-4000-8000-000000000000`;
  const stopped = async <T>(work: (database: PGlite) => Promise<T>): Promise<T> => {
    await resourceService!.close();
    resourceService = undefined;
    const database = new PGlite(databasePath);
    try {
      return await work(database);
    } finally {
      await database.close();
      runtime = await startRuntime(selected, { activity });
    }
  };
  await stopped((database) =>
    database.query("INSERT INTO public.todo (id, keep, a) VALUES ($1, 'k', 'v1')", [id]),
  );
  await waitForServed(runtime, 0);
  let attachments = 0;
  const attach = async () => {
    const attached = await projectControl(resourceService!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      method: "attach-agent",
    });
    if (!attached.ok || attached.result.kind !== "attachment")
      throw new Error(JSON.stringify(attached));
    journeyAgent = await openHistoryAgent(
      resourceService!.agentSocketPath,
      attached.result.attachment.credential,
      2 + 100 * attachments++,
    );
    // History may have moved the basis since this attachment's last save: the agent rereads first.
    const reread = await journeyAgent.call("source_read", {
      target: { kind: "project" },
      selections: [{ path: "src/app.tsx" }],
    });
    expect(reread.isError, reread.text).toBe(false);
    return journeyAgent;
  };
  const selector = (accepted: typeof opening.accepted) => ({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  const restore = <T>(operationId: string, accepted: typeof opening.accepted) =>
    vi.waitFor(
      () =>
        historyControl<T>(resourceService!.controlSocketPath, {
          kind: "restore_revision",
          operationId,
          target: { kind: "revision", selector: selector(accepted) },
        } as ProjectHistoryRequestV1),
      { timeout: 30_000, interval: 100 },
    );
  const rows = (columns: string) =>
    stopped((database) =>
      database.query(`SELECT ${columns} FROM public.todo`).then((result) => result.rows),
    );

  // r1 renames a to b: the agent answers the question on accept_draft.
  let agent = await attach();
  const asked = await agent.call("apply_patch", { patch: patch(field("a"), field("b")) });
  expect(asked.value, asked.text).toMatchObject({
    status: "confirmation-required",
    confirmation: { renameQuestions: [{ id: "rename/field/todo/a" }] },
  });
  const answered = await agent.call("accept_draft", {
    renames: { "rename/field/todo/a": { action: "rename", to: "b" } },
  });
  expect(answered.value, answered.text).toMatchObject({ status: "saved" });
  const renamed = await waitForServed(runtime, 1);
  expect(renamed.accepted.admission.renames).toEqual([
    { kind: "field", entity: "todo", from: "a", to: "b" },
  ]);
  // r2 removes b: its values stay retained.
  const removal = await agent.call("apply_patch", { patch: patch(field("b"), "") });
  expect(removal.value, removal.text).toMatchObject({ status: "saved" });
  await waitForServed(runtime, 2);
  journeyAgent!.close();
  journeyAgent = undefined;

  // Undo to r0 crosses r2 and r1: b, retained, is renamed back to a with its values.
  await expect(restore("undo-to-a", opening.accepted)).resolves.toMatchObject({
    outcome: "accepted",
  });
  const back = await waitForServed(runtime, 3);
  expect(back.accepted.admission.renames).toEqual([
    { kind: "field", entity: "todo", from: "b", to: "a" },
  ]);
  expect(await rows("id, a")).toEqual([{ id, a: "v1" }]);
  await waitForServed(runtime, 3);

  // r4 renames a to b again, r5 adds a new a; undo to r3 composes b to a, but a is declared now.
  agent = await attach();
  const again = await agent.call("apply_patch", {
    patch: patch(field("a"), field("b")),
    fieldRenames: [{ entity: "todo", from: "a", to: "b" }],
  });
  expect(again.value, again.text).toMatchObject({ status: "saved" });
  await waitForServed(runtime, 4);
  const reused = await agent.call("apply_patch", {
    patch: patch(field("b"), `${field("b")}${field("a")}`),
  });
  expect(reused.value, reused.text).toMatchObject({ status: "saved" });
  await waitForServed(runtime, 5);
  journeyAgent!.close();
  journeyAgent = undefined;
  const warned = await restore<{ outcome: string; warnings?: unknown[] }>(
    "undo-to-reused",
    back.accepted,
  );
  expect(warned, JSON.stringify(warned)).toMatchObject({
    outcome: "accepted",
    warnings: [
      {
        code: "KST_RENAME_ANSWERS_INVALID",
        fault: "user",
        message: expect.stringContaining("its values stay under todo.b"),
        repair: {
          id: "answer-shape-rename-questions",
          params: {
            reason: "composed-rename-dropped",
            rename: { kind: "field", entity: "todo", from: "b", to: "a" },
            because: "to-already-existed",
            keptAs: { entity: "todo", field: "b" },
          },
        },
      },
    ],
  });
  expect(notes, JSON.stringify(notes)).toContainEqual(
    expect.objectContaining({
      level: "warn",
      message: expect.stringContaining("KST_RENAME_ANSWERS_INVALID"),
    }),
  );
  const dropped = await waitForServed(runtime, 6);
  expect(dropped.accepted.admission.renames).toBeUndefined();
  // No data is lost: b's values stay in its retained column; the new a stays as it was.
  expect(
    await stopped(async (database) => ({
      rows: (await database.query("SELECT id, a, b FROM public.todo")).rows,
      retained: (await database.query("SELECT entity, field FROM karst.retained_storage")).rows,
    })),
  ).toEqual({ rows: [{ id, a: null, b: "v1" }], retained: [{ entity: "todo", field: "b" }] });
}, 600_000);

it("asks the person a rename question on undo when no crossed record explains it", async () => {
  const LINE = (field: string) =>
    `export const Todo = collection("todo", { ${field}: { type: "text" } });`;
  const app = (field: string) =>
    `import { collection } from "karst/db";\n${LINE(field)}\n${source("Todos")}`;
  const selected = await fixture();
  await writeFile(join(selected.project.root, "src/app.tsx"), app("title"));
  let runtime = await startRuntime(selected, {});
  const opening = await waitForServed(runtime, 0);
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const id = `${"1".repeat(8)}-0000-4000-8000-000000000000`;
  const stopped = async <T>(work: (database: PGlite) => Promise<T>): Promise<T> => {
    await resourceService!.close();
    resourceService = undefined;
    const database = new PGlite(databasePath);
    try {
      return await work(database);
    } finally {
      await database.close();
      runtime = await startRuntime(selected, {});
    }
  };
  await stopped((database) =>
    database.query("INSERT INTO public.todo (id, title) VALUES ($1, 'old')", [id]),
  );
  await waitForServed(runtime, 0);
  const control = (request: Record<string, unknown>) =>
    projectControl(resourceService!.controlSocketPath, {
      protocol: PROJECT_CONTROL_PROTOCOL,
      revision: PROJECT_CONTROL_REVISION,
      ...request,
    } as never);

  // r1: the person answers the agent's question "unrelated": title is retained and name starts empty.
  const attached = await control({ method: "attach-agent" });
  if (!attached.ok || attached.result.kind !== "attachment")
    throw new Error(JSON.stringify(attached));
  journeyAgent = await openHistoryAgent(
    resourceService!.agentSocketPath,
    attached.result.attachment.credential,
  );
  const asked = await journeyAgent.call("apply_patch", {
    patch: [
      "*** Begin Patch",
      "*** Update File: src/app.tsx",
      "@@",
      `-${LINE("title")}`,
      `+${LINE("name")}`,
      "*** End Patch",
    ].join("\n"),
  });
  const operationId = (asked.value as { confirmation?: { operationId?: string } }).confirmation
    ?.operationId;
  expect(operationId, asked.text).toBeDefined();
  const unrelated = await control({
    method: "confirm",
    operationId,
    renames: { "rename/field/todo/title": { action: "unrelated" } },
  });
  expect(unrelated, JSON.stringify(unrelated)).toMatchObject({
    ok: true,
    result: { kind: "confirmation", outcome: { kind: "accepted" } },
  });
  const split = await waitForServed(runtime, 1);
  journeyAgent.close();
  journeyAgent = undefined;
  await stopped((database) =>
    database.query("UPDATE public.todo SET name = 'new' WHERE id = $1", [id]),
  );
  await waitForServed(runtime, 1);

  // The person drops the retained title column, so nothing realized names title any more.
  const status = await control({ method: "inspect-database-cleanup" });
  if (!status.ok || status.result.kind !== "database-cleanup-status")
    throw new Error(JSON.stringify(status));
  const plan = status.result.status.plans?.find((row) => row.entity === "todo");
  expect(
    plan?.columns.map((column) => column.field),
    JSON.stringify(status),
  ).toEqual(["title"]);
  const requested = await control({ method: "database-cleanup", cleanupId: plan!.cleanupId });
  if (!requested.ok || requested.result.kind !== "database-cleanup")
    throw new Error(JSON.stringify(requested));
  const cleaned = await control({
    method: "confirm",
    cleanupOperationId: requested.result.result.operationId,
  });
  expect(cleaned, JSON.stringify(cleaned)).toMatchObject({
    ok: true,
    result: {
      kind: "confirmation",
      outcome: { kind: "database-cleanup", result: { outcome: "completed" } },
    },
  });

  // Undoing r1 crosses no rename, so the restore asks whether name is a rename of title.
  const selector = {
    acceptedRevisionId: opening.accepted.acceptedRevisionId,
    acceptedRecordId: opening.accepted.acceptedRecordId,
  };
  type Held = {
    outcome: string;
    confirmation: {
      assessmentId: string;
      reasons: string[];
      renameQuestions?: Array<{ id: string }>;
    };
  };
  const restore = (confirmation?: unknown) =>
    vi.waitFor(
      () =>
        historyControl<Held>(resourceService!.controlSocketPath, {
          kind: "restore_revision",
          operationId: "undo-split",
          target: { kind: "revision", selector },
          ...(confirmation === undefined ? {} : { confirmation }),
        } as ProjectHistoryRequestV1),
      { timeout: 30_000, interval: 100 },
    );
  const held = await restore();
  expect(held, JSON.stringify(held)).toMatchObject({
    outcome: "confirmation-required",
    confirmation: {
      reasons: [],
      renameQuestions: [
        {
          id: "rename/field/todo/name",
          kind: "field",
          entity: "todo",
          from: "name",
          options: [{ action: "rename", to: "title" }, { action: "unrelated" }],
        },
      ],
    },
  });
  expect((await runtime.status()).session).toMatchObject({ kind: "accepted", head: { seq: 1 } });
  const answer = { "rename/field/todo/name": { action: "rename", to: "title" } };
  await expect(
    restore({ assessmentId: held.confirmation.assessmentId, reasons: [], renames: answer }),
  ).resolves.toMatchObject({ outcome: "accepted" });
  const undone = await waitForServed(runtime, 2);
  expect(undone.accepted.admission.renames).toEqual([
    { kind: "field", entity: "todo", from: "name", to: "title" },
  ]);
  expect(split.accepted.admission.renames).toBeUndefined();
  expect(
    await stopped((database) =>
      database.query("SELECT id, title FROM public.todo").then((result) => result.rows),
    ),
  ).toEqual([{ id, title: "new" }]);
}, 600_000);

it("admits server-linked UI removal saved while stopped and retains unused server source", async () => {
  const selected = await fixture({ styled: true });
  const sourceRows = await Promise.all(
    ["app.tsx", "schema.tsx", "operations.tsx"].map(async (name) => ({
      name,
      bytes: await readFile(
        new URL(`./fixtures/offline-source-successor/${name}.txt`, import.meta.url),
      ),
    })),
  );
  for (const row of sourceRows)
    await writeFile(join(selected.project.root, "src", row.name), row.bytes);
  const appPath = join(selected.project.root, "src/app.tsx");
  let runtime = await startRuntime(selected, {});
  await waitForServed(runtime, 0);
  for (let seq = 1; seq <= 2; seq += 1) {
    const change = await submitSourceChange(runtime, {
      nextSource: sourceRows[0]!.bytes
        .toString("utf8")
        .replace("Daily focus", `Daily focus ${seq}`),
      label: `offline-server-linked-ui-${seq}`,
    });
    expect(change.kind, JSON.stringify(change)).toBe("accepted");
    await waitForServed(runtime, seq);
  }
  await resourceService!.close();
  resourceService = undefined;
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const rowId = "83838383-8383-4383-8383-838383838383";
  const database = new PGlite(databasePath);
  try {
    await database.query("INSERT INTO public.task (id, title, done) VALUES ($1, $2, false)", [
      rowId,
      "Retained after UI removal",
    ]);
  } finally {
    await database.close();
  }
  const removed = source("After removing server-linked UI");
  await writeFile(appPath, removed);
  await writeFile(join(selected.project.root, "src/App.css"), '@import "tailwindcss";\n');
  const workspace: Extract<ProjectActivityEventV1, { kind: "workspace-status" }>[] = [];
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "workspace-status") workspace.push(event);
  });
  runtime = await startRuntime(selected, { activity });
  if (runtime.session.kind !== "ready") throw new Error("restarted session is not ready");
  await projectSessionReadinessV1(runtime.session).readiness.authoringReady;
  let settled: ProjectControlStatus | undefined;
  await expect
    .poll(
      async () => {
        const status = await runtime.status();
        settled = status;
        return status.delivery.kind === "served" && status.delivery.acceptedHead.seq === 3
          ? "served"
          : workspace.some((event) => event.phase === "cold-required")
            ? "cold-required"
            : "pending";
      },
      { timeout: 60_000, interval: 100 },
    )
    .not.toBe("pending");
  expect(settled, JSON.stringify({ settled, workspace })).toMatchObject({
    session: { kind: "accepted", head: { seq: 3 } },
    delivery: { kind: "served", acceptedHead: { seq: 3 } },
    sourceSynchronization: { kind: "synchronized" },
  });
  expect(
    workspace.flatMap((event) => event.diagnostics.map((row) => row.code)),
    JSON.stringify(workspace),
  ).not.toContain("KST_PROJECT_HOST_OPERATION_FAILED");
  expect(await readFile(appPath, "utf8")).toBe(removed);
  for (const row of sourceRows.slice(1)) {
    expect(await readFile(join(selected.project.root, "src", row.name))).toEqual(row.bytes);
  }
  await resourceService!.close();
  resourceService = undefined;
  const reopened = new PGlite(databasePath);
  try {
    expect(
      (await reopened.query("SELECT title, done FROM public.task WHERE id = $1", [rowId])).rows,
    ).toEqual([{ title: "Retained after UI removal", done: false }]);
  } finally {
    await reopened.close();
  }
}, 240_000);

it("preserves database rows through a restart, a successor and another restart", async () => {
  const selected = await fixture();
  // A client-only image starts no project database;
  // the declared collection gives the predecessor the database activation this case proves.
  const databaseSource = (value: string) =>
    'import { collection } from "karst/db";\n' +
    'export const Note = collection("note", { value: { type: "text", required: true } });\n' +
    source(value);
  await writeFile(join(selected.project.root, "src/app.tsx"), databaseSource("Opening"));
  let runtime = await startRuntime(selected, {});
  const opening = await waitForServed(runtime, 0);
  const openingRelease = await activeBrowserReleaseIdentity(runtime.browserUrl);
  await resourceService!.close();
  resourceService = undefined;
  const databasePath = join(selected.project.karstDirectory, "runtime", "pglite");
  const rowId = "94949494-9494-4494-8494-949494949494";
  const database = new PGlite(databasePath);
  try {
    await database.query("INSERT INTO public.note (id, value) VALUES ($1, $2)", [
      rowId,
      "Retained through restarts",
    ]);
  } finally {
    await database.close();
  }
  runtime = await startRuntime(selected, {});
  if (runtime.session.kind !== "ready") throw new Error("restarted session is not ready");
  const readiness = projectSessionReadinessV1(runtime.session).readiness;
  await readiness.authoringReady;
  const serving = readiness.observe().milestones["serving-ready"];
  // Boot builds the publication from accepted history.
  expect(serving.state).toBe("ready");
  expect(serving.diagnostics).toEqual([]);
  expect((await waitForServed(runtime, 0)).accepted).toEqual(opening.accepted);
  expect(await activeBrowserReleaseIdentity(runtime.browserUrl)).toEqual(openingRelease);

  const successor = await submitSourceChange(runtime, {
    nextSource: databaseSource("After restart"),
    label: "final-runtime-damaged-publication-successor",
  });
  if (successor.kind !== "accepted") throw new Error(JSON.stringify(successor));
  expect((await waitForServed(runtime, 1)).accepted).toEqual(successor.accepted);
  expectExactRuntimeIdentity(await runtime.status(), successor.accepted);
  await resourceService!.close();
  resourceService = undefined;
  runtime = await startRuntime(selected, {});
  const recovered = await waitForServed(runtime, 1);
  expect(recovered.accepted).toEqual(successor.accepted);
  expectExactRuntimeIdentity(await runtime.status(), successor.accepted);
  expect(await activeBrowserReleaseIdentity(runtime.browserUrl)).not.toEqual(openingRelease);
  await resourceService!.close();
  resourceService = undefined;
  const reopened = new PGlite(databasePath);
  try {
    expect(
      (await reopened.query("SELECT value FROM public.note WHERE id = $1", [rowId])).rows,
    ).toEqual([{ value: "Retained through restarts" }]);
  } finally {
    await reopened.close();
  }
}, 240_000);

it("retains the opening capture precondition and never overwrites a later human save", async () => {
  const selected = await fixture();
  const appPath = join(selected.project.root, "src/app.tsx");
  let openingWorkspace: WorkspaceRevisionRefV2 | undefined;
  const runtime = await startRuntime(selected, {
    async createSourceStores(project) {
      const stores = await openProjectSourceStores(project);
      return Object.freeze({
        ...stores,
        snapshotter: {
          async captureSavedRevision(signal) {
            const captured = await stores.snapshotter.captureSavedRevision(signal);
            if (openingWorkspace === undefined) {
              if (
                captured.outcome.kind !== "captured" &&
                captured.outcome.kind !== "observation-gap"
              ) {
                throw new Error("fixture opening capture failed");
              }
              openingWorkspace =
                captured.outcome.kind === "captured"
                  ? captured.outcome.revision.ref
                  : captured.outcome.current.ref;
              // The authoring host receives T0; the real binding then observes T1.
              await writeFile(appPath, source("Human saved after capture"));
            }
            return captured;
          },
          verifyCurrent: (expected, signal) => stores.snapshotter.verifyCurrent(expected, signal),
          close: () => stores.snapshotter.close(),
        } satisfies NativeWorkspaceSnapshotterV2,
      });
    },
  });
  const held = await runtime.status();
  expect(held, JSON.stringify(held)).toMatchObject({
    session: { kind: "accepted", head: { seq: 0 } },
    sourceSynchronization: { kind: "held" },
    delivery: { kind: "served", acceptedHead: { seq: 0 } },
  });
  const stalePlanDiagnostic = expect.objectContaining({
    code: "KST_SOURCE_INSTALL_HELD",
    repair: {
      id: "apply-source-plan-manually",
      params: {
        component: "project-source-installation",
        path: "src/app.tsx",
        reason: "new-plan-required",
      },
    },
  });
  expect(held.diagnostics).toContainEqual(stalePlanDiagnostic);
  expect(openingWorkspace).toBeDefined();
  expect(held.saved.kind).toBe("captured");
  if (held.saved.kind !== "captured" || runtime.session.kind !== "ready") {
    throw new Error("fixture lacks captured saved content and final history");
  }
  expect(held.saved.revision.contentId).not.toBe(openingWorkspace?.contentId);
  const accepted = runtime.session.acceptedHistory.accepted();
  if (accepted === null) throw new Error("fixture opening was not accepted");
  const loaded = await runtime.session.acceptedHistory.loadAcceptedRevision({
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
  });
  expect(loaded.kind).toBe("loaded");
  if (loaded.kind !== "loaded") throw new Error("fixture accepted closure did not load");
  expect(loaded.material.deliveryIntent?.content).toEqual({
    kind: "install-required",
    expectedWorkspaceRevision: openingWorkspace,
  });
  expect(await readFile(appPath, "utf8")).toBe(source("Human saved after capture"));

  await resourceService!.close();
  resourceService = undefined;
  service = await startNodeProjectService(
    selected.project,
    {
      browserPort: selected.browserPort,
    },
    selected.dependencies,
  );
  const reopened = await service.status();
  expect(reopened.session).toEqual(held.session);
  expect(reopened.delivery).toEqual(held.delivery);
  expect(reopened.sourceSynchronization).toMatchObject({ kind: "held" });
  expect(reopened.diagnostics).toContainEqual(stalePlanDiagnostic);
  expect(await readFile(appPath, "utf8")).toBe(source("Human saved after capture"));
}, 90_000);

it("preserves a disjoint later human save while the prior acknowledgement is pending", async () => {
  const selected = await fixture();
  let delaySuccessorAcknowledgement = false;
  let releaseSuccessorAdvance!: () => void;
  const successorAdvanceReleased = new Promise<void>((resolve) => {
    releaseSuccessorAdvance = resolve;
  });
  let successorAdvanceWasReleased = false;
  const releaseAdvance = () => {
    if (successorAdvanceWasReleased) return;
    successorAdvanceWasReleased = true;
    releaseSuccessorAdvance();
  };
  let delayedAdvances = 0;
  let runtime = await startRuntime(selected, {
    async createSourceStores(project) {
      const stores = await openProjectSourceStores(project);
      return Object.freeze({
        ...stores,
        acknowledgements: Object.freeze({
          load: (attachmentId: string) => stores.acknowledgements.load(attachmentId),
          async advance(
            expected: Parameters<typeof stores.acknowledgements.advance>[0],
            next: Parameters<typeof stores.acknowledgements.advance>[1],
          ) {
            if (delaySuccessorAcknowledgement && next.head.seq === 1) {
              delaySuccessorAcknowledgement = false;
              delayedAdvances += 1;
              await successorAdvanceReleased;
              throw new Error("injected H2 acknowledgement failure after WAL");
            }
            return stores.acknowledgements.advance(expected, next);
          },
        }),
      });
    },
  });
  const opening = await waitForServed(runtime, 0);
  const openingStatus = await runtime.status();
  if (
    openingStatus.saved.kind !== "captured" ||
    openingStatus.acknowledgement.kind !== "present" ||
    openingStatus.promotion.kind !== "served"
  ) {
    throw new Error("fixture opening did not retain exact served synchronization evidence");
  }
  const openingServedSelector = {
    acceptedHead: openingStatus.promotion.acceptedHead,
    acceptedRevisionId: openingStatus.promotion.acceptedRevisionId,
    acceptedRecordId: openingStatus.promotion.acceptedRecordId,
  };
  expect(openingStatus.acknowledgement.acknowledgement.head).toEqual(opening.accepted.head);
  expect(openingStatus.acknowledgement.acknowledgement).toMatchObject({
    attachmentId: openingStatus.saved.revision.attachmentId,
    generation: openingStatus.saved.revision.generation,
    contentId: openingStatus.saved.revision.contentId,
  });
  expect(openingStatus.application).toMatchObject({
    kind: "active",
    ...openingServedSelector,
  });
  const openingBrowser = await activeBrowserReleaseIdentity(runtime.browserUrl);
  const appPath = join(selected.project.root, "src/app.tsx");
  const helperPath = join(selected.project.root, "src/helper.ts");
  const helperSource = "export const helper = 1;\n";
  const humanSource = source("Human H3 while H2 acknowledgement is pending");
  let acceptedH2: ReturnType<
    Extract<typeof runtime.session, { kind: "ready" }>["acceptedHistory"]["accepted"]
  >;

  try {
    delaySuccessorAcknowledgement = true;
    await writeFile(helperPath, helperSource);
    await expect
      .poll(() => delayedAdvances, {
        timeout: 60_000,
        interval: 100,
      })
      .toBe(1);
    if (runtime.session.kind !== "ready") throw new Error("fixture final history is unavailable");
    acceptedH2 = runtime.session.acceptedHistory.accepted();
    if (acceptedH2 === null) throw new Error("fixture H2 was not durably accepted");
    expect(acceptedH2.head.seq).toBe(1);
    const h2 = await runtime.session.acceptedHistory.loadAcceptedRevision({
      acceptedRevisionId: acceptedH2.acceptedRevisionId,
      acceptedRecordId: acceptedH2.acceptedRecordId,
    });
    if (h2.kind !== "loaded") throw new Error(JSON.stringify(h2));
    expect(
      new TextDecoder().decode(
        h2.material.source.files.find((file) => file.path === "src/helper.ts")?.bytes,
      ),
    ).toBe(helperSource);
    await writeFile(appPath, humanSource);
  } finally {
    releaseAdvance();
  }

  expect(delayedAdvances).toBe(1);
  // H3 supersedes H2's delivery, so H2's installation rows go stale; the pending delivery
  // (KST_DELIVERY_PENDING) retries until H3 is served, and the settled status carries no diagnostics.
  await expect
    .poll(
      async () => {
        const status = await runtime.status();
        return {
          codes: status.diagnostics.map(({ code }) => code),
          acknowledgedSeq:
            status.acknowledgement.kind === "present"
              ? status.acknowledgement.acknowledgement.head.seq
              : null,
          delivery: status.delivery.kind,
        };
      },
      {
        timeout: 60_000,
        interval: 100,
      },
    )
    .toEqual({ codes: [], acknowledgedSeq: 2, delivery: "served" });
  const settled = await runtime.status();
  if (settled.saved.kind !== "captured" || settled.acknowledgement.kind !== "present") {
    throw new Error("later human save did not retain exact synchronization evidence");
  }
  expect(settled.acknowledgement.acknowledgement).toMatchObject({
    attachmentId: settled.saved.revision.attachmentId,
    generation: settled.saved.revision.generation,
    contentId: settled.saved.revision.contentId,
    head: { seq: 2 },
    sourceCount: 2,
  });
  if (runtime.session.kind !== "ready") {
    throw new Error("fixture final history is unavailable");
  }
  const acceptedH3 = runtime.session.acceptedHistory.accepted();
  if (acceptedH3 === null || acceptedH3.head.seq !== 2) {
    throw new Error("later human save was not durably accepted");
  }
  expect(settled.acknowledgement.acknowledgement.head).toEqual(acceptedH3.head);
  expect(settled.delivery).toMatchObject({ kind: "served", acceptedHead: acceptedH3.head });
  expect(settled.sourceSynchronization).toMatchObject({ kind: "synchronized" });
  expect(runtime.session.acceptedHistory.deliveryStatus()).toMatchObject({
    kind: "complete",
    accepted: { acceptedRecordId: acceptedH3.acceptedRecordId },
  });
  expect(runtime.session.acceptedHistory.accepted()).toEqual(acceptedH3);
  const retainedH3 = await runtime.session.acceptedHistory.loadAcceptedRevision({
    acceptedRevisionId: acceptedH3.acceptedRevisionId,
    acceptedRecordId: acceptedH3.acceptedRecordId,
  });
  expect(retainedH3).toMatchObject({ kind: "loaded", value: acceptedH3 });
  if (retainedH3.kind !== "loaded") throw new Error(JSON.stringify(retainedH3));
  expect(
    new TextDecoder().decode(
      retainedH3.material.source.files.find((file) => file.path === "src/app.tsx")?.bytes,
    ),
  ).toBe(humanSource);
  expect(
    new TextDecoder().decode(
      retainedH3.material.source.files.find((file) => file.path === "src/helper.ts")?.bytes,
    ),
  ).toBe(helperSource);
  expect(await readFile(appPath, "utf8")).toBe(humanSource);
  expect(await readFile(helperPath, "utf8")).toBe(helperSource);
  const servedH3 = await waitForServed(runtime, 2);
  expect(servedH3.accepted).toEqual(acceptedH3);
  const servedH3Browser = await activeBrowserReleaseIdentity(runtime.browserUrl);
  expect(servedH3Browser).not.toEqual(openingBrowser);

  await resourceService!.close();
  resourceService = undefined;
  runtime = await startRuntime(selected, {});
  if (runtime.session.kind !== "ready") throw new Error("fixture final history is unavailable");
  const restartReadiness = projectSessionReadinessV1(runtime.session).readiness;
  await restartReadiness.authoringReady.catch(() => undefined);
  const restartWork = restartReadiness.observe().work;
  expect(restartWork.nativeCaptureAttempts).toBeGreaterThan(0);
  expect(restartWork.nativeRecoveryAttempts).toBe(0);
  expect(restartWork.analysisPagesRead).toBeGreaterThan(0);
  const reopenedMaterial = await waitForServed(runtime, 2);
  expect(reopenedMaterial.accepted).toEqual(acceptedH3);
  const reopened = await runtime.status();
  expectExactRuntimeIdentity(reopened, acceptedH3);
  expect(reopened.sourceSynchronization).toMatchObject({ kind: "synchronized" });
  expect(reopened.acknowledgement).toMatchObject({
    kind: "present",
    acknowledgement: { head: acceptedH3.head },
  });
  expect(await readFile(appPath, "utf8")).toBe(humanSource);
  expect(await readFile(helperPath, "utf8")).toBe(helperSource);
  expect(await activeBrowserReleaseIdentity(runtime.browserUrl)).toEqual(servedH3Browser);
  if (runtime.session.kind !== "ready") {
    throw new Error("fixture final history is unavailable");
  }
  const reopenedH3 = await runtime.session.acceptedHistory.loadAcceptedRevision({
    acceptedRevisionId: acceptedH3.acceptedRevisionId,
    acceptedRecordId: acceptedH3.acceptedRecordId,
  });
  expect(reopenedH3).toMatchObject({ kind: "loaded", value: acceptedH3 });
  if (reopenedH3.kind !== "loaded") throw new Error(JSON.stringify(reopenedH3));
  expect(
    new TextDecoder().decode(
      reopenedH3.material.source.files.find((file) => file.path === "src/app.tsx")?.bytes,
    ),
  ).toBe(humanSource);
  expect(
    new TextDecoder().decode(
      reopenedH3.material.source.files.find((file) => file.path === "src/helper.ts")?.bytes,
    ),
  ).toBe(helperSource);
  expect(opening.accepted.head.seq).toBe(0);
}, 180_000);

it("recovers a nested move and edit from the timer-only complete audit, then restarts exact", async () => {
  const selected = await fixture({ removalConfirmations: true });
  const nestedRoot = join(selected.project.root, "src/nested");
  const originalPath = join(nestedRoot, "value.ts");
  const movedRoot = join(nestedRoot, "moved");
  const movedPath = join(movedRoot, "value.ts");
  const openingNestedSource = "function nestedValue(): number { return 1; }\n";
  const movedNestedSource = "function nestedValue(): number { return 2; }\n";
  await mkdir(nestedRoot);
  await writeFile(originalPath, openingNestedSource);
  vi.stubEnv("CHOKIDAR_USEPOLLING", "true");
  // Only interval timers are fake: the binding's 30s audit is the sole in-process
  // interval, so advancing the clock fires exactly that audit tick without waiting.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    let captureCalls = 0;
    let verifyCalls = 0;
    let runtime = await startRuntime(selected, {
      async createSourceStores(project) {
        const stores = await openProjectSourceStores(project);
        return Object.freeze({
          ...stores,
          snapshotter: Object.freeze({
            async captureSavedRevision(signal: AbortSignal) {
              captureCalls += 1;
              return stores.snapshotter.captureSavedRevision(signal);
            },
            verifyCurrent: (
              expected: Parameters<NativeWorkspaceSnapshotterV2["verifyCurrent"]>[0],
              signal: AbortSignal,
            ) => {
              verifyCalls += 1;
              return stores.snapshotter.verifyCurrent(expected, signal);
            },
            close: () => stores.snapshotter.close(),
          } satisfies NativeWorkspaceSnapshotterV2),
        });
      },
    });
    const opening = await waitForServed(runtime, 0);
    const openingStatus = await runtime.status();
    if (openingStatus.saved.kind !== "captured") {
      throw new Error("fixture opening did not retain its captured workspace");
    }
    // A status inspection reports the binding's settled correspondence; it scans no folder.
    await expect
      .poll(async () => (await runtime.status()).sourceSynchronization, {
        timeout: 60_000,
        interval: 100,
      })
      .toMatchObject({ kind: "synchronized", acceptedHead: { seq: 0 } });
    const scansBeforeInspection = [captureCalls, verifyCalls];
    expect(await runtime.status()).toMatchObject({
      correspondence: "synchronized",
      bindingPhase: "synced",
    });
    expect([captureCalls, verifyCalls]).toEqual(scansBeforeInspection);
    const capturesAfterOpening = captureCalls;
    await mkdir(movedRoot);
    await rename(originalPath, movedPath);
    await writeFile(movedPath, movedNestedSource);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(30_000);

    await expect
      .poll(async () => (await runtime.status()).confirmation, {
        timeout: 60_000,
        interval: 100,
      })
      .toMatchObject({ kind: "required" });
    const held = await runtime.status();
    if (held.saved.kind !== "captured" || held.confirmation.kind !== "required") {
      throw new Error(`timer-only audit did not hold its exact candidate: ${JSON.stringify(held)}`);
    }
    expect(captureCalls).toBeGreaterThan(capturesAfterOpening);
    expect(held.saved.revision.generation).toBeGreaterThan(openingStatus.saved.revision.generation);
    expect(held.saved.revision.contentId).not.toBe(openingStatus.saved.revision.contentId);
    expect(held).toMatchObject({
      session: { kind: "accepted", head: { seq: 0 } },
      sourceSynchronization: { kind: "held", acceptedHead: { seq: 0 } },
      bindingPhase: "awaiting-confirmation",
      delivery: { kind: "served", acceptedHead: { seq: 0 } },
      application: { kind: "active", acceptedHead: { seq: 0 } },
    });
    const confirmation = await confirmWorkspace(
      resourceService!.controlSocketPath,
      held.confirmation,
    );
    expect(confirmation.outcome).toMatchObject({ kind: "accepted", acceptedHead: { seq: 1 } });
    const moved = await waitForServed(runtime, 1);
    expect(moved.material.source.files.map((file) => file.path)).toEqual([
      "src/app.tsx",
      "src/nested/moved/value.ts",
    ]);
    expect(
      new TextDecoder().decode(
        moved.material.source.files.find((file) => file.path === "src/nested/moved/value.ts")
          ?.bytes,
      ),
    ).toBe(movedNestedSource);
    const movedStatus = await runtime.status();
    if (movedStatus.saved.kind !== "captured" || movedStatus.acknowledgement.kind !== "present") {
      throw new Error("timer-only audit did not retain its exact synchronization evidence");
    }
    expect(movedStatus.saved.revision.generation).toBeGreaterThan(
      openingStatus.saved.revision.generation,
    );
    expect(movedStatus.saved.revision.contentId).not.toBe(openingStatus.saved.revision.contentId);
    expect(movedStatus.acknowledgement.acknowledgement.head).toEqual(moved.accepted.head);
    expect(movedStatus.acknowledgement.acknowledgement).toMatchObject({
      attachmentId: movedStatus.saved.revision.attachmentId,
      generation: movedStatus.saved.revision.generation,
      contentId: movedStatus.saved.revision.contentId,
    });
    expect(movedStatus.sourceSynchronization).toMatchObject({ kind: "synchronized" });
    const movedBrowser = await activeBrowserReleaseIdentity(runtime.browserUrl);

    await resourceService!.close();
    resourceService = undefined;
    runtime = await startRuntime(selected, {});
    const reopened = await waitForServed(runtime, 1);
    expect(reopened.accepted).toEqual(moved.accepted);
    expect(reopened.material.source.files.map((file) => file.path)).toEqual([
      "src/app.tsx",
      "src/nested/moved/value.ts",
    ]);
    expect(
      new TextDecoder().decode(
        reopened.material.source.files.find((file) => file.path === "src/nested/moved/value.ts")
          ?.bytes,
      ),
    ).toBe(movedNestedSource);
    await expect(readFile(originalPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(movedPath, "utf8")).toBe(movedNestedSource);
    expect(await activeBrowserReleaseIdentity(runtime.browserUrl)).toEqual(movedBrowser);
    expect(opening.accepted.head.seq).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
}, 180_000);

it("retains the lease until a failed store close is retried, then retries a durable pending publication with the same accepted record and intent", async () => {
  const selected = await fixture();
  let faultCalls = 0;
  let closeAttempts = 0;
  const runtime = await startRuntime(selected, {
    deliveryFaults: {
      async afterPublicationActivation() {
        faultCalls += 1;
        throw new Error("injected failure after publication activation");
      },
    },
    async createSourceStores(project) {
      const stores = await openProjectSourceStores(project);
      return Object.freeze({
        ...stores,
        async close() {
          closeAttempts += 1;
          if (closeAttempts === 1) throw new Error("injected source-store close failure");
          await stores.close();
        },
      });
    },
  });
  const pending = await runtime.status();
  expect(faultCalls).toBeGreaterThan(0);
  expect(pending, JSON.stringify(pending)).toMatchObject({
    session: { kind: "accepted", head: { seq: 0 } },
    sourceSynchronization: { kind: "synchronized" },
    delivery: {
      kind: "held",
      stage: "publication-pending",
      diagnostic: {
        code: "KST_PROMOTION_STATE_FAILED",
        fault: "system",
        message:
          "accepted application activation is held: injected failure after publication activation",
        repair: { id: "report-system-fault", params: { component: "project-delivery" } },
      },
    },
  });
  if (runtime.session.kind !== "ready") throw new Error("fixture final history is unavailable");
  const accepted = runtime.session.acceptedHistory.accepted();
  if (accepted?.deliveryIntentId === undefined) throw new Error("fixture lacks its durable intent");
  expect(pending.delivery).toMatchObject(exactAcceptedIdentity(accepted));
  if (resourceService === undefined) throw new Error("fixture service is missing");
  await expect(resourceService.close()).rejects.toThrow();
  expect(closeAttempts).toBe(1);
  expect((await lstat(resourceService.mutationSocketPath)).isSocket()).toBe(true);
  await expect(fetch(runtime.browserUrl)).rejects.toThrow();
  await resourceService.close();
  expect(closeAttempts).toBe(2);
  await expect(lstat(resourceService.mutationSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
  await resourceService.close();
  expect(closeAttempts).toBe(2);
  resourceService = undefined;
  const reopenedRuntime = await startRuntime(selected, {});
  // Status reports held while startup assessment runs (620c731a4); wait for it to settle.
  const served = await vi.waitFor(
    async () => {
      const status = await reopenedRuntime.status();
      expect(status.sourceSynchronization).toMatchObject({ kind: "synchronized" });
      return status;
    },
    { timeout: 30_000, interval: 100 },
  );
  expect(served.session).toEqual(pending.session);
  expect(served.delivery, JSON.stringify(served)).toMatchObject({
    kind: "served",
    acceptedRevisionId: accepted.acceptedRevisionId,
    acceptedRecordId: accepted.acceptedRecordId,
    acceptedHead: accepted.head,
  });
  if (reopenedRuntime.session.kind !== "ready")
    throw new Error("fixture final history is unavailable");
  expect(reopenedRuntime.session.acceptedHistory.accepted()).toEqual(accepted);
  expect(reopenedRuntime.session.acceptedHistory.deliveryStatus()).toMatchObject({
    kind: "complete",
    accepted: { deliveryIntentId: accepted.deliveryIntentId },
  });
  expect(served.sourceSynchronization).toMatchObject({ kind: "synchronized" });
  expect(served.application).toMatchObject({ kind: "active" });
  expect(served.promotion).toMatchObject({ kind: "served", availability: "active" });
  expect(await readFile(join(selected.project.root, "src/app.tsx"), "utf8")).toBe(
    source("Opening"),
  );
}, 90_000);

it("reopens the last served record while a newer accepted publication remains pending", async () => {
  const selected = await fixture();
  let holdPublication = false;
  const deliveryFaults = {
    async afterPublicationActivation() {
      if (holdPublication) throw new Error("injected successor publication hold");
    },
  };
  const runtime = await startRuntime(selected, { deliveryFaults });
  const opening = await runtime.status();
  expect(opening.promotion, JSON.stringify(opening)).toMatchObject({
    kind: "served",
    availability: "active",
    acceptedHead: { seq: 0 },
  });
  if (opening.promotion.kind !== "served") throw new Error("fixture opening did not serve");
  const servedSelector = {
    acceptedHead: opening.promotion.acceptedHead,
    acceptedRevisionId: opening.promotion.acceptedRevisionId,
    acceptedRecordId: opening.promotion.acceptedRecordId,
  };
  const servedBeforeRestart = await activeBrowserReleaseIdentity(runtime.browserUrl);

  holdPublication = true;
  const appPath = join(selected.project.root, "src/app.tsx");
  await writeFile(appPath, source("Pending successor"));
  await expect
    .poll(async () => (await runtime.status()).session, {
      timeout: 60_000,
      interval: 100,
    })
    .toMatchObject({ kind: "accepted", head: { seq: 1 } });
  let pending = await runtime.status();
  const pendingAccepted = (await acceptedMaterial(runtime)).accepted;
  const heldDelivery = {
    kind: "held",
    stage: "publication-pending",
    ...exactAcceptedIdentity(pendingAccepted),
    diagnostic: {
      code: "KST_PROMOTION_STATE_FAILED",
      fault: "system",
      message: "accepted application activation is held: injected successor publication hold",
      repair: { id: "report-system-fault", params: { component: "project-delivery" } },
    },
  };
  await expect
    .poll(
      async () => {
        pending = await runtime.status();
        return pending.delivery;
      },
      { timeout: 30_000, interval: 100 },
    )
    .toEqual(heldDelivery);
  expect(pending.promotion).toMatchObject({ kind: "served", ...servedSelector });

  await resourceService!.close();
  resourceService = undefined;
  const reopenedRuntime = await startRuntime(selected, { deliveryFaults });
  let reopened = await reopenedRuntime.status();
  await expect
    .poll(
      async () => {
        reopened = await reopenedRuntime.status();
        return reopened.delivery;
      },
      { timeout: 30_000, interval: 100 },
    )
    .toEqual(heldDelivery);
  expect(reopened.session).toEqual(pending.session);
  expect(reopened.application).toMatchObject({ kind: "active", ...servedSelector });
  expect(reopened.promotion).toMatchObject({
    kind: "served",
    availability: "active",
    ...servedSelector,
  });
  if (reopenedRuntime.session.kind !== "ready") {
    throw new Error("fixture final history is unavailable");
  }
  const servingReadiness = projectSessionReadinessV1(reopenedRuntime.session).readiness.observe()
    .milestones["serving-ready"];
  expect(servingReadiness.state).toBe("held");
  expect(servingReadiness.diagnostics.length).toBeGreaterThan(0);
  for (const servingDiagnostic of servingReadiness.diagnostics) {
    expect(servingDiagnostic.code).toMatch(/^KST_/u);
    expect(reopened.diagnostics).toContainEqual(
      expect.objectContaining({ code: servingDiagnostic.code }),
    );
  }
  expect(await activeBrowserReleaseIdentity(reopenedRuntime.browserUrl)).toEqual(
    servedBeforeRestart,
  );
  expect(await readFile(appPath, "utf8")).toBe(source("Pending successor"));
}, 180_000);

// Changed startup admission settings prepare a successor from exact retained source.
// An SSR flip therefore binds or removes the UI plan before that successor is served.
it("flips delivery.ssr across restarts without stalling recovery", async () => {
  // Both sides of the SSR toggle use native rendering; interpreted SSR is deferred.
  const selected = await fixture({ defaultExecutor: "esm" });
  const writeConfiguration = async (ssr: boolean) => {
    await writeFile(
      selected.project.configurationPath,
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
        authoring: { nativeFilesystem: true },
        execution: { defaultExecutor: "esm" },
        ...(ssr ? { delivery: { ssr: true } } : {}),
      }),
    );
    return validateProjectRoot(selected.project.root, nodeProjectRootFileSystem);
  };
  const pending: string[] = [];
  const failedFragments: string[] = [];
  const activity = createProjectActivityBus();
  activity.subscribe((event) => {
    if (event.kind === "ssr-pending-activation") pending.push(event.diagnostic.code);
    if (event.kind === "ui-bootstrap-fragment-failed") failedFragments.push(event.diagnostic.code);
  });
  // The document route answers the CSR bootstrap shell, never an error, and never the SSR root
  // marker: the pending-activation path must never leak a partial/incorrect SSR marker while serving CSR.
  const expectCsrDocument = async (url: string) => {
    const document = await fetch(url);
    const body = await document.text();
    expect(document.status, body).toBe(200);
    expect(body).toContain("data-project-bootstrap");
    expect(body).not.toContain("data-ssr-root");
  };
  const ui = (value: string) =>
    `export function Page() { return <p>${value}</p>; }\n` +
    "export default function App() { return <main><Page /></main>; }\n";
  // A section that fails only on the server. The fixture's host child runs the packaged
  // Solid kernel, whose server render must report it as a failed fragment with redacted text.
  const withServerOnlyFailure = (value: string) =>
    'import { createMemo, Loading } from "solid-js";\n' +
    `export function Page() { return <p>${value}</p>; }\n` +
    "export function Flaky() { const value = createMemo(async () => { await Promise.resolve();\n" +
    '  if (typeof document === "undefined") throw new Error("server fragment failed"); return "fresh"; });\n' +
    "  return <p>{value()}</p>; }\n" +
    "export default function App() {\n" +
    "  return <main><Page /><Loading fallback={<i>wait</i>}><Flaky /></Loading></main>;\n}\n";

  // A UI-bearing opening: its accepted server owner differs between the two settings.
  await writeFile(join(selected.project.root, "src/app.tsx"), ui("opening"));
  let runtime = await startRuntime(selected, { activity });
  const opening = await waitForServed(runtime, 0);
  expect(pending).toEqual([]);
  await expectCsrDocument(runtime.browserUrl);

  // false -> true: startup admits an SSR-enabled successor without editing the saved source.
  await resourceService!.close();
  resourceService = undefined;
  runtime = await startRuntime(
    { ...selected, project: await writeConfiguration(true) },
    { activity },
  );
  const enabled = await waitForServed(runtime, 1);
  expect(enabled.material.source).toEqual(opening.material.source);
  expect(enabled.accepted.acceptedRevisionId).not.toBe(opening.accepted.acceptedRevisionId);
  expect(pending).toEqual([]);
  const enabledDocument = await fetch(runtime.browserUrl);
  const enabledBody = await enabledDocument.text();
  expect(enabledDocument.status, enabledBody).toBe(200);
  expect(enabledBody).toContain("data-ssr-root");
  expect(enabledBody).toContain("opening");

  const withPlan = await submitSourceChange(runtime, {
    nextSource: withServerOnlyFailure("server rendered"),
    label: "ssr-flip-first-successor",
  });
  expect(withPlan.kind, JSON.stringify(withPlan)).toBe("accepted");
  const serverRendered = await waitForServed(runtime, 2);
  expect(pending).toEqual([]);

  // A bound plan now serves the real SSR document: the mount carries the SSR root marker, the
  // terminal witness carrier and the authored render's own text.
  const ssrDocument = await fetch(runtime.browserUrl);
  const ssrBody = await ssrDocument.text();
  expect(ssrDocument.status, ssrBody).toBe(200);
  expect(ssrBody).toContain("data-ssr-root");
  expect(ssrBody).toContain("data-bootstrap-witness");
  expect(ssrBody).toContain("server rendered");
  // The server-only failure is one failed fragment in the witness and the activity stream, and
  // the document carries Solid's redacted rejection, never the authored error text (KST_SSR_RENDER_FAILED).
  const witness = /<script type="application\/json" data-bootstrap-witness>([^<]*)<\/script>/u.exec(
    ssrBody,
  )?.[1];
  expect(
    (JSON.parse(witness ?? "{}") as { failedBoundaries?: unknown[] }).failedBoundaries,
    ssrBody,
  ).toHaveLength(1);
  expect(ssrBody).toContain("Internal Server Error");
  expect(ssrBody).not.toContain("server fragment failed");
  await expect
    .poll(() => failedFragments, { timeout: 30_000, interval: 100 })
    .toEqual(["KST_SSR_RENDER_FAILED"]);

  // true -> false: the restarted host binds no plan and SSR-off never reports KST_SSR_ACTIVATION_PENDING.
  await resourceService!.close();
  resourceService = undefined;
  runtime = await startRuntime(
    { ...selected, project: await writeConfiguration(false) },
    { activity },
  );
  const disabled = await waitForServed(runtime, 3);
  expect(disabled.material.source).toEqual(serverRendered.material.source);
  expect(disabled.accepted.acceptedRevisionId).not.toBe(serverRendered.accepted.acceptedRevisionId);
  await expectCsrDocument(runtime.browserUrl);
  expect(pending).toEqual([]);

  // A later source successor keeps the selected CSR configuration.
  const withoutPlan = await submitSourceChange(runtime, {
    nextSource: ui("client rendered"),
    label: "ssr-flip-second-successor",
  });
  expect(withoutPlan.kind, JSON.stringify(withoutPlan)).toBe("accepted");
  await waitForServed(runtime, 4);
  await expectCsrDocument(runtime.browserUrl);
  expect(pending).toEqual([]);
}, 300_000);

it("serves the client inside the generated Helm root and the application still renders", async () => {
  // Styled, so the accepted stylesheet the eject writes exists and can be compared.
  const { project, dependencies, browserPort } = await fixture({ styled: true });
  service = await startNodeProjectService(project, { browserPort }, dependencies);
  expect(await service.status()).toMatchObject({
    promotion: { kind: "served", availability: "active" },
    application: { kind: "active" },
  });
  // The fixture's `karst/helm` stand-in marks the document, then renders the wrapped entry.
  // Only the generated root imports it, so the mark proves the served entry is Helm root.
  let linked: readonly string[] = [];
  const browser = await openJourneyContext<{
    on(event: "pageerror", callback: (error: Error) => void): void;
    goto(url: string): Promise<unknown>;
    waitForFunction(
      fn: () => boolean,
      arg?: undefined,
      options?: { timeout?: number },
    ): Promise<unknown>;
    evaluate<T>(fn: () => T): Promise<T>;
  }>();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(service.browserUrl);
    try {
      await page.waitForFunction(
        () =>
          document.querySelector("[data-project-application] main")?.textContent === "Opening" &&
          document.documentElement.getAttribute("data-helm-root") === "installed-test",
        undefined,
        { timeout: 30_000 },
      );
    } catch (error) {
      const html = await page.evaluate(() => document.documentElement.outerHTML.slice(0, 1500));
      throw new Error(`helm-rooted application did not render: ${html} ${errors.join("; ")}`, {
        cause: error,
      });
    }
    expect(errors).toEqual([]);
    // The UI stylesheet is a shell asset linked ahead of the adopted
    // project stylesheet; the project's published stylesheet is not built from it.
    linked = await page.evaluate(() =>
      [...document.styleSheets].map((sheet) =>
        sheet.href === null ? "" : new URL(sheet.href).pathname,
      ),
    );
  } finally {
    await browser.close();
  }
  const release = await activeBrowserReleaseIdentity(service.browserUrl);
  const servedStylesheet = new Uint8Array(
    await (await fetch(new URL(release.stylesheet.path, service.browserUrl))).arrayBuffer(),
  );
  const html = await (await fetch(service.browserUrl)).text();
  const panelPath = /<link rel="stylesheet" href="([^"]+)">/u.exec(html)?.[1];
  if (panelPath === undefined) throw new Error("the shell page links no stylesheet");
  const uiStylesheet = await (await fetch(new URL(panelPath, service.browserUrl))).text();
  expect(uiStylesheet).toContain(
    "@scope (:is([data-helm-shell], [data-helm], [data-history], [data-settings], [data-launcher], [data-chat], [data-helm-overlay], [data-helm-dock]))",
  );
  expect(linked[0]).toBe(panelPath);
  await service.close();
  service = undefined;
  // Eject writes exactly this retained stylesheet as `accepted.css`.
  const history = await openProjectAcceptedHistoryReadOnly(project);
  const selector = history.currentSelector();
  if (selector === null) throw new Error("fixture has no accepted revision");
  const retained = await history.loadAcceptedRevisionMaterial(selector);
  await history.close();
  const accepted = await retainedAcceptedStylesheetV2(retained);
  expect(accepted?.bytes).toEqual(servedStylesheet);
  expect(new TextDecoder().decode(accepted!.bytes)).not.toContain("data-helm");
}, 180_000);
