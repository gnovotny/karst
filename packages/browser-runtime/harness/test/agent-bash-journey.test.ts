// The agent's `bash` tool in the service process on the browser image (plan `agent-bash-protocol` P01, P02 and
// Gate P's network part), through the agent driver's MCP tool calls over agent.sock. One harness
// (one Chrome) for the file; each case starts its own service process run, because the agent network settings
// are startup-bound, over the history-sourced starter the earlier cases left. What lower layers
// cannot show:
// - the first `bash` call loads just-bash's Node build in browser-node and runs `rg`, `jq` and
//   `sed -i`, whose edit lands and is served; `gzip` and `zcat` fail with browser-node's KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE;
// - under `"allowlist"`, a listed GET reaches the page's `fetch` under the sandbox CSP, a redirect
//   is refused there, and an unlisted URL or a POST never reaches it;
// - under `"full"`, the page follows a redirect and refuses one curl does not follow
//   (`--max-redirs 0`; just-bash's curl follows by default); a CSP or CORS refusal is curl's
//   `page-fetch-failed` error;
// The CSP-permitted host is a local HTTP server that Chrome resolves `page.test` to, listed in the
// sandbox CSP; nothing reaches the internet.
// - karstbox's configuration comes from the starter bundle or the override: Helm's commands
//   refuse KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY, the agent's bash and source_edit do not reach the file, a process's filesystem
//   calls refuse EROFS, and a same-process restart runs on the same bytes;
// - Gate P: under `agent.networkRelay` with a loopback relay that admits any host, `curl` reaches
//   a host outside the CSP (a local HTTP server) over the relay; `https:` reaches the relay too.
// - photo search: the service process's `photo_search` and `photo_use` reach the page's photo route
//   (`src/photo-route.ts`, with a fake Unsplash behind it), which `curl` and a start that did not ask
//   for it do not.
// The P02 responsiveness measurement runs only under `KARST_RECORD_MEASUREMENTS=1`.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ensureImage } from "../../src/image.js";
import { PhotoCallLimit, photoRoute } from "../../src/photo-route.js";
import { harnessStarterConfiguration, openHarness, type Harness } from "../src/harness.js";
import { startWispRelay, type WispRelay } from "../src/wisp-relay.js";
import { bundleAgentDriver } from "../scripts/agent-driver-bundle.mjs";
import { expected113 } from "./expected-headers.js";
import { shownIn } from "./starter-page.js";

const MEASURE = process.env.KARST_RECORD_MEASUREMENTS === "1";
/** A host the sandbox CSP admits, which Chrome resolves to the local server. */
const PAGE_HOST = "page.test";
/** Resolves to the local server too, but the sandbox CSP does not list it: a CSP regression would reach it. */
const CSP_BLOCKED_HOST = "csp-blocked.test";
/** A host outside the sandbox CSP, reached only over the relay. */
const OUTSIDE = "outside.test";
const PHOTO_KEY = "test-access-key-never-shown";
/** What the photo route sent to its fake Unsplash, as paths. */
const unsplashCalls: string[] = [];
/** `hi\n`, gzip-compressed. */
const GZIP_HI = "H4sIAAAAAAAAA8vI5AIAenpv7QMAAAA=";

interface BashRow {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly truncated: boolean;
  readonly edit?: { readonly status: string };
  readonly discardedPaths?: readonly string[];
}
interface BashResult {
  readonly outcome: string;
  readonly rows: readonly [BashRow];
}

let harness: Harness;
let relay: WispRelay;
let server: Server;
let driver: string;
let imageVersion: string;
let starterConfiguration: Record<string, unknown> & { agent: Record<string, unknown> };
/** `http://page.test:<port>/agent`, the CSP-permitted paths. */
let routed: string;
let cspBlocked: string;
/** Requests the local server answered for the page host, as `METHOD path`. */
const pageFetched: string[] = [];
/** Requests the local server answered for the host outside the CSP, as `METHOD host path`. */
const outsideServed: string[] = [];
/** The heading the accepted starter shows (null: the empty starter's page); the first case's edit sets it. */
let heading: string | null = null;

