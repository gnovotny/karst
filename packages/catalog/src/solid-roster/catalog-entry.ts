import type {
  CatalogCapability,
  SolidCatalogEntry,
  SolidCatalogGuidanceComponent,
  SolidCatalogGuidanceSource,
} from "./types";

export type SolidCatalogFamilyProbe = { readonly text: string } | { readonly selector: string };

export const CATALOG_DIRECTORY_SECTIONS = [
  "Controls and forms",
  "Layout and navigation",
  "Overlays and feedback",
  "Data display",
  "Text and code",
  "Charts",
] as const;
type CatalogDirectorySection = (typeof CATALOG_DIRECTORY_SECTIONS)[number];

export interface CatalogDirectoryPlacement {
  readonly section?: CatalogDirectorySection;
  readonly directoryOrder?: number;
  readonly directoryNote?: string;
}

interface CatalogComponentFact extends CatalogDirectoryPlacement {
  readonly description: string;
  readonly guidance: string;
  readonly relatedExports?: readonly string[];
  readonly relatedEntries?: readonly string[];
  readonly publicOrderAfter?: string;
  /**
   * The deployment capability the component needs. Without it the component's entry, directory row
   * and every library template that imports the component are withheld from the agent.
   */
  readonly requires?: CatalogCapability;
}

export interface CatalogEntry {
  readonly facts: Readonly<Record<string, CatalogComponentFact>>;
  readonly family?: CatalogDirectoryPlacement & {
    readonly id: `family/${string}`;
    readonly title: string;
    readonly root: string;
    readonly members: readonly {
      readonly exportName: string;
      readonly ancestors?: readonly string[];
    }[];
    readonly description: string;
    readonly guidance: string;
  };
  readonly example?: string;
  readonly probe?: SolidCatalogFamilyProbe;
}

/** A sidecar declares teaching metadata; it never imports or registers runtime components. */
export function catalogEntry(entry: CatalogEntry): CatalogEntry {
  return entry;
}

function componentEntryId(exportName: string): `component/${string}` {
  return `component/${exportName
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()}`;
}

export function catalogComponentExports(entries: readonly CatalogEntry[]): readonly string[] {
  const facts = entries.flatMap((entry) => Object.entries(entry.facts));
  const names = facts.map(([name]) => name);
  if (new Set(names).size !== names.length) throw new Error("duplicate catalog component fact");
  const ordered = [...names].sort();
  for (const [name, fact] of facts) {
    if (fact.publicOrderAfter === undefined) continue;
    if (!names.includes(fact.publicOrderAfter) || fact.publicOrderAfter === name) {
      throw new Error(
        `catalog public ordering target is absent or self: ${name}:${fact.publicOrderAfter}`,
      );
    }
    ordered.splice(ordered.indexOf(name), 1);
    ordered.splice(ordered.indexOf(fact.publicOrderAfter) + 1, 0, name);
  }
  return Object.freeze(ordered);
}

export function catalogFamilyExamples(
  entries: readonly CatalogEntry[],
): Readonly<Record<string, string>> {
  return Object.freeze(
    Object.fromEntries(
      entries.flatMap((entry) => {
        if (entry.family === undefined) return [];
        if (entry.example === undefined)
          throw new Error(`catalog family lacks an example: ${entry.family.id}`);
        return [[entry.family.id, entry.example]];
      }),
    ),
  );
}

export function catalogFamilyProbes(
  entries: readonly CatalogEntry[],
): Readonly<Record<string, SolidCatalogFamilyProbe>> {
  return Object.freeze(
    Object.fromEntries(
      entries.flatMap((entry) => {
        if (entry.family === undefined) return [];
        if (entry.probe === undefined)
          throw new Error(`catalog family lacks a smoke probe: ${entry.family.id}`);
        return [[entry.family.id, entry.probe]];
      }),
    ),
  );
}

export function catalogDirectoryPlacements(
  entries: readonly CatalogEntry[],
): Readonly<Record<string, CatalogDirectoryPlacement>> {
  for (const entry of entries) {
    for (const placement of [
      ...Object.values(entry.facts),
      ...(entry.family === undefined ? [] : [entry.family]),
    ]) {
      if (
        placement.section !== undefined &&
        !CATALOG_DIRECTORY_SECTIONS.includes(placement.section)
      ) {
        throw new Error(`unknown catalog directory section: ${placement.section}`);
      }
    }
  }
  return Object.freeze(
    Object.fromEntries(
      entries.flatMap((entry) => [
        ...Object.entries(entry.facts).map(([name, fact]) => [
          componentEntryId(name),
          {
            section: fact.section,
            directoryOrder: fact.directoryOrder,
            directoryNote: fact.directoryNote,
          },
        ]),
        ...(entry.family === undefined
          ? []
          : [
              [
                entry.family.id,
                {
                  section: entry.family.section,
                  directoryOrder: entry.family.directoryOrder,
                  directoryNote: entry.family.directoryNote,
                },
              ],
            ]),
      ]),
    ),
  );
}

export function catalogComponentGuidance(
  entries: readonly CatalogEntry[],
): Pick<SolidCatalogGuidanceSource, "components" | "entries"> {
  const components: SolidCatalogGuidanceComponent[] = [];
  const guidance: SolidCatalogEntry[] = [];
  const examples = catalogFamilyExamples(entries);
  const families = new Set<string>();
  for (const entry of entries) {
    const family = entry.family;
    if (family === undefined && (entry.example !== undefined || entry.probe !== undefined)) {
      throw new Error(
        "standalone catalog entries declare facts only; example/probe requires a family",
      );
    }
    if (family !== undefined) {
      if (families.has(family.id)) throw new Error(`duplicate catalog family: ${family.id}`);
      families.add(family.id);
      if (!Object.hasOwn(entry.facts, family.root))
        throw new Error(`catalog family root has no fact: ${family.id}`);
      const members = family.members.map((member) => member.exportName);
      if (new Set(members).size !== members.length)
        throw new Error(`duplicate catalog family member: ${family.id}`);
      for (const name of members) {
        if (!Object.hasOwn(entry.facts, name))
          throw new Error(`catalog family member has no fact: ${family.id}:${name}`);
      }
      if (!members.includes(family.root))
        throw new Error(`catalog family omits its root: ${family.id}`);
      guidance.push({
        id: family.id,
        kind: "family",
        title: family.title,
        description: family.description,
        apiExports: members,
        relatedEntries: members.map(componentEntryId),
        guidance: family.guidance,
        examples: [examples[family.id]!],
      });
    }
    for (const [exportName, fact] of Object.entries(entry.facts)) {
      const member = family?.members.find((row) => row.exportName === exportName);
      const identity = componentEntryId(exportName);
      components.push({
        exportName,
        entry: identity,
        ...(member === undefined
          ? {}
          : {
              family: {
                entry: family!.id,
                role: family!.root === exportName ? "root" : "part",
                ...(member.ancestors === undefined ? {} : { ancestors: member.ancestors }),
              },
            }),
      });
      guidance.push({
        id: identity,
        kind: "component",
        title: exportName,
        description: fact.description,
        apiExports: [exportName],
        relatedEntries: [
          ...new Set([
            ...(fact.relatedEntries ?? []),
            ...(member === undefined
              ? []
              : [family!.id, ...(member.ancestors ?? []).map(componentEntryId)]),
            ...(fact.relatedExports ?? []).map(componentEntryId),
          ]),
        ],
        guidance: fact.guidance,
        examples: [],
        ...(fact.requires === undefined ? {} : { requires: fact.requires }),
      });
    }
  }
  catalogComponentExports(entries);
  return { components, entries: guidance };
}
