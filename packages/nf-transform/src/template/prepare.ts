/**
 * Template preparation at NF level: one exported template
 * declaration → a slot table with dependency edges and spelled-out type facts. Pure: schema facts
 * (collection names, fields, value types) are not resolved here; slots that need them carry
 * `source` / `dependsOn` for the project-service specializer.
 */
import {
  childAt,
  childCount,
  collectScopeBindings,
  declarationLocalNames,
  forEachChild,
  forEachRuntimeChild,
  routerWrapperHandleV1,
  forEachTypeName,
  holeCallName,
  typeNodeText,
  moduleImportLocalsOf,
  moduleBindingsV1,
  isNativeIntrinsicTagName,
  resolutionCacheV1,
  resolveValueV1,
  scopeChainAtV1,
  type ImportSpecifierSpelling,
  type ProjectPathLookup,
  type NodeLike,
  holeImportFacts,
  isTypeEdgeChild,
  lexicalBindingOccurrencesForChild,
  someRuntimeChild,
  walkLexicalScopes,
  unwrapAsExpr,
  type ExpressionSlotFact,
  type HoleCallName,
  type HoleImportFacts,
  type HoleSpec,
  type LexicalBindingOccurrence,
  type NormNode,
  type ScopeBindingFact,
  type TemplateFieldFilter,
  type TemplateSlotKind,
  type NormKind,
  type TypeFact,
} from "@karst/nf-core";
import {
  AsExpr,
  Assign,
  Attr,
  Call,
  CollectionDecl,
  ComponentDecl,
  ComponentParams,
  ComponentPropsParam,
  ComputedMethodProp,
  ComputedProp,
  Element,
  Fragment,
  FunctionLike,
  Ident,
  ImportDecl,
  Logical,
  InlineServerCallableDecl,
  InlineServerFunction,
  InterfaceDecl,
  Module,
  NamespaceImportDecl,
  Param,
  ParamList,
  Prop,
  StrLit,
  TypeAliasDecl,
  TypeAnn,
  TypeParam,
  TypeParams,
  TypeKeyword,
  Update,
  VarDecl,
  ArrayLit,
  ArrayType,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";

import {
  collectDeclFreeReferences,
  importTargetOf,
  importTargetSpecifier,
  nodeAtPath,
  type ImportTargetV1,
} from "@karst/nf-core";
import { collectionDeclarationCall } from "../decl-shape";
import {
  isPrefix,
  literalNode,
  replaceAt,
  statementsOf,
  type Path,
  type Plain,
} from "../nf-operations/tree";
import { namesBoundAnywhere } from "../nf-operations/scope";
import type { NormFile } from "../project";
import { templateIconFactV1, templateIconLocalsV1 } from "./icons";
import {
  isPlainTypeReference,
  isTemplateRowAccessorType,
  optionalFact,
  templateRowKeyMemberV1,
  templateRowKeysShapeOf,
  templateTypeFacts,
  typeFactNarrows,
  UNSPELLED_TYPE,
  type TemplateRowKeysShapeV1,
  type TemplateTypeFacts,
} from "./type-facts";

export type { HoleSpec, TemplateFieldFilter, TemplateSlotKind };

/**
 * Evaluation role of one hole occurrence, from its NF parent:
 * - `prop`: a JSX attribute value or JSX spread attribute;
 * - `child`: a JSX child of an element or fragment;
 * - `property-key`: the key of a computed object property (`{ [field]: value }`);
 * - `expression`: any other expression position.
 * A hole whose value is discarded (an expression statement) is refused.
 */
export type TemplateSlotPlacement = "prop" | "child" | "property-key" | "expression";

/**
 * One hole call in the template NF. `path` is the occurrence's unique key: equal hole calls share
 * one content id, so several occurrences can carry the same `placeholderId`. A fill applies its
 * replacements in reverse document order so an earlier replacement never shifts a later path.
 */
export interface TemplateSlotOccurrence {
  /** Child-index path from the template declaration (`TemplateSlotTable.nf`) to the hole Call. */
  readonly path: readonly number[];
  /** Content id of the hole Call at `path`; filling verifies it before replacing the node. */
  readonly placeholderId: string;
  readonly placement: TemplateSlotPlacement;
}

interface TemplateSlotBase {
  /** The hole name; unique in the table. */
  readonly id: string;
  /** Every occurrence of this name, in document order. All take the same fill. */
  readonly occurrences: readonly TemplateSlotOccurrence[];
  /**
   * Bindings a fill may reference: template-local bindings and parameters in scope at every
   * occurrence (same name and fact), sorted by name. Module-level bindings are excluded; inside a
   * `"use server"` function only bindings opened inside it count. A `const`/`let` declared at or
   * after the hole's statement, and a parameter at or after the parameter whose default holds the
   * hole, are excluded (TDZ). Types come from written
   * annotations (a written named type stays `opaque`, as printed text); a binding whose type is not written
   * is excluded, though it still shadows outer bindings of its name.
   *
   * A binding TypeScript may have narrowed at the hole is excluded too, conservatively: its fact
   * contains a literal union, nullable or optional, and it is a `const`/`let` with a non-hole
   * initializer, or is assigned anywhere in the template, or the hole sits under `if`, `?:`,
   * `&&`/`||`/`??`, a loop or `switch`, an optional chain or a `Show`/`Match`/`Switch` element, or
   * follows a `return`/`throw`/`break`/`continue` earlier in an enclosing block. Checking a fill
   * against the declared type of such a binding could disagree with TypeScript (TS2367).
   */
  readonly scope: readonly ScopeBindingFact[];
  /**
   * `spec.required`, default true, for the sources `sourceKeepsRequired` names; other sources are
   * optional. Omission removes a prop
   * or child, and replaces an ordinary expression occurrence with `undefined`.
   */
  readonly required: boolean;
  /**
   * Upstream slot ids (`spec.of`), acyclic. A `field-path` slot depends on exactly one
   * `schema-collections`, `schema-rows` or `field-path` slot; a `literal` slot with `of` depends on a
   * `field-path` (a value of that field) or on a scope-binding slot other than `schema-rows` (a value
   * of the bound accessor's result type);
   * an `expression` slot with `of` depends on a collection root (library templates only).
   * A named-source slot may depend on a collection or field path; this also permits a sourced
   * `schema-collections` slot to depend on its relationship field. A `comparison-operators` slot
   * may also depend on a scope-binding slot other than `schema-rows`. Input-form sources depend
   * on an ordinary string literal slot containing the inline answer type.
   */
  readonly dependsOn: readonly string[];
  /** Parent slot whose fill is passed to matching slots of a child template. Not a schema edge. */
  readonly provides?: string;
  /** Scope binding with the canonical row-accessor type for the provided collection. */
  readonly rows?: string;
  /** Library-only exact child template exports generated from catalog family source. */
  readonly templates?: readonly string[];
  /** Library-only named schema source supplying or validating the slot fill. */
  readonly from?: string;
  /**
   * `"schema-collections"`: the hole's type is `CollectionName` imported from `karst/db`.
   * The slot is a literal whose candidates are the accepted schema's collection names; its `type`
   * stays `opaque` until specialization. `"schema-rows"` is a scope-binding slot with the
   * canonical row-accessor type; its completed collection specializes only its dependents.
   */
  readonly source?: "schema-collections" | "schema-rows";
  /** `spec.filter`; only on `field-path` slots. */
  readonly filter?: TemplateFieldFilter;
  /** `spec.doc`: what the slot means, for authors choosing a fill. */
  readonly doc?: string;
  /** `spec.pointer`: a write result that hand-edits the instance's code names this slot. Like `doc`, no fill reads it. */
  readonly pointer?: true;
  /**
   * `spec.when` (`"<slot>=<value>"`): the slot applies only while `slot`'s literal fill is `value`.
   * `slot` is a literal slot of this table whose type is a literal union containing `value`, or
   * boolean; this slot is optional. Filling refuses KST_TEMPLATE_FILL_TYPE_MISMATCH when this slot is filled and `slot` is
   * filled with another member of its type; an unfilled `slot` does not refuse.
   */
  readonly when?: { readonly slot: string; readonly value: string | number | boolean };
  /**
   * The record shape of a `row-keys`, `route-links`, `filter-fields` or `field-tones` slot's literal type, read
   * from its type node: one record, or an array of records.
   */
  readonly rowKeys?: TemplateRowKeysShapeV1;
}

/**
 * One slot-table row. `type` is the hole's spelled-out type argument as a fact. A hole without a
 * type argument must declare `of`; its `type` is `opaque` with empty text until schema
 * specialization supplies it. An expression
 * slot's type is the arrow shape of a function-typed hole, otherwise `{ params: [], result }`.
 */
export type TemplateSlot =
  | (TemplateSlotBase & { readonly kind: "expression"; readonly type: ExpressionSlotFact })
  | (TemplateSlotBase & {
      readonly kind: Exclude<TemplateSlotKind, "expression">;
      readonly type: TypeFact;
    });

/**
 * An import of the template module that the template declaration reads: its import node's target,
 * which the fill maps directly. A project target names the module the template's
 * import statement names, not a routed declaring module.
 */
export interface TemplateImportRequirement {
  readonly target: ImportTargetV1;
  readonly imported: string;
  readonly local: string;
  readonly mode: "value" | "type";
}

/**
 * How a new-collection preset names its collection (`TemplateSlotTable.collection`): a literal
 * name, or a name slot, which with `default` is optional and names `default` while unfilled.
 */
export type TemplateCollectionPresetV1 =
  | { readonly name: string }
  | { readonly nameSlot: string; readonly default?: string };

export type TemplateStateSiteKindV1 = "createSignal" | "createStore" | "component";

export interface TemplatePreparedStateSiteV1 {
  readonly path: readonly number[];
  readonly kind: TemplateStateSiteKindV1;
}

/**
 * One `instanceKey()` call in the template NF. Not a slot: no fill names it. Filling replaces it
 * with the instance's Router key literal (`templateInstanceRouterKeyV1`).
 */
export interface TemplateInstanceKeyOccurrenceV1 {
  /** Child-index path from the template declaration to the `instanceKey()` Call. */
  readonly path: readonly number[];
  /** Content id of the Call at `path`; filling verifies it before replacing the node. */
  readonly placeholderId: string;
}

export interface TemplateSlotTable {
  readonly template: {
    readonly module: string;
    readonly export: string;
    /** Content id of the template declaration. */
    readonly declarationId: string;
  };
  /**
   * The template declaration's NF, unchanged. Each hole Call at an occurrence path is its
   * placeholder: filling replaces exactly those paths (checking `placeholderId`), and a hole left
   * unreplaced is still bound to `karst/templates`, so program admission refuses it (KST_UNFILLED_TEMPLATE_HOLE).
   */
  readonly nf: NormNode;
  /**
   * Imports the filled code needs: those the declaration reads outside hole calls. Sorted by
   * target, imported, local, mode, target kind. Excludes `karst/templates` and hole type arguments.
   */
  readonly imports: readonly TemplateImportRequirement[];
  /**
   * Imports needed to resolve `opaque` text in slot types and scope facts (for example
   * `ProjectRow`), for a type-check prelude. Same order. Module-local types cannot be imported by a
   * prelude, so a slot type or scope fact naming one refuses `module-reference`.
   */
  readonly typeContextImports: readonly TemplateImportRequirement[];
  /** Upstream slots first; available slots retain their first-occurrence order. */
  readonly slots: readonly TemplateSlot[];
  /** Runtime calls and component elements, resolved against lexical value bindings. */
  readonly stateSites: readonly TemplatePreparedStateSiteV1[];
  /**
   * Optional-member markers, removed by filling: each is an object member's value, one array
   * element or a JSX attribute's value. The controlling slot is a boolean literal; false removes
   * the member, element or attribute.
   */
  readonly optionalMembers?: readonly { readonly path: readonly number[]; readonly slot: string }[];
  /**
   * The `imports` rows (indices) read only inside optional members, each with the innermost
   * members (`optionalMembers` indices) that read it. Filling drops a row when every one of them
   * is removed or inside a removed member. Absent when there are none.
   */
  readonly optionalImports?: readonly {
    readonly row: number;
    readonly members: readonly number[];
  }[];
  /** `instanceKey()` calls in document order; absent when there are none. */
  readonly instanceKeys?: readonly TemplateInstanceKeyOccurrenceV1[];
  /**
   * A new-collection preset. `name`: a literal name. `nameSlot`: the `hole<string>` slot whose
   * fill names the collection; with `default`, the name an unfilled slot leaves.
   */
  readonly collection?: TemplateCollectionPresetV1;
  /**
   * @page JSDoc selects a URL page, whose collection slot derives its route, or the root layout
   * route that wraps the others.
   */
  readonly page?: { readonly kind: "collection" | "record" | "layout" };
  /**
   * The template declaration's leading JSDoc text (`/** ... *\/` directly before it in source),
   * without delimiters and line stars, each paragraph on one line. Absent without one, or when the file carries no comments.
   */
  readonly description?: string;
}

/**
 * Closed KST_TEMPLATE_PREPARATION_FAILED reasons:
 * - `template-not-found`: no exported declaration with that name;
 * - `invalid-hole`: an `instanceKey` call with arguments or type arguments, or a shadowed one; non-literal name or spec, a name containing `/`, `[` or `]`, invalid spec member, shadowed or non-call `hole`
 *   reference (including a JSX tag), more than one type argument, no type argument without `of`,
 *   `filter` without `field-path`, `field-path` without `of`, a non-literal kind on a
 *   `CollectionName` hole, `of` on an unsourced `CollectionName` hole, an expression slot `of` a collection
 *   whose function type has no parameters without `from`, `required: false` at a computed
 *   property-key placement, invalid `provides`/`from`, a name reused with a different type, spec or
 *   inferred kind, a name given two
 *   different `doc` texts, an optional child hole between two JSX text runs, a `when` on a
 *   required slot or whose named slot is itself, not a literal-union or boolean literal slot, or
 *   lacks the value, or a collection
 *   declaration name that is neither a string literal nor a required `hole<string>` literal slot;
 * - `unsupported-placement`: a discarded hole or `instanceKey()` value, or a child template anywhere but a JSX child;
 * - `hole-outside-template`: a hole, `optionalMember` or `instanceKey` reference outside the template declaration;
 * - `unknown-dependency`: `of` or `when` names no slot, or `of` a slot of the wrong kind (see `dependsOn`);
 * - `dependency-cycle`: `of` edges form a cycle;
 * - `unsupported-type`: a type that reads a value declared inside the template (`typeof local`
 *   or a computed member name `[local]`; slot and scope facts keep that name as printed text, while
 *   filling renames the value), or an expression slot `of` a collection or any named-source slot
 *   in a `project` template (see `TemplateOrigin`);
 * - `module-reference`: the declaration, a slot type or a scope fact reads a sibling declaration
 *   or type of its module, which a fill or type-check prelude would not carry.
 *
 * `slot` is present only when the refusal concerns one hole name in the template.
 */
export type TemplatePreparationReason =
  | "template-not-found"
  | "invalid-hole"
  | "unsupported-placement"
  | "hole-outside-template"
  | "unknown-dependency"
  | "dependency-cycle"
  | "unsupported-type"
  | "module-reference";

export type TemplatePreparation =
  | { readonly ok: true; readonly table: TemplateSlotTable }
  | {
      readonly ok: false;
      /** KST_TEMPLATE_NOT_FOUND for `template-not-found`, else KST_TEMPLATE_PREPARATION_FAILED. */
      readonly code: "KST_TEMPLATE_PREPARATION_FAILED" | "KST_TEMPLATE_NOT_FOUND";
      readonly template: string;
      readonly reason: TemplatePreparationReason;
      readonly slot?: string;
    };

/**
 * Where the template comes from. A `library` template ships with Karst (`karst/templates`); a
 * `project` template is project source. Only a library template may declare an expression slot
 * `of` a collection, whose first parameter becomes the chosen collection's row type: nothing yet
 * verifies that a project template passes rows of the chosen collection to it. Named schema
 * sources are also restricted to library templates.
 */
export type TemplateOrigin = "library" | "project";

export interface TemplatePreparationOptions {
  /** Default `"project"`. */
  readonly templateOrigin?: TemplateOrigin;
  /**
   * The project module path set the template module's import targets spell against.
   * Without it only the template module itself is known, so a `.ts`/`.tsx` twin spells without
   * its extension.
   */
  readonly knownPaths?: ProjectPathLookup;
}

class PreparationRefusal extends Error {
  constructor(
    readonly reason: TemplatePreparationReason,
    readonly slot?: string,
  ) {
    super(reason);
  }
}

const refuse = (reason: TemplatePreparationReason, slot?: string): never => {
  throw new PreparationRefusal(reason, slot);
};

const KARST_DB = "karst/db";

/** Statement and expression kinds under which TypeScript may narrow a binding. */
const NARROWING_KINDS: ReadonlySet<NormKind> = new Set<NormKind>([
  "If",
  "Cond",
  "Logical",
  "While",
  "For",
  "ForOf",
  "SwitchStmt",
  "OptionalChain",
]);
/** Solid control-flow elements whose children may see a narrowed binding. */
const NARROWING_TAGS: ReadonlySet<string> = new Set(["Show", "Match", "Switch"]);
const EXIT_KINDS: ReadonlySet<NormKind> = new Set<NormKind>([
  "Return",
  "Throw",
  "Break",
  "Continue",
]);
/** Callable kinds; an inline server function (`InlineServerFunction`) is one too. */
// Split kind: InlineServerFunction is matched by its guard where this set is read, not by the set.
const FUNCTION_KINDS: ReadonlySet<NormKind> = new Set<NormKind>([
  "Arrow",
  "FunctionExpr",
  "FuncDecl",
  "ComponentDecl",
  "InlineServerCallableDecl",
]);

interface FillEntry {
  readonly name: string;
  readonly type: TypeFact;
  /** Names the binding's annotation uses (type parameters in scope excluded). */
  readonly references: readonly string[];
  /** The annotation is the canonical row-accessor type (`isTemplateRowAccessorType`). */
  readonly rowAccessor: boolean;
  /** TypeScript may narrow this binding wherever it is read (initializer or assignment). */
  readonly narrowed: boolean;
}

interface Scope {
  /** Every lexical binder set below the module root, for shadowing. */
  readonly lexical: readonly ReadonlySet<string>[];
  /** Type parameter names in scope. */
  readonly typeParams: ReadonlySet<string>;
  /** Bindings a fill may reference here, outermost first, each name at most once. */
  readonly fill: readonly FillEntry[];
  /** Under a narrowing construct, or after an early exit in an enclosing block. */
  readonly narrowing: boolean;
}

interface SlotDraft {
  readonly id: string;
  /** The hole's type argument (`TypeAnn`); equal holes have equal content ids. */
  readonly type: NormNode | undefined;
  readonly specKey: string;
  readonly spec: HoleSpec;
  readonly kind: TemplateSlotKind;
  readonly parsed: TemplateTypeFacts | undefined;
  readonly rowKeys: TemplateRowKeysShapeV1 | undefined;
  readonly references: readonly string[];
  readonly source: "schema-collections" | "schema-rows" | undefined;
  readonly occurrences: TemplateSlotOccurrence[];
  readonly scopes: (readonly FillEntry[])[];
  /** The one `doc` text any occurrence states. */
  doc: string | undefined;
  /** Whether any occurrence states `pointer: true`. */
  pointer: boolean;
}

/** A type-edge child of the template (`isTypeEdgeChild`) and the type parameters in scope there. */
interface TypeEdge {
  readonly parent: NormNode;
  readonly index: number;
  readonly path: Path;
  readonly typeParams: ReadonlySet<string>;
}

/**
 * Tables this module returned. Module-private: only a registered table may reach the covered fast
 * path (`fillTemplate` issues trusted operands only for registered tables), so a caller cannot
 * have arbitrary NF trusted by wrapping it in a table-shaped object.
 */
const PREPARED = new WeakSet<TemplateSlotTable>();

/** Freeze every object and array reachable from `value`, including below already-frozen objects. */
function deepFreeze<T>(value: T, seen: Set<object> = new Set()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  Object.freeze(value);
  for (const item of Object.values(value as object)) deepFreeze(item, seen);
  return value;
}

/**
 * Host-only: admit a build-prepared library table to the prepared-table registry, deep-frozen, so
 * fills of it can be covered. Only for tables generated by `gen-template-tables` from Karst's own
 * library template sources, after the loader's basis check has accepted them for the installed
 * basis. Authored code cannot import `@karst/nf-transform`; no other caller may pass a table here, since an
 * admitted table's NF is copied into operands the NF executor trusts without verification.
 */
export function admitBuildPreparedTemplateTableV1(table: TemplateSlotTable): TemplateSlotTable {
  const frozen = deepFreeze(table);
  PREPARED.add(frozen);
  return frozen;
}

/** @internal Whether `table` was returned by `prepareTemplate` or admitted as build-prepared. Not exported from the package. */
export function isPreparedTemplateTableV1(table: TemplateSlotTable): boolean {
  return typeof table === "object" && table !== null && PREPARED.has(table);
}

/**
 * Prepare the exported declaration `templateExport` (`"default"` for the default export) of `file`.
 * The table is deep-frozen.
 *
 * `file` must be normalizer output: the retained admission NF of a project revision, or the
 * library loader's normalization of installed template source. Filling copies `table.nf` into
 * operands it may issue as trusted, so hand-built NF must never reach this function.
 */
export function prepareTemplate(
  file: NormFile,
  templateExport: string,
  options: TemplatePreparationOptions = {},
): TemplatePreparation {
  try {
    const table = deepFreeze(
      prepare(
        file,
        templateExport,
        options.templateOrigin ?? "project",
        options.knownPaths ?? new Set([file.path]),
      ),
    );
    PREPARED.add(table);
    return { ok: true, table };
  } catch (error) {
    if (!(error instanceof PreparationRefusal)) throw error;
    return {
      ok: false,
      code:
        error.reason === "template-not-found"
          ? "KST_TEMPLATE_NOT_FOUND"
          : "KST_TEMPLATE_PREPARATION_FAILED",
      template: templateExport,
      reason: error.reason,
      ...(error.slot === undefined ? {} : { slot: error.slot }),
    };
  }
}

function prepare(
  file: NormFile,
  templateExport: string,
  origin: TemplateOrigin,
  knownPaths: ProjectPathLookup,
): TemplateSlotTable {
  const spell: ImportSpecifierSpelling = (target) =>
    importTargetSpecifier(target, file.path, knownPaths);
  const module = file.nf;
  const statements = Module.is(module) ? Module.statements(module) : [];
  const declaration =
    statements.find((child) =>
      templateExport === "default"
        ? child.defaultExport === true
        : child.exported === true && declarationLocalNames(child)[0] === templateExport,
    ) ?? refuse("template-not-found");

  const facts = holeImportFacts(file.imports);
  refuseHolesOutside(module, declaration, facts);

  const importRows = moduleImportRows(module);
  const localTypeNames = new Set(
    statements.flatMap((child) =>
      TypeAliasDecl.is(child)
        ? [TypeAliasDecl.name(child)]
        : InterfaceDecl.is(child)
          ? [InterfaceDecl.name(child)]
          : [],
    ),
  );
  // Any module-level type or import named `Date` shadows the built-in.
  const moduleShadowsDate =
    localTypeNames.has("Date") || importRows.some((binding) => binding.local === "Date");
  const iconLocals = templateIconLocalsV1(importRows);
  const collectionLocals = new Set(
    importRows
      .filter(
        (binding) =>
          binding.mode === "type" &&
          isKarstDb(binding.target) &&
          binding.imported === "CollectionName",
      )
      .map((binding) => binding.local),
  );
  // Module declarations only, without project-import locals.
  const moduleBindings = collectScopeBindings(module);
  for (const local of moduleImportLocalsOf(module) ?? []) moduleBindings.delete(local);
  const assigned = assignedNames(declaration);

  const factsByType = new Map<string, TemplateTypeFacts>();
  const dateShadowedBy = (typeParams: ReadonlySet<string>): boolean =>
    moduleShadowsDate || typeParams.has("Date");
  /** Facts of a type node (a `TypeAnn`'s type) where the type parameters `typeParams` are in scope. */
  const typeFactsAt = (type: NormNode, typeParams: ReadonlySet<string>): TemplateTypeFacts => {
    const dateShadowed = dateShadowedBy(typeParams);
    const key = `${dateShadowed ? 1 : 0}\0${type.id}`;
    let found = factsByType.get(key);
    if (found === undefined) {
      found = templateTypeFacts(type, dateShadowed, spell);
      factsByType.set(key, found);
    }
    return found;
  };
  const freeReferences = (
    parsed: TemplateTypeFacts,
    typeParams: ReadonlySet<string>,
  ): readonly string[] => parsed.references.filter((name) => !typeParams.has(name));

  const drafts = new Map<string, SlotDraft>();
  const typeEdges: TypeEdge[] = [];
  const optionalMembers: { readonly path: readonly number[]; readonly slot: string }[] = [];
  // Each optional member's value and its path, in `optionalMembers` order.
  const memberValues: { readonly path: Path; readonly node: NormNode }[] = [];
  const instanceKeys: TemplateInstanceKeyOccurrenceV1[] = [];

  // A scope walker: holes, fill scopes and narrowing come from runtime children; each type-edge
  // child is recorded with the type parameters in scope, for the type walker (imports and the
  // `typeof` check below).
  const visit = (
    node: NormNode,
    path: readonly number[],
    parent: NormNode | undefined,
    scope: Scope,
  ): void => {
    const bound = (name: string): boolean =>
      moduleBindings.has(name) || scope.lexical.some((set) => set.has(name));
    // Split kind: CollectionDecl fails `Call.is` (it has no callee to be a hole or optional-member
    // local); it is walked as an ordinary node below.
    if (Call.is(node)) {
      const callee = Call.callee(node);
      if (Ident.is(callee) && facts?.instanceKeyLocals.has(Ident.name(callee)) === true) {
        if (bound(Ident.name(callee)) || Call.typeArgCount(node) !== 0 || Call.argCount(node) !== 0)
          refuse("invalid-hole");
        if (placementOf(parent, path.at(-1)!) === undefined) refuse("unsupported-placement");
        instanceKeys.push({ path, placeholderId: node.id });
        return;
      }
      if (Ident.is(callee) && facts?.optionalMemberLocals.has(Ident.name(callee)) === true) {
        // An object member's value (`{ key: optionalMember(...) }`), one array element
        // (`[optionalMember(...)]`, also as a `.concat` argument) or a JSX attribute's whole
        // value (`<X attr={optionalMember(...)} />`).
        // Split kind: MethodProp cannot reach here (its value is a FunctionExpr, never this call).
        const member =
          parent !== undefined &&
          Prop.is(parent) &&
          path.at(-1) === Prop.slots.value &&
          nodeAtPath(declaration, path.slice(0, -2))?.kind === "ObjectLit";
        const element = parent !== undefined && ArrayLit.is(parent);
        const attribute = parent !== undefined && Attr.is(parent);
        if (
          bound(Ident.name(callee)) ||
          Call.typeArgCount(node) !== 0 ||
          Call.argCount(node) !== 2 ||
          (!member && !element && !attribute)
        )
          refuse("invalid-hole");
        const condition = Call.arg(node, 0);
        const recognized = holeCallName(condition, facts, bound);
        const hole = recognized.kind === "hole" ? recognized : refuse("invalid-hole");
        const conditionCall = Call.is(condition) ? condition : refuse("invalid-hole");
        if (
          Call.typeArgCount(conditionCall) !== 1 ||
          !TypeKeyword.is(TypeAnn.type(Call.typeArg(conditionCall, 0))) ||
          TypeKeyword.keyword(TypeAnn.type(Call.typeArg(conditionCall, 0)) as never) !==
            "boolean" ||
          (hole.spec.kind !== undefined && hole.spec.kind !== "literal") ||
          // A condition the host derives from another slot names both; neither, one the caller fills.
          (hole.spec.of === undefined) !== (hole.spec.from === undefined) ||
          // An attribute's bare `"use server"` function is a server attribute only when unwrapped.
          (attribute && InlineServerFunction.is(Call.arg(node, 1)))
        )
          refuse("invalid-hole");
        optionalMembers.push({ path, slot: hole.name });
        memberValues.push({ path: [...path, Call.argSlot(node, 1)], node: Call.arg(node, 1) });
        recordHole(conditionCall, hole, [...path, Call.argSlot(node, 0)], node, scope);
        visit(Call.arg(node, 1), [...path, Call.argSlot(node, 1)], node, scope);
        return;
      }
      const hole = holeCallName(node, facts, bound);
      if (hole.kind === "hole") {
        recordHole(node, hole, path, parent, scope);
        return;
      }
      if (hole.kind === "refused") refuse("invalid-hole", "name" in hole ? hole.name : undefined);
    }
    const marker = markerReference(node, facts);
    if (marker !== undefined && !bound(marker)) refuse("invalid-hole");
    // A preset's asserted name exists only to type the authoring module before that new name is
    // in the project's registry. Filling always replaces it with its allocated plain literal.
    // Split kind: NonNull cannot reach here (the preset name is asserted with `as`; `expr!` carries no type text).
    const presetNameAssertion =
      AsExpr.is(node) &&
      parent === collectionDeclarationCall(declaration) &&
      path.at(-1) === CollectionDecl.slots.name;

    const declaredTypeParams = typeParamsOf(node);
    const typeParams =
      declaredTypeParams === undefined
        ? scope.typeParams
        : new Set([
            ...scope.typeParams,
            ...TypeParams.params(declaredTypeParams).map((param) => TypeParam.name(param)),
          ]);
    const narrowingHere =
      scope.narrowing ||
      NARROWING_KINDS.has(node.kind) ||
      (Element.is(node) && NARROWING_TAGS.has(Element.tag(node)));
    const statementList = node.kind === "Block" || node.kind === "Module";
    let exited = false;
    for (let index = 0; index < childCount(node); index += 1) {
      const child = childAt(node, index);
      if (isTypeEdgeChild(node, index)) {
        if (!presetNameAssertion)
          typeEdges.push({
            parent: node,
            index,
            path: [...path, index],
            // `const Name: T = <T,>(…) => …`: the declarator's type sees only the outer ones.
            typeParams:
              ComponentDecl.is(node) && index === ComponentDecl.slots.declaratorType
                ? scope.typeParams
                : typeParams,
          });
        continue;
      }
      const opened = lexicalBindingOccurrencesForChild(node, index);
      const base =
        InlineServerFunction.is(node) || InlineServerCallableDecl.is(node) ? [] : scope.fill;
      let fill =
        opened.length === 0 && base === scope.fill
          ? base
          : openFill(node, index, opened, base, typeParams);
      if (node.kind === "ParamList" && parent !== undefined) {
        // A default sees only the parameters before it.
        const paramsSlot = path.at(-1)!;
        const later = new Set(
          lexicalBindingOccurrencesForChild(parent, paramsSlot)
            .filter(
              (binding) =>
                binding.occurrencePath[0] === paramsSlot &&
                (binding.occurrencePath[1] ?? 0) >= index,
            )
            .map((binding) => binding.name),
        );
        fill = fill.filter((entry) => !later.has(entry.name));
      }
      visit(child, [...path, index], node, {
        lexical:
          opened.length === 0
            ? scope.lexical
            : [...scope.lexical, new Set(opened.map((binding) => binding.name))],
        typeParams,
        fill,
        narrowing: narrowingHere || exited,
      });
      if (statementList && containsExit(child)) exited = true;
    }
  };

  const openFill = (
    node: NormNode,
    childIndex: number,
    opened: readonly LexicalBindingOccurrence[],
    base: readonly FillEntry[],
    typeParams: ReadonlySet<string>,
  ): readonly FillEntry[] => {
    const shadowed = new Set(opened.map((binding) => binding.name));
    const fill = base.filter((entry) => !shadowed.has(entry.name));
    for (const binding of opened) {
      // The template's own name is not a binding a fill may reference.
      if (node === declaration && binding.occurrencePath.length === 0) continue;
      const entry = bindingEntry(node, childIndex, binding, typeParams);
      if (entry !== undefined) fill.push(entry);
    }
    return fill;
  };

  const entryOf = (
    name: string,
    annotation: NormNode | undefined,
    typeParams: ReadonlySet<string>,
    shape: (fact: TypeFact) => TypeFact,
    initialized: boolean,
  ): FillEntry => {
    if (annotation === undefined) return unspelled(name);
    const written: NormNode = TypeAnn.is(annotation) ? TypeAnn.type(annotation) : annotation;
    const parsed = typeFactsAt(written, typeParams);
    const type = shape(parsed.fact);
    return {
      name,
      type,
      references: freeReferences(parsed, typeParams),
      rowAccessor: shape === same && isTemplateRowAccessorType(written),
      narrowed: typeFactNarrows(type) && (initialized || assigned.has(name)),
    };
  };
  const same = (fact: TypeFact): TypeFact => fact;
  const unspelled = (name: string): FillEntry => ({
    name,
    type: UNSPELLED_TYPE,
    references: [],
    rowAccessor: false,
    narrowed: false,
  });

  const bindingEntry = (
    node: NormNode,
    childIndex: number,
    binding: LexicalBindingOccurrence,
    typeParams: ReadonlySet<string>,
  ): FillEntry | undefined => {
    const [first, second] = binding.occurrencePath;
    switch (binding.bindingKind) {
      case "parameter": {
        if (ComponentDecl.is(node)) {
          const params = ComponentDecl.params(node);
          if (params === undefined) return unspelled(binding.name);
          if (ComponentPropsParam.is(params)) {
            return entryOf(binding.name, ComponentPropsParam.type(params), typeParams, same, false);
          }
          if (!ComponentParams.is(params)) return unspelled(binding.name);
          let key = binding.name;
          for (let index = 0; index < ComponentParams.bindingCount(params); index += 1) {
            if (ComponentParams.bindingLocal(params, index) === binding.name)
              key = ComponentParams.bindingProp(params, index);
          }
          return entryOf(
            binding.name,
            ComponentParams.type(params),
            typeParams,
            (whole) => memberFact(whole, key, spell),
            false,
          );
        }
        const params = InlineServerFunction.is(node)
          ? InlineServerFunction.params(node)
          : FunctionLike.is(node)
            ? FunctionLike.params(node)
            : undefined;
        const param =
          params !== undefined && first === FunctionLike.slots.params && second !== undefined
            ? ParamList.param(params, second)
            : undefined;
        // A pattern or rest parameter (`PatternParam`) binds below its pattern: no written type here.
        const named =
          param !== undefined && binding.occurrencePath.length === 2 && Param.is(param)
            ? param
            : undefined;
        const annotation = named === undefined ? undefined : Param.type(named);
        return entryOf(
          binding.name,
          annotation,
          typeParams,
          named !== undefined && Param.optional(named) ? optionalFact : same,
          false,
        );
      }
      case "const":
      case "let":
      case "var": {
        if (node.kind !== "Block" && node.kind !== "Module") return unspelled(binding.name);
        // Declared at or after the statement holding the slot: still in its TDZ there.
        if (first === undefined || first >= childIndex) return undefined;
        // Statements start at child 0: the occurrence's first step is the statement index.
        const statement = statementsOf(node)[first]!;
        if (binding.occurrencePath.length !== 2 || !VarDecl.is(statement))
          return unspelled(binding.name);
        const annotation = VarDecl.type(statement);
        const init = VarDecl.init(statement);
        const typeArgument = init === undefined ? undefined : holeTypeArgument(init, facts);
        const initialized =
          init !== undefined && typeArgument === undefined && !isHoleCall(init, facts);
        if (annotation !== undefined) {
          return entryOf(binding.name, annotation, typeParams, same, initialized);
        }
        return entryOf(binding.name, typeArgument, typeParams, same, initialized);
      }
      case "function":
      case "class":
      case "enum":
      case "enum-member":
      case "loop":
      case "catch":
        return unspelled(binding.name);
    }
  };

  const recordHole = (
    call: SplitNodeOf<"Call">,
    hole: Extract<HoleCallName, { readonly kind: "hole" }>,
    path: readonly number[],
    parent: NormNode | undefined,
    scope: Scope,
  ): void => {
    if (/[/[\]]/u.test(hole.name)) refuse("invalid-hole", hole.name);
    if (Call.typeArgCount(call) > 1) refuse("invalid-hole", hole.name);
    const typeArgument = Call.typeArgCount(call) === 0 ? undefined : Call.typeArg(call, 0);
    const type: NormNode | undefined =
      typeArgument === undefined ? undefined : TypeAnn.type(typeArgument);
    if (type === undefined && hole.spec.of === undefined) refuse("invalid-hole", hole.name);
    const placement =
      placementOf(parent, path.at(-1)!) ?? refuse("unsupported-placement", hole.name);
    const source =
      type !== undefined && [...collectionLocals].some((local) => isPlainTypeReference(type, local))
        ? "schema-collections"
        : undefined;
    const parsed = type === undefined ? undefined : typeFactsAt(type, scope.typeParams);
    const { spec } = hole;
    const kind: TemplateSlotKind =
      spec.kind ??
      (source !== undefined
        ? "literal"
        : placement === "child" &&
            type !== undefined &&
            ArrayType.is(type) &&
            isPlainTypeReference(ArrayType.element(type), "JSX", "Element")
          ? "child-list"
          : placement === "child" && isPlainTypeReference(type, "JSX", "Element")
            ? "child-template"
            : parsed?.arrow !== undefined
              ? "expression"
              : "literal");
    if (source !== undefined && kind !== "literal") refuse("invalid-hole", hole.name);
    if (spec.filter !== undefined && kind !== "field-path") refuse("invalid-hole", hole.name);
    if (kind === "field-path" && spec.of === undefined) refuse("invalid-hole", hole.name);
    if ((kind === "child-template" || kind === "child-list") && placement !== "child")
      refuse("unsupported-placement", hole.name);
    if (spec.provides !== undefined && kind !== "child-template" && kind !== "child-list")
      refuse("invalid-hole", hole.name);
    if (spec.rows !== undefined && spec.provides === undefined) refuse("invalid-hole", hole.name);
    if (spec.templates !== undefined) {
      if (origin !== "library") refuse("unsupported-type", hole.name);
      if (kind !== "child-template" && kind !== "child-list") refuse("invalid-hole", hole.name);
    }
    if (spec.from !== undefined) {
      if (origin !== "library") refuse("unsupported-type", hole.name);
      // Menu links and route params come from the route table and a new collection's fields from
      // the request, not from a collection.
      if (
        (spec.of === undefined) !==
          (spec.from === "route-links" ||
            spec.from === "route-params" ||
            spec.from === "param-routes" ||
            spec.from === "collection-fields" ||
            spec.from === "chart-data") ||
        !["literal", "field-path", "expression"].includes(kind)
      )
        refuse("invalid-hole", hole.name);
    }
    if ((spec.required === false || spec.from !== undefined) && placement === "property-key")
      refuse("invalid-hole", hole.name);
    // Omitting a child between two text runs would leave adjacent JsxText nodes, which normal form
    // never has; the fill does not merge them.
    if (
      (spec.required === false || spec.from !== undefined) &&
      placement === "child" &&
      parent !== undefined
    ) {
      const siblings = Element.is(parent)
        ? Element.content(parent)
        : Fragment.is(parent)
          ? Fragment.content(parent)
          : [];
      const index = path.at(-1)! - (Element.is(parent) ? Element.contentChildSlot(parent, 0) : 0);
      if (siblings[index - 1]?.kind === "JsxText" && siblings[index + 1]?.kind === "JsxText") {
        refuse("invalid-hole", hole.name);
      }
    }
    const occurrence: TemplateSlotOccurrence = { path, placeholderId: call.id, placement };
    const specKey = JSON.stringify([
      spec.kind ?? null,
      spec.of ?? null,
      spec.filter ?? null,
      sourceKeepsRequired(spec.from) ? (spec.required ?? true) : false,
      spec.provides ?? null,
      spec.from ?? null,
      spec.rows ?? null,
      spec.templates ?? null,
      spec.when ?? null,
    ]);
    const visible = scope.fill.filter(
      (entry) => !entry.narrowed && !(scope.narrowing && typeFactNarrows(entry.type)),
    );
    const existing = drafts.get(hole.name);
    if (existing === undefined) {
      drafts.set(hole.name, {
        id: hole.name,
        type: typeArgument,
        specKey,
        spec,
        kind,
        parsed,
        rowKeys:
          type !== undefined &&
          (spec.from === "row-keys" ||
            spec.from === "route-links" ||
            spec.from === "filter-fields" ||
            spec.from === "field-tones")
            ? templateRowKeysShapeOf(type, dateShadowedBy(scope.typeParams), spell)
            : undefined,
        references: parsed === undefined ? [] : freeReferences(parsed, scope.typeParams),
        source:
          source ??
          (kind === "scope-binding" && type !== undefined && isTemplateRowAccessorType(type)
            ? "schema-rows"
            : undefined),
        occurrences: [occurrence],
        scopes: [visible],
        doc: spec.doc,
        pointer: spec.pointer === true,
      });
      return;
    }
    if (
      existing.type?.id !== typeArgument?.id ||
      existing.specKey !== specKey ||
      existing.kind !== kind
    ) {
      refuse("invalid-hole", hole.name);
    }
    if (spec.doc !== undefined) {
      if (existing.doc !== undefined && existing.doc !== spec.doc)
        refuse("invalid-hole", hole.name);
      existing.doc = spec.doc;
    }
    if (spec.pointer === true) existing.pointer = true;
    existing.occurrences.push(occurrence);
    existing.scopes.push(visible);
  };

  visit(declaration, [], undefined, {
    lexical: [],
    typeParams: new Set(),
    fill: [],
    narrowing: false,
  });

  // Slot and scope facts keep a type's names as printed text, and filling renames template-local
  // values, so a type that reads one (`typeof local`, `[local]`) would name the old binding there.
  const locals = namesBoundAnywhere({ kind: "Module", atoms: [], children: [declaration] });
  for (const { parent, index } of typeEdges) {
    forEachTypeName(parent, index, (use) => {
      if (use.namespace === "value" && use.boundBy === undefined && locals.has(use.name))
        refuse("unsupported-type");
    });
  }

  const rows = [...drafts.values()].map((draft) => ({ draft, slot: slotOf(draft) }));
  const slots = rows.map((row) => row.slot);
  for (const { draft, slot } of rows) {
    if (
      slot.rows !== undefined &&
      (!commonScope(draft.scopes).some(
        (binding) => binding.name === slot.rows && binding.rowAccessor,
      ) ||
        !slots.some(
          (provided) => provided.id === slot.provides && provided.source === "schema-collections",
        ))
    )
      refuse("invalid-hole", slot.id);
    if (
      slot.from === "row-keys" &&
      (slot.kind !== "literal" ||
        slot.rowKeys === undefined ||
        templateRowKeyMemberV1(slot.rowKeys, "key")?.kind !== "string")
    )
      refuse("invalid-hole", slot.id);
    if (
      slot.filter === "relationship-to" &&
      slots.find((upstream) => upstream.id === slot.dependsOn[0])?.from !== "related-collections"
    )
      refuse("invalid-hole", slot.id);
    // Steps partition the inputs of a sibling create-fields table over the same collection.
    if (
      slot.from === "form-steps" &&
      (slot.kind !== "literal" ||
        !slots.some(
          (fields) => fields.from === "create-fields" && fields.dependsOn[0] === slot.dependsOn[0],
        ))
    )
      refuse("invalid-hole", slot.id);
    // Comparison operators are a literal chosen per compared field or bound accessor.
    if (
      slot.from === "comparison-operators" &&
      (slot.kind !== "literal" ||
        !comparedSubject(slots.find((upstream) => upstream.id === slot.dependsOn[0])))
    )
      refuse("invalid-hole", slot.id);
    // Links are { label, href } records with an optional icon (`LucideIcon`).
    if (slot.from === "route-links") {
      const shape = slot.kind === "literal" ? slot.rowKeys : undefined;
      const icon = shape === undefined ? undefined : templateRowKeyMemberV1(shape, "icon");
      if (
        shape?.kind !== "array" ||
        shape.members.length !== (icon === undefined ? 2 : 3) ||
        templateRowKeyMemberV1(shape, "label")?.kind !== "string" ||
        templateRowKeyMemberV1(shape, "href")?.kind !== "string" ||
        (icon !== undefined &&
          !(icon.kind === "optional" && templateIconFactV1(icon.inner, iconLocals)))
      )
        refuse("invalid-hole", slot.id);
    }
    // Filter fields are { name, label, kind } records; kind is a literal union of input kinds.
    if (slot.from === "filter-fields") {
      const shape = slot.kind === "literal" ? slot.rowKeys : undefined;
      const member = (name: string) =>
        shape === undefined ? undefined : templateRowKeyMemberV1(shape, name);
      if (
        shape?.kind !== "array" ||
        member("name")?.kind !== "string" ||
        member("label")?.kind !== "string" ||
        member("kind")?.kind !== "literal-union"
      )
        refuse("invalid-hole", slot.id);
    }
    // Tones are { key, value, tone } records; the host checks field/value membership and pairs.
    if (slot.from === "field-tones") {
      const shape = slot.kind === "literal" ? slot.rowKeys : undefined;
      const member = (name: string) =>
        shape === undefined ? undefined : templateRowKeyMemberV1(shape, name);
      if (
        shape?.kind !== "array" ||
        member("key")?.kind !== "string" ||
        member("value")?.kind !== "string" ||
        member("tone")?.kind !== "literal-union"
      )
        refuse("invalid-hole", slot.id);
    }
  }
  refuseBadDependencies(slots, origin);
  const resolver = importResolver(importRows, moduleBindings, localTypeNames, declaration);
  const preset = collectionPreset(declaration, facts, slots);
  const imports = importRequirements(declaration, facts, resolver, typeEdges);
  const optional = optionalImports(declaration, memberValues, imports, facts, resolver, typeEdges);
  return {
    template: { module: file.path, export: templateExport, declarationId: declaration.id },
    nf: declaration,
    imports,
    typeContextImports: typeContextImports(rows, resolver),
    slots: orderedSlots(conditionedSlots(slots)),
    stateSites: templateDeclarationStateSitesV1(
      module,
      declaration,
      statements.indexOf(declaration),
    ),
    ...(optionalMembers.length === 0 ? {} : { optionalMembers }),
    ...(optional.length === 0 ? {} : { optionalImports: optional }),
    ...(instanceKeys.length === 0 ? {} : { instanceKeys }),
    ...(preset === undefined ? {} : { collection: preset }),
    ...descriptionOf(file, statements.indexOf(declaration)),
  };
}

export function templateDeclarationStateSitesV1(
  module: NormNode,
  declaration: NormNode,
  statement: number,
): TemplatePreparedStateSiteV1[] {
  const bindings = moduleBindingsV1(module);
  const cache = resolutionCacheV1();
  cache.bindings.set(module, bindings);
  // Inventory this module's package bindings; project imports have no resolved module here.
  const project = { moduleAt: (path: string) => (path === "" ? module : undefined) };
  const sites: TemplatePreparedStateSiteV1[] = [];
  const visit = (current: NormNode, path: readonly number[]): void => {
    if (Call.is(current)) {
      const { value } = resolveValueV1(project, "", [statement, ...path, Call.slots.callee], {
        cache,
      });
      if (
        value.kind === "package-export" &&
        ((value.export === "createSignal" && value.package === "solid-js") ||
          (value.export === "createStore" && value.package === "solid-js/store"))
      ) {
        sites.push({ path, kind: value.export });
      }
    } else if (Element.is(current)) {
      const scope = scopeChainAtV1(module, [statement, ...path], bindings, cache.scopes);
      const tag = Element.tag(current);
      const head = tag.split(".")[0]!;
      // Intrinsics have no value binding. Platform controls are normalized independently.
      if (!isNativeIntrinsicTagName(tag) && scope.lookup(head) !== undefined)
        sites.push({ path, kind: "component" });
    }
    forEachRuntimeChild(current, (child, index) => visit(child, [...path, index]));
  };
  visit(declaration, []);
  return sites;
}

/**
 * Named sources whose slot keeps `spec.required` (default true); other sources are optional. The
 * host has no default for a comparison operator, so its slot stays required; `collection-title`
 * has one only when the collection declares a title. A required `row-keys` or `filter-fields` list
 * left out is completed by the fill; an optional one left out stays out.
 */
function sourceKeepsRequired(from: string | undefined): boolean {
  return (
    from === undefined ||
    from === "row-keys" ||
    from === "filter-fields" ||
    from === "collection-fields" ||
    from === "comparison-operators" ||
    from === "route-params" ||
    from === "param-routes" ||
    from === "chart-data" ||
    from === "collection-title"
  );
}

/**
 * A collection declaration's name: a string literal, a required `hole<string>` literal slot, or
 * an optional one with a literal default (`hole<string>("name", { required: false }) ?? "task"`),
 * each optionally `as`-asserted. Any other name refuses `invalid-hole`.
 */
function collectionPreset(
  declaration: NormNode,
  facts: HoleImportFacts | undefined,
  slots: readonly TemplateSlot[],
): TemplateCollectionPresetV1 | undefined {
  const collection = collectionDeclarationCall(declaration);
  if (collection === undefined) return undefined;
  const argument = CollectionDecl.is(collection) ? CollectionDecl.name(collection) : undefined;
  const name = argument === undefined ? undefined : unwrapAsExpr(argument);
  if (name !== undefined && StrLit.is(name)) return { name: StrLit.value(name) };
  const fallback =
    name !== undefined && Logical.is(name) && Logical.op(name) === "??"
      ? Logical.right(name)
      : undefined;
  const defaulted =
    fallback !== undefined && StrLit.is(fallback) ? StrLit.value(fallback) : undefined;
  const named = defaulted === undefined ? name : Logical.left(name as never);
  // The walk already refused a shadowed or malformed hole call.
  const hole = named === undefined ? undefined : holeCallName(named, facts, () => false);
  const slot = hole?.kind === "hole" ? slots.find((row) => row.id === hole.name) : undefined;
  if (
    slot === undefined ||
    slot.kind !== "literal" ||
    slot.type.kind !== "string" ||
    slot.required !== (defaulted === undefined) ||
    slot.from !== undefined ||
    slot.dependsOn.length > 0
  )
    refuse("invalid-hole", slot?.id);
  return defaulted === undefined
    ? { nameSlot: slot!.id }
    : { nameSlot: slot!.id, default: defaulted };
}

/**
 * The JSDoc directly before top-level child `index` of the module: the last leading `/** ... *\/`
 * block comment the normalizer attached to it, without delimiters and line stars, each paragraph
 * on one line. Comment rows are outside NF identity, so the text is read from `sourceComments`.
 */
function descriptionOf(
  file: NormFile,
  index: number,
): { readonly description?: string; readonly page?: TemplateSlotTable["page"] } {
  const owner = `root.${index}`;
  const row = (file.sourceComments?.rows ?? [])
    .filter(
      (comment) =>
        comment.style === "block" &&
        comment.placement === "leading" &&
        comment.ownerOccurrencePath === owner &&
        comment.text.startsWith("/**"),
    )
    .at(-1);
  if (row === undefined) return {};
  // Lines of one paragraph join with a space; a blank line separates paragraphs.
  const text = row.text
    .slice(3, -2)
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\s*\* ?/u, "").trim())
    .join("\n")
    .trim()
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.replaceAll("\n", " "))
    .join("\n\n");
  const marker = /(?:^|\s)@page (collection|record|layout)(?=\s|$)/u.exec(text);
  const description = text
    .replace(/(?:^|\s)@page (?:collection|record|layout)(?=\s|$)/u, "")
    .trim();
  return {
    ...(description === "" ? {} : { description }),
    ...(marker === null ? {} : { page: { kind: marker[1] as "collection" | "record" | "layout" } }),
  };
}