const edit = <T>(input: unknown) => harness.run<T>("phase-c-c4-edit.js", input);
const preview = () => harness.page.frameLocator("#sandbox").frameLocator("#karst-c4-preview");
const bash = (script: string) =>
  edit<BashResult>({ action: "tool", tool: "bash", toolArguments: { script } });
/** The `name=<exit>` lines a script printed after each command. */
const exits = (stdout: string) =>
  Object.fromEntries(
    [...stdout.matchAll(/^(\w+)=(\d+)$/gmu)].map((match) => [match[1], Number(match[2])]),
  );

/** One request to the gateway, as Helm's shell sends it: the page's own client id, once the service answers. */
const gateway = (path: string, method: string, headers: Record<string, string>, body?: string) =>
  edit<{ status: number; body: string }>({
    action: "request",
    previewOrigin: harness.origins.preview,
    path,
    method,
    headers,
    ...(body === undefined ? {} : { body }),
  });

interface SettingRow {
  readonly path: string;
  readonly written: unknown;
  readonly running: unknown;
  readonly unavailable?: string;
}
interface ConfigurationReply {
  readonly status: number;
  readonly reply: {
    readonly digest: string;
    readonly text: string;
    readonly drift: { readonly state: string };
    readonly settings: readonly SettingRow[];
    readonly diagnostics?: readonly { readonly code: string }[];
  };
}

/** One command on Helm's configuration route. */
async function configurationCommand(command: unknown): Promise<ConfigurationReply> {
  const shell = await gateway("/", "GET", { accept: "text/html" });
  const client = /"browserClientId"\s*:\s*"([^"]+)"/u.exec(shell.body)?.[1];
  expect(client, shell.body.slice(0, 512)).toBeDefined();
  const served = await gateway(
    "/__karst/configuration/commands",
    "POST",
    {
      "x-karst-project-client": client!,
      origin: harness.origins.preview,
      "content-type": "application/json",
    },
    JSON.stringify(command),
  );
  return { status: served.status, reply: JSON.parse(served.body) as ConfigurationReply["reply"] };
}

/**
 * The running configuration refuses every change and a same-process restart, the one path that reads
 * the file again without writing it first, runs on the same bytes.
 */
