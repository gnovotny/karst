/**
 * Template fills into a program,
 * durable or ephemeral: heads, retained NF and saves go through the store holding the program,
 * so a covered fill into an unsaved head takes the same fast path.
 *
 * `fillProgramTemplateV1` fills one prepared template against exactly `expectedHead` and
 * saves the successor:
 *
 * 1. `expectedHead` is the head (KST_PROGRAM_HEAD_CONFLICT otherwise); then its retained NF at the current durable
 *    occurrence (a miss normalizes once).
 * 2. The table: a library template admitted once per service (`loadLibraryTemplatesV1`), or a
 *    project template prepared lazily from the retained module (`templateOrigin: "project"`),
 *    reused while that module's identity (`moduleIdentity`: NF id, import manifest and unresolved
 *    project imports) is
 *    unchanged (hole types are spelled text, so a dependency's edit cannot change the table).
 *    Project tables in child-template fills are references only: each is replaced by the table
 *    the service prepares from the current module, and refuses KST_TEMPLATE_NOT_FOUND `template-not-found`
 *    when that module no longer holds the same declaration.
 * 3. Fills: declared parent values and named schema sources are completed by
 *    `libraryTemplateFillsV1` (library tables are recognized by identity). Ordinary defaults
 *    and action text stay in the template source.
 * 4. Specialization: the occurrence's accepted collection facts (`generateProjectCollectionTypings`
 *    over its application NF), cached per occurrence; tables are specialized through
 *    `specializationCacheV1` and read through `lookupTemplateSlotV1`. A set that creates
 *    collections specializes its other fills against the candidate schema instead (below).
 * 5. The checker: a first fill records every query the grammar checker defers; they are checked in one
 *    snippet module whose prelude declares the collection registry; a second fill receives the
 *    verdicts. Without a verdict the slot stays uncovered: no checker, a checker failure (launch,
 *    history load, close), a held check, or a slot whose type or scope names something the prelude
 *    does not declare (for example a project type `Mode`), which is never a fill's type error.
 * 6. Placement (`placeFilledTemplate`) and the NF executor over the retained NF. A trusted outcome
 *    (`isTrustedNfOutcomeV1`) is submitted with its covered NF, so assembly takes the fast path;
 *    anything else is submitted as printed text and assembled like a text edit.
 * 7. Project template qualification (see `qualifiedProjectTemplates`): the first fill of each
 *    project template per program profile takes the normal path even when covered.
 * 8. Runtime: the filler receives the target module's interpreter profile (`moduleProfile`), so a
 *    locale-helper fill is covered at a client site of a relaxed module and refuses KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED in a
 *    strict module or inside an inline `"use server"` function. Each fill of a set gets its own
 *    module's profile (`targetProfile`); a draft's directives are read from the draft source, and a
 *    create basis has no saved admission configuration, so its profile is unknown.
 *
 * The fill is two steps: `prepare` places the fill and prepares the submission without writing,
 * and the service's `savePrepared` saves it. The program source target saves through its own
 * recoverable plan (`program-source-target.ts`); `fill` runs both steps for host callers. A saved
 * preparation records its project templates as qualified (`saved`).
 *
 * Fill values may also take the agent's forms: an expression as TSX text, lowered to grammar-form
 * NF in isolation (`lowerTemplateExpressionSourceV1`; text that does not lower refuses KST_TEMPLATE_FILL_TYPE_MISMATCH
 * naming the slot), and a child template by reference instead of by table.
 *
 * `list` and `read` are the catalog: the admitted library templates and the application's
 * templates with their descriptions and caller slots, and one template's slots with their
 * candidates under partial fills (specialization lookups and named sources).
 *
 * A fill set (`prepareSet`, `fillSet`) fills several templates
 * against one basis (`FillBasis`, read once), places them in one executor batch and prepares one
 * submission; it is covered only when every fill is. A fill placed into a module or declaration
 * another fill of the set creates refuses KST_TEMPLATE_FILL_SET_CONFLICT. A single fill is the one-fill set. A set entry
 * may be a blueprint create, which joins the batch as its part fills.
 * A set with collection fills and other fills is prepared in two stages on its one basis:
 * the collection fills are placed on an in-memory copy of the basis NF, and the
 * other fills are specialized, type-checked (with that schema's prelude) and route-linked against
 * the schema those candidate files declare. Every operation still runs as one batch from the
 * basis, so a page over a new collection saves with it in one revision, and a refusal saves nothing.
 *
 * A set may also fill unsaved source: `source` is the
 * complete program source of a working draft formed from `expectedHead`, or, with `expectedHead:
 * null`, a program without a saved head, whose basis is the synthesized entry
 * (`programEntryV1`). That source is normalized with the current durable application as
 * submission normalizes it (`sourceNf`). `applySet` places the fills and returns the complete
 * program source for the draft, preparing nothing; `prepareSet` on a null head prepares a create.
 * Unsaved source never takes the covered fast path: its unchanged modules never qualified.
 *
 * Instance keys are derived from the program, head, template, placement path and the fill's index
 * in its set unless the caller names one, numbered past the instance keys the source owner holds.
 * No name in the code depends on a key: a name collision (KST_EDIT_OPERATION_REFUSED `name-collision`, from
 * the filler or from `declaration.create`) refuses, and its repair is another name.
 *
 * Request defects throw: an unknown slot or a malformed instance key (`TemplateFillRequestError`
 * from `@karst/nf-transform`), or a placement the filled
 * declaration cannot take.
 */
import type { AppLowContrastV1 } from "@karst/authoring-surface/app-theme-contrast";
import type { SessionCatalogValuesV1 } from "./session-catalog-values.js";
import type { InstalledPackageTypesV1 } from "@karst/authoring/installed-package-types";
import { executionDirectivesOfModuleV1 } from "@karst/authoring/program-admission";
import { TS_UNRESOLVED_NAME_CODES_V1 } from "@karst/authoring/project-authoring-wire";
import { generateProjectCollectionTypings } from "@karst/authoring/project-collection-typings";
import { hashCanonicalId } from "@karst/crypto";
import { workCount, workMark, workUnobserved } from "@karst/crypto/work";
import {
  fillTemplate,
  templateCollectionTitleSlotV1,
  templateCollectionOptionalFieldsV1,
  templateSlotActiveV1,
  templateChildShapeV1,
  lowerTemplateExpressionSourceV1,
  filledTemplateInstanceModuleV1,
  freeModuleStemV1,
  placeFilledTemplate,
  templatePlacementSiteV1,
  prepareTemplate,
  printTopLevelDecl,
  SINGLE_SOURCE_PRINT_SPECIFIERS,
  TemplateFillRequestError,
  templateUnknownSlotErrorV1,
  type DtsServingProjection,
  type FilledTemplate,
  type FilledTemplatePlacement,
  type NormFile,
  type NormProject,
  type TemplateCheckerQuery,
  type TemplateCheckerVerdict,
  type TemplateImportRequirement,
  authenticatedAuthoredSourceTextOf,
  type TemplateFillOptions,
  type TemplateFillResult,
  type TemplateOptionalFieldV1,
  type TemplateFillValue,
  type TemplateSlot,
  type TemplateSlotKind,
  type TemplateSlotTable,
  type TemplateSpecializationLookup,
  type TemplateUncoveredFill,
  templateAccessorResultV1,
  templateAnyAccessorFactV1,
  templateShadowsDateV1,
  templateLiteralCoreV1,
  templateAccessorMismatchV1,
  templateValueAccessorFactV1,
  NormalizeError,
  exportedValueNamesV1,
  collectionStatementFromNode,
  nativeModuleTagSlotsV1,
  nfOccurrenceV1,
} from "@karst/nf-transform";
import {
  importLocalsOfRoot,
  nfFileRoutePageRowsV1,
  nfRouteLinkPathsV1,
  nfRouteOfComponentV1,
  nfRouteParamPathsV1,
  nfRouteParamsOfTargetV1,
  nfRouterModuleBoundNamesV1,
  type NfCollectionFieldV1,
  type NfModuleChangeV1,
  type NfMovedDeclarationV1,
  type NfNodeHandleV1,
  type NfOperandV1,
  type NfOperationResultV1,
  type NfOperationV1,
  type NfPlacementV1,
  type NfOperationsInputV1,
  type NfRefactorOperationV1,
  type NfRouteParamsTargetV1,
  type NfRouteRefV1,
  routeMatchPathV1,
  routeRecordParamV1,
} from "@karst/nf-transform/nf-operations";
import { formatAuthoredSiteHandle, type AuthoredSiteAddress } from "@karst/atlas";
import type { InstalledTypeCheckerV1 } from "@karst/ts-checker";
import type { ProcessLauncher } from "@karst/os";
import {
  checkTemplateExpression,
  collectDeclFreeReferences,
  declarationLocalNames,
  type ExpressionSlotFact,
  holeCallName,
  holeImportFacts,
  isImportStatement,
  isServerModuleExport,
  instanceMetadataV1,
  instanceRecordFromNodeV1,
  printTypeFact,
  resolveModuleExecutionSelection,
  walkLexicalScopes,
  type AdmissionConfigurationV1,
  type InterpreterExecutionDefaults,
  type InterpreterProfile,
  type ModuleExecutor,
  type NormNode,
  type ScopeBindingFact,
  type TypeFact,
  assemblyRecordOfModuleV1,
  catalogRecordMarkersNamingV1,
  collectionFieldRefusalV1,
  enumValueColorsV1,
  moduleStatements,
  projectPathSet,
  type CatalogRecordResolverV1,
  type CatalogRecordV1,
} from "@karst/nf-core";
import { acceptedModuleNfV1 } from "@karst/authoring/accepted-project-history";
import {
  Call,
  ComponentDecl,
  ImportDecl,
  Instance,
  NamespaceImportDecl,
} from "@karst/nf-core/nodes";

import {
  catalogRecordResolverOfHistoryV1,
  issueCatalogSourceEvidenceV1,
  type CatalogSourceEvidenceClaimV1,
} from "@karst/authoring/program-admission";
import {
  ownSourceTargetNfEditV1,
  type SourceTargetBlueprintPartOutcomeV1,
  type SourceTargetCatalogAppendV1,
  type SourceTargetCatalogUpdateQueryV1,
  type SourceTargetComponentRefV1,
  type SourceTargetNfEditOperationV1,
  type SourceTargetNfEditV1,
  type SourceTargetTemplateFillValueV1,
  type SourceTargetTemplateFillsV1,
  type SourceTargetTemplatePlacementV1,
  type SourceTargetTemplateRefV1,
  type SourceTargetUpdateFillsV1,
} from "@karst/authoring-surface/source-target-contract";
import {
  applicationModuleStemV1,
  formatApplicationNodeIdV1,
  ownApplicationWriteRequestV1,
  type ApplicationCreatedAssemblyV1,
  type ApplicationCreatedInstanceV1,
  type ApplicationFieldPlaceV1,
  type ApplicationReplannedPartV1,
  type ApplicationNodeIdV1,
  type ApplicationOperationV1,
  type ApplicationRefV1,
  type ApplicationUnlinkedReasonV1,
} from "@karst/authoring-surface/application-projection-contract";
import { APP_CONFIG_PATH_V1 } from "@karst/authoring-surface/app-settings";
import { appSettingsEditV1, readAppSettingsV1 } from "./app-settings-write.js";
import {
  applicationCollectionAreaV1,
  applicationEntryHoldsRefV1,
  applicationFillsHoldRefV1,
  applicationPlacementHoldsRefV1,
  applicationSupportedEntriesV1,
  isApplicationAreaWriteV1,
  lowerApplicationWriteV1,
  type ApplicationAreaWriteOperationV1,
  type ApplicationBatchV1,
  type ApplicationCreateAreaV1,
  type ApplicationFieldHeadersV1,
  type ApplicationWriteLoweredEntryV1,
  type ApplicationWriteLoweringV1,
} from "./application-write.js";
import {
  applicationCreateAppendsV1,
  applicationRefDiagnosticV1,
  foldApplicationBatchV1,
  isApplicationRefV1,
  type ApplicationCreateEntryV1,
  type ApplicationPartAppendV1,
} from "./application-batch-refs.js";
import type {
  NativeAcceptedProjectHistory,
  ProjectSnapshotV3,
} from "@karst/authoring/project-session";
import {
  executeProjectNfOperationsOnV1,
  projectCatalogMembershipV1,
  type NfOperationsRunV1,
} from "./project-nf-authoring.js";
import {
  applicationNfWritablePathV1,
  programWritablePathV1,
  projectNfWritablePathV1,
} from "@karst/authoring-surface/source-write-paths";
import { sourceTypePortV1 } from "./source-type-port.js";
import { collectionPageLabelV1, pageLinkLabelsV1 } from "./page-link-labels.js";
import { DEFAULT_KARST_ENTRY_MODULE } from "./definition.js";
import {
  basisRenderScopesV1,
  sourceDeclarationFactsV1,
  sourceElementFactsV1,
  sourceElementLiteralSlotsV1,
  sourceElementReferencesV1,
  sourceFinalSiteV1,
  sourceFragmentAtV1,
  sourceNfEditGuardV1,
  sourceNodeAtV1,
  sourceExportedComponentRefusalV1,
  sourceMovedDeclarationGuardV1,
  sourceOwnershipFirstV1,
  sourceRecordReferenceRefusalV1,
  sourceRenamedModuleBindingsV1,
  sourceUnreferencedDeclarationsV1,
  sourceValuePlaceV1,
  type RenderScopeBasisV1,
  type SourceDeclarationFactsV1,
  type SourceEditPlaceV1,
  type SourceUnreferencedDeclarationV1,
  type SourceElementFactsV1,
  type SourceElementLiteralSlotV1,
  type SourceStatementSiteV1,
} from "./source-element-edit.js";
import { sourceRefactorInstanceGuardV1 } from "./source-instance-guards.js";
import {
  installedMeasurementStartNs,
  publishInstalledMeasurement,
} from "./installed-measurement.js";
import { canonicalJson, type JsonValue } from "./atomic-store.js";
import {
  catalogAssemblyPartRowV1,
  catalogAssemblyRecordV1,
  catalogBatchPlanViewV1,
  catalogChangeSetLostEntryV1,
  catalogPartAppendsV1,
  catalogRecordNamesV1,
  catalogReuseAssertV1,
  catalogReuseJsonV1,
  createCatalogInstancesV1,
  markCatalogInstanceFillV1,
  sentCatalogAssemblyUpdateV1,
  sentCatalogInstanceUpdateV1,
  withSentCatalogInstanceFillsV1,
  type CatalogHistoryFoundV1,
  type CatalogHistoryPortV1,
  type CatalogHistorySearchV1,
  type CatalogInstanceQueryV1,
  type CatalogAppendV1,
  type CatalogBatchEntryV1,
  type CatalogBatchFoldV1,
  type CatalogBatchResultV1,
  type CatalogReplannedPartV1,
  type CatalogInstanceDiagnosticV1,
  type CatalogCreateLinksV1,
  type CatalogInstanceResultV1,
  type CatalogRemovalV1,
  type CatalogItemResolverV1,
  type CatalogOwnedDeclarationV1,
  type CatalogPartPlacementRequestV1,
  type CatalogPartPlacementResultV1,
  catalogAreaTagsOnlyV1,
  type CatalogPartAppendedV1,
  type CatalogStaleFieldsV1,
} from "./catalog-instance.js";
import {
  instanceSlotOnlyMergedV1,
  instanceSlotOnlyV1,
  instanceSlotPathV1,
  instanceSlotWritesV1,
} from "@karst/authoring-surface/instance-slots";
import {
  enumValuesAddedV1,
  enumValueNamedByInstanceV1,
  enumValuesChangeOfV1,
  type EnumValuesChangeV1,
  type EnumValuesMergedV1,
} from "./enum-widening.js";
import { cardHiddenHeadersV1, type CardHiddenHeadersV1 } from "./card-headers-notice.js";
import {
  enumValueRemovedRewriteV1,
  fieldDeclaredAsSentV1,
  fieldDeclaredRewriteV1,
} from "./collection-write-rewrites.js";
import type { ApplicationWriteRewriteRowV1 } from "@karst/authoring-surface/application-write-rewrite";
import { readableLabel } from "@karst/catalog/readable-label";
import {
  blueprintPartSlotParamV1,
  collectionBlockedInstancesV1,
  collectionDecimalsChangeOfV1,
  collectionDecimalsPlacesV1,
  collectionEnumValuePlacesV1,
  collectionEnumValuesNodeV1,
  collectionFieldPlacesV1,
  collectionPlacesV1,
  type CollectionEnumValuePlaceV1,
  type CollectionFieldPlacesResultV1,
  type CollectionPlacesResultV1,
  type CollectionV1,
} from "./collection-places.js";
import {
  blueprintBorrowRefusalV1,
  blueprintPartOffRefusalV1,
  blueprintCollectionParamsV1,
  blueprintFieldParamValuesV1,
  blueprintCollectionOfV1,
  blueprintBorrowedCollectionV1,
  blueprintDeclaredCollectionV1,
  blueprintFieldKindDiagnosticV1,
  blueprintFieldKindRefusalV1,
  blueprintKeepsV1,
  blueprintOptionalComponentDiagnosticV1,
  blueprintFieldCandidatesDiagnosticV1,
  blueprintParamDiagnosticV1,
  blueprintPartPlacementKindV1,
  blueprintRequestFillsV1,
  expandBlueprintV1,
  fieldRuleRefusalLineV1,
  filledCollectionFieldsV1,
  readBlueprintV1,
  templateCollectionReuseRefusalV1,
  type BlueprintPlacementKindV1,
  type BlueprintRawFillsV1,
  type BlueprintReadPartV1,
} from "./catalog-blueprint.js";
import { rewriteParamsV1 } from "./application-write-rewrite.js";
import { hasComponentParamCandidateV1 } from "./recipe-expansion.js";
import {
  LIBRARY_BLUEPRINT_RECORDS,
  type LibraryBlueprintParamV1,
  type LibraryBlueprintRecordV1,
} from "./blueprints.gen.js";
import {
  libraryFilterFieldCandidatesV1,
  catalogTemplateVersionV1,
  libraryFieldToneCandidatesV1,
  libraryTemplateSourceV1,
  LIBRARY_SHOWN_TEXT_PROPS_V1,
  LIBRARY_TEMPLATE_ICONS_V1,
  templateCollectionPresetV1,
  libraryTemplateUpstreamV1,
  libraryPassedV1,
  libraryPassesThroughV1,
  libraryCollectionFillRefusalV1,
  libraryProvidedFillsV1,
  libraryHostBoundFillsV1,
  type LibraryRowsSourceV1,
  libraryRelationshipKeyedFillsV1,
  libraryTemplateFillsV1,
  libraryRecordedSchemaFillsRefreshedV1,
  type LibraryStaleEntriesV1,
  libraryTemplateIdentityV1,
  libraryTemplateChildAllowedV1,
  isLibraryStubModuleV1,
  templateSlotParentScopeV1,
  loadLibraryTemplatesV1,
  ASKED_FORMS,
  type LibraryTemplateIdentityV1,
  type LibraryTemplateSourceFactsV1,
  type LibraryTemplateRecordV1,
  type LibraryTemplatesV1,
} from "./library-templates.js";
import {
  programCoveredNfV1,
  programDiagnosticOfNfV1,
  type ProgramMaterialV1,
} from "./program-assembly.js";
import type { ProgramId, ProgramSourceFile } from "@karst/authoring-surface/program-id";
import {
  executeProgramNfOperationsOnV1,
  executeProgramNfOperationsV1,
  programHeadV1,
  nfExecutedModuleChangesV1,
  nfOperationTextsV1,
  writtenPaths,
  type ProgramNfAuthoringPortsV1,
  type ProgramNfExecutedV1,
  type ProgramNfOperationsResultV1,
  type ProgramNfSourceV1,
} from "./program-nf-authoring.js";
import {
  programCatalogRecordResolverV1,
  type AcceptedProjectRevisionSelectorV2,
  type ProgramDiagnostic,
  type ProgramRevisionId,
  type ProgramRevisionRecord,
} from "./program-store.js";
import { changedModulesV1 } from "./catalog-record-writes.js";
import {
  filePageRoutePathV1,
  filePagesRenderPropV1,
  filePageTargetV1,
  jsxPlacementOf,
  filePageTemplateV1,
  type FilePagesRenderPropV1,
  type AssemblyPagePartV1,
  type FilePageTargetV1,
  type SameEntryPagesV1,
} from "./file-page-placement.js";
import {
  COLLECTION_KEY_V1,
  COLLECTION_MODULE_DIRECTORY_V1,
  COMPONENT_MODULE_DIRECTORY_V1,
  collectionRoutePathV1,
  generatedModulePathV1,
} from "@karst/authoring-surface/generated-paths";
import type {
  LoadedAcceptedOccurrence,
  ProgramCreateSubmission,
  ProgramPrepareSubmissionResultV1,
  ProgramPreparedSubmissionV1,
  ProgramRetainedNfResultV1,
  ProgramSubmissionResult,
  ProgramUpdateSubmission,
} from "./program-service.js";
import {
  createTemplateExpressionCheckerV1,
  templateSlotTypeTextV1,
  type TemplateExpressionCheckerV1,
  type TemplateExpressionFillV1,
  type TemplateExpressionLaunchV1,
} from "./template-expression-check.js";
import {
  checkTemplateSlotFillV1,
  lookupTemplateSlotV1,
  specializationCacheV1,
  templateFieldKindV1,
  templateMultipleEnumV1,
  templateWhereTypeTextV1,
  templateWhereFieldsV1,
  templateRowKeyFieldsV1,
  templateStoredKeyV1,
  type TemplateSchemaFactsV1,
} from "@karst/nf-transform/template/specialization";
import { libraryKindHintV1 } from "./library-kind-hint.js";

/** A not-found message, or with the library's kind of the name in place of choosing another. */
const withKindHint = (message: string, hint: string | undefined): string =>
  hint === undefined
    ? message
    : `${message.replace(/; choose one template_search lists$/u, "")}. ${hint}`;

/** The NF module at a path of the current authored head (`acceptedModuleNfV1`). */
type ResultModulesV1 = (path: string) => NormNode | undefined;

/** A batch's type lookup, which `component.extract` reads (`NfOperationsInputV1`). */
type NfTypeLookupV1 = NonNullable<NfOperationsInputV1["typeOf"]>;

/** Which template to fill: a `karst/templates` export, or an exported template in application source. */
export type ProgramTemplateRefV1 =
  | { readonly library: string }
  | { readonly project: { readonly path: string; readonly export: string } };

/**
 * One caller fill: a `TemplateFillValue`, or one of the agent's forms, an expression as TSX text
 * (`(row) => row.done`) or a child template by reference.
 */
type ProgramTemplateChildV1 = (
  | { readonly template: ProgramTemplateRefV1 }
  | { readonly table: TemplateSlotTable }
) & {
  readonly key?: string;
  readonly fills: Readonly<Record<string, ProgramTemplateFillValueV1>>;
};

export type ProgramTemplateFillValueV1 =
  | Exclude<TemplateFillValue, { readonly kind: "child-template" | "child-list" }>
  | { readonly kind: "expression"; readonly source: string }
  | (ProgramTemplateChildV1 & { readonly kind: "child-template" })
  | { readonly kind: "child-list"; readonly items: readonly ProgramTemplateChildV1[] };

/**
 * A placement as a create requests it: a route placement may leave out `path`, which under file
 * pages is the route file its route path implies (`expandEntries`); a route table refuses it.
 */
export type ProgramTemplatePlacementRequestV1 =
  | FilledTemplatePlacement
  | (Omit<Extract<FilledTemplatePlacement, { readonly kind: "route" }>, "path"> & {
      readonly path?: undefined;
    });

/** One template fill: the template, its caller fills, where it goes and its instance key. */
export interface ProgramTemplateFillV1<
  P extends ProgramTemplatePlacementRequestV1 = FilledTemplatePlacement,
> {
  readonly template: ProgramTemplateRefV1;
  /** Caller fills by slot id. */
  readonly fills: Readonly<Record<string, ProgramTemplateFillValueV1>>;
  /** Into the program: a new program module, or a declaration (and `<Name />`) in an existing one. */
  readonly placement: P;
  /** `[A-Za-z0-9]{1,32}`; derived when absent. */
  readonly instanceKey?: string;
  /** Explicit free declaration identifier; otherwise derived from the template and key fills. */
  readonly name?: string;
}

/**
 * A blueprint create: `placeOn` expands it into
 * its part fills, which join the set's batch, marks every part root with its assembly backlink
 * and creates the assembly module with its record. Parts are placed by part key: a component part
 * needs a placement; a page part defaults to a new route module at its derived route, a collection
 * part to a new module. The assembly module's path is derived.
 */
interface ProgramBlueprintFillV1 {
  readonly blueprint: string;
  /** Parameter values by name; declared defaults fill the rest (KST_BLUEPRINT_PARAM_INVALID). */
  readonly params: Readonly<Record<string, JsonValue>>;
  readonly placements?: Readonly<Record<string, ProgramTemplatePlacementRequestV1>>;
  /** Children its kept parts take beyond the blueprint's, recorded as their appends record them (`catalogPartAppendsV1`). */
  readonly appends?: readonly ApplicationPartAppendV1[];
}

/** One entry of a fill set: a template fill or a blueprint create. */
export type ProgramTemplateSetEntryV1 =
  | ProgramTemplateFillV1<ProgramTemplatePlacementRequestV1>
  | ProgramBlueprintFillV1;

export interface ProgramTemplateFillRequestV1 extends ProgramTemplateFillV1 {
  readonly programId: ProgramId;
  readonly expectedHead: ProgramRevisionId;
}

/**
 * Several fills against one basis, saved as one revision. A fill's placement must not target
 * content another fill of the set creates (KST_TEMPLATE_FILL_SET_CONFLICT).
 */
export type ProgramTemplateFillSetRequestV1 = {
  readonly programId: ProgramId;
  /** Placed in this order; at least one. */
  readonly fills: readonly ProgramTemplateSetEntryV1[];
} &
  /** Into the settled head. */
  (
    | {
        readonly expectedHead: ProgramRevisionId;
        readonly source?: undefined;
        readonly persistence?: undefined;
      }
    /**
     * Creating a program without a settled head from `source`, its create basis
     * (`programEntryV1`). Unsaved source with a settled head is a working draft, which only
     * `applySet` fills: preparing it would save the draft without its Accept. `ephemeral` creates a
     * live ephemeral program's first revision in its memory store; durable when
     * omitted.
     */
    | {
        readonly expectedHead: null;
        readonly source: readonly ProgramSourceFile[];
        readonly persistence?: "ephemeral";
      }
  );

/**
 * What a fill set or catalog read is formed against: the saved head, or unsaved complete program
 * source (a working draft formed from `expectedHead`, or with a null head a draft or create basis).
 */
interface ProgramTemplateBasisV1 {
  readonly programId: ProgramId;
  readonly expectedHead: ProgramRevisionId | null;
  readonly source?: readonly ProgramSourceFile[];
}

/** Exact application basis; schema is always read from the accepted occurrence. */
interface ProjectTemplateBasisV1 {
  readonly kind: "project";
  readonly snapshot: ProjectSnapshotV3;
  readonly source?: readonly ProgramSourceFile[];
}
type SourceTemplateBasisV1 = ProgramTemplateBasisV1 | ProjectTemplateBasisV1;
export interface ProjectTemplateFillPortsV1 {
  readonly templates: ProgramTemplatePortsV1;
  /**
   * `readHistoryPage` walks accepted revisions for an assembly `recreate`; operand markers resolve
   * against `readCatalogRecords`.
   */
  readonly history: Pick<
    NativeAcceptedProjectHistory,
    "loadAcceptedRevision" | "readHistoryPage" | "readCatalogRecords"
  >;
  readonly currentSnapshot: () => ProjectSnapshotV3 | null;
  /** Exact accepted NF retained or restored by the host; no local normalization fallback. */
  readonly acceptedNormProject: (
    snapshot: ProjectSnapshotV3,
  ) => Promise<
    | { readonly kind: "available"; readonly project: NormProject }
    | { readonly kind: "refused"; readonly diagnostics: readonly ProgramDiagnostic[] }
  >;
  /**
   * Normalize only a caller's unsaved draft, once per request. `draft` names its accepted basis
   * when the caller holds no authoring queue, so the retained accepted facts may serve the read.
   */
  readonly normalize: (
    files: readonly ProgramSourceFile[],
    draft?: {
      readonly snapshot: ProjectSnapshotV3;
      readonly accepted: readonly ProgramSourceFile[];
    },
  ) => Promise<import("@karst/nf-transform").NormProject>;
  /** The project's `authoring.autoReprint`: a batch prints every module it changes whole. */
  readonly autoReprint?: boolean;
  /** The project's configured entry module (`karst.config.json` `entry`). */
  readonly entryModule?: string;
  /** The installed package declarations a batch's `component.extract` types its props against. */
  readonly installedPackageTypes?: () => InstalledPackageTypesV1 | undefined;
  /**
   * The placeholder files of the project's recorded starter, path to the starter's text
   * (`recordedStarterPlaceholders`): a page fill at the URL of one whose source is still exactly
   * that text replaces it. None when absent.
   */
  readonly starterPlaceholders?: () => ReadonlyMap<string, string>;
}
/**
 * An update as the source-target layer retains it: a template instance's or an assembly's, with
 * the request's changes and its placements in the tool's form, resolved here. The core refuses
 * the changes its object does not take.
 */
export type CatalogInstanceUpdateQueryV1 = SourceTargetCatalogUpdateQueryV1;
type CatalogInstanceUpdateAppliedV1 =
  | {
      readonly kind: "applied";
      readonly executed: ProgramNfExecutedV1;
      readonly files: readonly ProgramSourceFile[];
      readonly catalogEvidence: CatalogSourceEvidenceClaimV1;
      readonly covered: boolean;
      readonly unqualified: boolean;
      readonly projectTemplates: readonly string[];
      /** How the update wrote each module, against the saved source it ran over. */
      readonly modules: readonly NfModuleChangeV1[];
      /** An assembly update: the override addresses of each part it turned off. */
      readonly dropped?: Readonly<Record<string, readonly string[]>>;
    }
  | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>;
type CatalogInstanceUpdatePreparationV1 =
  | {
      readonly kind: "prepared";
      readonly prepared: ProgramPreparedSubmissionV1;
      readonly covered: boolean;
      readonly unqualified: boolean;
      readonly modules: readonly NfModuleChangeV1[];
      readonly dropped?: Readonly<Record<string, readonly string[]>>;
    }
  | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>;

/**
 * What a batch did with one entry, in the order submitted; `dropped` as an assembly update
 * reports it; `declarations`: what an `nf-edit` entry's first operation, a `jsx.move` to another
 * module, did with the declarations it reads, as the batch ran it; `area`: an area or member
 * entry's lowering, which its result is read from after the save; `removal`:
 * what a removal entry removed and kept; `moved`: a changed `jsx.move`'s element in the final
 * candidate, which its address is read from after the save.
 */
export type SourceBatchEntryResultV1 = {
  readonly changed: boolean;
  readonly dropped?: Readonly<Record<string, readonly string[]>>;
  readonly declarations?: readonly NfMovedDeclarationV1[];
  readonly moved?: Required<NfNodeHandleV1>;
  readonly area?: ApplicationWriteLoweredEntryV1;
  /** The slug a create without `area` copied from its collections (`ApplicationBatchEntryOutcomeV1`). */
  readonly copiedArea?: string;
  readonly removal?: CatalogRemovalV1;
  /** What a create made. */
  readonly collection?: string;
  readonly instance?: ApplicationCreatedInstanceV1;
  /** An instance create's declaration name and separately placed children, as a routed `instance.create` reports them. */
  readonly name?: string;
  readonly declared?: readonly {
    readonly slot: string;
    readonly name: string;
    readonly key: string;
  }[];
  /** A changed create's slots were covered and the batch's source verified trusted. */
  readonly covered?: boolean;
  readonly assembly?: ApplicationCreatedAssemblyV1;
  /** The full paths of the static pages a create added that no navigation links. */
  readonly unlinked?: readonly string[];
  /** Why no navigation took each of them, by full path. */
  readonly unlinkedReason?: Readonly<Record<string, ApplicationUnlinkedReasonV1>>;
  /** An `existing-module` instance create whose component no tag or value reference in its module names. */
  readonly unrendered?: true;
  /** A `collection.field.add`'s report of every place of its collection. */
  readonly places?: readonly ApplicationFieldPlaceV1[];
  /** A changed `collection.field.add`'s column headers, which its saved result notes. */
  readonly headers?: ApplicationFieldHeadersV1;
  /** A host `assembly.update`'s report of each part its `replan` names. */
  readonly replanned?: readonly ApplicationReplannedPartV1[];
  /** A host `instance.update` with `conflicts: "skip"` that could not keep the hand edits: its refusal. */
  readonly blocked?: { readonly code: string; readonly message: string };
  /** An `app.update`'s contrast pairs under 4.5:1, which its saved result notes. */
  readonly lowContrast?: readonly AppLowContrastV1[];
  /** The entry's KST_APPLICATION_WRITE_REWRITTEN rows (an enum value left out unnamed, removed). */
  readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
};
/** Why a field add wrote nothing at one place (`ApplicationFieldPlaceV1`). */
type FieldAddSkip = Extract<ApplicationFieldPlaceV1, { readonly reason: string }>["reason"];
/**
 * One write that sets column headers (`headerWrites`): an instance's `instance.update`, with the
 * addresses of the lists it sets, or the labels `assembly.update`, with neither.
 */
interface HeaderWriteV1 {
  readonly instance?: string;
  readonly addresses?: readonly string[];
  readonly write: JsonValue;
}
/** One list a field add writes: its slot address in the instance's recorded fills and its new value. */
interface FieldAddWrite {
  readonly address: string;
  /**
   * A list a new field joins, or a slot that holds an enum field's values; `null` on a part of a
   * borrowing assembly clears the slot, so the part's update derives it from the new schema.
   */
  readonly value: JsonValue;
}
/**
 * A `collection.field.add` lowered: its owner's write, each consumer instance whose lists it
 * writes (in place order, its lists in place order), and the report of every place.
 */
interface FieldAddLowered {
  readonly owner: Extract<
    CatalogBatchEntryV1,
    { readonly kind: "nf-edit" | "update" | "assembly-update" }
  >;
  readonly consumers: ReadonlyMap<string, readonly FieldAddWrite[]>;
  readonly places: readonly ApplicationFieldPlaceV1[];
  /** The column headers it gives and the writes that set them (`fieldAddHeaders`). */
  readonly headers?: {
    readonly fields: ApplicationFieldHeadersV1["fields"];
    readonly writes: readonly HeaderWriteV1[];
  };
  /** What it planned in its one reading (KST_APPLICATION_WRITE_REWRITTEN rows). */
  readonly rewrites?: readonly ApplicationWriteRewriteRowV1[];
  /** The enum values its rename gave one value (KST_FIELD_ADD_ENUM_VALUES_MERGED). */
  readonly enumMerges?: EnumValuesMergedV1;
  /** The recorded fields its owner's update left out, which the declaration no longer holds (KST_TEMPLATE_STALE_FIELDS_DROPPED). */
  readonly stale?: readonly CatalogStaleFieldsV1[];
}
type FieldAddEntry = Extract<ApplicationOperationV1, { kind: "collection.field.add" }>;
type CatalogBatchRefusedV1 = Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>;
type UpdateFillValue = SourceTargetUpdateFillsV1[string];
type UpdateChild = {
  readonly key?: string;
  readonly template: SourceTargetTemplateRefV1;
  readonly fills: SourceTargetUpdateFillsV1;
};
/** Whether two children are one child an update keeps: the same key and template (`updatedFillsV1`). */
/** The `collection()` field types whose values `data_update` copies as they are converted. */
const SCALAR_FIELD_TYPES: ReadonlySet<string> = new Set([
  "text",
  "number",
  "boolean",
  "date",
  "json",
  "enum",
]);
const sameChild = (one: UpdateChild, two: UpdateChild) =>
  one.key !== undefined &&
  one.key === two.key &&
  canonicalJson(one.template as unknown as JsonValue) ===
    canonicalJson(two.template as unknown as JsonValue);
/** The rows of a child fill: a child template as one row, a child list's items. */
const childRowsOf = (value: UpdateFillValue | undefined): readonly UpdateChild[] | undefined =>
  value === null || value === undefined
    ? undefined
    : value.kind === "child-template"
      ? [value]
      : value.kind === "child-list"
        ? value.items
        : undefined;
/**
 * `given`, an explicit update's fills, merged by address over `base`, the fills a field add's
 * update writes: a slot `given` gives wins, except that a child it keeps (`sameChild`) merges
 * slot by slot, so a slot it leaves out keeps the field add's value, as the update keeps the
 * recorded one.
 */
function withExplicitFills(
  base: SourceTargetUpdateFillsV1,
  given: SourceTargetUpdateFillsV1,
): SourceTargetUpdateFillsV1 {
  const out: Record<string, UpdateFillValue> = { ...base };
  for (const [slot, value] of Object.entries(given)) {
    const held = childRowsOf(base[slot]);
    const rows = childRowsOf(value);
    if (held === undefined || rows === undefined) {
      out[slot] = value;
      continue;
    }
    const merged = rows.map((row) => {
      const kept = held.find((other) => sameChild(other, row));
      return kept === undefined ? row : { ...row, fills: withExplicitFills(kept.fills, row.fills) };
    });
    out[slot] =
      value!.kind === "child-template"
        ? { kind: "child-template", ...merged[0]! }
        : { kind: "child-list", items: merged };
  }
  return out;
}
/** A program diagnostic as a batch entry's refusal. */
const batchRefusal = (diagnostic: ProgramDiagnostic): CatalogBatchRefusedV1 => ({
  kind: "refused",
  diagnostics: [
    {
      ...diagnostic,
      repair: { id: diagnostic.repair.id, params: diagnostic.repair.params ?? {} },
    },
  ],
});
/**
 * An executed batch: one NF batch for every entry that changes a module.
 * `catalogEvidence` is issued when a catalog entry changed one. `unchanged` lists the entries when
 * an area entry has a result to report. A refusal names the submitted indexes of the entries it
 * belongs to; none when it is the basis's or the batch's.
 */
export type SourceBatchAppliedV1 =
  | {
      readonly kind: "applied";
      readonly executed: ProgramNfExecutedV1;
      readonly files: readonly ProgramSourceFile[];
      readonly catalogEvidence?: CatalogSourceEvidenceClaimV1;
      readonly covered: boolean;
      /**
       * Every create's slots were covered, whatever the batch's NF verification (`covered` also
       * needs it `trusted`). Vacuous without a create: an update's slots are not counted, as in
       * `covered`.
       */
      readonly createsCovered: boolean;
      readonly unqualified: boolean;
      readonly projectTemplates: readonly string[];
      readonly modules: readonly NfModuleChangeV1[];
      readonly entries: readonly SourceBatchEntryResultV1[];
    }
  /** No entry changes a module; nothing is prepared. */
  | { readonly kind: "unchanged"; readonly entries?: readonly SourceBatchEntryResultV1[] }
  | (Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }> & {
      readonly entries?: readonly number[];
    });
type SourceBatchPreparationV1 =
  | {
      readonly kind: "prepared";
      readonly prepared: ProgramPreparedSubmissionV1;
      readonly covered: boolean;
      readonly unqualified: boolean;
      readonly modules: readonly NfModuleChangeV1[];
      readonly entries: readonly SourceBatchEntryResultV1[];
    }
  | Exclude<SourceBatchAppliedV1, { readonly kind: "applied" }>;

export type ProjectTemplateFillerV1 = Pick<
  ProgramTemplateFillerV1,
  "list" | "read" | "catalog" | "libraryTemplates" | "close"
> & {
  /** `chain`: the call's operations chain, which the batch continues and replaces (`batchOn`). */
  applyBatch(
    request: ProjectTemplateBasisV1 & {
      readonly batch: ApplicationBatchV1;
      readonly chain?: ApplicationBatchChainV1;
    },
    acceptedNorm?: NormProject,
  ): Promise<SourceBatchAppliedV1>;
  applyInstanceUpdate(
    request: ProjectTemplateBasisV1 & { readonly query: CatalogInstanceUpdateQueryV1 },
    acceptedNorm?: NormProject,
  ): Promise<CatalogInstanceUpdateAppliedV1>;
  applySet(
    request: ProjectTemplateBasisV1 & {
      readonly fills: readonly ProgramTemplateSetEntryV1[];
    },
    acceptedNorm?: NormProject,
  ): Promise<ProgramTemplateFillSetAppliedV1>;
};

/** A fill set into a working draft's complete program source (`applySet`). */
export interface ProgramTemplateDraftFillSetRequestV1 extends ProgramTemplateBasisV1 {
  readonly source: readonly ProgramSourceFile[];
  readonly fills: readonly ProgramTemplateSetEntryV1[];
}

/** What the fill was and which submission path it took. */
interface ProgramTemplateFillOutcomeV1 {
  /** Every slot is covered; the placed fragment was trusted. */
  readonly covered: boolean;
  /** Assembly took the covered fast path. */
  readonly fastPath: boolean;
  /**
   * Why the fast path was not taken, or null when it was: `uncovered` (some slot is not covered),
   * `template-qualification` (first fill of a project template, which qualifies its body), or
   * `assembly` (assembly declined the covered input: a strict module, or durable source moved).
   */
  readonly slowPath: "uncovered" | "template-qualification" | "assembly" | null;
  readonly uncovered: readonly TemplateUncoveredFill[];
  readonly instanceKey: string;
  /** The filled declaration's name. */
  readonly name: string;
  readonly declared: readonly {
    readonly slot: string;
    readonly name: string;
    readonly key: string;
  }[];
  /** A static page placed as a route: its link was `added` to an enclosing layout's AppNav, was already `listed` there, or is `absent`. */
  readonly link?: "added" | "listed" | "absent";
  /** Placed by `existing-module`, and no JSX tag or value reference in that module names it (`moduleNamesDeclarationV1`). */
  readonly unrendered?: true;
}

export type ProgramTemplateFillResultV1 =
  | (Extract<ProgramSubmissionResult, { readonly kind: "saved" }> & ProgramTemplateFillOutcomeV1)
  /** Required slots are missing (KST_REQUIRED_TEMPLATE_SLOT_UNFILLED): nothing was placed or submitted. */
  | {
      readonly kind: "held";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED";
      readonly missing: readonly string[];
    }
  | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>
  | Extract<ProgramSubmissionResult, { readonly kind: "unsettled" }>;

/**
 * A fill placed and prepared, not saved: `prepared` is a host-held preparation for the service's
 * `savePrepared`. `slowPath` is computed after the save from `fastPath`.
 */
export type ProgramTemplateFillPreparationV1 =
  | {
      readonly kind: "prepared";
      readonly prepared: ProgramPreparedSubmissionV1;
      readonly covered: boolean;
      readonly uncovered: readonly TemplateUncoveredFill[];
      readonly instanceKey: string;
      readonly name: string;
      readonly declared: readonly {
        readonly slot: string;
        readonly name: string;
        readonly key: string;
      }[];
      readonly link?: "added" | "listed" | "absent";
      /** A project template of this fill has not qualified under the program profile yet. */
      readonly unqualified: boolean;
    }
  | Extract<ProgramTemplateFillResultV1, { readonly kind: "held" | "refused" }>;

/**
 * What a blueprint create of a set was: the assembly it created and every
 * part, created parts in expansion order, then each borrowed collection part with its
 * collection. No part stands for the result. `covered` is true when every created part is.
 */
interface ProgramAssemblyOutcomeV1 {
  readonly covered: boolean;
  readonly uncovered: readonly TemplateUncoveredFill[];
  readonly assembly: {
    readonly id: string;
    readonly path: string;
    readonly blueprint: { readonly name: string; readonly version: string };
    readonly params: Readonly<Record<string, JsonValue>>;
  };
  readonly parts: readonly SourceTargetBlueprintPartOutcomeV1[];
}
/** What a template fill of a set was: the instance it created. */
type ProgramTemplateInstanceOutcomeV1 = Pick<
  ProgramTemplateFillOutcomeV1,
  "covered" | "uncovered" | "instanceKey" | "name" | "declared" | "link" | "unrendered"
>;
/**
 * What a stub fill was: the application node id of the root
 * declaration it wrote, and no instance, since a stub writes no instance record.
 */
type ProgramStubOutcomeV1 = Pick<
  ProgramTemplateFillOutcomeV1,
  "covered" | "uncovered" | "name" | "declared" | "link"
> & { readonly node: ApplicationNodeIdV1 };
/** What one entry of a set was: a template fill, a stub fill, or a blueprint create. */
export type ProgramTemplateFillEntryOutcomeV1 =
  | ProgramTemplateInstanceOutcomeV1
  | ProgramStubOutcomeV1
  | ProgramAssemblyOutcomeV1;

/**
 * The library stub that one of `fills` names, refused as a request
 * defect: a routed create makes an instance, and a stub fills only as a batch's
 * `instance.create`, whose code is ordinary source with no record.
 */
export function refuseCatalogStubCreateV1(
  library: () => LibraryTemplatesV1,
  fills: readonly ({ readonly template: ProgramTemplateRefV1 } | { readonly blueprint: string })[],
): void {
  for (const fill of fills) {
    if ("blueprint" in fill || !("library" in fill.template)) continue;
    const name = fill.template.library;
    const found = library().templates.get(name);
    if (found !== undefined && isLibraryStubModuleV1(found.module)) {
      throw new TemplateFillRequestError(
        `${name} is a stub: starter code that writes no instance record. On a clean project draft an instance.create entry of application_write fills it; a dirty draft, a draft-only turn or a program refuses it. Settle a dirty draft first, or write the code as source`,
      );
    }
  }
}

/**
 * A held or refused fill set; `fill` is the index of the fill it names, when one does. An executor
 * refusal's `index` (and a repair param `index`) names the operation within that fill's own
 * placement batch.
 */
type ProgramTemplateFillSetUnpreparedV1 =
  | (Extract<ProgramTemplateFillResultV1, { readonly kind: "held" }> & {
      readonly fill: number;
    })
  | (Extract<ProgramTemplateFillResultV1, { readonly kind: "refused" }> & {
      readonly fill?: number;
    });

/** A fill set placed and prepared as one submission, not saved. */
export type ProgramTemplateFillSetPreparationV1 =
  | {
      readonly kind: "prepared";
      readonly prepared: ProgramPreparedSubmissionV1;
      /** Every fill is covered. */
      readonly covered: boolean;
      /** In request order. */
      readonly fills: readonly ProgramTemplateFillEntryOutcomeV1[];
      /** A project template of some fill has not qualified under the program profile yet. */
      readonly unqualified: boolean;
      /** How the saved revision's modules were written, against the basis source. */
      readonly modules: readonly NfModuleChangeV1[];
    }
  | ProgramTemplateFillSetUnpreparedV1;

/** A fill set placed into unsaved source (`applySet`): the complete program source, not prepared. */
export type ProgramTemplateFillSetAppliedV1 =
  | {
      readonly kind: "applied";
      /**
       * Every program module of the basis after placement, by path: untouched modules byte-exact,
       * each module a fill changed as `modules` reports it.
       */
      readonly files: readonly ProgramSourceFile[];
      /** How the set's one batch wrote each module, against the basis source. */
      readonly modules: readonly NfModuleChangeV1[];
      /** Internal NF result used directly when the project gate executes this fill. */
      readonly executed: ProgramNfExecutedV1;
      readonly unqualified: boolean;
      /** Qualification keys of the project templates the fills use; empty for library templates only. */
      readonly projectTemplates: readonly string[];
      /** Every slot of every fill is covered; a draft never takes the fast path. */
      readonly covered: boolean;
      /** In request order. */
      readonly fills: readonly ProgramTemplateFillEntryOutcomeV1[];
    }
  | ProgramTemplateFillSetUnpreparedV1;

export type ProgramTemplateFillSetResultV1 =
  | (Extract<ProgramSubmissionResult, { readonly kind: "saved" }> &
      Pick<ProgramTemplateFillOutcomeV1, "covered" | "slowPath"> & {
        readonly fills: readonly ProgramTemplateFillEntryOutcomeV1[];
      })
  | ProgramTemplateFillSetUnpreparedV1
  | Extract<ProgramSubmissionResult, { readonly kind: "unsettled" }>;

/** One caller slot of a template as `list` shows it. */
interface ProgramTemplateSlotSummaryV1 {
  readonly id: string;
  readonly kind: TemplateSlotKind;
  /**
   * False also for a slot the host defaults when it is not filled, unless that default refuses: a
   * required `filter-fields` slot over a collection with no candidates is true.
   */
  readonly required: boolean;
  readonly optionalMember?: true;
}

/**
 * A collection preset as the catalog shows it: a preset whose `nameSlot` names the collection also
 * names the name an unfilled slot leaves (`default`) and its optional title slot, if it has them.
 */
type ProgramCollectionPresetV1 =
  | { readonly name: string }
  | { readonly nameSlot: string; readonly default?: string; readonly titleSlot?: string };

/** `table`'s collection preset with its title slot. */
function collectionPresetView(table: TemplateSlotTable): {
  readonly collection?: ProgramCollectionPresetV1;
} {
  if (table.collection === undefined) return {};
  const title = "nameSlot" in table.collection ? templateCollectionTitleSlotV1(table) : undefined;
  return {
    collection: Object.freeze(
      title === undefined ? table.collection : { ...table.collection, titleSlot: title },
    ),
  };
}

interface ProgramTemplateSummaryV1 {
  readonly template: ProgramTemplateRefV1;
  /** The template's JSDoc, or null. */
  readonly description: string | null;
  readonly collection?: ProgramCollectionPresetV1;
  readonly page?: { readonly kind: "collection" | "record" | "layout" };
  /** Caller slots in table order. */
  readonly slots: readonly ProgramTemplateSlotSummaryV1[];
}

/** One candidate value of a slot under the given upstream fills. */
interface ProgramTemplateCandidateV1 {
  /** A collection, field, literal, scope binding name, or exact child template reference. */
  readonly value: string | number | ProgramTemplateRefV1;
  /** The field's or binding's printed type. */
  readonly type?: string;
  /** A relationship field's target collection. */
  readonly target?: string;
  /** False on a scope binding whose assignability only the checker decides; a create checks it. */
  readonly typeChecked?: false;
}

/** One caller slot of a template as `read` shows it under partial fills. */
interface ProgramTemplateWhereFieldV1 {
  readonly name: string;
  readonly kind: "text" | "number" | "boolean" | "enum" | "relationship" | "date" | "blob" | "json";
  readonly required: boolean;
  readonly values?: readonly string[];
  /** A filter field's enum value colors as `{ value, color }`, in `values` order (`filter-fields` only). */
  readonly colors?: readonly { readonly value: string; readonly color: string }[];
  /** A filter field that is a multiple enum, whose entry takes `multiple: true` (`filter-fields` only). */
  readonly multiple?: true;
}

/**
 * The literal a `literal` slot's fill writes, read from its type fact with any `null` and
 * `undefined` members left out: a keyword type, `date`, or the members of a union of literal types.
 * A `date` fill is ISO text, `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM[:SS[.sss]][Z|±HH:MM]`; a date
 * without a time is the viewer's local midnight. Inside a `"use server"` function the text needs `Z`
 * or an offset, and a strict module takes only `YYYY-MM-DDTHH:mm:ss[.sss]Z`.
 */
type ProgramTemplateSlotLiteralV1 =
  | { readonly kind: "string" | "number" | "boolean" | "date" }
  | { readonly kind: "union"; readonly values: readonly (string | number)[] };

interface ProgramTemplateSlotViewV1 extends ProgramTemplateSlotSummaryV1 {
  /** Printed TypeScript type of a fill; null while an upstream slot is unfilled or unlisted. */
  readonly type: string | null;
  /** On a `literal` slot whose type is a string, number or boolean type or a literal union. */
  readonly literal?: ProgramTemplateSlotLiteralV1;
  readonly doc?: string;
  readonly from?: string;
  /** The full address of this slot's upstream row/collection/field slot. */
  readonly of?: string;
  readonly templates?: readonly string[];
  /**
   * Schema facts for factored Where questions, or a `filter-fields` slot's candidate fields; absent
   * until its collection is resolved.
   */
  readonly whereFields?: readonly ProgramTemplateWhereFieldV1[];
  /**
   * On a scope-binding slot written `() => unknown`: it reads any value accessor, and its candidates
   * are the visible zero-parameter bindings that return a value.
   */
  readonly anyAccessor?: true;
  /** The record shape of a `row-keys` or `route-links` slot; `values` lists a literal union member's values. */
  readonly rowKeys?: {
    readonly kind: "array" | "object";
    readonly members: readonly {
      readonly name: string;
      readonly type: string;
      readonly required: boolean;
      readonly values?: readonly (string | number)[];
    }[];
  };
  /** Upstream slots, by the same ids. */
  readonly dependsOn: readonly string[];
  /**
   * What the fill writes for a slot the caller left out, which is then not required: a
   * `collection-title` slot's declared title field, a host-bound `rowId` or `listPath`, or
   * `"every field"` for a required `filter-fields` slot (an optional one left out stays out).
   */
  readonly default?: string;
  /** Upstream slots without a usable fill; fill them first. */
  readonly waitingFor?: readonly string[];
  /** The finite candidates, when the slot has them. */
  readonly candidates?: readonly ProgramTemplateCandidateV1[];
  /** The bindings an expression fill may read, with their printed types. */
  readonly scope?: readonly { readonly name: string; readonly type: string }[];
}

/** One library blueprint as `template_search` lists it. */
interface ProgramBlueprintSummaryV1 {
  readonly blueprint: string;
  readonly description: string;
  /** As `template_read` shows them (`blueprintDefaultOrOptional`). */
  readonly params: readonly {
    readonly name: string;
    readonly kind: LibraryBlueprintParamV1["kind"];
    readonly default?: JsonValue;
    readonly optional?: true;
  }[];
  readonly targets: readonly ("project" | "program")[];
}

/** A parameter's `default`, else `optional: true` when it may be left out; a required one has neither. */
const blueprintDefaultOrOptional = (
  decl: LibraryBlueprintParamV1,
): { readonly default: JsonValue } | { readonly optional: true } | Record<string, never> =>
  "default" in decl && decl.default !== undefined
    ? { default: decl.default as JsonValue }
    : decl.optional === true
      ? { optional: true as const }
      : {};

/** One blueprint parameter as `template_read` shows it under the given parameters. */
interface ProgramBlueprintParamViewV1 {
  readonly name: string;
  readonly kind: LibraryBlueprintParamV1["kind"];
  /** A parameter with neither `default` nor `optional` is required: a create needs a value. */
  readonly default?: JsonValue;
  /** No default, and a create may leave it out. */
  readonly optional?: true;
  readonly doc?: string;
  /** A `field`, `labels` or `fieldNames` parameter's collection or fields parameter. */
  readonly of?: string;
  /** A `field` parameter's admitted field kinds, when it declares them. */
  readonly kinds?: readonly string[];
  /** An `enum` parameter's values. */
  readonly values?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  /** The first slot the parameter feeds lists these under the other values given. */
  readonly candidates?: readonly ProgramTemplateCandidateV1[];
  /** Parameters to give first, as that slot's upstream. */
  readonly waitingFor?: readonly string[];
}

type ProgramBlueprintReadResultV1 =
  | {
      readonly kind: "blueprint";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly blueprint: string;
      readonly description: string;
      readonly params: readonly ProgramBlueprintParamViewV1[];
      /** Every part in blueprint order: its root template and how create places it (a route, a module, or a component the request places). */
      readonly parts: readonly {
        readonly part: string;
        readonly template: string;
        readonly placement: BlueprintPlacementKindV1;
        readonly when?: string;
        /** The module path a page or collection part takes when the create's placements omit it. */
        readonly path?: string;
      }[];
      readonly targets: readonly ("project" | "program")[];
      /** Host only (not a tool result field): every library template the parts name at any depth, for the classifier's preference. */
      readonly templates: readonly string[];
      /** A supplied value that is not a listed candidate (KST_TEMPLATE_FILL_COMBINATION_UNLISTED). */
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>;

/** An `instance.create` placement kind, as its placement form spells it. */
type ProgramTemplatePlacementKindV1 = "route" | "new-module" | "existing-module" | "jsx";
/** The placements a create of one listed template admits; a family part admits none and names where it is given instead. */
interface ProgramTemplatePlacementsV1 {
  readonly placements: readonly ProgramTemplatePlacementKindV1[];
  /** A family part: each family template and its slot that takes it, as a `child-template` or `child-list` fill. */
  readonly partOf?: readonly { readonly template: string; readonly slot: string }[];
}

export type ProgramTemplateListResultV1 =
  | {
      readonly kind: "listed";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly templates: readonly ProgramTemplateSummaryV1[];
      /** Host only (not a tool result field): the placements each template admits, by its index in `templates`. */
      readonly placements: readonly ProgramTemplatePlacementsV1[];
      /** Library blueprints, by name. */
      readonly blueprints: readonly ProgramBlueprintSummaryV1[];
      /** Excluded library templates (KST_TEMPLATE_BASIS_MISMATCH) and application templates that do not prepare (KST_TEMPLATE_PREPARATION_FAILED). */
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>;

export type ProgramTemplateReadResultV1 =
  | {
      readonly kind: "read";
      readonly selector: AcceptedProjectRevisionSelectorV2;
      readonly template: ProgramTemplateRefV1;
      readonly description: string | null;
      readonly collection?: ProgramCollectionPresetV1;
      readonly page?: { readonly kind: "collection" | "record" | "layout" };
      /**
       * Caller slots in table order. Child rows follow their slot with ids `<slot>/<child slot>`
       * or `<slot>[<item>]/<child slot>` for lists.
       */
      readonly slots: readonly ProgramTemplateSlotViewV1[];
      /** A supplied fill that is not a listed candidate (KST_TEMPLATE_FILL_COMBINATION_UNLISTED). */
      readonly diagnostics: readonly ProgramDiagnostic[];
    }
  | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>;

/**
 * The grammar facts of one top-level expression slot under upstream fills (host only, for the classifier
 * controller's enumeration): the specialized slot fact (the
 * chosen collection's row as its parameter) and the slot's own scope. `none` when the slot is not
 * an expression slot or its upstream values are missing or unlisted.
 */
type ProgramTemplateExpressionSlotResultV1 =
  | {
      readonly kind: "expression";
      readonly slot: ExpressionSlotFact;
      readonly scope: readonly ScopeBindingFact[];
    }
  | { readonly kind: "none" }
  | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>;

/**
 * A read-only catalog session at one basis (host only; the classifier controller's catalog scan): the
 * basis is read once, and every query is answered from it. It writes nothing; it is
 * valid while the caller's turn holds that basis.
 */
export interface ProgramTemplateCatalogSessionV1 {
  /** An update here plans without saving; an assembly update's placements take the tool's form, as `applyInstanceUpdate`'s do. */
  instances(
    query:
      | Exclude<CatalogInstanceQueryV1, { readonly kind: "update" | "assembly-update" }>
      | CatalogInstanceUpdateQueryV1,
  ): CatalogInstanceResultV1;
  list(): ProgramTemplateListResultV1;
  /**
   * As `read`; a fill of an unknown slot refuses KST_SOURCE_REQUEST_INVALID instead of throwing. `at` is where the
   * fill would render: a `route-params` slot then lists that placement's params as a fill would.
   */
  read(
    template: ProgramTemplateRefV1,
    fills: Readonly<Record<string, ProgramTemplateFillValueV1>>,
    at?: NfRouteParamsTargetV1,
  ): ProgramTemplateReadResultV1;
  /** A library blueprint's parameters with candidates under partial `params`, its parts and targets. */
  readBlueprint(
    blueprint: string,
    params: Readonly<Record<string, JsonValue>>,
  ): Promise<ProgramBlueprintReadResultV1>;
  /** A top-level expression slot of `template` under upstream values (slot id to a collection name or dot-joined field path). */
  expressionSlot(
    template: ProgramTemplateRefV1,
    slot: string,
    upstream: Readonly<Record<string, string>>,
  ): ProgramTemplateExpressionSlotResultV1;
  /**
   * Every module-level declaration a template instance of the target owns, its root and its listed
   * members, with the instance id; refused when the markers do not verify.
   */
  ownedDeclarations():
    | { readonly kind: "owned"; readonly declarations: readonly CatalogOwnedDeclarationV1[] }
    | Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>;
  /**
   * The collections the basis source declares, the owner of each and every place that shows its
   * fields (`collectionPlacesV1`); refused when the markers
   * do not verify. A program owns no collection and lists none.
   */
  collections(): CollectionPlacesResultV1;
  /**
   * What each place of `collection`, a row of `collections()`, does with the new `fields` once the
   * collection holds them (`collectionFieldPlacesV1`).
   */
  collectionFieldPlaces(
    collection: CollectionV1,
    fields: readonly NfCollectionFieldV1[],
  ): CollectionFieldPlacesResultV1;
  /**
   * Under file pages, the route file each fill's route placement writes when a set places these
   * fills in order (`filePageOf`), whatever `path` it gives; undefined for a fill that is no file
   * page or whose placement refuses, which the set refuses naming why, and for every fill outside
   * file pages.
   */
  pageFiles(
    fills: readonly Pick<ProgramTemplateFillV1, "template" | "fills" | "placement">[],
  ): readonly (string | undefined)[];
  /**
   * The facts of one element of the basis NF, named by its node handle with its occurrence. A
   * handle that names no JSX node of this basis refuses KST_SOURCE_TARGET_STALE; a
   * fragment, which no element edit applies to, refuses KST_SOURCE_OPERATION_INAPPLICABLE `jsx-form` as the NF executor does.
   */
  elementFacts(
    element: Required<NfNodeHandleV1>,
  ):
    | { readonly kind: "element"; readonly facts: SourceElementFactsV1 }
    | Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>;
  /**
   * What an element `elementFacts` read refers to (`sourceElementReferencesV1`): the template
   * instance it mounts and the module-level statement its tag names. Refused as `elementFacts` is.
   */
  elementReferences(element: Required<NfNodeHandleV1>):
    | {
        readonly kind: "references";
        readonly mount?: string;
        readonly definition?: SourceStatementSiteV1;
      }
    | Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>;
  /**
   * The literal slots of an element `elementFacts` reads and its module's NF root id
   * (`sourceElementLiteralSlotsV1`); refused KST_SOURCE_TARGET_STALE when the handle names no element of this basis.
   */
  elementLiterals(element: Required<NfNodeHandleV1>):
    | {
        readonly kind: "literals";
        readonly moduleId: string;
        readonly slots: readonly SourceElementLiteralSlotV1[];
      }
    | Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>;
  /**
   * The value facts of one declaration of the basis NF, named by its node handle with its
   * occurrence; `none` when the declaration holds no
   * value the classifier may edit, or the handle names no declaration of this basis.
   */
  declarationFacts(
    declaration: Required<NfNodeHandleV1>,
  ):
    | { readonly kind: "declaration"; readonly facts: SourceDeclarationFactsV1 }
    | { readonly kind: "none" }
    | Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>;
  /**
   * Check mode: an `nf-edit` or a batch's entries,
   * owned as the coordinator owns them and run at this basis through the path a save runs, without
   * preparing or saving anything. It answers the executor's and the host guards' refusals, with
   * the entries they belong to. A save can still refuse what a check accepts: normalization,
   * admission and type checking run only on the prepared source, and a save refuses a basis that
   * moved since.
   */
  check(
    request: { readonly nfEdit: unknown } | { readonly batch: unknown },
  ): Promise<SourceEditCheckV1>;
}

/**
 * What an `nf-edit` or batch would do at a basis, short of preparing it; caller-neutral data
 * of the executor's outcome. `checked`: the executor and the host guards accept it; `changed` is
 * false when it changes no module, and `modules` says how each changed module would be written.
 * An `nf-edit`'s `operations` are the executor's per-operation results (status, and the surviving
 * node each names: a moved element at its destination, none for a removed one); a batch's
 * `entries` are its entry outcomes in submitted order. `unreferenced`: the unexported
 * declarations of the modules and components its `nf-edit` operations edit that no identifier
 * reads any more
 * (`sourceUnreferencedDeclarationsV1`), which stay in source. `refused`: the executor's or a host
 * guard's refusal, its typed diagnostics and the entries it belongs to.
 */
export type SourceEditCheckV1 =
  | {
      readonly kind: "checked";
      readonly changed: boolean;
      readonly modules: readonly NfModuleChangeV1[];
      readonly operations?: readonly NfOperationResultV1[];
      readonly entries?: readonly SourceBatchEntryResultV1[];
      readonly unreferenced: readonly SourceUnreferencedDeclarationV1[];
    }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly ProgramDiagnostic[];
      readonly entries?: readonly number[];
    };

/** Template inputs of a program service. */
export interface ProgramTemplatePortsV1 {
  /** Shipped library records (`@karst/catalog/template-tables`); admitted once per service. */
  readonly library: readonly LibraryTemplateRecordV1[];
  /** Library blueprint records over `library`; the shipped `LIBRARY_BLUEPRINT_RECORDS` when absent. */
  readonly blueprints?: readonly LibraryBlueprintRecordV1[];
  /** Renders the collection registry declarations for the checker snippet prelude. */
  readonly serving: DtsServingProjection;
  /**
   * The selected checker's installed launch that snippet checks run on for this
   * occurrence, with the launcher the project's other checker backends use. The service keeps one
   * checker per launch authority and closes it when the authority
   * changes or the service closes.
   * Absent: no type-checker verdicts, so slots the grammar checker defers stay uncovered.
   */
  readonly expressionLaunch?: (occurrence: LoadedAcceptedOccurrence) => Promise<
    Readonly<{
      launch: TemplateExpressionLaunchV1;
      checker: InstalledTypeCheckerV1;
      launcher?: ProcessLauncher;
    }>
  >;
  /**
   * Test-only: the checker built for a launch, for tests whose subject is not the checker. Production
   * omits it and gets `createTemplateExpressionCheckerV1`.
   */
  readonly expressionChecker?: (launch: TemplateExpressionLaunchV1) => TemplateExpressionCheckerV1;
  /**
   * Internal: `false` plans a batch without guessing checker verdicts: each yield with new queries
   * asks them and plans again from the basis (`batchOn`). The comparison test plans with both.
   */
  readonly guessVerdicts?: false;
  /** The serving session's catalog values, read at each element edit. */
  readonly catalogValues: () => SessionCatalogValuesV1;
}

/** Service state and ports the fill uses. */
export interface ProgramTemplateFillPortsV1 extends ProgramNfAuthoringPortsV1 {
  readonly templates: ProgramTemplatePortsV1 | undefined;
  /** Unsaved program source normalized with the current durable application (`retained` is that source). */
  readonly sourceNf: (request: {
    readonly programId: ProgramId;
    readonly modules: readonly ProgramSourceFile[];
  }) => Promise<
    | { readonly kind: "retained"; readonly retained: ProgramNfSourceV1 }
    | Extract<ProgramRetainedNfResultV1, { readonly kind: "refused" }>
  >;
  readonly prepareSubmission: (
    request: ProgramCreateSubmission | ProgramUpdateSubmission,
  ) => Promise<ProgramPrepareSubmissionResultV1>;
  readonly savePrepared: (
    prepared: ProgramPreparedSubmissionV1,
  ) => Promise<ProgramSubmissionResult>;
  /**
   * Store the catalog records `modules` name in the store holding the program: a fill calls it
   * before preparing or returning text that names them.
   */
  readonly writeCatalogRecords: (
    programId: ProgramId,
    modules: Iterable<NormNode>,
  ) => Promise<void>;
  /** A program's revision chain, head first; an assembly `recreate` walks it. */
  readonly programHistory: (
    programId: ProgramId,
  ) => Promise<readonly ProgramRevisionRecord<ProgramMaterialV1>[] | null>;
}

export interface ProgramTemplateFillerV1 {
  prepareInstanceUpdate(
    request: ProgramTemplateBasisV1 & { readonly query: CatalogInstanceUpdateQueryV1 },
  ): Promise<CatalogInstanceUpdatePreparationV1>;
  applyInstanceUpdate(
    request: SourceTemplateBasisV1 & { readonly query: CatalogInstanceUpdateQueryV1 },
    acceptedNorm?: NormProject,
  ): Promise<CatalogInstanceUpdateAppliedV1>;
  /** Plan and execute a batch on the saved, clean basis and prepare its one submission without saving. */
  prepareBatch(
    request: ProgramTemplateBasisV1 & { readonly batch: ApplicationBatchV1 },
  ): Promise<SourceBatchPreparationV1>;
  /** Plan and execute a batch on the saved, clean basis; nothing is prepared or saved. */
  applyBatch(
    request: SourceTemplateBasisV1 & {
      readonly batch: ApplicationBatchV1;
      readonly chain?: ApplicationBatchChainV1;
    },
    acceptedNorm?: NormProject,
  ): Promise<SourceBatchAppliedV1>;
  fill(request: ProgramTemplateFillRequestV1): Promise<ProgramTemplateFillResultV1>;
  /** Place and prepare the fill without saving. */
  prepare(request: ProgramTemplateFillRequestV1): Promise<ProgramTemplateFillPreparationV1>;
  /** Fill a set of templates into one revision and save it. */
  fillSet(request: ProgramTemplateFillSetRequestV1): Promise<ProgramTemplateFillSetResultV1>;
  /** Place and prepare a fill set as one submission without saving. */
  prepareSet(
    request: ProgramTemplateFillSetRequestV1,
  ): Promise<ProgramTemplateFillSetPreparationV1>;
  /** Place a fill set into unsaved `source` and return the result; nothing is prepared or saved. */
  applySet(
    request:
      | ProgramTemplateDraftFillSetRequestV1
      | (ProjectTemplateBasisV1 & { readonly fills: readonly ProgramTemplateSetEntryV1[] }),
  ): Promise<ProgramTemplateFillSetAppliedV1>;
  /** Record the outcome of saving a preparation (`savePrepared` calls it for every save). */
  saved(prepared: ProgramPreparedSubmissionV1, result: ProgramSubmissionResult): void;
  /** The library and application templates at exactly `expectedHead` (or `source`, as for a set). */
  list(request: SourceTemplateBasisV1): Promise<ProgramTemplateListResultV1>;
  /**
   * One template's caller slots with candidates under `fills` (upstream fills may be partial).
   * Throws `TemplateFillRequestError` for a fill of an unknown slot.
   */
  read(
    request: SourceTemplateBasisV1 & {
      readonly template: ProgramTemplateRefV1;
      readonly fills: Readonly<Record<string, ProgramTemplateFillValueV1>>;
    },
  ): Promise<ProgramTemplateReadResultV1>;
  /** Open a read-only catalog session at the basis (see `ProgramTemplateCatalogSessionV1`). */
  catalog(
    request: SourceTemplateBasisV1,
  ): Promise<
    | ProgramTemplateCatalogSessionV1
    | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>
  >;
  /** The admitted library tables; child-template fills of library templates must use these tables. */
  libraryTemplates(): LibraryTemplatesV1;
  /** Closes the checker. */
  close(): Promise<void>;
}

/** A scope-binding slot a literal of the table is typed from (`of`). */
function typesLiteral(table: TemplateSlotTable, slot: TemplateSlot): boolean {
  return (
    slot.kind === "scope-binding" &&
    slot.source === undefined &&
    table.slots.some((row) => row.kind === "literal" && row.dependsOn.includes(slot.id))
  );
}

/**
 * A `filter-fields` slot's candidates as `whereFields`. A required slot over a collection with none
 * shows as required: its default (every candidate) refuses (KST_TEMPLATE_FILL_COMBINATION_UNLISTED), so it cannot be left out,
 * while an optional one left out stays out.
 */
function filterFieldsView(
  slot: TemplateSlot,
  collection: Parameters<typeof libraryFilterFieldCandidatesV1>[1],
): { readonly whereFields: readonly ProgramTemplateWhereFieldV1[]; readonly required?: true } {
  const whereFields = libraryFilterFieldCandidatesV1(slot.rowKeys!, collection).map(
    ({ name, descriptor }) => ({
      name,
      kind: descriptor.type,
      required: descriptor.required,
      ...(descriptor.type === "enum"
        ? {
            values: descriptor.values,
            colors: enumValueColorsV1(descriptor.values, descriptor.colors),
            ...(templateMultipleEnumV1(descriptor) ? { multiple: true as const } : {}),
          }
        : {}),
    }),
  );
  return whereFields.length === 0 && slot.required
    ? { whereFields, required: true }
    : { whereFields };
}

/**
 * A named source the host fills when the caller does not; `collection-fields`,
 * `comparison-operators`, `route-params`, `param-routes`, `chart-data`, `text-fields`, `badge-fields`,
 * `filter-date-time`, `filter-presets`, `aggregate-columns`, `count-cards`, `field-labels`, `field-label` and `asked-fields` have no default, and
 * `collection-title` has one only when the collection declares a title (the view's `default`).
 */
function hostDefaulted(slot: TemplateSlot): boolean {
  return (
    slot.from !== undefined &&
    slot.from !== "collection-fields" &&
    slot.from !== "comparison-operators" &&
    slot.from !== "route-params" &&
    slot.from !== "param-routes" &&
    slot.from !== "chart-data" &&
    slot.from !== "text-fields" &&
    slot.from !== "badge-fields" &&
    slot.from !== "filter-date-time" &&
    slot.from !== "filter-presets" &&
    slot.from !== "aggregate-columns" &&
    slot.from !== "count-cards" &&
    slot.from !== "field-labels" &&
    slot.from !== "field-label" &&
    slot.from !== "asked-fields" &&
    slot.from !== "collection-title"
  );
}

function userDiagnostic(
  code: string,
  message: string,
  id: string,
  params: Record<string, JsonValue>,
  fault: "user" | "system" = "user",
): ProgramDiagnostic {
  return Object.freeze({
    code,
    fault,
    message,
    repair: Object.freeze({ id, params: Object.freeze(params) }),
  });
}

function refusedWith(
  selector: AcceptedProjectRevisionSelectorV2 | null,
  diagnostic: ProgramDiagnostic,
): Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }> {
  return Object.freeze({
    kind: "refused" as const,
    selector,
    diagnostics: Object.freeze([diagnostic]),
  });
}

/** The view's `literal` for a `literal` slot of fact `fact`; empty when the fact is no literal. */
function literalView(fact: TypeFact): { readonly literal?: ProgramTemplateSlotLiteralV1 } {
  const literal = slotLiteral(fact);
  return literal === undefined ? {} : { literal };
}

function slotLiteral(fact: TypeFact): ProgramTemplateSlotLiteralV1 | undefined {
  switch (fact.kind) {
    case "nullable":
    case "optional":
      return slotLiteral(fact.inner);
    case "string":
    case "number":
    case "boolean":
    case "date":
      return { kind: fact.kind };
    case "literal-union":
      return { kind: "union", values: fact.values };
    default:
      return undefined;
  }
}

/** Whether a requested placement names its path (`ProgramTemplatePlacementRequestV1`). */
function hasPlacementPath(
  placement: ProgramTemplatePlacementRequestV1,
): placement is FilledTemplatePlacement {
  return placement.path !== undefined;
}

/** Whether a requested fill's placement names its path. */
function placedAtPath(
  entry: ProgramTemplateFillV1<ProgramTemplatePlacementRequestV1>,
): entry is ProgramTemplateFillV1 {
  return hasPlacementPath(entry.placement);
}

/** A set refusal or hold naming fill `fill`. */
function ofFill(
  result: Exclude<ProgramTemplateFillPreparationV1, { readonly kind: "prepared" }>,
  fill: number,
): ProgramTemplateFillSetUnpreparedV1 {
  return Object.freeze({ ...result, fill });
}

/** A one-fill set's hold or refusal in the single-fill shape. */
function withoutFill(
  result: ProgramTemplateFillSetUnpreparedV1,
): Exclude<ProgramTemplateFillPreparationV1, { readonly kind: "prepared" }> {
  if (!("fill" in result)) return result;
  const { fill: _fill, ...rest } = result;
  return Object.freeze(rest);
}

/**
 * Module and declaration references of a placement: its module, and the component or declaration
 * names its JSX parent, sibling or declaration anchor names (a component-scope declaration names
 * its component).
 */
function placementRefs(
  placement: FilledTemplatePlacement,
): readonly { readonly path: string; readonly name?: string }[] {
  const refs: { path: string; name?: string }[] = [{ path: placement.path }];
  const add = (ref: unknown): void => {
    if (typeof ref !== "object" || ref === null || !("path" in ref) || typeof ref.path !== "string")
      return;
    const named = ref as {
      readonly kind: string;
      readonly path: string;
      readonly name?: string;
      readonly component?: string;
    };
    const name =
      named.kind === "component"
        ? named.name
        : named.kind === "declaration"
          ? (named.component ?? named.name)
          : undefined;
    refs.push({ path: named.path, ...(name === undefined ? {} : { name }) });
  };
  const anchor = (at: NfPlacementV1 | undefined): void => {
    if (at !== undefined && at.kind !== "start") add(at.target);
  };
  if (placement.kind === "jsx") {
    add(placement.parent);
    if (placement.placement.kind === "before" || placement.placement.kind === "after")
      add(placement.placement.sibling);
  } else if (placement.kind === "route") {
    add(placement.parent);
  } else if (placement.kind === "declaration") {
    anchor(placement.placement);
  }
  return refs;
}

/**
 * The first fill whose placement targets content another fill of the set creates: the module of a
 * `module` placement, or (once `names` are known) a filled declaration by name. Each fill's
 * operations run against the basis as its request saw it; one that depends on another fill's
 * output is not formed against that basis. `placements` holds the fills' placements.
 */
function crossFillConflict(
  placements: readonly FilledTemplatePlacement[],
  names: readonly (readonly string[])[] | undefined,
):
  | {
      readonly fill: number;
      readonly creator: number;
      readonly path: string;
      readonly what: string;
    }
  | undefined {
  for (const [fill, placement] of placements.entries()) {
    for (const ref of placementRefs(placement)) {
      const creator = placements.findIndex(
        (other, index) =>
          index !== fill &&
          ref.path === other.path &&
          (other.kind === "module" ||
            other.kind === "route" ||
            (ref.name !== undefined && names?.[index]?.includes(ref.name))),
      );
      if (creator < 0) continue;
      const what =
        ref.name !== undefined && names?.[creator]?.includes(ref.name)
          ? `${ref.name} in ${ref.path}`
          : `module ${ref.path}`;
      return { fill, creator, path: ref.path, what };
    }
  }
  return undefined;
}

/** `my notes` → `MyNotes`. */
const readable = (text: string): string =>
  text
    .split(/[^A-Za-z0-9]+/u)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("");

/**
 * The name a fill derives for a template's declaration from its collection `label` and the
 * template's own name: `tasks` + `CollectionPage` → `TasksCollectionPage`. An own name that already
 * starts with the label's word keeps it alone (`task` + `TaskList` → `TaskList`); the word
 * ends at an uppercase letter or the name's end, so `task` + `Tasker` → `TaskTasker`. Collisions are
 * the name allocator's.
 */
export function derivedTemplateDeclarationNameV1(
  label: string,
  ownName: string,
  component: boolean,
): string {
  if (label === "") return component ? readable(ownName) : ownName;
  const prefix = readable(label);
  const own = readable(ownName);
  return own.startsWith(prefix) && /^[A-Z]?$/u.test(own.charAt(prefix.length))
    ? own
    : `${prefix}${own}`;
}

/**
 * Whether module `file` names its declaration `name` other than declaring it: a JSX tag
 * (`nativeModuleTagSlotsV1`, per module NF) or a value reference in a statement (each statement's
 * free references, per statement NF; a declaration's own names are bound in it).
 */
function moduleNamesDeclarationV1(file: NormFile, name: string): boolean {
  return (
    nativeModuleTagSlotsV1(file.path, file.nf).has(`${file.path}#${name}`) ||
    moduleStatements(file.nf).some((statement) =>
      collectDeclFreeReferences(statement).includes(name),
    )
  );
}

/**
 * The module in `taken` that a new module at `path` collides with: the same path, or its `.ts` or
 * `.tsx` twin, which the save gate refuses (KST_MODULE_PATH_INVALID `module-twin`); a fill refuses it first, with KST_SOURCE_REQUEST_INVALID or KST_BLUEPRINT_PLACEMENT_INVALID.
 */
function collidingModulePath(path: string, taken: ReadonlySet<string>): string | undefined {
  const stem = path.replace(/\.tsx?$/u, "");
  return [path, `${stem}.ts`, `${stem}.tsx`].find((candidate) => taken.has(candidate));
}

/**
 * Where a page or collection part goes when the request gives it no placement: a page at its derived route in a new module named after its collection and template, a
 * collection in its own module, each numbered past `taken` and its import twins. Undefined for a
 * component part, and with `partial` while the slot that names the module has no value.
 */
function defaultPartPlacement(
  raw: {
    readonly template: string;
    readonly placement: BlueprintPlacementKindV1;
    readonly fills: BlueprintRawFillsV1;
  },
  taken: Set<string>,
  partial = false,
): FilledTemplatePlacement | undefined {
  const label = (slot: string): string | undefined => {
    const fill = raw.fills[slot];
    return fill?.kind === "literal" && typeof fill.value === "string"
      ? fill.value
      : partial
        ? undefined
        : "";
  };
  if (raw.placement === "route") {
    const collection = label("collection");
    return collection === undefined
      ? undefined
      : {
          kind: "route",
          path: generatedModulePathV1("src", `${collection} ${raw.template}`, "tsx", taken),
          export: "named",
        };
  }
  if (raw.placement !== "module") return undefined;
  const name = label("name");
  return name === undefined
    ? undefined
    : {
        kind: "module",
        path: generatedModulePathV1(COLLECTION_MODULE_DIRECTORY_V1, name, "ts", taken),
        export: "named",
      };
}

/**
 * A route fill's placement as the executor takes it: a layout wraps the routes; a page takes its
 * collection's derived route path unless one is given, and a menu link, labeled with a library
 * CollectionPage's heading (`listPage`, `collectionPageLabelV1`), which the menu that takes it
 * keeps free of its labels (`distinctLinkLabelsV1` in a navigation instance or hand-written
 * navigation, `routeLinkFreeLabelV1` in the executor's layout `AppNav`). A record page passes its
 * collection, which `route.create` writes as `info.record` for an `:id`-only full path, and a list
 * page its collection as `info.list`, unless the blueprint part is `unlisted`. A page over
 * a collection in `reused` (one a fill reuses) refuses a taken route path, naming a free one,
 * instead of numbering it.
 */
/**
 * The URL parameter a RecordPage fill reads: its `slugField` fill's field (`/recipes/:slug`), else
 * `id`.
 */
function recordPageParamV1(
  fills: Readonly<
    Record<
      string,
      { readonly kind: string; readonly path?: readonly string[]; readonly value?: unknown }
    >
  >,
): string {
  const slug = fills.slugField;
  if (slug?.kind === "field-path" && slug.path?.length === 1) return slug.path[0]!;
  return slug?.kind === "literal" && typeof slug.value === "string" ? slug.value : "id";
}

function pagePlacement(
  table: TemplateSlotTable,
  caller: Readonly<Record<string, TemplateFillValue>>,
  placement: Extract<FilledTemplatePlacement, { readonly kind: "route" }>,
  listPage: boolean,
  reused: ReadonlySet<string> = new Set(),
  unlisted = false,
): FilledTemplatePlacement {
  if (table.page?.kind === "layout") return { ...placement, layout: true, link: undefined };
  const collection = caller.collection;
  const key =
    collection?.kind === "literal" && typeof collection.value === "string"
      ? collection.value
      : undefined;
  const routePath =
    placement.routePath ??
    (key === undefined
      ? undefined
      : `${collectionRoutePathV1(key)}${table.page?.kind === "record" ? `/:${recordPageParamV1(caller)}` : ""}`);
  // A list page's link reads as its heading; the executor labels any other, and one whose heading
  // a menu item has, from the final path (`routeLinkFreeLabelV1`). A parameterized path gets none.
  const label = listPage ? collectionPageLabelV1(caller) : undefined;
  return {
    ...placement,
    routePath,
    derived: placement.routePath === undefined,
    ...(key !== undefined && reused.has(key) ? { taken: "refuse" as const } : {}),
    layout: false,
    link: label === undefined ? {} : { label },
    ...(table.page?.kind === "record" && key !== undefined ? { record: key } : {}),
    ...(table.page?.kind === "collection" && key !== undefined && !unlisted ? { list: key } : {}),
  };
}

/**
 * A page fill's placement under file pages: a new module at its route file whose component is
 * the default export, with `info.record` for a record page whose full path has `:id` as its only
 * parameter and `info.list` for a list page whose full path has none, unless the blueprint part is
 * `unlisted`, as `route.create` writes them.
 */
function filePagePlacement(
  table: TemplateSlotTable,
  caller: Readonly<Record<string, TemplateFillValue>>,
  page: Extract<FilePageTargetV1, { kind: "file" }>,
  unlisted = false,
): FilledTemplatePlacement {
  const collection = caller.collection;
  const key =
    collection?.kind === "literal" && typeof collection.value === "string"
      ? collection.value
      : undefined;
  const record =
    table.page?.kind === "record" &&
    key !== undefined &&
    routeRecordParamV1(page.fullPath) !== undefined
      ? key
      : undefined;
  const list =
    table.page?.kind === "collection" &&
    key !== undefined &&
    !unlisted &&
    !/\/[:*]/u.test(page.fullPath)
      ? key
      : undefined;
  return {
    kind: "module",
    path: page.file,
    export: "default",
    ...(record === undefined && list === undefined
      ? {}
      : {
          info: {
            ...(record === undefined ? {} : { record }),
            ...(list === undefined ? {} : { list }),
          },
        }),
  };
}

/**
 * A file-pages layout's placement around the Router's render-prop body (`filePagesRenderPropV1`):
 * the body's module imports the layout `name` from `path`, under a name it spells nowhere, and
 * the body becomes `<Name>{body}</Name>`: `<Router>{(props) => <AppShell>{props.children}</AppShell>}</Router>`.
 */
function filePagesLayoutOperations(
  renderProp: FilePagesRenderPropV1,
  path: string,
  name: string,
): readonly NfOperationV1[] {
  let local = name;
  for (let number = 2; renderProp.names.has(local); number += 1) local = `${name}${number}`;
  const missing = { kind: "Missing" as const, atoms: [], children: [] };
  return [
    {
      kind: "module.import.ensure",
      module: { kind: "module", path: renderProp.module },
      binding: {
        kind: "project",
        declaration: { kind: "declaration", scope: "module", path, name },
        localName: local,
      },
    },
    {
      // A JSX body, such as the starters' `<Errored>`, is no expression target: jsx.replace takes it.
      kind:
        renderProp.node.kind === "Element" || renderProp.node.kind === "Fragment"
          ? "jsx.replace"
          : "expression.replace",
      target: {
        kind: "node",
        path: renderProp.module,
        id: renderProp.node.id,
        occurrence: renderProp.occurrence,
      },
      source: {
        kind: "nf",
        nodes: [
          {
            kind: "Element",
            atoms: [local],
            children: [
              { kind: "AttrList", atoms: [], children: [] },
              missing,
              missing,
              renderProp.node,
            ],
          },
        ],
      },
    },
  ];
}

/** The blueprint create of an expanded part fill, shared by its parts. */
interface BlueprintGroup {
  readonly record: LibraryBlueprintRecordV1;
  readonly params: Readonly<Record<string, JsonValue>>;
  /** Collection parts over an existing compatible collection, which create nothing, with that collection. */
  readonly borrowed: ReadonlyMap<string, string>;
  /** The new module that holds the assembly record. */
  readonly path: string;
  /** The request entry it came from. */
  readonly origin: number;
}

/**
 * The assembly module of a blueprint create: `<dir>/<kebab(label)>.assembly.ts`, numbered past
 * `taken` (which gains it) and each path's `.ts` or `.tsx` twin, as `generatedModulePathV1` numbers.
 * A path in `free` (`emptiedModules`) is not taken: the record is written into that module, which
 * leaves `free` so no other assembly takes it.
 */
function assemblyModulePath(
  directory: string,
  label: string,
  taken: Set<string>,
  free: Map<string, boolean>,
): string {
  const open = new Set([...taken].filter((path) => !free.has(path)));
  const path = `${freeModuleStemV1(directory, label, [".assembly.ts", ".assembly.tsx"], open)}.assembly.ts`;
  taken.add(path);
  free.delete(path);
  return path;
}

/**
 * The modules earlier entries of a batch changed (`staged`) and left holding only imports and no
 * comment but `@area` tag blocks, such as the page files and assembly module of an
 * `assembly.remove`: the module rule deletes them at the batch's end unless a later entry writes
 * into them, so a create planned after them takes their paths as free, and `assembly.remove` then
 * `assembly.create` in one write keeps the files' names. Each maps to whether it holds an area
 * tag, which the create writing into it replaces with its own area or removes (`batchRun`). A
 * module that keeps another comment is taken.
 */
function emptiedModules(basis: FillBasis): Map<string, boolean> {
  const { staged } = basis;
  const emptied = new Map<string, boolean>();
  if (staged === undefined || staged.size === 0) return emptied;
  for (const file of basis.retained.normalized.files) {
    const rows = file.sourceComments?.rows;
    if (
      staged.has(file.path) &&
      rows !== undefined &&
      rows.every((row) => catalogAreaTagsOnlyV1(row.text)) &&
      moduleStatements(file.nf).every(
        (node) => (ImportDecl.is(node) || NamespaceImportDecl.is(node)) && node.exported !== true,
      )
    )
      emptied.set(file.path, rows.length > 0);
  }
  return emptied;
}

/**
 * The assembly page part `component` of module `file` is, by its instance record's backlink: of an
 * assembly an earlier create of the batch makes (`created`, with that entry), or of one whose
 * record a module held before the batch (`before`), which an `assembly.update` can move. Read only
 * for a refusal of a taken URL, which offers that move; none on an unsaved draft.
 */
function assemblyPageOf(
  basis: FillBasis,
  file: string,
  component: string,
): AssemblyPagePartV1 | undefined {
  const files = basis.retained.normalized.files;
  const module = files.find((row) => row.path === file);
  for (const node of module === undefined ? [] : moduleStatements(module.nf)) {
    if (!ComponentDecl.is(node) || ComponentDecl.name(node) !== component) continue;
    const marker = instanceMetadataV1(node);
    if (marker === undefined || !Instance.is(marker)) return undefined;
    try {
      const instance = instanceRecordFromNodeV1(marker);
      // On a dirty draft every write that could carry a move refuses KST_WORKING_DRAFT_PENDING.
      if (instance.assembly === undefined || basis.unsaved !== null) return undefined;
      const fill = instance.fills.collection as { kind?: unknown; value?: unknown } | undefined;
      const held: AssemblyPagePartV1 = {
        ...instance.assembly,
        ...(fill?.kind === "literal" && typeof fill.value === "string"
          ? { collection: fill.value }
          : {}),
      };
      const entry = basis.created?.get(held.id);
      if (entry !== undefined) return { ...held, entry };
      const holds = (row: NormFile) => assemblyRecordOfModuleV1(row.nf)?.id === held.id;
      // An assembly.update moves only a part whose assembly record a module held before the batch;
      // one only an earlier entry of the batch writes is unsaved.
      if ((basis.before ?? files).some(holds)) return held;
      return files.some(holds) ? { ...held, unsaved: true } : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Why an assembly with missing part `part` cannot take a field add, and the detach that repairs it
 * keeping the source write that removed the part, as KST_ASSEMBLY_PART_REMOVED names it.
 */
function missingPartCause(assembly: string, part: string): string {
  const detach = JSON.stringify({ kind: "assembly.detach", id: assembly, part });
  return `its part ${part} is missing, as a source write removed its code. To keep that write, release the part with ${detach}`;
}

/** A KST_TEMPLATE_FILL_COMBINATION_UNLISTED message head: the upstream values the slot is not listed for, when it has any. */
function notListedText(slot: string, upstream: Readonly<Record<string, string>>): string {
  return Object.keys(upstream).length === 0
    ? `Template fill ${slot} is not listed`
    : `Template fill ${slot} is not listed for ${JSON.stringify(upstream)}`;
}

/** The collection a batch entry creates: a `collection.create`'s, or a `CRUD` `assembly.create`'s `collection` parameter, with its fields. */
interface BatchCreatedCollection {
  readonly kind: "collection.create" | "assembly.create";
  readonly name: string;
  readonly fields: readonly JsonValue[];
  readonly params?: Readonly<Record<string, JsonValue>>;
}

const jsonRecord = (value: unknown): value is Readonly<Record<string, JsonValue>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function batchCreatedCollection(entry: unknown): BatchCreatedCollection | undefined {
  if (!jsonRecord(entry)) return undefined;
  const fieldsOf = (fields: JsonValue | undefined) => (Array.isArray(fields) ? fields : []);
  if (entry.kind === "collection.create" && typeof entry.name === "string")
    return { kind: "collection.create", name: entry.name, fields: fieldsOf(entry.fields) };
  const params = entry.params;
  return entry.kind === "assembly.create" &&
    entry.blueprint === "CRUD" &&
    jsonRecord(params) &&
    typeof params.collection === "string"
    ? { kind: "assembly.create", name: params.collection, fields: fieldsOf(params.fields), params }
    : undefined;
}

/** The name of the relationship field of `fields` that links to `target`, if one does. */
function linkFieldTo(fields: readonly JsonValue[], target: string): string | undefined {
  const field = fields.find(
    (row) => jsonRecord(row) && row.type === "relationship" && row.collection === target,
  ) as Readonly<Record<string, JsonValue>> | undefined;
  return typeof field?.name === "string" ? field.name : undefined;
}

/** A collection.create of `name` with a CRUD's `fields`, less the form-only `multiline` a collection.create refuses. */
function collectionCreateOf(name: string, fields: readonly JsonValue[]): string {
  return JSON.stringify({
    kind: "collection.create",
    name,
    fields: fields.map((field) => {
      if (!jsonRecord(field)) return field;
      const { multiline: _multiline, ...rest } = field;
      return rest;
    }),
  });
}

/** One write of `steps` in order, by ordinal, keeping the write's other entries. */
function orderedEntries(steps: readonly string[]): string {
  const ordinals = ["first", "second", "third"];
  return (
    "Send one application_write with these entries in this order: " +
    `${steps.map((step, at) => `${ordinals[at]!}, ${step}`).join("; ")}. Keep the write's other entries.`
  );
}

/**
 * The entry order that gives a `CRUD` create its row button (`params`' `rowCreateCollection`),
 * for the refusal of a `rowCreateCollection` that does not link to the CRUD's collection yet: a
 * collection.create of that collection with the CRUD's fields when nothing holds it before the
 * CRUD (the CRUD then reuses it), then the entry that gives `rowCreateCollection` its link, then
 * `self`, the CRUD, with `rowCreateField` when it has none (no button without it). The link is
 * `rowCreateField`, else the one the creating entry gives, else named after the collection.
 * `before` says whether a collection exists when the CRUD plans; `creator` names another entry of
 * the write that creates one. Undefined without both collection names.
 */
function crudRowCreateOrder(
  params: Readonly<Record<string, JsonValue>>,
  self: string,
  before: (name: string) => boolean,
  creator: (
    name: string,
  ) => { readonly index: number; readonly made: BatchCreatedCollection } | undefined,
): string | undefined {
  const { collection, rowCreateCollection: related, rowCreateField: given } = params;
  if (typeof collection !== "string" || typeof related !== "string") return undefined;
  const other = creator(related);
  const linked = other === undefined ? undefined : linkFieldTo(other.made.fields, collection);
  const named =
    typeof given === "string"
      ? given.length > 2 && given.endsWith("Id")
        ? given.slice(0, -2)
        : given
      : (linked ?? collection);
  const link = { name: named, type: "relationship", collection };
  const reuses = !before(collection);
  const steps = [
    ...(reuses
      ? [
          `${collectionCreateOf(collection, Array.isArray(params.fields) ? params.fields : [])} (${self}'s fields)`,
        ]
      : []),
    other !== undefined
      ? `the ${other.made.kind} of ${related}, ` +
        (linked === named
          ? `unchanged: its field ${JSON.stringify(linked)} links to ${collection}`
          : `with ${JSON.stringify(link)} added to its fields`)
      : before(related)
        ? JSON.stringify({ kind: "collection.field.add", collection: related, fields: [link] })
        : `a collection.create of ${related} whose fields include ${JSON.stringify(link)}, such as ` +
          JSON.stringify({
            kind: "collection.create",
            name: related,
            fields: [{ name: "name", type: "text" }, link],
          }),
    `${self}${typeof given === "string" ? ", unchanged" : ` with rowCreateField: ${JSON.stringify(named)} added`}` +
      (reuses ? `: it reuses ${collection}` : ""),
  ];
  return (
    `${orderedEntries(steps)} ` +
    `Check: the entry that gives ${related} its link to ${collection} comes ` +
    `${reuses ? `after the collection.create of ${collection} and ` : ""}before ${self}.`
  );
}

/** A `fillTemplate` refusal as a program diagnostic (registry params per code). */
function fillRefusalDiagnostic(
  result: Extract<TemplateFillResult, { readonly kind: "refused" }>,
): ProgramDiagnostic {
  switch (result.code) {
    case "KST_RESULT_TYPE_UNSUPPORTED":
    case "KST_FORM_FIELD_UNSUPPORTED":
    case "KST_WIZARD_STEPS_INVALID":
    case "KST_FORM_FIELD_PATH_INCOMPATIBLE":
      return userDiagnostic(
        result.code,
        `Template result ${result.slot} refused: ${result.reason}`,
        result.repair.id,
        { ...result.repair.params },
      );
    case "KST_COLLECTION_DECLARATIONS_INVALID":
      return userDiagnostic(
        "KST_COLLECTION_DECLARATIONS_INVALID",
        `Template fill ${result.slot} declares an invalid collection: ${result.reason}`,
        result.repair.id,
        { ...result.repair.params },
      );
    case "KST_COLLECTION_ACCESS_INVALID":
      return userDiagnostic(
        "KST_COLLECTION_ACCESS_INVALID",
        `Template fill ${result.slot} declares an invalid access rule: ${result.reason}`,
        result.repair.id,
        { ...result.repair.params },
      );
    case "KST_TEMPLATE_FILL_TYPE_MISMATCH":
      return userDiagnostic(
        "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        `Template fill ${result.slot} has the wrong type (${result.checker}): ${result.reason}`,
        "fix-template-fill",
        {
          slot: result.slot,
          checker: result.checker,
          // The fill's one reading, which an application write plans again (KST_APPLICATION_WRITE_REWRITTEN).
          ...(result.read === undefined
            ? {}
            : rewriteParamsV1({
                sent: result.read.sent as unknown as JsonValue,
                applied: result.read.applied as unknown as JsonValue,
                rule: "field-path",
                text: result.read.reason,
              })),
        },
      );
    case "KST_TEMPLATE_FILL_SCOPE_MISMATCH":
      return userDiagnostic(
        "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
        `Template fill ${result.slot} cannot read ${result.binding} as intended: ${result.reason}`,
        "fix-template-fill",
        { slot: result.slot, binding: result.binding },
      );
    case "KST_TEMPLATE_FILL_COMBINATION_UNLISTED":
      return userDiagnostic(
        "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        `${notListedText(result.slot, result.upstream)}: ${result.reason}`,
        "fix-template-fill",
        {
          slot: result.slot,
          upstream: { ...result.upstream },
          ...(result.candidates === undefined ? {} : { candidates: [...result.candidates] }),
        },
      );
    case "KST_EDIT_OPERATION_REFUSED":
      return userDiagnostic(
        "KST_EDIT_OPERATION_REFUSED",
        `Template instance name ${result.name} collides; choose another name`,
        "fix-nf-operation",
        { reason: "name-collision", path: result.name },
      );
    case "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED":
      return userDiagnostic(
        "KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED",
        `Template fill ${result.slot} is not supported on the ${result.runtime} runtime: ${result.reason}`,
        "fix-template-fill",
        { slot: result.slot, runtime: result.runtime, helper: result.helper },
      );
  }
}

/**
 * The interpreter profile of the program module at `path` as assembly resolves it: its directive,
 * else the program profile, else the admission default. A new module has no directives. A saved
 * head's module directives are its material's; unsaved source's are read from its NF.
 */
function moduleProfile(
  material: ProgramMaterialV1,
  path: string,
  /** Unsaved source's NF at `path`, null when unsaved source has no module there. */
  unsaved?: NormNode | null,
): InterpreterProfile {
  let forceNf: boolean;
  let interpreterProfile: InterpreterProfile | undefined;
  if (unsaved === undefined) {
    const directives: readonly string[] =
      material.modules.find((module) => module.path === path)?.directives ?? [];
    forceNf = directives.includes("use interpreter");
    interpreterProfile = directives.includes("use strict-profile")
      ? "strict"
      : directives.includes("use relaxed")
        ? "relaxed"
        : undefined;
  } else if (unsaved === null) {
    forceNf = false;
  } else {
    ({ forceNf, interpreterProfile } = executionDirectivesOfModuleV1(unsaved, path).directives);
  }
  const resolved = resolveModuleExecutionSelection({
    sourceOwner: "program",
    defaults: material.admissionConfiguration,
    directives: {
      forceNf,
      forceEsm: false,
      ...(interpreterProfile === undefined ? {} : { interpreterProfile }),
    },
    ...(material.programProfile === null ? {} : { programProfile: material.programProfile }),
  });
  // Program sources never force ESM, the only refusal for this owner.
  if (!resolved.ok)
    throw new TypeError(`Program module ${path} has no execution profile: ${resolved.reason}`);
  return resolved.selection.interpreterProfile;
}

/**
 * The interpreter profile of the module a fill against `basis` is placed in. A create basis has
 * no saved head and so no admission configuration: the profile is unknown, so a client-site
 * locale fill stays uncovered and submission qualifies it (a server site still refuses KST_TEMPLATE_FILL_LOCALE_UNSUPPORTED).
 */
function targetProfile(basis: FillBasis, path: string): InterpreterProfile | undefined {
  // `retained.normalized` holds the application modules too; only `retained.modules` are read here.
  let nf: NormNode | undefined;
  if (basis.retained.modules.some((module) => module.path === path)) {
    nf = basis.retained.normalized.files.find((file) => file.path === path)?.nf;
    // A module an earlier entry of the batch removed is written again as a new one: relaxed in a
    // project (file pages, the only way to place into one, are project-only).
    if (nf === undefined && basis.staged?.has(path) !== true)
      throw new TypeError(`retained module ${path} has no NF`);
  }
  if (basis.project !== undefined) {
    return (
      (nf === undefined
        ? undefined
        : executionDirectivesOfModuleV1(nf, path).directives.interpreterProfile) ?? "relaxed"
    );
  }
  if (basis.material === null) return undefined;
  return moduleProfile(basis.material, path, basis.unsaved === null ? undefined : (nf ?? null));
}

/**
 * TSX of a grammar-form expression: printed as the initializer of a `const`, which is exactly one
 * expression (`requireOneExpression` re-checks it).
 */
function expressionSource(expression: NormNode): string {
  const holder = {
    kind: "VarDecl",
    atoms: ["const"],
    id: "fill:0",
    children: [
      { kind: "Ident", atoms: ["__karst_fill"], id: "fill:1", children: [] },
      { kind: "Missing", atoms: [], id: "fill:2", children: [] },
      expression,
    ],
  } as unknown as NormNode;
  // A fill expression is lowered as a single source; its `import("…")` types spell from that module.
  const text = printTopLevelDecl(holder, SINGLE_SOURCE_PRINT_SPECIFIERS).trim();
  const prefix = "const __karst_fill = ";
  if (!text.startsWith(prefix) || !text.endsWith(";"))
    throw new TypeError(`unexpected printed fill holder: ${text}`);
  return text.slice(prefix.length, -1);
}

/** The global part of the generated collection declarations, merged from a module snippet. */
function registryPrelude(declarations: string): string {
  const end = declarations.indexOf("declare module");
  return `export {};\ndeclare global {\n${end < 0 ? declarations : declarations.slice(0, end)}}\n`;
}

/**
 * A module's identity for the project-template caches. The module NF id covers its import nodes;
 * the derived manifest adds where a value binding routes through other modules' re-exports, which
 * decides what a template's free names resolve to, and the unresolved rows record a target that
 * lacks the imported name. Telling more modules apart than necessary only
 * costs a re-preparation and a re-qualification.
 */
function moduleIdentity(file: NormFile): string {
  return hashCanonicalId(
    "b3:",
    new TextEncoder().encode(
      JSON.stringify([file.nf.id, file.imports, file.unresolvedProjectImports ?? []]),
    ),
  );
}

const tableKey = (template: TemplateSlotTable["template"]): string =>
  `${template.module}\0${template.export}\0${template.declarationId}`;

/** Every child template table reachable from `fills`, by template identity. */
function childTables(
  fills: Readonly<Record<string, TemplateFillValue>>,
  into: Map<string, TemplateSlotTable>,
): void {
  for (const value of Object.values(fills)) {
    const items =
      value.kind === "child-template" ? [value] : value.kind === "child-list" ? value.items : [];
    for (const item of items) {
      into.set(tableKey(item.table.template), item.table);
      childTables(item.fills, into);
    }
  }
}

/**
 * The fill's content id with the type and scope it is checked against, and the imports that name
 * the type's and scope's opaque text, decide the verdict.
 */
const queryKey = (query: TemplateCheckerQuery): string =>
  JSON.stringify([query.fill.id, query.type, query.scope, query.typeContext]);

/** The verdict a batch plan guesses for a checker query it has no answer for yet (`batchOn`). */
const GUESSED_VERDICT: TemplateCheckerVerdict = Object.freeze({ ok: true });

const IMPORT_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

/**
 * The prelude imports of a query's installed-package type context, by local name: the slot type
 * `Readonly<Record<string, CollectionField>>` reads `CollectionField` from `karst/db` as its
 * template module does. A project module's names stay undeclared, since the snippet workdir holds
 * no project documents, and the query gets no verdict.
 */
function packageTypeImports(
  rows: readonly TemplateImportRequirement[],
): ReadonlyMap<string, string> {
  return new Map(
    rows.flatMap((row): (readonly [string, string])[] => {
      if (row.target.kind !== "package") return [];
      const from = JSON.stringify(row.target.target);
      if (row.imported === "*") return [[row.local, `import type * as ${row.local} from ${from};`]];
      const imported = IMPORT_NAME.test(row.imported) ? row.imported : JSON.stringify(row.imported);
      const binding = imported === row.local ? row.local : `${imported} as ${row.local}`;
      return [[row.local, `import type { ${binding} } from ${from};`]];
    }),
  );
}

interface Occurrence {
  readonly selector: AcceptedProjectRevisionSelectorV2;
  readonly schema: TemplateSchemaFactsV1;
  readonly prelude: string;
}

/** `collection`'s stored keys and field kinds in `schema` (`blueprintFieldCandidatesDiagnosticV1`). */
function schemaFieldKinds(
  schema: TemplateSchemaFactsV1,
  collection: string,
): readonly (readonly [string, string])[] {
  return Object.entries(schema.collections[collection]?.descriptors ?? {}).flatMap(
    ([name, descriptor]) => {
      const key = templateStoredKeyV1(name, descriptor);
      return key === undefined ? [] : [[key, templateFieldKindV1(descriptor)!] as const];
    },
  );
}

/**
 * What every fill of a set is formed against, read once: `expectedHead`, its retained NF at the
 * current durable occurrence (or the unsaved source normalized there), and that occurrence's
 * schema facts.
 */
interface FillBasis {
  readonly programId: ProgramId | null;
  readonly expectedHead: ProgramRevisionId | null;
  readonly project?: ProjectTemplateBasisV1;
  /** The program profile project-template qualification is keyed by. */
  readonly profile: string;
  /** The saved head's material (its admission configuration and module directives); null without a head. */
  readonly material: ProgramMaterialV1 | null;
  /**
   * A project's accepted revision, whose admission configuration holds the execution defaults its
   * modules' directives override. A program module is always interpreted.
   */
  readonly accepted?: {
    readonly admissionConfiguration: InterpreterExecutionDefaults &
      Pick<AdmissionConfigurationV1, "routing">;
  };
  readonly retained: ProgramNfSourceV1;
  /**
   * `retained` is unsaved source: no head re-check at execution and no covered fast path. Its
   * content id joins derived instance keys, so successive fills of one draft do not collide.
   */
  readonly unsaved: string | null;
  readonly current: Occurrence;
  /**
   * The source `current` is derived from: a project's accepted source (also under an unsaved
   * draft), or a program basis's `retained`. A set's candidate schema extends it.
   */
  readonly schema: ProgramNfSourceV1;
  /** What named sources read: the occurrence's schema and `retained`'s menu link paths. */
  readonly sources: LibraryTemplateSourceFactsV1;
  /** The modules earlier entries of a batch changed, added or removed (`stageBasis`). */
  readonly staged?: ReadonlySet<string>;
  /** A stage's modules before the batch's first entry (`stageBasis`). */
  readonly before?: readonly NormFile[];
  /**
   * The assemblies earlier creates of the batch made, by id: the operation that creates each, with
   * its requested placements (`planOfCreate`).
   */
  readonly created?: ReadonlyMap<string, NonNullable<AssemblyPagePartV1["entry"]>>;
  /**
   * The placements the batch's current `assembly.create` gave, as the request wrote them, when
   * its own entry holds them: not one a recipe wrote or whose placements a folded
   * `assembly.update` changes (`planOfCreate`).
   */
  readonly placements?: Readonly<Record<string, unknown>>;
}

/** The set entry index a new AppShell plans under (`placeShell`), so its aliases and keys are no request entry's. */
const SHELL_ENTRY = -1;

/** The checker verdict lookup for fills formed at stage `at`: the basis's occurrence, or a candidate schema's. */
type StageVerdicts = (at: Occurrence) => TemplateFillOptions["installedChecker"];

/** A project basis's route directory: file pages read their page files as routes. */
const routingOf = (basis: Pick<FillBasis, "accepted">) =>
  basis.accepted?.admissionConfiguration.routing;

/**
 * The source owner a fill's `instanceKey()` literals carry: a program shares the page's
 * Router cache, and instance ids are unique only per source owner.
 */
function routerOwner(basis: FillBasis): Pick<TemplateFillOptions, "program"> {
  return { program: basis.project !== undefined ? null : basis.programId };
}

/** One fill's table and completed caller fills, before an instance key is chosen. */
interface FillInput {
  readonly table: TemplateSlotTable;
  readonly caller: Readonly<Record<string, TemplateFillValue>>;
  readonly specialization: TemplateSpecializationLookup;
  /** Qualification keys of its project templates (`qualifiedProjectTemplates`). */
  readonly projectTemplates: readonly string[];
  /** The interpreter profile of the module it is placed in; absent when unknown (`targetProfile`). */
  readonly target?: InterpreterProfile;
}

function held(
  selector: AcceptedProjectRevisionSelectorV2,
  missing: readonly string[],
): Extract<ProgramTemplateFillResultV1, { readonly kind: "held" }> {
  return Object.freeze({
    kind: "held" as const,
    selector,
    code: "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED" as const,
    missing,
  });
}

/** A root a batch create made, as a later entry names it: its module, its name and its node id. */
interface CreatedRoot {
  readonly path: string;
  readonly name: string;
  readonly node?: ApplicationNodeIdV1;
}
/**
 * What one create of a batch made: a collection, a template instance (a
 * stub's has no id) with the collection its template declares, or an assembly with its present
 * parts and its borrowed ones.
 */
type Made =
  | {
      readonly kind: "collection";
      readonly collection: string;
      readonly root: CreatedRoot;
      /** An instance create of a preset that reuses this existing collection and writes nothing. */
      readonly reused?: true;
    }
  | {
      readonly kind: "instance";
      readonly id?: string;
      readonly root: CreatedRoot;
      readonly collection?: string;
      readonly declared: readonly {
        readonly slot: string;
        readonly name: string;
        readonly key: string;
      }[];
      /** The area a create without `area` copied from the collections its fills name, which it tags its root with. */
      readonly area?: string;
    }
  | {
      readonly kind: "assembly";
      readonly id: string;
      readonly path: string;
      readonly borrowed: ReadonlyMap<string, string>;
      readonly parts: ReadonlyMap<
        string,
        {
          readonly id: string;
          readonly root: CreatedRoot;
          readonly collection?: string;
          readonly declared: readonly {
            readonly slot: string;
            readonly name: string;
            readonly key: string;
          }[];
        }
      >;
    };
/**
 * One batch create's plan (`planCreate`): its result, and what planning it wrote besides: what it
 * made, whether its slots were covered, its project templates, or the entry its refusal names.
 */
interface CreatePlanned {
  readonly result: ReturnType<Extract<CatalogBatchEntryV1, { kind: "create" }>["plan"]>;
  readonly made?: Made;
  readonly covered?: boolean;
  readonly templates?: readonly string[];
  readonly owner?: number;
}
/** What a batch's create plans recorded, by entry (`batchOn`). */
interface CreateRecords {
  readonly made: ReadonlyMap<number, Made>;
  readonly refusalOwner: ReadonlyMap<number, number>;
  readonly createdCovered: ReadonlyMap<number, boolean>;
  readonly createdTemplates: ReadonlyMap<number, readonly string[]>;
}
/**
 * A call's operations chain (`chained-call-preparation.md` §2.3): the fold of its last planned
 * project batch, which its next batch continues on the same basis (`batchOn`). Only `batchOn`
 * reads and replaces `tip`; the call session holds it and its carriers read nothing.
 */
export interface ApplicationBatchChainV1 {
  tip?: {
    /** The basis the fold planned on (`foldBasisOf`). */
    readonly basis: string;
    /** Each of its entries as folded, as JSON. */
    readonly entries: readonly string[];
    readonly fold: CatalogBatchFoldV1;
    /** What its creates recorded after its last entry. */
    readonly records: CreateRecords;
    readonly known: ReadonlyMap<string, ReadonlyMap<string, TemplateCheckerVerdict | undefined>>;
    /** The templates its entries resolved (`instanceCore`'s `tables`), which later entries and the project-template set read. */
    readonly tables: ReadonlyMap<string, TemplateSlotTable>;
  };
}
/** The entry kinds a batch removes code with, which a continued fold cannot take (`batchRun`). */
const REMOVAL_KINDS: ReadonlySet<string> = new Set([
  "instance.remove",
  "assembly.remove",
  "area.delete",
]);
/** The existing collection `name` as a create that reuses it names it: its declaring module, binding and node. */
function existingCollectionRoot(files: readonly NormFile[], name: string): CreatedRoot {
  for (const file of files)
    for (const node of moduleStatements(file.nf)) {
      if (collectionStatementFromNode(node)?.name !== name) continue;
      return {
        path: file.path,
        name: declarationLocalNames(node)[0] ?? name,
        node: formatApplicationNodeIdV1({ form: "collection", name }),
      };
    }
  throw new TypeError(`no module declares the reused collection ${name}`);
}
/** A refusal of a batch entry's content, naming the entry it belongs to. */
class BatchRefusal extends Error {
  constructor(
    readonly diagnostic: ProgramDiagnostic,
    readonly index: number,
  ) {
    super(diagnostic.message);
  }
}
const isApplicationCreateV1 = (entry: {
  readonly kind: string;
}): entry is ApplicationCreateEntryV1 =>
  entry.kind === "collection.create" ||
  entry.kind === "instance.create" ||
  entry.kind === "assembly.create";

export function createProgramTemplateFillerV1(
  ports: ProgramTemplateFillPortsV1,
): ProgramTemplateFillerV1 {
  return createSourceTemplateFillerV1(ports);
}
export function createProjectTemplateFillerV1(
  ports: ProjectTemplateFillPortsV1,
): ProjectTemplateFillerV1 {
  return createSourceTemplateFillerV1(ports);
}
function createSourceTemplateFillerV1(
  ports: ProgramTemplateFillPortsV1 | ProjectTemplateFillPortsV1,
): ProgramTemplateFillerV1 & ProjectTemplateFillerV1 {
  const programPorts = (): ProgramTemplateFillPortsV1 => {
    if (!("open" in ports)) throw new TypeError("Program fill operation used on a project filler");
    return ports;
  };
  /** Store the records a program batch's printed modules name, before its text is prepared or returned. */
  const writeProgramRecords = (programId: ProgramId, executed: ProgramNfExecutedV1) =>
    programPorts().writeCatalogRecords(programId, changedModulesV1(executed.outcome));
  /**
   * The project's records, resolved on demand from the history's cache (catalog records design
   * 3.4): one resolver per service, so a plan's runs and the executor's authority run pass the same one.
   */
  let projectRecords: CatalogRecordResolverV1 | undefined;
  const projectOperandRecords = (): CatalogRecordResolverV1 => {
    if ("open" in ports) throw new TypeError("Project fill operation used on a program filler");
    return (projectRecords ??= catalogRecordResolverOfHistoryV1(ports.history));
  };
  /** The program's records the operand texts of `operations` name. */
  const programOperandRecords = (programId: ProgramId, operations: readonly NfOperationV1[]) =>
    programCatalogRecordResolverV1(
      programPorts().catalogRecordReads(programId),
      nfOperationTextsV1(operations),
    );
  const reprint = ports.autoReprint === true;
  const entryModule =
    ("entryModule" in ports ? ports.entryModule : undefined) ?? DEFAULT_KARST_ENTRY_MODULE;
  /** Whether no component of `basis` can fill an optional component blueprint parameter; read on a refusal only. */
  const noComponentCandidate = (basis: FillBasis) => () =>
    !hasComponentParamCandidateV1(
      basis.retained.normalized.files,
      routingOf(basis),
      basis.project === undefined ? null : entryModule,
    );
  const packageTypes = (): InstalledPackageTypesV1 | undefined =>
    "installedPackageTypes" in ports ? ports.installedPackageTypes?.() : undefined;
  const starterPlaceholders = (): ReadonlyMap<string, string> | undefined =>
    "starterPlaceholders" in ports ? ports.starterPlaceholders?.() : undefined;
  let library: LibraryTemplatesV1 | undefined;
  const specializations = specializationCacheV1();
  /** The last prepared table per project template (path, export), with its module identity. */
  const projectTables = new Map<
    string,
    { readonly module: string; readonly comments: string | null; readonly table: TemplateSlotTable }
  >();
  /** The module identity each project table this service prepared was prepared from. */
  const preparedFrom = new WeakMap<TemplateSlotTable, string>();
  let occurrence: Occurrence | undefined;
  let checker:
    | { readonly authorityId: string; readonly checker: TemplateExpressionCheckerV1 }
    | undefined;
  let checkerQueue: Promise<unknown> = Promise.resolve();
  let closed = false;

  let identify: LibraryTemplateIdentityV1 | undefined;
  const libraryTemplates = (): LibraryTemplatesV1 => {
    if (ports.templates === undefined)
      throw new TypeError("this program service has no template ports");
    return (library ??= loadLibraryTemplatesV1(ports.templates.library));
  };
  const libraryIdentity = (): LibraryTemplateIdentityV1 =>
    (identify ??= libraryTemplateIdentityV1(libraryTemplates()));

  /**
   * Project templates whose body has qualified under a program profile, by module identity
   * (`moduleIdentity`), export, declaration content id and profile. A project template's body is
   * application source that program submission has never qualified, so its first fill per profile
   * takes the normal path with full qualification even when every slot is covered. Later covered
   * fills differ from a qualified one only in their slot values: candidates, field paths, scope
   * bindings and grammar expressions, which cannot introduce a profile violation; linking, roster
   * and ownership checks still run on the fast path, and activation qualifies every revision.
   * Library tables are qualified by the template-set tests instead. In memory only: a restart
   * qualifies again.
   */
  const qualifiedProjectTemplates = new Set<string>();

  /**
   * Scope binding names lowered to their grammar-form NF. Lowering is a pure function of the text
   * and normalizes a whole module, while `read` checks every visible binding of every slot and
   * child candidate; names come from template tables, so the set stays small.
   */
  const loweredBindings = new Map<string, ReturnType<typeof lowerTemplateExpressionSourceV1>>();
  const loweredBinding = (name: string): ReturnType<typeof lowerTemplateExpressionSourceV1> => {
    let lowered = loweredBindings.get(name);
    if (lowered === undefined)
      loweredBindings.set(name, (lowered = lowerTemplateExpressionSourceV1(name)));
    return lowered;
  };

  /**
   * The project basis a batch fold was planned on (`ApplicationBatchChainV1`), by value: the
   * accepted snapshot (revision, record, derivation context), the profile, and the installed
   * package types, which a dependency transaction swaps while the snapshot holds.
   */
  function foldBasisOf(basis: FillBasis): string {
    const types = packageTypes();
    return catalogReuseJsonV1([
      basis.project!.snapshot,
      basis.profile,
      [types?.root ?? null, types?.identity ?? null],
    ]);
  }
  /** The accepted occurrence of `retained`, cached by its selector. */
  function occurrenceOf(retained: ProgramNfSourceV1): Occurrence {
    const selector = retained.selector;
    if (
      occurrence?.selector.acceptedRecordId === selector.acceptedRecordId &&
      occurrence.selector.acceptedRevisionId === selector.acceptedRevisionId
    )
      return occurrence;
    occurrence = occurrenceFrom(retained);
    return occurrence;
  }

  /**
   * The schema facts and checker prelude the application modules of `retained` declare, at its
   * selector. Uncached: a fill set's candidate schema is derived from
   * candidate files at the accepted selector.
   */
  function occurrenceFrom(retained: ProgramNfSourceV1): Occurrence {
    const program = new Set(
      retained.sourceOwner === "project" ? [] : retained.modules.map((module) => module.path),
    );
    const typings = generateProjectCollectionTypings(
      { files: retained.normalized.files.filter((file) => !program.has(file.path)) },
      ports.templates!.serving,
    );
    return Object.freeze({
      selector: retained.selector,
      schema: typings.projection.collectionFacts,
      prelude: registryPrelude(typings.declarations),
    });
  }

  /**
   * `basis` with a candidate schema: the basis's own schema source (the
   * accepted source, also under an unsaved draft) with the collection modules `created` takes from
   * the candidate `files`, as an unstaged set sees accepted collections; route-link sources read the
   * candidate files.
   */
  function withCandidateSchema(
    basis: FillBasis,
    files: readonly NormFile[],
    created: ReadonlySet<string>,
  ): FillBasis {
    const current = occurrenceFrom({
      ...basis.schema,
      normalized: {
        ...basis.schema.normalized,
        files: [
          ...basis.schema.normalized.files.filter((file) => !created.has(file.path)),
          ...files.filter((file) => created.has(file.path)),
        ],
      },
    });
    return {
      ...basis,
      current,
      sources: {
        ...current.schema,
        routeLinks: nfRouteLinkPathsV1(files, routingOf(basis)),
        routeLinkLabel: pageLinkLabelsV1(files, routingOf(basis)),
        paramRoutes: nfRouteParamPathsV1(files, routingOf(basis)),
      },
    };
  }

  /** The warm checker for this occurrence's launch, or undefined without one. */
  function checkerFor(
    selector: AcceptedProjectRevisionSelectorV2,
  ): Promise<TemplateExpressionCheckerV1 | undefined> {
    const next = checkerQueue.then(async () => {
      const launchOf = ports.templates?.expressionLaunch;
      if (launchOf === undefined || closed) return undefined;
      const loaded = await ports.history.loadAcceptedRevision(selector);
      if (loaded.kind !== "loaded") return undefined;
      const { launch, launcher, checker: selected } = await launchOf(loaded);
      if (checker?.authorityId !== launch.authorityId) {
        const prior = checker;
        checker = {
          authorityId: launch.authorityId,
          checker:
            ports.templates?.expressionChecker?.(launch) ??
            createTemplateExpressionCheckerV1(launch, {
              checker: selected,
              ...(launcher === undefined ? {} : { launcher }),
            }),
        };
        await prior?.checker.close();
      }
      return checker.checker;
    });
    checkerQueue = next.catch(() => undefined);
    return next;
  }

  /** checker verdicts for every query `run` defers. */
  async function verdicts(
    queries: readonly TemplateCheckerQuery[],
    current: Occurrence,
  ): Promise<ReadonlyMap<string, TemplateCheckerVerdict>> {
    const unique = new Map(queries.map((query) => [queryKey(query), query]));
    // One snippet's imports are module scoped: a query that binds a local an earlier query binds
    // differently is left out, so it gets no verdict and stays uncovered.
    const imports = new Map<string, string>();
    const rows = [...unique].filter(([, query]) => {
      const own = packageTypeImports(query.typeContext);
      if ([...own].some(([local, line]) => (imports.get(local) ?? line) !== line)) return false;
      for (const [local, line] of own) imports.set(local, line);
      return true;
    });
    if (rows.length === 0) return new Map();
    const fills: TemplateExpressionFillV1[] = rows.map(([, query]) => ({
      slot: query.slot,
      source: expressionSource(query.fill),
      slotType: query.type,
      scope: query.scope,
    }));
    let outcome: Awaited<ReturnType<TemplateExpressionCheckerV1["check"]>>;
    try {
      const check = await checkerFor(current.selector);
      if (check === undefined) return new Map();
      outcome = await check.check({
        prelude: [...imports.values(), current.prelude].join("\n"),
        fills,
      });
    } catch {
      // A checker that cannot answer (launch or history failure, closed under us) gives no
      // verdicts: the slots stay uncovered and the submission qualifies them.
      return new Map();
    }
    if (outcome.kind !== "checked") return new Map();
    return new Map(
      rows.flatMap(([key], index) => {
        const result = outcome.results[index]!;
        if (
          !result.ok &&
          // A name or module that does not resolve, reported outside the fill's own text: the slot
          // type or scope names something the prelude does not declare (a project module's type),
          // so the snippet has no verdict on the fill.
          result.diagnostics.some(
            (row) => row.at === undefined && TS_UNRESOLVED_NAME_CODES_V1.has(row.tsCode),
          )
        )
          return [];
        const reason = result.ok ? undefined : result.diagnostics[0]?.message;
        const verdict: TemplateCheckerVerdict = result.ok
          ? { ok: true }
          : result.code === "KST_TEMPLATE_FILL_TYPE_MISMATCH"
            ? {
                ok: false,
                code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
                checker: result.checker,
                ...(reason === undefined ? {} : { reason }),
              }
            : {
                ok: false,
                code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
                binding: result.binding,
                ...(reason === undefined ? {} : { reason }),
              };
        return [[key, verdict] as const];
      }),
    );
  }

  /**
   * A checker lookup for planning that records every query, with the stage it is asked at:
   * a fill or update formed against a candidate schema is checked against that
   * schema's prelude.
   */
  function askingVerdicts(): {
    readonly asked: readonly { readonly query: TemplateCheckerQuery; readonly at: Occurrence }[];
    readonly at: StageVerdicts;
  } {
    const asked: { readonly query: TemplateCheckerQuery; readonly at: Occurrence }[] = [];
    return {
      asked,
      at: (at) => (query) => {
        asked.push({ query, at });
        return undefined;
      },
    };
  }

  /** The verdicts for `asked`, each stage's against its own prelude; undefined when the checker gives none. */
  async function answeredVerdicts(
    asked: readonly { readonly query: TemplateCheckerQuery; readonly at: Occurrence }[],
  ): Promise<StageVerdicts | undefined> {
    const found = await stageAnswers(asked);
    return found.size === 0
      ? undefined
      : (at) => (query) => found.get(at.prelude)?.get(queryKey(query));
  }

  /** The verdicts for `asked` by stage prelude and query key (`queryKey`); a stage the checker answers none of is absent. */
  async function stageAnswers(
    asked: readonly { readonly query: TemplateCheckerQuery; readonly at: Occurrence }[],
  ): Promise<ReadonlyMap<string, ReadonlyMap<string, TemplateCheckerVerdict>>> {
    const stages = new Map<
      string,
      { readonly at: Occurrence; readonly queries: TemplateCheckerQuery[] }
    >();
    for (const { query, at } of asked) {
      const stage = stages.get(at.prelude) ?? { at, queries: [] };
      stage.queries.push(query);
      stages.set(at.prelude, stage);
    }
    const found = new Map<string, ReadonlyMap<string, TemplateCheckerVerdict>>();
    for (const [prelude, { at, queries }] of stages) {
      const answers = await verdicts(queries, at);
      if (answers.size > 0) found.set(prelude, answers);
    }
    return found;
  }

  /** The table to fill, or a KST_TEMPLATE_NOT_FOUND or KST_TEMPLATE_PREPARATION_FAILED refusal. */
  function tableOf(
    template: ProgramTemplateRefV1,
    retained: ProgramNfSourceV1,
  ): TemplateSlotTable | ProgramDiagnostic {
    if ("library" in template) {
      const found = libraryTemplates().templates.get(template.library);
      return (
        found?.table ??
        userDiagnostic(
          "KST_TEMPLATE_NOT_FOUND",
          withKindHint(
            `karst/templates has no template ${template.library}`,
            libraryKindHintV1(
              template.library,
              "template",
              "either",
              undefined,
              retained.sourceOwner === "project",
            ),
          ),
          "fix-template-source",
          { template: template.library, reason: "template-not-found" },
        )
      );
    }
    return projectTable(retained, template.project.path, template.project.export);
  }

  /**
   * `fills` in `TemplateFillValue` form: expression text lowered to NF (KST_TEMPLATE_FILL_TYPE_MISMATCH naming the slot
   * when it does not lower), child templates by reference replaced by their tables (KST_TEMPLATE_NOT_FOUND when
   * there is none), at any depth.
   */
  function resolvedFills(
    fills: Readonly<Record<string, ProgramTemplateFillValueV1>>,
    retained: ProgramNfSourceV1,
    prefix = "",
  ):
    | { readonly ok: true; readonly fills: Readonly<Record<string, TemplateFillValue>> }
    | { readonly ok: false; readonly diagnostic: ProgramDiagnostic } {
    const out: Record<string, TemplateFillValue> = {};
    for (const [slot, value] of Object.entries(fills)) {
      if (value.kind === "scope-binding" && Object.hasOwn(value, "collection")) {
        return {
          ok: false,
          diagnostic: userDiagnostic(
            "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            "A row binding's collection is completed from its parent",
            "fix-template-fill",
            { slot: `${prefix}${slot}`, upstream: {} },
          ),
        };
      }
      if (value.kind === "expression" && "source" in value) {
        const lowered = lowerTemplateExpressionSourceV1(value.source);
        if (!lowered.ok) {
          return {
            ok: false,
            diagnostic: userDiagnostic(
              "KST_TEMPLATE_FILL_TYPE_MISMATCH",
              `Template fill ${prefix}${slot} is not one TSX expression: ${lowered.reason}`,
              "fix-template-fill",
              { slot: `${prefix}${slot}`, checker: "grammar" },
            ),
          };
        }
        out[slot] = { kind: "expression", nf: lowered.nf };
      } else if (value.kind === "child-template" || value.kind === "child-list") {
        const items = value.kind === "child-template" ? [value] : value.items;
        const resolved: {
          key?: string;
          table: TemplateSlotTable;
          fills: Readonly<Record<string, TemplateFillValue>>;
        }[] = [];
        for (const [index, item] of items.entries()) {
          const table = "template" in item ? tableOf(item.template, retained) : item.table;
          if (!("slots" in table)) return { ok: false, diagnostic: table };
          const inner = resolvedFills(
            item.fills,
            retained,
            `${prefix}${slot}${value.kind === "child-list" ? `[${index}]` : ""}/`,
          );
          if (!inner.ok) return inner;
          resolved.push({
            ...(item.key === undefined ? {} : { key: item.key }),
            table,
            fills: inner.fills,
          });
        }
        out[slot] =
          value.kind === "child-template"
            ? { kind: "child-template", ...resolved[0]! }
            : { kind: "child-list", items: resolved };
      } else {
        out[slot] = value as TemplateFillValue;
      }
    }
    return { ok: true, fills: out };
  }

  /** The project template `name` of application module `path` as the retained NF has it. */
  function projectTable(
    retained: ProgramNfSourceV1,
    path: string,
    name: string,
  ): TemplateSlotTable | ProgramDiagnostic {
    const program = new Set(
      retained.sourceOwner === "project" ? [] : retained.modules.map((module) => module.path),
    );
    const file: NormFile | undefined = program.has(path)
      ? undefined
      : retained.normalized.files.find((row) => row.path === path);
    if (file === undefined) {
      return userDiagnostic(
        "KST_TEMPLATE_NOT_FOUND",
        `${path} is not an application module`,
        "fix-template-source",
        { template: name, reason: "template-not-found" },
      );
    }
    const key = `${path}\0${name}`;
    const module = moduleIdentity(file);
    // The description is comment text, outside NF identity: a comment edit re-prepares the table
    // (its qualification key stays `module`).
    const comments = file.sourceComments?.sourceFingerprint ?? null;
    const cached = projectTables.get(key);
    if (cached?.module === module && cached.comments === comments) return cached.table;
    const prepared = prepareTemplate(file, name, {
      templateOrigin: "project",
      knownPaths: projectPathSet(retained.normalized.files),
    });
    if (!prepared.ok) {
      return userDiagnostic(
        prepared.code,
        `Template ${name} in ${path} cannot be prepared (${prepared.reason})`,
        "fix-template-source",
        {
          template: name,
          reason: prepared.reason,
          ...(prepared.slot === undefined ? {} : { slot: prepared.slot }),
        },
      );
    }
    projectTables.set(key, { module, comments, table: prepared.table });
    catalogTemplateVersionV1(prepared.table);
    preparedFrom.set(prepared.table, module);
    return prepared.table;
  }

  /**
   * `fills` with every project table of a child-template fill, at any depth, replaced by the table
   * prepared from the current module. A caller's table only names its template: one prepared
   * from an older module (other imports) would place that module's bindings, and a forged one
   * would carry its own slots. A module that no longer holds the same declaration refuses.
   */
  function currentChildTables(
    fills: Readonly<Record<string, TemplateFillValue>>,
    retained: ProgramNfSourceV1,
  ):
    | { readonly ok: true; readonly fills: Readonly<Record<string, TemplateFillValue>> }
    | { readonly ok: false; readonly diagnostic: ProgramDiagnostic } {
    const out: Record<string, TemplateFillValue> = {};
    for (const [slot, value] of Object.entries(fills)) {
      if (value.kind !== "child-template" && value.kind !== "child-list") {
        out[slot] = value;
        continue;
      }
      const items = value.kind === "child-template" ? [value] : value.items;
      const current: {
        key?: string;
        table: TemplateSlotTable;
        fills: Readonly<Record<string, TemplateFillValue>>;
      }[] = [];
      for (const item of items) {
        let table = item.table;
        if (libraryIdentity()(table) === undefined) {
          const { module: path, export: name, declarationId } = table.template;
          const found = projectTable(retained, path, name);
          if (!("slots" in found)) return { ok: false, diagnostic: found };
          if (found.template.declarationId !== declarationId) {
            return {
              ok: false,
              diagnostic: userDiagnostic(
                "KST_TEMPLATE_NOT_FOUND",
                `Template ${name} in ${path} is not the declaration its table was prepared from; prepare it again`,
                "fix-template-source",
                { template: name, reason: "template-not-found" },
              ),
            };
          }
          table = found;
        }
        const inner = currentChildTables(item.fills, retained);
        if (!inner.ok) return inner;
        current.push({
          ...(item.key === undefined ? {} : { key: item.key }),
          table,
          fills: inner.fills,
        });
      }
      out[slot] =
        value.kind === "child-template"
          ? { kind: "child-template", ...current[0]! }
          : { kind: "child-list", items: current };
    }
    return { ok: true, fills: out };
  }

  /** The address of the first library `external-reference` slot `fills` give, at any depth. */
  function libraryComponentFill(
    table: TemplateSlotTable,
    fills: Readonly<Record<string, TemplateFillValue>>,
    at: string,
  ): string | undefined {
    const library = libraryIdentity()(table) !== undefined;
    for (const slot of table.slots) {
      const value = fills[slot.id];
      if (value === undefined) continue;
      if (library && slot.kind === "external-reference") return `${at}${slot.id}`;
      const items =
        value.kind === "child-template" ? [value] : value.kind === "child-list" ? value.items : [];
      for (const [index, item] of items.entries()) {
        const found = libraryComponentFill(
          item.table,
          item.fills,
          `${at}${slot.id}${value.kind === "child-list" ? `[${index}]` : ""}/`,
        );
        if (found !== undefined) return found;
      }
    }
    return undefined;
  }

  /** Resolve declared parent values and admitted schema sources before filling. */
  function completedFills(
    table: TemplateSlotTable,
    fills: Readonly<Record<string, TemplateFillValue>>,
    schema: LibraryTemplateSourceFactsV1,
    basis: FillBasis,
  ):
    | { readonly ok: true; readonly fills: Readonly<Record<string, TemplateFillValue>> }
    | { readonly ok: false; readonly diagnostic: ProgramDiagnostic } {
    const completed = libraryTemplateFillsV1(table, fills, schema, libraryIdentity());
    if (!completed.ok) return { ok: false, diagnostic: sourceDiagnostic(completed) };
    // A component fill is never type-checked on a program target (no gate type check), so a
    // picker whose props do not fit would save and fail only at run time.
    const component =
      basis.project === undefined ? libraryComponentFill(table, completed.fills, "") : undefined;
    return component === undefined
      ? completed
      : {
          ok: false,
          diagnostic: userDiagnostic(
            "KST_SOURCE_REQUEST_INVALID",
            `Template fill ${component} takes a component, which only a project target type-checks`,
            "fix-source-request",
            {
              component: "template-fill",
              reason: "unsupported-field",
              field: `operations[0].fills.${component}`,
              expected: "project",
            },
          ),
        };
  }

  function sourceDiagnostic(
    result: Exclude<ReturnType<typeof libraryTemplateFillsV1>, { readonly ok: true }>,
  ): ProgramDiagnostic {
    if (result.code === "KST_TEMPLATE_FILL_TYPE_MISMATCH")
      return fillRefusalDiagnostic({
        kind: "refused",
        code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
        slot: result.slot,
        checker: "grammar",
        reason: result.reason,
      });
    return result.code === "KST_CREATE_ACTION_FIELD_UNFILLED"
      ? userDiagnostic(
          result.code,
          `Create in ${result.collection} is unavailable: ${result.fields.join(", ")} have no input or literal`,
          "supply-create-fields",
          { collection: result.collection, fields: [...result.fields] },
        )
      : userDiagnostic(
          result.code,
          // A form input refusal's reason starts with its slot (`fields.0.input is "x"; expected ...`).
          result.reason?.startsWith(`${result.slot} `) !== true
            ? `${notListedText(result.slot, result.upstream)}${result.reason === undefined ? "" : `: ${result.reason}`}`
            : `Template fill ${result.reason}`,
          "fix-template-fill",
          { ...result.repair.params },
        );
  }

  /**
   * A fill refusal of `table`. A root slot reading a binding its placement lacks names the library
   * templates whose child slot provides that binding to `table`, as `parents`: RowsChart's `rows`
   * comes from DataSource (slot views).
   */
  function fillRefusalOf(
    table: TemplateSlotTable,
    result: Extract<TemplateFillResult, { readonly kind: "refused" }>,
  ): ProgramDiagnostic {
    const diagnostic = fillRefusalDiagnostic(result);
    if (result.code !== "KST_TEMPLATE_FILL_SCOPE_MISMATCH" || result.slot.includes("/"))
      return diagnostic;
    const parents = [...libraryTemplates().templates].flatMap(([name, row]) =>
      row.table.slots
        .filter(
          (slot) =>
            slot.scope.some((binding) => binding.name === result.binding) &&
            libraryTemplateChildAllowedV1(slot, table, libraryIdentity()),
        )
        .map((slot) => `${name} (slot ${slot.id})`),
    );
    if (parents.length === 0) return diagnostic;
    return userDiagnostic(
      "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
      `${diagnostic.message}; ${result.binding} is provided by ${parents.join(" or ")}: fill that template and give this one in that slot, or add it to an instance that exists with instance.update and changes.append { template: that template, slot, children }`,
      "fix-template-fill",
      { slot: result.slot, binding: result.binding, parents },
    );
  }

  function specializationLookup(
    tables: ReadonlyMap<string, TemplateSlotTable>,
    current: Occurrence,
  ): TemplateSpecializationLookup {
    return ({ template, slot, fills }) => {
      const table = tables.get(tableKey(template));
      if (table === undefined)
        throw new TypeError(`template ${template.export} was not supplied to this fill`);
      const found = lookupTemplateSlotV1(
        specializations.get(table, current.schema, current.selector.acceptedRecordId),
        slot,
        fills,
      );
      if (found === undefined) return undefined;
      if (!found.ok) return { ok: false };
      const row = found.entry;
      if (row.kind === "expression")
        return { ok: true, fact: { kind: "expression", type: row.type } };
      // Field entries offer names; a field-path fill is looked up by its dot-joined path.
      const candidates =
        row.kind === "collection"
          ? row.candidates
          : row.kind === "field"
            ? row.candidates.map((candidate) => candidate.name)
            : row.candidates;
      return {
        ok: true,
        fact: {
          kind: "candidates",
          ...(candidates === undefined ? {} : { candidates }),
          type: row.type,
          // Why a field is no candidate, such as a multiple enum in a slot of one value.
          ...(row.kind === "field" && row.reasons !== undefined ? { reasons: row.reasons } : {}),
        },
      };
    };
  }

  /** `number` counts past keys already taken; the first candidate is 0. `batch` is a batch create's entry index. */
  function derivedKey(
    basis: FillBasis,
    entry: ProgramTemplateFillV1,
    fill: number,
    number: number,
    batch?: number,
  ): string {
    const digest = hashCanonicalId(
      "b3:",
      new TextEncoder().encode(
        canonicalJson({
          target: basis.project?.snapshot ?? basis.programId,
          expectedHead: basis.expectedHead,
          template: entry.template,
          path: entry.placement.path,
          fill,
          attempt: number,
          ...(batch === undefined ? {} : { batch }),
          ...(entry.instanceKey === undefined ? {} : { requestedKey: entry.instanceKey }),
          ...(basis.unsaved === null ? {} : { source: basis.unsaved }),
        }),
      ),
    );
    return `k${digest.slice("b3:".length, "b3:".length + 10)}`;
  }

  /** A blueprint create's assembly key, derived as `derivedKey` derives an instance key. */
  function derivedAssemblyKey(
    basis: FillBasis,
    group: BlueprintGroup,
    number: number,
    batch?: number,
  ): string {
    const digest = hashCanonicalId(
      "b3:",
      new TextEncoder().encode(
        canonicalJson({
          target: basis.project?.snapshot ?? basis.programId,
          expectedHead: basis.expectedHead,
          blueprint: group.record.name,
          path: group.path,
          fill: group.origin,
          attempt: number,
          ...(batch === undefined ? {} : { batch }),
          ...(basis.unsaved === null ? {} : { source: basis.unsaved }),
        }),
      ),
    );
    return `k${digest.slice("b3:".length, "b3:".length + 10)}`;
  }

  /**
   * The basis at exactly `expectedHead`, or a refusal. With `source`, that unsaved source is the
   * basis; a null head requires the program to have none (KST_PROGRAM_HEAD_CONFLICT `exists`).
   */
  async function begin(
    request: SourceTemplateBasisV1,
    gateAcceptedNorm?: NormProject,
  ): Promise<
    | (FillBasis & { readonly kind: "begun" })
    | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>
  > {
    if ("kind" in request && request.kind === "project") {
      if (!("currentSnapshot" in ports)) throw new TypeError("Project fill needs a project filler");
      const stale = () =>
        refusedWith(
          request.snapshot.accepted,
          userDiagnostic(
            "KST_SOURCE_TARGET_STALE",
            "The project basis moved; reread before filling",
            "reread-source-basis",
            { reason: "expected-hash" },
          ),
        );
      if (canonicalJson(ports.currentSnapshot()) !== canonicalJson(request.snapshot))
        return stale();
      const loaded = await ports.history.loadAcceptedRevision(request.snapshot.accepted);
      if (loaded.kind !== "loaded")
        return {
          kind: "refused",
          selector: request.snapshot.accepted,
          diagnostics: loaded.diagnostics.map((row) => ({
            code: row.code,
            fault: row.fault,
            message: `Accepted project source unavailable: ${row.code}`,
            repair: {
              id: row.repair.id,
              params: JSON.parse(JSON.stringify(row.repair.params)) as Record<string, JsonValue>,
            },
          })),
        };
      const accepted = loaded.material.source.files.map((file) => ({
        path: file.path,
        source: new TextDecoder("utf-8", { fatal: true }).decode(file.bytes),
      }));
      const retainedNorm =
        gateAcceptedNorm === undefined
          ? await ports.acceptedNormProject(request.snapshot)
          : { kind: "available" as const, project: gateAcceptedNorm };
      if (retainedNorm.kind === "refused")
        return {
          kind: "refused",
          selector: request.snapshot.accepted,
          diagnostics: retainedNorm.diagnostics,
        };
      const acceptedNorm = retainedNorm.project;
      const acceptedSource = {
        selector: request.snapshot.accepted,
        modules: accepted,
        normalized: acceptedNorm,
        sourceOwner: "project" as const,
      };
      const current = occurrenceOf(acceptedSource);
      const modules = request.source ?? accepted;
      let normalized = acceptedNorm;
      if (request.source !== undefined) {
        try {
          normalized = await ports.normalize(
            modules,
            gateAcceptedNorm === undefined ? { snapshot: request.snapshot, accepted } : undefined,
          );
        } catch (error) {
          // A draft that does not normalize refuses with its own diagnostic, as a program's does
          // (`sourceNf`). Unwrapped, a project write's session boundary reports a system fault.
          if (!(error instanceof NormalizeError) || error.fault !== "user") throw error;
          return refusedWith(
            request.snapshot.accepted,
            userDiagnostic(
              error.code,
              error.message,
              error.repair.id,
              (error.repair.params ?? {}) as Record<string, JsonValue>,
            ),
          );
        }
      }
      const retained =
        request.source === undefined ? acceptedSource : { ...acceptedSource, modules, normalized };
      if (canonicalJson(ports.currentSnapshot()) !== canonicalJson(request.snapshot))
        return stale();
      return {
        kind: "begun",
        programId: null,
        expectedHead: null,
        project: request,
        profile: "project",
        material: null,
        accepted: loaded.value,
        retained,
        current,
        schema: acceptedSource,
        unsaved:
          request.source === undefined
            ? null
            : hashCanonicalId("b3:", new TextEncoder().encode(canonicalJson(modules))),
        sources: {
          ...current.schema,
          routeLinks: nfRouteLinkPathsV1(
            retained.normalized.files,
            routingOf({ accepted: loaded.value }),
          ),
          routeLinkLabel: pageLinkLabelsV1(
            retained.normalized.files,
            routingOf({ accepted: loaded.value }),
          ),
          paramRoutes: nfRouteParamPathsV1(
            retained.normalized.files,
            routingOf({ accepted: loaded.value }),
          ),
        },
      };
    }
    const { programId, expectedHead, source } = request as ProgramTemplateBasisV1;
    if (ports.templates === undefined)
      throw new TypeError("this program service has no template ports");
    if (expectedHead === null && source === undefined)
      throw new TypeError("a template basis without a saved head needs its source");
    let profile = "default";
    let material: ProgramMaterialV1 | null = null;
    if (expectedHead === null) {
      const existing = await programPorts().open(programId);
      if (existing !== null) {
        return refusedWith(
          programPorts().acceptedSelector(),
          userDiagnostic(
            "KST_PROGRAM_HEAD_CONFLICT",
            `Program ${programId} already has a saved head; fill against it`,
            "refresh-program-head",
            { reason: "exists", programId, currentHead: existing.head.revisionId },
          ),
        );
      }
    } else {
      const head = await programHeadV1(programPorts(), programId, expectedHead);
      if (head.kind === "refused") return head;
      material = head.program.head.material;
      profile = material.programProfile ?? "default";
    }
    let retainedResult: Awaited<ReturnType<ProgramTemplateFillPortsV1["sourceNf"]>>;
    if (source !== undefined) {
      retainedResult = await programPorts().sourceNf({ programId, modules: source });
    } else {
      const selector = programPorts().acceptedSelector();
      retainedResult = await programPorts().retainedNf({
        programId,
        revisionId: expectedHead!,
        ...(selector === null ? {} : { selector }),
      });
    }
    if (retainedResult.kind === "refused") return retainedResult;
    const retained = retainedResult.retained;
    const unsaved =
      source === undefined
        ? null
        : hashCanonicalId(
            "b3:",
            new TextEncoder().encode(
              canonicalJson(retained.modules.map(({ path, source: text }) => ({ path, text }))),
            ),
          );
    const current = occurrenceOf(retained);
    return {
      kind: "begun" as const,
      programId,
      expectedHead,
      profile,
      material,
      retained,
      unsaved,
      current,
      schema: retained,
      sources: {
        ...current.schema,
        routeLinks: nfRouteLinkPathsV1(retained.normalized.files),
        routeLinkLabel: pageLinkLabelsV1(retained.normalized.files, undefined),
        paramRoutes: nfRouteParamPathsV1(retained.normalized.files),
      },
    };
  }

  /** Project template keys of each preparation this filler issued, for `saved`. */
  const preparedTemplates = new WeakMap<ProgramPreparedSubmissionV1, readonly string[]>();

  /** The library name of `table` when it is a family part, which renders only in its family's slot. */
  function familyPart(table: TemplateSlotTable): string | undefined {
    const part = libraryIdentity()(table);
    return part !== undefined && libraryIdentity().familyParts?.has(part) === true
      ? part
      : undefined;
  }
  /** The family templates and slots that take the family part `part`. */
  function familySlots(
    part: string,
  ): readonly { readonly template: string; readonly slot: string }[] {
    // The same family rule as familyParts: a URL page's child is not a family part.
    return [...libraryTemplates().templates]
      .filter(([, row]) => row.table.page === undefined || row.table.page.kind === "layout")
      .flatMap(([name, row]) =>
        row.table.slots
          .filter((slot) => slot.templates?.includes(part) === true)
          .map((slot) => ({ template: name, slot: slot.id })),
      );
  }
  /**
   * The placements a create of `table` admits by `fillInput`'s rules: a family part none (it is
   * given in a family slot), a collection preset only a new project module, a page template only a
   * project route, a route and a JSX placement only a component; a program has no route.
   */
  function placementsOf(table: TemplateSlotTable, project: boolean): ProgramTemplatePlacementsV1 {
    const part = familyPart(table);
    if (part !== undefined)
      return Object.freeze({
        placements: Object.freeze([]),
        partOf: Object.freeze(familySlots(part)),
      });
    let kinds: readonly ProgramTemplatePlacementKindV1[] =
      table.nf.kind === "ComponentDecl" && project
        ? ["route", "new-module", "existing-module", "jsx"]
        : table.nf.kind === "ComponentDecl"
          ? ["new-module", "existing-module", "jsx"]
          : ["new-module", "existing-module"];
    if (templateCollectionPresetV1(table) !== undefined)
      kinds = project ? kinds.filter((kind) => kind === "new-module") : [];
    if (table.page !== undefined) kinds = project ? kinds.filter((kind) => kind === "route") : [];
    return Object.freeze({ placements: Object.freeze(kinds) });
  }

  /**
   * A fill's refusal for its template and placement kind alone, before its path or fills are
   * read: these refusals win over a missing route file path.
   */
  function placementKindRefusal(
    table: TemplateSlotTable,
    placement: ProgramTemplatePlacementRequestV1,
    basis: FillBasis,
  ): ProgramDiagnostic | undefined {
    // A family part renders only in its family's slot: a FieldCase outside a FieldSwitch's Switch
    // shows nothing, and a TabPanel outside TabbedPanels has no tab.
    const part = familyPart(table);
    if (part !== undefined) {
      const families = familySlots(part).map(({ template, slot }) => `${template} (slot ${slot})`);
      return userDiagnostic(
        "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
        `${part} is a part of ${families.join(" or ")}; fill that template and give ${part} in that slot`,
        "fix-template-fill",
        { slot: "template", upstream: {} },
      );
    }
    if (templateCollectionPresetV1(table) !== undefined && basis.project === undefined) {
      return userDiagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        "A collection preset creates an application collection, which only an application target holds",
        "fix-source-request",
        { component: "application_write", reason: "request-shape" },
      );
    }
    if (templateCollectionPresetV1(table) !== undefined && placement.kind !== "module") {
      const expected = '{kind: "new-module", path}';
      return userDiagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        `A collection preset must create a new application module: placement ${expected}, such as {"kind":"new-module","path":"src/server/tasks.ts"}`,
        "fix-source-request",
        {
          component: "application_write",
          reason: "request-shape",
          field: "operations[0].placement",
          expected,
        },
      );
    }
    if (table.page !== undefined && (basis.project === undefined || placement.kind !== "route")) {
      // A layout's route placement names only its module; it wraps every top-level route.
      const expected =
        table.page.kind === "layout" ? "a route placement with only path" : "a route placement";
      return userDiagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        `A page template must create an application route: ${expected}`,
        "fix-source-request",
        {
          component: "application_write",
          reason: "request-shape",
          field: "operations[0].placement.kind",
          expected,
        },
      );
    }
    if (
      placement.kind === "route" &&
      (basis.project === undefined || table.nf.kind !== "ComponentDecl")
    ) {
      return userDiagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        "Route placement requires a project component template",
        "fix-source-request",
        { component: "application_write", reason: "request-shape" },
      );
    }
    if (
      table.page?.kind === "layout" &&
      placement.kind === "route" &&
      (placement.routePath !== undefined || placement.parent !== undefined)
    ) {
      const field =
        placement.routePath !== undefined
          ? "operations[0].placement.routePath"
          : "operations[0].placement.parent";
      return userDiagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        `A layout template wraps the top-level routes; omit ${field}`,
        "fix-source-request",
        {
          component: "application_write",
          reason: "request-shape",
          field,
          expected: "omitted",
        },
      );
    }
    return undefined;
  }

  /** One fill's table and completed caller fills against the basis, or its hold or refusal. */
  function fillInput(
    entry: ProgramTemplateFillV1,
    basis: FillBasis,
  ): FillInput | Exclude<ProgramTemplateFillPreparationV1, { readonly kind: "prepared" }> {
    const { retained, current, sources } = basis;
    const table = tableOf(entry.template, retained);
    if (!("slots" in table)) return refusedWith(retained.selector, table);
    const kindRefusal = placementKindRefusal(table, entry.placement, basis);
    if (kindRefusal !== undefined) return refusedWith(retained.selector, kindRefusal);
    // A record page reads params.id, or its slugField's parameter; its derived path ends with it.
    const recordParam = recordPageParamV1(entry.fills);
    if (
      table.page?.kind === "record" &&
      entry.placement.kind === "route" &&
      entry.placement.routePath !== undefined &&
      !nfRouteParamsOfTargetV1(retained.normalized.files, {
        ...entry.placement,
        routePath: entry.placement.routePath,
      }).includes(recordParam)
    ) {
      return refusedWith(
        retained.selector,
        userDiagnostic(
          "KST_RECORD_PAGE_PATH_WITHOUT_ID",
          `A record page's URL must have the parameter :${recordParam}; ${entry.placement.routePath} has none. End the path with /:${recordParam}`,
          "add-record-path-id",
          { routePath: entry.placement.routePath, param: recordParam },
        ),
      );
    }
    const resolved = resolvedFills(entry.fills, retained);
    if (!resolved.ok) return refusedWith(retained.selector, resolved.diagnostic);
    const children = currentChildTables(resolved.fills, retained);
    if (!children.ok) return refusedWith(retained.selector, children.diagnostic);
    // Completion keeps every child table, so the tables are known before it.
    const tables = new Map([[tableKey(table.template), table]]);
    childTables(children.fills, tables);
    // Route params belong to this fill's placement: a program target and a new module or
    // declaration have no route that renders them.
    const placement = entry.placement;
    const routeParams = ![...tables.values()].some((row) =>
      row.slots.some((slot) => slot.from === "route-params"),
    )
      ? undefined
      : basis.project === undefined
        ? []
        : placement.kind === "route"
          ? nfRouteParamsOfTargetV1(
              retained.normalized.files,
              { ...placement, routePath: placement.routePath ?? "" },
              routingOf(basis),
            )
          : placement.kind === "jsx"
            ? nfRouteParamsOfTargetV1(retained.normalized.files, placement.parent, routingOf(basis))
            : [];
    const completed = completedFills(
      table,
      children.fills,
      routeParams === undefined ? sources : { ...sources, routeParams },
      basis,
    );
    if (!completed.ok) return refusedWith(retained.selector, completed.diagnostic);
    const caller = completed.fills;
    const missing = missingSlots(table, caller, "");
    if (missing.length > 0) return held(retained.selector, missing);
    // Every project table here was prepared by this service (`projectTable`), from its module.
    const projectTemplates = [...tables.values()]
      .filter((row) => libraryIdentity()(row) === undefined)
      .map(
        (row) =>
          `${preparedFrom.get(row)!}\0${row.template.export}\0${row.template.declarationId}\0${basis.profile}`,
      );
    // The filled declaration runs in the target module; locale helpers depend on its profile.
    const target = targetProfile(basis, entry.placement.path);
    return {
      table,
      caller,
      specialization: specializationLookup(tables, current),
      projectTemplates,
      ...(target === undefined ? {} : { target }),
    };
  }

  async function prepareSet(
    request: ProgramTemplateFillSetRequestV1,
  ): Promise<ProgramTemplateFillSetPreparationV1> {
    if (request.fills.length === 0)
      throw new TemplateFillRequestError("a template fill set has no fills");
    // A working draft is never prepared here: that would save it without its Accept.
    if ((request.expectedHead === null) !== (request.source !== undefined)) {
      throw new TypeError("a prepared fill set takes a saved head, or a create basis without one");
    }
    const basis = await begin(request);
    if (basis.kind === "refused") return basis;
    const placed = await placeOn(basis, request.fills);
    if (placed.kind !== "placed") return placed;
    const { executed, filled, outcomes, unqualified, projectTemplates } = placed;
    const covered =
      unqualified || basis.unsaved !== null
        ? undefined
        : programCoveredNfV1({
            selector: executed.retained.selector,
            retained: executed.retained.normalized,
            outcome: executed.outcome,
          });
    await writeProgramRecords(basis.programId!, executed);
    const prepared = await programPorts().prepareSubmission(
      basis.expectedHead === null
        ? {
            programId: basis.programId!,
            files: executed.files,
            ...(request.persistence === "ephemeral" ? { persistence: "ephemeral" as const } : {}),
          }
        : {
            programId: basis.programId!,
            expectedHead: basis.expectedHead,
            files: executed.files,
            ...(covered === undefined ? {} : { covered }),
          },
    );
    if (prepared.kind === "refused") return prepared;
    preparedTemplates.set(prepared.prepared, projectTemplates);
    return Object.freeze({
      kind: "prepared" as const,
      prepared: prepared.prepared,
      // Slots covered, and the batch's source verified trusted: link code a navigation or the
      // AppShell's render-prop wrap adds is caller-shaped NF, which normalization checks.
      covered: filled.every((row) => row.covered) && executed.outcome.verification === "trusted",
      fills: outcomes,
      unqualified,
      modules: nfExecutedModuleChangesV1(executed),
    });
  }

  async function applySet(
    request:
      | ProgramTemplateDraftFillSetRequestV1
      | (ProjectTemplateBasisV1 & { readonly fills: readonly ProgramTemplateSetEntryV1[] }),
    gateAcceptedNorm?: NormProject,
  ): Promise<ProgramTemplateFillSetAppliedV1> {
    if (request.fills.length === 0)
      throw new TemplateFillRequestError("a template fill set has no fills");
    const basis = await begin(request, gateAcceptedNorm);
    if (basis.kind === "refused") return basis;
    const placed = await placeOn(basis, request.fills);
    if (placed.kind !== "placed") return placed;
    // A project caller stores the records in its history; a program draft's go to its store here.
    if (basis.project === undefined) await writeProgramRecords(basis.programId!, placed.executed);
    return Object.freeze({
      kind: "applied" as const,
      files: placed.executed.files,
      executed: placed.executed,
      unqualified: placed.unqualified,
      projectTemplates: placed.projectTemplates,
      covered:
        placed.filled.every((row) => row.covered) &&
        placed.executed.outcome.verification === "trusted",
      fills: placed.outcomes,
      modules: nfExecutedModuleChangesV1(placed.executed),
    });
  }

  /**
   * Each fill's outcome; a stub's (`stubPaths` holds its module) names its root declaration's node
   * instead of an instance, and a fill that reuses an existing collection (`reusedRoots`) names
   * that collection's declaration and node.
   */
  function entryOutcomes(
    filled: readonly FilledTemplate[],
    keys: readonly string[],
    links: readonly ("added" | "listed" | "absent" | undefined)[],
    stubPaths: readonly (string | undefined)[],
    reusedRoots: readonly (CreatedRoot | undefined)[],
    /** Per part fill: placed by `existing-module`, and nothing in its module names it. */
    unrendered: readonly boolean[] = [],
  ): readonly Exclude<ProgramTemplateFillEntryOutcomeV1, ProgramAssemblyOutcomeV1>[] {
    return Object.freeze(
      filled.map((row, index) => {
        const reused = reusedRoots[index];
        if (reused !== undefined)
          return Object.freeze({
            covered: true,
            uncovered: Object.freeze([]),
            name: reused.name,
            node: reused.node!,
            declared: Object.freeze([]),
          });
        const path = stubPaths[index];
        const stem = path === undefined ? undefined : applicationModuleStemV1(path);
        if (path !== undefined && stem === undefined)
          throw new TypeError(`a stub fill's module ${path} has no application node id`);
        return Object.freeze({
          covered: row.covered,
          uncovered: row.uncovered,
          name: row.name,
          ...(stem === undefined
            ? { instanceKey: keys[index]! }
            : { node: formatApplicationNodeIdV1({ form: "decl", stem, name: row.name }) }),
          declared: Object.freeze(
            row.declarations.map(({ slot, name, key }) => Object.freeze({ slot, name, key })),
          ),
          ...(links[index] === undefined ? {} : { link: links[index] }),
          ...(stem === undefined && unrendered[index] === true
            ? { unrendered: true as const }
            : {}),
        });
      }),
    );
  }

  const blueprints = (): readonly LibraryBlueprintRecordV1[] =>
    ports.templates?.blueprints ?? LIBRARY_BLUEPRINT_RECORDS;

  /** A blueprint part of a set: its create and part key, and the request entry it came from. */
  type SetPart = {
    readonly group: BlueprintGroup;
    readonly part: string;
    readonly origin: number;
    /** A kept part's parameters by the slot address they feed (`BlueprintRawPartV1.fed`). */
    readonly fed?: ReadonlyMap<string, readonly string[]>;
    /** Its directly filled addresses (`BlueprintRawPartV1.direct`). */
    readonly direct?: ReadonlySet<string>;
    /** Its page writes no `info.list` (`BlueprintRawPartV1.unlisted`). */
    readonly unlisted?: true;
    /** The children its blueprint entry's appends gave it (`catalogPartAppendsV1`). */
    readonly appended?: readonly CatalogPartAppendedV1[];
  };

  /**
   * The part fills of a set: a template fill is itself; a blueprint
   * entry expands into its kept parts, each placed by its `placements` entry or its default.
   * `origin` names each part fill's request entry, `parts` its blueprint part. A placement for a
   * part whose toggle is off refuses.
   */
  function expandEntries(
    basis: FillBasis,
    requested: readonly ProgramTemplateSetEntryV1[],
  ):
    | {
        readonly entries: readonly ProgramTemplateFillV1[];
        readonly origin: readonly number[];
        readonly parts: readonly (SetPart | undefined)[];
        /** Each blueprint entry's create, in request order. */
        readonly groups: readonly BlueprintGroup[];
        /** Under file pages, each page fill's route file (`filePageOf`). */
        readonly pageFiles: readonly (Extract<FilePageTargetV1, { kind: "file" }> | undefined)[];
      }
    | ProgramTemplateFillSetUnpreparedV1 {
    const { retained } = basis;
    const entries: ProgramTemplateFillV1[] = [];
    const origin: number[] = [];
    const parts: (SetPart | undefined)[] = [];
    const groups: BlueprintGroup[] = [];
    // Default module paths are numbered past existing modules and every requested placement.
    const taken = new Set([
      ...retained.normalized.files.map((file) => file.path),
      ...retained.modules.map((module) => module.path),
      ...requested.flatMap((entry) =>
        ("template" in entry ? [entry.placement] : Object.values(entry.placements ?? {})).flatMap(
          (placement) => placement.path ?? [],
        ),
      ),
    ]);
    const existing = new Set([
      ...retained.normalized.files.map((file) => file.path),
      ...retained.modules.map((module) => module.path),
    ]);
    const pageFiles: (Extract<FilePageTargetV1, { kind: "file" }> | undefined)[] = [];
    // Under file pages: the modules that exist and the route files earlier fills take, and those
    // page files by full path. A page file an earlier entry of the batch removed (a page part it
    // moved) is free again.
    const present = new Set(retained.normalized.files.map((file) => file.path));
    const claimed = new Set(
      [...existing].filter((path) => present.has(path) || basis.staged?.has(path) !== true),
    );
    const requestedPages = new Map<string, string>();
    // Emptied modules an assembly record may take, each once (`assemblyModulePath`).
    const freeModules = emptiedModules(basis);
    // The modules a fill of the set places into other than as its page: no placeholder among them is replaced.
    const targeted = new Set(
      requested.flatMap((entry) =>
        ("template" in entry ? [entry.placement] : Object.values(entry.placements ?? {})).flatMap(
          (placement) => (placement.kind === "route" ? [] : [placement.path]),
        ),
      ),
    );
    /**
     * The KST_SOURCE_REQUEST_INVALID refusal of a route placement at `field` without the path only
     * a page file under file pages derives: a route table's page names its own new module, such
     * as `free`.
     */
    const pathMissing = (field: string, free: string | undefined) =>
      userDiagnostic(
        "KST_SOURCE_REQUEST_INVALID",
        `${
          routingOf(basis)?.pages === "files"
            ? "Only a page placed now is given its route file"
            : "This project's routes are a route table, so a page names its new module"
        }: give ${field}.path${free === undefined ? "" : `, such as ${free}`}`,
        "fix-source-request",
        {
          component: "application_write",
          reason: "invalid-path",
          field: `${field}.path`,
          ...(free === undefined ? {} : { expected: free }),
        },
      );
    /**
     * A page fill's route file under file pages, or the KST_SOURCE_REQUEST_INVALID refusal of its
     * placement at `field`; `sameEntry` for a part of a create.
     */
    const pageFile = (
      template: TemplateSlotTable | undefined,
      fills: Readonly<Record<string, { readonly kind: string; readonly value?: unknown }>>,
      placement: Extract<ProgramTemplatePlacementRequestV1, { readonly kind: "route" }> | undefined,
      field: string,
      sameEntry?: SameEntryPagesV1,
    ) => {
      const target = filePageOf(
        basis,
        template,
        fills,
        placement ?? {},
        claimed,
        requestedPages,
        targeted,
        (file, component) => assemblyPageOf(basis, file, component),
        sameEntry,
      );
      // A placement without path takes the route file.
      if (
        target?.kind === "file" &&
        placement?.path !== undefined &&
        placement.path !== target.file
      )
        return userDiagnostic(
          "KST_SOURCE_REQUEST_INVALID",
          `This project's pages are files under ${routingOf(basis)!.directory}: the page at ${target.fullPath} is ${target.file}; give ${field}.path ${target.file}`,
          "fix-source-request",
          {
            component: "application_write",
            reason: "invalid-path",
            field: `${field}.path`,
            expected: target.file,
          },
        );
      if (target?.kind === "refused")
        return userDiagnostic("KST_SOURCE_REQUEST_INVALID", target.message, "fix-source-request", {
          component: "application_write",
          reason: "invalid-path",
          field: `${field}.${target.field}`,
          ...(target.file === undefined ? {} : { file: target.file }),
          ...(target.file === undefined || target.component === undefined
            ? {}
            : { placement: jsxPlacementOf(target.file, target.component) }),
          ...(target.move === undefined ? {} : { move: target.move as unknown as JsonValue }),
        });
      return target;
    };
    for (const [index, entry] of requested.entries()) {
      if ("template" in entry) {
        if (entry.placement.kind === "route") {
          const table = tableOf(entry.template, retained);
          const page = pageFile(
            "slots" in table ? table : undefined,
            entry.fills,
            entry.placement,
            "operations[0].placement",
          );
          if (page !== undefined && !("kind" in page))
            return ofFill(refusedWith(retained.selector, page), index);
          if (page !== undefined) {
            taken.add(page.file);
            entries.push({ ...entry, placement: { ...entry.placement, path: page.file } });
            origin.push(index);
            parts.push(undefined);
            pageFiles.push(page);
            continue;
          }
        }
        if (!placedAtPath(entry)) {
          // The template's own placement refusal wins; a page under file pages lacks only its URL.
          const table = tableOf(entry.template, retained);
          const refusal = !("slots" in table)
            ? table
            : (placementKindRefusal(table, entry.placement, basis) ??
              (routingOf(basis)?.pages === "files" &&
              filePageTemplateV1(table) &&
              entry.placement.kind === "route" &&
              entry.placement.routePath === undefined
                ? userDiagnostic(
                    "KST_SOURCE_REQUEST_INVALID",
                    "A page under file pages takes its route file from its URL, and this page has no collection to derive one from: give operations[0].placement.routePath",
                    "fix-source-request",
                    {
                      component: "application_write",
                      reason: "invalid-path",
                      field: "operations[0].placement.routePath",
                    },
                  )
                : undefined));
          if (refusal !== undefined) return ofFill(refusedWith(retained.selector, refusal), index);
          const collection = entry.fills.collection;
          const label = `${collection?.kind === "literal" && typeof collection.value === "string" ? collection.value : ""} ${"library" in entry.template ? entry.template.library : entry.template.project.export}`;
          return ofFill(
            refusedWith(
              retained.selector,
              pathMissing(
                "operations[0].placement",
                generatedModulePathV1("src", label, "tsx", taken),
              ),
            ),
            index,
          );
        }
        // A route or new-module placement creates its module: an existing path or import twin refuses here, naming a free path.
        const collides =
          entry.placement.kind === "route" || entry.placement.kind === "module"
            ? collidingModulePath(entry.placement.path, existing)
            : undefined;
        if (collides !== undefined) {
          const table = tableOf(entry.template, retained);
          const kind = !("slots" in table)
            ? "This template"
            : table.page?.kind === "layout"
              ? "A layout template"
              : table.page !== undefined
                ? "A page template"
                : table.collection !== undefined
                  ? "A collection"
                  : "This placement";
          // The caller's file name in kebab case, numbered past existing modules and their import twins, as generatedModulePathV1 numbers.
          const stem = entry.placement.path.replace(/\.tsx?$/u, "");
          const slash = stem.lastIndexOf("/");
          const free = `${freeModuleStemV1(stem.slice(0, slash), stem.slice(slash + 1), [".ts", ".tsx"], existing)}${entry.placement.path.slice(stem.length)}`;
          return ofFill(
            refusedWith(
              retained.selector,
              userDiagnostic(
                "KST_SOURCE_REQUEST_INVALID",
                `${kind} is placed in a new module, and ${
                  collides === entry.placement.path
                    ? `${collides} already exists`
                    : `${collides} exists, so ${entry.placement.path} would make imports of ${collides.replace(/\.tsx?$/u, "")} ambiguous`
                }; ` + `give operations[0].placement.path a free module path, such as ${free}`,
                "fix-source-request",
                {
                  component: "application_write",
                  reason: "invalid-path",
                  field: "operations[0].placement.path",
                  expected: free,
                },
              ),
            ),
            index,
          );
        }
        entries.push(entry);
        origin.push(index);
        parts.push(undefined);
        pageFiles.push(undefined);
        continue;
      }
      const refuse = (
        code: string,
        message: string,
        id: string,
        params: Record<string, JsonValue>,
      ) => ofFill(refusedWith(retained.selector, userDiagnostic(code, message, id, params)), index);
      const record = blueprints().find((row) => row.name === entry.blueprint);
      if (record === undefined) {
        return refuse(
          "KST_BLUEPRINT_NOT_FOUND",
          withKindHint(
            `The catalog has no blueprint ${entry.blueprint}; choose one template_search lists`,
            libraryKindHintV1(
              entry.blueprint,
              "blueprint",
              "write",
              entry.params as JsonValue,
              basis.project !== undefined,
            ),
          ),
          "choose-catalog-blueprint",
          { blueprint: entry.blueprint, reason: "blueprint-not-found" },
        );
      }
      const target = basis.project === undefined ? "program" : "project";
      if (!record.targets.includes(target)) {
        return refuse(
          "KST_BLUEPRINT_PLACEMENT_INVALID",
          `Blueprint ${record.name} creates pages or collections, which only an application target holds`,
          "fix-assembly-placement",
          { blueprint: record.name, reason: "target" },
        );
      }
      const blueprintTableOf = (name: string) => libraryTemplates().templates.get(name)?.table;
      const expansion = expandBlueprintV1(
        record,
        entry.params,
        blueprintTableOf,
        basis.schema.normalized.files,
      );
      const paramRefused = (row: ProgramDiagnostic) =>
        ofFill(
          refusedWith(
            retained.selector,
            blueprintOptionalComponentDiagnosticV1(
              record,
              row,
              noComponentCandidate(basis),
              entry.params,
            ),
          ),
          index,
        );
      if (!expansion.ok) return paramRefused(expansion.diagnostic);
      // Field parameter kinds: the given values enter here.
      const kindRefused = blueprintFieldKindRefusalV1(
        record,
        expansion.params,
        blueprintTableOf,
        basis.schema.normalized.files,
      );
      if (kindRefused !== undefined) return paramRefused(kindRefused);
      const placements = entry.placements ?? {};
      const unknown = Object.keys(placements).find((part) => !Object.hasOwn(record.parts, part));
      if (unknown !== undefined) {
        return refuse(
          "KST_BLUEPRINT_PLACEMENT_INVALID",
          `Blueprint ${record.name} has no part ${unknown}; its parts are ${Object.keys(record.parts).join(", ")}`,
          "fix-assembly-placement",
          { blueprint: record.name, part: unknown, reason: "invalid" },
        );
      }
      // A placement for a part the params turn off would place nothing: it names the parameter
      // that turns the part on, and a kept part of the same template it may have meant.
      for (const raw of expansion.off) {
        if (placements[raw.part] === undefined) continue;
        const sibling = expansion.parts.filter(
          (kept) => kept.template === raw.template && placements[kept.part] === undefined,
        );
        return ofFill(
          refusedWith(
            retained.selector,
            blueprintPartOffRefusalV1(
              record,
              raw.part,
              sibling.length === 1 ? sibling[0]!.part : undefined,
            ),
          ),
          index,
        );
      }
      // Every supplied placement must fit its part: a route for a page, a new module for a collection.
      for (const raw of expansion.parts) {
        const placement = placements[raw.part];
        if (placement === undefined) continue;
        if (
          (placement.kind === "route") !== (raw.placement === "route") ||
          (raw.placement === "module" && placement.kind !== "module")
        ) {
          const needs =
            raw.placement === "route"
              ? "a route"
              : raw.placement === "module"
                ? "a new module"
                : "a module, declaration or JSX placement";
          return refuse(
            "KST_BLUEPRINT_PLACEMENT_INVALID",
            `Blueprint ${record.name} part ${raw.part} (${raw.template}) needs ${needs} placement`,
            "fix-assembly-placement",
            { blueprint: record.name, part: raw.part, reason: "invalid" },
          );
        }
      }
      // A collection part naming an existing collection borrows it when its declared fields fit
      // the collection as the schema source declares it. A borrowed part takes no placement.
      const borrowed = new Map<string, string>();
      for (const raw of expansion.parts) {
        const table =
          raw.placement === "module"
            ? libraryTemplates().templates.get(raw.template)?.table
            : undefined;
        const collection =
          table === undefined ? undefined : blueprintCollectionOfV1(table, raw.fills);
        const existing =
          collection?.fields === undefined ||
          !Object.hasOwn(basis.current.schema.collections, collection.name)
            ? undefined
            : blueprintBorrowedCollectionV1(basis.schema.normalized.files, collection.name);
        if (existing === undefined) continue;
        const refused = blueprintBorrowRefusalV1(
          record.name,
          raw.part,
          collection!.name,
          existing,
          collection!.fields!,
          {
            ...blueprintCollectionParamsV1(record, raw.part, blueprintTableOf),
            used: blueprintFieldParamValuesV1(record, expansion.params),
          },
        );
        if (refused !== undefined) return ofFill(refusedWith(retained.selector, refused), index);
        if (placements[raw.part] !== undefined) {
          return refuse(
            "KST_BLUEPRINT_PLACEMENT_INVALID",
            `Blueprint ${record.name} part ${raw.part} borrows the existing collection ${collection!.name} and takes no placement`,
            "fix-assembly-placement",
            { blueprint: record.name, part: raw.part, reason: "invalid" },
          );
        }
        borrowed.set(raw.part, collection!.name);
      }
      // Modules the request places parts in must be new and distinct, as import paths too: two
      // parts' paths, or a part's path and an existing module, that share a stem refuse naming both.
      const chosen: { readonly part: string; readonly path: string }[] = [];
      for (const raw of expansion.parts) {
        const placement = placements[raw.part];
        // Under file pages a page part's path is its route file, which `pageFile` checks.
        if (
          borrowed.has(raw.part) ||
          placement?.path === undefined ||
          (placement.kind !== "route" && placement.kind !== "module") ||
          (placement.kind === "route" && routingOf(basis)?.pages === "files")
        )
          continue;
        const other = chosen.find(
          (row) => collidingModulePath(placement.path, new Set([row.path])) !== undefined,
        );
        const otherPath = other?.path ?? collidingModulePath(placement.path, existing);
        if (otherPath !== undefined) {
          const clash =
            otherPath === placement.path
              ? "the same module"
              : `ambiguous imports of ${placement.path.replace(/\.tsx?$/u, "")}`;
          return refuse(
            "KST_BLUEPRINT_PLACEMENT_INVALID",
            other !== undefined
              ? `Blueprint ${record.name} part ${raw.part} is placed at ${placement.path} and part ${other.part} at ${other.path}, ${clash}; give one of them another path in placements`
              : `Blueprint ${record.name} part ${raw.part} is placed at ${placement.path}, but ${otherPath} already exists (${clash}); give placements.${raw.part} a free path`,
            "fix-assembly-placement",
            {
              blueprint: record.name,
              part: raw.part,
              reason: "collision",
              path: placement.path,
              otherPath,
              ...(other === undefined ? {} : { otherPart: other.part }),
            },
          );
        }
        chosen.push({ part: raw.part, path: placement.path });
      }
      const placed: {
        readonly raw: (typeof expansion.parts)[number];
        readonly placement: FilledTemplatePlacement;
        readonly page?: Extract<FilePageTargetV1, { kind: "file" }>;
      }[] = [];
      // The page files this create's earlier parts take, which a later part's refusal names, with
      // the create's placements as the request gave them when its entry holds them.
      const ownPages = new Map<
        string,
        { readonly part: string; readonly routePath: string; readonly derived: boolean }
      >();
      for (const raw of expansion.parts) {
        if (borrowed.has(raw.part)) continue;
        // Under file pages a page part is its route file: a supplied path must be it.
        const supplied = placements[raw.part];
        const route = supplied?.kind === "route" ? supplied : undefined;
        const page =
          raw.placement !== "route"
            ? undefined
            : pageFile(
                libraryTemplates().templates.get(raw.template)?.table,
                raw.fills,
                route,
                `operations[0].placements.${raw.part}`,
                {
                  part: raw.part,
                  pages: ownPages,
                  ...(basis.placements === undefined ? {} : { placements: basis.placements }),
                },
              );
        if (page !== undefined && !("kind" in page))
          return ofFill(refusedWith(retained.selector, page), index);
        if (page !== undefined) {
          ownPages.set(page.file, {
            part: raw.part,
            routePath: page.routePath,
            derived: route?.routePath === undefined,
          });
          taken.add(page.file);
          placed.push({
            raw,
            placement:
              supplied?.kind === "route"
                ? { ...supplied, path: page.file }
                : { kind: "route", path: page.file, export: "named" },
            page,
          });
          continue;
        }
        if (supplied !== undefined && !hasPlacementPath(supplied))
          return ofFill(
            refusedWith(
              retained.selector,
              pathMissing(
                `operations[0].placements.${raw.part}`,
                defaultPartPlacement(raw, new Set(taken))?.path,
              ),
            ),
            index,
          );
        // A part the request does not place takes its default, clear of every other path and import twin.
        const placement = supplied ?? defaultPartPlacement(raw, taken);
        if (placement === undefined) {
          return refuse(
            "KST_BLUEPRINT_PLACEMENT_INVALID",
            `Blueprint ${record.name} part ${raw.part} is a component; give its placement as placements.${raw.part}`,
            "fix-assembly-placement",
            { blueprint: record.name, part: raw.part, reason: "missing" },
          );
        }
        placed.push({ raw, placement });
      }
      // The assembly module is named as its parts' modules are, from the collection they name (a
      // collection part's `name`, a screen's `collection`), else from the blueprint. It stands where
      // the target keeps its modules, clear of every existing module, part path and import twin.
      const label =
        expansion.parts
          .flatMap((raw) => [raw.fills.name, raw.fills.collection])
          .flatMap((fill) =>
            fill?.kind === "literal" && typeof fill.value === "string" && fill.value !== ""
              ? [fill.value]
              : [],
          )[0] ?? record.name;
      const group: BlueprintGroup = {
        record,
        params: expansion.params,
        borrowed,
        origin: index,
        path: assemblyModulePath(
          basis.project === undefined ? `karst-programs/${basis.programId!}` : "src",
          label,
          taken,
          freeModules,
        ),
      };
      groups.push(group);
      // An append names a part this create places: its children join that part's fills.
      const appends = entry.appends ?? [];
      const unplaced = appends.find((row) => !placed.some(({ raw }) => raw.part === row.part));
      if (unplaced !== undefined)
        return refuse(
          "KST_APPEND_TARGET_NOT_UNIQUE",
          `Part ${unplaced.part} of blueprint ${record.name} is not created, so it holds no ${JSON.stringify(unplaced.append.template)} node to append to`,
          "revise-append",
          { reason: "none", part: unplaced.part, slot: unplaced.append.slot },
        );
      for (const { raw, placement, page } of placed) {
        // The fold admits no reference in an appended child (`foldApplicationBatchV1`).
        const own = appends
          .filter((row) => row.part === raw.part)
          .map((row) => row.append as unknown as SourceTargetCatalogAppendV1);
        const filled =
          own.length === 0
            ? undefined
            : catalogPartAppendsV1(
                { library: raw.template },
                blueprintRequestFillsV1(raw.fills),
                own,
              );
        if (filled !== undefined && "refused" in filled)
          return refuse(
            "KST_APPEND_TARGET_NOT_UNIQUE",
            `Part ${raw.part} of blueprint ${record.name} holds ${filled.refused === "none" ? "no" : filled.refused === "several" ? "several" : "a filled"} ${JSON.stringify(own[0]!.template)} node${filled.refused === "slot" ? ` slot ${own[0]!.slot}` : ""} to append to`,
            "revise-append",
            { reason: filled.refused, part: raw.part, slot: own[0]!.slot },
          );
        pageFiles.push(page);
        entries.push({
          template: { library: raw.template },
          fills: (filled?.fills ?? blueprintRequestFillsV1(raw.fills)) as Readonly<
            Record<string, ProgramTemplateFillValueV1>
          >,
          placement,
        });
        origin.push(index);
        parts.push({
          group,
          part: raw.part,
          origin: index,
          fed: raw.fed,
          direct: raw.direct,
          ...(raw.unlisted === true ? { unlisted: true as const } : {}),
          ...(filled === undefined ? {} : { appended: filled.appended }),
        });
      }
    }
    return { entries, origin, parts, groups, pageFiles };
  }

  /**
   * Under file pages (`routing.pages: "files"`), the route file a page fill's route placement
   * writes (`filePageTargetV1`), at its route path or the one derived from its collection, numbered
   * past `claimed`; `claimed` gains its file and `requested` its file and full path. Undefined outside a file-pages project, for a layout, for a
   * template that is no component and for a page with no route path. A file it replaces is not in
   * `targeted`, the modules other fills of the set place into, and is either a starter placeholder
   * unchanged by earlier entries of the batch (`staged`) or a module they left holding only
   * imports: `assembly.remove` then `assembly.create` in one write keeps the page files' names.
   */
  function filePageOf(
    basis: FillBasis,
    table: TemplateSlotTable | undefined,
    fills: Readonly<Record<string, { readonly kind: string; readonly value?: unknown }>>,
    placement: { readonly routePath?: string; readonly parent?: NfRouteRefV1 },
    claimed: Set<string>,
    requested: Map<string, string>,
    targeted: ReadonlySet<string> = new Set(),
    assemblyPart?: (file: string, component: string) => AssemblyPagePartV1 | undefined,
    sameEntry?: SameEntryPagesV1,
  ): FilePageTargetV1 | undefined {
    const routing = routingOf(basis);
    if (
      basis.project === undefined ||
      routing?.pages !== "files" ||
      table === undefined ||
      !filePageTemplateV1(table)
    )
      return undefined;
    const collection = fills.collection;
    const key =
      collection?.kind === "literal" && typeof collection.value === "string"
        ? collection.value
        : undefined;
    const routePath =
      placement.routePath ??
      (key === undefined
        ? undefined
        : `${collectionRoutePathV1(key)}${table.page?.kind === "record" ? `/:${recordPageParamV1(fills)}` : ""}`);
    if (routePath === undefined) return undefined;
    const target = filePageTargetV1({
      routing,
      files: basis.retained.normalized.files,
      claimed,
      requested,
      routePath,
      derived: placement.routePath === undefined,
      ...(placement.parent === undefined ? {} : { parent: placement.parent }),
      jsx: placementsOf(table, true).placements.includes("jsx"),
      ...(assemblyPart === undefined ? {} : { assemblyPart }),
      ...(sameEntry === undefined ? {} : { sameEntry }),
      // A starter placeholder whose source is still the starter's holds nothing authored, and a
      // module an earlier entry of the batch left holding only imports (a removal's page, which
      // the module rule would delete at the batch's end) holds nothing at all.
      replaceable: (file) => {
        if (targeted.has(file)) return false;
        if (basis.staged?.has(file) === true) return emptiedModules(basis).has(file);
        const text = starterPlaceholders()?.get(file);
        return (
          text !== undefined &&
          basis.retained.modules.some((module) => module.path === file && module.source === text)
        );
      },
    });
    if (target.kind === "file") {
      claimed.add(target.file);
      requested.set(target.file, target.fullPath);
    }
    return target;
  }

  /**
   * The current authored head's NF modules a set's result import types read (`resultTypes`),
   * loaded when a request holds an `import(` type: import types bind once to the current authored
   * project head, independently of the form's own program modules or an unsaved draft. Inline
   * forms need no history read.
   */
  async function resultModulesOf(requested: unknown): Promise<ResultModulesV1 | undefined> {
    if (!/\bimport\s*\(/u.test(JSON.stringify(requested))) return undefined;
    const selector =
      "currentSnapshot" in ports
        ? ports.currentSnapshot()?.accepted
        : programPorts().acceptedSelector();
    if (selector == null) return undefined;
    const loaded = await ports.history.loadAcceptedRevision(selector);
    return loaded.kind !== "loaded" ? undefined : acceptedModuleNfV1(loaded.material.normalized);
  }

  /**
   * Every fill against `basis` and their placements in one executor batch, planned (`planSet`) and
   * checked: each fill's checker queries, asked at the stage it is formed against, are answered
   * and the set planned again with the verdicts. Readable names allocate in request order. A
   * blueprint entry joins the batch as its part fills; outcomes, holds and refusals name request
   * entries.
   */
  async function placeOn(
    basis: FillBasis,
    requested: readonly ProgramTemplateSetEntryV1[],
  ): Promise<
    | {
        readonly kind: "placed";
        readonly executed: ProgramNfExecutedV1;
        /** Per part fill. */
        readonly filled: readonly FilledTemplate[];
        /** Per request entry; a blueprint entry's names its assembly and every part. */
        readonly outcomes: readonly ProgramTemplateFillEntryOutcomeV1[];
        readonly unqualified: boolean;
        readonly projectTemplates: readonly string[];
      }
    | ProgramTemplateFillSetUnpreparedV1
  > {
    const { retained } = basis;
    const resultModules = await resultModulesOf(requested);
    const asking = askingVerdicts();
    let planned = planSet(basis, requested, { verdicts: asking.at, resultModules });
    if (planned.kind === "planned" && asking.asked.length > 0) {
      const answered = await answeredVerdicts(asking.asked);
      if (answered !== undefined)
        planned = planSet(basis, requested, { verdicts: answered, resultModules });
    }
    if (planned.kind !== "planned") return planned;
    const {
      operations: created,
      batch,
      filled,
      keys,
      entries,
      paths,
      origin,
      parts,
      groups,
      assemblyIds,
      stubs,
      collections,
      reused,
      projectTemplates,
    } = planned;
    const { starts } = batch;
    // A set whose every fill reuses an existing collection writes nothing.
    if (reused.every(Boolean)) {
      const name = collections[0]!;
      return ofFill(
        refusedWith(
          retained.selector,
          userDiagnostic(
            "KST_COLLECTION_DECLARATIONS_INVALID",
            `Collection ${name} already exists, and this fill's fields fit it, so there is nothing to create; ` +
              "fill pages over it, or give the collection name a free name",
            "fix-collection-decl",
            { reason: "duplicate-collection", collection: name },
          ),
        ),
        origin[0]!,
      );
    }
    const pageLinks = basis.project === undefined ? undefined : await linkPages(basis, created);
    if (pageLinks !== undefined && "kind" in pageLinks) return pageLinks;
    const operations = pageLinks?.operations ?? created;
    const executed =
      basis.project !== undefined
        ? executeProjectNfOperationsOnV1(
            retained,
            operations,
            projectOperandRecords(),
            entryModule,
            reprint,
            routingOf(basis),
          )
        : basis.unsaved !== null || basis.expectedHead === null
          ? executeProgramNfOperationsOnV1(
              basis.programId!,
              retained,
              operations,
              await programOperandRecords(basis.programId!, operations),
              undefined,
              reprint,
            )
          : await executeProgramNfOperationsV1(
              programPorts(),
              {
                programId: basis.programId!,
                expectedHead: basis.expectedHead,
                operations,
              },
              { selector: retained.selector },
            );
    if (executed.kind === "refused") return planned.executionStop(executed);
    if (executed.outcome.changed.length === 0)
      throw new TypeError("a placed template fill changed no module");
    // A navigation that already listed a page's href reports it `listed`. Under file pages a page
    // is the file its fill creates: `added` when a navigation links it, else `absent` for a static
    // page other than `/`.
    const routing = routingOf(basis);
    const pageRows =
      routing?.pages === "files"
        ? nfFileRoutePageRowsV1(executed.outcome.files, routing).filter(
            (row) => row.role === "page",
          )
        : [];
    const linkOf = (at: number) =>
      pageLinks?.listed.has(at) === true
        ? ("listed" as const)
        : pageLinks?.linked.has(at) === true
          ? ("added" as const)
          : undefined;
    const links = entries.map((_entry, index) => {
      const own = batch.operationsOf(index);
      const page = own.findIndex(
        (operation) =>
          operation.kind === "module.create" && pageRows.some((row) => row.file === operation.path),
      );
      if (page >= 0) {
        const fullPath = pageRows.find(
          (row) => row.file === (own[page] as { readonly path: string }).path,
        )!.fullPath;
        return (
          linkOf(starts.get(index)! + page) ??
          (routeMatchPathV1(fullPath) === "/" || /\/[:*]/u.test(fullPath)
            ? undefined
            : ("absent" as const))
        );
      }
      const at = own.findIndex((operation) => operation.kind === "route.create");
      return at < 0
        ? undefined
        : (linkOf(starts.get(index)! + at) ??
            executed.outcome.operations[starts.get(index)! + at]?.link);
    });
    // An `existing-module` placement (a `declaration` one) declares the component unexported:
    // unless its module names it, nothing renders it.
    const unrendered = entries.map((entry, index) => {
      if (entry.placement.kind !== "declaration" || reused[index]) return false;
      const module = executed.outcome.files.find((file) => file.path === paths[index]);
      return module !== undefined && !moduleNamesDeclarationV1(module, filled[index]!.name);
    });
    const rows = entryOutcomes(
      filled,
      keys,
      links,
      entries.map((_entry, index) => (stubs[index] ? paths[index] : undefined)),
      reused.map((row, index) =>
        row ? existingCollectionRoot(retained.normalized.files, collections[index]!) : undefined,
      ),
      unrendered,
    );
    const outcomes = requested.map((_entry, index): ProgramTemplateFillEntryOutcomeV1 => {
      const members = origin.flatMap((from, at) => (from === index ? [at] : []));
      const group = groups.find((row) => row.origin === index);
      if (group === undefined) return rows[members[0]!]!;
      // A blueprint create reports its assembly and every part with its instance and names,
      // then each borrowed collection part with its collection. No part stands for the result.
      return Object.freeze({
        covered: members.every((at) => rows[at]!.covered),
        uncovered: Object.freeze(members.flatMap((at) => rows[at]!.uncovered)),
        assembly: Object.freeze({
          id: assemblyIds.get(group)!,
          path: group.path,
          blueprint: Object.freeze({ name: group.record.name, version: group.record.version }),
          params: group.params,
        }),
        parts: Object.freeze([
          ...members.map((at): SourceTargetBlueprintPartOutcomeV1 => {
            const row = rows[at]!;
            if (!("instanceKey" in row)) throw new TypeError("a blueprint part is never a stub");
            return Object.freeze({
              part: parts[at]!.part,
              instance: `i:${row.instanceKey}`,
              name: row.name,
              declared: row.declared,
              ...(row.link === undefined ? {} : { link: row.link }),
            });
          }),
          ...[...group.borrowed].map(([part, collection]) =>
            Object.freeze({ part, state: "borrowed" as const, collection }),
          ),
        ]),
      });
    });
    const unqualified = projectTemplates.some((key) => !qualifiedProjectTemplates.has(key));
    return { kind: "placed", executed, filled, outcomes, unqualified, projectTemplates };
  }

  /** How one plan of a set runs (`planSet`). */
  interface SetPlanOptions {
    /** The verdicts of the fills formed at each stage. */
    readonly verdicts: StageVerdicts;
    /** The current authored head's NF modules result import types read (`resultModulesOf`). */
    readonly resultModules: ResultModulesV1 | undefined;
    /**
     * A batch create's entry index: it joins derived instance and
     * assembly keys and the batch aliases, so no two entries of a batch share one.
     */
    readonly entry?: number;
    /** Collections earlier batch entries reuse: a page over one refuses a taken route path instead of numbering it. */
    readonly reusedCollections?: ReadonlySet<string>;
  }

  /**
   * Every fill of `requested` against `basis`, specialized, named, filled with `options.verdicts`
   * and marked, and their placements as operations from the basis, without page links. Synchronous:
   * a batch plans each create on the candidate the entries before it leave.
   */
  function planSet(
    basis: FillBasis,
    requested: readonly ProgramTemplateSetEntryV1[],
    options: SetPlanOptions,
  ):
    | {
        readonly kind: "planned";
        /** The fills' operations, then each assembly module with its record. */
        readonly operations: readonly NfOperationV1[];
        /** The fills' operations in batch order, where each fill's start, and each fill's own. */
        readonly batch: {
          readonly order: readonly number[];
          readonly starts: ReadonlyMap<number, number>;
          readonly operationsOf: (index: number) => readonly NfOperationV1[];
        };
        readonly filled: readonly FilledTemplate[];
        readonly keys: readonly string[];
        readonly entries: readonly ProgramTemplateFillV1[];
        /** The module each fill's root is declared in: its instance module under a `jsx` placement, else its placement's. */
        readonly paths: readonly string[];
        readonly origin: readonly number[];
        readonly parts: readonly (SetPart | undefined)[];
        readonly groups: readonly BlueprintGroup[];
        readonly assemblyIds: ReadonlyMap<BlueprintGroup, string>;
        /** Each collection preset fill's collection name. */
        readonly collections: readonly (string | undefined)[];
        /** Whether each fill reuses an existing collection its fields fit, and so writes nothing. */
        readonly reused: readonly boolean[];
        /** Whether each fill is a stub, which writes no instance record. */
        readonly stubs: readonly boolean[];
        readonly projectTemplates: readonly string[];
        readonly covered: boolean;
        /** An executor refusal of `operations` as the set's outcome naming the fill it falls in. */
        readonly executionStop: (
          executed: Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>,
        ) => ProgramTemplateFillSetUnpreparedV1;
      }
    | ProgramTemplateFillSetUnpreparedV1 {
    const { retained, current } = basis;
    const { resultModules } = options;
    const expanded = expandEntries(basis, requested);
    if (!("entries" in expanded)) return expanded;
    const { entries, origin, parts, groups, pageFiles } = expanded;
    const placements = entries.map((entry) => entry.placement);
    /** The basis each part fill was prepared against (`prepareInputs`). */
    const filledAt: FillBasis[] = [];
    /**
     * A hold or refusal of part fill `index`, naming its request entry; a blueprint part's refusal names the parameters
     * that feed its slot, and one of an optional component parameter no component can be says to leave it out.
     */
    const atFill = (
      result: Exclude<ProgramTemplateFillPreparationV1, { readonly kind: "prepared" }>,
      index: number,
    ) => {
      const part = parts[index];
      // The schema the part filled against: a second stage's holds the first stage's collections.
      const schema = (filledAt[index] ?? basis).current.schema;
      return ofFill(
        result.kind !== "refused" || part?.fed === undefined
          ? result
          : {
              ...result,
              diagnostics: result.diagnostics.map((row) =>
                blueprintOptionalComponentDiagnosticV1(
                  part.group.record,
                  blueprintParamDiagnosticV1(
                    blueprintFieldCandidatesDiagnosticV1(
                      part.group.record,
                      part.group.params,
                      part.fed!,
                      row,
                      (collection) => schemaFieldKinds(schema, collection),
                    ),
                    { fed: part.fed!, direct: part.direct },
                  ),
                  noComponentCandidate(basis),
                  // The create's parameters as the request gave them.
                  (requested[part.group.origin] as ProgramBlueprintFillV1).params,
                ),
              ),
            },
        origin[index]!,
      );
    };
    /** Runs fill `index`'s step; a request defect of a set names the fill (a single fill's is unchanged). */
    const forFill = <T>(index: number, step: () => T): T => {
      try {
        return step();
      } catch (error) {
        if (!(error instanceof TemplateFillRequestError) || requested.length === 1) throw error;
        throw new TemplateFillRequestError(`template fill ${origin[index]!}: ${error.message}`, {
          cause: error,
        });
      }
    };
    /** A placement into what another fill creates: KST_BLUEPRINT_PLACEMENT_INVALID inside one blueprint create, else KST_TEMPLATE_FILL_SET_CONFLICT. */
    const conflictRefusal = (
      conflict: NonNullable<ReturnType<typeof crossFillConflict>>,
    ): ProgramTemplateFillSetUnpreparedV1 => {
      const part = parts[conflict.fill];
      const fill = origin[conflict.fill]!;
      const creator = origin[conflict.creator]!;
      if (part !== undefined && fill === creator) {
        return ofFill(
          refusedWith(
            retained.selector,
            userDiagnostic(
              "KST_BLUEPRINT_PLACEMENT_INVALID",
              `Blueprint ${part.group.record.name} part ${part.part} is placed into ` +
                `${conflict.what}, which part ${parts[conflict.creator]!.part} of the same blueprint creates; place it outside the assembly's parts`,
              "fix-assembly-placement",
              { blueprint: part.group.record.name, part: part.part, reason: "in-assembly" },
            ),
          ),
          fill,
        );
      }
      return ofFill(
        refusedWith(
          retained.selector,
          userDiagnostic(
            "KST_TEMPLATE_FILL_SET_CONFLICT",
            `Template fill ${fill} is placed into ${conflict.what}, which fill ${creator} ` +
              "of the same set creates; save the creating fill first, then fill against the new head",
            "separate-template-fills",
            { fill, creator, path: conflict.path },
            // Only a host caller (the classifier) submits a set of fills.
            "system",
          ),
        ),
        fill,
      );
    };
    // Module targets are known before filling: a doomed set refuses before any type check.
    const targets = crossFillConflict(placements, undefined);
    if (targets !== undefined) return conflictRefusal(targets);
    // Two stages when a set mixes collection fills with other fills: the
    // collection fills (stage 1) are filled and placed on an in-memory copy of the basis, and every
    // other fill (stage 2) is specialized, type-checked and route-linked against the schema those
    // candidate files declare. All operations still run as one batch from the basis. Any other set
    // is one stage against the basis's occurrence.
    const collectionFill = entries.map((entry) => {
      const table = tableOf(entry.template, retained);
      return "slots" in table && templateCollectionPresetV1(table) !== undefined;
    });
    const staged = collectionFill.includes(true) && collectionFill.includes(false);
    const firstStage = [...entries.keys()].filter((index) => !staged || collectionFill[index]);
    const secondStage = staged ? [...entries.keys()].filter((index) => !collectionFill[index]) : [];
    const inputs: FillInput[] = [];
    const naming: { readonly named: boolean; readonly base: string }[] = [];
    /** The inputs and naming of fills `indices` against `at`, or the first hold or refusal. */
    const prepareInputs = (
      indices: readonly number[],
      at: FillBasis,
    ): ProgramTemplateFillSetUnpreparedV1 | undefined => {
      for (const index of indices) {
        filledAt[index] = at;
        const input = forFill(index, () => fillInput(entries[index]!, at));
        if ("kind" in input) return atFill(input, index);
        inputs[index] = input;
      }
      for (const index of indices) {
        const { table, caller } = inputs[index]!;
        const preset = templateCollectionPresetV1(table);
        const placement = entries[index]!.placement;
        const exported =
          placement.kind === "route"
            ? "named"
            : placement.kind === "jsx"
              ? "none"
              : (placement.export ?? (placement.kind === "module" ? "default" : "none"));
        const collection = caller["collection"];
        const key =
          collection?.kind === "literal" && typeof collection.value === "string"
            ? collection.value
            : "";
        const ownName = declarationLocalNames(table.nf)[0]!;
        naming[index] = {
          named:
            exported === "named" || (exported === "default" && table.nf.kind !== "ComponentDecl"),
          // A preset's declaration is named from its allocated collection name instead.
          base:
            preset !== undefined && "name" in preset
              ? preset.name
              : derivedTemplateDeclarationNameV1(key, ownName, table.nf.kind === "ComponentDecl"),
        };
      }
      for (const index of indices) {
        const name = entries[index]!.name;
        if (
          name !== undefined &&
          (!/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(name) ||
            (inputs[index]!.table.nf.kind === "ComponentDecl" && !/^[A-Z]/u.test(name)))
        ) {
          return atFill(
            refusedWith(
              retained.selector,
              userDiagnostic(
                "KST_TEMPLATE_FILL_TYPE_MISMATCH",
                "The explicit template name must be a free identifier; a component name must start with an uppercase letter",
                "fix-template-fill",
                { slot: "name", checker: "grammar" },
              ),
            ),
            index,
          );
        }
      }
      return undefined;
    };
    const unprepared = prepareInputs(firstStage, basis);
    if (unprepared !== undefined) return unprepared;
    const usedKeys = new Set(
      retained.normalized.files
        .filter(
          (file) =>
            retained.sourceOwner === "project" ||
            retained.modules.some((module) => module.path === file.path),
        )
        .flatMap((file) =>
          moduleStatements(file.nf).flatMap((node) => {
            const marker = instanceMetadataV1(node);
            return marker !== undefined && Instance.is(marker)
              ? [Instance.id(marker).slice(2)]
              : [];
          }),
        ),
    );
    const usedAssemblies = new Set(
      retained.normalized.files
        .filter(
          (file) =>
            retained.sourceOwner === "project" ||
            retained.modules.some((module) => module.path === file.path),
        )
        .flatMap((file) => assemblyRecordOfModuleV1(file.nf)?.id ?? []),
    );
    const keys = entries.map((entry, index) => {
      let key = entry.instanceKey ?? derivedKey(basis, entry, index, 0, options.entry);
      // The recorded id and the `instanceKey()` literals share the actual lower-case instance key.
      if (/^[A-Za-z0-9]{1,32}$/u.test(key) && /[A-Z]/u.test(key))
        key = derivedKey(basis, entry, index, 0, options.entry);
      let collision = 0;
      while (usedKeys.has(key)) key = derivedKey(basis, entry, index, ++collision, options.entry);
      usedKeys.add(key);
      return key;
    });
    const moduleNames = new Map<string, Set<string>>();
    for (const file of retained.normalized.files)
      moduleNames.set(
        file.path,
        // Every import statement's locals: an unread binding is `type` and the value manifest
        // (`imports`) lists none of those (BUGS #1482), but an import there still refuses the name.
        new Set([
          ...moduleStatements(file.nf).flatMap(declarationLocalNames),
          ...importLocalsOfRoot(file.nf),
        ]),
      );
    // A named fill avoids every value name a module already exports, so its name stays unambiguous to the author.
    const namedExports = new Set(
      retained.normalized.files.flatMap((file) => exportedValueNamesV1(file.nf)),
    );
    // A routed page's import into the router module refuses a name bound there, so its name avoids them.
    const routerNames =
      basis.project === undefined
        ? new Set<string>()
        : nfRouterModuleBoundNamesV1(retained.normalized.files);
    const collectionNames = new Set(
      Object.keys(current.schema.collections).map((name) => name.toLowerCase()),
    );
    const allocatedCollections: (string | undefined)[] = [];
    /** Fixed-field preset fills whose collection exists: reused when their fields fit it, else KST_BLUEPRINT_COLLECTION_MISMATCH. */
    const existingCollections = new Set<number>();
    // Collection fills are all in the first stage.
    for (const index of firstStage) {
      const entry = entries[index]!;
      const preset = templateCollectionPresetV1(inputs[index]!.table);
      if (preset === undefined) continue;
      // A name fill is explicit too: it is the name the user chose.
      const nameFill = "nameSlot" in preset ? inputs[index]!.caller[preset.nameSlot] : undefined;
      const filled =
        nameFill?.kind === "literal" && typeof nameFill.value === "string"
          ? nameFill.value
          : undefined;
      // An instance name beside it names only the declaration.
      const explicit = filled ?? entry.name;
      // A required name slot without a fill was held before naming.
      if (
        (nameFill !== undefined && filled === undefined) ||
        (explicit !== undefined && !COLLECTION_KEY_V1.test(explicit))
      ) {
        return atFill(
          refusedWith(
            retained.selector,
            userDiagnostic(
              "KST_TEMPLATE_FILL_TYPE_MISMATCH",
              "A new collection's name must be a camelCase string, such as myNotes",
              "fix-template-fill",
              { slot: "name", checker: "grammar" },
            ),
          ),
          index,
        );
      }
      const name = explicit ?? ("name" in preset ? preset.name : preset.default);
      if (name === undefined)
        throw new TypeError("a collection preset's unfilled name slot was not held");
      if (collectionNames.has(name.toLowerCase())) {
        const existing = Object.hasOwn(current.schema.collections, name);
        // A preset with fixed fields (no `collection-fields` slot) follows the blueprint borrow rule:
        // it reuses the existing collection its fields fit. One taking its fields creates them.
        if (
          existing &&
          !inputs[index]!.table.slots.some((slot) => slot.from === "collection-fields")
        ) {
          existingCollections.add(index);
          allocatedCollections[index] = name;
          continue;
        }
        // Another fill of this set creating the same name is a duplicate, not a case clash.
        const inSet = !existing && allocatedCollections.includes(name);
        const exact = existing || inSet;
        return atFill(
          refusedWith(
            retained.selector,
            userDiagnostic(
              exact ? "KST_COLLECTION_DECLARATIONS_INVALID" : "KST_DATABASE_IDENTIFIER_INVALID",
              inSet
                ? `Another fill of this set creates collection ${name}; give one of them a free name`
                : `Collection ${name} already exists`,
              exact ? "fix-collection-decl" : "fix-entity-decl",
              exact
                ? { reason: "duplicate-collection", collection: name }
                : {
                    reason: "physical-identifier",
                    finalKind: "table",
                    finalName: name.toLowerCase(),
                    namespace: "public",
                    owners: [{ owner: "collection", entity: name }],
                  },
            ),
          ),
          index,
        );
      }
      collectionNames.add(name.toLowerCase());
      allocatedCollections[index] = name;
    }
    // Each verdict rerun uses the same allocation inputs as its initial fill.
    const reservedByEntry: Set<string>[] = [];
    // A module `"use server"` directive makes every occurrence of a fill placed there a server site.
    const serverModules = entries.map((entry) => {
      const file = retained.normalized.files.find((row) => row.path === entry.placement.path);
      return file !== undefined && moduleStatements(file.nf).some(isServerModuleExport);
    });
    const run = (
      index: number,
      installedChecker: (query: TemplateCheckerQuery) => TemplateCheckerVerdict | undefined,
    ): TemplateFillResult =>
      forFill(index, () =>
        fillTemplate(inputs[index]!.table, inputs[index]!.caller, {
          instanceKey: keys[index]!,
          ...routerOwner(basis),
          modules: retained.normalized.files,
          destination: entries[index]!.placement.path,
          icons: LIBRARY_TEMPLATE_ICONS_V1,
          shownTextProps: LIBRARY_SHOWN_TEXT_PROPS_V1,
          specialization: inputs[index]!.specialization,
          installedChecker,
          reservedNames: reservedByEntry[index]!,
          site: templatePlacementSiteV1(retained.normalized.files, entries[index]!.placement),
          ...(resultModules === undefined ? {} : { resultTypes: { moduleAt: resultModules } }),
          ...(serverModules[index] === true ? { serverModule: true } : {}),
          ...(allocatedCollections[index] === undefined
            ? {}
            : { collectionName: allocatedCollections[index] }),
          ...(allocatedCollections[index] !== undefined && entries[index]!.name === undefined
            ? { derivedName: readable(allocatedCollections[index]!) }
            : entries[index]!.name === undefined
              ? { derivedName: naming[index]!.base }
              : { name: entries[index]!.name! }),
          ...(inputs[index]!.target === undefined ? {} : { profile: inputs[index]!.target }),
        }),
      );
    /** The first fill of `indices` that did not fill, as the set's outcome. */
    const stopped = (
      indices: readonly number[],
    ): ProgramTemplateFillSetUnpreparedV1 | undefined => {
      const index = indices.find((at) => results[at]!.kind !== "filled");
      const row = index === undefined ? undefined : results[index];
      if (index === undefined || row === undefined || row.kind === "filled") return undefined;
      if (row.kind === "held") return atFill(held(retained.selector, row.missing), index);
      return atFill(
        refusedWith(retained.selector, fillRefusalOf(inputs[index]!.table, row)),
        index,
      );
    };
    const results: TemplateFillResult[] = [];
    /** Fills `indices` in order, with the verdicts given for stage `at`. */
    const fillStage = (
      indices: readonly number[],
      at: Occurrence,
    ): ProgramTemplateFillSetUnpreparedV1 | undefined => {
      const installedChecker = options.verdicts(at) ?? (() => undefined);
      for (const index of indices) {
        const path = entries[index]!.placement.path;
        const local = moduleNames.get(path) ?? new Set<string>();
        moduleNames.set(path, local);
        reservedByEntry[index] = new Set([
          ...local,
          ...(naming[index]!.named ? namedExports : []),
          // A page file declares its `route` beside the page; a routed page is imported into the router module.
          ...(pageFiles[index] !== undefined
            ? ["route"]
            : entries[index]!.placement.kind === "route"
              ? routerNames
              : []),
        ]);
        const result = run(index, installedChecker);
        if (result.kind === "filled") {
          local.add(result.name);
          for (const child of result.declarations) local.add(child.name);
          for (const row of result.imports) local.add(row.local);
          if (naming[index]!.named) namedExports.add(result.name);
        }
        results[index] = result;
      }
      return stopped(indices);
    };
    const itemOf = (table: TemplateSlotTable): string => {
      const library = libraryIdentity()(table);
      return library === undefined
        ? `project:${table.template.module}#${table.template.export}`
        : `library:${library}`;
    };
    /**
     * Each blueprint create's assembly id: `a:` plus a key derived as instance keys are, numbered
     * past the assembly ids the source owner already holds.
     */
    const assemblyIds = new Map<BlueprintGroup, string>();
    for (const group of groups) {
      let collision = 0;
      let id = `a:${derivedAssemblyKey(basis, group, 0, options.entry)}`;
      while (usedAssemblies.has(id))
        id = `a:${derivedAssemblyKey(basis, group, ++collision, options.entry)}`;
      usedAssemblies.add(id);
      assemblyIds.set(group, id);
    }
    /**
     * A blueprint create's assembly record: the one membership map, with
     * each created part's instance and stored placement. No part holds shared parameters.
     */
    const assemblyRecord = (group: BlueprintGroup) => {
      const members = new Map(
        parts.flatMap((other, at) => (other?.group === group ? [[other.part, at] as const] : [])),
      );
      return catalogAssemblyRecordV1({
        id: assemblyIds.get(group)!,
        blueprint: { name: group.record.name, version: group.record.version },
        params: group.params,
        borrowed: Object.fromEntries(group.borrowed),
        parts: Object.fromEntries(
          Object.keys(group.record.parts).map((part) => {
            // A borrowed collection is not the assembly's: it has no instance and no placement.
            if (group.borrowed.has(part)) return [part, { state: "borrowed" as const }];
            const at = members.get(part);
            return [
              part,
              catalogAssemblyPartRowV1(
                at === undefined
                  ? {}
                  : { instance: `i:${keys[at]!}`, placement: entries[at]!.placement },
              ),
            ];
          }),
        ),
      });
    };
    /** A stub fill writes no instance record: its root takes no marker. */
    const stubAt = (index: number): boolean =>
      libraryIdentity()(inputs[index]!.table) !== undefined &&
      isLibraryStubModuleV1(inputs[index]!.table.template.module);
    // An instance module is numbered past every module, every placement of the set and its assembly modules.
    const takenPaths = new Set([
      ...retained.normalized.files.map((file) => file.path),
      ...retained.modules.map((module) => module.path),
      ...placements.map((placement) => placement.path),
      ...groups.map((group) => group.path),
    ]);
    const instanceModules = new Map<number, string | undefined>();
    /** The new module fill `index`'s declarations go to under a `jsx` placement; undefined keeps them in the placement's module. */
    const instanceModuleOf = (index: number): string | undefined => {
      if (!instanceModules.has(index))
        instanceModules.set(
          index,
          reused[index]
            ? undefined
            : filledTemplateInstanceModuleV1(
                results[index] as FilledTemplate,
                entries[index]!.placement,
                retained.normalized.files,
                takenPaths,
                // A program keeps its modules beside its mount module.
                basis.project === undefined ? undefined : COMPONENT_MODULE_DIRECTORY_V1,
              ),
        );
      return instanceModules.get(index);
    };
    /** The module fill `index`'s root is declared in. */
    const declaredPath = (index: number): string =>
      instanceModuleOf(index) ?? entries[index]!.placement.path;
    const marked: FilledTemplate[] = [];
    /** Fill `index` marked as its catalog instance; a blueprint part carries its backlink. A stub stays unmarked. */
    const markOf = (index: number): FilledTemplate =>
      (marked[index] ??=
        stubAt(index) || reused[index]
          ? (results[index] as FilledTemplate)
          : (() => {
              const part = parts[index];
              return markCatalogInstanceFillV1(results[index] as FilledTemplate, {
                id: `i:${keys[index]!}`,
                table: inputs[index]!.table,
                path: declaredPath(index),
                files: retained.normalized.files,
                itemOf,
                ...(part === undefined
                  ? {}
                  : { assembly: { id: assemblyIds.get(part.group)!, part: part.part } }),
                ...(part?.appended === undefined ? {} : { appended: part.appended }),
              });
            })());
    const batches: (readonly NfOperationV1[])[] = [];
    /** Fill `index`'s placement operations. */
    const batchOf = (index: number): readonly NfOperationV1[] =>
      (batches[index] ??= reused[index]
        ? []
        : forFill(index, () => {
            const placement = entries[index]!.placement;
            const instanceModule = instanceModuleOf(index);
            const page = pageFiles[index];
            const placeOptions = {
              aliasPrefix:
                options.entry === undefined ? `Fill${index}` : `Entry${options.entry}Fill${index}`,
              ...(instanceModule === undefined ? {} : { instanceModule }),
            };
            // Under file pages a layout wraps the Router's render-prop body; without that one body
            // it stays a `route.layout`, which refuses naming the edit to make.
            const renderProp =
              page === undefined &&
              placement.kind === "route" &&
              inputs[index]!.table.page?.kind === "layout" &&
              routingOf(basis)?.pages === "files"
                ? filePagesRenderPropV1(retained.normalized.files)
                : undefined;
            if (renderProp !== undefined)
              return [
                ...placeFilledTemplate(
                  markOf(index),
                  { kind: "module", path: placement.path, export: "named" },
                  placeOptions,
                ),
                ...filePagesLayoutOperations(renderProp, placement.path, markOf(index).name),
              ];
            // A component that is no page, placed as a route by itself, renders inside a page shell
            // with its `<main>` (`pageShellV1`); a blueprint part is a page or takes no route.
            const shell = (target: FilledTemplatePlacement): FilledTemplatePlacement => {
              const fill = markOf(index);
              const [root] = (fill.operand as Exclude<NfOperandV1, string>).nodes;
              if (
                parts[index] !== undefined ||
                inputs[index]!.table.page !== undefined ||
                root?.kind !== "ComponentDecl" ||
                (target.kind !== "route" && target.kind !== "module") ||
                (target.kind === "route" && target.layout === true)
              )
                return target;
              const file = retained.normalized.files.find((row) => row.path === target.path);
              const bound = new Set([
                fill.name,
                ...fill.declarations.map((row) => row.name),
                ...(page?.replaces === true || file === undefined
                  ? []
                  : moduleStatements(file.nf).flatMap((node) => declarationLocalNames(node))),
              ]);
              let name = `${fill.name}Page`;
              for (let at = 2; bound.has(name); at += 1) name = `${fill.name}Page${at}`;
              return { ...target, shell: name };
            };
            // A page in place of a starter placeholder: the placeholder's declarations go, and the
            // page is written into its emptied module.
            if (page?.replaces === true)
              return [
                ...moduleStatements(
                  retained.normalized.files.find((file) => file.path === page.file)!.nf,
                )
                  .flatMap((statement, at): NfOperationV1[] =>
                    declarationLocalNames(statement).length === 0
                      ? []
                      : [
                          {
                            kind: "declaration.remove",
                            target: {
                              kind: "node",
                              path: page.file,
                              id: statement.id,
                              occurrence: [at],
                            },
                          },
                        ],
                  )
                  .reverse(),
                ...placeFilledTemplate(
                  markOf(index),
                  shell(
                    filePagePlacement(
                      inputs[index]!.table,
                      inputs[index]!.caller,
                      page,
                      parts[index]?.unlisted === true,
                    ),
                  ),
                  placeOptions,
                ).filter(
                  (operation) => operation.kind !== "module.create" || operation.path !== page.file,
                ),
              ];
            return placeFilledTemplate(
              markOf(index),
              page !== undefined
                ? shell(
                    filePagePlacement(
                      inputs[index]!.table,
                      inputs[index]!.caller,
                      page,
                      parts[index]?.unlisted === true,
                    ),
                  )
                : placement.kind === "route"
                  ? shell(
                      pagePlacement(
                        inputs[index]!.table,
                        inputs[index]!.caller,
                        placement,
                        inputs[index]!.table.page?.kind === "collection" &&
                          libraryIdentity()(inputs[index]!.table) === "CollectionPage",
                        reusedNames,
                        parts[index]?.unlisted === true,
                      ),
                    )
                  : placement,
              placeOptions,
            );
          }));
    const layout = (index: number): boolean => inputs[index]!.table.page?.kind === "layout";
    /**
     * The operations of fills `indices` as one batch and where each fill's operations start in it.
     * A staged set's collection fills come first, so the saved batch is stage 1 then stage 2.
     * Layouts wrap the routes before any page is created, so the set's pages nest and link under them.
     */
    const rank = (index: number): number =>
      (staged && !collectionFill[index] ? 2 : 0) + (layout(index) ? 0 : 1);
    const batchFor = (indices: readonly number[]) => {
      const order = [...indices].sort((left, right) => rank(left) - rank(right));
      const starts = new Map<number, number>();
      order.reduce((start, index) => {
        starts.set(index, start);
        return start + batchOf(index).length;
      }, 0);
      return { order, starts, operations: order.flatMap((index) => batchOf(index)) };
    };
    /** An executor refusal of `batch` as the set's outcome naming the fill it falls in. */
    const executionStop = (
      executed: Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>,
      { order, starts }: ReturnType<typeof batchFor>,
    ): ProgramTemplateFillSetUnpreparedV1 => {
      // The fill whose operations hold the refused one, and that operation's index within them.
      const fill =
        executed.index === undefined
          ? -1
          : (order.find((index) => executed.index! < starts.get(index)! + batchOf(index).length) ??
            -1);
      const start = fill < 0 ? 0 : starts.get(fill)!;
      if (fill < 0) return executed;
      // Operation indexes, also in repair params, are rebased onto the fill's own batch.
      const diagnostics = Object.freeze(
        executed.diagnostics.map((row) =>
          typeof row.repair.params?.index !== "number"
            ? row
            : Object.freeze({
                ...row,
                repair: Object.freeze({
                  ...row.repair,
                  params: Object.freeze({
                    ...row.repair.params,
                    index: row.repair.params.index - start,
                  }),
                }),
              }),
        ),
      );
      return atFill({ ...executed, diagnostics, index: executed.index! - start }, fill);
    };

    let stop = fillStage(firstStage, current);
    /** Each fill that reuses an existing collection: it writes nothing, and its pages read that collection. */
    const reused = entries.map(() => false);
    for (const index of stop === undefined ? existingCollections : []) {
      const name = allocatedCollections[index]!;
      const refused = templateCollectionReuseRefusalV1(
        inputs[index]!.table.template.export,
        name,
        blueprintBorrowedCollectionV1(basis.schema.normalized.files, name) ?? {},
        filledCollectionFieldsV1((results[index] as FilledTemplate).declaration),
      );
      if (refused !== undefined) return atFill(refusedWith(retained.selector, refused), index);
      reused[index] = true;
    }
    /** The collections this set's and earlier entries' fills reuse, whose pages refuse a taken route path. */
    const reusedNames = new Set([
      ...(options.reusedCollections ?? []),
      ...entries.flatMap((_entry, index) => (reused[index] ? [allocatedCollections[index]!] : [])),
    ]);
    // Under file pages, a page over a reused collection whose derived route path was taken refuses,
    // naming the free path, instead of taking the numbered one.
    for (const [index, page] of stop === undefined ? pageFiles.entries() : []) {
      const collection = entries[index]!.fills.collection;
      if (
        page?.numbered === undefined ||
        collection?.kind !== "literal" ||
        typeof collection.value !== "string" ||
        !reusedNames.has(collection.value)
      )
        continue;
      const part = parts[index];
      return atFill(
        refusedWith(
          retained.selector,
          userDiagnostic(
            "KST_SOURCE_REQUEST_INVALID",
            `route ${page.numbered.fullPath} is taken by ${page.numbered.file}; choose a free path, such as ${page.routePath}`,
            "fix-source-request",
            {
              component: "application_write",
              reason: "invalid-path",
              field:
                part === undefined
                  ? "operations[0].placement.routePath"
                  : `operations[0].placements.${part.part}.routePath`,
              expected: page.routePath,
              file: page.numbered.file,
            },
          ),
        ),
        index,
      );
    }
    if (stop === undefined && secondStage.length > 0) {
      // Stage 1: the collection fills placed on an in-memory copy of the basis; their
      // candidate files declare the schema stage 2 is formed against. Collection fills are
      // project-only, so a staged set has a project basis.
      const startNs = installedMeasurementStartNs();
      const collections = batchFor(firstStage);
      // Collection fills that all reuse existing collections leave the basis's schema as it is.
      const placed =
        collections.operations.length === 0
          ? undefined
          : executeProjectNfOperationsOnV1(
              retained,
              collections.operations,
              projectOperandRecords(),
              entryModule,
              reprint,
              routingOf(basis),
            );
      if (placed?.kind === "refused") return executionStop(placed, collections);
      const derived =
        placed === undefined
          ? basis
          : withCandidateSchema(
              basis,
              placed.outcome.files,
              new Set(firstStage.map((index) => entries[index]!.placement.path)),
            );
      if (startNs !== undefined)
        publishInstalledMeasurement(() => ({
          kind: "template-candidate-schema",
          fills: firstStage.length,
          elapsedMs: Number(process.hrtime.bigint() - startNs) / 1e6,
        }));
      const unprepared = prepareInputs(secondStage, derived);
      if (unprepared !== undefined) return unprepared;
      stop = fillStage(secondStage, derived.current);
    }
    if (stop !== undefined) return stop;
    const filled = entries.map((_entry, index) => markOf(index));

    const conflict = crossFillConflict(
      placements,
      filled.map((row, index) =>
        reused[index] ? [] : [row.name, ...row.declarations.map((child) => child.name)],
      ),
    );
    if (conflict !== undefined) return conflictRefusal(conflict);
    const batch = batchFor([...entries.keys()]);
    // Each assembly module with its record, after every part: one candidate holds them all.
    const operations: readonly NfOperationV1[] = [
      ...batch.operations,
      ...groups.flatMap((group): NfOperationV1[] => [
        // An emptied module (`emptiedModules`) exists already.
        ...(retained.normalized.files.some((file) => file.path === group.path)
          ? []
          : [{ kind: "module.create" as const, path: group.path }]),
        {
          kind: "module.assembly.set",
          module: { kind: "module", path: group.path },
          record: assemblyRecord(group),
        },
      ]),
    ];
    return {
      kind: "planned",
      operations,
      batch: { order: batch.order, starts: batch.starts, operationsOf: batchOf },
      filled,
      keys,
      entries,
      paths: entries.map((_entry, index) => declaredPath(index)),
      origin,
      parts,
      groups,
      assemblyIds,
      collections: allocatedCollections,
      reused,
      stubs: entries.map((_entry, index) => stubAt(index)),
      covered: filled.every((row) => row.covered),
      projectTemplates: [...new Set(inputs.flatMap((input) => input.projectTemplates))],
      executionStop: (executed) => executionStop(executed, batch),
    };
  }

  function saved(prepared: ProgramPreparedSubmissionV1, result: ProgramSubmissionResult): void {
    // Fully qualified at submission: the bodies of this preparation's project templates qualified.
    if (result.kind !== "saved" || result.fastPath) return;
    for (const key of preparedTemplates.get(prepared) ?? []) qualifiedProjectTemplates.add(key);
  }

  async function fillSet(
    request: ProgramTemplateFillSetRequestV1,
  ): Promise<ProgramTemplateFillSetResultV1> {
    const preparation = await prepareSet(request);
    if (preparation.kind !== "prepared") return preparation;
    const result = await programPorts().savePrepared(preparation.prepared);
    if (result.kind !== "saved") return result;
    const slowPath = result.fastPath
      ? null
      : !preparation.covered
        ? ("uncovered" as const)
        : preparation.unqualified
          ? ("template-qualification" as const)
          : ("assembly" as const);
    return Object.freeze({
      ...result,
      covered: preparation.covered,
      slowPath,
      fills: preparation.fills,
    });
  }

  /** A single fill is the one-fill set of a catalog instance: never a stub, so its outcome is an instance's. */
  const oneFill = ({
    programId,
    expectedHead,
    ...entry
  }: ProgramTemplateFillRequestV1): ProgramTemplateFillSetRequestV1 => {
    refuseCatalogStubCreateV1(libraryTemplates, [entry]);
    return { programId, expectedHead, fills: [entry] };
  };

  async function prepare(
    request: ProgramTemplateFillRequestV1,
  ): Promise<ProgramTemplateFillPreparationV1> {
    const set = await prepareSet(oneFill(request));
    if (set.kind !== "prepared") return withoutFill(set);
    const {
      fills: [only],
      ...rest
    } = set;
    return Object.freeze({ ...rest, ...(only as ProgramTemplateInstanceOutcomeV1) });
  }

  async function fill(request: ProgramTemplateFillRequestV1): Promise<ProgramTemplateFillResultV1> {
    const set = await fillSet(oneFill(request));
    if (set.kind === "unsettled") return set;
    if (set.kind !== "saved") return withoutFill(set);
    const {
      fills: [only],
      ...rest
    } = set;
    return Object.freeze({ ...rest, ...(only as ProgramTemplateInstanceOutcomeV1) });
  }

  // -------------------------------------------------------------------------
  // Catalog

  /** Missing required fills after source completion, at every child depth. */
  function missingSlots(
    table: TemplateSlotTable,
    fills: Readonly<Record<string, TemplateFillValue>>,
    prefix: string,
  ): string[] {
    const out: string[] = [];
    for (const slot of table.slots) {
      if (!templateSlotActiveV1(table, slot, fills) || slot.from === "input-form") continue;
      const value = fills[slot.id];
      // Optional Where leaves its authored default, omitted steps a single-page form and an omitted
      // date bucket its day default; other named sources still require a usable value.
      const optionalSource =
        slot.from === "input-form-steps" ||
        slot.from === "where" ||
        slot.from === "form-steps" ||
        slot.from === "date-bucket" ||
        slot.from === "number-aggregate" ||
        slot.from === "group-order" ||
        slot.from === "field-colors" ||
        slot.from === "field-decimals" ||
        slot.from === "relationship-filters" ||
        slot.from === "file-inputs" ||
        slot.from === "file-accept" ||
        slot.from === "field-tones" ||
        slot.from === "text-fields" ||
        slot.from === "badge-fields" ||
        slot.from === "filter-date-time" ||
        slot.from === "filter-presets" ||
        slot.from === "aggregate-columns" ||
        slot.from === "count-cards" ||
        slot.from === "field-labels" ||
        slot.from === "field-label" ||
        slot.from === "asked-fields" ||
        slot.from === "has-rollups" ||
        slot.from === "rollups" ||
        slot.from === "title-links" ||
        ((slot.from === "row-keys" || slot.from === "filter-fields") &&
          !slot.required &&
          slot.kind !== "expression");
      if (
        (value === undefined ||
          (slot.kind === "child-list" &&
            value.kind === "child-list" &&
            value.items.length === 0)) &&
        (slot.required || (slot.from !== undefined && !optionalSource))
      )
        out.push(`${prefix}${slot.id}`);
      else if (value?.kind === "child-template")
        out.push(...missingSlots(value.table, value.fills, `${prefix}${slot.id}/`));
      else if (value?.kind === "child-list")
        value.items.forEach((item, index) => {
          out.push(...missingSlots(item.table, item.fills, `${prefix}${slot.id}[${index}]/`));
        });
    }
    return out;
  }

  function summary(
    template: ProgramTemplateRefV1,
    table: TemplateSlotTable,
  ): ProgramTemplateSummaryV1 {
    return Object.freeze({
      template,
      description: table.description ?? null,
      ...collectionPresetView(table),
      ...(table.page === undefined ? {} : { page: table.page }),
      slots: Object.freeze(
        table.slots
          .filter((slot) => slot.from !== "input-form")
          .map((slot) =>
            Object.freeze({
              id: slot.id,
              kind: slot.kind,
              required: slot.required && !hostDefaulted(slot),
            }),
          ),
      ),
    });
  }

  /** Exported top-level declarations of application modules that contain a `hole` call. */
  function projectTemplateRefs(
    retained: ProgramNfSourceV1,
  ): readonly { readonly path: string; readonly export: string }[] {
    const program = new Set(
      retained.sourceOwner === "project" ? [] : retained.modules.map((module) => module.path),
    );
    const refs: { path: string; export: string }[] = [];
    for (const file of retained.normalized.files) {
      if (program.has(file.path)) continue;
      const facts = holeImportFacts(file.imports);
      if (facts === undefined) continue;
      for (const child of moduleStatements(file.nf)) {
        if (child.exported !== true && child.defaultExport !== true) continue;
        let holes = false;
        walkLexicalScopes(
          { kind: "Module", atoms: [], children: [child], id: "" } as unknown as NormNode,
          (node, bound) => {
            if (!holes && Call.is(node) && holeCallName(node, facts, bound).kind !== "not-hole")
              holes = true;
          },
        );
        if (!holes) continue;
        const name = child.defaultExport === true ? "default" : declarationLocalNames(child)[0];
        if (name !== undefined) refs.push({ path: file.path, export: name });
      }
    }
    return refs.sort((left, right) =>
      left.path < right.path
        ? -1
        : left.path > right.path
          ? 1
          : left.export < right.export
            ? -1
            : left.export > right.export
              ? 1
              : 0,
    );
  }

  async function list(request: SourceTemplateBasisV1): Promise<ProgramTemplateListResultV1> {
    const begun = await begin(request);
    return begun.kind === "refused" ? begun : listFrom(begun);
  }

  function listFrom(begun: FillBasis): ProgramTemplateListResultV1 {
    const library = libraryTemplates();
    const templates: ProgramTemplateSummaryV1[] = [];
    const placements: ProgramTemplatePlacementsV1[] = [];
    const diagnostics: ProgramDiagnostic[] = [...library.diagnostics];
    const project = begun.project !== undefined;
    for (const [name, row] of [...library.templates].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )) {
      // Stubs are not listed: a recipe's entries name them, and template_read reads one by name.
      if (isLibraryStubModuleV1(row.module)) continue;
      templates.push(summary({ library: name }, row.table));
      placements.push(placementsOf(row.table, project));
    }
    for (const ref of projectTemplateRefs(begun.retained)) {
      const table = projectTable(begun.retained, ref.path, ref.export);
      if (!("slots" in table)) {
        diagnostics.push(table);
        continue;
      }
      templates.push(summary({ project: ref }, table));
      placements.push(placementsOf(table, project));
    }
    const listed = [...blueprints()]
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      .map((record): ProgramBlueprintSummaryV1 =>
        Object.freeze({
          blueprint: record.name,
          description: record.description,
          params: Object.freeze(
            Object.entries(record.params).map(([name, decl]) =>
              Object.freeze({
                name,
                kind: decl.kind,
                ...blueprintDefaultOrOptional(decl),
              }),
            ),
          ),
          targets: record.targets,
        }),
      );
    return Object.freeze({
      kind: "listed" as const,
      selector: begun.retained.selector,
      templates: Object.freeze(templates),
      placements: Object.freeze(placements),
      blueprints: Object.freeze(listed),
      diagnostics: Object.freeze(diagnostics),
    });
  }

  /**
   * A blueprint's parameters, parts and targets. Each parameter's
   * candidates and `waitingFor` are those of the first slot it feeds, read through its part's root
   * template under the parameters given so far; an enum's are its declared values among them. A
   * diagnostic on a slot a parameter feeds names the parameter as its `slot`, and a slot whose
   * upstream parameter has a refused value lists neither candidates nor `waitingFor`. A slot fed only
   * by optional parameters left out is not refused for listing no candidate. A collection
   * the blueprint creates is read in a candidate schema built from its given fields, as a create
   * stages it, so field parameters over it list its fields; until its fields are given they
   * wait for that parameter, and its new name is not refused as an unknown collection. A field
   * parameter with `kinds` lists only fields of those kinds, and a given field of another kind
   * reports KST_BLUEPRINT_PARAM_INVALID. A computed fill (`columnsOf`) is no
   * parameter's first slot and stays unfilled until each parameter it reads has a value.
   */
  async function readBlueprintFrom(
    begun: FillBasis,
    name: string,
    values: Readonly<Record<string, JsonValue>>,
  ): Promise<ProgramBlueprintReadResultV1> {
    const { retained } = begun;
    const record = blueprints().find((row) => row.name === name);
    if (record === undefined) {
      return refusedWith(
        retained.selector,
        userDiagnostic(
          "KST_BLUEPRINT_NOT_FOUND",
          withKindHint(
            `The catalog has no blueprint ${name}; choose one template_search lists`,
            libraryKindHintV1(name, "blueprint", "read", values, begun.project !== undefined),
          ),
          "choose-catalog-blueprint",
          { blueprint: name, reason: "blueprint-not-found" },
        ),
      );
    }
    const none = noComponentCandidate(begun);
    const read = readBlueprintV1(
      record,
      values,
      begun.schema.normalized.files,
      (template) => libraryTemplates().templates.get(template)?.table,
    );
    if (!read.ok)
      return refusedWith(
        retained.selector,
        blueprintOptionalComponentDiagnosticV1(record, read.diagnostic, none),
      );
    const diagnostics: ProgramDiagnostic[] = [];
    const reported = new Set<string>();
    /** Whether optional parameter `param` is left out (a default counts as a value). */
    const omitted = (param: string) =>
      read.params[param] === undefined && record.params[param]?.optional === true;
    /**
     * `row`, saying how a write takes the link, when it refuses a link field of a fields parameter
     * (`fields.class.collection`) whose target no save holds and the blueprint does not create:
     * an earlier entry of the write may create it.
     */
    const unsavedTarget = (row: ProgramDiagnostic): ProgramDiagnostic => {
      const slot = row.repair.params?.slot;
      const at =
        row.code === "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" && typeof slot === "string"
          ? /^([^.[/]+)\.([^.[/]+)\.collection$/u.exec(slot)
          : null;
      const fields = at === null ? undefined : read.params[at[1]!];
      const target = (Array.isArray(fields) ? fields : []).find(
        (field): field is { readonly name: string; readonly collection: string } =>
          field !== null &&
          typeof field === "object" &&
          !Array.isArray(field) &&
          field.name === at![2] &&
          typeof field.collection === "string",
      )?.collection;
      if (
        target === undefined ||
        Object.hasOwn(begun.current.schema.collections, target) ||
        Object.values(read.params).includes(target)
      )
        return row;
      const name = JSON.stringify(target);
      return Object.freeze({
        ...row,
        message:
          `${row.message}. No saved collection is named ${name}: template_read checks link targets against saved collections only. ` +
          `application_write accepts this field when an earlier entry of the same write creates ${name}; leave the field out to read the other parameters now.`,
      });
    };
    /** `row`, with the write's entry order, when it refuses a `CRUD`'s `rowCreateCollection` (`crudRowCreateOrder`). */
    const rowCreateOrder = (row: ProgramDiagnostic): ProgramDiagnostic => {
      const order =
        name === "CRUD" &&
        row.code === "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" &&
        row.repair.params?.slot === "rowCreateCollection"
          ? crudRowCreateOrder(
              read.params,
              "the CRUD assembly.create",
              (collection) => Object.hasOwn(begun.current.schema.collections, collection),
              () => undefined,
            )
          : undefined;
      return order === undefined
        ? row
        : Object.freeze({ ...row, message: `${row.message}. ${order}` });
    };
    /**
     * Diagnostics on slots parameters feed name them as a create does (`blueprintParamDiagnosticV1`, then
     * `blueprintOptionalComponentDiagnosticV1`); `skip` drops an unlisted value of a slot fed by one of its parameters. An
     * unlisted slot fed only by optional parameters left out is dropped too: the read keeps every `when` node, but a
     * create fills nothing there, such as CRUD's readOnly row action (`rowCreateCollection`) while no collection
     * links to the collection. A row already reported is dropped: a refused new collection's fill is refused both by its
     * candidate-schema create and by the read of its part.
     */
    const report = (
      rows: readonly ProgramDiagnostic[],
      part: Pick<BlueprintReadPartV1, "fed" | "direct">,
      skip: ReadonlySet<string> = new Set(),
    ) => {
      for (const row of rows) {
        const address = row.repair.params?.slot;
        const params = typeof address === "string" ? part.fed.get(address) : undefined;
        if (
          params !== undefined &&
          (params.some((param) => skip.has(param)) || params.every(omitted)) &&
          row.code === "KST_TEMPLATE_FILL_COMBINATION_UNLISTED"
        )
          continue;
        const named = rowCreateOrder(
          unsavedTarget(
            blueprintOptionalComponentDiagnosticV1(
              record,
              blueprintParamDiagnosticV1(
                blueprintFieldCandidatesDiagnosticV1(record, read.params, part.fed, row, (name) =>
                  // The candidate schema, once it holds the blueprint's new collections.
                  schemaFieldKinds(candidate.current.schema, name),
                ),
                part,
              ),
              none,
            ),
          ),
        );
        const key = JSON.stringify(named);
        if (reported.has(key)) continue;
        reported.add(key);
        diagnostics.push(named);
      }
    };
    // Collections the blueprint creates (an existing one is borrowed), each with its name and fields parameters.
    const created =
      begun.project === undefined
        ? []
        : read.parts.flatMap((part) => {
            const table = libraryTemplates().templates.get(part.template)?.table;
            const collection =
              table === undefined ? undefined : blueprintCollectionOfV1(table, part.fills);
            if (
              collection === undefined ||
              Object.hasOwn(begun.current.schema.collections, collection.name)
            )
              return [];
            return [
              {
                part,
                collection,
                param:
                  collection.nameSlot === undefined
                    ? undefined
                    : part.fed.get(collection.nameSlot)?.[0],
                fieldsParam:
                  collection.fieldsSlot === undefined
                    ? undefined
                    : part.fed.get(collection.fieldsSlot)?.[0],
              },
            ];
          });
    let candidate = begun;
    const ready = created.filter((row) => row.collection.fields !== undefined);
    if (ready.length > 0) {
      const taken = new Set(retained.normalized.files.map((file) => file.path));
      const paths = ready.map(({ collection }) =>
        generatedModulePathV1(COLLECTION_MODULE_DIRECTORY_V1, collection.name, "ts", taken),
      );
      // The candidate schema is read for its fields: a title (CRUD's `titleField`)
      // is left out, so a field outside the parameter's kinds
      // reports KST_BLUEPRINT_PARAM_INVALID below rather than the declaration's KST_COLLECTION_DECLARATIONS_INVALID; the create checks kinds first.
      const untitled = (part: BlueprintReadPartV1): BlueprintRawFillsV1 => {
        const table = libraryTemplates().templates.get(part.template)?.table;
        const title = table === undefined ? undefined : templateCollectionTitleSlotV1(table);
        return title === undefined
          ? part.fills
          : Object.fromEntries(Object.entries(part.fills).filter(([slot]) => slot !== title));
      };
      const placed = await placeOn(
        begun,
        ready.map(({ part }, index) => ({
          template: { library: part.template },
          fills: blueprintRequestFillsV1(untitled(part)) as Readonly<
            Record<string, ProgramTemplateFillValueV1>
          >,
          placement: { kind: "module" as const, path: paths[index]!, export: "named" as const },
        })),
      );
      if (placed.kind === "placed")
        candidate = withCandidateSchema(begun, placed.executed.outcome.files, new Set(paths));
      // A refused collection fill names the parameter its slot is fed by; its field parameters then list nothing.
      else if (placed.kind === "refused") report(placed.diagnostics, ready[placed.fill ?? 0]!.part);
    }
    // A new collection the candidate schema lacks (its fields are not given yet, or were refused) is
    // not an unknown collection; field parameters over one without fields wait for them.
    const unread = new Set(
      created.flatMap((row) =>
        row.param !== undefined &&
        !Object.hasOwn(candidate.current.schema.collections, row.collection.name)
          ? [row.param]
          : [],
      ),
    );
    const waiting = new Map(
      created.flatMap((row) =>
        row.collection.fields === undefined && row.param !== undefined
          ? [[row.param, row.fieldsParam] as const]
          : [],
      ),
    );
    const views = new Map<string, ReadonlyMap<string, ProgramTemplateSlotViewV1>>();
    const firsts = [...read.first.values()];
    for (const part of read.parts) {
      if (!firsts.some((row) => row.part === part.part)) continue;
      // A collection part itself reads the accepted schema: its relationship targets are the existing collections.
      const viewed = readFrom(
        created.some((row) => row.part === part) ? begun : candidate,
        { library: part.template },
        blueprintRequestFillsV1(part.fills) as Readonly<Record<string, ProgramTemplateFillValueV1>>,
      );
      if (viewed.kind === "refused") return viewed;
      report(viewed.diagnostics, part, unread);
      views.set(part.part, new Map(viewed.slots.map((slot) => [slot.id, slot])));
    }
    /** The kind of the field stored under `key` in the collection parameter `of` names, as the read schema declares it. */
    const fieldKind = (of: string, key: string): string | undefined => {
      const descriptors =
        candidate.current.schema.collections[read.params[of] as string]?.descriptors ?? {};
      return Object.entries(descriptors).find(
        ([name, descriptor]) => templateStoredKeyV1(name, descriptor) === key,
      )?.[1].type;
    };
    const params = Object.entries(record.params).map(
      ([param, decl]): ProgramBlueprintParamViewV1 => {
        const first = read.first.get(param);
        const slot = first === undefined ? undefined : views.get(first.part)?.get(first.address);
        const fed =
          first === undefined ? undefined : read.parts.find((row) => row.part === first.part)!.fed;
        // A slot waits on an upstream parameter without a value; one whose value was refused is reported by its diagnostic instead.
        const fieldsParam = decl.kind === "field" ? waiting.get(decl.of) : undefined;
        const waitingFor = [
          ...new Set([
            ...(slot?.waitingFor?.flatMap((address) => fed?.get(address) ?? []) ?? []),
            ...(fieldsParam === undefined ? [] : [fieldsParam]),
          ]),
        ].filter((name) => read.params[name] === undefined);
        const candidates =
          decl.kind === "enum"
            ? slot?.candidates?.filter((candidate) =>
                decl.values.includes(candidate.value as string),
              )
            : decl.kind === "field" && decl.kinds !== undefined
              ? slot?.candidates?.filter((candidate) =>
                  decl.kinds!.includes(fieldKind(decl.of, candidate.value as string) ?? ""),
                )
              : slot?.candidates;
        // A given field outside the parameter's kinds refuses as at create.
        if (
          decl.kind === "field" &&
          decl.kinds !== undefined &&
          !(decl.unique === true && read.params[param] === "id") &&
          slot?.candidates?.some((row) => row.value === read.params[param]) &&
          !candidates!.some((row) => row.value === read.params[param])
        ) {
          diagnostics.push(
            blueprintOptionalComponentDiagnosticV1(
              record,
              blueprintFieldKindDiagnosticV1(
                record.name,
                param,
                decl,
                read.params[decl.of] as string,
                read.params[param] as string,
                undefined,
                candidates!.flatMap((row) => (typeof row.value === "string" ? [row.value] : [])),
              ),
              none,
            ),
          );
        }
        return Object.freeze({
          name: param,
          kind: decl.kind,
          ...blueprintDefaultOrOptional(decl),
          ...(decl.doc === undefined ? {} : { doc: decl.doc }),
          ...(decl.kind === "field"
            ? { of: decl.of, ...(decl.kinds === undefined ? {} : { kinds: decl.kinds }) }
            : (decl.kind === "labels" || decl.kind === "fieldNames") && decl.of !== undefined
              ? { of: decl.of }
              : {}),
          ...(decl.kind === "enum" ? { values: decl.values } : {}),
          ...(decl.kind === "number" && decl.min !== undefined ? { min: decl.min } : {}),
          ...(decl.kind === "number" && decl.max !== undefined ? { max: decl.max } : {}),
          ...(candidates === undefined ? {} : { candidates }),
          ...(waitingFor.length === 0 ? {} : { waitingFor: Object.freeze(waitingFor) }),
        });
      },
    );
    const tableOf = (template: string) => libraryTemplates().templates.get(template)?.table;
    // The module path each kept page or collection part takes when a create gives it no placement,
    // allocated as a create allocates it: collection parts first, past existing modules and their
    // import twins. A borrowed collection part, a part toggled off and one whose name is not given yet have none.
    const occupied = new Set([
      ...retained.normalized.files.map((file) => file.path),
      ...retained.modules.map((module) => module.path),
    ]);
    const paths = new Map<string, string>();
    const pages = new Map<string, string>();
    const kept = read.parts
      .map((part) => ({
        ...part,
        placement: blueprintPartPlacementKindV1(record, part.part, tableOf),
      }))
      .filter((part) => {
        return blueprintKeepsV1(record, record.parts[part.part]!.when, read.params);
      })
      .sort(
        (left, right) => Number(right.placement === "module") - Number(left.placement === "module"),
      );
    for (const part of kept) {
      const table = part.placement === "module" ? tableOf(part.template) : undefined;
      const collection =
        table === undefined ? undefined : blueprintCollectionOfV1(table, part.fills);
      if (
        collection !== undefined &&
        Object.hasOwn(begun.current.schema.collections, collection.name)
      )
        continue;
      // Under file pages a page part's path is its route file.
      const page =
        part.placement === "route"
          ? filePageOf(begun, tableOf(part.template), part.fills, {}, occupied, pages)
          : undefined;
      if (page?.kind === "file") {
        paths.set(part.part, page.file);
        continue;
      }
      if (page !== undefined) continue;
      const placement = defaultPartPlacement(part, occupied, true);
      if (placement !== undefined && placement.kind !== "jsx" && placement.kind !== "declaration")
        paths.set(part.part, placement.path);
    }
    return Object.freeze({
      kind: "blueprint" as const,
      selector: retained.selector,
      blueprint: record.name,
      description: record.description,
      params: Object.freeze(params),
      parts: Object.freeze(
        Object.entries(record.parts).map(([part, node]) =>
          Object.freeze({
            part,
            template: node.template,
            placement: blueprintPartPlacementKindV1(record, part, tableOf),
            ...(node.when === undefined ? {} : { when: node.when }),
            ...(paths.has(part) ? { path: paths.get(part)! } : {}),
          }),
        ),
      ),
      targets: record.targets,
      templates: Object.freeze([...read.templates]),
      diagnostics: Object.freeze(diagnostics),
    });
  }

  async function read(
    request: Parameters<ProgramTemplateFillerV1["read"]>[0],
  ): Promise<ProgramTemplateReadResultV1> {
    const begun = await begin(request);
    return begun.kind === "refused" ? begun : readFrom(begun, request.template, request.fills);
  }

  function readFrom(
    begun: FillBasis,
    template: ProgramTemplateRefV1,
    fills: Readonly<Record<string, ProgramTemplateFillValueV1>>,
    at?: NfRouteParamsTargetV1,
  ): ProgramTemplateReadResultV1 {
    const { retained, current } = begun;
    // A known placement's route params, as `fillInput` computes them; a program target has none.
    const sources =
      at === undefined
        ? begun.sources
        : {
            ...begun.sources,
            routeParams:
              begun.project === undefined
                ? []
                : nfRouteParamsOfTargetV1(retained.normalized.files, at, routingOf(begun)),
          };
    const table = tableOf(template, retained);
    if (!("slots" in table)) return refusedWith(retained.selector, table);
    const slots: ProgramTemplateSlotViewV1[] = [];
    const diagnostics: ProgramDiagnostic[] = [];
    const childCandidates: { ref: ProgramTemplateRefV1; table: TemplateSlotTable }[] = [
      ...libraryTemplates().templates,
    ].map(([library, row]) => ({ ref: { library }, table: row.table }));
    for (const ref of projectTemplateRefs(retained)) {
      const candidate = projectTable(retained, ref.path, ref.export);
      if ("slots" in candidate) childCandidates.push({ ref: { project: ref }, table: candidate });
    }
    const viewed = viewSlots({
      table,
      fills,
      retained,
      current,
      sources,
      prefix: "",
      outer: [],
      outerDateShadowed: new Set(),
      provided: {},
      slots,
      diagnostics,
      childCandidates,
    });
    if (viewed !== undefined) return refusedWith(retained.selector, viewed);
    return Object.freeze({
      kind: "read" as const,
      selector: retained.selector,
      template,
      description: table.description ?? null,
      ...collectionPresetView(table),
      ...(table.page === undefined ? {} : { page: table.page }),
      slots: Object.freeze(slots),
      diagnostics: Object.freeze(diagnostics),
    });
  }

  /** Append the views of `table`'s caller slots, and of every child-template fill's slots; a diagnostic refuses. */
  function viewSlots(input: {
    readonly table: TemplateSlotTable;
    readonly fills: Readonly<Record<string, ProgramTemplateFillValueV1>>;
    readonly retained: ProgramNfSourceV1;
    readonly current: Occurrence;
    readonly sources: LibraryTemplateSourceFactsV1;
    readonly prefix: string;
    /** The parent's bindings visible at this child's slot. */
    readonly outer: readonly ScopeBindingFact[];
    /** Names of `outer` declared by a template that may name another `Date` (`templateShadowsDateV1`). */
    readonly outerDateShadowed: ReadonlySet<string>;
    /** Parent-provided slot values and their visible addresses. */
    readonly provided: Readonly<
      Record<
        string,
        { readonly slot: string; readonly fill: ProgramTemplateFillValueV1 | undefined }
      >
    >;
    readonly slots: ProgramTemplateSlotViewV1[];
    readonly diagnostics: ProgramDiagnostic[];
    readonly childCandidates: readonly {
      readonly ref: ProgramTemplateRefV1;
      readonly table: TemplateSlotTable;
    }[];
    readonly rowSource?: LibraryRowsSourceV1;
    /** Slots the host binds when they are left out (`libraryHostBoundFillsV1`). */
    readonly hostBound?: readonly string[];
  }): ProgramDiagnostic | undefined {
    const { table, prefix } = input;
    const fills: Record<string, ProgramTemplateFillValueV1> = { ...input.fills };
    const byId = new Map(table.slots.map((slot) => [slot.id, slot]));
    for (const id of Object.keys(fills)) {
      if (!byId.has(id)) throw templateUnknownSlotErrorV1(table, prefix, id);
    }
    const callerFills = { ...input.fills };
    for (const [id, value] of Object.entries(input.provided))
      if (value.fill === undefined) delete callerFills[id];
    const resolved = resolvedFills(callerFills, input.retained, prefix);
    if (!resolved.ok) return resolved.diagnostic;
    const inherited = libraryProvidedFillsV1(
      table,
      resolved.fills,
      Object.fromEntries(
        Object.entries(input.provided).flatMap(([id, value]) =>
          value.fill === undefined ? [] : [[id, value.fill as TemplateFillValue]],
        ),
      ),
      prefix,
      input.rowSource,
    );
    if (!inherited.ok) return sourceDiagnostic(inherited);
    const collectionRefusal = libraryCollectionFillRefusalV1(table, inherited.fills, prefix);
    if (collectionRefusal !== undefined)
      input.diagnostics.push(sourceDiagnostic(collectionRefusal));
    // As completion reads them (`libraryTemplateFillsV1`): a relationship by its stored key.
    let sourceFills = libraryRelationshipKeyedFillsV1(table, inherited.fills, input.sources);
    for (const [id, value] of Object.entries(input.provided))
      if (value.fill === undefined) delete fills[id];
    for (const [id, value] of Object.entries(sourceFills)) fills[id] = value;
    const hidden = new Set(Object.keys(input.provided).filter((id) => byId.has(id)));
    const shown = (id: string): string => input.provided[id]?.slot ?? `${prefix}${id}`;
    const sourceCandidates = new Map<string, readonly string[]>();
    /** Related-collections slots the source check refused, with what the value lacks: no second row reports them. */
    const relatedRefused = new Set<string>();
    const hostDefaults = new Map<string, string>();
    for (const name of input.hostBound ?? [])
      if (fills[name] === undefined) hostDefaults.set(name, name);
    if (libraryIdentity()(table) !== undefined) {
      for (const slot of table.slots) {
        if (slot.from === undefined) continue;
        const source = libraryTemplateSourceV1(table, slot, sourceFills, input.sources, prefix);
        if (!source.ok) {
          if (slot.from === "related-collections") relatedRefused.add(slot.id);
          input.diagnostics.push(sourceDiagnostic(source));
          continue;
        }
        if (
          slot.from === "collection-title" &&
          source.fill?.kind === "field-path" &&
          inherited.fills[slot.id] === undefined
        )
          hostDefaults.set(slot.id, source.fill.path[0]!);
        if (
          slot.from === "filter-fields" &&
          source.fill !== undefined &&
          inherited.fills[slot.id] === undefined
        )
          hostDefaults.set(slot.id, "every field");
        if (source.fill !== undefined) {
          sourceFills = { ...sourceFills, [slot.id]: source.fill };
          fills[slot.id] = source.fill;
        }
        if (source.candidates !== undefined) sourceCandidates.set(slot.id, source.candidates);
      }
    }
    const scopeOf = (slot: TemplateSlot): readonly ScopeBindingFact[] => [
      ...slot.scope,
      ...input.outer.filter((outer) => !slot.scope.some((own) => own.name === outer.name)),
    ];
    /** Names of `scopeOf(slot)` whose declaring template may name another `Date`. */
    const dateShadowedOf = (
      owner: TemplateSlotTable,
      slot: TemplateSlot,
      outerShadowed: ReadonlySet<string>,
    ): ReadonlySet<string> =>
      new Set([
        ...(templateShadowsDateV1(owner) ? slot.scope.map((own) => own.name) : []),
        ...[...outerShadowed].filter((name) => !slot.scope.some((own) => own.name === name)),
      ]);
    /** A binding's accessor result fact, read as the filler reads it (`boundResult`). */
    const boundResult = (
      fact: ScopeBindingFact,
      shadowed: ReadonlySet<string>,
    ): TypeFact | undefined => templateAccessorResultV1(fact.type, shadowed.has(fact.name));
    const upstream = libraryTemplateUpstreamV1(sourceFills);
    // A literal typed from a bound accessor reads its printed result fact, as the filler records it.
    // A subject that types no literal refuses here as the filler would, rather than leaving its
    // dependents waiting without a diagnostic.
    for (const slot of table.slots) {
      const fill = sourceFills[slot.id];
      if (!typesLiteral(table, slot) || fill === undefined) continue;
      const id = `${prefix}${slot.id}`;
      if (fill.kind !== "scope-binding") {
        input.diagnostics.push(
          fillRefusalDiagnostic({
            kind: "refused",
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            slot: id,
            checker: "grammar",
            reason: "a literal is typed from this slot's accessor; fill it with a scope binding",
          }),
        );
        continue;
      }
      const fact = scopeOf(slot).find((binding) => binding.name === fill.name);
      if (fact === undefined) {
        input.diagnostics.push(
          fillRefusalDiagnostic({
            kind: "refused",
            code: "KST_TEMPLATE_FILL_SCOPE_MISMATCH",
            slot: id,
            binding: fill.name,
            reason: `${fill.name} is not visible at the slot`,
          }),
        );
        continue;
      }
      const result = boundResult(fact, dateShadowedOf(table, slot, input.outerDateShadowed));
      if (result === undefined || templateLiteralCoreV1(result) === undefined) {
        input.diagnostics.push(
          fillRefusalDiagnostic({
            kind: "refused",
            code: "KST_TEMPLATE_FILL_TYPE_MISMATCH",
            slot: id,
            checker: "grammar",
            reason: `${fill.name} (${printTypeFact(fact.type)}) is not an accessor returning a string, number, boolean, Date or literal union`,
          }),
        );
        continue;
      }
      upstream[slot.id] = printTypeFact(result);
    }
    const specialization = specializations.get(
      table,
      input.current.schema,
      input.current.selector.acceptedRecordId,
    );
    const printed = (slot: TemplateSlot): string =>
      slot.kind === "expression" ? templateSlotTypeTextV1(slot.type) : printTypeFact(slot.type);
    const filterCollection = (slot: TemplateSlot) => {
      const name = slot.dependsOn[0] === undefined ? undefined : upstream[slot.dependsOn[0]];
      return name === undefined ? undefined : input.current.schema.collections[name];
    };
    const bindings = (facts: readonly ScopeBindingFact[]) =>
      facts.map((fact) => ({ name: fact.name, type: printTypeFact(fact.type) }));
    /**
     * Scope bindings not refused by the grammar checker for the slot's type. A binding whose verdict
     * it defers to the checker (function and opaque types) is listed with `typeChecked: false`, after
     * the bindings it checked.
     */
    const scopeCandidates = (
      owner: TemplateSlotTable,
      slot: TemplateSlot,
      scope: readonly ScopeBindingFact[],
      outerShadowed: ReadonlySet<string>,
    ): ProgramTemplateCandidateV1[] =>
      scope
        .flatMap<ProgramTemplateCandidateV1>((fact) => {
          if (slot.kind === "expression") return [];
          // A literal is typed from this binding's result: only accessors returning a literal's type fit.
          if (typesLiteral(owner, slot)) {
            const result = boundResult(fact, dateShadowedOf(owner, slot, outerShadowed));
            if (result === undefined || templateLiteralCoreV1(result) === undefined) return [];
          }
          // `() => unknown` lists the value accessors; an action (`() => void`) would run when read.
          // A local initialized from an optional hole is typed without `| undefined` (prepare), so a
          // template must not expose such a local unguarded; DataSource and RecordList default theirs.
          if (templateAnyAccessorFactV1(slot.type)) {
            return templateValueAccessorFactV1(fact.type)
              ? [{ value: fact.name, type: printTypeFact(fact.type), typeChecked: false as const }]
              : [];
          }
          if (templateAccessorMismatchV1(fact.type, slot.type)) return [];
          const lowered = loweredBinding(fact.name);
          if (!lowered.ok) return [];
          const verdict = checkTemplateExpression(
            lowered.nf,
            { params: [], result: slot.type },
            scope,
          ).ok;
          return verdict === false
            ? []
            : [
                {
                  value: fact.name,
                  type: printTypeFact(fact.type),
                  ...(verdict === true ? {} : { typeChecked: false }),
                },
              ];
        })
        .sort((a, b) => Number(a.typeChecked === false) - Number(b.typeChecked === false));
    const templates = (slot: TemplateSlot): ProgramTemplateCandidateV1[] =>
      input.childCandidates.flatMap((candidate) => {
        if (templateChildShapeV1(candidate.table) === undefined) return [];
        if (!libraryTemplateChildAllowedV1(slot, candidate.table, libraryIdentity())) return [];
        let deferred = false;
        for (const childSlot of candidate.table.slots) {
          if (
            !childSlot.required ||
            childSlot.kind !== "scope-binding" ||
            childSlot.id === slot.provides
          )
            continue;
          const scope = [
            ...childSlot.scope,
            ...templateSlotParentScopeV1(candidate.table, childSlot, scopeOf(slot)),
          ];
          const bindings = scopeCandidates(
            candidate.table,
            childSlot,
            scope,
            dateShadowedOf(table, slot, input.outerDateShadowed),
          );
          if (bindings.length === 0) return [];
          if (bindings.every((binding) => binding.typeChecked === false)) deferred = true;
        }
        return [{ value: candidate.ref, ...(deferred ? { typeChecked: false } : {}) }];
      });
    for (const slot of table.slots) {
      if (
        slot.from === "input-form" ||
        hidden.has(slot.id) ||
        !templateSlotActiveV1(table, slot, sourceFills)
      )
        continue;
      const base = {
        id: `${prefix}${slot.id}`,
        kind: slot.kind,
        ...(table.optionalMembers?.some((member) => member.slot === slot.id)
          ? { optionalMember: true as const }
          : {}),
        required: slot.required && !hostDefaulted(slot) && !hostDefaults.has(slot.id),
        dependsOn: slot.dependsOn.map(shown),
        ...(hostDefaults.has(slot.id) ? { default: hostDefaults.get(slot.id)! } : {}),
        ...(slot.doc === undefined ? {} : { doc: slot.doc }),
        ...(slot.from === undefined ? {} : { from: slot.from }),
        ...(slot.dependsOn[0] === undefined ? {} : { of: shown(slot.dependsOn[0]) }),
        ...(slot.templates === undefined ? {} : { templates: slot.templates }),
        ...(slot.rowKeys === undefined || slot.kind === "expression"
          ? {}
          : {
              rowKeys: {
                kind: slot.rowKeys.kind,
                members: slot.rowKeys.members.map(({ name, type: fact }) => {
                  const inner = fact.kind === "optional" ? fact.inner : fact;
                  return {
                    name,
                    type: printTypeFact(fact),
                    required: fact.kind !== "optional",
                    ...(inner.kind === "literal-union" ? { values: inner.values } : {}),
                  };
                }),
              },
            }),
      };
      const missing = slot.dependsOn.filter((id) => upstream[id] === undefined);
      let view: ProgramTemplateSlotViewV1;
      if (missing.length > 0) {
        view = { ...base, type: null, waitingFor: missing.map(shown) };
      } else {
        const found = lookupTemplateSlotV1(specialization, slot.id, upstream);
        if (found === undefined) {
          const scope = scopeOf(slot);
          view = {
            ...base,
            type: printed(slot),
            ...(slot.kind === "literal" ? literalView(slot.type) : {}),
            ...(slot.kind === "scope-binding"
              ? {
                  candidates: scopeCandidates(table, slot, scope, input.outerDateShadowed),
                  ...(templateAnyAccessorFactV1(slot.type) ? { anyAccessor: true as const } : {}),
                }
              : {}),
            ...(slot.kind === "child-template" || slot.kind === "child-list"
              ? { candidates: templates(slot) }
              : {}),
            ...(slot.kind === "literal" && slot.type.kind === "literal-union"
              ? { candidates: slot.type.values.map((value) => ({ value })) }
              : {}),
            ...(slot.from === "route-links"
              ? { candidates: input.sources.routeLinks.map((value) => ({ value })) }
              : {}),
            ...(slot.from === "param-routes"
              ? { candidates: (input.sources.paramRoutes ?? []).map((value) => ({ value })) }
              : {}),
            ...(slot.from === "route-params" && input.sources.routeParams !== undefined
              ? { candidates: input.sources.routeParams.map((value) => ({ value })) }
              : {}),
            // A new collection's relationship targets: the accepted collections.
            ...(slot.from === "collection-fields"
              ? { candidates: Object.keys(input.sources.collections).map((value) => ({ value })) }
              : {}),
            // Filter inputs: the stored enum, boolean, date and number fields the source admits, with enum values and colors.
            ...(slot.from === "filter-fields" && filterCollection(slot) !== undefined
              ? filterFieldsView(slot, filterCollection(slot)!)
              : {}),
            ...(slot.kind === "expression" && slot.scope.length > 0
              ? { scope: bindings(slot.scope) }
              : {}),
          };
        } else if (!found.ok) {
          // An upstream value is not listed; its own row, or a bound subject's refusal above, carries the diagnostic.
          view = { ...base, type: null, waitingFor: base.dependsOn };
        } else {
          const entry = found.entry;
          view =
            entry.kind === "collection"
              ? {
                  // Candidates are the accepted collections; an earlier entry of the same write
                  // can create another, so the slot's type is any name. No `literal`: the classifier
                  // would pick a request phrase for a collection it cannot name.
                  ...base,
                  type: "string",
                  candidates: entry.candidates.map((value) => ({ value })),
                }
              : entry.kind === "field"
                ? {
                    ...base,
                    type: printTypeFact(entry.type),
                    candidates: entry.candidates
                      .filter(
                        (candidate) =>
                          sourceCandidates.get(slot.id)?.includes(candidate.name) ?? true,
                      )
                      .map((candidate) => ({
                        value: candidate.name,
                        type: printTypeFact(candidate.type),
                        ...(candidate.target === undefined ? {} : { target: candidate.target }),
                      })),
                  }
                : entry.kind === "value" || entry.kind === "literal"
                  ? {
                      ...base,
                      ...(entry.kind === "literal" && slot.from === "where"
                        ? {
                            type: templateWhereTypeTextV1(
                              input.current.schema.collections[entry.collection!]!,
                            ),
                          }
                        : {
                            type: printTypeFact(entry.type),
                            ...(slot.kind === "literal" ? literalView(entry.type) : {}),
                          }),
                      ...(entry.candidates === undefined
                        ? {}
                        : { candidates: entry.candidates.map((value) => ({ value })) }),
                    }
                  : {
                      ...base,
                      type: templateSlotTypeTextV1(entry.type),
                      ...(slot.scope.length > 0 ? { scope: bindings(slot.scope) } : {}),
                    };
          const value = upstream[slot.id];
          if (
            value !== undefined &&
            Object.hasOwn(fills, slot.id) &&
            !relatedRefused.has(slot.id)
          ) {
            const checked = checkTemplateSlotFillV1(specialization, slot.id, value, upstream);
            if (checked !== undefined && !checked.ok) {
              const shown = `Template fill ${prefix}${slot.id} ${JSON.stringify(value)}`;
              input.diagnostics.push(
                userDiagnostic(
                  "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
                  // A collection no save holds yet may be one an earlier entry of a write creates.
                  entry.kind === "collection" &&
                    !Object.hasOwn(input.current.schema.collections, value)
                    ? `${shown} names no saved collection. template_read reads only saved collections, ` +
                        `so fills that depend on ${JSON.stringify(value)} list no candidates; the rest read as usual. ` +
                        `To use ${JSON.stringify(value)} in application_write, put an entry that creates it (a CRUD assembly.create or a collection.create) ` +
                        "before the entry that names it, in the same write."
                    : `${shown} is not a listed candidate`,
                  "fix-template-fill",
                  { slot: `${prefix}${slot.id}`, upstream: { ...checked.upstream } },
                ),
              );
            }
          }
          if (slot.from === "row-keys" && entry.kind === "literal") {
            const collection = input.current.schema.collections[entry.collection!]!;
            view = {
              ...view,
              candidates: templateRowKeyFieldsV1(collection).map((field) => ({
                value: field.name,
                type: printTypeFact(field.type),
                ...(field.target === undefined ? {} : { target: field.target }),
              })),
            };
          }
          if (slot.from === "field-tones" && entry.kind === "literal") {
            view = {
              ...view,
              whereFields: libraryFieldToneCandidatesV1(
                input.current.schema.collections[entry.collection!]!,
              ),
            };
          }
          if (slot.from === "where" && entry.kind === "literal") {
            view = {
              ...view,
              // A multiple enum, whose operators (`includes`) no field kind here names, is left out.
              whereFields: templateWhereFieldsV1(
                input.current.schema.collections[entry.collection!]!,
              ).flatMap(({ name, descriptor }) =>
                templateMultipleEnumV1(descriptor)
                  ? []
                  : [
                      {
                        name,
                        kind: descriptor.type,
                        required: descriptor.required,
                        ...(descriptor.type === "enum" ? { values: descriptor.values } : {}),
                      },
                    ],
              ),
            };
          }
        }
      }
      input.slots.push(Object.freeze(view));
      const fill = fills[slot.id];
      const items =
        slot.kind === "child-template" && fill?.kind === "child-template"
          ? [fill]
          : slot.kind === "child-list" && fill?.kind === "child-list"
            ? fill.items
            : [];
      for (const [index, item] of items.entries()) {
        const child = "template" in item ? tableOf(item.template, input.retained) : item.table;
        if (!("slots" in child)) return child;
        const address = `${prefix}${slot.id}${slot.kind === "child-list" ? `[${index}]` : ""}`;
        if (!libraryTemplateChildAllowedV1(slot, child, libraryIdentity()))
          return userDiagnostic(
            "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
            "The child is not a template of this family",
            "fix-template-fill",
            { slot: address, upstream: libraryTemplateUpstreamV1(sourceFills) },
          );
        // A pass-through slot forwards what this template received (`libraryPassesThroughV1`).
        const passed = libraryPassesThroughV1(slot)
          ? libraryPassedV1(table, slot, input.provided, input.rowSource)
          : undefined;
        const provided =
          passed !== undefined
            ? passed.provided
            : slot.provides === undefined
              ? {}
              : {
                  [slot.provides]: {
                    slot: shown(slot.provides),
                    fill: fills[slot.provides],
                  },
                };
        const inner = viewSlots({
          ...input,
          table: child,
          fills: item.fills,
          prefix: `${address}/`,
          outer: scopeOf(slot),
          outerDateShadowed: dateShadowedOf(table, slot, input.outerDateShadowed),
          provided,
          hostBound:
            libraryIdentity()(table) !== undefined && libraryIdentity()(child) !== undefined
              ? Object.keys(libraryHostBoundFillsV1(slot, child))
              : [],
          rowSource:
            passed !== undefined
              ? passed.rows
              : slot.rows === undefined
                ? undefined
                : {
                    name: slot.rows,
                    collection:
                      slot.provides === undefined ? undefined : sourceFills[slot.provides],
                  },
        });
        if (inner !== undefined) return inner;
      }
    }
    return undefined;
  }

  function expressionSlotFrom(
    begun: FillBasis,
    template: ProgramTemplateRefV1,
    slotId: string,
    upstream: Readonly<Record<string, string>>,
  ): ProgramTemplateExpressionSlotResultV1 {
    const table = tableOf(template, begun.retained);
    if (!("slots" in table)) return refusedWith(begun.retained.selector, table);
    const slot = table.slots.find((row) => row.id === slotId);
    if (slot === undefined || slot.kind !== "expression")
      return Object.freeze({ kind: "none" as const });
    const found = lookupTemplateSlotV1(
      specializations.get(table, begun.current.schema, begun.current.selector.acceptedRecordId),
      slot.id,
      upstream,
    );
    if (found !== undefined && (!found.ok || found.entry.kind !== "expression"))
      return Object.freeze({ kind: "none" as const });
    return Object.freeze({
      kind: "expression" as const,
      slot:
        found === undefined
          ? slot.type
          : (found.entry as { readonly type: ExpressionSlotFact }).type,
      scope: slot.scope,
    });
  }

  /**
   * A create's `operations` with its page links under clean navigation instances given as one
   * update of each instance's items, planned
   * with checker verdicts as an instance update is. Undefined when no link goes to such an instance.
   */
  async function linkPages(
    basis: FillBasis,
    operations: readonly NfOperationV1[],
  ): Promise<
    | {
        readonly operations: readonly NfOperationV1[];
        readonly linked: ReadonlySet<number>;
        readonly listed: ReadonlySet<number>;
      }
    | ProgramTemplateFillSetUnpreparedV1
    | undefined
  > {
    const asking = askingVerdicts();
    let linked = instanceCore(basis, asking.at).core.linkPages(operations);
    if (linked !== undefined && asking.asked.length > 0) {
      const answered = await answeredVerdicts(asking.asked);
      if (answered !== undefined) linked = instanceCore(basis, answered).core.linkPages(operations);
    }
    return linked === undefined || !("kind" in linked)
      ? linked
      : { kind: "refused", selector: basis.retained.selector, diagnostics: linked.diagnostics };
  }

  /**
   * The operations of an AppShell layout over every route of `files`, a candidate of a project
   * `basis`, whose untitled AppShellNav (it shows the app's name) links every static page of
   * `files` (its `items` default): a new module `src/app-shell.tsx`, or under file pages
   * `src/components/app-shell.tsx` (`COMPONENT_MODULE_DIRECTORY_V1`), numbered past existing
   * modules, placed as a layout route (under file pages, around the Router's render-prop body:
   * `filePagesLayoutOperations`). Undefined when the fill does not plan there.
   */
  function placeShell(
    basis: FillBasis,
    files: readonly NormFile[],
    checkerAt: StageVerdicts | undefined,
  ): { readonly operations: readonly NfOperationV1[] } | undefined {
    const taken = new Set([
      ...files.map((file) => file.path),
      ...basis.retained.modules.map((module) => module.path),
    ]);
    // Without the one render prop a file-pages layout would refuse.
    if (routingOf(basis)?.pages === "files" && filePagesRenderPropV1(files) === undefined)
      return undefined;
    const set = planSet(
      stageBasis(basis, files),
      [
        {
          template: { library: "AppShell" },
          fills: {
            navigation: {
              kind: "child-template",
              key: "c:navigation",
              template: { library: "AppShellNav" },
              fills: {},
            },
          },
          placement: {
            kind: "route",
            path:
              routingOf(basis)?.pages === "files"
                ? generatedModulePathV1(COMPONENT_MODULE_DIRECTORY_V1, "app shell", "tsx", taken)
                : `${freeModuleStemV1("src", "app shell", [".ts", ".tsx"], taken)}.tsx`,
          },
        },
      ],
      { verdicts: checkerAt ?? (() => undefined), resultModules: undefined, entry: SHELL_ENTRY },
    );
    return set.kind === "planned" ? { operations: set.operations } : undefined;
  }

  /**
   * Catalog compilation uses the same admitted sources and specialization as create. `checkerAt`
   * gives the verdicts of fills formed at each stage: an update planned on a candidate whose schema
   * an earlier step changed is checked against that schema. `typeOf` is a
   * batch's one type lookup over its basis (`batchOn`), which the plan's runs read as its executor
   * run does.
   */
  function instanceCore(
    basis: FillBasis,
    checkerAt?: StageVerdicts,
    history?: CatalogHistoryPortV1,
    typeOf?: NfTypeLookupV1,
  ) {
    const ownedPaths = new Set(basis.retained.modules.map((module) => module.path));
    const tables = new Map<string, TemplateSlotTable>();
    const rootOf = (id: string) => {
      for (const file of basis.retained.normalized.files)
        for (const node of moduleStatements(file.nf)) {
          const marker = instanceMetadataV1(node);
          if (marker !== undefined && Instance.is(marker) && Instance.id(marker) === id)
            return { file, node };
        }
      return undefined;
    };
    /**
     * `basis` as the working `files` declare it: an assembly update plans each part on the candidate the
     * steps before it produced, so a part reads the fields an earlier collection step added (as a
     * create's second stage does, `withCandidateSchema`). The basis's own files are the basis.
     */
    const workingBases = new WeakMap<readonly NormFile[], FillBasis>();
    const workingBasis = (files: readonly NormFile[]): FillBasis => {
      if (files === basis.retained.normalized.files) return basis;
      const known = workingBases.get(files);
      if (known !== undefined) return known;
      const before = new Map(
        basis.retained.normalized.files.map((file) => [file.path, file.nf.id]),
      );
      const after = new Set(files.map((file) => file.path));
      // A module the steps removed leaves the schema too, as a batch stage's does (`stageBasis`).
      const changed = new Set([
        ...files.filter((file) => before.get(file.path) !== file.nf.id).map((file) => file.path),
        ...[...before.keys()].filter((path) => !after.has(path)),
      ]);
      const derived = changed.size === 0 ? basis : withCandidateSchema(basis, files, changed);
      workingBases.set(files, derived);
      return derived;
    };
    const cleanFacts = (
      fills: Readonly<Record<string, TemplateFillValue>>,
    ): Readonly<Record<string, TemplateFillValue>> =>
      Object.fromEntries(
        Object.entries(fills).map(([slot, fill]) => [
          slot,
          fill.kind === "scope-binding"
            ? { kind: fill.kind, name: fill.name }
            : fill.kind === "child-template"
              ? { ...fill, fills: cleanFacts(fill.fills) }
              : fill.kind === "child-list"
                ? {
                    ...fill,
                    items: fill.items.map((item) => ({ ...item, fills: cleanFacts(item.fills) })),
                  }
                : fill,
        ]),
      );
    const resolveItem: CatalogItemResolverV1 = (item) => {
      let table: TemplateSlotTable | undefined;
      if (item.startsWith("library:"))
        table = libraryTemplates().templates.get(item.slice(8))?.table;
      else {
        const hash = item.lastIndexOf("#");
        if (!item.startsWith("project:") || hash < 8) return undefined;
        const found = projectTable(basis.retained, item.slice(8, hash), item.slice(hash + 1));
        if ("slots" in found) table = found;
      }
      if (table === undefined) return undefined;
      tables.set(tableKey(table.template), table);
      return { table, version: catalogTemplateVersionV1(table) };
    };
    const routing = routingOf(basis);
    // The plan's runs take the executor's options; a project's also its record resolver, so its
    // batch's printed run is the authority run (`NfOperationsRunV1`). Only a project's authority
    // on its accepted revision takes it; a program's applies again, so its plan prints no final run.
    const core = createCatalogInstancesV1({
      ...routerOwner(basis),
      ...(routing === undefined ? {} : { routing }),
      entryPath: basis.project !== undefined ? entryModule : null,
      ...(typeOf === undefined ? {} : { typeOf }),
      ...(basis.project === undefined ? {} : { catalogRecords: projectOperandRecords() }),
      catalogMembership: projectCatalogMembershipV1(),
      reprint,
      takesPrinted: basis.project !== undefined && basis.unsaved === null,
      files: basis.retained.normalized.files.filter(
        (file) => basis.retained.sourceOwner === "project" || ownedPaths.has(file.path),
      ),
      context: basis.retained.normalized.files,
      assemblyPart: (file, component) => assemblyPageOf(basis, file, component),
      resolveItem,
      itemOf: (table) => {
        const name = libraryIdentity()(table);
        return name === undefined
          ? `project:${table.template.module}#${table.template.export}`
          : `library:${name}`;
      },
      resolveBlueprint: (name) => blueprints().find((row) => row.name === name),
      lowerExpression(source) {
        const result = lowerTemplateExpressionSourceV1(source);
        if (!result.ok) throw new TemplateFillRequestError(result.reason);
        return result.nf;
      },
      completeFills(table, given, id, files, recorded) {
        const working = workingBasis(files);
        const stale: LibraryStaleEntriesV1[] = [];
        const fills = libraryRecordedSchemaFillsRefreshedV1(
          table,
          given,
          recorded,
          working.sources,
          stale,
        );
        // Updates know the existing root's placement. Apply the same route-name restriction as create,
        // including the intersection when several routes render that component; no route gives none.
        const readsParams = [...tables.values()].some((row) =>
          row.slots.some((slot) => slot.from === "route-params"),
        );
        const root = readsParams ? rootOf(id) : undefined;
        const name = root === undefined ? undefined : declarationLocalNames(root.node)[0];
        const sources = !readsParams
          ? working.sources
          : {
              ...working.sources,
              routeParams:
                basis.project === undefined || root === undefined || name === undefined
                  ? []
                  : nfRouteParamsOfTargetV1(
                      files,
                      { kind: "component", path: root.file.path, name },
                      routingOf(basis),
                    ),
            };
        const result = completedFills(table, cleanFacts(fills), sources, basis);
        return result.ok
          ? stale.length === 0
            ? result
            : { ...result, stale }
          : {
              ok: false,
              diagnostics: [
                {
                  ...result.diagnostic,
                  repair: {
                    ...result.diagnostic.repair,
                    params: result.diagnostic.repair.params ?? {},
                  },
                },
              ],
            };
      },
      fillOptions(id, files) {
        const root = rootOf(id);
        const profile = root === undefined ? undefined : targetProfile(basis, root.file.path);
        const working = workingBasis(files);
        const installedChecker = checkerAt?.(working.current);
        return {
          specialization: specializationLookup(tables, working.current),
          ...(installedChecker === undefined ? {} : { installedChecker }),
          ...(profile === undefined ? {} : { profile }),
          serverModule:
            root !== undefined && moduleStatements(root.file.nf).some(isServerModuleExport),
        };
      },
      // A part turned on reads the schema of the candidate it is placed on, as the update's other fills do.
      placePart: (request) => {
        const working = workingBasis(request.files);
        return placePart(working, checkerAt?.(working.current), request);
      },
      starterPlaceholder: (file) => {
        const text = starterPlaceholders()?.get(file);
        return (
          text !== undefined &&
          basis.retained.modules.some((module) => module.path === file && module.source === text)
        );
      },
      // Page links that no navigation takes: a new AppShell over the candidate's routes.
      ...(basis.project === undefined
        ? {}
        : { placeShell: (files: readonly NormFile[]) => placeShell(basis, files, checkerAt) }),
      ...(history === undefined ? {} : { history }),
    });
    return { core, tables, resolveItem };
  }

  /**
   * Accepted history for an assembly's `recreate` and `replace` repairs. A
   * project walks its accepted revisions newest first; a program its revision chain from
   * the head. A revision whose markers name the searched id is a candidate; its records are read by
   * digest from the owner's record store, and only a candidate whose record matches is normalized
   * as unsaved source is. One that cannot be loaded or normalized ends the walk as unreadable.
   * Results are memoized by the searched id: the replan with the checker verdicts repeats the same
   * search on the same basis.
   */
  function historyOf(basis: FillBasis): CatalogHistoryPortV1 {
    const decoder = new TextDecoder();
    type Unreadable = Extract<CatalogHistoryFoundV1, { readonly kind: "unreadable" }>;
    type Revision =
      | {
          readonly kind: "source";
          readonly revision: string;
          readonly files: readonly ProgramSourceFile[];
        }
      | Unreadable;
    const unreadable = (
      revision: string,
      rows: readonly {
        readonly code: string;
        readonly fault: "user" | "system";
        readonly message?: string;
        readonly repair: {
          readonly id: string;
          readonly params?: Readonly<Record<string, unknown>>;
        };
      }[],
    ): Unreadable => ({
      kind: "unreadable",
      revision,
      diagnostics: rows.map((row) => ({
        code: row.code,
        fault: row.fault,
        message: row.message ?? `Accepted revision ${revision} is held (${row.code})`,
        repair: {
          id: row.repair.id,
          params: (row.repair.params ?? {}) as Readonly<Record<string, JsonValue>>,
        },
      })),
    });
    async function* projectRevisions(
      history: ProjectTemplateFillPortsV1["history"],
    ): AsyncGenerator<Revision> {
      let cursor:
        | { readonly observationVersion: number; readonly beforeSequence: number }
        | undefined;
      do {
        const page = await history.readHistoryPage({
          limit: 50,
          ...(cursor === undefined ? {} : { cursor }),
        });
        for (const entry of page.entries) {
          const revision = entry.annotation.accepted.acceptedRevisionId;
          const loaded = await history.loadAcceptedRevision(entry.annotation.accepted);
          if (loaded.kind !== "loaded") {
            yield unreadable(revision, loaded.diagnostics);
            return;
          }
          yield {
            kind: "source",
            revision,
            files: loaded.material.source.files.map((file) => ({
              path: file.path,
              source: decoder.decode(file.bytes),
            })),
          };
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
    }
    async function* programRevisions(programId: ProgramId): AsyncGenerator<Revision> {
      for (const record of (await programPorts().programHistory(programId)) ?? []) {
        yield {
          kind: "source",
          revision: record.revisionId,
          files: record.material.modules.map(({ path, source }) => ({ path, source })),
        };
      }
    }
    const normalize = async ({
      revision,
      files,
    }: Extract<Revision, { readonly kind: "source" }>): Promise<
      readonly NormFile[] | Unreadable
    > => {
      if (basis.project !== undefined) {
        try {
          return (await (ports as ProjectTemplateFillPortsV1).normalize(files)).files;
        } catch (error) {
          if (error instanceof NormalizeError)
            return unreadable(revision, [
              { code: error.code, fault: "user", message: error.message, repair: error.repair },
            ]);
          throw error;
        }
      }
      const normalized = await programPorts().sourceNf({
        programId: basis.programId!,
        modules: files,
      });
      return normalized.kind === "refused"
        ? unreadable(revision, normalized.diagnostics)
        : normalized.retained.normalized.files;
    };
    /** The owner's stored records of `digests`: the project's history or the program's store. */
    const readRecords = async (
      digests: readonly string[],
    ): Promise<ReadonlyMap<string, CatalogRecordV1>> =>
      basis.project !== undefined
        ? (ports as ProjectTemplateFillPortsV1).history.readCatalogRecords(digests)
        : programPorts().catalogRecordReads(basis.programId!).readCatalogRecords(digests);
    const walks = new Map<string, Promise<CatalogHistoryFoundV1>>();
    const walk = async (search: CatalogHistorySearchV1): Promise<CatalogHistoryFoundV1> => {
      const revisions =
        basis.project !== undefined
          ? projectRevisions((ports as ProjectTemplateFillPortsV1).history)
          : programRevisions(basis.programId!);
      for await (const row of revisions) {
        if (row.kind === "unreadable") return row;
        const digests = new Set<string>();
        for (const file of row.files)
          for (const marker of catalogRecordMarkersNamingV1(file.source, search.id))
            digests.add(marker.digest);
        if (digests.size === 0) continue;
        // A digest the store lacks is normalized too, so its refusal ends the walk as unreadable.
        const records = await readRecords([...digests]);
        if (
          ![...digests].some((digest) => {
            const record = records.get(digest);
            return record === undefined || search.record(record);
          })
        )
          continue;
        const files = await normalize(row);
        if ("kind" in files) return files;
        if (search.holds(files)) return { kind: "found", files };
      }
      return { kind: "none" };
    };
    return {
      find: (search) => {
        const memo = walks.get(search.id) ?? walk(search);
        walks.set(search.id, memo);
        return memo;
      },
    };
  }

  /**
   * One assembly part an assembly update creates: filled, named,
   * specialized and type-checked as `placeOn` does a set entry, against the update's candidate
   * files, and marked. The planner applies its placement operations.
   */
  function placePart(
    basis: FillBasis,
    installedChecker: TemplateFillOptions["installedChecker"] | undefined,
    request: CatalogPartPlacementRequestV1,
  ): CatalogPartPlacementResultV1 {
    const { files } = request;
    const refused = (rows: readonly ProgramDiagnostic[]): CatalogPartPlacementResultV1 => ({
      kind: "refused",
      diagnostics: rows.map((row) => ({
        code: row.code,
        fault: row.fault,
        message: row.message,
        repair: { id: row.repair.id, params: row.repair.params ?? {} },
      })),
    });
    const holds = (missing: readonly string[]) =>
      refused(
        missing.map((slot) =>
          userDiagnostic(
            "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
            `Template slot ${slot} is required and has no fill`,
            "supply-template-slot",
            { slot },
          ),
        ),
      );
    const collection = request.fills.collection;
    const label =
      collection?.kind === "literal" && typeof collection.value === "string"
        ? collection.value
        : "";
    // Without a stored placement, a page goes to its derived route in a new module and a collection
    // to its own module, as at create (an assembly upgrade's added part).
    const taken = new Set(files.map((file) => file.path));
    const name = request.fills.name;
    const placement: FilledTemplatePlacement =
      request.placement ??
      (libraryTemplates().templates.get(request.template)?.table.collection !== undefined
        ? {
            kind: "module",
            export: "named",
            path: generatedModulePathV1(
              COLLECTION_MODULE_DIRECTORY_V1,
              name?.kind === "literal" && typeof name.value === "string" ? name.value : "",
              "ts",
              taken,
            ),
          }
        : {
            kind: "route",
            export: "named",
            path: generatedModulePathV1("src", `${label} ${request.template}`, "tsx", taken),
          });
    // A module the update's earlier steps removed is no longer retained: its path is free.
    const kept = new Set(files.map((file) => file.path));
    const candidate: FillBasis = {
      ...basis,
      retained: {
        ...basis.retained,
        modules: basis.retained.modules.filter((module) => kept.has(module.path)),
        normalized: { ...basis.retained.normalized, files },
      },
      sources: {
        ...basis.sources,
        routeLinks: nfRouteLinkPathsV1(files, routingOf(basis)),
        routeLinkLabel: pageLinkLabelsV1(files, routingOf(basis)),
        paramRoutes: nfRouteParamPathsV1(files, routingOf(basis)),
      },
    };
    // Under file pages a page is its route file: a stored or supplied placement's file is its URL
    // (not derived and numbered again), and must be the file that URL takes; without one, the file
    // of its collection's derived URL, numbered past the files.
    const routing = routingOf(basis);
    const given = request.placement?.kind === "route" ? request.placement : undefined;
    const page =
      placement.kind !== "route" || routing?.pages !== "files"
        ? undefined
        : filePageOf(
            candidate,
            libraryTemplates().templates.get(request.template)?.table,
            request.fills,
            given === undefined
              ? {}
              : {
                  routePath:
                    given.routePath ?? filePageRoutePathV1(routing, given.path, given.parent),
                  ...(given.parent === undefined ? {} : { parent: given.parent }),
                },
            new Set(files.map((file) => file.path)),
            new Map(),
          );
    const field = `placements.${request.assembly.part}`;
    if (page?.kind === "refused")
      return refused([
        userDiagnostic("KST_SOURCE_REQUEST_INVALID", page.message, "fix-source-request", {
          component: "application_write",
          reason: "invalid-path",
          field: `${field}.${page.field}`,
          ...(page.file === undefined ? {} : { file: page.file }),
        }),
      ]);
    if (page !== undefined && given?.path !== undefined && given.path !== page.file)
      return refused([
        userDiagnostic(
          "KST_SOURCE_REQUEST_INVALID",
          `This project's pages are files under ${routing!.directory}: the page at ${page.fullPath} is ${page.file}; give ${field}.path ${page.file}`,
          "fix-source-request",
          {
            component: "application_write",
            reason: "invalid-path",
            field: `${field}.path`,
            expected: page.file,
          },
        ),
      ]);
    const input = fillInput(
      {
        template: { library: request.template },
        fills: request.fills as Readonly<Record<string, ProgramTemplateFillValueV1>>,
        placement:
          page === undefined
            ? placement
            : {
                kind: "route",
                path: page.file,
                routePath: page.routePath,
                ...(given?.parent === undefined ? {} : { parent: given.parent }),
              },
      },
      candidate,
    );
    if ("kind" in input)
      return input.kind === "held" ? holds(input.missing) : refused(input.diagnostics);
    const { table, caller } = input;
    const exported =
      placement.kind === "route"
        ? "named"
        : placement.kind === "jsx"
          ? "none"
          : (placement.export ?? (placement.kind === "module" ? "default" : "none"));
    const named =
      exported === "named" || (exported === "default" && table.nf.kind !== "ComponentDecl");
    const module = files.find((file) => file.path === (page?.file ?? placement.path));
    const reservedNames = new Set([
      ...(module === undefined
        ? []
        : [
            ...moduleStatements(module.nf).flatMap(declarationLocalNames),
            // Every import statement's locals, `type` bindings too (BUGS #1482).
            ...importLocalsOfRoot(module.nf),
          ]),
      ...(named
        ? files.flatMap((file) =>
            moduleStatements(file.nf)
              .filter((node) => node.exported === true && !isImportStatement(node))
              .flatMap(declarationLocalNames),
          )
        : []),
      // A page file declares its `route` beside the page; a routed page is imported into the router module.
      ...(page !== undefined
        ? ["route"]
        : placement.kind === "route" && basis.project !== undefined
          ? nfRouterModuleBoundNamesV1(files)
          : []),
    ]);
    const ownName = declarationLocalNames(table.nf)[0]!;
    const derivedName = derivedTemplateDeclarationNameV1(
      label,
      ownName,
      table.nf.kind === "ComponentDecl",
    );
    const result = fillTemplate(table, caller, {
      instanceKey: request.instanceKey,
      ...routerOwner(basis),
      modules: files,
      destination: page?.file ?? placement.path,
      icons: LIBRARY_TEMPLATE_ICONS_V1,
      shownTextProps: LIBRARY_SHOWN_TEXT_PROPS_V1,
      specialization: input.specialization,
      ...(installedChecker === undefined ? {} : { installedChecker }),
      reservedNames,
      site: templatePlacementSiteV1(files, placement),
      derivedName,
      // A recreated part keeps the names accepted history holds.
      ...(request.name === undefined ? {} : { name: request.name }),
      ...(request.memberNames === undefined ? {} : { memberNames: request.memberNames }),
      ...(request.privateNames === undefined ? {} : { privateNames: request.privateNames }),
      ...(module !== undefined && moduleStatements(module.nf).some(isServerModuleExport)
        ? { serverModule: true }
        : {}),
      ...(input.target === undefined ? {} : { profile: input.target }),
    });
    if (result.kind === "held") return holds(result.missing);
    if (result.kind !== "filled") return refused([fillRefusalOf(table, result)]);
    const itemOf = (row: TemplateSlotTable): string => {
      const library = libraryIdentity()(row);
      return library === undefined
        ? `project:${row.template.module}#${row.template.export}`
        : `library:${library}`;
    };
    const fill = markCatalogInstanceFillV1(result, {
      id: `i:${request.instanceKey}`,
      table,
      files,
      path: page?.file ?? placement.path,
      itemOf,
      assembly: request.assembly,
    });
    return {
      kind: "placed",
      fill,
      ...(page?.replaces === true ? { replaces: true } : {}),
      placement:
        page !== undefined
          ? filePagePlacement(table, caller, page, request.unlisted === true)
          : placement.kind === "route"
            ? pagePlacement(
                table,
                caller,
                placement,
                table.page?.kind === "collection" && libraryIdentity()(table) === "CollectionPage",
                undefined,
                request.unlisted === true,
              )
            : placement,
    };
  }

  /**
   * The core's update query: an assembly update's placements resolved, or the request refusal. A
   * template-instance update goes as given, marked as sent with `sent` (the request's own changes
   * by default); the core refuses whatever its object does not take.
   * A route placement without `path` refuses KST_SOURCE_REQUEST_INVALID `invalid-path` at
   * `<changes>.placements.<part>.path`, unless the project's pages are files (`basis`) and it
   * gives `routePath`, whose route file is the page's module.
   */
  function coreUpdate(
    request: CatalogInstanceUpdateQueryV1,
    basis: FillBasis,
    /** The request's `changes` field, such as `operations[0].changes`. */
    changes = "changes",
    /** The operation's `changes` as the model sent them, before references are named. */
    sent?: Readonly<Record<string, unknown>>,
  ):
    | Extract<CatalogInstanceQueryV1, { readonly kind: "update" | "assembly-update" }>
    | { readonly diagnostic: ProgramDiagnostic } {
    type CoreUpdate = Extract<
      CatalogInstanceQueryV1,
      { readonly kind: "update" | "assembly-update" }
    >;
    if (request.kind === "update") {
      const { kind: _kind, id: _id, ...own } = request;
      return sentCatalogInstanceUpdateV1(request as CoreUpdate, sent ?? own);
    }
    const { placements, ...rest } = request;
    const filePages = routingOf(basis)?.pages === "files";
    const pathless = Object.entries(placements ?? {}).find(
      ([, placement]) =>
        placement.kind === "route" &&
        placement.path === undefined &&
        (!filePages || placement.routePath === undefined),
    );
    if (pathless !== undefined) {
      const field = `${changes}.placements.${pathless[0]}.${filePages ? "routePath" : "path"}`;
      return {
        diagnostic: userDiagnostic(
          "KST_SOURCE_REQUEST_INVALID",
          filePages
            ? `An assembly update's route placement names the page's URL: give ${field}`
            : `An assembly update's route placement names the page's module: give ${field}`,
          "fix-source-request",
          { component: "application_write", reason: "invalid-path", field },
        ),
      };
    }
    try {
      const query = {
        ...rest,
        ...(placements === undefined
          ? {}
          : {
              placements: Object.fromEntries(
                Object.entries(placements).map(([part, placement]) => [
                  part,
                  updatePlacement(placement),
                ]),
              ),
            }),
      } as CoreUpdate;
      return sent === undefined ? query : sentCatalogAssemblyUpdateV1(query, sent);
    } catch (error) {
      if (!(error instanceof TemplateFillRequestError)) throw error;
      return {
        diagnostic: userDiagnostic(
          "KST_SOURCE_REQUEST_INVALID",
          error.message,
          "fix-source-request",
          {
            component: "application_write",
            reason: "request-shape",
          },
        ),
      };
    }
  }

  /**
   * An assembly update's placement for a part it turns on, from the tool's
   * placement form. Parents are named, not addressed: a JSX parent or sibling is a ComponentRef, and
   * a route parent is the route reference the executor resolves by full path and occurrence. The
   * source target adapter checked that reference's source hash and table membership against this
   * same basis (`verifyInstanceUpdatePlacements`), as a create's.
   */
  function updatePlacement(
    placement: SourceTargetTemplatePlacementV1,
    what = "an assembly update",
    /** A batch create's JSX parent or sibling address as the node handle the adapter resolved it to (`ApplicationBatchV1.handles`). */
    handleOf?: (address: AuthoredSiteAddress) => Required<NfNodeHandleV1>,
  ): ProgramTemplatePlacementRequestV1 {
    const addressed = (value: unknown) =>
      typeof value === "object" && value !== null && Object.hasOwn(value, "rosterId");
    switch (placement.kind) {
      case "route": {
        const parent = placement.parent;
        return {
          kind: "route",
          ...(placement.path === undefined ? {} : { path: placement.path }),
          export: "named",
          ...(placement.routePath === undefined ? {} : { routePath: placement.routePath }),
          ...(parent === undefined
            ? {}
            : {
                parent: {
                  kind: "route",
                  path: parent.path,
                  fullPath: parent.fullPath,
                  occurrence: parent.occurrence,
                },
              }),
        };
      }
      case "new-module":
        return { kind: "module", path: placement.path, export: "named" };
      case "existing-module": {
        const at = placement.placement;
        if (at.kind !== "start" && addressed(at.target))
          throw new TemplateFillRequestError(
            `${what} places by ModuleRef and declaration name, not by address`,
          );
        return {
          kind: "declaration",
          path: placement.module.path,
          placement: at as NfPlacementV1,
          export: "none",
        };
      }
      case "jsx": {
        const parent = placement.parent as unknown;
        const at = placement.placement;
        if (handleOf !== undefined) {
          const node = addressed(parent)
            ? handleOf(parent as AuthoredSiteAddress)
            : (parent as SourceTargetComponentRefV1);
          return {
            kind: "jsx",
            path: node.path,
            parent: node,
            placement:
              "sibling" in at
                ? { kind: at.kind, sibling: handleOf(at.sibling) }
                : { kind: at.kind },
          };
        }
        if (addressed(parent) || "sibling" in at)
          throw new TemplateFillRequestError(
            `${what} places in JSX by ComponentRef, first or last`,
          );
        const component = parent as {
          readonly kind: "component";
          readonly path: string;
          readonly name: string;
        };
        return {
          kind: "jsx",
          path: component.path,
          parent: component,
          placement: { kind: at.kind as "first" | "last" },
        };
      }
    }
  }

  async function applyInstanceUpdate(
    request: SourceTemplateBasisV1 & { readonly query: CatalogInstanceUpdateQueryV1 },
    acceptedNorm?: NormProject,
  ): Promise<CatalogInstanceUpdateAppliedV1> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const basis = await begin(request, acceptedNorm);
      if (basis.kind === "refused") return basis;
      if (basis.unsaved !== null || (basis.project === undefined && basis.expectedHead === null)) {
        return refusedWith(
          basis.retained.selector,
          userDiagnostic(
            "KST_DRAFT_TURN_WRITE_REFUSED",
            "Catalog updates require a saved, clean target",
            "edit-draft-with-source-tools",
            {
              tool: "application_write",
            },
          ),
        );
      }
      const query = coreUpdate(request.query, basis);
      if ("diagnostic" in query) return refusedWith(basis.retained.selector, query.diagnostic);
      const asking = askingVerdicts();
      const history = historyOf(basis);
      let session = instanceCore(basis, asking.at, history);
      let plan = await session.core.plan(query);
      if (plan.kind !== "planned")
        return plan.kind === "refused"
          ? { kind: "refused", selector: basis.retained.selector, diagnostics: plan.diagnostics }
          : refusedWith(
              basis.retained.selector,
              userDiagnostic(
                "KST_SOURCE_REQUEST_INVALID",
                "An update must produce a catalog plan",
                "fix-source-request",
                { reason: "request-shape" },
              ),
            );
      if (asking.asked.length > 0) {
        const answered = await answeredVerdicts(asking.asked);
        if (answered !== undefined) {
          session = instanceCore(basis, answered, history);
          plan = await session.core.plan(query);
        }
      }
      if (plan.kind !== "planned")
        return plan.kind === "refused"
          ? { kind: "refused", selector: basis.retained.selector, diagnostics: plan.diagnostics }
          : refusedWith(
              basis.retained.selector,
              userDiagnostic(
                "KST_SOURCE_REQUEST_INVALID",
                "An update must produce a catalog plan",
                "fix-source-request",
                { reason: "request-shape" },
              ),
            );
      // The authority reopens its exact basis before applying the host-held structural batch.
      const current = await begin(request, acceptedNorm);
      if (current.kind === "refused") return current;
      if (
        canonicalJson([
          current.retained.selector,
          current.current.schema,
          current.retained.normalized.files.map((file) => [
            file.path,
            file.nf.id,
            file.sourceComments?.sourceFingerprint,
          ]),
        ]) !==
        canonicalJson([
          basis.retained.selector,
          basis.current.schema,
          basis.retained.normalized.files.map((file) => [
            file.path,
            file.nf.id,
            file.sourceComments?.sourceFingerprint,
          ]),
        ])
      ) {
        if (attempt === 0) continue;
        return refusedWith(
          current.retained.selector,
          userDiagnostic(
            "KST_SOURCE_TARGET_STALE",
            "Catalog update basis moved",
            "reread-source-basis",
            {
              reason: "expected-hash",
            },
          ),
        );
      }
      const executed =
        basis.project !== undefined
          ? executeProjectNfOperationsOnV1(
              current.retained,
              plan.operations!,
              projectOperandRecords(),
              entryModule,
              reprint,
              routingOf(basis),
            )
          : await executeProgramNfOperationsV1(
              programPorts(),
              {
                programId: basis.programId!,
                expectedHead: basis.expectedHead!,
                operations: plan.operations!,
              },
              { selector: current.retained.selector },
            );
      if (executed.kind !== "executed") return executed;
      const previous = executed.retained.normalized.files.map((file) => {
        const source = authenticatedAuthoredSourceTextOf(file);
        if (typeof source !== "string")
          throw new TypeError(`Catalog basis ${file.path} has no authenticated source`);
        return { path: file.path, source };
      });
      const catalogEvidence = issueCatalogSourceEvidenceV1({
        previous,
        outcome: executed.outcome,
        correspondence: plan.sourceRelation!,
      });
      const projectTemplates = [...session.tables.values()]
        .filter((table) => libraryIdentity()(table) === undefined)
        .map(
          (table) =>
            `${preparedFrom.get(table)!}\0${table.template.export}\0${table.template.declarationId}\0${basis.profile}`,
        );
      const unqualified = projectTemplates.some((key) => !qualifiedProjectTemplates.has(key));
      return {
        kind: "applied",
        executed,
        files: executed.files,
        catalogEvidence,
        modules: nfExecutedModuleChangesV1(executed),
        covered: executed.outcome.verification === "trusted",
        unqualified,
        projectTemplates,
        ...(plan.dropped === undefined ? {} : { dropped: plan.dropped }),
      };
    }
    throw new TypeError("Catalog replan loop exhausted");
  }

  async function prepareInstanceUpdate(
    request: ProgramTemplateBasisV1 & { readonly query: CatalogInstanceUpdateQueryV1 },
  ): Promise<CatalogInstanceUpdatePreparationV1> {
    const result = await applyInstanceUpdate(request);
    if (result.kind !== "applied") return result;
    if (request.expectedHead === null)
      throw new TypeError("Catalog updates need an existing saved head");
    const covered = result.unqualified
      ? undefined
      : programCoveredNfV1({
          selector: result.executed.retained.selector,
          retained: result.executed.retained.normalized,
          outcome: result.executed.outcome,
        });
    await writeProgramRecords(request.programId, result.executed);
    const prepared = await programPorts().prepareSubmission({
      programId: request.programId,
      expectedHead: request.expectedHead,
      files: result.files,
      catalogEvidence: result.catalogEvidence,
      ...(covered === undefined ? {} : { covered }),
    });
    if (prepared.kind !== "prepared") return prepared;
    preparedTemplates.set(prepared.prepared, result.projectTemplates);
    return {
      kind: "prepared",
      prepared: prepared.prepared,
      covered: result.covered,
      unqualified: result.unqualified,
      modules: nfExecutedModuleChangesV1(result.executed),
      ...(result.dropped === undefined ? {} : { dropped: result.dropped }),
    };
  }

  /**
   * The element reads of a basis: what the target may write, what runs each module, and the render
   * scopes of its NF, derived on first use. The entry is a project's default-exported component of
   * its entry module, or a program's one default-exported component.
   */
  function elementReads(
    basis: FillBasis,
    files: readonly NormFile[] = basis.retained.normalized.files,
  ) {
    const program = new Set(
      basis.project !== undefined ? [] : basis.retained.modules.map((module) => module.path),
    );
    type Executor =
      | { readonly kind: "executor"; readonly executor: ModuleExecutor }
      | Extract<CatalogInstanceResultV1, { readonly kind: "refused" }>;
    const executors = new Map<string, Executor>();
    return {
      files,
      writable: (path: string): boolean =>
        basis.project !== undefined
          ? projectNfWritablePathV1(path)
          : program.has(path) && programWritablePathV1(basis.programId!, path),
      /**
       * What runs a module of `files` on the client, as admission selects it: a project module's own
       * directive, else the project default; a program module is interpreted. A project module with both
       * executor directives has none: admission's refusal (KST_EXECUTION_PROFILE_UNSUPPORTED).
       */
      executor: (path: string): Executor => {
        if (basis.project === undefined) return { kind: "executor", executor: "interpreter" };
        const known = executors.get(path);
        if (known !== undefined) return known;
        const nf = files.find((file) => file.path === path)?.nf;
        if (nf === undefined || basis.accepted === undefined)
          throw new TypeError(`project module ${path} has no execution selection`);
        const read = executionDirectivesOfModuleV1(nf, path);
        const selected = resolveModuleExecutionSelection({
          sourceOwner: "project",
          defaults: basis.accepted.admissionConfiguration,
          directives: read.directives,
        });
        let found: Executor;
        // Element and declaration facts describe client code (the classifier's start-value note): the client executor.
        if (selected.ok) found = { kind: "executor", executor: selected.selection.client };
        else {
          const diagnostics = read.diagnostics
            .filter((row) => row.reason === selected.reason)
            .map((row) => {
              const diagnostic = programDiagnosticOfNfV1(row);
              return {
                ...diagnostic,
                repair: { ...diagnostic.repair, params: diagnostic.repair.params ?? {} },
              };
            });
          if (diagnostics.length === 0)
            throw new TypeError(
              `project module ${path} has no execution selection and no directive diagnostic: ${selected.reason}`,
            );
          found = { kind: "refused", diagnostics };
        }
        executors.set(path, found);
        return found;
      },
      renderScope: basisRenderScopesV1(renderScopeBasis(basis), files),
    };
  }

  /** `basis` as render scopes read it. */
  function renderScopeBasis(basis: FillBasis): RenderScopeBasisV1 {
    const routing = routingOf(basis);
    return {
      retained: basis.retained,
      catalogValues: () => {
        if (ports.templates === undefined)
          throw new TypeError("this program service has no template ports");
        return ports.templates.catalogValues();
      },
      target:
        basis.project !== undefined
          ? { kind: "project", entryModule, ...(routing === undefined ? {} : { routing }) }
          : { kind: "program", programId: basis.programId! },
    };
  }

  /**
   * A batch on the saved, clean basis. The catalog core plans every entry
   * as steps of one batch, which the executor applies once: it owns each operation's own
   * refusals. Area and member entries lower against `batch.facts` (`lowerApplicationWriteV1`), and
   * removals read its edges. Every operation is held to its entry's write paths, the operations
   * from its `at` to the next changed entry's: an area entry's to any canonical project module
   * outside `karst-programs/`, the others' to `projectNfWritablePathV1`; the
   * executor runs under their union. An executor refusal names the entry owning its operation. An `nf-edit` entry's guards read the accepted source, as
   * its single operation's do (KST_EDIT_INSIDE_TEMPLATE_INSTANCE, KST_FIELD_ADD_INSIDE_TEMPLATE_INSTANCE); so are the declarations a move to another
   * module carries along or exports. Its render scope (KST_EDIT_SCOPE_AMBIGUOUS) is read from the executor's
   * outcome, at the node its result names where the batch left it, since another entry can add a
   * use of its component or shift its place: an element operation's element, a moved element's
   * destination, a replaced value. A removed element is removed; its place is read on the basis,
   * and so is a moved element's source. A target with no node left was removed, replaced, or
   * carried to another module by another entry (KST_BATCH_CONFLICT, `catalogChangeSetLostEntryV1`). Area
   * entries take none of these guards: tagging an instance root leaves the instance clean.
   * The batch is `trusted` only without an element or collection operation, so a batch
   * that holds one is not covered; catalog evidence is issued whenever a catalog entry, an update or
   * a removal, changed a module. A removal entry reports its removal rows.
   */
  async function applyBatch(
    request: SourceTemplateBasisV1 & {
      readonly batch: ApplicationBatchV1;
      readonly chain?: ApplicationBatchChainV1;
    },
    acceptedNorm?: NormProject,
  ): Promise<SourceBatchAppliedV1> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const basis = await begin(request, acceptedNorm);
      if (basis.kind === "refused") return basis;
      const result = await batchOn(
        basis,
        request.batch,
        async (operations, writable, typeOf, printed) => {
          // The authority reopens its exact basis before applying the host-held structural batch.
          const current = await begin(request, acceptedNorm);
          if (current.kind === "refused") return current;
          if (
            canonicalJson([
              current.retained.selector,
              current.current.schema,
              current.retained.normalized.files.map((file) => [
                file.path,
                file.nf.id,
                file.sourceComments?.sourceFingerprint,
              ]),
            ]) !==
            canonicalJson([
              basis.retained.selector,
              basis.current.schema,
              basis.retained.normalized.files.map((file) => [
                file.path,
                file.nf.id,
                file.sourceComments?.sourceFingerprint,
              ]),
            ])
          ) {
            return attempt === 0
              ? "moved"
              : refusedWith(
                  current.retained.selector,
                  userDiagnostic(
                    "KST_SOURCE_TARGET_STALE",
                    "Batch basis moved",
                    "reread-source-basis",
                    {
                      reason: "expected-hash",
                    },
                  ),
                );
          }
          // The basis's type lookup serves the reopened basis, which holds the same NF. The plan's
          // printed run applied to the basis's files: the authority takes it when the reopened basis
          // holds those same files and it applied the same operations and options.
          return basis.project !== undefined
            ? executeProjectNfOperationsOnV1(
                current.retained,
                operations,
                projectOperandRecords(),
                entryModule,
                reprint,
                routingOf(basis),
                writable,
                typeOf,
                printed,
              )
            : await executeProgramNfOperationsV1(
                programPorts(),
                { programId: basis.programId!, expectedHead: basis.expectedHead!, operations },
                { selector: current.retained.selector },
              );
        },
        request.chain,
      );
      if (result !== "moved") return result;
    }
    throw new TypeError("Batch replan loop exhausted");
  }

  /**
   * `basis` as the candidate `files` declare it, for a create planned after other entries of a
   * batch: their modules, sites, names and instance markers, and the schema
   * the accepted source declares with every module the entries changed, added or removed.
   */
  function stageBasis(basis: FillBasis, files: readonly NormFile[]): FillBasis {
    if (files === basis.retained.normalized.files) return basis;
    const before = new Map(basis.retained.normalized.files.map((file) => [file.path, file.nf.id]));
    const after = new Set(files.map((file) => file.path));
    const changed = new Set([
      ...files.filter((file) => before.get(file.path) !== file.nf.id).map((file) => file.path),
      ...[...before.keys()].filter((path) => !after.has(path)),
    ]);
    const schema: ProgramNfSourceV1 = {
      ...basis.schema,
      normalized: {
        ...basis.schema.normalized,
        files: [
          ...basis.schema.normalized.files.filter((file) => !changed.has(file.path)),
          ...files.filter((file) => changed.has(file.path)),
        ],
      },
    };
    const current = occurrenceFrom(schema);
    return {
      ...basis,
      staged: changed,
      before: basis.before ?? basis.retained.normalized.files,
      schema,
      current,
      retained: { ...basis.retained, normalized: { ...basis.retained.normalized, files } },
      sources: {
        ...current.schema,
        routeLinks: nfRouteLinkPathsV1(files, routingOf(basis)),
        routeLinkLabel: pageLinkLabelsV1(files, routingOf(basis)),
        paramRoutes: nfRouteParamPathsV1(files, routingOf(basis)),
      },
    };
  }

  /**
   * `applyBatch` at a begun basis: the one path a save and a check (`catalog().check`) run.
   * `execute` applies the planned batch under `writable`, the union of its entries' write paths
   * (a program's executor owns its own); `moved` asks the caller to begin again.
   *
   * Entries that change or tag what an earlier create makes fold into it first
   * (`foldApplicationBatchV1`). A create plans, as a fill set entry does (`planSet`), on the
   * candidate the entries before it leave (`stageBasis`), its references named from what the creates
   * before it made; an update's references are named so when it plans. Checker queries are asked
   * at each fill's stage; a plan pauses after the entry, or the page links, that asks a new one,
   * and the batch is planned again with the answers until no new query is asked. A create
   * with an `area` tags its root, or its assembly module, after its code. A create's result
   * names what it made; a folded entry reports its create's `changed`.
   *
   * `chain`, a project call's: its tip, a plan of this batch's first entries as folded on this
   * basis, is continued when no later entry is an area entry, a create with an area or a removal
   * (`catalog.batch.chain` marks `extended`, else `moved` or `not-appendable`); only the later
   * entries plan, with the tip's records and verdicts. A planned batch replaces the tip. Under
   * `KARST_REUSE_ASSERT=assert` a continued plan must equal its plan from the basis.
   */
  async function batchOn(
    basis: FillBasis,
    batch: ApplicationBatchV1,
    execute: (
      operations: readonly NfOperationV1[],
      writable: (path: string) => boolean,
      typeOf: NfTypeLookupV1 | undefined,
      /** The plan's printed run of `operations` (`CatalogBatchResultV1`), when it has one. */
      printed: NfOperationsRunV1 | undefined,
    ) => Promise<
      | ProgramNfExecutedV1
      | Extract<ProgramNfOperationsResultV1, { readonly kind: "refused" }>
      | "moved"
    >,
    chain?: ApplicationBatchChainV1,
  ): Promise<SourceBatchAppliedV1 | "moved"> {
    if (basis.unsaved !== null || (basis.project === undefined && basis.expectedHead === null)) {
      return refusedWith(
        basis.retained.selector,
        userDiagnostic(
          "KST_DRAFT_TURN_WRITE_REFUSED",
          "A batch requires a saved, clean target",
          "edit-draft-with-source-tools",
          { tool: "application_write" },
        ),
      );
    }
    const refusedAt = (
      diagnostics: readonly ProgramDiagnostic[],
      entries: readonly number[],
    ): SourceBatchAppliedV1 => ({
      kind: "refused",
      selector: basis.retained.selector,
      diagnostics,
      entries,
    });
    const requested = batch.entries;
    const folding = foldApplicationBatchV1(requested, (name) => {
      const record = blueprints().find((row) => row.name === name);
      return record === undefined ? undefined : Object.keys(record.parts);
    });
    if (folding.kind === "refused")
      return refusedAt(folding.diagnostics as readonly ProgramDiagnostic[], [folding.index]);
    const planned = folding.entries;
    /** The create each folded entry joined. */
    const folded = new Map(
      planned.flatMap((row, index) => (row.kind === "folded" ? [[index, row.into] as const] : [])),
    );
    const supported = applicationSupportedEntriesV1(
      requested,
      basis.project !== undefined ? "project" : "program",
    );
    // Its refusals are coded with a repair and JSON params, as a program diagnostic is.
    if (supported.kind === "refused")
      return refusedAt(supported.diagnostics as readonly ProgramDiagnostic[], [supported.index]);
    const entryAt = (index: number) => planned[index] as ApplicationOperationV1;
    // An earlier entry naming the slug a later `area.delete` deletes, in a create's or folded area, a tag, or a record (`deleted-area`);
    // or a member entry whose target the basis has in that area, by a tag site or membership: the delete plans from the basis, so it would
    // still delete that code, or remove the tag the member entry wrote.
    /** Whether member entry `row`'s basis target is in area `slug`: its node's membership or tag, or a tag or member of its module. */
    const inArea = (row: ApplicationOperationV1, slug: string): boolean => {
      const facts = batch.facts!;
      const target = row as { readonly node?: unknown; readonly module?: unknown };
      if (typeof target.node === "string") {
        return (
          facts.membership[target.node]?.area === slug ||
          facts.sites.some(
            (site) =>
              site.nodes.includes(target.node as ApplicationNodeIdV1) && site.slugs.includes(slug),
          )
        );
      }
      const path = typeof target.module === "string" ? facts.modules[target.module] : undefined;
      return (
        path !== undefined &&
        (facts.sites.some((site) => site.path === path && site.slugs.includes(slug)) ||
          Object.entries(facts.declarations).some(
            ([id, at]) => at.path === path && facts.membership[id]?.area === slug,
          ))
      );
    };
    for (const [index, entry] of planned.entries()) {
      if (entry.kind !== "area.delete") continue;
      const names = planned.slice(0, index).map((row) => {
        const fields = row as {
          readonly area?: unknown;
          readonly parent?: unknown;
          readonly slug?: unknown;
        };
        if (row.kind === "folded") return undefined;
        if (
          [
            fields.area,
            fields.parent,
            ...(row.kind === "area.create" || row.kind === "area.update" ? [fields.slug] : []),
          ].includes(entry.area)
        )
          return "slug";
        return (row.kind === "member.tag" ||
          row.kind === "member.move" ||
          row.kind === "member.untag") &&
          inArea(row, entry.area)
          ? "member"
          : undefined;
      });
      const earlier = names.findIndex((row) => row !== undefined);
      const member = names[earlier] === "member";
      if (earlier >= 0) {
        return refusedAt(
          [
            userDiagnostic(
              "KST_BATCH_CONFLICT",
              member
                ? `Entry ${earlier} retags code of area ${entry.area}, which entry ${index} deletes from the basis; untag or move it in an earlier write, or leave one of them out`
                : `Entries ${earlier} and ${index} both name area ${entry.area}, which entry ${index} deletes; give the earlier entry in a later write, or leave one of them out`,
              "fix-batch-conflict",
              { reason: "deleted-area", entries: [earlier, index], area: entry.area },
            ),
          ],
          [earlier, index],
        );
      }
    }
    // Area and member entries lower together, each against the state the ones before it leave; a create's area joins them
    // where the entry that gave it stands, its own or a member entry folded into it.
    /** The entry that gave create `index` its area. */
    const areaSource = (index: number) => folding.sources.get(index)?.area ?? index;
    const areaEntries: {
      readonly index: number;
      readonly operation: ApplicationAreaWriteOperationV1 | ApplicationCreateAreaV1;
    }[] = planned
      .flatMap((operation, index) =>
        operation.kind === "folded"
          ? []
          : isApplicationAreaWriteV1(operation)
            ? [
                {
                  index,
                  operation: operation as ApplicationAreaWriteOperationV1 | ApplicationCreateAreaV1,
                },
              ]
            : isApplicationCreateV1(operation) && operation.area !== undefined
              ? [{ index, operation: { kind: "create" as const, area: operation.area as string } }]
              : [],
      )
      .sort(
        (left, right) =>
          (left.operation.kind === "create" ? areaSource(left.index) : left.index) -
          (right.operation.kind === "create" ? areaSource(right.index) : right.index),
      );
    let lowered: Extract<ApplicationWriteLoweringV1, { readonly kind: "lowered" }> | undefined;
    if (areaEntries.length > 0) {
      if (batch.facts === undefined)
        throw new TypeError(
          "A batch with area entries plans with the projection facts of its basis",
        );
      const lowering = lowerApplicationWriteV1(
        batch.facts,
        basis.retained.normalized.files,
        areaEntries,
      );
      if (lowering.kind === "refused") {
        const index = lowering.diagnostics[0]?.repair?.params?.index;
        return refusedAt(
          lowering.diagnostics as readonly ProgramDiagnostic[],
          typeof index === "number" ? [index] : [],
        );
      }
      lowered = lowering;
    }
    const areaOf = new Map(
      lowered === undefined
        ? []
        : areaEntries.map(({ index }, at) => [index, lowered!.lowered[at]!]),
    );

    /** What each create made, by its entry, filled in as the planner plans it. */
    const made = new Map<number, Made>();
    /** The entry a create's refusal names: its own, or the folded entry whose content it refuses. */
    const refusalOwner = new Map<number, number>();
    /** Whether each create's slots are covered, and the project templates it fills, by its entry. */
    const createdCovered = new Map<number, boolean>();
    const createdTemplates = new Map<number, readonly string[]>();
    const resultModules = await resultModulesOf(planned.filter(isApplicationCreateV1));
    /** Entry `index`'s reference `ref` at `field`: the collection or the root it names, or KST_APPLICATION_REFERENCE_UNRESOLVED thrown. */
    const named = (
      ref: ApplicationRefV1,
      field: string,
      index: number,
      wants: "collection" | "root",
    ): string | CreatedRoot => {
      const refuse = (reason: "kind" | "part", message: string): never => {
        throw new BatchRefusal(
          applicationRefDiagnosticV1(reason, message, index, field, ref) as ProgramDiagnostic,
          index,
        );
      };
      const row = made.get(ref.ref);
      if (row === undefined)
        return refuse(
          "kind",
          `${field} names entry ${ref.ref}, which creates no ${wants === "root" ? "template instance" : "collection"}`,
        );
      let target: { readonly root?: CreatedRoot; readonly collection?: string };
      if (row.kind === "assembly") {
        if (ref.part === undefined)
          return refuse(
            "kind",
            `${field} names the assembly entry ${ref.ref} creates; name one of its parts with part`,
          );
        const part = row.parts.get(ref.part);
        if (part === undefined)
          return refuse(
            "part",
            `${field} names part ${ref.part} of entry ${ref.ref}, which is ${row.borrowed.has(ref.part) ? "borrowed" : "off"} and creates nothing`,
          );
        target = part;
      } else target = row;
      // A collection create's declaration is no component to place into, nor a module to place beside.
      const found =
        wants === "root"
          ? row.kind === "collection"
            ? undefined
            : target.root
          : target.collection;
      return (
        found ??
        refuse(
          "kind",
          wants === "root"
            ? `${field} names entry ${ref.ref}, which creates no template instance`
            : `${field} names entry ${ref.ref}, whose template declares no collection`,
        )
      );
    };
    const collectionNamed = (ref: ApplicationRefV1, field: string, index: number) =>
      named(ref, field, index, "collection") as string;
    /** `fills` of `table` with each reference named: a collection slot's by its collection, at any depth. */
    const namedFills = (
      fills: Readonly<Record<string, unknown>>,
      table: TemplateSlotTable,
      field: (slot: string) => { readonly at: string; readonly index: number },
      retained: ProgramNfSourceV1,
    ): Readonly<Record<string, ProgramTemplateFillValueV1>> =>
      Object.fromEntries(
        Object.entries(fills).map(([slot, value]) => {
          const { at, index } = field(slot);
          if (isApplicationRefV1(value)) {
            if (table.slots.find((row) => row.id === slot)?.source !== "schema-collections") {
              throw new BatchRefusal(
                applicationRefDiagnosticV1(
                  "kind",
                  `${at} is not a collection slot; a reference names a collection only there`,
                  index,
                  at,
                  value,
                ) as ProgramDiagnostic,
                index,
              );
            }
            return [slot, { kind: "literal", value: collectionNamed(value, at, index) }];
          }
          const row = value as ProgramTemplateFillValueV1;
          const child = (
            item: {
              readonly template?: ProgramTemplateRefV1;
              readonly fills: Readonly<Record<string, unknown>>;
            },
            itemAt: string,
          ) => {
            const inner =
              item.template === undefined ? undefined : tableOf(item.template, retained);
            return inner === undefined || !("slots" in inner)
              ? item
              : {
                  ...item,
                  fills: namedFills(
                    item.fills,
                    inner,
                    (child) => ({ at: `${itemAt}.fills.${child}`, index }),
                    retained,
                  ),
                };
          };
          if (row.kind === "child-template") return [slot, child(row as never, at)];
          if (row.kind === "child-list")
            return [
              slot,
              {
                ...row,
                items: row.items.map((item, position) =>
                  child(item as never, `${at}.items[${position}]`),
                ),
              },
            ];
          return [slot, row];
        }),
      ) as Readonly<Record<string, ProgramTemplateFillValueV1>>;
    /** The collections the named `fills` of `table` name in their collection slots, at any depth of their child templates. */
    const fillCollections = (
      fills: Readonly<Record<string, unknown>>,
      table: TemplateSlotTable,
      retained: ProgramNfSourceV1,
    ): string[] =>
      Object.entries(fills).flatMap(([slot, value]) => {
        type Child = {
          readonly template?: ProgramTemplateRefV1;
          readonly fills?: Readonly<Record<string, unknown>>;
        };
        const row = value as Child & {
          readonly kind?: string;
          readonly value?: unknown;
          readonly items?: readonly Child[];
        };
        if (table.slots.find((at) => at.id === slot)?.source === "schema-collections")
          return row.kind === "literal" && typeof row.value === "string" ? [row.value] : [];
        const child = (item: Child) => {
          const inner = item.template === undefined ? undefined : tableOf(item.template, retained);
          return inner === undefined || !("slots" in inner)
            ? []
            : fillCollections(item.fills ?? {}, inner, retained);
        };
        return row.kind === "child-template"
          ? child(row)
          : row.kind === "child-list"
            ? (row.items ?? []).flatMap(child)
            : [];
      });
    /**
     * The area a collection named `name` carries for the create at `index`, read from the batch's own source: the area of
     * the earlier create that made it (an assembly's for its part), else its area in `files`, the candidate the entries
     * before the create leave, by the explicit rules (`applicationCollectionAreaV1`). Undefined: none, or not read.
     */
    const collectionArea = (
      name: string,
      index: number,
      files: readonly NormFile[],
    ): string | undefined => {
      for (const [at, row] of made) {
        const names =
          row.kind === "assembly"
            ? [...row.parts.values()].map((part) => part.collection)
            : row.kind === "collection" && row.reused === true
              ? []
              : [row.collection];
        if (at < index && names.includes(name)) return lowered?.creates.get(at);
      }
      for (const file of files) {
        const statement = moduleStatements(file.nf).findIndex(
          (node) => collectionStatementFromNode(node)?.name === name,
        );
        if (statement >= 0) return applicationCollectionAreaV1(files, file, statement);
      }
      return undefined;
    };
    /**
     * The area `instance.create` `index` without `area` copies (P8): the one area every collection `request`'s fills name
     * carries (`collectionArea`). None when they name no collection, when one is untagged or two differ, or when an
     * `area.delete` of the batch deletes that area. Never its JSX parent's, and never one the projection infers.
     */
    const copiedArea = (
      index: number,
      request: ProgramTemplateFillV1,
      stage: FillBasis,
      files: readonly NormFile[],
    ): string | undefined => {
      const table = tableOf(request.template, stage.retained);
      if (!("slots" in table)) return undefined;
      const areas = new Set(
        [...new Set(fillCollections(request.fills, table, stage.retained))].map((name) =>
          collectionArea(name, index, files),
        ),
      );
      const [area] = areas;
      return areas.size === 1 &&
        area !== undefined &&
        !planned.some((row) => row.kind === "area.delete" && row.area === area)
        ? area
        : undefined;
    };
    /** A tool placement with its reference named: the created root it goes into, as a ComponentRef, or that root's module. */
    const namedPlacement = (
      placement: SourceTargetTemplatePlacementV1<ApplicationRefV1>,
      at: string,
      index: number,
    ): SourceTargetTemplatePlacementV1 => {
      if (placement.kind === "jsx" && isApplicationRefV1(placement.parent)) {
        const root = named(placement.parent, `${at}.parent`, index, "root") as CreatedRoot;
        return {
          ...placement,
          parent: { kind: "component", path: root.path, name: root.name },
        } as SourceTargetTemplatePlacementV1;
      }
      if (placement.kind === "existing-module" && isApplicationRefV1(placement.module)) {
        const root = named(placement.module, `${at}.module`, index, "root") as CreatedRoot;
        return {
          ...placement,
          module: { kind: "module", path: root.path },
        } as SourceTargetTemplatePlacementV1;
      }
      return placement as SourceTargetTemplatePlacementV1;
    };
    /**
     * A create's JSX placement address at `at` as the node handle it resolved to at the basis. An
     * earlier entry that changed its module leaves that handle naming the basis, so it refuses.
     */
    const handleIn =
      (stage: FillBasis, at: string, index: number) =>
      (address: AuthoredSiteAddress): Required<NfNodeHandleV1> => {
        const key = formatAuthoredSiteHandle(address);
        const handle = batch.handles?.[key];
        if (handle === undefined)
          throw new TypeError("A batch create's placement address has no resolved handle");
        const id = (files: readonly NormFile[]) =>
          files.find((file) => file.path === handle.path)?.nf.id;
        if (id(stage.retained.normalized.files) !== id(basis.retained.normalized.files))
          throw new BatchRefusal(
            userDiagnostic(
              "KST_SOURCE_REQUEST_INVALID",
              `${at} addresses an element of ${handle.path}, which an earlier entry of this batch changes; ` +
                "place it in a later write, or by ComponentRef",
              "fix-source-request",
              { component: "application_write", reason: "request-shape", index, field: at },
            ),
            index,
          );
        return handle;
      };
    /**
     * The title a `collection.create` (entry `index`) of `name` takes from the first
     * `assembly.create` after it in the write whose blueprint fills a `Collection` part's name and
     * title from parameters naming `name` and one of `fields` (a CRUD's `collection` and
     * `titleField`): that create borrows the collection and never changes it, so without this its
     * records stay untitled (KST_BORROWED_COLLECTION_TITLE_KEPT).
     */
    const borrowerTitle = (
      index: number,
      name: string,
      fields: readonly { readonly name: string; readonly [member: string]: JsonValue }[],
    ): string | undefined => {
      for (const row of planned.slice(index + 1)) {
        if (row.kind !== "assembly.create") continue;
        const record = blueprints().find((candidate) => candidate.name === row.blueprint);
        for (const part of Object.values(record?.parts ?? {})) {
          const { name: named, title: titled } = part.fills;
          if (part.template !== "Collection" || named === undefined || titled === undefined)
            continue;
          if (!("param" in named) || !("param" in titled) || row.params[named.param] !== name)
            continue;
          const title = row.params[titled.param];
          const kinds = (record!.params[titled.param] as { readonly kinds?: readonly string[] })
            .kinds;
          // A field the parameter takes; a multiple enum titles nothing.
          const field = fields.find((candidate) => candidate.name === title);
          if (
            typeof title === "string" &&
            field !== undefined &&
            (kinds === undefined || kinds.includes(field.type as string)) &&
            field.multiple !== true
          )
            return title;
        }
      }
      return undefined;
    };
    /** Entry `index`'s create as a fill set entry, its references named, against `stage`. */
    const setEntry = (
      index: number,
      entry: ApplicationCreateEntryV1,
      stage: FillBasis,
    ): ProgramTemplateSetEntryV1 => {
      const sources = folding.sources.get(index)!;
      const at = (from: number | undefined) => `operations[${from ?? index}]`;
      if (entry.kind === "collection.create") {
        const fields = entry.fields.map((row, position) => {
          const target = row.collection;
          if (!isApplicationRefV1(target)) return row;
          // A field folded from a field add is named at its place in that entry.
          const from = sources.fields.get(row.name) ?? { index, position };
          return {
            ...row,
            collection: collectionNamed(
              target,
              `${at(from.index)}.fields[${from.position}].collection`,
              from.index,
            ),
          };
        });
        const taken = new Set([
          ...stage.retained.normalized.files.map((file) => file.path),
          ...stage.retained.modules.map((module) => module.path),
        ]);
        const title = borrowerTitle(index, entry.name, fields);
        return {
          template: { library: "Collection" },
          name: entry.name,
          fills: {
            name: { kind: "literal", value: entry.name },
            ...(title === undefined ? {} : { title: { kind: "literal", value: title } }),
            fields: {
              kind: "literal",
              value: Object.fromEntries(
                fields.map(({ name, ...descriptor }) => [name, descriptor]),
              ) as never,
            },
          },
          placement: {
            kind: "module",
            export: "named",
            path:
              entry.path ??
              generatedModulePathV1(COLLECTION_MODULE_DIRECTORY_V1, entry.name, "ts", taken),
          },
        };
      }
      if (entry.kind === "instance.create") {
        const table = tableOf(entry.template, stage.retained);
        if (!("slots" in table)) throw new BatchRefusal(table, index);
        const fills = namedFills(
          entry.fills,
          table,
          (slot) => {
            const from = sources.slots.get(slot) ?? index;
            return {
              at: `${at(from)}.${from === index ? "fills" : "changes.fills"}.${slot}`,
              index: from,
            };
          },
          stage.retained,
        );
        return {
          template: entry.template,
          fills,
          placement: updatePlacement(
            namedPlacement(entry.placement, `${at(index)}.placement`, index),
            "a batch create",
            handleIn(stage, `${at(index)}.placement`, index),
          ),
          ...(entry.name === undefined ? {} : { name: entry.name }),
        };
      }
      const placements = Object.fromEntries(
        Object.entries(entry.placements ?? {}).map(([part, placement]) => {
          const from = sources.placements.get(part) ?? index;
          const where = `${at(from)}.${from === index ? "placements" : "changes.placements"}.${part}`;
          try {
            return [
              part,
              updatePlacement(
                namedPlacement(placement, where, from),
                "a batch create",
                handleIn(stage, where, from),
              ),
            ];
          } catch (error) {
            // A placement the create refuses belongs to the entry that gave it.
            if (!(error instanceof TemplateFillRequestError)) throw error;
            throw new BatchRefusal(
              userDiagnostic(
                "KST_SOURCE_REQUEST_INVALID",
                `${where}: ${error.message}`,
                "fix-source-request",
                {
                  component: "application_write",
                  reason: "request-shape",
                  index: from,
                },
              ),
              from,
            );
          }
        }),
      );
      return {
        blueprint: entry.blueprint,
        params: entry.params,
        ...(entry.placements === undefined ? {} : { placements }),
      };
    };
    /** The entry a refusal of create `index` belongs to: the folded entry that gave the slot, parameter, field or area it names. */
    const ownerOf = (
      index: number,
      diagnostics: readonly {
        readonly repair: { readonly params?: Readonly<Record<string, unknown>> };
      }[],
    ): number => {
      const sources = folding.sources.get(index)!;
      const params = diagnostics[0]?.repair.params ?? {};
      const top = typeof params.slot === "string" ? params.slot.split(/[/[]/u)[0]! : undefined;
      return (
        (top === undefined ? undefined : sources.slots.get(top)) ??
        (typeof params.param === "string" ? sources.params.get(params.param) : undefined) ??
        (typeof params.part === "string" ? sources.placements.get(params.part) : undefined) ??
        (typeof params.field === "string" ? sources.fields.get(params.field)?.index : undefined) ??
        index
      );
    };
    /** Whether collection `name` exists when create `index` plans: the basis holds it or an earlier entry creates it. */
    const existsBefore = (index: number, name: string) =>
      Object.hasOwn(basis.current.schema.collections, name) ||
      requested.slice(0, index).some((other) => batchCreatedCollection(other)?.name === name);
    /** The first entry of the batch other than `index` that creates collection `name`. */
    const creatorOf = (index: number, name: string) => {
      for (const [at, other] of requested.entries()) {
        const made = at === index ? undefined : batchCreatedCollection(other);
        if (made?.name === name) return { index: at, made };
      }
      return undefined;
    };
    /**
     * `row`'s message, with the entry order that saves when `row` refuses a collection create
     * `index` names that does not exist when it plans: a relationship field's target
     * (`fields.<name>.collection`) a later entry creates, or that no entry creates; or a `CRUD`'s
     * `rowCreateCollection` that does not link to its collection yet (`crudRowCreateOrder`). A
     * later `CRUD` create of the target whose `rowCreateCollection` is this entry's collection
     * cannot move first: the order creates the target by collection.create first, which that CRUD
     * then reuses.
     */
    const laterTargetMessage = (index: number, row: ProgramDiagnostic) => {
      const own = batchCreatedCollection(requested[index]);
      const slot = row.repair.params?.slot;
      if (
        row.code !== "KST_TEMPLATE_FILL_COMBINATION_UNLISTED" ||
        own === undefined ||
        typeof slot !== "string"
      )
        return row.message;
      if (slot === "rowCreateCollection" && own.params !== undefined) {
        const order = crudRowCreateOrder(
          own.params,
          "this assembly.create",
          (name) => existsBefore(index, name),
          (name) => creatorOf(index, name),
        );
        return order === undefined ? row.message : `${row.message}. ${order}`;
      }
      const field = own.fields.find(
        (one) =>
          jsonRecord(one) &&
          one.type === "relationship" &&
          typeof one.name === "string" &&
          slot === `fields.${one.name}.collection`,
      ) as Readonly<Record<string, JsonValue>> | undefined;
      const target = field?.collection;
      if (typeof target !== "string" || existsBefore(index, target)) return row.message;
      const creator = creatorOf(index, target);
      if (creator === undefined)
        return (
          `${row.message}. No saved collection is named ${JSON.stringify(target)}, and no collection.create or CRUD assembly.create of this write creates it: ` +
          `put a collection.create of ${JSON.stringify(target)}, or a CRUD assembly.create with collection: ${JSON.stringify(target)}, ` +
          "before this entry, or set this field's collection to a saved collection's name."
        );
      const { index: at, made } = creator;
      const head = `${row.message}. Entry ${at}, the ${made.kind} of ${target}, creates it after this entry`;
      if (made.params?.rowCreateCollection !== own.name)
        return `${head}: move that entry before this entry and send the write again.`;
      return (
        `${head}, and that assembly.create needs ${own.name} to link to ${target} first (its rowCreateCollection is ${own.name}), ` +
        `so ${target} comes first as its own collection.create. ` +
        orderedEntries([
          `${collectionCreateOf(target, made.fields)} (the assembly.create's fields)`,
          `this ${own.kind} of ${own.name}, unchanged`,
          `the assembly.create of ${target}, unchanged: it reuses ${target}`,
        ]) +
        ` Check: the entry that gives ${own.name} its link to ${target} comes after the collection.create of ${target} ` +
        `and before the assembly.create of ${target}.`
      );
    };
    const refusedCreate = (
      index: number,
      diagnostics: readonly ProgramDiagnostic[],
      owner = ownerOf(index, diagnostics),
    ): CreatePlanned => ({
      result: {
        kind: "refused" as const,
        diagnostics: diagnostics.map((row) => ({
          code: row.code,
          fault: row.fault,
          message: laterTargetMessage(index, row),
          repair: { id: row.repair.id, params: row.repair.params ?? {} },
        })),
      },
      owner,
    });
    /**
     * `stage`, create `index`'s, with the modules of the collections the creates after it made in
     * `late`, the candidate after the last entry, in its schema source: what a late plan's appends
     * read. A create that makes a collection keeps the stage's current schema, since those modules
     * may link to it: its parts after its collection parts read both (`withCandidateSchema`). One
     * that makes none (a CRUD over an existing collection places no collection fill, so no stage
     * derives one) reads them in its current schema too.
     */
    const laterSchemaStage = (
      stage: FillBasis,
      late: readonly NormFile[],
      index: number,
    ): FillBasis => {
      const paths = new Set(
        [...made].flatMap(([at, row]) =>
          at <= index
            ? []
            : row.kind === "assembly"
              ? [...row.parts.values()].flatMap((part) =>
                  part.collection === undefined ? [] : [part.root.path],
                )
              : row.kind === "collection"
                ? row.reused === true
                  ? []
                  : [row.root.path]
                : row.collection === undefined
                  ? []
                  : [row.root.path],
        ),
      );
      const schema: ProgramNfSourceV1 = {
        ...stage.schema,
        normalized: {
          ...stage.schema.normalized,
          files: [
            ...stage.schema.normalized.files.filter((file) => !paths.has(file.path)),
            ...late.filter((file) => paths.has(file.path)),
          ],
        },
      };
      const own = made.get(index);
      if (
        own?.kind === "assembly" &&
        [...own.parts.values()].some((part) => part.collection !== undefined)
      )
        return { ...stage, schema };
      const current = occurrenceFrom(schema);
      return { ...stage, schema, current, sources: { ...stage.sources, ...current.schema } };
    };
    /**
     * Plans create `index` on the candidate `files` with verdicts `checker` (`CatalogBatchCreateV1`),
     * with what it made. With `links`, an instance create's navigation takes the menu items of
     * pages later entries create, which its stage checks as the routes they will be; undefined when
     * its request leaves out a slot on the way to its link array. An assembly create with part
     * appends (`applicationCreateAppendsV1`, a CRUD create's related lists of later collections)
     * plans without them and is `late`; with `late`, the candidate after the last entry, it plans
     * with them, its stage's schema holding the collection modules later creates made there. It
     * writes nothing; `planCreate` records what it made.
     */
    const planOfCreate = (
      index: number,
      entry: ApplicationCreateEntryV1,
      files: readonly NormFile[],
      checker: StageVerdicts,
      links?: CatalogCreateLinksV1,
      late?: readonly NormFile[],
    ): CreatePlanned => {
      if (links !== undefined && entry.kind !== "instance.create") return { result: undefined };
      const appends = applicationCreateAppendsV1(entry);
      // The assemblies earlier creates made whose placements their own entry holds: not one a
      // recipe wrote or whose placements a folded assembly.update changed.
      const recipeWritten = new Set(batch.recipeWritten);
      /** Entry `at`'s create placements, when that entry holds them. */
      const ownPlacements = (at: number) => {
        const from = requested[at];
        return from?.kind !== "assembly.create" ||
          recipeWritten.has(at) ||
          [...(folding.sources.get(at)?.placements.values() ?? [])].some((source) => source !== at)
          ? undefined
          : (from.placements ?? {});
      };
      const placements = ownPlacements(index);
      const staged: FillBasis = {
        ...stageBasis(basis, files),
        created: new Map(
          [...made].flatMap(([at, row]) => {
            const placements = ownPlacements(at);
            return at >= index || row.kind !== "assembly" || placements === undefined
              ? []
              : [[row.id, { index: at, placements }] as const];
          }),
        ),
        ...(placements === undefined ? {} : { placements }),
      };
      const stage =
        links === undefined
          ? late === undefined
            ? staged
            : laterSchemaStage(staged, late, index)
          : {
              ...staged,
              sources: {
                ...staged.sources,
                routeLinks: [
                  ...new Set([
                    ...staged.sources.routeLinks,
                    ...links.items.map((item) => item.href as string),
                  ]),
                ],
              },
            };
      let request: ProgramTemplateSetEntryV1;
      try {
        request = setEntry(index, entry, stage);
        if (late !== undefined && appends.length > 0 && "blueprint" in request)
          request = { ...request, appends };
        if (links !== undefined) {
          const fills = fillsAt((request as ProgramTemplateFillV1).fills, links.path, {
            kind: "literal",
            value: links.items as never,
          });
          if (fills === undefined) return { result: undefined };
          request = { ...request, fills } as ProgramTemplateSetEntryV1;
        }
      } catch (error) {
        if (error instanceof BatchRefusal)
          return refusedCreate(index, [error.diagnostic], error.index);
        if (error instanceof TemplateFillRequestError)
          return refusedCreate(index, [
            userDiagnostic("KST_SOURCE_REQUEST_INVALID", error.message, "fix-source-request", {
              component: "application_write",
              reason: "request-shape",
              index,
            }),
          ]);
        throw error;
      }
      const set = planSet(stage, [request], {
        verdicts: checker,
        resultModules,
        entry: index,
        reusedCollections: new Set(
          [...made.values()].flatMap((row) =>
            row.kind === "collection" && row.reused === true ? [row.collection] : [],
          ),
        ),
      });
      if (set.kind !== "planned") {
        return refusedCreate(
          index,
          set.kind === "held"
            ? set.missing.map((slot) =>
                userDiagnostic(
                  "KST_REQUIRED_TEMPLATE_SLOT_UNFILLED",
                  `Template slot ${slot} is required and has no fill`,
                  "supply-template-slot",
                  { slot },
                ),
              )
            : (set.diagnostics as readonly ProgramDiagnostic[]),
        );
      }
      // A collection template's root is its collection declaration, which the projection names as the collection.
      const rootOf = (at: number): CreatedRoot => {
        const path = set.paths[at]!,
          name = set.filled[at]!.name,
          collection = set.collections[at];
        const stem = applicationModuleStemV1(path);
        return {
          path,
          name,
          ...(collection !== undefined
            ? { node: formatApplicationNodeIdV1({ form: "collection", name: collection }) }
            : stem === undefined
              ? {}
              : { node: formatApplicationNodeIdV1({ form: "decl", stem, name }) }),
        };
      };
      const declaredOf = (at: number) =>
        set.filled[at]!.declarations.map(({ slot, name, key }) => ({ slot, name, key }));
      // An `area` as the entries after it leave its slug: renamed, or dissolved to its parent or none. Without one, an
      // instance create that declares no collection and has no `existing-module` placement copies its collections' area.
      const copied =
        entry.area === undefined &&
        entry.kind === "instance.create" &&
        entry.placement.kind !== "existing-module" &&
        set.collections[0] === undefined
          ? copiedArea(index, request as ProgramTemplateFillV1, stage, files)
          : undefined;
      const area = entry.area === undefined ? copied : lowered!.creates.get(index);
      const tag: NfOperationV1[] = [];
      let created: Made;
      if (entry.kind === "assembly.create") {
        const group = set.groups[0]!;
        const parts = new Map(
          set.entries.flatMap((_row, at) => {
            const part = set.parts[at]!.part;
            return [
              [
                part,
                {
                  id: `i:${set.keys[at]!}`,
                  root: rootOf(at),
                  declared: declaredOf(at),
                  ...(set.collections[at] === undefined ? {} : { collection: set.collections[at] }),
                },
              ] as const,
            ];
          }),
        );
        created = {
          kind: "assembly",
          id: set.assemblyIds.get(group)!,
          path: group.path,
          parts,
          borrowed: group.borrowed,
        };
        if (area !== undefined)
          tag.push({
            kind: "jsdoc.tag.set",
            target: { kind: "module", path: group.path },
            tag: "area",
            value: area,
          });
      } else if (set.reused[0]) {
        // A preset over an existing collection its fields fit writes nothing; later entries read that collection.
        const collection = set.collections[0]!;
        created = {
          kind: "collection",
          collection,
          root: existingCollectionRoot(files, collection),
          reused: true,
        };
      } else {
        const root = rootOf(0);
        const collection =
          entry.kind === "collection.create"
            ? (set.collections[0] ?? entry.name)
            : set.collections[0];
        created =
          entry.kind === "collection.create"
            ? { kind: "collection", collection: collection!, root }
            : {
                kind: "instance",
                ...(set.stubs[0] ? {} : { id: `i:${set.keys[0]!}` }),
                root,
                declared: declaredOf(0),
                ...(collection === undefined ? {} : { collection }),
                ...(copied === undefined ? {} : { area: copied }),
              };
        // A page shell route placement wrote around the root (`pageShellV1`) is in its area too.
        const shell = `Entry${index}Fill0ShellDeclaration`;
        if (area !== undefined)
          for (const name of [
            `Entry${index}Fill0ParentDeclaration`,
            ...(set.batch
              .operationsOf(0)
              .some((row) => row.kind === "declaration.create" && row.as === shell)
              ? [shell]
              : []),
          ])
            tag.push({
              kind: "jsdoc.tag.set",
              target: { kind: "alias", name },
              tag: "area",
              value: area,
            });
      }
      // An emptied module the set writes into (`emptiedModules`) keeps no area tag of the removed
      // code: it takes this entry's area, or none.
      const emptied = emptiedModules(stage);
      for (const path of new Set([...set.paths, ...set.groups.map((group) => group.path)])) {
        if (emptied.get(path) !== true) continue;
        if (area === undefined)
          tag.push({ kind: "jsdoc.tag.remove", target: { kind: "module", path }, tag: "area" });
        else if (!set.groups.some((group) => group.path === path))
          tag.push({
            kind: "jsdoc.tag.set",
            target: { kind: "module", path },
            tag: "area",
            value: area,
          });
      }
      const what = (at: number) =>
        entry.kind === "assembly.create"
          ? `part ${set.parts[at]!.part} of the assembly entry ${index} creates`
          : `the ${entry.kind} of entry ${index}`;
      return {
        result: {
          operations: [...set.operations, ...tag],
          placements: set.entries.flatMap((row, at) =>
            row.placement.kind === "module" ? [] : [{ what: what(at), placement: row.placement }],
          ),
          instances: set.keys.flatMap((key, at) => (set.stubs[at] ? [] : [`i:${key}`])),
          ...(late === undefined && appends.length > 0 ? { late: true as const } : {}),
        },
        made: created,
        covered: set.covered,
        templates: set.projectTemplates,
      };
    };
    /** `planOfCreate`, with what it made recorded: what it made, its coverage and project templates, or the entry its refusal names. */
    const planCreate = (
      index: number,
      entry: ApplicationCreateEntryV1,
      files: readonly NormFile[],
      checker: StageVerdicts,
      links?: CatalogCreateLinksV1,
      late?: readonly NormFile[],
    ) => {
      const planned = planOfCreate(index, entry, files, checker, links, late);
      // The create planned without its appends, so a refusal of the late plan is theirs: the entry
      // they came from when they all came from one, else the create planned again.
      const from = new Set(applicationCreateAppendsV1(entry).map((row) => row.from));
      if (planned.owner !== undefined)
        refusalOwner.set(
          index,
          late === undefined ? planned.owner : from.size === 1 ? [...from][0]! : index,
        );
      if (planned.made !== undefined) {
        createdCovered.set(index, planned.covered!);
        createdTemplates.set(index, planned.templates!);
        made.set(index, planned.made);
      }
      return planned.result;
    };
    /** `fills` with `value` at `path` (`CatalogCreateLinksV1`); undefined when they leave out a slot on the way. */
    const fillsAt = (
      fills: Readonly<Record<string, unknown>>,
      path: readonly (string | number)[],
      value: unknown,
    ): Readonly<Record<string, never>> | undefined => {
      const [slot, ...rest] = path;
      if (typeof slot !== "string") return undefined;
      if (rest.length === 0) return { ...fills, [slot]: value } as never;
      const row = fills[slot] as
        | {
            readonly kind?: string;
            readonly fills?: Readonly<Record<string, unknown>>;
            readonly items?: readonly { readonly fills: Readonly<Record<string, unknown>> }[];
          }
        | undefined;
      if (row?.kind === "child-template" && row.fills !== undefined) {
        const inner = fillsAt(row.fills, rest, value);
        return inner === undefined
          ? undefined
          : ({ ...fills, [slot]: { ...row, fills: inner } } as never);
      }
      const [position, ...below] = rest;
      const item =
        row?.kind === "child-list" && typeof position === "number"
          ? row.items?.[position]
          : undefined;
      const inner = item === undefined ? undefined : fillsAt(item.fills, below, value);
      return inner === undefined
        ? undefined
        : ({
            ...fills,
            [slot]: {
              ...row,
              items: row!.items!.map((other, at) =>
                at === position ? { ...other, fills: inner } : other,
              ),
            },
          } as never);
    };
    /** Update `index` with its references named, as the core plans it, or its refusal. */
    const coreUpdateAt = (
      index: number,
      entry: Extract<ApplicationOperationV1, { kind: "instance.update" | "assembly.update" }>,
      named: boolean,
    ):
      | Extract<CatalogInstanceQueryV1, { readonly kind: "update" | "assembly-update" }>
      | { readonly diagnostic: ProgramDiagnostic } => {
      const at = `operations[${index}].changes`;
      let changes = entry.changes as Readonly<Record<string, unknown>>;
      try {
        if (
          Object.values(changes.partFills ?? {}).some(
            (part) =>
              applicationFillsHoldRefV1((part as { fills?: unknown }).fills) ||
              applicationFillsHoldRefV1((part as { at?: unknown }).at),
          )
        ) {
          return {
            diagnostic: userDiagnostic(
              "KST_SOURCE_REQUEST_INVALID",
              `${at}.partFills names an earlier entry's creation; partFills take no references`,
              "fix-source-request",
              {
                component: "application_write",
                reason: "unsupported-operation",
                index,
                field: `${at}.partFills`,
              },
            ),
          };
        }
        const fills = changes.fills as Readonly<Record<string, unknown>> | undefined;
        const placements = changes.placements as
          | Readonly<Record<string, SourceTargetTemplatePlacementV1<ApplicationRefV1>>>
          | undefined;
        if (!named) {
          // Before planning, only the update's object counts: what its references name is not made yet.
          changes = {
            ...changes,
            ...(fills === undefined
              ? {}
              : {
                  fills: Object.fromEntries(
                    Object.entries(fills).filter(([, value]) => !isApplicationRefV1(value)),
                  ),
                }),
            ...(placements === undefined
              ? {}
              : {
                  placements: Object.fromEntries(
                    Object.entries(placements).filter(
                      ([, row]) => !applicationPlacementHoldsRefV1(row),
                    ),
                  ),
                }),
          } as typeof changes;
        } else {
          if (
            applicationFillsHoldRefV1(fills) ||
            (placements !== undefined &&
              Object.values(placements).some(applicationPlacementHoldsRefV1))
          ) {
            const table =
              entry.kind === "instance.update" ? updateTableOf(entry.id as string) : undefined;
            changes = {
              ...changes,
              ...(fills === undefined
                ? {}
                : {
                    fills:
                      table === undefined
                        ? fills
                        : namedFills(
                            fills,
                            table,
                            (slot) => ({ at: `${at}.fills.${slot}`, index }),
                            basis.retained,
                          ),
                  }),
              ...(placements === undefined
                ? {}
                : {
                    placements: Object.fromEntries(
                      Object.entries(placements).map(([part, row]) => [
                        part,
                        applicationPlacementHoldsRefV1(row)
                          ? namedPlacement(row, `${at}.placements.${part}`, index)
                          : row,
                      ]),
                    ),
                  }),
            } as typeof changes;
          }
          // An appended child is a fill of its own template: a reference in it names a collection there.
          const append = changes.append as Exclude<CatalogAppendV1, { items: unknown }> | undefined;
          if (
            append !== undefined &&
            append.children.some((child) => applicationFillsHoldRefV1(child.fills))
          ) {
            changes = {
              ...changes,
              append: {
                ...append,
                children: append.children.map((child, position) => {
                  const table = tableOf(child.template as ProgramTemplateRefV1, basis.retained);
                  return !("slots" in table)
                    ? child
                    : {
                        ...child,
                        fills: namedFills(
                          child.fills,
                          table,
                          (slot) => ({
                            at: `${at}.append.children[${position}].fills.${slot}`,
                            index,
                          }),
                          basis.retained,
                        ),
                      };
                }),
              },
            } as typeof changes;
          }
        }
      } catch (error) {
        if (error instanceof BatchRefusal) return { diagnostic: error.diagnostic };
        throw error;
      }
      return coreUpdate(
        (entry.kind === "instance.update"
          ? { ...changes, kind: "update", id: entry.id as string }
          : {
              ...changes,
              kind: "assembly-update",
              id: entry.id as string,
            }) as CatalogInstanceUpdateQueryV1,
        basis,
        at,
        entry.changes as Readonly<Record<string, unknown>>,
      );
    };
    /** The table of instance `id`'s template, as the basis catalog records it; undefined when it is not found, which the core refuses. */
    const updateTableOf = (id: string): TemplateSlotTable | undefined => {
      for (const file of basis.retained.normalized.files)
        for (const node of moduleStatements(file.nf)) {
          const marker = instanceMetadataV1(node);
          if (marker === undefined || !Instance.is(marker) || Instance.id(marker) !== id) continue;
          const item = Instance.item(marker);
          const table = item.startsWith("library:")
            ? libraryTemplates().templates.get(item.slice(8))?.table
            : undefined;
          if (table !== undefined) return table;
          const hash = item.lastIndexOf("#");
          const found =
            item.startsWith("project:") && hash > 8
              ? projectTable(basis.retained, item.slice(8, hash), item.slice(hash + 1))
              : undefined;
          return found !== undefined && "slots" in found ? found : undefined;
        }
      return undefined;
    };

    /**
     * The collections of the basis, with their owners (`collectionPlacesV1`), and the instance core
     * they were read with, read once a field add asks.
     */
    let basisCollections:
      | {
          readonly read: CollectionPlacesResultV1;
          readonly core: ReturnType<typeof instanceCore>["core"];
          readonly resolveItem: ReturnType<typeof instanceCore>["resolveItem"];
        }
      | undefined;
    let basisCore: ReturnType<typeof instanceCore> | undefined;
    const coreAtBasis = () => (basisCore ??= instanceCore(basis));
    const collectionsAtBasis = () => {
      if (basisCollections === undefined) {
        const { core, resolveItem } = coreAtBasis();
        basisCollections = {
          core,
          resolveItem,
          read: collectionPlacesV1({
            files: basis.retained.normalized.files,
            instances: core,
            resolveItem,
            schema: basis.current.schema,
            resolveBlueprint: (name) => blueprints().find((row) => row.name === name),
          }),
        };
      }
      return basisCollections;
    };
    /**
     * The fields of field add `entry` its collection, readable at the basis, declares with exactly
     * the members sent (`fieldDeclaredAsSentV1`): for them the add is already done.
     */
    const fieldsDeclaredAsSent = (entry: FieldAddEntry): ReadonlySet<string> => {
      if (typeof entry.collection !== "string") return new Set();
      const { read } = collectionsAtBasis();
      const collection =
        read.kind === "collections"
          ? read.collections.find((row) => row.name === entry.collection)
          : undefined;
      const declared = collection?.fields;
      if (declared === undefined || declared === "unreadable") return new Set();
      return new Set(
        entry.fields.flatMap((row) => {
          const field = declared.find((one) => one.name === row.name);
          return field !== undefined && fieldDeclaredAsSentV1(field.descriptor, row)
            ? [row.name]
            : [];
        }),
      );
    };
    /**
     * KST_COLLECTION_UPDATE_NOT_ADDITIVE `enum-values-held` for an update that adds values to an
     * enum field of a collection while another template instance holds the field's values
     * (`collectionEnumValuePlacesV1`), which the update would leave without them: an
     * `assembly.update` of the fields parameter, unless only its own parts hold them; an
     * `instance.update` of a `Collection` instance's fields slot, unless only it does; and an
     * `instance.update` of the assembly part that declares the collection, whose sibling parts it
     * would also leave out. A `collection.field.add` of the field writes every such instance. The
     * collections are read only for an update that adds enum values to its recorded ones.
     */
    const enumValuesHeldOutside = (
      entry: Extract<ApplicationOperationV1, { kind: "assembly.update" | "instance.update" }>,
    ): ProgramDiagnostic | undefined => {
      const changes = entry.changes as {
        readonly params?: Readonly<Record<string, JsonValue>>;
        readonly fills?: Readonly<Record<string, JsonValue>>;
      };
      const given = entry.kind === "assembly.update" ? changes.params : changes.fills;
      if (given === undefined || typeof entry.id !== "string") return undefined;
      const id = entry.id;
      const { core } = coreAtBasis();
      let recorded: Readonly<Record<string, JsonValue>> | undefined;
      /** The assembly of the part an `instance.update` updates. */
      let partOf: string | undefined;
      if (entry.kind === "assembly.update") {
        const listed = core.assemblies();
        recorded =
          listed.kind === "assemblies"
            ? listed.assemblies.find((row) => row.id === id)?.params
            : undefined;
      } else {
        const read = core.read(id);
        recorded = read.kind === "read" ? (read.instance.record.fills as never) : undefined;
        partOf =
          read.kind === "read"
            ? (read.instance.record as { readonly assembly?: { readonly id: string } }).assembly?.id
            : undefined;
      }
      if (recorded === undefined) return undefined;
      const fieldsOf = (value: JsonValue | undefined) =>
        entry.kind === "instance.update" &&
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        (value as Readonly<Record<string, JsonValue>>).kind === "literal"
          ? (value as Readonly<Record<string, JsonValue>>).value
          : value;
      const widened = Object.keys(given).some(
        (key) => enumValuesAddedV1(fieldsOf(recorded[key]), fieldsOf(given[key])).length > 0,
      );
      if (!widened) return undefined;
      const { resolveItem, read } = collectionsAtBasis();
      if (read.kind === "refused") return undefined;
      for (const collection of read.collections) {
        const { owner } = collection;
        // The update's own parts, which it plans again with the new values.
        const own =
          owner.kind === "assembly" && entry.kind === "assembly.update" && owner.assembly === id
            ? id
            : undefined;
        const key =
          own !== undefined
            ? owner.kind === "assembly"
              ? owner.param
              : undefined
            : owner.kind === "instance" && entry.kind === "instance.update" && owner.instance === id
              ? owner.slot
              : owner.kind === "assembly" &&
                  entry.kind === "instance.update" &&
                  partOf === owner.assembly &&
                  owner.instance === id
                ? owner.slot
                : undefined;
        if (key === undefined || !Object.hasOwn(given, key)) continue;
        for (const field of enumValuesAddedV1(fieldsOf(recorded[key]), fieldsOf(given[key]))) {
          const outside = collectionEnumValuePlacesV1({
            instances: core,
            resolveItem,
            collection: collection.name,
            field: field.field,
            values: field.after,
          }).filter(
            (place) => place.instance !== id && (own === undefined || place.assembly?.id !== own),
          );
          if (outside.length === 0) continue;
          const instances = [...new Set(outside.map((place) => place.instance))];
          const add = {
            kind: "collection.field.add",
            collection: collection.name,
            fields: [{ name: field.field, type: "enum", values: field.after }],
          };
          return userDiagnostic(
            "KST_COLLECTION_UPDATE_NOT_ADDITIVE",
            `This ${entry.kind} adds values to ${collection.name}.${field.field}, and template instance${instances.length > 1 ? "s" : ""} ${instances.join(", ")} also list${instances.length > 1 ? "" : "s"} its values, which this update would leave out. Add the values with ${JSON.stringify(add)} instead; it writes them to ${collection.name}'s declaration and those instances in one save. Send this update's other changes in a separate ${entry.kind} that keeps ${field.field}'s recorded values`,
            "fix-instance-collection",
            { id, reason: "enum-values-held", instances },
          );
        }
      }
      return undefined;
    };
    /**
     * A place a field add would clear on a blocked part (`collectionBlockedInstancesV1`), whose update
     * refuses: `skipped` `blocked`, with that refusal as its repair.
     */
    const blockedPlace = (at: {
      readonly instance: string;
      readonly address: string;
      readonly template: string;
    }): ApplicationFieldPlaceV1 => {
      const refused = collectionsAtBasis().core.update(at.instance);
      const repair = refused.kind === "refused" ? refused.diagnostics[0] : undefined;
      return {
        ...at,
        outcome: "skipped",
        reason: "blocked",
        ...(repair === undefined ? {} : { repair: { code: repair.code, message: repair.message } }),
      };
    };
    /**
     * The writes that set the headers of `fields`' columns in the lists of `collection`'s places,
     * each to the field's `header` text: the `labels` parameter of the owning assembly
     * (`assembly`) for its lists when its blueprint has one, else the list's own columns, one
     * `instance.update` per instance (`override` on an assembly part, several lists of one
     * instance merged). `columnsOf` gives a list's columns after the change, undefined where no
     * write sets them; a `blocked` place, whose update refuses, gets none, and a `labelsOnly` place
     * (one that follows its owner's update) none but the labels write. Each write names the
     * instance it updates (`instance`), none the labels write.
     */
    const headerWrites = (
      collection: CollectionV1,
      fields: readonly { readonly name: string; readonly key: string; readonly header: string }[],
      assembly: string | undefined,
      columnsOf: (place: CollectionV1["places"][number]) => readonly JsonValue[] | undefined,
      labelsOnly: (place: CollectionV1["places"][number]) => boolean = () => false,
    ): readonly HeaderWriteV1[] => {
      const listed = collectionsAtBasis().core.assemblies();
      const owning =
        assembly === undefined || listed.kind !== "assemblies"
          ? undefined
          : listed.assemblies.find((row) => row.id === assembly);
      const labels =
        owning === undefined
          ? undefined
          : Object.entries(
              blueprints().find((row) => row.name === owning.blueprint.name)?.params ?? {},
            ).find(([, param]) => param.kind === "labels")?.[0];
      let relabel: Record<string, JsonValue> | undefined;
      const columns = new Map<
        string,
        | { fills: SourceTargetTemplateFillsV1; override: boolean; addresses: readonly string[] }
        | undefined
      >();
      /** The field whose column `row` is. */
      const fieldOf = (row: JsonValue) =>
        row !== null && typeof row === "object" && !Array.isArray(row)
          ? fields.find((field) => (row as Readonly<Record<string, JsonValue>>).key === field.key)
          : undefined;
      for (const place of collection.places) {
        if (place.class === "hand-written" || place.class === "blocked") continue;
        if (place.source !== "row-keys") continue;
        const entries = columnsOf(place);
        if (entries === undefined) continue;
        const held = fields.filter((field) => entries.some((row) => fieldOf(row) === field));
        if (held.length === 0) continue;
        if (owning !== undefined && labels !== undefined && place.assembly?.id === owning.id) {
          const recorded = owning.params[labels];
          relabel ??= {
            ...(recorded !== null && typeof recorded === "object" && !Array.isArray(recorded)
              ? (recorded as Readonly<Record<string, JsonValue>>)
              : {}),
          };
          for (const field of held) relabel[field.name] = field.header;
          continue;
        }
        if (labelsOnly(place)) continue;
        // An instance whose fills cannot be read, or that holds no such slot, gets no write.
        if (columns.has(place.instance) && columns.get(place.instance) === undefined) continue;
        const read = collectionsAtBasis().core.read(place.instance);
        const only =
          read.kind !== "read"
            ? undefined
            : instanceSlotOnlyV1(read.instance.record.fills, place.address, {
                kind: "literal",
                value: entries.map((row) => {
                  const field = fieldOf(row);
                  return field === undefined ? row : { ...(row as object), header: field.header };
                }) as never,
              });
        const prior = columns.get(place.instance);
        columns.set(
          place.instance,
          only === undefined
            ? undefined
            : {
                fills: prior === undefined ? only : instanceSlotOnlyMergedV1(prior.fills, only),
                override: (prior?.override ?? false) || place.assembly !== undefined,
                addresses: [...(prior?.addresses ?? []), place.address],
              },
        );
      }
      return [
        ...(relabel === undefined
          ? []
          : [
              {
                write: {
                  kind: "assembly.update",
                  id: owning!.id,
                  changes: { params: { [labels!]: relabel } },
                },
              },
            ]),
        ...[...columns].flatMap(([instance, update]) =>
          update === undefined
            ? []
            : [
                {
                  instance,
                  addresses: update.addresses,
                  write: {
                    kind: "instance.update",
                    id: instance,
                    changes: {
                      ...(update.override ? { override: true } : {}),
                      fills: update.fills as JsonValue,
                    },
                  },
                },
              ],
        ),
      ];
    };
    /**
     * The `source_edit` replacement that declares field `row` of collection `collection` as the
     * field add sends it: its entry's text in the declaration (`oldText`, the span and the text of
     * one normalized file, the key, a colon and a descriptor ending in `}`, found once in it and in
     * the basis module) and that key with the sent members (`newText`, `type` first, a member left
     * at its default left out). Undefined when the entry has no such text.
     */
    const declaredAsSentReplacement = (
      collection: CollectionV1,
      row: NfCollectionFieldV1,
    ): { readonly oldText: string; readonly newText: string } | undefined => {
      const { path, index } = collection.declaration;
      const file = basis.retained.normalized.files.find((one) => one.path === path);
      const source = file === undefined ? null : authenticatedAuthoredSourceTextOf(file);
      const module = basis.retained.modules.find((one) => one.path === path)?.source;
      const node =
        file === undefined
          ? undefined
          : collectionEnumValuesNodeV1(file.nf, index, row.name, "descriptor");
      // The descriptor's property: its key and the descriptor.
      const span =
        node === undefined || file === undefined
          ? undefined
          : nfOccurrenceV1(file, node.occurrence.slice(0, -1))?.span;
      if (span === undefined || source === null) return undefined;
      const oldText = source.slice(span.start, span.end);
      const key = /^(?:"[^"]*"|'[^']*'|[\p{ID_Start}$_][\p{ID_Continue}$]*)\s*:/u.exec(oldText);
      // Found exactly once in the normalized file's text and in the basis module's.
      const once = (text: string | undefined) =>
        text === undefined ||
        (text.includes(oldText) && text.indexOf(oldText) === text.lastIndexOf(oldText));
      if (
        key === null ||
        key[0].replace(/^["']|["']?\s*:$/gu, "") !== row.name ||
        !oldText.endsWith("}") ||
        !once(source) ||
        !once(module)
      )
        return undefined;
      const colon = key[0].slice(0, -1).trimEnd().length;
      const {
        name: _name,
        rename: _rename,
        remove: _remove,
        ...members
      } = row as unknown as Record<string, JsonValue>;
      const kept = Object.entries(members).filter(
        ([member, value]) =>
          !(["required", "unique", "hasMany"].includes(member) && value === false),
      );
      const ordered = [
        ...kept.filter(([member]) => member === "type"),
        ...kept.filter(([member]) => member !== "type"),
      ];
      const printed = ordered
        .map(([member, value]) => `${member}: ${JSON.stringify(value)}`)
        .join(", ");
      return {
        oldText,
        newText: `${oldText.slice(0, colon)}: ${printed === "" ? "{}" : `{ ${printed} }`}`,
      };
    };
    /**
     * The `name-taken` refusal of a field add naming `field`, a declared field of `collection`: its
     * declaration and what the entry (`asked`) gives it, the `source_edit` that declares each such
     * field of the entry as sent (`declaredAsSentReplacement`; no operation changes `required`, a
     * default or another member), and the writes that change its header in each list of the
     * collection's places with a column of it (`headerWrites`, over the lists' recorded columns).
     * The entry's new fields are sent before the source_edit, which may name them. A field the
     * field rules (`collectionFieldRefusalV1`) refuse as sent, as a stamped date made required,
     * gets the rule's line first and stays out of the source_edit, which the gate would refuse;
     * the edit declares the others. A field declared exactly as sent is refused only after an entry that may change the
     * collection, which it says. When the entry gives a scalar field another scalar type, which no
     * save makes, it gets the steps that keep the values instead (`fieldRetypeMessage`).
     */
    const fieldTakenMessage = (
      collection: CollectionV1,
      field: Exclude<CollectionV1["fields"], "unreadable">[number],
      assembly: string | undefined,
      asked: readonly NfCollectionFieldV1[],
    ): string => {
      const { name } = collection;
      const { path } = collection.declaration;
      const declaredType = (field.descriptor as { readonly type?: unknown }).type;
      const sent = asked.find((row) => row.name === field.name);
      if (
        typeof sent?.type === "string" &&
        typeof declaredType === "string" &&
        sent.type !== declaredType &&
        SCALAR_FIELD_TYPES.has(sent.type) &&
        SCALAR_FIELD_TYPES.has(declaredType)
      )
        return fieldRetypeMessage(collection, field, asked, sent.type, declaredType);
      if (sent !== undefined && fieldDeclaredAsSentV1(field.descriptor, sent))
        return `collection ${JSON.stringify(name)} already declares ${field.name} as this entry gives it, in ${path}. Karst leaves such a field out only when it reads the collection before the write and no entry before the field add may change it. Leave ${field.name} out of this collection.field.add, or send it in an application_write of its own after this one.`;
      const key = templateStoredKeyV1(field.name, field.descriptor) ?? field.name;
      const HEADER = "<new header>";
      // The normalized descriptor, without a member left at its default (`unique: false`).
      const { unique, ...rest } = field.descriptor as { readonly unique?: boolean };
      const declared = JSON.stringify(unique === true ? field.descriptor : rest);
      const fields = collection.fields === "unreadable" ? [] : collection.fields;
      // The entry's declared fields it gives otherwise, each with the type it is declared with.
      const changed = asked.filter((row) => {
        const one = fields.find((other) => other.name === row.name);
        return (
          one !== undefined &&
          !fieldDeclaredAsSentV1(one.descriptor, row) &&
          row.type === (one.descriptor as { readonly type?: unknown }).type
        );
      });
      // The field rules (`collectionFieldRefusalV1`) judge each such field as sent, beside the
      // declared fields and the entry's new ones, which the field add sends before the
      // source_edit: the edit declares only the fields they admit, and each refused one gets the
      // rule's line (`fieldRuleRefusalLineV1`), as a stamped date made required.
      const descriptors: Record<string, JsonValue> = Object.fromEntries([
        ...fields.map((one) => [one.name, one.descriptor as unknown as JsonValue]),
        ...asked.map(({ name: one, ...descriptor }) => [one, descriptor as JsonValue]),
      ]);
      const ruled: string[] = [];
      const admitted = changed.filter((row) => {
        const {
          name: _name,
          rename: _rename,
          remove: _remove,
          ...descriptor
        } = row as unknown as Record<string, JsonValue>;
        const refused = collectionFieldRefusalV1(
          row.name,
          descriptor,
          new Set(Object.keys(descriptors).filter((other) => other !== row.name)),
          undefined,
          descriptors,
        );
        if (refused !== undefined)
          ruled.push(fieldRuleRefusalLineV1(row.name, descriptor, refused));
        return refused === undefined;
      });
      const replacements = admitted.map((row) => declaredAsSentReplacement(collection, row));
      const edit =
        admitted.length === 0 || replacements.some((row) => row === undefined)
          ? undefined
          : { files: [{ kind: "replace", path, replacements }] };
      const added = asked.filter((row) => !fields.some((one) => one.name === row.name));
      const { name: _name, ...given } = sent ?? { name: field.name };
      // A field the edit makes required with no default; a relationship takes none.
      const required = admitted.filter((row) => {
        const one = fields.find((other) => other.name === row.name)!.descriptor as {
          readonly required?: boolean;
        };
        return row.required === true && one.required !== true && row.default === undefined;
      });
      const changedNames = changed.map((row) => row.name);
      const admittedNames = admitted.map((row) => row.name);
      const them = admittedNames.length === 1 ? "it" : "them";
      const newFields =
        added.length === 0
          ? ""
          : ` ${added.length === 1 ? "field" : "fields"} ${added.map((row) => row.name).join(", ")}`;
      const writes = headerWrites(
        collection,
        [{ name: field.name, key, header: HEADER }],
        assembly,
        (place) =>
          place.class !== "hand-written" && Array.isArray(place.entries)
            ? place.entries
            : undefined,
      ).map((row) => row.write);
      const keep =
        added.length === 0
          ? `To keep the declaration, leave ${changedNames.join(", ")} out: nothing else is needed.`
          : `To keep the declaration, send this collection.field.add again with only its new${newFields}.`;
      return [
        `collection ${JSON.stringify(name)} already has a field ${JSON.stringify(field.name)}, declared in ${path} as ${field.name}: ${declared}, and this entry gives it as ${JSON.stringify(given)}. collection.field.add adds new fields, and changes a declared field only by its enum values or decimals.`,
        ...ruled,
        ...(edit === undefined
          ? changed.length > 0 && admitted.length === 0
            ? [keep]
            : [
                `To make ${field.name} required or optional, change its default, or remove it, edit its entry in the collection(${JSON.stringify(name)}, ...) declaration in ${path} with source_edit. A field that becomes required needs a value in every record: give it a default, or set the missing values with data_update first.`,
              ]
          : [
              keep,
              // The entry's new fields go first: the edit may name them (a stamp's field).
              `To declare ${admittedNames.join(", ")} as this entry gives ${them} instead, ${added.length === 0 ? "" : "send that field add first, then "}call source_edit with:`,
              JSON.stringify(edit),
              ...(required.length === 0
                ? []
                : [
                    required.some((row) => row.type === "relationship")
                      ? "A field that becomes required needs a value in every record: set the missing values with data_update first."
                      : "A field that becomes required needs a value in every record: give it a default in newText, or set the missing values with data_update first.",
                  ]),
            ]),
        ...(declaredType !== "number"
          ? []
          : (() => {
              // The declared members but decimals, a member left at false left out.
              const members = Object.entries(field.descriptor).filter(
                ([key, value]) => key !== "decimals" && value !== false,
              );
              const add = {
                kind: "collection.field.add",
                collection: name,
                fields: [{ name: field.name, ...Object.fromEntries(members), decimals: 2 }],
              };
              return [
                `To set its decimals (the digits shown after the decimal point, 0 to 10), send this operation alone with 2 replaced by the digits you want, its other members as declared: ${JSON.stringify(add)}`,
              ];
            })()),
        ...(writes.length === 0
          ? []
          : [
              `To change its column header, replace ${HEADER} with the header text in ${writes.length === 1 ? "this operation and send it" : "these operations and send them"} in one application_write:`,
              ...writes.map((write) => JSON.stringify(write)),
            ]),
        'Check: the result\'s status is "saved".',
      ].join("\n");
    };
    /**
     * The `name-taken` refusal of a field add whose entry fields `asked` give declared field `field`
     * of `collection` the scalar type `type` (declared `declared`). A save that changes a field's
     * type refuses at activation (KST_FIELD_TYPE_CHANGE_UNSUPPORTED), so it prints the field add of
     * the sent descriptor, without `required` and `default`, under the first unused name
     * `<field><Type>` (then `<field><Type>2`, ...), beside the entry's other undeclared fields; then
     * the `data_update` per record that copies each value into it, and the source edit that makes it
     * required or removes the old field.
     */
    const fieldRetypeMessage = (
      collection: CollectionV1,
      field: Exclude<CollectionV1["fields"], "unreadable">[number],
      asked: readonly NfCollectionFieldV1[],
      type: string,
      declared: string,
    ): string => {
      const { name } = collection;
      const { path } = collection.declaration;
      const fields = collection.fields === "unreadable" ? [] : collection.fields;
      const taken = new Set(
        [...fields, ...asked.map((row) => ({ name: row.name, descriptor: row }))].flatMap((row) => [
          row.name,
          templateStoredKeyV1(row.name, row.descriptor as { readonly type: string }) ?? row.name,
        ]),
      );
      const sent = asked.find((row) => row.name === field.name)!;
      const {
        name: _name,
        rename: _rename,
        remove: _remove,
        required: _required,
        default: _default,
        ...descriptor
      } = sent;
      const base = `${field.name}${type.charAt(0).toUpperCase()}${type.slice(1)}`;
      let added = base;
      for (let n = 2; taken.has(added); n += 1) added = `${base}${n}`;
      const others = asked.filter((row) => !fields.some((one) => one.name === row.name));
      const value =
        type === "number"
          ? `<its ${field.name} as a number>`
          : type === "boolean"
            ? `<true or false, from its ${field.name}>`
            : type === "date"
              ? `"<its ${field.name} as a date, YYYY-MM-DD>"`
              : type === "text"
                ? `"<its ${field.name} as text>"`
                : type === "enum"
                  ? `"<its ${field.name} as one of the enum's values>"`
                  : `<its ${field.name} as a JSON value>`;
      const target = JSON.stringify(name);
      // The normalized descriptor, without a member left at its default (`unique: false`).
      const { unique, ...rest } = field.descriptor as { readonly unique?: boolean };
      return [
        `collection ${target} already has a field ${JSON.stringify(field.name)}, declared in ${path} as ${field.name}: ${JSON.stringify(unique === true ? field.descriptor : rest)}. Its type is ${declared} and this entry gives ${type}. A field keeps its declared type through collection.field.add and source_edit (KST_FIELD_TYPE_CHANGE_UNSUPPORTED), so ${type} values go in a new field.`,
        `To keep each record's ${field.name} as ${/^[aeiou]/u.test(type) ? "an" : "a"} ${type}, in order:`,
        "1. Send this operation in one application_write. If its result has a KST_FIELD_ADD_COLUMN_HEADER notice, follow it.",
        JSON.stringify({
          kind: "collection.field.add",
          collection: name,
          fields: [{ name: added, ...descriptor }, ...others],
        }),
        `2. If data_find is not loaded, call load_tools with {"groups":["data"]}. Once step 1 is saved, call data_find with collection ${target}: it lists every record's id and ${field.name} (if no record shows ${added} yet, call it again; pass nextOffset as offset for more records). For each record, call data_update with collection ${target}, where {"id":{"equals":"<that record's id>"}} and data {${JSON.stringify(added)}:${value}}. Records that take the same value can share one call with where {"id":{"in":[<their ids>]}} (at most 50).`,
        `3. After step 2, to make ${added} required or give it a default, or to remove ${field.name}, edit the collection(${target}, ...) declaration in ${path} with source_edit.`,
        `Check: step 1's status is "saved", and data_find shows a ${added} value on every record.`,
      ].join("\n");
    };
    /**
     * The column headers a field add of `descriptors` gives, read from its places (`lowered`): each
     * new field with a column in a list it writes (`written`, its header the new entry's) or in a
     * list of the owning assembly (`assembly`) whose blueprint labels them (`follows`, its header
     * the field's readable label), with the writes that set those headers (`headerWrites`), each
     * header `<new header>` (`<new NAME header>` for several fields). Undefined for none.
     */
    const fieldAddHeaders = (
      collection: CollectionV1,
      descriptors: readonly NfCollectionFieldV1[],
      assembly: string | undefined,
      lowered: Pick<FieldAddLowered, "consumers" | "places">,
    ): FieldAddLowered["headers"] => {
      const keyed = descriptors.flatMap((row) => {
        const type = typeof row.type === "string" ? row.type : "";
        const key = templateStoredKeyV1(row.name, { type });
        return key === undefined ? [] : [{ name: row.name, key }];
      });
      const fields = keyed.map((row) => ({
        ...row,
        header: keyed.length === 1 ? "<new header>" : `<new ${row.name} header>`,
      }));
      const outcomeOf = (place: CollectionV1["places"][number]) =>
        place.class === "hand-written"
          ? undefined
          : lowered.places.find(
              (row) =>
                "instance" in row &&
                row.instance === place.instance &&
                row.address === place.address,
            )?.outcome;
      const given = new Map<string, string>();
      const writes = headerWrites(
        collection,
        fields,
        assembly,
        (place) => {
          if (place.class === "hand-written") return undefined;
          const outcome = outcomeOf(place);
          if (outcome === "written") {
            const value = lowered.consumers
              .get(place.instance)
              ?.find((row) => row.address === place.address)?.value;
            if (!Array.isArray(value)) return undefined;
            for (const row of value)
              if (row !== null && typeof row === "object" && !Array.isArray(row)) {
                const field = fields.find((one) => one.key === row.key);
                if (field !== undefined && typeof row.header === "string")
                  given.set(field.name, row.header);
              }
            return value;
          }
          // An owning assembly's list follows its update; only its labels parameter sets a header.
          if (outcome !== "follows" || assembly === undefined || place.assembly?.id !== assembly)
            return undefined;
          for (const field of fields)
            if (!given.has(field.name)) given.set(field.name, readableLabel(field.name));
          return [
            ...(Array.isArray(place.entries) ? place.entries : []),
            ...fields.map((field) => ({ key: field.key })),
          ];
        },
        (place) => outcomeOf(place) === "follows",
      );
      if (writes.length === 0) return undefined;
      return {
        fields: fields.flatMap((field) => {
          const header = given.get(field.name);
          return header === undefined
            ? []
            : [{ name: field.name, header, placeholder: field.header }];
        }),
        writes,
      };
    };
    /**
     * Field add `index` lowered by its collection's provenance, read at the basis: on a hand-written declaration, NF
     * `collection.field.add`; on a `Collection` instance, its update of the fields slot; on an
     * assembly's collection part, the assembly's update of the parameter that feeds it, the recorded
     * fields then the new ones, so its lists and forms gain them as `assembly.update` gives them; on
     * a template instance that adds each new field by a boolean fill of the same declaration (Tasks'
     * `dueDate`), its update of those fills. The template cases check the new fields as NF
     * `collection.field.add` does (KST_COLLECTION_FIELD_ADD_REFUSED), by the places read's refusal,
     * a link's target against the basis's collections and those the entries before it create.
     *
     * Beside the owner's write it gives each place of the collection (`fieldAddPlaces`): the
     * consumer instances whose lists take the new fields, with each value, and every place's report.
     * Before planning (not `named`) each reference names a stand-in collection, `ref:<position>`,
     * and a link may target any collection it names. `named` lowers it once the entries before it
     * are planned: the stand-ins are their collections, in the owner's write and in the places
     * read before planning, which it does not read again. A field add whose links all target the
     * basis's collections is its lowering before planning.
     */
    const fieldAddAt = (
      index: number,
      sent: FieldAddEntry,
      named: boolean,
    ): FieldAddLowered | { readonly diagnostic: ProgramDiagnostic } => {
      // The fields its collection declares as sent are left out (`declaredAdds`).
      const done = declaredAdds.get(index)?.fields;
      const entry =
        done === undefined
          ? sent
          : { ...sent, fields: sent.fields.filter((row) => !done.has(row.name)) };
      const linked = (row: FieldAddEntry["fields"][number]) =>
        (row.type === "relationship" || row.type === "join") && row.collection !== undefined;
      const pending = entry.fields.filter(
        (row) =>
          linked(row) &&
          (isApplicationRefV1(row.collection) ||
            !Object.hasOwn(basis.current.schema.collections, row.collection as string)),
      );
      if (named && pending.length === 0) return fieldAdds.get(index)!;
      if (named) {
        const known = namedAdds.get(index);
        if (known !== undefined) return known;
      }
      const name = entry.collection as string;
      const { read } = collectionsAtBasis();
      if (read.kind === "refused") return { diagnostic: read.diagnostics[0] as ProgramDiagnostic };
      const collection = read.collections.find((row) => row.name === name);
      if (collection === undefined) {
        return {
          diagnostic: userDiagnostic(
            "KST_SOURCE_TARGET_NOT_FOUND",
            `No collection of this basis is named ${name}`,
            "reread-source-basis",
            {
              component: "application_write",
              reason: "missing-target",
              target: formatApplicationNodeIdV1({ form: "collection", name }),
              index,
            },
          ),
        };
      }
      /**
       * An assembly's recorded `fields` rows as a write of the parameter sends them: a row naming a
       * field the declaration no longer holds (a source edit removed it) names nothing and is left
       * out (`gone`), as an assembly update leaves it out; the stale-fields row reports it.
       */
      const declaredRowsOf = <Row extends JsonValue>(
        owner: { readonly assembly: string; readonly param: string },
        rows: readonly Row[],
      ): {
        readonly kept: readonly Row[];
        readonly stale?: readonly CatalogStaleFieldsV1[];
      } => {
        const nameOf = (row: JsonValue) =>
          row !== null && typeof row === "object" && !Array.isArray(row)
            ? (row as { readonly name?: JsonValue }).name
            : undefined;
        const declares = (row: JsonValue) => {
          const field = nameOf(row);
          return (
            collection.fields === "unreadable" ||
            typeof field !== "string" ||
            collection.fields.some((one) => one.name === field)
          );
        };
        const gone = rows.filter((row) => !declares(row));
        return {
          kept: rows.filter(declares),
          ...(gone.length === 0
            ? {}
            : {
                stale: [
                  {
                    id: owner.assembly,
                    collection: name,
                    address: `params.${owner.param}`,
                    fields: gone.map((row) => nameOf(row) as string),
                    entries: gone,
                  },
                ],
              }),
        };
      };
      let fields: readonly NfCollectionFieldV1[];
      try {
        fields = !named
          ? entry.fields.map((row, position) =>
              !isApplicationRefV1(row.collection) ? row : { ...row, collection: `ref:${position}` },
            )
          : entry.fields.map((row, position) =>
              !isApplicationRefV1(row.collection)
                ? row
                : {
                    ...row,
                    collection: collectionNamed(
                      row.collection,
                      `operations[${index}].fields[${position}].collection`,
                      index,
                    ),
                  },
            );
      } catch (error) {
        if (error instanceof BatchRefusal) return { diagnostic: error.diagnostic };
        throw error;
      }
      const { owner } = collection;
      const path = collection.declaration.path;
      const target = (detail: string) => ({
        diagnostic: userDiagnostic(
          "KST_SOURCE_OPERATION_INAPPLICABLE",
          detail,
          "fix-source-operation",
          {
            index,
            operation: "collection.field.add",
            reason: "target",
            detail,
          },
        ),
      });
      const refusal = (reason: string, message: string, field: string, rule?: string) => ({
        diagnostic: userDiagnostic(
          "KST_COLLECTION_FIELD_ADD_REFUSED",
          message,
          "fix-collection-field",
          {
            path,
            collection: name,
            reason,
            field,
            ...(rule === undefined ? {} : { rule }),
            index,
          },
        ),
      });
      /**
       * A field add that changes the values of enum field `field` (adds, renames or removes them):
       * its owner's write gives the field `values` and its default under a new name (an assembly
       * its fields parameter, a collection instance its fields slot, both allowed to rename or
       * remove values by `enumChanges`; ordinary source an NF `expression.replace` of the field's
       * `values` array, and of its `colors` and `default` where they name a renamed or removed
       * value), and each template instance outside that write whose slots hold the field's values
       * (`collectionEnumValuePlacesV1`: a board's columns, a form's options, a filter's choices)
       * writes them, as a field add writes a list. The owning assembly's parts follow its update.
       * On a part of another assembly, a slot every plan of the part derives from the schema (one
       * the fill computes, or a `derived` list) is cleared, so the part's update derives it from the
       * new values, as a later plan would (skipped `blocked` on a part whose update refuses); any
       * other is skipped `borrowed`. Ordinary source whose values, colors or default are not
       * literals there, or given colors, and a template that fixes the field, refuse
       * KST_COLLECTION_FIELD_ADD_REFUSED `enum-values`.
       */
      const enumValuesAdd = (
        change: Extract<EnumValuesChangeV1, { readonly kind: "changed" }>,
      ): FieldAddLowered | { readonly diagnostic: ProgramDiagnostic } => {
        const { field, values } = change;
        // The colors the consumers show: ordinary source keeps its declared colors.
        let colors: Readonly<Record<string, string>> | undefined = change.colors;
        const descriptor = (recorded: JsonValue): JsonValue => ({
          ...(recorded as Readonly<Record<string, JsonValue>>),
          values: [...values],
          colors: { ...change.colors },
          ...(change.default === undefined ? {} : { default: change.default }),
        });
        // Only a rename or a removal needs the owner's update to drop declared values.
        const enumChanges =
          Object.keys(change.renames).length === 0 && change.removed.length === 0
            ? {}
            : { enumChanges: [{ collection: name, field }] };
        let write: FieldAddLowered["owner"];
        let follows: (place: CollectionEnumValuePlaceV1) => boolean;
        let stale: readonly CatalogStaleFieldsV1[] | undefined;
        if (owner.kind === "assembly") {
          if (!Array.isArray(owner.recorded))
            return target(
              `parameter ${owner.param} of assembly ${owner.assembly} does not record a list of fields, which needs a repair first`,
            );
          const rows = declaredRowsOf(owner, owner.recorded);
          stale = rows.stale;
          write = {
            kind: "assembly-update",
            id: owner.assembly,
            params: {
              [owner.param]: rows.kept.map((row) =>
                row !== null && typeof row === "object" && !Array.isArray(row) && row.name === field
                  ? descriptor(row)
                  : row,
              ),
            },
            ...enumChanges,
          };
          follows = (place) => place.assembly?.id === owner.assembly;
        } else if (owner.kind === "instance") {
          const value = Object.fromEntries(
            Object.entries(owner.recorded).map(([key, row]) => [
              key,
              key === field ? descriptor(row) : row,
            ]),
          );
          write = {
            kind: "update",
            id: owner.instance,
            fills: { [owner.slot]: { kind: "literal", value: value as never } },
            ...enumChanges,
          };
          follows = (place) => place.instance === owner.instance;
        } else if (owner.kind === "source") {
          const nf = basis.retained.normalized.files.find((file) => file.path === path)?.nf;
          const nodeOf = (member: "values" | "colors" | "default") =>
            nf === undefined
              ? undefined
              : collectionEnumValuesNodeV1(nf, collection.declaration.index, field, member);
          const node = nodeOf("values");
          if (node === undefined || change.explicit)
            return refusal(
              "enum-values",
              node === undefined
                ? `collection ${name} in ${path} gives the values of ${field} as something other than an array literal, and collection.field.add changes only an array literal: change the values in that file with source_edit`
                : `collection ${name} is declared in ordinary source in ${path}, where collection.field.add changes the values but not their colors: send the field without colors, then set colors in that file with source_edit`,
              field,
            );
          const declared =
            collection.fields === "unreadable"
              ? undefined
              : collection.fields.find((row) => row.name === field)?.descriptor;
          const own = declared?.type === "enum" ? declared : undefined;
          // Ordinary source keeps its declared colors: a renamed value's under its new name unless
          // that name has its own, a removed value's dropped.
          colors =
            own?.colors === undefined
              ? undefined
              : Object.fromEntries(
                  Object.entries(own.colors).flatMap(([value, color]) => {
                    const to = Object.hasOwn(change.renames, value)
                      ? change.renames[value]!
                      : value;
                    return values.includes(to) && (to === value || !Object.hasOwn(own.colors!, to))
                      ? [[to, color] as const]
                      : [];
                  }),
                );
          const replaced: { member: "values" | "colors" | "default"; source: string }[] = [
            { member: "values", source: JSON.stringify(values) },
          ];
          if (colors !== undefined && canonicalJson(colors) !== canonicalJson(own!.colors!))
            replaced.push({ member: "colors", source: JSON.stringify(colors) });
          if (
            change.default !== undefined &&
            canonicalJson(change.default) !== canonicalJson(own?.default ?? null)
          )
            replaced.push({ member: "default", source: JSON.stringify(change.default) });
          const operations: NfOperationV1[] = [];
          for (const row of replaced) {
            const at = nodeOf(row.member);
            if (at === undefined)
              return refusal(
                "enum-values",
                `collection ${name} in ${path} gives the ${row.member} of ${field} as something other than a literal, and collection.field.add changes only a literal: change the values in that file with source_edit`,
                field,
              );
            operations.push({
              kind: "expression.replace",
              target: { kind: "node", path, id: at.id, occurrence: at.occurrence },
              source: row.source,
            });
          }
          write = { kind: "nf-edit", operations };
          follows = () => false;
        } else {
          const instance = owner.kind === "none" ? owner.instance : undefined;
          return refusal(
            "enum-values",
            `collection ${name} is code of template instance ${instance ?? ""}, whose template fixes the values of ${field}. To change its values, send {"kind":"instance.detach","id":${JSON.stringify(instance ?? "")}} (its code becomes ordinary source; stored records stay), then send this collection.field.add again`,
            field,
          );
        }
        const { core, resolveItem } = collectionsAtBasis();
        const consumers = new Map<string, FieldAddWrite[]>();
        const places: ApplicationFieldPlaceV1[] = [];
        const derived = new Set(
          collection.places.flatMap((place) =>
            place.class === "derived" ? [`${place.instance}\0${place.address}`] : [],
          ),
        );
        const blocked = collectionBlockedInstancesV1(collection);
        for (const place of collectionEnumValuePlacesV1({
          instances: core,
          resolveItem,
          collection: name,
          field,
          values,
          ...(colors === undefined ? {} : { colors }),
        })) {
          const at = { instance: place.instance, address: place.address, template: place.template };
          const rederived =
            place.assembly !== undefined &&
            (place.computed === true || derived.has(`${place.instance}\0${place.address}`));
          if (follows(place)) places.push({ ...at, outcome: "follows" });
          else if (place.assembly !== undefined && !rederived)
            places.push({ ...at, outcome: "skipped", reason: "borrowed" });
          else if (rederived && blocked.has(place.instance)) places.push(blockedPlace(at));
          else {
            consumers.set(place.instance, [
              ...(consumers.get(place.instance) ?? []),
              { address: place.address, value: rederived ? null : place.value },
            ]);
            places.push({ ...at, outcome: "written" });
          }
        }
        return { owner: write, consumers, places, ...(stale === undefined ? {} : { stale }) };
      };
      /**
       * A field add that sets the decimals of declared number fields (`changes`, by field; undefined
       * removes them): the owner's write gives each field's descriptor its decimals (an assembly
       * its fields parameter, a collection instance its fields slot, ordinary source an NF
       * `expression.property.set` of each descriptor's `decimals` member), and each template instance
       * outside that write with a `decimals` slot over the collection (`collectionDecimalsPlacesV1`)
       * clears it, so its update computes it again from the schema (`written`; skipped `blocked`
       * where that update refuses), the owning assembly's parts included: the parameter changes no
       * slot of theirs, so its update plans none of them again. A descriptor that is no object
       * literal, and a template that fixes the field, refuse `decimals`.
       */
      const decimalsSet = (
        changes: ReadonlyMap<string, number | undefined>,
      ): FieldAddLowered | { readonly diagnostic: ProgramDiagnostic } => {
        const descriptor = (
          field: string,
          recorded: JsonValue,
        ): Readonly<Record<string, JsonValue>> => {
          const { decimals: _, ...rest } = recorded as Readonly<Record<string, JsonValue>>;
          const decimals = changes.get(field);
          return decimals === undefined ? rest : { ...rest, decimals };
        };
        // A template that fixes the fields refuses naming the first.
        const field = [...changes.keys()][0]!;
        let write: FieldAddLowered["owner"];
        let follows: (place: {
          readonly instance: string;
          readonly assembly?: { readonly id: string };
        }) => boolean;
        let stale: readonly CatalogStaleFieldsV1[] | undefined;
        if (owner.kind === "assembly") {
          if (!Array.isArray(owner.recorded))
            return target(
              `parameter ${owner.param} of assembly ${owner.assembly} does not record a list of fields, which needs a repair first`,
            );
          const rows = declaredRowsOf(owner, owner.recorded);
          stale = rows.stale;
          write = {
            kind: "assembly-update",
            id: owner.assembly,
            params: {
              [owner.param]: rows.kept.map((row) =>
                row !== null &&
                typeof row === "object" &&
                !Array.isArray(row) &&
                typeof row.name === "string" &&
                changes.has(row.name)
                  ? descriptor(row.name, row)
                  : row,
              ),
            },
          };
          // Its parts' lists take nothing new from the parameter, so their decimals are cleared too.
          follows = () => false;
        } else if (owner.kind === "instance") {
          const value = Object.fromEntries(
            Object.entries(owner.recorded).map(([key, row]) => [
              key,
              changes.has(key) ? descriptor(key, row) : row,
            ]),
          );
          write = {
            kind: "update",
            id: owner.instance,
            fills: { [owner.slot]: { kind: "literal", value: value as never } },
          };
          follows = (place) => place.instance === owner.instance;
        } else if (owner.kind === "source") {
          const nf = basis.retained.normalized.files.find((file) => file.path === path)?.nf;
          const operations: NfOperationV1[] = [];
          for (const [changed, decimals] of changes) {
            const node =
              nf === undefined
                ? undefined
                : collectionEnumValuesNodeV1(
                    nf,
                    collection.declaration.index,
                    changed,
                    "descriptor",
                  );
            if (node === undefined)
              return refusal(
                "decimals",
                `collection ${name} in ${path} gives field ${changed} as something other than an object literal, and collection.field.add changes only an object literal: set decimals on that field in that file with source_edit`,
                changed,
              );
            // Only the decimals member: the descriptor's other members, layout and comments stay.
            operations.push({
              kind: "expression.property.set",
              target: { kind: "node", path, id: node.id, occurrence: node.occurrence },
              key: "decimals",
              ...(decimals === undefined ? {} : { value: decimals }),
            });
          }
          write = { kind: "nf-edit", operations };
          follows = () => false;
        } else {
          const instance = owner.kind === "none" ? owner.instance : undefined;
          return refusal(
            "decimals",
            `collection ${name} is code of template instance ${instance ?? ""}, whose template fixes field ${field}. To set its decimals, send {"kind":"instance.detach","id":${JSON.stringify(instance ?? "")}} (its code becomes ordinary source; stored records stay), then send this collection.field.add again`,
            field,
          );
        }
        const { core, resolveItem } = collectionsAtBasis();
        const blocked = collectionBlockedInstancesV1(collection);
        const consumers = new Map<string, FieldAddWrite[]>();
        const places: ApplicationFieldPlaceV1[] = [];
        for (const place of collectionDecimalsPlacesV1({
          instances: core,
          resolveItem,
          collection: name,
        })) {
          const at = { instance: place.instance, address: place.address, template: place.template };
          if (follows(place)) places.push({ ...at, outcome: "follows" });
          else if (blocked.has(place.instance)) places.push(blockedPlace(at));
          else {
            consumers.set(place.instance, [
              ...(consumers.get(place.instance) ?? []),
              { address: place.address, value: null },
            ]);
            places.push({ ...at, outcome: "written" });
          }
        }
        return { owner: write, consumers, places, ...(stale === undefined ? {} : { stale }) };
      };
      // An entry naming declared number fields with only other decimals sets them
      // (`collectionDecimalsChangeOfV1`); an owner that needs a repair refuses with it first.
      const decimalsChange =
        collection.fields === "unreadable" ||
        (owner.kind === "none" && owner.reason === "needs-repair")
          ? undefined
          : collectionDecimalsChangeOfV1(collection.fields, entry.fields);
      if (decimalsChange !== undefined)
        return decimalsSet(new Map(decimalsChange.map((row) => [row.field, row.decimals])));
      // An entry naming a declared field changes the values of that enum field
      // (`enumValuesChangeOfV1`); an owner that needs a repair refuses with it first.
      const change =
        collection.fields === "unreadable" ||
        (owner.kind === "none" && owner.reason === "needs-repair")
          ? ({ kind: "none" } as const)
          : enumValuesChangeOfV1(
              name,
              collection.fields,
              entry.fields as unknown as readonly Readonly<Record<string, unknown>>[],
              // A project's save counts the records holding a value left out unnamed.
              basis.project !== undefined,
            );
      if (change.kind === "refused")
        return change.rule === undefined
          ? refusal("enum-values", change.message, change.field)
          : refusal("invalid-field", change.message, change.field, change.rule);
      if (
        change.kind === "changed" &&
        change.unnamed.length > 0 &&
        collection.fields !== "unreadable"
      ) {
        // A template instance naming a value left out unnamed, or instances it cannot read, keep
        // the rename-or-remove refusal.
        const { core } = collectionsAtBasis();
        const listed = core.list();
        const reads =
          listed.kind !== "listed"
            ? undefined
            : listed.instances.map((row) => ({ id: row.id, read: core.read(row.id) }));
        const named = enumValueNamedByInstanceV1(
          reads === undefined || reads.some((row) => row.read.kind !== "read")
            ? undefined
            : reads.map((row) => ({
                id: row.id,
                fills: (row.read as Extract<typeof row.read, { kind: "read" }>).instance.record
                  .fills,
              })),
          name,
          change.unnamed,
          (
            collection.fields.find((row) => row.name === change.field)?.descriptor as
              | { readonly values?: readonly string[] }
              | undefined
          )?.values ?? change.unnamed,
        );
        const strict =
          named === undefined
            ? undefined
            : enumValuesChangeOfV1(
                name,
                collection.fields,
                entry.fields as unknown as readonly Readonly<Record<string, unknown>>[],
              );
        if (strict?.kind === "refused")
          return refusal("enum-values", `${strict.message} ${named!}`, strict.field);
      }
      if (change.kind === "changed") {
        const lowered = enumValuesAdd(change);
        if ("diagnostic" in lowered) return lowered;
        const sent = entry.fields.find((row) => row.name === change.field)!;
        return {
          ...lowered,
          ...(change.unnamed.length === 0
            ? {}
            : {
                rewrites: [
                  enumValueRemovedRewriteV1(
                    sent as unknown as Readonly<Record<string, unknown>>,
                    change.unnamed,
                    change.field,
                    name,
                  ),
                ],
              }),
          ...(change.merges.length === 0
            ? {}
            : {
                enumMerges: {
                  collection: name,
                  field: change.field,
                  values: change.values,
                  merges: change.merges,
                },
              }),
        };
      }
      // Any other entry naming a declared field refuses `name-taken` with that field's declaration
      // and the writes that change it (`fieldTakenMessage`).
      const declaredField =
        collection.fields === "unreadable" ||
        (owner.kind === "none" && owner.reason === "needs-repair")
          ? undefined
          : collection.fields.find((row) => entry.fields.some((asked) => asked.name === row.name));
      if (declaredField !== undefined)
        return refusal(
          "name-taken",
          fieldTakenMessage(
            collection,
            declaredField,
            owner.kind === "assembly" ? owner.assembly : undefined,
            entry.fields,
          ),
          declaredField.name,
        );
      if (named && owner.kind !== "source") {
        // A link's target the basis does not hold is one an entry before it creates.
        const targets = new Set(
          [...made.values()].flatMap((row) =>
            row.kind === "assembly"
              ? [...row.parts.values()].flatMap((part) => part.collection ?? [])
              : (row.collection ?? []),
          ),
        );
        const missing = fields.find(
          (row, position) =>
            linked(entry.fields[position]!) &&
            !isApplicationRefV1(entry.fields[position]!.collection) &&
            !Object.hasOwn(basis.current.schema.collections, row.collection as string) &&
            !targets.has(row.collection as string),
        );
        if (missing !== undefined)
          return refusal(
            "missing-target",
            `field ${JSON.stringify(missing.name)} targets unknown collection ${JSON.stringify(missing.collection)}`,
            missing.name,
          );
      }
      /** The stand-in each reference names before planning, and its collection. */
      const standIns = new Map<string, string>(
        entry.fields.flatMap((row, position) =>
          named && isApplicationRefV1(row.collection)
            ? [[`ref:${position}`, fields[position]!.collection as string] as const]
            : [],
        ),
      );
      const renamed = (value: JsonValue): JsonValue =>
        typeof value === "string"
          ? (standIns.get(value) ?? value)
          : Array.isArray(value)
            ? value.map(renamed)
            : value !== null && typeof value === "object"
              ? Object.fromEntries(Object.entries(value).map(([key, row]) => [key, renamed(row)]))
              : value;
      const placed = (
        write: FieldAddLowered["owner"],
        descriptors: readonly NfCollectionFieldV1[],
      ): FieldAddLowered | { readonly diagnostic: ProgramDiagnostic } => {
        if (named) {
          const before = fieldAdds.get(index)!;
          const lowered: FieldAddLowered = {
            owner: write,
            consumers: new Map(
              [...before.consumers].map(([id, writes]) => [
                id,
                writes.map((write) => ({
                  address: write.address,
                  value: renamed(write.value),
                })),
              ]),
            ),
            places: before.places.map((place) =>
              "update" in place && place.update !== undefined
                ? { ...place, update: renamed(place.update as never) as never }
                : place,
            ),
            ...(before.stale === undefined ? {} : { stale: before.stale }),
            ...(before.headers === undefined
              ? {}
              : {
                  headers: {
                    fields: before.headers.fields,
                    writes: before.headers.writes.map((row) => ({
                      ...row,
                      write: renamed(row.write),
                    })),
                  },
                }),
          };
          namedAdds.set(index, lowered);
          return lowered;
        }
        // Each link may target the stand-ins and the collections the basis lacks, which the named lowering checks.
        const read = fieldAddPlaces(
          collection,
          descriptors,
          pending.map((row) =>
            isApplicationRefV1(row.collection)
              ? `ref:${entry.fields.indexOf(row)}`
              : (row.collection as string),
          ),
          owner.kind !== "source",
        );
        if (read.kind === "places") {
          const headers = fieldAddHeaders(
            collection,
            descriptors,
            owner.kind === "assembly" ? owner.assembly : undefined,
            read.lowered,
          );
          return { owner: write, ...read.lowered, ...(headers === undefined ? {} : { headers }) };
        }
        if (read.refused.reason === "unreadable")
          return target(`the fields of collection ${name} cannot be read`);
        const { reason, field, rule, message } = read.refused;
        return reason === "invalid-field"
          ? refusal(reason, message, field, rule)
          : refusal(reason, message, field);
      };
      if (owner.kind === "source")
        return placed(
          {
            kind: "nf-edit",
            operations: [
              {
                kind: "collection.field.add",
                module: { kind: "module", path },
                collection: name,
                fields,
              },
            ],
          },
          fields,
        );
      if (owner.kind === "none") {
        if (owner.reason === "needs-repair" && owner.repair !== undefined)
          return {
            diagnostic: userDiagnostic(owner.repair.code, owner.repair.cause, owner.repair.id, {
              ...owner.repair.params,
            }),
          };
        if (owner.reason !== "template-instance") {
          // The instance's own update refusal names its repair (a hand-edited one's detach or discard).
          const refused =
            owner.instance === undefined
              ? undefined
              : collectionsAtBasis().core.update(owner.instance);
          const cause =
            owner.assembly !== undefined && owner.missing !== undefined
              ? missingPartCause(owner.assembly, owner.missing)
              : refused?.kind === "refused"
                ? refused.diagnostics[0]?.message.replace(/\.$/u, "")
                : undefined;
          return target(
            `collection ${name} belongs to ${owner.instance !== undefined ? `template instance ${owner.instance}` : `assembly ${owner.assembly}`}, which needs a repair first${cause === undefined ? "" : `: ${cause}. Then send this collection.field.add again.`}`,
          );
        }
        // A field the instance's template adds by a boolean fill (Tasks' `dueDate`) with the same
        // declaration is that fill's update; a slot inside the field's descriptor takes the field
        // add's member it fills (`assigneeCollection` its `collection`), else the update names it.
        const table = updateTableOf(owner.instance);
        const optional =
          table === undefined
            ? new Map<string, TemplateOptionalFieldV1>()
            : templateCollectionOptionalFieldsV1(table);
        const fills: Record<string, { readonly kind: "literal"; readonly value: JsonValue }> = {};
        const added: string[] = [];
        const unfilled: string[] = [];
        const parts: string[] = [];
        const rest: string[] = [];
        /** Each new field as its fill declares it, which the collection will hold. */
        const declared: NfCollectionFieldV1[] = [];
        for (const row of fields) {
          const field = optional.get(row.name);
          if (field === undefined) {
            rest.push(row.name);
            continue;
          }
          if (field.type !== undefined && field.type !== row.type) {
            parts.push(
              `its fill ${field.slot} adds ${row.name} as a ${field.type}, not a ${row.type as string}`,
            );
            continue;
          }
          added.push(row.name);
          fills[field.slot] = { kind: "literal", value: true };
          const declaration: Record<string, JsonValue> = { ...field.descriptor };
          for (const companion of field.companions) {
            const value =
              companion.member === undefined
                ? undefined
                : (row as unknown as Readonly<Record<string, JsonValue | undefined>>)[
                    companion.member
                  ];
            if (value === undefined) unfilled.push(companion.slot);
            else {
              fills[companion.slot] = { kind: "literal", value };
              declaration[companion.member!] = value;
            }
          }
          // `required` left out is false; any other member left out on one side differs.
          const { name: _name, ...requested } = row as unknown as Readonly<
            Record<string, JsonValue>
          >;
          const differs = [...new Set([...Object.keys(requested), ...Object.keys(declaration)])]
            .filter((member) =>
              member === "required"
                ? (requested.required === true) !== (declaration.required === true)
                : canonicalJson(requested[member] ?? null) !==
                  canonicalJson(declaration[member] ?? null),
            )
            .sort();
          if (differs.length > 0)
            parts.push(
              `its fill ${field.slot} adds ${row.name} as ${JSON.stringify(declaration)}, which differs from the request in ${differs.join(", ")}`,
            );
          declared.push({ name: row.name, ...declaration } as unknown as NfCollectionFieldV1);
        }
        if (rest.length === 0 && parts.length === 0 && unfilled.length === 0)
          return placed({ kind: "update", id: owner.instance, fills }, declared);
        const update = { kind: "instance.update", id: owner.instance, changes: { fills } };
        if (added.length > 0)
          parts.unshift(
            `its template adds ${added.join(", ")} by a fill: send ${JSON.stringify(update)} instead` +
              (unfilled.length === 0 ? "" : `, with fills for ${unfilled.join(", ")} too`),
          );
        if (rest.length > 0)
          parts.push(
            `no fill adds ${rest.join(", ")}: add ${rest.length === 1 ? "it" : "them"} as a source edit of ${path}, which a later update of ${owner.instance} keeps unless it changes the same code`,
          );
        const detail = `collection ${name} is code of template instance ${owner.instance}; ${parts.join("; ")}`;
        return {
          diagnostic: userDiagnostic(
            "KST_SOURCE_OPERATION_INAPPLICABLE",
            detail,
            "fix-source-operation",
            {
              index,
              operation: "collection.field.add",
              reason: "target",
              detail,
              ...(added.length === 0 ? {} : { update: update as unknown as JsonValue }),
            },
          ),
        };
      }
      const recorded = owner.kind === "instance" ? owner.recorded : owner.fields;
      if (owner.kind === "assembly") {
        if (!Array.isArray(owner.recorded))
          return target(
            `parameter ${owner.param} of assembly ${owner.assembly} does not record a list of fields, which needs a repair first`,
          );
        // A recorded field the declaration no longer holds (a source edit removed it) names nothing: the
        // update the field add writes leaves it out, as an assembly update leaves out a recorded one.
        // One the field add gives again takes the recorded entry's place, so the recorded order holds.
        const nameOf = (row: JsonValue) => {
          const name =
            row !== null && typeof row === "object" && !Array.isArray(row)
              ? (row as { readonly name?: JsonValue }).name
              : undefined;
          return typeof name === "string" ? name : undefined;
        };
        const declares = (row: JsonValue) =>
          collection.fields === "unreadable" ||
          nameOf(row) === undefined ||
          collection.fields.some((field) => field.name === nameOf(row));
        const given = fields as unknown as JsonValue[];
        const held: readonly JsonValue[] = owner.recorded;
        const readded = (row: JsonValue) => given.find((field) => nameOf(field) === nameOf(row));
        const gone = held.filter((row) => !declares(row) && readded(row) === undefined);
        // The field add names each removed field it gives again: the update puts it back.
        const back = held.flatMap((row) =>
          declares(row) || readded(row) === undefined ? [] : [nameOf(row)!],
        );
        const lowered = placed(
          {
            kind: "assembly-update",
            id: owner.assembly,
            params: {
              [owner.param]: [
                ...held.flatMap((row) => (declares(row) ? [row] : (readded(row) ?? []))),
                ...given.filter((field) => !held.some((row) => nameOf(row) === nameOf(field))),
              ],
            },
            ...(back.length === 0
              ? {}
              : { restores: back.map((field) => ({ collection: name, field })) }),
          },
          fields,
        );
        return "diagnostic" in lowered || gone.length === 0
          ? lowered
          : {
              ...lowered,
              stale: [
                {
                  id: owner.assembly,
                  collection: name,
                  address: `params.${owner.param}`,
                  fields: gone.map((row) => nameOf(row)!),
                  entries: gone,
                },
              ],
            };
      }
      // The record sorts its keys, so the declared order is written, then the new fields.
      const declared =
        collection.fields === "unreadable"
          ? Object.keys(recorded)
          : collection.fields
              .map((row) => row.name)
              .filter((field) => Object.hasOwn(recorded, field));
      const value = Object.fromEntries([
        ...declared.map((field) => [field, recorded[field]!] as const),
        ...Object.entries(recorded).filter(([field]) => !declared.includes(field)),
        ...fields.map(({ name, ...descriptor }) => [name, descriptor] as const),
      ]);
      return placed(
        {
          kind: "update",
          id: owner.instance,
          fills: { [owner.slot]: { kind: "literal", value: value as never } },
        },
        fields,
      );
    };
    /**
     * What a field add of `descriptors` does at each place of `collection` (`collectionFieldPlacesV1`,
     * `links` its other link targets): a stored list that takes them, on an instance outside
     * assemblies, of a create form, an edit form, a list, a detail or a CSV export or import, is
     * written; a filter bar (a chosen subset) and a list on its default columns are skipped, and so
     * is a place that cannot take them, by its reason, a `blocked` one with the refusal its
     * instance's update gives. A place an assembly update derives follows. A stored list on a part
     * of the owning assembly, which an override or a blueprint value holds, is skipped `override`.
     * `update` is the `instance.update` that writes a skipped list alone, to send in a later write:
     * on an `override` place, a default list (with `override` on a part) and a `blocked` list
     * that would take them, a hand-edited one with `repair` discarding the hand edits. The read's refusal is the fields' own
     * (`checks`, a template owner's); a source owner's are the NF executor's, so a collection
     * declared in source with no place reads nothing.
     */
    /**
     * The `instance.update` that writes `value` at `address` of `instance` alone (`null` clears the
     * slot, so the update derives it), with `changes` beside its fills; undefined when the record
     * at the basis cannot be read or holds no node on the way.
     */
    const slotUpdateOf = (
      instance: string,
      address: string,
      value: JsonValue,
      changes: Record<string, JsonValue>,
    ) => {
      const held = collectionsAtBasis().core.read(instance);
      const fills =
        held.kind !== "read"
          ? undefined
          : instanceSlotOnlyV1(
              held.instance.record.fills,
              address,
              value === null ? (null as never) : { kind: "literal", value: value as never },
            );
      return fills === undefined
        ? undefined
        : { kind: "instance.update", id: instance, changes: { ...changes, fills } };
    };
    const fieldAddPlaces = (
      collection: CollectionV1,
      descriptors: readonly NfCollectionFieldV1[],
      links: readonly string[],
      checks: boolean,
    ):
      | { readonly kind: "places"; readonly lowered: Omit<FieldAddLowered, "owner"> }
      | {
          readonly kind: "refused";
          readonly refused: Extract<CollectionFieldPlacesResultV1, { readonly kind: "refused" }>;
        } => {
      const consumers = new Map<string, FieldAddWrite[]>();
      const places: ApplicationFieldPlaceV1[] = [];
      const none = { kind: "places", lowered: { consumers, places } } as const;
      if (
        !checks &&
        collection.places.length === 0 &&
        !descriptors.some((field) => field.type === "enum")
      )
        return none;
      const { core, resolveItem } = collectionsAtBasis();
      const read = collectionFieldPlacesV1({
        collection,
        fields: descriptors,
        schema: basis.current.schema,
        instances: core,
        resolveItem,
        links,
      });
      if (read.kind === "refused") return checks ? { kind: "refused", refused: read } : none;
      for (const row of read.places) {
        const { place } = row;
        if (place.class === "hand-written") {
          places.push({ module: place.module, outcome: "skipped", reason: "hand-written" });
          continue;
        }
        const at = { instance: place.instance, address: place.address, template: place.template };
        const slotUpdate = (value: readonly JsonValue[], changes: Record<string, JsonValue>) =>
          slotUpdateOf(place.instance, place.address, value, changes);
        /** An assembly part's list is written with `override`. */
        const overriding: Record<string, JsonValue> =
          place.assembly === undefined ? {} : { override: true };
        const skipped = (reason: FieldAddSkip, value?: readonly JsonValue[]) => {
          const refused = reason === "blocked" ? core.update(place.instance) : undefined;
          const repair = refused?.kind === "refused" ? refused.diagnostics[0] : undefined;
          // A hand-edited list is written by the update that discards the hand edits; a borrowing
          // part's list a parameter feeds, by that parameter's assembly.update.
          const update =
            value === undefined
              ? undefined
              : reason === "borrowed" && place.param !== undefined && place.assembly !== undefined
                ? {
                    kind: "assembly.update",
                    id: place.assembly.id,
                    changes: { params: { [place.param]: [...value] } },
                  }
                : slotUpdate(
                    value,
                    repair?.code === "KST_TEMPLATE_INSTANCE_DIVERGED"
                      ? { repair: { kind: "replace", discardEdits: true } }
                      : overriding,
                  );
          if (reason === "override" && update === undefined)
            throw new TypeError(
              `template instance ${place.instance} records no slot at ${place.address}`,
            );
          places.push({
            ...at,
            outcome: "skipped",
            reason,
            ...(repair === undefined
              ? {}
              : { repair: { code: repair.code, message: repair.message } }),
            ...(update === undefined ? {} : { update }),
          });
        };
        // A `derived` list on a part of a borrowing assembly that gains a new field is cleared in its
        // part's update, which derives it from the new schema as any later plan of the part would;
        // on `steps` that update refuses, as the owner's would on an `assembly` list.
        const wanted =
          place.source === "create-fields" || place.source === "edit-fields"
            ? descriptors.filter(
                (field) => !(field.type === "date" && field.stampWhen !== undefined),
              )
            : descriptors;
        if (
          place.class === "derived" &&
          (row.verdict === "derives" ||
            row.verdict === "refuses" ||
            (row.verdict === "cannot" &&
              row.reason === "kind" &&
              row.fields.length < wanted.length))
        )
          consumers.set(place.instance, [
            ...(consumers.get(place.instance) ?? []),
            { address: place.address, value: null },
          ]);
        if (row.verdict === "follows") places.push({ ...at, outcome: "follows" });
        else if (row.verdict === "derives") places.push({ ...at, outcome: "written" });
        // A filter bar that could hold the fields is a `filter` skip, a borrowed one too.
        else if (
          place.source === "filter-fields" &&
          (row.verdict === "takes" || row.reason === "borrowed")
        )
          skipped("filter");
        else if (row.verdict !== "takes")
          skipped(row.reason, row.verdict === "cannot" && "value" in row ? row.value : undefined);
        else if (place.class === "default-list") skipped("default-list", row.value);
        else if (place.assembly !== undefined) skipped("override", row.value);
        else {
          consumers.set(place.instance, [
            ...(consumers.get(place.instance) ?? []),
            { address: place.address, value: row.value },
          ]);
          places.push({ ...at, outcome: "written" });
        }
      }
      // A new enum field joins the value colors, and a number field with decimals the decimals, the
      // read lists (`colors`): each slot is cleared in its instance's update, which computes it
      // again from the schema; a `blocked` one reads skipped `blocked`.
      for (const { instance, address, template, blocked } of read.derived) {
        const at = { instance, address, template };
        if (blocked === true) {
          places.push(blockedPlace(at));
          continue;
        }
        consumers.set(instance, [...(consumers.get(instance) ?? []), { address, value: null }]);
        places.push({ ...at, outcome: "written" });
      }
      // A create form the root's asked-fields slot narrows shows a new field only once that slot
      // names it: the slot is skipped `asked`, with the update that adds the fields to it, on an
      // assembly part whose blueprint feeds the slot from a parameter (CRUD's createFields) that
      // parameter's. The field add never changes it, since the narrowing is a choice.
      const asking = new Set(
        read.places.flatMap(({ place }) =>
          place.class !== "hand-written" &&
          place.source === "create-fields" &&
          ASKED_FORMS.has(place.template.slice("library:".length)) &&
          places.some(
            (row) =>
              "address" in row &&
              row.instance === place.instance &&
              row.address === place.address &&
              (row.outcome === "written" || row.outcome === "follows"),
          )
            ? [place]
            : [],
        ),
      );
      const asked = new Set<string>();
      for (const place of asking) {
        if (asked.has(place.instance)) continue;
        asked.add(place.instance);
        const held = core.read(place.instance);
        if (held.kind !== "read") continue;
        const { record } = held.instance;
        const slot = resolveItem(record.item)?.table.slots.find(
          (row) => row.from === "asked-fields",
        );
        const fill =
          slot === undefined
            ? undefined
            : (record.fills[slot.id] as { readonly kind?: JsonValue; readonly value?: JsonValue });
        if (slot === undefined || fill?.kind !== "literal" || !Array.isArray(fill.value)) continue;
        const recorded = fill.value as readonly JsonValue[];
        // A stamped date is in no form.
        const missing = descriptors
          .filter((row) => !(row.type === "date" && row.stampWhen !== undefined))
          .map((row) => row.name)
          .filter((name) => !recorded.includes(name));
        if (missing.length === 0) continue;
        const widened = [...recorded, ...missing];
        const assembly =
          place.assembly === undefined ? undefined : core.assembly(place.assembly.id);
        const fed =
          assembly?.kind !== "assembly"
            ? undefined
            : blueprints().find((row) => row.name === assembly.assembly.blueprint.name)?.parts[
                place.assembly!.part
              ]?.fills[slot.id];
        const param = fed !== undefined && "param" in fed ? fed.param : undefined;
        const update =
          param !== undefined
            ? {
                kind: "assembly.update",
                id: place.assembly!.id,
                changes: { params: { [param]: widened } },
              }
            : slotUpdateOf(
                place.instance,
                slot.id,
                widened,
                place.assembly === undefined ? {} : { override: true },
              );
        places.push({
          instance: place.instance,
          address: slot.id,
          template: record.item,
          outcome: "skipped",
          reason: "asked",
          ...(update === undefined ? {} : { update }),
        });
      }
      // A new boolean field can show as a label beside each title of a list whose badges slot
      // (`badge-fields`) an assembly parameter feeds as is (CRUD's `badges`): each such slot whose
      // recorded parameter does not name every new boolean is skipped `badges`, with that
      // parameter's assembly.update, its recorded badges then one per unnamed new boolean,
      // labelled as the assembly's labels parameter or the field's readable label. The field add
      // never sets it.
      const booleans = descriptors.filter((row) => row.type === "boolean").map((row) => row.name);
      const badged = new Set<string>();
      for (const { place } of booleans.length === 0 ? [] : read.places) {
        if (
          place.class === "hand-written" ||
          place.class === "blocked" ||
          place.assembly === undefined
        )
          continue;
        const slot = resolveItem(place.template)?.table.slots.find(
          (row) => row.from === "badge-fields",
        );
        if (slot === undefined) continue;
        const at = `${place.address.slice(0, place.address.length - place.slot.length)}${slot.id}`;
        if (badged.has(`${place.instance}\0${at}`)) continue;
        badged.add(`${place.instance}\0${at}`);
        const assembly = core.assembly(place.assembly.id);
        const held = core.read(place.instance);
        if (assembly.kind !== "assembly" || held.kind !== "read") continue;
        const { blueprint: pin, params } = assembly.assembly;
        const blueprint = blueprints().find(
          (row) => row.name === pin.name && row.version === pin.version,
        );
        const param =
          blueprint === undefined
            ? undefined
            : blueprintPartSlotParamV1(
                blueprint,
                place.assembly.part,
                held.instance.record.overrides,
                place.node,
                slot.id,
              );
        const recorded = param === undefined ? undefined : (params[param] ?? []);
        if (!Array.isArray(recorded)) continue;
        const shown = new Set(
          recorded.map((row) =>
            row !== null && typeof row === "object" && !Array.isArray(row) ? row.field : undefined,
          ),
        );
        const unshown = booleans.filter((name) => !shown.has(name));
        if (unshown.length === 0) continue;
        const labelsParam = Object.entries(blueprint!.params).find(
          ([, decl]) => decl.kind === "labels",
        )?.[0];
        const labels = labelsParam === undefined ? undefined : params[labelsParam];
        const labelOf = (name: string): string => {
          const given =
            labels !== null && typeof labels === "object" && !Array.isArray(labels)
              ? (labels as Readonly<Record<string, JsonValue>>)[name]
              : undefined;
          return typeof given === "string" && given.trim() !== "" ? given : readableLabel(name);
        };
        places.push({
          instance: place.instance,
          address: at,
          template: place.template,
          outcome: "skipped",
          reason: "badges",
          update: {
            kind: "assembly.update",
            id: place.assembly.id,
            changes: {
              params: {
                [param!]: [
                  ...recorded,
                  ...unshown.map((name) => ({ field: name, label: labelOf(name) })),
                ],
              },
            },
          },
        });
      }
      return none;
    };
    /** The field adds that lower to a catalog update, whose change issues catalog evidence. */
    const catalogFieldAdds = new Set<number>();
    /**
     * An override conflict of a field add that lowered to its assembly's update, which the field
     * add cannot resolve: it names that `assembly.update`, whose `changes.resolutions` takes the key.
     */
    const fieldAddConflictAt = (
      refused: readonly number[],
      diagnostic: ProgramDiagnostic,
    ): ProgramDiagnostic => {
      if (diagnostic.code !== "KST_ASSEMBLY_OVERRIDE_CONFLICT") return diagnostic;
      // The field add, alone or with the assembly.update merged into its write (`fieldAddBatch`).
      const index = refused.find((at) => catalogFieldAdds.has(at));
      const others = refused.filter((at) => at !== index);
      if (
        index === undefined ||
        others.length > 1 ||
        (others.length === 1 && expansion?.carriers.get(others[0]!) !== index)
      )
        return diagnostic;
      // A field add whose owner write runs after every entry is read at that trailing entry.
      const carrier = expansion?.carriers.get(index);
      const owned =
        carrier !== undefined &&
        expansion!.trailing[carrier - (expansion!.entries.length - expansion!.trailing.length)]
          ?.owner === true;
      const query =
        resolve === undefined ? batchEntries[index] : batchResolve!(owned ? carrier : index);
      if (query === undefined || query.kind !== "assembly-update") return diagnostic;
      const params = diagnostic.repair.params ?? {};
      const key = `${params.part as string}:${params.address as string}`;
      // A merged update's resolutions stay in the update the hint names.
      const update = {
        kind: "assembly.update",
        id: query.id,
        changes: {
          params: query.params,
          ...(query.resolutions === undefined ? {} : { resolutions: query.resolutions }),
        },
      };
      return {
        ...diagnostic,
        message: `${diagnostic.message}. collection.field.add takes no resolutions: send ${JSON.stringify(update)} with changes.resolutions["${key}"] ${others.length === 0 ? "instead" : `in place of entries ${refused[0]} and ${refused[1]}`}`,
        repair: {
          ...diagnostic.repair,
          params: { ...params, update: update as unknown as JsonValue },
        },
      };
    };

    /**
     * The batch's `app.update`: its edit of the app config and the app stylesheet, written at the
     * basis as the lone entry's source edit is (`appSettingsEditV1`). The config's `app`
     * declaration is replaced by NF; no NF writes a stylesheet, so its text joins the candidate.
     */
    const appIndex = planned.findIndex((row) => row.kind === "app.update");
    let appEdit: Extract<ReturnType<typeof appSettingsEditV1>, { kind: "edit" }> | undefined;
    if (appIndex >= 0) {
      const again = planned.findIndex(
        (row, index) => index > appIndex && row.kind === "app.update",
      );
      if (again >= 0)
        return refusedAt(
          [
            userDiagnostic(
              "KST_BATCH_CONFLICT",
              `Entries ${appIndex} and ${again} are both app.update; give every app setting in one app.update`,
              "fix-batch-conflict",
              { reason: "app-settings", entries: [appIndex, again] },
            ),
          ],
          [appIndex, again],
        );
      const files = basis.retained.modules;
      const norm = basis.retained.normalized;
      const edit = appSettingsEditV1(
        planned[appIndex] as Extract<ApplicationOperationV1, { kind: "app.update" }>,
        files,
        norm,
        readAppSettingsV1(files, norm),
      );
      if (edit.kind === "refused")
        return refusedAt(edit.diagnostics as readonly ProgramDiagnostic[], [appIndex]);
      appEdit = edit;
    }
    /** The app config text the batch's `app.update` writes, when it changes the config. */
    const appConfig = appEdit?.files.find((file) => file.path === APP_CONFIG_PATH_V1);
    /** The stylesheet the batch's `app.update` writes, which joins the candidate as text. */
    const appSheet = appEdit?.files.find((file) => file.path !== APP_CONFIG_PATH_V1);
    /** The batch's `app.update` outcome: it changed what its edit changed, the stylesheet included. */
    const appOutcome: SourceBatchEntryResultV1 | undefined =
      appEdit === undefined
        ? undefined
        : {
            changed: appEdit.files.length > 0,
            ...(appEdit.lowContrast.length === 0 ? {} : { lowContrast: appEdit.lowContrast }),
          };

    const entries: CatalogBatchEntryV1[] = [];
    /** Each field add of the batch, lowered before planning (`fieldAddAt`). */
    const fieldAdds = new Map<number, FieldAddLowered>();
    /**
     * Each field add some of whose fields the basis declares exactly as sent, met as the basis
     * holds them: those fields, which it leaves out, and its `field-declared` row.
     */
    const declaredAdds = new Map<
      number,
      { readonly fields: ReadonlySet<string>; readonly row: ApplicationWriteRewriteRowV1 }
    >();
    /** The rewrite rows field add `index` planned (KST_APPLICATION_WRITE_REWRITTEN). */
    const rewritesOf = (
      index: number,
    ): { readonly rewrites?: readonly ApplicationWriteRewriteRowV1[] } => {
      const declared = declaredAdds.get(index)?.row;
      const rewrites = [
        ...(declared === undefined ? [] : [declared]),
        ...((namedAdds.get(index) ?? fieldAdds.get(index))?.rewrites ?? []),
      ];
      return rewrites.length === 0 ? {} : { rewrites };
    };
    /** The enum values field add `index` merged (KST_FIELD_ADD_ENUM_VALUES_MERGED). */
    const enumMergesOf = (index: number): { readonly enumMerges?: EnumValuesMergedV1 } => {
      const enumMerges = (namedAdds.get(index) ?? fieldAdds.get(index))?.enumMerges;
      return enumMerges === undefined ? {} : { enumMerges };
    };
    /** The recorded field lists entry `index` left out undeclared fields of: its field add's owner list, then its plan's. */
    const staleOf = (
      index: number,
      planned: readonly CatalogStaleFieldsV1[] | undefined,
    ): { readonly stale?: readonly CatalogStaleFieldsV1[] } => {
      const stale = [
        ...((namedAdds.get(index) ?? fieldAdds.get(index))?.stale ?? []),
        ...(planned ?? []),
      ];
      return stale.length === 0 ? {} : { stale };
    };
    /** Each field add whose references a plan named, lowered for that plan (`fieldAddAt`). */
    const namedAdds = new Map<number, FieldAddLowered>();
    /** Each update and field add holding a reference, planned once the entries before it are. */
    const lazy = new Set<number>();
    let checker: StageVerdicts = () => undefined;
    for (const [index, entry] of planned.entries()) {
      if (entry.kind === "folded") {
        entries.push({ kind: "area", operations: [] });
        continue;
      }
      if (isApplicationAreaWriteV1(entry)) {
        entries.push({
          kind: "area",
          operations: lowered!.operations.filter((_, at) => lowered!.entries[at] === index),
        });
        continue;
      }
      if (isApplicationCreateV1(entry)) {
        entries.push({
          kind: "create",
          plan: (files, links, late) => planCreate(index, entry, files, checker, links, late),
        });
        continue;
      }
      if (entry.kind === "collection.field.add") {
        // A field declared exactly as sent is already added, when no entry before it may change
        // its collection (an update, remove, refactor, or field add of it; an app.update writes
        // only the app config): the basis declaration is then the one the field add meets. It is
        // left out with a `field-declared` row, and a field add of only such fields changes nothing.
        const declared = planned
          .slice(0, index)
          .every(
            (earlier) =>
              earlier.kind === "folded" ||
              earlier.kind === "app.update" ||
              isApplicationAreaWriteV1(earlier) ||
              isApplicationCreateV1(earlier) ||
              (earlier.kind === "collection.field.add" && earlier.collection !== entry.collection),
          )
          ? fieldsDeclaredAsSent(entry)
          : new Set<string>();
        if (declared.size > 0)
          declaredAdds.set(index, {
            fields: declared,
            row: fieldDeclaredRewriteV1(
              entry.fields as unknown as readonly Readonly<Record<string, unknown>>[],
              declared,
              entry.collection as string,
            ),
          });
        if (entry.fields.length > 0 && entry.fields.every((row) => declared.has(row.name))) {
          entries.push({ kind: "area", operations: [] });
          continue;
        }
        // Planned once the entries before it are, so a relationship can name what they create.
        const built = fieldAddAt(index, entry, false);
        if ("diagnostic" in built) return refusedAt([built.diagnostic], [index]);
        if (built.owner.kind !== "nf-edit" || built.consumers.size > 0) catalogFieldAdds.add(index);
        lazy.add(index);
        fieldAdds.set(index, built);
        entries.push(built.owner);
        continue;
      }
      if (entry.kind === "nf-edit") {
        entries.push({
          kind: "nf-edit",
          operations: entry.nfEdit.operations as readonly NfOperationV1[],
        });
        continue;
      }
      // A refactor entry is its batch's only operation, which the executor runs on the basis.
      if (entry.kind === "nf-refactor") {
        entries.push({ kind: "nf-edit", operations: [entry.refactor as NfRefactorOperationV1] });
        continue;
      }
      if (
        entry.kind === "instance.remove" ||
        entry.kind === "assembly.remove" ||
        entry.kind === "area.delete"
      ) {
        // Removal reads the projection's edges at the basis: its collection check and dead links; an area delete its members too.
        if (batch.facts === undefined)
          throw new TypeError("A batch with removals plans with the projection facts of its basis");
        const ids = {
          instances: entry.kind === "instance.remove" ? [entry.id as string] : [],
          assemblies: entry.kind === "assembly.remove" ? [entry.id as string] : [],
        };
        entries.push({
          kind: "removal",
          ...ids,
          ...(entry.collections === undefined ? {} : { collections: entry.collections }),
          edges: batch.facts.edges,
          ...(entry.kind === "area.delete"
            ? { area: { slug: entry.area, facts: batch.facts } }
            : {}),
        });
        continue;
      }
      if (entry.kind === "app.update") {
        const statement = appEdit?.appStatement;
        if (statement?.commented === true)
          return refusedAt(
            [
              userDiagnostic(
                "KST_SOURCE_REQUEST_INVALID",
                `In a batch, app.update rewrites the whole app declaration of ${APP_CONFIG_PATH_V1} and would drop the comments inside it; send this app.update alone in its own application_write, which keeps them, and the other entries in another`,
                "fix-source-request",
                { component: "application_write", reason: "unsupported-operation", index },
              ),
            ],
            [index],
          );
        entries.push(
          statement === undefined
            ? { kind: "area", operations: [] }
            : {
                kind: "nf-edit",
                operations: [
                  {
                    kind: "declaration.replace",
                    target: {
                      kind: "declaration",
                      scope: "module",
                      path: APP_CONFIG_PATH_V1,
                      name: "app",
                    },
                    source: statement.text,
                  },
                ],
              },
        );
        continue;
      }
      if (entry.kind !== "instance.update" && entry.kind !== "assembly.update")
        throw new TypeError(`A supported batch entry is never ${entry.kind}`);
      const held = enumValuesHeldOutside(entry);
      if (held !== undefined) return refusedAt([held], [index]);
      const query = coreUpdateAt(index, entry, false);
      if ("diagnostic" in query) return refusedAt([query.diagnostic], [index]);
      if (applicationEntryHoldsRefV1(entry)) lazy.add(index);
      entries.push(query);
    }
    const resolve =
      lazy.size === 0
        ? undefined
        : (index: number) => {
            if (!lazy.has(index)) return entries[index]!;
            const entry = entryAt(index);
            const added =
              entry.kind === "collection.field.add" ? fieldAddAt(index, entry, true) : undefined;
            const query =
              added !== undefined
                ? "diagnostic" in added
                  ? added
                  : added.owner
                : coreUpdateAt(
                    index,
                    entry as Extract<
                      ApplicationOperationV1,
                      { kind: "instance.update" | "assembly.update" }
                    >,
                    true,
                  );
            return "diagnostic" in query ? batchRefusal(query.diagnostic) : query;
          };
    const expanded = fieldAdds.size === 0 ? undefined : fieldAddBatch();
    if (expanded !== undefined && "diagnostic" in expanded)
      return refusedAt([expanded.diagnostic], expanded.entries);
    const expansion = expanded;
    /** The entries the core plans, and how it reads one (`fieldAddBatch`). */
    const batchEntries = expansion?.entries ?? entries;
    const batchResolve = expansion?.resolve ?? resolve;
    /**
     * The batch the core plans when a field add writes a template instance beyond its owner. Each
     * such instance is one update, planned after every entry of the batch, so every owner write
     * comes first and each entry keeps its index: the instance's recorded fills with each field
     * add's lists written at their addresses (`instanceSlotWritesV1`), in field add order. An
     * `instance.update` of such an instance, or of an instance a field add's owner write updates,
     * that changes only its fills or `override` and is the batch's only update of it, merges into
     * that update by address, its fills winning at each slot they give (`withExplicitFills`); its
     * own place plans nothing. An `assembly.update` of an assembly owner write's assembly that
     * changes only other `params` and `resolutions` and is the batch's only update of it merges into that write the
     * same way; one that changes more, sets the owner write's parameter or takes a `replan`, and
     * two of them, refuse `same-assembly`. An instance an `instance.remove` removes, or a part of an assembly
     * an `assembly.remove` removes, is not written. Two field adds of one collection that write
     * one instance, a lone update of a written instance that changes more than its fills, two
     * updates of a written instance, and an instance one field add's owner write updates and another
     * writes the lists of refuse KST_BATCH_CONFLICT `same-instance`, naming the field add and what
     * it writes. A part of an assembly a later `assembly.update` of the batch updates gets no update:
     * that update plans it again (`replan`); a part that update moves or appends to, or that is a
     * field add's owner, refuses. A part of the assembly another field add's owner write updates
     * is planned again by that write too: at its place when every field add writing the part
     * comes first; else that write plans after every entry, before the trailing updates, when
     * each entry after it is a field add of a collection no part of the assembly declares whose
     * owner write rebuilds no part listing the first collection. Any other refuses `same-instance`,
     * and so does a part that declares another field add's collection. Undefined when the batch
     * is its entries.
     */
    function fieldAddBatch():
      | {
          readonly entries: readonly CatalogBatchEntryV1[];
          readonly resolve: (index: number) => CatalogBatchEntryV1 | CatalogBatchRefusedV1;
          /** The updates after the entries: each instance and the field adds that write it, and the update merged into it. */
          readonly trailing: readonly {
            readonly id: string;
            readonly by: readonly number[];
            readonly explicit?: number;
            readonly owner?: true;
          }[];
          /** The core entry that carries each merged update and deferred owner write, by its entry. */
          readonly carriers: ReadonlyMap<number, number>;
          /** The written instances an `instance.remove` removes. */
          readonly removed: ReadonlySet<string>;
          /** Each written place a merged update sets instead, as `instance\0address`. */
          readonly overridden: ReadonlySet<string>;
          /** The first entry the core plans other than as given, or the entries' count. */
          readonly first: number;
        }
      | { readonly diagnostic: ProgramDiagnostic; readonly entries: readonly number[] }
      | undefined {
      const conflict = (
        indexes: readonly number[],
        id: string,
        message: string,
        reason: "same-instance" | "same-assembly" = "same-instance",
      ) => {
        const [one, other] = [...new Set(indexes)].sort((left, right) => left - right);
        return {
          entries: other === undefined ? [one!] : [one!, other],
          diagnostic: userDiagnostic(
            "KST_BATCH_CONFLICT",
            `${other === undefined ? `Entry ${one}` : `Entries ${one} and ${other}`} ${message}`,
            "fix-batch-conflict",
            {
              reason,
              entries: other === undefined ? [one!] : [one!, other],
              id,
            },
          ),
        };
      };
      const collectionOf = (index: number) => (planned[index] as FieldAddEntry).collection;
      const listsOf = (index: number, id: string) =>
        fieldAdds
          .get(index)!
          .consumers.get(id)!
          .map((write) => write.address)
          .join(", ");
      const removing = new Set(
        planned.flatMap((entry) =>
          entry.kind === "instance.remove" && typeof entry.id === "string" ? [entry.id] : [],
        ),
      );
      const removingAssemblies = new Set(
        planned.flatMap((entry) =>
          entry.kind === "assembly.remove" && typeof entry.id === "string" ? [entry.id] : [],
        ),
      );
      /** The assembly instance `id` is a part of, and its part key, at the basis. */
      const partOf = (id: string): { readonly id: string; readonly part: string } | undefined => {
        const held = collectionsAtBasis().core.read(id);
        return held.kind === "read" ? held.instance.record.assembly : undefined;
      };
      const assemblyOf = (id: string): string | undefined => partOf(id)?.id;
      const removed = new Set<string>();
      /** Each instance or assembly a field add's owner write updates, by that field add. */
      const owners = new Map<string, number>();
      /** Each instance a field add writes the lists of, with those field adds in order. */
      const writers = new Map<string, number[]>();
      for (const [index, row] of fieldAdds) {
        if (row.owner.kind !== "nf-edit") {
          const other = owners.get(row.owner.id);
          if (other !== undefined)
            return conflict(
              [other, index],
              row.owner.id,
              `both add fields to collection ${JSON.stringify(collectionOf(index))}, so both update ${row.owner.id}; list both fields in one collection.field.add`,
            );
          owners.set(row.owner.id, index);
        }
        for (const id of row.consumers.keys()) {
          const assembly = removingAssemblies.size === 0 ? undefined : assemblyOf(id);
          if (removing.has(id) || (assembly !== undefined && removingAssemblies.has(assembly))) {
            removed.add(id);
            continue;
          }
          const by = writers.get(id) ?? [];
          const other = by.find((at) => collectionOf(at) === collectionOf(index));
          if (other !== undefined)
            return conflict(
              [other, index],
              id,
              `both add fields to collection ${JSON.stringify(collectionOf(index))}, so both write ${listsOf(index, id)} of template instance ${id}; list both fields in one collection.field.add`,
            );
          writers.set(id, [...by, index]);
        }
      }
      // A part of a borrowing assembly a field add writes, of an assembly the batch also updates:
      // the part's own update would restate fills read from the basis and undo the assembly's. An
      // assembly.update after every field add that writes the part plans it again instead
      // (`replan`), on the candidate that holds the new fields, as a later plan of the part would;
      // one before them would plan it without the fields.
      const assemblyUpdates = new Map(
        planned.flatMap((entry, index) =>
          entry.kind === "assembly.update" && typeof entry.id === "string"
            ? [[entry.id, index] as const]
            : [],
        ),
      );
      /** Each assembly.update that plans parts again in place of the field adds' writes, with those parts. */
      const replans = new Map<number, Set<string>>();
      /** The first field add and part each such update plans again. */
      const replannedBy = new Map<number, { readonly by: number; readonly id: string }>();
      /** Each field add whose assembly owner write plans after every entry, for a later field add's part it plans again. */
      const deferred = new Set<number>();
      for (const [id, by] of writers) {
        const part = partOf(id);
        if (part === undefined) continue;
        const assembly = part.id;
        const update = assemblyUpdates.get(assembly);
        if (update !== undefined) {
          const { changes } = entryAt(update) as Extract<
            ApplicationOperationV1,
            { kind: "assembly.update" }
          >;
          // A move does not take `replan`: it refills a clean part at its new place and brings a
          // diverged one back as it is. An update with an `append` takes no other change. A part
          // that is a field add's owner takes that field add's write. Each refuses. A part whose
          // hand edits the new plan cannot keep is left as it is (`blocked`), as the field add
          // alone leaves it.
          if (
            changes.placements?.[part.part] !== undefined ||
            changes.append !== undefined ||
            owners.has(id)
          )
            return conflict(
              [by[0]!, update],
              id,
              `both change assembly ${assembly}: entry ${by[0]}, a collection.field.add, writes ${listsOf(by[0]!, id)} of its part ${id}, and entry ${update} updates the assembly; send entry ${update} in a later write`,
            );
          const late = by.find((index) => index > update);
          if (late !== undefined)
            return conflict(
              [update, late],
              id,
              `both change assembly ${assembly}: entry ${late}, a collection.field.add, writes ${listsOf(late, id)} of its part ${id}, and entry ${update} updates the assembly before it, so that update plans the part without the new fields; move entry ${late} before entry ${update}`,
            );
          replans.set(update, (replans.get(update) ?? new Set()).add(part.part));
          if (!replannedBy.has(update)) replannedBy.set(update, { by: by[0]!, id });
          writers.delete(id);
          continue;
        }
        // A field add whose owner write updates the assembly plans the part again too, on the
        // candidate that holds every field add that writes it: at its own place when they all come
        // before it, else after every entry (`deferred`) when only field adds of collections the
        // assembly does not declare come after it, so the move changes nothing they plan. A part
        // that declares another field add's collection takes that field add's write; it refuses.
        const owner = owners.get(assembly);
        if (owner === undefined) continue;
        const late = by.find((at) => at > owner);
        /**
         * The first entry after the owner write that it cannot be planned after: not a field add,
         * one whose collection a part of the assembly declares, or one whose owner write plans a
         * part that lists the owner's collection again before that collection has its new fields.
         */
        const consumers = [...fieldAdds.get(owner)!.consumers.keys()];
        const blocks = (at: number): "kind" | "declared" | "lists" | undefined => {
          if (planned[at]!.kind !== "collection.field.add") return "kind";
          const { owner: write } = fieldAdds.get(at)!;
          if (write.kind === "nf-edit") return undefined;
          if (partOf(write.id as string)?.id === assembly) return "declared";
          return write.kind === "assembly-update" &&
            consumers.some((consumer) => assemblyOf(consumer) === write.id)
            ? "lists"
            : undefined;
        };
        const blocker =
          late === undefined
            ? -1
            : planned.findIndex((_, at) => at > owner && blocks(at) !== undefined);
        if (!owners.has(id) && blocker < 0) {
          replans.set(owner, (replans.get(owner) ?? new Set()).add(part.part));
          if (late !== undefined) deferred.add(owner);
          writers.delete(id);
          continue;
        }
        const head = `both change part ${id} of assembly ${assembly}: entry ${owner}'s new fields rebuild that part`;
        const kind = {
          kind: `a ${planned[blocker]?.kind}`,
          declared: "a collection.field.add of a collection a part of the assembly declares",
          lists: `a collection.field.add whose new fields rebuild a part that lists entry ${owner}'s collection`,
          none: "",
        }[blocker < 0 ? "none" : blocks(blocker)!];
        return conflict(
          [owner, late ?? by[0]!],
          id,
          owners.has(id)
            ? `${head}, and the part declares entry ${owners.get(id)}'s collection, so the rebuild would drop entry ${owners.get(id)}'s new fields. Fix: send entry ${owner} in a second application_write after this one saves`
            : `${head}, and entry ${late} writes its ${listsOf(late!, id)}. ` +
                `Karst can apply both only when every entry after entry ${owner} is a collection.field.add of a collection outside the assembly, and entry ${blocker} is ${kind}. ` +
                `Fix: move entry ${late} before entry ${owner} (renumber any {ref: n} that names a moved entry), or send entry ${blocker} in a second application_write after this one saves`,
        );
      }
      // An owner of one field add a list of another: two updates of one instance, the second's
      // fills read from the basis.
      for (const [id, by] of writers) {
        const owner = owners.get(id);
        // The same field add's own write too: its lists' update reads the basis fills.
        const other = by.find((at) => at !== owner) ?? by[0];
        if (owner !== undefined && other !== undefined)
          return conflict(
            [owner, other],
            id,
            other === owner
              ? `adds to the fields of template instance ${id} and writes its ${listsOf(other, id)}; one write cannot make both updates to that instance. Replace this entry with one instance.update of ${id} that adds the field to its fields slot and to its ${listsOf(other, id)}`
              : `both write template instance ${id}: entry ${owner}, a collection.field.add, adds to its fields, and entry ${other}, another, writes its ${listsOf(other, id)}; send one of them in a later write`,
          );
      }
      /** The parameter each assembly owner write sets, by its assembly. */
      const ownerParams = new Map(
        [...owners].flatMap(([id, index]) => {
          const { owner } = fieldAdds.get(index)!;
          return owner.kind === "assembly-update" ? [[id, Object.keys(owner.params!)[0]!]] : [];
        }),
      );
      const updates = new Map<string, number[]>();
      for (const [index, entry] of planned.entries())
        if (
          (entry.kind === "instance.update" || entry.kind === "assembly.update") &&
          typeof entry.id === "string" &&
          (entry.kind === "instance.update"
            ? owners.has(entry.id) || writers.has(entry.id)
            : ownerParams.has(entry.id))
        )
          updates.set(entry.id, [...(updates.get(entry.id) ?? []), index]);
      /** What an update changes that a field add's write does not merge. */
      const unmerged = (index: number): readonly string[] => {
        const entry = entryAt(index) as Extract<
          ApplicationOperationV1,
          { kind: "instance.update" | "assembly.update" }
        >;
        const merges =
          entry.kind === "assembly.update" ? ["params", "resolutions"] : ["fills", "override"];
        return Object.keys(entry.changes).filter((change) => !merges.includes(change));
      };
      /** Whether assembly update `index` sets `param`, which the owner write sets. */
      const sets = (index: number, param: string | undefined): boolean => {
        const { params } = (
          entryAt(index) as Extract<ApplicationOperationV1, { kind: "assembly.update" }>
        ).changes;
        return param !== undefined && params !== undefined && Object.hasOwn(params, param);
      };
      /** Whether assembly update `index` changes nothing but `param`, which the owner write sets. */
      const only = (index: number, param: string | undefined): boolean => {
        const { changes } = entryAt(index) as Extract<
          ApplicationOperationV1,
          { kind: "assembly.update" }
        >;
        return (
          sets(index, param) &&
          Object.keys(changes).length === 1 &&
          Object.keys(changes.params!).length === 1
        );
      };
      const merged = new Map<string, number>();
      // The field add's write merges into one update: a second would apply over the merged one,
      // whose fills are read from the basis, and undo the first. An assembly owner write merges
      // an update of the assembly's other parameters.
      for (const [id, [index, ...others]] of updates) {
        const param = ownerParams.get(id);
        const kind = param === undefined ? "instance.update" : "assembly.update";
        const what = param === undefined ? `template instance ${id}` : `assembly ${id}`;
        const reason = param === undefined ? "same-instance" : "same-assembly";
        const owner = owners.get(id);
        const by = owner ?? writers.get(id)![0]!;
        const writes =
          param !== undefined
            ? `sets its ${param} parameter`
            : `writes its ${owner === undefined ? listsOf(by, id) : "fields"}`;
        if (others.length > 0) {
          const pair = [index!, others[0]!];
          const late = pair.filter((at) => unmerged(at).length > 0);
          const kept = pair.find((at) => !late.includes(at));
          // An update that sets the owner write's parameter merges once that parameter is left out.
          const without = param !== undefined && pair.some((at) => sets(at, param));
          const fix =
            late.length === 0
              ? `Give both updates' changes${without ? `, without ${param},` : ""} in one ${kind}; it merges with the field add`
              : late.length === 1
                ? `Entry ${late[0]} changes its ${unmerged(late[0]!).join(", ")}, which a field add does not merge: send entry ${late[0]} in a later write. ${only(kept!, param) ? `Leave entry ${kept} out: entry ${by} already adds the new fields to ${param}` : `Keep entry ${kept} in this write; it merges with the field add${sets(kept!, param) ? ` once ${param} is left out of its params` : ""}`}`
                : `Neither merges with a field add (entry ${pair[0]} changes its ${unmerged(pair[0]!).join(", ")}, entry ${pair[1]} its ${unmerged(pair[1]!).join(", ")}): send entry ${pair[0]} in a later write and entry ${pair[1]} in the write after it`;
          return conflict(
            pair,
            id,
            `both update ${what}, and entry ${by}, a collection.field.add, also ${writes}. ${fix}`,
            reason,
          );
        }
        const rest = unmerged(index!);
        if (rest.length > 0)
          return conflict(
            [by, index!],
            id,
            param === undefined
              ? `both write ${what}: entry ${by}, a collection.field.add, writes ${owner === undefined ? listsOf(by, id) : "its fields"}, and entry ${index} changes its ${rest.join(", ")}, which a field add does not merge; send that update in a later write`
              : `both update ${what}: entry ${by}, a collection.field.add, ${writes}, and entry ${index} changes its ${rest.join(", ")}, which a field add does not merge. Send entry ${index} in a later write`,
            reason,
          );
        if (sets(index!, param))
          return conflict(
            [by, index!],
            id,
            `both set parameter ${param} of ${what}: entry ${by}, a collection.field.add, adds the new fields to it. ${only(index!, param) ? `Leave entry ${index} out of this write` : `Leave ${param} out of entry ${index}'s params; its other params merge with entry ${by}`}`,
            reason,
          );
        // Merged, the update plans at the owner write's place, before a later field add a part it
        // plans again (`replan`) waits for: it would plan that part without the later field add.
        const replanned = replannedBy.get(index!);
        if (param !== undefined && replanned !== undefined)
          return conflict(
            [by, index!],
            id,
            `both update ${what}: entry ${by}, a collection.field.add, ${writes}, and entry ${replanned.by}, another collection.field.add, writes its part ${replanned.id}, which entry ${index} plans again. Send entries ${replanned.by} and ${index} in a later write`,
            reason,
          );
        merged.set(id, index!);
      }
      if (writers.size === 0 && merged.size === 0 && removed.size === 0 && replans.size === 0)
        return undefined;
      const count = entries.length;
      const trailing: {
        readonly id: string;
        readonly by: readonly number[];
        readonly explicit?: number;
        /** A deferred owner write: field add `by[0]`'s update of assembly `id`. */
        readonly owner?: true;
      }[] = [
        // A deferred owner write changes its collection before any list update that reads it.
        ...[...deferred].map((index) => ({
          id: (fieldAdds.get(index)!.owner as { readonly id: string }).id,
          by: [index],
          owner: true as const,
        })),
        ...[...writers].map(([id, by]) => ({
          id,
          by,
          ...(merged.has(id) ? { explicit: merged.get(id)! } : {}),
        })),
      ];
      /** The core entry that carries each merged update and deferred owner write: its owner write's, or its trailing update. */
      const carriers = new Map([
        ...[...merged].map(
          ([id, explicit]) =>
            [
              explicit,
              owners.get(id) ?? count + trailing.findIndex((row) => !row.owner && row.id === id),
            ] as const,
        ),
        ...trailing.flatMap((row, at) => (row.owner ? [[row.by[0]!, count + at] as const] : [])),
      ]);
      const ownerMerges = new Map(
        [...merged].flatMap(([id, explicit]) =>
          owners.has(id) ? [[owners.get(id)!, explicit] as const] : [],
        ),
      );
      const recorded = new Map(
        trailing.flatMap(({ id, owner }) => {
          if (owner) return [];
          const held = collectionsAtBasis().core.read(id);
          if (held.kind !== "read")
            throw new TypeError(`template instance ${id} of a place cannot be read`);
          return [[id, held.instance] as const];
        }),
      );
      const at = (index: number, named: boolean) => (named ? resolve!(index) : entries[index]!);
      const withMerged = (
        own: CatalogBatchEntryV1 | CatalogBatchRefusedV1,
        explicit: number | undefined,
        named: boolean,
      ): CatalogBatchEntryV1 | CatalogBatchRefusedV1 => {
        if (explicit === undefined || own.kind === "refused") return own;
        const given = at(explicit, named);
        if (given.kind === "refused") return given;
        // An assembly owner write's parameter beside the update's other parameters.
        if (own.kind === "assembly-update" && given.kind === "assembly-update")
          return { ...given, params: { ...given.params, ...own.params } };
        if (own.kind !== "update" || given.kind !== "update")
          throw new TypeError("A merged instance update is an update");
        return withSentCatalogInstanceFillsV1(given, {
          ...given,
          fills: withExplicitFills(own.fills ?? {}, given.fills ?? {}),
        });
      };
      /** `own` with the parts its assembly update plans again (`replans`). */
      const withReplan = (
        own: CatalogBatchEntryV1 | CatalogBatchRefusedV1,
        index: number,
      ): CatalogBatchEntryV1 | CatalogBatchRefusedV1 => {
        const parts = replans.get(index);
        if (parts === undefined || own.kind === "refused") return own;
        if (own.kind !== "assembly-update") throw new TypeError("A replan is an assembly update's");
        return { ...own, replan: [...new Set([...(own.replan ?? []), ...parts])] };
      };
      /** Entry `index` as the core plans it, merged and with the parts it plans again. */
      const entryPlan = (index: number, named: boolean) =>
        withReplan(withMerged(at(index, named), ownerMerges.get(index), named), index);
      const read = (index: number, named: boolean) =>
        carriers.has(index) ? ({ kind: "area", operations: [] } as const) : entryPlan(index, named);
      const update = (
        row: (typeof trailing)[number],
        named: boolean,
      ): CatalogBatchEntryV1 | CatalogBatchRefusedV1 => {
        if (row.owner) return entryPlan(row.by[0]!, named);
        const lists: { address: string; value: SourceTargetTemplateFillValueV1 }[] = [];
        for (const index of row.by) {
          const lowered = named
            ? fieldAddAt(index, entryAt(index) as FieldAddEntry, true)
            : fieldAdds.get(index)!;
          if ("diagnostic" in lowered) return batchRefusal(lowered.diagnostic);
          for (const write of lowered.consumers.get(row.id)!)
            lists.push({
              address: write.address,
              value:
                write.value === null
                  ? (null as never)
                  : { kind: "literal", value: write.value as never },
            });
        }
        const held = recorded.get(row.id)!;
        const written = instanceSlotWritesV1(held.record.fills, lists);
        if ("missing" in written)
          throw new TypeError(`template instance ${row.id} records no slot at ${written.missing}`);
        // Alone, the field adds' update leaves an instance whose hand edits it cannot keep as it is.
        const own = {
          kind: "update",
          id: row.id,
          fills: written.fills,
          ...(row.explicit === undefined && held.status.integrity !== "clean"
            ? { conflicts: "skip" as const }
            : {}),
        } as const;
        const out = withMerged(own, row.explicit, named);
        // A place the merged update gives holds its value, not the one the field add wrote.
        if (!named && out.kind === "update" && out !== own)
          for (const { address } of lists) {
            const path = instanceSlotPathV1(written.fills, address)!;
            const at = (fills: unknown) =>
              path.reduce((value, key) => (value as Record<string, unknown>)?.[key], fills);
            if (at(out.fills) !== at(written.fills)) overridden.add(`${row.id}\0${address}`);
          }
        return out;
      };
      const overridden = new Set<string>();
      return {
        entries: [
          ...entries.map((_, index) => read(index, false) as CatalogBatchEntryV1),
          ...trailing.map((row) => update(row, false) as CatalogBatchEntryV1),
        ],
        resolve: (index) =>
          index < count ? read(index, true) : update(trailing[index - count]!, true),
        trailing,
        carriers,
        removed,
        overridden,
        first: Math.min(count, ...carriers.keys(), ...ownerMerges.keys(), ...replans.keys()),
      };
    }
    /**
     * Each instance whose field adds' update the plan skipped, or that an assembly update's
     * `replan` left as it is, its hand edits conflicting: the refusal.
     */
    const conflicted = new Map<string, CatalogInstanceDiagnosticV1>();
    /** Each part an assembly update's `replan` names and the update turns off. */
    const replanRemoved = new Set<string>();
    /** Each instance the plan's updates merged with hand edits. */
    const mergedInstances = new Set<string>();
    /**
     * The core's plan of the expanded batch read by the entries. An update after the entries
     * belongs to the field adds that write it and to the update merged into it; its own refusal
     * names those field adds and what it writes, another refusal naming it the first of them;
     * a field add changed when its owner write or an update it wrote did, and a merged update when
     * the update carrying it did.
     */
    const plannedOf = (result: CatalogBatchResultV1): CatalogBatchResultV1 => {
      conflicted.clear();
      replanRemoved.clear();
      mergedInstances.clear();
      if (expansion === undefined || result.kind === "unchanged") return result;
      const count = entries.length;
      const { trailing, carriers } = expansion;
      if (result.kind === "planned") {
        trailing.forEach((row, at) => {
          const outcome = result.entries[count + at];
          if (row.owner !== true && outcome?.changed === false && outcome.conflict !== undefined)
            conflicted.set(row.id, outcome.conflict);
        });
        for (const outcome of result.entries) {
          for (const row of outcome.replanned ?? [])
            if (row.outcome === "blocked") conflicted.set(row.id, row.conflict);
            else if (row.outcome === "removed") replanRemoved.add(row.id);
          if (outcome.changed) for (const row of outcome.merged ?? []) mergedInstances.add(row.id);
        }
      }
      const primary = (at: number) => (at < count ? at : trailing[at - count]!.by[0]!);
      if (result.kind === "refused") {
        // A refusal of the fills an explicit update was sent with, in the update that carries it
        // merged (`withSentCatalogInstanceFillsV1`), is that update's: it names that entry alone.
        const explicitOf = new Map([...carriers].map(([explicit, carrier]) => [carrier, explicit]));
        const sentAt = result.entries.length === 1 ? explicitOf.get(result.entries[0]!) : undefined;
        if (
          sentAt !== undefined &&
          result.diagnostics.every((row) => {
            const field = row.repair.params?.field;
            return (
              row.repair.id === "fix-source-request" &&
              typeof field === "string" &&
              field.startsWith("operations[0].changes.fills")
            );
          })
        )
          return { ...result, entries: [sentAt] };
        const writes = (at: number) => {
          const { id, by, owner } = trailing[at - count]!;
          if (owner) return `assembly ${id}`;
          const addresses = by.flatMap((index) =>
            fieldAdds
              .get(index)!
              .consumers.get(id)!
              .map((write) => write.address),
          );
          return `template instance ${id} at ${addresses.join(", ")}`;
        };
        const tag = (at: string) =>
          Number(at) < count ? at : `${primary(Number(at))} (its update of ${writes(Number(at))})`;
        const named = (text: string) =>
          text.replace(
            /\b([Ee]ntr(?:y|ies)) (\d+)(?: and (\d+))?/gu,
            (_, word: string, one: string, two: string | undefined) =>
              `${word} ${tag(one)}${two === undefined ? "" : ` and ${tag(two)}`}`,
          );
        // An update after the entries refused on its own: its field adds', naming what it writes.
        const own = result.entries.length > 0 && result.entries.every((at) => at >= count);
        const writers = (at: number) => {
          const { by } = trailing[at - count]!;
          return by.length === 1
            ? `Entry ${by[0]} writes`
            : `Entries ${by.slice(0, -1).join(", ")} and ${by.at(-1)} write`;
        };
        return {
          ...result,
          entries: [
            ...new Set(
              result.entries.flatMap((at) => {
                if (at < count) {
                  // An assembly owner write's refusal is the merged update's too: its params may cause it.
                  const merged = explicitOf.get(at);
                  return merged !== undefined && entryAt(merged).kind === "assembly.update"
                    ? [at, merged]
                    : [at];
                }
                const { by, explicit } = trailing[at - count]!;
                return explicit === undefined ? by : [...by, explicit];
              }),
            ),
          ].sort((one, two) => one - two),
          diagnostics: result.diagnostics.map((row) => {
            const params = row.repair.params ?? {};
            const at = result.entries[0]!;
            return {
              ...row,
              message: own
                ? `${writers(at)} ${writes(at)}: ${named(row.message)}`
                : named(row.message),
              repair: {
                ...row.repair,
                params: {
                  ...params,
                  ...(Array.isArray(params.entries)
                    ? {
                        entries: (params.entries as number[]).map((at) =>
                          typeof at === "number" ? primary(at) : at,
                        ),
                      }
                    : {}),
                  ...(typeof params.index === "number" ? { index: primary(params.index) } : {}),
                  ...(typeof params.detail === "string" ? { detail: named(params.detail) } : {}),
                },
              },
            };
          }),
        };
      }
      return {
        ...result,
        owners: result.owners.map(primary),
        entries: entries.map((_, index) => {
          const carrier = carriers.get(index);
          const ats =
            carrier !== undefined
              ? [carrier]
              : [
                  index,
                  ...trailing.flatMap((row, at) => (row.by.includes(index) ? [count + at] : [])),
                ];
          const changed = ats.find((at) => result.entries[at]!.changed);
          if (changed === undefined)
            return carrier === undefined ? result.entries[index]! : ({ changed: false } as const);
          const row = result.entries[changed]!;
          // A field add's owner write run after every entry reports what it merged and dropped.
          return changed === index || !row.changed || trailing[changed - count]?.owner === true
            ? row
            : { changed: true, at: row.at };
        }),
      };
    };
    /**
     * The refactor entry and its operation: an `nf-refactor` entry, whose operation edits every
     * use of a name. The request owner refuses one beside another entry, so a batch holding one holds nothing else.
     */
    const refactor = requested.flatMap((entry, index) =>
      entry.kind === "nf-refactor"
        ? [{ index, operation: entry.refactor as NfRefactorOperationV1 }]
        : [],
    )[0];
    // Each entry's named write paths (`writtenPaths`), checked once the batch is planned; what the executor changes besides is checked after it runs.
    // An area delete removes its area's code wherever it is, as an area entry tags it. A refactor writes every project module that
    // uses the name, wherever it is, as an area entry may.
    const areaWrite = (index: number) =>
      isApplicationAreaWriteV1(entryAt(index)) ||
      entryAt(index).kind === "area.delete" ||
      index === refactor?.index;
    const pathsOf = (index: number) =>
      areaWrite(index) ? applicationNfWritablePathV1 : projectNfWritablePathV1;
    const writable =
      areaEntries.length === 0 &&
      !planned.some((row) => row.kind === "area.delete") &&
      refactor === undefined
        ? projectNfWritablePathV1
        : applicationNfWritablePathV1;
    const outside = (path: string, index?: number) =>
      refusedAt(
        [
          userDiagnostic(
            "KST_SOURCE_REQUEST_INVALID",
            "The catalog change names source outside its project target",
            "fix-source-request",
            { component: "source-target", reason: "request-shape", path },
          ),
        ],
        index === undefined ? [] : [index],
      );
    // Each fill and update is checked against the schema of the stage it is formed at. While a
    // checker is installed, a query no earlier plan asked reads the guess `ok` and is fresh. The plan
    // yields after each entry is planned and after the page links (`batchRun`); at a yield with fresh
    // queries they are answered. When every answer is `ok`, the plan read the real verdicts and
    // resumes; otherwise that entry (or the links) is planned again with the answers, guessing only
    // for queries still unknown, on the same candidate: what the entries before it planned read only
    // answered queries. Nothing after the page links asks one. Without guessing
    // (`guessVerdicts: false`), a fresh query reads no verdict and every yield with fresh queries
    // plans that entry again with the answers: the plan the guesses must equal.
    const installed = ports.templates?.expressionLaunch !== undefined;
    let guess = installed && ports.templates?.guessVerdicts !== false;
    const known = new Map<string, Map<string, TemplateCheckerVerdict | undefined>>();
    /** The queries the current plan asked that no earlier plan asked. */
    const fresh: { readonly query: TemplateCheckerQuery; readonly at: Occurrence }[] = [];
    const lookup: StageVerdicts = (at) => (query) => {
      const key = queryKey(query);
      const stage = known.get(at.prelude);
      if (stage?.has(key)) return stage.get(key);
      fresh.push({ query, at });
      return guess ? GUESSED_VERDICT : undefined;
    };
    checker = lookup;
    // One type lookup per batch: the plan's runs and the executor run read it (component.extract).
    const typeOf =
      basis.project === undefined
        ? undefined
        : sourceTypePortV1(basis.retained.normalized.files, packageTypes());
    let session = instanceCore(basis, checker, undefined, typeOf);
    const owned = session.core.owned();
    if (owned.kind === "refused") return refusedAt(owned.diagnostics, []);
    const reads = elementReads(basis);
    for (const [index, entry] of requested.entries()) {
      // A refactor's sites are known once the executor ran; it has no render-once guard.
      if (entry.kind !== "nf-edit" || index === refactor?.index) continue;
      const guarded = sourceNfEditGuardV1({
        files: reads.files,
        edit: entry.nfEdit as SourceTargetNfEditV1,
        owned: owned.declarations,
      });
      if (guarded !== undefined) return refusedAt([guarded], [index]);
    }
    // A rename of a module-scope binding a catalog record names (`record-reference`): it needs only the resolved target.
    if (refactor?.operation.kind === "rename") {
      const renamed = sourceRenamedModuleBindingsV1(reads.files, refactor.operation);
      const named =
        renamed.length === 0
          ? undefined
          : sourceRecordReferenceRefusalV1({
              names: catalogRecordNamesV1(reads.files),
              bindings: renamed,
              index: refactor.index,
              operation: refactor.operation.kind,
            });
      if (named !== undefined) return refusedAt([named], [refactor.index]);
    }
    /** Whether a known query has a verdict: until one does, every plan is the plan without verdicts. */
    let verdicts = false;
    // Without a checker no query is answered, so the first plan is the only one.
    let pausing = installed;
    /** A new plan of the batch with `verdictsAt`, from the basis, with its own session state. */
    const planWith = (verdictsAt: StageVerdicts) => {
      checker = verdictsAt;
      made.clear();
      namedAdds.clear();
      refusalOwner.clear();
      createdCovered.clear();
      createdTemplates.clear();
      session = instanceCore(basis, checker, undefined, typeOf);
      return session.core.batchRun(batchEntries, batchResolve);
    };
    const through = (run: ReturnType<typeof planWith>) => {
      for (;;) {
        const step = run.next();
        if (step.done === true) return plannedOf(step.value);
      }
    };
    /** What a create's plan records, as it stood before the entry or the links being planned. */
    const recorded = (): CreateRecords => ({
      made: new Map(made),
      refusalOwner: new Map(refusalOwner),
      createdCovered: new Map(createdCovered),
      createdTemplates: new Map(createdTemplates),
    });
    const restore = (state: CreateRecords) => {
      for (const [into, from] of [
        [made, state.made],
        [refusalOwner, state.refusalOwner],
        [createdCovered, state.createdCovered],
        [createdTemplates, state.createdTemplates],
      ] as const) {
        (into as Map<number, unknown>).clear();
        for (const [key, value] of from) (into as Map<number, unknown>).set(key, value);
      }
    };
    /** The project templates a plan on `core` read: the ones its entries resolved and its creates made. */
    const projectTemplatesOf = (core: {
      readonly tables: ReadonlyMap<string, TemplateSlotTable>;
    }) => [
      ...new Set([
        ...[...core.tables.values()]
          .filter((table) => libraryIdentity()(table) === undefined)
          .map(
            (table) =>
              `${preparedFrom.get(table)!}\0${table.template.export}\0${table.template.declarationId}\0${basis.profile}`,
          ),
        ...[...createdTemplates.values()].flat(),
      ]),
    ];
    // The call's tip: a fold of this batch's first entries, as folded, on this basis.
    const asFolded =
      chain === undefined || basis.project === undefined
        ? undefined
        : planned.map((row) => catalogReuseJsonV1(row));
    const foldBasis = asFolded === undefined ? undefined : foldBasisOf(basis);
    const tip = asFolded === undefined ? undefined : chain!.tip;
    let from: NonNullable<ApplicationBatchChainV1["tip"]> | undefined;
    if (tip !== undefined) {
      const count = tip.entries.length;
      const outcome =
        tip.basis !== foldBasis
          ? "moved"
          : count <= asFolded!.length &&
              count <= (expansion?.first ?? count) &&
              tip.entries.every((row, at) => row === asFolded![at]) &&
              planned
                .slice(count)
                .every(
                  (row) =>
                    !isApplicationAreaWriteV1(row) &&
                    !REMOVAL_KINDS.has(row.kind) &&
                    !(isApplicationCreateV1(row) && row.area !== undefined),
                )
            ? "extended"
            : "not-appendable";
      workMark("catalog.batch.chain", { outcome, from: count, entries: asFolded!.length });
      if (outcome === "extended") {
        from = tip;
        restore(tip.records);
        for (const [key, table] of tip.tables) session.tables.set(key, table);
        for (const [prelude, stage] of tip.known) known.set(prelude, new Map(stage));
        verdicts = [...known.values()].some((stage) =>
          [...stage.values()].some((verdict) => verdict !== undefined),
        );
      }
    }
    const run = session.core.batchRun(batchEntries, batchResolve, from?.fold);
    let plan: CatalogBatchResultV1;
    let state = recorded();
    /** What the creates recorded after the last entry: the state at the page links' first yield. */
    let entriesState: CreateRecords | undefined;
    let entriesTables: ReadonlyMap<string, TemplateSlotTable> | undefined;
    let again = false;
    for (;;) {
      const step = run.next(again);
      again = false;
      if (step.done === true) {
        if (pausing && fresh.length > 0)
          throw new TypeError("A batch's plan asked a checker verdict after its last yield");
        plan = plannedOf(step.value);
        break;
      }
      if (step.value === batchEntries.length && entriesState === undefined) {
        entriesState = state;
        entriesTables = new Map(session.tables);
      }
      // A yield with nothing to ask resumes at once.
      if (pausing && fresh.length > 0) {
        workCount("catalog.batch.paused");
        const found = await stageAnswers(fresh);
        let confirmed = true;
        for (const { query, at } of fresh.splice(0)) {
          const stage =
            known.get(at.prelude) ?? new Map<string, TemplateCheckerVerdict | undefined>();
          const key = queryKey(query);
          const verdict = found.get(at.prelude)?.get(key);
          if (verdict?.ok !== true) confirmed = false;
          stage.set(key, verdict);
          known.set(at.prelude, stage);
        }
        if (found.size === 0) {
          // A checker that answers none plans the rest without guesses: an entry that read a
          // guess is planned again reading none.
          again = guess;
          pausing = false;
          guess = false;
        } else {
          verdicts = true;
          // Every guess was the real verdict: this plan is the plan with the answers.
          again = !(guess && confirmed);
        }
      }
      if (again) {
        workCount("catalog.batch.replanned");
        restore(state);
      } else state = recorded();
    }
    if (from !== undefined && catalogReuseAssertV1()) {
      // Test lane only: the continued plan, refused or not, its records and the templates it
      // resolved equal the plan from the basis.
      const view = (result: CatalogBatchResultV1, core: typeof session) =>
        [
          result.kind === "planned" ? catalogBatchPlanViewV1(result) : catalogReuseJsonV1(result),
          catalogReuseJsonV1(recorded()),
          projectTemplatesOf(core).join("\n"),
        ].join("\0");
      const chained = { records: recorded(), session, view: view(plan, session) };
      const fromBasis = workUnobserved(() => through(planWith(lookup)));
      const same = view(fromBasis, session) === chained.view;
      restore(chained.records);
      session = chained.session;
      if (!same) throw new Error("A continued batch plan differs from its plan from the basis");
    }
    // A fold of an expanded batch holds the updates after its entries, which a longer batch plans after its own.
    if (
      asFolded !== undefined &&
      expansion === undefined &&
      plan.kind === "planned" &&
      plan.fold !== undefined &&
      entriesState !== undefined
    )
      chain!.tip = {
        basis: foldBasis!,
        entries: asFolded,
        fold: plan.fold,
        records: entriesState,
        known,
        tables: entriesTables!,
      };
    // A plan with verdicts that does not plan defers to the plan without them: that plan's refusal or
    // no change is the outcome when it has one; else the plan with verdicts', planned again for its state.
    if (plan.kind !== "planned" && verdicts) {
      const bare = through(planWith(() => () => undefined));
      plan = bare.kind === "planned" ? through(planWith(lookup)) : bare;
    }
    if (plan.kind === "refused")
      return refusedAt(
        plan.diagnostics.map((diagnostic) => fieldAddConflictAt(plan.entries, diagnostic)),
        plan.entries.map((index) => refusalOwner.get(index) ?? index),
      );
    if (plan.kind === "planned" && basis.project !== undefined) {
      // Each operation is held to the write paths of the entry it belongs to.
      for (const [at, operation] of plan.operations.entries()) {
        const index = plan.owners[at]!;
        if (
          appConfig !== undefined &&
          index !== appIndex &&
          // These compose with the replaced declaration: an area tag edits a JSDoc comment, which it
          // keeps, and a new declaration or import goes beside it. Any other edit of the module is
          // an edit of the app declaration, its only other code, or of the module itself.
          operation.kind !== "jsdoc.tag.set" &&
          operation.kind !== "jsdoc.tag.remove" &&
          operation.kind !== "declaration.create" &&
          operation.kind !== "module.import.ensure" &&
          writtenPaths(operation).includes(APP_CONFIG_PATH_V1)
        )
          return refusedAt(
            [
              userDiagnostic(
                "KST_BATCH_CONFLICT",
                `Entry ${index} edits ${APP_CONFIG_PATH_V1}, which entry ${appIndex} (app.update) also writes; send entry ${index} in another application_write`,
                "fix-batch-conflict",
                {
                  reason: "app-settings",
                  entries: [Math.min(index, appIndex), Math.max(index, appIndex)],
                  path: APP_CONFIG_PATH_V1,
                },
              ),
            ],
            [index, appIndex],
          );
        const path = writtenPaths(operation).find((row) => !pathsOf(index)(row));
        if (path !== undefined) return outside(path, index);
      }
    }
    /** A create that reused an existing collection reports it unchanged, naming that collection. */
    const reusedOf = (index: number): { readonly collection?: string } => {
      const row = made.get(index);
      return row?.kind === "collection" && row.reused === true
        ? { collection: row.collection }
        : {};
    };
    if (plan.kind === "unchanged" && appSheet !== undefined) {
      // Only the stylesheet changes, which no NF operation writes.
      const executed = await execute([], writable, typeOf, undefined);
      if (executed === "moved") return executed;
      if (executed.kind !== "executed") return { ...executed, entries: [appIndex] };
      return {
        kind: "applied",
        executed,
        files: executed.files.map((file) => (file.path === appSheet.path ? appSheet : file)),
        modules: nfExecutedModuleChangesV1(executed),
        covered: false,
        createsCovered: false,
        unqualified: false,
        projectTemplates: projectTemplatesOf(session),
        entries: requested.map((_, index) => {
          const area = areaOf.get(index);
          return index === appIndex
            ? appOutcome!
            : {
                changed: false,
                ...(area === undefined ? {} : { area }),
                ...reusedOf(index),
                ...rewritesOf(index),
              };
        }),
      };
    }
    if (plan.kind === "unchanged") {
      return {
        kind: "unchanged",
        ...(areaOf.size === 0 &&
        declaredAdds.size === 0 &&
        ![...made.values()].some((row) => "reused" in row)
          ? {}
          : {
              entries: requested.map((_, index) => {
                const area = areaOf.get(index);
                return {
                  changed: false,
                  ...(area === undefined ? {} : { area }),
                  ...reusedOf(index),
                  ...rewritesOf(index),
                };
              }),
            }),
      };
    }
    const done = plan;
    const executed = await execute(done.operations!, writable, typeOf, done.printed);
    if (executed === "moved") return executed;
    if (executed.kind !== "executed") {
      // An operation's refusal belongs to the entry its operation belongs to.
      const at = executed.index;
      const owner = at === undefined ? -1 : (done.owners[at] ?? -1);
      if (owner < 0) return { ...executed, entries: [] };
      // An operation's `index` param names the entry, not the operation.
      return {
        ...executed,
        entries: [owner],
        diagnostics: executed.diagnostics.map((row) =>
          row.repair.params === undefined || !Object.hasOwn(row.repair.params, "index")
            ? row
            : { ...row, repair: { ...row.repair, params: { ...row.repair.params, index: owner } } },
        ),
      };
    }
    if (executed.outcome.kind !== "applied")
      throw new TypeError("An executed batch has no applied NF result");
    // Only an area entry or an area delete writes outside `src/`, and only the modules it names; a refactor, its batch's only entry, any project module.
    if (basis.project !== undefined) {
      const namedPaths = new Set([
        ...(lowered?.operations.flatMap(writtenPaths) ?? []),
        ...done.operations.flatMap((operation, at) =>
          entryAt(done.owners[at]!).kind === "area.delete" ? writtenPaths(operation) : [],
        ),
      ]);
      const escaped = [
        ...executed.outcome.changed.map((change) => change.path),
        ...(executed.outcome.removed ?? []),
      ].find(
        (path) =>
          !projectNfWritablePathV1(path) &&
          !namedPaths.has(path) &&
          !(refactor !== undefined && applicationNfWritablePathV1(path)),
      );
      if (escaped !== undefined) return outside(escaped);
    }
    // A static page other than `/` whose own link the executor left absent: no navigation links
    // it. The plan says why for a page no layout's menu takes; a page whose layout menu the host
    // cannot read or reprint names that menu's module.
    const unlinkedOf = new Map<number, string[]>();
    const reasonsOf = new Map<number, Record<string, ApplicationUnlinkedReasonV1>>();
    const planReason = (owner: number, path: string) => {
      const row = done.entries[owner];
      return row?.changed === true ? row.unlinkedReason?.[path] : undefined;
    };
    for (const [at, operation] of done.operations.entries()) {
      const owner = done.owners[at]!;
      if (operation.kind !== "route.link" || executed.outcome.operations[at]?.link !== "absent")
        continue;
      const route = nfRouteOfComponentV1(executed.outcome.files, operation.component);
      if (route === undefined) continue;
      const menu = route.menu?.path ?? route.unusableMenu;
      // `/` needs a link only from its layout's menu.
      if (menu === undefined && routeMatchPathV1(route.fullPath) === "/") continue;
      const reason: ApplicationUnlinkedReasonV1 =
        planReason(owner, route.fullPath) ??
        (menu === undefined ? { kind: "none" } : { kind: "menu", modules: [menu] });
      unlinkedOf.set(owner, [...(unlinkedOf.get(owner) ?? []), route.fullPath]);
      reasonsOf.set(owner, { ...reasonsOf.get(owner), [route.fullPath]: reason });
    }
    // Under file pages the plan names the page files no navigation links (`linkCreatedPages`).
    for (const [index, row] of done.entries.entries())
      if (row.changed && row.unlinked !== undefined) {
        unlinkedOf.set(index, [...(unlinkedOf.get(index) ?? []), ...row.unlinked]);
        for (const path of row.unlinked)
          reasonsOf.set(index, {
            ...reasonsOf.get(index),
            [path]: planReason(index, path) ?? { kind: "none" },
          });
      }
    // An `existing-module` create declares its component unexported: unless its module names it, nothing renders it.
    const unrendered = new Set<number>();
    for (const [index, row] of done.entries.entries()) {
      const entry = entryAt(index);
      const created = made.get(index);
      if (
        !row.changed ||
        entry.kind !== "instance.create" ||
        entry.placement.kind !== "existing-module" ||
        created?.kind !== "instance"
      )
        continue;
      const module = executed.outcome.files.find((file) => file.path === created.root.path);
      if (module !== undefined && !moduleNamesDeclarationV1(module, created.root.name))
        unrendered.add(index);
    }
    const final = elementReads(basis, executed.outcome.files);
    const movedTo = new Map<number, Required<NfNodeHandleV1>>();
    for (const [index, entry] of requested.entries()) {
      const row = done.entries[index]!;
      if (entry.kind !== "nf-edit" || !row.changed || index === refactor?.index) continue;
      const operation = (entry.nfEdit as SourceTargetNfEditV1).operations[0]!;
      if (operation.kind === "collection.field.add") continue;
      // The executor reports where its first operation's node is in the final candidate.
      const result = executed.outcome.operations[row.at]!;
      const site = sourceFinalSiteV1(result);
      let placed: readonly SourceEditPlaceV1[] = [];
      if (operation.kind !== "jsx.remove") {
        if (site === undefined)
          return refusedAt([catalogChangeSetLostEntryV1(reads.files, entries, index)], [index]);
        placed = [
          operation.kind === "expression.replace"
            ? sourceValuePlaceV1(final.files, site, final.renderScope)
            : {
                role: operation.kind === "jsx.move" ? "destination" : "target",
                path: site.path,
                scope: final.renderScope(site),
              },
        ];
        if (operation.kind === "jsx.move") movedTo.set(index, site);
      }
      // The basis place of a removed element and of a moved element's source.
      const basisRead = operation.kind === "jsx.remove" || operation.kind === "jsx.move";
      const guarded = sourceOwnershipFirstV1(
        sourceNfEditGuardV1({
          files: reads.files,
          edit: entry.nfEdit as SourceTargetNfEditV1,
          owned: owned.declarations,
          ...(basisRead ? { renderScope: reads.renderScope } : {}),
          placed,
        }),
        sourceMovedDeclarationGuardV1({
          files: reads.files,
          owned: owned.declarations,
          results: [result],
        }) ??
          // A program publishes every exported component as a client entry (KST_PROGRAM_CLIENT_ENTRY_INVALID); project source has no such entries.
          (basis.project !== undefined
            ? undefined
            : sourceExportedComponentRefusalV1({ files: reads.files, results: [result] })),
      );
      if (guarded !== undefined) return refusedAt([guarded], [index]);
    }
    const refactored = refactor === undefined ? undefined : done.entries[refactor.index]!;
    if (refactor !== undefined && refactored?.changed === true) {
      // In order: the site rule over the basis nodes it edits, an extract's carried declarations, then the seals.
      const guarded = sourceRefactorInstanceGuardV1({
        files: reads.files,
        candidate: final.files,
        owned: owned.declarations,
        operation: refactor.operation,
        result: executed.outcome.operations[refactored.at]!,
        index: refactor.index,
      });
      if (guarded !== undefined) return refusedAt([guarded], [refactor.index]);
    }
    const catalogChanged = planned.some(
      (entry, index) =>
        (entry.kind === "instance.update" ||
          entry.kind === "assembly.update" ||
          entry.kind === "instance.remove" ||
          entry.kind === "assembly.remove" ||
          entry.kind === "area.delete" ||
          catalogFieldAdds.has(index)) &&
        done.entries[index]!.changed,
    );
    const previous = !catalogChanged
      ? []
      : executed.retained.normalized.files.map((file) => {
          const source = authenticatedAuthoredSourceTextOf(file);
          if (typeof source !== "string")
            throw new TypeError(`Catalog basis ${file.path} has no authenticated source`);
          return { path: file.path, source };
        });
    const projectTemplates = projectTemplatesOf(session);
    /**
     * A changed field add's column headers (`fieldAddHeaders`): the writes of the instances whose
     * lists its final `places` all still write (a list the batch's own update sets reads
     * `overridden`, and its write would undo that update), and the labels write unless the batch removes that
     * assembly or an `assembly.update` of it gives the labels parameter (its labels are not the
     * ones the write was built from); each field with a placeholder a kept write holds.
     */
    const headersOf = (
      index: number,
      places: readonly ApplicationFieldPlaceV1[] | undefined,
    ): { readonly headers?: ApplicationFieldHeadersV1 } => {
      const held = (namedAdds.get(index) ?? fieldAdds.get(index))?.headers;
      if (held === undefined || places === undefined) return {};
      const writes = held.writes.flatMap((row) => {
        if (row.instance !== undefined)
          return (row.addresses ?? []).every((address) =>
            places.some(
              (place) =>
                "instance" in place &&
                place.instance === row.instance &&
                place.address === address &&
                place.outcome === "written",
            ),
          )
            ? [row.write]
            : [];
        const update = row.write as {
          readonly id: string;
          readonly changes: { readonly params: Readonly<Record<string, unknown>> };
        };
        const relabelled = requested.some(
          (entry) =>
            (entry.kind === "assembly.remove" && entry.id === update.id) ||
            (entry.kind === "assembly.update" &&
              entry.id === update.id &&
              Object.keys(update.changes.params).some((param) =>
                Object.hasOwn(entry.changes.params ?? {}, param),
              )),
        );
        return relabelled ? [] : [row.write];
      });
      const text = writes.map((write) => JSON.stringify(write));
      const fields = held.fields.filter((field) =>
        text.some((write) => write.includes(JSON.stringify(field.placeholder))),
      );
      return writes.length === 0 || fields.length === 0 ? {} : { headers: { fields, writes } };
    };
    /**
     * A field add's places: a written one an `instance.remove` removes, a part of an assembly an
     * `assembly.remove` removes, or a part an assembly update plans again and turns off, reads
     * `skipped` `removed`, one of an instance whose hand edits conflict with the new entries (its
     * update's, or the plan again of a part its assembly's update gives) `skipped` `blocked`, and
     * one whose slot a merged update sets `overridden`. A `badges` place is left out when the batch
     * removes its instance or assembly, or an `assembly.update` of it gives its parameter.
     */
    const placesOf = (index: number) => {
      const all = (namedAdds.get(index) ?? fieldAdds.get(index))?.places;
      const places = all?.filter((place) => {
        if (!("reason" in place) || place.reason !== "badges") return true;
        if (replanRemoved.has(place.instance)) return false;
        const update = place.update as {
          readonly id: string;
          readonly changes: { readonly params: Readonly<Record<string, unknown>> };
        };
        return !requested.some(
          (entry) =>
            (entry.kind === "instance.remove" && entry.id === place.instance) ||
            (entry.kind === "assembly.remove" && entry.id === update.id) ||
            (entry.kind === "assembly.update" &&
              entry.id === update.id &&
              Object.keys(update.changes.params).some((param) =>
                Object.hasOwn(entry.changes.params ?? {}, param),
              )),
        );
      });
      if (places === undefined || places.length === 0) return undefined;
      const writes = (namedAdds.get(index) ?? fieldAdds.get(index))!.consumers;
      return places.map((place): ApplicationFieldPlaceV1 => {
        if (place.outcome !== "written") return place;
        if (expansion?.removed.has(place.instance) === true || replanRemoved.has(place.instance))
          return { ...place, outcome: "skipped", reason: "removed" };
        const conflict = conflicted.get(place.instance);
        if (conflict !== undefined) {
          // Its hand edits conflict with the new entries: the update that writes them discards the edits.
          const value = writes.get(place.instance)!.find((row) => row.address === place.address)!;
          const update = slotUpdateOf(place.instance, place.address, value.value, {
            repair: { kind: "replace", discardEdits: true },
          });
          return {
            instance: place.instance,
            address: place.address,
            template: place.template,
            outcome: "skipped",
            reason: "blocked",
            repair: { code: conflict.code, message: conflict.message },
            ...(update === undefined ? {} : { update }),
          };
        }
        return expansion?.overridden.has(`${place.instance}\0${place.address}`) === true
          ? { ...place, outcome: "overridden" }
          : mergedInstances.has(place.instance)
            ? { ...place, merged: true }
            : place;
      });
    };
    /**
     * A host `assembly.update`'s report of the parts its own `replan` names (`CatalogReplannedPartV1`);
     * the parts the batch adds for its field adds are their `places`.
     */
    const replannedOf = (
      index: number,
      rows: readonly CatalogReplannedPartV1[] | undefined,
    ): readonly ApplicationReplannedPartV1[] | undefined => {
      const entry = requested[index]!;
      const named = entry.kind === "assembly.update" ? entry.changes.replan : undefined;
      const own = (rows ?? []).flatMap((row): ApplicationReplannedPartV1[] => {
        if (named?.includes(row.part) !== true) return [];
        const at = { part: row.part, instance: row.id };
        return [
          row.outcome === "blocked"
            ? {
                ...at,
                outcome: "blocked",
                repair: { code: row.conflict.code, message: row.conflict.message },
              }
            : { ...at, outcome: row.outcome },
        ];
      });
      return own.length === 0 ? undefined : own;
    };
    /** A create's result: what it made, and its area entry with the node it tagged. */
    const createdOf = (
      index: number,
    ): Pick<
      SourceBatchEntryResultV1,
      | "collection"
      | "instance"
      | "name"
      | "declared"
      | "covered"
      | "assembly"
      | "area"
      | "copiedArea"
    > => {
      const row = made.get(index);
      if (row === undefined) return {};
      if (row.kind === "collection" && row.reused === true) return { collection: row.collection };
      const instance = (root: CreatedRoot, id?: string, collection?: string) => ({
        ...(id === undefined ? {} : { id }),
        root: root.node!,
        ...(collection === undefined ? {} : { collection }),
      });
      const area = areaOf.get(index);
      const node =
        row.kind === "assembly"
          ? row.id
          : row.kind === "collection"
            ? formatApplicationNodeIdV1({ form: "collection", name: row.collection })
            : row.root.node;
      const path = row.kind === "assembly" ? row.path : row.root.path;
      return {
        ...(row.kind === "collection"
          ? { collection: row.collection }
          : row.kind === "instance"
            ? {
                instance: instance(row.root, row.id),
                name: row.root.name,
                declared: row.declared,
                ...(row.collection === undefined ? {} : { collection: row.collection }),
              }
            : {
                assembly: {
                  id: row.id,
                  // Created parts, then the collection parts that borrowed an existing collection.
                  parts: Object.fromEntries([
                    ...[...row.parts].map(([part, made]) => [
                      part,
                      {
                        ...instance(made.root, made.id, made.collection),
                        name: made.root.name,
                        declared: made.declared,
                      },
                    ]),
                    ...[...row.borrowed].map(([part, collection]) => [
                      part,
                      { state: "borrowed" as const, collection },
                    ]),
                  ]),
                },
              }),
        // A template or blueprint create's slots covered, and the batch's source verified trusted.
        ...(row.kind === "collection"
          ? {}
          : {
              covered:
                createdCovered.get(index) === true && executed.outcome.verification === "trusted",
            }),
        // A copied area is reported from planning, never read from the saved projection (`copiedArea`).
        ...(row.kind !== "instance" || row.area === undefined || node === undefined
          ? {}
          : { copiedArea: row.area }),
        // The areas its tag implied are the folded member entry's when that entry gave the area.
        ...(area === undefined || node === undefined
          ? {}
          : {
              area: {
                ...area,
                ...(areaSource(index) === index ? {} : { created: [] }),
                changed: true,
                member: { node: node as ApplicationNodeIdV1 },
                paths: [...new Set([...area.paths, path])],
              },
            }),
      };
    };
    /**
     * A changed create's or update's cards lists whose headers its sent `columns` the cards hide
     * (`cardHiddenHeadersV1`), read from the instance's record in the modules the batch changed.
     */
    const cardHeadersOf = (
      index: number,
    ): { readonly cardHeaders?: readonly CardHiddenHeadersV1[] } => {
      const entry = requested[index]!;
      const created = made.get(index);
      const append = entry.kind === "instance.update" ? entry.changes.append : undefined;
      const appendsColumns =
        append !== undefined &&
        "items" in append &&
        append.slot === "columns" &&
        "library" in append.template &&
        append.template.library === "RecordList";
      const target =
        entry.kind === "instance.create" && created?.kind === "instance" && created.id !== undefined
          ? { id: created.id, fills: entry.fills, override: false }
          : entry.kind === "instance.update" &&
              typeof entry.id === "string" &&
              (entry.changes.fills !== undefined || appendsColumns)
            ? {
                id: entry.id,
                fills: entry.changes.fills,
                override: entry.changes.override === true,
              }
            : undefined;
      // Only a write that sent some list's columns can hide a header it gave.
      if (
        target === undefined ||
        (!appendsColumns && !JSON.stringify(target.fills ?? {}).includes('"columns":'))
      )
        return {};
      const files = executed.outcome.files;
      const declared = new Map<string, ReturnType<typeof blueprintDeclaredCollectionV1>>();
      const fieldType = (collection: string, field: string): string | undefined => {
        if (!declared.has(collection))
          declared.set(collection, blueprintDeclaredCollectionV1(files, collection));
        return declared.get(collection)?.[field]?.type;
      };
      for (const module of executed.outcome.changed) {
        for (const node of moduleStatements(module.file.nf)) {
          const marker = instanceMetadataV1(node);
          if (marker === undefined || !Instance.is(marker) || Instance.id(marker) !== target.id)
            continue;
          const record = instanceRecordFromNodeV1(marker);
          const cardHeaders = cardHiddenHeadersV1(
            target.id,
            record,
            {
              ...(target.fills === undefined
                ? {}
                : { fills: target.fills as unknown as Readonly<Record<string, JsonValue>> }),
              appendsColumns,
              override: target.override,
              part: record.assembly !== undefined,
            },
            fieldType,
          );
          return cardHeaders.length === 0 ? {} : { cardHeaders };
        }
      }
      return {};
    };
    return {
      kind: "applied",
      executed,
      files:
        appSheet === undefined
          ? executed.files
          : executed.files.map((file) => (file.path === appSheet.path ? appSheet : file)),
      modules: nfExecutedModuleChangesV1(executed),
      ...(catalogChanged
        ? {
            catalogEvidence: issueCatalogSourceEvidenceV1({
              previous,
              outcome: executed.outcome,
              correspondence: done.sourceRelation!,
            }),
          }
        : {}),
      covered:
        executed.outcome.verification === "trusted" && [...createdCovered.values()].every(Boolean),
      createsCovered: [...createdCovered.values()].every(Boolean),
      unqualified: projectTemplates.some((key) => !qualifiedProjectTemplates.has(key)),
      projectTemplates,
      entries: done.entries.map((row, index) => {
        const into = folded.get(index);
        if (into !== undefined) {
          // A folded entry changed what its create changed; a member operation reports the create's node and area, the areas it implied counted once.
          const create = createdOf(into);
          const member = requested[index]!.kind.startsWith("member.") ? create.area : undefined;
          const created = areaSource(into) === index ? (areaOf.get(into)?.created ?? []) : [];
          // An append to a part of the create names that part's instance.
          const update = requested[index]!;
          const part =
            update.kind === "instance.update" && isApplicationRefV1(update.id)
              ? create.assembly?.parts[update.id.part!]
              : undefined;
          return {
            changed: done.entries[into]!.changed,
            ...(member === undefined ? {} : { area: { ...member, created } }),
            ...(part === undefined || !("id" in part)
              ? {}
              : { instance: { id: part.id, root: part.root } }),
          };
        }
        // An app.update changed what its edit changed, the stylesheet included.
        if (index === appIndex) return appOutcome!;
        const area = areaOf.get(index);
        const places = placesOf(index);
        const replanned = replannedOf(index, row.replanned);
        if (!row.changed)
          return {
            changed: false,
            ...(area === undefined ? {} : { area }),
            ...reusedOf(index),
            ...(places === undefined ? {} : { places }),
            ...(replanned === undefined ? {} : { replanned }),
            ...rewritesOf(index),
            ...(row.conflict === undefined
              ? {}
              : { blocked: { code: row.conflict.code, message: row.conflict.message } }),
          };
        const declarations =
          requested[index]!.kind === "nf-edit"
            ? executed.outcome.operations[row.at]?.declarations
            : undefined;
        const moved = movedTo.get(index);
        return {
          changed: true,
          ...(row.dropped === undefined ? {} : { dropped: row.dropped }),
          ...(row.merged === undefined ? {} : { merged: row.merged }),
          ...(row.removedChildren === undefined ? {} : { removedChildren: row.removedChildren }),
          ...cardHeadersOf(index),
          ...staleOf(index, row.stale),
          ...(row.restored === undefined ? {} : { restored: row.restored }),
          ...(declarations === undefined ? {} : { declarations }),
          ...(moved === undefined ? {} : { moved }),
          ...(area === undefined ? {} : { area }),
          ...(row.removal === undefined ? {} : { removal: row.removal }),
          ...createdOf(index),
          ...(unlinkedOf.has(index) ? { unlinked: unlinkedOf.get(index)! } : {}),
          ...(reasonsOf.has(index) ? { unlinkedReason: reasonsOf.get(index)! } : {}),
          ...(unrendered.has(index) ? { unrendered: true as const } : {}),
          ...(places === undefined ? {} : { places }),
          ...headersOf(index, places),
          ...enumMergesOf(index),
          ...rewritesOf(index),
          ...(replanned === undefined ? {} : { replanned }),
        };
      }),
    };
  }

  async function prepareBatch(
    request: ProgramTemplateBasisV1 & { readonly batch: ApplicationBatchV1 },
  ): Promise<SourceBatchPreparationV1> {
    const result = await applyBatch(request);
    if (result.kind !== "applied") return result;
    if (request.expectedHead === null) throw new TypeError("A batch needs an existing saved head");
    // An untrusted batch (an element or collection operation) has no covered NF: its printed text is normalized and qualified like a text edit.
    const covered = result.unqualified
      ? undefined
      : programCoveredNfV1({
          selector: result.executed.retained.selector,
          retained: result.executed.retained.normalized,
          outcome: result.executed.outcome,
        });
    await writeProgramRecords(request.programId, result.executed);
    const prepared = await programPorts().prepareSubmission({
      programId: request.programId,
      expectedHead: request.expectedHead,
      files: result.files,
      ...(result.catalogEvidence === undefined ? {} : { catalogEvidence: result.catalogEvidence }),
      ...(covered === undefined ? {} : { covered }),
    });
    if (prepared.kind !== "prepared") return prepared;
    preparedTemplates.set(prepared.prepared, result.projectTemplates);
    return {
      kind: "prepared",
      prepared: prepared.prepared,
      covered: result.covered,
      unqualified: result.unqualified,
      modules: result.modules,
      entries: result.entries,
    };
  }

  async function catalog(
    request: SourceTemplateBasisV1,
  ): ReturnType<ProgramTemplateFillerV1["catalog"]> {
    const begun = await begin(request);
    if (begun.kind === "refused") return begun;
    const { core: instances, resolveItem } = instanceCore(begun);
    const reads = elementReads(begun);
    /** A handle the observed revision does not hold. */
    const staleNode = (what: "element" | "declaration", handle: Required<NfNodeHandleV1>) => ({
      kind: "refused" as const,
      diagnostics: [
        {
          code: "KST_SOURCE_TARGET_STALE",
          fault: "user" as const,
          message: `${what} ${handle.id} is absent from the observed revision of ${handle.path}; read the current revision again`,
          repair: {
            id: "reread-source-basis",
            params: { reason: "node-handle", path: handle.path },
          },
        },
      ],
    });
    // `current` is the accepted schema; unsaved source declares its own.
    const schema = () =>
      begun.unsaved === null ? begun.current.schema : occurrenceFrom(begun.retained).schema;
    return Object.freeze({
      ownedDeclarations: () => instances.owned(),
      collections(): CollectionPlacesResultV1 {
        if (begun.project === undefined) return { kind: "collections", collections: [] };
        return collectionPlacesV1({
          files: begun.retained.normalized.files,
          instances,
          resolveItem,
          schema: schema(),
          resolveBlueprint: (name) => blueprints().find((row) => row.name === name),
        });
      },
      collectionFieldPlaces: (collection: CollectionV1, fields: readonly NfCollectionFieldV1[]) =>
        collectionFieldPlacesV1({ collection, fields, schema: schema(), instances, resolveItem }),
      pageFiles(fills: readonly Pick<ProgramTemplateFillV1, "template" | "fills" | "placement">[]) {
        // As a set's plan claims them (`expandEntries`): the modules that exist, then each earlier page file.
        const claimed = new Set([
          ...begun.retained.normalized.files.map((file) => file.path),
          ...begun.retained.modules.map((module) => module.path),
        ]);
        const requested = new Map<string, string>();
        return fills.map(({ template, fills, placement }) => {
          if (placement.kind !== "route") return undefined;
          const table = tableOf(template, begun.retained);
          const page = filePageOf(
            begun,
            "slots" in table ? table : undefined,
            fills,
            placement,
            claimed,
            requested,
          );
          return page?.kind === "file" ? page.file : undefined;
        });
      },
      elementFacts(element: Required<NfNodeHandleV1>) {
        const owned = instances.owned();
        if (owned.kind === "refused") return owned;
        if (!sourceNodeAtV1(reads.files, element)) return staleNode("element", element);
        const executor = reads.executor(element.path);
        if (executor.kind === "refused") return executor;
        const facts = sourceElementFactsV1({
          files: reads.files,
          element,
          owned: owned.declarations,
          writable: reads.writable,
          executor: executor.executor,
          renderScope: reads.renderScope,
        });
        // The refusal the NF executor gives an element operation on a fragment.
        if (facts === undefined && sourceFragmentAtV1(reads.files, element)) {
          const detail =
            "an element edit needs an element; a fragment has no properties and no single text";
          return {
            kind: "refused" as const,
            diagnostics: [
              {
                code: "KST_SOURCE_OPERATION_INAPPLICABLE",
                fault: "user" as const,
                message: detail,
                repair: {
                  id: "fix-source-operation",
                  params: { index: 0, operation: "nf-edit", reason: "jsx-form", detail },
                },
              },
            ],
          };
        }
        // Another node of this revision: no element there.
        return facts !== undefined
          ? { kind: "element" as const, facts }
          : staleNode("element", element);
      },
      elementReferences(element: Required<NfNodeHandleV1>) {
        const owned = instances.owned();
        if (owned.kind === "refused") return owned;
        if (!sourceNodeAtV1(reads.files, element)) return staleNode("element", element);
        return {
          kind: "references" as const,
          ...sourceElementReferencesV1({ files: reads.files, element, owned: owned.declarations }),
        };
      },
      elementLiterals(element: Required<NfNodeHandleV1>) {
        const literals = sourceElementLiteralSlotsV1(reads.files, element);
        return literals === undefined
          ? staleNode("element", element)
          : { kind: "literals" as const, ...literals };
      },
      declarationFacts(declaration: Required<NfNodeHandleV1>) {
        const owned = instances.owned();
        if (owned.kind === "refused") return owned;
        if (!sourceNodeAtV1(reads.files, declaration)) return staleNode("declaration", declaration);
        const executor = reads.executor(declaration.path);
        if (executor.kind === "refused") return executor;
        const facts = sourceDeclarationFactsV1({
          files: reads.files,
          declaration,
          owned: owned.declarations,
          writable: reads.writable,
          executor: executor.executor,
          renderScope: reads.renderScope,
        });
        return facts === undefined
          ? { kind: "none" as const }
          : { kind: "declaration" as const, facts };
      },
      async check(
        request: { readonly nfEdit: unknown } | { readonly batch: unknown },
      ): Promise<SourceEditCheckV1> {
        // An edit is a one-entry batch, checked as a save would run it.
        const single = "nfEdit" in request;
        const owned = single ? ownSourceTargetNfEditV1(request.nfEdit) : undefined;
        if (owned !== undefined && !owned.ok)
          return { kind: "refused", diagnostics: [owned.diagnostic] };
        const { operations } = ownApplicationWriteRequestV1(
          {
            operations:
              owned?.ok === true
                ? [{ kind: "nf-edit", nfEdit: owned.edit }]
                : (request as { readonly batch: unknown }).batch,
          },
          { host: true },
        );
        // The session's basis is the one the check runs on: the batch applies to it as it is.
        const result = await batchOn(
          begun,
          { entries: operations },
          async (operations, writable, typeOf, printed) =>
            begun.project !== undefined
              ? executeProjectNfOperationsOnV1(
                  begun.retained,
                  operations,
                  projectOperandRecords(),
                  entryModule,
                  reprint,
                  routingOf(begun),
                  writable,
                  typeOf,
                  printed,
                )
              : executeProgramNfOperationsOnV1(
                  begun.programId!,
                  begun.retained,
                  operations,
                  await programOperandRecords(begun.programId!, operations),
                  begun.retained.selector,
                  reprint,
                ),
        );
        if (result === "moved") throw new TypeError("A checked batch runs on its session's basis");
        if (result.kind === "refused")
          return {
            kind: "refused",
            diagnostics: result.diagnostics,
            ...(result.entries === undefined ? {} : { entries: result.entries }),
          };
        if (result.kind === "unchanged")
          return { kind: "checked", changed: false, modules: [], unreferenced: [] };
        // The classifier names its nodes by handle; an address is the batch planner's to resolve and is not read here.
        return {
          kind: "checked",
          changed: true,
          modules: result.modules,
          entries: result.entries,
          // One edit also reports the executor's per-operation results.
          ...(single ? { operations: result.executed.outcome.operations } : {}),
          unreferenced: sourceUnreferencedDeclarationsV1({
            before: result.executed.retained.normalized.files,
            after: result.executed.outcome.files,
            operations: operations.flatMap((entry) =>
              entry.kind === "nf-edit"
                ? (entry.nfEdit.operations as readonly SourceTargetNfEditOperationV1[])
                : [],
            ),
          }),
        };
      },
      instances(
        query:
          | Exclude<CatalogInstanceQueryV1, { readonly kind: "update" | "assembly-update" }>
          | CatalogInstanceUpdateQueryV1,
      ): CatalogInstanceResultV1 {
        if (query.kind !== "update" && query.kind !== "assembly-update")
          return instances.query(query);
        const update = coreUpdate(query, begun);
        return "diagnostic" in update
          ? {
              kind: "refused",
              diagnostics: [
                {
                  ...update.diagnostic,
                  repair: {
                    ...update.diagnostic.repair,
                    params: update.diagnostic.repair.params ?? {},
                  },
                },
              ],
            }
          : instances.query(update);
      },
      list: () => listFrom(begun),
      read(
        template: ProgramTemplateRefV1,
        fills: Readonly<Record<string, ProgramTemplateFillValueV1>>,
        at?: NfRouteParamsTargetV1,
      ) {
        try {
          return readFrom(begun, template, fills, at);
        } catch (error) {
          if (!(error instanceof TemplateFillRequestError)) throw error;
          return refusedWith(
            begun.retained.selector,
            userDiagnostic("KST_SOURCE_REQUEST_INVALID", error.message, "fix-source-request", {
              component: "template_read",
              reason: "request-shape",
            }),
          );
        }
      },
      async readBlueprint(blueprint: string, params: Readonly<Record<string, JsonValue>>) {
        try {
          return await readBlueprintFrom(begun, blueprint, params);
        } catch (error) {
          if (!(error instanceof TemplateFillRequestError)) throw error;
          return refusedWith(
            begun.retained.selector,
            userDiagnostic("KST_SOURCE_REQUEST_INVALID", error.message, "fix-source-request", {
              component: "template_read",
              reason: "request-shape",
            }),
          );
        }
      },
      expressionSlot: (
        template: ProgramTemplateRefV1,
        slot: string,
        upstream: Readonly<Record<string, string>>,
      ) => expressionSlotFrom(begun, template, slot, upstream),
    });
  }

  return Object.freeze({
    fill,
    prepare,
    fillSet,
    prepareSet,
    applySet,
    prepareInstanceUpdate,
    applyInstanceUpdate,
    prepareBatch,
    applyBatch,
    saved,
    list,
    read,
    catalog,
    libraryTemplates,
    async close() {
      closed = true;
      await checkerQueue;
      const prior = checker;
      checker = undefined;
      await prior?.checker.close();
    },
  });
}