function slotOf(draft: SlotDraft): TemplateSlot {
  const base = {
    id: draft.id,
    occurrences: draft.occurrences,
    scope: commonScope(draft.scopes).map(({ name, type }) => ({ name, type })),
    required: sourceKeepsRequired(draft.spec.from) ? (draft.spec.required ?? true) : false,
    dependsOn: draft.spec.of === undefined ? [] : [draft.spec.of],
    ...(draft.source === undefined ? {} : { source: draft.source }),
    ...(draft.spec.provides === undefined ? {} : { provides: draft.spec.provides }),
    ...(draft.spec.rows === undefined ? {} : { rows: draft.spec.rows }),
    ...(draft.spec.templates === undefined ? {} : { templates: draft.spec.templates }),
    ...(draft.spec.from === undefined ? {} : { from: draft.spec.from }),
    ...(draft.spec.filter === undefined ? {} : { filter: draft.spec.filter }),
    ...(draft.doc === undefined ? {} : { doc: draft.doc }),
    ...(draft.pointer ? { pointer: true as const } : {}),
    ...(draft.spec.when === undefined
      ? {}
      : {
          when: {
            slot: draft.spec.when.slice(0, draft.spec.when.indexOf("=")),
            value: draft.spec.when.slice(draft.spec.when.indexOf("=") + 1),
          },
        }),
    ...(draft.rowKeys === undefined ? {} : { rowKeys: draft.rowKeys }),
  };
  const fact = draft.parsed?.fact ?? UNSPELLED_TYPE;
  if (draft.kind === "expression") {
    return {
      ...base,
      kind: "expression",
      type: draft.parsed?.arrow ?? { params: [], result: fact },
    };
  }
  return { ...base, kind: draft.kind, type: fact };
}

