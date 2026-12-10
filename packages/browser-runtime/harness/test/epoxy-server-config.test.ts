// The hosted WISP relay's configuration (backlog #1039): generated from `GUEST_RELAY_HOSTS`,
// never empty, and admitting what `relayAdmits` admits, lookalike suffixes refused.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  EPOXY_SERVER_CONFIG_PATH,
  epoxyServerConfig,
  hostPattern,
} from "../src/epoxy-server-config.js";
import { GUEST_RELAY_HOSTS, relayAdmits } from "../../web/guest-relay-hosts.js";

const CONFIG = fileURLToPath(new URL(`../../../../${EPOXY_SERVER_CONFIG_PATH}`, import.meta.url));

describe("epoxy-server configuration", () => {
  // `deploy/` is absent from the public mirror; there the file has nothing to drift from.
  it.skipIf(!existsSync(CONFIG))(
    "is checked in as generated from the relay's host list",
    async () => {
      expect(
        await readFile(CONFIG, "utf8"),
        "pnpm --filter @karst/browser-runtime gen:epoxy-server-config",
      ).toBe(epoxyServerConfig());
    },
  );

  it("allows exactly the listed hosts and their subdomains, as relayAdmits does", () => {
    const patterns = GUEST_RELAY_HOSTS.map((host) => new RegExp(hostPattern(host), "u"));
    const admits = (host: string) => patterns.some((pattern) => pattern.test(host));
    for (const host of [
      ...GUEST_RELAY_HOSTS,
      "x.chatgpt.com",
      "eu.api.typesafe.ai",
      "a.b.api.openai.com",
      "us-east-1.api.x.ai",
    ]) {
      expect(admits(host), host).toBe(true);
      expect(relayAdmits(host), host).toBe(true);
    }
    for (const host of [
      "evilchatgpt.com",
      "chatgpt.com.evil.example",
      "evilapi.typesafe.ai",
      "openai.com",
      "githubcopilot.com",
      "x.ai",
      "evilapi.x.ai",
      "api.x.ai.evil.example",
      "meta.ai",
      "platform.claude.com.",
      "chatgpt.com..",
      "api.openai.com:443",
      "pi.dev",
      "",
    ]) {
      expect(admits(host), host).toBe(false);
      expect(relayAdmits(host), host).toBe(false);
    }
  });

  // The zone's rate rule counts only WebSocket upgrades, so each WISP connection (one page) gets
  // its own speed limit, and only port 443 is reachable: every relayed call is HTTPS.
  it("limits each connection's speed and admits port 443 only", () => {
    const config = epoxyServerConfig();
    expect(config).toContain("\nread_limit = 4_000_000\nwrite_limit = 1_000_000\n");
    expect(config).toContain("\nblock_ports = [[1, 65535]]\nallow_ports = [[443, 443]]\n");
  });

  it("refuses an empty host list, which would admit every host", () => {
    expect(() => epoxyServerConfig([])).toThrow("empty");
  });
});
