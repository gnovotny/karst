/** Private schema for the style engine's catalog candidate authority. */
import { hashCanonicalId } from "@karst/crypto";

/** The contract shape. */
export const CATALOG_STYLE_CONTRACT_SCHEMA = "catalog-style-contract-v4" as const;
const CONTRACT_DOMAIN = "catalog-style-contract-id-v4";
const CONTENT_ID = /^b3:[0-9a-f]{32}$/u;
const CONTRACT_KEYS = new Set([
  "schema",
  "scanner",
  "tailwind",
  "optimizer",
  "stylesheet",
  "candidates",
  "requiredSemanticVariables",
  "id",
]);
const SCANNER_KEYS = new Set([
  "package",
  "version",
  "integrity",
  "adapterContentId",
  "adapterPolicy",
  "nativeSelectionPolicy",
]);
const TAILWIND_KEYS = new Set(["package", "version", "integrity", "derivationPolicyId"]);
const OPTIMIZER_KEYS = new Set(["package", "version", "presetId"]);
const STYLESHEET_KEYS = new Set([
  "contentId",
  "byteLength",
  "css",
  "compileCss",
  "utilityOrder",
  "theme",
  "twAnimate",
]);
const THEME_KEYS = new Set(["specifier", "logicalPath", "contentId", "byteLength", "css"]);
/** The project-facing catalog theme specifier (`karst/catalog/theme.css`). */
export const CATALOG_THEME_SPECIFIER = "karst/catalog/theme.css" as const;
const TW_ANIMATE_KEYS = new Set(["package", "version", "integrity", "contentId", "css"]);
const utf8 = new TextEncoder();

/**
 * Every field is a style input (read by the style engine, or a compile input of `stylesheet.css`);
 * the id hashes them all (`catalogStyleContractId`). The catalog sources the candidates were scanned
 * from are not part of it: a catalog edit that changes no candidate, stylesheet, theme, variable or
 * pin leaves the contract byte-identical.
 */
export interface CatalogCandidateStyleContract {
  readonly schema: typeof CATALOG_STYLE_CONTRACT_SCHEMA;
  readonly scanner: {
    readonly package: string;
    readonly version: string;
    readonly integrity: string;
    readonly adapterContentId: string;
    readonly adapterPolicy: "virtual-oxide-v1";
    readonly nativeSelectionPolicy: string;
  };
  readonly tailwind: {
    readonly package: string;
    readonly version: string;
    readonly integrity: string;
    readonly derivationPolicyId: string;
  };
  readonly optimizer: {
    readonly package: string;
    readonly version: string;
    readonly presetId: string;
  };
  readonly stylesheet: {
    readonly contentId: string;
    readonly byteLength: number;
    readonly css: string;
    readonly compileCss: string;
    /**
     * The owner class of each generated utility rule of `css`, in stylesheet order (consecutive
     * rules of one owner listed once), so an epoch checks the order without parsing `css`.
     */
    readonly utilityOrder: readonly string[];
    /** Exact bytes of the theme the catalog stylesheet was compiled with; projects import it. */
    readonly theme: {
      readonly specifier: typeof CATALOG_THEME_SPECIFIER;
      readonly logicalPath: "src/theme.css";
      readonly contentId: string;
      readonly byteLength: number;
      readonly css: string;
    };
    readonly twAnimate: {
      readonly package: string;
      readonly version: string;
      readonly integrity: string;
      readonly contentId: string;
      readonly css: string;
    };
  };
  readonly candidates: readonly string[];
  readonly requiredSemanticVariables: readonly string[];
  readonly id: string;
}

export class CatalogCandidateStyleContractError extends Error {
  readonly code = "KST_STYLE_COMPILER_PIN_MISMATCH" as const;
  readonly fault = "system" as const;

  constructor() {
    super("catalog candidate/style contract is malformed or stale");
    this.name = "CatalogCandidateStyleContractError";
  }
}

function refuse(): never {
  throw new CatalogCandidateStyleContractError();
}

function isRecord(value: unknown): value is object {
  try {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

function ownData(container: object, key: string): unknown {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(container, key);
  } catch {
    return refuse();
  }
  if (
    descriptor === undefined ||
    "get" in descriptor ||
    "set" in descriptor ||
    !("value" in descriptor)
  ) {
    return refuse();
  }
  return descriptor.value;
}

function closeKeys(container: object, allowed: ReadonlySet<string>): void {
  let names: string[];
  let symbols: symbol[];
  try {
    names = Object.getOwnPropertyNames(container);
    symbols = Object.getOwnPropertySymbols(container);
  } catch {
    return refuse();
  }
  if (
    symbols.length !== 0 ||
    names.length !== allowed.size ||
    names.some((name) => !allowed.has(name))
  ) {
    refuse();
  }
}

function closeArray(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) return refuse();
  const length = ownData(value, "length");
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) return refuse();
  const rows: unknown[] = [];
  for (let index = 0; index < length; index += 1) rows.push(ownData(value, String(index)));
  return rows;
}

