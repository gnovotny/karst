// karstbox's agent network: `agentBashFetchV1` (`@karst/authoring-surface`) over the service process's runtime `fetch`
// against a fake page, and the agent's `curl` through the bash runner on it. The setting is
// enforced before anything reaches the page or the relay; `agent.networkRelay` takes the
// relay-routed runtime fetch.
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  agentBashFetchV1,
  runAgentBashV1,
  type AgentBashNetworkV1,
} from "../../../authoring-surface/src/agent-bash-runner.js";
import { agentBashPrivateRangesDeniedFetchV1 } from "../../../authoring-surface/src/agent-bash-fetch.js";
import { Response } from "../../web/fetch-classes.js";
import { pageFetch } from "../../web/fetch.js";
import { setResponseLocation } from "../../web/protocol.js";
import { fakePage, pagePorts, type RelayFetch } from "./fetch-page-fixture.js";

afterEach(() => {
  for (const port of pagePorts.splice(0)) port.close();
});

const FULL: AgentBashNetworkV1 = { mode: "full" };
const ALLOWLIST: AgentBashNetworkV1 = {
  mode: "allowlist",
  prefixes: ["https://example.com", "https://api.example.org/v1"],
};

/** The page answers with its op's redirect mode, the method and the URL; its final URL is the request's. */
function echoPage(relayFetch?: RelayFetch, relayEveryHost = false) {
  return fakePage(
    async (request, op) =>
      new Response(`${String(op.redirect)} ${request.method} ${request.url}`, {
        headers: { "Content-Type": "text/plain", "X-Probe": "1" },
      }),
    relayFetch,
    { relayEveryHost },
  );
}
const text = (body: Uint8Array) => new TextDecoder().decode(body);