/** Bindings with a written type visible with the same fact at every occurrence, sorted by name. */
function commonScope(scopes: readonly (readonly FillEntry[])[]): readonly FillEntry[] {
  const written = scopes.map((entries) =>
    entries.filter((entry) => !(entry.type.kind === "opaque" && entry.type.text === "")),
  );
  const [first, ...rest] = written;
  const keyed = (entries: readonly FillEntry[]): Map<string, string> =>
    new Map(entries.map((entry) => [entry.name, JSON.stringify(entry.type)]));
  const others = rest.map(keyed);
  return (first ?? [])
    .filter((entry) =>
      others.every((other) => other.get(entry.name) === JSON.stringify(entry.type)),
    )
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

function placementOf(
  parent: NormNode | undefined,
  index: number,
): TemplateSlotPlacement | undefined {
  if (parent !== undefined && ComputedMethodProp.is(parent)) {
    return index === ComputedMethodProp.slots.key ? "property-key" : "expression";
  }
  if (parent !== undefined && ComputedProp.is(parent))
    return index === ComputedProp.slots.key ? "property-key" : "expression";
  // An `Element` child here is content in both layouts: a hole is a Call, never an attribute, a type
  // argument or a ref.
  switch (parent?.kind) {
    case "Attr":
    case "SpreadAttr":
      return "prop";
    case "Element":
    case "Fragment":
      return "child";
    case "ExprStmt":
      return undefined;
    default:
      return "expression";
  }
}

function memberFact(whole: TypeFact, key: string, spell: ImportSpecifierSpelling): TypeFact {
  if (whole.kind === "object") {
    return Object.prototype.hasOwnProperty.call(whole.members, key)
      ? whole.members[key]!
      : UNSPELLED_TYPE;
  }
  if (whole.kind !== "opaque" || whole.type === undefined) return UNSPELLED_TYPE;
  // `Props["key"]`: the member's type, read by indexed access.
  const type = {
    kind: "IndexedAccessType",
    atoms: [],
    children: [whole.type, { kind: "LiteralType", atoms: ["string", key], children: [] }],
  } satisfies NodeLike;
  return { kind: "opaque", text: typeNodeText(type, spell), type };
}

function isHoleCall(node: NormNode, facts: HoleImportFacts | undefined): boolean {
  // Split kind: CollectionDecl fails `Call.is` (it has no callee, so it is never a hole local).
  if (!Call.is(node) || facts === undefined) return false;
  const callee = Call.callee(node);
  return Ident.is(callee) && facts.holeLocals.has(Ident.name(callee));
}

/** The type argument (`TypeAnn`) of a hole call with exactly one. */
function holeTypeArgument(
  node: NormNode,
  facts: HoleImportFacts | undefined,
): NormNode | undefined {
  if (!isHoleCall(node, facts) || !Call.is(node)) return undefined;
  return Call.typeArgCount(node) === 1 ? Call.typeArg(node, 0) : undefined;
}

/** The marker local a non-call node names: an `Ident` or the head of a JSX tag. */
function markerReference(node: NormNode, facts: HoleImportFacts | undefined): string | undefined {
  if (facts === undefined) return undefined;
  const name = Ident.is(node)
    ? Ident.name(node)
    : Element.is(node)
      ? Element.tag(node).split(".", 1)[0]
      : undefined;
  return name !== undefined &&
    (facts.holeLocals.has(name) ||
      facts.optionalMemberLocals.has(name) ||
      facts.instanceKeyLocals.has(name))
    ? name
    : undefined;
}

/** The `TypeParams` a declaration opens, if any. */
function typeParamsOf(node: NormNode): (NormNode & { readonly kind: "TypeParams" }) | undefined {
  if (InlineServerFunction.is(node)) return InlineServerFunction.typeParams(node);
  if (FunctionLike.is(node)) return FunctionLike.typeParams(node);
  if (ComponentDecl.is(node)) return ComponentDecl.typeParams(node);
  if (TypeAliasDecl.is(node)) return TypeAliasDecl.typeParams(node);
  if (InterfaceDecl.is(node)) return InterfaceDecl.typeParams(node);
  return undefined;
}

/** True when the statement can leave its block early, outside nested functions (runtime analysis). */
function containsExit(node: NormNode): boolean {
  if (EXIT_KINDS.has(node.kind)) return true;
  if (FUNCTION_KINDS.has(node.kind) || InlineServerFunction.is(node)) return false;
  return someRuntimeChild(node, containsExit);
}

/**
 * Names assigned or updated anywhere in the declaration (by spelling; shadowing ignored). A
 * runtime-analysis walker.
 */
function assignedNames(declaration: NormNode): ReadonlySet<string> {
  const names = new Set<string>();
  const targets = (node: NormNode): void => {
    if (Ident.is(node)) names.add(Ident.name(node));
    forEachRuntimeChild(node, targets);
  };
  const walk = (node: NormNode): void => {
    if (Assign.is(node)) targets(Assign.target(node));
    else if (Update.is(node)) targets(Update.target(node));
    forEachRuntimeChild(node, walk);
  };
  walk(declaration);
  return names;
}

function refuseHolesOutside(
  module: NormNode,
  declaration: NormNode,
  facts: HoleImportFacts | undefined,
): void {
  if (facts === undefined) return;
  walkLexicalScopes(module, (node, bound, top) => {
    if (top === declaration) return;
    const name = markerReference(node, facts);
    if (name !== undefined && !bound(name)) refuse("hole-outside-template");
  });
}

const isKarstDb = (target: ImportTargetV1): boolean =>
  target.kind === "package" && target.target === KARST_DB;

/**
 * The import rows of `module`'s import nodes: each binding of a non-exported `ImportDecl`, and a
 * namespace import as the `*` import of its local.
 */
function moduleImportRows(module: NormNode): TemplateImportRequirement[] {
  const rows: TemplateImportRequirement[] = [];
  for (const child of Module.is(module) ? Module.statements(module) : []) {
    if (child.exported === true) continue;
    if (NamespaceImportDecl.is(child)) {
      rows.push({
        target: importTargetOf(child)!,
        imported: "*",
        local: NamespaceImportDecl.local(child),
        mode: NamespaceImportDecl.mode(child),
      });
      continue;
    }
    if (!ImportDecl.is(child)) continue;
    const target = importTargetOf(child)!;
    for (let index = 0; index < ImportDecl.bindingCount(child); index += 1) {
      rows.push({
        target,
        imported: ImportDecl.bindingImported(child, index),
        local: ImportDecl.bindingLocal(child, index),
        mode: ImportDecl.bindingMode(child, index),
      });
    }
  }
  return rows;
}

/** Resolve a name read by the template: an import row, a refusal for a module declaration, or nothing. */
type ImportResolver = (name: string, slot?: string) => TemplateImportRequirement | undefined;

function importResolver(
  importRows: readonly TemplateImportRequirement[],
  moduleBindings: ReadonlySet<string>,
  localTypeNames: ReadonlySet<string>,
  declaration: NormNode,
): ImportResolver {
  const ownName = declarationLocalNames(declaration)[0];
  // The collection marker a `CollectionDecl` prints: the value import of `collection` from
  // `karst/db`, else a value namespace import of `karst/db`.
  const collectionImport =
    importRows.find(
      (row) => row.mode === "value" && isKarstDb(row.target) && row.imported === "collection",
    ) ??
    importRows.find((row) => row.mode === "value" && isKarstDb(row.target) && row.imported === "*");
  // A type binding wins over a value binding of the same local.
  const importsByLocal = new Map<string, TemplateImportRequirement>();
  for (const row of importRows) if (row.mode === "value") importsByLocal.set(row.local, row);
  for (const row of importRows) if (row.mode === "type") importsByLocal.set(row.local, row);
  return (name, slot) => {
    if (
      name === "collection" &&
      collectionDeclarationCall(declaration) !== undefined &&
      collectionImport !== undefined
    ) {
      return collectionImport;
    }
    const row = importsByLocal.get(name);
    if (row !== undefined) return row;
    if (localTypeNames.has(name) || (moduleBindings.has(name) && name !== ownName)) {
      refuse("module-reference", slot);
    }
    return undefined;
  };
}

function sortedRequirements(
  rows: Iterable<TemplateImportRequirement>,
): readonly TemplateImportRequirement[] {
  const byKey = new Map<string, TemplateImportRequirement>();
  for (const row of rows)
    byKey.set(
      [row.target.target, row.imported, row.local, row.mode, row.target.kind].join("\0"),
      row,
    );
  return [...byKey.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, row]) => row);
}

