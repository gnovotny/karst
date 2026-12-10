// Auth as the release bundles it. Both variants carry better-auth in chunks that only the dynamic
// import in `project-auth-module.ts` reaches. The browser variant runs requests in turns over
// better-auth's single-threaded request state, and carries no SMTP transport.
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";

import {
  assertBrowserPlatformBundled,
  assertAuthLoadedLazily,
  betterAuthNoTracerPlugin,
  browserPlatformAliasPlugin,
  buildExecutables,
  exactExternalPlugin,
  NODE_ESM_REQUIRE_BANNER,
  NODE_EXECUTABLE_CONDITIONS,
} from "../scripts/assemble-release.mjs";
import census from "../release-input-census.json" with { type: "json" };

const esbuild = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
const AUTH_SOURCE = new URL("../../auth/src", import.meta.url).pathname;
const SEAM = new URL("../../project-service/src/project-auth-module.ts", import.meta.url).pathname;
const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function bundle(
  entry: { stdin: { contents: string; resolveDir: string } } | { entryPoints: string[] },
  plugins: readonly import("esbuild").Plugin[],
) {
  const outdir = await mkdtemp(join(tmpdir(), "karst-auth-release-"));
  roots.push(outdir);
  const { metafile } = await esbuild.build({
    ...("stdin" in entry ? { stdin: { ...entry.stdin, loader: "ts" as const } } : entry),
    absWorkingDir: new URL("../../..", import.meta.url).pathname,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: [...NODE_EXECUTABLE_CONDITIONS],
    banner: { js: NODE_ESM_REQUIRE_BANNER },
    splitting: true,
    outdir,
    entryNames: "entry",
    metafile: true,
    logLevel: "silent",
    plugins: [...plugins, betterAuthNoTracerPlugin(), exactExternalPlugin(census)],
  });
  return { metafile, entry: pathToFileURL(join(outdir, "entry.js")).href };
}

it("runs better-auth and nodemailer from native release chunks", async () => {
  const { entry, metafile } = await bundle(
    {
      stdin: {
        contents: `export const load = async () => ({
          betterAuth: (await import("better-auth")).betterAuth,
          getMigrations: (await import("better-auth/db/migration")).getMigrations,
          nodemailer: (await import("nodemailer")).default,
        });`,
        resolveDir: AUTH_SOURCE,
      },
    },
    [],
  );
  expect(Object.keys(metafile.inputs).some((path) => path.includes("/better-auth/dist/"))).toBe(
    true,
  );
  const externals = Object.values(metafile.outputs).flatMap((output) =>
    output.imports.filter((row) => row.external).map((row) => row.path),
  );
  expect(externals.filter((path) => !path.startsWith("node:"))).toEqual([]);
  const entryOutput = Object.entries(metafile.outputs).find(([path]) => path.endsWith("/entry.js"));
  expect(
    Object.keys(entryOutput![1].inputs).filter((path) => /better-auth|nodemailer/u.test(path)),
  ).toEqual([]);

  const { betterAuth, getMigrations, nodemailer } = (await import(entry).then((module) =>
    module.load(),
  )) as {
    betterAuth: (options: object) => {
      options: object;
      handler(request: Request): Promise<Response>;
    };
    getMigrations(options: object): Promise<{ runMigrations(): Promise<void> }>;
    nodemailer: {
      createTransport(options: object): {
        sendMail(message: object): Promise<{ message: string }>;
      };
    };
  };
  const auth = betterAuth({
    database: new DatabaseSync(":memory:"),
    secret: "s".repeat(40),
    basePath: "/__karst/auth",
    emailAndPassword: { enabled: true },
    telemetry: { enabled: false },
    advanced: { useSecureCookies: false },
    logger: { disabled: true },
  });
  await (await getMigrations(auth.options)).runMigrations();
  const response = await auth.handler(
    new Request("http://127.0.0.1:4321/__karst/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://127.0.0.1:4321" },
      body: JSON.stringify({ email: "a@example.test", password: "a long password", name: "a" }),
    }),
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("set-cookie")).toContain("better-auth.session_token=");
  const mail = await nodemailer.createTransport({ jsonTransport: true }).sendMail({
    from: "a@example.test",
    to: "b@example.test",
    text: "code",
  });
  expect(JSON.parse(mail.message)).toMatchObject({ text: "code" });
}, 60_000);

it("keeps the auth package behind the seam's dynamic import in the native variant", async () => {
  const { metafile } = await bundle({ entryPoints: [SEAM] }, []);
  assertAuthLoadedLazily(metafile);
  const inputs = Object.keys(metafile.inputs);
  expect(inputs).toContain("packages/auth/src/index.ts");
  const entryOutput = Object.entries(metafile.outputs).find(([path]) => path.endsWith("/entry.js"));
  expect(Object.keys(entryOutput![1].inputs)).toEqual([
    "packages/project-service/src/project-auth-module.ts",
  ]);
});

