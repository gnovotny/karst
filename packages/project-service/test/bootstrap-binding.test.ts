import { patchProtocolDefinition } from "@karst/authoring-surface/agent-protocol-patch-definition";
import { createConnection, type Socket } from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { ToolSurface } from "@karst/authoring-surface/final-authoring-surface";
import {
  createInstructionSetRegistry,
  createProtocolRegistry,
} from "@karst/authoring-surface/agent-protocol-registry";
import {
  digestAgentPromptBytes,
  digestAgentToolManifest,
} from "@karst/authoring-surface/agent-prompt-compiler";
import { createProjectServiceProtocolHost, startAgentServer } from "../src/agent-server.js";
import {
  PRODUCTION_INSTRUCTION_SET_REGISTRY,
  bindProjectAgentComposition,
  createProjectAgentCompositionMaterial,
  createProjectAgentCompositionMaterialResolver,
} from "../src/agent-composition.js";
import { createProjectCatalogServing } from "../src/catalog-serving.js";
import { createAgentAttachmentRegistry } from "../src/attachment.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import {
  inspectProjectConfigurationDrift,
  PROJECT_AGENT_PROTOCOL,
  PROJECT_AGENT_REVISION,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES,
  PROJECT_FOUNDATION_STATUS,
  createProjectActivityBus,
  decodeProjectAgentHandshakeReply,
  decodeProjectControlReply,
  encodeProjectAgentHandshake,
  encodeProjectControlRequest,
  invalidAgentProtocolComposition,
  nodeControlFileSystem,
  nodeProjectEntropy,
  nodeProjectRootFileSystem,
  startControlServer,
  unknownAgentConfigurationIdentity,
  validateProjectRoot,
  type ProjectActivityBus,
  type ProjectActivityEventV1,
  type ValidatedProjectRoot,
} from "../src/index.js";
import {
  encodeProjectMcpSocketFrame,
  ProjectMcpFrameDecoder,
  type ProjectMcpSocketEnvelopeV1,
} from "../src/mcp-framing.js";
import { SocketFrameWriter } from "../src/mcp-socket.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import {
  startNodeProjectService,
  type NodeProjectServiceDependencies,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { captureProjectWorkspace, openProjectSourceStores } from "../src/bootstrap.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import type { ProjectDependencies } from "../src/project-dependencies.js";
import {
  installTestDependencies,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
  TEST_RUNTIME_PACKAGE_ROOT,
  installTestReleasePackages,
} from "./project-dependencies-fixture.js";
import { nodeDuplexChannel } from "@karst/os/node";

/** The default instruction set with an injected protocol's contract section, `protocols:<id>`. */
function withProtocolRules(id: string, rules: string) {
  const set = PRODUCTION_INSTRUCTION_SET_REGISTRY.resolve([]);
  const section = `protocols:${id}`;
  return {
    ...set,
    fragments: { ...set.fragments, [section]: [{ when: [], text: rules }] },
    sectionOrder: {
      ...set.sectionOrder,
      protocols: { ...set.sectionOrder.protocols, [section]: [section] },
    },
  };
}

const roots: string[] = [];
// The prepared project-service runtime fixture holds the source-tree host child.
const serverHostChildEntryPath = TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath;
const running: RunningNodeProjectService[] = [];
const installedAuthorities = new Map<string, Promise<ProjectDependencies>>();
const APP =
  'import "./App.css";\nfunction value(): number { return 1; }\nexport default function App() { return <main>Hello</main>; }\n';
const CSS = "main { color: navy; }\n";
const CONFIGURATION = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "pglite" as const }) }),
  authoring: Object.freeze({ nativeFilesystem: true }),
  agent: Object.freeze({
    protocols: Object.freeze(["patch"]),
  }),
});

/**
 * The bound configuration is the resolved one, which carries effective values
 * so the digest moves exactly when behavior moves.
 */
function boundConfiguration(validated: ValidatedProjectRoot["configuration"]) {
  return {
    ...validated,
    authoring: { autoRepair: false, autoReprint: false },
    agent: {
      ...validated.agent,
      instructionSet: [...(validated.agent.instructionSet ?? [])].sort(),
    },
  };
}

async function projectWithApp(
  configuration: unknown = CONFIGURATION,
): Promise<ValidatedProjectRoot> {
  const root = await mkdtemp(join(tmpdir(), "karst-project-bootstrap-"));
  roots.push(root);
  await writeFile(join(root, "karst.config.json"), `${JSON.stringify(configuration)}\n`);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/app.tsx"), APP);
  await writeFile(join(root, "src/App.css"), CSS);
  return validateProjectRoot(root, nodeProjectRootFileSystem);
}

function testCompositionMaterial(project: ValidatedProjectRoot) {
  const catalogServing = createProjectCatalogServing();
  return createProjectAgentCompositionMaterial({
    admissionRuntime: "native",
    configuration: project.configuration,
    configurationPath: project.configurationPath,
    clientEnabled: true,
    // The services these cases start run no dependency transactions.
    dependencyChanges: false,
    servingProjection: catalogServing.servingProjection,
    guidanceServing: catalogServing.guidanceServing,
    guidanceFor: catalogServing.forGuidance,
  });
}

function startTestAgentServer(
  input: Omit<Parameters<typeof startAgentServer>[0], "surface"> & {
    readonly wrapSurface?: (
      surface: ToolSurface,
      host: ReturnType<typeof createProjectServiceProtocolHost>,
    ) => ToolSurface;
  },
) {
  const material = testCompositionMaterial(input.project);
  const host = createProjectServiceProtocolHost({
    runtime: undefined,
    acceptedSource: undefined,
  });
  const { wrapSurface, ...serverInput } = input;
  const surface = bindProjectAgentComposition(material, host).surface;
  return startAgentServer({
    ...serverInput,
    surface: wrapSurface?.(surface, host) ?? surface,
  });
}

async function start(
  found: ValidatedProjectRoot,
  dependencies: NodeProjectServiceDependencies = {},
  activity?: ProjectActivityBus,
): Promise<RunningNodeProjectService> {
  let installedAuthority = installedAuthorities.get(found.root);
  if (installedAuthority === undefined) {
    // Only cases that start a real service pay for the installed catalog and its acquisition.
    installedAuthority = installTestReleasePackages(found.root).then(() =>
      installTestDependencies(found.root),
    );
    installedAuthorities.set(found.root, installedAuthority);
  }
  const installed = await installedAuthority;
  const service = await startNodeProjectService(
    found,
    {
      browserPort: await reserveLoopbackPort(),
      ...(activity === undefined ? {} : { activity }),
    },
    {
      projectDependencies: installed,
      installedRuntimePackageRoot: TEST_RUNTIME_PACKAGE_ROOT,
      serverHostChildEntryPath,
      pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
      localProcessReadinessTimeoutMs: 30_000,
      ...dependencies,
    },
  );
  running.push(service);
  return service;
}

async function exchange(path: string, frame: string | Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () => socket.end(frame));
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
}

function attachFrame(): Uint8Array {
  return encodeProjectControlRequest({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "attach-agent",
  });
}

function detachFrame(attachmentId: string, credential: string): Uint8Array {
  return encodeProjectControlRequest({
    protocol: PROJECT_CONTROL_PROTOCOL,
    revision: PROJECT_CONTROL_REVISION,
    method: "detach-agent",
    attachmentId,
    credential,
  });
}

function handshakeFrame(input: {
  readonly credential: string;
  readonly revision?: number;
  readonly protocol?: string;
}): Uint8Array {
  return new TextEncoder().encode(
    `${JSON.stringify({
      protocol: input.protocol ?? PROJECT_AGENT_PROTOCOL,
      revision: input.revision ?? PROJECT_AGENT_REVISION,
      credential: input.credential,
    })}\n`,
  );
}

const ACCEPTED_HEAD = Object.freeze({
  sessionId: "session",
  walEpoch: "epoch",
  seq: 0,
  projectId: `npr2_b3:${"0".repeat(32)}` as const,
});
const ACCEPTED_SNAPSHOT = Object.freeze({
  revision: 3 as const,
  accepted: Object.freeze({
    acceptedRevisionId: `apr2_b3:${"1".repeat(32)}` as const,
    acceptedRecordId: `aprr3_b3:${"2".repeat(32)}` as const,
  }),
  head: ACCEPTED_HEAD,
  derivationContextId: `dc1_b3:${"3".repeat(32)}` as const,
});

function controlGrant(registry: ReturnType<typeof createAgentAttachmentRegistry>) {
  const manifest = Object.freeze({
    tools: Object.freeze([
      Object.freeze({
        name: "get_guidance",
        description: "Serve one guidance topic.",
        inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
      }),
    ]),
  });
  const prompt = "test prompt";
  return Object.freeze({
    ...registry.attach(ACCEPTED_HEAD),
    protocolIds: Object.freeze(["patch"]),
    instructionSet: [],
    agentNetwork: "full",
    manifest,
    manifestDigest: digestAgentToolManifest(manifest),
    snapshot: ACCEPTED_SNAPSHOT,
    prompt,
    promptDigest: digestAgentPromptBytes(prompt),
    promptSections: Object.freeze([
      Object.freeze({
        id: "test",
        byteLength: new TextEncoder().encode(prompt).byteLength,
      }),
    ]),
  });
}

const CONTROL_ATTACHMENT_STATUS = Object.freeze({
  ...PROJECT_FOUNDATION_STATUS,
  session: Object.freeze({ kind: "accepted" as const, head: ACCEPTED_HEAD }),
});

