/**
 * Lucide's partition rows: the placeholder a partition import of a Lucide file becomes, the barrel
 * rows extraction writes, and the generated modules a compile lists. Decode rebuilds the generator's
 * inputs from the tables the record stores (`lucideGeneratorBarrels`), never from Lucide's files.
 */
import { releaseModuleUrl } from "@karst/atlas";
import { hashCanonicalId, isCanonicalId } from "@karst/crypto";

import { ClientCompileError, type LibraryPartitionBarrels } from "./contracts";
import { LUCIDE_CORE_SPECIFIER } from "./ecosystem-specifiers";
import type {
  LibraryPartition,
  LibraryPartitionModule,
  LibraryPartitionRoot,
} from "./library-partition";
import { lucideDataSection, type LucideExtraction } from "./lucide-extract";
import {
  barrelModule,
  factoryModule,
  iconModule,
  type LucideBarrelEntry,
  type LucideBarrels,
  type LucideBarrelTarget,
  type LucideCoreName,
} from "./lucide-generator";

export const LUCIDE_PACKAGE = "@lucide/solid";
/** The external id a partition import of a Lucide root takes until its generated URL exists. */
export const LUCIDE_PLACEHOLDER = "host-lucide:";
const ICONS_ENTRY = "@lucide/solid/icons";
const INDEX_ENTRY = "@lucide/solid/icons/index";
const ICON_PREFIX = "@lucide/solid/icons/";
const ICON_FILE = /^dist\/source\/icons\/([^/]+)\.jsx$/u;
const CORE_NAMES: readonly LucideCoreName[] = ["Icon", "LucideContext", "LucideProvider"];

const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

const NO_EDGES: readonly never[] = Object.freeze([]);
/** A data file's name is never an alias, so a generated icon row takes no alias table. */
const NO_ALIASES: ReadonlyMap<string, string> = new Map();

const fail = (message: string): never => {
  throw new ClientCompileError("<ecosystem>", "closure", `@lucide/solid: ${message}`);
};

/** The root specifier of a package-relative file an import can reach by Lucide's exports map. */
export function lucideRootSpecifierOf(relative: string): string | undefined {
  if (relative === "dist/source/lucide-solid.jsx") return LUCIDE_PACKAGE;
  const name = ICON_FILE.exec(relative)?.[1];
  return name === undefined ? undefined : `${ICON_PREFIX}${name}`;
}

/**
 * An extraction's barrels as partition rows: the three entries, whose `icons` namespace stays on the
 * barrel, and each alias root's `default`, which is its target's.
 */
export function lucideBarrelRows(extraction: LucideExtraction): LibraryPartitionBarrels {
  const rows = (entry: LucideBarrelEntry) => {
    const table = new Map<string, readonly [string, string]>();
    for (const [name, target] of extraction.barrels.get(entry)!) {
      if ("icon" in target)
        table.set(name, Object.freeze([`${ICON_PREFIX}${target.icon}`, "default"]));
      else if ("core" in target) table.set(name, Object.freeze([LUCIDE_CORE_SPECIFIER, name]));
    }
    return table;
  };
  const root = rows(LUCIDE_PACKAGE);
  return new Map([
    [LUCIDE_PACKAGE, root],
    [ICONS_ENTRY, root],
    [INDEX_ENTRY, rows(INDEX_ENTRY)],
    ...[...extraction.aliases].map(
      ([alias, target]) =>
        [
          `${ICON_PREFIX}${alias}`,
          new Map([["default", Object.freeze([`${ICON_PREFIX}${target}`, "default"] as const)]]),
        ] as const,
    ),
  ]);
}

/**
 * The generator's barrel input, from the partition's own barrel table: an icon row names its data
 * file, a core row its export, and the two entries the `icons` object is exported from gain it. A
 * compile refuses a package whose record does not decode to itself (`library-partition.ts`), so
 * decode and compile generate equal bytes.
 */
function lucideGeneratorBarrels(table: LibraryPartitionBarrels): LucideBarrels {
  const rows = (entry: string, namespace: boolean) => {
    const out = new Map<string, LucideBarrelTarget>();
    for (const [name, [target, as]] of table.get(entry) ?? fail(`no barrel row for ${entry}`)) {
      out.set(
        name,
        target === LUCIDE_CORE_SPECIFIER
          ? { core: as as LucideCoreName }
          : { icon: target.slice(ICON_PREFIX.length) },
      );
    }
    if (namespace) out.set("icons", { namespace: "icons" });
    return out;
  };
  const root = rows(LUCIDE_PACKAGE, true);
  return new Map<LucideBarrelEntry, ReadonlyMap<string, LucideBarrelTarget>>([
    [LUCIDE_PACKAGE, root],
    [ICONS_ENTRY, root],
    [INDEX_ENTRY, rows(INDEX_ENTRY, false)],
  ]);
}

