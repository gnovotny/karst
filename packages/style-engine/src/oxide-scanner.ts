/**
 * Virtual Oxide candidate producer. Construction is always
 * `new Scanner({ sources: [] })` plus `scanFiles` / `getCandidatesWithPositions`
 * on `{ content, extension }` only.
 */
import { createRequire } from "node:module";
import {
  canonicalBytewiseCompare,
  isNonNegativeSafeInteger,
  type ProjectCandidateSetId,
} from "@karst/nf-transform";

import {
  inspectStyleGraphEnvelope,
  projectCandidateSetIdOf,
  type StyleGraphLimitDiagnostic,
} from "./identity";
import {
  expandSourceSet,
  frozenDocumentExtension,
  SourceSetError,
  type FrozenDocument,
  type SourceSetInput,
} from "./source-set";

export {
  expandSourceSet,
  SourceSetError,
  type FrozenDocument,
  type SourceSetInput,
  type SourceSetResult,
} from "./source-set";

export type OxideScannerReason = "oxide-throw" | "native-binding";

export class OxideScannerError extends Error {
  readonly fault = "system" as const;
  readonly repair:
    | {
        readonly id: "report-system-fault";
        readonly params: {
          readonly component: "oxide-scanner";
          readonly reason: OxideScannerReason;
        };
      }
    | {
        readonly id: "report-system-fault";
        readonly params: { readonly component: "oxide-scanner" };
      };

  constructor(
    readonly code: "KST_STYLE_SCANNER_FAILED" | "KST_STYLE_FILESYSTEM_SCAN_REACHED",
    readonly reason: OxideScannerReason | "filesystem-scan",
  ) {
    super(`${code}: ${reason}`);
    this.name = "OxideScannerError";
    this.repair =
      code === "KST_STYLE_FILESYSTEM_SCAN_REACHED"
        ? { id: "report-system-fault", params: { component: "oxide-scanner" } }
        : {
            id: "report-system-fault",
            params: { component: "oxide-scanner", reason: reason as OxideScannerReason },
          };
  }
}

export class StyleGraphEnvelopeError extends Error {
  readonly code = "KST_STYLE_GRAPH_TOO_LARGE" as const;
  readonly fault = "user" as const;
  readonly repair: StyleGraphLimitDiagnostic["repair"];

  constructor(diagnostic: StyleGraphLimitDiagnostic) {
    super(`KST_STYLE_GRAPH_TOO_LARGE: ${diagnostic.repair.params.axis}`);
    this.name = "StyleGraphEnvelopeError";
    this.repair = diagnostic.repair;
  }
}

export interface OxideSite {
  readonly candidate: string;
  readonly utf16Offset: number;
  readonly logicalPath: string;
}

export interface ProjectCandidateDiscovery {
  readonly candidateSetId: ProjectCandidateSetId;
  readonly tokens: readonly string[];
  readonly oxideSites: readonly OxideSite[];
  readonly sourceMatchSet: readonly string[];
  /**
   * Each matched project module's own candidates, and the candidates of everything else (scanner
   * documents, the inline safelist). Their union is `tokens`.
   */
  readonly moduleTokens: readonly Readonly<{
    readonly logicalPath: string;
    readonly tokens: readonly string[];
  }>[];
  readonly fixedTokens: readonly string[];
}

export interface OxideScanSeam {
  readonly scanFiles: (changed: {
    readonly content: string;
    readonly extension: string;
  }) => unknown;
  readonly getCandidatesWithPositions: (changed: {
    readonly content: string;
    readonly extension: string;
  }) => unknown;
}

export interface OxideScannerPort {
  readonly files: unknown;
  readonly globs: unknown;
  scanFiles(inputs: readonly { readonly content: string; readonly extension: string }[]): unknown;
  getCandidatesWithPositions(input: {
    readonly content: string;
    readonly extension: string;
  }): unknown;
}

let documentScanObserver: (() => void) | undefined;

/** Cold style work accounting around one synchronous, disposable Oxide discovery. */
export function observeDocumentScans<T>(observer: () => void, operation: () => T): T {
  if (documentScanObserver !== undefined) throw new TypeError("nested Oxide scan observation");
  documentScanObserver = observer;
  try {
    return operation();
  } finally {
    documentScanObserver = undefined;
  }
}

const utf8 = new TextEncoder();
const DISCOVER_KEYS = new Set(["sourceSet", "catalogCandidates"]);
const FILE_KEY = "file";

function refuseFilesystemScan(): never {
  throw new OxideScannerError("KST_STYLE_FILESYSTEM_SCAN_REACHED", "filesystem-scan");
}

function refuseScanner(reason: OxideScannerReason): never {
  throw new OxideScannerError("KST_STYLE_SCANNER_FAILED", reason);
}

