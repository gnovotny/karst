/** Private positive/negative resolution index. Never a second resolver or schema. */
import { hashCanonicalId, canonicalBytewiseCompare } from "@karst/crypto";
import { isDeepStrictEqual } from "node:util";
import {
  classifyProjectSpecifier,
  resolveCssSpecifier,
  resolveProjectSpecifier,
  type ProjectSpecifierResolution,
} from "@karst/nf-core";
import {
  fileRouteGeneratedModuleTargetIdV1,
  isFileRouteGeneratedModuleSpecifierV1,
} from "@karst/nf-transform";

type ResolutionWorkOperation =
  | "resolutionLookups"
  | "candidateDomainReads"
  | "candidateDomainWrites"
  | "candidateDomainsReused"
  | "reverseEdgesRead"
  | "reverseEdgesWritten"
  | "resolutionEdgesReused"
  | "resolutionTreeNodesRead"
  | "resolutionTreeNodesWritten"
  | "resolutionQueriesRead"
  | "resolutionQueriesWritten"
  | "resolutionQueriesReused"
  | "resolutionSummaryReads"
  | "resolutionQueryRosterReads"
  | "resolutionQueryRosterWrites"
  | "resolutionQueryRosterReused"
  | "resolutionEdgeRosterReads"
  | "resolutionEdgeRosterWrites"
  | "resolutionEdgeRosterReused"
  | "resolutionTargetHashes"
  | "resolutionFactHashes"
  | "resolutionParseUnits"
  | "resolutionNormalizeUnits"
  | "resolutionFallbacks"
  /** Import manifests a warm successor re-derived to find importers whose re-export routing changed. */
  | "importManifestsDerived"
  /** Unchanged modules a warm successor classified in check mode. */
  | "dataReclassificationChecks";

export type ResolutionWork = { readonly [K in ResolutionWorkOperation]: number };
export type ResolutionWorkObserver = (operation: ResolutionWorkOperation) => void;

export interface ResolutionQueryV1 {
  readonly sourcePath: string;
  readonly specifier: string;
  readonly imported: string | null;
  readonly local: string | null;
  /**
   * `generated-module`: a module Karst generates for the configuration (`virtual:file-routes`
   * and `filesystem-routing/flags` under file pages). It is no installed
   * package and has a constant target id, so structural edits never change its importers' rows.
   */
  readonly domain:
    | "project-module"
    | "stylesheet"
    | "installed-module"
    | "reserved-capability"
    | "generated-module";
  readonly status: "resolved" | "missing" | "escape";
  readonly candidates: readonly string[];
  readonly candidateDomain: readonly string[];
  readonly targetPath: string | null;
  readonly targetId: string | null;
}

export interface ResolutionEdgeV1 {
  readonly from: string;
  readonly to: string;
  readonly kind: "module" | "stylesheet";
}

interface BoundResolutionIndexV1 {
  readonly revision: 1;
  readonly snapshotId: string;
  readonly derivationContextId: string;
  readonly importResolution: string;
  readonly queries: readonly ResolutionQueryV1[];
  readonly edges: readonly ResolutionEdgeV1[];
}

export interface ResolutionTargetContractV1 {
  readonly path: string;
  readonly kind: "module" | "stylesheet";
  readonly exports: readonly string[];
  readonly publicSummaries: readonly {
    readonly name: string;
    readonly kind: string;
    readonly publicSummaryId: string;
  }[];
  /**
   * The module's `Module` atoms: its `"use server"` directive and `/// <reference path|lib>` rows,
   * so a directive or reference change reaches its dependents. Empty for a stylesheet.
   */
  readonly moduleAtoms: readonly string[];
}

type QueryKey = string;
type EdgeKey = string;
type Node<T> =
  | Readonly<{ kind: "leaf"; id: string; key: string; route: string; value: T }>
  | Readonly<{ kind: "branch"; id: string; children: readonly (Node<T> | undefined)[] }>;
type ValueTree<T> = Node<T> | undefined;
type IndexTree = ValueTree<readonly QueryKey[]>;
type OwnerRow = readonly [EdgeKey, readonly QueryKey[]];
type EdgeBucket = Readonly<{
  readonly edges: readonly ResolutionEdgeV1[];
  readonly owners: readonly OwnerRow[];
}>;

export interface ResolutionIndexStateV1 {
  readonly bound: BoundResolutionIndexV1;
  readonly bySource: ValueTree<readonly ResolutionQueryV1[]>;
  readonly byKey: ValueTree<ResolutionQueryV1>;
  readonly incoming: ValueTree<EdgeBucket>;
  readonly outgoing: ValueTree<EdgeBucket>;
  readonly candidateTree: IndexTree;
}

/** Fixed producer tree format; leaf values reference the one query/edge roster. */
type ResolutionTreeSnapshotV1<T> =
  | Readonly<{ kind: "leaf"; id: string; key: string; route: string; value: T }>
  | Readonly<{
      kind: "branch";
      id: string;
      children: readonly (ResolutionTreeSnapshotV1<T> | null)[];
    }>;

export interface ResolutionIndexSnapshotV1 {
  readonly bound: BoundResolutionIndexV1;
  readonly bySource: ResolutionTreeSnapshotV1<readonly number[]> | null;
  readonly byKey: ResolutionTreeSnapshotV1<number> | null;
  readonly incoming: ResolutionTreeSnapshotV1<{
    readonly edges: readonly number[];
    readonly owners: readonly OwnerRow[];
  }> | null;
  readonly outgoing: ResolutionTreeSnapshotV1<{
    readonly edges: readonly number[];
    readonly owners: readonly OwnerRow[];
  }> | null;
  readonly candidateTree: ResolutionTreeSnapshotV1<readonly QueryKey[]> | null;
}

