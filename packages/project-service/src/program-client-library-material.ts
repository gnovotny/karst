/** Retained library bytes belong to the program revision, independently of app imports. */
import { hashCanonicalId } from "@karst/crypto";
import {
  ecosystemLibraryIdsFromBytes,
  libraryBindingFromBytes,
  libraryLinkLimitsFromBytes,
  libraryLinkRootUrls,
  ownProgramClientLibrariesV1,
  type ProgramClientLibrariesV1,
} from "@karst/atlas";
import { programCatalogStyleCandidatesV1 } from "@karst/style-engine/program-style-compiler";
import type { ProjectSessionAuthorities } from "./session-authorities.js";
import { canonicalJson, exactOwnRecord } from "./atomic-store.js";

export interface ProgramClientLibraryMaterialV1 {
  readonly refs: ProgramClientLibrariesV1;
  /** UTF-8 JavaScript, once per closure module; maps are optional debug material. */
  readonly sources: readonly string[];
  readonly catalogCandidates: readonly string[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const owned = new WeakSet<object>();
export function ownProgramClientLibraryMaterialV1(value: unknown): ProgramClientLibraryMaterialV1 {
  if (typeof value === "object" && value !== null && owned.has(value))
    return value as ProgramClientLibraryMaterialV1;
  const row = exactOwnRecord(
    value,
    ["refs", "sources", "catalogCandidates"],
    [],
    "Program library material",
  );
  const refs = ownProgramClientLibrariesV1(row.refs);
  if (
    !Array.isArray(row.sources) ||
    row.sources.length !== refs.modules.length ||
    row.sources.some(
      (source, index) =>
        typeof source !== "string" ||
        hashCanonicalId("b3:", encoder.encode(source)) !== refs.modules[index]!.hash,
    )
  ) {
    throw new TypeError("Program library bytes differ from their retained identities");
  }
  if (
    !Array.isArray(row.catalogCandidates) ||
    row.catalogCandidates.some(
      (candidate, index, all) =>
        typeof candidate !== "string" ||
        candidate.length === 0 ||
        (index > 0 && all[index - 1] >= candidate),
    )
  ) {
    throw new TypeError("Program library catalog classes must be sorted and unique");
  }
  const link = encoder.encode(
    row.sources[refs.modules.findIndex((module) => module.url === refs.link.url)]!,
  );
  if (canonicalJson(libraryBindingFromBytes(link)) !== canonicalJson(refs.binding))
    throw new TypeError("Program library link names another partition");
  const ids = ecosystemLibraryIdsFromBytes(link);
  const urls = libraryLinkRootUrls(link);
  if (
    Object.keys(ids).length !== refs.roots.length ||
    refs.roots.some(
      (root) =>
        ids[root.specifier] !== root.installedLibraryId || urls?.get(root.specifier) !== root.url,
    )
  ) {
    throw new TypeError("Program library roots differ from their retained link");
  }
  const result = Object.freeze({
    refs,
    sources: Object.freeze([...row.sources] as string[]),
    catalogCandidates: Object.freeze([...row.catalogCandidates] as string[]),
  });
  owned.add(result);
  return result;
}

/**
 * The refs a page loads `link` by (`prepareProgramLibraries`): its binding, every module of it and
 * `closure` by URL, and each linked root. `modules` are those modules, sorted as the refs are.
 */
export function clientLibrariesOfLinkV1<M extends { url: string; hash: string; bytes: Uint8Array }>(
  link: M,
  closure: readonly M[],
): Readonly<{ refs: ProgramClientLibrariesV1; modules: readonly M[] }> {
  const modules = [link, ...closure].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  const byUrl = new Map(modules.map((module) => [module.url, module]));
  const ids = ecosystemLibraryIdsFromBytes(link.bytes);
  const roots = libraryLinkRootUrls(link.bytes);
  if (roots === undefined) throw new TypeError("a library link names no binding");
  const ref = (module: { url: string; hash: string }) => ({ url: module.url, hash: module.hash });
  return Object.freeze({
    refs: ownProgramClientLibrariesV1({
      binding: libraryBindingFromBytes(link.bytes),
      link: ref(link),
      modules: modules.map(ref),
      roots: [...roots].map(([specifier, url]) => ({
        ...ref(byUrl.get(url)!),
        specifier,
        installedLibraryId: ids[specifier]!,
      })),
    }),
    modules: Object.freeze(modules),
  });
}

/**
 * A program's admitted closure linked against the extension a client image binds: the image's
 * client import roster selects its wildcard-reached roots (BUGS #1501).
 */
export interface ProgramClientLibraryRelinkV1 {
  readonly extensionImports: readonly string[];
  readonly admitted: ProgramClientLibraryMaterialV1;
}

/**
 * The client library closure of `specifiers`. Admission links them against the extension of
 * explicit roots, which every extension of the dependency state holds with the same binding
 * identities. With `relink`, they link against the extension `extensionImports` select, so a page
 * that loaded it keeps one instance of each module; the same link keeps `admitted`.
 */
export async function programClientLibrariesForV1(
  authorities: Pick<
    ProjectSessionAuthorities,
    "clientEcosystemBuilder" | "clientEcosystemBuilderFor" | "libraryModulesOf" | "catalogValues"
  >,
  specifiers: readonly string[],
  relink?: ProgramClientLibraryRelinkV1,
): Promise<ProgramClientLibraryMaterialV1> {
  const builder = authorities.clientEcosystemBuilder ?? authorities.clientEcosystemBuilderFor();
  const library = builder.library;
  if (library === undefined)
    throw new TypeError("Program library admission requires the exact base library");
  const link = await builder({
    specifiers,
    libraryHash: library.hash,
    libraryUrl: library.url,
    dev: false,
    ...(relink === undefined ? {} : { extensionImports: relink.extensionImports }),
  });
  // A link's bytes name its whole closure: the admitted material is that closure.
  if (link.hash === relink?.admitted.refs.link.hash) return relink.admitted;
  const derived = materialsOf(authorities);
  let material = derived.get(link.hash);
  if (material !== undefined) {
    derived.delete(link.hash);
    derived.set(link.hash, material);
    return material;
  }
  material = (async () => {
    // The builder and libraryModulesOf already admitted these exact bytes for this session.
    // Validate retained bytes only when the durable codec reads them back.
    const { refs, modules } = clientLibrariesOfLinkV1(
      link,
      await authorities.libraryModulesOf(link),
    );
    const result = Object.freeze({
      refs,
      sources: Object.freeze(modules.map((module) => decoder.decode(module.bytes))),
      // One catalog barrel root includes every component, including lazy implementations.
      catalogCandidates: specifiers.includes("karst/catalog")
        ? programCatalogStyleCandidatesV1(authorities.catalogValues.styleContract)
        : Object.freeze([]),
    });
    owned.add(result);
    return result;
  })();
  const pending = material;
  pending.catch(() => {
    if (derived.get(link.hash) === pending) derived.delete(link.hash);
  });
  derived.set(link.hash, pending);
  while (derived.size > MATERIALS_PER_AUTHORITIES) derived.delete(derived.keys().next().value!);
  return pending;
}

/**
 * Recent closures by link hash, per authorities: every issue of a program to an image (an open,
 * an update, each streamed candidate) shares one closure and its decoded sources. Nothing
 * invalidates an entry: the authorities' partition, extensions and catalog values are fixed, and
 * a link's bytes name its whole closure (URLs are content hashes). The bound only limits memory.
 */
const MATERIALS_PER_AUTHORITIES = 8;
const materials = new WeakMap<object, Map<string, Promise<ProgramClientLibraryMaterialV1>>>();
function materialsOf(authorities: object): Map<string, Promise<ProgramClientLibraryMaterialV1>> {
  let derived = materials.get(authorities);
  if (derived === undefined) materials.set(authorities, (derived = new Map()));
  return derived;
}

/**
 * Specifier to the only names a program import of it may take, for linked held roots of the
 * library partition.
 */
export function programClientLibraryLimitsV1(
  material: ProgramClientLibraryMaterialV1,
): ReadonlyMap<string, ReadonlySet<string>> {
  const link = encoder.encode(
    material.sources[
      material.refs.modules.findIndex((module) => module.url === material.refs.link.url)
    ]!,
  );
  const byUrl = libraryLinkLimitsFromBytes(link);
  return new Map(
    material.refs.roots.flatMap((root) => {
      const names = byUrl.get(root.url);
      return names === undefined ? [] : [[root.specifier, names] as const];
    }),
  );
}

/** No installed files are read while serving a retained activation. */
export function programClientLibraryBytesV1(
  material: ProgramClientLibraryMaterialV1 | undefined,
  url: string,
): Uint8Array | undefined {
  if (material === undefined) return undefined;
  const index = material.refs.modules.findIndex((module) => module.url === url);
  return index < 0 ? undefined : encoder.encode(material.sources[index]!);
}
