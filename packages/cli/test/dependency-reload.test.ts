/**
 * Dependency changes end to end: in a pnpm and
 * an npm project made by `karst create`, the product agent's `dependency_*` tools add `p-limit`
 * (with one new transitive name, `yocto-queue`), which the project then uses on client and server,
 * update it (pnpm) and remove it, while the service keeps running and the agent's session stays
 * attached.
 * Under `packages.approval: "explicit"` a new package name waits for `karst confirm` and a
 * version-only update does not; a declined change and one superseded while it waits install nothing;
 * an install script is skipped with KST_INSTALL_SCRIPT_SKIPPED; a change admission refuses and a restore that changes
 * dependency files both leave a serving install.
 *
 * Real package managers resolve against the npm registry; the project's `karst` is the checkout's
 * source runtime, archived as the local release, and the service runs from the checkout as
 * `karst-source --project-runtime` runs it. The archive ships the runtime's prepared library
 * partition where a release ships its own, and the project is created with that partition's
 * closure pins, so the service serves the shipped partition as an installed release does and no
 * dependency change compiles one.
 */
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import {
  createProjectActivityBus,
  nodeProjectRootFileSystem,
  validateProjectRoot,
  type ProjectActivityEventV1,
} from "@karst/project-service";
import { checkAcceptedLockfile } from "@karst/project-service/project-dependencies";
import {
  decodeProjectAgentHandshakeReply,
  decodeProjectControlReply,
  encodeProjectAgentHandshake,
  encodeProjectControlRequest,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
} from "@karst/project-service/control-protocol";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import {
  encodeProjectMcpSocketFrame,
  ProjectMcpFrameDecoder,
} from "@karst/project-service/mcp-framing";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "@karst/project-service/node-project-service";
import type { DependencyChangeResultV2 } from "@karst/authoring-surface/dependency-change-contract";
import { nodeDuplexChannel } from "@karst/os/node";
import { afterAll, beforeAll, describe, it, type ExpectStatic } from "vitest";

import { nodeCreateDependencies, runCreate } from "../src/create.js";
import { confirmProjectControl } from "../src/project/control-client.js";
import {
  sourceRuntimeRelease,
  type SourceRuntimeRelease,
} from "./helpers/source-runtime-release.js";

const SERVE_TIMEOUT_MS = 240_000;

const FIRST = "7.3.2";
const NEXT = "7.3.3";
/** core-js runs a postinstall script; strict script policy off skips it. */
const SCRIPTED = "core-js@3.38.1";

const ROUTE = `import { limitFunction } from "p-limit";
export function GET() {
  return { limited: typeof limitFunction(async () => 1, { concurrency: 2 }) };
}
`;
const APP = `import { limitFunction } from "p-limit";
import "./app.css";

export default function App() {
  return <main>p-limit {typeof limitFunction}</main>;
}
`;
/**
 * Text of `p-limit`'s module in the page's modules (its concurrency error). The module names no
 * release version, so the installed and locked versions name the update.
 */
const PACKAGE_CLIENT = "to be a number from 1 and up";
const PLAIN_APP = `import "./app.css";

export default function App() {
  return <main>plain</main>;
}
`;

let parent: string;
let release: SourceRuntimeRelease;

beforeAll(async () => {
  parent = await mkdtemp(join(tmpdir(), "karst-dependency-transaction-"));
  // The checkout's source runtime is a complete `karst` package; archive it as the local release.
  release = await sourceRuntimeRelease(parent);
}, 900_000);

afterAll(async () => {
  // KARST_KEEP_DEPENDENCY_RELOAD=1 keeps the projects and their `.karst/logs` for diagnosis.
  if (parent !== undefined && process.env.KARST_KEEP_DEPENDENCY_RELOAD !== "1") {
    await rm(parent, { recursive: true, force: true });
  }
});

