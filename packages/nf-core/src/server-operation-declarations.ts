import { isCanonicalId } from "@karst/crypto";

import { declarationLocalNames, type DeclNode } from "./decl-index";
import {
  Block,
  Call,
  FuncDecl,
  FunctionLike,
  Ident,
  InlineServerCallableDecl,
  InlineServerFunction,
  Module,
  ParamList,
  RouterDeclaration,
  RouterServerActionDecl,
  RouterServerQueryDecl,
  TypeAnn,
  VarDecl,
} from "./generated/nodes.gen";
import type { NativeDataCall } from "./native-data-declarations";
import type { NodeLike } from "./schema/node-family";
import { childAt, childCount, isRuntimeChild } from "./schema/walk";
import { isServerModuleExport, isServerTierFunction, serverModuleExportCallable } from "./tier";

/**
 * Implementation-bearing server declarations admitted before T4B joins actions.
 * InlineServerFunction stays out (an inline expression, not a declaration; the authoring-surface
 * profile roster lists only declaration kinds).
 */
export const SERVER_OPERATION_DECLARATION_KINDS = Object.freeze([
  "InlineServerCallableDecl",
] as const);

export type ServerOperationDeclarationKind = (typeof SERVER_OPERATION_DECLARATION_KINDS)[number];

/**
 * The name of an anonymous inline server function in callable parts and diagnostics. A display
 * name only: it is no atom and no lexical or DeclIndex binding.
 */
export const INLINE_SERVER_FUNCTION_NAME = "inline-source";

/** Occurrence slot reconstructed from the required ancestor path. */
export const INLINE_SERVER_FUNCTION_SLOT = "initializer-argument-0";

/** Slot of every inline site that is not a Router server action or query's first argument. */
const INLINE_SERVER_DIRECTIVE_FUNCTION_SLOT = "directive-function";

export type InlineServerFunctionOccurrenceSubject = {
  readonly modulePath: string;
  readonly ownerName: string;
  readonly slot: string;
};

/** Semantic reconstruction of one marked inline site (no source offsets). */
export interface InlineServerFunctionSite {
  readonly subject: InlineServerFunctionOccurrenceSubject;
  readonly nodePath: readonly number[];
  readonly declarationId: string;
}

/**
 * Source-only sidecar for one marked inline site. Offsets never enter hashing,
 * wire encoding, callable identity, or version identity.
 */
export interface NormalizedInlineServerFunctionSite extends InlineServerFunctionSite {
  readonly startOffset: number;
  readonly endOffset: number;
}

/** Prefix of the reserved program inline server binding. */
export const PROGRAM_INLINE_SERVER_BINDING_PREFIX = "$karstInline_";

/**
 * The private top-level `"use server"` function the program linked view derives
 * for one inline site: the prefix plus the 32 hex digits of the
 * site's content id. Identical sites share it; it is an identifier atom.
 */
export function programInlineServerBindingName(nodeId: string): string {
  const name = programInlineServerBindingNameOf(nodeId);
  if (name === undefined)
    throw new TypeError("Program inline server site requires a b3 content id");
  return name;
}

/** {@link programInlineServerBindingName}, or undefined when `nodeId` is not a b3 content id. */
export function programInlineServerBindingNameOf(nodeId: unknown): string | undefined {
  return isCanonicalId("b3:", nodeId)
    ? `${PROGRAM_INLINE_SERVER_BINDING_PREFIX}${(nodeId as string).slice("b3:".length)}`
    : undefined;
}

/** Whether an inline carrier's authored implementation is explicitly async. */
export function isAsyncInlineSourceServerFunction(node: NodeLike): boolean {
  return InlineServerFunction.is(node) && InlineServerFunction.async(node);
}

export function inlineServerFunctionOccurrenceSubject(
  modulePath: string,
  ownerName: string,
  slot: string = INLINE_SERVER_FUNCTION_SLOT,
): InlineServerFunctionOccurrenceSubject {
  return Object.freeze({
    modulePath,
    ownerName,
    slot,
  });
}

export interface NamedRetainedServerCallableParts {
  readonly form: "named";
  readonly name: string;
  readonly parameters: DeclNode;
  /** The declared return type; undefined when unannotated. */
  readonly result: DeclNode | undefined;
  readonly body: DeclNode;
}

/** Explicit public contract retained by direct compiled server-function syntax. */
export interface DirectCompiledServerCallableParts {
  readonly form: "compiled-named" | "module-export";
  readonly name: string;
  readonly parameters: DeclNode;
  /** The declared return type; undefined when unannotated (never for `module-export`). */
  readonly result: DeclNode | undefined;
  readonly body: DeclNode;
}

