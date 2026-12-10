/** @karst/nf-effects — capability-flow inference, tiers, cross-check. */

export const PACKAGE_NAME = "@karst/nf-effects";

export {
  FOREIGN_SUBJECT_PREFIX,
  foreignSubject,
  GRANT_SUBJECT_PREFIX,
  grantSubject,
  isEnvelopeAuthoritySubject,
  renderEffect,
  strongestTier,
  tierRank,
  weakestTier,
} from "./model";
export type {
  CapabilityImport,
  EffectEdge,
  EffectKind,
  ForeignImport,
  GrantDecl,
  ExternalEffectSummary,
  LinkedModuleImport,
  LinkedDefinitionEffects,
  LinkedEffectOwner,
  LinkedEntryEffects,
  LinkedLexicalCallFact,
  LinkedModuleEffectFacts,
  LinkedModuleInitializationEffects,
  RecordEffects,
  RecordEffectsResult,
  LinkedImportedEffectV1,
  LinkedUnitEffectsInput,
  LinkedUnitEffectsResult,
  LinkedUnitEffectsV1,
  ModuleEffects,
  ProjectFunctionImport,
  ProjectRecordEffectsInput,
  SignalContinuityDefinitionFacts,
  Signature,
  Tier,
} from "./model";
export type { DrizzleOperatorImport, TableImport } from "@karst/db";

export {
  analyzeModule,
  DB_READ_OPS,
  EffectsRejectError,
  isAnalysisBudgetRefusal,
  MAX_INTERPRET_STEPS,
  analyzeLinkedModuleFacts,
  analyzeSignalContinuityFacts,
} from "./analyze";
export type { AnalyzeOptions, EffectsRejectMeta } from "./analyze";
export type { AdmittedCallableOccurrenceFact, AdmittedCallableOccurrences } from "@karst/nf-core";

export {
  composeRecordEffects,
  recordEffectsClaimOwnerV1,
  linkedUnitEffectsKeyV1,
  projectRecordEffectsByUnit,
  projectLinkedUnitEffects,
  sameLinkedUnitEffectsV1,
  type RecordEffectsClaimOwnerV1,
} from "./record-effects.js";

export { analyzeCallableModule, unionSignatures } from "./callable";
export type { AnalyzeCallableOptions, CallableBindingEffect } from "./callable";

export {
  analyzeProjectCallables,
  closureStateReadModulesV1,
  ProjectCallableAnalysisError,
  projectImportKinds,
  type ImportKindModule,
  type ProjectImportKinds,
} from "./project-callable";
export {
  closureReachableIds,
  OPEN_AUTHORITY_CAPABILITY_IMPORTS,
  OPEN_AUTHORITY_EDGES,
  OPEN_AUTHORITY_EFFECTS,
  openAuthoritySignature,
  openProjectCallables,
  type OpenProjectCallableFile,
} from "./open-authority";
export {
  letHoldsOnlyPrimitives,
  storedParameters,
  linkedValueCalls,
  moduleStoreSummary,
  type ModuleStoreSummaryV1,
} from "./module-cell";
export {
  analyzeReferenceReach,
  deriveModuleReferenceMentions,
  moduleReferenceMentions,
} from "./reference-reach";
export type {
  ModuleReferenceMentions,
  ReachedImportLocal,
  ReachedTopLevelStatement,
  ReferenceMentionStatement,
  ReferenceReachClosure,
  ReferenceReachFile,
  ReferenceStatementRole,
} from "./reference-reach";
export type {
  CombinedProjectStoresV1,
  ProjectCallableAnalysis,
  ProjectCallableClosure,
  ProjectCallableFile,
  ProjectCallableImportAuthority,
  ProjectCallableRoot,
  ReachedProjectCallable,
} from "./project-callable";