function importRequirements(
  declaration: NormNode,
  facts: HoleImportFacts | undefined,
  resolve: ImportResolver,
  typeEdges: readonly TypeEdge[],
): readonly TemplateImportRequirement[] {
  const ownName = declarationLocalNames(declaration)[0];
  const required: TemplateImportRequirement[] = [];
  for (const name of valueReads(declaration)) {
    if (
      facts?.holeLocals.has(name) === true ||
      facts?.optionalMemberLocals.has(name) === true ||
      facts?.instanceKeyLocals.has(name) === true ||
      name === ownName
    )
      continue;
    const row = resolve(name);
    if (row !== undefined) required.push(row);
  }
  // The names the template's types use, through the type walker; type parameters in scope shadow
  // type references.
  for (const { parent, index, typeParams } of typeEdges) {
    forEachTypeName(parent, index, (use) => {
      if (use.boundBy !== undefined || (use.namespace === "type" && typeParams.has(use.name)))
        return;
      const row = resolve(use.name);
      if (row !== undefined) required.push(row);
    });
  }
  // Collection lowering uses a canonical marker rather than the authored import local.
  if (collectionDeclarationCall(declaration) !== undefined) {
    const row = resolve("collection");
    if (row !== undefined) required.push(row);
  }
  return sortedRequirements(required);
}

