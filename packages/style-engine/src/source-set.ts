/**
 * Frozen logical source-set expansion for the virtual Oxide adapter.
 * Globs match injected portable paths only; the host filesystem is never consulted.
 */
import { canonicalBytewiseCompare, isPortableLogicalPath } from "@karst/nf-transform";

import type { StyleRefusalDiagnostic } from "./model";
import { parseCssGraph, type CssNode } from "./css-graph";

export interface FrozenDocument {
  readonly logicalPath: string;
  readonly kind: "project-module" | "scanner-document";
  readonly extension: string;
  readonly content: string;
}

export function frozenDocumentExtension(
  document: Pick<FrozenDocument, "logicalPath" | "kind">,
): string {
  if (document.kind === "project-module") return "tsx";
  const slash = document.logicalPath.lastIndexOf("/");
  const base = slash < 0 ? document.logicalPath : document.logicalPath.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 || dot === base.length - 1 ? "tsx" : base.slice(dot + 1);
}

export function projectFrozenScannerDocument(source: {
  readonly logicalPath: string;
  readonly bytes: Uint8Array;
}): FrozenDocument {
  const document = {
    logicalPath: source.logicalPath,
    kind: "scanner-document" as const,
  };
  return Object.freeze({
    ...document,
    extension: frozenDocumentExtension(document),
    content: new TextDecoder().decode(source.bytes),
  });
}

export interface SourceSetInput {
  readonly documents: readonly FrozenDocument[];
  readonly sourceNone: boolean;
  readonly includeGlobs: readonly string[];
  readonly excludeGlobs: readonly string[];
  readonly inlineSafelist: readonly string[];
}

export interface ReachableCssSource {
  readonly logicalPath: string;
  readonly source: string | Uint8Array;
}

export type SourceSetDerivationResult<TDiagnostic = StyleRefusalDiagnostic> =
  | { readonly ok: true; readonly value: SourceSetInput }
  | { readonly ok: false; readonly diagnostics: readonly TDiagnostic[] };

export interface SourceSetDiagnostic {
  readonly code: "KST_STYLE_SOURCE_OUTSIDE_GRAPH";
  readonly fault: "user";
  readonly repair: {
    readonly id: "author-style-dependency";
    readonly params: { readonly logicalPath: string };
  };
}

export type SourceSetResult =
  | {
      readonly ok: true;
      readonly matched: readonly FrozenDocument[];
      readonly sourceMatchSet: readonly string[];
      readonly inlineSafelist: readonly string[];
    }
  | { readonly ok: false; readonly diagnostic: SourceSetDiagnostic };

export class SourceSetError extends Error {
  readonly code = "KST_STYLE_SOURCE_OUTSIDE_GRAPH" as const;
  readonly fault = "user" as const;
  readonly repair: SourceSetDiagnostic["repair"];

  constructor(readonly diagnostic: SourceSetDiagnostic) {
    super(`KST_STYLE_SOURCE_OUTSIDE_GRAPH: ${diagnostic.repair.params.logicalPath}`);
    this.name = "SourceSetError";
    this.repair = diagnostic.repair;
  }
}

const SOURCE_SET_KEYS = new Set([
  "documents",
  "sourceNone",
  "includeGlobs",
  "excludeGlobs",
  "inlineSafelist",
]);
const DOCUMENT_KEYS = new Set(["logicalPath", "kind", "extension", "content"]);

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

