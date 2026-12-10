import { parseSync, types as t } from "@babel/core";
import { isProjectSpecifier } from "@karst/nf-core";
import { PUBLIC_ENVIRONMENT_READ } from "@karst/nf-core/public-environment";
import type { SlotId } from "@karst/atlas";

import {
  ClientCompileError,
  ClientHeldExportError,
  type ClientSourceMapWarningV1,
} from "./contracts";
import { applySourceMapEditsV1 } from "./source-map";

/** `import.meta.env`: the only `import.meta` form the normal form admits. */
function isImportMetaEnv(node: t.Node): node is t.MemberExpression {
  return (
    t.isMemberExpression(node) &&
    !node.computed &&
    t.isIdentifier(node.property, { name: "env" }) &&
    t.isMetaProperty(node.object) &&
    node.object.meta.name === "import" &&
    node.object.property.name === "meta"
  );
}

/** `node` without the type wrappers and parentheses a read of it can carry. */
function unwrapExpression(node: t.Node): t.Node {
  let value = node;
  while (
    t.isTSAsExpression(value) ||
    t.isTSSatisfiesExpression(value) ||
    t.isTSNonNullExpression(value) ||
    t.isTSTypeAssertion(value) ||
    t.isParenthesizedExpression(value)
  )
    value = value.expression;
  return value;
}

/** The literal text of a member key or object pattern key, or undefined for a computed one. */
function literalKey(key: t.Node, computed: boolean): string | undefined {
  if (!computed)
    return t.isIdentifier(key) ? key.name : t.isStringLiteral(key) ? key.value : undefined;
  if (t.isStringLiteral(key)) return key.value;
  if (t.isTemplateLiteral(key) && key.expressions.length === 0)
    return key.quasis[0]!.value.cooked ?? undefined;
  return undefined;
}

/**
 * The environment name `node` reads from `import.meta.env` with a literal key, if any:
 * `import.meta.env.NAME`, `import.meta.env["NAME"]` and their optional forms. A computed key names
 * nothing.
 */
function importMetaEnvReadName(node: t.Node): string | undefined {
  if (!t.isMemberExpression(node) && !t.isOptionalMemberExpression(node)) return undefined;
  if (!isImportMetaEnv(unwrapExpression(node.object))) return undefined;
  return literalKey(node.property, node.computed);
}

/** A root-relative path is a served Karst module; a vendored `http(s)` URL maps like a package. */
function isServedPath(specifier: string): boolean {
  return specifier.startsWith("/");
}

interface SourceEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly origin?: "start" | "unmapped";
}

/** Babel omits these parameter parentheses; maintain the initializer shape and its map. */
export function normalizeClientWrapperWithMap(
  code: string,
  map: unknown,
  warn?: (warning: ClientSourceMapWarningV1) => void,
): { readonly code: string; readonly map: unknown } {
  const edits: SourceEdit[] = [];
  for (const match of code.matchAll(/export default client =>/g)) {
    const start = match.index + "export default ".length;
    edits.push({ start, end: start, text: "(", origin: "unmapped" });
    edits.push({
      start: start + "client".length,
      end: start + "client".length,
      text: ")",
      origin: "unmapped",
    });
  }
  return applySourceMapEditsV1(code, map, edits, warn);
}

/**
 * Rewrite every import source to a URL. Project-relative imports are dropped
 * (one cold module owns every declaration). An unmapped bare specifier is a
 * coded specifier-phase refusal — no import map, no silent leftover. Each
 * `import.meta.env` becomes `PUBLIC_ENVIRONMENT_READ`.
 *
 * `specifiers` lists, sorted, every specifier looked up in `urls` (and `limits`): the result
 * depends on no other entry of either map. `environmentNames` lists, sorted and unique, the names
 * the code reads from `import.meta.env` with a literal key: `import.meta.env.NAME`,
 * `import.meta.env["NAME"]` (optional forms included) and the keys of
 * `const { NAME } = import.meta.env`. A computed key names nothing.
 *
 * Edits are applied in place so a specifier swap cannot reprint the module
 * and shift later lines out from under the tag-pass map.
 */
