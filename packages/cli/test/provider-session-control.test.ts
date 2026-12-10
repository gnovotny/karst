import { createServer, type Server } from "node:net";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PROJECT_CONTROL_PROTOCOL,
  PROJECT_CONTROL_REVISION,
  decodeProjectControlRequest,
  encodeProjectControlReply,
  providerSessionErrorProjectControlReply,
  providerSessionProjectControlReply,
  providerSessionSelectionErrorProjectControlReply,
  type LocatedProjectRoot,
} from "@karst/project-service";
import type { DuplexChannel } from "@karst/os";
import { nodeDuplexChannel } from "@karst/os/node";
import { createMemoryDuplexChannel } from "@karst/os/testing";
import { providerSessionControl } from "../src/project/control-client.js";

const roots: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function peer(reply: Uint8Array): Promise<{
  readonly project: LocatedProjectRoot;
  readonly transport: DuplexChannel;
  readonly requests: unknown[];
}> {
  const root = await mkdtemp(join(tmpdir(), "karst-provider-session-control-"));
  roots.push(root);
  const karstDirectory = join(root, ".karst");
  const socketsDirectory = join(karstDirectory, "sockets");
  await mkdir(socketsDirectory, { recursive: true });
  const controlSocketPath = join(socketsDirectory, "control.sock");
  const requests: unknown[] = [];
  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.once("end", () => {
      requests.push(decodeProjectControlRequest(Buffer.concat(chunks)));
      socket.end(reply);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(controlSocketPath, resolve);
  });
  const project: LocatedProjectRoot = Object.freeze({
    root,
    configurationPath: join(root, "karst.config.json"),
    karstDirectory,
    socketsDirectory,
    controlSocketPath,
  });
  return { project, transport: nodeDuplexChannel, requests };
}

describe("provider-session control client", () => {
  it("sends a credentialed status request and returns only the occupancy bit", async () => {
    const remote = await peer(
      encodeProjectControlReply(
        providerSessionProjectControlReply({
          kind: "provider-session",
          inUse: true,
        }),
      ),
    );
    const result = await providerSessionControl(remote.project, remote.transport, {
      action: "status",
      attachmentId: `paa1_${"a".repeat(32)}`,
      credential: "secret",
      provider: "pi",
      sessionId: "conversation-1",
    });
    expect(result).toEqual({ kind: "provider-session", inUse: true });
    expect(remote.requests).toEqual([
      {
        protocol: PROJECT_CONTROL_PROTOCOL,
        revision: PROJECT_CONTROL_REVISION,
        method: "provider-session",
        action: "status",
        attachmentId: `paa1_${"a".repeat(32)}`,
        credential: "secret",
        provider: "pi",
        sessionId: "conversation-1",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("owner");
  });

  it("preserves reasoned session-in-use refusals through KST_PROVIDER_SESSION_IN_USE", async () => {
    const remote = await peer(
      encodeProjectControlReply(
        providerSessionErrorProjectControlReply({
          provider: "pi",
          sessionId: "conversation-1",
          reason: "session-in-use",
        }),
      ),
    );
    await expect(
      providerSessionControl(remote.project, remote.transport, {
        action: "claim",
        attachmentId: `paa1_${"a".repeat(32)}`,
        credential: "secret",
        provider: "pi",
        sessionId: "conversation-1",
      }),
    ).rejects.toMatchObject({
      code: "KST_PROVIDER_SESSION_IN_USE",
      repair: { params: { reason: "session-in-use" } },
    });
  });

  it("preserves the refusal of a non-Helm conversation through KST_PROVIDER_SESSION_UNSELECTABLE", async () => {
    const remote = await peer(
      encodeProjectControlReply(
        providerSessionSelectionErrorProjectControlReply({
          provider: "pi",
          reason: "not-development-conversation",
        }),
      ),
    );
    await expect(
      providerSessionControl(remote.project, remote.transport, {
        action: "claim",
        attachmentId: `paa1_${"a".repeat(32)}`,
        credential: "secret",
        provider: "pi",
        sessionId: "program-1",
      }),
    ).rejects.toMatchObject({
      code: "KST_PROVIDER_SESSION_UNSELECTABLE",
      repair: {
        id: "choose-or-start-provider-session",
        params: { provider: "pi", reason: "not-development-conversation" },
      },
    });
  });
});

describe("control client reply idle timeout", () => {
  // provider-session requests carry the 60 s idle bound; fake timers make it cheap to cross.
  const REPLY_IDLE_MS = 60_000;
  const project: LocatedProjectRoot = Object.freeze({
    root: "/memory",
    configurationPath: "/memory/karst.config.json",
    karstDirectory: "/memory/.karst",
    socketsDirectory: "/memory/.karst/sockets",
    controlSocketPath: "/memory/.karst/sockets/control.sock",
  });
  const status = {
    action: "status",
    attachmentId: `paa1_${"a".repeat(32)}`,
    credential: "secret",
    provider: "pi",
    sessionId: "conversation-1",
  } as const;

  afterEach(() => {
    vi.useRealTimers();
  });

  it("restarts the bound on every reply chunk, so a slow trickle longer than the bound succeeds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const channel = createMemoryDuplexChannel();
    const reply = Buffer.from(
      encodeProjectControlReply(
        providerSessionProjectControlReply({
          kind: "provider-session",
          inUse: true,
        }),
      ),
    );
    const pieces = [reply.subarray(0, 5), reply.subarray(5, 10), reply.subarray(10)];
    await channel.listen(project.controlSocketPath, { allowHalfOpen: true }, (connection) => {
      connection.resume();
      connection.once("end", () => {
        const next = (): void => {
          const piece = pieces.shift()!;
          if (pieces.length === 0) connection.end(piece);
          else {
            connection.write(piece);
            setTimeout(next, (REPLY_IDLE_MS * 2) / 3);
          }
        };
        setTimeout(next, (REPLY_IDLE_MS * 2) / 3);
      });
    });

    const result = providerSessionControl(project, channel, status);
    for (let step = 0; step < 3; step += 1)
      await vi.advanceTimersByTimeAsync((REPLY_IDLE_MS * 2) / 3);
    await expect(result).resolves.toEqual({ kind: "provider-session", inUse: true });
  });

  it("fails with read-failed when an accepted connection never replies", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const channel = createMemoryDuplexChannel();
    await channel.listen(project.controlSocketPath, { allowHalfOpen: true }, (connection) => {
      connection.resume();
    });

    const result = providerSessionControl(project, channel, status);
    const settled = expect(result).rejects.toMatchObject({
      code: "KST_CONTROL_CONNECTION_FAILED",
      message: expect.stringContaining("timed out waiting for reply"),
      repair: { params: { component: "project-control", reason: "read-failed" } },
    });
    await vi.advanceTimersByTimeAsync(REPLY_IDLE_MS - 1);
    let early = false;
    void result.catch(() => {
      early = true;
    });
    await Promise.resolve();
    expect(early).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
  });
});
