import { execFile as execFileCallback, spawn, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createRequire } from "node:module";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import {
  ownSourceTargetBasisV1,
  type SourceTargetV1,
  type SourceTargetBasisV1,
} from "@karst/authoring-surface/source-target-contract";
import { compileAgentPrompt } from "@karst/authoring-surface/agent-prompt-compiler";
import {
  isProjectBoundaryDiagnosticError,
  ProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import {
  PRODUCTION_AGENT_PROTOCOL_REGISTRY,
  PRODUCTION_INSTRUCTION_SET_REGISTRY,
  createProjectAgentCompositionMaterial,
  type ProjectAgentCompositionMaterial,
} from "@karst/project-service";
import {
  decodeProjectAgentHandshakeReply,
  encodeProjectAgentHandshake,
  nodeProjectRootFileSystem,
  validateProjectRoot,
  type ProjectControlStatus,
  type ValidatedProjectRoot,
} from "@karst/project-service";
import { encodeAgentMcpClientConfigV1 } from "@karst/project-service/agent-provider";
import type { ProjectSnapshotV3 } from "@karst/authoring/project-authoring-wire";
import {
  encodeProjectMcpSocketFrame,
  ProjectMcpFrameDecoder,
  type ProjectMcpSocketEnvelopeV1,
} from "@karst/project-service/mcp-framing";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "@karst/project-service/node-project-service";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../../project-service/test/project-dependencies-fixture";
import { verifyAttachedAgentGrant } from "../../src/project/agent-system-prompt.js";
import {
  attachAgentControl,
  detachAgentControl,
  inspectControlServer,
} from "../../src/project/control-client.js";
import { recordAgentSessionKey, runAgentMcpProxy } from "../../src/project/agent-mcp-proxy.js";
import {
  AGENT_PI_MCP_BRIDGE_SCHEMA,
  createAgentPiMcpExtension,
  type PiExtensionApi,
  type PiRegisteredTool,
} from "../../src/project/pi-mcp-extension.js";
import { embeddedTemplate, materializeTemplate } from "../../src/create.js";
import { nodeDuplexChannel } from "@karst/os/node";

const require = createRequire(import.meta.url);
const browserShellRequire = createRequire(
  new URL("../../../browser-shell/package.json", import.meta.url),
);
const playwrightModuleUrl = pathToFileURL(browserShellRequire.resolve("playwright")).href;
const solidKernelTsconfig = fileURLToPath(
  new URL("../../../solid-kernel/tsconfig.json", import.meta.url),
);
const solidBuildGlobals =
  "data:text/javascript,globalThis.__DEV__=true;globalThis.__OBSERVE__=true;globalThis.__TEST__=true";
export const execFile = promisify(execFileCallback);
export const FILESYSTEM_SAVE_SOURCE = `export default function Home() {
  return <h1 class="filesystem-save">Filesystem Save</h1>;
}
`;
export const FILESYSTEM_SECOND_SOURCE = `export default function Home() {
  return <h1 class="filesystem-second-save">Filesystem Save 2</h1>;
}
`;
export const FILESYSTEM_CSS_SOURCE = `@import "tailwindcss";

main {
  color: red;
}
`;
export const FILESYSTEM_INVALID_SOURCE = `export default function Home( {
  return <main>Invalid filesystem save</main>;
}
`;
export const FILESYSTEM_GATE_REFUSED_SOURCE = `const invalid: string = 1;

export default function Home() {
  return <div>{invalid}</div>;
}
`;
export const FILESYSTEM_CONFIRM_BASE_SOURCE = `export function fixtureMarker(): string {
  return "confirmation fixture";
}

export function save(id: string): any {
  return id;
}
`;
export const FILESYSTEM_CONFIRM_SOURCE = (
  marker: string,
): string => `export function fixtureMarker(): string {
  return ${JSON.stringify(marker)};
}
`;
export const CLIENT_HEADER = "x-karst-project-client";
const NODE_ENV_WARNING =
  /^\(node:\d+\) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set\.\n(?:\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\n)?/u;
/** The Patch-only configuration of the standard source-target vertical (`scaffoldPatch`). */
const PATCH_CONFIGURATION = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "sqlite" as const }) }),
  agent: Object.freeze({
    protocols: Object.freeze(["patch"]),
  }),
  authoring: Object.freeze({ nativeFilesystem: true }),
});
/** Exactly the bytes `karst create` writes; `bin.test.ts` pins them. */
export const SCAFFOLD_DEFAULT_CONFIGURATION = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "sqlite" as const }) }),
  agent: Object.freeze({
    protocols: Object.freeze(["bash", "patch", "source-edit"]),
  }),
  authoring: Object.freeze({ nativeFilesystem: true }),
  routing: Object.freeze({ directory: "src/routes", pages: "files" as const }),
});
const SOURCE_EDIT_CONFIGURATION = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "sqlite" as const }) }),
  agent: Object.freeze({
    protocols: Object.freeze(["source-edit"]),
  }),
  authoring: Object.freeze({ nativeFilesystem: true }),
});
/** The starter's home page, which serves `/`; its `src/app.tsx` renders the Router. */
export const HOME_PAGE_PATH = "src/routes/index.tsx";
export const STARTER_PAGE_LINE = '  return <main class="min-h-screen" />;';
export const STARTER_PAGE_SOURCE = [
  "export default function Home() {",
  STARTER_PAGE_LINE,
  "}",
  "",
].join("\n");
export const PATCHED_PAGE_SOURCE = [
  "export default function Home() {",
  '  return <main class="t7-proof">Patch vertical</main>;',
  "}",
  "",
].join("\n");
export const STARTER_APP_CSS = '@import "tailwindcss";\n';

/**
 * BUG-006's own candidate: three files, one faulty line.
 *
 * The home page imports both new modules, so the change is only meaningful as
 * a unit, and `const caption: number = panelLabel()` is the single line the
 * gate refuses (TS 2322). The repair below edits exactly that line: it matches
 * the draft the refusal retained and the whole pending change is accepted.
 */
export const BUG006_LABELS_SOURCE =
  'export function panelLabel(): string {\n  return "Panel";\n}\n';
export const BUG006_BADGES_SOURCE =
  'export function badgeLabel(): string {\n  return "Badge";\n}\n';
const BUG006_FAULTY_LINE = "  const caption: number = panelLabel();";
const BUG006_REPAIRED_LINE = "  const caption: string = panelLabel();";
const bug006Page = (captionLine: string): string =>
  [
    'import { badgeLabel } from "../badges";',
    'import { panelLabel } from "../labels";',
    "",
    "export default function Home() {",
    captionLine,
    "  return <main>{caption}{badgeLabel()}</main>;",
    "}",
    "",
  ].join("\n");
export const BUG006_FAULTY_PAGE_SOURCE = bug006Page(BUG006_FAULTY_LINE);
/**
 * What acceptance installs: static imports keep the draft's source order,
 * so the accepted successor differs from the draft only by the
 * repaired line.
 */
