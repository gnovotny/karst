/**
 * Router action-use census.
 *
 * These rows are compiler evidence only. They correlate the native-fact view's resolved rows to
 * authenticated NF occurrences and exact printer markers; they never mint NF nodes, executable
 * action authority, ReleaseImage rows, or runtime submission state.
 *
 * The census reads NF and the native-fact view: calls, argument sites, action members and
 * references by occurrence, and each module's NF for parameter annotations, argument shapes,
 * `const` bindings, JSX `action`/`formaction` attributes, helper and factory transfer, and
 * `.clear()`/`.retry()`. It parses no source text. Authored positions in rows and refusals are the
 * spans normalization recorded for the occurrences (`nativeNearestSpanOfV1`).
 */
import { canonicalBytewiseCompare, hashCanonicalId } from "@karst/crypto";
import { workCount } from "@karst/crypto/work";
import {
  authoredUseMarkerForDeclaration,
  NormalizeError,
  nativeNearestSpanOfV1,
  nativeTargetPathV1,
  printTopLevelDeclWithSites,
  sameNativeTargetV1,
  sourceUseRowsV1,
  type NativeFactsViewV1,
  type NativeReferenceV1,
  type NativeTargetV1,
  type NormFile,
  type NormProject,
  type ProjectSource,
  type SourceUseProvenanceRow,
} from "@karst/nf-transform";
import {
  callParams,
  declarationLocalNames,
  forEachRuntimeChild,
  nativeDataDeclarationParts,
  nodeAtPath,
  projectPathSet,
  type DeclKey,
  type NormNode,
} from "@karst/nf-core";
import {
  Arrow,
  AsExpr,
  Attr,
  Await,
  Block,
  Call,
  ChainCall,
  ChainIndex,
  ChainMember,
  CollectionDecl,
  ComputedMethodProp,
  ComputedProp,
  Cond,
  DynamicImport,
  Element,
  FuncDecl,
  FunctionExpr,
  FunctionLike,
  Ident,
  Index,
  InlineServerFunction,
  Logical,
  Member,
  MethodProp,
  Module,
  New,
  NonNull,
  ObjectLit,
  OptionalChain,
  Param,
  ParamList,
  PatternParam,
  Prop,
  Return,
  RouterClientActionDecl,
  RouterServerActionDecl,
  Spread,
  StrLit,
  TemplateLit,
  TypeAnn,
  TypeRef,
  VarDecl,
} from "@karst/nf-core/nodes";
import type { PrintedAuthoredUseRecord, SlotId } from "@karst/atlas";

import { artifactFingerprint, encodedContractField } from "./artifact-fingerprint";
import { NATIVE_SOLID_DATA_COMPILE_CODE } from "./native-compile-provenance";
import type { NativeSourceLocation } from "./native-compile-provenance";
import { censusPartsFallbackV1, type ServerAnalysisFrameV1 } from "./server-analysis-retention";

const ACTION_ROOT_DOMAIN = "native-router-action-root-v1";
const ACTION_USE_DOMAIN = "native-router-action-use-v1";
const ACTION_OCCURRENCE_DOMAIN = "native-router-action-occurrence-v1";
const NATIVE_ROUTER_ACTION_FORM_CODE = "KST_ROUTER_FORM_BINDING_INVALID" as const;
const NATIVE_ROUTER_ACTION_TRANSFER_CODE = "KST_ACTION_TRANSFER_UNSUPPORTED" as const;

const ROUTER = "@solidjs/router";

const ACTION_USE_KINDS = [
  "call",
  "invoker",
  "bound",
  "form",
  "hook",
  "submissions",
  "submission-operation",
] as const;

export type RouterActionUseKind = (typeof ACTION_USE_KINDS)[number];
export type RouterActionParameterKind = "form-data" | "url-search-params" | "unknown";

export class NativeRouterActionCensusError extends Error {
  readonly code = NATIVE_SOLID_DATA_COMPILE_CODE;
  readonly fault = "system" as const;
  readonly params = Object.freeze({ reason: "source-correlation" as const });
  readonly repair = Object.freeze({
    id: "report-system-fault" as const,
    params: this.params,
  });

  constructor(detail: string) {
    super(`${NATIVE_SOLID_DATA_COMPILE_CODE}: native Router action-use census refused: ${detail}`);
    this.name = "NativeRouterActionCensusError";
  }
}

type RouterActionTransferRefusalReason =
  | "unsupported-transfer"
  | "ambiguous-origin"
  | "open-object"
  | "mutable-binding";

// The factory form carries one action only, so an ambiguous origin must not be steered toward it.
const TRANSFER_REPAIR_HINT: Readonly<Record<RouterActionTransferRefusalReason, string>> =
  Object.freeze({
    "unsupported-transfer":
      "Call the useAction invoker directly in the function that declares it, wrap the " +
      "call in a static-named closure property of a plain object literal (e.g. `{ run: (input) => " +
      "runArchive(input) }`), or pass it to a synchronous same-module function declaration whose body only " +
      "returns the callback that calls it",
    "ambiguous-origin":
      "One binding, parameter or member may carry only one managed action. Write one " +
      "handler per action and call each useAction invoker directly",
    "open-object":
      "Pass the invoker as a named member of a plain object literal, without spread, " +
      "computed names, methods or accessors",
    "mutable-binding":
      "Alias the action invoker or submissions value only through const bindings, or call " +
      "it directly",
  });

/**
 * Authored source the census cannot tie to exactly one action root. The
 * source is valid Solid; the author can rewrite it, so this is a user fault.
 * Lost NF or printer correlation stays `NativeRouterActionCensusError`.
 */
export class NativeRouterActionTransferError extends Error {
  readonly code = NATIVE_ROUTER_ACTION_TRANSFER_CODE;
  readonly fault = "user" as const;
  readonly detail: string;
  readonly params: Readonly<{
    reason: RouterActionTransferRefusalReason;
    path: string;
    start: number;
    end: number;
  }>;
  readonly repair: Readonly<{
    id: "call-action-invoker-directly";
    params: NativeRouterActionTransferError["params"];
  }>;

  constructor(input: {
    readonly reason: RouterActionTransferRefusalReason;
    readonly source: NativeSourceLocation;
    readonly detail: string;
    readonly position?: { readonly line: number; readonly column: number };
  }) {
    const params = freeze({
      reason: input.reason,
      path: input.source.path,
      start: input.source.start,
      end: input.source.end,
    });
    const where =
      input.position === undefined
        ? `${input.source.path}:${input.source.start}`
        : `${input.source.path}:${input.position.line}:${input.position.column}`;
    super(
      `${NATIVE_ROUTER_ACTION_TRANSFER_CODE}: ${input.detail} at ${where}. ${TRANSFER_REPAIR_HINT[input.reason]}`,
    );
    this.name = "NativeRouterActionTransferError";
    this.detail = input.detail;
    this.params = params;
    this.repair = freeze({ id: "call-action-invoker-directly", params });
  }
}

const FORM_METHOD_TEXT: Readonly<Record<RouterActionFormMethod, string>> = Object.freeze({
  post: '`method="post"`',
  get: '`method="get"`',
  other: "a method other than POST",
  absent: "no method attribute",
  dynamic: "a computed method",
});

function remainingText(remaining: readonly RouterActionParameterKind[]): string {
  if (remaining.length !== 1) return `${remaining.length} arguments`;
  return "one argument not typed `FormData` or `URLSearchParams`";
}

class NativeRouterActionFormError extends Error {
  readonly code = NATIVE_ROUTER_ACTION_FORM_CODE;
  readonly fault = "user" as const;
  readonly params: Readonly<{
    reason: "method" | "arguments";
    path: string;
    start: number;
    end: number;
    method: RouterActionFormMethod;
    eligibility: RouterActionFormEligibility;
  }>;
  readonly repair: Readonly<{
    id: "fix-router-action-form";
    params: NativeRouterActionFormError["params"];
  }>;

  /** The bound action's `action(...)` call and its parameters left after `.with`. */
  readonly action: NativeSourceLocation;
  readonly remaining: readonly RouterActionParameterKind[];

  constructor(input: {
    readonly reason: "method" | "arguments";
    readonly source: NativeSourceLocation;
    readonly method: RouterActionFormMethod;
    readonly eligibility: RouterActionFormEligibility;
    readonly action: NativeSourceLocation;
    readonly remaining: readonly RouterActionParameterKind[];
    readonly positions?: {
      readonly source: { readonly line: number; readonly column: number };
      readonly action: { readonly line: number; readonly column: number } | null;
    };
  }) {
    const params = freeze({
      reason: input.reason,
      path: input.source.path,
      start: input.source.start,
      end: input.source.end,
      method: input.method,
      eligibility: input.eligibility,
    });
    const at = (
      location: NativeSourceLocation,
      position: { readonly line: number; readonly column: number } | null | undefined,
    ): string =>
      position == null
        ? `${location.path}:${location.start}`
        : `${location.path}:${position.line}:${position.column}`;
    const form = at(input.source, input.positions?.source);
    const action = at(input.action, input.positions?.action);
    super(
      input.reason === "method"
        ? `${NATIVE_ROUTER_ACTION_FORM_CODE}: the form bound to a Router action at ${form} has ` +
            `${FORM_METHOD_TEXT[input.method]}; a Router form action needs the literal attribute ` +
            '`method="post"`'
        : `${NATIVE_ROUTER_ACTION_FORM_CODE}: the form at ${form} binds the Router action declared at ` +
            `${action}, whose function takes ${remainingText(input.remaining)} after any .with ` +
            "arguments; a form submit passes the action exactly one FormData. Give the server " +
            "function the single parameter `formData: FormData` and read each field with " +
            '`formData.get("<input name>")`, or drop the form\'s action attribute and call the ' +
            "useAction invoker with the field values from onSubmit",
    );
    this.name = "NativeRouterActionFormError";
    this.params = params;
    this.repair = freeze({ id: "fix-router-action-form", params });
    this.action = input.action;
    this.remaining = input.remaining;
  }
}

export interface RouterActionRoot {
  readonly actionRootId: string;
  /** The action declaration: its top-level statement's key and, when nested, its path within it. */
  readonly key: DeclKey;
  readonly within: readonly number[];
  readonly declarationKind: "RouterClientActionDecl" | "RouterServerActionDecl";
  readonly declarationId: string;
  readonly nfOccurrencePath: string;
  readonly parameters: readonly RouterActionParameterKind[];
}

export interface RouterActionLexicalOwner extends NativeSourceLocation {
  readonly kind: "module" | "function" | "component";
  readonly name: string | null;
}

interface RouterActionUseSiteCommon {
  readonly kind: RouterActionUseKind;
  readonly actionUseSiteId: string;
  readonly emissionOccurrenceId: string;
  readonly actionRootId: string;
  readonly actionRoot: NativeSourceLocation;
  readonly source: NativeSourceLocation;
  readonly lexicalOwner: RouterActionLexicalOwner | null;
  readonly ownerSlot: SlotId | null;
  readonly sourceUse: SourceUseProvenanceRow;
  readonly printed: PrintedAuthoredUseRecord;
}

export interface RouterActionCallUseSite extends RouterActionUseSiteCommon {
  readonly kind: "call";
  readonly invocation: "direct" | "imperative";
  readonly arguments: readonly NativeSourceLocation[];
  /** A single-root transfer to a closed helper; its generic call grants no root authority. */
  readonly delegation?: Readonly<{
    helper: NativeSourceLocation;
    parameterIndex: number;
    invocation: NativeSourceLocation;
    call: NativeSourceLocation;
    targetEmissionOccurrenceId: string;
  }>;
}

export interface RouterActionInvokerUseSite extends RouterActionUseSiteCommon {
  readonly kind: "invoker";
  readonly invocation: "imperative";
  readonly binding: NativeSourceLocation | null;
}

export interface RouterActionBoundUseSite extends RouterActionUseSiteCommon {
  readonly kind: "bound";
  readonly boundArguments: readonly NativeSourceLocation[];
  readonly remainingArguments: readonly RouterActionParameterKind[];
}

export type RouterActionFormMethod = "post" | "get" | "other" | "absent" | "dynamic";
export type RouterActionFormEligibility = "none" | "form-data" | "url-search-params" | "ineligible";

export interface RouterActionFormUseSite extends RouterActionUseSiteCommon {
  readonly kind: "form";
  readonly attribute: "action" | "formaction";
  readonly binding: NativeSourceLocation;
  readonly method: RouterActionFormMethod;
  readonly eligibility: RouterActionFormEligibility;
}

export interface RouterActionHookUseSite extends RouterActionUseSiteCommon {
  readonly kind: "hook";
  readonly member: "onSubmit" | "onSettled";
  readonly callback: NativeSourceLocation | null;
}

export interface RouterSubmissionsUseSite extends RouterActionUseSiteCommon {
  readonly kind: "submissions";
  readonly binding: NativeSourceLocation | null;
  readonly filter: NativeSourceLocation | null;
}

export interface RouterSubmissionOperationUseSite extends RouterActionUseSiteCommon {
  readonly kind: "submission-operation";
  readonly operation: "clear" | "retry";
  /** Exact authored lifecycle call; the retained NF occurrence is its receiver value. */
  readonly operationCall: NativeSourceLocation;
  readonly submissionsUseSiteId: string;
  readonly invocation: "lifecycle" | "retry";
}

export type RouterActionUseSite =
  | RouterActionCallUseSite
  | RouterActionInvokerUseSite
  | RouterActionBoundUseSite
  | RouterActionFormUseSite
  | RouterActionHookUseSite
  | RouterSubmissionsUseSite
  | RouterSubmissionOperationUseSite;

/** Minimal detached projection consumed by the emitter. */
export interface RouterActionEmissionUse {
  readonly emissionOccurrenceId: string;
  readonly actionUseSiteIds: readonly string[];
  readonly kinds: readonly (RouterActionUseKind | "delegation-target")[];
  readonly delegationTargetIds?: readonly string[];
  readonly ownerSlot: SlotId;
  readonly sourceUse: SourceUseProvenanceRow;
  readonly printed: PrintedAuthoredUseRecord;
  readonly expectedText: string;
}

/** Complete detached occurrence roster consumed by the client emitter. */
export interface RouterActionEmissionProjection {
  readonly occurrenceIds: readonly string[];
  readonly uses: readonly RouterActionEmissionUse[];
}

export interface NativeRouterActionCensus {
  readonly roots: readonly RouterActionRoot[];
  readonly uses: readonly RouterActionUseSite[];
  readonly emission: RouterActionEmissionProjection;
}