function waitForClose(socket: Socket, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (socket.destroyed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error("socket close timed out")), timeoutMs);
    socket.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function readHandshakeReply(socket: Socket, timeoutMs = 5000) {
  return new Promise<ReturnType<typeof decodeProjectAgentHandshakeReply>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("agent handshake timed out"));
    }, timeoutMs);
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

async function openAgent(
  path: string,
  credential: string,
): Promise<{
  readonly socket: Socket;
  readonly reply: ReturnType<typeof decodeProjectAgentHandshakeReply>;
}> {
  const socket = createConnection(path);
  socket.setNoDelay(true);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });
  socket.write(encodeProjectAgentHandshake(credential));
  return { socket, reply: await readHandshakeReply(socket) };
}

function sendMcp(socket: Socket, message: JSONRPCMessage): void {
  socket.write(encodeProjectMcpSocketFrame({ revision: 1, kind: "jsonrpc", message }));
}

interface ReceiveState {
  readonly decoder: ProjectMcpFrameDecoder;
  readonly frames: ProjectMcpSocketEnvelopeV1[];
  readonly waiters: Array<(frame: ProjectMcpSocketEnvelopeV1) => void>;
}
const receiveStates = new WeakMap<Socket, ReceiveState>();

async function receiveMcp(socket: Socket): Promise<ProjectMcpSocketEnvelopeV1> {
  let state = receiveStates.get(socket);
  if (state === undefined) {
    state = { decoder: new ProjectMcpFrameDecoder(), frames: [], waiters: [] };
    receiveStates.set(socket, state);
    socket.on("data", (chunk) => {
      for (const frame of state!.decoder.push(chunk)) {
        const waiter = state!.waiters.shift();
        if (waiter === undefined) state!.frames.push(frame);
        else waiter(frame);
      }
    });
  }
  const frame = state.frames.shift();
  if (frame !== undefined) return frame;
  return new Promise((accept, reject) => {
    let settled = false;
    const onFrame = (next: ProjectMcpSocketEnvelopeV1): void => {
      if (settled) return;
      settled = true;
      accept(next);
    };
    state!.waiters.push(onFrame);
    socket.once("close", () => {
      if (settled) return;
      settled = true;
      const index = state!.waiters.indexOf(onFrame);
      if (index >= 0) state!.waiters.splice(index, 1);
      reject(new Error("socket closed before a frame arrived"));
    });
  });
}

async function initializeMcp(socket: Socket, id = 1): Promise<JSONRPCMessage> {
  const pending = receiveMcp(socket);
  sendMcp(socket, {
    jsonrpc: "2.0",
    id,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "project-service-test", version: "0.0.0" },
    },
  });
  const reply = await pending;
  sendMcp(socket, { jsonrpc: "2.0", method: "notifications/initialized" });
  return reply.message;
}

function toolCall(id: number, name: string, args: Record<string, unknown> = {}): JSONRPCMessage {
  return {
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
      },
    },
  };
}

async function attachGrant(controlSocketPath: string) {
  const attached = decodeProjectControlReply(await exchange(controlSocketPath, attachFrame()));
  if (!attached.ok || attached.result.kind !== "attachment") {
    throw new Error(`expected attachment grant: ${JSON.stringify(attached)}`);
  }
  return Object.freeze({
    attachment: attached.result.attachment,
    status: attached.result.status,
  });
}

function controlDeps() {
  return {
    fs: nodeControlFileSystem,
    channel: nodeDuplexChannel,
    randomToken: nodeProjectEntropy.randomToken,
  };
}

function isHeld(error: unknown): boolean {
  return (
    isProjectDiagnosticError(error) &&
    error.code === "KST_AGENT_ATTACHMENT_REFUSED" &&
    error.repair.id === "release-or-wait-for-agent-attachment" &&
    error.repair.params.reason === "held"
  );
}

function holdSurfaceCall(
  pending: Promise<void>,
  entered: () => void,
  onCall: () => void,
  onSettled: () => void = () => undefined,
): (surface: ToolSurface) => ToolSurface {
  return (surface) =>
    Object.freeze({
      specs: surface.specs,
      has: surface.has,
      async call(...parameters: Parameters<ToolSurface["call"]>) {
        onCall();
        entered();
        await pending;
        try {
          return await surface.call(...parameters);
        } finally {
          onSettled();
        }
      },
    });
}

