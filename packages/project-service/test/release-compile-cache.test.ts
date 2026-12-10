import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { enableCompileCache, getCompileCacheDir } from "node:module";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  warmInstalledReleaseCompileCache,
  warmProjectReleaseCompileCache,
} from "../src/release-compile-cache.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(path: string, source: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

describe("release compile cache", () => {
  it("compiles release modules into the compile cache without running them", async () => {
    const releaseRoot = mkdtempSync(join(tmpdir(), "karst-compile-warm-"));
    roots.push(releaseRoot);
    const marker = `__karstCompileWarm${process.pid}`;
    write(join(releaseRoot, "package.json"), '{ "type": "module" }\n');
    write(
      join(releaseRoot, "dist/entry.js"),
      [
        'import "./dependency.js";',
        'import cjs from "./cjs-dependency.cjs";',
        `globalThis.${marker}Entry = true;`,
        "export default cjs;",
        "",
      ].join("\n"),
    );
    write(join(releaseRoot, "dist/dependency.js"), `globalThis.${marker}Dependency = true;\n`);
    write(
      join(releaseRoot, "dist/cjs-dependency.cjs"),
      `globalThis.${marker}Cjs = true;\nmodule.exports = 1;\n`,
    );
    write(join(releaseRoot, "dist/unlinkable.js"), 'import "karst-absent-package";\n');
    write(join(releaseRoot, "dist/chunks/chunk.js"), `globalThis.${marker}Chunk = true;\n`);
    // The worker keeps the compile cache enabled afterwards; its directory outlives the test root.
    if (getCompileCacheDir() === undefined)
      enableCompileCache(mkdtempSync(join(tmpdir(), "karst-compile-cache-")));
    // The enabled directory is the root's per-Node-version subdirectory.
    const cacheDir = dirname(getCompileCacheDir()!);

    await warmInstalledReleaseCompileCache(releaseRoot);

    for (const name of ["Entry", "Dependency", "Cjs", "Chunk"]) {
      expect((globalThis as Record<string, unknown>)[`${marker}${name}`]).toBeUndefined();
    }
    const entryUrl = pathToFileURL(join(releaseRoot, "dist/entry.js")).href;
    const probe = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", `await import(${JSON.stringify(entryUrl)});`],
      {
        env: {
          ...process.env,
          NODE_COMPILE_CACHE: cacheDir,
          NODE_DEBUG_NATIVE: "COMPILE_CACHE",
          NODE_OPTIONS: "",
        },
        encoding: "utf8",
      },
    );
    expect(probe.status).toBe(0);
    expect(probe.stderr).toContain(`V8 code cache for ESM ${entryUrl} was accepted`);
  });

  it("compiles the start's CommonJS dependencies, resolved as the start resolves them, and no other package", async () => {
    const project = mkdtempSync(join(tmpdir(), "karst-compile-warm-deps-"));
    roots.push(project);
    const modules = join(project, "node_modules");
    const releaseRoot = join(modules, "karst");
    write(
      join(releaseRoot, "package.json"),
      JSON.stringify({
        name: "karst",
        type: "module",
        imports: { "#karst-typescript": "./dist/typescript/lib/typescript.js" },
      }),
    );
    write(join(releaseRoot, "dist/bin.js"), "export {};\n");
    const cjsPackage = (root: string, main: string, source: string) => {
      write(join(root, "package.json"), JSON.stringify({ name: basename(root), main }));
      write(join(root, main), source);
    };
    // The release's own CommonJS compiler, which authoring and Strada load.
    const releaseTypeScript = join(releaseRoot, "dist/typescript");
    cjsPackage(releaseTypeScript, "lib/typescript.js", "module.exports = 7;\n");
    // pg requires a file of its own and a dependency; the start compiles both.
    cjsPackage(
      join(modules, "pg"),
      "lib/index.js",
      'require("./client.js");\nrequire("pg-types");\n',
    );
    write(join(modules, "pg/lib/client.js"), "module.exports = 1;\n");
    cjsPackage(join(modules, "pg-types"), "index.js", "module.exports = 2;\n");
    // An installed `typescript` is not the release's: the start never loads it.
    cjsPackage(join(modules, "typescript"), "lib/typescript.js", "module.exports = 5;\n");
    cjsPackage(join(modules, "unlisted"), "index.js", "module.exports = 6;\n");
    // @tailwindcss/oxide and lightningcss are not installed: the warm skips them.
    if (getCompileCacheDir() === undefined)
      enableCompileCache(mkdtempSync(join(tmpdir(), "karst-compile-cache-")));
    const cacheDir = dirname(getCompileCacheDir()!);

    await warmProjectReleaseCompileCache(project);

    const start = (files: readonly string[]) => {
      const probe = spawnSync(
        process.execPath,
        ["-e", `for (const file of ${JSON.stringify(files)}) require(file);`],
        {
          env: {
            ...process.env,
            NODE_COMPILE_CACHE: cacheDir,
            NODE_DEBUG_NATIVE: "COMPILE_CACHE",
            NODE_OPTIONS: "",
          },
          encoding: "utf8",
        },
      );
      expect(probe.status).toBe(0);
      return probe.stderr;
    };
    const loaded = [
      join(modules, "pg/lib/index.js"),
      join(modules, "pg/lib/client.js"),
      join(modules, "pg-types/index.js"),
      join(releaseTypeScript, "lib/typescript.js"),
    ];
    // The first start finds every module it loads in the cache and writes no entry for any.
    const first = start(loaded);
    for (const file of loaded)
      expect(first).toContain(`V8 code cache for CommonJS ${file} was accepted`);
    expect(first).not.toContain(`writing cache for CommonJS ${project}`);
    // Nothing the start does not load was compiled.
    const others = start([
      join(modules, "typescript/lib/typescript.js"),
      join(modules, "unlisted/index.js"),
    ]);
    expect(others).toContain(`writing cache for CommonJS ${join(modules, "typescript")}`);
    expect(others).toContain(`writing cache for CommonJS ${join(modules, "unlisted")}`);
  });
});
