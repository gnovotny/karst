/** CSS syntax graph and exact-current authored span mapping. */
import { hashCanonicalId } from "@karst/crypto";
import type { CanonicalId } from "@karst/crypto";
import { isPortableLogicalPath } from "@karst/nf-transform";
import postcss from "postcss";

import type { StyleRefusalDiagnostic, StyleResult } from "./model";

const utf8 = new TextEncoder();
const utf8Fatal = new TextDecoder("utf-8", { fatal: true });

export const CSS_GRAPH_VERSION = "css-graph-v1" as const;
export const CSS_SPAN_MAP_VERSION = "css-span-map-v1" as const;

const GRAPH_ID_DOMAIN = "css-graph-v1";
const DEFAULT_LOGICAL_PATH = "style.css";

export type CssGraphId = CanonicalId<"b3:"> & {
  readonly brand: "css-graph";
};

export interface CssGraph {
  readonly version: typeof CSS_GRAPH_VERSION;
  readonly nodes: readonly CssNode[];
}

export type CssNode = CssImportNode | CssAtRuleNode | CssRuleNode | CssDeclarationNode;

export interface CssImportNode {
  readonly kind: "import" | "reference";
  readonly specifier: string;
  readonly specifierForm: "string" | "url";
  readonly modifiers: readonly CssImportModifier[];
}

export type CssImportModifier =
  | { readonly kind: "layer"; readonly name?: string }
  | {
      readonly kind: "source";
      readonly value: { readonly type: "none" } | { readonly type: "path"; readonly path: string };
    }
  | { readonly kind: "theme"; readonly value: string }
  | { readonly kind: "prefix"; readonly value: string }
  | { readonly kind: "important"; readonly value?: string }
  | { readonly kind: "supports"; readonly query: string }
  | { readonly kind: "media"; readonly query: string }
  | { readonly kind: "raw"; readonly text: string };

export interface CssAtRuleNode {
  readonly kind: "at-rule";
  readonly name: string;
  readonly params: string;
  readonly nodes?: readonly CssNode[];
}

export interface CssRuleNode {
  readonly kind: "rule";
  readonly selector: string;
  readonly nodes: readonly CssNode[];
}

export interface CssDeclarationNode {
  readonly kind: "declaration";
  readonly property: string;
  readonly value: string;
  readonly important: boolean;
}

function retainedThemeParams(params: string): string {
  const modifiers = params.trim().split(/\s+/u).filter(Boolean);
  if (modifiers.includes("reference") || modifiers.includes("static")) return params;
  return [...modifiers, "static"].join(" ");
}

function retainThemeNodes(nodes: readonly CssNode[]): readonly CssNode[] {
  return Object.freeze(
    nodes.map((node): CssNode => {
      if (node.kind === "at-rule") {
        return Object.freeze({
          ...node,
          ...(node.name === "theme" ? { params: retainedThemeParams(node.params) } : {}),
          ...(node.nodes === undefined ? {} : { nodes: retainThemeNodes(node.nodes) }),
        });
      }
      if (node.kind === "rule") {
        return Object.freeze({ ...node, nodes: retainThemeNodes(node.nodes) });
      }
      return node;
    }),
  );
}

/** Keep authored theme declarations needed by pregenerated catalog utilities. */
export function retainThemeDeclarations(graph: CssGraph): CssGraph {
  return Object.freeze({
    version: graph.version,
    nodes: retainThemeNodes(graph.nodes),
  });
}

export interface CssByteSpan {
  readonly start: number;
  readonly end: number;
}

export interface CssSpanEntry {
  readonly nodePath: readonly number[];
  readonly authored: CssByteSpan;
  readonly canonical: CssByteSpan;
}

export interface CssSpanMap {
  readonly version: typeof CSS_SPAN_MAP_VERSION;
  readonly logicalPath: string;
  readonly authoredUtf8ByteLength: number;
  readonly canonicalUtf8ByteLength: number;
  readonly entries: readonly CssSpanEntry[];
}

interface AuthoredEntry {
  readonly nodePath: readonly number[];
  readonly authored: CssByteSpan;
}

export type CssGraphErrorReason =
  | "invalid-structure"
  | "invalid-text"
  | "invalid-span"
  | "invalid-kind"
  | "missing-canonical-path"
  | "canonical-reparse-failed";

export type CssGraphErrorComponent = "css-graph" | "css-span-map";
export type CssGraphErrorPhase = "compile-input" | "evidence";

function phaseFor(component: CssGraphErrorComponent): CssGraphErrorPhase {
  return component === "css-span-map" ? "evidence" : "compile-input";
}

export class CssGraphError extends Error {
  readonly code = "KST_STYLE_TRANSFER_INVARIANT_BROKEN" as const;
  readonly fault = "system" as const;
  readonly repair: {
    readonly id: "report-system-fault";
    readonly params: {
      readonly component: CssGraphErrorComponent;
      readonly phase: CssGraphErrorPhase;
    };
  };

