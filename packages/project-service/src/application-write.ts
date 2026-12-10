/**
 * `application_write`: its entries
 * lowered to area NF operations against the projection at the observed basis, and each entry's
 * result read from the projection of the saved revision.
 *
 * Lowering resolves each entry against the state the earlier entries produce: a small
 * model of the basis's tag sites and records, which each lowered entry updates, so a create then a
 * tag, or a rename then an update, see each other without deriving the projection again.
 */
import type { AppLowContrastV1 } from "@karst/authoring-surface/app-theme-contrast";
import type { SourceAuthoredSiteRosterV1 } from "@karst/atlas";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  APPLICATION_MEMBERSHIP_RULES_V1,
  APPLICATION_OPERATION_KINDS_V1,
  applicationModuleStemV1,
  applicationWriteRequestShapeErrorV1,
  formatApplicationNodeIdV1,
  isApplicationAreaSlugV1,
  isApplicationNodeIdV1,
  ownApplicationWriteRequestV1,
  parseApplicationNodeIdV1,
  type ApplicationAreaDiagnosticV1,
  type ApplicationCreatedAssemblyV1,
  type ApplicationCreatedInstanceV1,
  type ApplicationNfOperationV1,
  type ApplicationNodeIdV1,
  type ApplicationOperationV1,
  type ApplicationRefactorOperationV1,
  APPLICATION_FIELD_PLACE_SKIPS_V1,
  APPLICATION_RELATED_LIST_SKIPS_V1,
  type ApplicationFieldPlaceV1,
  type ApplicationMergedInstanceV1,
  type ApplicationRelatedListV1,
  type ApplicationReplannedPartV1,
  type ApplicationUnlinkedReasonV1,
  type ApplicationWriteEntryResultV1,
  type ApplicationWriteResultV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  SOURCE_TARGET_NF_ELEMENT_OPERATION_KINDS_V1,
  SOURCE_TARGET_NF_NODE_OPERATION_KINDS_V1,
  type SourceTargetCatalogRemovalEdgeV1,
  type SourceTargetCatalogRemovalV1,
  type SourceTargetNfNodeOperationV1,
} from "@karst/authoring-surface/source-target-contract";
import type { SourceFactsV1 } from "@karst/authoring-surface/source-facts";
import {
  applicationWriteRewriteMessageV1,
  type ApplicationWriteRewriteRowV1,
} from "@karst/authoring-surface/application-write-rewrite";
import { workTimed } from "@karst/crypto/work";
import {
  assemblyRecordOfModuleV1,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  moduleStatements,
  relationshipStoredKeyV1,
  type AssemblyRecordV1,
} from "@karst/nf-core";
import { Instance } from "@karst/nf-core/nodes";
import {
  areaBlocksOfV1,
  authenticatedAuthoredSourceOccurrencesOf,
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceCommentsOf,
  collectionStatementFromNode,
  withoutAreaRecordsV1,
  type NormFile,
  type NormProject,
} from "@karst/nf-transform";
import type {
  NfAreaRecordV1,
  NfModuleRefV1,
  NfNodeHandleV1,
  NfOperationV1,
} from "@karst/nf-transform/nf-operations";
import type {
  ApplicationAreaRecordSiteV1,
  ApplicationAreaRecordV1,
  ApplicationAreaTagSiteV1,
  ApplicationMembershipV1,
} from "./application-areas.js";
import {
  deriveApplicationProjectionV1,
  type ApplicationProjectionV1,
} from "./application-projection.js";
import { recipeParamDiagnosticV1 } from "./recipe-expansion.js";
import { blueprintDeclaredCollectionV1 } from "./catalog-blueprint.js";
import { LIBRARY_BLUEPRINT_RECORDS } from "./blueprints.gen.js";
import { manyToManyCheckV1, manyToManyEntryV1 } from "./many-to-many-entry.js";
import {
  applicationProjectionCollectionsV1,
  snapshotRoutingV1,
} from "./application-projection-inputs.js";
import { applicationRosterRowHandleV1 } from "./application-projection-sites.js";
import { isApplicationRefV1, mapApplicationEntryRefsV1 } from "./application-batch-refs.js";
import { canonicalJson, exactOwnRecord, type JsonValue } from "./atomic-store.js";
import type { CardHiddenHeadersV1 } from "./card-headers-notice.js";
import type { EnumValuesMergedV1 } from "./enum-widening.js";
import { targetSourceFactsV1 } from "@karst/authoring-surface/source-candidates";
import type { SourceTargetAdapterV1, SourceTargetSnapshotV1 } from "./source-target-authoring.js";
import type {
  CatalogRemovedChildrenV1,
  CatalogRestoredFieldsRowV1,
  CatalogStaleFieldsV1,
} from "./catalog-instance.js";

/** The last projection `applicationProjectionAtV1` derived through one adapter, and the facts it read. */
interface RetainedApplicationProjectionV1 {
  /** The accepted revision and roster the projection is of. */
  readonly key: string;
  /** That revision's accepted record; undefined for a program's basis. */
  readonly acceptedRecordId: string | undefined;
  readonly norm: NormProject;
  readonly facts: SourceFactsV1;
  readonly projection: ApplicationProjectionV1;
}
/** One revision per adapter: a write's reply projection is the next write's basis projection. */
const RETAINED_PROJECTIONS = new WeakMap<object, RetainedApplicationProjectionV1>();

/**
 * The projection the adapter's last {@link applicationProjectionAtV1} call derived, when that call
 * was at the accepted record `acceptedRecordId`; undefined otherwise. It derives nothing.
 */
export function retainedApplicationProjectionV1(
  adapter: object,
  acceptedRecordId: string,
): ApplicationProjectionV1 | undefined {
  const retained = RETAINED_PROJECTIONS.get(adapter);
  return retained?.acceptedRecordId === acceptedRecordId ? retained.projection : undefined;
}

/**
 * The projection of the accepted revision `snapshot` names, from its NF, or the catalog port's coded
 * refusal. A call at the revision the adapter's last call derived reuses that projection; a call at
 * another revision derives it, with the unchanged modules' source facts carried over from the last
 * call.
 */
export async function applicationProjectionAtV1(
  adapter: Pick<SourceTargetAdapterV1, "applicationCatalog">,
  snapshot: SourceTargetSnapshotV1,
): Promise<
  | { readonly kind: "projection"; readonly projection: ApplicationProjectionV1 }
  | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] }
> {
  if (snapshot.semanticUnavailable !== undefined)
    return { kind: "refused", diagnostics: [snapshot.semanticUnavailable] };
  const norm = snapshot.norm;
  const routing = snapshotRoutingV1(snapshot);
  // The snapshot's files, roster, comments and catalog are those of its accepted revision (catalog
  // records are content-addressed), and the adapter serves one NF object per accepted revision.
  const key = canonicalJson({
    basis: snapshot.basis,
    rosterId: snapshot.roster.rosterId,
    routing: routing ?? null,
  });
  const retained = RETAINED_PROJECTIONS.get(adapter);
  if (retained?.key === key && retained.norm === norm)
    return { kind: "projection", projection: retained.projection };
  const facts = targetSourceFactsV1(snapshot, retained?.facts);
  if (facts === undefined)
    throw new TypeError("An accepted application snapshot has no source facts");
  const catalog =
    adapter.applicationCatalog === undefined
      ? undefined
      : await adapter.applicationCatalog(snapshot);
  if (catalog?.kind === "refused") return catalog;
  const projection = workTimed("project-service.application-projection.derive", () =>
    deriveApplicationProjectionV1({
      facts,
      norm,
      collections: applicationProjectionCollectionsV1(norm),
      ...(catalog === undefined ? {} : { catalog: catalog.catalog }),
      ...(routing === undefined ? {} : { routing }),
    }),
  );
  RETAINED_PROJECTIONS.set(adapter, {
    key,
    acceptedRecordId:
      snapshot.basis.kind === "project"
        ? snapshot.basis.snapshot.accepted.acceptedRecordId
        : undefined,
    norm,
    facts,
    projection,
  });
  return { kind: "projection", projection };
}

/** What one lowered entry did, and what its result is read from after the save. */
export interface ApplicationWriteLoweredEntryV1 {
  readonly changed: boolean;
  /** Slugs this entry made name an area that named none before it. */
  readonly created: readonly string[];
  readonly renamed?: { readonly from: string; readonly to: string };
  /** A member entry's target: a node, or a module default by module path. */
  readonly member?: { readonly node: ApplicationNodeIdV1 } | { readonly path: string };
  /** The slugs and module paths it touched, which its area diagnostics name. */
  readonly areas: readonly string[];
  readonly paths: readonly string[];
}

/** One lowered entry as an invocation keeps it for its saved result, also after recovery: owned exactly. */
export function ownApplicationWriteLoweredEntryV1(item: unknown): ApplicationWriteLoweredEntryV1 {
  const strings = (value: unknown) =>
    Array.isArray(value) && value.every((entry) => typeof entry === "string");
  const row = exactOwnRecord(
    item,
    ["changed", "created", "areas", "paths"],
    ["renamed", "member"],
    "application write entry",
  );
  if (
    typeof row.changed !== "boolean" ||
    !strings(row.created) ||
    !strings(row.areas) ||
    !strings(row.paths)
  )
    throw new TypeError("application write entry is invalid");
  const renamed =
    row.renamed === undefined
      ? undefined
      : exactOwnRecord(row.renamed, ["from", "to"], [], "application write rename");
  if (renamed !== undefined && (typeof renamed.from !== "string" || typeof renamed.to !== "string"))
    throw new TypeError("application write rename is invalid");
  const member =
    row.member === undefined
      ? undefined
      : exactOwnRecord(row.member, [], ["node", "path"], "application write member");
  if (
    member !== undefined &&
    (Object.keys(member).length !== 1 ||
      ![member.node, member.path].some((field) => typeof field === "string"))
  ) {
    throw new TypeError("application write member is invalid");
  }
  return {
    changed: row.changed,
    created: row.created as string[],
    areas: row.areas as string[],
    paths: row.paths as string[],
    ...(renamed === undefined
      ? {}
      : { renamed: { from: renamed.from as string, to: renamed.to as string } }),
    ...(member === undefined
      ? {}
      : {
          member: (typeof member.node === "string"
            ? { node: member.node }
            : { path: member.path }) as ApplicationWriteLoweredEntryV1["member"],
        }),
  };
}

/** The entries this lowering takes: area and member operations whose fields name no other entry's creation. */
export type ApplicationAreaWriteOperationV1 = Extract<
  ApplicationOperationV1<never>,
  {
    readonly kind:
      | "area.create"
      | "area.update"
      | "area.dissolve"
      | "member.tag"
      | "member.untag"
      | "member.move";
  }
>;
const AREA_WRITE_KINDS: ReadonlySet<string> = new Set([
  "area.create",
  "area.update",
  "area.dissolve",
  "member.tag",
  "member.untag",
  "member.move",
]);

/**
 * A create's area, lowered beside the area and member entries: a tag site of the model, so a
 * later rename or dissolve of its slug changes the area the create writes (`creates`).
 */
export type ApplicationCreateAreaV1 = Readonly<{ kind: "create"; area: string }>;

/**
 * A batch as the planner takes it: its entries in their owned form, refs
 * unresolved, in order, and the projection facts of its basis when an entry needs them.
 */
export interface ApplicationBatchV1 {
  readonly entries: readonly ApplicationOperationV1[];
  readonly facts?: ApplicationBatchFactsV1;
  /**
   * The node handle each element address a create's JSX placement names resolves to at the basis,
   * by its address handle (`formatAuthoredSiteHandle`). The adapter resolves them against the
   * basis roster (`resolveBatchPlacements`), which the gate's service does not have.
   */
  readonly handles?: Readonly<Record<string, Required<NfNodeHandleV1>>>;
  /** The entries a `recipe.expand` wrote, which the request cannot change one by one. */
  readonly recipeWritten?: readonly number[];
}

/**
 * The projection facts a batch plans with, read by the coordinator at the
 * basis and passed in the request, since the gate's service has only the snapshot and its NF.
 * Lowering reads the module stems, instance members, tag sites, records, assemblies and
 * declarations; removal and `area.delete` read the edges and the membership rows.
 */
