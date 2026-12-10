/**
 * `area.delete`: the code an area deletes, read from the
 * projection facts of the basis, and what keeps it from deleting its area.
 *
 * Explicit members (membership rules `tag`, `module-default`, `assembly`) are deleted. An inferred
 * member is deleted only when no kept node and no entry point reaches it through `uses`, `renders`
 * or `invokes` edges, so helpers that only use each other go together. The removal step builder
 * then removes the instances, assemblies and hand-written declarations as one run.
 */
import {
  HTTP_METHOD_EXPORT_NAMES,
  declarationLocalNames,
  moduleStatements,
  type RoutingConfigurationV1,
} from "@karst/nf-core";
import {
  applicationModuleStemV1,
  formatApplicationNodeIdV1,
  type ApplicationAreaDeleteRefusalReasonV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  DEFAULT_CLIENT_ENTRY_MODULE,
  isFileRouteModulePathV1,
  selectClientEntryV1,
  type NormFile,
} from "@karst/nf-transform";
import {
  nfFileRoutePageRowsV1,
  nfRouteTableV1,
  type NfNodeHandleV1,
  type NfOperationV1,
} from "@karst/nf-transform/nf-operations";
import type { ApplicationBatchFactsV1 } from "./application-write.js";
import type { CatalogInstanceDiagnosticV1 } from "./catalog-instance.js";

/** One template instance of the basis as the delete reads it. */
interface ApplicationAreaDeleteInstanceV1 {
  readonly id: string;
  /** The node ids its root statement declares. */
  readonly root: readonly string[];
  /** The project templates its record and its child-template fills name, as `project:<path>#<export>`. */
  readonly templates: readonly string[];
  /** The assembly it is a part of. */
  readonly assembly?: string;
  /** Every member declares a collection: a standalone `Collection` instance. */
  readonly collection: boolean;
  /** Its members' module statements. */
  readonly members: readonly { readonly path: string; readonly index: number }[];
}

export interface ApplicationAreaDeleteInputV1 {
  readonly slug: string;
  readonly collections?: "remove";
  /** The entry's batch index, which its refusals name. */
  readonly index: number;
  readonly facts: ApplicationBatchFactsV1;
  /** The basis NF. */
  readonly files: readonly NormFile[];
  readonly instances: readonly ApplicationAreaDeleteInstanceV1[];
  /** Each assembly's present part instances, by assembly id. */
  readonly assemblies: ReadonlyMap<string, readonly string[]>;
  readonly routing?: RoutingConfigurationV1;
  readonly entryPath?: string | null;
  /** Nodes whose statements an earlier entry of the batch names: their edges are dropped. */
  readonly rewritten: ReadonlySet<string>;
}

/** What an `area.delete` removes, and what it leaves. */
export interface ApplicationAreaDeletePlanV1 {
  /** Standalone template instances, which go through the removal run. */
  readonly instances: readonly string[];
  readonly assemblies: readonly string[];
  /** Hand-written module statements, by basis handle. */
  readonly declarations: readonly NfNodeHandleV1[];
  /** The record's `area.record.remove` and the `jsdoc.tag.remove` of each kept statement's tag naming the slug. */
  readonly operations: readonly NfOperationV1[];
  /** Modules whose default names the slug: each one's tag goes unless the module rule removes the module. */
  readonly defaults: readonly string[];
  /** The record modules, which the module rule reads. */
  readonly records: readonly string[];
  /** Kept instances whose tag goes, which the in-instance check exempts. */
  readonly tagged: readonly string[];
  /** Every deleted member by node id; an inferred one with why it went. */
  readonly members: readonly { readonly node: string; readonly inferred?: "unreachable" }[];
  /** The collection members that stay without `collections: "remove"`. */
  readonly collections: readonly string[];
}

const EXPLICIT_RULES: ReadonlySet<string> = new Set(["tag", "module-default", "assembly"]);
const WALKED: ReadonlySet<string> = new Set(["uses", "renders", "invokes"]);
const COLLECTION_EDGES: ReadonlySet<string> = new Set(["reads", "writes", "relates"]);
const HTTP_METHODS: ReadonlySet<string> = new Set(HTTP_METHOD_EXPORT_NAMES);
/** Top-level statements that run when their module loads. */
const EFFECT_KINDS: ReadonlySet<string> = new Set([
  "ExprStmt",
  "If",
  "While",
  "ForOf",
  "For",
  "SwitchStmt",
  "Throw",
  "Try",
]);

