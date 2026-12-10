/**
 * Template filling.
 *
 * `fillTemplate` turns one prepared template (`prepareTemplate`) plus one fill per slot into an NF
 * fragment: the template declaration with every hole replaced, every template-local binding
 * renamed for this instance, and content ids recomputed. The fragment never references the
 * template. It is returned as an NF operand for `applyNfOperationsV1`; `placeFilledTemplate`
 * (`./place.ts`) builds the operation batch.
 *
 * Canonical form. The executor attaches operands directly, so a
 * covered fragment must be exactly what the normalizer produces for its printed text. The filler
 * reproduces the normalizer's context rules for the nodes it writes:
 * - a member chain rooted at an annotated `props` parameter is `PropRead[path…]` (bare `props`
 *   stays an `Ident`); a destructured prop alias reads as `PropRead[key, path…]`; a `<For>`
 *   template binder reads as `PropRead[binder, path…]`, bare or not. A fill that lands as the
 *   object of an enclosing member chain is merged into it (`hole("row").name` → `PropRead[row,
 *   name]`).
 * - `const x = <arrow>` without annotation directly in a component's root block is a `FuncDecl`
 *   whose expression body is `Block[Return[body]]`.
 * - a fill inside a function or JSX value in a JSX attribute or child is uncovered outside a
 *   component body and under a platform control, where the normalizer applies its own slot rules;
 *   the executor's structural validation reports a refusal.
 * The round-trip tests (`test/template-fill.test.ts`) print each filled fragment, normalize it and
 * require equal NF with ids; that is the evidence for these rules.
 *
 * Naming. Module declarations have readable allocated names: the parent's requested or
 * derived name, and that name joined to each declared child's PascalCase slot (`PanelDetail`, a
 * grandchild `PanelDetailBody`). Allocation excludes existing module bindings, pre-rename tokens
 * and every retained member name (`memberNames`); collisions append a number, so a list's items
 * and repeated uses are `PanelItems`, `PanelItems2`, … in fill order. A retained member keeps its
 * name, so a refill never renames an existing declared child. Explicit names refuse rather than
 * changing. Nothing reads a key or use from a name: the `@template-instance-member` markers carry
 * them. Declared children copy each boundary read into a typed prop, preserving the parent
 * binder's canonical read at the element.
 * A private binding (a template-local value binding, and the props parameter a declared member
 * gains) keeps its template spelling unless that would capture a read. While filling, every
 * private binding is spelled by a unique placeholder; `FillSession.finish` then names them, each
 * template after its parent; a binder around a read the fold renamed to another template's binder
 * avoids that binder's final name (`foldTemplateDecisions`). Each binder is named apart: a
 * template's binder `x` is renamed when a fill or child placed in its own scope reads another `x`
 * there: a global, an import, a module
 * declaration, or the final name of a parent's binding (`PropRead`s through a component parameter
 * count as reads of it). Another binder `x` of the template, in a sibling scope, keeps its name; a
 * shadowed outer `x` around the read moves too, or it would capture the read once the inner one
 * moved. A binder named like an import of the fill tree or a top-level name of the destination
 * module (`reservedNames`) moves as well, wherever it sits: a later `module.import.ensure` of that
 * import refuses KST_SOURCE_OPERATION_INAPPLICABLE when its local is bound anywhere in the module. A renamed binder takes the first of `x2`, `x3`, … that is no name the fill tree spells, no
 * binder of another name in its template takes, and no read in its scope uses; a name the caller
 * retained (`privateNames`, keyed `x`, or `x@<n>` for the nth binder `x` in pre-order) is tried
 * first. A sibling inline child has its own scope, so two inline children keep the same local name. An added props parameter is `props`, numbered past every
 * value name its declaration binds or reads. `FilledTemplate.privateNames` lists the names that
 * differ from their template spelling, for the instance record.
 * Names that are not template-local (imports, globals, type aliases) are not renamed.
 *
 * Coverage and trust. The fragment is issued as a trusted operand only when
 * every fill is covered: an external reference resolved against the target, a literal, a field
 * path or scope binding whose type the grammar checker (or a supplied checker verdict) accepts and
 * that is listed in the slot's specialized table, a covered child template, or an expression
 * inside the grammar whose type check is ok (grammar) or ok by a supplied checker verdict. An
 * expression fill is caller NF: before it is trusted its grammar NF and numeric spelling are
 * validated directly. Anything else yields an untrusted operand, which follows the ordinary gate.
 * The filler never calls the checker. Only tables `prepareTemplate` returned (module-private
 * registry, `isPreparedTemplateTableV1`) can be covered; any other table, including a child
 * template's, fills but leaves every slot uncovered. A scope-binding fill that reads bare `props`
 * is uncovered; member reads use canonical PropRead nodes.
 *
 * Runtime. The grammar's locale helpers need the viewer's locale. The caller names the target
 * module's interpreter profile (`TemplateFillOptions.profile`); the filler knows whether each
 * occurrence lies inside an inline `"use server"` function. A locale-helper fill is in the grammar
 * only at a client site of a relaxed module, and refuses KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED in a strict module or at a server
 * site. A string literal for a `Date` slot lowers to `new Date(...)` (`dateLiteral`); its text
 * and that of every `new Date("...")` in an expression fill is checked for the site and profile
 * (`dateText`).
 */
import { hashCanonicalId } from "@karst/crypto";
import {
  checkTemplateExpression,
  bindingPathV1,
  scopeChainAtV1,
  moduleBindingsV1,
  importTargetSpecifier,
  childAt,
  childCount,
  classifyTemplateExpression,
  declarationLocalNames,
  forEachChild,
  forEachRuntimeChild,
  someRuntimeChild,
  forEachTypeName,
  forEachTypeNameIn,
  lexicalBindingOccurrencesForChild,
  lexicalBindingsForChild,
  isIdentAtom,
  isTypeEdgeChild,
  mapChildren,
  mapTypeNames,
  parseTemplateDateLiteral,
  PLATFORM_CONTROLS,
  platformSlotOf,
  printTypeFact,
  someChild,
  templateDateConstructions,
  templateLocaleHelperCall,
  validateNode,
  isTemplatePrivateNamesV1,
  TEMPLATE_PROPS_PARAMETER_V1,
  type TemplatePrintPlaceV1,
  type TemplatePrintsV1,
  type TemplatePrivateNamesV1,
  type ExpressionSlotFact,
  type InterpreterProfile,
  type JsonValue,
  type LexicalBindingOccurrence,
  type NodeLike,
  type NormNode,
  type ScopeBindingFact,
  type TemplateGrammarOptions,
  type TypeFact,
} from "@karst/nf-core";
import {
  ArrayLit,
  Arrow,
  Assign,
  AsExpr,
  Attr,
  Binary,
  Block,
  BoolLit,
  Call,
  CollectionDecl,
  ComponentDecl,
  Cond,
  ComponentParams,
  ComponentPropsParam,
  Element,
  ExprStmt,
  For,
  ForOf,
  Fragment,
  FuncDecl,
  Ident,
  If,
  ImportDecl,
  InlineServerCallableDecl,
  InlineServerFunction,
  Logical,
  Member,
  Module,
  NamespaceImportDecl,
  NumLit,
  ObjectType,
  ObjectLit,
  Param,
  PropertySig,
  ParamList,
  PatternParam,
  PropRead,
  Prop,
  Return,
  SpreadAttr,
  StrLit,
  TypeAnn,
  TypeAliasDecl,
  InterfaceDecl,
  TypeParam,
  Unary,
  Update,
  VarDecl,
  While,
  type SplitNodeOf,
} from "@karst/nf-core/nodes";

import { collectDeclFreeReferences, NO_CATALOG_RECORDS_V1, nodeAtPath } from "@karst/nf-core";
import { closestFirstV1 } from "@karst/nf-core/closest-names";
import { collectionDeclarationCall } from "../decl-shape";
import {
  canonicalizeCollectionDeclaration,
  collectionStatementFromNode,
} from "../collection-declaration";
import { isPurePropValue, nfHasReactiveReadOrCall } from "../expr-reactivity";
import { NormalizeError } from "../proto";
import {
  isKnownGlobal,
  namesBoundAnywhere,
  referenceSites,
  tagBindingRoot,
} from "../nf-operations/scope";
import {
  issue,
  literalNode,
  replaceAt,
  spliceAt,
  statementsOf,
  withChildren,
  withExportFlags,
  type Path,
  type Plain,
} from "../nf-operations/tree";
import { issueTrustedNfOperandV1 } from "../nf-operations/trusted";
import type { NfOperandV1 } from "../nf-operations/types";
import { normalizeProjectModulesSync, type NormFile } from "../project";
import { validateTransportValue } from "@karst/server-operation";
import { reifyTypeNode } from "../transport-type";
import type { ResultTypeResolutionOptions } from "../inline-result-type";
import { inputFormDefinitionV1 } from "./input-form";
import { accessorResult, templateLiteralCoreV1, templateTypeFacts } from "./type-facts";
import {
  lucideIconLocalV1,
  lucideIconRefusalV1,
  lucideIconSpecifierV1,
  templateIconLocalsV1,
  templateIconNamesTypeV1,
  templateIconValuesV1,
  type LucideIconNamesV1,
} from "./icons";
import {
  isPreparedTemplateTableV1,
  templateShadowsDateV1,
  type TemplateImportRequirement,
  type TemplateSlot,
  type TemplateSlotOccurrence,
  type TemplateSlotTable,
} from "./prepare";
import { foldTemplateDecisions, readSites } from "./fold";
import {
  TemplatePathMap,
  type TemplateMemberAddressV1,
  type TemplateNodeMapEntryV1,
  type TemplateShownTextPropsV1,
  type TemplateStateSiteV1,
} from "./node-map";

// ---------------------------------------------------------------------------
// Public types

/** A JSON-compatible literal; objects and arrays are for JSON-typed slots. */
export type TemplateLiteralValue = JsonValue;

/** One fill, by slot kind. */
export type TemplateFillValue =
  /** An export of a target module (project path) or of a package (specifier). */
  | { readonly kind: "external-reference"; readonly module: string; readonly export: string }
  | { readonly kind: "literal"; readonly value: TemplateLiteralValue }
  /**
   * A field path. Without `binding` the fill is the key text (`path.join(".")`) as a string
   * literal, for slots that take a field name (`rowKey`, a computed property key). With `binding`
   * it is the member path on that scope binding (`row.status`).
   */
  | { readonly kind: "field-path"; readonly path: readonly string[]; readonly binding?: string }
  /** Another template, filled here; its root expression replaces a JSX child hole. */
  | {
      readonly kind: "child-template";
      readonly key?: string;
      readonly table: TemplateSlotTable;
      readonly fills: Readonly<Record<string, TemplateFillValue>>;
    }
  /** Ordered child templates, spliced as sibling JSX children. */
  | {
      readonly kind: "child-list";
      readonly items: readonly {
        readonly key?: string;
        readonly table: TemplateSlotTable;
        readonly fills: Readonly<Record<string, TemplateFillValue>>;
      }[];
    }
  /** A binding visible at the slot, or (in a child template) at the parent's child slot. */
  | { readonly kind: "scope-binding"; readonly name: string; readonly collection?: string }
  /**
   * An expression in the grammar checker's form: names are the slot's scope bindings and the
   * fill's parameters, member chains are `Member`/`Ident` (never `PropRead`). The filler rewrites
   * it into its canonical form at the slot.
   */
  | { readonly kind: "expression"; readonly nf: NormNode };

/**
 * A type-checker verdict supplied by the host for a fill the grammar checker defers. A type
 * mismatch names the installed checker that judged it.
 */
export type TemplateCheckerVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "KST_TEMPLATE_FILL_TYPE_MISMATCH";
      readonly checker: "strada" | "tsrs";
      readonly reason?: string;
    }
  | {
      readonly ok: false;
      readonly code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH";
      readonly binding: string;
      readonly reason?: string;
    };

export interface TemplateCheckerQuery {
  readonly template: TemplateSlotTable["template"];
  readonly slot: string;
  /** The fill in grammar form (literal NF for a literal, chain for a field path or binding). */
  readonly fill: NormNode;
  readonly type: ExpressionSlotFact;
  readonly scope: readonly ScopeBindingFact[];
  /**
   * The template's `typeContextImports`: what the opaque type text in `type` and `scope` names, for
   * the checker's prelude.
   */
  readonly typeContext: readonly TemplateImportRequirement[];
}

/** Host-supplied checker verdicts. Undefined means none: the fill stays uncovered. */
export type TemplateCheckerVerdictLookup = (
  query: TemplateCheckerQuery,
) => TemplateCheckerVerdict | undefined;

/**
 * A specialized slot row (shape of project-service `TemplateSpecializedEntryV1`): finite string
 * candidates when the set is finite, and the specialized type.
 */
export type TemplateSpecializedSlotFact =
  | {
      readonly kind: "candidates";
      readonly candidates?: readonly string[];
      readonly type: TypeFact;
      /** Why a value outside `candidates` is not one, by value: a multiple enum a field slot does not take. */
      readonly reasons?: Readonly<Record<string, string>>;
    }
  | { readonly kind: "expression"; readonly type: ExpressionSlotFact };

/**
 * Lookup into the per-project specialization (`lookupTemplateSlotV1`). `fills` holds the
 * string value of every literal and field-path fill of the template, and for a scope-binding slot a
 * literal is typed from, the bound accessor's printed result fact (`boundResult`), keyed by slot id. Returns
 * undefined for a slot that specialization leaves unchanged, `{ ok: false }` for an unlisted
 * combination (KST_TEMPLATE_FILL_COMBINATION_UNLISTED).
 */
export type TemplateSpecializationLookup = (query: {
  readonly template: TemplateSlotTable["template"];
  readonly slot: string;
  readonly fills: Readonly<Record<string, string>>;
}) =>
  | { readonly ok: true; readonly fact: TemplateSpecializedSlotFact }
  | { readonly ok: false }
  | undefined;

export interface TemplateFillOptions {
  /** Previous child keys, including removed children, unavailable for minting a missing key. */
  readonly reservedChildKeys?: ReadonlySet<string>;
  /** Exact JSX placement occurrence; visible reads are copied into typed root props. */
  readonly site?: { readonly module: NormFile; readonly occurrence: readonly number[] };
  /** Current member names and modules, retained by their keyed address on refill. */
  readonly memberNames?: readonly {
    readonly key: string;
    readonly use: number;
    readonly name: string;
    readonly path?: string;
  }[];
  /**
   * Private names an earlier fill of this instance chose (its `privateNames`, kept in the instance
   * record). Each is reused unless it would now capture a read; then a new one is allocated.
   */
  readonly privateNames?: TemplatePrivateNamesV1;
  /**
   * The props each package component shows as text, verbatim or inside a longer text, by package
   * specifier and export (`@karst/catalog`'s `SHOWN_TEXT_PROPS` under `karst/catalog`). A literal
   * string fill passed to any other package prop decides (`FilledTemplate.prints`). Without it none
   * prints.
   */
  readonly shownTextProps?: TemplateShownTextPropsV1;
  /** Result import types resolve against the current project head, independently of this target. */
  readonly resultTypes?: ResultTypeResolutionOptions;
  /**
   * `[A-Za-z0-9]{1,32}`; the instance record's id is `i:<instanceKey>`,
   * unique per source owner (the project's source, or one program). With `program`
   * it makes the template's `instanceKey()` literals unique on the page
   * (`templateInstanceRouterKeyV1`). No name in the code contains it.
   */
  readonly instanceKey: string;
  /**
   * The source owner: the program whose source receives the fill, or null for the
   * project's source. Required so no fill site can omit it: a program runs on the page's Router
   * and shares its query cache, while instance ids are unique only per source owner, so
   * `instanceKey()` literals of a program carry its id.
   */
  readonly program: string | null;
  /** The filled declaration's readable name; defaults to its template name. */
  readonly name?: string;
  /** Names already bound in the destination module; derived names append a number on collision. */
  readonly reservedNames?: ReadonlySet<string>;
  /** Readable host-derived base; unlike an explicit name, collisions append a number. */
  readonly derivedName?: string;
  /**
   * Final literal name of a new collection preset; independent of its declaration binding.
   * Absent: the preset's literal name, or the fill of its name slot, else that slot's default.
   */
  readonly collectionName?: string;
  /** The target's module set. External references and project template imports resolve here. */
  readonly modules?: readonly NormFile[];
  /**
   * The path, among `modules`, of the module the fill is placed in or refills. An icon's local is
   * numbered past every name bound there except the same icon's import, so a module that already
   * declares `HouseIcon` gets `HouseIcon2`.
   */
  readonly destination?: string;
  readonly installedChecker?: TemplateCheckerVerdictLookup;
  /**
   * Schema specialization. Without it the KST_TEMPLATE_FILL_COMBINATION_UNLISTED combination checks are skipped
   * (`combination: "skipped"`) and every schema-dependent slot is uncovered.
   */
  readonly specialization?: TemplateSpecializationLookup;
  /**
   * The interpreter profile of the module the fill is placed in. A fill calling a locale helper
   * (`templateLocaleHelperCall`) needs a viewer locale: at a client site of a `relaxed` module it
   * is in the grammar (relaxed program client, `relaxed/v10`); in a `strict` module it
   * refuses KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED. At a `"use server"` site it refuses KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED under every profile. Absent: the
   * profile is unknown, and a client-site locale fill is outside the grammar (uncovered).
   */
  readonly profile?: InterpreterProfile;
  /**
   * The target module has a module `"use server"` directive: every occurrence is a server site,
   * as inside an inline `"use server"` function.
   */
  readonly serverModule?: boolean;
  /**
   * The Lucide icon names an icon fill (`LucideIcon` in a slot type, `./icons`) accepts, and older
   * names to the name each is now, for the refusal. Absent: only a name's spelling is checked and
   * an icon fill is uncovered.
   */
  readonly icons?: LucideIconNamesV1;
}

/** Where an import requirement comes from: a project module path or a package specifier. */
export type TemplateFillImportSource =
  | { readonly kind: "project"; readonly path: string }
  | { readonly kind: "package"; readonly specifier: string };

export interface TemplateFillImport {
  readonly source: TemplateFillImportSource;
  readonly imported: string;
  readonly local: string;
  readonly mode: "value" | "type";
}

export interface TemplateUncoveredFill {
  /** Slot id; a child template's slot is `<parent slot>/<child slot>`. */
  readonly slot: string;
  readonly reason: string;
}

export interface FilledTemplate {
  readonly kind: "filled";
  /** Every fill is covered; then and only then `operand` is a host-issued trusted operand. */
  readonly covered: boolean;
  readonly uncovered: readonly TemplateUncoveredFill[];
  /** `skipped` when no specialization lookup was supplied (KST_TEMPLATE_FILL_COMBINATION_UNLISTED not checked). */
  readonly combination: "checked" | "skipped";
  /** The filled declaration's name. */
  readonly name: string;
  /** The filled declaration with canonical ids, unexported. */
  readonly declaration: NormNode;
  readonly nodeMap: readonly TemplateNodeMapEntryV1[];
  readonly stateSites: readonly TemplateStateSiteV1[];
  /** Root props bound at the JSX placement site, in declaration order. */
  readonly props: readonly { readonly name: string; readonly value: NormNode }[];
  /** The fill tree with a persistent key assigned to every child. */
  readonly fills: Readonly<Record<string, TemplateFillValue>>;
  /** Declared children in pre-order, addressed by child key and use index. */
  readonly declarations: readonly {
    readonly slot: string;
    readonly key: string;
    readonly use: number;
    readonly name: string;
    readonly path?: string;
    readonly declaration: NormNode;
  }[];
  /** Parent followed by declared children; trusted iff `covered`. */
  readonly operand: NfOperandV1;
  /** Imports the fragment reads, sorted; template imports plus fill-time external references. */
  readonly imports: readonly TemplateFillImport[];
  /**
   * The private names that differ from their template spelling, by member address `<key>/<use>`
   * (inline children included). The instance record keeps them for `TemplateFillOptions.privateNames`.
   */
  readonly privateNames: TemplatePrivateNamesV1;
  /**
   * Where each literal string fill prints, by member address `<key>/<use>`: its node's path in
   * that member's declaration and how it shows there, and the slots a comparison or `switch`
   * reads (catalog spec, Filling). The instance record keeps them.
   */
  readonly prints: TemplatePrintsV1;
}

/** Missing required slots: the instance is held and no NF is produced. */
export interface HeldTemplate {
  readonly kind: "held";
  readonly code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED";
  readonly missing: readonly string[];
}