export interface DeriveNativeRouterActionCensusInput {
  /** Authored text of the project's modules; read only for line and column in refusals and reuse. */
  readonly sources: ProjectSource;
  /** A native-fact view reading `project`'s NF (the current version's, which may hold more modules). */
  readonly view: NativeFactsViewV1;
  readonly project: NormProject;
}

// ---------------------------------------------------------------------------------------------
// Occurrences, keys and spans

type Occ = readonly number[];

/** An authored occurrence: its module, NF occurrence, and recorded span. */
interface Site extends NativeSourceLocation {
  readonly occurrence: Occ;
}

/**
 * A TypeScript-shaped expression over NF: a node, or a proper prefix `base?.s0…s(upto-1)` of an
 * `OptionalChain`, which has no node of its own (TypeScript nests it as a call, member or element
 * access).
 */
interface Expr {
  readonly occurrence: Occ;
  readonly upto?: number;
}

/** A call expression: a `Call`, or a `ChainCall` segment with the chain prefix it calls. */
interface CallShape {
  readonly expr: Expr;
  /** The `Call` or `ChainCall` holding the authored call's source-use row. */
  readonly anchor: Occ;
  readonly callee: Expr;
  readonly args: readonly Occ[];
}

type Shape =
  | { readonly kind: "call"; readonly call: CallShape }
  | { readonly kind: "member"; readonly object: Expr; readonly name: string }
  | { readonly kind: "element"; readonly object: Expr; readonly index: Occ }
  | { readonly kind: "ident"; readonly name: string }
  | { readonly kind: "function" }
  | { readonly kind: "wrapper"; readonly operand: Expr }
  | { readonly kind: "opaque-call" }
  | { readonly kind: "other"; readonly node: NormNode | undefined };

interface ActionReference {
  readonly occurrence: Occ;
  readonly owner: Occ;
  readonly binding: NativeReferenceV1["binding"];
  readonly valueKey: string;
}

/** One module the census reads: its NF, recorded spans, and the syntax the rules walk. */
interface ActionModule {
  readonly path: string;
  readonly file: NormFile;
  readonly nf: NormNode;
  readonly source: string;
  readonly calls: readonly CallShape[];
  readonly callByAnchor: ReadonlyMap<string, CallShape>;
  readonly varDecls: readonly Occ[];
  readonly funcDecls: readonly Occ[];
  readonly attrs: readonly Occ[];
  /** Value `Ident` references in occurrence order. */
  readonly references: readonly ActionReference[];
}

const occurrenceText = (occurrence: Occ): string => occurrence.join(".");
const siteKey = (path: string, occurrence: Occ): string => `${path}\0${occurrenceText(occurrence)}`;
const exprId = (path: string, expr: Expr): string =>
  `${siteKey(path, expr.occurrence)}\0${expr.upto ?? ""}`;

function compareOccurrences(left: Occ, right: Occ): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.length - right.length;
}

function within(occurrence: Occ, ancestor: Occ): boolean {
  return (
    occurrence.length >= ancestor.length &&
    ancestor.every((step, index) => occurrence[index] === step)
  );
}

const sameOccurrence = (left: Occ, right: Occ): boolean =>
  left.length === right.length && left.every((step, index) => right[index] === step);

/** An injective key for a native target. */
function targetKey(target: NativeTargetV1): string {
  switch (target.kind) {
    case "package":
      return JSON.stringify(["package", target.package, target.export]);
    case "decl":
      return JSON.stringify(["decl", target.key.modulePath, target.key.localName, target.within]);
    case "site":
      return JSON.stringify(["site", target.path, target.occurrence]);
    case "binding":
      return JSON.stringify([
        "binding",
        target.path,
        target.binding.scope,
        target.binding.binder,
        target.binding.name,
      ]);
    default:
      return "unresolved";
  }
}

function freeze<T extends object>(value: T): T {
  return Object.freeze(value);
}

function location(site: NativeSourceLocation): NativeSourceLocation {
  return freeze({ path: site.path, start: site.start, end: site.end });
}

function compareLocations(left: NativeSourceLocation, right: NativeSourceLocation): number {
  return (
    canonicalBytewiseCompare(left.path, right.path) ||
    left.start - right.start ||
    left.end - right.end
  );
}

function printedOffset(source: string, line: number, column: number): number | undefined {
  let offset = 0;
  for (let current = 1; current < line; current += 1) {
    const next = source.indexOf("\n", offset);
    if (next < 0) return undefined;
    offset = next + 1;
  }
  const absolute = offset + column - 1;
  return absolute <= source.length ? absolute : undefined;
}

function exactPrintedText(
  source: string,
  record: PrintedAuthoredUseRecord,
  occurrenceId: string,
): string {
  const start = printedOffset(source, record.startLine, record.startColumn);
  const end = printedOffset(source, record.endLine, record.endColumn);
  if (start === undefined || end === undefined || start >= end) {
    return refuse(`action occurrence ${occurrenceId} has malformed printed coordinates`);
  }
  return source.slice(start, end);
}

function refuse(detail: string): never {
  throw new NativeRouterActionCensusError(detail);
}

function refuseTransfer(
  reason: RouterActionTransferRefusalReason,
  source: NativeSourceLocation,
  detail: string,
): never {
  throw new NativeRouterActionTransferError({ reason, source: location(source), detail });
}

