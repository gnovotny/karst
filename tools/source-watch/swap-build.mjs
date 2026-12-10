#!/usr/bin/env node
/**
 * One swap build, in a fresh process so the build scripts
 * and generated values it reads are the checkout's current ones. Reads one JSON request on stdin:
 *
 *   { overlayRoot, runtimeRoot, snapshot: { [path]: sha256 | null }, declarations: boolean, declarationState, values: boolean }
 *
 * and prints one JSON result as its last stdout line:
 *
 *   { ok: true, inputsChanged, declarationsChanged, catalogValues? }
 *   { ok: false, phase: "export" | "declarations", path?, message }
 *
 * `snapshot` gives the build's checkout inputs with their hashes, as the supervisor took them before
 * the generators that read them ran (null: absent); `inputsChanged` lists those whose bytes differ
 * once the build ends, so the caller discards the overlay instead of keeping a mixed build.
 * The declaration check compares the `karst/catalog` declarations with the runtime's. The
 * UI stylesheet is not copied here: its generator may run beside this build, and the supervisor
 * copies it into the overlay once both are done.
 */
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { SESSION_VALUE_MODULES } from "./classify.mjs";

const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), "../..");

const slash = (path) => path.split(sep).join("/");

async function hash(path) {
  try {
    return createHash("sha256")
      .update(await readFile(join(CHECKOUT, path)))
      .digest("hex");
  } catch {
    return null;
  }
}

async function readRequest() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** A build failure's first named source file, checkout-relative. */
function failurePath(error) {
  const file = error?.errors?.[0]?.location?.file;
  return typeof file === "string" ? slash(file) : undefined;
}

class PhaseError extends Error {
  constructor(phase, error) {
    super(error instanceof Error ? error.message : String(error), { cause: error });
    this.phase = phase;
    this.path = failurePath(error);
  }
}

async function phase(name, work) {
  try {
    return await work();
  } catch (error) {
    throw new PhaseError(name, error);
  }
}

async function declarationFiles(root) {
  const files = new Map();
  const visit = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && entry.name.endsWith(".d.ts"))
        files.set(slash(relative(root, path)), await readFile(path, "utf8"));
    }
  };
  await visit(join(root, "dist/catalog"));
  return files;
}

async function build(request) {
  const assemble = await import(
    pathToFileURL(join(CHECKOUT, "packages/karst/scripts/assemble-release.mjs")).href
  );
  const { openSourceBuildCache } = await import(
    pathToFileURL(join(CHECKOUT, "packages/karst/scripts/prepare-source-runtime.mjs")).href
  );
  const census = JSON.parse(
    await readFile(join(CHECKOUT, "packages/karst/release-input-census.json"), "utf8"),
  );
  const row = (specifier) => census.projectExports.find((entry) => entry.specifier === specifier);
  const catalog = row("karst/catalog");
  // The service reads these directories whole from the overlay (`overlaidLibraryFileStore`), so
  // every export in them is built: one left out would be missing, not stale. Their `server.js`
  // builds are left out: browser readers never resolve them, and an SSR change restarts.
  const directories = [row("karst/helm"), catalog].map((entry) => `${dirname(entry.output)}/`);
  const swapped = census.projectExports.filter((entry) =>
    directories.some((directory) => entry.output.startsWith(directory)),
  );
  const catalogEntry = await assemble.projectExportEntry("karst/catalog");
  const result = { ok: true, inputsChanged: [], declarationsChanged: [] };

  await phase("export", async () => {
    const cache = await openSourceBuildCache(request.overlayRoot);
    for (const entry of swapped) {
      const outfile = join(request.overlayRoot, entry.output);
      if (entry === catalog) {
        await assemble.buildCatalogProjectExport(census, entry, catalogEntry, outfile, cache);
      } else {
        await cache.esbuild(
          assemble.exportUnit(entry.specifier),
          assemble.projectExportBuildOptions(
            census,
            entry,
            await assemble.projectExportEntry(entry.specifier),
            outfile,
          ),
        );
      }
    }
    await copyFile(
      join(CHECKOUT, assemble.CATALOG_THEME.source),
      join(request.overlayRoot, assemble.CATALOG_THEME.output),
    );
    await assemble.copyCatalogThemes(request.overlayRoot);
  });

  if (request.declarations) {
    await phase("declarations", async () => {
      await mkdir(request.declarationState, { recursive: true });
      const { declarations } = await assemble.emitDeclarationTexts(
        [catalogEntry],
        request.declarationState,
      );
      const graph = assemble.catalogDeclarationGraph({
        entry: catalogEntry,
        row: catalog,
        declarations,
        options: assemble.declarationCompilerOptions(),
      });
      const installed = await declarationFiles(join(request.runtimeRoot, "package"));
      // The other exports in `dist/catalog` (`karst/catalog/logic`) restart on a source change, so
      // no swap changes their declarations.
      for (const entry of swapped) if (entry !== catalog) installed.delete(entry.declarations);
      for (const [output, text] of graph.files) {
        const path = slash(output);
        if (installed.get(path) !== text) result.declarationsChanged.push(path);
        installed.delete(path);
      }
      result.declarationsChanged.push(...installed.keys());
      result.declarationsChanged.sort();
    });
  }

  if (request.values) {
    const { tsImport } = await import("tsx/esm/api");
    const load = (path) => tsImport(pathToFileURL(join(CHECKOUT, path)).href, import.meta.url);
    const [contract, classes] = await Promise.all([
      load(SESSION_VALUE_MODULES.styleContract),
      load(SESSION_VALUE_MODULES.componentClasses),
    ]);
    result.catalogValues = {
      styleContract: contract.GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT,
      componentClasses: classes.CATALOG_COMPONENT_CLASSES,
      componentRoots: classes.CATALOG_COMPONENT_ROOTS,
      componentsRenderingChildrenOnce: classes.CATALOG_COMPONENTS_RENDERING_CHILDREN_ONCE,
    };
  }
  return result;
}

const request = await readRequest();
const before = new Map(Object.entries(request.snapshot));
let result;
try {
  result = await build(request);
  for (const [path, bytes] of before)
    if ((await hash(path)) !== bytes) result.inputsChanged.push(path);
} catch (error) {
  result =
    error instanceof PhaseError
      ? {
          ok: false,
          phase: error.phase,
          ...(error.path === undefined ? {} : { path: error.path }),
          message: error.message,
        }
      : {
          ok: false,
          phase: "export",
          message: error instanceof Error ? (error.stack ?? error.message) : String(error),
        };
}
process.stdout.write(`\n${JSON.stringify(result)}\n`);