export const BUG006_ACCEPTED_PAGE_SOURCE = [
  'import { badgeLabel } from "../badges";',
  'import { panelLabel } from "../labels";',
  "",
  "export default function Home() {",
  BUG006_REPAIRED_LINE,
  "  return <main>{caption}{badgeLabel()}</main>;",
  "}",
  "",
].join("\n");
export const BUG006_RENDERED_TEXT = "PanelBadge";
export const roots: string[] = [];
export const children: ChildProcess[] = [];
export const services: RunningNodeProjectService[] = [];
const compositionByRoot = new Map<string, ProjectAgentCompositionMaterial>();
const compositionBySession = new WeakMap<ProductSession, ProjectAgentCompositionMaterial>();

/** Each product-vertical test file registers this as its own `afterEach`. */
export async function cleanupProductVertical(): Promise<void> {
  await Promise.all(services.splice(0).map((service) => service.close().catch(() => undefined)));
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited.catch(() => undefined);
    }),
  );
  compositionByRoot.clear();
  await Promise.all(
    roots.splice(0).map(async (root) => {
      // Directories only: a fixture root's package files link shared read-only templates.
      await execFile("find", [
        root,
        "-type",
        "d",
        "!",
        "-perm",
        "-u=rwx",
        "-exec",
        "chmod",
        "u+rwx",
        "{}",
        ";",
      ]).catch(() => undefined);
      await execFile("rm", ["-rf", root]).catch(() => rm(root, { recursive: true, force: true }));
    }),
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function spawnEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1" };
  delete env.FORCE_COLOR;
  return env;
}

function processStderr(text: string): string {
  return text.replace(NODE_ENV_WARNING, "");
}

export async function waitUntil<T>(
  label: string,
  probe: () => Promise<T | undefined>,
  timeoutMs = 60_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
      if (typeof error === "object" && error !== null && "fatal" in error) throw error;
    }
    await delay(50);
  }
  throw new Error(`${label} timed out${last instanceof Error ? `: ${last.message}` : ""}`);
}

export async function scaffoldStarter(): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), "karst-project-agent-"));
  roots.push(parent);
  const target = join(parent, "hello-app");
  await materializeTemplate(
    target,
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
  return target;
}

/** The scaffolded configuration's `routing`, which a replaced configuration keeps. */
async function scaffoldRouting(root: string): Promise<{ readonly routing?: unknown }> {
  const { routing } = JSON.parse(await readFile(join(root, "karst.config.json"), "utf8")) as {
    readonly routing?: unknown;
  };
  return routing === undefined ? {} : { routing };
}

