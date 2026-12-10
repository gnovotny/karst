/**
 * Inspector over final optimized CSS. CSS rule/selector/byte caps are
 * enforced by the compile pipeline; asset caps are KST_STYLE_ASSET_LIMIT_EXCEEDED on the rewriter.
 */
import { isPortableLogicalPath, type StyleInputTrustClass } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import postcss from "postcss";

import { collectCssResourceRefs, splitUrlFragment } from "./css-urls";

const TRUST_CLASSES = new Set<StyleInputTrustClass>([
  "open-workspace",
  "pinned-package",
  "catalog-owned",
]);

const FINAL_CANONICAL_ROUTE = new RegExp(
  `^/__karst/style/sci2_b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}/[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}(?:#.*)?$`,
);

interface FinalCssTrust {
  readonly logicalPath: string;
  readonly trustClass: StyleInputTrustClass;
}

export interface InspectFinalCssInput {
  readonly css: string;
  /** The PostCSS parse of `css`, when the caller already holds it; the inspection does not mutate it. */
  readonly root?: postcss.Root;
  readonly trust: readonly FinalCssTrust[];
}

/**
 * The one remote origin final CSS may name, and only in an `@font-face` `src`: Google Fonts' font
 * files, which the catalog themes load (R8 of the app-and-helm-themes design).
 */
const FONT_FILE_ORIGIN = "https://fonts.gstatic.com/";

function isFontFaceSrc(declaration: postcss.Declaration): boolean {
  const parent = declaration.parent;
  return (
    decodeIdent(declaration.prop) === "src" &&
    parent?.type === "atrule" &&
    (parent as postcss.AtRule).name.toLowerCase() === "font-face"
  );
}

type FinalCssDiagnostic =
  | {
      readonly code: "KST_FINAL_CSS_UNRESOLVED_IMPORT";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "remove-unresolved-import";
        readonly params: { readonly specifier: string };
      };
    }
  | {
      readonly code: "KST_FINAL_CSS_EXTERNAL_URL";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "remove-external-ref";
        readonly params: { readonly url: string };
      };
    }
  | {
      readonly code: "KST_STYLE_DATA_URL";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: {
        readonly path: string;
        readonly start?: number;
        readonly end?: number;
      };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "replace-data-url-with-dependency";
        readonly params: { readonly span: { readonly start: number; readonly end: number } };
      };
    }
  | {
      readonly code: "KST_STYLE_LOCAL_FONT";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: {
        readonly path: string;
        readonly start?: number;
        readonly end?: number;
      };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "replace-local-font-with-dependency";
        readonly params: { readonly span: { readonly start: number; readonly end: number } };
      };
    }
  | {
      readonly code: "KST_STYLE_EXECUTABLE_CSS";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "remove-unsafe-style";
        readonly params: { readonly reason: string };
      };
    }
  | {
      readonly code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN";
      readonly fault: "system";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "report-system-fault";
        readonly params: { readonly component: "final-css-inspection"; readonly phase: "parse" };
      };
    }
  | {
      readonly code: "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID";
      readonly fault: "system";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "classify-style-trust";
        readonly params: { readonly logicalPath: string };
      };
    }
  | {
      readonly code: "KST_STYLE_ASSET_URL_ESCAPE";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "use-relative-asset-url";
        readonly params: { readonly url: string };
      };
    }
  | {
      readonly code: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "replace-config-with-native-css";
        readonly params: {
          readonly path: string;
          readonly span: { readonly start: number; readonly end: number };
        };
      };
    }
  | {
      readonly code: "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED";
      readonly fault: "user";
      readonly message: string;
      readonly primarySite: { readonly path: string };
      readonly relatedSites: readonly [];
      readonly repair: {
        readonly id: "replace-plugin-with-native-css";
        readonly params: {
          readonly path: string;
          readonly span: { readonly start: number; readonly end: number };
        };
      };
    };

