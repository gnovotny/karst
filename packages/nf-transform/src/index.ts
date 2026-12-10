/** @karst/nf-transform — TS ⇄ normal form: normalize, blake3 merkle ids, canonical print. */
export const PACKAGE_NAME = "@karst/nf-transform";

export {
  DEFAULT_CLIENT_ENTRY_MODULE,
  selectClientEntryV1,
  type ClientEntryCandidateV1,
  type ClientEntryRungV1,
  type ClientEntrySelectionV1,
} from "./client-entry";

export {
  bindInlineServerFunctionSites,
  inlineServerFunctionSitesOf,
  normalizeSource,
} from "./normalize-source";

export type {
  NormStylesheetFile,
  ProjectStylesheetSource,
  ResolvedStyleImport,
  StylesheetAtRuleNF,
  StylesheetContentId,
  StylesheetDeclarationNF,
  StylesheetId,
  StylesheetImportNF,
  StylesheetNF,
  StylesheetNodeNF,
  StylesheetProvenance,
  StylesheetProvenanceEntry,
  StylesheetRuleNF,
  StylesheetSourceSpan,
} from "./stylesheet";
export {
  DEFAULT_CANDIDATE_DISCOVERY,
  UNSELECTED_CANDIDATE_DISCOVERY,
  asCandidateDiscoveryMode,
  asProjectCandidateSetId,
  asStyleDependencyGraphId,
  canonicalBytewiseCompare,
  canonicalStyleDependencyGraph,
  isExactContentId,
  isIdentityArray,
  isIdentityRecord,
  isNonemptyPrimitiveString,
  isNonNegativeSafeInteger,
  isPortableLogicalPath,
  isPrimitiveString,
  styleDependencyGraphIdOf,
  styleDependencyGraphPayload,
  StyleDependencyError,
  StyleDependencyGraphError,
  type CandidateDiscoveryMode,
  type CanonicalStyleDependencyGraph,
  type ProjectCandidateSetId,
  type StyleDependencyEdge,
  type StyleDependencyGraphErrorField,
  type StyleDependencyGraphErrorReason,
  type StyleDependencyGraphId,
  type StyleDependencyKind,
  type StyleDependencySource,
  type StyleDependencySourceDraft,
  type StyleInputTrustClass,
  type StyleResolutionKind,
} from "./style-dependency";
export {
  buildNormalizedProjectTreeV2,
  decodeDerivedProjectManifestV2,
  decodeNormalizedProjectRevisionV2,
  decodeNormalizedProjectTreeBranchV2,
  decodeNormalizedProjectTreeLeafV2,
  derivedProjectManifestV2,
  encodeDerivedProjectManifestV2,
  encodeNormalizedProjectRevisionV2,
  encodeNormalizedProjectTreeBranchV2,
  encodeNormalizedProjectTreeLeafV2,
  normalizedProjectRevisionV2,
  normalizedProjectRootIdV2,
  normalizedProjectTreeBranchV2,
  normalizedProjectTreeChildV2,
  normalizedProjectTreeLeafV2,
  updateNormalizedProjectTreeV2,
  validateDerivedProjectManifestV2,
  validateNormalizedProjectRevisionV2,
  validateNormalizedProjectTreeBranchV2,
  type DerivedImportBindingV1,
  type DerivedProjectManifestIdV2,
  type DerivedProjectManifestV2,
  type DerivedResolutionKindV1,
  type NormalizedProjectBranchIdV2,
  type NormalizedProjectLeafIdV2,
  type NormalizedProjectLeafV2,
  type NormalizedProjectRevisionIdV2,
  type NormalizedProjectRevisionV2,
  type NormalizedProjectRootIdV2,
  type NormalizedProjectTreeBranchV2,
  type NormalizedProjectTreeChildV2,
  type NormalizedProjectTreeLeafV2,
} from "./final-normalized-project-codecs";
export type { CandidateSite } from "./class-candidates";
export {
  harvestClassCandidates,
  type CandidateHarvest,
  type CandidateProvenance,
  type DynamicClassDegradation,
  type NodeOccurrencePath,
} from "./class-candidate-harvest";
// The sole public project-normalization contract: modules plus an
// engine-normalized stylesheet in, an identified StyledNormProject out.
export {
  normalizeProject,
  type ProjectInput,
  type NormalizedProjectInput,
  type NormalizeStyledProjectOptions,
  type StyledNormProject,
} from "./styled-project";
export {
  styledProjectIdOf,
  styledProjectIdPayload,
  type StyledProjectIdentityInput,
} from "./styled-project-hash";
// assignIds: the NF-side binding of nf-core's canonical merkle walk
// (conformance pins cross-package id congruence).
export { assignIds, assignIdsSync } from "./hash";
export {
  assertMemoReparseCongruence,
  assertHandlerReparseCongruence,
  memoExprSourceImage,
  memoLiftName,
  handlerArrowSourceImage,
  handlerLiftName,
} from "./lift-name";
export {
  memoLiftNameForAdmittedNf,
  extendTemplateBinderEnv,
  handlerLiftNameForAdmittedNf,
  templateBinderEnv,
} from "./lift-identity";
export {
  classifyLiftRoot,
  isMemoLiftRoot,
  isHandlerLiftRoot,
  type LiftRootClassification,
  type LiftRootClassificationOptions,
  type LiftRootRefusalCause,
} from "./lift-root";
export { sourceContentHash } from "./project-correspondence";
// Project-level wire admission owns canonical congruence.
export {
  admitWireProject,
  type ProjectAdmission,
  type WireAdmissionFile,
  type WireAdmissionProvenance,
} from "./wire-admission";
export { MAX_NF_DEPTH, NormalizeError } from "./proto";
export { httpMethodNameReservedError } from "./project";
export { canonicalClassAttributeName } from "./class-attribute-alias";
// Typed repair metadata (docs/specs/product-invariants.md#diagnostics). `params` is scalars-only by construction —
// see `RepairParamValue` for why the bound sits below "any JSON value".
export type { Repair, RepairParamValue } from "./proto";
// Per-module parse with export flags + import manifest.
export {
  inlineServerFunctionSourceRecordsOf,
  parseModuleToProto,
  parseToProto,
  type ImportBinding,
  type InlineServerFunctionSourceRecord,
  type ParsedModule,
  SINGLE_SOURCE_MODULE_PATH,
  SINGLE_SOURCE_PRINT_SPECIFIERS,
} from "./normalize";
export {
  printElement,
  printModule,
  printModuleDeclaration,
  printTopLevelDecl,
  printTopLevelDeclWithSites,
  authoredUseMarkerForDeclaration,
  authoredUseMarkerForProjectedOccurrence,
  type PrintImportSpecifiersV1,
} from "./print";
export type {
  AuthoredUseRole,
  PrintedAuthoredUseMarker,
  PrintedAuthoredUseRecord,
} from "@karst/atlas";
export type { NormalizeSourceOptions } from "./normalize";
export { LANGUAGE_VALUE_IDENTS } from "./language-value-idents";
export { degradeDynamicClass, type StyleDiagnostic } from "./class-degrade";
// Multi-file project substrate.
export {
  validateProjectPaths,
  canonicalFileOrder,
  splitFileEnvelope,
  // Module layer under normalizeProject — no stylesheet, no projectId. The
  // identity/reconciliation lane uses it because module identity ignores CSS.
  normalizeProjectModules,
  normalizeProjectModulesSync,
  // Diagnostics-only analysis beside admission (#389). Never returns NF.
  projectIdOf,
  enforceSourceAstDepth,
  ACCEPTED_PROJECT_SOURCE_LIMITS_V1,
  MAX_PROJECT_SOURCE_UTF8_BYTES,
  MAX_PROJECT_SOURCE_AST_NODES,
  MAX_PROJECT_SOURCE_FILES,
  normalizationSidecarOfV1,
  restoreNormalizedFileV1,
  restoreNormalizedProjectFilesV1,
  issuedNormalizationOfV1,
  issuedSpansOfV1,
  sourceUseRowsV1,
  authenticatedAuthoredSourceOccurrencesOf,
  authenticatedSourceMapOccurrencesOf,
  authenticatedAuthoredSourceTextOf,
  authenticatedInlineServerFunctionSitesOf,
  authenticatedSourceCommentsOf,
  authenticatedNameRowsOf,
  sourceCommentFingerprintV1,
  normalizedFileOwnsDeclarationV1,
  declaringExportPathV1,
  defaultImportMismatchDetailV1,
  exportedValueNamesV1,
  fixImportRepairV1,
  projectExportRowsV1,
  type ProjectSourceFile,
  type ProjectSource,
  type DeferredProjectImportResolutionV1,
  type OutsideImportResolutionV1,
  type OutsideImportV1,
  type NormFile,
  type NormalizationSidecarV1,
  type NameRowV1,
  type RestoredModuleV1,
  type NormProject,
  type IssuedNormalizationV1,
  type SpanRowV1,
  type SpanTableV1,
  type SpanV1,
  type SourceUseProvenanceRow,
  type SourceCommentRowV1,
  type SourceCommentTableV1,
  type AuthenticatedAuthoredSourceOccurrence,
  type NormalizeProjectOptions,
  type ProjectImportRewriteSource,
  type ProjectRewrite,
} from "./project";
export {
  applyProjectRewriteSourceEdits,
  projectRewriteSourceEdits,
  type ProjectRewriteSourceEdit,
} from "./project-rewrites";
export {
  formatNamedImport,
  printCommentBasisOf,
  printProject,
  type PrintCommentBasisV1,
} from "./print-project";
// Lexically resolved source references for host-owned catalog code projections.
export {
  referenceSites,
  uniqueNfJsxReferenceV1,
  type ReferenceSite,
  type NfUniqueJsxReferenceV1,
} from "./nf-operations/scope";
// The area tag and record lines of a JSDoc block, as the area reader and writer read them.
export {
  areaBlocksOfV1,
  areaJsdocLinesV1,
  withoutAreaRecordsV1,
  type AreaBlockRoleV1,
  type AreaBlockV1,
  type AreaJsdocLinesV1,
} from "./nf-operations/area-comments";
// Collection facts.
export { entityStatementFromNorm } from "./statement-termination";