export async function scaffoldPatch(): Promise<string> {
  const root = await scaffoldStarter();
  const configuration = {
    ...PATCH_CONFIGURATION,
    ...(await scaffoldRouting(root)),
  };
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify(configuration, null, 2)}\n`,
    "utf8",
  );
  return root;
}

/**
 * `admission.confirmations` defaults to off. A journey
 * that proves the confirmation hold selects it explicitly.
 */
export async function withRemovalConfirmations(root: string): Promise<string> {
  const path = join(root, "karst.config.json");
  const configuration = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  await writeFile(
    path,
    `${JSON.stringify(
      {
        ...configuration,
        admission: {
          confirmations: { enabled: true, removals: true },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return root;
}

/** Select the Patch+Source Edit roster, whatever the scaffold wrote. */
export async function withAcceptedSourceSurface(root: string): Promise<string> {
  const path = join(root, "karst.config.json");
  const configuration = JSON.parse(await readFile(path, "utf8")) as {
    readonly agent?: Record<string, unknown>;
  };
  await writeFile(
    path,
    `${JSON.stringify(
      { ...configuration, agent: { ...configuration.agent, protocols: ["patch", "source-edit"] } },
      null,
      2,
    )}\n`,
    "utf8",
  );
  return root;
}

export async function scaffoldReplace(): Promise<string> {
  const root = await scaffoldStarter();
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({ ...SOURCE_EDIT_CONFIGURATION, ...(await scaffoldRouting(root)) }, null, 2)}\n`,
    "utf8",
  );
  return root;
}

interface RunningDev {
  readonly child: ChildProcess;
  readonly found: ValidatedProjectRoot;
  readonly browserUrl: string;
  stdout: string;
  stderr: string;
}

interface StartDevOptions {
  /** Merged over the dev child's environment, e.g. a scripted Pi provider's overlay. */
  readonly env?: NodeJS.ProcessEnv;
  /**
   * A built `karst/helm` module that replaces the fixture's stand-in, so the generated
   * Helm root renders the real panel.
   */
  readonly helmExport?: string;
  /** Default 90 seconds. */
  readonly readinessTimeoutMs?: number;
  /**
   * Helm's Pi response deadline. A source-tree Pi loads its TypeScript extension and
   * proxy through transpilers, so its first answer can outlast the product default under load.
   */
  readonly helmResponseTimeoutMs?: number;
  /** Override only the Pi extension loaded by this checkout-service test child. */
  readonly piExtensionPath?: string;
}

export async function startDev(
  root: string,
  port: number,
  options: StartDevOptions = {},
): Promise<RunningDev> {
  const commandsUrl = new URL("../../src/project/commands.ts", import.meta.url).href;
  const fixtureUrl = new URL(
    "../../../project-service/test/project-dependencies-fixture.ts",
    import.meta.url,
  ).href;
  const serviceUrl = new URL(
    "../../../project-service/src/node-project-service.ts",
    import.meta.url,
  ).href;
  const helmLaunchUrl = new URL(
    "../../../project-service/test/helpers/source-helm-launch.ts",
    import.meta.url,
  ).href;
  const program = [
    `import { runStartCli, nodeProjectCommandDependencies } from ${JSON.stringify(commandsUrl)};`,
    `import { startNodeProjectService } from ${JSON.stringify(serviceUrl)};`,
    `import { installTestDependencies, installTestReleasePackages, TEST_NODE_PROJECT_SERVICE_DEPENDENCIES, TEST_KARST_SOLID_PEER_EDGES } from ${JSON.stringify(fixtureUrl)};`,
    'import { copyFile } from "node:fs/promises";',
    'import { join } from "node:path";',
    `import { sourceTreeHelmLaunch } from ${JSON.stringify(helmLaunchUrl)};`,
    "const dependencies = nodeProjectCommandDependencies();",
    `process.exitCode = await runStartCli(${JSON.stringify(["--port", String(port)])}, {`,
    "  ...dependencies,",
    "  startProjectService: async (project, input) => {",
    "    await installTestReleasePackages(project.root);",
    ...(options.helmExport === undefined
      ? ["    const installed = await installTestDependencies(project.root);"]
      : [
          `    await copyFile(${JSON.stringify(options.helmExport)}, join(project.root, "node_modules/karst/dist/helm/index.js"));`,
          "    const installed = await installTestDependencies(project.root, TEST_KARST_SOLID_PEER_EDGES);",
        ]),
    "    return startNodeProjectService(project, input, {",
    "      ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,",
    "      projectDependencies: installed,",
    `      helmLaunch: { ...sourceTreeHelmLaunch(),${
      options.helmResponseTimeoutMs === undefined
        ? ""
        : ` responseTimeoutMs: ${String(options.helmResponseTimeoutMs)},`
    }${options.piExtensionPath === undefined ? "" : ` piExtensionPath: () => ${JSON.stringify(options.piExtensionPath)},`} },`,
    "    });",
    "  },",
    "});",
  ].join("\n");
  const child = spawn(
    process.execPath,
    [
      "--import",
      solidBuildGlobals,
      "--import",
      require.resolve("tsx"),
      "--input-type=module",
      "--eval",
      program,
    ],
    {
      cwd: root,
      env: { ...spawnEnv(), ...options.env, TSX_TSCONFIG_PATH: solidKernelTsconfig },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.push(child);
  const running: RunningDev = {
    child,
    found: await validateProjectRoot(root, nodeProjectRootFileSystem),
    browserUrl: `http://127.0.0.1:${port}/`,
    stdout: "",
    stderr: "",
  };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    running.stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    running.stderr += chunk;
  });
  try {
    await waitUntil(
      "karst start control readiness",
      async () => {
        if (child.exitCode !== null || child.signalCode !== null) {
          throw Object.assign(
            new Error(
              `start exited before readiness: code=${String(child.exitCode)} signal=${String(child.signalCode)} stderr=${processStderr(running.stderr)}`,
            ),
            { fatal: true },
          );
        }
        if (!running.stdout.includes("service: running")) return undefined;
        const inspected = await inspectControlServer(running.found, nodeDuplexChannel);
        if (inspected.service !== "running") return undefined;
        if (inspected.status.session.kind !== "accepted") return undefined;
        if (
          inspected.status.promotion.kind === "served" &&
          inspected.status.promotion.availability === "active" &&
          inspected.status.application.kind === "active"
        ) {
          return inspected.status;
        }
        throw Object.assign(
          new Error(
            `bootstrap not yet served: ${JSON.stringify({
              application: inspected.status.application,
              promotion: inspected.status.promotion,
              diagnostics: inspected.status.diagnostics,
            })}`,
          ),
          { retryable: true },
        );
      },
      options.readinessTimeoutMs ?? 90_000,
    );
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nstdout=${running.stdout}\nstderr=${processStderr(running.stderr)}`,
    );
  }
  return running;
}

export async function stopDev(running: RunningDev): Promise<void> {
  if (running.child.exitCode !== null || running.child.signalCode !== null) return;
  expect(running.child.kill("SIGTERM")).toBe(true);
  const [code, signal] = await once(running.child, "exit");
  expect({ code, signal }).toEqual({ code: 0, signal: null });
  const index = children.indexOf(running.child);
  if (index >= 0) children.splice(index, 1);
}

export async function startProjectService(
  root: string,
  port: number,
  dependencies: Parameters<typeof startNodeProjectService>[2] = {},
): Promise<RunningNodeProjectService> {
  const found = await validateProjectRoot(root, nodeProjectRootFileSystem);
  await installTestReleasePackages(root);
  const installed = await installTestDependencies(root);
  // A Worker's input is data: it reads the installed dependencies itself and resolves no material.
  const worker = (dependencies.boundaryMode ?? process.env.KARST_BOUNDARY_MODE) === "worker";
  const service = await startNodeProjectService(
    found,
    { browserPort: port },
    {
      ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
      ...(worker ? {} : { projectDependencies: installed }),
      ...dependencies,
      ...(!worker &&
      dependencies.agentCompositionMaterialResolver === undefined &&
      dependencies.configurationDriftMaterialResolver === undefined
        ? {
            agentCompositionMaterialResolver: Object.assign(
              (input: Parameters<typeof createProjectAgentCompositionMaterial>[0]) => {
                const material = createProjectAgentCompositionMaterial(input);
                compositionByRoot.set(root, material);
                return material;
              },
              {
                registries: {
                  protocols: PRODUCTION_AGENT_PROTOCOL_REGISTRY,
                  instructionSets: PRODUCTION_INSTRUCTION_SET_REGISTRY,
                },
              },
            ),
          }
        : {}),
    },
  );
  services.push(service);
  await waitUntil(
    "in-process project service control readiness",
    async () => {
      const status = await inspect(service.project);
      if (status.session.kind !== "accepted") return undefined;
      if (
        status.promotion.kind === "served" &&
        status.promotion.availability === "active" &&
        status.application.kind === "active"
      ) {
        return status;
      }
      throw Object.assign(
        new Error(
          `bootstrap not yet served: ${JSON.stringify({
            application: status.application,
            promotion: status.promotion,
            diagnostics: status.diagnostics,
          })}`,
        ),
        { retryable: true },
      );
    },
    90_000,
  );
  return service;
}

export async function closeService(service: RunningNodeProjectService): Promise<void> {
  await waitUntil(
    "agent attachment disconnect",
    async () => ((await inspect(service.project)).agent.kind === "none" ? true : undefined),
    10_000,
  );
  await service.close();
  const index = services.indexOf(service);
  if (index >= 0) services.splice(index, 1);
}

export async function inspect(found: ValidatedProjectRoot): Promise<ProjectControlStatus> {
  const result = await inspectControlServer(found, nodeDuplexChannel);
  if (result.service !== "running") throw new Error("project service is stopped");
  return result.status;
}

/**
 * The `karst agent` exit: socket loss leaves a credential-bearing retired grant, and only this
 * exact detach releases it. An already released grant or stopped service is the settled outcome.
 */
function terminalDetach(
  found: ValidatedProjectRoot,
  grant: { readonly attachmentId: string; readonly credential: string },
  closeTransport: () => Promise<void>,
): () => Promise<void> {
  let closing: Promise<void> | undefined;
  return () =>
    (closing ??= (async () => {
      await closeTransport();
      try {
        await detachAgentControl(found, nodeDuplexChannel, grant);
      } catch (error) {
        if (
          isProjectBoundaryDiagnosticError(error) &&
          error.code === "KST_PROJECT_SERVICE_NOT_RUNNING"
        )
          return;
        if (
          error instanceof ProjectDiagnosticError &&
          error.code === "KST_AGENT_ATTACHMENT_REFUSED"
        )
          return;
        throw error;
      }
    })());
}

const receiveStates = new WeakMap<
  Socket,
  {
    readonly decoder: ProjectMcpFrameDecoder;
    readonly frames: ProjectMcpSocketEnvelopeV1[];
    readonly waiters: Array<{
      readonly id: string | number;
      readonly resolve: (frame: ProjectMcpSocketEnvelopeV1) => void;
    }>;
  }
>();

export function sendMcp(socket: Socket, message: JSONRPCMessage): void {
  socket.write(encodeProjectMcpSocketFrame({ revision: 1, kind: "jsonrpc", message }));
}

function isResponseFor(frame: ProjectMcpSocketEnvelopeV1, id: string | number): boolean {
  return "id" in frame.message && frame.message.id === id;
}

export async function receiveMcp(
  socket: Socket,
  id: string | number,
): Promise<ProjectMcpSocketEnvelopeV1> {
  let state = receiveStates.get(socket);
  if (state === undefined) {
    state = { decoder: new ProjectMcpFrameDecoder(), frames: [], waiters: [] };
    receiveStates.set(socket, state);
    socket.on("data", (chunk) => {
      for (const frame of state!.decoder.push(chunk)) {
        const index = state!.waiters.findIndex((waiter) => isResponseFor(frame, waiter.id));
        if (index < 0) state!.frames.push(frame);
        else state!.waiters.splice(index, 1)[0]!.resolve(frame);
      }
    });
  }
  const frameIndex = state.frames.findIndex((frame) => isResponseFor(frame, id));
  if (frameIndex >= 0) return state.frames.splice(frameIndex, 1)[0]!;
  return new Promise((accept, reject) => {
    let settled = false;
    const onFrame = (next: ProjectMcpSocketEnvelopeV1): void => {
      if (settled) return;
      settled = true;
      accept(next);
    };
    const waiter = { id, resolve: onFrame };
    state!.waiters.push(waiter);
    socket.once("close", () => {
      if (settled) return;
      settled = true;
      const index = state!.waiters.indexOf(waiter);
      if (index >= 0) state!.waiters.splice(index, 1);
      reject(new Error("socket closed before a frame arrived"));
    });
  });
}

async function initializeMcp(socket: Socket): Promise<void> {
  const pending = receiveMcp(socket, 1);
  sendMcp(socket, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "project-agent-product-vertical", version: "0.0.0" },
    },
  });
  await pending;
  sendMcp(socket, { jsonrpc: "2.0", method: "notifications/initialized" });
}

function mcpPayload(message: JSONRPCMessage): Record<string, unknown> {
  if ("error" in message && message.error !== undefined) {
    throw new Error(`MCP error ${JSON.stringify(message.error)}`);
  }
  if (!("result" in message) || message.result === undefined) {
    throw new Error(`MCP missing result ${JSON.stringify(message)}`);
  }
  // A domain result is whole in structuredContent (the model's text omits its envelope); a host
  // fault is one JSON text block.
  const result = message.result as {
    structuredContent?: Record<string, unknown>;
    content?: { text?: string }[];
  };
  if (result.structuredContent !== undefined) return result.structuredContent;
  const content = result.content?.[0]?.text;
  if (typeof content !== "string") throw new Error("MCP tool result has no text payload");
  try {
    return JSON.parse(content) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`MCP tool result is not JSON: ${content}`, { cause: error });
  }
}

/**
 * A revision-3 request names its conversation in trusted private metadata, beside the
 * invocation id and outside every model-visible surface. This socket client is
 * not Pi, so it declares itself `other`.
 */
export interface ConversationDeclaration {
  readonly client: "pi" | "stdio-proxy" | "other";
  readonly key?: string;
}

export function attachmentMetadata(
  conversation: ConversationDeclaration | undefined,
): Record<string, unknown> {
  if (conversation === undefined) return {};
  return {
    "io.karst/attachment": {
      revision: 1,
      client: conversation.client,
      ...(conversation.key === undefined ? {} : { key: conversation.key }),
    },
  };
}

export async function callTool(
  socket: Socket,
  id: number,
  name: string,
  args: Record<string, unknown>,
  invocationId = id,
  conversation?: ConversationDeclaration,
): Promise<Record<string, unknown>> {
  const pending = receiveMcp(socket, id);
  sendMcp(socket, {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: {
      name,
      arguments: args,
      _meta: {
        "io.karst/invocation": {
          revision: 1,
          id: `ati1_b3:${invocationId.toString(16).padStart(32, "0")}`,
        },
        ...attachmentMetadata(conversation),
      },
    },
  });
  return mcpPayload((await pending).message);
}

export async function listMcpTools(socket: Socket): Promise<readonly string[]> {
  const pending = receiveMcp(socket, "project-agent-product-roster");
  sendMcp(socket, {
    jsonrpc: "2.0",
    id: "project-agent-product-roster",
    method: "tools/list",
    params: {},
  });
  const message = (await pending).message;
  if ("error" in message && message.error !== undefined) {
    throw new Error(`MCP error ${JSON.stringify(message.error)}`);
  }
  if (!("result" in message) || message.result === undefined) {
    throw new Error(`MCP missing tools/list result ${JSON.stringify(message)}`);
  }
  const tools = (message.result as { readonly tools?: readonly unknown[] }).tools;
  if (
    !Array.isArray(tools) ||
    tools.some(
      (tool) =>
        typeof tool !== "object" ||
        tool === null ||
        !("name" in tool) ||
        typeof tool.name !== "string",
    )
  ) {
    throw new Error(`MCP tools/list result is malformed ${JSON.stringify(message.result)}`);
  }
  return Object.freeze(tools.map((tool) => (tool as { readonly name: string }).name));
}

function readHandshakeReply(
  socket: Socket,
): Promise<ReturnType<typeof decodeProjectAgentHandshakeReply>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("agent handshake timed out"));
    }, 10_000);
    const onData = (chunk: Buffer): void => {
      chunks.push(chunk);
      const combined = Buffer.concat(chunks);
      const newline = combined.indexOf(0x0a);
      if (newline < 0 || settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("data", onData);
      try {
        resolve(decodeProjectAgentHandshakeReply(combined.subarray(0, newline + 1)));
      } catch (error) {
        reject(error);
      }
    };
    socket.on("data", onData);
    socket.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

export interface ProductSession {
  readonly snapshot: ProjectSnapshotV3;
  readonly protocolIds: readonly string[];
  readonly instructionSet: readonly string[];
  readonly manifestTools: readonly string[];
  readonly manifestDigest: string;
  readonly prompt: string;
  readonly promptDigest: string;
  readonly promptSections: readonly { readonly id: string; readonly byteLength: number }[];
  readonly liveTools: readonly string[];
  readonly socket: Socket;
  call(id: number, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The same call, naming a conversation other than this session's default. */
  callAs(
    conversation: ConversationDeclaration | undefined,
    id: number,
    name: string,
    args: Record<string, unknown>,
    invocationId?: number,
  ): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

export async function attachProduct(
  found: ValidatedProjectRoot,
  conversation?: ConversationDeclaration,
): Promise<ProductSession> {
  const attached = await attachAgentControl(found, nodeDuplexChannel);
  const grant = verifyAttachedAgentGrant(attached.attachment);
  const socket = createConnection(join(found.socketsDirectory, "agent.sock"));
  socket.setNoDelay(true);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  socket.write(encodeProjectAgentHandshake(grant.credential));
  const reply = await readHandshakeReply(socket);
  if (!reply.ok) throw new Error(`agent handshake refused: ${JSON.stringify(reply)}`);
  await initializeMcp(socket);
  const liveTools = await listMcpTools(socket);
  const session: ProductSession = Object.freeze({
    snapshot: grant.snapshot,
    protocolIds: grant.protocolIds,
    instructionSet: grant.instructionSet,
    manifestTools: Object.freeze(grant.manifest.tools.map((tool) => tool.name)),
    manifestDigest: grant.manifestDigest,
    prompt: grant.prompt,
    promptDigest: grant.promptDigest,
    promptSections: grant.promptSections,
    liveTools,
    socket,
    async call(id: number, name: string, args: Record<string, unknown>) {
      return callTool(socket, id, name, args, id, conversation);
    },
    async callAs(
      other: ConversationDeclaration | undefined,
      id: number,
      name: string,
      args: Record<string, unknown>,
      invocationId = id,
    ) {
      return callTool(socket, id, name, args, invocationId, other);
    },
    close: terminalDetach(found, grant, async () => {
      socket.destroy();
    }),
  });
  const material = compositionByRoot.get(found.root);
  if (material !== undefined) compositionBySession.set(session, material);
  return session;
}

/**
 * The Claude harness's transport, without the Claude client: the real stdio
 * proxy in proxy-owned mode against the real agent socket, keyed by the file
 * its `SessionStart` hook publishes. `startSession` is that hook firing.
 */
export async function attachClaudeProduct(found: ValidatedProjectRoot) {
  const attached = await attachAgentControl(found, nodeDuplexChannel);
  const grant = verifyAttachedAgentGrant(attached.attachment);
  const directory = await mkdtemp(join(tmpdir(), "karst-claude-product-"));
  const keyPath = join(directory, "claude-session-key");
  const configPath = join(directory, "mcp-client.json");
  await writeFile(
    configPath,
    encodeAgentMcpClientConfigV1({
      socketPath: join(found.socketsDirectory, "agent.sock"),
      credential: grant.credential,
      invocationOwner: "proxy-owned",
      sessionKeyPath: keyPath,
    }),
    { mode: 0o600 },
  );
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const running = runAgentMcpProxy({ configPath, stdin, stdout });
  const waiters = new Map<string | number, (message: JSONRPCMessage) => void>();
  let buffered = "";
  stdout.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    for (let newline = buffered.indexOf("\n"); newline >= 0; newline = buffered.indexOf("\n")) {
      const message = JSON.parse(buffered.slice(0, newline)) as JSONRPCMessage;
      buffered = buffered.slice(newline + 1);
      if ("id" in message && message.id !== undefined && !("method" in message)) {
        waiters.get(message.id)?.(message);
      }
    }
  });
  const request = (id: string | number, method: string, params: Record<string, unknown>) =>
    new Promise<JSONRPCMessage>((accept, reject) => {
      waiters.set(id, accept);
      running.catch(reject);
      stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  await request("initialize", "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "project-agent-product-vertical-claude", version: "0.0.0" },
  });
  stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  return Object.freeze({
    async startSession(sessionId: string, source: "startup" | "clear" | "resume") {
      await recordAgentSessionKey({
        keyPath,
        stdin: Readable.from([
          JSON.stringify({
            session_id: sessionId,
            hook_event_name: "SessionStart",
            source,
          }),
        ]),
      });
    },
    // Claude sends no Karst metadata: the proxy mints the invocation id and
    // declares the conversation.
    async call(id: number, name: string, args: Record<string, unknown>) {
      return mcpPayload(await request(id, "tools/call", { name, arguments: args }));
    },
    close: terminalDetach(found, grant, async () => {
      stdin.end();
      await running.catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }),
  });
}

export function selectedPromptSections(
  session: Pick<ProductSession, "prompt" | "promptSections">,
  selectedIds: readonly string[],
): string {
  const promptBytes = Buffer.from(session.prompt, "utf8");
  const byId = new Map<string, string>();
  let offset = 0;
  for (const [index, section] of session.promptSections.entries()) {
    const end = offset + section.byteLength;
    const encoded = promptBytes.subarray(offset, end);
    if (encoded.byteLength !== section.byteLength) {
      throw new Error(`prompt section ${section.id} exceeds the compiled prompt bytes`);
    }
    if (index > 0 && (encoded[0] !== 0x0a || encoded[1] !== 0x0a)) {
      throw new Error(`prompt section ${section.id} is missing its compiled separator`);
    }
    byId.set(section.id, encoded.subarray(index === 0 ? 0 : 2).toString("utf8"));
    offset = end;
  }
  if (offset !== promptBytes.byteLength)
    throw new Error("prompt sections do not consume the compiled prompt");
  return selectedIds
    .map((id) => {
      const section = byId.get(id);
      if (section === undefined) throw new Error(`compiled prompt section ${id} is missing`);
      return section;
    })
    .join("\n\n");
}

/** Compare downstream delivery to the actual startup compiler material, without another prose copy. */
export function expectedSourcePromptSections(
  session: ProductSession,
  selectedIds: readonly string[],
): string {
  const material = compositionBySession.get(session);
  if (material === undefined)
    throw new Error("This attached fixture has no retained startup compiler material");
  const compiled = compileAgentPrompt(material.composedPrompt, {
    snapshot: session.snapshot,
    deployment: material.servingProjection,
  });
  return selectedPromptSections(
    { prompt: compiled.prompt, promptSections: compiled.sections },
    selectedIds,
  );
}

export interface PiProductSession {
  readonly snapshot: ProjectSnapshotV3;
  readonly protocolIds: readonly string[];
  readonly manifestTools: readonly string[];
  readonly liveTools: readonly string[];
  hasSourceMutationRenderers(toolName: string): boolean;
  /** `/new`, `/resume` and a fork each fire `session_start` with a new id. */
  startSession(sessionId: string | undefined, reason?: "new" | "resume" | "fork"): Promise<void>;
  /** Pi settles a turn's retained exact source invocation on `agent_end`. */
  endTurn(): Promise<void>;
  call(id: number, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  close(): Promise<void>;
}

/** Exactly what installed Pi 0.85.1 passes handlers as their second argument. */
function piHandlerContext(sessionId: string | undefined): unknown {
  return { sessionManager: { getSessionId: () => sessionId } };
}

export async function attachPiProduct(
  found: ValidatedProjectRoot,
  sessionId?: string,
  proxyEntryPath?: string,
): Promise<PiProductSession> {
  const attached = await attachAgentControl(found, nodeDuplexChannel);
  const grant = verifyAttachedAgentGrant(attached.attachment);
  const descriptorPath = join(found.karstDirectory, "t7-pi-mcp-client.json");
  await writeFile(
    descriptorPath,
    encodeAgentMcpClientConfigV1({
      socketPath: join(found.socketsDirectory, "agent.sock"),
      credential: grant.credential,
      invocationOwner: "forwarded",
    }),
    { encoding: "utf8", mode: 0o600 },
  );
  const registered = new Map<string, PiRegisteredTool>();
  const handlers = new Map<string, (event?: unknown, context?: unknown) => unknown>();
  let active: readonly string[] = [];
  const proxyMain =
    proxyEntryPath ??
    fileURLToPath(new URL("../../src/project/agent-mcp-proxy-main.ts", import.meta.url));
  createAgentPiMcpExtension({
    ownerEpoch: "11111111111111111111111111111111",
    async loadConfig() {
      return {
        schema: AGENT_PI_MCP_BRIDGE_SCHEMA,
        server: {
          command: process.execPath,
          args: [
            ...(proxyEntryPath === undefined ? ["--import", require.resolve("tsx")] : []),
            proxyMain,
            descriptorPath,
          ],
          env: Object.fromEntries(
            Object.entries(spawnEnv()).filter(
              (entry): entry is [string, string] => entry[1] !== undefined,
            ),
          ),
        },
        expectedTools: grant.manifest.tools,
      };
    },
  })({
    // This adapter exercises MCP tools; interactive Pi commands are not invoked.
    registerCommand() {},
    registerTool(tool: PiRegisteredTool) {
      registered.set(tool.name, tool);
    },
    setActiveTools(names: readonly string[]) {
      active = Object.freeze([...names]);
    },
    registerMessageRenderer() {},
    on(event: string, handler: (event?: unknown, context?: unknown) => unknown) {
      handlers.set(event, handler);
    },
  } as unknown as PiExtensionApi);
  const start = handlers.get("session_start");
  if (start === undefined) throw new Error("Pi bridge did not register session_start");
  const enterSession = async (
    id: string | undefined,
    reason: "new" | "resume" | "fork",
  ): Promise<void> => {
    await start({ type: "session_start", reason }, piHandlerContext(id));
  };
  await enterSession(sessionId, "new");
  return Object.freeze({
    snapshot: grant.snapshot,
    protocolIds: grant.protocolIds,
    manifestTools: Object.freeze(grant.manifest.tools.map((tool) => tool.name)),
    liveTools: active,
    hasSourceMutationRenderers(toolName: string) {
      const tool = registered.get(toolName);
      return tool?.renderCall !== undefined && tool.renderResult !== undefined;
    },
    async startSession(id: string | undefined, reason: "new" | "resume" | "fork" = "new") {
      await enterSession(id, reason);
    },
    async endTurn() {
      const agentEnd = handlers.get("agent_end");
      if (agentEnd === undefined) throw new Error("Pi bridge did not register agent_end");
      await agentEnd({ type: "agent_end", messages: [] });
    },
    async call(id: number, name: string, args: Record<string, unknown>) {
      const tool = registered.get(name);
      if (tool === undefined) throw new Error(`Pi bridge did not register ${name}`);
      const result = await tool.execute(`t7-${id}`, args, new AbortController().signal);
      const content = result.content[0];
      if (content?.type !== "text" || typeof content.text !== "string") {
        throw new Error(`Pi bridge ${name} result has no text payload`);
      }
      // The structured result is whole; the model's text omits its envelope.
      const structured = (
        result.details as { result?: { structuredContent?: unknown } } | undefined
      )?.result?.structuredContent;
      return (structured ?? JSON.parse(content.text)) as Record<string, unknown>;
    },
    close: terminalDetach(found, grant, async () => {
      const shutdown = handlers.get("session_shutdown");
      if (shutdown !== undefined) await shutdown();
    }),
  });
}

export function updateFilePatch(path: string, before: string, after: string): string {
  return [
    "*** Begin Patch",
    `*** Update File: ${path}`,
    "@@",
    ...before
      .split("\n")
      .slice(0, -1)
      .map((line) => `-${line}`),
    ...after
      .split("\n")
      .slice(0, -1)
      .map((line) => `+${line}`),
    "*** End Patch",
  ].join("\n");
}

/** The one-line repair a model writes after reading back its own refused work. */
function replaceLinePatch(path: string, before: string, after: string): string {
  return [
    "*** Begin Patch",
    `*** Update File: ${path}`,
    "@@",
    `-${before}`,
    `+${after}`,
    "*** End Patch",
  ].join("\n");
}

function addFileHunk(path: string, content: string): readonly string[] {
  return [
    `*** Add File: ${path}`,
    ...content
      .trimEnd()
      .split("\n")
      .map((line) => `+${line}`),
  ];
}

/** BUG-006's three-file candidate: two new modules plus the faulty home page. */
export const BUG006_CANDIDATE_PATCH = [
  "*** Begin Patch",
  ...addFileHunk("src/badges.ts", BUG006_BADGES_SOURCE),
  ...addFileHunk("src/labels.ts", BUG006_LABELS_SOURCE),
  `*** Update File: ${HOME_PAGE_PATH}`,
  "@@",
  ...STARTER_PAGE_SOURCE.trimEnd()
    .split("\n")
    .map((line) => `-${line}`),
  ...BUG006_FAULTY_PAGE_SOURCE.trimEnd()
    .split("\n")
    .map((line) => `+${line}`),
  "*** End Patch",
].join("\n");

export const BUG006_ONE_LINE_REPAIR = replaceLinePatch(
  HOME_PAGE_PATH,
  BUG006_FAULTY_LINE,
  BUG006_REPAIRED_LINE,
);

export async function confirmationPatch(root: string): Promise<string> {
  await writeFile(
    join(root, "src/Old.tsx"),
    "export function Old() {\n  return <aside>Old</aside>;\n}\n",
    "utf8",
  );
  return [
    "*** Begin Patch",
    "*** Add File: src/Added.tsx",
    "+export function Added() {",
    "+  return <aside>Added</aside>;",
    "+}",
    `*** Update File: ${HOME_PAGE_PATH}`,
    "@@",
    ...STARTER_PAGE_SOURCE.trimEnd()
      .split("\n")
      .map((line) => `-${line}`),
    ...["export default function Home() {", "  return <main>Atomic</main>;", "}"].map(
      (line) => `+${line}`,
    ),
    "*** Delete File: src/Old.tsx",
    "*** End Patch",
  ].join("\n");
}

/** Exact observed or saved source owner basis; no head is inferred from runtime status. */
export function sourceBasis(
  result: Record<string, unknown>,
  target: SourceTargetV1,
): SourceTargetBasisV1 {
  return ownSourceTargetBasisV1(result.basis, target);
}

export async function servedSource(
  found: ValidatedProjectRoot,
  result: Record<string, unknown>,
  expectedSeq: number,
): Promise<void> {
  expect(result, JSON.stringify(result)).toMatchObject({
    revision: 1,
    target: { kind: "project" },
    status: "saved",
    basis: { kind: "project", snapshot: { head: { seq: expectedSeq } } },
    draft: { dirty: false },
    diagnostics: [],
  });
  expect(result.savedBasis).toEqual(result.basis);
  assertServedAuthority(
    await waitForStatus(found, "saved standard source delivery", (status) =>
      hasServedAuthority(status, expectedSeq),
    ),
    expectedSeq,
  );
}

export async function browserObservation(
  browserUrl: string,
  expectedText: string,
): Promise<{
  readonly text: string;
  readonly color: string;
}> {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-sandbox"],
  });
  try {
    const page = await browser.newPage();
    await page.goto(browserUrl);
    await page.waitForFunction((text) => {
      const contains = (root: Document | ShadowRoot): boolean => {
        for (const element of root.querySelectorAll("*")) {
          if (element.textContent?.includes(text)) return true;
          if (element.shadowRoot !== null && contains(element.shadowRoot)) return true;
        }
        return false;
      };
      return contains(document);
    }, expectedText);
    return await page.evaluate((text) => {
      const visit = (root: Document | ShadowRoot): Element | undefined => {
        for (const element of root.querySelectorAll("*")) {
          if (element.shadowRoot !== null) {
            const nested = visit(element.shadowRoot);
            if (nested !== undefined) return nested;
          }
          if (element.childElementCount === 0 && element.textContent?.trim() === text)
            return element;
        }
        return undefined;
      };
      const target = visit(document);
      if (target === undefined) throw new Error(`browser did not render ${text}`);
      return { text: target.textContent ?? "", color: getComputedStyle(target).color };
    }, expectedText);
  } finally {
    await browser.close();
  }
}

/** The project's home page source. */
export async function readHomePage(root: string): Promise<string> {
  return readFile(join(root, HOME_PAGE_PATH), "utf8");
}

export async function liveApplicationPids(root: string): Promise<number[]> {
  const runtime = join(root, ".karst/runtime/application");
  let entries: string[];
  try {
    entries = await readdir(runtime);
  } catch {
    return [];
  }
  const pids: number[] = [];
  for (const name of entries) {
    try {
      const raw = JSON.parse(await readFile(join(runtime, name, "process.json"), "utf8")) as {
        processId?: unknown;
      };
      if (typeof raw.processId !== "number" || raw.processId < 1) continue;
      try {
        process.kill(raw.processId, 0);
        pids.push(raw.processId);
      } catch {
        /* not live */
      }
    } catch {
      /* missing identity */
    }
  }
  return pids;
}

export async function fetchPromoted(browserUrl: string): Promise<{
  readonly versionId: string;
  readonly publicationRef: string;
  readonly js: string;
  readonly css: string;
}> {
  const htmlResponse = await fetch(browserUrl);
  expect(htmlResponse.status).toBe(200);
  const html = await htmlResponse.text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new Error("project browser bootstrap payload is missing");
  const bootstrap = JSON.parse(payload) as {
    readonly browserClientId: string;
    readonly paths: { readonly snapshot: string };
  };
  const snapshotResponse = await fetch(new URL(bootstrap.paths.snapshot, browserUrl), {
    headers: { [CLIENT_HEADER]: bootstrap.browserClientId },
  });
  if (snapshotResponse.status !== 200) {
    throw new Error(
      `snapshot ${String(snapshotResponse.status)} ${await snapshotResponse.text()} html=${html.slice(0, 500)}`,
    );
  }
  const snapshot = (await snapshotResponse.json()) as {
    readonly release: {
      readonly versionId: string;
      readonly publicationRef: string;
      readonly projectId: string;
      readonly revision: { readonly path: string; readonly digest: string };
      readonly stylesheet: { readonly path: string; readonly digest: string };
    };
  };
  const release = snapshot.release;
  const revisionResponse = await fetch(new URL(release.revision.path, browserUrl), {
    headers: {
      "x-karst-project-id": release.projectId,
      "x-karst-project-version": release.versionId,
      "x-karst-project-publication": release.publicationRef,
      "x-karst-project-revision": release.revision.digest,
      "x-karst-project-stylesheet": release.stylesheet.digest,
    },
  });
  expect(revisionResponse.status).toBe(200);
  const revision = (await revisionResponse.json()) as { readonly cold: { readonly url: string } };
  const jsResponse = await fetch(new URL(revision.cold.url, browserUrl));
  expect(jsResponse.status).toBe(200);
  const stylesheetResponse = await fetch(new URL(release.stylesheet.path, browserUrl), {
    headers: {
      "x-karst-project-id": release.projectId,
      "x-karst-project-version": release.versionId,
      "x-karst-project-publication": release.publicationRef,
      "x-karst-project-revision": release.revision.digest,
      "x-karst-project-stylesheet": release.stylesheet.digest,
    },
  });
  expect(stylesheetResponse.status).toBe(200);
  return {
    versionId: release.versionId,
    publicationRef: release.publicationRef,
    js: await jsResponse.text(),
    css: await stylesheetResponse.text(),
  };
}

export async function observeRenderedMainStyle(browserUrl: string): Promise<{
  readonly color: string;
  readonly rootIsDocument: boolean;
  readonly projectShadow: boolean;
  readonly hostConnected: boolean;
}> {
  const program = `
const playwright = await import(${JSON.stringify(playwrightModuleUrl)});
const chromium = playwright.chromium ?? playwright.default?.chromium;
if (chromium === undefined) throw new Error("Playwright did not expose chromium");
const browser = await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  await page.goto(${JSON.stringify(browserUrl)}, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const main = document.querySelector("main");
    return main instanceof HTMLElement && getComputedStyle(main).color === "rgb(255, 0, 0)";
  }, undefined, { timeout: 30_000 });
  const observed = await page.evaluate(() => {
    const main = document.querySelector("main");
    if (!(main instanceof HTMLElement)) throw new Error("rendered project main was not found");
    return {
      color: getComputedStyle(main).color,
      rootIsDocument: main.getRootNode() === document,
      projectShadow: [...document.querySelectorAll("*")].some((element) => element.shadowRoot !== null),
      hostConnected: main.isConnected,
    };
  });
  process.stdout.write(JSON.stringify(observed));
} finally {
  await browser.close();
}
`;
  const { stdout } = await execFile(process.execPath, ["--input-type=module", "--eval", program], {
    cwd: new URL("../../../browser-shell", import.meta.url),
    timeout: 45_000,
  });
  return JSON.parse(stdout) as {
    readonly color: string;
    readonly rootIsDocument: boolean;
    readonly projectShadow: boolean;
    readonly hostConnected: boolean;
  };
}

export type AcceptedHead = Extract<
  ProjectControlStatus["session"],
  { readonly kind: "accepted" }
>["head"];

export function acceptedHeadOf(status: ProjectControlStatus): AcceptedHead {
  if (status.session.kind !== "accepted") {
    throw new Error(`status has no accepted session head: ${JSON.stringify(status.session)}`);
  }
  return status.session.head;
}

function sameAcceptedHead(left: AcceptedHead, right: AcceptedHead): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.walEpoch === right.walEpoch &&
    left.seq === right.seq &&
    left.projectId === right.projectId
  );
}

export function hasServedAuthority(status: ProjectControlStatus, expectedSeq: number): boolean {
  if (
    status.session.kind !== "accepted" ||
    status.session.head.seq !== expectedSeq ||
    status.sourceSynchronization.kind !== "synchronized" ||
    status.acknowledgement.kind !== "present" ||
    status.delivery.kind !== "served" ||
    status.application.kind !== "active" ||
    status.promotion.kind !== "served" ||
    status.promotion.availability !== "active" ||
    status.correspondence !== "synchronized"
  ) {
    return false;
  }
  const head = status.session.head;
  const acknowledgement = status.acknowledgement.acknowledgement;
  return (
    sameAcceptedHead(status.sourceSynchronization.acceptedHead, head) &&
    sameAcceptedHead(acknowledgement.head, head) &&
    sameAcceptedHead(status.delivery.acceptedHead, head) &&
    sameAcceptedHead(status.application.acceptedHead, head) &&
    sameAcceptedHead(status.promotion.acceptedHead, head) &&
    status.application.publicationRef === status.promotion.publicationRef &&
    status.application.versionId === status.promotion.versionId
  );
}

export function assertServedAuthority(status: ProjectControlStatus, expectedSeq: number): void {
  expect(hasServedAuthority(status, expectedSeq)).toBe(true);
  if (
    status.session.kind !== "accepted" ||
    status.sourceSynchronization.kind !== "synchronized" ||
    status.acknowledgement.kind !== "present" ||
    status.delivery.kind !== "served" ||
    status.application.kind !== "active" ||
    status.promotion.kind !== "served"
  ) {
    throw new Error(
      `status was not served at seq ${String(expectedSeq)}: ${JSON.stringify(status)}`,
    );
  }
  expect(status.session.head.seq).toBe(expectedSeq);
  expect(status.sourceSynchronization.acceptedHead).toEqual(status.session.head);
  expect(status.acknowledgement.acknowledgement.head).toEqual(status.session.head);
  expect(status.delivery.acceptedHead).toEqual(status.session.head);
  expect(status.application.acceptedHead).toEqual(status.session.head);
  expect(status.promotion.acceptedHead).toEqual(status.session.head);
  expect(status.application.publicationRef).toBe(status.promotion.publicationRef);
  expect(status.application.versionId).toBe(status.promotion.versionId);
}

export function hasServedHead(status: ProjectControlStatus, expectedSeq: number): boolean {
  if (
    !hasServedAuthority(status, expectedSeq) ||
    status.saved.kind !== "captured" ||
    status.sourceSynchronization.kind !== "synchronized" ||
    status.acknowledgement.kind !== "present" ||
    status.bindingMode !== "filesystem-writer" ||
    status.bindingPhase !== "synced"
  ) {
    return false;
  }
  const savedRevision = status.saved.revision;
  const acknowledgement = status.acknowledgement.acknowledgement;
  // Saved generations are scoped by bindingIncarnation, which acknowledgement
  // does not expose. Across restart, attachment+content is the comparable saved
  // identity; source synchronization must retain the acknowledgement generation.
  return (
    acknowledgement.attachmentId === savedRevision.attachmentId &&
    acknowledgement.contentId === savedRevision.contentId &&
    status.sourceSynchronization.generation === acknowledgement.generation &&
    status.sourceSynchronization.contentId === acknowledgement.contentId
  );
}

export function assertServedHead(status: ProjectControlStatus, expectedSeq: number): void {
  assertServedAuthority(status, expectedSeq);
  expect(hasServedHead(status, expectedSeq)).toBe(true);
  if (
    status.saved.kind !== "captured" ||
    status.sourceSynchronization.kind !== "synchronized" ||
    status.acknowledgement.kind !== "present"
  ) {
    throw new Error(
      `status was not synchronized at seq ${String(expectedSeq)}: ${JSON.stringify(status)}`,
    );
  }
  expect(status.acknowledgement.acknowledgement).toMatchObject({
    attachmentId: status.saved.revision.attachmentId,
    contentId: status.saved.revision.contentId,
  });
  expect(status.sourceSynchronization).toMatchObject({
    generation: status.acknowledgement.acknowledgement.generation,
    contentId: status.acknowledgement.acknowledgement.contentId,
  });
}

export async function assertBrowserAuthority(
  browserUrl: string,
  status: ProjectControlStatus,
): Promise<Awaited<ReturnType<typeof fetchPromoted>>> {
  if (status.application.kind !== "active" || status.promotion.kind !== "served") {
    throw new Error(
      `status has no browser authority: ${JSON.stringify({
        application: status.application,
        promotion: status.promotion,
      })}`,
    );
  }
  const promoted = await fetchPromoted(browserUrl);
  expect(promoted.versionId).toBe(status.application.versionId);
  expect(promoted.publicationRef).toBe(status.application.publicationRef);
  expect(promoted.versionId).toBe(status.promotion.versionId);
  expect(promoted.publicationRef).toBe(status.promotion.publicationRef);
  return promoted;
}

export async function waitForStatus(
  found: ValidatedProjectRoot,
  label: string,
  predicate: (status: ProjectControlStatus) => boolean,
  timeoutMs = 90_000,
): Promise<ProjectControlStatus> {
  let last: ProjectControlStatus | undefined;
  try {
    return await waitUntil(
      label,
      async () => {
        const status = await inspect(found);
        last = status;
        return predicate(status) ? status : undefined;
      },
      timeoutMs,
    );
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}; last status: ${JSON.stringify(
        last,
      )}`,
    );
  }
}

