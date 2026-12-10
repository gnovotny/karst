import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, test } from "vitest";

import census from "../release-input-census.json" with { type: "json" };
import {
  assertProjectExportSelfReferences,
  assertProjectExportServerVariant,
  assertRuntimeExportRoster,
  buildCatalogProjectExport,
  createDistManifest,
  inventoryDirectory,
  projectExportBuildOptions,
  projectExportEntry,
  projectExportServerBuildOptions,
  REPO_ROOT,
} from "../scripts/assemble-release.mjs";

const requireFromPackage = createRequire(new URL("../package.json", import.meta.url));
const { build } = requireFromPackage("esbuild");
const ts = requireFromPackage("@typescript/typescript6");
const catalog = census.projectExports.find(({ specifier }) => specifier === "karst/catalog");
const helm = census.projectExports.find(({ specifier }) => specifier === "karst/helm");
const helmPanel = census.projectExports.find(({ specifier }) => specifier === "karst/helm/panel");
let root;
let catalogBuild;
let serverBuild;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "karst-catalog-release-modules-"));
  catalogBuild = await buildCatalogProjectExport(
    census,
    catalog,
    await projectExportEntry(catalog.specifier),
    join(root, catalog.output),
  );
  serverBuild = await buildCatalogProjectExport(
    census,
    catalog,
    resolve(REPO_ROOT, catalog.server.path),
    join(root, catalog.server.output),
    undefined,
    "node",
    true,
  );
  await writeFile(
    join(root, "package.json"),
    JSON.stringify(
      createDistManifest(
        census,
        "0123456789abcdef0123456789abcdef01234567",
        (await inventoryDirectory(root)).map(({ path }) => path),
        [...catalogBuild.catalogEffectfulFiles, ...serverBuild.catalogEffectfulFiles],
      ),
    ),
  );
  // Each catalog export build takes about 3 s alone and passed 10 s in loaded full lanes; the
  // hook gets twice the lane's 60 s test budget.
}, 120_000);

