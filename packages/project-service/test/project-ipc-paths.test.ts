import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { nodeControlFileSystem, nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { nodeDuplexChannel } from "@karst/os/node";
import { startControlServer } from "../src/control-server.js";
import { validateProjectRoot, probeFixedControlSocket } from "../src/project-root.js";
import { projectIpcPaths } from "../src/project-ipc-paths.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "../src/node-project-service.js";
import { decodeProjectControlReply, encodeProjectControlRequest } from "../src/control-protocol.js";
import {
  FsPgliteInfrastructureStore,
  pgliteInfrastructureStatePath,
} from "../src/pglite-infrastructure.js";
import { connectBorrowedPGlite } from "../src/pglite-transport.js";
import { reserveLoopbackPort } from "../src/local-process-lifecycle.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "./project-dependencies-fixture.js";

const directories: string[] = [];
let service: RunningNodeProjectService | undefined;

afterEach(async () => {
  await service?.close();
  service = undefined;
  for (const path of directories.splice(0).reverse())
    await rm(path, { recursive: true, force: true });
});

async function longProject(deep = false) {
  const parent = await mkdtemp(join(tmpdir(), "karst-ipc-"));
  directories.push(parent);
  const base = deep ? join(parent, ...Array<string>(14).fill("d")) : parent;
  if (deep) await mkdir(base, { recursive: true });
  // Replay the exact observed 136-byte legacy mutation/control address length.
  const mutationSocket = join("/", ".karst", "claims", "mutation.sock");
  // One more separator joins the long directory to `base`.
  const root = join(
    base,
    "p".repeat(136 - Buffer.byteLength(base) - 1 - Buffer.byteLength(mutationSocket)),
  );
  await mkdir(root);
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    }),
  );
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
  directories.push(projectIpcPaths(project).directory);
  return { parent, project };
}

async function inspectSocket(path: string) {
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const connection = createConnection(path);
    const chunks: Buffer[] = [];
    connection.once("connect", () => connection.end(encodeProjectControlRequest()));
    connection.on("data", (chunk: Buffer) => chunks.push(chunk));
    connection.once("end", () => resolve(Buffer.concat(chunks)));
    connection.once("error", reject);
  });
  const reply = decodeProjectControlReply(bytes);
  if (!reply.ok || reply.result.kind !== "inspect")
    throw new Error("control inspection did not succeed");
  return reply.result.status;
}

it("derives one compact namespace for canonical aliases and preserves occupied namespace data", async () => {
  const { parent, project } = await longProject();
  const alias = join(parent, "alias");
  await symlink(project.root, alias);
  const locatedAlias = await validateProjectRoot(alias, nodeProjectRootFileSystem);
  expect(locatedAlias.root).toBe(await realpath(project.root));
  expect(locatedAlias.controlSocketPath).toBe(project.controlSocketPath);
  const paths = projectIpcPaths(project);
  await writeFile(paths.directory, "operator data");
  await expect(acquireProjectMutationLease(project)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_UNAVAILABLE",
    repair: { params: { reason: "occupied-path" } },
  });
  expect(await readFile(paths.directory, "utf8")).toBe("operator data");
});

it("refuses a compact namespace redirected to another project's real control socket", async () => {
  const first = (await longProject()).project;
  const second = (await longProject()).project;
  await mkdir(first.karstDirectory);
  const control = await startControlServer(second, {
    fs: nodeControlFileSystem,
    channel: nodeDuplexChannel,
    randomToken: () => "abcdef12",
  });
  try {
    await symlink(projectIpcPaths(second).directory, projectIpcPaths(first).directory);
    await expect(probeFixedControlSocket(first, nodeProjectRootFileSystem)).rejects.toMatchObject({
      code: "KST_CONTROL_SOCKET_UNAVAILABLE",
      repair: { params: { reason: "directory-unavailable" } },
    });
  } finally {
    await control.close();
  }
});

