/**
 * Recipe expansion.
 *
 * A library recipe record (`recipes.gen.ts`) holds its entries in their `application_write` form,
 * with the values expansion computes left as `$recipe` holes. `expandRecipeV1` checks a recipe's
 * parameter values against the projection facts of the basis (KST_RECIPE_PARAM_INVALID, every bad parameter at
 * once), fills the holes (`columns-of` as a blueprint's `columnsOf`) and returns the entries in
 * canonical form: a created area's `area.create` first when the recipe creates one, then each kept
 * entry, every create in the recipe's area. A reference to a recipe key becomes `{ref: n}` with
 * `n` the expanded index of that key's entry. Nothing records the recipe: the entries are
 * ordinary entries.
 *
 * `readRecipeV1` serves `template_read {recipe}`: each parameter with its candidates under the
 * values given, and with values also the expanded entries and their keys.
 */
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import {
  applicationModuleStemV1,
  formatApplicationNodeIdV1,
  isApplicationAreaSlugV1,
  ownApplicationWriteRequestV1,
  parseApplicationNodeIdV1,
  type ApplicationCollectionNodeV1,
  type ApplicationOperationV1,
  type ApplicationRefV1,
  type ApplicationRelatedListV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  declarationLocalNames,
  moduleStatements,
  relationshipNameForStoredKeyV1,
  relationshipStoredKeyV1,
  type DeclNode,
  type JsonValue,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import {
  isFileRouteModulePathV1,
  nativeFactsViewV1,
  selectClientEntryV1,
  type NormFile,
  type NormProject,
  type TemplateSlotTable,
} from "@karst/nf-transform";
import type { ApplicationProjectionV1 } from "./application-projection.js";
import {
  applicationRefDiagnosticV1,
  isApplicationRefV1,
  mapApplicationEntryRefsV1,
} from "./application-batch-refs.js";
import type {
  ApplicationBatchOriginV1,
  ApplicationBatchRelatedListV1,
} from "./application-write.js";
import {
  applicationWriteRewriteMessageV1,
  type ApplicationWriteRewriteRowV1,
} from "@karst/authoring-surface/application-write-rewrite";
import {
  blueprintCollectionMismatchMessageV1,
  blueprintCollectionParamsV1,
  blueprintColumnsOfV1,
  blueprintDeclaredCollectionV1,
  blueprintFieldObjectV1,
  blueprintParamWrongKindV1,
  type BlueprintCollectionFitV1,
  type BlueprintDeclaredFieldV1,
} from "./catalog-blueprint.js";
import { LIBRARY_BLUEPRINT_RECORDS, type LibraryBlueprintParamV1 } from "./blueprints.gen.js";
import { rewriteParamsV1 } from "./application-write-rewrite.js";
import { libraryTemplateRecords } from "@karst/catalog/template-tables";
import {
  LIBRARY_RECIPE_RECORDS,
  type LibraryRecipeConditionV1,
  type LibraryRecipeEntryV1,
  type LibraryRecipeHoleV1,
  type LibraryRecipeParamV1,
  type LibraryRecipeRecordV1,
  type LibraryRecipeValueV1,
} from "@karst/authoring-surface/recipes";
import { templateStoredKeyV1 } from "@karst/nf-transform/template/specialization";
import { pluralLabel, singularKey } from "@karst/catalog/readable-label";
import { collectionRoutePathV1 } from "@karst/authoring-surface/generated-paths";
import { filePageTargetV1, filePageTemplateV1 } from "./file-page-placement.js";
import { libraryKindHintV1 } from "./library-kind-hint.js";

/**
 * One node of a template instance's recorded tree: its template item (`library:RecordDetail`) and
 * the collection it reads, its own or its parent's. A RelatedRecordList also records the collection
 * it lists and the stored key of the link it lists by (`listed`).
 */
interface RecipeInstanceNodeV1 {
  readonly template: string;
  readonly collection?: string;
  readonly listed?: { readonly collection: string; readonly parentField: string };
}

/** The projection facts of a basis a recipe expands against. */
export interface RecipeFactsV1 {
  /** Each collection by name: the slug of the area it belongs to, absent for none, and each field's stored key and kind. */
  readonly collections: Readonly<
    Record<
      string,
      {
        readonly area?: string;
        readonly fields: readonly { readonly key: string; readonly kind: string }[];
      }
    >
  >;
  /** Every area's slug. */
  readonly areas: readonly string[];
  /** Each template instance by id: every node of its recorded tree, root first. */
  readonly instances: Readonly<Record<string, readonly RecipeInstanceNodeV1[]>>;
  /**
   * Each component node by id: its module path, and its export name when its module exports it.
   * `routed` marks the selected client entry's component (`entry`) and a route's component
   * (`route`): a table row's, or a page file's default export. Nesting either in another
   * component would nest the app or a page, so no `component` parameter takes it.
   */
  readonly components: Readonly<
    Record<
      string,
      { readonly module: string; readonly export?: string; readonly routed?: "entry" | "route" }
    >
  >;
  /** In an `application_write`, what the write's other entries create (`expandApplicationRecipesV1`). */
  readonly batch?: RecipeBatchFactsV1;
  /**
   * The full path of every route a hand-written page renders, such as `/ingredients`: a side CRUD's
   * derived list route taken by a page that may show that side. A template page is left out: its
   * collection is its instance's (`instances`), so one of another collection is not the side's.
   */
  readonly routes?: readonly string[];
  /** Each CRUD assembly by id, with its collection and its present parts (`record` absent without its record page). */
  readonly cruds?: Readonly<
    Record<string, { readonly collection: string; readonly parts: readonly string[] }>
  >;
  /** A saved collection's fields as its module declares them (`blueprintDeclaredCollectionV1`), read when ManyToMany gives a side its CRUD. */
  readonly declared?: (
    collection: string,
  ) => Readonly<Record<string, BlueprintDeclaredFieldV1>> | undefined;
  /**
   * Under file pages (`routing.pages: "files"`): the routing and the basis modules, from which a
   * route placement's file is read. Absent otherwise.
   */
  readonly filePages?: {
    readonly routing: RoutingConfigurationV1;
    readonly files: readonly NormFile[];
    /** A library template's prepared table, or undefined for a name the library does not hold. */
    readonly tableOf: (template: string) => Parameters<typeof filePageTemplateV1>[0] | undefined;
  };
}

/**
 * What the other entries of a recipe's `application_write` create: `index`, the recipe entry's
 * request index; `pages`, the record pages of the planned `CRUD` creates before it, each by the
 * request entry (and recipe key) that makes it, its collection, and its planned index;
 * `collections`, the collection each planned `collection.create` or `CRUD` create before it names,
 * by request entry (and recipe key); `later`, each collection a later request entry creates
 * (`createdCollectionOf`), with that entry's kind.
 */
interface RecipeBatchFactsV1 {
  readonly index: number;
  readonly pages: readonly {
    readonly entry: number;
    readonly key?: string;
    readonly collection: string;
    readonly planned: number;
  }[];
  readonly collections: readonly {
    readonly entry: number;
    readonly key?: string;
    readonly collection: string;
    /** A `CRUD` create's part keys. */
    readonly parts?: readonly string[];
  }[];
  readonly later: Readonly<Record<string, CollectionCreatorV1>>;
  /** The collections whose record page a later request entry's `CRUD` create makes. */
  readonly laterPages: readonly string[];
}

type Recorded = Readonly<Record<string, JsonValue>>;

let libraryTables: ReadonlyMap<string, TemplateSlotTable> | undefined;
/** The shipped prepared table of library template `name` (`@karst/catalog/template-tables`), read for its kind and page kind. */
export function libraryTemplateTableV1(name: string) {
  libraryTables ??= new Map(
    libraryTemplateRecords().map((record) => [record.export, record.table as TemplateSlotTable]),
  );
  return libraryTables.get(name);
}
const object = (value: unknown): value is Recorded =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const literalText = (fill: JsonValue | undefined): string | undefined =>
  object(fill) && fill.kind === "literal" && typeof fill.value === "string"
    ? fill.value
    : undefined;

/**
 * What routes a component of `files`: the selected client entry's declaration, each native route
 * row's component declaration (`path`, `name`), and whether a module is a page file, whose default
 * export is a route's. The route rows resolve a table row's identifier and a `lazy` row, inline or
 * through its module's `const`, to the declaration its module exports; a member value
 * (`Pages.About`) resolves only into a package namespace, never to a project declaration.
 */
function routedOfFiles(
  files: readonly NormFile[],
  routing: RoutingConfigurationV1 | undefined,
  entryModule: string | null,
) {
  const pageModule = (path: string) =>
    routing?.pages === "files" && isFileRouteModulePathV1(routing, path);
  // The client entry as the client compiler selects it: under file pages a page is never the entry.
  const selected =
    entryModule === null
      ? undefined
      : selectClientEntryV1(
          files
            .filter((file) => !pageModule(file.path))
            .map((file) => ({ path: file.path, statements: moduleStatements(file.nf) })),
          entryModule,
        );
  const entry =
    selected?.kind === "entry"
      ? { path: selected.candidate.path, declaration: selected.candidate.declaration }
      : undefined;
  const view = nativeFactsViewV1({
    files: files.map((file) => ({ path: file.path, module: { nf: file.nf } })),
  });
  const routes = files.flatMap((file) =>
    view.routes(file.path).flatMap((route) => {
      const target = route.kind === "route" ? route.component : null;
      return target?.kind !== "decl" || target.within.length > 0
        ? []
        : [{ path: target.key.modulePath, name: target.key.localName }];
    }),
  );
  return { pageModule, entry, routes };
}

/**
 * Whether `files` hold a component a `component` parameter can take, read from their NF where no
 * projection is at hand (a blueprint's): an exported component declaration that is neither the
 * client entry's nor a route's (`routedOfFiles`), as `recipeFactsV1` lists them. A layout
 * component no route renders counts here, though the projection's facts leave it out.
 */
export function hasComponentParamCandidateV1(
  files: readonly NormFile[],
  routing: RoutingConfigurationV1 | undefined,
  entryModule: string | null,
): boolean {
  const { pageModule, entry, routes } = routedOfFiles(files, routing, entryModule);
  return files.some((file) =>
    moduleStatements(file.nf).some((statement) => {
      const flags = statement as { exported?: boolean; defaultExport?: boolean };
      if (
        statement.kind !== "ComponentDecl" ||
        (flags.exported !== true && flags.defaultExport !== true) ||
        (entry?.path === file.path && entry.declaration === statement) ||
        (flags.exported !== true && pageModule(file.path))
      )
        return false;
      const names = declarationLocalNames(statement as DeclNode);
      return !routes.some((route) => route.path === file.path && names.includes(route.name));
    }),
  );
}

/**
 * The facts of `projection`, derived from `norm`, a recipe expands against; `routing` is the
 * basis's, and `entryModule` the project's configured entry module (null for a program, which
 * has no single client entry).
 */
export function recipeFactsV1(
  projection: ApplicationProjectionV1,
  norm: NormProject,
  routing: RoutingConfigurationV1 | undefined,
  entryModule: string | null,
): RecipeFactsV1 {
  const collections: Record<string, RecipeFactsV1["collections"][string]> = {};
  const areas: string[] = [];
  const components: Record<string, RecipeFactsV1["components"][string]> = {};
  const nf = new Map(norm.files.map((file) => [file.path, file.nf]));
  const { pageModule, entry, routes } = routedOfFiles(norm.files, routing, entryModule);
  // A route node's `renders` edge names its component: a table row's, or a page file's. Those
  // edges follow an identifier only; the native route rows also resolve a `lazy` row.
  const kinds = new Map(projection.rows.map((row) => [row.id, row.kind]));
  const routedIds = new Set(
    projection.edges.flatMap((edge) =>
      edge.kind === "renders" && kinds.get(edge.from) === "route" ? [edge.to] : [],
    ),
  );
  for (const route of routes) {
    const stem = applicationModuleStemV1(route.path);
    if (stem !== undefined)
      routedIds.add(formatApplicationNodeIdV1({ form: "decl", stem, name: route.name }));
  }
  for (const row of projection.rows) {
    const parts = parseApplicationNodeIdV1(row.id);
    if (row.kind === "area" && parts?.form === "area") areas.push(parts.slug);
    if (row.kind === "collection") {
      const fields = (row as ApplicationCollectionNodeV1).fields.flatMap((field) => {
        const key = templateStoredKeyV1(field.name, field);
        return key === undefined ? [] : [{ key, kind: field.type }];
      });
      collections[row.name] = { ...(row.area === undefined ? {} : { area: row.area }), fields };
    }
    // A routed component is a page (`screen`) or layout (`shell`) node, or a `component` one.
    if (
      (row.kind === "component" || row.kind === "screen" || row.kind === "shell") &&
      parts?.form === "decl"
    ) {
      const module = projection.modules.get(parts.stem);
      const site = projection.areas.declarations[row.id];
      if (module === undefined || site === undefined) continue;
      const file = nf.get(site.path);
      const statement = file === undefined ? undefined : moduleStatements(file)[site.statement];
      const flags = statement as { exported?: boolean; defaultExport?: boolean } | undefined;
      const exported =
        flags?.exported === true
          ? parts.name
          : flags?.defaultExport === true
            ? "default"
            : undefined;
      const routed =
        entry !== undefined && entry.path === site.path && entry.declaration === statement
          ? "entry"
          : routedIds.has(row.id) || (exported === "default" && pageModule(site.path))
            ? "route"
            : undefined;
      // A `shell` node no route renders (a Router render-prop layout, a navigation holder) stays unknown.
      if (row.kind !== "component" && routed === undefined) continue;
      components[row.id] = {
        module,
        ...(exported === undefined ? {} : { export: exported }),
        ...(routed === undefined ? {} : { routed }),
      };
    }
  }
  return {
    collections,
    areas: areas.sort(),
    instances: recipeInstancesV1(projection),
    components,
    routes: handWrittenRoutesV1(projection),
    cruds: recipeCrudsV1(projection),
    declared: (collection) => blueprintDeclaredCollectionV1(norm.files, collection),
    ...(routing?.pages === "files"
      ? { filePages: { routing, files: norm.files, tableOf: libraryTemplateTableV1 } }
      : {}),
  };
}

/**
 * The facts a batch without a recipe expands against: only `instances`, which a CRUD
 * `assembly.create`'s related lists read (`crudRelatedListsV1`).
 */
export function recipeInstanceFactsV1(projection: ApplicationProjectionV1): RecipeFactsV1 {
  return { collections: {}, areas: [], instances: recipeInstancesV1(projection), components: {} };
}

/** The full path of each route of `projection` that renders no template page (`RecipeFactsV1.routes`). */
function handWrittenRoutesV1(projection: ApplicationProjectionV1): readonly string[] {
  const generated = new Set(
    projection.edges.flatMap((edge) =>
      edge.kind === "renders" && projection.details[edge.to]?.generatedBy !== undefined
        ? [edge.from]
        : [],
    ),
  );
  return projection.rows.flatMap((row) => {
    const parts = row.kind === "route" ? parseApplicationNodeIdV1(row.id) : undefined;
    return parts?.form === "route" && !generated.has(row.id) ? [parts.fullPath] : [];
  });
}

/** Each CRUD assembly of `projection`: its collection, read from its parts' roots, and its present parts. */
function recipeCrudsV1(projection: ApplicationProjectionV1): NonNullable<RecipeFactsV1["cruds"]> {
  const crud = new Set<string>(
    projection.rows.flatMap((row) =>
      row.kind === "assembly" && (row as { readonly name?: string }).name === "CRUD"
        ? [row.id]
        : [],
    ),
  );
  const cruds: Record<string, { collection?: string; parts: string[] }> = {};
  for (const detail of Object.values(projection.details)) {
    const by = detail.generatedBy;
    const link = by?.assembly;
    if (link === undefined || !crud.has(link.id)) continue;
    const row = (cruds[link.id] ??= { parts: [] });
    if (!row.parts.includes(link.part)) row.parts.push(link.part);
    row.collection ??= literalText((by!.fills as Recorded).collection);
  }
  return Object.fromEntries(
    Object.entries(cruds).flatMap(([id, row]) =>
      row.collection === undefined ? [] : [[id, { collection: row.collection, parts: row.parts }]],
    ),
  );
}

/** Each template instance of `projection` by id: every node of its recorded tree, root first. */
function recipeInstancesV1(
  projection: ApplicationProjectionV1,
): Readonly<Record<string, readonly RecipeInstanceNodeV1[]>> {
  const instances: Record<string, RecipeInstanceNodeV1[]> = {};
  for (const detail of Object.values(projection.details)) {
    const by = detail.generatedBy;
    if (by === undefined) continue;
    const nodes: RecipeInstanceNodeV1[] = [];
    const visit = (item: string, fills: Recorded, inherited: string | undefined) => {
      const collection = literalText(fills.collection) ?? inherited;
      const related = literalText(fills.relatedCollection);
      const parent = fills.parentField;
      const parentField =
        object(parent) && parent.kind === "field-path" && Array.isArray(parent.path)
          ? parent.path[0]
          : undefined;
      nodes.push({
        template: item,
        ...(collection === undefined ? {} : { collection }),
        ...(item === "library:RelatedRecordList" &&
        related !== undefined &&
        typeof parentField === "string"
          ? { listed: { collection: related, parentField } }
          : {}),
      });
      for (const fill of Object.values(fills)) {
        const children = !object(fill)
          ? []
          : fill.kind === "child-template"
            ? [fill]
            : fill.kind === "child-list" && Array.isArray(fill.items)
              ? fill.items
              : [];
        for (const child of children)
          if (object(child) && typeof child.item === "string" && object(child.fills))
            visit(child.item, child.fills, collection);
      }
    };
    visit(by.item, by.fills, undefined);
    instances[by.instance] = nodes;
  }
  return instances;
}

/**
 * A CRUD `assembly.create` that runs on the catalog path (a dirty draft or a draft-only turn)
 * appends no related lists: each relationship field reported `draft`.
 */
export function crudDraftRelatedListsV1(
  entry: ApplicationOperationV1,
): readonly ApplicationRelatedListV1[] | undefined {
  if (!crudRelatesV1(entry)) return undefined;
  const fields = blueprintFieldObjectV1(
    (entry as { readonly params: Readonly<Record<string, JsonValue>> }).params.fields,
  );
  return Object.entries(fields).flatMap(([field, row]) =>
    object(row) && row.type === "relationship" && typeof row.collection === "string"
      ? [{ field, collection: row.collection, skipped: "draft" as const }]
      : [],
  );
}

/** Whether `entry` is a CRUD `assembly.create` with a relationship field, whose related lists need the basis's instances. */
export function crudRelatesV1(entry: ApplicationOperationV1): boolean {
  if (entry.kind !== "assembly.create" || entry.blueprint !== "CRUD") return false;
  const fields = (entry.params as Readonly<Record<string, JsonValue>>).fields;
  return (
    Array.isArray(fields) && fields.some((field) => object(field) && field.type === "relationship")
  );
}

/**
 * A CRUD `assembly.create`'s related lists: for each relationship field of its `fields`, in order,
 * an `instance.update` appending a RelatedRecordList of the created collection, headed by its
 * default plural label, to the `sections` of the one instance holding a RecordDetail of the target
 * (`holdingInstances`), with LinkedRecords' fills: New on (labelled by the create's `createLabel`),
 * columns the created collection's but the relationship. Each field is reported: the instance appended to, or why it was skipped.
 * The target's record details are the basis's holders and the record pages of the CRUD creates of
 * it among `earlier`, the batch's planned entries: one in all gets the list, none is
 * `no-record-detail` and several `ambiguous`. A field whose target is in `options.later` (a later
 * request entry makes its record page) is left out and returned in `deferred`; `options.only`
 * plans just the fields it names, once the batch's every entry is planned. A created page takes it by reference to its
 * `record` part (planned in that create, `foldApplicationBatchV1`), reported without its instance
 * until the batch is planned (`applicationWriteResultV1`). A holder already listing the created
 * collection by that link is `listed`. The updates are ordinary entries: no assembly records them.
 */
function crudRelatedListsV1(
  entry: Extract<ApplicationOperationV1, { kind: "assembly.create" }>,
  earlier: readonly ApplicationOperationV1[],
  facts: RecipeFactsV1,
  options: {
    readonly except?: string;
    readonly headings?: "other";
    readonly later?: ReadonlySet<string>;
    readonly only?: ReadonlySet<string>;
  } = {},
):
  | {
      readonly report: readonly ApplicationBatchRelatedListV1[];
      readonly updates: readonly ApplicationOperationV1[];
      /** Each update's relationship field. */
      readonly appended: readonly string[];
      /** The fields left for after the batch's later entries (`options.later`). */
      readonly deferred: readonly string[];
    }
  | undefined {
  if (!crudRelatesV1(entry)) return undefined;
  const params = entry.params as Readonly<Record<string, JsonValue>>;
  const collection = params.collection as string;
  const fields = blueprintFieldObjectV1(params.fields);
  const report: ApplicationBatchRelatedListV1[] = [];
  const operations: JsonValue[] = [];
  /** Each operation's page: the planned index of the CRUD create that makes it, or none for an instance of the basis. */
  const pages: (number | undefined)[] = [];
  const appended: string[] = [];
  const deferred: string[] = [];
  const links = Object.entries(fields).flatMap(([name, field]) =>
    object(field) && field.type === "relationship" && typeof field.collection === "string"
      ? [name]
      : [],
  );
  for (const [name, field] of Object.entries(fields)) {
    if (!object(field) || field.type !== "relationship" || typeof field.collection !== "string")
      continue;
    if (name === options.except || (options.only !== undefined && !options.only.has(name)))
      continue;
    const target = field.collection;
    if (target !== collection && options.later?.has(target) === true) {
      deferred.push(name);
      continue;
    }
    const row = { field: name, collection: target };
    const paged = earlier.flatMap((other, index) =>
      crudRecordPageOf(other) === target ? [index] : [],
    );
    const holders = [...holdingInstances(facts, "RecordDetail", target), ...paged];
    const key = templateStoredKeyV1(name, { type: "relationship" })!;
    let page: number | string;
    if (target === collection) {
      report.push({ ...row, skipped: "self" });
      continue;
    } else if (holders.length !== 1) {
      report.push({ ...row, skipped: holders.length === 0 ? "no-record-detail" : "ambiguous" });
      continue;
    } else if (typeof holders[0] === "number") {
      page = holders[0];
      report.push(row);
    } else if (
      facts.instances[holders[0]!]!.some(
        (node) => node.listed?.collection === collection && node.listed.parentField === key,
      )
    ) {
      report.push({ ...row, skipped: "listed" });
      continue;
    } else {
      page = holders[0]!;
      report.push({ ...row, instance: page });
    }
    appended.push(name);
    pages.push(typeof page === "number" ? page : undefined);
    const { [name]: _link, ...shown } = fields;
    // A link collection's list is headed by its other side, such as Ingredients on a recipe's page.
    const other =
      options.headings === "other" && links.length === 2
        ? links.find((link) => link !== name)
        : undefined;
    operations.push({
      kind: "instance.update",
      // A planned page's placeholder, which its reference replaces once owned.
      id: typeof page === "number" ? "i:planned" : page,
      changes: {
        append: {
          template: { library: "RecordDetail" },
          slot: "sections",
          children: [
            {
              template: { library: "RelatedRecordList" },
              fills: {
                id: { kind: "scope-binding", name: "id" },
                relatedCollection: { kind: "literal", value: collection },
                parentField: { kind: "field-path", path: [key] },
                columns: {
                  kind: "literal",
                  value: blueprintColumnsOfV1(shown, params.titleField as string, []),
                },
                withCreate: { kind: "literal", value: true },
                ...(other === undefined
                  ? {}
                  : { title: { kind: "literal", value: pluralLabel(other) } }),
                ...(typeof params.createLabel === "string"
                  ? { createLabel: { kind: "literal", value: params.createLabel } }
                  : {}),
              },
            },
          ],
        },
      },
    });
  }
  const owned =
    operations.length === 0 ? [] : ownApplicationWriteRequestV1({ operations }).operations;
  return {
    report,
    updates: owned.map((update, at) =>
      pages[at] === undefined
        ? update
        : ({ ...update, id: { ref: pages[at]!, part: "record" } } as ApplicationOperationV1),
    ),
    appended,
    deferred,
  };
}

/** The field kinds a CRUD's `titleField` takes, as the CRUD blueprint declares them. */
const TITLE_KINDS: ReadonlySet<string> = new Set(
  (
    LIBRARY_BLUEPRINT_RECORDS.find((row) => row.name === "CRUD")!.params.titleField as {
      readonly kinds: readonly string[];
    }
  ).kinds,
);

/**
 * What a link collection's side `collection` needs so that its record page can list the links,
 * read before the link's CRUD among `earlier`, the batch's planned entries: `none` when it has a
 * record page or several (`crudRelatedListsV1` reports which); else, for a plain collection (no
 * template instance but its collection declaration, saved or an earlier `collection.create`), the
 * CRUD `assembly.create` over it that the expansion adds: its fields as declared, titled by its one
 * `title` or `name` field, else its one field of a title kind (a date the CRUD stamps, `stampWhen`,
 * titles none), in its area. Otherwise the entry the write should hold, or nothing to print, with
 * why: `pages` (another page shows it: a template instance, an earlier entry, or a hand-written page at the
 * CRUD's derived list route; the entry is the `assembly.update` that adds a CRUD's record page,
 * else a CRUD with `withListPage: false`), `title` (several fields could title it) or `untitled`
 * (no field can).
 */
function sideCrudV1(
  collection: string,
  earlier: readonly ApplicationOperationV1[],
  facts: RecipeFactsV1,
):
  | { readonly kind: "none" }
  | { readonly kind: "crud"; readonly entry: ApplicationOperationV1 }
  | {
      readonly kind: "refused";
      readonly reason: "pages" | "title" | "untitled";
      readonly entry?: ApplicationOperationV1;
      /** `entry` replaces the write's own CRUD of the side, sent without its record page. */
      readonly replaces?: true;
    } {
  const paged =
    holdingInstances(facts, "RecordDetail", collection).length > 0 ||
    earlier.some((entry) => crudRecordPageOf(entry) === collection);
  if (paged) return { kind: "none" };
  // The write's own CRUD of this collection without its record page: that entry with it.
  const sent = earlier.find(
    (entry) =>
      entry.kind === "assembly.create" &&
      entry.blueprint === "CRUD" &&
      (entry.params as Recorded).collection === collection &&
      (entry.params as Recorded).withRecordPage === false,
  );
  if (sent !== undefined)
    return {
      kind: "refused",
      reason: "pages",
      entry: {
        ...sent,
        params: { ...(sent as { readonly params: Recorded }).params, withRecordPage: true },
      } as ApplicationOperationV1,
      replaces: true,
    };
  const created = earlier.find(
    (entry): entry is Extract<ApplicationOperationV1, { kind: "collection.create" }> =>
      entry.kind === "collection.create" && entry.name === collection,
  );
  const declared = created === undefined ? facts.declared?.(collection) : undefined;
  if (created === undefined && declared === undefined) return { kind: "none" };
  // A planned `{ref: n}` names the collection entry n creates.
  const named = (value: JsonValue | undefined): JsonValue | undefined =>
    isApplicationRefV1(value) ? (createdCollectionOf(earlier[value.ref]!) ?? value) : value;
  const fields: Recorded[] =
    created !== undefined
      ? (created.fields as unknown as Recorded[]).map((field) =>
          field.collection === undefined
            ? field
            : { ...field, collection: named(field.collection)! },
        )
      : Object.entries(declared!).flatMap(([name, row]) =>
          row.type === "join" ? [] : [{ name, ...(row as unknown as Recorded) }],
        );
  const titled = fields.filter(
    (field) => TITLE_KINDS.has(field.type as string) && field.stampWhen === undefined,
  );
  const named_ = titled.filter((field) => field.name === "title" || field.name === "name");
  const title = (named_.length === 1 ? named_ : titled.length === 1 ? titled : [])[0];
  const area =
    created !== undefined
      ? (created as { readonly area?: JsonValue }).area
      : facts.collections[collection]?.area;
  const entry = (titleField: JsonValue, withListPage = true): ApplicationOperationV1 =>
    ({
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection,
        fields,
        titleField,
        ...(withListPage ? {} : { withListPage: false }),
      },
      ...(area === undefined ? {} : { area }),
    }) as unknown as ApplicationOperationV1;
  // A CRUD of this collection without its record page: adding that page is the one change.
  const unpaged = Object.entries(facts.cruds ?? {}).find(
    ([, row]) => row.collection === collection && !row.parts.includes("record"),
  )?.[0];
  if (unpaged !== undefined)
    return {
      kind: "refused",
      reason: "pages",
      entry: {
        kind: "assembly.update",
        id: unpaged,
        changes: { params: { withRecordPage: true } },
      } as unknown as ApplicationOperationV1,
    };
  const pages = [
    ...(facts.routes?.includes(collectionRoutePathV1(collection)) === true ? [collection] : []),
    ...Object.values(facts.instances).filter(
      (nodes) => nodes[0]?.collection === collection && nodes[0].template !== "library:Collection",
    ),
    ...earlier.filter(
      (entry) =>
        (entry.kind === "assembly.create" &&
          (entry.params as Recorded).collection === collection) ||
        (entry.kind === "instance.create" &&
          literalText((entry.fills as Recorded | undefined)?.collection) === collection),
    ),
  ];
  if (titled.length === 0) return { kind: "refused", reason: "untitled" };
  if (pages.length > 0)
    return { kind: "refused", reason: "pages", entry: entry((title ?? titled[0]!).name!, false) };
  if (title === undefined)
    return { kind: "refused", reason: "title", entry: entry(titled[0]!.name!) };
  return { kind: "crud", entry: entry(title.name!) };
}

