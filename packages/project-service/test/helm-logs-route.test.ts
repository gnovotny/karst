// `GET /__karst/project/logs`: the tail reader over real files, and the route through the real
// gateway and route table, with auth disabled (no table loaded) and enabled. `GET
// /__karst/project/resources`, Helm's other project read, `/__karst/project/replay`, the replay
// control, and `/__karst/project/status`, what a replacement would lose, through the same gateway
// and table.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ProjectBrowserBootstrapV1 } from "@karst/browser-shell/project-bootstrap-protocol";
import { PROJECT_BROWSER_CLIENT_HEADER } from "@karst/browser-shell/project-browser-protocol";
import { ProjectShellAssets } from "@karst/browser-shell/project-shell-assets";
import {
  PROJECT_LOGS_MAX_BYTES,
  PROJECT_LOGS_PATH,
  parseProjectLogsReadV1,
} from "@karst/helm/project-logs-protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PROJECT_ACTIVITY_LOG_RELATIVE_PATH } from "../src/activity.js";
import {
  createProjectBrowserGateway,
  type ProjectGatewayAuth,
} from "../src/project-browser-service.js";
import { createAuthoringEvents } from "../src/authoring-events.js";
import {
  createProjectLogs,
  readProjectLogTail,
  type ProjectLogsRouteV1,
} from "../src/project-logs-route.js";
import { classifyRoute, routeRefusal } from "../src/project-route-gate.js";
import { PROJECT_RESOURCES_PATH, type ProjectResourcesRouteV1 } from "../src/project-resources.js";
import {
  createProjectReplay,
  createProjectReplaySlot,
  type ProjectReplay,
  type ProjectReplayLoad,
  type ProjectReplaySlot,
} from "../src/replay-route.js";
import { PROJECT_REPLAY_PATH, type ReplayViewV1 } from "@karst/chat/replay";
import { parseProjectStatusV1 } from "@karst/helm/project-protocol";
import {
  createProjectStatus,
  PROJECT_STATUS_PATH,
  type ProjectStatusRouteV1,
} from "../src/project-status-route.js";

const ORIGIN = "http://127.0.0.1:4311";
const enc = new TextEncoder();

let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "karst-logs-route-"));
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

let files = 0;
async function logFile(content: string): Promise<string> {
  files += 1;
  const path = join(directory, `activity-${files}.log`);
  await writeFile(path, content);
  return path;
}

describe("the tail read", () => {
  it("answers an absent file as no lines, from its start", async () => {
    expect(await readProjectLogTail(join(directory, "absent.log"), undefined)).toEqual({
      revision: 1,
      lines: [],
      cursor: 0,
      truncated: false,
    });
  });

  it("reads whole lines, then only what follows the cursor", async () => {
    const path = await logFile("one\ntwo\n");
    const first = await readProjectLogTail(path, undefined);
    expect(first).toMatchObject({ lines: ["one", "two"], cursor: 8, truncated: false });
    expect(await readProjectLogTail(path, first.cursor)).toMatchObject({
      lines: [],
      cursor: 8,
      truncated: false,
    });
    await appendFile(path, "three\n");
    expect(await readProjectLogTail(path, first.cursor)).toMatchObject({
      lines: ["three"],
      cursor: 14,
      truncated: false,
    });
  });

  it("holds a line still being appended until its newline, and keeps multi-byte text whole", async () => {
    const path = await logFile("done ✓\npart");
    const read = await readProjectLogTail(path, undefined);
    expect(read.lines).toEqual(["done ✓"]);
    const again = await readProjectLogTail(path, read.cursor);
    expect(again).toMatchObject({ lines: [], cursor: read.cursor, truncated: false });
    await appendFile(path, "ial\n");
    expect((await readProjectLogTail(path, read.cursor)).lines).toEqual(["partial"]);
  });

  it("bounds a read to the tail and drops the line the window opens inside", async () => {
    const path = await logFile("aaaaaaaa\nbbbb\ncccc\n");
    const read = await readProjectLogTail(path, undefined, 12);
    expect(read).toMatchObject({ lines: ["bbbb", "cccc"], cursor: 19, truncated: true });
    // A cursor the bound has left behind reads the same tail and says so.
    expect(await readProjectLogTail(path, 2, 12)).toMatchObject({
      lines: ["bbbb", "cccc"],
      truncated: true,
    });
  });

  it("does not report a skip when the window opens exactly on a line", async () => {
    const path = await logFile("aaaa\nbbbb\n");
    expect(await readProjectLogTail(path, 5)).toMatchObject({ lines: ["bbbb"], truncated: false });
  });

  it("passes a line longer than the bound instead of stalling on it", async () => {
    const path = await logFile(`${"x".repeat(40)}\nnext\n`);
    const passed = await readProjectLogTail(path, 0, 8);
    // The window holds the tail; the long line's end is dropped and the next line arrives.
    expect(passed).toMatchObject({ lines: ["next"], cursor: 46, truncated: true });

    const stuck = await logFile("x".repeat(40));
    const first = await readProjectLogTail(stuck, 0, 8);
    expect(first).toMatchObject({ lines: [], cursor: 40, truncated: true });
    await appendFile(stuck, "yy\nafter\n");
    expect(await readProjectLogTail(stuck, first.cursor, 8)).toMatchObject({
      lines: ["after"],
      truncated: true,
    });
  });

  it("answers the tail for a cursor past the end of the file", async () => {
    const path = await logFile("one\n");
    expect(await readProjectLogTail(path, 999)).toMatchObject({ lines: ["one"], truncated: true });
  });

  it("never reads more than the bound", async () => {
    const path = await logFile(
      "l".repeat(99) + "\n".repeat(1) + "m\n".repeat(PROJECT_LOGS_MAX_BYTES),
    );
    const read = await readProjectLogTail(path, undefined);
    expect(read.lines.join("\n").length).toBeLessThanOrEqual(PROJECT_LOGS_MAX_BYTES);
    expect(read.truncated).toBe(true);
  });
});