/**
 * The value names `root` reads that an import can bind: its free references, the JSX heads it
 * evaluates, and the `withLiveRefresh` or `withOptimism` wrapper a Router declaration keeps as an
 * atom rather than an Ident.
 */
function valueReads(root: Plain): Set<string> {
  const valueNames = new Set(collectDeclFreeReferences(root));
  const tags = (node: Plain): void => {
    if (Element.is(node)) {
      const head = Element.tag(node).split(".", 1)[0];
      if (head !== undefined) valueNames.add(head);
    }
    const wrapper = routerWrapperHandleV1(node);
    if (wrapper !== undefined && wrapper !== "") valueNames.add(wrapper);
    forEachRuntimeChild(node, tags);
  };
  tags(root);
  return valueNames;
}

/**
 * `TemplateSlotTable.optionalImports`. A row is read outside every member when
 * `importRequirements` finds it with every member value replaced by `null`. A member reads the
 * names its own value reads, nested member values replaced; a name it cannot bind only widens
 * the members a row waits for.
 */
function optionalImports(
  declaration: NormNode,
  values: readonly { readonly path: Path; readonly node: NormNode }[],
  imports: readonly TemplateImportRequirement[],
  facts: HoleImportFacts | undefined,
  resolve: ImportResolver,
  typeEdges: readonly TypeEdge[],
): { readonly row: number; readonly members: readonly number[] }[] {
  if (values.length === 0) return [];
  // The member whose value most closely encloses `path`; -1 outside every member.
  const innermost = (path: Path): number =>
    values.reduce(
      (found, value, at) =>
        isPrefix(value.path, path) && (found < 0 || value.path.length > values[found]!.path.length)
          ? at
          : found,
      -1,
    );
  // `root`, the node at `from`, with every member value below it replaced; deepest first.
  const blanked = (root: Plain, from: Path): Plain =>
    values
      .map((value) => value.path)
      .filter((path) => path.length > from.length && isPrefix(from, path))
      .sort((left, right) => right.length - left.length)
      .reduce(
        (node, path) => replaceAt(node, path.slice(from.length), literalNode(null) as Plain),
        root,
      );
  // `resolve` answers one name with one row object.
  const outsideEdges = typeEdges.filter((edge) => innermost(edge.path) < 0);
  const outside = new Set(
    importRequirements(blanked(declaration, []) as NormNode, facts, resolve, outsideEdges),
  );
  const reads = values.map((value, at) => {
    const names = valueReads(blanked(value.node, value.path));
    for (const edge of typeEdges)
      if (innermost(edge.path) === at)
        forEachTypeName(edge.parent, edge.index, (use) => names.add(use.name));
    return names;
  });
  return imports.flatMap((row, at) => {
    if (outside.has(row)) return [];
    const members = reads.flatMap((names, member) => (names.has(row.local) ? [member] : []));
    return members.length === 0 ? [] : [{ row: at, members }];
  });
}

