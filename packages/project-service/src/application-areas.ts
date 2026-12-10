/**
 * Areas in the application projection. `@area` tags and `@area-record` records are read from the modules'
 * area blocks (`areaBlocksOfV1`), which the area tag operations classify the same way; membership, area nodes, their `contains` edges, the provides note and the KST_AREA_INCONSISTENT
 * diagnostics follow from them and the projection's folded edges. The derivation calls this once
 * its kinds and edges are final. Equal inputs give equal output in any input order.
 *
 * The internal state (`ApplicationAreaStateV1`) is what the area read and `application_write`
 * lowering need beyond rows and edges: every tag and record site, and the rule that placed each node.
 */
import { compareUtf8 } from "@karst/authoring-surface/authoring-results-v2";
import {
  APPLICATION_AREA_DIAGNOSTIC_REASONS_V1,
  applicationModuleStemV1,
  formatApplicationNodeIdV1,
  isApplicationAreaSlugV1,
  type ApplicationAreaDiagnosticV1,
  type ApplicationAreaInferenceV1,
  type ApplicationAreaNodeV1,
  type ApplicationEdgeV1,
  type ApplicationMembershipRuleV1,
  type ApplicationNodeIdV1,
  type ApplicationNodeKindV1,
  type ApplicationOperationRepairParamsV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { AreaBlockV1 } from "@karst/nf-transform";

/** An area record's fields. */
export interface ApplicationAreaRecordV1 {
  readonly slug: string;
  readonly name?: string;
  readonly description?: string;
  readonly parent?: string;
}

/** One `@area-record` tag, in a module-level JSDoc block. */
export interface ApplicationAreaRecordSiteV1 {
  readonly path: string;
  /** The slug, when the JSON reads as an object whose `slug` is a string. */
  readonly slug?: string;
  /** The fields, when the record is well formed: known fields only, and valid slugs. */
  readonly record?: ApplicationAreaRecordV1;
  /** Why its fields are not used; absent for the one record an area uses. */
  readonly problem?: "malformed-record" | "invalid-slug" | "duplicate-record";
}

/**
 * The `@area` lines of one declaration's attached JSDoc blocks, or of one module's detached blocks
 * (its default). Placement is `areaBlocksOfV1`'s: a detached block is the default wherever it
 * sits, including above `const a = 1, b = 2`, which NF reads as one statement per declarator, and
 * so is a block attached to a statement that declares no node, such as an import.
 */
export interface ApplicationAreaTagSiteV1 {
  readonly path: string;
  /** An attached site's declaration statement index in its module; absent for a module default. */
  readonly statement?: number;
  /** The nodes an attached tag applies to, sorted, instance members left out; empty for a module default. */
  readonly nodes: readonly ApplicationNodeIdV1[];
  /** The valid slugs its `@area` lines name, sorted. */
  readonly slugs: readonly string[];
  /** Some `@area` line has no slug, several, or one outside the slug grammar (`invalid-slug`). */
  readonly invalid?: true;
  /** The roots of the instance members it is attached to: membership ignores it (`member-tag`). */
  readonly roots?: readonly ApplicationNodeIdV1[];
}

/** One area as the read and writes need it. */
interface ApplicationAreaMaterialV1 {
  readonly row: ApplicationAreaNodeV1;
  /** The parent the projection uses: absent without one, and for an `unknown-parent` or the `parent-cycle` edge dropped. */
  readonly parent?: string;
  /** The one well-formed record naming the slug, whose fields the area uses. */
  readonly record?: ApplicationAreaRecordSiteV1;
  /** Every record naming the slug: the used one, duplicates, and malformed or invalid ones whose slug reads (an area edit refuses on any problem). */
  readonly records: readonly ApplicationAreaRecordSiteV1[];
  /** The attached tag sites naming the slug, instance members' included, in module path then source order. */
  readonly tags: readonly ApplicationAreaTagSiteV1[];
  /** The module defaults naming the slug. */
  readonly defaults: readonly ApplicationAreaTagSiteV1[];
  /** The well-formed records whose `parent` names the slug, duplicates included: a rename rewrites them. */
  readonly children: readonly ApplicationAreaRecordSiteV1[];
}

/** How a node got its area: the rule, and for an inference the nodes that decided it. */
export interface ApplicationMembershipV1 {
  readonly area: string;
  readonly rule: ApplicationMembershipRuleV1;
  readonly via?: readonly ApplicationNodeIdV1[];
}

export interface ApplicationAreaStateV1 {
  /** The KST_AREA_INCONSISTENT problems: those naming no node first, then by reason, nodes and paths. */
  readonly diagnostics: readonly ApplicationAreaDiagnosticV1[];
  /** Every area by slug. */
  readonly areas: Readonly<Record<string, ApplicationAreaMaterialV1>>;
  /** Each assigned node's membership; an unassigned node is absent. */
  readonly membership: Readonly<Record<string, ApplicationMembershipV1>>;
  /** Each declaration or collection node's attached tag site, invalid and conflicting ones included. */
  readonly tags: Readonly<Record<string, ApplicationAreaTagSiteV1>>;
  /** Each module's default site by module path, where it has `@area` lines that are detached or on a statement declaring no node. */
  readonly defaults: Readonly<Record<string, ApplicationAreaTagSiteV1>>;
  /** Every `@area-record`, by path then source order. */
  readonly records: readonly ApplicationAreaRecordSiteV1[];
  /** Each assembly's record module by assembly id: its area is that module's default. */
  readonly assemblies: Readonly<Record<string, string>>;
  /** Each declaration and collection node's declaration statement, instance members left out: where its attached tag goes. */
  readonly declarations: Readonly<
    Record<string, { readonly path: string; readonly statement: number }>
  >;
}

export interface ApplicationAreasInputV1 {
  /** Each module's area blocks (`areaBlocksOfV1`). */
  readonly modules: readonly { readonly path: string; readonly blocks: readonly AreaBlockV1[] }[];
  /** The node ids a module statement declares, before instance members fold. */
  readonly idsAt: (path: string, index: number) => readonly ApplicationNodeIdV1[];
  /** Instance members by their own id: the root that decides for them. */
  readonly rootOf: ReadonlyMap<ApplicationNodeIdV1, ApplicationNodeIdV1>;
  /** Every node but areas. */
  readonly kindOf: ReadonlyMap<ApplicationNodeIdV1, ApplicationNodeKindV1>;
  /** Each declaration and collection node's own declaration statement. */
  readonly declarationOf: ReadonlyMap<
    ApplicationNodeIdV1,
    { readonly path: string; readonly index: number; readonly exported: boolean }
  >;
  /** Each assembly node, its record's module and its part roots. */
  readonly assemblies: readonly {
    readonly id: ApplicationNodeIdV1;
    readonly path: string;
    readonly parts: readonly ApplicationNodeIdV1[];
  }[];
  /** The folded edges. */
  readonly edges: readonly ApplicationEdgeV1[];
}

export interface ApplicationAreasV1 {
  readonly state: ApplicationAreaStateV1;
  /** The area nodes, by id. */
  readonly rows: readonly ApplicationAreaNodeV1[];
  /** The input edges, `note`d where they reach a non-provided member, then each area's `contains` edge to its children. */
  readonly edges: readonly ApplicationEdgeV1[];
  /** A non-area node's `area`, `areaInferred` and `areaCandidates` fields. */
  readonly fieldsOf: (id: ApplicationNodeIdV1) => {
    readonly area?: string;
    readonly areaInferred?: ApplicationAreaInferenceV1;
    readonly areaCandidates?: readonly string[];
  };
}

const RECORD_FIELDS: ReadonlySet<string> = new Set(["slug", "name", "description", "parent"]);
const INFERENCE_RULES: ReadonlySet<string> = new Set([
  "co-location",
  "data-affinity",
  "use-closure",
  "renders",
]);
const sorted = <T extends string>(values: Iterable<T>): T[] =>
  [...new Set(values)].sort(compareUtf8);
/** `map`'s list at `key`, created empty. */
function listAt<K, V>(map: Map<K, V[]>, key: K): V[] {
  let list = map.get(key);
  if (list === undefined) map.set(key, (list = []));
  return list;
}

/** One entry per `@area` line of a block: its slug when it names exactly one valid slug. */
const blockAreas = (block: AreaBlockV1): (string | undefined)[] =>
  block.lines.tags.map((tag) =>
    tag.slugs.length === 1 && isApplicationAreaSlugV1(tag.slugs[0]) ? tag.slugs[0] : undefined,
  );

function readRecord(path: string, json: string): ApplicationAreaRecordSiteV1 {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { path, problem: "malformed-record" };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return { path, problem: "malformed-record" };
  const row = value as Record<string, unknown>;
  const slug = typeof row.slug === "string" ? { slug: row.slug } : {};
  const text = (field: string) =>
    row[field] === undefined ||
    (typeof row[field] === "string" && (row[field] as string).trim() !== "");
  if (
    !Object.keys(row).every((field) => RECORD_FIELDS.has(field)) ||
    typeof row.slug !== "string" ||
    !text("name") ||
    !text("description") ||
    (row.parent !== undefined && typeof row.parent !== "string")
  ) {
    return { path, ...slug, problem: "malformed-record" };
  }
  if (
    !isApplicationAreaSlugV1(row.slug) ||
    (row.parent !== undefined && !isApplicationAreaSlugV1(row.parent))
  )
    return { path, ...slug, problem: "invalid-slug" };
  const record: ApplicationAreaRecordV1 = {
    slug: row.slug,
    ...(row.name === undefined ? {} : { name: row.name as string }),
    ...(row.description === undefined ? {} : { description: row.description as string }),
    ...(row.parent === undefined ? {} : { parent: row.parent as string }),
  };
  return { path, slug: row.slug, record };
}

/** Two slugs a typo apart: edit distance 1, or one is the other with a trailing `s`. */
function nearDuplicate(left: string, right: string): boolean {
  if (left === right) return false;
  if (`${left}s` === right || `${right}s` === left) return true;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if (long.length - short.length > 1) return false;
  let start = 0;
  while (start < short.length && short[start] === long[start]) start += 1;
  return short.length === long.length
    ? short.slice(start + 1) === long.slice(start + 1)
    : short.slice(start) === long.slice(start + 1);
}

/** `customer-orders` reads as "Customer orders". */
const nameOfSlug = (slug: string) => {
  const words = slug
    .split("-")
    .filter((word) => word !== "")
    .join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function deriveApplicationAreasV1(input: ApplicationAreasInputV1): ApplicationAreasV1 {
  const { modules, idsAt, rootOf, kindOf, declarationOf } = input;
  const diagnostics: ApplicationAreaDiagnosticV1[] = [];
  const diagnose = (
    reason: ApplicationAreaDiagnosticV1["reason"],
    nodes: readonly ApplicationNodeIdV1[],
    paths: readonly string[],
    repair: ApplicationAreaDiagnosticV1["repair"],
  ) =>
    diagnostics.push({
      code: "KST_AREA_INCONSISTENT",
      reason,
      nodes: sorted(nodes),
      ...(paths.length === 0 ? {} : { paths: sorted(paths) }),
      repair,
    });
  const operation = (
    params: ApplicationOperationRepairParamsV1,
  ): ApplicationAreaDiagnosticV1["repair"] => ({ id: "apply-application-operation", params });
  const byHand = (path: string): ApplicationAreaDiagnosticV1["repair"] => ({
    id: "edit-area-record-by-hand",
    params: { path },
  });
  const stemOf = (path: string) => applicationModuleStemV1(path)!;

  // --- Reader: module-level JSDoc blocks, attached to a declaration statement or the module default. --------------
  const attached = new Map<
    string,
    { path: string; statement: number; areas: (string | undefined)[]; internal: boolean }
  >();
  const detached = new Map<string, (string | undefined)[]>();
  const read: { start: number; site: ApplicationAreaRecordSiteV1 }[] = [];
  for (const { path, blocks } of modules) {
    for (const block of blocks) {
      for (const record of block.lines.records)
        read.push({ start: block.start, site: readRecord(path, record.json) });
      const areas = blockAreas(block);
      if ("default" in block.role) {
        if (areas.length > 0) listAt(detached, path).push(...areas);
        continue;
      }
      const statement = block.role.attached;
      const key = `${path}\0${statement}`;
      const site = attached.get(key) ?? { path, statement, areas: [], internal: false };
      site.areas.push(...areas);
      site.internal ||= block.internal;
      attached.set(key, site);
    }
  }

  // --- Tag sites: each node's own tag, members' tags ignored, and module defaults. -------------------------------
  const tags: Record<string, ApplicationAreaTagSiteV1> = {};
  const tagSites: ApplicationAreaTagSiteV1[] = [];
  const ownTag = new Map<ApplicationNodeIdV1, string>();
  const internal = new Set<ApplicationNodeIdV1>();
  const named = new Set<string>();
  const memberTags = new Map<
    string,
    { root: ApplicationNodeIdV1; path: string; slugs: Set<string> }
  >();
  const sites = [...attached.values()].sort(
    (left, right) => compareUtf8(left.path, right.path) || left.statement - right.statement,
  );
  for (const site of sites) {
    const ids = idsAt(site.path, site.statement);
    if (site.internal) for (const id of ids) internal.add(id);
    if (site.areas.length === 0) continue;
    const nodes = sorted(ids.filter((id) => !rootOf.has(id)));
    const roots = sorted(ids.flatMap((id) => rootOf.get(id) ?? []));
    const slugs = sorted(site.areas.filter((slug) => slug !== undefined));
    const invalid = site.areas.includes(undefined);
    const row: ApplicationAreaTagSiteV1 = {
      path: site.path,
      statement: site.statement,
      nodes,
      slugs,
      ...(invalid ? { invalid: true as const } : {}),
      ...(roots.length === 0 ? {} : { roots }),
    };
    tagSites.push(row);
    for (const id of nodes) tags[id] = row;
    for (const root of roots) {
      const entry = memberTags.get(`${root}\0${site.path}`) ?? {
        root,
        path: site.path,
        slugs: new Set<string>(),
      };
      for (const slug of slugs) entry.slugs.add(slug);
      memberTags.set(`${root}\0${site.path}`, entry);
    }
    if (nodes.length === 0) continue;
    if (invalid)
      diagnose("invalid-slug", nodes, [], operation({ operation: "member.tag", node: nodes[0]! }));
    if (slugs.length > 1)
      diagnose(
        "conflicting-tags",
        nodes,
        [],
        operation({ operation: "member.move", node: nodes[0]! }),
      );
    for (const slug of slugs) named.add(slug);
    if (slugs.length === 1) for (const id of nodes) ownTag.set(id, slugs[0]!);
  }
  // One problem per root and module, however many of its members there carry tags.
  for (const { root, path, slugs } of memberTags.values()) {
    diagnose(
      "member-tag",
      [root],
      [path],
      operation({
        operation: "member.tag",
        node: root,
        ...(slugs.size === 1 ? { area: [...slugs][0]! } : {}),
      }),
    );
  }
  const nodesOfModule = new Map<string, ApplicationNodeIdV1[]>();
  for (const [id, declaration] of declarationOf) {
    if (!rootOf.has(id)) listAt(nodesOfModule, declaration.path).push(id);
  }
  const defaults: Record<string, ApplicationAreaTagSiteV1> = {};
  const moduleDefault = new Map<string, string>();
  for (const [path, areas] of detached) {
    const slugs = sorted(areas.filter((slug) => slug !== undefined));
    const invalid = areas.includes(undefined);
    defaults[path] = { path, nodes: [], slugs, ...(invalid ? { invalid: true as const } : {}) };
    if (invalid)
      diagnose(
        "invalid-slug",
        [],
        [path],
        operation({ operation: "member.tag", module: stemOf(path) }),
      );
    if (slugs.length > 1)
      diagnose(
        "conflicting-module-default",
        nodesOfModule.get(path) ?? [],
        [path],
        operation({ operation: "member.move", module: stemOf(path) }),
      );
    for (const slug of slugs) named.add(slug);
    if (slugs.length === 1) moduleDefault.set(path, slugs[0]!);
  }

  // --- Records: one per slug is used; duplicates, malformed and invalid ones are not. -------------------
  const records = read
    .sort((left, right) => compareUtf8(left.site.path, right.site.path) || left.start - right.start)
    .map((row) => row.site);
  const recordsOf = new Map<string, ApplicationAreaRecordSiteV1[]>();
  for (const record of records)
    if (record.slug !== undefined) listAt(recordsOf, record.slug).push(record);
  const siteRecords: ApplicationAreaRecordSiteV1[] = [];
  const used = new Map<string, ApplicationAreaRecordSiteV1>();
  for (const record of records) {
    if (record.problem === "malformed-record")
      diagnose("malformed-record", [], [record.path], byHand(record.path));
    else if (record.problem === "invalid-slug")
      diagnose("invalid-slug", [], [record.path], byHand(record.path));
  }
  for (const [slug, list] of recordsOf) {
    const good = list.filter((record) => record.problem === undefined);
    if (good.length === 0) continue;
    named.add(slug);
    if (good.length === 1) used.set(slug, good[0]!);
    else
      diagnose(
        "duplicate-record",
        [],
        good.map((record) => record.path),
        byHand(good[0]!.path),
      );
  }
  for (const record of records) {
    siteRecords.push(
      record.problem === undefined && record.slug !== undefined && !used.has(record.slug)
        ? { ...record, problem: "duplicate-record" }
        : record,
    );
  }
  const slugs = sorted(named);
  const areaId = (slug: string) =>
    formatApplicationNodeIdV1({ form: "area", slug }) as `area:${string}`;

  // --- Parents: unknown parents make roots; each cycle drops the edge from its last slug. -------------------------
  const parentOf = new Map<string, string>();
  for (const [slug, record] of used) {
    const parent = record.record!.parent;
    if (parent === undefined) continue;
    if (named.has(parent)) parentOf.set(slug, parent);
    else
      diagnose(
        "unknown-parent",
        [areaId(slug)],
        [],
        operation({ operation: "area.update", area: slug }),
      );
  }
  const done = new Set<string>();
  for (const slug of slugs) {
    const path: string[] = [];
    let at: string | undefined = slug;
    while (at !== undefined && !done.has(at) && !path.includes(at)) {
      path.push(at);
      at = parentOf.get(at);
    }
    if (at !== undefined && path.includes(at)) {
      const cycle = path.slice(path.indexOf(at)).sort(compareUtf8);
      const last = cycle.at(-1)!;
      parentOf.delete(last);
      diagnose(
        "parent-cycle",
        cycle.map(areaId),
        [],
        operation({ operation: "area.update", area: last, parent: null }),
      );
    }
    for (const visited of path) done.add(visited);
  }
  const ancestors = (slug: string): string[] => {
    const chain: string[] = [];
    for (let at = parentOf.get(slug); at !== undefined; at = parentOf.get(at)) chain.push(at);
    return chain;
  };
  /** One area chain counts as one area: the innermost, when every slug lies on its ancestor chain. */
  const innermost = (seen: readonly string[]): string | undefined => {
    const distinct = sorted(seen);
    for (const candidate of distinct) {
      const chain = new Set(ancestors(candidate));
      if (distinct.every((slug) => slug === candidate || chain.has(slug))) return candidate;
    }
    return undefined;
  };

  // --- Membership. --------------------------------------------------------------------
  const membership = new Map<ApplicationNodeIdV1, ApplicationMembershipV1>();
  const assemblyArea = new Map<ApplicationNodeIdV1, string>();
  for (const assembly of input.assemblies) {
    const slug = moduleDefault.get(assembly.path);
    if (slug === undefined) continue;
    membership.set(assembly.id, { area: slug, rule: "module-default" });
    for (const part of assembly.parts) assemblyArea.set(part, slug);
  }
  // Rules 1–3 for declarations and collections: own tag, then the assembly's area, then the module default.
  for (const [id, declaration] of declarationOf) {
    if (rootOf.has(id)) continue;
    const tag = ownTag.get(id);
    const fromAssembly = assemblyArea.get(id);
    const fromModule = moduleDefault.get(declaration.path);
    if (tag !== undefined) membership.set(id, { area: tag, rule: "tag" });
    else if (fromAssembly !== undefined)
      membership.set(id, { area: fromAssembly, rule: "assembly" });
    else if (fromModule !== undefined)
      membership.set(id, { area: fromModule, rule: "module-default" });
  }
  const isInferable = (id: ApplicationNodeIdV1) =>
    id.startsWith("decl:") && declarationOf.has(id) && !rootOf.has(id);
  const inferable = [...declarationOf.keys()].filter(isInferable).sort(compareUtf8);
  const outgoing = new Map<ApplicationNodeIdV1, ApplicationEdgeV1[]>();
  const incoming = new Map<ApplicationNodeIdV1, ApplicationNodeIdV1[]>();
  for (const edge of input.edges) {
    listAt(outgoing, edge.from).push(edge);
    if (
      (edge.kind === "renders" || edge.kind === "invokes" || edge.kind === "uses") &&
      edge.from.startsWith("decl:")
    )
      listAt(incoming, edge.to).push(edge.from);
  }
  const candidates = new Map<ApplicationNodeIdV1, Set<string>>();
  const consider = (
    id: ApplicationNodeIdV1,
    seen: readonly string[],
    rule: ApplicationMembershipRuleV1,
    via: readonly ApplicationNodeIdV1[],
  ): boolean => {
    if (seen.length === 0) return false;
    const area = innermost(seen);
    if (area === undefined) {
      candidates.set(id, new Set([...(candidates.get(id) ?? []), ...seen]));
      return false;
    }
    membership.set(id, { area, rule, via: sorted(via) });
    return true;
  };
  // Rule 4, co-location: the module's declarations with an attached tag; module defaults were rule 3.
  for (const id of inferable) {
    if (membership.has(id)) continue;
    const neighbours = (nodesOfModule.get(declarationOf.get(id)!.path) ?? []).filter((other) =>
      ownTag.has(other),
    );
    consider(
      id,
      neighbours.map((other) => ownTag.get(other)!),
      "co-location",
      neighbours,
    );
  }
  // Rule 5, data affinity: collections with an area that the node reads or writes, itself or through one `invokes` hop.
  const collectionsOf = (id: ApplicationNodeIdV1) =>
    (outgoing.get(id) ?? [])
      .filter(
        (edge) => (edge.kind === "reads" || edge.kind === "writes") && membership.has(edge.to),
      )
      .map((edge) => edge.to);
  for (const id of inferable) {
    if (membership.has(id)) continue;
    const via = new Set(collectionsOf(id));
    for (const edge of outgoing.get(id) ?? []) {
      if (edge.kind !== "invokes") continue;
      const reached = collectionsOf(edge.to);
      if (reached.length > 0) via.add(edge.to);
      for (const collection of reached) via.add(collection);
    }
    consider(
      id,
      [...via]
        .filter((node) => node.startsWith("collection:"))
        .map((node) => membership.get(node)!.area),
      "data-affinity",
      [...via],
    );
  }
  // Rule 6, use closure, to a fixpoint: every declaration source of an incoming use has an area, all on one chain.
  const pending = [...inferable];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (membership.has(id)) continue;
    const sources = sorted(incoming.get(id) ?? []);
    if (sources.length === 0 || sources.some((source) => !membership.has(source))) continue;
    if (
      !consider(
        id,
        sources.map((source) => membership.get(source)!.area),
        "use-closure",
        sources,
      )
    )
      continue;
    for (const edge of outgoing.get(id) ?? [])
      if (isInferable(edge.to) && !membership.has(edge.to)) pending.push(edge.to);
  }
  // Rule 6's candidates read the final areas: assigned sources that share no chain.
  for (const id of inferable) {
    if (membership.has(id)) continue;
    const seen = (incoming.get(id) ?? []).flatMap((source) => membership.get(source)?.area ?? []);
    if (seen.length > 0 && innermost(seen) === undefined)
      candidates.set(id, new Set([...(candidates.get(id) ?? []), ...seen]));
  }
  // Routes take the area of what they render.
  for (const [id, kind] of kindOf) {
    if (kind !== "route") continue;
    const rendered = (outgoing.get(id) ?? [])
      .filter((edge) => edge.kind === "renders")
      .map((edge) => edge.to);
    const assigned = rendered.filter((node) => membership.has(node));
    if (assigned.length > 0 && assigned.length === rendered.length)
      consider(
        id,
        assigned.map((node) => membership.get(node)!.area),
        "renders",
        assigned,
      );
  }
  for (const id of membership.keys()) candidates.delete(id);

  // --- Area nodes, `contains` edges, and the provides note. ------------------------------------------------------
  const counts = new Map<string, number>();
  for (const { area } of membership.values())
    for (const slug of [area, ...ancestors(area)]) counts.set(slug, (counts.get(slug) ?? 0) + 1);
  const areas: Record<string, ApplicationAreaMaterialV1> = {};
  const rows: ApplicationAreaNodeV1[] = [];
  for (const slug of slugs) {
    const record = used.get(slug);
    const fields = record?.record;
    const row: ApplicationAreaNodeV1 = {
      id: areaId(slug),
      kind: "area",
      name: fields?.name ?? nameOfSlug(slug),
      ...(fields?.description === undefined ? {} : { description: fields.description }),
      memberCount: counts.get(slug) ?? 0,
    };
    rows.push(row);
    const parent = parentOf.get(slug);
    areas[slug] = {
      row,
      ...(parent === undefined ? {} : { parent }),
      ...(record === undefined ? {} : { record }),
      records: siteRecords.filter((site) => site.slug === slug),
      tags: tagSites.filter((site) => site.slugs.includes(slug)),
      defaults: Object.values(defaults)
        .filter((site) => site.slugs.includes(slug))
        .sort((left, right) => compareUtf8(left.path, right.path)),
      children: siteRecords.filter((site) => site.record?.parent === slug),
    };
  }
  const provided = (id: ApplicationNodeIdV1) =>
    !internal.has(id) && declarationOf.get(id)?.exported === true;
  const edges: ApplicationEdgeV1[] = input.edges.map((edge) => {
    if (edge.kind !== "uses" && edge.kind !== "invokes" && edge.kind !== "renders") return edge;
    const from = membership.get(edge.from)?.area;
    const to = membership.get(edge.to)?.area;
    // Another area is one off the source's chain, neither an ancestor nor a descendant: a nested area's members are its ancestors' too.
    return from === undefined ||
      to === undefined ||
      innermost([from, to]) !== undefined ||
      provided(edge.to)
      ? edge
      : { ...edge, note: "non-provided" as const };
  });
  for (const [slug, parent] of parentOf)
    edges.push({ kind: "contains", from: areaId(parent), to: areaId(slug) });

  // Near duplicates, once every area is known. The repair keeps the slug with a record, then the one with more members; else the agent chooses.
  const weight = (slug: string): [number, number] => [
    (recordsOf.get(slug) ?? []).some((record) => record.problem === undefined) ? 1 : 0,
    counts.get(slug) ?? 0,
  ];
  for (const [index, left] of slugs.entries()) {
    for (const right of slugs.slice(index + 1)) {
      if (!nearDuplicate(left, right)) continue;
      const [[lr, lc], [rr, rc]] = [weight(left), weight(right)];
      const kept =
        lr !== rr ? (lr > rr ? left : right) : lc !== rc ? (lc > rc ? left : right) : undefined;
      diagnose(
        "near-duplicate-slug",
        [areaId(left), areaId(right)],
        [],
        operation({ operation: "member.move", ...(kept === undefined ? {} : { area: kept }) }),
      );
    }
  }
  const reasonOrder = new Map<string, number>(
    APPLICATION_AREA_DIAGNOSTIC_REASONS_V1.map((reason, index) => [reason, index]),
  );
  const listKey = (values: readonly string[] | undefined) => (values ?? []).join("\0");
  diagnostics.sort(
    (left, right) =>
      Number(left.nodes.length > 0) - Number(right.nodes.length > 0) ||
      reasonOrder.get(left.reason)! - reasonOrder.get(right.reason)! ||
      compareUtf8(listKey(left.nodes), listKey(right.nodes)) ||
      compareUtf8(listKey(left.paths), listKey(right.paths)),
  );

  const membershipRecord: Record<string, ApplicationMembershipV1> = {};
  for (const id of sorted(membership.keys())) membershipRecord[id] = membership.get(id)!;
  return {
    state: {
      diagnostics,
      areas,
      membership: membershipRecord,
      tags,
      defaults,
      records: siteRecords,
      assemblies: Object.fromEntries(
        [...input.assemblies]
          .sort((left, right) => compareUtf8(left.id, right.id))
          .map((assembly) => [assembly.id, assembly.path]),
      ),
      declarations: Object.fromEntries(
        [...declarationOf]
          .filter(([id]) => !rootOf.has(id))
          .sort(([left], [right]) => compareUtf8(left, right))
          .map(([id, { path, index }]) => [id, { path, statement: index }]),
      ),
    },
    rows,
    edges,
    fieldsOf: (id) => {
      const member = membership.get(id);
      if (member !== undefined) {
        return {
          area: member.area,
          ...(INFERENCE_RULES.has(member.rule)
            ? {
                areaInferred: {
                  rule: member.rule as ApplicationAreaInferenceV1["rule"],
                  via: member.via!,
                },
              }
            : {}),
        };
      }
      const seen = candidates.get(id);
      return seen === undefined ? {} : { areaCandidates: sorted(seen) };
    },
  };
}