function gatewayWith(options: {
  readonly auth?: ProjectGatewayAuth;
  readonly logs?: ProjectLogsRouteV1;
  readonly resources?: ProjectResourcesRouteV1;
  readonly replay?: ProjectReplay;
  readonly slot?: ProjectReplaySlot;
  readonly load?: ProjectReplayLoad;
  readonly status?: ProjectStatusRouteV1;
}) {
  return createProjectBrowserGateway({
    events: createAuthoringEvents(() => undefined),
    browserOrigin: ORIGIN,
    application: {
      async forward() {
        return new Response("application-unavailable", { status: 503 });
      },
    },
    shell: new ProjectShellAssets({
      javascript: enc.encode("globalThis.__projectShell=true;"),
      stylesheet: enc.encode("[inert]{cursor:progress}"),
      uiStylesheet: enc.encode("[data-helm]{display:block}"),
      graphJavascript: enc.encode("export class Graph {}"),
      highlighterJavascript: enc.encode("export async function highlightCode(){return ''}"),
      sansFontLatin: new Uint8Array([1]),
      sansFontLatinExt: new Uint8Array([2]),
      programRuntimeJavascript: enc.encode(
        "export async function mountProgramClient(){return{ok:false,diagnostics:[]}}",
      ),
    }),
    ...(options.auth === undefined ? {} : { auth: options.auth }),
    ...(options.logs === undefined ? {} : { projectLogs: options.logs }),
    ...(options.resources === undefined ? {} : { projectResources: options.resources }),
    ...(options.slot === undefined
      ? options.replay === undefined
        ? {}
        : { projectReplay: { current: () => options.replay } }
      : { projectReplay: options.slot }),
    ...(options.status === undefined ? {} : { projectStatus: options.status }),
    ...(options.load === undefined ? {} : { projectReplayLoad: options.load }),
  });
}

type Gateway = ReturnType<typeof gatewayWith>;

/** The real route table over a session read that answers per cookie. */
function authWithCallers(): ProjectGatewayAuth {
  return {
    handle: async () => new Response(),
    readSession: async (headers: Headers) => {
      const user = /session=([a-z-]+)/u.exec(headers.get("cookie") ?? "")?.[1];
      return user === undefined
        ? null
        : {
            kind: "session",
            userId: user,
            name: "User",
            email: "user@example.test",
            sessionId: `s-${user}`,
            expiresAt: Date.now() + 3_600_000,
            platformRole: user === "plain" ? null : user,
            roles: [],
          };
    },
    mintUserAssertion: () => "minted",
    routeGate: { classifyRoute, routeRefusal },
  } as unknown as ProjectGatewayAuth;
}

function get(path: string, headers: Readonly<Record<string, string>> = {}): Request {
  return new Request(`${ORIGIN}${path}`, {
    headers: { host: new URL(ORIGIN).host, ...headers },
  });
}

