/**
 * Attachment operation contracts: derivation at admission and requalification on a new base.
 *
 * Both are pure functions over data. They live here because this is the lowest package that sees
 * the `@karst/atlas` operation codec, the compiled support tables this package emits
 * (`attachment-hooks.ts`) and a TypeScript parser, and both the gate (`@karst/authoring`, source
 * acceptance) and program admission (`@karst/project-service`) depend on it.
 *
 * SCOPE PARAMETER. An operation's entry is an exported function of its program. It
 * receives the anchor host's scope accessor as its FIRST parameter:
 *
 *     export function Delete(scope) { return <button onClick={() => scope.setEditing(false)}>…; }
 *     export function edit(scope, event) { if (!scope.editing()) scope.setEditing(true); }
 *
 * The dependency contract is derived from that parameter's uses only: `scope.x` as a value is a
 * read, `scope.x(…)` a call, `scope.x = v` an assignment (compound assignment and update are read
 * plus assignment), and `const { a, b } = scope` (or the same object pattern as the parameter)
 * reads `a` and `b`. Member access is allowed anywhere in the entry, including nested callbacks,
 * because it never lets the accessor object itself escape. Every other use of the parameter
 * (computed access, argument, spread, storing or returning it, rest or computed pattern keys,
 * reassignment, `delete`, and in a non-arrow entry any `arguments` that aliases it) refuses KST_ATTACHMENT_SCOPE_ESCAPES
 * at its position. An entry whose export binding is ever reassigned refuses KST_ATTACHMENT_ENTRY_NOT_EXPORTED: the analyzed
 * body would not be the one that runs. Module top-level statements get no scope; they create
 * attachment-owned state per environment.
 *
 * RECEIVER. A host function called as `scope.helper()` receives the accessor object as `this`.
 * The contract does not model that; live placement passes each entry a scope object narrowed to its
 * contract's members, so a native `function helper() { return this; }` sees only those.
 *
 * HOST. Every anchor of one program must resolve to one registered host, so a program has one
 * environment shape (KST_ATTACHED_PROGRAM_SPANS_HOSTS). A host is named by its site ref: the component declaration's
 * roster row for a component body, or the native control-flow element's row for a row callback
 * (`AttachmentHostFactsV1.site`). The host ordinal never leaves the compiled table and hook ABI;
 * derivation reads support only through `AttachmentSupportV1` (`attachment-support.ts`).
 *
 * REQUALIFICATION has three checks: the anchor and each binding's declaring row pair
 * through verified correspondence, never by name or position; a binding's kind matches unless it
 * was opaque; and the anchor's operation is still supported in the new compiled output. The host
 * must also stay single. Within a paired declaring row a binding keeps its name: component-scoped
 * declaration correspondence pairs only same-named binders, so a rename is a remove plus an add
 * and suspends. It must also keep its binder position (`(row, index)` becoming `(index, row)` pairs
 * the row but swaps the meaning), compared against the previous base's facts. Value types are never
 * compared. Every failing anchor, binding and host is reported, not only the first.
 */
import { parseSync, traverse, types as t, type NodePath } from "@babel/core";
import { canonicalBytewiseCompare } from "@karst/crypto";
import {
  authoredSiteRefKey,
  type AttachmentBindingKind,
  type AttachmentBindingUse,
  type AttachmentEntryRefV1,
  type AttachmentOperationKindV1,
  type AttachmentOperationV1,
  type AttachmentScopeDependencyV1,
  type AuthoredSiteRef,
} from "@karst/atlas";

import type { AttachmentBindingFactV1, AttachmentOperationRefusalV1 } from "./attachment-hooks";
import {
  attachmentOperationSupportV1,
  type AttachmentAnchorAnswerV1,
  type AttachmentAnchorUnavailableV1,
  type AttachmentSupportV1,
} from "./attachment-support";

// ---------------------------------------------------------------------------------------------
// Diagnostics (docs/specs/diagnostics.md KST_ATTACHMENT_ENTRY_NOT_EXPORTED–KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST)

export const ATTACHMENT_SCOPE_ESCAPE_FORMS = Object.freeze([
  "computed-member",
  "argument",
  "value",
  "spread",
  "rest",
  "computed-key",
  "array-pattern",
  "default",
  "reassignment",
  "delete",
  "arguments",
] as const);
export type AttachmentScopeEscapeFormV1 = (typeof ATTACHMENT_SCOPE_ESCAPE_FORMS)[number];

/** A 1-based source position in an entry's module. */
export interface AttachmentSourcePositionV1 {
  readonly modulePath: string;
  readonly line: number;
  readonly column: number;
}

