import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { afterAll, test } from "vitest";

import { SOLID_ECOSYSTEM as SOLID } from "../../catalog/src/solid-ecosystem.gen.ts";
import { exactNativeBindingName } from "../../style-engine/src/native-binding-names.mjs";
import { INSTALLED_TSRS_VERSION } from "../../ts-checker/src/installed-checker-lsp-verdict.ts";

import census from "../release-input-census.json" with { type: "json" };
import {
  assertCleanSelectedCommit,
  assertCollectionTypingsReader,
  assertEmbeddedKernelImports,
  assertFreshDirectory,
  assertNoDuplicateDeclarationBindings,
  assertNoForbiddenStageFiles,
  assertNodeEsmRequireBridge,
  assertOutputImports,
  assertProjectExportSelfReferences,
  assertProductionInstalledReadClosure,
  assertPrivateInputOrigins,
  assertRuntimeExportRoster,
  assertSolidCatalogOutput,
  buildProjectExports,
  buildExecutables,
  copyReleaseTypeScript,
  copySpellingData,
  copyStarters,
  assertBrowserPlatformBundled,
  assertNoNodeCryptoBinding,
  browserPlatformAliasPlugin,
  catalogDeclarationGraph,
  createDistManifest,
  deferredBabelPlugin,
  deferredTypeScriptPlugin,
  isSupportedNodeRuntimeVersion,
  exactExternalPlugin,
  inventoryDirectory,
  assertLifecyclePackagesInstalled,
  installedPackageClosure,
  releaseDependencyRoots,
  releasePackageImports,
  NODE_ESM_REQUIRE_BANNER,
  NODE_EXECUTABLE_CONDITIONS,
  projectExportServerBuildOptions,
  releaseVersion,
  rewriteEmbeddedKernelImports,
  unemittedDeclarationSource,
} from "../scripts/assemble-release.mjs";
import {
  drizzleKitReleaseBundlePlugin,
  postgresOnlyDrizzleKitApiSource,
  sqliteOnlyDrizzleKitPayloadSource,
} from "../scripts/drizzle-kit-release-bundle.mjs";
import {
  ensureProjectServiceTestFixture,
  FIXTURE_MARKER,
  fixtureSourceDigest,
  prepareProjectServiceTestFixture,
} from "../scripts/prepare-project-service-test-fixture.mjs";
import { sourceKarstIntegrity } from "../scripts/prepare-source-runtime.mjs";
import {
  localReleaseCacheDirectory,
  npmLifecyclePolicyArgument,
  parsePackReceipt,
} from "../scripts/setup-local-release.mjs";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const check = test;
const requireFromPackage = createRequire(new URL("../package.json", import.meta.url));
const requireFromDatabase = createRequire(new URL("../../db/package.json", import.meta.url));
const { build } = requireFromPackage("esbuild");
const ts = requireFromPackage("@typescript/typescript6");