const SNAPSHOT_RESOLUTION_NODES = new WeakMap<object, ResolutionTreeSnapshotV1<unknown>>();
function snapshotResolutionTreeV1<T, S>(
  tree: ValueTree<T>,
  value: (row: T) => S,
): ResolutionTreeSnapshotV1<S> | null {
  if (tree === undefined) return null;
  const prior = SNAPSHOT_RESOLUTION_NODES.get(tree) as ResolutionTreeSnapshotV1<S> | undefined;
  let result: ResolutionTreeSnapshotV1<S>;
  if (tree.kind === "leaf") {
    const next = value(tree.value);
    // Roster insertion can change a retained leaf's indexes: its NF identity alone is insufficient.
    if (prior?.kind === "leaf" && isDeepStrictEqual(next, prior.value)) return prior;
    result = { ...tree, value: next };
  } else {
    // A branch whose children all equal its prior's returns the prior without allocating; the
    // children array starts at the first child that differs.
    const kept = prior?.kind === "branch" ? prior.children : undefined;
    let children: (ResolutionTreeSnapshotV1<S> | null)[] | undefined =
      kept === undefined || kept.length !== tree.children.length ? [] : undefined;
    for (let at = 0; at < tree.children.length; at += 1) {
      const child = snapshotResolutionTreeV1(tree.children[at], value);
      if (children === undefined) {
        if (child === kept![at]) continue;
        children = kept!.slice(0, at);
      }
      children.push(child);
    }
    if (children === undefined) return prior!;
    result = { kind: "branch", id: tree.id, children };
  }
  SNAPSHOT_RESOLUTION_NODES.set(tree, result);
  return result;
}

function restoreResolutionTreeV1<T, S>(
  tree: ResolutionTreeSnapshotV1<S> | null,
  value: (row: S) => T,
): ValueTree<T> {
  return tree === null
    ? undefined
    : tree.kind === "leaf"
      ? Object.freeze({ ...tree, value: value(tree.value) })
      : Object.freeze({
          kind: "branch",
          id: tree.id,
          children: Object.freeze(
            tree.children.map((child) => restoreResolutionTreeV1(child, value)),
          ),
        });
}

export function resolutionIndexSnapshotV1(
  index: ResolutionIndexStateV1,
): ResolutionIndexSnapshotV1 {
  const queries = [...index.bound.queries];
  const edges = [...index.bound.edges];
  const queryAt = new Map(queries.map((row, at) => [row, at]));
  const edgeAt = new Map(edges.map((row, at) => [row, at]));
  const at = <T>(rows: ReadonlyMap<T, number>, row: T): number => {
    const found = rows.get(row);
    if (found === undefined)
      throw new TypeError("resolution index leaf is outside its bound roster");
    return found;
  };
  const bucket = (row: EdgeBucket) => ({
    edges: row.edges.map((edge) => at(edgeAt, edge)),
    owners: row.owners,
  });
  return {
    bound: { ...index.bound, queries, edges },
    bySource: snapshotResolutionTreeV1(index.bySource, (rows) =>
      rows.map((row) => at(queryAt, row)),
    ),
    byKey: snapshotResolutionTreeV1(index.byKey, (row) => at(queryAt, row)),
    incoming: snapshotResolutionTreeV1(index.incoming, bucket),
    outgoing: snapshotResolutionTreeV1(index.outgoing, bucket),
    candidateTree: snapshotResolutionTreeV1(index.candidateTree, (row) => row),
  };
}

/** Trusted hash-verified producer state; construction preserves row identity without hashing. */
export function restoreResolutionIndexV1(saved: ResolutionIndexSnapshotV1): ResolutionIndexStateV1 {
  const queries = saved.bound.queries;
  const edges = saved.bound.edges;
  const at = <T>(rows: readonly T[], index: number): T => {
    const row = rows[index];
    if (!Number.isSafeInteger(index) || index < 0 || row === undefined)
      throw new TypeError("resolution roster reference is missing");
    return row;
  };
  const bucket = (
    row: NonNullable<ResolutionIndexSnapshotV1["incoming"]> extends ResolutionTreeSnapshotV1<
      infer V
    >
      ? V
      : never,
  ): EdgeBucket =>
    Object.freeze({
      edges: Object.freeze(row.edges.map((index) => at(edges, index))),
      owners: row.owners,
    });
  return Object.freeze({
    bound: saved.bound,
    bySource: restoreResolutionTreeV1(saved.bySource, (rows) =>
      Object.freeze(rows.map((index) => at(queries, index))),
    ),
    byKey: restoreResolutionTreeV1(saved.byKey, (index) => at(queries, index)),
    incoming: restoreResolutionTreeV1(saved.incoming, bucket),
    outgoing: restoreResolutionTreeV1(saved.outgoing, bucket),
    candidateTree: restoreResolutionTreeV1(saved.candidateTree, (rows) => rows),
  });
}

const UTF8 = new TextEncoder();
const hash = (value: unknown) => hashCanonicalId("b3:", UTF8.encode(JSON.stringify(value)));

export function emptyResolutionWork(): ResolutionWork {
  return {
    resolutionLookups: 0,
    candidateDomainReads: 0,
    candidateDomainWrites: 0,
    candidateDomainsReused: 0,
    reverseEdgesRead: 0,
    reverseEdgesWritten: 0,
    resolutionEdgesReused: 0,
    resolutionTreeNodesRead: 0,
    resolutionTreeNodesWritten: 0,
    resolutionQueriesRead: 0,
    resolutionQueriesWritten: 0,
    resolutionQueriesReused: 0,
    resolutionSummaryReads: 0,
    resolutionQueryRosterReads: 0,
    resolutionQueryRosterWrites: 0,
    resolutionQueryRosterReused: 0,
    resolutionEdgeRosterReads: 0,
    resolutionEdgeRosterWrites: 0,
    resolutionEdgeRosterReused: 0,
    resolutionTargetHashes: 0,
    resolutionFactHashes: 0,
    resolutionParseUnits: 0,
    resolutionNormalizeUnits: 0,
    resolutionFallbacks: 0,
    importManifestsDerived: 0,
    dataReclassificationChecks: 0,
  };
}