export interface ApplicationBatchFactsV1 {
  /** Each module's path by its stem. */
  readonly modules: Readonly<Record<string, string>>;
  /** Instance members by their own declaration id: the root whose area they take. */
  readonly members: Readonly<Record<string, ApplicationNodeIdV1>>;
  /** Every tag site once: attached sites, instance members' included, and module defaults; by path, then statement. */
  readonly sites: readonly ApplicationAreaTagSiteV1[];
  /** Every `@area-record`, by path then source order. */
  readonly records: readonly ApplicationAreaRecordSiteV1[];
  /** Each assembly's record module by assembly id. */
  readonly assemblies: Readonly<Record<string, string>>;
  /** Each declaration and collection node's declaration statement, instance members left out. */
  readonly declarations: Readonly<
    Record<string, { readonly path: string; readonly statement: number }>
  >;
  /** Each assigned node's membership. */
  readonly membership: Readonly<Record<string, ApplicationMembershipV1>>;
  /** Every edge, as removal reads it. */
  readonly edges: readonly SourceTargetCatalogRemovalEdgeV1[];
  /** The nodes marked `dynamic-import`, whose loads have no edge (`area.delete`); `app` for a module statement that declares no node. */
  readonly dynamic: readonly ApplicationNodeIdV1[];
}

/** The facts of `projection` a batch plans with. */
export function applicationBatchFactsV1(
  projection: ApplicationProjectionV1,
): ApplicationBatchFactsV1 {
  const state = projection.areas;
  const sites = new Map<string, ApplicationAreaTagSiteV1>();
  for (const row of [
    ...Object.values(state.tags),
    ...Object.values(state.areas).flatMap((area) => [...area.tags, ...area.defaults]),
    ...Object.values(state.defaults),
  ]) {
    const key = siteKey(row.path, row.statement);
    if (!sites.has(key)) sites.set(key, row);
  }
  return {
    modules: Object.fromEntries(projection.modules),
    members: Object.fromEntries(
      Object.entries(projection.members).map(([id, row]) => [id, row.root]),
    ),
    sites: [...sites.values()].sort((left, right) =>
      left.path < right.path
        ? -1
        : left.path > right.path
          ? 1
          : (left.statement ?? -1) - (right.statement ?? -1),
    ),
    records: state.records,
    assemblies: state.assemblies,
    declarations: state.declarations,
    membership: state.membership,
    edges: projection.edges.map(({ kind, from, to }) => ({ kind, from, to })),
    dynamic: [
      ...(projection.incomplete?.includes("dynamic-import") === true ? ["app" as const] : []),
      ...projection.rows.flatMap((row) =>
        row.incomplete?.includes("dynamic-import") === true ? [row.id] : [],
      ),
    ],
  };
}

/**
 * A retained batch owned again: its entries as `application_write` owns a
 * host caller's (`partFills` and `nf-edit` admitted), refs unresolved, and its facts closed. The
 * coordinator owned the entries before any adapter saw them, and grouped every NF node operation
 * into `nf-edit` entries (`groupApplicationNfOperationsV1`), so a retained batch holds none. This
 * owner is for the save plan that retains them and for the gate's service, which owns its input again.
 */
export function ownRetainedApplicationBatchV1(value: unknown): ApplicationBatchV1 {
  const row = exactOwnRecord(
    value,
    ["entries"],
    ["facts", "handles", "recipeWritten"],
    "retained batch",
  );
  const { operations } = ownApplicationWriteRequestV1({ operations: row.entries }, { host: true });
  if (operations.some(isApplicationNfOperationV1))
    throw new TypeError(
      "A retained batch holds its NF node operations grouped into nf-edit entries",
    );
  return Object.freeze({
    entries: operations,
    ...(row.facts === undefined ? {} : { facts: ownApplicationBatchFactsV1(row.facts) }),
    ...(row.handles === undefined ? {} : { handles: ownBatchHandles(row.handles) }),
    ...(row.recipeWritten === undefined
      ? {}
      : { recipeWritten: ownRecipeWritten(row.recipeWritten, operations.length) }),
  });
}

/** A retained batch's recipe-written entries: distinct entry indexes, ascending. */
function ownRecipeWritten(value: unknown, entries: number): readonly number[] {
  if (
    !Array.isArray(value) ||
    value.some(
      (index, at) =>
        !Number.isInteger(index) ||
        (index as number) < 0 ||
        (index as number) >= entries ||
        (at > 0 && (index as number) <= (value[at - 1] as number)),
    )
  )
    throw new TypeError("retained batch recipeWritten is not ascending entry indexes");
  return Object.freeze([...(value as number[])]);
}

/** A retained batch's placement handles, each a closed NF node handle with its occurrence. */
function ownBatchHandles(value: unknown): Readonly<Record<string, Required<NfNodeHandleV1>>> {
  const row = exactOwnRecord(
    value,
    [],
    Object.keys(value !== null && typeof value === "object" ? value : {}),
    "batch handles",
  );
  return Object.freeze(
    Object.fromEntries(
      Object.entries(row).map(([address, item]) => [
        address,
        ownApplicationNodeHandleV1(item, `batch handle ${address}`),
      ]),
    ),
  );
}

/** A closed NF node handle with its occurrence, as a retained batch or invocation keeps one. */
export function ownApplicationNodeHandleV1(item: unknown, label: string): Required<NfNodeHandleV1> {
  const handle = exactOwnRecord(item, ["kind", "path", "id", "occurrence"], [], label);
  if (
    handle.kind !== "node" ||
    typeof handle.path !== "string" ||
    typeof handle.id !== "string" ||
    !Array.isArray(handle.occurrence) ||
    !handle.occurrence.every((step) => Number.isSafeInteger(step) && step >= 0)
  )
    throw new TypeError(`${label} must be an NF node handle`);
  return Object.freeze({
    kind: "node" as const,
    path: handle.path,
    id: handle.id,
    occurrence: Object.freeze([...(handle.occurrence as number[])]),
  });
}

/** The projection facts a retained batch carries, each record and row closed. */
function ownApplicationBatchFactsV1(value: unknown): ApplicationBatchFactsV1 {
  const row = exactOwnRecord(
    value,
    [
      "modules",
      "members",
      "sites",
      "records",
      "assemblies",
      "declarations",
      "membership",
      "edges",
      "dynamic",
    ],
    [],
    "batch facts",
  );
  const text = (item: unknown, at: string): string => {
    if (typeof item !== "string") throw new TypeError(`batch facts ${at} must be text`);
    return item;
  };
  const node = (item: unknown, at: string): ApplicationNodeIdV1 => {
    if (!isApplicationNodeIdV1(item)) throw new TypeError(`batch facts ${at} must be a node id`);
    return item;
  };
  const statement = (item: unknown, at: string): number => {
    if (!Number.isSafeInteger(item) || (item as number) < 0)
      throw new TypeError(`batch facts ${at} must be a statement index`);
    return item as number;
  };
  const list = <T>(
    item: unknown,
    at: string,
    own: (entry: unknown, at: string) => T,
  ): readonly T[] => {
    if (!Array.isArray(item)) throw new TypeError(`batch facts ${at} must be a list`);
    return Object.freeze(item.map((entry, index) => own(entry, `${at}[${index}]`)));
  };
  const record = <T>(
    item: unknown,
    at: string,
    own: (entry: unknown, at: string) => T,
  ): Readonly<Record<string, T>> => {
    const owned = exactOwnRecord(
      item,
      [],
      Object.keys(item !== null && typeof item === "object" ? item : {}),
      `batch facts ${at}`,
    );
    return Object.freeze(
      Object.fromEntries(
        Object.entries(owned).map(([key, entry]) => [key, own(entry, `${at}.${key}`)]),
      ),
    );
  };
  const site = (item: unknown, at: string): ApplicationAreaTagSiteV1 => {
    const owned = exactOwnRecord(
      item,
      ["path", "nodes", "slugs"],
      ["statement", "invalid", "roots"],
      `batch facts ${at}`,
    );
    if (owned.invalid !== undefined && owned.invalid !== true)
      throw new TypeError(`batch facts ${at}.invalid must be true`);
    return Object.freeze({
      path: text(owned.path, `${at}.path`),
      ...(owned.statement === undefined
        ? {}
        : { statement: statement(owned.statement, `${at}.statement`) }),
      nodes: list(owned.nodes, `${at}.nodes`, node),
      slugs: list(owned.slugs, `${at}.slugs`, text),
      ...(owned.invalid === undefined ? {} : { invalid: true as const }),
      ...(owned.roots === undefined ? {} : { roots: list(owned.roots, `${at}.roots`, node) }),
    });
  };
  const areaRecord = (item: unknown, at: string): ApplicationAreaRecordV1 => {
    const owned = exactOwnRecord(
      item,
      ["slug"],
      ["name", "description", "parent"],
      `batch facts ${at}`,
    );
    return Object.freeze({
      slug: text(owned.slug, `${at}.slug`),
      ...Object.fromEntries(
        (["name", "description", "parent"] as const).flatMap((field) =>
          owned[field] === undefined ? [] : [[field, text(owned[field], `${at}.${field}`)]],
        ),
      ),
    });
  };
  const recordSite = (item: unknown, at: string): ApplicationAreaRecordSiteV1 => {
    const owned = exactOwnRecord(
      item,
      ["path"],
      ["slug", "record", "problem"],
      `batch facts ${at}`,
    );
    if (
      owned.problem !== undefined &&
      owned.problem !== "malformed-record" &&
      owned.problem !== "invalid-slug" &&
      owned.problem !== "duplicate-record"
    ) {
      throw new TypeError(`batch facts ${at}.problem is invalid`);
    }
    return Object.freeze({
      path: text(owned.path, `${at}.path`),
      ...(owned.slug === undefined ? {} : { slug: text(owned.slug, `${at}.slug`) }),
      ...(owned.record === undefined ? {} : { record: areaRecord(owned.record, `${at}.record`) }),
      ...(owned.problem === undefined
        ? {}
        : { problem: owned.problem as NonNullable<ApplicationAreaRecordSiteV1["problem"]> }),
    });
  };
  const declaration = (item: unknown, at: string) => {
    const owned = exactOwnRecord(item, ["path", "statement"], [], `batch facts ${at}`);
    return Object.freeze({
      path: text(owned.path, `${at}.path`),
      statement: statement(owned.statement, `${at}.statement`),
    });
  };
  const membership = (item: unknown, at: string): ApplicationMembershipV1 => {
    const owned = exactOwnRecord(item, ["area", "rule"], ["via"], `batch facts ${at}`);
    if (!(APPLICATION_MEMBERSHIP_RULES_V1 as readonly unknown[]).includes(owned.rule))
      throw new TypeError(`batch facts ${at}.rule is invalid`);
    return Object.freeze({
      area: text(owned.area, `${at}.area`),
      rule: owned.rule as ApplicationMembershipV1["rule"],
      ...(owned.via === undefined ? {} : { via: list(owned.via, `${at}.via`, node) }),
    });
  };
  const edge = (item: unknown, at: string): SourceTargetCatalogRemovalEdgeV1 => {
    const owned = exactOwnRecord(item, ["kind", "from", "to"], [], `batch facts ${at}`);
    return Object.freeze({
      kind: text(owned.kind, `${at}.kind`),
      from: text(owned.from, `${at}.from`),
      to: text(owned.to, `${at}.to`),
    });
  };
  return Object.freeze({
    modules: record(row.modules, "modules", text),
    members: record(row.members, "members", node),
    sites: list(row.sites, "sites", site),
    records: list(row.records, "records", recordSite),
    assemblies: record(row.assemblies, "assemblies", text),
    declarations: record(row.declarations, "declarations", declaration),
    membership: record(row.membership, "membership", membership),
    edges: list(row.edges, "edges", edge),
    dynamic: list(row.dynamic, "dynamic", node),
  });
}

/** Kinds whose planning reads the projection facts. */
const FACT_KINDS: ReadonlySet<string> = new Set([
  ...AREA_WRITE_KINDS,
  "area.dissolve",
  "area.delete",
  "collection.create",
  "collection.field.add",
  "instance.remove",
  "assembly.remove",
]);

/** Whether a batch of `entries` plans with projection facts: a batch of updates, `nf-edit` entries and creates without an area derives none. */
export function applicationBatchNeedsFactsV1(
  entries: readonly { readonly kind: string }[],
): boolean {
  return entries.some(
    (entry) =>
      FACT_KINDS.has(entry.kind) ||
      ((entry.kind === "instance.create" || entry.kind === "assembly.create") &&
        (entry as { readonly area?: unknown }).area !== undefined),
  );
}

/**
 * The one valid slug the `@area` lines of declaration statement `site` of `file`, or of its module
 * default, name; `null` when there is no such line; undefined when the lines name several slugs or
 * hold an invalid one, or when `file` carries no source comments to read (a module an earlier
 * entry of the batch changed without printing it).
 */
function siteAreaV1(file: NormFile, site: number | "default"): string | null | undefined {
  if (
    authenticatedSourceCommentsOf(file) === null ||
    authenticatedAuthoredSourceOccurrencesOf(file) === null ||
    authenticatedAuthoredSourceTextOf(file) === null
  )
    return undefined;
  const lines = areaBlocksOfV1(file).flatMap((block) =>
    ("attached" in block.role ? block.role.attached === site : site === "default")
      ? block.lines.tags
      : [],
  );
  if (lines.length === 0) return null;
  const slugs = new Set(
    lines.map((tag) =>
      tag.slugs.length === 1 && isApplicationAreaSlugV1(tag.slugs[0]) ? tag.slugs[0] : undefined,
    ),
  );
  const [slug] = slugs;
  return slugs.size === 1 ? slug : undefined;
}