/** A barrel module's edges: every icon, and the core when the entry re-exports its names. */
function barrelImports(
  entry: LucideBarrelEntry,
  iconUrls: readonly string[],
  core: string,
): readonly string[] {
  return Object.freeze(entry === INDEX_ENTRY ? [...iconUrls].sort() : [...iconUrls, core].sort());
}

export interface LucideRows {
  /** The distinct generated modules: icons in data order, the factory, then the two barrels. */
  readonly rows: readonly LibraryPartitionModule[];
  /** The module each Lucide specifier links: an alias names its target's, two entries one barrel. */
  readonly bySpecifier: ReadonlyMap<string, LibraryPartitionModule>;
  /** The icon literals back to back, which each icon row's range names. */
  readonly data: Uint8Array;
}

/** Every generated module once the core root's URL is known. */
export function lucideRows(
  extraction: LucideExtraction,
  specifiers: readonly string[],
  urls: Readonly<{ core: string; web: string }>,
): LucideRows {
  const rowOf = (
    text: string,
    imports: readonly string[],
    generated: NonNullable<LibraryPartitionModule["generated"]>,
  ): LibraryPartitionModule => {
    const bytes = new TextEncoder().encode(text);
    const hash = hashCanonicalId("b3:", bytes);
    return Object.freeze({
      url: releaseModuleUrl(hash),
      hash,
      bytes,
      imports,
      lazyImports: Object.freeze([]),
      generated: Object.freeze(generated),
    });
  };
  const section = lucideDataSection(extraction.icons);
  const factory = rowOf(factoryModule("client", urls), Object.freeze([urls.core]), {
    kind: "factory",
  });
  const iconImports = Object.freeze([factory.url]);
  const inputs = {
    factory: factory.url,
    aliases: NO_ALIASES,
    literal: (name: string) => extraction.icons.get(name)!,
  };
  const icons = new Map(
    [...section.ranges].map(([name, [offset, length]]) => [
      name,
      rowOf(iconModule(name, inputs), iconImports, { kind: "icon", name, offset, length }),
    ]),
  );
  const iconUrls = [...icons.values()].map((row) => row.url);
  const barrelUrls = { core: urls.core, iconUrl: (name: string) => icons.get(name)!.url };
  const barrelRow = (entry: LucideBarrelEntry) =>
    rowOf(
      barrelModule("client", entry, extraction.barrels, barrelUrls),
      barrelImports(entry, iconUrls, urls.core),
      { kind: "barrel", entry },
    );
  const rootBarrel = barrelRow(LUCIDE_PACKAGE);
  const indexBarrel = barrelRow(INDEX_ENTRY);
  const bySpecifier = new Map<string, LibraryPartitionModule>();
  for (const specifier of specifiers) {
    const name = specifier.slice(ICON_PREFIX.length);
    const row =
      specifier === LUCIDE_PACKAGE || specifier === ICONS_ENTRY
        ? rootBarrel
        : specifier === INDEX_ENTRY
          ? indexBarrel
          : specifier.startsWith(ICON_PREFIX)
            ? icons.get(extraction.aliases.get(name) ?? name)
            : undefined;
    bySpecifier.set(specifier, row ?? fail(`${specifier} names no generated module`));
  }
  return {
    rows: [...icons.values(), factory, rootBarrel, indexBarrel],
    bySpecifier,
    data: section.bytes,
  };
}

/** Whether a root is one of the record's Lucide icon rows: an icon or alias, not the index barrel. */
export const isLucideIconRoot = (specifier: string) =>
  specifier.startsWith(ICON_PREFIX) && specifier !== INDEX_ENTRY;

/** Whether a barrel table entry follows from the Lucide section. */
export const isLucideBarrelEntry = (specifier: string) =>
  isLucideIconRoot(specifier) ||
  specifier === LUCIDE_PACKAGE ||
  specifier === ICONS_ENTRY ||
  specifier === INDEX_ENTRY;

/** The package part of a Lucide file id (`@lucide/solid@1.75.0`), from the core root's. */
const packageIdOf = (coreFile: string) => coreFile.slice(0, coreFile.indexOf(":"));