export function rewriteSpecifiers(
  code: string,
  urls: ReadonlyMap<string, string>,
  slot: SlotId,
  authoredImportTableId?: string,
  map: unknown = null,
  warn?: (warning: ClientSourceMapWarningV1) => void,
  limits?: ReadonlyMap<string, readonly string[]>,
): {
  readonly code: string;
  readonly map: unknown;
  readonly specifiers: readonly string[];
  readonly environmentNames: readonly string[];
} {
  let ast;
  try {
    ast = parseSync(code, {
      babelrc: false,
      configFile: false,
      sourceType: "module",
      filename: "rewrite.tsx",
      parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
    });
  } catch (e) {
    if (e instanceof ClientCompileError) throw e;
    throw new ClientCompileError(slot, "specifier", e instanceof Error ? e.message : String(e), e);
  }
  if (ast == null) {
    throw new ClientCompileError(slot, "specifier", "rewriteSpecifiers: parse produced no AST");
  }

  const edits: SourceEdit[] = [];
  const read = new Set<string>();
  for (const stmt of ast.program.body) {
    if (!t.isImportDeclaration(stmt)) continue;
    const spec = stmt.source.value;
    if (isProjectSpecifier(spec)) {
      if (stmt.start == null || stmt.end == null) {
        throw new ClientCompileError(slot, "specifier", "project import is missing a source span");
      }
      edits.push({ start: stmt.start, end: stmt.end, text: "" });
      continue;
    }
    if (isServedPath(spec)) continue;
    read.add(spec);
    const url = urls.get(spec);
    if (url === undefined) {
      throw new ClientCompileError(
        slot,
        "specifier",
        `unmapped bare specifier ${JSON.stringify(spec)}`,
      );
    }
    if (stmt.source.start == null || stmt.source.end == null) {
      throw new ClientCompileError(slot, "specifier", "import source is missing a source span");
    }
    const allowed = stmt.importKind === "type" ? undefined : limits?.get(spec);
    if (allowed !== undefined) {
      for (const specifier of stmt.specifiers) {
        if (t.isImportSpecifier(specifier) && specifier.importKind === "type") continue;
        // A namespace can be read by any name, so it cannot be checked.
        const name = t.isImportNamespaceSpecifier(specifier)
          ? "*"
          : t.isImportDefaultSpecifier(specifier)
            ? "default"
            : t.isIdentifier(specifier.imported)
              ? specifier.imported.name
              : specifier.imported.value;
        if (!allowed.includes(name)) throw new ClientHeldExportError(slot, spec, name, allowed);
      }
    }
    // Rewrite the source URL only. Solid-owned names
    // (including `latest`) keep their authored binding identity.
    edits.push({
      start: stmt.source.start,
      end: stmt.source.end,
      text: JSON.stringify(url),
      origin: "unmapped",
    });
  }

  const environmentNames = new Set<string>();
  const visit = (node: t.Node): void => {
    const read = importMetaEnvReadName(node);
    if (read !== undefined) environmentNames.add(read);
    else if (
      t.isVariableDeclarator(node) &&
      t.isObjectPattern(node.id) &&
      node.init != null &&
      isImportMetaEnv(unwrapExpression(node.init))
    ) {
      for (const property of node.id.properties) {
        if (!t.isObjectProperty(property)) continue;
        const key = literalKey(property.key, property.computed);
        if (key !== undefined) environmentNames.add(key);
      }
    }
    if (isImportMetaEnv(node)) {
      if (node.start == null || node.end == null) {
        throw new ClientCompileError(slot, "specifier", "import.meta.env is missing a source span");
      }
      edits.push({ start: node.start, end: node.end, text: PUBLIC_ENVIRONMENT_READ });
      return;
    }
    if (t.isCallExpression(node) && t.isImport(node.callee)) {
      if (authoredImportTableId === undefined) {
        throw new ClientCompileError(
          slot,
          "specifier",
          "dynamic import has no compiler-emitted admitted-target table",
        );
      }
      const argument = node.arguments[0];
      if (
        argument === undefined ||
        t.isSpreadElement(argument) ||
        t.isJSXNamespacedName(argument) ||
        node.start == null ||
        node.end == null ||
        argument.start == null ||
        argument.end == null
      ) {
        throw new ClientCompileError(slot, "specifier", "dynamic import is missing a source span");
      }
      const calleeEnd = node.callee.end;
      if (calleeEnd == null) {
        throw new ClientCompileError(
          slot,
          "specifier",
          "dynamic import callee is missing a source span",
        );
      }
      edits.push({
        start: node.start,
        end: calleeEnd,
        text: "_$import",
      });
      edits.push({
        start: calleeEnd,
        end: argument.start,
        text: `({ tableId: ${JSON.stringify(authoredImportTableId)}, authoredSpecifier: `,
        origin: "unmapped",
      });
      edits.push({ start: argument.end, end: node.end, text: " })", origin: "unmapped" });
      return;
    }
    const keys = t.VISITOR_KEYS[node.type] ?? [];
    for (const key of keys) {
      const child = (node as unknown as Record<string, unknown>)[key];
      if (Array.isArray(child)) {
        for (const item of child) {
          if (item !== null && typeof item === "object" && "type" in item) visit(item as t.Node);
        }
      } else if (child !== null && typeof child === "object" && "type" in child) {
        visit(child as t.Node);
      }
    }
  };
  visit(ast.program);

  const rewritten = applySourceMapEditsV1(code, map, edits, warn);
  return {
    ...normalizeClientWrapperWithMap(rewritten.code, rewritten.map, warn),
    specifiers: Object.freeze([...read].sort()),
    environmentNames: Object.freeze([...environmentNames].sort()),
  };
}
