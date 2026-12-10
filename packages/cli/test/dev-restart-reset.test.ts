import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  nodeProjectRootFileSystem,
  PROJECT_FOUNDATION_STATUS,
  type ProjectControlStatus,
  type ValidatedProjectRoot,
} from "@karst/project-service";
import type {
  ProjectLifecycleSupervisorV1,
  RunningNodeProjectService,
  StartNodeProjectServiceInput,
} from "@karst/project-service/node-project-service";
import { nodeDuplexChannel } from "@karst/os/node";
import { readStarter, starterOpeningText, startersDirectory } from "@karst/catalog/starters";
import { starterAssetFiles, starterFiles } from "../src/create-templates.js";
import { acquireProjectMutationLease } from "@karst/project-service";
import { runStartCli } from "../src/project/commands.js";
import { createColors } from "../src/project/dev-output.js";
import { resetProject, resolveResetAuth } from "../src/project/project-reset.js";
import { loadProjectAuthModule } from "../../project-service/src/project-auth-module.js";

/**
 * `karst start`'s restart loop and Reset against a fake
 * service: each start records what it was given, and the case drives its lifecycle supervisor as
 * the `/__karst/project/{restart,reset}` routes do (their refusals: project-lifecycle-routes.test.ts).
 */

/** Test-only starters (`asset-starter`: one package, one execution setting, one PNG). */
const STARTER_FIXTURES = fileURLToPath(
  new URL("../../catalog/test/fixtures/starters/", import.meta.url),
);
const EMPTY_STARTER = readStarter("empty", startersDirectory());
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "karst-dev-lifecycle-")));
  roots.push(root);
  return root;
}

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content, "utf8");
}

/** Kept by Reset: packages, the release archive, logs and the classifier and provider settings. */
const KEPT = [
  ".npmrc",
  ".karst-release/karst.tgz",
  ".karst/logs/activity.log",
  ".karst/state/agent-provider.json",
  ".karst/state/classifier.json",
  ".karst/upgrades/u1.json",
  ".karst/vendor/lock.json",
  "node_modules/karst/package.json",
  "notes.md",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];
/** Deleted by Reset: source, history, conversations, database and run state. */
const DELETED = [
  ".karst/opening-history.sqlite",
  ".karst/outcomes/o",
  ".karst/runtime/pglite/PG_VERSION",
  ".karst/state/accepted-history/0001",
  ".karst/state/browser-helm-runs.json",
  ".karst/state/conversations/c1.jsonl",
  ".karst/tmp/t",
  "public/logo.svg",
  "src/Extra.tsx",
];

/** A created folder project after an install and some work: edited starter files, history, a database. */
async function workedProject(): Promise<string> {
  const root = await tempRoot();
  for (const file of starterFiles(EMPTY_STARTER, true)) await put(root, file.path, file.content);
  for (const path of [...KEPT, ...DELETED]) await put(root, path, `content of ${path}`);
  await put(
    root,
    "src/routes/index.tsx",
    "export default function Home() { return <main>Edited</main>; }\n",
  );
  return root;
}

async function tree(root: string, directory = root): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) paths.push(...(await tree(root, path)));
    else paths.push(relative(root, path));
  }
  return paths.sort();
}

interface Start {
  readonly project: ValidatedProjectRoot;
  readonly input: StartNodeProjectServiceInput;
  readonly lifecycle: ProjectLifecycleSupervisorV1;
  closed: boolean;
}

type Next = "restart" | "reset" | "shutdown";

/**
 * Runs `karst start` with a fake service. `onReady(start, index)` runs once a start printed its
 * startup block and says what the browser asks for next. `status(start, index)`, when given,
 * answers the startup block's status read in place of the foundation status.
 */