  constructor(
    readonly reason: CssGraphErrorReason,
    component: CssGraphErrorComponent,
    readonly field?: string,
  ) {
    super(`KST_STYLE_TRANSFER_INVARIANT_BROKEN: ${reason}`);
    this.name = "CssGraphError";
    this.repair = {
      id: "report-system-fault",
      params: { component, phase: phaseFor(component) },
    };
  }
}

function refuseGraph(reason: CssGraphErrorReason, field?: string): never {
  throw new CssGraphError(reason, "css-graph", field);
}

function refuseMap(reason: CssGraphErrorReason, field?: string): never {
  throw new CssGraphError(reason, "css-span-map", field);
}

function systemRefusal(error: CssGraphError, path: string): StyleResult<never> {
  return {
    ok: false,
    diagnostics: [
      {
        code: "KST_STYLE_TRANSFER_INVARIANT_BROKEN",
        fault: "system",
        category: "transfer-coherence",
        message: error.message,
        primarySite: { path },
        relatedSites: [],
        repair: error.repair,
      },
    ],
  };
}

function isRecord(value: unknown): value is object {
  try {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isUint8Array(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array;
}

function ownData(
  container: object,
  key: string,
  component: CssGraphErrorComponent,
  field: string,
): { readonly missing: true } | { readonly missing: false; readonly value: unknown } {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(container, key);
  } catch {
    throw new CssGraphError("invalid-structure", component, field);
  }
  if (descriptor === undefined) return { missing: true };
  if ("get" in descriptor || "set" in descriptor || !("value" in descriptor)) {
    throw new CssGraphError("invalid-structure", component, field);
  }
  return { missing: false, value: descriptor.value };
}

function ownArray(
  value: unknown,
  component: CssGraphErrorComponent,
  field: string,
): readonly unknown[] {
  let isArray = false;
  try {
    isArray = Array.isArray(value);
  } catch {
    throw new CssGraphError("invalid-structure", component, field);
  }
  if (!isArray || value === null || typeof value !== "object") {
    throw new CssGraphError("invalid-structure", component, field);
  }
  const lengthField = ownData(value, "length", component, `${field}.length`);
  if (lengthField.missing || !isNonNegativeSafeInteger(lengthField.value)) {
    throw new CssGraphError("invalid-structure", component, `${field}.length`);
  }
  const length = lengthField.value;
  const items: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const item = ownData(value, String(index), component, `${field}[${index}]`);
    if (item.missing) throw new CssGraphError("invalid-structure", component, `${field}[${index}]`);
    items.push(item.value);
  }
  return items;
}

function ownString(
  container: object,
  key: string,
  component: CssGraphErrorComponent,
  field: string,
): string {
  const owned = ownData(container, key, component, field);
  if (owned.missing || typeof owned.value !== "string") {
    throw new CssGraphError("invalid-text", component, field);
  }
  return owned.value;
}

function ownOptionalString(
  container: object,
  key: string,
  component: CssGraphErrorComponent,
  field: string,
): string | undefined {
  const owned = ownData(container, key, component, field);
  if (owned.missing) return undefined;
  if (typeof owned.value !== "string") {
    throw new CssGraphError("invalid-text", component, field);
  }
  return owned.value;
}

function ownBoolean(
  container: object,
  key: string,
  component: CssGraphErrorComponent,
  field: string,
): boolean {
  const owned = ownData(container, key, component, field);
  if (owned.missing || typeof owned.value !== "boolean") {
    throw new CssGraphError("invalid-structure", component, field);
  }
  return owned.value;
}

function ownSpan(value: unknown, field: string): CssByteSpan {
  if (!isRecord(value)) refuseMap("invalid-span", field);
  const start = ownData(value, "start", "css-span-map", `${field}.start`);
  const end = ownData(value, "end", "css-span-map", `${field}.end`);
  if (
    start.missing ||
    end.missing ||
    !isNonNegativeSafeInteger(start.value) ||
    !isNonNegativeSafeInteger(end.value) ||
    end.value < start.value
  ) {
    refuseMap("invalid-span", field);
  }
  return { start: start.value, end: end.value };
}

function ownNodePath(value: unknown, field: string): readonly number[] {
  const items = ownArray(value, "css-span-map", field);
  const path: number[] = [];
  for (const item of items) {
    if (!isNonNegativeSafeInteger(item)) refuseMap("invalid-structure", field);
    path.push(item);
  }
  return path;
}

