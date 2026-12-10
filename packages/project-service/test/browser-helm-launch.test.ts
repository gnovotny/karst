import { KARSTBOX_PI_AGENT_SUBDIRECTORY } from "@karst/os/browser-storage";
import { once } from "node:events";
import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { BrowserRuntimeProfile } from "@karst/os/browser-profile";

import { lastCodedStderrCode } from "../../browser-runtime/web/exit-diagnostic.js";
import {
  BROWSER_MODEL_BRIDGE_PORT,
  BROWSER_MODEL_ROUTES,
  browserModelRouteOrigins,
  browserModelsJson,
  karstboxProviderPolicy,
  karstboxProviderPolicyWithoutNodeEgress,
  createBrowserHelmLaunch,
  startBrowserModelBridge,
} from "../src/browser-helm-launch.js";
import { browserPiEnvironment } from "../src/browser-pi-worker-platform.js";
import { policyAdmitsModel } from "../src/helm-configuration.js";
import { resolveProviderSelection } from "../src/agent-provider-command.js";
import { nodeAgentProviderPreferencesStore } from "../src/agent-provider-preferences.js";
import type { LocatedProjectRoot } from "../src/project-root.js";

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** The browser's fetch, as the bridge sees it: records each request and answers from `reply`. */
function browserStub(
  seen: Seen[],
  reply: () => Response = () => new Response("{}", { status: 200 }),
): typeof fetch {
  return async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name] = value;
    });
    seen.push({
      url: input instanceof Request ? input.url : String(input),
      method: init?.method ?? "GET",
      headers,
      body: init?.body === undefined ? "" : Buffer.from(init.body as Uint8Array).toString("utf8"),
    });
    return reply();
  };
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The service process's log lines from the bridge under test. */
let logged: string[] = [];
afterEach(() => {
  logged = [];
  vi.unstubAllEnvs();
});

async function bridge(options: Parameters<typeof startBrowserModelBridge>[0]) {
  const started = await startBrowserModelBridge({
    port: 0,
    log: (line) => {
      logged.push(line);
    },
    ...options,
  });
  cleanups.push(() => started.close());
  return started;
}

/** Each model route refusal's code, by its repair. */
const ROUTE_REFUSAL_CODES: Readonly<Record<string, string>> = {
  "choose-supported-model-provider": "KST_MODEL_ROUTE_NOT_FOUND",
  "log-in-with-api-key": "KST_MODEL_ROUTE_CREDENTIAL_REFUSED",
  "retry-or-choose-model-provider": "KST_MODEL_PROVIDER_UNREACHABLE",
};

/** The model route error body Pi receives, and the same diagnostic on the service process's log. */
function expectRouteRefusal(
  body: unknown,
  reason: string,
  provider: string | undefined,
  repair: string,
): void {
  const params = provider === undefined ? { reason } : { provider, reason };
  const code = ROUTE_REFUSAL_CODES[repair];
  expect(body).toEqual({
    type: "error",
    error: {
      type: "karst_model_route_refused",
      code,
      reason,
      ...(provider === undefined ? {} : { provider }),
      message: expect.stringMatching(
        new RegExp(`^${code}: browser model route refused \\(${reason}\\): `, "u"),
      ),
      repair: { id: repair, params },
    },
  });
  const message = (body as { error: { message: string } }).error.message;
  expect(logged.at(-1)).toBe(
    `model-bridge: ${message} [fault=user repair=${repair} params=${JSON.stringify(params)}]`,
  );
  // The log line never starts with the code: a later service process exit is not attributed to it.
  expect(lastCodedStderrCode(`${logged.join("\n")}\n`)).toBeUndefined();
}

