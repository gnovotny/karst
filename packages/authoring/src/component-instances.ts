/**
 * Component-body security gates: fail-closed at derive so hostile shapes
 * never enter a session head. Server-fn handler on a custom component
 * → KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION; prototype-walk off props → KST_PROTOTYPE_MEMBER_IN_SOURCE.
 */
import { NormalizeError } from "@karst/nf-transform";
import { declaredFunction, moduleStatements } from "@karst/nf-core";
import type { Repair } from "@karst/nf-transform";
import { elementAttributeFacts, forEachRuntimeChild, isServerTierFunction } from "@karst/nf-core";
import type { NormNode } from "@karst/nf-core";
import {
  ComponentDecl,
  ComputedMethodProp,
  ComputedProp,
  Element,
  FuncDecl,
  Ident,
  Index,
  Member,
  PropRead,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";

/** Prototype-escape keys (same set as authorityLint / interp KST_PROTOTYPE_MEMBER_AT_RUNTIME). */
const BLOCKED_PROP_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** Structured derive-time refusal — same surface createSession rethrows. */
export class ComponentGateError extends Error {
  readonly fault: "user" | "system";
  readonly repair?: Repair;

  constructor(
    readonly code: "KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION" | "KST_PROTOTYPE_MEMBER_IN_SOURCE",
    detail: string,
    repair?: Repair,
    fault: "user" | "system" = "user",
  ) {
    super(`${code}: ${detail}`);
    this.name = "ComponentGateError";
    this.fault = fault;
    this.repair = repair;
  }
}

/** Walk every descendant NormNode outside a type edge (runtime analysis). */
function walk(node: NormNode, visit: (n: NormNode) => void): void {
  visit(node);
  forEachRuntimeChild(node, (child) => walk(child, visit));
}

function refuseCtxInBody(detail: string): never {
  throw new ComponentGateError("KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION", detail, {
    id: "move-ctx-to-server",
  });
}

function refusePrototypeEscape(detail: string, key: string): never {
  throw new ComponentGateError("KST_PROTOTYPE_MEMBER_IN_SOURCE", detail, {
    id: "remove-prototype-escape",
    params: { key },
  });
}

/**
 * Is this top-level FuncDecl one that must not be passed into a client-tier
 * handler prop?
 *
 * Two arms, and the FIRST is the one that is total. Tier is DECLARED
 * so a marked function is server whatever its body looks like
 * and the reference product's own producers prove the old heuristic could not
 * see them: `async function moveTask(ctx: any, id) { "use server"; … }` takes `ctx` as
 * a PARAMETER, so free-reference collection finds no `ctx` at all and the guard
 * never fired. A closed rule behind a heuristic trigger is a rule that gets
 * evaded.
 */
function funcDeclIsServerTier(fn: NormNode): boolean {
  return (
    isServerTierFunction(fn) ||
    // `const name = async () => { "use server"; … }` stays an inline server function.
    (VarDecl.is(fn) && VarDecl.init(fn)?.kind === "InlineServerFunction")
  );
}

/**
 * Refuse Index/ComputedProp with a static StrLit key in BLOCKED_PROP_KEYS
 * (mirrors lint.ts — `props["constructor"]` lowers to Index, not PropRead).
 */
function refuseBlockedIndexKey(node: NormNode, componentName: string): void {
  // A computed method (`{ ["constructor"]() {} }`) keys the same way as a computed property.
  const keyChild = Index.is(node)
    ? Index.index(node)
    : ComputedProp.is(node)
      ? ComputedProp.key(node)
      : ComputedMethodProp.is(node)
        ? ComputedMethodProp.key(node)
        : undefined;
  if (keyChild === undefined || !StrLit.is(keyChild)) return;
  const key = StrLit.value(keyChild);
  if (BLOCKED_PROP_KEYS.has(key)) {
    refusePrototypeEscape(
      `prototype escape: computed access "${key}" in component "${componentName}"`,
      key,
    );
  }
}

/**
 * Scan a component body Element tree for prototype-walk PropReads / Index
 * keys and server-fn handler binds on
 * custom-component instances.
 */
function scanComponentElement(
  element: NormNode,
  componentName: string,
  fnByName: ReadonlyMap<string, NormNode>,
  customComponentNames: ReadonlySet<string>,
): void {
  walk(element, (node) => {
    if (PropRead.is(node)) {
      // The root, then each path segment.
      const segments = [PropRead.root(node), ...PropRead.path(node)];
      for (const atom of segments) {
        if (BLOCKED_PROP_KEYS.has(atom)) {
          refusePrototypeEscape(
            `prop-path read escapes the props root via "${atom}" in component "${componentName}"`,
            atom,
          );
        }
      }
    }
    refuseBlockedIndexKey(node, componentName);
    if (Element.is(node)) {
      const tag = Element.tag(node);
      // Server-fn → custom-component handler (same rule as top-level VarDecl roots).
      if (customComponentNames.has(tag)) {
        for (const [name, { value }] of elementAttributeFacts(node).known) {
          if (!value || !Ident.is(value)) continue;
          const target = Ident.name(value);
          const fn = fnByName.get(target);
          if (!fn || !funcDeclIsServerTier(fn)) continue;
          refuseCtxInBody(
            `handler prop "${name}" on custom component "${tag}" binds server function "${target}" — ` +
              "component handlers run on the client tier; move data access to a server call site",
          );
        }
      }
    }
    if (Member.is(node)) {
      const prop = Member.name(node);
      if (BLOCKED_PROP_KEYS.has(prop)) {
        refusePrototypeEscape(
          `prototype escape: member access "${prop}" in component "${componentName}"`,
          prop,
        );
      }
    }
  });
}

/**
 * Enforce component-body fail-closed gates on a derived module NF.
 * Throws {@link ComponentGateError} or {@link NormalizeError} on first hit.
 */
export function enforceComponentBodyGates(nf: NormNode): void {
  // Index top-level FuncDecls + custom component names for handler-target checks.
  const fnByName = new Map<string, NormNode>();
  const customComponentNames = new Set<string>();
  for (const child of moduleStatements(nf)) {
    if (FuncDecl.is(child) && FuncDecl.name(child)) fnByName.set(FuncDecl.name(child), child);
    // A `const` arrow function, client or `"use server"`, is a function by name.
    else if (
      VarDecl.is(child) &&
      VarDecl.declKind(child) === "const" &&
      (declaredFunction(child) !== undefined ||
        VarDecl.init(child)?.kind === "InlineServerFunction")
    ) {
      const target = VarDecl.target(child);
      if (Ident.is(target)) fnByName.set(Ident.name(target), child);
    }
    if (ComponentDecl.is(child) && ComponentDecl.name(child))
      customComponentNames.add(ComponentDecl.name(child));
  }

  for (const child of moduleStatements(nf)) {
    if (ComponentDecl.is(child)) {
      const name = ComponentDecl.name(child);
      // Complete block: prototype PropRead/Index +
      // in-body server-fn → custom-component handler.
      scanComponentElement(ComponentDecl.body(child), name, fnByName, customComponentNames);
    }
  }
}

/**
 * Re-throw ComponentGateError as NormalizeError for KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION (so createSession's
 * NormalizeError path annotates it), else leave KST_PROTOTYPE_MEMBER_IN_SOURCE as a structured
 * ComponentGateError (same `code`/`fault`/`repair` shape tests assert).
 *
 * KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION is a NormalizeError code; KST_PROTOTYPE_MEMBER_IN_SOURCE is a gate diagnostic not
 * on the NormalizeError union — they surface as ComponentGateError.
 */
export function throwAsAdmissionError(error: ComponentGateError): never {
  if (error.code === "KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION") {
    throw new NormalizeError(
      "KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION",
      error.message.replace(/^KST_COMPONENT_HANDLER_BINDS_SERVER_FUNCTION: /, ""),
      error.repair,
    );
  }
  throw error;
}
