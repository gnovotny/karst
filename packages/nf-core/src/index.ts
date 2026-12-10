/** @karst/nf-core — the normal-form schema and canonical encodings. */
export const PACKAGE_NAME = "@karst/nf-core";
export { snapshotJsonValue, type JsonValue, type JsonSnapshot } from "./json-value";

export type { GenerationTier, PatchOrigin } from "./style-origin";

export { isNativeIntrinsicTagName } from "./native-intrinsic";
export {
  intrinsicContentModel,
  intrinsicDescendantModel,
  intrinsicHoldsContent,
  intrinsicParentModel,
  type ContentModelVerdict,
} from "./html-content-model";
export {
  attributeListFacts,
  authoredElementAttributesV1,
  elementAttributeFacts,
} from "./element-attributes";
export type {
  AttributeListFacts,
  AttributeShapeNode,
  EffectiveAttribute,
  ElementAttributeFacts,
} from "./element-attributes";

export {
  DETERMINISTIC_STDLIB_GLOBAL_NAMES,
  PINNED_OPEN_CLIENT_AMBIENT_NAMES,
  PINNED_OPEN_CLIENT_BROWSER_VALUE_NAMES,
  isPinnedOpenClientAmbientName,
  isUnshadowedPinnedOpenClientAmbientRefusal,
} from "./deterministic-stdlib";
export {
  IMPORT_META_ENV_ROW,
  isRelaxedAmbientCallable,
  isRelaxedAmbientConstructible,
  RELAXED_AMBIENT_TABLES,
  relaxedAmbientNames,
  relaxedAmbientRowsByName,
  relaxedAmbientTable,
  type RelaxedAmbientProjection,
  type RelaxedAmbientRow,
  type RelaxedAmbientTable,
} from "./relaxed-ambient-table";
export { NODE_ESM_INTRINSICS } from "./node-esm-intrinsics";
export { CONSTRUCTOR_ROSTER_NAMES } from "./constructor-roster";
export {
  NATIVE_MEMBER_GAPS,
  NATIVE_ONLY_ARRAY_METHODS,
  RELAXED_NATIVE_MEMBERS,
  type NativeMemberGapKind,
} from "./native-member-gaps";

export {
  assignmentWrites,
  assignPatternDefaults,
  assignPatternItems,
  bindingNames,
  callParams,
  isAssignPattern,
  isAssignmentWriteSlot,
  isThisParam,
  paramListBindingNames,
  walkAssignmentTarget,
} from "./binding-names";
export { COMPILED_HANDLER_GLOBAL_IDENT_NAMES } from "./client-handler-globals";
export type { BindingNameNode } from "./binding-names";

export {
  KINDS,
  KIND_SET,
  EXPR_KINDS,
  STMT_KINDS,
  TYPE_KINDS,
  TYPE_KEYWORDS,
  UNARY_OPS,
  BINARY_OPS,
  LOGICAL_OPS,
  ASSIGN_OPS,
  UPDATE_FIXES,
  UPDATE_OPS,
  DECL_KINDS,
} from "./kinds";
export type { NormKind } from "./kinds";
export {
  TYPE_PREC,
  isTypeMemberKind,
  printType,
  printTypeAnn,
  printTypeArgAnn,
  printTypeMember,
  printTypeParams,
  typeMemberKeyText,
  packageImportSpecifier,
  typeNodeText,
  typePrec,
  type ImportSpecifierSpelling,
  type TypePrintSink,
} from "./type-print";
export {
  IMPORT_TARGET_KINDS,
  TYPE_ONLY_IMPORT_ATOM,
  exactImportSpecifier,
  importTargetAtoms,
  importTargetOf,
  importTargetSpecifier,
  isImportStatement,
  isImportTargetRefusal,
  isJoinedRelativePath,
  isPackageImportTarget,
  isServerOnlyMarker,
  isWellFormedImportTarget,
  moduleIsServerOnlyV1,
  plainRelativeSpecifier,
  SERVER_ONLY_MARKER,
  resolveImportTarget,
  sameImportTarget,
  type ImportTargetKind,
  type ImportTargetRefusal,
  type ImportTargetV1,
} from "./import-target";
export {
  deriveImportManifestV1,
  karstDbCollectionLocalsV1,
  serverFunctionsGetLocalsV1,
  routerWrapperHandleV1,
  routeImportBindingHopsV1,
  moduleValueDeclarationsV1,
  moduleValueReadsV1,
  routeImportBindingV1,
  settledImportModeV1,
  type ImportManifestBindingV1,
} from "./import-routing";