export function sumResolutionWork(left: ResolutionWork, right: ResolutionWork): ResolutionWork {
  return Object.fromEntries(
    Object.keys(emptyResolutionWork()).map((name) => {
      const key = name as keyof ResolutionWork;
      return [key, left[key] + right[key]];
    }),
  ) as unknown as ResolutionWork;
}

export function resolutionQueryKey(row: {
  readonly sourcePath: string;
  readonly specifier: string;
  readonly imported: string | null;
  readonly local: string | null;
}): QueryKey {
  return `${row.sourcePath}\0${row.specifier}\0${row.imported ?? ""}\0${row.local ?? ""}`;
}

function resolutionEdgeKey(edge: ResolutionEdgeV1): EdgeKey {
  return `${edge.from}\0${edge.to}\0${edge.kind}`;
}

export function sameResolutionQuery(left: ResolutionQueryV1, right: ResolutionQueryV1): boolean {
  return (
    resolutionQueryKey(left) === resolutionQueryKey(right) &&
    left.domain === right.domain &&
    left.status === right.status &&
    left.targetPath === right.targetPath &&
    left.targetId === right.targetId &&
    left.candidates.length === right.candidates.length &&
    left.candidates.every((value, index) => value === right.candidates[index]) &&
    left.candidateDomain.length === right.candidateDomain.length &&
    left.candidateDomain.every((value, index) => value === right.candidateDomain[index])
  );
}

export function resolutionTargetIdentityV1(
  contract: ResolutionTargetContractV1,
  observe: ResolutionWorkObserver = () => {},
): `b3:${string}` {
  const identity =
    contract.kind === "stylesheet"
      ? hash(["private-resolution-target-stylesheet-v1", contract.path])
      : hash([
          "private-resolution-target-public-contract-v1",
          contract.path,
          [...contract.exports].sort(canonicalBytewiseCompare),
          [...contract.publicSummaries]
            .map((row) =>
              Object.freeze({
                name: row.name,
                kind: row.kind,
                publicSummaryId: row.publicSummaryId,
              }),
            )
            .sort((left, right) => canonicalBytewiseCompare(left.name, right.name)),
          [...contract.moduleAtoms],
        ]);
  observe("resolutionTargetHashes");
  return identity as `b3:${string}`;
}

/** Recent paths' routes; a route is a function of its path. */
const ROUTES = new Map<string, string>();

function routeFor(path: string, observe: ResolutionWorkObserver): string {
  observe("resolutionTreeNodesRead");
  let route = ROUTES.get(path);
  if (route === undefined) {
    route = hash(["private-resolution-candidate-path-v1", path]).slice(3);
    ROUTES.set(path, route);
    if (ROUTES.size > 16_384) ROUTES.delete(ROUTES.keys().next().value!);
  }
  return route;
}

function leaf<T>(
  value: T,
  key: string,
  route: string,
  domain: string,
  observe: ResolutionWorkObserver,
): Node<T> {
  observe("resolutionTreeNodesWritten");
  return Object.freeze({
    kind: "leaf",
    id: hash([domain, value]),
    key,
    route,
    value,
  });
}

function child<T>(
  node: ValueTree<T>,
  slot: number,
  depth: number,
  observe: ResolutionWorkObserver,
): ValueTree<T> {
  if (node === undefined) return undefined;
  observe("resolutionTreeNodesRead");
  return node.kind === "branch"
    ? node.children[slot]
    : Number.parseInt(node.route[depth]!, 16) === slot
      ? node
      : undefined;
}

function branch<T>(
  children: readonly ValueTree<T>[],
  domain: string,
  observe: ResolutionWorkObserver,
): ValueTree<T> {
  let only: ValueTree<T>;
  let count = 0;
  for (const node of children) {
    observe("resolutionTreeNodesRead");
    if (node !== undefined) {
      count += 1;
      only = node;
    }
  }
  if (count === 0) return undefined;
  if (count === 1 && only!.kind === "leaf") return only;
  observe("resolutionTreeNodesWritten");
  return Object.freeze({
    kind: "branch",
    id: hash([
      domain,
      children.map((node) => {
        observe("resolutionTreeNodesRead");
        return node?.id ?? null;
      }),
    ]),
    children: Object.freeze(children),
  });
}

function updateTree<T>(
  root: ValueTree<T>,
  path: string,
  value: T | undefined,
  domain: string,
  observe: ResolutionWorkObserver,
): ValueTree<T> {
  const route = routeFor(path, observe);
  const visit = (node: ValueTree<T>, depth: number): ValueTree<T> => {
    if (node !== undefined) observe("resolutionTreeNodesRead");
    if (node === undefined) {
      return value === undefined ? undefined : leaf(value, path, route, domain, observe);
    }
    if (node.kind === "leaf") {
      if (node.route === route || depth === route.length) {
        return value === undefined ? undefined : leaf(value, path, route, domain, observe);
      }
    }
    const slot = Number.parseInt(route[depth]!, 16);
    const children = Array.from({ length: 16 }, (_, index) => child(node, index, depth, observe));
    const before = children[slot];
    children[slot] = visit(before, depth + 1);
    return children[slot] === before ? node : branch(children, domain, observe);
  };
  return visit(root, 0);
}

function lookupTree<T>(
  root: ValueTree<T>,
  path: string,
  observe: ResolutionWorkObserver,
): T | undefined {
  const route = routeFor(path, observe);
  let node = root;
  let depth = 0;
  while (node !== undefined) {
    observe("resolutionTreeNodesRead");
    if (node.kind === "leaf") {
      return node.route === route ? node.value : undefined;
    }
    node = child(node, Number.parseInt(route[depth++]!, 16), depth - 1, observe);
  }
  return undefined;
}