/**
 * The area the collection declared at statement `statement` of `file` has in the batch's source
 * `files`, which an `instance.create` without `area` copies: by the projection's explicit rules in
 * their order, the tag on its declaration, else, when it is an instance root an assembly record of
 * `files` lists as a part, that assembly's area (its record module's default), else its module
 * default. A part whose assembly states no area copies none, never its own module's default; no
 * inferred area is read. Undefined: none, or lines that name several slugs or are not read.
 */
export function applicationCollectionAreaV1(
  files: readonly NormFile[],
  file: NormFile,
  statement: number,
): string | undefined {
  const own = siteAreaV1(file, statement);
  if (own !== null) return own;
  const marker = instanceMetadataV1(moduleStatements(file.nf)[statement]!);
  if (marker !== undefined && Instance.is(marker)) {
    const id = Instance.id(marker);
    for (const other of files) {
      let record: AssemblyRecordV1 | undefined;
      try {
        record = assemblyRecordOfModuleV1(other.nf);
      } catch {
        // A malformed record is the catalog's to refuse; no area is read past it.
        return undefined;
      }
      if (record !== undefined && Object.values(record.parts).some((part) => part.instance === id))
        return siteAreaV1(other, "default") ?? undefined;
    }
  }
  return siteAreaV1(file, "default") ?? undefined;
}

/**
 * What a write takes on a project, every entry kind (a `recipe.expand` the coordinator expands
 * first, NF node operations it groups into `nf-edit` entries, refactor entries it lowers to
 * `nf-refactor` entries), or a program. A program has no addresses, so it takes no NF node
 * operation (each names its nodes by address) and no refactor entry; a host edits its elements
 * with `nf-edit` entries. `application_write` narrows a program further, to one routed entry,
 * before this check.
 */
const SUPPORTED: Readonly<Record<"project" | "program", ReadonlySet<string>>> = Object.freeze({
  project: new Set([...APPLICATION_OPERATION_KINDS_V1, "app.update", "nf-edit", "nf-refactor"]),
  program: new Set(["instance.update", "assembly.update", "nf-edit"]),
});
type Loose = { readonly [key: string]: unknown };
/** The objects among the values of a map or list. */
const rows = (value: unknown): readonly Loose[] =>
  value !== null && typeof value === "object"
    ? Object.values(value).filter(
        (item): item is Loose => item !== null && typeof item === "object",
      )
    : [];
/** A fill map holding a reference as a fill value, at any depth of its child templates; slot names are never references. */
export const applicationFillsHoldRefV1 = (fills: unknown): boolean =>
  rows(fills).some(
    (fill) =>
      isApplicationRefV1(fill) ||
      (fill.kind === "child-template" && applicationFillsHoldRefV1(fill.fills)) ||
      (fill.kind === "child-list" &&
        rows(fill.items).some((item) => applicationFillsHoldRefV1(item.fills))),
  );
/** A placement into what an earlier entry creates: a JSX parent or an existing module by reference. */
export const applicationPlacementHoldsRefV1 = (placement: unknown): boolean =>
  rows([placement]).some((row) => isApplicationRefV1(row.parent) || isApplicationRefV1(row.module));
/** A reference at a position the contract admits one (`mapApplicationEntryRefsV1`). */
export const applicationEntryHoldsRefV1 = (operation: ApplicationOperationV1): boolean => {
  let held = false;
  mapApplicationEntryRefsV1(operation, "operation", (ref) => {
    held = true;
    return ref;
  });
  return held;
};
/**
 * Whether `operations` are all ones `by` plans; otherwise KST_SOURCE_REQUEST_INVALID `unsupported-operation` naming
 * the first other entry by `index`. A project takes every entry; a program takes updates and
 * `nf-edit` entries, without references, and never a recipe. The one place this refusal is made.
 */
export function applicationSupportedEntriesV1(
  operations: readonly ApplicationOperationV1[],
  by: keyof typeof SUPPORTED,
):
  | { readonly kind: "supported" }
  | {
      readonly kind: "refused";
      readonly index: number;
      readonly diagnostics: readonly GateDiagnostic[];
    } {
  const supported = SUPPORTED[by];
  const why = (operation: ApplicationOperationV1, index: number): string | undefined => {
    if (!supported.has(operation.kind))
      return isApplicationNfOperationV1(operation)
        ? `${operation.kind} is not supported on a program: change a program's source with source_edit`
        : `${operation.kind} is not supported on a program`;
    if (operation.kind === "nf-edit") return undefined;
    return by === "program" && applicationEntryHoldsRefV1(operation)
      ? `operations[${index}] names what an earlier entry creates; a program takes no references`
      : undefined;
  };
  for (const [index, operation] of operations.entries()) {
    const message = why(operation, index);
    if (message === undefined) continue;
    const { code, fault, repair } = applicationWriteRequestShapeErrorV1(
      message,
      `operations[${index}]`,
      undefined,
      index,
    ) as Error & GateDiagnostic;
    return {
      kind: "refused",
      index,
      diagnostics: [
        {
          code,
          fault,
          message,
          repair: {
            id: repair!.id,
            params: { ...repair!.params, reason: "unsupported-operation" },
          },
        },
      ],
    };
  }
  return { kind: "supported" };
}

const NF_NODE_KINDS: ReadonlySet<string> = new Set(SOURCE_TARGET_NF_NODE_OPERATION_KINDS_V1);
/** Whether `entry` is one NF node operation (flat form), which the coordinator groups into `nf-edit` entries. */
export function isApplicationNfOperationV1(entry: {
  readonly kind: string;
}): entry is ApplicationNfOperationV1 {
  return NF_NODE_KINDS.has(entry.kind);
}

/**
 * A batch's NF node operations grouped into the host `nf-edit` entries the planner takes, once
 * the coordinator has resolved their addresses to node handles. The element operations (`jsx.property.set`, `jsx.property.remove`, `jsx.content.set`)
 * naming one element by module, node id and occurrence become one element edit, in request order,
 * at the place of the first of them; each `jsx.remove`, `jsx.move` and `expression.replace`
 * becomes its own edit. Every other entry keeps its place, its references renumbered. Element
 * operations of one edit carry one `scope`; the first that differs refuses KST_SOURCE_REQUEST_INVALID
 * `request-shape` at its `scope`, naming the edit's first operation too. NF node operations take
 * no references, so a reference to one names its edit and refuses at planning as any reference
 * to an entry that creates nothing does.
 *
 * `origins` names each entry's request entry (a batch with a `recipe.expand`); the result's
 * origins name each planned entry's, and a group's lists its other operations' request indexes in
 * `grouped`. Without a group of two or more and without `origins`, the planned entries are the
 * request's one for one, and no origins are returned. An operation a recipe wrote is never grouped.
 */
export function groupApplicationNfOperationsV1(
  entries: readonly ApplicationOperationV1[],
  origins?: readonly ApplicationBatchOriginV1[],
):
  | {
      readonly kind: "grouped";
      readonly entries: readonly ApplicationOperationV1[];
      readonly origins?: readonly ApplicationBatchOriginV1[];
    }
  | {
      readonly kind: "refused";
      readonly indexes: readonly number[];
      readonly diagnostics: readonly GateDiagnostic[];
    } {
  const request = (index: number) => origins?.[index]?.index ?? index;
  type Group = {
    readonly at: number;
    readonly operations: SourceTargetNfNodeOperationV1[];
    readonly scope: "all" | undefined;
    readonly members: number[];
  };
  const planned: (ApplicationOperationV1 | Group)[] = [];
  const plannedOrigins: ApplicationBatchOriginV1[] = [];
  /** Each entry's planned index. */
  const placed: number[] = [];
  const elements = new Map<string, Group>();
  let merged = false;
  for (const [index, entry] of entries.entries()) {
    if (!isApplicationNfOperationV1(entry)) {
      placed.push(planned.length);
      planned.push(
        mapApplicationEntryRefsV1(entry, `operations[${index}]`, (ref) => ({
          ...ref,
          ref: placed[ref.ref]!,
        })),
      );
      plannedOrigins.push(origins?.[index] ?? { index });
      continue;
    }
    const { scope, ...operation } = entry;
    if (
      typeof operation.target === "string" ||
      ("parent" in operation && typeof operation.parent === "string") ||
      ("placement" in operation &&
        "sibling" in operation.placement &&
        typeof operation.placement.sibling === "string")
    ) {
      throw new TypeError(
        "NF node operations are grouped once their addresses resolve to node handles",
      );
    }
    const handle = operation.target as Required<NfNodeHandleV1>;
    const key = JSON.stringify([handle.path, handle.id, handle.occurrence]);
    const recipe = origins?.[index] !== undefined && "key" in origins[index]!;
    const group =
      SOURCE_TARGET_NF_ELEMENT_OPERATION_KINDS_V1.has(operation.kind) && !recipe
        ? elements.get(key)
        : undefined;
    if (group !== undefined) {
      if (group.scope !== scope) {
        const first = request(group.members[0]!),
          at = request(index);
        const message =
          `operations[${first}] and operations[${at}] edit one element, so they save as one edit, and give different scopes; ` +
          'give both scope "all" or neither';
        const { code, fault, repair } = applicationWriteRequestShapeErrorV1(
          message,
          `operations[${at}].scope`,
          '"all" on every operation of the element, or on none',
          at,
        ) as Error & GateDiagnostic;
        return {
          kind: "refused",
          indexes: [first, at],
          diagnostics: [{ code, fault, message, repair: repair! }],
        };
      }
      group.operations.push(operation as SourceTargetNfNodeOperationV1);
      group.members.push(index);
      placed.push(group.at);
      merged = true;
      continue;
    }
    const made: Group = {
      at: planned.length,
      operations: [operation as SourceTargetNfNodeOperationV1],
      scope,
      members: [index],
    };
    if (SOURCE_TARGET_NF_ELEMENT_OPERATION_KINDS_V1.has(operation.kind) && !recipe)
      elements.set(key, made);
    placed.push(made.at);
    planned.push(made);
    plannedOrigins.push(origins?.[index] ?? { index });
  }
  const out = planned.map((row): ApplicationOperationV1 =>
    "kind" in row
      ? row
      : Object.freeze({
          kind: "nf-edit" as const,
          nfEdit: Object.freeze({
            operations: Object.freeze(row.operations),
            ...(row.scope === undefined ? {} : { scope: row.scope }),
          }),
        }),
  );
  if (!merged && origins === undefined) return { kind: "grouped", entries: out };
  return {
    kind: "grouped",
    entries: out,
    origins: planned.map((row, at) =>
      "kind" in row || row.members.length === 1
        ? plannedOrigins[at]!
        : { index: request(row.members[0]!), grouped: row.members.slice(1).map(request) },
    ),
  };
}

/** Whether `entry` is an area or member entry, which lowering takes. */
export function isApplicationAreaWriteV1(entry: {
  readonly kind: string;
}): entry is ApplicationAreaWriteOperationV1 {
  return AREA_WRITE_KINDS.has(entry.kind);
}

export type ApplicationWriteLoweringV1 =
  | {
      readonly kind: "lowered";
      readonly operations: readonly NfOperationV1[];
      readonly entries: readonly number[];
      readonly lowered: readonly ApplicationWriteLoweredEntryV1[];
      /** The area each create writes, by its batch index, once the entries after it renamed or dissolved its slug; undefined: none. */
      readonly creates: ReadonlyMap<number, string | undefined>;
    }
  | { readonly kind: "refused"; readonly diagnostics: readonly GateDiagnostic[] };

/** One tag site of the model: an attached site (`statement`) or a module default. */
interface Site {
  readonly path: string;
  readonly statement?: number;
  slugs: string[];
  invalid: boolean;
  /** It names areas: a declaration's own tag or a module default, not only an instance member's tag. */
  readonly names: boolean;
  /** The nodes an attached tag applies to; the instance roots of the members it is attached to. */
  readonly nodes: readonly string[];
  readonly roots: readonly string[];
  /** The batch index of the create whose new root or assembly module the planner tags; its tag is written by the create, not here. */
  readonly create?: number;
}

class Refusal extends Error {
  constructor(readonly diagnostic: GateDiagnostic) {
    super(diagnostic.message);
  }
}

const areaId = (slug: string) => formatApplicationNodeIdV1({ form: "area", slug });
/** The default record module. */
const defaultRecordPath = (slug: string) => `src/areas/${slug}.area.ts`;
const siteKey = (path: string, statement?: number) =>
  statement === undefined ? path : `${path}\0${statement}`;