async function runDev(
  root: string,
  args: readonly string[],
  onReady: (start: Start, index: number) => Promise<Next>,
  closeFailure?: Error,
  status?: (start: Start, index: number) => Promise<ProjectControlStatus>,
) {
  const output: string[] = [];
  const errors: string[] = [];
  const starts: Start[] = [];
  const log: string[] = [];
  let shutdown: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    shutdown = resolve;
  });
  const code = await runStartCli(args, {
    cwd: root,
    projectFs: nodeProjectRootFileSystem,
    controlChannel: nodeDuplexChannel,
    waitForShutdown: () => ({ wait, cancel: () => undefined }),
    startProjectService: async (project, input) => {
      // A restart starts only after the previous service closed.
      expect(starts.map((start) => start.closed)).toEqual(starts.map(() => true));
      const start: Start = { project, input, lifecycle: input.lifecycle!, closed: false };
      starts.push(start);
      const index = starts.length - 1;
      return {
        project,
        mutationSocketPath: "/sockets/mutation.sock",
        controlSocketPath: "/sockets/control.sock",
        agentSocketPath: "/sockets/agent.sock",
        browserUrl: `http://127.0.0.1:${String(input.browserPort)}/`,
        status: async () =>
          status === undefined
            ? (PROJECT_FOUNDATION_STATUS as ProjectControlStatus)
            : status(start, index),
        swapInstalledLibraries: async () => ({
          outcome: "unchanged" as const,
          servingOverlayRoot: null,
        }),
        close: async () => {
          // The closing service's own activity prints before the next startup block.
          input.activity?.emit({
            kind: "note",
            component: "fake-service",
            level: "warn",
            message: "closing",
          });
          if (closeFailure !== undefined) throw closeFailure;
          start.closed = true;
        },
      } satisfies RunningNodeProjectService;
    },
    io: {
      out: (line) => {
        output.push(line);
        if (!line.startsWith("control: ")) return;
        const start = starts.at(-1)!;
        void onReady(start, starts.length - 1).then((next) => {
          if (next === "shutdown") shutdown();
          else start.lifecycle.request(next);
        });
      },
      error: (line) => errors.push(line),
    },
    activityOutput: {
      colors: createColors(false),
      // A real append settles later; the command must wait for it before it ends the process.
      appendLog: async (_path, text) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        log.push(text);
      },
    },
  });
  return { code, output, errors, starts, log };
}

describe("karst start restart", () => {
  it("reports a failed close and still writes what the closing service said to the log", async () => {
    const root = await workedProject();
    const run = await runDev(
      root,
      ["--port", "3417"],
      async () => "shutdown",
      new Error("state close failed"),
    );
    expect(run.code).toBe(1);
    expect(run.errors.at(-1)).toContain("state close failed");
    expect(run.log.join("")).toContain("fake-service: closing");
  });

  it("restarts in the same process on the same port and reads the configuration as it is now", async () => {
    const root = await workedProject();
    const run = await runDev(root, ["--port", "3417"], async (_start, index) => {
      if (index > 0) return "shutdown";
      const configuration = JSON.parse(
        await readFile(join(root, "karst.config.json"), "utf8"),
      ) as object;
      await writeFile(
        join(root, "karst.config.json"),
        JSON.stringify({ ...configuration, delivery: { ssr: true } }),
      );
      return "restart";
    });
    expect(run.errors).toEqual([]);
    expect(run.code).toBe(0);
    expect(run.starts.map((start) => start.input.browserPort)).toEqual([3417, 3417]);
    expect(run.starts.map((start) => start.project.configuration.delivery?.ssr)).toEqual([
      undefined,
      true,
    ]);
    // One activity bus across starts, so the terminal and the log stay one stream.
    expect(run.starts[1]!.input.activity).toBe(run.starts[0]!.input.activity);
    expect(run.starts.every((start) => start.closed)).toBe(true);
    const restart = run.output.indexOf("service: restarting");
    expect(restart).toBeGreaterThan(run.output.indexOf("control: /sockets/control.sock"));
    const closing = run.output.findIndex((line) => line.endsWith("fake-service: closing"));
    expect(closing).toBeGreaterThan(restart);
    expect(closing).toBeLessThan(run.output.indexOf("service: running", restart));
    expect(run.output.slice(restart + 1).filter((line) => line.startsWith("control: "))).toEqual([
      "control: /sockets/control.sock",
    ]);
    expect(run.log.some((line) => line.includes(" project: restart requested"))).toBe(true);
  });

  it("restarts when the service asks for it while its startup block reads status", async () => {
    // The authoring Worker died once its start answered: serving asks for a restart, and the
    // status read for the startup block fails with that death.
    const root = await workedProject();
    const run = await runDev(
      root,
      ["--port", "3419"],
      async () => "shutdown",
      undefined,
      async (start, index) => {
        if (index > 0) return PROJECT_FOUNDATION_STATUS as ProjectControlStatus;
        start.lifecycle.request("restart");
        throw new Error("KST_AUTHORING_STOPPED: the authoring side of the service stopped");
      },
    );
    expect(run.errors).toEqual([]);
    expect(run.code).toBe(0);
    expect(run.starts).toHaveLength(2);
    expect(run.starts.every((start) => start.closed)).toBe(true);
    // The first start printed no block; the restarted one did.
    const restart = run.output.indexOf("service: restarting");
    expect(restart).toBeGreaterThanOrEqual(0);
    expect(run.output.slice(0, restart)).not.toContain("service: running");
    expect(run.output.indexOf("service: running", restart)).toBeGreaterThan(restart);
  });

  it("ends with the error when the startup block's status read fails and nothing asked for a restart", async () => {
    const root = await workedProject();
    const run = await runDev(
      root,
      ["--port", "3420"],
      async () => "shutdown",
      undefined,
      async () => {
        throw new Error("status read failed");
      },
    );
    expect(run.code).toBe(1);
    expect(run.starts).toHaveLength(1);
    expect(run.starts[0]!.closed).toBe(true);
    expect(run.errors.at(-1)).toContain("status read failed");
    expect(run.output).not.toContain("service: running");
    expect(run.output).not.toContain("service: restarting");
  });

  it("ends with the coded error when the restarted start fails", async () => {
    const root = await workedProject();
    const run = await runDev(root, ["--port", "3418"], async () => {
      await writeFile(join(root, "karst.config.json"), "{ not json");
      return "restart";
    });
    expect(run.code).toBe(1);
    expect(run.starts).toHaveLength(1);
    expect(run.starts[0]!.closed).toBe(true);
    expect(run.errors.at(-1)).toMatch(/^KST_CONFIGURATION_INVALID:/u);
  });
});