// Generated from the kind schema (`./schema/kind-schema.ts`).
// Per-kind accessors are the `@karst/nf-core/nodes` subpath.
export type { NormNodeFields, NormNodeOf, NormNodeUnion } from "./generated/kinds.gen";
export {
  CLASS_ADMITS,
  RUNTIME_VISITOR_KEYS,
  TYPE_EDGE_CHILD_MASK,
  METADATA_CHILD_MASK,
  VISITOR_KEYS,
  localShapeRefusal,
  schemaChildRole,
} from "./generated/shape.gen";
export { makeNode, nodeOf } from "./schema/build";
export {
  CLASS_COMPUTED_KEY_SYMBOLS,
  isPrivateClassKeyV1,
  moduleBindsNameV1,
  enumGlobalShadowMessageV1,
  enumGlobalShadowV1,
  enumInitializerValueV1,
  enumMemberValuesV1,
} from "./schema/rules";
// NF child walks: structural, runtime-analysis and scope walkers read children here;
// atom index reads serve tables that name atoms by index (name rows).
export {
  atomAt,
  atomCount,
  childAt,
  childCount,
  forEachChild,
  forEachRuntimeChild,
  isRuntimeChild,
  isMetadataChild,
  isTypeEdgeChild,
  mapChildren,
  nodeAtPath,
  someChild,
  someRuntimeChild,
  type AtomNode,
  type WalkChild,
  type WalkableNode,
} from "./schema/walk";
// The type walker: names used below a type edge, for scope walkers.
export {
  declaredTypeParamNames,
  declaredTypeParamNamesForChild,
  forEachTypeName,
  forEachTypeNameIn,
  mapTypeNames,
  mapTypeNamesIn,
  type TypeBinderKind,
  type TypeNameRename,
  type TypeNameUse,
  type TypeNamespace,
  type TypeNodeRebuild,
  type TypeWalkNode,
} from "./schema/type-walk";
export type {
  AtomNodeOfFamily,
  ChildOf,
  KindNode,
  NodeLike,
  NodeOfFamily,
  PossibleKind,
  SplitNodeOf,
} from "./schema/node-family";

export { lazyRouteComponentV1, lazyRouteTargetSlotV1 } from "./lazy-route-component";
export type { LazyRouteComponentV1 } from "./lazy-route-component";
export {
  inertRouteDeclarations,
  lazyRouteRowV1,
  lazyRouteRowsOfModuleV1,
  serverClientElementDependencies,
  serverModuleProjectionOmissions,
  unloadedServerStatements,
} from "./server-module-projection";
export type {
  LazyRouteCallV1,
  LazyRouteRowV1,
  ServerClientElementDependency,
  ServerModuleProjectionOmission,
} from "./server-module-projection";

export {
  ACTION_DECL_KINDS,
  CALLABLE_ROOT_DECL_KINDS,
  CORE_ACTION_DECL_KIND,
  QUERY_DECL_KINDS,
  ROUTER_ACTION_DECL_KINDS,
  isActionDecl,
  isCallableRootDecl,
  isQueryDecl,
  nativeDataDeclarationParts,
} from "./native-data-declarations";
export type {
  ActionDecl,
  ActionDeclKind,
  CallableRootDecl,
  CallableRootDeclKind,
  CoreActionDecl,
  CoreActionDeclKind,
  ExactNativeDataDeclaration,
  ExactNativeRouterDeclaration,
  NativeDataCall,
  NativeDataDeclarationParts,
  QueryDecl,
  QueryDeclKind,
  RouterActionDecl,
  RouterActionDeclKind,
  RouterClientActionDecl,
  RouterClientQueryDecl,
  RouterServerActionDecl,
  RouterServerQueryDecl,
} from "./native-data-declarations";