export type AttachmentContractRefusalV1 =
  | AttachmentOperationRefusalV1
  | {
      readonly code: "KST_ATTACHMENT_ENTRY_NOT_EXPORTED";
      readonly fault: "user";
      readonly params: {
        readonly reason: "module-missing" | "export-missing" | "not-function" | "reassigned";
        readonly operationId: string;
        readonly entry: AttachmentEntryRefV1;
      };
      readonly repairId: "export-attachment-entry";
    }
  | {
      readonly code: "KST_ATTACHMENT_SCOPE_ESCAPES";
      readonly fault: "user";
      readonly params: {
        readonly form: AttachmentScopeEscapeFormV1;
        readonly operationId: string;
        readonly entry: AttachmentEntryRefV1;
        readonly at: AttachmentSourcePositionV1;
      };
      readonly repairId: "use-scope-members";
    }
  | {
      readonly code: "KST_ATTACHMENT_SCOPE_BINDING_INVALID";
      readonly fault: "user";
      readonly params: {
        readonly reason: "missing" | "unaddressable" | "non-assignable";
        readonly operationId: string;
        readonly name: string;
        readonly kind: AttachmentBindingKind | null;
        /** The host's site ref. */
        readonly host: AuthoredSiteRef;
        readonly at: AttachmentSourcePositionV1;
      };
      readonly repairId: "use-host-scope-binding";
    }
  | {
      readonly code: "KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING";
      readonly fault: "user";
      readonly params: {
        readonly reason: "no-declaration" | "no-support-table" | "unknown-anchor";
        readonly operationId: string;
        readonly anchor: AuthoredSiteRef;
      };
      readonly repairId: "choose-supported-attachment-anchor";
    }
  | {
      readonly code: "KST_ATTACHED_PROGRAM_SPANS_HOSTS";
      readonly fault: "user";
      readonly params: {
        /** Each host's site ref and the operations anchored in it. */
        readonly hosts: readonly {
          readonly host: AuthoredSiteRef;
          readonly operations: readonly string[];
        }[];
      };
      readonly repairId: "split-attachment-program";
    };

/** Why requalification suspends one program; one row per failing anchor, binding or host. */
export type AttachmentRequalificationReasonV1 =
  | {
      readonly subject: "anchor";
      readonly operationId: string;
      readonly anchor: AuthoredSiteRef;
      /**
       * `ambiguous` is defensive: verified correspondence never pairs one predecessor site twice
       * (`atlas` accepted-project-correspondence), so it arises only from a malformed input.
       */
      readonly reason:
        | "no-correspondence"
        | "ambiguous"
        | "removed"
        | "no-declaration"
        | "no-support-table"
        | "unknown-anchor";
    }
  | {
      readonly subject: "anchor";
      readonly operationId: string;
      readonly anchor: AuthoredSiteRef;
      readonly reason: "unsupported";
      readonly refusal: AttachmentOperationRefusalV1["params"]["reason"];
      /** The anchor's exact site at the new base, where the operation is no longer supported. */
      readonly next: AuthoredSiteRef;
    }
  | {
      readonly subject: "binding";
      readonly operationId: string;
      readonly binding: AttachmentScopeDependencyV1["binding"];
      readonly reason: "no-correspondence" | "ambiguous" | "removed" | "missing" | "unaddressable";
    }
  | {
      readonly subject: "binding";
      readonly operationId: string;
      readonly binding: AttachmentScopeDependencyV1["binding"];
      readonly reason: "position-changed";
      readonly previousPosition: readonly string[];
      readonly nextPosition: readonly string[];
    }
  | {
      readonly subject: "binding";
      readonly operationId: string;
      readonly binding: AttachmentScopeDependencyV1["binding"];
      readonly reason: "kind-changed";
      readonly previousKind: AttachmentBindingKind;
      readonly nextKind: AttachmentBindingKind;
    }
  | {
      readonly subject: "program";
      readonly reason: "multi-host";
      /** Each host's site ref. */
      readonly hosts: readonly AuthoredSiteRef[];
    };

export interface AttachmentSuspensionDiagnosticV1 {
  readonly code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST";
  readonly fault: "user";
  readonly params: {
    readonly programId: string;
    readonly reasons: readonly AttachmentRequalificationReasonV1[];
  };
  readonly repairId: "repair-attached-program";
}

// ---------------------------------------------------------------------------------------------
// Inputs and results

/** One operation as its author declares it; placement and dependencies are derived. */
export type AttachmentDeclaredOperationV1 = {
  readonly operationId: string;
  readonly priority: number;
  readonly anchor: AuthoredSiteRef;
  readonly entry: AttachmentEntryRefV1;
} & (
  | { readonly kind: Exclude<AttachmentOperationKindV1, "replace-handler"> }
  | { readonly kind: "replace-handler"; readonly event: string }
);

export interface AttachmentContractInputV1 {
  /** The program's admitted modules: canonical printed source by program module path. */
  readonly modules: readonly { readonly path: string; readonly source: string }[];
  readonly operations: readonly AttachmentDeclaredOperationV1[];
  /** The base's attachment support (`attachmentSupportFromTablesV1` over compiled tables). */
  readonly support: AttachmentSupportV1;
}

/**
 * One dependency binding's binder position at the base a contract was qualified at. Recorded with
 * the contract so requalification compares positions without that base's support tables.
 */
export interface AttachmentQualifiedBindingV1 {
  readonly site: AuthoredSiteRef;
  readonly name: string;
  readonly position: readonly string[];
}

/** A contract as qualified at one base: its host, operations and every dependency's binder position. */
export interface AttachmentQualifiedContractV1 {
  /** The site ref of the one host every anchor resolves to. */
  readonly host: AuthoredSiteRef;
  readonly operations: readonly AttachmentOperationV1[];
  /** One row per distinct dependency binding, sorted by binding. */
  readonly bindings: readonly AttachmentQualifiedBindingV1[];
}

