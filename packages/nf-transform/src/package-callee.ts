/**
 * Which package export a callee names: the value `resolveValueV1` reaches at
 * the callee's occurrence, through scope chains, `const` aliases, import nodes and package
 * namespace members. Accepts lowering protos and hashed NF. Callers that start from a declaration
 * node use {@link initializerPackageCalleeV1}.
 */
import {
  MAX_VALUE_RESOLUTION_DEPTH,
  moduleStatements,
  nodeAtPath,
  resolveValueV1,
  ValueResolutionDepthError,
  type DeclNode,
  type PackageImportOriginV1,
  type ResolutionProjectV1,
  type ResolvedValueV1,
  type ValueResolutionOptionsV1,
} from "@karst/nf-core";
import { AsExpr, Block, Call, ComponentDecl, New, NonNull, VarDecl } from "@karst/nf-core/nodes";

import { NormalizeError } from "./proto";

/** A package export, or a package namespace indexed by a non-literal key (`export` undefined). */
export interface PackageCalleeV1 {
  readonly package: string;
  readonly export: string | undefined;
  readonly origin: PackageImportOriginV1;
}

/** The package callee a resolved value is, if any. */
export function packageCalleeOfV1(value: ResolvedValueV1): PackageCalleeV1 | undefined {
  if (value.kind === "package-export")
    return { package: value.package, export: value.export, origin: value.origin };
  if (value.kind === "package-member-dynamic")
    return { package: value.package, export: undefined, origin: value.origin };
  return undefined;
}

/**
 * The package callee at `occurrence` of module `path`. An alias chain beyond the resolution bound
 * refuses KST_SOURCE_NESTING_DEPTH_EXCEEDED, as data declaration classification does.
 */
export function packageCalleeAtV1(
  project: ResolutionProjectV1,
  path: string,
  occurrence: readonly number[],
  options: ValueResolutionOptionsV1,
): PackageCalleeV1 | undefined {
  try {
    return packageCalleeOfV1(resolveValueV1(project, path, occurrence, options).value);
  } catch (error) {
    if (!(error instanceof ValueResolutionDepthError)) throw error;
    throw new NormalizeError(
      "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
      `a const alias chain in ${error.path} exceeds the resolution depth bound (${MAX_VALUE_RESOLUTION_DEPTH}); name the value directly`,
      { id: "fix-parse-error", params: { modulePath: path } },
    );
  }
}

/** Per module object: its top-level and component-body statements by identity, every occurrence. */
const DECLARATION_OCCURRENCES = new WeakMap<
  DeclNode,
  ReadonlyMap<DeclNode, readonly (readonly number[])[]>
>();

/**
 * Every occurrence of `declaration` in `module`: a top-level statement, or a statement of a
 * component body (where native Solid declarations live). Matched by identity, indexed once per
 * module object. Decoded NF shares equal subtrees as one object, so equal statements in two
 * component bodies are one declaration object at two occurrences.
 */
export function declarationOccurrencesV1(
  module: DeclNode,
  declaration: DeclNode,
): readonly (readonly number[])[] {
  let index = DECLARATION_OCCURRENCES.get(module);
  if (index === undefined) {
    const occurrences = new Map<DeclNode, (readonly number[])[]>();
    const add = (statement: DeclNode, at: readonly number[]): void => {
      const rows = occurrences.get(statement);
      if (rows === undefined) occurrences.set(statement, [at]);
      else rows.push(at);
    };
    moduleStatements(module).forEach((statement, at) => {
      add(statement, [at]);
      if (!ComponentDecl.is(statement)) return;
      const body: readonly DeclNode[] = Block.statements(ComponentDecl.body(statement));
      body.forEach((bodyStatement, bodyAt) =>
        add(bodyStatement, [at, ComponentDecl.bodySlot(statement), bodyAt]),
      );
    });
    DECLARATION_OCCURRENCES.set(module, (index = occurrences));
  }
  return index.get(declaration) ?? [];
}

/**
 * The package callee the initializer of `declaration`, a statement of module `path`, names (through
 * `as` and `!`; with `withNew`, a `New` too). A declaration object at several occurrences whose
 * callees name different values refuses KST_INTERNAL_FAULT: the object alone does not say which one is meant.
 */
export function initializerPackageCalleeV1(
  project: ResolutionProjectV1,
  path: string,
  declaration: DeclNode,
  options: ValueResolutionOptionsV1,
  withNew = false,
): PackageCalleeV1 | undefined {
  const module = project.moduleAt(path);
  if (module === undefined) return undefined;
  let named: PackageCalleeV1 | undefined;
  let first = true;
  for (const at of declarationOccurrencesV1(module, declaration)) {
    const occurrence = initializerCalleeOccurrenceV1(module, at, withNew);
    const callee =
      occurrence === undefined ? undefined : packageCalleeAtV1(project, path, occurrence, options);
    if (first) {
      named = callee;
      first = false;
    } else if (named?.package !== callee?.package || named?.export !== callee?.export) {
      throw new NormalizeError(
        "KST_INTERNAL_FAULT",
        `one shared declaration object in ${path} names different initializer callees at its occurrences`,
        { id: "report-system-fault", params: { modulePath: path } },
        { fault: "system" },
      );
    }
  }
  return named;
}

/**
 * The callee occurrence of the `Call` (or, with `withNew`, `New`) a `VarDecl` at `declaration`
 * initializes from, looked through `as` and `!`.
 */
export function initializerCalleeOccurrenceV1(
  module: DeclNode,
  declaration: readonly number[],
  withNew = false,
): readonly number[] | undefined {
  const statement = nodeAtPath(module, declaration);
  if (statement === undefined || !VarDecl.is(statement) || VarDecl.init(statement) === undefined)
    return undefined;
  let at: readonly number[] = [...declaration, VarDecl.slots.init];
  for (;;) {
    const node = nodeAtPath(module, at);
    if (node === undefined) return undefined;
    if (AsExpr.is(node)) at = [...at, AsExpr.slots.operand];
    else if (NonNull.is(node)) at = [...at, NonNull.slots.operand];
    else if (Call.is(node)) return [...at, Call.slots.callee];
    else if (withNew && New.is(node)) return [...at, New.slots.callee];
    else return undefined;
  }
}
