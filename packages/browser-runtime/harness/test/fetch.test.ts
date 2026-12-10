// The browser runtime's process-wide `fetch` (`web/fetch.js`) against a fake page on
// a Node MessageChannel. Loopback `http://` reaches this runtime's servings (`http.connect`); any
// other URL goes to the page's network (`fetch` op).
import { afterEach, describe, expect, it, vi } from "vitest";

import { Response } from "../../web/fetch-classes.js";
import { installRuntimeFetch, isLoopbackHost, pageFetch } from "../../web/fetch.js";
import { createBrokerClient, setResponseLocation } from "../../web/protocol.js";

import { channelClient } from "../../test/fixtures/channel-client.js";
import { fakePage, pagePorts as ports } from "./fetch-page-fixture.js";

afterEach(() => {
  for (const port of ports.splice(0)) port.close();
});

describe("browser runtime fetch", () => {
  it("sends loopback http to this runtime's serving and keeps its Set-Cookie", async () => {
    const page = fakePage(
      async (request) =>
        new Response(
          `${request.method} ${new URL(request.url).pathname} ` + (await request.text()),
          { headers: { "set-cookie": "a=1" } },
        ),
    );
    const response = await page.fetch("http://127.0.0.1:3000/p/openai/v1/responses", {
      method: "POST",
      body: "hi",
    });
    expect(response.clone().url).toBe("http://127.0.0.1:3000/p/openai/v1/responses");
    expect(await response.text()).toBe("POST /p/openai/v1/responses hi");
    expect(response.headers.get("set-cookie")).toBe("a=1");
    expect([response.url, response.redirected]).toEqual([
      "http://127.0.0.1:3000/p/openai/v1/responses",
      false,
    ]);
    expect(page.requests).toEqual([
      expect.objectContaining({ op: "http.connect", host: "127.0.0.1", port: 3000 }),
    ]);
  });

  it("refuses loopback with nothing serving, and loopback on any other scheme, as a refused connection", async () => {
    const page = fakePage(async () => new Response("unreachable"));
    await expect(page.fetch("http://localhost:4000/")).rejects.toMatchObject({
      name: "TypeError",
      message: "fetch failed",
      cause: { code: "ECONNREFUSED" },
    });
    await expect(page.fetch("https://127.0.0.1:3000/")).rejects.toMatchObject({
      message: "fetch failed",
      cause: { code: "ECONNREFUSED" },
    });
    expect(page.requests).toHaveLength(1);
  });

  it("treats every name of the loopback interface as loopback", async () => {
    for (const host of [
      "localhost",
      "localhost.",
      "app.localhost",
      "127.0.0.1",
      "127.1",
      "127.255.0.9",
      "[::1]",
      "[0:0:0:0:0:0:0:1]",
      "[::ffff:127.0.0.1]",
      "[::ffff:7f12:3456]",
      "0.0.0.0",
      "[::]",
    ]) {
      expect(isLoopbackHost(new URL(`http://${host}/`).hostname), host).toBe(true);
    }
    for (const host of [
      "128.0.0.1",
      "localhost.example",
      "api.openai.com",
      "[::2]",
      "[::ffff:a00:1]",
      "10.0.0.1",
    ]) {
      expect(isLoopbackHost(new URL(`http://${host}/`).hostname), host).toBe(false);
    }
    const page = fakePage(async (request) => new Response(new URL(request.url).host));
    for (const url of [
      "http://127.9.9.9:3000/",
      "http://app.localhost:3000/",
      "http://[::ffff:127.0.0.1]:3000/",
    ]) {
      expect(await (await page.fetch(url)).text()).toBe(new URL(url).host);
    }
    expect(
      page.requests.every(
        (request) => request.op === "http.connect" && request.host === "127.0.0.1",
      ),
    ).toBe(true);
    await expect(page.fetch("https://app.localhost/")).rejects.toMatchObject({
      cause: { code: "ECONNREFUSED" },
    });
  });

  it("sends every other URL to the page's network with its redirect mode, keeping its final URL", async () => {
    const page = fakePage(async (request, op) =>
      setResponseLocation(
        new Response(`${String(op.op)} ${String(op.redirect)} ${request.url}`),
        "https://api.openai.com/v2/final",
        true,
      ),
    );
    const response = await page.fetch("https://api.openai.com/v1/responses", { redirect: "error" });
    expect(await response.text()).toBe("fetch error https://api.openai.com/v1/responses");
    expect([response.url, response.redirected]).toEqual(["https://api.openai.com/v2/final", true]);
  });

  it("takes a final URL only from the page's fetch, never from a serving's response", async () => {
    const page = fakePage(async () =>
      setResponseLocation(new Response("x"), "https://elsewhere.example/", true),
    );
    const served = await page.fetch("http://127.0.0.1:3000/a");
    expect([served.url, served.redirected]).toEqual(["http://127.0.0.1:3000/a", false]);
    const fetched = await page.fetch("https://api.openai.com/a");
    expect([fetched.url, fetched.redirected]).toEqual(["https://elsewhere.example/", true]);
  });

  it("passes the page's coded refusals through as fetch's cause", async () => {
    const native = vi.fn(async () => new Response("never"));
    const page = fakePage(async (request, op) =>
      pageFetch(request, op.redirect as RequestRedirect, {
        pageOrigin: "https://play.example",
        nativeFetch: native as unknown as typeof fetch,
      }),
    );
    await expect(page.fetch("ftp://files.example/x")).rejects.toMatchObject({
      name: "TypeError",
      message: "fetch failed",
      cause: { code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" },
    });
    await expect(page.fetch("https://play.example/host/image-v/x")).rejects.toMatchObject({
      cause: { code: "ECONNREFUSED" },
    });
    await expect(
      page.fetch("https://api.openai.com/redirects", { redirect: "manual" }),
    ).rejects.toMatchObject({
      cause: {
        code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE",
        message: expect.stringContaining("manual redirect"),
      },
    });
    // Each was refused before the browser sent anything.
    expect(native).not.toHaveBeenCalled();
  });

  it("sends https to a subscription host over a configured relay, and every other URL where it went before", async () => {
    const relayed: { url: string; init: RequestInit }[] = [];
    // browser-node's own fetch: a plain URL and init in, its own realm's Response out.
    const relayFetch = vi.fn(async (url: string, init: RequestInit) => {
      relayed.push({ url, init });
      const answer = new globalThis.Response(
        `relayed ${init.method} ${String(
          init.body === undefined ? "" : new TextDecoder().decode(init.body as ArrayBuffer),
        )}`,
        { headers: { "set-cookie": "s=1" } },
      );
      Object.defineProperties(answer, {
        url: { value: `${url}?final` },
        redirected: { value: true },
      });
      return answer;
    });
    const page = fakePage(
      async (request) => new Response(`page ${new URL(request.url).host}`),
      relayFetch,
    );
    const token = await page.fetch("https://platform.claude.com/v1/oauth/token", {
      method: "POST",
      body: "grant",
    });
    expect(token).toBeInstanceOf(Response);
    expect(await token.text()).toBe("relayed POST grant");
    expect([token.url, token.redirected, token.headers.get("set-cookie")]).toEqual([
      "https://platform.claude.com/v1/oauth/token?final",
      true,
      "s=1",
    ]);
    for (const url of [
      "https://auth.openai.com/oauth/token",
      "https://chatgpt.com/backend-api/codex/responses",
      "https://api.individual.githubcopilot.com/models",
      "https://api.github.com/copilot_internal/v2/token",
      "https://api.typesafe.ai/v1/query",
    ]) {
      expect(await (await page.fetch(url)).text()).toBe("relayed GET ");
    }
    // API-key and CORS-admitting hosts, lookalikes, plain http and loopback keep their routes.
    for (const url of [
      "https://api.anthropic.com/v1/messages",
      "https://openrouter.ai/api/v1/auth/keys",
      "https://api.openai.com/v1/responses",
      "https://evilchatgpt.com/",
      "http://chatgpt.com/",
    ]) {
      expect(await (await page.fetch(url)).text()).toBe(`page ${new URL(url).host}`);
    }
    expect(relayed.map(({ url }) => new URL(url).host)).toEqual([
      "platform.claude.com",
      "auth.openai.com",
      "chatgpt.com",
      "api.individual.githubcopilot.com",
      "api.github.com",
      "api.typesafe.ai",
    ]);
    expect(page.requests.every((request) => request.op === "fetch")).toBe(true);
    relayFetch.mockRejectedValueOnce(new Error("relay refused the host"));
    await expect(page.fetch("https://github.com/login/device/code")).rejects.toMatchObject({
      name: "TypeError",
      message: "fetch failed",
      cause: { message: "relay refused the host" },
    });
  });

  it("refuses every relay-only guest host before contacting the page when no relay is configured", async () => {
    const page = fakePage(async () => new Response("unreachable"));
    for (const host of [
      "platform.claude.com",
      "auth.openai.com",
      "chatgpt.com",
      "api.typesafe.ai",
    ]) {
      await expect(page.fetch(`https://${host}/`)).rejects.toMatchObject({
        name: "TypeError",
        message: "fetch failed",
        cause: {
          code: "ENETUNREACH",
          message: expect.stringContaining("guest-network-unavailable"),
        },
      });
    }
    expect(page.requests).toEqual([]);
  });

  it("refuses dotted relay-only guest hosts before either network route, with or without a relay", async () => {
    for (const configured of [false, true]) {
      const relayFetch = vi.fn(async () => new globalThis.Response("unreachable"));
      const page = fakePage(async () => new Response("page"), configured ? relayFetch : undefined);
      for (const url of [
        "https://chatgpt.com./",
        "https://eu.chatgpt.com./",
        "https://api.typesafe.ai./",
        "https://api.typesafe.ai../",
        "https://api.anthropic.com./",
      ]) {
        await expect(
          page.fetch(url, { headers: { authorization: "Bearer token" } }),
        ).rejects.toMatchObject({
          name: "TypeError",
          message: "fetch failed",
          cause: {
            code: "EACCES",
            message: expect.stringContaining("refuses trailing-dot hostnames"),
          },
        });
      }
      // Host-only routing also refuses without credentials; API-key Anthropic keeps its page route.
      await expect(page.fetch("https://api.typesafe.ai./")).rejects.toMatchObject({
        cause: { code: "EACCES" },
      });
      expect(page.requests).toEqual([]);
      expect(relayFetch).not.toHaveBeenCalled();
      expect(
        await (
          await page.fetch("https://api.anthropic.com./", { headers: { "x-api-key": "key" } })
        ).text(),
      ).toBe("page");
      expect(page.requests).toHaveLength(1);
      expect(relayFetch).not.toHaveBeenCalled();
    }
  });

  it("lets the credential route api.anthropic.com and api.openai.com: a subscription bearer takes the relay, never the page", async () => {
    const relayFetch = vi.fn(
      async (url: string) => new globalThis.Response(`relayed ${new URL(url).host}`),
    );
    const relayed = fakePage(
      async (request) => new Response(`page ${new URL(request.url).host}`),
      relayFetch,
    );
    const bearer = { authorization: "Bearer sk-ant-oat01-t" };
    expect(
      await (
        await relayed.fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: bearer,
          body: "{}",
        })
      ).text(),
    ).toBe("relayed api.anthropic.com");
    expect(
      await (
        await relayed.fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "x-api-key": "sk-ant-api03-k" },
          body: "{}",
        })
      ).text(),
    ).toBe("page api.anthropic.com");
    // A Sign in with ChatGPT token takes the relay; an OpenAI API key is an `sk-` bearer and stays on the page.
    expect(
      await (
        await relayed.fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { authorization: "Bearer eyJhbGciOi.t" },
          body: "{}",
        })
      ).text(),
    ).toBe("relayed api.openai.com");
    expect(
      await (
        await relayed.fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { authorization: "Bearer sk-proj-k" },
          body: "{}",
        })
      ).text(),
    ).toBe("page api.openai.com");
    // OpenRouter's API key is a bearer and the browser reaches it.
    expect(
      await (
        await relayed.fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: { authorization: "Bearer sk-or-k" },
          body: "{}",
        })
      ).text(),
    ).toBe("page openrouter.ai");
    expect(relayFetch).toHaveBeenCalledTimes(2);

    // Without a relay a subscription bearer is refused unsent; it never reaches the page.
    const unrouted = fakePage(async (request) => new Response(`page ${new URL(request.url).host}`));
    for (const url of [
      "https://api.anthropic.com/v1/messages",
      "https://chatgpt.com/backend-api/codex/responses",
    ]) {
      await expect(
        unrouted.fetch(url, { method: "POST", headers: bearer, body: "{}" }),
      ).rejects.toMatchObject({
        name: "TypeError",
        message: "fetch failed",
        cause: {
          code: "ENETUNREACH",
          message: expect.stringContaining("guest-network-unavailable"),
        },
      });
    }
    expect(unrouted.requests).toEqual([]);
  });

  it("sends OpenRouter's Anthropic-format path over the relay and its other paths through the page", async () => {
    const relayFetch = vi.fn(
      async (url: string) => new globalThis.Response(`relayed ${new URL(url).pathname}`),
    );
    const relayed = fakePage(
      async (request) => new Response(`page ${new URL(request.url).pathname}`),
      relayFetch,
    );
    const key = { "x-api-key": "sk-or-k", "anthropic-version": "2023-06-01" };
    expect(
      await (
        await relayed.fetch("https://openrouter.ai/api/v1/messages?beta=true", {
          method: "POST",
          headers: key,
          body: "{}",
        })
      ).text(),
    ).toBe("relayed /api/v1/messages");
    for (const path of ["/api/v1/chat/completions", "/api/v1/systemone"]) {
      expect(
        await (
          await relayed.fetch(`https://openrouter.ai${path}`, {
            method: "POST",
            headers: { authorization: "Bearer sk-or-k" },
            body: "{}",
          })
        ).text(),
      ).toBe(`page ${path}`);
    }
    expect(relayFetch).toHaveBeenCalledTimes(1);
    // Without a relay the Anthropic-format request is refused unsent; it never reaches the page.
    const unrouted = fakePage(
      async (request) => new Response(`page ${new URL(request.url).pathname}`),
    );
    await expect(
      unrouted.fetch("https://openrouter.ai/api/v1/messages", {
        method: "POST",
        headers: key,
        body: "{}",
      }),
    ).rejects.toMatchObject({
      name: "TypeError",
      cause: { code: "ENETUNREACH", message: expect.stringContaining("guest-network-unavailable") },
    });
    expect(unrouted.requests).toEqual([]);
  });

  it("rejects an aborted relay fetch with its signal's reason, as Node does", async () => {
    // browser-node's fetch rejects with the page's abort error, another object than the reason.
    const relayFetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted", "AbortError")),
          );
        }),
    );
    const page = fakePage(async () => new Response("unreachable"), relayFetch);
    const controller = new AbortController();
    const reason = new Error("caller gave up");
    const pending = page.fetch("https://chatgpt.com/backend-api/codex/responses", {
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(relayFetch).toHaveBeenCalledTimes(1));
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  it("routes over the relay with the fetch it replaced, only when the runtime has one", async () => {
    for (const relay of [true, false]) {
      const { port1 } = new MessageChannel();
      ports.push(port1);
      const replacedFetch = vi.fn(async () => new globalThis.Response("relayed"));
      const target: Record<string, unknown> = { fetch: replacedFetch };
      installRuntimeFetch({
        broker: createBrokerClient(channelClient(port1)),
        hold: () => () => {},
        relay,
        target,
      });
      expect(target.fetch).not.toBe(replacedFetch);
      if (relay)
        expect(await (await (target.fetch as typeof fetch)("https://chatgpt.com/")).text()).toBe(
          "relayed",
        );
      expect(replacedFetch).toHaveBeenCalledTimes(relay ? 1 : 0);
    }
  });

  // Without one, epoxy sends a desktop Chrome User-Agent, and platform.claude.com answers that
  // request 429 rate_limit_error: Claude Pro/Max sign-in failed on every attempt.
  it("sends a relay request without a User-Agent as Node's fetch does, keeping a given one", async () => {
    const { port1 } = new MessageChannel();
    ports.push(port1);
    const agents: (string | undefined)[] = [];
    const target: Record<string, unknown> = {
      fetch: vi.fn(async (_url: string, init: RequestInit) => {
        agents.push(new Map(init.headers as [string, string][]).get("user-agent"));
        return new globalThis.Response("{}");
      }),
    };
    installRuntimeFetch({
      broker: createBrokerClient(channelClient(port1)),
      hold: () => () => {},
      relay: true,
      target,
    });
    const send = target.fetch as typeof fetch;
    await send("https://platform.claude.com/v1/oauth/token", { method: "POST", body: "{}" });
    await send("https://platform.claude.com/v1/oauth/token", {
      method: "POST",
      body: "{}",
      headers: { "User-Agent": "claude-cli/1" },
    });
    expect(agents).toEqual(["node", "claude-cli/1"]);
  });

  it("sends every non-loopback http and https request over the relay on the relay-routed fetch", async () => {
    const relayed: string[] = [];
    const relayFetch = vi.fn(async (url: string, init: RequestInit) => {
      relayed.push(`${String(init.method)} ${url}`);
      return new globalThis.Response(`relayed ${new URL(url).host}`);
    });
    const page = fakePage(
      async (request) => new Response(`served ${new URL(request.url).host}`),
      relayFetch,
      { relayEveryHost: true },
    );
    for (const url of [
      "https://example.com/a",
      "http://example.com/b",
      "https://api.anthropic.com/v1/models",
      "https://openrouter.ai/",
    ]) {
      expect(await (await page.fetch(url)).text()).toBe(`relayed ${new URL(url).host}`);
    }
    expect(await (await page.fetch("http://localhost:3000/x")).text()).toBe(
      "served localhost:3000",
    );
    expect(relayed).toEqual([
      "GET https://example.com/a",
      "GET http://example.com/b",
      "GET https://api.anthropic.com/v1/models",
      "GET https://openrouter.ai/",
    ]);
    expect(page.requests.map((request) => request.op)).toEqual(["http.connect"]);
    await expect(page.fetch("https://example.com./")).rejects.toMatchObject({
      cause: { code: "EACCES" },
    });
    expect(relayFetch).toHaveBeenCalledTimes(4);
  });

  it("refuses every non-loopback request on the relay-routed fetch without a relay, before the page sees it", async () => {
    const page = fakePage(
      async (request) => new Response(`served ${new URL(request.url).host}`),
      undefined,
      { relayEveryHost: true },
    );
    for (const url of [
      "https://example.com/",
      "http://example.com/",
      "https://api.anthropic.com/",
    ]) {
      await expect(page.fetch(url)).rejects.toMatchObject({
        name: "TypeError",
        message: "fetch failed",
        cause: {
          code: "ENETUNREACH",
          message: expect.stringContaining(
            "guest-network-unavailable: this request is routed over the guest network relay",
          ),
        },
      });
    }
    expect(page.requests).toEqual([]);
    expect(await (await page.fetch("http://127.0.0.1:3000/")).text()).toBe("served 127.0.0.1:3000");
  });

  it("returns the relay-routed fetch from installation, beside the installed global", async () => {
    for (const relay of [true, false]) {
      const { port1 } = new MessageChannel();
      ports.push(port1);
      const replacedFetch = vi.fn(async () => new globalThis.Response("relayed"));
      const target: Record<string, unknown> = { fetch: replacedFetch };
      const relayed = installRuntimeFetch({
        broker: createBrokerClient(channelClient(port1)),
        hold: () => () => {},
        relay,
        target,
      });
      expect(relayed).not.toBe(target.fetch);
      if (relay) expect(await (await relayed("https://example.com/")).text()).toBe("relayed");
      else
        await expect(relayed("https://example.com/")).rejects.toMatchObject({
          cause: { code: "ENETUNREACH" },
        });
      expect(replacedFetch).toHaveBeenCalledTimes(relay ? 1 : 0);
    }
  });

  it("answers the fetch op through the page's fetch with a whole, credential-free body", async () => {
    const native = vi.fn(async (_url: string, _init: RequestInit) => new Response("ok"));
    const request = new Request("https://api.openai.com/v1/responses", {
      method: "POST",
      body: "payload",
      headers: { authorization: "Bearer k" },
    });
    await pageFetch(request, "error", {
      nativeFetch: native as unknown as typeof fetch,
      pageOrigin: "https://play.example",
    });
    const [url, init] = native.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
    });
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe("payload");
    expect(init.headers).toContainEqual(["authorization", "Bearer k"]);
  });

  it("keeps page callers on the page's native fetch even for relay-only hosts", async () => {
    const native = vi.fn(async () => new Response("page"));
    for (const host of [
      "platform.claude.com",
      "api.typesafe.ai",
      "chatgpt.com.",
      "api.typesafe.ai.",
      "api.anthropic.com.",
    ]) {
      const answer = await pageFetch(
        new Request(`https://${host}/`, { headers: { authorization: "Bearer token" } }),
        "follow",
        { nativeFetch: native as unknown as typeof fetch },
      );
      expect(await answer.text()).toBe("page");
    }
    expect(native).toHaveBeenCalledTimes(5);
  });

  it("refuses, before the browser sees it, a non-HTTP scheme, a loopback host and the page's own origin", async () => {
    const native = vi.fn(async () => new Response("never"));
    const options = {
      nativeFetch: native as unknown as typeof fetch,
      pageOrigin: "https://play.example",
    };
    await expect(
      pageFetch(new Request("data:text/plain,x"), "follow", options),
    ).rejects.toMatchObject({ code: "KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE" });
    await expect(
      pageFetch(new Request("https://127.0.0.1:8443/"), "follow", options),
    ).rejects.toMatchObject({ code: "ECONNREFUSED" });
    await expect(
      pageFetch(new Request("https://play.example/host/image/x.js"), "follow", options),
    ).rejects.toMatchObject({ code: "ECONNREFUSED" });
    expect(native).not.toHaveBeenCalled();
  });
});