/**
 * The record's Lucide section. 2,295 icon roots carry most of what the index would hold, and each
 * row follows from an icon's name, so one sorted list stands for their module rows, roots, library
 * ids and barrel names:
 * - a data file: `[name, hash, offset, length, libraryId, indexName, ...otherRootBarrelNames]`;
 * - an alias: `[name, index of its target's row, libraryId]`.
 */
export function encodeLucideSection(
  partition: LibraryPartition,
  append: (bytes: Uint8Array) => number,
): unknown {
  const base = append(partition.lucide!.data);
  const iconRoots = partition.roots.filter((root) => isLucideIconRoot(root.specifier));
  const rowIndex = new Map(
    iconRoots.map((root, index) => [root.specifier.slice(ICON_PREFIX.length), index]),
  );
  const namesOf = new Map<string, string[]>();
  for (const [name, [target]] of partition.barrels.get(LUCIDE_PACKAGE)!) {
    if (target === LUCIDE_CORE_SPECIFIER) continue;
    const icon = target.slice(ICON_PREFIX.length);
    (namesOf.get(icon) ?? namesOf.set(icon, []).get(icon)!).push(name);
  }
  const indexNameOf = new Map(
    [...partition.barrels.get(INDEX_ENTRY)!].map(([name, [target]]) => [
      target.slice(ICON_PREFIX.length),
      name,
    ]),
  );
  const icons = iconRoots.map((root) => {
    const name = root.specifier.slice(ICON_PREFIX.length);
    const module = partition.modules.get(root.url)!;
    const { generated } = module;
    if (generated?.kind !== "icon") return fail(`${root.specifier} is not a generated icon`);
    const id = partition.libraryIds[root.specifier];
    if (generated.name !== name) return [name, rowIndex.get(generated.name), id];
    const indexName = indexNameOf.get(name) ?? fail(`${name} has no icons/index name`);
    const others = (namesOf.get(name) ?? [])
      .filter((exported) => exported !== indexName)
      .sort(compare);
    return [name, module.hash, base + generated.offset, generated.length, id, indexName, ...others];
  });
  const rows = [...partition.modules.values()];
  const factory = rows.find((row) => row.generated?.kind === "factory")!;
  const barrels = rows.flatMap((row) =>
    row.generated?.kind === "barrel" ? [[row.hash, row.generated.entry]] : [],
  );
  return { generator: partition.lucide!.generator, factory: factory.hash, icons, barrels };
}

/** A row whose bytes the generator produces on first read, once, for the record's lifetime. */
function generatedRow(
  hash: `b3:${string}`,
  imports: readonly string[],
  text: () => string,
): LibraryPartitionModule {
  let bytes: Uint8Array | undefined;
  return Object.freeze({
    url: releaseModuleUrl(hash),
    hash,
    get bytes() {
      return (bytes ??= new TextEncoder().encode(text()));
    },
    imports,
    lazyImports: NO_EDGES,
  });
}

/** A record's Lucide section: checked when read, its link tables built when asked for. */
export interface LucideSection {
  /** Whether `url` is a generated module of the record. */
  readonly has: (url: string) => boolean;
  /** A generated module's static edges, without building the rows. */
  readonly importsOf: (url: string) => readonly string[] | undefined;
  readonly barrels: LibraryPartitionBarrels;
  /** Builds what a link reads, on each call: the caller keeps the result. */
  readonly tables: () => Readonly<{
    rows: readonly LibraryPartitionModule[];
    roots: readonly LibraryPartitionRoot[];
    /** `[specifier, libraryId]` of each icon root. */
    ids: readonly (readonly [string, `b3:${string}`])[];
  }>;
}

type IconRow = readonly unknown[];
const isAliasRow = (row: IconRow) => row.length === 3;

/**
 * Checks a section, claims its literals' ranges and builds the barrel table, which every session
 * start reads. No generator runs and no bytes are hashed: a session start holds two thousand rows it
 * may never link, so they are built on first use, and a generated row's `bytes` then runs the
 * generator over only its own literal.
 */
