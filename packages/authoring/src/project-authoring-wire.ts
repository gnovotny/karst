/**
 * Narrow service edge for the project-native agent tool surface.
 *
 * This subpath deliberately avoids the project service root barrel. It re-exports only the
 * codecs, canonical Patch/Objects change forms, and impact projection the
 * selected authoring surface needs at runtime. Session construction,
 * publication, adapters, and derive stay behind `./project-session` or the
 * full barrel.
 */
export { IMPACT_AXES, ownAuthoredRef } from "./project-authoring-wire-contracts.js";
export { canonicalSourceChangeV1 } from "./project-source-change.js";
export { decodeProjectSnapshotV3, encodeProjectSnapshotV3 } from "./project-revision-codecs.js";
export type {
  AcceptedSourceFileSnapshotV1,
  AcceptedSourceSnapshotV1,
  AuthoredRef,
  AuthoredSiteKind,
  ComponentDeclarationAuthoredRef,
  FileAuthoredRef,
  ImpactAxis,
  ImpactReportV1,
  ImpactRequestV1,
  ModuleDeclarationAuthoredRef,
  ProjectAuthoredRef,
  SiteAuthoredRef,
} from "./project-authoring-wire-contracts.js";
export type { SourceChangeV1, SourceUnitChangeV1 } from "./project-source-change.js";
export type { AuthoredIndexEntry } from "./authored-index.js";
export type { GateDiagnostic } from "./diagnostics.js";
export type { ProjectSnapshotV3 } from "./project-revision-values.js";
export type { ProjectChange } from "./project-authoring-wire-contracts.js";
export { fixProjectChangeDiagnostic } from "./project-authoring-input.js";
export { serveImpactDelta } from "./authoring-impact-serve.js";
export type { ServedImpactDeltaV1 } from "./authoring-impact-serve.js";

/** TypeScript codes for a name or module that does not resolve. */
export const TS_UNRESOLVED_NAME_CODES_V1: ReadonlySet<number> = new Set([
  2304, 2305, 2307, 2503, 2552, 2694, 2724,
]);

/**
 * TypeScript codes whose code throws when it runs: an unresolved name or module, a missing named
 * export of a module with a default export (2614), a default import of a module with none (1192),
 * a use before its declaration of a `let` or `const` (2448), a class (2449) or an enum (2450), and
 * an assignment to a `const` (2588) or an import (2632). A candidate any other type error refuses
 * runs as its checked twin would (types are erased).
 */
export const TS_RUNTIME_FATAL_CODES_V1: ReadonlySet<number> = new Set([
  ...TS_UNRESOLVED_NAME_CODES_V1,
  2614,
  1192,
  2448,
  2449,
  2450,
  2588,
  2632,
]);
