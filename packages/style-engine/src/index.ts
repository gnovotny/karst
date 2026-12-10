export type { CandidateOutcome } from "./candidate-outcomes";
export { INTERNAL_CSS_ENTRY_PATH, normalizeInternalCssEntry } from "./css-entry";
// Pinned-Tailwind metadata a production StyleEngineAuthority is assembled from,
// plus the check that proves an assembled one names the pin the engine is built
// against. Sole export subpath; `TAILWIND_PACKAGE` stays internal.
export {
  assertPinnedTailwindMetadata,
  pinnedTailwindMetadata,
  STYLE_ENGINE_SCHEMA_VERSION,
} from "./authority";
// The one production authority value. Three processes must name the same
// authority id (launcher, `cli migrate`, harness); this is the only package
// all three can reach that already imports both inputs.
export {
  productionStyleEngineAuthority,
  type ProductionStyleEngineAuthority,
} from "./production-authority";
export {
  isPinnedTailwindStructuralMarker,
  TAILWIND_STRUCTURAL_MARKER_BASES,
} from "./candidate-compiler";
export type {
  FrozenStyleCompileSource,
  StyleAcceptedWarning,
  StyleDiagnostic,
  StyleEngineAuthority,
  StyleRefusalDiagnostic,
  StyleResult,
} from "./model";
export { collectCssResourceRefs, splitUrlFragment, type CssResourceRef } from "./css-urls";
export { resolveRelativeAssetPath, assetMimeFromBytes, ASSET_MIME_ROSTER } from "./assets";
export {
  inspectStyleGraphEnvelope,
  projectCandidateSetIdOf,
  styleArtifactIdOf,
  styleCompileInputIdOf,
  styleEvidenceIdOf,
  StyleCompileIdentityError,
  STYLE_GRAPH_LIMITS,
  type SelectedNativeBindingIdentity,
  type StyleArtifactAssetInput,
  type StyleArtifactId,
  type StyleArtifactIdentityInput,
  type StyleCompileAssetInput,
  type StyleCompileIdentityInput,
  type StyleCompileInputId,
  type StyleCompileNativeIdentity,
  type StyleEvidenceId,
  type StyleEvidenceIdentityInput,
  type StyleGraphLimitNumber,
  type StyleGraphLimits,
  type StyleGraphEnvelopeResult,
  type StyleGraphLimitDiagnostic,
} from "./identity";
export {
  authoredSpanForNodePath,
  parseCssGraph,
  printCssGraph,
  cssGraphIdOf,
  CSS_GRAPH_VERSION,
  CSS_SPAN_MAP_VERSION,
  CssGraphError,
  type CssAtRuleNode,
  type CssByteSpan,
  type CssDeclarationNode,
  type CssGraph,
  type CssGraphErrorComponent,
  type CssGraphErrorPhase,
  type CssGraphErrorReason,
  type CssGraphId,
  type CssImportModifier,
  type CssImportNode,
  type CssNode,
  type CssRuleNode,
  type CssSpanEntry,
  type CssSpanMap,
} from "./css-graph";
export {
  normalizeStylesheetSyntax,
  printStylesheetNF,
  validateRestrictedStylesheetNF,
} from "./stylesheet-nf";
export { stylesheetIdOf } from "./import-resolver";
export { discoverProjectSourceCandidates, type ClassScannerProvider } from "./project-candidates";
export { optimizeCss, type CssTransformProvider } from "./optimizer";
export { inspectFinalCss } from "./css-inspect";
export {
  acceptedStyleCheckpointV1,
  acceptedStyleStateV1,
  decodeAcceptedStyleCheckpointV1,
  decodeAcceptedStyleStateV1,
  decodeFinalStyleArtifactV1,
  decodeFinalStyleCompileInputV2,
  decodeFinalStyleCssV1,
  decodeFinalStyleEmittedAssetManifestV1,
  decodeFinalStyleEvidenceV2,
  decodeFinalStyleSafetyCertificateV1,
  decodeStyleAccumulatorEpochV1,
  decodeStyleCandidateAccumulatorV1,
  decodeStyledProjectProjectionV3,
  encodeAcceptedStyleCheckpointV1,
  encodeAcceptedStyleStateV1,
  encodeFinalStyleArtifactV1,
  encodeFinalStyleCompileInputV2,
  encodeFinalStyleCssV1,
  encodeFinalStyleEmittedAssetManifestV1,
  encodeFinalStyleEvidenceV2,
  encodeFinalStyleSafetyCertificateV1,
  encodeStyleAccumulatorEpochV1,
  encodeStyleCandidateAccumulatorV1,
  encodeStyledProjectProjectionV3,
  finalStyleArtifactV1,
  finalStyleCompileInputV2,
  finalStyleCssV1,
  finalStyleEmittedAssetManifestV1,
  finalStyleEvidenceV2,
  finalStyleSafetyCertificateV1,
  styleAccumulatorEpochV1,
  styleCandidateAccumulatorV1,
  styledProjectProjectionV3,
  validateAcceptedStyleCheckpointV1,
  type AcceptedStyleCheckpointId,
  type AcceptedStyleCheckpointV1,
  type AcceptedStyleStateId,
  type AcceptedStyleStateV1,
  type CandidateDiscoveryMode,
  type FinalStyleArtifactV1,
  type FinalStyleCompileInputId,
  type FinalStyleCompileInputV2,
  type FinalStyleCssV1,
  type FinalStyleEmittedAssetManifestV1,
  type FinalStyleEmittedAssetV1,
  type FinalStyleEvidenceId,
  type FinalStyleEvidenceV2,
  type FinalStyleSafetyCertificateV1,
  type StyleAssetMime,
  type StyleAccumulatorEpochId,
  type StyleAccumulatorEpochV1,
  type StyleCandidateAccumulatorId,
  type StyleCandidateAccumulatorV1,
  type StyledProjectIdV3,
  type StyledProjectProjectionV3,
  type StyleProjectAssetProjectionV1,
} from "./final-style-codecs";
export type {
  CandidateSite,
  NormStylesheetFile,
  ProjectStylesheetSource,
  ResolvedStyleImport,
  StylesheetId,
  StylesheetNF,
  StylesheetNodeNF,
  StylesheetProvenance,
} from "@karst/nf-transform";
export { createProgramStyleCompiler } from "./program-style-compiler.js";
export { PROGRAM_DEFAULT_STYLESHEET_PATH } from "./catalog-theme.js";
export type {
  ProgramStyleCompiler,
  ProgramStyleCompilerInput,
  ProgramStyleCompileResult,
} from "./program-style-compiler.js";
export { compareStyleRuleKeys } from "./style-rule-key.js";
export type {
  StyleRuleKey,
  StyleRuleEntry,
  StyleSupportEntry,
  StyleRuleIndex,
} from "./style-rule-key.js";
export { styleEpochForCorpus } from "./cold-style-provider.js";
