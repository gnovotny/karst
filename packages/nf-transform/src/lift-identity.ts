/**
 * Browser-safe lifted identity over already-admitted canonical NF.
 *
 * The service-facing wrappers in `hash.ts` additionally enforce print→reparse
 * congruence. Browser projection runs only after project-wire admission has
 * authenticated the canonical NF, so it uses this leaf directly and never
 * pulls the TypeScript parser into the published shell.
 */
import { canonicalIdDigest, encodeCanonicalDigest } from "@karst/crypto";
import {
  assignContentIds,
  bindingNames,
  isTypeEdgeChild,
  lexicalBindingsForChild,
  mapChildren,
  mapTypeNames,
  type NormNode,
} from "@karst/nf-core";
import {
  Arrow,
  Ident,
  Param,
  ParamList,
  PatternDefault,
  PatternParam,
  PatternProp,
  PropRead,
} from "@karst/nf-core/nodes";
import {
  classifyLiftRoot,
  handlerLiftRootRefusal,
  type LiftRootClassificationOptions,
} from "./lift-root";
import type { ProtoNode } from "./proto";
import { proto } from "./proto";

async function assignIds(root: ProtoNode): Promise<NormNode> {
  return assignContentIds(root);
}

/** Canonical, unauthorable template-binder spelling. */
const canonicalBinder = (depth: number, index: number): string => `0:tpl-binder:${depth}:${index}`;

const MAX_BINDER_DEPTH = 0xffff_ffff;

const binderDepthOf = (canonical: string): number | undefined => {
  const m = /^0:tpl-binder:(\d+):\d+$/.exec(canonical);
  if (!m) return undefined;
  const raw = m[1]!;
  if (!/^(0|[1-9]\d*)$/.test(raw)) {
    throw new Error(`binder depth is not a canonical non-negative integer: ${JSON.stringify(raw)}`);
  }
  const d = Number(raw);
  if (!Number.isSafeInteger(d) || d < 0 || d > MAX_BINDER_DEPTH) {
    throw new Error(
      `binder depth out of range (need safe integer 0..${MAX_BINDER_DEPTH}): ${JSON.stringify(raw)}`,
    );
  }
  return d;
};

async function recomputeCanonicalSubtree(node: NormNode, label: string): Promise<NormNode> {
  const recomputed = await assignIds(stripToProto(node));
  if (recomputed.id !== node.id) {
    throw new Error(
      `${label} expects a CANONICAL NF Arrow — the claimed content id does not survive recompute (forged id or pre-canonicalization subtree)`,
    );
  }
  return recomputed;
}

function handlerCanonicalStartDepth(env: ReadonlyMap<string, string>): number {
  let max = -1;
  for (const v of env.values()) {
    const d = binderDepthOf(v);
    if (d !== undefined && d > max) max = d;
  }
  return max + 1;
}

/**
 * A template arrow with canonical binder spellings. A scope walker: value reads take the canonical
 * names of their binders, and so do the value names its types use (`typeof row`, `[KEY]`) through
 * the type walker at each type edge (`rewriteTypeEdge`).
 */
