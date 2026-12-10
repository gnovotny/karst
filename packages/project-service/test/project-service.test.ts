import { createConnection, createServer, type Server } from "node:net";
import type { ChannelServer } from "@karst/os";
import { nodeDuplexChannel } from "@karst/os/node";
import { once } from "node:events";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectIpcPaths } from "../src/project-ipc-paths.js";
import { decodeBoundaryError, encodeBoundaryError } from "../src/boundary-channel.js";
import { programEndedTurn } from "../src/diagnostics.js";
import {
  ProjectDiagnosticError,
  isProjectDiagnosticError,
} from "@karst/authoring-surface/project-diagnostic";
import {
  PROJECT_CONTROL_MAX_FRAME_BYTES,
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  PROJECT_FOUNDATION_STATUS,
  acquireProjectMutationLease,
  controlConnectionFailed,
  controlProtocolFailed,
  controlPublicationFailed,
  createProjectService,
  decodeProjectControlReply,
  encodeProjectControlRequest,
  invalidAgentProtocolComposition,
  nodeControlFileSystem,
  nodeProjectMutationLeaseDependencies,
  nodeProjectRootFileSystem,
  karstConfigurationInvalid,
  unknownAgentConfigurationIdentity,
  projectHostFailed,
  projectRootMissing,
  startControlServer,
  locateProjectRoot,
  probeFixedControlSocket,
  validateProjectRoot,
  type ProjectMutationLease,
  type ProjectServiceDependencies,
  type RunningProjectService,
  type ValidatedProjectRoot,
} from "../src/index.js";

const roots: string[] = [];
const services: RunningProjectService[] = [];
const forcedServers: Server[] = [];
const forcedChannelServers: ChannelServer[] = [];
let token = 0;

async function tempRoot(prefix = "karst-project-service-"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

const CONFIG = Object.freeze({
  data: Object.freeze({ database: Object.freeze({ kind: "pglite" as const }) }),
  agent: Object.freeze({
    protocols: Object.freeze(["patch"]),
  }),
});

async function project(configuration: unknown = CONFIG): Promise<string> {
  const root = await tempRoot();
  await writeFile(join(root, "karst.config.json"), `${JSON.stringify(configuration)}\n`, "utf8");
  return root;
}

async function validated(root: string): Promise<ValidatedProjectRoot> {
  return validateProjectRoot(root, nodeProjectRootFileSystem);
}

const serverDependencies = () => ({
  fs: nodeControlFileSystem,
  channel: nodeDuplexChannel,
  randomToken: () => (++token).toString(16).padStart(8, "0"),
});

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

async function inspectLive(path: string) {
  const reply = decodeProjectControlReply(await exchange(path, encodeProjectControlRequest()));
  if (!reply.ok) {
    throw new Error(
      `inspect refused: ${"reason" in reply.error ? reply.error.reason : reply.error.code}`,
    );
  }
  if (reply.result.kind !== "inspect") throw new Error("inspect returned the wrong success arm");
  return { service: "running" as const, status: reply.result.status };
}

function inspectPresence(path: string): Promise<"stopped" | "running"> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve("running");
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") resolve("stopped");
      else reject(error);
    });
  });
}

