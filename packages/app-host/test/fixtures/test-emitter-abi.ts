/**
 * Native server-module emitter identity for new/hand-built artifacts.
 * Must match daemon `SERVER_MODULE_EMITTER_ABI`. server-host cannot import that
 * export (no daemon dependency); keep the literals identical.
 * Legacy stored-artifact / KST_LEGACY_RESIDUE_ARTIFACT_REFUSED fixtures stamp `karst-residue-emitter/1`
 * explicitly instead of this constant.
 */
export const TEST_EMITTER_ABI = "server-module-emitter/2";