/** A plain HTTP upstream standing in for a provider reached over the guest network. */
async function guestUpstream(
  handler: Parameters<typeof createServer>[1],
): Promise<{ origin: string; seen: IncomingHttpHeaders[] }> {
  const seen: IncomingHttpHeaders[] = [];
  const server: Server = createServer((request, response) => {
    seen.push(request.headers);
    handler!(request, response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("upstream did not bind");
  return { origin: `http://127.0.0.1:${String(address.port)}`, seen };
}

describe("browser model route table", () => {
  it("forwards any method, path suffix, query, Pi's headers and body to the prefix's provider", async () => {
    const seen: Seen[] = [];
    const { origin } = await bridge({ browserFetch: browserStub(seen) });
    await fetch(`${origin}/p/xai/v1/responses?stream=true`, {
      method: "POST",
      headers: {
        authorization: "Bearer xai-responses-key",
        "content-type": "application/json",
        "x-stainless-os": "Linux",
        session_id: "s1",
        "accept-encoding": "gzip",
      },
      body: '{"model":"gpt-5.5"}',
    });
    await fetch(`${origin}/p/google/v1beta/models/gemini:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "x-goog-api-key": "google-key", "x-goog-api-client": "genai" },
      body: "{}",
    });
    await fetch(`${origin}/p/xai/v1/models`, { headers: { authorization: "Bearer xai-key" } });
    await fetch(`${origin}/p/openrouter/api/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer or-key" },
      body: "{}",
    });
    await fetch(`${origin}/p/anthropic/v1/messages?beta=true`, {
      method: "POST",
      headers: {
        "x-api-key": "sk-ant-api-key",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: "{}",
    });
    expect(seen.map((row) => `${row.method} ${row.url}`)).toEqual([
      "POST https://api.x.ai/v1/responses?stream=true",
      "POST https://generativelanguage.googleapis.com/v1beta/models/gemini:streamGenerateContent?alt=sse",
      "GET https://api.x.ai/v1/models",
      "POST https://openrouter.ai/api/v1/chat/completions",
      "POST https://api.anthropic.com/v1/messages?beta=true",
    ]);
    expect(seen[0]!.headers).toMatchObject({
      authorization: "Bearer xai-responses-key",
      "content-type": "application/json",
      "x-stainless-os": "Linux",
      session_id: "s1",
    });
    for (const name of ["host", "connection", "accept-encoding", "content-length"])
      expect(seen[0]!.headers).not.toHaveProperty(name);
    expect(seen[0]!.body).toBe('{"model":"gpt-5.5"}');
    expect(seen[1]!.headers).toMatchObject({
      "x-goog-api-key": "google-key",
      "x-goog-api-client": "genai",
    });
    expect(seen[2]!.body).toBe("");
    expect(seen[4]!.headers).toMatchObject({
      "x-api-key": "sk-ant-api-key",
      "anthropic-dangerous-direct-browser-access": "true",
    });
  });

  it("adds no credential to a request that carries none", async () => {
    const seen: Seen[] = [];
    const { origin } = await bridge({ browserFetch: browserStub(seen) });
    await fetch(`${origin}/p/xai/v1/responses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(seen[0]!.headers["content-type"]).toBe("application/json");
    for (const name of ["authorization", "x-api-key", "x-goog-api-key", "cookie"])
      expect(seen[0]!.headers).not.toHaveProperty(name);
  });

  it("refuses a path outside the table without calling any provider", async () => {
    const seen: Seen[] = [];
    const { origin } = await bridge({ browserFetch: browserStub(seen) });
    for (const path of [
      "/v1/responses",
      "/p/groq/openai/v1/chat/completions",
      "/p/openai/v1/responses",
      "/p/openai-codex/responses",
    ]) {
      const refused = await fetch(`${origin}${path}`, { method: "POST", body: "{}" });
      expect(refused.status, path).toBe(404);
      expectRouteRefusal(
        await refused.json(),
        "unknown-route",
        undefined,
        "choose-supported-model-provider",
      );
    }
    expect(logged).toHaveLength(4);
    expect(seen).toEqual([]);
  });

  it("relays the provider's status, headers and streamed body as they arrive", async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    cleanups.push(async () => {
      release();
    });
    const { origin } = await bridge({
      browserFetch: browserStub(
        [],
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("data: first\n\n"));
                void wait.then(() => {
                  controller.enqueue(new TextEncoder().encode("data: second\n\n"));
                  controller.close();
                });
              },
            }),
            {
              status: 201,
              headers: {
                "content-type": "text/event-stream",
                "x-request-id": "req-1",
                "content-encoding": "gzip",
              },
            },
          ),
      ),
    });
    const response = await fetch(`${origin}/p/xai/v1/responses`, { method: "POST", body: "{}" });
    expect(response.status).toBe(201);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("x-request-id")).toBe("req-1");
    expect(response.headers.get("content-encoding")).toBeNull();
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: first\n\n");
    release();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: second\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  it("keeps both OpenRouter base paths under one prefix", async () => {
    const seen: Seen[] = [];
    const guestPaths: string[] = [];
    const guest = await guestUpstream((request, response) => {
      guestPaths.push(request.url!);
      response.end("{}");
    });
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      routes: { openrouter: { origin: guest.origin, basePath: "/api/v1" } },
    });
    await fetch(`${origin}/p/openrouter/api/v1/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": "or-key" },
      body: "{}",
    });
    expect(guestPaths).toEqual(["/api/v1/messages"]);
    expect(seen).toEqual([]);
  });

  it("sends OpenRouter's Anthropic-format requests over the guest network, the rest through the browser", async () => {
    const seen: Seen[] = [];
    const guestPaths: string[] = [];
    const guest = await guestUpstream((request, response) => {
      guestPaths.push(request.url!);
      response.end("{}");
    });
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      routes: { openrouter: { origin: guest.origin, basePath: "/api/v1" } },
    });
    await fetch(`${origin}/p/openrouter/api/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer sk-or-k" },
      body: "{}",
    });
    await fetch(`${origin}/p/openrouter/api/v1/v1/messages?beta=true`, {
      method: "POST",
      headers: { "x-api-key": "sk-or-k", "anthropic-version": "2023-06-01" },
      body: "{}",
    });
    expect(seen.map((row) => new URL(row.url).pathname)).toEqual(["/api/v1/chat/completions"]);
    expect(guestPaths).toEqual(["/api/v1/messages?beta=true"]);
    expect(guest.seen.map((headers) => headers["anthropic-version"])).toEqual(["2023-06-01"]);
  });

  it("refuses an Anthropic-format request, unsent, where the runtime has no Node networking, as a model choice", async () => {
    const seen: Seen[] = [];
    const guest = await guestUpstream((_request, response) => {
      response.end("{}");
    });
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      nodeEgress: false,
      routes: { openrouter: { origin: guest.origin, basePath: "/api/v1" } },
    });
    const refused = await fetch(`${origin}/p/openrouter/api/v1/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": "sk-or-k" },
      body: "{}",
    });
    expect(refused.status).toBe(502);
    expectRouteRefusal(
      await refused.json(),
      "model-needs-guest-network",
      "openrouter",
      "choose-supported-model-provider",
    );
    expect(guest.seen).toEqual([]);
    expect(seen).toEqual([]);
    const sent = await fetch(`${origin}/p/openrouter/api/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer sk-or-k" },
      body: "{}",
    });
    expect(sent.ok).toBe(true);
    expect(seen).toHaveLength(1);
  });

  it("has no karst route: Pi reaches Karst keys at OpenRouter itself", async () => {
    expect(BROWSER_MODEL_ROUTES).not.toHaveProperty("karst");
    const seen: Seen[] = [];
    const { origin } = await bridge({ browserFetch: browserStub(seen) });
    const refused = await fetch(`${origin}/p/karst/api/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer sk-or-k" },
      body: "{}",
    });
    expect(refused.status).toBe(404);
    expectRouteRefusal(
      await refused.json(),
      "unknown-route",
      undefined,
      "choose-supported-model-provider",
    );
    expect(seen).toEqual([]);
  });

  it("admits OpenRouter's and karst's Anthropic-format models with the relay, and refuses them without it", () => {
    for (const provider of ["openrouter", "karst"]) {
      const sonnet = { provider, id: "anthropic/claude-sonnet-5.5", api: "anthropic-messages" };
      const terra = { provider, id: "openai/gpt-6.1-terra", api: "openai-completions" };
      expect(policyAdmitsModel(karstboxProviderPolicy, sonnet), provider).toBe(true);
      expect(policyAdmitsModel(karstboxProviderPolicyWithoutNodeEgress, sonnet), provider).toBe(
        false,
      );
      expect(policyAdmitsModel(karstboxProviderPolicyWithoutNodeEgress, terra), provider).toBe(
        true,
      );
    }
  });

  it("answers a browser CORS refusal or network failure with a refusal that names the route", async () => {
    const { origin } = await bridge({
      browserFetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const refused = await fetch(`${origin}/p/openrouter/api/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer or-key" },
      body: "{}",
    });
    expect(refused.status).toBe(502);
    const body = (await refused.json()) as { error: { reason: string; message: string } };
    expectRouteRefusal(
      body,
      "provider-unreachable",
      "openrouter",
      "retry-or-choose-model-provider",
    );
    expect(body.error.message).toContain("POST https://openrouter.ai/api/v1/chat/completions");
    expect(body.error.message).toContain("CORS");
    expect(JSON.stringify(body)).not.toContain("or-key");
    expect(logged.join("\n")).not.toContain("or-key");
  });
});

describe("decision 9 on the anthropic prefix", () => {
  it("sends an API key through the browser and a subscription bearer only over the guest network", async () => {
    const seen: Seen[] = [];
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    cleanups.push(async () => {
      release();
    });
    const guest = await guestUpstream((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      request.on("end", () => {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "request-id": "req-guest",
          "x-echo-body": body,
        });
        response.write("event: one\n\n");
        void wait.then(() => response.end("event: two\n\n"));
      });
    });
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      routes: { anthropic: { origin: guest.origin, basePath: "" } },
    });
    await fetch(`${origin}/p/anthropic/v1/messages?beta=true`, {
      method: "POST",
      headers: { "x-api-key": "sk-ant-api03-key", "anthropic-version": "2023-06-01" },
      body: '{"model":"m"}',
    });
    const bearer = await fetch(`${origin}/p/anthropic/v1/messages?beta=true`, {
      method: "POST",
      headers: {
        authorization: "Bearer sk-ant-oat01-subscription",
        "user-agent": "claude-cli/2.1.280",
        "x-app": "cli",
      },
      body: '{"model":"m"}',
    });
    expect(bearer.status).toBe(200);
    expect(bearer.headers.get("request-id")).toBe("req-guest");
    expect(bearer.headers.get("x-echo-body")).toBe('{"model":"m"}');
    const reader = bearer.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("event: one\n\n");
    release();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("event: two\n\n");
    expect((await reader.read()).done).toBe(true);
    // The browser saw only the API-key request; the bearer reached the provider over the guest path.
    expect(seen.map((row) => row.headers["x-api-key"] ?? row.headers.authorization)).toEqual([
      "sk-ant-api03-key",
    ]);
    expect(guest.seen).toHaveLength(1);
    expect(guest.seen[0]).toMatchObject({
      authorization: "Bearer sk-ant-oat01-subscription",
      "user-agent": "claude-cli/2.1.280",
      "x-app": "cli",
    });
    expect(guest.seen[0]).not.toHaveProperty("x-api-key");
  });

  it("relays a compressed guest answer decoded, and a guest redirect as sent", async () => {
    const guest = await guestUpstream((request, response) => {
      if (request.url === "/v1/moved") {
        response.writeHead(307, { location: "/v1/messages" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
      response.end(gzipSync('{"ok":true}'));
    });
    const { origin } = await bridge({
      browserFetch: browserStub([]),
      routes: { anthropic: { origin: guest.origin, basePath: "" } },
    });
    const headers = {
      authorization: "Bearer sk-ant-oat01-subscription",
      "accept-encoding": "identity",
    };
    const decoded = await fetch(`${origin}/p/anthropic/v1/messages`, {
      method: "POST",
      headers,
      body: "{}",
    });
    expect(decoded.headers.get("content-encoding")).toBeNull();
    expect(await decoded.text()).toBe('{"ok":true}');
    // The bridge drops Pi's accept-encoding; the runtime's fetch asks for and decodes its own.
    expect(guest.seen[0]!["accept-encoding"]).toMatch(/gzip/u);
    const moved = await fetch(`${origin}/p/anthropic/v1/moved`, { headers, redirect: "manual" });
    expect(moved.status).toBe(307);
    expect(moved.headers.get("location")).toBe("/v1/messages");
    expect(guest.seen).toHaveLength(2);
  });

  it("refuses every other credential shape without sending it anywhere", async () => {
    const seen: Seen[] = [];
    const guest = await guestUpstream((_request, response) => {
      response.end("{}");
    });
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      routes: { anthropic: { origin: guest.origin, basePath: "" } },
    });
    const shapes: Record<string, string>[] = [
      {},
      { "x-api-key": "" },
      { authorization: "Basic abc" },
      { authorization: "Bearer " },
      { "x-api-key": "k", authorization: "Bearer sk-ant-oat01-t" },
    ];
    for (const headers of shapes) {
      const refused = await fetch(`${origin}/p/anthropic/v1/messages`, {
        method: "POST",
        headers,
        body: "{}",
      });
      expect(refused.status, JSON.stringify(headers)).toBe(401);
      expectRouteRefusal(
        await refused.json(),
        "credential-shape",
        "anthropic",
        "log-in-with-api-key",
      );
    }
    expect(logged.join("\n")).not.toMatch(/sk-ant-oat01-t|abc/u);
    expect(seen).toEqual([]);
    expect(guest.seen).toEqual([]);
  });

  it("refuses a subscription bearer, unsent, where the runtime has no Node networking; an API key still goes", async () => {
    const seen: Seen[] = [];
    const guest = await guestUpstream((_request, response) => {
      response.end("{}");
    });
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      nodeEgress: false,
      routes: { anthropic: { origin: guest.origin, basePath: "" } },
    });
    const refused = await fetch(`${origin}/p/anthropic/v1/messages`, {
      method: "POST",
      headers: { authorization: "Bearer sk-ant-oat01-t" },
      body: "{}",
    });
    expect(refused.status).toBe(502);
    expectRouteRefusal(
      await refused.json(),
      "guest-network-unavailable",
      "anthropic",
      "log-in-with-api-key",
    );
    expect(guest.seen).toEqual([]);
    expect(seen).toEqual([]);
    expect(logged.join("\n")).not.toMatch(/sk-ant-oat01-t/u);
    const sent = await fetch(`${origin}/p/anthropic/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": "sk-ant-api03-key" },
      body: "{}",
    });
    expect(sent.ok).toBe(true);
    expect(seen).toHaveLength(1);
  });

  it("refuses a failed guest-network request with a refusal that names the route", async () => {
    const closed = await guestUpstream((_request, response) => {
      response.end();
    });
    await cleanups.pop()!(); // close it now: nothing listens on its port any more
    const seen: Seen[] = [];
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      routes: { anthropic: { origin: closed.origin, basePath: "" } },
    });
    const refused = await fetch(`${origin}/p/anthropic/v1/messages`, {
      method: "POST",
      headers: { authorization: "Bearer sk-ant-oat01-t" },
      body: "{}",
    });
    expect(refused.status).toBe(502);
    const body = (await refused.json()) as { error: { message: string } };
    expectRouteRefusal(body, "provider-unreachable", "anthropic", "retry-or-choose-model-provider");
    expect(body.error.message).toContain(`${closed.origin}/v1/messages over the guest network`);
    expect(seen).toEqual([]);
  });
});

