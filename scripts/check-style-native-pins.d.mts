/**
 * Checked consumer boundary for `check-style-native-pins.mjs`.
 *
 * The executable remains JavaScript so its CLI authority and refusal behavior
 * stay in one place; this file describes the pure seams imported by typed
 * generators and tests.
 */

export const OXIDE: {
  readonly name: "@tailwindcss/oxide";
  readonly version: "4.3.2";
};

export const LIGHTNING: {
  readonly name: "lightningcss";
  readonly version: "1.32.0";
};

export interface StyleEngineManifest {
  readonly dependencies?: Readonly<Record<string, string>>;
}

export interface PublishedPackageManifest {
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

export function packageLockIntegrity(lock: string, packageKey: string): string | undefined;

export function pnpmPackageDir(repo: string, name: string, version: string): string | undefined;

export function selectedBindingNames(
  platform: string,
  arch: string,
  libc: "gnu" | "musl" | null,
): { readonly oxide: string; readonly lightning: string };

export function evaluateStyleNativePins(input: {
  readonly styleEngineManifest: StyleEngineManifest;
  readonly lockText: string;
  readonly oxidePublished: PublishedPackageManifest;
  readonly lightningPublished: PublishedPackageManifest;
  readonly selectedOxide: string;
  readonly selectedLightning: string;
}): string[];

export {
  exactNativeBindingName,
  hostNativeBindingName,
} from "../packages/style-engine/src/native-binding-names.mjs";

export function main(repo?: string): number;