/** A page load, which registers the client id a Helm route needs. */
async function registerClient(gateway: Gateway, cookie?: string): Promise<string> {
  const response = await gateway.handle(get("/", cookie === undefined ? {} : { cookie }));
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(await response.text())?.[1];
  if (payload === undefined) throw new Error("the document carries no bootstrap");
  return (JSON.parse(payload) as ProjectBrowserBootstrapV1).browserClientId;
}

describe("the route with auth disabled", () => {
  it("serves a registered client the tail, and then what follows", async () => {
    const root = join(directory, `project-${(files += 1)}`);
    const path = join(root, PROJECT_ACTIVITY_LOG_RELATIVE_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "2026-11-04 10:00:00 revision 1 serving\n");
    const gateway = gatewayWith({ logs: createProjectLogs(root) });
    const headers = { [PROJECT_BROWSER_CLIENT_HEADER]: await registerClient(gateway) };
    const first = await gateway.handle(get(PROJECT_LOGS_PATH, headers));
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    const read = parseProjectLogsReadV1(await first.json());
    expect(read.lines).toEqual(["2026-11-04 10:00:00 revision 1 serving"]);
    await appendFile(path, "2026-11-04 10:00:01 client attached\n");
    const next = await gateway.handle(get(`${PROJECT_LOGS_PATH}?after=${read.cursor}`, headers));
    expect(parseProjectLogsReadV1(await next.json()).lines).toEqual([
      "2026-11-04 10:00:01 client attached",
    ]);
  });

  it("needs a registered client, as Helm's other routes do", async () => {
    const read = vi.fn<ProjectLogsRouteV1["read"]>();
    const response = await gatewayWith({ logs: { read } }).handle(get(PROJECT_LOGS_PATH));
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("project-client-refused");
    expect(read).not.toHaveBeenCalled();
  });

  it("answers 404 where the service keeps no log", async () => {
    const gateway = gatewayWith({});
    const client = await registerClient(gateway);
    const response = await gateway.handle(
      get(PROJECT_LOGS_PATH, { [PROJECT_BROWSER_CLIENT_HEADER]: client }),
    );
    expect(response.status).toBe(404);
  });
});

