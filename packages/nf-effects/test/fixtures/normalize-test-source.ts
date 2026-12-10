import { normalizeSource } from "@karst/nf-transform/normalize-source";
import type { NormNode } from "@karst/nf-core";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function importedLocals(source: string): ReadonlySet<string> {
  const locals = new Set<string>();
  const imports = /\bimport\s+(?:type\s+)?([\s\S]*?)\s+from\s+["'][^"']+["']/g;
  for (const match of source.matchAll(imports)) {
    const clause = match[1]!.trim();
    if (clause.startsWith("{")) {
      for (const part of clause.slice(1, clause.lastIndexOf("}")).split(",")) {
        const pieces = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/);
        const local = pieces.at(-1)?.trim();
        if (local !== undefined && IDENTIFIER.test(local)) locals.add(local);
      }
    } else if (clause.startsWith("*")) {
      const local = clause.match(/\bas\s+([A-Za-z_$][A-Za-z0-9_$]*)/)?.[1];
      if (local !== undefined) locals.add(local);
    } else {
      const local = clause.split(",", 1)[0]!.trim();
      if (IDENTIFIER.test(local)) locals.add(local);
    }
  }
  return locals;
}

function topLevelLocals(source: string): ReadonlySet<string> {
  const locals = new Set<string>();
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[{}]|[A-Za-z_$][A-Za-z0-9_$]*/g;
  let depth = 0;
  let declaration = false;
  for (const match of source.matchAll(token)) {
    const value = match[0]!;
    if (value.startsWith("//") || value.startsWith("/*") || value.startsWith('"') || value.startsWith("'") || value.startsWith("`")) continue;
    if (value === "{") {
      depth += 1;
      continue;
    }
    if (value === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && (value === "const" || value === "let" || value === "var" || value === "function" || value === "class")) {
      declaration = true;
      continue;
    }
    if (declaration && depth === 0 && IDENTIFIER.test(value)) {
      locals.add(value);
      declaration = false;
    }
  }
  return locals;
}

function referencedIdentifiers(
  source: string,
  candidates: ReadonlySet<string>,
): ReadonlySet<string> {
  const identifiers = new Set<string>();
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[A-Za-z_$][A-Za-z0-9_$]*/g;
  for (const match of source.matchAll(token)) {
    const value = match[0]!;
    if (
      value.startsWith("//") ||
      value.startsWith("/*") ||
      value.startsWith('"') ||
      value.startsWith("'") ||
      value.startsWith("`")
    ) continue;
    if (candidates.has(value)) identifiers.add(value);
  }
  return identifiers;
}

/**
 * Declare abstract fixture values in the source without granting them an
 * effect authority. The analyzer receives those authorities separately in
 * its test options; this import only satisfies NF's source provenance check.
 */
export function withSyntheticForeignImports(
  source: string,
  names: readonly string[],
): string {
  const candidates = new Set(names.filter((name) => IDENTIFIER.test(name)));
  const referenced = referencedIdentifiers(source, candidates);
  if (referenced.size === 0) return source;
  const bound = new Set([...importedLocals(source), ...topLevelLocals(source)]);
  const missing = [...candidates].filter((name) => referenced.has(name) && !bound.has(name));
  if (missing.length === 0) return source;
  const imports = missing.map((name) =>
    `import { ${name} } from "effects-test-foreign";`
  ).join("\n");
  return `${imports}\n${source}`;
}

export async function normalizeTestSource(
  source: string,
  syntheticForeignLocals: readonly string[] = [],
): Promise<NormNode> {
  return normalizeSource(withSyntheticForeignImports(source, syntheticForeignLocals), { catalogRecords: NO_CATALOG_RECORDS_V1 });
}
