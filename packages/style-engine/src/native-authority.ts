import { NATIVE_SELECTION_POLICY_VERSION as SHARED_NATIVE_SELECTION_POLICY_VERSION } from "./native-binding-names.mjs";

export const NATIVE_SELECTION_POLICY_VERSION = SHARED_NATIVE_SELECTION_POLICY_VERSION;

export const OXIDE_PACKAGE = Object.freeze({ name: "@tailwindcss/oxide", version: "4.3.2" });
export const LIGHTNINGCSS_PACKAGE = Object.freeze({ name: "lightningcss", version: "1.32.0" });

export const TAILWIND_V432_OPTIMIZER_PRESET = Object.freeze({
  lightningcssVersion: LIGHTNINGCSS_PACKAGE.version,
  minify: true,
  drafts: Object.freeze({ customMedia: true }),
  nonStandard: Object.freeze({ deepSelectorCombinator: true }),
  include: Object.freeze(["Nesting", "MediaQueries"]),
  exclude: Object.freeze(["LogicalProperties", "DirSelector", "LightDark"]),
  targets: Object.freeze({
    chrome: 111 << 16,
    firefox: 128 << 16,
    safari: (16 << 16) | (4 << 8),
    ios_saf: (16 << 16) | (4 << 8),
  }),
  errorRecovery: true,
  passes: 2,
  mediaQueryNotRewrite: "@media not all and (",
});

export interface PinnedPackageNameVersion {
  readonly name: string;
  readonly version: string;
}

export interface PinnedPackageIdentity extends PinnedPackageNameVersion {
  readonly integrity: string;
}

export interface PinnedNativeBinding {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
}

export interface NativeBindingAuthority {
  readonly role: "oxide" | "lightningcss";
  readonly wrapper: PinnedPackageIdentity;
  readonly binding: PinnedNativeBinding;
  readonly policyVersion: typeof NATIVE_SELECTION_POLICY_VERSION;
}

export interface StyleCompileNativeAuthority {
  readonly oxide: NativeBindingAuthority;
  readonly lightningcss: NativeBindingAuthority;
  readonly policyVersion: typeof NATIVE_SELECTION_POLICY_VERSION;
}
