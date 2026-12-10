export const NATIVE_SELECTION_POLICY_VERSION: "style-native-selection-v2";

export class NativeBindingSelectionError extends Error {
  readonly code: "KST_STYLE_COMPILER_PIN_MISMATCH";
  readonly fault: "system";
  constructor(message: string);
}

export function isMusl(): boolean | null;
export function detectLinuxLibc(): "gnu" | "musl" | null;
export function exactNativeBindingName(
  role: "oxide" | "lightningcss",
  host: { platform: string; arch: string; libc: "gnu" | "musl" | null },
): string;
export function hostNativeBindingName(
  role: "oxide" | "lightningcss",
  processLike?: { platform: string; arch: string },
): string;