/** KST_RECIPE_PARAM_INVALID's closed reasons, and `unknown` for a name the recipe does not declare. */
const RECIPE_PARAM_REFUSAL_REASONS_V1 = Object.freeze([
  "unknown",
  "missing",
  "kind",
  "unknown-collection",
  "unknown-instance",
  "holds",
  "unknown-component",
  "routed",
  "not-exported",
  "area-exists",
  "unknown-area",
  "no-area",
  "no-record-page",
] as const);
type RecipeParamRefusalReasonV1 = (typeof RECIPE_PARAM_REFUSAL_REASONS_V1)[number];

/** One bad parameter: its name, why, and what the facts offer in its place. */
interface RecipeParamProblemV1 {
  readonly param: string;
  readonly reason: RecipeParamRefusalReasonV1;
  readonly candidates?: readonly string[];
  /**
   * The one value the sent one stands for, by `rule`, said in `text`: the refusal names it as a
   * rewrite (KST_APPLICATION_WRITE_REWRITTEN) when every problem has one of that rule.
   */
  readonly reading?: {
    readonly applied: JsonValue;
    readonly rule: "self-reference" | "part-collection";
    readonly text: string;
  };
}

/** A reference as a refusal shows it: `{ref: 1, key: "crud"}`. */
const refText = ({ ref, key, part }: ApplicationRefV1): string =>
  `{ref: ${String(ref)}${key === undefined ? "" : `, key: "${key}"`}${part === undefined ? "" : `, part: "${part}"`}}`;

/** Whether recipe value `value` holds a reference to a recipe entry (`ref`). */
const holdsEntryRef = (value: unknown): boolean =>
  Array.isArray(value)
    ? value.some(holdsEntryRef)
    : object(value) && (value.$recipe === "ref" || Object.values(value).some(holdsEntryRef));

/**
 * The `instance` parameters of `record` that take the record page an earlier entry of the write
 * creates, as `{ref: n}`: each is only ever the id of an `append` whose children hold no
 * reference, so the page's create takes the append (`foldApplicationBatchV1`).
 */
function pageRefParams(record: LibraryRecipeRecordV1): ReadonlySet<string> {
  const taking = new Set(
    Object.entries(record.params).flatMap(([name, decl]) =>
      decl.kind === "instance" ? [name] : [],
    ),
  );
  for (const { entry } of record.entries) {
    const { id, ...rest } = entry as Readonly<Record<string, LibraryRecipeValueV1>>;
    const appendsTo =
      entry.kind === "instance.update" && id !== undefined && isHole(id) && id.$recipe === "param"
        ? id.param
        : undefined;
    if (appendsTo !== undefined && holdsEntryRef(rest)) taking.delete(appendsTo);
    const fed = (appendsTo === undefined ? entry : rest) as LibraryRecipeValueV1;
    for (const name of paramsFeeding(fed, new Set())) taking.delete(name);
  }
  return taking;
}

/**
 * The order a missing collection or record page needs. A `collection({fromArea})` parameter
 * naming a collection a later entry of the write creates: move that create before the recipe.
 * Otherwise, for each RecordDetail `instance` parameter whose collection parameter names no
 * collection, or which no instance can fill: the earlier entry of the write creating that
 * collection's record page, else a CRUD `assembly.create` of it to put before the recipe in the
 * same write, the parameter then naming either by reference (`pageRefParams`; one that takes no
 * reference: the CRUD in a write of its own, then the recipe again with its record part's id),
 * leaving out each `component` parameter in `without`.
 */
