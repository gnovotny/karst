/**
 * Two-pass pinned Lightning optimizer. Maps are evidence only; incomplete
 * remap after the media rewrite degrades typed edits, not safety.
 * Remaining Lightning warnings are accepted KST_CSS_OPTIMIZER_WARNING.
 */
import { createRequire } from "node:module";
import type { TransformOptions } from "lightningcss";

import {
  LIGHTNINGCSS_PACKAGE,
  NATIVE_SELECTION_POLICY_VERSION,
  TAILWIND_V432_OPTIMIZER_PRESET,
  type NativeBindingAuthority,
  type StyleCompileNativeAuthority,
} from "./native-authority";

export const OPTIMIZER_PRESET_ID = "lightning-two-pass-v1";
const OPTIMIZER_FILENAME = "generated.css";

const DROPPED_WARNING =
  /'(deep|slotted|global)' is not recognized as a valid pseudo-|Unknown at rule: @position-try/;
const MEDIA_NOT_SEARCH = "@media not (";

export interface CssTransformProvider {
  readonly features: Readonly<
    Record<"Nesting" | "MediaQueries" | "LogicalProperties" | "DirSelector" | "LightDark", number>
  >;
  readonly transform: (typeof import("lightningcss"))["transform"];
}

/** Fix the chosen transform and feature bits for one runtime or optimization call. */
export function captureCssTransformProvider(provider: CssTransformProvider): CssTransformProvider {
  const features = provider.features;
  return Object.freeze({
    features: Object.freeze({
      Nesting: features.Nesting,
      MediaQueries: features.MediaQueries,
      LogicalProperties: features.LogicalProperties,
      DirSelector: features.DirSelector,
      LightDark: features.LightDark,
    }),
    transform: provider.transform,
  });
}

const require = createRequire(import.meta.url);
let nodeProvider: CssTransformProvider | undefined;

/** The native addon is loaded only when a Node optimization actually runs. */
function nodeCssTransformProvider(): CssTransformProvider {
  if (nodeProvider === undefined) {
    const lightningcss = require("lightningcss") as typeof import("lightningcss");
    nodeProvider = captureCssTransformProvider({
      features: lightningcss.Features,
      transform: lightningcss.transform,
    });
  }
  return nodeProvider;
}

interface OptimizerCompileAuthority {
  readonly toolchain: { readonly lightningcssVersion: string };
  readonly optimizerPreset: string;
  readonly selectedNative: {
    readonly lightningcss: NativeBindingAuthority;
    readonly policyVersion: string;
  };
}

interface OptimizerWarning {
  readonly code: "KST_CSS_OPTIMIZER_WARNING";
  readonly fault: "user";
  readonly message: string;
  readonly primarySite: {
    readonly path: string;
    readonly start?: number;
    readonly end?: number;
  };
  readonly relatedSites: readonly [];
  readonly repair: {
    readonly id: "review-optimizer-warning";
    readonly params: {
      readonly message: string;
      readonly span: { readonly start: number; readonly end: number };
    };
  };
}

type OptimizerRefusal =
  | {
      readonly code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN";
      readonly fault: "system";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly component: "optimizer"; readonly phase: "input" | "pass-2" };
      };
    }
  | {
      readonly code: "KST_CSS_OPTIMIZER_PIN_MISMATCH";
      readonly fault: "system";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly component: "optimizer" };
      };
    }
  | {
      readonly code: "KST_STYLESHEET_SYNTAX_INVALID";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "fix-stylesheet-syntax";
        readonly params: { readonly reason: string; readonly path: string };
      };
    };

export type OptimizerResult =
  | {
      readonly ok: true;
      readonly css: string;
      readonly map: string;
      readonly warnings: readonly OptimizerWarning[];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly OptimizerRefusal[];
    };

export interface LightningTransformOptions {
  readonly drafts: { readonly customMedia: true };
  readonly nonStandard: { readonly deepSelectorCombinator: true };
  readonly include: number;
  readonly exclude: number;
  readonly targets: {
    readonly chrome: number;
    readonly firefox: number;
    readonly safari: number;
    readonly ios_saf: number;
  };
  readonly errorRecovery: true;
  readonly minify: boolean;
}

export interface OptimizeCssInput {
  readonly css: string;
  readonly filename?: string;
  readonly compile: OptimizerCompileAuthority;
  readonly expectedNative: StyleCompileNativeAuthority;
  readonly cssTransformProvider?: CssTransformProvider;
}

