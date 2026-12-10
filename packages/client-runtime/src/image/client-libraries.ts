import { hashCanonicalId } from "@karst/crypto";
import {
  ecosystemLibraryIdsFromBytes,
  ecosystemLibraryNamespacesFromNamespace,
  libraryBindingFromBytes,
  libraryLinkRootUrls,
  libraryLinkPreloadsFromBytes,
  type ClientModuleBroker,
  type DocumentLibraryTrackerV1,
  type ProgramClientLibrariesV1,
} from "@karst/atlas";

export interface ClientLibraryLoaderPorts {
  readonly moduleBroker: ClientModuleBroker;
  readonly libraryTracker: DocumentLibraryTrackerV1;
  readonly base: string;
}

let ports: ClientLibraryLoaderPorts | undefined;
const verified = new Map<string, Promise<Uint8Array>>();

/** The stable shell installs the same document record before any project or library root runs. */
export function configureClientLibraries(next: ClientLibraryLoaderPorts): void {
  ports = next;
}

async function readModule(ref: Readonly<{ url: string; hash: string }>): Promise<Uint8Array> {
  let read = verified.get(ref.hash);
  if (read === undefined) {
    read = (async () => {
      const response = await fetch(ref.url);
      if (!response.ok)
        throw new Error(`library module ${ref.url} failed with HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (hashCanonicalId("b3:", bytes) !== ref.hash)
        throw new TypeError(`library module digest differs: ${ref.url}`);
      return bytes;
    })().catch((error) => {
      verified.delete(ref.hash);
      throw error;
    });
    verified.set(ref.hash, read);
  }
  return read;
}

/** Load a qualified program closure without changing the application's library roster or reloading. */
export async function prepareProgramLibraries(libraries: ProgramClientLibrariesV1): Promise<
  ReadonlyMap<
    string,
    Readonly<{
      installedLibraryId: string;
      namespace: Readonly<Record<string, unknown>>;
    }>
  >
> {
  const loader = ports;
  if (loader === undefined) throw new TypeError("Program client library loader is unavailable");
  // Claim first: failed preparation and disposed mounts cannot unload evaluated ES modules.
  loader.libraryTracker.claim({ base: loader.base, ...libraries.binding });
  const linkBytes = await readModule(libraries.link);
  const modules = new Map(libraries.modules.map((ref) => [ref.url, ref.hash]));
  const preload = libraryLinkPreloadsFromBytes(linkBytes);
  if (preload.some((ref) => modules.get(ref.url) !== ref.hash))
    throw new TypeError("Program static library closure is outside its qualification");
  await Promise.all(preload.map(readModule));
  const binding = libraryBindingFromBytes(linkBytes);
  const ids = ecosystemLibraryIdsFromBytes(linkBytes);
  const roots = libraryLinkRootUrls(linkBytes);
  if (
    binding?.partition !== libraries.binding.partition ||
    binding?.extension !== libraries.binding.extension ||
    libraries.roots.some(
      (root) =>
        roots?.get(root.specifier) !== root.url || ids[root.specifier] !== root.installedLibraryId,
    )
  ) {
    throw new TypeError("Program library link differs from its qualified closure");
  }
  const link = await loader.moduleBroker.importServed(
    { ...libraries.link, kind: "library" },
    { imageId: libraries.link.hash },
  );
  if (link === null || typeof link !== "object")
    throw new TypeError("Program library link has no namespace");
  const namespaces = ecosystemLibraryNamespacesFromNamespace(
    link as Readonly<Record<string, unknown>>,
  );
  return new Map(
    libraries.roots.map((root) => {
      const namespace = namespaces.get(root.installedLibraryId);
      if (namespace === undefined)
        throw new TypeError(`Program library root is unavailable: ${root.specifier}`);
      return [
        root.specifier,
        Object.freeze({ installedLibraryId: root.installedLibraryId, namespace }),
      ];
    }),
  );
}