describe("the route with auth enabled", () => {
  async function served() {
    const root = join(directory, `project-${(files += 1)}`);
    const path = join(root, PROJECT_ACTIVITY_LOG_RELATIVE_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "2026-11-04 10:00:00 revision 1 serving\n");
    const logs = createProjectLogs(root);
    const read = vi.fn(logs.read);
    const gateway = gatewayWith({ auth: authWithCallers(), logs: { read } });
    return { gateway, read, path };
  }

  it("needs a signed-in caller: 401 KST_SIGN_IN_REQUIRED, and the log is not read", async () => {
    const { gateway, read } = await served();
    const response = await gateway.handle(get(PROJECT_LOGS_PATH));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "KST_SIGN_IN_REQUIRED" });
    expect(read).not.toHaveBeenCalled();
  });

  it("needs the author role: 403 KST_ROLE_REQUIRED with the role, and the log is not read", async () => {
    const { gateway, read } = await served();
    const response = await gateway.handle(get(PROJECT_LOGS_PATH, { cookie: "session=plain" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: "KST_ROLE_REQUIRED",
      repair: { params: { role: "author" } },
    });
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["author", "admin"])("serves %s the tail, and then what follows", async (role) => {
    const { gateway, path } = await served();
    const cookie = `session=${role}`;
    const client = await registerClient(gateway, cookie);
    const headers = { cookie, [PROJECT_BROWSER_CLIENT_HEADER]: client };
    const first = await gateway.handle(get(PROJECT_LOGS_PATH, headers));
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    const read = parseProjectLogsReadV1(await first.json());
    expect(read.lines).toEqual(["2026-11-04 10:00:00 revision 1 serving"]);
    await appendFile(path, "2026-11-04 10:00:01 client attached\n");
    const next = await gateway.handle(get(`${PROJECT_LOGS_PATH}?after=${read.cursor}`, headers));
    expect(parseProjectLogsReadV1(await next.json()).lines).toEqual([
      "2026-11-04 10:00:01 client attached",
    ]);
  });

  it("needs a registered client, as Helm's other routes do", async () => {
    const { gateway, read } = await served();
    const response = await gateway.handle(get(PROJECT_LOGS_PATH, { cookie: "session=author" }));
    expect(response.status).toBe(403);
    expect(await response.text()).toBe("project-client-refused");
    expect(read).not.toHaveBeenCalled();
  });

  it("reads only: another method or a bad cursor reads nothing", async () => {
    const { gateway, read } = await served();
    const cookie = "session=author";
    const client = await registerClient(gateway, cookie);
    const headers = { cookie, [PROJECT_BROWSER_CLIENT_HEADER]: client };
    const posted = await gateway.handle(
      new Request(`${ORIGIN}${PROJECT_LOGS_PATH}`, {
        method: "POST",
        headers: { host: new URL(ORIGIN).host, origin: ORIGIN, ...headers },
        body: "{}",
      }),
    );
    expect(posted.status).toBe(405);
    for (const query of ["?after=-1", "?after=x", "?after=1&after=2", "?path=/etc/passwd"]) {
      const response = await gateway.handle(get(`${PROJECT_LOGS_PATH}${query}`, headers));
      expect([query, response.status]).toEqual([query, 400]);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("answers a log it cannot read as coded KST_PROJECT_HOST_OPERATION_FAILED, never as no lines", async () => {
    const root = join(directory, `project-${(files += 1)}`);
    // A directory opens, and its read fails.
    await mkdir(join(root, PROJECT_ACTIVITY_LOG_RELATIVE_PATH), { recursive: true });
    const gateway = gatewayWith({ auth: authWithCallers(), logs: createProjectLogs(root) });
    const cookie = "session=author";
    const client = await registerClient(gateway, cookie);
    const response = await gateway.handle(
      get(PROJECT_LOGS_PATH, { cookie, [PROJECT_BROWSER_CLIENT_HEADER]: client }),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
      fault: "system",
    });
  });

  it("answers 404 where the service keeps no log", async () => {
    const gateway = gatewayWith({ auth: authWithCallers() });
    const cookie = "session=author";
    const client = await registerClient(gateway, cookie);
    const response = await gateway.handle(
      get(PROJECT_LOGS_PATH, { cookie, [PROJECT_BROWSER_CLIENT_HEADER]: client }),
    );
    expect(response.status).toBe(404);
  });
});

describe("the Resources route", () => {
  const SAMPLE = {
    at: 1,
    runtime: "node",
    machine: {
      logicalCores: 2,
      cpuPercent: { missing: "measuring" },
      memory: { value: { usedBytes: 1, totalBytes: 2, source: "linux" }, at: 1 },
    },
    processes: [],
  } as const;

  it("serves a registered client the sampler's sample, never cached, and reads only on GET with no query", async () => {
    const read = vi.fn(async () => SAMPLE);
    const gateway = gatewayWith({ resources: { read } });
    const headers = { [PROJECT_BROWSER_CLIENT_HEADER]: await registerClient(gateway) };
    const response = await gateway.handle(get(PROJECT_RESOURCES_PATH, headers));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual(SAMPLE);
    expect((await gateway.handle(get(`${PROJECT_RESOURCES_PATH}?x=1`, headers))).status).toBe(400);
    const posted = await gateway.handle(
      new Request(`${ORIGIN}${PROJECT_RESOURCES_PATH}`, {
        method: "POST",
        headers: { host: new URL(ORIGIN).host, origin: ORIGIN, ...headers },
      }),
    );
    expect(posted.status).toBe(405);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("needs a registered client, and answers 404 where the service samples nothing (karstbox)", async () => {
    const read = vi.fn(async () => SAMPLE);
    expect(
      (await gatewayWith({ resources: { read } }).handle(get(PROJECT_RESOURCES_PATH))).status,
    ).toBe(403);
    expect(read).not.toHaveBeenCalled();
    const gateway = gatewayWith({});
    const client = await registerClient(gateway);
    const response = await gateway.handle(
      get(PROJECT_RESOURCES_PATH, { [PROJECT_BROWSER_CLIENT_HEADER]: client }),
    );
    expect(response.status).toBe(404);
  });

  it("with auth enabled needs the author role, as Logs does", async () => {
    const read = vi.fn(async () => SAMPLE);
    const gateway = gatewayWith({ auth: authWithCallers(), resources: { read } });
    const refused = await gateway.handle(get(PROJECT_RESOURCES_PATH, { cookie: "session=plain" }));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "KST_ROLE_REQUIRED" });
    const cookie = "session=author";
    const client = await registerClient(gateway, cookie);
    const served = await gateway.handle(
      get(PROJECT_RESOURCES_PATH, { cookie, [PROJECT_BROWSER_CLIENT_HEADER]: client }),
    );
    expect(served.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("the replay control route", () => {
  const replay = () =>
    createProjectReplay(
      {
        scenario: {
          start: { starter: "empty" },
          turns: [{ prompt: "p", messages: [{ calls: [{ id: "t1.s1", tool: "get_guidance" }] }] }],
        },
      },
      join(directory, "replay.ndjson"),
    );

  it("serves a registered client the view and its commands; where no replay runs a read is 204 and a command 404", async () => {
    const served = replay();
    const gateway = gatewayWith({ replay: served });
    expect((await gateway.handle(get(PROJECT_REPLAY_PATH))).status).toBe(403);
    const client = await registerClient(gateway);
    const headers = { [PROJECT_BROWSER_CLIENT_HEADER]: client };
    const viewed = await gateway.handle(get(PROJECT_REPLAY_PATH, headers));
    expect(viewed.status).toBe(200);
    expect(((await viewed.json()) as ReplayViewV1).calls.map(({ id }) => id)).toEqual(["t1.s1"]);
    const posted = await gateway.handle(
      new Request(`${ORIGIN}${PROJECT_REPLAY_PATH}`, {
        method: "POST",
        headers: {
          host: new URL(ORIGIN).host,
          origin: ORIGIN,
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify({ loadId: served.view().loadId, paused: true }),
      }),
    );
    expect(posted.status).toBe(200);
    expect(((await posted.json()) as ReplayViewV1).state.paused).toBe(true);

    const none = gatewayWith({});
    const noneClient = await registerClient(none);
    const answered = await none.handle(
      get(PROJECT_REPLAY_PATH, { [PROJECT_BROWSER_CLIENT_HEADER]: noneClient }),
    );
    // Every Helm reads it at load: no replay is no error.
    expect(answered.status).toBe(204);
    const commanded = await none.handle(
      new Request(`${ORIGIN}${PROJECT_REPLAY_PATH}`, {
        method: "POST",
        headers: {
          host: new URL(ORIGIN).host,
          origin: ORIGIN,
          "content-type": "application/json",
          [PROJECT_BROWSER_CLIENT_HEADER]: noneClient,
        },
        body: JSON.stringify({ paused: true }),
      }),
    );
    expect(commanded.status).toBe(404);
    expect(await commanded.text()).toBe("project-replay-unavailable");
  });

  it("reads the replay slot per request: empty, a read is 204; after a load, the loaded replay's view", async () => {
    const slot = createProjectReplaySlot(directory, undefined);
    const gateway = gatewayWith({ slot });
    const client = await registerClient(gateway);
    const headers = { [PROJECT_BROWSER_CLIENT_HEADER]: client };
    expect((await gateway.handle(get(PROJECT_REPLAY_PATH, headers))).status).toBe(204);
    expect(
      await slot.load({
        scenario: {
          start: { starter: "empty" },
          turns: [{ prompt: "p", messages: [{ text: "done" }] }],
        },
      }),
    ).toHaveProperty("replay");
    const viewed = await gateway.handle(get(PROJECT_REPLAY_PATH, headers));
    expect(viewed.status).toBe(200);
    expect(((await viewed.json()) as ReplayViewV1).prompts).toEqual(["p"]);
    slot.close();
  });

  it("takes the page's load whether or not a replay is served, from a registered client only", async () => {
    const asked: unknown[] = [];
    const load: ProjectReplayLoad = async (request) => {
      asked.push(request);
      return { revision: 1, outcome: "loaded" };
    };
    const gateway = gatewayWith({ load });
    const file = {
      scenario: {
        start: { starter: "empty" },
        turns: [{ prompt: "p", messages: [{ text: "done" }] }],
      },
      options: {},
    };
    const post = (headers: Readonly<Record<string, string>>) =>
      gateway.handle(
        new Request(`${ORIGIN}${PROJECT_REPLAY_PATH}`, {
          method: "POST",
          headers: {
            host: new URL(ORIGIN).host,
            origin: ORIGIN,
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify({ load: { file, confirmed: false } }),
        }),
      );
    const refused = await post({});
    expect(refused.status).toBe(403);
    expect(await refused.text()).toBe("project-client-refused");
    expect(asked).toEqual([]);
    const client = await registerClient(gateway);
    const loaded = await post({ [PROJECT_BROWSER_CLIENT_HEADER]: client });
    expect(loaded.status).toBe(200);
    expect(await loaded.json()).toEqual({ revision: 1, outcome: "loaded" });
    expect(asked).toEqual([{ file, confirmed: false }]);
  });

  it("with auth enabled needs the author role", async () => {
    const gateway = gatewayWith({ auth: authWithCallers(), replay: replay() });
    const refused = await gateway.handle(get(PROJECT_REPLAY_PATH, { cookie: "session=plain" }));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "KST_ROLE_REQUIRED" });
    const cookie = "session=author";
    const client = await registerClient(gateway, cookie);
    const served = await gateway.handle(
      get(PROJECT_REPLAY_PATH, { cookie, [PROJECT_BROWSER_CLIENT_HEADER]: client }),
    );
    expect(served.status).toBe(200);
  });
});

describe("the project status route", () => {
  async function environment(text?: string): Promise<string> {
    const path = join(directory, `env-${(files += 1)}`, ".env");
    if (text !== undefined) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text);
    }
    return path;
  }

  it("counts the environment file's entries, malformed lines included, and none without the file", async () => {
    const none = async () => false;
    const read = async (text?: string) =>
      (
        await createProjectStatus({
          retention: none,
          environmentPath: await environment(text),
          conversations: async () => "none",
          starter: () => null,
        }).read()
      ).envKeys;
    expect(await read()).toBe(0);
    expect(await read("")).toBe(0);
    expect(await read("# a comment\n\n")).toBe(0);
    expect(await read("API_KEY=1\n# note\nPUBLIC_NAME=x\n")).toBe(2);
    // A line that is not an entry is still something the person wrote.
    expect(await read("not an entry\n")).toBe(1);
  });

  it("reports an app database of any kind the project retains", async () => {
    const environmentPath = await environment();
    for (const kind of ["sqlite", "pglite", "postgres-managed"] as const) {
      const asked: string[] = [];
      const status = createProjectStatus({
        retention: async (each) => {
          asked.push(each);
          return each === kind;
        },
        environmentPath,
        conversations: async () => "none",
        starter: () => "Default",
      });
      expect(await status.read()).toEqual({
        revision: 3,
        appDatabase: true,
        envKeys: 0,
        conversations: "none",
        starter: "Default",
      });
      expect(asked).toContain(kind);
    }
    expect(
      await createProjectStatus({
        retention: async () => false,
        environmentPath,
        conversations: async () => "replay",
        starter: () => null,
      }).read(),
    ).toEqual({
      revision: 3,
      appDatabase: false,
      envKeys: 0,
      conversations: "replay",
      starter: null,
    });
  });

  it("serves a registered client the status on GET only, never cached, and 404s where there is none", async () => {
    const read = vi.fn(
      async () =>
        ({
          revision: 3,
          appDatabase: true,
          envKeys: 2,
          conversations: "other",
          starter: "Default",
        }) as const,
    );
    const gateway = gatewayWith({ status: { read } });
    expect((await gateway.handle(get(PROJECT_STATUS_PATH))).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
    const headers = { [PROJECT_BROWSER_CLIENT_HEADER]: await registerClient(gateway) };
    const response = await gateway.handle(get(PROJECT_STATUS_PATH, headers));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(parseProjectStatusV1(await response.json())).toEqual({
      revision: 3,
      appDatabase: true,
      envKeys: 2,
      conversations: "other",
      starter: "Default",
    });
    const posted = await gateway.handle(
      new Request(`${ORIGIN}${PROJECT_STATUS_PATH}`, {
        method: "POST",
        headers: { host: new URL(ORIGIN).host, origin: ORIGIN, ...headers },
      }),
    );
    expect(posted.status).toBe(405);
    expect(read).toHaveBeenCalledTimes(1);
    const none = gatewayWith({});
    const answered = await none.handle(
      get(PROJECT_STATUS_PATH, { [PROJECT_BROWSER_CLIENT_HEADER]: await registerClient(none) }),
    );
    expect(answered.status).toBe(404);
  });

  it("with auth enabled needs the author role", async () => {
    const read = vi.fn(
      async () =>
        ({
          revision: 3,
          appDatabase: false,
          envKeys: 0,
          conversations: "none",
          starter: null,
        }) as const,
    );
    const gateway = gatewayWith({ auth: authWithCallers(), status: { read } });
    const refused = await gateway.handle(get(PROJECT_STATUS_PATH, { cookie: "session=plain" }));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "KST_ROLE_REQUIRED" });
    expect(read).not.toHaveBeenCalled();
    const cookie = "session=author";
    const client = await registerClient(gateway, cookie);
    const served = await gateway.handle(
      get(PROJECT_STATUS_PATH, { cookie, [PROJECT_BROWSER_CLIENT_HEADER]: client }),
    );
    expect(served.status).toBe(200);
  });
});
