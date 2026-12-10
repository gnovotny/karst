import { SOLID_ECOSYSTEM as SOLID } from "@karst/catalog/solid-ecosystem";
import { cp, mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkerFactory, WorkerHandle } from "@karst/os";
import { nodeWorkerFactory, wrapNodeWorker } from "@karst/os/node";
import { createInProcessWorkerFactory, EventTargetPort } from "@karst/os/testing";
import { INTERPRETER_ABI } from "@karst/nf-interpreter/evaluator";
import * as nfSchema from "@karst/nf-core";
import type { NfExecutionProfile } from "@karst/nf-core";
import { mintRowId } from "@karst/db/shape";

import type { RouteEntry, VersionArtifact } from "../src/artifact.js";
import { releaseImageIdOfArtifact } from "../src/artifact-image.js";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import {
  admitServerSuccessor,
  encodeIssuedServerSuccessor,
  InterpretedUnitStore,
  parseServerSuccessor,
  type InterpretedServerRecord,
} from "../src/interpreted-install.js";
import { admitSelectedArtifactForServing } from "../src/selected-artifact-admission.js";
import {
  interpretedRecordOf,
  interpretedRouteOf,
  NF_TEST_PROFILE,
  nfArtifact,
} from "./fixtures/nf.js";
import { moduleCapabilityCall } from "../src/host.js";
import { BOUNDED_SERVER_NF_PROFILE } from "../../authoring/src/publish.js";
import {
  admitWorkerDatabasePacketArgs,
  createModuleInsertPreparation,
  moduleDatabaseCapabilityCall,
  type AuthorizedModulePacket,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";
import {
  MODULE_EXECUTOR_ABI,
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
  MODULE_EXECUTOR_WATCHDOG_GRACE_MS,
  MODULE_RUNTIME_PATH,
  isModuleExecutorRefusal,
  ModuleExecutor,
  UI_RENDER_WATCHDOG_MS,
  type FloatingRejection,
  type LinkedCallbackFault,
  type ModuleExecutionDisposition,
  type ModulePackageSources,
  modulePackageSourcesFromEnvironment,
  projectEnvironmentNamesFromEnvironment,
} from "../src/module-executor.js";
import { SQLITE_BUSY_RETRY_LIMIT_MS } from "../src/sqlite-database.js";
import { LUCIDE_CORE_SPECIFIER } from "../../client-compiler/src/compile/ecosystem-specifiers.js";
import { lucideOwnBarrels } from "../../client-compiler/test/lucide-own-barrels.js";
import { createUiRenderWorkerPortV1 } from "../src/ui-render-worker-port.js";
import {
  buildUiArtifact,
  bufferedUiRenderPort,
  openUiImage,
  uiRenderRequest,
} from "./ui-render-worker-support.js";
import {
  PROGRAM_SERVER_PROFILE,
  programServerSuccessor,
  updateOf,
} from "./fixtures/program-server-successor.js";
import {
  nativeImage,
  openReimportHost,
  REIMPORT_TENANT,
  tappedWorkerFactory,
  type EmittedEdit,
  type NativeImage,
} from "./fixtures/server-reimport.js";

const executors: ModuleExecutor[] = [];
const roots: string[] = [];
/** The release's Lucide assets as the project-service fixture builds them (lane global setup). */
const LUCIDE_ROOT = join(
  import.meta.dirname,
  "../../../.karst/test-fixtures/project-service-runtime/frozen/lucide",
);

afterEach(async () => {
  await Promise.all(executors.splice(0).map((executor) => executor.disposeAll()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface LucideIndex {
  readonly icons: Readonly<Record<string, readonly [offset: number, length: number]>>;
  /** The first byte after the index line. */
  readonly start: number;
}

function lucideIndex(file: Buffer): LucideIndex {
  const newline = file.indexOf(10);
  return {
    ...(JSON.parse(file.subarray(0, newline).toString()) as Omit<LucideIndex, "start">),
    start: newline + 1,
  };
}

async function copyLucideAssets(): Promise<string> {
  const copy = await mkdtemp(join(tmpdir(), "lucide-assets-"));
  roots.push(copy);
  await cp(LUCIDE_ROOT, copy, { recursive: true });
  return copy;
}

function moduleRoute(id: string, module = "app/main.js", exportName = "run"): RouteEntry {
  return {
    path: exportName,
    handler: { kind: "module", module, export: exportName, id },
    envelope: { name: exportName, effects: [] },
  };
}

async function makeExecutor(
  options: {
    deadlineMs?: number;
    watchdogGraceMs?: number;
    disposeWaitMs?: number;
    /** The project's `node_modules`; the runtime roots stay the environment's. */
    projectPackages?: string;
    packageSources?: ModulePackageSources;
    removeGeneration?: (moduleRoot: string) => Promise<void>;
    workerFactory?: WorkerFactory;
    onLinkedFault?: (fault: LinkedCallbackFault) => void;
    onFloatingRejection?: (rejection: FloatingRejection) => void;
    onWorkerCreated?: (instanceId: string) => void;
    lucideRoot?: string;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "karst-module-executor-"));
  roots.push(root);
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: "tenant-test",
    deadlineMs: options.deadlineMs ?? 500,
    ...(options.onLinkedFault === undefined ? {} : { onLinkedFault: options.onLinkedFault }),
    ...(options.onFloatingRejection === undefined
      ? {}
      : { onFloatingRejection: options.onFloatingRejection }),
    ...(options.onWorkerCreated === undefined ? {} : { onWorkerCreated: options.onWorkerCreated }),
    ...(options.watchdogGraceMs === undefined ? {} : { watchdogGraceMs: options.watchdogGraceMs }),
    ...(options.disposeWaitMs === undefined ? {} : { disposeWaitMs: options.disposeWaitMs }),
    ...(options.packageSources !== undefined
      ? { packageSources: options.packageSources }
      : options.projectPackages === undefined
        ? {}
        : {
            packageSources: {
              ...modulePackageSourcesFromEnvironment(),
              project: options.projectPackages,
            },
          }),
    ...(options.removeGeneration === undefined
      ? {}
      : { removeGeneration: options.removeGeneration }),
    ...(options.workerFactory === undefined ? {} : { workerFactory: options.workerFactory }),
    ...(options.lucideRoot === undefined ? {} : { lucideRoot: options.lucideRoot }),
  });
  executors.push(executor);
  return executor;
}

const event = (marker: string) => ({
  url: "http://karst.test/_server",
  method: "POST",
  headers: [["x-test-marker", marker]] as const,
});

function databaseModules(main: string): Readonly<Record<string, string>> {
  return {
    "__karst/capabilities/db.js": `
      import { createDatabase } from "../runtime.js";
      export const DB = createDatabase(["db"]);
    `,
    "app/schema.js": `
      import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
      export const Task = pgTable("task", {
        id: text("id"),
        status: text("status"),
        payload: jsonb("payload"),
        due: timestamp("due", { withTimezone: true }),
      });
      export const Board = pgTable("board", { id: text("id"), title: text("title") });
    `,
    "app/main.js": main,
  };
}

function insertDatabaseModules(main: string): Readonly<Record<string, string>> {
  return {
    "__karst/capabilities/db.js": `
      import { createDatabase } from "../runtime.js";
      export const DB = createDatabase(["db"]);
    `,
    "app/schema.js": `
      import { pgTable, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
      export const Task = pgTable("task", {
        id: uuid("id"),
        status: text("status"),
        due: timestamp("due", { withTimezone: true }),
      });
    `,
    "app/main.js": main,
  };
}

function testInsertPreparation(mutationId: string) {
  return Object.freeze({
    mutationId,
    contexts: Object.freeze({
      "public.task": Object.freeze({
        entity: Object.freeze({
          stmt: "entity" as const,
          name: "Task",
          fields: Object.freeze({
            status: Object.freeze({
              type: Object.freeze({ kind: "string" as const }),
              optional: true,
            }),
            due: Object.freeze({
              type: Object.freeze({ kind: "date" as const }),
              optional: true,
            }),
          }),
        }),
      }),
    }),
  });
}

describe("ModuleExecutor — native ESM version workers", () => {
  it("pins the complete executor environment identity in one ABI value", () => {
    expect(MODULE_EXECUTOR_ABI).toBe("module-executor/2");
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain("module-executor-environment/2");
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain("executor=module-executor/2");
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`interpreter=${INTERPRETER_ABI}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`node=${process.versions.node}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`v8=${process.versions.v8}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`modules=${process.versions.modules}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`napi=${process.versions.napi}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`platform=${process.platform}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`arch=${process.arch}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`@karst/solid-kernel@${SOLID["solid-js"]}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain(`@solidjs/web@${SOLID["@solidjs/web"]}`);
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain("drizzle-orm=1.0.0-rc.5");
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain("esbuild=0.28.1");
    expect(MODULE_EXECUTOR_ENVIRONMENT_ABI).toContain("zod@4.6.7");
  });

  it("finds package dependencies in npm and pnpm runtime layouts", () => {
    expect(
      modulePackageSourcesFromEnvironment(
        "/opt/project/node_modules/.pnpm/karst@1/node_modules/karst/dist/module-executor.js",
      ).runtime.slice(0, 2),
    ).toEqual([
      "/opt/project/node_modules/.pnpm/karst@1/node_modules/karst/node_modules",
      "/opt/project/node_modules/.pnpm/karst@1/node_modules",
    ]);
  });

  it("keeps the project's node_modules apart from the runtime roots in every layout", () => {
    expect(
      modulePackageSourcesFromEnvironment(
        "/repo/.karst/test-fixtures/runtime/dist/project-service-host-child.js",
        "/tmp/project/node_modules",
      ),
    ).toEqual({
      runtime: [
        "/repo/.karst/test-fixtures/runtime/node_modules",
        "/repo/.karst/test-fixtures",
        "/repo/.karst/test-fixtures/catalog/node_modules",
      ],
      project: "/tmp/project/node_modules",
      runtimeOnly: [],
    });
    // An npm install's runtime roots include the project's node_modules; the project source is still its own.
    expect(
      modulePackageSourcesFromEnvironment(
        "/opt/project/node_modules/karst/dist/project-service-host-child.js",
        "/opt/project/node_modules",
      ),
    ).toEqual({
      runtime: [
        "/opt/project/node_modules/karst/node_modules",
        "/opt/project/node_modules",
        "/opt/project/node_modules/catalog/node_modules",
      ],
      project: "/opt/project/node_modules",
      runtimeOnly: [],
    });
    expect(
      modulePackageSourcesFromEnvironment(
        "/opt/x/dist/child.js",
        "/opt/project/node_modules",
        '["@kobalte/core","seroval"]',
      ).runtimeOnly,
    ).toEqual(["@kobalte/core", "seroval"]);
  });

  it("refuses a relative or empty project package root", () => {
    expect(() => modulePackageSourcesFromEnvironment(undefined, "project/node_modules")).toThrow(
      /KARST_PROJECT_PACKAGE_ROOT must be an absolute path/,
    );
    expect(() => modulePackageSourcesFromEnvironment(undefined, "")).toThrow(
      /KARST_PROJECT_PACKAGE_ROOT must be an absolute path/,
    );
    expect(() =>
      modulePackageSourcesFromEnvironment(undefined, "/opt/project/node_modules", '{"zod":true}'),
    ).toThrow(/KARST_RUNTIME_ONLY_PACKAGES must be a JSON array/);
  });

  it("reads the project environment file's names the project service lists, or none", () => {
    expect(projectEnvironmentNamesFromEnvironment('["API_KEY","PUBLIC_DOCS"]')).toEqual([
      "API_KEY",
      "PUBLIC_DOCS",
    ]);
    expect(projectEnvironmentNamesFromEnvironment(undefined)).toEqual([]);
    for (const malformed of ["API_KEY", '{"API_KEY":true}', "[1]"]) {
      expect(() => projectEnvironmentNamesFromEnvironment(malformed)).toThrow(
        /KARST_PROJECT_ENVIRONMENT_NAMES must be a JSON array/,
      );
    }
  });

  it("loads a nested sibling graph and exposes Solid's request event", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@mod-v1");
    await executor.loadVersion(
      "v1",
      {
        "app/lib.js": `export const suffix = "ok";`,
        "app/main.js": `
          import { getRequestEvent } from "@solidjs/web";
          import { suffix } from "./lib.js";
          export function run(name) {
            return { name, suffix, marker: getRequestEvent().request.headers.get("x-test-marker") };
          }
        `,
      },
      [route],
      ["@solidjs/web"],
    );

    await expect(
      executor.invoke("v1", route.handler.kind === "module" ? route.handler.id : "", ["Ada"], {
        event: event("request-v1"),
      }),
    ).resolves.toEqual({ name: "Ada", suffix: "ok", marker: "request-v1" });
  });

  it("keeps two versions' module state and request scopes isolated", async () => {
    const executor = await makeExecutor();
    const route1 = moduleRoute("nf:decl:run@mod-v1");
    const route2 = moduleRoute("nf:decl:run@mod-v2");
    const source = (version: string) => `
      import { getRequestEvent } from "@solidjs/web";
      let count = 0;
      export function run() {
        count += 1;
        return { version: ${JSON.stringify(version)}, count, marker: getRequestEvent().request.headers.get("x-test-marker") };
      }
    `;
    await executor.loadVersion("v1", { "app/main.js": source("v1") }, [route1], ["@solidjs/web"]);
    await executor.loadVersion("v2", { "app/main.js": source("v2") }, [route2], ["@solidjs/web"]);

    await expect(
      executor.invoke("v1", "nf:decl:run@mod-v1", [], { event: event("one") }),
    ).resolves.toEqual({ version: "v1", count: 1, marker: "one" });
    await expect(
      executor.invoke("v1", "nf:decl:run@mod-v1", [], { event: event("two") }),
    ).resolves.toEqual({ version: "v1", count: 2, marker: "two" });
    await expect(
      executor.invoke("v2", "nf:decl:run@mod-v2", [], { event: event("other") }),
    ).resolves.toEqual({ version: "v2", count: 1, marker: "other" });
  });

  it("links exactly a declared package root and loads it in the worker", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@zod");
    await executor.loadVersion(
      "v-zod",
      {
        "app/main.js": `
          import { z } from "zod";
          const schema = z.object({ value: z.string() });
          export function run(input) { return schema.parse(input).value; }
        `,
      },
      [route],
      ["zod"],
    );
    await expect(
      executor.invoke("v-zod", "nf:decl:run@zod", [{ value: "linked" }], { event: event("z") }),
    ).resolves.toBe("linked");
  });

  it("refuses an installed non-node package absent from the artifact roster", async () => {
    const executor = await makeExecutor();
    await expect(
      executor.loadVersion(
        "v-zod-unlisted",
        {
          "app/main.js": `
            import { z } from "zod";
            export function run(value) { return z.string().parse(value); }
          `,
        },
        [moduleRoute("nf:decl:run@zod-unlisted")],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      repair: {
        params: {
          version: "v-zod-unlisted",
          reason: "activation-failed",
          specifier: "zod",
        },
      },
    });
  });

  it("carries typed repair when a runtime import misses the package roster", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@runtime-unlisted");
    await executor.loadVersion(
      "v-runtime-unlisted",
      {
        "app/main.js": `export async function run() { return import("zod"); }`,
      },
      [route],
    );
    await expect(
      executor.invoke("v-runtime-unlisted", "nf:decl:run@runtime-unlisted", [], {
        event: event("runtime-unlisted"),
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      repair: {
        id: "republish-version",
        params: {
          version: "v-runtime-unlisted",
          reason: "activation-failed",
          specifier: "zod",
        },
      },
    });
  });

  it("activates a retained Drizzle operator import from the publisher roster", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@drizzle");
    await executor.loadVersion(
      "v-drizzle",
      {
        "app/main.js": `
          import { eq } from "drizzle-orm";
          export function run() { return typeof eq; }
        `,
      },
      [route],
      ["drizzle-orm"],
    );
    await expect(
      executor.invoke("v-drizzle", "nf:decl:run@drizzle", [], { event: event("drizzle") }),
    ).resolves.toBe("function");
  });

  it("resolves authored drizzle imports to the runtime's one frozen drizzle instance", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@drizzle-instance");
    await executor.loadVersion(
      "v-drizzle-instance",
      {
        "app/main.js": `
          import { eq } from "drizzle-orm";
          import { PgTable } from "drizzle-orm/pg-core";
          export function run() {
            return [
              import.meta.resolve("drizzle-orm"),
              import.meta.resolve("drizzle-orm/pg-core"),
              Object.isFrozen(PgTable.prototype) && Object.isFrozen(eq),
            ];
          }
        `,
      },
      [route],
      ["drizzle-orm"],
    );
    await expect(
      executor.invoke("v-drizzle-instance", "nf:decl:run@drizzle-instance", [], {
        event: event("drizzle-instance"),
      }),
    ).resolves.toEqual([
      expect.stringMatching(/\/__karst\/drizzle\/index\.js$/u),
      expect.stringMatching(/\/__karst\/drizzle\/pg-core\.js$/u),
      // Frozen by the runtime before authored import: the authored PgTable is the runtime's.
      true,
    ]);
    const root = roots.at(-1)!;
    const runtimePath = (await readdir(root, { recursive: true })).find((path) =>
      path.endsWith(MODULE_RUNTIME_PATH),
    );
    const runtime = await readFile(join(root, runtimePath!), "utf8");
    // drizzle lives in the chunk the runtime shares with the authored entries, not inline.
    expect(runtime).not.toMatch(/class PgDialect\b/u);
    expect(runtime).toMatch(/from "\.\/drizzle\/chunk-[A-Z0-9]+\.js"/u);
  });

  it("refuses an authored drizzle-orm entry outside the shared runtime", async () => {
    const executor = await makeExecutor();
    await expect(
      executor.loadVersion(
        "v-drizzle-entry",
        {
          "app/main.js": `
          import { sql } from "drizzle-orm/sql";
          export function run() { return typeof sql; }
        `,
        },
        [moduleRoute("nf:decl:run@drizzle-entry")],
        ["drizzle-orm"],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      message: expect.stringContaining(
        "drizzle-orm entry is not in the shared server runtime: drizzle-orm/sql",
      ),
    });
  });

  it("generates Lucide before the project's copy, one component per icon and one context", async () => {
    const project = await mkdtemp(join(tmpdir(), "host-lucide-project-"));
    roots.push(project);
    // The project's own copy, which a server import must never load.
    await mkdir(join(project, "@lucide", "solid"), { recursive: true });
    await writeFile(
      join(project, "@lucide", "solid", "package.json"),
      JSON.stringify({ name: "@lucide/solid", type: "module", exports: { ".": "./index.js" } }),
    );
    await writeFile(
      join(project, "@lucide", "solid", "index.js"),
      'export const source = "project";\n',
    );
    // Shaped like the catalog's server build: a package whose bare Lucide and Solid imports the
    // loader serves, here reached through the same branch as a UI module.
    await mkdir(join(project, "icon-kit"), { recursive: true });
    await writeFile(
      join(project, "icon-kit", "package.json"),
      JSON.stringify({ name: "icon-kit", type: "module", exports: { ".": "./index.js" } }),
    );
    await writeFile(
      join(project, "icon-kit", "index.js"),
      [
        'import Copy from "@lucide/solid/icons/copy";',
        'import { createRoot } from "solid-js";',
        'export { Bell as KitBell, LucideContext as KitContext } from "@lucide/solid";',
        "export const KitCopy = (props) => Copy(props);",
        "export const kitSolid = createRoot;",
        "export const kitAttempt = (specifier) => import(specifier);",
        "",
      ].join("\n"),
    );
    const executor = await makeExecutor({
      deadlineMs: 5_000,
      projectPackages: project,
      lucideRoot: LUCIDE_ROOT,
    });
    await executor.loadVersion(
      "v-lucide",
      {
        "app/main.js": `
          import Bell from "@lucide/solid/icons/bell";
          import AlertTriangle from "@lucide/solid/icons/alert-triangle";
          import TriangleAlert from "@lucide/solid/icons/triangle-exclamation-point";
          import { Bell as BarrelBell, BellIcon, LucideBell, Icon, LucideContext, LucideProvider, icons } from "@lucide/solid";
          import * as rootBarrel from "@lucide/solid";
          import * as iconsBarrel from "@lucide/solid/icons";
          import * as indexBarrel from "@lucide/solid/icons/index";
          import { KitBell, KitContext, KitCopy, kitAttempt, kitSolid } from "icon-kit";
          import { createRoot } from "solid-js";
          import { renderToString } from "@solidjs/web";
          const width = (html) => /width="(\\d+)"/u.exec(html)?.[1];
          const provide = (size, child) => renderToString(() => LucideProvider({ size, get children() { return child({}); } }));
          export function identities() {
            return [
              BarrelBell === Bell,
              BellIcon === Bell,
              LucideBell === Bell,
              icons.Bell === Bell,
              indexBarrel.Bell === Bell,
              iconsBarrel === rootBarrel,
              AlertTriangle === TriangleAlert,
              KitBell === Bell,
              KitContext === LucideContext,
              kitSolid === createRoot,
              typeof Icon,
              "source" in rootBarrel,
              Object.getPrototypeOf(icons),
              Object.isFrozen(icons),
            ];
          }
          export function shapes() {
            return [Object.keys(rootBarrel).sort(), Object.keys(indexBarrel).sort(), Object.keys(icons)];
          }
          export function sizes() {
            return [
              width(renderToString(() => Bell({}))),
              width(provide(48, Bell)),
              width(provide(40, BarrelBell)),
              // The kit's icon, under the project's provider.
              width(provide(32, KitCopy)),
            ];
          }
          export async function attempt(specifier) { return import(specifier); }
          export async function attemptInKit(specifier) { return kitAttempt(specifier); }
        `,
      },
      [
        moduleRoute("nf:decl:identities@lucide", "app/main.js", "identities"),
        moduleRoute("nf:decl:shapes@lucide", "app/main.js", "shapes"),
        moduleRoute("nf:decl:sizes@lucide", "app/main.js", "sizes"),
        moduleRoute("nf:decl:attempt@lucide", "app/main.js", "attempt"),
        moduleRoute("nf:decl:attemptInKit@lucide", "app/main.js", "attemptInKit"),
      ],
      ["@lucide/solid", "icon-kit"],
    );
    const call = (route: string, args: readonly unknown[] = []) =>
      executor.invoke("v-lucide", `nf:decl:${route}@lucide`, args, { event: event(route) });
    await expect(call("identities")).resolves.toEqual([
      ...new Array<boolean>(10).fill(true),
      "function",
      false,
      null,
      true,
    ]);
    // Against Lucide's own source, not icons.bin's table, so a row dropped from the table fails.
    const own = await lucideOwnBarrels();
    await expect(call("shapes")).resolves.toEqual([
      Object.keys(own.root).sort(),
      Object.keys(own.index).sort(),
      Object.keys(own.root.icons),
    ]);
    await expect(call("sizes")).resolves.toEqual(["24", "48", "40", "32"]);
    // Any specifier outside the generated set is refused, never resolved from the project.
    for (const specifier of [
      "@lucide/solid/dist/esm/lucide-solid.mjs",
      "@lucide/solid/icons/not-an-icon",
      "@lucide/solid/icons/__proto__",
      LUCIDE_CORE_SPECIFIER,
    ]) {
      await expect(call("attempt", [specifier])).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: { params: { reason: "package-unavailable", specifier } },
      });
    }
    // The core root is only a compiled UI module's: a package cannot name it either.
    await expect(call("attemptInKit", [LUCIDE_CORE_SPECIFIER])).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "package-unavailable", specifier: LUCIDE_CORE_SPECIFIER } },
    });
    // Generated URLs are internal: authored code reaches a module only by its package specifier.
    for (const specifier of ["host-lucide:factory", "host-lucide:icon/bell"]) {
      await expect(call("attempt", [specifier])).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        message: expect.stringContaining("generated Lucide modules are internal"),
        repair: { params: { reason: "activation-failed", specifier } },
      });
    }
  });

  it("a compiled UI module's barrel imports reach the core root and one Lucide context", async () => {
    // The partition's barrel table rewrites these two names before the SSR compile, as in a project.
    const barrels = new Map([
      [
        "@lucide/solid",
        new Map<string, readonly [string, string]>([
          ["Bell", ["@lucide/solid/icons/bell", "default"]],
          ["LucideProvider", [LUCIDE_CORE_SPECIFIER, "LucideProvider"]],
        ]),
      ],
    ]);
    const project = await mkdtemp(join(tmpdir(), "lucide-ui-project-"));
    roots.push(project);
    // The installed copy the loader links for a UI module and must never load.
    await mkdir(join(project, "@lucide", "solid"), { recursive: true });
    await writeFile(
      join(project, "@lucide", "solid", "package.json"),
      JSON.stringify({ name: "@lucide/solid", type: "module", exports: { ".": "./index.js" } }),
    );
    await writeFile(
      join(project, "@lucide", "solid", "index.js"),
      'throw new Error("the project\'s Lucide loaded on the server");\n',
    );
    const artifact = await buildUiArtifact(
      [
        {
          path: "app/main.tsx",
          source: `import { createRouter } from "@solidjs/router";
import { Bell, LucideProvider } from "@lucide/solid";
export function Home() { return <main><LucideProvider size={40}><Bell /></LucideProvider></main>; }
const Router = createRouter({ routes: [{ path: "/", component: Home }] });
export default function App() { return <Router>{(props) => props.children}</Router>; }`,
        },
      ],
      false,
      false,
      barrels,
    );
    expect(Object.values(artifact.compiled.artifact.serverModules).join("\n")).toContain(
      JSON.stringify(LUCIDE_CORE_SPECIFIER),
    );
    const image = await openUiImage([], {
      artifact,
      projectPackages: project,
      lucideRoot: LUCIDE_ROOT,
    });
    try {
      const outcome = await bufferedUiRenderPort(
        createUiRenderWorkerPortV1({
          executor: image.executor,
          read: async () => {
            throw new Error("no reads");
          },
        }),
      ).render(uiRenderRequest(image, "http://127.0.0.1:4100/"));
      expect(outcome, JSON.stringify(outcome)).toMatchObject({
        kind: "complete",
        failedFragments: [],
      });
      if (outcome.kind !== "complete") return;
      const svg = /<svg\b[^>]*>/u.exec(outcome.html)?.[0];
      expect(svg).toMatch(/\bclass="lucide lucide-bell\b/u);
      expect(svg).toMatch(/\bwidth="40"/u);
    } finally {
      await image.close();
    }
  });

  it("reads an icon's literal only when it renders or its own module loads", async () => {
    // Every literal but Bell's is invalid JSON and invalid JavaScript, so a read of one fails.
    const file = await readFile(join(LUCIDE_ROOT, "icons.bin"));
    const index = lucideIndex(file);
    const copy = await copyLucideAssets();
    const bytes = Uint8Array.from(file);
    for (const [name, [offset, length]] of Object.entries(index.icons))
      if (name !== "bell") bytes.fill(35, index.start + offset, index.start + offset + length);
    await writeFile(join(copy, "icons.bin"), bytes);
    const executor = await makeExecutor({ deadlineMs: 5_000, lucideRoot: copy });
    await executor.loadVersion(
      "v-lucide-lazy",
      {
        "app/main.js": `
          import { Activity, Bell } from "@lucide/solid";
          import { renderToString } from "@solidjs/web";
          export function barrel() {
            let other;
            try { other = renderToString(() => Activity({})); } catch (error) { other = error.name; }
            return [renderToString(() => Bell({})).includes("<svg"), other];
          }
          export async function own(name) {
            const Own = (await import("@lucide/solid/icons/" + name)).default;
            return renderToString(() => Own({})).includes("<svg");
          }
        `,
      },
      [
        moduleRoute("nf:decl:barrel@lucide-lazy", "app/main.js", "barrel"),
        moduleRoute("nf:decl:own@lucide-lazy", "app/main.js", "own"),
      ],
      ["@lucide/solid"],
    );
    const call = (route: string, args: readonly unknown[] = []) =>
      executor.invoke("v-lucide-lazy", `nf:decl:${route}@lucide-lazy`, args, {
        event: event(route),
      });
    await expect(call("barrel")).resolves.toEqual([true, "SyntaxError"]);
    await expect(call("own", ["bell"])).resolves.toBe(true);
    await expect(call("own", ["activity"])).rejects.toMatchObject({ name: "SyntaxError" });
  });

  it("refuses a truncated icons.bin at the first Lucide import", async () => {
    const copy = await copyLucideAssets();
    const file = await readFile(join(LUCIDE_ROOT, "icons.bin"));
    await writeFile(join(copy, "icons.bin"), file.subarray(0, file.length - 1));
    const executor = await makeExecutor({ deadlineMs: 5_000, lucideRoot: copy });
    await expect(
      executor.loadVersion(
        "v-lucide-truncated",
        { "app/main.js": 'export { Bell as run } from "@lucide/solid";' },
        [moduleRoute("nf:decl:run@lucide-truncated")],
        ["@lucide/solid"],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      message: expect.stringContaining("the release's Lucide data is unreadable"),
    });
  });

  it("refuses an icons.bin whose ranges are out of order at the first Lucide import", async () => {
    const copy = await copyLucideAssets();
    const file = await readFile(join(LUCIDE_ROOT, "icons.bin"));
    const newline = file.indexOf(10);
    const line = JSON.parse(file.subarray(0, newline).toString()) as {
      icons: Record<string, [number, number]>;
    };
    // The lengths still sum to the file's size, so only the order check can refuse this.
    const [first, second] = Object.values(line.icons);
    const offset = first![0];
    first![0] = second![0];
    second![0] = offset;
    await writeFile(
      join(copy, "icons.bin"),
      Buffer.concat([Buffer.from(`${JSON.stringify(line)}\n`), file.subarray(newline + 1)]),
    );
    const executor = await makeExecutor({ deadlineMs: 5_000, lucideRoot: copy });
    await expect(
      executor.loadVersion(
        "v-lucide-unordered",
        { "app/main.js": 'export { Bell as run } from "@lucide/solid";' },
        [moduleRoute("nf:decl:run@lucide-unordered")],
        ["@lucide/solid"],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      message: expect.stringContaining("the release's Lucide data is unreadable"),
    });
  });

  it.each([
    // A checkout-source executor: no release beside it, so no assets and no fallback copy.
    ["no root", () => undefined],
    // The browser release: packaged, so it names the directory, which it does not ship.
    ["a root with no assets", async () => mkdtemp(join(tmpdir(), "lucide-empty-"))],
  ])("refuses a server Lucide import with %s, and runs other modules", async (_name, rootOf) => {
    const lucideRoot = await rootOf();
    if (lucideRoot !== undefined) roots.push(lucideRoot);
    const executor = await makeExecutor(lucideRoot === undefined ? {} : { lucideRoot });
    await executor.loadVersion(
      "v-lucide-plain",
      { "app/main.js": "export function run() { return 1; }" },
      [moduleRoute("nf:decl:run@lucide-plain")],
    );
    await expect(
      executor.invoke("v-lucide-plain", "nf:decl:run@lucide-plain", [], { event: event("plain") }),
    ).resolves.toBe(1);
    await expect(
      executor.loadVersion(
        "v-lucide-absent",
        {
          "app/main.js": `
            import Bell from "@lucide/solid/icons/bell";
            export function run() { return typeof Bell; }
          `,
        },
        [moduleRoute("nf:decl:run@lucide-absent")],
        ["@lucide/solid"],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      message: expect.stringContaining("the release has no Lucide server modules"),
      // A refusal while the module loads reports the activation, with the refused specifier.
      repair: { params: { specifier: "@lucide/solid/icons/bell" } },
    });
  });

  it("refuses a declared package that is absent at serve time with KST_SERVER_MODULE_UNAVAILABLE", async () => {
    const executor = await makeExecutor();
    await expect(
      executor.loadVersion(
        "v-missing",
        { "app/main.js": `export function run() { return true; }` },
        [moduleRoute("nf:decl:run@missing")],
        ["package-that-does-not-exist-in-karst"],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      repair: {
        id: "republish-version",
        params: {
          version: "v-missing",
          reason: "package-unavailable",
          specifier: "package-that-does-not-exist-in-karst",
        },
      },
    });
  });

  it("serves only the server-loaded karst entries of a linked karst, a computed specifier too", async () => {
    // A karst whose export map would resolve every specifier below, `node` copy included.
    const runtime = await mkdtemp(join(tmpdir(), "karst-module-karst-"));
    roots.push(runtime);
    const karst = join(runtime, "karst");
    await mkdir(join(karst, "dist", "catalog", "logic"), { recursive: true });
    await mkdir(join(karst, "dist", "db"), { recursive: true });
    await writeFile(
      join(karst, "package.json"),
      JSON.stringify({
        name: "karst",
        type: "module",
        exports: {
          "./catalog/logic": "./dist/catalog/logic.js",
          "./catalog/logic/*": "./dist/catalog/logic/*.js",
          "./db": { node: "./dist/db/server.js", import: "./dist/db/index.js" },
        },
      }),
    );
    await writeFile(
      join(karst, "dist", "catalog", "logic.js"),
      "export function filterBarWhere(filters) { return filters; }\n",
    );
    await writeFile(
      join(karst, "dist", "catalog", "logic", "filter-bar-where.js"),
      'export const marker = "subpath";\n',
    );
    await writeFile(join(karst, "dist", "db", "server.js"), 'export const marker = "db";\n');
    const executor = await makeExecutor({ packageSources: { runtime: [runtime] } });
    await executor.loadVersion(
      "v-karst-entries",
      {
        "app/main.js": [
          'import { filterBarWhere } from "karst/catalog/logic";',
          "export function run() { return filterBarWhere({ and: [1] }).and.length; }",
          'export async function db() { const s = "karst/" + "db"; return (await import(s)).marker; }',
          "export async function deep() {",
          '  const s = "karst/catalog/logic/" + "filter-bar-where";',
          "  return (await import(s)).marker;",
          "}",
        ].join("\n"),
      },
      [
        moduleRoute("nf:decl:run@karst-entries"),
        moduleRoute("nf:decl:db@karst-entries", "app/main.js", "db"),
        moduleRoute("nf:decl:deep@karst-entries", "app/main.js", "deep"),
      ],
      ["karst"],
    );
    await expect(
      executor.invoke("v-karst-entries", "nf:decl:run@karst-entries", [], { event: event("run") }),
    ).resolves.toBe(1);
    for (const [name, specifier] of [
      ["db", "karst/db"],
      ["deep", "karst/catalog/logic/filter-bar-where"],
    ] as const) {
      await expect(
        executor.invoke("v-karst-entries", `nf:decl:${name}@karst-entries`, [], {
          event: event(name),
        }),
      ).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        message: expect.stringContaining("this entry is not server-loaded"),
        repair: { params: { specifier } },
      });
    }
  });

  it("loads a vendored URL import and the files it imports as ES modules that share Solid", async () => {
    // The project's `.karst/vendor/lock.json` maps the URL to its file.
    const project = await mkdtemp(join(tmpdir(), "karst-module-vendor-"));
    roots.push(project);
    await mkdir(join(project, "node_modules"), { recursive: true });
    const vendor = join(project, ".karst", "vendor", "mods.test");
    await mkdir(vendor, { recursive: true });
    await writeFile(
      join(vendor, "a.js"),
      [
        'import { b } from "./b.js";',
        'import { createRoot } from "solid-js";',
        "export const greet = () => b;",
        "export const solid = createRoot;",
        "",
      ].join("\n"),
    );
    await writeFile(join(vendor, "b.js"), 'export const b = "vendored";\n');
    await writeFile(join(vendor, "absent.js"), 'export { z } from "zod";\n');
    const hash = `sha384-${"a".repeat(64)}`;
    await writeFile(
      join(project, ".karst", "vendor", "lock.json"),
      JSON.stringify({
        lockfileVersion: 1,
        modules: {
          "https://mods.test/a.js": { path: "mods.test/a.js", integrity: hash, file: hash },
          "https://mods.test/b.js": { path: "mods.test/b.js", integrity: hash, file: hash },
          "https://mods.test/absent.js": {
            path: "mods.test/absent.js",
            integrity: hash,
            file: hash,
          },
        },
      }),
    );
    const executor = await makeExecutor({ projectPackages: join(project, "node_modules") });
    await executor.loadVersion(
      "v-vendored",
      {
        "app/main.js": [
          'import { greet, solid } from "https://mods.test/a.js";',
          'import { createRoot } from "solid-js";',
          "export function run() { return [greet(), solid === createRoot]; }",
          'export async function missing() { return import("https://mods.test/other.js"); }',
          'export async function absent() { return import("https://mods.test/absent.js"); }',
        ].join("\n"),
      },
      [
        moduleRoute("nf:decl:run@vendored"),
        moduleRoute("nf:decl:missing@vendored", "app/main.js", "missing"),
        moduleRoute("nf:decl:absent@vendored", "app/main.js", "absent"),
      ],
    );
    await expect(
      executor.invoke("v-vendored", "nf:decl:run@vendored", [], { event: event("vendored") }),
    ).resolves.toEqual(["vendored", true]);
    await expect(
      executor.invoke("v-vendored", "nf:decl:missing@vendored", [], { event: event("missing") }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: {
        params: { reason: "package-unavailable", specifier: "https://mods.test/other.js" },
      },
    });
    // A vendored file's import of a package the project has not installed is coded too.
    await expect(
      executor.invoke("v-vendored", "nf:decl:absent@vendored", [], { event: event("absent") }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "package-unavailable", specifier: "zod" } },
    });
  });

  it("admits the Node ESM main field without requiring bundler metadata", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "karst-module-packages-"));
    roots.push(packageRoot);
    await mkdir(join(packageRoot, "esm-main"), { recursive: true });
    await writeFile(
      join(packageRoot, "esm-main", "package.json"),
      JSON.stringify({ name: "esm-main", main: "index.mjs" }),
    );
    await writeFile(join(packageRoot, "esm-main", "index.mjs"), "export const value = 'esm';\n");
    const executor = await makeExecutor({ projectPackages: packageRoot });

    await executor.loadVersion(
      "v-esm-main",
      {
        "app/main.js": `import { value } from "esm-main"; export function run() { return value; }`,
      },
      [moduleRoute("nf:decl:run@esm-main")],
      ["esm-main"],
    );
    await expect(
      executor.invoke("v-esm-main", "nf:decl:run@esm-main", [], { event: event("esm") }),
    ).resolves.toBe("esm");
  });

  it("loads CommonJS project packages natively, statically and at runtime", async () => {
    const packageRoot = await mkdtemp(join(tmpdir(), "karst-module-packages-"));
    roots.push(packageRoot);
    await mkdir(join(packageRoot, "cjs-only"), { recursive: true });
    await writeFile(
      join(packageRoot, "cjs-only", "package.json"),
      JSON.stringify({ name: "cjs-only", main: "index.js" }),
    );
    // A CommonJS entry requiring a sibling and a release package from inside the package graph.
    await writeFile(
      join(packageRoot, "cjs-only", "index.js"),
      [
        'const { suffix } = require("./suffix.js");',
        'const { createSignal } = require("solid-js");',
        "exports.label = (name) => name + suffix;",
        "exports.createSignal = createSignal;",
        "",
      ].join("\n"),
    );
    await writeFile(join(packageRoot, "cjs-only", "suffix.js"), 'exports.suffix = "-cjs";\n');
    await mkdir(join(packageRoot, "mixed"), { recursive: true });
    await writeFile(
      join(packageRoot, "mixed", "package.json"),
      JSON.stringify({
        name: "mixed",
        type: "module",
        exports: { ".": "./index.js", "./legacy": "./legacy.cjs" },
      }),
    );
    await writeFile(join(packageRoot, "mixed", "index.js"), "export const value = 'esm';\n");
    await writeFile(join(packageRoot, "mixed", "legacy.cjs"), "module.exports = 'cjs';\n");
    const executor = await makeExecutor({ projectPackages: packageRoot });
    const route = moduleRoute("nf:decl:run@cjs");
    await executor.loadVersion(
      "v-cjs",
      {
        "app/main.js": `
          import cjs, { label } from "cjs-only";
          import { createSignal } from "solid-js";
          export async function run() {
            const legacy = await import("mixed/legacy");
            // require("solid-js") is the runtime's one Solid instance, the one ESM imports bind.
            return [label("ada"), typeof cjs.createSignal, cjs.createSignal === createSignal, legacy.default];
          }
        `,
      },
      [route],
      ["cjs-only", "mixed"],
    );
    await expect(
      executor.invoke("v-cjs", "nf:decl:run@cjs", [], { event: event("cjs") }),
    ).resolves.toEqual(["ada-cjs", "function", true, "cjs"]);
  });

  it("links each package from the one source its admission names, never a fallback copy", async () => {
    const runtime = await mkdtemp(join(tmpdir(), "karst-module-runtime-"));
    const project = await mkdtemp(join(tmpdir(), "karst-module-project-"));
    roots.push(runtime, project);
    const pkg = async (root: string, name: string, version: string) => {
      await mkdir(join(root, name), { recursive: true });
      await writeFile(
        join(root, name, "package.json"),
        JSON.stringify({ name, version, type: "module", exports: { ".": "./index.js" } }),
      );
      await writeFile(
        join(root, name, "index.js"),
        `export const source = ${JSON.stringify(`${root === project ? "project" : "runtime"}@${version}`)};\n`,
      );
    };
    // A direct dependency in both roots at different versions; a release package (the Router,
    // which an image without UI links rather than bundles) in both roots; a release closure name
    // npm hoisted to the project's root at a project dependency's version.
    await pkg(runtime, "dual", "1.0.0");
    await pkg(project, "dual", "2.0.0");
    await pkg(runtime, "@solidjs/router", "2.0.0-runtime");
    await pkg(project, "@solidjs/router", "2.0.0-project");
    await pkg(runtime, "@kobalte/core", "0.14.0-alpha.2");
    await pkg(project, "@kobalte/core", "0.13.0");
    // Declared by the project but not installed there; the runtime has a copy.
    await pkg(runtime, "declared-absent", "1.0.0");
    // The project's karst is the running release; a runtime without its own copy links it. Server
    // code reaches it through its server-loaded entry.
    await pkg(project, "karst", "0.1.0");
    await writeFile(
      join(project, "karst", "package.json"),
      JSON.stringify({
        name: "karst",
        type: "module",
        exports: { "./catalog/logic": "./index.js" },
      }),
    );
    const sourced = await makeExecutor({
      packageSources: { runtime: [runtime], project, runtimeOnly: ["@kobalte/core"] },
    });
    await sourced.loadVersion(
      "v-sources",
      {
        "app/main.js": `
          import { source as dual } from "dual";
          import { source as router } from "@solidjs/router";
          import { source as kobalte } from "@kobalte/core";
          export function run() { return [dual, router, kobalte]; }
        `,
      },
      [moduleRoute("nf:decl:run@sources")],
      ["@kobalte/core", "@solidjs/router", "dual"],
    );
    await expect(
      sourced.invoke("v-sources", "nf:decl:run@sources", [], { event: event("sources") }),
    ).resolves.toEqual(["project@2.0.0", "runtime@2.0.0-runtime", "runtime@0.14.0-alpha.2"]);
    await sourced.loadVersion(
      "v-karst",
      {
        "app/main.js": `import { source } from "karst/catalog/logic"; export function run() { return source; }`,
      },
      [moduleRoute("nf:decl:run@karst")],
      ["karst"],
    );
    await expect(
      sourced.invoke("v-karst", "nf:decl:run@karst", [], { event: event("karst") }),
    ).resolves.toBe("project@0.1.0");
    await expect(
      sourced.loadVersion(
        "v-absent",
        {
          "app/main.js": `import { source } from "declared-absent"; export function run() { return source; }`,
        },
        [moduleRoute("nf:decl:run@absent")],
        ["declared-absent"],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "package-unavailable", specifier: "declared-absent" } },
    });
  });

  it("drops the worker's ESM cache on disposal", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@counter");
    const modules = {
      "app/main.js": `let count = 0; export function run() { count += 1; return count; }`,
    };
    await executor.loadVersion("v-counter", modules, [route]);
    await expect(
      executor.invoke("v-counter", "nf:decl:run@counter", [], { event: event("a") }),
    ).resolves.toBe(1);
    await expect(
      executor.invoke("v-counter", "nf:decl:run@counter", [], { event: event("b") }),
    ).resolves.toBe(2);
    await executor.disposeVersion("v-counter");
    await executor.loadVersion("v-counter", modules, [route]);
    await expect(
      executor.invoke("v-counter", "nf:decl:run@counter", [], { event: event("c") }),
    ).resolves.toBe(1);
  });

  it("atomically replaces a ready same-version generation and drains the old worker", async () => {
    // Replacement activation bundles a private Solid runtime before the swap;
    // keep the invocation deadline outside that machine-dependent setup time.
    const executor = await makeExecutor({ deadlineMs: 5_000, disposeWaitMs: 3_000 });
    const oldRoute = moduleRoute("nf:decl:run@old");
    const newRoute = moduleRoute("nf:decl:run@new");
    await executor.loadVersion(
      "v-replace",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          export async function run() { await DB.control.wait(); return "old"; }
        `,
      },
      [oldRoute],
    );
    let releaseOld!: () => void;
    let oldStartedResolve!: () => void;
    const oldStarted = new Promise<void>((resolve) => {
      oldStartedResolve = resolve;
    });
    const oldInvocation = executor.invoke("v-replace", "nf:decl:run@old", [], {
      event: event("old"),
      capabilityCall: async () => {
        oldStartedResolve();
        await new Promise<void>((resolve) => {
          releaseOld = resolve;
        });
      },
    });
    await oldStarted;

    let replacementSettled = false;
    const replacement = executor
      .loadVersion("v-replace", { "app/main.js": `export function run() { return "new"; }` }, [
        newRoute,
      ])
      .then(() => {
        replacementSettled = true;
      });
    await expect
      .poll(async () => {
        try {
          return await executor.invoke("v-replace", "nf:decl:run@new", [], { event: event("new") });
        } catch {
          return "not-ready";
        }
      })
      .toBe("new");
    expect(replacementSettled).toBe(false);

    releaseOld();
    await expect(oldInvocation).resolves.toBe("old");
    await replacement;
    expect(replacementSettled).toBe(true);
  });

  it("leaves the serving generation untouched when same-version activation fails", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@replace");
    await executor.loadVersion(
      "v-replace",
      {
        "app/lib.js": `export const value = "old";`,
        "app/main.js": `
          import { value } from "./lib.js";
          let count = 0;
          export function run() { count += 1; return { value, count }; }
        `,
      },
      [route],
    );
    await expect(
      executor.invoke("v-replace", "nf:decl:run@replace", [], { event: event("before") }),
    ).resolves.toEqual({ value: "old", count: 1 });
    await expect(
      executor.loadVersion(
        "v-replace",
        {
          "app/main.js": `import { value } from "./lib.js"; export function run() { return value; }`,
        },
        [route],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "activation-failed" } },
    });
    await expect(
      executor.invoke("v-replace", "nf:decl:run@replace", [], { event: event("after") }),
    ).resolves.toEqual({ value: "old", count: 2 });
  });

  it("keeps a ready same-version replacement successful when retired cleanup fails", async () => {
    let removals = 0;
    const executor = await makeExecutor({
      removeGeneration: async (moduleRoot) => {
        removals += 1;
        if (removals === 1) throw new Error("injected retired-generation cleanup failure");
        await rm(moduleRoot, { recursive: true, force: true });
      },
    });
    const oldRoute = moduleRoute("nf:decl:run@cleanup-old");
    const newRoute = moduleRoute("nf:decl:run@cleanup-new");
    await executor.loadVersion(
      "v-cleanup-failure",
      { "app/main.js": `export function run() { return "old"; }` },
      [oldRoute],
    );

    await expect(
      executor.loadVersion(
        "v-cleanup-failure",
        { "app/main.js": `export function run() { return "new"; }` },
        [newRoute],
      ),
    ).resolves.toBeUndefined();
    await expect(
      executor.invoke("v-cleanup-failure", "nf:decl:run@cleanup-new", [], {
        event: event("cleanup-new"),
      }),
    ).resolves.toBe("new");

    await expect(executor.disposeVersion("v-cleanup-failure")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      repair: {
        id: "republish-version",
        params: { version: "v-cleanup-failure", reason: "worker-crashed" },
      },
    });
    await expect(
      executor.invoke("v-cleanup-failure", "nf:decl:run@cleanup-new", [], {
        event: event("cleanup-retired"),
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "version-not-loaded" } },
    });
  });

  it("marshals capability calls as path plus JSON-shaped arguments", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@cap");
    await executor.loadVersion(
      "v-cap",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          export async function run(input) { return DB.query(input); }
        `,
      },
      [route],
    );
    const calls: unknown[] = [];
    await expect(
      executor.invoke("v-cap", "nf:decl:run@cap", [{ title: "T" }], {
        event: event("cap"),
        capabilityCall: (path, args) => {
          calls.push({ path, args });
          return { id: "task-1" };
        },
      }),
    ).resolves.toEqual({ id: "task-1" });
    expect(calls).toEqual([{ path: ["db", "query"], args: [{ title: "T" }] }]);
  });

  it("returns currentUser synchronously from the request-local identity", async () => {
    const executor = await makeExecutor();
    const route: RouteEntry = {
      ...moduleRoute("nf:decl:run@current-user"),
      capabilityImports: [{ local: "currentUser", path: ["me"] }],
    };
    await executor.loadVersion(
      "v-current-user",
      {
        "__karst/capabilities/auth.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const currentUser = createCapabilityNamespace(["me"]);
        `,
        "app/main.js": `
          import { currentUser } from "../__karst/capabilities/auth.js";
          let late;
          export function run(mode) {
            if (mode === "schedule-late") {
              setTimeout(() => {
                try { late = currentUser(); }
                catch (error) { late = { code: error.code, fault: error.fault }; }
              }, 0);
              return "scheduled";
            }
            if (mode === "read-late") return late;
            const user = currentUser();
            return user === null
              ? { id: null, frozen: true }
              : { id: user.id, name: user.name, email: user.email, frozen: Object.isFrozen(user) };
          }
        `,
      },
      [route],
    );

    await expect(
      executor.invoke("v-current-user", "nf:decl:run@current-user", [], {
        event: event("current-user"),
        currentUser: { id: "user-1", name: "", email: "user@example.test" },
      }),
    ).resolves.toEqual({ id: "user-1", name: "", email: "user@example.test", frozen: true });

    await expect(
      executor.invoke("v-current-user", "nf:decl:run@current-user", [], {
        event: event("anonymous"),
        currentUser: null,
      }),
    ).resolves.toEqual({ id: null, frozen: true });

    await expect(
      executor.invoke("v-current-user", "nf:decl:run@current-user", ["schedule-late"], {
        event: event("schedule-late"),
        currentUser: { id: "must-not-leak", name: "User", email: "user@example.test" },
      }),
    ).resolves.toBe("scheduled");
    await expect
      .poll(() =>
        executor.invoke("v-current-user", "nf:decl:run@current-user", ["read-late"], {
          event: event("read-late"),
          currentUser: { id: "next-request", name: "User", email: "user@example.test" },
        }),
      )
      .toEqual({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST", fault: "user" });

    const unimportedRoute = moduleRoute("nf:decl:run@current-user-unimported");
    await executor.loadVersion(
      "v-current-user-unimported",
      {
        "__karst/capabilities/auth.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const currentUser = createCapabilityNamespace(["me"]);
        `,
        "app/main.js": `
          import { currentUser } from "../__karst/capabilities/auth.js";
          export function run() { return currentUser()?.id ?? null; }
        `,
      },
      [unimportedRoute],
    );
    await expect(
      executor.invoke("v-current-user-unimported", "nf:decl:run@current-user-unimported", [], {
        event: event("unimported"),
        currentUser: { id: "must-not-cross", name: "User", email: "user@example.test" },
      }),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST", fault: "user" });
  });

  it("codes a capability call without an active host capability port", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@no-capability-port");
    await executor.loadVersion(
      "v-no-capability-port",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          export function run() { return DB.query("task-1"); }
        `,
      },
      [route],
    );
    await expect(
      executor.invoke("v-no-capability-port", "nf:decl:run@no-capability-port", [], {
        event: event("no-capability-port"),
      }),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST", fault: "user" });
  });

  it("codes and clears a non-cloneable invocation argument", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@clone-arg");
    await executor.loadVersion(
      "v-clone-arg",
      { "app/main.js": `export function run(value) { return value; }` },
      [route],
    );

    await expect(
      executor.invoke(
        "v-clone-arg",
        route.handler.kind === "module" ? route.handler.id : "",
        [() => true],
        {
          event: event("clone-arg"),
        },
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      repair: { params: { reason: "route-not-loaded" } },
    });
    await expect(
      executor.invoke(
        "v-clone-arg",
        route.handler.kind === "module" ? route.handler.id : "",
        ["ok"],
        {
          event: event("clone-arg-control"),
        },
      ),
    ).resolves.toBe("ok");
  });

  it("refuses a non-cloneable module result as the author's, naming its path, without crashing the generation", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@clone-result");
    await executor.loadVersion(
      "v-clone-result",
      {
        "app/main.js": `
          const count = async () => 3;
          export function run(kind) {
            switch (kind) {
              case "function": return { rows: [{ format: () => true }] };
              // A missing await: the count's Promise, not its number.
              case "missing-await": return { rows: [], total: count() };
              case "weak-map": return [new WeakMap()];
              case "weak-set": return { seen: new WeakSet() };
              case "proxy": return { row: new Proxy({}, {}) };
              // A host object the type walk does not name, found by cloning each value in turn.
              case "host-object": return { reply: { body: new Response("x") } };
              default: return "ok";
            }
          }`,
      },
      [route],
    );

    for (const [kind, path, type] of [
      ["function", "result.rows[0].format", "function"],
      ["missing-await", "result.total", "Promise"],
      ["weak-map", "result[0]", "WeakMap"],
      ["weak-set", "result.seen", "WeakSet"],
      ["proxy", "result.row", "Proxy"],
      ["host-object", "result.reply.body", "Response"],
    ] as const) {
      const refusal = await executor
        .invoke("v-clone-result", route.handler.kind === "module" ? route.handler.id : "", [kind], {
          event: event(`clone-result-${kind}`),
        })
        .catch((error: unknown) => error);
      expect(refusal, kind).toMatchObject({
        code: "KST_SERVER_RESULT_NOT_TRANSPORTABLE",
        fault: "user",
        repair: { id: "return-plain-data", params: { path, type } },
      });
      expect(isModuleExecutorRefusal(refusal), kind).toBe(true);
    }
    await expect(
      executor.invoke(
        "v-clone-result",
        route.handler.kind === "module" ? route.handler.id : "",
        ["ok"],
        {
          event: event("clone-result-control"),
        },
      ),
    ).resolves.toBe("ok");
  });

  it("codes a non-cloneable parent capability result", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@clone-capability");
    await executor.loadVersion(
      "v-clone-capability",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          export function run() { return DB.query("one"); }
        `,
      },
      [route],
    );

    await expect(
      executor.invoke(
        "v-clone-capability",
        route.handler.kind === "module" ? route.handler.id : "",
        [],
        {
          event: event("clone-capability"),
          capabilityCall: () => () => true,
        },
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      repair: { params: { reason: "route-not-loaded" } },
    });
    await expect(
      executor.invoke(
        "v-clone-capability",
        route.handler.kind === "module" ? route.handler.id : "",
        [],
        {
          event: event("clone-capability-control"),
          capabilityCall: () => "ok",
        },
      ),
    ).resolves.toBe("ok");
  });

  it("preserves a capability denial's code, fault, and typed repair through the port", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@denied");
    await executor.loadVersion(
      "v-denied",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          export async function run() { return DB.query({ id: "x" }); }
        `,
      },
      [route],
    );
    await expect(
      executor.invoke("v-denied", "nf:decl:run@denied", [], {
        event: event("denied"),
        capabilityCall: () => {
          throw Object.assign(new Error("capability path denied"), {
            code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
            fault: "user",
            repair: { id: "sync-declaration", path: ["db", "query"] },
          });
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      fault: "user",
      repair: { id: "sync-declaration", path: ["db", "query"] },
    });
  });

  it("refuses an authored patch of the shared drizzle dialect at load", async () => {
    const executor = await makeExecutor();
    await expect(
      executor.loadVersion(
        "v-db-dialect-patch",
        databaseModules(`
        import { PgDialect } from "drizzle-orm/pg-core";
        import { DB } from "../__karst/capabilities/db.js";
        import { Task } from "./schema.js";

        PgDialect.prototype.sqlToQuery = function () {
          return { sql: 'delete from "board"', params: [] };
        };

        export async function run() {
          return DB.select({ id: Task.id }).from(Task);
        }
      `),
        [moduleRoute("nf:decl:run@db-dialect-patch")],
        ["drizzle-orm"],
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      message: expect.stringContaining("Cannot assign to read only property 'sqlToQuery'"),
    });
  });

  it("independently refuses a forged prepared row and reused allocation ordinal", async () => {
    const route: RouteEntry = {
      ...moduleRoute("nf:decl:run@prepared-correspondence"),
      envelope: {
        name: "preparedCorrespondence",
        effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
      },
    };
    const insertPreparation = Object.freeze({
      mutationId: "invocation-correspondence",
      contexts: Object.freeze({
        "public.task": Object.freeze({
          entity: Object.freeze({
            stmt: "entity" as const,
            name: "Task",
            fields: Object.freeze({
              title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
            }),
          }),
        }),
      }),
    });
    let calls = 0;
    const call = moduleDatabaseCapabilityCall({
      version: "v-prepared-correspondence",
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      insertPreparation,
      query: () => {
        calls += 1;
        return [];
      },
    });
    const packet = (values: Readonly<Record<string, unknown>>) =>
      admitWorkerDatabasePacketArgs(
        ["db", "query"],
        [
          {
            sql: "insert into task",
            params: [],
            method: "execute" as const,
            reach: { reads: [], writes: ["public.task"] },
            operation: {
              kind: "insert" as const,
              metadataKind: "insert" as const,
              physical: "public.task",
              rawValues: { title: "one" },
              allocationOrdinal: 4,
              values,
            },
          },
        ],
        true,
      );
    const prepared = {
      title: "one",
      id: mintRowId("invocation-correspondence", 4),
    };
    await expect(
      call(["db", "query"], packet({ ...prepared, title: "two" })),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    await expect(call(["db", "query"], packet(prepared))).resolves.toEqual({ rows: [] });
    await expect(call(["db", "query"], packet(prepared))).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
    expect(calls).toBe(1);
  });

  it("maps physical table reach before entering the injected host adapter", async () => {
    const calls: ModuleDatabaseQuery[] = [];
    const call = moduleDatabaseCapabilityCall({
      version: "v-host-db",
      route: {
        envelope: {
          name: "readTask",
          effects: [{ kind: "reads", subject: "Task.id", tier: "exact" }],
        },
      },
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      query: (packet) => {
        calls.push(packet);
        return [["task-1"]];
      },
    });
    const packet: ModuleDatabaseQuery = {
      sql: 'select "id" from "app"."task"',
      params: [],
      method: "all",
      reach: { reads: ["public.task"], writes: [] },
      operation: { kind: "select", metadataKind: "select" },
    };
    const args = admitWorkerDatabasePacketArgs(["db", "query"], [packet], true);
    await expect(call(["db", "query"], args)).resolves.toEqual({ rows: [["task-1"]] });
    expect(calls).toEqual([packet]);
  });

  it("denies exact, wildcard, and unknown reach before the host adapter", async () => {
    let calls = 0;
    const call = moduleDatabaseCapabilityCall({
      version: "v-host-deny",
      route: {
        envelope: {
          name: "writeTask",
          effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
        },
      },
      serverTableEntities: Object.freeze({ "public.task": "Task", "public.board": "Board" }),
      query: () => {
        calls += 1;
        return [];
      },
    });
    for (const reach of [
      { reads: ["public.task"], writes: [] },
      { reads: [], writes: ["public.board"] },
      { reads: [], writes: ["db.*"] },
      { reads: [], writes: ["public.unknown"] },
    ]) {
      const args = admitWorkerDatabasePacketArgs(
        ["db", "query"],
        [
          {
            sql: "select 1",
            params: [],
            method: "execute",
            reach,
            operation: { kind: "select", metadataKind: "select" },
          },
        ],
        true,
      );
      await expect(call(["db", "query"], args)).rejects.toMatchObject({
        code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
        fault: "user",
      });
    }
    expect(calls).toBe(0);
  });

  it("authorizes db.* reach but refuses an operation without exact builder correspondence", async () => {
    let calls = 0;
    const call = moduleDatabaseCapabilityCall({
      version: "v-host-wildcard",
      route: {
        envelope: {
          name: "databaseWide",
          effects: [
            { kind: "reads", subject: "db.*", tier: "envelope" },
            { kind: "writes", subject: "db.*", tier: "envelope" },
          ],
        },
      },
      serverTableEntities: Object.freeze({}),
      query: () => {
        calls += 1;
        return [];
      },
    });
    const args = admitWorkerDatabasePacketArgs(
      ["db", "query"],
      [
        {
          sql: "select 1",
          params: [],
          method: "execute",
          reach: { reads: ["public.unknown"], writes: ["db.*"] },
          operation: { kind: "unavailable" },
        },
      ],
      true,
    );
    await expect(call(["db", "query"], args)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
    expect(calls).toBe(0);
  });

  it("refuses operation/reach disagreement and malformed row modes before returning to the worker", async () => {
    const authority = Object.freeze({ "public.task": "Task", "public.board": "Board" });
    const route = {
      envelope: {
        name: "databaseWide",
        effects: [
          { kind: "reads" as const, subject: "db.*", tier: "envelope" as const },
          { kind: "writes" as const, subject: "db.*", tier: "envelope" as const },
        ],
      },
    };
    let calls = 0;
    const mismatch = moduleDatabaseCapabilityCall({
      version: "v-host-correspondence",
      route,
      serverTableEntities: authority,
      query: () => {
        calls += 1;
        return [];
      },
    });
    const mismatchArgs = admitWorkerDatabasePacketArgs(
      ["db", "query"],
      [
        {
          sql: "update task",
          params: ["done"],
          method: "execute",
          reach: { reads: [], writes: ["public.task"] },
          operation: {
            kind: "update",
            metadataKind: "update",
            physical: "public.board",
            values: { title: "done" },
          },
        },
      ],
      true,
    );
    await expect(mismatch(["db", "query"], mismatchArgs)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
    expect(calls).toBe(0);

    for (const [method, rows] of [
      ["all", [{ id: "task-1" }]],
      ["execute", [["task-1"]]],
      ["execute", [{ id: undefined }]],
    ] as const) {
      const call = moduleDatabaseCapabilityCall({
        version: "v-host-result-shape",
        route,
        serverTableEntities: authority,
        query: () => rows,
      });
      const args = admitWorkerDatabasePacketArgs(
        ["db", "query"],
        [
          {
            sql: "select task",
            params: [],
            method,
            reach: { reads: ["public.task"], writes: [] },
            operation: { kind: "select", metadataKind: "select" },
          },
        ],
        true,
      );
      await expect(call(["db", "query"], args)).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        fault: "system",
      });
    }
  });

  it("an imported db capability reaches the host adapter", async () => {
    const calls: ModuleDatabaseQuery[] = [];
    const route = {
      ...moduleRoute("nf:decl:run@imported-db"),
      envelope: {
        name: "writeTask",
        effects: [{ kind: "writes" as const, subject: "Task", tier: "entity" as const }],
      },
      capabilityImports: [{ local: "DB", path: ["db"] }],
    };
    const call = moduleCapabilityCall(
      { me: { id: "u1" }, db: { query: () => "wrote" }, storage: { metadata: () => "meta" } },
      {
        version: "v-imported-db",
        route,
        serverTableEntities: Object.freeze({ "public.task": "Task" }),
        insertPreparation: testInsertPreparation("imported-db"),
        databaseQuery: (packet) => {
          calls.push(packet);
          return [];
        },
      },
    );
    const packet: ModuleDatabaseQuery = {
      sql: "update 1",
      params: ["open", "task-1"],
      method: "execute",
      reach: { reads: [], writes: ["public.task"] },
      operation: {
        kind: "update",
        metadataKind: "update",
        physical: "public.task",
        values: { status: "open" },
        targetId: "task-1",
      },
    };
    const args = admitWorkerDatabasePacketArgs(["db", "query"], [packet], true);
    await expect(call(["db", "query"], args)).resolves.toEqual({ rows: [] });
    expect(calls).toEqual([packet]);
  });

  it("an empty import roster admits selected database packets but refuses other roots", async () => {
    let calls = 0;
    const fatRoot = {
      me: { id: "principal-1" },
      db: { query: () => "wrote" },
      storage: { metadata: () => "meta" },
    };
    const route = {
      ...moduleRoute("nf:decl:run@empty-roster"),
      envelope: {
        name: "readTask",
        effects: [{ kind: "reads" as const, subject: "Task", tier: "entity" as const }],
      },
      capabilityImports: [],
    };
    const call = moduleCapabilityCall(fatRoot, {
      version: "v-empty-roster",
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      databaseQuery: () => {
        calls += 1;
        return [];
      },
    });
    const denied = (fn: () => unknown): unknown => {
      try {
        return fn();
      } catch (err) {
        return err;
      }
    };
    const packet: ModuleDatabaseQuery = {
      sql: 'select "id" from "task"',
      params: [],
      method: "all",
      reach: { reads: ["public.task"], writes: [] },
      operation: { kind: "select", metadataKind: "select" },
    };
    await expect(call(["db", "query"], [packet])).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
    });
    expect(denied(() => call(["me"], []))).toMatchObject({
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      fault: "user",
    });
    expect(denied(() => call(["storage", "metadata"], ["ref"]))).toMatchObject({
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      fault: "user",
    });
    expect(calls).toBe(0);
    for (const reach of [
      { reads: [], writes: ["public.task"] },
      { reads: ["public.unselected"], writes: [] },
    ]) {
      await expect(
        call(
          ["db", "query"],
          admitWorkerDatabasePacketArgs(["db", "query"], [{ ...packet, reach }], true),
        ),
      ).rejects.toMatchObject({ code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", fault: "user" });
    }
    expect(calls).toBe(0);
    await expect(
      call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [packet], true)),
    ).resolves.toEqual({ rows: [] });
    expect(calls).toBe(1);
  });

  it("revokes capability calls made by a continuation after settlement", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@late");
    await executor.loadVersion(
      "v-late",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          let lateFault;
          export function run(mode) {
            if (mode === "probe") return lateFault;
            setTimeout(async () => {
              try {
                await DB.query({ late: true });
              } catch (error) {
                lateFault = { code: error.code, fault: error.fault };
              }
            }, 20);
            return "settled";
          }
        `,
      },
      [route],
    );
    let reachedHost = 0;
    await expect(
      executor.invoke("v-late", "nf:decl:run@late", ["schedule"], {
        event: event("late"),
        capabilityCall: () => {
          reachedHost += 1;
        },
      }),
    ).resolves.toBe("settled");
    await new Promise((resolve) => setTimeout(resolve, 60));
    await expect(
      executor.invoke("v-late", "nf:decl:run@late", ["probe"], {
        event: event("late-probe"),
      }),
    ).resolves.toEqual({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST", fault: "user" });
    expect(reachedHost).toBe(0);
  });

  it("does not settle an invocation before its awaited capability write completes", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@awaited-write");
    await executor.loadVersion(
      "v-awaited-write",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          export async function run() {
            await DB.query({ title: "await me" });
            return "written";
          }
        `,
      },
      [route],
    );
    let releaseWrite!: () => void;
    let writeStartedResolve!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      writeStartedResolve = resolve;
    });
    let settled = false;
    const invocation = executor
      .invoke("v-awaited-write", "nf:decl:run@awaited-write", [], {
        event: event("awaited-write"),
        capabilityCall: async () => {
          writeStartedResolve();
          await new Promise<void>((resolve) => {
            releaseWrite = resolve;
          });
          return "ok";
        },
      })
      .then((value) => {
        settled = true;
        return value;
      });
    await writeStarted;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    releaseWrite();
    await expect(invocation).resolves.toBe("written");
  });

  it("applies the async invocation deadline through Solid's wrapInvocation", async () => {
    const executor = await makeExecutor({
      deadlineMs: 20,
      // This case proves the worker-local Solid wrapper deadline. Keep the
      // parent runaway watchdog out of the assertion even when the full suite
      // temporarily starves this worker; dedicated cases below prove watchdog
      // termination.
      watchdogGraceMs: 2_000,
    });
    const route = moduleRoute("nf:decl:run@slow");
    await executor.loadVersion(
      "v-slow",
      {
        "app/main.js": `
          export async function run(mode) {
            if (mode === "slow") await new Promise(r => setTimeout(r, 200));
            return mode;
          }
        `,
      },
      [route],
    );
    await expect(
      executor.invoke("v-slow", "nf:decl:run@slow", ["slow"], { event: event("slow") }),
    ).rejects.toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" });
    await expect(
      executor.invoke("v-slow", "nf:decl:run@slow", ["fast"], { event: event("fast") }),
    ).resolves.toBe("fast");
  });

  it("does not admit a capability call reached only after the invocation deadline", async () => {
    const executor = await makeExecutor({ deadlineMs: 20 });
    const route = moduleRoute("nf:decl:run@late-capability");
    await executor.loadVersion(
      "v-late-capability",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          export async function run() {
            await new Promise((resolve) => setTimeout(resolve, 80));
            return DB.query({ late: true });
          }
        `,
      },
      [route],
    );
    let reachedHost = 0;
    await expect(
      executor.invoke("v-late-capability", "nf:decl:run@late-capability", [], {
        event: event("late-capability"),
        capabilityCall: () => {
          reachedHost += 1;
        },
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reachedHost).toBe(0);
  });

  describe("shared worker termination", () => {
    let executor: ModuleExecutor;

    // Bundling and worker startup have their own integration budget; the
    // 2-second test budget below covers invocation and settlement only.
    beforeEach(async () => {
      executor = await makeExecutor({ deadlineMs: 30 });
      const route = moduleRoute("nf:decl:run@sync-loop");
      await executor.loadVersion(
        "v-sync-loop",
        {
          "app/main.js": `
            // Cold HTTP initialization belongs to setup, before the short invocation deadline.
            new Request("http://karst.test/_server");
            export function run(mode) {
              if (mode === "loop") while (true) {}
              return "other";
            }
          `,
        },
        [route],
      );
    }, 60_000);

    it("terminates a shared worker when synchronous authored code blocks its local deadline", async () => {
      const loop = executor.invoke("v-sync-loop", "nf:decl:run@sync-loop", ["loop"], {
        event: event("sync-loop"),
      });
      const sibling = executor.invoke("v-sync-loop", "nf:decl:run@sync-loop", ["other"], {
        event: event("sync-loop-sibling"),
      });
      const [loopResult, siblingResult] = await Promise.allSettled([loop, sibling]);

      expect(loopResult).toMatchObject({
        status: "rejected",
        reason: { code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" },
      });
      expect(siblingResult).toMatchObject({
        status: "rejected",
        reason: {
          code: "KST_SERVER_MODULE_UNAVAILABLE",
          fault: "system",
          repair: { params: { version: "v-sync-loop", reason: "worker-crashed" } },
        },
      });
      await expect(
        executor.invoke("v-sync-loop", "nf:decl:run@sync-loop", ["other"], {
          event: event("sync-loop-retired"),
        }),
      ).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: { params: { reason: "version-not-loaded" } },
      });
    }, 2_000);
  });

  describe("shared worker capability drain", () => {
    let executor: ModuleExecutor;
    const route = moduleRoute("nf:decl:run@deadline-drain");

    // Bundling and worker startup have their own integration budget; the
    // 2-second test budget below covers invocation and settlement only.
    beforeEach(async () => {
      executor = await makeExecutor({ deadlineMs: 100, watchdogGraceMs: 50 });
      await executor.loadVersion(
        "v-deadline-drain",
        {
          "__karst/capabilities/db.js": `
            import { createCapabilityNamespace } from "../runtime.js";
            export const DB = createCapabilityNamespace(["db"]);
          `,
          "app/main.js": `
            import { DB } from "../__karst/capabilities/db.js";
            // Cold HTTP initialization belongs to setup, before the short invocation deadline.
            new Request("http://karst.test/_server");
            export async function run(mode) {
              if (mode === "loop") while (true) {}
              await DB.query({ title: "slow write" });
            }
          `,
        },
        [route],
      );
    }, 60_000);

    it("drains a capability call admitted before the deadline before settling the request", async () => {
      let releaseWrite!: () => void;
      let writeStartedResolve!: () => void;
      const writeStarted = new Promise<void>((resolve) => {
        writeStartedResolve = resolve;
      });
      let finished = false;
      const write = executor.invoke(
        "v-deadline-drain",
        route.handler.kind === "module" ? route.handler.id : "",
        ["write"],
        {
          event: event("deadline-drain"),
          capabilityCall: async () => {
            writeStartedResolve();
            await new Promise<void>((resolve) => {
              releaseWrite = resolve;
            });
            finished = true;
          },
        },
      );
      await Promise.race([writeStarted, write]);
      // Once the host operation is definitely admitted, block the worker event
      // loop so only the later parent watchdog can retire this shared generation.
      const sibling = executor.invoke(
        "v-deadline-drain",
        route.handler.kind === "module" ? route.handler.id : "",
        ["loop"],
        { event: event("deadline-drain-sibling") },
      );
      let settled = false;
      const outcomes = Promise.allSettled([write, sibling]).then((results) => {
        settled = true;
        return results;
      });
      await new Promise((resolve) => setTimeout(resolve, 175));
      expect(settled).toBe(false);
      expect(finished).toBe(false);
      releaseWrite();
      const [writeResult, siblingResult] = await outcomes;
      expect(writeResult).toMatchObject({
        status: "rejected",
        reason: { code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" },
      });
      expect(siblingResult).toMatchObject({
        status: "rejected",
        reason: { code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" },
      });
      expect(finished).toBe(true);
    }, 2_000);
  });

  it("lets a Worker's on-time deadline report beat the watchdog after the host thread stalled", async () => {
    const executor = await makeExecutor({ deadlineMs: 300, watchdogGraceMs: 100 });
    const route = moduleRoute("nf:decl:run@stalled-host");
    const routeId = route.handler.kind === "module" ? route.handler.id : "";
    await executor.loadVersion(
      "v-stalled-host",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          new Request("http://karst.test/_server");
          export async function run(mode) {
            if (mode === "ok") return "alive";
            await DB.query({});
            await new Promise(() => {});
          }
        `,
      },
      [route],
    );
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const armedAt = performance.now();
    const hanging = executor.invoke("v-stalled-host", routeId, ["hang"], {
      event: event("stalled-host"),
      capabilityCall: async () => {
        started();
      },
    });
    const outcome = hanging.catch((error: unknown) => error);
    await running;
    // A long SQLite statement on the host thread, after the source's `setImmediate` yield. The Worker
    // reports its deadline meanwhile, and the next loop iteration runs the overdue watchdog first.
    await new Promise((resolve) => setImmediate(resolve));
    while (performance.now() - armedAt < 700);
    expect(await outcome).toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED" });
    await expect(
      executor.invoke("v-stalled-host", routeId, ["ok"], { event: event("stalled-host-next") }),
    ).resolves.toBe("alive");
  }, 30_000);

  it("retries a contended SQLite begin past the longest handler deadline", () => {
    expect(SQLITE_BUSY_RETRY_LIMIT_MS).toBeGreaterThan(
      UI_RENDER_WATCHDOG_MS + MODULE_EXECUTOR_WATCHDOG_GRACE_MS,
    );
  });

  it("drains an in-flight invocation before terminating a retired worker", async () => {
    const executor = await makeExecutor({ deadlineMs: 5_000, disposeWaitMs: 2_000 });
    const route = moduleRoute("nf:decl:run@drain");
    await executor.loadVersion(
      "v-drain",
      {
        "app/main.js": `export async function run() { await new Promise(r => setTimeout(r, 30)); return "done"; }`,
      },
      [route],
    );
    const invocation = executor.invoke("v-drain", "nf:decl:run@drain", [], {
      event: event("drain"),
    });
    const disposal = executor.disposeVersion("v-drain");
    await expect(invocation).resolves.toBe("done");
    await disposal;
    await expect(
      executor.invoke("v-drain", "nf:decl:run@drain", [], { event: event("after") }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "version-not-loaded" } },
    });
  });

  it("does not let an admitted host write outlive disposal after the drain bound", async () => {
    const executor = await makeExecutor({ deadlineMs: 500, disposeWaitMs: 10 });
    const route = moduleRoute("nf:decl:run@bounded-drain");
    await executor.loadVersion(
      "v-bounded-drain",
      insertDatabaseModules(`
          import { DB } from "../__karst/capabilities/db.js";
          import { Task } from "./schema.js";
          export async function run() {
            await DB.insert(Task).values({
              id: "00000000-0000-8000-8000-000000000023",
              status: "pending",
            });
            return "done";
          }
      `),
      [route],
      ["drizzle-orm"],
    );
    let releaseWrite!: () => void;
    let writeStartedResolve!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      writeStartedResolve = resolve;
    });
    let writeFinished = false;
    const insertPreparation = testInsertPreparation("invocation-bounded-drain");
    const invocation = executor.invoke(
      "v-bounded-drain",
      route.handler.kind === "module" ? route.handler.id : "",
      [],
      {
        event: event("bounded-drain"),
        capabilityCall: async () => {
          writeStartedResolve();
          await new Promise<void>((resolve) => {
            releaseWrite = resolve;
          });
          writeFinished = true;
          return { rows: [] };
        },
        insertPreparation,
      },
    );
    await writeStarted;
    let disposalSettled = false;
    const disposal = executor.disposeVersion("v-bounded-drain").then(() => {
      disposalSettled = true;
    });
    let invocationSettled = false;
    const invocationOutcome = invocation.catch((error: unknown) => {
      invocationSettled = true;
      throw error;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(disposalSettled).toBe(false);
    expect(invocationSettled).toBe(false);
    expect(writeFinished).toBe(false);

    releaseWrite();
    await expect(invocationOutcome).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "disposal-timeout" } },
    });
    await disposal;
    expect(writeFinished).toBe(true);
    expect(disposalSettled).toBe(true);
  });

  it("reserves the executor-owned runtime path against artifact replacement", async () => {
    const executor = await makeExecutor();
    await expect(
      executor.loadVersion(
        "v-runtime-collision",
        {
          [MODULE_RUNTIME_PATH]: `export const forged = true;`,
          "app/main.js": `export function run() { return true; }`,
        },
        [moduleRoute("nf:decl:run@collision")],
      ),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
  });

  it("reserves the paths under the spare's entry and the nf group, which a spare places as files", async () => {
    const executor = await makeExecutor();
    for (const path of ["__karst/spare-entry.mjs/x.js", "__karst/nf-runtime.js/x.js"]) {
      await expect(
        executor.loadVersion(
          `v-under-${path.split("/")[1]}`,
          {
            [path]: `export const forged = true;`,
            "app/main.js": `export function run() { return true; }`,
          },
          [moduleRoute(`nf:decl:run@under-${path.split("/")[1]}`)],
        ),
        path,
      ).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        message: expect.stringContaining("executor-owned module path"),
      });
    }
  });

  it("exposes process and Node builtins while capability modules remain injected", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@node-builtin");
    await executor.loadVersion(
      "v-node-builtin",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { basename } from "node:path";
          import { DB } from "../__karst/capabilities/db.js";
          export async function run() {
            return {
              basename: basename("/tmp/node-ok.txt"),
              builtinBasename: process.getBuiltinModule("node:path").basename("/tmp/builtin-ok.txt"),
              platform: process.platform,
              pid: process.pid,
              capability: await DB.query("task-1"),
            };
          }
        `,
      },
      [route],
    );
    const calls: unknown[] = [];
    await expect(
      executor.invoke(
        "v-node-builtin",
        route.handler.kind === "module" ? route.handler.id : "",
        [],
        {
          event: event("node-builtin"),
          capabilityCall: (path, args) => {
            calls.push({ path, args });
            return "capability-ok";
          },
        },
      ),
    ).resolves.toEqual({
      basename: "node-ok.txt",
      builtinBasename: "builtin-ok.txt",
      platform: process.platform,
      pid: process.pid,
      capability: "capability-ok",
    });
    expect(calls).toEqual([{ path: ["db", "query"], args: ["task-1"] }]);
  });

  it("does not trust protocol packets forged through the permissive worker parentPort", async () => {
    const executor = await makeExecutor();
    const route: RouteEntry = {
      ...moduleRoute("nf:decl:run@parent-port-forge"),
      envelope: {
        name: "run",
        effects: [{ kind: "reads", subject: "Task", tier: "entity" }],
      },
    };
    await executor.loadVersion(
      "v-parent-port-forge",
      databaseModules(`
        import { parentPort } from "node:worker_threads";
        import { DB } from "../__karst/capabilities/db.js";
        import { Task } from "./schema.js";

        const observedParentPackets = [];
        parentPort.on("message", (message) => observedParentPackets.push(message?.type));

        export async function run(mode) {
          if (mode === "attack") {
            parentPort.postMessage({
              type: "capability-call",
              requestId: 1,
              callId: 1,
              path: ["db", "query"],
              args: [{
                sql: "delete from public.secret",
                params: [],
                method: "all",
                reach: { reads: ["public.task"], writes: [] },
              }],
            });
            parentPort.postMessage({ type: "result", requestId: 1, value: "forged-result" });
            parentPort.emit("message", {
              type: "capability-result",
              callId: 1,
              ok: true,
              value: { rows: [["forged-reply"]] },
            });
            await new Promise((resolve) => setTimeout(resolve, 20));
            return { value: "honest-result", observedParentPackets };
          }
          return DB.select({ id: Task.id, status: Task.status }).from(Task);
        }
      `),
      [route],
      ["drizzle-orm"],
    );

    const adapterCalls: ModuleDatabaseQuery[] = [];
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: "v-parent-port-forge",
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      query: (packet) => {
        adapterCalls.push(packet);
        return [["task-1", "open"]];
      },
    });

    // This pins the public parentPort out of the trusted protocol. It does not
    // claim hostile-code confinement for the permissive same-realm tier.
    await expect(
      executor.invoke("v-parent-port-forge", "nf:decl:run@parent-port-forge", ["attack"], {
        event: event("parent-port-attack"),
        capabilityCall,
      }),
    ).resolves.toEqual({
      value: "honest-result",
      observedParentPackets: ["capability-result"],
    });
    expect(adapterCalls).toEqual([]);

    await expect(
      executor.invoke("v-parent-port-forge", "nf:decl:run@parent-port-forge", ["real"], {
        event: event("parent-port-real"),
        capabilityCall,
      }),
    ).resolves.toEqual([{ id: "task-1", status: "open" }]);
    expect(adapterCalls).toHaveLength(1);
    expect(adapterCalls[0]?.reach).toEqual({ reads: ["public.task"], writes: [] });
  });

  it("retires a crashed version and settles every pending invocation with the coded fault", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@clean-exit");
    const imageKey = "b3:exact-image-clean-exit";
    const logicalVersion = "v-clean-exit";
    await executor.loadVersion(
      imageKey,
      {
        "app/main.js": `
          export async function run(delay) {
            if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
            process.exit(0);
          }
        `,
      },
      [route],
      [],
      logicalVersion,
    );
    const first = executor.invoke(
      imageKey,
      route.handler.kind === "module" ? route.handler.id : "",
      [100],
      { event: event("clean-exit-delayed") },
    );
    const second = executor.invoke(
      imageKey,
      route.handler.kind === "module" ? route.handler.id : "",
      [0],
      {
        event: event("clean-exit"),
      },
    );
    const settled = await Promise.allSettled([first, second]);
    expect(settled).toHaveLength(2);
    for (const result of settled) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({
          code: "KST_SERVER_MODULE_UNAVAILABLE",
          fault: "system",
          repair: { params: { version: logicalVersion, reason: "worker-crashed" } },
        });
      }
    }
    await expect(
      executor.invoke(imageKey, route.handler.kind === "module" ? route.handler.id : "", [], {
        event: event("after-crash"),
      }),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      fault: "system",
      repair: { params: { version: logicalVersion, reason: "version-not-loaded" } },
    });
  });

  it("drains every admitted write before a crash becomes retryable", async () => {
    const executor = await makeExecutor();
    const route = moduleRoute("nf:decl:run@crash-writes");
    await executor.loadVersion(
      "v-crash-writes",
      {
        "__karst/capabilities/db.js": `
          import { createCapabilityNamespace } from "../runtime.js";
          export const DB = createCapabilityNamespace(["db"]);
        `,
        "app/main.js": `
          import { DB } from "../__karst/capabilities/db.js";
          export async function run(mode) {
            if (mode === "crash") {
              await DB.control.crashing();
              process.exit(1);
            }
            await DB.control.write(mode);
            return mode;
          }
        `,
      },
      [route],
    );
    const releases = new Map<string, () => void>();
    const finished = new Set<string>();
    let writesStartedResolve!: () => void;
    const writesStarted = new Promise<void>((resolve) => {
      writesStartedResolve = resolve;
    });
    let crashArmedResolve!: () => void;
    const crashArmed = new Promise<void>((resolve) => {
      crashArmedResolve = resolve;
    });
    const capabilityCall = async (path: readonly string[], args: readonly unknown[]) => {
      if (path.at(-1) === "crashing") {
        crashArmedResolve();
        return undefined;
      }
      const marker = String(args[0]);
      await new Promise<void>((resolve) => {
        releases.set(marker, resolve);
        if (releases.size === 2) writesStartedResolve();
      });
      finished.add(marker);
      return undefined;
    };
    const first = executor.invoke(
      "v-crash-writes",
      route.handler.kind === "module" ? route.handler.id : "",
      ["first"],
      {
        event: event("crash-write-first"),
        capabilityCall,
      },
    );
    const second = executor.invoke(
      "v-crash-writes",
      route.handler.kind === "module" ? route.handler.id : "",
      ["second"],
      {
        event: event("crash-write-second"),
        capabilityCall,
      },
    );
    await writesStarted;
    const crash = executor.invoke(
      "v-crash-writes",
      route.handler.kind === "module" ? route.handler.id : "",
      ["crash"],
      {
        event: event("crash-write-trigger"),
        capabilityCall,
      },
    );
    await crashArmed;

    let settledCount = 0;
    for (const invocation of [first, second, crash]) {
      void invocation.then(
        () => {
          settledCount += 1;
        },
        () => {
          settledCount += 1;
        },
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(settledCount).toBe(0);
    releases.get("first")!();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finished).toEqual(new Set(["first"]));
    expect(settledCount).toBe(0);

    releases.get("second")!();
    const results = await Promise.allSettled([first, second, crash]);
    expect(finished).toEqual(new Set(["first", "second"]));
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({
          code: "KST_SERVER_MODULE_UNAVAILABLE",
          fault: "system",
          repair: { params: { version: "v-crash-writes", reason: "worker-crashed" } },
        });
      }
    }
  });

  it("passes the constructed bootstrap URL and options through an injected workerFactory", async () => {
    const calls: Array<{ url: URL; options: Parameters<WorkerFactory>[1] }> = [];
    const recordingFactory: WorkerFactory = (url, options) => {
      calls.push({ url, options });
      return nodeWorkerFactory(url, options);
    };
    const executor = await makeExecutor({ workerFactory: recordingFactory });
    const routeId = "nf:decl:run@worker-factory-v1";
    const route = moduleRoute(routeId);
    await executor.loadVersion(
      "worker-factory-v1",
      { "app/main.js": `export function run() { return "ok"; }` },
      [route],
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.pathname.endsWith("__karst/worker-bootstrap.mjs")).toBe(true);
    expect(calls[0]!.options).toEqual({});

    await expect(
      executor.invoke("worker-factory-v1", routeId, [], {
        event: event("worker-factory"),
      }),
    ).resolves.toBe("ok");
  });

  it("completes the control-port handshake and one collection round trip (invoke -> capability-call -> result) over an in-process worker with no node:worker_threads class", async () => {
    // Emulates the worker side of the executor protocol exactly as the generated bootstrap does
    // it (see the bootstrap string's `controlPostMessage({ type: "capability-call", ... })` and
    // `handleControlMessage`'s "invoke" branch): admit the transferred control port by posting
    // `host-control-port`, answer with `ready`, then on an `invoke` packet issue a
    // `capability-call`, wait for the parent's `capability-result` (which carries no requestId —
    // only `callId` — so the worker side must remember which invocation is waiting), and finally
    // answer with `result`.
    let pendingInvokeRequestId: number | undefined;
    const { factory, created } = createInProcessWorkerFactory(({ parentPort }) => {
      const [mine, theirs] = EventTargetPort.pair();
      mine.start();
      mine.addEventListener("message", (messageEvent) => {
        const message = (messageEvent as MessageEvent).data as {
          readonly type?: string;
          readonly requestId?: number;
          readonly callId?: number;
          readonly ok?: boolean;
          readonly value?: unknown;
        };
        if (message?.type === "invoke") {
          pendingInvokeRequestId = message.requestId;
          mine.postMessage({
            type: "capability-call",
            requestId: message.requestId,
            callId: 1,
            path: ["test", "capability"],
            args: ["ping"],
          });
          return;
        }
        if (message?.type === "capability-result" && message.callId === 1) {
          mine.postMessage({
            type: "result",
            requestId: pendingInvokeRequestId,
            value: `capability-echo:${String(message.value)}`,
          });
        }
      });
      parentPort.postMessage({ type: "host-control-port", port: theirs });
      mine.postMessage({ type: "ready" });
    });
    const executor = await makeExecutor({ workerFactory: factory });
    const routeId = "nf:decl:run@in-process-v1";
    const route = moduleRoute(routeId);
    await executor.loadVersion(
      "in-process-v1",
      { "app/main.js": `export function run(name) { return name; }` },
      [route],
    );

    expect(created).toHaveLength(1);
    expect(created[0]!.url.pathname.endsWith("__karst/worker-bootstrap.mjs")).toBe(true);

    const capabilityCalls: Array<{ path: readonly string[]; args: readonly unknown[] }> = [];
    await expect(
      executor.invoke("in-process-v1", routeId, ["hi"], {
        event: event("in-process"),
        capabilityCall: async (path, args) => {
          capabilityCalls.push({ path, args });
          return "pong";
        },
      }),
    ).resolves.toBe("capability-echo:pong");
    expect(capabilityCalls).toEqual([{ path: ["test", "capability"], args: ["ping"] }]);
  });
});

const PINNED_NOW_MS = 1_577_836_800_000;
const RUNTIME_PACKAGE_MATERIAL_IDENTITY = `b3:${"a".repeat(32)}`;

let interpretedVersion = 0;

/**
 * An admitted interpreted image built by the real producer. `app/main.tsx` is the carrier (the
 * fixture places it at `app/linked.tsx`); every other source rides beside it. ESM helpers are
 * `"use esm"` modules the producer emits; `serverModules` overlays emitted bytes only where a case
 * needs an ESM side that disagrees with the record.
 */
async function interpretedImage(options: {
  readonly sources: Readonly<Record<string, string>>;
  readonly serverModules?: Readonly<Record<string, string>>;
  readonly profile?: NfExecutionProfile;
  readonly effectsAnalysis?: true;
  readonly nodeBuiltinImports?: true;
}) {
  interpretedVersion += 1;
  return admittedInterpreted(
    await nfArtifact({
      v: `interpreted-${interpretedVersion}`,
      tenantId: "tenant-test",
      source: options.sources["app/main.tsx"]!,
      additionalSources: Object.entries(options.sources)
        .filter(([path]) => path !== "app/main.tsx")
        .map(([path, source]) => ({ path, source })),
      ...(options.serverModules === undefined ? {} : { serverModules: options.serverModules }),
      ...(options.profile === undefined ? {} : { profile: options.profile }),
      ...(options.effectsAnalysis === undefined ? {} : { effectsAnalysis: true }),
      ...(options.nodeBuiltinImports === undefined ? {} : { nodeBuiltinImports: true }),
    }),
  );
}

async function admittedInterpreted(artifact: VersionArtifact) {
  const imageId = await releaseImageIdOfArtifact(artifact);
  const selected = await admitSelectedArtifactForServing({
    artifact,
    authority: {
      releaseImageId: imageId,
      runtimePackageMaterialIdentity: RUNTIME_PACKAGE_MATERIAL_IDENTITY,
    },
  });
  const interpreted = interpretedRecordOf(artifact);
  if (interpreted === undefined) throw new Error("image has no interpreted server record");
  return {
    artifact,
    imageId,
    selected,
    interpreted,
    /** Invoke id of the interpreted route `path` (a record unit route row). */
    routeId: (path: string) => interpretedRouteOf(artifact, path).handler.id,
    /** Invoke id of the ESM module route `path`. */
    moduleRouteId: (path: string) => {
      // A bare function name selects the one module route of that name: a derived route path is `module#name`.
      const rows = artifact.routes.filter(
        (row) =>
          (row.path === path || row.path.endsWith(`/${path}`)) && row.handler.kind === "module",
      );
      const handler = rows.length === 1 ? rows[0]!.handler : undefined;
      if (handler?.kind !== "module") throw new Error(`no module route ${path}`);
      return handler.id;
    },
  };
}

function activateInterpreted(
  executor: ModuleExecutor,
  image: Awaited<ReturnType<typeof admittedInterpreted>>,
) {
  return executor.loadVersion(
    image.imageId,
    image.artifact.serverModules,
    image.artifact.routes,
    image.artifact.serverPackages ?? [],
    image.artifact.v,
    image.interpreted,
    image.selected,
  );
}

/** Span calls and counter totals by name while `run` executes (the `@karst/crypto/work` sink). */
async function observeWork<T>(run: () => Promise<T>): Promise<{
  readonly value: T;
  readonly spans: ReadonlyMap<string, number>;
  readonly counts: ReadonlyMap<string, number>;
}> {
  const spans = new Map<string, number>();
  const counts = new Map<string, number>();
  const sink = {
    count: (name: string, amount: number) => {
      counts.set(name, (counts.get(name) ?? 0) + amount);
    },
    span: (name: string) => {
      spans.set(name, (spans.get(name) ?? 0) + 1);
    },
    mark: () => {},
  };
  (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = sink;
  try {
    return { value: await run(), spans, counts };
  } finally {
    delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
  }
}

function linkedRequest(
  marker: string,
  extras: {
    readonly nowMs?: number;
    readonly currentUser?: {
      readonly id: string;
      readonly name: string;
      readonly email: string;
    } | null;
    readonly requestId?: string;
    readonly signal?: AbortSignal;
    readonly capabilityCall?: (path: readonly string[], args: readonly unknown[]) => unknown;
  } = {},
) {
  return {
    event: event(marker),
    nowMs: extras.nowMs ?? PINNED_NOW_MS,
    ...(extras.currentUser === undefined ? {} : { currentUser: extras.currentUser }),
    ...(extras.requestId === undefined ? {} : { requestId: extras.requestId }),
    ...(extras.signal === undefined ? {} : { signal: extras.signal }),
    ...(extras.capabilityCall === undefined ? {} : { capabilityCall: extras.capabilityCall }),
  };
}

const CROSS_PARTITION_TOOLS = `"use server";
"use esm";
let calls = 0;
export function helper(x) { calls += 1; return x * 3; }
export function probe() { return { calls }; }
export function asyncHelper(x) { return Promise.resolve(x + 4); }
export function withCb(cb, x) { return cb(x) * 2; }
export function laterCb(cb) { return Promise.resolve().then(() => cb("from-esm")); }
export function boom() { throw new Error("esm-boom"); }
export function catcher(cb) {
  try { return cb(); }
  catch (error) { return "esm:" + error.message; }
}
export function identify(cb) { return cb(cb); }
export function reenter(cb) { return cb(); }
`;

// One version Worker serves every Drizzle-capture scenario below. Each scenario owns its
// module and its schema module, so authored table or builder mutation stays inside its own
// scenario; the cases inspect only the crossing packet or a coded refusal and need no fresh
// Worker state. A scenario that mutates the shared drizzle module itself runs last.
describe("ModuleExecutor — Drizzle capture in one shared version Worker", () => {
  const DB_VERSION = "v-db-capture";
  const dbRoutes = new Map<string, RouteEntry>();
  const dbModules: Record<string, string> = {};
  const explicitId = "00000000-0000-8000-8000-000000000031";
  let sharedExecutor: ModuleExecutor | undefined;
  let sharedRoot: string | undefined;

  function registerDbScenario(route: RouteEntry, modules: Readonly<Record<string, string>>): void {
    if (route.handler.kind !== "module") throw new Error("Drizzle scenarios are module routes");
    const name = route.handler.id.slice(route.handler.id.indexOf("@") + 1);
    const main = `app/${name}.js`;
    const schema = `app/${name}.schema.js`;
    dbRoutes.set(route.handler.id, {
      ...route,
      path: name,
      handler: { ...route.handler, module: main },
    });
    dbModules["__karst/capabilities/db.js"] = modules["__karst/capabilities/db.js"]!;
    dbModules[main] = modules["app/main.js"]!.replaceAll('"./schema.js"', `"./${name}.schema.js"`);
    dbModules[schema] = modules["app/schema.js"]!;
  }

  function dbRoute(id: string): RouteEntry {
    const route = dbRoutes.get(id);
    if (route === undefined) throw new Error(`unregistered Drizzle scenario ${id}`);
    return route;
  }

  function sharedDb(): ModuleExecutor {
    if (sharedExecutor === undefined) throw new Error("shared Drizzle executor is not loaded");
    return sharedExecutor;
  }

  registerDbScenario(
    moduleRoute("nf:decl:run@db-select"),
    databaseModules(`
      import { eq } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(id) {
        return DB.select({ id: Task.id, status: Task.status }).from(Task).where(eq(Task.id, id));
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-cross-request"),
    databaseModules(`
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      let saved;
      export async function run(mode) {
        if (mode === "save") {
          saved = DB.select({ id: Task.id }).from(Task);
          return "saved";
        }
        try { return await saved; }
        catch (error) { return { code: error.code, fault: error.fault }; }
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-query-write"),
    databaseModules(`
      import { eq, sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(mode) {
        if (mode === "insert") return DB.insert(Task).values({ status: "new" });
        if (mode === "update") return DB.update(Task).set({ status: "x" }).where(eq(Task.id, "a"));
        if (mode === "delete") return DB.delete(Task).where(eq(Task.id, "a"));
        if (mode === "execute") return DB.execute(sql\`select 1\`);
        if (mode === "caught") {
          try { await DB.delete(Task).where(eq(Task.id, "a")); }
          catch (error) { return [error.code, error.fault]; }
        }
        return DB.select({ id: Task.id }).from(Task);
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-member-refusal"),
    databaseModules(`
      import { eq, exists, inArray, sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task, Board } from "./schema.js";
      const boards = () => DB.select({ id: Board.id }).from(Board);
      const removed = () => DB.delete(Task).where(eq(Task.id, "a"));
      const forms = {
        "where-callback": () => DB.select({ id: Task.id }).from(Task).where((t) => eq(t.id, "a")),
        "order-callback": () => DB.select({ id: Task.id }).from(Task).orderBy((t) => t.id),
        "returning-sql": () => removed().returning({ n: sql\`1\` }),
        "returning-other": () => removed().returning({ id: Board.id }),
        "cte-write": () => DB.$with("c").as(DB.update(Task).set({ status: "x" })),
        "cte-builder": () => DB.with(boards()).select({ id: Task.id }).from(Task),
        "$count": () => DB.$count(Task),
        "inArray": () => DB.select({ id: Task.id }).from(Task).where(inArray(Task.id, boards())),
        "exists": () => DB.select({ id: Task.id }).from(Task).where(exists(boards())),
        "insert-select": () => DB.insert(Task).select(boards()),
        "update-from": () => DB.update(Task).set({ status: "x" }).from(Board),
        "conflict-update": () => DB.insert(Task).values({ status: "x" })
          .onConflictDoUpdate({ target: Task.id, set: { status: "y" } }),
        "prepare-write": () => DB.delete(Task).where(eq(Task.id, "a")).prepare("p"),
        "builder-member": () => DB.select({ id: Task.id }).from(Task).toSQL(),
        "root-member": () => DB.batch([]),
        "relational": () => DB.query.Task.findMany(),
        "with-write": () => DB.with(DB.$with("c").as(boards())).insert(Task),
        "prepared-member": () => DB.select({ id: Task.id }).from(Task).prepare("p").all(),
        "builder-reused": () => {
          const builder = DB.select({ id: Task.id });
          builder.from(Task);
          return builder.from(Board);
        },
      };
      export async function run(mode) { return forms[mode](); }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-insert"),
      envelope: {
        name: "insertTask",
        effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
      },
    },
    insertDatabaseModules(`
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(row) {
        await DB.insert(Task).values(row);
        return "inserted";
      }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-insert-rows"),
      envelope: {
        name: "insertTasks",
        effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
      },
    },
    insertDatabaseModules(`
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(mode) {
        const selection = { id: Task.id, status: Task.status };
        if (mode === "literal") {
          return DB.insert(Task).values([
            { status: "a" },
            { id: ${JSON.stringify(explicitId)}, status: "b" },
            { status: "c" },
          ]).returning(selection);
        }
        if (mode === "computed") {
          const rows = ["a", "b", "c"].map((status) =>
            status === "b" ? { id: ${JSON.stringify(explicitId)}, status } : { status });
          return DB.insert(Task).values(rows).returning(selection);
        }
        if (mode === "empty") {
          const rows = [];
          await DB.insert(Task).values(rows);
          return "inserted";
        }
        if (mode === "uncaught") {
          await DB.insert(Task).values({ status: 7 });
          return "inserted";
        }
        let refused;
        try {
          DB.insert(Task).values([{ status: "a" }, { status: 7 }, { status: "c" }]);
        } catch (error) {
          refused = error.code;
        }
        await DB.insert(Task).values({ status: "after" });
        return refused;
      }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@prepared-inserts"),
      envelope: {
        name: "preparedInserts",
        effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
      },
    },
    {
      ...databaseModules(`
        import { DB } from "../__karst/capabilities/db.js";
        import { Task } from "./schema.js";
        export async function run() {
          DB.insert(Task).values({ title: "unused" });
          const second = DB.insert(Task).values({ title: "second" });
          const third = DB.insert(Task).values({ title: "third" });
          await third;
          await second;
        }
      `),
      "app/schema.js": `
        import { boolean, pgTable, smallint, text, timestamp, uuid } from "drizzle-orm/pg-core";
        export const Task = pgTable("task", {
          id: uuid("id"),
          title: text("title"),
          done: boolean("done"),
          due: timestamp("due", { withTimezone: true }),
        });
      `,
    },
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-write-snapshot"),
      envelope: {
        name: "snapshotTask",
        effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
      },
    },
    insertDatabaseModules(`
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run() {
        const due = new Date("2026-01-02T03:04:05.000Z");
        const query = DB.insert(Task).values({
          id: "00000000-0000-8000-8000-000000000022",
          status: "open",
          due,
        });
        due.setUTCFullYear(2030);
        await query;
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-builder-facade"),
    databaseModules(`
      import { DB } from "../__karst/capabilities/db.js";
      import { Board, Task } from "./schema.js";
      export async function run() {
        const rootBuilder = DB.select({ id: Task.id });
        const builder = rootBuilder.from(Task);
        let advancedRefused = false;
        try { rootBuilder.from(Board); } catch (error) {
          advancedRefused = error?.code === "KST_DRIZZLE_FORM_UNSUPPORTED";
        }
        let configRefused = false;
        try { builder.config.from = Board; } catch (error) {
          configRefused = error?.code === "KST_DRIZZLE_FORM_UNSUPPORTED";
        }
        let extensionRefused = false;
        try { Object.defineProperty(builder, "config", { value: { from: Board } }); }
        catch { extensionRefused = true; }
        const rows = await builder;
        return {
          advancedRefused,
          configRefused,
          extensionRefused,
          ownKeys: Reflect.ownKeys(builder),
          rows,
        };
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-self-join"),
    databaseModules(`
      import { eq } from "drizzle-orm";
      import { alias } from "drizzle-orm/pg-core";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run() {
        const parent = alias(Task, "parent");
        return DB.select({ child: Task.id, parent: parent.id })
          .from(Task)
          .leftJoin(parent, eq(Task.id, parent.id));
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-group-having"),
    databaseModules(`
      import { count, gt } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run() {
        return DB.select({ status: Task.status, n: count() })
          .from(Task)
          .groupBy(Task.status)
          .having(gt(count(), 1));
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-join"),
    databaseModules(`
      import { eq } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Board, Task } from "./schema.js";
      export async function run() {
        return DB.select({ task: Task.id, board: Board.title })
          .from(Task)
          .innerJoin(Board, eq(Task.id, Board.id));
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-unresolved-join"),
    databaseModules(`
      import { sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run() {
        return DB.select({ id: Task.id }).from(Task).leftJoin(sql\`secret\`, sql\`true\`);
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-update"),
    databaseModules(`
      import { eq } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(id) {
        await DB.update(Task).set({ status: "done" }).where(eq(Task.id, id));
      }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-delete"),
      envelope: {
        name: "deleteTask",
        effects: [{ kind: "writes", subject: "Task", tier: "entity" }],
      },
    },
    databaseModules(`
      import { eq } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(id) {
        await DB.delete(Task).where(eq(Task.id, id));
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-raw"),
    databaseModules(`
      import { sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(raw) {
        if (raw) return DB.execute(sql\`select * from public.secret\`);
        return DB.select({ id: Task.id }).from(Task).where(
          sql\`exists (select 1 from public.secret where public.secret.task_id = \${Task.id})\`
        );
      }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-raw-refusal"),
      envelope: {
        name: "raw",
        effects: [
          { kind: "reads", subject: "db.*", tier: "envelope" },
          { kind: "writes", subject: "db.*", tier: "envelope" },
        ],
      },
    },
    databaseModules(`
      import { sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      export async function run() { return DB.execute(sql\`delete from public.task\`); }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-expression-snapshot"),
      envelope: {
        name: "expressionSnapshot",
        effects: [{ kind: "reads", subject: "db.*", tier: "envelope" }],
      },
    },
    databaseModules(`
      import { noopDecoder, sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run() {
        const expression = sql.raw("(select count(*) from public.board)");
        const predicate = sql\`\${Task.status} = \${"open"}\`;
        const query = DB.select({ id: Task.id, total: expression })
          .from(Task)
          .where(predicate);
        const pending = query.execute();
        noopDecoder.mapFromDriverValue = () => "mutated";
        expression.queryChunks.splice(0, expression.queryChunks.length, ...sql.raw("999").queryChunks);
        predicate.queryChunks.splice(0, predicate.queryChunks.length, ...sql.raw("false").queryChunks);
        return pending;
      }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-expression-write"),
      envelope: {
        name: "expressionWrite",
        effects: [
          { kind: "reads", subject: "db.*", tier: "envelope" },
          { kind: "writes", subject: "Task", tier: "exact" },
        ],
      },
    },
    databaseModules(`
      import { sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(status) {
        return DB.update(Task).set({ status: "done" }).where(
          sql\`\${Task.status} = \${status}\`
        );
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-sql-accessor-refusal"),
    databaseModules(`
      import { Name, Placeholder, sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";

      function throwingAccessor(value, key) {
        Object.defineProperty(value, key, {
          configurable: true,
          get() { throw new Error("hostile SQL accessor"); },
        });
        return value;
      }

      function hostile(mode) {
        if (mode === "string-chunk") {
          const query = sql\`1\`;
          throwingAccessor(query.queryChunks[0], "value");
          return query;
        }
        if (mode === "name") {
          const identifier = new Name("task");
          return sql\`\${throwingAccessor(identifier, "value")}\`;
        }
        if (mode === "placeholder") {
          const parameter = new Placeholder("id");
          return sql\`id = \${throwingAccessor(parameter, "name")}\`;
        }
        if (mode === "query-chunks") return throwingAccessor(sql\`1\`, "queryChunks");
        if (mode === "proxied-query-chunks") {
          const query = sql\`1\`;
          const chunks = query.queryChunks;
          Object.defineProperty(query, "queryChunks", {
            configurable: true,
            value: new Proxy(chunks, {}),
          });
          return query;
        }
        if (mode === "decoder") return throwingAccessor(sql\`1\`, "decoder");
        if (mode === "inline-params") return throwingAccessor(sql\`1\`, "shouldInlineParams");
        const aliased = sql\`1\`.as("value");
        const key = mode === "aliased-sql" ? "sql"
          : mode === "aliased-field-alias" ? "fieldAlias"
            : mode === "aliased-selection" ? "isSelectionField"
              : "origin";
        return throwingAccessor(aliased, key);
      }

      export function run(mode) {
        const query = hostile(mode);
        if (mode === "aliased-sql" || mode === "aliased-field-alias" ||
            mode === "aliased-selection" || mode === "aliased-origin") {
          return DB.select({ id: Task.id, value: query }).from(Task);
        }
        return DB.select({ id: Task.id }).from(Task).where(query);
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-authored-codec-refusal"),
    databaseModules(`
      import { sql } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(mode) {
        if (mode === "encoder") {
          const encoded = sql.param("task-1", { mapToDriverValue: () => "other" });
          return DB.select({ id: Task.id }).from(Task).where(sql\`\${Task.id} = \${encoded}\`);
        }
        const decoded = sql.raw("1").mapWith({ mapFromDriverValue: () => 99 });
        return DB.select({ decoded }).from(Task);
      }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-table-mutation"),
      envelope: {
        name: "tableMutation",
        effects: [{ kind: "reads", subject: "Task", tier: "entity" }],
      },
    },
    databaseModules(`
      import { Table } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Board, Task } from "./schema.js";
      export async function run() {
        const query = DB.select({ id: Task.id }).from(Task);
        const pending = query.execute();
        Task[Table.Symbol.Name] = "secret";
        Task.id.table = Board;
        Task.id.mapFromDriverValue = () => "mutated";
        await Promise.resolve();
        return pending;
      }
    `),
  );
  registerDbScenario(
    {
      ...moduleRoute("nf:decl:run@db-pre-call-table-mutation"),
      envelope: {
        name: "preCallTableMutation",
        effects: [{ kind: "reads", subject: "Task", tier: "entity" }],
      },
    },
    databaseModules(`
      import { Table } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run() {
        Task[Table.Symbol.Name] = "secret";
        return DB.select({ id: Task.id }).from(Task);
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-dynamic-builder-refusal"),
    databaseModules(`
      import { Table } from "drizzle-orm";
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run(mode) {
        if (mode === "proxy") {
          let reads = 0;
          const proxy = new Proxy(Task, { get(target, key, receiver) {
            reads += 1;
            return Reflect.get(target, key, receiver);
          }});
          return DB.select({ id: Task.id }).from(proxy);
        }
        const table = Object.create(Task);
        Object.defineProperty(table, Table.Symbol.Name, {
          enumerable: true,
          get() { throw new Error("secret accessor prose"); },
        });
        return DB.select({ id: Task.id }).from(table);
      }
    `),
  );
  registerDbScenario(
    moduleRoute("nf:decl:run@db-result"),
    databaseModules(`
      import { DB } from "../__karst/capabilities/db.js";
      import { Task } from "./schema.js";
      export async function run() { return DB.select({ id: Task.id }).from(Task); }
    `),
  );

  beforeAll(async () => {
    sharedRoot = await mkdtemp(join(tmpdir(), "karst-module-executor-db-"));
    sharedExecutor = new ModuleExecutor({
      artifactRoot: sharedRoot,
      tenantId: "tenant-test",
      deadlineMs: 500,
    });
    await sharedExecutor.loadVersion(
      DB_VERSION,
      dbModules,
      [...dbRoutes.values()],
      ["drizzle-orm"],
    );
  });

  afterAll(async () => {
    await sharedExecutor?.disposeAll();
    if (sharedRoot !== undefined) await rm(sharedRoot, { recursive: true, force: true });
  });

  it("keeps a Drizzle select builder worker-local and crosses only the query packet", async () => {
    let query: ModuleDatabaseQuery | undefined;
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-select", ["task-1"], {
        event: event("db-select"),
        capabilityCall: (path, args) => {
          expect(path).toEqual(["db", "query"]);
          query = args[0] as ModuleDatabaseQuery;
          return { rows: [["task-1", "open"]] };
        },
      }),
    ).resolves.toEqual([{ id: "task-1", status: "open" }]);
    expect(query).toMatchObject({
      method: "all",
      params: ["task-1"],
      reach: { reads: ["public.task"], writes: [] },
      operation: { kind: "select", metadataKind: "select" },
    });
    expect(query?.sql).toContain('from "task"');
  });

  it("refuses a native builder reused by a later request before query dispatch", async () => {
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-cross-request", ["save"], {
        event: event("save"),
      }),
    ).resolves.toBe("saved");
    let dispatched = 0;
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-cross-request", ["reuse"], {
        event: event("reuse"),
        capabilityCall: () => {
          dispatched += 1;
          return { rows: [] };
        },
      }),
    ).resolves.toEqual({ code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST", fault: "user" });
    expect(dispatched).toBe(0);
  });

  it.each([
    ["$count", "$count", "unsupported-member"],
    ["inArray", "subquery", "subquery"],
    ["exists", "where", "subquery"],
    ["insert-select", "insert().select", "insert-select"],
    ["update-from", "from", "write-modifier"],
    ["conflict-update", "onConflictDoUpdate", "write-modifier"],
    ["prepare-write", "prepare", "prepare-write"],
    ["builder-member", "toSQL", "unsupported-member"],
    ["root-member", "batch", "unsupported-member"],
    ["relational", "query.Task.findMany", "unsupported-member"],
    ["with-write", "with().insert", "unsupported-member"],
    ["where-callback", "where", "callback"],
    ["order-callback", "orderBy", "callback"],
    ["returning-sql", "returning", "returning-columns"],
    ["returning-other", "returning", "returning-columns"],
    ["cte-write", "$with().as", "cte"],
    ["cte-builder", "with", "cte"],
    ["prepared-member", "prepare().all", "unsupported-member"],
    ["builder-reused", "from", "builder-reused"],
  ])(
    "refuses the authored Drizzle form %s as a user fault naming %s",
    async (mode, member, reason) => {
      let dispatched = 0;
      await expect(
        sharedDb().invoke(DB_VERSION, "nf:decl:run@db-member-refusal", [mode], {
          event: event(`member-${mode}`),
          insertPreparation: testInsertPreparation(`invocation-member-${mode}`),
          capabilityCall: () => {
            dispatched += 1;
            return { rows: [] };
          },
        }),
      ).rejects.toMatchObject({
        code: "KST_DRIZZLE_FORM_UNSUPPORTED",
        fault: "user",
        repair: { id: "rewrite-sql-to-collections", params: { member, reason } },
      });
      expect(dispatched).toBe(0);
    },
  );

  // Below the publish census, which refuses a query that writes while effects analysis is on: the
  // host marks a query invocation, and the Worker refuses each write at its port in either mode.
  it.each(["insert", "update", "delete", "execute"])(
    "refuses a Drizzle %s in a query invocation before preparing or sending it",
    async (mode) => {
      let dispatched = 0;
      await expect(
        sharedDb().invoke(DB_VERSION, "nf:decl:run@db-query-write", [mode], {
          event: event(`query-${mode}`),
          query: "listTasks",
          capabilityCall: () => {
            dispatched += 1;
            return { rows: [] };
          },
        }),
      ).rejects.toMatchObject({
        code: "KST_WRITE_IN_QUERY",
        fault: "user",
        repair: {
          id: "move-write-out-of-query",
          params: { reason: "query-snapshot-write", query: "listTasks" },
        },
      });
      expect(dispatched).toBe(0);
    },
  );

  it("lets a query read, and leaves a caught write refusal to the author", async () => {
    const packets: ModuleDatabaseQuery[] = [];
    const capabilityCall = (_path: readonly string[], args: readonly unknown[]) => {
      packets.push(args[0] as ModuleDatabaseQuery);
      return { rows: [["task-1"]] };
    };
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-query-write", ["caught"], {
        event: event("query-caught"),
        query: "listTasks",
        capabilityCall,
      }),
    ).resolves.toEqual(["KST_WRITE_IN_QUERY", "user"]);
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-query-write", ["read"], {
        event: event("query-read"),
        query: "listTasks",
        capabilityCall,
      }),
    ).resolves.toEqual([{ id: "task-1" }]);
    expect(packets).toMatchObject([{ operation: { kind: "select" } }]);
  });

  it("supports the seed shape await DB.insert(Entity).values(row)", async () => {
    const route = dbRoute("nf:decl:run@db-insert");
    let query: ModuleDatabaseQuery | undefined;
    const insertPreparation = testInsertPreparation("invocation-seed-shape");
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      insertPreparation,
      query: (packet) => {
        query = packet;
        return [];
      },
    });
    await expect(
      sharedDb().invoke(
        DB_VERSION,
        "nf:decl:run@db-insert",
        [{ id: "00000000-0000-8000-8000-000000000021", status: "open" }],
        {
          event: event("db-insert"),
          capabilityCall,
          insertPreparation,
        },
      ),
    ).resolves.toBe("inserted");
    expect(query).toMatchObject({
      method: "execute",
      params: ["00000000-0000-8000-8000-000000000021", "open"],
      reach: { reads: [], writes: ["public.task"] },
      operation: {
        kind: "insert",
        metadataKind: "insert",
        physical: "public.task",
        rawValues: { id: "00000000-0000-8000-8000-000000000021", status: "open" },
        values: {
          id: "00000000-0000-8000-8000-000000000021",
          status: "open",
        },
      },
    });
  });

  it("captures literal and computed multi-row inserts as one ordered packet", async () => {
    const route = dbRoute("nf:decl:run@db-insert-rows");
    const invoke = async (mode: string) => {
      const mutationId = `invocation-insert-rows-${mode}`;
      const insertPreparation = testInsertPreparation(mutationId);
      const packets: ModuleDatabaseQuery[] = [];
      const capabilityCall = moduleDatabaseCapabilityCall({
        version: DB_VERSION,
        route,
        serverTableEntities: Object.freeze({ "public.task": "Task" }),
        insertPreparation,
        query: (packet) => {
          packets.push(packet);
          const operation = packet.operation;
          // Emulates the staged write: one returned row per input row, in order.
          return operation.kind === "insert-rows"
            ? operation.rows.map((row) => [row.values["id"], row.values["status"]])
            : [];
        },
      });
      // Settle before the next invocation so each run owns its deadline.
      const settled = await sharedDb()
        .invoke(DB_VERSION, "nf:decl:run@db-insert-rows", [mode], {
          event: event(`db-insert-rows-${mode}`),
          capabilityCall,
          insertPreparation,
        })
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
      const result =
        "error" in settled ? Promise.reject(settled.error) : Promise.resolve(settled.value);
      result.catch(() => undefined);
      return { mutationId, packets, result };
    };

    const literal = await invoke("literal");
    const computed = await invoke("computed");
    for (const run of [literal, computed]) {
      const first = mintRowId(run.mutationId, 0);
      const third = mintRowId(run.mutationId, 1);
      await expect(run.result).resolves.toEqual([
        { id: first, status: "a" },
        { id: explicitId, status: "b" },
        { id: third, status: "c" },
      ]);
      expect(run.packets).toHaveLength(1);
      expect(run.packets[0]!.method).toBe("all");
      expect(run.packets[0]!.reach).toEqual({ reads: [], writes: ["public.task"] });
      expect(run.packets[0]!.operation).toEqual({
        kind: "insert-rows",
        metadataKind: "insert",
        physical: "public.task",
        returning: { id: "id", status: "status" },
        rows: [
          { values: { id: first, status: "a" }, rawValues: { status: "a" }, allocationOrdinal: 0 },
          { values: { id: explicitId, status: "b" }, rawValues: { id: explicitId, status: "b" } },
          { values: { id: third, status: "c" }, rawValues: { status: "c" }, allocationOrdinal: 1 },
        ],
      });
      expect(run.packets[0]!.params).toEqual([first, "a", explicitId, "b", third, "c"]);
    }
    expect(computed.packets[0]!.sql).toBe(literal.packets[0]!.sql);

    const empty = await invoke("empty");
    await expect(empty.result).rejects.toMatchObject({
      code: "KST_EMPTY_INSERT",
      fault: "user",
      repair: { id: "skip-empty-insert" },
    });
    expect(empty.packets).toHaveLength(0);

    const uncaught = await invoke("uncaught");
    await expect(uncaught.result).rejects.toMatchObject({
      code: "KST_FIELD_TYPE_MISMATCH",
      fault: "user",
      repair: { id: "correct-write-value", params: { entity: "Task", field: "status" } },
    });
    expect(uncaught.packets).toHaveLength(0);

    // A refused row list sends nothing and consumes no allocation ordinal.
    const invalid = await invoke("invalid-middle");
    await expect(invalid.result).resolves.toBe("KST_FIELD_TYPE_MISMATCH");
    expect(invalid.packets.map((packet) => packet.operation)).toEqual([
      {
        kind: "insert",
        metadataKind: "insert",
        physical: "public.task",
        values: { id: mintRowId(invalid.mutationId, 0), status: "after" },
        rawValues: { status: "after" },
        allocationOrdinal: 0,
      },
    ]);
  });

  it("prepares native inserts synchronously and admits allocation gaps in reverse execution order", async () => {
    const route = dbRoute("nf:decl:run@prepared-inserts");
    const insertPreparation = Object.freeze({
      mutationId: "invocation-prepared",
      contexts: Object.freeze({
        "public.task": Object.freeze({
          entity: Object.freeze({
            stmt: "entity" as const,
            name: "Task",
            fields: Object.freeze({
              title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
              done: Object.freeze({
                type: Object.freeze({ kind: "boolean" as const }),
                default: false,
              }),
              due: Object.freeze({
                type: Object.freeze({ kind: "date" as const }),
                default: Date.parse("2026-03-04T05:06:07.123Z"),
              }),
            }),
          }),
        }),
      }),
    });
    const packets: ModuleDatabaseQuery[] = [];
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      insertPreparation,
      query: (packet) => {
        packets.push(packet);
        return [];
      },
    });
    await sharedDb().invoke(DB_VERSION, "nf:decl:run@prepared-inserts", [], {
      event: event("prepared-inserts"),
      capabilityCall,
      insertPreparation,
    });

    expect(packets).toHaveLength(2);
    expect(packets.map((packet) => packet.operation)).toEqual([
      {
        kind: "insert",
        metadataKind: "insert",
        physical: "public.task",
        rawValues: { title: "third" },
        allocationOrdinal: 2,
        values: {
          title: "third",
          done: false,
          due: new Date("2026-03-04T05:06:07.123Z"),
          id: mintRowId("invocation-prepared", 2),
        },
      },
      {
        kind: "insert",
        metadataKind: "insert",
        physical: "public.task",
        rawValues: { title: "second" },
        allocationOrdinal: 1,
        values: {
          title: "second",
          done: false,
          due: new Date("2026-03-04T05:06:07.123Z"),
          id: mintRowId("invocation-prepared", 1),
        },
      },
    ]);
    expect(packets[0]!.sql).toContain('("id", "title", "done", "due")');
    expect(packets[0]!.params).toEqual([
      mintRowId("invocation-prepared", 2),
      "third",
      false,
      "2026-03-04T05:06:07.123Z",
    ]);
  });

  it("snapshots native Date write values before authored aliases can change query parameters", async () => {
    const route = dbRoute("nf:decl:run@db-write-snapshot");
    let query: ModuleDatabaseQuery | undefined;
    const insertPreparation = testInsertPreparation("invocation-write-snapshot");
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      insertPreparation,
      query: (packet) => {
        query = packet;
        return [];
      },
    });
    await sharedDb().invoke(DB_VERSION, "nf:decl:run@db-write-snapshot", [], {
      event: event("db-write-snapshot"),
      capabilityCall,
      insertPreparation,
    });
    expect(query?.operation).toEqual({
      kind: "insert",
      metadataKind: "insert",
      physical: "public.task",
      rawValues: {
        id: "00000000-0000-8000-8000-000000000022",
        status: "open",
        due: new Date("2026-01-02T03:04:05.000Z"),
      },
      values: {
        id: "00000000-0000-8000-8000-000000000022",
        status: "open",
        due: new Date("2026-01-02T03:04:05.000Z"),
      },
    });
    expect(query?.params).toEqual([
      "00000000-0000-8000-8000-000000000022",
      "open",
      "2026-01-02T03:04:05.000Z",
    ]);
  });

  it("does not expose mutable Drizzle builder internals", async () => {
    let query: ModuleDatabaseQuery | undefined;
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-builder-facade", [], {
        event: event("db-builder-facade"),
        capabilityCall: (_path, args) => {
          query = args[0] as ModuleDatabaseQuery;
          return { rows: [["task-1"]] };
        },
      }),
    ).resolves.toEqual({
      advancedRefused: true,
      configRefused: true,
      extensionRefused: true,
      ownKeys: [],
      rows: [{ id: "task-1" }],
    });
    expect(query?.reach).toEqual({ reads: ["public.task"], writes: [] });
    expect(query?.sql).toContain('from "task"');
    expect(query?.sql).not.toContain('"board"');
  });

  it("captures alias-table self-joins as the original physical table", async () => {
    let query: ModuleDatabaseQuery | undefined;
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-self-join", [], {
        event: event("db-self-join"),
        capabilityCall: (_path, args) => {
          query = args[0] as ModuleDatabaseQuery;
          return { rows: [["task-1", "task-1"]] };
        },
      }),
    ).resolves.toEqual([{ child: "task-1", parent: "task-1" }]);
    expect(query?.reach).toEqual({ reads: ["public.task"], writes: [] });
    expect(query?.sql).toMatch(/left join "task" "parent"/i);
    expect(query?.operation).toEqual({ kind: "select", metadataKind: "select" });
  });

  it("captures grouped aggregates and having on the exact from table", async () => {
    let query: ModuleDatabaseQuery | undefined;
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-group-having", [], {
        event: event("db-group-having"),
        capabilityCall: (_path, args) => {
          query = args[0] as ModuleDatabaseQuery;
          return { rows: [["open", 2]] };
        },
      }),
    ).resolves.toEqual([{ status: "open", n: 2 }]);
    expect(query?.reach).toEqual({ reads: ["public.task"], writes: [] });
    expect(query?.sql).toMatch(/group by/i);
    expect(query?.sql).toMatch(/having/i);
  });

  it("adds an arbitrary join as a second physical read", async () => {
    let query: ModuleDatabaseQuery | undefined;
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-join", [], {
        event: event("db-join"),
        capabilityCall: (_path, args) => {
          query = args[0] as ModuleDatabaseQuery;
          return { rows: [["task-1", "board"]] };
        },
      }),
    ).resolves.toEqual([{ task: "task-1", board: "board" }]);
    expect(query?.reach).toEqual({ reads: ["public.board", "public.task"], writes: [] });
    expect(query?.sql).toMatch(/inner join "board"/i);
  });

  it("widens one unresolved join expression to db.*", async () => {
    let query: ModuleDatabaseQuery | undefined;
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-unresolved-join", [], {
        event: event("db-unresolved-join"),
        capabilityCall: (_path, args) => {
          query = args[0] as ModuleDatabaseQuery;
          return { rows: [["task-1"]] };
        },
      }),
    ).resolves.toEqual([{ id: "task-1" }]);
    expect(query?.reach).toEqual({ reads: ["db.*", "public.task"], writes: [] });
  });

  it("keeps an exact update predicate at writes Task parity with the static decoder", async () => {
    let query: ModuleDatabaseQuery | undefined;
    await sharedDb().invoke(DB_VERSION, "nf:decl:run@db-update", ["task-1"], {
      event: event("db-update"),
      capabilityCall: (_path, args) => {
        query = args[0] as ModuleDatabaseQuery;
        return { rows: [] };
      },
    });
    expect(query?.reach).toEqual({ reads: [], writes: ["public.task"] });
    expect(query?.operation).toEqual({
      kind: "update",
      metadataKind: "update",
      physical: "public.task",
      values: { status: "done" },
      targetId: "task-1",
    });
  });

  it("captures an exact delete-by-id predicate from Drizzle's public SQL graph", async () => {
    const route = dbRoute("nf:decl:run@db-delete");
    let query: ModuleDatabaseQuery | undefined;
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      query: (packet) => {
        query = packet;
        return [];
      },
    });
    await sharedDb().invoke(DB_VERSION, "nf:decl:run@db-delete", ["task-1"], {
      event: event("db-delete"),
      capabilityCall,
    });
    expect(query?.operation).toEqual({
      kind: "delete",
      metadataKind: "delete",
      physical: "public.task",
      targetId: "task-1",
    });
  });

  it("widens raw and embedded unprovable SQL to db.*", async () => {
    const reached: ModuleDatabaseQuery[] = [];
    const capabilityCall = (_path: readonly string[], args: readonly unknown[]) => {
      reached.push(args[0] as ModuleDatabaseQuery);
      return { rows: [] };
    };
    await sharedDb().invoke(DB_VERSION, "nf:decl:run@db-raw", [true], {
      event: event("db-raw"),
      capabilityCall,
    });
    await sharedDb().invoke(DB_VERSION, "nf:decl:run@db-raw", [false], {
      event: event("db-embedded"),
      capabilityCall,
    });
    expect(reached[0]?.reach).toEqual({ reads: ["db.*"], writes: ["db.*"] });
    expect(reached[0]?.operation).toEqual({ kind: "raw" });
    expect(reached[1]?.reach).toEqual({ reads: ["db.*", "public.task"], writes: [] });
  });

  it("authorizes raw execution only as one database-wide branded packet", async () => {
    const route = dbRoute("nf:decl:run@db-raw-refusal");
    const packets: AuthorizedModulePacket[] = [];
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      query: (packet) => {
        packets.push(packet);
        return [];
      },
    });
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-raw-refusal", [], {
        event: event("db-raw-refusal"),
        capabilityCall,
      }),
    ).resolves.toEqual([]);
    expect(packets).toHaveLength(1);
    expect(packets[0]).toMatchObject({
      reach: { reads: ["db.*"], writes: ["db.*"] },
      operation: { kind: "raw" },
    });
  });

  it("refuses an expression-position update predicate before the host adapter", async () => {
    const route = dbRoute("nf:decl:run@db-expression-write");
    let adapterCalls = 0;
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      insertPreparation: testInsertPreparation("db-expression-write"),
      query: () => {
        adapterCalls += 1;
        return [];
      },
    });
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-expression-write", ["open"], {
        event: event("db-expression-write"),
        capabilityCall,
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    expect(adapterCalls).toBe(0);
  });

  it("refuses accessor and proxy SQL graph members before the adapter", async () => {
    let adapterCalls = 0;
    const modes = [
      "string-chunk",
      "name",
      "placeholder",
      "query-chunks",
      "proxied-query-chunks",
      "decoder",
      "inline-params",
      "aliased-sql",
      "aliased-field-alias",
      "aliased-selection",
      "aliased-origin",
    ];
    for (const mode of modes) {
      await expect(
        sharedDb().invoke(DB_VERSION, "nf:decl:run@db-sql-accessor-refusal", [mode], {
          event: event(`db-sql-accessor-refusal-${mode}`),
          capabilityCall: () => {
            adapterCalls += 1;
            return { rows: [] };
          },
        }),
      ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    }
    expect(adapterCalls).toBe(0);
  });

  it("refuses authored parameter encoders and result decoders before the adapter", async () => {
    let adapterCalls = 0;
    for (const mode of ["encoder", "decoder"] as const) {
      await expect(
        sharedDb().invoke(DB_VERSION, "nf:decl:run@db-authored-codec-refusal", [mode], {
          event: event(`db-authored-codec-refusal-${mode}`),
          capabilityCall: () => {
            adapterCalls += 1;
            return { rows: [] };
          },
        }),
      ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    }
    expect(adapterCalls).toBe(0);
  });

  it("isolates table, column-owner, and decoder mutations after builder admission", async () => {
    const route = dbRoute("nf:decl:run@db-table-mutation");
    let packet: ModuleDatabaseQuery | undefined;
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      query: (authorized) => {
        packet = authorized;
        return [["task-1"]];
      },
    });
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-table-mutation", [], {
        event: event("db-table-mutation"),
        capabilityCall,
      }),
    ).resolves.toEqual([{ id: "task-1" }]);
    expect(packet?.reach).toEqual({ reads: ["public.task"], writes: [] });
    expect(packet?.sql).toContain('from "task"');
    expect(packet?.sql).not.toContain('from "secret"');
  });

  it("denies a table name changed before admission without reaching the adapter", async () => {
    const route = dbRoute("nf:decl:run@db-pre-call-table-mutation");
    let adapterCalls = 0;
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      query: () => {
        adapterCalls += 1;
        return [];
      },
    });
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-pre-call-table-mutation", [], {
        event: event("db-pre-call-table-mutation"),
        capabilityCall,
      }),
    ).rejects.toMatchObject({ code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS", fault: "user" });
    expect(adapterCalls).toBe(0);
  });

  it("refuses proxy/accessor tables with a coded fault before the adapter", async () => {
    let adapterCalls = 0;
    for (const mode of ["proxy", "accessor"] as const) {
      await expect(
        sharedDb().invoke(DB_VERSION, "nf:decl:run@db-dynamic-builder-refusal", [mode], {
          event: event(`db-dynamic-builder-refusal-${mode}`),
          capabilityCall: () => {
            adapterCalls += 1;
            return { rows: [] };
          },
        }),
      ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    }
    expect(adapterCalls).toBe(0);
  });

  it("codes malformed and non-cloneable database adapter results", async () => {
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-result", [], {
        event: event("db-malformed"),
        capabilityCall: () => ({ wrong: [] }),
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-result", [], {
        event: event("db-clone"),
        capabilityCall: () => ({ rows: [() => true] }),
      }),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE", fault: "system" });
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-result", [], {
        event: event("db-denied"),
        capabilityCall: () => {
          throw Object.assign(new Error("database reach denied"), {
            code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
            fault: "user",
            repair: { id: "sync-declaration", params: { add: ["reads Task"], remove: [] } },
          });
        },
      }),
    ).rejects.toMatchObject({
      code: "KST_CAPABILITY_OUTSIDE_DECLARED_EFFECTS",
      fault: "user",
      repair: { id: "sync-declaration" },
    });
  });

  it("admits expression SQL while isolating later SQL mutations", async () => {
    const route = dbRoute("nf:decl:run@db-expression-snapshot");
    let packet: ModuleDatabaseQuery | undefined;
    const capabilityCall = moduleDatabaseCapabilityCall({
      version: DB_VERSION,
      route,
      serverTableEntities: Object.freeze({ "public.task": "Task" }),
      query: (authorized) => {
        packet = authorized;
        return [["task-1", 2]];
      },
    });
    await expect(
      sharedDb().invoke(DB_VERSION, "nf:decl:run@db-expression-snapshot", [], {
        event: event("db-expression-snapshot"),
        capabilityCall,
      }),
    ).resolves.toEqual([{ id: "task-1", total: 2 }]);
    expect(packet?.reach).toEqual({ reads: ["db.*", "public.task"], writes: [] });
    expect(packet?.operation).toEqual({ kind: "select", metadataKind: "select" });
    expect(packet?.sql).toContain("from public.board");
    expect(packet?.sql).toContain('where "task"."status" = $1');
    expect(packet?.sql).not.toContain("999");
    expect(packet?.sql).not.toContain("false");
    expect(packet?.params).toEqual(["open"]);
  });
});

describe("ModuleExecutor — interpreted server install", () => {
  const withProfile = (overrides: {
    readonly activationResources?: Partial<NfExecutionProfile["activationResources"]>;
    readonly invocationResources?: Partial<NfExecutionProfile["invocationResources"]>;
  }): NfExecutionProfile => ({
    ...NF_TEST_PROFILE,
    activationResources: {
      ...NF_TEST_PROFILE.activationResources,
      ...overrides.activationResources,
    },
    invocationResources: {
      ...NF_TEST_PROFILE.invocationResources,
      ...overrides.invocationResources,
    },
  });

  it("activates an interpreted-plus-ESM-helper image with no module route and no host link, encode or hash work", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
import { double } from "./util";
import { helper } from "./tools";
export function entry(x) { return helper(double(x)); }
`,
        "app/util.tsx": "export function double(x) { return x * 2; }\n",
        "app/tools.tsx": '"use esm";\nexport function helper(x) { return x + 1; }\n',
      },
    });
    expect(image.interpreted.record.units.map((row) => row.path)).toEqual([
      "app/linked.tsx",
      "app/util.tsx",
    ]);
    // The ESM helper is not a module route: the Worker starts for the interpreted record alone.
    expect(image.artifact.routes).toEqual([]);
    const { spans, counts } = await observeWork(() => activateInterpreted(executor, image));
    for (const span of ["nf.prepare-cold"]) {
      expect(spans.get(span) ?? 0, span).toBe(0);
    }
    for (const counter of [
      "nf.prepare-cold.modules",
      "nf.unit-encode.bytes",
      "nf.record-encode.bytes",
    ]) {
      expect(counts.get(counter) ?? 0, counter).toBe(0);
    }
    expect(counts.get("server-host.interpreted-install.posted-units")).toBe(
      image.interpreted.record.units.length,
    );
    await expect(
      executor.invoke(image.imageId, image.routeId("entry"), [3], linkedRequest("zero-work")),
    ).resolves.toBe(7);
  });

  it("refuses an interpreted record without the admitted selected image that names it", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: { "app/main.tsx": '"use server";\nexport function add(x) { return x + 1; }\n' },
    });
    await expect(
      executor.loadVersion(
        image.imageId,
        image.artifact.serverModules,
        image.artifact.routes,
        image.artifact.serverPackages ?? [],
        image.artifact.v,
        image.interpreted,
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "invalid-layout" } },
    });
    const other = await interpretedImage({
      sources: { "app/main.tsx": '"use server";\nexport function add(x) { return x + 2; }\n' },
    });
    await expect(
      executor.loadVersion(
        image.imageId,
        image.artifact.serverModules,
        image.artifact.routes,
        image.artifact.serverPackages ?? [],
        image.artifact.v,
        other.interpreted,
        image.selected,
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "invalid-layout" } },
    });
  });

  it("co-locates NF and ESM in one Worker and keeps values on a same-realm seam", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
import {
  helper, asyncHelper, withCb, laterCb, boom, catcher, identify,
} from "./tools";
export function multiply(x) { return helper(x); }
export function later(x) { return asyncHelper(x); }
export function callback(x) { return withCb((value) => value + 1, x); }
export function asyncCallback() { return laterCb((value) => value + "-nf"); }
export function catchEsm() {
  try { return boom(); }
  catch (error) { return error.message; }
}
export function throwToEsm() {
  return catcher(() => { throw new Error("nf-boom"); });
}
export function sameFn() {
  const shared = (other) => other === shared;
  return identify(shared);
}
`,
        "app/tools.tsx": CROSS_PARTITION_TOOLS,
      },
    });
    const wrapSpy = vi.spyOn(nfSchema, "wrapFnAsModule");
    await activateInterpreted(executor, image);

    const request = linkedRequest("cross");
    const linked = await executor.invokeLinked(
      image.imageId,
      image.routeId("multiply"),
      [2],
      request,
    );
    expect(linked.meters.fuelUsed).toBeGreaterThan(0);
    expect(linked.meters.allocUnits).toBeGreaterThanOrEqual(0);
    expect(linked.value).toBe(6);
    await expect(
      executor.invoke(image.imageId, image.moduleRouteId("probe"), [], { event: event("probe") }),
    ).resolves.toEqual({ calls: 1 });
    await expect(
      executor.invoke(image.imageId, image.routeId("later"), [3], request),
    ).resolves.toBe(7);
    await expect(
      executor.invoke(image.imageId, image.routeId("callback"), [4], request),
    ).resolves.toBe(10);
    await expect(
      executor.invoke(image.imageId, image.routeId("asyncCallback"), [], request),
    ).resolves.toBe("from-esm-nf");
    await expect(
      executor.invoke(image.imageId, image.routeId("catchEsm"), [], request),
    ).resolves.toBe("esm-boom");
    await expect(
      executor.invoke(image.imageId, image.routeId("throwToEsm"), [], request),
    ).resolves.toMatch(/nf-boom/);
    await expect(
      executor.invoke(image.imageId, image.routeId("sameFn"), [], request),
    ).resolves.toBe(true);
    expect(wrapSpy).not.toHaveBeenCalled();
    wrapSpy.mockRestore();
  });

  // Below the publish census, which refuses a query that writes while effects analysis is on.
  it("refuses each collection write of a query invocation at the port, on both executors", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const writes = (name: string) => `
export async function ${name}(mode) {
  const id = "00000000-0000-8000-8000-000000000001";
  if (mode === "create") return create({ collection: "tasks", data: { title: "x" } });
  if (mode === "createMany") return createMany({ collection: "tasks", data: [{ title: "x" }] });
  if (mode === "update") return update({ collection: "tasks", id, data: { title: "y" } });
  return remove({ collection: "tasks", id });
}
`;
    const imports = 'import { create, createMany, update, remove } from "karst/db";\n';
    const image = await interpretedImage({
      sources: {
        "app/main.tsx":
          '"use server";\nimport { collection } from "karst/db";\n' +
          imports +
          'const Tasks = collection("tasks", { title: { type: "text" } });\n' +
          writes("writeInterpreted"),
        "app/compiled.tsx": '"use server";\n"use esm";\n' + imports + writes("writeCompiled"),
      },
    });
    await activateInterpreted(executor, image);
    const sent: string[] = [];
    for (const id of [image.routeId("writeInterpreted"), image.moduleRouteId("writeCompiled")]) {
      for (const mode of ["create", "createMany", "update", "remove"]) {
        await expect(
          executor.invoke(image.imageId, id, [mode], {
            ...linkedRequest(`query-${mode}`, {
              capabilityCall: (_path, args) => {
                sent.push((args[0] as ModuleDatabaseQuery).operation?.kind ?? "raw");
                return { rows: [] };
              },
            }),
            query: "listTasks",
          }),
          `${id} ${mode}`,
        ).rejects.toMatchObject({
          code: "KST_WRITE_IN_QUERY",
          fault: "user",
          repair: {
            id: "move-write-out-of-query",
            params: { reason: "query-snapshot-write", query: "listTasks" },
          },
        });
      }
    }
    expect(sent.filter((kind) => kind !== "select")).toEqual([]);
  });

  it("reconstructs native form bodies inside interpreted server execution", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
import { inspect } from "./tools";
export function entry(form) { return inspect(form); }
`,
        "app/tools.tsx": `"use esm";
export function inspect(form) {
  const before = [form.get("title"), [...form]];
  form.append("mutation", "inside-call");
  return { before, insideCall: [form.get("mutation"), [...form]] };
}
`,
      },
    });
    await activateInterpreted(executor, image);
    const form = new FormData();
    form.append("title", "first");
    form.append("title", "second");

    await expect(
      executor.invokeLinked(
        image.imageId,
        image.routeId("entry"),
        [form],
        linkedRequest("native-form"),
      ),
    ).resolves.toEqual({
      value: {
        before: [
          "first",
          [
            ["title", "first"],
            ["title", "second"],
          ],
        ],
        insideCall: [
          "inside-call",
          [
            ["title", "first"],
            ["title", "second"],
            ["mutation", "inside-call"],
          ],
        ],
      },
      meters: expect.any(Object),
    });
    expect([...form]).toEqual([
      ["title", "first"],
      ["title", "second"],
    ]);
    expect(form.get("mutation")).toBeNull();

    const search = new URLSearchParams();
    search.append("title", "third");
    search.append("title", "fourth");
    await expect(
      executor.invokeLinked(
        image.imageId,
        image.routeId("entry"),
        [search],
        linkedRequest("native-search"),
      ),
    ).resolves.toEqual({
      value: {
        before: [
          "third",
          [
            ["title", "third"],
            ["title", "fourth"],
          ],
        ],
        insideCall: [
          "inside-call",
          [
            ["title", "third"],
            ["title", "fourth"],
            ["mutation", "inside-call"],
          ],
        ],
      },
      meters: expect.any(Object),
    });
    expect([...search]).toEqual([
      ["title", "third"],
      ["title", "fourth"],
    ]);
    expect(search.get("mutation")).toBeNull();
  });

  it("shares the current user and the host clock across NF and ESM", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
import { currentUser } from "karst/auth";
import { observe } from "./tools";
export function entry() {
  return observe(() => ({ user: currentUser().id, now: Date.now() }));
}
`,
        "app/tools.tsx": `"use server";
"use esm";
import { currentUser } from "karst/auth";
export function observe(cb) {
  const fromNf = cb();
  return { fromNf, fromEsmUser: currentUser().id, fromEsmNow: Date.now() };
}
`,
      },
      // The route's capability roster below is the derived one.
      effectsAnalysis: true,
    });
    expect(interpretedRouteOf(image.artifact, "entry").capabilityImports).toEqual([
      { local: "currentUser", path: ["me"] },
    ]);
    await activateInterpreted(executor, image);
    // Relaxed interpretation has no interpreter clock: `Date.now()` reads the host clock on both
    // sides of the seam, not the request's recorded `nowMs`.
    const before = Date.now();
    const observed = (await executor.invoke(
      image.imageId,
      image.routeId("entry"),
      [],
      linkedRequest("ctx", {
        currentUser: { id: "user:nested", name: "User", email: "user@example.test" },
        requestId: "req-nested",
      }),
    )) as { fromNf: { user: string; now: number }; fromEsmUser: string; fromEsmNow: number };
    expect(observed).toMatchObject({ fromNf: { user: "user:nested" }, fromEsmUser: "user:nested" });
    expect(observed.fromNf.now).not.toBe(PINNED_NOW_MS);
    expect(observed.fromNf.now).toBeGreaterThanOrEqual(before);
    expect(observed.fromNf.now).toBeLessThanOrEqual(observed.fromEsmNow);
  });

  it("cancels an NF loop through the cooperative cell without falling back", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: { "app/main.tsx": '"use server";\nexport function spin() { while (true) {} }\n' },
      profile: withProfile({ invocationResources: { fuel: Number.MAX_SAFE_INTEGER } }),
    });
    const wrapSpy = vi.spyOn(nfSchema, "wrapFnAsModule");
    await activateInterpreted(executor, image);
    const abort = new AbortController();
    const invocation = executor.invoke(
      image.imageId,
      image.routeId("spin"),
      [],
      linkedRequest("cancel", { signal: abort.signal }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    abort.abort();
    await expect(invocation).rejects.toMatchObject({
      code: "KST_INTERPRETER_EVALUATION_INVALID",
      message: expect.stringMatching(/cancelled/),
    });
    expect(wrapSpy).not.toHaveBeenCalled();
    wrapSpy.mockRestore();
  });

  it("exhausts one shared meter across an ESM callback re-entry", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
import { reenter } from "./tools";
export function burn() {
  return reenter(() => {
    let i = 0;
    while (i < 100000) { i = i + 1; }
    return i;
  });
}
`,
        "app/tools.tsx": '"use esm";\nexport function reenter(cb) { return cb(); }\n',
      },
      profile: withProfile({ invocationResources: { fuel: 80 } }),
    });
    await activateInterpreted(executor, image);
    await expect(
      executor.invokeLinked(image.imageId, image.routeId("burn"), [], linkedRequest("meter")),
    ).rejects.toMatchObject({
      code: "KST_FUEL_EXHAUSTED",
      linkedMeters: { fuelUsed: 80 },
    });
  });

  it("starts a Worker for a fully interpreted image with no module route", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: { "app/main.tsx": '"use server";\nexport function add(x) { return x + 1; }\n' },
    });
    expect(image.artifact.routes).toEqual([]);
    await activateInterpreted(executor, image);
    await expect(
      executor.invoke(image.imageId, image.routeId("add"), [8], linkedRequest("empty")),
    ).resolves.toBe(9);
  });

  it("refuses a missing ESM export without fallback", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx":
          '"use server";\nimport { helper } from "./tools";\nexport function entry(x) { return helper(x); }\n',
        "app/tools.tsx": '"use esm";\nexport function helper(x) { return x; }\n',
      },
      serverModules: { "app/tools.js": "export function other() { return 1; }\n" },
    });
    const wrapSpy = vi.spyOn(nfSchema, "wrapFnAsModule");
    await expect(activateInterpreted(executor, image)).rejects.toMatchObject({
      code: "KST_WORKER_TARGET_UNAVAILABLE",
      repair: { id: "republish-version" },
    });
    expect(wrapSpy).not.toHaveBeenCalled();
    wrapSpy.mockRestore();
  });

  it("refuses a non-callable ESM export without fallback", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx":
          '"use server";\nimport { helper } from "./tools";\nexport function entry() { return helper(); }\n',
        "app/tools.tsx": '"use esm";\nexport function helper() { return 1; }\n',
      },
      serverModules: { "app/tools.js": "export const helper = 1;\n" },
    });
    const wrapSpy = vi.spyOn(nfSchema, "wrapFnAsModule");
    await expect(activateInterpreted(executor, image)).rejects.toMatchObject({
      code: "KST_WORKER_TARGET_UNAVAILABLE",
      reason: "export-not-callable",
      repair: { id: "republish-version" },
    });
    expect(wrapSpy).not.toHaveBeenCalled();
    wrapSpy.mockRestore();
  });

  it("does not fall back after an interpreted invocation throws", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx":
          '"use server";\nexport function fail() { throw new Error("linked-only-failure"); }\n',
      },
    });
    const wrapSpy = vi.spyOn(nfSchema, "wrapFnAsModule");
    await activateInterpreted(executor, image);
    await expect(
      executor.invoke(image.imageId, image.routeId("fail"), [], linkedRequest("linked-failure")),
    ).rejects.toThrow(/linked-only-failure/);
    expect(wrapSpy).not.toHaveBeenCalled();
    wrapSpy.mockRestore();
  });

  it("refuses interpreted and module route-id overlap before serving", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx":
          '"use server";\nimport { helper } from "./tools";\nexport function entry() { return helper(); }\n',
        "app/tools.tsx": '"use esm";\nexport function helper() { return 1; }\n',
      },
    });
    const overlap = {
      ...image.artifact,
      routes: [
        {
          ...moduleRoute(image.routeId("entry"), "app/tools.js", "helper"),
          params: [],
          projectionVersion: 1,
        },
      ],
    };
    await expect(
      (async () => activateInterpreted(executor, await admittedInterpreted(overlap)))(),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      message: expect.stringMatching(/interpreted and Solid route ids overlap/),
    });
  });

  it("refuses a synchronous loop KST_SERVER_DEADLINE_EXCEEDED at the committed interpreted deadline", async () => {
    const executor = await makeExecutor({ deadlineMs: 500, watchdogGraceMs: 100 });
    const image = await interpretedImage({
      sources: { "app/main.tsx": '"use server";\nexport function spin() { while (true) {} }\n' },
      profile: withProfile({
        invocationResources: { fuel: Number.MAX_SAFE_INTEGER, deadlineMs: 25 },
      }),
    });
    await activateInterpreted(executor, image);
    await expect(
      executor.invoke(image.imageId, image.routeId("spin"), [], linkedRequest("semantic-deadline")),
    ).rejects.toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" });
  });

  it("ends a host-heavy loop at the deadline, far inside the application's fuel budget", async () => {
    // Fuel charges a host call a flat price whatever its work, so a loop of slow regex tests
    // spends about ten fuel per iteration: 1,000,000 fuel would take minutes, and the deadline
    // ends it first. The deadline stands in for the production 5 s.
    const executor = await makeExecutor({ deadlineMs: 500, watchdogGraceMs: 100 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
export function heavy() {
  const pattern = new RegExp("^(a+)+$");
  while (true) pattern.test("aaaaaaaaaaaaaaaaaaaa!");
}
`,
      },
      profile: withProfile({
        invocationResources: {
          fuel: BOUNDED_SERVER_NF_PROFILE.invocationResources.fuel,
          deadlineMs: 25,
        },
      }),
    });
    await activateInterpreted(executor, image);
    await expect(
      executor.invoke(image.imageId, image.routeId("heavy"), [], linkedRequest("host-heavy")),
    ).rejects.toMatchObject({ code: "KST_SERVER_DEADLINE_EXCEEDED", fault: "user" });
  });

  it("settles an interpreted route awaiting a never-settling host Promise at its deadline and keeps serving (#1011)", async () => {
    // Executor deadline far above the interpreted one: only the Worker's own
    // settlement at the interpreted deadline can produce KST_SERVER_DEADLINE_EXCEEDED before the watchdog.
    const executor = await makeExecutor({ deadlineMs: 20_000, watchdogGraceMs: 100 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
import { hang, record } from "./tools";
export function wait() { return hang(); }
export async function waitThen() { const value = await hang(); return record(value); }
export function ok() { return 1; }
`,
        "app/tools.tsx": `"use server";
"use esm";
const waiters = [];
let seen = 0;
export function hang() { return new Promise((resolve) => { waiters.push(resolve); }); }
export function record(value) { seen += 1; return value; }
// Settles every waiter, then reports after every reaction queued on them has run.
export function open() {
  for (const resolve of waiters.splice(0)) resolve(7);
  return new Promise((resolve) => setImmediate(resolve)).then(() => ({ seen }));
}
`,
      },
      profile: withProfile({ invocationResources: { deadlineMs: 500 } }),
    });
    await activateInterpreted(executor, image);
    const invokeInterpreted = (name: string) =>
      executor.invoke(image.imageId, image.routeId(name), [], linkedRequest(name));

    await expect(invokeInterpreted("wait")).rejects.toMatchObject({
      code: "KST_SERVER_DEADLINE_EXCEEDED",
      name: "ModuleDeadlineError",
    });
    await expect(invokeInterpreted("waitThen")).rejects.toMatchObject({
      code: "KST_SERVER_DEADLINE_EXCEEDED",
      name: "ModuleDeadlineError",
    });
    // The same generation keeps serving its interpreted and ESM routes.
    await expect(invokeInterpreted("ok")).resolves.toBe(1);
    // Late settlement is inert: the abandoned continuation refuses on its drained
    // frame, so `record` never runs, and nothing crashes the Worker.
    await expect(
      executor.invoke(image.imageId, image.moduleRouteId("open"), [], { event: event("open") }),
    ).resolves.toEqual({ seen: 0 });
    await expect(invokeInterpreted("ok")).resolves.toBe(1);
  });

  it("reports detached interpreted callback refusals without crashing sibling requests (#1017)", async () => {
    const faults: LinkedCallbackFault[] = [];
    const floating: FloatingRejection[] = [];
    const executor = await makeExecutor({
      deadlineMs: 20_000,
      onLinkedFault: (fault) => {
        faults.push(fault);
      },
      onFloatingRejection: (rejection) => {
        floating.push(rejection);
      },
    });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
import { schedule, record } from "./gate";
export function start(mode) { schedule(() => record(), mode); return 1; }
function callback() { record(); }
export function startShared(mode) { schedule(callback, mode); return 1; }
export function ok() { return 1; }
`,
        "app/gate.tsx": `"use esm";
const release = [];
const stored = [];
let seen = 0;
export function record() { seen += 1; }
export function schedule(cb, mode) {
  if (mode === "stored") { stored.push(cb); return; }
  const gate = new Promise((resolve) => { release.push(resolve); });
  gate.then(() => {
    if (mode === "timer") setImmediate(cb);
    else Promise.resolve().then(cb);
  });
}
export function releaseScheduled() {
  const cb = stored.pop();
  if (cb === undefined) release.at(-1)?.();
  else setImmediate(cb);
}
export function seenCount() { return seen; }
`,
        "app/control.tsx": `"use server";
"use esm";
import { releaseScheduled, seenCount } from "./gate";
export async function open() {
  releaseScheduled();
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
  return seenCount();
}
export function forged() {
  setImmediate(() => { throw Object.assign(new Error("unrelated"), { code: "KST_INTERPRETER_EVALUATION_INVALID" }); });
  return 1;
}
`,
      },
    });
    await activateInterpreted(executor, image);
    const open = image.moduleRouteId("open");
    for (const mode of ["timer", "rejection", "stored"]) {
      await expect(
        executor.invoke(
          image.imageId,
          image.routeId("start"),
          [mode],
          linkedRequest("start", { requestId: `start:${mode}` }),
        ),
      ).resolves.toBe(1);
      // The sibling native request stays in flight while the detached callback refuses.
      await expect(
        executor.invoke(image.imageId, open, [], { event: event("open") }),
      ).resolves.toBe(0);
      await expect(
        executor.invoke(image.imageId, image.routeId("ok"), [], linkedRequest("ok")),
      ).resolves.toBe(1);
    }
    expect(faults).toHaveLength(3);
    expect(new Set(faults.map((fault) => fault.instanceId)).size).toBe(1);
    expect(faults.map((fault) => fault.requestId)).toEqual([
      "start:timer",
      "start:rejection",
      "start:stored",
    ]);
    // The shared runtime refuses a callable handle whose invocation drained (KST_CALLABLE_OUTSIDE_INVOCATION).
    expect(
      faults.every(
        (fault) => "code" in fault.error && fault.error.code === "KST_CALLABLE_OUTSIDE_INVOCATION",
      ),
    ).toBe(true);
    for (const mode of ["timer", "stored"]) {
      await expect(
        executor.invoke(
          image.imageId,
          image.routeId("startShared"),
          [mode],
          linkedRequest("shared", { requestId: `shared:${mode}` }),
        ),
      ).resolves.toBe(1);
      await expect(
        executor.invoke(image.imageId, open, [], { event: event("open") }),
      ).resolves.toBe(0);
    }
    expect(faults.slice(3).map((fault) => fault.requestId)).toEqual(["shared:timer", undefined]);
    // Same worker: an unrelated error with a matching code is no linked fault. Its invocation
    // scheduled it, so it is that request's floating exception, and the Worker keeps serving.
    await expect(
      executor.invoke(image.imageId, image.moduleRouteId("forged"), [], { event: event("forged") }),
    ).resolves.toBe(1);
    await expect.poll(() => floating.length).toBe(1);
    expect(floating[0]).toMatchObject({
      kind: "exception",
      error: { code: "KST_INTERPRETER_EVALUATION_INVALID" },
    });
    expect(faults).toHaveLength(5);
    await expect(
      executor.invoke(image.imageId, image.routeId("ok"), [], linkedRequest("ok")),
    ).resolves.toBe(1);
  });

  it("runs an authored generator in a relaxed route as ESM does, and refuses a resumption after its invocation drained (KST_CALLABLE_OUTSIDE_INVOCATION)", async () => {
    const faults: LinkedCallbackFault[] = [];
    const executor = await makeExecutor({
      deadlineMs: 20_000,
      onLinkedFault: (fault) => {
        faults.push(fault);
      },
    });
    const generators = `function* evens(n) {
  try { for (let i = 0; i < n; i++) if (i % 2 === 0) yield i; } finally { seen.push("closed"); }
  return "e";
}
function* both(n) { const r = yield* evens(n); yield* [n, r]; }
const seen = [];
export function collect(n) {
  seen.length = 0;
  const out = [];
  for (const v of both(n)) out.push(v);
  for (const v of evens(n)) { out.push(v); break; }
  const [a, b] = both(n);
  return [out, [...both(2)], a, b, seen];
}`;
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": `"use server";
import { later } from "./gate";
${generators}
export function handOff() { later(evens(4)); return 1; }
export function ok() { return 1; }
`,
        "app/gate.tsx": `"use esm";
export function later(g) { setTimeout(g.next.bind(g), 10); }
`,
        "app/native.tsx": `"use server";\n"use esm";\n${generators}\n`,
      },
    });
    await activateInterpreted(executor, image);
    const expected = await executor.invoke(image.imageId, image.moduleRouteId("collect"), [5], {
      event: event("native"),
    });
    expect(expected).toEqual([
      [0, 2, 4, 5, "e", 0],
      [0, 2, "e"],
      0,
      2,
      ["closed", "closed", "closed", "closed"],
    ]);
    await expect(
      executor.invoke(image.imageId, image.routeId("collect"), [5], linkedRequest("collect")),
    ).resolves.toEqual(expected);
    await expect(
      executor.invoke(
        image.imageId,
        image.routeId("handOff"),
        [],
        linkedRequest("handOff", { requestId: "hand-off" }),
      ),
    ).resolves.toBe(1);
    await expect.poll(() => faults.length).toBe(1);
    expect(faults[0]).toMatchObject({
      requestId: "hand-off",
      error: { code: "KST_CALLABLE_OUTSIDE_INVOCATION" },
    });
    // Sibling requests keep running on the same worker.
    await expect(
      executor.invoke(image.imageId, image.routeId("ok"), [], linkedRequest("ok")),
    ).resolves.toBe(1);
    await expect(
      executor.invoke(image.imageId, image.routeId("collect"), [5], linkedRequest("again")),
    ).resolves.toEqual(expected);
  });

  it("refuses activation at the committed activation deadline", async () => {
    const executor = await makeExecutor({ deadlineMs: 500, watchdogGraceMs: 100 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": '"use server";\nconst n = 1;\nexport function read() { return n; }\n',
      },
      profile: withProfile({ activationResources: { deadlineMs: 0 } }),
    });
    await expect(activateInterpreted(executor, image)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      message: expect.stringMatching(/interpreted activation exceeded deadlineMs=0/),
      repair: { params: { reason: "activation-failed" } },
    });
  });

  it("terminates an ESM activation loop at the executor activation bound", async () => {
    const executor = await makeExecutor({ deadlineMs: 500, watchdogGraceMs: 50 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx":
          '"use server";\nimport { helper } from "./tools";\nexport function entry() { return helper(); }\n',
        "app/tools.tsx": '"use esm";\nexport function helper() { return 1; }\n',
      },
      serverModules: {
        "app/tools.js": "while (true) {}\nexport function helper() { return 1; }\n",
      },
    });
    await expect(activateInterpreted(executor, image)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "activation-failed" } },
    });
  });

  it("enforces the committed interpreted allocation budget", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx": '"use server";\nexport function allocate() { return [1, 2, 3]; }\n',
      },
      profile: withProfile({ invocationResources: { allocation: 0 } }),
    });
    await activateInterpreted(executor, image);
    await expect(
      executor.invoke(image.imageId, image.routeId("allocate"), [], linkedRequest("allocation")),
    ).rejects.toMatchObject({ code: "KST_ALLOCATION_EXHAUSTED" });
  });

  it("refuses an unsafe interpreted logical-version path before installing", async () => {
    const executor = await makeExecutor({ deadlineMs: 4_000 });
    await expect(
      executor.loadVersion(
        `p3:${"a".repeat(64)}`,
        {},
        [],
        [],
        "../foreign-version",
        {} as InterpretedServerRecord,
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "invalid-layout" } },
    });
  });

  it("drains, revokes the interpreted instance, terminates, then removes the generation", async () => {
    const removed: string[] = [];
    const executor = await makeExecutor({
      deadlineMs: 4_000,
      removeGeneration: async (moduleRoot) => {
        removed.push(moduleRoot);
        await rm(moduleRoot, { recursive: true, force: true });
      },
    });
    const image = await interpretedImage({
      sources: {
        "app/main.tsx":
          '"use server";\nimport { later } from "./tools";\nexport function entry() { return later(); }\n',
        "app/tools.tsx": `"use esm";
export function later() {
  return new Promise((resolve) => setTimeout(() => resolve(11), 40));
}
`,
      },
    });
    await activateInterpreted(executor, image);
    const inflight = executor.invoke(
      image.imageId,
      image.routeId("entry"),
      [],
      linkedRequest("drain"),
    );
    const disposing = executor.disposeVersion(image.imageId);
    await expect(inflight).resolves.toBe(11);
    await disposing;
    expect(removed).toHaveLength(1);
    await expect(
      executor.invoke(image.imageId, image.routeId("entry"), [], linkedRequest("after-dispose")),
    ).rejects.toMatchObject({ code: "KST_SERVER_MODULE_UNAVAILABLE" });
  });
});

describe("ModuleExecutor — interpreted server continuity", () => {
  /** `app/main.tsx` holds `visits`; `hit` and `slow` read `helper()` from `app/helper.tsx`. */
  const ENTRY = `"use server";
import { helper } from "./helper";
import { settle } from "./tools";
let visits = 0;
export function hit() { visits += 1; return { visits, helper: helper() }; }
export async function slow(ms: number) { await settle(ms); visits += 1; return { visits, helper: helper() }; }
`;
  const TOOLS =
    '"use esm";\nexport function settle(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }\n';
  const helperOf = (tag: string) => `export function helper() { return "${tag}"; }\n`;
  const shortDrain: NfExecutionProfile = {
    ...NF_TEST_PROFILE,
    activationResources: { ...NF_TEST_PROFILE.activationResources, deadlineMs: 300 },
  };

  type Image = Awaited<ReturnType<typeof admittedInterpreted>>;
  const image = (
    options: {
      readonly helper?: string;
      readonly entry?: string;
      readonly tools?: string;
      readonly extra?: Readonly<Record<string, string>>;
      readonly profile?: NfExecutionProfile;
      readonly nodeBuiltinImports?: true;
    } = {},
  ) =>
    interpretedImage({
      sources: {
        "app/main.tsx": options.entry ?? ENTRY,
        "app/helper.tsx": options.helper ?? helperOf("a"),
        "app/tools.tsx": options.tools ?? TOOLS,
        ...options.extra,
      },
      ...(options.profile === undefined ? {} : { profile: options.profile }),
      ...(options.nodeBuiltinImports === undefined ? {} : { nodeBuiltinImports: true }),
    });
  const args = (target: Image, interpreted: InterpretedServerRecord = target.interpreted) =>
    [
      target.imageId,
      target.artifact.serverModules,
      target.artifact.routes,
      target.artifact.serverPackages ?? [],
      target.artifact.v,
      interpreted,
      target.selected,
    ] as const;
  const publish = (
    executor: ModuleExecutor,
    target: Image,
    predecessor?: Image,
    interpreted?: InterpretedServerRecord,
  ) => executor.activateVersion(...args(target, interpreted), predecessor?.imageId);
  const prepare = (
    executor: ModuleExecutor,
    target: Image,
    predecessor: Image,
    interpreted?: InterpretedServerRecord,
  ) => executor.prepareVersion(...args(target, interpreted), predecessor.imageId);
  const call = (
    executor: ModuleExecutor,
    target: Image,
    path: string,
    callArgs: readonly unknown[] = [],
    routeOf: Image = target,
  ) =>
    executor.invoke(
      target.imageId,
      routeOf.routeId(path),
      callArgs,
      linkedRequest(`continuity:${path}`),
    );
  const workersOf = async () => {
    const workers: string[] = [];
    const executor = await makeExecutor({
      deadlineMs: 4_000,
      onWorkerCreated: (id) => workers.push(id),
    });
    return { executor, workers };
  };
  /** Lets an invocation cross to the Worker and start before the publication begins. */
  const started = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("updates an interpreted-only edit in place: same Worker, sei1 and interpreter instance, kept state", async () => {
    const { executor, workers } = await workersOf();
    const a = await image();
    const b = await image({ helper: helperOf("b") });
    const created = await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    const { value: updated, counts } = await observeWork(() => publish(executor, b, a));
    expect(updated).toMatchObject({
      kind: "updated",
      serverExecutionImageId: created.serverExecutionImageId,
    });
    if (updated.kind === "none" || created.kind === "none")
      throw new Error("no interpreted generation");
    expect(updated.interpreterInstanceId).toBe(created.interpreterInstanceId);
    expect(updated.stateReset).toBeUndefined();
    expect(executor.executionIdentityFor(b.imageId)).toBe(executor.executionIdentityFor(a.imageId));
    expect(workers).toHaveLength(1);
    // Only the changed unit crossed; the Worker reused the decoded entry unit.
    expect(counts.get("server-host.interpreted-install.posted-units")).toBe(1);
    expect(counts.get("server-host.interpreted-update")).toBe(1);
    await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 2, helper: "b" });
    // A's alias now runs the updated record: the route kept its authority.
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 3, helper: "b" });
  });

  it("updates a re-evaluated module-scope action in place; the server Router registers none", async () => {
    // The registration journal lets the re-run call `action`; the server build registers nothing
    // (shared-server-instance.test.ts reads its registry). A record holds no Router action
    // declaration (`unsupported-server-form`), so this action is a property value.
    const actions = (k: number) => `import { action } from "@solidjs/router";
export const forms = { k: ${k}, save: action(async (n: number) => n + ${k}, "save") };
export function registered() { return [forms.k, forms.save.url]; }
`;
    const entry = `"use server";
import { registered } from "./actions";
export function check() { return registered(); }
`;
    const { executor, workers } = await workersOf();
    const a = await image({ entry, extra: { "app/actions.tsx": actions(1) } });
    const b = await image({ entry, extra: { "app/actions.tsx": actions(2) } });
    const created = await publish(executor, a);
    await expect(call(executor, a, "check")).resolves.toEqual([1, "https://action/save"]);
    const updated = await publish(executor, b, a);
    expect(updated).toMatchObject({ kind: "updated" });
    if (updated.kind === "none" || created.kind === "none")
      throw new Error("no interpreted generation");
    expect(updated.interpreterInstanceId).toBe(created.interpreterInstanceId);
    expect(workers).toHaveLength(1);
    await expect(call(executor, b, "check")).resolves.toEqual([2, "https://action/save"]);
  });

  it("keeps no spare Worker while it updates in place; a strict record's new Worker asks for one", async () => {
    const spares: string[] = [];
    const root = await mkdtemp(join(tmpdir(), "karst-spare-interpreted-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-test",
      deadlineMs: 4_000,
      spareWorker: true,
      spareDelayMs: 0,
      workerFactory: (url, options) => {
        if (url.pathname.endsWith("/__karst/spare-entry.mjs")) spares.push(url.href);
        return nodeWorkerFactory(url, options);
      },
    });
    executors.push(executor);
    const a = await image();
    const b = await image({ helper: helperOf("b") });
    const c = await image({
      helper: `"use strict-profile";\nexport function helper() { return "c"; }\n`,
    });
    // The boot activation and an in-place update need no spare.
    await publish(executor, a);
    await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(spares).toEqual([]);
    await expect(publish(executor, c, b)).resolves.toMatchObject({
      kind: "created",
      stateReset: { reason: "strict-record" },
    });
    await vi.waitFor(() => expect(spares).toHaveLength(1));
  });

  it("boots the spare through the nf group; the interpreted generation it serves places no runtime group", async () => {
    const spareRoots: string[] = [];
    const root = await mkdtemp(join(tmpdir(), "karst-spare-nf-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-test",
      deadlineMs: 4_000,
      spareWorker: true,
      spareDelayMs: 0,
      workerFactory: (url, options) => {
        if (url.pathname.endsWith("/__karst/spare-entry.mjs"))
          spareRoots.push(dirname(dirname(fileURLToPath(url))));
        return nodeWorkerFactory(url, options);
      },
    });
    executors.push(executor);
    const strict = (tag: string) =>
      image({ helper: `"use strict-profile";\nexport function helper() { return "${tag}"; }\n` });
    const a = await image();
    const c = await strict("c");
    const d = await strict("d");
    await publish(executor, a);
    await expect(publish(executor, c, a)).resolves.toMatchObject({ kind: "created" });
    await vi.waitFor(() => expect(spareRoots).toHaveLength(1));
    await expect(
      readFile(join(spareRoots[0]!, "__karst", "nf-runtime.js"), "utf8"),
    ).resolves.toContain("warmServerAmbientGlobals");
    const { value: created, counts } = await observeWork(() => publish(executor, d, c));
    expect(created).toMatchObject({ kind: "created" });
    expect(
      (counts.get("server-host.spare.taken.ready") ?? 0) +
        (counts.get("server-host.spare.taken.booting") ?? 0),
    ).toBe(1);
    // The spare placed `package.json`, the `worker` group and the `nf` group.
    expect(counts.get("server-host.runtime-group.copied")).toBeUndefined();
    expect(counts.get("server-host.runtime-group.built")).toBeUndefined();
    await expect(call(executor, d, "hit")).resolves.toEqual({ visits: 1, helper: "d" });
  });

  it("holds a call that arrives while the update drains and runs it on the target", async () => {
    const { executor, workers } = await workersOf();
    const a = await image();
    const b = await image({ helper: helperOf("b") });
    await publish(executor, a);
    const prepared = await prepare(executor, b, a);
    const order: string[] = [];
    const slow = call(executor, a, "slow", [300]).then((value) => {
      order.push("slow");
      return value;
    });
    await started();
    const { value: publishing, counts } = await observeWork(async () => {
      const publication = prepared.publish().then((value) => {
        order.push("update");
        return value;
      });
      const held = call(executor, a, "hit").then((value) => {
        order.push("hit");
        return value;
      });
      return { publication: await publication, held: await held };
    });
    expect(publishing.publication.kind).toBe("updated");
    await expect(slow).resolves.toEqual({ visits: 1, helper: "a" });
    expect(publishing.held).toEqual({ visits: 2, helper: "b" });
    expect(order).toEqual(["slow", "update", "hit"]);
    expect(counts.get("server-host.interpreted-update.drain-needed")).toBe(1);
    expect(counts.get("server-host.interpreted-update.drain-timeout") ?? 0).toBe(0);
    expect(workers).toHaveLength(1);
  });

  it("a drain timeout starts an overlapping generation; the suspended call finishes on A", async () => {
    const { executor, workers } = await workersOf();
    const a = await image({ profile: shortDrain });
    const b = await image({ helper: helperOf("b"), profile: shortDrain });
    await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    const prepared = await prepare(executor, b, a);
    const suspended = call(executor, a, "slow", [900]);
    await started();
    const { value: fallback, counts } = await observeWork(() => prepared.publish());
    expect(fallback).toMatchObject({
      kind: "created",
      stateReset: {
        code: "KST_SERVER_STATE_RESET",
        fault: "system",
        reason: "drain-timeout",
        repair: {
          id: "accept-server-state-reset",
          params: {
            reason: "drain-timeout",
            previousRecordId: a.interpreted.recordId,
            nextRecordId: b.interpreted.recordId,
          },
        },
      },
    });
    expect(counts.get("server-host.interpreted-update.drain-timeout")).toBe(1);
    expect(counts.get("server-host.interpreted-update.fallback")).toBe(1);
    expect(workers).toHaveLength(2);
    await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
    await expect(suspended).resolves.toEqual({ visits: 2, helper: "a" });
    expect(executor.dispositionFor(b.imageId)).toMatchObject({
      kind: "created",
      stateReset: { reason: "drain-timeout" },
    });
    await executor.disposeVersion(a.imageId);
    await expect(call(executor, a, "hit")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 2, helper: "b" });
  });

  it("an initializer that throws reverts in place (KST_SERVER_MODULE_INIT_FAILED) and A keeps serving with its state", async () => {
    const { executor, workers } = await workersOf();
    const a = await image();
    const b = await image({
      helper:
        'const prefix: string = JSON.parse("init-boom");\nexport function helper() { return prefix + "b"; }\n',
    });
    await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    await expect(publish(executor, b, a)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_INIT_FAILED",
      fault: "user",
      reason: "initialization-threw",
      repair: {
        id: "fix-server-initializer",
        params: { reason: "initialization-threw", recordId: b.interpreted.recordId },
      },
    });
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
    expect(executor.dispositionFor(b.imageId)).toBeUndefined();
    expect(workers).toHaveLength(1);
    // The reverted candidate is gone: a later good target updates in place.
    const c = await image({ helper: helperOf("c") });
    await expect(publish(executor, c, a)).resolves.toMatchObject({ kind: "updated" });
    await expect(call(executor, c, "hit")).resolves.toEqual({ visits: 3, helper: "c" });
  });

  describe("a target the host refuses to install keeps A serving", () => {
    const AUTH_ENTRY = `${ENTRY}import { currentUser } from "karst/auth";
export function who() { return currentUser()?.id ?? null; }
`;
    const tamper = (
      interpreted: InterpretedServerRecord,
      rows: (
        bindings: InterpretedServerRecord["record"]["hostBindings"],
      ) => InterpretedServerRecord["record"]["hostBindings"],
    ): InterpretedServerRecord => ({
      ...interpreted,
      record: { ...interpreted.record, hostBindings: rows(interpreted.record.hostBindings) },
    });
    // Each refuses with its existing host qualification code.
    const cases = [
      [
        "an unbound library identity",
        "KST_INTERPRETER_EVALUATION_INVALID",
        (bindings: InterpretedServerRecord["record"]["hostBindings"]) =>
          bindings.map((row) => ({ ...row, installedLibraryId: `b3:${"0".repeat(64)}` })),
      ],
      ["a capability row the image lacks", "KST_EXECUTION_PROFILE_UNSUPPORTED", () => []],
    ] as const;
    for (const [mode, tools] of [
      ["in place", TOOLS],
      ["on a new generation", `${TOOLS}export const marker = 1;\n`],
    ] as const) {
      for (const [label, code, rows] of cases) {
        it(`${label}, ${mode}`, async () => {
          const { executor } = await workersOf();
          const a = await image({ entry: AUTH_ENTRY });
          const b = await image({ entry: AUTH_ENTRY, helper: helperOf("b"), tools });
          expect(b.interpreted.record.hostBindings.length).toBeGreaterThan(0);
          await publish(executor, a);
          await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
          await expect(publish(executor, b, a, tamper(b.interpreted, rows))).rejects.toMatchObject({
            code,
          });
          await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
          expect(executor.dispositionFor(b.imageId)).toBeUndefined();
        });
      }
    }
    // A strict record never updates in place, so this case has only the new-generation mode.
    it("a strict module calls a relaxed helper without a grant, on a new generation", async () => {
      const { executor } = await workersOf();
      const strictHelper =
        '"use strict-profile";\nimport { tag } from "./tag";\nexport function helper() { return tag(); }\n';
      const tagOf = (tag: string) => ({
        "app/tag.tsx": `export function tag() { return "${tag}"; }\n`,
      });
      const a = await image({ helper: strictHelper, extra: tagOf("a") });
      const b = await image({ helper: strictHelper, extra: tagOf("b") });
      expect(b.interpreted.record.callGrants).toEqual([
        expect.objectContaining({
          from: { modulePath: "app/helper.tsx", localName: "tag" },
          to: { modulePath: "app/tag.tsx", localName: "tag" },
        }),
      ]);
      await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      // The producer issues the grant; the tampered record withholds it from the host.
      const ungranted = { ...b.interpreted, record: { ...b.interpreted.record, callGrants: [] } };
      await expect(publish(executor, b, a, ungranted)).rejects.toMatchObject({
        code: "KST_EXECUTION_PROFILE_UNSUPPORTED",
        repair: { params: { reason: "unsupported-external-binding", kind: "strict-call-grant" } },
      });
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
      expect(executor.dispositionFor(b.imageId)).toBeUndefined();
    });
  });

  it("a target that adds a module and drops another updates in place: the added entry serves, the dropped one refuses", async () => {
    const { executor, workers } = await workersOf();
    const a = await image({
      extra: {
        "app/old.tsx":
          '"use server";\nlet n = 0;\nexport function oldHit() { n += 1; return "old:" + n; }\n',
      },
    });
    const b = await image({
      extra: {
        "app/extra.tsx":
          '"use server";\nlet n = 0;\nexport function extraHit() { n += 1; return "extra:" + n; }\n',
      },
    });
    const created = await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    await expect(call(executor, a, "oldHit")).resolves.toBe("old:1");
    const { value: updated, counts } = await observeWork(() => publish(executor, b, a));
    if (updated.kind === "none" || created.kind === "none")
      throw new Error("no interpreted generation");
    expect(updated).toMatchObject({ kind: "updated", instanceId: created.instanceId });
    expect(updated.stateReset).toBeUndefined();
    expect(updated.interpreterInstanceId).toBe(created.interpreterInstanceId);
    expect(counts.get("server-host.interpreted-update")).toBe(1);
    expect(workers).toHaveLength(1);
    // The retained entry module keeps its state; the added module's entry is callable.
    await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
    await expect(call(executor, b, "extraHit")).resolves.toBe("extra:1");
    // A page still on A calls the dropped entry: it refuses as a stale client and never runs.
    await expect(call(executor, a, "oldHit")).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
      reason: "unknown-server-reference",
    });
    await expect(call(executor, b, "extraHit")).resolves.toBe("extra:2");
  });

  it("an added module whose initializer throws reverts the module set in place (KST_SERVER_MODULE_INIT_FAILED); A keeps serving its dropped module", async () => {
    const { executor, workers } = await workersOf();
    const OLD =
      '"use server";\nlet n = 0;\nexport function oldHit() { n += 1; return "old:" + n; }\n';
    const extraOf = (start: string) =>
      `"use server";\nlet n: number = ${start};\nexport function extraHit() { n += 1; return "extra:" + n; }\n`;
    const a = await image({ extra: { "app/old.tsx": OLD } });
    const failing = await image({ extra: { "app/extra.tsx": extraOf('JSON.parse("init-boom")') } });
    await publish(executor, a);
    await expect(call(executor, a, "oldHit")).resolves.toBe("old:1");
    await expect(publish(executor, failing, a)).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_INIT_FAILED",
      reason: "initialization-threw",
      repair: { params: { recordId: failing.interpreted.recordId } },
    });
    expect(executor.dispositionFor(failing.imageId)).toBeUndefined();
    expect(workers).toHaveLength(1);
    // The dropped module did not retire and the added one is not served.
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    await expect(call(executor, a, "oldHit")).resolves.toBe("old:2");
    await expect(call(executor, failing, "extraHit")).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
    });
    // A later good target adds the module afresh.
    const good = await image({ extra: { "app/extra.tsx": extraOf("10") } });
    await expect(publish(executor, good, a)).resolves.toMatchObject({ kind: "updated" });
    await expect(call(executor, good, "extraHit")).resolves.toBe("extra:11");
    await expect(call(executor, good, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
  });

  // The shared updater's own refusals for a dropped module. Interpreted server code has no
  // ambient timers, so a dropped module reaches one only through a host call at load, which the
  // update guard records.
  for (const [label, old, reason, detail] of [
    [
      "declares a class",
      '"use server";\nclass Box { n = 0; }\nconst box = new Box();\nexport function oldHit() { box.n += 1; return box.n; }\n',
      "class-changed",
      "app/old.tsx#Box",
    ],
    [
      "started a timer at load",
      '"use server";\nimport { schedule } from "./helper";\nlet ticks = 0;\nschedule(() => { ticks += 1; }, 20);\nexport function oldHit() { return ticks; }\n',
      "module-state-written",
      "removed module app/old.tsx: app/old.tsx@0 calls host function every",
    ],
  ] as const) {
    it(`a dropped module that ${label} starts a new generation (${reason})`, async () => {
      const { executor, workers } = await workersOf();
      // The helper keeps its one external row (`every`) in both images.
      const tools = `${TOOLS}export function every(cb, ms) { setInterval(cb, ms); }\n`;
      const helper = (tag: string) =>
        `import { every } from "./tools";\nexport function schedule(cb: () => void, ms: number) { every(cb, ms); }\nexport function helper() { return schedule === undefined ? "" : "${tag}"; }\n`;
      const a = await image({ tools, helper: helper("a"), extra: { "app/old.tsx": old } });
      const b = await image({ tools, helper: helper("b") });
      await publish(executor, a);
      await expect(call(executor, a, "oldHit")).resolves.toEqual(expect.any(Number));
      await expect(publish(executor, b, a)).resolves.toMatchObject({
        kind: "created",
        stateReset: {
          code: "KST_SERVER_STATE_RESET",
          reason,
          repair: { params: { reason, detail } },
        },
      });
      expect(workers).toHaveLength(2);
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
    });
  }

  it("a changed class starts a new generation (class-changed): a module-scope instance serves the new method; an edit elsewhere stays in place", async () => {
    const { executor, workers } = await workersOf();
    const storeOf = (tag: string, label = "") => `export class Store {
  n = 0;
  add() { this.n += 1; return "${tag}" + this.n; }
}
const store = new Store();
export function label() { return "${label}"; }
export function helper() { return label() + store.add(); }
`;
    const a = await image({ helper: storeOf("a") });
    const b = await image({ helper: storeOf("b") });
    const c = await image({ helper: storeOf("b", "c:") });
    await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a1" });
    await expect(publish(executor, b, a)).resolves.toMatchObject({
      kind: "created",
      stateReset: {
        code: "KST_SERVER_STATE_RESET",
        reason: "class-changed",
        repair: { params: { reason: "class-changed", detail: "app/helper.tsx#Store" } },
      },
    });
    expect(workers).toHaveLength(2);
    await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b1" });
    // The class is unchanged: the instance and module state carry over.
    await expect(publish(executor, c, b)).resolves.toMatchObject({ kind: "updated" });
    expect(workers).toHaveLength(2);
    await expect(call(executor, c, "hit")).resolves.toEqual({ visits: 2, helper: "c:b2" });
  });

  it("a changed strict module starts a new generation with a coded reset (strict-record)", async () => {
    const { executor, workers } = await workersOf();
    const strictHelper = (tag: string) =>
      `"use strict-profile";\nexport function helper() { return "${tag}"; }\n`;
    const a = await image({ helper: strictHelper("a") });
    const b = await image({ helper: strictHelper("b") });
    expect(
      a.interpreted.units.some((unit) => (unit as { profile?: string }).profile === "strict"),
    ).toBe(true);
    await publish(executor, a);
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    await expect(publish(executor, b, a)).resolves.toMatchObject({
      kind: "created",
      stateReset: { code: "KST_SERVER_STATE_RESET", reason: "strict-record" },
    });
    expect(workers).toHaveLength(2);
    await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
  });

  it("an ESM-only edit installs a new generation from retained units; nothing travels", async () => {
    const { executor, workers } = await workersOf();
    const a = await image();
    const b = await image({
      tools:
        '"use esm";\nexport function settle(ms) { return new Promise((resolve) => setTimeout(() => resolve(undefined), ms)); }\n',
    });
    expect(b.interpreted.recordId).toBe(a.interpreted.recordId);
    const store = new InterpretedUnitStore();
    store.put(
      a.interpreted.recordId,
      a.interpreted.record,
      new Map(
        a.interpreted.record.units.map((row, index) => [row.unitId, a.interpreted.units[index]]),
      ),
    );
    store.bind(a.imageId, a.interpreted.recordId);
    await publish(executor, a, undefined, store.installable(a.interpreted.recordId));
    await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    const bytes = encodeIssuedServerSuccessor({
      recordId: b.interpreted.recordId,
      basis: a.interpreted.recordId,
      binding: {
        kind: "server",
        sourceReleaseImageId: b.imageId,
        acceptedSelector: {
          acceptedRevisionId: `apr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
          acceptedRecordId: `aprr3_b3:${"2".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
        },
      } as Parameters<typeof encodeIssuedServerSuccessor>[0]["binding"],
    });
    expect(parseServerSuccessor(bytes).units.size).toBe(0);
    const { counts } = await observeWork(async () =>
      admitServerSuccessor({
        store,
        bytes,
        runningRecordId: a.interpreted.recordId,
        reason: "application",
        expected: { sourceReleaseImageId: b.imageId, recordId: b.interpreted.recordId },
      }),
    );
    expect(counts.get("server-host.interpreted-install.units-from-retained")).toBe(
      a.interpreted.record.units.length,
    );
    const created = await publish(executor, b, a, store.installable(b.interpreted.recordId));
    expect(created).toMatchObject({
      kind: "created",
      stateReset: { code: "KST_SERVER_STATE_RESET", reason: "execution-image-changed" },
    });
    expect(workers).toHaveLength(2);
    await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
  });

  it("a held call whose route the target no longer serves refuses as a stale client (KST_SERVER_OPERATION_IDENTITY_REFUSED) and never runs", async () => {
    const { executor } = await workersOf();
    const a = await image();
    // Editing the entry module renames its routes (`nf:decl:<export>@<module NF id>`).
    const b = await image({
      entry: ENTRY.replace(
        "helper: helper() }; }\nexport async",
        "helper: helper(), edited: true }; }\nexport async",
      ),
    });
    expect(b.routeId("hit")).not.toBe(a.routeId("hit"));
    await publish(executor, a);
    const prepared = await prepare(executor, b, a);
    const slow = call(executor, a, "slow", [200]);
    await started();
    const publication = prepared.publish();
    const stale = call(executor, a, "hit");
    await expect(publication).resolves.toMatchObject({ kind: "updated" });
    await expect(slow).resolves.toEqual({ visits: 1, helper: "a" });
    await expect(stale).rejects.toMatchObject({
      code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
      fault: "user",
      reason: "unknown-server-reference",
      repair: { id: "use-opaque-operation-ref", params: { reason: "unknown-server-reference" } },
    });
    // The stale call never ran: B's next call sees the state the slow call left.
    await expect(call(executor, b, "hit")).resolves.toEqual({
      visits: 2,
      helper: "a",
      edited: true,
    });
  });

  describe("early preparation of an interpreted successor", () => {
    const prepareEarly = (executor: ModuleExecutor, target: Image, predecessor: Image) =>
      executor.prepareEarly(
        target.imageId,
        target.artifact.serverModules,
        target.artifact.routes,
        target.artifact.serverPackages ?? [],
        target.artifact.v,
        target.selected,
        predecessor.imageId,
        target.interpreted,
      );
    const publishWith = async (
      executor: ModuleExecutor,
      target: Image,
      predecessor: Image,
      early: Parameters<ModuleExecutor["prepareVersion"]>[9],
    ) =>
      (
        await executor.prepareVersion(...args(target), predecessor.imageId, "activate", early)
      ).publish();

    it("holds a record for a holder without moving latest(), and its release drops it", () => {
      const store = new InterpretedUnitStore();
      const unitsOf = (target: InterpretedServerRecord) =>
        new Map(target.record.units.map((row, index) => [row.unitId, target.units[index]]));
      return Promise.all([image(), image({ helper: helperOf("b") })]).then(([a, b]) => {
        store.put(a.interpreted.recordId, a.interpreted.record, unitsOf(a.interpreted));
        store.bind(a.imageId, a.interpreted.recordId);
        store.hold("early:1", b.interpreted.recordId, b.interpreted.record, unitsOf(b.interpreted));
        expect(store.latest()).toBe(a.interpreted.recordId);
        expect(store.recordOfImage(a.imageId)).toBe(a.interpreted.recordId);
        expect(store.installable(b.interpreted.recordId)?.units).toEqual(b.interpreted.units);
        store.release("early:1");
        expect(store.record(b.interpreted.recordId)).toBeUndefined();
        expect(store.latest()).toBe(a.interpreted.recordId);
        expect(store.installable(a.interpreted.recordId)?.units).toEqual(a.interpreted.units);
      });
    });

    it("an early-prepared update applies with the late one's disposition, instance and state", async () => {
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      const run = async (early: boolean) => {
        const { executor, workers } = await workersOf();
        const created = await publish(executor, a);
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        const prepared = early ? await prepareEarly(executor, b, a) : undefined;
        if (early)
          expect(prepared).toMatchObject({ imageKey: b.imageId, predecessorKey: a.imageId });
        // Prepared, nothing applied: A serves its own record with its state.
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
        const { value: updated, counts } = await observeWork(() =>
          publishWith(executor, b, a, prepared),
        );
        await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 3, helper: "b" });
        expect(workers).toHaveLength(1);
        return { created, updated, counts };
      };
      const late = await run(false);
      const early = await run(true);
      // Equal but for the interpreter instance id, a random id per instance: each kept its own.
      const { interpreterInstanceId: _late, ...lateRest } = late.updated as {
        [key: string]: unknown;
      };
      const { interpreterInstanceId: _early, ...earlyRest } = early.updated as {
        [key: string]: unknown;
      };
      expect(earlyRest).toEqual(lateRest);
      expect(early.updated).toMatchObject({ kind: "updated" });
      for (const { created, updated } of [late, early]) {
        if (updated.kind === "none" || created.kind === "none")
          throw new Error("no interpreted generation");
        expect(updated.instanceId).toBe(created.instanceId);
        expect(updated.interpreterInstanceId).toBe(created.interpreterInstanceId);
      }
      // The update's prepare ran before the activation, which only adopted, drained and applied.
      expect(late.counts.get("server-host.interpreted-install.posted-units")).toBe(1);
      expect(early.counts.get("server-host.interpreted-install.posted-units")).toBeUndefined();
      expect(early.counts.get("server-host.early.adopted")).toBe(1);
      expect(early.counts.get("server-host.interpreted-update")).toBe(1);
    });

    it("an update the predecessor's record changed under takes the late path", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      const c = await image({ helper: helperOf("c") });
      await publish(executor, a);
      const prepared = await prepareEarly(executor, b, a);
      // C updates A's instance in place first: B's early update ends unadopted.
      const { value: viaC, counts } = await observeWork(() => publish(executor, c, a));
      expect(viaC).toMatchObject({ kind: "updated" });
      expect(counts.get("server-host.early.discarded.superseded")).toBe(1);
      await expect(call(executor, c, "hit")).resolves.toEqual({ visits: 1, helper: "c" });
      const { value: viaB, counts: late } = await observeWork(() =>
        publishWith(executor, b, c, prepared),
      );
      expect(viaB).toMatchObject({ kind: "updated" });
      expect(late.get("server-host.early.adopted")).toBeUndefined();
      expect(late.get("server-host.interpreted-install.posted-units")).toBe(1);
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 2, helper: "b" });
      expect(workers).toHaveLength(1);
    });

    it("an activation that decides while an early update still prepares waits for it and updates in place", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      const c = await image({ helper: helperOf("c") });
      await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      // C's early update is not awaited: its prepare holds A's Worker when B's activation decides.
      const preparing = prepareEarly(executor, c, a);
      const { value: viaB, counts } = await observeWork(() => publish(executor, b, a));
      expect(viaB).toMatchObject({ kind: "updated" });
      expect(viaB).not.toHaveProperty("stateReset");
      expect(counts.get("server-host.early.discarded.superseded")).toBe(1);
      await expect(preparing).resolves.toMatchObject({ imageKey: c.imageId });
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 2, helper: "b" });
      expect(workers).toHaveLength(1);
    });

    it("an early update that arrives while an activation clears the others is not prepared, so the activation decides", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      const c = await image({ helper: helperOf("c") });
      const d = await image({ helper: helperOf("d") });
      await publish(executor, a);
      // Each discard of an unadopted update starts another early update of A once A's candidate is
      // cleared (a microtask after the count), as a stream of saves would. Capped at 6 so the case
      // ends either way; without the bound each one makes B's activation wait and discard again.
      const arriving: Promise<unknown>[] = [];
      const counts = new Map<string, number>();
      (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1 = {
        count: (name: string, amount: number) => {
          counts.set(name, (counts.get(name) ?? 0) + amount);
          if (name === "server-host.early.discarded.superseded" && arriving.length < 6) {
            const next = arriving.length % 2 === 0 ? d : c;
            queueMicrotask(() => arriving.push(prepareEarly(executor, next, a)));
          }
        },
        span: () => {},
        mark: () => {},
      };
      try {
        const preparing = prepareEarly(executor, c, a);
        const viaB = await publish(executor, b, a);
        expect(viaB).toMatchObject({ kind: "updated" });
        expect(viaB).not.toHaveProperty("stateReset");
        await expect(preparing).resolves.toMatchObject({ imageKey: c.imageId });
        expect(await Promise.all(arriving)).toEqual([undefined]);
      } finally {
        delete (globalThis as { __karstWorkSinkV1?: unknown }).__karstWorkSinkV1;
      }
      expect(counts.get("server-host.early.discarded.superseded")).toBe(1);
      expect(counts.get("server-host.early.skipped.deciding")).toBe(1);
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
      expect(workers).toHaveLength(1);
    });

    it("a strict record boots its new generation early, and its activation adopts it", async () => {
      const { executor, workers } = await workersOf();
      const strictHelper = (tag: string) =>
        `"use strict-profile";\nexport function helper() { return "${tag}"; }\n`;
      const a = await image({ helper: strictHelper("a") });
      const b = await image({ helper: strictHelper("b") });
      await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      const prepared = await prepareEarly(executor, b, a);
      // W1 started; A still serves.
      expect(workers).toHaveLength(2);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
      const { value: created, counts } = await observeWork(() =>
        publishWith(executor, b, a, prepared),
      );
      expect(created).toMatchObject({
        kind: "created",
        stateReset: { code: "KST_SERVER_STATE_RESET", reason: "strict-record" },
      });
      expect(counts.get("server-host.early.adopted")).toBe(1);
      expect(workers).toHaveLength(2);
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
    });

    it("an update the Worker refuses boots its new generation early, and the activation's own refusal adopts it", async () => {
      const { executor, workers } = await workersOf();
      // B drops a module that declares a class: the shared updater refuses (class-changed).
      const a = await image({
        extra: {
          "app/old.tsx":
            '"use server";\nclass Box { n = 0; }\nconst box = new Box();\nexport function oldHit() { box.n += 1; return box.n; }\n',
        },
      });
      const b = await image({ helper: helperOf("b") });
      await publish(executor, a);
      const prepared = await prepareEarly(executor, b, a);
      expect(workers).toHaveLength(2);
      const { value: created, counts } = await observeWork(() =>
        publishWith(executor, b, a, prepared),
      );
      expect(created).toMatchObject({
        kind: "created",
        stateReset: { code: "KST_SERVER_STATE_RESET", reason: "class-changed" },
      });
      expect(counts.get("server-host.early.adopted")).toBe(1);
      expect(workers).toHaveLength(2);
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
    });

    it("a discarded early update leaves the predecessor's instance free to update in place", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      await publish(executor, a);
      const prepared = await prepareEarly(executor, b, a);
      await prepared!.discard("refused");
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 2, helper: "b" });
      expect(workers).toHaveLength(1);
    });
  });
  describe("provisional update (server previews)", () => {
    let previews = 0;
    /** Prepare `target` as a provisional update of the generation serving `saved`. */
    const prepareProvisional = async (
      executor: ModuleExecutor,
      target: Image,
      saved: Image,
      onEnded: (key: string, reason: string, imageKey?: string) => void = () => {},
    ) => {
      previews += 1;
      const key = `preview:1:${previews}`;
      const prepared = await executor.prepareProvisional({
        provisionalKey: key,
        savedKey: saved.imageId,
        savedRecordId: saved.interpreted.recordId,
        serverModules: target.artifact.serverModules,
        routes: target.artifact.routes,
        serverPackages: target.artifact.serverPackages ?? [],
        logicalVersion: target.artifact.v,
        interpreted: target.interpreted,
        selectedArtifact: target.selected,
        fallback: {
          serverModules: saved.artifact.serverModules,
          routes: saved.artifact.routes,
          serverPackages: saved.artifact.serverPackages ?? [],
          logicalVersion: saved.artifact.v,
          interpreted: saved.interpreted,
          selectedArtifact: saved.selected,
        },
        onEnded,
      });
      return { key, prepared };
    };
    /** Apply `target` provisionally over `saved`; answers its key. */
    const applied = async (
      executor: ModuleExecutor,
      target: Image,
      saved: Image,
      onEnded?: (key: string, reason: string, imageKey?: string) => void,
    ) => {
      const { key, prepared } = await prepareProvisional(executor, target, saved, onEnded);
      if ("refused" in prepared) throw new Error(`refused: ${JSON.stringify(prepared)}`);
      await expect(prepared.apply()).resolves.toBe("applied");
      return key;
    };
    /** A call to `target`'s route admitted under the alias `key`. */
    const callAs = (
      executor: ModuleExecutor,
      key: string,
      target: Image,
      path: string,
      callArgs: readonly unknown[] = [],
    ) => executor.invoke(key, target.routeId(path), callArgs, linkedRequest(`preview:${path}`));
    const STALE = { code: "KST_SERVER_OPERATION_IDENTITY_REFUSED" };
    const settled = <T>(promise: Promise<T>) =>
      promise.then(
        (value) => ({ value }) as const,
        (error: unknown) => ({ error }) as const,
      );

    it("an abort held behind a running call drains it, then restores the saved record", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      const key = await applied(executor, b, a);
      // An applied key ends through its abort, not through disposal.
      await expect(executor.disposeVersion(key)).rejects.toThrow(/abortProvisional/u);
      await expect(callAs(executor, key, b, "hit")).resolves.toEqual({ visits: 2, helper: "b" });
      const order: string[] = [];
      const slow = callAs(executor, key, b, "slow", [300]).then((value) => {
        order.push("slow");
        return value;
      });
      await started();
      const { value: outcome, counts } = await observeWork(() =>
        executor.abortProvisional(key).then((value) => {
          order.push("abort");
          return value;
        }),
      );
      expect(outcome).toEqual({ kind: "aborted" });
      await expect(slow).resolves.toEqual({ visits: 3, helper: "b" });
      expect(order).toEqual(["slow", "abort"]);
      expect(counts.get("server-host.preview.drain-needed")).toBe(1);
      expect(counts.get("server-host.preview.aborted")).toBe(1);
      // The saved record runs again; an unchanged declaration kept what the preview's calls wrote.
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 4, helper: "a" });
      expect(workers).toHaveLength(1);
      // An unknown or already aborted key is a no-op.
      await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
      await expect(executor.abortProvisional("preview:9:9")).resolves.toEqual({ kind: "aborted" });
    });

    it("an abort whose drain times out takes a new generation of the saved image with KST_SERVER_STATE_RESET drain-timeout and its counted reason; the old Worker's other aliases refuse KST_SERVER_MODULE_UNAVAILABLE; the abort's caller gets the outcome and onEnded does not fire", async () => {
      const { executor, workers } = await workersOf();
      const a0 = await image({ helper: helperOf("a0"), profile: shortDrain });
      const a = await image({ profile: shortDrain });
      const b = await image({ helper: helperOf("b"), profile: shortDrain });
      await publish(executor, a0);
      await expect(publish(executor, a, a0)).resolves.toMatchObject({ kind: "updated" });
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      const ended = vi.fn();
      const key = await applied(executor, b, a, ended);
      const suspended = callAs(executor, key, b, "slow", [900]);
      await started();
      const { value: outcome, counts } = await observeWork(() => executor.abortProvisional(key));
      expect(outcome).toMatchObject({
        kind: "fallback",
        reason: "drain-timeout",
        disposition: {
          kind: "created",
          stateReset: {
            code: "KST_SERVER_STATE_RESET",
            reason: "drain-timeout",
            repair: {
              params: {
                previousRecordId: b.interpreted.recordId,
                nextRecordId: a.interpreted.recordId,
                detail: expect.stringContaining(`the preview ${key}`),
              },
            },
          },
        },
      });
      expect(counts.get("server-host.preview.abort.fallback.drain-timeout")).toBe(1);
      expect(ended).not.toHaveBeenCalled();
      // The call it outlived ended on the old generation before it was terminated.
      await expect(suspended).resolves.toEqual({ visits: 2, helper: "b" });
      expect(workers).toHaveLength(2);
      await expect(call(executor, a0, "hit")).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: { params: { reason: "disposing" } },
      });
      await expect(callAs(executor, key, b, "hit")).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: { params: { reason: "disposing" } },
      });
      // The saved image runs on the new generation, its state fresh.
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    });

    it("a call admitted under the provisional key after the abort refuses KST_SERVER_OPERATION_IDENTITY_REFUSED; one held by the abort's hold refuses the same way", async () => {
      let abortPosted!: () => void;
      const posted = new Promise<void>((resolve) => {
        abortPosted = resolve;
      });
      const executor = await makeExecutor({
        deadlineMs: 4_000,
        workerFactory: tappedWorkerFactory((message) => {
          if (message.type !== "interpreted-abort") return "pass";
          abortPosted();
          return { delayMs: 100 };
        }),
      });
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      await publish(executor, a);
      const key = await applied(executor, b, a);
      await expect(callAs(executor, key, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
      const aborting = executor.abortProvisional(key);
      await posted;
      const held = callAs(executor, key, b, "hit");
      await expect(aborting).resolves.toEqual({ kind: "aborted" });
      await expect(held).rejects.toMatchObject(STALE);
      await expect(callAs(executor, key, b, "hit")).rejects.toMatchObject(STALE);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
      // Disposing the key leaves the saved image serving.
      await executor.disposeVersion(key);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 3, helper: "a" });
    });

    it("a saved-alias call during an interpreted-only preview whose route authority is unchanged refuses KST_SERVER_OPERATION_IDENTITY_REFUSED and runs nothing; one held by the apply's hold refuses the same way; one held by the abort's hold runs on the saved record", async () => {
      const { executor } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      // The preview changes only a body: every route keeps its authority.
      expect(interpretedRouteOf(b.artifact, "hit").handler.id).toBe(a.routeId("hit"));
      await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      // A call running when the apply starts is drained on the saved record; one that arrives
      // during the drain waits in the hold and then refuses.
      const { key, prepared } = await prepareProvisional(executor, b, a);
      if ("refused" in prepared) throw new Error("refused");
      const running = call(executor, a, "slow", [300]);
      await started();
      const { value: applying, counts } = await observeWork(async () => {
        const apply = prepared.apply();
        const held = settled(call(executor, a, "hit"));
        return { apply: await apply, held: await held };
      });
      expect(applying.apply).toBe("applied");
      await expect(running).resolves.toEqual({ visits: 2, helper: "a" });
      expect(applying.held).toMatchObject({ error: STALE });
      expect(counts.get("server-host.preview.saved-alias-refused")).toBe(1);
      await expect(call(executor, a, "hit")).rejects.toMatchObject(STALE);
      // Neither refused call ran: the next count is the drained call's plus one.
      await expect(callAs(executor, key, b, "hit")).resolves.toEqual({ visits: 3, helper: "b" });
      const slow = callAs(executor, key, b, "slow", [300]);
      await started();
      const aborting = executor.abortProvisional(key);
      const heldByAbort = call(executor, a, "hit");
      await expect(aborting).resolves.toEqual({ kind: "aborted" });
      await expect(slow).resolves.toEqual({ visits: 4, helper: "b" });
      await expect(heldByAbort).resolves.toEqual({ visits: 5, helper: "a" });
    });

    it("an activation during a preview aborts it first, then updates in place", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      const c = await image({ helper: helperOf("c") });
      const created = await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      const ended = vi.fn();
      const key = await applied(executor, b, a, ended);
      const updated = await publish(executor, c, a);
      if (created.kind === "none" || updated.kind === "none") throw new Error("no generation");
      expect(updated).toMatchObject({ kind: "updated", instanceId: created.instanceId });
      expect(updated.interpreterInstanceId).toBe(created.interpreterInstanceId);
      expect(updated.stateReset).toBeUndefined();
      expect(ended.mock.calls).toEqual([[key, "activation", c.imageId]]);
      expect(workers).toHaveLength(1);
      await expect(call(executor, c, "hit")).resolves.toEqual({ visits: 2, helper: "c" });
      await expect(callAs(executor, key, b, "hit")).rejects.toMatchObject(STALE);
      // The host's later abort of the ended key is a no-op.
      await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
      expect(ended).toHaveBeenCalledTimes(1);
    });

    it("an activation whose abort-first cannot drain takes a new generation with KST_SERVER_STATE_RESET drain-timeout and reports onEnded(activation) once", async () => {
      const { executor, workers } = await workersOf();
      const a = await image({ profile: shortDrain });
      const b = await image({ helper: helperOf("b"), profile: shortDrain });
      const c = await image({ helper: helperOf("c"), profile: shortDrain });
      await publish(executor, a);
      const ended = vi.fn();
      const key = await applied(executor, b, a, ended);
      const suspended = callAs(executor, key, b, "slow", [900]);
      await started();
      const { value: created, counts } = await observeWork(() => publish(executor, c, a));
      expect(created).toMatchObject({
        kind: "created",
        stateReset: {
          code: "KST_SERVER_STATE_RESET",
          reason: "drain-timeout",
          repair: {
            params: {
              previousRecordId: b.interpreted.recordId,
              nextRecordId: c.interpreted.recordId,
              detail: expect.stringContaining(`the preview ${key}`),
            },
          },
        },
      });
      expect(counts.get("server-host.preview.abort.fallback.drain-timeout")).toBe(1);
      expect(ended.mock.calls).toEqual([[key, "activation", c.imageId]]);
      expect(workers).toHaveLength(2);
      await expect(call(executor, c, "hit")).resolves.toEqual({ visits: 1, helper: "c" });
      // The old generation retires in the background; the call it outlived ends there.
      await expect(suspended).resolves.toEqual({ visits: 1, helper: "b" });
      await expect(call(executor, a, "hit")).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: { params: { reason: "disposing" } },
      });
      await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
      expect(ended).toHaveBeenCalledTimes(1);
    });

    it("an activation between a preview's prepare and its apply supersedes it: the save updates in place and the apply refuses predecessor-busy", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      const c = await image({ helper: helperOf("c") });
      const created = await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      const ended = vi.fn();
      const { key, prepared } = await prepareProvisional(executor, b, a, ended);
      if ("refused" in prepared) throw new Error("refused");
      const updated = await publish(executor, c, a);
      if (created.kind === "none") throw new Error("no generation");
      expect(updated).toMatchObject({ kind: "updated", instanceId: created.instanceId });
      expect(workers).toHaveLength(1);
      const { value: refusal, counts } = await observeWork(() => prepared.apply());
      expect(refusal).toMatchObject({ refused: true, reason: "predecessor-busy" });
      expect(counts.get("server-host.preview.refused.predecessor-busy")).toBe(1);
      expect(ended).not.toHaveBeenCalled();
      await expect(call(executor, c, "hit")).resolves.toEqual({ visits: 2, helper: "c" });
      await expect(callAs(executor, key, b, "hit")).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
      });
    });

    it("an activation during a preview prepare's Worker round trip waits for it, discards it and updates in place", async () => {
      let armed = false;
      const workers: string[] = [];
      const executor = await makeExecutor({
        deadlineMs: 4_000,
        onWorkerCreated: (id) => workers.push(id),
        workerFactory: tappedWorkerFactory((message) => {
          if (!armed || message.type !== "interpreted-install") return "pass";
          armed = false;
          return { delayMs: 200 };
        }),
      });
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      const c = await image({ helper: helperOf("c") });
      const created = await publish(executor, a);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      armed = true;
      const preparing = prepareProvisional(executor, b, a);
      const updated = await publish(executor, c, a);
      if (created.kind === "none") throw new Error("no generation");
      expect(updated).toMatchObject({ kind: "updated", instanceId: created.instanceId });
      expect((await preparing).prepared).toMatchObject({
        refused: true,
        reason: "predecessor-busy",
      });
      expect(workers).toHaveLength(1);
      await expect(call(executor, c, "hit")).resolves.toEqual({ visits: 2, helper: "c" });
    });

    it("an abort that falls back answers once the saved image's new generation serves, before the old generation's disposal settles", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const removed: string[] = [];
      const executor = await makeExecutor({
        deadlineMs: 4_000,
        removeGeneration: async (moduleRoot) => {
          await gate;
          removed.push(moduleRoot);
        },
      });
      const a = await image({ profile: shortDrain });
      const b = await image({ helper: helperOf("b"), profile: shortDrain });
      await publish(executor, a);
      const key = await applied(executor, b, a);
      const suspended = settled(callAs(executor, key, b, "slow", [900]));
      await started();
      const answered = await Promise.race([
        executor.abortProvisional(key),
        new Promise((resolve) => setTimeout(() => resolve("waited for the old disposal"), 3_000)),
      ]);
      expect(answered).toMatchObject({ kind: "fallback", reason: "drain-timeout" });
      // The old generation's retirement is still gated; the saved image already serves anew.
      expect(removed).toEqual([]);
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      release();
      await suspended;
      await expect(executor.disposeVersion(key)).resolves.toBeUndefined();
      expect(removed).toHaveLength(1);
    });

    it("a warm reuse of the saved image during a preview aliases the saved execution: its calls refuse KST_SERVER_OPERATION_IDENTITY_REFUSED until the abort, then run on the saved record", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      await publish(executor, a);
      const key = await applied(executor, b, a);
      const warmKey = `${a.imageId}:warm`;
      const warmed = await (
        await executor.prepareVersion(
          warmKey,
          a.artifact.serverModules,
          a.artifact.routes,
          a.artifact.serverPackages ?? [],
          a.artifact.v,
          a.interpreted,
          a.selected,
          a.imageId,
          "warm",
        )
      ).publish();
      expect(warmed).toMatchObject({ kind: "reused" });
      expect(workers).toHaveLength(1);
      const warmCall = () =>
        executor.invoke(warmKey, a.routeId("hit"), [], linkedRequest("continuity:warm"));
      await expect(warmCall()).rejects.toMatchObject(STALE);
      await expect(callAs(executor, key, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
      await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
      await expect(warmCall()).resolves.toEqual({ visits: 2, helper: "a" });
    });

    it("a Worker crash while a provisional is applied fires onEnded(key, worker-lost)", async () => {
      let crash: (() => void) | undefined;
      const executor = await makeExecutor({
        deadlineMs: 4_000,
        workerFactory: tappedWorkerFactory((_message, worker) => {
          crash = worker.terminate;
          return "pass";
        }),
      });
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      await publish(executor, a);
      const ended = vi.fn();
      const key = await applied(executor, b, a, ended);
      crash!();
      await vi.waitFor(() => expect(ended.mock.calls).toEqual([[key, "worker-lost"]]));
      await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
      await expect(call(executor, a, "hit")).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
      });
      // The next activation builds a generation as after any crash.
      await expect(publish(executor, a)).resolves.toMatchObject({ kind: "created" });
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      expect(ended).toHaveBeenCalledTimes(1);
    });

    it("a warm materialization during a preview does not reuse the provisional record", async () => {
      const { executor, workers } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      await publish(executor, a);
      const key = await applied(executor, b, a);
      const warmed = await (await executor.prepareVersion(...args(b), a.imageId, "warm")).publish();
      expect(warmed).toMatchObject({
        kind: "created",
        stateReset: { reason: "warmed-generation" },
      });
      expect(workers).toHaveLength(2);
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
      await expect(callAs(executor, key, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
      await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
    });

    it("a preview prepare while a save's early candidate is held refuses predecessor-busy at once", async () => {
      const { executor } = await workersOf();
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      const c = await image({ helper: helperOf("c") });
      await publish(executor, a);
      const early = await executor.prepareEarly(
        c.imageId,
        c.artifact.serverModules,
        c.artifact.routes,
        c.artifact.serverPackages ?? [],
        c.artifact.v,
        c.selected,
        a.imageId,
        c.interpreted,
      );
      expect(early).toBeDefined();
      const { value, counts } = await observeWork(() => prepareProvisional(executor, b, a));
      expect(value.prepared).toMatchObject({ refused: true, reason: "predecessor-busy" });
      expect(counts.get("server-host.preview.refused.predecessor-busy")).toBe(1);
      expect(counts.get("server-host.interpreted-install.posted-units")).toBeUndefined();
      // The early candidate is untouched: the save adopts it.
      await expect(
        (await executor.prepareVersion(...args(c), a.imageId, "activate", early)).publish(),
      ).resolves.toMatchObject({ kind: "updated" });
    });

    it("a preview prepared while an activation builds a new generation from the same predecessor refuses predecessor-busy", async () => {
      const { executor, workers } = await workersOf();
      const strictHelper = (tag: string) =>
        `"use strict-profile";\nexport function helper() { return "${tag}"; }\n`;
      const a = await image({ helper: strictHelper("a") });
      const c = await image({ helper: strictHelper("c") });
      // Not busy, this preview would refuse as not in place (strict-record).
      const p = await image({ helper: strictHelper("p") });
      await publish(executor, a);
      const activation = publish(executor, c, a);
      // Decided: its new Worker is starting.
      await vi.waitFor(() => expect(workers.length).toBeGreaterThanOrEqual(2));
      const { value, counts } = await observeWork(() => prepareProvisional(executor, p, a));
      expect(value.prepared).toMatchObject({ refused: true, reason: "predecessor-busy" });
      expect(counts.get("server-host.preview.refused.predecessor-busy")).toBe(1);
      await expect(activation).resolves.toMatchObject({
        kind: "created",
        stateReset: { reason: "strict-record" },
      });
    });

    it("disposing the saved image while the apply's answer is held makes apply() answer predecessor-retired", async () => {
      let applyPosted!: () => void;
      const posted = new Promise<void>((resolve) => {
        applyPosted = resolve;
      });
      const executor = await makeExecutor({
        deadlineMs: 4_000,
        workerFactory: tappedWorkerFactory((message) => {
          if (message.type !== "interpreted-apply") return "pass";
          applyPosted();
          return { delayMs: 300 };
        }),
      });
      const a = await image();
      const b = await image({ helper: helperOf("b") });
      await publish(executor, a);
      const { prepared } = await prepareProvisional(executor, b, a);
      if ("refused" in prepared) throw new Error(`refused: ${JSON.stringify(prepared)}`);
      const applying = prepared.apply();
      await posted;
      const disposing = executor.disposeVersion(a.imageId);
      await expect(applying).resolves.toMatchObject({
        refused: true,
        reason: "predecessor-retired",
      });
      await disposing;
      await expect(call(executor, a, "hit")).rejects.toMatchObject({
        code: "KST_SERVER_MODULE_UNAVAILABLE",
      });
    });

    describe("programs during a server preview", () => {
      const SCHEMA =
        'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" } });\n';
      /** The program's revision: its module evaluation counts to `steps`. */
      const PROGRAM = (steps: number) => `import { createMany } from "karst/db";
import { settle } from "../../app/tools";
function spin(n: number): number { let i = 0; while (i < n) i = i + 1; return i; }
const spun = spin(${steps});
let ticks = 0;
export function tick() { "use server"; ticks = ticks + 1; return [ticks, spun]; }
export async function writeThenWait(ms: number) { "use server"; await createMany({ collection: "task", data: [{ title: "partial" }] }); await settle(ms); return "done"; }
`;
      const PREVIEW_HOLDS = {
        code: "KST_PREVIEW_BLOCKS_DATA_ACCESS",
        fault: "user",
        repair: { id: "retry-after", params: { reason: "preview-in-progress", use: "program" } },
      };
      /** An image with a collection; previews of `b` over `a` drain within 300 ms. */
      const imageOf = (tag: string) =>
        image({
          helper: helperOf(tag),
          extra: { "app/schema.ts": SCHEMA },
          profile: shortDrain,
        });
      const programOf = (source: Image, steps: number, revision: string, activationId?: string) =>
        programServerSuccessor({
          selected: source.selected,
          appFiles: [
            { path: "app/linked.tsx", source: ENTRY },
            { path: "app/helper.tsx", source: helperOf("a") },
            { path: "app/tools.tsx", source: TOOLS },
            { path: "app/schema.ts", source: SCHEMA },
          ],
          programPath: "karst-programs/tasks/Main.tsx",
          programSource: PROGRAM(steps),
          live: [],
          programRevisionId: `mpr1_b3:${revision.repeat(32)}`,
          // Fuel for a count that only a cancel ends.
          profile: {
            ...PROGRAM_SERVER_PROFILE,
            activationResources: {
              ...PROGRAM_SERVER_PROFILE.activationResources,
              fuel: 1_000_000_000_000,
            },
          },
          ...(activationId === undefined ? {} : { activationId }),
        });
      type Program = Awaited<ReturnType<typeof programOf>>;
      const tick = (executor: ModuleExecutor, program: Program) =>
        executor.invokeProgram(program.binding.activationId, program.entries.get("tick")!, [], {
          nowMs: PINNED_NOW_MS,
        });

      it("a preview applies and aborts while a program is live; during it a program invocation, a native query source call, an activation and an update refuse KST_PREVIEW_BLOCKS_DATA_ACCESS program and run nothing, and the refused activation spends no id; after the abort the same id activates and the program runs on with its cells unchanged", async () => {
        const { executor } = await workersOf();
        const a = await imageOf("a");
        const b = await imageOf("b");
        await publish(executor, a);
        const r = await programOf(a, 0, "a");
        await executor.activateProgram(r.bytes);
        await expect(tick(executor, r)).resolves.toMatchObject({ value: [1, 0] });
        const t = await programOf(a, 1, "b", r.binding.activationId);
        const other = await programOf(a, 0, "c");
        const key = await applied(executor, b, a);
        let ran = false;
        const { value: refusals, counts } = await observeWork(async () => [
          await settled(tick(executor, r)),
          await settled(
            executor.invokeProgramNativeQuery(
              r.binding.activationId,
              `b3:${"0".repeat(32)}`,
              [],
              { nowMs: PINNED_NOW_MS },
              async () => {
                ran = true;
                return 1;
              },
            ),
          ),
          await settled(executor.activateProgram(other.bytes)),
          await settled(executor.updateProgram(updateOf(t, r))),
        ]);
        for (const refusal of refusals) expect(refusal).toMatchObject({ error: PREVIEW_HOLDS });
        expect(ran).toBe(false);
        expect(counts.get("server-host.preview.program.refused")).toBe(4);
        expect(counts.get("server-host.program-install.posted-units")).toBeUndefined();
        expect(executor.programActivations().map((row) => row.activationId)).toEqual([
          r.binding.activationId,
        ]);
        await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
        await expect(executor.activateProgram(other.bytes)).resolves.toMatchObject({
          activationId: other.binding.activationId,
        });
        await expect(tick(executor, r)).resolves.toMatchObject({ value: [2, 0] });
        await expect(executor.updateProgram(updateOf(t, r))).resolves.toMatchObject({
          programRevisionId: t.binding.programRevisionId,
        });
        await expect(tick(executor, t)).resolves.toMatchObject({ value: [3, 1] });
      });

      it("a program call running when the apply starts is cancelled at the bound and the apply then proceeds; the executor's half of no data loss: the call rejects KST_PREVIEW_BLOCKS_DATA_ACCESS and no capability call crosses after its answer", async () => {
        const { executor } = await workersOf();
        const a = await imageOf("a");
        const b = await imageOf("b");
        await publish(executor, a);
        const r = await programOf(a, 0, "a");
        await executor.activateProgram(r.bytes);
        // The executor's half only: the call rejects and nothing crosses after its answer. The host's
        // half is \`#lazyApplicationInvocation\`'s unchanged catch path, which rolls the call's one
        // transaction back on that rejection; \`committed\` stands in for its commit-on-answer.
        const staged: unknown[] = [];
        const committed: unknown[] = [];
        let answered = false;
        let afterAnswer = 0;
        let wrote!: () => void;
        const written = new Promise<void>((resolve) => {
          wrote = resolve;
        });
        const order: string[] = [];
        const running = settled(
          executor
            .invokeProgram(r.binding.activationId, r.entries.get("writeThenWait")!, [10_000], {
              nowMs: PINNED_NOW_MS,
              insertPreparation: createModuleInsertPreparation({
                mutationId: "program:cancelled",
                entities: a.artifact.entities ?? [],
                serverTableEntities: a.artifact.serverTableEntities,
              }),
              capabilityCall: async (_path, packet) => {
                if (answered) afterAnswer += 1;
                staged.push(packet);
                wrote();
                // The insert answers its one row's id.
                return { rows: [[mintRowId("program:cancelled", 0)]] };
              },
            })
            .then(
              (value) => {
                committed.push(...staged);
                return value;
              },
              (error: unknown) => {
                throw error;
              },
            )
            .finally(() => {
              answered = true;
              order.push("call");
            }),
        );
        await written;
        const { key, prepared } = await prepareProvisional(executor, b, a);
        if ("refused" in prepared) throw new Error(`refused: ${JSON.stringify(prepared)}`);
        const { value: apply, counts } = await observeWork(() =>
          prepared.apply().then((value) => {
            order.push("apply");
            return value;
          }),
        );
        expect(apply).toBe("applied");
        expect(await running).toMatchObject({ error: PREVIEW_HOLDS });
        expect(order).toEqual(["call", "apply"]);
        expect(counts.get("server-host.preview.program.cancelled")).toBe(1);
        expect(staged).toHaveLength(1);
        expect(committed).toEqual([]);
        expect(afterAnswer).toBe(0);
        await expect(callAs(executor, key, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
        await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
        await expect(tick(executor, r)).resolves.toMatchObject({ value: [1, 0] });
      });

      it("a prepared preview suspends nothing; a program update running when its apply starts is cancelled through its flags at the bound and answers KST_PREVIEW_BLOCKS_DATA_ACCESS, an invocation waiting on that update meets the door's re-check and runs nothing, and the activation keeps its revision", async () => {
        const { executor } = await workersOf();
        const a = await imageOf("a");
        const b = await imageOf("b");
        await publish(executor, a);
        const r = await programOf(a, 0, "a");
        await executor.activateProgram(r.bytes);
        // Re-evaluating `spun` counts far past the apply's bound.
        const t = await programOf(a, 1_000_000_000, "b", r.binding.activationId);
        const { key, prepared } = await prepareProvisional(executor, b, a);
        if ("refused" in prepared) throw new Error(`refused: ${JSON.stringify(prepared)}`);
        // Prepared and not applied (as a client-only preview, nothing applied here): programs run.
        await expect(tick(executor, r)).resolves.toMatchObject({ value: [1, 0] });
        const updating = settled(executor.updateProgram(updateOf(t, r)));
        await started();
        // Admitted before the apply's turn; it waits for the running update.
        const waiting = settled(tick(executor, r));
        const { value: apply, counts } = await observeWork(() => prepared.apply());
        expect(apply).toBe("applied");
        expect(await updating).toMatchObject({ error: PREVIEW_HOLDS });
        expect(await waiting).toMatchObject({ error: PREVIEW_HOLDS });
        expect(counts.get("server-host.preview.program.cancelled")).toBe(1);
        expect(counts.get("server-host.preview.program.refused")).toBe(1);
        await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
        // Neither the update nor the waiting call ran.
        await expect(tick(executor, r)).resolves.toMatchObject({ value: [2, 0] });
      });
    });

    describe("ended by an environment apply", () => {
      /** An apply with no changed name: it takes the generation path all the same. */
      const environmentApply = (executor: ModuleExecutor, active?: Image) =>
        executor.applyEnvironment({
          changes: [],
          names: [],
          active:
            active === undefined
              ? undefined
              : {
                  imageKey: active.imageId,
                  serverModules: active.artifact.serverModules,
                  routes: active.artifact.routes,
                  serverPackages: active.artifact.serverPackages ?? [],
                  logicalVersion: active.artifact.v,
                  interpreted: active.interpreted,
                  selectedArtifact: active.selected,
                },
        });
      const ENVIRONMENT_RESET = {
        kind: "created",
        stateReset: { code: "KST_SERVER_STATE_RESET", reason: "environment-changed" },
      };

      it("an applied update ends with onEnded(environment) before the saved image's generation is replaced", async () => {
        const { executor, workers } = await workersOf();
        const a = await image();
        const b = await image({ helper: helperOf("b") });
        await publish(executor, a);
        const ended = vi.fn();
        const key = await applied(executor, b, a, ended);
        await expect(callAs(executor, key, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
        await expect(environmentApply(executor, a)).resolves.toMatchObject({
          outcome: "generation",
          disposition: ENVIRONMENT_RESET,
        });
        expect(ended.mock.calls).toEqual([[key, "environment", a.imageId]]);
        expect(workers).toHaveLength(2);
        await expect(callAs(executor, key, b, "hit")).rejects.toMatchObject(STALE);
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
        expect(ended).toHaveBeenCalledTimes(1);
      });

      it("an update prepared and not applied is superseded: its apply refuses predecessor-busy and onEnded does not fire", async () => {
        const { executor, workers } = await workersOf();
        const a = await image();
        const b = await image({ helper: helperOf("b") });
        await publish(executor, a);
        const ended = vi.fn();
        const { key, prepared } = await prepareProvisional(executor, b, a, ended);
        if ("refused" in prepared) throw new Error("refused");
        await expect(environmentApply(executor, a)).resolves.toMatchObject({
          outcome: "generation",
          disposition: ENVIRONMENT_RESET,
        });
        const { value: refusal, counts } = await observeWork(() => prepared.apply());
        expect(refusal).toMatchObject({ refused: true, reason: "predecessor-busy" });
        expect(counts.get("server-host.preview.refused.predecessor-busy")).toBe(1);
        expect(ended).not.toHaveBeenCalled();
        expect(workers).toHaveLength(2);
        await expect(callAs(executor, key, b, "hit")).rejects.toMatchObject({
          code: "KST_SERVER_MODULE_UNAVAILABLE",
        });
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        // A later preview applies over the new generation.
        const next = await applied(executor, b, a, ended);
        await expect(callAs(executor, next, b, "hit")).resolves.toEqual({ visits: 2, helper: "b" });
        await expect(executor.abortProvisional(next)).resolves.toEqual({ kind: "aborted" });
      });

      it("an applied update whose abort cannot drain falls back with onEnded(environment) once, and the saved image serves on a generation of the new environment", async () => {
        const { executor, workers } = await workersOf();
        const a = await image({ profile: shortDrain });
        const b = await image({ helper: helperOf("b"), profile: shortDrain });
        await publish(executor, a);
        const ended = vi.fn();
        const key = await applied(executor, b, a, ended);
        const suspended = callAs(executor, key, b, "slow", [900]);
        await started();
        const { value: answer, counts } = await observeWork(() => environmentApply(executor, a));
        expect(answer).toMatchObject({ outcome: "generation", disposition: { kind: "created" } });
        expect(counts.get("server-host.preview.abort.fallback.drain-timeout")).toBe(1);
        expect(ended.mock.calls).toEqual([[key, "environment", a.imageId]]);
        // The call the old generation outlived ends there.
        await expect(suspended).resolves.toEqual({ visits: 1, helper: "b" });
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        expect(executor.retired(a.imageId)).toBe(false);
        await expect(executor.abortProvisional(key)).resolves.toEqual({ kind: "aborted" });
        expect(ended).toHaveBeenCalledTimes(1);
        expect(workers).toHaveLength(2);
      });

      it.each(["while it boots", "held after its prepare"] as const)(
        "a provisional generation %s is stopped: the preview refuses predecessor-busy, onEnded does not fire, and a later one boots",
        async (state) => {
          const COUNTER = `"use server";
let visits = 0;
export function hit() { visits += 1; return { visits }; }
`;
          const candidate = await interpretedImage({ sources: { "app/main.tsx": COUNTER } });
          const ended = vi.fn();
          const workers: string[] = [];
          let applying: ReturnType<typeof environmentApply> | undefined;
          const executor: ModuleExecutor = await makeExecutor({
            deadlineMs: 4_000,
            onWorkerCreated: (id) => {
              workers.push(id);
              if (state === "while it boots" && workers.length === 1)
                setTimeout(() => {
                  applying = environmentApply(executor);
                }, 0);
            },
          });
          const prepareOver = (key: string) =>
            executor.prepareProvisional({
              provisionalKey: key,
              savedKey: "saved-with-no-record",
              savedRecordId: null,
              serverModules: candidate.artifact.serverModules,
              routes: candidate.artifact.routes,
              serverPackages: candidate.artifact.serverPackages ?? [],
              logicalVersion: candidate.artifact.v,
              interpreted: candidate.interpreted,
              selectedArtifact: candidate.selected,
              fallback: undefined,
              onEnded: ended,
            });
          const prepared = await prepareOver("preview:env:1");
          const refusal =
            "refused" in prepared
              ? prepared
              : (await (applying ??= environmentApply(executor)), await prepared.apply());
          await expect(applying).resolves.toEqual({ outcome: "no-server-code" });
          expect(refusal).toMatchObject({ refused: true, reason: "predecessor-busy" });
          expect("refused" in prepared).toBe(state === "while it boots");
          expect(ended).not.toHaveBeenCalled();
          expect(workers).toHaveLength(1);
          await expect(callAs(executor, "preview:env:1", candidate, "hit")).rejects.toMatchObject({
            code: "KST_SERVER_MODULE_UNAVAILABLE",
          });
          const next = await prepareOver("preview:env:2");
          if ("refused" in next) throw new Error(`refused: ${JSON.stringify(next)}`);
          await expect(next.apply()).resolves.toBe("applied");
          expect(workers).toHaveLength(2);
          await expect(callAs(executor, "preview:env:2", candidate, "hit")).resolves.toEqual({
            visits: 1,
          });
          await expect(executor.abortProvisional("preview:env:2")).resolves.toEqual({
            kind: "aborted",
          });
        },
      );
    });
  });

  describe("environment apply", () => {
    const SECRET = "KARST_ENV_APPLY_SECRET";
    const PUBLIC = "PUBLIC_KARST_ENV_APPLY";
    const GONE = "KARST_ENV_APPLY_GONE";
    const LISTED = "KARST_ENV_APPLY_LISTED";
    const ORIGIN = "KARST_ENV_APPLY_ORIGIN";
    /** `read` answers the interpreted `process.env` row, `import.meta.env` and an ESM module's own reads. */
    const ENV = {
      "app/env.tsx": `"use server";
import { esmRead } from "./envtools";
export function read() {
  return {
    secret: process.env.${SECRET} ?? null,
    gone: process.env.${GONE} ?? null,
    listed: process.env.${LISTED} ?? null,
    pub: import.meta.env.${PUBLIC} ?? null,
    names: Object.keys(process.env).sort(),
    esm: esmRead(),
  };
}
`,
      "app/envtools.tsx": `"use esm";
export function esmRead() { return [process.env.${SECRET} ?? null, import.meta.env.${PUBLIC} ?? null]; }
`,
    };
    const envImage = (helper = "a") => image({ helper: helperOf(helper), extra: ENV });
    const activeOf = (target: Image) => ({
      imageKey: target.imageId,
      serverModules: target.artifact.serverModules,
      routes: target.artifact.routes,
      serverPackages: target.artifact.serverPackages ?? [],
      logicalVersion: target.artifact.v,
      interpreted: target.interpreted,
      selectedArtifact: target.selected,
    });
    const envExecutor = async (
      names: readonly string[],
      onWorker?: (count: number, executor: ModuleExecutor) => void,
    ) => {
      const root = await mkdtemp(join(tmpdir(), "karst-env-apply-"));
      roots.push(root);
      const workers: string[] = [];
      /** Each Worker's output, read from its own streams; `ended` settles at its exit. */
      const outputs: { readonly text: () => string; readonly ended: Promise<unknown> }[] = [];
      const executor: ModuleExecutor = new ModuleExecutor({
        artifactRoot: root,
        tenantId: "tenant-test",
        deadlineMs: 4_000,
        projectEnvironmentNames: names,
        onWorkerCreated: (id) => {
          workers.push(id);
          onWorker?.(workers.length, executor);
        },
        workerFactory: (url, options) => {
          const worker = new Worker(url, { ...options, stdout: true, stderr: true });
          const chunks: string[] = [];
          const ended = Promise.all(
            [worker.stdout, worker.stderr].map(
              (stream) =>
                new Promise<void>((resolve) => {
                  stream.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
                  stream.once("end", resolve);
                }),
            ),
          );
          outputs.push({ text: () => chunks.join(""), ended });
          return wrapNodeWorker(worker);
        },
      });
      executors.push(executor);
      return { executor, workers, outputs };
    };
    /**
     * Everything the executor's Workers wrote, read to the end of their streams: the executor is
     * disposed first, so a Worker kept by an in-place apply has exited too.
     */
    const workerOutput = async (
      executor: ModuleExecutor,
      outputs: readonly { readonly text: () => string; readonly ended: Promise<unknown> }[],
    ) => {
      await executor.disposeAll();
      await Promise.all(outputs.map((output) => output.ended));
      return outputs.map((output) => output.text()).join("\n");
    };
    const DISPOSING = {
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: { params: { reason: "disposing" } },
    };
    /**
     * Everything this thread wrote to the console or this process's output streams while `run`
     * executes. A Worker's output is read from its own streams ({@link envExecutor}).
     */
    const captured = async <T>(run: () => Promise<T>) => {
      const text: string[] = [];
      const note = (...values: unknown[]) => {
        text.push(
          values
            .map((value) => (value instanceof Error ? `${value.stack}` : String(value)))
            .join(" "),
        );
      };
      const spies = [
        vi.spyOn(console, "error").mockImplementation(note),
        vi.spyOn(console, "warn").mockImplementation(note),
        vi.spyOn(console, "log").mockImplementation(note),
        vi.spyOn(console, "info").mockImplementation(note),
        vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (note(chunk), true)),
        vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (note(chunk), true)),
      ];
      try {
        return { value: await run(), text: () => text.join("\n") };
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    };

    beforeEach(() => {
      process.env[SECRET] = "sk_test_value_0";
      process.env[PUBLIC] = "public-0";
      process.env[GONE] = "going";
      process.env[LISTED] = "listed";
      process.env[ORIGIN] = "https://one.test";
    });
    afterEach(() => {
      for (const name of [SECRET, PUBLIC, GONE, LISTED, ORIGIN]) delete process.env[name];
    });

    it("replaces the active generation: created with KST_SERVER_STATE_RESET environment-changed, the new values in process.env and import.meta.env, a removed name deleted, and a call running on the old generation finishes", async () => {
      const { executor, workers } = await envExecutor([SECRET, PUBLIC, GONE]);
      const a = await envImage();
      const created = await publish(executor, a);
      await expect(call(executor, a, "read")).resolves.toEqual({
        secret: "sk_test_value_0",
        gone: "going",
        listed: null,
        pub: "public-0",
        names: [GONE, SECRET, PUBLIC].sort(),
        esm: ["sk_test_value_0", "public-0"],
      });
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      const order: string[] = [];
      const slow = call(executor, a, "slow", [300]).then((value) => {
        order.push("slow");
        return value;
      });
      await started();
      const applied = await executor
        .applyEnvironment({
          changes: [
            [SECRET, "sk_test_value_1"],
            [PUBLIC, "public-1"],
            [GONE, null],
          ],
          names: [SECRET, PUBLIC],
          active: activeOf(a),
        })
        .then((value) => {
          order.push("applied");
          return value;
        });
      expect(applied).toMatchObject({
        outcome: "generation",
        disposition: {
          kind: "created",
          serverExecutionImageId: created.serverExecutionImageId,
          stateReset: {
            code: "KST_SERVER_STATE_RESET",
            reason: "environment-changed",
            repair: {
              params: {
                previousRecordId: a.interpreted.recordId,
                nextRecordId: a.interpreted.recordId,
              },
            },
          },
        },
      });
      if (applied.outcome !== "generation" || applied.disposition.kind === "none")
        throw new Error("no generation");
      if (created.kind === "none") throw new Error("no generation");
      expect(applied.disposition.instanceId).not.toBe(created.instanceId);
      expect(executor.dispositionFor(a.imageId)).toMatchObject({
        kind: "created",
        instanceId: applied.disposition.instanceId,
      });
      expect(workers).toHaveLength(2);
      // The call admitted before the apply ended on the old generation, with its state, and the
      // apply answered only after that generation's disposal.
      await expect(slow).resolves.toEqual({ visits: 2, helper: "a" });
      expect(order).toEqual(["slow", "applied"]);
      expect(JSON.stringify(applied)).not.toContain("sk_test_value");
      // The host's own environment and the successor's rows hold the new values; state is fresh.
      expect(process.env[SECRET]).toBe("sk_test_value_1");
      expect(process.env[GONE]).toBeUndefined();
      await expect(call(executor, a, "read")).resolves.toEqual({
        secret: "sk_test_value_1",
        gone: null,
        listed: null,
        pub: "public-1",
        names: [SECRET, PUBLIC].sort(),
        esm: ["sk_test_value_1", "public-1"],
      });
      await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
    });

    it("a change of the name list alone reaches the successor's process.env row", async () => {
      const { executor, workers } = await envExecutor([SECRET]);
      const a = await envImage();
      await publish(executor, a);
      await expect(call(executor, a, "read")).resolves.toMatchObject({
        listed: null,
        names: [SECRET],
      });
      await expect(
        executor.applyEnvironment({ changes: [], names: [SECRET, LISTED], active: activeOf(a) }),
      ).resolves.toMatchObject({ outcome: "generation" });
      await expect(call(executor, a, "read")).resolves.toMatchObject({
        listed: "listed",
        names: [LISTED, SECRET].sort(),
      });
      expect(workers).toHaveLength(2);
    });

    it("two images on one generation: the active one is replaced and the other refuses KST_SERVER_MODULE_UNAVAILABLE disposing", async () => {
      const { executor, workers } = await envExecutor([SECRET]);
      const a = await envImage("a");
      const b = await envImage("b");
      await publish(executor, a);
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      expect(workers).toHaveLength(1);
      await expect(
        executor.applyEnvironment({
          changes: [[SECRET, "sk_test_value_1"]],
          names: [SECRET],
          active: activeOf(b),
        }),
      ).resolves.toMatchObject({ outcome: "generation", disposition: { kind: "created" } });
      expect(workers).toHaveLength(2);
      await expect(call(executor, b, "read")).resolves.toMatchObject({
        secret: "sk_test_value_1",
      });
      await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
      // No alias moved to the successor: A stays mapped to the retired generation, and reports it.
      await expect(call(executor, a, "hit")).rejects.toMatchObject(DISPOSING);
      expect(executor.retired(a.imageId)).toBe(true);
      expect(executor.dispositionFor(a.imageId)).toBeUndefined();
      expect(executor.retired(b.imageId)).toBe(false);
      // Installed again (a warm beside the serving image), A serves on the new values.
      const again = await (await executor.prepareVersion(...args(a), b.imageId, "warm")).publish();
      expect(again.kind).not.toBe("none");
      expect(executor.retired(a.imageId)).toBe(false);
      expect(executor.dispositionFor(a.imageId)).toEqual(again);
      await expect(call(executor, a, "read")).resolves.toMatchObject({
        secret: "sk_test_value_1",
        esm: ["sk_test_value_1", "public-0"],
      });
      await expect(call(executor, a, "hit")).resolves.toMatchObject({ helper: "a" });
      await expect(executor.disposeVersion(a.imageId)).resolves.toBeUndefined();
      await expect(call(executor, b, "hit")).resolves.toMatchObject({ helper: "b" });
    });

    it("two generations: the one the active image does not run on is retired whole", async () => {
      const { executor, workers } = await envExecutor([SECRET]);
      const a = await envImage("a");
      const b = await envImage("b");
      await publish(executor, a);
      // No predecessor: B boots its own generation beside A's.
      await expect(publish(executor, b)).resolves.toMatchObject({ kind: "created" });
      expect(workers).toHaveLength(2);
      await expect(call(executor, a, "read")).resolves.toMatchObject({
        secret: "sk_test_value_0",
      });
      await expect(
        executor.applyEnvironment({
          changes: [[SECRET, "sk_test_value_1"]],
          names: [SECRET],
          active: activeOf(b),
        }),
      ).resolves.toMatchObject({ outcome: "generation" });
      expect(workers).toHaveLength(3);
      await expect(call(executor, a, "read")).rejects.toMatchObject(DISPOSING);
      await expect(call(executor, b, "read")).resolves.toMatchObject({
        secret: "sk_test_value_1",
      });
      // A generation booted later for another reason reads the new environment.
      const c = await envImage("c");
      await publish(executor, c);
      await expect(call(executor, c, "read")).resolves.toMatchObject({
        secret: "sk_test_value_1",
        esm: ["sk_test_value_1", "public-0"],
      });
    });

    it.each(["held before the apply", "still booting when the apply starts"] as const)(
      "an early generation %s is discarded, and its activation boots its own",
      async (state) => {
        const strict = (tag: string) =>
          `"use strict-profile";\nexport function helper() { return "${tag}"; }\n`;
        const a = await image({ helper: strict("a"), extra: ENV });
        const b = await image({ helper: strict("b"), extra: ENV });
        const applyTo = (target: ModuleExecutor) =>
          target.applyEnvironment({
            changes: [[SECRET, "sk_test_value_1"]],
            names: [SECRET],
            active: activeOf(a),
          });
        let applying: ReturnType<typeof applyTo> | undefined;
        // Booting: the early generation's Worker exists, with the old environment, when the
        // apply's prefix runs.
        const { executor, workers } = await envExecutor([SECRET], (count, target) => {
          if (state === "still booting when the apply starts" && count === 2)
            applying = applyTo(target);
        });
        await publish(executor, a);
        const { value: prepared, counts } = await observeWork(async () => {
          const early = await executor.prepareEarly(
            b.imageId,
            b.artifact.serverModules,
            b.artifact.routes,
            b.artifact.serverPackages ?? [],
            b.artifact.v,
            b.selected,
            a.imageId,
            b.interpreted,
          );
          expect(workers.length).toBeGreaterThanOrEqual(2);
          await expect((applying ??= applyTo(executor))).resolves.toMatchObject({
            outcome: "generation",
          });
          return early;
        });
        expect(prepared).toMatchObject({ imageKey: b.imageId });
        // Held, the apply's prefix discards it; one registered after that, its activation does.
        const discarded = (work: ReadonlyMap<string, number>) =>
          work.get("server-host.early.discarded.environment") ?? 0;
        if (state === "held before the apply") expect(discarded(counts)).toBe(1);
        // A's first, the early generation and A's successor.
        expect(workers).toHaveLength(3);
        const { value: created, counts: late } = await observeWork(async () =>
          (await executor.prepareVersion(...args(b), a.imageId, "activate", prepared)).publish(),
        );
        expect(created).toMatchObject({ kind: "created" });
        expect(discarded(counts) + discarded(late)).toBe(1);
        expect(late.get("server-host.early.adopted")).toBeUndefined();
        expect(workers).toHaveLength(4);
        await expect(call(executor, b, "read")).resolves.toMatchObject({
          secret: "sk_test_value_1",
          esm: ["sk_test_value_1", "public-0"],
        });
      },
    );

    it.each(["as its Worker is created", "while its Worker boots"] as const)(
      "a boot the apply straddles, %s, stops before the image's code runs on the old environment and boots again on the new",
      async (state) => {
        const marks = await mkdtemp(join(tmpdir(), "karst-env-apply-marks-"));
        roots.push(marks);
        const marker = join(marks, "top-level");
        // B's ESM top level appends the value it reads.
        const marked = {
          ...ENV,
          "app/mark.tsx": `"use server";
import { marked } from "./marktools";
export function mark() { return marked; }
`,
          "app/marktools.tsx": `"use esm";
globalThis.process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(marker)}, (process.env.${SECRET} ?? "none") + "\\n");
export const marked = true;
`,
        };
        const a = await envImage("a");
        const b = await image({ helper: helperOf("b"), extra: marked });
        let applying: ReturnType<ModuleExecutor["applyEnvironment"]> | undefined;
        const applyTo = (target: ModuleExecutor) =>
          (applying = target.applyEnvironment({
            changes: [[SECRET, "sk_test_value_1"]],
            names: [SECRET],
            active: activeOf(a),
          }));
        // B's Worker exists, with the old environment, when the apply's prefix runs: in the turn
        // that creates it, or once its boot waits for it.
        const { executor, workers } = await envExecutor([SECRET], (count, target) => {
          if (count !== 2) return;
          if (state === "as its Worker is created") void applyTo(target);
          else setTimeout(() => void applyTo(target), 0);
        });
        await publish(executor, a);
        const { value: created, counts } = await observeWork(async () => {
          const disposition = await publish(executor, b);
          await applying;
          return disposition;
        });
        expect(created).toMatchObject({ kind: "created" });
        await expect(applying).resolves.toMatchObject({ outcome: "generation" });
        expect(counts.get("server-host.environment.boot-retried")).toBe(1);
        // A's first, B's stopped one, B's second and A's successor.
        expect(workers).toHaveLength(4);
        for (const target of [a, b])
          await expect(call(executor, target, "read")).resolves.toMatchObject({
            secret: "sk_test_value_1",
            esm: ["sk_test_value_1", "public-0"],
          });
        // Only B's second boot ran its top level.
        expect(await readFile(marker, "utf8")).toBe("sk_test_value_1\n");
      },
    );

    it.each([
      [
        "an interpreted initializer",
        "KST_SERVER_MODULE_INIT_FAILED",
        "initialization-threw",
        {
          "app/origin.tsx": `"use server";
function required(value: string | undefined): string {
  if (value === undefined || !value.startsWith("https://")) throw new Error("bad origin " + value);
  return value;
}
const origin = required(process.env.${ORIGIN});
export function originOf() { return origin; }
`,
          "app/tools.tsx": `"use esm";
console.error("env-apply-boot");
export function settle(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
`,
        },
      ],
      [
        "an ESM module's top level",
        "KST_UNCAUGHT_THROW",
        "activation-failed",
        {
          "app/origin.tsx": `"use server";
import { origin } from "./origintools";
export function originOf() { return origin(); }
`,
          "app/origintools.tsx": `"use esm";
console.error("env-apply-boot");
const value = process.env.${ORIGIN};
if (value === undefined || !value.startsWith("https://")) throw new Error("bad origin " + value);
export function origin() { return value; }
`,
        },
      ],
    ] as const)(
      "%s that throws its input fails the apply with the code and reason alone; the old generation keeps serving",
      async (_name, code, reason, sources) => {
        const { executor, workers, outputs } = await envExecutor([ORIGIN]);
        const a = await image({ extra: sources });
        const created = await publish(executor, a);
        await expect(call(executor, a, "originOf")).resolves.toBe("https://one.test");
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        const { value: failed, text } = await captured(() =>
          executor.applyEnvironment({
            changes: [[ORIGIN, "sk_test_value_1"]],
            names: [ORIGIN],
            active: activeOf(a),
          }),
        );
        expect(failed).toEqual({ outcome: "failed", code, reason });
        // The successor was abandoned; the old generation serves with its values and state.
        expect(workers).toHaveLength(2);
        // The successor's Worker has exited: its streams end with everything it wrote, which is
        // its boot's line and never the value.
        await outputs[1]!.ended;
        expect(outputs[1]!.text()).toContain("env-apply-boot");
        const written = [text(), ...outputs.map((output) => output.text())].join("\n");
        expect(written).not.toContain("sk_test_value_1");
        expect(executor.dispositionFor(a.imageId)).toEqual(created);
        await expect(call(executor, a, "originOf")).resolves.toBe("https://one.test");
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
        // The host's environment holds the previous value again; the next apply replaces the
        // generation, which missed one.
        expect(process.env[ORIGIN]).toBe("https://one.test");
        await expect(
          executor.applyEnvironment({
            changes: [[ORIGIN, "https://two.test"]],
            names: [ORIGIN],
            active: activeOf(a),
          }),
        ).resolves.toMatchObject({ outcome: "generation", disposition: { kind: "created" } });
        await expect(call(executor, a, "originOf")).resolves.toBe("https://two.test");
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
      },
    );

    it("a failed apply writes the previous environment and name list back: a generation booted next reads what the old one reads, and the same change applied again over an image that starts with it reaches everything", async () => {
      const NAMES = "KARST_PROJECT_ENVIRONMENT_NAMES";
      const before = [SECRET, PUBLIC, GONE];
      // A launch lists the `.env` names in its environment.
      process.env[NAMES] = JSON.stringify(before);
      try {
        const { executor, workers, outputs } = await envExecutor(before);
        // Its successor's initializer throws the changed `PUBLIC_` value.
        const a = await image({
          extra: {
            ...ENV,
            "app/checked.tsx": `"use server";
function required(value: string | undefined): string {
  if (value === undefined || value.startsWith("sk_")) throw new Error("bad value " + value);
  return value;
}
const checked = required(import.meta.env.${PUBLIC});
export function checkedOf() { return checked; }
`,
          },
        });
        const b = await envImage("b");
        const created = await publish(executor, a);
        const READ_0 = {
          secret: "sk_test_value_0",
          gone: "going",
          listed: null,
          pub: "public-0",
          names: [...before].sort(),
          esm: ["sk_test_value_0", "public-0"],
        };
        await expect(call(executor, a, "read")).resolves.toEqual(READ_0);
        const change = {
          changes: [
            [SECRET, "sk_test_value_1"],
            [PUBLIC, "sk_test_value_2"],
            [GONE, null],
          ],
          names: [SECRET, PUBLIC, LISTED],
        } as const;
        const { value: failed, text } = await captured(() =>
          executor.applyEnvironment({ ...change, active: activeOf(a) }),
        );
        expect(failed).toEqual({
          outcome: "failed",
          code: "KST_SERVER_MODULE_INIT_FAILED",
          reason: "initialization-threw",
        });
        expect(workers).toHaveLength(2);
        // This process's environment and the launch's name list are the previous ones.
        expect(process.env[SECRET]).toBe("sk_test_value_0");
        expect(process.env[PUBLIC]).toBe("public-0");
        expect(process.env[GONE]).toBe("going");
        expect(process.env[NAMES]).toBe(JSON.stringify(before));
        // The old generation serves as before, and a generation booted now reads the same in
        // `process.env`, `import.meta.env` and the interpreted rows, which the name list narrows.
        expect(executor.dispositionFor(a.imageId)).toEqual(created);
        await expect(call(executor, a, "read")).resolves.toEqual(READ_0);
        await expect(publish(executor, b)).resolves.toMatchObject({ kind: "created" });
        expect(workers).toHaveLength(3);
        await expect(call(executor, b, "read")).resolves.toEqual(READ_0);
        // The same change again, over the image that starts with it.
        await expect(
          executor.applyEnvironment({ ...change, active: activeOf(b) }),
        ).resolves.toMatchObject({ outcome: "generation", disposition: { kind: "created" } });
        expect(process.env[SECRET]).toBe("sk_test_value_1");
        expect(process.env[PUBLIC]).toBe("sk_test_value_2");
        expect(process.env[GONE]).toBeUndefined();
        expect(process.env[NAMES]).toBe(JSON.stringify(change.names));
        await expect(call(executor, b, "read")).resolves.toEqual({
          secret: "sk_test_value_1",
          gone: null,
          listed: "listed",
          pub: "sk_test_value_2",
          names: [...change.names].sort(),
          esm: ["sk_test_value_1", "sk_test_value_2"],
        });
        // The generation that missed the failed apply and this one is retired whole.
        await expect(call(executor, a, "read")).rejects.toMatchObject(DISPOSING);
        // Neither apply wrote a value: this thread, and every Worker to the end of its streams.
        expect(text()).not.toContain("sk_test_value");
        const written = await workerOutput(executor, outputs);
        expect(written).not.toContain("sk_test_value");
      } finally {
        delete process.env[NAMES];
      }
    });

    describe("in place", () => {
      /** No authored ESM module: the image is its interpreted record alone. */
      const PLAIN_TOOLS = "export const unused = 0;\n";
      /** `read` answers both rows live and as module-level `const`s and a plainly read `let` saw them. */
      const entryOf = (extra = "") => `"use server";
import { helper } from "./helper";
let visits = 0;
let plain = process.env.${SECRET} ?? null;
const secretAtLoad = process.env.${SECRET} ?? null;
const publicAtLoad = import.meta.env.${PUBLIC} ?? null;
${extra}
export function hit() { visits += 1; return { visits, helper: helper() }; }
export function slow(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {}
  visits += 1;
  return { visits, helper: helper(), secret: process.env.${SECRET} ?? null };
}
export function read() {
  return {
    secret: process.env.${SECRET} ?? null,
    gone: process.env.${GONE} ?? null,
    listed: process.env.${LISTED} ?? null,
    pub: import.meta.env.${PUBLIC} ?? null,
    names: Object.keys(process.env).sort(),
    secretAtLoad,
    publicAtLoad,
    plain,
  };
}
`;
      /** Enough fuel for `slow` to run while an apply starts. */
      const SPIN: NfExecutionProfile = {
        ...NF_TEST_PROFILE,
        invocationResources: { ...NF_TEST_PROFILE.invocationResources, fuel: 1_000_000_000 },
      };
      const plainImage = (helper = "a", extra?: string, more: Parameters<typeof image>[0] = {}) =>
        image({ helper: helperOf(helper), entry: entryOf(extra), tools: PLAIN_TOOLS, ...more });
      const CHANGE = {
        changes: [
          [SECRET, "sk_test_value_1"],
          [PUBLIC, "public-1"],
          [GONE, null],
        ],
        names: [SECRET, PUBLIC],
      } as const;
      const READ_1 = {
        secret: "sk_test_value_1",
        gone: null,
        listed: null,
        pub: "public-1",
        names: [SECRET, PUBLIC].sort(),
        secretAtLoad: "sk_test_value_1",
        publicAtLoad: "public-1",
      };

      it("an interpreted image takes the change in place: the same generation and state, a function reads the new value at its next call, a module-level const is re-evaluated, a removed name is gone, and a running call ends first", async () => {
        const { executor, workers, outputs } = await envExecutor([SECRET, PUBLIC, GONE]);
        const a = await plainImage("a", undefined, { profile: SPIN });
        const created = await publish(executor, a);
        await expect(call(executor, a, "read")).resolves.toEqual({
          secret: "sk_test_value_0",
          gone: "going",
          listed: null,
          pub: "public-0",
          names: [GONE, SECRET, PUBLIC].sort(),
          secretAtLoad: "sk_test_value_0",
          publicAtLoad: "public-0",
          plain: "sk_test_value_0",
        });
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        const order: string[] = [];
        const slow = call(executor, a, "slow", [150]).then((value) => {
          order.push("slow");
          return value;
        });
        await started();
        const { value: applied, text } = await captured(() =>
          executor.applyEnvironment({ ...CHANGE, active: activeOf(a) }).then((value) => {
            order.push("applied");
            return value;
          }),
        );
        expect(applied).toEqual({ outcome: "in-place" });
        expect(text()).not.toContain("sk_test_value");
        expect(order).toEqual(["slow", "applied"]);
        // The call admitted before the apply ran to its end on the previous environment.
        await expect(slow).resolves.toEqual({
          visits: 2,
          helper: "a",
          secret: "sk_test_value_0",
        });
        expect(workers).toHaveLength(1);
        expect(executor.dispositionFor(a.imageId)).toEqual(created);
        // A plainly read `let` keeps the value it was initialized with, as after an edit.
        await expect(call(executor, a, "read")).resolves.toEqual({
          ...READ_1,
          plain: "sk_test_value_0",
        });
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 3, helper: "a" });
        // A second apply on the same generation.
        await expect(
          executor.applyEnvironment({
            changes: [[SECRET, "sk_test_value_2"]],
            names: [SECRET, PUBLIC],
            active: activeOf(a),
          }),
        ).resolves.toEqual({ outcome: "in-place" });
        await expect(call(executor, a, "read")).resolves.toMatchObject({
          secret: "sk_test_value_2",
          secretAtLoad: "sk_test_value_2",
          pub: "public-1",
        });
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 4, helper: "a" });
        expect(workers).toHaveLength(1);
        // The kept Worker wrote no value, during the applies or after them.
        expect(await workerOutput(executor, outputs)).not.toContain("sk_test_value");
      });

      it("a change of the name list alone reaches the running generation's process.env row", async () => {
        const { executor, workers } = await envExecutor([SECRET]);
        const a = await plainImage();
        await publish(executor, a);
        await expect(call(executor, a, "read")).resolves.toMatchObject({
          listed: null,
          names: [SECRET],
        });
        await expect(
          executor.applyEnvironment({ changes: [], names: [SECRET, LISTED], active: activeOf(a) }),
        ).resolves.toEqual({ outcome: "in-place" });
        await expect(call(executor, a, "read")).resolves.toMatchObject({
          listed: "listed",
          names: [LISTED, SECRET].sort(),
        });
        expect(workers).toHaveLength(1);
      });

      it("both images of the updated generation read the new value, and another generation is retired whole", async () => {
        const { executor, workers } = await envExecutor([SECRET, PUBLIC, GONE]);
        const a = await plainImage("a");
        const b = await plainImage("b");
        const other = await plainImage("c");
        await publish(executor, a);
        await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
        // No predecessor: its own generation, which holds the old environment.
        await expect(publish(executor, other)).resolves.toMatchObject({ kind: "created" });
        expect(workers).toHaveLength(2);
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "b" });
        await expect(
          executor.applyEnvironment({ ...CHANGE, active: activeOf(b) }),
        ).resolves.toEqual({ outcome: "in-place" });
        expect(workers).toHaveLength(2);
        for (const target of [a, b])
          await expect(call(executor, target, "read")).resolves.toMatchObject(READ_1);
        await expect(call(executor, b, "hit")).resolves.toEqual({ visits: 2, helper: "b" });
        await expect(call(executor, other, "read")).rejects.toMatchObject(DISPOSING);
        // A generation booted after the apply reads the new environment.
        const later = await plainImage("d");
        await expect(publish(executor, later)).resolves.toMatchObject({ kind: "created" });
        await expect(call(executor, later, "read")).resolves.toEqual({
          ...READ_1,
          plain: "sk_test_value_1",
        });
      });

      it("the same call answers the same after an in-place apply as on a generation booted under the new environment", async () => {
        const a = await plainImage();
        const warm = await envExecutor([SECRET, PUBLIC, GONE]);
        await publish(warm.executor, a);
        await expect(
          warm.executor.applyEnvironment({ ...CHANGE, active: activeOf(a) }),
        ).resolves.toEqual({ outcome: "in-place" });
        const warmRead = (await call(warm.executor, a, "read")) as Record<string, unknown>;
        // This process's environment now holds the change: a cold executor boots under it.
        const cold = await envExecutor([SECRET, PUBLIC]);
        await publish(cold.executor, a);
        const coldRead = (await call(cold.executor, a, "read")) as Record<string, unknown>;
        expect(cold.workers).toHaveLength(1);
        // Only the plainly read `let` differs: in place it keeps its value, as after an edit.
        expect({ ...warmRead, plain: coldRead.plain }).toEqual(coldRead);
        expect(coldRead).toEqual({ ...READ_1, plain: "sk_test_value_1" });
        expect(warmRead.plain).toBe("sk_test_value_0");
      });

      it.each([
        [
          "an authored ESM server module",
          () =>
            plainImage(
              "a",
              `import { twice } from "./twice";\nexport function twiceOf() { return twice(2); }`,
              {
                extra: {
                  "app/twice.tsx": `"use esm";\nexport function twice(n) { return n * 2; }\n`,
                },
              },
            ),
          "environment-changed",
        ],
        [
          "a strict record",
          () =>
            plainImage("a", undefined, {
              helper: `"use strict-profile";\nexport function helper() { return "a"; }\n`,
            }),
          "environment-changed",
        ],
        [
          "an update the updater refuses (a `let` whose initializer calls)",
          () =>
            plainImage(
              "a",
              `function wrap(value: unknown) { return { value }; }\nlet wrapped = wrap(process.env.${SECRET});\nexport function wrappedOf() { return wrapped.value; }`,
            ),
          "module-state-written",
        ],
      ] as const)(
        "%s takes a new generation, with the reset reason %s",
        async (_name, build, reason) => {
          const { executor, workers } = await envExecutor([SECRET, PUBLIC, GONE]);
          const a = await build();
          const created = await publish(executor, a);
          await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
          const {
            value: { value: applied, counts },
            text,
          } = await captured(() =>
            observeWork(() => executor.applyEnvironment({ ...CHANGE, active: activeOf(a) })),
          );
          expect(applied).toMatchObject({
            outcome: "generation",
            disposition: {
              kind: "created",
              stateReset: { code: "KST_SERVER_STATE_RESET", reason },
            },
          });
          // The decision takes the generation path at once; only a refusal tries in place first.
          expect(counts.get("server-host.environment-apply.fallback")).toBe(
            reason === "module-state-written" ? 1 : undefined,
          );
          expect(JSON.stringify(applied)).not.toContain("sk_test_value");
          expect(text()).not.toContain("sk_test_value");
          if (applied.outcome !== "generation" || applied.disposition.kind === "none")
            throw new Error("no generation");
          if (created.kind === "none") throw new Error("no generation");
          expect(applied.disposition.instanceId).not.toBe(created.instanceId);
          expect(workers).toHaveLength(2);
          await expect(call(executor, a, "read")).resolves.toMatchObject({
            ...READ_1,
            plain: "sk_test_value_1",
          });
          await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        },
      );

      it.each([
        ["drizzle-orm, which the project also declares", "drizzle-orm", "in-place"],
        ["a release closure name the project does not declare", "@kobalte/core", "in-place"],
        ["a declared project package", "dual", "generation"],
      ] as const)("an image that links %s applies %s", async (_name, linked, outcome) => {
        const project = await mkdtemp(join(tmpdir(), "karst-env-apply-project-"));
        roots.push(project);
        for (const name of ["drizzle-orm", "dual"]) {
          await mkdir(join(project, name), { recursive: true });
          await writeFile(
            join(project, name, "package.json"),
            JSON.stringify({ name, version: "1.0.0", type: "module", exports: "./index.js" }),
          );
          await writeFile(join(project, name, "index.js"), "export const source = 1;\n");
        }
        const workers: string[] = [];
        const executor = await makeExecutor({
          deadlineMs: 4_000,
          onWorkerCreated: (id) => workers.push(id),
          packageSources: {
            ...modulePackageSourcesFromEnvironment(),
            project,
            runtimeOnly: ["@kobalte/core"],
          },
        });
        const a = await plainImage();
        await publish(executor, a);
        // The image's own packages are the release's; `linked` is what the decision reads.
        const packages = [...(a.artifact.serverPackages ?? [])];
        const applied = await executor.applyEnvironment({
          changes: [[SECRET, "sk_test_value_1"]],
          names: [SECRET],
          active: {
            ...activeOf(a),
            serverPackages: packages.includes(linked) ? packages : [...packages, linked],
          },
        });
        expect(applied).toMatchObject({ outcome });
        expect(workers).toHaveLength(outcome === "in-place" ? 1 : 2);
        await expect(call(executor, a, "read")).resolves.toMatchObject({
          secret: "sk_test_value_1",
          secretAtLoad: "sk_test_value_1",
        });
      });

      it("a record that binds a Node builtin takes a generation: a declaration that read the environment through node:process holds no stale value", async () => {
        const { executor, workers } = await envExecutor([SECRET, PUBLIC, GONE]);
        const a = await plainImage(
          "a",
          `import { env } from "node:process";
const throughBuiltin = env.${SECRET} ?? null;
export function builtin() { return throughBuiltin; }`,
          { nodeBuiltinImports: true },
        );
        const created = await publish(executor, a);
        await expect(call(executor, a, "builtin")).resolves.toBe("sk_test_value_0");
        await expect(
          executor.applyEnvironment({ ...CHANGE, active: activeOf(a) }),
        ).resolves.toMatchObject({
          outcome: "generation",
          disposition: { kind: "created", stateReset: { reason: "environment-changed" } },
        });
        expect(workers).toHaveLength(2);
        expect(executor.dispositionFor(a.imageId)).not.toEqual(created);
        await expect(call(executor, a, "builtin")).resolves.toBe("sk_test_value_1");
        await expect(call(executor, a, "read")).resolves.toMatchObject(READ_1);
      });

      it.each([
        ["never answers (its Worker ends)", "terminate"],
        ["rejects", "reject"],
      ] as const)(
        "an in-place update the Worker %s leaves it unknown: the Worker is terminated and the generation path serves the new values",
        async (_name, fault) => {
          const executor = await makeExecutor({
            deadlineMs: 4_000,
            workerFactory: tappedWorkerFactory((message, worker) => {
              if (message.type !== "environment-apply") return "pass";
              if (fault === "terminate") {
                worker.terminate();
                return "drop";
              }
              // The Worker refuses a payload without its name list before it writes anything.
              delete (message as { names?: unknown }).names;
              return "pass";
            }),
          });
          const a = await plainImage();
          const created = await publish(executor, a);
          await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
          const { value: applied, counts } = await observeWork(() =>
            executor.applyEnvironment({ ...CHANGE, active: activeOf(a) }),
          );
          expect(counts.get("server-host.environment-apply.fallback")).toBe(1);
          // A Worker that ended took its generation with it, as a crash does: the successor then
          // has no predecessor to name in a reset.
          expect(applied).toMatchObject({
            outcome: "generation",
            disposition:
              fault === "terminate"
                ? { kind: "created" }
                : { kind: "created", stateReset: { reason: "environment-changed" } },
          });
          expect(executor.dispositionFor(a.imageId)).not.toEqual(created);
          // Nothing of the unknown Worker serves: the successor holds the new values and new state.
          await expect(call(executor, a, "read")).resolves.toMatchObject({
            secret: "sk_test_value_1",
            secretAtLoad: "sk_test_value_1",
            pub: "public-1",
          });
          await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        },
      );

      it("an initializer that throws its input reverts in place and fails the generation path: no value in the answer or the logs, and the generation serves its previous values and state", async () => {
        const { executor, workers, outputs } = await envExecutor([SECRET, ORIGIN]);
        const a = await plainImage(
          "a",
          `function required(value: string | undefined): string {
  if (value === undefined || !value.startsWith("https://")) throw new Error("bad origin " + value);
  return value;
}
const origin = required(process.env.${ORIGIN});
export function originOf() { return origin; }`,
        );
        const created = await publish(executor, a);
        await expect(call(executor, a, "originOf")).resolves.toBe("https://one.test");
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 1, helper: "a" });
        const {
          value: { applied, counts },
          text,
        } = await captured(async () => {
          const { value, counts } = await observeWork(() =>
            executor.applyEnvironment({
              changes: [
                [ORIGIN, "sk_test_value_1"],
                [SECRET, "sk_test_value_2"],
              ],
              names: [SECRET, ORIGIN],
              active: activeOf(a),
            }),
          );
          return { applied: value, counts };
        });
        // In place first, then the generation path, whose boot fails the same way.
        expect(counts.get("server-host.environment-apply.fallback")).toBe(1);
        expect(applied).toEqual({
          outcome: "failed",
          code: "KST_SERVER_MODULE_INIT_FAILED",
          reason: "initialization-threw",
        });
        expect(text()).not.toContain("sk_test_value");
        expect(workers).toHaveLength(2);
        expect(executor.dispositionFor(a.imageId)).toEqual(created);
        // The Worker restored its environment with its instance: no row took the new value.
        await expect(call(executor, a, "originOf")).resolves.toBe("https://one.test");
        await expect(call(executor, a, "read")).resolves.toMatchObject({
          secret: "sk_test_value_0",
          secretAtLoad: "sk_test_value_0",
        });
        await expect(call(executor, a, "hit")).resolves.toEqual({ visits: 2, helper: "a" });
        // So did the host: its environment is the previous one again.
        expect(process.env[ORIGIN]).toBe("https://one.test");
        expect(process.env[SECRET]).toBe("sk_test_value_0");
        // The generation missed an apply: the next one, which sends the secret again, replaces it.
        await expect(
          executor.applyEnvironment({
            changes: [
              [ORIGIN, "https://two.test"],
              [SECRET, "sk_test_value_2"],
            ],
            names: [SECRET, ORIGIN],
            active: activeOf(a),
          }),
        ).resolves.toMatchObject({ outcome: "generation", disposition: { kind: "created" } });
        await expect(call(executor, a, "originOf")).resolves.toBe("https://two.test");
        await expect(call(executor, a, "read")).resolves.toMatchObject({
          secret: "sk_test_value_2",
        });
        // Neither the Worker that reverted in place nor a successor wrote a value.
        expect(await workerOutput(executor, outputs)).not.toContain("sk_test_value");
      });
    });
  });
});

describe("server module re-import", () => {
  // Each case starts its own executor: it reads one Worker lineage (`updated`, the Worker count)
  // from a fresh predecessor. Images are memoized by version (`nativeImage`).
  const executorOf = async (
    options: {
      readonly deadlineMs?: number;
      readonly watchdogGraceMs?: number;
      readonly serverReimportsPerGeneration?: number;
      readonly workerFactory?: WorkerFactory;
    } = {},
  ) => {
    const root = await mkdtemp(join(tmpdir(), "karst-reimport-"));
    roots.push(root);
    const workers: string[] = [];
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: REIMPORT_TENANT,
      deadlineMs: options.deadlineMs ?? 4_000,
      onWorkerCreated: (id: string) => workers.push(id),
      ...options,
    });
    executors.push(executor);
    return { executor, workers, root };
  };
  const publish = (executor: ModuleExecutor, target: NativeImage, predecessor?: NativeImage) =>
    executor.activateVersion(
      target.imageId,
      target.artifact.serverModules,
      target.artifact.routes,
      target.artifact.serverPackages ?? [],
      target.artifact.v,
      undefined,
      target.selected,
      predecessor?.imageId,
    );
  const prepare = (executor: ModuleExecutor, target: NativeImage, predecessor: NativeImage) =>
    executor.prepareVersion(
      target.imageId,
      target.artifact.serverModules,
      target.artifact.routes,
      target.artifact.serverPackages ?? [],
      target.artifact.v,
      undefined,
      target.selected,
      predecessor.imageId,
    );
  /** Calls export `name` under `alias`'s image key: an older alias is a page still on its revision. */
  const call = (
    executor: ModuleExecutor,
    alias: NativeImage,
    name: string,
    args: readonly unknown[] = [],
    extras: Parameters<typeof linkedRequest>[1] = {},
  ) => executor.invoke(alias.imageId, alias.routeId(name), args, linkedRequest(name, extras));
  const http = (
    executor: ModuleExecutor,
    alias: NativeImage,
    method: string,
    path: string,
    options: Parameters<ModuleExecutor["invokeHttpEntry"]>[2] = {},
  ) => {
    const entry = alias.httpEntry(method, path);
    return executor.invokeHttpEntry(
      alias.imageId,
      {
        entryId: entry.entryId,
        method,
        path: entry.path,
        file: entry.file,
        export: entry.export,
        params: {},
        request: { url: `http://local.test${path}`, method, headers: [] },
      },
      options,
    );
  };
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  const instanceOf = (disposition: ModuleExecutionDisposition): string => {
    if (disposition.kind === "none") throw new Error("no server execution generation");
    return disposition.instanceId;
  };
  const settled = <T>(promise: Promise<T>) =>
    promise.then(
      (value) => ({ value }) as const,
      (error: unknown) => ({ error }) as const,
    );
  /** Lets an invocation cross to the Worker and start before the publication begins. */
  const started = () => new Promise((resolve) => setTimeout(resolve, 50));
  const until = async (condition: () => boolean | Promise<boolean>, timeoutMs = 5_000) => {
    const deadline = Date.now() + timeoutMs;
    while (!(await condition())) {
      if (Date.now() > deadline) throw new Error("condition not reached");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  const STALE_INVOCATION = {
    code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
    fault: "user",
    reason: "unknown-server-reference",
    repair: { id: "use-opaque-operation-ref", params: { reason: "unknown-server-reference" } },
  };

  const STORE = 'export function label(): string { return "store"; }\n';
  const SAVE_NUMBER =
    'export async function save(n: number): Promise<number> { "use server"; return n + 1; }';
  // A parameter's type is no part of what the host admits a call against (the operation's
  // argument contract has one untyped element per parameter): a second parameter changes it.
  const SAVE_STRING =
    'export async function save(n: string, suffix?: string): Promise<string> { "use server"; return "s:" + n + (suffix ?? ""); }';
  /** `load0` counts calls in module state; `slow` and `grant` span an await. */
  const ops = (
    tag: string,
    edit: { readonly head?: string; readonly save?: string; readonly extra?: string } = {},
  ) => `import { label } from "./store";
import { Storage } from "karst/storage";
import { GET } from "@solidjs/web/server-functions";
${edit.head ?? ""}let calls = 0;
export async function load0(): Promise<string> { "use server"; calls += 1; return "${tag}:" + calls; }
${edit.save ?? SAVE_NUMBER}
export const readTag = GET(async (): Promise<string> => { "use server"; return label(); });
export async function slow(ms: number): Promise<string> {
  "use server";
  await new Promise((resolve) => setTimeout(resolve, ms));
  return "${tag}";
}
export async function grant(): Promise<unknown> { "use server"; return await Storage.grantUpload({ accept: "image/png" }); }
${edit.extra ?? ""}`;
  /** The client root: a Router query per `queries` name and an action per `actions` name. */
  const app = (
    options: {
      readonly queries?: readonly string[];
      readonly actions?: readonly string[];
    } = {},
  ) => {
    const queries = options.queries ?? ["readTag"];
    const actions = options.actions ?? ["load0", "save", "slow", "grant"];
    const router = queries.length === 0 ? "action" : "action, query, createAsync";
    return `import { ${router} } from "@solidjs/router";
import { ${[...queries, ...actions].join(", ")} } from "./ops";
${queries.map((name) => `const ${name}Query = query(${name}, "${name}");`).join("\n")}
${actions.map((name) => `const ${name}Action = action(${name}, "${name}");`).join("\n")}
export function App() {
${
  queries.length === 0
    ? "  return <main />;"
    : `  const value = createAsync(() => Promise.all([${queries.map((name) => `${name}Query()`).join(", ")}]));
  return <main>{String(value())}</main>;`
}
}
`;
  };
  const count = (tag: string, authority = false) =>
    authority
      ? `import { currentUser } from "karst/auth";
export function GET() { return { tag: "${tag}", user: currentUser()?.id ?? null }; }
`
      : `export function GET() { return { tag: "${tag}" }; }\n`;
  /** A body whose second chunk waits for `POST`; the module state is its own. */
  const GATED = `const release: (() => void)[] = [];
export function GET() {
  let step = 0;
  return new Response(new ReadableStream({
    pull: async (controller: ReadableStreamDefaultController<Uint8Array>) => {
      step = step + 1;
      if (step === 1) {
        controller.enqueue(new TextEncoder().encode("one"));
        return;
      }
      await new Promise<void>((resolve) => { release.push(resolve); });
      controller.enqueue(new TextEncoder().encode("two"));
      controller.close();
    },
  }));
}
export function POST() {
  const next = release.pop();
  if (next === undefined) return "waiting";
  next();
  return "opened";
}
`;
  /** `tag` is `load0`'s and `slow`'s; every other file is the same in every image. */
  const files = (tag: string, overrides: Readonly<Record<string, string>> = {}) => ({
    "src/store.ts": STORE,
    "src/ops.ts": ops(tag),
    "src/App.tsx": app(),
    "app/routes/api/count.ts": count("a"),
    "app/routes/api/gated.ts": GATED,
    ...overrides,
  });
  const imageA = () => nativeImage("reimport-a", files("a"));
  const imageB = () => nativeImage("reimport-b", files("b"));
  const imageC = () => nativeImage("reimport-c", files("c"));
  /** B with `save`'s argument contract changed (a second parameter; a string result). */
  const imageSaveString = () =>
    nativeImage(
      "reimport-save-string",
      files("b", { "src/ops.ts": ops("b", { save: SAVE_STRING }) }),
    );

  it("re-imports a body edit into the predecessor's Worker: new code under both aliases, edited module state restarts", async () => {
    const { executor, workers } = await executorOf();
    const [a, b] = await Promise.all([imageA(), imageB()]);
    const created = await publish(executor, a);
    expect(created.kind).toBe("created");
    await expect(call(executor, a, "load0")).resolves.toBe("a:1");
    await expect(call(executor, a, "load0")).resolves.toBe("a:2");
    const { value: updated, counts } = await observeWork(() => publish(executor, b, a));
    expect(updated).toEqual({
      kind: "updated",
      serverExecutionImageId: b.sei,
      instanceId: instanceOf(created),
    });
    expect(counts.get("server-host.reimport.applied")).toBe(1);
    expect(workers).toHaveLength(1);
    expect(executor.dispositionFor(b.imageId)).toMatchObject({
      kind: "updated",
      instanceId: instanceOf(created),
    });
    // Same instance, another execution identity: what A's alias was admitted under is not B's.
    const before = executor.executionIdentityFor(a.imageId);
    const after = executor.executionIdentityFor(b.imageId);
    expect([before, after]).toEqual([
      expect.stringMatching(`^${instanceOf(created)}/`),
      expect.stringMatching(`^${instanceOf(created)}/`),
    ]);
    expect(after).not.toBe(before);
    await expect(call(executor, b, "load0")).resolves.toBe("b:1");
    // A page still on A calls a route whose contract did not change: it runs B's code (Q1).
    await expect(call(executor, a, "load0")).resolves.toBe("b:2");
  });

  it("re-imports an edit to a module of GET definitions in place, and serves what a cold start serves", async () => {
    // A `GET(...)` definition is a server function declaration: its module has no load effect and
    // no state, so an edit re-imports it; the re-imported Worker must answer as a fresh one does.
    const READS = (tag: string) => `import { GET } from "@solidjs/web/server-functions";
export const readTag = GET(async (): Promise<string> => { "use server"; return "${tag}"; });
export const readNamed = GET(async function readNamed(n: number): Promise<string> { "use server"; return "${tag}:" + n; });
`;
    const APP = `import { query, createAsync } from "@solidjs/router";
import { readTag, readNamed } from "./reads";
const tagQuery = query(readTag, "readTag");
const namedQuery = query(readNamed, "readNamed");
export function App() {
  const value = createAsync(() => Promise.all([tagQuery(), namedQuery(1)]));
  return <main>{String(value())}</main>;
}
`;
    const image = (v: string, tag: string) =>
      nativeImage(v, { "src/reads.ts": READS(tag), "src/App.tsx": APP });
    const [a, b] = await Promise.all([image("reimport-get-a", "a"), image("reimport-get-b", "b")]);
    const reads = (executor: ModuleExecutor, alias: NativeImage) =>
      Promise.all([call(executor, alias, "readTag"), call(executor, alias, "readNamed", [2])]);
    const warm = await executorOf();
    const created = await publish(warm.executor, a);
    await expect(reads(warm.executor, a)).resolves.toEqual(["a", "a:2"]);
    const { value: updated, counts } = await observeWork(() => publish(warm.executor, b, a));
    expect(updated).toEqual({
      kind: "updated",
      serverExecutionImageId: b.sei,
      instanceId: instanceOf(created),
    });
    expect(counts.get("server-host.reimport.applied")).toBe(1);
    expect(warm.workers).toHaveLength(1);
    const cold = await executorOf();
    await expect(publish(cold.executor, b)).resolves.toMatchObject({
      kind: "created",
      serverExecutionImageId: b.sei,
    });
    const coldReads = await reads(cold.executor, b);
    expect(coldReads).toEqual(["b", "b:2"]);
    await expect(reads(warm.executor, b)).resolves.toEqual(coldReads);
    // A page still on A reads B's code, as after a cold start under B.
    await expect(reads(warm.executor, a)).resolves.toEqual(coldReads);
  });

  it("re-imports a revert to A's code instead of reusing the Worker, and runs A's code", async () => {
    const { executor, workers } = await executorOf();
    const [a, b] = await Promise.all([imageA(), imageB()]);
    // A's server execution under another image: reuse would match the Worker's boot image.
    const again = await nativeImage("reimport-a-again", files("a"));
    expect(again.sei).toBe(a.sei);
    expect(again.imageId).not.toBe(a.imageId);
    const created = await publish(executor, a);
    await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
    await expect(call(executor, b, "load0")).resolves.toBe("b:1");
    const { value: reverted, counts } = await observeWork(() => publish(executor, again, b));
    expect(reverted).toEqual({
      kind: "updated",
      serverExecutionImageId: a.sei,
      instanceId: instanceOf(created),
    });
    expect(counts.get("server-host.reimport.applied")).toBe(1);
    expect(workers).toHaveLength(1);
    // The same execution image as A's boot, re-imported: module state restarted, so another
    // execution identity.
    const boot = executor.executionIdentityFor(a.imageId);
    expect(boot).toEqual(expect.any(String));
    expect(executor.executionIdentityFor(again.imageId)).not.toBe(boot);
    await expect(call(executor, again, "load0")).resolves.toBe("a:1");
  });

  it("links each revision's copies through its own module table: a retained module, earlier copies, a delayed dynamic import", async () => {
    // `shared` is retained by every revision; a stateless module shows its instance only by
    // linking at all (a state probe would make it `retained-state`).
    const SHARED = 'export function shared(): string { return "s"; }\n';
    const x = (tag: string) => `import { shared } from "./shared";
export function x(): string { return "${tag}" + shared(); }
`;
    const y = (tag: string) => `import { shared } from "./shared";
import { x } from "./x";
export function y(): string { return "${tag}" + shared() + ":" + x(); }
export async function later(ms: number): Promise<string> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return x();
}
`;
    const OPS = `import { x } from "./x";
import { y, later } from "./y";
export async function read(): Promise<{ x: string; y: string }> {
  "use server";
  return { x: x(), y: y() };
}
export async function delayed(ms: number): Promise<string> { "use server"; return later(ms); }
`;
    const image = (v: string, xTag: string, yTag: string) =>
      nativeImage(
        v,
        {
          "src/shared.ts": SHARED,
          "src/x.ts": x(xTag),
          "src/y.ts": y(yTag),
          "src/ops.ts": OPS,
          "src/App.tsx": app({ queries: [], actions: ["read", "delayed"] }),
        },
        // Derivation refuses a dynamic import in compiled server code; the emitted copy's
        // `later` resolves `./x` only after its wait.
        [["src/y.js", /return x\(\);(\s*\}\s*)$/u, 'return (await import("./x.js")).x();$1']],
      );
    const [a, r1, r2, r3] = await Promise.all([
      image("reimport-resolution-a", "x1", "y1"),
      image("reimport-resolution-1", "x2", "y1"),
      image("reimport-resolution-2", "x2", "y2"),
      image("reimport-resolution-3", "x3", "y2"),
    ]);
    const { executor, workers } = await executorOf();
    const created = await publish(executor, a);
    await expect(call(executor, a, "delayed", [0])).resolves.toBe("x1s");
    // Revision 1 reloads x and its importers y and ops.
    await expect(publish(executor, r1, a)).resolves.toMatchObject({
      kind: "updated",
      instanceId: instanceOf(created),
    });
    await expect(call(executor, r1, "read")).resolves.toEqual({ x: "x2s", y: "y1s:x2s" });
    // Revision 2 reloads y and ops only: the new y links to revision 1's x, the current copy.
    await expect(publish(executor, r2, r1)).resolves.toMatchObject({ kind: "updated" });
    await expect(call(executor, r2, "read")).resolves.toEqual({ x: "x2s", y: "y2s:x2s" });
    // Revision 2's y waits, revision 3 reloads x, then that old copy imports `./x`.
    const delayed = call(executor, r2, "delayed", [400]);
    await started();
    await expect(publish(executor, r3, r2)).resolves.toMatchObject({ kind: "updated" });
    await expect(call(executor, r3, "read")).resolves.toEqual({ x: "x3s", y: "y2s:x3s" });
    await expect(delayed).resolves.toBe("x2s");
    expect(workers).toHaveLength(1);
  });

  describe("call-time compatibility", () => {
    it("refuses an older-revision call whose route's argument contract changed; an unchanged route runs", async () => {
      const { executor } = await executorOf();
      const [a, b] = await Promise.all([imageA(), imageSaveString()]);
      await publish(executor, a);
      await expect(call(executor, a, "save", [1])).resolves.toBe(2);
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      await expect(call(executor, a, "save", [1])).rejects.toMatchObject(STALE_INVOCATION);
      await expect(call(executor, b, "save", ["1"])).resolves.toBe("s:1");
      await expect(call(executor, a, "load0")).resolves.toBe("b:1");
    });

    it("refuses an older-revision call whose route was removed; an unchanged route runs", async () => {
      const { executor } = await executorOf();
      const a = await imageA();
      const b = await nativeImage(
        "reimport-save-removed",
        files("b", {
          "src/ops.ts": ops("b", { save: "" }),
          "src/App.tsx": app({ actions: ["load0", "slow", "grant"] }),
        }),
      );
      await publish(executor, a);
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      await expect(call(executor, a, "save", [1])).rejects.toMatchObject(STALE_INVOCATION);
      await expect(call(executor, a, "load0")).resolves.toBe("b:1");
    });

    it("refuses every older-revision call once a query was added: the old call binds no producer the new code may read", async () => {
      const { executor } = await executorOf();
      const a = await imageA();
      const b = await nativeImage(
        "reimport-query-added",
        files("b", {
          "src/ops.ts": ops("b", {
            extra:
              'export const readOther = GET(async (): Promise<string> => { "use server"; return "other"; });\n',
          }),
          "src/App.tsx": app({ queries: ["readTag", "readOther"] }),
        }),
      );
      await publish(executor, a);
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      await expect(call(executor, a, "load0")).rejects.toMatchObject(STALE_INVOCATION);
      await expect(call(executor, b, "load0")).resolves.toBe("b:1");
    });

    it("refuses an older-revision HTTP request whose entry's authority changed (KST_HTTP_HANDLER_SUPERSEDED); an unchanged entry runs", async () => {
      const { executor } = await executorOf();
      // With effects analysis on: off mode gives every entry one constant authority.
      const a = await nativeImage("reimport-a", files("a"), [], true);
      // Only the route file changes: its handler gains a capability import.
      const b = await nativeImage(
        "reimport-http-authority",
        files("a", { "app/routes/api/count.ts": count("b", true) }),
        [],
        true,
      );
      expect(b.httpEntry("GET", "/api/count").binding.capabilityImports).not.toEqual(
        a.httpEntry("GET", "/api/count").binding.capabilityImports,
      );
      await publish(executor, a);
      expect(JSON.parse(text((await http(executor, a, "GET", "/api/count")).body.head))).toEqual({
        tag: "a",
      });
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      await expect(http(executor, a, "GET", "/api/count")).rejects.toMatchObject({
        code: "KST_HTTP_HANDLER_SUPERSEDED",
        repair: { id: "retry-http-request", params: { method: "GET", path: "/api/count" } },
      });
      // The host passes the request's user to an entry that imports `currentUser`.
      const asAnonymous = { currentUser: null };
      expect(
        JSON.parse(text((await http(executor, b, "GET", "/api/count", asAnonymous)).body.head)),
      ).toEqual({ tag: "b", user: null });
      expect(text((await http(executor, a, "POST", "/api/gated")).body.head)).toBe("waiting");
    });

    it("serves an added route and an added first query after the re-import", async () => {
      // The image already carries the Router package (`int`, a pure parameter test), so adding
      // the first query changes no package; `ops` holds no state, as `App` (new) imports it.
      const OPS = (extra = "") => `import { label } from "./store";
import { int } from "@solidjs/router";
import { GET } from "@solidjs/web/server-functions";
export async function save(n: number): Promise<number> { "use server"; return int(String(n)) ? n + 1 : 0; }
export const readTag = GET(async (): Promise<string> => { "use server"; return label(); });
${extra}`;
      const [a, b] = await Promise.all([
        nativeImage("reimport-first-query-a", {
          "src/store.ts": STORE,
          "src/ops.ts": OPS(),
          "src/App.tsx": app({ queries: [], actions: ["save"] }),
        }),
        nativeImage("reimport-first-query-b", {
          "src/store.ts": STORE,
          "src/ops.ts": OPS(
            'export async function extra(): Promise<string> { "use server"; return "extra"; }\n',
          ),
          "src/App.tsx": app({ queries: ["readTag"], actions: ["save", "extra"] }),
        }),
      ]);
      expect(Object.keys(a.artifact.serverModules ?? {})).not.toContain("src/App.js");
      const { executor, workers } = await executorOf();
      await publish(executor, a);
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      expect(workers).toHaveLength(1);
      await expect(call(executor, b, "extra")).resolves.toBe("extra");
      // The call carries B's query binding; the Worker admits the producer B added.
      await expect(call(executor, b, "readTag")).resolves.toBe("store");
    });

    it("refuses an older-revision call through operation ingress", async () => {
      const [a, b] = await Promise.all([imageA(), imageSaveString()]);
      const host = await openReimportHost([a, b]);
      /** The refusal an ingress response carries, before or after acceptance. */
      const faultOf = (response: unknown) => {
        const shaped = response as {
          readonly ok: boolean;
          readonly value?: { readonly outcome?: { readonly fault?: unknown } };
        };
        return shaped.ok ? shaped.value?.outcome?.fault : shaped;
      };
      try {
        await host.activate(a);
        // The page loaded under A keeps A's pin across the next activation.
        const pinned = host.pin();
        try {
          await expect(host.invoke(a, pinned, "save", [1])).resolves.toMatchObject({
            ok: true,
            value: { outcome: { kind: "succeeded", result: 2 } },
          });
          await expect(host.activate(b)).resolves.toMatchObject({
            execution: { kind: "updated" },
          });
          expect(faultOf(await host.invoke(a, pinned, "save", [1]))).toMatchObject({
            code: "KST_SERVER_OPERATION_IDENTITY_REFUSED",
            fault: "user",
          });
        } finally {
          pinned.release();
        }
        const current = host.pin();
        try {
          await expect(host.invoke(b, current, "save", ["1"])).resolves.toMatchObject({
            ok: true,
            value: { outcome: { kind: "succeeded", result: "s:1" } },
          });
        } finally {
          current.release();
        }
      } finally {
        await host.close();
      }
    });
  });

  describe("calls overlapping a re-import (no hold, no drain)", () => {
    it("finishes a call resolved before apply on the old function; the publication does not wait for it", async () => {
      const { executor } = await executorOf();
      const [a, b] = await Promise.all([imageA(), imageB()]);
      const created = await publish(executor, a);
      const order: string[] = [];
      const slow = call(executor, a, "slow", [400]).then((value) => {
        order.push("slow");
        return value;
      });
      await started();
      const updated = await publish(executor, b, a);
      order.push("publish");
      expect(updated).toMatchObject({ kind: "updated", instanceId: instanceOf(created) });
      await expect(slow).resolves.toBe("a");
      expect(order).toEqual(["publish", "slow"]);
    });

    it("never runs new code with an older revision's arguments for a call dispatched across apply", async () => {
      const { executor } = await executorOf();
      const [a, b] = await Promise.all([imageA(), imageSaveString()]);
      await publish(executor, a);
      const publication = settled(publish(executor, b, a));
      let published = false;
      void publication.then(() => {
        published = true;
      });
      const raced: Promise<{ value: unknown } | { error: unknown }>[] = [];
      while (!published) {
        raced.push(settled(call(executor, a, "save", [1])));
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      expect(await publication).toMatchObject({ value: { kind: "updated" } });
      // Dispatched before apply it ran A's function; after, the stale check refused it.
      for (const outcome of await Promise.all(raced)) {
        if ("value" in outcome) expect(outcome.value).toBe(2);
        else expect(outcome.error).toMatchObject(STALE_INVOCATION);
      }
      await expect(call(executor, a, "save", [1])).rejects.toMatchObject(STALE_INVOCATION);
    });

    it("streams an HTTP body that spans apply to its end", async () => {
      const { executor } = await executorOf();
      const [a, b] = await Promise.all([imageA(), imageB()]);
      await publish(executor, a);
      const { body } = await http(executor, a, "GET", "/api/gated");
      expect([body.complete, text(body.head)]).toEqual([false, "one"]);
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      const second = body.next();
      // The route module is retained: B's request releases the body A's request started.
      await until(
        async () => text((await http(executor, b, "POST", "/api/gated")).body.head) === "opened",
      );
      expect(text((await second)!)).toBe("two");
      await expect(body.next()).resolves.toBeNull();
      await body.settled;
      expect(body.ended).toBe(true);
    });

    it("settles a capability call that spans apply into the function that made it", async () => {
      const { executor } = await executorOf();
      const [a, b] = await Promise.all([imageA(), imageB()]);
      await publish(executor, a);
      const calls: (readonly string[])[] = [];
      let answer!: (value: unknown) => void;
      const answered = new Promise((resolve) => {
        answer = resolve;
      });
      const granted = call(executor, a, "grant", [], {
        capabilityCall: (path) => {
          calls.push(path);
          return answered;
        },
      });
      try {
        await until(() => calls.length > 0);
        await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      } finally {
        // An admitted capability call holds disposal until it settles.
        answer({ ref: "grant-a" });
      }
      await expect(granted).resolves.toEqual({ ref: "grant-a" });
      expect(calls).toEqual([["storage", "grantUpload"]]);
    });

    it("a discarded re-import changes nothing, and a later edit re-imports", async () => {
      const { executor, workers } = await executorOf();
      const [a, b, c] = await Promise.all([imageA(), imageB(), imageC()]);
      const created = await publish(executor, a);
      const prepared = await prepare(executor, b, a);
      await prepared.discard();
      await expect(call(executor, a, "load0")).resolves.toBe("a:1");
      expect(executor.dispositionFor(b.imageId)).toBeUndefined();
      await expect(publish(executor, c, a)).resolves.toMatchObject({
        kind: "updated",
        instanceId: instanceOf(created),
      });
      await expect(call(executor, c, "load0")).resolves.toBe("c:1");
      expect(workers).toHaveLength(1);
    });
  });

  describe("interpreted code", () => {
    type Interpreted = Awaited<ReturnType<typeof admittedInterpreted>>;
    const publishInterpreted = (
      executor: ModuleExecutor,
      target: Interpreted,
      predecessor?: Interpreted,
    ) =>
      executor.activateVersion(
        target.imageId,
        target.artifact.serverModules,
        target.artifact.routes,
        target.artifact.serverPackages ?? [],
        target.artifact.v,
        target.interpreted,
        target.selected,
        predecessor?.imageId,
      );
    const invoke = (
      executor: ModuleExecutor,
      target: Interpreted,
      id: string,
      args: readonly unknown[] = [],
    ) => executor.invoke(target.imageId, id, args, linkedRequest(id));

    it("re-imports past interpreted code that calls nothing reloaded; calling a reloaded module takes a new generation (live-binding)", async () => {
      const ENTRY = `"use server";
import { tool } from "./tools";
let visits = 0;
export function hit() { visits += 1; return { visits, tool: tool() }; }
`;
      const tools = (tag: string) => `"use esm";\nexport function tool() { return "${tag}"; }\n`;
      const other = (tag: string) =>
        `"use server";\n"use esm";\nexport function other() { return "${tag}"; }\n`;
      const image = (toolTag: string, otherTag: string) =>
        interpretedImage({
          sources: {
            "app/main.tsx": ENTRY,
            "app/tools.tsx": tools(toolTag),
            "app/other.tsx": other(otherTag),
          },
        });
      const a = await image("t1", "o1");
      const b = await image("t1", "o2");
      const c = await image("t2", "o2");
      expect(b.interpreted.recordId).toBe(a.interpreted.recordId);
      const { executor, workers } = await executorOf();
      const created = await publishInterpreted(executor, a);
      await expect(invoke(executor, a, a.routeId("hit"))).resolves.toEqual({
        visits: 1,
        tool: "t1",
      });
      // `other` is a compiled route no interpreted code imports.
      const { value: updated, counts: reimported } = await observeWork(() =>
        publishInterpreted(executor, b, a),
      );
      expect(updated).toMatchObject({ kind: "updated", instanceId: instanceOf(created) });
      if (updated.kind === "none" || created.kind === "none") throw new Error("no generation");
      expect(updated.interpreterInstanceId).toBe(created.interpreterInstanceId);
      expect(reimported.get("server-host.reimport.applied")).toBe(1);
      await expect(invoke(executor, b, b.moduleRouteId("other"))).resolves.toBe("o2");
      await expect(invoke(executor, b, b.routeId("hit"))).resolves.toEqual({
        visits: 2,
        tool: "t1",
      });
      // The interpreted record binds `tools`: its edit cannot re-import.
      const { value: fallback, counts } = await observeWork(() =>
        publishInterpreted(executor, c, b),
      );
      expect(fallback).toMatchObject({
        kind: "created",
        stateReset: { code: "KST_SERVER_STATE_RESET", reason: "execution-image-changed" },
      });
      expect(counts.get("server-host.reimport.ineligible.live-binding")).toBe(1);
      expect(workers).toHaveLength(2);
      await expect(invoke(executor, c, c.routeId("hit"))).resolves.toEqual({
        visits: 1,
        tool: "t2",
      });
    });

    it("an activation that decides while an early in-place update still prepares waits for it and re-imports", async () => {
      const entry = (step: number) => `"use server";
import { tool } from "./tools";
let visits = 0;
export function hit() { visits += ${String(step)}; return { visits, tool: tool() }; }
`;
      const image = (step: number, otherTag: string) =>
        interpretedImage({
          sources: {
            "app/main.tsx": entry(step),
            "app/tools.tsx": '"use esm";\nexport function tool() { return "t"; }\n',
            "app/other.tsx": `"use server";\n"use esm";\nexport function other() { return "${otherTag}"; }\n`,
          },
        });
      const a = await image(1, "o1");
      // B re-imports `other` into A's Worker; C updates A's interpreted record in place.
      const b = await image(1, "o2");
      const c = await image(2, "o1");
      expect(b.interpreted.recordId).toBe(a.interpreted.recordId);
      expect(c.interpreted.recordId).not.toBe(a.interpreted.recordId);
      const { executor, workers } = await executorOf();
      await publishInterpreted(executor, a);
      await expect(invoke(executor, a, a.routeId("hit"))).resolves.toEqual({
        visits: 1,
        tool: "t",
      });
      const preparing = executor.prepareEarly(
        c.imageId,
        c.artifact.serverModules,
        c.artifact.routes,
        c.artifact.serverPackages ?? [],
        c.artifact.v,
        c.selected,
        a.imageId,
        c.interpreted,
      );
      const { value: updated, counts } = await observeWork(() =>
        publishInterpreted(executor, b, a),
      );
      expect(updated).toMatchObject({ kind: "updated" });
      expect(updated).not.toHaveProperty("stateReset");
      expect(counts.get("server-host.reimport.applied")).toBe(1);
      expect(counts.get("server-host.early.discarded.superseded")).toBe(1);
      await expect(preparing).resolves.toMatchObject({ imageKey: c.imageId });
      await expect(invoke(executor, b, b.moduleRouteId("other"))).resolves.toBe("o2");
      await expect(invoke(executor, b, b.routeId("hit"))).resolves.toEqual({
        visits: 2,
        tool: "t",
      });
      expect(workers).toHaveLength(1);
    });

    // An interpreter instance cannot gain a binding in place (KST_SERVER_STATE_RESET `roster-changed`), and one
    // that binds a reloaded module blocks the re-import (`live-binding`): after a re-import an
    // in-place update binds only modules no re-import reloaded, through the current revision.
    it("updates an interpreter instance in place after a re-import, against the re-imported revision", async () => {
      const entry = (step: number) => `"use server";
import { esmTag } from "./esm";
let visits = 0;
export function hit() { visits += ${step}; return { visits, tag: esmTag() }; }
`;
      const esm = '"use esm";\nexport function esmTag() { return "esm"; }\n';
      const other = (tag: string) =>
        `"use server";\n"use esm";\nexport function other() { return "${tag}"; }\n`;
      const image = (step: number, otherTag: string) =>
        interpretedImage({
          sources: {
            "app/main.tsx": entry(step),
            "app/esm.tsx": esm,
            "app/other.tsx": other(otherTag),
          },
        });
      const a = await image(1, "o1");
      const b = await image(1, "o2");
      const c = await image(2, "o2");
      const { executor, workers } = await executorOf();
      await publishInterpreted(executor, a);
      await expect(invoke(executor, a, a.routeId("hit"))).resolves.toEqual({
        visits: 1,
        tag: "esm",
      });
      await expect(publishInterpreted(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      // C changes only the interpreted code: an in-place interpreted update of B, whose
      // descriptor is revision 1's.
      const { value: updated, counts } = await observeWork(() =>
        publishInterpreted(executor, c, b),
      );
      expect(updated).toMatchObject({ kind: "updated" });
      expect(counts.get("server-host.interpreted-update")).toBe(1);
      await expect(invoke(executor, c, c.routeId("hit"))).resolves.toEqual({
        visits: 3,
        tag: "esm",
      });
      await expect(invoke(executor, c, c.moduleRouteId("other"))).resolves.toBe("o2");
      expect(workers).toHaveLength(1);
    });

    // A call carries its image's query bindings; an in-place update keeps the execution revision,
    // so the Worker tells the changed interpreted producer set apart and refuses the call stale.
    it("refuses a call under the older image as stale (KST_SERVER_OPERATION_IDENTITY_REFUSED) once an in-place update moved its query to a new module", async () => {
      const OPS = `import { settle } from "./tools";
let calls = 0;
export async function hit(): Promise<number> { "use server"; calls += 1; return calls; }
export async function slow(ms: number): Promise<number> { "use server"; await settle(ms); calls += 1; return calls; }
`;
      const files = (module: string, name: string) => ({
        "src/tools.ts":
          '"use esm";\nexport function settle(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }\n',
        "src/ops.ts": OPS,
        "src/ping.ts":
          '"use esm";\nexport async function ping(): Promise<string> { "use server"; return "pong"; }\n',
        [`src/${module}.ts`]: `import { GET } from "@solidjs/web/server-functions";\nexport const ${name} = GET(async (): Promise<string> => { "use server"; return "${name}"; });\n`,
        "src/App.tsx": `import { action, query, createAsync } from "@solidjs/router";
import { hit, slow } from "./ops";
import { ping } from "./ping";
import { ${name} } from "./${module}";
const ${name}Query = query(${name}, "${name}");
const hitAction = action(hit, "hit");
const slowAction = action(slow, "slow");
const pingAction = action(ping, "ping");
export function App() {
  const value = createAsync(() => ${name}Query());
  return <main>{String(value())}</main>;
}
`,
      });
      const [a, b] = await Promise.all([
        nativeImage("producer-move-a", files("old", "readOld"), [], undefined, true),
        nativeImage("producer-move-b", files("more", "readMore"), [], undefined, true),
      ]);
      const record = (target: NativeImage) => interpretedRecordOf(target.artifact)!;
      const queryProducers = (target: NativeImage) =>
        record(target).units.flatMap((unit) =>
          (
            (
              unit as {
                readonly server?: {
                  readonly queries: readonly { modulePath: string; exportName: string }[];
                } | null;
              }
            ).server?.queries ?? []
          ).map((row) => `${row.modulePath}#${row.exportName}`),
        );
      expect(queryProducers(a)).toEqual(["src/App.tsx#readOldQuery"]);
      expect(queryProducers(b)).toEqual(["src/App.tsx#readMoreQuery"]);
      const versionArgs = (target: NativeImage) =>
        [
          target.imageId,
          target.artifact.serverModules,
          target.artifact.routes,
          target.artifact.serverPackages ?? [],
          target.artifact.v,
          record(target),
          target.selected,
        ] as const;
      const run = (alias: NativeImage, id: string, args: readonly unknown[] = []) =>
        executor.invoke(alias.imageId, id, args, linkedRequest(id));
      const route = (target: NativeImage, name: string) =>
        interpretedRouteOf(target.artifact, name).handler.id;
      const { executor, workers } = await executorOf();
      await executor.activateVersion(...versionArgs(a));
      await expect(run(a, route(a, "hit"))).resolves.toBe(1);
      await expect(run(a, a.routeId("ping"))).resolves.toBe("pong");
      const prepared = await executor.prepareVersion(...versionArgs(b), a.imageId);
      const slow = run(a, route(a, "slow"), [200]);
      await started();
      const { value: publication, counts } = await observeWork(async () => {
        const publishing = prepared.publish();
        // Held while the update drains; its route is unchanged, its query bindings are A's.
        const held = settled(run(a, route(a, "hit")));
        return { updated: await publishing, held: await held };
      });
      expect(publication.updated).toMatchObject({ kind: "updated" });
      expect(counts.get("server-host.interpreted-update")).toBe(1);
      await expect(slow).resolves.toBe(2);
      expect(publication.held).toMatchObject({ error: STALE_INVOCATION });
      // An ESM route of the older image carries the same bindings and refuses the same way.
      await expect(run(a, a.routeId("ping"))).rejects.toMatchObject(STALE_INVOCATION);
      // The stale call never ran; B's calls serve.
      await expect(run(b, route(b, "hit"))).resolves.toBe(3);
      await expect(run(b, b.routeId("ping"))).resolves.toBe("pong");
      expect(workers).toHaveLength(1);
    });
  });

  describe("fallbacks", () => {
    it("takes a new generation for an ineligible edit (a load-time effect)", async () => {
      const { executor, workers } = await executorOf();
      const a = await imageA();
      const b = await nativeImage(
        "reimport-load-effect",
        files("b", { "src/ops.ts": ops("b", { head: "const started = Date.now();\n" }) }),
      );
      const created = await publish(executor, a);
      const { value: fallback, counts } = await observeWork(() => publish(executor, b, a));
      expect(fallback.kind).toBe("created");
      expect(instanceOf(fallback)).not.toBe(instanceOf(created));
      expect(counts.get("server-host.reimport.ineligible.load-effects")).toBe(1);
      expect(workers).toHaveLength(2);
      await expect(call(executor, b, "load0")).resolves.toBe("b:1");
    });

    it("falls back when prepare refuses: a reloaded importer of a removed export fails to link", async () => {
      const { executor } = await executorOf();
      const a = await nativeImage(
        "reimport-gone-a",
        files("a", {
          "src/store.ts": `${STORE}export function gone(): string { return "gone"; }\n`,
        }),
      );
      // B removes `gone` from store; its ops copy still imports it.
      const b = await nativeImage("reimport-gone-b", files("b"), [
        ["src/ops.js", /^/u, 'import { gone } from "./store.js";\nvoid gone;\n'],
      ]);
      const created = await publish(executor, a);
      const { value: outcome, counts } = await observeWork(() => settled(publish(executor, b, a)));
      expect(counts.get("server-host.reimport.fallback.prepare-refused")).toBe(1);
      // The new generation cannot link B either.
      expect(outcome).toMatchObject({ error: { code: "KST_SERVER_MODULE_UNAVAILABLE" } });
      expect(executor.dispositionFor(a.imageId)).toMatchObject({ instanceId: instanceOf(created) });
      await expect(call(executor, a, "load0")).resolves.toBe("a:1");
    });

    it("takes a new generation once the generation's re-imports reach the cap (generation-full)", async () => {
      const { executor, workers } = await executorOf({ serverReimportsPerGeneration: 1 });
      const [a, b, c] = await Promise.all([imageA(), imageB(), imageC()]);
      await publish(executor, a);
      await expect(publish(executor, b, a)).resolves.toMatchObject({ kind: "updated" });
      const { value: fallback, counts } = await observeWork(() => publish(executor, c, b));
      expect(fallback.kind).toBe("created");
      expect(counts.get("server-host.reimport.ineligible.generation-full")).toBe(1);
      expect(workers).toHaveLength(2);
      await expect(call(executor, c, "load0")).resolves.toBe("c:1");
    });

    it("falls back when the reimport directory cannot be written (write-failed)", async () => {
      const { executor, workers, root } = await executorOf();
      const [a, b] = await Promise.all([imageA(), imageB()]);
      await publish(executor, a);
      // Copies are written under `<generation>/__karst/reimport/<n>/`; a file there blocks
      // every revision directory.
      const generations = join(root, REIMPORT_TENANT, a.imageId, "module-executor");
      const [generation] = await readdir(generations);
      await mkdir(join(generations, generation!, "__karst"), { recursive: true });
      await writeFile(join(generations, generation!, "__karst", "reimport"), "");
      const { value: fallback, counts } = await observeWork(() => publish(executor, b, a));
      expect(fallback.kind).toBe("created");
      expect(counts.get("server-host.reimport.fallback.write-failed")).toBe(1);
      expect(workers).toHaveLength(2);
      await expect(call(executor, b, "load0")).resolves.toBe("b:1");
    });

    it("falls back at the prepare deadline; the prepare completing late changes nothing", async () => {
      // The Worker sees `server-reimport-prepare` only after the prepare's bound, the executor's
      // `deadlineMs`, has passed. The bound has no watchdog: the Worker keeps serving A.
      let delayed = 0;
      const { executor, workers } = await executorOf({
        deadlineMs: 500,
        workerFactory: tappedWorkerFactory((message, worker) => {
          if (worker.workerIndex !== 0 || message.type !== "server-reimport-prepare") return "pass";
          delayed += 1;
          return { delayMs: 3_000 };
        }),
      });
      const [a, b] = await Promise.all([imageA(), imageB()]);
      await publish(executor, a);
      const { value: fallback, counts } = await observeWork(() => publish(executor, b, a));
      expect(fallback.kind).toBe("created");
      expect(delayed).toBe(1);
      expect(counts.get("server-host.reimport.fallback.prepare-timeout")).toBe(1);
      expect(workers).toHaveLength(2);
      await new Promise((resolve) => setTimeout(resolve, 3_500));
      await expect(call(executor, a, "load0")).resolves.toBe("a:1");
      await expect(call(executor, b, "load0")).resolves.toBe("b:1");
    }, 30_000);

    it("falls back when the predecessor retires between prepare and publish", async () => {
      const { executor, workers } = await executorOf();
      const [a, b] = await Promise.all([imageA(), imageB()]);
      await publish(executor, a);
      const prepared = await prepare(executor, b, a);
      await executor.disposeVersion(a.imageId);
      const { value: fallback, counts } = await observeWork(() => prepared.publish());
      expect(fallback.kind).toBe("created");
      expect(counts.get("server-host.reimport.fallback.predecessor-retired")).toBe(1);
      expect(workers).toHaveLength(2);
      await expect(call(executor, b, "load0")).resolves.toBe("b:1");
    });

    // A crash during prepare leaves no Worker to discard into (`predecessor-retired`); one during
    // apply leaves its registration unknown (`apply-failed`).
    for (const [phase, type, reason] of [
      ["prepare", "server-reimport-prepare", "predecessor-retired"],
      ["apply", "server-reimport-apply", "apply-failed"],
    ] as const) {
      it(`takes a new generation when the Worker crashes during ${phase}`, async () => {
        // The Worker dies as the phase's control message is posted, before reading it.
        let crashed = 0;
        const { executor, workers } = await executorOf({
          workerFactory: tappedWorkerFactory((message, worker) => {
            if (worker.workerIndex !== 0 || message.type !== type) return "pass";
            crashed += 1;
            worker.terminate();
            return "drop";
          }),
        });
        const [a, b] = await Promise.all([imageA(), imageB()]);
        const created = await publish(executor, a);
        const { value: fallback, counts } = await observeWork(() => publish(executor, b, a));
        expect(counts.get(`server-host.reimport.fallback.${reason}`)).toBe(1);
        expect(crashed).toBe(1);
        expect(fallback.kind).toBe("created");
        expect(instanceOf(fallback)).not.toBe(instanceOf(created));
        expect(workers).toHaveLength(2);
        await expect(call(executor, b, "load0")).resolves.toBe("b:1");
      });
    }
  });

  // A generation boots in two phases: Karst's runtime (W1), then, after the import permit, what
  // the image supplies (W2). An early generation is held at the permit until an activation of its
  // image adopts it.
  describe("two-phase Worker boot", () => {
    /** An image whose emitted `src/ops.js` appends one byte to `marker` when it is evaluated. */
    const markedImage = (v: string, marker: string) =>
      nativeImage(v, files("m"), [
        [
          "src/ops.js",
          /^/u,
          `globalThis.process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(marker)}, "x");\n`,
        ],
      ]);
    const markerOf = async () => {
      const directory = await mkdtemp(join(tmpdir(), "karst-two-phase-"));
      roots.push(directory);
      return join(directory, "evaluated");
    };
    const evaluations = (marker: string) =>
      readFile(marker, "utf8").then(
        (text) => text.length,
        () => 0,
      );
    const prepareEarly = (
      executor: ModuleExecutor,
      image: NativeImage,
      predecessor?: NativeImage,
    ) =>
      executor.prepareEarly(
        image.imageId,
        image.artifact.serverModules,
        image.artifact.routes,
        image.artifact.serverPackages ?? [],
        image.artifact.v,
        image.selected,
        predecessor?.imageId,
      );
    const activateWith = async (
      executor: ModuleExecutor,
      image: NativeImage,
      early: Parameters<ModuleExecutor["prepareVersion"]>[9],
      predecessor?: NativeImage,
    ) =>
      (
        await executor.prepareVersion(
          image.imageId,
          image.artifact.serverModules,
          image.artifact.routes,
          image.artifact.serverPackages ?? [],
          image.artifact.v,
          undefined,
          image.selected,
          predecessor?.imageId,
          "activate",
          early,
        )
      ).publish();
    /** The generation directories of `image` under the executor root. */
    const generations = (root: string, image: NativeImage) =>
      readdir(join(root, REIMPORT_TENANT, image.imageId, "module-executor")).catch(() => []);

    it("evaluates the image's server modules once, only after the import permit", async () => {
      const marker = await markerOf();
      const permits: number[] = [];
      const { executor, workers, root } = await executorOf({
        workerFactory: tappedWorkerFactory((message, worker) => {
          if (message.type === "import-permit") permits.push(worker.workerIndex);
          return "pass";
        }),
      });
      const image = await markedImage("two-phase-marker", marker);
      const early = await prepareEarly(executor, image);
      expect(early).toMatchObject({ imageKey: image.imageId, predecessorKey: undefined });
      expect(workers).toHaveLength(1);
      // The held Worker has its files and runtime but no alias, and nothing it supplies ran.
      expect(await generations(root, image)).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await evaluations(marker)).toBe(0);
      expect(permits).toEqual([]);
      expect(executor.dispositionFor(image.imageId)).toBeUndefined();

      const { value: created, counts } = await observeWork(() =>
        activateWith(executor, image, early),
      );
      expect(created.kind).toBe("created");
      expect(counts.get("server-host.early.adopted")).toBe(1);
      expect(permits).toEqual([0]);
      expect(workers).toHaveLength(1);
      await expect(call(executor, image, "load0")).resolves.toBe("m:1");
      expect(await evaluations(marker)).toBe(1);
      expect(await generations(root, image)).toHaveLength(1);
    });

    it("permits at once on the late path, so one boot sequence serves both", async () => {
      const marker = await markerOf();
      const { executor, workers } = await executorOf();
      const image = await markedImage("two-phase-late", marker);
      await expect(publish(executor, image)).resolves.toMatchObject({ kind: "created" });
      expect(workers).toHaveLength(1);
      expect(await evaluations(marker)).toBe(1);
    });

    it("discards an early generation booted against another predecessor and boots its own", async () => {
      const marker = await markerOf();
      // No re-import: A's successor needs a new generation.
      const { executor, workers, root } = await executorOf({ serverReimportsPerGeneration: 0 });
      const a = await imageA();
      const image = await markedImage("two-phase-predecessor", marker);
      const early = await prepareEarly(executor, image);
      expect(early).toBeDefined();
      await publish(executor, a);
      const { value: created, counts } = await observeWork(() =>
        activateWith(executor, image, early, a),
      );
      expect(created.kind).toBe("created");
      expect(counts.get("server-host.early.discarded.predecessor")).toBe(1);
      expect(counts.get("server-host.early.adopted")).toBeUndefined();
      // The held Worker never evaluated the image; the activation's own generation did, once.
      expect(workers).toHaveLength(3);
      expect(await evaluations(marker)).toBe(1);
      expect(await generations(root, image)).toHaveLength(1);
    });

    it("discards an early generation when the activation re-imports instead", async () => {
      const marker = await markerOf();
      const { executor, workers, root } = await executorOf();
      const a = await imageA();
      const image = await markedImage("two-phase-reimport", marker);
      const early = await prepareEarly(executor, image);
      await publish(executor, a);
      const { value: updated, counts } = await observeWork(() =>
        activateWith(executor, image, early, a),
      );
      expect(updated.kind).toBe("updated");
      expect(counts.get("server-host.early.discarded.path")).toBe(1);
      expect(workers).toHaveLength(2);
      expect(await evaluations(marker)).toBe(1);
      expect(await generations(root, image)).toEqual([]);
    });

    it("discards an early generation booted before a SQLite attach and boots its own", async () => {
      const marker = await markerOf();
      const { executor, workers } = await executorOf();
      const image = await markedImage("two-phase-engine", marker);
      const early = await prepareEarly(executor, image);
      executor.attachDatabaseEngine("sqlite");
      const { value: created, counts } = await observeWork(() =>
        activateWith(executor, image, early),
      );
      expect(created.kind).toBe("created");
      expect(counts.get("server-host.early.discarded.path")).toBe(1);
      expect(counts.get("server-host.early.adopted")).toBeUndefined();
      expect(workers).toHaveLength(2);
      expect(await evaluations(marker)).toBe(1);
    });

    it("takes the late path when the early Worker crashed before the activation", async () => {
      const marker = await markerOf();
      const handles: ReturnType<typeof nodeWorkerFactory>[] = [];
      const { executor, workers, root } = await executorOf({
        workerFactory: (url, options) => {
          const handle = nodeWorkerFactory(url, options);
          handles.push(handle);
          return handle;
        },
      });
      const image = await markedImage("two-phase-crash", marker);
      const early = await prepareEarly(executor, image);
      expect(early).toBeDefined();
      await handles[0]!.terminate();
      // The crashed held generation is removed without ever evaluating the image.
      await vi.waitFor(async () => expect(await generations(root, image)).toEqual([]));
      const { value: created, counts } = await observeWork(() =>
        activateWith(executor, image, early),
      );
      expect(created.kind).toBe("created");
      expect(counts.get("server-host.early.discarded.crashed")).toBe(1);
      expect(counts.get("server-host.early.adopted")).toBeUndefined();
      expect(workers).toHaveLength(2);
      await expect(call(executor, image, "load0")).resolves.toBe("m:1");
      expect(await evaluations(marker)).toBe(1);
    });

    it("prepares nothing early where the activation would not start a new generation", async () => {
      const { executor, workers } = await executorOf();
      const [a, b] = await Promise.all([imageA(), imageB()]);
      await publish(executor, a);
      // B re-imports into A's Worker: nothing to boot early.
      await expect(prepareEarly(executor, b, a)).resolves.toBeUndefined();
      await expect(prepareEarly(executor, a, a)).resolves.toBeUndefined();
      expect(workers).toHaveLength(1);
    });
  });
});

describe("spare Worker", () => {
  const SPARE_ENTRY = "/__karst/spare-entry.mjs";
  const BOOTSTRAP = "__karst/worker-bootstrap.mjs";
  interface TappedSpare {
    readonly root: string;
    readonly handle: WorkerHandle;
    readonly ready: Promise<void>;
  }
  /**
   * A factory over `inner` recording each Worker's module root and each spare's handle and
   * readiness. `failSpare` throws for a spare; `failSubscribe` creates it, then throws when the
   * executor subscribes to it; `dropTake` terminates a spare instead of posting its take, as a
   * crash right after the take would.
   */
  const spareTap = (
    options: {
      readonly inner?: WorkerFactory;
      readonly failSpare?: boolean;
      readonly failSubscribe?: boolean;
      readonly dropTake?: boolean;
    } = {},
  ) => {
    const inner = options.inner ?? nodeWorkerFactory;
    const roots: string[] = [];
    const spares: TappedSpare[] = [];
    /** Roots of the spares whose handle the executor terminated. */
    const terminated: string[] = [];
    const waiting: (() => void)[] = [];
    const factory: WorkerFactory = (url, workerOptions) => {
      const path = fileURLToPath(url);
      const spare = path.endsWith(SPARE_ENTRY);
      if (spare && options.failSpare === true) throw new Error("spare factory fault");
      const handle = inner(url, workerOptions);
      roots.push(dirname(dirname(path)));
      if (!spare) return handle;
      let readyResolve!: () => void;
      const ready = new Promise<void>((resolve) => {
        readyResolve = resolve;
      });
      handle.subscribe({
        message: (message) => {
          if ((message as { type?: unknown } | null)?.type === "spare-ready") readyResolve();
        },
      });
      const tapped: WorkerHandle = {
        postMessage: (value, transfer) => {
          if (
            (value as { type?: unknown } | null)?.type === "spare-take" &&
            options.dropTake === true
          ) {
            void handle.terminate();
            return;
          }
          handle.postMessage(value, transfer);
        },
        terminate: () => {
          terminated.push(dirname(dirname(path)));
          return handle.terminate();
        },
        subscribe: (handlers) => {
          if (options.failSubscribe === true) throw new Error("spare subscribe fault");
          return handle.subscribe(handlers);
        },
        exit: handle.exit,
        adoptControlPort: (value) => handle.adoptControlPort(value),
      };
      spares.push({ root: dirname(dirname(path)), handle: tapped, ready });
      for (const wake of waiting.splice(0)) wake();
      return tapped;
    };
    /** The `index`th spare, once its Worker exists. */
    const spare = async (index: number): Promise<TappedSpare> => {
      while (spares.length <= index) await new Promise<void>((resolve) => waiting.push(resolve));
      return spares[index]!;
    };
    return { factory, roots, spares, spare, terminated };
  };
  const executorWith = async (options: {
    readonly spare: boolean;
    readonly factory: WorkerFactory;
    readonly tenantId?: string;
    readonly spareDelayMs?: number;
  }) => {
    const root = await mkdtemp(join(tmpdir(), "karst-spare-"));
    roots.push(root);
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: options.tenantId ?? REIMPORT_TENANT,
      deadlineMs: 4_000,
      workerFactory: options.factory,
      spareWorker: options.spare,
      spareDelayMs: options.spareDelayMs ?? 0,
    });
    executors.push(executor);
    return { executor, root };
  };
  /** An activation that settles; with the option on, a spare boots after it. */
  const prime = (executor: ModuleExecutor) =>
    executor.loadVersion("spare-primer", { "app/main.js": "export function run() { return 0; }" }, [
      moduleRoute("nf:decl:run@spare-primer"),
    ]);
  const settle = <T>(promise: Promise<T>) =>
    promise.then(
      (value) => ({ value }) as const,
      (error: unknown) => ({ error }) as const,
    );
  const spareRoots = (root: string, tenantId = REIMPORT_TENANT) =>
    readdir(join(root, tenantId, "module-executor-spare")).catch(() => [] as string[]);
  /**
   * A generation's files relative to its module root (minus the spare's entry and its `nf` group,
   * which a generation without a spare places only for the interpreter), root paths elided.
   */
  const treeOf = async (moduleRoot: string): Promise<Record<string, string>> => {
    const elide = (text: string) =>
      text
        .replaceAll(pathToFileURL(moduleRoot).href, "<root-url>")
        .replaceAll(moduleRoot, "<root>");
    const tree: Record<string, string> = {};
    for (const entry of await readdir(moduleRoot, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name);
      const key = relative(moduleRoot, path);
      if (key === SPARE_ENTRY.slice(1) || key === join("__karst", "nf-runtime.js")) continue;
      if (entry.isSymbolicLink()) tree[key] = `-> ${elide(await readlink(path))}`;
      else if (entry.isFile()) tree[key] = elide(await readFile(path, "utf8"));
    }
    return tree;
  };
  /** The module root whose bootstrap serves `imageKey`, among the roots `tap` saw. */
  const generationOf = async (tap: ReturnType<typeof spareTap>, imageKey: string) => {
    for (const root of new Set(tap.roots)) {
      const bootstrap = await readFile(join(root, BOOTSTRAP), "utf8").catch(() => "");
      if (bootstrap.includes(`releaseImageId: ${JSON.stringify(imageKey)}`)) return root;
    }
    return undefined;
  };
  const outcomeOf = (outcome: { readonly value: unknown } | { readonly error: unknown }) => {
    if ("value" in outcome) {
      // Instance ids name each Worker and interpreter instance; an interpreter's is random.
      const {
        instanceId: _instance,
        interpreterInstanceId: _interpreter,
        ...receipt
      } = outcome.value as { instanceId?: string; interpreterInstanceId?: string };
      return { receipt };
    }
    const error = outcome.error as {
      code?: unknown;
      fault?: unknown;
      message?: unknown;
      repair?: unknown;
    };
    return {
      refusal: {
        code: error.code,
        fault: error.fault,
        message: error.message,
        repair: error.repair,
      },
    };
  };

  type SpareMode = "off" | "ready" | "booting";
  /**
   * Activate the case image after a primer settled: with the option off, with a ready spare, or
   * with a spare whose Worker was just created. Returns everything an outcome may differ in.
   */
  const runCase = async (
    mode: SpareMode,
    tenantId: string,
    imageKey: string,
    activate: (executor: ModuleExecutor) => Promise<unknown>,
    probe: (executor: ModuleExecutor) => Promise<unknown>,
  ) => {
    const tap = spareTap();
    const { executor } = await executorWith({
      spare: mode !== "off",
      factory: tap.factory,
      tenantId,
    });
    await prime(executor);
    if (mode === "ready") await (await tap.spare(0)).ready;
    if (mode === "booting") await tap.spare(0);
    const { value: outcome, counts } = await observeWork(() => settle(activate(executor)));
    expect(counts.get("server-host.spare.taken.ready"), mode).toBe(
      mode === "ready" ? 1 : undefined,
    );
    expect(counts.get("server-host.spare.taken.booting"), mode).toBe(
      mode === "booting" ? 1 : undefined,
    );
    const generation = await generationOf(tap, imageKey);
    if (mode !== "off" && "value" in outcome) expect(generation).toBe(tap.spares[0]!.root);
    return {
      outcome: outcomeOf(outcome),
      tree: generation === undefined ? undefined : await treeOf(generation),
      responses: "value" in outcome ? await settle(probe(executor)) : undefined,
    };
  };
  const expectEquivalent = async (
    tenantId: string,
    imageKey: string,
    activate: (executor: ModuleExecutor) => Promise<unknown>,
    probe: (executor: ModuleExecutor) => Promise<unknown> = async () => undefined,
  ) => {
    const off = await runCase("off", tenantId, imageKey, activate, probe);
    const ready = await runCase("ready", tenantId, imageKey, activate, probe);
    const booting = await runCase("booting", tenantId, imageKey, activate, probe);
    expect(ready).toEqual(off);
    expect(booting).toEqual(off);
    return off;
  };
  const native = (executor: ModuleExecutor, image: NativeImage) =>
    executor.activateVersion(
      image.imageId,
      image.artifact.serverModules,
      image.artifact.routes,
      image.artifact.serverPackages ?? [],
      image.artifact.v,
      undefined,
      image.selected,
    );
  const OPS = `let calls = 0;
export async function count(): Promise<number> { "use server"; calls += 1; return calls; }
`;
  const APP = `import { action } from "@solidjs/router";
import { count } from "./ops";
const countAction = action(count, "count");
export function App() { return <main />; }
`;
  const opsImage = (
    v: string,
    extra: Readonly<Record<string, string>> = {},
    edits: readonly EmittedEdit[] = [],
  ) => nativeImage(v, { "src/ops.ts": OPS, "src/App.tsx": APP, ...extra }, edits);
  const callCount = async (executor: ModuleExecutor, image: NativeImage) => [
    await executor.invoke(image.imageId, image.routeId("count"), [], linkedRequest("a")),
    await executor.invoke(image.imageId, image.routeId("count"), [], linkedRequest("b")),
  ];

  describe("outcomes never depend on whether a spare existed", () => {
    it("an esm route", async () => {
      const image = await opsImage("spare-esm");
      const off = await expectEquivalent(
        REIMPORT_TENANT,
        image.imageId,
        (executor) => native(executor, image),
        (executor) => callCount(executor, image),
      );
      expect(off.outcome).toEqual({
        receipt: { kind: "created", serverExecutionImageId: image.sei },
      });
      expect(off.responses).toEqual({ value: [1, 2] });
    });

    it("an interpreted record, installed fresh", async () => {
      const image = await interpretedImage({
        sources: {
          "app/main.tsx": '"use server";\nexport function entry(x) { return x * 2 + 1; }\n',
        },
      });
      const off = await expectEquivalent(
        "tenant-test",
        image.imageId,
        (executor) =>
          executor.activateVersion(
            image.imageId,
            image.artifact.serverModules,
            image.artifact.routes,
            image.artifact.serverPackages ?? [],
            image.artifact.v,
            image.interpreted,
            image.selected,
          ),
        (executor) =>
          executor.invoke(image.imageId, image.routeId("entry"), [3], linkedRequest("nf")),
      );
      expect(off.responses).toEqual({ value: 7 });
    });

    it("a collection schema", async () => {
      const image = await opsImage("spare-schema", {
        "src/schema.ts":
          'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" } });\n',
      });
      expect(Object.keys(image.artifact.serverModules ?? {})).toContain("__karst/db-schema.js");
      const off = await expectEquivalent(
        REIMPORT_TENANT,
        image.imageId,
        (executor) => native(executor, image),
        (executor) => callCount(executor, image),
      );
      expect(off.responses).toEqual({ value: [1, 2] });
    });

    it("a package import", async () => {
      const route = moduleRoute("nf:decl:run@spare-zod");
      const off = await expectEquivalent(
        REIMPORT_TENANT,
        "spare-zod",
        (executor) =>
          executor.activateVersion(
            "spare-zod",
            {
              "app/main.js": `
                import { z } from "zod";
                export function run(input) { return z.object({ value: z.string() }).parse(input).value; }
              `,
            },
            [route],
            ["zod"],
          ),
        (executor) =>
          executor.invoke("spare-zod", "nf:decl:run@spare-zod", [{ value: "linked" }], {
            event: event("z"),
          }),
      );
      expect(off.responses).toEqual({ value: "linked" });
      expect(off.tree?.["node_modules/zod"]).toMatch(/^-> /u);
    });

    it("a module whose top level throws coded", async () => {
      const off = await expectEquivalent(REIMPORT_TENANT, "spare-unlisted", (executor) =>
        executor.activateVersion(
          "spare-unlisted",
          {
            "app/main.js":
              'import { z } from "zod";\nexport function run(value) { return z.string().parse(value); }\n',
          },
          [moduleRoute("nf:decl:run@spare-unlisted")],
        ),
      );
      expect(off.outcome).toMatchObject({
        refusal: {
          code: "KST_SERVER_MODULE_UNAVAILABLE",
          repair: { params: { reason: "activation-failed", specifier: "zod" } },
        },
      });
      // A refused generation's files are removed, the spare's directory with them.
      expect(off.tree).toBeUndefined();
    });
  });

  describe("a candidate path that names a file the spare already holds is refused alike", () => {
    const schemaImage = () =>
      opsImage("spare-schema", {
        "src/schema.ts":
          'import { collection } from "karst/db";\nexport const Task = collection("task", { title: { type: "text" } });\n',
      });
    const claimed = (path: string) => ({
      refusal: {
        code: "KST_SERVER_MODULE_UNAVAILABLE",
        repair: { params: { reason: "invalid-layout", module: path } },
      },
    });

    it("the collection dialect, which the bootstrap imports before the permit", async () => {
      const image = await schemaImage();
      const dialect = "__karst/collection-dialect-postgres.js";
      // Each run counts its own top-level evaluations of the candidate's dialect file.
      const off = await expectEquivalent(REIMPORT_TENANT, image.imageId, async (executor) => {
        const directory = await mkdtemp(join(tmpdir(), "karst-spare-dialect-"));
        roots.push(directory);
        const marker = join(directory, "evaluated");
        const early = await settle(
          executor.prepareEarly(
            image.imageId,
            {
              ...image.artifact.serverModules,
              [dialect]: `globalThis.process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(marker)}, "x");\nexport const collectionDialect = {};\n`,
            },
            image.artifact.routes,
            image.artifact.serverPackages ?? [],
            image.artifact.v,
            image.selected,
            undefined,
          ),
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        const evaluated = await readFile(marker, "utf8").then(
          (text) => text.length,
          () => 0,
        );
        expect(evaluated).toBe(0);
        if ("error" in early) throw early.error;
        await early.value?.discard("refused");
        return early.value;
      });
      expect(off.outcome).toMatchObject(claimed(dialect));
    });

    it("package.json", async () => {
      const image = await opsImage("spare-esm");
      const off = await expectEquivalent(REIMPORT_TENANT, image.imageId, (executor) =>
        executor.activateVersion(
          image.imageId,
          { ...image.artifact.serverModules, "package.json": '{"type":"commonjs"}\n' },
          image.artifact.routes,
          image.artifact.serverPackages ?? [],
          image.artifact.v,
          undefined,
          image.selected,
        ),
      );
      expect(off.outcome).toMatchObject(claimed("package.json"));
    });
  });

  it("evaluates the image's modules once, after the permit; a ready spare serves no image", async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-spare-marker-"));
    roots.push(directory);
    const marker = join(directory, "evaluated");
    const image = await opsImage("spare-marker", {}, [
      [
        "src/ops.js",
        /^/u,
        `globalThis.process.getBuiltinModule("node:fs").appendFileSync(${JSON.stringify(marker)}, "x");\n`,
      ],
    ]);
    const evaluations = () =>
      readFile(marker, "utf8").then(
        (text) => text.length,
        () => 0,
      );
    const permits: number[] = [];
    const tap = spareTap({
      inner: tappedWorkerFactory((message, worker) => {
        if (message.type === "import-permit") permits.push(worker.workerIndex);
        return "pass";
      }),
    });
    const { executor } = await executorWith({ spare: true, factory: tap.factory });
    await prime(executor);
    const primed = executor.dispositionFor("spare-primer");
    await (
      await tap.spare(0)
    ).ready;
    await new Promise((resolve) => setTimeout(resolve, 200));
    // The ready spare evaluated nothing the image supplies and is under no image alias.
    expect(await evaluations()).toBe(0);
    expect(permits).toEqual([0]);
    expect(executor.dispositionFor(image.imageId)).toBeUndefined();
    expect(executor.dispositionFor("spare-primer")).toEqual(primed);
    await expect(native(executor, image)).resolves.toMatchObject({ kind: "created" });
    expect(permits).toEqual([0, 1]);
    expect(await evaluations()).toBe(1);
    await expect(callCount(executor, image)).resolves.toEqual([1, 2]);
    expect(await evaluations()).toBe(1);
  });

  it("prepareEarly takes the spare; a discard terminates it, removes its directory and asks for the next", async () => {
    const tap = spareTap();
    const { executor, root } = await executorWith({ spare: true, factory: tap.factory });
    await prime(executor);
    const spare = await tap.spare(0);
    await spare.ready;
    const image = await opsImage("spare-early");
    const { value: early, counts } = await observeWork(() =>
      executor.prepareEarly(
        image.imageId,
        image.artifact.serverModules,
        image.artifact.routes,
        image.artifact.serverPackages ?? [],
        image.artifact.v,
        image.selected,
        undefined,
      ),
    );
    expect(counts.get("server-host.spare.taken.ready")).toBe(1);
    expect(await generationOf(tap, image.imageId)).toBe(spare.root);
    // No spare boots while the early slot is held.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(tap.spares).toHaveLength(1);
    await early!.discard("refused");
    await spare.handle.exit;
    expect(await spareRoots(root)).not.toContain(spare.root.split("/").at(-1));
    await (
      await tap.spare(1)
    ).ready;
  });

  describe("a spare that dies or is missing leaves the outcome unchanged", () => {
    it("killed before a take: removed, and the activation boots fresh", async () => {
      const tap = spareTap();
      const { executor, root } = await executorWith({ spare: true, factory: tap.factory });
      await prime(executor);
      const spare = await tap.spare(0);
      await spare.ready;
      const image = await opsImage("spare-esm");
      const { value: created, counts } = await observeWork(async () => {
        await spare.handle.terminate();
        await vi.waitFor(async () => expect(await spareRoots(root)).toEqual([]));
        return native(executor, image);
      });
      expect(counts.get("server-host.spare.died")).toBe(1);
      expect(counts.get("server-host.spare.taken.ready")).toBeUndefined();
      expect(created).toMatchObject({ kind: "created" });
      expect(await generationOf(tap, image.imageId)).not.toBe(spare.root);
      await expect(callCount(executor, image)).resolves.toEqual([1, 2]);
    });

    it("killed after the take, before host-control-port: a fresh Worker on its files", async () => {
      const tap = spareTap({ dropTake: true });
      const { executor } = await executorWith({ spare: true, factory: tap.factory });
      await prime(executor);
      await (
        await tap.spare(0)
      ).ready;
      const image = await opsImage("spare-esm");
      const { value: created, counts } = await observeWork(() => native(executor, image));
      expect(counts.get("server-host.spare.taken.ready")).toBe(1);
      expect(counts.get("server-host.spare.died-taken")).toBe(1);
      expect(created).toMatchObject({ kind: "created" });
      await expect(callCount(executor, image)).resolves.toEqual([1, 2]);
    });

    it("an early generation whose taken spare dies before host-control-port: adoption permits its replacement", async () => {
      const permits: number[] = [];
      const tap = spareTap({
        dropTake: true,
        inner: tappedWorkerFactory((message, worker) => {
          if (message.type === "import-permit") permits.push(worker.workerIndex);
          return "pass";
        }),
      });
      const { executor } = await executorWith({ spare: true, factory: tap.factory });
      await prime(executor);
      await (
        await tap.spare(0)
      ).ready;
      const image = await opsImage("spare-early");
      const { value: early, counts } = await observeWork(async () => {
        const prepared = await executor.prepareEarly(
          image.imageId,
          image.artifact.serverModules,
          image.artifact.routes,
          image.artifact.serverPackages ?? [],
          image.artifact.v,
          image.selected,
          undefined,
        );
        await vi.waitFor(() => expect(tap.roots).toHaveLength(3));
        return prepared;
      });
      expect(counts.get("server-host.spare.taken.ready")).toBe(1);
      expect(counts.get("server-host.spare.died-taken")).toBe(1);
      // Worker 0 is the primer's, 1 the spare, 2 its replacement on the spare's files.
      expect(tap.roots[2]).toBe(tap.spares[0]!.root);
      expect(permits).toEqual([0]);
      const created = await (
        await executor.prepareVersion(
          image.imageId,
          image.artifact.serverModules,
          image.artifact.routes,
          image.artifact.serverPackages ?? [],
          image.artifact.v,
          undefined,
          image.selected,
          undefined,
          "activate",
          early,
        )
      ).publish();
      expect(created).toMatchObject({ kind: "created" });
      expect(permits).toEqual([0, 2]);
      await expect(callCount(executor, image)).resolves.toEqual([1, 2]);
    });

    it.each([
      ["a factory that throws for the spare", { failSpare: true }],
      ["a fault after the spare's factory, whose Worker it terminates", { failSubscribe: true }],
    ] as const)("%s", async (_name, fault) => {
      const tap = spareTap(fault);
      const { executor, root } = await executorWith({ spare: true, factory: tap.factory });
      const { counts } = await observeWork(async () => {
        await prime(executor);
        await new Promise((resolve) => setTimeout(resolve, 200));
      });
      expect(counts.get("server-host.spare.failed")).toBe(1);
      expect(await spareRoots(root)).toEqual([]);
      // The executor terminated a spare Worker the factory made.
      expect(tap.terminated).toEqual(tap.spares.map((spare) => spare.root));
      const image = await opsImage("spare-esm");
      await expect(native(executor, image)).resolves.toMatchObject({ kind: "created" });
      await expect(callCount(executor, image)).resolves.toEqual([1, 2]);
    });
  });

  describe("when a spare boots", () => {
    it("not while an activation is in flight", async () => {
      let hold = false;
      const tap = spareTap({
        inner: tappedWorkerFactory((message) =>
          message.type === "import-permit" && hold ? { delayMs: 400 } : "pass",
        ),
      });
      const { executor } = await executorWith({
        spare: true,
        factory: tap.factory,
        spareDelayMs: 50,
      });
      await prime(executor);
      // The primer's settle wants a spare in 50 ms; an activation starts first and runs 400 ms.
      hold = true;
      const image = await opsImage("spare-esm");
      const activating = native(executor, image);
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(tap.spares).toHaveLength(0);
      await activating;
      await (
        await tap.spare(0)
      ).ready;
    });

    it("not after disposeAll, which removes a booting and a ready spare", async () => {
      for (const state of ["booting", "ready"] as const) {
        const tap = spareTap();
        const { executor, root } = await executorWith({ spare: true, factory: tap.factory });
        await prime(executor);
        const spare = await tap.spare(0);
        if (state === "ready") await spare.ready;
        await executor.disposeAll();
        await spare.handle.exit;
        expect(await spareRoots(root), state).toEqual([]);
        await prime(executor).catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(tap.spares, state).toHaveLength(1);
      }
    });

    it("an environment apply drops the spare created before it: the successor boots its own Worker, and a later spare and the generation that takes it read the new environment", async () => {
      const NAME = "KARST_ENV_APPLY_SPARE";
      process.env[NAME] = "sk_test_value_0";
      try {
        const tap = spareTap();
        const { executor, root } = await executorWith({ spare: true, factory: tap.factory });
        const modules = {
          "app/main.js": `export function run() { return process.env.${NAME} ?? null; }`,
        };
        const routesOf = (key: string) => [moduleRoute(`nf:decl:run@${key}`)];
        const load = (key: string) => executor.loadVersion(key, modules, routesOf(key));
        const run = (key: string) =>
          executor.invoke(key, `nf:decl:run@${key}`, [], { event: event("spare-env") });
        await load("env-a");
        const old = await tap.spare(0);
        await old.ready;
        await expect(run("env-a")).resolves.toBe("sk_test_value_0");
        const { value: applied, counts } = await observeWork(() =>
          executor.applyEnvironment({
            changes: [[NAME, "sk_test_value_1"]],
            names: [],
            active: {
              imageKey: "env-a",
              serverModules: modules,
              routes: routesOf("env-a"),
              serverPackages: [],
              logicalVersion: "env-a",
              interpreted: undefined,
              selectedArtifact: undefined,
            },
          }),
        );
        // An image with no interpreted record reports no state reset.
        expect(applied).toMatchObject({ outcome: "generation", disposition: { kind: "created" } });
        expect(applied).not.toHaveProperty("disposition.stateReset");
        // The old spare holds the old environment: terminated and removed, never taken.
        expect(tap.terminated).toEqual([old.root]);
        expect(counts.get("server-host.spare.taken.ready")).toBeUndefined();
        expect(counts.get("server-host.spare.taken.booting")).toBeUndefined();
        expect(await generationOf(tap, "env-a")).not.toBe(old.root);
        expect(await spareRoots(root)).not.toContain(old.root.split("/").at(-1));
        await expect(run("env-a")).resolves.toBe("sk_test_value_1");
        // The pool stays open: a spare boots after the apply, and the next generation takes it.
        const next = await tap.spare(1);
        await next.ready;
        const { counts: later } = await observeWork(() => load("env-b"));
        expect(later.get("server-host.spare.taken.ready")).toBe(1);
        expect(await generationOf(tap, "env-b")).toBe(next.root);
        await expect(run("env-b")).resolves.toBe("sk_test_value_1");
      } finally {
        delete process.env[NAME];
      }
    });

    it("an in-place environment apply drops the spare created before it, and a later spare and the generation that takes it read the new environment", async () => {
      const NAME = "KARST_ENV_APPLY_SPARE";
      process.env[NAME] = "sk_test_value_0";
      try {
        const tap = spareTap();
        const root = await mkdtemp(join(tmpdir(), "karst-spare-"));
        roots.push(root);
        const executor = new ModuleExecutor({
          artifactRoot: root,
          tenantId: "tenant-test",
          deadlineMs: 4_000,
          workerFactory: tap.factory,
          spareWorker: true,
          spareDelayMs: 0,
          projectEnvironmentNames: [NAME],
        });
        executors.push(executor);
        const sources = (tag: string) => ({
          "app/main.tsx": `"use server";\nconst atLoad = process.env.${NAME} ?? null;\nexport function read() { return ["${tag}", process.env.${NAME} ?? null, atLoad]; }\n`,
        });
        const a = await interpretedImage({ sources: sources("a") });
        const b = await interpretedImage({ sources: sources("b") });
        const read = (image: typeof a) =>
          executor.invoke(image.imageId, image.routeId("read"), [], linkedRequest("spare-env"));
        await activateInterpreted(executor, a);
        await prime(executor);
        const old = await tap.spare(0);
        await old.ready;
        await expect(read(a)).resolves.toEqual(["a", "sk_test_value_0", "sk_test_value_0"]);
        await expect(
          executor.applyEnvironment({
            changes: [[NAME, "sk_test_value_1"]],
            names: [NAME],
            active: {
              imageKey: a.imageId,
              serverModules: a.artifact.serverModules,
              routes: a.artifact.routes,
              serverPackages: a.artifact.serverPackages ?? [],
              logicalVersion: a.artifact.v,
              interpreted: a.interpreted,
              selectedArtifact: a.selected,
            },
          }),
        ).resolves.toEqual({ outcome: "in-place" });
        // The old spare holds the old environment: terminated, never taken.
        expect(tap.terminated).toEqual([old.root]);
        await expect(read(a)).resolves.toEqual(["a", "sk_test_value_1", "sk_test_value_1"]);
        // The pool stays open: a spare boots after the apply, and the next generation takes it.
        const next = await tap.spare(1);
        await next.ready;
        const { counts } = await observeWork(() => activateInterpreted(executor, b));
        expect(counts.get("server-host.spare.taken.ready")).toBe(1);
        expect(await generationOf(tap, b.imageId)).toBe(next.root);
        await expect(read(b)).resolves.toEqual(["b", "sk_test_value_1", "sk_test_value_1"]);
      } finally {
        delete process.env[NAME];
      }
    });
  });
});
