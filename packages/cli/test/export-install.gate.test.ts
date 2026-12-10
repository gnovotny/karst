/**
 * Install proof: karstbox's export installs and runs without Karst.
 *
 * A history-sourced project (real accepted history, the service process in this process) accepts an edit with a
 * `"use server"` data function; its modules run interpreted (the default executor, on both hosts)
 * and export as ES modules. `karst eject --native` exports it with `karst` on the release's
 * runtime archive, embedded in the tree; the tree is zipped with the page's `zipExport` and
 * unzipped with the system `unzip`, as a visitor's download would be. Then `npm install`,
 * `db:migrate`, `vite build`, and dev/preview prove the same collection writes and native Drizzle
 * reads against an empty local Postgres database. Dev calls the server function before the page
 * handler to exercise database installation before the server-function module is evaluated. The
 * export is client mode (`ssr: false`); in dev and preview Chrome renders the home page's Router
 * `query()` of a `GET(...)` server function declared in another module, read by a GET that no
 * server-function request answers 405 to.
 *
 * Every fixture project declares the `package.json` `karst create` writes for npm against the
 * selected release (`asCreatedProject`). Its lockfile and `node_modules` stay the fixture's stand-in
 * packages, whose lock rows carry test integrities, so each export checks the lockfile the eject
 * recorded names the runtime archive, then drops it and installs resolving.
 *
 * The runtime archive is the one the HEAD release ships (`release-metadata.json`
 * `runtimePackage`, at `runtime/karst.tgz`), checked against its sha512. `npm install`
 * resolves the export's third-party packages from the npm registry, so this proof needs the
 * network and runs only under EXPORT_INSTALL_PROOF=1 (`scripts/test-gate-registry.json`).
 * EXPORT_INSTALL_COMMIT selects another release commit than HEAD, e.g. an unreferenced snapshot of
 * a worktree (`git commit-tree`), so the proof runs the runtime of uncommitted changes.
 *
 * The schema proof exports collections declared with and without exports or bindings, one in a
 * `"use server"` module, and runs `db:generate` and `db:migrate` before and after a field is added
 * in `src/`.
 *
 * The file-route proof serves accepted projects with file pages,
 * HTTP handlers, a mixed page/handler file and server functions from a Karst host whose server runs
 * ES modules, as the export does, exports each, and sends the same requests to the built export's
 * Node server in SSR and client mode.
 *
 * The re-open proof takes the installed path, with no stand-in packages: `karst create` from the
 * packed release writes the `file:.karst-release/karst.tgz` specifier, `karst eject --native
 * --karst-compatible` exports a folder-sourced project and `karst start` runs in the installed
 * export, whose release check and checker are the real ones. It runs once per package manager.
 * The project's home page renders a catalog component; the default runtime-archive export of it
 * installs frozen and renders that page in `vite` dev.
 */
import { execFile as execFileCallback, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  cloudflareFlightOnly,
  cloudflareRequests,
  cloudflareSources,
  MARK_PNG,
  PUBLIC_FILE,
} from "./helpers/cloudflare-proof-app.js";
import { releaseSansFont } from "./helpers/sans-font.js";

const ENABLED = process.env.EXPORT_INSTALL_PROOF === "1";
const execFile = promisify(execFileCallback);
const sha512 = (bytes: Uint8Array) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const REPO = fileURLToPath(new URL("../../..", import.meta.url));
/** The fixture projects are npm projects, so their exports install and run with npm. */
const NPM = "npm";
/** The commit whose release a proof installs. */
const releaseCommit = async (): Promise<string> =>
  process.env.EXPORT_INSTALL_COMMIT ??
  (await execFile("git", ["rev-parse", "HEAD"], { cwd: REPO })).stdout.trim();

/** One collection, one server function that reads it, and a page that calls it on click. */
const SCHEMA = `import { collection } from "karst/db";

export const Todos = collection("todo", {
  title: { type: "text", required: true },
});
`;
const TODOS = `import { GET } from "@solidjs/web/server-functions";
import { create, find, update, drizzle } from "karst/db";
import { todo } from "karst/db/schema";

export async function listTodos() {
  "use server";
  const created = await create({ collection: "todo", data: { title: "exported-data" } });
  const rows = await find({ collection: "todo", where: { id: { equals: created.id } } });
  const nativeRows = await drizzle.select().from(todo);
  if (rows[0]?.title !== "exported-data" || !nativeRows.some(row => row.id === created.id)) {
    return "data-path-mismatch";
  }
  return "exported-data";
}
export async function missingTodo() {
  "use server";
  return update({ collection: "todo", id: "00000000-0000-4000-8000-000000000001", data: { title: "absent" } });
}
/** A query source in another module than its \`query()\`: stock Solid serves its GET only by this declaration. */
export const countTodos = GET(async () => {
  "use server";
  return \`todos:\${(await find({ collection: "todo" })).length}\`;
});
`;
/** The data functions of a SQLite export: collection operations only, as a SQLite project admits. */
const SQLITE_TODOS = TODOS.replace(", drizzle } from", " } from")
  .replace('import { todo } from "karst/db/schema";\n', "")
  .replace("  const nativeRows = await drizzle.select().from(todo);\n", "")
  .replace(" || !nativeRows.some(row => row.id === created.id)", "");
/** The starter's home page, which calls the data functions and renders a Router query read. */
const HOME = `import { query } from "@solidjs/router";
import { createMemo, Loading } from "solid-js";
import { countTodos, listTodos, missingTodo } from "../todos";

const todoCount = query(countTodos, "todo-count");

export default function Home() {
  const count = createMemo(() => todoCount());
  return <main id="exported">Exported app <button onClick={() => void listTodos()}>Load</button><button onClick={() => void missingTodo()}>Missing</button><Loading fallback={<p id="count-pending">reading</p>}><p id="count">{count()}</p></Loading></main>;
}
`;

function spawnEnv(databaseUrl?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", CI: "1" };
  if (databaseUrl !== undefined) env.DATABASE_URL = databaseUrl;
  else delete env.DATABASE_URL;
  delete env.DATABASE_FILE;
  delete env.FORCE_COLOR;
  delete env.npm_config_registry;
  delete env.NPM_CONFIG_REGISTRY;
  return env;
}

/**
 * A Cloudflare tool's environment: CI, no Cloudflare credentials, and `configHome` (empty) as the
 * configuration directory, where wrangler would find a login. Every wrangler run here is local.
 * No `NODE_ENV` (vitest sets `test`), so `vite build` builds for production as from a shell.
 */
function cloudflareEnv(configHome: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...spawnEnv(),
    XDG_CONFIG_HOME: configHome,
    WRANGLER_SEND_METRICS: "false",
  };
  for (const name of Object.keys(env)) if (/^(?:CLOUDFLARE|CF)_/u.test(name)) delete env[name];
  delete env.NODE_ENV;
  return env;
}

async function run(
  command: string,
  args: readonly string[],
  cwd: string,
  timeout = 600_000,
  databaseUrl?: string,
  env = spawnEnv(databaseUrl),
) {
  return execFile(command, args, {
    cwd,
    env,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { code?: unknown; stdout?: string; stderr?: string }) => {
    throw new Error(
      `${command} ${args.join(" ")} exited ${String(error.code)}\n${error.stdout}\n${error.stderr}`,
    );
  });
}

async function readTree(root: string, relative = ""): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory())
      for (const [inner, bytes] of await readTree(root, path)) files.set(inner, bytes);
    else if (entry.isFile()) files.set(path, new Uint8Array(await readFile(join(root, path))));
    else throw new TypeError(`export tree has a non-file entry at ${path}`);
  }
  return files;
}

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

type ReopenProject = { readonly projectPath: string; readonly localBin: string };
type ReopenReceipt = {
  readonly head: {
    readonly sessionId: string;
    readonly walEpoch: string;
    readonly seq: number;
    readonly projectId: string;
  };
  readonly contentId: string;
  readonly publicationRef: string;
  readonly versionId: string;
};
type ReopenService = {
  readonly browserUrl: string;
  readonly opening: { readonly receipt: ReopenReceipt };
  log(): string;
};
/** What the re-open proof runs from `tools/standalone-distribution/harness.mjs`. */
interface ReopenHarness {
  startInstalledProjectService(input: {
    project: ReopenProject;
    repositoryRoot: string;
    denyCheckout: true;
    startupTimeoutMs: number;
  }): Promise<ReopenService>;
  stopInstalledProjectService(service: ReopenService): Promise<void>;
  runCheckoutDeniedInstalledProjectCommand(input: {
    project: ReopenProject;
    repositoryRoot: string;
    args: readonly string[];
    timeout?: number;
  }): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>;
  assertInspectionShowsReceipt(text: string, receipt: ReopenReceipt): void;
  inspectInstalledProjectService(
    service: ReopenService,
    minimumSeq: number,
    deadline: number,
  ): Promise<{ readonly receipt: ReopenReceipt }>;
  advanceInstalledRevision(
    service: ReopenService,
    prior: ReopenReceipt,
    name: string,
    sources: readonly { readonly path: string; readonly source: string }[],
    deadline: number,
  ): Promise<ReopenReceipt>;
}
type ProjectManifest = {
  readonly version: string;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly karst?: unknown;
};
/** The rows of `eject.json` the proof compares. */
type ExportManifest = {
  readonly accepted: { readonly acceptedRevisionId: string; readonly head: ReopenReceipt["head"] };
  readonly projectAssetManifestId: string;
  readonly authored: readonly { readonly path: string }[];
  readonly assets: readonly { readonly path: string }[];
  readonly stylesheet?: unknown;
  readonly executionContract: { readonly modules: readonly unknown[] };
};

/** The `--compiler-directory` of the project's running Strada server process. */
/**
 * Stops `child`'s whole process group (pnpm starts Vite as a descendant) and waits for `child` to
 * exit; a group already gone is stopped.
 */
async function stopProcessGroup(child: ChildProcess): Promise<void> {
  const closed =
    child.exitCode === null && child.signalCode === null ? once(child, "exit") : undefined;
  try {
    process.kill(-child.pid!, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  await closed;
}

async function stradaCompilerDirectory(projectPath: string): Promise<string> {
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/u.test(pid)) continue;
    const command = await readFile(join("/proc", pid, "cmdline"), "utf8")
      .then((text) => text.split("\0"))
      .catch((): string[] => []);
    if (!command.some((part) => part.startsWith(projectPath) && part.includes("strada-lsp-server")))
      continue;
    const flag = command.indexOf("--compiler-directory");
    if (flag !== -1) return command[flag + 1]!;
  }
  throw new Error(`no Strada server process runs for ${projectPath}`);
}

