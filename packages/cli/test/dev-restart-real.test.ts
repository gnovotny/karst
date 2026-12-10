import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BroadcastChannel } from "node:worker_threads";
import { afterAll, expect, it } from "vitest";
import { nodeProjectRootFileSystem, type ValidatedProjectRoot } from "@karst/project-service";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import {
  startNodeProjectService,
  type NodeProjectServiceDependencies,
  type StartNodeProjectServiceInput,
} from "@karst/project-service/node-project-service";
// The CLI has no Helm or browser-shell dependency; the test reads their protocol by path.
import {
  PROJECT_RESTART_PATH,
  parseProjectLifecycleReplyV1,
} from "../../helm/src/project-protocol.js";
import {
  SECRETS_COMMANDS_PATH,
  parseSecretsReplyV1,
  type SecretsStatusV1,
} from "../../helm/src/secrets-protocol.js";
import { nodeDuplexChannel } from "@karst/os/node";
import { runStartCli } from "../src/project/commands.js";
import { createColors } from "../src/project/dev-output.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../project-service/test/project-dependencies-fixture";

/**
 * Helm's Restart against the real service: `karst start`
 * restarts twice through `POST /__karst/project/restart`; each close ends the PGlite and server
 * host children it started, and the restarted gateway refuses the old page's client, which is
 * what reloads an open page. One `karst start` serves the whole file.
 *
 * Helm's Secrets on the same service: the names an HTTP route handler reads are listed missing. A
 * save of an ordinary name through the secrets route answers names only and applies to the running
 * app: the handler reads the new value with the service and its children as they were. A save of a
 * name only a process start applies answers `restart-required`, and the first restart's app server
 * reads it.
 *
 * An authoring Worker death under a second `karst start`: an open page's feed carries the
 * `restarting` hold before the restart closes the gateway, and the service comes back.
 */

const CLIENT_HEADER = "x-karst-project-client";
const EVENTS_PATH = "/__karst/project/events";

let root: string | undefined;
let deathRoot: string | undefined;
afterAll(async () => {
  for (const folder of [root, deathRoot])
    if (folder !== undefined) await rm(folder, { recursive: true, force: true });
});

const CONFIG = {
  data: { database: { kind: "pglite" } },
  authoring: { nativeFilesystem: true },
  agent: { protocols: ["patch"] },
  routing: { directory: "src/routes", pages: "explicit" },
};
const SECRET_NAME = "KARST_S2_SECRET";
const SECRET = "s2-restart-value";
/** A name the running app takes without a restart. */
const APPLIED_NAME = "APP_S4_SECRET";
const APPLIED = "sk_test_value_1";
/** A value with the two line separators JSON leaves raw: it crosses to the app server whole. */
const SEPARATED_PARTS = ["sk_test_head_2", "sk_test_mid_2", "sk_test_tail_2"] as const;
const SEPARATED = `${SEPARATED_PARTS[0]}\u2028${SEPARATED_PARTS[1]}\u2029${SEPARATED_PARTS[2]}`;

/** Live descendants of this process and their command lines, read from /proc. */
async function descendants(): Promise<ReadonlyMap<number, string>> {
  const parents = new Map<number, number>();
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/u.test(name)) continue;
    try {
      const stat = await readFile(`/proc/${name}/stat`, "utf8");
      // `pid (comm) state ppid ...`; comm may hold spaces and parentheses.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (fields[0] !== "Z") parents.set(Number(name), Number(fields[1]));
    } catch {
      /* exited while listed */
    }
  }
  const found = new Map<number, string>();
  let frontier = [process.pid];
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const [pid, ppid] of parents) {
      if (!frontier.includes(ppid) || found.has(pid)) continue;
      const command = await readFile(`/proc/${String(pid)}/cmdline`, "utf8").catch(() => undefined);
      if (command === undefined) continue;
      found.set(pid, command.replaceAll("\0", " "));
      next.push(pid);
    }
    frontier = next;
  }
  return found;
}

async function startTestProjectService(
  found: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput,
  extra: Partial<NodeProjectServiceDependencies> = {},
) {
  await installTestReleasePackages(found.root);
  const installed = await installTestDependencies(found.root);
  const worker = (extra.boundaryMode ?? process.env.KARST_BOUNDARY_MODE) === "worker";
  return startNodeProjectService(found, input, {
    // A `worker` mode Worker's input is data; it reads the installed dependencies itself.
    ...(worker ? {} : { projectDependencies: installed }),
    installedRuntimePackageRoot: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs:
      TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
    ...extra,
  });
}

/**
 * `karst start` in `root` on `port` until `shutdown()`. `ready(n)` settles once the n-th startup
 * block printed, and fails at once with the cause if the start ends first.
 */
