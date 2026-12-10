import { isReservedDerivedIdentityName } from "./node";
import {
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  FuncDecl,
} from "./generated/nodes.gen";
import { canonicalBytewiseCompare } from "@karst/crypto";
import { walkDeclarationReferenceGraph } from "./declaration-dependencies";
import {
  canonicalDeclKey,
  type DeclIndex,
  type DeclKey,
  type DeclNode,
  type SolidPrimitiveImportFacts,
} from "./decl-index";
import {
  isDeclTarget,
  isBodyDeclTarget,
  resolveBinding,
  type BindingResolution,
  type BindingLayer,
  type BodyDeclTarget,
  type CaptureKind,
  type CaptureRefusalReason,
  type CaptureSite,
  type CaptureTarget,
  type PropTarget,
  type TemplateTarget,
} from "./resolve-binding";

export interface PlannedCapture {
  readonly handle: `__pc_${number}`;
  readonly canonicalKey: string;
  readonly target: CaptureTarget;
  readonly classification: CaptureKind;
  /** Resolution layer needed to distinguish instance body declarations. */
  readonly layer: BindingLayer;
  /** Concrete runtime identity for declaration targets, including body locals. */
  readonly runtimeIdentity?: string;
}

export interface CaptureProjectionRecipe {
  readonly handle: `__pc_${number}`;
  readonly target: CaptureTarget;
  readonly kind: CaptureKind;
  readonly layer: BindingLayer;
  readonly runtimeIdentity?: string;
}

export interface CaptureRewriteRecipe {
  /** `lift` or the canonical DeclKey of the helper whose body is rewritten. */
  readonly scope: "lift" | { readonly helper: DeclKey };
  readonly from: string;
  readonly fromPath: readonly string[];
  readonly handle: `__pc_${number}`;
  readonly operation:
    | "rename"
    | "read-call"
    | "prop-read"
    | "invocation-command"
    | "invocation-state-read";
}

export interface CaptureRecipe {
  /** Function declarations whose bodies participate in the closure. */
  readonly helpers: readonly DeclKey[];
  /** Same order as `captures`; bind objects must be materialized in this order. */
  readonly projections: readonly CaptureProjectionRecipe[];
  /** Grouped by capture order, then canonical scope/name/path order. */
  readonly rewrites: readonly CaptureRewriteRecipe[];
}

export interface CapturePlanRefusal {
  readonly scope: "lift" | { readonly helper: DeclKey };
  readonly name: string;
  readonly reason: CaptureRefusalReason;
  readonly resolution: BindingResolution;
}

export interface CapturePlan {
  readonly captures: readonly PlannedCapture[];
  readonly recipe: CaptureRecipe;
  readonly refusals: readonly CapturePlanRefusal[];
}

const encoder = new TextEncoder();

function u32(value: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new Error(`capture canonical-key integer is outside u32: ${value}`);
  }
  return Uint8Array.of(
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  );
}

