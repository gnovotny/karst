/**
 * Pure executor for the NF operation subset.
 *
 * Operations apply in order to one working candidate. Named references resolve
 * when their operation runs; a node handle names a content id of the observed
 * module and is followed through earlier edits of the batch. Any refusal
 * rejects the whole batch. Changed modules are rebuilt with canonical content
 * ids and printed once with their comments reinserted; unchanged modules are
 * returned as given. Inputs are never mutated.
 */
import {
  isComponentDeclarationNameV1,
  collectionFieldMembersV1,
  collectionFieldRefusalV1,
  collectScopeBindings,
  EXPR_KINDS,
  childAt,
  forEachChild,
  forEachRuntimeChild,
  IrError,
  isIdentAtom,
  STMT_KINDS,
  validateNode,
  instanceMetadataV1,
  METADATA_CHILD_MASK,
  withInstanceMetadataV1,
  routeImportBindingV1,
  assemblyRecordAtomsV1,
  assemblyRecordFaultV1,
  assemblyRecordSealV1,
  type NormNode,
  isAssignmentWriteSlot,
  type JsonValue,
} from "@karst/nf-core";

import {
  ArrayLit,
  AsExpr,
  Arrow,
  Assembly,
  Attr,
  Call,
  ChainCall,
  ClassDecl,
  EnumDecl,
  CollectionDecl,
  ComponentDecl,
  ComponentParams,
  DynamicImport,
  ComponentPropsParam,
  Element,
  ExprStmt,
  Fragment,
  FuncDecl,
  FunctionLike,
  FunctionExpr,
  Ident,
  ImportDecl,
  ImportType,
  InlineServerCallableDecl,
  NamespaceImportDecl,
  InlineServerFunction,
  JsxText,
  Member,
  MethodProp,
  NumLit,
  New,
  NonNull,
  ObjectLit,
  OptionalChain,
  Prop,
  PropRead,
  Return,
  RouterActionDeclaration,
  SideEffectImport,
  TaggedTemplate,
  StrLit,
  VarDecl,
} from "@karst/nf-core/nodes";

import { workCount } from "@karst/crypto/work";

import { canonicalClassAttributeName } from "../class-attribute-alias";
import { handlerValueRefusal, inertEventAttributeRefusal } from "../handler-value";
import { instanceDeclarationProjectionV1 } from "../instance-projection";
import { escapeJsxText } from "../jsx-text";
import {
  applyAreaEditsV1,
  AREA_SLUG,
  areaDefaultStatementV1,
  areaJsdocLinesV1,
  withoutAreaRecordsV1,
  type NfAreaEditV1,
} from "./area-comments";
import { issuePrintedNormFileV1 } from "./printed-source";
import { spliceChangedModuleV1, type NfSpliceOutcomeV1 } from "./splice";
import type { PrintedOccurrenceSpan } from "../print";
import {
  exportedValueNamesV1,
  exportOwnersV1,
  type NormFile,
  type SourceCommentRowV1,
  unimportedReadRefusalV1,
} from "../project";
import {
  DEFAULT_EXPORT_NAME,
  defaultExportLocalNameV1,
  isCanonicalProjectModulePath,
  isProjectSpecifier,
  mapChildren,
  type DeclNode,
  type ProjectPathLookup,
  relativeSpecifier,
  resolveSpecifier,
  stripProjectExtension,
  nodeAtPath,
} from "@karst/nf-core";
import {
  bindIssuedCommentBasisV1,
  printCommentBasisOf,
  printProject,
  type PrintCommentBasisV1,
  type PrintProjectMetadataV1,
} from "../print-project";
import { collectionDeclarationCall } from "../decl-shape";
import {
  reclassifyModuleDataDeclarationsV1,
  selectReclassificationV1,
  type ReclassificationImporterV1,
} from "../native-data-classification";
import { MAX_NF_DEPTH, NormalizeError } from "../proto";
import { failServerOperation } from "../server-operation-admission";
import {
  assertNonPrologueDirectiveV1,
  assertOperandPlacementV1,
  assertSuspensionPlacementV1,
  assertStrictDirectiveParametersV1,
  isSolidComponentTag,
  spreadContentErrorV1,
  refuseStrictDirectiveAfterNonSimpleParameters,
  RAW_TEXT_ELEMENTS,
  MODULE_CALLABLE_PLACEMENT_V1,
  type OperandCallablePlacementV1,
} from "../normalize";
import {
  canonicalizeCollectionDeclaration,
  collectionStatementFromNode,
} from "../collection-declaration";
import {
  captureInstanceCommentsV1,
  dropRemovedComments,
  holdsContentComment,
  restoreInstanceCommentsV1,
  refuseInstanceCommentV1,
  placeMovedComments,
  printRows,
  refuseCommentLoss,
  refuseRemovedComments,
  scopeRowsInside,
  takeMovedComments,
  trackedRows,
} from "./comments";
import {
  deriveWorkingImports,
  ensureImport,
  importDeclLocals,
  importLocalsOf,
  importsProjectModule,
  isImportNode,
  removeUnusedImports,
  settleImportModes,
  type ImportContext,
} from "./imports";
import { applyParameterOperationV1 } from "./parameter";
import {
  lowerOperand,
  operandCallableChildPlacementV1,
  OperandLoweringError,
  type OperandForm,
  type Slot,
} from "./lower";
import {
  NfOperationRefusal,
  refuseApply,
  refuseCollectionField,
  refuseNf,
  refuseRemoval,
  refuseFilePageRoute,
  refuseNoRouteTable,
  refuseRoutePath,
  refuseRequest,
  refuseStaleHandle,
  type NfApplicationReasonV1,
  type NfCollectionFieldReasonV1,
  type NfFilePageEditV1,
} from "./refusal";
import {
  declaredNames,
  enclosingBlockTypes,
  isKnownGlobal,
  referenceSites,
  renamedReferenceAtoms,
  tagBindingRoot,
  uniqueNfJsxReferenceV1,
  type ReferenceSite,
} from "./scope";
import {
  parseOperand,
  validateRawNfNodes,
  operandHasComment,
  checkOperandAliases,
  type ParsedOperand,
  OperandShapeError,
} from "./source";
import {
  applyTransform,
  formatPath,
  isDirectiveStatement,
  isPrefix,
  issue,
  literalNode,
  pathsOfId,
  replaceAt,
  samePath,
  spliceAt,
  statementsOf,
  withExportFlags,
  type Path,
  type Plain,
  type Tracker,
  type Transform,
  unapplyTransform,
  withChildren,
} from "./tree";
import type {
  NfAliasV1,
  NfChangedModuleV1,
  NfComponentRefV1,
  NfDeclarationRefV1,
  NfImportBindingV1,
  NfJsxPlacementV1,
  NfKeptNodeV1,
  NfAreaRecordV1,
  NfModuleRefV1,
  NfMovedDeclarationV1,
  NfNodeHandleV1,
  NfOperandV1,
  NfOwnerV1,
  NfPlacementV1,
  NfOperationResultV1,
  NfOperationsInputV1,
  NfOperationsOutcomeV1,
  NfOperationV1,
  NfResultRefV1,
  NfRouteRefV1,
  NfSpliceHunkV1,
} from "./types";
import { isNfRefactorOperationV1 } from "./types";
import { applyRenameV1 } from "./rename";
import {
  isTrustedNfOperandV1,
  recordCheckedNfOutcomeV1,
  recordIssuedNfOutcomeV1,
  recordTrustedNfOutcomeV1,
} from "./trusted";
import { componentExtract } from "./extract";
import {
  DEFAULT_CLIENT_ENTRY_MODULE,
  selectClientEntryV1,
  type ClientEntryCandidateV1,
  type ClientEntrySelectionV1,
} from "../client-entry";
import {
  isInserted,
  markInserted,
  observedWorkingModule,
  track,
  transform,
  type CommentBasis,
  type WorkingModule,
} from "./working";
import {
  keyedProperty,
  nfRouteNavItemsV1,
  nfRouteParentRendersChildrenV1,
  nfRouteRowComponentV1,
  nfRouteRowInfoV1,
  nfRouteTableV1,
  nfRouteTablesV1,
  type NfRouteNavItemsV1,
  type NfRouteRowV1,
  type NfRouteTableV1,
} from "./routes";
import {
  routeFullPathV1,
  routeLinkFreeLabelV1,
  routeMatchPathV1,
  routeRecordParamV1,
} from "./route-paths";
import { routeFileOfPathV1 } from "../native-facts-file-routes";
import { nfOccurrenceV1 } from "../native-facts";

const MAX_BATCH_MODULES = 32;

/**
 * The operations of a `checked` batch (`verification: "checked"`). Each takes no operand (an
 * extraction counts when the request writes no prop type and the type lookup answers each prop
 * `unknown`), or caller content the operation checks whole at its one position: a text child
 * (`jsxTextRefusal`) or collection field entries (the decoder's descriptor rules, then canonical
 * form). The executor's finish checks with the gate's `checkKeptProjectNfV1` refuse whatever
 * normalization of its written text would, so the gate keeps the executor's NF.
 * `module.assembly.set` counts only without a record. An operation joins with zero round-trip
 * mismatches and false admits (`nf-operation-roundtrip.test.ts`); one found later leaves it.
 */
export const CHECKED_OPERATIONS: ReadonlySet<NfOperationV1["kind"]> = new Set([
  "jsx.remove",
  "jsx.property.remove",
  "jsx.move",
  "component.extract",
  "declaration.remove",
  "module.remove",
  "module.import.ensure",
  "rename",
  "parameter.remove",
  "module.create",
  "route.create",
  "route.layout",
  "route.record",
  "route.remove",
  "route.link",
  "module.assembly.set",
  "jsdoc.tag.set",
  "jsdoc.tag.remove",
  "area.record.set",
  "area.record.remove",
  "jsx.content.set",
  "collection.field.add",
  "expression.property.set",
]);

const isCheckedOperation = (operation: NfOperationV1): boolean =>
  CHECKED_OPERATIONS.has(operation.kind) &&
  (operation.kind !== "module.assembly.set" || operation.record === undefined);

/** The verification flags of a batch, or of the operations that wrote one module. */
interface VerificationFlags {
  operands: number;
  untrusted: boolean;
  unchecked: boolean;
}

/** Whether `flags` give `trusted` or `checked`, the batch rule of `Batch.finish`. */
const keptByFlags = (flags: VerificationFlags): boolean =>
  (flags.operands > 0 && !flags.untrusted) || (flags.operands === 0 && !flags.unchecked);

/** What an operation can change of one working module, compared before and after it. */
interface WriteMark {
  readonly module: WorkingModule;
  readonly root: Plain;
  readonly changed: boolean;
  readonly comments: WorkingModule["comments"];
  /** A comment table's rows: replaced by a filter or map, grown in place by a placement. */
  readonly commentRows: readonly unknown[] | undefined;
  readonly commentRowCount: number;
  readonly areaEdits: number;
  readonly instanceComment: string | undefined;
}

type AliasEntry =
  | { readonly kind: "module"; readonly path: string }
  | {
      readonly kind: "declaration" | "element";
      readonly module: WorkingModule;
      readonly tracker: Tracker;
    };

export interface Located {
  readonly module: WorkingModule;
  readonly path: Path;
  /** For a node handle, the node's path in the observed module. */
  readonly observed?: Path;
}

/**
 * Where `moveAcross` lands the element in the destination: `jsx.move` inserts it into a JSX
 * container, `component.extract` wraps it in a new component and leaves a use of that in its place.
 */
export interface NfMoveLandingV1 {
  /** The element as it lands, before the transfer's renames; by default the element at the moved path. */
  readonly node?: Plain;
  /** What takes the element's place in the source; by default nothing. */
  readonly leave?: Plain;
  /** Inserts the placed element: the inserted unit, and the element's path inside it. */
  insert(placed: Plain): { readonly unit: Tracker; readonly inner: Path };
}

export interface StatementList extends Located {
  /** The function-like node (component, function, arrow) whose parameters bind in this list, if any. */
  readonly component: Path | undefined;
}

// InlineServerFunction is matched by `isFunctionNode`'s guard, not this set.
const FUNCTION_KINDS = new Set([
  "ComponentDecl",
  "FuncDecl",
  "Arrow",
  "FunctionExpr",
  "InlineServerCallableDecl",
]);

/** A function-like node whose parameters bind in its body, an inline server function included. */
const isFunctionNode = (node: Plain): boolean =>
  FUNCTION_KINDS.has(node.kind) || InlineServerFunction.is(node);

const JSX_KINDS = new Set(["Element", "Fragment"]);

/** A module `const C = …` whose arrow initializer normalizes to an arrow `ComponentDecl`. */
const isArrowComponentDeclarator = (node: Plain): boolean => {
  if (!VarDecl.is(node)) return false;
  const target = VarDecl.target(node);
  return (
    VarDecl.declKind(node) === "const" &&
    VarDecl.type(node) === undefined &&
    Ident.is(target) &&
    isComponentDeclarationNameV1(Ident.name(target))
  );
};

/**
 * A capitalized untyped const holding a "use server" function: normalization
 * refuses the source spelling (KST_SERVER_FUNCTION_INVALID), so an operation cannot build its NF.
 */
const refuseServerComponentDeclarator = (node: Plain): never => {
  const target = VarDecl.is(node) ? VarDecl.target(node) : undefined;
  try {
    return failServerOperation(
      "a component definition is client; the server tier marker is not admitted on it",
      { declaration: target !== undefined && Ident.is(target) ? Ident.name(target) : "" },
    );
  } catch (error) {
    if (error instanceof NormalizeError) throw new OperandLoweringError(error);
    throw error;
  }
};

export function applyNfOperationsV1(input: NfOperationsInputV1): NfOperationsOutcomeV1 {
  workCount("nf.operations.applies");
  const batch = new Batch(input, true);
  return batch.apply(input.operations) ?? batch.finish(undefined, input.reseal);
}

/**
 * The module set `applyNfOperationsV1` returns for `input`, for a caller that reads only its
 * trees: the same operations and checks up to each changed module's issued NF and import
 * manifest, without printing, splicing or issuing source tables. A changed module carries no
 * source comments. A refusal the full run raises only while printing is not raised here, and
 * nothing is recorded as issued or trusted.
 */
export function applyNfOperationTreesV1(input: NfOperationsInputV1): NfOperationTreesOutcomeV1 {
  workCount("nf.operations.tree-applies");
  const batch = new Batch(input, false);
  return batch.apply(input.operations) ?? batch.finish("tree", input.reseal);
}

/** `applyNfOperationTreesV1`'s outcome. */
export type NfOperationTreesOutcomeV1 =
  | { readonly kind: "applied"; readonly files: readonly NormFile[] }
  | Extract<NfOperationsOutcomeV1, { readonly kind: "refused" }>;

/** An executor refusal: the failing operation's index in the batch, and its diagnostic. */
export type NfOperationsRefusedV1 = Extract<NfOperationsOutcomeV1, { readonly kind: "refused" }>;

/**
 * The executor's state over one basis between operations (`startNfOperationsV1`). A run is
 * `start`, `apply` of every operation, `finish`: `applyNfOperationsV1` is exactly that, so a
 * batch applied in several `apply` calls finishes as one application of their concatenated list
 * from the basis, in written text, NF, kept nodes, results, aliases and verification.
 */
export interface NfWorkingBatchV1 {
  /** Every operation applied so far, in order. */
  readonly operations: readonly NfOperationV1[];
  /**
   * Applies `operations` after those applied so far. A refusal's `index` names its operation in
   * `operations` of the whole batch; it spends the batch.
   */
  apply(operations: readonly NfOperationV1[]): NfOperationsRefusedV1 | undefined;
  /** An independent batch in the same state: applying to or finishing either leaves the other. */
  fork(): NfWorkingBatchV1;
  /**
   * The outcome of the operations applied so far, as `applyNfOperationsV1` gives it, or with
   * `"tree"` as `applyNfOperationTreesV1` does; `reseal` is `NfOperationsInputV1`'s. Finishing
   * edits the working state, so it spends the batch: fork first to continue. `printed` is the
   * changed rows of an earlier printed finish: a created module whose issued NF and import
   * manifest equal its created row's, which carries no comments, takes that row's text and file
   * instead of printing again.
   */
  finish(
    mode?: undefined,
    reseal?: NfOperationsInputV1["reseal"],
    printed?: readonly NfChangedModuleV1[],
  ): NfOperationsOutcomeV1;
  finish(mode: "tree", reseal?: NfOperationsInputV1["reseal"]): NfOperationTreesOutcomeV1;
}

/**
 * What a batch and its forks know of the trees their finishes settled, shared by all of them: each
 * root's issued NF, the issued modules that passed validation, and the roots whose import modes
 * are settled. A working tree is immutable and is shared by forks rather than copied (`fork`), so
 * each entry is a function of its tree alone. A later finish, such as the final run after a view
 * of the same candidate, issues, validates and settles only trees no finish has met.
 */
interface SettledTreesV1 {
  readonly issued: WeakMap<Plain, NormNode>;
  readonly validated: WeakSet<NormNode>;
  readonly modes: WeakSet<Plain>;
}

/** A working batch over `input.files` with `input`'s options and no operation applied yet. */
export function startNfOperationsV1(input: NfWorkingInputV1): NfWorkingBatchV1 {
  workCount("nf.operations.starts");
  return new Batch(input, true);
}

/** What a working batch reads besides its operations and the seals its finish writes. */
export type NfWorkingInputV1 = Omit<NfOperationsInputV1, "operations" | "reseal">;

/** `error`, thrown by `batch`, as the executor's refusal; anything else is thrown again. */
function refusedOf(batch: Batch, error: unknown): NfOperationsRefusedV1 {
  const index = batch.index < batch.operations.length ? batch.index : undefined;
  const settled = (
    code: string,
    message: string,
    repair: NfOperationRefusal["repair"],
  ): NfOperationsRefusedV1 => ({
    kind: "refused",
    ...(index === undefined ? {} : { index }),
    diagnostic: { code, message, repair },
  });
  if (error instanceof NfOperationRefusal) return settled(error.code, error.message, error.repair);
  if (error instanceof OperandLoweringError) {
    return settled(error.cause.code, error.cause.message, error.cause.repair);
  }
  // A tree too deep for the executor's recursive walks is one normalization refuses as well:
  // KST_SOURCE_NESTING_DEPTH_EXCEEDED, as it re-codes the host's stack overflow (`enforceSourceAstDepth`).
  if (error instanceof RangeError && error.message.includes("call stack")) {
    const depth = depthError();
    return settled(depth.code, depth.message, depth.repair);
  }
  throw error;
}

const depthError = (): NormalizeError =>
  new NormalizeError(
    "KST_SOURCE_NESTING_DEPTH_EXCEEDED",
    `source nesting exceeds the normal-form depth bound (${MAX_NF_DEPTH}); split the expression or reduce nesting`,
  );

export class Batch implements NfWorkingBatchV1 {
  readonly modules = new Map<string, WorkingModule>();
  readonly aliases = new Map<string, AliasEntry>();
  readonly results: {
    status: NfOperationResultV1["status"];
    units: (Tracker | string)[];
    scoped?: number;
    link?: NfOperationResultV1["link"];
    declarations?: NfOperationResultV1["declarations"];
    sites?: NfOperationResultV1["sites"];
  }[] = [];
  readonly createdAt = new Map<string, number>();
  readonly parsedOperands = new Map<string, ParsedOperand>();
  readonly validatedTextAtoms = new Set<string>();
  /** Shared with every fork, not copied (`SettledTreesV1`). */
  readonly settled: SettledTreesV1;
  index = 0;
  /**
   * Operands seen, and whether any, or caller content an operation checks whole (a text child, a
   * collection field), was not a host-issued fill fragment (or an edit left a refusal only
   * normalization of the written text can rule out, see `jsxRemove`).
   */
  operands = 0;
  untrusted = false;
  /** Whether an operation is outside `CHECKED_OPERATIONS`, or the caller's reseal replaced a marker. */
  unchecked = false;
  /**
   * Per module, the flags of the operations that wrote it and of the finish checks that name it.
   * A `direct` outcome's `directPaths` are the changed modules whose own flags give `direct`.
   */
  readonly moduleFlags = new Map<WorkingModule, VerificationFlags>();
  /** Whether the operand just lowered is a host-issued fill fragment placed by an insertion. */
  lastTrusted = false;
  readonly insertedUnits: {
    readonly index: number;
    readonly module: WorkingModule;
    readonly tracker: Tracker;
    readonly trusted: boolean;
  }[] = [];
  readonly removedDeclarations: {
    readonly module: WorkingModule;
    readonly scope: Tracker;
    readonly names: readonly string[];
    readonly exports: readonly string[];
    readonly id: string;
    readonly namespaces: readonly ("value" | "type")[];
  }[] = [];
  readonly instanceCommentEdits = new Map<string, string>();
  /**
   * Area comment edits per module, in batch order, with the result each operation reports and, for
   * a tag on a declaration, the declaration followed to the module's final text.
   */
  readonly areaEdits = new Map<
    WorkingModule,
    {
      readonly edits: NfAreaEditV1[];
      readonly results: Batch["results"];
      readonly statements: (Tracker | undefined)[];
    }
  >();
  readonly coveredInstances: {
    readonly root: { readonly module: WorkingModule; readonly tracker: Tracker };
    readonly members: readonly { readonly module: WorkingModule; readonly tracker: Tracker }[];
    readonly mount: { readonly module: WorkingModule; readonly tracker: Tracker };
  }[] = [];
  /** The removal by which `jsx.move` took an element to another module, with that module's path. */
  readonly departures = new Map<Transform, string>();
  /** Elements `jsx.move` placed, with the observed module and path whose text a splice keeps for them. */
  readonly moves: {
    readonly module: WorkingModule;
    readonly tracker: Tracker;
    readonly source: NormFile;
    readonly from: Path;
  }[] = [];

  /** Every operation applied so far; `index` names one of them, or their count once all applied. */
  readonly operations: NfOperationV1[] = [];

  /**
   * `attributes`: whether each operation's writes are attributed to the modules it writes, for
   * `verification`; a batch that only finishes as trees has none to report. A fork (given the
   * `settled` trees of the batch it copies) takes its modules from that batch.
   */
  constructor(
    readonly input: NfWorkingInputV1,
    readonly attributes: boolean,
    settled?: SettledTreesV1,
  ) {
    this.settled = settled ?? {
      issued: new WeakMap(),
      validated: new WeakSet(),
      modes: new WeakSet(),
    };
    if (settled === undefined)
      for (const file of input.files) this.modules.set(file.path, this.load(file));
  }

  load(file: NormFile): WorkingModule {
    const module = observedWorkingModule(file);
    const basis = printCommentBasisOf(file);
    if (basis !== null) {
      module.comments = { kind: "table", source: basis.source, table: basis.table, rows: [] };
      module.comments.rows = trackedRows(module, basis.table);
    } else if ((file.sourceComments?.rows.length ?? 0) > 0) {
      module.comments = { kind: "unavailable" };
    }
    return module;
  }

  /**
   * Each module's project import and re-export bindings, by target path, as the modules stand now
   * (`selectReclassificationV1`'s importers): a namespace import binds `*`, a re-export has no
   * local.
   */
  importerIndex(): Map<string, ReclassificationImporterV1[]> {
    const index = new Map<string, ReclassificationImporterV1[]>();
    const add = (target: string, row: ReclassificationImporterV1): void => {
      const rows = index.get(target);
      if (rows === undefined) index.set(target, [row]);
      else rows.push(row);
    };
    for (const module of this.modules.values()) {
      for (const statement of statementsOf(module.root)) {
        if (ImportDecl.is(statement) && ImportDecl.targetKind(statement) === "project") {
          const target = ImportDecl.target(statement);
          for (let at = 0; at < ImportDecl.bindingCount(statement); at += 1)
            add(target, {
              sourcePath: module.path,
              imported: ImportDecl.bindingImported(statement, at),
              local: statement.exported === true ? null : ImportDecl.bindingLocal(statement, at),
            });
        } else if (
          NamespaceImportDecl.is(statement) &&
          NamespaceImportDecl.targetKind(statement) === "project"
        )
          add(NamespaceImportDecl.target(statement), {
            sourcePath: module.path,
            imported: "*",
            local: NamespaceImportDecl.local(statement),
          });
      }
    }
    return index;
  }

  /** Whether the batch refused or finished (`NfWorkingBatchV1`). */
  #spent = false;

  #use(): void {
    if (this.#spent)
      throw new TypeError("An NF working batch is spent once it refused or finished");
  }

  apply(operations: readonly NfOperationV1[]): NfOperationsRefusedV1 | undefined {
    this.#use();
    try {
      this.applyAll(operations);
      return undefined;
    } catch (error) {
      this.#spent = true;
      return refusedOf(this, error);
    }
  }

  finish(
    mode?: undefined,
    reseal?: NfOperationsInputV1["reseal"],
    printed?: readonly NfChangedModuleV1[],
  ): NfOperationsOutcomeV1;
  finish(mode: "tree", reseal?: NfOperationsInputV1["reseal"]): NfOperationTreesOutcomeV1;
  finish(
    mode?: "tree",
    reseal?: NfOperationsInputV1["reseal"],
    printed?: readonly NfChangedModuleV1[],
  ): NfOperationsOutcomeV1 | NfOperationTreesOutcomeV1 {
    this.#use();
    this.#spent = true;
    try {
      return mode === "tree"
        ? this.settle("tree", reseal)
        : this.settle(undefined, reseal, printed);
    } catch (error) {
      return refusedOf(this, error);
    }
  }

  /** Applies `operations` after those applied so far; a refusal throws. */
  applyAll(operations: readonly NfOperationV1[]): void {
    workCount("nf.operations.applied", operations.length);
    const start = this.operations.length;
    this.operations.push(...operations);
    // A refactor operation reads and writes the batch's basis, so it is the batch's only operation.
    const refactor = this.operations.findIndex(isNfRefactorOperationV1);
    if (refactor >= 0 && this.operations.length > 1) {
      this.index = refactor;
      refuseRequest(
        refactor,
        "request-shape",
        "kind",
        `${this.operations[refactor]!.kind} must be its batch's only operation`,
      );
    }
    for (let index = start; index < this.operations.length; index += 1) {
      const operation = this.operations[index]!;
      this.index = index;
      // The operation's own flags start clear; the modules it writes take them, then the batch.
      const batch: VerificationFlags = {
        operands: this.operands,
        untrusted: this.untrusted,
        unchecked: this.unchecked,
      };
      this.operands = 0;
      this.untrusted = false;
      this.unchecked = !isCheckedOperation(operation);
      const marks = this.attributes ? this.writeMarks() : undefined;
      this.applyOne(operation);
      const own: VerificationFlags = {
        operands: this.operands,
        untrusted: this.untrusted,
        unchecked: this.unchecked,
      };
      if (marks !== undefined)
        for (const module of this.writtenSince(marks)) this.flagModule(module, own);
      this.operands += batch.operands;
      this.untrusted ||= batch.untrusted;
      this.unchecked ||= batch.unchecked;
      this.deriveImports();
    }
    this.index = this.operations.length;
  }