function isRecord(value: unknown): value is object {
  try {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

function ownData(
  container: object,
  key: string,
): { readonly missing: true } | { readonly missing: false; readonly value: unknown } {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(container, key);
  } catch {
    return refuseScanner("oxide-throw");
  }
  if (descriptor === undefined) return { missing: true };
  if ("get" in descriptor || "set" in descriptor || !("value" in descriptor)) {
    return refuseScanner("oxide-throw");
  }
  return { missing: false, value: descriptor.value };
}

function refuseUnknownOwnKeys(container: object, allowed: ReadonlySet<string>): void {
  let names: string[];
  let symbols: symbol[];
  try {
    names = Object.getOwnPropertyNames(container);
    symbols = Object.getOwnPropertySymbols(container);
  } catch {
    refuseScanner("oxide-throw");
  }
  if (symbols.length > 0) refuseScanner("oxide-throw");
  for (const name of names) {
    if (!allowed.has(name)) refuseScanner("oxide-throw");
  }
}

function ownArray(value: unknown): readonly unknown[] {
  let isArray = false;
  try {
    isArray = Array.isArray(value);
  } catch {
    refuseScanner("oxide-throw");
  }
  if (!isArray || value === null || typeof value !== "object") refuseScanner("oxide-throw");
  const lengthField = ownData(value, "length");
  if (
    lengthField.missing ||
    typeof lengthField.value !== "number" ||
    !Number.isSafeInteger(lengthField.value) ||
    lengthField.value < 0
  ) {
    refuseScanner("oxide-throw");
  }
  const items: unknown[] = [];
  for (let index = 0; index < lengthField.value; index += 1) {
    const item = ownData(value, String(index));
    if (item.missing) refuseScanner("oxide-throw");
    items.push(item.value);
  }
  return items;
}

function hasReachableKey(value: object, key: string): boolean {
  try {
    return key in value;
  } catch {
    return refuseScanner("oxide-throw");
  }
}

function virtualChangedContent(document: FrozenDocument): { content: string; extension: string } {
  if (hasReachableKey(document, FILE_KEY)) refuseFilesystemScan();
  if (typeof document.content !== "string") refuseScanner("oxide-throw");
  const extension = frozenDocumentExtension(document);
  if (document.extension !== extension || extension.length === 0) {
    return refuseScanner("oxide-throw");
  }
  return { content: document.content, extension };
}

function underLimitEnvelope(actual: {
  readonly globMatches: number;
  readonly candidateCount: number;
  readonly candidateBytes: number;
}): void {
  const inspected = inspectStyleGraphEnvelope({
    fileCount: 0,
    graphDepth: 0,
    totalBytes: 0,
    globMatches: actual.globMatches,
    candidateCount: actual.candidateCount,
    candidateBytes: actual.candidateBytes,
    assetCount: 0,
    assetBytes: 0,
    outputBytes: 0,
  });
  if (!inspected.ok) throw new StyleGraphEnvelopeError(inspected.diagnostic);
}

const require = createRequire(import.meta.url);

function createVirtualScanner(scannerFactory?: () => OxideScannerPort): OxideScannerPort {
  let scanner: OxideScannerPort;
  try {
    scanner =
      scannerFactory === undefined
        ? new (
            require("@tailwindcss/oxide") as {
              Scanner: new (options: { sources: [] }) => OxideScannerPort;
            }
          ).Scanner({ sources: [] })
        : scannerFactory();
  } catch {
    return refuseScanner("native-binding");
  }
  assertNoScannerFilesystemInputs(scanner);
  return scanner;
}

function assertNoScannerFilesystemInputs(scanner: OxideScannerPort): void {
  let files: unknown;
  let globs: unknown;
  let fileCount = 0;
  let globCount = 0;
  try {
    files = scanner.files;
    globs = scanner.globs;
    if (!Array.isArray(files) || !Array.isArray(globs)) refuseScanner("oxide-throw");
    fileCount = files.length;
    globCount = globs.length;
  } catch (error) {
    if (error instanceof OxideScannerError) throw error;
    return refuseScanner("oxide-throw");
  }
  if (fileCount !== 0 || globCount !== 0) refuseFilesystemScan();
}

function tokenUtf8Bytes(token: string): number {
  return utf8.encode(token).length;
}

function closeScanTokens(tokens: unknown): readonly string[] {
  const out: string[] = [];
  for (const token of ownArray(tokens)) {
    if (typeof token !== "string" || token.length === 0) refuseScanner("oxide-throw");
    out.push(token);
  }
  return out;
}

function closeOxideSites(rows: unknown, logicalPath: string): readonly OxideSite[] {
  const sites: OxideSite[] = [];
  for (const row of ownArray(rows)) {
    if (!isRecord(row)) refuseScanner("oxide-throw");
    const candidateField = ownData(row, "candidate");
    const positionField = ownData(row, "position");
    if (
      candidateField.missing ||
      typeof candidateField.value !== "string" ||
      candidateField.value.length === 0
    ) {
      refuseScanner("oxide-throw");
    }
    if (positionField.missing || !isNonNegativeSafeInteger(positionField.value)) {
      refuseScanner("oxide-throw");
    }
    sites.push({
      candidate: candidateField.value,
      utf16Offset: positionField.value,
      logicalPath,
    });
  }
  return sites;
}

function closeDiscoverInput(input: unknown): SourceSetInput {
  if (!isRecord(input)) refuseScanner("oxide-throw");
  refuseUnknownOwnKeys(input, DISCOVER_KEYS);
  ownData(input, "catalogCandidates");
  const sourceField = ownData(input, "sourceSet");
  if (sourceField.missing || !isRecord(sourceField.value)) refuseScanner("oxide-throw");
  const sourceSet = sourceField.value;
  const documentsField = ownData(sourceSet, "documents");
  if (!documentsField.missing) {
    let isArray = false;
    try {
      isArray = Array.isArray(documentsField.value);
    } catch {
      refuseScanner("oxide-throw");
    }
    if (isArray) {
      for (const document of ownArray(documentsField.value)) {
        if (isRecord(document) && hasReachableKey(document, FILE_KEY)) refuseFilesystemScan();
      }
    }
  }
  const safelistField = ownData(sourceSet, "inlineSafelist");
  if (!safelistField.missing) {
    let isArray = false;
    try {
      isArray = Array.isArray(safelistField.value);
    } catch {
      refuseScanner("oxide-throw");
    }
    if (isArray) {
      for (const token of ownArray(safelistField.value)) {
        if (typeof token !== "string" || token.length === 0) refuseScanner("oxide-throw");
      }
    }
  }
  return sourceSet as SourceSetInput;
}

export function discoverProjectCandidates(
  input: unknown,
  scanSeam?: OxideScanSeam,
  scannerFactory?: () => OxideScannerPort,
): ProjectCandidateDiscovery {
  const sourceSet = closeDiscoverInput(input);
  const expanded = expandSourceSet(sourceSet);
  if (!expanded.ok) throw new SourceSetError(expanded.diagnostic);
  underLimitEnvelope({
    globMatches: expanded.matched.length,
    candidateCount: 0,
    candidateBytes: 0,
  });

  let scanner = createVirtualScanner(scannerFactory);
  let scanned = false;
  const collected: string[] = [];
  const oxideSites: OxideSite[] = [];
  const moduleTokens: { readonly logicalPath: string; readonly tokens: readonly string[] }[] = [];
  const fixed: string[] = [...expanded.inlineSafelist];
  try {
    for (const document of expanded.matched) {
      documentScanObserver?.();
      const changed = virtualChangedContent(document);
      // One scanner per document: Oxide's `scanFiles` answers only candidates its scanner has not
      // seen, so a shared scanner would not give each document its own candidates.
      if (scanned) scanner = createVirtualScanner(scannerFactory);
      scanned = true;
      const answered =
        scanSeam === undefined ? scanner.scanFiles([changed]) : scanSeam.scanFiles(changed);
      const positions =
        scanSeam === undefined
          ? scanner.getCandidatesWithPositions(changed)
          : scanSeam.getCandidatesWithPositions(changed);
      assertNoScannerFilesystemInputs(scanner);
      const tokens = closeScanTokens(answered);
      collected.push(...tokens);
      if (document.kind === "project-module")
        moduleTokens.push(Object.freeze({ logicalPath: document.logicalPath, tokens }));
      else fixed.push(...tokens);
      for (const site of closeOxideSites(positions, document.logicalPath)) {
        oxideSites.push(site);
      }
    }
  } catch (error) {
    if (error instanceof OxideScannerError) throw error;
    return refuseScanner("oxide-throw");
  }
  // Scanner documents and the inline safelist come from the CSS closure, not from a module.
  const fixedTokens = Object.freeze(
    [...new Set(fixed.filter((token) => token.length > 0))].sort(canonicalBytewiseCompare),
  );

  collected.push(...expanded.inlineSafelist);
  const tokens = Object.freeze(
    [...new Set(collected.filter((token) => token.length > 0))].sort(canonicalBytewiseCompare),
  );
  let candidateBytes = 0;
  for (const token of tokens) {
    const size = tokenUtf8Bytes(token);
    if (size > candidateBytes) candidateBytes = size;
  }
  underLimitEnvelope({
    globMatches: expanded.matched.length,
    candidateCount: tokens.length,
    candidateBytes,
  });
  return {
    candidateSetId: projectCandidateSetIdOf(tokens),
    tokens,
    oxideSites: Object.freeze(oxideSites),
    sourceMatchSet: expanded.sourceMatchSet,
    moduleTokens: Object.freeze(moduleTokens),
    fixedTokens,
  };
}