function startKarst(
  root: string,
  port: number,
  extra: Partial<NodeProjectServiceDependencies> = {},
) {
  const errors: string[] = [];
  /** Every line `karst start` printed: activity output included. */
  const output: string[] = [];
  const readyWaiters: (() => void)[] = [];
  let readyCount = 0;
  const readyAt = (count: number) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (readyCount >= count) resolve();
        else readyWaiters.push(check);
      };
      check();
    });
  let shutdown: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    shutdown = resolve;
  });
  const dev = runStartCli(["--port", String(port)], {
    cwd: root,
    projectFs: nodeProjectRootFileSystem,
    controlChannel: nodeDuplexChannel,
    waitForShutdown: () => ({ wait, cancel: () => undefined }),
    startProjectService: (found, input) => startTestProjectService(found, input, extra),
    io: {
      out: (line) => {
        output.push(line);
        if (!line.startsWith("control: ")) return;
        readyCount += 1;
        for (const waiter of readyWaiters.splice(0)) waiter();
      },
      error: (line) => errors.push(line),
    },
    activityOutput: { colors: createColors(false) },
  });
  const startEnded = dev.then((code) => {
    throw new Error(`start exited ${String(code)}: ${errors.join("\n")}`);
  });
  startEnded.catch(() => undefined);
  return {
    dev,
    errors,
    output,
    shutdown: () => shutdown(),
    readyCount: () => readyCount,
    ready: (count: number) => Promise.race([readyAt(count), startEnded]),
  };
}

