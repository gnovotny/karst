import { SOLID_ECOSYSTEM as SOLID } from "@karst/catalog/solid-ecosystem";
/**
 * Server-half differential.
 *
 * The same authored server entry — sibling import, pinned `zod`, Karst
 * capability — is invoked two ways:
 *   - stock arm: Solid's configured server-function runtime in this plain
 *     Node process
 *   - Karst arm: the native module worker
 *
 * Host `/_server` assertions use a separate exact linked-operation artifact.
 * Current host ingress accepts admitted native server references, not legacy
 * native-module route ids; the host cases preserve the same greeting value.
 *
 * What this proves is limited. Both arms run the same pinned Solid
 * runtime (`@karst/solid-kernel` + `@solidjs/web` at the `solid` catalog versions),
 * so this is a regression over Karst configuration, ids, and package
 * resolution — not evidence that a reimplementation matches.
 *
 * The stock arm stubs `currentUser()` as `null` in `__karst/runtime.js`.
 * That stub is not the worker ALS bridge. Expected identity therefore
 * differs: stock stays `null`; Karst `executor.invoke` is given an
 * identified user. Host HTTP in this fixture has no `cfg.auth` and remains
 * anonymous. The stock/Karst greeting comparison is database-free; a
 * separate host case below exercises the production PostgreSQL composition.
 */
