/**
 * Narrow source-only client compile boundary.
 *
 * Accepts prebuilt, content-verified library and ecosystem modules. This
 * subpath does not import checkout-resolving bundlers.
 */
export { clientInputForRevision } from "./compile/client-input";
export { isInternalPartitionSpecifier } from "./compile/ecosystem-specifiers";
export { resolveClientEntry } from "./compile/client-entry";
export { libraryLinkClosureUrls } from "./compile/library-link-closure";
export { programMountSitesV1, type ProgramMountSiteV1 } from "./compile/program-sites";
export {
  emitSourceOnlyRevision,
  sourceOnlyRequestedEcosystemSpecifiers,
  SOURCE_ONLY_LIBRARY_SPECIFIERS,
  SourceOnlyFrozenInputError,
  SourceOnlyUnsupportedSpecifierError,
} from "./compile/source-only";
export type { SourceOnlyEcosystemInput, SourceOnlyEmitInput } from "./compile/source-only";
export type {
  ClientLibraryModule,
  EmitRevisionInput,
  EmitRevisionOutput,
  EmittedModule,
} from "./compile/contracts";
export {
  ClientCompileError,
  ClientMissingClientEntryError,
  CLIENT_COMPILE_CODE,
  CLIENT_MISSING_CLIENT_ENTRY_KIND,
} from "./compile/contracts";
