// just-bash as the release bundles it: the packages only unused commands reach are a throwing
// module in both variants, and the browser variant also leaves out just-bash's own network layer
// (`guarded-fetch` and its undici), since the service process passes just-bash its own fetch.
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";

import {
  browserPlatformAliasPlugin,
  buildExecutables,
  justBashUnshippedPlugin,
} from "../scripts/assemble-release.mjs";
import census from "../release-input-census.json" with { type: "json" };

const esbuild = createRequire(import.meta.url)("esbuild") as typeof import("esbuild");
const AUTHORING_SURFACE_SOURCE = new URL("../../authoring-surface/src", import.meta.url).pathname;
const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function bundle(browser: boolean) {
  const outdir = await mkdtemp(join(tmpdir(), "karst-just-bash-"));
  roots.push(outdir);
  const result = await esbuild.build({
    stdin: {
      contents: 'export const load = () => import("just-bash");',
      resolveDir: AUTHORING_SURFACE_SOURCE,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    conditions: ["node"],
    splitting: true,
    outdir,
    entryNames: "entry",
    metafile: true,
    logLevel: "silent",
    plugins: [...(browser ? [browserPlatformAliasPlugin()] : []), justBashUnshippedPlugin()],
  });
  const packages = new Set(
    Object.keys(result.metafile.inputs).flatMap(
      (path) =>
        /node_modules\/\.pnpm\/((?:@[^+]+\+)?[^@]+)@/u.exec(path)?.[1]?.replace("+", "/") ?? [],
    ),
  );
  const stubs = Object.keys(result.metafile.inputs)
    .filter((path) => path.startsWith("karst-release-just-bash-unshipped:"))
    .map((path) => path.slice(path.indexOf(":") + 1))
    .sort();
  return {
    packages,
    stubs,
    load: () => import(pathToFileURL(join(outdir, "entry.js")).href).then((entry) => entry.load()),
  };
}

it("bundles each variant without the packages only unregistered commands reach", async () => {
  const native = await bundle(false);
  expect(native.stubs).toEqual(["@mongodb-js/zstd", "node-liblzma", "run", "sql.js"]);
  expect(native.packages).toContain("guarded-fetch");
  const browser = await bundle(true);
  expect(browser.stubs).toEqual([
    "@mongodb-js/zstd",
    "guarded-fetch",
    "node-liblzma",
    "run",
    "sql.js",
  ]);
  for (const name of [
    "guarded-fetch",
    "undici",
    "run",
    "sql.js",
    "node-liblzma",
    "@mongodb-js/zstd",
  ])
    expect(browser.packages).not.toContain(name);

  // A use of a left-out package fails naming it; the runner's commands and a host fetch still work.
  const { Bash } = await browser.load();
  const bash = new Bash({
    python: false,
    javascript: false,
    defenseInDepth: false,
    commands: ["curl", "jq", "sqlite3", "echo"],
    fetch: async (url: string) => ({
      status: 200,
      statusText: "OK",
      headers: {},
      body: new TextEncoder().encode(`at ${url}`),
      url,
    }),
  });
  expect(await bash.exec("curl -s https://example.com/a")).toMatchObject({
    exitCode: 0,
    stdout: "at https://example.com/a",
  });
  expect(await bash.exec("echo '{\"a\":1}' | jq .a")).toMatchObject({ exitCode: 0, stdout: "1\n" });
  expect(await bash.exec("sqlite3 :memory: 'select 1'")).toMatchObject({
    exitCode: 1,
    stderr: "sqlite3: sql.js is not shipped in the Karst release (just-bash sqlite3)\n",
  });
  const unfetched = new Bash({
    commands: ["curl"],
    network: { dangerouslyAllowFullInternetAccess: true },
  });
  const result = await unfetched.exec("curl https://example.com/");
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain(
    "guarded-fetch is not shipped in the Karst release (just-bash network layer)",
  );
}, 60_000);

it("leaves the same packages out on the release's executable build path, in each variant", async () => {
  // One production entry that reaches just-bash: the runner.
  const probe = {
    ...census,
    productionEntries: [
      {
        id: "agent-bash-runner",
        source: "packages/authoring-surface/src/agent-bash-runner.ts",
        output: "dist/agent-bash-runner.js",
        disposition: "bundled",
      },
    ],
  };
  for (const browser of [false, true]) {
    const staging = await mkdtemp(join(tmpdir(), "karst-just-bash-release-"));
    roots.push(staging);
    const metafile = await buildExecutables(
      staging,
      probe,
      "just-bash release test",
      {},
      browser ? [browserPlatformAliasPlugin()] : [],
    );
    const stubs = Object.keys(metafile.inputs)
      .filter((path) => path.startsWith("karst-release-just-bash-unshipped:"))
      .map((path) => path.slice(path.indexOf(":") + 1))
      .sort();
    expect(stubs).toEqual(
      browser
        ? ["@mongodb-js/zstd", "guarded-fetch", "node-liblzma", "run", "sql.js"]
        : ["@mongodb-js/zstd", "node-liblzma", "run", "sql.js"],
    );
  }
}, 120_000);
