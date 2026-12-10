import { hashCanonicalId } from "@karst/crypto";
import { libraryLinkWildcardFromBytes, releaseModuleUrl } from "@karst/atlas";
import {
  compileLibraryExtension,
  libraryExtensionCandidates,
  libraryExtensionCandidatesFor,
  type LibraryExtension,
} from "@karst/client-compiler/library-extension";
import {
  compileLibraryPartition,
  libraryLinkModules,
  libraryPartitionLink,
  type LibraryPartition,
} from "@karst/client-compiler/library-partition";
import { memoryFileStore } from "@karst/dependencies/files";
import { parseLockfile } from "@karst/dependencies/lockfile";

import { STATIC_SESSION_CATALOG_VALUES_V1 } from "../../src/session-catalog-values.js";
import type { ProjectSessionAuthorities } from "../../src/session-authorities.js";

const encoder = new TextEncoder();
const libraryText = "export {};\n";
const libraryHash = hashCanonicalId("b3:", encoder.encode(libraryText));
/** The base library these partitions link against. */
export const WILD_BASE_LIBRARY = Object.freeze({
  hash: libraryHash,
  url: releaseModuleUrl(libraryHash),
  bytes: encoder.encode(libraryText),
  map: new Uint8Array(),
});

/** The wildcard-reached addon of `wild`, which imports the explicit root. */
export const WILD_ADDON = "wild/addons/loader.js";
export const WILD_OTHER_ADDON = "wild/addons/other.js";

export type WildAuthorities = Pick<
  ProjectSessionAuthorities,
  "clientEcosystemBuilder" | "clientEcosystemBuilderFor" | "libraryModulesOf" | "catalogValues"
>;

export interface WildLibrary {
  readonly partition: LibraryPartition;
  /** The extension built for a revision importing `imports` (memoized by its wildcard roots). */
  extensionFor(imports: readonly string[]): Promise<LibraryExtension>;
  /** The link a revision importing `roster` loads, and the extension it binds. */
  pageLink(roster: readonly string[]): Promise<
    Readonly<{
      link: ReturnType<typeof libraryPartitionLink>["module"];
      extension: LibraryExtension;
    }>
  >;
  /** Authorities whose builder builds the extension `extensionImports` select, as a session's does. */
  authorities(): WildAuthorities;
}

/**
 * `wild` is shaped as `three` is: an explicit root, and wildcard-reached addons importing it, so an
 * extension that builds an addon moves the root's code into a chunk both entries share.
 */
export async function wildLibrary(): Promise<WildLibrary> {
  const files = memoryFileStore({
    "/project/node_modules/wild/package.json": JSON.stringify({
      name: "wild",
      version: "1.0.0",
      type: "module",
      exports: { ".": "./index.js", "./addons/*": "./addons/*" },
    }),
    "/project/node_modules/wild/index.js": 'export const marker = { instance: "wild" };',
    "/project/node_modules/wild/addons/loader.js":
      'import { marker } from "wild"; export const load = () => marker;',
    "/project/node_modules/wild/addons/other.js":
      'import { marker } from "wild"; export const other = () => marker;',
  });
  const lockfile = parseLockfile({
    "package-lock.json": encoder.encode(
      JSON.stringify({
        name: "app",
        version: "0.0.0",
        lockfileVersion: 3,
        packages: {
          "": { name: "app", version: "0.0.0", dependencies: { wild: "1.0.0" } },
          "node_modules/wild": { version: "1.0.0", integrity: "sha512-wild" },
        },
      }),
    ),
  });
  const source = { files, root: "/project" };
  const partition = await compileLibraryPartition({
    source,
    packages: [],
    library: WILD_BASE_LIBRARY,
    compiler: "wild",
  });
  const candidates = await libraryExtensionCandidates(source, ["wild"]);
  const built = new Map<string, Promise<LibraryExtension>>();
  const extensionFor = (imports: readonly string[]) => {
    const selected = libraryExtensionCandidatesFor(candidates, imports);
    const key = JSON.stringify(selected.wildcard);
    let extension = built.get(key);
    if (extension === undefined) {
      extension = compileLibraryExtension({
        partition,
        source,
        lockfile,
        candidates: selected,
        libraryExports: [],
      });
      built.set(key, extension);
    }
    return extension;
  };
  return Object.freeze({
    partition,
    extensionFor,
    async pageLink(roster: readonly string[]) {
      const extension = await extensionFor(roster);
      return Object.freeze({
        link: libraryPartitionLink(partition, roster, extension).module,
        extension,
      });
    },
    authorities(): WildAuthorities {
      const builder = Object.assign(
        async (options: { specifiers: readonly string[]; extensionImports?: readonly string[] }) =>
          libraryPartitionLink(
            partition,
            options.specifiers,
            await extensionFor(options.extensionImports ?? options.specifiers),
          ).module,
        { library: WILD_BASE_LIBRARY },
      );
      return {
        clientEcosystemBuilder: builder,
        clientEcosystemBuilderFor: () => builder,
        libraryModulesOf: async (link) =>
          libraryLinkModules(
            partition,
            link,
            await extensionFor(libraryLinkWildcardFromBytes(link.bytes)),
          ),
        catalogValues: STATIC_SESSION_CATALOG_VALUES_V1,
      };
    },
  });
}