/** Contract on an evaluated server-module export whose initializer is opaque callable flow. */
export interface EvaluatedServerModuleExportDeclarationParts {
  readonly form: "evaluated-module-export";
  readonly name: string;
  readonly contract: DeclNode;
  readonly initializer: DeclNode;
}

export type CompiledServerCallableParts =
  | DirectCompiledServerCallableParts
  | EvaluatedServerModuleExportDeclarationParts;

export interface InlineServerCallableParts {
  readonly form: "inline";
  /** Display name, not a lexical or DeclIndex binding. */
  readonly name: typeof INLINE_SERVER_FUNCTION_NAME;
  readonly parameters: DeclNode;
  /** The declared return type; undefined when unannotated. */
  readonly result: DeclNode | undefined;
  readonly body: DeclNode;
}

export type RetainedServerCallableParts =
  | NamedRetainedServerCallableParts
  | InlineServerCallableParts;

export type ServerOperationCallableParts =
  | RetainedServerCallableParts
  | CompiledServerCallableParts;

export interface ActionDeclarationParts {
  readonly name: string;
  readonly call: NativeDataCall;
}

/**
 * Parameters, return type and Block body of a function-like node, or null when a part is
 * malformed: the parameter list is not a ParamList, the return type not a TypeAnn, or the body
 * not a Block.
 */
function serverCallableSignature(
  node: DeclNode & { readonly kind: (typeof FunctionLike.kinds)[number] },
): {
  readonly parameters: DeclNode;
  readonly result: DeclNode | undefined;
  readonly body: DeclNode;
} | null {
  const parameters: DeclNode | undefined = FunctionLike.params(node);
  const result: DeclNode | undefined = FunctionLike.returnType(node);
  const body: DeclNode | undefined = FunctionLike.body(node);
  if (
    parameters === undefined ||
    !ParamList.is(parameters) ||
    (result !== undefined && !TypeAnn.is(result)) ||
    body === undefined ||
    !Block.is(body)
  ) {
    return null;
  }
  return { parameters, result, body };
}

/** Structural projection over an already validated InlineServerCallableDecl. */
export function retainedServerCallableParts(node: DeclNode): RetainedServerCallableParts | null {
  if (InlineServerFunction.is(node)) {
    const signature = serverCallableSignature(node);
    return signature === null
      ? null
      : Object.freeze({
          form: "inline",
          name: INLINE_SERVER_FUNCTION_NAME,
          ...signature,
        });
  }
  if (!InlineServerCallableDecl.is(node)) return null;
  const name: string | undefined = InlineServerCallableDecl.name(node);
  const signature = serverCallableSignature(node);
  return name === undefined || signature === null
    ? null
    : Object.freeze({
        form: "named",
        name,
        ...signature,
      });
}

/** Structural projection over an already validated `FuncDecl[server]`. */
export function compiledServerCallableParts(node: DeclNode): CompiledServerCallableParts | null {
  const moduleExportCallable = serverModuleExportCallable(node);
  if (moduleExportCallable !== undefined && FunctionLike.is(moduleExportCallable)) {
    const name = declarationLocalNames(node)[0];
    const parameters: DeclNode | undefined = FunctionLike.params(moduleExportCallable);
    const result = FunctionLike.returnType(moduleExportCallable);
    const body: DeclNode | undefined = FunctionLike.body(moduleExportCallable);
    if (
      name === undefined ||
      parameters === undefined ||
      !ParamList.is(parameters) ||
      result === undefined ||
      body === undefined
    )
      return null;
    return Object.freeze({
      form: "module-export",
      name,
      parameters,
      result,
      body,
    });
  }
  if (isServerModuleExport(node) && VarDecl.is(node)) {
    const name = declarationLocalNames(node)[0];
    const contract = VarDecl.type(node);
    const initializer = VarDecl.init(node);
    if (name === undefined || contract === undefined || initializer === undefined) return null;
    return Object.freeze({
      form: "evaluated-module-export",
      name,
      contract,
      initializer,
    });
  }
  if (!isServerTierFunction(node) || !FuncDecl.is(node)) return null;
  const name: string | undefined = FuncDecl.name(node);
  const signature = serverCallableSignature(node);
  return name === undefined || signature === null
    ? null
    : Object.freeze({
        form: "compiled-named",
        name,
        ...signature,
      });
}

/**
 * Reconstruct marked inline sites from an admitted Module by ancestor path.
 * Identical bodies may share `declarationId`; owners/subjects stay distinct.
 *
 * A directive-function site's `ownerName` names it within its top-level owner (the statement's
 * first local name, or `<kind>@<statement index>` for an unnamed statement) without its node
 * path, so an unrelated edit inside the owner keeps it:
 * - the owner's own initializer (`const save = async () => { "use server"; … }` at top level):
 *   the owner alone, `save`;
 * - the direct initializer of a local `const`/`let` binding inside the owner: `App/save`; a later
 *   same-named bound site in that owner adds its ordinal among them in source order
 *   (`App/save#1`, `App/save#2`);
 * - any other site: `App#<n>`, its ordinal among the owner's unbound sites in source order.
 */