it("serves the observed long root through control, agent and PGlite IPC and preserves data on restart", async () => {
  const { project } = await longProject(true);
  expect(Buffer.byteLength(join(project.karstDirectory, "claims", "mutation.sock"))).toBe(136);
  const pgliteSocketPath = join(project.socketsDirectory, "pglite.sock");
  expect(Buffer.byteLength(pgliteSocketPath)).toBeLessThanOrEqual(107);
  expect(Buffer.byteLength(relative(project.root, pgliteSocketPath))).toBeGreaterThan(107);
  await mkdir(join(project.root, "src"));
  for (const name of ["App.tsx", "schema.tsx", "operations.tsx"]) {
    await writeFile(
      join(project.root, "src", name.toLowerCase()),
      await readFile(
        new URL(
          `../../authoring/test/fixtures/delegated-action-dogfood/${name}.txt`,
          import.meta.url,
        ),
        "utf8",
      ),
    );
  }
  await writeFile(join(project.root, "src/App.css"), "");
  await installTestReleasePackages(project.root);
  const installed = await installTestDependencies(project.root);
  const dependencies = {
    projectDependencies: installed,
    installedRuntimePackageRoot: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs:
      TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
  };
  service = await startNodeProjectService(
    project,
    { browserPort: await reserveLoopbackPort() },
    dependencies,
  );
  expect(service.project.root).toBe(project.root);
  expect(service.project.karstDirectory).toBe(project.karstDirectory);
  expect((await inspectSocket(service.controlSocketPath)).project).toBe("ready");
  expect(await probeFixedControlSocket(project, nodeProjectRootFileSystem)).toEqual({
    kind: "ready",
  });
  expect((await lstat(service.agentSocketPath)).isSocket()).toBe(true);
  await expect
    .poll(async () => (await service!.status()).delivery, { timeout: 30_000 })
    .toMatchObject({ kind: "served", acceptedHead: { seq: 0 } });
  await expect(acquireProjectMutationLease(project)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_UNAVAILABLE",
    repair: { params: { reason: "held" } },
  });
  const store = new FsPgliteInfrastructureStore(
    pgliteInfrastructureStatePath(project.karstDirectory),
  );
  const borrow = async () => {
    const state = await store.read();
    if (state?.phase.kind !== "ready")
      throw new Error("project PGlite worker did not become ready");
    expect(resolve(project.root, state.projectRoot)).toBe(project.root);
    return connectBorrowedPGlite({
      socketPath: join(project.socketsDirectory, "pglite.sock"),
      binding: state.phase.launch.binding,
    });
  };
  const firstDatabase = await borrow();
  try {
    await firstDatabase.source.transaction(async (database) => {
      await database.query("create table ipc_path_marker(value text not null)");
      await database.query("insert into ipc_path_marker values ($1)", ["retained"]);
    });
  } finally {
    await firstDatabase.close();
  }
  const before = (await service.status()).session;
  const controlPath = service.controlSocketPath;
  const agentPath = service.agentSocketPath;
  await service.close();
  service = undefined;
  await expect(lstat(controlPath)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(lstat(agentPath)).rejects.toMatchObject({ code: "ENOENT" });
  const restartedProject = await validateProjectRoot(project.root, nodeProjectRootFileSystem);
  expect(restartedProject.controlSocketPath).toBe(controlPath);
  service = await startNodeProjectService(
    restartedProject,
    { browserPort: await reserveLoopbackPort() },
    dependencies,
  );
  expect((await inspectSocket(controlPath)).session).toEqual(before);
  await expect
    .poll(async () => (await service!.status()).delivery, { timeout: 30_000 })
    .toMatchObject({ kind: "served", acceptedHead: { seq: 0 } });
  const secondDatabase = await borrow();
  try {
    const result = await secondDatabase.source.transaction((database) =>
      database.query("select value from ipc_path_marker"),
    );
    expect(result.rows).toEqual([{ value: "retained" }]);
  } finally {
    await secondDatabase.close();
  }
}, 90_000);