function recipeTargetOrder(
  record: LibraryRecipeRecordV1,
  problems: readonly RecipeParamProblemV1[],
  given: Readonly<Record<string, JsonValue>>,
  without: readonly string[],
  batch: RecipeBatchFactsV1 | undefined,
): readonly string[] {
  const of = (param: string, reasons: readonly RecipeParamRefusalReasonV1[]) =>
    problems.find((row) => row.param === param && reasons.includes(row.reason));
  const later = (param: string) => {
    const name = given[param];
    return typeof name === "string" && of(param, ["unknown-collection"]) !== undefined
      ? batch?.later[name]
      : undefined;
  };
  const moves = Object.keys(record.params).flatMap((param) => {
    const kind = later(param);
    if (kind === undefined) return [];
    // An instance parameter over it given a reference names the moved entry by its new index.
    const renamed = Object.entries(record.params).flatMap(([name, decl]) =>
      decl.kind === "instance" && decl.of === param && isApplicationRefV1(given[name])
        ? [name]
        : [],
    );
    return [
      `Move the ${kind} of ${given[param] as string} before this entry` +
        renamed.map((name) => `, set ${name} to {ref: <its new index>}`).join("") +
        `${renamed.length === 0 ? "" : ","} and send the write again.`,
    ];
  });
  const takesRefs = pageRefParams(record);
  const leaveOut = without.length === 0 ? "" : `, leave ${without.join(" and ")} out`;
  const pages = Object.entries(record.params).flatMap(([name, decl]) => {
    if (decl.kind !== "instance" || decl.holds !== "RecordDetail") return [];
    const target = given[decl.of];
    const missing = of(decl.of, ["unknown-collection"]) !== undefined;
    const unfilled = of(name, ["unknown-instance", "holds"]);
    // A saved record page of the target: the parameter takes its id.
    const saved = missing ? [] : (unfilled?.candidates ?? []);
    if (typeof target === "string" && later(decl.of) === undefined && saved.length > 0)
      return [
        `Set ${name} to ${
          saved.length === 1
            ? `${JSON.stringify(saved[0])}, the saved record page of ${target}`
            : `one of the saved record pages of ${target}, ${saved
                .slice(0, -1)
                .map((id) => JSON.stringify(id))
                .join(", ")} or ${JSON.stringify(saved.at(-1))}`
        }${leaveOut}, and send the write again. Check: the result's status is "saved".`,
      ];
    if (
      typeof target !== "string" ||
      later(decl.of) !== undefined ||
      (!missing && unfilled?.candidates?.length !== 0)
    )
      return [];
    if (!takesRefs.has(name))
      return [
        `No record page shows ${target} yet. In order: 1. An application_write holding only an assembly.create with blueprint CRUD and params.collection ${target}` +
          `${missing ? `; it also creates ${target}` : ""}. ` +
          `2. ${record.name} again${without.length === 0 ? "" : ` without ${without.join(" and ")}`}, with ${name} set to step 1's record part id ` +
          "(its result's entries[0].assembly.parts.record.id, an `i:` id).",
      ];
    const page = batch?.pages.find((row) => row.collection === target);
    if (page !== undefined)
      return [
        `Entry ${page.entry} of this write creates the record page of ${target}: set ${name} to ` +
          `${refText({ ref: page.entry, ...(page.key === undefined ? {} : { key: page.key }) })}${leaveOut}, and send the write again.`,
      ];
    return [
      `No record page shows ${target} yet. Put an assembly.create with blueprint CRUD and params.collection ${target} ` +
        `before this entry in the same application_write${missing ? `; it also creates ${target}` : ""}. ` +
        `Then set ${name} to {ref: <that entry's index>}${leaveOut}, and send the write again.`,
    ];
  });
  // A collection parameter no instance parameter reads (ManyToMany's sides): a saved collection of
  // the same singular is the one meant; else a CRUD create of it goes first.
  const sides = Object.entries(record.params).flatMap(([name, decl]) => {
    const value = given[name];
    const problem = of(name, ["unknown-collection"]);
    if (
      decl.kind !== "collection" ||
      decl.fromArea !== true ||
      typeof value !== "string" ||
      problem === undefined ||
      later(name) !== undefined ||
      Object.values(record.params).some((other) => other.kind === "instance" && other.of === name)
    )
      return [];
    const similar = problem.candidates?.find((row) => singularKey(row) === singularKey(value));
    return [{ name, value, ...(similar === undefined ? {} : { similar }) }];
  });
  const renames = sides.flatMap(({ name, similar }) =>
    similar === undefined
      ? []
      : [
          `Set ${name} to ${JSON.stringify(similar)}, the saved collection, and send the write again.`,
        ],
  );
  const creates = sides.flatMap(({ value, similar }) =>
    similar === undefined
      ? [
          JSON.stringify({
            kind: "assembly.create",
            blueprint: "CRUD",
            params: {
              collection: value,
              fields: [{ name: "name", type: "text", required: true }],
              titleField: "name",
            },
          }),
        ]
      : [],
  );
  const create =
    creates.length === 0
      ? []
      : [
          `Put ${creates.length === 1 ? "this entry" : "these entries"} before this recipe.expand in the same application_write, ` +
            `and send the write again: ${creates.join(" ")}; ` +
            `in ${creates.length === 1 ? "it" : "each"}, replace the name field with the collection's fields. Check: the status is "saved".`,
        ];
  return [...moves, ...pages, ...renames, ...create];
}

/**
 * KST_RECIPE_PARAM_INVALID `recipe-param`: every bad parameter of one recipe's values. A refused
 * optional `component` parameter no component can fill says to leave it out, unless the target
 * order already resends the recipe without it.
 */
function recipeParamRefusal(
  record: LibraryRecipeRecordV1,
  problems: readonly (RecipeParamProblemV1 & { readonly message: string })[],
  given: Readonly<Record<string, JsonValue>> = {},
  batch?: RecipeBatchFactsV1,
): GateDiagnostic {
  const without = problems
    .filter((row) => row.reason === "unknown-component" && row.candidates?.length === 0)
    .map((row) => row.param);
  const order = recipeTargetOrder(record, problems, given, without, batch);
  const text = ({ param, candidates, message }: (typeof problems)[number]): string => {
    const decl = record.params[param];
    return decl?.kind === "component" &&
      decl.optional === true &&
      candidates?.length === 0 &&
      (order.length === 0 || !without.includes(param))
      ? `${message}; no component in this project can be ${param}, and it is optional, so leave ${param} out`
      : message;
  };
  // Every problem with a reading of one rule: the sent params read as those values.
  const rule = problems[0]?.reading?.rule;
  const read =
    rule !== undefined &&
    problems.every((row) => row.reading?.rule === rule && Object.hasOwn(given, row.param));
  const rewrite = read
    ? rewriteParamsV1({
        rule,
        members: true,
        sent: Object.fromEntries(problems.map((row) => [row.param, given[row.param]!])),
        applied: Object.fromEntries(problems.map((row) => [row.param, row.reading!.applied])),
        text: problems.map((row) => row.reading!.text).join("; "),
      })
    : {};
  return Object.freeze({
    code: "KST_RECIPE_PARAM_INVALID",
    fault: "user" as const,
    message:
      `Recipe ${record.name} cannot expand with these parameters: ${problems.map(text).join("; ")}` +
      (order.length === 0 ? "" : `. ${order.join(" ")}`),
    repair: Object.freeze({
      id: "fix-recipe-params",
      params: Object.freeze({
        ...rewrite,
        recipe: record.name,
        problems: Object.freeze(
          problems.map(({ message: _message, reading: _reading, ...problem }) =>
            Object.freeze({
              ...problem,
              ...(problem.candidates === undefined
                ? {}
                : { candidates: Object.freeze([...problem.candidates]) }),
            }),
          ),
        ),
      }),
    }),
  });
}

/**
 * KST_RECIPE_NOT_FOUND `recipe-not-found`: no library recipe has this name. A name the library
 * holds as a blueprint or template says how to send it as that (`libraryKindHintV1`), for a
 * `template_read` (`read`) or an `application_write` entry (`write`) with its `params`.
 */
export function recipeNotFoundV1(
  name: string,
  context: "read" | "write" = "read",
  params?: JsonValue,
): GateDiagnostic {
  const hint = libraryKindHintV1(name, "recipe", context, params);
  return Object.freeze({
    code: "KST_RECIPE_NOT_FOUND",
    fault: "user" as const,
    message:
      hint === undefined
        ? `The catalog has no recipe ${name}; choose one template_search lists`
        : `The catalog has no recipe ${name}. ${hint}`,
    repair: Object.freeze({
      id: "choose-catalog-recipe",
      params: Object.freeze({ recipe: name, reason: "recipe-not-found" }),
    }),
  });
}

/** The library recipe named `name`. */
export function libraryRecipeV1(
  name: string,
  records: readonly LibraryRecipeRecordV1[] = LIBRARY_RECIPE_RECORDS,
): LibraryRecipeRecordV1 | undefined {
  return records.find((record) => record.name === name);
}

/** A static URL path: `/`, or `/`-separated segments of letters, digits, `-` and `_`. */
const STATIC_PATH = /^\/(?:[\w-]+(?:\/[\w-]+)*)?$/u;

/**
 * The parameters some route placement of `record` takes whole as its `routePath`, alone or as a
 * `first-set` value: each value must be a static path.
 */
function routePathParams(record: LibraryRecipeRecordV1): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (value: LibraryRecipeValueV1 | undefined): void => {
    if (value === undefined || !isHole(value)) return;
    if (value.$recipe === "param") names.add(value.param);
    else if (value.$recipe === "when") visit(value.value);
    else if (value.$recipe === "first-set") value.values.forEach(visit);
  };
  for (const { entry } of record.entries) {
    const placement = entry.placement as Readonly<Record<string, LibraryRecipeValueV1>> | undefined;
    if (placement?.kind === "route") visit(placement.routePath);
  }
  return names;
}

const defaultOf = (decl: LibraryRecipeParamV1): JsonValue | undefined =>
  ("default" in decl ? decl.default : undefined) as JsonValue | undefined;
const hasDefault = (decl: LibraryRecipeParamV1): boolean => defaultOf(decl) !== undefined;
/** The collection parameter whose value's singular a left-out text parameter takes, if any. */
const singularOf = (decl: LibraryRecipeParamV1): string | undefined =>
  decl.kind === "text" ? decl.singularOf : undefined;
/** A parameter's `default`, else `optional: true` when it may be left out (a `singularOf` one too); a required one has neither. */
const defaultOrOptional = (
  decl: LibraryRecipeParamV1,
): { readonly default: JsonValue } | { readonly optional: true } | Record<string, never> =>
  hasDefault(decl)
    ? { default: defaultOf(decl)! }
    : decl.optional === true || singularOf(decl) !== undefined
      ? { optional: true as const }
      : {};
/** Parameter `name`'s value: the given one, else its default; one that need not be given is not given as null or "". */
function paramValue(
  decl: LibraryRecipeParamV1,
  given: Readonly<Record<string, JsonValue>>,
  name: string,
): JsonValue | undefined {
  const blank =
    (given[name] === null || given[name] === "") &&
    (decl.optional === true || hasDefault(decl) || singularOf(decl) !== undefined);
  return Object.hasOwn(given, name) && !blank ? given[name]! : defaultOf(decl);
}
const sorted = (values: Iterable<string>): readonly string[] =>
  [...values].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

/** The instances that hold exactly one `holds` node, which reads `collection`. */
function holdingInstances(
  facts: RecipeFactsV1,
  holds: string,
  collection: string,
): readonly string[] {
  return sorted(
    Object.entries(facts.instances).flatMap(([id, nodes]) => {
      const held = nodes.filter((node) => node.template === `library:${holds}`);
      return held.length === 1 && held[0]!.collection === collection ? [id] : [];
    }),
  );
}
/** The components a `component` parameter takes: exported, and neither the client entry nor a route's. */
const exportedComponents = (facts: RecipeFactsV1): readonly string[] =>
  sorted(
    Object.entries(facts.components).flatMap(([id, row]) =>
      row.export === undefined || row.routed !== undefined ? [] : [id],
    ),
  );

/**
 * The values of `record`'s parameters: each given or defaulted one that fits its kind and the
 * facts, components as `{module, export}`; an absent optional parameter has none. One that is
 * optional or has a default, given null or "", is absent. Every bad one is a problem, in
 * declaration order after undeclared names.
 */