export function assertPriorAcceptedAndServed(
  status: ProjectControlStatus,
  prior: ProjectControlStatus,
): void {
  expect(status.session).toEqual(prior.session);
  expect(status.acknowledgement).toEqual(prior.acknowledgement);
  expect(status.application).toEqual(prior.application);
  expect(status.promotion).toEqual(prior.promotion);
}

export function assertCodedDiagnostic(status: ProjectControlStatus, code?: string): void {
  expect(status.diagnostics.length).toBeGreaterThan(0);
  expect(status.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ...(code === undefined ? {} : { code }),
        code: code ?? expect.stringMatching(/^KST_[A-Z0-9_]+$/u),
        fault: expect.stringMatching(/^(user|system)$/u),
      }),
    ]),
  );
}

/**
 * Runs `run` on a fresh page at `url`. With `shared`, the page gets its own context in that
 * browser; otherwise this call launches and closes its own Chrome.
 */
export async function withPage<T>(
  url: string,
  run: (page: Page) => Promise<T>,
  shared?: Browser,
): Promise<T> {
  const browser =
    shared ??
    (await chromium.launch({ channel: "chrome", headless: true, args: ["--no-sandbox"] }));
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    const serverResponses: Array<Promise<{ readonly status: number; readonly body: string }>> = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (!new URL(response.url()).pathname.startsWith("/_server/data/")) return;
      serverResponses.push(
        response
          .text()
          .then((body) => ({ status: response.status(), body }))
          .catch((error) => ({ status: response.status(), body: String(error) })),
      );
    });
    const response = await page.goto(url, { waitUntil: "domcontentloaded" });
    try {
      const result = await run(page);
      expect(errors).toEqual([]);
      return result;
    } catch (error) {
      const html = await page.content().catch(() => "<unavailable>");
      throw new Error(
        `browser proof failed: ${JSON.stringify({
          url: page.url(),
          status: response?.status(),
          errors,
          serverResponses: await Promise.all(serverResponses),
          application: await page
            .locator("[data-project-application]")
            .evaluate((node) => ({
              html: node.outerHTML.slice(0, 8_000),
              diagnostic: document.querySelector("[data-project-diagnostic]")?.textContent,
            }))
            .catch(() => null),
          html: html.slice(0, 8_000),
        })}`,
        { cause: error },
      );
    }
  } finally {
    await context.close();
    if (shared === undefined) await browser.close();
  }
}