function updateCandidateTree(
  root: IndexTree,
  path: string,
  keys: readonly QueryKey[] | undefined,
  observe: ResolutionWorkObserver,
): IndexTree {
  return updateTree(
    root,
    path,
    keys === undefined || keys.length === 0 ? undefined : Object.freeze([...keys]),
    "private-resolution-candidate-leaf-v1",
    observe,
  );
}

function lookupCandidateTree(
  root: IndexTree,
  path: string,
  observe: ResolutionWorkObserver,
): readonly QueryKey[] {
  const keys = lookupTree(root, path, observe);
  observe("candidateDomainReads");
  return keys ?? Object.freeze([]);
}

function emptyEdgeBucket(): EdgeBucket {
  return Object.freeze({ edges: Object.freeze([]), owners: Object.freeze([]) });
}

function ownerKeys(bucket: EdgeBucket, edgeKey: EdgeKey): readonly QueryKey[] {
  const row = bucket.owners.find((entry) => entry[0] === edgeKey);
  return row?.[1] ?? Object.freeze([]);
}

function withOwner(
  bucket: EdgeBucket,
  edgeKey: EdgeKey,
  queryKey: QueryKey,
  add: boolean,
): readonly OwnerRow[] {
  const current = ownerKeys(bucket, edgeKey);
  const nextKeys = add
    ? current.includes(queryKey)
      ? current
      : Object.freeze([...current, queryKey].sort(canonicalBytewiseCompare))
    : Object.freeze(current.filter((value) => value !== queryKey));
  const rows = bucket.owners.filter((entry) => entry[0] !== edgeKey);
  if (nextKeys.length > 0) rows.push(Object.freeze([edgeKey, nextKeys]));
  return Object.freeze(rows.sort((left, right) => canonicalBytewiseCompare(left[0], right[0])));
}

function lookupEdgeBucket(
  root: ValueTree<EdgeBucket>,
  path: string,
  observe: ResolutionWorkObserver,
): EdgeBucket {
  observe("reverseEdgesRead");
  return lookupTree(root, path, observe) ?? emptyEdgeBucket();
}

function writeEdgeBucket(
  root: ValueTree<EdgeBucket>,
  path: string,
  bucket: EdgeBucket,
  observe: ResolutionWorkObserver,
): ValueTree<EdgeBucket> {
  const empty = bucket.edges.length === 0 && bucket.owners.length === 0;
  if (!empty) observe("reverseEdgesWritten");
  return updateTree(
    root,
    path,
    empty ? undefined : bucket,
    "private-resolution-edge-bucket-v1",
    observe,
  );
}

function projectPathCandidateDomain(fromPath: string, specifier: string): readonly string[] {
  if (classifyProjectSpecifier(fromPath, specifier) !== "project") return Object.freeze([]);
  const empty = resolveProjectSpecifier(fromPath, specifier, new Set());
  if (empty.kind === "escape" || empty.kind === "not-project") return Object.freeze([]);
  if (empty.kind === "resolved") return Object.freeze([empty.path]);
  const parts = fromPath.split("/");
  parts.pop();
  for (const segment of specifier.split("/")) {
    if (segment === "." || segment.length === 0) continue;
    if (segment === "..") {
      if (parts.length === 0) return Object.freeze([]);
      parts.pop();
    } else parts.push(segment);
  }
  const joined = parts.join("/");
  if (joined.endsWith(".ts") || joined.endsWith(".tsx")) return Object.freeze([joined]);
  return Object.freeze([`${joined}.ts`, `${joined}.tsx`]);
}

function stylesheetCandidateDomain(fromPath: string, specifier: string): readonly string[] {
  const candidate = resolveCssSpecifier(fromPath, specifier);
  return candidate === null ? Object.freeze([]) : Object.freeze([candidate]);
}

/**
 * One resolver, addressed existence. The Set contains only the candidate domain,
 * never a reconstructed project roster.
 */
function resolveAgainstCandidateDomain(
  fromPath: string,
  specifier: string,
  exists: (path: string) => boolean,
  observe: ResolutionWorkObserver,
): ProjectSpecifierResolution {
  const domain = projectPathCandidateDomain(fromPath, specifier);
  observe("resolutionLookups");
  const known = new Set<string>();
  for (const path of domain) {
    observe("candidateDomainReads");
    if (exists(path)) known.add(path);
  }
  return resolveProjectSpecifier(fromPath, specifier, known);
}

export function edgesForResolutionQuery(query: ResolutionQueryV1): readonly ResolutionEdgeV1[] {
  if (query.status === "resolved" && query.targetPath !== null) {
    return Object.freeze([
      Object.freeze({
        from: query.sourcePath,
        to: query.targetPath,
        kind: query.domain === "stylesheet" ? ("stylesheet" as const) : ("module" as const),
      }),
    ]);
  }
  if (query.domain !== "project-module" || query.status === "resolved") return Object.freeze([]);
  return Object.freeze(
    query.candidates
      .filter((candidate) => candidate.endsWith(".ts") || candidate.endsWith(".tsx"))
      .map((candidate) =>
        Object.freeze({
          from: query.sourcePath,
          to: candidate,
          kind: "module" as const,
        }),
      ),
  );
}