describe.skipIf(!ENABLED)("native export install proof", () => {
  const roots: string[] = [];
  const children: ChildProcess[] = [];
  let database:
    | import("../../../scripts/test-postgres-database.js").SharedTestPostgresDatabase
    | undefined;
  const routesDatabases: import("../../../scripts/test-postgres-database.js").SharedTestPostgresDatabase[] =
    [];

  afterAll(async () => {
    await Promise.all(
      // Stop each fixture's complete process group before dropping its database so the server's
      // pool cannot outlive the package-manager process.
      children.map(stopProcessGroup),
    );
    await database?.close();
    await Promise.all(routesDatabases.map((opened) => opened.close()));
    await Promise.all(
      roots.map(async (root) => {
        // Directories only: a fixture root's package files link shared read-only templates.
        await execFile("find", [
          root,
          "-type",
          "d",
          "!",
          "-perm",
          "-u=rwx",
          "-exec",
          "chmod",
          "u+rwx",
          "{}",
          ";",
        ]).catch(() => undefined);
        await rm(root, { recursive: true, force: true });
      }),
    );
  }, 120_000);

  /** The selected release and the runtime archive it ships (`runtimePackage.path`). */
  let archive:
    | Promise<{
        runtimeArchive: Uint8Array;
        metadata: ReleaseMetadata;
        sansFont: ReadonlyMap<string, Uint8Array>;
      }>
    | undefined;
  type ReleaseMetadata = {
    readonly version: string;
    readonly runtimePackage: { readonly path: string; readonly integrity: string };
    readonly lifecycleScripts: { readonly generatedProject: readonly string[] };
    readonly libraryPartition: {
      readonly pins: readonly {
        parent: string;
        parentVersion: string;
        dependency: string;
        version: string;
      }[];
    };
  };
  const releaseArchive = (scratch: string) =>
    (archive ??= (async () => {
      const { prepareInstalledRelease } = await import("./helpers/installed-release.js");
      const release = await prepareInstalledRelease(await releaseCommit());
      const metadata = release.metadata as ReleaseMetadata;
      const unpacked = join(scratch, "release");
      await mkdir(unpacked);
      await run("tar", ["-xzf", release.path, "-C", unpacked], scratch);
      const runtimeArchive = new Uint8Array(
        await readFile(join(unpacked, "package", metadata.runtimePackage.path)),
      );
      expect(sha512(runtimeArchive)).toBe(metadata.runtimePackage.integrity);
      return {
        runtimeArchive,
        metadata,
        sansFont: releaseSansFont(join(unpacked, "package")),
      };
    })());
  /** The release policy an export reads, from the selected release's metadata and files. */
  const releasePolicyOf =
    ({ metadata, sansFont, runtimeArchive }: Awaited<ReturnType<typeof releaseArchive>>) =>
    async () => ({
      allowBuilds: metadata.lifecycleScripts.generatedProject,
      packages: { packages: {}, pins: metadata.libraryPartition.pins, patches: [] },
      sansFont: () => sansFont,
      runtimeArchive: async () => runtimeArchive,
    });

  /**
   * The project's `package.json` as `karst create` writes it for npm: the release packages, the
   * starter's Vite toolchain, the install-script allowlist and the closure-pin overrides. The fixture
   * host checks no release packages, so the stand-in installation keeps serving it. The fixture's
   * lock rows omit `peerDependenciesMeta`, so npm would read drizzle-orm's optional peers as
   * required when the eject records its server packages; each row takes its package's own.
   */
  const asCreatedProject = async (
    root: string,
    metadata: ReleaseMetadata,
    nativeFilesystem: boolean,
  ) => {
    const { projectManifest } = await import("../src/create-templates.js");
    const npmVersion = (await execFile(NPM, ["--version"])).stdout.trim();
    await writeFile(
      join(root, "package.json"),
      projectManifest(
        "created-project",
        metadata.version,
        "npm",
        npmVersion,
        metadata.lifecycleScripts.generatedProject,
        nativeFilesystem,
        metadata.libraryPartition.pins,
      ),
    );
    const lockPath = join(root, "package-lock.json");
    const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
      packages: Record<string, Record<string, unknown>>;
    };
    for (const [path, row] of Object.entries(lock.packages)) {
      if (row.peerDependencies === undefined) continue;
      const { peerDependenciesMeta } = JSON.parse(
        await readFile(join(root, path, "package.json"), "utf8"),
      ) as { peerDependenciesMeta?: unknown };
      if (peerDependenciesMeta !== undefined) row.peerDependenciesMeta = peerDependenciesMeta;
    }
    await writeFile(lockPath, JSON.stringify(lock));
  };

  /** Install an export resolving: the recorded lockfile keeps the fixture's stand-in rows. */
  const installExport = async (app: string) => {
    await rm(join(app, "package-lock.json"));
    await run(NPM, ["install", "--no-audit", "--no-fund"], app);
  };

  /** `npm run preview` (the built Node server) on a free loopback port, logging into `log`. */
  const startPreview = async (
    app: string,
    databaseUrl: string | undefined,
    log: { text: string },
  ) => {
    const port = await freePort();
    const preview = spawn(NPM, ["run", "preview"], {
      cwd: app,
      env: { ...spawnEnv(databaseUrl), HOST: "127.0.0.1", PORT: String(port) },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.push(preview);
    preview.stdout!.on("data", (chunk: Buffer) => {
      log.text += chunk.toString();
    });
    preview.stderr!.on("data", (chunk: Buffer) => {
      log.text += chunk.toString();
    });
    const origin = `http://127.0.0.1:${port}`;
    await expect
      .poll(
        () =>
          fetch(`${origin}/`, { headers: { accept: "text/html" } }).then(
            (response) => response.status,
            () => 0,
          ),
        {
          timeout: 60_000,
          interval: 250,
        },
      )
      .toBe(200)
      .catch((error: unknown) => {
        throw new Error(`preview did not serve:\n${log.text}`, { cause: error });
      });
    return {
      origin,
      stop: () => stopProcessGroup(preview),
    };
  };

  /**
   * Chrome renders `origin`'s home page until its `#count`, the Router `query()` read of
   * `countTodos`, shows `expected`. The read is a GET to `/_server/`, which a client-mode server
   * serves only because `countTodos` declares GET where it is defined; no server-function request
   * answers 405.
   */
  const rendersQueryRead = async (origin: string, expected: string, log: () => string) => {
    const { chromium } = createRequire(join(REPO, "packages/client-compiler/package.json"))(
      "playwright",
    ) as typeof import("playwright");
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      const calls: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      page.on("response", (response) => {
        if (new URL(response.url()).pathname.startsWith("/_server/"))
          calls.push(`${response.request().method()} ${response.status()} ${response.url()}`);
      });
      await page.goto(`${origin}/`);
      await expect
        .poll(
          () =>
            page
              .locator("#count")
              .textContent({ timeout: 1_000 })
              .catch(() => null),
          { timeout: 120_000, interval: 500 },
        )
        .toBe(expected)
        .catch((error: unknown) => {
          throw new Error(`no query read at ${origin}:\n${calls.join("\n")}\n${log()}`, {
            cause: error,
          });
        });
      expect(
        calls.some((call) => call.startsWith("GET 200 ")),
        calls.join("\n"),
      ).toBe(true);
      expect(
        calls.filter((call) => call.includes(" 405 ")),
        log(),
      ).toEqual([]);
      expect(pageErrors, log()).toEqual([]);
    } finally {
      await browser.close();
    }
  };

  it("installs the zipped export against the release's runtime archive, migrates, builds and reads/writes data in dev and preview", async () => {
    // Imports stay inside the gate so both lanes collect this file at no cost.
    const {
      HOME_PAGE_PATH,
      historySourcedFixture,
      startHistorySourcedRuntime,
      submitSource,
      waitForServed,
    } = await import("../../project-service/test/history-sourced-fixture.js");
    const { testProjectDependencies } =
      await import("../../project-service/test/project-dependencies-fixture.js");
    const { nodeEjectDependencies, runEjectCli } = await import("../src/eject-command.js");
    const { zipExport } = await import("../../browser-runtime/web/export-project.js");
    const { zipSync } = createRequire(join(REPO, "packages/browser-runtime/package.json"))(
      "fflate",
    ) as {
      zipSync: Parameters<typeof zipExport>[1];
    };

    const { openSharedTestPostgresDatabase } =
      await import("../../../scripts/test-postgres-database.js");
    const { Client } = await import("pg");
    database = await openSharedTestPostgresDatabase(Client);
    const { user, host, port: databasePort, database: databaseName } = database.config;
    const databaseUrl = `postgres://${user}@${host}:${databasePort}/${databaseName}`;
    const scratch = await mkdtemp(join(tmpdir(), "karst-export-install-"));
    roots.push(scratch);

    const release = await releaseArchive(scratch);
    const { metadata } = release;

    // A history-sourced project accepts the data function; the service process then stops.
    // Native Drizzle is a Postgres feature; a SQLite project refuses the import (KST_SQL_ON_SQLITE_PROJECT).
    const fixture = await historySourcedFixture({ opening: true, databaseKind: "pglite" });
    roots.push(fixture.root);
    await asCreatedProject(fixture.root, metadata, false);
    const selected = { ...fixture, installed: await testProjectDependencies(fixture.root) };
    const started = await startHistorySourcedRuntime(selected);
    try {
      await waitForServed(started.runtime, 0);
      const edited = await submitSource(
        started.runtime,
        HOME_PAGE_PATH,
        HOME,
        "export-install-edit",
        [
          { path: "src/schema.ts", text: SCHEMA },
          { path: "src/todos.ts", text: TODOS },
        ],
      );
      if (edited.kind !== "accepted") throw new Error(JSON.stringify(edited));
      await waitForServed(started.runtime, 1);
    } finally {
      await started.service.close();
    }

    // `karst eject --native` by a read-only open, as the export-only sandbox runs it.
    const exported = join(scratch, "exported");
    const errors: string[] = [];
    expect(
      await runEjectCli([exported, "--native", "--name", "karstbox"], {
        ...nodeEjectDependencies(),
        cwd: selected.project.root,
        releasePolicy: releasePolicyOf(release),
        io: { out: () => {}, error: (message) => errors.push(message) },
      }),
      errors.join("\n"),
    ).toBe(0);

    // The page's zip, unzipped by a standard tool.
    const zip = zipExport(await readTree(exported), zipSync);
    const zipPath = join(scratch, "karstbox-export.zip");
    await writeFile(zipPath, zip);
    const app = join(scratch, "app");
    await run("unzip", ["-q", zipPath, "-d", app], scratch);
    // An ordinary exported module may access Drizzle during evaluation. Add this probe only
    // after export: Karst admits database uses inside server functions, not at module scope.
    const todosPath = join(app, "src/todos.ts");
    await writeFile(
      todosPath,
      `/// <reference types="vite/client" />\n${await readFile(todosPath, "utf8")}\nif (import.meta.env.SSR && typeof drizzle.select !== "function") throw new Error("database bootstrap ran too late");\n`,
    );
    // Client mode: the server never loads the page module, so only the definition declares GET.
    expect(await readFile(join(app, "vite.config.ts"), "utf8")).toContain("ssr: false,");
    // The export carries its own TypeScript, which `tsc --noEmit` below runs.
    expect(JSON.parse(await readFile(join(app, "package.json"), "utf8"))).toMatchObject({
      scripts: { dev: "vite", build: "vite build", preview: "node dist/server/node.js" },
      dependencies: { karst: "file:.karst-release/karst-runtime.tgz" },
      devDependencies: { typescript: "7.1.0-dev.20261011.1" },
    });
    // The zip carries the release's runtime archive and a lockfile that names it.
    expect(new Uint8Array(await readFile(join(app, ".karst-release/karst-runtime.tgz")))).toEqual(
      release.runtimeArchive,
    );
    expect(existsSync(join(app, ".karst-release/karst.tgz"))).toBe(false);
    const recorded = JSON.parse(await readFile(join(app, "package-lock.json"), "utf8")) as {
      packages: Record<string, { resolved?: string; integrity?: string }>;
    };
    expect(recorded.packages["node_modules/karst"]).toMatchObject({
      integrity: metadata.runtimePackage.integrity,
    });

    await installExport(app);
    const installed = JSON.parse(
      await readFile(join(app, "node_modules/karst/package.json"), "utf8"),
    ) as {
      readonly exports: Readonly<Record<string, unknown>>;
    };
    expect(Object.keys(installed.exports).sort()).toEqual([
      "./auth",
      "./catalog",
      "./catalog/logic",
      "./catalog/theme.css",
      "./catalog/themes/*.css",
      "./chat",
      "./db",
      "./db/d1",
      "./db/durable-object",
      "./db/postgres",
      "./db/schema",
      "./db/schema-emit",
      "./db/sqlite",
      "./programs",
      "./reactive-data",
      "./storage",
      "./templates",
    ]);
    await run(join(app, "node_modules/.bin/tsc"), ["--noEmit"], app);
    await run(NPM, ["run", "db:migrate"], app, 600_000, databaseUrl);
    await run(NPM, ["run", "db:generate"], app, 600_000, databaseUrl);
    expect(await readdir(join(app, "drizzle"))).toEqual(["20000101000000_initial"]);
    await run(NPM, ["run", "build"], app, 600_000, databaseUrl);

    const logged = { text: "" };
    const { origin } = await startPreview(app, databaseUrl, logged);
    const log = (): string => logged.text;
    const shell = await (await fetch(`${origin}/`)).text();
    expect(shell, log()).toMatch(/<script type="module"[^>]*src="\/assets\/[^"]+\.js"/u);

    // The data function stayed on the server: the client bundle holds a reference, not its body.
    const manifest = JSON.parse(
      await readFile(join(app, "dist/server/.vite/solid-server-functions.json"), "utf8"),
    ) as {
      readonly functions: readonly { readonly id: string; readonly name: string }[];
    };
    const listTodos = manifest.functions.find((entry) => entry.name === "listTodos");
    if (listTodos === undefined)
      throw new Error(`no listTodos server function: ${JSON.stringify(manifest)}`);
    // Exported applications carry no runtime tracking: no evidence attribute or
    // table in the document, no registration calls or page observation in the client bundle.
    expect(shell).not.toContain("data-tro");
    for (const asset of await readdir(join(app, "dist/client/assets"))) {
      if (!asset.endsWith(".js")) continue;
      const text = await readFile(join(app, "dist/client/assets", asset), "utf8");
      expect(text).not.toContain("data-path-mismatch");
      for (const marker of ["_$track", "data-tro", "karst.runtime-observation"])
        expect(text, `${asset} holds ${marker}`).not.toContain(marker);
    }

    const invoke = async (base: string) => {
      const call = await fetch(`${base}/_server/data/${encodeURIComponent(listTodos.id)}`, {
        method: "POST",
        headers: { Origin: base, "X-Server-Function-Format": "9" },
      });
      const body = await call.text();
      expect(call.status, `${body}\n${log()}`).toBe(200);
      expect(body).toContain("exported-data");
    };
    await invoke(origin);
    const missing = manifest.functions.find((entry) => entry.name === "missingTodo");
    if (missing === undefined) throw new Error("no missingTodo server function");
    const refusal = await fetch(`${origin}/_server/data/${encodeURIComponent(missing.id)}`, {
      method: "POST",
      headers: { Origin: origin, "X-Server-Function-Format": "9" },
    });
    expect(refusal.status).toBe(500);
    expect(refusal.headers.get("x-server-function-error")).toBe(
      "KST_WRITE_TARGET_STALE: record-not-found",
    );
    expect(await refusal.text()).toContain("refresh-row-and-retry");
    // `invoke` wrote the one row the built app's query read counts.
    await rendersQueryRead(origin, "todos:1", log);

    // Fetch only the client module to register its function id, then invoke before any page
    // render. Its module-scope probe proves bootstrap ran before the server module.
    const devPort = await freePort();
    const dev = spawn(
      NPM,
      ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(devPort), "--strictPort"],
      {
        cwd: app,
        env: spawnEnv(databaseUrl),
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    children.push(dev);
    dev.stdout!.on("data", (chunk: Buffer) => {
      logged.text += chunk.toString();
    });
    dev.stderr!.on("data", (chunk: Buffer) => {
      logged.text += chunk.toString();
    });
    const devOrigin = `http://127.0.0.1:${devPort}`;
    await expect
      .poll(
        () =>
          fetch(`${devOrigin}/src/todos.ts`).then(
            (response) => response.status,
            () => 0,
          ),
        {
          timeout: 60_000,
          interval: 250,
        },
      )
      .toBe(200);
    await invoke(devOrigin);
    await rendersQueryRead(devOrigin, "todos:2", log);
    const client = new Client(database.config);
    await client.connect();
    try {
      expect((await client.query('select title from "todo" order by id')).rows).toEqual([
        { title: "exported-data" },
        { title: "exported-data" },
      ]);
    } finally {
      await client.end();
    }
  }, 1_800_000);
  it("exports a SQLite project to a node:sqlite file it creates and migrates at its first data call", async () => {
    const {
      HOME_PAGE_PATH,
      historySourcedFixture,
      startHistorySourcedRuntime,
      submitSource,
      waitForServed,
    } = await import("../../project-service/test/history-sourced-fixture.js");
    const { testProjectDependencies } =
      await import("../../project-service/test/project-dependencies-fixture.js");
    const { nodeEjectDependencies, runEjectCli } = await import("../src/eject-command.js");
    const { DatabaseSync } = await import("node:sqlite");
    expect(SQLITE_TODOS).not.toContain("drizzle");
    const scratch = await mkdtemp(join(tmpdir(), "karst-export-sqlite-"));
    roots.push(scratch);
    const release = await releaseArchive(scratch);

    const fixture = await historySourcedFixture({ opening: true, databaseKind: "sqlite" });
    roots.push(fixture.root);
    await asCreatedProject(fixture.root, release.metadata, false);
    const selected = { ...fixture, installed: await testProjectDependencies(fixture.root) };
    const started = await startHistorySourcedRuntime(selected);
    try {
      await waitForServed(started.runtime, 0);
      const edited = await submitSource(
        started.runtime,
        HOME_PAGE_PATH,
        HOME,
        "export-sqlite-edit",
        [
          { path: "src/schema.ts", text: SCHEMA },
          { path: "src/todos.ts", text: SQLITE_TODOS },
        ],
      );
      if (edited.kind !== "accepted") throw new Error(JSON.stringify(edited));
      await waitForServed(started.runtime, 1);
    } finally {
      await started.service.close();
    }

    // No `--database`: a SQLite project exports SQLite.
    const app = join(scratch, "app");
    const errors: string[] = [];
    expect(
      await runEjectCli([app, "--native", "--name", "sqlite-app"], {
        ...nodeEjectDependencies(),
        cwd: selected.project.root,
        releasePolicy: releasePolicyOf(release),
        io: { out: () => {}, error: (message) => errors.push(message) },
      }),
      errors.join("\n"),
    ).toBe(0);
    const declared = JSON.parse(await readFile(join(app, "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(declared.dependencies).not.toHaveProperty("pg");
    expect(declared.devDependencies).not.toHaveProperty("@types/pg");

    await installExport(app);
    await run(join(app, "node_modules/.bin/tsc"), ["--noEmit"], app);
    // The shipped snapshot is drizzle-kit's own: generating again writes no migration.
    await run(NPM, ["run", "db:generate"], app);
    expect(await readdir(join(app, "drizzle"))).toEqual(["20000101000000_initial"]);
    await run(NPM, ["run", "build"], app);

    // The first data call creates `data/app.sqlite` and applies the migration; no `db:migrate` ran.
    const file = join(app, "data/app.sqlite");
    expect(existsSync(file)).toBe(false);
    const logged = { text: "" };
    const log = (): string => logged.text;
    const preview = await startPreview(app, undefined, logged);
    const manifest = JSON.parse(
      await readFile(join(app, "dist/server/.vite/solid-server-functions.json"), "utf8"),
    ) as { readonly functions: readonly { readonly id: string; readonly name: string }[] };
    const functionId = (name: string) => {
      const found = manifest.functions.find((entry) => entry.name === name);
      if (found === undefined) throw new Error(`no ${name} server function`);
      return encodeURIComponent(found.id);
    };
    const invoke = async (base: string) => {
      const call = await fetch(`${base}/_server/data/${functionId("listTodos")}`, {
        method: "POST",
        headers: { Origin: base, "X-Server-Function-Format": "9" },
      });
      const body = await call.text();
      expect(call.status, `${body}\n${log()}`).toBe(200);
      expect(body).toContain("exported-data");
    };
    await invoke(preview.origin);
    const refusal = await fetch(`${preview.origin}/_server/data/${functionId("missingTodo")}`, {
      method: "POST",
      headers: { Origin: preview.origin, "X-Server-Function-Format": "9" },
    });
    expect(refusal.status).toBe(500);
    expect(refusal.headers.get("x-server-function-error")).toBe(
      "KST_WRITE_TARGET_STALE: record-not-found",
    );
    await rendersQueryRead(preview.origin, "todos:1", log);
    await preview.stop();

    // Dev opens the same file; `db:migrate` finds nothing left to apply.
    await run(NPM, ["run", "db:migrate"], app);
    const devPort = await freePort();
    const dev = spawn(
      NPM,
      ["run", "dev", "--", "--host", "127.0.0.1", "--port", String(devPort), "--strictPort"],
      { cwd: app, env: spawnEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    children.push(dev);
    dev.stdout!.on("data", (chunk: Buffer) => {
      logged.text += chunk.toString();
    });
    dev.stderr!.on("data", (chunk: Buffer) => {
      logged.text += chunk.toString();
    });
    const devOrigin = `http://127.0.0.1:${devPort}`;
    await expect
      .poll(
        () =>
          fetch(`${devOrigin}/src/todos.ts`).then(
            (response) => response.status,
            () => 0,
          ),
        { timeout: 60_000, interval: 250 },
      )
      .toBe(200);
    await invoke(devOrigin);
    await rendersQueryRead(devOrigin, "todos:2", log);
    await stopProcessGroup(dev);

    const observer = new DatabaseSync(file, { readOnly: true });
    try {
      expect(observer.prepare("select title from todo").all()).toEqual([
        { title: "exported-data" },
        { title: "exported-data" },
      ]);
      expect(observer.prepare("select count(*) as n from __drizzle_migrations").get()).toEqual({
        n: 1,
      });
    } finally {
      observer.close();
    }
  }, 1_800_000);

  it("regenerates the schema from the collections in src/, through to the database", async () => {
    const {
      HOME_PAGE_PATH,
      historySourcedFixture,
      startHistorySourcedRuntime,
      submitSource,
      waitForServed,
    } = await import("../../project-service/test/history-sourced-fixture.js");
    const { testProjectDependencies } =
      await import("../../project-service/test/project-dependencies-fixture.js");
    const { nodeEjectDependencies, runEjectCli } = await import("../src/eject-command.js");
    const { openSharedTestPostgresDatabase } =
      await import("../../../scripts/test-postgres-database.js");
    const { Client } = await import("pg");

    const scratch = await mkdtemp(join(tmpdir(), "karst-export-schema-"));
    roots.push(scratch);
    const release = await releaseArchive(scratch);
    const { metadata } = release;

    // Evaluation order (label, visit, order, page, event, note) differs from path order, because
    // `src/a-orders.ts` imports `src/z-visits.ts`, and from the name order the emitter sorts into.
    const ORDERS = `import { collection } from "karst/db";
import "./z-visits";

export const Orders = collection("order", {
  title: { type: "text", required: true },
  visit: { type: "relationship", collection: "visit" },
});
`;
    const sources = [
      {
        path: "lib/labels.ts",
        text: 'import { collection } from "karst/db";\ncollection("label", { text: { type: "text" } });\n',
      },
      { path: "src/a-orders.ts", text: ORDERS },
      {
        path: "src/m-events.ts",
        text: 'import { collection } from "karst/db";\ncollection("event", { path: { type: "text" } });\n',
      },
      {
        path: "src/s-notes.ts",
        text: `"use server";
import { collection, find } from "karst/db";

const Notes = collection("note", { body: { type: "text" } });

export async function listNotes() {
  return find({ collection: "note" });
}
`,
      },
      {
        path: "src/z-visits.ts",
        text: 'import { collection } from "karst/db";\nconst Visits = collection("visit", { path: { type: "text" } });\n',
      },
    ];
    const TABLES = ["event", "label", "note", "order", "page", "visit"];

    const fixture = await historySourcedFixture({ opening: true });
    roots.push(fixture.root);
    await asCreatedProject(fixture.root, metadata, false);
    const selected = { ...fixture, installed: await testProjectDependencies(fixture.root) };
    const started = await startHistorySourcedRuntime(selected);
    try {
      await waitForServed(started.runtime, 0);
      const edited = await submitSource(
        started.runtime,
        HOME_PAGE_PATH,
        // A collection in a page module with JSX and a Solid import.
        `import { collection } from "karst/db";
import { For } from "solid-js";

collection("page", { path: { type: "text" } });

export default function Home() {
  return <main id="exported"><For each={[1]}>{(row) => <i>{row}</i>}</For></main>;
}
`,
        "export-schema-edit",
        sources,
      );
      if (edited.kind !== "accepted") throw new Error(JSON.stringify(edited));
      await waitForServed(started.runtime, 1);
    } finally {
      await started.service.close();
    }

    const app = join(scratch, "exported");
    const errors: string[] = [];
    // The fixture is a SQLite project, which exports SQLite by default (project.md); this case
    // migrates a Postgres database, so it asks for one.
    expect(
      await runEjectCli([app, "--native", "--database", "postgres", "--name", "schema"], {
        ...nodeEjectDependencies(),
        cwd: selected.project.root,
        releasePolicy: releasePolicyOf(release),
        io: { out: () => {}, error: (message) => errors.push(message) },
      }),
      errors.join("\n"),
    ).toBe(0);
    expect(await readFile(join(app, "karst/collections.ts"), "utf8")).toContain(
      'import "../lib/labels.ts";\nimport "../src/a-orders.ts";\nimport "../src/m-events.ts";\n' +
        'import "../src/routes/index.tsx";\nimport "../src/s-notes.ts";\nimport "../src/z-visits.ts";\n',
    );
    await installExport(app);

    // A declaring module that imports the catalog, whose Lucide imports need the server build. The
    // edit is in the export because this fixture's stand-in `karst` has no catalog declarations.
    const pageModule = join(app, "src/routes/index.tsx");
    await writeFile(
      pageModule,
      (await readFile(pageModule, "utf8"))
        .replace(
          'import { For } from "solid-js";',
          'import { Button } from "karst/catalog";\nimport { For } from "solid-js";',
        )
        .replace('<main id="exported">', '<main id="exported"><Button>button</Button>'),
    );

    const generated = async () => ({
      schema: await readFile(join(app, "db/schema.ts"), "utf8"),
      registry: await readFile(join(app, "karst-env.d.ts"), "utf8"),
    });
    const exported = await generated();
    for (const table of TABLES) expect(exported.schema).toContain(`as "${table}"`);

    // Unchanged declarations: the same bytes and no migration, so no table is lost. `run` passes
    // no DATABASE_URL, and `karst/db.server.ts` is not loaded.
    await run(NPM, ["run", "db:generate"], app);
    expect(await generated()).toEqual(exported);
    expect(await readdir(join(app, "drizzle"))).toEqual(["20000101000000_initial"]);
    await run(join(app, "node_modules/.bin/tsc"), ["--noEmit"], app);

    // A field added in src/, with a call that type-fails until the registry regenerates.
    await writeFile(
      join(app, "src/a-orders.ts"),
      ORDERS.replace(
        'title: { type: "text", required: true },',
        'title: { type: "text", required: true },\n  priority: { type: "number" },',
      ),
    );
    await writeFile(
      join(app, "src/prioritize.ts"),
      `import { create } from "karst/db";
export async function prioritize() {
  "use server";
  return create({ collection: "order", data: { title: "first", priority: 1 } });
}
`,
    );
    await expect(run(join(app, "node_modules/.bin/tsc"), ["--noEmit"], app)).rejects.toThrow(
      "priority",
    );
    await run(NPM, ["run", "db:generate"], app);
    const changed = await generated();
    expect(changed.schema).toContain('["priority"]: __karstPg.doublePrecision("priority")');
    expect(changed.registry).toContain('readonly "priority"');
    for (const table of TABLES) expect(changed.schema).toContain(`as "${table}"`);
    const migrations = (await readdir(join(app, "drizzle"))).sort();
    expect(migrations).toHaveLength(2);
    const added = await readFile(join(app, "drizzle", migrations[1]!, "migration.sql"), "utf8");
    expect(added).toContain('ALTER TABLE "order" ADD COLUMN "priority"');
    expect(added).not.toContain("DROP");
    await run(join(app, "node_modules/.bin/tsc"), ["--noEmit"], app);

    const opened = await openSharedTestPostgresDatabase(Client);
    routesDatabases.push(opened);
    const { user, host, port, database: databaseName } = opened.config;
    await run(
      NPM,
      ["run", "db:migrate"],
      app,
      600_000,
      `postgres://${user}@${host}:${port}/${databaseName}`,
    );
    const client = new Client(opened.config);
    await client.connect();
    try {
      const { rows } = await client.query(
        "select column_name from information_schema.columns where table_name = 'order' and column_name = 'priority'",
      );
      expect(rows).toEqual([{ column_name: "priority" }]);
    } finally {
      await client.end();
    }

    // A declaration Karst would refuse: coded on stderr, non-zero, nothing written, and
    // `db:generate` stops before drizzle-kit.
    await writeFile(
      join(app, "src/m-events.ts"),
      'import { collection } from "karst/db";\ncollection("event", { state: { type: "enum", values: [] } });\n',
    );
    for (const script of ["db:schema", "db:generate"]) {
      await expect(run(NPM, ["run", script], app)).rejects.toThrow(
        /exited 1[\s\S]*KST_COLLECTION_DECLARATION_NOT_REPRESENTABLE: /u,
      );
    }
    expect(await generated()).toEqual(changed);
    expect((await readdir(join(app, "drizzle"))).sort()).toEqual(migrations);

    // A collection that no longer runs leaves the schema and says so, on the way to a DROP. The
    // declaration in a function is one case; a missing manifest line is the same path.
    await writeFile(
      join(app, "src/m-events.ts"),
      'import { collection } from "karst/db";\nexport const later = () => collection("event", { path: { type: "text" } });\n',
    );
    const { stderr } = await run(NPM, ["run", "db:generate"], app);
    expect(stderr).toContain('collection "event" no longer runs from karst/collections.ts');
    expect((await generated()).schema).not.toContain('as "event"');
    const dropped = (await readdir(join(app, "drizzle"))).sort();
    expect(dropped).toHaveLength(3);
    expect(await readFile(join(app, "drizzle", dropped[2]!, "migration.sql"), "utf8")).toContain(
      'DROP TABLE "event"',
    );
  }, 1_800_000);

  /**
   * `karst start` in a compatible export (plan T6). The exported revision and the reopened project's
   * first revision share every content identity of the authored files: the capture's content id,
   * the normalized project id, the per-file rows of `eject.json`, the asset manifest and the
   * compiled stylesheet. The source manifest id does not join them, since it also commits to the
   * dependency files, which the export rewrites; the session, head and record ids belong to the new
   * history.
   *
   * The export's `typescript` declaration (and npm's `valibot` override) coexists with the release's
   * own TypeScript: the project root resolves `tsc` to the export's TypeScript and the running
   * Strada checker loads the release's `dist/typescript` (6.0.3).
   */
  /**
   * `vite` dev in an installed export renders `/`, whose `#home` holds a catalog `Button` with a
   * Lucide icon. Vite pre-bundles dependencies into `node_modules/.vite`; a dependency of `karst`
   * imported from there resolves only where the manager hoists it, which pnpm does not. The app's
   * Tailwind build skips `node_modules`, so the button's classes have rules only through the
   * catalog theme's candidate list; the icon loads alone, never through the barrel of every icon.
   * `karst` is pre-bundled; the Kobalte its chunks import resolves from where `karst` is installed.
   */
  const servesCatalogPageInDev = async (app: string) => {
    const port = await freePort();
    const log = { text: "" };
    const dev = spawn(
      join(app, "node_modules/.bin/vite"),
      ["--host", "127.0.0.1", "--port", String(port), "--strictPort"],
      { cwd: app, env: spawnEnv(), detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    children.push(dev);
    dev.stdout!.on("data", (chunk: Buffer) => {
      log.text += chunk.toString();
    });
    dev.stderr!.on("data", (chunk: Buffer) => {
      log.text += chunk.toString();
    });
    const origin = `http://127.0.0.1:${port}`;
    const { chromium } = createRequire(join(REPO, "packages/client-compiler/package.json"))(
      "playwright",
    ) as typeof import("playwright");
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      await expect
        .poll(
          () =>
            fetch(`${origin}/`).then(
              (response) => response.status,
              () => 0,
            ),
          {
            timeout: 60_000,
            interval: 250,
          },
        )
        .toBe(200);
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      const lucide: string[] = [];
      const unbundledKarst: string[] = [];
      page.on("request", (request) => {
        const url = request.url();
        if (url.includes("/karst/dist/")) unbundledKarst.push(url);
        if (url.includes("/@lucide/solid/")) lucide.push(url.replace(/^.*\/@lucide\/solid\//u, ""));
      });
      await page.goto(`${origin}/`);
      await expect
        .poll(
          () =>
            page
              .locator("#home button")
              .textContent({ timeout: 1_000 })
              .catch(() => null),
          {
            timeout: 120_000,
            interval: 500,
          },
        )
        .toBe("Go");
      expect(pageErrors, log.text).toEqual([]);
      const button = await page.locator("#home button").evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          display: style.display,
          paddingLeft: style.paddingLeft,
          radius: style.borderRadius,
          icon: element.querySelector("svg.lucide") !== null,
        };
      });
      expect(button).toEqual({
        display: expect.stringMatching(/flex$/u),
        paddingLeft: "16px",
        radius: expect.not.stringMatching(/^0px$/u),
        icon: true,
      });
      expect(lucide.filter((url) => url.startsWith("dist/source/icons/plus.jsx"))).toHaveLength(1);
      expect(lucide.filter((url) => url.startsWith("dist/source/lucide-solid.jsx"))).toEqual([]);
      // Dev pre-bundles karst: the catalog comes from node_modules/.vite, not module by module.
      expect(unbundledKarst).toEqual([]);
      expect(log.text).not.toMatch(/Failed to resolve import/u);
    } finally {
      await browser.close();
      await stopProcessGroup(dev);
    }
  };

  const reopen = (manager: "pnpm" | "npm") => async () => {
    const harness = (await import(
      pathToFileURL(join(REPO, "tools/standalone-distribution/harness.mjs")).href
    )) as ReopenHarness;
    const { createInstalledProject, prepareInstalledRelease } =
      await import("./helpers/installed-release.js");
    const { EXPORTED_TYPESCRIPT_VERSION } = await import("../src/create-templates.js");
    const scratch = await mkdtemp(join(tmpdir(), "karst-export-reopen-"));
    roots.push(scratch);
    const release = await prepareInstalledRelease(await releaseCommit());

    const NOTES_SCHEMA =
      'import { collection } from "karst/db";\n\nexport const Notes = collection("note", {\n  title: { type: "text", required: true },\n});\n';
    const NOTES_ROUTE = (saved: string) =>
      `import { create, find } from "karst/db";

export async function GET() {
  return { titles: (await find({ collection: "note" })).map((row) => row.title).sort(), saved: ${JSON.stringify(saved)} };
}
export async function POST(event: { request: Request }) {
  const body = (await event.request.json()) as { title: string };
  await create({ collection: "note", data: { title: body.title } });
  return new Response(null, { status: 201 });
}
`;
    const created: Record<string, string> = {
      "src/schema.ts": NOTES_SCHEMA,
      "src/router.ts": `import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { pageRoutes } from "virtual:file-routes";

export const Router = createRouter({ routes: fileRoutes(pageRoutes) });
`,
      "src/app.tsx": `import { Router } from "./router";
import "./app.css";

export default function App() {
  return <main id="reopened"><Router /></main>;
}
`,
      // A catalog component: its Kobalte primitive is a dependency of `karst`, not of the project.
      "src/routes/index.tsx":
        'import { Plus } from "@lucide/solid";\nimport { Button } from "karst/catalog";\n\nexport default function Home() {\n  return <main id="home"><h1>Home</h1><Button><Plus />Go</Button></main>;\n}\n',
      "src/routes/notes/index.tsx": `export const route = { info: { list: "note" } };
export default function Notes() {
  return <h1 id="notes">Notes</h1>;
}
`,
      "src/routes/notes/[id].tsx": `import { useParams } from "@solidjs/router";

export const route = { info: { record: "note" } };
export default function Note() {
  const params = useParams();
  return <h1 id="note">Note {params.id}</h1>;
}
`,
      "src/routes/api/notes.ts": NOTES_ROUTE("exported"),
    };
    const PNG = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
      "base64",
    );

    // The project's own `karst`, with the release packages `karst create` records.
    const createEnvironment: NodeJS.ProcessEnv = {
      ...spawnEnv(),
      PATH: `${join(REPO, "node_modules", ".bin")}:${process.env.PATH ?? ""}`,
    };
    delete createEnvironment.CI;
    const projectPath = await createInstalledProject(
      release,
      scratch,
      createEnvironment,
      manager === "npm" ? ["--use-npm"] : [],
    );
    const project = { projectPath, localBin: join(projectPath, "node_modules/.bin/karst") };
    expect(
      (JSON.parse(await readFile(join(projectPath, "package.json"), "utf8")) as ProjectManifest)
        .dependencies.karst,
    ).toBe("file:.karst-release/karst.tgz");
    for (const [path, text] of Object.entries(created)) {
      await mkdir(join(projectPath, path, ".."), { recursive: true });
      await writeFile(join(projectPath, path), text);
    }
    await writeFile(join(projectPath, "public/logo.png"), PNG);
    const configPath = (root: string) => join(root, "karst.config.json");
    const withConfig = async (root: string, change: Record<string, unknown>) => {
      const config = JSON.parse(await readFile(configPath(root), "utf8")) as object;
      await writeFile(configPath(root), `${JSON.stringify({ ...config, ...change }, null, 2)}\n`);
    };
    await withConfig(projectPath, { routing: { directory: "src/routes", pages: "files" } });

    const running: ReopenService[] = [];
    const start = async (target: ReopenProject) => {
      const service = await harness.startInstalledProjectService({
        project: target,
        repositoryRoot: REPO,
        denyCheckout: true,
        startupTimeoutMs: 420_000,
      });
      running.push(service);
      return service;
    };
    const stop = async (service: ReopenService) => {
      running.splice(running.indexOf(service), 1);
      await harness.stopInstalledProjectService(service);
    };
    const eject = async (target: ReopenProject, out: string) => {
      const result = await harness.runCheckoutDeniedInstalledProjectCommand({
        project: target,
        repositoryRoot: REPO,
        args: ["eject", out, "--native", "--karst-compatible", "--name", "reopened"],
        timeout: 300_000,
      });
      expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0);
      return JSON.parse(await readFile(join(out, "eject.json"), "utf8")) as ExportManifest;
    };
    const digests = async (root: string) =>
      new Map(
        [...(await readTree(root))].map(
          ([path, bytes]) => [path, createHash("sha256").update(bytes).digest("hex")] as const,
        ),
      );
    /** The files Karst captures: everything under `src/` and `public/`. */
    const authored = async (root: string) =>
      new Map([
        ...[...(await digests(join(root, "src")))].map(
          ([path, id]) => [`src/${path}`, id] as const,
        ),
        ...[...(await digests(join(root, "public")))].map(
          ([path, id]) => [`public/${path}`, id] as const,
        ),
      ]);

    try {
      // The exported revision is durable: the project stops before the offline export, and the
      // running service answers the first one.
      const original = await start(project);
      const live = join(scratch, "live");
      const liveManifest = await eject(project, live);
      await stop(original);
      const out = join(scratch, "out");
      const exported = await eject(project, out);
      expect(exported).toEqual(liveManifest);

      // The default runtime-archive export installs frozen and serves the catalog page in dev.
      const runtimeOut = join(scratch, "runtime");
      const runtimeExport = await harness.runCheckoutDeniedInstalledProjectCommand({
        project,
        repositoryRoot: REPO,
        args: ["eject", runtimeOut, "--native", "--name", "reopened"],
        timeout: 300_000,
      });
      expect(runtimeExport.code, `${runtimeExport.stdout}\n${runtimeExport.stderr}`).toBe(0);
      await run(
        manager,
        manager === "pnpm" ? ["install", "--frozen-lockfile"] : ["ci"],
        runtimeOut,
      );
      await servesCatalogPageInDev(runtimeOut);
      expect(await digests(out)).toEqual(await digests(live));
      expect(exported.accepted.head.projectId).toBe(original.opening.receipt.head.projectId);

      // The exported `src/` and `public/` are the accepted files, and the state stays behind.
      const exportedAuthored = await authored(out);
      expect([...exportedAuthored.keys()].sort()).toEqual(
        [...exported.authored, ...exported.assets].map((row) => row.path).sort(),
      );
      const projectAuthored = await authored(projectPath);
      for (const [path, id] of exportedAuthored) expect(id, path).toBe(projectAuthored.get(path));
      await expect(readdir(join(out, ".karst"))).rejects.toMatchObject({ code: "ENOENT" });
      const manifest = JSON.parse(
        await readFile(join(out, "package.json"), "utf8"),
      ) as ProjectManifest;
      expect(manifest).toMatchObject({
        dependencies: { karst: "file:.karst-release/karst.tgz" },
        devDependencies: { typescript: EXPORTED_TYPESCRIPT_VERSION },
      });
      expect(manifest.karst).toBeUndefined();

      // The export's note states this install; `karst start` opens the installed tree.
      const lockfile = manager === "pnpm" ? "pnpm-lock.yaml" : "package-lock.json";
      const frozen = manager === "pnpm" ? ["install", "--frozen-lockfile"] : ["ci"];
      expect(await readFile(join(out, "README.md"), "utf8")).toContain(
        `Install with \`${manager} ${frozen.join(" ")}\``,
      );
      await run(manager, frozen, out);
      const dependencyFiles = async () => ({
        manifest: await readFile(join(out, "package.json"), "utf8"),
        lockfile: await readFile(join(out, lockfile), "utf8"),
      });
      const installedDependencyFiles = await dependencyFiles();

      const reopened = { projectPath: out, localBin: join(out, "node_modules/.bin/karst") };
      let service = await start(reopened);
      const opening = service.opening.receipt;
      expect(opening.head.seq).toBe(0);
      expect(opening.head.sessionId).not.toBe(exported.accepted.head.sessionId);
      expect(opening.contentId).toBe(original.opening.receipt.contentId);
      expect(opening.head.projectId).toBe(exported.accepted.head.projectId);
      expect(await authored(out)).toEqual(exportedAuthored);
      expect(await dependencyFiles()).toEqual(installedDependencyFiles);
      // A second export reads the reopened revision's rows from its accepted history.
      const again = await eject(reopened, join(scratch, "again"));
      expect(again.accepted.acceptedRevisionId).not.toBe(exported.accepted.acceptedRevisionId);
      expect(again.authored).toEqual(exported.authored);
      expect(again.assets).toEqual(exported.assets);
      expect(again.projectAssetManifestId).toBe(exported.projectAssetManifestId);
      expect(again.stylesheet).toEqual(exported.stylesheet);
      expect(again.executionContract.modules).toEqual(exported.executionContract.modules);

      // A follow-up save is a new revision, served with the reopened project's own database.
      const followUp = await harness.advanceInstalledRevision(
        service,
        opening,
        "follow-up",
        [{ path: "src/routes/api/notes.ts", source: NOTES_ROUTE("after-reopen") }],
        Date.now() + 300_000,
      );
      expect(followUp.head).toMatchObject({ sessionId: opening.head.sessionId, seq: 1 });
      const notes = new URL("api/notes", service.browserUrl).href;
      const json = { accept: "application/json", "content-type": "application/json" };
      const posted = await fetch(notes, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ title: "reopened" }),
      });
      expect(posted.status).toBe(201);
      expect(await (await fetch(notes, { headers: json })).json()).toEqual({
        titles: ["reopened"],
        saved: "after-reopen",
      });
      const page = await fetch(new URL("notes/1", service.browserUrl), {
        headers: { accept: "text/html" },
      });
      expect(page.status).toBe(200);

      // `db:schema` runs on the full release's `karst/db/schema-emit`, beside the running service:
      // the unchanged schema writes nothing, and neither its `karst-env.d.ts` nor the one Karst's
      // checker writes breaks the export's own typecheck or disturbs the project.
      const runScript = (name: string) =>
        run(manager, manager === "pnpm" ? [name] : ["run", name], out);
      const schemaPath = join(out, "db/schema.ts");
      const schema = await readFile(schemaPath, "utf8");
      await run(join(out, "node_modules/.bin/tsc"), ["--noEmit"], out);
      await runScript("db:generate");
      expect(await readFile(schemaPath, "utf8")).toBe(schema);
      expect(await readdir(join(out, "drizzle"))).toEqual(["20000101000000_initial"]);
      await run(join(out, "node_modules/.bin/tsc"), ["--noEmit"], out);
      const inspected = await harness.runCheckoutDeniedInstalledProjectCommand({
        project: reopened,
        repositoryRoot: REPO,
        args: ["inspect"],
      });
      harness.assertInspectionShowsReceipt(inspected.stdout, followUp);

      // A field saved in `src/` is a revision here and a migration in the export, which binds the
      // created project's SQLite (project.md: a native eject defaults to the project's engine).
      const field = await harness.advanceInstalledRevision(
        service,
        followUp,
        "field",
        [
          {
            path: "src/schema.ts",
            source: NOTES_SCHEMA.replace(
              "required: true },\n",
              'required: true },\n  priority: { type: "number" },\n',
            ),
          },
        ],
        Date.now() + 300_000,
      );
      await runScript("db:generate");
      expect(await readFile(schemaPath, "utf8")).toContain('["priority"]');
      const migrations = (await readdir(join(out, "drizzle"))).sort();
      expect(migrations).toHaveLength(2);
      expect(
        await readFile(join(out, "drizzle", migrations[1]!, "migration.sql"), "utf8"),
      ).toContain("ALTER TABLE `note` ADD `priority` real;");
      // The export still builds as an app on the full release.
      await runScript("build");
      await stop(service);

      // Karst's Strada checker runs on its own TypeScript, beside the export's.
      await withConfig(out, { admission: { typeChecker: "strada" } });
      service = await start(reopened);
      expect(service.opening.receipt.head.seq).toBeGreaterThan(field.head.seq);
      expect(
        (
          JSON.parse(
            await readFile(join(out, "node_modules/typescript/package.json"), "utf8"),
          ) as ProjectManifest
        ).version,
      ).toBe(EXPORTED_TYPESCRIPT_VERSION);
      const brokenPath = join(out, "src/broken.ts");
      await writeFile(brokenPath, 'export const broken: number = "not a number";\n');
      await expect
        .poll(() => service.log(), { timeout: 300_000, interval: 250 })
        .toMatch(/KST_TYPE_ERROR .*src\/broken\.ts/u);
      const strada = await stradaCompilerDirectory(out);
      expect(strada).toBe(join(await realpath(join(out, "node_modules/karst")), "dist/typescript"));
      expect(
        (JSON.parse(await readFile(join(strada, "package.json"), "utf8")) as ProjectManifest)
          .version,
      ).toBe("6.0.3");
      await rm(brokenPath);
      const repaired = await harness.inspectInstalledProjectService(
        service,
        service.opening.receipt.head.seq,
        Date.now() + 300_000,
      );
      expect(repaired.receipt.head.seq).toBe(service.opening.receipt.head.seq);
    } finally {
      for (const service of running) await harness.stopInstalledProjectService(service);
    }
  };

  it(
    "reopens a compatible export under pnpm with the exported revision's content ids",
    reopen("pnpm"),
    1_800_000,
  );
  it(
    "reopens a compatible export under npm with the exported revision's content ids",
    reopen("npm"),
    1_800_000,
  );

  /** The pids whose working directory is `root` or inside it. */
  const processesIn = async (root: string): Promise<string[]> => {
    const found: string[] = [];
    for (const pid of await readdir("/proc")) {
      if (!/^\d+$/u.test(pid)) continue;
      const cwd = await readlink(join("/proc", pid, "cwd")).catch(() => "");
      if (cwd === root || cwd.startsWith(`${root}/`)) found.push(pid);
    }
    return found;
  };

  /**
   * The Cloudflare build of a SQLite export (plan T5) under `wrangler dev --local`, its collections
   * on `binding`: D1 as exported, or the Durable Object by the switch the README describes. The
   * project is `karst create`d with `manager`, so the export, its script policy and the plugin
   * install command it prints are that manager's. `ssr` switches the export to server rendering,
   * so the page, the catalog and the chat render in `workerd`; otherwise the build renders the
   * client-mode shell by loading the built Worker in Node. The tab build (plan C2), run in Node
   * over the export, must answer the same requests ({@link cloudflareRequests}); on D1 it also
   * refuses a "use transaction" and a migration step it does not send. Every Cloudflare tool runs
   * under {@link cloudflareEnv}.
   */
  const cloudflare =
    (
      binding: "d1" | "durable-object",
      manager: "pnpm" | "npm",
      ssr: boolean,
      routes: "src/routes" | "src/pages",
    ) =>
    async () => {
      const sources = cloudflareSources(routes);
      const harness = (await import(
        pathToFileURL(join(REPO, "tools/standalone-distribution/harness.mjs")).href
      )) as ReopenHarness;
      const { createInstalledProject, prepareInstalledRelease } =
        await import("./helpers/installed-release.js");
      const scratch = await mkdtemp(join(tmpdir(), "karst-export-cloudflare-"));
      roots.push(scratch);
      const release = await prepareInstalledRelease(await releaseCommit());
      const createEnvironment: NodeJS.ProcessEnv = {
        ...spawnEnv(),
        PATH: `${join(REPO, "node_modules", ".bin")}:${process.env.PATH ?? ""}`,
      };
      delete createEnvironment.CI;
      const projectPath = await createInstalledProject(
        release,
        scratch,
        createEnvironment,
        manager === "npm" ? ["--use-npm"] : [],
      );
      const project = { projectPath, localBin: join(projectPath, "node_modules/.bin/karst") };
      for (const [path, text] of Object.entries(sources)) {
        await mkdir(join(projectPath, path, ".."), { recursive: true });
        await writeFile(join(projectPath, path), text);
      }
      await writeFile(join(projectPath, "src/mark.png"), MARK_PNG);
      const configPath = join(projectPath, "karst.config.json");
      const config = JSON.parse(await readFile(configPath, "utf8")) as object;
      await writeFile(
        configPath,
        `${JSON.stringify({ ...config, routing: { directory: routes, pages: "files" }, ...(ssr ? { execution: { defaultExecutor: "esm" }, delivery: { ssr: true } } : {}) }, null, 2)}\n`,
      );
      // A public value the preview serves, which Deploy defines; the export carries no `.env`.
      await writeFile(join(projectPath, ".env"), 'PUBLIC_TITLE="Cloud notes"\n');
      // The opening accepts the sources; the export reads them from the accepted history.
      const service = await harness.startInstalledProjectService({
        project,
        repositoryRoot: REPO,
        denyCheckout: true,
        startupTimeoutMs: 420_000,
      });
      try {
        // The installed native service answers Helm's Deploy, and can run it.
        const page = await fetch(service.browserUrl, { headers: { accept: "text/html" } });
        const client = /"browserClientId":"(pbc1_[0-9a-f]{32})"/u.exec(await page.text())?.[1];
        expect(client).toBeDefined();
        const status = await fetch(new URL("/__karst/project/deploy", service.browserUrl), {
          method: "POST",
          headers: {
            origin: new URL(service.browserUrl).origin,
            "content-type": "application/json",
            "x-karst-project-client": client!,
          },
          body: JSON.stringify({ kind: "status" }),
        });
        expect(status.status).toBe(200);
        expect(await status.json()).toMatchObject({
          outcome: "deploy-status",
          availability: { available: true },
          deploy: { kind: "idle" },
          deploys: [],
        });
      } finally {
        await harness.stopInstalledProjectService(service);
      }
      const app = join(scratch, "export");
      const exported = await harness.runCheckoutDeniedInstalledProjectCommand({
        project,
        repositoryRoot: REPO,
        args: ["eject", app, "--native", "--name", `cloudflare-${binding}`],
        timeout: 300_000,
      });
      expect(exported.code, `${exported.stdout}\n${exported.stderr}`).toBe(0);
      for (const [path, text] of Object.entries(sources))
        expect(await readFile(join(app, path), "utf8"), path).toBe(text);

      const configHome = join(scratch, "wrangler-config");
      await mkdir(configHome);
      const env = cloudflareEnv(configHome);
      await run(manager, manager === "pnpm" ? ["install", "--frozen-lockfile"] : ["ci"], app);
      // The plugin and its pinned wrangler install with the command the README prints, under the
      // export's script policy.
      const install = /install it once with `([^`]+)`/u.exec(
        await readFile(join(app, "README.md"), "utf8"),
      )?.[1];
      expect(install).toMatch(
        manager === "pnpm"
          ? /^pnpm add --save-dev --save-exact @cloudflare\/vite-plugin@\d+\.\d+\.\d+ wrangler@\d+\.\d+\.\d+$/u
          : /^npm install --save-dev --save-exact @cloudflare\/vite-plugin@\d+\.\d+\.\d+ wrangler@\d+\.\d+\.\d+$/u,
      );
      const [installer, ...installArguments] = install!.split(" ");
      await run(installer!, installArguments, app, 600_000, undefined, env);

      if (binding === "durable-object") {
        const databasePath = join(app, "karst/db.cloudflare.ts");
        const code = (line: string) => !line.startsWith("//");
        await writeFile(
          databasePath,
          (await readFile(databasePath, "utf8"))
            .split("\n")
            .map((line) =>
              code(line)
                ? line
                    .replaceAll("karst/db/d1", "karst/db/durable-object")
                    .replaceAll('"DB"', '"DATA"')
                : line,
            )
            .join("\n"),
        );
        const wranglerPath = join(app, "wrangler.jsonc");
        await writeFile(
          wranglerPath,
          (await readFile(wranglerPath, "utf8"))
            .split("\n")
            .filter((line) => !line.includes('"d1_databases"'))
            .join("\n"),
        );
      }
      // The database module typechecks in the Node install, on either binding.
      await run(join(app, "node_modules/.bin/tsc"), ["--noEmit"], app);
      await mkdir(join(app, "public"), { recursive: true });
      await writeFile(join(app, PUBLIC_FILE.path), PUBLIC_FILE.text);
      // The project's public value, in the mode's env file for the Vite build.
      expect(existsSync(join(app, ".env"))).toBe(false);
      await writeFile(join(app, ".env.cloudflare"), 'PUBLIC_TITLE="Cloud notes"\n');
      expect(await readFile(join(app, "vite.config.ts"), "utf8")).toContain(`ssr: ${ssr},`);
      await run(
        manager,
        manager === "pnpm" ? ["build:cloudflare"] : ["run", "build:cloudflare"],
        app,
        600_000,
        undefined,
        env,
      );
      const deployed = JSON.parse(
        await readFile(join(app, "dist/server/wrangler.json"), "utf8"),
      ) as {
        readonly d1_databases?: readonly unknown[];
        readonly durable_objects?: unknown;
      };
      expect(deployed.d1_databases?.length ?? 0).toBe(binding === "d1" ? 1 : 0);
      expect(deployed.durable_objects).toBeDefined();

      // `wrangler dev` through the binary the deploy script runs, the one the plugin install
      // pinned, on a build's configuration and its own fresh local state: the Vite build's, then
      // the tab build's (plan C2), which must answer the same requests.
      const scripts = (
        JSON.parse(await readFile(join(app, "package.json"), "utf8")) as {
          scripts: Record<string, string>;
        }
      ).scripts;
      expect(scripts["deploy:cloudflare"]).toBe("wrangler deploy");
      const wranglerManifest = join(app, "node_modules/wrangler/package.json");
      const installed = (
        JSON.parse(await readFile(wranglerManifest, "utf8")) as { version: string }
      ).version;
      expect(install).toContain(` wrangler@${installed}`);
      // The plugin resolves the same wrangler package from its own (real) directory, so the build
      // and the deploy share one wrangler and its one workerd.
      const plugin = await realpath(join(app, "node_modules/@cloudflare/vite-plugin"));
      expect(
        await realpath(
          createRequire(join(plugin, "package.json")).resolve("wrangler/package.json"),
        ),
      ).toBe(await realpath(wranglerManifest));
      const serve = async <T = Awaited<ReturnType<typeof cloudflareRequests>>>(
        label: string,
        configArguments: readonly string[],
        requests = (origin: string, log: () => string) =>
          cloudflareRequests(origin, log, ssr) as Promise<T>,
        state = label,
      ) => {
        const port = await freePort();
        const logged = { text: "" };
        const log = (): string => `[${label} build]\n${logged.text}`;
        const dev = spawn(
          join(app, "node_modules/.bin/wrangler"),
          [
            "dev",
            "--local",
            ...configArguments,
            "--persist-to",
            join(scratch, `state-${state}`),
            "--ip",
            "127.0.0.1",
            "--port",
            String(port),
            "--inspector-port",
            String(await freePort()),
            "--show-interactive-dev-session=false",
          ],
          {
            cwd: app,
            env,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        children.push(dev);
        dev.stdout!.on("data", (chunk: Buffer) => {
          logged.text += chunk.toString();
        });
        dev.stderr!.on("data", (chunk: Buffer) => {
          logged.text += chunk.toString();
        });
        const origin = `http://127.0.0.1:${port}`;
        try {
          // A failed start ends the wait.
          for (const deadline = Date.now() + 300_000; ; await delay(500)) {
            const status = await fetch(`${origin}/`, { headers: { accept: "text/html" } }).then(
              (response) => response.status,
              () => 0,
            );
            if (status === 200) break;
            if (dev.exitCode !== null || Date.now() > deadline)
              throw new Error(`wrangler dev did not serve (${status}):\n${log()}`);
          }
          return await requests(origin, log);
        } finally {
          await stopProcessGroup(dev);
          await expect.poll(() => processesIn(app), { timeout: 30_000, interval: 250 }).toEqual([]);
        }
      };
      const vite = await serve("vite", []);
      expect(JSON.parse(vite.clientEnv)).toMatchObject({
        env: { PUBLIC_TITLE: "Cloud notes", MODE: "cloudflare", PROD: true },
        title: "Cloud notes",
      });
      expect(JSON.parse(vite.serverEnv)).toMatchObject({ env: { SSR: true } });

      const { deployFacts, tabBuild, writeTabBuild, exportTree } =
        await import("./helpers/cloudflare-tab-build.js");
      const facts = await deployFacts(projectPath);
      expect(facts.ssr).toBe(ssr);
      expect(facts.publicEnvironment).toEqual({ PUBLIC_TITLE: "Cloud notes" });
      const tab = await tabBuild(app, facts);
      console.log(`cloudflare tab build (${binding}): ${tab.ms} ms, peak RSS ${tab.peakRssMB} MB`);
      expect(tab.build.modules.map((file) => file.path)).toEqual(["server.js"]);
      // Native Deploy's build reads the same export over the project's own install.
      const { buildNatively } =
        await import("../../project-service/src/cloudflare/build/native.js");
      let native = await buildNatively(projectPath, await exportTree(app), facts);
      // Each build draws a build id and a secret, and the project installs Karst's patched Solid
      // packages where the export installs stock ones, so bytes and chunk hashes differ; the files
      // and the Worker's configuration do not.
      const names = (files: readonly { path: string }[]) =>
        files.map((file) => file.path.replace(/-[A-Z0-9]{8}(?=\.\w+$)/u, "")).sort();
      expect(names(native.assets)).toEqual(names(tab.build.assets));
      expect(names(native.modules)).toEqual(names(tab.build.modules));
      expect(native.worker).toEqual(tab.build.worker);
      if (binding === "durable-object") {
        // The installed release's own build Worker, as the service starts it; it is served below.
        const worker = new Worker(
          join(projectPath, "node_modules/karst/dist/cloudflare-build-worker.js"),
          { workerData: { projectRoot: projectPath, tree: await exportTree(app), facts } },
        );
        try {
          const exited = once(worker, "exit").then(([code]) => {
            throw new Error(`the build Worker exited ${String(code)} without an answer`);
          });
          exited.catch(() => undefined);
          const [message] = (await Promise.race([once(worker, "message"), exited])) as [
            { build?: typeof native; refusal?: unknown; failure?: string },
          ];
          expect(message.build, JSON.stringify(message.refusal ?? message.failure)).toBeDefined();
          native = message.build!;
        } finally {
          await worker.terminate();
        }
        expect(names(native.assets)).toEqual(names(tab.build.assets));
        expect(native.worker).toEqual(tab.build.worker);
      }
      if (binding === "d1") {
        // A history-sourced project installs neither `filesystem-routing` nor its `radix3`: each
        // comes from the registry by the lockfile's integrity. This build is the one served below.
        const store = join(projectPath, "node_modules/.pnpm");
        const hidden = (await readdir(store)).filter((name) =>
          /^(?:filesystem-routing|radix3)@/u.test(name),
        );
        expect(hidden.length).toBeGreaterThanOrEqual(2);
        const aside = join(scratch, "hidden-packages");
        await mkdir(aside);
        for (const name of hidden) await rename(join(store, name), join(aside, name));
        const fetched: string[] = [];
        try {
          native = await buildNatively(projectPath, await exportTree(app), facts, (url, init) => {
            fetched.push(
              new Request(url).url
                .split("/")
                .at(-1)!
                .replace(/-[\d.]+\.tgz$/u, ""),
            );
            return fetch(url, init);
          });
          expect(new Set(fetched)).toEqual(new Set(["filesystem-routing", "radix3"]));
          expect(names(native.assets)).toEqual(names(tab.build.assets));
          expect(names(native.modules)).toEqual(names(tab.build.modules));
        } finally {
          for (const name of hidden) await rename(join(aside, name), join(store, name));
        }
      }
      expect(tab.build.worker.d1Databases.length).toBe(binding === "d1" ? 1 : 0);
      expect(tab.build.assets.map((file) => file.path)).toContain("karst-public.txt");
      const tabConfig = await writeTabBuild(tab.build, join(app, "dist-tab"));
      const tabWrangler = JSON.parse(await readFile(tabConfig, "utf8")) as {
        readonly d1_databases?: readonly unknown[];
      };
      expect(tabWrangler).toMatchObject({
        main: tab.build.main,
        no_bundle: true,
        assets: { directory: "../client" },
      });
      expect(tabWrangler.d1_databases?.length ?? 0).toBe(binding === "d1" ? 1 : 0);
      const tabServed = await serve("tab", ["--config", tabConfig]);
      // The same app: the same env on the client and the Worker. Its stylesheet is the preview's:
      // the Worker serves the accepted stylesheet as the export holds it, but for each asset URL,
      // which serves the asset's bytes.
      expect([tabServed.clientEnv, tabServed.serverEnv]).toEqual([vite.clientEnv, vite.serverEnv]);
      const nativeServed = await serve("native", [
        "--config",
        await writeTabBuild(native, join(app, "dist-tab/native")),
      ]);
      expect([nativeServed.clientEnv, nativeServed.serverEnv]).toEqual([
        vite.clientEnv,
        vite.serverEnv,
      ]);
      if (!ssr) {
        // A client-mode page that reads `window` when its module loads: the Worker still starts
        // and every write succeeds, but its Router import fails, so no write folds.
        const plain = `${routes}/flight/plain.tsx`;
        const tree = await exportTree(app);
        tree.set(plain, new TextEncoder().encode(cloudflareSources(routes, true)[plain]));
        const browserBuild = await tabBuild(app, facts, tree);
        await serve(
          "browser-page",
          ["--config", await writeTabBuild(browserBuild.build, join(app, "dist-tab/browser-page"))],
          (origin, log) => cloudflareFlightOnly(origin, log, false),
        );
      }
      const acceptedCss = await readFile(join(app, ".karst-export/accepted.css"), "utf8");
      const servedAccepted = tabServed.stylesheets.find((sheet) =>
        /^\/assets\/accepted-\w+\.css$/u.test(sheet.href),
      );
      expect(
        servedAccepted,
        JSON.stringify(tabServed.stylesheets.map((sheet) => sheet.href)),
      ).toBeDefined();
      const styleUrl = /\/__karst\/style\/[^/\s)'"]+\/([0-9a-f]+)/gu;
      const assetUrl = /\/assets\/[\w.-]+/gu;
      expect(servedAccepted!.text.split(assetUrl)).toEqual(
        acceptedCss.split(styleUrl).filter((_, index) => index % 2 === 0),
      );
      const contentHexes = [...acceptedCss.matchAll(styleUrl)].map((match) => match[1]!);
      const servedUrls = [...servedAccepted!.text.matchAll(assetUrl)].map((match) => match[0]);
      expect(contentHexes.length).toBeGreaterThan(0);
      expect(servedUrls.length).toBe(contentHexes.length);
      // Each URL is an asset of the build holding the bytes the accepted URL names.
      const { projectAssetContentIdV1 } = await import("@karst/authoring");
      for (const [index, url] of servedUrls.entries()) {
        const asset = tab.build.assets.find((file) => `/${file.path}` === url);
        expect(asset, url).toBeDefined();
        expect(projectAssetContentIdV1(asset!.bytes)).toBe(`pa1_b3:${contentHexes[index]}`);
      }

      if (binding === "d1") {
        // Update over the served build's own database: the deploy client runs with its D1 query
        // call answered by wrangler's local D1, then the second revision is served over it.
        const { migrationTagOf, updateDeployment } =
          await import("../../project-service/src/cloudflare/deploy.js");
        const { exportedMigrations } =
          await import("../../project-service/src/cloudflare/deploy-schema.js");
        type Build = typeof native;
        const revise = async (
          build: Build,
          tree: ReadonlyMap<string, Uint8Array>,
          resetData: boolean,
        ) => {
          const updated = await writeTabBuild(build, join(app, "dist-tab/update"));
          const uploads: string[] = [];
          const outcome = await updateDeployment(
            build,
            {
              removal: {
                accountId: "acc",
                token: "local",
                workerName: build.worker.name,
                databaseIds: ["local"],
              },
              migrationTag: migrationTagOf(native),
              migrations: exportedMigrations(tree),
              resetData,
            },
            {
              relayed: false,
              solve: () => Promise.reject(new Error("an update creates no account")),
              fetch: async (url, init) => {
                if (url.endsWith("/query")) {
                  const { sql } = JSON.parse(init.body as string) as { sql: string };
                  const { stdout } = await run(
                    join(app, "node_modules/.bin/wrangler"),
                    [
                      "d1",
                      "execute",
                      "DB",
                      "--local",
                      "--json",
                      "--yes",
                      "--config",
                      updated,
                      "--persist-to",
                      join(scratch, "state-native"),
                      "--command",
                      sql,
                    ],
                    app,
                    120_000,
                    undefined,
                    env,
                  );
                  return Response.json({
                    success: true,
                    result: JSON.parse(stdout.slice(stdout.indexOf("["))) as unknown,
                  });
                }
                uploads.push(init.method ?? "GET");
                return Response.json({ success: true, result: { jwt: "done", buckets: [] } });
              },
            },
          ).then(
            (done) => done,
            (error: unknown) => {
              expect(uploads, String(error)).toEqual([]);
              return (error as { code?: string }).code ?? String(error);
            },
          );
          return { outcome, config: updated };
        };
        const titles = async (origin: string) =>
          (
            (await (
              await fetch(`${origin}/api/notes`, { headers: { accept: "application/json" } })
            ).json()) as { titles: string[] }
          ).titles;
        const sameTree = await exportTree(app);
        const same = await revise(
          await buildNatively(projectPath, sameTree, facts),
          sameTree,
          false,
        );
        expect(same.outcome).toBe("updated");
        expect(await serve("update", ["--config", same.config], titles, "native")).toContain(
          "from-route",
        );

        // A changed collection: its generated migration keeps its name and changes its SQL.
        await writeFile(
          join(projectPath, "src/schema.ts"),
          sources["src/schema.ts"]!.replace("\n});", '\n  body: { type: "text" },\n});'),
        );
        await harness.stopInstalledProjectService(
          await harness.startInstalledProjectService({
            project,
            repositoryRoot: REPO,
            denyCheckout: true,
            startupTimeoutMs: 420_000,
          }),
        );
        const changedApp = join(scratch, "export-changed");
        const again = await harness.runCheckoutDeniedInstalledProjectCommand({
          project,
          repositoryRoot: REPO,
          args: ["eject", changedApp, "--native", "--name", "renamed-since"],
          timeout: 300_000,
        });
        expect(again.code, `${again.stdout}\n${again.stderr}`).toBe(0);
        const changedTree = await exportTree(changedApp);
        const [before] = exportedMigrations(sameTree);
        const [after] = exportedMigrations(changedTree);
        expect(after!.name).toBe(before!.name);
        expect(after!.sql).not.toBe(before!.sql);
        const changed = await buildNatively(
          projectPath,
          changedTree,
          await deployFacts(projectPath),
        );
        expect((await revise(changed, changedTree, false)).outcome).toBe(
          "KST_CLOUDFLARE_UPDATE_RESETS_DATA",
        );
        const reset = await revise(changed, changedTree, true);
        expect(reset.outcome).toBe("updated");
        const afterReset = await serve(
          "reset",
          ["--config", reset.config],
          async (origin, log) => {
            const none = await titles(origin);
            const created = await fetch(`${origin}/api/notes`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ title: "after-reset" }),
            });
            expect(created.status, `${await created.text()}\n${log()}`).toBe(201);
            return [none, await titles(origin)];
          },
          "native",
        );
        expect(afterReset).toEqual([[], ["after-reset"]]);

        // A "use transaction" server function and a migration step the deploy does not send each
        // refuse the tab build, naming the file.
        const tree = await exportTree(app);
        const notes = new TextDecoder().decode(tree.get("src/notes.ts"));
        const transaction = new Map(tree).set(
          "src/notes.ts",
          new TextEncoder().encode(
            notes.replace(
              '"use server";\n  await create',
              '"use server";\n  "use transaction";\n  await create',
            ),
          ),
        );
        await expect(tabBuild(app, facts, transaction)).rejects.toMatchObject({
          code: "KST_TRANSACTION_DIRECTIVE_ON_CLOUDFLARE",
          message: expect.stringContaining("src/notes.ts"),
        });
        const wranglerText = new TextDecoder().decode(tree.get("wrangler.jsonc"));
        const renamed = new Map(tree).set(
          "wrangler.jsonc",
          new TextEncoder().encode(
            wranglerText.replace(
              '"new_sqlite_classes"',
              '"renamed_classes": [{ "from": "Old", "to": "KarstData" }], "new_sqlite_classes"',
            ),
          ),
        );
        // Without the accepted stylesheet the project's imported stylesheets would be lost.
        const unstyled = new Map(tree);
        unstyled.delete(".karst-export/accepted.css");
        await expect(tabBuild(app, facts, unstyled)).rejects.toMatchObject({
          code: "KST_INTERNAL_FAULT",
          message: expect.stringContaining("src/docs.css"),
        });
        await expect(tabBuild(app, facts, renamed)).rejects.toMatchObject({
          code: "KST_CLOUDFLARE_BUILD_UNSUPPORTED",
          repair: { params: { file: "wrangler.jsonc", form: "migration step renamed_classes" } },
        });
      }
      // Two forms Solid's Vite plugin rewrites and this build does not refuse, naming the file:
      // a relative JSX asset URL, and lazy() under SSR.
      const source = await exportTree(app);
      const page = `${routes}/(app)/docs/[...rest].tsx`;
      const withAsset = new Map(source).set(
        page,
        new TextEncoder().encode(
          `${new TextDecoder().decode(source.get(page))}\nexport const Mark = () => <img src="./mark.svg" alt="" />;\n`,
        ),
      );
      await expect(tabBuild(app, facts, withAsset)).rejects.toMatchObject({
        code: "KST_CLOUDFLARE_BUILD_UNSUPPORTED",
        repair: { params: { file: page, form: "relative asset URL in <img src>" } },
      });
      const home = `${routes}/index.tsx`;
      const lazy = new Map(source).set(
        home,
        new TextEncoder().encode(
          `import { lazy } from "solid-js";\nexport const Later = lazy(() => import("../notes"));\n${new TextDecoder().decode(source.get(home))}`,
        ),
      );
      if (ssr)
        await expect(tabBuild(app, facts, lazy)).rejects.toMatchObject({
          code: "KST_CLOUDFLARE_BUILD_UNSUPPORTED",
          repair: { params: { file: home, form: "lazy() under SSR" } },
        });
      else await expect(tabBuild(app, facts, lazy)).resolves.toBeDefined();

      // The Node build of the same export starts and serves its catalog pages, a client-mode one
      // after prerendering its shell, and folds single flight through the Router it imports at
      // the first such write.
      await rm(join(app, "dist"), { recursive: true, force: true });
      await run(manager, ["run", "build"], app, 600_000, undefined, env);
      if (!ssr) expect(existsSync(join(app, "dist/client/index.html"))).toBe(true);
      const logged = { text: "" };
      const preview = await startPreview(app, undefined, logged);
      try {
        await cloudflareFlightOnly(preview.origin, () => `[node build]\n${logged.text}`, true);
      } finally {
        await preview.stop();
      }
    };

  it(
    "builds a SQLite export for Cloudflare on D1 under pnpm and serves it with wrangler dev",
    cloudflare("d1", "pnpm", false, "src/routes"),
    1_800_000,
  );
  it(
    "builds a SQLite export for Cloudflare on the Durable Object under npm, server-rendered, its pages under src/pages, and serves it with wrangler dev",
    cloudflare("durable-object", "npm", true, "src/pages"),
    1_800_000,
  );

  it("serves file pages, HTTP handlers and server functions from the built export as the Karst host does, in SSR and client mode", async () => {
    const { startNodeProjectService } =
      await import("../../project-service/src/node-project-service.js");
    const { nodeProjectRootFileSystem } =
      await import("../../project-service/src/node-adapters.js");
    const { validateProjectRoot } = await import("../../project-service/src/project-root.js");
    const { reserveLoopbackPort } =
      await import("../../project-service/src/local-process-lifecycle.js");
    const {
      installTestDependencies,
      installTestReleasePackages,
      testProjectDependencies,
      TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
    } = await import("../../project-service/test/project-dependencies-fixture.js");
    const { nodeEjectDependencies, runEjectCli } = await import("../src/eject-command.js");
    const { openSharedTestPostgresDatabase } =
      await import("../../../scripts/test-postgres-database.js");
    const { Client } = await import("pg");

    const scratch = await mkdtemp(join(tmpdir(), "karst-export-routes-"));
    roots.push(scratch);
    const release = await releaseArchive(scratch);
    const { metadata } = release;
    const log = { text: "" };

    const SCHEMA_SOURCE =
      'import { collection } from "karst/db";\nexport const Notes = collection("note", { title: { type: "text", required: true } });\n';
    // Server rendering refuses interpreted modules (KST_EXECUTION_PROFILE_UNSUPPORTED), and interpretation is the default
    // client executor, so the rendered modules of the server-rendered projects (A, C) state their
    // executor.
    const esm = (source: string) => `"use esm";\n${source}`;
    const ROUTER_SOURCE = `import { createRouter } from "@solidjs/router";
import { fileRoutes } from "@solidjs/router/fs";
import { pageRoutes } from "virtual:file-routes";
export const Router = createRouter({ routes: fileRoutes(pageRoutes) });
`;
    /** Two writes, then a throw when asked: a failed request must leave neither. */
    const NOTES_HANDLER = `import { create, find } from "karst/db";
export async function GET() {
  return { titles: (await find({ collection: "note" })).map((row) => row.title).sort() };
}
export async function POST(event: { request: Request }) {
  const body = await event.request.json() as { title: string; fail?: boolean };
  await create({ collection: "note", data: { title: body.title + "-1" } });
  await create({ collection: "note", data: { title: body.title + "-2" } });
  if (body.fail === true) throw new Error("after two writes");
  return new Response(null, { status: 201 });
}
`;
    /** An immediate handler: writes stay after a throw, and `transaction` still groups them. */
    const SAVED_HANDLER = `import { create, transaction } from "karst/db";
export async function POST(event: { request: Request }) {
  "use autocommit";
  const { kind } = await event.request.json() as { kind: string };
  if (kind === "throw") {
    await create({ collection: "note", data: { title: "saved-1" } });
    await create({ collection: "note", data: { title: "saved-2" } });
    throw new Error("after two writes");
  }
  if (kind === "queued") {
    void create({ collection: "note", data: { title: "queued-1" } });
    void create({ collection: "note", data: { title: "queued-2" } });
    return new Response(null, { status: 201 });
  }
  if (kind === "group") {
    await transaction(async () => {
      await create({ collection: "note", data: { title: "grouped-1" } });
      await create({ collection: "note", data: { title: "grouped-2" } });
    });
    await transaction(async () => {
      await create({ collection: "note", data: { title: "grouped-discarded" } });
      throw new Error("in the group");
    }).catch(() => undefined);
    return new Response(null, { status: 201 });
  }
  return new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("first;")); },
    async pull(controller) {
      await create({ collection: "note", data: { title: "streamed-late" } });
      controller.close();
    },
  }));
}
`;
    /** A function added after the export, whose directive no accepted revision ever saw. */
    const LATER_FUNCTION = `import { create } from "karst/db";
export async function laterWrites() {
  "use server";
  "use autocommit";
  await create({ collection: "note", data: { title: "later-1" } });
  await create({ collection: "note", data: { title: "later-2" } });
  throw new Error("after two writes");
}
`;
    const BASE_CONFIG = {
      data: { database: { kind: "pglite" } },
      // The export's answers are compared with an ES module server's.
      execution: { defaultExecutor: { client: "interpreter", server: "esm" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: true },
    };
    type Answer = { readonly status: number; readonly body: string };
    const answer = async (response: Response): Promise<Answer> => ({
      status: response.status,
      body: await response.text(),
    });
    const html = { accept: "text/html" };
    const json = { accept: "application/json", "content-type": "application/json" };
    const kept = JSON.stringify({ titles: ["kept-1", "kept-2"] });

    /** An accepted Karst project served by a real project service while `body` runs. */
    const karstHost = async <T>(
      name: string,
      sources: Record<string, string>,
      configuration: object,
      body: (origin: string) => Promise<T>,
    ) => {
      const project = join(scratch, name);
      for (const [path, text] of Object.entries(sources)) {
        await mkdir(join(project, path, ".."), { recursive: true });
        await writeFile(join(project, path), text);
      }
      await writeFile(
        join(project, "karst.config.json"),
        JSON.stringify({ ...BASE_CONFIG, ...configuration }),
      );
      const validated = await validateProjectRoot(project, nodeProjectRootFileSystem);
      await installTestReleasePackages(project);
      await installTestDependencies(project);
      await asCreatedProject(project, metadata, true);
      const installed = await testProjectDependencies(project);
      const service = await startNodeProjectService(
        validated,
        { browserPort: await reserveLoopbackPort() },
        {
          ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
          projectDependencies: installed,
        },
      );
      try {
        return { project, result: await body(new URL(service.browserUrl).origin) };
      } finally {
        await service.close();
      }
    };
    /** `karst eject --native` of an accepted project, by a read-only open. */
    const ejected = async (project: string, sources: Record<string, string>) => {
      const app = `${project}-export`;
      const errors: string[] = [];
      expect(
        await runEjectCli([app, "--native", "--name", "routes"], {
          ...nodeEjectDependencies(),
          cwd: project,
          releasePolicy: releasePolicyOf(release),
          io: { out: () => {}, error: (message) => errors.push(message) },
        }),
        errors.join("\n"),
      ).toBe(0);
      // Route files and the entry are copied unchanged.
      for (const [path, text] of Object.entries(sources))
        expect(await readFile(join(app, path), "utf8")).toBe(text);
      return app;
    };
    /** Install, typecheck and migrate an export against its own empty database. */
    const installed = async (app: string) => {
      const opened = await openSharedTestPostgresDatabase(Client);
      routesDatabases.push(opened);
      const { user, host, port: databasePort, database: databaseName } = opened.config;
      const url = `postgres://${user}@${host}:${databasePort}/${databaseName}`;
      await installExport(app);
      // `db:schema` loads the collection modules under the export's route and start plugins.
      const schema = await readFile(join(app, "db/schema.ts"), "utf8");
      await run(NPM, ["run", "db:generate"], app);
      expect(await readFile(join(app, "db/schema.ts"), "utf8")).toBe(schema);
      expect(await readdir(join(app, "drizzle"))).toEqual(["20000101000000_initial"]);
      await run(join(app, "node_modules/.bin/tsc"), ["--noEmit"], app);
      await run(NPM, ["run", "db:migrate"], app, 600_000, url);
      const titles = async () => {
        const client = new Client(opened.config);
        await client.connect();
        try {
          return (await client.query('select title from "note" order by title')).rows.map(
            (row: { title: string }) => row.title,
          );
        } finally {
          await client.end();
        }
      };
      return { url, titles };
    };
    const built = async (app: string, url: string) => {
      await run(NPM, ["run", "build"], app, 600_000, url);
      return startPreview(app, url, log);
    };
    const toClientMode = async (app: string) => {
      const config = await readFile(join(app, "vite.config.ts"), "utf8");
      expect(config).toContain("ssr: true,");
      await writeFile(join(app, "vite.config.ts"), config.replace("ssr: true,", "ssr: false,"));
    };
    const serverFunction = (app: string, origin: string) => async (name: string) => {
      const manifest = JSON.parse(
        await readFile(join(app, "dist/server/.vite/solid-server-functions.json"), "utf8"),
      ) as {
        readonly functions: readonly { readonly id: string; readonly name: string }[];
      };
      const entry = manifest.functions.find((row) => row.name === name);
      if (entry === undefined)
        throw new Error(`no ${name} server function: ${JSON.stringify(manifest)}`);
      return fetch(`${origin}/_server/data/${encodeURIComponent(entry.id)}`, {
        method: "POST",
        redirect: "manual",
        headers: { Origin: origin, "X-Server-Function-Format": "9" },
      });
    };

    // A. File pages rendered on the server, and server functions that write twice before they
    // throw or redirect.
    const pages: Record<string, string> = {
      "src/schema.ts": SCHEMA_SOURCE,
      "src/router.ts": esm(ROUTER_SOURCE),
      "src/app.tsx": esm(`import { Router } from "./router";
import { writeTwiceThenThrow, writeTwiceThenRedirect } from "./notes";
export default function App() {
  return <main><button onClick={() => void writeTwiceThenThrow()}>Throw</button><button onClick={() => void writeTwiceThenRedirect()}>Redirect</button><Router /></main>;
}
`),
      "src/notes.ts": `import { create } from "karst/db";
import { redirect } from "@solidjs/web";
export async function writeTwiceThenThrow() {
  "use server";
  await create({ collection: "note", data: { title: "function-1" } });
  await create({ collection: "note", data: { title: "function-2" } });
  throw new Error("after two writes");
}
export async function writeTwiceThenRedirect() {
  "use server";
  await create({ collection: "note", data: { title: "redirect-1" } });
  await create({ collection: "note", data: { title: "redirect-2" } });
  throw redirect("/about");
}
`,
      "src/routes/index.tsx": esm(
        'export default function Home() { return <h1 id="home">Home</h1>; }\n',
      ),
      "src/routes/about.tsx": esm(
        'export default function About() { return <h1 id="about">About</h1>; }\n',
      ),
      "src/routes/notes/[id].tsx": esm(
        'import { useParams } from "@solidjs/router";\nexport default function Note() { const params = useParams(); return <h1 id="note">Note {params.id}</h1>; }\n',
      ),
    };
    const pageRequests = async (origin: string) => ({
      home: await answer(await fetch(`${origin}/`, { headers: html })),
      about: await answer(await fetch(`${origin}/about`, { headers: html })),
      note: await answer(await fetch(`${origin}/notes/7`, { headers: html })),
    });
    const expectPages = (served: Awaited<ReturnType<typeof pageRequests>>, label: string) => {
      expect(
        [served.home.status, served.about.status, served.note.status],
        `${label}\n${log.text}`,
      ).toEqual([200, 200, 200]);
      // Hydration keys, markers and Karst evidence attributes differ between the two servers; the
      // rendered text does not.
      expect(served.home.body, label).toMatch(/<h1[^>]* id="home"[^>]*>Home<\/h1>/u);
      expect(served.about.body, label).toMatch(/<h1[^>]* id="about"[^>]*>About<\/h1>/u);
      expect(served.note.body, label).toMatch(/<h1[^>]* id="note"[^>]*>Note (?:<!--[^>]*-->)*7/u);
    };
    const pagesHost = await karstHost(
      "pages",
      pages,
      { delivery: { ssr: true }, routing: { directory: "src/routes", pages: "files" } },
      pageRequests,
    );
    expectPages(pagesHost.result, "karst");
    const pagesApp = await ejected(pagesHost.project, pages);
    const pagesDb = await installed(pagesApp);
    const pagesSsr = await built(pagesApp, pagesDb.url);
    expectPages(await pageRequests(pagesSsr.origin), "export ssr");
    const call = serverFunction(pagesApp, pagesSsr.origin);
    const thrown = await call("writeTwiceThenThrow");
    expect(thrown.status, await thrown.text()).toBe(500);
    // A thrown redirect rolls back too, while the client is told to follow it.
    const redirected = await call("writeTwiceThenRedirect");
    expect(
      [redirected.status, redirected.headers.get("x-server-function-redirect")],
      await redirected.text(),
    ).toEqual([200, `302 ${pagesSsr.origin}/about`]);
    expect(await pagesDb.titles()).toEqual([]);
    await pagesSsr.stop();
    // Client mode: the built server answers an HTML GET with the application document.
    await toClientMode(pagesApp);
    const pagesClient = await built(pagesApp, pagesDb.url);
    const shell = await answer(await fetch(`${pagesClient.origin}/notes/7`, { headers: html }));
    expect(shell.status).toBe(200);
    expect(shell.body).toMatch(/<script type="module"[^>]*src="\/assets\/[^"]+\.js"/u);
    const clientThrown = await serverFunction(pagesApp, pagesClient.origin)("writeTwiceThenThrow");
    expect(clientThrown.status).toBe(500);
    expect(await pagesDb.titles()).toEqual([]);
    await pagesClient.stop();

    // B. HTTP handlers of a client-rendered project with explicit pages.
    const handlers: Record<string, string> = {
      "src/schema.ts": SCHEMA_SOURCE,
      "src/app.tsx": 'export default function App() { return <main id="app">Handlers</main>; }\n',
      "src/routes/api/notes.ts": NOTES_HANDLER,
      "src/routes/api/saved.ts": SAVED_HANDLER,
    };
    const handlerRequests = async (origin: string) => ({
      empty: await answer(await fetch(`${origin}/api/notes`, { headers: json })),
      committed: (
        await fetch(`${origin}/api/notes`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ title: "kept" }),
        })
      ).status,
      failed: await answer(
        await fetch(`${origin}/api/notes`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ title: "lost", fail: true }),
        }),
      ),
      after: await answer(await fetch(`${origin}/api/notes`, { headers: json })),
      head: (await fetch(`${origin}/api/notes`, { method: "HEAD", headers: json })).status,
      document: await answer(await fetch(`${origin}/api/notes`, { headers: html })),
      deleted: await answer(
        await fetch(`${origin}/api/notes`, { method: "DELETE", headers: json }),
      ),
      unknown: (await fetch(`${origin}/api/unknown`, { headers: json })).status,
    });
    const handlersHost = await karstHost(
      "handlers",
      handlers,
      { routing: { directory: "src/routes", pages: "explicit" } },
      handlerRequests,
    );
    const karst = handlersHost.result;
    expect([
      karst.empty,
      karst.committed,
      karst.after.body,
      karst.head,
      karst.document.status,
    ]).toEqual([{ status: 200, body: JSON.stringify({ titles: [] }) }, 201, kept, 200, 200]);
    // A throwing handler fails the request and leaves no writes in both. The status differs: Karst
    // A throwing handler fails the request with Karst's coded authored throw (400, KST_UNCAUGHT_THROW).
    expect(karst.failed.status, karst.failed.body).toBe(400);
    expect(JSON.parse(karst.failed.body)).toMatchObject({ code: "KST_UNCAUGHT_THROW" });
    const handlersApp = await ejected(handlersHost.project, handlers);
    await writeFile(join(handlersApp, "src/later.ts"), LATER_FUNCTION);
    await writeFile(
      join(handlersApp, "src/app.tsx"),
      'import { laterWrites } from "./later";\nexport default function App() { return <main id="app" onClick={() => void laterWrites()}>Handlers</main>; }\n',
    );
    const handlersDb = await installed(handlersApp);
    const handlersServer = await built(handlersApp, handlersDb.url);
    const native = await handlerRequests(handlersServer.origin);
    expect(
      [
        native.empty,
        native.committed,
        native.after.body,
        native.head,
        native.document.status,
        native.failed.status,
      ],
      log.text,
    ).toEqual([karst.empty, karst.committed, kept, karst.head, 200, 400]);
    expect(JSON.parse(native.failed.body)).toEqual(JSON.parse(karst.failed.body));
    expect(native.document.body).toMatch(/<script type="module"[^>]*src="\/assets\/[^"]+\.js"/u);
    expect(await handlersDb.titles()).toEqual(["kept-1", "kept-2"]);
    // Commit directives reach the built server through the generated Vite transform.
    const saved = (kind: string) =>
      fetch(`${handlersServer.origin}/api/saved`, {
        method: "POST",
        headers: json,
        body: JSON.stringify({ kind }),
      });
    expect((await saved("throw")).status).toBe(400);
    expect((await saved("group")).status).toBe(201);
    // The body's refused write cuts the connection, possibly before the head reaches the client, so
    // the wire carries no code here: `standalone.test.ts` proves KST_CAPABILITY_USED_AFTER_RETURN on a readable body. This
    // proves the built server cuts rather than ends the body, and `titles` below that nothing landed.
    await expect(saved("stream").then((response) => response.text())).rejects.toThrow();
    const queued = await saved("queued");
    expect([queued.status, (await queued.json()) as unknown]).toEqual([
      500,
      expect.objectContaining({ code: "KST_CAPABILITY_USED_AFTER_RETURN" }),
    ]);
    const later = await serverFunction(handlersApp, handlersServer.origin)("laterWrites");
    expect(later.status, await later.text()).toBe(500);
    expect(await handlersDb.titles()).toEqual([
      "grouped-1",
      "grouped-2",
      "kept-1",
      "kept-2",
      "later-1",
      "later-2",
      "queued-1",
      "queued-2",
      "saved-1",
      "saved-2",
    ]);
    await handlersServer.stop();
    // A method the path's module does not export: the same coded 404 (KST_HTTP_ROUTE_NOT_FOUND, reason "method").
    expect([native.deleted.status, JSON.parse(native.deleted.body)]).toEqual([
      404,
      JSON.parse(karst.deleted.body),
    ]);
    expect(JSON.parse(karst.deleted.body)).toMatchObject({
      code: "KST_HTTP_ROUTE_NOT_FOUND",
      repair: { params: { reason: "method" } },
    });
    // The one accepted export difference: a path no handler serves is Karst's coded 404, while
    // the export keeps upstream's production rule and renders the application.
    expect({ karst: karst.unknown, native: native.unknown }).toEqual({
      karst: 404,
      native: 200,
    });

    // Immediate by project setting: the same throwing handler keeps its writes.
    const immediateHandlers: Record<string, string> = {
      "src/schema.ts": SCHEMA_SOURCE,
      "src/app.tsx": 'export default function App() { return <main id="app">Handlers</main>; }\n',
      "src/routes/api/notes.ts": NOTES_HANDLER,
    };
    const immediateHost = await karstHost(
      "immediate",
      immediateHandlers,
      {
        data: { database: { kind: "pglite", commit: "autocommit" } },
        routing: { directory: "src/routes", pages: "explicit" },
      },
      async () => undefined,
    );
    const immediateApp = await ejected(immediateHost.project, immediateHandlers);
    const immediateDb = await installed(immediateApp);
    const immediateServer = await built(immediateApp, immediateDb.url);
    const immediateFailed = await fetch(`${immediateServer.origin}/api/notes`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ title: "setting", fail: true }),
    });
    expect(immediateFailed.status).toBe(400);
    expect(await immediateDb.titles()).toEqual(["setting-1", "setting-2"]);
    await immediateServer.stop();

    // C. File pages beside HTTP handlers with a mixed page/handler file, server-rendered. In the
    // export the mixed file's GET handler and its page share one module instance on the server, so
    // the page renders the count the handler raised; in the browser its page and its `route` export
    // share one instance, so the page reads the state the route's preload wrote. Handler bodies
    // never reach the client build.
    const mixed: Record<string, string> = {
      "src/app.tsx": esm(
        'import { Router } from "./router";\nexport default function App() { return <main><Router /></main>; }\n',
      ),
      "src/router.ts": esm(ROUTER_SOURCE),
      "src/routes/api/notes.ts": NOTES_HANDLER,
      "src/routes/index.tsx": esm(
        'export default function Home() { return <section><h1 id="home">Home</h1><a id="to-stats" href="/stats">Stats</a></section>; }\n',
      ),
      "src/routes/stats.tsx": esm(`let hits = 0;
const shared = { preloads: 0 };
export const route = { preload: () => { shared.preloads += 1; } };
export function GET() { hits += 1; console.debug("stats-get-server-only"); return undefined; }
export function POST() { return { hits, origin: "stats-post-server-only" }; }
export default function Stats() { return <p id="stats">Stats {hits} preloads {shared.preloads}</p>; }
`),
      "src/schema.ts": SCHEMA_SOURCE,
    };
    const mixedRequests = async (origin: string) => ({
      stats: await answer(await fetch(`${origin}/stats`, { headers: html })),
      posted: await answer(await fetch(`${origin}/stats`, { method: "POST", headers: json })),
      home: await answer(await fetch(`${origin}/`, { headers: html })),
      notes: await handlerRequests(origin),
    });
    /** A handler answer with a JSON body parsed, so key order does not matter. */
    const parsed = ({ status, body }: Answer) => {
      try {
        return { status, body: JSON.parse(body) as unknown };
      } catch {
        return { status, body };
      }
    };
    const comparable = (served: Awaited<ReturnType<typeof handlerRequests>>) => ({
      ...served,
      empty: parsed(served.empty),
      failed: parsed(served.failed),
      after: parsed(served.after),
      document: parsed(served.document),
      deleted: parsed(served.deleted),
    });
    const mixedHost = await karstHost(
      "mixed",
      mixed,
      { delivery: { ssr: true }, routing: { directory: "src/routes", pages: "files" } },
      mixedRequests,
    );
    const karstMixed = mixedHost.result;
    expect([karstMixed.stats.status, karstMixed.home.status]).toEqual([200, 200]);
    // The GET declined and fell through to its page; POST reads the count that GET raised.
    // Karst renders the page from another module instance than its handlers, so its page reads
    // the initial count while the export's reads the raised one.
    expect(karstMixed.stats.body).toMatch(/<p[^>]* id="stats"[^>]*>Stats (?:<!--[^>]*-->)*0/u);
    expect(karstMixed.posted).toEqual({
      status: 200,
      body: JSON.stringify({ hits: 1, origin: "stats-post-server-only" }),
    });
    expect(karstMixed.home.body).toMatch(/<h1[^>]* id="home"[^>]*>Home<\/h1>/u);
    // Under SSR an HTML GET at a handler path runs the handler.
    expect([
      karstMixed.notes.empty,
      karstMixed.notes.committed,
      karstMixed.notes.after.body,
      karstMixed.notes.failed.status,
      karstMixed.notes.document,
      karstMixed.notes.unknown,
    ]).toEqual([karst.empty, 201, kept, 400, { status: 200, body: kept }, 404]);
    const mixedApp = await ejected(mixedHost.project, mixed);
    const mixedDb = await installed(mixedApp);
    const mixedServer = await built(mixedApp, mixedDb.url);
    const nativeMixed = await mixedRequests(mixedServer.origin);
    expect([nativeMixed.stats.status, nativeMixed.home.status], log.text).toEqual([200, 200]);
    expect(nativeMixed.stats.body).toMatch(/<p[^>]* id="stats"[^>]*>Stats (?:<!--[^>]*-->)*1/u);
    expect(nativeMixed.posted).toEqual(karstMixed.posted);
    expect(nativeMixed.home.body).toMatch(/<h1[^>]* id="home"[^>]*>Home<\/h1>/u);
    // The handler answers match, except a path no handler serves (the accepted difference above).
    expect({ ...comparable(nativeMixed.notes), unknown: 404 }).toEqual(
      comparable(karstMixed.notes),
    );
    expect(nativeMixed.notes.unknown).toBe(200);
    expect(await mixedDb.titles()).toEqual(["kept-1", "kept-2"]);
    for (const [path, bytes] of await readTree(join(mixedApp, "dist/client"))) {
      const text = new TextDecoder().decode(bytes);
      for (const marker of ["stats-get-server-only", "stats-post-server-only"])
        expect(text, `${path} holds ${marker}`).not.toContain(marker);
    }
    const { chromium } = createRequire(join(REPO, "packages/client-compiler/package.json"))(
      "playwright",
    ) as typeof import("playwright");
    const browser = await chromium.launch({
      channel: "chrome",
      headless: true,
      args: ["--no-sandbox"],
    });
    try {
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await page.goto(`${mixedServer.origin}/`, { waitUntil: "networkidle" });
      await page.locator("#to-stats").click();
      // A client render: the browser module's `hits` is 0, and the preload ran in the same instance.
      await expect
        .poll(() => page.locator("#stats").textContent({ timeout: 30_000 }), { timeout: 30_000 })
        .toMatch(/^Stats 0 preloads [1-9]$/u);
      expect(pageErrors).toEqual([]);
    } finally {
      await browser.close();
    }
    await mixedServer.stop();
  }, 3_600_000);
});