function canonicalizeTemplateArrow(
  arrow: NormNode | ProtoNode,
  env: ReadonlyMap<string, string>,
  depth: number,
): ProtoNode {
  const paramList: NormNode | ProtoNode | undefined = Arrow.is(arrow)
    ? Arrow.params(arrow)
    : undefined;
  if (paramList === undefined || !ParamList.is(paramList)) {
    throw new Error("template identity requires an Arrow with a parameter list");
  }
  const scope = new Map(env);
  const params = ParamList.params(paramList);

  let binderIndex = 0;
  const parameterRenames = params.map((param) => {
    const names = parameterNames(param);
    const renamed = new Map<string, string>();
    for (const name of names) {
      const canonical = canonicalBinder(depth, binderIndex++);
      scope.set(name, canonical);
      renamed.set(name, canonical);
    }
    return renamed;
  });

  // Every child of `node`: a type-edge child goes to `rewriteTypeEdge`, every other one to
  // `rewrite`, each seeing `visible` minus the names `node` opens for it.
  const rewriteChildren = (
    node: NormNode | ProtoNode,
    visible: ReadonlyMap<string, string>,
  ): ProtoNode[] =>
    mapChildren(node, (child: NormNode | ProtoNode, index) => {
      const opened = lexicalBindingsForChild(node, index);
      let childVisible = visible;
      if (opened.size !== 0) {
        const narrowed = new Map(visible);
        for (const name of opened) narrowed.delete(name);
        childVisible = narrowed;
      }
      return isTypeEdgeChild(node, index)
        ? rewriteTypeEdge(node, index, childVisible)
        : rewrite(child, childVisible);
    });

  // Value-side rename: binder reads (`Ident`, a `PropRead` root) take their canonical names.
  const rewrite = (
    node: NormNode | ProtoNode,
    visible: ReadonlyMap<string, string> = scope,
  ): ProtoNode => {
    if (Arrow.is(node)) return canonicalizeTemplateArrow(node, visible, depth + 1);
    const children = rewriteChildren(node, visible);
    if (Ident.is(node)) {
      const bound = visible.get(Ident.name(node));
      if (bound !== undefined) return proto(node.kind, [bound], children);
    } else if (PropRead.is(node)) {
      const bound = visible.get(PropRead.root(node));
      if (bound !== undefined) return proto(node.kind, [bound, ...PropRead.path(node)], children);
    }
    return protoCopy(node, children);
  };

  // The type-edge child `index` of `parent`, copied, with each free value name its types use
  // (`typeof` and computed member roots) renamed to its canonical binder. Type references, and
  // names a binder inside the type binds (a signature parameter), keep their spelling.
  const rewriteTypeEdge = (
    parent: NormNode | ProtoNode,
    index: number,
    visible: ReadonlyMap<string, string>,
  ): ProtoNode =>
    mapTypeNames<NormNode | ProtoNode>(
      parent,
      index,
      (use) =>
        use.namespace === "value" && use.boundBy === undefined ? visible.get(use.name) : undefined,
      (node, children, renamed) =>
        renamed === undefined
          ? protoCopy(node, children as readonly ProtoNode[])
          : proto(node.kind, renamed, children as readonly ProtoNode[]),
    ) as ProtoNode;

  const canonicalParams = params.map((param, index) => {
    const renamed = parameterRenames[index]!;
    if (Param.is(param)) {
      // Layout-preserving copy: the name atom renamed, every field rewritten in place.
      return proto(
        param.kind,
        [renamed.get(Param.name(param))!, ...(Param.optional(param) ? ["optional"] : [])],
        rewriteChildren(param, scope),
      );
    }
    // Binder Idents take their canonical names; a PatternProp default is an
    // expression read in the parameter scope, like the body.
    const rewriteBindingTarget = (node: NormNode | ProtoNode): ProtoNode => {
      if (Ident.is(node)) {
        const targetName = Ident.name(node);
        return proto(node.kind, [renamed.get(targetName) ?? targetName], []);
      }
      const targetSlot = PatternDefault.is(node)
        ? PatternDefault.slots.target
        : PatternProp.is(node)
          ? PatternProp.slots.target
          : undefined;
      if (targetSlot !== undefined) {
        return protoCopy(
          node,
          mapChildren(node, (child: NormNode | ProtoNode, childIndex) =>
            childIndex === targetSlot ? rewriteBindingTarget(child) : rewrite(child),
          ),
        );
      }
      if (
        node.kind === "ArrayPattern" ||
        node.kind === "ObjectPattern" ||
        node.kind === "RestElement" ||
        node.kind === "Missing"
      ) {
        return protoCopy(
          node,
          mapChildren(node, (child: NormNode | ProtoNode) => rewriteBindingTarget(child)),
        );
      }
      return rewrite(node);
    };
    return protoCopy(
      param,
      mapChildren(param, (child: NormNode | ProtoNode, childIndex) =>
        childIndex === PatternParam.slots.pattern
          ? rewriteBindingTarget(child)
          : isTypeEdgeChild(param, childIndex)
            ? rewriteTypeEdge(param, childIndex, scope)
            : rewrite(child),
      ),
    );
  });

  const canonicalParamList = protoCopy(paramList, canonicalParams);
  return protoCopy(
    arrow,
    mapChildren(arrow, (child: NormNode | ProtoNode, index) =>
      index === Arrow.slots.params
        ? canonicalParamList
        : // Parameters do not bind over the type parameter list (TypeScript's scope).
          index === Arrow.slots.typeParams
          ? rewriteTypeEdge(arrow, index, env)
          : isTypeEdgeChild(arrow, index)
            ? rewriteTypeEdge(arrow, index, scope)
            : rewrite(child),
    ),
  );
}

/** Binding names a parameter introduces: its name, or every name its pattern binds. */
function parameterNames(param: NormNode | ProtoNode): readonly string[] {
  if (Param.is(param)) return [Param.name(param)];
  if (PatternParam.is(param)) return bindingNames(PatternParam.pattern(param));
  throw new Error(`template identity: expected a parameter, got ${param.kind}`);
}

/**
 * Structural copy of one node of any kind as a pre-hash proto: kind and atoms verbatim, the
 * given children, no id or flags. The one whole-node atom reader here (a `WALKERS` entry).
 */
