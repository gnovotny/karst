// The sandbox CSP's connect-src admits every https host (the npm registry and https tarball hosts
// among them) and lists the model bridge's provider origins, the WISP relay and the telemetry
// origin that https: does not already admit.
import { describe, expect, it } from "vitest";

import { browserModelRouteOrigins } from "../../../project-service/src/browser-helm-launch.js";
import { headerTable } from "../../src/headers";
import { startOrigins } from "../../src/origins";
import { expected113 } from "./expected-headers";

const origins = {
  app: "http://127.0.0.1:1",
  sandbox: "http://127.0.0.1:2",
  preview: "http://127.0.0.1:3",
};
const connectSrc = (table: ReturnType<typeof headerTable>): string =>
  table.sandbox["content-security-policy"]!.split("; ").find((directive) =>
    directive.startsWith("connect-src "),
  )!;

describe("sandbox connect-src", () => {
  it("uses one isolated host policy and self frame source in single mode", () => {
    const single = { app: origins.sandbox, sandbox: origins.sandbox, preview: origins.sandbox };
    const table = headerTable(single);
    expect(table).toEqual(expected113(single));
    expect(table.app).toEqual(table.sandbox);
    expect(table.preview).toEqual(table.sandbox);
    expect(table.sandbox["content-security-policy"]).toContain("frame-src 'self'");
    expect(table.sandbox["cross-origin-opener-policy"]).toBe("same-origin");
    expect(table.sandbox["cross-origin-embedder-policy"]).toBe("require-corp");
  });
  it("admits the sandbox's own origin and every https host when nothing else is configured", () => {
    expect(connectSrc(headerTable(origins))).toBe("connect-src 'self' https:");
    expect(headerTable(origins)).toEqual(expected113(origins));
  });

  it("lists the provider routes, the WISP relay and telemetry that https: does not admit", () => {
    const connect = {
      providers: browserModelRouteOrigins(),
      wisp: "wss://relay.karstbox.example",
      telemetry: "https://telemetry.karstbox.example",
    };
    const table = headerTable(origins, connect);
    expect(connectSrc(table)).toBe("connect-src 'self' https: wss://relay.karstbox.example");
    // A local provider mock or telemetry over http: is listed.
    expect(
      connectSrc(
        headerTable(origins, {
          providers: ["http://127.0.0.1:9000"],
          telemetry: "http://127.0.0.1:9001",
        }),
      ),
    ).toBe("connect-src 'self' https: http://127.0.0.1:9000 http://127.0.0.1:9001");
    expect(table).toEqual(expected113(origins, connect));
    // Only the sandbox row changes; the isolation headers stay fixed.
    expect({ app: table.app, preview: table.preview }).toEqual({
      app: headerTable(origins).app,
      preview: headerTable(origins).preview,
    });
  });

  it("refuses an origin that is not exact or not of its kind", () => {
    expect(() => headerTable(origins, { providers: ["https://api.openai.com/v1"] })).toThrow(
      "provider origin must be exact",
    );
    expect(() => headerTable(origins, { providers: ["wss://api.openai.com"] })).toThrow(
      "provider origin must be exact",
    );
    expect(() => headerTable(origins, { wisp: "https://relay.example" })).toThrow(
      "WISP relay origin must be exact",
    );
    expect(() => headerTable(origins, { wisp: "wss://relay.example/wisp/" })).toThrow(
      "WISP relay origin must be exact",
    );
    expect(() => headerTable(origins, { telemetry: "not a url" })).toThrow(
      "telemetry origin must be exact",
    );
  });

  it("is what the local origins server serves on the sandbox origin", async () => {
    const connect = { providers: browserModelRouteOrigins(), wisp: "ws://127.0.0.1:8787" };
    const served = await startOrigins({ expected: (urls) => expected113(urls, connect), connect });
    try {
      const response = await fetch(`${served.sandbox}/`);
      await response.arrayBuffer();
      expect(response.headers.get("content-security-policy")).toContain(
        "connect-src 'self' https: ws://127.0.0.1:8787;",
      );
    } finally {
      await served.close();
    }
  });
});
