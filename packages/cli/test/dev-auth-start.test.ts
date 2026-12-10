// `karst start` with auth enabled, over the real service: refusals reach the terminal coded with
// the port closed, the store closes on every path, and the admin link and a mailed code reach only
// the terminal. One real start serves the output cases, and a second proves the store reopens.
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { nodeProjectRootFileSystem, type ValidatedProjectRoot } from "@karst/project-service";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
  type StartNodeProjectServiceInput,
} from "@karst/project-service/node-project-service";
import { nodeDuplexChannel } from "@karst/os/node";
import { loadProjectAuthModule } from "../../project-service/src/project-auth-module.js";
import { runStartCli } from "../src/project/commands.js";
import { createColors } from "../src/project/dev-output.js";
import {
  installTestDependencies,
  installTestReleasePackages,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../project-service/test/project-dependencies-fixture";

// Counts the one edge into the auth packages; an auth-enabled start goes through it unchanged.
vi.mock("../../project-service/src/project-auth-module.js", async (original) => {
  const real = await original<typeof import("../../project-service/src/project-auth-module.js")>();
  return { loadProjectAuthModule: vi.fn(real.loadProjectAuthModule) };
});

const CLIENT_HEADER = "x-karst-project-client";
const RESTART_PATH = "/__karst/project/restart";

const BASE_CONFIG = {
  data: { database: { kind: "pglite" } },
  authoring: { nativeFilesystem: true },
  agent: { protocols: ["patch"] },
  routing: { directory: "src/routes", pages: "explicit" },
};

async function project(
  auth?: object,
  files: Readonly<Record<string, string>> = {},
): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "karst-dev-auth-")));
  roots.push(root);
  await writeFile(
    join(root, "karst.config.json"),
    `${JSON.stringify({ ...BASE_CONFIG, ...(auth === undefined ? {} : { auth }) })}\n`,
  );
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "src/app.tsx"),
    "export default function App() { return <main>Login</main>; }\n",
  );
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
  return root;
}

const roots: string[] = [];
afterAll(() =>
  Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))).then(
    () => undefined,
  ),
);

async function startTestService(
  found: ValidatedProjectRoot,
  input: StartNodeProjectServiceInput,
): Promise<RunningNodeProjectService> {
  await installTestReleasePackages(found.root);
  const installed = await installTestDependencies(found.root);
  return startNodeProjectService(found, input, {
    projectDependencies: installed,
    installedRuntimePackageRoot: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.installedRuntimePackageRoot,
    serverHostChildEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.serverHostChildEntryPath,
    pgliteWorkerEntryPath: TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.pgliteWorkerEntryPath,
    localProcessReadinessTimeoutMs:
      TEST_NODE_PROJECT_SERVICE_DEPENDENCIES.localProcessReadinessTimeoutMs,
  });
}

interface Started {
  readonly port: number;
  readonly output: string[];
  readonly errors: string[];
  readonly services: RunningNodeProjectService[];
  readonly ended: Promise<number>;
  /** Resolves when the n-th startup block's `control:` line printed. */
  ready(count: number): Promise<void>;
  shutdown(): void;
}

function karstStart(root: string, port: number): Started {
  const output: string[] = [];
  const errors: string[] = [];
  const services: RunningNodeProjectService[] = [];
  const waiters: (() => void)[] = [];
  let blocks = 0;
  let shutdown: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    shutdown = resolve;
  });
  const ended = runStartCli(["--port", String(port)], {
    cwd: root,
    projectFs: nodeProjectRootFileSystem,
    controlChannel: nodeDuplexChannel,
    waitForShutdown: () => ({ wait, cancel: () => undefined }),
    startProjectService: async (found, input) => {
      const service = await startTestService(found, input);
      services.push(service);
      return service;
    },
    io: {
      out: (line) => {
        output.push(line);
        if (!line.startsWith("control: ")) return;
        blocks += 1;
        for (const waiter of waiters.splice(0)) waiter();
      },
      error: (line) => errors.push(line),
    },
    activityOutput: { colors: createColors(false) },
  });
  ended.catch(() => undefined);
  return {
    port,
    output,
    errors,
    services,
    ended,
    shutdown: () => shutdown(),
    ready: (count) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (blocks >= count) resolve();
          else waiters.push(check);
        };
        check();
      }),
  };
}