export {
  IrError,
  isComponentValue,
  declCallableNode,
  declStatementBodyNode,
  isLegalInlineServerFunctionContext,
  validateNode,
  deepEqualNode,
  unwrapAsExpr,
  isIdentAtom,
  isBindingNameAtom,
  isStrictModuleReferenceName,
  isReservedDerivedIdentityName,
} from "./node";
export type { NormNode } from "./node";

export {
  GET_ARROW_ATOM,
  GET_FUNCTION_ATOM,
  SERVER_FUNCTIONS_PACKAGE,
  SERVER_MODULE_DIRECTIVE_ATOM,
  SERVER_MODULE_EXPORT_ATOM,
  SERVER_TIER_ATOM,
  functionTier,
  isGetServerFunction,
  moduleFunctionsByTier,
  isServerTierFunction,
  isServerModule,
  isServerModuleExport,
  serverModuleExportCallable,
} from "./tier";
export type { Tier } from "./tier";

export { ambientAuthorityPolicyForTop } from "./executor-policy";
export type { AmbientAuthorityPolicy } from "./executor-policy";

export {
  ARROW_COMPONENT_ATOM,
  ASYNC_ATOM,
  ASYNC_GENERATOR_ATOM,
  CONTINUOUS_CHAIN_ATOM,
  CHAIN_NON_NULL_ATOM,
  chainNonNullAssertionCount,
  COLLECTION_DECLARATION_CALLEE,
  FOR_AWAIT_ATOM,
  FUNCTION_FLAVOR_ATOMS,
  GENERATOR_ATOM,
  OPTIONAL_CHAIN_ATOM,
  OPTIONAL_CHAIN_MODE_ATOMS,
  TYPE_PARAM_CONST_ATOM,
  YIELD_DELEGATE_ATOM,
  declaredFunction,
  isGeneratorFunction,
  isHoistedDeclaration,
} from "./marker";

export {
  bindingPathV1,
  boundInScopeStack,
  boundNamesForChildren,
  collectScopeBindings,
  HOIST_EXCLUSIONS,
  lexicalBindingOccurrencesForChild,
  lexicalBindingsForChild,
  sharedLexicalBindingsForChild,
  moduleBindingsV1,
  moduleImportLocalsOf,
  opensScope,
  scopeChainAtV1,
  walkBindingsV1,
  walkLexicalScopes,
  withStableScopeNodes,
  type BindingKindV1,
  type BindingV1,
  type LexicalBindingKind,
  type LexicalBindingOccurrence,
  type ScopeChainV1,
  type ScopeOccurrenceCacheV1,
  type ScopeStack,
} from "./lexical-scope";

export {
  attachmentDeclarationFactsV1,
  type AttachmentBindingFactV1,
  type AttachmentDeclarationFactsV1,
  type AttachmentFactRowsV1,
  type AttachmentHostBindingsV1,
} from "./attachment-binding-facts";

export {
  referencesPackageExportV1,
  resolveBindingV1,
  resolveExportV1,
  resolveValueV1,
  resolutionCacheV1,
  MAX_VALUE_RESOLUTION_DEPTH,
  ValueResolutionDepthError,
  type PackageImportOriginV1,
  type ResolutionCacheV1,
  type ResolutionProjectV1,
  type ResolvedValueV1,
  type BindingResolutionOptionsV1,
  type ValueResolutionOptionsV1,
  type ValueResolutionV1,
} from "./value-resolution";

export {
  analyzeClosure,
  canonicalClosureOccurrenceKey,
  closureAnalysisEnvironmentAt,
} from "./closure-analysis";