function recipeParamValues(
  record: LibraryRecipeRecordV1,
  given: Readonly<Record<string, JsonValue>>,
  facts: RecipeFactsV1,
): {
  readonly values: ReadonlyMap<string, JsonValue>;
  readonly problems: readonly (RecipeParamProblemV1 & { readonly message: string })[];
  readonly link?: RecipeLinkFromFieldsV1;
} {
  const values = new Map<string, JsonValue>();
  const problems: (RecipeParamProblemV1 & { message: string })[] = [];
  const problem = (
    param: string,
    reason: RecipeParamRefusalReasonV1,
    message: string,
    candidates?: readonly string[],
    reading?: RecipeParamProblemV1["reading"],
  ) =>
    problems.push({
      param,
      reason,
      message: `${param}: ${message}`,
      ...(candidates === undefined ? {} : { candidates }),
      ...(reading === undefined ? {} : { reading }),
    });
  for (const name of Object.keys(given)) {
    if (!Object.hasOwn(record.params, name))
      problem(
        name,
        "unknown",
        `${record.name} has no parameter ${name}; its parameters are ${Object.keys(record.params).join(", ")}`,
      );
  }
  const creates = "create" in record.area ? record.area.create : undefined;
  const routePaths = routePathParams(record);
  const takesRefs = pageRefParams(record);
  /**
   * A left-out optional instance parameter takes the one instance that can fill it: a saved one
   * holding its template over its collection, or, for a RecordDetail parameter that takes a
   * reference, the record page an earlier entry of the write creates. Several refuse naming them;
   * none leave it absent.
   */
  const instanceDefault = (
    name: string,
    decl: Extract<LibraryRecipeParamV1, { readonly kind: "instance" }>,
  ): void => {
    const of = values.get(decl.of) as string | undefined;
    if (of === undefined) return;
    const saved = holdingInstances(facts, decl.holds, of);
    const planned =
      decl.holds === "RecordDetail" && takesRefs.has(name)
        ? (facts.batch?.pages ?? []).filter((row) => row.collection === of)
        : [];
    if (saved.length + planned.length === 1) {
      values.set(name, saved[0] ?? { ref: planned[0]!.planned, part: "record" });
      return;
    }
    if (saved.length + planned.length === 0) return;
    const candidates = [
      ...saved,
      ...planned.map((row) =>
        refText({ ref: row.entry, ...(row.key === undefined ? {} : { key: row.key }) }),
      ),
    ];
    problem(
      name,
      "missing",
      `left out, and ${candidates.length} record pages show ${of} (${candidates.join(", ")}); set ${name} to the one that lists the records`,
      candidates,
    );
  };
  // Instance and `singularOf` parameters read their collection parameter's value, so they come
  // after every other.
  const late = (decl: LibraryRecipeParamV1) =>
    decl.kind === "instance" ? 2 : singularOf(decl) !== undefined ? 1 : 0;
  const order = Object.entries(record.params).sort(
    ([, left], [, right]) => late(left) - late(right),
  );
  /** Each `singularOf` parameter left out, by name: the collection parameter it took its value from. */
  const derived = new Map<string, string>();
  for (const [name, decl] of order) {
    let value = paramValue(decl, given, name);
    const of = singularOf(decl);
    if (value === undefined && of !== undefined) {
      const collection = values.get(of);
      if (typeof collection !== "string") continue;
      derived.set(name, of);
      values.set(name, singularKey(collection));
      continue;
    }
    if (value === undefined) {
      if (decl.optional !== true) problem(name, "missing", "required, and it has no default");
      else if (decl.kind === "instance") instanceDefault(name, decl);
      continue;
    }
    switch (decl.kind) {
      case "area": {
        if (!isApplicationAreaSlugV1(value)) {
          problem(
            name,
            "kind",
            `must be an area slug, [a-z][a-z0-9-]*, not ${JSON.stringify(value)}`,
          );
          continue;
        }
        if (name === creates && facts.areas.includes(value)) {
          problem(
            name,
            "area-exists",
            `area ${value} exists, and the recipe creates a new area; choose another slug`,
          );
          continue;
        }
        if (name !== creates && !facts.areas.includes(value)) {
          problem(name, "unknown-area", `no tag or record names area ${value}`, facts.areas);
          continue;
        }
        values.set(name, value);
        continue;
      }
      case "component": {
        if (typeof value !== "string" || value === "") {
          problem(
            name,
            "kind",
            "must be a component's node id as application_read gives it (decl:<module stem>#<name>)",
            exportedComponents(facts),
          );
          continue;
        }
        const component = facts.components[value];
        if (component === undefined) {
          problem(
            name,
            "unknown-component",
            `${value} is no component node`,
            exportedComponents(facts),
          );
          continue;
        }
        if (component.routed !== undefined) {
          // With none to choose from, an optional one's refusal says to leave it out instead (`recipeParamRefusal`).
          const candidates = exportedComponents(facts);
          problem(
            name,
            "routed",
            `component ${value} is ${component.routed === "entry" ? "the client entry" : "a route's component"}, ` +
              "which another component must not render" +
              (decl.optional === true && candidates.length === 0
                ? ""
                : "; choose another component"),
            candidates,
          );
          continue;
        }
        if (component.export === undefined) {
          problem(
            name,
            "not-exported",
            `component ${value} is not exported by its module ${component.module}`,
            exportedComponents(facts),
          );
          continue;
        }
        values.set(name, { module: component.module, export: component.export });
        continue;
      }
      case "instance": {
        const batch = facts.batch;
        if (batch !== undefined && isApplicationRefV1(value) && !takesRefs.has(name)) {
          const of = values.get(decl.of) as string | undefined;
          problem(
            name,
            "unknown-instance",
            "takes a saved instance's id (i:…); a reference to an entry of this write is not one",
            of === undefined ? undefined : holdingInstances(facts, decl.holds, of),
          );
          continue;
        }
        if (batch !== undefined && isApplicationRefV1(value)) {
          // The record page an earlier entry of the write creates: the append names its `record` part.
          const shown = refText(value);
          const ref = value;
          const page =
            ref.part === undefined || ref.part === "record"
              ? batch.pages.find((row) => row.entry === ref.ref && row.key === ref.key)
              : undefined;
          const of = values.get(decl.of) as string | undefined;
          if (page === undefined) {
            const candidates =
              of === undefined ? undefined : holdingInstances(facts, decl.holds, of);
            // Its own entry, with one saved page of the collection and none an entry of the write
            // creates (an off-by-one ref to it is a second reading), is that page.
            const own =
              value.ref === batch.index &&
              value.key === undefined &&
              value.part === undefined &&
              candidates?.length === 1 &&
              !batch.pages.some((row) => row.collection === of) &&
              !batch.laterPages.includes(of!);
            problem(
              name,
              "unknown-instance",
              typeof value.ref === "number" && value.ref >= batch.index
                ? `${shown} names entry ${String(value.ref)}, which does not come before this entry (entry ${batch.index})`
                : `${shown} names no record page an earlier entry of this write creates`,
              candidates,
              own
                ? {
                    applied: candidates[0]!,
                    rule: "self-reference",
                    text: `${name} was ${shown}, its own entry. A {ref: n} names an earlier entry (entries count from 0), and ${candidates[0]!} is the one saved record page of ${of!}, so Karst wrote "${candidates[0]!}" there`,
                  }
                : undefined,
            );
            continue;
          }
          if (of === undefined) continue;
          if (page.collection !== of) {
            problem(
              name,
              "holds",
              `${shown} is the record page of ${page.collection}, not ${decl.of} ${of}`,
              holdingInstances(facts, decl.holds, of),
            );
            continue;
          }
          values.set(name, { ref: page.planned, part: "record" });
          continue;
        }
        if (typeof value !== "string" || value === "") {
          problem(name, "kind", "must be a template instance's id (i:…)");
          continue;
        }
        const of = values.get(decl.of) as string | undefined;
        const candidates = of === undefined ? undefined : holdingInstances(facts, decl.holds, of);
        const nodes = facts.instances[value];
        if (nodes === undefined) {
          problem(name, "unknown-instance", `no template instance ${value}`, candidates);
          continue;
        }
        // A parameter whose collection parameter is bad is not checked against it.
        if (of === undefined) continue;
        const held = nodes.filter((node) => node.template === `library:${decl.holds}`);
        if (held.length !== 1 || held[0]!.collection !== of) {
          problem(
            name,
            "holds",
            held.length === 0
              ? `${value} holds no ${decl.holds}`
              : held.length > 1
                ? `${value} holds ${held.length} ${decl.holds} nodes, and the recipe needs one`
                : `${value}'s ${decl.holds} reads ${held[0]!.collection ?? "no collection"}, not ${decl.of} ${of}`,
            candidates,
          );
          continue;
        }
        values.set(name, value);
        continue;
      }
      default: {
        // A `collection({fromArea})` parameter's {ref: n} names the collection that entry n of the
        // write names: a `collection.create`'s, or a `CRUD` create's (made or reused).
        if (
          decl.kind === "collection" &&
          decl.fromArea === true &&
          facts.batch !== undefined &&
          isApplicationRefV1(value)
        ) {
          const batch = facts.batch;
          const ref = value;
          const row = batch.collections.find(
            (item) => item.entry === ref.ref && item.key === ref.key,
          );
          const made = ref.part === undefined ? row : undefined;
          if (made === undefined) {
            const { part: _part, ...entry } = ref;
            // A part of a CRUD create shows that create's one collection.
            const part =
              ref.part !== undefined && row?.parts?.includes(ref.part) === true
                ? {
                    applied: entry as JsonValue,
                    rule: "part-collection" as const,
                    text: `${name} was ${refText(ref)}, a part of entry ${String(ref.ref)}'s CRUD create, and a collection parameter takes the entry, whose collection is ${row.collection}: Karst wrote ${refText(entry)}`,
                  }
                : undefined;
            problem(
              name,
              "unknown-collection",
              typeof ref.ref === "number" && ref.ref >= batch.index
                ? `${refText(ref)} names entry ${String(ref.ref)}, which does not come before this entry (entry ${batch.index})`
                : row !== undefined
                  ? `${refText(ref)} names part ${ref.part!} of entry ${String(ref.ref)}, and a collection parameter takes the entry itself, whose collection is ${row.collection}: send ${refText(entry)}`
                  : `${refText(ref)} names entry ${String(ref.ref)}, which creates no collection; name the collection, or reference a collection.create or CRUD assembly.create before this entry`,
              sorted(Object.keys(facts.collections)),
              part,
            );
            continue;
          }
          value = made.collection;
        }
        const expected = blueprintParamWrongKindV1(decl as LibraryBlueprintParamV1, value);
        if (expected !== undefined) {
          problem(name, "kind", `must be ${expected}`);
          continue;
        }
        if (routePaths.has(name) && !STATIC_PATH.test(value as string)) {
          problem(
            name,
            "kind",
            `must be a static path, / or /-separated segments of letters, digits, - and _ such as /tasks, not ${JSON.stringify(value)}`,
          );
          continue;
        }
        if (
          decl.kind === "collection" &&
          decl.fromArea === true &&
          !Object.hasOwn(facts.collections, value as string)
        ) {
          problem(
            name,
            "unknown-collection",
            `no collection ${value as string}`,
            sorted(Object.keys(facts.collections)),
          );
          continue;
        }
        values.set(name, value);
      }
    }
  }
  // A left-out name taking a name another `singularOf` parameter holds, as the second side of a
  // link of a collection to itself does, names no field of its own.
  for (const [name, of] of derived) {
    // Both values are strings: a derived one is `singularKey`'s, its collection parameter's checked.
    const singular = values.get(name) as string;
    const side = values.get(of) as string;
    const other = Object.entries(record.params).find(
      ([other, decl]) =>
        other !== name &&
        singularOf(decl) !== undefined &&
        values.get(other) === singular &&
        (!derived.has(other) ||
          [...derived.keys()].indexOf(other) < [...derived.keys()].indexOf(name)),
    )?.[0];
    if (other === undefined) continue;
    values.delete(name);
    problem(
      name,
      "missing",
      `left out, it is ${singular}, the singular of ${of} ${side}, which ${other} is too; give ${name} the name of the second side's role, such as mentor or friend`,
    );
  }
  // A field parameter naming a relationship the recipe adds (a `singularOf` value), where it takes
  // no relationship, such as ManyToMany's titleField "recipe": it takes an own field.
  for (const [name, decl] of Object.entries(record.params)) {
    if (decl.kind !== "field" || decl.kinds === undefined || decl.kinds.includes("relationship"))
      continue;
    const value = values.get(name);
    if (
      typeof value !== "string" ||
      !Object.entries(record.params).some(
        ([other, row]) => singularOf(row) !== undefined && values.get(other) === value,
      )
    )
      continue;
    const own = Object.entries(record.params).flatMap(([fields, row]) => {
      const list = row.kind === "fields" ? values.get(fields) : undefined;
      return Array.isArray(list)
        ? list.flatMap((item) =>
            object(item) &&
            typeof item.name === "string" &&
            typeof item.type === "string" &&
            decl.kinds!.includes(item.type)
              ? [item.name]
              : [],
          )
        : [];
    })[0];
    values.delete(name);
    problem(
      name,
      "kind",
      own === undefined
        ? 'takes an own field: add an own field to fields, such as {"name":"note","type":"text"}, and name it here'
        : `takes an own field, such as ${own}`,
    );
  }
  // An added area is the area of its collection parameter's collection; with `optional`, a
  // collection in no area adds the creates to none.
  if ("of" in record.area && record.area.optional !== true && values.has(record.area.of)) {
    const collection = values.get(record.area.of) as string;
    if (facts.collections[collection]?.area === undefined) {
      problem(
        record.area.of,
        "no-area",
        `collection ${collection} belongs to no area, and the recipe adds to its collection's area; tag the collection into one first`,
        sorted(
          Object.entries(facts.collections).flatMap(([name, row]) =>
            row.area === undefined ? [] : [name],
          ),
        ),
      );
      values.delete(record.area.of);
    }
  }
  const sent = given;
  let linked: RecipeLinkFromFieldsV1 | undefined;
  // A `withField` appends its fields to a fields parameter. A list entry that is one of them (its
  // name and type, a relationship's target, no member the field lacks) is that field's own spec:
  // it leaves the list, and its `required` sets the toggle the field's `when` reads. Another entry
  // of that name refuses, and so, under the conditions below, another relationship to the target.
  const visit = (value: LibraryRecipeValueV1, key: string): void => {
    if (Array.isArray(value)) return value.forEach((item) => visit(item, key));
    if (!object(value)) return;
    Object.values(value).forEach((item) => visit(item as LibraryRecipeValueV1, key));
    if (!isHole(value) || value.$recipe !== "with-field") return;
    const siblings = value.added.flatMap((field) => {
      const name = object(field)
        ? recipeValue((field as Recorded).name as LibraryRecipeValueV1)
        : {};
      return typeof name.value === "string" ? [name.value] : [];
    });
    for (const field of value.added)
      if (object(field)) visitAdded({ fields: value.fields }, field as Recorded, key, siblings);
  };
  /** A recipe value: a parameter's, with the parameter, or a literal. */
  const recipeValue = (member: LibraryRecipeValueV1): { from?: string; value?: JsonValue } =>
    isHole(member) && member.$recipe === "param"
      ? { from: member.param, value: values.get(member.param) }
      : { value: member as JsonValue };
  const visitAdded = (
    value: { readonly fields: string },
    field: Recorded,
    key: string,
    siblings: readonly string[],
  ): void => {
    const { from, value: name } = recipeValue(field.name as LibraryRecipeValueV1);
    const list = values.get(value.fields);
    if (typeof name !== "string" || !Array.isArray(list)) return;
    const target =
      field.type === "relationship"
        ? recipeValue(field.collection as LibraryRecipeValueV1).value
        : undefined;
    /** Takes `row` as the field's spec, or gives false when it is not one. */
    const adopt = (row: Recorded, as: string): boolean => {
      if (
        row.type !== field.type ||
        (field.type === "relationship" && row.collection !== target) ||
        Object.keys(row).some((member) => !Object.hasOwn(field, member))
      )
        return false;
      // Every member is checked before any toggle is set, so a row that is not the field's spec
      // leaves the toggles as they were.
      const toggles: [string, JsonValue][] = [];
      for (const member of ["required", "unique"] as const) {
        const spec = field[member];
        if (row[member] === undefined) continue;
        const toggle =
          isHole(spec) &&
          spec.$recipe === "when" &&
          "toggle" in spec.condition &&
          spec.condition.not !== true &&
          spec.value === true
            ? spec.condition.toggle
            : undefined;
        if (toggle === undefined || typeof row[member] !== "boolean") {
          if (row[member] !== (spec ?? false)) return false;
        } else if (values.has(toggle)) {
          const explicit =
            Object.hasOwn(sent, toggle) && sent[toggle] !== null && sent[toggle] !== "";
          if (explicit && values.get(toggle) !== row[member]) {
            problem(
              value.fields,
              "kind",
              `${as}, the link the recipe adds${from === undefined ? "" : ` from ${from}`}, has ${member}: ${String(row[member])}, and ${toggle} is ${JSON.stringify(values.get(toggle))}; give ${member} in one of them, or the same value in both`,
            );
            return true;
          }
          toggles.push([toggle, row[member]]);
        }
      }
      for (const [toggle, given] of toggles) values.set(toggle, given);
      values.set(
        value.fields,
        list.filter((item) => item !== row),
      );
      return true;
    };
    const named = list.find((row): row is Recorded => object(row) && row.name === name);
    if (named !== undefined) {
      if (adopt(named, name)) return;
      return void problem(
        value.fields,
        "kind",
        `lists ${name}, the field the recipe adds${from === undefined ? "" : ` from ${from}`}; leave ${name} out of ${value.fields}`,
      );
    }
    // A side's link a defaulted name parameter names (ManyToMany's leftField): another relationship
    // to that side, but one an added sibling names, would be a second link to it.
    const side = from === undefined ? undefined : record.params[from];
    if (side !== undefined && singularOf(side) !== undefined && typeof target === "string") {
      const other = list.find(
        (row): row is Recorded =>
          object(row) &&
          row.type === "relationship" &&
          row.collection === target &&
          typeof row.name === "string" &&
          !siblings.includes(row.name),
      );
      if (other === undefined) return;
      const listed = other.name as string;
      return void problem(
        value.fields,
        "kind",
        `lists ${listed}, a relationship to ${target}; ${record.name} adds each side's relationship itself` +
          (listed.endsWith("Id")
            ? `, ${name} stored as ${relationshipStoredKeyV1(name)}: leave ${listed} out of ${value.fields}`
            : `: leave ${listed} out of ${value.fields}, or set ${from} to ${JSON.stringify(listed)}`),
      );
    }
    // A relationship's name given as the new collection's or its area's name, beside a link to the
    // same target in the list, names the reverse side: one such link is the link, its name the
    // relationship's (`link`, KST_RECIPE_LINK_FROM_FIELDS); several refuse.
    const reverse = Object.entries(record.params).some(
      ([param, decl]) =>
        (decl.kind === "area" || (decl.kind === "collection" && decl.fromArea !== true)) &&
        typeof values.get(param) === "string" &&
        (values.get(param) as string).toLowerCase() === name.toLowerCase(),
    );
    const links = list.filter(
      (row): row is Recorded =>
        object(row) &&
        row.type === "relationship" &&
        row.collection === target &&
        typeof row.name === "string",
    );
    if (from === undefined || typeof target !== "string" || !reverse || links.length === 0) return;
    const only = links.length === 1 ? (links[0]!.name as string) : undefined;
    if (only !== undefined && !only.endsWith("Id") && adopt(links[0]!, only)) {
      values.set(from, only);
      linked = { key, fields: value.fields, field: only, param: from, value: name };
      return;
    }
    const link = only;
    // The name relation gives the link: the field's own, or, for one named like its stored key
    // (`customerId`), the name the Id refusal suggests, if any.
    const others = new Set(
      list.flatMap((row) =>
        object(row) && typeof row.name === "string" && row.name !== link ? [row.name] : [],
      ),
    );
    const relation =
      link === undefined || !link.endsWith("Id")
        ? link
        : relationshipNameForStoredKeyV1(link, others);
    problem(
      value.fields,
      "kind",
      (link === undefined
        ? `holds ${links.length} relationships to ${target}, and ${from} "${name}" would add another one. `
        : `${link} is a relationship to ${target}, and ${from} "${name}" would add a second one. `) +
        `The recipe adds the link itself, under the name ${from} gives: resend with ` +
        (link === undefined
          ? `those fields left out of ${value.fields} and ${from} set to the link's name.`
          : `${link} left out of ${value.fields} and ${from} ` +
            (relation === undefined
              ? "set to a name for the link that does not end in Id and no other field has."
              : `"${relation}" (stored as ${relationshipStoredKeyV1(relation)}).`)),
    );
  };
  for (const { key, entry } of record.entries) visit(entry as LibraryRecipeValueV1, key);
  return { values, problems, ...(linked === undefined ? {} : { link: linked }) };
}

/**
 * A `withField` link a recipe took from its fields list, whose name parameter named the reverse
 * side (KST_RECIPE_LINK_FROM_FIELDS): the recipe entry `key` holding it, the fields parameter, the
 * field taken, and the name parameter with the value it was sent and did not use.
 */
interface RecipeLinkFromFieldsV1 {
  readonly key: string;
  readonly fields: string;
  readonly field: string;
  readonly param: string;
  readonly value: string;
}

/** The recipe key of the `area.create` a recipe that creates its area writes; the generator refuses an entry keyed so. */
const AREA_KEY = "area";

/** A recipe's entries in canonical form, and each entry's recipe key by its index, `area` for its `area.create`; or KST_RECIPE_PARAM_INVALID, or a refusal of an entry's shape. */
export type RecipeExpansionV1 =
  | {
      readonly ok: true;
      readonly entries: readonly ApplicationOperationV1[];
      readonly keys: Readonly<Record<string, string>>;
      /**
       * By entry index, each append to a record page an earlier entry of the write creates
       * (`RecipeBatchFactsV1`): its planned reference, which the batch puts in the entry's
       * placeholder id once placed. Absent for none.
       */
      readonly pages?: Readonly<Record<string, ApplicationRefV1>>;
      /** The link taken from the fields list under the reverse side's name, if any. */
      readonly link?: RecipeLinkFromFieldsV1;
      /**
       * The kept CRUD entry written with `relatedLists`: its index, and the relationship field its
       * `except` parameter names, whose list the recipe writes itself.
       */
      readonly relatedLists?: {
        readonly at: number;
        readonly except?: string;
        readonly headings?: "other";
        /** With `headings: "other"`: each side's parameter and collection, in parameter order. */
        readonly sides?: readonly { readonly param: string; readonly collection: string }[];
      };
    }
  | { readonly ok: false; readonly diagnostic: GateDiagnostic };