const recordGood = (record: ApplicationAreaRecordSiteV1) =>
  record.record !== undefined &&
  (record.problem === undefined || record.problem === "duplicate-record");

/**
 * Lowers the area and member `entries` of a batch, each with its index in the batch, in order,
 * against `facts`, the projection facts of the basis whose NF is `basis`. `lowered[i]` and the
 * indexes in `entries` follow `entries`. A refusal names its entry's batch index in
 * `repair.params.index`: KST_SOURCE_REQUEST_INVALID `request-shape` for an instance member target (naming its root),
 * KST_SOURCE_TARGET_NOT_FOUND `missing-target` for an unknown node, module or area, KST_SOURCE_OPERATION_INAPPLICABLE for an entry the state
 * before it cannot take. An entry with nothing to do lowers to no operation.
 *
 * `area.dissolve` retags every site naming the slug to its record's
 * parent, or untags it without one; a site naming other slugs too, or holding an invalid `@area`
 * line, refuses as a rename does. Child records take the parent. The record goes, and its module
 * with it when the basis module holds nothing else and no earlier entry edits it.
 */
export function lowerApplicationWriteV1(
  facts: ApplicationBatchFactsV1,
  basis: readonly NormFile[],
  entries: readonly {
    readonly index: number;
    readonly operation: ApplicationAreaWriteOperationV1 | ApplicationCreateAreaV1;
  }[],
): ApplicationWriteLoweringV1 {
  const sites = new Map<string, Site>();
  for (const row of facts.sites) {
    sites.set(siteKey(row.path, row.statement), {
      path: row.path,
      ...(row.statement === undefined ? {} : { statement: row.statement }),
      slugs: [...row.slugs],
      invalid: row.invalid === true,
      names: row.statement === undefined || row.nodes.length > 0,
      nodes: row.nodes,
      roots: row.roots ?? [],
    });
  }
  const records: ApplicationAreaRecordSiteV1[] = facts.records.map((record) => ({ ...record }));
  const modules = new Set(basis.map((file) => file.path));
  const files = new Map(basis.map((file) => [file.path, file]));

  const exists = (slug: string) =>
    [...sites.values()].some((site) => site.names && site.slugs.includes(slug)) ||
    records.some((record) => record.slug === slug && recordGood(record));
  const parentOf = (slug: string) =>
    records.find((record) => record.slug === slug && record.problem === undefined)?.record?.parent;
  /** `parent` names `slug` or one of its descendants: the parent chain from `parent` reaches `slug`. */
  const cycles = (slug: string, parent: string) => {
    const seen = new Set<string>();
    for (
      let at: string | undefined = parent;
      at !== undefined && !seen.has(at);
      at = parentOf(at)
    ) {
      if (at === slug) return true;
      seen.add(at);
    }
    return false;
  };

  const ops: NfOperationV1[] = [];
  const indexes: number[] = [];
  const lowered: ApplicationWriteLoweredEntryV1[] = [];
  let index = 0;
  const emit = (operation: NfOperationV1) => {
    ops.push(operation);
    indexes.push(index);
  };
  const refuse = (kind: string, detail: string): never => {
    throw new Refusal({
      code: "KST_SOURCE_OPERATION_INAPPLICABLE",
      fault: "user",
      message: detail,
      repair: {
        id: "fix-source-operation",
        params: { index, operation: kind, reason: "target", detail },
      },
    });
  };
  const missing = (target: string, message: string): never => {
    throw new Refusal({
      code: "KST_SOURCE_TARGET_NOT_FOUND",
      fault: "user",
      message,
      repair: {
        id: "reread-source-basis",
        params: { component: "application_write", reason: "missing-target", target, index },
      },
    });
  };
  const module = (path: string): NfModuleRefV1 => ({ kind: "module", path });
  const handle = (path: string, statement: number): NfNodeHandleV1 => {
    const file = files.get(path);
    const node = file === undefined ? undefined : moduleStatements(file.nf)[statement];
    if (node === undefined)
      throw new TypeError(`${path} has no statement ${statement} the projection read`);
    return { kind: "node", path, id: node.id, occurrence: [statement] };
  };
  const siteTarget = (site: { readonly path: string; readonly statement?: number }) =>
    site.statement === undefined ? module(site.path) : handle(site.path, site.statement);
  const siteName = (site: Site) =>
    site.statement === undefined
      ? `the module default of ${site.path}`
      : site.nodes.length > 0
        ? `the tag on ${site.nodes.join(", ")}`
        : site.roots.length > 0
          ? `the tag on a member of template instance ${site.roots.join(", ")} in ${site.path}`
          : `the tag on statement ${site.statement} of ${site.path}`;
  /** How a site's tag is fixed: member.move on a node or module default; an instance member's tag only by hand. */
  const fixSite = (site: Site) =>
    !site.names
      ? "edit it by hand first"
      : site.statement === undefined
        ? `resolve it with member.move on module ${applicationModuleStemV1(site.path)} first`
        : `resolve it with member.move on ${site.nodes[0]} first`;
  /** Writes `record` to `path`, creating the module first when neither the basis nor an earlier entry has it. */
  const writeRecord = (path: string, record: NfAreaRecordV1, replaces?: string) => {
    if (!modules.has(path)) {
      emit({ kind: "module.create", path });
      modules.add(path);
    }
    emit({
      kind: "area.record.set",
      module: module(path),
      record,
      ...(replaces === undefined ? {} : { replaces }),
    });
  };

  /** A site whose one tag a rename or dissolve rewrites: one that names other slugs too is a conflict it must not settle, and an invalid `@area` line would be lost. */
  const settled = (kind: string, site: Site, what: string) => {
    if (site.slugs.length > 1)
      refuse(kind, `${siteName(site)} names areas ${site.slugs.join(", ")}; ${fixSite(site)}`);
    if (site.invalid)
      refuse(
        kind,
        `${siteName(site)} also has an @area line that names no one valid slug, which ${what} would drop; ${fixSite(site)}`,
      );
  };
  /** An area edit refuses on any record problem: a malformed, invalid or duplicated record naming the slug. */
  const recordsSound = (kind: string, area: string) => {
    const unsafe = records.filter((record) => record.slug === area && record.problem !== undefined);
    if (unsafe.length > 0) {
      refuse(
        kind,
        `area ${area}'s records in ${[...new Set(unsafe.map((record) => record.path))].join(", ")} are malformed, invalid or duplicated; edit them by hand first`,
      );
    }
  };
  /** Whether an operation emitted so far writes module `path`. */
  const written = (path: string) =>
    ops.some((row) => {
      const refs = row as {
        readonly module?: { readonly path?: string };
        readonly target?: { readonly path?: string };
      };
      return (
        refs.module?.path === path ||
        refs.target?.path === path ||
        (row.kind === "module.create" && row.path === path)
      );
    });

  /** A member entry's target: where its tag lives, and what its result reads. */
  const memberTarget = (
    operation: Extract<
      ApplicationAreaWriteOperationV1,
      { kind: "member.tag" | "member.untag" | "member.move" }
    >,
  ) => {
    if ("module" in operation) {
      const path = facts.modules[operation.module];
      if (path === undefined)
        return missing(
          operation.module,
          `No module of this basis has the stem ${operation.module}`,
        );
      return { path, member: { path } as const };
    }
    const node = operation.node;
    const parts = parseApplicationNodeIdV1(node)!;
    if (parts.form === "assembly") {
      const path = facts.assemblies[node];
      if (path === undefined) return missing(node, `No assembly of this basis has the id ${node}`);
      return { path, member: { node } };
    }
    const root = facts.members[node];
    if (root !== undefined) {
      const { message, code, fault, repair } = applicationWriteRequestShapeErrorV1(
        `${node} is a member of template instance root ${root}, ` +
          `whose area its members take; tag ${root}`,
        `operations[${index}].node`,
        root,
      ) as Error & GateDiagnostic;
      throw new Refusal({
        code,
        fault,
        message,
        repair: { id: repair!.id, params: { ...repair!.params, index } },
      });
    }
    const declaration = facts.declarations[node];
    if (declaration === undefined)
      return missing(node, `No declaration or collection node of this basis has the id ${node}`);
    // A statement declaring several names (`export const { p, q } = …`) holds one tag for all of them.
    const siblings = Object.entries(facts.declarations)
      .filter(
        ([id, at]) =>
          id !== node && at.path === declaration.path && at.statement === declaration.statement,
      )
      .map(([id]) => id)
      .sort();
    return { path: declaration.path, statement: declaration.statement, member: { node }, siblings };
  };

  try {
    for (const entry of entries) {
      const { operation } = entry;
      index = entry.index;
      const before = ops.length;
      const created: string[] = [];
      const areas: string[] = [];
      const paths: string[] = [];
      let renamed: ApplicationWriteLoweredEntryV1["renamed"];
      let member: ApplicationWriteLoweredEntryV1["member"];
      if (operation.kind === "create") {
        // The create tags its own new root or assembly module, which the planner names; later entries see the slug name an area.
        areas.push(operation.area);
        if (!exists(operation.area)) created.push(operation.area);
        sites.set(`\0create\0${index}`, {
          path: "",
          slugs: [operation.area],
          invalid: false,
          names: true,
          nodes: [],
          roots: [],
          create: index,
        });
      } else if (
        operation.kind === "member.tag" ||
        operation.kind === "member.move" ||
        operation.kind === "member.untag"
      ) {
        const target = memberTarget(operation);
        member = target.member;
        paths.push(target.path);
        const key = siteKey(target.path, target.statement);
        const site = sites.get(key);
        const node = "node" in target.member ? (target.member.node as string) : undefined;
        const shared = () => {
          const siblings = "siblings" in target ? (target.siblings ?? []) : [];
          if (siblings.length > 0) {
            refuse(
              operation.kind,
              `${node} is declared in one statement with ${siblings.join(", ")}, ` +
                "and a tag on it would apply to them too; split the declaration by hand first",
            );
          }
        };
        const name =
          site !== undefined
            ? siteName(site)
            : node !== undefined && "statement" in target
              ? `the tag on ${node}`
              : `the module default of ${target.path}`;
        if (operation.kind === "member.untag") {
          if (site !== undefined) {
            shared();
            areas.push(...site.slugs);
            emit({ kind: "jsdoc.tag.remove", target: siteTarget(target), tag: "area" });
            sites.delete(key);
          }
        } else {
          const area = operation.area;
          areas.push(area, ...(site?.slugs ?? []));
          const current = site?.slugs ?? [];
          if (operation.kind === "member.tag" && current.some((slug) => slug !== area)) {
            refuse(
              operation.kind,
              `${name} names area ${current.join(", ")}; member.move moves it to ${area}`,
            );
          }
          if (operation.kind === "member.move" && current.length === 0) {
            refuse(operation.kind, `${name} has no valid @area tag to move; member.tag tags it`);
          }
          if (!(current.length === 1 && current[0] === area && site?.invalid !== true)) {
            shared();
            if (!exists(area)) created.push(area);
            emit({ kind: "jsdoc.tag.set", target: siteTarget(target), tag: "area", value: area });
            sites.set(key, {
              path: target.path,
              ...(target.statement === undefined ? {} : { statement: target.statement }),
              slugs: [area],
              invalid: false,
              names: true,
              nodes: site?.nodes ?? (node === undefined ? [] : [node]),
              roots: site?.roots ?? [],
            });
          }
        }
      } else if (operation.kind === "area.create") {
        const { slug } = operation;
        areas.push(slug);
        const held = records.filter((record) => record.slug === slug);
        if (held.length > 0)
          refuse(
            operation.kind,
            `area ${slug} already has a record in ${[...new Set(held.map((record) => record.path))].join(", ")}; area.update changes it`,
          );
        if (operation.parent !== undefined && cycles(slug, operation.parent))
          refuse(
            operation.kind,
            `parent ${operation.parent} would make area ${slug} its own ancestor`,
          );
        const record: ApplicationAreaRecordV1 = {
          slug,
          ...(operation.name === undefined ? {} : { name: operation.name }),
          ...(operation.description === undefined ? {} : { description: operation.description }),
          ...(operation.parent === undefined ? {} : { parent: operation.parent }),
        };
        const path = operation.path ?? defaultRecordPath(slug);
        if (!exists(slug)) created.push(slug);
        writeRecord(path, record);
        records.push({ path, slug, record });
        paths.push(path);
      } else if (operation.kind === "area.dissolve") {
        const { area } = operation;
        areas.push(area);
        if (!exists(area)) missing(areaId(area), `No area of this basis has the slug ${area}`);
        recordsSound(operation.kind, area);
        const own = records.find(
          (record) =>
            record.slug === area && record.problem === undefined && record.record !== undefined,
        );
        const parent = own?.record?.parent;
        if (parent !== undefined) areas.push(parent);
        // Its code stays: each site naming it takes the parent, or loses its tag.
        for (const [key, site] of [...sites].filter(([, row]) => row.slugs.includes(area))) {
          settled(operation.kind, site, "a dissolve");
          if (parent !== undefined) site.slugs = [parent];
          else if (site.create !== undefined) site.slugs = [];
          else sites.delete(key);
          if (site.create !== undefined) continue;
          emit(
            parent === undefined
              ? { kind: "jsdoc.tag.remove", target: siteTarget(site), tag: "area" }
              : { kind: "jsdoc.tag.set", target: siteTarget(site), tag: "area", value: parent },
          );
          paths.push(site.path);
        }
        for (const [position, child] of records.entries()) {
          if (child === own || child.record?.parent !== area || !recordGood(child)) continue;
          const { parent: _parent, ...rest } = child.record;
          const record: ApplicationAreaRecordV1 = parent === undefined ? rest : { ...rest, parent };
          emit({
            kind: "area.record.set",
            module: module(child.path),
            record,
            replaces: child.record.slug,
          });
          records[position] = { ...child, record };
          paths.push(child.path);
        }
        if (own !== undefined) {
          const file = files.get(own.path);
          // The basis module holds nothing but the record's block, which goes whole: no code, no other comment, no other record, and no earlier edit.
          const empty =
            file !== undefined &&
            moduleStatements(file.nf).length === 0 &&
            !written(own.path) &&
            !records.some((record) => record !== own && record.path === own.path) &&
            file.sourceComments?.rows.every(
              (row) => withoutAreaRecordsV1(row.text, new Set([area])) === null,
            ) === true;
          emit({ kind: "area.record.remove", module: module(own.path), slug: area });
          if (empty) {
            emit({ kind: "module.remove", path: own.path });
            modules.delete(own.path);
          }
          records.splice(records.indexOf(own), 1);
          paths.push(own.path);
        }
      } else {
        const { area } = operation;
        areas.push(area);
        if (!exists(area)) missing(areaId(area), `No area of this basis has the slug ${area}`);
        recordsSound(operation.kind, area);
        const own = records.find(
          (record) =>
            record.slug === area && record.problem === undefined && record.record !== undefined,
        );
        const slug =
          operation.slug !== undefined && operation.slug !== area ? operation.slug : undefined;
        if (slug !== undefined && exists(slug))
          refuse(operation.kind, `area ${slug} already exists; merging areas is not an operation`);
        const resulting = slug ?? area;
        if (slug !== undefined) areas.push(slug);
        if (
          typeof operation.parent === "string" &&
          (operation.parent === area ||
            operation.parent === resulting ||
            cycles(area, operation.parent))
        ) {
          refuse(
            operation.kind,
            `parent ${operation.parent} would make area ${resulting} its own ancestor`,
          );
        }
        const base = own?.record ?? { slug: area };
        const field = (name: "name" | "description" | "parent") => {
          const given = operation[name];
          const value = given === undefined ? base[name] : (given ?? undefined);
          return value === undefined ? {} : { [name]: value };
        };
        const next: ApplicationAreaRecordV1 = {
          slug: resulting,
          ...field("name"),
          ...field("description"),
          ...field("parent"),
        };
        if (slug !== undefined) {
          // Every site naming the old slug moves to the new one. A site that names others too is a conflict a rename must not
          // settle, and one with an invalid @area line would lose that line.
          for (const site of [...sites.values()].filter((row) => row.slugs.includes(area))) {
            settled(operation.kind, site, "a rename");
            site.slugs = [slug];
            if (site.create !== undefined) continue;
            emit({ kind: "jsdoc.tag.set", target: siteTarget(site), tag: "area", value: slug });
            paths.push(site.path);
          }
          for (const [position, child] of records.entries()) {
            if (child === own || child.record?.parent !== area || !recordGood(child)) continue;
            const record = { ...child.record, parent: slug };
            emit({
              kind: "area.record.set",
              module: module(child.path),
              record,
              replaces: child.record.slug,
            });
            records[position] = { ...child, record };
            paths.push(child.path);
          }
          renamed = { from: area, to: slug };
        }
        const same = (left: ApplicationAreaRecordV1, right: ApplicationAreaRecordV1) =>
          left.slug === right.slug &&
          left.name === right.name &&
          left.description === right.description &&
          left.parent === right.parent;
        if (own !== undefined) {
          if (!same(own.record!, next)) {
            emit({
              kind: "area.record.set",
              module: module(own.path),
              record: next,
              replaces: area,
            });
            records[records.indexOf(own)] = { ...own, slug: resulting, record: next };
            paths.push(own.path);
          }
        } else if (
          next.name !== undefined ||
          next.description !== undefined ||
          next.parent !== undefined
        ) {
          // An implied area gets its record where area.create would write it.
          const path = defaultRecordPath(resulting);
          writeRecord(path, next);
          records.push({ path, slug: resulting, record: next });
          paths.push(path);
        }
      }
      lowered.push({
        changed: ops.length > before,
        created,
        ...(renamed === undefined ? {} : { renamed }),
        ...(member === undefined ? {} : { member }),
        areas: [...new Set(areas)],
        paths: [...new Set(paths)],
      });
    }
  } catch (error) {
    if (error instanceof Refusal) return { kind: "refused", diagnostics: [error.diagnostic] };
    throw error;
  }
  const creates = new Map(
    [...sites.values()].flatMap((site) =>
      site.create === undefined ? [] : [[site.create, site.slugs[0]] as const],
    ),
  );
  return { kind: "lowered", operations: ops, entries: indexes, lowered, creates };
}

