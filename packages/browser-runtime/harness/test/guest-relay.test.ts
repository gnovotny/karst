// With a guest network relay configured, a thin
// guest's subscription requests take the relay and everything else keeps the page's `fetch`. On
// the real page broker, browser boot and guest Workers from the browser image, against a local
// WISP relay (`harness/src/wisp-relay.ts`):
// - Pi's token refresh (`fetch` to platform.claude.com) and the model bridge's subscription
//   transport (`fetch` with a Bearer to api.anthropic.com) reach the relay as a CONNECT carrying a TLS
//   ClientHello: TLS stays end-to-end, so the stand-in relay refuses the stream after it;
// - the bridge's API-key transport (`fetch` to api.anthropic.com) reaches the page's `fetch`;
// - epoxy loads from the image only for the first relay request;
// - without a relay, nothing reaches the relay.
// In HTTP relay mode (karstbox), the real relay handler serves `/relay` on the page's origin with a
// stand-in upstream: a relay-routed `fetch` arrives there as plaintext and its SSE answer streams back,
// and without WISP a socket refuses, coded.
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { browserModelRouteOrigins } from "../../../project-service/src/browser-helm-launch.js";
import { headerTable } from "../../src/headers.js";
import { ensureImage } from "../../src/image.js";
import type { NodeNetInit } from "../../src/node/host/net-options.js";
import { NetworkService } from "../../src/node/host/network.js";
import { EPOXY_IMAGE_ROOT } from "../../src/relay-image.js";
import { relayAdmits } from "../../web/guest-relay-hosts.js";
import { openHarness, type Harness } from "../src/harness.js";
import { httpRelayRoute } from "../src/http-relay.js";
import { startWispRelay, type WispRelay } from "../src/wisp-relay.js";

const SCRIPT = fileURLToPath(new URL("../runtime/relay/requests.cjs", import.meta.url));

interface Step {
  readonly ok: boolean;
  readonly status?: number;
  readonly text?: string;
  readonly code?: string;
  readonly message?: string;
  readonly ms: number;
}
interface RelayRun {
  readonly result: Record<string, Step> & { failed?: string };
  readonly stderr: string;
  readonly output: string;
}

/** Runs the `requests.cjs` steps as a root process on the harness page with browser-node's `net`. */
async function runSteps(
  harness: Harness,
  version: string,
  steps: readonly string[],
  net: Readonly<Record<string, unknown>> | undefined,
): Promise<RelayRun["result"]> {
  const script = (await readFile(SCRIPT, "utf8")).replace(
    /\/\*STEPS\*\/.*\/\*STEPS\*\//u,
    `/*STEPS*/${JSON.stringify(steps)}/*STEPS*/`,
  );
  const result = (await harness.page.evaluate(
    `import('/host/relay-page.js').then((page) => page.runWithRelay(${JSON.stringify({
      imageVersion: version,
      epoxyBase: `/host/image/${version}/host/epoxy`,
      net,
      script,
    })}))`,
  )) as RelayRun;
  expect(result.result.failed, `${result.stderr}\n${result.output}`).toBeUndefined();
  return result.result;
}

/** The harness's served `relay-entry.js`, which requires the script named by `argv[2]`. */
async function relayEntryRoot(): Promise<string> {
  const served = await mkdtemp(join(tmpdir(), "browser-relay-"));
  await mkdir(join(served, "browser"));
  await writeFile(
    join(served, "browser", "relay-entry.js"),
    "globalThis.__browserRuntime.require(globalThis.process.argv[2]);\n",
  );
  return served;
}

