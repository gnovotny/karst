import { describe, expect, it } from "vitest";

import {
  encodeAgentMcpClientConfigV1,
  ownAgentMcpClientConfigV1,
} from "@karst/project-service/agent-provider";

const config = Object.freeze({
  socketPath: "/tmp/project/.karst/sockets/agent.sock",
  credential: "one-use-credential",
  invocationOwner: "forwarded" as const,
});

describe("agent MCP client config codec", () => {
  it("owns exactly socketPath, credential, and invocation owner mode", () => {
    expect(ownAgentMcpClientConfigV1(config)).toEqual(config);
    expect(() => ownAgentMcpClientConfigV1({ ...config, workspaceId: "aw1_secret" })).toThrowError(
      /keys/i,
    );
  });

  it.each([
    ["absolute socket path", { ...config, socketPath: "sockets/agent.sock" }],
    ["credential", { ...config, credential: "" }],
    ["invocation owner", { ...config, invocationOwner: "caller-owned" }],
  ])("refuses an invalid %s", (_label, value) => {
    expect(() => ownAgentMcpClientConfigV1(value)).toThrowError();
  });

  it("encodes the strictly owned routing descriptor as exact canonical bytes", () => {
    const encoded = encodeAgentMcpClientConfigV1(config);
    expect(encoded).toBe(
      '{"credential":"one-use-credential","invocationOwner":"forwarded","socketPath":"/tmp/project/.karst/sockets/agent.sock"}\n',
    );
    expect(ownAgentMcpClientConfigV1(JSON.parse(encoded))).toEqual(config);
  });

  it.each(["sessionKeyPath", "sourceRecoveryRecordPath"] as const)(
    "owns %s only in proxy-owned mode",
    (key) => {
      const keyed = {
        ...config,
        invocationOwner: "proxy-owned" as const,
        [key]: "/tmp/project/.karst/tmp/agent/claude-file",
      };
      expect(ownAgentMcpClientConfigV1(keyed)).toEqual(keyed);
      expect(() =>
        ownAgentMcpClientConfigV1({ ...keyed, invocationOwner: "forwarded" }),
      ).toThrowError(/proxy-owned/);
      expect(() => ownAgentMcpClientConfigV1({ ...keyed, [key]: "agent/key" })).toThrowError(
        /absolute/,
      );
    },
  );
});