export type AttachmentContractResultV1 =
  | ({ readonly kind: "derived" } & AttachmentQualifiedContractV1)
  | { readonly kind: "refused"; readonly refusals: readonly AttachmentContractRefusalV1[] };

/**
 * The verified correspondence from the previous base to the new one, direct or composed
 * (`ProjectCorrespondenceIndexV1`). Only site pairing is read; evidence is the verifier's concern.
 */
export interface AttachmentCorrespondenceV1 {
  readonly authoredSites: readonly (
    | {
        readonly kind: "preserve" | "break";
        readonly previous: AuthoredSiteRef;
        readonly next: AuthoredSiteRef;
      }
    | { readonly kind: "remove"; readonly previous: AuthoredSiteRef }
    | { readonly kind: "add"; readonly next: AuthoredSiteRef }
  )[];
}

export interface AttachmentRequalificationInputV1 {
  readonly programId: string;
  /** The entry's operations under the previous base. */
  readonly operations: readonly AttachmentOperationV1[];
  /** The new base's attachment support. */
  readonly support: AttachmentSupportV1;
  readonly correspondence: AttachmentCorrespondenceV1;
  /**
   * The previous base's attachment support, against which binder positions are compared.
   * Requalification throws unless this or `previousBindings` is given.
   */
  readonly previousSupport?: AttachmentSupportV1;
  /**
   * The previous base's binder positions as recorded with the contract qualified there
   * (`AttachmentQualifiedContractV1.bindings`); an alternative to `previousSupport`, so a
   * restart requalifies without the old base's support.
   */
  readonly previousBindings?: readonly AttachmentQualifiedBindingV1[];
}

export type AttachmentRequalificationResultV1 =
  | ({ readonly kind: "requalified" } & AttachmentQualifiedContractV1)
  | { readonly kind: "suspended"; readonly diagnostic: AttachmentSuspensionDiagnosticV1 };

// ---------------------------------------------------------------------------------------------
// Shared

function bindingFactKey(site: AuthoredSiteRef, name: string): string {
  return `${authoredSiteRefKey(site)}\u0000${name}`;
}

/** Distinct bindings of `operations` with their positions from `positionOf`, sorted by binding. */
function qualifiedBindings(
  operations: readonly AttachmentOperationV1[],
  positionOf: (site: AuthoredSiteRef, name: string) => readonly string[],
): readonly AttachmentQualifiedBindingV1[] {
  const rows = new Map<string, AttachmentQualifiedBindingV1>();
  for (const op of operations) {
    for (const { binding } of op.dependencies) {
      const key = bindingFactKey(binding.site, binding.name);
      if (!rows.has(key)) {
        rows.set(
          key,
          Object.freeze({
            site: binding.site,
            name: binding.name,
            position: Object.freeze([...positionOf(binding.site, binding.name)]),
          }),
        );
      }
    }
  }
  return Object.freeze(
    [...rows]
      .sort(([left], [right]) => canonicalBytewiseCompare(left, right))
      .map(([, row]) => row),
  );
}

function sortedDependencies(
  rows: AttachmentScopeDependencyV1[],
): readonly AttachmentScopeDependencyV1[] {
  return Object.freeze(
    rows.sort((left, right) =>
      canonicalBytewiseCompare(
        bindingFactKey(left.binding.site, left.binding.name),
        bindingFactKey(right.binding.site, right.binding.name),
      ),
    ),
  );
}

function supportOf(
  answer: AttachmentAnchorAnswerV1,
  op: AttachmentDeclaredOperationV1 | AttachmentOperationV1,
) {
  return attachmentOperationSupportV1(
    answer,
    op.kind,
    op.kind === "replace-handler" ? op.event : null,
  );
}

type AnchorResolution =
  | {
      readonly kind: "resolved";
      readonly answer: AttachmentAnchorAnswerV1;
      /** The anchor's host site, or null when nothing at the anchor is supported. */
      readonly host: AuthoredSiteRef | null;
    }
  | { readonly kind: "refused"; readonly reason: AttachmentAnchorUnavailableV1 };

function resolveAnchor(support: AttachmentSupportV1, anchor: AuthoredSiteRef): AnchorResolution {
  const answer = support.anchor(anchor);
  if ("refused" in answer) return { kind: "refused", reason: answer.refused };
  return { kind: "resolved", answer, host: answer.host };
}

/** The bindings visible at an anchor that has a host. */
function scopeAt(
  support: AttachmentSupportV1,
  anchor: AuthoredSiteRef,
): readonly AttachmentBindingFactV1[] {
  const scope = support.scope(anchor);
  // An anchor with a host has a scope; a provider without one is a fault.
  if (scope === undefined) throw new TypeError("attachment support answers a host without a scope");
  return scope;
}

// ---------------------------------------------------------------------------------------------
// Entry analysis

interface ScopeUse {
  readonly uses: Set<AttachmentBindingUse>;
  readonly at: AttachmentSourcePositionV1;
}