export function constructResolutionQueryV1(
  input: {
    readonly sourcePath: string;
    readonly specifier: string;
    readonly imported: string | null;
    readonly local: string | null;
    readonly exists: (path: string) => boolean;
    readonly exportNames: (path: string) => readonly string[];
    readonly targetIdentity: (path: string) => string | null;
    /** The admission configuration selects file pages: the generated-module domain answers. */
    readonly generatedModules?: boolean;
  },
  observe: ResolutionWorkObserver,
): ResolutionQueryV1 {
  if (input.generatedModules === true && isFileRouteGeneratedModuleSpecifierV1(input.specifier)) {
    observe("resolutionLookups");
    return Object.freeze({
      sourcePath: input.sourcePath,
      specifier: input.specifier,
      imported: input.imported,
      local: input.local,
      domain: "generated-module" as const,
      status: "resolved" as const,
      candidates: Object.freeze([input.specifier]),
      candidateDomain: Object.freeze([]) as readonly string[],
      targetPath: null,
      targetId: fileRouteGeneratedModuleTargetIdV1(input.specifier),
    });
  }
  if (input.specifier.endsWith(".css")) {
    const candidateDomain = stylesheetCandidateDomain(input.sourcePath, input.specifier);
    const candidate = candidateDomain[0];
    observe("resolutionLookups");
    const resolved = candidate !== undefined && input.exists(candidate);
    const targetId = resolved && candidate !== undefined ? input.targetIdentity(candidate) : null;
    return Object.freeze({
      sourcePath: input.sourcePath,
      specifier: input.specifier,
      imported: input.imported,
      local: input.local,
      domain: "stylesheet",
      status: resolved ? "resolved" : "missing",
      candidates: candidateDomain,
      candidateDomain,
      targetPath: resolved ? candidate! : null,
      targetId: resolved ? (targetId ?? candidate!) : null,
    });
  }
  const classification = classifyProjectSpecifier(input.sourcePath, input.specifier);
  if (classification === "external") {
    observe("resolutionLookups");
    return Object.freeze({
      sourcePath: input.sourcePath,
      specifier: input.specifier,
      imported: input.imported,
      local: input.local,
      domain: input.specifier.startsWith("@karst/")
        ? ("reserved-capability" as const)
        : ("installed-module" as const),
      status: "resolved" as const,
      candidates: Object.freeze([input.specifier]),
      candidateDomain: Object.freeze([]) as readonly string[],
      targetPath: null,
      targetId: null,
    });
  }
  const resolved = resolveAgainstCandidateDomain(
    input.sourcePath,
    input.specifier,
    input.exists,
    observe,
  );
  const candidateDomain = projectPathCandidateDomain(input.sourcePath, input.specifier);
  const imported = input.imported;
  const exported =
    resolved.kind === "resolved" &&
    (imported === null || imported === "*" || input.exportNames(resolved.path).includes(imported));
  const targetPath = resolved.kind === "resolved" && exported ? resolved.path : null;
  const targetId = targetPath === null ? null : input.targetIdentity(targetPath);
  if (targetPath !== null && (targetId === undefined || targetId === null)) {
    throw new TypeError("resolved query has no exact public-contract target identity");
  }
  return Object.freeze({
    sourcePath: input.sourcePath,
    specifier: input.specifier,
    imported: input.imported,
    local: input.local,
    domain: "project-module",
    status:
      resolved.kind === "resolved"
        ? exported
          ? "resolved"
          : "missing"
        : resolved.kind === "not-project"
          ? "missing"
          : resolved.kind,
    candidates:
      resolved.kind === "resolved"
        ? Object.freeze([...input.exportNames(resolved.path)].sort(canonicalBytewiseCompare))
        : resolved.kind === "missing"
          ? candidateDomain
          : Object.freeze([]),
    candidateDomain,
    targetPath,
    targetId,
  });
}