export { collectionDeclarationCall, isEntityDecl } from "./decl-shape";
// backlog #598: the one authority for "which top-level decl kinds carry their name
// in atom[0]". It was private, so `@karst/authoring-surface` kept a hand copy that aged three
// kinds behind it and silently dropped a collision guard. Exported so there is a
// set to consume rather than a list to mirror.
export { ATOM0_NAMED_DECL_KINDS } from "./decl-shape";
// Project collection and dialect declarations.
export {
  DtsProjectionError,
  emitCollectionDts,
  emitCollectionDtsV1,
  emitProjectDialectDts,
  type CollectionDtsEntryV1,
} from "./dts";
// `DtsServingProjection` is the structural shape the declaration emitters read a posture
// through. Exported so `@karst/authoring` — which threads it from the
// reconciler's authorities to the emitter — can name it without deep-importing a
// module path, and without this package ever depending on `@karst/authoring-surface`, which
// depends on it.
export type { CollectionDtsFacts, DtsServingProjection } from "./dts";
export {
  enforceServerOperationAdmission,
  unitEnvironmentReadNamesV1,
  unitEnvironmentReadNamesRowsV1,
  seedUnitEnvironmentReadNamesV1,
  moduleAnalysisTablesV1,
  seedModuleAnalysisTablesV1,
  failServerOperation,
  helperDeclarationAtV1,
  importMetaEnvReferencesV1,
  importsServerOperationPlacementV1,
  processReferencesV1,
  querySourceEffectReason,
  reifyServerFunctionTransport,
  serverOnlyHelperOfV1,
  type ModuleAnalysisTablesV1,
  type ProcessReferenceV1,
  type UnitEnvironmentReadNamesRowV1,
  type ReifiedServerFunctionTransport,
  type ServerOperationAdmissionFile,
} from "./server-operation-admission";
export {
  clientProcessReferencesV1,
  type ClientProcessReferenceV1,
} from "./client-process-placement";
export type {
  NativeQueryAuthorityViolationReasonV1,
  NativeQueryAuthorityViolationV1,
  NativeRenderEdgeV1,
  NativeResolvedRouteV1,
  NativeRouteAnchorV1,
  NativeRouteV1,
  NativeUnresolvedRouteReasonV1,
  NativeUnresolvedRouteV1,
} from "./native-facts-routes";
export { exportedNamesV1 } from "./native-facts-routes";
// File-route discovery.
export {
  fileRouteClientFileV1,
  fileRouteClientProjectV1,
  fileRouteMixedClientProjectionV1,
  serverBodyImportLocalsV1,
  type FileRouteMixedClientProjectionV1,
} from "./file-route-client-projection";
export { isCommitDirectiveV1, type CommitDirectiveV1 } from "./decl-shape";
export { isServerFunctionNodeV1 } from "./server-values";
export {
  commitDirectiveDiagnosticsV1,
  commitDirectiveOfFunctionV1,
  commitDirectiveOfServerCallableV1,
  commitDirectiveRowsV1,
  type CommitDirectiveRefusalV1,
  type CommitDirectiveRowV1,
  FILE_ROUTE_CONVENTION_REVISION,
  FILE_ROUTE_HTTP_METHODS,
  FILE_ROUTE_MANIFEST_SPECIFIER,
  fileRouteHttpPageConflictsV1,
  fileRouteHttpPublicAssetConflictsV1,
  fileRouteHttpProfileUnsupportedV1,
  fileRouteHttpServingV1,
  fileRouteHttpEntryIdV1,
  fileRouteHttpStructureVersionV1,
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  isFileRouteModulePathV1,
  routeFileOfPathV1,
  routePathFromFileV1,
  sameFileRouteModuleFactsV1,
  stripRouteGroups,
  type FileRouteDiagnosticCodeV1,
  type FileRouteDiagnosticV1,
  type FileRouteDeclaredPageV1,
  type FileRouteEntryV1,
  type FileRouteHandlerV1,
  type FileRouteHttpEntryStructureV1,
  type FileRouteHttpMethodV1,
  type FileRouteHttpExecutorV1,
  type FileRouteHttpProfileReasonV1,
  type FileRouteHttpServingV1,
  type FileRouteHttpTableStructureV1,
  type FileRouteInventoryV1,
  type FileRouteModuleFactsV1,
  type FileRouteReservedHostPathV1,
  type FileRoutePageV1,
  type FileRouteRolesV1,
  type FileRouteRootDeclarationV1,
  fileRouteRootDeclarationsV1,
} from "./native-facts-file-routes";
// The shared route projection.
export {
  FileRouteRefusalError,
  NATIVE_GENERATED_ROOT_PATH_V1,
  NO_ROUTE_DIRECTORY_V1,
  nativeDeclarationOwnerV1,
  nativeFileRouteDiagnosticsV1,
  nativeFileRouteIdV1,
  nativeFileRouteOutletIdV1,
  nativeFileRoutesOwnerV1,
  nativeGeneratedRootOwnerV1,
  nativeRouteAuthoredRouterSlotV1,
  nativeRouteDeclarationSlotV1,
  nativeRouteGeneratedEntrySlotV1,
  nativeModuleTagSlotsV1,
  nativeRouterOwnerDiagnosticsV1,
  nativeRouterTableRoutesV1,
  nativeRouteOwnerSlotOfCallV1,
  nativeRouteProjectionV1,
  nativeRouteRootIdV1,
  nativeFileRouteConfigObjectV1,
  nativeFileRoutePagesV1,
  nativeRouteFilePagesV1,
  nativeRouteRoutingOfProjectV1,
  refuseFileRoutesV1,
  type NativeDeclaredRouteRowV1,
  type NativeFileRouteConfigObjectV1,
  type NativeFileRoutePageRowV1,
  type NativeFileRouteRowV1,
  type NativeFileRouteV1,
  type NativeRouteProjectionInputV1,
  type NativeRouteProjectionRowV1,
  type NativeRouteProjectionV1,
  type NativeRouteRoutingInputV1,
} from "./native-route-projection";
// Generated file-route modules: the bound page structure and its manifest.
export {
  FILE_ROUTE_FLAGS_MODULE_SOURCE,
  FILE_ROUTE_FLAGS_SPECIFIER,
  FILE_ROUTE_GENERATED_MODULE_SPECIFIERS,
  fileRouteGeneratedModuleTargetIdV1,
  isFileRouteGeneratedModuleSpecifierV1,
  nativeFileRoutePagesStructureV1,
} from "./native-file-route-manifest";
export {
  fileRouteHttpMatcherV1,
  type FileRouteHttpLookupV1,
  type FileRouteHttpMatchableV1,
} from "./file-route-http-matcher";
// The native data classification pass and its invalidation surfaces.
export {
  checkModuleDataClassificationV1,
  classifyModuleDataDeclarationsV1,
  classifyProjectDataDeclarationsV1,
  dataClassificationSurfaceDeltaV1,
  dataClassificationSurfaceV1,
  isDataDeclarationKind,
  refuseEnclosingClientCapturesV1,
  selectReclassificationV1,
  type DataClassificationSurfaceDeltaV1,
  type DataClassificationSurfaceV1,
  type DataDeclarationKindV1,
  type DataDeclarationMismatchV1,
  type DataDeclarationV1,
  type DataKindClassV1,
  type ExplicitGetV1,
  type ModuleDataClassificationV1,
  type ProjectDataClassificationV1,
  type ReclassificationImporterV1,
  type ReclassificationSelectionV1,
  type ServerCandidateV1,
  type ServerOperationQueryRootsV1,
} from "./native-data-classification";
export {
  nativeFactsViewV1,
  nativeModuleFactsV1,
  nativeNearestSpanOfV1,
  nfStatementLinesV1,
  nfOccurrenceV1,
  nativeTargetAtV1,
  nativeTargetKeyV1,
  nativeTargetPathV1,
  sameNativeTargetV1,
  peelOccurrenceV1,
  type NativeBindingIdentityV1,
  type NativeDirectiveV1,
  type NativeFactsProjectV1,
  type NativeFactsViewV1,
  type NativeModuleFactsV1,
  type NativeOwnerV1,
  type NativeParameterPathV1,
  type NativeReferenceV1,
  type NativeTargetV1,
  type NfOccurrenceV1,
} from "./native-facts";
export { nativeFactReadsV1 } from "./native-facts-calls";
export type {
  NativeActionMemberNameV1,
  NativeActionMemberV1,
  NativeArgumentRoleV1,
  NativeArgumentSiteV1,
  NativeCallClassV1,
  NativeCallEdgeV1,
  NativeCallV1,
  NativeQueryKeyV1,
  NativeServerFunctionV1,
  NativeServerRootsV1,
  NativeServerRootV1,
} from "./native-facts-calls";