/** What an absent optional parameter or a false `when` leaves out of its object or list. */
const UNSET = Symbol("unset");
type Resolved = JsonValue | typeof UNSET;

/** Every hole kind is resolved: a new one is a type error here. */
const unknownHole = (value: never): never => {
  throw new TypeError(`unknown recipe value ${JSON.stringify(value)}`);
};
const isHole = (value: LibraryRecipeValueV1): value is LibraryRecipeHoleV1 =>
  object(value) && Object.hasOwn(value, "$recipe");

/**
 * Expands `record` under parameter values `params` against `facts`: the `area.create` first
 * when the recipe creates its area, then each entry whose `condition` holds, every
 * create tagged into the recipe's area. Entries are owned as `application_write` owns them; their
 * references name indexes in the returned list, and `keys` gives each recipe entry's key by index.
 */
export function expandRecipeV1(
  record: LibraryRecipeRecordV1,
  params: Readonly<Record<string, JsonValue>>,
  facts: RecipeFactsV1,
): RecipeExpansionV1 {
  const { values, problems, link } = recipeParamValues(record, params, facts);
  if (problems.length > 0)
    return { ok: false, diagnostic: recipeParamRefusal(record, problems, params, facts.batch) };
  const created = "create" in record.area;
  const holds = (condition: LibraryRecipeConditionV1): boolean =>
    "toggle" in condition
      ? (values.get(condition.toggle) === true) !== (condition.not === true)
      : values.has(condition.present);
  const kept = record.entries.filter(
    (entry) => entry.condition === undefined || holds(entry.condition),
  );
  const indexOf = new Map(kept.map(({ key }, position) => [key, position + (created ? 1 : 0)]));
  const fill = (
    value: JsonValue,
    kind: "literal" | "field-path" | "external-reference" | undefined,
  ): JsonValue =>
    kind === undefined
      ? value
      : kind === "field-path"
        ? { kind, path: [value] }
        : kind === "external-reference"
          ? { kind, ...(value as Recorded) }
          : { kind, value };
  const resolve = (value: LibraryRecipeValueV1): Resolved => {
    if (Array.isArray(value))
      return value.map(resolve).filter((item): item is JsonValue => item !== UNSET);
    if (!object(value)) return value as JsonValue;
    if (!isHole(value)) {
      return Object.fromEntries(
        Object.entries(value).flatMap(([key, item]) => {
          const resolved = resolve(item as LibraryRecipeValueV1);
          return resolved === UNSET ? [] : [[key, resolved]];
        }),
      );
    }
    switch (value.$recipe) {
      case "param":
        return values.has(value.param) ? fill(values.get(value.param)!, value.fill) : UNSET;
      case "present":
        return fill(values.has(value.param), value.fill);
      case "stored-key": {
        const key = values.has(value.param)
          ? templateStoredKeyV1(values.get(value.param) as string, { type: value.type })
          : undefined;
        return key === undefined ? UNSET : fill(key, value.fill);
      }
      case "path": {
        if (value.parts.some((part) => typeof part !== "string" && !values.has(part.param)))
          return UNSET;
        return fill(
          value.parts
            .map((part) => {
              if (typeof part === "string") return part;
              const value = values.get(part.param);
              return typeof value === "string" ? value : JSON.stringify(value);
            })
            .join(""),
          value.fill,
        );
      }
      case "with-field": {
        const added = value.added.map(resolve);
        return !values.has(value.fields) || added.includes(UNSET)
          ? UNSET
          : [...(values.get(value.fields) as readonly JsonValue[]), ...(added as JsonValue[])];
      }
      case "columns-of": {
        if (!values.has(value.fields) || !values.has(value.title)) return UNSET;
        return fill(
          blueprintColumnsOfV1(
            blueprintFieldObjectV1(values.get(value.fields)),
            values.get(value.title) as string,
            [],
          ),
          value.fill,
        );
      }
      case "ref": {
        const ref = indexOf.get(value.key);
        // The generator admits a reference only to an earlier entry kept whenever the referring one is.
        if (ref === undefined)
          throw new TypeError(
            `recipe ${record.name} refers to ${value.key}, which it does not write`,
          );
        return { ref, ...(value.part === undefined ? {} : { part: value.part }) };
      }
      case "when":
        return holds(value.condition) ? resolve(value.value) : UNSET;
      case "first-set": {
        for (const option of value.values) {
          const resolved = resolve(option);
          if (resolved !== UNSET) return resolved;
        }
        return UNSET;
      }
      default:
        return unknownHole(value);
    }
  };
  const area: JsonValue | undefined = created
    ? { ref: 0 }
    : facts.collections[values.get((record.area as { of: string }).of) as string]!.area;
  const resolved: Recorded[] = [
    ...(created
      ? [{ kind: "area.create", slug: values.get((record.area as { create: string }).create)! }]
      : []),
    ...pageFiles(
      kept.map(({ entry }) => {
        const resolved = resolve(entry) as Recorded;
        return entry.kind === "instance.update" || area === undefined
          ? resolved
          : { ...resolved, area };
      }),
      facts.filePages,
    ),
  ];
  // An append to a page an earlier entry of the write creates is owned under a placeholder id.
  const pages: Record<string, ApplicationRefV1> = {};
  const operations = resolved.map((entry, at): JsonValue => {
    if (entry.kind !== "instance.update" || !isApplicationRefV1(entry.id)) return entry;
    pages[String(at)] = entry.id;
    return { ...entry, id: "i:planned" };
  });
  let owned: readonly ApplicationOperationV1[];
  try {
    owned = ownApplicationWriteRequestV1({ operations }).operations;
  } catch (error) {
    // A value that fits its kind can still give an entry the batch refuses: its coded refusal names the expanded entry.
    const coded = error as Partial<GateDiagnostic>;
    if (typeof coded.code !== "string" || coded.repair === undefined) throw error;
    return {
      ok: false,
      diagnostic: {
        code: coded.code,
        fault: coded.fault ?? "user",
        message: (error as Error).message,
        repair: coded.repair,
      } as GateDiagnostic,
    };
  }
  return {
    ok: true,
    entries: owned,
    keys: Object.fromEntries([
      ...(created ? [["0", AREA_KEY]] : []),
      ...kept.map(({ key }) => [String(indexOf.get(key)!), key]),
    ]),
    ...(Object.keys(pages).length === 0 ? {} : { pages }),
    ...(link === undefined || !indexOf.has(link.key) ? {} : { link }),
    ...relatedListsOf(record, kept, indexOf, values),
  };
}

/** The kept entry written with `relatedLists`, as `RecipeExpansionV1` reports it, or nothing. */
function relatedListsOf(
  record: LibraryRecipeRecordV1,
  kept: readonly LibraryRecipeEntryV1[],
  indexOf: ReadonlyMap<string, number>,
  values: ReadonlyMap<string, JsonValue>,
): {
  readonly relatedLists?: NonNullable<Extract<RecipeExpansionV1, { ok: true }>["relatedLists"]>;
} {
  const entry = kept.find((row) => row.relatedLists !== undefined);
  if (entry === undefined) return {};
  const { except, headings } = entry.relatedLists!;
  const name = except === undefined ? undefined : values.get(except);
  // A link collection's sides: its `collection({fromArea})` parameters.
  const sides =
    headings === "other"
      ? Object.entries(record.params).flatMap(([param, decl]) => {
          const value = values.get(param);
          return decl.kind === "collection" && decl.fromArea === true && typeof value === "string"
            ? [{ param, collection: value }]
            : [];
        })
      : [];
  return {
    relatedLists: {
      at: indexOf.get(entry.key)!,
      ...(typeof name === "string" ? { except: name } : {}),
      ...(headings === undefined ? {} : { headings }),
      ...(sides.length === 0 ? {} : { sides }),
    },
  };
}

/**
 * Under file pages a page is its route file: each route placement with a `routePath` takes the
 * file of that URL (`filePageTargetV1`), as the fill places the entries in order, in place of the
 * recipe's module path. A URL a page file already serves takes that file: the fill replaces it while
 * it is the starter's untouched placeholder and refuses naming it otherwise (`filePageOf`), so the
 * expansion needs no starter. Any other URL the fill refuses keeps its path, and the fill refuses
 * naming why.
 */
function pageFiles(
  entries: readonly Recorded[],
  filePages: RecipeFactsV1["filePages"],
): readonly Recorded[] {
  if (filePages === undefined) return entries;
  const claimed = new Set(filePages.files.map((file) => file.path));
  const requested = new Map<string, string>();
  return entries.map((entry) => {
    const placement = entry.placement;
    const template = object(entry.template) ? entry.template.library : undefined;
    const table = typeof template === "string" ? filePages.tableOf(template) : undefined;
    // Only a page is a route file, as the fill decides (`filePageOf`): a layout or a template that is no component keeps its path.
    if (
      entry.kind !== "instance.create" ||
      !object(placement) ||
      placement.kind !== "route" ||
      typeof placement.routePath !== "string" ||
      table === undefined ||
      !filePageTemplateV1(table)
    )
      return entry;
    const target = filePageTargetV1({
      ...filePages,
      claimed,
      requested,
      routePath: placement.routePath,
      derived: false,
      ...(object(placement.parent) ? { parent: placement.parent as never } : {}),
      replaceable: () => true,
    });
    if (target.kind !== "file") return entry;
    claimed.add(target.file);
    requested.set(target.file, target.fullPath);
    return { ...entry, placement: { ...placement, path: target.file } };
  });
}

/** The collection whose record page `entry` creates: a `CRUD` `assembly.create`'s, unless `withRecordPage` is false. */
const crudRecordPageOf = (entry: ApplicationOperationV1): string | undefined =>
  entry.kind === "assembly.create" &&
  entry.blueprint === "CRUD" &&
  typeof (entry.params as Recorded).collection === "string" &&
  (entry.params as Recorded).withRecordPage !== false
    ? ((entry.params as Recorded).collection as string)
    : undefined;

/** The kinds of entry that create a collection (`createdCollectionOf`). */
type CollectionCreatorV1 = "collection.create" | "assembly.create" | "recipe.expand";
/** The collection an entry creates: a `collection.create`'s, or an `assembly.create`'s or `recipe.expand`'s given `collection` parameter. */
const createdCollectionOf = (entry: ApplicationOperationV1): string | undefined =>
  entry.kind === "collection.create"
    ? entry.name
    : (entry.kind === "assembly.create" || entry.kind === "recipe.expand") &&
        typeof (entry.params as Recorded).collection === "string"
      ? ((entry.params as Recorded).collection as string)
      : undefined;

/** The relationship targets a field list names by name. */
const relationTargets = (fields: unknown): readonly string[] =>
  Array.isArray(fields)
    ? fields.flatMap((field) =>
        object(field) && field.type === "relationship" && typeof field.collection === "string"
          ? [field.collection]
          : [],
      )
    : [];

/**
 * What entry `entry` creates and names by collection name, for the entry order
 * (`applicationEntryOrderV1`): a `collection.create`, a `CRUD` `assembly.create` and a recipe's
 * new-collection parameters create; relationship targets, a field add's collection, another
 * blueprint's `collection`, a recipe's `collection({fromArea})` parameters and the relationship
 * targets of its fields parameters name.
 */
function collectionNamesOf(
  entry: ApplicationOperationV1,
  records: readonly LibraryRecipeRecordV1[],
): { readonly creates: readonly string[]; readonly names: readonly string[] } {
  switch (entry.kind) {
    case "collection.create":
      return { creates: [entry.name], names: relationTargets(entry.fields) };
    case "collection.field.add":
      return {
        creates: [],
        names: [
          ...(typeof entry.collection === "string" ? [entry.collection] : []),
          ...relationTargets(entry.fields),
        ],
      };
    case "assembly.create": {
      const params = entry.params as Recorded;
      const own = typeof params.collection === "string" ? params.collection : undefined;
      const crud = entry.blueprint === "CRUD";
      return {
        creates: crud && own !== undefined ? [own] : [],
        names: [...(!crud && own !== undefined ? [own] : []), ...relationTargets(params.fields)],
      };
    }
    case "recipe.expand": {
      const record = libraryRecipeV1(entry.recipe, records);
      const params = entry.params as Recorded;
      const creates: string[] = [];
      const names: string[] = [];
      for (const [name, decl] of Object.entries(record?.params ?? {})) {
        // A left-out collection parameter creates its default (TaskArea's task).
        const value = params[name] ?? (decl.kind === "collection" ? decl.default : undefined);
        if (decl.kind === "collection" && typeof value === "string")
          (decl.fromArea === true ? names : creates).push(value);
        else if (decl.kind === "fields") names.push(...relationTargets(value));
      }
      return { creates, names };
    }
    default:
      return { creates: [], names: [] };
  }
}

/** The note on a relationship field a cycle's fix adds back by a field add, which drops its `required`. */
const NEW_FIELD_OPTIONAL = "optional since a new field holds no value on existing records";

/**
 * Where the result row of entry `entry` names the record page of collection `name` it creates: a
 * `CRUD` create's record part, or a recipe's kept `CRUD` entry of it or, when `only` (the recipe
 * creates `name` only), its kept `RecordPage` or `RecordDetail` instance. `undefined` when it
 * creates none.
 */
function recordPagePathOf(
  entry: ApplicationOperationV1,
  name: string,
  only: boolean,
  records: readonly LibraryRecipeRecordV1[],
): string | undefined {
  if (entry.kind === "assembly.create")
    return crudRecordPageOf(entry) === name ? "assembly.parts.record.id" : undefined;
  if (entry.kind !== "recipe.expand") return undefined;
  const record = libraryRecipeV1(entry.recipe, records);
  if (record === undefined) return undefined;
  const params = entry.params as Recorded;
  const valueOf = (param: string) => {
    const decl = record.params[param];
    return params[param] ?? (decl !== undefined && "default" in decl ? decl.default : undefined);
  };
  for (const { key, condition, entry: made } of record.entries) {
    if (
      condition !== undefined &&
      ("toggle" in condition
        ? (valueOf(condition.toggle) === true) === (condition.not === true)
        : params[condition.present] === undefined)
    )
      continue;
    const collection = (made.params as Recorded | undefined)?.collection;
    if (
      made.kind === "assembly.create" &&
      made.blueprint === "CRUD" &&
      object(collection) &&
      collection.$recipe === "param" &&
      valueOf(collection.param as string) === name
    )
      return `expanded.${key}.assembly.parts.record.id`;
    const template = (made.template as Recorded | undefined)?.library;
    if (
      made.kind === "instance.create" &&
      only &&
      (template === "RecordPage" || template === "RecordDetail")
    )
      return `expanded.${key}.instance.id`;
  }
  return undefined;
}

/**
 * The fix a cycle of entry names takes, as the first of these that applies to a step `[index,
 * next]` (entry `index` names collections entry `next` creates), a fix that loses no link first:
 * - entry `index` is a `collection.create` or `CRUD` create that names them only by relationship
 *   fields: it is sent without them, and a later write adds them, optional, by a field add;
 * - entry `index` is a `LinkedRecords` recipe whose `target` is one of them, the others named
 *   only by relationship fields: it is sent as a `CRUD` of its collection without those fields,
 *   and a later write adds its link and those fields;
 * - entry `index` is a recipe that names them only by relationship fields of its `fields`
 *   parameters: as for a create;
 * - entry `index` is a recipe that names them only by optional `fromArea` parameters, and entry
 *   `next` is held back (below): it is sent without them.
 * Karst runs entry `index` first, unless entry `next` is a recipe with a parameter that takes only
 * what is saved before its write (`blocked`); then entry `next` goes in the write after it, and a
 * field add in the one after that. The writes are numbered. Otherwise each step names the next
 * collection by a parameter it cannot leave out, and the message says the entries cannot all be
 * created.
 */