export {
  closureAnalysisPartV1,
  resetClosureAnalysisMemoV1,
  seedClosureAnalysisPartsV1,
  type ClosureAnalysisPartV1,
} from "./closure-analysis-memo";

export { escapedNestedCallableOccurrences, isRetainedCallableNode } from "./callable-occurrences";

export {
  admittedCallableOccurrencesForModule,
  changedDeclarationMayGainRetainedRow,
  deriveRetainedCallableFacts,
} from "./retained-callable-facts";
export type {
  AdmittedCallableOccurrenceFact,
  AdmittedCallableOccurrences,
  CanonicalRetainedCallableProjectFile,
  DeriveRetainedCallableFactsInput,
  DerivedRetainedCallableFacts,
  RetainedCallableProjectFacts,
  RetainedCallableSemanticRoots,
} from "./retained-callable-facts";
export type {
  AnalyzeClosureInput,
  CanonicalClosureOccurrence,
  ClosureAnalysisDiagnostic,
  ClosureAnalysisResult,
  ClosureAnalysisProjectFacts,
  ClosureExecutorPlacement,
  ClosureLexicalEnvironment,
  RetainedSourceReferenceDisposition,
  RetainedSourceReferenceFact,
  ResolvedClosureDependency,
} from "./closure-analysis";

// Shadow-built project symbol resolution + per-lift planning.
export {
  assembleDeclIndex,
  buildBoundedDeclIndex,
  buildDeclIndex,
  canonicalDeclKey,
  classifyInitializer,
  declIndexModulePart,
  declarationLocalName,
  declarationNameV1,
  DEFAULT_EXPORT_NAME,
  defaultExportLocalNameV1,
  exportedDeclarationLocalNameV1,
  declarationLocalNames,
  declarationNameAtomV1,
  withDeclarationNameV1,
  exportedDeclKey,
  isExportableDeclaration,
  declImportResolves,
  isProjectSpecifier,
  moduleDeclRecords,
  moduleStatements,
  moduleTypeScopeNamesV1,
  nestedTypeShadowMessageV1,
  resolvedImportLocalPredicate,
  serverRoutePathOf,
  solidPrimitiveImportFacts,
} from "./decl-index";
export type {
  DeclImport,
  DeclIndex,
  DeclIndexModulePart,
  DeclKey,
  DeclModule,
  DeclNode,
  DeclRecord,
  InitializerClass,
  ModuleDeclRecords,
  SolidPrimitiveImportFacts,
  VariableBindingKind,
} from "./decl-index";

export {
  declarationReferences,
  jsxDirectiveNameV1,
  planDeclarationClosure,
  readsImportMetaEnv,
} from "./declaration-dependencies";
export type {
  DeclarationClosurePlan,
  DeclarationClosureRefusal,
  DeclarationDependencyContext,
  DeclarationDependencyDisposition,
  DeclarationReference,
  PlanDeclarationClosureOptions,
} from "./declaration-dependencies";

export { AUTHORED_DECLARATION_KINDS } from "./authored-declaration-kinds";
export type { AuthoredDeclarationKind } from "./authored-declaration-kinds";

export {
  captureDecisionForDecl,
  componentParamBindings,
  handlerBindTargetDecision,
  isBodyDeclTarget,
  isDeclTarget,
  jsxHandlerSite,
  mayReturnSolidPrimitiveV1,
  resolveBinding,
} from "./resolve-binding";