/** One-based line and column of `offset` (TypeScript's line breaks). */
export function nativeSourceLineAndColumnV1(
  source: string,
  offset: number,
): { readonly line: number; readonly column: number } {
  let line = 1;
  let lineStart = 0;
  for (let index = 0; index < offset && index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    if (code === 13 && source.charCodeAt(index + 1) === 10) index += 1;
    if (code === 10 || code === 13 || code === 0x2028 || code === 0x2029) {
      line += 1;
      lineStart = index + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

// ---------------------------------------------------------------------------------------------
// The census context: the view, the project's NF and the modules the rules read

class ActionCensusContext {
  readonly #targetKeys = new Map<string, string>();
  readonly #modules = new Map<string, ActionModule>();
  readonly #provenance = new Map<string, ReadonlyMap<string, SourceUseProvenanceRow>>();
  /** Project files by path, indexed once; a path listed twice maps to null. */
  #files: Map<string, NormFile | null> | undefined;

  constructor(
    readonly view: NativeFactsViewV1,
    readonly project: NormProject,
    readonly sources: ProjectSource,
    readonly paths: readonly string[],
  ) {}

  file(path: string): NormFile {
    if (this.#files === undefined) {
      this.#files = new Map();
      for (const file of this.project.files)
        this.#files.set(file.path, this.#files.has(file.path) ? null : file);
    }
    const file = this.#files.get(path);
    if (file === undefined || file === null)
      refuse(`source module ${JSON.stringify(path)} is not unique`);
    return file;
  }

  module(path: string): ActionModule {
    let module = this.#modules.get(path);
    if (module === undefined) {
      module = this.#build(path);
      this.#modules.set(path, module);
    }
    return module;
  }

  /** The key of the native target naming the node at `occurrence` of `path`. */
  targetKeyAt(path: string, occurrence: Occ): string {
    const id = siteKey(path, occurrence);
    let key = this.#targetKeys.get(id);
    if (key === undefined) {
      key = targetKey(this.view.targetAt(path, occurrence));
      this.#targetKeys.set(id, key);
    }
    return key;
  }

  /** The source-use row of the authored call or value at `occurrence`. */
  provenance(
    path: string,
    occurrence: Occ,
    role: "call" | "value",
  ): SourceUseProvenanceRow | undefined {
    let rows = this.#provenance.get(path);
    if (rows === undefined) {
      const file = this.file(path);
      const issued = sourceUseRowsV1(file);
      if (issued === null) {
        throw new NormalizeError(
          "KST_INTERNAL_FAULT",
          `source-use provenance is not authenticated for ${file.path}`,
          {
            id: "report-system-fault",
            params: { reason: "unauthenticated-source-use-provenance", path: file.path },
          },
          { fault: "system" },
        );
      }
      rows = new Map(issued.map((row) => [`${row.occurrencePath}\0${row.role}`, row] as const));
      this.#provenance.set(path, rows);
    }
    return rows.get(`root${occurrence.map((step) => `.${step}`).join("")}\0${role}`);
  }

  #build(path: string): ActionModule {
    const file = this.file(path);
    const viewed = this.view.moduleAt(path);
    if (viewed === undefined || viewed.id !== file.nf.id)
      refuse(`native fact view of ${JSON.stringify(path)} is not the project's NF`);
    const source = this.sources.find((row) => row.path === path)?.source;
    if (source === undefined) refuse(`source module ${JSON.stringify(path)} has no authored text`);
    const calls: CallShape[] = [];
    const varDecls: Occ[] = [];
    const funcDecls: Occ[] = [];
    const attrs: Occ[] = [];
    const walk = (node: NormNode, occurrence: Occ): void => {
      if (Call.is(node)) {
        calls.push(
          freeze({
            expr: freeze({ occurrence }),
            anchor: occurrence,
            callee: freeze({ occurrence: freeze([...occurrence, Call.slots.callee]) }),
            args: freeze(
              Call.args(node).map((_, index) => freeze([...occurrence, Call.argSlot(node, index)])),
            ),
          }),
        );
      } else if (OptionalChain.is(node)) {
        const count = OptionalChain.segmentCount(node);
        for (let index = 0; index < count; index += 1) {
          const segment = OptionalChain.segment(node, index);
          if (!ChainCall.is(segment)) continue;
          const anchor = freeze([...occurrence, 1 + index]);
          calls.push(
            freeze({
              expr: chainPrefix(occurrence, count, index + 1),
              anchor,
              callee: chainPrefix(occurrence, count, index),
              args: freeze(
                ChainCall.args(segment).map((_, arg) =>
                  freeze([...anchor, ChainCall.argSlot(segment, arg)]),
                ),
              ),
            }),
          );
        }
      } else if (VarDecl.is(node)) {
        varDecls.push(occurrence);
      } else if (FuncDecl.is(node)) {
        funcDecls.push(occurrence);
      } else if (Element.is(node)) {
        Element.attrs(node).forEach((attr, index) => {
          if (Attr.is(attr)) attrs.push(freeze([...occurrence, ...Element.attrPath(node, index)]));
        });
      }
      forEachRuntimeChild(node, (child, index) => walk(child, freeze([...occurrence, index])));
    };
    walk(file.nf, freeze([]));
    const references = this.view
      .references(path)
      .filter((row) => row.form === "ident" && row.value.kind !== "unresolved")
      .map((row): ActionReference =>
        freeze({
          occurrence: row.occurrence,
          owner: row.owner,
          binding: row.binding,
          valueKey: targetKey(row.value),
        }),
      )
      .sort((left, right) => compareOccurrences(left.occurrence, right.occurrence));
    return freeze({
      path,
      file,
      nf: file.nf,
      source,
      calls: freeze(calls),
      callByAnchor: new Map(calls.map((call) => [occurrenceText(call.anchor), call] as const)),
      varDecls: freeze(varDecls),
      funcDecls: freeze(funcDecls),
      attrs: freeze(attrs),
      references: freeze(references),
    });
  }

  // ---- expressions

  node(module: ActionModule, occurrence: Occ): NormNode | undefined {
    return nodeAtPath(module.nf, occurrence);
  }

  shape(module: ActionModule, expr: Expr): Shape {
    if (expr.upto !== undefined) return this.#chainShape(module, expr.occurrence, expr.upto);
    const node = this.node(module, expr.occurrence);
    const at = expr.occurrence;
    if (node === undefined) return { kind: "other", node };
    if (OptionalChain.is(node))
      return this.#chainShape(module, at, OptionalChain.segmentCount(node));
    if (Call.is(node)) return { kind: "call", call: this.#callAt(module, at) };
    if (Member.is(node))
      return {
        kind: "member",
        object: { occurrence: [...at, Member.slots.object] },
        name: Member.name(node),
      };
    if (Index.is(node)) {
      return {
        kind: "element",
        object: { occurrence: [...at, Index.slots.object] },
        index: [...at, Index.slots.index],
      };
    }
    if (Ident.is(node)) return { kind: "ident", name: Ident.name(node) };
    if (Arrow.is(node) || InlineServerFunction.is(node)) return { kind: "function" };
    // A method's function is the method declaration, which TypeScript walks as a node of its own.
    if (FunctionExpr.is(node)) {
      const parent = this.node(module, at.slice(0, -1));
      return parent !== undefined && (MethodProp.is(parent) || ComputedMethodProp.is(parent))
        ? { kind: "other", node }
        : { kind: "function" };
    }
    if (AsExpr.is(node))
      return { kind: "wrapper", operand: { occurrence: [...at, AsExpr.slots.operand] } };
    if (NonNull.is(node))
      return { kind: "wrapper", operand: { occurrence: [...at, NonNull.slots.operand] } };
    if (DynamicImport.is(node) || CollectionDecl.is(node)) return { kind: "opaque-call" };
    return { kind: "other", node };
  }

  #chainShape(module: ActionModule, chain: Occ, upto: number): Shape {
    const node = this.node(module, chain);
    if (node === undefined || !OptionalChain.is(node)) return { kind: "other", node: undefined };
    const count = OptionalChain.segmentCount(node);
    const segment = OptionalChain.segment(node, upto - 1);
    const object = chainPrefix(chain, count, upto - 1);
    if (ChainCall.is(segment))
      return { kind: "call", call: this.#callAt(module, [...chain, upto]) };
    if (ChainMember.is(segment)) return { kind: "member", object, name: ChainMember.name(segment) };
    return { kind: "element", object, index: [...chain, upto, ChainIndex.slots.index] };
  }

  #callAt(module: ActionModule, anchor: Occ): CallShape {
    return (
      module.callByAnchor.get(occurrenceText(anchor)) ??
      refuse(`call at ${module.path}:${occurrenceText(anchor)} is not indexed`)
    );
  }

  /** TypeScript's `unwrap`: `as` and `!` looked through (NF keeps no parentheses). */
  unwrap(module: ActionModule, expr: Expr): Expr {
    let current = expr;
    for (;;) {
      const shape = this.shape(module, current);
      if (shape.kind !== "wrapper") return current;
      current = shape.operand;
    }
  }

  /** The origin key of an expression: its native target key; a chain prefix is never an origin. */
  key(module: ActionModule, expr: Expr): string {
    return expr.upto === undefined
      ? this.targetKeyAt(module.path, expr.occurrence)
      : `prefix\0${exprId(module.path, expr)}`;
  }

  span(module: ActionModule, expr: Expr): NativeSourceLocation {
    if (expr.upto === undefined) return this.spanAt(module, expr.occurrence);
    const segment = [...expr.occurrence, expr.upto];
    const end = this.spanAt(module, segment);
    const node = this.node(module, segment);
    // A chain call's source-use row spans the whole authored call expression.
    if (node !== undefined && ChainCall.is(node)) return end;
    const start = this.spanAt(module, [...expr.occurrence, OptionalChain.slots.base]);
    return freeze({ path: module.path, start: start.start, end: end.end });
  }

  /** The recorded span of `occurrence`, else of its nearest ancestor with one. */
  spanAt(module: ActionModule, occurrence: Occ): NativeSourceLocation {
    const span = nativeNearestSpanOfV1(module.file, occurrence);
    return freeze({
      path: module.path,
      start: span?.start ?? 0,
      end: span?.end ?? module.source.length,
    });
  }

  site(module: ActionModule, occurrence: Occ): Site {
    return freeze({ ...this.spanAt(module, occurrence), occurrence });
  }

  /** Value references inside `expr`, in occurrence order. */
  referencesIn(module: ActionModule, expr: Expr): readonly ActionReference[] {
    const at = expr.occurrence;
    const rows = module.references;
    let low = 0;
    let high = rows.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (compareOccurrences(rows[middle]!.occurrence, at) < 0) low = middle + 1;
      else high = middle;
    }
    const out: ActionReference[] = [];
    for (let index = low; index < rows.length && within(rows[index]!.occurrence, at); index += 1) {
      const row = rows[index]!;
      if (expr.upto === undefined || row.occurrence[at.length]! <= expr.upto) out.push(row);
    }
    return out;
  }

  isConditional(module: ActionModule, occurrence: Occ): boolean {
    const node = this.node(module, occurrence);
    return node !== undefined && (Cond.is(node) || Logical.is(node));
  }

  /** The call whose callee is exactly `expr` (`f(…)`, `f?.(…)`). */
  callWithCallee(module: ActionModule, expr: Expr): CallShape | undefined {
    if (expr.upto !== undefined) {
      const chain = this.node(module, expr.occurrence);
      if (
        chain === undefined ||
        !OptionalChain.is(chain) ||
        expr.upto >= OptionalChain.segmentCount(chain)
      )
        return undefined;
      return ChainCall.is(OptionalChain.segment(chain, expr.upto))
        ? module.callByAnchor.get(occurrenceText([...expr.occurrence, expr.upto + 1]))
        : undefined;
    }
    const at = expr.occurrence;
    if (at.length === 0) return undefined;
    const parentAt = at.slice(0, -1);
    const parent = this.node(module, parentAt);
    const slot = at.at(-1);
    if (parent !== undefined && Call.is(parent) && slot === Call.slots.callee)
      return module.callByAnchor.get(occurrenceText(parentAt));
    if (
      parent !== undefined &&
      OptionalChain.is(parent) &&
      slot === OptionalChain.slots.base &&
      ChainCall.is(OptionalChain.segment(parent, 0))
    ) {
      return module.callByAnchor.get(occurrenceText([...parentAt, 1]));
    }
    return undefined;
  }

  /** The member access `expr.name` whose object is exactly `expr`. */
  memberOf(
    module: ActionModule,
    expr: Expr,
  ): { readonly member: Expr; readonly name: string } | undefined {
    if (expr.upto !== undefined) {
      const chain = this.node(module, expr.occurrence);
      if (
        chain === undefined ||
        !OptionalChain.is(chain) ||
        expr.upto >= OptionalChain.segmentCount(chain)
      )
        return undefined;
      const segment = OptionalChain.segment(chain, expr.upto);
      return ChainMember.is(segment)
        ? {
            member: chainPrefix(expr.occurrence, OptionalChain.segmentCount(chain), expr.upto + 1),
            name: ChainMember.name(segment),
          }
        : undefined;
    }
    const at = expr.occurrence;
    if (at.length === 0) return undefined;
    const parentAt = at.slice(0, -1);
    const parent = this.node(module, parentAt);
    const slot = at.at(-1);
    if (parent !== undefined && Member.is(parent) && slot === Member.slots.object) {
      return { member: { occurrence: parentAt }, name: Member.name(parent) };
    }
    if (parent !== undefined && OptionalChain.is(parent) && slot === OptionalChain.slots.base) {
      const segment = OptionalChain.segment(parent, 0);
      return ChainMember.is(segment)
        ? {
            member: chainPrefix(parentAt, OptionalChain.segmentCount(parent), 1),
            name: ChainMember.name(segment),
          }
        : undefined;
    }
    return undefined;
  }

  /** The span of the binder (a name or a destructuring pattern) of the `VarDecl` at `declaration`. */
  binderSpan(module: ActionModule, declaration: Occ): NativeSourceLocation {
    const node = this.node(module, declaration);
    return node !== undefined && VarDecl.is(node)
      ? this.spanAt(module, [...declaration, VarDecl.slots.target])
      : this.spanAt(module, declaration);
  }

  /** The `VarDecl` whose whole initializer (through `as`/`!`) is the call at `expr`. */
  bindingDeclaration(module: ActionModule, expr: Expr): Occ | undefined {
    if (expr.upto !== undefined) return undefined;
    let at = expr.occurrence;
    for (;;) {
      if (at.length === 0) return undefined;
      const parentAt = at.slice(0, -1);
      const parent = this.node(module, parentAt);
      const slot = at.at(-1);
      if (
        parent !== undefined &&
        (AsExpr.is(parent) || NonNull.is(parent)) &&
        slot === AsExpr.slots.operand
      ) {
        at = parentAt;
        continue;
      }
      return parent !== undefined && VarDecl.is(parent) && slot === VarDecl.slots.init
        ? parentAt
        : undefined;
    }
  }

  /** The node and occurrence a native target names, when it is in the project. */
  targetNode(
    target: NativeTargetV1,
  ): { readonly path: string; readonly occurrence: Occ; readonly node: NormNode } | undefined {
    if (target.kind === "site") {
      const module = this.view.moduleAt(target.path);
      const node = module === undefined ? undefined : nodeAtPath(module, target.occurrence);
      return node === undefined
        ? undefined
        : { path: target.path, occurrence: target.occurrence, node };
    }
    if (target.kind !== "decl") return undefined;
    const module = this.view.moduleAt(target.key.modulePath);
    if (module === undefined || !Module.is(module)) return undefined;
    const statements = Module.statements(module);
    const index = statements.findIndex((statement) =>
      declarationLocalNames(statement).includes(target.key.localName),
    );
    if (index < 0) return undefined;
    const occurrence = [index, ...target.within];
    const node = nodeAtPath(module, occurrence);
    return node === undefined ? undefined : { path: target.key.modulePath, occurrence, node };
  }
}

function chainPrefix(chain: Occ, count: number, upto: number): Expr {
  if (upto === 0) return freeze({ occurrence: freeze([...chain, OptionalChain.slots.base]) });
  return upto === count ? freeze({ occurrence: chain }) : freeze({ occurrence: chain, upto });
}

// ---------------------------------------------------------------------------------------------
// Roots

interface PendingCommon {
  readonly kind: RouterActionUseKind;
  readonly root: RouterActionRoot;
  readonly rootKey: string;
  /** The root's authored `action(...)` call (diagnostic location). */
  readonly rootLocation: NativeSourceLocation;
  /** Full authored semantic use. */
  readonly source: Site;
  /** Exact retained NF occurrence when the full use has no corresponding node. */
  readonly occurrenceSource?: Site;
  readonly role: "call" | "value";
  readonly lexicalOwner: RouterActionLexicalOwner | null;
  readonly data: Readonly<Record<string, unknown>>;
  /** `data` with each authored location as its occurrence: the use's identity. */
  readonly dataKey: Readonly<Record<string, unknown>>;
  readonly operationSourceKey?: string;
  readonly delegation?: Readonly<{
    helper: Site;
    parameterIndex: number;
    invocation: Site;
    call: Site;
  }>;
}

interface ExactOccurrence {
  readonly file: NormFile;
  readonly row: SourceUseProvenanceRow;
  readonly declaration: NormNode;
  readonly declarationPath: string;
}

interface PendingResolved extends PendingCommon {
  readonly actionUseSiteId: string;
  readonly emissionOccurrenceId: string;
  readonly occurrence: ExactOccurrence;
}

interface RootEntry {
  readonly root: RouterActionRoot;
  readonly key: string;
  /** The authored `action(...)` call (diagnostic location). */
  readonly location: NativeSourceLocation;
}

const siteData = (site: Site | null): NativeSourceLocation | null =>
  site === null ? null : location(site);
const siteDataKey = (site: Site | null): string | null =>
  site === null ? null : siteKey(site.path, site.occurrence);

function parameterKind(parameter: NormNode): RouterActionParameterKind {
  const annotation = Param.is(parameter)
    ? Param.type(parameter)
    : PatternParam.is(parameter)
      ? PatternParam.type(parameter)
      : undefined;
  const type =
    annotation === undefined || !TypeAnn.is(annotation) ? undefined : TypeAnn.type(annotation);
  if (
    type !== undefined &&
    TypeRef.is(type) &&
    TypeRef.segmentCount(type) === 1 &&
    TypeRef.argCount(type) === 0
  ) {
    const name = TypeRef.segment(type, 0);
    if (name === "FormData") return "form-data";
    if (name === "URLSearchParams") return "url-search-params";
  }
  return "unknown";
}

/** The parameters of `node` by argument index: a `this` parameter takes none (`callParams`). */
function parametersOf(node: NormNode | undefined): readonly NormNode[] {
  if (node === undefined || !FunctionLike.is(node)) return [];
  const params = FunctionLike.params(node);
  return ParamList.is(params) ? callParams(params) : [];
}

function actionParameters(
  context: ActionCensusContext,
  path: string,
  call: Occ,
): readonly RouterActionParameterKind[] {
  const argument = context.view
    .argumentSites(path)
    .find(
      (row) => row.role === "server-callable" && row.index === 0 && sameOccurrence(row.call, call),
    );
  if (argument === undefined) return Object.freeze([]);
  const target = context.targetNode(argument.target);
  let fn = target?.node;
  // A `const` declaration names its initializer's function.
  if (
    target !== undefined &&
    fn !== undefined &&
    VarDecl.is(fn) &&
    VarDecl.init(fn) !== undefined
  ) {
    const owner = context.module(target.path);
    fn = context.node(
      owner,
      context.unwrap(owner, { occurrence: [...target.occurrence, VarDecl.slots.init] }).occurrence,
    );
  }
  return Object.freeze(parametersOf(fn).map(parameterKind));
}

async function actionRoots(context: ActionCensusContext): Promise<readonly RootEntry[]> {
  const roots: RootEntry[] = [];
  for (const path of context.paths) {
    for (const call of context.view.calls(path)) {
      if (
        call.native?.kind !== "native" ||
        call.native.package !== ROUTER ||
        call.native.export !== "action" ||
        !call.native.declaration
      )
        continue;
      const module = context.module(path);
      const node = context.node(module, call.occurrence);
      const row = context.provenance(path, call.occurrence, "call");
      if (node === undefined || !Call.is(node) || row === undefined) {
        refuse(`lost-reference at ${path}:${occurrenceText(call.occurrence)}`);
      }
      let declaration: NormNode | undefined;
      let declarationAt: Occ = [];
      for (let length = call.occurrence.length - 1; length >= 1; length -= 1) {
        const candidate = context.node(module, call.occurrence.slice(0, length));
        if (
          (candidate?.kind === "RouterClientActionDecl" ||
            candidate?.kind === "RouterServerActionDecl") &&
          nativeDataDeclarationParts(candidate)?.call === node
        ) {
          declaration = candidate;
          declarationAt = call.occurrence.slice(0, length);
          break;
        }
      }
      if (
        declaration === undefined ||
        (!RouterClientActionDecl.is(declaration) && !RouterServerActionDecl.is(declaration))
      ) {
        refuse(`action root at ${path}:${row.start} is not the exact native NF declaration`);
      }
      const target = context.view.targetAt(path, declarationAt);
      if (target.kind !== "decl")
        refuse(`action root at ${path}:${row.start} has no declaration key`);
      roots.push(
        freeze({
          key: targetKey(target),
          location: freeze({ path, start: row.start, end: row.end }),
          root: freeze({
            actionRootId: await artifactFingerprint(ACTION_ROOT_DOMAIN, [
              declaration.id,
              target.key.modulePath,
              target.key.localName,
              occurrenceText(target.within),
            ]),
            key: target.key,
            within: target.within,
            declarationKind: declaration.kind,
            declarationId: declaration.id,
            nfOccurrencePath: row.occurrencePath,
            parameters: actionParameters(context, path, call.occurrence),
          }),
        }),
      );
    }
  }
  roots.sort((left, right) => compareLocations(left.location, right.location));
  return Object.freeze(roots);
}

function exactRoot(
  roots: readonly RootEntry[],
  key: string,
  source: NativeSourceLocation,
): RootEntry {
  const rows = roots.filter((root) => root.key === key);
  if (rows.length !== 1)
    refuse(
      `${rows.length === 0 ? "lost" : "ambiguous"} action root at ${source.path}:${source.start}`,
    );
  return rows[0]!;
}

function lexicalOwner(
  context: ActionCensusContext,
  module: ActionModule,
  owner: Occ,
): RouterActionLexicalOwner {
  const row = context.view
    .owners(module.path)
    .find((candidate) => sameOccurrence(candidate.occurrence, owner));
  const span =
    owner.length === 0
      ? freeze({ path: module.path, start: 0, end: module.source.length })
      : context.spanAt(module, owner);
  return freeze({ ...span, kind: row?.kind ?? "module", name: row?.name ?? null });
}

function ownerFor(
  context: ActionCensusContext,
  module: ActionModule,
  occurrence: Occ,
): RouterActionLexicalOwner {
  return lexicalOwner(context, module, context.view.ownerOf(module.path, occurrence));
}

function remainingArguments(
  root: RouterActionRoot,
  boundCount: number,
): readonly RouterActionParameterKind[] {
  return Object.freeze(root.parameters.slice(boundCount));
}

function formEligibility(
  remaining: readonly RouterActionParameterKind[],
): RouterActionFormEligibility {
  if (remaining.length === 0) return "none";
  if (remaining.length !== 1) return "ineligible";
  return remaining[0] === "form-data"
    ? "form-data"
    : remaining[0] === "url-search-params"
      ? "url-search-params"
      : "ineligible";
}

function staticString(
  context: ActionCensusContext,
  module: ActionModule,
  occurrence: Occ,
): string | null {
  const node = context.node(module, context.unwrap(module, { occurrence }).occurrence);
  if (node === undefined) return null;
  if (StrLit.is(node)) return StrLit.value(node);
  return TemplateLit.is(node) && TemplateLit.substitutionCount(node) === 0
    ? TemplateLit.quasi(node, 0)
    : null;
}

function staticMethod(
  context: ActionCensusContext,
  module: ActionModule,
  attribute: Occ,
  name: string,
): RouterActionFormMethod {
  const element = context.node(module, attribute.slice(0, -2));
  if (element === undefined || !Element.is(element)) return "absent";
  const wanted = name === "formaction" ? "formmethod" : "method";
  const index = Element.attrs(element).findIndex(
    (row) => Attr.is(row) && Attr.name(row).toLowerCase() === wanted,
  );
  if (index < 0) return "absent";
  const value = staticString(context, module, [
    ...attribute.slice(0, -2),
    ...Element.attrPath(element, index),
    Attr.slots.value,
  ]);
  if (value === null) return "dynamic";
  const normalized = value.toLowerCase();
  return normalized === "post" ? "post" : normalized === "get" ? "get" : "other";
}

/** `.with` / `.onSubmit` / `.onSettled` rows of `path` inside `ancestor`. */
function memberCallsInside(
  context: ActionCensusContext,
  path: string,
  ancestor: Expr,
  member?: "with" | "onSubmit" | "onSettled",
): readonly { readonly occurrence: Occ; readonly member: string; readonly key: string }[] {
  return context.view
    .actionMembers(path)
    .filter(
      (row) =>
        insideExpr(row.occurrence, ancestor) && (member === undefined || row.member === member),
    )
    .map((row) => ({ occurrence: row.occurrence, member: row.member, key: targetKey(row.target) }));
}

/** Whether `occurrence` lies inside `expr`; a chain prefix holds its base and segments up to `upto`. */
function insideExpr(occurrence: Occ, expr: Expr): boolean {
  return (
    within(occurrence, expr.occurrence) &&
    (expr.upto === undefined ||
      (occurrence.length > expr.occurrence.length &&
        occurrence[expr.occurrence.length]! <= expr.upto))
  );
}

/**
 * The call an action member row names (the view's call convention): a `Call`, an `OptionalChain`
 * ending in a call, or an inner `ChainCall` segment. Undefined for an uncalled member.
 */
function memberCallOf(
  context: ActionCensusContext,
  module: ActionModule,
  occurrence: Occ,
): CallShape | undefined {
  const node = context.node(module, occurrence);
  if (node === undefined) return undefined;
  if (OptionalChain.is(node)) {
    const count = OptionalChain.segmentCount(node);
    return ChainCall.is(OptionalChain.segment(node, count - 1))
      ? module.callByAnchor.get(occurrenceText([...occurrence, count]))
      : undefined;
  }
  return Call.is(node) || ChainCall.is(node)
    ? module.callByAnchor.get(occurrenceText(occurrence))
    : undefined;
}

function callForMember(
  context: ActionCensusContext,
  module: ActionModule,
  occurrence: Occ,
): CallShape {
  const call = memberCallOf(context, module, occurrence);
  if (call === undefined) {
    refuse(
      `call fact at ${module.path}:${context.spanAt(module, occurrence).start} has no exact source call`,
    );
  }
  return call;
}

function actionRootReference(
  context: ActionCensusContext,
  module: ActionModule,
  ancestor: Expr,
  root: RootEntry,
): Site {
  const rows = context.referencesIn(module, ancestor).filter((row) => row.valueKey === root.key);
  if (rows.length !== 1) {
    refuse(
      `${rows.length === 0 ? "lost" : "ambiguous"} action reference at ${module.path}:${context.spanAt(module, ancestor.occurrence).start}`,
    );
  }
  return context.site(module, rows[0]!.occurrence);
}

function formBinding(
  context: ActionCensusContext,
  roots: readonly RootEntry[],
  module: ActionModule,
  attribute: Occ,
): {
  readonly root: RootEntry;
  readonly source: Site;
  readonly occurrenceSource: Site;
  readonly bound: number;
} | null {
  const expression = context.unwrap(module, { occurrence: [...attribute, Attr.slots.value] });
  if (expression.upto !== undefined) return null;
  const source = context.site(module, expression.occurrence);
  const memberRows = memberCallsInside(context, module.path, expression, "with");
  const rootKeys = new Set(memberRows.map((row) => row.key));
  const rootKeySet = new Set(roots.map((root) => root.key));
  const valueRows = context
    .referencesIn(module, expression)
    .filter((row) => rootKeySet.has(row.valueKey));
  for (const row of valueRows) rootKeys.add(row.valueKey);
  if (rootKeys.size === 0) return null;
  if (rootKeys.size !== 1)
    refuseTransfer(
      "ambiguous-origin",
      source,
      "form action binding selects between more than one managed action",
    );
  const rootKey = [...rootKeys][0]!;
  const root =
    roots.find((candidate) => candidate.key === rootKey) ??
    refuse(`lost action root at ${module.path}:${source.start}`);
  const outerWith = memberRows
    .filter((row) => row.key === rootKey)
    .sort((left, right) => left.occurrence.length - right.occurrence.length)[0];
  if (outerWith !== undefined) {
    const outer = callForMember(context, module, outerWith.occurrence);
    const bound = memberRows
      .filter((row) => insideExpr(row.occurrence, outer.expr))
      .reduce(
        (count, row) => count + callForMember(context, module, row.occurrence).args.length,
        0,
      );
    return {
      root,
      source,
      occurrenceSource: actionRootReference(context, module, outer.expr, root),
      bound,
    };
  }
  const exactValues = valueRows
    .filter((row) => row.valueKey === rootKey)
    .map((row) => context.site(module, row.occurrence))
    .sort(compareLocations);
  if (exactValues.length === 0) return null;
  return { root, source, occurrenceSource: exactValues[0]!, bound: 0 };
}

// ---------------------------------------------------------------------------------------------
// Origins: which managed action root a value carries

type Origins = Map<string, string>;

class OriginRules {
  constructor(private readonly context: ActionCensusContext) {}

  originReference(
    module: ActionModule,
    expr: Expr,
    origins: ReadonlyMap<string, string>,
  ): { readonly origin: string; readonly reference: Site } | undefined {
    const found = this.context
      .referencesIn(module, expr)
      .map((reference) => ({ reference, origin: origins.get(reference.valueKey) }))
      .filter(
        (row): row is { readonly reference: ActionReference; readonly origin: string } =>
          row.origin !== undefined,
      );
    if (new Set(found.map((row) => row.origin)).size > 1) {
      refuseTransfer(
        "ambiguous-origin",
        this.context.span(module, expr),
        "managed action value has more than one possible action root",
      );
    }
    const first = found
      .map((row) => ({
        origin: row.origin,
        reference: this.context.site(module, row.reference.occurrence),
      }))
      .sort((left, right) => compareLocations(left.reference, right.reference))[0];
    return first;
  }

  originsInside(
    module: ActionModule,
    expr: Expr,
    origins: ReadonlyMap<string, string>,
  ): readonly string[] {
    const found = new Set<string>();
    const direct = origins.get(this.context.key(module, expr));
    if (direct !== undefined) found.add(direct);
    for (const reference of this.context.referencesIn(module, expr)) {
      const origin = origins.get(reference.valueKey);
      if (origin !== undefined) found.add(origin);
    }
    return Object.freeze([...found]);
  }

  /**
   * Calls produce result data, including within conditional/container expressions.
   * Only admitted constructor calls produce invokers. Every call's arguments and
   * exact invocation occurrence are checked separately by the complete census.
   * Preserve the existing closure-transfer checks rather than treating captures
   * as result data; the owning object/factory rules classify those closures.
   */
  valueOriginsInside(
    module: ActionModule,
    expression: Expr,
    origins: ReadonlyMap<string, string>,
  ): readonly string[] {
    const found = new Set<string>();
    const visit = (expr: Expr): void => {
      const direct = origins.get(this.context.key(module, expr));
      if (direct !== undefined) {
        found.add(direct);
        return;
      }
      const shape = this.context.shape(module, expr);
      switch (shape.kind) {
        case "call": {
          const callee = this.context.unwrap(module, shape.call.callee);
          if (
            this.context.shape(module, callee).kind !== "ident" &&
            !origins.has(this.context.key(module, callee)) &&
            this.valueOriginsInside(module, callee, origins).length > 0
          ) {
            refuseTransfer(
              "unsupported-transfer",
              this.context.span(module, expr),
              "managed action invocation has no exact direct callee",
            );
          }
          return;
        }
        case "opaque-call":
          return;
        case "ident":
        case "function":
          for (const origin of this.originsInside(module, expr, origins)) found.add(origin);
          return;
        case "member":
          visit(shape.object);
          return;
        case "element":
          visit(shape.object);
          visit({ occurrence: shape.index });
          return;
        case "wrapper":
          visit(shape.operand);
          return;
        case "other":
          if (shape.node !== undefined) {
            forEachRuntimeChild(shape.node, (_child, index) =>
              visit({ occurrence: [...expr.occurrence, index] }),
            );
          }
          return;
      }
    };
    visit(expression);
    return Object.freeze([...found]);
  }

  argumentActionOrigins(
    module: ActionModule,
    expression: Expr,
    origins: ReadonlyMap<string, string>,
  ): readonly string[] {
    const inner = this.context.unwrap(module, expression);
    const direct = origins.get(this.context.key(module, inner));
    if (direct !== undefined) return Object.freeze([direct]);
    const shape = this.context.shape(module, inner);
    if (shape.kind === "function" || shape.kind === "call" || shape.kind === "opaque-call")
      return Object.freeze([]);
    const node = inner.upto === undefined ? this.context.node(module, inner.occurrence) : undefined;
    if (node !== undefined && (Await.is(node) || New.is(node))) return Object.freeze([]);
    if (inner.upto === undefined && this.context.isConditional(module, inner.occurrence)) {
      if (this.valueOriginsInside(module, inner, origins).length > 0) {
        refuseTransfer(
          "ambiguous-origin",
          this.context.span(module, inner),
          "managed action value is selected by a conditional expression",
        );
      }
      return Object.freeze([]);
    }
    if (node === undefined || !ObjectLit.is(node)) {
      const found = this.valueOriginsInside(module, inner, origins);
      if (shape.kind !== "ident" && found.length > 0) {
        refuseTransfer(
          "unsupported-transfer",
          this.context.span(module, inner),
          "managed action value is passed inside an expression other than a plain reference",
        );
      }
      return found;
    }
    const found = new Set<string>();
    ObjectLit.properties(node).forEach((property, index) => {
      const at = [...inner.occurrence, index];
      const value = Prop.is(property)
        ? [...at, Prop.slots.value]
        : ComputedProp.is(property)
          ? [...at, ComputedProp.slots.value]
          : Spread.is(property)
            ? [...at, Spread.slots.value]
            : undefined;
      if (value === undefined) return;
      for (const origin of this.argumentActionOrigins(module, { occurrence: value }, origins))
        found.add(origin);
    });
    return Object.freeze([...found]);
  }

  /**
   * An object literal whose managed-action references all sit inside
   * static-named, closure-valued members stores closures, not the action value.
   * It is the inline spelling of `const m = () => run(); const o = { m };`, and
   * each call inside those closures is attributed at its own call site. Returns
   * the first member that does store an origin some other way.
   */
  objectMemberStoringOrigin(
    module: ActionModule,
    object: Occ,
    origins: ReadonlyMap<string, string>,
    crossCallConstruction: boolean,
  ): Occ | undefined {
    const node = this.context.node(module, object);
    if (node === undefined || !ObjectLit.is(node)) return undefined;
    for (let index = 0; index < ObjectLit.propertyCount(node); index += 1) {
      const property = ObjectLit.property(node, index);
      const at = [...object, index];
      const carried = crossCallConstruction
        ? this.originsInside(module, { occurrence: at }, origins)
        : this.valueOriginsInside(module, { occurrence: at }, origins);
      if (carried.length === 0) continue;
      if (!Prop.is(property)) return at;
      const value = this.context.unwrap(module, { occurrence: [...at, Prop.slots.value] });
      if (this.context.shape(module, value).kind !== "function") return value.occurrence;
    }
    return undefined;
  }

  propagatedOrigins(seeds: readonly string[], crossCallConstruction = true): Origins {
    const origins: Origins = new Map(seeds.map((seed) => [seed, seed] as const));
    let changed = true;
    while (changed) {
      changed = false;
      for (const path of this.context.paths) {
        const module = this.context.module(path);
        for (const declaration of module.varDecls) {
          const node = this.context.node(module, declaration);
          if (
            node === undefined ||
            !VarDecl.is(node) ||
            !Ident.is(VarDecl.target(node)) ||
            VarDecl.init(node) === undefined
          )
            continue;
          const initializer = this.context.unwrap(module, {
            occurrence: [...declaration, VarDecl.slots.init],
          });
          const shape = this.context.shape(module, initializer);
          if (shape.kind === "function") continue;
          const key = this.context.key(module, initializer);
          if (origins.has(key)) continue;
          if (shape.kind !== "ident") {
            const carried = crossCallConstruction
              ? this.originsInside(module, initializer, origins)
              : this.valueOriginsInside(module, initializer, origins);
            if (carried.length > 0) {
              const initializerNode =
                initializer.upto === undefined
                  ? this.context.node(module, initializer.occurrence)
                  : undefined;
              const stored =
                initializerNode !== undefined && ObjectLit.is(initializerNode)
                  ? this.objectMemberStoringOrigin(
                      module,
                      initializer.occurrence,
                      origins,
                      crossCallConstruction,
                    )
                  : initializer.occurrence;
              if (stored === undefined) continue;
              refuseTransfer(
                this.context.isConditional(module, stored)
                  ? "ambiguous-origin"
                  : "unsupported-transfer",
                stored === initializer.occurrence
                  ? this.context.span(module, initializer)
                  : this.context.spanAt(module, stored),
                "managed action value is stored through an expression other than a plain alias",
              );
            }
            continue;
          }
          const origin = this.originReference(module, initializer, origins)?.origin;
          if (origin === undefined) continue;
          // Only const bindings have resolved values; calls through another
          // binding would drop out of the census unseen.
          if (VarDecl.declKind(node) !== "const") {
            refuseTransfer(
              "mutable-binding",
              this.context.binderSpan(module, declaration),
              "managed action value is aliased by a binding other than const",
            );
          }
          origins.set(key, origin);
          changed = true;
        }
      }
    }
    return origins;
  }
}

function synchronousReturnedCallback(node: NormNode | undefined): boolean {
  if (node === undefined || !FuncDecl.is(node) || FuncDecl.flavor(node) !== undefined) return false;
  const body = FuncDecl.body(node);
  if (!Block.is(body) || Block.statements(body).length !== 1) return false;
  const statement = Block.statements(body)[0]!;
  if (!Return.is(statement)) return false;
  let value = Return.value(statement);
  while (value !== undefined && (AsExpr.is(value) || NonNull.is(value)))
    value = AsExpr.is(value) ? AsExpr.operand(value) : NonNull.operand(value);
  return value !== undefined && (Arrow.is(value) || FunctionExpr.is(value));
}

// ---------------------------------------------------------------------------------------------
// Helper and factory transfer

interface HelperTransfer {
  readonly origin: string;
  readonly argument: Site;
  readonly argumentId: string;
  readonly helper: Site;
  readonly parameterIndex: number;
  readonly invocation: Site;
  readonly call: Site;
  readonly arguments: readonly Site[];
}

/**
 * A helper parameter is polymorphic only across exact caller occurrences.
 * The parameter never becomes an action alias: every use must call it directly,
 * and every reference to the helper must be one of the closed direct calls.
 */
function helperTransfers(
  context: ActionCensusContext,
  rules: OriginRules,
  origins: ReadonlyMap<string, string>,
): readonly HelperTransfer[] {
  const transfers: HelperTransfer[] = [];
  for (const path of context.paths) {
    const module = context.module(path);
    for (const helperAt of module.funcDecls) {
      const helper = context.node(module, helperAt);
      if (helper === undefined || !FuncDecl.is(helper) || synchronousReturnedCallback(helper))
        continue;
      const helperKey = context.targetKeyAt(path, helperAt);
      const helperSource = context.site(module, helperAt);
      const calls = context.view
        .calls(path)
        .filter(
          (row) => row.edge?.kind === "direct-call" && targetKey(row.edge.target) === helperKey,
        )
        .map((row) => callOfViewRow(context, module, row.occurrence));
      const parameterIndices = new Set<number>();
      for (const caller of calls) {
        caller.args.forEach((argument, index) => {
          if (rules.argumentActionOrigins(module, { occurrence: argument }, origins).length > 0)
            parameterIndices.add(index);
        });
      }
      if (parameterIndices.size === 0) continue;
      const flavor = FuncDecl.flavor(helper);
      // NF flags an exported declaration either way; its authored span starts with `export` only
      // when the declaration itself is exported, not when an export clause names it.
      const exportedClause =
        (helper.exported === true || helper.defaultExport === true) &&
        !module.source.startsWith("export", helperSource.start);
      if (
        flavor === "generator" ||
        flavor === "async-generator" ||
        ((helper.exported === true || helper.defaultExport === true) && !exportedClause)
      ) {
        refuseTransfer(
          "unsupported-transfer",
          helperSource,
          "action helper must be a private non-generator function",
        );
      }
      for (const use of module.references) {
        if (use.binding?.kind !== "function" || use.valueKey !== helperKey) continue;
        const call = context.callWithCallee(module, { occurrence: use.occurrence });
        if (
          call === undefined ||
          !calls.some((candidate) => sameOccurrence(candidate.anchor, call.anchor))
        ) {
          refuseTransfer(
            "unsupported-transfer",
            context.spanAt(module, use.occurrence),
            "action helper escapes its closed direct calls",
          );
        }
      }
      if (exportedClause)
        refuseTransfer("unsupported-transfer", helperSource, "action helper is exported");
      const parameters = parametersOf(helper);
      for (const index of parameterIndices) {
        const parameter = parameters[index];
        if (
          parameter === undefined ||
          !Param.is(parameter) ||
          Param.default(parameter) !== undefined
        ) {
          refuseTransfer(
            "unsupported-transfer",
            helperSource,
            "action helper requires an exact positional parameter",
          );
        }
        const invocationCalls = module.references
          .filter(
            (use) =>
              use.binding?.kind === "parameter" &&
              sameOccurrence(use.binding.owner, helperAt) &&
              use.binding.parameterIndex === index,
          )
          .map((use) => {
            const call = context.callWithCallee(module, { occurrence: use.occurrence });
            if (
              !sameOccurrence(use.owner, helperAt) ||
              use.binding?.parameterPath?.length !== 0 ||
              call === undefined
            ) {
              refuseTransfer(
                "unsupported-transfer",
                context.spanAt(module, use.occurrence),
                "action helper parameter must only be called directly in its body",
              );
            }
            return call;
          });
        if (invocationCalls.length === 0) {
          refuseTransfer(
            "unsupported-transfer",
            helperSource,
            "action helper parameter has no proved invocation",
          );
        }
        for (const caller of calls) {
          const callerSource = context.site(module, caller.anchor);
          const callee = context.unwrap(module, caller.callee);
          const calleeShape = context.shape(module, callee);
          const argument = caller.args[index];
          const value =
            argument === undefined ? undefined : context.unwrap(module, { occurrence: argument });
          const argumentSource = value === undefined ? callerSource : context.span(module, value);
          const actual =
            value === undefined ? [] : rules.argumentActionOrigins(module, value, origins);
          if (
            calleeShape.kind !== "ident" ||
            calleeShape.name !== FuncDecl.name(helper) ||
            within(caller.anchor, helperAt) ||
            caller.args.some((arg) => {
              const node = context.node(module, arg);
              return node !== undefined && Spread.is(node);
            })
          ) {
            refuseTransfer(
              "unsupported-transfer",
              callerSource,
              "action helper requires non-recursive same-module direct calls",
            );
          }
          if (
            value === undefined ||
            value.upto !== undefined ||
            context.shape(module, value).kind !== "ident" ||
            actual.length !== 1
          ) {
            refuseTransfer(
              "ambiguous-origin",
              argumentSource,
              "every action helper call must supply one exact invoker",
            );
          }
          for (const call of invocationCalls)
            transfers.push({
              origin: actual[0]!,
              argument: context.site(module, value.occurrence),
              argumentId: exprId(path, value),
              helper: helperSource,
              parameterIndex: index,
              invocation: callerSource,
              call: context.site(module, call.anchor),
              arguments: call.args.map((arg) => context.site(module, arg)),
            });
        }
      }
    }
  }
  return Object.freeze(transfers);
}

/** The call a view call row names: a `Call`, or the `OptionalChain` (or `ChainCall`) of an optional call. */
function callOfViewRow(
  context: ActionCensusContext,
  module: ActionModule,
  occurrence: Occ,
): CallShape {
  const node = context.node(module, occurrence);
  if (node !== undefined && OptionalChain.is(node)) {
    return (
      module.callByAnchor.get(occurrenceText([...occurrence, OptionalChain.segmentCount(node)])) ??
      refuse(`call fact at ${module.path}:${occurrenceText(occurrence)} has no exact source call`)
    );
  }
  return (
    module.callByAnchor.get(occurrenceText(occurrence)) ??
    refuse(`call fact at ${module.path}:${occurrenceText(occurrence)} has no exact source call`)
  );
}

/** The view call row of a call: keyed by the `Call`, the whole optional chain, or a mid-chain `ChainCall`. */
function viewRowOccurrence(call: CallShape): Occ {
  return call.expr.upto === undefined ? call.expr.occurrence : call.anchor;
}

interface FactoryParameterOrigins {
  direct?: string;
  readonly members: Map<string, string>;
}

/** The static name of an object literal member, or null; undefined for a member TypeScript does not name. */
function staticMemberName(
  context: ActionCensusContext,
  module: ActionModule,
  property: NormNode,
  at: Occ,
): { readonly name: string | null; readonly value: Occ } | undefined {
  if (Prop.is(property)) return { name: Prop.key(property), value: [...at, Prop.slots.value] };
  if (ComputedProp.is(property)) {
    return {
      name: staticString(context, module, [...at, ComputedProp.slots.key]),
      value: [...at, ComputedProp.slots.value],
    };
  }
  return undefined;
}

/**
 * Selected factory transfer only: direct calls to synchronous same-module
 * function declarations returning one callback, with exact positional values
 * or closed object-literal members.
 */
function factoryInvocationOrigins(
  context: ActionCensusContext,
  rules: OriginRules,
  origins: ReadonlyMap<string, string>,
  helperArguments: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const parameterOrigins = new Map<string, FactoryParameterOrigins>();
  const factoryCalls: Array<{
    readonly module: ActionModule;
    readonly call: CallShape;
    readonly factoryKey: string;
  }> = [];
  const addBinding = (
    parameter: string,
    member: string | null,
    origin: string,
    source: NativeSourceLocation,
  ): void => {
    const bucket = parameterOrigins.get(parameter) ?? { members: new Map<string, string>() };
    const existing = member === null ? bucket.direct : bucket.members.get(member);
    if (existing !== undefined && existing !== origin) {
      refuseTransfer(
        "ambiguous-origin",
        source,
        "function parameter receives more than one managed action",
      );
    }
    if (member === null) bucket.direct = origin;
    else bucket.members.set(member, origin);
    parameterOrigins.set(parameter, bucket);
  };

  for (const path of context.paths) {
    const module = context.module(path);
    const rows = new Map(
      context.view.calls(path).map((row) => [occurrenceText(row.occurrence), row] as const),
    );
    for (const call of module.calls) {
      const edge = rows.get(occurrenceText(viewRowOccurrence(call)))?.edge;
      const target = edge?.kind === "direct-call" ? context.targetNode(edge.target) : undefined;
      const factory = target !== undefined && target.path === path ? target : undefined;
      const callee = context.shape(module, context.unwrap(module, call.callee));
      const isFactory =
        factory !== undefined &&
        FuncDecl.is(factory.node) &&
        callee.kind === "ident" &&
        callee.name === FuncDecl.name(factory.node) &&
        synchronousReturnedCallback(factory.node);
      const factoryKey = isFactory ? context.targetKeyAt(path, factory.occurrence) : "";
      if (isFactory) factoryCalls.push({ module, call, factoryKey });

      for (let index = 0; index < call.args.length; index += 1) {
        const argument = context.unwrap(module, { occurrence: call.args[index]! });
        if (helperArguments.has(exprId(path, argument))) continue;
        const argumentSource = context.span(module, argument);
        const argumentOrigins = rules.argumentActionOrigins(module, argument, origins);
        if (argumentOrigins.length === 0) continue;
        if (!isFactory) {
          refuseTransfer(
            "unsupported-transfer",
            argumentSource,
            "managed action value is passed to a function that is not a synchronous callback factory",
          );
        }
        const parameter = parametersOf(factory.node)[index];
        if (
          parameter === undefined ||
          !Param.is(parameter) ||
          Param.default(parameter) !== undefined
        ) {
          refuseTransfer(
            "unsupported-transfer",
            argumentSource,
            "managed action value is passed to a rest, defaulted, destructured or missing parameter",
          );
        }
        if (
          context.view
            .calls(path)
            .some(
              (row) =>
                row.edge?.kind === "direct-call" &&
                targetKey(row.edge.target) === factoryKey &&
                within(row.occurrence, factory.occurrence),
            )
        ) {
          refuseTransfer(
            "unsupported-transfer",
            argumentSource,
            "managed action value is passed to a recursive factory",
          );
        }
        const parameterKey = `${factoryKey}\0${index}`;
        const argumentNode =
          argument.upto === undefined ? context.node(module, argument.occurrence) : undefined;
        if (argumentNode !== undefined && ObjectLit.is(argumentNode)) {
          const names = new Set<string>();
          ObjectLit.properties(argumentNode).forEach((property, propertyIndex) => {
            if (Spread.is(property)) {
              refuseTransfer(
                "open-object",
                argumentSource,
                "object carrying a managed action uses spread, methods or accessors",
              );
            }
            const member = staticMemberName(context, module, property, [
              ...argument.occurrence,
              propertyIndex,
            ]);
            if (member === undefined) {
              refuseTransfer(
                "open-object",
                argumentSource,
                "object carrying a managed action has a computed member name",
              );
            }
            if (member.name === null || names.has(member.name)) {
              refuseTransfer(
                "open-object",
                argumentSource,
                "object carrying a managed action repeats a member name",
              );
            }
            names.add(member.name);
            const value = context.unwrap(module, { occurrence: member.value });
            const memberSource = context.span(module, value);
            const memberOrigins = rules.argumentActionOrigins(module, value, origins);
            if (memberOrigins.length > 1) {
              refuseTransfer(
                "ambiguous-origin",
                memberSource,
                "object member holds more than one managed action",
              );
            }
            if (memberOrigins[0] !== undefined)
              addBinding(parameterKey, member.name, memberOrigins[0], memberSource);
          });
          continue;
        }
        if (context.shape(module, argument).kind !== "ident" || argumentOrigins.length !== 1) {
          refuseTransfer(
            "unsupported-transfer",
            argumentSource,
            "managed action value is not passed as a plain positional argument or closed object literal",
          );
        }
        addBinding(parameterKey, null, argumentOrigins[0]!, argumentSource);
      }
    }
  }

  for (const factoryCall of factoryCalls) {
    const module = factoryCall.module;
    for (let index = 0; index < factoryCall.call.args.length; index += 1) {
      const parameter = parameterOrigins.get(`${factoryCall.factoryKey}\0${index}`);
      if (parameter === undefined) continue;
      const argument = context.unwrap(module, { occurrence: factoryCall.call.args[index]! });
      const argumentSource = context.span(module, argument);
      if (parameter.direct !== undefined) {
        const actual = rules.argumentActionOrigins(module, argument, origins);
        if (actual.length !== 1 || actual[0] !== parameter.direct) {
          refuseTransfer(
            "ambiguous-origin",
            argumentSource,
            "factory parameter receives different managed actions at different calls",
          );
        }
      }
      if (parameter.members.size === 0) continue;
      const argumentNode =
        argument.upto === undefined ? context.node(module, argument.occurrence) : undefined;
      if (argumentNode === undefined || !ObjectLit.is(argumentNode)) {
        refuseTransfer(
          "ambiguous-origin",
          argumentSource,
          "factory object parameter receives different managed actions at different calls",
        );
      }
      const properties = new Map<string, Occ>();
      ObjectLit.properties(argumentNode).forEach((property, propertyIndex) => {
        const member = staticMemberName(context, module, property, [
          ...argument.occurrence,
          propertyIndex,
        ]);
        if (member === undefined) {
          refuseTransfer(
            "open-object",
            argumentSource,
            "object carrying a managed action uses spread, methods or accessors",
          );
        }
        if (member.name === null || properties.has(member.name)) {
          refuseTransfer(
            "open-object",
            argumentSource,
            "object carrying a managed action repeats or computes a member name",
          );
        }
        properties.set(member.name, member.value);
      });
      for (const [member, expected] of parameter.members) {
        const value = properties.get(member);
        const actual =
          value === undefined
            ? []
            : rules.argumentActionOrigins(module, { occurrence: value }, origins);
        if (actual.length !== 1 || actual[0] !== expected) {
          refuseTransfer(
            "ambiguous-origin",
            argumentSource,
            `factory object member ${JSON.stringify(member)} receives different managed actions at different calls`,
          );
        }
      }
    }
  }

  const callOrigins = new Map<string, string>();
  const addCall = (module: ActionModule, call: CallShape, origin: string): void => {
    const key = siteKey(module.path, call.anchor);
    const existing = callOrigins.get(key);
    if (existing !== undefined && existing !== origin) {
      refuseTransfer(
        "ambiguous-origin",
        context.spanAt(module, call.anchor),
        "call inside a factory reaches more than one managed action",
      );
    }
    callOrigins.set(key, origin);
  };

  for (const path of context.paths) {
    const module = context.module(path);
    for (const use of module.references) {
      const binding = use.binding;
      if (
        binding?.kind !== "parameter" ||
        binding.parameterIndex === null ||
        binding.parameterPath === null
      )
        continue;
      const parameter = parameterOrigins.get(
        `${context.targetKeyAt(path, binding.owner)}\0${binding.parameterIndex}`,
      );
      if (parameter === undefined) continue;
      const useSource = context.spanAt(module, use.occurrence);
      if (binding.parameterPath.length !== 0) {
        refuseTransfer(
          "unsupported-transfer",
          useSource,
          "factory parameter carrying a managed action is destructured",
        );
      }
      const identifier: Expr = { occurrence: use.occurrence };
      if (parameter.direct !== undefined) {
        const call = context.callWithCallee(module, identifier);
        if (call !== undefined) {
          addCall(module, call, parameter.direct);
          continue;
        }
        refuseTransfer(
          "unsupported-transfer",
          useSource,
          "factory parameter carrying a managed action is used other than by calling it",
        );
      }
      if (parameter.members.size > 0) {
        const member = context.memberOf(module, identifier);
        if (member === undefined) {
          refuseTransfer(
            "unsupported-transfer",
            useSource,
            "factory object carrying a managed action is used other than through a named member",
          );
        }
        const origin = parameter.members.get(member.name);
        if (origin === undefined) continue;
        const call = context.callWithCallee(module, member.member);
        if (call === undefined) {
          refuseTransfer(
            "unsupported-transfer",
            useSource,
            "factory object member carrying a managed action is used other than by calling it",
          );
        }
        addCall(module, call, origin);
      }
    }
  }
  return callOrigins;
}

// ---------------------------------------------------------------------------------------------
// Use sites

function argumentSites(
  context: ActionCensusContext,
  module: ActionModule,
  args: readonly Occ[],
): readonly Site[] {
  return Object.freeze(args.map((arg) => context.site(module, arg)));
}

const argumentData = (sites: readonly Site[]): readonly NativeSourceLocation[] =>
  Object.freeze(sites.map(location));
const argumentKeys = (sites: readonly Site[]): readonly string[] =>
  Object.freeze(sites.map((site) => siteKey(site.path, site.occurrence)));

async function pendingUses(
  context: ActionCensusContext,
  roots: readonly RootEntry[],
): Promise<readonly PendingCommon[]> {
  const rules = new OriginRules(context);
  const pending: PendingCommon[] = [];
  const invocationSeeds: Array<{ readonly key: string; readonly root: RootEntry }> = [];
  const submissionsKeys: Array<{ readonly key: string; readonly root: RootEntry }> = [];

  for (const path of context.paths) {
    const module = context.module(path);
    for (const row of context.view.calls(path)) {
      if (row.edge?.kind === "action-call") {
        const call = callOfViewRow(context, module, row.occurrence);
        const source = context.site(module, call.anchor);
        const root = exactRoot(roots, targetKey(row.edge.target), source);
        const args = argumentSites(context, module, call.args);
        pending.push({
          kind: "call",
          root: root.root,
          rootKey: root.key,
          rootLocation: root.location,
          source,
          role: "call",
          lexicalOwner: lexicalOwner(context, module, row.owner),
          data: freeze({ invocation: "direct", arguments: argumentData(args) }),
          dataKey: freeze({ invocation: "direct", arguments: argumentKeys(args) }),
        });
      }
      const native = row.native;
      if (
        native?.kind !== "native" ||
        native.package !== ROUTER ||
        (native.export !== "useAction" && native.export !== "useSubmissions")
      )
        continue;
      const arguments_ = context.view
        .argumentSites(path)
        .filter(
          (site) =>
            site.role === "action" && site.index === 0 && sameOccurrence(site.call, row.occurrence),
        );
      const call = callOfViewRow(context, module, row.occurrence);
      const source = context.site(module, call.anchor);
      if (arguments_.length > 1)
        refuse(`native action argument at ${path}:${source.start} is ambiguous`);
      const argument = arguments_[0];
      if (argument === undefined) continue;
      const root = exactRoot(roots, targetKey(argument.target), source);
      const declaration = context.bindingDeclaration(module, call.expr);
      if (native.export === "useAction") {
        const declarationNode =
          declaration === undefined ? undefined : context.node(module, declaration);
        const binding =
          declaration !== undefined &&
          declarationNode !== undefined &&
          VarDecl.is(declarationNode) &&
          VarDecl.declKind(declarationNode) === "const" &&
          Ident.is(VarDecl.target(declarationNode))
            ? { ...context.binderSpan(module, declaration), occurrence: declaration }
            : null;
        if (native.declaration && binding === null) {
          refuseTransfer(
            "mutable-binding",
            source,
            "useAction result is not bound to a const identifier",
          );
        }
        pending.push({
          kind: "invoker",
          root: root.root,
          rootKey: root.key,
          rootLocation: root.location,
          source,
          role: "call",
          lexicalOwner: lexicalOwner(context, module, row.owner),
          data: freeze({ invocation: "imperative", binding: siteData(binding) }),
          dataKey: freeze({ invocation: "imperative", binding: siteDataKey(binding) }),
        });
        invocationSeeds.push({ key: context.key(module, call.expr), root });
      } else {
        const binding =
          declaration === undefined
            ? null
            : { ...context.binderSpan(module, declaration), occurrence: declaration };
        const filter = call.args[1] === undefined ? null : context.site(module, call.args[1]);
        const key = context.key(module, call.expr);
        pending.push({
          kind: "submissions",
          root: root.root,
          rootKey: root.key,
          rootLocation: root.location,
          source,
          role: "call",
          lexicalOwner: lexicalOwner(context, module, row.owner),
          data: freeze({ binding: siteData(binding), filter: siteData(filter) }),
          dataKey: freeze({ binding: siteDataKey(binding), filter: siteDataKey(filter) }),
          operationSourceKey: key,
        });
        submissionsKeys.push({ key, root });
      }
    }

    for (const member of context.view.actionMembers(path)) {
      const call = memberCallOf(context, module, member.occurrence);
      if (call === undefined) continue;
      const source = context.site(module, call.anchor);
      const root = exactRoot(roots, targetKey(member.target), source);
      const owner = ownerFor(context, module, member.occurrence);
      if (member.member === "with") {
        const boundCount = memberCallsInside(context, path, call.expr, "with")
          .filter((row) => row.key === root.key)
          .reduce(
            (count, row) => count + callForMember(context, module, row.occurrence).args.length,
            0,
          );
        const boundArguments = argumentSites(context, module, call.args);
        const remaining = remainingArguments(root.root, boundCount);
        pending.push({
          kind: "bound",
          root: root.root,
          rootKey: root.key,
          rootLocation: root.location,
          source,
          occurrenceSource: actionRootReference(context, module, call.expr, root),
          role: "value",
          lexicalOwner: owner,
          data: freeze({
            boundArguments: argumentData(boundArguments),
            remainingArguments: remaining,
          }),
          dataKey: freeze({
            boundArguments: argumentKeys(boundArguments),
            remainingArguments: remaining,
          }),
        });
        invocationSeeds.push({ key: context.key(module, call.expr), root });
      } else {
        const callback = call.args[0] === undefined ? null : context.site(module, call.args[0]);
        pending.push({
          kind: "hook",
          root: root.root,
          rootKey: root.key,
          rootLocation: root.location,
          source,
          occurrenceSource: actionRootReference(context, module, call.expr, root),
          role: "value",
          lexicalOwner: owner,
          data: freeze({ member: member.member, callback: siteData(callback) }),
          dataKey: freeze({ member: member.member, callback: siteDataKey(callback) }),
        });
      }
    }

    for (const attribute of module.attrs) {
      const node = context.node(module, attribute);
      const element = context.node(module, attribute.slice(0, -2));
      if (node === undefined || !Attr.is(node) || element === undefined || !Element.is(element))
        continue;
      const name = Attr.name(node).toLowerCase();
      if (name !== "action" && name !== "formaction") continue;
      const tag = Element.tag(element);
      if (
        (name === "action" && tag !== "form") ||
        (name === "formaction" && tag !== "button" && tag !== "input")
      )
        continue;
      const binding = formBinding(context, roots, module, attribute);
      if (binding === null) continue;
      const method = staticMethod(context, module, attribute, name);
      const remaining = remainingArguments(binding.root.root, binding.bound);
      const eligibility = formEligibility(remaining);
      if (method !== "post" || eligibility === "ineligible") {
        throw new NativeRouterActionFormError({
          reason: method === "post" ? "arguments" : "method",
          source: location(binding.source),
          method,
          eligibility,
          action: binding.root.location,
          remaining,
        });
      }
      pending.push({
        kind: "form",
        root: binding.root.root,
        rootKey: binding.root.key,
        rootLocation: binding.root.location,
        source: binding.source,
        occurrenceSource: binding.occurrenceSource,
        role: "value",
        lexicalOwner: ownerFor(context, module, binding.source.occurrence),
        data: freeze({ attribute: name, binding: location(binding.source), method, eligibility }),
        dataKey: freeze({
          attribute: name,
          binding: siteDataKey(binding.source),
          method,
          eligibility,
        }),
      });
    }
  }

  const origins = rules.propagatedOrigins(submissionsKeys.map((row) => row.key));

  for (const path of context.paths) {
    const module = context.module(path);
    for (const call of module.calls) {
      const callee = context.shape(module, call.callee);
      if (callee.kind !== "member" || (callee.name !== "clear" && callee.name !== "retry"))
        continue;
      const operation = callee.name;
      const source = context.site(module, call.anchor);
      const origin = rules.originReference(module, callee.object, origins);
      if (origin === undefined) continue;
      const seed =
        submissionsKeys.find((row) => row.key === origin.origin) ??
        refuse(`submission operation at ${path}:${source.start} lost its useSubmissions root`);
      pending.push({
        kind: "submission-operation",
        root: seed.root.root,
        rootKey: seed.root.key,
        rootLocation: seed.root.location,
        source,
        occurrenceSource: origin.reference,
        role: "value",
        lexicalOwner: ownerFor(context, module, call.anchor),
        data: freeze({
          operation,
          operationCall: location(source),
          invocation: operation === "retry" ? "retry" : "lifecycle",
        }),
        dataKey: freeze({
          operation,
          operationCall: siteKey(path, call.anchor),
          invocation: operation === "retry" ? "retry" : "lifecycle",
        }),
        operationSourceKey: seed.key,
      });
    }
  }

  // An invocation of a useAction(...) or action.with(...) result is distinct
  // from the invoker/bound construction occurrence. Follow only exact local
  // value bindings rooted at those two admitted constructors.
  const invocationSeedByKey = new Map(invocationSeeds.map((seed) => [seed.key, seed] as const));
  const invocationOrigins = rules.propagatedOrigins(
    invocationSeeds.map((seed) => seed.key),
    false,
  );
  const transfers = helperTransfers(context, rules, invocationOrigins);
  const factoryOrigins = factoryInvocationOrigins(
    context,
    rules,
    invocationOrigins,
    new Set(transfers.map((transfer) => transfer.argumentId)),
  );
  for (const transfer of transfers) {
    const seed =
      invocationSeedByKey.get(transfer.origin) ??
      refuse("helper transfer lost its exact invoker seed");
    const module = context.module(transfer.argument.path);
    pending.push({
      kind: "call",
      root: seed.root.root,
      rootKey: seed.root.key,
      rootLocation: seed.root.location,
      source: transfer.argument,
      role: "value",
      lexicalOwner: ownerFor(context, module, transfer.argument.occurrence),
      data: freeze({ invocation: "imperative", arguments: argumentData(transfer.arguments) }),
      dataKey: freeze({ invocation: "imperative", arguments: argumentKeys(transfer.arguments) }),
      delegation: freeze({
        helper: transfer.helper,
        parameterIndex: transfer.parameterIndex,
        invocation: transfer.invocation,
        call: transfer.call,
      }),
    });
  }
  const occupiedCalls = new Set(
    pending
      .filter((row) => row.kind === "call")
      .map((row) => siteKey(row.source.path, row.source.occurrence)),
  );
  for (const path of context.paths) {
    const module = context.module(path);
    for (const call of module.calls) {
      if (occupiedCalls.has(siteKey(path, call.anchor))) continue;
      const callee = context.unwrap(module, call.callee);
      const calleeShape = context.shape(module, callee);
      const factoryOrigin = factoryOrigins.get(siteKey(path, call.anchor));
      const directOrigin = factoryOrigin ?? invocationOrigins.get(context.key(module, callee));
      const referenceOrigin =
        directOrigin === undefined && calleeShape.kind === "ident"
          ? rules.originReference(module, callee, invocationOrigins)?.origin
          : undefined;
      const seed = invocationSeedByKey.get(directOrigin ?? referenceOrigin ?? "");
      if (seed === undefined) {
        if (calleeShape.kind === "member" || calleeShape.kind === "element") {
          const receiver = context.unwrap(module, calleeShape.object);
          const receiverOrigin =
            invocationOrigins.get(context.key(module, receiver)) ??
            (context.shape(module, receiver).kind === "ident"
              ? rules.originReference(module, receiver, invocationOrigins)?.origin
              : undefined);
          if (receiverOrigin !== undefined && invocationSeedByKey.has(receiverOrigin)) {
            refuseTransfer(
              "unsupported-transfer",
              context.spanAt(module, call.anchor),
              "useAction invoker is called through .call, .apply, .bind or another member",
            );
          }
        }
        continue;
      }
      const source = context.site(module, call.anchor);
      const args = argumentSites(context, module, call.args);
      pending.push({
        kind: "call",
        root: seed.root.root,
        rootKey: seed.root.key,
        rootLocation: seed.root.location,
        source,
        role: "call",
        lexicalOwner: ownerFor(context, module, call.anchor),
        data: freeze({ invocation: "imperative", arguments: argumentData(args) }),
        dataKey: freeze({ invocation: "imperative", arguments: argumentKeys(args) }),
      });
    }
  }

  pending.sort(
    (left, right) =>
      compareLocations(left.source, right.source) ||
      canonicalBytewiseCompare(left.kind, right.kind) ||
      canonicalBytewiseCompare(left.root.actionRootId, right.root.actionRootId),
  );
  return Object.freeze(pending);
}

// ---------------------------------------------------------------------------------------------
// Printing

function exactOccurrence(
  context: ActionCensusContext,
  site: Site,
  role: "call" | "value",
): ExactOccurrence {
  const row = context.provenance(site.path, site.occurrence, role);
  const file = context.file(site.path);
  const declaration =
    site.occurrence.length === 0 ? undefined : nodeAtPath(file.nf, [site.occurrence[0]!]);
  if (
    row === undefined ||
    declaration === undefined ||
    nodeAtPath(file.nf, site.occurrence) === undefined
  ) {
    refuse(`lost-reference at ${site.path}:${site.start}`);
  }
  return { file, row, declaration, declarationPath: `root.${site.occurrence[0]!}` };
}

function ownerSlotOf(occurrence: ExactOccurrence): SlotId | null {
  const names = declarationLocalNames(occurrence.declaration);
  return names.length === 1 ? (`${occurrence.file.path}#${names[0]!}` as SlotId) : null;
}

/**
 * Print `pending`'s uses and emissions. With `only`, only the rows of those modules are printed; a
 * `useSubmissions` row elsewhere is still resolved, since an operation names its use site id.
 */
async function printPending(
  context: ActionCensusContext,
  pending: readonly PendingCommon[],
  only?: ReadonlySet<string>,
): Promise<{
  readonly uses: readonly RouterActionUseSite[];
  readonly emission: RouterActionEmissionProjection;
}> {
  const project = context.project;
  const printed = (row: PendingCommon): boolean => only === undefined || only.has(row.source.path);
  const resolved: PendingResolved[] = [];
  const delegationTargets = new Map<
    string,
    {
      readonly id: string;
      readonly occurrence: ExactOccurrence;
    }
  >();
  for (const row of pending) {
    if (row.delegation === undefined || !printed(row)) continue;
    const callKey = siteKey(row.delegation.call.path, row.delegation.call.occurrence);
    if (delegationTargets.has(callKey)) continue;
    const occurrence = exactOccurrence(context, row.delegation.call, "call");
    const id = await artifactFingerprint(ACTION_OCCURRENCE_DOMAIN, [
      "delegation-target",
      occurrence.file.path,
      occurrence.row.occurrencePath,
      "call",
    ]);
    delegationTargets.set(callKey, { id, occurrence });
  }
  for (const row of pending) {
    if (!printed(row) && row.kind !== "submissions") continue;
    const occurrence = exactOccurrence(context, row.occurrenceSource ?? row.source, row.role);
    const emissionOccurrenceId = await artifactFingerprint(ACTION_OCCURRENCE_DOMAIN, [
      row.root.actionRootId,
      occurrence.file.path,
      occurrence.row.occurrencePath,
      row.role,
    ]);
    const actionUseSiteId = await artifactFingerprint(ACTION_USE_DOMAIN, [
      emissionOccurrenceId,
      row.kind,
      row.source.path,
      occurrenceText(row.source.occurrence),
      encodedContractField(row.dataKey, "native Router action use"),
      ...(row.delegation === undefined
        ? []
        : [
            encodedContractField(
              {
                helper: siteKey(row.delegation.helper.path, row.delegation.helper.occurrence),
                parameterIndex: row.delegation.parameterIndex,
                invocation: siteKey(
                  row.delegation.invocation.path,
                  row.delegation.invocation.occurrence,
                ),
                call: siteKey(row.delegation.call.path, row.delegation.call.occurrence),
              },
              "native Router action delegation",
            ),
          ]),
    ]);
    resolved.push({ ...row, occurrence, emissionOccurrenceId, actionUseSiteId });
  }
  const submissionsIdBySource = new Map(
    resolved
      .filter((row) => row.kind === "submissions" && row.operationSourceKey !== undefined)
      .map((row) => [row.operationSourceKey!, row.actionUseSiteId] as const),
  );

  const byDeclaration = new Map<NormNode, PendingResolved[]>();
  for (const row of resolved) {
    if (!printed(row)) continue;
    const bucket = byDeclaration.get(row.occurrence.declaration) ?? [];
    bucket.push(row);
    byDeclaration.set(row.occurrence.declaration, bucket);
  }
  for (const target of delegationTargets.values()) {
    if (!byDeclaration.has(target.occurrence.declaration))
      byDeclaration.set(target.occurrence.declaration, []);
  }
  const uses: RouterActionUseSite[] = [];
  const emissions: RouterActionEmissionUse[] = [];
  for (const [declaration, rows] of byDeclaration) {
    const byOccurrence = new Map<string, PendingResolved[]>();
    for (const row of rows) {
      const bucket = byOccurrence.get(row.emissionOccurrenceId) ?? [];
      bucket.push(row);
      byOccurrence.set(row.emissionOccurrenceId, bucket);
    }
    const representatives = [...byOccurrence.values()].map((bucket) => bucket[0]!);
    const targets = [...delegationTargets.values()].filter(
      (target) => target.occurrence.declaration === declaration,
    );
    const markers = [
      ...representatives.map((row) =>
        authoredUseMarkerForDeclaration(
          row.emissionOccurrenceId,
          row.occurrence.row,
          row.occurrence.file,
          declaration,
          row.occurrence.declarationPath,
        ),
      ),
      ...targets.map(({ id, occurrence }) =>
        authoredUseMarkerForDeclaration(
          id,
          occurrence.row,
          occurrence.file,
          declaration,
          occurrence.declarationPath,
        ),
      ),
    ];
    // One declaration lives in one file; its `import("…")` types spell from that file.
    const declaringFile = (representatives[0] ?? targets[0])!.occurrence.file;
    const printed = printTopLevelDeclWithSites(declaration, markers, {
      modulePath: declaringFile.path,
      knownPaths: projectPathSet(project.files),
    });
    const records = new Map(printed.authoredUseRecords.map((record) => [record.useSiteId, record]));
    if (records.size !== representatives.length + targets.length)
      refuse("action occurrence printer roster is incomplete");
    for (const { id, occurrence } of targets) {
      const record = records.get(id) ?? refuse("helper call lost its printed marker");
      const ownerSlot = ownerSlotOf(occurrence) ?? refuse("helper call has no emitted owner");
      emissions.push(
        freeze({
          emissionOccurrenceId: id,
          actionUseSiteIds: Object.freeze([]),
          kinds: Object.freeze(["delegation-target"] as const),
          ownerSlot,
          sourceUse: freeze({ ...occurrence.row }),
          printed: record,
          expectedText: exactPrintedText(printed.text, record, id),
        }),
      );
    }
    for (const [emissionOccurrenceId, bucket] of byOccurrence) {
      const record =
        records.get(emissionOccurrenceId) ??
        refuse(`action occurrence ${emissionOccurrenceId} has no printed marker`);
      const ownerSlot = ownerSlotOf(bucket[0]!.occurrence);
      const actionUseSiteIds = Object.freeze(
        bucket.map((row) => row.actionUseSiteId).sort(canonicalBytewiseCompare),
      );
      const kinds = Object.freeze(
        [...new Set(bucket.map((row) => row.kind))].sort(canonicalBytewiseCompare),
      );
      const delegationTargetOf = (row: PendingResolved): string =>
        delegationTargets.get(siteKey(row.delegation!.call.path, row.delegation!.call.occurrence))!
          .id;
      if (ownerSlot !== null) {
        const delegationTargetIds = [
          ...new Set(
            bucket.flatMap((row) =>
              row.delegation === undefined ? [] : [delegationTargetOf(row)],
            ),
          ),
        ].sort(canonicalBytewiseCompare);
        emissions.push(
          freeze({
            emissionOccurrenceId,
            actionUseSiteIds,
            kinds,
            ownerSlot,
            sourceUse: freeze({ ...bucket[0]!.occurrence.row }),
            printed: record,
            expectedText: exactPrintedText(printed.text, record, emissionOccurrenceId),
            ...(delegationTargetIds.length === 0
              ? {}
              : { delegationTargetIds: Object.freeze(delegationTargetIds) }),
          }),
        );
      }
      for (const row of bucket) {
        const common = {
          kind: row.kind,
          actionUseSiteId: row.actionUseSiteId,
          emissionOccurrenceId,
          actionRootId: row.root.actionRootId,
          actionRoot: row.rootLocation,
          source: location(row.source),
          lexicalOwner: row.lexicalOwner,
          ownerSlot,
          sourceUse: freeze({ ...row.occurrence.row }),
          printed: record,
        };
        if (row.kind === "submission-operation") {
          const submissionsUseSiteId =
            row.operationSourceKey === undefined
              ? undefined
              : submissionsIdBySource.get(row.operationSourceKey);
          if (submissionsUseSiteId === undefined) {
            refuse(`submission operation ${row.actionUseSiteId} lost its useSubmissions use site`);
          }
          uses.push(
            freeze({
              ...common,
              ...row.data,
              submissionsUseSiteId,
            }) as RouterSubmissionOperationUseSite,
          );
        } else {
          uses.push(
            freeze({
              ...common,
              ...row.data,
              ...(row.delegation === undefined
                ? {}
                : {
                    delegation: freeze({
                      helper: location(row.delegation.helper),
                      parameterIndex: row.delegation.parameterIndex,
                      invocation: location(row.delegation.invocation),
                      call: location(row.delegation.call),
                      targetEmissionOccurrenceId: delegationTargetOf(row),
                    }),
                  }),
            }) as RouterActionUseSite,
          );
        }
      }
    }
  }
  uses.sort(
    (left, right) =>
      compareLocations(left.source, right.source) ||
      canonicalBytewiseCompare(left.kind, right.kind) ||
      canonicalBytewiseCompare(left.actionUseSiteId, right.actionUseSiteId),
  );
  emissions.sort(
    (left, right) =>
      canonicalBytewiseCompare(left.ownerSlot, right.ownerSlot) ||
      left.printed.startLine - right.printed.startLine ||
      left.printed.startColumn - right.printed.startColumn ||
      canonicalBytewiseCompare(left.emissionOccurrenceId, right.emissionOccurrenceId),
  );
  const frozenEmissions = Object.freeze(emissions);
  return freeze({
    uses: Object.freeze(uses),
    emission: freeze({
      occurrenceIds: Object.freeze(frozenEmissions.map((row) => row.emissionOccurrenceId)),
      uses: frozenEmissions,
    }),
  });
}

// ---------------------------------------------------------------------------------------------
// Inputs, reuse and the entry points

// The census is a function of its three inputs. For a frozen list of frozen files it is computed
// once per project object: the executable projection, its compile witness and the witness's
// admission before client emission census the same inputs in one edit.
const censusByInputs = new WeakMap<
  ProjectSource,
  WeakMap<NativeFactsViewV1, WeakMap<NormProject, NativeRouterActionCensus>>
>();

interface RetainedActionCensusV1 {
  readonly input: DeriveNativeRouterActionCensusInput;
  readonly census: NativeRouterActionCensus;
}
// Owner preparation reconstructs array/map wrappers around the same accepted
// source and NF. Bind those exact producer inputs.
const retainedCensusByNf = new WeakMap<NormNode, RetainedActionCensusV1>();

interface ActionInputsV1 {
  /** Router `action` / `useAction` / `useSubmissions` calls, action members or action calls exist. */
  readonly any: boolean;
  /** Modules whose NF can carry a managed action, its use or its parameter grammar, sorted. */
  readonly paths: readonly string[];
}

/** Targets compared structurally, bucketed by the module they lie in. */
class NativeTargetSetV1 implements Iterable<NativeTargetV1> {
  readonly #byPath = new Map<string | undefined, NativeTargetV1[]>();
  has(target: NativeTargetV1): boolean {
    return (
      this.#byPath
        .get(nativeTargetPathV1(target))
        ?.some((row) => sameNativeTargetV1(row, target)) === true
    );
  }
  add(target: NativeTargetV1): void {
    const at = nativeTargetPathV1(target);
    const rows = this.#byPath.get(at);
    if (rows === undefined) this.#byPath.set(at, [target]);
    else if (!rows.some((row) => sameNativeTargetV1(row, target))) rows.push(target);
  }
  *[Symbol.iterator](): Iterator<NativeTargetV1> {
    for (const rows of this.#byPath.values()) yield* rows;
  }
}

const ACTION_INPUTS = new WeakMap<
  NativeFactsViewV1,
  WeakMap<NormProject["files"], ActionInputsV1>
>();

/** Source owners whose syntax can carry a managed action or its parameter grammar. */
function actionInputsV1(input: DeriveNativeRouterActionCensusInput): ActionInputsV1 {
  let byFiles = ACTION_INPUTS.get(input.view);
  if (byFiles === undefined) ACTION_INPUTS.set(input.view, (byFiles = new WeakMap()));
  const cached = byFiles.get(input.project.files);
  if (cached !== undefined) return cached;
  const view = input.view;
  const all = [...new Set(input.project.files.map((file) => file.path))].sort(
    canonicalBytewiseCompare,
  );
  const paths = new Set<string>();
  const origins = new NativeTargetSetV1();
  let any = false;
  for (const path of all) {
    for (const row of view.calls(path)) {
      if (row.edge?.kind === "action-call") {
        any = true;
        paths.add(path);
      }
      const native = row.native;
      if (
        native?.kind !== "native" ||
        native.package !== ROUTER ||
        (native.export !== "action" &&
          native.export !== "useAction" &&
          native.export !== "useSubmissions")
      )
        continue;
      any = true;
      paths.add(path);
      origins.add(view.targetAt(path, row.occurrence));
      if (native.export !== "action") continue;
      for (const argument of view.argumentSites(path)) {
        if (argument.role !== "server-callable" || !sameOccurrence(argument.call, row.occurrence))
          continue;
        const target = argument.target;
        if (target.kind === "decl") paths.add(target.key.modulePath);
        else if (target.kind === "site" || target.kind === "binding") paths.add(target.path);
      }
    }
    for (const row of view.actionMembers(path)) {
      any = true;
      paths.add(path);
      origins.add(view.targetAt(path, row.occurrence));
      origins.add(row.target);
    }
  }
  if (any) {
    // Aliases of an origin are origins: a value use naming an origin marks its module, and the
    // declaration holding that use names the origin too. Index each value use once by the module
    // its value lies in; an origin then visits only the uses naming its module.
    const usesByTarget = new Map<
      string,
      { readonly path: string; readonly row: NativeReferenceV1 }[]
    >();
    for (const path of all) {
      for (const row of view.references(path)) {
        if (row.form !== "ident") continue;
        const at = nativeTargetPathV1(row.value);
        if (at === undefined) continue;
        const uses = usesByTarget.get(at);
        if (uses === undefined) usesByTarget.set(at, [{ path, row }]);
        else uses.push({ path, row });
      }
    }
    const pending = [...origins];
    for (let origin = pending.pop(); origin !== undefined; origin = pending.pop()) {
      const at = nativeTargetPathV1(origin);
      for (const { path, row } of (at === undefined ? undefined : usesByTarget.get(at)) ?? []) {
        if (!sameNativeTargetV1(row.value, origin)) continue;
        paths.add(path);
        const own = view.targetAt(path, row.occurrence);
        if (!origins.has(own)) {
          origins.add(own);
          pending.push(own);
        }
      }
    }
  }
  const result = Object.freeze({
    any,
    paths: Object.freeze(all.filter((path) => paths.has(path))),
  });
  byFiles.set(input.project.files, result);
  return result;
}

/**
 * The modules the action census reads: those whose NF can carry a managed action, its use or its
 * parameter grammar, sorted. Its output is a function of their sources, NF and view rows.
 */
export function nativeRouterActionCensusPathsV1(
  input: DeriveNativeRouterActionCensusInput,
): readonly string[] {
  return actionInputsV1(input).paths;
}

const VIEW_ROWS = new WeakMap<NativeFactsViewV1, Map<string, string>>();

/** The view's resolved rows of `path` the census reads, as one comparable string. */
function viewRowsOf(view: NativeFactsViewV1, path: string): string {
  let byPath = VIEW_ROWS.get(view);
  if (byPath === undefined) VIEW_ROWS.set(view, (byPath = new Map()));
  let rows = byPath.get(path);
  if (rows === undefined) {
    rows = JSON.stringify([
      view.calls(path),
      view.argumentSites(path),
      view.actionMembers(path),
      view.references(path),
      view.owners(path),
    ]);
    byPath.set(path, rows);
  }
  return rows;
}

/** Whether two views agree on the rows of `path` the census reads; carried rows are the same objects. */
function sameViewRows(left: NativeFactsViewV1, right: NativeFactsViewV1, path: string): boolean {
  return (
    (left.calls(path) === right.calls(path) &&
      left.argumentSites(path) === right.argumentSites(path) &&
      left.actionMembers(path) === right.actionMembers(path) &&
      left.references(path) === right.references(path) &&
      left.owners(path) === right.owners(path)) ||
    viewRowsOf(left, path) === viewRowsOf(right, path)
  );
}

function sameCensusInputs(
  left: DeriveNativeRouterActionCensusInput,
  right: DeriveNativeRouterActionCensusInput,
): boolean {
  const paths = actionInputsV1(left).paths;
  const nextPaths = actionInputsV1(right).paths;
  if (paths.length !== nextPaths.length || paths.some((path, at) => nextPaths[at] !== path))
    return false;
  const selected = new Set(paths);
  const sources = right.sources.filter((file) => selected.has(file.path));
  const files = right.project.files.filter((file) => selected.has(file.path));
  return (
    left.sources
      .filter((file) => selected.has(file.path))
      .every(
        (file, at) => file.path === sources[at]?.path && file.source === sources[at]?.source,
      ) &&
    left.project.files
      .filter((file) => selected.has(file.path))
      .every((file, at) => file.path === files[at]?.path && file.nf === files[at]?.nf) &&
    (left.view === right.view || paths.every((path) => sameViewRows(left.view, right.view, path)))
  );
}

function actionCensusAnchorV1(input: DeriveNativeRouterActionCensusInput): NormNode | undefined {
  const paths = new Set(actionInputsV1(input).paths);
  return input.project.files.find((file) => paths.has(file.path))?.nf;
}

export function restoreNativeRouterActionCensusV1(
  input: DeriveNativeRouterActionCensusInput,
  census: NativeRouterActionCensus,
): void {
  if (
    census === null ||
    typeof census !== "object" ||
    !Array.isArray(census.roots) ||
    !Array.isArray(census.uses) ||
    census.emission === undefined ||
    !Array.isArray(census.emission.occurrenceIds) ||
    !Array.isArray(census.emission.uses)
  ) {
    throw new TypeError("native action census snapshot is incomplete");
  }
  const first = actionCensusAnchorV1(input);
  if (first !== undefined) retainedCensusByNf.set(first, { input, census });
}

/** Producer output only; construction runs during idle snapshot preparation. */
export function nativeRouterActionCensusSnapshotV1(
  input: DeriveNativeRouterActionCensusInput,
): NativeRouterActionCensus {
  const first = actionCensusAnchorV1(input);
  if (first === undefined || !actionInputsV1(input).any) return emptyActionCensusV1();
  const retained = retainedCensusByNf.get(first);
  if (retained === undefined || !sameCensusInputs(retained.input, input))
    throw new TypeError("native action census producer state is unavailable");
  return retained.census;
}

function emptyActionCensusV1(): NativeRouterActionCensus {
  return Object.freeze({
    roots: Object.freeze([]),
    uses: Object.freeze([]),
    emission: Object.freeze({ occurrenceIds: Object.freeze([]), uses: Object.freeze([]) }),
  });
}

/**
 * The action census of `input`. With `frame`, each census module's contribution (its roots, its
 * uses and their emissions) is a server-analysis part reused while its key holds: the NF ids and
 * authored text of the module and of every module its resolved rows read, transitively (a root's
 * module, an aliased value's module, a server-callable target), and the census module and project
 * path sets. Only the modules whose parts do not hold are derived, over the census modules those
 * parts read. A derivation that refuses derives the whole census, which refuses as cold does.
 */
export async function deriveNativeRouterActionCensus(
  input: DeriveNativeRouterActionCensusInput,
  frame?: ServerAnalysisFrameV1,
): Promise<NativeRouterActionCensus> {
  const retainable =
    Object.isFrozen(input.sources) && input.sources.every((file) => Object.isFrozen(file));
  const retained = retainable
    ? censusByInputs.get(input.sources)?.get(input.view)?.get(input.project)
    : undefined;
  if (retained !== undefined) return retained;
  const first = actionCensusAnchorV1(input);
  const rebound = first === undefined ? undefined : retainedCensusByNf.get(first);
  if (rebound !== undefined && sameCensusInputs(rebound.input, input)) {
    restoreNativeRouterActionCensusV1(input, rebound.census);
    return rebound.census;
  }
  const census =
    frame === undefined || !actionInputsV1(input).any
      ? await deriveCensus(input)
      : await deriveCensusByParts(input, frame).catch(
          censusPartsFallbackV1(() => deriveCensus(input)),
        );
  restoreNativeRouterActionCensusV1(input, census);
  if (retainable) {
    let byView = censusByInputs.get(input.sources);
    if (byView === undefined) censusByInputs.set(input.sources, (byView = new WeakMap()));
    let byProject = byView.get(input.view);
    if (byProject === undefined) byView.set(input.view, (byProject = new WeakMap()));
    byProject.set(input.project, census);
  }
  return census;
}

async function deriveCensus(
  input: DeriveNativeRouterActionCensusInput,
): Promise<NativeRouterActionCensus> {
  const inputs = actionInputsV1(input);
  if (!inputs.any) return emptyActionCensusV1();
  const context = new ActionCensusContext(input.view, input.project, input.sources, inputs.paths);
  try {
    const roots = await actionRoots(context);
    const pending = await pendingUses(context, roots);
    const printed = await printPending(context, pending);
    return freeze({
      roots: Object.freeze(roots.map((row) => row.root)),
      uses: printed.uses,
      emission: printed.emission,
    });
  } catch (error) {
    // Refusal sites hold offsets only; the author reads one-based line:column.
    const sourceOf = (path: string): string | undefined =>
      input.sources.find((file) => file.path === path)?.source;
    if (error instanceof NativeRouterActionFormError) {
      const source = sourceOf(error.params.path);
      if (source === undefined) throw error;
      const actionSource = sourceOf(error.action.path);
      throw new NativeRouterActionFormError({
        reason: error.params.reason,
        source: error.params,
        method: error.params.method,
        eligibility: error.params.eligibility,
        action: error.action,
        remaining: error.remaining,
        positions: {
          source: nativeSourceLineAndColumnV1(source, error.params.start),
          action:
            actionSource === undefined
              ? null
              : nativeSourceLineAndColumnV1(actionSource, error.action.start),
        },
      });
    }
    if (!(error instanceof NativeRouterActionTransferError)) throw error;
    const source = sourceOf(error.params.path);
    if (source === undefined) throw error;
    throw new NativeRouterActionTransferError({
      reason: error.params.reason,
      source: error.params,
      detail: error.detail,
      position: nativeSourceLineAndColumnV1(source, error.params.start),
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Per-module census parts

/**
 * The modules a census module's rows depend on: the module and, transitively, every module whose
 * NF the view's resolved rows of a module in the set read (`view.reads`). A census rule reads
 * another module only through such a row: an action's root through the value its use names, an
 * aliased value through its declaration, a server-callable target through its argument site.
 */
export function censusPartReadsV1(view: NativeFactsViewV1, path: string): readonly string[] {
  const reads = new Set([path]);
  const queue = [path];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const read of view.reads(next)) {
      if (reads.has(read)) continue;
      reads.add(read);
      queue.push(read);
    }
  }
  return Object.freeze([...reads].sort(canonicalBytewiseCompare));
}

/**
 * The authored text of each of `reads` that `sourceAt` (the project's source by path) holds, in
 * `reads` order. Spans and printed coordinates move with text that leaves NF unchanged (a
 * comment), so a part holding them is keyed on it too.
 */
function censusPartSourcesV1(
  sourceAt: ReadonlyMap<string, string>,
  reads: readonly string[],
): readonly (readonly [string, string])[] {
  return Object.freeze(
    reads.flatMap((path) => {
      const source = sourceAt.get(path);
      return source === undefined ? [] : [Object.freeze([path, source] as const)];
    }),
  );
}

/** Whether every text a part recorded (`censusPartSourcesV1`) is the current one. */
function sameCensusPartSourcesV1(
  recorded: readonly (readonly [string, string])[],
  sourceAt: ReadonlyMap<string, string>,
  reads: readonly string[],
): boolean {
  let count = 0;
  for (const path of reads) {
    const source = sourceAt.get(path);
    if (source === undefined) continue;
    const row = recorded[count++];
    if (row === undefined || row[0] !== path || row[1] !== source) return false;
  }
  return count === recorded.length;
}

/** A digest of a path list, for a part key that depends on a project's path set. */
export function censusPathSetKeyV1(paths: readonly string[]): string {
  return hashCanonicalId("census-paths:", new TextEncoder().encode(paths.join("\0")));
}

/** One census module's contribution: its roots, its uses and its declarations' emissions. */
interface ActionCensusPartV1 {
  readonly roots: readonly RootEntry[];
  readonly uses: readonly RouterActionUseSite[];
  readonly emissions: readonly RouterActionEmissionUse[];
  readonly sources: readonly (readonly [string, string])[];
}

const ACTION_CENSUS_PART = "action-census";

async function deriveCensusByParts(
  input: DeriveNativeRouterActionCensusInput,
  frame: ServerAnalysisFrameV1,
): Promise<NativeRouterActionCensus> {
  const inputs = actionInputsV1(input);
  const projectPaths = [...new Set(input.project.files.map((file) => file.path))].sort(
    canonicalBytewiseCompare,
  );
  // Which modules the census reads, and the path set printing spells `import("…")` types against.
  const key = `${censusPathSetKeyV1(inputs.paths)}\0${censusPathSetKeyV1(projectPaths)}`;
  const parts = new Map<string, ActionCensusPartV1>();
  const needed = new Map<string, readonly string[]>();
  // The first source at a path, as the census context reads one.
  const sourceAt = new Map<string, string>();
  for (const file of input.sources) {
    if (!sourceAt.has(file.path)) sourceAt.set(file.path, file.source);
  }
  for (const path of inputs.paths) {
    const reads = censusPartReadsV1(input.view, path);
    const part = frame.reuse<ActionCensusPartV1>(path, ACTION_CENSUS_PART, key);
    if (part !== undefined && sameCensusPartSourcesV1(part.sources, sourceAt, reads)) {
      parts.set(path, part);
    } else needed.set(path, reads);
  }
  if (needed.size > 0) {
    // The census over the modules the needed parts read: each needed module's rows read no other.
    const scope = new Set([...needed.values()].flat());
    const context = new ActionCensusContext(
      input.view,
      input.project,
      input.sources,
      inputs.paths.filter((path) => scope.has(path)),
    );
    const roots = await actionRoots(context);
    const printed = await printPending(
      context,
      await pendingUses(context, roots),
      new Set(needed.keys()),
    );
    for (const [path, reads] of needed) {
      parts.set(
        path,
        freeze({
          roots: Object.freeze(roots.filter((root) => root.location.path === path)),
          uses: Object.freeze(printed.uses.filter((use) => use.source.path === path)),
          emissions: Object.freeze(
            printed.emission.uses.filter((use) => use.sourceUse.path === path),
          ),
          sources: censusPartSourcesV1(sourceAt, reads),
        }),
      );
    }
    // Retained only once every needed part derived.
    for (const [path, reads] of needed) {
      const part = parts.get(path)!;
      frame.retain(path, ACTION_CENSUS_PART, key, {
        value: part,
        reads,
        bytes: 256 + 512 * (part.roots.length + part.uses.length + part.emissions.length),
        auxiliary: true,
      });
    }
  }
  workCount("service.server-analysis.action-census.modules.reused", parts.size - needed.size);
  workCount("service.server-analysis.action-census.modules.rederived", needed.size);
  const all = [...parts.values()];
  const uses = all
    .flatMap((part) => part.uses)
    .sort(
      (left, right) =>
        compareLocations(left.source, right.source) ||
        canonicalBytewiseCompare(left.kind, right.kind) ||
        canonicalBytewiseCompare(left.actionUseSiteId, right.actionUseSiteId),
    );
  const emissions = Object.freeze(
    all
      .flatMap((part) => part.emissions)
      .sort(
        (left, right) =>
          canonicalBytewiseCompare(left.ownerSlot, right.ownerSlot) ||
          left.printed.startLine - right.printed.startLine ||
          left.printed.startColumn - right.printed.startColumn ||
          canonicalBytewiseCompare(left.emissionOccurrenceId, right.emissionOccurrenceId),
      ),
  );
  const roots = all
    .flatMap((part) => part.roots)
    .sort((left, right) => compareLocations(left.location, right.location));
  return freeze({
    roots: Object.freeze(roots.map((row) => row.root)),
    uses: Object.freeze(uses),
    emission: freeze({
      occurrenceIds: Object.freeze(emissions.map((row) => row.emissionOccurrenceId)),
      uses: emissions,
    }),
  });
}