it(
  "restarts twice on the same port, leaves no child behind and refuses the old page's client",
  { timeout: 300_000 },
  async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "karst-dev-restart-real-")));
    await writeFile(join(root, "karst.config.json"), `${JSON.stringify(CONFIG)}\n`);
    await mkdir(join(root, "src"));
    await writeFile(
      join(root, "src/app.tsx"),
      "export default function App() { return <main>Restart</main>; }\n",
    );
    // A collection gives the service a database to start.
    await writeFile(
      join(root, "src/notes.ts"),
      'import { collection } from "karst/db";\n' +
        'export const Note = collection("note", { value: { type: "text", required: true } });\n',
    );
    await mkdir(join(root, "src/routes/api"), { recursive: true });
    await writeFile(
      join(root, "src/routes/api/env.ts"),
      `export function GET() { return { value: [process.env.${APPLIED_NAME} ?? null, process.env.${SECRET_NAME} ?? null] }; }\n`,
    );
    const port = await reserveLoopbackPort();
    const origin = `http://127.0.0.1:${String(port)}`;
    const baseline = await descendants();

    const { dev, errors, output, shutdown, readyCount, ready } = startKarst(root, port);

    const client = async (): Promise<string> => {
      const html = await (await fetch(`${origin}/`)).text();
      const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
      return (JSON.parse(payload!) as { readonly browserClientId: string }).browserClientId;
    };
    const secrets = async (
      clientId: string,
      command: unknown,
    ): Promise<{ readonly status: number; readonly text: string }> => {
      const response = await fetch(`${origin}${SECRETS_COMMANDS_PATH}`, {
        method: "POST",
        body: JSON.stringify(command),
        headers: { origin, "content-type": "application/json", [CLIENT_HEADER]: clientId },
      });
      return { status: response.status, text: await response.text() };
    };
    const served = async (): Promise<unknown> => {
      const response = await fetch(`${origin}/api/env`, {
        headers: { accept: "application/json" },
      });
      const body = await response.text();
      expect(response.status, body).toBe(200);
      return (JSON.parse(body) as { readonly value: unknown }).value;
    };
    const restart = (clientId: string) =>
      fetch(`${origin}${PROJECT_RESTART_PATH}`, {
        method: "POST",
        body: JSON.stringify({ endRuns: false }),
        headers: { origin, "content-type": "application/json", [CLIENT_HEADER]: clientId },
      });
    /** The service's children: each names the project directory (PGlite, the server host child, tsrs). */
    const owned = async (): Promise<ReadonlyMap<number, string>> =>
      new Map(
        [...(await descendants())].filter(
          ([pid, command]) => !baseline.has(pid) && command.includes(root!),
        ),
      );
    const expectServiceChildren = (children: ReadonlyMap<number, string>) => {
      const commands = [...children.values()].join("\n");
      expect(commands).toContain("pglite-worker.js");
      expect(commands).toContain("project-service-host-child.js");
    };
    /** A restart opens the checker in background warm work, so tsrs may start after readiness. */
    const withoutChecker = (children: ReadonlyMap<number, string>) =>
      [...children.values()].filter((command) => !command.includes("/@tsrs/"));

    /** Whether process `pid` is alive. */
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    try {
      await ready(1);
      const first = await owned();
      expectServiceChildren(first);
      let clientId = await client();
      let previous = first;

      // The handler's names are missing until set; a save answers names only.
      expect(await served()).toEqual([null, null]);
      const before = await secrets(clientId, { kind: "status" });
      expect(before.status).toBe(200);
      const listed = parseSecretsReplyV1(JSON.parse(before.text)) as SecretsStatusV1;
      expect(listed).toMatchObject({
        names: [],
        missing: [APPLIED_NAME, SECRET_NAME],
        malformed: [],
      });
      expect(listed).not.toHaveProperty("applied");

      // An ordinary name applies to the running app: the server code in the same host child
      // reads the value (in place, or on a new generation; the host decides), with no restart of
      // the service or of any child.
      const applied = await secrets(clientId, {
        kind: "set",
        basis: listed.digest,
        changes: [{ name: APPLIED_NAME, value: APPLIED }],
      });
      expect(applied.status, applied.text).toBe(200);
      expect(applied.text).not.toContain(APPLIED);
      const appliedReply = parseSecretsReplyV1(JSON.parse(applied.text)) as SecretsStatusV1;
      expect(appliedReply).toMatchObject({ names: [APPLIED_NAME], missing: [SECRET_NAME] });
      expect(["in-place", "generation"]).toContain(appliedReply.applied?.outcome);
      expect(await served()).toEqual([APPLIED, null]);
      expect(readyCount()).toBe(1);
      expect(withoutChecker(await owned())).toEqual(withoutChecker(first));
      expect([...first.keys()].filter((pid) => !alive(pid))).toEqual([]);
      // The open page's client is still the service's: nothing reloads it.
      const kept = await fetch(`${origin}${SECRETS_COMMANDS_PATH}`, {
        method: "POST",
        body: JSON.stringify({ kind: "status" }),
        headers: { origin, "content-type": "application/json", [CLIENT_HEADER]: clientId },
      });
      expect(kept.status).toBe(200);

      // A value holding U+2028 and U+2029 reaches the handler whole, its save is answered, and the
      // save after it is too.
      let basis = appliedReply.digest;
      for (const value of [SEPARATED, APPLIED]) {
        const separated = await secrets(clientId, {
          kind: "set",
          basis,
          changes: [{ name: APPLIED_NAME, value }],
        });
        expect(separated.status, separated.text).toBe(200);
        for (const part of SEPARATED_PARTS) expect(separated.text).not.toContain(part);
        const reply = parseSecretsReplyV1(JSON.parse(separated.text)) as SecretsStatusV1;
        expect(["in-place", "generation"]).toContain(reply.applied?.outcome);
        expect(await served()).toEqual([value, null]);
        basis = reply.digest;
      }
      expect(readyCount()).toBe(1);
      expect(withoutChecker(await owned())).toEqual(withoutChecker(first));

      // A name only a process start applies: saved, nothing applied, and a restart is asked for.
      const saved = await secrets(clientId, {
        kind: "set",
        basis,
        changes: [{ name: SECRET_NAME, value: SECRET }],
      });
      expect(saved.status, saved.text).toBe(200);
      expect(saved.text).not.toContain(SECRET);
      expect(parseSecretsReplyV1(JSON.parse(saved.text))).toMatchObject({
        names: [APPLIED_NAME, SECRET_NAME],
        missing: [],
        applied: { outcome: "restart-required" },
      });
      expect(await readFile(join(root, ".env"), "utf8")).toBe(
        `${APPLIED_NAME}=${APPLIED}\n${SECRET_NAME}=${SECRET}\n`,
      );
      // The running app server keeps that name as it was launched with until the restart.
      expect(await served()).toEqual([APPLIED, null]);
      for (const count of [2, 3]) {
        const response = await restart(clientId);
        expect(response.status).toBe(202);
        expect(parseProjectLifecycleReplyV1(await response.json())).toEqual({
          revision: 1,
          outcome: "accepted",
          action: "restart",
        });
        await ready(count);
        const live = await descendants();
        const current = await owned();
        expectServiceChildren(current);
        expect(withoutChecker(current), [...current.values()].join("\n")).toHaveLength(
          withoutChecker(first).length,
        );
        // Every child of the closed service ended; none lingers beside the new ones.
        expect([...previous.keys()].filter((pid) => live.has(pid))).toEqual([]);
        // The open page's feed is refused once the service is back, so the page reloads.
        const feed = await fetch(`${origin}${EVENTS_PATH}`, {
          headers: { accept: "text/event-stream", [CLIENT_HEADER]: clientId },
        });
        expect(feed.status).toBe(403);
        expect(await feed.text()).toBe("project-client-refused");
        clientId = await client();
        previous = current;
        // The restarted app server read the saved file.
        expect(await served()).toEqual([APPLIED, SECRET]);
      }

      // An invalid file refuses the restart and the service keeps running.
      await writeFile(join(root, "karst.config.json"), "{ not json");
      const refused = await restart(clientId);
      expect(refused.status).toBe(409);
      const reply = parseProjectLifecycleReplyV1(await refused.json());
      expect(reply.outcome === "refused" && reply.diagnostics.map((row) => row.code)).toEqual([
        "KST_RESTART_CONFIGURATION_INVALID",
        "KST_CONFIGURATION_INVALID",
      ]);
      expect((await fetch(`${origin}/`)).status).toBe(200);
      await writeFile(join(root, "karst.config.json"), `${JSON.stringify(CONFIG)}\n`);
    } finally {
      shutdown();
      expect(await dev, errors.join("\n")).toBe(0);
    }
    expect(errors).toEqual([]);
    // No saved value was printed.
    for (const value of [APPLIED, SECRET, ...SEPARATED_PARTS])
      expect(output.join("\n")).not.toContain(value);
    expect([...(await owned()).values()]).toEqual([]);
    // What may remain is process-wide, not the service's: esbuild's transform service.
    for (const [pid, command] of await descendants()) {
      if (!baseline.has(pid)) expect(command).toMatch(/\/esbuild --service=/u);
    }
  },
);