export {
  INLINE_SERVER_FUNCTION_NAME,
  INLINE_SERVER_FUNCTION_SLOT,
  PROGRAM_INLINE_SERVER_BINDING_PREFIX,
  SERVER_OPERATION_DECLARATION_KINDS,
  actionDeclarationParts,
  compiledServerCallableParts,
  collectInlineServerFunctionSites,
  inlineServerFunctionOccurrenceSubject,
  isAsyncInlineSourceServerFunction,
  programInlineServerBindingName,
  programInlineServerBindingNameOf,
  retainedServerCallableParts,
} from "./server-operation-declarations";
export { SERVER_QUERY_DECLARATION_KINDS, queryDeclarationParts } from "./server-query-declarations";
export type {
  QueryDeclarationParts,
  ServerQueryDeclarationKind,
} from "./server-query-declarations";
export type {
  ActionDeclarationParts,
  CompiledServerCallableParts,
  DirectCompiledServerCallableParts,
  EvaluatedServerModuleExportDeclarationParts,
  InlineServerCallableParts,
  InlineServerFunctionOccurrenceSubject,
  InlineServerFunctionSite,
  NamedRetainedServerCallableParts,
  NormalizedInlineServerFunctionSite,
  RetainedServerCallableParts,
  ServerOperationCallableParts,
  ServerOperationDeclarationKind,
} from "./server-operation-declarations";
export type {
  BindingLayer,
  BindingOrigin,
  BindingResolution,
  BindingTarget,
  BodyDeclTarget,
  CaptureDecision,
  CaptureKind,
  CaptureRefusalReason,
  CaptureSite,
  CaptureTarget,
  HandlerBindRefusal,
  HandlerBindTargetDecision,
  HandlerBindTargetOptions,
  LanguageTarget,
  PropTarget,
  ResolveBindingSite,
  TemplateBindingSite,
  TemplateTarget,
} from "./resolve-binding";

export { captureTargetCanonicalKey, planCaptures } from "./plan-captures";
export type {
  CapturePlan,
  CapturePlanRefusal,
  CaptureProjectionRecipe,
  CaptureRecipe,
  CaptureRewriteRecipe,
  PlanCapturesOptions,
  PlannedCapture,
} from "./plan-captures";

export { idPayload } from "./payload";
export {
  localLiteralCandidateV1,
  replaceLiteralV1,
  type LocalLiteralCandidateResultV1,
  type LocalLiteralSlotV1,
  type LocalLiteralValueV1,
} from "./local-literal-candidate";
// The one canonical merkle walk (hash primitive injected) — nf-core owns payload
// AND walk; nf binds its blake3, client-runtime binds its own for fingerprints.
export {
  assignContentIds,
  DEFAULT_EXPORT_HASH_ATOM,
  EXPORT_HASH_ATOM,
  isImmutableNfNode,
  isIssuedContentAddressedNode,
  type ContentAddressable,
  type HashBytes,
} from "./content-address";

export {
  encode,
  encodeToString,
  decode,
  NF_WIRE_VERSION,
  NfWireVersionError,
  wireNodeTable,
} from "./codec";
export type { WireModule, WireNode } from "./codec";