export type TemplateFillRefusal =
  | ({ readonly kind: "refused"; readonly slot: string } & Omit<
      import("./input-form").InputFormPathRefusalV1,
      "ok"
    >)
  | {
      readonly kind: "refused";
      readonly code:
        | "KST_RESULT_TYPE_UNSUPPORTED"
        | "KST_FORM_FIELD_UNSUPPORTED"
        | "KST_WIZARD_STEPS_INVALID";
      readonly slot: string;
      readonly reason: string;
      readonly repair: {
        readonly id: "use-inline-result-type" | "use-supported-form-field" | "fix-wizard-steps";
        readonly params: { readonly reason: string };
      };
    }
  | {
      readonly kind: "refused";
      readonly code: "KST_TEMPLATE_FILL_TYPE_MISMATCH";
      readonly slot: string;
      readonly checker: "grammar" | "strada" | "tsrs";
      readonly reason: string;
      /**
       * The refused fill's one reading: a literal naming a field the field-path slot offers is
       * that field's path. The caller may plan the fill again in it.
       */
      readonly read?: {
        readonly sent: TemplateFillValue;
        readonly applied: TemplateFillValue;
        readonly reason: string;
      };
    }
  /**
   * The filled collection declaration refuses: an invalid title or a generated-field
   * collision. `slot` is the preset's title slot for a title refusal, else its `collection-fields`
   * slot (`collection` for a preset with fixed fields).
   */
  | {
      readonly kind: "refused";
      readonly code: "KST_COLLECTION_DECLARATIONS_INVALID";
      readonly slot: string;
      readonly reason: string;
      readonly repair: {
        readonly id: "fix-collection-decl";
        readonly params: TemplateCollectionRefusalParams;
      };
    }
  /** The fill declares an invalid `access`. `slot` is the preset's `collection-fields` slot, as for a field collision. */
  | {
      readonly kind: "refused";
      readonly code: "KST_COLLECTION_ACCESS_INVALID";
      readonly slot: string;
      readonly reason: string;
      readonly repair: {
        readonly id: "fix-collection-access";
        readonly params: Readonly<Record<string, JsonValue>>;
      };
    }
  | {
      readonly kind: "refused";
      readonly code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH";
      readonly slot: string;
      readonly binding: string;
      readonly reason: string;
    }
  | {
      readonly kind: "refused";
      readonly code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED";
      readonly slot: string;
      readonly upstream: Readonly<Record<string, string>>;
      readonly reason: string;
      /** A value outside the slot's listed candidates: the first `TEMPLATE_UNLISTED_CANDIDATES_V1` of them. */
      readonly candidates?: readonly string[];
    }
  /**
   * A module declaration name the caller fixed (an explicit instance name or a retained member
   * name) equals an identifier-like token of the fragment (template and child NF atoms including
   * type text, fill names, import locals) or a module binding, or two module declarations of the
   * fill share it. Derived names are numbered instead and private names never collide. The repair
   * is another name.
   */
  | {
      readonly kind: "refused";
      readonly code: "KST_EDIT_OPERATION_REFUSED";
      readonly reason: "name-collision";
      readonly name: string;
    }
  /**
   * The fill calls a locale helper where it would run without a viewer locale: in a strict module
   * (`runtime: "strict"`) or at a `"use server"` site (`runtime: "server"`).
   */
  | {
      readonly kind: "refused";
      readonly code: "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED";
      readonly slot: string;
      readonly runtime: "strict" | "server";
      readonly helper: string;
      readonly reason: string;
    };

/** KST_COLLECTION_DECLARATIONS_INVALID `fix-collection-decl` params (docs/specs/diagnostics.md). */
type TemplateCollectionRefusalParams = {
  readonly reason: string;
  readonly collection: string;
  readonly field?: string;
  readonly target?: string;
};

/** KST_COLLECTION_DECLARATIONS_INVALID reasons that concern a collection's options argument and title. */
const FUNCTION_OR_JSX: ReadonlySet<string> = new Set([
  "Arrow",
  "FunctionExpr",
  "Element",
  "Fragment",
]);
const TITLE_REFUSALS: ReadonlySet<string> = new Set([
  "invalid-options",
  "non-literal-title",
  "unknown-title-field",
  "non-scalar-title",
]);

export type TemplateFillResult = FilledTemplate | HeldTemplate | TemplateFillRefusal;

/** A slot is offered/required only while at least one occurrence survives optional-member selection. */
export function templateSlotActiveV1(
  table: TemplateSlotTable,
  slot: TemplateSlot,
  fills: Readonly<Record<string, TemplateFillValue>>,
): boolean {
  return slot.occurrences.some(
    (occurrence) =>
      !(table.optionalMembers ?? []).some((member) => {
        const selected = fills[member.slot];
        return (
          !(selected?.kind === "literal" && selected.value === true) &&
          optionalMemberValuePath(table.nf, member.path).every(
            (index, at) => occurrence.path[at] === index,
          )
        );
      }),
  );
}

/**
 * The value of `slot.when`'s named slot when it excludes `slot`: that slot is filled with a literal
 * that is another member of its literal union or boolean type. Undefined otherwise: no `when`, the
 * value it names, an unfilled named slot (its default is not in the table) or an invalid value,
 * which refuses at its own slot. Filling refuses a fill of an excluded slot (KST_TEMPLATE_FILL_TYPE_MISMATCH).
 */
export function templateWhenExcludedV1(
  table: TemplateSlotTable,
  slot: TemplateSlot,
  fills: Readonly<Record<string, unknown>>,
): JsonValue | undefined {
  const when = slot.when;
  const under = when === undefined ? undefined : fills[when.slot];
  if (
    when === undefined ||
    typeof under !== "object" ||
    under === null ||
    (under as { readonly kind?: unknown }).kind !== "literal"
  )
    return undefined;
  const value = (under as { readonly value: JsonValue }).value;
  const named = table.slots.find((row) => row.id === when.slot);
  const type = named === undefined || named.kind === "expression" ? undefined : named.type;
  const values: readonly JsonValue[] =
    type?.kind === "literal-union" ? type.values : type?.kind === "boolean" ? [true, false] : [];
  return value === when.value || !values.includes(value) ? undefined : value;
}

/**
 * `fills` without the stored fills a `when` excludes (`templateWhenExcludedV1`), at every depth: a
 * fill the template rendered nothing for, carried over by an update. `stored` answers by address
 * (`root/<slot>`, `<child key>/<slot>`) whether a fill, with its whole child subtree, is carried
 * over; a requested fill stays, so filling still refuses it.
 */
export function templateStoredInertFillsDroppedV1(
  table: TemplateSlotTable,
  fills: Readonly<Record<string, TemplateFillValue>>,
  stored: (address: string) => boolean,
): Readonly<Record<string, TemplateFillValue>> {
  const drop = (
    at: TemplateSlotTable,
    level: Readonly<Record<string, TemplateFillValue>>,
    node: string | undefined,
    whole: boolean,
  ): Readonly<Record<string, TemplateFillValue>> => {
    const output: Record<string, TemplateFillValue> = {};
    for (const [id, value] of Object.entries(level)) {
      const own = whole || (node !== undefined && stored(`${node}/${id}`));
      const slot = at.slots.find((row) => row.id === id);
      if (own && slot !== undefined && templateWhenExcludedV1(at, slot, level) !== undefined)
        continue;
      output[id] =
        value.kind === "child-template"
          ? { ...value, fills: drop(value.table, value.fills, value.key, own) }
          : value.kind === "child-list"
            ? {
                ...value,
                items: value.items.map((item) => ({
                  ...item,
                  fills: drop(item.table, item.fills, item.key, own),
                })),
              }
            : value;
    }
    return output;
  };
  return drop(table, fills, "root", false);
}

/**
 * A new-collection preset's title slot: the string
 * literal slot whose only occurrence is the `title` value of the declaration's options argument
 * (`collection(name, fields, { title: hole<string>("title", { required: false }) })`). Without a
 * fill, filling erases the `title` member and the emptied options argument.
 */
export function templateCollectionTitleSlotV1(table: TemplateSlotTable): string | undefined {
  const at = table.collection === undefined ? undefined : collectionTitlePath(table.nf);
  if (at === undefined) return undefined;
  return table.slots.find(
    (slot) =>
      slot.kind === "literal" &&
      slot.type.kind === "string" &&
      slot.occurrences.length === 1 &&
      pathKey(slot.occurrences[0]!.path) === pathKey(at),
  )?.id;
}

/** A field a collection template adds by a boolean fill (`templateCollectionOptionalFieldsV1`). */
export interface TemplateOptionalFieldV1 {
  /** The boolean slot whose `true` fill adds the field. */
  readonly slot: string;
  /** The field's `type`, when the template writes it as a string literal. */
  readonly type?: string;
  /** The descriptor's members the template writes as literals (`type`, `values`, `required`, `default`). */
  readonly descriptor: Readonly<Record<string, JsonValue>>;
  /**
   * The other slots inside the field's descriptor, each with the descriptor member it fills
   * (`assigneeCollection` fills `collection`) when it is that member's whole value.
   */
  readonly companions: readonly { readonly slot: string; readonly member?: string }[];
}

/**
 * The fields a collection template declares as optional members of its fields argument
 * (`dueDate: optionalMember(hole<boolean>("dueDate"), { type: "date" })`), by field name.
 */
export function templateCollectionOptionalFieldsV1(
  table: TemplateSlotTable,
): ReadonlyMap<string, TemplateOptionalFieldV1> {
  const fields = new Map<string, TemplateOptionalFieldV1>();
  if (table.collection === undefined) return fields;
  const under = (path: Path, prefix: Path) => prefix.every((index, at) => path[at] === index);
  for (const member of table.optionalMembers ?? []) {
    const [init, argument, , value] = member.path;
    if (
      member.path.length !== 4 ||
      init !== VarDecl.slots.init ||
      argument !== CollectionDecl.slots.fields ||
      value !== Prop.slots.value
    )
      continue;
    const prop = nodeAtPath(table.nf, member.path.slice(0, -1));
    if (prop === undefined || !Prop.is(prop)) continue;
    const valuePath = optionalMemberValuePath(table.nf, member.path);
    const descriptor = nodeAtPath(table.nf, valuePath);
    const typeProp =
      descriptor !== undefined && ObjectLit.is(descriptor)
        ? ObjectLit.properties(descriptor).find(
            (property) => Prop.is(property) && Prop.key(property) === "type",
          )
        : undefined;
    const typeValue =
      typeProp !== undefined && Prop.is(typeProp) ? Prop.value(typeProp) : undefined;
    const companions = table.slots.flatMap((slot) => {
      const occurrence = slot.occurrences.find((row) => under(row.path, valuePath));
      if (occurrence === undefined || slot.id === member.slot) return [];
      const holder =
        occurrence.path.at(-1) === Prop.slots.value
          ? nodeAtPath(table.nf, occurrence.path.slice(0, -1))
          : undefined;
      return [
        {
          slot: slot.id,
          ...(holder !== undefined && Prop.is(holder) ? { member: Prop.key(holder) } : {}),
        },
      ];
    });
    const literals: Record<string, JsonValue> = {};
    if (descriptor !== undefined && ObjectLit.is(descriptor))
      for (const property of ObjectLit.properties(descriptor)) {
        if (!Prop.is(property)) continue;
        const value = literalJsonOf(Prop.value(property));
        if (value !== undefined) literals[Prop.key(property)] = value;
      }
    fields.set(Prop.key(prop), {
      slot: member.slot,
      ...(typeValue !== undefined && StrLit.is(typeValue) ? { type: StrLit.value(typeValue) } : {}),
      descriptor: literals,
      companions,
    });
  }
  return fields;
}

/** A string, boolean or number literal, or an array of them, as JSON; undefined for any other node (a slot's hole). */
function literalJsonOf(node: Plain): JsonValue | undefined {
  if (StrLit.is(node)) return StrLit.value(node);
  if (BoolLit.is(node)) return BoolLit.value(node) === "true";
  if (NumLit.is(node)) return Number(NumLit.value(node));
  if (!ArrayLit.is(node)) return undefined;
  const items = ArrayLit.elements(node).map(literalJsonOf);
  return items.every((item) => item !== undefined) ? (items as JsonValue[]) : undefined;
}

/** The path of the `title` value in a collection declaration's options object literal, if any. */
function collectionTitlePath(root: Plain): Path | undefined {
  const call = collectionDeclarationCall(root);
  const options =
    call !== undefined && CollectionDecl.is(call) ? CollectionDecl.options(call) : undefined;
  if (options === undefined || !ObjectLit.is(options)) return undefined;
  const index = ObjectLit.properties(options).findIndex(
    (property) => Prop.is(property) && Prop.key(property) === "title",
  );
  return index < 0
    ? undefined
    : [VarDecl.slots.init, CollectionDecl.slots.options, index, Prop.slots.value];
}

/** The optional-member marker call `optionalMember(condition, value)` at `path`. */
function optionalMemberMarker(root: Plain, path: Path): SplitNodeOf<"Call", Plain> {
  const marker = nodeAtPath(root, path);
  if (marker === undefined || !Call.is(marker))
    throw new TemplateTableError(`no optional-member marker at ${path.join(".")}`);
  return marker;
}

/** Path of the value argument of the optional-member marker at `path`. */
function optionalMemberValuePath(root: Plain, path: Path): Path {
  return [...path, Call.argSlot(optionalMemberMarker(root, path), 1)];
}

/** How many of a slot's listed candidates a KST_TEMPLATE_FILL_COMBINATION_UNLISTED refusal of an unlisted value names. */
const TEMPLATE_UNLISTED_CANDIDATES_V1 = 10;

/** A malformed request (caller defect): unknown slot id, invalid instance key or name. */
export class TemplateFillRequestError extends TypeError {}

/** The request error of a fill naming `id`, which is no slot of `table`: it lists the slots, closest to `id` first. */
export function templateUnknownSlotErrorV1(
  table: TemplateSlotTable,
  prefix: string,
  id: string,
): TemplateFillRequestError {
  const slots = closestFirstV1(
    id,
    table.slots.map((slot) => slot.id),
  ).map((row) => row.name);
  return new TemplateFillRequestError(
    `no slot ${prefix}${id} in ${table.template.export}; its slots are ${slots.join(", ")}`,
  );
}

/** The slot table is inconsistent with its own NF (preparation defect). */
export class TemplateTableError extends Error {}

// ---------------------------------------------------------------------------
// Entry point

const INSTANCE_KEY = /^[A-Za-z0-9]{1,32}$/u;
const PROGRAM_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/**
 * The string literal that replaces `instanceKey()` in one filled template: the
 * template's own name, the source owner, the instance id and the member address of this template
 * in the fill tree (`root`/0 for the root, else its child key and use index), terminated by `;`.
 * Example: `"RecordList i:k7f3a/root/0;"`, or `"RecordList notes/i:k7f3a/c:ab12cd/1;"` in the
 * program `notes`. No part can contain `;` (identifier, program id, `[A-Za-z0-9]` key,
 * `c:[a-z0-9]+` child key, decimal use), so no literal is a prefix of another; Solid Router's
 * `revalidate(key)` matches keys by prefix. Renames, moves and updates of the same address keep it.
 */