function cycleFix(
  entries: readonly ApplicationOperationV1[],
  pairs: readonly (readonly [number, number])[],
  named: readonly { readonly creates: readonly string[]; readonly names: readonly string[] }[],
  creator: ReadonlyMap<string, number>,
  held: ReadonlySet<string>,
  records: readonly LibraryRecipeRecordV1[],
): string {
  const json = (value: unknown) => JSON.stringify(value);
  /**
   * Why recipe entry `next` cannot run after entry `index` in one write, and what its own write
   * sets; `undefined` when it can. A recipe reads the collections its write's `collection.create`s
   * and `CRUD` creates make, an earlier recipe's expanded ones too (`recipeBatchFactsV1`), so a
   * `collection({fromArea})` parameter naming one entry `index` creates otherwise holds it back,
   * and so does an `instance` parameter over one that takes no reference (`pageRefParams`).
   */
  const blocked = (index: number, next: number) => {
    const entry = entries[next]!;
    if (entry.kind !== "recipe.expand") return undefined;
    const record = libraryRecipeV1(entry.recipe, records);
    if (record === undefined) return undefined;
    const params = entry.params as Recorded;
    const valueOf = (param: string) => {
      const decl = record.params[param];
      return params[param] ?? (decl?.kind === "collection" ? decl.default : undefined);
    };
    const creating = entries[index]!;
    const made = new Set(named[index]!.creates);
    // A collection.create or CRUD create, or a recipe's CRUD entry, makes a collection a recipe reads.
    const read = (name: string) =>
      creating.kind !== "recipe.expand" ||
      recordPagePathOf(creating, name, false, records) !== undefined;
    const takesRefs = pageRefParams(record);
    // The first write holds every entry but `next`.
    const row = index - (next < index ? 1 : 0);
    const why: string[] = [];
    const set: string[] = [];
    for (const [name, decl] of Object.entries(record.params)) {
      const value = valueOf(name);
      if (
        decl.kind === "collection" &&
        decl.fromArea === true &&
        typeof value === "string" &&
        made.has(value) &&
        !read(value)
      )
        why.push(
          `${name} takes only a collection saved before its write or created in it by a collection.create or CRUD create`,
        );
      if (
        decl.kind !== "instance" ||
        takesRefs.has(name) ||
        (decl.optional === true && params[name] === undefined)
      )
        continue;
      const of = valueOf(decl.of);
      if (typeof of !== "string" || !made.has(of)) continue;
      why.push(`${name} takes only a record page saved before its write`);
      const page = recordPagePathOf(creating, of, made.size === 1, records);
      set.push(
        page === undefined
          ? `${name} set to the id of a ${of} record page`
          : `${name} set to entries[${row}].${page} from 1's result (the ${of} record page)`,
      );
    }
    return why.length === 0
      ? undefined
      : {
          why: `entry ${next}'s ${why.join(", and its ")}`,
          set: set.length === 0 ? "" : ` with ${set.join(" and ")}`,
        };
  };
  /** `steps` as numbered `application_write` calls, each sent once the one before saves. */
  const calls = (steps: readonly string[]) =>
    `Fix, in ${steps.length === 2 ? "two" : "three"} application_write calls: ` +
    steps
      .map((step, at) => `${at + 1}. ${at === 0 ? step : `Once ${at} saves, ${step}`}.`)
      .join(" ");
  /**
   * The calls of a fix: entry `index` sent as `first`; entry `next` on its own when it is held
   * `back` (it may change the record page of `index`'s collection, which a field add changes too,
   * `assembly-part`); then the field add of `fields`, each relationship optional.
   */
  const fixed = (
    index: number,
    first: string,
    fields: readonly Recorded[],
    next: number,
    back: { readonly why: string; readonly set: string } | undefined,
  ) => {
    const sent = fields.map(({ required: _required, ...field }) => field);
    const add =
      `send ${json({ kind: "collection.field.add", collection: named[index]!.creates[0], fields: sent })}` +
      (fields.some((field) => field.required === true) ? ` (${NEW_FIELD_OPTIONAL})` : "");
    return calls(
      back === undefined
        ? [`Send this write again with ${first}`, add]
        : [
            `Send this write again with ${first} and without entry ${next} (${back.why})`,
            `send entry ${next}${back.set}`,
            add,
          ],
    );
  };
  for (const pass of ["fields", "target", "recipe-fields", "optional"] as const)
    for (const [index, next] of pairs) {
      const entry = entries[index]!;
      const taken = new Set(
        named[index]!.names.filter((name) => creator.get(name) === next && !held.has(name)),
      );
      const own = named[index]!.creates[0];
      if (taken.size === 0 || named[index]!.creates.length !== 1) continue;
      const params = (
        entry.kind === "assembly.create" || entry.kind === "recipe.expand" ? entry.params : {}
      ) as Recorded;
      const recipe =
        entry.kind === "recipe.expand" ? libraryRecipeV1(entry.recipe, records) : undefined;
      // A create's fields, or a recipe's `fields` parameters' fields.
      const fields = (
        entry.kind === "collection.create"
          ? [entry.fields]
          : recipe === undefined
            ? [params.fields]
            : Object.entries(recipe.params).flatMap(([name, decl]) =>
                decl.kind === "fields" ? [params[name]] : [],
              )
      ).flatMap((list) => (Array.isArray(list) ? (list as readonly Recorded[]) : []));
      const links = fields.filter(
        (field) =>
          field.type === "relationship" &&
          typeof field.collection === "string" &&
          taken.has(field.collection),
      );
      const kept = fields.filter((field) => !links.includes(field));
      // Each name the entry takes from `next` other than by those fields.
      const rest = named[index]!.names.filter(
        (name) => taken.has(name) && !links.some((field) => field.collection === name),
      );
      const targets = [...taken].join(" or ");
      const names = `${links.length === 1 ? "field" : "fields"} ${links.map((row) => row.name as string).join(", ")}`;
      const crudCreate = entry.kind === "assembly.create" && entry.blueprint === "CRUD";
      const back = blocked(index, next);
      // A CRUD create's relationships, and those of a recipe's CRUD written with `relatedLists`,
      // list its records on the target's record page; a field add adds no list.
      const lists =
        crudCreate ||
        (recipe?.entries.some(
          ({ relatedLists }) =>
            relatedLists !== undefined &&
            (relatedLists.except === undefined ||
              links.every((field) => field.name !== params[relatedLists.except!])),
        ) ??
          false);
      if (
        (pass === "fields" || pass === "recipe-fields") &&
        rest.length === 0 &&
        links.length > 0 &&
        (pass === "fields"
          ? entry.kind === "collection.create" || crudCreate
          : recipe !== undefined)
      )
        return (
          fixed(index, `entry ${index} without its relationship ${names}`, links, next, back) +
          (lists
            ? ` No ${targets} record page lists the ${own} records, as entry ${index}'s field would.`
            : "")
        );
      if (
        pass === "target" &&
        recipe?.name === "LinkedRecords" &&
        typeof params.target === "string" &&
        taken.has(params.target) &&
        rest.every((name) => name === params.target)
      ) {
        const crud = {
          kind: "assembly.create",
          blueprint: "CRUD",
          params: {
            collection: own,
            fields: kept,
            titleField: params.titleField,
            ...(params.createLabel === undefined ? {} : { createLabel: params.createLabel }),
          },
        };
        const link = {
          name: params.relation,
          type: "relationship",
          collection: params.target,
          ...(params.relationRequired === true ? { required: true } : {}),
        };
        // Each target whose record page would list the records: the link's, and those of fields
        // the recipe's CRUD lists.
        const lost = [
          ...new Set([
            params.target,
            ...(lists ? links.map((field) => field.collection as string) : []),
          ]),
        ].join(" or ");
        return (
          fixed(
            index,
            `entry ${index} as a CRUD of ${own} that does not name ${targets}: ${json(crud)}`,
            [link, ...links],
            next,
            back,
          ) +
          ` ${links.length === 0 ? "That field links" : "Those fields link"} the records; no ${lost} record page lists them, as entry ${index}'s recipe would. ` +
          `The CRUD is in no area${params.picker === undefined ? "" : ", and leaves out picker"}.`
        );
      }
      // Sent without its optional parameters, a recipe runs first and saves with the entry it
      // named, unless that entry is held back; a fix above saves then, losing no link.
      if (pass !== "optional" || recipe === undefined || back === undefined) continue;
      // The recipe's optional collection parameters that name the other entry's collections.
      const dropped = Object.entries(recipe.params).flatMap(([name, decl]) =>
        decl.kind === "collection" &&
        decl.fromArea === true &&
        typeof params[name] === "string" &&
        taken.has(params[name])
          ? [{ name, optional: decl.optional === true }]
          : [],
      );
      const covered = new Set(dropped.map(({ name }) => params[name]));
      if (dropped.length === 0 || links.length > 0 || dropped.some((row) => !row.optional))
        continue;
      if (!rest.every((name) => covered.has(name))) continue;
      const list = dropped.map(({ name }) => name).join(", ");
      const param = `optional ${dropped.length === 1 ? "parameter" : "parameters"} ${list}`;
      return (
        `No single write can hold both entries: ${back.why}. ` +
        calls([
          `Send this write again with entry ${index} without its ${param} and without entry ${next}`,
          `send entry ${next}${back.set}`,
        ]) +
        ` A ${recipe.name} recipe takes ${list} only at its create, so its ${own} records then have no link to ${targets}.`
      );
    }
  // Each step's entry names the next one's collection by a parameter it cannot leave out.
  const by = pairs.flatMap(([index, next]) => {
    const entry = entries[index]!;
    if (entry.kind !== "recipe.expand") return [];
    const params = entry.params as Recorded;
    return Object.entries(libraryRecipeV1(entry.recipe, records)?.params ?? {}).flatMap(
      ([name, decl]) => {
        const value = params[name];
        return decl.kind === "collection" &&
          decl.fromArea === true &&
          typeof value === "string" &&
          creator.get(value) === next
          ? [`entry ${index}'s ${name}`]
          : [];
      },
    );
  });
  return (
    `Each names ${pairs.length === 2 ? "the other's" : "the next one's"} collection by a parameter it needs` +
    `${by.length === 0 ? "" : ` (${by.join(", ")})`}, ` +
    `so ${pairs.length === 2 ? "the two entries cannot both" : "these entries cannot all"} be created. ` +
    "Keep one of them, and link the other collection by a collection.field.add once it saves."
  );
}

/** Each entry index a reference anywhere in `value` names, `{ref: n}` (a site address `{rosterId, ref}` is none). */
function entryRefsIn(value: unknown, into: number[] = []): number[] {
  if (Array.isArray(value)) for (const item of value) entryRefsIn(item, into);
  else if (object(value)) {
    if (Number.isSafeInteger(value.ref) && !Object.hasOwn(value, "rosterId"))
      into.push(value.ref as number);
    for (const item of Object.values(value)) entryRefsIn(item, into);
  }
  return into;
}

/**
 * The order an `application_write`'s request `entries` plan in: an entry that names a collection by
 * name that no saved collection has (`saved`, read only when needed) and that one later entry
 * creates gets that creator moved before it, with the creator's own such dependencies and the
 * entries its references name, each kept in request order otherwise (a stable topological order).
 * `kept` when no entry needs a move, or when a moved entry is a `CRUD` with a `rowCreateCollection`
 * the write creates (that refusal names its own order). Refused KST_BATCH_CONFLICT `entry-order`
 * when the names form a cycle, or when the move would change which entry a `{ref: n}` names
 * (each reference names an index, so a move across one changes its meaning). It reads only the
 * request until some entry names a collection a later entry creates.
 */
export function applicationEntryOrderV1(
  entries: readonly ApplicationOperationV1[],
  saved: () => ReadonlySet<string>,
  records: readonly LibraryRecipeRecordV1[] = LIBRARY_RECIPE_RECORDS,
):
  | { readonly kind: "kept" }
  | { readonly kind: "ordered"; readonly order: readonly number[] }
  | {
      readonly kind: "refused";
      readonly entries: readonly number[];
      readonly diagnostic: GateDiagnostic;
    } {
  const kept = { kind: "kept" } as const;
  if (entries.length < 2) return kept;
  const creating = entries.flatMap((entry, index) =>
    entry.kind === "collection.create" ||
    entry.kind === "recipe.expand" ||
    (entry.kind === "assembly.create" && entry.blueprint === "CRUD")
      ? [index]
      : [],
  );
  if (creating.length === 0) return kept;
  const named = entries.map((entry) => collectionNamesOf(entry, records));
  /** The one entry creating each name; a name two entries create has none. */
  const creator = new Map<string, number>();
  const twice = new Set<string>();
  for (const index of creating)
    for (const name of named[index]!.creates) {
      if (creator.has(name) && creator.get(name) !== index) twice.add(name);
      creator.set(name, index);
    }
  for (const name of twice) creator.delete(name);
  const forward = named.flatMap((row, index) =>
    row.names.some((name) => (creator.get(name) ?? -1) > index) ? [index] : [],
  );
  if (forward.length === 0) return kept;
  // A template instance before a forward name's creator may declare that collection: another reading.
  const instance = entries.findIndex((entry) => entry.kind === "instance.create");
  if (
    instance >= 0 &&
    forward.some((index) =>
      named[index]!.names.some((name) => (creator.get(name) ?? -1) > Math.max(index, instance)),
    )
  )
    return kept;
  const held = saved();
  /** Each entry's needs, as entry indexes: the creators of the names it gives, then the entries its references name. */
  const needs = entries.map((entry, index) => {
    const out = new Map<number, string | undefined>();
    for (const name of named[index]!.names) {
      const at = creator.get(name);
      if (at !== undefined && at !== index && !held.has(name) && !out.has(at)) out.set(at, name);
    }
    for (const ref of entryRefsIn(entry)) if (ref < index && !out.has(ref)) out.set(ref, undefined);
    return [...out].sort(([left], [right]) => left - right);
  });
  const order: number[] = [];
  const state = entries.map(() => 0);
  const stack: number[] = [];
  let cycle: number[] | undefined;
  const place = (index: number): boolean => {
    if (state[index] === 2) return true;
    if (state[index] === 1) {
      cycle = [...stack.slice(stack.indexOf(index)), index];
      return false;
    }
    state[index] = 1;
    stack.push(index);
    for (const [at] of needs[index]!) if (!place(at)) return false;
    stack.pop();
    state[index] = 2;
    order.push(index);
    return true;
  };
  for (const index of entries.keys()) if (!place(index)) break;
  const refused = (indexes: readonly number[], message: string) => {
    const sorted = [...new Set(indexes)].sort((left, right) => left - right);
    return {
      kind: "refused" as const,
      entries: sorted,
      diagnostic: Object.freeze({
        code: "KST_BATCH_CONFLICT",
        fault: "user" as const,
        message,
        repair: Object.freeze({
          id: "fix-batch-conflict",
          params: Object.freeze({ reason: "entry-order", entries: Object.freeze(sorted) }),
        }),
      }),
    };
  };
  if (cycle !== undefined) {
    // Each step of the cycle, from the entry that needs to the entry it needs.
    const pairs = cycle.slice(0, -1).map((index, at) => [index, cycle![at + 1]!] as const);
    const steps = pairs.map(([index, next]) => {
      const name = needs[index]!.find(([need]) => need === next)![1];
      return name === undefined
        ? `entry ${index} holds a reference to entry ${next}`
        : `entry ${index} names ${name}, which entry ${next} creates`;
    });
    const members = [...new Set(cycle)].sort((left, right) => left - right);
    const head =
      `Entries ${members.slice(0, -1).join(", ")} and ${members.at(-1)} name each other's collections, ` +
      `so no order creates each collection first: ${steps.join(", and ")}. `;
    return refused(cycle, head + cycleFix(entries, pairs, named, creator, held, records));
  }
  if (order.every((index, at) => index === at)) return kept;
  // A moved CRUD whose row create links to a collection of the write: its refusal names the order.
  const rowCreate = (entry: ApplicationOperationV1) =>
    entry.kind === "assembly.create" ? (entry.params as Recorded).rowCreateCollection : undefined;
  if (
    order.some((index, at) => {
      const linked = rowCreate(entries[index]!);
      return at !== index && typeof linked === "string" && creator.has(linked);
    })
  )
    return kept;
  const position = new Map(order.map((index, at) => [index, at]));
  // A reference names an index: the entry there must stay where it is.
  const moved = entries.flatMap((entry, index) =>
    [...new Set(entryRefsIn(entry))].flatMap((ref) =>
      position.get(ref) === ref ? [] : [[index, ref] as const],
    ),
  );
  if (moved.length > 0) {
    const [at, [need, name]] = needs
      .map(
        (row, at) => [at, row.find(([need, given]) => given !== undefined && need > at)] as const,
      )
      .find(([, step]) => step !== undefined) as readonly [number, readonly [number, string]];
    const [index, ref] = moved[0]!;
    const changes = moved.map(
      ([index, ref]) => `entry ${index}'s {ref: ${ref}} changed to {ref: ${position.get(ref)}}`,
    );
    return refused(
      [index, ref],
      `Entry ${at} names ${name}, which entry ${need} creates after it, and entry ${index}'s {ref: ${ref}} names an entry by its position, so Karst cannot reorder this write. ` +
        `Fix: send the entries in the order ${order.join(", ")}, with ${changes.join(", ")}.`,
    );
  }
  return { kind: "ordered", order };
}

/** The part keys of a `CRUD` create. */
const CRUD_PARTS = Object.freeze(
  Object.keys(LIBRARY_BLUEPRINT_RECORDS.find((row) => row.name === "CRUD")!.parts),
);

/**
 * `facts` for the recipe at request `index` of `operations`, with what the write's other entries
 * create: each collection the planned `entries`' `collection.create`s and `CRUD` creates of a
 * new name add, with the slug of its area (the `area` string, or the slug of the planned
 * `area.create` its ref names; never the ref itself: expansion copies a collection's area into
 * the recipe's entries, where a ref would name the wrong entry; `fields` empty, since the write
 * path never reads it), and their `batch` (`RecipeBatchFactsV1`).
 */
