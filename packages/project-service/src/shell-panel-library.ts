import { clientModuleUrl } from "@karst/atlas";
import { hashCanonicalId } from "@karst/crypto";
import type { EmittedModule } from "@karst/client-compiler/source-only";
import { verifiedEmittedModuleBytesV1 } from "@karst/client-compiler/session-compile";
import {
  libraryPartitionClosure,
  libraryPartitionLazyClosure,
  type LibraryPartition,
} from "@karst/client-compiler/library-partition";
import type { ProjectShellPanelLibraryV1 } from "@karst/browser-shell/project-shell-assets";

const encoder = new TextEncoder();

/** A module the project builds, under `/m/` as link and registration modules are. */
function generatedModule(text: string): Readonly<{ url: string; bytes: Uint8Array }> {
  const bytes = encoder.encode(text);
  return Object.freeze({ url: clientModuleUrl(hashCanonicalId("b3:", bytes)), bytes });
}

/**
 * The browser shell's Helm modules: the partition's `karst/helm/panel` root and its static
 * closure, with the base runtime. An application of the same partition imports the same URLs, so
 * the shell and the application share one Solid, catalog and Helm instance.
 *
 * Helm renders lazy implementations (the catalog's `Markdown` in a chat transcript) and loads with
 * or without an application, so it cannot wait for an application link to register the lazy
 * table: the shell's entry imports its own registration of the root's lazy table first, then
 * re-exports the root. It installs no Router. The lazy modules are served too, for a document
 * without an application. One shell identity has one partition, and a document whose shell is
 * replaced reloads, so an application link the document loads registers the same URL for each
 * key.
 */
export function shellPanelLibraryV1(
  partition: LibraryPartition,
  base: EmittedModule,
): ProjectShellPanelLibraryV1 {
  if (partition.library.url !== base.url) {
    throw new TypeError(
      "the library partition links a different base runtime than the shell serves",
    );
  }
  const root = partition.roots.find((row) => row.specifier === "karst/helm/panel")?.url;
  if (root === undefined) throw new TypeError("the library partition has no karst/helm/panel root");
  const closure = libraryPartitionClosure(partition, [root]);
  const { lazy, reached } = libraryPartitionLazyClosure(partition, closure);
  const table = [...lazy].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const registration = generatedModule(
    `import { register } from ${JSON.stringify(partition.resolver.url)};\n` +
      `register(${JSON.stringify(table)});\n`,
  );
  // Imports evaluate in order: the table is registered before the root's initializers run.
  const entry = generatedModule(
    `import ${JSON.stringify(registration.url)};\nexport * from ${JSON.stringify(root)};\n`,
  );
  const bytes = new Map<string, Uint8Array>([
    // The frozen base library's private bytes are shared: the shell only reads them.
    [base.url, verifiedEmittedModuleBytesV1(base) ?? base.bytes],
    [partition.resolver.url, partition.resolver.bytes],
    [registration.url, registration.bytes],
    [entry.url, entry.bytes],
  ]);
  for (const url of closure) bytes.set(url, partition.modules.get(url)!.bytes);
  const preloads = Object.freeze([...bytes.keys()]);
  // Served, not preloaded: Router, which partition modules import by URL as an external, and the
  // lazy modules with their static closures.
  if (partition.router !== undefined) bytes.set(partition.router.url, partition.router.bytes);
  for (const url of reached) if (!bytes.has(url)) bytes.set(url, partition.modules.get(url)!.bytes);
  return Object.freeze({ entry: entry.url, base: base.url, preloads, modules: bytes });
}
