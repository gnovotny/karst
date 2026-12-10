/** @karst/authoring-surface — the agent surface. */
export const PACKAGE_NAME = "@karst/authoring-surface";

// Agent-surface diagnostics. See `diagnostics.ts` and `docs/specs/diagnostics.md`.
export {
  TOOL_INVOCATION_METADATA_KEY_V1,
  TOOL_INVOCATION_ID_PATTERN_V1,
  ToolInvocationContextError,
  extractMcpToolInvocationContextV1,
  isToolInvocationIdV1,
  ownProgramDirectToolInvocationContextV1,
  ownToolInvocationMetadataV1,
  toolInvocationMetadataV1,
} from "./tool-invocation-context-v1";
export type {
  ToolInvocationContextFailureReasonV1,
  ToolInvocationContextV1,
  ToolInvocationIdV1,
  ToolInvocationMetadataV1,
  ToolInvocationTransportV1,
} from "./tool-invocation-context-v1";

export { diag, unknownTopicDiagnostic } from "./diagnostics";
export type { WireDiagnostic } from "./diagnostics";

// Read/explain/guidance surface (#23b/c, #21b) — explain(code), section-scoped guidance.
export { explain } from "./explain";
export type { RegistryEntry } from "./explain";
// Capability-gated serving boundary — one projection from one
// `FeatureFlags`. `projectionFor(undefined)` is closed. Default fails closed:
// no `servingProjection` → `projectionFor(session.hostCapabilities)`.
// `GUIDANCE_VERSION` is the corpus digest and is posture-blind.
export {
  SERVING_PROJECTION_FAILURES,
  ServingProjectionError,
  explainForPosture,
  projectionFor,
  serveGuidance,
  withCatalogServing,
} from "./serving";
export type {
  ServedCatalogIdentity,
  ServedExplain,
  ServedGuidanceSlice,
  ServingProjection,
  ServingProjectionFailure,
} from "./serving";
// The feature-flag vocabulary itself, re-exported from its owning module so a
// host composing a projection does not need a second dependency edge to name the
// value it passes. `@karst/app-host/feature-flags` stays the authority — this is a
// re-export, never a redeclaration, so there is exactly one `FeatureFlags`
// type in the workspace and a host's literal cannot structurally drift from the
// one `projectionFor` and `SessionOptions.hostCapabilities` accept.
export type {
  AuthSignupMode,
  FeatureFlags,
  PartialFeatureFlags,
} from "@karst/app-host/feature-flags";
// Generated-guidance fence contract — one lexical delimiter form and one
// discovery implementation shared by this package's conformance family and harness.
export {
  assertStrictGuidanceSurfaces,
  classifyTsxFenceInfo,
  extractStrictGuidanceFences,
  strictGuidanceFenceViolations,
} from "./guidance-fences";
export type {
  DeclaredTsxFenceTag,
  GuidanceFenceViolation,
  GuidanceTextSurface,
  StrictGuidanceFence,
  TsxFenceTagClassification,
} from "./guidance-fences";
// The served bundle's own account of its version — what `get_guidance(topic)` stamps
// on every response, and therefore the version the measured agent actually
// read. Exported so the V0.1 run set fingerprint pins the SERVED artifact rather
// than recomputing a digest from the sources beside it.
export { GUIDANCE_VERSION } from "./guidance.gen";

// MCP SDK server over one already-composed final ToolSurface.
export { createMcpServerForSurface, UnknownToolError } from "./mcp-server-for-surface";
export type { McpToolResultDecorator, McpSurfaceServerOptions } from "./mcp-server-for-surface";

// Final protocol-neutral surface. Protocol definitions own their exact rosters
// and request grammars; this module owns composition checks and diagnostics.
export {
  FINAL_AUTHORING_SURFACE_FAILURES,
  FinalAuthoringSurfaceError,
  codedDiagnosticFrom,
  createProtocolToolSurfaceV1,
  serveRegisteredDiagnosticV1,
  unemittableRequestRootViolationsV1,
} from "./final-authoring-surface";
export type {
  AdvertisedToolSpecV1,
  FinalAuthoringSurfaceFailure,
  ProjectAuthoringResponseV1,
  RequestArmsByToolV1,
  ToolSurface,
  UnemittableRequestRootV1,
} from "./final-authoring-surface";