function ownModifier(value: unknown, field: string): CssImportModifier {
  if (!isRecord(value)) refuseGraph("invalid-structure", field);
  const kind = ownString(value, "kind", "css-graph", `${field}.kind`);
  switch (kind) {
    case "layer": {
      const name = ownOptionalString(value, "name", "css-graph", `${field}.name`);
      return name === undefined ? { kind: "layer" } : { kind: "layer", name };
    }
    case "source": {
      const inner = ownData(value, "value", "css-graph", `${field}.value`);
      if (inner.missing || !isRecord(inner.value))
        refuseGraph("invalid-structure", `${field}.value`);
      const type = ownString(inner.value, "type", "css-graph", `${field}.value.type`);
      if (type === "none") return { kind: "source", value: { type: "none" } };
      if (type === "path") {
        return {
          kind: "source",
          value: {
            type: "path",
            path: ownString(inner.value, "path", "css-graph", `${field}.value.path`),
          },
        };
      }
      refuseGraph("invalid-kind", `${field}.value.type`);
    }
    case "theme":
      return { kind: "theme", value: ownString(value, "value", "css-graph", `${field}.value`) };
    case "prefix":
      return { kind: "prefix", value: ownString(value, "value", "css-graph", `${field}.value`) };
    case "important": {
      const importantValue = ownOptionalString(value, "value", "css-graph", `${field}.value`);
      return importantValue === undefined
        ? { kind: "important" }
        : { kind: "important", value: importantValue };
    }
    case "supports":
      return { kind: "supports", query: ownString(value, "query", "css-graph", `${field}.query`) };
    case "media":
      return { kind: "media", query: ownString(value, "query", "css-graph", `${field}.query`) };
    case "raw":
      return { kind: "raw", text: ownString(value, "text", "css-graph", `${field}.text`) };
    default:
      refuseGraph("invalid-kind", `${field}.kind`);
  }
}

function ownNode(value: unknown, field: string): CssNode {
  if (!isRecord(value)) refuseGraph("invalid-structure", field);
  const kind = ownString(value, "kind", "css-graph", `${field}.kind`);
  if (kind === "import" || kind === "reference") {
    const specifierForm = ownString(value, "specifierForm", "css-graph", `${field}.specifierForm`);
    if (specifierForm !== "string" && specifierForm !== "url") {
      refuseGraph("invalid-kind", `${field}.specifierForm`);
    }
    const modifiersField = ownData(value, "modifiers", "css-graph", `${field}.modifiers`);
    if (modifiersField.missing) refuseGraph("invalid-structure", `${field}.modifiers`);
    return {
      kind,
      specifier: ownString(value, "specifier", "css-graph", `${field}.specifier`),
      specifierForm,
      modifiers: ownArray(modifiersField.value, "css-graph", `${field}.modifiers`).map(
        (modifier, index) => ownModifier(modifier, `${field}.modifiers[${index}]`),
      ),
    };
  }
  if (kind === "declaration") {
    return {
      kind: "declaration",
      property: ownString(value, "property", "css-graph", `${field}.property`),
      value: ownString(value, "value", "css-graph", `${field}.value`),
      important: ownBoolean(value, "important", "css-graph", `${field}.important`),
    };
  }
  if (kind === "rule") {
    const nodesField = ownData(value, "nodes", "css-graph", `${field}.nodes`);
    if (nodesField.missing) refuseGraph("invalid-structure", `${field}.nodes`);
    return {
      kind: "rule",
      selector: ownString(value, "selector", "css-graph", `${field}.selector`),
      nodes: ownArray(nodesField.value, "css-graph", `${field}.nodes`).map((child, index) =>
        ownNode(child, `${field}.nodes[${index}]`),
      ),
    };
  }
  if (kind === "at-rule") {
    const nodesField = ownData(value, "nodes", "css-graph", `${field}.nodes`);
    const converted: CssAtRuleNode = {
      kind: "at-rule",
      name: ownString(value, "name", "css-graph", `${field}.name`),
      params: ownString(value, "params", "css-graph", `${field}.params`),
    };
    if (nodesField.missing) return converted;
    return {
      ...converted,
      nodes: ownArray(nodesField.value, "css-graph", `${field}.nodes`).map((child, index) =>
        ownNode(child, `${field}.nodes[${index}]`),
      ),
    };
  }
  refuseGraph("invalid-kind", `${field}.kind`);
}

function ownGraph(value: unknown): CssGraph {
  if (!isRecord(value)) refuseGraph("invalid-structure", "input");
  const version = ownString(value, "version", "css-graph", "version");
  if (version !== CSS_GRAPH_VERSION) refuseGraph("invalid-text", "version");
  const nodesField = ownData(value, "nodes", "css-graph", "nodes");
  if (nodesField.missing) refuseGraph("invalid-structure", "nodes");
  return {
    version: CSS_GRAPH_VERSION,
    nodes: ownArray(nodesField.value, "css-graph", "nodes").map((node, index) =>
      ownNode(node, `nodes[${index}]`),
    ),
  };
}

