/** Exact installed-library closure carried by a program client activation. */
import { isCanonicalId } from "@karst/crypto";
import { isClientModuleUrlOf } from "./client-module-url";
import { libraryBindingV1, type LibraryBindingV1 } from "./ecosystem-library-identities";

export interface ProgramClientLibraryModuleV1 {
  readonly url: string;
  readonly hash: string;
}
export interface ProgramClientLibrariesV1 {
  readonly binding: LibraryBindingV1;
  readonly link: ProgramClientLibraryModuleV1;
  /** Complete static and lazy closure, including the registration link. */
  readonly modules: readonly ProgramClientLibraryModuleV1[];
  readonly roots: readonly (ProgramClientLibraryModuleV1 & {
    readonly specifier: string;
    readonly installedLibraryId: string;
  })[];
}

export function ownProgramClientLibrariesV1(value: unknown): ProgramClientLibrariesV1 {
  const record = (input: unknown, keys: readonly string[]): Record<string, unknown> => {
    if (
      input === null ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).sort().join("\0") !== [...keys].sort().join("\0")
    ) {
      throw new TypeError("Program client libraries must have exactly their declared fields");
    }
    return input as Record<string, unknown>;
  };
  const module = (input: unknown): ProgramClientLibraryModuleV1 => {
    const row = record(input, ["url", "hash"]);
    if (
      typeof row.hash !== "string" ||
      !isCanonicalId("b3:", row.hash) ||
      typeof row.url !== "string" ||
      !isClientModuleUrlOf(row.url, row.hash)
    ) {
      throw new TypeError("Program client library module has an invalid identity");
    }
    return Object.freeze({ url: row.url as string, hash: row.hash });
  };
  const row = record(value, ["binding", "link", "modules", "roots"]);
  if (!Array.isArray(row.modules) || !Array.isArray(row.roots))
    throw new TypeError("Program client library tables must be arrays");
  const modules = Object.freeze(row.modules.map(module));
  if (modules.some((entry, index) => index > 0 && modules[index - 1]!.url >= entry.url)) {
    throw new TypeError("Program client library modules must be sorted and unique");
  }
  const byUrl = new Map(modules.map((entry) => [entry.url, entry.hash]));
  const link = module(row.link);
  const roots = Object.freeze(
    row.roots.map((input) => {
      const root = record(input, ["url", "hash", "specifier", "installedLibraryId"]);
      if (
        typeof root.specifier !== "string" ||
        root.specifier.length === 0 ||
        !isCanonicalId("b3:", root.installedLibraryId)
      ) {
        throw new TypeError("Program client library root has an invalid binding");
      }
      return Object.freeze({
        ...module({ url: root.url, hash: root.hash }),
        specifier: root.specifier,
        installedLibraryId: root.installedLibraryId as string,
      });
    }),
  );
  if (
    roots.length === 0 ||
    roots.some((root, index) => index > 0 && roots[index - 1]!.specifier >= root.specifier) ||
    [link, ...roots].some((entry) => byUrl.get(entry.url) !== entry.hash)
  ) {
    throw new TypeError("Program client library roots must be unique members of their closure");
  }
  return Object.freeze({ binding: libraryBindingV1(row.binding), link, modules, roots });
}