describe("browser guest network relay", () => {
  // Firefox's `Request` has no `body`. An epoxy that reads the body back from one sends every relay
  // POST empty there, whatever its type; OpenAI then answers a sign-in with a missing `grant_type`.
  // A separate process models Firefox, without changing the test runner's globals, and the wasm
  // request is the last step before the wire, where the stand-in relay's TLS hides the body.
  it("hands epoxy's wasm a request body where the browser's Request has no body", async () => {
    const { dir } = await ensureImage();
    const base = join(dir, EPOXY_IMAGE_ROOT);
    const run = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { readFile } from "node:fs/promises";
    delete globalThis.Request.prototype.body;
    const epoxy = await import(${JSON.stringify(pathToFileURL(join(base, "full.js")).href)});
    await epoxy.init({ module_or_path: await readFile(${JSON.stringify(join(base, "full.wasm"))}) });
    const client = new epoxy.EpoxyClient(
      new epoxy.WispSocketProvider(
        new epoxy.JsProvider(() => new Promise(() => {})),
        "ws://127.0.0.1:1/",
        () => ({ builders: [], requiredExts: [] }),
      ),
    );
    let sent;
    client.client = {
      request: async (_builder, _signal, _redirect, body) => {
        sent = body === undefined ? null : await new Response(body).text();
        throw new Error("stop before the wire");
      },
    };
    await client
      .fetch("https://auth.openai.com/oauth/token", {
        method: "POST",
        headers: [["content-type", "application/x-www-form-urlencoded"]],
        body: new Response("grant_type=authorization_code").body,
        duplex: "half",
      })
      .catch(() => {});
    process.stdout.write("RESULT " + JSON.stringify({ sent }));
    process.exit(0);
  `,
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.slice(run.stdout.indexOf("RESULT ") + 7))).toEqual({
      sent: "grant_type=authorization_code",
    });
  }, 300_000);

  it("sends subscription requests over the relay and API-key requests through the page", async () => {
    const relay = await startWispRelay({ admit: relayAdmits });
    const served = await relayEntryRoot();
    const connect = {
      providers: browserModelRouteOrigins(),
      wisp: relay.origin,
    };
    let version = "";
    const harness = await openHarness({
      image: true,
      originMode: "separate",
      embedding: false,
      connect,
      expected: (origins) => headerTable(origins, connect, "separate"),
      webRoots: [fileURLToPath(new URL("../runtime", import.meta.url)), served],
      karstbox: () => ({ imageVersion: version }),
    });
    version = harness.boot!.version;
    const pageFetched: string[] = [];
    await harness.page.context().route("https://api.anthropic.com/**", async (route) => {
      pageFetched.push(
        `${route.request().method()} ${new URL(route.request().url()).pathname} ` +
          String(route.request().headers()["x-api-key"] ?? route.request().headers().authorization),
      );
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: '{"route":"page"}',
        headers: { "access-control-allow-origin": "*" },
      });
    });
    const epoxy: string[] = [];
    harness.page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.includes("/host/epoxy/")) epoxy.push(path.slice(path.indexOf("/host/epoxy/")));
    });
    const run = async (steps: readonly string[], wispUrl: string | undefined) =>
      runSteps(harness, version, steps, wispUrl === undefined ? undefined : { wispUrl });
    try {
      await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);

      // A relay is configured, but nothing asks for a subscription host: epoxy is never fetched.
      const quiet = await run(["api-key fetch"], relay.url);
      expect(quiet["api-key fetch"]).toMatchObject({
        ok: true,
        status: 200,
        text: '{"route":"page"}',
      });
      expect(relay.connects).toEqual([]);
      expect(epoxy).toEqual([]);

      const relayed = await run(["subscription fetch", "api-key fetch", "bearer fetch"], relay.url);
      // The stand-in relay refuses each stream after its ClientHello, so both fail as a refused
      // connection would; what matters is where they went.
      expect(relayed["subscription fetch"]).toMatchObject({ ok: false });
      expect(relayed["bearer fetch"]).toMatchObject({ ok: false });
      expect(relayed["api-key fetch"]).toMatchObject({
        ok: true,
        status: 200,
        text: '{"route":"page"}',
      });
      expect(
        relay.connects.map(({ host, port, admitted }) => ({
          host,
          port,
          admitted,
        })),
        JSON.stringify(relayed),
      ).toEqual([
        { host: "platform.claude.com", port: 443, admitted: true },
        { host: "api.anthropic.com", port: 443, admitted: true },
      ]);
      // TLS records (0x16 handshake, 0x03 version): the relay sees ciphertext only.
      for (const entry of relay.connects)
        expect(entry.firstBytes?.slice(0, 2)).toEqual([0x16, 0x03]);
      expect(pageFetched).toEqual([
        "POST /v1/messages sk-ant-api03-key",
        "POST /v1/messages sk-ant-api03-key",
      ]);
      expect([...new Set(epoxy)].sort()).toEqual(["/host/epoxy/full.js", "/host/epoxy/full.wasm"]);

      // Node's `net` and `tls` sockets reach the relay by the host name the program gave, not by
      // the placeholder address browser-node's lookup answers for a name it cannot resolve.
      const fetched = relay.connects.length;
      const sockets = await run(["net connect", "tls connect"], relay.url);
      expect(sockets["net connect"]).toMatchObject({
        ok: true,
        remoteAddress: "github.com",
      });
      expect(sockets["tls connect"]).toMatchObject({
        ok: true,
        events: ["error"],
      });
      expect(
        relay.connects.slice(fetched).map(({ host, port, firstBytes }) => ({
          host,
          port,
          first: firstBytes?.slice(0, 2),
        })),
        JSON.stringify(sockets),
      ).toEqual([
        // "pi" of the "ping" the socket wrote.
        { host: "github.com", port: 443, first: [0x70, 0x69] },
        { host: "api.github.com", port: 443, first: [0x16, 0x03] },
      ]);

      // Without a relay the same refresh is refused before reaching either network route, and a
      // socket's connect fails with `error` then `close`.
      const before = relay.connects.length;
      const unrouted = await run(["subscription fetch", "net connect"], undefined);
      expect(unrouted["subscription fetch"]).toMatchObject({
        ok: false,
        code: "ENETUNREACH",
        message: expect.stringContaining("guest-network-unavailable"),
      });
      expect(unrouted["net connect"]).toMatchObject({
        ok: true,
        events: [expect.stringMatching(/^error /u)],
      });
      expect(relay.connects).toHaveLength(before);

      process.stdout.write(
        `T10B_RELAY ${JSON.stringify({
          imageVersion: version,
          firstRelayRequestMs: relayed["subscription fetch"]!.ms,
          secondRelayRequestMs: relayed["bearer fetch"]!.ms,
          relayConnectAtMs: relay.connects.map((entry) => Math.round(entry.atMs)),
          apiKeyPageFetchMs: relayed["api-key fetch"]!.ms,
        })}\n`,
      );
    } finally {
      await harness.close();
      await relay.close();
    }
  }, 600_000);

  it("sends relay-routed fetch over the HTTP relay on the page's origin and refuses sockets without WISP", async () => {
    const SSE = "event: message_start\ndata: {}\n\nevent: message_stop\ndata: {}\n\n";
    const seen: { url: string; method: string; headers: Record<string, string>; body: string }[] =
      [];
    // The real handler behind the route; only the upstream is a stand-in.
    const upstream = async (request: Request) => {
      seen.push({
        url: request.url,
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      });
      return new Response(SSE, { headers: { "content-type": "text/event-stream" } });
    };
    const served = await relayEntryRoot();
    const connect = { providers: browserModelRouteOrigins() };
    let version = "";
    const harness = await openHarness({
      image: true,
      originMode: "separate",
      embedding: false,
      connect,
      expected: (origins) => headerTable(origins, connect, "separate"),
      webRoots: [fileURLToPath(new URL("../runtime", import.meta.url)), served],
      routes: { sandbox: httpRelayRoute(upstream) },
      karstbox: () => ({ imageVersion: version }),
    });
    version = harness.boot!.version;
    const epoxy: string[] = [];
    harness.page.on("request", (request) => {
      if (request.url().includes("/host/epoxy/")) epoxy.push(request.url());
    });
    try {
      await harness.page.goto(`${harness.origins.sandbox}/host/terms.html`);
      const result = await runSteps(harness, version, ["sse fetch", "net connect"], {
        httpUrl: `${harness.origins.sandbox}/relay`,
      });
      expect(result["sse fetch"], JSON.stringify(result)).toMatchObject({
        ok: true,
        status: 200,
        contentType: "text/event-stream",
        text: SSE,
      });
      expect(seen).toEqual([
        {
          url: "https://api.anthropic.com/v1/messages",
          method: "POST",
          headers: expect.objectContaining({
            authorization: "Bearer sk-ant-oat01-subscription",
            "content-type": "application/json",
          }),
          body: '{"stream":true}',
        },
      ]);
      // Without WISP a socket refuses at once, coded, and epoxy is never loaded.
      expect(result["net connect"]).toMatchObject({
        ok: true,
        events: ["error ERR_BROWSER_NODE_NETWORK_UNAVAILABLE"],
      });
      expect(epoxy).toEqual([]);
    } finally {
      await harness.close();
    }
  }, 600_000);
});

// The page's network service with the image's epoxy, in Node, over the loopback WISP relay to local
// HTTP servers `a.test` and `b.test`. epoxy pools each origin's connections and hands one out again
// without checking it is open. Once the far side has closed it while idle (the origin's keep-alive,
// or the WISP WebSocket under it), hyper refuses it before writing a byte, `Hyper: channel closed`,
// and only then drops it. The service sends that hop again until a connection takes it, and only
// that hop: a POST answered 303 is never sent twice.
describe("browser-node network service over WISP with the image's epoxy", () => {
  const RELAY_URL = "https://karstbox.example/relay";
  const seen: string[] = [];
  /** Each `EpoxyClient.fetch` call: its URL and, when it rejected, the message. */
  const attempts: { url: string; error?: string }[] = [];
  const envelopes: Request[] = [];
  let base = "";
  let relay: WispRelay;
  let servers: { name: string; server: Server; sockets: Set<Socket> }[] = [];
  const port = (name: string) =>
    (servers.find((entry) => entry.name === name)!.server.address() as { port: number }).port;
  const origin = (name: string) => `http://${name}.test:${port(name)}`;

  beforeAll(async () => {
    const { dir } = await ensureImage();
    base = pathToFileURL(join(dir, EPOXY_IMAGE_ROOT)).href;
    const pageFetch = globalThis.fetch;
    // Node's `fetch` cannot read `file:`; the service fetches `full.wasm` and, for an HTTP relay hop,
    // the relay, here a stand-in answering every envelope 200 with the body `relayed`.
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (input.startsWith("file:"))
        return new Response(await readFile(new URL(input)), {
          headers: { "content-type": "application/wasm" },
        });
      if (input === RELAY_URL) {
        envelopes.push(new Request(input, init));
        return new Response("relayed", {
          headers: { "x-karst-relay-status": "200", "x-karst-relay-headers": "[]" },
        });
      }
      return pageFetch(input, init);
    });
    // The same module instance the service imports.
    const epoxy = (await import(/* @vite-ignore */ `${base}/full.js`)) as {
      EpoxyClient: { prototype: { fetch(url: string, init: RequestInit): Promise<Response> } };
    };
    const fetchOnce = epoxy.EpoxyClient.prototype.fetch;
    vi.spyOn(epoxy.EpoxyClient.prototype, "fetch").mockImplementation(async function (
      this: unknown,
      url: string,
      init: RequestInit,
    ) {
      const attempt: { url: string; error?: string } = { url };
      attempts.push(attempt);
      try {
        return await fetchOnce.call(this, url, init);
      } catch (error) {
        attempt.error = (error as Error).message;
        throw error;
      }
    });
    servers = await Promise.all(
      ["a", "b"].map(async (name) => {
        const server = createServer((request, response) => {
          let body = "";
          request.on("data", (chunk) => (body += chunk));
          request.on("end", () => {
            seen.push(`${name} ${request.method} ${request.url} ${body}`);
            if (request.url === "/redirect")
              response.writeHead(303, { location: `${origin("b")}/after` }).end();
            else if (request.url === "/to-relay")
              response.writeHead(303, { location: "https://api.anthropic.com/v1/x" }).end();
            // Held open, so concurrent requests each take a connection of their own.
            else if (request.url === "/slow")
              setTimeout(() => response.end(`${name} ${request.method}`), 300);
            else response.end(`${name} ${request.method}`);
          });
        });
        const sockets = new Set<Socket>();
        server.on("connection", (socket) => {
          sockets.add(socket);
          socket.on("close", () => sockets.delete(socket));
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        return { name, server, sockets };
      }),
    );
    relay = await startWispRelay({
      admit: () => true,
      forward: (_host, port) => ({ host: "127.0.0.1", port }),
    });
  }, 300_000);

  afterAll(async () => {
    await relay?.close();
    for (const { server } of servers) {
      server.closeAllConnections();
      server.close();
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** A service with its own epoxy client, so each case starts with empty pools. */
  function service(net: NodeNetInit = { wispUrl: relay.url }) {
    seen.length = 0;
    attempts.length = 0;
    envelopes.length = 0;
    const network = new NetworkService(net, base);
    onTestFinished(() => network.close());
    return async (url: string, method: string, body?: string) => {
      const { port1, port2 } = new MessageChannel();
      try {
        const answer = (await network.handle(
          { op: "net.fetch", url, method, headers: [], hasBody: body !== undefined },
          body === undefined ? [port2] : [new Response(body).body, port2],
        )) as { value: { status: number; url: string; redirected: boolean }; transfer?: unknown[] };
        const text = await new Response(answer.transfer?.[0] as ReadableStream | undefined).text();
        const { status, url: final, redirected } = answer.value;
        return { status, url: final, redirected, text };
      } finally {
        port1.close();
      }
    };
  }

  /** `name` closes its idle keep-alive connections, as an origin does after its timeout. */
  async function closeIdle(name: string) {
    const { server, sockets } = servers.find((entry) => entry.name === name)!;
    const closed = [...sockets].map((socket) => new Promise((done) => socket.on("close", done)));
    server.closeIdleConnections();
    await Promise.all(closed);
    // The relay has sent each stream's CLOSE...
    const deadline = Date.now() + 5_000;
    while (relay.open().some((record) => record.port === port(name))) {
      if (Date.now() > deadline) throw new Error(`the relay kept ${name}'s streams open`);
      await new Promise((done) => setTimeout(done, 5));
    }
    // ...and epoxy's connection tasks, in this process, end on reading it.
    await new Promise((done) => setTimeout(done, 50));
  }

  // Firefox's `Request` has no `body`: epoxy sends a whole-buffer body through one and loses it, so
  // OpenAI answered a Codex sign-in "Missing required parameter: 'grant_type'". Only a stream
  // body reaches its wasm request there (the epoxy case above).
  it("sends a POST body over WISP where the browser's Request has no body", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Request.prototype, "body")!;
    delete (Request.prototype as { body?: unknown }).body;
    onTestFinished(() => {
      Object.defineProperty(Request.prototype, "body", descriptor);
    });
    const send = service();
    const a = origin("a");
    expect(await send(`${a}/x`, "POST", "grant_type=authorization_code")).toMatchObject({
      status: 200,
    });
    expect(seen).toEqual(["a POST /x grant_type=authorization_code"]);
  });

  it("sends a hop again on a new connection once its pooled one was closed", async () => {
    const send = service();
    const a = origin("a");
    expect(await send(`${a}/x`, "POST", "one")).toMatchObject({ status: 200, text: "a POST" });
    await closeIdle("a");
    expect(await send(`${a}/x`, "POST", "two")).toMatchObject({ status: 200, text: "a POST" });
    expect(seen).toEqual(["a POST /x one", "a POST /x two"]);
    expect(attempts).toEqual([
      { url: `${a}/x` },
      { url: `${a}/x`, error: "Hyper: channel closed" },
      { url: `${a}/x` },
    ]);
  });

  it("sends it again past every closed connection the origin's pool holds", async () => {
    const send = service();
    const a = origin("a");
    await Promise.all(["p1", "p2", "p3"].map((body) => send(`${a}/slow`, "POST", body)));
    await closeIdle("a");
    attempts.length = 0;
    seen.length = 0;
    expect(await send(`${a}/x`, "POST", "after")).toMatchObject({ status: 200, text: "a POST" });
    expect(seen).toEqual(["a POST /x after"]);
    expect(attempts.map(({ error }) => error ?? "sent")).toEqual([
      "Hyper: channel closed",
      "Hyper: channel closed",
      "Hyper: channel closed",
      "sent",
    ]);
  });

  it("sends again only the redirect hop that met the closed connection, never the 303'd POST", async () => {
    const send = service();
    const b = origin("b");
    expect(await send(`${b}/warm`, "GET")).toMatchObject({ status: 200 });
    await closeIdle("b");
    seen.length = 0;
    attempts.length = 0;
    const redirected = await send(`${origin("a")}/redirect`, "POST", "three");
    expect(seen).toEqual(["a POST /redirect three", "b GET /after "]);
    expect(attempts).toEqual([
      { url: `${origin("a")}/redirect` },
      { url: `${b}/after`, error: "Hyper: channel closed" },
      { url: `${b}/after` },
    ]);
    expect(redirected).toMatchObject({
      status: 200,
      url: `${b}/after`,
      redirected: true,
      text: "b GET",
    });
  });

  it("sends a WISP host's redirect to another host over the HTTP relay", async () => {
    const send = service({ httpUrl: RELAY_URL, wispUrl: relay.url, wispHosts: ["a.test"] });
    const answer = await send(`${origin("a")}/to-relay`, "POST", "four");
    expect(seen).toEqual(["a POST /to-relay four"]);
    expect(
      envelopes.map((envelope) => [
        envelope.headers.get("x-karst-relay-url"),
        envelope.headers.get("x-karst-relay-method"),
      ]),
    ).toEqual([["https://api.anthropic.com/v1/x", "GET"]]);
    expect(answer).toMatchObject({
      status: 200,
      url: "https://api.anthropic.com/v1/x",
      redirected: true,
      text: "relayed",
    });
  });
});