it("bundles auth into the browser variant with its request turns and no SMTP", async () => {
  const { metafile, entry } = await bundle({ entryPoints: [SEAM] }, [browserPlatformAliasPlugin()]);
  assertAuthLoadedLazily(metafile);
  const inputs = Object.keys(metafile.inputs);
  expect(inputs).toContain("packages/auth/src/request-turns-browser.ts");
  expect(inputs).not.toContain("packages/auth/src/request-turns.ts");
  const asyncHooks = inputs.filter((path) => path.includes("/@better-auth/core/dist/async_hooks/"));
  expect(asyncHooks.map((path) => path.split("/").at(-1))).toEqual(["pure.index.mjs"]);
  expect(inputs.filter((path) => path.includes("/node_modules/nodemailer/"))).toEqual([]);
  const seam = (await import(entry)) as {
    loadProjectAuthModule(): Promise<{ openProjectAuth: unknown }>;
  };
  expect(typeof (await seam.loadProjectAuthModule()).openProjectAuth).toBe("function");
});

it("refuses every other path to the auth packages", () => {
  const RUNTIME = "packages/project-service/src/runtime.ts";
  const AUTH_SEAM = "packages/project-service/src/project-auth-module.ts";
  const AUTH = "packages/auth/src/index.ts";
  const BETTER_AUTH = "node_modules/.pnpm/better-auth@1/node_modules/better-auth/dist/index.mjs";
  const graph = (...edges: readonly (readonly [string, string, string])[]) => {
    const inputs: Record<string, { imports: { path: string; kind: string }[] }> = {};
    for (const [from, path, kind] of edges)
      (inputs[from] ??= { imports: [] }).imports.push({ path, kind });
    return { outputs: { "dist/bin.js": { entryPoint: RUNTIME } }, inputs };
  };
  expect(() =>
    assertAuthLoadedLazily(
      graph(
        [RUNTIME, AUTH_SEAM, "import-statement"],
        [AUTH_SEAM, AUTH, "dynamic-import"],
        [AUTH, BETTER_AUTH, "dynamic-import"],
      ),
    ),
  ).not.toThrow();
  for (const edges of [
    [
      [RUNTIME, AUTH_SEAM, "import-statement"],
      [AUTH_SEAM, AUTH, "import-statement"],
    ],
    [[RUNTIME, AUTH, "dynamic-import"]],
    [[RUNTIME, BETTER_AUTH, "dynamic-import"]],
    [
      [RUNTIME, "node_modules/other/index.js", "dynamic-import"],
      ["node_modules/other/index.js", BETTER_AUTH, "import-statement"],
    ],
  ] as const) {
    expect(() => assertAuthLoadedLazily(graph(...edges))).toThrow(
      /auth packages load only through/u,
    );
  }
  const platform = {
    "packages/browser-runtime/src/platform.ts": {},
    "packages/crypto/src/browser.ts": {},
  };
  const turns = "packages/auth/src/request-turns-browser.ts";
  const pure =
    "node_modules/.pnpm/@better-auth+core@1/node_modules/@better-auth/core/dist/async_hooks/pure.index.mjs";
  expect(() =>
    assertBrowserPlatformBundled({ inputs: { ...platform, [turns]: {}, [pure]: {} } }),
  ).not.toThrow();
  for (const inputs of [
    { ...platform, "packages/auth/src/request-turns.ts": {}, [pure]: {} },
    { ...platform, [turns]: {}, [pure.replace("pure.index", "index")]: {} },
  ]) {
    expect(() => assertBrowserPlatformBundled({ inputs })).toThrow(
      /do not select the browser entry/u,
    );
  }
});

// The auth-disabled startup proof: the real `karst start` and host child graphs. buildExecutables runs
// assertAuthLoadedLazily on every release and test-fixture build; this names it for this graph.
it("reaches the auth packages from the service graph only through the seam", async () => {
  const staging = await mkdtemp(join(tmpdir(), "karst-auth-release-graph-"));
  roots.push(staging);
  const metafile = await buildExecutables(
    staging,
    {
      ...census,
      productionEntries: census.productionEntries.filter(({ id }) =>
        ["karst-bin", "project-service-host-child", "shape-generation"].includes(id),
      ),
    },
    "auth-disabled graph test",
  );
  expect(Object.keys(metafile.inputs)).toContain("packages/project-service/src/runtime.ts");
  assertAuthLoadedLazily(metafile);
  // The gate's route table: not an auth package, loaded the way the assertion signer is.
  const toRouteGate = Object.values(metafile.inputs).flatMap((input) =>
    (input.imports ?? []).filter(({ path }) =>
      path.endsWith("project-service/src/project-route-gate.ts"),
    ),
  );
  expect(toRouteGate.length).toBeGreaterThan(0);
  expect(new Set(toRouteGate.map(({ kind }) => kind))).toEqual(new Set(["dynamic-import"]));
}, 120_000);