// Static protocol / instruction-set registries.
// Constructors accept entries; this
// package registers no production protocol or instruction set here.
export {
  AGENT_PROTOCOL_REGISTRY_FAILURES,
  AgentProtocolRegistryError,
  createInstructionSetRegistry,
  createProtocolRegistry,
} from "./agent-protocol-registry";
export type {
  AgentProtocolDefinition,
  AgentProtocolRegistry,
  AgentProtocolRegistryFailure,
  InstructionOptionGroupV1,
  InstructionOptionV1,
  InstructionSetDefinition,
  InstructionSetRegistry,
  InstructionSetRegistryInput,
  ResolvedProtocolPopulation,
} from "./agent-protocol-registry";
export {
  mutationMovedAcceptedHead,
  protocolHostMutationCompletionOf,
  rememberProtocolHostMutationCompletion,
} from "./final-protocol-host";
export type { ProtocolHost, ProtocolHostMutationCompletion } from "./final-protocol-host";
export {
  CORE_AUTHORING_SURFACE_ID,
  createCoreAuthoringSurfaceDefinition,
  decodeExplainDiagnosticMcpResultV1,
} from "./agent-protocol-core";
export type {
  CoreAuthoringSurfaceDefinition,
  ExplainDiagnosticMcpResultV1,
  ExplainDiagnosticResponseV1,
} from "./agent-protocol-core";
export {
  PATCH_DIAGNOSTIC_CODES_V1,
  PATCH_DIAGNOSTIC_CONTRACTS_V1,
  PATCH_ENVELOPE_TOKENS_V1,
  PATCH_IMPACT_AXES_V1,
  PATCH_INVOCATION_ID_PATTERN_V1,
  PATCH_LIMITS_V1,
  PATCH_MCP_RESULT_ENCODING_V1,
  PATCH_PROTOCOL_ID,
  PATCH_REQUEST_SCHEMAS_V1,
  PATCH_RESULT_DISCRIMINANTS_V1,
  PATCH_SOURCE_CONTENT_HASH_PATTERN_V1,
  PATCH_TOOL_NAMES_V1,
  PATCH_TOOL_SPEC_V1,
} from "./agent-protocol-patch";
export type {
  ApplyPatchRequestV1,
  ApplyPatchResultV1,
  JsonValueV1,
  ListSourceRequestV1,
  ListSourceResultV1,
  PatchApplicationV1,
  PatchChangedPathsV1,
  PatchConfirmationReasonV1,
  PatchDiagnosticCodeV1,
  PatchDiagnosticDefinitionMapV1,
  PatchDiagnosticFieldsV1,
  PatchDiagnosticSetV1,
  PatchDiagnosticV1,
  PatchOwnedDiagnosticV1,
  ProjectServicePatchDiagnosticV1,
  NonEmptyPatchDiagnosticSetV1,
  PatchHeadRefV1,
  PatchImpactAxisV1,
  PatchMalformedReasonV1,
  PatchRepairV1,
  PatchRequestMapV1,
  PatchResourceAxisV1,
  PatchResultMapV1,
  PatchServedPromotionV1,
  PatchSourceContentHashV1,
  PatchSourceSynchronizationV1,
  PatchToolNameV1,
  PatchUnsupportedSourceReasonV1,
  ReadSourceRequestV1,
  ReadSourceResultV1,
  SearchSourceRequestV1,
  SearchSourceResultV1,
  SourceObservationRefusedV1,
} from "./agent-protocol-patch";
export { patchProtocolDefinition } from "./agent-protocol-patch-definition";
export {
  projectPatchDiagnosticV1,
  projectPatchDiagnosticSetV1,
  projectPatchDiagnosticsV1,
} from "./patch-diagnostic-contract";
export {
  PATCH_SOURCE_OBSERVATION_TOOL_NAMES_V1,
  createPatchSourceObservationToolsV1,
  listSourceFromAcceptedSnapshotV1,
  readSourceFromAcceptedSnapshotV1,
  searchSourceFromAcceptedSnapshotV1,
} from "./patch-source-observation";
export type {
  PatchSourceObservationMcpResultV1,
  PatchSourceObservationToolNameV1,
  PatchSourceObservationToolsV1,
} from "./patch-source-observation";
export type {
  ProspectiveSourceDeltaOperationV1,
  ProspectiveSourceDeltaV1,
} from "./patch-envelope-v1";
export {
  AGENT_PROMPT_COMPILER_FAILURES,
  AGENT_TOOL_MANIFEST_DIGEST_SCHEMA,
  AgentPromptCompilerError,
  STATIC_PROMPT_PREFLIGHT_MAX_BYTES,
  compileAgentPrompt,
  composeAgentPrompt,
  digestAgentPromptBytes,
  digestAgentToolManifest,
} from "./agent-prompt-compiler";
export type {
  AgentPromptAttachmentFacts,
  AgentPromptCompilerFailure,
  AgentPromptPolicyV1,
  ComposedAgentPrompt,
  AgentPromptRoleV1,
  AgentPromptStaticMaterial,
  CanonicalAgentToolManifest,
  CompiledAgentPrompt,
  ComposeAgentPromptInput,
} from "./agent-prompt-compiler";
// Deferred tool groups (prompts/tool-groups.md) and their always-declared loader, load_tools.
export {
  LOAD_TOOLS_TOOL_NAME,
  TOOL_GROUPS,
  grantedToolGroupsV1,
  loadToolsSpecV1,
  toolGroupOfV1,
} from "./tool-groups";
export type { GrantedToolGroupV1, ToolGroupId } from "./tool-groups";
// Generic transport for a final MCP SDK server composed by its authority owner.
export { serveMcp, serveMcpOverStdio } from "./stdio-transport";
