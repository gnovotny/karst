import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OriginsOptions } from "../../src/origins.js";

// The launcher's servers and browser opener are module seams: the test never binds a host port
// (the user's `pnpm spawn:box` may hold 4173) and never opens a real browser.
const mocks = vi.hoisted(() => {
  const relay = {
    url: "ws://127.0.0.1:45678/",
    origin: "ws://127.0.0.1:45678",
    close: vi.fn(async () => {}),
  };
  const origins = {
    app: "http://127.0.0.1:12345",
    sandbox: "http://127.0.0.1:12345",
    preview: "http://127.0.0.1:12346",
    close: vi.fn(async () => {}),
  };
  const opener = { on: vi.fn(), unref: vi.fn() };
  return {
    relay,
    origins,
    opener,
    startWispRelay: vi.fn(async (_options: unknown) => relay),
    probeWispRelay: vi.fn(async (_url: string, _origin: string) => {}),
    loopback: { origin: "http://127.0.0.1:1455", close: vi.fn(async () => {}) },
    startOAuthLoopback: vi.fn(
      async (_options: { returnPage(callback: string): string }) => mocks.loopback as unknown,
    ),
    startOrigins: vi.fn(async (_options: unknown) => origins),
    spawn: vi.fn((_command: string, _args: readonly string[], _options: unknown) => opener),
  };
});

