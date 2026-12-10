// The guest network relay's host list (`web/guest-relay-hosts.js`), matched as the
// relay matches `ALLOW_HOSTNAME`: a listed name and its subdomains, never a lookalike suffix.
import { describe, expect, it } from "vitest";

import {
  GUEST_RELAY_HOSTS,
  PAGE_FETCHED_HOSTS,
  relayAdmits,
  relayRouted,
} from "../../web/guest-relay-hosts.js";

describe("guest relay hosts", () => {
  it("admits listed names and their subdomains, not lookalikes", () => {
    for (const host of [
      "platform.claude.com",
      "PLATFORM.CLAUDE.COM",
      "auth.openai.com",
      "api.openai.com",
      "x.chatgpt.com",
      "api.business.githubcopilot.com",
      "api.anthropic.com",
      "openrouter.ai",
      "api.typesafe.ai",
      "eu.api.typesafe.ai",
      "auth.kimi.com",
      "api.kimi.com",
      "auth.meta.com",
      "api.meta.ai",
      "auth.x.ai",
      "api.x.ai",
    ]) {
      expect(relayAdmits(host), host).toBe(true);
    }
    for (const host of [
      "claude.com",
      "evilchatgpt.com",
      "chatgpt.com.evil.example",
      "githubcopilot.com",
      "openai.com",
      "pi.dev",
      "",
      "platform.claude.com.",
      "api.typesafe.ai.",
      "evilapi.typesafe.ai",
      "api.typesafe.ai.evil.example",
      "chatgpt.com..",
      "kimi.com",
      "meta.ai",
      "x.ai",
      "evilapi.x.ai",
    ]) {
      expect(relayAdmits(host), host).toBe(false);
    }
  });

  it("routes over the relay every admitted host except those the browser reaches itself", () => {
    expect(PAGE_FETCHED_HOSTS.every((host) => GUEST_RELAY_HOSTS.includes(host))).toBe(true);
    expect(GUEST_RELAY_HOSTS.filter((host) => relayRouted(host))).toEqual([
      "platform.claude.com",
      "auth.openai.com",
      "chatgpt.com",
      "github.com",
      "api.github.com",
      "api.individual.githubcopilot.com",
      "api.business.githubcopilot.com",
      "api.enterprise.githubcopilot.com",
      "auth.kimi.com",
      "api.kimi.com",
      "auth.meta.com",
      "api.meta.ai",
      "auth.x.ai",
      "api.typesafe.ai",
      "ai-gateway.vercel.sh",
      "opencode.ai",
      "api.cloudflare.com",
    ]);
    expect(relayRouted("eu.api.anthropic.com")).toBe(false);
    // On api.anthropic.com every bearer is a subscription token; on api.openai.com every bearer but an
    // `sk-` API key is (Sign in with ChatGPT), on api.x.ai every bearer but an `xai-` API key is
    // (SuperGrok/X Premium); OpenRouter's bearer is its API key.
    expect(relayRouted("api.anthropic.com", { bearer: "sk-ant-oat01-t" })).toBe(true);
    expect(relayRouted("api.openai.com", { bearer: "eyJhbGciOi.t" })).toBe(true);
    expect(relayRouted("api.openai.com", { bearer: "sk-proj-k" })).toBe(false);
    expect(relayRouted("api.openai.com")).toBe(false);
    expect(relayRouted("api.x.ai", { bearer: "eyJhbGciOi.t" })).toBe(true);
    expect(relayRouted("api.x.ai", { bearer: "xai-k" })).toBe(false);
    expect(relayRouted("api.x.ai")).toBe(false);
    expect(relayRouted("openrouter.ai", { bearer: "sk-or-k" })).toBe(false);
    // OpenRouter's Anthropic-format endpoint takes the relay whatever the bearer: its browser
    // preflight refuses Anthropic's headers. Its other paths stay on the page.
    expect(relayRouted("openrouter.ai", { path: "/api/v1/messages" })).toBe(true);
    expect(relayRouted("openrouter.ai", { bearer: "sk-or-k", path: "/api/v1/messages" })).toBe(
      true,
    );
    expect(relayRouted("openrouter.ai", { path: "/api/v1/chat/completions" })).toBe(false);
    expect(relayRouted("openrouter.ai", { path: "/api/v1/systemone" })).toBe(false);
    expect(relayRouted("openrouter.ai", { path: "/api/v1/messages/count" })).toBe(false);
    // The path rule is OpenRouter's alone.
    expect(relayRouted("api.anthropic.com", { path: "/api/v1/messages" })).toBe(false);
    expect(relayRouted("example.com", { path: "/api/v1/messages" })).toBe(false);
    expect(relayRouted("api.typesafe.ai")).toBe(true);
    expect(relayRouted("api.typesafe.ai.")).toBe(false);
  });
});
