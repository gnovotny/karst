import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import { encodeAgentMcpClientConfigV1 } from "@karst/project-service/agent-provider";

vi.mock("../src/project/control-client.js", () => ({
  providerSessionControlAtSocket: vi.fn(),
}));

import { providerSessionControlAtSocket } from "../src/project/control-client.js";
import { recordAgentSessionKey } from "../src/project/agent-mcp-proxy.js";

const directories: string[] = [];
afterEach(async () => {
  vi.mocked(providerSessionControlAtSocket).mockReset();
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("Claude SessionStart provider claim", () => {
  it("publishes a conversation key only after its exact claim succeeds", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-claude-claim-"));
    directories.push(directory);
    const keyPath = join(directory, "session-key");
    const clientConfigPath = join(directory, "mcp-client.json");
    const controlSocketPath = join(directory, "control.sock");
    const attachmentId = `paa1_${"a".repeat(32)}`;
    await writeFile(
      clientConfigPath,
      encodeAgentMcpClientConfigV1({
        socketPath: join(directory, "agent.sock"),
        credential: "private-credential",
        invocationOwner: "proxy-owned",
        sessionKeyPath: keyPath,
      }),
      { mode: 0o600 },
    );
    const record = () =>
      recordAgentSessionKey({
        keyPath,
        stdin: Readable.from([JSON.stringify({ session_id: "conversation-a", source: "startup" })]),
        providerClaim: { clientConfigPath, attachmentId, controlSocketPath },
      });

    vi.mocked(providerSessionControlAtSocket).mockRejectedValueOnce(new Error("session in use"));
    await expect(record()).rejects.toThrow("session in use");
    await expect(readFile(keyPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    vi.mocked(providerSessionControlAtSocket).mockResolvedValueOnce({ kind: "provider-session" });
    await record();
    expect(await readFile(keyPath, "utf8")).toBe("conversation-a");
    expect(providerSessionControlAtSocket).toHaveBeenCalledWith(controlSocketPath, {
      action: "claim",
      attachmentId,
      credential: "private-credential",
      provider: "claude",
      sessionId: "conversation-a",
    });
  });
});