export {
  RELAXED_PROFILE_ID,
  RELAXED_CLIENT_INVOCATION_RESOURCES,
  ssrInterpretedModuleRepairParamsV1,
} from "./nf";
export {
  NF_RECORD_ABI,
  NF_RECORD_BINDINGS_DOMAIN,
  NF_UNIT_ABI,
  NfRecordPartMissingError,
  NfUnitError,
  decodeNfRecordV1,
  decodeNfUnitV1,
  encodeNfRecordV1,
  encodeNfRecordWithPartsV1,
  encodeOwnedNfRecordV1,
  encodeNfUnitV1,
  nfHostBindingModulePathV1,
  nfRecordRootRefsV1,
  nfUnitDiagnostic,
  sameHostBindingV1,
  deeplyFrozen,
  type EncodedNfRecordV1,
  type NfRecordBindingPartRefV1,
  type NfRecordPartReaderV1,
  type NfRecordPartV1,
  type NfRecordRootRefsV1,
  type DecodedNfUnitV1,
  type NfUnitBindingRefV1,
  type NfCrossHostRowV1,
  type NfDecodeOptionsV1,
  type NfExternalTargetRowV1,
  type NfInterfaceSummaryV1,
  type NfOperationStubRowV1,
  type NfRecordEntryV1,
  type NfRecordUnitRefV1,
  type NfRecordV1,
  type NfQueryStubRowV1,
  type NfActionStubRowV1,
  type NfQueryReadRowV1,
  type NfRecordProfileV1,
  type NfRouteEnvelopeV1,
  type NfServerEntryRowV1,
  type NfServerQueryRowV1,
  type NfServerRouteRowV1,
  type NfServerRowsV1,
  type NfSummaryEffectV1,
  type NfSummaryExportV1,
  type NfUnitBindingV1,
  type NfUnitDiagnostic,
  type NfUnitEnvironmentRowV1,
  type NfUnitDynamicImportRowV1,
  type NfUnitExportRowV1,
  type NfUnitImportRowV1,
  type NfUnitOwnedRowV1,
  type NfUnitReason,
  type NfUnitV1,
  nfUnitBytesV1,
} from "./nf-unit";
export { nfQueryReadSiteV1, type NfQueryReadSiteV1 } from "./query-read-site";
export {
  NF_SUCCESSOR_ABI,
  decodeNfSuccessorV1,
  encodeNfSuccessorV1,
  nfRecordDeltaV1,
  type DecodedNfSuccessorV1,
  type NfCorrespondenceV1,
  type NfExchangeBindingV1,
  type NfOpaqueRefV1,
  type NfRecordDeltaV1,
  type NfSuccessorPartsV1,
  type NfCarriedUnitV1,
  type NfSuccessorV1,
} from "./nf-successor";
export {
  applyNfUnitDeltaV1,
  nfUnitDeltaV1,
  type NfDeltaNodeV1,
  type NfFieldDeltaV1,
  type NfSiteCopyV1,
  type NfUnitDeltaV1,
} from "./nf-delta";
export {
  HTTP_METHOD_EXPORT_NAMES,
  admittedHostExecutorsV1,
  effectsAnalysisEnabledV1,
  isComponentDeclarationNameV1,
  parseAdmissionConfigurationV1,
  parseHostExecutorsV1,
  parseRoutingConfigurationV1,
  resolveModuleExecutionSelection,
  uniformHostExecutorsV1,
  type AdmissionCandidateDiscoveryMode,
  type AdmissionConfigurationV1,
  type HostExecutorsV1,
  type InterpreterExecutionDefaults,
  type InterpreterProfile,
  type ModuleExecutionDirectives,
  type ModuleExecutionSelection,
  type ModuleExecutionSelectionRefusalReason,
  type ModuleExecutionSelectionResolution,
  type ModuleExecutor,
  type HttpMethodExportNameV1,
  type ResolveModuleExecutionSelectionInput,
  type RoutingConfigurationV1,
  type RoutingPagesMode,
} from "./execution-selection";
export type {
  BindingRef,
  CrossHostLinkRequirement,
  NfCrossHostCallV1,
  EnvironmentBindingRequirement,
  ExternalPartitionDependency,
  ExternalPartitionTarget,
  LinkedBinding,
  NfAdmissionInvariantReason,
  NfCallAbi,
  NfDiagnostic,
  NfEntry,
  NfExecutionProfile,
  NfExternalAbi,
  NfExternalTargetDescriptor,
  NfLiveValueAbi,
  NfModule,
  NfRecordView,
  NfLinkingAbi,
  NfProjectEnvelope,
  NfQualificationReason,
  RelaxedNfExecutionProfile,
  MeteredResourcePosture,
  ModuleInitializationStep,
  PartitionManifest,
  ResourcePosture,
} from "./nf";

export { FUEL_COST, FUEL_SURCHARGE, FUEL_BUDGET, ALLOC_COST, ALLOC_BUDGET } from "./fuel";

export { wrapFnAsModule } from "./wrap";

export type { DurableObservationProof } from "./durable-observation-proof";

// Platform control-flow contracts.
export {
  PLATFORM_CONTROLS,
  PLATFORM_SLOT_ADMISSION,
  platformAttrSlotOf,
  platformSlotOf,
} from "./platform-controls";
export type {
  PlatformControlContract,
  PlatformSlot,
  PlatformSlotAdmission,
} from "./platform-controls";