export function readLucideSection(
  value: Readonly<{ icons?: unknown; factory?: unknown; barrels?: unknown }>,
  input: Readonly<{
    /** The bytes after the index line, which an icon row's range is relative to. */
    body: Uint8Array;
    /** Claims the next range of the record: false unless it starts where the previous ended. */
    claim: (offset: unknown, length: unknown) => boolean;
    core: LibraryPartitionRoot;
    web: string;
    invalid: (detail: string) => never;
  }>,
): LucideSection {
  const { body, claim, core, web, invalid } = input;
  const { factory, icons, barrels } = value;
  if (!isCanonicalId("b3:", factory) || !Array.isArray(icons) || !Array.isArray(barrels))
    return invalid("Lucide rows");
  const rows = icons as readonly IconRow[];
  const iconUrls = new Set<string>();
  const rootTable = new Map<string, readonly [string, string]>();
  const indexTable = new Map<string, readonly [string, string]>();
  const table = new Map<string, ReadonlyMap<string, readonly [string, string]>>([
    [LUCIDE_PACKAGE, rootTable],
    [ICONS_ENTRY, rootTable],
    [INDEX_ENTRY, indexTable],
  ]);
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== "string") return invalid("Lucide icon row");
    const specifier = `${ICON_PREFIX}${row[0]}`;
    if (isAliasRow(row)) {
      const target = rows[row[1] as number];
      if (target === undefined || isAliasRow(target)) return invalid(`Lucide alias ${row[0]}`);
      table.set(
        specifier,
        new Map([["default", [`${ICON_PREFIX}${target[0] as string}`, "default"]]]),
      );
      continue;
    }
    if (!isCanonicalId("b3:", row[1]) || !claim(row[2], row[3]))
      return invalid(`bounds of the icon ${row[0]}`);
    iconUrls.add(releaseModuleUrl(row[1]));
    const link = [specifier, "default"] as const;
    indexTable.set(row[5] as string, link);
    rootTable.set(row[5] as string, link);
    for (let at = 6; at < row.length; at++) rootTable.set(row[at] as string, link);
  }
  for (const name of CORE_NAMES) rootTable.set(name, [LUCIDE_CORE_SPECIFIER, name]);
  const barrelRows = barrels as readonly (readonly [`b3:${string}`, LucideBarrelEntry])[];
  for (const row of barrelRows) {
    if (
      !Array.isArray(row) ||
      !isCanonicalId("b3:", row[0]) ||
      (row[1] !== LUCIDE_PACKAGE && row[1] !== INDEX_ENTRY)
    )
      return invalid("Lucide barrel");
  }
  const factoryUrl = releaseModuleUrl(factory);
  const factoryImports = Object.freeze([core.url]);
  const iconImports = Object.freeze([factoryUrl]);
  const barrelEntries = new Map(
    barrelRows.map(([hash, entry]) => [releaseModuleUrl(hash), entry] as const),
  );
  const packageId = packageIdOf(core.file!);
  return {
    has: (url) => iconUrls.has(url) || url === factoryUrl || barrelEntries.has(url),
    importsOf: (url) => {
      if (iconUrls.has(url)) return iconImports;
      if (url === factoryUrl) return factoryImports;
      const entry = barrelEntries.get(url);
      return entry === undefined ? undefined : barrelImports(entry, [...iconUrls], core.url);
    },
    barrels: table,
    tables: () => {
      const dataRows = rows.filter((row) => !isAliasRow(row));
      const iconUrlOf = new Map(
        dataRows.map((row) => [row[0] as string, releaseModuleUrl(row[1] as string)] as const),
      );
      const urls = { core: core.url, web };
      return {
        rows: [
          ...dataRows.map((row) => {
            const name = row[0] as string;
            const offset = row[2] as number;
            const length = row[3] as number;
            return generatedRow(row[1] as `b3:${string}`, iconImports, () =>
              iconModule(name, {
                factory: factoryUrl,
                aliases: NO_ALIASES,
                literal: () => new TextDecoder().decode(body.subarray(offset, offset + length)),
              }),
            );
          }),
          generatedRow(factory, factoryImports, () => factoryModule("client", urls)),
          ...barrelRows.map(([hash, entry]) =>
            generatedRow(hash, barrelImports(entry, [...iconUrls], core.url), () =>
              barrelModule("client", entry, lucideGeneratorBarrels(table), {
                core: core.url,
                iconUrl: (name) => iconUrlOf.get(name)!,
              }),
            ),
          ),
        ],
        roots: rows.map((row) => {
          const name = row[0] as string;
          const data = isAliasRow(row) ? rows[row[1] as number]! : row;
          return Object.freeze({
            specifier: `${ICON_PREFIX}${name}`,
            file: `${packageId}:dist/source/icons/${name}.jsx`,
            url: releaseModuleUrl(data[1] as string),
          });
        }),
        ids: rows.map(
          (row) =>
            [
              `${ICON_PREFIX}${row[0] as string}`,
              (isAliasRow(row) ? row[2] : row[4]) as `b3:${string}`,
            ] as const,
        ),
      };
    },
  };
}