function sameKeys(left: readonly QueryKey[], right: readonly QueryKey[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sortedUnique(keys: readonly QueryKey[]): readonly QueryKey[] {
  return Object.freeze([...new Set(keys)].sort(canonicalBytewiseCompare));
}

function rewriteSourceQueries(
  bySource: ValueTree<readonly ResolutionQueryV1[]>,
  sourcePath: string,
  key: QueryKey,
  after: ResolutionQueryV1 | null,
  observe: ResolutionWorkObserver,
): ValueTree<readonly ResolutionQueryV1[]> {
  const prior = lookupTree(bySource, sourcePath, observe) ?? Object.freeze([]);
  const next = spliceSorted(
    prior,
    key,
    after,
    resolutionQueryKey,
    () => observe("resolutionQueryRosterReads"),
    () => observe("resolutionQueryRosterWrites"),
    () => observe("resolutionQueryRosterReused"),
  );
  if (next === prior) return bySource;
  return updateTree(
    bySource,
    sourcePath,
    next.length === 0 ? undefined : next,
    "private-resolution-source-leaf-v1",
    observe,
  );
}

function spliceSorted<T>(
  before: readonly T[],
  key: string,
  after: T | null,
  keyOf: (row: T) => string,
  observeRead: () => void = () => {},
  observeWrite: () => void = () => {},
  observeReuse: () => void = () => {},
): readonly T[] {
  let low = 0;
  let high = before.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    observeRead();
    if (canonicalBytewiseCompare(keyOf(before[middle]!), key) < 0) low = middle + 1;
    else high = middle;
  }
  observeRead();
  const found = before[low] !== undefined && keyOf(before[low]!) === key;
  if (!found && after === null) {
    observeReuse();
    return before;
  }
  if (found && after !== null) {
    observeRead();
    if (before[low] === after) {
      observeReuse();
      return before;
    }
    observeWrite();
    return persistentSplice(before, low, 1, [after]);
  }
  if (found && after === null) {
    observeWrite();
    return persistentSplice(before, low, 1, []);
  }
  observeWrite();
  return persistentSplice(before, low, 0, [after!]);
}

interface RosterSegment<T> {
  readonly rows: readonly T[];
  readonly start: number;
  readonly length: number;
}

const PERSISTENT_ROSTERS = new WeakMap<
  object,
  {
    readonly segments: readonly RosterSegment<unknown>[];
    readonly ends: readonly number[];
  }
>();

function persistentSplice<T>(
  before: readonly T[],
  start: number,
  deleteCount: number,
  after: readonly T[],
): readonly T[] {
  const length = before.length - deleteCount + after.length;
  const retained = PERSISTENT_ROSTERS.get(before as object);
  const segments =
    (retained?.segments as readonly RosterSegment<T>[] | undefined) ??
    Object.freeze([Object.freeze({ rows: before, start: 0, length: before.length })]);
  const range = (from: number, to: number): RosterSegment<T>[] => {
    const selected: RosterSegment<T>[] = [];
    let offset = 0;
    for (const segment of segments) {
      const segmentEnd = offset + segment.length;
      const selectedStart = Math.max(from, offset);
      const selectedEnd = Math.min(to, segmentEnd);
      if (selectedStart < selectedEnd) {
        selected.push(
          Object.freeze({
            rows: segment.rows,
            start: segment.start + selectedStart - offset,
            length: selectedEnd - selectedStart,
          }),
        );
      }
      offset = segmentEnd;
      if (offset >= to) break;
    }
    return selected;
  };
  const nextSegments = [
    ...range(0, start),
    ...(after.length === 0 ? [] : [Object.freeze({ rows: after, start: 0, length: after.length })]),
    ...range(start + deleteCount, before.length),
  ];
  const compacted: RosterSegment<T>[] = [];
  for (const segment of nextSegments) {
    const prior = compacted.at(-1);
    if (
      prior !== undefined &&
      prior.rows === segment.rows &&
      prior.start + prior.length === segment.start
    ) {
      compacted[compacted.length - 1] = Object.freeze({
        rows: prior.rows,
        start: prior.start,
        length: prior.length + segment.length,
      });
    } else compacted.push(segment);
  }
  const ends: number[] = [];
  let end = 0;
  for (const segment of compacted) {
    end += segment.length;
    ends.push(end);
  }
  const target = new Array<T>(length);
  const numeric = (property: PropertyKey): number | null => {
    if (typeof property !== "string" || !/^(?:0|[1-9]\d*)$/u.test(property)) return null;
    const index = Number(property);
    return Number.isSafeInteger(index) && index < length ? index : null;
  };
  const at = (index: number): T | undefined => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (index < ends[middle]!) high = middle;
      else low = middle + 1;
    }
    const segment = compacted[low];
    if (segment === undefined) return undefined;
    const priorEnd = low === 0 ? 0 : ends[low - 1]!;
    return segment.rows[segment.start + index - priorEnd];
  };
  const proxy = new Proxy(target, {
    get(targetValue, property, receiver) {
      const index = numeric(property);
      return index === null ? Reflect.get(targetValue, property, receiver) : at(index);
    },
    has(targetValue, property) {
      return numeric(property) !== null || Reflect.has(targetValue, property);
    },
    ownKeys(targetValue) {
      return [
        ...Array.from({ length }, (_, index) => String(index)),
        ...Reflect.ownKeys(targetValue).filter((key) => key !== "length"),
        "length",
      ];
    },
    getOwnPropertyDescriptor(targetValue, property) {
      const index = numeric(property);
      return index === null
        ? Reflect.getOwnPropertyDescriptor(targetValue, property)
        : { configurable: true, enumerable: true, writable: false, value: at(index) };
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
    setPrototypeOf: () => false,
  });
  PERSISTENT_ROSTERS.set(
    proxy,
    Object.freeze({
      segments: Object.freeze(compacted),
      ends: Object.freeze(ends),
    }) as {
      readonly segments: readonly RosterSegment<unknown>[];
      readonly ends: readonly number[];
    },
  );
  return proxy;
}

function bucketFromOwners(
  owners: readonly OwnerRow[],
  prior: readonly ResolutionEdgeV1[],
): EdgeBucket {
  const owned = new Set(owners.map((row) => row[0]));
  const edges = prior
    .filter((edge) => owned.has(resolutionEdgeKey(edge)))
    .sort((left, right) =>
      canonicalBytewiseCompare(resolutionEdgeKey(left), resolutionEdgeKey(right)),
    );
  return Object.freeze({ edges: Object.freeze(edges), owners: Object.freeze(owners) });
}

function emptyResolutionIndexV1(input: {
  readonly snapshotId: string;
  readonly derivationContextId: string;
  readonly importResolution: string;
}): ResolutionIndexStateV1 {
  return Object.freeze({
    bound: Object.freeze({
      revision: 1 as const,
      snapshotId: input.snapshotId,
      derivationContextId: input.derivationContextId,
      importResolution: input.importResolution,
      queries: Object.freeze([]),
      edges: Object.freeze([]),
    }),
    bySource: undefined,
    byKey: undefined,
    incoming: undefined,
    outgoing: undefined,
    candidateTree: undefined,
  });
}

function mutationKey(mutation: {
  readonly key?: QueryKey;
  readonly after: ResolutionQueryV1 | null;
  readonly before?: ResolutionQueryV1 | null;
}): QueryKey {
  if (mutation.key !== undefined) return mutation.key;
  const row = mutation.after ?? mutation.before;
  if (row === null || row === undefined) {
    throw new TypeError("resolution query mutation is missing a key");
  }
  return resolutionQueryKey(row);
}

/**
 * Authenticated successor update. Touches only mutated queries, their candidate
 * domains, reverse-edge routes, and tree paths. Unrelated subtrees are shared.
 * Each predecessor must be the exact retained byKey row; stale, foreign,
 * cross-snapshot, and authority-substituted inputs fail closed.
 */
