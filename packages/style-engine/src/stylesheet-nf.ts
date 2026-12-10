import type {
  StylesheetAtRuleNF,
  StylesheetDeclarationNF,
  StylesheetNF,
  StylesheetNodeNF,
  StylesheetProvenance,
  StylesheetProvenanceEntry,
  StylesheetRuleNF,
} from "@karst/nf-transform";
import postcss from "postcss";

import type { StyleDiagnostic, StyleResult } from "./model";

const decoder = new TextDecoder();

export function stylesheetSyntaxDiagnostic(message: string): StyleDiagnostic {
  return {
    code: "KST_STYLESHEET_SYNTAX_INVALID",
    fault: "user",
    category: "stylesheet-syntax",
    message,
    primarySite: { path: "style.css" },
    relatedSites: [],
    repair: {
      id: "fix-stylesheet-syntax",
      params: { reason: message, path: "style.css" },
    },
  };
}

/** Parse the initial grammar's literal-only import form. */
export function literalImportSpecifier(params: string): string | undefined {
  const trimmed = params.trim();
  const quote = trimmed[0];
  if ((quote !== '"' && quote !== "'") || trimmed.at(-1) !== quote) return undefined;
  const specifier = trimmed.slice(1, -1);
  if (specifier.includes(quote) || specifier.includes("\\")) return undefined;
  return specifier;
}

function paramsOf(params: string): readonly string[] {
  const trimmed = canonicalCssText(params);
  return trimmed === "" ? [] : trimmed.split(/\s+/u);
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

function sourceSpan(node: postcss.Node, sourceLength: number) {
  const start = node.source?.start?.offset;
  const inclusiveEnd = node.source?.end?.offset;
  if (start === undefined || inclusiveEnd === undefined) return undefined;
  return { start, end: Math.min(sourceLength, inclusiveEnd + 1) };
}

function normalizeNode(
  node: postcss.ChildNode,
  nodePath: readonly number[],
  sourceLength: number,
  entries: StylesheetProvenanceEntry[],
): StylesheetNodeNF | undefined {
  if (node.type === "comment") return undefined;

  const span = sourceSpan(node, sourceLength);
  if (span !== undefined) entries.push({ nodePath, sourceSpan: span });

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
      nodes: normalizeChildren(node.nodes, nodePath, sourceLength, entries),
    };
  }

  if (node.type === "atrule") {
    const name = node.name.toLowerCase();
    const specifier = name === "import" ? literalImportSpecifier(node.params) : undefined;
    if (specifier !== undefined && node.nodes === undefined) {
      return { kind: "import", specifier };
    }
    const normalized: StylesheetAtRuleNF = {
      kind: "at-rule",
      name,
      params: paramsOf(node.params),
      ...(node.nodes === undefined
        ? {}
        : { nodes: normalizeChildren(node.nodes, nodePath, sourceLength, entries) }),
    };
    return normalized;
  }

  return undefined;
}

function normalizeChildren(
  nodes: readonly postcss.ChildNode[],
  parentPath: readonly number[],
  sourceLength: number,
  entries: StylesheetProvenanceEntry[],
): readonly StylesheetNodeNF[] {
  const normalized: StylesheetNodeNF[] = [];
  for (const node of nodes) {
    const value = normalizeNode(node, [...parentPath, normalized.length], sourceLength, entries);
    if (value !== undefined) normalized.push(value);
  }
  return normalized;
}

export function normalizeStylesheetSyntax(
  input: string | Uint8Array,
): StyleResult<{ readonly nf: StylesheetNF; readonly provenance: StylesheetProvenance }> {
  const source = typeof input === "string" ? input : decoder.decode(input);
  let root: postcss.Root;
  try {
    root = postcss.parse(source, { from: undefined });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, diagnostics: [stylesheetSyntaxDiagnostic(message)] };
  }

  const entries: StylesheetProvenanceEntry[] = [];
  const nf: StylesheetNF = {
    version: "stylesheet-nf-v1",
    nodes: normalizeChildren(root.nodes, [], source.length, entries),
  };
  return {
    ok: true,
    value: {
      nf,
      provenance: { sourceLength: source.length, entries },
    },
    warnings: [],
  };
}

function appendNode(container: postcss.Container, node: StylesheetNodeNF): void {
  if (node.kind === "import") {
    container.append(postcss.atRule({ name: "import", params: JSON.stringify(node.specifier) }));
    return;
  }
  if (node.kind === "declaration") {
    const declaration: StylesheetDeclarationNF = node;
    container.append(
      postcss.decl({
        prop: declaration.property,
        value: declaration.value,
        important: declaration.important,
      }),
    );
    return;
  }
  if (node.kind === "rule") {
    const ruleNode: StylesheetRuleNF = node;
    const rule = postcss.rule({ selector: ruleNode.selector });
    for (const child of ruleNode.nodes) appendNode(rule, child);
    container.append(rule);
    return;
  }

  const atRuleNode: StylesheetAtRuleNF = node;
  const atRule = postcss.atRule({ name: atRuleNode.name, params: atRuleNode.params.join(" ") });
  if (atRuleNode.nodes !== undefined) {
    for (const child of atRuleNode.nodes) appendNode(atRule, child);
    if (atRuleNode.nodes.length === 0) atRule.nodes = [];
  }
  container.append(atRule);
}

export function printStylesheetNF(nf: StylesheetNF): string {
  const root = postcss.root();
  for (const node of nf.nodes) appendNode(root, node);
  return root.toString();
}

const THEME_MODIFIERS = new Set(["default", "inline", "reference", "static"]);

function syntaxRefusal(message: string): StyleResult<never> {
  return { ok: false, diagnostics: [stylesheetSyntaxDiagnostic(message)] };
}

/** The authored top-level grammar after the shared import policy has admitted the prefix. */
export function validateRestrictedStylesheetNF(nf: StylesheetNF): StyleResult<undefined> {
  for (const node of nf.nodes.slice(2)) {
    if (node.kind !== "at-rule" || node.name !== "theme" || node.nodes === undefined) {
      const construct = node.kind === "at-rule" ? `@${node.name}` : node.kind;
      return syntaxRefusal(`non-admitted top-level stylesheet construct: ${construct}`);
    }

    const seen = new Set<string>();
    for (const modifier of node.params) {
      if (!THEME_MODIFIERS.has(modifier)) {
        return syntaxRefusal(`non-admitted @theme modifier: ${modifier}`);
      }
      if (seen.has(modifier)) {
        return syntaxRefusal(`duplicate @theme modifier: ${modifier}`);
      }
      seen.add(modifier);
    }
  }
  return { ok: true, value: undefined, warnings: [] };
}
