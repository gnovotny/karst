import { isAbsolute, resolve } from "node:path";

import { canonicalJson } from "./mcp-framing.js";

export type AgentMcpInvocationOwnerModeV1 = "forwarded" | "proxy-owned";

export interface AgentMcpClientConfigV1 {
  readonly socketPath: string;
  readonly credential: string;
  readonly invocationOwner: AgentMcpInvocationOwnerModeV1;
  /**
   * Where the client's session hook publishes the current conversation id.
   * Proxy-owned only: a forwarding client sends its own attachment metadata.
   */
  readonly sessionKeyPath?: string;
  /**
   * The source-recovery record root; the proxy keeps one pending record per published session key
   * beside it. Proxy-owned only: a forwarding client keeps its own.
   */
  readonly sourceRecoveryRecordPath?: string;
}

export class AgentMcpClientConfigError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(`agent MCP proxy: ${message}`, options);
    this.name = "AgentMcpClientConfigError";
  }
}

function exactRecord(value: unknown, keys: readonly string[], at: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentMcpClientConfigError(`${at} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const actual = Object.keys(record).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new AgentMcpClientConfigError(`${at} keys are invalid`);
  }
  return record;
}

const PROXY_OWNED_PATHS = ["sessionKeyPath", "sourceRecoveryRecordPath"] as const;

export function ownAgentMcpClientConfigV1(value: unknown): AgentMcpClientConfigV1 {
  const present = PROXY_OWNED_PATHS.filter(
    (key) => value !== null && typeof value === "object" && Object.hasOwn(value, key),
  );
  const config = exactRecord(
    value,
    ["credential", "invocationOwner", "socketPath", ...present],
    "agent mcp-client config",
  );
  const socketPath = config.socketPath;
  const credential = config.credential;
  const invocationOwner = config.invocationOwner;
  if (
    typeof socketPath !== "string" ||
    !isAbsolute(socketPath) ||
    resolve(socketPath) !== socketPath
  ) {
    throw new AgentMcpClientConfigError("mcp-client socketPath must be normalized and absolute");
  }
  if (typeof credential !== "string" || credential.length === 0 || credential.includes("\0")) {
    throw new AgentMcpClientConfigError("mcp-client credential is invalid");
  }
  if (invocationOwner !== "forwarded" && invocationOwner !== "proxy-owned") {
    throw new AgentMcpClientConfigError("mcp-client invocationOwner is invalid");
  }
  const paths: Partial<Record<(typeof PROXY_OWNED_PATHS)[number], string>> = {};
  for (const key of present) {
    const path = config[key];
    if (
      invocationOwner !== "proxy-owned" ||
      typeof path !== "string" ||
      !isAbsolute(path) ||
      resolve(path) !== path
    ) {
      throw new AgentMcpClientConfigError(
        `mcp-client ${key} must be normalized, absolute and proxy-owned`,
      );
    }
    paths[key] = path;
  }
  return Object.freeze({ socketPath, credential, invocationOwner, ...paths });
}

export function encodeAgentMcpClientConfigV1(value: unknown): string {
  return `${canonicalJson(ownAgentMcpClientConfigV1(value))}\n`;
}