afterEach(async () => {
  for (const service of services.splice(0).reverse()) {
    await service.close().catch(() => undefined);
  }
  for (const server of forcedServers.splice(0).reverse()) {
    if (!server.listening) continue;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const server of forcedChannelServers.splice(0).reverse()) {
    await server.close().catch(() => undefined);
  }
  for (const root of roots) {
    const claims = join(root, ".karst/claims");
    try {
      await chmod(claims, 0o700);
      for (const entry of await readdir(claims)) {
        if (entry.startsWith(".m")) await chmod(join(claims, entry), 0o700);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("explicit project-root validation", () => {
  it("accepts only a direct marker, canonicalizes a symlinked cwd, and creates no state", async () => {
    const root = await project();
    const parent = await tempRoot("karst-project-parent-");
    const alias = join(parent, "alias");
    await symlink(root, alias, "dir");

    const found = await validated(alias);
    expect(found.root).toBe(await realpath(root));
    expect(found.configuration).toEqual({
      ...CONFIG,
      style: { nfCandidateDiscovery: false },
      execution: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
        previews: true,
        partialComponentPreviews: true,
      },
      delivery: {},
      admission: { confirmations: false },
    });
    expect(found.configurationPath).toBe(join(found.root, "karst.config.json"));
    expect(found.karstDirectory).toBe(join(found.root, ".karst"));
    expect(found.socketsDirectory).toBe(join(found.karstDirectory, "sockets"));
    expect(found.controlSocketPath).toBe(join(found.socketsDirectory, "control.sock"));
    await expect(readdir(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a nested or parent cwd even when a marker exists elsewhere", async () => {
    const root = await project();
    const nested = join(root, "src/components");
    await mkdir(nested, { recursive: true });

    await expect(validated(nested)).rejects.toMatchObject({ code: "KST_PROJECT_ROOT_MISSING" });
    await expect(validated(join(root, ".."))).rejects.toMatchObject({
      code: "KST_PROJECT_ROOT_MISSING",
    });
  });

  // configuration-resolution.test.ts proves the remaining KST_CONFIGURATION_INVALID reasons on parsed values.
  it.each([
    ["malformed JSON", "{", "malformed-json"],
    ["missing key", JSON.stringify({ data: { database: { kind: "pglite" } } }), "missing-key"],
    [
      "former Project Definition",
      JSON.stringify({ format: 1, runtimeProfile: "pglite" }),
      "unknown-key",
    ],
    [
      "unsupported data kind",
      JSON.stringify({
        data: { database: { kind: "postgres" } },
        agent: { protocols: ["patch"] },
      }),
      "unsupported-data-kind",
    ],
  ])(
    "refuses %s with KST_CONFIGURATION_INVALID and typed repair metadata",
    async (_label, source, reason) => {
      const root = await project();
      await writeFile(join(root, "karst.config.json"), source, "utf8");
      await expect(validated(root)).rejects.toMatchObject({
        code: "KST_CONFIGURATION_INVALID",
        fault: "user",
        repair: { id: "fix-karst-configuration", params: { reason } },
      });
    },
  );

  it("refuses machine paths, process identities, ports, and secrets in Karst Configuration", async () => {
    const root = await project({
      ...CONFIG,
      machinePath: "/tmp/app",
      pid: 123,
      port: 3000,
      secret: "not-admitted",
    });
    await expect(validated(root)).rejects.toMatchObject({
      code: "KST_CONFIGURATION_INVALID",
      repair: { params: { reason: "unknown-key" } },
    });
  });

  it("accepts a well-formed unknown protocol identity without resolving the registry", async () => {
    const found = await validated(
      await project({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["files"] },
      }),
    );
    expect(found.configuration.agent.protocols).toEqual(["files"]);
  });

  it("locates exact-cwd managed paths without accepting configuration", async () => {
    const root = await tempRoot();
    const located = await locateProjectRoot(root, nodeProjectRootFileSystem);
    expect(located.configurationPath).toBe(join(located.root, "karst.config.json"));
    expect(located.controlSocketPath).toBe(join(located.root, ".karst/sockets/control.sock"));
    await expect(validated(root)).rejects.toMatchObject({ code: "KST_PROJECT_ROOT_MISSING" });
    await expect(readdir(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a configuration symlink without creating managed paths", async () => {
    const root = await tempRoot();
    const foreign = await tempRoot("karst-project-foreign-");
    await writeFile(join(foreign, "karst.config.json"), `${JSON.stringify(CONFIG)}\n`, "utf8");
    await symlink(join(foreign, "karst.config.json"), join(root, "karst.config.json"));

    await expect(validated(root)).rejects.toMatchObject({
      code: "KST_CONFIGURATION_INVALID",
      repair: { params: { reason: "configuration-symlink" } },
    });
    await expect(readdir(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(foreign)).toEqual(["karst.config.json"]);
  });

  it("refuses a non-file configuration node without creating managed paths", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "karst.config.json"));
    await expect(validated(root)).rejects.toMatchObject({
      code: "KST_CONFIGURATION_INVALID",
      repair: { params: { reason: "configuration-not-file" } },
    });
    await expect(readdir(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("probe reports absent without creating .karst or accepting configuration", async () => {
    const root = await project();
    const located = await locateProjectRoot(root, nodeProjectRootFileSystem);
    expect(await probeFixedControlSocket(located, nodeProjectRootFileSystem)).toEqual({
      kind: "absent",
    });
    await expect(readdir(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("probe refuses a .karst symlink without following it", async () => {
    const root = await project();
    const foreign = await tempRoot("karst-project-foreign-");
    await writeFile(join(foreign, "secret"), "foreign", "utf8");
    await symlink(foreign, join(root, ".karst"), "dir");
    const located = await locateProjectRoot(root, nodeProjectRootFileSystem);
    await expect(probeFixedControlSocket(located, nodeProjectRootFileSystem)).rejects.toMatchObject(
      {
        code: "KST_CONTROL_SOCKET_UNAVAILABLE",
        repair: { params: { reason: "directory-unavailable" } },
      },
    );
    expect(await readFile(join(foreign, "secret"), "utf8")).toBe("foreign");
  });

  it("probe refuses a sockets-directory symlink without following it", async () => {
    const root = await project();
    const foreign = await tempRoot("karst-project-foreign-");
    await mkdir(join(root, ".karst"));
    await symlink(foreign, join(root, ".karst/sockets"), "dir");
    const located = await locateProjectRoot(root, nodeProjectRootFileSystem);
    await expect(probeFixedControlSocket(located, nodeProjectRootFileSystem)).rejects.toMatchObject(
      {
        code: "KST_CONTROL_SOCKET_UNAVAILABLE",
        repair: { params: { reason: "directory-unavailable" } },
      },
    );
    expect(await readdir(foreign)).toEqual([]);
  });

  it("probe refuses a control.sock symlink without following it", async () => {
    const root = await project();
    const foreign = await tempRoot("karst-project-foreign-");
    await mkdir(join(root, ".karst/sockets"), { recursive: true });
    await writeFile(join(foreign, "control.sock"), "foreign-socket-bytes", "utf8");
    await symlink(join(foreign, "control.sock"), join(root, ".karst/sockets/control.sock"));
    const located = await locateProjectRoot(root, nodeProjectRootFileSystem);
    await expect(probeFixedControlSocket(located, nodeProjectRootFileSystem)).rejects.toMatchObject(
      {
        code: "KST_CONTROL_SOCKET_UNAVAILABLE",
        repair: { params: { reason: "occupied-path" } },
      },
    );
    expect(await readFile(join(foreign, "control.sock"), "utf8")).toBe("foreign-socket-bytes");
  });

  it("refuses a symlinked .karst before any managed path can escape", async () => {
    const root = await project();
    const foreign = await tempRoot("karst-project-foreign-");
    await symlink(foreign, join(root, ".karst"), "dir");
    const found = await validated(root);

    await expect(startControlServer(found, serverDependencies())).rejects.toMatchObject({
      code: "KST_CONTROL_SOCKET_UNAVAILABLE",
      repair: { params: { reason: "directory-unavailable" } },
    });
    expect(await readdir(foreign)).toEqual([]);
  });

  it("classifies canonical-root host I/O failure as a system fault", async () => {
    const denied = {
      ...nodeProjectRootFileSystem,
      async realpath() {
        const error = new Error("permission denied") as NodeJS.ErrnoException;
        error.code = "EACCES";
        throw error;
      },
    };
    await expect(validateProjectRoot("/denied", denied)).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
      repair: { params: { reason: "root-canonicalization-failed" } },
    });
  });
});

describe("foreground project control", () => {
  it("reports stopped without mutation, then reports the live foundation status", async () => {
    const root = await project();
    const found = await validated(root);
    await expect(inspectPresence(found.controlSocketPath)).resolves.toBe("stopped");
    await expect(readdir(join(root, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });

    const server = await startControlServer(found, serverDependencies());
    await expect(inspectLive(found.controlSocketPath)).resolves.toMatchObject({
      service: "running",
      status: {
        project: "ready",
        data: { database: { kind: "pglite", state: "configured-not-started" } },
        configuration: { state: "current" },
        session: { kind: "none" },
        application: { kind: "unavailable", reason: "not-composed" },
        promotion: { kind: "unavailable", reason: "not-composed" },
        agent: { kind: "none" },
        bindingMode: "unattached",
        correspondence: "unattached",
      },
    });
    await server.close();
    await expect(inspectPresence(found.controlSocketPath)).resolves.toBe("stopped");
  });

  it("lets the fixed socket bind provide ordinary same-root exclusion", async () => {
    const firstRoot = await project();
    const secondRoot = await project();
    const firstProject = await validated(firstRoot);
    const secondProject = await validated(secondRoot);
    const first = await startControlServer(firstProject, serverDependencies());

    await expect(startControlServer(firstProject, serverDependencies())).rejects.toMatchObject({
      code: "KST_CONTROL_SOCKET_UNAVAILABLE",
      repair: { params: { reason: "address-in-use" } },
    });
    const other = await startControlServer(secondProject, serverDependencies());
    await expect(inspectLive(secondProject.controlSocketPath)).resolves.toMatchObject({
      service: "running",
    });
    await other.close();
    await first.close();
  });

  it("reclaims an orphaned Unix socket before publishing the fixed endpoint", async () => {
    const found = await validated(await project());
    await mkdir(found.socketsDirectory, { recursive: true });
    const backingPath = join(found.socketsDirectory, "orphaned.sock");
    const orphaned = createServer();
    forcedServers.push(orphaned);
    await new Promise<void>((resolve, reject) => {
      orphaned.once("error", reject);
      orphaned.listen(backingPath, resolve);
    });
    await link(backingPath, found.controlSocketPath);
    await new Promise<void>((resolve, reject) => {
      orphaned.close((error) => (error === undefined ? resolve() : reject(error)));
    });
    expect((await lstat(found.controlSocketPath)).isSocket()).toBe(true);
    await expect(inspectPresence(found.controlSocketPath)).resolves.toBe("stopped");

    const recovered = await startControlServer(found, serverDependencies());
    await expect(inspectLive(found.controlSocketPath)).resolves.toMatchObject({
      service: "running",
    });
    await recovered.close();
    await expect(lstat(found.controlSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses malformed, unknown, multiple, and oversized frames without killing the service", async () => {
    const found = await validated(await project());
    const server = await startControlServer(found, serverDependencies());

    const malformed = decodeProjectControlReply(
      await exchange(found.controlSocketPath, "not-json\n"),
    );
    expect(malformed).toEqual(
      expect.objectContaining({
        ok: false,
        error: { code: "KST_CONTROL_PROTOCOL_INVALID", reason: "invalid-json" },
      }),
    );
    const unknown = decodeProjectControlReply(
      await exchange(
        found.controlSocketPath,
        `${JSON.stringify({
          protocol: PROJECT_CONTROL_PROTOCOL,
          revision: PROJECT_CONTROL_REVISION,
          method: "start-application",
        })}\n`,
      ),
    );
    expect(unknown).toEqual(
      expect.objectContaining({
        ok: false,
        error: { code: "KST_CONTROL_PROTOCOL_INVALID", reason: "unknown-method" },
      }),
    );
    const invalidUtf8 = decodeProjectControlReply(
      await exchange(found.controlSocketPath, Uint8Array.of(0x80, 0x0a)),
    );
    expect(invalidUtf8).toEqual(
      expect.objectContaining({
        ok: false,
        error: { code: "KST_CONTROL_PROTOCOL_INVALID", reason: "invalid-utf8" },
      }),
    );
    const multiple = decodeProjectControlReply(await exchange(found.controlSocketPath, "{}\n{}\n"));
    expect(multiple).toEqual(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: "KST_CONTROL_PROTOCOL_INVALID" }),
      }),
    );
    const oversized = decodeProjectControlReply(
      await exchange(found.controlSocketPath, new Uint8Array(PROJECT_CONTROL_MAX_FRAME_BYTES + 1)),
    );
    expect(oversized).toEqual(
      expect.objectContaining({
        ok: false,
        error: { code: "KST_CONTROL_PROTOCOL_INVALID", reason: "oversized-frame" },
      }),
    );
    await expect(inspectLive(found.controlSocketPath)).resolves.toMatchObject({
      service: "running",
    });
    await server.close();
  });

  it("passes an attach's client harness to the handler and refuses an unknown one", async () => {
    const found = await validated(await project());
    const harnesses: unknown[] = [];
    const server = await startControlServer(found, serverDependencies(), {
      status: () => PROJECT_FOUNDATION_STATUS,
      attachAgent: async (harness) => {
        harnesses.push(harness);
        throw projectHostFailed(found.root, "session-state-failed", "stop after the harness");
      },
      rollbackAgent: async () => undefined,
    });
    const attach = (fields: Record<string, unknown>) =>
      exchange(
        found.controlSocketPath,
        new TextEncoder().encode(
          `${JSON.stringify({
            protocol: PROJECT_CONTROL_PROTOCOL,
            revision: PROJECT_CONTROL_REVISION,
            method: "attach-agent",
            ...fields,
          })}\n`,
        ),
      );
    try {
      await attach({});
      await attach({ harness: "claude" });
      expect(decodeProjectControlReply(await attach({ harness: "pi" }))).toMatchObject({
        ok: false,
        error: { code: "KST_CONTROL_PROTOCOL_INVALID" },
      });
      expect(harnesses).toEqual([undefined, "claude"]);
    } finally {
      await server.close();
    }
  });

  it("preserves a project host failure raised while attaching an agent", async () => {
    const found = await validated(await project());
    const server = await startControlServer(found, serverDependencies(), {
      status: () => PROJECT_FOUNDATION_STATUS,
      attachAgent: async () => {
        throw projectHostFailed(found.root, "session-state-failed", "authoring recovery failed");
      },
      rollbackAgent: async () => undefined,
    });

    try {
      const reply = decodeProjectControlReply(
        await exchange(
          found.controlSocketPath,
          encodeProjectControlRequest({
            protocol: PROJECT_CONTROL_PROTOCOL,
            revision: PROJECT_CONTROL_REVISION,
            method: "attach-agent",
          }),
        ),
      );
      expect(reply).toEqual({
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        ok: false,
        error: { code: "KST_PROJECT_HOST_OPERATION_FAILED", reason: "session-state-failed" },
      });
    } finally {
      await server.close();
    }
  });

  it("clean shutdown removes its socket but preserves a replacement byte-for-byte", async () => {
    const found = await validated(await project());
    const clean = await startControlServer(found, serverDependencies());
    expect((await lstat(found.controlSocketPath)).isSocket()).toBe(true);
    await clean.close();
    await expect(lstat(found.controlSocketPath)).rejects.toMatchObject({ code: "ENOENT" });

    const replaced = await startControlServer(found, serverDependencies());
    await unlink(found.controlSocketPath);
    await writeFile(found.controlSocketPath, "foreign bytes", "utf8");
    await replaced.close();
    expect(await readFile(found.controlSocketPath, "utf8")).toBe("foreign bytes");

    const directoryProject = await validated(await project());
    const directoryReplaced = await startControlServer(directoryProject, serverDependencies());
    await unlink(directoryProject.controlSocketPath);
    await mkdir(directoryProject.controlSocketPath);
    await directoryReplaced.close();
    expect((await lstat(directoryProject.controlSocketPath)).isDirectory()).toBe(true);
  });

  it("retains a replacement directory at the private backing path", async () => {
    const found = await validated(await project());
    const server = await startControlServer(found, serverDependencies());
    const privateName = (await readdir(found.socketsDirectory)).find((name) =>
      name.startsWith(".c"),
    );
    expect(privateName).toBeDefined();
    const privateDirectory = join(found.socketsDirectory, privateName!);
    const backingPath = join(privateDirectory, "s");
    await chmod(privateDirectory, 0o700);
    await unlink(backingPath);
    await mkdir(backingPath);
    await chmod(privateDirectory, 0o500);

    await expect(server.close()).resolves.toBeUndefined();
    expect((await lstat(backingPath)).isDirectory()).toBe(true);
  });

  it("destroys an idle client during shutdown instead of waiting indefinitely", async () => {
    const found = await validated(await project());
    const server = await startControlServer(found, serverDependencies());
    const idle = createConnection(found.controlSocketPath);
    await once(idle, "connect");
    const idleClosed = once(idle, "close");

    await expect(server.close()).resolves.toBeUndefined();
    await idleClosed;
    expect(idle.destroyed).toBe(true);
  });

  it("removes its exact publication when a post-link startup check fails", async () => {
    const found = await validated(await project());
    let failed = false;
    const transientFs = {
      ...nodeControlFileSystem,
      async lstat(path: string) {
        if (path === found.controlSocketPath && !failed) {
          failed = true;
          const error = new Error("transient publication check failure") as NodeJS.ErrnoException;
          error.code = "EIO";
          throw error;
        }
        return nodeControlFileSystem.lstat(path);
      },
    };

    await expect(
      startControlServer(found, {
        ...serverDependencies(),
        fs: transientFs,
      }),
    ).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
      repair: { params: { reason: "control-publication-check-failed" } },
    });
    await expect(lstat(found.controlSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("removes private socket state when the first backing check fails", async () => {
    const found = await validated(await project());
    let failed = false;
    const transientFs = {
      ...nodeControlFileSystem,
      async lstat(path: string) {
        if (path.endsWith("/s") && path.includes("/.c") && !failed) {
          failed = true;
          const error = new Error("transient backing check failure") as NodeJS.ErrnoException;
          error.code = "EIO";
          throw error;
        }
        return nodeControlFileSystem.lstat(path);
      },
    };

    await expect(
      startControlServer(found, {
        ...serverDependencies(),
        fs: transientFs,
      }),
    ).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
      repair: { params: { reason: "control-bind-failed" } },
    });
    expect(await readdir(found.socketsDirectory)).toEqual([]);
  });

  it("maps injected entropy and server-construction throws to host diagnostics", async () => {
    const found = await validated(await project());
    await expect(
      startControlServer(found, {
        ...serverDependencies(),
        randomToken: () => {
          throw new Error("entropy unavailable");
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      repair: { params: { reason: "invalid-entropy" } },
    });
    await expect(
      startControlServer(found, {
        ...serverDependencies(),
        channel: {
          ...nodeDuplexChannel,
          listen: async () => {
            throw new Error("transport unavailable");
          },
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      repair: { params: { reason: "control-bind-failed" } },
    });
    await expect(lstat(found.controlSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("publishes the fixed control endpoint for an overlong canonical root", async () => {
    const base = await tempRoot("karst-project-long-");
    const longRoot = join(base, "x".repeat(90));
    await mkdir(longRoot, { recursive: true });
    await writeFile(join(longRoot, "karst.config.json"), `${JSON.stringify(CONFIG)}\n`, "utf8");
    const found = await validated(longRoot);

    roots.push(projectIpcPaths(found).directory);
    expect(Buffer.byteLength(found.controlSocketPath)).toBeLessThanOrEqual(107);
    const server = await startControlServer(found, serverDependencies());
    try {
      await expect(inspectLive(found.controlSocketPath)).resolves.toMatchObject({
        service: "running",
      });
    } finally {
      await server.close();
    }
    await expect(lstat(found.controlSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps foundation imports limited to commissioned dependencies", async () => {
    const foundationFiles = [
      "control-protocol.ts",
      "control-server.ts",
      "definition.ts",
      "index.ts",
      "node-adapters.ts",
      "project-root.ts",
    ];
    const foundationSources = await Promise.all(
      foundationFiles.map((name) => readFile(new URL(`../src/${name}`, import.meta.url), "utf8")),
    );
    const diagnosticsSource = await readFile(
      new URL("../src/diagnostics.ts", import.meta.url),
      "utf8",
    );
    const foundationJoined = foundationSources.join("\n");
    expect(foundationJoined).not.toMatch(
      /@karst\/(?:author-host|local-launcher|app-host|browser-runtime|browser-shell)|Docker|PGlite|\bpg\b/u,
    );
    expect(`${foundationJoined}\n${diagnosticsSource}`).not.toMatch(
      /from ["']@karst\/catalog["']/u,
    );
  });
});

describe("project diagnostics", () => {
  it("carry stable codes, fault axes, and frozen typed repair metadata", async () => {
    const root = await tempRoot();
    let thrown: unknown;
    try {
      await validated(root);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ProjectDiagnosticError);
    expect(thrown).toMatchObject({
      code: "KST_PROJECT_ROOT_MISSING",
      fault: "user",
      repair: { id: "run-from-project-root", params: { marker: "karst.config.json" } },
    });
    expect(Object.isFrozen((thrown as ProjectDiagnosticError).repair)).toBe(true);
    expect(Object.isFrozen((thrown as ProjectDiagnosticError).repair.params)).toBe(true);
  });

  it("carry the allocated codes, fault axes, and typed repair ids", () => {
    expect(projectRootMissing("/tmp/app")).toMatchObject({
      code: "KST_PROJECT_ROOT_MISSING",
      fault: "user",
      repair: { id: "run-from-project-root", params: { cwd: "/tmp/app" } },
    });
    expect(
      karstConfigurationInvalid("/tmp/app/karst.config.json", "unknown-key", "extra"),
    ).toMatchObject({
      code: "KST_CONFIGURATION_INVALID",
      fault: "user",
      repair: { id: "fix-karst-configuration", params: { reason: "unknown-key" } },
    });
    expect(
      controlPublicationFailed("/tmp/control.sock", "path-too-long", "long", {
        limit: 107,
        actual: 108,
      }),
    ).toMatchObject({
      code: "KST_CONTROL_SOCKET_UNAVAILABLE",
      fault: "user",
      repair: { id: "resolve-project-control-socket", params: { limit: 107, actual: 108 } },
    });
    expect(
      controlConnectionFailed("/tmp/control.sock", "connect-failed", "no route"),
    ).toMatchObject({
      code: "KST_CONTROL_CONNECTION_FAILED",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "connect-failed" } },
    });
    expect(controlProtocolFailed("invalid-json", "bad frame")).toMatchObject({
      code: "KST_CONTROL_PROTOCOL_INVALID",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "invalid-json" } },
    });
    expect(projectHostFailed("/tmp/app", "root-canonicalization-failed", "I/O")).toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
      repair: { id: "report-system-fault", params: { reason: "root-canonicalization-failed" } },
    });
  });

  it("recognizes only nominal project diagnostics, and rebuilds only recognized Worker data", () => {
    const genuine = projectHostFailed("/tmp/app", "session-state-failed", "failed");
    const malformed = malformedDiagnostic();
    const rebuiltMalformed = decodeBoundaryError(encodeBoundaryError(malformed));
    expect(isProjectDiagnosticError(genuine)).toBe(true);
    expect(isProjectDiagnosticError({ code: "KST_PROJECT_HOST_OPERATION_FAILED" })).toBe(false);
    expect(
      isProjectDiagnosticError(
        Object.assign(new Error("fake"), { code: "KST_PROJECT_HOST_OPERATION_FAILED" }),
      ),
    ).toBe(false);
    // A direct construction is trusted; the same data rebuilt from a Worker is not.
    expect(isProjectDiagnosticError(malformed)).toBe(true);
    expect(isProjectDiagnosticError(rebuiltMalformed)).toBe(false);
    expect(rebuiltMalformed).toMatchObject({
      name: "ProjectDiagnosticError",
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      repair: malformed.repair,
    });
  });

  it("rebuilds a recognized diagnostic from Worker data with its code and repair", () => {
    const genuine = projectHostFailed("/tmp/app", "session-state-failed", "failed");
    const rebuilt = decodeBoundaryError(encodeBoundaryError(genuine));
    expect(rebuilt).not.toBe(genuine);
    expect(isProjectDiagnosticError(rebuilt)).toBe(true);
    expect(rebuilt).toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
      message: genuine.message,
      repair: genuine.repair,
    });
    // A Worker message is a clone, so the repair's nested list arrives unfrozen and is frozen again.
    const composition = invalidAgentProtocolComposition(
      "/tmp/app/karst.config.json",
      "duplicate-tool-name",
      "shared_tool",
      ["zeta", "alpha"],
    );
    const cloned = decodeBoundaryError(structuredClone(encodeBoundaryError(composition)));
    expect(isProjectDiagnosticError(cloned)).toBe(true);
    expect(cloned).toMatchObject({
      code: "KST_DUPLICATE_AGENT_TOOL_NAME",
      repair: composition.repair,
    });
  });

  it("rebuilds KST_PROGRAM_ENDED from Worker data for every end reason", () => {
    for (const reason of ["discarded", "released", "closed", "restart"] as const) {
      const rebuilt = decodeBoundaryError(
        encodeBoundaryError(programEndedTurn("orders", reason, "prompt")),
      );
      expect(isProjectDiagnosticError(rebuilt), reason).toBe(true);
      expect(rebuilt).toMatchObject({
        code: "KST_PROGRAM_ENDED",
        repair: { params: { reason, programId: "orders" } },
      });
    }
  });

  it("recognizes the allocated registry diagnostics with closed typed repairs", () => {
    const unknown = unknownAgentConfigurationIdentity(
      "/tmp/app/karst.config.json",
      "protocol",
      "files",
    );
    expect(unknown).toMatchObject({
      code: "KST_UNKNOWN_AGENT_CONFIGURATION",
      fault: "user",
      repair: {
        id: "select-registered-agent-configuration",
        params: { path: "/tmp/app/karst.config.json", registry: "protocol", identity: "files" },
      },
    });
    expect(isProjectDiagnosticError(unknown)).toBe(true);

    const composition = invalidAgentProtocolComposition(
      "/tmp/app/karst.config.json",
      "duplicate-tool-name",
      "shared_tool",
      ["zeta", "alpha", "alpha"],
    );
    expect(composition).toMatchObject({
      code: "KST_DUPLICATE_AGENT_TOOL_NAME",
      fault: "user",
      repair: {
        id: "select-compatible-agent-protocols",
        params: {
          path: "/tmp/app/karst.config.json",
          reason: "duplicate-tool-name",
          toolName: "shared_tool",
          protocols: ["alpha", "zeta"],
        },
      },
    });
    expect(
      Object.isFrozen(
        (composition.repair.params as { readonly protocols: readonly string[] }).protocols,
      ),
    ).toBe(true);
    expect(isProjectDiagnosticError(composition)).toBe(true);
  });
});

/** A KST_PROJECT_HOST_OPERATION_FAILED whose params its repair does not offer. */
function malformedDiagnostic(): ProjectDiagnosticError {
  return new ProjectDiagnosticError("KST_PROJECT_HOST_OPERATION_FAILED", "system", "malformed", {
    id: "report-system-fault",
    params: { component: "project-control", reason: "invalid-json" },
  });
}

function opening(
  input: {
    readonly events?: string[];
    readonly openError?: Error;
    readonly rollbackError?: Error;
    readonly close?: () => Promise<void>;
  } = {},
) {
  return {
    async open() {
      input.events?.push("open");
      if (input.openError !== undefined) throw input.openError;
      return {
        async close() {
          input.events?.push("state-close");
          await input.close?.();
        },
      };
    },
    async rollback() {
      input.events?.push("rollback");
      if (input.rollbackError !== undefined) throw input.rollbackError;
    },
  };
}

async function startStagedService(
  found: ValidatedProjectRoot,
  createMutableStateOpening: ProjectServiceDependencies["createMutableStateOpening"],
  mutationLease = nodeProjectMutationLeaseDependencies,
): Promise<RunningProjectService> {
  const running = await createProjectService({
    createMutableStateOpening,
    mutationLease,
  }).start({ project: found });
  services.push(running);
  return running;
}

describe("lease-first staged project service", () => {
  it.each([
    ["plain object", () => ({ code: "KST_MUTATION_LEASE_UNAVAILABLE" })],
    [
      "decorated Error",
      () =>
        Object.assign(new Error("fake coded error"), { code: "KST_MUTATION_LEASE_UNAVAILABLE" }),
    ],
    [
      "malformed diagnostic rebuilt from Worker data",
      () => decodeBoundaryError(encodeBoundaryError(malformedDiagnostic())),
    ],
  ])(
    "wraps a thrown code-like %s as KST_PROJECT_HOST_OPERATION_FAILED",
    async (_label, makeFailure) => {
      const found = await validated(await project());
      const fake = makeFailure();
      const failure = await createProjectService({
        createMutableStateOpening: () => opening({ openError: fake as Error }),
      })
        .start({ project: found })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ProjectDiagnosticError);
      expect(failure).toMatchObject({
        code: "KST_PROJECT_HOST_OPERATION_FAILED",
        fault: "system",
        cause: fake,
      });
      expect(failure).not.toBe(fake);
    },
  );

  it("revalidates the root, acquires and re-observes the exact lease, then opens state", async () => {
    const found = await validated(await project());
    const events: string[] = [];
    let observedLease: ProjectMutationLease | undefined;
    const running = await startStagedService(found, (root, lease) => {
      events.push("construct");
      expect(root).toEqual(found);
      expect(lease.root).toBe(found.root);
      expect(lease.socketPath).toBe(join(found.karstDirectory, "claims", "mutation.sock"));
      observedLease = lease;
      return opening({ events });
    });

    expect(observedLease).toBeDefined();
    await expect(lstat(observedLease!.socketPath)).resolves.toMatchObject({
      dev: observedLease!.identity.dev,
      ino: observedLease!.identity.ino,
    });
    expect(events).toEqual(["construct", "open"]);
    expect((await lstat(running.mutationSocketPath)).isSocket()).toBe(true);
    await running.close();
    expect(events).toEqual(["construct", "open", "state-close"]);
  });

  it("derives distinct mutation, control, and agent endpoints without starting transports", async () => {
    const found = await validated(await project());
    const running = await startStagedService(found, () => opening());
    expect(running.mutationSocketPath).toBe(join(found.karstDirectory, "claims", "mutation.sock"));
    expect(running.controlSocketPath).toBe(join(found.karstDirectory, "sockets", "control.sock"));
    expect(running.agentSocketPath).toBe(join(found.karstDirectory, "sockets", "agent.sock"));
    await expect(lstat(running.controlSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(running.agentSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not construct or open mutable state when another exact lease is live", async () => {
    const root = await project();
    const found = await validated(root);
    const held = await acquireProjectMutationLease(found);
    let constructions = 0;
    await expect(
      createProjectService({
        createMutableStateOpening() {
          constructions += 1;
          return opening();
        },
      }).start({ project: found }),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    expect(constructions).toBe(0);
    await expect(lstat(join(root, ".karst/state"))).rejects.toMatchObject({ code: "ENOENT" });
    await held.close();
  });

  it("rejects a structurally forged validated root before lease acquisition", async () => {
    const found = await validated(await project());
    const forged = Object.freeze({
      ...found,
      karstDirectory: join(found.root, "foreign"),
    });
    await expect(
      createProjectService({
        createMutableStateOpening: () => opening(),
      }).start({ project: forged }),
    ).rejects.toMatchObject({ code: "KST_PROJECT_HOST_OPERATION_FAILED" });
    await expect(lstat(join(found.karstDirectory, "claims"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rejects a validated root when the discovery flag changes before startup", async () => {
    const found = await validated(await project());
    await writeFile(
      found.configurationPath,
      `${JSON.stringify({
        ...CONFIG,
        style: { nfCandidateDiscovery: true },
      })}\n`,
      "utf8",
    );
    let constructions = 0;
    await expect(
      createProjectService({
        createMutableStateOpening: () => {
          constructions += 1;
          return opening();
        },
      }).start({ project: found }),
    ).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      repair: { params: { reason: "root-canonicalization-failed" } },
    });
    expect(constructions).toBe(0);
  });

  it.each([
    { defaultExecutor: { client: "interpreter", server: "esm" } },
    { defaultExecutor: { client: "esm", server: "esm" } },
    { interpreterProfile: "strict" },
    { previews: false },
    { partialComponentPreviews: false },
  ])("rejects changed execution settings before opening mutable state: %j", async (execution) => {
    const found = await validated(await project());
    await writeFile(
      found.configurationPath,
      `${JSON.stringify({ ...CONFIG, execution })}\n`,
      "utf8",
    );
    let constructions = 0;
    await expect(
      createProjectService({
        createMutableStateOpening: () => {
          constructions += 1;
          return opening();
        },
      }).start({ project: found }),
    ).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      repair: { params: { reason: "root-canonicalization-failed" } },
    });
    expect(constructions).toBe(0);
    await expect(lstat(join(found.karstDirectory, "claims"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("rolls back a failed staged open before releasing the lease", async () => {
    const found = await validated(await project());
    const events: string[] = [];
    const failure = new Error("open failed");
    await expect(
      createProjectService({
        createMutableStateOpening: () => opening({ events, openError: failure }),
      }).start({ project: found }),
    ).rejects.toMatchObject({ code: "KST_PROJECT_HOST_OPERATION_FAILED", cause: failure });
    expect(events).toEqual(["open", "rollback"]);
    await expect(lstat(join(found.karstDirectory, "claims/mutation.sock"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("aggregates rollback failure and retains the lease over unquiesced partial state", async () => {
    const found = await validated(await project());
    const capturedMutationLease = {
      ...nodeProjectMutationLeaseDependencies,
      channel: {
        ...nodeProjectMutationLeaseDependencies.channel,
        async listen(
          ...args: Parameters<typeof nodeProjectMutationLeaseDependencies.channel.listen>
        ) {
          const server = await nodeProjectMutationLeaseDependencies.channel.listen(...args);
          forcedChannelServers.push(server);
          return server;
        },
      },
    };
    const openError = new Error("open failed");
    const rollbackError = new Error("rollback failed");
    const start = createProjectService({
      mutationLease: capturedMutationLease,
      createMutableStateOpening: () => opening({ openError, rollbackError }),
    }).start({ project: found });
    const failure = await start.catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      message: expect.stringContaining("lease retained"),
    });
    // The message is all a person sees: it names what failed to open and what failed to roll back.
    expect((failure as Error).message).toContain("open failed");
    expect((failure as Error).message).toContain("rollback failed");
    expect((failure as Error).cause).toBeInstanceOf(AggregateError);
    const errors = ((failure as Error).cause as AggregateError).errors;
    expect(errors[0]).toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      cause: openError,
    });
    expect(errors[1]).toBe(rollbackError);
    await expect(acquireProjectMutationLease(found)).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    for (const server of forcedChannelServers.splice(0))
      await server.close().catch(() => undefined);
    const claims = join(found.karstDirectory, "claims");
    await chmod(claims, 0o700);
    for (const entry of await readdir(claims)) {
      if (entry.startsWith(".")) await chmod(join(claims, entry), 0o700);
    }
  });

  it("retains the lease when state close rejects and permits a quiescence retry", async () => {
    const found = await validated(await project());
    const stateError = new Error("state still draining");
    let closes = 0;
    const running = await startStagedService(found, () =>
      opening({
        async close() {
          closes += 1;
          if (closes === 1) throw stateError;
        },
      }),
    );

    await expect(running.close()).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      cause: stateError,
    });
    await expect(acquireProjectMutationLease(found)).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    await expect(running.close()).resolves.toBeUndefined();
    expect(closes).toBe(2);
    await expect(lstat(running.mutationSocketPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("closes quiesced state once and makes successful close idempotent", async () => {
    const found = await validated(await project());
    let closes = 0;
    const running = await startStagedService(found, () =>
      opening({
        async close() {
          closes += 1;
        },
      }),
    );
    await running.close();
    await running.close();
    expect(closes).toBe(1);
  });
});
