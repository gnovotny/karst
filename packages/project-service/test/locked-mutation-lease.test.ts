import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import type { ProcessLocks } from "@karst/os";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";
import { nodeProcessLocks } from "@karst/os/node";
import { acquireLockedProjectMutationLease } from "../src/locked-mutation-lease.js";
import { acquireProjectMutationLease, verifyProjectMutationLease } from "../src/mutation-lease.js";
import { projectIpcPaths } from "../src/project-ipc-paths.js";

const profile = Object.freeze({}) as BrowserRuntimeProfile;
const roots: string[] = [];
const closes: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.allSettled(closes.splice(0).map((close) => close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function project(): Promise<{ root: string; karstDirectory: string }> {
  const root = await mkdtemp(join(tmpdir(), "karst-locked-lease-"));
  roots.push(root);
  return { root, karstDirectory: join(root, ".karst") };
}

const variants: Array<[string, ProcessLocks]> = [
  ...(process.platform === "linux" || process.platform === "darwin"
    ? [["native process locks", nodeProcessLocks] as [string, ProcessLocks]]
    : []),
];

describe.each(variants)("locked project mutation lease (%s)", (_label, locks) => {
  it("refuses a second holder as held and verifies only while live", async () => {
    const target = await project();
    const lease = await acquireLockedProjectMutationLease(target, locks);
    closes.push(() => lease.close());
    expect(lease.socketPath).toBe(join(target.karstDirectory, "claims", "mutation.sock"));
    expect(lease.identity.dev).toBe(0);
    expect(lease.ownershipToken).toMatch(/^[0-9a-f]{8}$/u);
    await expect(stat(lease.socketPath)).rejects.toMatchObject({ code: "ENOENT" });
    await verifyProjectMutationLease(target, lease);
    await expect(acquireLockedProjectMutationLease(target, locks, 0)).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { path: lease.socketPath, reason: "held" } },
    });
    await expect(
      verifyProjectMutationLease({ ...target, root: target.root + "-other" }, lease),
    ).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { reason: "publication-mismatch" } },
    });

    await lease.close();
    await expect(verifyProjectMutationLease(target, lease)).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { reason: "publication-mismatch" } },
    });
    const successor = await acquireLockedProjectMutationLease(target, locks);
    closes.push(() => successor.close());
    expect(successor.identity.ino).not.toBe(lease.identity.ino);
    await verifyProjectMutationLease(target, successor);
  });

  it("waits up to its bound for a held lock: granted when it is released within it, refused after it", async () => {
    const target = await project();
    const lease = await acquireLockedProjectMutationLease(target, locks);
    closes.push(() => lease.close());
    const started = Date.now();
    await expect(acquireLockedProjectMutationLease(target, locks, 300)).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_UNAVAILABLE",
      repair: { params: { reason: "held" } },
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);

    const waiting = acquireLockedProjectMutationLease(target, locks, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await lease.close();
    const successor = await waiting;
    closes.push(() => successor.close());
    await verifyProjectMutationLease(target, successor);
  });

  it("fails verification when its lock is lost without close", async () => {
    const target = await project();
    let release!: () => Promise<void>;
    let held = true;
    const losing: ProcessLocks = {
      async acquire(name, options) {
        const hold = (await locks.acquire(name, options))!;
        release = () => hold.release();
        return {
          get held() {
            return held && hold.held;
          },
          release: () => hold.release(),
        };
      },
    };
    const lease = await acquireLockedProjectMutationLease(target, losing);
    closes.push(() => lease.close());
    await verifyProjectMutationLease(target, lease);
    held = false;
    await release();
    await expect(verifyProjectMutationLease(target, lease)).rejects.toMatchObject({
      code: "KST_MUTATION_LEASE_HOST_FAILED",
      repair: { params: { reason: "publication-mismatch" } },
    });
  });
});

it("maps a lock failure to a host failure, not a refusal", async () => {
  const target = await project();
  const failing: ProcessLocks = { acquire: () => Promise.reject(new Error("no lock service")) };
  await expect(acquireLockedProjectMutationLease(target, failing)).rejects.toMatchObject({
    code: "KST_MUTATION_LEASE_HOST_FAILED",
    repair: { params: { reason: "bind-failed" } },
  });
});

it("selects the locked lease for the browser profile, which waits for a held lock", async () => {
  const target = await project();
  const lease = await acquireProjectMutationLease(target, undefined, profile);
  closes.push(() => lease.close());
  await verifyProjectMutationLease(target, lease);
  // As a service restarted after its authoring thread died finds the dead thread's lock held.
  const waiting = acquireProjectMutationLease(target, undefined, profile);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await lease.close();
  const successor = await waiting;
  closes.push(() => successor.close());
  await verifyProjectMutationLease(target, successor);
});

describe.runIf(process.platform === "linux" || process.platform === "darwin")(
  "macOS selection",
  () => {
    it("selects the locked lease on darwin, which refuses a held lock at once", async () => {
      const target = await project();
      const lease = await acquireProjectMutationLease(target, undefined, undefined, "darwin");
      closes.push(() => lease.close());
      await expect(stat(lease.socketPath)).rejects.toMatchObject({ code: "ENOENT" });
      await verifyProjectMutationLease(target, lease);
      const started = Date.now();
      await expect(
        acquireProjectMutationLease(target, undefined, undefined, "darwin"),
      ).rejects.toMatchObject({
        code: "KST_MUTATION_LEASE_UNAVAILABLE",
        repair: { params: { reason: "held" } },
      });
      expect(Date.now() - started).toBeLessThan(1_000);
      await lease.close();
      const successor = await acquireProjectMutationLease(target, undefined, undefined, "darwin");
      closes.push(() => successor.close());
      await verifyProjectMutationLease(target, successor);
    });

    it("names the address projectIpcPaths names when a long root moves the sockets", async () => {
      const root = join(tmpdir(), "karst-locked-lease-" + "x".repeat(120));
      const target = { root, karstDirectory: join(root, ".karst") };
      const lease = await acquireProjectMutationLease(target, undefined, undefined, "darwin");
      closes.push(() => lease.close());
      expect(lease.socketPath).toBe(projectIpcPaths(target).mutationSocketPath);
      expect(lease.socketPath.startsWith(target.karstDirectory)).toBe(false);
      await verifyProjectMutationLease(target, lease);
    });

    it("refuses a platform with neither lease", async () => {
      await expect(
        acquireProjectMutationLease(await project(), undefined, undefined, "win32"),
      ).rejects.toMatchObject({
        code: "KST_MUTATION_LEASE_HOST_FAILED",
        repair: { params: { reason: "bind-failed" } },
      });
    });
  },
);