type EntryAnalysis =
  | { readonly kind: "uses"; readonly uses: ReadonlyMap<string, ScopeUse> }
  | {
      readonly kind: "entry";
      readonly reason: "module-missing" | "export-missing" | "not-function" | "reassigned";
    }
  | {
      readonly kind: "escape";
      readonly form: AttachmentScopeEscapeFormV1;
      readonly at: AttachmentSourcePositionV1;
    };

type FunctionPath = NodePath<
  t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression
>;

function parseModule(path: string, source: string): t.File {
  const ast = parseSync(source, {
    babelrc: false,
    configFile: false,
    filename: path,
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
  });
  // Admitted program source is canonical printed source; failing to parse it is a system fault.
  if (ast === null) throw new TypeError(`attachment module ${path} does not parse`);
  return ast;
}

/**
 * The function an export name denotes in this module: a function declaration or a `const`
 * function, named or default. A module binding that is ever reassigned refuses: the function that
 * runs could be another one than the body analyzed here.
 */
function exportedFunction(
  ast: t.File,
  exportName: string,
): FunctionPath | "export-missing" | "not-function" | "reassigned" {
  let local: string | undefined;
  let direct: NodePath | undefined;
  let program: NodePath<t.Program> | undefined;
  traverse(ast, {
    Program(path) {
      program = path;
    },
    ExportNamedDeclaration(path) {
      const declaration = path.node.declaration;
      if (t.isFunctionDeclaration(declaration) && declaration.id?.name === exportName)
        local = exportName;
      if (t.isVariableDeclaration(declaration)) {
        for (const declarator of declaration.declarations) {
          if (t.isIdentifier(declarator.id, { name: exportName })) local = exportName;
        }
      }
      if (path.node.source === null || path.node.source === undefined) {
        for (const specifier of path.node.specifiers) {
          if (!t.isExportSpecifier(specifier)) continue;
          const exported = t.isIdentifier(specifier.exported)
            ? specifier.exported.name
            : specifier.exported.value;
          if (exported === exportName) local = specifier.local.name;
        }
      }
    },
    ExportDefaultDeclaration(path) {
      if (exportName !== "default") return;
      const declaration = path.get("declaration");
      if (
        declaration.isFunctionDeclaration() &&
        declaration.node.id !== null &&
        declaration.node.id !== undefined
      ) {
        local = declaration.node.id.name;
      } else if (declaration.isIdentifier()) {
        local = declaration.node.name;
      } else {
        direct = declaration;
      }
    },
  });
  if (direct !== undefined) {
    return direct.isFunctionDeclaration() ||
      direct.isFunctionExpression() ||
      direct.isArrowFunctionExpression()
      ? (direct as FunctionPath)
      : "not-function";
  }
  if (local === undefined || program === undefined) return "export-missing";
  const binding = program.scope.getBinding(local);
  if (binding === undefined) return "export-missing";
  if (binding.constantViolations.length > 0) return "reassigned";
  if (binding.path.isFunctionDeclaration()) return binding.path;
  if (binding.path.isVariableDeclarator() && binding.kind === "const") {
    const init = binding.path.get("init");
    if (!Array.isArray(init) && (init.isArrowFunctionExpression() || init.isFunctionExpression()))
      return init;
  }
  return "not-function";
}

/** Whether `node` is in callee position: directly, as a tagged template tag, or as `(0, f)`'s last operand. */
function isCallee(path: NodePath, node: t.Node): boolean {
  const outer = path.parentPath;
  if (outer === null) return false;
  if (
    (outer.isCallExpression() || outer.isOptionalCallExpression() || outer.isNewExpression()) &&
    outer.node.callee === node
  ) {
    return true;
  }
  if (outer.isTaggedTemplateExpression() && outer.node.tag === node) return true;
  if (outer.isSequenceExpression() && outer.node.expressions.at(-1) === node)
    return isCallee(outer, outer.node);
  return false;
}

/** The first `arguments` a non-arrow entry can read: it aliases the scope as `arguments[0]`. */
function argumentsAlias(fn: FunctionPath): t.Node | undefined {
  if (fn.isArrowFunctionExpression()) return undefined;
  let found: t.Node | undefined;
  fn.traverse({
    Identifier(path) {
      if (found !== undefined || path.node.name !== "arguments" || !path.isReferencedIdentifier())
        return;
      if (path.scope.getBinding("arguments") !== undefined) return;
      let owner = path.getFunctionParent();
      while (owner?.isArrowFunctionExpression())
        owner = owner.parentPath?.getFunctionParent() ?? null;
      if (owner?.node === fn.node) found = path.node;
    },
  });
  return found;
}