export function templateInstanceRouterKeyV1(input: {
  readonly template: string;
  readonly instanceKey: string;
  readonly program: string | null;
  readonly member: TemplateMemberAddressV1;
}): string {
  const owner = input.program === null ? "" : `${input.program}/`;
  return `${input.template} ${owner}i:${input.instanceKey}/${input.member.key}/${input.member.use};`;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

/** Why `name` cannot name an instance's declaration, with a name that can. */
function instanceNameRefusal(name: string): string {
  if (NOT_PARAMETERS.has(name))
    return `${JSON.stringify(name)} is reserved in JavaScript, so it cannot name a declaration. Use another name, such as ${JSON.stringify(`${name}Item`)}, or one that says what it holds`;
  // The words of an ASCII name in camelCase: "my list" is myList. Another name gets no suggestion.
  let named = !/^[\x20-\x7e]*$/u.test(name)
    ? ""
    : name
        .split(/[^A-Za-z0-9_$]+/u)
        .filter((word) => word !== "")
        .map((word, at) => (at === 0 ? word : word[0]!.toUpperCase() + word.slice(1)))
        .join("");
  if (/^[0-9]/u.test(named)) named = `_${named}`;
  if (NOT_PARAMETERS.has(named)) named = `${named}Item`;
  return `${JSON.stringify(name)} is not a JavaScript identifier: use only ASCII letters, digits, _ and $, not starting with a digit${named === "" ? "" : `, such as ${JSON.stringify(named)}`}`;
}

export function fillTemplate(
  table: TemplateSlotTable,
  fills: Readonly<Record<string, TemplateFillValue>>,
  options: TemplateFillOptions,
): TemplateFillResult {
  if (!INSTANCE_KEY.test(options.instanceKey)) {
    throw new TemplateFillRequestError(
      `instance key ${JSON.stringify(options.instanceKey)} is not [A-Za-z0-9]{1,32}`,
    );
  }
  if (options.program !== null && !PROGRAM_ID.test(options.program)) {
    throw new TemplateFillRequestError(
      `program ${JSON.stringify(options.program)} is not a program id`,
    );
  }
  const requestedName = options.name ?? options.derivedName;
  if (
    requestedName !== undefined &&
    (!IDENTIFIER.test(requestedName) || NOT_PARAMETERS.has(requestedName))
  ) {
    if (options.name !== undefined)
      return {
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: "name",
        checker: "grammar",
        reason: instanceNameRefusal(requestedName),
      };
    throw new TemplateFillRequestError(
      `derived name ${JSON.stringify(requestedName)} is not an identifier`,
    );
  }
  const memberAddresses = new Set<string>();
  for (const member of options.memberNames ?? []) {
    const address = `${member.key}:${member.use}`;
    if (
      !/^c:[a-z0-9]+$/u.test(member.key) ||
      !Number.isSafeInteger(member.use) ||
      member.use < 0 ||
      memberAddresses.has(address) ||
      !IDENTIFIER.test(member.name) ||
      NOT_PARAMETERS.has(member.name)
    ) {
      throw new TemplateFillRequestError(
        "memberNames needs unique keyed addresses and valid declaration names",
      );
    }
    memberAddresses.add(address);
  }
  if (options.privateNames !== undefined && !isTemplatePrivateNamesV1(options.privateNames)) {
    throw new TemplateFillRequestError(
      "privateNames needs member addresses <key>/<use> mapping binding names to identifiers",
    );
  }
  fills = keyedTemplateFillsV1(fills, options.instanceKey, options.reservedChildKeys);
  const session = new FillSession(options);
  session.assignChildUses(table, fills, { key: "root", use: 0 });
  let instance: Instance;
  let props: readonly { readonly name: string; readonly value: NormNode }[] = [];
  try {
    session.recordTreeTokens(table, fills);
    const ownName = declarationLocalNames(table.nf)[0]!;
    const base = table.nf.kind === "ComponentDecl" ? pascalCase(ownName) : ownName;
    const name = session.allocateName(
      options.name ?? options.derivedName ?? base,
      options.name !== undefined,
    );
    const outer = options.site === undefined ? undefined : placementScope(options.site);
    session.chooseFence(fills, [name, ...(outer?.keys() ?? [])]);
    const used = new Set<string>();
    const boundary: OuterScope | undefined =
      outer === undefined
        ? undefined
        : new Map(
            [...outer].map(([key, binder]) => [
              key,
              {
                ...binder,
                renamed: "props",
                category: { kind: "prop-alias" as const, key },
                read: () => used.add(key),
              },
            ]),
          );
    instance = session.fill(table, fills, boundary, "", name);
    if (used.size > 0) {
      const attached = session.boundaryProps(
        instance.root,
        outer!,
        used,
        instance.scope,
        "root",
        instance.map,
      );
      instance = { ...instance, root: attached.root };
      props = Object.freeze(
        attached.attrs.map((attr) => {
          if (!Attr.is(attr)) throw new TemplateTableError("a boundary prop is not an attribute");
          return Object.freeze({ name: Attr.name(attr), value: issue(Attr.value(attr)) });
        }),
      );
    }
  } catch (error) {
    if (error instanceof Settled) return error.result;
    throw error;
  }
  const collision = session.collision(instance);
  if (collision !== undefined) return collision;
  const named = session.finish([
    { key: "root", use: 0, root: instance.root },
    ...instance.declarations,
  ]);
  const declaration = issue(named.roots[0]!);
  const mapped = instance.map.output({ key: "root", use: 0 });
  for (const row of instance.declarations) {
    const child = row.map.output({ key: row.key, use: row.use });
    mapped.nodeMap.push(...child.nodeMap);
    mapped.stateSites.push(...child.stateSites);
  }
  const places: Record<string, readonly TemplatePrintPlaceV1[]> = {};
  const decides = new Set<string>();
  const packaged = new Map(
    instance.imports.flatMap((row) =>
      row.source.kind === "package" && row.mode === "value"
        ? [[row.local, { specifier: row.source.specifier, imported: row.imported }] as const]
        : [],
    ),
  );
  const printed = (map: TemplatePathMap, address: string, root: NormNode) => {
    const rows = map.places(root, packaged, options.shownTextProps ?? {});
    if (rows.length > 0) places[address] = Object.freeze(rows);
    for (const slot of map.decided) decides.add(slot);
  };
  printed(instance.map, "root/0", declaration);
  const covered = session.uncovered.length === 0;
  const declarations = instance.declarations.map((row, index) =>
    Object.freeze({
      slot: row.slot,
      key: row.key,
      use: row.use,
      name: row.name,
      ...(row.path === undefined ? {} : { path: row.path }),
      declaration: issue(named.roots[index + 1]!),
    }),
  );
  instance.declarations.forEach((row, index) =>
    printed(row.map, `${row.key}/${row.use}`, declarations[index]!.declaration),
  );
  const fragments = [
    structural(declaration),
    ...declarations.map((row) => structural(row.declaration)),
  ];
  return Object.freeze({
    kind: "filled",
    covered,
    uncovered: Object.freeze([...session.uncovered]),
    combination: options.specialization === undefined ? "skipped" : "checked",
    name: instance.name,
    declaration,
    nodeMap: Object.freeze(mapped.nodeMap),
    stateSites: Object.freeze(mapped.stateSites),
    props,
    fills,
    declarations: Object.freeze(declarations),
    operand: covered
      ? issueTrustedNfOperandV1(fragments)
      : Object.freeze({ kind: "nf" as const, nodes: Object.freeze(fragments) }),
    imports: Object.freeze(sortedImports(instance.imports)),
    privateNames: named.privateNames,
    prints: Object.freeze({
      places: Object.freeze(places),
      decides: Object.freeze([...decides].sort()),
    }),
  });
}

/** Assign missing child keys deterministically; explicit keys are unique over the whole tree. */
export function keyedTemplateFillsV1(
  fills: Readonly<Record<string, TemplateFillValue>>,
  instanceKey: string,
  reservedKeys: ReadonlySet<string> = new Set(),
): Readonly<Record<string, TemplateFillValue>> {
  const keys = new Set<string>();
  const scan = (values: Readonly<Record<string, TemplateFillValue>>): void => {
    for (const value of Object.values(values)) {
      const children =
        value.kind === "child-template" ? [value] : value.kind === "child-list" ? value.items : [];
      for (const child of children) {
        if (child.key !== undefined) {
          if (!/^c:[a-z0-9]+$/u.test(child.key) || keys.has(child.key)) {
            throw new TemplateFillRequestError(
              `child key ${JSON.stringify(child.key)} is invalid or repeated`,
            );
          }
          keys.add(child.key);
        }
        scan(child.fills);
      }
    }
  };
  scan(fills);
  for (const key of reservedKeys) keys.add(key);
  const assign = (
    values: Readonly<Record<string, TemplateFillValue>>,
    path: readonly (string | number)[],
  ): Readonly<Record<string, TemplateFillValue>> =>
    Object.freeze(
      Object.fromEntries(
        Object.entries(values).map(([slot, value]) => {
          if (value.kind !== "child-template" && value.kind !== "child-list") return [slot, value];
          const child = (
            item: {
              readonly key?: string;
              readonly table: TemplateSlotTable;
              readonly fills: Readonly<Record<string, TemplateFillValue>>;
            },
            at: readonly (string | number)[],
          ) => {
            let key = item.key;
            for (let attempt = 0; key === undefined; attempt += 1) {
              const hex = hashCanonicalId(
                "b3:",
                new TextEncoder().encode(JSON.stringify([instanceKey, at, attempt])),
              ).slice(3, 11);
              let bits = Number.parseInt(hex, 16) >>> 2;
              let text = "";
              for (let index = 0; index < 6; index += 1) {
                text = "abcdefghijklmnopqrstuvwxyz234567"[bits & 31]! + text;
                bits >>>= 5;
              }
              const candidate = `c:${text}`;
              if (!keys.has(candidate)) {
                key = candidate;
                keys.add(key);
              }
            }
            return Object.freeze({ ...item, key, fills: assign(item.fills, at) });
          };
          return [
            slot,
            value.kind === "child-template"
              ? child(value, [...path, slot])
              : Object.freeze({
                  ...value,
                  items: Object.freeze(
                    value.items.map((item, index) => child(item, [...path, slot, index])),
                  ),
                }),
          ];
        }),
      ),
    );
  return assign(fills, []);
}

// ---------------------------------------------------------------------------
// Binding context

/** How the normalizer reads a binding. */
type BinderCategory =
  /** Ordinary `Ident` / `Member` reads. */
  | { readonly kind: "plain" }
  /** Annotated component parameter: `props.a` is `PropRead[a]`, bare `props` an `Ident`. */
  | { readonly kind: "props" }
  /** Destructured component alias: reads are `PropRead[key, …]`. */
  | { readonly kind: "prop-alias"; readonly key: string }
  /** `<For>` template binder: reads are `PropRead[binder, …]`. */
  | { readonly kind: "template" };

interface Binder {
  /** The name after renaming (equal to the original for unrenamed binders). */
  readonly renamed: string;
  readonly category: BinderCategory;
  readonly reassigned?: boolean;
  readonly read?: () => void;
}

/** Innermost-last lexical frames. */
type Frames = readonly ReadonlyMap<string, Binder>[];

function resolve(frames: Frames, name: string): Binder | undefined {
  for (let at = frames.length - 1; at >= 0; at -= 1) {
    const found = frames[at]!.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** What filling needs to know about one occurrence's position in the template. */
interface OccurrenceContext {
  readonly frames: Frames;
  /** The local binder whose entire initializer is this hole, before its hygienic rename. */
  readonly initializedBinder: Binder | undefined;
  /**
   * The hole is the initializer of `const x = …` (no annotation) in a component's root block, or of
   * the template declaration itself at module scope. An arrow fill there stays an `Arrow`, except a
   * `"use server"` arrow or a capitalized module arrow, which normalization verifies.
   */
  readonly constArrow: "component-body" | "module" | undefined;
  /** The hole is a JSX child of a `<For>`-like element (an arrow there is a template arrow). */
  readonly templateChild: boolean;
  /**
   * The hole lies inside an inline `"use server"` function. The parent's bindings are
   * client bindings there: reading one is a capture (KST_SERVER_FUNCTION_INVALID at normalization), which a covered
   * fill would skip, so such a slot never falls back to the parent's scope.
   */
  readonly server: boolean;
}

const pathKey = (path: Path): string => path.join(".");

function isTemplateControl(node: NodeLike | undefined): boolean {
  return (
    node !== undefined &&
    Element.is(node) &&
    platformSlotOf(Element.tag(node), "children")?.kind === "template"
  );
}

/**
 * Copy `root` renaming every binding declared inside it to its placeholder `rename(name, binder)`,
 * `binder` naming the declaration apart from every other binder of `name` (the root's own name to
 * `instanceName`), and record the binding context at each path in `occurrences`. `parameters`
 * are the placeholders of the bindings the root component's parameter binds.
 */
function renameTemplate(
  root: NormNode,
  rename: (name: string, binder: string) => string,
  instanceName: string,
  occurrences: ReadonlySet<string>,
  serverModule: boolean,
): {
  readonly root: Plain;
  readonly contexts: Map<string, OccurrenceContext>;
  readonly parameters: ReadonlySet<string>;
} {
  const parameters = new Set<string>();
  const contexts = new Map<string, OccurrenceContext>();
  /** Binder atom renames registered by a scope-opening ancestor, by absolute path. */
  const binderAtoms = new Map<string, Map<number, string>>();
  const bindingIdents = new Set<string>();
  const register = (path: Path, atomIndex: number, name: string, ident: boolean): void => {
    const key = pathKey(path);
    let atoms = binderAtoms.get(key);
    if (atoms === undefined) binderAtoms.set(key, (atoms = new Map()));
    atoms.set(atomIndex, name);
    if (ident) bindingIdents.add(key);
  };
  const reassigned = new Set<string>();
  // Runtime-analysis walker: names assigned or updated at runtime.
  const assignments = (current: NormNode): void => {
    const target = Assign.is(current)
      ? Assign.target(current)
      : Update.is(current)
        ? Update.target(current)
        : undefined;
    if (target !== undefined) for (const name of identifiers(target)) reassigned.add(name);
    forEachRuntimeChild(current, assignments);
  };
  assignments(root);
  // The binder atom of a declared `Ident` is its name, atom 0 (the lexical-scope oracle's `atomIndex`).
  if (VarDecl.is(root) && Ident.is(VarDecl.target(root)))
    register([VarDecl.slots.target], 0, instanceName, true);

  const renamedOf = (node: NormNode, path: Path, occurrence: LexicalBindingOccurrence): string => {
    if (path.length === 0 && occurrence.occurrencePath.length === 0) return instanceName;
    const target = nodeAtPath(node, occurrence.occurrencePath);
    // Type aliases are read from type text, which renaming does not rewrite.
    if (target?.kind === "TypeAliasDecl" || target?.kind === "InterfaceDecl")
      return occurrence.name;
    return rename(
      occurrence.name,
      `${pathKey([...path, ...occurrence.occurrencePath])}#${occurrence.atomIndex ?? 0}`,
    );
  };
  const categoryOf = (
    node: NormNode,
    parent: NormNode | undefined,
    occurrence: LexicalBindingOccurrence,
  ): BinderCategory => {
    const params =
      ComponentDecl.is(node) && occurrence.occurrencePath.length === 1
        ? ComponentDecl.params(node)
        : undefined;
    if (params !== undefined) {
      if (ComponentPropsParam.is(params)) return { kind: "props" };
      if (!ComponentParams.is(params))
        throw new TemplateTableError("a component parameter has no recognized form");
      for (let index = 0; index < ComponentParams.bindingCount(params); index += 1) {
        if (ComponentParams.bindingLocal(params, index) === occurrence.name) {
          return { kind: "prop-alias", key: ComponentParams.bindingProp(params, index) };
        }
      }
      throw new TemplateTableError(`component parameter ${occurrence.name} is not destructured`);
    }
    if (
      node.kind === "Arrow" &&
      occurrence.bindingKind === "parameter" &&
      isTemplateControl(parent)
    ) {
      return { kind: "template" };
    }
    return { kind: "plain" };
  };

  // A scope walker: each type-edge child goes to the type walker (`renamedTypeEdge`).
  const renameWalk = (
    node: NormNode,
    path: Path,
    frames: Frames,
    parent: NormNode | undefined,
    grand: NormNode | undefined,
  ): Plain => {
    const key = pathKey(path);
    if (occurrences.has(key)) {
      const index = path.at(-1)!;
      const declaration =
        parent !== undefined && VarDecl.is(parent) && index === VarDecl.slots.init
          ? parent
          : undefined;
      const declared = declaration === undefined ? undefined : VarDecl.target(declaration);
      const declaredName =
        declared !== undefined && Ident.is(declared) ? Ident.name(declared) : undefined;
      contexts.set(key, {
        frames,
        initializedBinder: declaredName === undefined ? undefined : resolve(frames, declaredName),
        constArrow: !(
          declaration !== undefined &&
          declaredName !== undefined &&
          VarDecl.declKind(declaration) === "const" &&
          VarDecl.type(declaration) === undefined
        )
          ? undefined
          : path.length === 1
            ? "module"
            : grand?.kind === "Block" &&
                path.length >= 3 &&
                isComponentRootBlock(root, path.slice(0, -2))
              ? "component-body"
              : undefined,
        templateChild: isTemplateControl(parent),
        server:
          serverModule ||
          path.some((_index, depth) => {
            const ancestor = nodeAtPath(root, path.slice(0, depth));
            return (
              ancestor !== undefined &&
              (InlineServerFunction.is(ancestor) || InlineServerCallableDecl.is(ancestor))
            );
          }),
      });
    }
    // Binder renames land at the atom indexes the lexical-scope oracle reports, so the copy is whole.
    const atoms = [...node.atoms];
    const lists = mapChildren(node, (_child, index) =>
      lexicalBindingOccurrencesForChild(node, index),
    );
    const childFrames: ReadonlyMap<string, Binder>[] = [];
    const seen = new Map<readonly LexicalBindingOccurrence[], ReadonlyMap<string, Binder>>();
    for (const list of lists) {
      let frame = seen.get(list);
      if (frame === undefined) {
        const entries = new Map<string, Binder>();
        for (const occurrence of list) {
          const renamed = renamedOf(node, path, occurrence);
          const target = nodeAtPath(node, occurrence.occurrencePath)!;
          const atomIndex = occurrence.atomIndex ?? 0;
          if (occurrence.occurrencePath.length === 0) atoms[atomIndex] = renamed;
          else
            register(
              [...path, ...occurrence.occurrencePath],
              atomIndex,
              renamed,
              target.kind === "Ident",
            );
          const category = categoryOf(node, parent, occurrence);
          if (category.kind === "props" || category.kind === "prop-alias") parameters.add(renamed);
          entries.set(occurrence.name, {
            renamed,
            category,
            reassigned: reassigned.has(occurrence.name),
          });
        }
        seen.set(list, (frame = entries));
      }
      childFrames.push(frame);
    }
    for (const [atomIndex, renamed] of binderAtoms.get(key) ?? []) atoms[atomIndex] = renamed;
    if (Ident.is(node) && !bindingIdents.has(key)) {
      const binder = resolve(frames, Ident.name(node));
      if (binder !== undefined) atoms[0] = binder.renamed;
    } else if (Element.is(node)) {
      // The tag is atom 0 in both layouts.
      const tag = Element.tag(node);
      const head = tagBindingRoot(tag);
      const binder = head === undefined ? undefined : resolve(frames, head);
      if (binder !== undefined) atoms[0] = `${binder.renamed}${tag.slice(head!.length)}`;
    } else if (PropRead.is(node)) {
      const binder = resolve(frames, PropRead.root(node));
      // The root is atom 0 of a PropRead.
      if (binder?.category.kind === "template") atoms[0] = binder.renamed;
    }
    const children = mapChildren(node, (child, index) => {
      const scopes = childFrames[index]!.size === 0 ? frames : [...frames, childFrames[index]!];
      return isTypeEdgeChild(node, index)
        ? renamedTypeEdge(node, index, scopes, true)
        : renameWalk(child, [...path, index], scopes, node, parent);
    });
    return plainOf(node, atoms, children);
  };
  return { root: renameWalk(root, [], [], undefined, undefined), contexts, parameters };
}

/**
 * The type-edge child `index` of `node` with each free value name its types use (`typeof x`,
 * `[KEY]`) renamed as its binder in `scopes` is. Only a plain renamed binder has a value name to
 * read in a type; type references keep their spelling. `copy` copies every node without ids;
 * otherwise an unchanged subtree is the same node.
 */
function renamedTypeEdge(node: Plain, index: number, scopes: Frames, copy: boolean): Plain {
  return mapTypeNames<Plain>(
    node,
    index,
    (use) => {
      if (use.namespace !== "value" || use.boundBy !== undefined) return undefined;
      const binder = resolve(scopes, use.name);
      return binder?.category.kind === "plain" && binder.renamed !== use.name
        ? binder.renamed
        : undefined;
    },
    (current, children, renamed) =>
      !copy &&
      renamed === undefined &&
      children.every((child, at) => child === childAt(current, at))
        ? current
        : renamed === undefined
          ? withChildren(current, children)
          : { ...withChildren(current, children), atoms: renamed },
  );
}

function isComponentRootBlock(root: NormNode, blockPath: Path): boolean {
  const block = nodeAtPath(root, blockPath);
  const owner = nodeAtPath(root, blockPath.slice(0, -1));
  return block?.kind === "Block" && owner?.kind === "ComponentDecl" && blockPath.length >= 1;
}

function plainOf(node: Plain, atoms: readonly string[], children: readonly Plain[]): Plain {
  return {
    kind: node.kind,
    atoms,
    children,
    ...(node.exported === true ? { exported: true as const } : {}),
    ...(node.defaultExport === true ? { defaultExport: true as const } : {}),
  };
}

/** Resolve literal nullish defaults after filling, preserving the selected branch's evaluation. */
function foldNullishDefaults(
  root: Plain,
  globalUndefined: boolean,
  tracking: TemplatePathMap,
): Plain {
  // A runtime rewriter: type-edge children stay as they are.
  const fold = (current: Plain, path: Path): Plain => {
    const children = mapChildren(current, (child, index) =>
      isTypeEdgeChild(current, index) ? child : fold(child, [...path, index]),
    );
    if (Logical.is(current) && Logical.op(current) === "??") {
      const left = children[Logical.slots.left];
      const right = children[Logical.slots.right];
      if (
        left !== undefined &&
        (left.kind === "NullLit" ||
          (globalUndefined && Ident.is(left) && Ident.name(left) === "undefined"))
      ) {
        tracking.unwrap(path, [...path, Logical.slots.right]);
        return right!;
      }
      if (
        left?.kind === "StrLit" ||
        left?.kind === "NumLit" ||
        left?.kind === "BoolLit" ||
        left?.kind === "ObjectLit" ||
        left?.kind === "ArrayLit" ||
        // An asserted literal fill (`[…] as T`, `"x" as string`) is just as non-nullish.
        (left !== undefined &&
          AsExpr.is(left) &&
          (["ObjectLit", "ArrayLit"].includes(AsExpr.operand(left).kind) ||
            isScalarLiteral(AsExpr.operand(left) as Plain))) ||
        (left !== undefined &&
          Unary.is(left) &&
          ["-", "+"].includes(Unary.op(left)) &&
          Unary.operand(left).kind === "NumLit")
      ) {
        tracking.unwrap(path, [...path, Logical.slots.left]);
        return left;
      }
    }
    if (Logical.is(current) && Logical.op(current) === "&&") {
      // An unfilled optional slot guarding its element (`hole("description") && <p>…</p>`). An
      // empty string keeps itself too: TypeScript refuses `"" && …` as always falsy (TS2873).
      const left = children[Logical.slots.left];
      const falsy =
        left !== undefined &&
        (left.kind === "NullLit" ||
          (StrLit.is(left) && StrLit.value(left) === "") ||
          (BoolLit.is(left) && BoolLit.value(left) === "false") ||
          (globalUndefined && Ident.is(left) && Ident.name(left) === "undefined"));
      const truthy =
        left !== undefined &&
        ((StrLit.is(left) && StrLit.value(left) !== "") ||
          (BoolLit.is(left) && BoolLit.value(left) === "true"));
      if (falsy || truthy) {
        const kept = falsy ? Logical.slots.left : Logical.slots.right;
        tracking.unwrap(path, [...path, kept]);
        return children[kept]!;
      }
    }
    // A JSX child that folded to `undefined` renders nothing: it is removed, unless JSX text on both
    // sides would then be adjacent, which normal form never has (`prepare` refuses an optional
    // child hole there for the same reason).
    const first = current.kind === "Element" ? 3 : current.kind === "Fragment" ? 0 : undefined;
    if (first !== undefined && globalUndefined) {
      for (let index = children.length - 1; index >= first; index -= 1) {
        const child = children[index]!;
        if (
          Ident.is(child) &&
          Ident.name(child) === "undefined" &&
          child !== childAt(current, index) &&
          !(children[index - 1]?.kind === "JsxText" && children[index + 1]?.kind === "JsxText")
        ) {
          tracking.splice(path, index, 1, 0);
          children.splice(index, 1);
        }
      }
    }
    if (
      children.length === childCount(current) &&
      children.every((child, index) => child === childAt(current, index))
    )
      return current;
    return withChildren(current, children);
  };
  return fold(root, []);
}

/**
 * Removes each import row only code the fill folded away read: a local a `removed` node reads
 * that neither `after` nor a declared child reads. A row no code read by name stays (a collection
 * marker).
 */
function dropUnreadImports(
  removed: readonly Plain[],
  after: Plain,
  declarations: Instance["declarations"],
  imports: TemplateFillImport[],
): void {
  const locals = new Set(imports.map((row) => row.local));
  const gone = new Set<string>();
  for (const node of removed)
    for (const name of readSites(node, (name) => locals.has(name)).keys()) gone.add(name);
  for (const root of [after, ...declarations.map((row) => row.root)]) {
    if (gone.size === 0) break;
    for (const name of readSites(root, (name) => gone.has(name)).keys()) gone.delete(name);
  }
  for (let at = imports.length - 1; at >= 0; at -= 1)
    if (gone.has(imports[at]!.local)) imports.splice(at, 1);
}

/**
 * A non-empty string literal among an element's or fragment's children becomes JSX text, as a reader
 * writes it: a filled or defaulted label prints `Create`, not `{"Create"}`. Solid renders both alike.
 * Beside other JSX text it stays an expression: adjacent text nodes have no printed form.
 */
function textStringChildren(root: Plain): Plain {
  const convert = (current: Plain): Plain => {
    const children = mapChildren(current, (child, index) =>
      isTypeEdgeChild(current, index) ? child : convert(child),
    );
    const first = current.kind === "Element" ? 3 : current.kind === "Fragment" ? 0 : undefined;
    const text = (index: number): boolean =>
      first !== undefined && index >= first && children[index]?.kind === "JsxText";
    const next =
      first === undefined
        ? children
        : children.map((child, index) =>
            index >= first &&
            StrLit.is(child) &&
            StrLit.value(child) !== "" &&
            !text(index - 1) &&
            !text(index + 1)
              ? node("JsxText", [StrLit.value(child)])
              : child,
          );
    if (next.every((child, index) => child === childAt(current, index))) return current;
    return withChildren(current, next);
  };
  return convert(root);
}

/**
 * The type node a fact declares, as the normalizer lowers its printed form (`printTypeFact`): a
 * union fact flattens into one union, and an opaque fact is the type node it was read from.
 * Undefined for an opaque fact without one (a schema fact, never a scope binding's).
 */
function typeNodeOfFact(fact: TypeFact): Plain | undefined {
  switch (fact.kind) {
    case "string":
    case "number":
    case "boolean":
      return node("TypeKeyword", [fact.kind]);
    case "date":
      return node("TypeRef", ["Date"]);
    case "literal-union":
    case "nullable":
    case "optional": {
      const members = unionMembersOfFact(fact);
      if (members === undefined) return undefined;
      return members.length === 1 ? members[0] : node("UnionType", [], members);
    }
    case "object": {
      const members: Plain[] = [];
      for (const [key, member] of Object.entries(fact.members)) {
        const signature = propertySignature(key, member);
        if (signature === undefined) return undefined;
        members.push(signature);
      }
      return node("ObjectType", [], members);
    }
    case "opaque":
      return fact.type === undefined ? undefined : structural(fact.type as Plain);
  }
}

/** The union members a fact prints as: `"a" | "b"`, `T | null`, `T | undefined`, or the type itself. */
function unionMembersOfFact(fact: TypeFact): Plain[] | undefined {
  switch (fact.kind) {
    case "literal-union":
      return fact.values.map((value) =>
        typeof value === "string"
          ? node("LiteralType", ["string", value])
          : node("LiteralType", ["number", String(value)]),
      );
    case "nullable":
    case "optional": {
      const inner = unionMembersOfFact(fact.inner);
      return inner === undefined
        ? undefined
        : [...inner, node("TypeKeyword", [fact.kind === "nullable" ? "null" : "undefined"])];
    }
    default: {
      const type = typeNodeOfFact(fact);
      return type === undefined ? undefined : [type];
    }
  }
}

/** `key: T` or `key?: T` for an optional fact, as `printTypeFact` prints an object member. */
function propertySignature(key: string, fact: TypeFact): Plain | undefined {
  const optional = fact.kind === "optional";
  const type = typeNodeOfFact(optional ? fact.inner : fact);
  return type === undefined
    ? undefined
    : node("PropertySig", optional ? [key, "optional"] : [key], [type]);
}

/** Structural copy without ids (a structural walker: every child). */
function structural(node: Plain): Plain {
  return withChildren(node, mapChildren(node, structural));
}

/** `literal` (`literalNode`'s output) with the value at the JSON `path` replaced. */
function replaceLiteralMember(
  literal: Plain,
  path: readonly (string | number)[],
  replacement: Plain,
): Plain {
  if (path.length === 0) return replacement;
  const [step, ...rest] = path;
  return withChildren(
    literal,
    mapChildren(literal, (child, index) =>
      typeof step === "number"
        ? index === step
          ? replaceLiteralMember(child, rest, replacement)
          : child
        : Prop.is(child) && Prop.key(child) === step
          ? withChildren(child, [replaceLiteralMember(Prop.value(child), rest, replacement)])
          : child,
    ),
  );
}

const node = (
  kind: Plain["kind"],
  atoms: readonly string[] = [],
  children: readonly Plain[] = [],
): Plain => ({ kind, atoms, children });

// ---------------------------------------------------------------------------
// Canonical references and expressions

/** Canonical read of `binder` followed by `path`. */
function reference(binder: Binder, path: readonly string[]): Plain {
  binder.read?.();
  switch (binder.category.kind) {
    case "props":
      return path.length === 0 ? node("Ident", [binder.renamed]) : node("PropRead", path);
    case "prop-alias":
      return node("PropRead", [binder.category.key, ...path]);
    case "template":
      return node("PropRead", [binder.renamed, ...path]);
    case "plain":
      return path.reduce(
        (object, member) => node("Member", [member], [object]),
        node("Ident", [binder.renamed]),
      );
  }
}

/** The member path below a maximal `Member` chain and its root. */
function chainOf(expr: Plain): { readonly root: Plain; readonly path: string[] } {
  const path: string[] = [];
  let current = expr;
  while (Member.is(current)) {
    path.unshift(Member.name(current));
    current = Member.object(current);
  }
  return { root: current, path };
}

/**
 * Rewrite an expression fill into its canonical form at the slot: free reads of slot bindings
 * become their renamed canonical reads; bindings the expression declares shadow them and keep their
 * names (`frames` start with the slot's bindings).
 */
// A scope walker: each type-edge child goes to the type walker (`renamedTypeEdge`).
function canonicalExpression(expr: Plain, frames: Frames, templateArrow: boolean): Plain {
  const rewrite = (current: Plain, scopes: Frames, binding: boolean, arrowRoot: boolean): Plain => {
    if (Member.is(current) || Ident.is(current)) {
      if (Ident.is(current) && binding) return current;
      const { root, path } = chainOf(current);
      if (Ident.is(root)) {
        const binder = resolve(scopes, Ident.name(root));
        if (binder !== undefined) return reference(binder, path);
        return path.reduce<Plain>((object, member) => node("Member", [member], [object]), root);
      }
      const object = rewrite(root, scopes, false, false);
      if (PropRead.is(object))
        return node("PropRead", [PropRead.root(object), ...PropRead.path(object), ...path]);
      return path.reduce((inner, member) => node("Member", [member], [inner]), object);
    }
    if (ComponentParams.is(current) || ComponentPropsParam.is(current)) return current;
    const children = mapChildren(current, (child, index) => {
      const opened = lexicalBindingsForChild(current as never, index);
      const inner =
        opened.size === 0
          ? scopes
          : [
              ...scopes,
              new Map(
                [...opened].map((name): [string, Binder] => [
                  name,
                  {
                    renamed: name,
                    category:
                      arrowRoot && current.kind === "Arrow"
                        ? { kind: "template" }
                        : { kind: "plain" },
                  },
                ]),
              ),
            ];
      if (isTypeEdgeChild(current, index)) return renamedTypeEdge(current, index, inner, false);
      const bindingChild =
        (VarDecl.is(current) && index === VarDecl.slots.target) ||
        (ForOf.is(current) && index === ForOf.slots.target);
      if (ParamList.is(current)) return walkParam(child, inner);
      return rewrite(child, inner, bindingChild, false);
    });
    return withChildren(current, children);
  };
  /** Only a parameter's default reads bindings; its annotation and pattern are kept. */
  const walkParam = (param: Plain, scopes: Frames): Plain => {
    if (PatternParam.is(param)) {
      const value = PatternParam.default(param);
      return value === undefined
        ? param
        : replaceAt(param, [PatternParam.slots.default], rewrite(value, scopes, false, false));
    }
    if (Param.is(param)) {
      const value = Param.default(param);
      return value === undefined
        ? param
        : replaceAt(param, [Param.slots.default], rewrite(value, scopes, false, false));
    }
    return param;
  };
  return rewrite(expr, frames, false, templateArrow);
}

/** The fact is `Date`, possibly nullable or optional: a string literal fill is a date literal. */
function isDateFact(fact: TypeFact): boolean {
  return fact.kind === "nullable" || fact.kind === "optional"
    ? isDateFact(fact.inner)
    : fact.kind === "date";
}

/**
 * Grammar membership already bounds expression shapes and visible names. Validate that NF directly,
 * including the numeric spelling the normalizer uses, before issuing a covered fragment.
 * Slot-specific PropRead and const-arrow rules are applied separately at placement.
 */
function canonicalGrammarExpression(expr: Plain): boolean {
  try {
    validateNode(issue(expr));
    // Structural walker: every node of the fill is checked.
    const canonical = (current: Plain): boolean => {
      if (Member.is(current) && !isIdentAtom(Member.name(current) ?? "")) return false;
      if (NumLit.is(current)) {
        const atom = NumLit.value(current);
        const value = Number(atom);
        if (!Number.isFinite(value) || value < 0 || String(value) !== atom) return false;
      }
      return !someChild(current, (child) => !canonical(child));
    };
    return canonical(expr);
  } catch {
    return false;
  }
}

/** Words that cannot name a parameter in a strict-mode module. */
const NOT_PARAMETERS: ReadonlySet<string> = new Set([
  "arguments",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "eval",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "package",
  "private",
  "protected",
  "public",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

/** Why expression text whose server function reads `captures` from outside it does not lower. */
function expressionServerCaptureReason(captures: readonly string[]): string {
  const one = captures.length === 1;
  return (
    `a server function ("use server") in an expression fill can read only its own parameters, its own locals, and globals; this one reads ${captures.join(", ")}. ` +
    `To call an import such as ${captures[0]}, leave this slot's fill out of this write, and once the instance is saved add the server function with its import by source_edit in the instance's module, beside the code the slot fills; a later instance.update keeps that edit unless it changes the same code. ` +
    `If ${one ? `${captures[0]} is a name the fill defines or receives as a parameter, pass it to the server function as an argument` : "those are names the fill defines or receives as parameters, pass them to the server function as arguments"} instead`
  );
}

/**
 * Lower a newly authored TSX expression to the grammar-form NF `fillTemplate` takes:
 * the text is the returned value of a plain function
 * whose parameters are its free names, and the normalized return value is the fill. Every
 * identifier-like token of the text that is not a known global becomes a parameter, so a name the
 * slot does not offer still lowers and `fillTemplate` refuses it (KST_TEMPLATE_FILL_SCOPE_MISMATCH) naming the binding;
 * unused parameters do not change the expression's NF. Refuses (with the normalizer's reason) text
 * that does not parse, or that is not exactly one expression (`1); f(); (2`). A server function in
 * the text that reads a name from outside it refuses naming the source edit that adds such code
 * (`expressionServerCaptureReason`): an import it calls is a wrapper parameter here.
 */
export function lowerTemplateExpressionSourceV1(
  source: string,
): { readonly ok: true; readonly nf: NormNode } | { readonly ok: false; readonly reason: string } {
  if (source.trim() === "") return { ok: false, reason: "the expression is empty" };
  const names = [...new Set(source.match(/[A-Za-z_$][A-Za-z0-9_$]*/gu) ?? [])]
    .filter((name) => !NOT_PARAMETERS.has(name) && !isKnownGlobal(name) && name !== "undefined")
    .sort();
  const path = "host-fill-source.tsx";
  let module: NormNode;
  try {
    module = normalizeProjectModulesSync(
      [
        {
          path,
          source: `function karstFillSource(${names.join(", ")}) {\n  return (\n${source}\n  );\n}\n`,
        },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1 },
    ).files[0]!.nf;
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    // Every free name is a parameter of the wrapper, so a server function in the text reads only
    // its own parameters, its locals and globals: an import of the destination module it calls
    // (`findById`) is a captured client binding here.
    const params = (error as { readonly repair?: { readonly params?: Record<string, unknown> } })
      .repair?.params;
    if (
      code === "KST_SERVER_FUNCTION_INVALID" &&
      params?.reason === "enclosing-capture" &&
      Array.isArray(params.captures)
    )
      return {
        ok: false,
        reason: expressionServerCaptureReason(params.captures as readonly string[]),
      };
    return {
      ok: false,
      reason: `the expression does not normalize${typeof code === "string" ? ` (${code})` : ""}: ${String((error as Error).message ?? error).split("\n")[0]}`,
    };
  }
  const only =
    Module.is(module) && Module.statementCount(module) === 1
      ? Module.statement(module, 0)
      : undefined;
  const block = only !== undefined && FuncDecl.is(only) ? FuncDecl.body(only) : undefined;
  const statement =
    block !== undefined && Block.statementCount(block) === 1
      ? Block.statement(block, 0)
      : undefined;
  const value =
    statement !== undefined && Return.is(statement) ? Return.value(statement) : undefined;
  return value === undefined
    ? { ok: false, reason: "the text is not exactly one expression" }
    : { ok: true, nf: value };
}

// ---------------------------------------------------------------------------
// Filling

class Settled extends Error {
  constructor(readonly result: HeldTemplate | TemplateFillRefusal) {
    super(result.kind);
  }
}

interface Instance {
  readonly name: string;
  readonly root: Plain;
  readonly map: TemplatePathMap;
  readonly imports: TemplateFillImport[];
  readonly scope: PrivateScope;
  readonly declarations: {
    readonly slot: string;
    readonly key: string;
    readonly use: number;
    readonly name: string;
    readonly path?: string;
    readonly root: Plain;
    readonly map: TemplatePathMap;
  }[];
}

/** One filled template's private bindings, spelled by placeholders until `FillSession.finish` names them. */
class PrivateScope {
  /** The member whose declaration holds this template's code: itself for the root and a declared child. */
  readonly declaration: PrivateScope;
  /** Each template binder, in pre-order, by its declaration (`renameTemplate`): its name and placeholder. */
  readonly locals = new Map<string, { readonly name: string; readonly placeholder: string }>();
  /** The placeholders of the root component's own parameter bindings, which `PropRead`s print through. */
  readonly parameters = new Set<string>();
  /** Each filled occurrence: this template's binders there, and the nodes placed. */
  readonly contents: { readonly frames: Frames; readonly nodes: readonly Plain[] }[] = [];
  /** The placeholder of the props parameter filling added to this declaration. */
  parameter: string | undefined;

  constructor(
    readonly address: TemplateMemberAddressV1,
    declaration?: PrivateScope,
  ) {
    this.declaration = declaration ?? this;
  }
}

/** Bindings a child template may bind through its scope slots: the parent's, renamed. */
/** A parent binding: its fact, and whether its template may name another `Date` (`templateShadowsDateV1`). */
type OuterScope = ReadonlyMap<
  string,
  Binder & { readonly fact: TypeFact; readonly dateShadowed: boolean }
>;

/** Typed bindings visible at an exact placement occurrence; lexical lookup owns shadowing. */
function placementScope(site: NonNullable<TemplateFillOptions["site"]>): OuterScope {
  const { module: file, occurrence } = site;
  const module = file.nf;
  const chain = scopeChainAtV1(module, occurrence);
  const names = new Set(moduleBindingsV1(module).keys());
  for (let depth = 0; depth < occurrence.length; depth += 1) {
    const owner = nodeAtPath(module, occurrence.slice(0, depth))!;
    for (const binding of lexicalBindingOccurrencesForChild(owner, occurrence[depth]!))
      names.add(binding.name);
  }
  let dateShadowed = moduleBindingsV1(module).has("Date");
  const dateNames = (current: NormNode): void => {
    if (ImportDecl.is(current)) {
      for (let index = 0; index < ImportDecl.bindingCount(current); index += 1)
        dateShadowed ||= ImportDecl.bindingLocal(current, index) === "Date";
    }
    if (NamespaceImportDecl.is(current))
      dateShadowed ||= NamespaceImportDecl.local(current) === "Date";
    dateShadowed ||=
      (TypeAliasDecl.is(current) && TypeAliasDecl.name(current) === "Date") ||
      (InterfaceDecl.is(current) && InterfaceDecl.name(current) === "Date") ||
      (TypeParam.is(current) && TypeParam.name(current) === "Date");
    forEachChild(current, dateNames);
  };
  dateNames(module);
  const reassigned = new Set<string>();
  const assignments = (current: NormNode): void => {
    const target = Assign.is(current)
      ? Assign.target(current)
      : Update.is(current)
        ? Update.target(current)
        : undefined;
    if (target !== undefined) for (const name of identifiers(target)) reassigned.add(name);
    forEachRuntimeChild(current, assignments);
  };
  assignments(module);
  const outer = new Map<
    string,
    Binder & { readonly fact: TypeFact; readonly dateShadowed: boolean }
  >();
  const spell = (target: Parameters<typeof importTargetSpecifier>[0]) =>
    importTargetSpecifier(
      target,
      file.path,
      new Set([file.path, ...file.imports.map((row) => row.specifier)]),
    );
  for (const name of names) {
    const binding = chain.lookup(name);
    if (binding === undefined || binding.kind === "import") continue;
    const binderPath = bindingPathV1(binding);
    const binder = nodeAtPath(module, binderPath)!;
    const scope = nodeAtPath(module, binding.scope)!;
    let annotation: NormNode | undefined;
    let fact: TypeFact | undefined;
    let category: BinderCategory = { kind: "plain" };
    if (ComponentDecl.is(scope)) {
      const params = ComponentDecl.params(scope);
      annotation =
        params !== undefined && ComponentPropsParam.is(params)
          ? ComponentPropsParam.type(params)
          : params !== undefined && ComponentParams.is(params)
            ? ComponentParams.type(params)
            : undefined;
      if (params !== undefined && ComponentPropsParam.is(params)) category = { kind: "props" };
      else if (params !== undefined && ComponentParams.is(params)) {
        for (let index = 0; index < ComponentParams.bindingCount(params); index += 1) {
          if (ComponentParams.bindingLocal(params, index) === name)
            category = { kind: "prop-alias", key: ComponentParams.bindingProp(params, index) };
        }
      }
    } else if (Param.is(binder)) {
      annotation = Param.type(binder);
      const parent = nodeAtPath(module, binding.scope.slice(0, -1));
      if (Arrow.is(scope) && isTemplateControl(parent)) category = { kind: "template" };
    } else if (Ident.is(binder)) {
      const declarationPath = binderPath.slice(0, -1);
      const declaration = nodeAtPath(module, declarationPath);
      if (declaration !== undefined && VarDecl.is(declaration)) {
        const statement = declarationPath.at(-1)!;
        const atDepth = declarationPath.length - 1;
        if (
          occurrence.slice(0, atDepth).every((value, index) => value === declarationPath[index]) &&
          statement >= occurrence[atDepth]!
        )
          continue;
        annotation = VarDecl.type(declaration);
      }
    }
    if (annotation !== undefined)
      fact = templateTypeFacts(
        TypeAnn.is(annotation) ? TypeAnn.type(annotation) : annotation,
        dateShadowed,
        spell,
      ).fact;
    if (category.kind === "prop-alias")
      fact = fact?.kind === "object" ? fact.members[category.key] : undefined;
    if (fact === undefined) continue;
    outer.set(name, {
      renamed: name,
      category,
      fact,
      dateShadowed,
      reassigned: reassigned.has(name),
    });
  }
  return outer;
}

type Replacement =
  | {
      readonly kind: "instance-key";
      readonly occurrence: TemplateSlotOccurrence;
      readonly value: string;
    }
  | {
      readonly kind: "optional-member";
      readonly occurrence: TemplateSlotOccurrence;
      readonly enabled: boolean;
    }
  | { readonly kind: "drop"; readonly occurrence: TemplateSlotOccurrence }
  | {
      readonly kind: "nodes";
      readonly occurrence: TemplateSlotOccurrence;
      readonly nodes: readonly Plain[];
    }
  | { readonly kind: "node"; readonly occurrence: TemplateSlotOccurrence; readonly node: Plain };

/** Lexicographic order of child-index paths, document order. */
function comparePaths(left: Path, right: Path): number {
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.length - right.length;
}

function importKey(row: TemplateFillImport): string {
  const source =
    row.source.kind === "project" ? `p:${row.source.path}` : `k:${row.source.specifier}`;
  return [source, row.imported, row.local, row.mode].join("\0");
}

function sortedImports(rows: readonly TemplateFillImport[]): TemplateFillImport[] {
  const byKey = new Map(rows.map((row) => [importKey(row), row]));
  return [...byKey.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, row]) => row);
}

const PROJECT_PATH = /\.(?:ts|tsx)$/u;

class FillSession {
  readonly uncovered: TemplateUncoveredFill[] = [];
  readonly knownPaths: ReadonlySet<string>;
  /** Names bound anywhere in `options.destination`, read on the first icon. */
  destinationNames: ReadonlySet<string> | undefined;
  /**
   * Every identifier-like token of the pre-rename fragment: all atoms (split on non-identifier
   * characters, so type text and member names count) of every template and child template, every
   * fill's names, and every import local. A conservative superset of the names the fragment reads
   * unrenamed: no introduced name may be one of them.
   */
  readonly tokens = new Set<string>();
  /** Every import local of the fill tree's templates, which no private binder takes (header, "Naming"). */
  readonly importLocals = new Set<string>();
  /** Module declaration names this fill introduced, with the declaration each names. */
  readonly introduced = new Map<string, string[]>();
  /** Every filled template in pre-order, a parent before its children. */
  readonly scopes: PrivateScope[] = [];
  /** Each placeholder with its scope and template binding name (`TEMPLATE_PROPS_PARAMETER_V1` for a props parameter). */
  readonly placeholders = new Map<
    string,
    { readonly scope: PrivateScope; readonly name: string }
  >();
  /**
   * Each binder placeholder around a read the fold renamed, with the placeholders those reads now
   * spell (`foldTemplateDecisions`): `finish` keeps it off their final names.
   */
  readonly captures = new Map<string, Set<string>>();
  /** Every atom `scanTokens` read, which `chooseFence` keeps the fence out of. */
  readonly atomTexts = new Set<string>();
  /** `$<n>$`, which no name or literal of the fill tree contains: every placeholder and nothing else does. */
  fence = "";
  readonly names: Set<string>;
  /** The names of retained declared members (`memberNames`), which a new member's name never takes. */
  readonly retainedMembers: ReadonlySet<string>;
  readonly childUses = new Map<string, TemplateMemberAddressV1>();
  readonly childMaps = new Map<
    Plain,
    {
      readonly map?: TemplatePathMap;
      readonly from?: Path;
      readonly origin: TemplateMemberAddressV1;
    }
  >();

  /** Assign uses over the complete keyed tree, before optional branches remove occurrences. */
  assignChildUses(
    table: TemplateSlotTable,
    fills: Readonly<Record<string, TemplateFillValue>>,
    origin: TemplateMemberAddressV1,
    counts = new Map<string, number>(),
  ): void {
    const occurrences = table.slots
      .flatMap((slot) => slot.occurrences.map((occurrence) => ({ slot, occurrence })))
      .sort((left, right) => comparePaths(left.occurrence.path, right.occurrence.path));
    for (const { slot, occurrence } of occurrences) {
      const value = fills[slot.id];
      const children =
        value?.kind === "child-template"
          ? [value]
          : value?.kind === "child-list"
            ? value.items
            : [];
      for (const child of [...children].sort((left, right) =>
        left.key! < right.key! ? -1 : left.key! > right.key! ? 1 : 0,
      )) {
        const key = child.key!;
        const use = counts.get(key) ?? 0;
        counts.set(key, use + 1);
        const address = { key, use };
        this.childUses.set(this.childUseKey(origin, occurrence.path, key), address);
        this.assignChildUses(child.table, child.fills, address, counts);
      }
    }
  }

  childUseKey(origin: TemplateMemberAddressV1, path: Path, key: string): string {
    return JSON.stringify([origin.key, origin.use, path, key]);
  }

  constructor(readonly options: TemplateFillOptions) {
    this.knownPaths = new Set((options.modules ?? []).map((file) => file.path));
    this.names = new Set(options.reservedNames);
    this.retainedMembers = new Set((options.memberNames ?? []).map((member) => member.name));
  }

  refuse(result: TemplateFillRefusal | HeldTemplate): never {
    throw new Settled(result);
  }

  introduce(name: string, origin: string): void {
    const origins = this.introduced.get(name);
    if (origins === undefined) this.introduced.set(name, [origin]);
    else if (!origins.includes(origin)) origins.push(origin);
  }

  /**
   * KST_EDIT_OPERATION_REFUSED `name-collision` when a module declaration name is a token of the fragment (an import
   * local or the global `Date` recorded after allocation, or a token a retained member name equals),
   * or two declarations of the fill share a name. Allocated names avoid both, so only a name the
   * caller fixed can collide.
   */
  collision(instance: Instance): TemplateFillRefusal | undefined {
    for (const row of instance.imports) this.token(row.local);
    for (const [name, origins] of this.introduced) {
      if (this.tokens.has(name) || origins.length > 1) {
        return {
          kind: "refused",
          code: "KST_EDIT_OPERATION_REFUSED",
          reason: "name-collision",
          name,
        };
      }
    }
    return undefined;
  }

  /**
   * Allocate once against the whole fill tree and the target module. Explicit names never change;
   * a derived one also passes every retained member name.
   */
  allocateName(base: string, explicit = false): string {
    const blocked = (name: string): boolean =>
      this.names.has(name) ||
      this.tokens.has(name) ||
      this.introduced.has(name) ||
      (!explicit && this.retainedMembers.has(name));
    let name = base;
    if (explicit && blocked(name))
      return this.refuse({
        kind: "refused",
        code: "KST_EDIT_OPERATION_REFUSED",
        reason: "name-collision",
        name,
      });
    for (let number = 2; blocked(name); number += 1) name = `${base}${number}`;
    this.names.add(name);
    return name;
  }

  /**
   * Choose `fence` after `recordTreeTokens`: absent from every template and fill atom, literal
   * fill, option name and `extra` name, so no name or text of the output can equal a placeholder
   * and `finish` replaces exactly the placeholders.
   */
  chooseFence(fills: Readonly<Record<string, TemplateFillValue>>, extra: Iterable<string>): void {
    const options = this.options;
    const spelled = [
      ...this.atomTexts,
      ...extra,
      ...(options.reservedNames ?? []),
      ...(options.memberNames ?? []).map((row) => row.name),
      options.derivedName ?? "",
      options.collectionName ?? "",
      JSON.stringify(options.privateNames ?? {}),
      JSON.stringify(fills, (key, value: unknown) => (key === "table" ? undefined : value)),
    ];
    let number = 0;
    while (spelled.some((text) => text.includes(`$${number}$`))) number += 1;
    this.fence = `$${number}$`;
  }

  /** The placeholder spelling `name`, the binder `key` of `scope` (`renameTemplate`), until `finish`. */
  placeholder(scope: PrivateScope, name: string, key: string): string {
    let local = scope.locals.get(key);
    if (local === undefined) {
      local = { name, placeholder: `${name}${this.fence}${this.placeholders.size}` };
      scope.locals.set(key, local);
      this.placeholders.set(local.placeholder, { scope, name });
    }
    return local.placeholder;
  }

  /** The placeholder of the props parameter a fill adds to `scope`'s declaration. */
  parameter(scope: PrivateScope): string {
    scope.parameter ??= `props${this.fence}${this.placeholders.size}`;
    this.placeholders.set(scope.parameter, { scope, name: TEMPLATE_PROPS_PARAMETER_V1 });
    return scope.parameter;
  }

  /**
   * Names every private binding and spells `members`' declarations with the names (header,
   * "Naming"). Templates are named in pre-order, so a parent's binding has its name when a child's
   * fill reads it. Each binder is named apart: one keeps its template name unless a read placed
   * inside its own scope spells that name, whatever another binder of the name needs. Each added
   * props parameter is named last, past every value name its declaration binds or reads.
   */
  finish(
    members: readonly { readonly key: string; readonly use: number; readonly root: Plain }[],
  ): { readonly roots: readonly Plain[]; readonly privateNames: TemplatePrivateNamesV1 } {
    const names = new Map<string, string>();
    const chosen: Record<string, Record<string, string>> = {};
    const record = (scope: PrivateScope, binding: string, name: string, template: string): void => {
      if (name === template) return;
      (chosen[`${scope.address.key}/${scope.address.use}`] ??= {})[binding] = name;
    };
    const retained = (scope: PrivateScope, binding: string): string | undefined =>
      this.options.privateNames?.[`${scope.address.key}/${scope.address.use}`]?.[binding];
    // Module-level names no private binder takes, even unread in its scope (header, "Naming").
    const moduleLevel = new Set([
      ...this.importLocals,
      ...(this.options.reservedNames ?? []),
      ...(this.options.site?.module.imports.map((row) => row.local) ?? []),
    ]);
    for (const scope of this.scopes) {
      /** Per binder placeholder, the names reads inside its scope spell. */
      const blocked = new Map<string, Set<string>>();
      for (const content of scope.contents) {
        const reads = this.contentReads(content.nodes);
        const spelled = new Set<string>();
        for (const read of reads.names) {
          const owner = this.placeholders.get(read);
          // A child's binding is named after this scope and avoids this scope's reads itself.
          if (owner === undefined) spelled.add(read);
          else if (owner.scope !== scope && names.has(read)) spelled.add(names.get(read)!);
        }
        if (reads.parameter && scope.declaration !== scope) {
          for (const parameter of scope.declaration.parameters) spelled.add(names.get(parameter)!);
        }
        if (spelled.size === 0) continue;
        // Exactly the binders whose scope holds the content (its frames), a shadowed one too: were
        // only the nearer one renamed, the outer would capture the read. Type aliases keep their names.
        for (const frame of content.frames) {
          for (const binder of frame.values()) {
            if (this.placeholders.get(binder.renamed)?.scope !== scope) continue;
            let set = blocked.get(binder.renamed);
            if (set === undefined) blocked.set(binder.renamed, (set = new Set()));
            for (const name of spelled) set.add(name);
          }
        }
      }
      // A read the fold renamed to another template's binder (an alias's target) spells that
      // binder's final name inside each binder around it. A target of this scope is kept apart by
      // `takenFor`; one not named yet is a later template's, bound nearer the read than these.
      for (const { placeholder } of scope.locals.values()) {
        for (const target of this.captures.get(placeholder) ?? []) {
          if (this.placeholders.get(target)?.scope === scope || !names.has(target)) continue;
          let set = blocked.get(placeholder);
          if (set === undefined) blocked.set(placeholder, (set = new Set()));
          set.add(names.get(target)!);
        }
      }
      /**
       * Each final name with the template name it was given for. Binders of one template name may
       * share a final (as their template spellings do); binders of different names never do.
       */
      const takenFor = new Map<string, string>();
      for (const { name: binding, placeholder, record: key } of recordKeys([
        ...scope.locals.values(),
      ])) {
        const name = allocatePrivateName(
          binding,
          retained(scope, key),
          (candidate) =>
            (takenFor.get(candidate) ?? binding) === binding &&
            blocked.get(placeholder)?.has(candidate) !== true &&
            !moduleLevel.has(candidate) &&
            (candidate === binding || !this.tokens.has(candidate)),
        );
        takenFor.set(name, binding);
        names.set(placeholder, name);
        record(scope, key, name, binding);
      }
    }
    const roots = members.map((member) => respell(member.root, names, this.fence));
    const parameters = new Map<string, string>();
    members.forEach((member, index) => {
      const scope = this.scopes.find(
        (row) =>
          row.declaration === row &&
          row.address.key === member.key &&
          row.address.use === member.use,
      );
      if (scope?.parameter === undefined) return;
      const wrapper: Plain = { kind: "Module", atoms: [], children: [roots[index]!] };
      const used = new Set([
        ...namesBoundAnywhere(wrapper),
        ...referenceSites(wrapper, new Set())
          .filter((site) => site.namespace === "value")
          .map((site) => site.name),
      ]);
      const name = allocatePrivateName(
        "props",
        retained(scope, TEMPLATE_PROPS_PARAMETER_V1),
        (candidate) => !used.has(candidate),
      );
      parameters.set(scope.parameter, name);
      record(scope, TEMPLATE_PROPS_PARAMETER_V1, name, "props");
    });
    return {
      roots:
        parameters.size === 0 ? roots : roots.map((root) => respell(root, parameters, this.fence)),
      privateNames: Object.freeze(
        Object.fromEntries(
          Object.entries(chosen)
            .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([address, row]) => [address, Object.freeze(row)]),
        ),
      ),
    };
  }

  /**
   * The value names placed nodes read from outside themselves (`referenceSites`: reads, JSX heads,
   * `typeof`), the placeholders of the template binders their `PropRead`s go through, and whether
   * a `PropRead` goes through the declaration's component parameter.
   */
  contentReads(nodes: readonly Plain[]): {
    readonly names: ReadonlySet<string>;
    readonly parameter: boolean;
  } {
    const names = new Set(
      referenceSites({ kind: "Module", atoms: [], children: nodes }, new Set())
        .filter((site) => site.namespace === "value" && site.binder === null)
        .map((site) => site.name),
    );
    let parameter = false;
    // A structural walker: a PropRead's root is atom 0 wherever it sits.
    const visit = (current: Plain): void => {
      if (PropRead.is(current)) {
        const root = PropRead.root(current);
        if (this.placeholders.has(root)) names.add(root);
        else parameter = true;
      }
      forEachChild(current, visit);
    };
    nodes.forEach(visit);
    return { names, parameter };
  }

  recordTreeTokens(
    table: TemplateSlotTable,
    fills: Readonly<Record<string, TemplateFillValue>>,
  ): void {
    this.recordTokens(table, fills);
    for (const value of Object.values(fills)) {
      if (value.kind === "child-template") this.recordTreeTokens(value.table, value.fills);
      else if (value.kind === "child-list")
        for (const item of value.items) this.recordTreeTokens(item.table, item.fills);
    }
  }

  token(text: string): void {
    for (const part of text.split(/[^A-Za-z0-9_$]+/u))
      if (/^[A-Za-z_$]/u.test(part)) this.tokens.add(part);
  }

  scanTokens(nf: Plain, ownName?: string, skip?: ReadonlySet<string>, path: Path = []): void {
    // A whole-node reader by design: every atom of every kind, type text included, except the
    // `skip` subtrees (hole calls, which fills replace and whose docs never reach the output).
    if (skip?.has(pathKey(path))) return;
    for (const atom of nf.atoms) {
      this.atomTexts.add(atom);
      if (atom !== ownName) this.token(atom);
    }
    forEachChild(nf, (child, index) => this.scanTokens(child, ownName, skip, [...path, index]));
  }

  /** Tokens of one template's pre-rename NF, its import locals and its fills (child tables scan when filled). */
  recordTokens(table: TemplateSlotTable, fills: Readonly<Record<string, TemplateFillValue>>): void {
    const holes = new Set(
      table.slots.flatMap((slot) => slot.occurrences.map((row) => pathKey(row.path))),
    );
    this.scanTokens(table.nf, declarationLocalNames(table.nf)[0], holes);
    for (const row of [...table.imports, ...table.typeContextImports]) {
      this.atomTexts.add(row.local);
      this.token(row.local);
    }
    for (const value of Object.values(fills)) {
      switch (value.kind) {
        case "expression":
          this.scanTokens(value.nf);
          break;
        case "scope-binding":
          this.token(value.name);
          break;
        case "field-path":
          for (const part of [...value.path, value.binding ?? ""]) this.token(part);
          break;
        case "external-reference":
          this.token(value.export);
          break;
        default:
          break;
      }
    }
  }

  fill(
    table: TemplateSlotTable,
    fills: Readonly<Record<string, TemplateFillValue>>,
    outer: OuterScope | undefined,
    prefix: string,
    name: string | undefined,
    origin: TemplateMemberAddressV1 = { key: "root", use: 0 },
    /** An inline child's: the scope of the declaration its code lands in. */
    declaration?: PrivateScope,
  ): Instance {
    const slots = new Map(table.slots.map((slot) => [slot.id, slot]));
    for (const id of Object.keys(fills)) {
      if (!slots.has(id)) throw templateUnknownSlotErrorV1(table, prefix, id);
    }
    let formDefinition: import("./input-form").InputFormDefinitionV1 | undefined;
    for (const slot of table.slots) {
      if (slot.from !== "input-form") continue;
      const resultId = slot.dependsOn[0];
      const result = resultId === undefined ? undefined : fills[resultId];
      if (result === undefined) continue;
      if (result.kind !== "literal" || typeof result.value !== "string") {
        this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          slot: `${prefix}${resultId}`,
          checker: "grammar",
          reason: "result must be an inline TypeScript type string",
        });
      }
      const fieldPaths: { multiline?: readonly string[]; dateTime?: readonly string[] } = {};
      for (const hole of ["multiline", "dateTime"] as const) {
        const value = fills[hole];
        if (value === undefined || !slots.has(hole)) continue;
        if (
          value.kind !== "literal" ||
          !Array.isArray(value.value) ||
          !value.value.every((path) => typeof path === "string")
        ) {
          this.refuse({
            kind: "refused",
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            slot: `${prefix}${hole}`,
            checker: "grammar",
            reason: `${hole} must be an array of answer paths`,
          });
        }
        fieldPaths[hole] = value.value as readonly string[];
      }
      const mapped = inputFormDefinitionV1(result.value, {
        ...this.options.resultTypes,
        ...fieldPaths,
      });
      if (!mapped.ok) {
        if (mapped.code === "KST_FORM_FIELD_PATH_INCOMPATIBLE")
          this.refuse({
            kind: "refused",
            code: mapped.code,
            slot: `${prefix}${mapped.repair.params.hole}`,
            reason: mapped.reason,
            repair: mapped.repair,
          });
        else
          this.refuse({
            kind: "refused",
            code: mapped.code,
            slot: `${prefix}${resultId}`,
            reason: mapped.reason,
            repair: mapped.repair,
          });
      }
      formDefinition = mapped.definition;
      // Caller descriptors are never assertions: the result owns the generated fields.
      fills = { ...fills, [slot.id]: { kind: "literal", value: mapped.definition } };
    }
    for (const slot of table.slots) {
      if (
        slot.from !== "input-form-steps" ||
        fills[slot.id] === undefined ||
        formDefinition === undefined
      )
        continue;
      const steps = fills[slot.id];
      const names = formDefinition.nodes
        .filter((node) => node.parent === 0)
        .map((node) => node.name);
      const supplied: string[] = [];
      let valid = steps?.kind === "literal" && Array.isArray(steps.value) && steps.value.length > 0;
      if (steps?.kind === "literal" && Array.isArray(steps.value)) {
        for (const group of steps.value) {
          if (
            group === null ||
            typeof group !== "object" ||
            Array.isArray(group) ||
            typeof group.label !== "string" ||
            !Array.isArray(group.fields) ||
            group.fields.length === 0 ||
            !group.fields.every((field: unknown) => typeof field === "string")
          )
            valid = false;
          else supplied.push(...(group.fields as string[]));
        }
      }
      if (
        !valid ||
        supplied.length !== names.length ||
        new Set(supplied).size !== supplied.length ||
        !supplied.every((field) => names.includes(field))
      ) {
        const reason = "invalid-step-group";
        this.refuse({
          kind: "refused",
          code: "KST_WIZARD_STEPS_INVALID",
          slot: `${prefix}${slot.id}`,
          reason,
          repair: { id: "fix-wizard-steps", params: { reason } },
        });
      }
    }
    const members = (table.optionalMembers ?? []).map((member) => {
      const value = fills[member.slot];
      if (value !== undefined && (value.kind !== "literal" || typeof value.value !== "boolean")) {
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          slot: `${prefix}${member.slot}`,
          checker: "grammar",
          reason: "an optional member requires a boolean literal",
        });
      }
      return { ...member, enabled: value?.kind === "literal" && value.value === true };
    });
    const active = (occurrence: { readonly path: readonly number[] }): boolean =>
      !members.some(
        (member) =>
          !member.enabled &&
          optionalMemberValuePath(table.nf, member.path).every(
            (index, at) => occurrence.path[at] === index,
          ),
      );
    const missing = table.slots
      .filter((slot) => {
        const value = fills[slot.id];
        return (
          slot.required &&
          slot.occurrences.some(active) &&
          (value === undefined ||
            (slot.kind === "child-list" && value.kind === "child-list" && value.items.length === 0))
        );
      })
      .map((slot) => `${prefix}${slot.id}`);
    if (missing.length > 0)
      this.refuse({ kind: "held", code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED", missing });
    for (const slot of table.slots) {
      const excluded =
        fills[slot.id] === undefined ? undefined : templateWhenExcludedV1(table, slot, fills);
      if (excluded === undefined) continue;
      const when = slot.when!;
      this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: `${prefix}${slot.id}`,
        checker: "grammar",
        reason: `${slot.id} applies only when ${when.slot} is ${JSON.stringify(when.value)}; this fill's ${when.slot} is ${JSON.stringify(excluded)}`,
      });
    }

    for (const slot of table.slots) {
      for (const occurrence of slot.occurrences) {
        const placeholder = nodeAtPath(table.nf, occurrence.path) as NormNode | undefined;
        if (
          placeholder === undefined ||
          !Call.is(placeholder) ||
          placeholder.id !== occurrence.placeholderId
        ) {
          throw new TemplateTableError(
            `slot ${slot.id}: no placeholder ${occurrence.placeholderId} at ${pathKey(occurrence.path)}`,
          );
        }
      }
    }
    for (const occurrence of table.instanceKeys ?? []) {
      const marker = nodeAtPath(table.nf, occurrence.path) as NormNode | undefined;
      if (marker === undefined || !Call.is(marker) || marker.id !== occurrence.placeholderId) {
        throw new TemplateTableError(
          `no instanceKey() call ${occurrence.placeholderId} at ${pathKey(occurrence.path)}`,
        );
      }
    }

    if (!isPreparedTemplateTableV1(table)) {
      for (const slot of table.slots) {
        this.uncovered.push({
          slot: `${prefix}${slot.id}`,
          reason: "the table was not returned by prepareTemplate",
        });
      }
    }
    const templateName = declarationLocalNames(table.nf)[0];
    if (templateName === undefined)
      throw new TemplateTableError(`template ${table.template.export} declares no name`);
    const instanceName = name ?? templateName;
    const occurrencePaths = new Set(
      table.slots.flatMap((slot) => slot.occurrences.map((row) => pathKey(row.path))),
    );
    const scope = new PrivateScope(origin, declaration);
    this.scopes.push(scope);
    const renamed = renameTemplate(
      table.nf,
      (local, key) => this.placeholder(scope, local, key),
      instanceName,
      occurrencePaths,
      this.options.serverModule === true,
    );
    for (const parameter of renamed.parameters) scope.parameters.add(parameter);
    const tracking = new TemplatePathMap(table, origin);
    // A child template's own declaration name is never emitted; a declared child introduces its name.
    if (prefix === "") this.introduce(instanceName, "root:declaration");

    const imports: TemplateFillImport[] = table.imports.map((row) =>
      this.templateImport(table, row),
    );
    // The template's own code reads the global `Date` (FieldCondition's `Date.now()`).
    if (collectDeclFreeReferences(table.nf).includes("Date")) {
      this.dateGlobal(prefix === "" ? table.template.export : prefix.slice(0, -1), imports);
    }
    const upstream: Record<string, string> = {};
    for (const [id, value] of Object.entries(fills)) {
      if (value.kind === "literal" && typeof value.value === "string") upstream[id] = value.value;
      if (value.kind === "field-path") upstream[id] = value.path.join(".");
      if (value.kind === "scope-binding" && value.collection !== undefined)
        upstream[id] = value.collection;
    }
    for (const slot of table.slots) {
      const result = this.boundResult(table, slot, fills[slot.id], outer, renamed.contexts, prefix);
      if (result !== undefined) upstream[slot.id] = printTypeFact(result);
    }
    for (const row of imports) this.importLocals.add(row.local);
    const taken = new Set<string>([
      ...namesBoundAnywhere(node("Module", [], [renamed.root])),
      ...identifiers(renamed.root),
      ...imports.map((row) => row.local),
      ...(outer === undefined ? [] : [...outer.values()].map((binder) => binder.renamed)),
    ]);
    const externals = new Map<string, string>();

    const declarations: Instance["declarations"] = [];
    const replacements: Replacement[] = [];
    for (const member of members) {
      const marker = nodeAtPath(table.nf, member.path) as NormNode;
      const occurrence: TemplateSlotOccurrence = {
        path: member.path,
        placeholderId: marker.id,
        placement: "expression",
      };
      if (active(occurrence))
        replacements.push({ kind: "optional-member", occurrence, enabled: member.enabled });
    }
    if (table.instanceKeys !== undefined) {
      const value = templateInstanceRouterKeyV1({
        template: templateName,
        instanceKey: this.options.instanceKey,
        member: origin,
        program: this.options.program,
      });
      for (const { path, placeholderId } of table.instanceKeys) {
        const occurrence: TemplateSlotOccurrence = { path, placeholderId, placement: "expression" };
        if (active(occurrence)) replacements.push({ kind: "instance-key", occurrence, value });
      }
    }
    const slotOf = new Map<TemplateSlotOccurrence, string>();
    table.slots.forEach((slot) => {
      for (const occurrence of slot.occurrences) slotOf.set(occurrence, slot.id);
      const value = fills[slot.id];
      slot.occurrences.forEach((occurrence) => {
        if (!active(occurrence)) return;
        if (
          value === undefined ||
          (value.kind === "child-list" && value.items.length === 0 && slot.kind === "child-list")
        ) {
          replacements.push(
            occurrence.placement === "expression"
              ? { kind: "node", occurrence, node: node("Ident", ["undefined"]) }
              : { kind: "drop", occurrence },
          );
          return;
        }
        const context = renamed.contexts.get(pathKey(occurrence.path))!;
        const request = {
          table,
          slot,
          value,
          occurrence,
          context,
          outer,
          prefix,
          upstream,
          imports,
          taken,
          externals,
          instanceName,
          declarations,
          scope,
          origin,
        };
        if (slot.kind === "child-list" && value.kind === "child-list") {
          const nodes = value.items.map((item, index) =>
            this.childTemplate(
              request,
              { kind: "child-template", ...item },
              `${prefix}${slot.id}[${index}]`,
            ),
          );
          replacements.push({ kind: "nodes", occurrence, nodes });
          scope.contents.push({ frames: context.frames, nodes });
        } else replacements.push({ kind: "node", occurrence, node: this.fillSlot(request) });
      });
    });

    const outerProps = new Set(
      [...(outer?.values() ?? [])]
        .filter((binder) => binder.category.kind === "props")
        .map((binder) => binder.renamed),
    );
    let root = renamed.root;
    /** Final fill nodes by identity (subtrees are shared through the edits), with their slot. */
    const placed = new Map<Plain, string>();
    replacements.sort((left, right) => comparePaths(right.occurrence.path, left.occurrence.path));
    for (const replacement of replacements) {
      if (replacement.kind === "instance-key") {
        tracking.replace(replacement.occurrence.path);
        root = replaceAt(root, replacement.occurrence.path, node("StrLit", [replacement.value]));
        continue;
      }
      if (replacement.kind === "optional-member") {
        const at = replacement.occurrence.path;
        if (replacement.enabled) {
          tracking.unwrap(at, [...at, Call.argSlot(optionalMemberMarker(root, at), 1)]);
          root = replaceAt(root, at, Call.arg(optionalMemberMarker(root, at), 1));
        } else if (nodeAtPath(root, at.slice(0, -1))?.kind === "ArrayLit") {
          tracking.splice(at.slice(0, -1), at.at(-1)!, 1, 0);
          // An array element: remove the element.
          root = spliceAt(root, at.slice(0, -1), at.at(-1)!, 1, []);
        } else {
          // An object member's or a JSX attribute's value: remove the whole property or attribute.
          const property = at.slice(0, -1);
          tracking.splice(property.slice(0, -1), property.at(-1)!, 1, 0);
          root = spliceAt(root, property.slice(0, -1), property.at(-1)!, 1, []);
        }
        continue;
      }
      if (replacement.kind === "drop") {
        const at =
          replacement.occurrence.placement === "prop"
            ? replacement.occurrence.path.slice(0, -1)
            : replacement.occurrence.path;
        tracking.splice(at.slice(0, -1), at.at(-1)!, 1, 0);
        root = drop(root, replacement.occurrence);
        continue;
      }
      const slotId = `${prefix}${slotOf.get(replacement.occurrence)!}`;
      if (replacement.kind === "nodes") {
        const at = replacement.occurrence.path;
        tracking.splice(at.slice(0, -1), at.at(-1)!, 1, replacement.nodes.length);
        replacement.nodes.forEach((item, index) =>
          this.appendChildMap(tracking, item, [...at.slice(0, -1), at.at(-1)! + index]),
        );
        root = spliceAt(root, at.slice(0, -1), at.at(-1)!, 1, replacement.nodes);
        replacement.nodes.forEach((item, index) => placed.set(item, `${slotId}[${index}]`));
        continue;
      }
      const result = place(
        root,
        replacement.occurrence,
        replacement.node,
        renamed.contexts.get(pathKey(replacement.occurrence.path))!,
        outerProps,
      );
      root = result.root;
      scope.contents.push({
        frames: renamed.contexts.get(pathKey(replacement.occurrence.path))!.frames,
        nodes: [result.node],
      });
      tracking.replace(result.at);
      this.appendChildMap(tracking, replacement.node, result.at);
      // A literal string fill prints as its string literal, under an assertion it may carry.
      const value = fills[slotOf.get(replacement.occurrence)!];
      const text = AsExpr.is(result.node) ? AsExpr.operand(result.node) : result.node;
      if (
        value?.kind === "literal" &&
        typeof value.value === "string" &&
        StrLit.is(text) &&
        StrLit.value(text) === value.value
      )
        tracking.value(
          slotId,
          text === result.node ? result.at : [...result.at, AsExpr.slots.operand],
        );
      placed.set(result.node, slotId);
      if (result.uncovered !== undefined)
        this.uncovered.push({ slot: slotId, reason: result.uncovered });
    }
    const bound = namesBoundAnywhere(node("Module", [], [root]));
    const globals = new Set(
      ["undefined", "String", "JSON"].filter(
        (name) =>
          !bound.has(name) &&
          !imports.some((row) => row.local === name) &&
          (name === "undefined" || ![...(this.options.reservedNames ?? [])].includes(name)),
      ),
    );
    root = foldNullishDefaults(root, globals.has("undefined"), tracking);
    this.checkJsxValues(root, placed);
    // An inline child's code lands in its parent's root, whose fold reads it with the parent's
    // literals; folding it here too would walk it once more per level.
    let folded: readonly Plain[] = [];
    let captures: ReadonlyMap<string, ReadonlySet<string>> = new Map();
    if (declaration === undefined)
      ({
        root,
        removed: folded,
        captures,
      } = foldTemplateDecisions(
        root,
        {
          globals,
          binder: (name) => this.placeholders.has(name),
          templateName: (name) => this.placeholders.get(name)?.name ?? name,
          props: (name) => this.placeholders.get(name)?.scope.parameters.has(name) === true,
          queries: new Set(
            imports
              .filter(
                (row) =>
                  row.mode === "value" &&
                  row.source.kind === "package" &&
                  row.source.specifier === "karst/db",
              )
              .map((row) => row.local),
          ),
        },
        tracking,
      ));
    for (const [binder, targets] of captures) {
      let set = this.captures.get(binder);
      if (set === undefined) this.captures.set(binder, (set = new Set()));
      for (const target of targets) set.add(target);
    }
    root = textStringChildren(root);
    if (table.collection !== undefined) {
      const call = collectionDeclarationCall(root);
      if (call === undefined || !CollectionDecl.is(call))
        throw new TemplateTableError("collection preset has no collection declaration");
      // A name slot's fill is already a string literal under the preset's `as` assertion.
      const name =
        this.options.collectionName ??
        ("name" in table.collection
          ? table.collection.name
          : (upstream[table.collection.nameSlot] ?? table.collection.default));
      if (name === undefined) {
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          slot: `${prefix}${"nameSlot" in table.collection ? table.collection.nameSlot : "collection"}`,
          checker: "grammar",
          reason: "the collection name is not a string literal",
        });
      }
      const renamedCall = replaceAt(call, [CollectionDecl.slots.name], node("StrLit", [name]));
      tracking.replace([VarDecl.slots.init, CollectionDecl.slots.name]);
      root = withChildren(
        root,
        mapChildren(root, (child) => (child === call ? renamedCall : child)),
      );
    }
    if (table.collection !== undefined) {
      // An unfilled optional title slot left `title: undefined`: the member is erased.
      const titleSlot = templateCollectionTitleSlotV1(table);
      const titleAt =
        titleSlot !== undefined && fills[titleSlot] === undefined
          ? collectionTitlePath(root)
          : undefined;
      if (titleAt !== undefined) {
        const member = titleAt.slice(0, -1);
        tracking.splice(member.slice(0, -1), member.at(-1)!, 1, 0);
        root = spliceAt(root, member.slice(0, -1), member.at(-1)!, 1, []);
      }
      try {
        collectionStatementFromNode(root);
        const call = collectionDeclarationCall(root)!;
        const fields = CollectionDecl.fields(call);
        if (ObjectLit.is(fields)) {
          ObjectLit.properties(fields).forEach((field, index) => {
            const descriptor = Prop.is(field) ? Prop.value(field) : undefined;
            if (descriptor === undefined || !ObjectLit.is(descriptor)) return;
            const options = ObjectLit.properties(descriptor);
            for (let at = options.length - 1; at >= 0; at -= 1) {
              const option = options[at]!;
              if (!Prop.is(option)) continue;
              const value = Prop.value(option);
              const flag = BoolLit.is(value) ? BoolLit.value(value) : undefined;
              const key = Prop.key(option);
              if (
                ((key === "required" || key === "unique") && flag === "false") ||
                (key === "hasMany" && flag === "true")
              ) {
                tracking.splice(
                  [VarDecl.slots.init, CollectionDecl.slots.fields, index, Prop.slots.value],
                  at,
                  1,
                  0,
                );
              }
            }
          });
        }
        // An options object a fill emptied (an unselected optional `title`) is erased.
        const options = CollectionDecl.options(call);
        if (
          options !== undefined &&
          ObjectLit.is(options) &&
          ObjectLit.properties(options).length === 0
        ) {
          tracking.replace([VarDecl.slots.init, CollectionDecl.slots.options]);
        }
        root = canonicalizeCollectionDeclaration(root);
      } catch (error) {
        // A collection declaration refusal (an invalid title, a generated-field collision, an
        // invalid access) keeps its coded reason and typed repair.
        const fieldsSlot = table.slots.find((slot) => slot.from === "collection-fields")?.id;
        if (error instanceof NormalizeError && error.code === "KST_COLLECTION_ACCESS_INVALID") {
          return this.refuse({
            kind: "refused",
            code: "KST_COLLECTION_ACCESS_INVALID",
            slot: `${prefix}${fieldsSlot ?? "collection"}`,
            reason: error.message,
            repair: {
              id: "fix-collection-access",
              params: (error.repair.params ?? {}) as Readonly<Record<string, JsonValue>>,
            },
          });
        }
        if (
          error instanceof NormalizeError &&
          error.code === "KST_COLLECTION_DECLARATIONS_INVALID"
        ) {
          const params = (error.repair.params ?? {}) as TemplateCollectionRefusalParams;
          const titled = titleSlot !== undefined && TITLE_REFUSALS.has(params.reason);
          return this.refuse({
            kind: "refused",
            code: "KST_COLLECTION_DECLARATIONS_INVALID",
            slot: `${prefix}${titled ? titleSlot : (fieldsSlot ?? "collection")}`,
            reason: error.message,
            repair: { id: "fix-collection-decl", params },
          });
        }
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          slot: `${prefix}collection`,
          checker: "grammar",
          reason: String((error as Error).message),
        });
      }
    }
    // A removed optional member takes the template imports only it read (`optionalImports`).
    // The leading rows are the template's own, and a child's rows follow them; last row first.
    const removed = (at: number): boolean => !members[at]!.enabled || !active(members[at]!);
    for (const { row, members: readers } of [...(table.optionalImports ?? [])].reverse())
      if (readers.every(removed)) imports.splice(row, 1);
    if (folded.length > 0) dropUnreadImports(folded, root, declarations, imports);
    this.typeContext(table, root, imports);
    for (const declaration of declarations) this.typeContext(table, declaration.root, imports);
    return { name: instanceName, root, map: tracking, imports, scope, declarations };
  }

  appendChildMap(tracking: TemplatePathMap, value: Plain, at: Path): void {
    const child = this.childMaps.get(value);
    if (child === undefined) return;
    if (child.map !== undefined) tracking.append(child.map, child.from!, at);
    else tracking.mount(child.origin, at);
  }

  /**
   * A function or JSX value in a JSX attribute or expression child is normal form only in a
   * component body outside platform controls; elsewhere the normalizer applies its own slot rules
   * (JSX in a read-position value refuses KST_INVALID_JSX_ATTRIBUTE_OR_CHILD). Fills inside such a value are uncovered, so the
   * executor verifies them.
   */
  checkJsxValues(root: Plain, placed: ReadonlyMap<Plain, string>): void {
    if (placed.size === 0) return;
    const inComponent = root.kind === "ComponentDecl";
    // Runtime-analysis walker: JSX the value evaluates.
    const containsJsx = (node: Plain): boolean =>
      node.kind === "Element" || node.kind === "Fragment" || someRuntimeChild(node, containsJsx);
    const slotsIn = (value: Plain, out: Set<string>): Set<string> => {
      const slot = placed.get(value);
      if (slot !== undefined) out.add(slot);
      // Runtime-analysis walker: fills the value evaluates.
      forEachRuntimeChild(value, (child) => slotsIn(child, out));
      return out;
    };
    const check = (value: Plain, platform: boolean): void => {
      const slots = slotsIn(value, new Set());
      if (slots.size === 0) return;
      if (inComponent && !platform) return;
      if (!FUNCTION_OR_JSX.has(value.kind) && !containsJsx(value)) return;
      if (isPurePropValue(value) || nfHasReactiveReadOrCall(issue(value))) return;
      for (const slot of slots) {
        this.uncovered.push({
          slot,
          reason:
            "a function or JSX value outside a component body or under a platform control is verified by normalization",
        });
      }
    };
    const visit = (current: Plain): void => {
      const content = Element.is(current)
        ? Element.content(current)
        : Fragment.is(current)
          ? Fragment.content(current)
          : undefined;
      if (content !== undefined) {
        const platform = Element.is(current) && PLATFORM_CONTROLS.has(Element.tag(current));
        if (Element.is(current)) {
          for (const attribute of Element.attrs(current)) {
            const value = Attr.is(attribute)
              ? Attr.value(attribute)
              : SpreadAttr.is(attribute)
                ? SpreadAttr.value(attribute)
                : undefined;
            if (value !== undefined) check(value, platform);
          }
        }
        for (const child of content) {
          if (child.kind === "Arrow" && isTemplateControl(current)) {
            // A `<For>` template arrow is structural; its body's elements are visited below.
          } else if (
            child.kind !== "Element" &&
            child.kind !== "Fragment" &&
            child.kind !== "JsxText"
          ) {
            check(child, platform);
          }
        }
      }
      forEachRuntimeChild(current, visit);
    };
    visit(root);
  }

  /** A template import as a requirement: its target, which must name a module of the target. */
  templateImport(table: TemplateSlotTable, row: TemplateImportRequirement): TemplateFillImport {
    const { target } = row;
    if (target.kind === "package") {
      return {
        source: { kind: "package", specifier: target.target },
        imported: row.imported,
        local: row.local,
        mode: row.mode,
      };
    }
    if (target.kind === "unresolved" || !this.knownPaths.has(target.target)) {
      throw new TemplateFillRequestError(
        `template import ${target.target} of ${table.template.module} does not resolve in options.modules`,
      );
    }
    return {
      source: { kind: "project", path: target.target },
      imported: row.imported,
      local: row.local,
      mode: row.mode,
    };
  }

  /** Add `typeContextImports` rows whose names the fragment's types use. */
  typeContext(table: TemplateSlotTable, root: Plain, imports: TemplateFillImport[]): void {
    if (table.typeContextImports.length === 0) return;
    const referenced = new Set<string>();
    // A scope walker: each type-edge child goes to the type walker; a name a binder inside the type
    // binds is no reference.
    const visit = (current: Plain): void => {
      for (let index = 0; index < childCount(current); index += 1) {
        if (!isTypeEdgeChild(current, index)) visit(childAt(current, index));
        else
          forEachTypeName(current, index, (use) => {
            if (use.boundBy === undefined) referenced.add(use.name);
          });
      }
    };
    visit(root);
    const locals = new Set(imports.map((row) => row.local));
    for (const row of table.typeContextImports) {
      if (referenced.has(row.local) && !locals.has(row.local))
        imports.push(this.templateImport(table, row));
    }
  }

  fillSlot(request: {
    readonly table: TemplateSlotTable;
    readonly slot: TemplateSlot;
    readonly value: TemplateFillValue;
    readonly occurrence: TemplateSlotOccurrence;
    readonly context: OccurrenceContext;
    readonly outer: OuterScope | undefined;
    readonly prefix: string;
    readonly upstream: Readonly<Record<string, string>>;
    readonly imports: TemplateFillImport[];
    readonly taken: Set<string>;
    readonly externals: Map<string, string>;
    readonly scope: PrivateScope;
    readonly instanceName: string;
    readonly declarations: Instance["declarations"];
    readonly origin: TemplateMemberAddressV1;
  }): Plain {
    const { table, slot, value, occurrence, context, prefix } = request;
    const id = `${prefix}${slot.id}`;
    const uncovered = (reason: string): void => {
      if (!this.uncovered.some((row) => row.slot === id && row.reason === reason))
        this.uncovered.push({ slot: id, reason });
    };
    if (
      value.kind !== slot.kind &&
      !(value.kind === "expression" && slot.kind !== "child-template" && slot.kind !== "child-list")
    ) {
      // A literal naming a field the slot offers (its kind fits) reads as that field's path.
      const name = value.kind === "literal" ? value.value : undefined;
      const offered =
        slot.kind === "field-path" && typeof name === "string"
          ? this.options.specialization?.({
              template: table.template,
              slot: slot.id,
              fills: request.upstream,
            })
          : undefined;
      const read =
        offered?.ok === true &&
        offered.fact.kind === "candidates" &&
        typeof name === "string" &&
        offered.fact.candidates?.includes(name) === true
          ? {
              sent: value,
              applied: { kind: "field-path" as const, path: [name] },
              reason: `${slot.id} takes a field path, and ${JSON.stringify(name)} names a field of ${request.upstream[slot.dependsOn[0]!] ?? "its collection"}`,
            }
          : undefined;
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: id,
        checker: "grammar",
        ...(read === undefined ? {} : { read }),
        reason:
          slot.kind === "literal" && slot.source === "schema-collections"
            ? collectionFillReason(value.kind)
            : slot.kind === "field-path"
              ? `the slot takes a field-path fill, such as { kind: "field-path", path: [${JSON.stringify(value.kind === "literal" && typeof value.value === "string" ? value.value : "title")}] }, not ${value.kind}`
              : `the slot takes a ${slot.kind} fill, not ${value.kind}${
                  slot.kind === "child-list"
                    ? `. In an instance.update, add a child and keep the current ones with changes.append: { template: <the template that owns the slot>, slot, children: [{ template: { library: "${slot.templates?.[0] ?? "<Template>"}" }, fills: { … } }] }. A { kind: "child-list", items: [...] } fill replaces all of the slot's children with its items`
                    : slot.kind === "child-template"
                      ? `, such as { kind: "child-template", template: { library: "${slot.templates?.[0] ?? "<Template>"}" }, fills: { … } }`
                      : ""
                }`,
      });
    }
    if (value.kind === "expression" && slot.occurrences.length > 1) {
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: id,
        checker: "grammar",
        reason:
          "a repeated slot requires a constant fill; an expression would evaluate at every occurrence",
      });
    }
    if (assignmentTarget(table.nf, occurrence.path)) {
      uncovered("a hole used as an assignment target is verified by normalization");
    }

    // Specialized row: candidates and type under the upstream fills.
    let candidates: readonly string[] | undefined;
    let reasons: Readonly<Record<string, string>> | undefined;
    let type: ExpressionSlotFact =
      slot.kind === "expression" ? slot.type : { params: [], result: slot.type };
    const specialized =
      slot.from !== "input-form" &&
      slot.from !== "input-form-steps" &&
      (slot.dependsOn.length > 0 || slot.source !== undefined);
    if (specialized) {
      const lookup = this.options.specialization?.({
        template: table.template,
        slot: slot.id,
        fills: request.upstream,
      });
      if (this.options.specialization === undefined) {
        uncovered("schema-dependent slot; no specialization supplied, combination not checked");
      } else if (lookup !== undefined && !lookup.ok) {
        const upstream = Object.fromEntries(
          slot.dependsOn.flatMap((dep) =>
            request.upstream[dep] === undefined ? [] : [[dep, request.upstream[dep]!]],
          ),
        );
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          slot: id,
          upstream,
          reason: "combination not listed",
        });
      } else if (lookup !== undefined) {
        if (lookup.fact.kind === "expression") {
          type = lookup.fact.type;
        } else {
          candidates = lookup.fact.candidates;
          reasons = lookup.fact.reasons;
          type = { params: [], result: lookup.fact.type };
        }
      }
    }
    const listed = (text: string): void => {
      if (candidates !== undefined && !candidates.includes(text)) {
        const why =
          reasons !== undefined && Object.hasOwn(reasons, text) ? reasons[text] : undefined;
        const upstream = Object.fromEntries(
          slot.dependsOn.flatMap((dep) =>
            request.upstream[dep] === undefined ? [] : [[dep, request.upstream[dep]!]],
          ),
        );
        const shown = candidates.slice(0, TEMPLATE_UNLISTED_CANDIDATES_V1);
        const more = candidates.length - shown.length;
        this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
          slot: id,
          upstream,
          reason:
            `${JSON.stringify(text)} is not a listed candidate` +
            (why === undefined ? "" : `: ${why}`) +
            (candidates.length === 0
              ? "; none is listed"
              : `; candidates: ${shown.join(", ")}${more === 0 ? "" : ` and ${more} more`}`),
          candidates: shown,
        });
      }
    };
    // Inside an inline server function only the slot's own scope is visible (see `server`).
    const outer = context.server ? undefined : request.outer;
    const scopeFacts: ScopeBindingFact[] = [...slot.scope];
    for (const [name, binder] of outer ?? []) {
      if (!slot.scope.some((entry) => entry.name === name))
        scopeFacts.push({ name, type: binder.fact });
    }
    /** Type-check a grammar-form fill; refuse, or record uncovered. True when a checker verified it. */
    const typed = (fill: Plain, scope: readonly ScopeBindingFact[]): boolean => {
      const issued = issue(fill);
      const check = checkTemplateExpression(issued, type, scope);
      if (check.ok === true) return true;
      if (check.ok === false) {
        this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          slot: id,
          checker: "grammar",
          reason: check.reason,
        });
      }
      // Unused scope annotations cannot affect this expression's verdict. In particular a
      // parent's schema type may be unavailable to the child query's type prelude.
      const read = new Set(collectDeclFreeReferences(fill));
      const verdict = this.options.installedChecker?.({
        template: table.template,
        slot: slot.id,
        fill: issued,
        type,
        scope: scope.filter((binding) => read.has(binding.name)),
        typeContext: table.typeContextImports,
      });
      if (verdict === undefined) {
        uncovered(`type needs a checker verdict (${check.ok === "checker" ? check.reason : ""})`);
        return false;
      }
      if (!verdict.ok) {
        this.refuse(
          verdict.code === "KST_TEMPLATE_FILL_TYPE_MISMATCH"
            ? {
                kind: "refused",
                code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
                slot: id,
                checker: verdict.checker,
                reason: verdict.reason ?? "type error",
              }
            : {
                kind: "refused",
                code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
                slot: id,
                binding: verdict.binding,
                reason: verdict.reason ?? "type checker scope error",
              },
        );
      }
      return true;
    };
    /** The binder a scope name resolves to at the slot: own scope, then the parent's. */
    const scopeBinder = (name: string): Binder => {
      const local = resolve(context.frames, name);
      if (slot.scope.some((entry) => entry.name === name)) {
        if (local === undefined)
          throw new TemplateTableError(
            `slot ${id}: scope binding ${name} is not bound at its occurrence`,
          );
        return local;
      }
      if (local !== undefined && local !== context.initializedBinder) {
        // Bound in this template at the slot but not offered (unwritten type, TDZ, narrowable):
        // a parent binding of that name is shadowed here, so it cannot be the fill.
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
          slot: id,
          binding: name,
          reason: `${name} is bound at the slot but is not one of its scope bindings`,
        });
      }
      // An explicit scope fill in `const name = hole(...)` binds the parent's
      // name; the initialized local is renamed separately and cannot capture it.
      const parent = outer?.get(name);
      if (parent === undefined) {
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
          slot: id,
          binding: name,
          reason:
            request.outer?.has(name) === true && context.server
              ? `${name} is a client binding of the parent; the slot is inside a server function`
              : `${name} is not visible at the slot`,
        });
      }
      return parent;
    };

    switch (value.kind) {
      case "external-reference":
        return this.externalReference(
          request,
          this.externalSource(id, value),
          value.export,
          IDENTIFIER.test(value.export) && value.export !== "default" ? value.export : slot.id,
        );
      case "literal": {
        // Icon names are checked here and written as icon imports after the literal is lowered;
        // the rest of the literal is checked as data with each icon typed `string`.
        const iconLocals = templateIconLocalsV1(table.typeContextImports);
        const iconType = iconLocals.size === 0 ? undefined : typeNodeOfFact(type.result);
        const icons =
          iconType === undefined ? [] : templateIconValuesV1(iconType, value.value, iconLocals);
        for (const icon of icons) {
          const reason = lucideIconRefusalV1(icon.value, this.options.icons);
          if (reason !== undefined)
            return this.refuse({
              kind: "refused",
              code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
              slot: [id, ...icon.path].join("."),
              upstream: {},
              reason,
            });
        }
        if (icons.length > 0 && this.options.icons === undefined)
          uncovered("icon names were not supplied; admission resolves each icon import");
        const iconReference = (name: string): Plain => {
          const specifier = lucideIconSpecifierV1(name);
          return this.externalReference(
            request,
            { kind: "package", specifier },
            "default",
            lucideIconLocalV1(name),
            (local) => this.destinationBinds(local, specifier),
          );
        };
        if (icons.length === 1 && icons[0]!.path.length === 0)
          return iconReference(icons[0]!.value as string);
        const literalType =
          value.value !== null && typeof value.value === "object"
            ? typeNodeOfFact(type.result)
            : undefined;
        const dataType =
          literalType === undefined || iconLocals.size === 0
            ? literalType
            : templateIconNamesTypeV1(literalType, iconLocals);
        let shadowedDate = false;
        if (literalType !== undefined && templateShadowsDateV1(table)) {
          forEachTypeNameIn(literalType, (use) => {
            shadowedDate ||= use.name === "Date";
          });
        }
        const transport =
          dataType === undefined || shadowedDate ? undefined : reifyTypeNode(dataType, false);
        let admitted = value.value;
        if (transport?.ok) {
          const validation = validateTransportValue(admitted, transport.contract);
          if (!validation.ok)
            return this.refuse({
              kind: "refused",
              code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
              slot: id,
              checker: "grammar",
              reason: literalMismatchReason(
                slot,
                value.value,
                validation.failure.reason,
                validation.failure.path ?? [],
                type.result,
              ),
            });
          // A literal request supplies JSON; the authoritative validator returns its detached copy.
          admitted = validation.value as TemplateLiteralValue;
        }
        let lowered =
          typeof admitted === "string" && isDateFact(type.result)
            ? this.dateLiteral(id, admitted, context, request.imports, uncovered)
            : literalNode(admitted);
        if (typeof lowered === "string") {
          return this.refuse({
            kind: "refused",
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            slot: id,
            checker: "grammar",
            reason: lowered,
          });
        }
        for (const icon of icons)
          lowered = replaceLiteralMember(lowered, icon.path, iconReference(icon.value as string));
        if (typeof value.value === "string") listed(value.value);
        // A checker query would see the names, not the icons, so icons outside plain data stay
        // unchecked here.
        if (transport?.ok !== true && icons.length > 0)
          uncovered("a literal with icons that is not plain data is checked by admission");
        const verified = transport?.ok === true || (icons.length === 0 && typed(lowered, []));
        // Without a contextual type TypeScript widens an object or array literal's literal types
        // (`input: "text"` becomes `input: string`), so the filled code would no longer have the
        // type `hole<T>` gave the template. Assert the checked type there, but only over a fill a
        // checker verified: `as` hides missing and extra properties, and an unverified fill must
        // stay bare for the gate to refuse.
        // A schema-specialized fact may have no printable type node. Do not fall back to the
        // template's unspecialized alias: it is not the type against which this fill was checked.
        const declared =
          verified && (lowered.kind === "ObjectLit" || lowered.kind === "ArrayLit")
            ? literalType
            : undefined;
        if (
          declared !== undefined &&
          widensWithoutContext(declared) &&
          !templateShadowsDateV1(table) &&
          !contextuallyTyped(table.nf, occurrence.path)
        ) {
          return node("AsExpr", [], [lowered, node("TypeAnn", [], [declared])]);
        }
        // An unannotated `const` takes a scalar literal's own type (`const t = "Orders"` is
        // "Orders"), so `switch (t) { case "": }` refuses. Assert a `string`, `number` or
        // `boolean` slot's type there (before `??`, without `null` and `undefined`), unless a test
        // reads the const: the fold decides that test, and a read it kept would lose the
        // narrowing the test gave it, while the bare literal needs none. A literal union stays
        // bare for the same reason. So does a schema-specialized slot, whose type changes with the
        // project's collections and fields.
        const constant = isScalarLiteral(lowered)
          ? unannotatedConstOf(table.nf, occurrence.path)
          : undefined;
        const keyword =
          verified &&
          !specialized &&
          constant !== undefined &&
          !testedNames(table.nf).has(constant.name)
            ? scalarKeywordOf(type.result, constant.nullish)
            : undefined;
        if (keyword !== undefined)
          return node("AsExpr", [], [lowered, node("TypeAnn", [], [keyword])]);
        return lowered;
      }
      case "field-path": {
        if (value.path.length === 0 || value.path.some((segment) => !IDENTIFIER.test(segment))) {
          return this.refuse({
            kind: "refused",
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            slot: id,
            checker: "grammar",
            reason: "a field path is one or more identifiers",
          });
        }
        listed(value.path.join("."));
        if (value.binding === undefined) {
          const key = node("StrLit", [value.path.join(".")]);
          typed(key, []);
          return key;
        }
        const binder = scopeBinder(value.binding);
        typed(
          value.path.reduce(
            (object, member) => node("Member", [member], [object]),
            node("Ident", [value.binding]),
          ),
          scopeFacts,
        );
        return reference(binder, value.path);
      }
      case "scope-binding": {
        const binder = scopeBinder(value.name);
        typed(node("Ident", [value.name]), scopeFacts);
        const read = reference(binder, []);
        // The executor refuses a trusted read of a component parameter; a member read that merges
        // into `PropRead` at placement is fine, a bare `props` read is verified instead.
        if (binder.category.kind === "props" && !mergesIntoMember(table.nf, occurrence)) {
          uncovered("a bare props read is verified by normalization");
        }
        return read;
      }
      case "child-list":
        throw new TemplateTableError(`list slot ${id} was not spliced at a JSX child occurrence`);
      case "child-template":
        return this.childTemplate(request, value, id);
      case "expression":
        return this.expression(request, value.nf, type, id, uncovered);
    }
  }

  /**
   * The local reading `imported` of `source`: one per import in a template's fill, named `base`
   * unless a name of the template or another import holds it, then `base2`, `base3`, ...
   */
  externalReference(
    request: Parameters<FillSession["fillSlot"]>[0],
    source: TemplateFillImportSource,
    imported: string,
    base: string,
    bound: (local: string) => boolean = () => false,
  ): Plain {
    const key = importKey({ source, imported, local: "", mode: "value" });
    let local = request.externals.get(key);
    if (local === undefined) {
      local = base;
      // A template binding of the same name is renamed past this read (`finish`).
      for (
        let number = 2;
        request.taken.has(local) || (local !== base && this.tokens.has(local)) || bound(local);
        number += 1
      ) {
        local = `${base}${number}`;
      }
      request.taken.add(local);
      request.externals.set(key, local);
      request.imports.push({ source, imported, local, mode: "value" });
    }
    return node("Ident", [local]);
  }

  /**
   * Whether the destination module binds `local` other than as the default import of `specifier`,
   * which the fill's own import then reuses.
   */
  destinationBinds(local: string, specifier: string): boolean {
    const module = this.options.modules?.find((file) => file.path === this.options.destination);
    if (module === undefined) return false;
    this.destinationNames ??= namesBoundAnywhere(module.nf as Plain);
    return (
      this.destinationNames.has(local) &&
      !module.imports.some(
        (row) => row.local === local && row.specifier === specifier && row.imported === "default",
      )
    );
  }

  externalSource(
    slot: string,
    value: Extract<TemplateFillValue, { kind: "external-reference" }>,
  ): TemplateFillImportSource {
    const target = this.options.modules?.find((file) => file.path === value.module);
    if (target !== undefined) {
      const exported = statementsOf(target.nf).some(
        (child) =>
          !ImportDecl.is(child) &&
          !NamespaceImportDecl.is(child) &&
          child.exported === true &&
          declarationLocalNames(child).includes(value.export),
      );
      if (!exported) {
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
          slot,
          binding: `${value.module}#${value.export}`,
          reason: `${value.module} does not export ${value.export}`,
        });
      }
      return { kind: "project", path: value.module };
    }
    if (
      value.module.startsWith(".") ||
      value.module.startsWith("/") ||
      PROJECT_PATH.test(value.module)
    ) {
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
        slot,
        binding: `${value.module}#${value.export}`,
        reason: `${value.module} is not a module of the target`,
      });
    }
    return { kind: "package", specifier: value.module };
  }

  childTemplate(
    request: Parameters<FillSession["fillSlot"]>[0],
    value: Extract<TemplateFillValue, { kind: "child-template" }>,
    id: string,
  ): Plain {
    const { slot, context } = request;
    const outer = new Map<
      string,
      Binder & { readonly fact: TypeFact; readonly dateShadowed: boolean }
    >();
    const dateShadowed = templateShadowsDateV1(request.table);
    // A binding of this template at the slot shadows an outer binding of its name, whether or not
    // the slot offers it; so the child cannot fall back past it at any depth. Inside a server
    // function the parent's client bindings are not visible at all.
    for (const [name, binder] of context.server ? [] : (request.outer ?? [])) {
      if (resolve(context.frames, name) === undefined) outer.set(name, binder);
    }
    for (const entry of slot.scope) {
      const binder = resolve(context.frames, entry.name);
      if (binder === undefined)
        throw new TemplateTableError(
          `slot ${id}: scope binding ${entry.name} is not bound at its occurrence`,
        );
      outer.set(entry.name, { ...binder, fact: entry.type, dateShadowed });
    }
    const shape = templateChildShapeV1(value.table);
    const inline = shape === "inline";
    const declared = shape === "declared";
    if (!inline && !declared)
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: id,
        checker: "grammar",
        reason: "a child template must be a parameterless component or a const JSX expression",
      });
    const key = value.key!;
    const address = this.childUses.get(
      this.childUseKey(request.origin, request.occurrence.path, key),
    )!;
    const { use } = address;
    const kept = this.options.memberNames?.find(
      (member) => member.key === key && member.use === use,
    );
    // The parent's name and the slot's (header, "Naming"); a list item or a repeated use numbers on.
    const base = `${request.instanceName}${pascalCase(slot.id)}`;
    // A retained member keeps its name; a new one never takes a retained member's.
    const name =
      declared && kept !== undefined ? kept.name : declared ? this.allocateName(base) : base;
    const used = new Set<string>();
    const boundary: OuterScope = declared
      ? new Map(
          [...outer].map(([key, binder]) => [
            key,
            {
              ...binder,
              renamed: "props",
              category: { kind: "prop-alias" as const, key },
              read: () => used.add(key),
            },
          ]),
        )
      : outer;
    const child = this.fill(
      value.table,
      value.fills,
      boundary,
      `${id}/`,
      name,
      address,
      declared ? undefined : request.scope.declaration,
    );
    let root: Plain = withExportFlags(child.root, {});
    const attrs: Plain[] = [];
    if (declared) {
      const attached = this.boundaryProps(root, outer, used, child.scope, id, child.map);
      root = attached.root;
      attrs.push(...attached.attrs);
      this.introduce(name, `${id}:declaration`);
      request.declarations.push({
        slot: id,
        key,
        use,
        name,
        root,
        map: child.map,
        ...(kept?.path === undefined ? {} : { path: kept.path }),
      });
    }
    request.declarations.push(...child.declarations);
    for (const row of child.imports) {
      const clash = request.imports.find(
        (other) => other.local === row.local && importKey(other) !== importKey(row),
      );
      if (
        clash !== undefined ||
        (request.taken.has(row.local) &&
          !request.imports.some((other) => importKey(other) === importKey(row)))
      ) {
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
          slot: id,
          binding: row.local,
          reason: `child template import ${row.local} would bind a different name in the parent`,
        });
      }
      request.imports.push(row);
      request.taken.add(row.local);
    }
    const result = declared
      ? node("Element", [name], [node("AttrList", [], attrs), node("Missing"), node("Missing")])
      : inlineRoot(root)!;
    if (declared) this.childMaps.set(result, { origin: address });
    else
      this.childMaps.set(result, {
        origin: address,
        map: child.map,
        from: ComponentDecl.is(root)
          ? [ComponentDecl.slots.body, 0, Return.slots.value]
          : [VarDecl.slots.init],
      });
    return result;
  }

  /** Copy only boundary reads into typed component props; keep every other component field. */
  boundaryProps(
    root: Plain,
    outer: OuterScope,
    used: ReadonlySet<string>,
    scope: PrivateScope,
    id: string,
    tracking: TemplatePathMap,
  ): { readonly root: Plain; readonly attrs: Plain[] } {
    const attrs: Plain[] = [];
    const props = [...used].sort().map((key) => {
      const binder = outer.get(key)!;
      if (binder.reassigned)
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
          slot: id,
          binding: key,
          reason: "a reassigned binding cannot be passed to a declared child",
        });
      if (binder.category.kind === "props")
        this.uncovered.push({ slot: id, reason: "a bare props read is verified by normalization" });
      attrs.push(node("Attr", [key], [reference(binder, [])]));
      return (
        propertySignature(key, binder.fact) ??
        this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
          slot: id,
          binding: key,
          reason: "the binding's type has no type node to declare the prop with",
        })
      );
    });
    if (props.length === 0) return { root, attrs };
    if (!ComponentDecl.is(root)) {
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
        slot: id,
        binding: [...used][0]!,
        reason: "site bindings require a component template",
      });
    }
    const existing = ComponentDecl.params(root);
    if (existing !== undefined) {
      const annotation = ComponentPropsParam.is(existing)
        ? ComponentPropsParam.type(existing)
        : undefined;
      const type = annotation === undefined ? undefined : TypeAnn.type(annotation);
      if (type === undefined || !ObjectType.is(type))
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
          slot: id,
          binding: [...used][0]!,
          reason: "site bindings require component props with an object type",
        });
      const members = ObjectType.members(type);
      const collision = members.find(
        (member) => PropertySig.is(member) && used.has(PropertySig.name(member)),
      );
      if (collision !== undefined)
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
          slot: id,
          binding: PropertySig.is(collision) ? PropertySig.name(collision) : [...used][0]!,
          reason: "a site binding conflicts with an existing template prop",
        });
      return {
        root: replaceAt(
          root,
          [ComponentDecl.slots.params, ComponentPropsParam.slots.type],
          node("TypeAnn", [], [node("ObjectType", [], [...members, ...props])]),
        ),
        attrs,
      };
    }
    tracking.replace([ComponentDecl.slots.params]);
    return {
      root: replaceAt(
        root,
        [ComponentDecl.slots.params],
        node(
          "ComponentPropsParam",
          [this.parameter(scope)],
          [node("TypeAnn", [], [node("ObjectType", [], props)])],
        ),
      ),
      attrs,
    };
  }

  expression(
    request: Parameters<FillSession["fillSlot"]>[0],
    expr: NormNode,
    type: ExpressionSlotFact,
    id: string,
    uncovered: (reason: string) => void,
  ): Plain {
    const { table, slot, context } = request;
    const plain = structural(expr);
    const outer = new Map(
      [...(context.server ? [] : (request.outer ?? []))].filter(
        ([name]) => resolve(context.frames, name) === undefined,
      ),
    );
    const scope = [
      ...slot.scope,
      ...[...outer]
        .filter(([name]) => !slot.scope.some((entry) => entry.name === name))
        .map(([name, binder]) => ({ name, type: binder.fact })),
    ];
    const frames: Frames = outer.size === 0 ? context.frames : [outer, ...context.frames];
    const scopeNames = new Set(scope.map((entry) => entry.name));
    const freeNames = new Set(collectDeclFreeReferences(plain));
    for (const name of freeNames) {
      if (scopeNames.has(name)) continue;
      if ((name === "undefined" || isKnownGlobal(name)) && resolve(frames, name) === undefined)
        continue;
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
        slot: id,
        binding: name,
        reason: `${name} is not visible at the slot`,
      });
    }
    // A binder inside the fill is a token, which no renamed binding takes (`finish`), so it captures no slot read.
    const issued = issue(plain);
    const constructions = templateDateConstructions(issued);
    if (constructions.length > 0) this.dateGlobal(id, request.imports);
    for (const construction of constructions) {
      if (construction.text !== undefined) this.dateText(id, construction.text, context, uncovered);
    }
    const queryScope = scope.filter((binding) => freeNames.has(binding.name));
    const profile = this.options.profile;
    const locale = templateLocaleHelperCall(issued);
    if (locale !== undefined && (context.server || profile === "strict")) {
      const runtime = context.server ? "server" : "strict";
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED",
        slot: id,
        runtime,
        helper: locale.helper,
        reason: context.server
          ? `${locale.helper} needs the viewer's locale; the slot is inside a "use server" function`
          : `${locale.helper} needs the viewer's locale; the strict interpreter has no locale formatting`,
      });
    }
    // Only a client site of a relaxed module runs in the viewer's browser with the locale helpers.
    const grammar: TemplateGrammarOptions =
      profile === "relaxed" && !context.server ? { runtime: "relaxed-client" } : {};
    const classification = classifyTemplateExpression(issued, type, scope, grammar);
    if (classification.inGrammar) {
      const check = checkTemplateExpression(issued, type, scope, grammar);
      if (check.ok === false) {
        return this.refuse({
          kind: "refused",
          code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
          slot: id,
          checker: "grammar",
          reason: check.reason,
        });
      }
      if (check.ok === "checker") {
        const verdict = this.options.installedChecker?.({
          template: table.template,
          slot: slot.id,
          fill: issued,
          type,
          scope: queryScope,
          typeContext: table.typeContextImports,
        });
        if (verdict === undefined) uncovered(`type needs a checker verdict (${check.reason})`);
        else if (!verdict.ok) this.refuseVerdict(id, verdict);
      }
      if (!canonicalGrammarExpression(plain))
        uncovered("the expression is not canonical grammar NF");
    } else {
      const verdict = this.options.installedChecker?.({
        template: table.template,
        slot: slot.id,
        fill: issued,
        type,
        scope: queryScope,
        typeContext: table.typeContextImports,
      });
      if (verdict !== undefined && !verdict.ok) this.refuseVerdict(id, verdict);
      uncovered(`outside the template grammar: ${classification.reason}`);
    }
    const templateArrow = context.templateChild && plain.kind === "Arrow";
    return canonicalExpression(plain, frames, templateArrow);
  }

  /**
   * The accessor result fact of a scope-binding slot that a literal is typed from (`of`), recorded printed as that slot's upstream value. The binding
   * resolves as `scopeBinder` resolves it: the slot's own scope, then the parent's, which is not
   * visible inside a server function. A binding visible in neither is left for the fill to refuse
   * (KST_TEMPLATE_FILL_SCOPE_MISMATCH). Refuses KST_TEMPLATE_FILL_TYPE_MISMATCH when the fill is not a scope binding, or when the accessor's result
   * is not a literal's type (`templateLiteralCoreV1`), such as an action (`() => void`) or a
   * `Date` its declaring template may shadow.
   */
  boundResult(
    table: TemplateSlotTable,
    slot: TemplateSlot,
    value: TemplateFillValue | undefined,
    outer: OuterScope | undefined,
    contexts: ReadonlyMap<string, OccurrenceContext>,
    prefix: string,
  ): TypeFact | undefined {
    if (
      slot.kind !== "scope-binding" ||
      slot.source !== undefined ||
      value === undefined ||
      !table.slots.some((row) => row.kind === "literal" && row.dependsOn.includes(slot.id))
    )
      return undefined;
    const id = `${prefix}${slot.id}`;
    if (value.kind !== "scope-binding") {
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: id,
        checker: "grammar",
        reason: "a literal is typed from this slot's accessor; fill it with a scope binding",
      });
    }
    const server = slot.occurrences.some(
      (occurrence) => contexts.get(pathKey(occurrence.path))?.server === true,
    );
    const own = slot.scope.find((entry) => entry.name === value.name)?.type;
    const parent = own !== undefined || server ? undefined : outer?.get(value.name);
    const fact = own ?? parent?.fact;
    if (fact === undefined) return undefined;
    const result = accessorResult(
      fact,
      own !== undefined ? templateShadowsDateV1(table) : parent!.dateShadowed,
    );
    if (result === undefined || templateLiteralCoreV1(result) === undefined) {
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: id,
        checker: "grammar",
        reason: `${value.name} (${printTypeFact(fact)}) is not an accessor returning a string, number, boolean, Date or literal union`,
      });
    }
    return result;
  }

  /**
   * A string literal for a `Date` slot: strict ISO text
   * lowered to `new Date(...)`, which the grammar types `Date`. At a client site a date without a
   * time is the viewer's local midnight (`T00:00:00`), as FilterBar's date bounds are; a date-time
   * lowers as written. The lowered text is checked as any constructed date's (`dateText`).
   */
  dateLiteral(
    id: string,
    text: string,
    context: OccurrenceContext,
    imports: readonly TemplateFillImport[],
    uncovered: (reason: string) => void,
  ): Plain {
    const date = parseTemplateDateLiteral(text);
    if (!date.ok)
      return this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: id,
        checker: "grammar",
        reason: date.reason,
      });
    const lowered = date.time ? text : `${text}T00:00:00`;
    this.dateText(id, lowered, context, uncovered, text);
    this.dateGlobal(id, imports);
    return node("New", [], [node("Ident", ["Date"]), node("Missing"), node("StrLit", [lowered])]);
  }

  /**
   * The text of a constructed `new Date("...")` must name a date (`parseTemplateDateLiteral`); at
   * a server site, which runs in the server's time zone rather than the viewer's, it needs `Z` or an
   * offset; in a strict module it must be `YYYY-MM-DDTHH:mm:ss[.sss]Z`, the only string the strict
   * interpreter's `Date` accepts (KST_INTERPRETED_FORM_UNSUPPORTED at runtime otherwise). Each refuses KST_TEMPLATE_FILL_TYPE_MISMATCH. With the
   * profile unknown, any other text is uncovered, as a client-site locale helper is.
   */
  dateText(
    id: string,
    text: string,
    context: OccurrenceContext,
    uncovered: (reason: string) => void,
    authored = text,
  ): void {
    const date = parseTemplateDateLiteral(text);
    const quoted = JSON.stringify(authored);
    const refuse = (reason: string): never =>
      this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: id,
        checker: "grammar",
        reason,
      });
    if (!date.ok) refuse(date.reason);
    else if (context.server && !date.zone) {
      refuse(
        `${quoted} has no Z or offset; inside a "use server" function the server's time zone is not the viewer's`,
      );
    } else if (!date.utc && this.options.profile === "strict") {
      refuse(
        `${quoted} is not YYYY-MM-DDTHH:mm:ss[.sss]Z, the only date text the strict interpreter constructs`,
      );
    } else if (!date.utc && this.options.profile === undefined) {
      uncovered(
        `${quoted} is not YYYY-MM-DDTHH:mm:ss[.sss]Z and the module's interpreter profile is unknown`,
      );
    }
  }

  /**
   * Code reading the global `Date` (a constructed date, or the template's own `Date.now()`).
   * Refuses KST_TEMPLATE_FILL_SCOPE_MISMATCH when the target module or the fragment's imports bind `Date`, which would
   * capture the read; otherwise records it as a read token so no introduced name can capture it.
   */
  dateGlobal(slot: string, imports: readonly TemplateFillImport[]): void {
    if (
      this.options.reservedNames?.has("Date") === true ||
      imports.some((row) => row.local === "Date")
    ) {
      this.refuse({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
        slot,
        binding: "Date",
        reason:
          "the target module binds Date, which would capture this template's read of the global Date; place it in a module that does not bind Date",
      });
    }
    this.token("Date");
  }

  refuseVerdict(id: string, verdict: Extract<TemplateCheckerVerdict, { ok: false }>): never {
    return this.refuse(
      verdict.code === "KST_TEMPLATE_FILL_TYPE_MISMATCH"
        ? {
            kind: "refused",
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            slot: id,
            checker: verdict.checker,
            reason: verdict.reason ?? "type error",
          }
        : {
            kind: "refused",
            code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
            slot: id,
            binding: verdict.binding,
            reason: verdict.reason ?? "type checker scope error",
          },
    );
  }
}