function recipeBatchFactsV1(
  facts: RecipeFactsV1,
  entries: readonly ApplicationOperationV1[],
  origins: readonly ApplicationBatchOriginV1[],
  operations: readonly ApplicationOperationV1[],
  index: number,
): RecipeFactsV1 {
  const collections: Record<string, RecipeFactsV1["collections"][string]> = {
    ...facts.collections,
  };
  const pages: RecipeBatchFactsV1["pages"][number][] = [];
  const created: RecipeBatchFactsV1["collections"][number][] = [];
  for (const [planned, entry] of entries.entries()) {
    const page = crudRecordPageOf(entry);
    if (page !== undefined) {
      const origin = origins[planned]!;
      pages.push({
        entry: origin.index,
        ...("key" in origin ? { key: origin.key } : {}),
        collection: page,
        planned,
      });
    }
    const name = createdCollectionOf(entry);
    if (
      name !== undefined &&
      (entry.kind === "collection.create" ||
        (entry.kind === "assembly.create" && entry.blueprint === "CRUD"))
    ) {
      const origin = origins[planned]!;
      created.push({
        entry: origin.index,
        ...("key" in origin ? { key: origin.key } : {}),
        collection: name,
        ...(entry.kind === "assembly.create" ? { parts: CRUD_PARTS } : {}),
      });
    }
    if (
      name === undefined ||
      (entry.kind !== "collection.create" &&
        (entry.kind !== "assembly.create" ||
          entry.blueprint !== "CRUD" ||
          Object.hasOwn(collections, name)))
    )
      continue;
    const given = (entry as Extract<ApplicationOperationV1, { kind: "collection.create" }>).area;
    const named = typeof given === "object" && given !== null ? entries[given.ref] : undefined;
    const area =
      typeof given === "string" ? given : named?.kind === "area.create" ? named.slug : undefined;
    collections[name] = { ...(area === undefined ? {} : { area }), fields: [] };
  }
  const later: Record<string, CollectionCreatorV1> = {};
  const laterPages: string[] = [];
  for (const entry of operations.slice(index + 1)) {
    const page = crudRecordPageOf(entry);
    if (page !== undefined) laterPages.push(page);
    const name = createdCollectionOf(entry);
    if (name !== undefined && !Object.hasOwn(later, name))
      later[name] = entry.kind as CollectionCreatorV1;
  }
  return {
    ...facts,
    collections,
    batch: { index, pages, collections: created, later, laterPages },
  };
}

/**
 * A batch's `recipe.expand` entries expanded in place, each against `facts`, the projection
 * facts of the basis plus what the batch's other entries create (`recipeBatchFactsV1`): the
 * collections and `CRUD` record pages before it, written or expanded, are seen, and a collection
 * a later entry creates refuses saying to move that entry first. A recipe's entries take its place
 * in order, their references shifted to their new indexes (an append to an earlier entry's record
 * page names that page's `record` part), and every other reference names its
 * entry's new index. A later entry's `{ref: n, key}` to the recipe at `n` names the entry the
 * recipe wrote under `key` (`area` for the area it creates), or refuses KST_APPLICATION_REFERENCE_UNRESOLVED `key`. `origins`
 * names each planned entry's request entry and recipe key. An unknown recipe refuses KST_RECIPE_NOT_FOUND, and parameters that do not expand
 * KST_RECIPE_PARAM_INVALID, each naming the recipe entry's `index`; so does a recipe creating an area that another
 * entry of the request creates (`area-exists`, naming that entry). A `CRUD` `assembly.create` of
 * the request is followed by its related lists' updates (`crudRelatedListsV1`), its origin
 * carrying their report; a list on a record page a later request entry's CRUD makes is planned
 * after every entry, so the order of a write's CRUD creates does not decide which lists it gets.
 */
export function expandApplicationRecipesV1(
  operations: readonly ApplicationOperationV1[],
  facts: RecipeFactsV1,
  records: readonly LibraryRecipeRecordV1[] = LIBRARY_RECIPE_RECORDS,
):
  | {
      readonly kind: "expanded";
      readonly entries: readonly ApplicationOperationV1[];
      readonly origins: readonly ApplicationBatchOriginV1[];
      /** KST_APPLICATION_WRITE_REWRITTEN rows: the CRUD each ManyToMany side with no page got. */
      readonly rewrites: readonly ApplicationWriteRewriteRowV1[];
    }
  | {
      readonly kind: "refused";
      readonly index: number;
      readonly diagnostics: readonly GateDiagnostic[];
    } {
  const entries: ApplicationOperationV1[] = [];
  const origins: ApplicationBatchOriginV1[] = [];
  const rewrites: ApplicationWriteRewriteRowV1[] = [];
  /** Each request entry's planned index, or a recipe entry's planned index by recipe key. */
  const placed: (number | ReadonlyMap<string, number>)[] = [];
  /** The request entry that creates each area slug of the batch: every explicit `area.create`, and each recipe's area as it expands. */
  const created = new Map<string, number>();
  for (const [index, operation] of operations.entries())
    if (operation.kind === "area.create" && !created.has(operation.slug))
      created.set(operation.slug, index);
  /** Request CRUD creates with related lists on a later entry's record page: planned index and fields. */
  const deferred: { readonly at: number; readonly fields: ReadonlySet<string> }[] = [];
  for (const [index, operation] of operations.entries()) {
    const refusal = (diagnostic: GateDiagnostic) => ({
      kind: "refused" as const,
      index,
      diagnostics: [diagnostic],
    });
    if (operation.kind !== "recipe.expand") {
      let refused: GateDiagnostic | undefined;
      const shifted = mapApplicationEntryRefsV1(operation, `operations[${index}]`, (ref, field) => {
        const at = placed[ref.ref]!;
        if (typeof at === "number")
          return { ref: at, ...(ref.part === undefined ? {} : { part: ref.part }) };
        const named = ref.key === undefined ? undefined : at.get(ref.key);
        if (named === undefined) {
          refused ??= applicationRefDiagnosticV1(
            "key",
            `${field} names key ${JSON.stringify(ref.key)} of the recipe.expand entry ${ref.ref}, which wrote no entry under it; ` +
              `its entries are ${[...at.keys()].join(", ")}`,
            index,
            field,
            ref,
          );
          return ref;
        }
        return { ref: named, ...(ref.part === undefined ? {} : { part: ref.part }) };
      });
      if (refused !== undefined) return refusal(refused);
      placed.push(entries.length);
      const later = new Set(
        operations.slice(index + 1).flatMap((entry) => crudRecordPageOf(entry) ?? []),
      );
      const related =
        shifted.kind === "assembly.create"
          ? crudRelatedListsV1(shifted, entries, facts, { later })
          : undefined;
      if (related !== undefined && related.deferred.length > 0)
        deferred.push({ at: entries.length, fields: new Set(related.deferred) });
      entries.push(shifted);
      origins.push(related === undefined ? { index } : { index, related: related.report });
      for (const [at, update] of (related?.updates ?? []).entries()) {
        entries.push(update);
        origins.push({ index, appended: related!.appended[at]! });
      }
      continue;
    }
    const record = libraryRecipeV1(operation.recipe, records);
    if (record === undefined) {
      const missing = recipeNotFoundV1(
        operation.recipe,
        "write",
        operation.params as unknown as JsonValue,
      );
      return refusal({
        ...missing,
        repair: { ...missing.repair!, params: { ...missing.repair!.params, index } },
      });
    }
    const seen = recipeBatchFactsV1(facts, entries, origins, operations, index);
    const expanded = expandRecipeV1(
      record,
      operation.params as Readonly<Record<string, JsonValue>>,
      seen,
    );
    if (!expanded.ok) {
      // KST_RECIPE_PARAM_INVALID names the recipe entry; a refusal of an expanded entry's shape names it at its expansion index, which is the recipe entry's too.
      const { diagnostic } = expanded;
      const params = (diagnostic.repair?.params ?? {}) as Readonly<Record<string, unknown>>;
      return refusal({
        ...diagnostic,
        repair: {
          ...diagnostic.repair!,
          params: {
            ...params,
            index,
            ...(typeof params.field === "string"
              ? { field: params.field.replace(/^operations\[\d+\]/u, `operations[${index}]`) }
              : {}),
          },
        },
      });
    }
    const made = expanded.entries[0]?.kind === "area.create" ? expanded.entries[0].slug : undefined;
    const clash = made === undefined ? undefined : created.get(made);
    if (made !== undefined && clash !== undefined) {
      const param = (record.area as { create: string }).create;
      const { repair, ...refused } = recipeParamRefusal(record, [
        {
          param,
          reason: "area-exists",
          message: `${param}: area ${made} is also created by entry ${clash} of this write; choose another slug`,
        },
      ]);
      return refusal({ ...refused, repair: { ...repair!, params: { ...repair!.params, index } } });
    }
    if (made !== undefined) created.set(made, index);
    const keys = new Map<string, number>();
    // ManyToMany lists the links on each side's record page: a plain side gets its CRUD first.
    const lists = expanded.relatedLists;
    const sided = sideCrudsV1(record, lists?.sides ?? [], entries, facts);
    if (!Array.isArray(sided)) {
      const { repair, ...refused } = sided as GateDiagnostic;
      return refusal({ ...refused, repair: { ...repair!, params: { ...repair!.params, index } } });
    }
    const sides = sided as readonly {
      readonly param: string;
      readonly entry: ApplicationOperationV1;
    }[];
    for (const { param, entry } of sides) {
      keys.set(param, entries.length);
      entries.push(entry);
      origins.push({ index, key: param });
    }
    if (sides.length > 0) rewrites.push(sidePagesRewriteV1(operation, sides));
    const offset = entries.length;
    for (const [at, entry] of expanded.entries.entries()) {
      const key = expanded.keys[String(at)];
      const page = expanded.pages?.[String(at)];
      entries.push(
        page !== undefined
          ? ({ ...entry, id: page } as ApplicationOperationV1)
          : mapApplicationEntryRefsV1(entry, `operations[${offset + at}]`, (ref) => ({
              ...ref,
              ref: ref.ref + offset,
            })),
      );
      const link = expanded.link?.key === key ? expanded.link : undefined;
      origins.push(
        link === undefined
          ? { index, key: key! }
          : {
              index,
              key: key!,
              link: {
                fields: link.fields,
                field: link.field,
                param: link.param,
                value: link.value,
              },
            },
      );
      keys.set(key!, offset + at);
    }
    placed.push(keys);
    // A CRUD entry written with `relatedLists` lists its records as a request's CRUD create does.
    const at = lists === undefined ? undefined : offset + lists.at;
    const related =
      at === undefined
        ? undefined
        : crudRelatedListsV1(
            entries[at] as Extract<ApplicationOperationV1, { kind: "assembly.create" }>,
            entries.slice(0, at),
            facts,
            {
              ...(lists!.except === undefined ? {} : { except: lists!.except }),
              ...(lists!.headings === undefined ? {} : { headings: lists!.headings }),
            },
          );
    if (related !== undefined && related.report.length > 0) {
      origins[at!] = {
        ...(origins[at!] as { index: number; key: string }),
        related: related.report,
      };
      for (const [position, update] of related.updates.entries()) {
        entries.push(update);
        origins.push({ index, appended: related.appended[position]! });
      }
    }
  }
  // Every record page is planned now: the deferred lists, their rows in field order.
  for (const { at, fields } of deferred) {
    const entry = entries[at] as Extract<ApplicationOperationV1, { kind: "assembly.create" }>;
    const origin = origins[at] as {
      readonly index: number;
      readonly related: readonly ApplicationBatchRelatedListV1[];
    };
    const related = crudRelatedListsV1(entry, entries, facts, { only: fields })!;
    const order = Object.keys(blueprintFieldObjectV1((entry.params as Recorded).fields));
    origins[at] = {
      ...origin,
      related: [...origin.related, ...related.report].sort(
        (left, right) => order.indexOf(left.field) - order.indexOf(right.field),
      ),
    };
    for (const [position, update] of related.updates.entries()) {
      entries.push(update);
      origins.push({ index: origin.index, appended: related.appended[position]! });
    }
  }
  return { kind: "expanded", entries, origins, rewrites };
}

/**
 * The side CRUDs a ManyToMany expansion adds before its entries (`sideCrudV1`), each once, read
 * after `earlier`; or the KST_RECIPE_PARAM_INVALID `no-record-page` refusal of the first side that
 * needs an entry Karst cannot add.
 */
function sideCrudsV1(
  record: LibraryRecipeRecordV1,
  sides: readonly { readonly param: string; readonly collection: string }[],
  earlier: readonly ApplicationOperationV1[],
  facts: RecipeFactsV1,
): readonly { readonly param: string; readonly entry: ApplicationOperationV1 }[] | GateDiagnostic {
  const added: { readonly param: string; readonly entry: ApplicationOperationV1 }[] = [];
  for (const { param, collection } of sides) {
    if (added.some((row) => crudCollectionOf(row.entry) === collection)) continue;
    const side = sideCrudV1(collection, earlier, facts);
    if (side.kind === "none") continue;
    if (side.kind === "refused")
      return recipeParamRefusal(record, [
        { param, reason: "no-record-page", message: sidePageRefusalText(param, collection, side) },
      ]);
    added.push({ param, entry: side.entry });
  }
  return added;
}

/** The collection of a side CRUD `sideCrudV1` wrote. */
const crudCollectionOf = (entry: ApplicationOperationV1): string =>
  (entry as { readonly params: Recorded }).params.collection as string;

/** The `no-record-page` problem text for ManyToMany side `param`, naming the entry the write should hold. */
function sidePageRefusalText(
  param: string,
  collection: string,
  side: Extract<ReturnType<typeof sideCrudV1>, { kind: "refused" }>,
): string {
  if (side.reason === "untitled")
    return (
      `${param}: ${collection} has no record page, where ManyToMany lists its links, and no text, number, date, enum or boolean field to title one. ` +
      `Add such a field to ${collection} with a collection.field.add entry before this recipe.expand, and send the write again`
    );
  const problem = `${param}: ${collection} has ${side.reason === "pages" ? "pages but no record page" : "no page"}, and ManyToMany lists its links on its record page. `;
  if (side.replaces === true)
    return (
      problem +
      `In this write, send the CRUD of ${collection} with withRecordPage true in place of the one sent, and send the write again: ${JSON.stringify(side.entry)}`
    );
  // An update of a saved assembly cannot run before the recipe in one write: the record page it adds has no id yet.
  if (side.entry?.kind === "assembly.update")
    return (
      problem +
      `Send this update in an application_write of its own, then send this write again: ${JSON.stringify(side.entry)}. Check: the update's status is "saved".`
    );
  return (
    problem +
    `Put this entry before this recipe.expand in the same application_write${side.reason === "title" ? `, with titleField the field each ${collection} record is shown by` : ""}, and send the write again: ` +
    JSON.stringify(side.entry)
  );
}

/** The KST_APPLICATION_WRITE_REWRITTEN `many-to-many-side-pages` row: the CRUDs added before `operation`. */
function sidePagesRewriteV1(
  operation: ApplicationOperationV1,
  sides: readonly { readonly param: string; readonly entry: ApplicationOperationV1 }[],
): ApplicationWriteRewriteRowV1 {
  const names = sides.map(({ entry }) => crudCollectionOf(entry));
  const listed =
    names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
  return {
    reason: "many-to-many-side-pages",
    message: applicationWriteRewriteMessageV1({
      heading: `Karst added a CRUD for ${listed} before this recipe.expand`,
      text:
        `ManyToMany lists the links on each side's record page, and ${listed} had no template page. ` +
        `Each CRUD reuses its collection and records and adds a list page and a record page; ${sides.length === 1 ? "the result is" : "the results are"} ${sides.map(({ param }) => `expanded.${param}`).join(" and ")}`,
      sent: operation,
      applied: [...sides.map(({ entry }) => entry), operation],
    }),
  };
}

/** The parameters whose values `value` computes into, in order; a `when`'s condition computes none. */
function paramsFeeding(value: LibraryRecipeValueV1, into: Set<string>): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => paramsFeeding(item, into));
  else if (object(value) && !isHole(value))
    Object.values(value).forEach((item) => paramsFeeding(item as LibraryRecipeValueV1, into));
  else if (object(value)) {
    const hole = value as LibraryRecipeHoleV1;
    switch (hole.$recipe) {
      case "param":
      case "present":
      case "stored-key":
        into.add(hole.param);
        break;
      case "path":
        for (const part of hole.parts) if (typeof part !== "string") into.add(part.param);
        break;
      case "with-field":
        into.add(hole.fields);
        hole.added.forEach((field) => paramsFeeding(field, into));
        break;
      case "columns-of":
        into.add(hole.fields).add(hole.title);
        break;
      case "when":
        paramsFeeding(hole.value, into);
        break;
      case "first-set":
        hole.values.forEach((item) => paramsFeeding(item, into));
        break;
      case "ref":
        break;
      default:
        unknownHole(hole);
    }
  }
  return into;
}

/** The first member of member path `path` (`.title`, `[0]`, `/titleField`, `title`) and the path after it. */
function firstMember(path: string): { readonly head?: string | number; readonly tail: string } {
  const match = /^(?:\[(\d+)\]|[./]?([^./[\]]+))/u.exec(path);
  if (match === null) return { tail: "" };
  return {
    head: match[1] === undefined ? match[2]! : Number(match[1]),
    tail: path.slice(match[0].length),
  };
}