function analyzeEntry(
  modules: ReadonlyMap<string, () => t.File>,
  entry: AttachmentEntryRefV1,
): EntryAnalysis {
  const parse = modules.get(entry.modulePath);
  if (parse === undefined) return { kind: "entry", reason: "module-missing" };
  const fn = exportedFunction(parse(), entry.exportName);
  if (typeof fn === "string") return { kind: "entry", reason: fn };
  const uses = new Map<string, ScopeUse>();
  const at = (node: t.Node): AttachmentSourcePositionV1 =>
    Object.freeze({
      modulePath: entry.modulePath,
      line: node.loc?.start.line ?? 0,
      column: (node.loc?.start.column ?? -1) + 1,
    });
  const use = (name: string, kind: AttachmentBindingUse, node: t.Node) => {
    const row = uses.get(name) ?? { uses: new Set<AttachmentBindingUse>(), at: at(node) };
    row.uses.add(kind);
    uses.set(name, row);
  };
  const escape = (form: AttachmentScopeEscapeFormV1, node: t.Node): EntryAnalysis => ({
    kind: "escape",
    form,
    at: at(node),
  });

  const aliased = argumentsAlias(fn);
  if (aliased !== undefined) return escape("arguments", aliased);

  /** Reads named by an object pattern over the scope; refuses rest and computed keys. */
  const pattern = (node: t.ObjectPattern): EntryAnalysis | undefined => {
    for (const property of node.properties) {
      if (t.isRestElement(property)) return escape("rest", property);
      if (property.computed) return escape("computed-key", property);
      const key = t.isIdentifier(property.key)
        ? property.key.name
        : t.isStringLiteral(property.key)
          ? property.key.value
          : undefined;
      if (key === undefined) return escape("computed-key", property);
      use(key, "read", property);
    }
    return undefined;
  };

  const parameter = fn.get("params")[0];
  if (parameter === undefined) return { kind: "uses", uses };
  if (parameter.isObjectPattern()) return pattern(parameter.node) ?? { kind: "uses", uses };
  if (parameter.isArrayPattern()) return escape("array-pattern", parameter.node);
  if (parameter.isAssignmentPattern()) return escape("default", parameter.node);
  if (parameter.isRestElement()) return escape("rest", parameter.node);
  if (!parameter.isIdentifier()) return escape("value", parameter.node);
  const binding = fn.scope.getBinding(parameter.node.name);
  if (binding === undefined) throw new TypeError("attachment entry parameter has no binding");
  if (binding.constantViolations.length > 0)
    return escape("reassignment", binding.constantViolations[0]!.node);

  for (const reference of binding.referencePaths) {
    const parent = reference.parentPath;
    if (parent === null) return escape("value", reference.node);
    if (
      (parent.isMemberExpression() || parent.isOptionalMemberExpression()) &&
      parent.node.object === reference.node
    ) {
      if (parent.node.computed || !t.isIdentifier(parent.node.property))
        return escape("computed-member", parent.node);
      const name = parent.node.property.name;
      const outer = parent.parentPath;
      const node = parent.node;
      if (isCallee(parent, node)) {
        use(name, "call", node);
      } else if (outer?.isAssignmentExpression() && outer.node.left === node) {
        if (outer.node.operator !== "=") use(name, "read", node);
        use(name, "assign", node);
      } else if (outer?.isUpdateExpression()) {
        use(name, "read", node);
        use(name, "assign", node);
      } else if (outer?.isUnaryExpression({ operator: "delete" })) {
        return escape("delete", outer.node);
      } else if (
        outer !== null &&
        outer !== undefined &&
        (outer.isArrayPattern() ||
          outer.isRestElement() ||
          (outer.isAssignmentPattern() && outer.node.left === node) ||
          (outer.isObjectProperty() &&
            outer.node.value === node &&
            outer.parentPath?.isObjectPattern() === true) ||
          ((outer.isForOfStatement() || outer.isForInStatement()) && outer.node.left === node))
      ) {
        use(name, "assign", node);
      } else {
        use(name, "read", node);
      }
      continue;
    }
    if (parent.isVariableDeclarator() && parent.node.init === reference.node) {
      if (t.isObjectPattern(parent.node.id)) {
        const refused = pattern(parent.node.id);
        if (refused !== undefined) return refused;
        continue;
      }
      return t.isArrayPattern(parent.node.id)
        ? escape("array-pattern", parent.node.id)
        : escape("value", reference.node);
    }
    if (
      (parent.isCallExpression() ||
        parent.isOptionalCallExpression() ||
        parent.isNewExpression()) &&
      parent.node.arguments.includes(reference.node as t.Expression)
    )
      return escape("argument", reference.node);
    if (parent.isSpreadElement() || parent.isJSXSpreadAttribute())
      return escape("spread", reference.node);
    return escape("value", reference.node);
  }
  return { kind: "uses", uses };
}

// ---------------------------------------------------------------------------------------------
// Derivation

/**
 * Derive each declared operation's placement and complete scope-dependency contract from the
 * program's admitted source and the base's compiled support tables, or every coded refusal. An
 * operation whose anchor refuses still has its entry and bindings checked, against the program's
 * other host when it has one.
 */