/**
 * What one batch entry did, as an invocation keeps it for its saved result:
 * whether it changed a module, an assembly update's dropped overrides, an area or member
 * entry's lowering, a removal's report, and what a create made.
 */
export interface ApplicationBatchEntryOutcomeV1 {
  readonly changed: boolean;
  readonly dropped?: Readonly<Record<string, readonly string[]>>;
  /** The diverged instances an update merged with their hand edits (`ApplicationMergedInstanceV1`). */
  readonly merged?: readonly ApplicationMergedInstanceV1[];
  /** The recorded children an update's sent child lists left out, which it removed: its saved result's KST_TEMPLATE_CHILDREN_REMOVED. */
  readonly removedChildren?: readonly CatalogRemovedChildrenV1[];
  /** The cards lists a create or update sent columns to whose headers the cards hide: its saved result's KST_RECORD_LIST_CARD_HEADER_HIDDEN. */
  readonly cardHeaders?: readonly CardHiddenHeadersV1[];
  /** The recorded field lists it left out fields of that the collection no longer declares: its saved result's KST_TEMPLATE_STALE_FIELDS_DROPPED. */
  readonly stale?: readonly CatalogStaleFieldsV1[];
  /** The fields it put back in a declaration a source edit removed them from: its saved result's KST_TEMPLATE_REMOVED_FIELDS_RESTORED. */
  readonly restored?: readonly CatalogRestoredFieldsRowV1[];
  readonly area?: ApplicationWriteLoweredEntryV1;
  /**
   * The slug an `instance.create` without `area` copied from its collections and tagged its new
   * root with, in place of `area`. The result reports it as `{area, rule: "tag"}` without reading
   * the saved projection: the root carries exactly that one own tag, and an own tag decides a
   * declaration's membership first. So no area diagnostics are reported for it.
   */
  readonly copiedArea?: string;
  readonly removal?: SourceTargetCatalogRemovalV1;
  readonly collection?: string;
  readonly instance?: ApplicationCreatedInstanceV1;
  /** An `instance.create`'s declaration name (the component to render) and the children its template placed separately. */
  readonly name?: string;
  readonly declared?: readonly {
    readonly slot: string;
    readonly name: string;
    readonly key: string;
  }[];
  /** A changed create's slots were covered and its batch verified trusted. */
  readonly covered?: boolean;
  readonly assembly?: ApplicationCreatedAssemblyV1;
  /**
   * A refactor entry's node ids: the declaration node a
   * `rename` of a module declaration replaced and the one it is now, or the component node a
   * `component.extract` made.
   */
  readonly refactor?: Readonly<{
    renamed?: Readonly<{ from: ApplicationNodeIdV1; to: ApplicationNodeIdV1 }>;
    created?: ApplicationNodeIdV1;
  }>;
  /** A changed `jsx.move`'s element in the saved candidate, which its result's address is read from. */
  readonly moved?: Required<NfNodeHandleV1>;
  /** The full paths of the static pages a create added that no navigation links. */
  readonly unlinked?: readonly string[];
  /** Why no navigation took each of them, by full path. */
  readonly unlinkedReason?: Readonly<Record<string, ApplicationUnlinkedReasonV1>>;
  /** A batched `app.update`'s contrast pairs under 4.5:1, which its saved result notes. */
  readonly lowContrast?: readonly AppLowContrastV1[];
  /** An `existing-module` instance create whose component nothing in its module names. */
  readonly unrendered?: true;
  /** A `collection.field.add`'s report of every place of its collection. */
  readonly places?: readonly ApplicationFieldPlaceV1[];
  /** A changed `collection.field.add`'s column headers, which its saved result notes. */
  readonly headers?: ApplicationFieldHeadersV1;
  /** The enum values a changed `collection.field.add`'s rename gave one value, which its saved result notes. */
  readonly enumMerges?: EnumValuesMergedV1;
  /** A host `assembly.update`'s report of each part its `replan` names. */
  readonly replanned?: readonly ApplicationReplannedPartV1[];
  /** A host `instance.update` with `conflicts: "skip"` that could not keep the hand edits: its refusal. */
  readonly blocked?: { readonly code: string; readonly message: string };
  /**
   * The planner's KST_APPLICATION_WRITE_REWRITTEN rows of the entry (an enum value left out
   * unnamed); the write's `rewrites` take them, and no invocation keeps them on the entry.
   */
  readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
}

/**
 * The column headers a field add gave its new fields in the lists it wrote or its owning assembly
 * labels (KST_FIELD_ADD_COLUMN_HEADER): each field's header and the placeholder its writes hold,
 * and the writes (`assembly.update` of a labels parameter, `instance.update` of a list's columns)
 * that set them once each placeholder is replaced.
 */
export interface ApplicationFieldHeadersV1 {
  readonly fields: readonly {
    readonly name: string;
    readonly header: string;
    readonly placeholder: string;
  }[];
  readonly writes: readonly JsonValue[];
}

/**
 * KST_FIELD_ADD_COLUMN_HEADER for a saved field add's `headers`: the header each new field's column
 * got, and the writes that change it, to send when the request names other header text.
 */
export function applicationFieldHeaderNoticeV1(headers: ApplicationFieldHeadersV1): GateDiagnostic {
  const { fields, writes } = headers;
  const one = fields.length === 1;
  const list = (items: readonly string[], conjunction = "and") =>
    items.length <= 2
      ? items.join(` ${conjunction} `)
      : `${items.slice(0, -1).join(", ")} ${conjunction} ${items[items.length - 1]}`;
  const sending =
    writes.length === 1 ? "this operation and send it" : "these operations and send them";
  const names = list(fields.map((field) => field.name));
  const given = list(fields.map((field) => JSON.stringify(field.header)));
  const placeholders = list(fields.map((field) => field.placeholder));
  return {
    code: "KST_FIELD_ADD_COLUMN_HEADER",
    fault: "user",
    message: [
      `Saved. The new ${one ? "field" : "fields"} ${names} got the column ${one ? "header" : "headers"} ${given}.`,
      one
        ? `If the request asks for a different header, replace ${placeholders} with that text in ${sending} in one application_write:`
        : `If the request asks for different headers, replace ${placeholders} in ${writes.length === 1 ? "this operation" : "these operations"} with the headers it asks for, keeping ${list(
            fields.map((field) => JSON.stringify(field.header)),
            "or",
          )} for a field it gives no header, and send ${writes.length === 1 ? "it" : "them"} in one application_write:`,
      ...writes.map((write) => JSON.stringify(write)),
      `If the request names no header, leave ${one ? "it" : "them"}.`,
      `Check: every ${one ? fields[0]!.placeholder : "placeholder"} holds ${one ? "the request's text" : "a header text"}, and the result's status is "saved".`,
    ].join("\n"),
    repair: {
      id: "set-column-header",
      params: {
        fields: fields.map((field) => field.name),
        writes: [...writes],
      },
    },
  };
}