async function waitUntil(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 2000,
  message = "timed out",
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function liveBound(registry: ReturnType<typeof createAgentAttachmentRegistry>) {
  const live = registry.live;
  if (live === null) throw new Error("expected a live attachment");
  return Object.freeze({
    attachmentId: live.attachmentId,
    credential: live.credential,
    incarnation: live.incarnation,
  });
}

function caught(run: () => void): unknown {
  try {
    run();
    return undefined;
  } catch (error) {
    return error;
  }
}

function mcpText(message: JSONRPCMessage): string {
  if (
    !("result" in message) ||
    message.result === undefined ||
    typeof message.result !== "object"
  ) {
    return JSON.stringify(message);
  }
  const result = message.result as { content?: Array<{ text?: string }> };
  return result.content?.[0]?.text ?? JSON.stringify(message);
}

afterEach(async () => {
  for (const service of running.splice(0).reverse()) await service.close().catch(() => undefined);
  await releaseRoots();
  installedAuthorities.clear();
});

async function releaseRoots(): Promise<void> {
  for (const root of roots) {
    const claims = join(root, ".karst/claims");
    await chmod(claims, 0o700).catch(() => undefined);
    for (const entry of await readdir(claims).catch(() => [])) {
      if (entry.startsWith(".")) await chmod(join(claims, entry), 0o700).catch(() => undefined);
    }
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
}

describe("final project startup, inspection, and agent attachment", { timeout: 30_000 }, () => {
  it("refuses KST_INSTALLED_PACKAGE_MISSING when the installed karst package is absent before creating mutable project state", async () => {
    const found = await projectWithApp();
    await expect(startNodeProjectService(found, {}, {})).rejects.toMatchObject({
      code: "KST_INSTALLED_PACKAGE_MISSING",
      params: { reason: "package-missing", subject: "karst" },
    });
    // Startup takes the mutation lease first (project.md), so only its emptied claims directory exists.
    expect(await readdir(found.karstDirectory)).toEqual(["claims"]);
    expect(await readdir(join(found.karstDirectory, "claims"))).toEqual([]);
  });

  it("source mode links the runtime's packages only under the start's mutation lease", async () => {
    const found = await projectWithApp();
    // The probe module records each link's authority root and checks the lease is held.
    const linked: string[] = [];
    globalThis.sourceRuntimeLinks = linked;
    onTestFinished(() => {
      globalThis.sourceRuntimeLinks = undefined;
    });
    const sourceRuntime = (start: string): NodeProjectServiceDependencies["sourceRuntime"] => ({
      lockBytes: new Uint8Array(),
      linkModule: new URL("./helpers/source-runtime-link-probe.ts", import.meta.url).href,
      authorityRoot: start,
    });
    const refused = {
      code: "KST_DEPENDENCY_NOT_INSTALLED",
      repair: { params: { reason: "not-installed" } },
    };
    await expect(
      startNodeProjectService(found, {}, { sourceRuntime: sourceRuntime("first") }),
    ).rejects.toMatchObject(refused);
    // The refusal released the lease, so the next start takes it and links.
    await expect(
      startNodeProjectService(found, {}, { sourceRuntime: sourceRuntime("second") }),
    ).rejects.toMatchObject(refused);
    expect(linked).toEqual(["first", "second"]);

    // A start refused by a held lease links nothing.
    const lease = await acquireProjectMutationLease(found);
    try {
      await expect(
        startNodeProjectService(found, {}, { sourceRuntime: sourceRuntime("held") }),
      ).rejects.toMatchObject({
        code: "KST_MUTATION_LEASE_UNAVAILABLE",
        repair: { params: { reason: "held" } },
      });
    } finally {
      await lease.close();
    }
    expect(linked).toEqual(["first", "second"]);
  });

  it("holds KST_PUBLICATION_HELD over KST_INSTALLED_PACKAGE_MISSING when an installed frozen runtime file is absent before creating mutable project state", async () => {
    const found = await projectWithApp();
    const emptyPackage = await mkdtemp(join(tmpdir(), "karst-empty-runtime-"));
    roots.push(emptyPackage);
    await expect(
      startNodeProjectService(
        found,
        {},
        {
          installedRuntimePackageRoot: emptyPackage,
        },
      ),
    ).rejects.toMatchObject({
      code: "KST_PUBLICATION_HELD",
      fault: "system",
      cause: {
        code: "KST_INSTALLED_PACKAGE_MISSING",
        params: { reason: "declared-input-missing" },
      },
    });
    // Startup takes the mutation lease first (project.md), so only its emptied claims directory exists.
    expect(await readdir(found.karstDirectory)).toEqual(["claims"]);
    expect(await readdir(join(found.karstDirectory, "claims"))).toEqual([]);
  });

  it.each([
    ["protocol", { ...CONFIGURATION, agent: { protocols: ["files"] } }, "files"],
    [
      "instruction-set",
      { ...CONFIGURATION, agent: { protocols: ["patch"], instructionSet: ["concise"] } },
      "concise",
    ],
  ] as const)(
    "refuses an unknown %s identity before creating mutable project state",
    async (registry, configuration, identity) => {
      const found = await projectWithApp(configuration);
      // Source-tree startup needs explicit authority; production acquisition reads release metadata.
      await expect(
        startNodeProjectService(
          found,
          {},
          {
            installedRuntimePackageRoot: TEST_RUNTIME_PACKAGE_ROOT,
          },
        ),
      ).rejects.toMatchObject({
        code: "KST_UNKNOWN_AGENT_CONFIGURATION",
        repair: {
          id: "select-registered-agent-configuration",
          params: { path: found.configurationPath, registry, identity },
        },
      });
      // Startup takes the mutation lease first (project.md), so only its emptied claims directory exists.
      expect(await readdir(found.karstDirectory)).toEqual(["claims"]);
      expect(await readdir(join(found.karstDirectory, "claims"))).toEqual([]);
    },
  );

  // Attachment cases share one started service; each case must leave it detached.
  describe("on one started project service", () => {
    let found: ValidatedProjectRoot;
    let service: RunningNodeProjectService;
    const activity = createProjectActivityBus();
    const grants: Array<{ readonly attachmentId: string; readonly credential: string }> = [];
    const sockets: Socket[] = [];
    const detachedIds = new Set<string>();
    let closed = false;
    activity.subscribe((event) => {
      if (event.kind === "agent-detached") detachedIds.add(event.attachmentId);
    });

    // The first real start in this file pays cold installed-authority and ServerHost costs.
    beforeAll(async () => {
      found = await projectWithApp();
      roots.splice(roots.indexOf(found.root), 1);
      service = await start(found, {}, activity);
      running.splice(running.indexOf(service), 1);
    }, 120_000);

    afterEach(async () => {
      for (const socket of sockets.splice(0)) socket.destroy();
      if (closed) return;
      await lstat(found.configurationPath).catch(() =>
        writeFile(found.configurationPath, `${JSON.stringify(CONFIGURATION)}\n`, "utf8"),
      );
      const ended = grants.splice(0);
      for (const grant of ended) {
        await exchange(
          service.controlSocketPath,
          detachFrame(grant.attachmentId, grant.credential),
        ).catch(() => undefined);
      }
      // Explicit detach completes the grant even when its agent socket already closed.
      await waitUntil(
        async () => {
          if (!ended.every((grant) => detachedIds.has(grant.attachmentId))) return false;
          const status = await service.status();
          return status.agent.kind === "none" && status.bindingMode === "filesystem-writer";
        },
        20_000,
        "shared service did not end detached",
      );
    });

    afterAll(async () => {
      if (!closed) await service?.close();
      if (found === undefined) return;
      roots.push(found.root);
      await releaseRoots();
    });

    async function attachShared() {
      const attached = await attachGrant(service.controlSocketPath);
      grants.push(attached.attachment);
      return attached;
    }

    async function openShared(credential: string) {
      const opened = await openAgent(service.agentSocketPath, credential);
      sockets.push(opened.socket);
      return opened;
    }

    it("admits the first scaffold and exposes its exact opening state to inspection and attachment", async () => {
      const status = await service.status();
      expect(status.session).toMatchObject({ kind: "accepted" });
      expect(status.acknowledgement.kind).toBe("present");
      expect(status.correspondence).toBe("synchronized");
      expect(status.sourceSynchronization).toMatchObject({
        kind: "synchronized",
        acceptedHead: status.session.kind === "accepted" ? status.session.head : undefined,
      });
      expect(status.bindingMode).toBe("filesystem-writer");
      expect(status.application).toMatchObject({
        kind: "active",
        acceptedHead: status.session.kind === "accepted" ? status.session.head : undefined,
      });
      expect(status.promotion).toMatchObject({
        kind: "served",
        availability: "active",
        acceptedHead: status.session.kind === "accepted" ? status.session.head : undefined,
      });

      const tmp = join(found.karstDirectory, "tmp");
      const stats = await lstat(tmp);
      expect(stats.isDirectory()).toBe(true);
      expect(stats.isSymbolicLink()).toBe(false);
      expect(stats.mode & 0o777).toBe(0o700);
      await expect(lstat(join(tmp, "agent"))).rejects.toMatchObject({ code: "ENOENT" });

      const browser = await fetch(service.browserUrl);
      expect(browser.status).toBe(200);
      expect(browser.headers.get("cache-control")).toBe("no-store");
      expect(await browser.text()).toContain("browserOrigin");
      expect((await service.status()).promotion).toMatchObject({
        kind: "served",
        availability: "active",
      });

      const live = decodeProjectControlReply(
        await exchange(service.controlSocketPath, encodeProjectControlRequest()),
      );
      expect(live.ok).toBe(true);
      if (!live.ok || live.result.kind !== "inspect")
        throw new Error("expected live inspect result");
      expect(live.result.status.application).toMatchObject({ kind: "active" });
      expect(live.result.status.promotion).toMatchObject({
        kind: "served",
        availability: "active",
      });
      expect(live.result.status.session.kind).toBe("accepted");
      expect(live.result.status.acknowledgement.kind).toBe("present");

      if (status.session.kind !== "accepted") throw new Error("expected accepted session");
      const attached = await attachShared();
      expect(attached.status.session).toEqual(status.session);
      expect(attached.attachment.acceptedHead).toEqual(status.session.head);
      expect(attached.attachment.snapshot).toEqual(
        expect.objectContaining({
          revision: 3,
          accepted: {
            acceptedRevisionId: expect.stringMatching(/^apr2_b3:/u),
            acceptedRecordId: expect.stringMatching(/^aprr3_b3:/u),
          },
          head: expect.objectContaining({
            sessionId: attached.attachment.acceptedHead.sessionId,
            walEpoch: attached.attachment.acceptedHead.walEpoch,
            seq: attached.attachment.acceptedHead.seq,
            projectId: attached.attachment.acceptedHead.projectId,
          }),
          derivationContextId: expect.stringMatching(/^dc1_b3:/u),
        }),
      );
      expect(attached.attachment.snapshot).not.toHaveProperty("basis");
      expect(attached.attachment.promptDigest).toBe(
        digestAgentPromptBytes(attached.attachment.prompt),
      );
      // The granted prompt is kept under logs/ as exact bytes, named by its digest.
      const promptCopy = join(
        found.karstDirectory,
        "logs",
        "agent-prompts",
        `${attached.attachment.promptDigest.slice("sha256:".length)}.md`,
      );
      expect(
        (await readFile(promptCopy)).equals(Buffer.from(attached.attachment.prompt, "utf8")),
      ).toBe(true);
      expect(attached.attachment.manifestDigest).toBe(
        digestAgentToolManifest(attached.attachment.manifest),
      );
    });

    it("closes a detached socket so a later grant cannot mutate through the stale connection", async () => {
      const first = await attachShared();
      const stale = await openShared(first.attachment.credential);
      expect(stale.reply.ok).toBe(true);
      const detached = decodeProjectControlReply(
        await exchange(
          service.controlSocketPath,
          detachFrame(first.attachment.attachmentId, first.attachment.credential),
        ),
      );
      expect(detached.ok).toBe(true);
      if (detached.ok && detached.result.kind === "detach") {
        expect(detached.result.status.agent).toEqual({ kind: "none" });
        expect(detached.result.status.bindingMode).toBe("filesystem-writer");
      }
      await waitForClose(stale.socket);
      const second = await attachShared();
      expect(second.attachment.credential).not.toBe(first.attachment.credential);
      let staleSucceeded = false;
      stale.socket.on("data", (chunk: Buffer) => {
        if (chunk.includes(Buffer.from('"result"'))) staleSucceeded = true;
      });
      try {
        sendMcp(stale.socket, toolCall(1, "get_guidance"));
      } catch {
        // Destroyed sockets may refuse the write.
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(staleSucceeded).toBe(false);
      const replay = decodeProjectAgentHandshakeReply(
        await exchange(
          service.agentSocketPath,
          encodeProjectAgentHandshake(first.attachment.credential),
        ),
      );
      expect(replay).toMatchObject({ ok: false, error: { code: "KST_AGENT_ATTACHMENT_REFUSED" } });
      const live = await openShared(second.attachment.credential);
      expect(live.reply.ok).toBe(true);
      live.socket.destroy();
    });

    it("holds a disconnected grant until authenticated detach and emits one final detach event", async () => {
      const events: ProjectActivityEventV1[] = [];
      onTestFinished(activity.subscribe((event) => events.push(event)));

      const first = await attachShared();
      expect(events.filter((event) => event.kind === "agent-attached")).toEqual([
        {
          kind: "agent-attached",
          attachmentId: first.attachment.attachmentId,
          preset: "standard",
          promptDigest: first.attachment.promptDigest,
          instructionSet: [],
        },
      ]);

      const stale = await openShared(first.attachment.credential);
      expect(stale.reply.ok).toBe(true);
      const detached = decodeProjectControlReply(
        await exchange(
          service.controlSocketPath,
          detachFrame(first.attachment.attachmentId, first.attachment.credential),
        ),
      );
      expect(detached.ok).toBe(true);
      await waitForClose(stale.socket);
      expect(events.filter((event) => event.kind === "agent-detached")).toEqual([
        {
          kind: "agent-detached",
          attachmentId: first.attachment.attachmentId,
          preset: "standard",
          reason: "detached",
        },
      ]);

      const second = await attachShared();
      const live = await openShared(second.attachment.credential);
      expect(live.reply.ok).toBe(true);
      live.socket.destroy();
      await waitForClose(live.socket);
      await waitUntil(
        async () => (await service.status()).agent.kind === "attached",
        20000,
        "socket disconnect did not retain the grant",
      );
      expect(events.filter((event) => event.kind === "agent-detached")).toEqual([
        {
          kind: "agent-detached",
          attachmentId: first.attachment.attachmentId,
          preset: "standard",
          reason: "detached",
        },
      ]);
      expect((await service.status()).bindingMode).toBe("agent-writer");
      const late = decodeProjectControlReply(
        await exchange(
          service.controlSocketPath,
          detachFrame(second.attachment.attachmentId, second.attachment.credential),
        ),
      );
      expect(late).toMatchObject({
        ok: true,
        result: {
          kind: "detach",
          status: { agent: { kind: "none" }, bindingMode: "filesystem-writer" },
        },
      });
      expect(events.filter((event) => event.kind === "agent-detached")).toEqual([
        {
          kind: "agent-detached",
          attachmentId: first.attachment.attachmentId,
          preset: "standard",
          reason: "detached",
        },
        {
          kind: "agent-detached",
          attachmentId: second.attachment.attachmentId,
          preset: "standard",
          reason: "detached",
        },
      ]);
      expect(events.filter((event) => event.kind === "agent-attached")).toEqual([
        {
          kind: "agent-attached",
          attachmentId: first.attachment.attachmentId,
          preset: "standard",
          promptDigest: first.attachment.promptDigest,
          instructionSet: [],
        },
        {
          kind: "agent-attached",
          attachmentId: second.attachment.attachmentId,
          preset: "standard",
          promptDigest: second.attachment.promptDigest,
          instructionSet: [],
        },
      ]);
      expect(JSON.stringify(events)).not.toContain(first.attachment.credential);
      expect(JSON.stringify(events)).not.toContain(second.attachment.credential);
    }, 60000);

    it("refuses a disconnected provider claim detach until its child closes", async () => {
      const attached = await attachShared();
      const agent = await openShared(attached.attachment.credential);
      expect(agent.reply.ok).toBe(true);
      const identity = {
        attachmentId: attached.attachment.attachmentId,
        credential: attached.attachment.credential,
      };
      const provider = (action: "claim" | "bind-child", childPid?: number) =>
        encodeProjectControlRequest({
          protocol: PROJECT_CONTROL_PROTOCOL,
          revision: PROJECT_CONTROL_REVISION,
          method: "provider-session",
          action,
          ...identity,
          provider: "pi",
          sessionId: "claimed-conversation",
          ...(childPid === undefined ? {} : { childPid }),
        } as Parameters<typeof encodeProjectControlRequest>[0]);
      expect(
        decodeProjectControlReply(await exchange(service.controlSocketPath, provider("claim"))).ok,
      ).toBe(true);
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      await once(child, "spawn");
      expect(child.pid).toBeDefined();
      let premature: ReturnType<typeof decodeProjectControlReply> | undefined;
      let heldStatus: Awaited<ReturnType<typeof service.status>> | undefined;
      try {
        expect(
          decodeProjectControlReply(
            await exchange(service.controlSocketPath, provider("bind-child", child.pid)),
          ).ok,
        ).toBe(true);
        agent.socket.destroy();
        await waitForClose(agent.socket);
        premature = decodeProjectControlReply(
          await exchange(
            service.controlSocketPath,
            detachFrame(identity.attachmentId, identity.credential),
          ),
        );
        heldStatus = await service.status();
      } finally {
        const closed = once(child, "close");
        child.kill("SIGTERM");
        await closed;
      }
      expect(premature).toMatchObject({
        ok: false,
        error: { code: "KST_PROVIDER_SESSION_IN_USE" },
      });
      expect(heldStatus?.agent).toMatchObject({ kind: "attached", count: 1 });
      expect(heldStatus?.bindingMode).toBe("agent-writer");
      const detached = decodeProjectControlReply(
        await exchange(
          service.controlSocketPath,
          detachFrame(identity.attachmentId, identity.credential),
        ),
      );
      expect(detached).toMatchObject({
        ok: true,
        result: {
          kind: "detach",
          status: { agent: { kind: "none" }, bindingMode: "filesystem-writer" },
        },
      });
    });

    it("grants independent attachments and preserves each after invalid handshakes and replay", async () => {
      expect((await lstat(service.agentSocketPath)).isSocket()).toBe(true);
      const ungranted = decodeProjectAgentHandshakeReply(
        await exchange(service.agentSocketPath, encodeProjectAgentHandshake("not-a-credential")),
      );
      expect(ungranted.ok).toBe(false);
      const attached = await attachShared();
      expect(attached.status.bindingMode).toBe("agent-writer");
      expect(attached.status.agent).toMatchObject({ kind: "attached" });
      const second = await attachShared();
      expect(second.status.agent).toEqual({
        kind: "attached",
        count: 2,
        presets: { standard: 2 },
        attachmentIds: [attached.attachment.attachmentId, second.attachment.attachmentId],
      });
      const wrong = decodeProjectAgentHandshakeReply(
        await exchange(
          service.agentSocketPath,
          encodeProjectAgentHandshake("not-the-live-credential"),
        ),
      );
      expect(wrong).toEqual({
        protocol: PROJECT_AGENT_PROTOCOL,
        revision: PROJECT_AGENT_REVISION,
        ok: false,
        error: { code: "KST_AGENT_ATTACHMENT_REFUSED", reason: "invalid-credential" },
      });
      const incompatible = decodeProjectAgentHandshakeReply(
        await exchange(
          service.agentSocketPath,
          handshakeFrame({ credential: attached.attachment.credential, revision: 99 }),
        ),
      );
      expect(incompatible).toEqual({
        protocol: PROJECT_AGENT_PROTOCOL,
        revision: PROJECT_AGENT_REVISION,
        ok: false,
        error: { code: "KST_CONTROL_PROTOCOL_INVALID", reason: "incompatible-revision" },
      });
      const live = await openShared(attached.attachment.credential);
      expect(live.reply.ok).toBe(true);
      const replay = decodeProjectAgentHandshakeReply(
        await exchange(
          service.agentSocketPath,
          encodeProjectAgentHandshake(attached.attachment.credential),
        ),
      );
      expect(replay).toEqual({
        protocol: PROJECT_AGENT_PROTOCOL,
        revision: PROJECT_AGENT_REVISION,
        ok: false,
        error: { code: "KST_AGENT_ATTACHMENT_REFUSED", reason: "invalid-credential" },
      });
      expect((await service.status()).agent).toEqual({
        kind: "attached",
        count: 2,
        presets: { standard: 2 },
        attachmentIds: [attached.attachment.attachmentId, second.attachment.attachmentId],
      });
      const peer = await openShared(second.attachment.credential);
      expect(peer.reply.ok).toBe(true);
      live.socket.destroy();
      await waitForClose(live.socket);
      expect((await service.status()).agent).toMatchObject({ kind: "attached", count: 2 });
      expect((await service.status()).bindingMode).toBe("agent-writer");
      const detachedFirst = decodeProjectControlReply(
        await exchange(
          service.controlSocketPath,
          detachFrame(attached.attachment.attachmentId, attached.attachment.credential),
        ),
      );
      expect(detachedFirst.ok).toBe(true);
      expect((await service.status()).agent).toEqual({
        kind: "attached",
        count: 1,
        presets: { standard: 1 },
        attachmentIds: [second.attachment.attachmentId],
      });
      const detached = decodeProjectControlReply(
        await exchange(
          service.controlSocketPath,
          detachFrame(second.attachment.attachmentId, second.attachment.credential),
        ),
      );
      expect(detached).toMatchObject({
        ok: true,
        result: {
          kind: "detach",
          status: { agent: { kind: "none" }, bindingMode: "filesystem-writer" },
        },
      });
      await waitForClose(peer.socket);
    });

    it("reports and refuses missing live configuration without changing runtime authority, then reattaches after restore", async () => {
      const before = await service.status();
      await rm(found.configurationPath);

      const inspected = decodeProjectControlReply(
        await exchange(service.controlSocketPath, encodeProjectControlRequest()),
      );
      if (!inspected.ok || inspected.result.kind !== "inspect")
        throw new Error("expected inspect result");
      expect(inspected.result.status).toMatchObject({
        session: before.session,
        application: before.application,
        promotion: before.promotion,
        configuration: { state: "invalid" },
        diagnostics: expect.arrayContaining([
          expect.objectContaining({ code: "KST_PROJECT_ROOT_MISSING" }),
        ]),
      });

      const refused = decodeProjectControlReply(
        await exchange(service.controlSocketPath, attachFrame()),
      );
      expect(refused).toEqual(
        expect.objectContaining({
          ok: false,
          error: { code: "KST_PROJECT_ROOT_MISSING" },
        }),
      );
      expect(await service.status()).toMatchObject({
        session: before.session,
        application: before.application,
        promotion: before.promotion,
        configuration: { state: "invalid" },
        agent: { kind: "none" },
      });

      await writeFile(found.configurationPath, `${JSON.stringify(CONFIGURATION)}\n`, "utf8");
      const attached = await attachShared();
      expect(attached.attachment.protocolIds).toEqual(["patch"]);
      expect(attached.attachment.instructionSet).toEqual([]);
    });

    it("serves SDK initialize, the seven-tool roster, guidance, and a final-host call over framed MCP", async () => {
      const attached = await attachShared();
      const live = await openShared(attached.attachment.credential);
      expect(live.reply.ok).toBe(true);
      const initialized = await initializeMcp(live.socket);
      expect(initialized).toMatchObject({ jsonrpc: "2.0", id: 1, result: expect.any(Object) });
      sendMcp(live.socket, { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      const listed = await receiveMcp(live.socket);
      expect(listed.kind).toBe("jsonrpc");
      const tools =
        (listed.message as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? [];
      expect(tools.map((tool) => tool.name).sort()).toEqual(
        testCompositionMaterial(found).manifest.tools.map((tool) => tool.name),
      );
      sendMcp(live.socket, toolCall(3, "get_guidance", { topic: "not-a-topic" }));
      const guidance = await receiveMcp(live.socket);
      const guidanceText = mcpText(guidance.message);
      expect(guidanceText).not.toContain("guidance-not-composed");
      expect(guidanceText).toMatch(/served|refused|KST_GUIDANCE_TOPIC_NOT_FOUND|unknown/i);
      sendMcp(live.socket, toolCall(4, "read_history", { query: { kind: "status" } }));
      const history = await receiveMcp(live.socket);
      expect(mcpText(history.message)).toContain("served");
      live.socket.destroy();
    });

    it("refuses newline JSON-RPC after handshake in favor of length-prefixed MCP frames", async () => {
      const attached = await attachShared();
      const live = await openShared(attached.attachment.credential);
      expect(live.reply.ok).toBe(true);
      const socketClosed = waitForClose(live.socket);
      live.socket.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "get_guidance", params: {} })}\n`,
      );
      await socketClosed;
    });

    // Last: it closes the shared service.
    it("shuts down live and in-flight agent connections deterministically", async () => {
      const attached = await attachGrant(service.controlSocketPath);
      const live = await openAgent(service.agentSocketPath, attached.attachment.credential);
      expect(live.reply.ok).toBe(true);
      const inflight = createConnection(service.agentSocketPath);
      inflight.setNoDelay(true);
      await new Promise<void>((resolve, reject) => {
        inflight.once("connect", () => resolve());
        inflight.once("error", reject);
      });
      inflight.write("partial-handshake");
      const liveClosed = waitForClose(live.socket);
      const inflightClosed = waitForClose(inflight);
      closed = true;
      await service.close();
      await liveClosed;
      await inflightClosed;
      await expect(readFile(service.agentSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(service.controlSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(readFile(service.mutationSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  it("preserves an opening module UTF-8 BOM in the complete saved-source capture", async () => {
    const found = await projectWithApp();
    const body = new TextEncoder().encode("export default function App() { return <main />; }\n");
    const exact = Uint8Array.of(0xef, 0xbb, 0xbf, ...body);
    await writeFile(join(found.root, "src/app.tsx"), exact);
    const stores = await openProjectSourceStores(found);
    try {
      const capture = await captureProjectWorkspace(found, stores);
      const selected = capture.source.files.find((file) => file.path === "src/app.tsx");
      expect(selected).toBeDefined();
      expect(selected!.bytes).toEqual(exact);
    } finally {
      await stores.close();
    }
  });

  it("refuses startup when .karst/tmp is not a real directory", async () => {
    const found = await projectWithApp();
    await mkdir(found.karstDirectory);
    await writeFile(join(found.karstDirectory, "tmp"), "not-a-directory");
    await expect(start(found)).rejects.toThrow(/tmp directory is not an exact directory/u);
  });

  // Promotion records live in memory: an old durable promotion file is left unread.
  it("leaves an old durable promotion file unread", async () => {
    const found = await projectWithApp();
    const promotionDirectory = join(found.karstDirectory, "state", "promotion");
    await mkdir(promotionDirectory, { recursive: true });
    await writeFile(join(promotionDirectory, "state.json"), '{"not":"an atomic envelope"}\n');
    const service = await start(found);
    const status = await service.status();
    expect(status.promotion.kind).not.toBe("unavailable");
    expect(status.diagnostics.map((row) => row.code)).not.toContain("KST_PROMOTION_STATE_FAILED");
    expect(await readFile(join(promotionDirectory, "state.json"), "utf8")).toBe(
      '{"not":"an atomic envelope"}\n',
    );
  });

  // One real start plus a refused restart; the budget covers a loaded shared machine.
  it(
    "retains the mutation lease and exact lifecycle diagnostic until close retry proves absence",
    { timeout: 60_000 },
    async () => {
      const found = await projectWithApp();
      const service = await start(found);
      const lifecycleDirectory = join(found.karstDirectory, "state", "lifecycle");
      const lifecyclePath = join(lifecycleDirectory, "local-process.json");
      await mkdir(lifecycleDirectory, { recursive: true });
      const retainedLifecycle = await readFile(lifecyclePath);
      await writeFile(lifecyclePath, '{"forged":true}\n');

      const failure = await service.close().then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({
        name: "ProjectLifecycleDiagnosticError",
        code: "KST_LOCAL_LIFECYCLE_INVARIANT_BROKEN",
        fault: "system",
        reason: "runtime-unproved",
        repair: {
          id: "report-system-fault",
          params: {
            phase: "transition",
            reason: "runtime-unproved",
            evidence: expect.stringContaining("lifecycle"),
          },
        },
      });
      expect(String(failure)).not.toContain("[object Object]");
      await expect(
        startNodeProjectService(
          found,
          { browserPort: await reserveLoopbackPort() },
          {
            installedRuntimePackageRoot: TEST_RUNTIME_PACKAGE_ROOT,
          },
        ),
      ).rejects.toMatchObject({
        code: "KST_MUTATION_LEASE_UNAVAILABLE",
        repair: { params: { reason: "held" } },
      });

      await writeFile(lifecyclePath, retainedLifecycle);
      await expect(service.close()).resolves.toBeUndefined();
    },
  );

  it("starts the shipped default while unstable capture still needs bootstrap, without synthesizing an accepted head", async () => {
    // `needs-bootstrap` is a supported state — the runtime pushes KST_PROJECT_BOOTSTRAP_REFUSED and
    // keeps going — so the working-draft surface has to bind with no accepted
    // occurrence rather than taking the whole service down with it.
    const found = await projectWithApp({
      ...CONFIGURATION,
      agent: { ...CONFIGURATION.agent, protocols: ["patch"] },
    });
    await rm(join(found.root, "src/app.tsx"));
    const service = await start(found);
    const status = await service.status();
    expect(status.session.kind).toBe("needs-bootstrap");
    expect(status.acknowledgement.kind).toBe("absent");
    expect(status.diagnostics.some((row) => row.code === "KST_PROJECT_BOOTSTRAP_REFUSED")).toBe(
      true,
    );
    expect(status.configuration).toMatchObject({ state: "current" });
  });

  it("preserves the underlying gate diagnostic when project bootstrap refuses", async () => {
    const found = await projectWithApp();
    const malformedSource = APP.replace("return <main>Hello</main>;", "return <main>;");
    const candidateStart = malformedSource.lastIndexOf("}");
    const beforeCandidate = malformedSource.slice(0, candidateStart).split("\n");
    await writeFile(join(found.root, "src/app.tsx"), malformedSource);
    const failure = await start(found).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({
      code: "KST_PROJECT_BOOTSTRAP_REFUSED",
      fault: "user",
      cause: {
        kind: "refused",
        diagnostics: [
          expect.objectContaining({
            code: "KST_PARSE_ERROR",
            fault: "user",
            message: expect.stringContaining("parse failed"),
            repair: {
              id: "fix-parse-error",
              params: {
                candidateFile: "src/app.tsx",
                candidateStart,
                candidateEnd: candidateStart + 1,
                candidateLine: beforeCandidate.length,
                candidateColumn: beforeCandidate.at(-1)!.length + 1,
              },
            },
          }),
        ],
      },
    });
    expect(failure).toHaveProperty("message", expect.stringContaining("KST_PARSE_ERROR"));
  });

  it(
    "refuses a malformed durable acknowledgement without deleting accepted head",
    { timeout: 60_000 },
    async () => {
      const found = await projectWithApp();
      const service = await start(found);
      const accepted = await service.status();
      expect(accepted.session.kind).toBe("accepted");
      expect(accepted.acknowledgement.kind).toBe("present");
      await running.pop()!.close();
      const ackDir = join(found.karstDirectory, "state/source/project-content-acknowledgements");
      const names = await readdir(ackDir);
      expect(names).toHaveLength(1);
      await writeFile(join(ackDir, names[0]!), "{not-json\n");
      const recovered = await start(found);
      const status = await recovered.status();
      expect(status.session).toEqual(accepted.session);
      expect(status.acknowledgement.kind).toBe("absent");
      expect(status.sourceSynchronization.kind).toBe("held");
      // The binding's capture, re-run once authoring activates, reports the unreadable
      // acknowledgement after the start resolves; status is a snapshot, so wait for its row.
      await expect
        .poll(async () => (await recovered.status()).diagnostics, { timeout: 10_000 })
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({ code: "KST_PROJECT_HOST_OPERATION_FAILED", fault: "system" }),
            expect.objectContaining({
              code: "KST_SOURCE_INSTALL_HELD",
              repair: expect.objectContaining({
                id: "apply-source-plan-manually",
                params: expect.objectContaining({ reason: "new-plan-required" }),
              }),
            }),
          ]),
        );
    },
  );

  it("does not let an old end/close/error release drop a later grant", async () => {
    const registry = createAgentAttachmentRegistry("/tmp/agent.sock");
    const first = registry.attach(ACCEPTED_HEAD);
    const bound = registry.consume(first.credential);
    expect(await registry.release(bound.incarnation)).toBe(true);
    expect(await registry.release(bound.incarnation)).toBe(false);
    const second = registry.attach(ACCEPTED_HEAD);
    expect(await registry.release(bound.incarnation)).toBe(false);
    const live = registry.live;
    if (live === null) throw new Error("expected a live reattached grant");
    expect(live.attachmentId).toBe(second.attachmentId);
    expect(live.incarnation).not.toBe(bound.incarnation);
    expect(await registry.release(live.incarnation)).toBe(true);
    expect(registry.live).toBeNull();
  });

  it("drains and rolls back only the named grant while peers remain live", async () => {
    const registry = createAgentAttachmentRegistry("/tmp/agent.sock");
    const first = registry.attach(ACCEPTED_HEAD);
    const middle = registry.attach(ACCEPTED_HEAD);
    const last = registry.attach(ACCEPTED_HEAD);
    const firstBound = registry.consume(first.credential);
    const middleBound = registry.consume(middle.credential);
    expect(registry.beginWork(firstBound)).toBe(true);
    const released = registry.release(firstBound.incarnation);
    expect(registry.isLive(firstBound)).toBe(false);
    expect(registry.isLive(middleBound)).toBe(true);
    expect(registry.rollback(last)).toBe(true);
    expect(registry.attachmentIds.length).toBe(2);
    expect(registry.attachmentIds).toEqual([first.attachmentId, middle.attachmentId]);
    registry.endWork(firstBound);
    expect(await released).toBe(true);
    expect(registry.attachmentIds.length).toBe(2);
    expect(registry.get(first.attachmentId)).toBeNull();
    expect(await registry.detach(first)).toBe(true);
    expect(registry.attachmentIds.length).toBe(1);
    expect(registry.isLive(middleBound)).toBe(true);
    await registry.drainAndClear();
    expect(registry.attachmentIds.length).toBe(0);
  });

  it("reports whether detach retired the attachment or a concurrent socket-loss release did", async () => {
    const registry = createAgentAttachmentRegistry("/tmp/agent.sock");
    const first = registry.attach(ACCEPTED_HEAD);
    registry.consume(first.credential);
    expect(await registry.detach(first)).toBe(true);
    expect(registry.live).toBeNull();

    // Socket loss starts retiring while work drains and wins the drop; the concurrent terminal
    // detach then consumes the retired grant it left, so nothing stays held.
    const second = registry.attach(ACCEPTED_HEAD);
    const bound = registry.consume(second.credential);
    expect(registry.beginWork(bound)).toBe(true);
    const released = registry.release(bound.incarnation);
    const detached = registry.detach(second);
    registry.endWork(bound);
    expect(await released).toBe(true);
    expect(await detached).toBe(true);
    expect(registry.live).toBeNull();
    expect(registry.attachmentIds.length).toBe(0);
    expect(registry.attachmentIds).toEqual([]);
    await expect(registry.detach(second)).rejects.toMatchObject({
      code: "KST_AGENT_ATTACHMENT_REFUSED",
    });
  });

  it("rolls back the grant when attach status reply fails", async () => {
    const found = await projectWithApp();
    const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
    let failStatus = true;
    const server = await startControlServer(
      found,
      {
        fs: nodeControlFileSystem,
        channel: nodeDuplexChannel,
        randomToken: nodeProjectEntropy.randomToken,
      },
      {
        async status() {
          if (failStatus && registry.live !== null) throw new Error("attach status exploded");
          return CONTROL_ATTACHMENT_STATUS;
        },
        async attachAgent() {
          return controlGrant(registry);
        },
        rollbackAgent(request) {
          if (!registry.rollback(request)) throw new Error("expected exact grant rollback");
        },
        async detachAgent(request) {
          await registry.detach(request);
        },
      },
    );
    try {
      const failed = decodeProjectControlReply(
        await exchange(found.controlSocketPath, attachFrame()),
      );
      expect(failed.ok).toBe(false);
      expect(registry.live).toBeNull();
      failStatus = false;
      const recovered = decodeProjectControlReply(
        await exchange(found.controlSocketPath, attachFrame()),
      );
      expect(recovered.ok).toBe(true);
      if (!recovered.ok || recovered.result.kind !== "attachment")
        throw new Error("expected rolled-back grant to be attachable");
      expect(registry.live?.attachmentId).toBe(recovered.result.attachment.attachmentId);
    } finally {
      await server.close();
    }
  });

  it.each([
    [
      "unknown identity",
      () => unknownAgentConfigurationIdentity("/project/karst.config.json", "protocol", "files"),
      {
        code: "KST_UNKNOWN_AGENT_CONFIGURATION",
        path: "/project/karst.config.json",
        registry: "protocol",
        identity: "files",
      },
    ],
    [
      "invalid composition",
      () =>
        invalidAgentProtocolComposition(
          "/project/karst.config.json",
          "duplicate-tool-name",
          "shared_tool",
          ["patch", "files"],
        ),
      {
        code: "KST_DUPLICATE_AGENT_TOOL_NAME",
        path: "/project/karst.config.json",
        reason: "duplicate-tool-name",
        toolName: "shared_tool",
        protocolIds: ["files", "patch"],
      },
    ],
  ] as const)(
    "preserves the %s diagnostic on the revision-2 control wire",
    async (_label, diagnostic, expected) => {
      const found = await projectWithApp();
      const server = await startControlServer(found, controlDeps(), {
        status() {
          throw diagnostic();
        },
      });
      try {
        const reply = decodeProjectControlReply(
          await exchange(found.controlSocketPath, encodeProjectControlRequest()),
        );
        expect(reply).toMatchObject({ ok: false, error: expected });
        if (reply.ok) throw new Error("expected coded control refusal");
        expect(reply.error.code).not.toBe("KST_CONTROL_PROTOCOL_INVALID");
      } finally {
        await server.close();
      }
    },
  );

  it(
    "disconnects a backpressured response before draining operation holds on shutdown",
    { timeout: 15_000 },
    async () => {
      const found = await projectWithApp();
      const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
      let responseStarted = (): void => {};
      const blockedResponse = new Promise<void>((resolve) => {
        responseStarted = resolve;
      });
      const agent = await startTestAgentServer({
        project: found,
        dependencies: controlDeps(),
        attachment: registry,
        onDisconnect: () => undefined,
        createFrameWriter(socket) {
          const inner = new SocketFrameWriter(socket);
          let rejectBlocked: ((error: Error) => void) | undefined;
          return {
            send(envelope) {
              const message = envelope.message;
              if ("id" in message && !("method" in message) && message.id === 2) {
                responseStarted();
                return new Promise<void>((_resolve, reject) => {
                  rejectBlocked = reject;
                });
              }
              return inner.send(envelope);
            },
            close() {
              inner.close();
              const reject = rejectBlocked;
              rejectBlocked = undefined;
              reject?.(new Error("injected response backpressure released by disconnect"));
            },
          };
        },
      });
      try {
        const grant = registry.attach(ACCEPTED_HEAD);
        const live = await openAgent(agent.socketPath, grant.credential);
        expect(live.reply.ok).toBe(true);
        await initializeMcp(live.socket);
        sendMcp(live.socket, toolCall(2, "get_guidance"));
        await blockedResponse;

        const closed = waitForClose(live.socket);
        await agent.close();
        await closed;
        expect(registry.live).toBeNull();
      } finally {
        await agent.close().catch(() => undefined);
      }
    },
  );

  it("rolls back an attach grant when the control reply is not delivered", async () => {
    const found = await projectWithApp();
    const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
    let releaseStatus = (): void => {};
    const blocked = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    let holdStatus = true;
    const server = await startControlServer(found, controlDeps(), {
      async status() {
        if (holdStatus) await blocked;
        return CONTROL_ATTACHMENT_STATUS;
      },
      async attachAgent() {
        return controlGrant(registry);
      },
      rollbackAgent(request) {
        if (!registry.rollback(request)) throw new Error("expected exact grant rollback");
      },
      async detachAgent() {
        throw new Error("undelivered rollback must not use the fallible detach path");
      },
    });
    const socket = createConnection(found.controlSocketPath);
    socket.setNoDelay(true);
    const received: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => received.push(chunk));
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", () => resolve());
        socket.once("error", reject);
      });
      socket.end(attachFrame());
      await waitUntil(() => registry.live !== null, 2000, "attach did not grant");
      socket.destroy();
      holdStatus = false;
      releaseStatus();
      await waitUntil(
        () => registry.live === null,
        2000,
        "undelivered attach grant was not rolled back",
      );
      expect(Buffer.concat(received).byteLength).toBe(0);
      const recovered = decodeProjectControlReply(
        await exchange(found.controlSocketPath, attachFrame()),
      );
      expect(recovered.ok).toBe(true);
      if (!recovered.ok || recovered.result.kind !== "attachment")
        throw new Error("expected recovered attach");
      expect(registry.live?.attachmentId).toBe(recovered.result.attachment.attachmentId);
    } finally {
      holdStatus = false;
      releaseStatus();
      await server.close();
    }
  });

  it(
    "holds a new attach until an in-flight fenced operation drains, then detaches",
    { timeout: 15_000 },
    async () => {
      const found = await projectWithApp();
      const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
      let releaseWork = (): void => {};
      let settledCalls = 0;
      let entered = (): void => {};
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        releaseWork = resolve;
      });
      const control = await startControlServer(found, controlDeps(), {
        status: () => CONTROL_ATTACHMENT_STATUS,
        async attachAgent() {
          return controlGrant(registry);
        },
        rollbackAgent(request) {
          if (!registry.rollback(request)) throw new Error("expected exact grant rollback");
        },
        async detachAgent(request) {
          await registry.detach(request);
        },
      });
      const agent = await startTestAgentServer({
        project: found,
        dependencies: controlDeps(),
        attachment: registry,
        wrapSurface: holdSurfaceCall(
          pending,
          entered,
          () => undefined,
          () => {
            settledCalls += 1;
          },
        ),
        onDisconnect: () => undefined,
      });
      try {
        const grant = await attachGrant(found.controlSocketPath);
        const live = await openAgent(agent.socketPath, grant.attachment.credential);
        expect(live.reply.ok).toBe(true);
        await initializeMcp(live.socket);
        const resultPromise = receiveMcp(live.socket);
        sendMcp(live.socket, toolCall(2, "get_guidance"));
        await started;
        const detachPromise = exchange(
          found.controlSocketPath,
          detachFrame(grant.attachment.attachmentId, grant.attachment.credential),
        );
        await waitUntil(
          () => registry.live !== null && !registry.isLive(liveBound(registry)),
          2000,
          "detach did not mark the incarnation dying",
        );
        expect(settledCalls).toBe(0);
        expect(registry.attachmentIds).toEqual([grant.attachment.attachmentId]);
        releaseWork();
        const detached = decodeProjectControlReply(await detachPromise);
        expect(detached.ok).toBe(true);
        expect(settledCalls).toBe(1);
        expect(registry.live).toBeNull();
        expect(JSON.stringify((await resultPromise).message)).toContain("result");
      } finally {
        releaseWork();
        await agent.close().catch(() => undefined);
        await control.close().catch(() => undefined);
      }
    },
  );

  it.each([
    ["end", (socket: Socket) => socket.end()],
    ["destroy", (socket: Socket) => socket.destroy()],
  ] as const)(
    "keeps the exact incarnation held after socket %s until a fenced operation settles",
    async (_label, disconnect) => {
      const found = await projectWithApp();
      const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
      let releaseWork = (): void => {};
      let settledCalls = 0;
      let entered = (): void => {};
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        releaseWork = resolve;
      });
      const agent = await startTestAgentServer({
        project: found,
        dependencies: controlDeps(),
        attachment: registry,
        wrapSurface: holdSurfaceCall(
          pending,
          entered,
          () => undefined,
          () => {
            settledCalls += 1;
          },
        ),
        onDisconnect: () => undefined,
      });
      try {
        const grant = registry.attach(ACCEPTED_HEAD);
        const live = await openAgent(agent.socketPath, grant.credential);
        expect(live.reply.ok).toBe(true);
        await initializeMcp(live.socket);
        const bound = liveBound(registry);
        sendMcp(live.socket, toolCall(2, "get_guidance"));
        await started;
        disconnect(live.socket);
        await waitUntil(
          () => registry.live !== null && !registry.isLive(bound),
          2000,
          "disconnect did not retire the exact incarnation",
        );
        expect(settledCalls).toBe(0);
        expect(registry.live?.incarnation).toBe(bound.incarnation);
        expect(registry.attachmentIds).toEqual([grant.attachmentId]);
        releaseWork();
        await waitUntil(
          () => registry.live === null,
          2000,
          "disconnect released before the operation settled",
        );
        expect(settledCalls).toBe(1);
        // The drained grant stays held as a retired tombstone until its terminal detach.
        expect(registry.attachmentIds).toEqual([grant.attachmentId]);
        const successor = registry.attach(ACCEPTED_HEAD);
        expect(successor.attachmentId).not.toBe(grant.attachmentId);
        expect(registry.live?.incarnation).not.toBe(bound.incarnation);
      } finally {
        releaseWork();
        await agent.close().catch(() => undefined);
      }
    },
    15_000,
  );

  it(
    "rejects a duplicate outstanding tools/call id before a second dispatch",
    { timeout: 15_000 },
    async () => {
      const found = await projectWithApp();
      const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
      let releaseWork = (): void => {};
      let calls = 0;
      let entered = (): void => {};
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        releaseWork = resolve;
      });
      const agent = await startTestAgentServer({
        project: found,
        dependencies: controlDeps(),
        attachment: registry,
        wrapSurface: holdSurfaceCall(pending, entered, () => {
          calls += 1;
        }),
        onDisconnect: () => undefined,
      });
      try {
        const grant = registry.attach(ACCEPTED_HEAD);
        const live = await openAgent(agent.socketPath, grant.credential);
        expect(live.reply.ok).toBe(true);
        await initializeMcp(live.socket);
        const bound = liveBound(registry);
        sendMcp(live.socket, toolCall(2, "get_guidance"));
        await started;
        const closed = waitForClose(live.socket);
        sendMcp(live.socket, toolCall(2, "get_guidance"));
        await closed;
        await waitUntil(
          () => registry.live !== null && !registry.isLive(bound),
          2000,
          "duplicate id did not fail the attachment closed",
        );
        expect(calls).toBe(1);
        expect(registry.live?.incarnation).toBe(bound.incarnation);
        releaseWork();
        await waitUntil(
          () => registry.live === null,
          2000,
          "duplicate-id disconnect did not drain",
        );
        expect(calls).toBe(1);
      } finally {
        releaseWork();
        await agent.close().catch(() => undefined);
      }
    },
  );

  it.each([
    [
      "unknown protocol identity",
      JSON.stringify({
        ...CONFIGURATION,
        agent: { protocols: ["files"] },
      }),
      {
        inspect: {
          code: "KST_UNKNOWN_AGENT_CONFIGURATION",
          fault: "user",
          repair: {
            id: "select-registered-agent-configuration",
            params: { registry: "protocol", identity: "files" },
          },
        },
        attach: {
          code: "KST_UNKNOWN_AGENT_CONFIGURATION",
          registry: "protocol",
          identity: "files",
        },
      },
    ],
    [
      "unknown instruction-set identity",
      JSON.stringify({
        ...CONFIGURATION,
        agent: { protocols: ["patch"], instructionSet: ["concise"] },
      }),
      {
        inspect: {
          code: "KST_UNKNOWN_AGENT_CONFIGURATION",
          fault: "user",
          repair: {
            id: "select-registered-agent-configuration",
            params: { registry: "instruction-set", identity: "concise" },
          },
        },
        attach: {
          code: "KST_UNKNOWN_AGENT_CONFIGURATION",
          registry: "instruction-set",
          identity: "concise",
        },
      },
    ],
    [
      "malformed JSON",
      "{",
      {
        inspect: {
          code: "KST_CONFIGURATION_INVALID",
          fault: "user",
          repair: {
            id: "fix-karst-configuration",
            params: { reason: "malformed-json" },
          },
        },
        attach: { code: "KST_CONFIGURATION_INVALID", reason: "malformed-json" },
      },
    ],
  ] as const)(
    "reports and refuses live %s without changing startup authority",
    async (_label, body, expected) => {
      const found = await projectWithApp();
      const startup = testCompositionMaterial(found);
      await writeFile(found.configurationPath, `${body}\n`, "utf8");
      const server = await startControlServer(found, controlDeps(), {
        async status() {
          const drift = await inspectProjectConfigurationDrift({
            project: found,
            startup,
          });
          return Object.freeze({
            ...PROJECT_FOUNDATION_STATUS,
            configuration: drift.status,
            diagnostics: Object.freeze("diagnostic" in drift ? [drift.diagnostic] : []),
          });
        },
        async attachAgent() {
          const drift = await inspectProjectConfigurationDrift({
            project: found,
            startup,
          });
          if ("error" in drift) throw drift.error;
          throw new Error("expected invalid configuration drift");
        },
        rollbackAgent() {},
      });
      try {
        const inspected = decodeProjectControlReply(
          await exchange(found.controlSocketPath, encodeProjectControlRequest()),
        );
        if (!inspected.ok || inspected.result.kind !== "inspect")
          throw new Error("expected inspect result");
        expect(inspected.result.status).toMatchObject({
          configuration: { state: "invalid", activeDigest: startup.startup.digest },
          agent: { kind: "none" },
          diagnostics: [
            expect.objectContaining({
              ...expected.inspect,
              repair: {
                ...expected.inspect.repair,
                params: {
                  ...expected.inspect.repair.params,
                  path: found.configurationPath,
                },
              },
            }),
          ],
        });
        const refused = decodeProjectControlReply(
          await exchange(found.controlSocketPath, attachFrame()),
        );
        expect(refused).toEqual(
          expect.objectContaining({
            ok: false,
            error: expect.objectContaining({
              ...expected.attach,
              ...(expected.attach.code === "KST_UNKNOWN_AGENT_CONFIGURATION"
                ? { path: found.configurationPath }
                : {}),
            }),
          }),
        );
        expect(startup.startup.configuration).toEqual(boundConfiguration(found.configuration));
      } finally {
        await server.close();
      }
    },
  );

  it("reports and refuses an injected colliding protocol population with KST_DUPLICATE_AGENT_TOOL_NAME protocolIds and full repair", async () => {
    const found = await projectWithApp();
    const startup = testCompositionMaterial(found);
    const collidingFiles = Object.freeze({
      id: "files",
      toolSpecs: Object.freeze([
        Object.freeze({
          name: "apply_patch",
          description: "Injected colliding files adapter.",
          inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
        }),
      ]),
      createSurface() {
        throw new Error("collision drift must not bind a surface");
      },
    });
    const resolveColliding = createProjectAgentCompositionMaterialResolver({
      protocols: createProtocolRegistry([patchProtocolDefinition, collidingFiles]),
      instructionSets: createInstructionSetRegistry({
        options: [],
        sets: [withProtocolRules("files", "Use the colliding files adapter only in tests.")],
      }),
    });
    await writeFile(
      found.configurationPath,
      `${JSON.stringify({
        ...CONFIGURATION,
        agent: { protocols: ["files", "patch"] },
      })}\n`,
      "utf8",
    );
    const server = await startControlServer(found, controlDeps(), {
      async status() {
        const drift = await inspectProjectConfigurationDrift({
          project: found,
          startup,
          resolveMaterial: resolveColliding,
        });
        return Object.freeze({
          ...PROJECT_FOUNDATION_STATUS,
          configuration: drift.status,
          diagnostics: Object.freeze("diagnostic" in drift ? [drift.diagnostic] : []),
        });
      },
      async attachAgent() {
        const drift = await inspectProjectConfigurationDrift({
          project: found,
          startup,
          resolveMaterial: resolveColliding,
        });
        if ("error" in drift) throw drift.error;
        throw new Error("expected invalid configuration drift");
      },
      rollbackAgent() {},
    });
    try {
      const inspected = decodeProjectControlReply(
        await exchange(found.controlSocketPath, encodeProjectControlRequest()),
      );
      if (!inspected.ok || inspected.result.kind !== "inspect")
        throw new Error("expected inspect result");
      expect(inspected.result.status).toMatchObject({
        configuration: { state: "invalid", activeDigest: startup.startup.digest },
        diagnostics: [
          expect.objectContaining({
            code: "KST_DUPLICATE_AGENT_TOOL_NAME",
            fault: "user",
            repair: {
              id: "select-compatible-agent-protocols",
              params: {
                path: found.configurationPath,
                reason: "duplicate-tool-name",
                toolName: "apply_patch",
                protocols: ["files", "patch"],
              },
            },
          }),
        ],
      });
      if (!inspected.ok || inspected.result.kind !== "inspect")
        throw new Error("expected inspect success with invalid configuration");
      const composition = inspected.result.status.diagnostics.find(
        (row) => row.code === "KST_DUPLICATE_AGENT_TOOL_NAME",
      );
      expect(Object.isFrozen(composition?.repair?.params.protocols)).toBe(true);

      const refused = decodeProjectControlReply(
        await exchange(found.controlSocketPath, attachFrame()),
      );
      expect(refused).toEqual(
        expect.objectContaining({
          ok: false,
          error: {
            code: "KST_DUPLICATE_AGENT_TOOL_NAME",
            path: found.configurationPath,
            reason: "duplicate-tool-name",
            toolName: "apply_patch",
            protocolIds: ["files", "patch"],
          },
        }),
      );
      if (refused.ok) throw new Error("expected attach refusal");
      expect(
        Object.isFrozen((refused.error as { readonly protocolIds: readonly string[] }).protocolIds),
      ).toBe(true);
      expect(startup.startup.configuration).toEqual(boundConfiguration(found.configuration));
    } finally {
      await server.close();
    }
  });

  it("keeps startup artifacts on valid restart-required drift resolved by injected test registries", async () => {
    const found = await projectWithApp();
    const startup = testCompositionMaterial(found);
    const filesProtocol = Object.freeze({
      id: "files",
      toolSpecs: Object.freeze([
        Object.freeze({
          name: "read_project_file",
          description: "Read one project file in the injected future protocol.",
          inputSchema: Object.freeze({ type: "object", additionalProperties: false }),
        }),
      ]),
      createSurface() {
        throw new Error("drift resolution must not bind the observed future surface");
      },
    });
    const resolveDriftMaterial = createProjectAgentCompositionMaterialResolver({
      protocols: createProtocolRegistry([patchProtocolDefinition, filesProtocol]),
      instructionSets: createInstructionSetRegistry({
        options: [],
        sets: [withProtocolRules("files", "Use read_project_file only for project files.")],
      }),
    });
    const service = await start(found, {
      configurationDriftMaterialResolver: resolveDriftMaterial,
    });
    const before = await service.status();
    await writeFile(
      found.configurationPath,
      `${JSON.stringify({
        ...CONFIGURATION,
        agent: { protocols: ["files", "patch"] },
      })}\n`,
      "utf8",
    );

    const attached = await attachGrant(service.controlSocketPath);
    const activeDigest = before.configuration.activeDigest;
    expect(attached.status).toMatchObject({
      session: before.session,
      application: before.application,
      promotion: before.promotion,
      configuration: {
        state: "restart-required",
        activeDigest,
        observedDigest: expect.not.stringMatching(activeDigest),
      },
    });
    expect(attached.attachment.protocolIds).toEqual(["patch"]);
    expect(attached.attachment.instructionSet).toEqual([]);
    expect(attached.attachment.manifest).toEqual(startup.manifest);
    expect(attached.attachment.manifestDigest).toBe(startup.composedPrompt.manifestDigest);
    expect(attached.attachment.manifest.tools.map((tool) => tool.name)).not.toContain(
      "read_project_file",
    );
  });

  it("refuses consume and drops an unconsumed grant when the agent server closes", async () => {
    const found = await projectWithApp();
    const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
    const agent = await startTestAgentServer({
      project: found,
      dependencies: controlDeps(),
      attachment: registry,
      onDisconnect: () => undefined,
    });
    const grant = registry.attach(ACCEPTED_HEAD);
    expect(registry.live?.consumed).toBe(false);
    await agent.close();
    expect(registry.live).toBeNull();
    expect(isHeld(caught(() => registry.attach(ACCEPTED_HEAD)))).toBe(true);
    const consumed = caught(() => registry.consume(grant.credential));
    expect(
      isProjectDiagnosticError(consumed) && consumed.code === "KST_AGENT_ATTACHMENT_REFUSED",
    ).toBe(true);
  });

  it("rejects a new attach once shutdown stops control admission", async () => {
    const found = await projectWithApp();
    const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
    let releaseStatus = (): void => {};
    const blocked = new Promise<void>((resolve) => {
      releaseStatus = resolve;
    });
    let holdStatus = true;
    const server = await startControlServer(found, controlDeps(), {
      async status() {
        if (holdStatus) await blocked;
        return CONTROL_ATTACHMENT_STATUS;
      },
      async attachAgent() {
        return controlGrant(registry);
      },
      rollbackAgent(request) {
        if (!registry.rollback(request)) throw new Error("expected exact grant rollback");
      },
      async detachAgent(request) {
        await registry.detach(request);
      },
    });
    const socket = createConnection(found.controlSocketPath);
    socket.setNoDelay(true);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once("connect", () => resolve());
        socket.once("error", reject);
      });
      socket.end(attachFrame());
      await waitUntil(() => registry.live !== null, 2000, "attach did not grant before close");
      registry.stop();
      const closing = server.close();
      await new Promise((resolve) => setTimeout(resolve, 25));
      holdStatus = false;
      releaseStatus();
      await closing;
      await waitUntil(
        () => registry.live === null,
        2000,
        "close did not roll back the in-flight attach",
      );
      expect(isHeld(caught(() => registry.attach(ACCEPTED_HEAD)))).toBe(true);
      await expect(exchange(found.controlSocketPath, attachFrame())).rejects.toMatchObject({
        code: expect.stringMatching(/ENOENT|ECONNREFUSED/),
      });
    } finally {
      holdStatus = false;
      releaseStatus();
      await server.close().catch(() => undefined);
    }
  });

  it("rolls back an oversized attachment grant before its refusal reply, and admits the next attach", async () => {
    // project-control-status.test.ts proves the reply codec's exact 1 MiB bound and one-over refusal.
    const found = await projectWithApp();
    const registry = createAgentAttachmentRegistry(join(found.socketsDirectory, "agent.sock"));
    let mode: "over" | "small" = "over";
    let rolledBack: { attachmentId: string; credential: string } | undefined;
    const events: string[] = [];
    const server = await startControlServer(found, controlDeps(), {
      status: () => CONTROL_ATTACHMENT_STATUS,
      async attachAgent() {
        const grant = controlGrant(registry);
        if (mode === "small") return grant;
        const prompt = "x".repeat(PROJECT_CONTROL_ATTACHMENT_REPLY_MAX_BYTES);
        return Object.freeze({
          ...grant,
          prompt,
          promptDigest: digestAgentPromptBytes(prompt),
          promptSections: Object.freeze([Object.freeze({ id: "test", byteLength: prompt.length })]),
        });
      },
      rollbackAgent(request) {
        events.push("rollback");
        expect(registry.live).toMatchObject(request);
        expect(registry.live?.consumed).toBe(false);
        if (!registry.rollback(request)) throw new Error("expected exact oversized-grant rollback");
        rolledBack = request;
      },
    });
    try {
      const refusedBytes = await exchange(server.socketPath, attachFrame());
      events.push("reply-received");
      const refused = decodeProjectControlReply(refusedBytes);
      expect(refused).toMatchObject({
        ok: false,
        error: { code: "KST_CONTROL_PROTOCOL_INVALID", reason: "oversized-frame" },
      });
      expect(events).toEqual(["rollback", "reply-received"]);
      expect(rolledBack).toEqual(
        expect.objectContaining({
          attachmentId: expect.stringMatching(/^paa1_/u),
          credential: expect.any(String),
        }),
      );
      expect(registry.live).toBeNull();

      mode = "small";
      const accepted = decodeProjectControlReply(await exchange(server.socketPath, attachFrame()));
      expect(accepted).toMatchObject({
        ok: true,
        result: { kind: "attachment", attachment: { prompt: "test prompt" } },
      });
      expect(registry.live?.consumed).toBe(false);
    } finally {
      registry.clear();
      await server.close();
    }
  });

  it("matches an independently constructed MCP framing byte oracle", () => {
    const envelope = {
      revision: 1,
      kind: "jsonrpc",
      message: { jsonrpc: "2.0", id: 7, method: "tools/list", params: {} },
    } as const;
    const oracleBody = Buffer.from(
      '{"kind":"jsonrpc","message":{"id":7,"jsonrpc":"2.0","method":"tools/list","params":{}},"revision":1}',
      "utf8",
    );
    const oracleHeader = Buffer.alloc(4);
    oracleHeader.writeUInt32BE(oracleBody.byteLength, 0);
    const oracleFrame = Buffer.concat([oracleHeader, oracleBody]);

    expect(encodeProjectMcpSocketFrame(envelope)).toEqual(oracleFrame);
    const decoder = new ProjectMcpFrameDecoder();
    expect(decoder.push(oracleFrame)).toEqual([envelope]);
    decoder.finish();
  });
});