vi.mock("../src/wisp-relay.js", async (importOriginal) => ({
  WispRelayProbeError: (await importOriginal<typeof import("../src/wisp-relay.js")>())
    .WispRelayProbeError,
  startWispRelay: mocks.startWispRelay,
  probeWispRelay: mocks.probeWispRelay,
}));
vi.mock("../../src/origins.js", () => ({ startOrigins: mocks.startOrigins }));
vi.mock("../src/oauth-loopback.js", () => ({
  OAUTH_LOOPBACK_PORT: 1455,
  startOAuthLoopback: mocks.startOAuthLoopback,
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("../../src/image.js", () => ({
  IMAGE_ROOT: "/test/image-root",
  ensureImage: async () => ({ dir: "/test/image", boot: { version: "test-version" } }),
}));
vi.mock("../../src/starter-bundles.js", () => ({
  ensureStarterBundles: async () =>
    ["ui-demo", "empty"].map((name) => ({
      dir: `/test/bundles/${name}`,
      bundle: { name, title: `${name} title`, description: `${name} description` },
      built: false,
    })),
}));

const originalArgv = process.argv;
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  process.argv = [originalArgv[0]!, "spawn-box.mjs"];
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  process.argv = originalArgv;
  vi.restoreAllMocks();
});

describe("spawn:box loopback relay launcher", () => {
  it("passes the relay to CSP and karstbox network, opens the browser and closes once on a signal", async () => {
    const on = vi.spyOn(process, "on").mockReturnValue(process);
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    await import("../scripts/spawn-box.mjs");
    const options = mocks.startOrigins.mock.calls[0]![0] as OriginsOptions;
    const providers = [
      "https://api.anthropic.com",
      "https://generativelanguage.googleapis.com",
      "https://openrouter.ai",
      "https://api.x.ai",
      "https://api.openai.com",
    ];
    expect(options.connect).toEqual({ wisp: mocks.relay.origin, providers });
    // Browser storage belongs to an origin: spawn:box keeps its ports stable across restarts.
    expect(options.ports).toEqual({ sandbox: 4173, preview: 4174 });
    expect(options.expected(mocks.origins).sandbox["content-security-policy"]).toContain(
      `connect-src 'self' https: ${mocks.relay.origin}`,
    );
    expect(options.karstbox!(mocks.origins)).toMatchObject({
      network: { wisp: { url: mocks.relay.url } },
    });
    const relayOptions = mocks.startWispRelay.mock.calls[0]![0] as unknown as {
      admit(host: string): boolean;
      forward(host: string, port: number): { host: string; port: number };
    };
    expect(relayOptions.admit("api.typesafe.ai")).toBe(true);
    expect(relayOptions.admit("api.typesafe.ai.")).toBe(false);
    expect(relayOptions.admit("example.org")).toBe(false);
    expect(relayOptions.forward("api.typesafe.ai", 443)).toEqual({
      host: "api.typesafe.ai",
      port: 443,
    });
    expect(mocks.spawn.mock.calls[0]![1]).toEqual([`${mocks.origins.sandbox}/`]);
    expect(mocks.opener.unref).toHaveBeenCalledTimes(1);
    expect(on.mock.calls.map(([event]) => event)).toEqual(["SIGINT", "SIGTERM"]);
    const interrupted = on.mock.calls[0]![1] as () => void;
    // A second signal during cleanup must not close the servers or the relay again.
    mocks.origins.close.mockImplementationOnce(async () => interrupted());
    interrupted();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(exit).toHaveBeenCalledTimes(1);
    expect(mocks.origins.close).toHaveBeenCalledTimes(1);
    expect(mocks.loopback.close).toHaveBeenCalledTimes(1);
    expect(mocks.relay.close).toHaveBeenCalledTimes(1);
  });

  it("returns loopback sign-in callbacks to karstbox's return page", async () => {
    vi.spyOn(process, "on").mockReturnValue(process);
    await import("../scripts/spawn-box.mjs");
    const { returnPage } = mocks.startOAuthLoopback.mock.calls[0]![0];
    const callback = "http://127.0.0.1:1455/auth/callback?code=c1&state=s1";
    const page = new URL(returnPage(callback));
    expect(page.origin + page.pathname).toBe(`${mocks.origins.sandbox}/host/oauth-return.html`);
    expect(page.searchParams.get("callback")).toBe(callback);
  });

  it("keeps serving with the paste step when port 1455 is taken", async () => {
    vi.spyOn(process, "on").mockReturnValue(process);
    mocks.startOAuthLoopback.mockRejectedValueOnce(
      Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" }),
    );
    await import("../scripts/spawn-box.mjs");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("port 1455 is in use"));
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
  });

  it("uses a hosted relay given --relay and starts no loopback relay", async () => {
    vi.spyOn(process, "on").mockReturnValue(process);
    process.argv.push("--relay", "wss://wisp-staging.example.test/");
    await import("../scripts/spawn-box.mjs");
    expect(mocks.startWispRelay).not.toHaveBeenCalled();
    // Probed as the page reaches it: with the sandbox origin the relay's Origin rule admits.
    expect(mocks.probeWispRelay).toHaveBeenCalledWith(
      "wss://wisp-staging.example.test/",
      "http://127.0.0.1:4173",
    );
    const options = mocks.startOrigins.mock.calls[0]![0] as OriginsOptions;
    expect(options.connect?.wisp).toBe("wss://wisp-staging.example.test");
    expect(options.karstbox!(mocks.origins)).toMatchObject({
      network: { wisp: { url: "wss://wisp-staging.example.test/" } },
    });
  });

  it("--http-relay serves the HTTP relay on the page's origin and keeps chatgpt.com on WISP", async () => {
    vi.spyOn(process, "on").mockReturnValue(process);
    process.argv.push("--http-relay");
    await import("../scripts/spawn-box.mjs");
    const options = mocks.startOrigins.mock.calls[0]![0] as OriginsOptions;
    expect(options.karstbox!(mocks.origins)).toMatchObject({
      network: { http: "/relay", wisp: { url: mocks.relay.url, hosts: ["chatgpt.com"] } },
    });
    expect(options.routes?.sandbox).toBeTypeOf("function");
    // Same origin: the CSP needs nothing for it.
    expect(options.connect).toEqual({ wisp: mocks.relay.origin, providers: expect.any(Array) });
  });

  it("--admit-any-host opens the loopback relay's admission; the default keeps the list", async () => {
    vi.spyOn(process, "on").mockReturnValue(process);
    process.argv.push("--admit-any-host");
    await import("../scripts/spawn-box.mjs");
    const admit = (
      mocks.startWispRelay.mock.calls[0]![0] as unknown as { admit(host: string): boolean }
    ).admit;
    expect([admit("example.org"), admit("api.typesafe.ai"), admit("api.typesafe.ai.")]).toEqual([
      true,
      true,
      true,
    ]);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("--admit-any-host"));
  });

  it("refuses --admit-any-host with a hosted --relay, which keeps its own list", async () => {
    process.argv.push("--admit-any-host", "--relay", "wss://wisp-staging.example.test/");
    await expect(import("../scripts/spawn-box.mjs")).rejects.toThrow(
      "--admit-any-host opens the loopback relay",
    );
    expect(mocks.startOrigins).not.toHaveBeenCalled();
  });

  it.each([
    [530, "start the Fly machine"],
    [403, "Origin rule"],
    [200, "check the path"],
  ])("refuses a --relay that answers HTTP %i before serving", async (status, hint) => {
    const { WispRelayProbeError } = await import("../src/wisp-relay.js");
    mocks.probeWispRelay.mockRejectedValueOnce(
      new WispRelayProbeError(`answered HTTP ${status} instead of upgrading`, status),
    );
    process.argv.push("--relay", "wss://wisp-staging.example.test/wisp/");
    await expect(import("../scripts/spawn-box.mjs")).rejects.toThrow(
      new RegExp(
        `--relay wss://wisp-staging\\.example\\.test/wisp/ answered HTTP ${status} instead of upgrading: .*${hint}`,
      ),
    );
    expect(mocks.startOrigins).not.toHaveBeenCalled();
  });

  it("refuses a --relay that is not a WebSocket URL before serving", async () => {
    process.argv.push("--relay", "https://wisp-staging.example.test/");
    await expect(import("../scripts/spawn-box.mjs")).rejects.toThrow(
      "is not a ws:// or wss:// URL",
    );
    expect(mocks.startOrigins).not.toHaveBeenCalled();
  });

  it.each([
    [[], undefined],
    [["--example", "ui-demo"], "ui-demo"],
  ])("serves every starter's bundle and offers them; %j forces %s", async (args, forced) => {
    vi.spyOn(process, "on").mockReturnValue(process);
    process.argv.push(...args);
    await import("../scripts/spawn-box.mjs");
    const options = mocks.startOrigins.mock.calls[0]![0] as OriginsOptions;
    expect([...options.starterBundles!]).toEqual([
      ["empty", "/test/bundles/empty"],
      ["ui-demo", "/test/bundles/ui-demo"],
    ]);
    const config = options.karstbox!(mocks.origins);
    expect(config.starters).toEqual(
      ["empty", "ui-demo"].map((name) => ({
        name,
        title: `${name} title`,
        description: `${name} description`,
      })),
    );
    expect(config.defaultStarter).toBe("empty");
    expect(config.forceStarter).toBe(forced);
    expect(Object.hasOwn(config, "forceStarter")).toBe(forced !== undefined);
  });

  it("refuses an example that names no starter before serving", async () => {
    process.argv.push("--example", "missing");
    await expect(import("../scripts/spawn-box.mjs")).rejects.toThrow(
      "--example missing is not a starter (empty, ui-demo)",
    );
    expect(mocks.startOrigins).not.toHaveBeenCalled();
  });

  it("closes the relay if the origin server fails to start", async () => {
    mocks.startOrigins.mockRejectedValueOnce(new Error("origin server failed"));
    await expect(import("../scripts/spawn-box.mjs")).rejects.toThrow("origin server failed");
    expect(mocks.relay.close).toHaveBeenCalledTimes(1);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
