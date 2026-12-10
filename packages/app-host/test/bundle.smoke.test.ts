import { spawn } from "node:child_process";
import { copyFile, mkdtemp, readFile, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { ModuleExecutor as ModuleExecutorType } from "../src/module-executor.js";
import { solidBuildTokensPlugin } from "../../karst/scripts/solid-build-tokens.mjs";

const PKG = resolve(__dirname, "..");
const REPO = resolve(PKG, "../..");
const BUNDLE = join(PKG, "dist", "main.js");
const ACTIVATION_BUNDLE = join(PKG, "dist", "shape-activation.js");
const INSERT_PREPARATION_BUNDLE = join(PKG, "dist", "module-insert-preparation.js");

let bundleInputs: readonly string[] = [];

beforeAll(async () => {
  // Build via the same driver the `bundle` script uses (self-contained test).
  const { buildBundle } = await import("../build.mjs");
  const result = await buildBundle();
  bundleInputs = Object.keys(result.metafile.inputs);
}, 60_000);

describe("serve-time bundle", () => {
  it("inlines all @karst/* source (no workspace imports remain)", async () => {
    const js = await readFile(BUNDLE, "utf8");
    expect(js).not.toMatch(/^\s*(?:import|export)\s+(?:[^;\n]*?\s+from\s*)?["']@karst\//m);
    expect(js).not.toMatch(/require\(\s*["']@karst\//);
    expect(js).toMatch(/from\s*["']pg["']/);
    expect(js).toMatch(/import\(["']esbuild["']\)/);
    expect(js).not.toContain("The esbuild JavaScript API cannot be bundled");
    expect(js).not.toMatch(/drizzle-kit\/(?:api-postgres|payload\/sqlite)/);
    expect(js).toMatch(/from\s*["']\.\/shape-activation\.js["']/);
    expect(
      bundleInputs.some((input) =>
        /(?:^|\/)node_modules\/drizzle-kit\/(?:api-postgres|payload-sqlite)\.mjs$/.test(input),
      ),
    ).toBe(false);
    expect(
      bundleInputs.some((input) =>
        /(?:^|\/)db\/src\/shape\/(?:generation|kit-diff|kit-diff-sqlite|kit-plan)\.ts$/.test(input),
      ),
    ).toBe(false);
    expect(js).not.toMatch(/["']ses["']/);
  });

  it("node executes main and fails on the PG/boot path, NOT on module resolution", async () => {
    const artifactRoot = await mkdtemp(join(tmpdir(), "sh-bundle-"));
    const env = {
      ...process.env,
      TENANT_ID: "t-smoke",
      ARTIFACT_ROOT: artifactRoot,
      SERVER_HOST_PORT: "0",
      SERVER_HOST_AUTH_TOKEN: "smoke-token",
      DATABASE_URL: "postgres://x:x@127.0.0.1:1/x",
    };
    const { code, stderr } = await run(BUNDLE, env);
    expect(stderr).not.toMatch(/ERR_MODULE_NOT_FOUND|Cannot find (package|module)/);
    expect(stderr).not.toMatch(/Dynamic require/);
    expect(stderr).not.toMatch(/__(filename|dirname) is not defined|createRequire/);
    expect(stderr).toMatch(/server-host failed to start:/);
    expect(stderr).toMatch(/ECONNREFUSED/);
    expect(code).not.toBe(0);
  }, 30_000);

  it("declares a narrow shape-activation export that TypeScript source resolution hits", async () => {
    const pkg = JSON.parse(await readFile(join(PKG, "package.json"), "utf8")) as {
      readonly exports: Readonly<Record<string, string>>;
    };
    expect(pkg.exports["."]).toBe("./src/index.ts");
    expect(pkg.exports["./publication"]).toBe("./src/publication.ts");
    expect(pkg.exports["./shape-activation"]).toBe("./src/shape-activation.ts");
    expect(pkg.exports["./ui-bootstrap-protocol"]).toBe("./src/ui-bootstrap-protocol.ts");
    expect(pkg.exports["./ui-delivery-host-protocol"]).toBe("./src/ui-delivery-host-protocol.ts");
    expect(Object.keys(pkg.exports)).toEqual([
      ".",
      "./artifact-store",
      "./feature-flags",
      "./owned-filesystem",
      "./publication",
      "./production-host-boot",
      "./production-deploy-artifact",
      "./project-service-child",
      "./project-service-child-channels",
      "./project-database",
      "./pglite-database",
      "./sqlite-database",
      "./sqlite-browser-database",
      "./shape-activation",
      "./server-function-path",
      "./program-server-host-protocol",
      "./ui-bootstrap-protocol",
      "./ui-delivery-host-protocol",
      "./reserved-host-paths",
      "./asset-path",
      "./http-entry-protocol",
      "./local-anonymous-perimeter",
      "./user-assertion",
      "./user-assertion-protocol",
      "./replay-invoke-protocol",
    ]);

    const resolved = import.meta.resolve("@karst/app-host/shape-activation");
    expect(resolved).toBe(pathToFileURL(join(PKG, "src", "shape-activation.ts")).href);

    const index = await readFile(join(PKG, "src", "index.ts"), "utf8");
    expect(index).not.toMatch(/shape-activation/);
    expect(index).not.toMatch(/createPgDatabasePort/);
    expect(index).not.toMatch(/createShapeDatabaseTransactionBinding/);
  });

  it("node can import the built activation chunk, which keeps Kit off the serving graph", async () => {
    const js = await readFile(ACTIVATION_BUNDLE, "utf8");
    expect(js).toMatch(/["']drizzle-kit\/api-postgres["']/);
    // SQLite's Kit loads only when a shape changes on SQLite.
    expect(js).toMatch(/import\(["']drizzle-kit\/payload\/sqlite["']\)/);
    expect(js).toMatch(/export\s*\{[\s\S]*\bemitProductionShapeTransition\b/);
    const serving = await readFile(BUNDLE, "utf8");
    expect(serving).not.toMatch(/drizzle-kit\/(?:api-postgres|payload\/sqlite)/);

    const { code, stdout, stderr } = await runModuleImport(ACTIVATION_BUNDLE);
    expect(stderr).not.toMatch(/ERR_MODULE_NOT_FOUND|Cannot find (package|module)/);
    expect(code, stderr).toBe(0);
    expect(stdout).toMatch(/emitProductionShapeTransition:function/);
  }, 30_000);

  it("bundles the installed insert support into the nested worker runtime", async () => {
    const root = await mkdtemp(join(tmpdir(), "sh-installed-insert-support-"));
    let executor: ModuleExecutorType | undefined;
    try {
      const { build } = await import("esbuild");
      const entry = join(root, "module-executor.mjs");
      await symlink(join(PKG, "node_modules"), join(root, "node_modules"), "dir");
      await build({
        entryPoints: [join(PKG, "src/module-executor.ts")],
        outfile: entry,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node24",
        plugins: [
          solidBuildTokensPlugin(false),
          {
            name: "installed-esbuild",
            setup(build) {
              build.onResolve({ filter: /^esbuild$/ }, () => ({
                path: join(PKG, "node_modules/esbuild/lib/main.js"),
                external: true,
              }));
            },
          },
        ],
        alias: {
          "@solidjs/signals": join(REPO, "packages/solid-kernel/signals/src/index.ts"),
        },
        define: { __DEV__: "false", __OBSERVE__: "false", __TEST__: "false" },
        banner: {
          js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
        },
        logLevel: "silent",
      });
      await copyFile(INSERT_PREPARATION_BUNDLE, join(root, "module-insert-preparation.js"));
      const { ModuleExecutor } = (await import(pathToFileURL(entry).href)) as {
        ModuleExecutor: typeof ModuleExecutorType;
      };
      executor = new ModuleExecutor({
        artifactRoot: join(root, "artifacts"),
        tenantId: "installed-insert-support",
        packageSources: { runtime: [join(PKG, "node_modules")] },
        deadlineMs: 1_000,
      });
      const route = {
        path: "run",
        handler: {
          kind: "module" as const,
          module: "app/main.js",
          export: "run",
          id: "support-run",
        },
        envelope: { name: "run", effects: [] },
      };
      await executor.loadVersion(
        "support-v1",
        {
          "app/main.js": "export function run() { return true; }",
        },
        [route],
      );
      await expect(
        executor.invoke("support-v1", "support-run", [], {
          event: { url: "http://karst.test/_server", method: "POST", headers: [] },
        }),
      ).resolves.toBe(true);
      const generated = await readdir(join(root, "artifacts"), { recursive: true });
      const runtime = generated.find((path) => path.endsWith("/__karst/runtime.js"));
      expect(runtime).toBeDefined();
      const source = await readFile(join(root, "artifacts", runtime!), "utf8");
      expect(source).toContain("prepareInsertRow");
      expect(source).not.toContain("host:module-insert-preparation");
      expect(source).not.toMatch(/(?:from\s*|import\()["']@karst\//);
    } finally {
      await executor?.disposeAll();
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  it("pins the exact Drizzle roles in package manifests", async () => {
    const manifests = await Promise.all(
      [
        "packages/db/package.json",
        "packages/app-host/package.json",
        "packages/project-service/package.json",
      ].map(
        async (path) =>
          JSON.parse(await readFile(join(REPO, path), "utf8")) as {
            readonly dependencies?: Readonly<Record<string, string>>;
            readonly devDependencies?: Readonly<Record<string, string>>;
            readonly optionalDependencies?: Readonly<Record<string, string>>;
            readonly peerDependencies?: Readonly<Record<string, string>>;
            readonly bundleDependencies?: readonly string[];
            readonly bundledDependencies?: readonly string[];
          },
      ),
    );
    const [db, host, projectService] = manifests;
    expect(db!.dependencies?.["drizzle-orm"]).toBe("1.0.0-rc.5");
    expect(db!.dependencies).toMatchObject({
      "drizzle-kit": "1.0.0-rc.5",
      "drizzle-orm": "1.0.0-rc.5",
    });
    expect(host!.dependencies).toMatchObject({
      "drizzle-kit": "1.0.0-rc.5",
      "drizzle-orm": "1.0.0-rc.5",
    });
    expect(projectService!.dependencies?.["@electric-sql/pglite"]).toBe("0.5.13");
    expect(host!.devDependencies?.["@electric-sql/pglite"]).toBe("0.5.13");
    for (const manifest of [db!, host!]) {
      expect(productionDependencyNames(manifest)).not.toContain("@electric-sql/pglite");
    }
    expect(productionDependencyNames(projectService!)).not.toContain("drizzle-kit");
    expect(productionDependencyNames(projectService!)).not.toContain("drizzle-orm");
  });
});

function productionDependencyNames(manifest: {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly bundleDependencies?: readonly string[];
  readonly bundledDependencies?: readonly string[];
}): readonly string[] {
  return [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
    ...(manifest.bundleDependencies ?? []),
    ...(manifest.bundledDependencies ?? []),
  ];
}

function run(
  entry: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stderr: string }> {
  return new Promise((res, reject) => {
    const child = spawn(process.execPath, [entry], { env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += String(d)));
    let timedOut = false;
    // This proves boot reaches PostgreSQL, not startup latency. A measured
    // successful boot refusal took 7.83s on the shared development machine.
    const t = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 20_000);
    child.once("error", (error) => {
      clearTimeout(t);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(t);
      if (timedOut) reject(new Error(`bundle boot exceeded 20s: ${stderr}`));
      else res({ code, stderr });
    });
  });
}

function runModuleImport(entry: string): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((res, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `const m = await import(${JSON.stringify(pathToFileURL(entry).href)});` +
          `if (typeof m.emitProductionShapeTransition !== "function") process.exit(2);` +
          `process.stdout.write("emitProductionShapeTransition:" + typeof m.emitProductionShapeTransition + "\\n");`,
      ],
      { cwd: PKG, env: process.env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    let timedOut = false;
    // An uncontended import takes about 2.5s; a loaded slow lane has stretched this file 5-12x.
    const t = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 25_000);
    child.once("error", (error) => {
      clearTimeout(t);
      reject(error);
    });
    // `close`, not `exit`: it fires after stdout and stderr are drained.
    child.once("close", (code, signal) => {
      clearTimeout(t);
      if (timedOut) reject(new Error(`activation import exceeded 25s (${signal}): ${stderr}`));
      else res({ code, stdout, stderr });
    });
  });
}