/** An open event stream's next event, or undefined once it ended; heartbeat comments are skipped. */
function eventsOf(response: Response) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  return async (): Promise<{ event: string; data: unknown } | undefined> => {
    for (;;) {
      const end = buffered.indexOf("\n\n");
      if (end >= 0) {
        const fields = new Map(
          buffered
            .slice(0, end)
            .split("\n")
            .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]),
        );
        buffered = buffered.slice(end + 2);
        const data = fields.get("data");
        if (data === undefined) continue;
        return { event: fields.get("event")!, data: JSON.parse(data) as unknown };
      }
      const read = await reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (read.done) return undefined;
      buffered += read.value;
    }
  };
}

it(
  "carries the restarting hold to an open page's feed when the authoring Worker dies idle, then comes back",
  { timeout: 300_000 },
  async () => {
    deathRoot = await realpath(await mkdtemp(join(tmpdir(), "karst-dev-restart-death-")));
    await writeFile(join(deathRoot, "karst.config.json"), `${JSON.stringify(CONFIG)}\n`);
    await mkdir(join(deathRoot, "src"));
    await writeFile(
      join(deathRoot, "src/app.tsx"),
      "export default function App() { return <main>Death</main>; }\n",
    );
    const port = await reserveLoopbackPort();
    const origin = `http://127.0.0.1:${String(port)}`;
    // The authoring Worker entry with a failure hook: a `crash` message throws in the Worker. The
    // case needs that Worker, so it names `worker` in every lane.
    const started = startKarst(deathRoot, port, {
      boundaryMode: "worker",
      authoringWorkerEntryPath: join(
        import.meta.dirname,
        "../../project-service/test/helpers/crashing-authoring-worker.ts",
      ),
    });
    try {
      await started.ready(1);
      const html = await (await fetch(`${origin}/`)).text();
      const clientId = (
        JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/u.exec(html)![1]!) as {
          readonly browserClientId: string;
        }
      ).browserClientId;
      const feed = await fetch(`${origin}${EVENTS_PATH}`, {
        headers: { accept: "text/event-stream", [CLIENT_HEADER]: clientId },
      });
      expect(feed.status).toBe(200);
      const next = eventsOf(feed);
      // The page holds a release before authoring dies.
      let event = await next();
      while (event !== undefined && event.event !== "release") event = await next();
      expect(event?.event).toBe("release");

      const crash = new BroadcastChannel("karst-authoring-worker-crash");
      crash.postMessage("crash");
      crash.close();
      // The open stream carries `stopped`, then `restarting`, before the restart closes the
      // gateway; the stream then ends.
      const holds: unknown[] = [];
      for (event = await next(); event !== undefined; event = await next()) {
        expect(event.event).toBe("hold");
        holds.push(event.data);
      }
      expect(holds.at(-1), JSON.stringify(holds)).toMatchObject({
        kind: "boot-held",
        stage: "lifecycle-pending",
        diagnostic: {
          code: "KST_AUTHORING_STOPPED",
          repair: { id: "retry-after", params: { reason: "restarting" } },
        },
      });

      // The service comes back on the same port, and refuses the old page's client.
      await started.ready(2);
      expect(started.output).toContain("service: restarting");
      const refused = await fetch(`${origin}${EVENTS_PATH}`, {
        headers: { accept: "text/event-stream", [CLIENT_HEADER]: clientId },
      });
      expect(refused.status).toBe(403);
      expect(await refused.text()).toBe("project-client-refused");
      expect((await fetch(`${origin}/`)).status).toBe(200);
    } finally {
      started.shutdown();
      expect(await started.dev, started.errors.join("\n")).toBe(0);
    }
  },
);