describe("agent fetch over the browser runtime fetch", () => {
  it("under allowlist sends a listed GET or HEAD with redirect error, and refuses lookalikes before the page", async () => {
    const page = echoPage();
    const fetch = agentBashFetchV1(ALLOWLIST, page.fetch);
    const answer = await fetch("https://example.com/a?q=1");
    expect([answer.status, text(answer.body), answer.url]).toEqual([
      200,
      "error GET https://example.com/a?q=1",
      "https://example.com/a?q=1",
    ]);
    expect(answer.headers).toMatchObject({ "content-type": "text/plain", "x-probe": "1" });
    expect(text((await fetch("https://api.example.org/v1/users/1")).body)).toBe(
      "error GET https://api.example.org/v1/users/1",
    );
    expect(text((await fetch("https://api.example.org/v1")).body)).toBe(
      "error GET https://api.example.org/v1",
    );
    expect((await fetch("https://EXAMPLE.com:443/b", { method: "head" })).status).toBe(200);
    const before = page.requests.length;
    for (const url of [
      "https://example.com.evil.net/",
      "https://example.com:8443/",
      "http://example.com/",
      "https://evilexample.com/",
      "https://api.example.org/v10",
      "https://api.example.org/v1-admin",
      "https://api.example.org/v2/users",
      "https://api.example.org/v1%2f..%2fadmin",
      "https://api.example.org/v1/a;b",
      "not a url",
    ]) {
      await expect(fetch(url), url).rejects.toThrow(
        `Network access denied: URL not under an agent.networkAllow prefix: ${url}`,
      );
    }
    for (const method of ["POST", "PUT", "DELETE", "options"]) {
      await expect(fetch("https://example.com/a", { method, body: "x" })).rejects.toThrow(
        `HTTP method '${method.toUpperCase()}' not allowed. Allowed methods: GET, HEAD`,
      );
    }
    expect(page.requests).toHaveLength(before);
  });

  it("under full sends any URL and method with redirect follow, and redirect error when asked not to follow", async () => {
    const fetch = agentBashFetchV1(FULL, echoPage().fetch);
    expect(
      text((await fetch("https://anything.example/x", { method: "POST", body: "data" })).body),
    ).toBe("follow POST https://anything.example/x");
    expect(text((await fetch("https://anything.example/x", { followRedirects: false })).body)).toBe(
      "error GET https://anything.example/x",
    );
    expect(text((await fetch("https://anything.example/x", { maxRedirects: 0 })).body)).toBe(
      "error GET https://anything.example/x",
    );
  });

  it("reports a followed redirect's final URL and the page's coded refusal as the failure's cause", async () => {
    const page = fakePage(async (request, op) =>
      op.redirect === "follow"
        ? setResponseLocation(new Response("moved here"), "https://other.example/final", true)
        : pageFetch(request, op.redirect as RequestRedirect, {
            nativeFetch: (async () => {
              throw new TypeError("Failed to fetch");
            }) as typeof fetch,
          }),
    );
    expect((await agentBashFetchV1(FULL, page.fetch)("https://anything.example/start")).url).toBe(
      "https://other.example/final",
    );
    await expect(
      agentBashFetchV1(ALLOWLIST, page.fetch)("https://example.com/redirects"),
    ).rejects.toThrow(
      "Network request to https://example.com/redirects failed: fetch failed: page-fetch-failed: the page's fetch of " +
        "https://example.com/redirects failed (Failed to fetch): the browser refuses a host the sandbox CSP (connect-src) does not admit " +
        'and a cross-origin response without CORS, and this request refuses any redirect; redirects are refused under agent.network "allowlist"',
    );
  });

  it("applies the redirect rules to a redirect the loopback route answers itself", async () => {
    // A serving's 3xx reaches the agent fetch as is: the loopback route does not apply `redirect`.
    const page = fakePage(async (request) => {
      const path = new URL(request.url).pathname;
      const hop = /^\/hop\/(\d+)$/u.exec(path);
      if (path === "/start")
        return new Response(null, { status: 302, headers: { Location: "/final" } });
      if (hop !== null && Number(hop[1]) < 25)
        return new Response(null, {
          status: 307,
          headers: { Location: `/hop/${Number(hop[1]) + 1}` },
        });
      return new Response(
        `${request.method} ${path} ${request.headers.get("authorization") ?? "-"} ${await request.text()}`,
      );
    });
    const allowlisted = agentBashFetchV1(
      { mode: "allowlist", prefixes: ["http://127.0.0.1:3000"] },
      page.fetch,
    );
    await expect(allowlisted("http://127.0.0.1:3000/start")).rejects.toThrow(
      "Redirect not followed: http://127.0.0.1:3000/start " +
        'answered 302 to http://127.0.0.1:3000/final; agent.network "allowlist" refuses redirects',
    );

    const full = agentBashFetchV1(FULL, page.fetch);
    const followed = await full("http://127.0.0.1:3000/start", {
      method: "POST",
      body: "data",
      headers: { authorization: "Bearer t" },
    });
    expect([followed.status, text(followed.body), followed.url]).toEqual([
      200,
      "GET /final Bearer t ",
      "http://127.0.0.1:3000/final",
    ]);
    expect(followed.redirectChain).toEqual([
      expect.objectContaining({
        status: 302,
        headers: expect.objectContaining({ location: "/final" }),
      }),
    ]);
    // 307 keeps the method and body.
    expect(
      text((await full("http://127.0.0.1:3000/hop/19", { method: "PUT", body: "kept" })).body),
    ).toBe("PUT /hop/25 - kept");
    for (const options of [{ followRedirects: false }, { maxRedirects: 0 }]) {
      const unfollowed = await full("http://127.0.0.1:3000/start", options);
      expect([unfollowed.status, unfollowed.headers.location]).toEqual([302, "/final"]);
    }
    await expect(full("http://127.0.0.1:3000/hop/0")).rejects.toThrow(
      "Too many redirects (max: 20)",
    );
    await expect(full("http://127.0.0.1:3000/hop/0", { maxRedirects: 3 })).rejects.toThrow(
      "Too many redirects (max: 3)",
    );

    const run = (script: string, network: AgentBashNetworkV1) =>
      runAgentBashV1({
        script,
        files: [],
        acceptedFiles: [],
        writable: false,
        allowsWrite: () => false,
        network,
        fetch: agentBashFetchV1(network, page.fetch),
      });
    expect(await run("curl -sL http://127.0.0.1:3000/start", FULL)).toMatchObject({
      exitCode: 0,
      stdout: "GET /final - ",
    });
    expect(await run("curl -sS --max-redirs 2 http://127.0.0.1:3000/hop/0", FULL)).toMatchObject({
      exitCode: 47,
      stderr: "curl: (47) Too many redirects (max: 2)\n",
    });
    expect(
      await run("curl -sS http://127.0.0.1:3000/start", {
        mode: "allowlist",
        prefixes: ["http://127.0.0.1:3000"],
      }),
    ).toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: expect.stringContaining("curl: (1) Redirect not followed"),
    });
  });

  describe("with private ranges denied", () => {
    const DENIED: AgentBashNetworkV1 = { mode: "full", denyPrivateRanges: true };

    it.each([
      // Loopback, in the forms the URL parser normalizes.
      "http://127.0.0.1:3000/",
      "http://127.1:3000/",
      "http://2130706433:3000/",
      "http://0x7f.0.0.1:3000/",
      "http://0177.0.0.1:3000/",
      "http://localhost:3000/",
      "http://LOCALHOST.:3000/",
      "http://app.localhost:3000/",
      "http://[::1]:3000/",
      "http://[0:0:0:0:0:0:0:1]:3000/",
      "http://0.0.0.0:3000/",
      "http://[::]:3000/",
      // Private and link-local, IPv4 and IPv6.
      "http://10.1.2.3/",
      "http://172.16.0.1/",
      "http://172.31.255.255/",
      "http://192.168.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/",
      "http://198.18.0.1/",
      "http://192.0.2.1/",
      "http://224.0.0.1/",
      "http://255.255.255.255/",
      "http://[fe80::1]/",
      "http://[fec0::1]/",
      "http://[fc00::1]/",
      "http://[fd12:3456::1]/",
      "http://[ff02::1]/",
      "http://[2001:db8::1]/",
      // IPv4 inside IPv6.
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://[::ffff:10.0.0.1]/",
      "http://[::127.0.0.1]/",
      "http://[64:ff9b::7f00:1]/",
      "http://[64:ff9b:1::1]/",
      "http://[2002:7f00:1::]/",
      "http://[2002:0a00:1::]/",
      // Names that resolve only on a local network.
      "http://intranet/",
      "http://printer.local/",
      "http://db.internal/",
      "http://router.lan/",
      "http://nas.home.arpa/",
      // Not a network address at all.
      "file:///etc/passwd",
      "data:text/plain,x",
      "not a url",
    ])("refuses %s before the page", async (url) => {
      const page = echoPage();
      await expect(agentBashFetchV1(DENIED, page.fetch)(url)).rejects.toThrow(
        `Network access denied: private/loopback IP address blocked: ${url}`,
      );
      expect(page.requests).toHaveLength(0);
    });

    it.each([
      "https://example.com/",
      "http://8.8.8.8/",
      "http://172.32.0.1/",
      "http://[2606:4700::1111]/",
      "http://[::ffff:8.8.8.8]/",
      "http://[64:ff9b::808:808]/",
    ])("sends %s, refusing a redirect", async (url) => {
      const page = echoPage();
      const answer = await agentBashFetchV1(DENIED, page.fetch)(url);
      expect(text(answer.body)).toBe(`error GET ${new URL(url).href}`);
    });

    it("cannot prove a public name's address: it sends the name, and the browser resolves it", async () => {
      const page = echoPage();
      const answer = await agentBashFetchV1(DENIED, page.fetch)("https://rebind.example/");
      expect(answer.status).toBe(200);
    });

    it("a page redirect fails instead of being followed unseen", async () => {
      const sent: unknown[] = [];
      const page = fakePage(async (request, op) => {
        sent.push(op.redirect);
        return pageFetch(request, op.redirect as RequestRedirect, {
          nativeFetch: (async () => {
            throw new TypeError("Failed to fetch");
          }) as typeof fetch,
        });
      });
      await expect(
        agentBashFetchV1(DENIED, page.fetch)("https://example.com/redirects"),
      ).rejects.toThrow("this request refuses any redirect");
      expect(sent).toEqual(["error"]);
    });

    it("refuses a redirect a host fetch answers itself, unless the request does not follow", async () => {
      const inner = vi.fn(async (url: string) => ({
        status: 302,
        statusText: "Found",
        headers: { location: "http://127.0.0.1:3000/secret" },
        body: new Uint8Array(),
        url,
      }));
      const fetch = agentBashPrivateRangesDeniedFetchV1(inner);
      await expect(fetch("https://example.com/start")).rejects.toThrow(
        "Redirect not followed: https://example.com/start answered 302 to http://127.0.0.1:3000/secret",
      );
      expect(inner).toHaveBeenCalledTimes(1);
      for (const options of [{ followRedirects: false }, { maxRedirects: 0 }])
        expect((await fetch("https://example.com/start", options)).status).toBe(302);
    });

    it("the denial wraps a fetch built without it, as the service process's composition does", async () => {
      const page = echoPage();
      const hostFetch = agentBashFetchV1(FULL, page.fetch);
      const curl = (script: string, network: AgentBashNetworkV1) =>
        runAgentBashV1({
          script,
          files: [],
          acceptedFiles: [],
          writable: false,
          allowsWrite: () => false,
          network,
          fetch: hostFetch,
        });
      for (const script of [
        "curl -sS http://127.0.0.1:3000/",
        "curl -sS http://10.0.0.1/",
        "curl -sS http://[::ffff:127.0.0.1]:3000/",
      ]) {
        expect(await curl(script, DENIED), script).toMatchObject({
          outcome: "failed",
          exitCode: 7,
          stdout: "",
          stderr: expect.stringContaining("private/loopback IP address blocked"),
        });
      }
      expect(page.requests).toHaveLength(0);
      expect(await curl("curl -sS https://example.com/", DENIED)).toMatchObject({
        exitCode: 0,
        stdout: "error GET https://example.com/",
      });
      // The same fetch without the denial follows agent.network: it reaches the loopback serving.
      expect(await curl("curl -sS http://127.0.0.1:3000/", FULL)).toMatchObject({
        exitCode: 0,
        stdout: expect.stringContaining("GET http://127.0.0.1:3000/"),
      });
    });

    it("holds under allowlist, even for a prefix that names a private address", async () => {
      const page = echoPage();
      const fetch = agentBashFetchV1(
        { mode: "allowlist", prefixes: ["http://10.0.0.1/"], denyPrivateRanges: true },
        page.fetch,
      );
      await expect(fetch("http://10.0.0.1/")).rejects.toThrow(
        "private/loopback IP address blocked",
      );
      await expect(fetch("https://example.com/")).rejects.toThrow(
        "URL not under an agent.networkAllow prefix",
      );
      expect(page.requests).toHaveLength(0);
    });
  });

  it("under full admits any method, as just-bash's own full access does", async () => {
    const fetch = agentBashFetchV1(FULL, echoPage().fetch);
    for (const method of ["PROPFIND", "PATCH", "OPTIONS"]) {
      expect(text((await fetch("https://anything.example/x", { method })).body)).toBe(
        `follow ${method} https://anything.example/x`,
      );
    }
  });

  it("refuses every request when the network is off", async () => {
    const page = echoPage();
    await expect(
      agentBashFetchV1({ mode: "off" }, page.fetch)("https://example.com/"),
    ).rejects.toThrow(
      "Network access denied: network access is off for this script: https://example.com/",
    );
    expect(page.requests).toEqual([]);
  });

  it("with agent.networkRelay sends every non-loopback request over the relay, and names the missing relay without one", async () => {
    const relayFetch = vi.fn(
      async (url: string, init: RequestInit) =>
        new globalThis.Response(`relayed ${String(init.redirect)} ${url}`),
    );
    const relayed = echoPage(relayFetch, true);
    const fetch = agentBashFetchV1(FULL, relayed.fetch);
    expect(text((await fetch("https://example.com/a")).body)).toBe(
      "relayed follow https://example.com/a",
    );
    expect(
      text((await agentBashFetchV1(ALLOWLIST, relayed.fetch)("https://example.com/b")).body),
    ).toBe("relayed error https://example.com/b");
    expect(text((await fetch("http://127.0.0.1:3000/local")).body)).toBe(
      "undefined GET http://127.0.0.1:3000/local",
    );
    expect(relayed.requests.map((request) => request.op)).toEqual(["http.connect"]);
    expect(relayFetch).toHaveBeenCalledTimes(2);

    const unrelayed = echoPage(undefined, true);
    await expect(agentBashFetchV1(FULL, unrelayed.fetch)("https://example.com/a")).rejects.toThrow(
      "Network request to https://example.com/a failed: fetch failed: connect ENETUNREACH example.com: guest-network-unavailable: " +
        "this request is routed over the guest network relay, which this runtime does not have",
    );
    expect(unrelayed.requests).toEqual([]);
    // Without agent.networkRelay the same host takes the page.
    expect(
      text((await agentBashFetchV1(FULL, echoPage().fetch)("https://example.com/a")).body),
    ).toBe("follow GET https://example.com/a");
  });

  it("rejects with the caller's reason when the request is cancelled", async () => {
    const page = fakePage(() => new Promise<Response>(() => {}));
    const controller = new AbortController();
    const pending = agentBashFetchV1(FULL, page.fetch)("https://example.com/slow", {
      signal: controller.signal,
    });
    const reason = new Error("tool call cancelled");
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });
});