describe("decision 9 on the xai prefix", () => {
  it("sends an xai- API key through the browser and a sign-in bearer only over the guest network", async () => {
    const seen: Seen[] = [];
    const guest = await guestUpstream((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end('{"guest":true}');
    });
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      routes: { xai: { origin: guest.origin, basePath: "/v1" } },
    });
    const send = (headers: Record<string, string>) =>
      fetch(`${origin}/p/xai/v1/responses`, { method: "POST", headers, body: "{}" });
    expect((await send({ authorization: "Bearer xai-api-key" })).ok).toBe(true);
    const signedIn = await send({ authorization: "Bearer eyJhbGciOi.grok" });
    expect(await signedIn.json()).toEqual({ guest: true });
    expect(seen.map((row) => row.headers.authorization)).toEqual(["Bearer xai-api-key"]);
    expect(guest.seen.map((headers) => headers.authorization)).toEqual(["Bearer eyJhbGciOi.grok"]);
    // A credential that is not a bearer goes nowhere: the guest route would hand it to the page.
    const refused = await send({ authorization: "Basic abc" });
    expect(refused.status).toBe(401);
    expectRouteRefusal(await refused.json(), "credential-shape", "xai", "log-in-with-api-key");
    expect(seen).toHaveLength(1);
    expect(guest.seen).toHaveLength(1);
  });

  it("refuses a sign-in bearer, unsent, where the runtime has no Node networking; an API key still goes", async () => {
    const seen: Seen[] = [];
    const guest = await guestUpstream((_request, response) => {
      response.end("{}");
    });
    const { origin } = await bridge({
      browserFetch: browserStub(seen),
      nodeEgress: false,
      routes: { xai: { origin: guest.origin, basePath: "/v1" } },
    });
    const refused = await fetch(`${origin}/p/xai/v1/responses`, {
      method: "POST",
      headers: { authorization: "Bearer eyJhbGciOi.grok" },
      body: "{}",
    });
    expect(refused.status).toBe(502);
    expectRouteRefusal(
      await refused.json(),
      "guest-network-unavailable",
      "xai",
      "log-in-with-api-key",
    );
    expect(logged.join("\n")).not.toMatch(/eyJhbGciOi/u);
    const sent = await fetch(`${origin}/p/xai/v1/responses`, {
      method: "POST",
      headers: { authorization: "Bearer xai-api-key" },
      body: "{}",
    });
    expect(sent.ok).toBe(true);
    expect(seen).toHaveLength(1);
    expect(guest.seen).toEqual([]);
  });
});