export type FinalCssResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly diagnostics: readonly FinalCssDiagnostic[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refuse(diagnostic: FinalCssDiagnostic): FinalCssResult {
  return { ok: false, diagnostics: [diagnostic] };
}

function cssEscapedChar(hex: string): string {
  const code = Number.parseInt(hex, 16);
  if (
    !Number.isInteger(code) ||
    code === 0 ||
    (code >= 0xd800 && code <= 0xdfff) ||
    code > 0x10ffff
  ) {
    return "\uFFFD";
  }
  return String.fromCodePoint(code);
}

function decodeIdent(value: string): string {
  return value
    .replace(/\\([0-9a-f]{1,6})(?:\s)?/gi, (_match, hex: string) => cssEscapedChar(hex))
    .replace(/\\([^\r\n])/g, "$1")
    .toLowerCase();
}

function importSpecifier(params: string): string {
  const trimmed = params.trim();
  const refs = collectCssResourceRefs(trimmed);
  const url = refs.find((ref) => ref.kind === "url");
  if (url !== undefined) return url.value;
  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    const close = trimmed.indexOf(quote, 1);
    if (close > 0) return trimmed.slice(1, close);
  }
  return trimmed.split(/\s/u)[0] ?? trimmed;
}

function sourceSpan(node: postcss.Node): { readonly start: number; readonly end: number } {
  const start = node.source?.start?.offset;
  const end = node.source?.end?.offset;
  if (typeof start === "number" && typeof end === "number") return { start, end };
  return { start: 0, end: 0 };
}

function classifyUrl(
  raw: string,
): "fragment" | "canonical" | "data" | "external" | "root" | "relative" {
  const trimmed = raw.trim();
  const { locator, fragment } = splitUrlFragment(trimmed);
  const target = locator === "" ? fragment : locator;
  if (target.startsWith("#") || (locator === "" && fragment.startsWith("#"))) return "fragment";
  const lower = locator.toLowerCase();
  if (lower.startsWith("data:")) return "data";
  if (
    lower.startsWith("//") ||
    lower.startsWith("https:") ||
    lower.startsWith("http:") ||
    lower.startsWith("file:") ||
    lower.startsWith("blob:") ||
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:")
  ) {
    return "external";
  }
  if (FINAL_CANONICAL_ROUTE.test(trimmed) || FINAL_CANONICAL_ROUTE.test(locator))
    return "canonical";
  if (locator.startsWith("/")) return "root";
  return "relative";
}

function inspectValue(
  value: string,
  path: string,
  span: { readonly start: number; readonly end: number },
  fontFaceSrc = false,
): FinalCssDiagnostic | undefined {
  for (const ref of collectCssResourceRefs(value)) {
    if (ref.kind === "local") {
      return {
        code: "KST_STYLE_LOCAL_FONT",
        fault: "user",
        message: "V1 refuses local(...) font sources",
        primarySite: { path, start: span.start, end: span.end },
        relatedSites: [],
        repair: {
          id: "replace-local-font-with-dependency",
          params: { span },
        },
      };
    }
    const kind = classifyUrl(ref.value);
    if (kind === "fragment" || kind === "canonical") continue;
    if (kind === "data") {
      return {
        code: "KST_STYLE_DATA_URL",
        fault: "user",
        message: "V1 refuses every data URL",
        primarySite: { path, start: span.start, end: span.end },
        relatedSites: [],
        repair: {
          id: "replace-data-url-with-dependency",
          params: { span },
        },
      };
    }
    if (kind === "root") {
      return {
        code: "KST_STYLE_ASSET_URL_ESCAPE",
        fault: "user",
        message: "asset URL escapes the admitted graph",
        primarySite: { path },
        relatedSites: [],
        repair: { id: "use-relative-asset-url", params: { url: ref.value.trim() } },
      };
    }
    // Untrimmed: `trim` strips Unicode whitespace (U+00A0, U+FEFF, U+2028) the URL parser keeps,
    // and such a URL resolves relative to the page.
    if (kind === "external" && fontFaceSrc && ref.value.startsWith(FONT_FILE_ORIGIN)) continue;
    return {
      code: "KST_FINAL_CSS_EXTERNAL_URL",
      fault: "user",
      message: "final CSS contains a live external URL",
      primarySite: { path },
      relatedSites: [],
      repair: { id: "remove-external-ref", params: { url: ref.value.trim() } },
    };
  }
  return undefined;
}