export function collectInlineServerFunctionSites(
  module: DeclNode,
  modulePath: string,
): readonly InlineServerFunctionSite[] {
  if (!Module.is(module)) return Object.freeze([]);
  const sites: InlineServerFunctionSite[] = [];
  /** Sites seen so far per key (`App/save` or unbound `App`): the next ordinal. */
  const ordinals = new Map<string, number>();
  const nextOrdinal = (key: string): number => {
    const ordinal = ordinals.get(key) ?? 0;
    ordinals.set(key, ordinal + 1);
    return ordinal;
  };
  const stack: Array<{
    readonly node: DeclNode;
    readonly nodePath: readonly number[];
    /** The local name this node directly initializes (`const <name> = node`). */
    readonly boundName?: string;
  }> = [];
  for (
    let statementIndex = Module.statementCount(module) - 1;
    statementIndex >= 0;
    statementIndex -= 1
  ) {
    stack.push({
      node: Module.statement(module, statementIndex),
      nodePath: [statementIndex],
    });
  }
  // Pre-order walk: sites are visited, and ordinals assigned, in source order.
  while (stack.length > 0) {
    const { node, nodePath, boundName } = stack.pop()!;
    if (InlineServerFunction.is(node)) {
      const topLevel = Module.statement(module, nodePath[0]!);
      const legacyOwner = legacyRouterOwner(topLevel, nodePath, node);
      let subject: InlineServerFunctionOccurrenceSubject;
      if (legacyOwner !== undefined) {
        subject = inlineServerFunctionOccurrenceSubject(modulePath, legacyOwner);
      } else {
        const owner = declarationLocalNames(topLevel)[0] ?? `${topLevel.kind}@${nodePath[0]}`;
        let ownerName: string;
        if (boundName !== undefined && nodePath.length === 2) ownerName = owner;
        else if (boundName !== undefined) {
          const ordinal = nextOrdinal(`${owner}/${boundName}`);
          ownerName = `${owner}/${boundName}${ordinal === 0 ? "" : `#${ordinal}`}`;
        } else ownerName = `${owner}#${nextOrdinal(owner)}`;
        subject = inlineServerFunctionOccurrenceSubject(
          modulePath,
          ownerName,
          INLINE_SERVER_DIRECTIVE_FUNCTION_SLOT,
        );
      }
      sites.push(
        Object.freeze({
          subject,
          nodePath: Object.freeze([...nodePath]),
          declarationId: node.id ?? "",
        }),
      );
    }
    const target: DeclNode | undefined = VarDecl.is(node) ? VarDecl.target(node) : undefined;
    // Runtime-analysis walk: an inline server function is a value, never below a type edge.
    for (let index = childCount(node) - 1; index >= 0; index -= 1) {
      if (!isRuntimeChild(node, index)) continue;
      stack.push({
        node: childAt(node, index),
        nodePath: [...nodePath, index],
        ...(index === VarDecl.slots.init && target !== undefined && Ident.is(target)
          ? { boundName: Ident.name(target) }
          : {}),
      });
    }
  }
  return Object.freeze(sites);
}

/**
 * The server action or query owning an inline function that is its call's first argument
 * (`nodePath` = [statement, call, argument]): the legacy occurrence subject.
 */
function legacyRouterOwner(
  topLevel: DeclNode,
  nodePath: readonly number[],
  node: DeclNode,
): string | undefined {
  if (!RouterServerActionDecl.is(topLevel) && !RouterServerQueryDecl.is(topLevel)) return undefined;
  const call: DeclNode | undefined = RouterDeclaration.call(topLevel);
  return nodePath.length === 3 &&
    nodePath[1] === RouterDeclaration.slots.call &&
    call !== undefined &&
    Call.is(call) &&
    Call.argCount(call) > 0 &&
    Call.arg(call, 0) === node
    ? RouterDeclaration.name(topLevel)
    : undefined;
}

/** Structural projection over an already validated RouterServerActionDecl. */
export function actionDeclarationParts(node: DeclNode): ActionDeclarationParts | null {
  if (!RouterServerActionDecl.is(node)) return null;
  const name: string | undefined = RouterServerActionDecl.name(node);
  const call: DeclNode | undefined = RouterServerActionDecl.call(node);
  if (name === undefined || call === undefined || !Call.is(call)) return null;
  return Object.freeze({ name, call });
}