function portListens(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Files of `root`'s account store this process holds open. */
async function openStoreFiles(root: string): Promise<readonly string[]> {
  const held: string[] = [];
  for (const fd of await readdir("/proc/self/fd")) {
    const target = await readlink(`/proc/self/fd/${fd}`).catch(() => "");
    if (target.startsWith(join(root, ".karst/state/auth"))) held.push(target);
  }
  return held;
}

/** Every file under `.karst/logs`, joined. */
async function logs(root: string): Promise<string> {
  const directory = join(root, ".karst/logs");
  const names = await readdir(directory, { recursive: true });
  const texts = await Promise.all(
    names.map((name) => readFile(join(directory, name), "utf8").catch(() => "")),
  );
  return texts.join("\n");
}

const adminLinks = (output: readonly string[]) =>
  output.filter((line) => line.startsWith("admin link: ")).map((line) => line.slice(12));

describe("auth disabled", () => {
  it.each([
    ["an absent block", undefined],
    ["enabled false", { enabled: false, mail: "console" }],
  ])(
    "%s loads nothing, writes nothing and prints nothing",
    async (_, auth) => {
      vi.mocked(loadProjectAuthModule).mockClear();
      const root = await project(auth);
      const start = karstStart(root, await reserveLoopbackPort());
      await start.ready(1);
      start.shutdown();
      expect(await start.ended).toBe(0);
      expect(start.errors).toEqual([]);
      expect(loadProjectAuthModule).not.toHaveBeenCalled();
      await expect(readdir(join(root, ".karst/state/auth"))).rejects.toThrow();
      expect(start.services[0]).not.toHaveProperty("auth");
      expect(
        start.output.filter((line) => /^(admin link|auth|access rules|programs):/u.test(line)),
      ).toEqual([]);
    },
    120_000,
  );
});

describe("refused starts", () => {
  it("reports a store it cannot use as KST_ACCOUNT_STORE_UNAVAILABLE, with the port never listening", async () => {
    const root = await project({ enabled: true });
    const directory = join(root, ".karst/state/auth");
    await mkdir(directory, { recursive: true });
    const store = new DatabaseSync(join(directory, "accounts.sqlite"));
    store.exec("PRAGMA user_version = 9999");
    store.close();
    const port = await reserveLoopbackPort();
    const start = karstStart(root, port);
    expect(await start.ended).toBe(1);
    expect(start.errors).toHaveLength(1);
    expect(start.errors[0]).toContain("KST_ACCOUNT_STORE_UNAVAILABLE");
    expect(start.errors[0]).toContain("repair=report-system-fault");
    expect(start.errors[0]).toContain(`delete ${directory}`);
    expect(await portListens(port)).toBe(false);
    expect(start.output.filter((line) => line.startsWith("browser:"))).toEqual([]);
    expect(await openStoreFiles(root)).toEqual([]);
  }, 120_000);

  it("reports a provider with no secret as KST_AUTH_CREDENTIAL_MISSING, naming the variable only", async () => {
    const root = await project({
      enabled: true,
      mail: { host: "smtp.example.test", port: 587, from: "karst@example.test" },
      oidc: [
        {
          id: "my-idp",
          discoveryUrl: "https://idp.example.test/.well-known/openid-configuration",
          clientId: "client",
        },
      ],
    });
    await writeFile(
      join(root, ".env"),
      "KARST_AUTH_SMTP_USER=mailer\nKARST_AUTH_SMTP_PASSWORD=never-printed\n",
    );
    const port = await reserveLoopbackPort();
    const start = karstStart(root, port);
    expect(await start.ended).toBe(1);
    expect(start.errors).toHaveLength(1);
    expect(start.errors[0]).toContain("KST_AUTH_CREDENTIAL_MISSING");
    expect(start.errors[0]).toContain("KARST_AUTH_OIDC_MY_IDP_CLIENT_SECRET");
    expect(start.errors[0]).not.toContain("never-printed");
    expect(await portListens(port)).toBe(false);
    // The credential check runs before anything opens the store.
    await expect(readdir(join(root, ".karst/state/auth"))).rejects.toThrow();
  }, 120_000);

  it("closes the store when a later step of the start fails", async () => {
    const root = await project({ enabled: true });
    const port = await reserveLoopbackPort();
    const occupied = createServer();
    await new Promise<void>((resolve) => occupied.listen(port, "127.0.0.1", resolve));
    try {
      const start = karstStart(root, port);
      expect(await start.ended).toBe(1);
      expect(start.errors[0]).toContain("KST_BROWSER_PORT_UNAVAILABLE");
      // The store opened, so this is the rollback path rather than a start that never reached it.
      expect(await readdir(join(root, ".karst/state/auth"))).toContain("accounts.sqlite");
      expect(await openStoreFiles(root)).toEqual([]);
    } finally {
      await new Promise((resolve) => occupied.close(resolve));
    }
  }, 120_000);
});

describe("the access rules statement", () => {
  it("names the accepted project's collections with no access, on every start of an auth-enabled service", async () => {
    const root = await project(
      { enabled: true },
      {
        "src/data.ts": [
          'import { collection } from "karst/db";',
          'export const Orders = collection("orders", { sku: { type: "text", required: true } }, { access: { read: "public", write: "authenticated" } });',
          'export const Customers = collection("customers", { name: { type: "text", required: true } });',
          'export const Notes = collection("notes", { body: { type: "text", required: true } });',
          "",
        ].join("\n"),
      },
    );
    const start = karstStart(root, await reserveLoopbackPort());
    try {
      await start.ready(1);
      const line = start.output.find((out) => out.startsWith("access rules: bind"));
      expect(line).toMatch(/; no access: customers, notes; 1 declare access$/u);
      expect(line).toContain("stays open to every caller, signed out included");
    } finally {
      start.shutdown();
      expect(await start.ended).toBe(0);
    }
  }, 240_000);
});

describe("a running start", () => {
  let root: string;
  let origin: string;
  let start: Started;

  beforeAll(async () => {
    vi.mocked(loadProjectAuthModule).mockClear();
    root = await project({ enabled: true, mail: "console" });
    const port = await reserveLoopbackPort();
    origin = `http://127.0.0.1:${String(port)}`;
    start = karstStart(root, port);
    await start.ready(1);
    // The same count reads zero with auth disabled, so the count sees the edge. Auth start and the
    // host launch's environment filter both load the module.
    expect(loadProjectAuthModule).toHaveBeenCalled();
  }, 240_000);
  afterAll(async () => {
    start.shutdown();
    expect(await start.ended).toBe(0);
    expect(start.errors).toEqual([]);
    expect(await openStoreFiles(root)).toEqual([]);
  }, 60_000);

  it("prints the link and the statement inside the startup block, and nowhere else", async () => {
    const control = start.output.findIndex((line) => line.startsWith("control: "));
    const [link] = adminLinks(start.output);
    expect(link).toMatch(new RegExp(`^${origin}/__karst/sign-in\\?invite=[A-Za-z0-9_-]{43}$`, "u"));
    expect(start.output.indexOf(`admin link: ${link}`)).toBeLessThan(control);
    const statement = start.output.filter((line) => /^(auth|access rules|programs):/u.test(line));
    const [gates, appData] = statement;
    expect(statement).toHaveLength(2);
    expect(gates).toBe("auth: gates Studio, chats and control routes by role");
    expect(appData).toMatch(/^access rules: bind application paths .*; no collections$/u);
    for (const line of [gates, appData]) {
      expect(start.output.indexOf(line!)).toBeLessThan(control);
    }
    const token = new URL(link!).searchParams.get("invite")!;
    expect(JSON.stringify(await start.services[0]!.status())).not.toContain(token);
    expect(await logs(root)).not.toContain(token);
    expect(await readFile(join(root, ".karst/logs/activity.log"), "utf8")).not.toContain(
      "admin link",
    );
  });

  it("writes an emailed code to the terminal, never to the logs", async () => {
    // With no admin yet, only the admin link's holder gets mail.
    const opened = await fetch(adminLinks(start.output)[0]!, { redirect: "manual" });
    const cookie = opened.headers
      .getSetCookie()
      .map((value) => value.split(";")[0]!)
      .join("; ");
    const before = start.output.length;
    const response = await fetch(`${origin}/__karst/auth/email-otp/send-verification-otp`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "someone@example.test", type: "sign-in" }),
    });
    expect(response.status).toBe(200);
    const line = start.output.slice(before).find((text) => text.startsWith("auth mail: "));
    const code = /: (\S+)$/u.exec(line ?? "")?.[1];
    expect(code).toMatch(/^\S{6}$/u);
    const written = await logs(root);
    expect(written).not.toContain(code);
    expect(written).not.toContain("someone@example.test");
  });

  it("holds restart for an admin, so a restart needs one", async () => {
    const html = await (await fetch(`${origin}/`)).text();
    const clientId = (
      JSON.parse(/data-project-bootstrap>([^<]+)<\/script>/u.exec(html)![1]!) as {
        readonly browserClientId: string;
      }
    ).browserClientId;
    const restart = await fetch(`${origin}${RESTART_PATH}`, {
      method: "POST",
      body: JSON.stringify({ endRuns: false }),
      headers: { origin, "content-type": "application/json", [CLIENT_HEADER]: clientId },
    });
    expect(restart.status).toBe(401);
    expect(((await restart.json()) as { code: string }).code).toBe("KST_SIGN_IN_REQUIRED");
    expect(start.services).toHaveLength(1);
  });

  // Last: it ends the shared start. An admin's in-process restart is `auth-browser.test.ts`.
  it("reopens the store on the next start, with a fresh link that kills the last", async () => {
    const [first] = adminLinks(start.output);
    expect((await fetch(first!, { redirect: "manual" })).status).toBe(303);
    start.shutdown();
    expect(await start.ended).toBe(0);
    const next = karstStart(root, Number(new URL(origin).port));
    try {
      await next.ready(1);
      const [fresh] = adminLinks(next.output);
      expect(fresh).not.toBe(first);
      expect((await fetch(fresh!, { redirect: "manual" })).status).toBe(303);
      const stale = await fetch(first!, { redirect: "manual" });
      expect(stale.status).toBe(400);
      expect(await stale.text()).toContain("KST_INVITE_LINK_INVALID");
    } finally {
      next.shutdown();
      expect(await next.ended).toBe(0);
    }
  }, 240_000);
});
