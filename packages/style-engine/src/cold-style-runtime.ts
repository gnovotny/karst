/** Safe cold-style surface. Installed-authority trust minting stays package-internal. */
export { coldStyleCatalogActiveV1 } from "./nf-project-candidates.js";
export {
  buildColdStyleCorpus,
  createPinnedColdStyleRuntime,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
  pinnedColdStyleAuthority,
} from "./cold-style-runtime-internal.js";
export type {
  ColdStyleAdmittedManifestV1,
  ColdStyleCanonicalFactInput,
  ColdStyleCorpusBuildAttempt,
  PinnedColdStyleRuntime,
} from "./cold-style-runtime-internal.js";