function ownSpanMap(value: unknown): CssSpanMap {
  if (!isRecord(value)) refuseMap("invalid-structure", "input");
  const version = ownString(value, "version", "css-span-map", "version");
  if (version !== CSS_SPAN_MAP_VERSION) refuseMap("invalid-text", "version");
  const authoredUtf8ByteLength = ownData(
    value,
    "authoredUtf8ByteLength",
    "css-span-map",
    "authoredUtf8ByteLength",
  );
  const canonicalUtf8ByteLength = ownData(
    value,
    "canonicalUtf8ByteLength",
    "css-span-map",
    "canonicalUtf8ByteLength",
  );
  if (
    authoredUtf8ByteLength.missing ||
    canonicalUtf8ByteLength.missing ||
    !isNonNegativeSafeInteger(authoredUtf8ByteLength.value) ||
    !isNonNegativeSafeInteger(canonicalUtf8ByteLength.value)
  ) {
    refuseMap("invalid-span", "byteLength");
  }
  const entriesField = ownData(value, "entries", "css-span-map", "entries");
  if (entriesField.missing) refuseMap("invalid-structure", "entries");
  const logicalPath = ownString(value, "logicalPath", "css-span-map", "logicalPath");
  if (!isPortableLogicalPath(logicalPath)) refuseMap("invalid-text", "logicalPath");
  return {
    version: CSS_SPAN_MAP_VERSION,
    logicalPath,
    authoredUtf8ByteLength: authoredUtf8ByteLength.value,
    canonicalUtf8ByteLength: canonicalUtf8ByteLength.value,
    entries: ownArray(entriesField.value, "css-span-map", "entries").map((entry, index) => {
      if (!isRecord(entry)) refuseMap("invalid-structure", `entries[${index}]`);
      const authored = ownData(entry, "authored", "css-span-map", `entries[${index}].authored`);
      const canonical = ownData(entry, "canonical", "css-span-map", `entries[${index}].canonical`);
      const nodePath = ownData(entry, "nodePath", "css-span-map", `entries[${index}].nodePath`);
      if (authored.missing || canonical.missing || nodePath.missing) {
        refuseMap("invalid-structure", `entries[${index}]`);
      }
      return {
        nodePath: ownNodePath(nodePath.value, `entries[${index}].nodePath`),
        authored: ownSpan(authored.value, `entries[${index}].authored`),
        canonical: ownSpan(canonical.value, `entries[${index}].canonical`),
      };
    }),
  };
}

function ownParseInput(input: unknown): {
  readonly source: string | Uint8Array;
  readonly logicalPath: string;
} {
  if (!isRecord(input)) refuseGraph("invalid-structure", "input");
  const sourceField = ownData(input, "source", "css-graph", "source");
  if (sourceField.missing) refuseGraph("invalid-structure", "source");
  const source = sourceField.value;
  if (typeof source !== "string" && !isUint8Array(source)) {
    refuseGraph("invalid-text", "source");
  }
  const pathField = ownData(input, "logicalPath", "css-graph", "logicalPath");
  if (pathField.missing) return { source, logicalPath: DEFAULT_LOGICAL_PATH };
  if (typeof pathField.value !== "string" || !isPortableLogicalPath(pathField.value)) {
    refuseGraph("invalid-text", "logicalPath");
  }
  return { source, logicalPath: pathField.value };
}

function syntaxDiagnostic(message: string, path: string): StyleRefusalDiagnostic {
  return {
    code: "KST_STYLESHEET_SYNTAX_INVALID",
    fault: "user",
    category: "stylesheet-syntax",
    message,
    primarySite: { path },
    relatedSites: [],
    repair: {
      id: "fix-stylesheet-syntax",
      params: { reason: message, path },
    },
  };
}

function syntaxRefusal(message: string, path: string): StyleResult<never> {
  return { ok: false, diagnostics: [syntaxDiagnostic(message, path)] };
}

function canonicalCssText(value: string): string {
  let output = "";
  let quote: '"' | "'" | undefined;
  let escaped = false;
  let pendingSpace = false;
  for (let index = 0; index < value.length; index++) {
    const char = value[index]!;
    if (quote !== undefined) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      if (pendingSpace && output !== "") output += " ";
      pendingSpace = false;
      quote = char;
      output += char;
      continue;
    }
    if (char === "/" && value[index + 1] === "*") {
      const end = value.indexOf("*/", index + 2);
      index = end === -1 ? value.length : end + 1;
      pendingSpace = output !== "";
      continue;
    }
    if (/\s/u.test(char)) {
      pendingSpace = output !== "";
      continue;
    }
    if (pendingSpace) output += " ";
    pendingSpace = false;
    output += char;
  }
  return output.trim();
}

function skipWsAndComments(s: string, index: number): number {
  let i = index;
  while (i < s.length) {
    const char = s[i]!;
    if (/\s/u.test(char)) {
      i += 1;
      continue;
    }
    if (char === "/" && s[i + 1] === "*") {
      const end = s.indexOf("*/", i + 2);
      i = end === -1 ? s.length : end + 2;
      continue;
    }
    break;
  }
  return i;
}