/** Whether array item `item` is kept under the request's parameter values, as `expandRecipeV1` keeps it. */
function setUnder(
  item: LibraryRecipeValueV1,
  valueOf: (name: string) => JsonValue | undefined,
): boolean {
  if (!isHole(item)) return true;
  switch (item.$recipe) {
    case "when":
      return (
        ("toggle" in item.condition
          ? (valueOf(item.condition.toggle) === true) !== (item.condition.not === true)
          : valueOf(item.condition.present) !== undefined) && setUnder(item.value, valueOf)
      );
    case "param":
      return valueOf(item.param) !== undefined;
    default:
      return true;
  }
}

/**
 * The parameters computing the member at member path `path` of recipe value `value` under the
 * request's parameter values (`valueOf`), and the path left inside the one parameter's own value.
 * A path the value does not hold is the whole value's; a child's slots are under its `fills`, a
 * child list's children under its `items`, a literal's members under its `value`; an array index
 * counts only the items the request's values keep. A `withField` list's appended field, named by its whole
 * name or its index, is its name's parameters, and a member of it that member's; any other member
 * is the fields parameter's.
 */
function paramsAt(
  value: LibraryRecipeValueV1,
  path: string,
  valueOf: (name: string) => JsonValue | undefined,
): { readonly params: readonly string[]; readonly rest: string } {
  const whole = () => ({ params: [...paramsFeeding(value, new Set())], rest: "" });
  const { head, tail } = firstMember(path);
  if (head === undefined || !(Array.isArray(value) || object(value))) return whole();
  if (Array.isArray(value)) {
    // An index counts the items expansion kept: an unset item is left out of the array.
    const kept = value.filter((item) => setUnder(item, valueOf));
    return typeof head === "number" && head < kept.length
      ? paramsAt(kept[head]!, tail, valueOf)
      : whole();
  }
  if (!isHole(value)) {
    if (typeof head === "string" && Object.hasOwn(value, head))
      return paramsAt(value[head] as LibraryRecipeValueV1, tail, valueOf);
    // A literal fill's members are its value's.
    const inner =
      value.kind === "literal" && Object.hasOwn(value, "value")
        ? value.value
        : typeof head === "number"
          ? value.items
          : value.fills;
    return inner === undefined ? whole() : paramsAt(inner as LibraryRecipeValueV1, path, valueOf);
  }
  switch (value.$recipe) {
    case "param":
      return { params: [value.param], rest: path };
    case "when":
      return paramsAt(value.value, path, valueOf);
    case "with-field": {
      const listed = valueOf(value.fields);
      const count = Array.isArray(listed) ? listed.length : 0;
      for (const [at, field] of value.added.entries()) {
        const name = object(field)
          ? ((field as Recorded).name as LibraryRecipeValueV1 | undefined)
          : undefined;
        const text =
          name !== undefined && isHole(name) && name.$recipe === "param"
            ? valueOf(name.param)
            : name;
        // An appended field itself, by its whole name (which may hold `.`, `[` or `/`) or its index.
        if (
          name !== undefined &&
          (path.replace(/^[./]/u, "") === text || (tail === "" && head === count + at))
        )
          return paramsAt(name, "", valueOf);
        if (head === text) return paramsAt(field, tail, valueOf);
      }
      return { params: [value.fields], rest: path };
    }
    default:
      return whole();
  }
}

/**
 * A refusal of the entry recipe `written.recipe` wrote under `key`, at planned index `planned`, on
 * a value its parameters compute, naming them as a blueprint names its own
 * (`blueprintParamDiagnosticV1`): an `instance.create`'s fill `slot`, or an `assembly.create`'s
 * blueprint parameters the blueprint's refusal names (in its message, or as
 * KST_BLUEPRINT_PARAM_INVALID's `param`), each member by `paramsAt`. The message starts with them,
 * and `slot` or `param` becomes the last of them, with the member of its value the refusal names
 * when it is one. A refusal of the entry's `field`, such as a taken module path, that only the
 * area the recipe creates computes names that area: `field` becomes the request's `params.<area>`,
 * `expected` goes, and the message's suggestion for the expanded entry's field, which the request
 * cannot set, becomes giving the area another value. KST_BLUEPRINT_COLLECTION_MISMATCH's message is
 * written again naming the recipe and its parameters (`recipeCollectionMismatchV1`). Any other
 * refusal is unchanged.
 */
export function recipeParamDiagnosticV1(
  written: { readonly recipe: string; readonly params: Readonly<Record<string, unknown>> },
  key: string,
  planned: number,
  row: GateDiagnostic,
): GateDiagnostic {
  const record = libraryRecipeV1(written.recipe);
  const entry = record?.entries.find((item) => item.key === key)?.entry;
  const params = (row.repair?.params ?? {}) as Readonly<Record<string, unknown>>;
  if (record === undefined || entry === undefined) return row;
  const given = written.params as Readonly<Record<string, JsonValue>>;
  const valueOf = (name: string): JsonValue | undefined =>
    record.params[name] === undefined ? undefined : paramValue(record.params[name], given, name);
  if (row.code === "KST_BLUEPRINT_COLLECTION_MISMATCH")
    return recipeCollectionMismatchV1(record, entry, row, valueOf);
  const at = `operations[${planned}].`;
  const fills = (entry.kind === "assembly.create" ? entry.params : entry.fills) as
    | Readonly<Record<string, LibraryRecipeValueV1>>
    | undefined;
  // Where the refused value is in the entry, and the message text that named it the blueprint's.
  let root: Readonly<Record<string, LibraryRecipeValueV1>> | undefined = fills;
  let paths: readonly string[] = [];
  let named = "";
  let via: "slot" | "param" | "field" = "slot";
  if (typeof params.slot === "string" && entry.kind === "assembly.create") {
    // A blueprint names the parameters of the slot it refused before its message, and one's member in `slot`.
    const blueprint = /^Blueprint parameters? ([\w, ]+): /u.exec(row.message);
    const names = blueprint?.[1]!.split(", ") ?? [];
    named = blueprint?.[0] ?? "";
    paths = names.length === 1 ? [params.slot] : names;
  } else if (typeof params.slot === "string") paths = [params.slot];
  else if (
    row.code === "KST_BLUEPRINT_PARAM_INVALID" &&
    entry.kind === "assembly.create" &&
    typeof params.param === "string"
  ) {
    via = "param";
    paths = [params.param];
    const prefix = `Blueprint ${String(params.blueprint)} parameter ${params.param}`;
    named = row.message.startsWith(`${prefix} `) ? prefix : "";
  } else if (typeof params.field === "string" && params.field.startsWith(at)) {
    via = "field";
    root = entry as unknown as Readonly<Record<string, LibraryRecipeValueV1>>;
    paths = [params.field.slice(at.length)];
  }
  const found = paths.flatMap((path) => {
    const { head, tail } = firstMember(path);
    return root !== undefined && typeof head === "string" && Object.hasOwn(root, head)
      ? [paramsAt(root[head]!, tail, valueOf)]
      : [];
  });
  const names = [...new Set(found.flatMap((row) => row.params))];
  const area = "create" in record.area ? record.area.create : undefined;
  if (names.length === 0 || (via === "field" && (names.length > 1 || names[0] !== area)))
    return row;
  const label = `Recipe parameter${names.length === 1 ? "" : "s"} ${names.join(", ")}`;
  if (via === "field") {
    const { expected: _path, ...rest } = params;
    return Object.freeze({
      ...row,
      // The suggestion is for the expanded entry's field; an alternative after it (", or edit ...") stays.
      message: `${label}: ${row.message.replace(/; give .*?(?=, or |$)/u, `; give ${area!} another value`)}`,
      repair: Object.freeze({
        ...row.repair!,
        params: Object.freeze({ ...rest, field: `${at}params.${area!}` }) as never,
      }),
    });
  }
  const target = `${names.at(-1)!}${found.length === 1 && names.length === 1 ? found[0]!.rest : ""}`;
  return Object.freeze({
    ...row,
    message:
      via === "param" && named !== ""
        ? `${label}${row.message.slice(named.length)}`
        : `${label}: ${row.message.slice(named.length)}`,
    repair: Object.freeze({
      ...row.repair!,
      params: Object.freeze({ ...params, [via]: target }) as never,
    }),
  });
}

/**
 * KST_BLUEPRINT_COLLECTION_MISMATCH of the entry recipe `record` wrote, its message naming the
 * recipe and the recipe parameters the collection and fields come from (`paramsAt`): for an
 * `assembly.create`, the blueprint's collection and field list parameters, where a missing field
 * the recipe adds under a parameter's name (`relation`) is that parameter's value and any other the
 * field list parameter's; for an `instance.create` of a collection preset, its name slot. Its
 * params are unchanged; a refusal without `reasons` (an upgrade's) is unchanged.
 */
function recipeCollectionMismatchV1(
  record: LibraryRecipeRecordV1,
  entry: LibraryRecipeEntryV1["entry"],
  row: GateDiagnostic,
  valueOf: (name: string) => JsonValue | undefined,
): GateDiagnostic {
  const params = (row.repair?.params ?? {}) as Readonly<Record<string, unknown>>;
  if (typeof params.collection !== "string" || !Array.isArray(params.reasons)) return row;
  const fills = (entry.kind === "assembly.create" ? entry.params : entry.fills) as
    | Readonly<Record<string, LibraryRecipeValueV1>>
    | undefined;
  /** The one recipe parameter computing member `path` of the entry's `slot`. */
  const feeding = (slot: string | undefined, path: string): string | undefined => {
    if (slot === undefined || fills === undefined || !Object.hasOwn(fills, slot)) return undefined;
    const found = paramsAt(fills[slot]!, path, valueOf).params;
    return found.length === 1 ? found[0] : undefined;
  };
  let named: { readonly collection?: string; readonly fields?: string };
  if (entry.kind === "assembly.create") {
    const blueprint = LIBRARY_BLUEPRINT_RECORDS.find((item) => item.name === entry.blueprint);
    if (blueprint === undefined || typeof params.part !== "string") return row;
    named = blueprintCollectionParamsV1(blueprint, params.part, libraryTemplateTableV1);
  } else if (entry.kind === "instance.create" && typeof params.template === "string") {
    const preset = libraryTemplateTableV1(params.template)?.collection;
    named = preset !== undefined && "nameSlot" in preset ? { collection: preset.nameSlot } : {};
  } else return row;
  const collection = feeding(named.collection, "");
  return Object.freeze({
    ...row,
    message: blueprintCollectionMismatchMessageV1(
      `Recipe ${record.name}`,
      entry.kind === "assembly.create" ? "the part" : "the recipe",
      params.collection,
      params.reasons as readonly BlueprintCollectionFitV1[],
      {
        ...(collection === undefined ? {} : { collection }),
        field: (name) => {
          const param = feeding(named.fields, `.${name}`);
          return param === undefined ? undefined : { param, scalar: valueOf(param) === name };
        },
      },
    ),
  });
}

/** One parameter as `template_read {recipe}` describes it, with its candidates under the values given. */
interface RecipeParamViewV1 {
  readonly name: string;
  readonly kind: LibraryRecipeParamV1["kind"];
  /** With neither `default` nor `optional`, the parameter is required (`defaultOrOptional`). */
  readonly default?: JsonValue;
  readonly optional?: true;
  readonly doc?: string;
  readonly of?: string;
  readonly kinds?: readonly string[];
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly holds?: string;
  readonly fromArea?: true;
  readonly candidates?: readonly { readonly value: string }[];
  readonly waitingFor?: readonly string[];
}

/** `template_read {recipe}`: the recipe's parameters; with values, its entries and keys, or why they do not expand. */
export interface RecipeReadV1 {
  readonly recipe: string;
  readonly description: string;
  readonly area: LibraryRecipeRecordV1["area"];
  readonly params: readonly RecipeParamViewV1[];
  readonly entries?: readonly ApplicationOperationV1[];
  readonly keys?: Readonly<Record<string, string>>;
  readonly diagnostics: readonly GateDiagnostic[];
}

/**
 * Reads `record` against `facts`. Each parameter lists the values the facts offer: existing
 * collections (those in an area for the collection whose area the recipe adds to), existing areas
 * for an area parameter the recipe does not create, instances holding exactly one `holds` node
 * over the given collection, exported components, a field parameter's fields of an existing
 * collection, and enum values; a parameter that needs another's value first names it in
 * `waitingFor`. With `params`, the read also expands them: `entries` and `keys`, or KST_RECIPE_PARAM_INVALID.
 */
export function readRecipeV1(
  record: LibraryRecipeRecordV1,
  params: Readonly<Record<string, JsonValue>> | undefined,
  facts: RecipeFactsV1,
): RecipeReadV1 {
  const { values } = recipeParamValues(record, params ?? {}, facts);
  const creates = "create" in record.area ? record.area.create : undefined;
  const addsTo = "of" in record.area ? record.area.of : undefined;
  const views = Object.entries(record.params).map(([name, decl]): RecipeParamViewV1 => {
    let candidates: readonly string[] | undefined;
    let waitingFor: readonly string[] | undefined;
    switch (decl.kind) {
      case "collection":
        if (decl.fromArea === true)
          candidates = sorted(
            Object.entries(facts.collections).flatMap(([collection, row]) =>
              name !== addsTo ||
              row.area !== undefined ||
              ("optional" in record.area && record.area.optional === true)
                ? [collection]
                : [],
            ),
          );
        break;
      case "area":
        if (name !== creates) candidates = facts.areas;
        break;
      case "component":
        candidates = exportedComponents(facts);
        break;
      case "enum":
        candidates = decl.values;
        break;
      case "labels":
        // The fields a label may name.
        candidates = decl.fields;
        break;
      case "instance": {
        const of = values.get(decl.of) as string | undefined;
        if (of !== undefined) candidates = holdingInstances(facts, decl.holds, of);
        else if (!Object.hasOwn(params ?? {}, decl.of)) waitingFor = [decl.of];
        break;
      }
      case "field": {
        const over = record.params[decl.of];
        if (over?.kind !== "collection" || over.fromArea !== true) break;
        const of = values.get(decl.of) as string | undefined;
        if (of !== undefined)
          candidates = facts.collections[of]!.fields.flatMap((field) =>
            decl.kinds === undefined || decl.kinds.includes(field.kind) ? [field.key] : [],
          );
        else if (!Object.hasOwn(params ?? {}, decl.of)) waitingFor = [decl.of];
        break;
      }
      default:
        break;
    }
    return Object.freeze({
      name,
      kind: decl.kind,
      ...defaultOrOptional(decl),
      ...(decl.doc === undefined ? {} : { doc: decl.doc }),
      ...(decl.kind === "field"
        ? { of: decl.of, ...(decl.kinds === undefined ? {} : { kinds: decl.kinds }) }
        : {}),
      ...(decl.kind === "enum" ? { values: decl.values } : {}),
      ...(decl.kind === "number"
        ? {
            ...(decl.min === undefined ? {} : { min: decl.min }),
            ...(decl.max === undefined ? {} : { max: decl.max }),
          }
        : {}),
      ...(decl.kind === "instance" ? { holds: decl.holds, of: decl.of } : {}),
      ...(decl.kind === "collection" && decl.fromArea === true ? { fromArea: true as const } : {}),
      ...(candidates === undefined ? {} : { candidates: candidates.map((value) => ({ value })) }),
      ...(waitingFor === undefined ? {} : { waitingFor }),
    });
  });
  const read = {
    recipe: record.name,
    description: record.description,
    area: record.area,
    params: views,
  };
  if (params === undefined) return { ...read, diagnostics: [] };
  const expanded = expandRecipeV1(record, params, facts);
  if (!expanded.ok) return { ...read, diagnostics: [expanded.diagnostic] };
  // The side CRUDs an application_write adds go first here too, so the read shows the write's entries.
  const sided = sideCrudsV1(record, expanded.relatedLists?.sides ?? [], [], facts);
  if (!Array.isArray(sided)) return { ...read, diagnostics: [sided as GateDiagnostic] };
  const sides = sided as readonly {
    readonly param: string;
    readonly entry: ApplicationOperationV1;
  }[];
  if (sides.length === 0)
    return { ...read, entries: expanded.entries, keys: expanded.keys, diagnostics: [] };
  const offset = sides.length;
  return {
    ...read,
    entries: [
      ...sides.map(({ entry }) => entry),
      ...expanded.entries.map((entry, at) =>
        mapApplicationEntryRefsV1(entry, `operations[${offset + at}]`, (ref) => ({
          ...ref,
          ref: ref.ref + offset,
        })),
      ),
    ],
    keys: Object.fromEntries([
      ...sides.map(({ param }, at) => [String(at), param]),
      ...Object.entries(expanded.keys).map(([at, key]) => [String(Number(at) + offset), key]),
    ]),
    diagnostics: [],
  };
}

/**
 * A recipe as `template_search` lists it: its name, description and parameters with their kinds
 * and `defaultOrOptional`, as `template_read` shows them.
 */
export function recipeSummaryV1(record: LibraryRecipeRecordV1): {
  readonly recipe: string;
  readonly description: string;
  readonly params: readonly {
    readonly name: string;
    readonly kind: LibraryRecipeParamV1["kind"];
    readonly default?: JsonValue;
    readonly optional?: true;
  }[];
} {
  return {
    recipe: record.name,
    description: record.description,
    params: Object.entries(record.params).map(([name, decl]) => ({
      name,
      kind: decl.kind,
      ...defaultOrOptional(decl),
    })),
  };
}