function featureMask(
  names: readonly string[],
  features: CssTransformProvider["features"],
): number | undefined {
  let mask = 0;
  for (const name of names) {
    if (!Object.prototype.hasOwnProperty.call(features, name)) return undefined;
    mask |= features[name as keyof typeof features];
  }
  return mask;
}

export function lightningTransformOptions(
  provider: CssTransformProvider = nodeCssTransformProvider(),
): LightningTransformOptions {
  const include = featureMask(TAILWIND_V432_OPTIMIZER_PRESET.include, provider.features);
  const exclude = featureMask(TAILWIND_V432_OPTIMIZER_PRESET.exclude, provider.features);
  if (include === undefined || exclude === undefined) {
    throw new Error("KST_CSS_OPTIMIZER_PIN_MISMATCH: optimizer preset feature names");
  }
  return {
    drafts: { customMedia: true },
    nonStandard: { deepSelectorCombinator: true },
    include,
    exclude,
    targets: { ...TAILWIND_V432_OPTIMIZER_PRESET.targets },
    errorRecovery: true,
    minify: TAILWIND_V432_OPTIMIZER_PRESET.minify,
  };
}

function pinMismatch(filename: string): OptimizerRefusal {
  return {
    code: "KST_CSS_OPTIMIZER_PIN_MISMATCH",
    fault: "system",
    message: "Optimizer pin or preset disagrees with the compile-input authority",
    primarySite: { path: filename },
    relatedSites: [],
    repair: {
      id: "report-system-fault",
      params: { component: "optimizer" },
    },
  };
}

/** The optimizer's caller sent no text, or pass 2 refused pass 1's own output: Karst's fault, not the stylesheet's. */
function optimizerInvariant(
  filename: string,
  phase: "input" | "pass-2",
  message: string,
): OptimizerRefusal {
  return {
    code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
    fault: "system",
    message,
    primarySite: { path: filename },
    relatedSites: [],
    repair: { id: "report-system-fault", params: { component: "optimizer", phase } },
  };
}

