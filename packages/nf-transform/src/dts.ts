/** Project declarations backed by canonical collection facts and installed types. */

import { canonicalBytewiseCompare } from "@karst/crypto";

/** Structural view of shape-owned facts; NF does not rediscover the schema. */
export interface CollectionDtsFacts {
  readonly generation: string;
  readonly collections: Readonly<
    Record<
      string,
      {
        readonly descriptors: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
        readonly title?: string;
      }
    >
  >;
  readonly nativeExports: readonly { readonly name: string }[];
}

function factType(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "number")
    return JSON.stringify(value);
  if (Array.isArray(value)) return `readonly [${value.map(factType).join(", ")}]`;
  if (typeof value === "object")
    return `{ ${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, member]) => `readonly ${JSON.stringify(key)}: ${factType(member)};`)
      .join(" ")} }`;
  throw new TypeError("Collection declaration facts must be canonical literal data");
}

/** One collection's lines in the typings file and the collections its relation fields name. */
export interface CollectionDtsEntryV1 {
  /** The `KarstCollectionRegistry` member line exactly as emitted (no trailing newline). */
  readonly registry: string;
  /** The `KarstCollectionTitles` member line exactly as emitted, when the collection has a title. */
  readonly title?: string;
  /** The collections its relationship and join descriptors name, unique, sorted bytewise. */
  readonly targets: readonly string[];
}

/** Per collection name, in emitted (sorted) order. */
export function collectionDtsEntriesV1(
  facts: CollectionDtsFacts,
): ReadonlyMap<string, CollectionDtsEntryV1> {
  const entries = new Map<string, CollectionDtsEntryV1>();
  for (const name of Object.keys(facts.collections).sort()) {
    const { descriptors, title } = facts.collections[name]!;
    const targets = new Set<string>();
    for (const descriptor of Object.values(descriptors)) {
      if (descriptor.type !== "relationship" && descriptor.type !== "join") continue;
      if (typeof descriptor.collection !== "string")
        throw new TypeError("Collection relation facts must name their target collection");
      targets.add(descriptor.collection);
    }
    entries.set(
      name,
      Object.freeze({
        registry: `  readonly ${JSON.stringify(name)}: ${factType(descriptors)};`,
        ...(title === undefined
          ? {}
          : { title: `  readonly ${JSON.stringify(name)}: ${JSON.stringify(title)};` }),
        targets: Object.freeze([...targets].sort(canonicalBytewiseCompare)),
      }),
    );
  }
  return entries;
}

/**
 * The typings file of {@link emitCollectionDts}, its {@link collectionDtsEntriesV1} entries, and
 * its remainder: the file without the registry and title entries, the `karst/db/schema` block and
 * the `// Projection:` line. Two projections whose remainders and entries are equal type every
 * collection alike.
 */
export function emitCollectionDtsV1(
  facts: CollectionDtsFacts,
  projection: DtsServingProjection,
): {
  readonly declarations: string;
  readonly entries: ReadonlyMap<string, CollectionDtsEntryV1>;
  readonly remainder: string;
} {
  const entries = collectionDtsEntriesV1(facts);
  const lines: string[] = [];
  const remainder: string[] = [];
  const shared = (...items: string[]) => {
    lines.push(...items);
    remainder.push(...items);
  };
  shared(
    "/** Generated collection types — run the project types script after changing declarations. */",
  );
  lines.push(`// Projection: ${facts.generation}`);
  shared("interface KarstCollectionRegistry {");
  for (const entry of entries.values()) lines.push(entry.registry);
  shared("}", "interface KarstCollectionTitles {");
  for (const entry of entries.values()) if (entry.title !== undefined) lines.push(entry.title);
  shared("}", "interface KarstCollectionCapabilities {");
  if (teachesStorage(projection)) shared("  readonly blob: true;");
  shared("}");
  lines.push('declare module "karst/db/schema" {');
  for (const [index, item] of [...facts.nativeExports]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .entries()) {
    lines.push(
      `  const __collection${index}: import("karst/db").CollectionTable<${JSON.stringify(item.name)}>;`,
    );
    lines.push(`  export { __collection${index} as ${JSON.stringify(item.name)} };`);
  }
  lines.push("}");
  const karst = ['declare module "karst" {'];
  emitClassNameAliasAugmentation(karst);
  shared(...karst, "}", "");
  return Object.freeze({
    declarations: lines.join("\n"),
    entries,
    remainder: remainder.join("\n"),
  });
}