describe("agent curl in the bash runner over the browser runtime fetch", () => {
  const run = (
    script: string,
    network: AgentBashNetworkV1,
    fetch: Parameters<typeof agentBashFetchV1>[1],
  ) =>
    runAgentBashV1({
      script,
      files: [],
      acceptedFiles: [],
      writable: false,
      allowsWrite: () => false,
      network,
      fetch: agentBashFetchV1(network, fetch),
    });

  it("prints a fetched body and exits 0 for an admitted request", async () => {
    const result = await run("curl -s https://example.com/a", ALLOWLIST, echoPage().fetch);
    expect([result.exitCode, result.stdout, result.stderr]).toEqual([
      0,
      "error GET https://example.com/a",
      "",
    ]);
  });

  it("exits non-zero with a message for every refusal and failure, never with an empty body", async () => {
    const page = echoPage();
    const cases: [
      string,
      AgentBashNetworkV1,
      Parameters<typeof agentBashFetchV1>[1],
      number,
      string,
    ][] = [
      [
        "curl https://example.com.evil.net/",
        ALLOWLIST,
        page.fetch,
        7,
        "Network access denied: URL not under an agent.networkAllow prefix",
      ],
      [
        "curl -X POST -d x https://example.com/a",
        ALLOWLIST,
        page.fetch,
        3,
        "HTTP method 'POST' not allowed",
      ],
      [
        "curl https://example.com/",
        { mode: "off" },
        page.fetch,
        7,
        "Network access denied: network access is off for this script",
      ],
      [
        "curl https://example.com/",
        FULL,
        echoPage(undefined, true).fetch,
        1,
        "guest-network-unavailable",
      ],
      [
        "curl https://example.com/",
        FULL,
        fakePage(async (request, op) =>
          pageFetch(request, op.redirect as RequestRedirect, {
            nativeFetch: (async () => {
              throw new TypeError("Failed to fetch");
            }) as typeof fetch,
          }),
        ).fetch,
        1,
        "page-fetch-failed: the page's fetch of https://example.com/ failed (Failed to fetch): the browser refuses a host the sandbox CSP",
      ],
    ];
    for (const [script, network, fetch, exitCode, message] of cases) {
      const result = await run(script, network, fetch);
      expect({ script, exitCode: result.exitCode, stdout: result.stdout }).toEqual({
        script,
        exitCode,
        stdout: "",
      });
      expect(result.stderr).toMatch(
        new RegExp(`^curl: \\(${exitCode}\\) .*${message.replace(/[()]/gu, "\\$&")}`, "u"),
      );
      expect(result.outcome).toBe("failed");
    }
  });
});
