import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

// Browser-profile channels use an in-memory registry fixture; process locks use the native host,
// tried once: the lease's bounded wait for a held lock is locked-mutation-lease.test.ts's.
vi.mock("@karst/os/node", async (importActual) => {
  const actual = await importActual<typeof import("@karst/os/node")>();
  return {
    ...actual,
    nodeDuplexChannel: (await import("@karst/os/testing")).createMemoryDuplexChannel(),
    nodeProcessLocks: { acquire: (name: string) => actual.nodeProcessLocks.acquire(name) },
  };
});
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { nodeDuplexChannel as channel } from "@karst/os/node";
import { nodeControlFileSystem, nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { openProjectAcceptedHistoryReadOnly } from "../src/accepted-history-read-only.js";
import {
  acquireProjectMutationLease,
  projectMutationLeaseReleasedAfter,
  verifyProjectMutationLease,
} from "../src/mutation-lease.js";
import { startControlServer } from "../src/control-server.js";
import { decodeProjectControlReply, encodeProjectControlRequest } from "../src/control-protocol.js";
import {
  probeFixedControlSocket,
  validateProjectRoot,
  type ValidatedProjectRoot,
} from "../src/project-root.js";

const profile = Object.freeze({}) as BrowserRuntimeProfile;
const roots: string[] = [];
const closes: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.allSettled(closes.splice(0).map((close) => close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("keeps long browser-profile lease and control addresses below the canonical root", async () => {
  const parent = await mkdtemp(join(tmpdir(), "karst-browser-long-"));
  roots.push(parent);
  const root = join(parent, "p".repeat(120));
  await mkdir(root);
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "sqlite" } },
      agent: { protocols: ["patch"] },
    }),
  );
  const project = await validateProjectRoot(root, nodeProjectRootFileSystem, profile);
  await mkdir(project.karstDirectory);
  expect(project.controlSocketPath).toBe(join(project.karstDirectory, "sockets", "control.sock"));
  expect(Buffer.byteLength(project.controlSocketPath)).toBeGreaterThan(107);
  const lease = await acquireProjectMutationLease(project, undefined, profile);
  closes.push(() => lease.close());
  expect(lease.socketPath).toBe(join(project.karstDirectory, "claims", "mutation.sock"));
  await verifyProjectMutationLease(project, lease);
  const control = await startControlServer(
    project,
    {
      fs: nodeControlFileSystem,
      channel,
      randomToken: () => "76543210",
    },
    undefined,
    profile,
  );
  closes.push(() => control.close());
  expect(await probeFixedControlSocket(project, nodeProjectRootFileSystem, profile)).toEqual({
    kind: "ready",
  });
  await expect(acquireProjectMutationLease(project, undefined, profile)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_UNAVAILABLE",
    repair: { params: { reason: "held" } },
  });
});

it("opens history read-only under the browser lease the service process holds, not the Linux socket lease", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-read-only-"));
  roots.push(root);
  const project = { root, karstDirectory: join(root, ".karst") } as ValidatedProjectRoot;
  const held = await acquireProjectMutationLease(project, undefined, profile);
  closes.push(() => held.close());
  // The browser profile must use the same process lock as the service process and report its live hold.
  await expect(openProjectAcceptedHistoryReadOnly(project, profile)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_UNAVAILABLE",
    repair: { params: { reason: "held" } },
  });
});

it("verifies a released-after browser lease as its lock hold and keeps it when its close rejects", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-released-after-"));
  roots.push(root);
  const project = { root, karstDirectory: join(root, ".karst") } as ValidatedProjectRoot;
  const inner = await acquireProjectMutationLease(project, undefined, profile);
  closes.push(() => inner.close());
  const failure = new Error("history close failed");
  const kept = projectMutationLeaseReleasedAfter(inner, () => Promise.reject(failure));
  await verifyProjectMutationLease(project, kept);
  await expect(kept.close()).rejects.toBe(failure);
  await verifyProjectMutationLease(project, kept);
  await expect(acquireProjectMutationLease(project, undefined, profile)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_UNAVAILABLE",
    repair: { params: { reason: "held" } },
  });
  const released = projectMutationLeaseReleasedAfter(inner, async () => undefined);
  await released.close();
  // The alias closes through the same hold: neither verifies once it is released.
  await expect(verifyProjectMutationLease(project, released)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_HOST_FAILED",
  });
  await expect(verifyProjectMutationLease(project, inner)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_HOST_FAILED",
  });
});

it("serves the control inspect frame through a published browser address", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-control-"));
  roots.push(root);
  await mkdir(join(root, ".karst"));
  const socketsDirectory = join(root, ".karst", "sockets");
  const controlSocketPath = join(socketsDirectory, "control.sock");
  const project = {
    root,
    karstDirectory: join(root, ".karst"),
    socketsDirectory,
    controlSocketPath,
    configurationPath: join(root, "karst.config.json"),
  } as ValidatedProjectRoot;
  const server = await startControlServer(
    project,
    {
      fs: nodeControlFileSystem,
      channel,
      randomToken: () => "01234567",
    },
    undefined,
    profile,
  );
  closes.push(() => server.close());
  expect(server.publicationIdentity.kind).toBe("browser-channel");
  expect(await probeFixedControlSocket(project, nodeProjectRootFileSystem, profile)).toEqual({
    kind: "ready",
  });
  const socket = await channel.connect(controlSocketPath);
  const chunks: Buffer[] = [];
  const completed = new Promise<Buffer>((resolve, reject) => {
    socket.on("data", (bytes: Buffer) => chunks.push(bytes));
    socket.once("end", () => resolve(Buffer.concat(chunks)));
    socket.once("error", reject);
  });
  socket.end(encodeProjectControlRequest());
  const reply = decodeProjectControlReply(await completed);
  expect(reply).toMatchObject({ ok: true, result: { kind: "inspect" } });
  await server.close();
  closes.pop();
  expect(await probeFixedControlSocket(project, nodeProjectRootFileSystem, profile)).toEqual({
    kind: "absent",
  });
});