describe("karst start reset", () => {
  it("leaves only the starter and the kept files, and starts again on the same port", async () => {
    const root = await workedProject();
    const run = await runDev(root, ["--port", "3419"], async (start, index) => {
      if (index > 0) return "shutdown";
      await start.lifecycle.requireReset();
      // An invalid file does not stop a reset: it is rewritten.
      await writeFile(join(root, "karst.config.json"), "{ not json");
      return "reset";
    });
    expect(run.errors).toEqual([]);
    expect(run.code).toBe(0);
    expect(run.starts.map((start) => start.input.browserPort)).toEqual([3419, 3419]);
    const starter = starterFiles(EMPTY_STARTER, true);
    const assets = starterAssetFiles(EMPTY_STARTER, true).map((asset) => asset.path);
    expect(await tree(root)).toEqual(
      [...new Set([...KEPT, ...starter.map((file) => file.path), ...assets])].sort(),
    );
    for (const file of starter)
      expect(await readFile(join(root, file.path), "utf8")).toBe(file.content);
    for (const path of KEPT)
      expect(await readFile(join(root, path), "utf8")).toBe(`content of ${path}`);
    expect(run.output).toContain("service: resetting");
    expect(run.log.some((line) => line.includes(" project: reset to starter empty "))).toBe(true);
  });

  it("refuses the next start after a part-way reset until --reset runs it again", async () => {
    const root = await workedProject();
    await put(root, ".karst/reset-pending", "{}\n");
    const refused = await runDev(root, [], async () => "shutdown");
    expect(refused.code).toBe(1);
    expect(refused.starts).toEqual([]);
    expect(refused.errors.at(-1)).toMatch(
      /^KST_RESET_INCOMPLETE:.*karst start --reset.*repair=reset-project-again/u,
    );

    const reset = await runDev(root, ["--reset", "--port", "3420"], async () => "shutdown");
    expect(reset.errors).toEqual([]);
    expect(reset.code).toBe(0);
    expect(reset.starts.map((start) => start.input.browserPort)).toEqual([3420]);
    expect(await tree(root)).not.toContain(".karst/reset-pending");
    expect(await tree(root)).not.toContain("src/Extra.tsx");
  });

  it("refuses a reset without a starter record before anything is closed or deleted", async () => {
    const root = await workedProject();
    await rm(join(root, ".karst/starter.json"));
    const before = await tree(root);
    const run = await runDev(root, ["--port", "3421"], async (start) => {
      await expect(start.lifecycle.requireReset()).rejects.toMatchObject({
        code: "KST_STARTER_RECORD_UNUSABLE",
      });
      return "shutdown";
    });
    expect(run.code).toBe(0);
    expect(run.starts.map((start) => start.closed)).toEqual([true]);
    expect(await tree(root)).toEqual(before);
    const flag = await runDev(root, ["--reset"], async () => "shutdown");
    expect(flag.code).toBe(1);
    expect(flag.starts).toEqual([]);
    expect(flag.errors.at(-1)).toMatch(/^KST_NO_RESET_PENDING:/u);
    expect(await tree(root)).toEqual(before);
    // A part-way reset without a record cannot be finished either; the marker stays.
    await put(root, ".karst/reset-pending", "{}\n");
    const pending = await runDev(root, ["--reset"], async () => "shutdown");
    expect(pending.code).toBe(1);
    expect(pending.errors.at(-1)).toMatch(/^KST_STARTER_RECORD_UNUSABLE:.*does not exist/u);
    expect(await tree(root)).toEqual([...before, ".karst/reset-pending"].sort());
  });

  it("--reset finishes only a pending reset, and never while another service holds the project", async () => {
    const root = await workedProject();
    const before = await tree(root);
    const nothing = await runDev(root, ["--reset"], async () => "shutdown");
    expect(nothing.code).toBe(1);
    expect(nothing.starts).toEqual([]);
    expect(nothing.errors.at(-1)).toMatch(/^KST_NO_RESET_PENDING:.*repair=reset-from-helm/u);
    expect(await tree(root)).toEqual(before);

    await put(root, ".karst/reset-pending", "{}\n");
    const marked = await tree(root);
    const lease = await acquireProjectMutationLease({
      root,
      karstDirectory: join(root, ".karst"),
    });
    try {
      const held = await runDev(root, ["--reset"], async () => "shutdown");
      expect(held.code).toBe(1);
      expect(held.starts).toEqual([]);
      expect(held.errors.at(-1)).toMatch(/^KST_MUTATION_LEASE_UNAVAILABLE:.*\(held\)/u);
      expect((await tree(root)).filter((path) => !path.startsWith(".karst/claims/"))).toEqual(
        marked,
      );
    } finally {
      await lease.close();
    }
  });

  it("refuses a reset of a project whose database is not PGlite before anything closes", async () => {
    const root = await workedProject();
    const configuration = JSON.parse(
      await readFile(join(root, "karst.config.json"), "utf8"),
    ) as Record<string, unknown>;
    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({ ...configuration, data: { database: { kind: "postgres-managed" } } }),
    );
    const before = await tree(root);
    const run = await runDev(root, [], async (start) => {
      await expect(start.lifecycle.requireReset()).rejects.toMatchObject({
        code: "KST_RESET_MANAGED_DATABASE",
        repair: { id: "reset-database-by-hand", params: { kind: "postgres-managed" } },
      });
      return "shutdown";
    });
    expect(run.code).toBe(0);
    expect(await tree(root)).toEqual(before);
  });

  it("removes a SQLite project's database file with its journal files", async () => {
    const root = await workedProject();
    const configuration = JSON.parse(
      await readFile(join(root, "karst.config.json"), "utf8"),
    ) as Record<string, unknown>;
    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({ ...configuration, data: { database: { kind: "sqlite" } } }),
    );
    for (const name of ["sqlite", "sqlite-wal", "sqlite-shm"]) {
      await put(root, `.karst/runtime/${name}`, "bytes");
    }
    await resetProject(root);
    for (const name of ["sqlite", "sqlite-wal", "sqlite-shm"]) {
      await expect(readFile(join(root, `.karst/runtime/${name}`))).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  });

  it("never follows a symbolic link out of the project", async () => {
    const root = await workedProject();
    const outside = await tempRoot();
    await put(outside, "history/keep.txt", "outside");
    await rm(join(root, ".karst/state"), { recursive: true });
    await symlink(outside, join(root, ".karst/state"));
    await symlink(join(outside, "history"), join(root, "src/linked"));
    await expect(resetProject(root)).resolves.toMatchObject({ starter: "empty" });
    expect(await tree(outside)).toEqual(["history/keep.txt"]);
    expect(await tree(root)).not.toContain(".karst/state");
  });

  it("writes a starter's assets and configuration again and keeps its packages", async () => {
    const starter = readStarter("asset-starter", STARTER_FIXTURES);
    const png = starter.assets[0]!.bytes;
    for (const nativeFilesystem of [true, false]) {
      const root = await tempRoot();
      for (const file of starterFiles(starter, nativeFilesystem))
        await put(root, file.path, file.content);
      for (const asset of starterAssetFiles(starter, nativeFilesystem)) {
        await mkdir(dirname(join(root, asset.path)), { recursive: true });
        await writeFile(join(root, asset.path), asset.bytes);
      }
      // The installed manifest declares the starter's package; Reset leaves it as it is.
      const manifest = `${JSON.stringify({ dependencies: { "p-limit": "7.3.2", octokit: "2.0.0" } })}\n`;
      await put(root, "package.json", manifest);
      await put(root, "karst.config.json", "{}\n");
      await put(root, "public/logo.png", "edited");
      await resetProject(root, undefined, STARTER_FIXTURES);
      expect(await readFile(join(root, "package.json"), "utf8")).toBe(manifest);
      expect(JSON.parse(await readFile(join(root, "karst.config.json"), "utf8"))).toMatchObject({
        execution: { defaultExecutor: "esm" },
      });
      if (nativeFilesystem) {
        expect(new Uint8Array(await readFile(join(root, "public/logo.png")))).toEqual(png);
      } else {
        // History-sourced: no `public/`; the opening carries the asset.
        expect(await tree(root)).not.toContain("public/logo.png");
        expect(await readFile(join(root, ".karst/opening.json"), "utf8")).toBe(
          starterOpeningText(starter),
        );
      }
    }
  });
});