function parseCssEscape(
  s: string,
  index: number,
): { readonly char: string; readonly end: number } | undefined {
  if (s[index] !== "\\") return undefined;
  const next = s[index + 1];
  if (next === undefined) return { char: "\\", end: index + 1 };
  if (next === "\n" || next === "\f") return { char: "", end: index + 2 };
  if (next === "\r") return { char: "", end: s[index + 2] === "\n" ? index + 3 : index + 2 };
  const hex = /^[0-9a-fA-F]{1,6}/u.exec(s.slice(index + 1));
  if (hex) {
    let end = index + 1 + hex[0].length;
    if (/\s/u.test(s[end] ?? "")) end += 1;
    const code = Number.parseInt(hex[0], 16);
    const invalid = code === 0 || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff;
    return { char: String.fromCodePoint(invalid ? 0xfffd : code), end };
  }
  return { char: next, end: index + 2 };
}

function parseQuotedString(
  s: string,
  index: number,
): { readonly value: string; readonly end: number } | undefined {
  const quote = s[index];
  if (quote !== '"' && quote !== "'") return undefined;
  let value = "";
  let i = index + 1;
  while (i < s.length) {
    const char = s[i]!;
    if (char === quote) return { value, end: i + 1 };
    if (char === "\\") {
      const escaped = parseCssEscape(s, i);
      if (escaped === undefined) return undefined;
      value += escaped.char;
      i = escaped.end;
      continue;
    }
    value += char === "\u0000" ? "\uFFFD" : char;
    i += 1;
  }
  return undefined;
}

function parseUrlFunction(
  s: string,
  index: number,
): { readonly value: string; readonly end: number } | undefined {
  if (s.slice(index, index + 4).toLowerCase() !== "url(") return undefined;
  let i = skipWsAndComments(s, index + 4);
  if (s[i] === '"' || s[i] === "'") {
    const quoted = parseQuotedString(s, i);
    if (quoted === undefined) return undefined;
    i = skipWsAndComments(s, quoted.end);
    if (s[i] !== ")") return undefined;
    return { value: quoted.value, end: i + 1 };
  }
  let value = "";
  while (i < s.length) {
    const char = s[i]!;
    if (char === ")") return { value, end: i + 1 };
    if (char === "\\") {
      const escaped = parseCssEscape(s, i);
      if (escaped === undefined) return undefined;
      value += escaped.char;
      i = escaped.end;
      continue;
    }
    if (char === '"' || char === "'" || char === "(" || /\s/u.test(char)) return undefined;
    value += char === "\u0000" ? "\uFFFD" : char;
    i += 1;
  }
  return undefined;
}

function parseIdent(
  s: string,
  index: number,
): { readonly value: string; readonly end: number } | undefined {
  let i = index;
  if (s[i] === "-") {
    i += 1;
    if (s[i] === "-") i += 1;
  }
  if (i >= s.length) return undefined;
  const start = s.charCodeAt(i);
  const isStart =
    (start >= 65 && start <= 90) || (start >= 97 && start <= 122) || start === 95 || start >= 128;
  if (!isStart) return undefined;
  i += 1;
  while (i < s.length) {
    const code = s.charCodeAt(i);
    const isCont =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 95 ||
      code === 45 ||
      code >= 128;
    if (!isCont) break;
    i += 1;
  }
  return { value: s.slice(index, i), end: i };
}

function parseParens(
  s: string,
  index: number,
): { readonly inner: string; readonly end: number } | undefined {
  if (s[index] !== "(") return undefined;
  let depth = 1;
  let i = index + 1;
  while (i < s.length) {
    const char = s[i]!;
    if (char === '"' || char === "'") {
      const quoted = parseQuotedString(s, i);
      if (quoted === undefined) return undefined;
      i = quoted.end;
      continue;
    }
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return { inner: s.slice(index + 1, i), end: i + 1 };
    }
    i += 1;
  }
  return undefined;
}

function unquoteCssValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const parsed = parseQuotedString(trimmed, 0);
    if (parsed !== undefined && parsed.end === trimmed.length) return parsed.value;
  }
  return trimmed;
}

function parseImportHead(
  params: string,
):
  | { readonly specifier: string; readonly specifierForm: "string" | "url"; readonly rest: string }
  | undefined {
  const start = skipWsAndComments(params, 0);
  const url = parseUrlFunction(params, start);
  if (url !== undefined) {
    return { specifier: url.value, specifierForm: "url", rest: params.slice(url.end) };
  }
  const quoted = parseQuotedString(params, start);
  if (quoted !== undefined) {
    return { specifier: quoted.value, specifierForm: "string", rest: params.slice(quoted.end) };
  }
  return undefined;
}

function classifyModifier(name: string, args: string | undefined): CssImportModifier | undefined {
  if (name === "layer") {
    return args === undefined ? { kind: "layer" } : { kind: "layer", name: canonicalCssText(args) };
  }
  if (name === "source") {
    if (args === undefined) return undefined;
    const inner = canonicalCssText(args);
    if (inner.toLowerCase() === "none") return { kind: "source", value: { type: "none" } };
    return { kind: "source", value: { type: "path", path: unquoteCssValue(inner) } };
  }
  if (name === "theme") {
    if (args === undefined) return undefined;
    return { kind: "theme", value: canonicalCssText(args) };
  }
  if (name === "prefix") {
    if (args === undefined) return undefined;
    return { kind: "prefix", value: canonicalCssText(args) };
  }
  if (name === "important") {
    return args === undefined
      ? { kind: "important" }
      : { kind: "important", value: canonicalCssText(args) };
  }
  if (name === "supports") {
    if (args === undefined) return undefined;
    return { kind: "supports", query: canonicalCssText(args) };
  }
  return undefined;
}