function field(value: string): Uint8Array {
  const bytes = encoder.encode(value);
  return concat([u32(bytes.length), bytes]);
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function isPropTarget(target: CaptureTarget): target is PropTarget {
  return "kind" in target && target.kind === "prop";
}

function componentDeclaresProp(declIndex: DeclIndex, component: DeclKey, name: string): boolean {
  const declaration = declIndex.decls.get(component)?.declaration;
  if (declaration === undefined || !ComponentDecl.is(declaration)) return false;
  const params = ComponentDecl.params(declaration);
  if (params === undefined) return false;
  if (ComponentPropsParam.is(params)) return true;
  if (ComponentParams.is(params)) {
    for (let index = 0; index < ComponentParams.bindingCount(params); index += 1) {
      if (ComponentParams.bindingProp(params, index) === name) return true;
    }
  }
  return false;
}

/** Resolve an admitted normalized PropRead whose property root is not a lexical name. */
export function resolveComponentPropReference(
  declIndex: DeclIndex,
  component: DeclKey | undefined,
  name: string,
): BindingResolution | undefined {
  if (component === undefined || !componentDeclaresProp(declIndex, component, name)) {
    return undefined;
  }
  return Object.freeze({
    status: "bound",
    layer: "component-params",
    origin: "param",
    target: Object.freeze({ kind: "prop", component, path: Object.freeze([name]) }),
    namespace: "legal",
    capture: Object.freeze({ status: "allowed", kind: "prop" }),
  });
}

/**
 * Canonical target encoding used for handle order.
 *
 * Bytes are: one ASCII tag (`B`, `D`, `P`, `T`), then each UTF-8 string as a
 * big-endian u32 byte length followed by its bytes; path counts and template
 * indexes are big-endian u32. The public key is lowercase hex, so ordinary
 * string comparison is identical to bytewise comparison. The encoding is
 * injective and independent of Map insertion, file order, DFS order, and
 * authored local aliases.
 */
export function captureTargetCanonicalKey(target: CaptureTarget): string {
  if (isBodyDeclTarget(target)) {
    return hex(
      concat([
        Uint8Array.of(0x42),
        field(target.component.modulePath),
        field(target.component.localName),
        field(target.localName),
      ]),
    );
  }
  if (!("kind" in target)) {
    const declaration = target as DeclKey;
    return hex(
      concat([Uint8Array.of(0x44), field(declaration.modulePath), field(declaration.localName)]),
    );
  }
  if (isPropTarget(target)) {
    return hex(
      concat([
        Uint8Array.of(0x50),
        field(target.component.modulePath),
        field(target.component.localName),
        u32(target.path.length),
        ...target.path.map(field),
      ]),
    );
  }
  if ((target as TemplateTarget).kind === "template") {
    const template = target as TemplateTarget;
    return hex(
      concat([
        Uint8Array.of(0x54),
        field(template.modulePath),
        field(template.site),
        u32(template.index),
        field(template.localName),
      ]),
    );
  }
  throw new Error("unknown capture target");
}

type RewriteSeed = {
  readonly scope: "lift" | { readonly helper: DeclKey };
  readonly from: string;
  readonly fromPath: readonly string[];
  readonly operation: CaptureRewriteRecipe["operation"];
};

type CaptureWork = {
  readonly target: CaptureTarget;
  readonly classification: CaptureKind;
  readonly layer: BindingLayer;
  readonly runtimeIdentity?: string;
  readonly rewrites: RewriteSeed[];
};

function scopeKey(scope: RewriteSeed["scope"]): string {
  return scope === "lift" ? "L" : `H${canonicalDeclKey(scope.helper)}`;
}

function rewriteSeedKey(seed: RewriteSeed): string {
  return `${scopeKey(seed.scope)}\u0000${seed.from}\u0000${seed.fromPath.join("\u0000")}`;
}

function refusalKey(refusal: CapturePlanRefusal): string {
  return `${scopeKey(refusal.scope)}\u0000${refusal.name}\u0000${refusal.reason}`;
}

/**
 * Optional plan inputs. `isCapabilityNamespace` admits validated catalog
 * component names (`Input`, `List`, …) as non-captured capability bindings
 *  so `Input.focus(r)` is not KST_INLINE_HANDLER_INVALID on the free `Input` root.
 * Shadowing still wins: a real lexical binding of the same name is resolved
 * first and never reaches this carve-out.
 */
export interface PlanCapturesOptions {
  readonly isCapabilityNamespace?: (name: string) => boolean;
  /**
   * Locals bound by a non-project import (vehicle specifier, server-tier
   * package, reserved capability). The declaration index skips those bindings
   * — they are not project declarations — so resolveBinding answers absent.
   * That is not unresolved: the name is bound, just not capturable as a store
   * read. Shadowing still wins: a real lexical binding is resolved first.
   */
  readonly isResolvedImportLocal?: (name: string) => boolean;
  /** Exact non-project import-local membership keyed by helper owner module. */
  readonly isResolvedImportLocalByModule?: ReadonlyMap<string, (name: string) => boolean>;
  /**
   * Exact installed `solid-js` primitive import facts. Named locals include
   * aliases and namespace locals preserve namespace-member provenance.
   */
  readonly solidPrimitiveImportFacts?: SolidPrimitiveImportFacts;
  /**
   * Exact primitive import facts keyed by owner module path so a captured
   * import classifies against the declaring file, not the lift site.
   */
  readonly solidPrimitiveImportFactsByModule?: ReadonlyMap<string, SolidPrimitiveImportFacts>;
  /**
   * Exact syntax-neutral bindings whose use is rewritten by a later admitted
   * projection. They are not lift captures; callers must identify them by
   * resolved declaration target, never spelling.
   */
  readonly isNativeRouterQueryTarget?: (target: DeclKey) => boolean;
  /** Exact native Router action roots retained as opaque authored values. */
  readonly isNativeRouterActionTarget?: (target: DeclKey) => boolean;
  /**
   * Exact component-body locals initialized by an authenticated Router
   * `useAction(actionRoot)` occurrence. These locals are callable values, but
   * remain distinct from arbitrary call-initialized `VarDecl`s.
   */
  readonly isNativeRouterActionInvokerTarget?: (target: BodyDeclTarget) => boolean;
}

/**
 * Build the complete, deterministic capture plan for one lift.
 *
 * Helper dependencies are always resolved in the helper declaration's owner
 * module. No NF node is rewritten here: the returned recipe is projection-only
 * data, keeping `__pc_` handles out of NF, hashes, project ids, checkpoints,
 * and the wire.
 */
export function planCaptures(
  body: DeclNode,
  site: CaptureSite,
  declIndex: DeclIndex,
  options?: PlanCapturesOptions,
): CapturePlan {
  const captures = new Map<string, CaptureWork>();
  const refusals = new Map<string, CapturePlanRefusal>();
  const isCapabilityNamespace = options?.isCapabilityNamespace;
  const isResolvedImportLocal = options?.isResolvedImportLocal;
  const isResolvedImportLocalByModule = options?.isResolvedImportLocalByModule;
  const solidPrimitiveImportFacts = options?.solidPrimitiveImportFacts;
  const solidPrimitiveImportFactsByModule = options?.solidPrimitiveImportFactsByModule;
  const isNativeRouterQueryTarget = options?.isNativeRouterQueryTarget;
  const isNativeRouterActionTarget = options?.isNativeRouterActionTarget;
  const isNativeRouterActionInvokerTarget = options?.isNativeRouterActionInvokerTarget;
  const invocationSite = site.handlerSite ?? (FuncDecl.is(body) ? FuncDecl.name(body) : undefined);
  const resolvedImportLocalForModule = (
    modulePath: string,
  ): ((name: string) => boolean) | undefined => {
    if (isResolvedImportLocalByModule !== undefined) {
      return isResolvedImportLocalByModule.get(modulePath);
    }
    return modulePath === site.modulePath
      ? (name) => isResolvedImportLocal?.(name) === true
      : undefined;
  };

  const recordRefusal = (
    scope: RewriteSeed["scope"],
    name: string,
    reason: CaptureRefusalReason,
    resolution: BindingResolution,
  ): void => {
    const refusal: CapturePlanRefusal = { scope, name, reason, resolution };
    refusals.set(refusalKey(refusal), refusal);
  };

  const addCapture = (
    target: CaptureTarget,
    classification: CaptureKind,
    layer: BindingLayer,
    runtimeIdentity: string | undefined,
    rewrite: RewriteSeed,
  ): CaptureWork => {
    const key =
      captureTargetCanonicalKey(target) +
      (classification === "server-invocation" && invocationSite !== undefined
        ? hex(field(invocationSite))
        : "");
    let work = captures.get(key);
    if (work === undefined) {
      work = { target, classification, layer, runtimeIdentity, rewrites: [] };
      captures.set(key, work);
    } else {
      if (work.classification !== classification) {
        throw new Error(`capture target ${key} received inconsistent classifications`);
      }
      if (work.layer !== layer || work.runtimeIdentity !== runtimeIdentity) {
        throw new Error(`capture target ${key} received inconsistent layer/runtime identity`);
      }
    }
    if (!work.rewrites.some((existing) => rewriteSeedKey(existing) === rewriteSeedKey(rewrite))) {
      work.rewrites.push(rewrite);
    }
    return work;
  };

  type CaptureTraversalState = Readonly<{
    site: CaptureSite;
    scope: RewriteSeed["scope"];
  }>;
  walkDeclarationReferenceGraph<CaptureTraversalState, BindingResolution>(
    { body, state: { site, scope: "lift" } },
    {
      referenceOptions: { mode: "construction" },
      resolve: (current, reference) => {
        const currentSite = current.state.site;
        const currentResolvedImportLocal = resolvedImportLocalForModule(currentSite.modulePath);
        let resolution = resolveBinding(
          {
            ...currentSite,
            declIndex,
            ...(currentResolvedImportLocal === undefined
              ? {}
              : { isResolvedImportLocal: currentResolvedImportLocal }),
            ...(isResolvedImportLocalByModule === undefined
              ? {}
              : { isResolvedImportLocalByModule }),
            ...(solidPrimitiveImportFacts === undefined ? {} : { solidPrimitiveImportFacts }),
            ...(solidPrimitiveImportFactsByModule === undefined
              ? {}
              : { solidPrimitiveImportFactsByModule }),
          },
          reference.name,
        );
        // PropRead is already a graph-admitted component prop path. Annotated
        // component NF stores the prop name as its root (not the authored props
        // parameter), so synthesize that truthful component target when ordinary
        // lexical resolution has no same-named binding.
        if (reference.kind === "prop-read" && resolution.status === "absent") {
          resolution =
            resolveComponentPropReference(declIndex, currentSite.component, reference.name) ??
            resolution;
        }
        return resolution;
      },
      visit: ({ current, reference, resolution }) => {
        const { site: currentSite, scope } = current.state;
        const currentResolvedImportLocal = resolvedImportLocalForModule(currentSite.modulePath);
        if (resolution.status === "absent") {
          // Catalog component namespaces are validated capability
          // bindings — not free refs and not capture targets (like language).
          if (isCapabilityNamespace?.(reference.name) === true) return;
          if (currentResolvedImportLocal?.(reference.name) === true) return;
          recordRefusal(scope, reference.name, "unresolved-ref", resolution);
          return;
        }
        const capture =
          resolution.capture.status === "refused" &&
          resolution.declKind === "VarDecl" &&
          isBodyDeclTarget(resolution.target) &&
          isNativeRouterActionInvokerTarget?.(resolution.target) === true
            ? ({ status: "allowed", kind: "function" } as const)
            : resolution.capture;
        if (
          capture.status === "refused" &&
          isDeclTarget(resolution.target) &&
          (((resolution.declKind === "RouterClientQueryDecl" ||
            resolution.declKind === "RouterServerQueryDecl") &&
            isNativeRouterQueryTarget?.(resolution.target) === true) ||
            ((resolution.declKind === "RouterClientActionDecl" ||
              resolution.declKind === "RouterServerActionDecl") &&
              isNativeRouterActionTarget?.(resolution.target) === true))
        )
          return;
        if (resolution.origin === "language") return;
        if (capture.status === "refused") {
          recordRefusal(scope, reference.name, capture.reason, resolution);
          return;
        }
        if ("kind" in resolution.target && resolution.target.kind === "language") return;

        let target = resolution.target as CaptureTarget;
        let operation: CaptureRewriteRecipe["operation"] =
          capture.kind === "store" ? "read-call" : "rename";
        if (
          reference.kind !== "name" &&
          !(reference.kind === "call" && reference.path.length === 0)
        ) {
          if (isPropTarget(target)) {
            target = Object.freeze({
              kind: "prop",
              component: target.component,
              path: Object.freeze([...target.path, ...reference.path]),
            });
            operation = "prop-read";
          } else if (!("kind" in target && target.kind === "template")) {
            // Ordinary declaration member access captures the declaration and
            // leaves the authored member chain intact after root rename.
            operation = "rename";
          } else {
            operation = "prop-read";
          }
        }
        if (capture.kind === "server-invocation" && reference.kind === "call") {
          if (reference.path.length === 0) {
            operation = "invocation-command";
          } else if (reference.path.length === 1 && reference.path[0] === "state") {
            operation = "invocation-state-read";
          }
        }

        const runtimeIdentity =
          capture.kind === "server-invocation" &&
          invocationSite !== undefined &&
          resolution.runtimeIdentity !== undefined
            ? `${resolution.runtimeIdentity}@${invocationSite}`
            : resolution.runtimeIdentity;
        addCapture(target, capture.kind, resolution.layer, runtimeIdentity, {
          scope,
          from: reference.name,
          fromPath: reference.kind !== "name" ? reference.path : Object.freeze([]),
          operation,
        });

        if (capture.kind !== "function" || !isDeclTarget(target)) return;
        const helperKey = canonicalDeclKey(target);
        const helper = declIndex.decls.get(target);
        if (helper === undefined) {
          recordRefusal(scope, reference.name, "unresolved-ref", { status: "absent" });
          return;
        }
        return {
          descendants: [
            {
              key: helperKey,
              body: helper.declaration,
              state: {
                site: { modulePath: helper.ownerPath },
                scope: Object.freeze({ helper: helper.key }),
              },
            },
          ],
        };
      },
    },
  );

  const ordered = [...captures.entries()].sort(([a], [b]) => canonicalBytewiseCompare(a, b));
  const planned: PlannedCapture[] = [];
  const projections: CaptureProjectionRecipe[] = [];
  const rewrites: CaptureRewriteRecipe[] = [];
  const helpers: DeclKey[] = [];
  const helperKeys = new Set<string>();

  for (let index = 0; index < ordered.length; index += 1) {
    const [canonicalKey, work] = ordered[index]!;
    const handle = `__pc_${index}` as const;
    if (!isReservedDerivedIdentityName(handle)) {
      throw new Error(`capture handle escaped the reserved derived-identity fence: ${handle}`);
    }
    const identity =
      work.runtimeIdentity === undefined ? {} : { runtimeIdentity: work.runtimeIdentity };
    const { target, classification, layer } = work;
    planned.push(
      Object.freeze({ handle, canonicalKey, target, classification, layer, ...identity }),
    );
    projections.push(Object.freeze({ handle, target, kind: classification, layer, ...identity }));
    const orderedRewrites = [...work.rewrites].sort((a, b) =>
      canonicalBytewiseCompare(rewriteSeedKey(a), rewriteSeedKey(b)),
    );
    for (const rewrite of orderedRewrites) rewrites.push(Object.freeze({ ...rewrite, handle }));
    if (work.classification === "function" && isDeclTarget(work.target)) {
      const key = canonicalDeclKey(work.target);
      if (!helperKeys.has(key)) {
        helperKeys.add(key);
        helpers.push(work.target);
      }
    }
  }

  const orderedRefusals = [...refusals.values()].sort((a, b) =>
    canonicalBytewiseCompare(refusalKey(a), refusalKey(b)),
  );
  return Object.freeze({
    captures: Object.freeze(planned),
    recipe: Object.freeze({
      helpers: Object.freeze(helpers),
      projections: Object.freeze(projections),
      rewrites: Object.freeze(rewrites),
    }),
    refusals: Object.freeze(orderedRefusals),
  });
}
