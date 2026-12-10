import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { nodeProcessLocks } from "@karst/os/node";
import { createPathOwnedDirectory } from "../../os/src/path-owned-directory.js";

const pathOwnedDirectory = createPathOwnedDirectory(nodeProcessLocks, 30_000);

import {
  openProviderSessionClaims,
  ProviderSessionClaimError,
} from "../src/provider-session-claims.js";

const A = `paa1_${"a".repeat(32)}`;
const B = `paa1_${"b".repeat(32)}`;

async function withStore(run: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "karst-provider-claims-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe("provider session claims", () => {
  it("uses the selected directory port to confirm transition writes", async () => {
    await withStore(async (directory) => {
      const opened: Array<{ path: string; flags: number }> = [];
      const claims = await openProviderSessionClaims(directory, undefined, {
        openPath: async (path, flags, mode) => {
          opened.push({ path, flags });
          return pathOwnedDirectory.openPath(path, flags, mode);
        },
      });
      const token = await claims.reserveTransition({
        provider: "pi",
        attachmentId: A,
        ownerPid: process.pid,
      });
      expect(token).toMatch(/^[0-9a-f]{32}$/u);
      expect(opened).toEqual([
        { path: directory, flags: constants.O_RDONLY | constants.O_DIRECTORY },
      ]);
      const reopened = await openProviderSessionClaims(directory);
      expect(reopened.heldForAttachment(A)).toEqual({ provider: "pi" });
      await claims.abandonUnlaunched(A);
      expect(opened).toHaveLength(2);
    });
  });

  it("proves owner liveness from the injected start times", async () => {
    await withStore(async (directory) => {
      const starts = new Map<number, string | null>([[4242, "100"]]);
      const facts = {
        startTime: async (pid: number) => {
          if (!starts.has(pid)) throw new Error(`unexpected start-time read for ${pid}`);
          return starts.get(pid)!;
        },
      };
      const claims = await openProviderSessionClaims(directory, facts);
      await expect(
        claims.claim({ provider: "pi", sessionId: "session-1", attachmentId: A, ownerPid: 5151 }),
      ).rejects.toThrow();
      await claims.claim({
        provider: "pi",
        sessionId: "session-1",
        attachmentId: A,
        ownerPid: 4242,
      });
      starts.set(6161, "300");
      await claims.bindChild({
        provider: "pi",
        sessionId: "session-1",
        attachmentId: A,
        childPid: 6161,
      });
      starts.set(5151, "200");
      await expect(
        claims.claim({ provider: "pi", sessionId: "session-1", attachmentId: B, ownerPid: 5151 }),
      ).rejects.toMatchObject({ reason: "session-in-use" });
      // The owner's pid was reused by an unrelated process and the child is gone: the claim is stale.
      starts.set(4242, "101");
      starts.set(6161, null);
      await claims.claim({
        provider: "pi",
        sessionId: "session-1",
        attachmentId: B,
        ownerPid: 5151,
      });
      expect(claims.owner("pi", "session-1")).toBe(B);
    });
  });

  it("keeps a claim whose owner's start time cannot be read", async () => {
    await withStore(async (directory) => {
      let unreadable = false;
      const facts = {
        startTime: async (pid: number) => {
          if (unreadable && pid === 4242)
            throw Object.assign(new Error("stat unreadable"), { code: "EACCES" });
          return pid === 4242 ? "100" : "200";
        },
      };
      const claims = await openProviderSessionClaims(directory, facts);
      await claims.claim({
        provider: "pi",
        sessionId: "session-1",
        attachmentId: A,
        ownerPid: 4242,
      });
      unreadable = true;
      await expect(
        claims.claim({ provider: "pi", sessionId: "session-1", attachmentId: B, ownerPid: 5151 }),
      ).rejects.toMatchObject({ reason: "session-in-use" });
      expect(claims.owner("pi", "session-1")).toBe(A);
    });
  });

  it("persists one provider-scoped owner and refuses simultaneous exact claims", async () => {
    await withStore(async (directory) => {
      const claims = await openProviderSessionClaims(directory);
      const result = await Promise.allSettled([
        claims.claim({
          provider: "pi",
          sessionId: "session-1",
          attachmentId: A,
          ownerPid: process.pid,
        }),
        claims.claim({
          provider: "pi",
          sessionId: "session-1",
          attachmentId: B,
          ownerPid: process.pid,
        }),
      ]);
      expect(result.map((item) => item.status)).toEqual(["fulfilled", "rejected"]);
      expect(result[1]).toMatchObject({ reason: { reason: "session-in-use" } });
      expect(claims.owner("pi", "session-1")).toBe(A);
      await claims.claim({
        provider: "claude",
        sessionId: "session-1",
        attachmentId: B,
        ownerPid: process.pid,
      });
      expect(claims.owner("claude", "session-1")).toBe(B);
      const reopened = await openProviderSessionClaims(directory);
      expect(reopened.owner("pi", "session-1")).toBe(A);
      await expect(
        reopened.claim({
          provider: "pi",
          sessionId: "session-1",
          attachmentId: B,
          ownerPid: process.pid,
        }),
      ).rejects.toBeInstanceOf(ProviderSessionClaimError);
    });
  });

  it("holds an unbound launch and a live child, then releases only after its exit", async () => {
    await withStore(async (directory) => {
      const claims = await openProviderSessionClaims(directory);
      await claims.claim({
        provider: "pi",
        sessionId: "session-1",
        attachmentId: A,
        ownerPid: process.pid,
      });
      await expect(claims.releaseAttachment(A)).rejects.toMatchObject({ reason: "session-in-use" });
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        stdio: "ignore",
      });
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      try {
        if (child.pid === undefined) throw new Error("child did not start");
        await claims.bindChild({
          provider: "pi",
          sessionId: "session-1",
          attachmentId: A,
          childPid: child.pid,
        });
        await expect(claims.releaseAttachment(A)).rejects.toMatchObject({
          reason: "session-in-use",
        });
      } finally {
        child.kill("SIGTERM");
        await closed;
      }
      await claims.releaseAttachment(A);
      expect(claims.owner("pi", "session-1")).toBeUndefined();
    });
  });

  it("releases a Pi Worker session's claim, bound to the service's own pid, on its caller's word", async () => {
    await withStore(async (directory) => {
      const claims = await openProviderSessionClaims(directory);
      const claim = { provider: "pi", sessionId: "session-1", ownerPid: process.pid } as const;
      await claims.claim({ ...claim, attachmentId: A });
      await claims.bindChild({ ...claim, attachmentId: A, childPid: process.pid });
      // The session is live in this process: another attachment cannot take it.
      await expect(claims.claim({ ...claim, attachmentId: B })).rejects.toMatchObject({
        reason: "session-in-use",
      });
      // The caller releases after the session's close; /proc cannot prove an in-process end.
      await claims.releaseAttachment(A);
      await claims.claim({ ...claim, attachmentId: B });
      expect(claims.owner("pi", "session-1")).toBe(B);
      await claims.releaseUnboundAfterExit({ attachmentId: B, childPid: process.pid });
      expect(claims.owner("pi", "session-1")).toBeUndefined();
    });
  });

  it("settles a hook-bound Claude claim after its provider process closes", async () => {
    await withStore(async (directory) => {
      const claims = await openProviderSessionClaims(directory);
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        stdio: "ignore",
      });
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      try {
        if (child.pid === undefined) throw new Error("child did not start");
        await claims.claim({
          provider: "claude",
          sessionId: "session-1",
          attachmentId: A,
          ownerPid: process.pid,
        });
        await expect(
          claims.releaseUnboundAfterExit({ attachmentId: A, childPid: child.pid }),
        ).rejects.toMatchObject({ reason: "transition-in-use" });
      } finally {
        child.kill("SIGTERM");
        await closed;
      }
      await claims.releaseUnboundAfterExit({ attachmentId: A, childPid: child.pid! });
      expect(claims.owner("claude", "session-1")).toBeUndefined();
    });
  });

  it("propagates a late child bind to a Claude SessionStart claim", async () => {
    await withStore(async (directory) => {
      const claims = await openProviderSessionClaims(directory);
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        stdio: "ignore",
      });
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      try {
        if (child.pid === undefined) throw new Error("child did not start");
        await claims.claim({
          provider: "claude",
          sessionId: "karst-launch:one",
          attachmentId: A,
          ownerPid: process.pid,
        });
        await claims.claim({
          provider: "claude",
          sessionId: "conversation-a",
          attachmentId: A,
          ownerPid: process.pid,
        });
        await claims.bindChild({
          provider: "claude",
          sessionId: "karst-launch:one",
          attachmentId: A,
          childPid: child.pid,
        });
        const reopened = await openProviderSessionClaims(directory);
        expect(reopened.owner("claude", "conversation-a")).toBe(A);
      } finally {
        child.kill("SIGTERM");
        await closed;
      }
      await claims.releaseAttachment(A);
      expect(claims.owner("claude", "conversation-a")).toBeUndefined();
    });
  });

  it("reserves New/Fork until an exact session is bound", async () => {
    await withStore(async (directory) => {
      const claims = await openProviderSessionClaims(directory);
      const token = await claims.reserveTransition({
        provider: "pi",
        attachmentId: A,
        ownerPid: process.pid,
      });
      await expect(
        claims.claim({
          provider: "pi",
          sessionId: "new-id",
          attachmentId: B,
          ownerPid: process.pid,
        }),
      ).rejects.toMatchObject({ reason: "transition-in-use" });
      await expect(
        claims.finishTransition({ attachmentId: B, token, sessionId: "new-id" }),
      ).rejects.toMatchObject({ reason: "claim-invalid" });
      await claims.finishTransition({ attachmentId: A, token, sessionId: "new-id" });
      expect(claims.owner("pi", "new-id")).toBe(A);
      await claims.abandonUnlaunched(A);
      expect(claims.owner("pi", "new-id")).toBeUndefined();
    });
  });

  it("retains a spawned transition until its child has closed", async () => {
    await withStore(async (directory) => {
      const claims = await openProviderSessionClaims(directory);
      const token = await claims.reserveTransition({
        provider: "pi",
        attachmentId: A,
        ownerPid: process.pid,
      });
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        stdio: "ignore",
      });
      const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      try {
        if (child.pid === undefined) throw new Error("child did not start");
        await claims.bindTransitionChild({ attachmentId: A, token, childPid: child.pid });
        await expect(
          claims.releaseUnboundAfterExit({ attachmentId: A, childPid: child.pid }),
        ).rejects.toMatchObject({ reason: "transition-in-use" });
      } finally {
        child.kill("SIGTERM");
        await closed;
      }
      await claims.releaseUnboundAfterExit({ attachmentId: A, childPid: child.pid! });
      await claims.releaseAttachment(A);
      // The released reservation no longer holds New/Fork for another attachment.
      await claims.claim({
        provider: "pi",
        sessionId: "new-id",
        attachmentId: B,
        ownerPid: process.pid,
      });
      expect(claims.owner("pi", "new-id")).toBe(B);
    });
  });

  it("reclaims a crashed owner only after its recorded child is dead", async () => {
    await withStore(async (directory) => {
      const owner = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        stdio: "ignore",
      });
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
        stdio: "ignore",
      });
      const ownerClosed = new Promise<void>((resolve) => owner.once("close", () => resolve()));
      const childClosed = new Promise<void>((resolve) => child.once("close", () => resolve()));
      try {
        if (owner.pid === undefined || child.pid === undefined)
          throw new Error("processes did not start");
        const first = await openProviderSessionClaims(directory);
        await first.claim({
          provider: "pi",
          sessionId: "session-1",
          attachmentId: A,
          ownerPid: owner.pid,
        });
        await first.bindChild({
          provider: "pi",
          sessionId: "session-1",
          attachmentId: A,
          childPid: child.pid,
        });
        owner.kill("SIGTERM");
        await ownerClosed;
        const whileChildRuns = await openProviderSessionClaims(directory);
        expect(whileChildRuns.owner("pi", "session-1")).toBe(A);
        child.kill("SIGTERM");
        await childClosed;
        const restarted = await openProviderSessionClaims(directory);
        expect(restarted.owner("pi", "session-1")).toBeUndefined();
        await restarted.claim({
          provider: "pi",
          sessionId: "session-1",
          attachmentId: B,
          ownerPid: process.pid,
        });
        expect(restarted.owner("pi", "session-1")).toBe(B);
      } finally {
        owner.kill("SIGTERM");
        child.kill("SIGTERM");
      }
    });
  });
});