function parseModifiers(rest: string): readonly CssImportModifier[] {
  const modifiers: CssImportModifier[] = [];
  let i = 0;
  while (i < rest.length) {
    i = skipWsAndComments(rest, i);
    if (i >= rest.length) break;
    if (rest[i] === "(") {
      modifiers.push({ kind: "media", query: canonicalCssText(rest.slice(i)) });
      break;
    }
    const ident = parseIdent(rest, i);
    if (ident === undefined) {
      modifiers.push({ kind: "raw", text: canonicalCssText(rest.slice(i)) });
      break;
    }
    let after = skipWsAndComments(rest, ident.end);
    let args: string | undefined;
    if (rest[after] === "(") {
      const parens = parseParens(rest, after);
      if (parens === undefined) {
        modifiers.push({ kind: "raw", text: canonicalCssText(rest.slice(i)) });
        break;
      }
      args = parens.inner;
      after = parens.end;
    }
    const classified = classifyModifier(ident.value.toLowerCase(), args);
    if (classified !== undefined) {
      modifiers.push(classified);
      i = after;
      continue;
    }
    if (args === undefined) {
      modifiers.push({ kind: "media", query: canonicalCssText(rest.slice(i)) });
    } else {
      modifiers.push({ kind: "raw", text: canonicalCssText(rest.slice(i)) });
    }
    break;
  }
  return modifiers;
}

function printCssString(value: string): string {
  let output = '"';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code === 0) refuseGraph("invalid-text", "css-string");
    if (char === '"' || char === "\\") {
      output += `\\${char}`;
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      output += `\\${code.toString(16)} `;
      continue;
    }
    output += char;
  }
  return `${output}"`;
}

function preprocessCssInput(source: string): string {
  return source.includes("\u0000") ? source.replaceAll("\u0000", "\uFFFD") : source;
}

function printModifier(modifier: CssImportModifier): string {
  switch (modifier.kind) {
    case "layer":
      return modifier.name === undefined ? "layer" : `layer(${canonicalCssText(modifier.name)})`;
    case "source":
      return modifier.value.type === "none"
        ? "source(none)"
        : `source(${printCssString(modifier.value.path)})`;
    case "theme":
      return `theme(${canonicalCssText(modifier.value)})`;
    case "prefix":
      return `prefix(${canonicalCssText(modifier.value)})`;
    case "important":
      return modifier.value === undefined
        ? "important"
        : `important(${canonicalCssText(modifier.value)})`;
    case "supports":
      return `supports(${canonicalCssText(modifier.query)})`;
    case "media":
      return canonicalCssText(modifier.query);
    case "raw":
      return canonicalCssText(modifier.text);
    default:
      refuseGraph("invalid-kind", "modifiers.kind");
  }
}

function importParams(node: CssImportNode): string {
  const quoted = printCssString(node.specifier);
  const head = node.specifierForm === "url" ? `url(${quoted})` : quoted;
  if (node.modifiers.length === 0) return head;
  return `${head} ${node.modifiers.map(printModifier).join(" ")}`;
}

type Utf8OffsetCache = { table?: Uint32Array };

/**
 * `utf8.encode(source.slice(0, offset)).byteLength` for every UTF-16 offset, built once per
 * source. A slice ending inside a surrogate pair, like a lone surrogate, encodes as U+FFFD.
 */