  /**
   * A batch in this one's state that shares no mutable state with it: every working module, with
   * its trackers, edit log, comment rows and import maps, and every table that names a module,
   * tracker or result, is copied, each object once, so the copies name each other as the
   * originals do. Trees, files, operations and transforms are immutable and shared.
   */
  fork(): Batch {
    this.#use();
    workCount("nf.operations.forks");
    const copy = new Batch(this.input, this.attributes, this.settled);
    const trackers = new Map<Tracker, Tracker>();
    const tracker = (from: Tracker): Tracker => {
      let to = trackers.get(from);
      if (to === undefined) {
        to = { path: from.path === null ? null : [...from.path], role: from.role };
        trackers.set(from, to);
      }
      return to;
    };
    const modules = new Map<WorkingModule, WorkingModule>();
    const module = (from: WorkingModule): WorkingModule => {
      let to = modules.get(from);
      if (to === undefined) {
        const comments: CommentBasis =
          from.comments.kind === "table"
            ? {
                ...from.comments,
                rows: from.comments.rows.map((row) => ({
                  row: row.row,
                  owner: tracker(row.owner),
                  anchor: row.anchor === undefined ? undefined : tracker(row.anchor),
                })),
              }
            : from.comments;
        to = {
          ...from,
          imports: [...from.imports],
          comments,
          trackers: from.trackers.map(tracker),
          inserted: from.inserted.map(tracker),
          log: [...from.log],
          renames: new Map(from.renames),
          ensured: new Map(from.ensured),
          ensuredLocals: new Set(from.ensuredLocals),
        };
        modules.set(from, to);
      }
      return to;
    };
    const results = new Map<Batch["results"][number], Batch["results"][number]>();
    const result = (from: Batch["results"][number]): Batch["results"][number] => {
      let to = results.get(from);
      if (to === undefined) {
        to = {
          ...from,
          units: from.units.map((unit) => (typeof unit === "string" ? unit : tracker(unit))),
        };
        results.set(from, to);
      }
      return to;
    };
    const held = (from: { readonly module: WorkingModule; readonly tracker: Tracker }) => ({
      module: module(from.module),
      tracker: tracker(from.tracker),
    });
    for (const [path, from] of this.modules) copy.modules.set(path, module(from));
    for (const [name, entry] of this.aliases)
      copy.aliases.set(
        name,
        entry.kind === "module" ? entry : { kind: entry.kind, ...held(entry) },
      );
    copy.results.push(...this.results.map(result));
    for (const [path, at] of this.createdAt) copy.createdAt.set(path, at);
    for (const [key, parsed] of this.parsedOperands) copy.parsedOperands.set(key, parsed);
    for (const atom of this.validatedTextAtoms) copy.validatedTextAtoms.add(atom);
    copy.operations.push(...this.operations);
    copy.index = this.index;
    copy.operands = this.operands;
    copy.untrusted = this.untrusted;
    copy.unchecked = this.unchecked;
    copy.lastTrusted = this.lastTrusted;
    for (const [from, flags] of this.moduleFlags) copy.moduleFlags.set(module(from), { ...flags });
    copy.insertedUnits.push(...this.insertedUnits.map((unit) => ({ ...unit, ...held(unit) })));
    copy.removedDeclarations.push(
      ...this.removedDeclarations.map((removed) => ({
        ...removed,
        module: module(removed.module),
        scope: tracker(removed.scope),
      })),
    );
    for (const [path, id] of this.instanceCommentEdits) copy.instanceCommentEdits.set(path, id);
    for (const [from, entry] of this.areaEdits)
      copy.areaEdits.set(module(from), {
        edits: [...entry.edits],
        results: entry.results.map(result),
        statements: entry.statements.map((statement) =>
          statement === undefined ? undefined : tracker(statement),
        ),
      });
    copy.coveredInstances.push(
      ...this.coveredInstances.map((covered) => ({
        root: held(covered.root),
        members: covered.members.map(held),
        mount: held(covered.mount),
      })),
    );
    for (const [change, path] of this.departures) copy.departures.set(change, path);
    copy.moves.push(...this.moves.map((move) => ({ ...move, ...held(move) })));
    return copy;
  }

  /** Each working module's writable state, for `writtenSince`. */
  writeMarks(): ReadonlyMap<string, WriteMark> {
    const marks = new Map<string, WriteMark>();
    for (const [path, module] of this.modules) {
      marks.set(path, {
        module,
        root: module.root,
        changed: module.changed,
        comments: module.comments,
        commentRows: module.comments.kind === "table" ? module.comments.rows : undefined,
        commentRowCount: module.comments.kind === "table" ? module.comments.rows.length : 0,
        areaEdits: this.areaEdits.get(module)?.edits.length ?? 0,
        instanceComment: this.instanceCommentEdits.get(path),
      });
    }
    return marks;
  }

  /** The working modules whose state differs from `marks`: created, replaced or written. */
  writtenSince(marks: ReadonlyMap<string, WriteMark>): readonly WorkingModule[] {
    return [...this.modules].flatMap(([path, module]) => {
      const mark = marks.get(path);
      return mark === undefined ||
        mark.module !== module ||
        mark.root !== module.root ||
        mark.changed !== module.changed ||
        mark.comments !== module.comments ||
        mark.commentRows !==
          (module.comments.kind === "table" ? module.comments.rows : undefined) ||
        mark.commentRowCount !==
          (module.comments.kind === "table" ? module.comments.rows.length : 0) ||
        mark.areaEdits !== (this.areaEdits.get(module)?.edits.length ?? 0) ||
        mark.instanceComment !== this.instanceCommentEdits.get(path)
        ? [module]
        : [];
    });
  }

  /**
   * Code an operation moves from `source` into `destination` may have been written by any earlier
   * operation on `source`: the destination takes the source's flags so far, so its own flags
   * follow the moved code, also through a chain of moves.
   */
  carryFlags(source: WorkingModule, destination: WorkingModule): void {
    const flags = this.moduleFlags.get(source);
    if (flags !== undefined) this.flagModule(destination, flags);
  }

  /** Adds `flags` to `module`'s own. */
  flagModule(module: WorkingModule, flags: Partial<VerificationFlags>): void {
    const own = this.moduleFlags.get(module) ?? { operands: 0, untrusted: false, unchecked: false };
    own.operands += flags.operands ?? 0;
    own.untrusted ||= flags.untrusted === true;
    own.unchecked ||= flags.unchecked === true;
    this.moduleFlags.set(module, own);
  }

  /** The import context of the current operation: the working modules route project bindings. */
  importContext(): ImportContext {
    return {
      index: this.index,
      knownPaths: this.modules,
      module: (path) => this.modules.get(path),
    };
  }

  /** Re-derive each changed module's value manifest from its import nodes after an operation. */
  deriveImports(): void {
    const context = this.importContext();
    for (const module of this.modules.values()) {
      if (module.changed) module.imports = deriveWorkingImports(module, context);
    }
  }

  // ---- references -------------------------------------------------------------

  module(path: string, field: string): WorkingModule {
    const module = this.modules.get(path);
    return (
      module ?? refuseApply(this.index, this.kind(), "target", `${field}: module ${path} is absent`)
    );
  }

  kind(): string {
    return this.operations[this.index]?.kind ?? "batch";
  }

  fail(reason: NfApplicationReasonV1, detail: string): never {
    return refuseApply(this.index, this.kind(), reason, detail);
  }

