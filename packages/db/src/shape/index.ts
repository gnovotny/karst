/** The shape package. Three consumers import it directly. */
export {
  readShapePlanCandidateDisposition,
  shapePlanErrorMetadata,
  ShapePlanCandidateDisposition,
} from "./refusal";
export type { DispositionedShapePlanCode } from "./refusal";

export {
  columnIndexDdl,
  entityProjectionView,
  isCanonicalShapeProjection,
  projectShape,
  reconcileEntityView,
  renderKarstMetadataDdl,
  POSTGRES_IDENTIFIER_BYTES,
  PUBLIC_SCHEMA,
  SYNTHETIC_COLUMNS,
  KARST_SCHEMA,
  KARST_SCHEMA_NAME,
  KARST_TABLES,
} from "./projection";

export { compatibleTransitionDetails, identityCompatibleTransition } from "./compatible-transition";
export type {
  CompatibleTransitionDetails,
  CompatibleTransitionPacket,
} from "./compatible-transition";
export { assertDeclaredShapeTransition, deriveShapeTransition } from "./transition";
export { previewShapeLocks, previewViews } from "./preview-views";
export type { PreviewView, PreviewViewDialect } from "./preview-views";
export { ENUM_SET_SQL } from "./enum-set-sql";
export type { EnumSetSql } from "./enum-set-sql";
export {
  bindAssessedShapeRowRules,
  bindShapeRowRules,
  listShapeMisfits,
  ownShapeRowRules,
  parseShapeMisfitId,
  shapeMisfitId,
  shapeRowRuleDrops,
  shapeRowRuleRefusal,
  shapeRowRulesKey,
  shapeRowRuleSteps,
} from "./misfits";
export type {
  AssessedShapeMisfit,
  AssessedShapeMisfitOption,
  BoundShapeRowRule,
  ShapeDeleteBlock,
  ShapeMisfit,
  ShapeMisfitKind,
  ShapeMisfitOption,
  ShapeRowRule,
  ShapeRowRuleRefusalReason,
  ShapeRowRuleStep,
  ShapeSetValueInput,
} from "./misfits";
export type { RetainedEntity, RetainedField, ShapeRowCheck, ShapeTransition } from "./transition";
export type {
  ConstraintKind,
  ConstraintRosterRow,
  DrizzleKitInputView,
  EntityProjectionView,
  EntityReconciliation,
  GeneratedTableView,
  IdentifierKind,
  IdentifierRegistryRow,
  PhysicalColumnKind,
  PhysicalColumnView,
  PhysicalEntityRosterRow,
  ReferenceRosterRow,
  ShapeProjection,
} from "./projection";
export type {
  CollectionDescriptorFact,
  CollectionFieldFact,
  CollectionProjectionFacts,
  CollectionRelationFact,
  CollectionView,
  NativeCollectionExport,
  RelationPathRow,
} from "./collection-facts";

export { preparedDefault, validate, writeValueRepair } from "./validate";
export { drizzleOrmModuleUrl, type SharedDrizzleOrmEntry } from "./drizzle-module";
export type { WriteOp, ShapeDiagnostic, ShapeDiagnosticCode, ValidationResult } from "./validate";
export { mintRowId } from "./mint";
export { prepareInsertRow } from "./prepare-insert";
export {
  collectionSchemaBindingExportName,
  emitCollectionSchemaModule,
  emitSqliteCollectionSchemaModule,
} from "./collection-schema-source";
export type { CollectionSchemaSourceOptions, RequiredColumns } from "./collection-schema-source";
export type { InsertPreparationContext, InsertPreparationResult } from "./prepare-insert";

export { classifyShapeChange, valueMappingChanges } from "./classify";
export type {
  CompatibleChange,
  DestructiveChange,
  ShapeChange,
  ShapeClassification,
} from "./classify";
export {
  composeRestoreShapeRenames,
  listShapeRenameQuestions,
  ownShapeRenames,
  resolveShapeRenames,
  shapeRenameAnswerRefusal,
  shapeRenameDroppedWarning,
  shapeRenameOfChoice,
  shapeRenameQuestionId,
  shapeRenameRefusal,
  shapeRenamesKey,
} from "./renames";
export type {
  DroppedShapeRename,
  ShapeRename,
  ShapeRenameAnswerRefusalReason,
  ShapeRenameAnswerWay,
  ShapeRenameOption,
  ShapeRenameQuestion,
  ShapeRenameRefusalReason,
  ShapeRenameResolution,
} from "./renames";

export {
  blobGuardFunctionName,
  declaredBlobFields,
  emitBlobGuardDdl,
  BLOB_GUARD_INVENTORY_MISMATCH_CONSTRAINT,
  BLOB_GUARD_TRIGGER_NAMES,
  BLOB_PG_TYPE,
} from "./blob-policy";
export type { BlobRefValues } from "./blob-policy";

export {
  requireAcceptedSelector,
  requireExpectedPriorActivation,
  requireRenames,
  requireRowRules,
} from "./activation";
export type {
  SubstrateTxn,
  ShapeRef,
  AcceptedProjectActivationSelectorV1,
  AcceptedVersionActivationSelectorV1,
  ActivationInput,
  ActivationBuildInputs,
} from "./activation";