function typeContextImports(
  rows: ReadonlyArray<{ readonly draft: SlotDraft; readonly slot: TemplateSlot }>,
  resolve: ImportResolver,
): readonly TemplateImportRequirement[] {
  const required: TemplateImportRequirement[] = [];
  for (const { draft } of rows) {
    const names = [
      ...draft.references,
      ...commonScope(draft.scopes).flatMap((entry) => entry.references),
    ];
    for (const name of names) {
      const row = resolve(name, draft.id);
      if (row !== undefined) required.push(row);
    }
  }
  return sortedRequirements(required);
}

/**
 * Each `when` resolved to a member of the named slot's type: `unknown-dependency` when it names no
 * slot, `invalid-hole` when it names this slot or a slot that is not a literal union or boolean
 * literal, the value is outside that type, or this slot is required.
 */
function conditionedSlots(slots: readonly TemplateSlot[]): readonly TemplateSlot[] {
  return slots.map((slot) => {
    if (slot.when === undefined) return slot;
    const named =
      slots.find((row) => row.id === slot.when!.slot) ?? refuse("unknown-dependency", slot.id);
    const text = String(slot.when.value);
    const value =
      (named.id === slot.id || slot.required || named.kind !== "literal"
        ? undefined
        : named.type.kind === "literal-union"
          ? named.type.values.find((member) => String(member) === text)
          : named.type.kind === "boolean" && (text === "true" || text === "false")
            ? text === "true"
            : undefined) ?? refuse("invalid-hole", slot.id);
    return { ...slot, when: { slot: named.id, value } };
  });
}

