import { isCanonicalId } from "@karst/crypto";

import { isClientModuleUrlOf } from "./client-module-url";

/** Compiler-owned header, retained in the content-addressed bundle and exported by that bundle. */
export const ECOSYSTEM_LIBRARY_IDS_EXPORT = "__karstEcosystemLibraryIdsV1";
const PREFIX = `export const ${ECOSYSTEM_LIBRARY_IDS_EXPORT} = Object.freeze(`;
const SUFFIX = ");";
export type EcosystemLibraryIds = Readonly<Record<string, string>>;

function ownIds(value: unknown): EcosystemLibraryIds {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("ecosystem library identities must be a record");
  }
  const rows = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (rows.some(([specifier, id]) => specifier.length === 0 || !isCanonicalId("b3:", id))) {
    throw new TypeError("ecosystem library identity is invalid");
  }
  return Object.freeze(Object.fromEntries(rows)) as EcosystemLibraryIds;
}

export function ecosystemLibraryIdsHeader(ids: EcosystemLibraryIds): string {
  return `${PREFIX}${JSON.stringify(ownIds(ids))}${SUFFIX}\n`;
}

/** Read only the framing line, never parse or evaluate the executable bundle. */
export function ecosystemLibraryIdsFromBytes(bytes: Uint8Array): EcosystemLibraryIds {
  const end = bytes.indexOf(10);
  const line = new TextDecoder().decode(bytes.subarray(0, end < 0 ? 0 : end));
  if (!line.startsWith(PREFIX) || !line.endsWith(SUFFIX)) {
    throw new TypeError("ecosystem bundle lacks admitted library identities");
  }
  return ownIds(JSON.parse(line.slice(PREFIX.length, -SUFFIX.length)));
}

/** The loader already verified the module's delivery hash before importing this namespace. */
export function ecosystemLibraryIdsFromNamespace(
  namespace: Readonly<Record<string, unknown>>,
): EcosystemLibraryIds {
  return ownIds(namespace[ECOSYSTEM_LIBRARY_IDS_EXPORT]);
}

/** Exact root namespaces exported by a verified library link; aggregate exports lose defaults. */
export const ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT = "__karstEcosystemLibraryNamespacesV1";
export function ecosystemLibraryNamespacesFromNamespace(
  namespace: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, Readonly<Record<string, unknown>>> {
  const ids = ecosystemLibraryIdsFromNamespace(namespace);
  const table = namespace[ECOSYSTEM_LIBRARY_NAMESPACES_EXPORT];
  if (table === null || typeof table !== "object" || Array.isArray(table)) {
    throw new TypeError("library link lacks exact root namespaces");
  }
  const roots = table as Readonly<Record<string, unknown>>;
  const result = new Map<string, Readonly<Record<string, unknown>>>();
  for (const [specifier, id] of Object.entries(ids)) {
    const root = roots[specifier];
    if (!Object.hasOwn(roots, specifier) || root === null || typeof root !== "object") {
      throw new TypeError(`library link lacks the namespace of ${specifier}`);
    }
    result.set(id, root as Readonly<Record<string, unknown>>);
  }
  return result;
}

/**
 * The library modules a link module was linked against: the partition, and the
 * extension of packages added after creation when the link imports one. Within one binding each
 * module has exactly one URL, so links of different rosters load in one document without a
 * second instance of any module.
 */
export interface LibraryBindingV1 {
  readonly partition: `b3:${string}`;
  readonly extension?: `b3:${string}`;
}

const LINK_LINE = "// library-link ";

/** The link module's second line: its binding. */
export function libraryLinkLine(binding: LibraryBindingV1): string {
  return `${LINK_LINE}${binding.partition}${binding.extension === undefined ? "" : ` ${binding.extension}`}\n`;
}

/** The binding a link module names on its second line; `undefined` for another module. */
export function libraryBindingFromBytes(bytes: Uint8Array): LibraryBindingV1 | undefined {
  const first = bytes.indexOf(10);
  const second = first < 0 ? -1 : bytes.indexOf(10, first + 1);
  if (second < 0) return undefined;
  const line = new TextDecoder().decode(bytes.subarray(first + 1, second));
  if (!line.startsWith(LINK_LINE)) return undefined;
  return ownLibraryBinding(line.slice(LINK_LINE.length).split(" "));
}

/** The link module's re-export of each linked root, in its sorted specifiers' order. */
export function libraryLinkExports(rootUrls: readonly string[]): string {
  return rootUrls.map((url) => `export * from ${JSON.stringify(url)};\n`).join("");
}

const LINK_EXPORT = /^export \* from ("[^"\n]*");$/gmu;

/**
 * Each linked specifier's root URL, read from a link module's bytes; `undefined` for another
 * module. Authored imports bind roots directly, so a roster change replaces only the link.
 */
export function libraryLinkRootUrls(bytes: Uint8Array): ReadonlyMap<string, string> | undefined {
  if (libraryBindingFromBytes(bytes) === undefined) return undefined;
  // Sorted as the link sorted them: `Object.keys` lists integer-like keys first.
  const specifiers = Object.keys(ecosystemLibraryIdsFromBytes(bytes)).sort();
  const urls = [...new TextDecoder().decode(bytes).matchAll(LINK_EXPORT)].map(
    (match) => JSON.parse(match[1]!) as string,
  );
  if (urls.length !== specifiers.length)
    throw new TypeError("library link exports differ from its specifiers");
  return new Map(specifiers.map((specifier, index) => [specifier, urls[index]!]));
}

function ownLibraryBinding(parts: readonly unknown[]): LibraryBindingV1 {
  if (
    parts.length < 1 ||
    parts.length > 2 ||
    parts.some((part) => typeof part !== "string" || !isCanonicalId("b3:", part))
  ) {
    throw new TypeError("library binding is invalid");
  }
  const [partition, extension] = parts as `b3:${string}`[];
  return Object.freeze({
    partition: partition!,
    ...(extension === undefined ? {} : { extension }),
  });
}

/** Admit a binding from a wire record. */
export function libraryBindingV1(value: unknown): LibraryBindingV1 {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("library binding must be a record");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => key !== "partition" && key !== "extension")) {
    throw new TypeError("library binding has an unknown key");
  }
  return ownLibraryBinding(
    record.extension === undefined ? [record.partition] : [record.partition, record.extension],
  );
}

