/**
 * `@karst/nf-transform/testing` — test-only helpers for exercising NF's own output.
 *
 * Not production surface. Everything here supports suites that drive `normalizeProject`,
 * `printProject` and `emitProjectDialectDts` — which NF owns — so it lives with the thing it tests
 * rather than in a package of its own. the project service reaches it over the `@karst/nf-transform` dependency
 * edge it already has; NF's own suites import the file directly.
 */
export {
  COLLECTION_AUTHORING_DECLARATION_PATH,
  createCollectionAuthoringCompilerHost,
  formatDiagnostics,
  typecheckProjectFiles,
  TYPECHECK_TSCONFIG,
  type ProjectFile,
} from "./typecheck";

/** Raw authored-use markers exist only for printer unit tests. */
export { issueAuthoredUseMarkerForTesting } from "../authored-use-marker";