/**
 * Normal on-disk global registry and native schema module for the installed
 * checker. This is `karst-env.d.ts` as the project's own `tsc` and IDE see
 * it — the only raw-source consumer that {@link emitProjectDialectDts} (a
 * temp-workdir file `emitCollectionDts` never emits or replaces) does not
 * reach — so it also carries the `className` alias augmentation
 * (see {@link emitClassNameAliasAugmentation}).
 */
export function emitCollectionDts(
  facts: CollectionDtsFacts,
  projection: DtsServingProjection,
): string {
  return emitCollectionDtsV1(facts, projection).declarations;
}

/**
 * Structural input from `@karst/authoring-surface`'s composed `ServingProjection` — what one
 * deployment is TAUGHT (`capability-gated-skill-serving.md`).
 *
 * IT LIVES STRUCTURALLY IN NF FOR THE SAME REASON
 * other structural serving inputs do, and here it is not a preference:
 * `@karst/authoring-surface` DEPENDS ON `@karst/nf-transform`, so importing `ServingProjection`
 * from there would be a package cycle. A real `ServingProjection` satisfies this
 * surface exactly, and the caller stays the one authority on what a posture
 * serves.
 *
 * IT ASKS THE PROJECTION, IT DOES NOT RE-DERIVE IT. The one field named here is
 * the served topic roster the projection already computed by evaluating
 * `SERVING_CONTRACT` against one resolved `FeatureFlags`. Widening this to
 * the posture itself (`{ storageEnabled: boolean }`) would compile and pass every
 * assertion in the family — and would be a SECOND authority on what a posture
 * serves, which is the defect class this leg exists to remove. The projection
 * changes its mind about storage in one place; this follows it there.
 */
export interface DtsServingProjection {
  /** The served topic names — `ServingProjection.topicNames`. */
  readonly topicNames: readonly string[];
  /** Catalog selection carried by the same serving projection, when present. */
  readonly catalog?: {
    readonly knowledgeId: string;
    readonly membershipId: string;
    readonly policyId: string;
  } | null;
}

/**
 * The skill topic that teaches blob storage. The generated type surface is the
 * type-level half of the same lesson, so it is served exactly when the topic is.
 */
const STORAGE_TOPIC = "storage";

/**
 * A projection handed to {@link emitProjectDialectDts} that cannot be read.
 *
 * Refusing is the only honest disposition: a projection whose roster is
 * unreadable makes both answers wrong quietly — teach a surface the deployment
 * cannot serve, or withhold one it can — and the emitted `karst-env.d.ts` is
 * the surface the authoring model consults most.
 */
export class DtsProjectionError extends Error {
  readonly failure = "projection-roster-unreadable" as const;
  constructor(detail: string) {
    super(
      `emitProjectDialectDts was handed a serving projection it cannot read: ${detail}. ` +
        "Pass the object `@karst/authoring-surface`'s `projectionFor` composed, or pass nothing " +
        "at all — absent is the pre-capability surface, not a malformed one",
    );
    this.name = "DtsProjectionError";
  }
}

/**
 * Whether this deployment is taught the storage surface.
 *
 * ABSENT IS PRE-CAPABILITY, NOT CLOSED, and it is deliberately NOT the same
 * statement as `projectionFor(undefined)`, which composes the CLOSED projection.
 *
 */
function teachesStorage(projection: DtsServingProjection | undefined): boolean {
  if (projection === undefined) return true;
  // THE GUARD'S OWN DEREFERENCE IS A PLACE IT CAN FAIL. Reading `.topicNames`
  // off `null` — or off any primitive a JSON host sends where an object was
  // meant — throws a bare `TypeError` BEFORE any coded refusal is reached: it
  // fails closed by luck rather than by decision, and carries no `failure` a
  // caller can dispatch on. `null` is not absence: absence is the argument not
  // being there, which is the pre-capability surface above.
  const supplied = projection as unknown;
  if (supplied === null || typeof supplied !== "object") {
    throw new DtsProjectionError(
      `the projection is ${supplied === null ? "null" : `a ${typeof supplied}`}, not an object. ` +
        "Omitting the argument is the pre-capability surface; `null` is a host that meant to " +
        "state a posture and stated nothing readable, which is not the same statement",
    );
  }
  const roster = (supplied as { readonly topicNames?: unknown }).topicNames;
  if (!Array.isArray(roster)) {
    throw new DtsProjectionError(
      `\`topicNames\` is ${roster === undefined ? "absent" : typeof roster}, not an array`,
    );
  }
  if (roster.some((name) => typeof name !== "string")) {
    throw new DtsProjectionError("`topicNames` holds a member that is not a string");
  }
  return roster.includes(STORAGE_TOPIC);
}