/**
 * The library modules a document has evaluated: the base runtime, and the partition and extension
 * once any link of them loaded. Evaluated modules are never unloaded, so each part is kept once set.
 */
export interface EvaluatedLibraryV1 {
  readonly base: string;
  readonly partition?: string;
  readonly extension?: string;
}

/**
 * What a revision loads. A link without a binding (no partition line) is its own partition, so
 * only that exact link loads in place.
 */
export function evaluatedLibraryOf(
  m: Readonly<{
    library: readonly Readonly<{ hash: string }>[];
    libraryBinding?: LibraryBindingV1;
  }>,
): EvaluatedLibraryV1 {
  const link = m.library[1];
  const partition =
    m.libraryBinding?.partition ?? (link === undefined ? undefined : `link:${link.hash}`);
  return Object.freeze({
    base: m.library[0]?.hash ?? "",
    ...(partition === undefined ? {} : { partition }),
    ...(m.libraryBinding?.extension === undefined ? {} : { extension: m.libraryBinding.extension }),
  });
}

/**
 * The reload rule: a revision installs in place only when everything it loads is the
 * same module the document already evaluated, or a module the document has not loaded. A
 * different base, partition or extension would put a second instance of a module in the document.
 */
export function libraryReloadRequired(
  evaluated: EvaluatedLibraryV1 | undefined,
  next: EvaluatedLibraryV1,
): boolean {
  if (evaluated === undefined) return false;
  const differs = (left: string | undefined, right: string | undefined) =>
    left !== undefined && right !== undefined && left !== right;
  return (
    evaluated.base !== next.base ||
    differs(evaluated.partition, next.partition) ||
    differs(evaluated.extension, next.extension)
  );
}

/** The document's evaluated library after `next` loads in place. */
export function withEvaluatedLibrary(
  evaluated: EvaluatedLibraryV1 | undefined,
  next: EvaluatedLibraryV1,
): EvaluatedLibraryV1 {
  if (evaluated === undefined) return next;
  const partition = evaluated.partition ?? next.partition;
  const extension = evaluated.extension ?? next.extension;
  return Object.freeze({
    base: evaluated.base,
    ...(partition === undefined ? {} : { partition }),
    ...(extension === undefined ? {} : { extension }),
  });
}

/** One append-only record owned by the browser document, shared by every loader. */
export interface DocumentLibraryTrackerV1 {
  current(): EvaluatedLibraryV1 | undefined;
  claim(next: EvaluatedLibraryV1): void;
}