function relativeSourcePattern(importer: string, pattern: string): string {
  const prefix = dirname(importer);
  const parts = prefix === "" ? [] : prefix.split("/");
  for (const part of pattern.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function isWhitespace(character: string | undefined): boolean {
  return (
    character === " " ||
    character === "\t" ||
    character === "\n" ||
    character === "\r" ||
    character === "\f"
  );
}

function skipWhitespace(input: string, start: number): number {
  let index = start;
  while (isWhitespace(input[index])) index += 1;
  return index;
}

function cssEscape(input: string, start: number): { readonly value: string; readonly end: number } {
  const next = input[start + 1];
  if (next === undefined) return { value: "", end: input.length };
  let index = start + 1;
  let hex = "";
  while (index < input.length && hex.length < 6) {
    const code = input.charCodeAt(index);
    const isHex =
      (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102);
    if (!isHex) break;
    hex += input[index]!;
    index += 1;
  }
  if (hex.length === 0) return { value: next, end: start + 2 };
  if (isWhitespace(input[index])) index += 1;
  const point = Number.parseInt(hex, 16);
  return {
    value: point === 0 || point > 0x10ffff ? "\uFFFD" : String.fromCodePoint(point),
    end: index,
  };
}

function quotedValue(
  input: string,
  start: number,
): { readonly value: string; readonly end: number } | undefined {
  const quote = input[start];
  if (quote !== '"' && quote !== "'") return undefined;
  let value = "";
  let index = start + 1;
  while (index < input.length) {
    const character = input[index]!;
    if (character === quote) return { value, end: index + 1 };
    if (character === "\\") {
      const escaped = cssEscape(input, index);
      value += escaped.value;
      index = escaped.end;
      continue;
    }
    value += character;
    index += 1;
  }
  return undefined;
}

type ParsedSourceDirective =
  | { readonly kind: "include" | "exclude"; readonly value: string }
  | { readonly kind: "inline" | "inline-exclude"; readonly values: readonly string[] };

function sourceDirective(params: string): ParsedSourceDirective | undefined {
  let index = skipWhitespace(params, 0);
  let excluded = false;
  if (params.slice(index, index + 3).toLowerCase() === "not" && isWhitespace(params[index + 3])) {
    excluded = true;
    index = skipWhitespace(params, index + 3);
  }
  if (params.slice(index, index + 6).toLowerCase() === "inline") {
    index = skipWhitespace(params, index + 6);
    if (params[index] !== "(") return undefined;
    index = skipWhitespace(params, index + 1);
    const quoted = quotedValue(params, index);
    if (quoted === undefined) return undefined;
    index = skipWhitespace(params, quoted.end);
    if (params[index] !== ")" || skipWhitespace(params, index + 1) !== params.length) {
      return undefined;
    }
    return {
      kind: excluded ? "inline-exclude" : "inline",
      values: Object.freeze(quoted.value.split(/\s+/u).filter(Boolean)),
    };
  }
  const quoted = quotedValue(params, index);
  if (quoted === undefined || skipWhitespace(params, quoted.end) !== params.length)
    return undefined;
  return { kind: excluded ? "exclude" : "include", value: quoted.value };
}

function collectSourceDirectives(
  nodes: readonly CssNode[],
  logicalPath: string,
  state: {
    sourceNone: boolean;
    readonly includeGlobs: Set<string>;
    readonly excludeGlobs: Set<string>;
    readonly inlineSafelist: Set<string>;
    readonly inlineExclusions: Set<string>;
  },
): StyleRefusalDiagnostic | undefined {
  for (const node of nodes) {
    if (node.kind === "import" || node.kind === "reference") {
      for (const modifier of node.modifiers) {
        if (modifier.kind !== "source") continue;
        if (modifier.value.type === "none") state.sourceNone = true;
        else state.includeGlobs.add(relativeSourcePattern(logicalPath, modifier.value.path));
      }
      continue;
    }
    if (node.kind === "at-rule") {
      if (node.name === "source") {
        const directive = sourceDirective(node.params);
        if (directive === undefined) {
          return {
            code: "KST_STYLE_COMPILER_PIN_MISMATCH",
            fault: "system",
            category: "compiler-fault",
            message: "parsed @source directive has no admitted semantic form",
            primarySite: { path: logicalPath },
            relatedSites: [],
          };
        }
        if (directive.kind === "include") {
          state.includeGlobs.add(relativeSourcePattern(logicalPath, directive.value));
        } else if (directive.kind === "exclude") {
          state.excludeGlobs.add(relativeSourcePattern(logicalPath, directive.value));
        } else if (directive.kind === "inline") {
          for (const value of directive.values) state.inlineSafelist.add(value);
        } else if (directive.kind === "inline-exclude") {
          for (const value of directive.values) state.inlineExclusions.add(value);
        }
      }
      if (node.nodes !== undefined) {
        const nested = collectSourceDirectives(node.nodes, logicalPath, state);
        if (nested !== undefined) return nested;
      }
      continue;
    }
    if (node.kind === "rule") {
      const nested = collectSourceDirectives(node.nodes, logicalPath, state);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

/** Derive scanner authority only from parsed nodes in the reachable frozen CSS closure. */
export function deriveSourceSetFromCssClosure(input: {
  readonly cssSources: readonly ReachableCssSource[];
  readonly documents: readonly FrozenDocument[];
}): SourceSetDerivationResult {
  const state = {
    sourceNone: false,
    includeGlobs: new Set<string>(),
    excludeGlobs: new Set<string>(),
    inlineSafelist: new Set<string>(),
    inlineExclusions: new Set<string>(),
  };
  for (const source of input.cssSources) {
    const parsed = parseCssGraph(source);
    if (!parsed.ok) return { ok: false, diagnostics: parsed.diagnostics };
    const diagnostic = collectSourceDirectives(parsed.value.graph.nodes, source.logicalPath, state);
    if (diagnostic !== undefined) return { ok: false, diagnostics: [diagnostic] };
  }
  return {
    ok: true,
    value: Object.freeze({
      documents: Object.freeze([...input.documents]),
      sourceNone: state.sourceNone,
      includeGlobs: Object.freeze([...state.includeGlobs].sort(canonicalBytewiseCompare)),
      excludeGlobs: Object.freeze([...state.excludeGlobs].sort(canonicalBytewiseCompare)),
      inlineSafelist: Object.freeze(
        [...state.inlineSafelist]
          .filter((value) => !state.inlineExclusions.has(value))
          .sort(canonicalBytewiseCompare),
      ),
    }),
  };
}

function observationToken(value: unknown): string {
  return typeof value === "string" ? value : "non-string";
}

function outsideGraph(logicalPath: unknown): SourceSetDiagnostic {
  return Object.freeze({
    code: "KST_STYLE_SOURCE_OUTSIDE_GRAPH",
    fault: "user",
    repair: Object.freeze({
      id: "author-style-dependency",
      params: Object.freeze({ logicalPath: observationToken(logicalPath) }),
    }),
  });
}

function refuse(logicalPath: unknown): never {
  throw new SourceSetError(outsideGraph(logicalPath));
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
    return refuse("non-string");
  }
  if (descriptor === undefined) return { missing: true };
  if ("get" in descriptor || "set" in descriptor || !("value" in descriptor)) {
    return refuse("non-string");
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
    refuse("non-string");
  }
  if (symbols.length > 0) refuse("non-string");
  for (const name of names) {
    if (!allowed.has(name)) refuse("non-string");
  }
}

function ownArray(value: unknown, label: string): readonly unknown[] {
  let isArray = false;
  try {
    isArray = Array.isArray(value);
  } catch {
    refuse(label);
  }
  if (!isArray || value === null || typeof value !== "object") refuse(label);
  const lengthField = ownData(value, "length");
  if (
    lengthField.missing ||
    typeof lengthField.value !== "number" ||
    !Number.isSafeInteger(lengthField.value) ||
    lengthField.value < 0
  ) {
    refuse(label);
  }
  const length = lengthField.value;
  const items: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const item = ownData(value, String(index));
    if (item.missing) refuse(label);
    items.push(item.value);
  }
  return items;
}

function ownString(container: object, key: string): string {
  const owned = ownData(container, key);
  if (owned.missing || typeof owned.value !== "string") refuse("non-string");
  return owned.value;
}

function ownBoolean(container: object, key: string): boolean {
  const owned = ownData(container, key);
  if (owned.missing || typeof owned.value !== "boolean") refuse("non-string");
  return owned.value;
}

function matchGlob(logicalPath: string, glob: string): boolean {
  if (glob === logicalPath) return true;
  const escaped = glob
    .replace(/[.?+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "\0s")
    .replace(/\*\*/g, "\0d")
    .replace(/\*/g, "[^/]*")
    .replace(/\0s/g, "(?:[\\s\\S]*/)?")
    .replace(/\0d/g, "[\\s\\S]*");
  return new RegExp(`^${escaped}$`).test(logicalPath);
}

function closeDocument(value: unknown): FrozenDocument {
  if (!isRecord(value)) refuse("non-string");
  refuseUnknownOwnKeys(value, DOCUMENT_KEYS);
  const logicalPath = ownString(value, "logicalPath");
  if (!isPortableLogicalPath(logicalPath)) refuse(logicalPath);
  const kind = ownString(value, "kind");
  if (kind !== "project-module" && kind !== "scanner-document") refuse(logicalPath);
  const extension = ownString(value, "extension");
  const content = ownString(value, "content");
  return { logicalPath, kind, extension, content };
}

function closeStringList(value: unknown, label: string, nonempty: boolean): readonly string[] {
  const items = ownArray(value, label);
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== "string" || (nonempty && item.length === 0)) refuse(label);
    out.push(item);
  }
  return out;
}

function closeSourceSet(input: unknown): SourceSetInput {
  if (!isRecord(input)) refuse("non-string");
  refuseUnknownOwnKeys(input, SOURCE_SET_KEYS);
  const documentsField = ownData(input, "documents");
  if (documentsField.missing) refuse("non-string");
  const includeField = ownData(input, "includeGlobs");
  const excludeField = ownData(input, "excludeGlobs");
  const safelistField = ownData(input, "inlineSafelist");
  if (includeField.missing || excludeField.missing || safelistField.missing) {
    refuse("non-string");
  }
  const admitted: FrozenDocument[] = [];
  const seen = new Set<string>();
  for (const document of ownArray(documentsField.value, "non-string")) {
    const closed = closeDocument(document);
    if (seen.has(closed.logicalPath)) refuse(closed.logicalPath);
    seen.add(closed.logicalPath);
    admitted.push(closed);
  }
  return {
    documents: admitted,
    sourceNone: ownBoolean(input, "sourceNone"),
    includeGlobs: closeStringList(includeField.value, "non-string", true),
    excludeGlobs: closeStringList(excludeField.value, "non-string", true),
    inlineSafelist: closeStringList(safelistField.value, "non-string", true),
  };
}

function globHits(admitted: readonly FrozenDocument[], glob: string): readonly FrozenDocument[] {
  if (!isPortableLogicalPath(glob)) refuse(glob);
  const hits = admitted.filter((document) => matchGlob(document.logicalPath, glob));
  if (hits.length === 0) refuse(glob);
  return hits;
}

function expandClosed(input: SourceSetInput): SourceSetResult {
  const admitted = input.documents;
  const includePaths = new Set<string>();
  for (const glob of input.includeGlobs) {
    for (const hit of globHits(admitted, glob)) includePaths.add(hit.logicalPath);
  }
  const excludePaths = new Set<string>();
  for (const glob of input.excludeGlobs) {
    for (const hit of globHits(admitted, glob)) excludePaths.add(hit.logicalPath);
  }
  const matched = admitted.filter((document) => {
    const inDefault = input.sourceNone ? document.kind === "scanner-document" : true;
    if (!inDefault && !includePaths.has(document.logicalPath)) return false;
    return !excludePaths.has(document.logicalPath);
  });
  const sourceMatchSet = Object.freeze(
    [...new Set(matched.map((document) => document.logicalPath))].sort(canonicalBytewiseCompare),
  );
  return {
    ok: true,
    matched: Object.freeze([...matched]),
    sourceMatchSet,
    inlineSafelist: Object.freeze([...input.inlineSafelist]),
  };
}

export function expandSourceSet(input: unknown): SourceSetResult {
  try {
    return expandClosed(closeSourceSet(input));
  } catch (error) {
    if (error instanceof SourceSetError) {
      return { ok: false, diagnostic: error.diagnostic };
    }
    return { ok: false, diagnostic: outsideGraph("non-string") };
  }
}