  refuseTextHandle(ref: unknown): void {
    if (typeof ref === "string") {
      const path = /^b3:[0-9a-f]+:([^#:]+)/u.exec(ref)?.[1] ?? "";
      refuseNf(
        "text-handle",
        path,
        "an address handle is a text position; NF operations take node handles",
      );
    }
    if (
      ref !== null &&
      typeof ref === "object" &&
      (ref as { kind?: unknown }).kind === "expression"
    ) {
      const path = (ref as { path?: unknown }).path;
      refuseNf(
        "text-handle",
        typeof path === "string" ? path : "",
        "an expression handle is a text position; NF operations take node handles",
      );
    }
  }

  handle(handle: NfNodeHandleV1): Located {
    const module = this.module(handle.path, "node handle");
    const observed = module.observed;
    if (observed === undefined) refuseStaleHandle(this.index, handle.path, handle.id);
    const found =
      handle.occurrence === undefined
        ? pathsOfId(observed.nf, handle.id)
        : (nodeAtPath(observed.nf as Plain, handle.occurrence) as NormNode | undefined)?.id ===
            handle.id
          ? [[...handle.occurrence]]
          : [];
    if (found.length === 0) refuseStaleHandle(this.index, handle.path, handle.id);
    if (found.length > 1) {
      refuseNf(
        "ambiguous-node",
        handle.path,
        `node ${handle.id} occurs ${found.length} times in ${handle.path}; target an enclosing node or a named reference`,
      );
    }
    const tracker: Tracker = { path: [...found[0]!], role: "ref" };
    for (const change of module.log) {
      applyTransform(tracker, change);
      if (tracker.path !== null) continue;
      const destination = this.departures.get(change);
      if (destination !== undefined) {
        this.fail(
          "moved",
          `node ${handle.id} moved to ${destination} earlier in this batch; use that operation's result`,
        );
      }
      this.fail("target", `node ${handle.id} was replaced earlier in this batch`);
    }
    return { module, path: tracker.path!, observed: found[0]! };
  }

  alias(alias: NfAliasV1, kinds: readonly AliasEntry["kind"][]): AliasEntry {
    const entry = this.aliases.get(alias.name);
    if (entry === undefined)
      this.fail("alias", `alias ${alias.name} is not defined earlier in this batch`);
    if (!kinds.includes(entry.kind))
      this.fail("alias", `alias ${alias.name} names a ${entry.kind}`);
    return entry;
  }

  aliasLocated(alias: NfAliasV1, kinds: readonly ("declaration" | "element")[]): Located {
    const entry = this.alias(alias, kinds);
    if (entry.kind === "module") return this.fail("alias", `alias ${alias.name} names a module`);
    if (entry.tracker.path === null)
      this.fail("alias", `alias ${alias.name} was replaced earlier in this batch`);
    return { module: entry.module, path: entry.tracker.path };
  }

  defineAlias(name: string | undefined, entry: AliasEntry): void {
    if (name === undefined) return;
    if (this.aliases.has(name))
      refuseRequest(this.index, "request-shape", "as", `alias ${name} is already defined`);
    this.aliases.set(name, entry);
  }

  componentAt(module: WorkingModule, name: string): number {
    const index = statementsOf(module.root).findIndex(
      (node) => ComponentDecl.is(node) && ComponentDecl.name(node) === name,
    );
    return index >= 0
      ? index
      : this.fail("target", `component ${name} is absent from ${module.path}`);
  }

  componentBlock(module: WorkingModule, componentIndex: number): Path {
    const component = statementsOf(module.root)[componentIndex]!;
    if (!ComponentDecl.is(component))
      return this.fail("target", `node ${componentIndex} of ${module.path} is not a component`);
    return [componentIndex, ComponentDecl.bodySlot(component)];
  }

  component(ref: NfComponentRefV1): Located {
    const module = this.module(ref.path, "component");
    return { module, path: [this.componentAt(module, ref.name)] };
  }

  declaration(ref: NfDeclarationRefV1): Located {
    const module = this.module(ref.path, "declaration");
    const list =
      ref.scope === "module"
        ? []
        : this.componentBlock(module, this.componentAt(module, ref.component));
    const owner = nodeAtPath(module.root, list)!;
    const index = statementsOf(owner).findIndex(
      (node) =>
        !isImportNode(node) &&
        node.kind !== "ComponentDecl" &&
        declaredNames(node).includes(ref.name),
    );
    if (index < 0) this.fail("target", `declaration ${ref.name} is absent from ${ref.path}`);
    return { module, path: [...list, index] };
  }

  owner(owner: NfOwnerV1): StatementList {
    this.refuseTextHandle(owner);
    const ref = owner as Exclude<typeof owner, string | { kind: "expression" }>;
    if (ref.kind === "module")
      return { module: this.module(ref.path, "owner"), path: [], component: undefined };
    if (ref.kind === "component") {
      const located = this.component(ref);
      return {
        module: located.module,
        path: this.componentBlock(located.module, located.path[0]!),
        component: located.path,
      };
    }
    if (ref.kind === "alias") {
      const entry = this.alias(ref, ["module", "declaration"]);
      if (entry.kind === "module")
        return { module: this.module(entry.path, "owner"), path: [], component: undefined };
      const located = this.aliasLocated(ref, ["declaration"]);
      const node = nodeAtPath(located.module.root, located.path)!;
      if (node.kind !== "ComponentDecl" || located.path.length !== 1) {
        this.fail("alias", `alias ${ref.name} does not name a component`);
      }
      return {
        module: located.module,
        path: this.componentBlock(located.module, located.path[0]!),
        component: located.path,
      };
    }
    const located = this.handle(ref);
    const node = nodeAtPath(located.module.root, located.path)!;
    if (node.kind !== "Block")
      this.fail("target", `owner node ${ref.id} is a ${node.kind}, not a block`);
    const parent = nodeAtPath(located.module.root, located.path.slice(0, -1))!;
    return {
      ...located,
      component: isFunctionNode(parent) ? located.path.slice(0, -1) : undefined,
    };
  }

  /** Index in `list` where a placement inserts. */
  placement(list: StatementList, placement: NfPlacementV1): number {
    const owner = nodeAtPath(list.module.root, list.path)!;
    if (typeof placement !== "object" || placement === null) {
      refuseRequest(
        this.index,
        "request-shape",
        "placement",
        'placement is { kind: "start" } or { kind: "before" | "after", target }',
      );
    }
    if (placement.kind === "start") {
      const statements = statementsOf(owner);
      const index = statements.findIndex(
        (node) => !isDirectiveStatement(node) && !(list.path.length === 0 && isImportNode(node)),
      );
      return index < 0 ? statements.length : index;
    }
    const target: unknown = (placement as { target?: unknown }).target;
    if (
      (placement.kind !== "before" && placement.kind !== "after") ||
      (typeof target !== "string" && (typeof target !== "object" || target === null))
    ) {
      refuseRequest(
        this.index,
        "request-shape",
        "placement",
        'placement is { kind: "start" } or { kind: "before" | "after", target }',
      );
    }
    this.refuseTextHandle(target);
    const ref = placement.target as Exclude<
      typeof placement.target,
      string | { kind: "expression" }
    >;
    const located =
      ref.kind === "declaration"
        ? this.declaration(ref)
        : ref.kind === "component"
          ? this.component(ref)
          : ref.kind === "alias"
            ? this.aliasLocated(ref, ["declaration"])
            : this.handle(ref);
    if (located.module !== list.module || !samePath(located.path.slice(0, -1), list.path)) {
      this.fail(
        "placement",
        "placement target is not a direct member of the owner's statement list",
      );
    }
    return located.path.at(-1)! + (placement.kind === "after" ? 1 : 0);
  }

  declarationTarget(
    target: Extract<NfOperationV1, { kind: "declaration.replace" }>["target"],
    component = false,
  ): Located {
    this.refuseTextHandle(target);
    const ref = target as Exclude<typeof target, string | { kind: "expression" }>;
    const located =
      ref.kind === "declaration"
        ? this.declaration(ref)
        : ref.kind === "alias"
          ? this.aliasLocated(ref, ["declaration"])
          : this.handle(ref);
    const node = nodeAtPath(located.module.root, located.path)!;
    const parent = nodeAtPath(located.module.root, located.path.slice(0, -1))!;
    if (node.kind === "ComponentDecl" && !component)
      this.fail("target", "the target is a component; use a component operation");
    if (
      (category(node) === undefined && !(component && ComponentDecl.is(node))) ||
      (parent.kind !== "Module" && parent.kind !== "Block")
    ) {
      this.fail(
        "declaration",
        `the target is a ${node.kind}, not a variable, function, class or type declaration`,
      );
    }
    return located;
  }

  element(target: Extract<NfOperationV1, { kind: "jsx.replace" }>["target"]): Located {
    this.refuseTextHandle(target);
    const ref = target as Exclude<typeof target, string | { kind: "expression" }>;
    const located = ref.kind === "alias" ? this.aliasLocated(ref, ["element"]) : this.handle(ref);
    const node = nodeAtPath(located.module.root, located.path)!;
    if (!JSX_KINDS.has(node.kind))
      this.fail("target", `the target is a ${node.kind}, not a JSX element or fragment`);
    return located;
  }

  /** A component's container: its one unconditional returned element or fragment. */
  container(parent: Extract<NfOperationV1, { kind: "jsx.insert" }>["parent"]): Located {
    this.refuseTextHandle(parent);
    const ref = parent as Exclude<typeof parent, string | { kind: "expression" }>;
    if (ref.kind !== "component") return this.element(ref);
    const located = this.component(ref);
    const block = this.componentBlock(located.module, located.path[0]!);
    const body = nodeAtPath(located.module.root, block)!;
    let returns = 0;
    // Runtime-analysis walker: counts the returns the component body executes.
    const count = (node: Plain): void => {
      if (node.kind === "Arrow" || node.kind === "FunctionExpr" || node.kind === "FuncDecl") return;
      if (node.kind === "Return") returns += 1;
      forEachRuntimeChild(node, count);
    };
    count(body);
    const statements = statementsOf(body);
    const index = statements.findIndex((node) => node.kind === "Return");
    const returned = index < 0 ? undefined : statements[index]!;
    const value =
      returned !== undefined && Return.is(returned) ? Return.value(returned) : undefined;
    if (returns !== 1 || value === undefined || !JSX_KINDS.has(value.kind)) {
      this.fail(
        "target",
        `component ${ref.name} does not return one JSX element or fragment unconditionally; ` +
          "address the exact JSX container with a node handle",
      );
    }
    return { module: located.module, path: [...block, index, Return.slots.value] };
  }

  // ---- operands ----------------------------------------------------------------

  /** Lowered operand nodes for `slot`, with the module's import renames applied. */
  operand(
    module: WorkingModule,
    slot: Slot,
    form: OperandForm | "declaration",
    source: NfOperandV1,
    coveredInstance = false,
    /**
     * The host composed `source` from the batch's own names and the host's type answers (a
     * component `component.extract` declares): lowered and checked as an operand, but no caller
     * content, so it does not keep the batch from `checked`.
     */
    composed = false,
  ): readonly Plain[] {
    if (!composed) this.operands += 1;
    // Covered catalog updates also replace members with exact host-issued fill fragments.
    // Ordinary replacement retains its existing verification contract.
    this.lastTrusted =
      typeof source !== "string" &&
      isTrustedNfOperandV1(source) &&
      (!slot.replace || coveredInstance);
    if (!this.lastTrusted) this.untrusted = true;
    if (typeof source !== "string") {
      if (!isTrustedNfOperandV1(source)) {
        validateRawNfNodes(source.nodes, this.validatedTextAtoms, (detail) =>
          refuseNf("unsupported-construct", module.path, detail),
        );
      }
      return source.nodes.map((node) =>
        renameFragment(node, module.renames, (detail) => this.fail("alias", detail)),
      );
    }
    const parsed = this.parsedOperand(
      source,
      form === "declaration" ? "statement" : form,
      module.path,
    );
    if (operandHasComment(parsed)) {
      refuseNf(
        "comment-placement",
        module.path,
        "operand source holds a comment; NF operations cannot attach it. Add it with a comment edit",
      );
    }
    if (parsed.exported && slot.parent.length > 0)
      this.fail("declaration", "only a module-scope declaration can be exported");
    this.shape(() => checkOperandAliases(parsed, module.renames));
    const imports = module.imports.flatMap((binding) => [
      binding,
      ...[...module.renames].flatMap(([requested, local]) =>
        local === binding.local && requested !== local ? [{ ...binding, local: requested }] : [],
      ),
    ]);
    const lowered = lowerOperand(
      {
        path: module.path,
        root: module.root,
        imports,
        knownPaths: this.modules,
        catalogRecords: this.input.catalogRecords,
      },
      slot,
      parsed,
    );
    return lowered.map((node) =>
      renameFragment(node, module.renames, (detail) => this.fail("alias", detail)),
    );
  }

  parsedOperand(source: string, form: OperandForm, path: string): ParsedOperand {
    const key = `${path.endsWith(".tsx") ? "tsx" : "ts"}\0${form}\0${source}`;
    const existing = this.parsedOperands.get(key);
    if (existing !== undefined) return existing;
    const parsed = this.shape(() => parseOperand(source, form, path));
    this.parsedOperands.set(key, parsed);
    return parsed;
  }

  // ---- edits -------------------------------------------------------------------

  insert(module: WorkingModule, parent: Path, index: number, nodes: readonly Plain[]): Tracker[] {
    // The module's assembly record stays its last statement: code lands before it.
    if (parent.length === 0) index = Math.min(index, codeLength(module.root));
    module.root = spliceAt(module.root, parent, index, 0, nodes);
    module.changed = true;
    const change = { kind: "insert" as const, parent: [...parent], index, count: nodes.length };
    module.log.push(change);
    transform(module, change);
    const trackers = nodes.map((_node, offset) => {
      markInserted(module, [...parent, index + offset]);
      const tracker = track(module, [...parent, index + offset]);
      this.insertedUnits.push({ index: this.index, module, tracker, trusted: this.lastTrusted });
      return tracker;
    });
    if (parent.length === 0) this.ensureCollectionMarker(module, nodes);
    return trackers;
  }

  /**
   * A module that gains a `CollectionDecl` imports its marker callee, `collection` from
   * `karst/db`, unless a value binding or namespace of that package already supplies it.
   */
  ensureCollectionMarker(module: WorkingModule, nodes: readonly Plain[]): void {
    if (!nodes.some((node) => collectionDeclarationCall(node) !== undefined)) return;
    const marked = statementsOf(module.root).some(
      (node) =>
        node.exported !== true &&
        (ImportDecl.is(node)
          ? ImportDecl.targetKind(node) === "package" &&
            ImportDecl.target(node) === "karst/db" &&
            Array.from({ length: ImportDecl.bindingCount(node) }, (_, at) => at).some(
              (at) =>
                ImportDecl.bindingMode(node, at) === "value" &&
                ImportDecl.bindingImported(node, at) === "collection",
            )
          : NamespaceImportDecl.is(node) &&
            NamespaceImportDecl.mode(node) === "value" &&
            NamespaceImportDecl.targetKind(node) === "package" &&
            NamespaceImportDecl.target(node) === "karst/db"),
    );
    if (!marked)
      ensureImport(this.importContext(), module, {
        kind: "package",
        packageName: "karst/db",
        exportName: "collection",
      });
  }

  replace(module: WorkingModule, path: Path, node: Plain): Tracker {
    module.root = replaceAt(module.root, path, node);
    module.changed = true;
    const change = { kind: "replace" as const, at: [...path] };
    module.log.push(change);
    transform(module, change);
    markInserted(module, path);
    const tracker = track(module, path);
    this.insertedUnits.push({ index: this.index, module, tracker, trusted: this.lastTrusted });
    this.ensureCollectionMarker(module, [statementsOf(module.root)[path[0]!]!]);
    return tracker;
  }

  removeDeclaration(module: WorkingModule, path: Path, id = ""): void {
    const old = nodeAtPath(module.root, path)!;
    const names = declaredNames(old);
    this.removedDeclarations.push({
      module,
      scope: track(module, path.slice(0, -1), "row"),
      names,
      exports:
        path.length !== 1
          ? []
          : old.defaultExport === true
            ? ["default", ...names]
            : old.exported === true
              ? names
              : [],
      id,
      namespaces: spacesOf(old),
    });
    this.remove(module, path);
  }

  remove(module: WorkingModule, path: Path): void {
    module.root = spliceAt(module.root, path.slice(0, -1), path.at(-1)!, 1, []);
    module.changed = true;
    const change = { kind: "remove" as const, parent: path.slice(0, -1), index: path.at(-1)! };
    module.log.push(change);
    transform(module, change);
  }

  /**
   * Route operations edit the one `createRouter` table; a file-pages project
   * has none: its pages are files, and the refusal names the file edit that does the operation.
   */
  refuseFileRoutes(operation: Extract<NfOperationV1, { kind: `route.${string}` }>): void {
    const routing = this.input.routing;
    if (routing?.pages !== "files") return;
    const directory = routing.directory;
    const pageFile = (path: string) => (path.startsWith(`${directory}/`) ? path : undefined);
    const stem = (path: string) => path.replace(/\.[cm]?[jt]sx?$/u, "");
    // A file stem with route files under its folder is a layout; its page at the same path is `index`.
    const hasChildren = (fileStem: string) =>
      [...this.modules.keys()].some((path) => path.startsWith(`${fileStem}/`));
    let expected: string;
    let edit: NfFilePageEditV1;
    switch (operation.kind) {
      case "route.create": {
        const parent =
          operation.parent?.kind === "route" ? pageFile(operation.parent.path) : undefined;
        // Under a parent page file the child goes in that file's folder, inside its groups.
        const base =
          parent === undefined
            ? `${directory}${routeFileOfPathV1(
                operation.parent?.kind === "route"
                  ? routeFullPathV1(operation.parent.fullPath, operation.path)
                  : operation.path,
              )}`
            : `${stem(parent)}${routeFileOfPathV1(operation.path)}`;
        const file = `${base.endsWith("/index") || !hasChildren(base) ? base : `${base}/index`}.tsx`;
        const info =
          operation.record !== undefined
            ? `, and its route export sets info: { record: ${JSON.stringify(operation.record)} }`
            : operation.list !== undefined
              ? `, and its route export sets info: { list: ${JSON.stringify(operation.list)} }`
              : "";
        // A leaf parent's file would become the layout of its new folder, and its path would stop
        // matching a page; its page moves to the folder's `index`.
        const moveTo =
          parent !== undefined && !hasChildren(stem(parent))
            ? `${stem(parent)}/index${parent.slice(stem(parent).length)}`
            : undefined;
        expected =
          `create ${file} whose default export is the page${info}` +
          (moveTo === undefined || operation.parent?.kind !== "route"
            ? ""
            : `, and move ${parent} to ${moveTo} so ${operation.parent.fullPath} keeps its page`);
        edit = moveTo === undefined ? { file } : { file, moveFrom: parent, moveTo };
        break;
      }
      case "route.layout":
        expected =
          `in the module that renders <Router />, render the layout as Router's render-prop child: ` +
          `<Router>{(props) => <${operation.component.name}>{props.children}</${operation.component.name}>}</Router>`;
        edit = {};
        break;
      case "route.remove": {
        const file = pageFile(operation.component.path);
        expected =
          file === undefined
            ? `remove the page file under ${directory} whose default export renders ${operation.component.name}`
            : `remove ${file}`;
        edit = file === undefined ? {} : { file };
        break;
      }
      case "route.record": {
        const file = pageFile(operation.component.path);
        const key = operation.key ?? "record";
        const target =
          file ?? `the page file under ${directory} that renders ${operation.component.name}`;
        expected =
          operation.record === undefined
            ? `remove info.${key} from the route export of ${target}`
            : `set info: { ${key}: ${JSON.stringify(operation.record)} } in the route export of ${target}`;
        edit = file === undefined ? {} : { file };
        break;
      }
      case "route.link":
        expected = `add the page that renders ${operation.component.name} to its navigation's items`;
        edit = {};
        break;
    }
    refuseFilePageRoute(this.index, operation.kind, directory, expected, edit);
  }

  applyOne(operation: NfOperationV1): void {
    switch (operation.kind) {
      case "module.create":
        return this.moduleCreate(operation);
      case "module.remove":
        return this.moduleRemove(operation);
      case "module.assembly.set":
        return this.moduleAssemblySet(operation);
      case "route.create":
        this.refuseFileRoutes(operation);
        return this.routeCreate(operation);
      case "route.layout":
        this.refuseFileRoutes(operation);
        return this.routeLayout(operation);
      case "route.remove":
        this.refuseFileRoutes(operation);
        return this.routeRemove(operation);
      case "route.record":
        this.refuseFileRoutes(operation);
        return this.routeRecord(operation);
      case "route.link":
        this.refuseFileRoutes(operation);
        return this.routeLinkRow(operation);
      case "collection.field.add":
        return this.collectionFieldAdd(operation);
      case "module.import.ensure": {
        const module = this.module(operation.module.path, "module");
        const { status } = ensureImport(this.importContext(), module, operation.binding);
        this.results.push({ status, units: [] });
        return;
      }
      case "declaration.create":
        return this.declarationCreate(operation);
      case "declaration.replace":
        return this.declarationReplace(operation);
      case "declaration.remove": {
        const { module, path } = this.declarationTarget(operation.target, true);
        if (operation.comments === "remove") dropRemovedComments(module, path);
        refuseCommentLoss(module, path);
        // A leading declaration comment also needs an explicit successor before removal.
        if (
          module.comments.kind === "table" &&
          module.comments.rows.some(
            (row) => row.owner.path !== null && isPrefix(path, row.owner.path),
          )
        ) {
          refuseInstanceCommentV1(
            "",
            module.path,
            "the removed declaration owns a comment; move or delete it explicitly",
          );
        }
        this.removeDeclaration(module, path);
        this.results.push({ status: "changed", units: [] });
        return;
      }
      case "instance.update":
        return this.instanceUpdate(operation);
      case "jsx.insert":
        return this.jsxInsert(operation);
      case "jsx.replace":
        return this.jsxReplace(operation);
      case "jsx.remove":
        return this.jsxRemove(operation);
      case "jsx.move":
        return this.jsxMove(operation);
      case "jsx.property.set":
        return this.jsxPropertySet(operation);
      case "jsx.property.remove":
        return this.jsxPropertyRemove(operation);
      case "jsx.content.set":
        return this.jsxContentSet(operation);
      case "expression.replace":
        return this.expressionReplace(operation);
      case "expression.element.insert":
        return this.expressionElementInsert(operation);
      case "expression.property.set":
        return this.expressionPropertySet(operation);
      case "jsdoc.tag.set":
      case "jsdoc.tag.remove":
        return this.areaTag(operation);
      case "area.record.set":
        return this.areaRecordSet(operation);
      case "area.record.remove":
        return this.areaRecordRemove(operation);
      case "rename":
        return applyRenameV1(this, operation);
      case "parameter.add":
      case "parameter.remove":
        return applyParameterOperationV1(this, operation);
      case "component.extract":
        return componentExtract(this, operation);
      default:
        return refuseRequest(
          this.index,
          "request-shape",
          "kind",
          `operation ${(operation as { kind?: unknown }).kind as string} is not in the NF operation subset`,
        );
    }
  }

  /**
   * An area tag edit is checked against its target now and written to the module's final text when
   * the batch finishes (`finishAreaEdits`), where its result's status is set. A declaration target
   * is followed through the batch's later edits to the statement the final text holds.
   */
  areaTag(operation: Extract<NfOperationV1, { kind: "jsdoc.tag.set" | "jsdoc.tag.remove" }>): void {
    const tag: unknown = operation.tag;
    if (tag !== "area") {
      refuseRequest(
        this.index,
        "request-shape",
        "tag",
        `${operation.kind} edits only the area tag, not ${JSON.stringify(tag)}`,
      );
    }
    const value: unknown = operation.kind === "jsdoc.tag.set" ? operation.value : undefined;
    if (
      operation.kind === "jsdoc.tag.set" &&
      (typeof value !== "string" || !AREA_SLUG.test(value))
    ) {
      refuseRequest(
        this.index,
        "request-shape",
        "value",
        `an area slug is [a-z][a-z0-9-]*, not ${JSON.stringify(value)}`,
      );
    }
    const target: unknown = operation.target;
    this.refuseTextHandle(target);
    const kind =
      target !== null && typeof target === "object"
        ? (target as { readonly kind?: unknown }).kind
        : undefined;
    if (kind !== "node" && kind !== "module" && kind !== "alias") {
      refuseRequest(
        this.index,
        "request-shape",
        "target",
        'a tag target is a node handle, { kind: "module", path } or an alias',
      );
    }
    const ref = target as NfNodeHandleV1 | NfModuleRefV1 | NfAliasV1;
    const aliased = ref.kind === "alias" ? this.alias(ref, ["module", "declaration"]) : undefined;
    let module: WorkingModule;
    let statement: Tracker | undefined;
    let unit: Tracker | string;
    if (ref.kind === "module" || aliased?.kind === "module") {
      module = this.module(
        ref.kind === "module"
          ? ref.path
          : (aliased as Extract<AliasEntry, { kind: "module" }>).path,
        "target",
      );
      unit = module.path;
    } else {
      const located =
        ref.kind === "alias"
          ? this.aliasLocated(ref, ["declaration"])
          : this.handle(ref as NfNodeHandleV1);
      const node = nodeAtPath(located.module.root, located.path)!;
      if (located.path.length !== 1 || areaDefaultStatementV1(node)) {
        this.fail(
          "target",
          `${ref.kind === "alias" ? `alias ${ref.name}` : `node ${(ref as NfNodeHandleV1).id}`} is a ${node.kind}, ` +
            'not a module declaration; a tag above it is the module default, which { kind: "module", path } sets',
        );
      }
      module = located.module;
      // A `row` tracker follows a replacement of the declaration, which keeps its leading comments, and ends with its removal.
      statement = track(module, located.path, "row");
      unit = track(module, located.path);
    }
    this.areaEdit(
      module,
      operation.kind === "jsdoc.tag.set"
        ? { kind: operation.kind, index: this.index, statement: undefined, value: value as string }
        : { kind: operation.kind, index: this.index, statement: undefined },
      unit,
      statement,
    );
  }

  areaRecordSet(operation: Extract<NfOperationV1, { kind: "area.record.set" }>): void {
    const record: unknown = operation.record;
    const fields =
      record !== null && typeof record === "object" && !Array.isArray(record)
        ? (record as Readonly<Record<string, unknown>>)
        : undefined;
    const slug = (field: unknown) => typeof field === "string" && AREA_SLUG.test(field);
    if (
      fields === undefined ||
      Object.keys(fields).some((key) => !["slug", "name", "parent", "description"].includes(key)) ||
      !slug(fields.slug) ||
      (fields.parent !== undefined && !slug(fields.parent)) ||
      [fields.name, fields.description].some(
        (field) => field !== undefined && (typeof field !== "string" || field.trim() === ""),
      )
    ) {
      refuseRequest(
        this.index,
        "request-shape",
        "record",
        "an area record is { slug, name?, parent?, description? }: slug and parent " +
          "are [a-z][a-z0-9-]*, name and description strings that are not blank",
      );
    }
    const replaces: unknown = operation.replaces;
    if (replaces !== undefined && !slug(replaces)) {
      refuseRequest(
        this.index,
        "request-shape",
        "replaces",
        `replaces names a record by its slug, not ${JSON.stringify(replaces)}`,
      );
    }
    const module = this.module(operation.module.path, "module");
    const { slug: recordSlug, name, parent, description } = fields as unknown as NfAreaRecordV1;
    this.areaEdit(
      module,
      {
        kind: "area.record.set",
        index: this.index,
        record: {
          slug: recordSlug,
          ...(name === undefined ? {} : { name }),
          ...(parent === undefined ? {} : { parent }),
          ...(description === undefined ? {} : { description }),
        },
        ...(replaces === undefined ? {} : { replaces: replaces as string }),
      },
      module.path,
    );
  }

  areaRecordRemove(operation: Extract<NfOperationV1, { kind: "area.record.remove" }>): void {
    const slug: unknown = operation.slug;
    if (typeof slug !== "string" || !AREA_SLUG.test(slug)) {
      refuseRequest(
        this.index,
        "request-shape",
        "slug",
        `an area slug is [a-z][a-z0-9-]*, not ${JSON.stringify(slug)}`,
      );
    }
    const module = this.module(operation.module.path, "module");
    this.areaEdit(
      module,
      { kind: "area.record.remove", index: this.index, slug: slug as string },
      module.path,
    );
  }

  areaEdit(
    module: WorkingModule,
    edit: NfAreaEditV1,
    unit: Tracker | string,
    statement?: Tracker,
  ): void {
    const result: Batch["results"][number] = { status: "unchanged", units: [unit] };
    this.results.push(result);
    const entry = this.areaEdits.get(module) ?? { edits: [], results: [], statements: [] };
    this.areaEdits.set(module, entry);
    entry.edits.push(edit);
    entry.results.push(result);
    entry.statements.push(statement);
  }

  /**
   * Writes `module`'s area edits to the text of `file`, its final text (its observed text when the
   * batch leaves its code as it was), and sets each operation's status. A tag names the statement
   * its declaration is in that text. Undefined when the text stays as it was.
   */
  finishAreaEdits(
    module: WorkingModule,
    file: NormFile,
  ): ReturnType<typeof applyAreaEditsV1> | undefined {
    const entry = this.areaEdits.get(module)!;
    const edits = entry.edits.map((edit, at): NfAreaEditV1 => {
      const statement = entry.statements[at];
      if (
        statement === undefined ||
        (edit.kind !== "jsdoc.tag.set" && edit.kind !== "jsdoc.tag.remove")
      )
        return edit;
      if (statement.path === null) {
        this.index = edit.index;
        this.fail("target", `the declaration ${edit.kind} names is removed later in this batch`);
      }
      return { ...edit, statement: statement.path[0]! };
    });
    const edited = applyAreaEditsV1(file, edits, (index) => {
      this.index = index;
    });
    this.index = this.operations.length;
    edited.statuses.forEach((status, at) => {
      entry.results[at]!.status = status;
    });
    return edited.hunks.length === 0 ? undefined : edited;
  }

  moduleCreate(operation: Extract<NfOperationV1, { kind: "module.create" }>): void {
    this.createModule(operation.path);
    this.defineAlias(operation.as, { kind: "module", path: operation.path });
    this.results.push({ status: "created", units: [operation.path] });
  }

  /** A new empty module at `path`, which the batch must give a declaration (`empty-module`). */
  createModule(path: string): WorkingModule {
    if (!isCanonicalProjectModulePath(path)) {
      refuseRequest(
        this.index,
        "invalid-path",
        "path",
        `${JSON.stringify(path)} is not a canonical .ts or .tsx module path`,
      );
    }
    if (this.modules.has(path)) refuseNf("name-collision", path, `module ${path} already exists`);
    const stem = stripProjectExtension(path);
    const sibling = [".ts", ".tsx"]
      .map((extension) => `${stem}${extension}`)
      .find((candidate) => candidate !== path && this.modules.has(candidate));
    if (sibling !== undefined)
      refuseNf("name-collision", path, `module ${path} would make imports of ${stem} ambiguous`);
    const module: WorkingModule = {
      path,
      observed: undefined,
      root: { kind: "Module", atoms: [], children: [] },
      imports: [],
      comments: { kind: "none" },
      trackers: [],
      inserted: [],
      log: [],
      changed: true,
      created: true,
      renames: new Map(),
      ensured: new Map(),
      ensuredLocals: new Set(),
    };
    this.modules.set(path, module);
    this.createdAt.set(path, this.index);
    return module;
  }

  /**
   * A module of imports only goes whole. A missing module refuses `target`; comments refuse, since
   * removal gives them no successor, unless `comments: "remove"` takes them along. An area record
   * is not the module's code, so it refuses even then, unless an earlier `area.record.remove` of
   * the batch removes it: then it goes with the module, and so does a block it leaves empty.
   */
  moduleRemove(operation: Extract<NfOperationV1, { kind: "module.remove" }>): void {
    const path = operation.path;
    const module = this.module(path, "path");
    if (codeLength(module.root) !== statementsOf(module.root).length) {
      refuseRemoval(
        path,
        "assembly-record",
        `module ${path} holds an assembly record; remove the record first`,
      );
    }
    if (
      statementsOf(module.root).some(
        (node) => !(isImportNode(node) && node.exported !== true) && !isDirectiveStatement(node),
      )
    ) {
      refuseRemoval(
        path,
        "declarations",
        `module ${path} still has declarations; remove them first`,
      );
    }
    const importer = [...this.modules.values()].find(
      (other) => other !== module && importsProjectModule(other, path),
    );
    if (importer !== undefined)
      refuseRemoval(path, "importers", `${importer.path} still imports ${path}`);
    const pending = this.areaEdits.get(module);
    const written = pending?.edits.find((edit) => edit.kind !== "area.record.remove");
    if (written !== undefined) {
      refuseNf(
        "comment-placement",
        path,
        `operation ${written.index} edits the area comments of ${path}, which would go with the module`,
      );
    }
    const removing = new Set(
      pending?.edits.flatMap((edit) => (edit.kind === "area.record.remove" ? [edit.slug] : [])),
    );
    if (pending !== undefined) {
      // The removals are checked, and their statuses set, on the module's text now: it is not printed.
      const index = this.index;
      if (module.observed === undefined) {
        this.index = pending.edits[0]!.index;
        this.fail("target", `${path} holds no area record of ${[...removing][0]!}`);
      }
      this.finishAreaEdits(module, module.observed);
      this.index = index;
    }
    // A removed record is the one module-level block holding its slug. A second comment holding
    // the slug (a trailing or nested block the area reader ignores) is not removed, so it refuses.
    const held = (slug: string) =>
      module.comments.kind !== "table"
        ? 0
        : module.comments.rows.filter(
            ({ row }) => withoutAreaRecordsV1(row.text, new Set([slug])) !== row.text,
          ).length;
    const removed = new Set([...removing].filter((slug) => held(slug) === 1));
    const rows =
      module.comments.kind === "table"
        ? module.comments.rows.filter(({ row }) => withoutAreaRecordsV1(row.text, removed) !== null)
        : [];
    if (
      module.comments.kind === "unavailable" ||
      (rows.length > 0 && operation.comments !== "remove")
    ) {
      refuseNf(
        "comment-placement",
        path,
        `module ${path} holds comments; move or delete them explicitly`,
      );
    }
    const record = rows.find(
      ({ row }) => areaJsdocLinesV1(withoutAreaRecordsV1(row.text, removed)!).records.length > 0,
    );
    if (record !== undefined) {
      refuseNf(
        "comment-placement",
        path,
        `module ${path} holds the area record ${JSON.stringify(record.row.text)}; move it to another module first`,
      );
    }
    this.modules.delete(path);
    this.results.push({ status: "changed", units: [] });
  }

  moduleAssemblySet(operation: Extract<NfOperationV1, { kind: "module.assembly.set" }>): void {
    const module = this.module(operation.module.path, "module");
    const fault =
      operation.record === undefined ? undefined : assemblyRecordFaultV1(operation.record);
    if (fault !== undefined)
      refuseRequest(this.index, "request-shape", "record", `malformed assembly record: ${fault}`);
    // Every written record is sealed, so a read never checks the seal.
    if (
      operation.record !== undefined &&
      assemblyRecordSealV1(operation.record) !== operation.record.seal
    ) {
      refuseRequest(
        this.index,
        "request-shape",
        "record",
        "assembly record seal does not match its fields; seal the record before setting it",
      );
    }
    const at = codeLength(module.root);
    const old = statementsOf(module.root)[at];
    const node: Plain | undefined =
      operation.record === undefined
        ? undefined
        : { kind: "Assembly", atoms: assemblyRecordAtomsV1(operation.record), children: [] };
    if (
      old === undefined
        ? node === undefined
        : node !== undefined && issue(node).id === issue(old).id
    ) {
      this.results.push({ status: "unchanged", units: [] });
      return;
    }
    if (node === undefined) this.remove(module, [at]);
    else {
      module.root = spliceAt(module.root, [], at, old === undefined ? 0 : 1, [node]);
      module.changed = true;
      const change =
        old === undefined
          ? { kind: "insert" as const, parent: [], index: at, count: 1 }
          : { kind: "replace" as const, at: [at] };
      module.log.push(change);
      transform(module, change);
    }
    this.results.push({ status: old === undefined ? "created" : "changed", units: [] });
  }

  /**
   * The new entries go last in the declaration's fields object, in the order given. Each is checked
   * by the collection decoder's descriptor rules against the declared names and the collections of
   * the working candidate, and written in the canonical form the decoder reads back.
   */
  collectionFieldAdd(operation: Extract<NfOperationV1, { kind: "collection.field.add" }>): void {
    const name: unknown = operation.collection;
    if (typeof name !== "string" || name.length === 0) {
      refuseRequest(
        this.index,
        "request-shape",
        "collection",
        "collection is a nonempty collection name",
      );
    }
    const fields: unknown = operation.fields;
    if (
      !Array.isArray(fields) ||
      fields.length === 0 ||
      fields.some(
        (entry: unknown) =>
          entry === null ||
          typeof entry !== "object" ||
          typeof (entry as { name?: unknown }).name !== "string",
      )
    ) {
      refuseRequest(
        this.index,
        "request-shape",
        "fields",
        "fields is a nonempty list of { name, type, ... }",
      );
    }
    const module = this.module(operation.module.path, "module");
    const refuse = (
      reason: NfCollectionFieldReasonV1,
      message: string,
      field?: { readonly name: string; readonly rule?: string },
    ): never => refuseCollectionField(module.path, name, reason, message, field);
    /** The collection declarations of a module whose name is a string literal. */
    const declared = (root: Plain) =>
      statementsOf(root).flatMap((statement, index) => {
        const call = collectionDeclarationCall(statement);
        const named = call === undefined ? undefined : CollectionDecl.name(call);
        return call !== undefined && named !== undefined && StrLit.is(named)
          ? [{ index, statement, call, name: StrLit.value(named) }]
          : [];
      });
    const found = declared(module.root).filter((row) => row.name === name);
    if (found.length !== 1) {
      refuse(
        "no-declaration",
        `${module.path} holds ${found.length} declarations of collection ${JSON.stringify(name)}, not one`,
      );
    }
    const { index, statement, call } = found[0]!;
    const object = CollectionDecl.fields(call);
    const properties = ObjectLit.is(object) ? ObjectLit.properties(object) : undefined;
    if (properties === undefined || properties.some((member) => !Prop.is(member))) {
      return refuse(
        "fields-form",
        `the fields of collection ${JSON.stringify(name)} are not an object literal whose members are all named ` +
          "properties (a reference, a spread, a computed key or a method); edit the declaration as source",
      );
    }
    let stored: readonly string[];
    // Each field's kind and enum values as a descriptor, for a new date's `stampWhen`.
    const descriptors: Record<string, JsonValue> = {};
    try {
      // Stored keys: a link `owner` is stored as `ownerId`.
      const decoded = collectionStatementFromNode(statement)!.fields;
      stored = Object.keys(decoded);
      for (const [key, spec] of Object.entries(decoded))
        descriptors[key] =
          spec.type.kind === "enum"
            ? { type: "enum", values: [...spec.type.values] }
            : { type: spec.type.kind === "string" ? "text" : spec.type.kind };
    } catch (error) {
      if (error instanceof NormalizeError) throw new OperandLoweringError(error);
      throw error;
    }
    const authored = properties.flatMap((member) => (Prop.is(member) ? [Prop.key(member)] : []));
    const taken = new Set([...authored, ...stored]);
    const targets = new Set(
      [...this.modules.values()].flatMap((other) => declared(other.root).map((row) => row.name)),
    );
    const entries = operation.fields;
    const added: Plain[] = [];
    for (const { name: other, ...descriptor } of entries) descriptors[other] = descriptor;
    for (const [at, entry] of entries.entries()) {
      const field = { name: entry.name };
      const { name: _name, ...descriptor } = entry;
      const refused = collectionFieldRefusalV1(
        entry.name,
        descriptor,
        new Set([
          ...authored,
          ...entries.flatMap((other, index) => (index === at ? [] : [other.name])),
        ]),
        targets,
        descriptors,
      );
      if (refused?.reason === "reserved-name" || refused?.reason === "generated-field-collision")
        refuse("name-taken", refused.message, field);
      if (refused?.reason === "missing-target") refuse("missing-target", refused.message, field);
      if (refused !== undefined)
        refuse("invalid-field", refused.message, { ...field, rule: refused.reason });
      if (taken.has(entry.name) || entries.findIndex((other) => other.name === entry.name) !== at) {
        refuse(
          "name-taken",
          `collection ${JSON.stringify(name)} already has a field or stored key ${JSON.stringify(entry.name)}`,
          field,
        );
      }
      if (descriptor.required === true && !Object.hasOwn(descriptor, "default")) {
        refuse(
          "required-without-default",
          `new field ${JSON.stringify(entry.name)} is required and has no default, so existing records would ` +
            "have no value for it; give it a default or leave it optional (a relationship has no default)",
          field,
        );
      }
      const literal = literalNode(
        Object.fromEntries(
          collectionFieldMembersV1(descriptor.type as string).flatMap((member) =>
            Object.hasOwn(descriptor, member) ? [[member, descriptor[member]!]] : [],
          ),
        ),
      );
      if (typeof literal === "string")
        return refuse("invalid-field", `field ${JSON.stringify(entry.name)}: ${literal}`, {
          ...field,
          rule: "invalid-default",
        });
      added.push({ kind: "Prop", atoms: [entry.name], children: [literal] });
    }
    const fieldsPath = [
      VarDecl.is(statement) ? VarDecl.slots.init : ExprStmt.slots.expression,
      CollectionDecl.slots.fields,
    ];
    // Object properties start at child 0: the first new property's index is the property count.
    const canonical = collectionDeclarationCall(
      canonicalizeCollectionDeclaration(
        spliceAt(statement, fieldsPath, properties.length, 0, added),
      ),
    )!;
    const canonicalFields = CollectionDecl.fields(canonical);
    if (!ObjectLit.is(canonicalFields))
      throw new TypeError("canonical collection fields must remain an object literal");
    // Caller JSON is not a host-issued fill fragment, so the batch is not `trusted`; checked whole
    // above, it is no operand and leaves the batch `checked`.
    this.untrusted = true;
    this.lastTrusted = false;
    const unit = track(module, [index]);
    this.insert(
      module,
      [index, ...fieldsPath],
      properties.length,
      ObjectLit.properties(canonicalFields).slice(properties.length),
    );
    this.results.push({ status: "changed", units: [unit] });
  }

  /**
   * The project's one route table (`nfRouteTablesV1`). A table route operations cannot read, or
   * several, refuse `target`, so no edit misses rows the gate serves; a project with none refuses
   * KST_ROUTER_TABLE_MISSING, naming `component` (of `route.remove` and `route.record`) as rendered by no route.
   */
  routeTable(component?: NfComponentRefV1): {
    readonly module: WorkingModule;
    readonly table: NfRouteTableV1;
  } {
    const tables = nfRouteTablesV1(this.modules.values());
    if (tables === "unread")
      this.fail(
        "target",
        `${this.kind()} edits the route table, the literal array of \`createRouter({ routes: [...] })\` whose rows are object literals or \`defineRoute({...})\` calls with a string \`path\` and each nested \`children\` a literal array or a \`defineRoutes([...])\` const of this module named once; the table holds another shape: write it so, or edit it by hand`,
      );
    if (tables.length > 1) this.fail("target", `${this.kind()} requires one route table`);
    if (tables[0] === undefined)
      refuseNoRouteTable(
        this.index,
        this.kind(),
        this.input.entryPath ?? DEFAULT_CLIENT_ENTRY_MODULE,
        component?.name,
      );
    const { module, table } = tables[0];
    // Reading the source places a comment at a property key by the outermost enclosing property:
    // in `createRouter({ routes: [...] })`, a comment at a row's key belongs to `routes`, and any
    // edit of the table would print it at `routes`. A comment at `routes` itself, or above it, stays.
    if (module.comments.kind === "table") {
      const enclosing = module.comments.rows.filter(
        ({ anchor }) =>
          anchor?.path != null &&
          anchor.path.length < table.path.length &&
          isPrefix(anchor.path, table.path) &&
          propertyAt(module, anchor.path),
      );
      // Comment offsets are in the observed text, so the observed table's array bounds them.
      const file = enclosing.length === 0 ? undefined : module.observed;
      const observed =
        file === undefined ? undefined : nfRouteTableV1({ root: file.nf, imports: file.imports });
      if (file !== undefined && observed !== undefined) {
        const array = nfOccurrenceV1(file, observed.path)?.span;
        // Without the array's span no enclosing comment is known to sit outside the rows.
        const row = enclosing.find(
          ({ row }) => array === undefined || (row.start > array.start && row.start < array.end),
        );
        if (row !== undefined) refuseRowKeyComment(module, row.row, "would move to `routes`");
      }
    }
    return tables[0];
  }

  /**
   * A route reference names a row of the observed table, followed through earlier edits like a
   * node handle, or a row this batch created.
   */
  routeRef(
    module: WorkingModule,
    table: NfRouteTableV1,
    ref: NfRouteRefV1,
  ): NfRouteRowV1 | undefined {
    if (ref.path !== module.path) return undefined;
    const names = (row: NfRouteRowV1) =>
      row.fullPath === ref.fullPath &&
      (ref.occurrence === undefined || samePath(row.occurrence, ref.occurrence));
    const observed =
      module.observed === undefined
        ? undefined
        : nfRouteTableV1({ root: module.observed.nf, imports: module.observed.imports });
    const named = observed?.rows.find(names);
    // Otherwise the reference names a row created earlier in this batch.
    if (named === undefined)
      return table.rows.find(
        (row) => names(row) && (observed === undefined || isInserted(module, row.path)),
      );
    const tracker: Tracker = { path: [...named.path], role: "ref" };
    for (const change of module.log) applyTransform(tracker, change);
    if (tracker.path === null)
      this.fail("target", `route ${ref.fullPath} was replaced earlier in this batch`);
    return table.rows.find((row) => samePath(row.path, tracker.path!));
  }

  /** The routes module's local for a project component. */
  routeComponentLocal(module: WorkingModule, component: NfComponentRefV1): string {
    return component.path === module.path
      ? component.name
      : ensureImport(this.importContext(), module, { kind: "project", declaration: component })
          .local;
  }

  /** Top-level pathless rows whose component is proven to render children. */
  pathlessLayouts(module: WorkingModule, table: NfRouteTableV1): readonly NfRouteRowV1[] {
    return table.rows.filter(
      (row) =>
        row.occurrence.length === 1 &&
        row.routePath === "" &&
        row.hasComponent &&
        nfRouteParentRendersChildrenV1(module, row, this.modules),
    );
  }

  routeLayout(operation: Extract<NfOperationV1, { kind: "route.layout" }>): void {
    this.component(operation.component);
    const routes = this.routeTable();
    const module = routes.module;
    let table = routes.table;
    const layouts = this.pathlessLayouts(module, table);
    const hasProp = (row: NfRouteRowV1, name: string) =>
      ObjectLit.is(row.node) &&
      ObjectLit.properties(row.node).some((prop) => keyedProperty(prop)?.key === name);
    for (const row of table.rows.filter(
      (row) => row.occurrence.length === 1 && row.routePath === "",
    )) {
      if (layouts.includes(row))
        this.fail(
          "target",
          "the route table already has a top-level pathless layout; add pages under it",
        );
      if (!hasProp(row, "children")) continue;
      this.fail(
        "target",
        row.hasComponent
          ? "a top-level pathless route with children has a component that cannot be established to render them; repair it to forward props.children instead of adding a layout"
          : "a top-level pathless route group already holds child routes; give it the layout component instead of adding a layout",
      );
    }
    // Reading the source again places a comment at a property key by the outermost enclosing
    // property, which below the layout would be the layout's `children` (a table reached through
    // a const; `routeTable` refuses one the `routes` property encloses).
    const inside =
      module.comments.kind !== "table"
        ? undefined
        : module.comments.rows.find(
            ({ anchor }) =>
              anchor?.path != null &&
              anchor.path.length > table.path.length &&
              isPrefix(table.path, anchor.path) &&
              propertyAt(module, anchor.path),
          );
    if (inside !== undefined) refuseRowKeyComment(module, inside.row, "cannot move below a layout");
    // An ensured import inserts a statement before the table, so its path is followed through it.
    const tablePath = track(module, table.path);
    const local = this.routeComponentLocal(module, operation.component);
    table = { ...table, path: tablePath.path! };
    const rows = arrayElements(nodeAtPath(module.root, table.path));
    const layout = routeRow(table, {
      kind: "ObjectLit",
      atoms: [],
      children: [
        {
          kind: "Prop",
          atoms: ["component"],
          children: [{ kind: "Ident", atoms: [local], children: [] }],
        },
        {
          kind: "Prop",
          atoms: ["children"],
          children: [{ kind: "ArrayLit", atoms: [], children: rows }],
        },
      ],
    });
    // The previous rows move below the layout; trackers, comments and node handles follow them.
    module.root = spliceAt(module.root, table.path, 0, rows.length, [layout]);
    module.changed = true;
    // The layout object is the element, or the `defineRoute(...)` call's argument; its `children`
    // property is its second, holding the array at its value slot.
    const object = Call.is(layout) ? [0, Call.argSlot(layout, 0)] : [0];
    const change = {
      kind: "nest" as const,
      parent: [...table.path],
      to: [...table.path, ...object, 1, Prop.slots.value],
    };
    module.log.push(change);
    transform(module, change);
    // The proof resolves the layout through derived imports, including the one just ensured.
    this.deriveImports();
    const row = nfRouteTableV1(module)!.rows[0]!;
    if (!nfRouteParentRendersChildrenV1(module, row, this.modules))
      this.fail(
        "placement",
        `component ${operation.component.name} cannot be established to render children; repair it to forward props.children`,
      );
    this.results.push({ status: "created", units: [track(module, row.element)] });
  }

  routeCreate(operation: Extract<NfOperationV1, { kind: "route.create" }>): void {
    if (
      typeof operation.path !== "string" ||
      operation.path.length === 0 ||
      /[?#\s]/u.test(operation.path)
    ) {
      refuseRequest(
        this.index,
        "invalid-path",
        "path",
        "route path must be a nonempty static URL path without query or fragment",
      );
    }
    const link: unknown = operation.link;
    const label: unknown = (link as { label?: unknown } | undefined)?.label;
    if (
      link !== undefined &&
      (typeof link !== "object" ||
        link === null ||
        (label !== undefined && (typeof label !== "string" || label.trim().length === 0)))
    ) {
      refuseRequest(
        this.index,
        "request-shape",
        "link",
        "link is { label? } with a nonempty label when given",
      );
    }
    this.recordField(operation.record);
    this.recordField(operation.list, "list");
    this.component(operation.component);
    const { module, table } = this.routeTable();
    let arrayPath = table.path;
    let parentPath = "";
    let row: NfRouteRowV1 | undefined;
    if (operation.parent !== undefined) {
      const ref = operation.parent;
      row =
        ref.kind === "route"
          ? this.routeRef(module, table, ref)
          : table.rows.find((row) => {
              const located = this.handle(ref);
              return (
                located.module === module &&
                (samePath(row.path, located.path) || samePath(row.element, located.path))
              );
            });
      if (row === undefined) this.fail("target", "parent does not name a route in the table");
      for (const ancestor of table.rows.filter((candidate) =>
        isPrefix(candidate.occurrence, row!.occurrence),
      )) {
        if (!nfRouteParentRendersChildrenV1(module, ancestor, this.modules))
          this.fail(
            "placement",
            `route ${ancestor.fullPath} cannot be established to render children; choose a top-level full path or repair its component to forward props.children`,
          );
      }
    } else {
      // Pages default under the one shared layout, so they render inside it.
      const layouts = this.pathlessLayouts(module, table);
      row = layouts.length === 1 ? layouts[0] : undefined;
    }
    const parentOccurrence = row?.occurrence;
    if (row !== undefined) {
      parentPath = row.fullPath;
      const properties = ObjectLit.is(row.node) ? ObjectLit.properties(row.node) : [];
      // A row with `children` always names its array (`nfRouteTableV1`).
      if (row.childArray !== undefined) arrayPath = row.childArray;
      else {
        // Object properties start at child 0: the new property's index is the property count.
        this.insert(module, row.path, properties.length, [
          {
            kind: "Prop",
            atoms: ["children"],
            children: [{ kind: "ArrayLit", atoms: [], children: [] }],
          },
        ]);
        arrayPath = [...row.path, properties.length, Prop.slots.value];
      }
    }
    let path = operation.path;
    const used = new Set(
      table.rows
        .filter(
          (row) =>
            parentOccurrence === undefined ||
            row.occurrence.length > parentOccurrence.length ||
            !row.occurrence.every((index, at) => index === parentOccurrence[at]),
        )
        .map((row) => routeMatchPathV1(row.fullPath)),
    );
    if (
      operation.taken === "refuse" &&
      used.has(routeMatchPathV1(routeFullPathV1(parentPath, path)))
    ) {
      // The refusal names a free path: the path's static prefix numbered, `/tasks-2` or `/tasks-2/:id`.
      const slash = /^[:*]/u.test(path) ? 0 : path.search(/\/[:*]/u);
      const prefix = slash < 0 ? path : path.slice(0, slash);
      let free: string | undefined;
      for (let number = 2; !/^\/?$/u.test(prefix) && free === undefined; number += 1) {
        const candidate = `${prefix}-${number}${path.slice(prefix.length)}`;
        if (!used.has(routeMatchPathV1(routeFullPathV1(parentPath, candidate)))) free = candidate;
      }
      refuseRoutePath(
        this.index,
        `route ${routeFullPathV1(parentPath, path)} already exists; ${
          free === undefined ? "choose another path" : `choose a free path, such as ${free}`
        }`,
        free,
      );
    }
    if (operation.derived === true) {
      let number = 2;
      while (used.has(routeMatchPathV1(routeFullPathV1(parentPath, path)))) {
        const slash = /^[:*]/u.test(operation.path) ? 0 : operation.path.search(/\/[:*]/u);
        if (slash === 0)
          this.fail("placement", "a colliding derived route needs a static path prefix to number");
        path =
          slash < 0
            ? `${operation.path}-${number++}`
            : `${operation.path.slice(0, slash)}-${number++}${operation.path.slice(slash)}`;
      }
    } else if (used.has(routeMatchPathV1(routeFullPathV1(parentPath, path)))) {
      this.fail("placement", `route ${routeFullPathV1(parentPath, path)} already exists`);
    }
    // An ensured import inserts a statement before the table, so the array path is followed through it.
    const array = track(module, arrayPath);
    const local = this.routeComponentLocal(module, operation.component);
    arrayPath = array.path!;
    const fullPath = routeFullPathV1(parentPath, path);
    // A record page under a parameterized parent needs more than the id: it gets no `info.record`.
    const record =
      operation.record !== undefined && routeRecordParamV1(fullPath) !== undefined
        ? operation.record
        : undefined;
    // A list page with a parameterized full path is not one place to go back to: it gets no `info.list`.
    const list =
      operation.list !== undefined && !fullPath.split("/").some((segment) => /^[:*]/u.test(segment))
        ? operation.list
        : undefined;
    const units = this.insert(
      module,
      arrayPath,
      arrayElements(nodeAtPath(module.root, arrayPath)).length,
      [
        routeRow(
          table,
          routeObject(
            path,
            local,
            record === undefined ? undefined : ["record", record],
            list === undefined ? undefined : ["list", list],
          ),
        ),
      ],
    );
    const linked =
      link === undefined
        ? undefined
        : this.routeLink(
            module,
            nfRouteTableV1(module)!,
            parentOccurrence,
            fullPath,
            label as string | undefined,
          );
    this.results.push({
      status: "created",
      units,
      ...(linked === undefined ? {} : { link: linked }),
    });
  }

  /**
   * `route.create`'s `link` for the one existing row whose component is `component`: its parent
   * row is the layout whose menu takes the item.
   */
  routeLinkRow(operation: Extract<NfOperationV1, { kind: "route.link" }>): void {
    const label: unknown = operation.label;
    if (label !== undefined && (typeof label !== "string" || label.trim().length === 0))
      refuseRequest(this.index, "request-shape", "label", "label is a nonempty string when given");
    const { module, table, row } = this.componentRoute(operation.component);
    const link = this.routeLink(
      module,
      table,
      row.occurrence.length > 1 ? row.occurrence.slice(0, -1) : undefined,
      row.fullPath,
      label as string | undefined,
    );
    this.results.push({
      status: link === "added" ? "changed" : "unchanged",
      units: [],
      ...(link === undefined ? {} : { link }),
    });
  }

  /** A `record` field is a nonempty string when given. */
  recordField(record: unknown, field: "record" | "list" = "record"): void {
    if (record !== undefined && (typeof record !== "string" || record.length === 0)) {
      refuseRequest(
        this.index,
        "request-shape",
        field,
        `${field} is a nonempty collection name when given`,
      );
    }
  }

  /**
   * The table (`routeTable`) and the one row whose component is `component`; none or several rows
   * refuse `target`.
   */
  componentRoute(component: NfComponentRefV1): {
    readonly module: WorkingModule;
    readonly table: NfRouteTableV1;
    readonly row: NfRouteRowV1;
  } {
    this.component(component);
    const { name, path } = component;
    const { module, table } = this.routeTable(component);
    const rows = table.rows.filter((row) => {
      const rendered = nfRouteRowComponentV1(module, row, this.modules);
      return rendered?.path === path && rendered.name === name;
    });
    if (rows.length !== 1)
      this.fail("target", `component ${name} is the component of ${rows.length} routes, not one`);
    return { module, table, row: rows[0]! };
  }

  /**
   * Sets or clears the `info.record` (or, with `key: "list"`, `info.list`) of the one row whose
   * component is `component`. A cleared `info` with nothing else in it goes; a comment on
   * removed code refuses.
   */
  routeRecord(operation: Extract<NfOperationV1, { kind: "route.record" }>): void {
    const key = operation.key ?? "record";
    this.recordField(operation.record, key);
    const { module, row } = this.componentRoute(operation.component);
    const info = nfRouteRowInfoV1(row);
    if (info === undefined)
      this.fail(
        "target",
        `route ${row.fullPath} has an info that is not an object literal of keyed properties; edit it by hand`,
      );
    const record = operation.record;
    const value = (text: string): Plain => ({ kind: "StrLit", atoms: [text], children: [] });
    const property = (name: string, child: Plain): Plain => ({
      kind: "Prop",
      atoms: [name],
      children: [child],
    });
    // Object properties start at child 0, and a `Prop` holds its value at child 0.
    const infoPath = [...row.path, info.index, Prop.slots.value];
    const propertyCount = (path: Path): number => {
      const node = nodeAtPath(module.root, path);
      return node !== undefined && ObjectLit.is(node) ? ObjectLit.properties(node).length : 0;
    };
    // The effective (last) member of `key`, and its string literal value.
    const infoNode = info.index < 0 ? undefined : nodeAtPath(module.root, infoPath);
    const members =
      infoNode !== undefined && ObjectLit.is(infoNode) ? ObjectLit.properties(infoNode) : [];
    const memberAt = members.map((member) => keyedProperty(member)?.key).lastIndexOf(key);
    const held = memberAt < 0 ? undefined : keyedProperty(members[memberAt]!)!.value;
    const current = held !== undefined && StrLit.is(held) ? StrLit.value(held) : undefined;
    if (record === undefined) {
      if (memberAt < 0) {
        this.results.push({ status: "unchanged", units: [] });
        return;
      }
      const alone = propertyCount(infoPath) === 1;
      const removed = alone ? [...row.path, info.index] : [...infoPath, memberAt];
      refuseRemovedComments(module, removed);
      this.remove(module, removed);
      this.results.push({ status: "changed", units: [] });
      return;
    }
    if (current === record) {
      this.results.push({ status: "unchanged", units: [] });
      return;
    }
    if (info.index < 0) {
      this.insert(module, row.path, propertyCount(row.path), [
        property("info", {
          kind: "ObjectLit",
          atoms: [],
          children: [property(key, value(record))],
        }),
      ]);
    } else if (memberAt < 0) {
      this.insert(module, infoPath, propertyCount(infoPath), [property(key, value(record))]);
    } else {
      const at = [...infoPath, memberAt, Prop.slots.value];
      refuseCommentLoss(module, at);
      this.replace(module, at, value(record));
    }
    this.results.push({ status: "changed", units: [] });
  }

  /**
   * The one row whose component is `component` leaves the table, with the menu items for its full
   * path. An absent or repeated row refuses `target`.
   */
  routeRemove(operation: Extract<NfOperationV1, { kind: "route.remove" }>): void {
    const { module, table, row } = this.componentRoute(operation.component);
    if (!row.leaf)
      refuseRemoval(
        row.fullPath,
        "child-routes",
        `route ${row.fullPath} has child routes; remove or move them first`,
      );
    const drop = operation.comments === "remove";
    if (drop) dropRemovedComments(module, row.element);
    refuseRemovedComments(module, row.element);
    const tracker = track(module, row.element);
    const items = this.routeLinkItems(module, table, row);
    for (const item of [...(items?.indices ?? [])].reverse()) {
      if (drop) dropRemovedComments(items!.module, [...items!.path, item]);
      refuseRemovedComments(items!.module, [...items!.path, item]);
    }
    for (const item of [...(items?.indices ?? [])].reverse())
      this.remove(items!.module, [...items!.path, item]);
    this.remove(module, tracker.path!);
    this.results.push({ status: "changed", units: [] });
  }

  /**
   * The items for `row`'s full path in the menu `route.create` would link it in: the nearest
   * ancestor layout's literal AppNav. Only a nested row with its own static `path` gets a link, and
   * none is removed while another row keeps the full path. That menu refuses KST_REMOVAL_LEAVES_DEPENDENTS `menu` when it
   * cannot be read.
   */
  routeLinkItems(
    module: WorkingModule,
    table: NfRouteTableV1,
    row: NfRouteRowV1,
  ):
    | (Pick<NfRouteNavItemsV1, "module" | "path"> & { readonly indices: readonly number[] })
    | undefined {
    const parent = row.occurrence.slice(0, -1);
    const match = (path: string) => routeMatchPathV1(routeFullPathV1("", path));
    if (
      parent.length === 0 ||
      row.routePath === "" ||
      row.fullPath.split("/").some((segment) => /^[:*]/u.test(segment)) ||
      table.rows.some((other) => other !== row && match(other.fullPath) === match(row.fullPath))
    )
      return undefined;
    // Layouts and menus created earlier in the batch resolve through their derived imports.
    this.deriveImports();
    const ancestors = table.rows
      .filter((candidate) => isPrefix(candidate.occurrence, parent))
      .sort((left, right) => right.occurrence.length - left.occurrence.length);
    for (const ancestor of ancestors) {
      const nav = nfRouteNavItemsV1(module, ancestor, this.modules);
      if (nav === undefined) continue;
      if (nav === "unusable") {
        refuseRemoval(
          row.fullPath,
          "menu",
          `the menu of route ${row.fullPath} cannot be read to remove its link; write the nearest AppNav items as a literal array of { label, href } objects, or detach the part`,
        );
      }
      // Items keep their array order: an item's list index is its child index.
      const indices = nav.hrefs.flatMap((href, index) =>
        match(href) === match(row.fullPath) ? [index] : [],
      );
      return indices.length === 0 ? undefined : { module: nav.module, path: nav.path, indices };
    }
    return undefined;
  }

  /**
   * Whether a module this batch has not changed prints again, so that editing it cannot refuse the
   * batch for a comment the canonical printer cannot place.
   */
  reprintable(module: WorkingModule): boolean {
    if (module.comments.kind === "unavailable") return false;
    if (module.changed || module.comments.kind === "none" || module.comments.rows.length === 0)
      return true;
    try {
      printProject(
        { files: [module.observed!], autofixCount: 0, rewrites: [], classDegrades: [] },
        this.modules,
      );
      return true;
    } catch (error) {
      if (error instanceof NormalizeError && error.code === "KST_COMMENT_PLACEMENT_UNSUPPORTED")
        return false;
      throw error;
    }
  }

  /**
   * Add `{ label, href }` to the menu of the nearest ancestor layout holding one literal AppNav.
   * The label is `label`, else the path label, made free of the menu's labels, those of items
   * earlier operations of the run added included (`routeLinkFreeLabelV1`). A parameterized or
   * splat path names no single page, so it has no link state. `listed`: that menu already has the
   * href. `absent`: no menu links the page.
   */
  routeLink(
    module: WorkingModule,
    table: NfRouteTableV1,
    parent: readonly number[] | undefined,
    href: string,
    label: string | undefined,
  ): "added" | "listed" | "absent" | undefined {
    if (href.split("/").some((segment) => /^[:*]/u.test(segment))) return undefined;
    if (parent === undefined) return "absent";
    // Layouts and menus created earlier in the batch resolve through their derived imports.
    this.deriveImports();
    const ancestors = table.rows
      .filter((row) => isPrefix(row.occurrence, parent))
      .sort((left, right) => right.occurrence.length - left.occurrence.length);
    for (const ancestor of ancestors) {
      const nav = nfRouteNavItemsV1(module, ancestor, this.modules);
      if (nav === undefined) continue;
      // The nearest menu decides; one that cannot take the item leaves the link absent.
      if (nav === "unusable" || !this.reprintable(nav.module)) return "absent";
      // Router matches static segments case-insensitively; empty segments do not count.
      const match = (path: string) => routeMatchPathV1(routeFullPathV1("", path));
      if (nav.hrefs.some((listed) => match(listed) === match(href))) return "listed";
      this.insert(nav.module, nav.path, nav.hrefs.length, [
        {
          kind: "ObjectLit",
          atoms: [],
          children: [
            {
              kind: "Prop",
              atoms: ["label"],
              children: [
                {
                  kind: "StrLit",
                  atoms: [
                    routeLinkFreeLabelV1(
                      href,
                      label,
                      new Set(nav.labels.filter((taken) => taken !== undefined)),
                    ),
                  ],
                  children: [],
                },
              ],
            },
            {
              kind: "Prop",
              atoms: ["href"],
              children: [{ kind: "StrLit", atoms: [href], children: [] }],
            },
          ],
        },
      ]);
      return "added";
    }
    return "absent";
  }

  declarationCreate(operation: Extract<NfOperationV1, { kind: "declaration.create" }>): void {
    const list = this.owner(operation.owner);
    const module = list.module;
    const index = this.placement(list, operation.placement);
    if (typeof operation.source === "string") {
      const source = operation.source;
      this.refuseCollision(list, this.parsedOperand(source, "statement", module.path).names);
    }
    const nodes = this.operand(
      module,
      { parent: list.path, index, replace: false },
      "declaration",
      operation.source,
    );
    const node = this.oneDeclaration(nodes, list.path.length === 0);
    const names = declaredNames(node);
    this.refuseCollision(list, names);
    for (const space of spacesOf(node)) this.refuseCapture(list, names, space);
    this.refuseShadowedImports(list);
    const [unit] = this.insert(module, list.path, index, [node]);
    this.refuseCapturedImports(module, [unit!]);
    this.defineAlias(operation.as, { kind: "declaration", module, tracker: unit! });
    this.results.push({ status: "created", units: [unit!] });
  }

  oneDeclaration(nodes: readonly Plain[], moduleScope: boolean): Plain {
    const node = nodes[0];
    if (
      nodes.length !== 1 ||
      node === undefined ||
      !STMT_KINDS.has(node.kind) ||
      isImportNode(node) ||
      declaredNames(node).length === 0
    ) {
      return this.fail("declaration", "the operand must be exactly one declaration");
    }
    if (!moduleScope && (node.exported === true || node.defaultExport === true)) {
      this.fail("declaration", "only a module-scope declaration can be exported");
    }
    return node;
  }

  refuseCollision(list: StatementList, names: readonly string[]): void {
    const module = list.module;
    const owner = nodeAtPath(module.root, list.path)!;
    const bound = new Set<string>([...module.ensuredLocals, ...module.renames.values()]);
    for (const node of statementsOf(owner)) for (const name of declaredNames(node)) bound.add(name);
    if (list.path.length === 0) for (const name of importLocalsOf(module)) bound.add(name);
    for (const name of this.parameters(list)) bound.add(name);
    const collision = names.find((name) => bound.has(name));
    if (collision !== undefined) {
      refuseNf(
        "name-collision",
        module.path,
        `declaration name ${collision} is already bound in its owner, ` +
          "or names an import this batch ensured",
      );
    }
  }

  /** Names the parameters of the list's function-like owner bind in it. */
  parameters(list: StatementList): ReadonlySet<string> {
    return list.component === undefined
      ? new Set()
      : collectScopeBindings(nodeAtPath(list.module.root, list.component) as never);
  }

  /**
   * Imports this batch ensured or renamed must not be shadowed where an
   * operand lands: a statement-list owner that binds the local refuses, as
   * `refuseShadowedImports` does for text edits.
   */
  refuseShadowedImports(list: StatementList): void {
    if (list.path.length === 0) return;
    const owner = nodeAtPath(list.module.root, list.path)!;
    const bound = new Set(this.parameters(list));
    for (const node of statementsOf(owner)) for (const name of declaredNames(node)) bound.add(name);
    for (const local of new Set([...list.module.renames.values(), ...list.module.ensuredLocals])) {
      if (bound.has(local)) {
        refuseNf(
          "capture",
          list.module.path,
          `imported ${local} is shadowed by a binding in the operand's owner`,
        );
      }
    }
  }

  /**
   * Inserted code that reads an import this batch ensured or renamed must reach
   * that import: a local binding between the read and the module would capture it.
   */
  refuseCapturedImports(module: WorkingModule, inserted: readonly Tracker[]): void {
    const locals = new Set([...module.renames.values(), ...module.ensuredLocals]);
    if (locals.size === 0) return;
    for (const site of referenceSites(module.root, importLocalsOf(module))) {
      if (!locals.has(site.name) || !Array.isArray(site.binder) || site.binder.length === 0)
        continue;
      const within = inserted.find(
        (tracker) => tracker.path !== null && isPrefix(tracker.path, site.path),
      );
      if (within !== undefined && !isPrefix(within.path!, site.binder)) {
        refuseNf(
          "capture",
          module.path,
          `the operand reads imported ${site.name}, but a local binding of ${site.name} shadows it there`,
        );
      }
    }
  }

  /**
   * A new binding must not capture reads in its owner that resolve outside it
   * today. An unbound read that this batch inserted may bind to it. A value
   * binding captures value reads (`typeof` included); a type declaration
   * captures type references.
   */
  refuseCapture(list: StatementList, names: readonly string[], namespace: "value" | "type"): void {
    const module = list.module;
    for (const site of referenceSites(module.root, importLocalsOf(module))) {
      if (
        site.namespace !== namespace ||
        !names.includes(site.name) ||
        !isPrefix(list.path, site.path)
      )
        continue;
      const binder = site.binder;
      if (Array.isArray(binder) && binder.length > list.path.length) continue;
      // Only a read that resolves to nothing at all, written earlier in this batch, may bind here;
      // a read of a library or host global keeps its binding.
      if (binder === null && isInserted(module, site.path) && !isKnownGlobal(site.name)) continue;
      refuseNf(
        "capture",
        module.path,
        `declaration name ${site.name} would capture the read at ${formatPath(site.path)}, which resolves elsewhere`,
      );
    }
  }

  declarationReplace(operation: Extract<NfOperationV1, { kind: "declaration.replace" }>): void {
    const { module, path } = this.declarationTarget(operation.target);
    const old = nodeAtPath(module.root, path)!;
    const sorted = (names: readonly string[]) => JSON.stringify([...new Set(names)].sort());
    if (typeof operation.source === "string") {
      const source = operation.source;
      if (
        sorted(this.parsedOperand(source, "statement", module.path).names) !==
        sorted(declaredNames(old))
      ) {
        this.fail("declaration", "the replacement must keep its declared names");
      }
    }
    const nodes = this.operand(
      module,
      { parent: path.slice(0, -1), index: path.at(-1)!, replace: true },
      "declaration",
      operation.source,
    );
    let node = this.oneDeclaration(nodes, path.length === 1);
    if (category(node) !== category(old))
      this.fail("declaration", "the replacement must keep its declaration category");
    if (sorted(declaredNames(node)) !== sorted(declaredNames(old))) {
      this.fail("declaration", "the replacement must keep its declared names");
    }
    // A hand edit keeps the catalog instance marker, so the instance reads as diverged instead of detached.
    const marker = instanceMetadataV1(issue(old));
    if (marker !== undefined && instanceMetadataV1(issue(node)) === undefined) {
      if (METADATA_CHILD_MASK[node.kind] === 0) {
        this.fail(
          "declaration",
          `the replacement ${node.kind} cannot keep the declaration's catalog instance marker`,
        );
      }
      node = withExportFlags(withInstanceMetadataV1(issue(node), marker), node);
    }
    if (issue(node).id === issue(old).id) {
      this.results.push({ status: "unchanged", units: [track(module, path)] });
      return;
    }
    const scoped = scopeRowsInside(module, path);
    const unit = this.replace(module, path, node);
    this.refuseCapturedImports(module, [unit]);
    this.results.push({ status: "changed", units: [unit], ...(scoped > 0 ? { scoped } : {}) });
  }

  instanceUpdate(operation: Extract<NfOperationV1, { kind: "instance.update" }>): void {
    const address = (member: { readonly key: string; readonly use: number }): string => {
      if (
        typeof member.key !== "string" ||
        member.key.length === 0 ||
        !Number.isSafeInteger(member.use) ||
        member.use < 0
      ) {
        refuseRequest(
          this.index,
          "request-shape",
          "member",
          "a member needs a nonempty key and a nonnegative safe use index",
        );
      }
      return JSON.stringify([member.key, member.use]);
    };
    if (
      typeof operation.id !== "string" ||
      operation.id.length === 0 ||
      operation.previous.length === 0
    ) {
      refuseRequest(
        this.index,
        "request-shape",
        "instance",
        "an instance update needs its id and complete previous membership",
      );
    }
    const previous = new Map<
      string,
      Located & { readonly tracker: Tracker; readonly node: Plain }
    >();
    for (const entry of operation.previous) {
      const key = address(entry.member);
      if (previous.has(key)) this.fail("declaration", "previous member addresses must be unique");
      const located = this.declarationTarget(entry.target, true);
      if (located.path.length !== 1)
        this.fail("declaration", "instance members must be module declarations");
      if (
        [...previous.values()].some(
          (old) => old.module === located.module && samePath(old.path, located.path),
        )
      ) {
        this.fail("declaration", "one declaration cannot supply two member addresses");
      }
      previous.set(key, {
        ...located,
        tracker: track(located.module, located.path),
        node: nodeAtPath(located.module.root, located.path)!,
      });
    }
    const next = new Map<
      string,
      {
        readonly module: WorkingModule;
        readonly node: Plain;
        readonly trusted: boolean;
        readonly entry: (typeof operation.next)[number];
        tracker?: Tracker;
      }
    >();
    for (const entry of operation.next) {
      const key = address(entry.member);
      if (next.has(key)) this.fail("declaration", "next member addresses must be unique");
      const old = previous.get(key);
      if (old === undefined && (entry.owner === undefined || entry.placement === undefined)) {
        this.fail("placement", "a new member needs its destination module and placement");
      }
      const module = old?.module ?? this.module(entry.owner!.path, "owner");
      const path = old?.tracker.path;
      const slot =
        path === undefined || path === null
          ? { parent: [], index: statementsOf(module.root).length, replace: false }
          : { parent: [], index: path[0]!, replace: true };
      const node = this.oneDeclaration(
        this.operand(module, slot, "declaration", entry.source, true),
        true,
      );
      if (declaredNames(node).length !== 1)
        this.fail("declaration", "an instance member must declare exactly one name");
      next.set(key, { module, node, entry, trusted: this.lastTrusted });
    }
    const names = new Map<string, string>();
    for (const [key, entry] of next) {
      const old = previous.get(key);
      if (old !== undefined) names.set(declaredNames(entry.node)[0]!, declaredNames(old.node)[0]!);
    }
    const prepared = new Map<string, Plain>();
    for (const [key, entry] of next) {
      const old = previous.get(key);
      const node = issue(entry.node);
      const name = old === undefined ? declaredNames(node)[0]! : declaredNames(old.node)[0]!;
      prepared.set(
        key,
        withExportFlags(
          withInstanceMetadataV1(
            instanceDeclarationProjectionV1(node, name, names),
            instanceMetadataV1(node),
          ),
          old?.node ?? node,
        ),
      );
    }
    const pairs = new Map<string, { readonly key: string; readonly path: Path }>();
    const inverse = new Map<string, string>();
    const endpoint = (key: string, path: Path): string => JSON.stringify([key, path]);
    for (const pair of operation.nodePairs) {
      const beforeKey = address(pair.previous.member);
      const afterKey = address(pair.next.member);
      const old = previous.get(beforeKey);
      const replacement = prepared.get(afterKey);
      const validPath = (path: Path) =>
        path.every((index) => Number.isSafeInteger(index) && index >= 0);
      if (
        old === undefined ||
        replacement === undefined ||
        !validPath(pair.previous.filledPath) ||
        !validPath(pair.next.filledPath) ||
        nodeAtPath(old.node, pair.previous.filledPath) === undefined ||
        nodeAtPath(replacement, pair.next.filledPath) === undefined
      ) {
        refuseInstanceCommentV1(
          operation.id,
          old?.module.path ?? "",
          "a node pair names an absent member or occurrence",
        );
      }
      const before = endpoint(beforeKey, pair.previous.filledPath);
      const after = endpoint(afterKey, pair.next.filledPath);
      const known = pairs.get(before);
      if (
        (known !== undefined && endpoint(known.key, known.path) !== after) ||
        (inverse.has(after) && inverse.get(after) !== before)
      ) {
        refuseInstanceCommentV1(
          operation.id,
          old.module.path,
          "node pairs must give one exact successor to each physical node",
        );
      }
      pairs.set(before, { key: afterKey, path: pair.next.filledPath });
      inverse.set(after, before);
    }
    const previousPaths = new Map([...previous].map(([key, old]) => [key, [...old.tracker.path!]]));
    const oldMembers = [...previous].map(([key, old]) => ({
      module: old.module,
      path: previousPaths.get(key)!,
    }));
    const comments = captureInstanceCommentsV1(operation.id, oldMembers);
    // The members' comments may land in another member module.
    for (const old of previous.values())
      for (const entry of next.values())
        if (entry.module !== old.module) this.carryFlags(old.module, entry.module);
    for (const old of previous.values())
      this.instanceCommentEdits.set(old.module.path, operation.id);
    // Common declarations stay in their existing slots; root trackers follow subsequent removals.
    for (const [key, entry] of next) {
      const old = previous.get(key);
      if (old === undefined) continue;
      this.lastTrusted = entry.trusted;
      entry.tracker = this.replace(old.module, old.tracker.path!, prepared.get(key)!);
    }
    for (const [key, old] of previous) {
      if (!next.has(key)) this.removeDeclaration(old.module, old.tracker.path!, operation.id);
    }
    for (const [key, entry] of next) {
      if (entry.tracker !== undefined) continue;
      const list: StatementList = { module: entry.module, path: [], component: undefined };
      const node = prepared.get(key)!;
      this.refuseCollision(list, declaredNames(node));
      for (const space of spacesOf(node)) this.refuseCapture(list, declaredNames(node), space);
      this.lastTrusted = entry.trusted;
      entry.tracker = this.insert(entry.module, [], this.placement(list, entry.entry.placement!), [
        node,
      ])[0]!;
      this.instanceCommentEdits.set(entry.module.path, operation.id);
    }
    const rootKey = address({ key: "root", use: 0 });
    const rootNext = next.get(rootKey);
    const rootPrevious = previous.get(rootKey);
    restoreInstanceCommentsV1(
      operation.id,
      comments,
      oldMembers,
      (module, path) => {
        const old = [...previous.entries()].find(
          ([key, member]) => member.module === module && isPrefix(previousPaths.get(key)!, path),
        );
        if (old === undefined) return undefined;
        const pair = pairs.get(endpoint(old[0], path.slice(previousPaths.get(old[0])!.length)));
        if (pair === undefined) return undefined;
        const destination = next.get(pair.key)!;
        return { module: destination.module, path: [...destination.tracker!.path!, ...pair.path] };
      },
      operation.discardEdits === true,
      rootNext === undefined || rootPrevious === undefined
        ? undefined
        : {
            previous: { module: rootPrevious.module, path: previousPaths.get(rootKey)! },
            next: { module: rootNext.module, path: rootNext.tracker!.path! },
          },
    );
    const units = [...next.values()].map((entry) => entry.tracker!);
    for (const entry of next.values()) this.refuseCapturedImports(entry.module, [entry.tracker!]);
    const root = rootNext;
    if (
      root !== undefined &&
      previous.has(rootKey) &&
      [...next.values()].every((entry) => entry.trusted)
    ) {
      const rootOwner = { module: root.module, tracker: root.tracker! };
      const members = [...next.values()].map((entry) => ({
        module: entry.module,
        tracker: entry.tracker!,
      }));
      const query = this.instanceJsxReference(rootOwner, members);
      if (query.kind === "unique")
        this.coveredInstances.push({
          root: rootOwner,
          members,
          mount: {
            module: this.module(query.target.path, "target"),
            tracker: track(this.module(query.target.path, "target"), query.target.occurrence!),
          },
        });
    }
    this.results.push({ status: "changed", units });
  }

  instanceJsxReference(
    root: { readonly module: WorkingModule; readonly tracker: Tracker },
    members: readonly { readonly module: WorkingModule; readonly tracker: Tracker }[],
  ) {
    // A module the batch has not edited keeps its observed root, issued and indexed already.
    const files = [...this.modules.values()].map((module) => ({
      path: module.path,
      nf:
        module.observed !== undefined && module.root === module.observed.nf
          ? module.observed.nf
          : issue(module.root),
      imports: module.imports,
    }));
    const handle = (entry: {
      readonly module: WorkingModule;
      readonly tracker: Tracker;
    }): NfNodeHandleV1 | undefined => {
      if (entry.tracker.path === null) return undefined;
      const file = files.find((file) => file.path === entry.module.path)!;
      const node = nodeAtPath(file.nf, entry.tracker.path);
      return node === undefined
        ? undefined
        : { kind: "node", path: entry.module.path, id: node.id, occurrence: entry.tracker.path };
    };
    const target = handle(root);
    return target === undefined
      ? { kind: "none" as const }
      : uniqueNfJsxReferenceV1({
          files,
          target,
          exclude: members.flatMap((member) => handle(member) ?? []),
        });
  }

  /** The child index of `container` where `placement` puts a JSX child. */
  jsxSlot(container: Located, placement: NfJsxPlacementV1): number {
    const parent = nodeAtPath(container.module.root, container.path)!;
    // The insertion slot of content item `i`; an Element's attributes and ref precede its content.
    const contentSlot = (i: number): number =>
      Element.is(parent) ? Element.contentChildSlot(parent, i) : i;
    if (placement.kind === "first") return contentSlot(0);
    if (placement.kind === "last") {
      return contentSlot(
        Element.is(parent)
          ? Element.contentChildCount(parent)
          : Fragment.is(parent)
            ? Fragment.contentChildCount(parent)
            : this.fail(
                "target",
                `the JSX container is a ${parent.kind}, not an element or fragment`,
              ),
      );
    }
    let sibling: Located;
    try {
      sibling = this.element(placement.sibling);
    } catch (error) {
      if (
        error instanceof NfOperationRefusal &&
        error.code === "KST_SOURCE_OPERATION_INAPPLICABLE"
      ) {
        this.fail("placement", `placement sibling: ${error.message}`);
      }
      throw error;
    }
    if (
      sibling.module !== container.module ||
      !samePath(sibling.path.slice(0, -1), container.path)
    ) {
      this.fail("placement", "placement sibling is not a direct child of the JSX container");
    }
    return sibling.path.at(-1)! + (placement.kind === "after" ? 1 : 0);
  }

  jsxInsert(operation: Extract<NfOperationV1, { kind: "jsx.insert" }>): void {
    const container = this.container(operation.parent);
    const module = container.module;
    const index = this.jsxSlot(container, operation.placement);
    const nodes = this.operand(
      module,
      { parent: container.path, index, replace: false },
      "jsx",
      operation.source,
    );
    this.jsxRoots(nodes);
    const units = this.insert(module, container.path, index, nodes);
    this.refuseCapturedImports(module, units);
    if (operation.as !== undefined)
      this.defineAlias(operation.as, { kind: "element", module, tracker: units[0]! });
    this.results.push({ status: "created", units });
  }

  jsxRoots(nodes: readonly Plain[]): void {
    if (nodes.length !== 1 || nodes.some((node) => !JSX_KINDS.has(node.kind))) {
      this.fail("jsx-form", "the operand must be exactly one JSX element or fragment");
    }
  }

  jsxReplace(operation: Extract<NfOperationV1, { kind: "jsx.replace" }>): void {
    const { module, path } = this.element(operation.target);
    const covered = this.coveredInstances.find((instance) => {
      if (
        instance.mount.module !== module ||
        instance.mount.tracker.path === null ||
        !samePath(instance.mount.tracker.path, path)
      )
        return false;
      const query = this.instanceJsxReference(instance.root, instance.members);
      return (
        query.kind === "unique" &&
        query.target.path === module.path &&
        samePath(query.target.occurrence!, path)
      );
    });
    const old = nodeAtPath(module.root, path)!;
    const source = operation.source;
    const coveredMount =
      covered !== undefined &&
      typeof source !== "string" &&
      isTrustedNfOperandV1(source) &&
      source.nodes.length === 1 &&
      Element.is(old) &&
      Element.is(source.nodes[0]!) &&
      Element.tag(old) === Element.tag(source.nodes[0]!);
    const nodes = this.operand(
      module,
      { parent: path.slice(0, -1), index: path.at(-1)!, replace: true },
      "jsx",
      source,
      coveredMount,
    );
    this.jsxRoots(nodes);
    this.replaceExisting(module, path, nodes[0]!);
  }

  jsxRemove(operation: Extract<NfOperationV1, { kind: "jsx.remove" }>): void {
    const { module, path } = this.element(operation.target);
    this.jsxHolder(module, path);
    this.jsxTextApart(module, path);
    if (operation.comments === "remove") dropRemovedComments(module, path);
    refuseRemovedComments(module, path);
    this.remove(module, path);
    this.spreadLeftEmpty(module, path.slice(0, -1));
    this.results.push({ status: "changed", units: [] });
  }

  /**
   * An intrinsic element with a spread whose last content child left: a module printed whole
   * writes it self-closed, which normalization admits, but a splice keeps its tags and the line
   * break between them, which normalization refuses (`spread-content`, as the finish refuses a
   * comment left there). The batch is `direct`: normalization of its written text decides.
   */
  spreadLeftEmpty(module: WorkingModule, holder: Path | null): void {
    const parent = holder === null ? undefined : nodeAtPath(module.root, holder);
    if (
      parent !== undefined &&
      Element.is(parent) &&
      Element.content(parent).length === 0 &&
      !isSolidComponentTag(Element.tag(parent)) &&
      Element.attrs(parent).some((attr) => !Attr.is(attr))
    ) {
      this.unchecked = true;
      this.untrusted = true;
    }
  }

  /** A JSX child that can leave its place is the content of an element or fragment. */
  jsxHolder(module: WorkingModule, path: Path): void {
    const parent = nodeAtPath(module.root, path.slice(0, -1))!;
    if (!JSX_KINDS.has(parent.kind)) {
      this.fail(
        "jsx-holder",
        `the target is held by a ${parent.kind}, not by a JSX element or fragment; replace its holder instead`,
      );
    }
  }

  /** The texts on both sides of a JSX child would join into one when it leaves. */
  jsxTextApart(module: WorkingModule, path: Path): void {
    const text = (offset: number) =>
      nodeAtPath(module.root, [...path.slice(0, -1), path.at(-1)! + offset])?.kind === "JsxText";
    if (text(-1) && text(1))
      this.fail(
        "joined-text",
        "taking the element out would join the text around it; replace its parent instead",
      );
  }

  /**
   * In its module the element moves with every position inside it, its
   * comments included; to another module it leaves one module and enters the other, which imports
   * what it reads from the first and takes its comments (`takeMovedComments`). Every name it reads,
   * props and `<For>` items included, keeps its binding (`refuseMoveCapture`).
   */
  jsxMove(operation: Extract<NfOperationV1, { kind: "jsx.move" }>): void {
    const target = this.element(operation.target);
    const { module, path } = target;
    this.jsxHolder(module, path);
    const container = this.container(operation.parent);
    const destination = container.module;
    if (destination === module && isPrefix(path, container.path))
      this.fail("placement", "the destination is inside the moved element");
    const index = this.jsxSlot(container, operation.placement);
    if (
      destination === module &&
      samePath(container.path, path.slice(0, -1)) &&
      (index === path.at(-1) || index === path.at(-1)! + 1)
    ) {
      this.results.push({ status: "unchanged", units: [track(module, path)] });
      return;
    }
    // JSX no function holds runs as its module loads, where the element's reads could find bindings not yet initialized.
    if (!insideFunction(destination.root, [], container.path)) {
      refuseNf(
        "load-time-holder",
        destination.path,
        "the destination element is evaluated as its module loads, outside any component or function",
      );
    }
    this.jsxTextApart(module, path);
    // Moved code is checked in its new place as inserted code is: the batch is not `trusted`.
    this.untrusted = true;
    this.lastTrusted = false;
    if (destination !== module) this.carryFlags(module, destination);
    // Every read the element makes of a binding outside it, props and `<For>` items included.
    const reads = referenceSites(module.root, importLocalsOf(module), true).filter(
      (site) =>
        isPrefix(path, site.path) && !(Array.isArray(site.binder) && isPrefix(path, site.binder)),
    );
    // A type a block around the element declares binds no site (`enclosingBlockTypes`); the
    // element keeps reading it only under the same block.
    if (reads.some((site) => site.namespace === "type" && site.binder === null)) {
      const from = enclosingBlockTypes(module.root, path);
      const to = enclosingBlockTypes(destination.root, container.path);
      for (const site of reads) {
        if (site.namespace !== "type" || site.binder !== null) continue;
        const before = from.get(site.name);
        const after = to.get(site.name);
        if (before === undefined && after === undefined) continue;
        if (
          destination === module &&
          before !== undefined &&
          after !== undefined &&
          samePath(before, after)
        )
          continue;
        refuseNf(
          "capture",
          destination.path,
          `the moved code names type ${site.name}, which would resolve ${
            after === undefined ? "to nothing" : "to another declaration"
          } at the destination`,
        );
      }
    }
    const holder = destination === module ? undefined : track(destination, container.path);
    const left = track(module, path.slice(0, -1));
    const moved =
      holder === undefined
        ? this.moveWithin(module, path, container.path, index, reads)
        : this.moveAcross(module, path, destination, reads, {
            insert: (placed) => ({
              unit: this.insert(destination, holder.path!, index, [placed])[0]!,
              inner: [],
            }),
          });
    this.spreadLeftEmpty(module, left.path);
    if (target.observed !== undefined && module.observed !== undefined) {
      this.moves.push({
        module: destination,
        tracker: moved.unit,
        source: module.observed,
        from: target.observed,
      });
    }
    this.results.push({
      status: "changed",
      units: [moved.unit],
      ...(moved.declarations === undefined ? {} : { declarations: moved.declarations }),
    });
  }

  /**
   * `from` now imports each module of `added`. Where one already reaches `from`, the new import
   * closes a cycle, and a module of that cycle may run before another it reads has loaded. That
   * refuses `import-cycle` when a module of the cycle reads, as it loads (`loadTimeReads`), a
   * binding it imports from another module of the cycle, unless the binding is a function or
   * component declaration it only references (it exists once its module is linked). Reads in
   * functions only called later find every module loaded. Accepted residual: a function reference
   * that escapes into a call at load (`[f].map(h => h())`, `register(f)`) counts as a plain
   * reference; it fails loudly when the module evaluates, and loses no data.
   */
  refuseLoadCycles(from: WorkingModule, added: readonly string[]): void {
    if (added.length === 0) return;
    const imports = new Map(
      [...this.modules.values()].map((module) => [
        module.path,
        new Set(projectImportTargets(module.root)),
      ]),
    );
    const reach = (start: string, next: (path: string) => Iterable<string>): Set<string> => {
      const seen = new Set([start]);
      for (const path of seen) for (const target of next(path)) seen.add(target);
      return seen;
    };
    const importers = (path: string) =>
      [...imports].flatMap(([importer, targets]) => (targets.has(path) ? [importer] : []));
    const reaching = reach(from.path, importers);
    for (const target of added) {
      if (!reaching.has(target)) continue;
      const cycle = [...reach(target, (path) => imports.get(path) ?? [])].filter((path) =>
        reaching.has(path),
      );
      for (const path of cycle) {
        const module = this.modules.get(path)!;
        const origins = projectImportOrigins(module.root);
        const read = loadTimeReads(module).find((site) => {
          const origin = site.binder === "import" ? origins.get(site.name) : undefined;
          if (origin === undefined || !cycle.includes(origin.path)) return false;
          // A function or component declaration exists once its module is linked; calling or rendering it runs its body.
          if (calledAt(module.root, site.path) || origin.imported === undefined) return true;
          const declaring = routeImportBindingV1(
            origin.path,
            origin.imported,
            (path) => this.modules.get(path)?.root,
          );
          return declaring === null || !this.declaresHoisted(declaring, origin.imported);
        });
        if (read !== undefined) {
          refuseNf(
            "import-cycle",
            from.path,
            `importing ${target} into ${from.path} closes an import cycle, and ${path} reads ` +
              `${read.name} from ${origins.get(read.name)!.path} while it loads, which may run before that module has loaded`,
          );
        }
      }
    }
  }

  /** Whether module `path` exports `name` (undefined: a namespace) as a function or component declaration. */
  declaresHoisted(path: string, name: string | undefined): boolean {
    const module = this.modules.get(path);
    if (module === undefined || name === undefined) return false;
    return statementsOf(module.root).some(
      (node) =>
        (FuncDecl.is(node) || ComponentDecl.is(node)) &&
        (name === "default"
          ? node.defaultExport === true
          : node.exported === true && declaredNames(node).includes(name)),
    );
  }

  /** The client entry of the given module roots (`selectClientEntryV1`), preferring the input's entry module. */
  clientEntrySelection(
    modules: readonly { readonly path: string; readonly root: Plain | NormNode }[],
  ): ClientEntrySelectionV1 {
    return selectClientEntryV1(
      modules.map((module) => ({
        path: module.path,
        statements: statementsOf(module.root) as readonly DeclNode[],
      })),
      this.input.entryPath ?? DEFAULT_CLIENT_ENTRY_MODULE,
    );
  }

  /** The client entry of the working modules, as text that differs exactly when the selection does. */
  clientEntry(): string {
    const selection = this.clientEntrySelection(
      [...this.modules.values()].map((module) => ({ path: module.path, root: module.root })),
    );
    const name = (item: ClientEntryCandidateV1) =>
      `${item.path}#${declaredNames(item.declaration as Plain)[0] ?? item.declaration.kind}`;
    return selection.kind === "none"
      ? "none"
      : selection.kind === "entry"
        ? name(selection.candidate)
        : `${selection.kind} at rung ${selection.rung}: ${selection.candidates.map(name).join(", ")}`;
  }

  /** The element at `path` moves to child `index` of `holder` in its module, with every position inside it. */
  moveWithin(
    module: WorkingModule,
    path: Path,
    holder: Path,
    index: number,
    reads: readonly ReferenceSite[],
  ): { unit: Tracker; declarations?: undefined } {
    refuseRemovedComments(module, path, true);
    const change = this.move(module, path, holder, index);
    const unit = track(module, change.to);
    markInserted(module, unit.path!);
    this.insertedUnits.push({ index: this.index, module, tracker: unit, trusted: false });
    this.refuseMoveCapture(module, [{ from: path, to: unit.path!, reads }], (site) => {
      if (!Array.isArray(site.binder)) return site.binder;
      const tracker: Tracker = { path: [...site.binder], role: "ref" };
      applyTransform(tracker, change);
      return tracker.path;
    });
    this.refuseCapturedImports(module, [unit]);
    return { unit };
  }

  /**
   * The element at `path` of `source` leaves for `destination`, where `landing` inserts it, with
   * the declarations of `source` that only it reads: its reads of `source` are imported,
   * unexported declarations moving with it or exported by `source` (`declarationPlan`). Relative
   * dynamic-import specifiers are spelled from the destination. Every read keeps its binding.
   * `left` tracks what `landing.leave` put in the element's place.
   */
  moveAcross(
    source: WorkingModule,
    path: Path,
    destination: WorkingModule,
    reads: readonly ReferenceSite[],
    landing: NfMoveLandingV1,
  ): { unit: Tracker; declarations: NfOperationResultV1["declarations"]; left?: Tracker } {
    const plan = this.declarationPlan(source, destination, path, reads);
    const importedBefore = new Set(projectImportTargets(destination.root));
    const statements = statementsOf(source.root);
    const moving = plan.moving.map((at) => statements[at]!);
    const components = [...plan.moving, ...plan.exporting].some((at) =>
      ComponentDecl.is(statements[at]!),
    );
    const entry = components && this.input.entryPath !== null ? this.clientEntry() : undefined;
    const movingKeys = new Set(
      moving.flatMap((node) =>
        spacesOf(node).flatMap((space) =>
          declaredNames(node).map((name) => bindingKey(space, name)),
        ),
      ),
    );
    // Every moving name is free at the destination's module scope, and no read there resolves elsewhere today.
    const scope: StatementList = { module: destination, path: [], component: undefined };
    this.refuseCollision(
      scope,
      moving.flatMap((node) => declaredNames(node)),
    );
    for (const namespace of ["value", "type"] as const) {
      const names = moving
        .filter((node) => spacesOf(node).includes(namespace))
        .flatMap((node) => declaredNames(node));
      if (names.length > 0) this.refuseCapture(scope, names, namespace);
    }
    for (const at of plan.exporting) {
      source.root = replaceAt(
        source.root,
        [at],
        withExportFlags(statements[at]!, { exported: true }),
      );
      source.changed = true;
    }
    // The reads of each moving declaration that leave it, as the element's do.
    const sites = referenceSites(source.root, importLocalsOf(source), true);
    const declarationReads = plan.moving.map((at) =>
      sites.filter(
        (site) =>
          site.path[0] === at &&
          !(Array.isArray(site.binder) && site.binder.length > 0 && site.binder[0] === at),
      ),
    );
    const carried = this.carryReads(
      source,
      destination,
      [...reads, ...declarationReads.flat()],
      movingKeys,
    );
    const renames = new Map(
      [...carried].flatMap(([key, local]) => {
        const name = key.slice(key.indexOf(":") + 1);
        return local === undefined || local === name ? [] : [[name, local] as const];
      }),
    );
    const place = (node: Plain) =>
      rebaseDynamicImports(
        renameFragment(node, renames, () =>
          refuseNf(
            "capture",
            destination.path,
            "the moved code spells a name that the destination imports under another name",
          ),
        ),
        source.path,
        destination.path,
        this.modules,
      );
    const placed = place(landing.node ?? nodeAtPath(source.root, path)!);
    const placedDeclarations = moving.map(place);
    // An alias of the element follows it; a handle to it refuses `moved` (`handle`).
    const aliases = [...this.aliases].filter(
      ([, entry]) =>
        entry.kind === "element" &&
        entry.module === source &&
        entry.tracker.path !== null &&
        samePath(entry.tracker.path, path),
    );
    const comments = takeMovedComments(source, path);
    const declarationComments = plan.moving.map((at) => takeMovedComments(source, [at]));
    let left: Tracker | undefined;
    if (landing.leave === undefined) this.remove(source, path);
    else left = this.replace(source, path, landing.leave);
    this.departures.set(source.log.at(-1)!, destination.path);
    for (const at of [...plan.moving].reverse()) {
      this.removeDeclaration(source, [at]);
      this.departures.set(source.log.at(-1)!, destination.path);
    }
    const { unit, inner } = landing.insert(placed);
    const element = () => [...unit.path!, ...inner];
    for (const [name] of aliases)
      this.aliases.set(name, { kind: "element", module: destination, tracker: unit });
    // Moving declarations read nothing of the destination when it loads (`declarationPlan`): they lead its code.
    const units =
      placedDeclarations.length === 0
        ? []
        : this.insert(
            destination,
            [],
            this.placement(scope, { kind: "start" }),
            placedDeclarations,
          );
    const offsets = new Map<CommentBasis, number>();
    placeMovedComments(comments, destination, element(), offsets);
    units.forEach((declared, at) =>
      placeMovedComments(declarationComments[at]!, destination, declared.path!, offsets),
    );
    this.refuseMoveCapture(
      destination,
      [
        { from: path, to: element(), reads },
        ...units.map((declared, at) => ({
          from: [plan.moving[at]!],
          to: declared.path!,
          reads: declarationReads[at]!,
        })),
      ],
      (site) => {
        const key = bindingKey(site.namespace, site.name);
        return carried.has(key) ? (carried.get(key) === undefined ? [] : "import") : null;
      },
    );
    this.refuseCapturedImports(destination, [unit, ...units]);
    this.refuseLoadCycles(
      destination,
      projectImportTargets(destination.root).filter((target) => !importedBefore.has(target)),
    );
    if (entry !== undefined && this.clientEntry() !== entry) {
      refuseNf(
        "reserved-export",
        source.path,
        `exporting or moving ${[...plan.moving, ...plan.exporting]
          .filter((at) => ComponentDecl.is(statements[at]!))
          .flatMap((at) => declaredNames(statements[at]!))
          .join(", ")} would change which component the client entry selects`,
      );
    }
    const report = (at: number, change: NfMovedDeclarationV1["change"]) =>
      declaredNames(statements[at]!).map((name): NfMovedDeclarationV1 => ({
        name,
        change,
        from: source.path,
        to: destination.path,
      }));
    const declarations = [
      ...plan.moving.flatMap((at) => report(at, "moved")),
      ...plan.exporting.flatMap((at) => report(at, "exported")),
    ];
    return {
      unit,
      declarations: declarations.length === 0 ? undefined : declarations,
      ...(left === undefined ? {} : { left }),
    };
  }

  /**
   * The unexported module declarations of `source` that the element at `path` reads, directly
   * or through declarations moving with it. One moves when no code that stays reads it and every
   * read it makes while its module loads is of a package import, a global, or another moving
   * declaration: moved, it runs when the destination loads, before the destination's own code. A
   * read runs later only inside the function that is the declaration's value (`valueFunction`), and
   * not even there when a moving declaration reads that function while loading (it may call it).
   * The element itself runs only as its component renders (`jsx.move` refuses a destination no
   * function holds), so moved code reads a project binding as a module loads only through a moving
   * declaration's import of an exported or imported declaration, which `refuseLoadCycles` checks.
   * Accepted residual: a function reference that escapes into a call at load (`[f].map(h => h())`,
   * `register(f)`) counts as a plain reference; such a read fails loudly when the module
   * evaluates, and loses no data. The source exports the others, and a value and a type of one name
   * share their fate. A default export refuses `capture`, as does an exported `let` or `var` the
   * moving code assigns (an import is read-only). An export name the source already uses refuses
   * `name-collision`; exporting a function a Router action is passed to (Router keeps action
   * helpers private) refuses `reserved-export`, as `moveAcross` does when
   * the change selects another client entry component.
   * Indices are statement indices of `source`, in order.
   */
  declarationPlan(
    source: WorkingModule,
    destination: WorkingModule,
    path: Path,
    reads: readonly ReferenceSite[],
  ): { moving: number[]; exporting: number[] } {
    const statements = statementsOf(source.root);
    const sites = referenceSites(source.root, importLocalsOf(source));
    const declaring = new Map<string, number>();
    statements.forEach((node, at) => {
      if (!isImportNode(node))
        for (const space of spacesOf(node))
          for (const name of declaredNames(node)) declaring.set(bindingKey(space, name), at);
    });
    /** The module declaration a read resolves to, if any. */
    const declarationOf = (site: ReferenceSite) =>
      Array.isArray(site.binder) && site.binder.length === 0
        ? declaring.get(bindingKey(site.namespace, site.name))
        : undefined;
    const packageLocals = new Set(
      statements.flatMap((node) =>
        (ImportDecl.is(node) && ImportDecl.targetKind(node) === "package") ||
        (NamespaceImportDecl.is(node) && NamespaceImportDecl.targetKind(node) === "package")
          ? importDeclLocals(node)
          : [],
      ),
    );
    // A default declaration is importable as the module's default: it stays and is imported.
    const unexported = (at: number) =>
      statements[at]!.exported !== true && statements[at]!.defaultExport !== true;
    /**
     * Whether a read is of a Router action or of an alias of one: a variable, in any scope, whose
     * initializer reads one. Aliases are found by name, which may also catch an unrelated binding.
     */
    const readsAction = (() => {
      const variables: { readonly path: Path; readonly names: readonly string[] }[] = [];
      const walk = (node: Plain, at: Path): void => {
        if (VarDecl.is(node)) variables.push({ path: at, names: declaredNames(node) });
        forEachChild(node, (child, index) => walk(child as Plain, [...at, index]));
      };
      walk(source.root, []);
      const aliases = new Set<string>();
      const reads = (site: ReferenceSite): boolean =>
        site.binder !== null &&
        site.binder !== "import" &&
        (RouterActionDeclaration.is(statements[declarationOf(site) ?? -1] ?? source.root) ||
          aliases.has(site.name));
      for (let grew = true; grew;) {
        grew = false;
        for (const variable of variables) {
          if (variable.names.every((name) => aliases.has(name))) continue;
          const init = [...variable.path, VarDecl.slots.init];
          if (!sites.some((site) => isPrefix(init, site.path) && reads(site))) continue;
          for (const name of variable.names) aliases.add(name);
          grew = true;
        }
      }
      return reads;
    })();
    /**
     * Whether a call of the function declared at `at` passes a Router action, or an alias of one,
     * anywhere in an argument: the function is an action helper, which Router requires private.
     */
    const receivesRouterAction = (at: number) =>
      sites.some((use) => {
        if (declarationOf(use) !== at) return false;
        let callee = use.path;
        for (
          let parent = nodeAtPath(source.root, callee.slice(0, -1));
          parent !== undefined && callee.at(-1) === 0 && (AsExpr.is(parent) || NonNull.is(parent));
          parent = nodeAtPath(source.root, callee.slice(0, -1))
        )
          callee = callee.slice(0, -1);
        const holder = callee.slice(0, -1);
        const call = nodeAtPath(source.root, holder);
        const chain =
          call !== undefined &&
          OptionalChain.is(call) &&
          callee.at(-1) === OptionalChain.slots.base &&
          OptionalChain.segmentCount(call) > 0
            ? call
            : undefined;
        const segment = chain === undefined ? undefined : OptionalChain.segment(chain, 0);
        const args =
          call !== undefined && Call.is(call) && callee.at(-1) === Call.slots.callee
            ? Array.from({ length: Call.argCount(call) }, (_, index) => [
                ...holder,
                Call.argSlot(call, index),
              ])
            : chain !== undefined && segment !== undefined && ChainCall.is(segment)
              ? Array.from({ length: ChainCall.argCount(segment) }, (_, index) => [
                  ...holder,
                  OptionalChain.segmentSlot(chain, 0),
                  ChainCall.argSlot(segment, index),
                ])
              : [];
        return args.some((arg) =>
          sites.some((site) => isPrefix(arg, site.path) && readsAction(site)),
        );
      });
    /** The module declarations each region reads: the element, or one statement. */
    const readsOf = (region: number | undefined) =>
      (region === undefined ? reads : sites.filter((site) => site.path[0] === region)).flatMap(
        (site) => declarationOf(site) ?? [],
      );
    const valueFunction = (at: number) => valueFunctionPath(statements[at]!, at);
    const stay = new Set<number>();
    for (;;) {
      const moving = new Set<number>();
      const visit = (region: number | undefined): void => {
        for (const at of readsOf(region)) {
          if (!unexported(at) || stay.has(at) || moving.has(at) || at === path[0]) continue;
          moving.add(at);
          visit(at);
        }
      };
      visit(undefined);
      const leaves = (sitePath: Path) => isPrefix(path, sitePath) || moving.has(sitePath[0]!);
      const exporting = new Set(
        [undefined, ...moving]
          .flatMap((region) => readsOf(region))
          .filter((at) => unexported(at) && !moving.has(at)),
      );
      const exportingNames = new Set(
        [...exporting].flatMap((at) => declaredNames(statements[at]!)),
      );
      // The moving functions a moving declaration reads while loading: all of their reads run then too.
      const eager = new Set<number>();
      const loadReads = (at: number) =>
        sites.filter((site) => {
          const deferred = valueFunction(at);
          return (
            site.path[0] === at &&
            !site.inType &&
            (eager.has(at) || deferred === undefined || !isPrefix(deferred, site.path))
          );
        });
      for (let grew = true; grew;) {
        grew = false;
        for (const site of [...moving].flatMap(loadReads)) {
          const read = declarationOf(site);
          if (
            read === undefined ||
            !moving.has(read) ||
            eager.has(read) ||
            valueFunction(read) === undefined
          )
            continue;
          eager.add(read);
          grew = true;
        }
      }
      const settled = [...moving].filter(
        (at) =>
          // Code that stays reads it.
          sites.some((site) => declarationOf(site) === at && !leaves(site.path)) ||
          // It reads, while its module loads, something that is not there before the destination's code runs.
          loadReads(at).some(
            (site) =>
              !(
                site.binder === null ||
                (Array.isArray(site.binder) &&
                  (site.binder.length > 0 || moving.has(declarationOf(site) ?? -1))) ||
                (site.binder === "import" && packageLocals.has(site.name))
              ),
          ) ||
          // A value and a type of one name share their fate.
          declaredNames(statements[at]!).some((name) => exportingNames.has(name)),
      );
      for (const at of settled) stay.add(at);
      if (settled.length > 0) continue;
      const exports = new Set(
        statements.flatMap((node) => [
          ...(node.defaultExport === true ? [bindingKey("value", "default")] : []),
          ...(node.exported !== true
            ? []
            : isImportNode(node)
              ? importDeclLocals(node).flatMap((name) => [
                  bindingKey("value", name),
                  bindingKey("type", name),
                ])
              : spacesOf(node).flatMap((space) =>
                  declaredNames(node).map((name) => bindingKey(space, name)),
                )),
        ]),
      );
      for (const at of [...moving, ...exporting]) {
        const node = statements[at]!;
        if (!exporting.has(at)) continue;
        const names = declaredNames(node);
        const taken = names.find((name) =>
          spacesOf(node).some((space) => exports.has(bindingKey(space, name))),
        );
        if (taken !== undefined)
          refuseNf(
            "name-collision",
            source.path,
            `${source.path} already exports another binding as ${taken}`,
          );
        if (FuncDecl.is(node) && receivesRouterAction(at)) {
          refuseNf(
            "reserved-export",
            source.path,
            `${names[0]} receives a Router action, so it stays private to ${source.path}`,
          );
        }
        const assigned = sites.find(
          (site) =>
            declarationOf(site) === at && leaves(site.path) && assignsTo(source.root, site.path),
        );
        if (assigned !== undefined) {
          refuseNf(
            "capture",
            destination.path,
            `the moved code assigns ${assigned.name}, which stays in ${source.path}; an import is read-only`,
          );
        }
      }
      return {
        moving: [...moving].sort((a, b) => a - b),
        exporting: [...exporting].sort((a, b) => a - b),
      };
    }
  }

  /**
   * Moves the node at `from` to child `index` of `parent`, both read before the move. Every
   * position inside it follows it; the returned change names its new path.
   */
  move(
    module: WorkingModule,
    from: Path,
    parent: Path,
    index: number,
  ): Extract<Transform, { kind: "move" }> {
    const node = nodeAtPath(module.root, from)!;
    const slot: Tracker = { path: [...parent, index], role: "ref" };
    applyTransform(slot, { kind: "remove", parent: from.slice(0, -1), index: from.at(-1)! });
    const to = slot.path!;
    module.root = spliceAt(
      spliceAt(module.root, from.slice(0, -1), from.at(-1)!, 1, []),
      to.slice(0, -1),
      to.at(-1)!,
      0,
      [node],
    );
    module.changed = true;
    const change = { kind: "move" as const, from: [...from], to };
    module.log.push(change);
    transform(module, change);
    return change;
  }

  /**
   * Imports into `destination` for the reads of code leaving `source`: each import of the source
   * it reads, and each exported module declaration of the source. The result maps each such name
   * to its local in the destination, or to undefined when the destination declares it itself,
   * `moving` names included. A read of a local binding of the source refuses `capture`.
   */
  carryReads(
    source: WorkingModule,
    destination: WorkingModule,
    reads: readonly ReferenceSite[],
    moving: ReadonlySet<string>,
  ): Map<string, string | undefined> {
    // Keyed by namespace and name (`bindingKey`): a value and a type may share a name.
    const carried = new Map<string, string | undefined>();
    const moduleAt = (path: string) => this.modules.get(path)?.root;
    const ensure = (binding: NfImportBindingV1): string =>
      ensureImport(this.importContext(), destination, binding).local;
    for (const site of reads) {
      const { name, binder } = site;
      const key = bindingKey(site.namespace, name);
      if (site.prop)
        refuseNf(
          "capture",
          destination.path,
          `the moved element reads a prop through ${name} in ${source.path}, which ${destination.path} does not reach`,
        );
      if (binder === null || carried.has(key)) continue;
      if (Array.isArray(binder) && binder.length > 0) {
        refuseNf(
          "capture",
          destination.path,
          `the moved element reads ${name}, a local binding in ${source.path}, which ${destination.path} does not reach`,
        );
      }
      if (binder !== "import") {
        if (moving.has(key)) {
          carried.set(key, undefined);
          continue;
        }
        const declared = statementsOf(source.root).filter(
          (node) =>
            !isImportNode(node) &&
            spacesOf(node).includes(site.namespace) &&
            declaredNames(node).includes(name),
        );
        if (!declared.some((node) => node.exported === true || node.defaultExport === true)) {
          throw new TypeError(`declarationPlan exports or moves ${name}`);
        }
        carried.set(
          key,
          ensure({
            kind: "project",
            declaration: { kind: "declaration", scope: "module", path: source.path, name },
            localName: name,
          }),
        );
        continue;
      }
      const statement = statementsOf(source.root).find(
        (node) => node.exported !== true && importDeclLocals(node).includes(name),
      )!;
      if (NamespaceImportDecl.is(statement)) {
        carried.set(
          key,
          ensure({
            kind: "package",
            packageName: NamespaceImportDecl.target(statement),
            exportName: "*",
            localName: name,
            mode: NamespaceImportDecl.mode(statement),
          }),
        );
        continue;
      }
      if (!ImportDecl.is(statement))
        throw new TypeError("an import local is bound by an import statement");
      const at = Array.from({ length: ImportDecl.bindingCount(statement) }, (_, at) => at).find(
        (at) => ImportDecl.bindingLocal(statement, at) === name,
      )!;
      const imported = ImportDecl.bindingImported(statement, at);
      const mode = ImportDecl.typeOnly(statement) ? "type" : ImportDecl.bindingMode(statement, at);
      if (ImportDecl.targetKind(statement) === "package") {
        carried.set(
          key,
          ensure({
            kind: "package",
            packageName: ImportDecl.target(statement),
            exportName: imported,
            localName: name,
            mode,
          }),
        );
        continue;
      }
      const declaring = routeImportBindingV1(ImportDecl.target(statement), imported, moduleAt);
      if (declaring === null) {
        refuseNf(
          "capture",
          destination.path,
          `the moved element reads ${name}, whose import in ${source.path} does not resolve`,
        );
      }
      // A default import names the declaring module's default declaration by its local name.
      const declaredName =
        imported === DEFAULT_EXPORT_NAME
          ? defaultExportLocalNameV1(this.modules.get(declaring)!.root)
          : imported;
      if (declaredName === undefined) {
        refuseNf(
          "capture",
          destination.path,
          `the moved element reads ${name}, whose default import in ${source.path} does not resolve`,
        );
      }
      // The destination's own declaration needs no import; the read keeps its spelling.
      if (declaring === destination.path) {
        if (declaredName !== name)
          refuseNf(
            "capture",
            destination.path,
            `the moved element reads ${name}, which ${destination.path} declares as ${declaredName}`,
          );
        carried.set(key, undefined);
        continue;
      }
      carried.set(
        key,
        ensure({
          kind: "project",
          declaration: {
            kind: "declaration",
            scope: "module",
            path: declaring,
            name: declaredName,
          },
          localName: name,
        }),
      );
    }
    return carried;
  }

  /**
   * Every read of moved code whose binding lies outside it resolves at its new place as `expected`
   * says: the same binding moved, an import, the module scope, or nothing (a global). Each unit is
   * the code moved from `from` (relative paths of `reads`) to `to` in `module`.
   */
  refuseMoveCapture(
    module: WorkingModule,
    units: readonly {
      readonly from: Path;
      readonly to: Path;
      readonly reads: readonly ReferenceSite[];
    }[],
    expected: (site: ReferenceSite) => Path | "import" | null,
  ): void {
    const after = new Map<string, ReferenceSite["binder"]>();
    for (const site of referenceSites(module.root, importLocalsOf(module), true)) {
      after.set(`${site.namespace}:${site.path.join(".")}`, site.binder);
    }
    for (const { from, to, reads } of units) {
      for (const site of reads) {
        const want = expected(site);
        const found = after.get(
          `${site.namespace}:${[...to, ...site.path.slice(from.length)].join(".")}`,
        );
        const same =
          found === want || (Array.isArray(found) && Array.isArray(want) && samePath(found, want));
        if (!same) {
          refuseNf(
            "capture",
            module.path,
            `the moved code reads ${site.name}, which would resolve ${
              found === null || found === undefined ? "to nothing" : "to another binding"
            } at the destination`,
          );
        }
      }
    }
  }

  /**
   * One attribute's value, lowered as `expression.replace` lowers an attribute value: the final
   * checks keep its destination-sensitive forms. The result names the element, which stays.
   */
  jsxPropertySet(operation: Extract<NfOperationV1, { kind: "jsx.property.set" }>): void {
    const { module, path } = this.element(operation.target);
    const element = nodeAtPath(module.root, path)!;
    if (!Element.is(element))
      return this.fail(
        "jsx-form",
        "jsx.property.set needs an element; a fragment has no properties",
      );
    if (typeof operation.name !== "string" || !JSX_PROPERTY_NAME.test(operation.name)) {
      refuseRequest(
        this.index,
        "invalid-identifier",
        "name",
        "name must be a JSX property name such as class, aria-label or on:click",
      );
    }
    const name = canonicalClassAttributeName(operation.name);
    const attrs = Element.attrs(element);
    const at = attrs.findIndex((attr) => Attr.is(attr) && Attr.name(attr) === name);
    const valuePath =
      at < 0 ? undefined : [...path, ...Element.attrPath(element, at), Attr.slots.value];
    const nodes = this.operand(
      module,
      valuePath === undefined
        ? { parent: [...path, Element.slots.attrList], index: attrs.length, replace: false }
        : { parent: valuePath.slice(0, -1), index: Attr.slots.value, replace: true },
      "expression",
      operation.valueExpression,
    );
    // A value is checked in its attribute by normalization alone (a `ref`, a platform slot): the batch is not `trusted`.
    this.untrusted = true;
    const value = nodes[0];
    if (
      nodes.length !== 1 ||
      value === undefined ||
      !(EXPR_KINDS.has(value.kind) || JSX_KINDS.has(value.kind) || value.kind === "PropRead")
    ) {
      return this.fail("expression", "valueExpression must be exactly one expression");
    }
    const unit = track(module, path);
    if (valuePath === undefined) {
      this.refuseCapturedImports(
        module,
        this.insert(module, [...path, Element.slots.attrList], attrs.length, [
          { kind: "Attr", atoms: [name], children: [value] },
        ]),
      );
    } else if (issue(value).id === issue(nodeAtPath(module.root, valuePath)!).id) {
      this.results.push({ status: "unchanged", units: [unit] });
      return;
    } else {
      refuseCommentLoss(module, valuePath);
      this.refuseCapturedImports(module, [this.replace(module, valuePath, value)]);
    }
    this.results.push({ status: "changed", units: [unit] });
  }

  /** One explicit attribute leaves the element. The result names the element, which stays. */
  jsxPropertyRemove(operation: Extract<NfOperationV1, { kind: "jsx.property.remove" }>): void {
    const { module, path } = this.element(operation.target);
    const element = nodeAtPath(module.root, path)!;
    if (!Element.is(element))
      return this.fail(
        "jsx-form",
        "jsx.property.remove needs an element; a fragment has no properties",
      );
    if (typeof operation.name !== "string" || !JSX_PROPERTY_NAME.test(operation.name)) {
      refuseRequest(
        this.index,
        "invalid-identifier",
        "name",
        "name must be a JSX property name such as class, aria-label or on:click",
      );
    }
    const name = canonicalClassAttributeName(operation.name);
    const attrs = Element.attrs(element);
    const at = attrs.findIndex((attr) => Attr.is(attr) && Attr.name(attr) === name);
    if (at < 0) {
      if (attrs.some((attr) => !Attr.is(attr))) {
        this.fail(
          "spread-property",
          `<${Element.tag(element)}> has no explicit ${name}; a spread may supply it, and only its source can change that`,
        );
      }
      this.fail("absent-property", `<${Element.tag(element)}> has no ${name} property`);
    }
    const attrPath = [...path, ...Element.attrPath(element, at)];
    const beside =
      module.comments.kind === "table"
        ? module.comments.rows.find(
            ({ row, owner }) =>
              row.jsxAttribute === name && owner.path !== null && samePath(owner.path, path),
          )
        : undefined;
    if (beside !== undefined) {
      refuseNf(
        "comment-placement",
        module.path,
        `the comment ${JSON.stringify(beside.row.text)} stands at the removed ${name}; move or delete it explicitly`,
      );
    }
    refuseRemovedComments(module, attrPath);
    const unit = track(module, path);
    this.remove(module, attrPath);
    this.results.push({ status: "changed", units: [unit] });
  }

  /** One text child in place of an element's one text child, or as an empty element's content. */
  jsxContentSet(operation: Extract<NfOperationV1, { kind: "jsx.content.set" }>): void {
    const { module, path } = this.element(operation.target);
    const element = nodeAtPath(module.root, path)!;
    const content: { readonly kind?: unknown; readonly text?: unknown } | null =
      operation.content ?? null;
    if (content === null || content.kind !== "text" || typeof content.text !== "string") {
      refuseRequest(this.index, "request-shape", "content", 'content is { kind: "text", text }');
    }
    if (!Element.is(element))
      return this.fail(
        "jsx-form",
        "jsx.content.set needs an element; a fragment has no single text",
      );
    const only = Element.content(element)[0];
    if (Element.contentChildCount(element) > 1 || (only !== undefined && !JsxText.is(only))) {
      return this.fail(
        "jsx-form",
        "jsx.content.set needs an element whose content is one text child or empty",
      );
    }
    const refusal = jsxTextRefusal(Element.tag(element), content.text);
    if (refusal !== undefined) refuseNf("unsupported-construct", module.path, refusal);
    // Caller text is not a host-issued fill fragment, so the batch is not `trusted`; checked whole
    // above, it is no operand and leaves the batch `checked`.
    this.untrusted = true;
    this.lastTrusted = false;
    // Beside a JSX comment, a whitespace-only text can leave the comment's row on the other side
    // (`printJsxSide`) than normalization of the written text gives it: the batch is `direct`, so
    // that normalization decides.
    if (/^\s*$/u.test(content.text)) this.unchecked = true;
    const unit = track(module, path);
    const slot = Element.contentChildSlot(element, 0);
    const text: Plain = { kind: "JsxText", atoms: [content.text], children: [] };
    if (only === undefined) this.insert(module, path, slot, [text]);
    else if (JsxText.text(only) === content.text) {
      this.results.push({ status: "unchanged", units: [unit] });
      return;
    } else {
      refuseCommentLoss(module, [...path, slot]);
      this.replace(module, [...path, slot], text);
    }
    this.results.push({ status: "changed", units: [unit] });
  }

  expressionReplace(operation: Extract<NfOperationV1, { kind: "expression.replace" }>): void {
    this.refuseTextHandle(operation.target);
    const target = operation.target as NfNodeHandleV1 | NfAliasV1;
    // No operation in the subset aliases an expression, so an alias here always refuses.
    const { module, path } =
      target.kind === "alias" ? this.aliasLocated(target, []) : this.handle(target);
    const old = nodeAtPath(module.root, path)!;
    if (!EXPR_KINDS.has(old.kind) && old.kind !== "PropRead") {
      this.fail("expression", `the target is a ${old.kind}, not an expression`);
    }
    if (
      Ident.is(old) &&
      !referenceSites(module.root, importLocalsOf(module)).some((site) => samePath(site.path, path))
    ) {
      this.fail(
        "expression",
        `the target names a binding (${Ident.name(old)}), not an expression read`,
      );
    }
    const nodes = this.operand(
      module,
      { parent: path.slice(0, -1), index: path.at(-1)!, replace: true },
      "expression",
      operation.source,
    );
    const node = nodes[0];
    if (
      nodes.length !== 1 ||
      node === undefined ||
      !(EXPR_KINDS.has(node.kind) || JSX_KINDS.has(node.kind) || node.kind === "PropRead")
    ) {
      this.fail("expression", "the operand must be exactly one expression");
    }
    const parentPath = path.slice(0, -1);
    const parent = nodeAtPath(module.root, parentPath)!;
    const list = nodeAtPath(module.root, parentPath.slice(0, -1));
    if (
      InlineServerFunction.is(node) &&
      list?.kind === "Module" &&
      VarDecl.is(parent) &&
      path.at(-1) === VarDecl.slots.init &&
      isArrowComponentDeclarator(parent)
    ) {
      refuseServerComponentDeclarator(parent);
    }
    if (
      Arrow.is(node) &&
      list?.kind === "Module" &&
      VarDecl.is(parent) &&
      path.at(-1) === VarDecl.slots.init &&
      isArrowComponentDeclarator(parent)
    ) {
      refuseNf(
        "unsupported-construct",
        module.path,
        "the arrow initializer changes the enclosing declaration's canonical form; use declaration.replace for the complete declaration",
      );
    }
    // A prop read as the object of static members reads one prop path, as normalization lowers
    // it: `x.key` with `x` replaced by `props.title` is `PropRead(title, key)`.
    let at = path;
    let replacement: Plain = node;
    if (PropRead.is(node)) {
      const segments: string[] = [];
      for (;;) {
        const holder = nodeAtPath(module.root, at.slice(0, -1));
        if (
          holder === undefined ||
          !Member.is(holder) ||
          at.at(-1) !== Member.slots.object ||
          !isIdentAtom(Member.name(holder))
        )
          break;
        segments.push(Member.name(holder));
        at = at.slice(0, -1);
      }
      if (segments.length > 0)
        replacement = {
          kind: "PropRead",
          atoms: [PropRead.root(node), ...PropRead.path(node), ...segments],
          children: [],
        };
    }
    this.replaceExisting(module, at, replacement);
  }

  /** One new element of an array literal, at `placement` among its elements. */
  expressionElementInsert(
    operation: Extract<NfOperationV1, { kind: "expression.element.insert" }>,
  ): void {
    this.refuseTextHandle(operation.target);
    const target = operation.target as NfNodeHandleV1 | NfAliasV1;
    const { module, path } =
      target.kind === "alias" ? this.aliasLocated(target, []) : this.handle(target);
    const array = nodeAtPath(module.root, path)!;
    if (!ArrayLit.is(array))
      this.fail("expression", `the target is a ${array.kind}, not an array literal`);
    const placement = operation.placement;
    let index: number;
    if (placement.kind === "first") index = 0;
    else if (placement.kind === "last") index = ArrayLit.elements(array).length;
    else {
      this.refuseTextHandle(placement.sibling);
      const ref = placement.sibling as NfNodeHandleV1 | NfAliasV1;
      const sibling = ref.kind === "alias" ? this.aliasLocated(ref, []) : this.handle(ref);
      if (sibling.module !== module || !samePath(sibling.path.slice(0, -1), path))
        this.fail("placement", "placement sibling is not an element of the target array");
      index = sibling.path.at(-1)! + (placement.kind === "after" ? 1 : 0);
    }
    const nodes = this.operand(
      module,
      { parent: path, index, replace: false },
      "expression",
      operation.source,
    );
    if (nodes.length !== 1 || !EXPR_KINDS.has(nodes[0]!.kind))
      this.fail("expression", "the operand must be exactly one expression");
    const units = this.insert(module, path, index, nodes);
    this.refuseCapturedImports(module, units);
    this.results.push({ status: "created", units });
  }

  /** One member of an object literal set to a JSON literal, or removed; the others stay as written. */
  expressionPropertySet(
    operation: Extract<NfOperationV1, { kind: "expression.property.set" }>,
  ): void {
    this.refuseTextHandle(operation.target);
    const target = operation.target as NfNodeHandleV1 | NfAliasV1;
    const { module, path } =
      target.kind === "alias" ? this.aliasLocated(target, []) : this.handle(target);
    const object = nodeAtPath(module.root, path)!;
    if (!ObjectLit.is(object))
      this.fail("expression", `the target is a ${object.kind}, not an object literal`);
    // Object properties start at child 0.
    const at = ObjectLit.properties(object).findIndex(
      (member) => Prop.is(member) && Prop.key(member) === operation.key,
    );
    if (operation.value === undefined) {
      if (at < 0) {
        this.results.push({ status: "unchanged", units: [track(module, path)] });
        return;
      }
      refuseCommentLoss(module, [...path, at]);
      this.remove(module, [...path, at]);
      this.results.push({ status: "changed", units: [track(module, path)] });
      return;
    }
    const literal = literalNode(operation.value);
    if (typeof literal === "string") this.fail("expression", literal);
    // Caller JSON, as a field add's: no operand, so the batch stays `checked` but not `trusted`.
    this.untrusted = true;
    this.lastTrusted = false;
    if (at >= 0) {
      this.replaceExisting(module, [...path, at, 0], literal);
      return;
    }
    const length = ObjectLit.properties(object).length;
    const units = this.insert(module, path, length, [
      { kind: "Prop", atoms: [operation.key], children: [literal] },
    ]);
    this.results.push({ status: "created", units });
  }

  shape<T>(check: () => T): T {
    try {
      return check();
    } catch (error) {
      if (error instanceof OperandShapeError) this.fail(error.reason, error.message);
      throw error;
    }
  }

  replaceExisting(module: WorkingModule, path: Path, node: Plain): void {
    const old = nodeAtPath(module.root, path)!;
    if (issue(node).id === issue(old).id) {
      this.results.push({ status: "unchanged", units: [track(module, path)] });
      return;
    }
    refuseCommentLoss(module, path);
    const unit = this.replace(module, path, node);
    this.refuseCapturedImports(module, [unit]);
    this.results.push({ status: "changed", units: [unit] });
  }

  // ---- result ------------------------------------------------------------------

  /**
   * Covered fills must resolve every dependency. Ordinary operands retain gate admission,
   * including its exact ambient policy; contextual PropRead shape is checked for all operands.
   */
  checkInsertedUnits(): void {
    for (const module of new Set(this.insertedUnits.map((unit) => unit.module))) {
      const units = this.insertedUnits
        .filter((unit) => unit.module === module && unit.tracker.path !== null)
        .reverse();
      // Names below a type edge are checked by the checker, not resolved here.
      for (const site of referenceSites(module.root, importLocalsOf(module))) {
        if (site.inType) continue;
        const unit = units.find((candidate) => isPrefix(candidate.tracker.path!, site.path));
        if (unit === undefined) continue;
        this.index = unit.index;
        if (site.binder === null && !isKnownGlobal(site.name) && unit.trusted) {
          throw new OperandLoweringError(
            new NormalizeError(
              "KST_UNRESOLVED_IDENTIFIER",
              `unresolved identifier ${site.name} in an operand placed in ${module.path}`,
              { id: "declare-element-reference", params: { name: site.name } },
            ),
          );
        }
        // A directive (`use:fn`) names its binding in an attribute name, which has no prop-read form.
        if (!Array.isArray(site.binder) || Attr.is(nodeAtPath(module.root, site.path)!)) continue;
        const binder = nodeAtPath(module.root, site.binder)!;
        const parent = nodeAtPath(module.root, site.path.slice(0, -1));
        const componentParams = ComponentDecl.is(binder) ? ComponentDecl.params(binder) : undefined;
        // A destructured prop always reads as PropRead; `props` does when read through a member.
        const componentProp =
          componentParams !== undefined &&
          componentParameterNames(binder).includes(site.name) &&
          (ComponentParams.is(componentParams) ||
            (ComponentPropsParam.is(componentParams) && parent?.kind === "Member"));
        const binderParent = nodeAtPath(module.root, site.binder.slice(0, -1));
        const template =
          binder.kind === "Arrow" &&
          binderParent !== undefined &&
          Element.is(binderParent) &&
          Element.tag(binderParent) === "For";
        if (componentProp || template)
          refuseNf(
            "unsupported-construct",
            module.path,
            `the operand must read contextual prop ${site.name} as PropRead`,
          );
      }
    }
    this.index = this.operations.length;
  }

  /**
   * Each changed module's data declarations as classification writes them (design §6: V
   * classifies changed modules): an edit can change a declaration's call, its source argument or
   * an import its callee resolves through. An unchanged module classifies through other modules'
   * exports, so when a changed module's classification surface changed, an unchanged module the
   * change reaches through imports (`selectReclassificationV1`, over the run's import and
   * re-export bindings) whose classification differs is rewritten the same way and joins the
   * changed modules, as a source edit's warm admission re-derives it. No operation wrote it, so its
   * flags are empty and it is never direct. A module the change does not reach classifies as in
   * the basis.
   */
  reclassifyDataDeclarations(changed: readonly WorkingModule[]): void {
    const moduleAt = (path: string): Plain | undefined => this.modules.get(path)?.root;
    try {
      for (const module of changed)
        module.root = reclassifyModuleDataDeclarationsV1(
          module.path,
          module.root,
          moduleAt,
        ) as Plain;
      let importers: Map<string, ReclassificationImporterV1[]> | undefined;
      const selection = selectReclassificationV1({
        changed: changed.map((module) => ({
          path: module.path,
          ...(module.observed === undefined ? {} : { before: module.observed.nf }),
          after: module.root,
        })),
        importersOf: (path) => (importers ??= this.importerIndex()).get(path) ?? [],
        moduleAt,
        observeCheck: () => workCount("nf.operations.reclassify.modules-checked"),
      });
      for (const module of this.modules.values())
        if (!module.changed && selection.reclassified.has(module.path)) {
          module.root = reclassifyModuleDataDeclarationsV1(
            module.path,
            module.root,
            moduleAt,
          ) as Plain;
          module.changed = true;
          this.flagModule(module, {});
        }
    } catch (error) {
      if (error instanceof NormalizeError) throw new OperandLoweringError(error);
      throw error;
    }
  }

  /**
   * N over each changed module's final tree, as normalization of its written text would refuse:
   * a `"use strict"` prologue of a function with non-simple parameters (KST_UNSUPPORTED_SOURCE_FORM), whichever edit
   * made the string a prologue; an intrinsic element with a spread and no content whose print still
   * holds a comment between its tags (KST_INVALID_JSX_ATTRIBUTE_OR_CHILD `spread-content`). Adjacent JSX texts need no
   * check here: a removal or move that would leave them refuses `joined-text` (`jsxTextApart`).
   */
  checkFinalForms(changed: readonly WorkingModule[]): void {
    this.index = this.operations.length;
    for (const module of changed) {
      try {
        refuseStrictDirectiveAfterNonSimpleParameters(module.root as never);
      } catch (error) {
        if (error instanceof NormalizeError) throw new OperandLoweringError(error);
        throw error;
      }
      const path: number[] = [];
      const visit = (node: Plain): void => {
        if (
          Element.is(node) &&
          Element.content(node).length === 0 &&
          !isSolidComponentTag(Element.tag(node)) &&
          Element.attrs(node).some((attr) => !Attr.is(attr)) &&
          holdsContentComment(module, path)
        )
          throw new OperandLoweringError(spreadContentErrorV1(Element.tag(node)));
        forEachChild(node, (child, index) => {
          path.push(index);
          visit(child);
          path.pop();
        });
      };
      visit(module.root);
    }
  }

  /**
   * S, the depth of every moved and inserted unit in its final place: past `MAX_NF_DEPTH` it
   * refuses KST_SOURCE_NESTING_DEPTH_EXCEEDED, as normalization refuses its written text. The normal form's depth tracks the
   * source's (one level per element) but differs from it by a few levels in places (parameter
   * lists, parentheses the accepted source keeps), so a unit past half the bound leaves the batch
   * `direct`: normalization of its written text decides.
   */
  checkUnitDepth(): void {
    for (const unit of this.insertedUnits) {
      const at = unit.tracker.path;
      const root = at === null ? undefined : nodeAtPath(unit.module.root, at);
      if (root === undefined) continue;
      let height = 0;
      const stack: [Plain, number][] = [[root, 0]];
      while (stack.length > 0) {
        const [node, depth] = stack.pop()!;
        if (depth > height) height = depth;
        forEachChild(node, (child) => stack.push([child, depth + 1]));
      }
      const depth = at!.length + height;
      if (depth > MAX_NF_DEPTH) {
        this.index = unit.index;
        throw new OperandLoweringError(depthError());
      }
      if (depth > MAX_NF_DEPTH / 2) {
        this.unchecked = true;
        this.flagModule(unit.module, { unchecked: true });
      }
    }
    this.index = this.operations.length;
  }

  /** Preserve destination-sensitive normal forms without parsing the printed result. */
  checkInsertedForms(): void {
    for (const module of this.modules.values()) {
      if (!module.changed) continue;
      const units = this.insertedUnits
        .filter((unit) => unit.module === module && unit.tracker.path !== null)
        .reverse();
      const changed = (path: Path) => {
        const unit = units.find(
          (unit) => isPrefix(unit.tracker.path!, path) || isPrefix(path, unit.tracker.path!),
        );
        if (unit !== undefined) this.index = unit.index;
        return unit;
      };
      const visit = (
        node: Plain,
        path: Path,
        placement: OperandCallablePlacementV1,
        parent?: Plain,
      ): void => {
        const unit = changed(path);
        if (
          unit !== undefined &&
          ExprStmt.is(node) &&
          isDirectiveStatement(node) &&
          parent !== undefined
        ) {
          const owner = path.length > 1 ? nodeAtPath(module.root, path.slice(0, -2)) : undefined;
          const callableBody =
            parent.kind === "Block" && owner !== undefined && isFunctionNode(owner);
          if (parent.kind === "Module" || callableBody) {
            const directive = ExprStmt.expression(node);
            const text = StrLit.is(directive) ? StrLit.value(directive) : "";
            // Module and Block statements start at child 0: the path's last step is the statement index.
            const prologue = statementsOf(parent)
              .slice(0, path.at(-1)!)
              .every(isDirectiveStatement);
            // A complete callable keeps ordinary leading strings as source normalization does.
            // An isolated replacement cannot introduce a directive or leave a server marker in its body.
            const completeCallable =
              callableBody && isPrefix(unit.tracker.path!, path.slice(0, -2));
            if (prologue && (!completeCallable || text === "use server")) {
              refuseNf(
                "unsupported-construct",
                module.path,
                "a string expression in a directive prologue must use the canonical module or callable directive form",
              );
            }
            if (prologue && callableBody) {
              try {
                assertStrictDirectiveParametersV1(owner!);
              } catch (error) {
                if (error instanceof NormalizeError) throw new OperandLoweringError(error);
                throw error;
              }
            }
            if (!prologue) {
              try {
                assertNonPrologueDirectiveV1(
                  text,
                  parent.kind === "Module" ? "module" : "callable",
                );
              } catch (error) {
                if (error instanceof NormalizeError) throw new OperandLoweringError(error);
                throw error;
              }
            }
          }
        }
        try {
          assertSuspensionPlacementV1(node, placement);
        } catch (error) {
          if (error instanceof NormalizeError) throw new OperandLoweringError(error);
          throw error;
        }
        if (isInserted(module, path)) {
          try {
            assertOperandPlacementV1(node, placement);
          } catch (error) {
            if (error instanceof NormalizeError) throw new OperandLoweringError(error);
            throw error;
          }
          if (NumLit.is(node)) {
            const atom = NumLit.value(node);
            const value = Number(atom);
            if (!Number.isFinite(value) || value < 0 || String(value) !== atom) {
              refuseNf(
                "unsupported-construct",
                module.path,
                "numeric literals require their canonical nonnegative spelling; represent a negative value with Unary",
              );
            }
          }
          if (
            parent?.kind === "Module" &&
            FuncDecl.is(node) &&
            isComponentDeclarationNameV1(FuncDecl.name(node))
          ) {
            refuseNf(
              "unsupported-construct",
              module.path,
              "a capitalized module function must be a ComponentDecl in normal form",
            );
          }
          if (
            parent?.kind === "Module" &&
            VarDecl.is(node) &&
            VarDecl.init(node)?.kind === "Arrow" &&
            isArrowComponentDeclarator(node)
          ) {
            refuseNf(
              "unsupported-construct",
              module.path,
              "a capitalized untyped module const arrow must be a ComponentDecl in normal form",
            );
          }
          if (
            parent?.kind === "Module" &&
            VarDecl.is(node) &&
            VarDecl.init(node) !== undefined &&
            InlineServerFunction.is(VarDecl.init(node)!) &&
            isArrowComponentDeclarator(node)
          ) {
            refuseServerComponentDeclarator(node);
          }
        }
        if (Element.is(node)) {
          const tag = Element.tag(node);
          for (let at = 0; at < Element.attrCount(node); at += 1) {
            const attr = Element.attr(node, at);
            if (!Attr.is(attr)) continue;
            const name = Attr.name(attr);
            const valuePath = [...path, ...Element.attrPath(node, at), Attr.slots.value];
            if (/^on[A-Z]/u.test(name)) {
              if (changed(valuePath)) {
                const refusal = handlerValueRefusal(name, Attr.value(attr));
                if (refusal !== null)
                  throw new OperandLoweringError(new NormalizeError(refusal.code, refusal.detail));
              }
              continue;
            }
            if (changed(valuePath)) {
              const inert = inertEventAttributeRefusal(
                tag,
                name,
                FunctionLike.is(Attr.value(attr)),
              );
              if (inert !== null) {
                throw new OperandLoweringError(
                  new NormalizeError("KST_LOWERCASE_EVENT_ATTRIBUTE", inert.detail, {
                    id: "rename-event-attribute",
                    params: { name: inert.name, replacement: inert.replacement },
                  }),
                );
              }
            }
          }
        }
        // Structural walker: normal-form checks of every inserted node, type slots included.
        forEachChild(node, (child, index) =>
          visit(
            child,
            [...path, index],
            operandCallableChildPlacementV1(node, index, placement),
            node,
          ),
        );
      };
      visit(module.root, [], MODULE_CALLABLE_PLACEMENT_V1);
    }
    this.index = this.operations.length;
  }

  /**
   * An edit may not remove a declaration that surviving code still reads, or an export that a
   * project import, re-export or import type still names. Every such reference is collected, and
   * KST_REMOVED_MEMBER_STILL_REFERENCED lists each once, sorted, as `<referencing module> -> <removed module>#<removed name>`.
   */
  checkRemovedDeclarationReferences(): void {
    const currentModule = (path: string): Plain | undefined => this.modules.get(path)?.root;
    let id: string | undefined;
    const references = new Map<string, string>();
    for (const removed of this.removedDeclarations) {
      const scope = removed.scope.path;
      if (scope === null) continue; // Its entire owner was removed in the same candidate.
      const owner = nodeAtPath(removed.module.root, scope)!;
      // Keyed by namespace and name (`bindingKey`): a surviving binding keeps its reads.
      const remaining = new Set(
        statementsOf(owner).flatMap((node) =>
          spacesOf(node).flatMap((space) =>
            declaredNames(node).map((name) => bindingKey(space, name)),
          ),
        ),
      );
      const hit = (path: string, name: string): void => {
        id ??= removed.id;
        references.set(
          `${path} -> ${removed.module.path}#${name}`,
          `${path} still references ${name} of ${removed.module.path}`,
        );
      };
      for (const site of referenceSites(removed.module.root, importLocalsOf(removed.module))) {
        if (
          !removed.namespaces.includes(site.namespace) ||
          !removed.names.includes(site.name) ||
          remaining.has(bindingKey(site.namespace, site.name)) ||
          !isPrefix(scope, site.path) ||
          site.binder === "import"
        )
          continue;
        if (Array.isArray(site.binder) && site.binder.length > scope.length) continue;
        hit(removed.module.path, site.name);
      }
      if (scope.length !== 0) continue;
      const exported = new Set(
        statementsOf(removed.module.root).flatMap((node) =>
          node.defaultExport === true
            ? ["default", ...declaredNames(node)]
            : node.exported === true
              ? declaredNames(node)
              : [],
        ),
      );
      const gone = removed.exports.filter((name) => !exported.has(name));
      if (gone.length === 0) continue;
      for (const consumer of this.modules.values()) {
        const reaches = (path: string, name: string): boolean =>
          gone.includes(name) &&
          routeImportBindingV1(path, name, currentModule) === removed.module.path;
        for (const node of statementsOf(consumer.root)) {
          if (!ImportDecl.is(node) || ImportDecl.targetKind(node) !== "project") continue;
          for (let index = 0; index < ImportDecl.bindingCount(node); index += 1) {
            const name = ImportDecl.bindingImported(node, index);
            if (reaches(ImportDecl.target(node), name)) hit(consumer.path, name);
          }
        }
        // Structural walk includes import("./module").T in every type edge.
        const visit = (node: Plain): void => {
          if (ImportType.is(node) && ImportType.targetKind(node) === "project") {
            const name = ImportType.qualifier(node)[0];
            if (name !== undefined && reaches(ImportType.target(node), name))
              hit(consumer.path, name);
          }
          forEachChild(node, visit);
        };
        visit(consumer.root);
      }
    }
    if (id === undefined) return;
    const sorted = [...references.keys()].sort();
    throw new NfOperationRefusal(
      "KST_REMOVED_MEMBER_STILL_REFERENCED",
      `cannot remove declarations that are still referenced: ${sorted.map((key) => references.get(key)).join("; ")}`,
      {
        id: "remove-instance-reference",
        params: { id, references: sorted },
      },
    );
  }

  /** An edit may not remove an export that a project import or re-export statement still names. */
  checkRemovedExports(): void {
    for (const target of this.modules.values()) {
      if (!target.changed || target.observed === undefined) continue;
      const exports = (root: Plain): Set<string> =>
        new Set(
          statementsOf(root).flatMap((node) =>
            node.defaultExport === true
              ? ["default", ...declaredNames(node)]
              : node.exported === true
                ? declaredNames(node)
                : [],
          ),
        );
      const current = exports(target.root);
      const removed = new Set(
        [...exports(target.observed.nf)].filter((name) => !current.has(name)),
      );
      if (removed.size === 0) continue;
      for (const consumer of this.modules.values()) {
        const imported = statementsOf(consumer.root).flatMap((node) => {
          // A namespace import (`NamespaceImportDecl`) is a package import and names no project export.
          if (!ImportDecl.is(node) || ImportDecl.targetKind(node) !== "project") return [];
          const path = ImportDecl.target(node);
          return Array.from({ length: ImportDecl.bindingCount(node) }, (_, at) => ({
            imported: ImportDecl.bindingImported(node, at),
            path,
          }));
        });
        const invalid = imported.find(
          (binding) => removed.has(binding.imported) && binding.path === target.path,
        );
        if (invalid !== undefined)
          throw new OperandLoweringError(
            new NormalizeError(
              "KST_UNRESOLVED_IMPORT",
              `${consumer.path} imports ${invalid.imported}, which ${target.path} no longer exports`,
            ),
          );
      }
    }
  }

  /**
   * Cold normalization (auto-repair off) refuses KST_UNRESOLVED_IMPORT a free read that an import provider would
   * supply and no import binds: `const z = c;` where `c` is a value another module exports
   * (`unimportedReadRefusalV1`), and refuses KST_UNRESOLVED_IDENTIFIER a free read that nothing binds and no global
   * table admits. An edit that leaves one refuses the same way, with the same repair, at the
   * operation that inserted the read. A module the batch did not change is checked only for a
   * value name the batch newly exports, and only when it has an unbound reference site of such a
   * name: a refusal names one of the module's free reads or unbound component tags, and each is an
   * unbound site of the scope walk (`referenceSites`, which binds no name the cold free-read walk
   * leaves free). The export owners are the run's, built once per check; the run's module map
   * answers path lookups.
   */
  checkImportedReads(): void {
    const exports = new Map<string, string[]>();
    const observed = new Set<string>();
    for (const module of this.modules.values()) {
      for (const name of exportedValueNamesV1(module.root)) {
        const bucket = exports.get(name);
        if (bucket === undefined) exports.set(name, [module.path]);
        else bucket.push(module.path);
      }
      if (module.observed !== undefined)
        for (const name of exportedValueNamesV1(module.observed.nf)) observed.add(name);
    }
    const added = new Set([...exports.keys()].filter((name) => !observed.has(name)));
    const owners = exportOwnersV1(exports);
    for (const module of this.modules.values()) {
      if (!module.changed && added.size === 0) continue;
      // A prop read's root is a component local or template parameter, never a free read.
      const sites = referenceSites(
        module.root,
        new Set(module.imports.map((binding) => binding.local)),
      );
      if (!module.changed && !sites.some((site) => site.binder === null && added.has(site.name)))
        continue;
      workCount("nf.operations.imported-reads.modules-checked");
      const free = sites.filter((site) => site.binder === null && !site.inType);
      // Cold normalization reads unbound component heads from JSX identifier tags.
      const unboundComponentTags = [
        ...new Set(
          free.flatMap((site) => {
            const node = nodeAtPath(module.root, site.path)!;
            return Element.is(node) && Element.tag(node) === site.name ? [site.name] : [];
          }),
        ),
      ].sort();
      const refusal = unimportedReadRefusalV1(
        { path: module.path, nf: module.root, imports: module.imports, unboundComponentTags },
        owners,
        this.modules,
        this.input.catalogMembership,
      );
      if (refusal === undefined || (!module.changed && !added.has(refusal.name))) continue;
      const read = free.find((site) => site.name === refusal.name && isInserted(module, site.path));
      const unit =
        read === undefined
          ? undefined
          : this.insertedUnits.find(
              (candidate) =>
                candidate.module === module &&
                candidate.tracker.path !== null &&
                isPrefix(candidate.tracker.path, read.path),
            );
      this.index = unit?.index ?? this.operations.length;
      const { code, detail, repair } = refusal.error;
      throw new OperandLoweringError(
        new NormalizeError(code, detail, {
          ...repair,
          params: { ...repair.params, candidateFile: module.path },
        }),
      );
    }
  }

  readonly printedFiles = new Map<
    string,
    { source: string; spans: readonly PrintedOccurrenceSpan[]; metadata: PrintProjectMetadataV1 }
  >();

  printFinal(changed: readonly NormFile[]): ReadonlyArray<{ path: string; text: string }> {
    try {
      return printProject(
        { files: changed, autofixCount: 0, rewrites: [], classDegrades: [] },
        this.modules,
        (file, source, spans, metadata) =>
          this.printedFiles.set(file.path, { source, spans, metadata }),
      );
    } catch (error) {
      if (error instanceof NormalizeError && error.code === "KST_COMMENT_PLACEMENT_UNSUPPORTED") {
        const path = error.repair?.params?.path;
        const id = typeof path === "string" ? this.instanceCommentEdits.get(path) : undefined;
        if (id !== undefined) refuseInstanceCommentV1(id, path as string, error.message);
        throw new OperandLoweringError(error);
      }
      return refuseNf(
        "unsupported-construct",
        changed[0]?.path ?? "",
        `the edited modules cannot be printed: ${(error as Error).message}`,
      );
    }
  }

  settle(
    mode?: undefined,
    reseal?: NfOperationsInputV1["reseal"],
    printed?: readonly NfChangedModuleV1[],
  ): NfOperationsOutcomeV1;
  settle(mode: "tree", reseal?: NfOperationsInputV1["reseal"]): NfOperationTreesOutcomeV1;
  settle(
    mode?: "tree",
    reseal?: NfOperationsInputV1["reseal"],
    printed?: readonly NfChangedModuleV1[],
  ): NfOperationsOutcomeV1 | NfOperationTreesOutcomeV1 {
    let changed = [...this.modules.values()].filter((module) => module.changed);
    const touched = new Set([
      ...changed,
      ...[...this.areaEdits.keys()].filter((module) => this.modules.get(module.path) === module),
    ]).size;
    if (touched > MAX_BATCH_MODULES) {
      refuseRequest(
        this.index,
        "request-shape",
        "operations",
        `the batch changes ${touched} modules; at most ${MAX_BATCH_MODULES} are allowed`,
      );
    }
    const { settled } = this;
    for (const module of changed) {
      removeUnusedImports(module);
      if (settled.modes.has(module.root)) workCount("nf.operations.settle.modes-reused");
      else if (!settleImportModes(module)) settled.modes.add(module.root);
    }
    this.deriveImports();
    this.reclassifyDataDeclarations(changed);
    changed = [...this.modules.values()].filter((module) => module.changed);
    this.checkRemovedDeclarationReferences();
    this.checkInsertedUnits();
    this.checkInsertedForms();
    this.checkFinalForms(changed);
    this.checkUnitDepth();
    interface Final {
      readonly module: WorkingModule;
      nf: NormNode;
      basis: PrintCommentBasisV1 | undefined;
      file: NormFile;
      text: string;
    }
    // A created module has no unresolved rows, and a project holds no `.ts`/`.tsx` twins: printed
    // without a comment basis (a moved element's or an instance comment's) and without area edits
    // (whose blocks are comments), its text and issued file are a function of its path, NF and
    // manifest. So an earlier printed row of it without comments is its own when those are equal
    // (`finish`'s `printed`).
    const earlier = new Map(
      (printed ?? []).flatMap((row) =>
        row.created && (row.file.sourceComments?.rows.length ?? 0) === 0
          ? [[row.path, row] as const]
          : [],
      ),
    );
    /**
     * The module's issued NF, validated (an earlier row's equal NF was), and the comment basis its
     * print places; a tree an earlier finish of the batch issued or validated is not again.
     */
    const issued = (module: WorkingModule) => {
      let nf = settled.issued.get(module.root);
      if (nf === undefined) {
        nf = issue(module.root);
        settled.issued.set(module.root, nf);
      } else workCount("nf.operations.settle.issued-reused");
      try {
        if (settled.validated.has(nf)) workCount("nf.operations.settle.validated-reused");
        else if (!module.created || earlier.get(module.path)?.file.nf.id !== nf.id) {
          validateNode(nf);
          settled.validated.add(nf);
        }
      } catch (error) {
        if (error instanceof IrError) refuseNf("unsupported-construct", module.path, error.message);
        throw error;
      }
      const table = printRows(module, nf);
      const basis =
        table !== undefined && module.comments.kind === "table"
          ? { source: module.comments.source, table }
          : undefined;
      return { nf, basis };
    };
    const issueFile = (entry: Final) => {
      const { module, nf } = entry;
      entry.file = Object.freeze({
        path: module.path,
        nf,
        imports: Object.freeze(module.imports.map((binding) => Object.freeze({ ...binding }))),
        ...(module.observed?.unresolvedProjectImports === undefined
          ? {}
          : { unresolvedProjectImports: module.observed.unresolvedProjectImports }),
      });
      if (entry.basis !== undefined) bindIssuedCommentBasisV1(entry.file, entry.basis);
    };
    /** Every module as the batch leaves it; a module whose NF and manifest end as observed is returned as given. */
    const treeFiles = (): readonly NormFile[] => {
      const final = new Map(
        finals.map(({ module, file }) => [
          module,
          module.observed !== undefined &&
          module.observed.nf.id === file.nf.id &&
          importBindingsKey(module.observed.imports) === importBindingsKey(file.imports)
            ? module.observed
            : file,
        ]),
      );
      return Object.freeze(
        [...this.modules.values()].map((module) => final.get(module) ?? module.observed!),
      );
    };
    const finals: Final[] = [];
    for (const module of changed) {
      if (module.comments.kind === "unavailable") {
        refuseNf(
          "comment-placement",
          module.path,
          `${module.path} carries comments without their authenticated source; normalize its source first`,
        );
      }
      // A created module may hold only area records (an area record module).
      if (
        module.created &&
        statementsOf(module.root).length === 0 &&
        this.areaEdits.get(module)?.edits.some((edit) => edit.kind === "area.record.set") !== true
      ) {
        this.index = this.createdAt.get(module.path)!;
        this.fail(
          "empty-module",
          `created module ${module.path} is still empty; add a declaration in the same batch`,
        );
      }
      // A collection declaration prints only its canonical form (no explicit descriptor defaults,
      // no empty options object); a non-canonical one would reparse to another module.
      for (const statement of statementsOf(module.root)) {
        if (canonicalizeCollectionDeclaration(statement) !== statement) {
          refuseNf(
            "unsupported-construct",
            module.path,
            "a collection declaration must be canonical: omit " +
              "required: false, unique: false, hasMany: true and an empty options object",
          );
        }
      }
      finals.push({ module, ...issued(module), file: module.observed!, text: "" });
    }
    this.deriveImports();
    this.checkRemovedExports();
    this.checkImportedReads();
    for (const entry of finals) issueFile(entry);
    // The caller's root markers, read off these trees, take the place of the markers the map names
    // by content id in the modules the batch changed, before anything prints.
    const markers = reseal?.(treeFiles());
    if (markers !== undefined && markers.size > 0) {
      for (const entry of finals) {
        let root = entry.module.root;
        for (const [at, statement] of statementsOf(entry.nf).entries()) {
          const marker = instanceMetadataV1(statement);
          const next = marker === undefined ? undefined : markers.get(marker.id);
          if (next === undefined || next.id === marker!.id) continue;
          root = replaceAt(root, [at, 31 - Math.clz32(METADATA_CHILD_MASK[statement.kind])], next);
        }
        if (root === entry.module.root) continue;
        // The caller's marker is content the batch did not lower, so the batch is not `checked`.
        this.unchecked = true;
        this.flagModule(entry.module, { unchecked: true });
        entry.module.root = root;
        Object.assign(entry, issued(entry.module));
        issueFile(entry);
      }
    }
    if (mode === "tree") return { kind: "applied", files: treeFiles() };
    // An observed module is spliced at its changed units; a created module, and one a
    // guard stops, is printed whole.
    const spliced = new Map<Final, Extract<NfSpliceOutcomeV1, { kind: "spliced" }>>();
    const reprinted = new Map<Final, string>();
    for (const entry of finals) {
      const observed = entry.module.observed;
      if (entry.module.created || observed === undefined) continue;
      if (this.input.reprint === true) {
        reprinted.set(entry, "auto-reprint");
        continue;
      }
      const moves = this.moves.flatMap((move) =>
        move.module === entry.module && move.tracker.path !== null
          ? [{ path: move.tracker.path, source: move.source, from: move.from }]
          : [],
      );
      const outcome = spliceChangedModuleV1(
        observed,
        entry.file,
        entry.basis?.table,
        this.modules,
        moves,
        this.moves.flatMap((move) => (move.source === observed ? [move.from] : [])),
      );
      if (outcome.kind === "spliced") {
        spliced.set(entry, outcome);
        entry.text = outcome.text;
      } else reprinted.set(entry, outcome.reason);
    }
    /** Created modules that take an earlier row: no comment basis or area edit here, the same NF and manifest. */
    const taken = new Map<Final, NfChangedModuleV1>();
    for (const entry of finals) {
      const row =
        entry.module.created && entry.basis === undefined && !this.areaEdits.has(entry.module)
          ? earlier.get(entry.module.path)
          : undefined;
      if (
        row === undefined ||
        row.file.nf.id !== entry.file.nf.id ||
        importBindingsKey(row.file.imports) !== importBindingsKey(entry.file.imports)
      )
        continue;
      taken.set(entry, row);
      entry.text = row.text;
    }
    workCount("nf.operations.created-prints-taken", taken.size);
    const whole = finals.filter((entry) => !spliced.has(entry) && !taken.has(entry));
    const texts = this.printFinal(whole.map((entry) => entry.file));
    whole.forEach((entry, at) => {
      entry.text = texts[at]!.text;
    });
    // Routing can change the manifest without changing the module's NF, so both are compared.
    for (let at = finals.length - 1; at >= 0; at -= 1) {
      const { module, file, basis } = finals[at]!;
      const observed = module.observed;
      if (
        observed !== undefined &&
        observed.nf.id === file.nf.id &&
        importBindingsKey(observed.imports) === importBindingsKey(file.imports) &&
        (!this.instanceCommentEdits.has(module.path) ||
          JSON.stringify(printCommentBasisOf(observed)?.table.rows ?? []) ===
            JSON.stringify(basis?.table.rows ?? []))
      ) {
        finals.splice(at, 1);
      }
    }
    // Area comment edits write only comment text: an observed module whose code the batch
    // leaves as it was is spliced at the edited comments, with or without `reprint`. A module whose
    // code changed takes them on its final text below.
    const commentOnly: NfChangedModuleV1[] = [];
    for (const module of this.areaEdits.keys()) {
      if (
        module.created ||
        this.modules.get(module.path) !== module ||
        finals.some((final) => final.module === module)
      )
        continue;
      const edited = this.finishAreaEdits(module, module.observed!);
      if (edited !== undefined) {
        commentOnly.push(
          Object.freeze({
            path: module.path,
            created: false,
            file: edited.file,
            text: edited.text,
            hunks: edited.hunks,
          }),
        );
      }
    }
    const removed = this.input.files.flatMap((file) =>
      this.modules.has(file.path) ? [] : [file.path],
    );
    const verification =
      finals.length === 0 && removed.length === 0 && commentOnly.length === 0
        ? ("none" as const)
        : this.operands > 0 && !this.untrusted
          ? ("trusted" as const)
          : this.operands === 0 && !this.unchecked
            ? ("checked" as const)
            : ("direct" as const);
    // A changed module no operation is known to have written counts as direct.
    const written =
      verification === "direct"
        ? [
            ...finals.map((entry) => entry.module),
            ...commentOnly.map((output) => this.modules.get(output.path)!),
          ]
        : [];
    const directPaths =
      verification === "direct"
        ? written
            .filter((module) => {
              const flags = this.moduleFlags.get(module);
              return flags === undefined || !keptByFlags(flags);
            })
            .map((module) => module.path)
        : undefined;
    const trustedPaths =
      verification === "direct"
        ? written
            .filter((module) => {
              const flags = this.moduleFlags.get(module);
              return flags !== undefined && flags.operands > 0 && !flags.untrusted;
            })
            .map((module) => module.path)
        : undefined;
    /** A spliced module's hunks once its area comment edits are applied to the spliced text. */
    const composed = new Map<Final, readonly NfSpliceHunkV1[]>();
    for (const entry of finals) {
      const splice = spliced.get(entry);
      const row = taken.get(entry);
      if (splice !== undefined) entry.file = splice.file;
      else if (row !== undefined) entry.file = row.file;
      else {
        const print = this.printedFiles.get(entry.file.path);
        if (print?.source !== entry.text)
          refuseNf(
            "unsupported-construct",
            entry.file.path,
            "the canonical print has no exact occurrence positions",
          );
        try {
          entry.file = issuePrintedNormFileV1(
            entry.file,
            entry.text,
            print.spans,
            print.metadata.names,
            print.metadata.comments,
          );
        } catch (error) {
          if (error instanceof NormalizeError && error.code === "KST_COMMENT_PLACEMENT_UNSUPPORTED")
            throw new OperandLoweringError(error);
          throw error;
        }
      }
      // Area comments go into the final text, its splice or its print; they attach as that text reads.
      if (this.areaEdits.has(entry.module)) {
        const edited = this.finishAreaEdits(entry.module, entry.file);
        if (edited !== undefined) {
          if (splice !== undefined)
            composed.set(entry, composeHunks(splice.hunks, edited.hunks, edited.text));
          entry.file = edited.file;
          entry.text = edited.text;
        }
      }
    }
    const outputs: NfChangedModuleV1[] = [
      ...finals.map((entry) => {
        const hunks = composed.get(entry) ?? spliced.get(entry)?.hunks;
        const reason = reprinted.get(entry);
        const observed = entry.module.created ? undefined : entry.module.observed;
        const kept =
          observed === undefined
            ? undefined
            : keptNodes(entry.module.log, observed.nf, entry.file.nf);
        return Object.freeze({
          path: entry.module.path,
          created: entry.module.created,
          file: entry.file,
          text: entry.text,
          ...(hunks === undefined ? {} : { hunks: Object.freeze(hunks) }),
          ...(reason === undefined ? {} : { reprinted: reason }),
          ...(kept === undefined || kept.length === 0 ? {} : { kept }),
        });
      }),
      ...commentOnly,
    ];
    const byModule = new Map([
      ...finals.map((entry) => [entry.module, entry.file] as const),
      ...commentOnly.map((output) => [this.modules.get(output.path)!, output.file] as const),
    ]);
    const files = [...this.modules.values()].map(
      (module) => byModule.get(module) ?? module.observed!,
    );
    const finalRoot = (module: WorkingModule): NormNode =>
      byModule.get(module)?.nf ?? module.observed!.nf;
    // A removed module leaves no reference.
    const reference = (
      unit: Tracker | string,
      module?: WorkingModule,
    ): NfResultRefV1 | undefined => {
      if (typeof unit === "string")
        return this.modules.has(unit) ? { kind: "module", path: unit } : undefined;
      const owner =
        module ?? [...this.modules.values()].find((entry) => entry.trackers.includes(unit));
      if (owner === undefined || this.modules.get(owner.path) !== owner || unit.path === null)
        return undefined;
      const node = nodeAtPath(finalRoot(owner), unit.path) as NormNode | undefined;
      // The occurrence finds the node when its content id is not unique in the module.
      return node === undefined
        ? undefined
        : {
            kind: "node",
            path: owner.path,
            id: node.id,
            occurrence: Object.freeze([...unit.path]),
          };
    };
    const operations = this.results.map((result, index): NfOperationResultV1 => {
      const refs = result.units.flatMap((unit) => reference(unit) ?? []);
      return Object.freeze({
        index,
        status: result.status,
        ...(refs.length > 0 ? { refs: Object.freeze(refs) } : {}),
        ...(result.scoped === undefined ? {} : { commentsScoped: result.scoped }),
        ...(result.link === undefined ? {} : { link: result.link }),
        ...(result.declarations === undefined ? {} : { declarations: result.declarations }),
        ...(result.sites === undefined ? {} : { sites: result.sites }),
      });
    });
    const aliases: Record<string, NfResultRefV1> = {};
    for (const [name, entry] of this.aliases) {
      const ref =
        entry.kind === "module" ? reference(entry.path) : reference(entry.tracker, entry.module);
      if (ref !== undefined) aliases[name] = ref;
    }
    const outcome = Object.freeze({
      kind: "applied" as const,
      verification,
      files: Object.freeze(files),
      changed: Object.freeze(outputs),
      ...(removed.length === 0 ? {} : { removed: Object.freeze(removed) }),
      ...(directPaths === undefined ? {} : { directPaths: Object.freeze(directPaths) }),
      ...(trustedPaths === undefined ? {} : { trustedPaths: Object.freeze(trustedPaths) }),
      operations: Object.freeze(operations),
      aliases: Object.freeze(aliases),
    });
    if (verification === "trusted") recordTrustedNfOutcomeV1(outcome);
    if (verification === "checked") recordCheckedNfOutcomeV1(outcome);
    recordIssuedNfOutcomeV1(outcome);
    return outcome;
  }
}

/**
 * The observed nodes of one module whose identity a matcher could lose to the batch's edits, with
 * where the batch left each (`NfChangedModuleV1.kept`). The module's edit log names every place
 * the batch changed a child list: for each, the list's holder (flagged `holder`) and its
 * ancestors, the holder's observed children, a node moved within the module, and a node replaced
 * in place (flagged `replaced`, followed as a place: its final node is the replacement). An
 * observed child of a holder that has no row was removed. Each is read back to its observed
 * occurrence and followed to its final one through the same log; a node the batch made has no
 * observed occurrence, and one it removed (or replaced, but for its `replaced` row) has no final
 * one. No tree is walked. With `L` log entries and depth `D`, reading back the holders costs
 * O(L² · D) path steps, up to O(L² · D²) when holders are nodes the batch made (each shorter
 * prefix is read back in turn); following the `N` candidates forward costs O(N · L · D). `N` is
 * the edited holders' ancestors and children plus the moved and replaced nodes.
 */
function keptNodes(
  log: readonly Transform[],
  observed: NormNode,
  final: NormNode,
): readonly NfKeptNodeV1[] {
  /**
   * The observed path of `path`, read before `log[upto]`; for a node the batch made, its nearest
   * observed ancestor. O(upto · D) per prefix tried.
   */
  const observedOf = (path: Path, upto: number): number[] => {
    for (let length = path.length; length >= 0; length -= 1) {
      let current: number[] | null = path.slice(0, length);
      for (let at = upto - 1; at >= 0 && current !== null; at -= 1)
        current = unapplyTransform(current, log[at]!);
      if (current !== null) return current;
    }
    return [];
  };
  const holders = new Map<string, number[]>();
  const nodes = new Map<string, number[]>();
  const replaced = new Map<string, number[]>();
  const holder = (path: Path, upto: number): void => {
    const at = observedOf(path, upto);
    holders.set(at.join("."), at);
  };
  log.forEach((change, index) => {
    switch (change.kind) {
      case "insert":
      case "remove":
        holder(change.parent, index);
        return;
      case "replace": {
        holder(change.at.slice(0, -1), index);
        const at = observedOf(change.at, index);
        if (at.length === change.at.length) replaced.set(at.join("."), at);
        return;
      }
      case "nest":
        holder(change.parent, index);
        return;
      case "move": {
        holder(change.from.slice(0, -1), index);
        // `to` is read after the move.
        holder(change.to.slice(0, -1), index + 1);
        const from = observedOf(change.from, index);
        if (from.length === change.from.length) nodes.set(from.join("."), from);
      }
    }
  });
  for (const path of holders.values()) {
    for (let length = 0; length <= path.length; length += 1) {
      const ancestor = path.slice(0, length);
      nodes.set(ancestor.join("."), ancestor);
    }
    const node = nodeAtPath(observed, path) as NormNode | undefined;
    if (node === undefined) continue;
    forEachChild(node, (_child, index) => {
      const child = [...path, index];
      nodes.set(child.join("."), child);
    });
  }
  const kept: NfKeptNodeV1[] = [];
  const follow = (key: string, path: number[], role: Tracker["role"]): void => {
    const tracker: Tracker = { path: [...path], role };
    for (const change of log) applyTransform(tracker, change);
    if (tracker.path === null) return;
    const before = nodeAtPath(observed, path) as NormNode | undefined;
    const after = nodeAtPath(final, tracker.path) as NormNode | undefined;
    if (before === undefined || after === undefined) return;
    kept.push(
      Object.freeze({
        observed: Object.freeze(path),
        observedId: before.id,
        occurrence: Object.freeze(tracker.path),
        id: after.id,
        ...(role === "row"
          ? { replaced: true as const }
          : holders.has(key)
            ? { holder: true as const }
            : {}),
      }),
    );
  };
  // A node followed as a place survives its own replacement; as a node it does not, so a replaced
  // node has its `replaced` row only.
  for (const [key, path] of nodes) if (!replaced.has(key)) follow(key, path, "ref");
  for (const [key, path] of replaced) follow(key, path, "row");
  return Object.freeze(kept);
}

/** The JSX property name grammar; every name it admits is one the printer writes. */
const JSX_PROPERTY_NAME = /^[A-Za-z_$][\w$-]*(?::[A-Za-z_$][\w$-]*)?$/u;

/**
 * Why normalization gives no `JsxText` with the atom `text` under `tag`; undefined when the atom's
 * canonical print cooks back to it. Catalog markers are found by their `/**` opener in the source
 * text, so a text that holds one can be read as a marker or swallow the module's record.
 */
function jsxTextRefusal(tag: string, text: string): string | undefined {
  if (text === "") return "an empty text renders nothing and has no text child";
  if (/\p{Surrogate}/u.test(text))
    return "the text holds a lone surrogate, which source text cannot store";
  const printed = escapeJsxText(text);
  if (RAW_TEXT_ELEMENTS.has(tag) && printed !== text) {
    return `text under <${tag}> is not reference-decoded, so it cannot hold a character that prints as a character reference`;
  }
  if (printed.includes("/**"))
    return "the text holds /**, which opens a catalog marker comment in source text";
  return undefined;
}

/** The count of a module's statements before its assembly record, which is its last statement. */
function codeLength(root: Plain): number {
  const statements = statementsOf(root);
  const last = statements.at(-1);
  return last !== undefined && Assembly.is(last) ? statements.length - 1 : statements.length;
}

/** The elements of a route array; a route table path always names an array literal. */
function arrayElements(node: Plain | undefined): readonly Plain[] {
  if (node === undefined || !ArrayLit.is(node))
    throw new TypeError("a route table path names an array literal");
  return ArrayLit.elements(node);
}

/** `object` as a row of `table`: a `defineRoute(...)` call when the table writes its rows so. */
function routeRow(table: NfRouteTableV1, object: Plain): Plain {
  return table.defineRoute === undefined
    ? object
    : {
        kind: "Call",
        atoms: [],
        children: [
          { kind: "Ident", atoms: [table.defineRoute], children: [] },
          { kind: "Missing", atoms: [], children: [] },
          object,
        ],
      };
}

/** A route row; `info` holds `record` or `list` (one at most: a page is a record page or a list page). */
function routeObject(
  path: string,
  component: string,
  ...infos: readonly (readonly ["record" | "list", string] | undefined)[]
): Plain {
  const members = infos.flatMap((info) =>
    info === undefined
      ? []
      : [
          {
            kind: "Prop",
            atoms: [info[0]],
            children: [{ kind: "StrLit", atoms: [info[1]], children: [] }],
          } as const,
        ],
  );
  return {
    kind: "ObjectLit",
    atoms: [],
    children: [
      {
        kind: "Prop",
        atoms: ["path"],
        children: [{ kind: "StrLit", atoms: [path], children: [] }],
      },
      {
        kind: "Prop",
        atoms: ["component"],
        children: [{ kind: "Ident", atoms: [component], children: [] }],
      },
      ...(members.length === 0
        ? []
        : [
            {
              kind: "Prop",
              atoms: ["info"],
              children: [{ kind: "ObjectLit", atoms: [], children: members }],
            } as const,
          ]),
    ],
  };
}

/** Locals that a component's parameter list binds (`props`, or the destructured names). */
function componentParameterNames(component: Plain): readonly string[] {
  const params = ComponentDecl.is(component) ? ComponentDecl.params(component) : undefined;
  if (params === undefined) return [];
  if (ComponentPropsParam.is(params)) return [ComponentPropsParam.local(params)];
  if (!ComponentParams.is(params)) return [];
  return Array.from({ length: ComponentParams.bindingCount(params) }, (_, at) =>
    ComponentParams.bindingLocal(params, at),
  );
}

/** The category a replacement keeps: binding keyword, function or type. */
function category(node: Plain): string | undefined {
  if (InlineServerFunction.is(node) || InlineServerCallableDecl.is(node)) return "function";
  switch (node.kind) {
    case "VarDecl":
      return VarDecl.is(node) ? VarDecl.declKind(node) : undefined;
    case "FuncDecl":
      return "function";
    case "ClassDecl":
      return "class";
    case "EnumDecl":
      return "enum";
    case "InterfaceDecl":
    case "TypeAliasDecl":
      return "type";
    case "CoreActionDecl":
    case "RouterClientActionDecl":
    case "RouterServerActionDecl":
    case "RouterClientQueryDecl":
    case "RouterServerQueryDecl":
      return "const";
    default:
      return undefined;
  }
}

/** The path of the function that is the statement's value: a function declaration, or a variable's arrow or function initializer. */
function valueFunctionPath(node: Plain, at: number): Path | undefined {
  if (FuncDecl.is(node) || ComponentDecl.is(node) || InlineServerCallableDecl.is(node)) return [at];
  const init = VarDecl.is(node) ? VarDecl.init(node) : undefined;
  return init !== undefined &&
    (Arrow.is(init) || FunctionExpr.is(init) || InlineServerFunction.is(init))
    ? [at, VarDecl.slots.init]
    : undefined;
}

/** Whether a function node lies on the way from `from` (excluded) to `to` (excluded) in `root`. */
export function insideFunction(root: Plain, from: Path, to: Path): boolean {
  let node = nodeAtPath(root, from)!;
  for (const step of to.slice(from.length, -1)) {
    node = childAt(node, step) as Plain;
    if (isFunctionNode(node) || MethodProp.is(node)) return true;
  }
  return false;
}

/**
 * The reads `module` makes as it loads: each statement's reads outside the function that is its
 * value (`valueFunctionPath`), and all reads of such a function the module calls or renders as it
 * loads (`calledAt`), transitively.
 */
function loadTimeReads(module: WorkingModule): ReferenceSite[] {
  const statements = statementsOf(module.root);
  const sites = referenceSites(module.root, importLocalsOf(module)).filter((site) => !site.inType);
  const declaring = new Map<string, number>();
  statements.forEach((node, at) => {
    if (!isImportNode(node))
      for (const name of declaredNames(node))
        if (spacesOf(node).includes("value")) declaring.set(name, at);
  });
  const eager = new Set<number>();
  const load = (site: ReferenceSite) => {
    const at = site.path[0]!;
    const deferred = valueFunctionPath(statements[at]!, at);
    return eager.has(at) || deferred === undefined || !isPrefix(deferred, site.path);
  };
  for (let grew = true; grew;) {
    grew = false;
    for (const site of sites) {
      if (
        !load(site) ||
        !Array.isArray(site.binder) ||
        site.binder.length > 0 ||
        !calledAt(module.root, site.path)
      )
        continue;
      const read = declaring.get(site.name);
      if (
        read === undefined ||
        eager.has(read) ||
        valueFunctionPath(statements[read]!, read) === undefined
      )
        continue;
      eager.add(read);
      grew = true;
    }
  }
  return sites.filter(load);
}

/** The project modules a module root imports, re-exports included. */
export function projectImportTargets(root: Plain): string[] {
  return statementsOf(root).flatMap((node) =>
    ImportDecl.is(node) && ImportDecl.targetKind(node) === "project" && runsImport(node)
      ? [ImportDecl.target(node)]
      : NamespaceImportDecl.is(node) && NamespaceImportDecl.targetKind(node) === "project"
        ? [NamespaceImportDecl.target(node)]
        : SideEffectImport.is(node) && SideEffectImport.targetKind(node) === "project"
          ? [SideEffectImport.target(node)]
          : [],
  );
}

/** Whether an import statement loads its module: an `import type` statement is erased. */
function runsImport(node: Plain): boolean {
  // `import { type T } from "./m"` keeps `import "./m"` in the compiled client; only `import type` is erased.
  return !ImportDecl.is(node) || !ImportDecl.typeOnly(node);
}

/** The project module, and the export name (undefined: the namespace), of each import local of a module root. */
function projectImportOrigins(
  root: Plain,
): Map<string, { readonly path: string; readonly imported: string | undefined }> {
  return new Map(
    statementsOf(root).flatMap(
      (
        node,
      ): (readonly [string, { readonly path: string; readonly imported: string | undefined }])[] =>
        ImportDecl.is(node) && ImportDecl.targetKind(node) === "project"
          ? Array.from(
              { length: ImportDecl.bindingCount(node) },
              (_, at) =>
                [
                  ImportDecl.bindingLocal(node, at),
                  { path: ImportDecl.target(node), imported: ImportDecl.bindingImported(node, at) },
                ] as const,
            )
          : NamespaceImportDecl.is(node) && NamespaceImportDecl.targetKind(node) === "project"
            ? importDeclLocals(node).map(
                (local) =>
                  [local, { path: NamespaceImportDecl.target(node), imported: undefined }] as const,
              )
            : [],
    ),
  );
}

/** Whether the read at `path` calls, constructs, tags or renders what it reads (through `as` and `!`). */
function calledAt(root: Plain, path: Path): boolean {
  if (Element.is(nodeAtPath(root, path)!)) return true;
  let at = path;
  let parent = nodeAtPath(root, at.slice(0, -1));
  while (parent !== undefined && at.at(-1) === 0 && (AsExpr.is(parent) || NonNull.is(parent))) {
    at = at.slice(0, -1);
    parent = nodeAtPath(root, at.slice(0, -1));
  }
  if (parent === undefined) return false;
  const slot = at.at(-1);
  return (
    (Call.is(parent) && slot === Call.slots.callee) ||
    (New.is(parent) && slot === New.slots.callee) ||
    (TaggedTemplate.is(parent) && slot === TaggedTemplate.slots.tag) ||
    (OptionalChain.is(parent) &&
      slot === OptionalChain.slots.base &&
      OptionalChain.segmentCount(parent) > 0 &&
      ChainCall.is(OptionalChain.segment(parent, 0)))
  );
}

/** A module binding's key: a value and a type of one name are different bindings. */
const bindingKey = (namespace: "value" | "type", name: string): string => `${namespace}:${name}`;

/** The namespaces a module declaration binds its names in: a class or enum binds a value and a type. */
const spacesOf = (node: Plain): readonly ("value" | "type")[] =>
  ClassDecl.is(node) || EnumDecl.is(node)
    ? ["value", "type"]
    : category(node) === "type"
      ? ["type"]
      : ["value"];

/** Whether the node at `path` is an object property, whose key a comment can sit at. */
function propertyAt(module: WorkingModule, path: Path): boolean {
  const node = nodeAtPath(module.root, path);
  return node !== undefined && (Prop.is(node) || MethodProp.is(node));
}

/** KST_COMMENT_PLACEMENT_UNSUPPORTED `unsupported-placement`: a comment at a route row's property key that an edit of the table would move. */
function refuseRowKeyComment(
  module: WorkingModule,
  row: SourceCommentRowV1,
  outcome: string,
): never {
  throw new OperandLoweringError(
    new NormalizeError(
      "KST_COMMENT_PLACEMENT_UNSUPPORTED",
      `cannot print comments in ${module.path}: the comment ${JSON.stringify(row.text)} at a route row's property key ${outcome}; move it before the row`,
      {
        id: "edit-comment-placement",
        params: {
          path: module.path,
          start: row.start,
          end: row.end,
          reason: "unsupported-placement",
        },
      },
    ),
  );
}

/**
 * `node`, moved from module `from` to module `to`, with each relative `import("…")` specifier spelled
 * to reach the same module from `to`. A specifier that does not resolve, or that is not a string
 * where the directory changes, refuses `capture`.
 */
function rebaseDynamicImports(
  node: Plain,
  from: string,
  to: string,
  known: ProjectPathLookup,
): Plain {
  if (DynamicImport.is(node)) {
    const specifier = DynamicImport.specifier(node) as Plain;
    if (!StrLit.is(specifier)) {
      if (from.slice(0, from.lastIndexOf("/")) === to.slice(0, to.lastIndexOf("/"))) return node;
      return refuseNf(
        "capture",
        to,
        "the moved code imports a module by a computed specifier, which the destination would resolve elsewhere",
      );
    }
    const spelled = StrLit.value(specifier);
    if (!isProjectSpecifier(spelled)) return node;
    const target = resolveSpecifier(from, spelled, known);
    if (target === null)
      refuseNf(
        "capture",
        to,
        `the moved code imports ${JSON.stringify(spelled)}, which does not resolve from ${from}`,
      );
    if (resolveSpecifier(to, spelled, known) === target) return node;
    return withChildren(node, [{ ...specifier, atoms: [relativeSpecifier(to, target, known)] }]);
  }
  let changed = false;
  const children = mapChildren(node, (child: Plain) => {
    const next = rebaseDynamicImports(child, from, to, known);
    changed ||= next !== child;
    return next;
  });
  return changed ? withChildren(node, children) : node;
}

/** Whether the reference at `path` is written by an assignment, an update or a pattern leaf. */
function assignsTo(root: Plain, path: Path): boolean {
  return isAssignmentWriteSlot(nodeAtPath(root, path.slice(0, -1))!, path.at(-1));
}

/**
 * Apply batch import renames to the free reads and component heads of an NF
 * fragment, and to the free names its type nodes use (type references,
 * `typeof` and computed member names; `referenceSites` resolves them with the
 * type walker). A fragment that already
 * spells a rename's target refuses, since a binding of it inside the fragment
 * would capture the renamed reads.
 */
function renameFragment(
  node: Plain,
  renames: ReadonlyMap<string, string>,
  fail: (detail: string) => never,
): Plain {
  const effective = new Map([...renames].filter(([from, to]) => from !== to));
  if (effective.size === 0) return node;
  const targets = new Map([...effective].map(([from, to]) => [to, from]));
  const spells = (current: Plain): void => {
    const check = (root: string | undefined): void => {
      const requested = root === undefined ? undefined : targets.get(root);
      if (requested !== undefined) {
        fail(
          `the operand spells ${root}, the module's existing local for the import this batch requested as ` +
            `${requested}; read the import as ${requested} and give other bindings another name`,
        );
      }
    };
    // An element's tag names its binding through its head root.
    if (Element.is(current)) check(tagBindingRoot(Element.tag(current)));
    else for (const atom of current.atoms) check(atom);
    forEachChild(current, spells);
  };
  spells(node);
  const wrapper: Plain = { kind: "Module", atoms: [], children: [node] };
  let result = wrapper;
  for (const site of referenceSites(wrapper, new Set())) {
    const to = effective.get(site.name);
    if (to === undefined || site.binder !== null) continue;
    const target = nodeAtPath(result, site.path)!;
    result = replaceAt(result, site.path, { ...target, atoms: renamedReferenceAtoms(target, to) });
  }
  return statementsOf(result)[0]!;
}

/**
 * One list of hunks for two edits in a row: `first` (offsets in the base text) gives the middle
 * text, and `second` (offsets in the middle text) gives `after`. Hunks whose ranges in the middle
 * text touch join; a group's ends lie outside every hunk in it, where the texts map by shifts.
 */
function composeHunks(
  first: readonly NfSpliceHunkV1[],
  second: readonly NfSpliceHunkV1[],
  after: string,
): NfSpliceHunkV1[] {
  let shift = 0;
  const ranges = [
    ...first.map((hunk) => {
      const start = hunk.start + shift;
      shift += hunk.text.length - (hunk.end - hunk.start);
      return {
        start,
        end: start + hunk.text.length,
        first: hunk.text.length - (hunk.end - hunk.start),
        second: 0,
      };
    }),
    ...second.map((hunk) => ({
      start: hunk.start,
      end: hunk.end,
      first: 0,
      second: hunk.text.length - (hunk.end - hunk.start),
    })),
  ].sort((left, right) => left.start - right.start || left.end - right.end);
  const groups: { start: number; end: number; first: number; second: number }[] = [];
  for (const range of ranges) {
    const last = groups.at(-1);
    if (last !== undefined && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
      last.first += range.first;
      last.second += range.second;
    } else groups.push({ ...range });
  }
  let before = { first: 0, second: 0 };
  return groups.map((group) => {
    const hunk = {
      start: group.start - before.first,
      end: group.end - before.first - group.first,
      text: after.slice(group.start + before.second, group.end + before.second + group.second),
    };
    before = { first: before.first + group.first, second: before.second + group.second };
    return hunk;
  });
}

/** The manifest's bindings as a set: their order follows statement order, which the NF id covers. */
function importBindingsKey(bindings: NormFile["imports"]): string {
  return JSON.stringify(
    bindings.map((binding) => [binding.specifier, binding.imported, binding.local]).sort(),
  );
}