/** Whether `value` is a field add's `headers` (`ApplicationFieldHeadersV1`). */
export function applicationFieldHeadersFitV1(value: unknown): boolean {
  const text = (item: unknown) => typeof item === "string" && item !== "";
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Readonly<Record<string, unknown>>;
  return (
    Object.keys(row).sort().join(",") === "fields,writes" &&
    Array.isArray(row.fields) &&
    row.fields.length > 0 &&
    row.fields.every(
      (field: unknown) =>
        field !== null &&
        typeof field === "object" &&
        Object.keys(field).sort().join(",") === "header,name,placeholder" &&
        text((field as Readonly<Record<string, unknown>>).name) &&
        text((field as Readonly<Record<string, unknown>>).header) &&
        text((field as Readonly<Record<string, unknown>>).placeholder),
    ) &&
    Array.isArray(row.writes) &&
    row.writes.length > 0 &&
    row.writes.every(
      (write: unknown) =>
        write !== null &&
        typeof write === "object" &&
        ((write as Readonly<Record<string, unknown>>).kind === "assembly.update" ||
          (write as Readonly<Record<string, unknown>>).kind === "instance.update"),
    )
  );
}

/**
 * What a refactor entry's result names once it changed the source (`ApplicationBatchEntryOutcomeV1`
 * `refactor`): for a `rename` of a `decl:` node (not of a parameter or prop) the old and the new
 * id of the binding it renamed, and for a `component.extract` the new component's id in its
 * destination module. Undefined for every other refactor: a collection keeps its name, and a
 * component-local declaration or a parameter is no node.
 */
export function applicationRefactorOutcomeV1(
  operation: ApplicationRefactorOperationV1,
): ApplicationBatchEntryOutcomeV1["refactor"] {
  if (operation.kind === "component.extract") {
    const stem = applicationModuleStemV1(
      operation.destination.kind === "new-module"
        ? operation.destination.path
        : operation.destination.module.path,
    );
    return stem === undefined
      ? undefined
      : { created: formatApplicationNodeIdV1({ form: "decl", stem, name: operation.name }) };
  }
  if (
    operation.kind !== "rename" ||
    operation.parameter !== undefined ||
    operation.prop !== undefined
  )
    return undefined;
  const parts = parseApplicationNodeIdV1(operation.target);
  if (parts?.form !== "decl") return undefined;
  const from = operation.binding ?? parts.name;
  return {
    renamed: {
      from: formatApplicationNodeIdV1({ form: "decl", stem: parts.stem, name: from }),
      to: formatApplicationNodeIdV1({ form: "decl", stem: parts.stem, name: operation.name }),
    },
  };
}

/**
 * Where one planned entry of a batch came from: an entry of the request at `index`; one a
 * `recipe.expand` at `index` wrote, under its recipe `key`, `area` the key of
 * the `area.create` of a recipe that creates its area; or the element edit the NF node operations
 * at `index` and at each of `grouped` form (`groupApplicationNfOperationsV1`). A CRUD
 * `assembly.create` of the request carries the report of its `related` lists, and each related
 * list's `instance.update` it added names its relationship field as `appended`.
 */
export type ApplicationBatchOriginV1 =
  | Readonly<{ index: number }>
  | Readonly<{
      index: number;
      key: string;
      link?: ApplicationRecipeLinkV1;
      related?: readonly ApplicationBatchRelatedListV1[];
    }>
  | Readonly<{ index: number; grouped: readonly number[] }>
  | Readonly<{ index: number; related: readonly ApplicationBatchRelatedListV1[] }>
  | Readonly<{ index: number; appended: string }>;
/**
 * A recipe entry's link taken from its fields list (KST_RECIPE_LINK_FROM_FIELDS): the fields
 * parameter, the field taken, and the name parameter with the value it did not use.
 */
type ApplicationRecipeLinkV1 = Readonly<{
  fields: string;
  field: string;
  param: string;
  value: string;
}>;

/**
 * A related list as its origin reports it: a result's row, or `{field, collection}` for a list
 * appended to a record page an earlier entry of the batch creates, whose instance the result names
 * once the batch is planned (`applicationWriteResultV1`).
 */
export type ApplicationBatchRelatedListV1 =
  | ApplicationRelatedListV1
  | Readonly<{ field: string; collection: string }>;

/** A batch's origins as an invocation keeps them: one closed row per planned entry. */
export function ownApplicationBatchOriginsV1(value: unknown): readonly ApplicationBatchOriginV1[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new TypeError("batch origins must be a non-empty array");
  return Object.freeze(
    value.map((item) => {
      const row = exactOwnRecord(
        item,
        ["index"],
        ["key", "grouped", "related", "appended", "link"],
        "batch origin",
      );
      const index = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
      const text = (value: unknown) => typeof value === "string" && value !== "";
      // A recipe's CRUD entry written with related lists carries both its key and their report.
      const given = ["key", "grouped", "related", "appended"].filter(
        (name) => row[name] !== undefined && !(name === "related" && row.key !== undefined),
      );
      if (
        !index(row.index) ||
        given.length > 1 ||
        (row.key !== undefined && !text(row.key)) ||
        (row.appended !== undefined && !text(row.appended)) ||
        (row.grouped !== undefined &&
          (!Array.isArray(row.grouped) || row.grouped.length === 0 || !row.grouped.every(index))) ||
        (row.related !== undefined && !applicationRelatedListsFitV1(row.related, true)) ||
        (row.link !== undefined &&
          (row.key === undefined ||
            typeof row.link !== "object" ||
            row.link === null ||
            Object.keys(row.link).length !== 4 ||
            !["fields", "field", "param", "value"].every((name) =>
              text((row.link as Record<string, unknown>)[name]),
            )))
      ) {
        throw new TypeError("batch origin is invalid");
      }
      const at = row.index as number;
      return Object.freeze(
        row.key !== undefined
          ? {
              index: at,
              key: row.key as string,
              ...(row.link === undefined
                ? {}
                : { link: Object.freeze({ ...(row.link as ApplicationRecipeLinkV1) }) }),
              ...(row.related === undefined
                ? {}
                : {
                    related: Object.freeze(
                      (row.related as ApplicationBatchRelatedListV1[]).map((list) =>
                        Object.freeze({ ...list }),
                      ),
                    ),
                  }),
            }
          : row.grouped !== undefined
            ? { index: at, grouped: Object.freeze([...(row.grouped as number[])]) }
            : row.related !== undefined
              ? {
                  index: at,
                  related: Object.freeze(
                    (row.related as ApplicationBatchRelatedListV1[]).map((list) =>
                      Object.freeze({ ...list }),
                    ),
                  ),
                }
              : row.appended !== undefined
                ? { index: at, appended: row.appended as string }
                : { index: at },
      );
    }),
  );
}

/**
 * KST_RECIPE_LINK_FROM_FIELDS for each recipe entry of a saved batch whose link came from its
 * fields list (`origins`' `link`): the save stands, and the note names the entry, the field taken
 * and the name parameter's value left unused.
 */
export function applicationRecipeLinkNoticesV1(
  origins: readonly ApplicationBatchOriginV1[] | undefined,
): readonly GateDiagnostic[] {
  return (origins ?? []).flatMap((row) => {
    if (!("link" in row) || row.link === undefined) return [];
    const { fields, field, param, value } = row.link;
    return [
      {
        code: "KST_RECIPE_LINK_FROM_FIELDS",
        fault: "user" as const,
        message: `Entry ${row.index}: the link is the ${fields} entry ${field} (stored as ${relationshipStoredKeyV1(field)}); ${param} ${JSON.stringify(value)} went unused, since ${param} names that link field.`,
      },
    ];
  });
}

/**
 * KST_LINK_COLLECTION_UNLISTED for each collection a saved batch's `collection.create` made with
 * two or more relationships and no CRUD over it in the batch: no page lists its records. The note
 * prints the ManyToMany entry over its first two relationships, which a later write sends to reuse
 * the collection and list its links on each side's record page, titled by the collection's title
 * when it is an own field of a title kind, else by its first such field; with none, no note.
 * `files` are the saved revision's.
 */
export function applicationLinkCollectionNoticesV1(
  entries: readonly ApplicationWriteEntryResultV1[],
  files: Parameters<typeof blueprintDeclaredCollectionV1>[0],
): readonly GateDiagnostic[] {
  const made = entries.filter(
    (entry) =>
      entry.outcome === "changed" &&
      entry.collection !== undefined &&
      entry.instance === undefined &&
      entry.assembly === undefined &&
      entry.expanded === undefined &&
      entry.places === undefined,
  );
  if (made.length === 0) return [];
  const over = new Set(
    entries.flatMap((entry) =>
      [entry.assembly, ...Object.values(entry.expanded ?? {}).map((row) => row.assembly)].flatMap(
        (assembly) =>
          Object.values(assembly?.parts ?? {}).flatMap((part) =>
            part.collection === undefined ? [] : [part.collection],
          ),
      ),
    ),
  );
  const titled = new Set(["text", "number", "boolean", "date", "enum"]);
  return made.flatMap((entry) => {
    const name = entry.collection!;
    const declared = over.has(name) ? undefined : blueprintDeclaredCollectionV1(files, name);
    if (declared === undefined) return [];
    const rows = Object.entries(declared);
    const links = rows.filter(([, row]) => row.type === "relationship");
    if (links.length < 2) return [];
    const [[leftField, left], [rightField, right]] = links as [
      (typeof links)[0],
      (typeof links)[0],
    ];
    const own = rows.filter(([field]) => field !== leftField && field !== rightField);
    const title =
      own.find(([field, row]) => field === "title" && titled.has(row.type)) ??
      own.find(([, row]) => titled.has(row.type));
    if (title === undefined) return [];
    const link = {
      collection: name,
      left: left.collection!,
      right: right.collection!,
      leftField,
      rightField,
      fields: own.map(([field, row]) => ({ name: field, ...row }) as Record<string, JsonValue>),
      titleField: title[0],
    };
    return [
      {
        code: "KST_LINK_COLLECTION_UNLISTED",
        fault: "user" as const,
        message:
          `Entry ${entry.index}: no page lists ${name} records. ` +
          `If each ${name} record pairs one ${link.left} record with one ${link.right} record, send this entry in a later application_write; ` +
          `it keeps ${name} and lists its records on each ${link.left === link.right ? link.left : `${link.left} and ${link.right}`} record page: ` +
          `${JSON.stringify(manyToManyEntryV1(link))}. ${manyToManyCheckV1(link)} ` +
          `Otherwise, list them with a CRUD assembly.create of ${name}.`,
      },
    ];
  });
}

/** The parameter assembly `record`'s blueprint fills `part`'s collection `title` from (a CRUD's `titleField`). */
function titleParamOf(record: AssemblyRecordV1 | undefined, part: string): string | undefined {
  const fill = LIBRARY_BLUEPRINT_RECORDS.find((row) => row.name === record?.blueprint.name)?.parts[
    part
  ]?.fills.title;
  return fill !== undefined && "param" in fill ? fill.param : undefined;
}

/**
 * KST_BORROWED_COLLECTION_TITLE_KEPT for each collection a saved batch's `assembly.create` borrows
 * whose declared title is not the one the blueprint's collection part fills from a parameter (a
 * CRUD's `titleField`): a borrowed collection is never changed, so it keeps its title, which links
 * to its records show. The note names the write that sets it: the owning assembly's title
 * parameter update, a `collection.create`'s `title` slot update, else a source edit. `files` are the saved
 * revision's; only a create that borrows reads them.
 */
export function applicationBorrowedTitleNoticesV1(
  entries: readonly ApplicationWriteEntryResultV1[],
  files: readonly NormFile[],
): readonly GateDiagnostic[] {
  const recordOf = (id: string) =>
    files.map((file) => assemblyRecordOfModuleV1(file.nf)).find((row) => row?.id === id);
  return entries.flatMap((entry) =>
    [entry.assembly, ...Object.values(entry.expanded ?? {}).map((row) => row.assembly)].flatMap(
      (assembly) => {
        if (
          assembly === undefined ||
          !Object.values(assembly.parts).some(
            (part) => "state" in part && part.state === "borrowed",
          )
        )
          return [];
        const record = recordOf(assembly.id);
        if (record === undefined) return [];
        return Object.entries(record.borrowed).flatMap(([part, name]) => {
          const param = titleParamOf(record, part);
          const value = param === undefined ? undefined : record.params[param];
          if (typeof value !== "string") return [];
          for (const file of files)
            for (const node of moduleStatements(file.nf)) {
              const statement = collectionStatementFromNode(node);
              if (statement === null || statement.name !== name) continue;
              if (statement.title === value) return [];
              const shown =
                statement.title === undefined
                  ? `${name} has none, and a link to one of its records shows the record's id`
                  : `${name} keeps title ${statement.title}, which links to its records show`;
              // A collection.create's declaration is a Collection instance: its title slot sets it.
              const marker = instanceMetadataV1(node);
              const instance =
                marker !== undefined && Instance.is(marker)
                  ? instanceRecordFromNodeV1(marker)
                  : undefined;
              // A part of another assembly: a source edit would diverge it; its title parameter sets it.
              const owner = instance?.assembly;
              const ownerParam =
                owner === undefined ? undefined : titleParamOf(recordOf(owner.id), owner.part);
              const write =
                owner !== undefined && ownerParam !== undefined
                  ? `send this operation in an application_write; assembly ${owner.id} declares ${name}, and this sets its ${ownerParam}: ${JSON.stringify(
                      {
                        kind: "assembly.update",
                        id: owner.id,
                        changes: { params: { [ownerParam]: value } },
                      },
                    )}`
                  : instance?.item === "library:Collection" && owner === undefined
                    ? `send this operation in an application_write: ${JSON.stringify({
                        kind: "instance.update",
                        id: instance.id,
                        changes: { fills: { title: { kind: "literal", value } } },
                      })}`
                    : `${statement.title === undefined ? "add" : "set"} title: ${JSON.stringify(value)} ${statement.title === undefined ? "to" : "in"} the options of its collection() in ${file.path} by source_edit: collection(${JSON.stringify(name)}, { ... }, { title: ${JSON.stringify(value)} }).`;
              return [
                {
                  code: "KST_BORROWED_COLLECTION_TITLE_KEPT",
                  fault: "user" as const,
                  message:
                    `Entry ${entry.index}: assembly ${assembly.id} borrows the existing collection ${name}, which it never changes, so its ${param} ${value} is not the collection's title: ${shown}. ` +
                    `To title ${name} records by ${value}, ${write}`,
                },
              ];
            }
          return [];
        });
      },
    ),
  );
}

