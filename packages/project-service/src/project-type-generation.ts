import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModulesSync, type ProjectSourceFile } from "@karst/nf-transform/project";
import {
  createFsCandidateTypingsPublisher,
  generateProjectCollectionTypings,
} from "@karst/authoring/project-collection-typings";
import { createProjectCatalogServing } from "./catalog-serving.js";
import { autoRepairForConfiguration, nativeFilesystemForConfiguration } from "./definition.js";
import { historySourcedProjectFolderRequired } from "./diagnostics.js";
import { nodeProjectRootFileSystem } from "./node-adapters.js";
import { acceptKarstConfiguration, locateProjectRoot } from "./project-root.js";
import { readTreeCatalogRecordsV1 } from "./tree-catalog-records.js";

async function sourceFiles(root: string, relative = "src"): Promise<ProjectSourceFile[]> {
  const result: ProjectSourceFile[] = [];
  for (const entry of (await readdir(join(root, relative), { withFileTypes: true })).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )) {
    const path = `${relative}/${entry.name}`;
    if (entry.isDirectory()) result.push(...(await sourceFiles(root, path)));
    else if (
      entry.isFile() &&
      /\.[cm]?[jt]sx?$/.test(entry.name) &&
      !/\.d\.[cm]?ts$/.test(entry.name)
    ) {
      result.push({ path, source: await readFile(join(root, path), "utf8") });
    }
  }
  return result;
}

/** One-shot, source-only generation. It never opens a service or durable project store. */
export async function generateProjectTypes(cwd: string): Promise<string> {
  const located = await locateProjectRoot(cwd, nodeProjectRootFileSystem);
  const project = await acceptKarstConfiguration(located, nodeProjectRootFileSystem);
  if (!nativeFilesystemForConfiguration(project.configuration)) {
    throw historySourcedProjectFolderRequired(
      "folder-required",
      "karst types reads the project's src/ folder",
    );
  }
  const serving = createProjectCatalogServing();
  const source = await sourceFiles(project.root);
  const records = await readTreeCatalogRecordsV1(project.root);
  const normalized = normalizeProjectModulesSync(source, {
    catalogRecords: (digest) => records.get(digest),
    // Generation grants no execution authority. Installed TypeScript resolves
    // package imports after these canonical collection facts have been emitted.
    admitsVehicleSpecifier: () => true,
    admitsServerTierSpecifier: () => true,
    nodeBuiltinImports: "admitted",
    authorImportableMembership: new Map([
      [
        "karst/catalog",
        new Set([...serving.catalogSurface.componentNames, ...serving.catalogSurface.utilityNames]),
      ],
    ]),
    // Match the project's effective auto-repair setting. Without this,
    // a project with auto-repair on would have its own `pnpm types` refuse
    // source that ordinary preparation would repair.
    autoRepair: autoRepairForConfiguration(project.configuration),
  });
  const generated = generateProjectCollectionTypings(normalized, serving.servingProjection);
  const current = await sourceFiles(project.root);
  if (JSON.stringify(current) !== JSON.stringify(source)) {
    throw new Error("Project source changed during type generation; run the types script again");
  }
  const bytes = new TextEncoder().encode(generated.declarations);
  const outputPath = join(project.root, "karst-env.d.ts");
  const publisher = createFsCandidateTypingsPublisher({ outputPath });
  const result = await publisher.publish(
    {
      typings: { publicNamespaceFingerprint: hashCanonicalId("b3:", bytes), bytes },
      freshness: "fresh",
    },
    { signal: new AbortController().signal, isCurrent: () => true },
  );
  if (result.kind === "obsolete") throw new Error("Type generation was superseded");
  return outputPath;
}