/** The installed Solid compiler's JSX text whitespace rule (`trimWhitespace`). */
export { cookJsxText, escapeJsxText, jsxTextGlue, trimJsxTextWhitespace } from "./jsx-text";

// Template preparation.
export {
  admitBuildPreparedTemplateTableV1,
  prepareTemplate,
  templateDeclarationStateSitesV1,
  templateShadowsDateV1,
} from "./template/prepare";
export {
  accessorResult as templateAccessorResultV1,
  templateAnyAccessorFactV1,
  templateLiteralCoreV1,
  templateRowKeyMemberV1,
  templateAccessorMismatchV1,
  templateValueAccessorFactV1,
  type TemplateRowKeysShapeV1,
} from "./template/type-facts";
export {
  lucideIconRefusalV1,
  templateIconFactV1,
  templateIconLocalsV1,
  type LucideIconNamesV1,
} from "./template/icons";
export type {
  HoleSpec,
  TemplateCollectionPresetV1,
  TemplateFieldFilter,
  TemplateImportRequirement,
  TemplateInstanceKeyOccurrenceV1,
  TemplateOrigin,
  TemplatePreparation,
  TemplatePreparationOptions,
  TemplatePreparationReason,
  TemplateSlot,
  TemplateSlotKind,
  TemplateSlotOccurrence,
  TemplateSlotPlacement,
  TemplateSlotTable,
  TemplateStateSiteKindV1,
  TemplatePreparedStateSiteV1,
} from "./template/prepare";
export type {
  TemplateMemberAddressV1,
  TemplateNodeMapEntryV1,
  TemplateStateSiteV1,
} from "./template/node-map";