export function utf8OffsetTable(source: string): Uint32Array {
  const table = new Uint32Array(source.length + 1);
  let bytes = 0;
  for (let index = 0; index < source.length; index += 1) {
    table[index] = bytes;
    const unit = source.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (
      unit >= 0xd800 &&
      unit <= 0xdbff &&
      index + 1 < source.length &&
      (source.charCodeAt(index + 1) & 0xfc00) === 0xdc00
    ) {
      table[index + 1] = bytes + 3;
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  table[source.length] = bytes;
  return table;
}

function utf16ToUtf8Offset(source: string, utf16Offset: number, cache: Utf8OffsetCache): number {
  const clamped = Math.max(0, Math.min(source.length, utf16Offset));
  cache.table ??= utf8OffsetTable(source);
  return cache.table[clamped]!;
}

function nodeAuthoredSpan(
  node: postcss.Node,
  source: string,
  cache: Utf8OffsetCache,
): CssByteSpan | undefined {
  const start = node.source?.start?.offset;
  let end = node.source?.end?.offset;
  // PostCSS gives no end to a bodiless at-rule without params that its block's `}` closes (a
  // canonical print's last `@slot`): it ends after its own text.
  if (end === undefined && start !== undefined && node.type === "atrule") {
    const atRule = node as postcss.AtRule;
    if (atRule.nodes === undefined && atRule.params === "")
      end = start + 1 + atRule.name.length + (atRule.raws.afterName ?? "").length;
  }
  if (start === undefined || end === undefined) return undefined;
  return {
    start: utf16ToUtf8Offset(source, start, cache),
    end: utf16ToUtf8Offset(source, end, cache),
  };
}

function convertNode(
  node: postcss.ChildNode,
  nodePath: readonly number[],
  source: string,
  cache: Utf8OffsetCache,
  entries: AuthoredEntry[],
): CssNode | undefined {
  if (node.type === "comment") return undefined;

  const span = nodeAuthoredSpan(node, source, cache);
  if (span !== undefined) entries.push({ nodePath, authored: span });

  if (node.type === "decl") {
    return {
      kind: "declaration",
      property: node.prop,
      value: canonicalCssText(node.value),
      important: node.important === true,
    };
  }

  if (node.type === "rule") {
    return {
      kind: "rule",
      selector: canonicalCssText(node.selector),
      nodes: convertChildren(node.nodes, nodePath, source, cache, entries),
    };
  }

  if (node.type === "atrule") {
    const name = node.name.toLowerCase();
    const isImportLike = (name === "import" || name === "reference") && node.nodes === undefined;
    const head = isImportLike ? parseImportHead(node.params) : undefined;
    if (head !== undefined) {
      return {
        kind: name === "reference" ? "reference" : "import",
        specifier: head.specifier,
        specifierForm: head.specifierForm,
        modifiers: parseModifiers(head.rest),
      };
    }
    const converted: CssAtRuleNode = {
      kind: "at-rule",
      name,
      params: canonicalCssText(node.params),
      ...(node.nodes === undefined
        ? {}
        : { nodes: convertChildren(node.nodes, nodePath, source, cache, entries) }),
    };
    return converted;
  }

  return undefined;
}

function convertChildren(
  nodes: readonly postcss.ChildNode[],
  parentPath: readonly number[],
  source: string,
  cache: Utf8OffsetCache,
  entries: AuthoredEntry[],
): readonly CssNode[] {
  const converted: CssNode[] = [];
  for (const node of nodes) {
    const value = convertNode(node, [...parentPath, converted.length], source, cache, entries);
    if (value !== undefined) converted.push(value);
  }
  return converted;
}

function parseToGraph(
  source: string,
  logicalPath: string,
): StyleResult<{ readonly graph: CssGraph; readonly entries: readonly AuthoredEntry[] }> {
  let root: postcss.Root;
  try {
    root = postcss.parse(preprocessCssInput(source), { from: undefined });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return syntaxRefusal(message, logicalPath);
  }
  const entries: AuthoredEntry[] = [];
  const graph: CssGraph = {
    version: CSS_GRAPH_VERSION,
    nodes: convertChildren(root.nodes, [], source, {}, entries),
  };
  return { ok: true, value: { graph, entries }, warnings: [] };
}

function appendNode(container: postcss.Container, node: CssNode): void {
  if (node.kind === "import" || node.kind === "reference") {
    container.append(postcss.atRule({ name: node.kind, params: importParams(node) }));
    return;
  }
  if (node.kind === "declaration") {
    container.append(
      postcss.decl({
        prop: node.property,
        value: node.value,
        important: node.important,
      }),
    );
    return;
  }
  if (node.kind === "rule") {
    const rule = postcss.rule({ selector: node.selector });
    for (const child of node.nodes) appendNode(rule, child);
    container.append(rule);
    return;
  }
  if (node.kind !== "at-rule") refuseGraph("invalid-kind", "nodes.kind");
  const atRule = postcss.atRule({ name: node.name, params: node.params });
  if (node.nodes !== undefined) {
    for (const child of node.nodes) appendNode(atRule, child);
    if (node.nodes.length === 0) atRule.nodes = [];
  }
  container.append(atRule);
}

export function printCssGraph(graph: CssGraph): string {
  try {
    const owned = ownGraph(graph);
    const root = postcss.root();
    for (const node of owned.nodes) appendNode(root, node);
    return root.toString();
  } catch (error) {
    if (error instanceof CssGraphError) throw error;
    refuseGraph("invalid-structure", "input");
  }
}

function decodeSource(source: string | Uint8Array, logicalPath: string): StyleResult<string> {
  if (typeof source === "string") return { ok: true, value: source, warnings: [] };
  try {
    return { ok: true, value: utf8Fatal.decode(source), warnings: [] };
  } catch {
    return syntaxRefusal("invalid UTF-8", logicalPath);
  }
}

function pathKey(path: readonly number[]): string {
  return path.join(".");
}

function zipSpanMap(
  logicalPath: string,
  acceptedSource: string,
  printed: string,
  authoredEntries: readonly AuthoredEntry[],
  canonicalEntries: readonly AuthoredEntry[],
): CssSpanMap {
  const canonicalByPath = new Map<string, CssByteSpan>();
  for (const entry of canonicalEntries)
    canonicalByPath.set(pathKey(entry.nodePath), entry.authored);
  return {
    version: CSS_SPAN_MAP_VERSION,
    logicalPath,
    authoredUtf8ByteLength: utf8.encode(acceptedSource).byteLength,
    canonicalUtf8ByteLength: utf8.encode(printed).byteLength,
    entries: authoredEntries.map((entry) => {
      const canonical = canonicalByPath.get(pathKey(entry.nodePath));
      if (canonical === undefined) refuseMap("missing-canonical-path", "entries");
      return {
        nodePath: entry.nodePath,
        authored: entry.authored,
        canonical,
      };
    }),
  };
}

type ParsedCssGraph = {
  readonly graph: CssGraph;
  readonly map: CssSpanMap;
  readonly acceptedSource: string;
};

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

/**
 * The result is a pure function of (logical path, source text), and one process parses the same
 * stylesheets again for every corpus build, resolution, and compile of a start or edit. Accepted
 * results are frozen and shared. The least recently used entry is evicted past the bound, so
 * superseded texts of an edited stylesheet leave; an entry holds several copies of its text.
 */
const PARSED_GRAPHS = new Map<string, StyleResult<ParsedCssGraph>>();
const PARSED_GRAPH_LIMIT = 64;

export function parseCssGraph(input: {
  readonly source: string | Uint8Array;
  readonly logicalPath?: string;
}): StyleResult<ParsedCssGraph> {
  let logicalPath = DEFAULT_LOGICAL_PATH;
  try {
    const owned = ownParseInput(input);
    logicalPath = owned.logicalPath;
    const decoded = decodeSource(owned.source, owned.logicalPath);
    if (!decoded.ok) return decoded;
    const key = `${owned.logicalPath}\0${decoded.value}`;
    const retained = PARSED_GRAPHS.get(key);
    if (retained !== undefined) {
      PARSED_GRAPHS.delete(key);
      PARSED_GRAPHS.set(key, retained);
      return retained;
    }
    const result = parseDecodedCssGraph(decoded.value, owned.logicalPath);
    if (result.ok) {
      if (PARSED_GRAPHS.size >= PARSED_GRAPH_LIMIT)
        PARSED_GRAPHS.delete(PARSED_GRAPHS.keys().next().value!);
      PARSED_GRAPHS.set(key, deepFreeze(result));
    }
    return result;
  } catch (error) {
    if (error instanceof CssGraphError) return systemRefusal(error, logicalPath);
    return systemRefusal(new CssGraphError("invalid-structure", "css-graph", "input"), logicalPath);
  }
}

function parseDecodedCssGraph(
  acceptedSource: string,
  logicalPath: string,
): StyleResult<ParsedCssGraph> {
  const parsed = parseToGraph(acceptedSource, logicalPath);
  if (!parsed.ok) return parsed;
  const printed = printCssGraph(parsed.value.graph);
  const canonical = parseToGraph(printed, logicalPath);
  if (!canonical.ok) {
    return systemRefusal(
      new CssGraphError("canonical-reparse-failed", "css-span-map"),
      logicalPath,
    );
  }
  return {
    ok: true,
    value: {
      graph: parsed.value.graph,
      map: zipSpanMap(
        logicalPath,
        acceptedSource,
        printed,
        parsed.value.entries,
        canonical.value.entries,
      ),
      acceptedSource,
    },
    warnings: [],
  };
}

function framed(strings: readonly string[]): Uint8Array {
  const encoded = strings.map((value) => utf8.encode(value));
  const byteLength = encoded.reduce((total, value) => total + 4 + value.byteLength, 0);
  const output = new Uint8Array(byteLength);
  const view = new DataView(output.buffer);
  let offset = 0;
  for (const value of encoded) {
    view.setUint32(offset, value.byteLength);
    offset += 4;
    output.set(value, offset);
    offset += value.byteLength;
  }
  return output;
}

export function cssGraphIdOf(graph: CssGraph): CssGraphId {
  try {
    return hashCanonicalId("b3:", framed([GRAPH_ID_DOMAIN, printCssGraph(graph)])) as CssGraphId;
  } catch (error) {
    if (error instanceof CssGraphError) throw error;
    refuseGraph("invalid-structure", "input");
  }
}

function pathsEqual(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function authoredSpanForNodePath(
  map: CssSpanMap,
  nodePath: readonly number[],
): CssByteSpan | undefined {
  try {
    const owned = ownSpanMap(map);
    const path = ownNodePath(nodePath, "nodePath");
    return owned.entries.find((entry) => pathsEqual(entry.nodePath, path))?.authored;
  } catch (error) {
    if (error instanceof CssGraphError) throw error;
    refuseMap("invalid-structure", "input");
  }
}