function syntaxRefusal(filename: string, reason: string): OptimizerRefusal {
  return {
    code: "KST_STYLESHEET_SYNTAX_INVALID",
    fault: "user",
    message: reason,
    primarySite: { path: filename },
    relatedSites: [],
    repair: {
      id: "fix-stylesheet-syntax",
      params: { reason, path: filename },
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function packageFields(
  value: unknown,
): { name: string; version: string; integrity: string } | undefined {
  if (!isRecord(value)) return undefined;
  const name = textOf(value.name);
  const version = textOf(value.version);
  const integrity = textOf(value.integrity);
  if (name === undefined || version === undefined || integrity === undefined) return undefined;
  return { name, version, integrity };
}

function nativeKey(binding: {
  readonly role: string;
  readonly wrapper: { readonly name: string; readonly version: string; readonly integrity: string };
  readonly binding: { readonly name: string; readonly version: string; readonly integrity: string };
  readonly policyVersion: string;
}): string {
  return [
    binding.role,
    binding.wrapper.name,
    binding.wrapper.version,
    binding.wrapper.integrity,
    binding.binding.name,
    binding.binding.version,
    binding.binding.integrity,
    binding.policyVersion,
  ].join("\0");
}

function compileAuthorityMatches(
  compile: unknown,
  expectedNative: StyleCompileNativeAuthority | undefined,
): compile is OptimizerCompileAuthority {
  if (!isRecord(compile)) return false;
  if (!isRecord(compile.toolchain)) return false;
  if (textOf(compile.toolchain.lightningcssVersion) !== LIGHTNINGCSS_PACKAGE.version) return false;
  if (textOf(compile.optimizerPreset) !== OPTIMIZER_PRESET_ID) return false;
  if (!isRecord(compile.selectedNative)) return false;
  if (textOf(compile.selectedNative.policyVersion) !== NATIVE_SELECTION_POLICY_VERSION) {
    return false;
  }
  if (!isRecord(compile.selectedNative.lightningcss)) return false;
  const claimed = compile.selectedNative.lightningcss;
  const wrapper = packageFields(claimed.wrapper);
  const binding = packageFields(claimed.binding);
  const role = textOf(claimed.role);
  const policyVersion = textOf(claimed.policyVersion);
  if (
    wrapper === undefined ||
    binding === undefined ||
    role !== "lightningcss" ||
    policyVersion !== NATIVE_SELECTION_POLICY_VERSION
  ) {
    return false;
  }
  if (expectedNative === undefined) return false;
  const expected = expectedNative.lightningcss;
  return (
    nativeKey({
      role,
      wrapper,
      binding,
      policyVersion: policyVersion as typeof NATIVE_SELECTION_POLICY_VERSION,
    }) === nativeKey(expected)
  );
}

function locToSpan(
  source: string,
  loc: { readonly line?: number; readonly column?: number } | undefined,
): { readonly start: number; readonly end: number } {
  if (loc === undefined) return { start: 0, end: 0 };
  const line = loc.line;
  const column = loc.column;
  if (
    typeof line !== "number" ||
    typeof column !== "number" ||
    !Number.isInteger(line) ||
    !Number.isInteger(column) ||
    line < 1 ||
    column < 0
  ) {
    return { start: 0, end: 0 };
  }
  let offset = 0;
  let currentLine = 1;
  while (currentLine < line) {
    const next = source.indexOf("\n", offset);
    if (next === -1) return { start: source.length, end: source.length };
    offset = next + 1;
    currentLine += 1;
  }
  const start = Math.min(offset + column, source.length);
  return { start, end: start };
}

function acceptedWarning(
  filename: string,
  source: string,
  message: string,
  loc: { readonly line?: number; readonly column?: number } | undefined,
): OptimizerWarning {
  const span = locToSpan(source, loc);
  return {
    code: "KST_CSS_OPTIMIZER_WARNING",
    fault: "user",
    message,
    primarySite: { path: filename, start: span.start, end: span.end },
    relatedSites: [],
    repair: {
      id: "review-optimizer-warning",
      params: {
        message,
        span: { start: span.start, end: span.end },
      },
    },
  };
}

function decodeMap(map: Uint8Array | void): string {
  if (map === undefined) return "";
  return Buffer.from(map).toString("utf8");
}

export function optimizeCss(input: OptimizeCssInput): OptimizerResult {
  if (!isRecord(input)) {
    return { ok: false, diagnostics: [pinMismatch(OPTIMIZER_FILENAME)] };
  }
  const filename = textOf(input.filename) ?? OPTIMIZER_FILENAME;
  if (!compileAuthorityMatches(input.compile, input.expectedNative)) {
    return { ok: false, diagnostics: [pinMismatch(filename)] };
  }
  if (typeof input.css !== "string") {
    return {
      ok: false,
      diagnostics: [optimizerInvariant(filename, "input", "optimizer css is not text")],
    };
  }
  let options: LightningTransformOptions;
  let provider: CssTransformProvider;
  try {
    provider =
      input.cssTransformProvider === undefined
        ? nodeCssTransformProvider()
        : captureCssTransformProvider(input.cssTransformProvider);
    options = lightningTransformOptions(provider);
  } catch {
    return { ok: false, diagnostics: [pinMismatch(filename)] };
  }
  const passOptions = {
    ...options,
    filename,
  } satisfies Omit<TransformOptions<never>, "code" | "sourceMap" | "inputSourceMap">;

  let pass1;
  try {
    pass1 = provider.transform({
      ...passOptions,
      code: Buffer.from(input.css),
      sourceMap: true,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unrecovered invalid CSS";
    return { ok: false, diagnostics: [syntaxRefusal(filename, reason)] };
  }

  const warnings = pass1.warnings
    .filter((warning) => !DROPPED_WARNING.test(warning.message))
    .map((warning) => acceptedWarning(filename, input.css, warning.message, warning.loc));

  const pass1Map = decodeMap(pass1.map);
  let pass2;
  try {
    pass2 = provider.transform({
      ...passOptions,
      code: pass1.code,
      sourceMap: true,
      ...(pass1Map.length > 0 ? { inputSourceMap: pass1Map } : {}),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unrecovered invalid CSS";
    return { ok: false, diagnostics: [optimizerInvariant(filename, "pass-2", reason)] };
  }

  // Load-bearing artifact CSS. Pass-2 maps stay evidence and may be stale after this replace.
  const rewritten = Buffer.from(pass2.code)
    .toString("utf8")
    .replaceAll(MEDIA_NOT_SEARCH, TAILWIND_V432_OPTIMIZER_PRESET.mediaQueryNotRewrite);
  return {
    ok: true,
    css: rewritten,
    map: decodeMap(pass2.map),
    warnings,
  };
}