/** `value` as JSON, cut to a readable length. */
function shortJson(value: JsonValue | undefined): string {
  const text = value === undefined ? "undefined" : JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

const collectionFillReason = (given: string): string =>
  `the slot takes a literal collection name, such as { kind: "literal", value: "books" }, not ${given}`;

/**
 * Why `value` cannot name a collection, undefined when it can. An expression is left to the fill's
 * own check. A dependent slot reads the name, so a caller checks this before those slots.
 */
export function templateCollectionFillMismatchV1(value: TemplateFillValue): string | undefined {
  if (value.kind === "expression") return undefined;
  if (value.kind !== "literal") return collectionFillReason(value.kind);
  return typeof value.value === "string" ? undefined : collectionFillReason(shortJson(value.value));
}

/**
 * Why a literal fill's data does not fit the slot's type, in the slot's terms: a collection slot
 * takes a collection name; any other slot names the member at `path` (`0.header`) and the type it
 * takes. `reason` is the transport validator's failure code.
 */
function literalMismatchReason(
  slot: TemplateSlot,
  value: TemplateLiteralValue,
  reason: string,
  path: readonly string[],
  type: TypeFact,
): string {
  if (slot.source === "schema-collections") return collectionFillReason(shortJson(value));
  const takes = `the slot takes ${printTypeFact(type)}`;
  if (path.length === 0) return `${takes}, not ${shortJson(value)}`;
  const at = path.join(".");
  if (reason === "missing-field") return `${at} is missing; ${takes}`;
  if (reason === "unknown-field") return `${at} is not a member of the slot's type; ${takes}`;
  let member: JsonValue | undefined = value;
  for (const segment of path)
    member =
      member !== null && typeof member === "object"
        ? (member as Readonly<Record<string, JsonValue>>)[segment]
        : undefined;
  return `${at} is ${shortJson(member)}, which does not fit; ${takes}`;
}

/**
 * The hole, or a member chain rooted at it, is the target of an assignment or update, or a leaf of
 * a destructuring assignment pattern.
 */
function assignmentTarget(root: NormNode, path: Path): boolean {
  let at = path;
  while (at.length > 0) {
    const parent = nodeAtPath(root, at.slice(0, -1))!;
    if (parent.kind === "AssignArrayPattern") return true;
    if (at.at(-1) !== 0) return false;
    if (ASSIGNING_KINDS.has(parent.kind)) return true;
    if (parent.kind !== "Member") return false;
    at = at.slice(0, -1);
  }
  return false;
}
/** Kinds whose child 0 is written: an assignment's target, or a pattern element's. */
const ASSIGNING_KINDS: ReadonlySet<string> = new Set([
  "Assign",
  "Update",
  "AssignPatternProp",
  "AssignDefault",
  "AssignRest",
]);

/**
 * The hole is where its replacement certainly takes the hole's type as its contextual type: a JSX
 * attribute value, collection fields, an annotated variable's initializer, or the operand of an
 * author's `as`. Any other position (a member's object, an unannotated initializer, a call argument)
 * is treated as giving none.
 */
function contextuallyTyped(root: NormNode, path: Path): boolean {
  const parent = nodeAtPath(root, path.slice(0, -1));
  const index = path.at(-1);
  if (parent === undefined) return false;
  return (
    (Attr.is(parent) && index === Attr.slots.value) ||
    (CollectionDecl.is(parent) && index === CollectionDecl.slots.fields) ||
    (VarDecl.is(parent) && index === VarDecl.slots.init && VarDecl.type(parent) !== undefined) ||
    (AsExpr.is(parent) && index === AsExpr.slots.operand)
  );
}

/** A string, number or boolean literal, a signed number included. */
function isScalarLiteral(node: Plain): boolean {
  return (
    StrLit.is(node) ||
    NumLit.is(node) ||
    BoolLit.is(node) ||
    (Unary.is(node) && ["-", "+"].includes(Unary.op(node)) && NumLit.is(Unary.operand(node)))
  );
}

/**
 * The unannotated `const` the hole initializes, alone or before `??` (`hole("t") ?? ""`, which
 * `foldNullishDefaults` reduces to the fill).
 */
function unannotatedConstOf(
  root: NormNode,
  path: Path,
): { readonly name: string; readonly nullish: boolean } | undefined {
  let at = path;
  const parent = nodeAtPath(root, at.slice(0, -1));
  const nullish =
    parent !== undefined &&
    Logical.is(parent) &&
    Logical.op(parent) === "??" &&
    at.at(-1) === Logical.slots.left;
  if (nullish) at = at.slice(0, -1);
  const declaration = nodeAtPath(root, at.slice(0, -1));
  if (
    declaration === undefined ||
    !VarDecl.is(declaration) ||
    at.at(-1) !== VarDecl.slots.init ||
    VarDecl.declKind(declaration) !== "const" ||
    VarDecl.type(declaration) !== undefined
  )
    return undefined;
  const target = VarDecl.target(declaration);
  return Ident.is(target) ? { name: Ident.name(target), nullish } : undefined;
}

const TESTED = new WeakMap<NormNode, ReadonlySet<string>>();

/**
 * Each name read in a test the fold may decide: a condition, a logical or equality operand, a
 * `!` operand, or a `const` aliasing it. Names, not bindings: a shadowed one counts too.
 */
function testedNames(root: NormNode): ReadonlySet<string> {
  const cached = TESTED.get(root);
  if (cached !== undefined) return cached;
  const names = new Set<string>();
  const collect = (node: NormNode): void => {
    if (Ident.is(node)) names.add(Ident.name(node));
    forEachChild(node, collect);
  };
  const visit = (node: NormNode): void => {
    if (
      Logical.is(node) ||
      (Binary.is(node) && ["===", "!==", "==", "!="].includes(Binary.op(node))) ||
      (Unary.is(node) && Unary.op(node) === "!")
    )
      return collect(node);
    const init = VarDecl.is(node) ? VarDecl.init(node) : undefined;
    const test = Cond.is(node)
      ? Cond.test(node)
      : If.is(node)
        ? If.test(node)
        : While.is(node)
          ? While.test(node)
          : For.is(node)
            ? For.test(node)
            : init !== undefined && Ident.is(init)
              ? init
              : undefined;
    if (test !== undefined) collect(test);
    forEachChild(node, visit);
  };
  visit(root);
  TESTED.set(root, names);
  return names;
}

/** The slot's `string`, `number` or `boolean` keyword; before `??`, after removing `null` and `undefined`. */
function scalarKeywordOf(fact: TypeFact, nullish: boolean): Plain | undefined {
  let at = fact;
  while (nullish && (at.kind === "nullable" || at.kind === "optional")) at = at.inner;
  return at.kind === "string" || at.kind === "number" || at.kind === "boolean"
    ? node("TypeKeyword", [at.kind])
    : undefined;
}

/**
 * The type holds a literal, tuple or template literal type, which a literal without context loses.
 * References can hide those types behind an alias; retain their verified type conservatively.
 */
function widensWithoutContext(type: Plain): boolean {
  if (
    type.kind === "LiteralType" ||
    type.kind === "TupleType" ||
    type.kind === "TemplateType" ||
    type.kind === "TypeRef" ||
    type.kind === "ImportType"
  )
    return true;
  return someChild(type, (child) => child !== undefined && widensWithoutContext(child));
}

/** The placeholder is the object of a member read (`hole("x").name`), which `place` merges. */
function mergesIntoMember(root: NormNode, occurrence: TemplateSlotOccurrence): boolean {
  if (occurrence.path.at(-1) !== 0) return false;
  const parent = nodeAtPath(root, occurrence.path.slice(0, -1));
  return parent !== undefined && Member.is(parent);
}

/**
 * Every `Ident` atom and JSX head in the tree (names a new import local must avoid). A
 * runtime-analysis walker: type nodes hold no `Ident`.
 */
function identifiers(root: Plain): Set<string> {
  const names = new Set<string>();
  const visit = (current: Plain): void => {
    if (Ident.is(current)) names.add(Ident.name(current));
    if (Element.is(current)) {
      const head = tagBindingRoot(Element.tag(current));
      if (head !== undefined) names.add(head);
    }
    forEachRuntimeChild(current, visit);
  };
  visit(root);
  return names;
}

/** The expression a filled child template contributes at a JSX child slot. */
function inlineRoot(declaration: Plain): Plain | undefined {
  const component = bodyOnlyComponent(declaration);
  if (component !== undefined) {
    const block = ComponentDecl.body(component);
    const only = Block.statementCount(block) === 1 ? Block.statement(block, 0) : undefined;
    const value = only !== undefined && Return.is(only) ? Return.value(only) : undefined;
    return value?.kind === "Element" || value?.kind === "Fragment" ? value : undefined;
  }
  if (
    VarDecl.is(declaration) &&
    VarDecl.declKind(declaration) === "const" &&
    VarDecl.type(declaration) === undefined
  ) {
    const value = VarDecl.init(declaration);
    return value?.kind === "Element" || value?.kind === "Fragment" ? value : undefined;
  }
  return undefined;
}

/** A component with no parameters, return type, type parameters or declarator type: only its body. */
function bodyOnlyComponent(
  declaration: Plain,
): (Plain & { readonly kind: "ComponentDecl" }) | undefined {
  return ComponentDecl.is(declaration) &&
    ComponentDecl.params(declaration) === undefined &&
    ComponentDecl.returnType(declaration) === undefined &&
    ComponentDecl.typeParams(declaration) === undefined &&
    ComponentDecl.declaratorType(declaration) === undefined
    ? declaration
    : undefined;
}

/** Omit an optional slot: its attribute (prop) or the child itself. */
function drop(root: Plain, occurrence: TemplateSlotOccurrence): Plain {
  const at = occurrence.placement === "prop" ? occurrence.path.slice(0, -1) : occurrence.path;
  if (occurrence.placement !== "prop" && occurrence.placement !== "child") {
    throw new TemplateTableError(
      `an optional slot at ${pathKey(occurrence.path)} is neither a prop nor a child`,
    );
  }
  return spliceAt(root, at.slice(0, -1), at.at(-1)!, 1, []);
}

/**
 * Replace the placeholder at the occurrence, merging enclosing member reads. Returns the new root, the placed node, and why the placement is
 * uncovered, if it is.
 */
function place(
  root: Plain,
  occurrence: TemplateSlotOccurrence,
  fill: Plain,
  context: OccurrenceContext,
  /** Renamed annotated `props` parameters of enclosing templates (a child's parent scope). */
  outerProps: ReadonlySet<string>,
): { readonly root: Plain; readonly node: Plain; readonly at: Path; readonly uncovered?: string } {
  let at: Path = occurrence.path;
  let value = fill;
  // `hole(...).a.b` filled with a prop or template read is one `PropRead`; a bare annotated
  // `props` followed by members becomes `PropRead[members]`.
  const identName = Ident.is(value) ? Ident.name(value) : undefined;
  const propsIdent =
    identName !== undefined &&
    (outerProps.has(identName) ||
      context.frames.some((frame) =>
        [...frame.values()].some(
          (binder) => binder.category.kind === "props" && binder.renamed === identName,
        ),
      ));
  if (PropRead.is(value) || propsIdent) {
    const members: string[] = [];
    while (at.length > 0 && at.at(-1) === Member.slots.object) {
      const parent = nodeAtPath(root, at.slice(0, -1))!;
      if (!Member.is(parent)) break;
      members.push(Member.name(parent));
      at = at.slice(0, -1);
    }
    if (members.length > 0) {
      value = node("PropRead", [
        ...(PropRead.is(value) ? [PropRead.root(value), ...PropRead.path(value)] : []),
        ...members,
      ]);
    }
  }
  if (context.constArrow !== undefined && at === occurrence.path && Arrow.is(value)) {
    const declarationPath = at.slice(0, -1);
    const declaration = nodeAtPath(root, declarationPath)!;
    const target = VarDecl.is(declaration) ? VarDecl.target(declaration) : undefined;
    if (target === undefined || !Ident.is(target))
      throw new TemplateTableError("a const arrow slot is not a named const initializer");
    if (usesServer(value)) {
      return {
        ...replaced(root, at, value),
        uncovered: 'a "use server" const arrow is verified by normalization',
      };
    }
    if (context.constArrow === "module" && /^[A-Z]/u.test(Ident.name(target))) {
      return {
        ...replaced(root, at, value),
        uncovered: "a capitalized module const arrow is a component; verified by normalization",
      };
    }
  }
  return replaced(root, at, value);
}

function replaced(
  root: Plain,
  at: Path,
  value: Plain,
): { readonly root: Plain; readonly node: Plain; readonly at: Path } {
  return { root: replaceAt(root, at, value), node: value, at };
}

function usesServer(arrow: Plain & { readonly kind: "Arrow" }): boolean {
  const body = Arrow.body(arrow);
  const first =
    Block.is(body) && Block.statementCount(body) > 0 ? Block.statement(body, 0) : undefined;
  const directive =
    first !== undefined && ExprStmt.is(first) ? ExprStmt.expression(first) : undefined;
  return (
    directive !== undefined && StrLit.is(directive) && StrLit.value(directive) === "use server"
  );
}

/**
 * `locals` (in pre-order) sorted by name, each with its `privateNames` key: its name for the first
 * binder of the name, `<name>@<n>` for the nth (n >= 2).
 */
function recordKeys(
  locals: readonly { readonly name: string; readonly placeholder: string }[],
): { readonly name: string; readonly placeholder: string; readonly record: string }[] {
  const seen = new Map<string, number>();
  return locals
    .map((local) => {
      const ordinal = (seen.get(local.name) ?? 0) + 1;
      seen.set(local.name, ordinal);
      return { ...local, record: ordinal === 1 ? local.name : `${local.name}@${ordinal}` };
    })
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/** `retained` when it is an identifier `free` takes, else the first of `base`, `base2`, `base3`, … `free` takes. */
function allocatePrivateName(
  base: string,
  retained: string | undefined,
  free: (name: string) => boolean,
): string {
  if (
    retained !== undefined &&
    IDENTIFIER.test(retained) &&
    !NOT_PARAMETERS.has(retained) &&
    free(retained)
  )
    return retained;
  let name = base;
  for (let number = 2; !free(name); number += 1) name = `${base}${number}`;
  return name;
}

/**
 * `root` with every placeholder of `names` replaced in every atom (an Ident, a binder, a JSX
 * head, a `PropRead` root, type text). Only placeholders contain `fence`, and each is a whole
 * identifier run of its atom. A structural rewriter: every child.
 */
function respell(root: Plain, names: ReadonlyMap<string, string>, fence: string): Plain {
  const respellNode = (current: Plain): Plain => {
    const children = mapChildren(current, respellNode);
    const spelled = current.atoms.some((atom) => atom.includes(fence));
    if (!spelled && children.every((child, index) => child === childAt(current, index)))
      return current;
    const atoms = spelled
      ? current.atoms.map((atom) =>
          atom.includes(fence)
            ? atom.replace(/[A-Za-z0-9_$]+/gu, (run) => names.get(run) ?? run)
            : atom,
        )
      : current.atoms;
    return { ...withChildren(current, children), atoms };
  };
  return respellNode(root);
}

/** Readable declaration-name part; slot ids need not themselves be identifiers. */
function pascalCase(text: string): string {
  return (
    text
      .split(/[^A-Za-z0-9]+/u)
      .filter(Boolean)
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join("") || "Child"
  );
}

/** The fillable child shape, shared by fill refusal and host candidate discovery. */
export function templateChildShapeV1(table: TemplateSlotTable): "inline" | "declared" | undefined {
  if (inlineRoot(table.nf) !== undefined) return "inline";
  return bodyOnlyComponent(table.nf) !== undefined ? "declared" : undefined;
}