export type {
  RefMarker,
  PropPathMarker,
  PropValue,
  ComponentPropValue,
  FieldType,
  FieldSpec,
  CollectionRelation,
  CollectionAccess,
  AccessRule,
  AccessFieldRule,
  AccessRoleRule,
  EntityStatement,
} from "./ladder";
export {
  CollectionAccessError,
  CollectionRosterError,
  collectionAccessRefusalV1,
  collectionAccessUnlistedRolesV1,
  collectionAccessRolesV1,
  PLATFORM_ROLE_NAMES_V1,
  collectionFieldMembersV1,
  collectionFieldRefusalV1,
  collectionStatementFromDescriptorsV1,
  collectionTitleRefusalV1,
  ENUM_COLOR_HUES,
  enumSetCanonicalV1,
  enumValueColorsV1,
  NUMBER_DECIMALS_MAX_V1,
  relationshipOptionsReadsV1,
  relationshipNameForStoredKeyV1,
  relationshipStoredKeyV1,
  validateCollectionRoster,
  type EnumColorHue,
  type RelationshipOptionsRelationV1,
} from "./collection-roster";
export { enumSetRetypeFieldNameV1, enumSetRetypeStepsV1 } from "./enum-set-retype";
export type {
  CollectionAccessRefusalReasonV1,
  CollectionAccessRefusalV1,
  CollectionAccessRoleV1,
  CollectionFieldRefusalReasonV1,
  CollectionFieldRefusalV1,
  CollectionResolutionReason,
  CollectionStatementDecodeV1,
  CollectionStatementRefusalV1,
  CollectionTitleRefusalReasonV1,
} from "./collection-roster";
export {
  INTERPRETER_ORIGIN_NF_READER,
  PROGRAM_CLIENT_IMAGE_PARTITION_ID,
  compareProgramExportRosterRows,
  programClientDefaultEntryIdOf,
} from "./program-shared";
export type { ProgramAcceptedSelector, ProgramExportRosterRow } from "./program-shared";
export type {
  SharedModuleProfile,
  SharedHostBinding,
  SharedCallGrant,
  SharedNfExecutionProfile,
} from "./shared-execution";
export {
  encodeSharedNfExecutionProfile,
  encodeSharedNfExecutionProfileV1,
  decodeSharedNfExecutionProfile,
  type SharedNfExecutionProfileEncodingV1,
} from "./shared-execution-codec";

export {
  admittedQuerySourceDeclaration,
  programNativeQuerySourcesOf,
  ownProgramNativeQuerySources,
} from "./program-native-query-source";
export type { ProgramNativeQuerySource } from "./program-native-query-source";

export { typeFactIsOpaque } from "./template-type-facts";
export type { ExpressionSlotFact, ScopeBindingFact, TypeFact } from "./template-type-facts";

export { holeCallName, holeImportFacts } from "./template-holes";
export type { HoleCallName, HoleImportFacts } from "./template-holes";

export {
  GRAMMAR_CASE_FACTS,
  TEMPLATE_GRAMMAR_BINARY_OPS,
  TEMPLATE_GRAMMAR_CASE_MAX_DEPTH,
  TEMPLATE_GRAMMAR_HELPERS,
  TEMPLATE_GRAMMAR_LOGICAL_OPS,
  TEMPLATE_GRAMMAR_UNARY_OPS,
  checkTemplateExpression,
  classifyTemplateExpression,
  enumerateGrammarCases,
  finalizeTemplateGrammarNf,
  parseTemplateDateLiteral,
  printTemplateGrammarNf,
  printTypeFact,
  templateDateConstructions,
  templateGrammarNf,
  templateLocaleHelperCall,
} from "./template-grammar";
export type {
  GrammarCase,
  GrammarCaseFacts,
  TemplateDateLiteral,
  TemplateExpressionCheck,
  TemplateExpressionClassification,
  TemplateGrammarHelper,
  TemplateGrammarProto,
  TemplateGrammarHelperSpec,
  TemplateGrammarOptions,
} from "./template-grammar";