/**
 * The KST_APPLICATION_WRITE_REWRITTEN `entry-order` row when a batch planned its request entries in
 * another order (`applicationEntryOrderV1`), read from `origins`: the request indexes in the order
 * they first plan. Without a move every origin's index follows the one before or repeats it.
 */
export function applicationEntryOrderRowsV1(
  origins: readonly ApplicationBatchOriginV1[] | undefined,
): readonly ApplicationWriteRewriteRowV1[] {
  const first: number[] = [];
  for (const { index } of origins ?? []) if (!first.includes(index)) first.push(index);
  if (first.every((index, at) => at === 0 || index > first[at - 1]!)) return [];
  // A grouped element edit's later operations ran with its first (and alone move no entry).
  const order: number[] = [];
  for (const origin of origins ?? [])
    for (const index of [origin.index, ...("grouped" in origin ? origin.grouped : [])])
      if (!order.includes(index)) order.push(index);
  const sent = [...order].sort((left, right) => left - right);
  return [
    {
      reason: "entry-order",
      message: applicationWriteRewriteMessageV1({
        heading: `Karst ran the entries in the order ${order.join(", ")} instead of ${sent.join(", ")}`,
        text:
          "an entry named a collection that a later entry creates. Entry numbers in this result are the ones you sent. " +
          "New pages' menu links and other results that depend on entry order follow the order Karst ran. " +
          "In your next write, put each entry that creates a collection before every entry that names it",
        sent,
        applied: order,
      }),
    },
  ];
}

/** Whether `value` is a non-empty list of `ApplicationRelatedListV1` rows, or with `planned` of `ApplicationBatchRelatedListV1` rows. */
export function applicationRelatedListsFitV1(value: unknown, planned = false): boolean {
  const text = (item: unknown) => typeof item === "string" && item !== "";
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => {
      if (item === null || typeof item !== "object") return false;
      const row = item as Readonly<Record<string, unknown>>;
      const keys = Object.keys(row).sort().join(",");
      return (
        text(row.field) &&
        text(row.collection) &&
        ((planned && keys === "collection,field") ||
          (keys === "collection,field,instance" && text(row.instance)) ||
          (keys === "collection,field,skipped" &&
            (APPLICATION_RELATED_LIST_SKIPS_V1 as readonly unknown[]).includes(row.skipped)))
      );
    })
  );
}

/** Whether `value` is an entry's `merged` (`ApplicationMergedInstanceV1`): a non-empty array of closed rows. */
export function applicationMergedFitV1(value: unknown): boolean {
  const texts = (item: unknown) =>
    Array.isArray(item) && item.every((text) => typeof text === "string" && text !== "");
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item) =>
        item !== null &&
        typeof item === "object" &&
        Object.keys(item).sort().join(",") === "id,kept,members" &&
        typeof (item as { id: unknown }).id === "string" &&
        (item as { id: string }).id !== "" &&
        texts((item as { members: unknown }).members) &&
        (item as { members: unknown[] }).members.length > 0 &&
        texts((item as { kept: unknown }).kept),
    )
  );
}

/** Whether `value` is an entry's `removedChildren` (`CatalogRemovedChildrenV1`): a non-empty array of closed rows, each naming a child. */
export function applicationRemovedFitV1(value: unknown): boolean {
  const text = (item: unknown) => typeof item === "string" && item !== "";
  const record = (item: unknown, keys: string): item is Record<string, unknown> =>
    item !== null &&
    typeof item === "object" &&
    !Array.isArray(item) &&
    Object.keys(item).sort().join(",") === keys;
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (row) =>
        record(row, "address,children,id,template") &&
        text(row.id) &&
        text(row.address) &&
        text(row.template) &&
        Array.isArray(row.children) &&
        row.children.length > 0 &&
        row.children.every(
          (child) =>
            record(child, "fills,item,key") &&
            text(child.key) &&
            text(child.item) &&
            child.fills !== null &&
            typeof child.fills === "object" &&
            !Array.isArray(child.fills),
        ),
    )
  );
}

/** Whether `value` is an entry's `stale` (`CatalogStaleFieldsV1`): a non-empty array of closed rows, each naming fields and holding the entries it left out. */
export function applicationStaleFitV1(value: unknown): boolean {
  const text = (item: unknown) => typeof item === "string" && item !== "";
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (row) =>
        row !== null &&
        typeof row === "object" &&
        !Array.isArray(row) &&
        Object.keys(row).sort().join(",") === "address,collection,entries,fields,id" &&
        text(row.id) &&
        text(row.collection) &&
        text(row.address) &&
        Array.isArray(row.fields) &&
        row.fields.length > 0 &&
        row.fields.every(text),
    )
  );
}

/** Whether `value` is an entry's `restored` (`CatalogRestoredFieldsRowV1`): a non-empty array of closed rows, each naming fields. */
export function applicationRestoredFitV1(value: unknown): boolean {
  const text = (item: unknown) => typeof item === "string" && item !== "";
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (row) =>
        row !== null &&
        typeof row === "object" &&
        !Array.isArray(row) &&
        Object.keys(row).sort().join(",") === "collection,fields,id" &&
        text(row.id) &&
        text(row.collection) &&
        Array.isArray(row.fields) &&
        row.fields.length > 0 &&
        row.fields.every(text),
    )
  );
}

/** Whether `value` is a host assembly update's `replanned` (`ApplicationReplannedPartV1`): a non-empty array of closed rows. */
export function applicationReplannedFitV1(value: unknown): boolean {
  const text = (item: unknown) => typeof item === "string" && item !== "";
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => {
      if (item === null || typeof item !== "object") return false;
      const row = item as Readonly<Record<string, unknown>>;
      if (!text(row.part) || !text(row.instance)) return false;
      const keys = Object.keys(row).sort().join(",");
      if (keys === "instance,outcome,part")
        return row.outcome === "written" || row.outcome === "removed";
      const repair = row.repair as Readonly<Record<string, unknown>> | null | undefined;
      return (
        keys === "instance,outcome,part,repair" &&
        row.outcome === "blocked" &&
        typeof repair === "object" &&
        repair !== null &&
        Object.keys(repair).sort().join(",") === "code,message" &&
        text(repair.code) &&
        text(repair.message)
      );
    })
  );
}

/** Whether `value` is a host instance update's `blocked`: a closed `{code, message}` row. */
export function applicationBlockedFitV1(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Readonly<Record<string, unknown>>;
  return (
    Object.keys(row).sort().join(",") === "code,message" &&
    typeof row.code === "string" &&
    row.code !== "" &&
    typeof row.message === "string" &&
    row.message !== ""
  );
}

/** Whether `value` is a field add's `places` (`ApplicationFieldPlaceV1`): a non-empty array of closed rows. */
export function applicationFieldPlacesFitV1(value: unknown): boolean {
  const text = (item: unknown) => typeof item === "string" && item !== "";
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => {
      if (item === null || typeof item !== "object") return false;
      const row = item as Readonly<Record<string, unknown>>;
      const keys = Object.keys(row).sort().join(",");
      if (keys === "module,outcome,reason")
        return text(row.module) && row.outcome === "skipped" && row.reason === "hand-written";
      if (!text(row.instance) || !text(row.address) || !text(row.template)) return false;
      if (keys === "address,instance,outcome,template")
        return (
          row.outcome === "written" || row.outcome === "follows" || row.outcome === "overridden"
        );
      if (keys === "address,instance,merged,outcome,template")
        return row.outcome === "written" && row.merged === true;
      const repair = row.repair as Readonly<Record<string, unknown>> | null | undefined;
      const update = row.update as Readonly<Record<string, unknown>> | null | undefined;
      const rest = keys.replace(",repair", "").replace(",update", "");
      return (
        rest === "address,instance,outcome,reason,template" &&
        (repair === undefined ||
          (typeof repair === "object" &&
            repair !== null &&
            Object.keys(repair).sort().join(",") === "code,message" &&
            text(repair.code) &&
            text(repair.message))) &&
        (update === undefined ||
          (typeof update === "object" &&
            update !== null &&
            (update.kind === "instance.update" ||
              ((row.reason === "asked" || row.reason === "borrowed" || row.reason === "badges") &&
                update.kind === "assembly.update")))) &&
        row.outcome === "skipped" &&
        (APPLICATION_FIELD_PLACE_SKIPS_V1 as readonly unknown[]).includes(row.reason)
      );
    })
  );
}

/** At most this many refused operations' diagnostics in one refusal; its first line names the rest. */
export const APPLICATION_REFUSED_OPERATIONS_SHOWN_V1 = 3;