export function updateResolutionIndexV1(
  before: ResolutionIndexStateV1,
  mutations: readonly {
    readonly key?: QueryKey;
    readonly after: ResolutionQueryV1 | null;
    readonly before?: ResolutionQueryV1 | null;
  }[],
  observe: ResolutionWorkObserver,
): ResolutionIndexStateV1 {
  if (arguments.length !== 3) {
    throw new TypeError(
      "resolution index updates do not accept caller-supplied successor authority",
    );
  }
  if (mutations.length === 0) return before;
  const planned: {
    readonly key: QueryKey;
    readonly prior: ResolutionQueryV1 | undefined;
    readonly after: ResolutionQueryV1 | null;
  }[] = [];
  const seen = new Set<QueryKey>();
  for (const mutation of mutations) {
    const key = mutationKey(mutation);
    if (seen.has(key)) {
      throw new TypeError("resolution query mutation repeats a retained key");
    }
    seen.add(key);
    if (mutation.after !== null && key !== resolutionQueryKey(mutation.after)) {
      throw new TypeError("resolution query mutation key does not match the successor query");
    }
    if (
      mutation.before !== undefined &&
      mutation.before !== null &&
      key !== resolutionQueryKey(mutation.before)
    ) {
      throw new TypeError("resolution query mutation key does not match the predecessor query");
    }
    const retained = lookupTree(before.byKey, key, observe);
    if (retained !== undefined) observe("resolutionQueriesRead");
    if (mutation.before !== undefined) {
      const expected = mutation.before === null ? undefined : mutation.before;
      if (expected !== retained) {
        throw new TypeError(
          "resolution query mutation predecessor does not match the retained index",
        );
      }
    }
    planned.push(Object.freeze({ key, prior: retained, after: mutation.after }));
  }
  const initialBuild =
    before.byKey === undefined &&
    before.bound.queries.length === 0 &&
    planned.every((row) => row.prior === undefined && row.after !== null);
  let changed = false;
  let queries: readonly ResolutionQueryV1[] | ResolutionQueryV1[] = initialBuild
    ? []
    : before.bound.queries;
  let edges: readonly ResolutionEdgeV1[] | ResolutionEdgeV1[] = initialBuild
    ? []
    : before.bound.edges;
  let byKey = before.byKey;
  let bySource = before.bySource;
  let candidateTree = before.candidateTree;
  let incoming = before.incoming;
  let outgoing = before.outgoing;

  const writeCandidate = (path: string, keys: readonly QueryKey[] | undefined): void => {
    const prior = lookupCandidateTree(candidateTree, path, observe);
    const next = keys === undefined || keys.length === 0 ? undefined : sortedUnique(keys);
    if (next === undefined) {
      if (prior.length === 0) {
        observe("candidateDomainsReused");
        return;
      }
      observe("candidateDomainWrites");
      candidateTree = updateCandidateTree(candidateTree, path, undefined, observe);
      return;
    }
    if (sameKeys(prior, next)) {
      observe("candidateDomainsReused");
      return;
    }
    observe("candidateDomainWrites");
    candidateTree = updateCandidateTree(candidateTree, path, next, observe);
  };

  const adjustEdge = (edge: ResolutionEdgeV1, queryKey: QueryKey, add: boolean): void => {
    const key = resolutionEdgeKey(edge);
    const priorIncoming = lookupEdgeBucket(incoming, edge.to, observe);
    const priorOutgoing = lookupEdgeBucket(outgoing, edge.from, observe);
    const wasOwned = ownerKeys(priorIncoming, key).length > 0;
    const alreadyOwner = ownerKeys(priorIncoming, key).includes(queryKey);
    if (add && alreadyOwner) {
      observe("resolutionEdgesReused");
      return;
    }
    if (!add && !alreadyOwner) return;
    const nextIncomingOwners = withOwner(priorIncoming, key, queryKey, add);
    const nextOutgoingOwners = withOwner(priorOutgoing, key, queryKey, add);
    const incomingOwned = nextIncomingOwners.some((row) => row[0] === key);
    if (add && wasOwned) observe("resolutionEdgesReused");
    else if (add && incomingOwned && !wasOwned) {
      if (initialBuild) {
        observe("resolutionEdgeRosterWrites");
        (edges as ResolutionEdgeV1[]).push(edge);
      } else {
        edges = spliceSorted(
          edges,
          key,
          edge,
          resolutionEdgeKey,
          () => observe("resolutionEdgeRosterReads"),
          () => observe("resolutionEdgeRosterWrites"),
          () => observe("resolutionEdgeRosterReused"),
        );
      }
    } else if (!add && wasOwned && !incomingOwned) {
      edges = spliceSorted(
        edges,
        key,
        null,
        resolutionEdgeKey,
        () => observe("resolutionEdgeRosterReads"),
        () => observe("resolutionEdgeRosterWrites"),
        () => observe("resolutionEdgeRosterReused"),
      );
    }
    const incomingEdges = incomingOwned
      ? priorIncoming.edges.some((row) => resolutionEdgeKey(row) === key)
        ? priorIncoming.edges
        : Object.freeze(
            [...priorIncoming.edges, edge].sort((left, right) =>
              canonicalBytewiseCompare(resolutionEdgeKey(left), resolutionEdgeKey(right)),
            ),
          )
      : priorIncoming.edges.filter((row) => resolutionEdgeKey(row) !== key);
    const outgoingEdges = nextOutgoingOwners.some((row) => row[0] === key)
      ? priorOutgoing.edges.some((row) => resolutionEdgeKey(row) === key)
        ? priorOutgoing.edges
        : Object.freeze(
            [...priorOutgoing.edges, edge].sort((left, right) =>
              canonicalBytewiseCompare(resolutionEdgeKey(left), resolutionEdgeKey(right)),
            ),
          )
      : priorOutgoing.edges.filter((row) => resolutionEdgeKey(row) !== key);
    incoming = writeEdgeBucket(
      incoming,
      edge.to,
      bucketFromOwners(nextIncomingOwners, incomingEdges),
      observe,
    );
    outgoing = writeEdgeBucket(
      outgoing,
      edge.from,
      bucketFromOwners(nextOutgoingOwners, outgoingEdges),
      observe,
    );
  };

  for (const { key, prior, after } of planned) {
    if (after !== null && prior !== undefined && sameResolutionQuery(prior, after)) {
      observe("resolutionQueriesReused");
      continue;
    }
    if (after === null && prior === undefined) continue;
    changed = true;
    if (after !== null) {
      observe("resolutionQueriesWritten");
      byKey = updateTree(byKey, key, after, "private-resolution-query-leaf-v1", observe);
      if (initialBuild) {
        observe("resolutionQueryRosterWrites");
        (queries as ResolutionQueryV1[]).push(after);
      } else {
        queries = spliceSorted(
          queries,
          key,
          after,
          resolutionQueryKey,
          () => observe("resolutionQueryRosterReads"),
          () => observe("resolutionQueryRosterWrites"),
          () => observe("resolutionQueryRosterReused"),
        );
      }
      bySource = rewriteSourceQueries(bySource, after.sourcePath, key, after, observe);
    } else {
      byKey = updateTree(byKey, key, undefined, "private-resolution-query-leaf-v1", observe);
      queries = spliceSorted(
        queries,
        key,
        null,
        resolutionQueryKey,
        () => observe("resolutionQueryRosterReads"),
        () => observe("resolutionQueryRosterWrites"),
        () => observe("resolutionQueryRosterReused"),
      );
      if (prior !== undefined) {
        bySource = rewriteSourceQueries(bySource, prior.sourcePath, key, null, observe);
      }
    }
    const oldDomain = prior?.candidateDomain ?? Object.freeze([]);
    const newDomain = after?.candidateDomain ?? Object.freeze([]);
    const domainPaths = new Set([...oldDomain, ...newDomain]);
    for (const path of domainPaths) {
      const current = [...lookupCandidateTree(candidateTree, path, observe)];
      const had = current.includes(key);
      const wants = after !== null && after.candidateDomain.includes(path);
      if (had === wants) {
        observe("candidateDomainsReused");
        continue;
      }
      if (wants) current.push(key);
      else {
        const at = current.indexOf(key);
        if (at >= 0) current.splice(at, 1);
      }
      writeCandidate(path, current);
    }
    const oldEdges = prior === undefined ? Object.freeze([]) : edgesForResolutionQuery(prior);
    const newEdges = after === null ? Object.freeze([]) : edgesForResolutionQuery(after);
    const oldEdgeKeys = new Set(oldEdges.map(resolutionEdgeKey));
    const newEdgeKeys = new Set(newEdges.map(resolutionEdgeKey));
    for (const edge of oldEdges) {
      if (!newEdgeKeys.has(resolutionEdgeKey(edge))) adjustEdge(edge, key, false);
    }
    for (const edge of newEdges) {
      if (oldEdgeKeys.has(resolutionEdgeKey(edge))) observe("resolutionEdgesReused");
      else adjustEdge(edge, key, true);
    }
  }
  if (!changed) return before;
  if (initialBuild) {
    queries = Object.freeze(
      (queries as ResolutionQueryV1[]).sort((left, right) =>
        canonicalBytewiseCompare(resolutionQueryKey(left), resolutionQueryKey(right)),
      ),
    );
    edges = Object.freeze(
      (edges as ResolutionEdgeV1[]).sort((left, right) =>
        canonicalBytewiseCompare(resolutionEdgeKey(left), resolutionEdgeKey(right)),
      ),
    );
  }
  return Object.freeze({
    bound: Object.freeze({
      revision: 1 as const,
      snapshotId: before.bound.snapshotId,
      derivationContextId: before.bound.derivationContextId,
      importResolution: before.bound.importResolution,
      queries,
      edges,
    }),
    bySource,
    byKey,
    incoming,
    outgoing,
    candidateTree,
  });
}