describe("Reset and the account store", () => {
  const STORE = [".karst/state/auth/accounts.sqlite", ".karst/state/auth/secret"] as const;
  const AUTH = { enabled: true, signup: "open", mail: "console" };
  const starterConfiguration = starterFiles(EMPTY_STARTER, true).find(
    (file) => file.path === "karst.config.json",
  )!.content;

  /** A worked project with an account store, and a configuration carrying `auth` unless `auth` is false. */
  async function projectWithAccounts(auth: object | false = AUTH): Promise<string> {
    const root = await workedProject();
    for (const path of STORE) await put(root, path, `bytes of ${path}\0\u00ff`);
    if (auth !== false) {
      const configuration = JSON.parse(starterConfiguration) as object;
      await writeFile(
        join(root, "karst.config.json"),
        `${JSON.stringify({ ...configuration, auth }, null, 2)}\n`,
      );
    }
    return root;
  }

  it("keeps a real admin signed in across Reset, with no new admin link", async () => {
    const root = await workedProject();
    await writeFile(
      join(root, "karst.config.json"),
      `${JSON.stringify({ ...(JSON.parse(starterConfiguration) as object), auth: { enabled: true } })}\n`,
    );
    const { openProjectAuth } = await loadProjectAuthModule();
    const openAuth = () =>
      openProjectAuth({
        stateDirectory: join(root, ".karst/state/auth"),
        signup: "invite",
        writeTerminal: () => undefined,
      });
    const origin = "http://127.0.0.1:4100";
    const cookieOf = (response: Response) =>
      response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0]!)
        .join("; ");

    const before = await openAuth();
    const link = await before.handle(
      new Request(`${origin}${(await before.issueAdminLink())!}`, {
        headers: { host: "127.0.0.1:4100" },
      }),
    );
    expect(link.status).toBe(303);
    const signedUp = await before.handle(
      new Request(`${origin}/__karst/auth/sign-up/email`, {
        method: "POST",
        headers: {
          host: "127.0.0.1:4100",
          origin,
          "content-type": "application/json",
          cookie: cookieOf(link),
        },
        body: JSON.stringify({
          email: "admin@example.test",
          password: "correct horse battery staple",
          name: "Admin",
        }),
      }),
    );
    expect(signedUp.status).toBe(200);
    const session = cookieOf(signedUp);
    before.close();

    await resetProject(root);

    const after = await openAuth();
    try {
      const read = await after.handle(
        new Request(`${origin}/__karst/auth/get-session`, {
          headers: { host: "127.0.0.1:4100", cookie: session },
        }),
      );
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({ user: { email: "admin@example.test" } });
      expect(await after.issueAdminLink()).toBeNull();
    } finally {
      after.close();
    }
  });

  it("keeps the store byte for byte and writes the starter configuration with the auth block", async () => {
    const root = await projectWithAccounts();
    await resetProject(root);
    for (const path of STORE)
      expect(await readFile(join(root, path), "utf8")).toBe(`bytes of ${path}\0\u00ff`);
    const written = JSON.parse(await readFile(join(root, "karst.config.json"), "utf8")) as object;
    expect(written).toEqual({ ...(JSON.parse(starterConfiguration) as object), auth: AUTH });
    expect(await readFile(join(root, "karst.config.json"), "utf8")).toMatch(/\n$/u);
    for (const file of starterFiles(EMPTY_STARTER, true).filter(
      (entry) => entry.path !== "karst.config.json",
    ))
      expect(await readFile(join(root, file.path), "utf8")).toBe(file.content);
    expect(await tree(root)).not.toContain(".karst/reset-pending");
  });

  it("writes the starter's bytes unchanged when the configuration has no auth block", async () => {
    const root = await projectWithAccounts(false);
    await resetProject(root);
    expect(await readFile(join(root, "karst.config.json"), "utf8")).toBe(starterConfiguration);
    for (const path of STORE)
      expect(await readFile(join(root, path), "utf8")).toBe(`bytes of ${path}\0\u00ff`);
  });

  it("finishes with auth enabled after a crash that deleted the configuration", async () => {
    const root = await projectWithAccounts();
    // A regular directory where the starter writes TYPES.md fails the write after the configuration was deleted.
    await rm(join(root, "TYPES.md"), { force: true });
    await put(root, "TYPES.md/blocker", "x");
    await expect(resetProject(root)).rejects.toMatchObject({ code: "KST_RESET_INCOMPLETE" });
    expect(await tree(root)).not.toContain("karst.config.json");
    expect(JSON.parse(await readFile(join(root, ".karst/reset-pending"), "utf8"))).toEqual({
      starter: "empty",
      auth: AUTH,
    });
    const refused = await runDev(root, [], async () => "shutdown");
    expect(refused.errors.at(-1)).toMatch(/^KST_RESET_INCOMPLETE:/u);

    await rm(join(root, "TYPES.md"), { recursive: true });
    const resumed = await runDev(root, ["--reset", "--port", "3430"], async () => "shutdown");
    expect(resumed.errors).toEqual([]);
    expect(resumed.code).toBe(0);
    expect(resumed.starts[0]!.project.configuration.auth).toEqual(AUTH);
    expect(await tree(root)).not.toContain(".karst/reset-pending");
    for (const path of STORE)
      expect(await readFile(join(root, path), "utf8")).toBe(`bytes of ${path}\0\u00ff`);
  });

  it("takes the block from the marker on a resume, not from the configuration on disk", async () => {
    const root = await projectWithAccounts(false);
    await put(
      root,
      ".karst/reset-pending",
      `${JSON.stringify({ starter: "empty", auth: AUTH })}\n`,
    );
    await resetProject(root);
    const written = JSON.parse(await readFile(join(root, "karst.config.json"), "utf8")) as {
      auth?: object;
    };
    expect(written.auth).toEqual(AUTH);
  });

  it("refuses KST_RESET_AUTH_CONFIGURATION_UNREADABLE and changes nothing when the store exists and the configuration is unreadable", async () => {
    for (const content of ["{ not json", ""]) {
      const root = await projectWithAccounts(false);
      await writeFile(join(root, "karst.config.json"), content);
      const before = await tree(root);
      await expect(resetProject(root)).rejects.toMatchObject({
        code: "KST_RESET_AUTH_CONFIGURATION_UNREADABLE",
        repair: { id: "fix-karst-configuration-file" },
      });
      expect(await tree(root)).toEqual(before);
      expect(await readFile(join(root, "karst.config.json"), "utf8")).toBe(content);
    }
  });

  it("resets a configuration that is invalid elsewhere and carries its auth block", async () => {
    const root = await projectWithAccounts(false);
    const configuration = JSON.parse(starterConfiguration) as { agent: object };
    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({
        ...configuration,
        agent: { ...configuration.agent, protocols: [] },
        auth: AUTH,
      }),
    );
    await resetProject(root);
    const written = JSON.parse(await readFile(join(root, "karst.config.json"), "utf8")) as object;
    expect(written).toEqual({ ...(JSON.parse(starterConfiguration) as object), auth: AUTH });
    for (const path of STORE)
      expect(await readFile(join(root, path), "utf8")).toBe(`bytes of ${path}\0\u00ff`);
  });

  it("refuses KST_RESET_AUTH_CONFIGURATION_UNREADABLE for an invalid auth block or a non-object root, changing nothing", async () => {
    for (const content of [
      JSON.stringify({ ...(JSON.parse(starterConfiguration) as object), auth: { enabled: "yes" } }),
      JSON.stringify({ ...(JSON.parse(starterConfiguration) as object), auth: { password: "x" } }),
      "[]",
    ]) {
      const root = await projectWithAccounts(false);
      await writeFile(join(root, "karst.config.json"), content);
      const before = await tree(root);
      await expect(resetProject(root)).rejects.toMatchObject({
        code: "KST_RESET_AUTH_CONFIGURATION_UNREADABLE",
      });
      expect(await tree(root)).toEqual(before);
    }
  });

  it("codes a symbolic-link .karst as a host failure before the marker, deleting nothing", async () => {
    const root = await projectWithAccounts();
    const outside = await tempRoot();
    await rename(join(root, ".karst"), join(outside, "karst"));
    await symlink(join(outside, "karst"), join(root, ".karst"));
    const before = await tree(outside);
    // resetProject's lease refuses this layout first (KST_MUTATION_LEASE_UNAVAILABLE); the preflight is also called alone.
    await expect(resolveResetAuth(root)).rejects.toMatchObject({
      code: "KST_PROJECT_HOST_OPERATION_FAILED",
    });
    expect(await tree(outside)).toEqual(before);
    expect(await tree(outside)).not.toContain("karst/reset-pending");
  });

  it("refuses Helm's Reset before the service closes when the configuration became unreadable", async () => {
    const root = await projectWithAccounts();
    let before: string[] = [];
    const run = await runDev(root, ["--port", "3431"], async (start) => {
      await writeFile(join(root, "karst.config.json"), "{ not json");
      before = await tree(root);
      await expect(start.lifecycle.requireReset()).rejects.toMatchObject({
        code: "KST_RESET_AUTH_CONFIGURATION_UNREADABLE",
      });
      return "shutdown";
    });
    expect(run.code).toBe(0);
    expect(await tree(root)).toEqual(before);
  });

  it("refuses --reset with an unreadable marker while the store exists, and changes nothing", async () => {
    const root = await projectWithAccounts(false);
    await put(root, ".karst/reset-pending", "{ not json");
    const before = await tree(root);
    const run = await runDev(root, ["--reset"], async () => "shutdown");
    expect(run.code).toBe(1);
    expect(run.starts).toEqual([]);
    expect(run.errors.at(-1)).toMatch(
      /^KST_RESET_AUTH_CONFIGURATION_UNREADABLE:.*repair=fix-karst-configuration-file/u,
    );
    expect(await tree(root)).toEqual(before);
    expect(await readFile(join(root, ".karst/reset-pending"), "utf8")).toBe("{ not json");
  });

  it("treats an unreadable configuration or marker as before when there is no store", async () => {
    const root = await workedProject();
    await writeFile(join(root, "karst.config.json"), "{ not json");
    await resetProject(root);
    expect(await readFile(join(root, "karst.config.json"), "utf8")).toBe(starterConfiguration);

    await put(root, ".karst/reset-pending", "{ not json");
    await resetProject(root);
    expect(await tree(root)).not.toContain(".karst/reset-pending");
  });

  it("counts a symbolic link named auth as a store, keeps it as a link and never follows it", async () => {
    const root = await projectWithAccounts(false);
    const outside = await tempRoot();
    await put(outside, "accounts.sqlite", "outside");
    await rm(join(root, ".karst/state/auth"), { recursive: true });
    await symlink(outside, join(root, ".karst/state/auth"));
    await writeFile(join(root, "karst.config.json"), "{ not json");
    await expect(resetProject(root)).rejects.toMatchObject({
      code: "KST_RESET_AUTH_CONFIGURATION_UNREADABLE",
    });
    await writeFile(join(root, "karst.config.json"), starterConfiguration);
    await resetProject(root);
    expect(await readFile(join(outside, "accounts.sqlite"), "utf8")).toBe("outside");
    expect(await readFile(join(root, ".karst/state/auth/accounts.sqlite"), "utf8")).toBe("outside");
  });
});
