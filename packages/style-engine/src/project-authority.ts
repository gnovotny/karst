/**
 * Narrow production style authority for the project-service composition.
 *
 * This avoids loading the style-engine barrel and its catalog compiler/UI
 * dependencies into the source-only project service.
 */
export { productionStyleEngineAuthority } from "./production-authority";
export { pinnedTailwindInstalledInputs } from "./authority";
export { INTERNAL_CSS_ENTRY_PATH } from "./css-entry";
export {
  LIGHTNINGCSS_PACKAGE,
  NATIVE_SELECTION_POLICY_VERSION,
  OXIDE_PACKAGE,
  type NativeBindingAuthority,
  type StyleCompileNativeAuthority,
} from "./native-authority";
export { hostNativeBindingName } from "./native-binding-names.mjs";