export function createDocumentLibraryTrackerV1(): DocumentLibraryTrackerV1 {
  let evaluated: EvaluatedLibraryV1 | undefined;
  return Object.freeze({
    current: () => evaluated,
    claim(next: EvaluatedLibraryV1) {
      if (libraryReloadRequired(evaluated, next))
        throw new TypeError("library binding conflicts with evaluated document modules");
      evaluated = withEvaluatedLibrary(evaluated, next);
    },
  });
}

const LIBRARY_LIMITS_LINE = "// library-limits ";

/**
 * The link line naming, for each linked root that offers only some of its package's exports (a
 * held root), the names an import of it may take; empty when no root is limited.
 */
export function libraryLinkLimitsLine(limits: ReadonlyMap<string, readonly string[]>): string {
  return limits.size === 0
    ? ""
    : `${LIBRARY_LIMITS_LINE}${JSON.stringify(
        [...limits].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
      )}\n`;
}

/** Root URL to the only names an import of it may take, from a link module's bytes. */
export function libraryLinkLimitsFromBytes(
  bytes: Uint8Array,
): ReadonlyMap<string, ReadonlySet<string>> {
  const line = new TextDecoder().decode(bytes).split("\n", 5)[3];
  if (line === undefined || !line.startsWith(LIBRARY_LIMITS_LINE)) return new Map();
  const rows: unknown = JSON.parse(line.slice(LIBRARY_LIMITS_LINE.length));
  if (
    !Array.isArray(rows) ||
    rows.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== 2 ||
        typeof row[0] !== "string" ||
        !Array.isArray(row[1]) ||
        row[1].some((name: unknown) => typeof name !== "string"),
    )
  ) {
    throw new TypeError("library link limits are invalid");
  }
  return new Map((rows as [string, string[]][]).map(([url, names]) => [url, new Set(names)]));
}

const LIBRARY_WILDCARD_LINE = "// library-wildcard ";

/**
 * The link's last line: the wildcard-reached specifiers its extension was built for, sorted; empty
 * when it binds no extension or the extension has none. A link for part of a revision binds the
 * revision's extension, so its own roster does not name them.
 */
export function libraryLinkWildcardLine(specifiers: readonly string[]): string {
  return specifiers.length === 0 ? "" : `${LIBRARY_WILDCARD_LINE}${JSON.stringify(specifiers)}\n`;
}

/** The specifiers a link's {@link libraryLinkWildcardLine} names; empty without one. */
export function libraryLinkWildcardFromBytes(bytes: Uint8Array): readonly string[] {
  const text = new TextDecoder().decode(bytes);
  const at = text.lastIndexOf(`\n${LIBRARY_WILDCARD_LINE}`);
  if (at < 0) return [];
  const rows: unknown = JSON.parse(text.slice(at + 1 + LIBRARY_WILDCARD_LINE.length));
  if (!Array.isArray(rows) || rows.some((row) => typeof row !== "string"))
    throw new TypeError("library link wildcard line is invalid");
  return Object.freeze(rows as string[]);
}

const LIBRARY_PRELOAD_LINE = "// library-preload ";
export interface LibraryPreloadRefV1 {
  readonly url: string;
  readonly hash: string;
}

export function libraryLinkPreloadLine(refs: readonly LibraryPreloadRefV1[]): string {
  return `${LIBRARY_PRELOAD_LINE}${JSON.stringify(refs)}\n`;
}

/** Compiler-owned selected static closure, excluding deferred dynamic implementations. */
export function libraryLinkPreloadsFromBytes(bytes: Uint8Array): readonly LibraryPreloadRefV1[] {
  const line = new TextDecoder().decode(bytes).split("\n", 4)[2];
  if (line === undefined || !line.startsWith(LIBRARY_PRELOAD_LINE)) {
    throw new TypeError("library link lacks its static preload closure");
  }
  const refs: unknown = JSON.parse(line.slice(LIBRARY_PRELOAD_LINE.length));
  if (
    !Array.isArray(refs) ||
    refs.some(
      (ref) =>
        ref === null ||
        typeof ref !== "object" ||
        typeof ref.url !== "string" ||
        !isCanonicalId("b3:", ref.hash) ||
        !isClientModuleUrlOf(ref.url, ref.hash),
    )
  ) {
    throw new TypeError("library link static preload closure is invalid");
  }
  return refs;
}
