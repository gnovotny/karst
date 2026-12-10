import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MODULE_RUNTIME_GROUPS,
  ModuleExecutor,
  produceModuleRuntimeGroups,
  type ModuleBundlerProvider,
} from "../src/module-executor.js";

const roots: string[] = [];
const executors: ModuleExecutor[] = [];

afterEach(async () => {
  await Promise.all(executors.splice(0).map((executor) => executor.disposeAll()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("uses the injected bundler for the worker and Solid runtime builds", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-module-bundler-provider-"));
  roots.push(root);
  const bundlerProvider: ModuleBundlerProvider = { build };
  const buildSpy = vi.spyOn(bundlerProvider, "build");
  const executor = new ModuleExecutor({
    artifactRoot: root,
    tenantId: "tenant-test",
    deadlineMs: 1_000,
    bundlerProvider,
  });
  executors.push(executor);
  Object.defineProperty(bundlerProvider, "build", {
    value: () => {
      throw new Error("caller replaced the selected bundler");
    },
  });

  await executor.loadVersion(
    "v1",
    { "app/main.js": "export function run() { return 'provider-ok'; }" },
    [
      {
        path: "run",
        handler: { kind: "module", module: "app/main.js", export: "run", id: "nf:decl:run@mod-v1" },
        envelope: { name: "run", effects: [] },
      },
    ],
  );

  expect(buildSpy).toHaveBeenCalledTimes(2);
  expect(
    await executor.invoke("v1", "nf:decl:run@mod-v1", [], {
      event: { url: "http://karst.test/_server", method: "POST" },
    }),
  ).toBe("provider-ok");
});

/** Every file under `root`, by POSIX path relative to it. */
async function files(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

const RUN_ROUTE = [
  {
    path: "run",
    handler: {
      kind: "module" as const,
      module: "app/main.js",
      export: "run",
      id: "nf:decl:run@mod-v1",
    },
    envelope: { name: "run", effects: [] },
  },
];

describe("prebuilt module runtime", () => {
  let root: string;
  let prebuilt: string;
  const bundlerProvider: ModuleBundlerProvider = { build };
  const buildSpy = vi.spyOn(bundlerProvider, "build");

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "karst-module-prebuilt-runtime-"));
    prebuilt = join(root, "module-runtime");
    await produceModuleRuntimeGroups(build, prebuilt, "node-async-local");
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    buildSpy.mockClear();
  });

  /** Load `app/main.js` returning `result` in a fresh executor; the generation's directory. */
  const load = async (
    tenantId: string,
    result: string,
    prebuiltRuntimeRoot?: string,
  ): Promise<string> => {
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId,
      deadlineMs: 1_000,
      bundlerProvider,
      ...(prebuiltRuntimeRoot === undefined ? {} : { prebuiltRuntimeRoot }),
    });
    executors.push(executor);
    await executor.loadVersion(
      "v1",
      { "app/main.js": `export function run() { return ${JSON.stringify(result)}; }` },
      RUN_ROUTE,
    );
    expect(
      await executor.invoke("v1", "nf:decl:run@mod-v1", [], {
        event: { url: "http://karst.test/_server", method: "POST" },
      }),
    ).toBe(result);
    const executorRoot = join(root, tenantId, "v1", "module-executor");
    return join(executorRoot, (await readdir(executorRoot))[0]!);
  };

  it("ships every fixed runtime bundle, each group laid out as a module root", async () => {
    expect(MODULE_RUNTIME_GROUPS).toEqual(["worker", "router", "nf", "ui-render"]);
    // Content-hashed chunks are named by their pattern.
    expect([
      ...new Set(
        (await files(join(prebuilt, "node-async-local"))).map((path) =>
          path.replace(/chunk-[A-Z0-9]+/u, "chunk-#"),
        ),
      ),
    ]).toEqual([
      "nf/__karst/nf-runtime.js",
      "router/__karst/solid/router-chunk-#.mjs",
      "router/__karst/solid/router-fs.mjs",
      "router/__karst/solid/router-server.mjs",
      "router/__karst/solid/router.mjs",
      "ui-render/__karst/ui-render.mjs",
      "worker/__karst/collection-dialect-postgres.js",
      "worker/__karst/collection-dialect-sqlite.js",
      "worker/__karst/drizzle/chunk-#.js",
      "worker/__karst/drizzle/index.js",
      "worker/__karst/drizzle/pg-core.js",
      "worker/__karst/runtime.js",
      "worker/__karst/solid/runtime.mjs",
    ]);
  });

  it("builds the same bytes wherever a group is built, so a copy equals a generation's own build", async () => {
    // The worker group, built by a generation that has no prebuilt runtime.
    const generation = await load("tenant-built", "built-ok");
    expect(buildSpy).toHaveBeenCalledTimes(2);
    const worker = join(prebuilt, "node-async-local", "worker");
    for (const path of await files(worker)) {
      expect(await readFile(join(generation, path), "utf8"), path).toBe(
        await readFile(join(worker, path), "utf8"),
      );
    }
    // Every group, built again under another root at another depth.
    const elsewhere = join(root, "a", "generation-elsewhere");
    await produceModuleRuntimeGroups(build, elsewhere, "node-async-local");
    const expected = await files(join(prebuilt, "node-async-local"));
    expect(await files(join(elsewhere, "node-async-local"))).toEqual(expected);
    for (const path of expected) {
      expect(await readFile(join(elsewhere, "node-async-local", path), "utf8"), path).toBe(
        await readFile(join(prebuilt, "node-async-local", path), "utf8"),
      );
    }
  });

  it("copies the prebuilt group into a generation without building", async () => {
    const generation = await load("tenant-prebuilt", "prebuilt-ok", prebuilt);
    expect(buildSpy).not.toHaveBeenCalled();
    const worker = join(prebuilt, "node-async-local", "worker");
    for (const path of await files(worker)) {
      expect(await readFile(join(generation, path), "utf8"), path).toBe(
        await readFile(join(worker, path), "utf8"),
      );
    }
  });

  it("writes a checkout executor's once-built group into each of its generations", async () => {
    const worker = join(prebuilt, "node-async-local", "worker");
    for (const tenantId of ["tenant-checkout-a", "tenant-checkout-b"]) {
      const executor = new ModuleExecutor({ artifactRoot: root, tenantId, deadlineMs: 1_000 });
      executors.push(executor);
      await executor.loadVersion(
        "v1",
        { "app/main.js": `export function run() { return ${JSON.stringify(tenantId)}; }` },
        RUN_ROUTE,
      );
      expect(
        await executor.invoke("v1", "nf:decl:run@mod-v1", [], {
          event: { url: "http://karst.test/_server", method: "POST" },
        }),
      ).toBe(tenantId);
      const executorRoot = join(root, tenantId, "v1", "module-executor");
      const generation = join(executorRoot, (await readdir(executorRoot))[0]!);
      for (const path of await files(worker)) {
        expect(await readFile(join(generation, path), "utf8"), path).toBe(
          await readFile(join(worker, path), "utf8"),
        );
      }
    }
  });

  it("refuses a generation whose prebuilt group is absent, without building it", async () => {
    // Groups exist per context mode: this root ships only the browser's, not Node's.
    const browserOnly = join(root, "browser-only");
    await cp(join(prebuilt, "node-async-local"), join(browserOnly, "explicit-browser"), {
      recursive: true,
    });
    const executor = new ModuleExecutor({
      artifactRoot: root,
      tenantId: "tenant-absent",
      deadlineMs: 1_000,
      bundlerProvider,
      prebuiltRuntimeRoot: browserOnly,
    });
    executors.push(executor);
    await expect(
      executor.loadVersion(
        "v1",
        { "app/main.js": "export function run() { return 1; }" },
        RUN_ROUTE,
      ),
    ).rejects.toMatchObject({
      code: "KST_SERVER_MODULE_UNAVAILABLE",
      repair: {
        params: {
          reason: "package-unavailable",
          specifier: "module-runtime/node-async-local/worker",
        },
      },
    });
    expect(buildSpy).not.toHaveBeenCalled();
  });
});