describe("browser Pi profile", () => {
  it("points each routed provider at its prefix while Pi keeps its built-in models", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-browser-models-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const runtime = async (models: string | undefined) => {
      const agentDir = join(directory, models === undefined ? "plain" : "routed");
      await mkdir(agentDir, { recursive: true });
      if (models !== undefined) await writeFile(join(agentDir, "models.json"), models);
      return ModelRuntime.create({
        authPath: join(agentDir, "auth.json"),
        modelsPath: join(agentDir, "models.json"),
        modelsStorePath: join(agentDir, "models-store.json"),
        refreshOnCreate: false,
        allowModelNetwork: false,
      });
    };
    const bridgeOrigin = `http://127.0.0.1:${String(BROWSER_MODEL_BRIDGE_PORT)}`;
    const plain = (await runtime(undefined)).getModels();
    const routed = (await runtime(browserModelsJson(bridgeOrigin))).getModels();
    expect(routed.map((model) => `${model.provider}/${model.id}`)).toEqual(
      plain.map((model) => `${model.provider}/${model.id}`),
    );
    for (const [index, model] of routed.entries()) {
      const route = (BROWSER_MODEL_ROUTES as Record<string, { origin: string; basePath: string }>)[
        model.provider
      ];
      expect(model.baseUrl, `${model.provider}/${model.id}`).toBe(
        route === undefined
          ? plain[index]!.baseUrl
          : `${bridgeOrigin}/p/${model.provider}${route.basePath}`,
      );
    }
    // Every routed provider's built-in base URL is its route's origin and base path.
    for (const [provider, route] of Object.entries(BROWSER_MODEL_ROUTES)) {
      const bases = new Set(
        plain
          .filter(
            (model) =>
              model.provider === provider &&
              !(provider === "openrouter" && model.api === "anthropic-messages"),
          )
          .map((model) => model.baseUrl),
      );
      expect([...bases], provider).toEqual([`${route.origin}${route.basePath}`]);
    }
    // OpenAI keeps the one base URL at which Pi recognizes a Sign in with ChatGPT request.
    expect(
      new Set(routed.filter((model) => model.provider === "openai").map((model) => model.baseUrl)),
    ).toEqual(new Set(["https://api.openai.com/v1"]));
    expect(browserModelRouteOrigins()).toEqual([
      "https://api.anthropic.com",
      "https://generativelanguage.googleapis.com",
      "https://openrouter.ai",
      "https://api.x.ai",
      "https://api.openai.com",
    ]);
  });

  it("keeps the launch preference under the Pi profile and starts without supervisor input", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-browser-launch-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const agentDirectory = join(directory, `home/.pi/${KARSTBOX_PI_AGENT_SUBDIRECTORY}`);
    const project: LocatedProjectRoot = {
      root: join(directory, "workspace"),
      configurationPath: join(directory, "workspace/karst.config.json"),
      karstDirectory: join(directory, "workspace/.karst"),
      socketsDirectory: join(directory, "workspace/.karst/sockets"),
      controlSocketPath: join(directory, "workspace/.karst/sockets/control.sock"),
    };
    const launched = await createBrowserHelmLaunch({} as BrowserRuntimeProfile, {
      agentDirectory,
      port: 0,
    });
    cleanups.push(() => launched.close());
    const { launch } = launched;
    const models = JSON.parse(await readFile(join(agentDirectory, "models.json"), "utf8")) as {
      providers: Record<string, { baseUrl: string }>;
    };
    expect(Object.keys(models.providers)).toEqual(Object.keys(BROWSER_MODEL_ROUTES));
    expect(
      Object.values(models.providers).every((entry) => Object.keys(entry).join() === "baseUrl"),
    ).toBe(true);
    expect(launch.ambientEnv).toMatchObject({
      PI_CODING_AGENT_DIR: agentDirectory,
      PI_OFFLINE: "1",
    });
    expect(Object.keys(launch.ambientEnv!).filter((name) => name.startsWith("KARST_"))).toEqual([
      "KARST_PI_PRESENTATION_PROFILE",
    ]);
    expect(launch.ambientEnv!.KARST_PI_PRESENTATION_PROFILE).toBe("direct");
    expect(launch.providerPolicy).toBe(karstboxProviderPolicy);
    // Without Node networking, the browser runtime refuses the subscription logins.
    const withoutEgress = await createBrowserHelmLaunch({} as BrowserRuntimeProfile, {
      agentDirectory,
      port: 0,
      nodeEgress: false,
    });
    cleanups.push(() => withoutEgress.close());
    expect(withoutEgress.launch.providerPolicy).toBe(karstboxProviderPolicyWithoutNodeEgress);
    expect(await launch.preferences!.read(project)).toBeNull();
    const selection = resolveProviderSelection({
      harness: "pi",
      model: "openrouter/moonshotai/kimi-k2.6",
      reasoning: "low",
    });
    await launch.preferences!.replace(project, selection);
    expect(
      JSON.parse(await readFile(join(agentDirectory, "agent-provider.json"), "utf8")),
    ).toMatchObject({ format: 1, harness: "pi", model: "openrouter/moonshotai/kimi-k2.6" });
    expect(await launch.preferences!.read(project)).toMatchObject({
      model: "openrouter/moonshotai/kimi-k2.6",
    });
    await expect(stat(project.karstDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([undefined, "direct", "codemode", "codemode-discovery", "typo"])(
    "disables browser Codemode even when the parent selects %s",
    async (presentation) => {
      vi.stubEnv("KARST_PI_PRESENTATION_PROFILE", presentation);
      vi.stubEnv("KARST_UNSELECTED_AMBIENT", "must-not-cross");
      const agentDirectory = await mkdtemp(join(tmpdir(), "karst-browser-presentation-"));
      cleanups.push(() => rm(agentDirectory, { recursive: true, force: true }));
      const launched = await createBrowserHelmLaunch({} as BrowserRuntimeProfile, {
        agentDirectory,
        port: 0,
      });
      cleanups.push(() => launched.close());
      const env = launched.launch.ambientEnv!;
      expect(env.KARST_PI_PRESENTATION_PROFILE).toBe("direct");
      expect(env).not.toHaveProperty("KARST_UNSELECTED_AMBIENT");
      const selected: Record<string, string> = {};
      for (const [key, value] of Object.entries(env)) {
        if (value !== undefined) selected[key] = value;
      }
      selected.KARST_PI_PRESENTATION_PROFILE = presentation ?? "codemode";
      expect(browserPiEnvironment({ OPENAI_API_KEY: "secret" }, selected)).toMatchObject({
        OPENAI_API_KEY: "",
        KARST_PI_PRESENTATION_PROFILE: "direct",
      });
    },
  );

  it("saves the browser launch preference when a directory fsync rejects EISDIR", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-browser-preference-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const agentDirectory = join(directory, `home/.pi/${KARSTBOX_PI_AGENT_SUBDIRECTORY}`);
    const project = {
      karstDirectory: join(directory, "workspace/.karst"),
    } as LocatedProjectRoot;
    const launched = await createBrowserHelmLaunch({} as BrowserRuntimeProfile, {
      agentDirectory,
      port: 0,
    });
    cleanups.push(() => launched.close());
    // The browser preference store tolerates directory sync refusal while file writes still sync.
    const probe = await open(agentDirectory, "r");
    const prototype = Object.getPrototypeOf(probe) as { sync(this: typeof probe): Promise<void> };
    await probe.close();
    const sync = prototype.sync;
    const spy = vi.spyOn(prototype, "sync").mockImplementation(async function (this: typeof probe) {
      if ((await this.stat()).isDirectory())
        throw Object.assign(new Error("EISDIR: illegal operation on a directory, fsync"), {
          code: "EISDIR",
        });
      return sync.call(this);
    });
    cleanups.push(async () => {
      spy.mockRestore();
    });
    const preferences = launched.launch.preferences!;
    for (const model of ["openai/gpt-5.5", "openai/gpt-4.1"]) {
      await preferences.replace(
        project,
        resolveProviderSelection({ harness: "pi", model, reasoning: "low" }),
      );
      expect(await preferences.read(project)).toMatchObject({ model });
    }
    // A local project keeps the strict directory fsync.
    await mkdir(join(project.karstDirectory, "state"), { recursive: true });
    await expect(
      nodeAgentProviderPreferencesStore().replace(
        project,
        resolveProviderSelection({ harness: "pi", model: "openai/gpt-5.5", reasoning: "low" }),
      ),
    ).rejects.toMatchObject({ code: "EISDIR" });
  });

  it("blanks inherited provider credentials in the Pi Worker", () => {
    const env = browserPiEnvironment(
      {
        OPENAI_API_KEY: "permanent",
        ANTHROPIC_API_KEY: "permanent",
        ANTHROPIC_AUTH_TOKEN: "permanent",
        AWS_SECRET_ACCESS_KEY: "permanent",
        PI_CUSTOM_KEY: "permanent",
      },
      {
        HOME: "/home/karstbox",
        PI_CODING_AGENT_DIR: `/home/karstbox/.pi/${KARSTBOX_PI_AGENT_SUBDIRECTORY}`,
      },
    );
    expect(env).toMatchObject({
      OPENAI_API_KEY: "",
      ANTHROPIC_API_KEY: "",
      ANTHROPIC_AUTH_TOKEN: "",
      AWS_SECRET_ACCESS_KEY: "",
      PI_CUSTOM_KEY: "",
      HOME: "/home/karstbox",
      PI_CODING_AGENT_DIR: `/home/karstbox/.pi/${KARSTBOX_PI_AGENT_SUBDIRECTORY}`,
    });
  });

  it("passes the Pi Worker the browser image profile its Karst extension's platform requires", () => {
    const env = browserPiEnvironment(
      {
        KARST_RUNTIME_PROFILE: "browser-runtime",
        KARST_RUNTIME_BOOT_CONFIG: "/runtime/boot.json",
        KARST_RUNTIME_IMAGE_VERSION: "a".repeat(64),
        KARST_UNSELECTED_AMBIENT: "x",
      },
      { HOME: "/home/karstbox" },
    );
    expect(env).toMatchObject({
      KARST_RUNTIME_PROFILE: "browser-runtime",
      KARST_RUNTIME_BOOT_CONFIG: "/runtime/boot.json",
      KARST_RUNTIME_IMAGE_VERSION: "a".repeat(64),
    });
    expect(env).not.toHaveProperty("KARST_UNSELECTED_AMBIENT");
  });
});
