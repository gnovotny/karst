/**
 * Narrow project-service delivery build boundary.
 *
 * Project-service may compose the normal pre-history delivery producer from these
 * deterministic builders without importing the project service root composition.  This
 * module deliberately exposes no Session, history, WAL, or filesystem owner.
 */
export { buildAcceptedProjectArtifact } from "./accepted-artifact.js";
export type {
  AcceptedArtifactCorrespondenceError,
  AcceptedArtifactCorrespondenceReason,
  BuildAcceptedProjectArtifactInput,
} from "./accepted-artifact.js";
export { admittedNativeClientInput, compileRevisionImage } from "./client-revision-core.js";
export type {
  AdmittedNativeClientInput,
  CompileRevisionInput,
  CompileRevisionPorts,
  PublishedClientImage,
} from "./client-revision-core.js";
export { deriveProject } from "./project-derive.js";
export type { DeriveProjectOptions, DerivedProject } from "./project-derive.js";
