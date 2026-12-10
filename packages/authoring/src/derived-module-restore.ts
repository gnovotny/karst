/** Producer result restore; NF and authored source are supplied by accepted history. */
import { childAt, childCount, forEachChild, type NormNode } from "@karst/nf-core";
import type { DerivedModule, LiftedNode } from "./module.js";

type Occurrence = readonly number[];
type Pairs<K, V> = readonly (readonly [K, V])[];
type MapValue<T> = T extends ReadonlyMap<unknown, infer V> ? V : never;
type NodeMapKey =
  | "fnNodes"
  | "serverTierFnNodes"
  | "clientHandlerNodes"
  | "entityNodes"
  | "serverFunctionNodes"
  | "queryNodes"
  | "classNodes";

export interface DerivedModuleSnapshotV1 {
  readonly nodes: Readonly<Record<NodeMapKey, Pairs<string, Occurrence>>>;
  readonly fnSpans: Pairs<string, MapValue<DerivedModule["fnSpans"]>>;
  readonly componentSpans: Pairs<string, MapValue<DerivedModule["componentSpans"]>>;
  readonly fnAuthoredNamesByRuntimeIdentity?: Pairs<string, string>;
  readonly bindings: DerivedModule["bindings"];
  readonly queryBodyNodes: Pairs<
    string,
    Omit<MapValue<DerivedModule["queryBodyNodes"]>, "nf"> & { readonly occurrenceRef: Occurrence }
  >;
  readonly componentNodes: Pairs<
    string,
    { readonly occurrenceRef: Occurrence; readonly exported: boolean }
  >;
  readonly liftedNodes: Pairs<
    string,
    Omit<LiftedNode, "nf"> & { readonly occurrenceRef: Occurrence }
  >;
  readonly liftedByContentId: Pairs<Occurrence, string>;
  readonly retainedCompiledExpressions?: readonly Occurrence[];
  /** Project-policy results, kept separate from the server-operation producer. */
  readonly admittedClosures: Pairs<string, MapValue<DerivedModule["admittedClosures"]>>;
}

const NODE_MAPS = [
  "fnNodes",
  "serverTierFnNodes",
  "clientHandlerNodes",
  "entityNodes",
  "serverFunctionNodes",
  "queryNodes",
  "classNodes",
] as const;

export function derivedModuleSnapshotV1(module: DerivedModule): DerivedModuleSnapshotV1 {
  const occurrences = new WeakMap<NormNode, Occurrence>();
  // Structural walk: a derived map may reference any occurrence, so every child is indexed.
  const visit = (node: NormNode, path: Occurrence): void => {
    // Content equality is deliberately irrelevant: occurrence objects are the keys.
    if (!occurrences.has(node)) occurrences.set(node, path);
    forEachChild(node, (child, at) => visit(child, [...path, at]));
  };
  visit(module.nf, []);
  const ref = (node: NormNode): Occurrence => {
    const path = occurrences.get(node);
    if (path === undefined)
      throw new TypeError("derived module references an NF outside its accepted module");
    return path;
  };
  return {
    nodes: Object.fromEntries(
      NODE_MAPS.map((key) => [
        key,
        [...module[key]].map(([name, node]) => [name, ref(node)] as const),
      ]),
    ) as unknown as DerivedModuleSnapshotV1["nodes"],
    fnSpans: [...module.fnSpans],
    componentSpans: [...module.componentSpans],
    ...(module.fnAuthoredNamesByRuntimeIdentity === undefined
      ? {}
      : { fnAuthoredNamesByRuntimeIdentity: [...module.fnAuthoredNamesByRuntimeIdentity] }),
    bindings: module.bindings,
    queryBodyNodes: [...module.queryBodyNodes].map(([key, { nf, ...row }]) => [
      key,
      { ...row, occurrenceRef: ref(nf) },
    ]),
    componentNodes: [...module.componentNodes].map(([key, row]) => [
      key,
      { exported: row.exported, occurrenceRef: ref(row.nf) },
    ]),
    liftedNodes: [...module.liftedNodes].map(([key, { nf, ...row }]) => [
      key,
      { ...row, occurrenceRef: ref(nf) },
    ]),
    liftedByContentId: [...module.liftedByContentId].map(([node, key]) => [ref(node), key]),
    ...(module.retainedCompiledExpressions === undefined
      ? {}
      : { retainedCompiledExpressions: [...module.retainedCompiledExpressions].map(ref) }),
    admittedClosures: [...module.admittedClosures],
  };
}

export function restoreDerivedModuleV1(
  source: string,
  nf: NormNode,
  saved: DerivedModuleSnapshotV1,
): DerivedModule {
  const node = (path: Occurrence): NormNode => {
    let current = nf;
    for (const at of path) {
      if (!Number.isSafeInteger(at) || at < 0 || at >= childCount(current)) {
        throw new TypeError("derived module names a missing accepted NF occurrence");
      }
      current = childAt(current, at);
    }
    return current;
  };
  const nodes = Object.fromEntries(
    NODE_MAPS.map((key) => [
      key,
      new Map(saved.nodes[key].map(([name, path]) => [name, node(path)])),
    ]),
  ) as unknown as Pick<DerivedModule, NodeMapKey>;
  return {
    source,
    nf,
    ...nodes,
    fnSpans: new Map(saved.fnSpans),
    componentSpans: new Map(saved.componentSpans),
    ...(saved.fnAuthoredNamesByRuntimeIdentity === undefined
      ? {}
      : { fnAuthoredNamesByRuntimeIdentity: new Map(saved.fnAuthoredNamesByRuntimeIdentity) }),
    bindings: saved.bindings,
    queryBodyNodes: new Map(
      saved.queryBodyNodes.map(([key, { occurrenceRef, ...row }]) => [
        key,
        { ...row, nf: node(occurrenceRef) },
      ]),
    ),
    componentNodes: new Map(
      saved.componentNodes.map(([key, row]) => [
        key,
        { exported: row.exported, nf: node(row.occurrenceRef) },
      ]),
    ),
    liftedNodes: new Map(
      saved.liftedNodes.map(([key, { occurrenceRef, ...row }]) => [
        key,
        { ...row, nf: node(occurrenceRef) },
      ]),
    ),
    liftedByContentId: new Map(saved.liftedByContentId.map(([path, key]) => [node(path), key])),
    ...(saved.retainedCompiledExpressions === undefined
      ? {}
      : { retainedCompiledExpressions: new Set(saved.retainedCompiledExpressions.map(node)) }),
    admittedClosures: new Map(saved.admittedClosures),
  };
}