async function assertConfigurationFixed(): Promise<void> {
  const { reply: before } = await configurationCommand({ kind: "status" });
  expect(before.drift).toEqual({ state: "current" });
  // The whole file is read only, so no row carries a reason of its own.
  expect(before.settings.every((row) => row.unavailable === undefined)).toBe(true);
  for (const command of [
    {
      kind: "set",
      basis: before.digest,
      changes: [{ path: "packages.approval", value: "explicit" }],
    },
    { kind: "replace", basis: before.digest, text: before.text.replace("sqlite", "pglite") },
  ]) {
    const refused = await configurationCommand(command);
    expect(refused.status, JSON.stringify(refused)).toBe(409);
    expect(refused.reply.diagnostics?.[0]?.code).toBe(
      "KST_BROWSER_RUNTIME_CONFIGURATION_READ_ONLY",
    );
  }

  const write = await bash("echo '{}' > karst.config.json");
  expect(write.rows[0].exitCode, JSON.stringify(write)).not.toBe(0);
  expect(write.rows[0].stderr).toContain(
    "EACCES: permission denied, write '/project/karst.config.json'",
  );
  const removal = await bash("rm karst.config.json");
  expect(removal.rows[0].exitCode, JSON.stringify(removal)).not.toBe(0);
  expect(
    await edit<{ outcome: string }>({
      action: "write",
      files: [{ path: "karst.config.json", source: "{}\n" }],
    }).then(
      (result) => result.outcome,
      (error: unknown) => String(error),
    ),
  ).toBe("refused");

  // A process on the runtime's filesystem, as project server code is.
  expect(await edit({ action: "mutate", path: "karst.config.json" })).toEqual({
    write: "EROFS",
    append: "EROFS",
    update: "EROFS",
    renameOver: "EROFS",
    copyOver: "EROFS",
    renameAway: "EROFS",
    unlink: "EROFS",
    chmod: "EROFS",
    utimes: "EROFS",
  });
  expect(await edit({ action: "file", path: "karst.config.json" })).toEqual({ text: before.text });

  await edit({ action: "detach" });
  await edit({ action: "lines" });
  const shell = await gateway("/", "GET", { accept: "text/html" });
  const client = /"browserClientId"\s*:\s*"([^"]+)"/u.exec(shell.body)?.[1];
  const restart = await gateway(
    "/__karst/project/restart",
    "POST",
    {
      "x-karst-project-client": client!,
      origin: harness.origins.preview,
      "content-type": "application/json",
    },
    JSON.stringify({ endRuns: false }),
  );
  expect(restart.status, restart.body).toBe(202);
  const seen: string[] = [];
  await expect
    .poll(
      async () => {
        const { lines } = await edit<{ lines: { line: string }[] }>({ action: "lines" });
        seen.push(...lines.map((entry) => entry.line));
        return seen.includes("service: restarting") && seen.includes("service: running");
      },
      { timeout: 180_000, interval: 500 },
    )
    .toBe(true);
  const { reply: after } = await configurationCommand({ kind: "status" });
  expect(after.text).toBe(before.text);
  expect(after.settings.map(({ path, written, running }) => [path, written, running])).toEqual(
    before.settings.map(({ path, written, running }) => [path, written, running]),
  );
}

/**
 * The site's photo route on the page's origin, as the karstbox Worker serves it. The local origin
 * server has no Worker, so Playwright hands it the page's requests, after the page's CSP admitted them.
 */
async function servePhotoRoute(): Promise<void> {
  const rows = new Map<string, unknown>();
  const limit = new PhotoCallLimit({
    storage: {
      kv: { get: (name) => rows.get(name), put: (name, value) => void rows.set(name, value) },
    },
  });
  const route = photoRoute(
    {
      UNSPLASH_ACCESS_KEY: PHOTO_KEY,
      PHOTO_CALLS: { idFromName: (name) => name, get: () => limit },
    },
    async (request) => {
      const { pathname } = new URL(request.url);
      unsplashCalls.push(pathname);
      return Response.json({
        results: [
          {
            id: "p1",
            width: 4000,
            height: 3000,
            alt_description: "a red door",
            user: { name: "Ada", links: { html: "https://unsplash.com/@ada" } },
            urls: { regular: "https://images.unsplash.com/photo-1?ixid=abc" },
            links: { download_location: "https://api.unsplash.com/photos/p1/download?ixid=abc" },
          },
        ],
      });
    },
  )!;
  await harness.page.route(`${harness.origins.sandbox}/host/photos/**`, async (handled) => {
    const request = handled.request();
    const { origin } = await request.allHeaders();
    const answer = await route(
      new Request(request.url(), {
        method: request.method(),
        headers: origin === undefined ? {} : { origin },
        body: request.postData(),
      }),
    );
    await handled.fulfill({
      status: answer.status,
      headers: Object.fromEntries(answer.headers),
      body: Buffer.from(await answer.arrayBuffer()),
    });
  });
}