function emitStorageTypes(lines: string[], storage: boolean): void {
  lines.push("declare namespace __karst_dts {");
  if (storage) {
    lines.push("  type BlobValue = {");
    lines.push("    readonly ref: string;");
    lines.push("    readonly name?: string;");
    lines.push("  };");
    lines.push("  type StorageMetadata = {");
    lines.push("    readonly size: number;");
    lines.push("    readonly contentType: string;");
    lines.push('    readonly state: "pending" | "attached" | "orphaned";');
    lines.push("  };");
    lines.push("  type UploadPolicy = {");
    lines.push("    readonly accept: string | readonly string[];");
    lines.push("    readonly maxBytes?: number;");
    lines.push("  };");
    lines.push("  type StorageCapability = {");
    lines.push("    metadata(blob: BlobValue): Promise<StorageMetadata>;");
    lines.push("    grantUpload(policy: UploadPolicy): Promise<string>;");
    lines.push("  };");
  }
  lines.push("}");
  lines.push("");
}

function emitRawLanguageHeads(lines: string[]): void {
  lines.push("declare const zid: unknown;");
  lines.push("");
}

function emitChildrenType(lines: string[]): void {
  lines.push("/** View-valued children / slot prop surface. */");
  lines.push('type Children = import("solid-js").Element;');
  lines.push("");
}

/**
 * Stored source may keep the `className` alias, and typecheck
 * reads stored bytes. Pinned Solid declares only `class`, so give every
 * element `className` with exactly the type of `class`. A script file cannot
 * augment a module directly; an augmentation nested in an ambient module
 * declaration can. Shared by {@link emitRawLanguageModules} (the dialect
 * `.d.ts`) and {@link emitCollectionDts} (the project's own
 * `karst-env.d.ts`) so the text is defined once; both nest it inside a
 * `declare module "karst" { … }` block so the two emitted files, loaded
 * together, merge two identical optional-property augmentations rather than
 * conflicting.
 */
function emitClassNameAliasAugmentation(lines: string[]): void {
  lines.push('  module "@solidjs/web/jsx-runtime" {');
  lines.push("    namespace JSX {");
  lines.push("      interface ElementAttributes<T> {");
  // Name the type through the module so it resolves even when nothing else
  // has loaded Solid's JSX declarations into the program.
  lines.push(
    '        className?: import("@solidjs/web/jsx-runtime").JSX.ElementAttributes<T>["class"];',
  );
  lines.push("      }");
  lines.push("    }");
  lines.push("  }");
}

function emitRawLanguageModules(lines: string[], storage: boolean): void {
  lines.push('declare module "karst" {');
  lines.push('  export type Children = import("solid-js").Element;');
  lines.push("  export const zid: unknown;");
  emitClassNameAliasAugmentation(lines);
  lines.push("}");
  lines.push("");
  if (storage) {
    lines.push("interface KarstCollectionCapabilities {");
    lines.push("  readonly blob: true;");
    lines.push("}");
    lines.push("");
  }
  lines.push('declare module "karst/auth" {');
  lines.push(
    "  export function currentUser(): { readonly id: string; readonly name: string; readonly email: string } | null;",
  );
  lines.push("  export function asSystem<T>(fn: () => T | Promise<T>): Promise<T>;");
  lines.push("}");
  lines.push("");
  if (storage) {
    lines.push('declare module "karst/storage" {');
    lines.push("  export const Storage: __karst_dts.StorageCapability;");
    lines.push("}");
    lines.push("");
  }
}

/**
 * Canonical static declarations used to typecheck exact raw Karst source.
 *
 * Snapshot-derived entity aliases, component factories, and JSX inventories
 * are excluded because they could mask a missing authored import.
 */
export function emitProjectDialectDts(projection: DtsServingProjection): string {
  const storage = teachesStorage(projection);
  const lines = [
    "/** Generated by @karst/nf-transform emitProjectDialectDts — do not hand-edit. */",
    "",
  ];
  emitStorageTypes(lines, storage);
  emitChildrenType(lines);
  emitRawLanguageHeads(lines);
  emitRawLanguageModules(lines, storage);
  return lines.join("\n");
}