const diagnostic = (
  code: string,
  message: string,
  id: string,
  params: CatalogInstanceDiagnosticV1["repair"]["params"],
): CatalogInstanceDiagnosticV1 => ({ code, fault: "user", message, repair: { id, params } });
const sorted = (values: Iterable<string>) =>
  [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/**
 * The plan of `area.delete` `input.slug`, or its refusals: KST_SOURCE_TARGET_NOT_FOUND for an area the basis does not
 * name; KST_SOURCE_OPERATION_INAPPLICABLE for a record problem or a tag site naming the slug that also names another area
 * or holds an invalid `@area` line; KST_AREA_DELETE_REFUSED with every hit, one diagnostic per reason; KST_REMOVAL_LEAVES_DEPENDENTS
 * `file-page` for a hand-written page-file screen or HTTP route handler it would delete, which no
 * operation removes.
 */
export function applicationAreaDeletePlanV1(
  input: ApplicationAreaDeleteInputV1,
):
  | ApplicationAreaDeletePlanV1
  | { readonly kind: "refused"; readonly diagnostics: readonly CatalogInstanceDiagnosticV1[] } {
  const { slug, facts, index, files } = input;
  const area = formatApplicationNodeIdV1({ form: "area", slug });
  const refused = (...diagnostics: CatalogInstanceDiagnosticV1[]) => ({
    kind: "refused" as const,
    diagnostics,
  });
  const target = (detail: string) =>
    refused(
      diagnostic("KST_SOURCE_OPERATION_INAPPLICABLE", detail, "fix-source-operation", {
        index,
        operation: "area.delete",
        reason: "target",
        detail,
      }),
    );
  const named = facts.sites.filter((site) => site.slugs.includes(slug));
  const records = facts.records.filter((record) => record.slug === slug);
  const owned = Object.entries(facts.membership).filter(([, row]) => row.area === slug);
  if (owned.length === 0 && named.length === 0 && records.length === 0) {
    return refused(
      diagnostic(
        "KST_SOURCE_TARGET_NOT_FOUND",
        `No area of this basis has the slug ${slug}`,
        "reread-source-basis",
        {
          component: "application_write",
          reason: "missing-target",
          target: area,
          index,
        },
      ),
    );
  }
  const unsound = records.filter((record) => record.problem !== undefined);
  if (unsound.length > 0)
    return target(
      `area ${slug}'s records in ${sorted(unsound.map((record) => record.path)).join(", ")} are malformed, invalid or duplicated; edit them by hand first`,
    );
  for (const site of named) {
    const where =
      site.statement === undefined
        ? `the module default of ${site.path}`
        : `the tag on statement ${site.statement} of ${site.path}`;
    if (site.slugs.length > 1)
      return target(
        `${where} names areas ${site.slugs.join(", ")}; resolve it with member.move or by hand first`,
      );
    if (site.invalid === true)
      return target(
        `${where} also has an @area line that names no one valid slug, which the delete would drop; edit it by hand first`,
      );
  }

  // Which instance each node id is the root of, and the node ids each statement declares.
  const instanceOf = new Map<string, ApplicationAreaDeleteInstanceV1>();
  for (const instance of input.instances)
    for (const id of instance.root) instanceOf.set(id, instance);
  const statementIds = new Map<string, string[]>();
  const key = (path: string, statement: number) => `${path}\0${statement}`;
  for (const [id, at] of Object.entries(facts.declarations))
    statementIds.set(key(at.path, at.statement), [
      ...(statementIds.get(key(at.path, at.statement)) ?? []),
      id,
    ]);
  /** The node ids of statement `statement` of `path`: its declarations, or the root its instance members fold into. */
  const idsAt = (
    path: string,
    statement: number,
    node: Parameters<typeof declarationLocalNames>[0],
  ): readonly string[] => {
    const own = statementIds.get(key(path, statement));
    if (own !== undefined) return own;
    const stem = applicationModuleStemV1(path);
    return stem === undefined
      ? []
      : sorted(
          declarationLocalNames(node).flatMap(
            (name) => facts.members[formatApplicationNodeIdV1({ form: "decl", stem, name })] ?? [],
          ),
        );
  };

  // Members: explicit by rules 1–3, inferred by rules 4–6. Routes go with their screens; collections stay without the flag.
  const explicit = new Set<string>(),
    inferred = new Set<string>();
  const kept: string[] = [];
  for (const [node, row] of owned) {
    if (node.startsWith("route:")) continue;
    if (node.startsWith("collection:") && input.collections !== "remove") {
      kept.push(node);
      continue;
    }
    (EXPLICIT_RULES.has(row.rule) ? explicit : inferred).add(node);
  }
  const hits = new Map<
    ApplicationAreaDeleteRefusalReasonV1,
    { nodes: Set<string>; notes: string[] }
  >();
  const hit = (
    reason: ApplicationAreaDeleteRefusalReasonV1,
    nodes: readonly string[],
    note: string,
  ) => {
    const row = hits.get(reason) ?? { nodes: new Set<string>(), notes: [] };
    for (const node of nodes) row.nodes.add(node);
    row.notes.push(note);
    hits.set(reason, row);
  };
  // Child areas, and assemblies split across areas in either direction.
  for (const child of facts.records) {
    if (child.record?.parent === slug && child.problem === undefined)
      hit(
        "child-area",
        [formatApplicationNodeIdV1({ form: "area", slug: child.record.slug })],
        `area ${child.record.slug} names ${slug} as its parent`,
      );
  }
  for (const [assembly, parts] of input.assemblies) {
    const inArea = facts.membership[assembly]?.area === slug;
    for (const part of parts) {
      const root = input.instances
        .find((row) => row.id === part)
        ?.root.find((id) => facts.membership[id] !== undefined);
      if (root === undefined) continue;
      const partIn = facts.membership[root]!.area === slug;
      if (inArea && !partIn)
        hit(
          "split-assembly",
          [assembly, root],
          `assembly ${assembly} is in area ${slug} and its part ${root} in area ${facts.membership[root]!.area}`,
        );
      if (!inArea && partIn)
        hit(
          "split-assembly",
          [root, assembly],
          `part ${root} is in area ${slug} and its assembly ${assembly} is not`,
        );
    }
  }

  // Entry points: route screens and layouts, page-file default exports, HTTP route handlers, the
  // selected client entry, reserved exports and the declarations of modules with side effects.
  const entries = new Set<string>();
  const pages = new Set<string>(),
    handlers = new Set<string>();
  /** The routes tables, and the client-entry candidates of the deciding rung: an explicit member among them refuses `entry`. */
  const tables = new Set<string>(),
    clientEntries = new Set<string>();
  /** Route screens and layouts. */
  const routed = new Set<string>();
  for (const edge of facts.edges)
    if (edge.kind === "renders" && edge.from.startsWith("route:")) {
      entries.add(edge.to);
      routed.add(edge.to);
    }
  const pageFiles = new Set(
    input.routing?.pages === "files"
      ? nfFileRoutePageRowsV1(files, input.routing).map((row) => row.file)
      : [],
  );
  const routeModule = (path: string) =>
    input.routing !== undefined && isFileRouteModulePathV1(input.routing, path);
  for (const file of files) {
    const statements = moduleStatements(file.nf);
    const effects = statements.some((node) => EFFECT_KINDS.has(node.kind));
    // The statements holding the route table's rows: its `createRouter` const, or each route list const it reads.
    const read = nfRouteTableV1({ root: file.nf, imports: file.imports });
    const tableAt = new Set(
      read === undefined ? [] : [read.path[0], ...read.rows.map((row) => row.path[0])],
    );
    statements.forEach((node, at) => {
      const ids = idsAt(file.path, at, node);
      const names = declarationLocalNames(node);
      const page = pageFiles.has(file.path) && node.defaultExport === true;
      const handler =
        routeModule(file.path) &&
        node.exported === true &&
        names.some((name) => HTTP_METHODS.has(name));
      const table = tableAt.has(at);
      for (const id of ids) {
        if (page) pages.add(id);
        if (handler) handlers.add(id);
        if (table) tables.add(id);
        if (effects || page || handler || table) entries.add(id);
      }
    });
  }
  const candidates =
    input.routing?.pages === "files" ? files.filter((file) => !routeModule(file.path)) : files;
  const selected = selectClientEntryV1(
    candidates.map((file) => ({ path: file.path, statements: moduleStatements(file.nf) })),
    input.entryPath ?? DEFAULT_CLIENT_ENTRY_MODULE,
  );
  for (const row of selected.kind === "none"
    ? []
    : selected.kind === "entry"
      ? [selected.candidate]
      : selected.candidates) {
    const at = moduleStatements(files.find((file) => file.path === row.path)!.nf).indexOf(
      row.declaration,
    );
    for (const id of idsAt(row.path, at, row.declaration)) {
      entries.add(id);
      clientEntries.add(id);
    }
  }
  // Removing one of the deciding rung's candidates changes the selection (removal never fills an earlier rung); the routes table holds every route.
  for (const node of sorted(explicit)) {
    if (tables.has(node))
      hit(
        "entry",
        [node],
        `${node} is the routes table; untag it (member.untag or member.move) first`,
      );
    else if (clientEntries.has(node))
      hit(
        "entry",
        [node],
        `${node} is ${selected.kind === "entry" ? "the client entry" : "a candidate of the client entry"}, ` +
          "which deleting it would change; untag it (member.untag or member.move) first",
      );
  }

  // Reachability over the edges that still hold, with each instance's project templates as edges from its root.
  const templateNode = (item: string) => {
    const hash = item.lastIndexOf("#");
    const path = item.slice("project:".length, hash),
      name = item.slice(hash + 1);
    const file = files.find((row) => row.path === path);
    const at =
      file === undefined
        ? -1
        : moduleStatements(file.nf).findIndex((node) =>
            name === "default"
              ? node.defaultExport === true
              : declarationLocalNames(node).includes(name),
          );
    return at < 0 ? [] : idsAt(path, at, moduleStatements(file!.nf)[at]!);
  };
  const outgoing = new Map<string, { readonly kind: string; readonly to: string }[]>();
  const link = (from: string, kind: string, to: string) =>
    outgoing.set(from, [...(outgoing.get(from) ?? []), { kind, to }]);
  for (const edge of facts.edges)
    if (WALKED.has(edge.kind) && !edge.from.startsWith("route:") && !input.rewritten.has(edge.from))
      link(edge.from, edge.kind, edge.to);
  for (const instance of input.instances)
    for (const item of instance.templates)
      for (const to of templateNode(item))
        for (const from of instance.root) link(from, "template", to);
  const deleting = (node: string) => explicit.has(node) || inferred.has(node);
  /**
   * The one use of a member by kept code the run takes away itself: a routes table's reference to a
   * routed screen (`route.remove`). Every other use by a kept node refuses `used`.
   */
  const removedUse = (from: string, kind: string, node: string) =>
    kind === "uses" && tables.has(from) && routed.has(node);
  const universe = new Set<string>([
    ...Object.keys(facts.declarations),
    ...Object.keys(facts.membership),
    ...Object.values(facts.members),
    ...facts.edges.flatMap((edge) => [edge.from, edge.to]),
    ...instanceOf.keys(),
    ...Object.keys(facts.assemblies),
  ]);
  const start = [...universe].filter(
    (node) =>
      !node.startsWith("route:") && !node.startsWith("area:") && node !== "app" && !deleting(node),
  );
  const reached = new Map<string, string>();
  for (const node of entries) if (inferred.has(node)) reached.set(node, "an entry point");
  const queue = [...start, ...reached.keys()];
  const users = new Map<string, Set<string>>();
  while (queue.length > 0) {
    const from = queue.shift()!;
    const keptFrom = !deleting(from);
    for (const { kind, to } of outgoing.get(from) ?? []) {
      if (explicit.has(to)) {
        if (!keptFrom) continue;
        if (kind === "template")
          hit("template", [to, from], `${from}'s template instance names project template ${to}`);
        else if (!removedUse(from, kind, to)) hit("used", [to], `${from} ${kind} ${to}`);
      } else if (inferred.has(to)) {
        users.set(to, new Set([...(users.get(to) ?? []), from]));
        if (!reached.has(to)) {
          reached.set(to, from);
          queue.push(to);
        }
      }
    }
  }
  // A collection edge counts only when the collection goes. One out of generated code is KST_REMOVED_MEMBER_STILL_REFERENCED's, which names the owner's update.
  for (const edge of facts.edges) {
    if (
      COLLECTION_EDGES.has(edge.kind) &&
      explicit.has(edge.to) &&
      !deleting(edge.from) &&
      !input.rewritten.has(edge.from) &&
      !instanceOf.has(edge.from) &&
      !edge.from.startsWith("a:")
    ) {
      hit("used", [edge.to], `${edge.from} ${edge.kind} ${edge.to}`);
    }
  }
  const marked = sorted(facts.dynamic.filter((node) => !deleting(node) || reached.has(node)));
  const handRemoval = (node: string) => pages.has(node) || handlers.has(node);
  const repairOf = (node: string) =>
    handRemoval(node)
      ? "it is a page-file or HTTP route export, which no operation removes: remove it by hand first"
      : `tag it into the area that keeps it (member.tag or member.move), or into ${slug}, which deletes it`;
  if (marked.length > 0 && inferred.size > 0) {
    for (const node of sorted(inferred))
      hit(
        "inferred",
        [node, ...marked],
        `${node} is inferred and ${marked.map((row) => (row === "app" ? "app (an import() in a module statement that declares nothing)" : row)).join(", ")} ` +
          `can load any module by dynamic import; ${repairOf(node)}`,
      );
  } else {
    for (const [node, from] of [...reached].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const by = sorted(users.get(node) ?? []);
      hit(
        "inferred",
        [node],
        `${node} is inferred and reached from ${by.length === 0 ? from : by.join(", ")}; ${repairOf(node)}`,
      );
    }
  }
  const deleted = new Set([...explicit, ...[...inferred].filter((node) => !reached.has(node))]);
  // A statement declaring a kept name beside a deleted one: removing it would take the kept one along.
  for (const ids of statementIds.values()) {
    const gone = ids.filter((id) => deleted.has(id)),
      staying = ids.filter((id) => !deleted.has(id));
    if (gone.length > 0 && staying.length > 0)
      hit(
        "used",
        [...gone, ...staying],
        `${gone.join(", ")} share a statement with ${staying.join(", ")}, which stay`,
      );
  }
  if (hits.size > 0) {
    return refused(
      ...[...hits].map(([reason, row]) =>
        diagnostic(
          "KST_AREA_DELETE_REFUSED",
          `area.delete ${slug}: ${row.notes.join("; ")}`,
          "revise-area-delete",
          { reason, index, area: slug, nodes: sorted(row.nodes) },
        ),
      ),
    );
  }

  // The run: instances by root, assemblies whole, hand-written statements; what stays loses its tag.
  const instances = new Set<string>(),
    assemblies = new Set<string>();
  for (const node of deleted) {
    if (node.startsWith("a:")) {
      assemblies.add(node);
      continue;
    }
    const instance = instanceOf.get(node);
    if (instance === undefined) continue;
    // A part goes with its assembly, which the area holds; a standalone Collection instance stays without the flag.
    if (instance.assembly === undefined && !(instance.collection && input.collections !== "remove"))
      instances.add(instance.id);
  }
  const gone = new Set<string>();
  for (const instance of input.instances) {
    const removed =
      instances.has(instance.id) ||
      (instance.assembly !== undefined &&
        assemblies.has(instance.assembly) &&
        !(instance.collection && input.collections !== "remove"));
    if (removed) for (const member of instance.members) gone.add(key(member.path, member.index));
  }
  const declarations: NfNodeHandleV1[] = [];
  const unremovable: CatalogInstanceDiagnosticV1[] = [];
  for (const [at, ids] of statementIds) {
    if (gone.has(at) || !ids.some((id) => deleted.has(id)) || ids.some((id) => instanceOf.has(id)))
      continue;
    const { path, statement } = facts.declarations[ids[0]!]!;
    const node = moduleStatements(files.find((file) => file.path === path)!.nf)[statement]!;
    const page = ids.find(handRemoval);
    if (page !== undefined) {
      unremovable.push(
        diagnostic(
          "KST_REMOVAL_LEAVES_DEPENDENTS",
          `${page} is ${pages.has(page) ? "the default export of page file" : "an HTTP handler of route file"} ${path}, which no route operation removes; remove it by hand first`,
          "fix-route-removal",
          { path, reason: "file-page", id: page },
        ),
      );
      continue;
    }
    gone.add(at);
    declarations.push({ kind: "node", path, id: node.id, occurrence: [statement] });
  }
  if (unremovable.length > 0) return refused(...unremovable);
  const tagged = new Set<string>();
  const operations: NfOperationV1[] = records.map((record) => ({
    kind: "area.record.remove",
    module: { kind: "module", path: record.path },
    slug,
  }));
  for (const site of named) {
    if (site.statement === undefined || gone.has(key(site.path, site.statement))) continue;
    const node = moduleStatements(files.find((file) => file.path === site.path)!.nf)[
      site.statement
    ]!;
    operations.push({
      kind: "jsdoc.tag.remove",
      target: { kind: "node", path: site.path, id: node.id, occurrence: [site.statement] },
      tag: "area",
    });
    const owner = input.instances.find((row) =>
      row.members.some((member) => member.path === site.path && member.index === site.statement),
    );
    if (owner !== undefined) tagged.add(owner.id);
  }
  return {
    instances: sorted(instances),
    assemblies: sorted(assemblies),
    declarations,
    operations,
    defaults: sorted(named.flatMap((site) => (site.statement === undefined ? [site.path] : []))),
    records: sorted(records.map((record) => record.path)),
    tagged: sorted(tagged),
    members: sorted(deleted).map((node) =>
      inferred.has(node) ? { node, inferred: "unreachable" as const } : { node },
    ),
    collections: sorted(kept.map((node) => node.slice("collection:".length))),
  };
}