import { existsSync } from "node:fs";
import { glob, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { solidBuildTokensPlugin } from "../../karst/scripts/solid-build-tokens.mjs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { decodeNativeSolidDataOperations } from "@karst/atlas";
import {
  mintInvocationId,
  type InvocationId,
  type JournalPort,
} from "@karst/server-operation/host";
import { renderKarstMetadataDdl } from "@karst/db/shape";

import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs";
import { bareImportRuleV1 } from "../../authoring/src/server-module-packages";
import { deriveProject } from "../../authoring/src/project-derive";
import { FsArtifactStore } from "../src/artifact-store.js";
import type { VersionArtifact } from "../src/artifact.js";
import { serverInterpreterEnvironmentModulePath } from "../src/shared-server-bindings.js";
import { createPgDatabasePort } from "../src/database-port.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import { ModuleExecutor } from "../src/module-executor.js";
import {
  createOperationInvocationService,
  type OperationInvocationService,
} from "../src/operation-ingress.js";
import { createServerOperationRuntime } from "../src/server-operation-runtime.js";
import { linkedServerOperationArtifact } from "./fixtures/nf.js";
import { CHANGE_JOURNAL_TEST_DDL } from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const TENANT = "t-s7-server-runtime";
const TOKEN = "s7-server-runtime-token";
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const LIB_SOURCE = `export function decorate(name: string) {
  return \`hello:\${name}\`;
}
`;
const MAIN_SOURCE = `import { currentUser } from "karst/auth";
import { z } from "zod";
import { decorate } from "./lib";

export async function greet(raw: string) {
  "use server";
  const name = z.string().min(1).parse(raw);
  return { greeting: decorate(name), user: currentUser() };
}
`;
const HOST_SRC = fileURLToPath(new URL("../src/module-executor.ts", import.meta.url));
const CATALOG_ZOD = join(REPO_ROOT, "packages/catalog/node_modules/zod");
const SOLID_KERNEL = join(REPO_ROOT, "packages/solid-kernel");
const ARG = "Ada";
const EMPTY = "";
const IDENTIFIED_USER = Object.freeze({ id: "user-ada", name: "Ada", email: "ada@example.test" });
/** Stock stub and host HTTP with no `cfg.auth`. */
const EXPECTED_ANONYMOUS = { greeting: "hello:Ada", user: null } as const;
/** Karst worker ALS after an identified `currentUser` option. */
const EXPECTED_IDENTIFIED = { greeting: "hello:Ada", user: IDENTIFIED_USER };
const SOLID_ERROR_ENVELOPE = {
  t: 13,
  i: 0,
  s: 0,
  m: "Internal Server Error",
  p: { k: [], v: [] },
} as const;
const BUDGETS: HostConfig["budgets"] = {
  allocPerRequest: 20_000,
  residueDeadlineMs: 2_000,
};
const PINS = Object.freeze({
  programId: "program:s7-server-runtime",
  activationId: "activation:s7-server-runtime",
});
const OPERATION_SOURCE = `export async function greet(raw: string): Promise<string> {
  "use server";
  if (raw === "") throw new Error("Too small");
  return "hello:" + raw;
}
`;

const requireHost = createRequire(HOST_SRC);
const requireCatalog = createRequire(join(REPO_ROOT, "packages/catalog/src/index.ts"));

interface SolidServerRuntime {
  configureServerFunctionsServer(config?: {
    provideEvent?: <T>(event: unknown, fn: () => T) => T;
    endpoint?: string;
  }): void;
  registerServerReference(id: string, fn: (...args: never[]) => unknown): unknown;
  createServerReference(reference: {
    id: string;
    fn: (...args: unknown[]) => unknown;
  }): (...args: unknown[]) => unknown;
  getServerFunction(id: string): (...args: unknown[]) => unknown;
  handleServerFunctionRequest(request: Request): Promise<Response>;
  provideRequestEvent<T>(event: unknown, fn: () => T): T;
}

interface PublishedFixture {
  artifact: VersionArtifact;
  operationArtifact: VersionArtifact;
  routeId: string;
  serverReferenceId: string;
}

const openHosts: ServerHost[] = [];
const openExecutors: ModuleExecutor[] = [];
const openDatabases: PostgresTestDatabase[] = [];
const tempRoots: string[] = [];

afterAll(async () => {
  await Promise.all(openHosts.splice(0).map((host) => host.close().catch(() => {})));
  await Promise.all(openExecutors.splice(0).map((executor) => executor.disposeAll()));
  await Promise.all(openDatabases.splice(0).map((database) => database.close().catch(() => {})));
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

let published: PublishedFixture;
let stockSolid: SolidServerRuntime;
let karstExecutor: ModuleExecutor;
let karstExecutorRoot: string;

beforeAll(async () => {
  published = await publishFixture();
  stockSolid = (await materializeStockArm(published)).solid;
  karstExecutorRoot = await mkdtemp(join(tmpdir(), "karst-s7-executor-"));
  tempRoots.push(karstExecutorRoot);
  karstExecutor = new ModuleExecutor({
    artifactRoot: karstExecutorRoot,
    tenantId: TENANT,
    deadlineMs: 2_000,
  });
  openExecutors.push(karstExecutor);
  await karstExecutor.loadVersion(
    published.artifact.v,
    published.artifact.serverModules,
    published.artifact.routes,
    published.artifact.serverPackages,
  );
});

describe("server-runtime differential", () => {
  it("resolves one workspace Solid copy for host, catalog, and @solidjs/web", async () => {
    const intended = await realpath(SOLID_KERNEL);
    const copies = [
      await packageRootFromRequire(requireHost, "solid-js"),
      await packageRootFromRequire(requireCatalog, "solid-js"),
      await solidRootFromWeb(requireHost.resolve("@solidjs/web")),
    ];
    expect(new Set(copies)).toEqual(new Set([intended]));

    const lockfile = await readFile(join(REPO_ROOT, "pnpm-lock.yaml"), "utf8");
    const registrySolid = new Set(
      [...lockfile.matchAll(/^ {2}solid-js@(\d[^(:\s]*)/gmu)].map((m) => m[1]),
    );
    expect([...registrySolid]).toEqual([SOLID["solid-js"]]);
  });

  it("links the Karst generation's zod to the catalog 4.6.7 copy", async () => {
    const catalogZod = await catalogZodCopy();
    const linked = await linkedGenerationZod(karstExecutorRoot);
    expect(linked).toBe(catalogZod);
  });

  it("publishes sibling closure, package roster, capability import, and exact route id/envelope", () => {
    const { artifact, routeId } = published;
    const route = artifact.routes.find((candidate) => candidate.path === "app/main.tsx/greet");
    expect(route).toMatchObject({
      path: "app/main.tsx/greet",
      handler: {
        kind: "module",
        module: "app/main.js",
        export: "greet",
        id: routeId,
      },
      capabilityImports: [{ local: "currentUser", path: ["me"] }],
    });
    expect(route?.envelope.effects).toContainEqual({
      kind: "calls",
      subject: "me",
      tier: "exact",
    });
    expect(routeId).toBe("nf:decl:greet@app/main.tsx");
    expect(artifact.serverPackages).toEqual(["drizzle-orm", "karst", "zod"]);
    expect(Object.keys(artifact.serverModules ?? {}).sort()).toEqual([
      "__karst/capabilities/auth.js",
      "__karst/capabilities/storage.js",
      "__karst/db-schema.js",
      serverInterpreterEnvironmentModulePath("karst/catalog/logic"),
      "app/lib.js",
      "app/main.js",
    ]);
    expect(artifact.serverModules!["app/main.js"]).toContain('from "./lib.js"');
    expect(artifact.serverModules!["app/main.js"]).toContain('from "zod"');
    expect(artifact.serverModules!["app/main.js"]).toContain(
      'from "../__karst/capabilities/auth.js"',
    );
    expect(artifact.serverModules!["__karst/capabilities/auth.js"]).toContain(
      'createCapabilityNamespace(["me"])',
    );
  });

  it("serves the call through Solid's configured runtime in a plain Node process", async () => {
    const { routeId } = published;
    await expect(invokeStock(routeId)).resolves.toEqual(EXPECTED_ANONYMOUS);

    const response = await stockSolid.handleServerFunctionRequest(solidRequest(routeId));
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(await response.json()).toEqual(EXPECTED_ANONYMOUS);
  });

  it("serves the same greeting through an exact admitted operation", async () => {
    const { operationArtifact, serverReferenceId } = published;
    const root = await mkdtemp(join(tmpdir(), "karst-s7-host-"));
    tempRoots.push(root);
    const store = new FsArtifactStore(root);
    await store.publish(operationArtifact);
    const image = await store.imageOf(TENANT, operationArtifact.v);
    const fixture = await makeHost(root);
    const { host } = fixture;
    expect(host.operationServingAuthority().applicationTransactionFor?.(image)).toBeUndefined();
    await host.activate(operationArtifact.v);
    expect(host.operationServingAuthority().applicationTransactionFor?.(image)).toMatchObject({
      runner: expect.any(Object),
      writeStage: expect.any(Object),
    });
    expect(
      host.operationServingAuthority().applicationTransactionFor?.(`b3:${"f".repeat(64)}` as never),
    ).toBeUndefined();

    const response = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(serverReferenceId)}`,
      {
        method: "POST",
        headers: karstHeaders(),
        body: JSON.stringify([ARG]),
      },
    );
    expect(response.headers.get("content-type")).toMatch(/application\/json/);
    expect(await response.json()).toBe(EXPECTED_ANONYMOUS.greeting);
    expect(fixture.legacyTransactAttempt).not.toHaveBeenCalled();
    expect(fixture.rawModuleDatabaseQuery).not.toHaveBeenCalled();
    await expect(
      fixture.database.query(`select "phase", "terminalKind" from karst.invocation_journal`),
    ).resolves.toMatchObject({
      rows: [{ phase: "settled", terminalKind: "succeeded" }],
    });
    await expect(
      fixture.database.query(`select "status" from karst.invocation_attempts`),
    ).resolves.toMatchObject({ rows: [{ status: "committed" }] });
    await expect(
      fixture.database.query(`select "outcome" from karst.request_records`),
    ).resolves.toMatchObject({ rows: [{ outcome: "ok" }] });
  });

  it("runs the same authored call; stock stub identity stays null and Karst returns the identified user", async () => {
    const { routeId } = published;
    const stockValue = await invokeStock(routeId);
    const karstValue = await invokeKarst(routeId, [ARG], IDENTIFIED_USER);

    expect(stockValue).toEqual(EXPECTED_ANONYMOUS);
    expect(karstValue).toEqual(EXPECTED_IDENTIFIED);
    expect((stockValue as { greeting: string }).greeting).toBe(
      (karstValue as { greeting: string }).greeting,
    );
  });

  it("refuses z.string().min(1) on both served arms", async () => {
    const { routeId } = published;

    await expect(invokeStock(routeId, EMPTY)).rejects.toMatchObject({
      name: "ZodError",
      issues: [expect.objectContaining({ code: "too_small", minimum: 1 })],
    });
    await expect(invokeKarst(routeId, [EMPTY], IDENTIFIED_USER)).rejects.toMatchObject({
      name: "ZodError",
      message: expect.stringMatching(/too_small|Too small/i),
    });

    const stockResponse = await stockSolid.handleServerFunctionRequest(
      solidRequest(routeId, EMPTY),
    );
    expect(parseSolidErrorEnvelope(await stockResponse.text())).toEqual(SOLID_ERROR_ENVELOPE);

    const { operationArtifact, serverReferenceId } = published;
    const root = await mkdtemp(join(tmpdir(), "karst-s7-host-empty-"));
    tempRoots.push(root);
    const store = new FsArtifactStore(root);
    await store.publish(operationArtifact);
    const { host } = await makeHost(root);
    await host.activate(operationArtifact.v);
    const karstResponse = await fetch(
      `http://127.0.0.1:${host.port()}/_server/data/${encodeURIComponent(serverReferenceId)}`,
      {
        method: "POST",
        headers: karstHeaders(),
        body: JSON.stringify([EMPTY]),
      },
    );
    expect(karstResponse.headers.get("x-server-function-error")).toBe("true");
    expect(await karstResponse.json()).toMatchObject({
      ok: false,
      code: "KST_UNCAUGHT_THROW",
      fault: "user",
    });
  });
});

async function publishFixture(): Promise<PublishedFixture> {
  const project = await deriveProject([
    { path: "app/lib.tsx", source: LIB_SOURCE },
    { path: "app/main.tsx", source: MAIN_SOURCE },
  ]);
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  // Analysis on: the published route's capability roster and envelope are the derived ones.
  const artifact = await buildPartitionedVersionArtifact({
    admissionConfiguration: DEFAULT_ADMISSION_CONFIGURATION_V1,
    project,
    tenantId: TENANT,
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      imports: carrier.imports,
      modulePath: carrier.path,
      // The project declares zod.
      bareImports: bareImportRuleV1("test-declares-every-package", () => null),
    },
  });
  const route = artifact.routes.find((candidate) => candidate.path === "app/main.tsx/greet");
  if (route?.handler.kind !== "module") {
    throw new Error("expected native module greet route");
  }
  const operationArtifact = await linkedServerOperationArtifact({
    v: "s7-server-runtime-operation",
    tenantId: TENANT,
    functionName: "greet",
    pins: PINS,
    source: OPERATION_SOURCE,
  });
  const encodedOperations = operationArtifact.nativeSolidDataOperations;
  if (encodedOperations === undefined) {
    throw new Error("expected admitted native operation data");
  }
  const references = decodeNativeSolidDataOperations(encodedOperations).serverReferences;
  if (references.length !== 1) {
    throw new Error("expected one admitted native server reference");
  }
  return {
    artifact,
    operationArtifact,
    routeId: route.handler.id,
    serverReferenceId: references[0]!.serverReferenceId,
  };
}

async function materializeStockArm(fixture: PublishedFixture): Promise<{
  solid: SolidServerRuntime;
}> {
  const root = await mkdtemp(join(tmpdir(), "karst-s7-stock-"));
  tempRoots.push(root);
  await writeFile(join(root, "package.json"), '{"type":"module"}\n', "utf8");
  for (const [path, source] of Object.entries(fixture.artifact.serverModules ?? {})) {
    const destination = join(root, ...path.split("/"));
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, source, "utf8");
  }
  await writeFile(
    join(root, "__karst/runtime.js"),
    [
      "export function createCapabilityNamespace(path) {",
      '  if (Array.isArray(path) && path.length === 1 && path[0] === "me") {',
      "    return function currentUser() { return null; };",
      "  }",
      '  throw new Error("stock differential does not provide " + JSON.stringify(path));',
      "}",
      "export function createDatabase() {",
      '  throw new Error("database persistence is outside this differential");',
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  await mkdir(join(root, "node_modules"), { recursive: true });
  await symlink(await realpath(CATALOG_ZOD), join(root, "node_modules/zod"), "junction");

  const { build } = await import("esbuild");
  const solidRuntimePath = join(root, "__karst/solid-runtime.mjs");
  await build({
    stdin: {
      contents: [
        'export * from "solid-js";',
        'export * from "@solidjs/web";',
        'export * from "@solidjs/web/server-functions";',
        'export * from "@solidjs/web/storage";',
      ].join("\n"),
      resolveDir: dirname(HOST_SRC),
      sourcefile: "karst-s7-stock-solid-runtime.mjs",
      loader: "js",
    },
    outfile: solidRuntimePath,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node", "import"],
    define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
    plugins: [solidBuildTokensPlugin(false)],
    logLevel: "silent",
  });
  const solid = (await import(pathToFileURL(solidRuntimePath).href)) as SolidServerRuntime;
  solid.configureServerFunctionsServer({
    endpoint: "/_server",
    provideEvent: (event, run) => solid.provideRequestEvent(event, run),
  });
  const main = (await import(pathToFileURL(join(root, "app/main.js")).href)) as {
    greet: (raw: string) => unknown;
  };
  solid.registerServerReference(fixture.routeId, main.greet);
  return { solid };
}

async function invokeStock(routeId: string, raw: string = ARG): Promise<unknown> {
  const event = {
    request: new Request("http://karst.test/_server", { method: "POST" }),
    locals: Object.freeze({}),
  };
  const reference = stockSolid.createServerReference({
    id: routeId,
    fn: stockSolid.getServerFunction(routeId),
  });
  return stockSolid.provideRequestEvent(event, () => reference(raw));
}

async function invokeKarst(
  routeId: string,
  args: readonly unknown[],
  currentUser: { readonly id: string; readonly name: string; readonly email: string } | null,
): Promise<unknown> {
  return karstExecutor.invoke(published.artifact.v, routeId, args, {
    event: {
      url: "http://karst.test/_server",
      method: "POST",
      headers: [],
    },
    currentUser,
  });
}

async function makeHost(artifactRoot: string): Promise<{
  readonly host: ServerHost;
  readonly database: PostgresTestDatabase;
  readonly legacyTransactAttempt: ReturnType<typeof vi.fn>;
  readonly rawModuleDatabaseQuery: ReturnType<typeof vi.fn>;
  readonly applicationTransactions: () => number;
}> {
  let target: OperationInvocationService | undefined;
  const operationInvocationTarget: OperationInvocationService = {
    invokeRecorded: () => Promise.resolve({ refused: "test-fake" }),
    owns(serverReferenceId, pinned) {
      return target?.owns(serverReferenceId, pinned) ?? false;
    },
    invoke(request, pinned, queryRefresh) {
      if (target === undefined) {
        throw new Error("test invocation service used before production binding");
      }
      return target.invoke(request, pinned, queryRefresh);
    },
  };
  const operationInvocation = Object.freeze(operationInvocationTarget);
  const database = await openPostgresTestDatabase();
  openDatabases.push(database);
  await database.exec(renderKarstMetadataDdl());
  await database.exec(CHANGE_JOURNAL_TEST_DDL);
  await database.exec(INVOCATION_JOURNAL_DDL);
  let applicationTransactionCount = 0;
  const applicationDatabase = database.port({
    onTransaction: () => {
      applicationTransactionCount += 1;
    },
  });
  const rawModuleDatabaseQuery = vi.fn(async () => {
    throw new Error("raw module database callback must not run");
  });
  const host = new ServerHost({
    tenantId: TENANT,
    artifactRoot,
    port: 0,
    pg: database.config,
    authToken: TOKEN,
    budgets: BUDGETS,
    artifactPins: PINS,
    // The interpreted operation image carries server packages; admission needs the installed identity.
    runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
    operationInvocation,
    applicationDatabasePort: applicationDatabase,
    moduleDatabaseQuery: rawModuleDatabaseQuery,
  });
  const serving = host.operationServingAuthority();
  let nextInvocation = 0;
  const physicalJournal = createInvocationJournalPg({
    database: createPgDatabasePort(database.pool),
    reportSystemFault() {},
  });
  const legacyTransactAttempt = vi.fn(physicalJournal.transactAttempt.bind(physicalJournal));
  const journal: JournalPort = Object.freeze({
    accept: physicalJournal.accept.bind(physicalJournal),
    openAttempt: physicalJournal.openAttempt.bind(physicalJournal),
    transactAttempt: legacyTransactAttempt,
    rollbackAttempt: physicalJournal.rollbackAttempt.bind(physicalJournal),
    settle: physicalJournal.settle.bind(physicalJournal),
    get: physicalJournal.get.bind(physicalJournal),
    recover: physicalJournal.recover.bind(physicalJournal),
  });
  target = createOperationInvocationService({
    serving,
    runtime: createServerOperationRuntime({
      tenantId: TENANT,
      serving,
      sessionStore: {
        currentSession: () => ({
          sessionId: "session:s7-server-runtime",
          incarnation: 1,
        }),
      },
      invocationStore: { currentHandle: () => undefined },
      journal,
      budgets: BUDGETS,
      mintInvocationId: (): InvocationId =>
        mintInvocationId(`inv:s7-server-runtime:${++nextInvocation}`),
      nowSource: () => 1_704_067_200_000,
    }),
  });
  openHosts.push(host);
  await host.listen();
  return {
    host,
    database,
    legacyTransactAttempt,
    rawModuleDatabaseQuery,
    applicationTransactions: () => applicationTransactionCount,
  };
}

function karstHeaders(): Record<string, string> {
  return {
    authorization: `Bearer ${TOKEN}`,
    "content-type": "application/json",
    "sec-fetch-site": "same-origin",
    "x-server-function-format": "8",
    "x-server-function-instance": "karst",
  };
}

function solidRequest(routeId: string, raw: string = ARG): Request {
  return new Request(`http://karst.test/_server/data/${encodeURIComponent(routeId)}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      "x-server-function-format": "8",
      "x-server-function-instance": "stock",
    },
    body: JSON.stringify([raw]),
  });
}

async function catalogZodCopy(): Promise<string> {
  const catalogZod = await realpath(CATALOG_ZOD);
  const pkg = JSON.parse(await readFile(join(catalogZod, "package.json"), "utf8")) as {
    name: string;
    version: string;
  };
  expect(pkg.name).toBe("zod");
  expect(pkg.version).toBe("4.6.7");
  expect(catalogZod).toContain("/zod@4.6.7/");
  return catalogZod;
}

async function linkedGenerationZod(root: string): Promise<string> {
  const matches: string[] = [];
  for await (const relativePath of glob("**/generation-*/node_modules/zod", { cwd: root })) {
    matches.push(join(root, relativePath));
  }
  if (matches.length !== 1) {
    throw new Error(
      `expected one generation zod link under ${root}, found ${JSON.stringify(matches)}`,
    );
  }
  return realpath(matches[0]!);
}

function parseSolidErrorEnvelope(body: string): unknown {
  const jsonStart = body.indexOf("{");
  if (!body.startsWith(";0x") || jsonStart < 0) {
    throw new Error(`expected Solid error envelope, got ${JSON.stringify(body)}`);
  }
  return JSON.parse(body.slice(jsonStart));
}

async function packageRootFromRequire(req: NodeJS.Require, specifier: string): Promise<string> {
  let dir = dirname(req.resolve(specifier));
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(dir, "package.json"))) return realpath(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`no package.json for ${specifier}`);
}

async function solidRootFromWeb(webEntry: string): Promise<string> {
  let dir = dirname(webEntry);
  for (let depth = 0; depth < 10; depth += 1) {
    const candidate = join(dir, "node_modules/solid-js");
    if (existsSync(candidate)) return realpath(candidate);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("could not resolve solid-js from @solidjs/web");
}