function refuseBadDependencies(slots: readonly TemplateSlot[], origin: TemplateOrigin): void {
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  for (const slot of slots) {
    if (slot.provides !== undefined && !byId.has(slot.provides))
      refuse("unknown-dependency", slot.id);
    if (slot.dependsOn.length === 0) continue;
    // Ordinary collection slots have no upstream; a named source can derive one from a field.
    if (slot.source === "schema-collections" && slot.from === undefined)
      refuse("invalid-hole", slot.id);
    for (const id of slot.dependsOn) {
      const upstream = byId.get(id);
      const admitted =
        upstream !== undefined &&
        (slot.from === "input-form" || slot.from === "input-form-steps"
          ? slot.kind === "literal" &&
            upstream.kind === "literal" &&
            upstream.type.kind === "string" &&
            upstream.source === undefined
          : slot.from !== undefined
            ? upstream.source === "schema-collections" ||
              upstream.source === "schema-rows" ||
              upstream.kind === "field-path" ||
              (slot.from === "comparison-operators" && boundSubject(upstream))
            : slot.kind === "field-path"
              ? upstream.source === "schema-collections" ||
                upstream.source === "schema-rows" ||
                upstream.kind === "field-path"
              : slot.kind === "literal"
                ? comparedSubject(upstream)
                : slot.kind === "expression"
                  ? upstream.source === "schema-collections" || upstream.source === "schema-rows"
                  : true);
      if (!admitted) refuse("unknown-dependency", slot.id);
    }
    if (slot.kind === "expression" && slot.from === undefined) {
      // The first parameter becomes the chosen collection's row type.
      if (slot.type.params.length === 0) refuse("invalid-hole", slot.id);
      // Nothing yet proves a project template passes rows of the chosen collection.
      if (origin === "project") refuse("unsupported-type", slot.id);
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const walk = (id: string): void => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "visiting") refuse("dependency-cycle", id);
    state.set(id, "visiting");
    for (const upstream of slotDependencies(byId.get(id)!)) walk(upstream);
    state.set(id, "done");
  };
  for (const slot of slots) walk(slot.id);
}