async function create(name: string, manager: "pnpm" | "npm"): Promise<string> {
  const output: string[] = [];
  const code = await runCreate([name, manager === "pnpm" ? "--use-pnpm" : "--use-npm"], {
    ...nodeCreateDependencies({
      releaseVersion: release.version,
      lifecycleScripts: release.lifecycleScripts,
      closurePins: release.pins,
    }),
    cwd: parent,
    interactive: false,
    registryUrl: "",
    localRelease: release,
    warmReleaseCompileCache: async () => undefined,
    prompts: {
      projectName: async () => name,
      intro: () => undefined,
      resolvedConfiguration: () => undefined,
      withProgress: (task) => task(),
      nextSteps: () => undefined,
      cancelled: (message) => output.push(message),
    },
    io: { out: (message) => output.push(message), error: (message) => output.push(message) },
  });
  if (code !== 0) throw new Error(`karst create ${manager} exited ${code}:\n${output.join("\n")}`);
  const root = join(parent, name);
  // A Router-less app under explicit pages, as the journey replaces `src/app.tsx`: the starter's
  // file-pages Router and its page go. An HTTP route file and the approval this journey exercises.
  await rm(join(root, "src/router.ts"));
  await rm(join(root, "src/routes/index.tsx"));
  await writeFile(join(root, "src/app.tsx"), PLAIN_APP);
  const configPath = join(root, "karst.config.json");
  const config = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        ...config,
        routing: { directory: "src/routes", pages: "explicit" },
        packages: { approval: "explicit" },
      },
      null,
      2,
    )}\n`,
  );
  return root;
}

interface Agent {
  call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; text: string; value?: Record<string, unknown> }>;
  close(): void;
}

async function control(root: string, request: Record<string, unknown>) {
  const path = (await validateProjectRoot(root, nodeProjectRootFileSystem)).controlSocketPath;
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    socket.once("connect", () =>
      socket.end(
        encodeProjectControlRequest({
          protocol: PROJECT_CONTROL_PROTOCOL,
          revision: PROJECT_CONTROL_REVISION,
          ...request,
        } as Parameters<typeof encodeProjectControlRequest>[0]),
      ),
    );
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  return decodeProjectControlReply(bytes);
}

/** A development agent attached through the control socket, speaking MCP on the agent socket. */
async function attachAgent(root: string, service: RunningNodeProjectService): Promise<Agent> {
  const attached = await control(root, { method: "attach-agent" });
  if (!attached.ok || attached.result.kind !== "attachment")
    throw new Error(`attach failed: ${JSON.stringify(attached)}`);
  const socket: Socket = createConnection(service.agentSocketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const decoder = new ProjectMcpFrameDecoder();
  const queued: JSONRPCMessage[] = [];
  const waiting: ((message: JSONRPCMessage) => void)[] = [];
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
  socket.write(encodeProjectAgentHandshake(attached.result.attachment.credential));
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
    socket.write(encodeProjectMcpSocketFrame({ revision: 1, kind: "jsonrpc", message }));
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "dependency-journey", version: "0.0.0" },
    },
  });
  const initialized = await receive();
  if (!("result" in initialized))
    throw new Error(`MCP initialize failed: ${JSON.stringify(initialized)}`);
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  let nextId = 2;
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
            "io.karst/attachment": { revision: 1, client: "other", key: "dependency-journey" },
          },
        },
      });
      let result: JSONRPCMessage;
      do result = await receive();
      while (!("id" in result) || result.id !== id);
      if (!("result" in result)) throw new Error(`MCP tool failed: ${JSON.stringify(result)}`);
      const body = result.result as { content?: { text?: string }[]; isError?: boolean };
      const text = body.content?.[0]?.text ?? "";
      let value: Record<string, unknown> | undefined;
      try {
        value = JSON.parse(text) as Record<string, unknown>;
      } catch {
        /* plain-text error content */
      }
      return { isError: body.isError === true, text, ...(value === undefined ? {} : { value }) };
    },
  });
}

interface Running {
  readonly root: string;
  readonly service: RunningNodeProjectService;
  readonly events: ProjectActivityEventV1[];
}

async function start(root: string, browserPort?: number): Promise<Running> {
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  const activity = createProjectActivityBus();
  const events: ProjectActivityEventV1[] = [];
  activity.subscribe((event) => {
    events.push(event);
  });
  // A pnpm project links `karst`; the child entry is named by its real path, as `karst-source` does.
  const runtime = realpathSync(join(root, "node_modules/karst"));
  const service = await startNodeProjectService(
    project,
    {
      browserPort: browserPort ?? (await reserveLoopbackPort()),
      activity,
    },
    {
      observeDependencyChanges: { quietMs: 500, auditMs: 5_000 },
      installedAuthorityRoot: root,
      serverHostChildEntryPath: join(runtime, "dist/project-service-host-child.js"),
      pgliteWorkerEntryPath: join(runtime, "dist/pglite-worker.js"),
      localProcessReadinessTimeoutMs: 90_000,
    },
  );
  return { root, service, events };
}

/** Wait until `seq` is served, confirming a patch that asks for it; returns the served selector. */
async function served(running: Running, seq: number) {
  const project = await validateProjectRoot(running.root, nodeProjectRootFileSystem);
  let last = "";
  const deadline = Date.now() + SERVE_TIMEOUT_MS;
  for (;;) {
    const status = await running.service.status();
    last = JSON.stringify({
      delivery: status.delivery,
      diagnostics: status.diagnostics,
      bindingPhase: status.bindingPhase,
      bindingMode: status.bindingMode,
      confirmation: status.confirmation,
      saved: status.saved,
      events: running.events.slice(-12),
    });
    if (
      status.bindingPhase === "awaiting-confirmation" &&
      status.confirmation.kind === "required"
    ) {
      await confirmProjectControl(project, nodeDuplexChannel, status.confirmation.patchId);
    }
    const delivery = status.delivery as {
      kind: string;
      acceptedRevisionId?: string;
      acceptedRecordId?: string;
      acceptedHead?: { seq: number };
    };
    if (delivery.kind === "served" && (delivery.acceptedHead?.seq ?? -1) >= seq) {
      // The service runs from the checkout, which has no release metadata, so it skips the release
      // check an installed release runs on every dependency read. Run it here: the served tree
      // holds the versions the shipped partition was compiled from.
      const lockfiles: Record<string, Uint8Array> = {};
      for (const name of ["pnpm-lock.yaml", "package-lock.json"]) {
        if (existsSync(join(running.root, name)))
          lockfiles[name] = await readFile(join(running.root, name));
      }
      const checked = checkAcceptedLockfile(lockfiles, release.checked);
      if (!checked.ok)
        throw new Error(`seq ${seq} fails the release check: ${JSON.stringify(checked)}`);
      // The pair `karst create` wrote and each install keeps, so no install refuses
      // KST_RELEASE_ARCHIVE_MISMATCH: the lock's `karst` integrity is its archive's.
      if (checked.karstArchiveIntegrity !== release.integrity)
        throw new Error(
          `seq ${seq} locks karst at ${String(checked.karstArchiveIntegrity)}, not its archive's ${release.integrity}`,
        );
      return {
        acceptedRevisionId: delivery.acceptedRevisionId!,
        acceptedRecordId: delivery.acceptedRecordId!,
      };
    }
    if (Date.now() > deadline) throw new Error(`seq ${seq} not served: ${last}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function route(running: Running): Promise<number> {
  return (
    await fetch(new URL("/api/limit", running.service.browserUrl), {
      headers: { accept: "application/json" },
    })
  ).status;
}

/** The text of the client modules the page loads: the page, its import map and the same-origin modules they import. */
async function clientText(running: Running): Promise<string> {
  const origin = new URL(running.service.browserUrl).origin;
  const seen = new Set<string>();
  const queue = [running.service.browserUrl];
  let text = "";
  while (queue.length > 0 && seen.size < 600) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    const response = await fetch(url);
    if (!response.ok) continue;
    const body = await response.text();
    text += body;
    const references = [
      ...body.matchAll(/(?:src|href)="([^"]+)"/gu),
      ...body.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+\.m?js[^"']*)["']/gu),
      ...body.matchAll(/"((?:\/|\.\.?\/)[^"\s]+\.m?js)"/gu),
    ];
    for (const [, reference] of references) {
      const next = new URL(reference!, url);
      if (next.origin === origin && !seen.has(next.href)) queue.push(next.href);
    }
  }
  return text;
}

/** Decline a held change from Helm's route, as the panel's Decline control does. */
async function helmDecline(running: Running, changeId: string): Promise<Response> {
  const page = await (
    await fetch(running.service.browserUrl, { headers: { accept: "text/html" } })
  ).text();
  const clientId = /"browserClientId":"(pbc1_[0-9a-f]{32})"/u.exec(page)?.[1];
  if (clientId === undefined) throw new Error("the shell document names no browser client");
  const origin = new URL(running.service.browserUrl).origin;
  return await fetch(new URL("/__karst/dependencies/commands", origin), {
    method: "POST",
    body: JSON.stringify({ kind: "decline", changeId }),
    headers: { origin, "content-type": "application/json", "x-karst-project-client": clientId },
  });
}

const installedVersion = async (root: string, name: string) =>
  existsSync(join(root, "node_modules", name, "package.json"))
    ? (
        JSON.parse(await readFile(join(root, "node_modules", name, "package.json"), "utf8")) as {
          version: string;
        }
      ).version
    : null;
const dependencyFiles = async (root: string, kind: "pnpm" | "npm") => [
  await readFile(join(root, "package.json"), "utf8"),
  await readFile(join(root, kind === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json"), "utf8"),
];

/** One manager's journey; `expect` is its test's own, as the journeys run concurrently. */
async function journey(name: string, kind: "pnpm" | "npm", expect: ExpectStatic): Promise<void> {
  const root = await create(name, kind);
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  let running = await start(root);
  let agent: Agent | undefined;
  const change = async (tool: string, args: Record<string, unknown>) => {
    const reply = await agent!.call(tool, args);
    expect(reply.isError, reply.text).toBe(false);
    return reply.value as unknown as DependencyChangeResultV2;
  };
  const confirm = async (changeId: string) => {
    const confirmed = await confirmProjectControl(project, nodeDuplexChannel, changeId);
    expect(confirmed.outcome.kind).toBe("dependency-change");
    return (confirmed.outcome as { result: DependencyChangeResultV2 }).result;
  };
  /** One complete source change through the agent's Patch tool; the agent holds the writer. */
  const patch = async (envelope: string) => {
    // Dependency revisions move the project basis; the agent reads what it edits first.
    const paths = [...envelope.matchAll(/^\*\*\* (?:Update|Delete) File: (\S+)$/gmu)].map(
      (match) => ({ path: match[1]! }),
    );
    if (paths.length > 0) {
      const read = await agent!.call("source_read", { selections: paths });
      expect(read.isError, read.text).toBe(false);
    }
    const saved = await agent!.call("apply_patch", { patch: envelope });
    expect(saved.value?.status, saved.text).toBe("saved");
  };
  const lines = (source: string, prefix: string) =>
    source
      .replace(/\n$/u, "")
      .split("\n")
      .map((line) => `${prefix}${line}`)
      .join("\n");
  const replaceApp = async (next: string) =>
    patch(
      `*** Begin Patch\n*** Update File: src/app.tsx\n@@\n${lines(
        await readFile(join(root, "src/app.tsx"), "utf8"),
        "-",
      )}\n${lines(next, "+")}\n*** End Patch\n`,
    );
  // The agent's session and Helm's origin outlive every dependency change.
  const sessionAlive = async () => {
    const history = await agent!.call("read_history", { query: { kind: "status" } });
    expect(history.isError, history.text).toBe(false);
    expect(
      (await fetch(running.service.browserUrl, { headers: { accept: "text/html" } })).status,
    ).toBe(200);
  };
  // The npm journey runs the steps whose manager commands, lockfile reading or script detection
  // differ, and stops after the removal. It skips the update (npm runs the add's `install <spec>`),
  // the restore (the decline's and refusal's reinstall) and the restart (no manager runs).
  const full = kind === "pnpm";
  /** The latest accepted revision's sequence. */
  let head = 0;
  let version = FIRST;
  try {
    await served(running, head);
    const port = Number(new URL(running.service.browserUrl).port);
    agent = await attachAgent(root, running.service);

    // A new package name waits for a human; `karst confirm` installs it in place.
    const held = await change("dependency_add", { name: "p-limit", range: FIRST });
    expect(held.outcome).toBe("confirmation-required");
    expect(held.newPackages.map((row) => row.name)).toEqual(["p-limit", "yocto-queue"]);
    expect(held.newPackages.find((row) => row.name === "p-limit")).toMatchObject({
      versions: [FIRST],
    });
    expect((await running.service.status()).confirmation).toEqual({
      kind: "dependency-change",
      operationId: held.changeId,
    });
    expect(await installedVersion(root, "p-limit")).toBeNull();
    const added = await confirm(held.changeId);
    expect(added, JSON.stringify(added)).toMatchObject({
      outcome: "accepted",
      origin: "add",
      diagnostics: [],
    });
    expect(await installedVersion(root, "p-limit")).toBe(FIRST);
    await served(running, ++head);
    expect(Number(new URL(running.service.browserUrl).port)).toBe(port);
    await sessionAlive();

    // The new tree types and serves an import of the added package, on client and server.
    await patch(
      `*** Begin Patch\n*** Add File: src/routes/api/limit.ts\n${lines(ROUTE, "+")}\n*** End Patch\n`,
    );
    await replaceApp(APP);
    head += 2;
    await served(running, head);
    expect(await route(running)).toBe(200);
    expect((await clientText(running)).includes(PACKAGE_CLIENT)).toBe(true);
    expect((await running.service.status()).diagnostics).toEqual([]);

    // A version-only update adds no package name, so it does not ask.
    let restoreTarget: Awaited<ReturnType<typeof served>> | undefined;
    if (full) {
      const updated = await change("dependency_update", { name: "p-limit", range: NEXT });
      expect(updated, JSON.stringify(updated)).toMatchObject({
        outcome: "accepted",
        origin: "update",
      });
      version = NEXT;
      expect(await installedVersion(root, "p-limit")).toBe(version);
      restoreTarget = await served(running, ++head);
      expect(await route(running)).toBe(200);
      expect((await clientText(running)).includes(PACKAGE_CLIENT)).toBe(true);
      await sessionAlive();
    }

    // An unreviewed install script is skipped with a coded warning.
    const scripted = await change("dependency_add", {
      name: "core-js",
      range: SCRIPTED.split("@")[1],
    });
    expect(scripted.outcome).toBe("confirmation-required");
    const withScript = await confirm(scripted.changeId);
    expect(withScript.outcome).toBe("accepted");
    expect(withScript.warnings).toContainEqual(
      expect.objectContaining({ code: "KST_INSTALL_SCRIPT_SKIPPED" }),
    );
    await served(running, ++head);

    // A change superseded while it waits and a declined one install nothing. Both names are new:
    // none is in the created tree (`filesystem-routing` brings `is-number`).
    const before = await dependencyFiles(root, kind);
    const first = await change("dependency_add", { name: "left-pad" });
    const second = await change("dependency_add", { name: "leven" });
    expect([first.outcome, second.outcome]).toEqual([
      "confirmation-required",
      "confirmation-required",
    ]);
    await expect(
      confirmProjectControl(project, nodeDuplexChannel, first.changeId),
    ).rejects.toThrow();
    const declined = await helmDecline(running, second.changeId);
    expect(declined.status).toBe(200);
    expect(await declined.json()).toMatchObject({ outcome: "declined" });
    expect(await dependencyFiles(root, kind)).toEqual(before);
    expect([
      await installedVersion(root, "left-pad"),
      await installedVersion(root, "leven"),
    ]).toEqual([null, null]);

    // Admission refuses removing a package the source imports; the kept install keeps serving.
    const refused = await change("dependency_remove", { name: "p-limit" });
    expect(refused.outcome).toBe("refused");
    expect(refused.diagnostics[0]).toMatchObject({
      code: "KST_DEPENDENCY_CHANGE_ADMISSION_FAILED",
    });
    expect(await dependencyFiles(root, kind)).toEqual(before);
    expect(await installedVersion(root, "p-limit")).toBe(version);
    await served(running, head);
    expect(await route(running)).toBe(200);

    // Without its imports the package is removed.
    await patch(
      `*** Begin Patch\n*** Delete File: src/routes/api/limit.ts\n*** Update File: src/app.tsx\n@@\n${lines(
        APP,
        "-",
      )}\n${lines(PLAIN_APP, "+")}\n*** End Patch\n`,
    );
    await served(running, ++head);
    expect((await clientText(running)).includes(PACKAGE_CLIENT)).toBe(false);
    const removed = await change("dependency_remove", { name: "p-limit" });
    expect(removed, JSON.stringify(removed)).toMatchObject({
      outcome: "accepted",
      origin: "remove",
    });
    expect(await installedVersion(root, "p-limit")).toBeNull();
    await served(running, ++head);
    await sessionAlive();
    if (restoreTarget === undefined) return;

    // Restoring the revision that used p-limit installs its dependency files first.
    const restored = await agent.call("restore_revision", {
      operationId: "restore-p-limit",
      target: { kind: "revision", selector: restoreTarget },
    });
    expect(restored.isError, restored.text).toBe(false);
    await served(running, ++head);
    expect(await installedVersion(root, "p-limit")).toBe(NEXT);
    expect(await installedVersion(root, "core-js")).toBeNull();
    expect(await route(running)).toBe(200);
    expect((await clientText(running)).includes(PACKAGE_CLIENT)).toBe(true);
    expect((await running.service.status()).diagnostics).toEqual([]);
    await sessionAlive();

    // A restart serves the same accepted state without another dependency revision.
    agent.close();
    agent = undefined;
    await running.service.close();
    running = await start(root, port);
    await served(running, head);
    expect(await route(running)).toBe(200);
    expect(
      ((await running.service.status()).delivery as { acceptedHead: { seq: number } }).acceptedHead
        .seq,
    ).toBe(head);
    expect(
      running.events.filter(
        (event) => event.kind === "dependency-change" && event.outcome === "accepted",
      ),
    ).toEqual([]);
  } finally {
    agent?.close();
    await running.service.close();
  }
}

// The journeys share nothing but the packed release: each manager's installs and registry requests
// overlap the other's service work.
describe.concurrent("dependency changes run as transactions in the running service", () => {
  it("pnpm project", { timeout: 2_400_000 }, ({ expect }) => journey("pnpm-app", "pnpm", expect));
  it("npm project", { timeout: 2_400_000 }, ({ expect }) => journey("npm-app", "npm", expect));
});