export function deriveAttachmentContractV1(
  input: AttachmentContractInputV1,
): AttachmentContractResultV1 {
  if (input.operations.length === 0)
    throw new TypeError("an attachment program declares at least one operation");
  const parsed = new Map<string, t.File>();
  const modules = new Map(
    input.modules.map(
      (module) =>
        [
          module.path,
          () => {
            let ast = parsed.get(module.path);
            if (ast === undefined) {
              ast = parseModule(module.path, module.source);
              parsed.set(module.path, ast);
            }
            return ast;
          },
        ] as const,
    ),
  );
  const analyses = new Map<string, EntryAnalysis>();
  const refusals: AttachmentContractRefusalV1[] = [];
  const hosts = new Map<
    string,
    { readonly host: AuthoredSiteRef; readonly operations: string[] }
  >();
  const operations: AttachmentOperationV1[] = [];
  /** Binder positions of every binding a consulted scope lists. */
  const positions = new Map<string, readonly string[]>();

  const anchors = input.operations.map((op) => {
    const resolved = resolveAnchor(input.support, op.anchor);
    const support = resolved.kind === "resolved" ? supportOf(resolved.answer, op) : undefined;
    return { resolved, support };
  });
  const supportedHost = (index: number): AuthoredSiteRef | null => {
    const { resolved, support } = anchors[index]!;
    return resolved.kind === "resolved" && support !== undefined && !("code" in support)
      ? resolved.host
      : null;
  };
  // An operation whose own anchor has no host is still checked, at another anchor of the program.
  const hostedAt = (index: number) => {
    const { resolved } = anchors[index]!;
    return resolved.kind === "resolved" && resolved.host !== null
      ? { anchor: input.operations[index]!.anchor, host: resolved.host }
      : null;
  };
  const hostedAnchors = input.operations.flatMap((_, index) => {
    const row = hostedAt(index);
    return row === null ? [] : [{ ...row, supported: supportedHost(index) !== null }];
  });
  const fallback = hostedAnchors.find((row) => row.supported) ?? hostedAnchors[0] ?? null;

  for (const [index, op] of input.operations.entries()) {
    const { resolved, support } = anchors[index]!;
    let failed = false;
    if (resolved.kind === "refused") {
      refusals.push({
        code: "KST_ATTACHMENT_ANCHOR_SUPPORT_MISSING",
        fault: "user",
        params: { reason: resolved.reason, operationId: op.operationId, anchor: op.anchor },
        repairId: "choose-supported-attachment-anchor",
      });
      failed = true;
    } else if (support !== undefined && "code" in support) {
      refusals.push(support);
      failed = true;
    }
    const own = supportedHost(index);
    if (own !== null) {
      const key = authoredSiteRefKey(own);
      const known = hosts.get(key) ?? { host: own, operations: [] };
      known.operations.push(op.operationId);
      hosts.set(key, known);
    }

    const entryKey = `${op.entry.modulePath}\u0000${op.entry.exportName}`;
    let analysis = analyses.get(entryKey);
    if (analysis === undefined) {
      analysis = analyzeEntry(modules, op.entry);
      analyses.set(entryKey, analysis);
    }
    if (analysis.kind === "entry") {
      refusals.push({
        code: "KST_ATTACHMENT_ENTRY_NOT_EXPORTED",
        fault: "user",
        params: { reason: analysis.reason, operationId: op.operationId, entry: op.entry },
        repairId: "export-attachment-entry",
      });
      continue;
    }
    if (analysis.kind === "escape") {
      refusals.push({
        code: "KST_ATTACHMENT_SCOPE_ESCAPES",
        fault: "user",
        params: {
          form: analysis.form,
          operationId: op.operationId,
          entry: op.entry,
          at: analysis.at,
        },
        repairId: "use-scope-members",
      });
      continue;
    }
    // Each operation's dependencies are checked against the scope at its own anchor.
    const at = hostedAt(index) ?? fallback;
    if (at === null) continue;
    const scope = scopeAt(input.support, at.anchor);
    // A scope lists each visible name once (`AttachmentSupportV1.scope`).
    const facts = new Map(scope.map((fact) => [fact.name, fact] as const));
    for (const fact of scope)
      if (fact.site !== null) positions.set(bindingFactKey(fact.site, fact.name), fact.position);
    const dependencies: AttachmentScopeDependencyV1[] = [];
    for (const [name, scopeUse] of analysis.uses) {
      const fact: AttachmentBindingFactV1 | undefined = facts.get(name);
      const uses = (["read", "call", "assign"] as const).filter((item) => scopeUse.uses.has(item));
      const reason =
        fact === undefined
          ? ("missing" as const)
          : fact.site === null
            ? ("unaddressable" as const)
            : uses.includes("assign") && !fact.assignable
              ? ("non-assignable" as const)
              : null;
      if (reason !== null) {
        refusals.push({
          code: "KST_ATTACHMENT_SCOPE_BINDING_INVALID",
          fault: "user",
          params: {
            reason,
            operationId: op.operationId,
            name,
            kind: fact?.kind ?? null,
            host: at.host,
            at: scopeUse.at,
          },
          repairId: "use-host-scope-binding",
        });
        failed = true;
        continue;
      }
      dependencies.push(
        Object.freeze({
          binding: Object.freeze({ site: fact!.site!, name }),
          kind: fact!.kind,
          uses: Object.freeze(uses),
        }),
      );
    }
    if (failed || support === undefined || "code" in support) continue;
    const common = {
      operationId: op.operationId,
      priority: op.priority,
      anchor: op.anchor,
      entry: op.entry,
      dependencies: sortedDependencies(dependencies),
    };
    operations.push(
      Object.freeze(
        op.kind === "replace-handler"
          ? { kind: op.kind, ...common, event: op.event }
          : {
              kind: op.kind,
              ...common,
              placement: (support as { readonly placement: "static-sibling" | "parent-tail" })
                .placement,
            },
      ),
    );
  }
  if (hosts.size > 1) {
    refusals.push({
      code: "KST_ATTACHED_PROGRAM_SPANS_HOSTS",
      fault: "user",
      params: {
        hosts: Object.freeze(
          [...hosts.values()].map((row) =>
            Object.freeze({ host: row.host, operations: Object.freeze(row.operations) }),
          ),
        ),
      },
      repairId: "split-attachment-program",
    });
  }
  if (refusals.length > 0)
    return Object.freeze({ kind: "refused", refusals: Object.freeze(refusals) });
  const { host } = [...hosts.values()][0]!;
  return Object.freeze({
    kind: "derived",
    host,
    operations: Object.freeze(operations),
    bindings: qualifiedBindings(operations, (site, name) =>
      positions.get(bindingFactKey(site, name))!,
    ),
  });
}