/** `operations[a]`, `operations[a] and operations[b]`, `operations[a], operations[b] and operations[c]`. */
function operationsListed(indexes: readonly number[]): string {
  const names = indexes.map((index) => `operations[${index}]`);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * A refusal of planned entries, whose message and `field` path may be shared text that names a
 * field of `operations[0]`, as a routed write's one entry: they name that planned entry instead.
 * A refusal of several entries whose diagnostics each name their entry in `index` (a batch that
 * planned on past a refused request shape) starts each message with its entry, keeps the first
 * `APPLICATION_REFUSED_OPERATIONS_SHOWN_V1` entries' diagnostics, and names every refused entry in
 * a first line. `applicationOriginRefusalV1` then names them as the request does.
 */
export function applicationRefusedEntryNamedV1(
  diagnostics: readonly GateDiagnostic[],
  entries: readonly number[] = [],
): readonly GateDiagnostic[] {
  const indexOf = (row: GateDiagnostic) =>
    (row.repair?.params as Readonly<Record<string, unknown>> | undefined)?.index;
  const several =
    entries.length > 1 &&
    diagnostics.length > 0 &&
    diagnostics.every((row) => entries.includes(indexOf(row) as number)) &&
    entries.every((index) => diagnostics.some((row) => indexOf(row) === index));
  if (!several && (entries.length !== 1 || entries[0] === 0)) return diagnostics;
  const named = (row: GateDiagnostic, index: number, lead?: string): GateDiagnostic => {
    const at = (text: string) => text.replaceAll("operations[0]", `operations[${index}]`);
    const params = row.repair?.params as Readonly<Record<string, unknown>> | undefined;
    return {
      ...row,
      message: several
        ? `${lead === undefined ? "" : `${lead}\n`}operations[${index}]: ${at(row.message)}`
        : at(row.message),
      ...(typeof params?.field === "string"
        ? { repair: { ...row.repair!, params: { ...params, field: at(params.field) } as never } }
        : {}),
    };
  };
  if (!several) return diagnostics.map((row) => named(row, entries[0]!));
  const sorted = [...entries].sort((one, two) => one - two);
  const shown = sorted.slice(0, APPLICATION_REFUSED_OPERATIONS_SHOWN_V1);
  const lead =
    `${sorted.length} operations of this write are refused: ${operationsListed(sorted)}. Nothing was saved. ` +
    (sorted.length > shown.length
      ? `Fix the first ${shown.length} below, then send the whole write again; its result names what is still wrong.`
      : "Fix each one below, then send the whole write again.");
  return diagnostics
    .filter((row) => shown.includes(indexOf(row) as number))
    .sort((one, two) => (indexOf(one) as number) - (indexOf(two) as number))
    .map((row, at) => named(row, indexOf(row) as number, at === 0 ? lead : undefined));
}

/**
 * Refusals of planned entries named as the request names them: each entry
 * index, in `entries` and in a diagnostic's `index`, `ref` and `entries` params, is its origin's,
 * and a `field` path starts at that entry. An entry a recipe wrote adds its recipe `key`: its
 * result row reports it refused in `expanded`, and a diagnostic naming it by `index` gives `key`;
 * the rest of its field path is the expanded entry's, as `template_read {recipe}` lists it under
 * that key. KST_APPLICATION_REFERENCE_UNRESOLVED's `key` is its reference's, the recipe key of the entry it names. A
 * diagnostic naming `entries` also gives `keys`, their recipe keys in the same order (`null` for an
 * entry of the request), when any is one a recipe wrote. A message names planned entries by index
 * (`operations[n]`, `entry n`, `entries a and b`), so its indexes are rewritten to the request's,
 * each followed by its recipe key where the entry is a recipe's. A grouped element edit is named
 * by its first operation, and every operation of it is listed refused in `entries`. With the
 * `request`, a refusal of one entry a recipe wrote on a value the recipe's parameters feed names
 * those parameters (`recipeParamDiagnosticV1`).
 */
export function applicationOriginRefusalV1(
  origins: readonly ApplicationBatchOriginV1[],
  refused: readonly GateDiagnostic[],
  entries: readonly number[] = [],
  request: readonly ApplicationOperationV1[] = [],
): {
  readonly diagnostics: readonly GateDiagnostic[];
  readonly entries: readonly ApplicationWriteEntryResultV1[];
} {
  const one = entries.length === 1 ? origins[entries[0]!] : undefined;
  const key = one !== undefined && "key" in one ? (one.key as string) : undefined;
  const written = one === undefined ? undefined : request[one.index];
  const diagnostics =
    key !== undefined && written?.kind === "recipe.expand"
      ? refused.map((row) => recipeParamDiagnosticV1(written, key, entries[0]!, row))
      : refused;
  const origin = (index: unknown): ApplicationBatchOriginV1 | undefined =>
    typeof index === "number" ? origins[index] : undefined;
  const keyOf = (row: ApplicationBatchOriginV1 | undefined) =>
    row !== undefined && "key" in row ? row.key : undefined;
  /** `message` with each planned entry index it names turned into its request entry's, and its recipe key where a recipe wrote it. */
  const renumber = (message: string): string => {
    const tag = (planned: string) => {
      const row = origins[Number(planned)];
      return row !== undefined && "appended" in row
        ? ` (the related list for ${row.appended})`
        : keyOf(row) === undefined
          ? ""
          : ` (recipe key ${keyOf(row)})`;
    };
    const at = (planned: string) => String(origins[Number(planned)]?.index ?? planned);
    return message.replace(
      /operations\[(\d+)\]|\b([Ee]ntry) (\d+)\b|\b([Ee]ntries) (\d+) and (\d+)\b/gu,
      (
        _whole,
        path?: string,
        entry?: string,
        one?: string,
        many?: string,
        first?: string,
        second?: string,
      ) =>
        path !== undefined
          ? `operations[${at(path)}]${tag(path)}`
          : entry !== undefined
            ? `${entry} ${at(one!)}${tag(one!)}`
            : `${many} ${at(first!)}${tag(first!)} and ${at(second!)}${tag(second!)}`,
    );
  };
  const rows = new Map<
    number,
    { index: number; outcome: "refused"; expanded?: Record<string, { outcome: "refused" }> }
  >();
  for (const index of entries) {
    const named = origins[index] ?? { index };
    const row = rows.get(named.index) ?? { index: named.index, outcome: "refused" as const };
    rows.set(named.index, row);
    const key = keyOf(named);
    if (key !== undefined) row.expanded = { ...row.expanded, [key]: { outcome: "refused" } };
    for (const other of "grouped" in named ? named.grouped : [])
      rows.set(other, { index: other, outcome: "refused" });
  }
  return {
    entries: [...rows.values()].sort((left, right) => left.index - right.index),
    diagnostics: diagnostics.map((row) => {
      const message = renumber(row.message);
      const params = row.repair?.params as Readonly<Record<string, unknown>> | undefined;
      if (params === undefined) return { ...row, message };
      const named = origin(params.index),
        ref = origin(params.ref);
      const field =
        typeof params.field === "string"
          ? params.field.replace(
              /^operations\[(\d+)\]/u,
              (_whole, planned: string) =>
                `operations[${origins[Number(planned)]?.index ?? planned}]`,
            )
          : params.field;
      if (named === undefined && ref === undefined && !Array.isArray(params.entries))
        return field === params.field
          ? { ...row, message }
          : { ...row, message, repair: { ...row.repair!, params: { ...params, field } as never } };
      const key =
        row.code === "KST_APPLICATION_REFERENCE_UNRESOLVED" && ref !== undefined
          ? keyOf(ref)
          : keyOf(named);
      const keys = Array.isArray(params.entries)
        ? params.entries.map((index) => keyOf(origin(index)))
        : [];
      return {
        ...row,
        message,
        repair: {
          ...row.repair!,
          params: {
            ...params,
            ...(named === undefined ? {} : { index: named.index }),
            ...(ref === undefined ? {} : { ref: ref.index }),
            ...(key === undefined ? {} : { key }),
            ...(field === undefined ? {} : { field }),
            ...(Array.isArray(params.entries)
              ? { entries: params.entries.map((index) => origin(index)?.index ?? index) }
              : {}),
            ...(keys.some((item) => item !== undefined)
              ? { keys: keys.map((item) => item ?? null) }
              : {}),
          } as never,
        },
      };
    }),
  };
}

/**
 * Each entry's result from `projection`, the projection after the write: its outcome,
 * an assembly update's dropped overrides, a removal's report, a member entry's target area and
 * rule (a copied area's from planning, `copiedArea`), and the area problems naming a node, area or
 * module path an area entry touched. Without
 * `projection` (it could not be read, or the target has none) only what planning knows is reported.
 * From `roster`, the saved revision's, a move's element address: the element row with the moved
 * node's module, content id and occurrence path; none when no row has them.
 * With `origins` (a batch with a `recipe.expand`), each entry is reported under its request index:
 * what a recipe wrote under its recipe entry's, in `expanded` by recipe key, the area its
 * `area.create` made under the key `area`.
 */
export function applicationWriteResultV1(
  outcomes: readonly ApplicationBatchEntryOutcomeV1[],
  projection?: ApplicationProjectionV1,
  origins?: readonly ApplicationBatchOriginV1[],
  roster?: SourceAuthoredSiteRosterV1,
): ApplicationWriteResultV1 {
  const state = projection?.areas;
  const membership = (member: NonNullable<ApplicationWriteLoweredEntryV1["member"]>) => {
    if (state === undefined) return {};
    if ("node" in member) {
      const row = state.membership[member.node];
      return row === undefined ? {} : { area: row.area, rule: row.rule };
    }
    const slugs = state.defaults[member.path]?.slugs ?? [];
    return slugs.length === 1 ? { area: slugs[0]!, rule: "module-default" as const } : {};
  };
  const movedAt = (node: Required<NfNodeHandleV1>) => {
    if (roster === undefined) return {};
    const row = roster.rows.find((row) => {
      if (row.kind !== "element") return false;
      const handle = applicationRosterRowHandleV1(row);
      return (
        handle.path === node.path &&
        handle.id === node.id &&
        handle.occurrence.length === node.occurrence.length &&
        handle.occurrence.every((index, at) => index === node.occurrence[at])
      );
    });
    return row === undefined
      ? {}
      : { moved: { address: { rosterId: roster.rosterId, ref: row.ref } } };
  };
  const entries = outcomes.map(
    (
      {
        changed,
        dropped,
        merged,
        area: entry,
        copiedArea,
        removal,
        collection,
        instance,
        name,
        declared,
        covered,
        assembly,
        refactor,
        moved,
        unlinked,
        unlinkedReason,
        unrendered,
        places,
        replanned,
        blocked,
      },
      index,
    ): ApplicationWriteEntryResultV1 => ({
      index,
      outcome: changed ? "changed" : "unchanged",
      ...(entry === undefined || entry.created.length === 0
        ? {}
        : { created: entry.created.map(areaId) }),
      ...(entry?.renamed === undefined
        ? {}
        : { renamed: [{ from: areaId(entry.renamed.from), to: areaId(entry.renamed.to) }] }),
      ...(refactor?.created === undefined ? {} : { created: [refactor.created] }),
      ...(refactor?.renamed === undefined ? {} : { renamed: [refactor.renamed] }),
      ...(entry?.member === undefined ? {} : membership(entry.member)),
      ...(copiedArea === undefined ? {} : { area: copiedArea, rule: "tag" as const }),
      ...(removal === undefined ? {} : { removal }),
      ...(dropped === undefined ? {} : { dropped }),
      ...(merged === undefined ? {} : { merged }),
      ...(collection === undefined ? {} : { collection }),
      ...(instance === undefined ? {} : { instance }),
      ...(name === undefined ? {} : { name }),
      ...(declared === undefined ? {} : { declared }),
      ...(covered === undefined ? {} : { covered }),
      ...(assembly === undefined ? {} : { assembly }),
      ...(moved === undefined ? {} : movedAt(moved)),
      ...(unlinked === undefined ? {} : { unlinked }),
      ...(unlinkedReason === undefined ? {} : { unlinkedReason }),
      ...(unrendered === undefined ? {} : { unrendered }),
      ...(places === undefined ? {} : { places }),
      ...(replanned === undefined ? {} : { replanned }),
      ...(blocked === undefined ? {} : { blocked }),
    }),
  );
  const reported = origins === undefined ? entries : byOrigin(entries, origins);
  const lowered = outcomes.flatMap((outcome) => (outcome.area === undefined ? [] : [outcome.area]));
  if (state === undefined || lowered.length === 0) return { entries: reported };
  const nodes = new Set<string>(
    lowered.flatMap((entry) => [
      ...entry.areas.map(areaId),
      ...(entry.member !== undefined && "node" in entry.member ? [entry.member.node] : []),
    ]),
  );
  const paths = new Set(lowered.flatMap((entry) => entry.paths));
  const touched = (diagnostic: ApplicationAreaDiagnosticV1) =>
    diagnostic.nodes.some((node) => nodes.has(node)) ||
    (diagnostic.paths ?? []).some((path) => paths.has(path));
  const areaDiagnostics = state.diagnostics.filter(touched);
  return { entries: reported, ...(areaDiagnostics.length === 0 ? {} : { areaDiagnostics }) };
}

/** Planned entries' results under their request entries (`applicationWriteResultV1`), in request order; a grouped edit's under each of its operations. */
function byOrigin(
  entries: readonly ApplicationWriteEntryResultV1[],
  origins: readonly ApplicationBatchOriginV1[],
): readonly ApplicationWriteEntryResultV1[] {
  if (origins.length !== entries.length)
    throw new TypeError("A batch's origins name every planned entry");
  const out: ApplicationWriteEntryResultV1[] = [];
  const recipes = new Map<
    number,
    {
      index: number;
      outcome: "changed" | "unchanged";
      expanded: Record<string, Omit<ApplicationWriteEntryResultV1, "index" | "expanded">>;
    }
  >();
  // A list appended to a record page the batch creates: its update reports that page's instance.
  const pages = new Map<string, string>();
  for (const [at, origin] of origins.entries())
    if ("appended" in origin && entries[at]!.instance?.id !== undefined)
      pages.set(`${origin.index}\0${origin.appended}`, entries[at]!.instance!.id!);
  for (const [at, { index: _index, ...row }] of entries.entries()) {
    const origin = origins[at]!;
    // A related list's update is reported in its CRUD create's `related`.
    if ("appended" in origin) continue;
    const related = ("related" in origin ? origin.related : undefined)?.map(
      (list): ApplicationRelatedListV1 => {
        if ("instance" in list || "skipped" in list) return list;
        const instance = pages.get(`${origin.index}\0${list.field}`);
        if (instance === undefined)
          throw new TypeError(`The related list for ${list.field} names no planned record page`);
        return { ...list, instance };
      },
    );
    if (related !== undefined && !("key" in origin)) {
      out.push({ ...row, index: origin.index, related });
      continue;
    }
    if (!("key" in origin)) {
      for (const index of [origin.index, ...("grouped" in origin ? origin.grouped : [])])
        out.push({ ...row, index });
      continue;
    }
    let recipe = recipes.get(origin.index);
    if (recipe === undefined) {
      recipes.set(
        origin.index,
        (recipe = { index: origin.index, outcome: "unchanged", expanded: {} }),
      );
      out.push(recipe);
    }
    if (row.outcome === "changed") recipe.outcome = "changed";
    recipe.expanded[origin.key] = related === undefined ? row : { ...row, related };
  }
  return out.sort((left, right) => left.index - right.index);
}
