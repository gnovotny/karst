import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";

import {
  buildRuntimePackage,
  catalogThemeCandidates,
  runtimePackagePlan,
} from "../scripts/build-runtime-package.mjs";

const run = promisify(execFile);
const SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../scripts/build-runtime-package.mjs",
);
const VERSION = "0.0.0-dev.g0123456789abcdef0123456789abcdef01234567";
const ENTRIES = [
  "catalog",
  "catalog/logic",
  "db",
  "db/schema",
  "db/postgres",
  "db/sqlite",
  "db/d1",
  "db/durable-object",
  "db/schema-emit",
  "auth",
  "storage",
  "reactive-data",
  "programs",
  "chat",
  "templates",
  "helm",
];

/** An assembled release shaped like `assembleRelease`'s staging, reduced to small files. */
const RELEASE_FILES = {
  "THIRD_PARTY_NOTICES.md": "# notices\n",
  "dist/bin.js": 'import "esbuild";\n',
  "dist/project-service-host-child.js": 'import "@electric-sql/pglite";\n',
  "dist/chunk-ABC.js": "export const compiler = 1;\n",
  "dist/runtime/client-executor.js": "export {};\n",
  "frozen/frozen-manifest.json": "{}\n",
  "dist/catalog/index.js":
    'import { Button as B } from "@kobalte/core/button";\nimport { createSignal } from "solid-js";\n' +
    "const text = \"from: scaleColor() or import('x')\";\nexport const Button = B;\nexport { createSignal, text };\n",
  "dist/catalog/index.d.ts":
    'export { Button } from "./internal/packages/catalog/src/solid/button.js";\n',
  "dist/catalog/theme.css":
    '@import "tw-animate-css";\n@theme { --color-primary: var(--primary); }\n',
  "dist/catalog/themes/mono.css": ":root { --primary: #000; }\n",
  "dist/catalog/internal/packages/catalog/src/solid/button.d.ts":
    'import type { JSX } from "@solidjs/web";\nexport declare function Button(): JSX.Element;\n',
  "dist/catalog/logic.js": "export function filterBarWhere(filters) { return filters; }\n",
  "dist/catalog/logic.d.ts": "export declare function filterBarWhere(filters: unknown): unknown;\n",
  "dist/reactive-data/index.js":
    'import { query } from "@solidjs/router";\nexport const withLiveRefresh = query;\n',
  "dist/reactive-data/index.d.ts": "export declare const withLiveRefresh: unknown;\n",
  "dist/programs/index.js":
    'import { createComponent } from "solid-js";\nexport const Program = createComponent;\n',
  "dist/programs/index.d.ts": "export declare const Program: unknown;\n",
  "dist/chat/index.js":
    'import { createComponent } from "solid-js";\nimport { Button } from "karst/catalog";\nexport const Chat = createComponent;\nexport { Button };\n',
  "dist/chat/server.js":
    'import { createComponent } from "solid-js";\nexport const Chat = createComponent;\n',
  "dist/chat/index.d.ts": "export declare const Chat: unknown;\n",
  "dist/templates/index.js": 'export function hole() { throw new Error("unfilled"); }\n',
  "dist/templates/index.d.ts":
    "export interface HoleSpec {\n    readonly of?: string;\n}\n" +
    "export declare function hole<T>(name: string, spec?: HoleSpec): T;\n",
  "dist/db/index.js":
    'export function find() { throw new Error("KST_CAPABILITY_USED_OUTSIDE_REQUEST"); }\n',
  "dist/db/index.d.ts":
    'import type { PgColumn } from "drizzle-orm/pg-core";\nexport declare function find(): PgColumn;\n',
  "dist/db/server.js": 'import { isProxy } from "node:util/types"; export { isProxy };\n',
  "dist/db/postgres.js":
    'import pg from "pg"; import "node:crypto"; import "./server.js"; export const connect = () => pg;\n',
  "dist/db/postgres.d.ts": "export declare function connect(): unknown;\n",
  "dist/db/sqlite.js":
    'import { DatabaseSync } from "node:sqlite"; import "./server.js"; export const connect = () => DatabaseSync;\n',
  "dist/db/sqlite.d.ts": "export declare function connect(): unknown;\n",
  "dist/db/d1.js":
    'import { AsyncLocalStorage } from "node:async_hooks"; import "./server.js"; export const connect = () => import("cloudflare:workers");\n',
  "dist/db/d1.d.ts": "export declare function connect(): unknown;\n",
  "dist/db/durable-object.js":
    'import "./server.js"; const { DurableObject } = await import("cloudflare:workers"); export class KarstData extends DurableObject {}\n',
  "dist/db/durable-object.d.ts": "export declare class KarstData {}\n",
  "dist/db/schema-emit.js":
    'import { createHash } from "node:crypto"; import "drizzle-orm/pg-core"; export const emitStandaloneSchemaFiles = createHash;\n',
  "dist/db/schema-emit.d.ts": "export declare function emitStandaloneSchemaFiles(): string;\n",
  "dist/db/schema.js": "",
  "dist/db/schema.d.ts": "",
  "dist/auth/index.js": 'export function currentUser() { throw new Error("refused"); }\n',
  "dist/auth/index.d.ts": "export declare function currentUser(): null;\n",
  "dist/storage/index.js": "export const Storage = {};\n",
  "dist/storage/index.d.ts": "export declare const Storage: unknown;\n",
  "dist/helm/index.js":
    'import { Button } from "karst/catalog";\nimport "@solidjs/web";\nexport const createHelmRoot = Button;\nexport const mountEmbeddedHelmPanel = Button;\n',
  "dist/helm/index.d.ts":
    "export declare const createHelmRoot: unknown;\nexport declare const mountEmbeddedHelmPanel: unknown;\n",
};