function closeString(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return refuse();
  return value;
}

function closeContentId(value: unknown): string {
  const id = closeString(value);
  return CONTENT_ID.test(id) ? id : refuse();
}

function bytewise(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function isSortedUnique(rows: readonly string[]): boolean {
  return rows.every((row, index) => index === 0 || bytewise(rows[index - 1]!, row) < 0);
}

function closeStringList(value: unknown): readonly string[] {
  const rows = closeArray(value).map(closeString);
  if (!isSortedUnique(rows)) return refuse();
  return Object.freeze(rows);
}

function canonicalId(value: unknown): string {
  return hashCanonicalId("b3:", utf8.encode(JSON.stringify(value)));
}

/**
 * The contract id: an identity over every contract field. The scanner and toolchain pins, the
 * Tailwind derivation policy, the optimizer preset, the compiled stylesheet with its compile input,
 * theme and tw-animate bytes, the candidates and the required semantic variables.
 * It enters the style authority id, the derivation context and the style epoch, and keys the
 * catalog theme cache, so each of these must move it. Fields are read by name in a fixed order, so
 * the id does not depend on the key order of `contract`, and a full contract (with `id`) gives the
 * same id as its projection.
 */
export function catalogStyleContractId(
  contract: Omit<CatalogCandidateStyleContract, "id">,
): string {
  const { scanner, tailwind, optimizer, stylesheet } = contract;
  const { theme, twAnimate } = stylesheet;
  return canonicalId({
    domain: CONTRACT_DOMAIN,
    schema: contract.schema,
    scanner: {
      package: scanner.package,
      version: scanner.version,
      integrity: scanner.integrity,
      adapterContentId: scanner.adapterContentId,
      adapterPolicy: scanner.adapterPolicy,
      nativeSelectionPolicy: scanner.nativeSelectionPolicy,
    },
    tailwind: {
      package: tailwind.package,
      version: tailwind.version,
      integrity: tailwind.integrity,
      derivationPolicyId: tailwind.derivationPolicyId,
    },
    optimizer: {
      package: optimizer.package,
      version: optimizer.version,
      presetId: optimizer.presetId,
    },
    stylesheet: {
      contentId: stylesheet.contentId,
      byteLength: stylesheet.byteLength,
      css: stylesheet.css,
      compileCss: stylesheet.compileCss,
      utilityOrder: stylesheet.utilityOrder,
      theme: {
        specifier: theme.specifier,
        logicalPath: theme.logicalPath,
        contentId: theme.contentId,
        byteLength: theme.byteLength,
        css: theme.css,
      },
      twAnimate: {
        package: twAnimate.package,
        version: twAnimate.version,
        integrity: twAnimate.integrity,
        contentId: twAnimate.contentId,
        css: twAnimate.css,
      },
    },
    candidates: contract.candidates,
    requiredSemanticVariables: contract.requiredSemanticVariables,
  });
}

/**
 * `hashes: false` checks everything except the three content identities. Only the generated value
 * uses it, at every process load; the catalog style contract test verifies its identities.
 */
export function closeCatalogCandidateStyleContract(
  input: unknown,
  options: { readonly hashes?: boolean } = {},
): CatalogCandidateStyleContract {
  const hashes = options.hashes !== false;
  if (!isRecord(input)) return refuse();
  closeKeys(input, CONTRACT_KEYS);
  if (ownData(input, "schema") !== CATALOG_STYLE_CONTRACT_SCHEMA) return refuse();

  const scannerValue = ownData(input, "scanner");
  if (!isRecord(scannerValue)) return refuse();
  closeKeys(scannerValue, SCANNER_KEYS);
  const scanner = Object.freeze({
    package: closeString(ownData(scannerValue, "package")),
    version: closeString(ownData(scannerValue, "version")),
    integrity: closeString(ownData(scannerValue, "integrity")),
    adapterContentId: closeContentId(ownData(scannerValue, "adapterContentId")),
    adapterPolicy:
      ownData(scannerValue, "adapterPolicy") === "virtual-oxide-v1"
        ? ("virtual-oxide-v1" as const)
        : refuse(),
    nativeSelectionPolicy: closeString(ownData(scannerValue, "nativeSelectionPolicy")),
  });

  const tailwindValue = ownData(input, "tailwind");
  if (!isRecord(tailwindValue)) return refuse();
  closeKeys(tailwindValue, TAILWIND_KEYS);
  const tailwind = Object.freeze({
    package: closeString(ownData(tailwindValue, "package")),
    version: closeString(ownData(tailwindValue, "version")),
    integrity: closeString(ownData(tailwindValue, "integrity")),
    derivationPolicyId: closeContentId(ownData(tailwindValue, "derivationPolicyId")),
  });

  const optimizerValue = ownData(input, "optimizer");
  if (!isRecord(optimizerValue)) return refuse();
  closeKeys(optimizerValue, OPTIMIZER_KEYS);
  const optimizer = Object.freeze({
    package: closeString(ownData(optimizerValue, "package")),
    version: closeString(ownData(optimizerValue, "version")),
    presetId: closeString(ownData(optimizerValue, "presetId")),
  });

  const stylesheetValue = ownData(input, "stylesheet");
  if (!isRecord(stylesheetValue)) return refuse();
  closeKeys(stylesheetValue, STYLESHEET_KEYS);
  const css = closeString(ownData(stylesheetValue, "css"));
  const stylesheetBytes = utf8.encode(css);
  const stylesheetByteLength = ownData(stylesheetValue, "byteLength");
  const stylesheetContentId = closeContentId(ownData(stylesheetValue, "contentId"));
  if (
    typeof stylesheetByteLength !== "number" ||
    !Number.isSafeInteger(stylesheetByteLength) ||
    stylesheetByteLength !== stylesheetBytes.byteLength ||
    (hashes && stylesheetContentId !== hashCanonicalId("b3:", stylesheetBytes))
  )
    return refuse();
  const themeValue = ownData(stylesheetValue, "theme");
  if (!isRecord(themeValue)) return refuse();
  closeKeys(themeValue, THEME_KEYS);
  const themeCss = closeString(ownData(themeValue, "css"));
  const themeBytes = utf8.encode(themeCss);
  const theme = Object.freeze({
    specifier:
      ownData(themeValue, "specifier") === CATALOG_THEME_SPECIFIER
        ? CATALOG_THEME_SPECIFIER
        : refuse(),
    logicalPath:
      ownData(themeValue, "logicalPath") === "src/theme.css"
        ? ("src/theme.css" as const)
        : refuse(),
    contentId: closeContentId(ownData(themeValue, "contentId")),
    byteLength:
      ownData(themeValue, "byteLength") === themeBytes.byteLength
        ? themeBytes.byteLength
        : refuse(),
    css: themeCss,
  });
  if (hashes && theme.contentId !== hashCanonicalId("b3:", themeBytes)) return refuse();
  const twAnimateValue = ownData(stylesheetValue, "twAnimate");
  if (!isRecord(twAnimateValue)) return refuse();
  closeKeys(twAnimateValue, TW_ANIMATE_KEYS);
  const stylesheet = Object.freeze({
    contentId: stylesheetContentId,
    byteLength: stylesheetByteLength,
    css,
    compileCss: closeString(ownData(stylesheetValue, "compileCss")),
    utilityOrder: Object.freeze(
      closeArray(ownData(stylesheetValue, "utilityOrder")).map(closeString),
    ),
    theme,
    twAnimate: Object.freeze({
      package: closeString(ownData(twAnimateValue, "package")),
      version: closeString(ownData(twAnimateValue, "version")),
      integrity: closeString(ownData(twAnimateValue, "integrity")),
      contentId: closeContentId(ownData(twAnimateValue, "contentId")),
      css: closeString(ownData(twAnimateValue, "css")),
    }),
  });

  const candidates = closeStringList(ownData(input, "candidates"));
  if (candidates.length === 0) return refuse();
  const candidateSet = new Set(candidates);
  if (!stylesheet.utilityOrder.every((name) => candidateSet.has(name))) return refuse();
  const requiredSemanticVariables = closeStringList(ownData(input, "requiredSemanticVariables"));
  if (
    !requiredSemanticVariables.every((variable) =>
      /^--(?:animate|color)-[A-Za-z0-9_-]+$/u.test(variable),
    )
  ) {
    return refuse();
  }
  const id = closeContentId(ownData(input, "id"));
  const projection = {
    schema: CATALOG_STYLE_CONTRACT_SCHEMA,
    scanner,
    tailwind,
    optimizer,
    stylesheet,
    candidates,
    requiredSemanticVariables,
  };
  if (hashes && id !== catalogStyleContractId(projection)) return refuse();
  return Object.freeze({ ...projection, id });
}