/** One service process run over `agent`'s network settings, with the driver attached; stopped after `body`. */
async function withRun(
  agent: Record<string, unknown>,
  body: () => Promise<void>,
  network?: { wisp: { url: string } },
  photoSearch?: boolean,
): Promise<void> {
  const configuration = {
    ...starterConfiguration,
    agent: { ...starterConfiguration.agent, protocols: ["bash", "patch", "source-edit"], ...agent },
  };
  let started = false;
  try {
    await edit({
      action: "start",
      imageVersion,
      previewOrigin: harness.origins.preview,
      driver,
      workspaceFiles: { "karst.config.json": `${JSON.stringify(configuration, null, 2)}\n` },
      ...(network === undefined ? {} : { network }),
      ...(photoSearch === undefined ? {} : { photoSearch }),
    });
    started = true;
    await shownIn(preview(), heading).waitFor({ state: "visible", timeout: 180_000 });
    await body();
  } catch (error) {
    const serviceLines = started
      ? await edit<{ lines: { line: string }[] }>({ action: "lines" }).then(
          (row) => row.lines.map((entry) => entry.line).slice(-60),
          (failure: unknown) => String(failure),
        )
      : null;
    console.error(
      "AGENT_BASH_JOURNEY_FAILURE",
      JSON.stringify({
        error: error instanceof Error ? error.stack : String(error),
        serviceLines,
        log: harness.log.slice(-40),
      }),
    );
    throw error;
  } finally {
    if (started) expect(await edit({ action: "stop" })).toEqual({ stopped: true });
  }
}