// Template filling and placement.
export {
  fillTemplate,
  keyedTemplateFillsV1,
  lowerTemplateExpressionSourceV1,
  templateChildShapeV1,
  templateCollectionTitleSlotV1,
  templateCollectionOptionalFieldsV1,
  templateCollectionFillMismatchV1,
  templateInstanceRouterKeyV1,
  templateSlotActiveV1,
  templateStoredInertFillsDroppedV1,
  templateWhenExcludedV1,
  TemplateFillRequestError,
  templateUnknownSlotErrorV1,
  TemplateTableError,
} from "./template/fill";
export type {
  FilledTemplate,
  HeldTemplate,
  TemplateCheckerQuery,
  TemplateCheckerVerdict,
  TemplateCheckerVerdictLookup,
  TemplateFillImport,
  TemplateFillImportSource,
  TemplateFillOptions,
  TemplateFillRefusal,
  TemplateFillResult,
  TemplateFillValue,
  TemplateLiteralValue,
  TemplateOptionalFieldV1,
  TemplateSpecializationLookup,
  TemplateSpecializedSlotFact,
  TemplateUncoveredFill,
} from "./template/fill";
export {
  filledTemplateInstanceModuleV1,
  filledTemplateMemberOperandV1,
  filledTemplateRootMountOperandV1,
  isPageShellV1,
  placeFilledTemplate,
  templatePlacementSiteV1,
} from "./template/place";
export { freeModuleStemV1 } from "./template/module-stem";
export { collectionStatementFromNode } from "./collection-declaration";
export type { FilledTemplatePlacement } from "./template/place";
export {
  instanceDeclarationProjectionV1,
  instanceCodeProjectionV1,
  instanceMemberPlaceholderV1,
  withFilledTemplateInstanceV1,
  type InstanceProjectionMemberV1,
} from "./instance-projection";
export {
  mergeNfTreesV1,
  type NfMergeConflictReasonV1,
  type NfMergeConflictV1,
  type NfMergeKeptV1,
  type NfMergeRegionV1,
  type NfMergeRestoreV1,
  type NfTreeMergeV1,
} from "./instance-merge";
export {
  catalogInstanceMarkerRowsV1,
  catalogAssemblyRecordRowsV1,
  verifyCatalogInstanceMarkerRowsV1,
  verifyCatalogAssemblyRowsV1,
  verifyCatalogInstanceMarkersV1,
  type CatalogInstanceMarkerRowV1,
  type CatalogAssemblyRecordRowV1,
  type CatalogInstanceMarkerDiagnosticV1,
} from "./instance-marker-verification";
export {
  assemblyRecordCommentsV1,
  isAssemblyRecordTextV1,
  isInstanceMarkerTextV1,
  type AssemblyRecordRefusalReasonV1,
  type InstanceMarkerRefusalReasonV1,
} from "./instance-markers";
export {
  catalogRecordDigestOfNodeV1,
  catalogRecordOfNodeV1,
  catalogRecordsOfModulesV1,
} from "./catalog-record-nodes";

// Expression-slot enumeration for selector-only authoring.
export {
  assembleConjunction,
  enumerateExpressionSlot,
  EXPRESSION_ENUMERATION_DEFAULT_BOUNDS,
} from "./template/expression-enumeration";
export type {
  AssemblyResult,
  ConjunctionCondition,
  ConjunctionFactoring,
  ConjunctionLiteralCondition,
  ConjunctionOption,
  ConjunctionPart,
  ConjunctionSelection,
  ExpressionCandidate,
  ExpressionEnumerationBounds,
  ExpressionEnumerationInput,
  ExpressionEnumerationUncovered,
  ExpressionEnumerationUncoveredCode,
  LiteralOperator,
  LiteralShape,
  NullishKind,
  SlotEnumeration,
} from "./template/expression-enumeration";

export { parseInlineResultType, resolveResultType } from "./inline-result-type";
export type {
  InlineResultTypeRepairParams,
  InlineResultTypeResult,
  ResultTypeResolutionOptions,
} from "./inline-result-type";