// ---------------------------------------------------------------------------------------------
// Requalification

/**
 * Requalify one entry's operations on a new base: rebase every anchor and binding declaring row
 * through `correspondence`, then check binding kinds and binder positions, compiled operation
 * support and the single host. Returns the rebased operations, or a suspension naming every
 * failing anchor, binding and host. Bindings of an operation whose anchor fails are still checked,
 * at the program's other host when it has one.
 */
export function requalifyAttachmentEntryV1(
  input: AttachmentRequalificationInputV1,
): AttachmentRequalificationResultV1 {
  if (input.operations.length === 0)
    throw new TypeError("an attached program has at least one operation");
  const previousSupport = input.previousSupport;
  const recordedPositions =
    input.previousBindings === undefined
      ? undefined
      : new Map(
          input.previousBindings.map((row) => [bindingFactKey(row.site, row.name), row] as const),
        );
  if (previousSupport === undefined && recordedPositions === undefined) {
    throw new TypeError(
      "attachment requalification needs the previous base's support (previousSupport) or recorded positions (previousBindings)",
    );
  }
  const byPrevious = new Map<string, AuthoredSiteRef[]>();
  const removed = new Set<string>();
  for (const row of input.correspondence.authoredSites) {
    if (row.kind === "add") continue;
    const key = authoredSiteRefKey(row.previous);
    if (row.kind === "remove") {
      removed.add(key);
      continue;
    }
    const rows = byPrevious.get(key) ?? [];
    // One declaring site with several binders (`const [a, setA] = ...`) pairs once per binder:
    // identical pairs are one pairing, not an ambiguity.
    if (!rows.some((next) => authoredSiteRefKey(next) === authoredSiteRefKey(row.next)))
      rows.push(row.next);
    byPrevious.set(key, rows);
  }
  const rebase = (
    ref: AuthoredSiteRef,
  ): AuthoredSiteRef | "no-correspondence" | "ambiguous" | "removed" => {
    const key = authoredSiteRefKey(ref);
    const paired = byPrevious.get(key) ?? [];
    if (paired.length + (removed.has(key) ? 1 : 0) > 1) return "ambiguous";
    if (removed.has(key)) return "removed";
    return paired[0] ?? "no-correspondence";
  };

  /** A rebased anchor that has a host: where its scope is read. */
  interface Hosted {
    readonly anchor: AuthoredSiteRef;
    readonly host: AuthoredSiteRef;
  }
  type AnchorOutcome =
    | {
        readonly kind: "failed";
        readonly reason: AttachmentRequalificationReasonV1;
        readonly host: Hosted | null;
      }
    | {
        readonly kind: "supported";
        readonly anchor: AuthoredSiteRef;
        readonly host: Hosted;
        readonly placement: "static-sibling" | "parent-tail" | null;
      };
  const outcomes = input.operations.map((op): AnchorOutcome => {
    const fail = (
      reason:
        | "no-correspondence"
        | "ambiguous"
        | "removed"
        | "no-declaration"
        | "no-support-table"
        | "unknown-anchor",
      host: Hosted | null = null,
    ): AnchorOutcome => ({
      kind: "failed",
      reason: { subject: "anchor", operationId: op.operationId, anchor: op.anchor, reason },
      host,
    });
    const anchor = rebase(op.anchor);
    if (typeof anchor === "string") return fail(anchor);
    const resolved = resolveAnchor(input.support, anchor);
    if (resolved.kind === "refused") return fail(resolved.reason);
    const hosted = resolved.host === null ? null : { anchor, host: resolved.host };
    const support = supportOf(resolved.answer, op);
    if ("code" in support) {
      return {
        kind: "failed",
        host: hosted,
        reason: {
          subject: "anchor",
          operationId: op.operationId,
          anchor: op.anchor,
          reason: "unsupported",
          refusal: support.params.reason,
          next: anchor,
        },
      };
    }
    return {
      kind: "supported",
      anchor,
      host: hosted!,
      placement: "placement" in support ? support.placement : null,
    };
  });
  const fallbackHost =
    outcomes
      .map((row) => (row.kind === "supported" ? row.host : null))
      .find((host) => host !== null) ??
    outcomes.map((row) => row.host).find((host) => host !== null) ??
    null;

  const reasons: AttachmentRequalificationReasonV1[] = [];
  const hosts = new Map<string, AuthoredSiteRef>();
  const operations: AttachmentOperationV1[] = [];
  const nextPositions = new Map<string, readonly string[]>();
  for (const [index, op] of input.operations.entries()) {
    const outcome = outcomes[index]!;
    if (outcome.kind === "failed") reasons.push(outcome.reason);
    else hosts.set(authoredSiteRefKey(outcome.host.host), outcome.host.host);
    let previousFacts: ReadonlyMap<string, { readonly position: readonly string[] }>;
    if (recordedPositions !== undefined) {
      previousFacts = recordedPositions;
    } else {
      const previous = previousSupport!.scope(op.anchor);
      if (previous === undefined) {
        throw new TypeError(
          `operation ${op.operationId} was not qualified against previousSupport`,
        );
      }
      previousFacts = new Map(
        previous.flatMap((fact) =>
          fact.site === null ? [] : [[bindingFactKey(fact.site, fact.name), fact] as const],
        ),
      );
    }
    // Each operation's dependencies are checked against the scope at its own rebased anchor.
    const at = outcome.host ?? fallbackHost;
    const nextFacts = at === null ? undefined : scopeAt(input.support, at.anchor);
    const facts = new Map(
      (nextFacts ?? []).flatMap((fact) =>
        fact.site === null ? [] : [[bindingFactKey(fact.site, fact.name), fact] as const],
      ),
    );
    const dependencies: AttachmentScopeDependencyV1[] = [];
    let failed = outcome.kind === "failed";
    for (const dependency of op.dependencies) {
      const bindingReason = (
        reason: "no-correspondence" | "ambiguous" | "removed" | "missing" | "unaddressable",
      ) => {
        reasons.push({
          subject: "binding",
          operationId: op.operationId,
          binding: dependency.binding,
          reason,
        });
        failed = true;
      };
      const before = previousFacts.get(
        bindingFactKey(dependency.binding.site, dependency.binding.name),
      );
      if (before === undefined)
        throw new TypeError(
          `binding ${dependency.binding.name} is not a fact of the previous base`,
        );
      // (A recorded contract names every dependency binding's position, so this holds there too.)
      const site = rebase(dependency.binding.site);
      if (typeof site === "string") {
        bindingReason(site);
        continue;
      }
      if (nextFacts === undefined) {
        failed = true;
        continue;
      }
      const name = dependency.binding.name;
      const fact = facts.get(bindingFactKey(site, name));
      if (fact === undefined) {
        bindingReason(
          nextFacts.some((row) => row.name === name && row.site === null)
            ? "unaddressable"
            : "missing",
        );
        continue;
      }
      if (dependency.kind !== "opaque" && fact.kind !== dependency.kind) {
        reasons.push({
          subject: "binding",
          operationId: op.operationId,
          binding: dependency.binding,
          reason: "kind-changed",
          previousKind: dependency.kind,
          nextKind: fact.kind,
        });
        failed = true;
        continue;
      }
      if (JSON.stringify(before.position) !== JSON.stringify(fact.position)) {
        reasons.push({
          subject: "binding",
          operationId: op.operationId,
          binding: dependency.binding,
          reason: "position-changed",
          previousPosition: before.position,
          nextPosition: fact.position,
        });
        failed = true;
        continue;
      }
      dependencies.push(
        Object.freeze({
          // An opaque binding stays opaque: it requalified on correspondence only, so a later step
          // must not start comparing a concrete kind it never admitted.
          binding: Object.freeze({ site, name }),
          kind: dependency.kind === "opaque" ? "opaque" : fact.kind,
          uses: dependency.uses,
        }),
      );
      nextPositions.set(bindingFactKey(site, name), fact.position);
    }
    if (failed || outcome.kind !== "supported") continue;
    const common = {
      operationId: op.operationId,
      priority: op.priority,
      anchor: outcome.anchor,
      entry: op.entry,
      dependencies: sortedDependencies(dependencies),
    };
    operations.push(
      Object.freeze(
        op.kind === "replace-handler"
          ? { kind: op.kind, ...common, event: op.event }
          : { kind: op.kind, ...common, placement: outcome.placement! },
      ),
    );
  }
  if (hosts.size > 1)
    reasons.push({
      subject: "program",
      reason: "multi-host",
      hosts: Object.freeze([...hosts.values()]),
    });
  if (reasons.length > 0) {
    return Object.freeze({
      kind: "suspended",
      diagnostic: Object.freeze({
        code: "KST_ATTACHMENT_SUSPENDED_ANCHOR_LOST",
        fault: "user",
        params: Object.freeze({ programId: input.programId, reasons: Object.freeze(reasons) }),
        repairId: "repair-attached-program",
      }),
    });
  }
  const [host] = [...hosts.values()];
  return Object.freeze({
    kind: "requalified",
    host: host!,
    operations: Object.freeze(operations),
    bindings: qualifiedBindings(operations, (site, name) =>
      nextPositions.get(bindingFactKey(site, name))!,
    ),
  });
}
