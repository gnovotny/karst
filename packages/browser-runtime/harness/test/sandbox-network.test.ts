import { describe, expect, it } from "vitest";

import { sandboxNetworkPolicy } from "../../web/sandbox-network.js";

describe("supervisor sandbox network", () => {
  it("routes guest egress over the page's WISP relay", () => {
    expect(sandboxNetworkPolicy({ wisp: { url: "wss://relay.karstbox.example/" } })).toEqual({
      mode: "relay",
      wisp: { url: "wss://relay.karstbox.example/", hosts: [] },
    });
    expect(sandboxNetworkPolicy({ wisp: { url: "ws://127.0.0.1:8787/" } }).mode).toBe("relay");
  });

  it("takes a same-origin HTTP relay alone or with WISP for its listed hosts", () => {
    expect(sandboxNetworkPolicy({ http: "/relay" })).toEqual({ mode: "relay", http: "/relay" });
    expect(
      sandboxNetworkPolicy({
        http: "/relay",
        wisp: { url: "wss://wisp.example/wisp/", hosts: ["chatgpt.com"] },
      }),
    ).toEqual({
      mode: "relay",
      http: "/relay",
      wisp: { url: "wss://wisp.example/wisp/", hosts: ["chatgpt.com"] },
    });
  });

  it("has no relay when the page configures none", () => {
    expect(sandboxNetworkPolicy(undefined)).toEqual({ mode: "none" });
  });

  it("refuses any other network shape", () => {
    for (const network of [
      null,
      {},
      [],
      { mode: "wisp", url: "wss://relay.example/" },
      { wisp: {} },
      { wisp: { url: "https://relay.example/" } },
      { wisp: { url: "wss://user:pass@relay.example/" } },
      { wisp: { url: "wss://relay.example/", dnsUrl: "http://dns.example/dns-query" } },
      { wisp: { url: "wss://relay.example/" }, peers: [] },
      // Hosts route `fetch` away from the HTTP relay, so they need one.
      { wisp: { url: "wss://relay.example/", hosts: ["chatgpt.com"] } },
      { http: "/relay", wisp: { url: "wss://relay.example/", hosts: ["chatgpt.com."] } },
      { http: "/relay", wisp: { url: "wss://relay.example/", hosts: ["ChatGPT.com"] } },
      { http: "/relay", wisp: { url: "wss://relay.example/", hosts: "chatgpt.com" } },
      // The HTTP relay is a same-origin path.
      { http: "https://relay.example/relay" },
      { http: "//relay.example/relay" },
      { http: "relay" },
      { http: "/relay?x=1" },
      { http: 1 },
    ]) {
      expect(() => sandboxNetworkPolicy(network), JSON.stringify(network)).toThrow(
        "sandbox network is invalid",
      );
    }
  });
});