export type { HoleSpec, TemplateFieldFilter, TemplateSlotKind } from "./template-holes";
// Canonical project path grammar and binding-aware free-reference walk: dependency-free
// helpers shared by the normalizer and the linker, owned here so nf needs no NF.
export {
  classifyProjectSpecifier,
  dirOf,
  isCanonicalProjectCssPath,
  isCanonicalProjectDirectoryPath,
  isCanonicalProjectModulePath,
  joinRelative,
  isProjectModuleExtension,
  projectPathSet,
  relativeSpecifier,
  resolveCssSpecifier,
  resolveProjectSpecifier,
  resolveSpecifier,
  stripProjectExtension,
  type ProjectPathLookup,
  type ProjectSpecifierClass,
  type ProjectSpecifierResolution,
} from "./project-path";
export {
  blockOwnBindings,
  collectDeclFreeReferences,
  collectFreeReferenceSites,
  collectFreeReferences,
  isIntrinsicJsxTagV1,
  switchOwnBindings,
  type CollectFreeReferenceSitesOptions,
  type CollectFreeReferencesOptions,
  type FreeReferenceSite,
  type FreeRefNode,
} from "./free-refs";

export {
  canonicalInstanceJsonV1,
  isInstanceRecordV1,
  instanceRecordAtomsV1,
  instanceRecordFromNodeV1,
  instanceMetadataV1,
  withInstanceMetadataV1,
  isInstanceIdV1,
  isInstanceMemberKeyV1,
  isInstanceUseV1,
  isCatalogItemReferenceV1,
  catalogItemTemplateV1,
  isTemplatePrivateNamesV1,
  isTemplatePrintsV1,
  TEMPLATE_PROPS_PARAMETER_V1,
  type InstanceRecordV1,
  type TemplatePrintKindV1,
  type TemplatePrintPlaceV1,
  type TemplatePrintsV1,
  type TemplatePrivateNamesV1,
} from "./instance-record";
export {
  ASSEMBLY_PART_STATES_V1,
  assemblyRecordAtomsV1,
  assemblyRecordFaultV1,
  assemblyRecordFromNodeV1,
  assemblyRecordNodeV1,
  assemblyRecordOfModuleV1,
  assemblyRecordSealV1,
  isAssemblyIdV1,
  isAssemblyRecordV1,
  moduleCodeStatementsV1,
  withAssemblyRecordV1,
  type AssemblyPartStateV1,
  type AssemblyPartV1,
  type AssemblyRecordFaultV1,
  type AssemblyRecordV1,
} from "./assembly-record";
export {
  ASSEMBLY_MARKER_BODY_V1,
  assemblyMarkerBodyV1,
  CATALOG_RECORD_DOMAIN_V2,
  catalogRecordDigestOfTextV1,
  catalogRecordDigestsInTextV1,
  catalogRecordDigestsInTextsV1,
  catalogRecordDigestV1,
  catalogRecordMarkersNamingV1,
  catalogRecordOfTextV1,
  catalogRecordRowV1,
  catalogRecordTextV1,
  INSTANCE_MARKER_BODY_V1,
  instanceMarkerBodyV1,
  isCatalogRecordDigestV1,
  NO_CATALOG_RECORDS_V1,
  type CatalogRecordResolverV1,
  type CatalogRecordRowV1,
  type CatalogRecordV1,
} from "./catalog-record";
export {
  CATALOG_RECORDS_FILE_NAME_V1,
  CATALOG_RECORDS_FILE_SCHEMA_V1,
  joinCatalogRecordsFileV1,
  splitCatalogRecordsFileV1,
  type CatalogRecordsFileFaultV1,
  type CatalogRecordsFileSplitV1,
} from "./catalog-records-file";
export {
  constantImportSpecifierV1,
  moduleStringConstantV1,
  staticStringValue,
} from "./static-string";