afterAll(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

async function consumer(names, platform = "browser", barrel = catalog.output) {
  return build({
    absWorkingDir: REPO_ROOT,
    stdin: {
      contents: `export { ${names.join(", ")} } from ${JSON.stringify(join(root, barrel))};`,
      resolveDir: REPO_ROOT,
      loader: "js",
    },
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform,
    external: census.exactInstalledDependencies.map(({ name }) => name),
    logLevel: "silent",
  });
}

function retainedSources(result, from = catalogBuild) {
  const included = new Set(
    Object.values(result.metafile.outputs).flatMap((output) =>
      Object.entries(output.inputs)
        .filter(([, input]) => input.bytesInOutput > 0)
        .map(([path]) => resolve(REPO_ROOT, path)),
    ),
  );
  return Object.entries(from.metafile.outputs)
    .filter(([path]) => included.has(resolve(REPO_ROOT, path)))
    .flatMap(([, output]) =>
      Object.entries(output.inputs)
        .filter(([, input]) => input.bytesInOutput > 0)
        .map(([path]) => path),
    );
}

test("emits the exact catalog surface through a barrel containing only re-exports", async () => {
  const text = await readFile(join(root, catalog.output), "utf8");
  const barrel = ts.createSourceFile(
    "catalog.js",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  assert.equal(barrel.parseDiagnostics.length, 0);
  assert.ok(barrel.statements.length > 0);
  assert.ok(
    barrel.statements.every(
      (statement) => ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined,
    ),
  );
  const entry = Object.entries(catalogBuild.metafile.outputs).find(
    ([path]) => resolve(REPO_ROOT, path) === join(root, catalog.output),
  )[1];
  assertRuntimeExportRoster(catalog.specifier, catalog.runtimeExports, entry.exports);
  assert.deepEqual(assertProjectExportSelfReferences(census, catalog, catalogBuild.metafile), []);
  const boundary = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  assert.ok(boundary.sideEffects.includes("./dist/catalog/theme.css"));
  assert.equal(boundary.sideEffects.includes("./dist/catalog/index.js"), false);
  assert.equal(boundary.sideEffects.includes("./dist/catalog/server.js"), false);
  // Each variant's dependency-only chunks keep their side effects.
  for (const prefix of ["./dist/catalog/chunks/", "./dist/catalog/server/chunks/"])
    assert.ok(
      boundary.sideEffects.some((path) => path.startsWith(prefix)),
      prefix,
    );
  // The server variant's barrel re-exports its exact roster from its own modules.
  const server = await readFile(join(root, catalog.server.output), "utf8");
  assert.match(server, /^export \{ Button \} from "\.\/server\//mu);
  assert.ok(server.split("\n").every((line) => line === "" || line.startsWith("export ")));
  assertProjectExportServerVariant(catalog, serverBuild.metafile);
});

test("a server render of Button keeps no Shiki, chart.js or hash-wasm", async () => {
  const button = await consumer(["Button"], "node", catalog.server.output);
  const sources = retainedSources(button, serverBuild);
  assert.ok(sources.some((path) => path.endsWith("/ui/button.tsx")));
  assert.deepEqual(
    sources.filter((path) => /shiki|chart\.js|hash-wasm/u.test(path)),
    [],
  );
  // The single-file server variant left about 5.4 MB here.
  assert.ok(button.outputFiles[0].contents.byteLength < 200_000);

  // A chart's server render still reaches chart.js, through its lazily loaded implementation.
  const chart = await consumer(["BarChart"], "node", catalog.server.output);
  assert.ok(
    retainedSources(chart, serverBuild).some((path) => path.endsWith("/ui/charts-impl.tsx")),
  );
});

/** A split consumer: the entry's static closure, and the outputs reached only through `import()`. */
async function splitConsumer(names) {
  const outdir = join(root, "consumer");
  const result = await build({
    absWorkingDir: REPO_ROOT,
    stdin: {
      contents: `export { ${names.join(", ")} } from ${JSON.stringify(join(root, catalog.output))};`,
      resolveDir: REPO_ROOT,
      loader: "js",
      sourcefile: "consumer.js",
    },
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "browser",
    splitting: true,
    outdir,
    external: census.exactInstalledDependencies.map(({ name }) => name),
    logLevel: "silent",
  });
  const text = new Map(result.outputFiles.map((file) => [resolve(file.path), file.text]));
  const outputs = Object.entries(result.metafile.outputs);
  const closure = (start, kinds) => {
    const reached = new Set(),
      pending = [start];
    while (pending.length > 0) {
      const path = pending.pop();
      if (reached.has(path)) continue;
      reached.add(path);
      pending.push(
        ...result.metafile.outputs[path].imports
          .filter((row) => !row.external && kinds.includes(row.kind))
          .map((row) => row.path),
      );
    }
    return reached;
  };
  const [entry] = outputs.find(([, output]) => output.entryPoint !== undefined);
  const staticPaths = closure(entry, ["import-statement"]);
  const lazyPaths = [...closure(entry, ["import-statement", "dynamic-import"])].filter(
    (path) => !staticPaths.has(path),
  );
  const joined = (paths) => [...paths].map((path) => text.get(resolve(REPO_ROOT, path))).join("\n");
  return { static: joined(staticPaths), lazy: joined(lazyPaths) };
}

test("Button reaches no chart or date-picker implementation; selecting either retains its behavior", async () => {
  const button = await consumer(["Button"]);
  const buttonSources = retainedSources(button);
  assert.ok(buttonSources.some((path) => path.endsWith("/ui/button.tsx")));
  assert.ok(buttonSources.every((path) => !/charts|date-picker/u.test(path)));
  assert.doesNotMatch(
    button.outputFiles[0].text,
    /chart\.js|@kobalte\/core\/(?:calendar|date-field|date-picker)/u,
  );

  const date = await consumer(["DatePicker"]);
  assert.ok(retainedSources(date).some((path) => path.endsWith("/ui/date-picker-impl.tsx")));
  assert.ok(retainedSources(date).every((path) => !/\/ui\/charts/u.test(path)));
  assert.match(date.outputFiles[0].text, /is not a YYYY-MM-DD calendar day/u);

  const chart = await consumer(["BarChart"]);
  assert.ok(retainedSources(chart).some((path) => path.endsWith("/ui/charts-impl.tsx")));
  assert.match(chart.outputFiles[0].text, /Chart\.register\(\.\.\.components\)/u);
  assert.match(chart.outputFiles[0].text, /BarController/u);
  assert.match(chart.outputFiles[0].text, /Chart\.register\(Filler, Legend, Tooltip\)/u);
});

test("chart, date-picker, Markdown and highlighter implementations load on first use, not with their exports", async () => {
  for (const [names, implementation] of [
    [["BarChart"], /chart\.js|BarController/u],
    [["Markdown"], /DOMPurify|morphdom/u],
    [["CodeBlock"], /createHighlighterCore/u],
    [["DatePicker"], /@kobalte\/core\/(?:calendar|date-field|date-picker)/u],
    [["FormDatePicker", "FormTextField"], /@kobalte\/core\/(?:calendar|date-field|date-picker)/u],
  ]) {
    const split = await splitConsumer(names);
    assert.doesNotMatch(
      split.static,
      implementation,
      `${names.join(", ")} statically reaches its implementation`,
    );
    assert.match(
      split.lazy,
      implementation,
      `${names.join(", ")} has no lazily loaded implementation`,
    );
  }
});

test("Helm keeps its external catalog and chat identities and both server variants still build", async () => {
  for (const [row, references] of [
    [helm, ["karst/helm/panel"]],
    [helmPanel, ["karst/catalog", "karst/chat"]],
  ]) {
    const browser = await build({
      ...projectExportBuildOptions(
        census,
        row,
        await projectExportEntry(row.specifier),
        join(root, row.output),
      ),
      write: false,
    });
    assert.deepEqual(assertProjectExportSelfReferences(census, row, browser.metafile), references);
  }
  for (const row of [catalog, helm]) {
    await mkdir(join(root, "dist", row.specifier.slice("karst/".length)), { recursive: true });
    const server = await build({
      ...projectExportServerBuildOptions(census, row, join(root, row.server.output)),
      write: false,
    });
    assertProjectExportServerVariant(row, server.metafile);
    assert.doesNotMatch(server.outputFiles[0].text, /React\.createElement/u);
  }
}, 30_000);