export function bindResolutionIndexV1(
  input: {
    readonly snapshotId: string;
    readonly derivationContextId: string;
    readonly importResolution: string;
    readonly queries: readonly ResolutionQueryV1[];
    readonly edges?: readonly ResolutionEdgeV1[];
  },
  observe: ResolutionWorkObserver,
): ResolutionIndexStateV1 {
  return updateResolutionIndexV1(
    emptyResolutionIndexV1(input),
    input.queries.map((query) => Object.freeze({ after: query })),
    observe,
  );
}

export function resolutionIndexMatchesAuthority(
  index: ResolutionIndexStateV1,
  input: {
    readonly snapshotId: string;
    readonly derivationContextId: string;
    readonly importResolution: string;
  },
): boolean {
  return (
    index.bound.snapshotId === input.snapshotId &&
    index.bound.derivationContextId === input.derivationContextId &&
    index.bound.importResolution === input.importResolution
  );
}

export function queriesForSource(
  index: ResolutionIndexStateV1,
  sourcePath: string,
  observe: ResolutionWorkObserver,
): readonly ResolutionQueryV1[] {
  observe("resolutionLookups");
  const rows = lookupTree(index.bySource, sourcePath, observe);
  if (rows !== undefined) observe("resolutionQueriesRead");
  return rows ?? Object.freeze([]);
}

export function queriesForCandidate(
  index: ResolutionIndexStateV1,
  path: string,
  observe: ResolutionWorkObserver,
): readonly ResolutionQueryV1[] {
  const keys = lookupCandidateTree(index.candidateTree, path, observe);
  return Object.freeze(
    keys.flatMap((key) => {
      const query = lookupTree(index.byKey, key, observe);
      if (query !== undefined) observe("resolutionQueriesRead");
      return query === undefined ? [] : [query];
    }),
  );
}

export function incomingResolutionEdges(
  index: ResolutionIndexStateV1,
  path: string,
  observe: ResolutionWorkObserver,
): readonly ResolutionEdgeV1[] {
  return lookupEdgeBucket(index.incoming, path, observe).edges;
}

export function outgoingResolutionEdges(
  index: ResolutionIndexStateV1,
  path: string,
  observe: ResolutionWorkObserver,
): readonly ResolutionEdgeV1[] {
  return lookupEdgeBucket(index.outgoing, path, observe).edges;
}