function protoCopy(n: NormNode | ProtoNode, children: readonly ProtoNode[]): ProtoNode {
  return proto(n.kind, [...n.atoms], children);
}

/** Structural walker: a whole subtree copied as a pre-hash proto (ids and flags dropped). */
function stripToProto(n: NormNode | ProtoNode): ProtoNode {
  return protoCopy(
    n,
    mapChildren(n, (child: NormNode | ProtoNode) => stripToProto(child)),
  );
}

function wrapExprAsZeroParamArrow(expr: NormNode | ProtoNode): ProtoNode {
  return proto(
    "Arrow",
    [],
    [proto("ParamList"), proto("Missing"), stripToProto(expr), proto("Missing")],
  );
}

export function templateBinderEnv(
  paramList: NormNode | ProtoNode | undefined,
  startDepth: number,
  base?: ReadonlyMap<string, string>,
): Map<string, string> {
  const env = new Map(base ?? []);
  const params =
    paramList === undefined || !ParamList.is(paramList) ? [] : ParamList.params(paramList);
  let binderIndex = 0;
  params.forEach((param) => {
    for (const name of parameterNames(param)) {
      env.set(name, canonicalBinder(startDepth, binderIndex++));
    }
  });
  return env;
}

export function extendTemplateBinderEnv(
  env: ReadonlyMap<string, string>,
  paramList: NormNode | ProtoNode | undefined,
): Map<string, string> {
  return templateBinderEnv(paramList, handlerCanonicalStartDepth(env), env);
}

type ReparseVerifier = (node: NormNode) => Promise<void>;

export async function mintHandlerLiftName(
  arrow: NormNode,
  scope: ReadonlyMap<string, string>,
  verifyReparse?: ReparseVerifier,
): Promise<string> {
  const shapeRefusal = handlerLiftRootRefusal(arrow);
  if (shapeRefusal !== null) {
    throw new Error(`handlerLiftName ${shapeRefusal}`);
  }
  if (typeof (arrow as { id?: unknown }).id !== "string") {
    throw new Error(
      "handlerLiftName expects a canonical NF Arrow (content id present) — never a pre-normalization proto node",
    );
  }
  const recomputed = await recomputeCanonicalSubtree(arrow, "handlerLiftName");
  await verifyReparse?.(recomputed);
  const startDepth = handlerCanonicalStartDepth(scope);
  const alpha = canonicalizeTemplateArrow(recomputed, new Map(scope), startDepth);
  const domainWrapped = {
    kind: "HandlerLift",
    atoms: [] as readonly string[],
    children: [alpha],
  } as unknown as ProtoNode;
  const hashed = await assignIds(domainWrapped);
  return `__h_${encodeCanonicalDigest(canonicalIdDigest("b3:", hashed.id))}`;
}

export async function mintMemoLiftName(
  expr: NormNode,
  scope: ReadonlyMap<string, string>,
  verifyReparse?: ReparseVerifier,
  classification: LiftRootClassificationOptions = {},
): Promise<string> {
  if (typeof (expr as { id?: unknown }).id !== "string") {
    throw new Error(
      "memoLiftName expects a canonical NF expression (content id present) — never a pre-normalization proto node",
    );
  }
  const shape = classifyLiftRoot(expr, classification);
  if (shape.kind !== "lift-root") throw new Error(`memoLiftName ${shape.reason}`);
  const recomputed = await recomputeCanonicalSubtree(expr, "memoLiftName");
  await verifyReparse?.(recomputed);
  const asArrow = wrapExprAsZeroParamArrow(recomputed);
  const startDepth = handlerCanonicalStartDepth(scope);
  const alpha = canonicalizeTemplateArrow(asArrow, new Map(scope), startDepth);
  const domainWrapped = {
    kind: "MemoLift",
    atoms: [] as readonly string[],
    children: [alpha],
  } as unknown as ProtoNode;
  const hashed = await assignIds(domainWrapped);
  return `__m_${encodeCanonicalDigest(canonicalIdDigest("b3:", hashed.id))}`;
}

/**
 * Callers use these only with authenticated canonical NF.
 * The project service uses `hash.ts`'s stricter wrappers with a reparse verifier.
 */
export const handlerLiftNameForAdmittedNf = (
  arrow: NormNode,
  scope: ReadonlyMap<string, string> = new Map(),
): Promise<string> => mintHandlerLiftName(arrow, scope);

export const memoLiftNameForAdmittedNf = (
  expr: NormNode,
  scope: ReadonlyMap<string, string> = new Map(),
  classification: LiftRootClassificationOptions = {},
): Promise<string> => mintMemoLiftName(expr, scope, undefined, classification);