describe("agent bash in the service process", () => {
  beforeAll(async () => {
    const image = await ensureImage();
    imageVersion = image.boot.version;
    starterConfiguration = (await harnessStarterConfiguration(
      image,
    )) as typeof starterConfiguration;
    driver = await bundleAgentDriver();
    // One server: the page host's answers carry CORS except /agent/nocors; the outside host's need none.
    server = createServer((request, response) => {
      const host = request.headers.host?.replace(/:\d+$/u, "");
      if (host === PAGE_HOST) {
        pageFetched.push(`${request.method} ${request.url}`);
        const cors = request.url === "/agent/nocors" ? {} : { "access-control-allow-origin": "*" };
        if (request.url === "/agent/moved") {
          response.writeHead(302, { ...cors, location: "/agent/ok" }).end();
          return;
        }
        response
          .writeHead(200, { ...cors, "content-type": "text/plain" })
          .end(`page ${request.url}\n`);
        return;
      }
      outsideServed.push(`${request.method} ${request.headers.host} ${request.url}`);
      if (request.url === "/moved") {
        response.writeHead(302, { location: "/hello" }).end();
        return;
      }
      response
        .writeHead(200, { "content-type": "text/plain" })
        .end(`outside ${request.method} ${request.url}\n`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    routed = `http://${PAGE_HOST}:${port}/agent`;
    cspBlocked = `http://${CSP_BLOCKED_HOST}:${port}/blocked`;
    // The open local relay (P04's operator option): every host is admitted and goes to the local server.
    relay = await startWispRelay({
      admit: () => true,
      forward: () => ({ host: "127.0.0.1", port }),
    });
    const connect = { wisp: relay.origin, providers: [`http://${PAGE_HOST}:${port}`] };
    harness = await openHarness({
      expected: (origins) => expected113(origins, connect),
      connect,
      image: true,
      args: [`--host-resolver-rules=MAP ${PAGE_HOST} 127.0.0.1, MAP ${CSP_BLOCKED_HOST} 127.0.0.1`],
    });
    await servePhotoRoute();
  }, 600_000);

  afterAll(async () => {
    try {
      await harness?.close();
    } finally {
      await relay?.close();
      await new Promise<void>((resolve) =>
        server === undefined ? resolve() : server.close(() => resolve()),
      );
    }
  }, 120_000);

  it("loads just-bash on the first call, lands a sed edit, enforces the allowlist through the page, and keeps the configuration fixed", async () => {
    await withRun({ network: "allowlist", networkAllow: [`${routed}/`] }, async () => {
      const first = await bash(
        "rg -n min-h-screen src; jq -n '[1,2,3] | add'; jq -r type /app/application.json",
      );
      expect(first.rows[0], JSON.stringify(first)).toMatchObject({ exitCode: 0, stderr: "" });
      expect(first.rows[0].stdout).toMatch(
        /^src\/routes\/index\.tsx:\d+:.*min-h-screen.*\n6\nobject\n$/u,
      );

      const edited = await bash("sed -i 's| />|>BASHED</main>|' src/routes/index.tsx");
      expect(edited.rows[0], JSON.stringify(edited)).toMatchObject({
        exitCode: 0,
        edit: { status: "saved" },
      });
      heading = "BASHED";
      await preview()
        .getByText(heading, { exact: true })
        .waitFor({ state: "visible", timeout: 120_000 });

      // browser-node's node:zlib refuses; nothing reaches /project, so nothing is submitted.
      const zlib = await bash(
        `echo hi | gzip > /tmp/hi.gz; echo gzip=$?; echo ${GZIP_HI} | base64 -d > /tmp/z.gz; zcat /tmp/z.gz; echo zcat=$?`,
      );
      expect(exits(zlib.rows[0].stdout), JSON.stringify(zlib)).toEqual({
        gzip: expect.any(Number),
        zcat: expect.any(Number),
      });
      expect(exits(zlib.rows[0].stdout).gzip).not.toBe(0);
      expect(exits(zlib.rows[0].stdout).zcat).not.toBe(0);
      expect(
        zlib.rows[0].stderr.match(/KST_BROWSER_RUNTIME_NODE_API_UNAVAILABLE/gu),
        zlib.rows[0].stderr,
      ).toHaveLength(2);

      pageFetched.length = 0;
      const network = await bash(
        [
          `curl -sS ${routed}/ok; echo get=$?`,
          `curl -sS ${routed}/moved; echo redirect=$?`,
          `curl -sS ${routed}-elsewhere; echo url=$?`,
          `curl -sS -X POST -d x ${routed}/ok; echo method=$?`,
        ].join("\n"),
      );
      const row = network.rows[0];
      expect(exits(row.stdout), JSON.stringify(row)).toEqual({
        get: 0,
        redirect: 1,
        url: 7,
        method: 3,
      });
      expect(row.stdout).toContain("page /agent/ok\n");
      expect(row.stderr).toContain('redirects are refused under agent.network "allowlist"');
      expect(row.stderr).toContain(
        `Network access denied: URL not under an agent.networkAllow prefix: ${routed}-elsewhere`,
      );
      expect(row.stderr).toContain("HTTP method 'POST' not allowed");
      // The refused redirect was the page's own; the unlisted URL and the POST never reached it.
      expect(pageFetched).toEqual(["GET /agent/ok", "GET /agent/moved"]);

      await assertConfigurationFixed();
    });
  }, 600_000);

  it("under full, follows a redirect through the page and reports CSP and CORS refusals as page-fetch-failed", async () => {
    await withRun({ network: "full" }, async () => {
      // The override landed on the read-only file: nothing of the run before it stayed.
      const { reply } = await configurationCommand({ kind: "status" });
      expect(reply.settings.find((row) => row.path === "agent.network")).toMatchObject({
        written: "full",
        running: "full",
      });

      pageFetched.length = 0;
      const network = await bash(
        [
          `curl -sS ${routed}/moved; echo follow=$?`,
          `curl -sS --max-redirs 0 ${routed}/moved; echo nofollow=$?`,
          `curl -sS ${cspBlocked}; echo csp=$?`,
          `curl -sS ${routed}/nocors; echo cors=$?`,
        ].join("\n"),
      );
      const row = network.rows[0];
      expect(exits(row.stdout), JSON.stringify(row)).toEqual({
        follow: 0,
        nofollow: 1,
        csp: 1,
        cors: 1,
      });
      expect(row.stdout).toContain("page /agent/ok\n");
      expect(row.stderr).toContain("redirects are refused when not following them");
      expect(
        row.stderr.match(/page-fetch-failed/gu)?.length ?? 0,
        row.stderr,
      ).toBeGreaterThanOrEqual(2);
      expect(row.stderr).toContain(cspBlocked);
      // The CSP refusal never left the browser (the blocked host resolves to the local server, which
      // never saw it); the CORS one reached the server and was withheld.
      expect(outsideServed.filter((line) => line.includes(CSP_BLOCKED_HOST))).toEqual([]);
      expect(pageFetched).toEqual([
        "GET /agent/moved",
        "GET /agent/ok",
        "GET /agent/moved",
        "GET /agent/nocors",
      ]);
    });
  }, 600_000);

  it("Gate P: under agent.networkRelay, curl reaches a host outside the CSP over an open relay", async () => {
    await withRun(
      { network: "full", networkRelay: true },
      async () => {
        outsideServed.length = 0;
        const before = relay.connects.length;
        const network = await bash(
          [
            `curl -sS http://${OUTSIDE}/hello; echo http=$?`,
            `curl -sS -L http://${OUTSIDE}/moved; echo redirect=$?`,
            `curl -sS https://${OUTSIDE}/hello; echo https=$?`,
          ].join("\n"),
        );
        const row = network.rows[0];
        expect(exits(row.stdout), JSON.stringify(row)).toMatchObject({ http: 0, redirect: 0 });
        expect(row.stdout).toContain("outside GET /hello\n");
        // TLS is end to end: the local server cannot answer the guest's handshake.
        expect(exits(row.stdout).https).not.toBe(0);
        expect(outsideServed.slice(0, 3)).toEqual([
          `GET ${OUTSIDE} /hello`,
          `GET ${OUTSIDE} /moved`,
          `GET ${OUTSIDE} /hello`,
        ]);
        const connects = relay.connects.slice(before);
        expect(connects.map(({ host, port, admitted }) => ({ host, port, admitted }))).toEqual(
          expect.arrayContaining([
            { host: OUTSIDE, port: 80, admitted: true },
            { host: OUTSIDE, port: 443, admitted: true },
          ]),
        );
        expect(connects.find((entry) => entry.port === 443)?.firstBytes?.slice(0, 2)).toEqual([
          0x16, 0x03,
        ]);
      },
      { wisp: { url: relay.url } },
    );
  }, 600_000);

  it("searches and uses photos through the page's route, which curl does not reach", async () => {
    const photos = (name: string, toolArguments: Record<string, unknown>) =>
      edit<Record<string, unknown>>({ action: "tool", tool: name, toolArguments });
    const search = { query: "red door", count: 3 };
    await withRun(
      { network: "full" },
      async () => {
        const found = await photos("photo_search", search);
        expect(found, JSON.stringify(found)).toMatchObject({
          outcome: "ok",
          photos: [{ id: "p1", description: "a red door", photographer: "Ada" }],
        });
        const used = await photos("photo_use", { ids: ["p1"] });
        expect(used, JSON.stringify(used)).toMatchObject({
          outcome: "ok",
          photos: [
            {
              url: "https://images.unsplash.com/photo-1?ixid=abc",
              photographerUrl: "https://unsplash.com/@ada?utm_source=karst&utm_medium=referral",
            },
          ],
        });
        expect(unsplashCalls).toEqual(["/search/photos", "/photos/p1/download"]);

        const curl = await bash(
          `curl -sS -X POST -d '${JSON.stringify(search)}' ${harness.origins.sandbox}/host/photos/search; echo curl=$?`,
        );
        expect(exits(curl.rows[0].stdout).curl, JSON.stringify(curl)).not.toBe(0);
        expect(unsplashCalls).toHaveLength(2);

        const { lines } = await edit<{ lines: { line: string }[] }>({ action: "lines" });
        expect(JSON.stringify([found, used, lines, harness.log])).not.toContain(PHOTO_KEY);
      },
      undefined,
      true,
    );
    // The route answers, but a start that did not ask has no photo tools.
    await withRun({ network: "full" }, async () => {
      const refused = await photos("photo_search", search).then(
        (answer) => JSON.stringify(answer),
        (error: unknown) => String(error),
      );
      expect(refused).not.toContain("red door");
      expect(unsplashCalls).toHaveLength(2);
    });
  }, 600_000);

  // P02 (design §3.7): another tool call and a Helm route while a script searches every starter file.
  it.runIf(MEASURE)(
    "P02: measures tool-call and Helm-route latency while a search script runs",
    async () => {
      await withRun({ network: "full" }, async () => {
        const now = () => performance.now();
        const timed = async <T>(work: () => Promise<T>) => {
          const start = now();
          const value = await work();
          return { value, ms: now() - start, start };
        };
        const tool = (name: string, args: Record<string, unknown>) =>
          edit<Record<string, unknown>>({
            action: "tool",
            tool: name,
            toolArguments: args,
            parallel: true,
          });
        const page = (path: string, headers: Record<string, string>) =>
          edit<{ status: number; body: string }>({
            action: "request",
            previewOrigin: harness.origins.preview,
            path,
            headers,
          });
        // Helm's routes answer the gateway shell's own client id.
        const shell = await page("/", { accept: "text/html" });
        const client = /"browserClientId"\s*:\s*"([^"]+)"/u.exec(shell.body)?.[1];
        expect(client, shell.body.slice(0, 512)).toBeDefined();
        const helm = () => page("/__karst/settings", { "x-karst-project-client": client! });
        await expect
          .poll(async () => (await helm()).status, { timeout: 120_000, interval: 500 })
          .toBe(200);
        const files = await bash("find . -type f | wc -l; find /guidance -type f | wc -l");
        const once = await timed(() => bash("rg -n . | wc -l"));
        // `rg -n . /guidance` passes 10 MiB through its pipe, past the hardened output limit (KST_BASH_LIMIT_EXCEEDED).
        const guidance = await timed(() => bash("rg -c . /guidance | wc -l"));
        const idle = {
          tool: (await timed(() => tool("source_list", {}))).ms,
          helm: (await timed(helm)).ms,
        };
        // The starter is four files; repeating the search keeps the service process busy long enough to sample.
        const rounds = 8000;
        const script = `for i in $(seq ${rounds}); do rg -n . ; done | wc -l`;
        const long = timed(() => tool("bash", { script }));
        // Two independent samplers, each one request at a time, until the script returns.
        let done = false;
        void long.finally(() => {
          done = true;
        });
        const sample = async (work: () => Promise<unknown>) => {
          const rows: { ms: number; start: number }[] = [];
          while (!done) rows.push(await timed(work));
          return rows;
        };
        const [toolRows, helmRows] = await Promise.all([
          sample(() => tool("source_list", {})),
          sample(async () => {
            const served = await helm();
            expect(served.status).toBe(200);
          }),
        ]);
        const ran = await long;
        expect((ran.value as unknown as BashResult).rows[0].exitCode).toBe(0);
        const within = (rows: { ms: number; start: number }[]) =>
          rows.filter((row) => row.start < ran.start + ran.ms).map((row) => Math.round(row.ms));
        process.stdout.write(
          `AGENT_BASH_P02 ${JSON.stringify({
            imageVersion,
            files: files.rows[0].stdout.trim().split("\n"),
            singleSearchMs: Math.round(once.ms),
            singleSearchLines: once.value.rows[0].stdout.trim(),
            guidanceSearchMs: Math.round(guidance.ms),
            guidanceFilesMatched: guidance.value.rows[0].stdout.trim(),
            longScript: script,
            longScriptMs: Math.round(ran.ms),
            idle: { toolMs: Math.round(idle.tool), helmMs: Math.round(idle.helm) },
            during: {
              tool: within(toolRows),
              helmMaxMs: Math.max(...within(helmRows)),
              helmSamples: within(helmRows).length,
              helmMedianMs: within(helmRows).sort((a, b) => a - b)[
                Math.floor(within(helmRows).length / 2)
              ],
            },
          })}\n`,
        );
      });
    },
    600_000,
  );
});