export function inspectFinalCss(input: InspectFinalCssInput): FinalCssResult {
  if (!isRecord(input) || typeof input.css !== "string" || !Array.isArray(input.trust)) {
    return refuse({
      code: "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID",
      fault: "system",
      message: "missing or inconsistent StyleInputTrustClass on a safety certificate",
      primarySite: { path: "style.css" },
      relatedSites: [],
      repair: { id: "classify-style-trust", params: { logicalPath: "style.css" } },
    });
  }
  if (input.trust.length === 0) {
    return refuse({
      code: "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID",
      fault: "system",
      message: "missing or inconsistent StyleInputTrustClass on a safety certificate",
      primarySite: { path: "style.css" },
      relatedSites: [],
      repair: { id: "classify-style-trust", params: { logicalPath: "style.css" } },
    });
  }
  const seen = new Map<string, StyleInputTrustClass>();
  for (const entry of input.trust) {
    if (!isRecord(entry) || typeof entry.logicalPath !== "string") {
      return refuse({
        code: "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID",
        fault: "system",
        message: "missing or inconsistent StyleInputTrustClass on a safety certificate",
        primarySite: { path: "style.css" },
        relatedSites: [],
        repair: { id: "classify-style-trust", params: { logicalPath: "style.css" } },
      });
    }
    const path = entry.logicalPath;
    if (
      !isPortableLogicalPath(path) ||
      !TRUST_CLASSES.has(entry.trustClass as StyleInputTrustClass)
    ) {
      return refuse({
        code: "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID",
        fault: "system",
        message: "missing or inconsistent StyleInputTrustClass on a safety certificate",
        primarySite: { path },
        relatedSites: [],
        repair: { id: "classify-style-trust", params: { logicalPath: path } },
      });
    }
    const recorded = seen.get(path);
    if (recorded !== undefined && recorded !== entry.trustClass) {
      return refuse({
        code: "KST_STYLE_CERTIFICATE_TRUST_CLASS_INVALID",
        fault: "system",
        message: "missing or inconsistent StyleInputTrustClass on a safety certificate",
        primarySite: { path },
        relatedSites: [],
        repair: { id: "classify-style-trust", params: { logicalPath: path } },
      });
    }
    seen.set(path, entry.trustClass as StyleInputTrustClass);
  }

  let root: postcss.Root;
  try {
    root = input.root ?? postcss.parse(input.css, { from: undefined });
  } catch {
    // The inspected CSS is the optimizer's output, so a parse failure is Karst's.
    return refuse({
      code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
      fault: "system",
      message: "completed CSS did not parse",
      primarySite: { path: [...seen.keys()][0] ?? "style.css" },
      relatedSites: [],
      repair: {
        id: "report-system-fault",
        params: { component: "final-css-inspection", phase: "parse" },
      },
    });
  }

  const path = [...seen.keys()][0] ?? "style.css";
  let failure: FinalCssDiagnostic | undefined;

  root.walkAtRules((rule) => {
    if (failure !== undefined) return;
    const name = rule.name.toLowerCase();
    const span = sourceSpan(rule);
    if (name === "import") {
      failure = {
        code: "KST_FINAL_CSS_UNRESOLVED_IMPORT",
        fault: "user",
        message: "final CSS retained an unresolved @import",
        primarySite: { path },
        relatedSites: [],
        repair: {
          id: "remove-unresolved-import",
          params: { specifier: importSpecifier(rule.params) },
        },
      };
      return;
    }
    if (name === "config") {
      failure = {
        code: "KST_TAILWIND_CONFIG_DIRECTIVE_UNSUPPORTED",
        fault: "user",
        message: "@config refused in final CSS",
        primarySite: { path },
        relatedSites: [],
        repair: { id: "replace-config-with-native-css", params: { path, span } },
      };
      return;
    }
    if (name === "plugin") {
      failure = {
        code: "KST_TAILWIND_PLUGIN_DIRECTIVE_UNSUPPORTED",
        fault: "user",
        message: "@plugin refused in final CSS",
        primarySite: { path },
        relatedSites: [],
        repair: { id: "replace-plugin-with-native-css", params: { path, span } },
      };
      return;
    }
    failure = inspectValue(rule.params, path, span);
  });
  if (failure !== undefined) return refuse(failure);

  root.walkDecls((declaration) => {
    if (failure !== undefined) return;
    const property = decodeIdent(declaration.prop);
    const span = sourceSpan(declaration);
    const compact = decodeIdent(declaration.value).replace(/\s+/g, "");
    if (property === "behavior" || property === "-moz-binding" || compact.includes("expression(")) {
      failure = {
        code: "KST_STYLE_EXECUTABLE_CSS",
        fault: "user",
        message: "legacy executable CSS",
        primarySite: { path },
        relatedSites: [],
        repair: { id: "remove-unsafe-style", params: { reason: "executable-css" } },
      };
      return;
    }
    failure = inspectValue(declaration.value, path, span, isFontFaceSrc(declaration));
  });
  if (failure !== undefined) return refuse(failure);

  return { ok: true };
}