check(
  "packaged spell check builds its dictionary in its Worker from dist/spelling through #karst-spelling",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-spelling-release-test-"));
    try {
      const manifest = createDistManifest(census, COMMIT, []);
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ name: "karst", type: "module", imports: manifest.imports }),
      );
      await copySpellingData(root);
      assert.deepEqual((await readdir(join(root, "dist/spelling"))).sort(), [
        "coding-compound-terms.txt",
        "companies.txt",
        "computing-acronyms.txt",
        "cspell-corrections.yaml",
        "dict-en-us.json",
        "dict-en.json",
        "en_US.cspell-ext.json",
        "en_US.trie",
        "software-tools.txt",
        "softwareTerms.txt",
        "webServices.txt",
      ]);
      const entry = join(root, "entry.ts");
      await writeFile(
        entry,
        `export { checkSpelling } from ${JSON.stringify(
          join(dirname(fileURLToPath(import.meta.url)), "../../classifier/src/spelling.ts"),
        )};\n`,
      );
      const worker = census.productionEntries.find(
        (row) => row.id === "classifier-spelling-worker",
      );
      assert.equal(worker.runtimeSpecifier, "./classifier-spelling-worker.js");
      const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
      const result = await build({
        absWorkingDir: repoRoot,
        entryPoints: {
          main: entry,
          "classifier-spelling-worker": join(repoRoot, worker.source),
        },
        outdir: join(root, "dist"),
        chunkNames: "chunks/[name]-[hash]",
        splitting: true,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node24",
        banner: { js: NODE_ESM_REQUIRE_BANNER },
        define: { __KARST_PACKAGED_SPELLING__: "true" },
        metafile: true,
      });
      // cspell is only in the Worker's entry, which the checker starts by its path.
      const output = (name) =>
        Object.entries(result.metafile.outputs).find(([path]) => path.endsWith(`dist/${name}`))[1];
      const loads = (name) => [
        ...Object.keys(output(name).inputs),
        ...output(name).imports.map((row) => row.path),
      ];
      assert.ok(loads("main.js").every((path) => !/cspell|spelling-dictionary/u.test(path)));
      assert.ok(loads("classifier-spelling-worker.js").some((path) => /cspell/u.test(path)));
      // No node_modules beside the package: the data is read from dist/spelling. The process exits
      // after the check: the idle Worker does not hold it. A script file, since the Worker inherits
      // the process's flags and `--input-type` refuses a file entry.
      const script = join(root, "check.mjs");
      await writeFile(
        script,
        'import { checkSpelling } from "./dist/main.js";\n' +
          "process.stdout.write(JSON.stringify(await checkSpelling({ message: 'a colection of tasks' })));\n",
      );
      const stdout = execFileSync(process.execPath, [script], {
        cwd: tmpdir(),
        encoding: "utf8",
        timeout: 60_000,
      });
      assert.deepEqual(JSON.parse(stdout), {
        text: "a collection of tasks",
        changes: [{ word: "colection", replacement: "collection", reason: "common misspelling" }],
        questions: [],
        decideFailed: false,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

check(
  "runs PostgreSQL-only Kit and queries against the installed upstream ORM package",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-installed-kit-test-"));
    const packageRoot = join(root, "node_modules", "karst");
    const output = join(packageRoot, "dist", "kit-generation.mjs");
    const entry = join(packageRoot, "kit-generation.ts");
    const kitRoot = dirname(requireFromDatabase.resolve("drizzle-kit/api-postgres"));
    const ormRoot = dirname(requireFromDatabase.resolve("drizzle-orm"));
    assert.equal(
      JSON.parse(await readFile(join(ormRoot, "package.json"), "utf8")).name,
      "drizzle-orm",
    );
    try {
      await mkdir(dirname(output), { recursive: true });
      await mkdir(join(packageRoot, "node_modules"), { recursive: true });
      await writeFile(
        join(packageRoot, "package.json"),
        `${JSON.stringify({ name: "karst", type: "module", imports: releasePackageImports() })}\n`,
        "utf8",
      );
      await symlink(ormRoot, join(packageRoot, "node_modules/drizzle-orm"), "dir");
      await copyReleaseTypeScript(packageRoot);
      const shape = join(dirname(fileURLToPath(import.meta.url)), "../../db/src/shape");
      await writeFile(
        entry,
        `
export * from ${JSON.stringify(join(shape, "kit-diff.ts"))};
export { projectShape } from ${JSON.stringify(join(shape, "projection.ts"))};
`,
        "utf8",
      );
      const result = await build({
        absWorkingDir: join(dirname(fileURLToPath(import.meta.url)), "../../.."),
        entryPoints: [entry],
        outfile: output,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node24",
        conditions: NODE_EXECUTABLE_CONDITIONS,
        banner: { js: NODE_ESM_REQUIRE_BANNER },
        metafile: true,
        plugins: [
          deferredTypeScriptPlugin(),
          drizzleKitReleaseBundlePlugin({
            kitRoot,
            externalPackageNames: census.exactInstalledDependencies.map((row) => row.name),
          }),
          exactExternalPlugin(census),
        ],
      });
      const inputs = Object.keys(result.metafile.inputs);
      const imports = Object.values(result.metafile.outputs).flatMap((entry) =>
        entry.imports.filter((row) => row.external).map((row) => row.path),
      );
      assert.ok(inputs.some((path) => path.endsWith("node_modules/drizzle-kit/api-postgres.mjs")));
      assert.equal(
        inputs.some((path) => /node_modules\/drizzle-orm\//u.test(path)),
        false,
      );
      assert.equal(
        imports.some((path) => path.startsWith("drizzle-kit")),
        false,
      );
      assert.equal(
        imports.some((path) =>
          /^drizzle-orm\/(?:cockroach|mssql|mysql|singlestore|sqlite)/u.test(path),
        ),
        false,
      );
      const bundled = await readFile(output, "utf8");
      for (const token of [
        "@aws-sdk",
        "cockroach-core",
        "mssql-core",
        "mysql2",
        "singlestore-core",
        "sqlite-core",
        "startStudioServer",
      ]) {
        assert.equal(bundled.includes(token), false, token);
      }
      assert.equal(
        JSON.parse(
          await readFile(join(packageRoot, "node_modules", "drizzle-orm", "package.json"), "utf8"),
        ).name,
        "drizzle-orm",
      );
      await assert.rejects(readFile(join(root, "node_modules", "drizzle-kit", "package.json")), {
        code: "ENOENT",
      });
      const generated = await import(`${pathToFileURL(output).href}?test=${Date.now()}`);
      const sql = await generated.renderApprovedKitControlPlaneBootstrap();
      assert.match(sql, /CREATE TABLE "karst"\."version_activations"/u);
      const users = (fields) => generated.projectShape([{ stmt: "entity", name: "User", fields }]);
      const text = { type: { kind: "string" } };
      assert.equal(
        await generated.renderApprovedKitDiff({
          before: users({ name: text }),
          after: users({ name: text, title: text }),
          hints: [],
        }),
        'ALTER TABLE "user" ADD COLUMN "title" text;',
      );
      assert.equal(
        await generated.renderApprovedKitDiff({
          before: users({ name: text }),
          after: users({ title: text }),
          hints: [
            { kind: "rename-column", schema: "public", table: "user", from: "name", to: "title" },
          ],
        }),
        'ALTER TABLE "user" RENAME COLUMN "name" TO "title";',
      );
      const query = join(packageRoot, "query.mjs");
      await writeFile(
        query,
        `
import { eq } from "drizzle-orm";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
const users = pgTable("users", { id: integer().notNull(), name: text() });
let observed;
const db = drizzle(async (statement, params, method) => {
  observed = { statement, params, method };
  return { rows: [] };
});
await db.select().from(users).where(eq(users.id, 7));
export default observed;
`,
        "utf8",
      );
      assert.deepEqual((await import(`${pathToFileURL(query).href}?test=${Date.now()}`)).default, {
        statement: 'select "id", "name" from "users" where "users"."id" = $1',
        params: [7],
        method: "all",
      });
      const schemaTypes = join(packageRoot, "schema-types.ts");
      await writeFile(
        schemaTypes,
        `
import { eq } from "drizzle-orm";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
const users = pgTable("users", { id: integer().notNull(), name: text() });
const row: typeof users.$inferSelect = { id: 7, name: null };
// @ts-expect-error PostgreSQL integer inference must reject strings.
const invalid: typeof users.$inferSelect = { id: "seven", name: null };
const predicate = eq(users.id, row.id);
void [invalid, predicate];
`,
        "utf8",
      );
      const program = ts.createProgram([schemaTypes], {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        target: ts.ScriptTarget.ES2022,
      });
      assert.deepEqual(
        ts
          .getPreEmitDiagnostics(program)
          .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
        [],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  15_000,
);

check("bundles the optional @tsrx/core peer as a refusing stub", async () => {
  const result = await build({
    stdin: {
      contents:
        'let core; try { core = require("@tsrx/core"); } catch (error) { core = error.message; }\nexport { core };\n',
      loader: "js",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    metafile: true,
    plugins: [exactExternalPlugin({ exactInstalledDependencies: [] })],
  });
  const imports = Object.values(result.metafile.outputs).flatMap((entry) =>
    entry.imports.filter((row) => row.external).map((row) => row.path),
  );
  assert.deepEqual(imports, []);
  const bundled = result.outputFiles[0].text;
  const { core } = await import(`data:text/javascript,${encodeURIComponent(bundled)}`);
  assert.equal(core, "Karst does not compile .tsrx sources");
});

check("defers Babel until a compile module first calls it", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-deferred-babel-test-"));
  try {
    const stub = async (name, source) => {
      await mkdir(join(root, "node_modules", name), { recursive: true });
      await writeFile(
        join(root, "node_modules", name, "package.json"),
        JSON.stringify({ name, main: "index.js" }),
      );
      await writeFile(join(root, "node_modules", name, "index.js"), source);
    };
    await stub(
      "@babel/core",
      [
        "globalThis.loadedBabel = [...(globalThis.loadedBabel ?? []), 'core'];",
        "function traverse(node) { return `traversed ${node}`; }",
        "traverse.visitors = { merge: () => 'merged' };",
        "exports.parseSync = (code) => `parsed ${code}`;",
        "exports.transformSync = (code, options) => `transformed ${code} ${options.presets.map((preset) => preset({}, {}).name).join()}`;",
        "exports.transformAsync = async (code) => `async ${code}`;",
        "exports.transformFromAstSync = (ast) => `from ${ast}`;",
        "exports.traverse = traverse;",
        "exports.types = { isIdentifier: (node) => node === 'id' };",
        "",
      ].join("\n"),
    );
    await stub(
      "@babel/preset-typescript",
      [
        "globalThis.loadedBabel = [...(globalThis.loadedBabel ?? []), 'preset'];",
        "exports.default = function preset() { return { name: 'typescript-preset' }; };",
        "",
      ].join("\n"),
    );
    await stub(
      "@solidjs/babel-plugin",
      [
        "globalThis.loadedBabel = [...(globalThis.loadedBabel ?? []), 'plugin'];",
        "module.exports = function plugin() { return { name: 'solid-plugin' }; };",
        "",
      ].join("\n"),
    );
    await writeFile(
      join(root, "compile.mjs"),
      [
        'import { parseSync, transformAsync, transformFromAstSync, transformSync, traverse, types as t } from "@babel/core";',
        'import typescriptPreset from "@babel/preset-typescript";',
        'import solidPlugin from "@solidjs/babel-plugin";',
        "export const run = async () => [",
        '  parseSync("a"), transformSync("b", { presets: [typescriptPreset, solidPlugin] }), await transformAsync("c"),',
        '  transformFromAstSync("d"), traverse("e"), traverse.visitors.merge(), t.isIdentifier("id"), "isIdentifier" in t,',
        "];",
        "",
      ].join("\n"),
    );
    await writeFile(
      join(root, "entry.mjs"),
      [
        'import { run } from "./compile.mjs";',
        "const before = globalThis.loadedBabel ?? [];",
        "const results = await run();",
        "console.log(JSON.stringify({ before, after: globalThis.loadedBabel, results }));",
        "",
      ].join("\n"),
    );
    const result = await build({
      absWorkingDir: root,
      entryPoints: [join(root, "entry.mjs")],
      outdir: join(root, "dist"),
      bundle: true,
      platform: "node",
      format: "esm",
      banner: { js: NODE_ESM_REQUIRE_BANNER },
      write: true,
      plugins: [deferredBabelPlugin()],
    });
    assert.deepEqual(result.errors, []);
    const observed = JSON.parse(
      execFileSync(process.execPath, [join(root, "dist", "entry.js")], { encoding: "utf8" }),
    );
    assert.deepEqual(observed, {
      before: [],
      after: ["core", "preset", "plugin"],
      results: [
        "parsed a",
        "transformed b typescript-preset,solid-plugin",
        "async c",
        "from d",
        "traversed e",
        "merged",
        true,
        true,
      ],
    });
    await writeFile(
      join(root, "unknown.mjs"),
      'import { loadPartialConfig } from "@babel/core";\nconsole.log(loadPartialConfig);\n',
    );
    await assert.rejects(
      build({
        absWorkingDir: root,
        entryPoints: [join(root, "unknown.mjs")],
        bundle: true,
        write: false,
        platform: "node",
        format: "esm",
        logLevel: "silent",
        plugins: [deferredBabelPlugin()],
      }),
      /No matching export/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check(
  "runs SQLite-only Kit against the installed upstream ORM package, with no other dialect",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-installed-sqlite-kit-test-"));
    const packageRoot = join(root, "node_modules", "karst");
    const output = join(packageRoot, "dist", "kit-generation.mjs");
    const entry = join(packageRoot, "kit-generation.ts");
    const ormRoot = dirname(requireFromDatabase.resolve("drizzle-orm"));
    try {
      await mkdir(dirname(output), { recursive: true });
      await mkdir(join(packageRoot, "node_modules"), { recursive: true });
      await writeFile(
        join(packageRoot, "package.json"),
        '{"name":"karst","type":"module"}\n',
        "utf8",
      );
      await symlink(ormRoot, join(packageRoot, "node_modules/drizzle-orm"), "dir");
      const shape = join(dirname(fileURLToPath(import.meta.url)), "../../db/src/shape");
      await writeFile(
        entry,
        `
export * from ${JSON.stringify(join(shape, "kit-diff-sqlite.ts"))};
export { projectShape } from ${JSON.stringify(join(shape, "projection.ts"))};
`,
        "utf8",
      );
      const result = await build({
        absWorkingDir: join(dirname(fileURLToPath(import.meta.url)), "../../.."),
        entryPoints: [entry],
        outdir: dirname(output),
        entryNames: "kit-generation",
        outExtension: { ".js": ".mjs" },
        bundle: true,
        splitting: true,
        platform: "node",
        format: "esm",
        target: "node24",
        conditions: NODE_EXECUTABLE_CONDITIONS,
        banner: { js: NODE_ESM_REQUIRE_BANNER },
        metafile: true,
        plugins: [
          drizzleKitReleaseBundlePlugin({
            kitRoot: dirname(requireFromDatabase.resolve("drizzle-kit/payload/sqlite")),
            externalPackageNames: census.exactInstalledDependencies.map((row) => row.name),
          }),
          exactExternalPlugin(census),
        ],
      });
      const inputs = Object.keys(result.metafile.inputs);
      const imports = Object.values(result.metafile.outputs).flatMap((outputFile) =>
        outputFile.imports.filter((row) => row.external).map((row) => row.path),
      );
      assert.ok(
        inputs.some((path) => path.endsWith("node_modules/drizzle-kit/payload-sqlite.mjs")),
      );
      assert.equal(
        inputs.some((path) => path.endsWith("node_modules/drizzle-kit/api-postgres.mjs")),
        false,
      );
      assert.equal(
        imports.some((path) => path.startsWith("drizzle-kit")),
        false,
      );
      // Kit loads only when a shape changes: it is a chunk the entry imports dynamically.
      const entrySource = await readFile(output, "utf8");
      assert.equal(entrySource.includes("startStudioServer"), false);
      assert.equal(entrySource.includes("generateMigration ="), false);
      const chunks = Object.entries(result.metafile.outputs).filter(([, row]) =>
        Object.keys(row.inputs).some((path) => path.endsWith("drizzle-kit/payload-sqlite.mjs")),
      );
      assert.equal(chunks.length, 1);
      assert.equal(
        chunks[0][1].imports.some(({ path }) =>
          /^drizzle-orm\/(?:cockroach|mssql|mysql|pg|singlestore)/u.test(path),
        ),
        false,
      );
      assert.ok(chunks[0][1].bytes < 4 * 1024 * 1024, `Kit chunk is ${chunks[0][1].bytes} bytes`);
      const chunk = await readFile(
        join(dirname(fileURLToPath(import.meta.url)), "../../..", chunks[0][0]),
        "utf8",
      );
      for (const token of ["@aws-sdk", "mssql-core", "mysql2", "pg-core", "startStudioServer"]) {
        assert.equal(chunk.includes(token), false, token);
      }
      const generated = await import(`${pathToFileURL(output).href}?test=${Date.now()}`);
      const users = (fields) => generated.projectShape([{ stmt: "entity", name: "User", fields }]);
      const text = { type: { kind: "string" } };
      assert.equal(
        await generated.renderApprovedSqliteDiff({
          before: users({ name: text }),
          after: users({ title: text }),
          hints: [
            { kind: "rename-column", schema: "public", table: "user", from: "name", to: "title" },
          ],
        }),
        'ALTER TABLE "user" RENAME COLUMN "name" TO "title";',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

check("refuses a changed Drizzle Kit API instead of weakening the PostgreSQL transform", () => {
  const root = dirname(requireFromDatabase.resolve("drizzle-kit/api-postgres"));
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const source = readFileSync(
    join(root, manifest.exports["./api-postgres"].import.default),
    "utf8",
  );
  assert.throws(() => postgresOnlyDrizzleKitApiSource(`${source}\n`), /API bytes drifted/u);
  const payload = readFileSync(
    join(root, manifest.exports["./payload/sqlite"].import.default),
    "utf8",
  );
  assert.throws(() => sqliteOnlyDrizzleKitPayloadSource(`${payload}\n`), /payload bytes drifted/u);
});

check(
  "keeps PostgreSQL generation outside the project-service startup graph",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-drizzle-runtime-test-"));
    try {
      const metafile = await buildExecutables(root, census, COMMIT, {
        __DEV__: "false",
        __OBSERVE__: "false",
        __TEST__: "false",
      });
      const outputImports = Object.values(metafile.outputs).flatMap((output) =>
        output.imports.filter((imported) => imported.external).map((imported) => imported.path),
      );
      assertOutputImports(
        outputImports,
        Object.fromEntries(
          census.exactInstalledDependencies.map(({ name, version }) => [name, version]),
        ),
      );
      const staticTypeScript = Object.values(metafile.outputs).some((output) =>
        output.imports.some(
          (imported) =>
            imported.external &&
            imported.kind === "import-statement" &&
            imported.path === "#karst-typescript",
        ),
      );
      assert.equal(staticTypeScript, false, "executables must load TypeScript on first use");
      // Executables reach drizzle only through the shared release entries.
      assert.equal(
        outputImports.some((path) => /^drizzle-orm(?:\/|$)/u.test(path)),
        false,
      );
      assert.ok(outputImports.includes("#drizzle-orm/pg-core"));
      for (const entry of [
        "index",
        "pg-core",
        "pg-proxy",
        "node-postgres",
        "node-postgres/codecs",
        "node-sqlite/codecs",
        "sqlite-core",
        "sqlite-proxy",
        "_relations",
        "casing",
        "version",
      ]) {
        assert.ok(
          Object.keys(metafile.outputs).some((path) => path.endsWith(`/dist/drizzle/${entry}.js`)),
          `shared drizzle-orm entry ${entry} is absent`,
        );
      }
      const factRoots = await releaseDependencyRoots(census);
      const factPackages = await Promise.all(
        factRoots
          .filter((path) => path !== root)
          .map(async (path) => ({
            path,
            ...JSON.parse(await readFile(join(path, "package.json"), "utf8")),
          })),
      );
      assert.equal(factPackages.filter(({ name }) => name === "drizzle-orm").length, 1);
      assert.equal(factPackages.find(({ name }) => name === "drizzle-orm")?.version, "1.0.0-rc.5");
      await assert.rejects(readFile(join(root, "node_modules/drizzle-orm/package.json")), {
        code: "ENOENT",
      });
      assert.equal(
        factPackages.some(({ name }) => name === "drizzle-kit"),
        false,
      );
      // protobufjs is installed only through pinned Pi; its approval still names an installed package.
      assert.equal(
        census.exactInstalledDependencies.some(({ name }) => name === "protobufjs"),
        false,
      );
      const dependencyRoots = factRoots.filter((path) => path !== root);
      await assertLifecyclePackagesInstalled(census, dependencyRoots);
      await assert.rejects(
        assertLifecyclePackagesInstalled(
          {
            ...census,
            lifecycleScripts: {
              ...census.lifecycleScripts,
              generatedProject: [...census.lifecycleScripts.generatedProject, "unreviewed-native"],
            },
          },
          dependencyRoots,
        ),
        /generatedProject lifecycle policy names a package the release does not install: unreviewed-native/u,
      );
      const generation = Object.entries(metafile.outputs).find(
        ([path, output]) =>
          path.endsWith("/dist/shape-generation.js") &&
          output.entryPoint === "packages/db/src/shape/generation.ts",
      );
      assert.ok(generation, "generation must remain a separate prepared module");
      assert.ok(generation[0].endsWith("/dist/shape-generation.js"));
      const projectService = Object.keys(metafile.outputs).find((path) =>
        path.endsWith("/dist/project-service-host-child.js"),
      );
      assert.ok(projectService, "project-service host child entry is absent");
      const bin = Object.keys(metafile.outputs).find((path) => path.endsWith("/dist/bin.js"));
      assert.ok(bin, "karst bin entry is absent");
      const staticallyReached = new Set();
      const pending = [projectService];
      while (pending.length > 0) {
        const path = pending.pop();
        if (staticallyReached.has(path)) continue;
        staticallyReached.add(path);
        for (const imported of metafile.outputs[path]?.imports ?? []) {
          if (!imported.external && imported.kind === "import-statement")
            pending.push(imported.path);
        }
      }
      assert.equal(staticallyReached.has(generation[0]), false);
      assert.equal(
        [...staticallyReached].some((path) =>
          metafile.outputs[path]?.imports.some(
            (imported) =>
              imported.kind === "dynamic-import" &&
              !imported.external &&
              imported.path === generation[0],
          ),
        ),
        true,
      );

      const binStaticClosure = new Set();
      const binPending = [bin];
      while (binPending.length > 0) {
        const path = binPending.pop();
        if (binStaticClosure.has(path)) continue;
        binStaticClosure.add(path);
        for (const imported of metafile.outputs[path]?.imports ?? []) {
          if (!imported.external && imported.kind === "import-statement")
            binPending.push(imported.path);
        }
      }
      // SQLite loads with a project's first SQLite database: no Postgres host or CLI start carries
      // it, so its engine and its Drizzle entries stay behind that dynamic import.
      for (const closure of [binStaticClosure, staticallyReached]) {
        assert.deepEqual(
          [...closure].flatMap((path) =>
            metafile.outputs[path].imports
              .filter(
                (imported) =>
                  imported.kind === "import-statement" &&
                  /^#drizzle-orm\/(?:node-sqlite\/codecs|sqlite-core|sqlite-proxy)$/u.test(
                    imported.path,
                  ),
              )
              .map((imported) => imported.path),
          ),
          [],
        );
      }
      const sqliteEngine = Object.entries(metafile.outputs).filter(([, output]) =>
        Object.keys(output.inputs).includes("packages/app-host/src/physical-database-sqlite.ts"),
      );
      assert.notDeepEqual(sqliteEngine, [], "the SQLite engine is in no release output");
      for (const [path] of sqliteEngine) {
        assert.equal(staticallyReached.has(path), false, path);
        assert.equal(binStaticClosure.has(path), false, path);
        assert.equal(
          Object.values(metafile.outputs).some((output) =>
            output.imports.some(
              (imported) =>
                !imported.external && imported.kind === "dynamic-import" && imported.path === path,
            ),
          ),
          true,
          path,
        );
      }
      const binStaticExternalImports = [...binStaticClosure].flatMap(
        (path) =>
          metafile.outputs[path]?.imports
            .filter((imported) => imported.external)
            .map((imported) => imported.path) ?? [],
      );
      assert.deepEqual(
        binStaticExternalImports.filter(
          (specifier) =>
            specifier === "solid-js" ||
            specifier.startsWith("solid-js/") ||
            specifier === "@solidjs/web" ||
            specifier.startsWith("@solidjs/web/") ||
            specifier === "@solidjs/router" ||
            specifier.startsWith("@solidjs/router/"),
        ),
        [],
      );

      // `karst start` evaluates its command chunk's static closure. Modules a restart never uses
      // load where they are first needed: the MCP SDK server and its JSON Schema validator on the
      // first agent attachment, pg on a managed-Postgres operation.
      const startCommand = Object.entries(metafile.outputs).find(([, output]) =>
        Object.keys(output.inputs).includes("packages/cli/src/project/commands.ts"),
      )?.[0];
      assert.ok(startCommand, "start command chunk is absent");
      const startClosure = new Set();
      const startPending = [startCommand];
      while (startPending.length > 0) {
        const path = startPending.pop();
        if (startClosure.has(path)) continue;
        startClosure.add(path);
        for (const imported of metafile.outputs[path]?.imports ?? []) {
          if (!imported.external && imported.kind === "import-statement")
            startPending.push(imported.path);
        }
      }
      const startInputs = [...startClosure].flatMap((path) =>
        Object.keys(metafile.outputs[path].inputs),
      );
      assert.deepEqual(
        startInputs.filter((input) =>
          /node_modules\/(?:ajv|ajv-formats|@modelcontextprotocol\/sdk\/dist\/esm\/server)\//u.test(
            input,
          ),
        ),
        [],
      );
      assert.deepEqual(
        [...startClosure].flatMap((path) =>
          metafile.outputs[path].imports
            .filter(
              (imported) =>
                imported.external &&
                imported.kind === "import-statement" &&
                (imported.path === "pg" || imported.path === "#drizzle-orm/node-postgres"),
            )
            .map((imported) => imported.path),
        ),
        [],
      );

      const files = await inventoryDirectory(root);
      const forbidden =
        /(?:^|\/)(?:cockroach|duckdb|libsql|mssql|mysql|singlestore|turso)(?:-core)?(?:\/|$)/iu;
      assert.deepEqual(
        files.filter(({ path }) => forbidden.test(path)),
        [],
      );
      assert.deepEqual(
        Object.keys(metafile.inputs).filter((path) =>
          /node_modules\/drizzle-orm\/(?:cockroach|mssql|mysql|singlestore)(?:-core)?\//iu.test(
            path,
          ),
        ),
        [],
      );
      const js = await Promise.all(
        files
          .filter(({ path }) => path.endsWith(".js"))
          .map(({ path }) => readFile(join(root, path), "utf8")),
      );
      const chunks = files.filter(
        ({ path }) => path.startsWith("dist/chunks/") && path.endsWith(".js"),
      );
      assert.equal(chunks.length > 0, true);
      for (const { path } of chunks) {
        const metadata = Object.entries(metafile.outputs).find(([output]) =>
          output.endsWith(`/${path}`),
        )?.[1];
        assert.ok(metadata, path);
        assert.doesNotMatch(
          await readFile(join(root, path), "utf8"),
          /new URL\([^)]{0,240}import\.meta\.url/u,
          path,
        );
      }
      for (const token of [
        "cockroach-core",
        "init_duckdb",
        "init_libsql",
        "mssql-core",
        "mysql-core",
        "singlestore-core",
        "init_turso",
      ]) {
        assert.equal(
          js.some((text) => text.includes(token)),
          false,
          token,
        );
      }
      await assert.rejects(readFile(join(root, "node_modules", "drizzle-kit", "package.json")), {
        code: "ENOENT",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);

check("derives the immutable version from the full commit", () => {
  assert.equal(releaseVersion(COMMIT), `0.0.0-dev.g${COMMIT}`);
  assert.throws(() => releaseVersion(COMMIT.slice(0, 12)), /full lowercase git commit/u);
});

check("keeps pinned Pi in both installed release dependency closures", () => {
  const dependency = "@earendil-works/pi-coding-agent";
  assert.equal(createDistManifest(census, COMMIT, []).dependencies[dependency], "1.7.0");
});

check("externalizes pinned Pi in both releases to retain its worker and WASM assets", async () => {
  const dependency = "@earendil-works/pi-coding-agent";
  const options = {
    stdin: {
      contents: `import { ModelRuntime } from "${dependency}"; export const kind = typeof ModelRuntime;`,
      resolveDir: join(dirname(fileURLToPath(import.meta.url)), "../../project-service/src"),
      loader: "js",
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    metafile: true,
  };
  const result = await build({ ...options, plugins: [exactExternalPlugin(census)] });
  assert.ok(
    Object.values(result.metafile.outputs).some((output) =>
      output.imports.some((row) => row.path === dependency && row.external),
    ),
  );
  assert.equal(
    Object.keys(result.metafile.inputs).some((path) => path.includes("pi-coding-agent/")),
    false,
  );
});

check(
  "includes bundled dependency roots before pnpm siblings and rejects missing required packages",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "karst-bundled-dependencies-test-"));
    const modules = join(directory, "node_modules");
    const owner = join(modules, "published");
    const bundled = join(owner, "node_modules", "@fixture", "core");
    const sibling = join(modules, "@fixture", "core");
    const runtime = join(owner, "node_modules", "runtime");
    const writePackage = async (root, manifest) => {
      await mkdir(root, { recursive: true });
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ version: "1.0.0", ...manifest }),
      );
    };
    try {
      await writePackage(owner, {
        name: "published",
        dependencies: { "@fixture/core": "1.0.0" },
        bundledDependencies: ["@fixture/core", "runtime"],
        optionalDependencies: { absent: "1.0.0" },
      });
      await writePackage(bundled, { name: "@fixture/core", dependencies: { runtime: "1.0.0" } });
      await writePackage(sibling, { name: "@fixture/core", version: "2.0.0" });
      await writePackage(runtime, { name: "runtime" });
      assert.deepEqual(
        [...(await installedPackageClosure([owner]))].sort(),
        [owner, bundled, runtime].sort(),
      );
      await rm(runtime, { recursive: true });
      await assert.rejects(
        installedPackageClosure([owner]),
        /@fixture\/core@1\.0\.0 is missing dependency runtime/u,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

check(
  "refuses a platform-restricted package any required edge of the closure reaches",
  async () => {
    const modules = join(
      await mkdtemp(join(tmpdir(), "karst-restricted-closure-test-")),
      "node_modules",
    );
    const writePackage = async (name, manifest) => {
      await mkdir(join(modules, name), { recursive: true });
      await writeFile(
        join(modules, name, "package.json"),
        JSON.stringify({ name, version: "1.0.0", ...manifest }),
      );
    };
    try {
      await writePackage("wrapper", { optionalDependencies: { binding: "1.0.0" } });
      await writePackage("binding", { os: ["linux"], cpu: ["x64"] });
      await writePackage("tool", { dependencies: { inner: "1.0.0" } });
      await writePackage("inner", { dependencies: { binding: "1.0.0" } });
      // An optional edge is the wrapper's: npm and pnpm skip it on another host.
      assert.equal((await installedPackageClosure([join(modules, "wrapper")])).size, 2);
      // A required edge, here two levels down, fails the install on every other host.
      await assert.rejects(
        installedPackageClosure([join(modules, "wrapper"), join(modules, "tool")]),
        /binding@1\.0\.0 is restricted to a platform/u,
      );
      await assert.rejects(
        installedPackageClosure([join(modules, "binding")]),
        /binding@1\.0\.0 is restricted to a platform/u,
      );
      // Below an optional edge or an optional root every edge is optional: a host that skips
      // the optional package skips what it requires.
      await writePackage("host", { optionalDependencies: { tool: "1.0.0" } });
      assert.equal((await installedPackageClosure([join(modules, "host")])).size, 4);
      assert.equal((await installedPackageClosure([], [join(modules, "tool")])).size, 3);
      // A required path still refuses, though an optional path reaches the package as well.
      await writePackage("both", { dependencies: { host: "1.0.0", inner: "1.0.0" } });
      await assert.rejects(
        installedPackageClosure([join(modules, "both")]),
        /binding@1\.0\.0 is restricted to a platform/u,
      );
      // npm installs a required peer, so it is a required edge; an optional peer is not walked.
      await writePackage("plugin", {
        peerDependencies: { inner: "1.0.0", wrapper: "1.0.0" },
        peerDependenciesMeta: { inner: { optional: true } },
      });
      assert.deepEqual(
        [...(await installedPackageClosure([join(modules, "plugin")]))].sort(),
        [join(modules, "plugin"), join(modules, "wrapper"), join(modules, "binding")].sort(),
      );
      // A peer a root provides is that root, as npm resolves it to the release's top-level copy.
      await writePackage("plugin/node_modules/wrapper", { version: "2.0.0" });
      assert.deepEqual(
        [...(await installedPackageClosure([join(modules, "plugin"), join(modules, "wrapper")]))],
        [join(modules, "plugin"), join(modules, "wrapper"), join(modules, "binding")],
      );
      await writePackage("plugin", { peerDependencies: { binding: "1.0.0" } });
      await assert.rejects(
        installedPackageClosure([join(modules, "plugin")]),
        /binding@1\.0\.0 is restricted to a platform/u,
      );
      await writePackage("plugin", { peerDependencies: { absent: "1.0.0" } });
      await assert.rejects(
        installedPackageClosure([join(modules, "plugin")]),
        /plugin@1\.0\.0 is missing dependency absent/u,
      );
    } finally {
      await rm(dirname(modules), { recursive: true, force: true });
    }
  },
);

check(
  "aliases the browser platform composition and attributes nested helpers to the sandbox origin",
  async () => {
    const resolvers = [];
    await browserPlatformAliasPlugin().setup({
      onResolve(options, callback) {
        resolvers.push([options.filter, callback]);
      },
      // The just-bash unshipped stub registers its loader; this case checks resolution only.
      onLoad() {},
    });
    const resolve = (path) => resolvers.find(([filter]) => filter.test(path))?.[1]({ path });
    assert.match(
      resolve("@karst/os/node").path,
      /\/packages\/browser-runtime\/src\/platform\.ts$/u,
    );
    assert.match(resolve("@karst/crypto").path, /\/packages\/crypto\/src\/browser\.ts$/u);
    // Binding-neutral subpaths keep their own resolution.
    assert.equal(resolve("@karst/crypto/canonical"), undefined);
    assert.throws(
      () => assertBrowserPlatformBundled({ inputs: { "packages/os/src/node/locks.ts": {} } }),
      /matched no @karst\/os\/node import/u,
    );
    const platform = { "packages/browser-runtime/src/platform.ts": {} };
    assert.throws(
      () =>
        assertBrowserPlatformBundled({
          inputs: { ...platform, "packages/crypto/src/node.ts": {} },
        }),
      /matched no @karst\/crypto import/u,
    );
    assert.throws(
      () =>
        assertBrowserPlatformBundled({
          inputs: {
            ...platform,
            "packages/crypto/src/browser.ts": {},
            "packages/crypto/src/crypto-node.ts": {},
          },
        }),
      /Node crypto binding in browser executables: packages\/crypto\/src\/crypto-node\.ts/u,
    );
    assert.throws(
      () =>
        assertNoNodeCryptoBinding("browser karst/catalog (server)", {
          inputs: {
            "node_modules/.pnpm/hash-wasm@4.12.0/node_modules/hash-wasm/dist/index.esm.js": {},
          },
        }),
      /Node crypto binding in browser karst\/catalog \(server\): node_modules\/.*\/hash-wasm\//u,
    );
    const helper = {
      inputs: { "packages/browser-runtime/src/node/shared/shared.js": {} },
    };
    assert.deepEqual(await assertPrivateInputOrigins(helper, census, COMMIT), ["browser-runtime"]);
    await assert.rejects(
      assertPrivateInputOrigins(
        { inputs: { "packages/unlisted/src/index.js": {} } },
        census,
        COMMIT,
      ),
      /unexpected private workspace origin\(s\): unlisted/u,
    );
  },
);

/** The browser executables, built once for the checks below. */
let browserExecutables;
afterAll(async () => {
  if (browserExecutables !== undefined)
    await rm((await browserExecutables).root, { recursive: true, force: true });
});
function buildBrowserExecutables() {
  browserExecutables ??= (async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-browser-executables-test-"));
    const metafile = await buildExecutables(
      root,
      census,
      COMMIT,
      {
        __DEV__: "false",
        __OBSERVE__: "false",
        __TEST__: "false",
      },
      [browserPlatformAliasPlugin()],
    );
    return { root, metafile };
  })();
  return browserExecutables;
}

check(
  "browser release output neither bundles nor imports Pi, and its Pi Worker loads the image's Pi bundle",
  async () => {
    const { metafile } = await buildBrowserExecutables();
    assertBrowserPlatformBundled(metafile);
    const imports = Object.values(metafile.outputs).flatMap((output) =>
      output.imports.filter((row) => row.external).map((row) => row.path),
    );
    assert.equal(
      imports.some((path) => path.startsWith("drizzle-kit")),
      false,
      "The service process must bundle the PostgreSQL generator used by standalone exports",
    );
    assert.ok(
      Object.keys(metafile.inputs).some((path) =>
        path.endsWith("node_modules/drizzle-kit/api-postgres.mjs"),
      ),
    );
    assert.equal(
      imports.some(
        (path) =>
          path === "@earendil-works/pi-coding-agent" ||
          path.startsWith("@earendil-works/pi-coding-agent/"),
      ),
      false,
    );
    const inputs = Object.keys(metafile.inputs);
    assert.equal(
      inputs.some((path) => path.includes("pi-coding-agent/")),
      false,
    );
    assert.ok(inputs.includes("packages/project-service/src/browser-pi-library.ts"));
    // Without pi-library.ts, the Pi Worker imports no Node-only HTTP dispatcher of Pi's.
    assert.equal(inputs.includes("packages/project-service/src/pi-library.ts"), false);
    // The service's Pi calls and conversations go to the Pi Worker, on the browser's platform.
    assert.ok(inputs.includes("packages/project-service/src/pi-service.ts"));
    assert.ok(inputs.includes("packages/project-service/src/browser-pi-worker-platform.ts"));
    assert.equal(inputs.includes("packages/project-service/src/pi-worker-platform.ts"), false);
    assert.ok(inputs.includes("packages/browser-runtime/src/node/shared/shared.js"));
  },
  120_000,
);

check(
  "the browser release selects the browser crypto binding and carries no hash-wasm",
  async () => {
    const { root, metafile } = await buildBrowserExecutables();
    const inputs = Object.keys(metafile.inputs);
    assert.ok(inputs.includes("packages/crypto/src/browser.ts"));
    const nodeBinding = (paths) =>
      paths.filter((path) =>
        /^packages\/crypto\/src\/(?:node|crypto-node)\.ts$|(?:^|\/)node_modules\/hash-wasm\//u.test(
          path,
        ),
      );
    assert.deepEqual(nodeBinding(inputs), []);
    // The catalog's server render is the Node-conditioned project export that hashes; in the browser
    // release it runs in the sandbox too.
    const catalog = census.projectExports.find((row) => row.specifier === "karst/catalog");
    const server = await build({
      ...projectExportServerBuildOptions(
        census,
        catalog,
        join(root, catalog.server.output),
        "browser",
      ),
      write: false,
    });
    assert.ok(Object.keys(server.metafile.inputs).includes("packages/crypto/src/browser.ts"));
    assert.deepEqual(nodeBinding(Object.keys(server.metafile.inputs)), []);
    const texts = [
      ...(await Promise.all(
        (await readdir(join(root, "dist"), { recursive: true }))
          .filter((path) => path.endsWith(".js"))
          .map((path) => readFile(join(root, "dist", path), "utf8")),
      )),
      ...server.outputFiles.map((file) => file.text),
    ];
    assert.ok(texts.length > 10);
    assert.equal(texts.filter((text) => /hash-wasm|createBLAKE3/u.test(text)).length, 0);
  },
  180_000,
);

check("accepts only the selected Node runtime range", () => {
  assert.equal(isSupportedNodeRuntimeVersion("24.14.9"), false);
  assert.equal(isSupportedNodeRuntimeVersion("24.15.0"), true);
  assert.equal(isSupportedNodeRuntimeVersion("24.15.0-beta.1"), false);
  assert.equal(isSupportedNodeRuntimeVersion("26.0.0"), true);
  assert.equal(isSupportedNodeRuntimeVersion("26.0.0-beta.1"), false);
  assert.equal(isSupportedNodeRuntimeVersion("25.0.0"), false);
});

check("derives the local release cache from the immutable version", () => {
  const version = releaseVersion(COMMIT);
  assert.equal(
    localReleaseCacheDirectory(version, "/home/tester"),
    `/home/tester/.local/share/karst/releases/${version}`,
  );
  assert.throws(() => localReleaseCacheDirectory("0.0.0-dev.gshort"), /full immutable/u);
});

check("parses the measured npm 11 array and npm 12 object receipts", () => {
  const receipt = {
    id: "karst@0.0.0-dev.g0123456789abcdef0123456789abcdef01234567",
    name: "karst",
    version: "0.0.0-dev.g0123456789abcdef0123456789abcdef01234567",
    filename: "karst-0.0.0-dev.tgz",
    integrity: "sha512-exact",
  };
  const expected = {
    filename: "karst-0.0.0-dev.tgz",
    integrity: "sha512-exact",
  };
  assert.deepEqual(parsePackReceipt(JSON.stringify([receipt])), expected);
  assert.deepEqual(parsePackReceipt(JSON.stringify({ karst: receipt })), expected);
});

check("refuses malformed, ambiguous, prototype-shaped, and path-bearing npm receipts", () => {
  const receipt = { name: "karst", filename: "karst-0.0.0-dev.tgz", integrity: "sha512-exact" };
  const rejects = [
    "not-json",
    "null",
    "{}",
    "[]",
    JSON.stringify([receipt, receipt]),
    JSON.stringify([{ ...receipt, name: "other" }]),
    JSON.stringify([{ filename: receipt.filename, integrity: receipt.integrity }]),
    JSON.stringify({ karst: receipt, other: receipt }),
    JSON.stringify({ karst: [receipt] }),
    JSON.stringify({ other: receipt }),
    JSON.stringify({ karst: { filename: receipt.filename, integrity: receipt.integrity } }),
    JSON.stringify({ karst: { ...receipt, name: "other" } }),
    '{"__proto__":{"name":"karst","filename":"karst-0.0.0-dev.tgz","integrity":"sha512-exact"}}',
    JSON.stringify({ karst: { ...receipt, filename: "" } }),
    JSON.stringify({ karst: { ...receipt, filename: "." } }),
    JSON.stringify({ karst: { ...receipt, filename: ".." } }),
    JSON.stringify({ karst: { ...receipt, filename: "../karst-0.0.0-dev.tgz" } }),
    JSON.stringify({ karst: { ...receipt, filename: "karst\\0.0.0-dev.tgz" } }),
    JSON.stringify({ karst: { ...receipt, integrity: "sha512-not-valid" } }),
  ];
  for (const value of rejects) {
    assert.throws(() => parsePackReceipt(value), /(?:invalid JSON|unique archive receipt)/u, value);
  }
});

check("carries one package-name lifecycle policy into npm setup", () => {
  assert.deepEqual(census.lifecycleScripts, {
    bootstrap: ["bufferutil", "esbuild", "protobufjs", "utf-8-validate"],
    generatedProject: ["bufferutil", "esbuild", "protobufjs", "utf-8-validate"],
  });
  assert.equal(
    npmLifecyclePolicyArgument(census.lifecycleScripts.bootstrap),
    "--allow-scripts=bufferutil,esbuild,protobufjs,utf-8-validate",
  );
  assert.equal(npmLifecyclePolicyArgument([]), "--allow-scripts=");
  assert.throws(() => npmLifecyclePolicyArgument(["esbuild@0.28.1"]), /no valid bootstrap/u);
  assert.throws(() => npmLifecyclePolicyArgument(["esbuild", "esbuild"]), /not sorted and unique/u);
});

check("emits no package-root JavaScript export", () => {
  const manifest = createDistManifest(census, COMMIT, ["dist/bin.js", "package.json"]);
  assert.equal(Object.hasOwn(manifest.exports, "."), false);
  assert.deepEqual(Object.keys(manifest.exports).sort(), [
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
    "./helm",
    "./helm/panel",
    "./programs",
    "./reactive-data",
    "./storage",
    "./templates",
  ]);
  assert.equal(manifest.bin.karst, "./dist/bin.js");
  assert.equal(
    manifest.bin["karst-tenant-activation-publisher"],
    "./dist/tenant-activation-publisher.js",
  );
  assert.deepEqual(manifest.engines, { node: ">=24.15.0 <25 || 26.x" });
  assert.deepEqual(manifest.imports, {
    "#drizzle-orm": "./dist/drizzle/index.js",
    "#drizzle-orm/*": "./dist/drizzle/*.js",
    "#karst-spelling/*": "./dist/spelling/*",
  });
});

check("packs the complete deliberate catalog surface and no internal subpaths", () => {
  const catalog = census.projectExports.find((row) => row.specifier === "karst/catalog");
  assert.deepEqual(catalog.typeExports, ["AppConfig", "RecordColors"]);
  assert.ok(catalog.runtimeExports.includes("Button"));
  assert.ok(catalog.runtimeExports.includes("Dialog"));
  assert.ok(catalog.runtimeExports.includes("cn"));
  assert.ok(catalog.runtimeExports.includes("useSidebar"));
  assert.equal(catalog.population, "stage4c-complete-deliberate-public-surface");
  const manifest = createDistManifest(census, COMMIT, ["dist/bin.js", "package.json"]);
  assert.deepEqual(Object.keys(manifest.exports).sort(), [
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
    "./helm",
    "./helm/panel",
    "./programs",
    "./reactive-data",
    "./storage",
    "./templates",
  ]);
  assert.equal(Object.hasOwn(manifest.exports, "./solid"), false);
  assert.equal(
    Object.keys(manifest.exports).some((key) =>
      /catalog-style-contract|solid-knowledge/u.test(key),
    ),
    false,
  );
  // The stylesheet subpaths: the catalog theme and the catalog themes, for Karst and for an
  // exported app's Tailwind build.
  assert.deepEqual(manifest.exports["./catalog/theme.css"], {
    style: "./dist/catalog/theme.css",
    default: "./dist/catalog/theme.css",
  });
  assert.deepEqual(manifest.exports["./catalog/themes/*.css"], {
    style: "./dist/catalog/themes/*.css",
    default: "./dist/catalog/themes/*.css",
  });
  // The theme's `@import "tw-animate-css"` resolves from the package that ships it.
  assert.equal(manifest.dependencies["tw-animate-css"], "1.2.8");
  assert.equal(manifest.exports["./catalog"].import, "./dist/catalog/index.js");
  assert.equal(manifest.exports["./catalog"].types, "./dist/catalog/index.d.ts");
});

check("packs the project-service server-host child as a declared bundled entry", () => {
  const child = census.productionEntries.find((row) => row.id === "project-service-host-child");
  assert.deepEqual(child, {
    id: "project-service-host-child",
    source: "packages/project-service/src/project-service-host-child.ts",
    output: "dist/project-service-host-child.js",
    disposition: "bundled-internal-entry",
    declaredBy: "packages/project-service/src/local-process-lifecycle.ts",
    runtimeSpecifier: "./project-service-host-child.js",
  });
  const lifecycle = readFileSync(
    join(
      fileURLToPath(new URL(".", import.meta.url)),
      "../../project-service/src/local-process-lifecycle.ts",
    ),
    "utf8",
  );
  assert.match(lifecycle, /new URL\("\.\/project-service-host-child\.js", import\.meta\.url\)/u);
  assert.doesNotMatch(lifecycle, /import\.meta\.resolve/u);
});

check("packs PostgreSQL generation as a declared deferred entry", () => {
  assert.deepEqual(
    census.productionEntries.find((row) => row.id === "shape-generation"),
    {
      id: "shape-generation",
      source: "packages/db/src/shape/generation.ts",
      output: "dist/shape-generation.js",
      disposition: "bundled-internal-entry",
      declaredBy: "packages/karst/scripts/assemble-release.mjs",
      runtimeSpecifier: "./shape-generation.js",
    },
  );
  const activation = readFileSync(
    join(fileURLToPath(new URL(".", import.meta.url)), "../../app-host/src/shape-activation.ts"),
    "utf8",
  );
  assert.match(activation, /import\("@karst\/db\/shape\/generation"\)/u);
});

check("packs the project-scoped PGlite worker as a declared bundled entry", () => {
  const worker = census.productionEntries.find((row) => row.id === "pglite-worker");
  assert.deepEqual(worker, {
    id: "pglite-worker",
    source: "packages/project-service/src/pglite-worker.ts",
    output: "dist/pglite-worker.js",
    disposition: "bundled-internal-entry",
    declaredBy: "packages/project-service/src/pglite-infrastructure.ts",
    runtimeSpecifier: "./pglite-worker.js",
  });
  const lifecycle = readFileSync(
    join(
      fileURLToPath(new URL(".", import.meta.url)),
      "../../project-service/src/pglite-infrastructure.ts",
    ),
    "utf8",
  );
  assert.match(lifecycle, /new URL\("\.\/pglite-worker\.js", import\.meta\.url\)/u);
  const sourcePreparation = readFileSync(
    new URL("../scripts/prepare-source-runtime.mjs", import.meta.url),
    "utf8",
  );
  const sourceLauncher = readFileSync(
    new URL("../../../tools/karst-source.mjs", import.meta.url),
    "utf8",
  );
  assert.match(sourcePreparation, /SOURCE_CHILD_ENTRY_IDS = new Set\(\[[^\]]*"pglite-worker"/u);
  assert.match(sourcePreparation, /"package\/dist\/pglite-worker\.js"/u);
  assert.match(
    sourceLauncher,
    /pgliteWorkerEntryPath: join\(runtimePackage, "dist\/pglite-worker\.js"\)/u,
  );
});

check("packs the client transform worker beside the bundled service", () => {
  const worker = census.productionEntries.find((row) => row.id === "client-transform-worker");
  assert.deepEqual(worker, {
    id: "client-transform-worker",
    source: "packages/client-compiler/src/compile/client-transform-worker.ts",
    output: "dist/client-transform-worker.js",
    disposition: "bundled-internal-entry",
    declaredBy: "packages/client-compiler/src/compile/client-transform-worker-launch.ts",
    runtimeSpecifier: "./client-transform-worker.js",
  });
  const owner = readFileSync(
    join(
      fileURLToPath(new URL(".", import.meta.url)),
      "../../client-compiler/src/compile/client-transform-worker-launch.ts",
    ),
    "utf8",
  );
  assert.match(owner, /new URL\(source, import\.meta\.url\)/u);
});

check("packs the Pi Worker beside the bundled service", () => {
  const worker = census.productionEntries.find((row) => row.id === "pi-worker");
  assert.deepEqual(worker, {
    id: "pi-worker",
    source: "packages/project-service/src/pi-worker.ts",
    output: "dist/pi-worker.js",
    disposition: "bundled-internal-entry",
    declaredBy: "packages/project-service/src/pi-worker-host.ts",
    runtimeSpecifier: "./pi-worker.js",
  });
  const owner = readFileSync(
    join(
      fileURLToPath(new URL(".", import.meta.url)),
      "../../project-service/src/pi-worker-host.ts",
    ),
    "utf8",
  );
  assert.match(owner, /"\.\/pi-worker\.js"/u);
});

check("packs the production tenant activation publisher as a declared executable", () => {
  assert.deepEqual(
    census.productionEntries.find((row) => row.id === "tenant-activation-publisher"),
    {
      id: "tenant-activation-publisher",
      source: "packages/project-service/src/tenant-activation-publisher-command.ts",
      output: "dist/tenant-activation-publisher.js",
      disposition: "bundled",
    },
  );
});

check("packs native insert preparation beside the host without an authored export", () => {
  assert.deepEqual(
    census.productionEntries.find((row) => row.id === "module-insert-preparation"),
    {
      id: "module-insert-preparation",
      source: "packages/app-host/src/module-insert-preparation.ts",
      output: "dist/module-insert-preparation.js",
      disposition: "bundled-internal-entry",
      declaredBy: "packages/app-host/src/module-executor.ts",
      runtimeSpecifier: "./module-insert-preparation.js",
    },
  );
  const manifest = createDistManifest(census, COMMIT, ["dist/module-insert-preparation.js"]);
  assert.equal(Object.hasOwn(manifest.exports, "./module-insert-preparation"), false);
});

check("packs collection runtime support beside the host without an authored export", () => {
  assert.deepEqual(
    census.productionEntries.find((row) => row.id === "module-collection-runtime"),
    {
      id: "module-collection-runtime",
      source: "packages/db/src/collection-runtime.ts",
      output: "dist/module-collection-runtime.js",
      disposition: "bundled-internal-entry",
      declaredBy: "packages/app-host/src/module-executor.ts",
      runtimeSpecifier: "./module-collection-runtime.js",
    },
  );
  const manifest = createDistManifest(census, COMMIT, ["dist/module-collection-runtime.js"]);
  assert.equal(Object.hasOwn(manifest.exports, "./module-collection-runtime"), false);
});

check("packs the linked NF worker runtime beside the host without an authored export", () => {
  assert.deepEqual(
    census.productionEntries.find((row) => row.id === "nf-worker-runtime"),
    {
      id: "nf-worker-runtime",
      source: "packages/app-host/src/nf-worker-runtime.ts",
      output: "dist/nf-worker-runtime.js",
      disposition: "bundled-internal-entry",
      declaredBy: "packages/app-host/src/module-executor.ts",
      runtimeSpecifier: "./nf-worker-runtime.js",
    },
  );
  const manifest = createDistManifest(census, COMMIT, ["dist/nf-worker-runtime.js"]);
  assert.equal(Object.hasOwn(manifest.exports, "./nf-worker-runtime"), false);
});

check("ships the Pi MCP extension at the runtime URL named by the agent command", () => {
  const extension = census.productionEntries.find((row) => row.id === "pi-mcp-extension");
  assert.deepEqual(extension, {
    id: "pi-mcp-extension",
    source: "packages/cli/src/project/pi-mcp-extension.ts",
    output: "dist/karst-mcp.js",
    disposition: "bundled-internal-entry",
    declaredBy: "packages/cli/src/project/agent-command.ts",
    runtimeSpecifier: "./karst-mcp.js",
  });
});

check(
  "ships the Strada LSP server as a declared runtime-path entry with its TypeScript 6 library",
  () => {
    const server = census.productionEntries.find((row) => row.id === "strada-lsp-server");
    assert.deepEqual(server, {
      id: "strada-lsp-server",
      source: "packages/ts-checker/src/strada-lsp-server.ts",
      output: "dist/strada-lsp-server.js",
      disposition: "bundled-internal-entry",
      declaredBy: "packages/project-service/src/installed-checker-authority.ts",
      runtimeSpecifier: "./strada-lsp-server.js",
    });
    const sourcePreparation = readFileSync(
      new URL("../scripts/prepare-source-runtime.mjs", import.meta.url),
      "utf8",
    );
    assert.match(
      sourcePreparation,
      /SOURCE_CHILD_ENTRY_IDS = new Set\(\[[^\]]*"strada-lsp-server"/u,
    );
    assert.match(sourcePreparation, /"package\/dist\/strada-lsp-server\.js"/u);
  },
);

check("declares the exact tsrs checker the installed authority requires", () => {
  assert.deepEqual(
    census.exactInstalledDependencies.find(({ name }) => name === "tsrs"),
    {
      name: "tsrs",
      version: INSTALLED_TSRS_VERSION,
      rule: "native-platform-execution",
    },
  );
  const manifest = createDistManifest(census, COMMIT, ["dist/bin.js", "package.json"]);
  assert.equal(manifest.dependencies.tsrs, INSTALLED_TSRS_VERSION);
  // Its host platform packages arrive as tsrs's own optional dependencies, at the same version.
  const installed = requireFromPackage("tsrs/package.json");
  assert.equal(installed.version, INSTALLED_TSRS_VERSION);
  assert.ok(Object.keys(installed.optionalDependencies).length > 0);
  for (const version of Object.values(installed.optionalDependencies))
    assert.equal(version, INSTALLED_TSRS_VERSION);
});

// npm and pnpm refuse a required dependency restricted to another os or cpu (EBADPLATFORM), so a
// release that names the build host's binding package installs nowhere else.
const SUPPORTED_HOSTS = [
  { platform: "linux", arch: "x64", libc: "gnu" },
  { platform: "linux", arch: "arm64", libc: "gnu" },
  { platform: "darwin", arch: "x64", libc: null },
  { platform: "darwin", arch: "arm64", libc: null },
];

check(
  "names no platform package: each native wrapper pins every supported host's binding",
  async () => {
    const manifest = createDistManifest(census, COMMIT, ["dist/bin.js", "package.json"]);
    const installed = new Map();
    for (const root of await releaseDependencyRoots(census)) {
      const row = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
      installed.set(`${row.name}@${row.version}`, row);
    }
    const declared = { ...manifest.dependencies, ...manifest.optionalDependencies };
    assert.equal(declared.bufferutil, "4.1.0");
    for (const [name, version] of Object.entries(declared)) {
      const row = installed.get(`${name}@${version}`);
      assert.ok(row !== undefined, `${name}@${version} is not installed`);
      assert.deepEqual([row.os, row.cpu, row.libc], [undefined, undefined, undefined], name);
    }
    const bindings = (host) => ({
      esbuild: `@esbuild/${host.platform}-${host.arch}`,
      "@tailwindcss/oxide": exactNativeBindingName("oxide", host),
      lightningcss: exactNativeBindingName("lightningcss", host),
      tsrs: `@tsrs/${host.platform}-${host.arch}${host.libc === null ? "" : `-${host.libc}`}`,
    });
    for (const host of SUPPORTED_HOSTS) {
      for (const [wrapper, binding] of Object.entries(bindings(host))) {
        const version = manifest.dependencies[wrapper];
        assert.equal(
          installed.get(`${wrapper}@${version}`).optionalDependencies?.[binding],
          version,
          `${wrapper}@${version} does not pin ${binding}`,
        );
      }
    }
    await assert.rejects(
      releaseDependencyRoots({
        ...census,
        exactInstalledDependencies: [
          ...census.exactInstalledDependencies,
          { name: "@esbuild/linux-x64", version: "0.28.1", rule: "native-platform-execution" },
        ],
      }),
      /@esbuild\/linux-x64@0\.28\.1 is restricted to a platform/u,
    );
  },
);

check("a source runtime's karst lock integrity ignores the manifest's chunk file names", () => {
  const manifest = createDistManifest(census, COMMIT, [
    "dist/bin.js",
    "dist/catalog/chunks/chunk-aaaa.js",
    "package.json",
  ]);
  const renamed = {
    ...manifest,
    files: ["dist/bin.js", "dist/catalog/chunks/chunk-bbbb.js", "package.json"],
  };
  assert.equal(sourceKarstIntegrity(renamed), sourceKarstIntegrity(manifest));
  assert.notEqual(
    sourceKarstIntegrity({
      ...manifest,
      dependencies: { ...manifest.dependencies, esbuild: "0.0.0" },
    }),
    sourceKarstIntegrity(manifest),
  );
});

check("emits exact dependency and peer rosters", () => {
  const manifest = createDistManifest(census, COMMIT, ["dist/bin.js", "package.json"]);
  assert.deepEqual(manifest.peerDependencies, {
    "@solidjs/web": SOLID["@solidjs/web"],
    "solid-js": SOLID["solid-js"],
  });
  assert.equal(manifest.dependencies.esbuild, "0.28.1");
  // ws runs without them, so an install where they cannot build still succeeds.
  assert.deepEqual(manifest.optionalDependencies, {
    bufferutil: "4.1.0",
    "utf-8-validate": "6.0.6",
  });
  assert.equal(manifest.dependencies.bufferutil, undefined);
  assert.equal(manifest.dependencies["utf-8-validate"], undefined);
  assert.equal(manifest.dependencies["@esbuild/linux-x64"], undefined);
  assert.equal(manifest.dependencies["@solidjs/router"], SOLID["@solidjs/router"]);
  assert.equal(manifest.dependencies["drizzle-kit"], undefined);
  assert.equal(manifest.dependencies["drizzle-orm"], "1.0.0-rc.5");
  assert.equal(Object.hasOwn(manifest, "bundledDependencies"), false);
  for (const value of Object.values({
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
    ...manifest.peerDependencies,
  })) {
    assert.match(value, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u);
  }
});

check("keeps Node import and require export selection edge-specific", () => {
  assert.deepEqual(NODE_EXECUTABLE_CONDITIONS, ["node"]);
  assert.equal(NODE_EXECUTABLE_CONDITIONS.includes("import"), false);
  assert.equal(NODE_EXECUTABLE_CONDITIONS.includes("require"), false);
});

check("refuses private and undeclared output imports", () => {
  assert.throws(
    () => assertOutputImports(["@karst/authoring", "not-declared"], { esbuild: "0.28.1" }),
    /external private workspace import @karst\/authoring; undeclared external import not-declared/u,
  );
});

check("accepts declared package subpaths and platform imports", () => {
  assert.doesNotThrow(() =>
    assertOutputImports(["node:fs", "path", "@solidjs/web", "@solidjs/web/web-storage"], {
      "@solidjs/web": "2.0.0-rc.5",
    }),
  );
});

check("admits the lifecycle host package-path handoff without admitting installed reads", () => {
  const path = "packages/project-service/src/local-process-lifecycle.ts";
  const lifecycle = readFileSync(
    new URL("../../project-service/src/local-process-lifecycle.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotThrow(() => assertProductionInstalledReadClosure({ [path]: lifecycle }));
  for (const read of [
    'readFile(join(this.options.project.root, "node_modules", "package.json"));',
    'readFile("node_modules/compiler/index.js");',
  ]) {
    assert.throws(
      () => assertProductionInstalledReadClosure({ [path]: `${lifecycle}\n${read}` }),
      /undeclared installed-tree read/u,
    );
  }
  assert.throws(
    () =>
      assertProductionInstalledReadClosure({
        "packages/project-service/src/runtime.ts":
          '{ projectPackageRoot: join(this.options.project.root, "node_modules") }',
      }),
    /undeclared installed-tree read/u,
  );
});

check(
  "admits the export's generated Lucide transform text without admitting installed reads",
  () => {
    const path = "packages/cli/src/eject-v5.ts";
    const eject = readFileSync(new URL("../../cli/src/eject-v5.ts", import.meta.url), "utf8");
    assert.match(eject, /const NATIVE_LUCIDE_IMPORTS_TS =/u);
    assert.doesNotThrow(() => assertProductionInstalledReadClosure({ [path]: eject }));
    assert.throws(
      () =>
        assertProductionInstalledReadClosure({
          [path]: `${eject}\nreadFileSync(join(projectRoot, "package.json"), "utf8");`,
        }),
      /undeclared installed-tree read/u,
    );
  },
);

check("allows installed reads only inside the installed-authority modules", () => {
  assert.doesNotThrow(() =>
    assertProductionInstalledReadClosure(
      {
        "packages/project-service/src/installed-input.ts":
          'existsSync(join(candidate, "node_modules", name, "package.json"));',
      },
      "/checkout/karst",
    ),
  );
  assert.doesNotThrow(() =>
    assertProductionInstalledReadClosure(
      {
        "packages/project-service/src/installed-checker-authority.ts":
          'const installedTree = realpathSync(join(projectRoot, "node_modules"));',
      },
      "/checkout/karst",
    ),
  );
  assert.doesNotThrow(() =>
    assertProductionInstalledReadClosure(
      {
        "packages/ts-checker/src/installed-checker-lsp-verdict.ts":
          'symlinkSync(join(authority.installedRoot, "node_modules"), join(workdir, "node_modules"), "dir");',
      },
      "/checkout/karst",
    ),
  );
  assert.throws(
    () =>
      assertProductionInstalledReadClosure(
        {
          "packages/ts-checker/src/verdict.ts":
            'readFileSync(join(authority.installedPackageRoot, "package.json"));',
        },
        "/checkout/karst",
      ),
    /undeclared installed-tree read/u,
  );
  assert.doesNotThrow(() =>
    assertProductionInstalledReadClosure(
      {
        "packages/cli/src/create.ts":
          'rm(join(projectRoot, "node_modules"), { recursive: true, force: true });',
      },
      "/checkout/karst",
    ),
  );
  assert.doesNotThrow(() =>
    assertProductionInstalledReadClosure(
      {
        "packages/cli/src/create-templates.ts": [
          'const NPM_PATCH_APPLIER_SOURCE = `const root = join("node_modules", name);',
          'readFileSync(join(root, "package.json"), "utf8");',
          "throw new Error(\\`\\${name}\\`);",
          "`;",
        ].join("\n"),
      },
      "/checkout/karst",
    ),
  );
  assert.throws(
    () =>
      assertProductionInstalledReadClosure(
        {
          "packages/cli/src/create-templates.ts": [
            "const NPM_PATCH_APPLIER_SOURCE = `x`;",
            'readFileSync(join(projectRoot, "package.json"));',
          ].join("\n"),
        },
        "/checkout/karst",
      ),
    /undeclared installed-tree read/u,
  );
  assert.doesNotThrow(() =>
    assertProductionInstalledReadClosure(
      {
        "packages/app-host/src/module-executor.ts": [
          'readFile(join(routerRoot, "package.json"));',
          'await writeFile(join(moduleRoot, "package.json"), \'{"type":"module"}\\n\', "utf8");',
          'const destination = join(moduleRoot, "node_modules", ...segments);',
        ].join("\n"),
      },
      "/checkout/karst",
    ),
  );
  assert.throws(
    () =>
      assertProductionInstalledReadClosure({
        "packages/project-service/src/runtime.ts":
          'rm(join(projectRoot, "node_modules"), { recursive: true, force: true });',
      }),
    /undeclared installed-tree read/u,
  );
  assert.throws(
    () =>
      assertProductionInstalledReadClosure({
        "packages/project-service/src/runtime.ts": [
          'const manifestPath = join(projectRoot, "package.json");',
          "await readFile(manifestPath);",
        ].join("\n"),
      }),
    /undeclared installed-tree read/u,
  );
  for (const source of [
    'readFile(join(projectRoot, "package-lock.json"))',
    'readFile("node_modules/compiler/index.js")',
    'readFile(join(projectRoot, "package.json"))',
  ]) {
    assert.throws(
      () =>
        assertProductionInstalledReadClosure({ "packages/project-service/src/runtime.ts": source }),
      /undeclared installed-tree read/u,
    );
  }
  assert.throws(
    () =>
      assertProductionInstalledReadClosure(
        {
          "packages/project-service/src/runtime.ts": 'readFile("/checkout/karst/source.ts")',
        },
        "/checkout/karst",
      ),
    /contains the selected checkout path/u,
  );
});

check("allows the source-tree host package-root handoff without permitting installed reads", () => {
  const path = "packages/project-service/src/local-process-lifecycle.ts";
  const source = readFileSync(
    new URL("../../project-service/src/local-process-lifecycle.ts", import.meta.url),
    "utf8",
  );
  const handoff = '{ projectPackageRoot: join(this.options.project.root, "node_modules") }';
  assert.doesNotThrow(() => assertProductionInstalledReadClosure({ [path]: source }));
  assert.throws(
    () =>
      assertProductionInstalledReadClosure({ "packages/project-service/src/runtime.ts": handoff }),
    /undeclared installed-tree read/u,
  );
  for (const read of [
    'readFile(join(this.options.project.root, "node_modules", "compiler/index.js"));',
    'readFileSync(join(this.options.project.root, "node_modules", "compiler/package.json"));',
    '{ projectPackageRoot: readFile(join(this.options.project.root, "node_modules")) }',
  ]) {
    assert.throws(
      () => assertProductionInstalledReadClosure({ [path]: `${source}\n${read}` }),
      /undeclared installed-tree read/u,
    );
  }
});

check("rejects every production source-time tsx loader", () => {
  for (const source of [
    'import { register } from "tsx/esm/api";',
    'import { register } from "tsx/esm/api";\nregister();',
    'await import("tsx/esm/api");',
  ]) {
    assert.throws(
      () => assertProductionInstalledReadClosure({ "packages/cli/src/bin.ts": source }),
      /source-time tsx loader/u,
    );
  }
});

check("packs the portable reactive-data library and no legacy entry", () => {
  const reactiveData = census.projectExports.find((row) => row.specifier === "karst/reactive-data");
  assert.deepEqual(reactiveData.runtimeExports, [
    "withLiveRefresh",
    "withOptimism",
    "createOptimisticView",
  ]);
  assert.equal(reactiveData.runtimeExports.includes("liveQuery"), false);
  assert.ok(reactiveData.typeExports.includes("OptimisticListView"));
  assert.equal(reactiveData.disposition, "deliberately-exported");
  assert.equal(reactiveData.output, "dist/reactive-data/index.js");
  assert.equal(reactiveData.declarations, "dist/reactive-data/index.d.ts");
  const manifest = createDistManifest(census, COMMIT, ["dist/bin.js", "package.json"]);
  assert.equal(manifest.name, "karst");
  assert.equal(manifest.exports["./reactive-data"].import, "./dist/reactive-data/index.js");
  assert.equal(manifest.exports["./reactive-data"].types, "./dist/reactive-data/index.d.ts");
  assert.equal(Object.hasOwn(manifest.exports, "./live-query"), false);
  assert.equal(Object.hasOwn(manifest.exports, "./liveQuery"), false);
  assert.equal(Object.hasOwn(manifest.dependencies ?? {}, "reactive-data"), false);
  assert.equal(Object.hasOwn(manifest.peerDependencies ?? {}, "reactive-data"), false);
});

check("lets only the karst/db declaration read the collection typings", () => {
  const registry = "type Name = keyof KarstCollectionRegistry;\n";
  assert.doesNotThrow(() =>
    assertCollectionTypingsReader("karst/db", "dist/db/index.d.ts", registry),
  );
  assert.doesNotThrow(() =>
    assertCollectionTypingsReader("karst/catalog", "dist/catalog/index.d.ts", "export {};\n"),
  );
  for (const declaration of [
    registry,
    'import type { CollectionName } from "karst/db";\n',
    "export type Schema = typeof import('karst/db/schema');\n",
  ]) {
    assert.throws(
      () =>
        assertCollectionTypingsReader("karst/catalog", "dist/catalog/internal/x.d.ts", declaration),
      /dist\/catalog\/internal\/x\.d\.ts \(karst\/catalog\) reads the collection typings/u,
    );
  }
});

check("requires every declared project runtime binding", () => {
  assert.doesNotThrow(() =>
    assertRuntimeExportRoster(
      "karst/auth",
      ["asSystem", "currentUser"],
      ["asSystem", "currentUser"],
    ),
  );
  assert.throws(
    () => assertRuntimeExportRoster("karst/storage", ["Storage"], []),
    /karst\/storage runtime exports drifted/u,
  );
});

check(
  "publishes the strict collection API and generated native schema",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-db-declarations-test-"));
    try {
      const project = await buildProjectExports(root, {
        ...census,
        projectExports: census.projectExports.filter(
          (row) =>
            row.specifier === "karst/db" ||
            row.specifier === "karst/db/schema" ||
            row.specifier === "karst/db/schema-emit" ||
            row.specifier === "karst/db/postgres" ||
            row.specifier === "karst/db/d1" ||
            row.specifier === "karst/db/durable-object",
        ),
      });
      // The Cloudflare bindings import the Workers runtime only at first use, so Node loads them
      // (it renders a client-mode Worker's shell), and their declarations name neither it nor a
      // private package.
      for (const name of ["d1", "durable-object"]) {
        const output = await readFile(join(root, `dist/db/${name}.js`), "utf8");
        assert.match(output, /import\("cloudflare:workers"\)/u);
        assert.doesNotMatch(output, /from "cloudflare:workers"|node:sqlite/u);
        assert.doesNotMatch(
          await readFile(join(root, `dist/db/${name}.d.ts`), "utf8"),
          /(?:from|import\() *"(?:cloudflare:workers|@karst\/)/u,
        );
      }
      assertOutputImports(
        project.imports,
        Object.fromEntries(
          census.exactInstalledDependencies.map(({ name, version }) => [name, version]),
        ),
      );
      const standaloneRow = census.projectExports.find(
        (row) => row.specifier === "karst/db/postgres",
      );
      const relativeMetafile = (specifier) => ({
        inputs: {},
        outputs: {
          "dist/db/postgres.js": {
            imports: [{ path: specifier, external: true }],
            exports: ["connect"],
          },
        },
      });
      assert.deepEqual(
        assertProjectExportSelfReferences(census, standaloneRow, relativeMetafile("./server.js")),
        ["./server.js"],
      );
      assert.throws(
        () =>
          assertProjectExportSelfReferences(
            census,
            standaloneRow,
            relativeMetafile("../server.js"),
          ),
        /unbuilt relative export/u,
      );
      assert.throws(
        () =>
          assertProjectExportSelfReferences(
            census,
            { ...standaloneRow, specifier: "karst/auth" },
            relativeMetafile("./server.js"),
          ),
        /unbuilt relative export/u,
      );
      const declaration = await readFile(join(root, "dist/db/index.d.ts"), "utf8");
      assert.match(declaration, /interface KarstCollectionRegistry/u);
      assert.doesNotMatch(declaration, /EntityFieldBuilder|declare const DB/u);

      const runtime = await import(pathToFileURL(join(root, "dist/db/index.js")).href);
      assert.deepEqual(Object.keys(runtime).sort(), [
        "aggregate",
        "collection",
        "count",
        "create",
        "createMany",
        "distinct",
        "drizzle",
        "find",
        "findById",
        "findOne",
        "relationshipOptions",
        "remove",
        "removeMany",
        "transaction",
        "update",
        "updateMany",
      ]);
      const marker = runtime.collection("tasks", { title: { type: "text" } });
      assert.equal(marker.name, "tasks");
      assert.equal(Object.isFrozen(marker), true);
      assert.throws(() => runtime.find({ collection: "tasks" }), {
        code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      });
      assert.throws(() => runtime.transaction(async () => undefined), {
        code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      });
      assert.throws(() => runtime.drizzle.select(), {
        code: "KST_CAPABILITY_USED_OUTSIDE_REQUEST",
      });

      await mkdir(join(root, "node_modules"), { recursive: true });
      await symlink(
        dirname(requireFromDatabase.resolve("drizzle-orm")),
        join(root, "node_modules/drizzle-orm"),
        "dir",
      );
      const requireFromDb = createRequire(new URL("../../db/package.json", import.meta.url));
      await symlink(
        dirname(requireFromDb.resolve("pg/package.json")),
        join(root, "node_modules/pg"),
        "dir",
      );
      const server = await import(pathToFileURL(join(root, "dist/db/server.js")).href);
      const standalone = await import(pathToFileURL(join(root, "dist/db/postgres.js")).href);
      // Node itself, as a client-mode Worker build's shell render runs it, loads both Cloudflare
      // bindings: it refuses the `cloudflare:` scheme, which the object class falls back from.
      const nodeLoaded = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `const { KarstData } = await import(${JSON.stringify(pathToFileURL(join(root, "dist/db/durable-object.js")).href)});` +
            `await import(${JSON.stringify(pathToFileURL(join(root, "dist/db/d1.js")).href)});` +
            "console.log(typeof KarstData);",
        ],
        { encoding: "utf8" },
      );
      assert.equal(nodeLoaded.trim(), "function");
      const { pgTable, uuid } = requireFromDatabase("drizzle-orm/pg-core");
      const tasks = pgTable("tasks", { id: uuid("id").primaryKey() });
      standalone.connect(
        {
          collectionSchema: {
            generation: "release",
            collections: {
              tasks: {
                key: "tasks",
                entity: "tasks",
                physicalTable: "public.tasks",
                fields: { id: { kind: "uuid", physicalName: "id" } },
                relations: {},
              },
            },
          },
          entities: [],
          tables: { tasks },
        },
        { connectionString: "" },
      );
      await assert.rejects(server.find({ collection: "tasks" }), {
        code: "KST_STANDALONE_DATABASE_UNAVAILABLE",
      });

      // The schema emitter is its own bundle: only the shared symbol reaches both `karst/db` targets.
      const schemaEmit = await import(pathToFileURL(join(root, "dist/db/schema-emit.js")).href);
      assert.deepEqual(Object.keys(schemaEmit).sort(), [
        "collectCollectionDeclarations",
        "emitStandaloneSchemaFiles",
      ]);
      const collected = await schemaEmit.collectCollectionDeclarations(() => {
        runtime.collection("browser_target", { title: { type: "text" } });
        server.collection("node_target", { title: { type: "text" } });
      });
      assert.deepEqual(
        collected.map(({ name }) => name),
        ["browser_target", "node_target"],
      );
      const emitted = schemaEmit.emitStandaloneSchemaFiles(collected);
      assert.match(emitted["db/schema.ts"], /pgTable\("node_target"/u);
      assert.match(emitted["karst-env.d.ts"], /readonly "node_target"/u);
      assert.deepEqual(await schemaEmit.collectCollectionDeclarations(() => undefined), []);
      const emitterDeclaration = await readFile(join(root, "dist/db/schema-emit.d.ts"), "utf8");
      assert.match(emitterDeclaration, /function emitStandaloneSchemaFiles/u);
      assert.match(emitterDeclaration, /interface CollectedCollectionDeclaration/u);
      assert.match(emitterDeclaration, /type StandaloneSchemaFiles = /u);
      const emitter = await readFile(join(root, "dist/db/schema-emit.js"), "utf8");
      assert.deepEqual(
        ts
          .createSourceFile("schema-emit.js", emitter, ts.ScriptTarget.Latest)
          .statements.filter(ts.isImportDeclaration)
          .map((statement) => statement.moduleSpecifier.text)
          .sort(),
        ["drizzle-orm/pg-core", "node:crypto"],
      );
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({
          name: "karst",
          type: "module",
          exports: {
            "./db": { types: "./dist/db/index.d.ts", import: "./dist/db/index.js" },
            "./db/schema": { types: "./dist/db/schema.d.ts", import: "./dist/db/schema.js" },
          },
        }),
      );
      const { emitCollectionDts } = await import("../../nf-transform/src/dts.ts");
      const generated = join(root, "karst-env.d.ts");
      await writeFile(
        generated,
        emitCollectionDts(
          {
            generation: "release-test",
            collections: {
              tasks: {
                descriptors: {
                  title: { type: "text", required: true },
                  status: { type: "enum", values: ["open", "done"] },
                },
              },
            },
            nativeExports: [{ name: "tasks" }],
          },
          { topicNames: [] },
        ),
      );
      const consumer = join(root, "consumer.ts");
      await writeFile(
        consumer,
        [
          'import { collection, create, drizzle, find } from "karst/db";',
          'import { tasks } from "karst/db/schema";',
          'import { eq } from "drizzle-orm";',
          'collection("tasks", { title: { type: "text", required: true }, status: { type: "enum", values: ["open", "done"] } });',
          'create({ collection: "tasks", data: { title: "Ready", status: "open" } });',
          'const rows = await find({ collection: "tasks", select: { title: true } });',
          "const title: string | null = rows[0]!.title;",
          "// @ts-expect-error unselected fields are absent",
          "rows[0]!.status;",
          "// @ts-expect-error collection names come from generated facts",
          'find({ collection: "missing" });',
          "// @ts-expect-error enum values are closed",
          'find({ collection: "tasks", where: { status: { equals: "invalid" } } });',
          'const native = await drizzle.select({ title: tasks.title }).from(tasks).where(eq(tasks.status, "open"));',
          "const nativeTitle: string | null = native[0]!.title;",
          "void [title, nativeTitle];",
          "",
        ].join("\n"),
        "utf8",
      );
      const program = ts.createProgram([consumer, generated], {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2022,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
      });
      assert.deepEqual(
        ts
          .getPreEmitDiagnostics(program)
          .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")),
        [],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

check("refuses duplicate block-scoped declaration bindings", () => {
  assert.doesNotThrow(() =>
    assertNoDuplicateDeclarationBindings(
      "declare const DB: Database;\nexport { DB };\n",
      "karst/db",
    ),
  );
  assert.throws(
    () =>
      assertNoDuplicateDeclarationBindings(
        "declare const DB: Database;\ndeclare const DB: Database;\nexport { DB };\n",
        "karst/db",
      ),
    /karst\/db redeclares block-scoped binding DB/u,
  );
});

check("names a source the declaration emit left out", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-declaration-emit-test-"));
  try {
    const path = (name) => join(root, name);
    await writeFile(
      path("entry.ts"),
      'export { value } from "./value";\nexport type { Options } from "external-package";\n',
    );
    await writeFile(
      path("value.ts"),
      'import { inner } from "./nested/inner.js";\nexport const value = inner;\n',
    );
    await mkdir(path("nested"));
    await writeFile(path("nested/inner.ts"), "export const inner = 1;\n");
    await writeFile(path("unrelated.ts"), "export const unrelated = 1;\n");
    const inputs = ["entry.ts", "value.ts", "nested/inner.ts", "unrelated.ts"].map(path);
    const emitted = (...names) => ({
      inputs,
      declarations: new Map(names.map((name) => [path(name), ""])),
    });
    const roots = [path("entry.ts")];
    assert.equal(
      unemittedDeclarationSource(roots, emitted("value.ts", "nested/inner.ts")),
      path("entry.ts"),
    );
    assert.equal(unemittedDeclarationSource(roots, emitted("entry.ts")), path("value.ts"));
    assert.equal(
      unemittedDeclarationSource(roots, emitted("entry.ts", "value.ts")),
      path("nested/inner.ts"),
    );
    // A source no emitted file imports, and an import that leaves the checkout, are not owed.
    assert.equal(
      unemittedDeclarationSource(roots, emitted("entry.ts", "value.ts", "nested/inner.ts")),
      undefined,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check(
  "retains catalog declaration module scopes, namespace imports and export aliases",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-catalog-declarations-test-"));
    const sources = new Map([
      [
        "entry.d.ts",
        [
          'export { DatePickerContext } from "./date-picker.js";',
          'export { DialogContent } from "./dialog.js";',
          'export { DialogContent as SheetContent } from "./sheet.js";',
          'export { Chart } from "./chart.js";',
          "",
        ].join("\n"),
      ],
      [
        "date-picker.d.ts",
        [
          'import { DatePicker as DatePickerPrimitive } from "./primitive.js";',
          'import type { External } from "external";',
          "declare const DatePickerContext: (props: DatePickerPrimitive.ContextProps) => External;",
          "export { DatePickerContext };",
          "",
        ].join("\n"),
      ],
      [
        "primitive.d.ts",
        [
          "export declare namespace DatePicker {",
          "  type ContextProps = { children: (context: { selected: true }) => unknown };",
          "}",
          "",
        ].join("\n"),
      ],
      [
        "dialog.d.ts",
        [
          "type DialogContentProps = { modal: true };",
          'declare const DialogContent: (props: DialogContentProps) => "dialog";',
          "export { DialogContent };",
          "",
        ].join("\n"),
      ],
      [
        "sheet.d.ts",
        [
          'type DialogContentProps = { position?: "right" | "left" };',
          'declare const DialogContent: (props: DialogContentProps) => "sheet";',
          "export { DialogContent };",
          "",
        ].join("\n"),
      ],
      [
        "chart.d.ts",
        [
          'declare const BaseChart: (props: { kind: "chart" }) => "chart";',
          "export { BaseChart as Chart };",
          "",
        ].join("\n"),
      ],
    ]);
    try {
      await Promise.all(
        [...sources].map(([name, source]) => writeFile(join(root, name), source, "utf8")),
      );
      const declarations = new Map(
        [...sources].map(([name, source]) => [join(root, name), source]),
      );
      const row = {
        specifier: "karst/catalog",
        declarations: "dist/catalog/index.d.ts",
        runtimeExports: ["Chart", "DatePickerContext", "DialogContent", "SheetContent"],
        typeExports: [],
        emittedPackageReferences: ["external"],
      };
      const options = {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        target: ts.ScriptTarget.ES2022,
        strict: true,
        skipLibCheck: false,
      };
      const graph = catalogDeclarationGraph({
        entry: join(root, "entry.d.ts"),
        row,
        declarations,
        options,
        sourceRoot: root,
      });
      assert.deepEqual([...graph.files.keys()].sort(), [
        "dist/catalog/index.d.ts",
        "dist/catalog/internal/chart.d.ts",
        "dist/catalog/internal/date-picker.d.ts",
        "dist/catalog/internal/dialog.d.ts",
        "dist/catalog/internal/primitive.d.ts",
        "dist/catalog/internal/sheet.d.ts",
      ]);
      assert.match(graph.files.get("dist/catalog/internal/chart.d.ts"), /BaseChart as Chart/u);
      assert.match(
        graph.files.get("dist/catalog/internal/date-picker.d.ts"),
        /DatePicker as DatePickerPrimitive/u,
      );
      assert.deepEqual(graph.references, ["external"]);
      assert.equal(
        [...graph.files.values()].some((source) => /from ["']@karst\//u.test(source)),
        false,
      );

      await Promise.all(
        [...graph.files].map(async ([name, source]) => {
          const output = join(root, "release", name);
          await mkdir(dirname(output), { recursive: true });
          await writeFile(output, source, "utf8");
        }),
      );
      await mkdir(join(root, "release", "node_modules", "external"), { recursive: true });
      await writeFile(
        join(root, "release", "node_modules", "external", "package.json"),
        JSON.stringify({ name: "external", version: "1.0.0", types: "./index.d.ts" }),
        "utf8",
      );
      await writeFile(
        join(root, "release", "node_modules", "external", "index.d.ts"),
        "export type External = { value: true };\n",
        "utf8",
      );
      const consumer = join(root, "release", "consumer.ts");
      await writeFile(
        consumer,
        [
          'import { Chart, DatePickerContext, DialogContent, SheetContent } from "./dist/catalog/index.js";',
          "DatePickerContext({ children: context => context.selected });",
          'SheetContent({ position: "right" });',
          "DialogContent({ modal: true });",
          'Chart({ kind: "chart" });',
          "",
        ].join("\n"),
        "utf8",
      );
      const program = ts.createProgram([consumer], { ...options, noEmit: true });
      assert.deepEqual(
        ts.getPreEmitDiagnostics(program).map((diagnostic) => diagnostic.code),
        [],
      );
      assert.throws(
        () =>
          catalogDeclarationGraph({
            entry: join(root, "entry.d.ts"),
            row: { ...row, runtimeExports: [...row.runtimeExports, "Missing"] },
            declarations,
            options,
            sourceRoot: root,
          }),
        /declaration runtime exports drifted/u,
      );
      for (const emittedPackageReferences of [[], ["external", "extra"]]) {
        assert.throws(
          () =>
            catalogDeclarationGraph({
              entry: join(root, "entry.d.ts"),
              row: { ...row, emittedPackageReferences },
              declarations,
              options,
              sourceRoot: root,
            }),
          /declaration package references drifted/u,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

check("requires closed JavaScript imports in the embedded Solid kernel", () => {
  assert.equal(
    rewriteEmbeddedKernelImports(
      "web/web.js",
      'export * from "solid-js";\nconst load = () => import("@solidjs/signals");\n',
      new Map([
        ["solid-js", "../solid/index.js"],
        ["@solidjs/signals", "../signals/index.js"],
      ]),
    ),
    'export * from "../solid/index.js";\nconst load = () => import("../signals/index.js");\n',
  );
  assert.doesNotThrow(() =>
    assertEmbeddedKernelImports(
      "solid/src/index.js",
      'export { createSignal } from "../../signals/src/index.js";',
    ),
  );
  assert.throws(
    () => assertEmbeddedKernelImports("solid/src/index.js", 'export * from "@solidjs/signals";'),
    /non-relative module specifier: @solidjs\/signals/u,
  );
  assert.throws(
    () =>
      assertEmbeddedKernelImports("solid/src/refresh/index.js", 'import { DEV } from "solid-js";'),
    /non-relative module specifier: solid-js/u,
  );
  assert.throws(
    () =>
      assertEmbeddedKernelImports("signals/src/index.js", 'await import("some-package/subpath");'),
    /non-relative module specifier: some-package\/subpath/u,
  );
  assert.throws(
    () => assertEmbeddedKernelImports("web/web.js", 'import "./delegated-event-slot.ts";'),
    /TypeScript module specifier/u,
  );
});

check("includes the Solid kernel license", () => {
  assert.ok(census.noticeInput.karstFiles.includes("packages/solid-kernel/LICENSE"));
});

check("rejects catalog output compiled with the classic React JSX transform", () => {
  assert.doesNotThrow(() =>
    assertSolidCatalogOutput("const view = template(`<button></button>`);"),
  );
  assert.throws(
    () => assertSolidCatalogOutput("const view = React.createElement(Button, null);"),
    /classic React JSX transform/u,
  );
  assert.throws(
    () => assertSolidCatalogOutput("const view = React.Fragment;"),
    /classic React JSX transform/u,
  );
});

check("requires the scoped require bridge in Node ESM bundles", () => {
  assert.doesNotThrow(() =>
    assertNodeEsmRequireBridge(
      "/* karst-node-esm-require */\nconst require = __karstCreateRequire(import.meta.url);",
      "dist/runner.js",
    ),
  );
  assert.throws(
    () =>
      assertNodeEsmRequireBridge("throw Error('Dynamic require of \"path\" is not supported');"),
    /dist\/runner\.js|Node ESM bundle lacks the Node ESM require bridge/u,
  );
});

check("requires a fresh staging directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-release-test-"));
  const absent = join(root, "absent");
  try {
    await assert.doesNotReject(assertFreshDirectory(absent));
    await mkdir(absent);
    await assert.rejects(assertFreshDirectory(absent), /already exists/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("binds release assembly to one clean selected HEAD", () => {
  assert.equal(assertCleanSelectedCommit("", COMMIT), COMMIT);
  assert.throws(() => assertCleanSelectedCommit("?? stray", COMMIT), /clean committed tree/u);
  assert.throws(() => assertCleanSelectedCommit("", COMMIT, "f".repeat(40)), /differs from HEAD/u);
});

check("a bundled release reads its starters from starters/, not the checkout", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-starters-release-test-"));
  try {
    await copyStarters(root);
    await writeFile(join(root, "release-metadata.json"), "{}\n");
    const repo = join(dirname(fileURLToPath(import.meta.url)), "../../..");
    // Catalog locates the starter directory and reads it. Assets print as their content hash: as
    // JSON their bytes would overflow the child's output buffer.
    const entry =
      `import { readStarter, starterContentHash, starterNames, startersDirectory } from ${JSON.stringify(join(repo, "packages/catalog/src/starters.ts"))};\n` +
      "const root = startersDirectory();\n" +
      "process.stdout.write(JSON.stringify(starterNames(root).map((name) => {\n" +
      "  const starter = readStarter(name, root);\n" +
      "  return { ...starter, assets: starter.assets.map((asset) => asset.path), contentHash: starterContentHash(starter) };\n" +
      "})));\n";
    await build({
      absWorkingDir: repo,
      stdin: { contents: entry, loader: "ts", resolveDir: repo },
      outfile: join(root, "dist/main.mjs"),
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
    });
    const read = () =>
      execFileSync(process.execPath, [join(root, "dist/main.mjs")], {
        cwd: tmpdir(),
        encoding: "utf8",
      });
    const packaged = JSON.parse(read());
    assert.deepEqual(
      packaged.map((starter) => starter.name),
      ["empty", "melty-karts", "ui-demo"],
    );
    assert.deepEqual(
      packaged,
      JSON.parse(
        execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", entry], {
          cwd: repo,
          encoding: "utf8",
        }),
      ),
    );
    // A packaged starter edit is what the release serves.
    await writeFile(join(root, "starters/empty/src/app.css"), "/* packaged */\n");
    assert.match(read(), /packaged/u);
    assert.doesNotThrow(() =>
      assertNoForbiddenStageFiles([
        "starters/empty/src/app.tsx",
        "starters/ui-demo/src/mail/a.css",
        "starters/melty-karts/starter.json",
        "starters/melty-karts/public/models/kart.obj",
      ]),
    );
    for (const path of [
      "starters/empty/README.md",
      "starters/empty/tsconfig.json",
      "starters/empty/src/notes.md",
      "starters/empty/src/starter.json",
      "starters/empty/README/public/a.png",
      "starters/empty/public/a.ts",
      "starters/empty/public/js/a.js.map",
    ]) {
      assert.throws(() => assertNoForbiddenStageFiles([path]), /forbidden release file/u);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("rejects TypeScript, source maps, tests, fixtures and build configuration", () => {
  assert.doesNotThrow(() =>
    assertNoForbiddenStageFiles([
      "dist/bin.js",
      "dist/catalog/index.d.ts",
      "frozen/index.html",
      "THIRD_PARTY_NOTICES.md",
    ]),
  );
  for (const path of [
    "src/index.ts",
    "dist/bin.js.map",
    "test/release.test.js",
    "fixtures/input.js",
    "tsconfig.json",
    "dist/cache.tsbuildinfo",
    "held/button.js",
  ]) {
    assert.throws(() => assertNoForbiddenStageFiles([path]), /forbidden release file/u);
  }
});

check("inventories staged bytes deterministically and rejects symlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-release-inventory-"));
  try {
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "b.js"), "b\n");
    await writeFile(join(root, "dist", "a.js"), "a\n");
    const first = await inventoryDirectory(root);
    const second = await inventoryDirectory(root);
    assert.deepEqual(first, second);
    assert.deepEqual(
      first.map((row) => row.path),
      ["dist/a.js", "dist/b.js"],
    );
    assert.ok(first.every((row) => /^sha256:[0-9a-f]{64}$/u.test(row.digest)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check(
  "builds the project-service runtime fixture outside package paths",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-project-service-fixture-test-"));
    const target = join(root, "runtime");
    try {
      await prepareProjectServiceTestFixture(target);
      const marker = JSON.parse(await readFile(join(target, FIXTURE_MARKER), "utf8"));
      assert.deepEqual(Object.keys(marker), ["schema", "sourceDigest"]);
      assert.equal(marker.schema, "karst.project-service-test-fixture.v1");
      assert.match(marker.sourceDigest, /^sha256:[0-9a-f]{64}$/u);
      // Peers may edit the shared checkout during the build: compare against the digest as it stands now.
      const markWith = (sourceDigest) =>
        writeFile(join(target, FIXTURE_MARKER), `${JSON.stringify({ ...marker, sourceDigest })}\n`);
      const stale = `sha256:${"0".repeat(64)}`;
      await markWith(fixtureSourceDigest());
      const built = (await stat(join(target, "dist/runtime/client-executor.js"))).mtimeMs;
      await ensureProjectServiceTestFixture(target);
      assert.equal((await stat(join(target, "dist/runtime/client-executor.js"))).mtimeMs, built);
      await markWith(stale);
      await ensureProjectServiceTestFixture(target);
      assert.notEqual(
        JSON.parse(await readFile(join(target, FIXTURE_MARKER), "utf8")).sourceDigest,
        stale,
      );
      assert.ok((await readFile(join(target, "frozen/client-library.json"))).byteLength > 0);
      assert.ok(
        (await readFile(join(target, "dist/project-service-host-child.js"))).byteLength > 0,
      );
      assert.ok((await readFile(join(target, "dist/pglite-worker.js"))).byteLength > 0);
      assert.ok((await readFile(join(target, "dist/client-transform-worker.js"))).byteLength > 0);
      // The bundled worker loads its Babel closure, reports ready, and answers a request.
      const transformReply = await new Promise((resolve, reject) => {
        const worker = new Worker(join(target, "dist/client-transform-worker.js"));
        worker.on("message", (message) => {
          if (message.kind === "ready") {
            worker.postMessage({
              kind: "request",
              id: 7,
              request: { op: "nope", input: null, frozen: [] },
            });
          } else {
            void worker.terminate().then(() => resolve(message), reject);
          }
        });
        worker.once("error", reject);
      });
      assert.equal(transformReply.kind, "reply");
      assert.equal(transformReply.id, 7);
      assert.equal(transformReply.reply.ok, false);
      assert.match(
        transformReply.reply.error.message,
        /KST_CLIENT_COMPILE_FAILED: unknown client transform op "nope"/u,
      );
      const insertPreparation = await readFile(
        join(target, "dist/module-insert-preparation.js"),
        "utf8",
      );
      assert.match(insertPreparation, /prepareInsertRow/u);
      assert.doesNotMatch(insertPreparation, /from ["']@karst\//u);
      const collectionRuntime = await readFile(
        join(target, "dist/module-collection-runtime.js"),
        "utf8",
      );
      assert.match(collectionRuntime, /executeCollectionOperation/u);
      assert.doesNotMatch(collectionRuntime, /from ["']@karst\//u);
      for (const engine of ["pg", "sqlite"]) {
        const dialect = await readFile(
          join(target, `dist/module-collection-dialect-${engine}.js`),
          "utf8",
        );
        assert.match(dialect, /collectionDialect/u);
        assert.doesNotMatch(dialect, /from ["']@karst\//u);
      }
      // The bundled host child resolves this entry beside itself; the release ships no `.ts`.
      const hostChild = await readFile(join(target, "dist/project-service-host-child.js"), "utf8");
      assert.match(hostChild, /["']\.\/nf-worker-runtime\.js["']/u);
      const linkedRuntime = await readFile(join(target, "dist/nf-worker-runtime.js"), "utf8");
      assert.doesNotMatch(linkedRuntime, /from ["']@karst\//u);
      const { installApplicationInterpreted } = await import(
        pathToFileURL(join(target, "dist/nf-worker-runtime.js")).href
      );
      assert.equal(typeof installApplicationInterpreted, "function");
      assert.ok((await readFile(join(target, "dist/runtime/client-executor.js"))).byteLength > 0);
      assert.ok(
        (await readFile(join(target, "dist/runtime/solid-kernel/solid/src/index.js"))).byteLength >
          0,
      );
      const embeddedWeb = await readFile(
        join(target, "dist/runtime/solid-kernel/web/web.js"),
        "utf8",
      );
      assert.match(embeddedWeb, /from ['"]\.\.\/signals\/src\/core\/instrument\.js['"]/u);
      assert.doesNotMatch(embeddedWeb, /from ['"]solid-js\/instrument['"]/u);
      // The server renderer copy keeps its bare imports for the worker's Solid runtime build.
      const embeddedServer = await readFile(
        join(target, "dist/runtime/solid-kernel/web/server.js"),
        "utf8",
      );
      assert.match(embeddedServer, /Karst fork/u);
      assert.match(embeddedServer, /from ['"]seroval['"]/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);

check("refuses to replace an unrecognized project-service fixture", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-project-service-fixture-test-"));
  const target = join(root, "runtime");
  try {
    await mkdir(target);
    await writeFile(join(target, "owner-data"), "preserve\n");
    await assert.rejects(
      prepareProjectServiceTestFixture(target),
      /refusing to replace unrecognized test fixture/u,
    );
    assert.equal(await readFile(join(target, "owner-data"), "utf8"), "preserve\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