async function writeRelease(root, overrides = {}) {
  for (const [path, content] of Object.entries({ ...RELEASE_FILES, ...overrides })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const exports = Object.fromEntries(
    ENTRIES.map((entry) => {
      const base = entry.includes("/") ? `dist/${entry}` : `dist/${entry}/index`;
      return [
        `./${entry}`,
        {
          types: `./${base}.d.ts`,
          ...(entry === "db" || entry === "chat" ? { node: `./dist/${entry}/server.js` } : {}),
          import: `./${base}.js`,
        },
      ];
    }),
  );
  exports["./catalog/theme.css"] = {
    style: "./dist/catalog/theme.css",
    default: "./dist/catalog/theme.css",
  };
  exports["./catalog/themes/*.css"] = {
    style: "./dist/catalog/themes/*.css",
    default: "./dist/catalog/themes/*.css",
  };
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify(
      {
        name: "karst",
        version: VERSION,
        private: false,
        type: "module",
        license: "AGPL-3.0-only",
        bin: { karst: "./dist/bin.js" },
        exports,
        imports: { "#drizzle-orm": "./dist/drizzle/index.js" },
        dependencies: {
          "@electric-sql/pglite": "0.5.13",
          "@kobalte/core": "2.0.0-alpha.2",
          "@solidjs/router": "2.0.0-next.30",
          "drizzle-orm": "1.0.0-rc.5",
          pg: "8.22.0",
          esbuild: "0.28.1",
          "tw-animate-css": "1.2.8",
        },
        peerDependencies: { "@solidjs/web": "2.0.0-rc.9", "solid-js": "2.0.0-rc.9" },
      },
      null,
      2,
    )}\n`,
  );
}

async function unpack(archive, into) {
  await mkdir(into, { recursive: true });
  await run("tar", ["-xzf", archive, "-C", into]);
  const root = join(into, "package");
  const files = [];
  const walk = async (at, prefix) => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      if (entry.isDirectory()) await walk(join(at, entry.name), `${prefix}${entry.name}/`);
      else files.push(`${prefix}${entry.name}`);
    }
  };
  await walk(root, "");
  return { root, files: files.sort() };
}

test("packs only the app-facing entries under a content-hash name", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-test-"));
  try {
    const release = join(temporary, "release");
    await writeRelease(release);
    const row = await buildRuntimePackage({
      release,
      destination: join(temporary, "out"),
      catalogCandidates: async () => ["px-4", "after:content-['']", "data-[state=open]:flex"],
    });
    assert.deepEqual(row.entries, [
      "karst/catalog",
      "karst/catalog/logic",
      "karst/reactive-data",
      "karst/programs",
      "karst/chat",
      "karst/templates",
      "karst/db",
      "karst/db/schema",
      "karst/db/postgres",
      "karst/db/sqlite",
      "karst/db/d1",
      "karst/db/durable-object",
      "karst/db/schema-emit",
      "karst/auth",
      "karst/storage",
    ]);
    assert.deepEqual(await readdir(join(temporary, "out")), [row.file]);
    const bytes = await readFile(join(temporary, "out", row.file));
    const hex = createHash("sha256").update(bytes).digest("hex");
    assert.equal(row.file, `${hex}.tgz`);
    assert.equal(row.contentHash, `sha256:${hex}`);

    const { root, files } = await unpack(
      join(temporary, "out", row.file),
      join(temporary, "unpacked"),
    );
    assert.deepEqual(files, [
      "THIRD_PARTY_NOTICES.md",
      "dist/auth/index.d.ts",
      "dist/auth/index.js",
      "dist/catalog/index.d.ts",
      "dist/catalog/index.js",
      "dist/catalog/internal/packages/catalog/src/solid/button.d.ts",
      "dist/catalog/logic.d.ts",
      "dist/catalog/logic.js",
      "dist/catalog/theme.css",
      "dist/catalog/themes/mono.css",
      "dist/chat/index.d.ts",
      "dist/chat/index.js",
      "dist/chat/server.js",
      "dist/db/d1.d.ts",
      "dist/db/d1.js",
      "dist/db/durable-object.d.ts",
      "dist/db/durable-object.js",
      "dist/db/index.d.ts",
      "dist/db/index.js",
      "dist/db/postgres.d.ts",
      "dist/db/postgres.js",
      "dist/db/schema-emit.d.ts",
      "dist/db/schema-emit.js",
      "dist/db/schema.d.ts",
      "dist/db/schema.js",
      "dist/db/server.js",
      "dist/db/sqlite.d.ts",
      "dist/db/sqlite.js",
      "dist/programs/index.d.ts",
      "dist/programs/index.js",
      "dist/reactive-data/index.d.ts",
      "dist/reactive-data/index.js",
      "dist/storage/index.d.ts",
      "dist/storage/index.js",
      "dist/templates/index.d.ts",
      "dist/templates/index.js",
      "package.json",
    ]);
    for (const file of files.filter((path) => path.startsWith("dist/"))) {
      if (file === "dist/catalog/theme.css") continue;
      assert.equal(
        await readFile(join(root, file), "utf8"),
        RELEASE_FILES[file],
        `${file} is copied byte for byte`,
      );
    }
    // The catalog theme lists the catalog's classes, which the app's Tailwind build would not scan.
    assert.equal(
      await readFile(join(root, "dist/catalog/theme.css"), "utf8"),
      `${RELEASE_FILES["dist/catalog/theme.css"]}\n` +
        "/* The classes the catalog's components use, which an app's Tailwind build does not scan for in node_modules. */\n" +
        `@source inline("px-4 after:content-[''] data-[state=open]:flex");\n`,
    );
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    assert.equal(manifest.name, "karst");
    assert.equal(manifest.version, VERSION);
    assert.deepEqual(Object.keys(manifest.exports), [
      "./catalog",
      "./catalog/logic",
      "./reactive-data",
      "./programs",
      "./chat",
      "./templates",
      "./db",
      "./db/schema",
      "./db/postgres",
      "./db/sqlite",
      "./db/d1",
      "./db/durable-object",
      "./db/schema-emit",
      "./auth",
      "./storage",
      "./catalog/theme.css",
      "./catalog/themes/*.css",
    ]);
    assert.deepEqual(manifest.exports["./catalog/theme.css"], {
      style: "./dist/catalog/theme.css",
      default: "./dist/catalog/theme.css",
    });
    assert.deepEqual(manifest.exports["./db/schema"], {
      types: "./dist/db/schema.d.ts",
      import: "./dist/db/schema.js",
    });
    // A Worker build (`workerd`, `worker`, `module`, `browser`) resolves an entry's server file,
    // the one the database bindings install into, ahead of its browser build.
    const conditions = ["workerd", "worker", "module", "browser", "import", "default"];
    const resolved = (entry) =>
      Object.entries(manifest.exports[entry]).find(([condition]) =>
        conditions.includes(condition),
      )?.[1];
    assert.equal(resolved("./db"), "./dist/db/server.js");
    assert.equal(resolved("./chat"), "./dist/chat/server.js");
    assert.equal(resolved("./db/d1"), "./dist/db/d1.js");
    assert.deepEqual(manifest.exports["./db"], {
      types: "./dist/db/index.d.ts",
      workerd: "./dist/db/server.js",
      node: "./dist/db/server.js",
      import: "./dist/db/index.js",
    });
    assert.equal(manifest.exports["./chat"].node, "./dist/chat/server.js");
    assert.equal(manifest.bin, undefined);
    assert.equal(manifest.imports, undefined);
    // `tw-animate-css` is reached only by the theme's `@import`.
    assert.deepEqual(manifest.dependencies, {
      "@kobalte/core": "2.0.0-alpha.2",
      "@solidjs/router": "2.0.0-next.30",
      "drizzle-orm": "1.0.0-rc.5",
      pg: "8.22.0",
      "tw-animate-css": "1.2.8",
    });
    assert.deepEqual(manifest.peerDependencies, {
      "@solidjs/web": "2.0.0-rc.9",
      "solid-js": "2.0.0-rc.9",
    });

    const again = await buildRuntimePackage({
      release,
      destination: join(temporary, "out"),
      catalogCandidates: async () => ["px-4", "after:content-['']", "data-[state=open]:flex"],
    });
    assert.deepEqual(again, row, "rebuilding one release yields the same archive");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("lists the catalog contract's candidates by default, and refuses one an inline list cannot carry", async () => {
  const { GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT } =
    await import("../../style-engine/src/catalog-style-contract.gen.ts");
  const theme = catalogThemeCandidates(
    "@theme {}\n",
    GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT.candidates,
  );
  const listed = /@source inline\("([^"]*)"\);\n$/u.exec(theme)?.[1];
  assert.deepEqual(listed?.split(" "), [...GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT.candidates]);
  for (const candidate of ['content-["x"]', "a b", "{a,b}", "a\\b"]) {
    assert.throws(() => catalogThemeCandidates("", [candidate]), {
      name: "TypeError",
      message: `catalog candidate ${JSON.stringify(candidate)} cannot be listed inline`,
    });
  }
  assert.throws(() => catalogThemeCandidates("", []), { name: "TypeError" });
});

test("keeps the release's side-effect list for the files it carries, and none without one", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-side-effects-"));
  try {
    const release = join(temporary, "release");
    await writeRelease(release);
    assert.equal((await runtimePackagePlan(release)).manifest.sideEffects, undefined);
    const path = join(release, "package.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    // The release lists every file but the catalog's side-effect-free modules, the bin included.
    manifest.sideEffects = [
      "./dist/bin.js",
      "./dist/catalog/theme.css",
      "./dist/catalog/themes/*.css",
      "./dist/db/index.js",
      "./dist/missing/*.js",
    ];
    await writeFile(path, JSON.stringify(manifest));
    assert.deepEqual((await runtimePackagePlan(release)).manifest.sideEffects, [
      "./dist/catalog/theme.css",
      "./dist/catalog/themes/*.css",
      "./dist/db/index.js",
    ]);
    manifest.sideEffects = true;
    await writeFile(path, JSON.stringify(manifest));
    await assert.rejects(runtimePackagePlan(release), {
      name: "TypeError",
      message: "assembled release sideEffects is not a list of paths",
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the archive bytes do not depend on the release's file modes", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-modes-"));
  try {
    const release = join(temporary, "release");
    await writeRelease(release);
    const row = await buildRuntimePackage({ release, destination: join(temporary, "first") });
    // A release assembled under umask 077 (or with an executable bit) carries other modes.
    await chmod(join(release, "dist/catalog/index.js"), 0o600);
    await chmod(join(release, "dist/db/index.js"), 0o755);
    const again = await buildRuntimePackage({ release, destination: join(temporary, "second") });
    assert.equal(again.contentHash, row.contentHash);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("AMD helpers are local bindings while real AMD dependencies enter the runtime manifest", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-amd-"));
  try {
    await writeRelease(temporary, {
      "dist/catalog/server.js": `
        (function (global, factory) {
          typeof exports === "object" && typeof module !== "undefined" ? factory(exports) :
          typeof define === "function" && define.amd ? define(["exports"], factory) :
          factory(global.library = {});
        })(this, function (exports) { exports.value = 1; });
        define("named", ["require", "exports", "module", "esbuild"], function () {});
      `,
    });
    const { manifest, files } = await runtimePackagePlan(temporary);
    assert.ok(files.includes("dist/catalog/server.js"));
    assert.equal(manifest.dependencies.esbuild, "0.28.1");
    for (const helper of ["require", "exports", "module"]) {
      assert.equal(Object.hasOwn(manifest.dependencies, helper), false);
      assert.equal(Object.hasOwn(manifest.peerDependencies, helper), false);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("AMD helper exemptions do not hide real imports or undeclared AMD dependencies", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-amd-refusal-"));
  try {
    await writeRelease(temporary);
    for (const [source, message] of [
      ['import "exports";', "undeclared package exports"],
      ['require("exports");', "undeclared package exports"],
      ['export * from "exports";', "undeclared package exports"],
      ['import("exports");', "undeclared package exports"],
      ['import "require";', "undeclared package require"],
      ['import "module";', "module, which the runtime package does not carry"],
      ['define(["left-pad"], function () {});', "undeclared package left-pad"],
    ]) {
      await writeFile(
        join(temporary, "dist/catalog/server.js"),
        'define(["require", "exports", "module"], function () {});\n' + source,
      );
      await assert.rejects(
        runtimePackagePlan(temporary),
        {
          name: "TypeError",
          message: `dist/catalog/server.js references ${message}`,
        },
        source,
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("lets an entry's Node target use Node builtins and keeps its browser target portable", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-node-target-"));
  try {
    // The server variant's chunks live under the directory named after it, as its own files.
    await writeRelease(temporary, {
      "dist/catalog/server.js": 'export { createHash } from "./server/chunks/chunk-A.js";\n',
      "dist/catalog/server/chunks/chunk-A.js":
        'import { createHash } from "node:crypto"; export { createHash };\n',
    });
    const manifestPath = join(temporary, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.exports["./catalog"] = {
      ...manifest.exports["./catalog"],
      node: "./dist/catalog/server.js",
    };
    await writeFile(manifestPath, JSON.stringify(manifest));
    const plan = await runtimePackagePlan(temporary);
    assert.equal(plan.manifest.exports["./catalog"].node, "./dist/catalog/server.js");
    assert.equal(plan.manifest.exports["./catalog"].workerd, "./dist/catalog/server.js");
    await writeFile(join(temporary, "dist/catalog/index.js"), 'import "node:crypto";\n');
    await assert.rejects(runtimePackagePlan(temporary), {
      name: "TypeError",
      message:
        "dist/catalog/index.js references node:crypto, which the runtime package does not carry",
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("refuses a release without the catalog themes export", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-themes-"));
  try {
    await writeRelease(temporary);
    const manifestPath = join(temporary, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    delete manifest.exports["./catalog/themes/*.css"];
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(runtimePackagePlan(temporary), {
      name: "TypeError",
      message: "assembled release does not export ./catalog/themes/*.css beside the catalog",
    });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("refuses a release whose chosen entries reach excluded or undeclared code", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-refusal-"));
  try {
    const cases = [
      [
        { "dist/reactive-data/index.js": 'import "../chunk-ABC.js";\n' },
        /outside the runtime package/u,
      ],
      [{ "dist/catalog/index.js": 'import "karst/helm";\n' }, /excluded entry karst\/helm/u],
      [{ "dist/db/index.js": 'import "#drizzle-orm";\n' }, /does not carry/u],
      [{ "dist/db/index.js": 'import "node:crypto";\n' }, /does not carry/u],
      [{ "dist/storage/index.js": 'import "left-pad";\n' }, /undeclared package left-pad/u],
      [
        { "dist/catalog/theme.css": '@import "left-pad/index.css";\n' },
        /theme\.css references undeclared package left-pad/u,
      ],
    ];
    for (const [index, [overrides, message]] of cases.entries()) {
      const release = join(temporary, `release-${index}`);
      await writeRelease(release, overrides);
      await assert.rejects(
        buildRuntimePackage({ release, destination: join(temporary, `out-${index}`) }),
        message,
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the standalone command verifies the archive against the release metadata row", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "karst-runtime-package-cli-"));
  try {
    const release = join(temporary, "release");
    await writeRelease(release);
    const row = await buildRuntimePackage({ release, destination: join(temporary, "first") });
    await writeFile(
      join(release, "release-metadata.json"),
      `${JSON.stringify({ runtimePackage: row })}\n`,
    );
    // An empty PATH proves the build packs with the repository-pinned npm, not an ambient one.
    const { stdout } = await run(
      process.execPath,
      [SCRIPT, "--release", release, "--out", join(temporary, "second")],
      { env: { ...process.env, PATH: "" } },
    );
    assert.deepEqual(JSON.parse(stdout), row);

    await writeFile(
      join(release, "release-metadata.json"),
      `${JSON.stringify({
        runtimePackage: { ...row, contentHash: `sha256:${"0".repeat(64)}` },
      })}\n`,
    );
    await assert.rejects(
      run(process.execPath, [SCRIPT, "--release", release, "--out", join(temporary, "third")]),
      /differs from the release record/u,
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