/**
 * A scope-binding slot a literal may be typed from: its fill is a bound accessor whose result type
 * types the literal. A `schema-rows` binding carries rows, never a literal's type.
 */
function boundSubject(slot: TemplateSlot): boolean {
  return slot.kind === "scope-binding" && slot.source === undefined;
}

/** An upstream a literal's value is typed from: a field path, or a bound accessor. */
function comparedSubject(slot: TemplateSlot | undefined): boolean {
  return slot !== undefined && (slot.kind === "field-path" || boundSubject(slot));
}

/**
 * Whether a type in `table` may read a `Date` other than the built-in: the template imports a type
 * named `Date` for its slot or scope facts, or declares a type parameter of that name. A module
 * type named `Date` in a slot or scope fact is already refused (`module-reference`). Conservative:
 * a scope fact's `Date` is then not the built-in (`accessorResult`).
 */
export function templateShadowsDateV1(table: TemplateSlotTable): boolean {
  if (table.typeContextImports.some((row) => row.local === "Date")) return true;
  let found = false;
  const visit = (node: NodeLike): void => {
    if (found) return;
    if (TypeParam.is(node) && TypeParam.name(node as never) === "Date") found = true;
    else forEachChild(node, visit);
  };
  visit(table.nf);
  return found;
}

/** Schema dependencies and parent values precede the slots that use them. */
function slotDependencies(slot: TemplateSlot): readonly string[] {
  return slot.provides === undefined ? slot.dependsOn : [...slot.dependsOn, slot.provides];
}

/** Stable topological order: at each step choose the first available source occurrence. */
function orderedSlots(slots: readonly TemplateSlot[]): readonly TemplateSlot[] {
  const remaining = new Set(slots);
  const emitted = new Set<string>();
  const ordered: TemplateSlot[] = [];
  while (remaining.size > 0) {
    const next = slots.find(
      (slot) => remaining.has(slot) && slotDependencies(slot).every((id) => emitted.has(id)),
    );
    // The dependency validator has already refused cycles and unknown ids.
    if (next === undefined) throw new Error("validated template dependencies have no next slot");
    remaining.delete(next);
    emitted.add(next.id);
    ordered.push(next);
  }
  return ordered;
}
