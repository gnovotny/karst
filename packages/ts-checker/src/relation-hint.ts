/**
 * Hints on type errors that use a relationship key like a stored field. Works only on rows the
 * checker already produced; syntax only.
 *
 * - An operator in a relationship filter, `where: { class: { equals: id } }`: `class` filters on the
 *   linked record's fields, so the checker reports `'equals' does not exist in type
 *   'Where<"classes">'`. The fix filters the stored key, `classId: { equals: id }`.
 * - A linked record's field selected directly, `select: { volunteer: { name: true } }`: the
 *   checker reports `'name' does not exist in type '{ select?: Select<"volunteer"> …'`. The fix
 *   nests it, `volunteer: { select: { name: true } }`.
 */
import ts from "@typescript/typescript6";
import type { VerdictDiagnostic } from "./verdict";

/** An operator key in a linked collection's Where: `'equals' does not exist in type 'Where<"classes">'`. */
const OPERATOR_IN_WHERE = /'([a-z_]+)' does not exist in type 'Where<"([^"]+)">'/u;
/** A field key in a relationship's selection: `'name' does not exist in type '{ select?: Select<"volunteer"> …`. */
const FIELD_IN_RELATION_SELECT = /'([^']+)' does not exist in type '\{ select\?: Select<"[^"]+">/u;
/** The condition operators of `Where` (`@karst/db` collection-authoring). */
const OPERATORS: ReadonlySet<string> = new Set([
  "equals",
  "not_equals",
  "in",
  "not_in",
  "exists",
  "greater_than",
  "greater_than_equal",
  "less_than",
  "less_than_equal",
  "contains",
  "like",
  "not_like",
  "days",
  "includes",
  "includes_any",
  "months",
]);

/** Prepend the relationship hint to each matching row; every other row is returned as it is. */
export function hintRelationKeys(
  diagnostics: VerdictDiagnostic[],
  sourceFileOf: (path: string) => ts.SourceFile | undefined,
  offsetOf: (source: string, line: number, col: number) => number | undefined,
): VerdictDiagnostic[] {
  return diagnostics.map((row) => {
    if (row.code !== "KST_TYPE_ERROR" || row.file === undefined) return row;
    if (row.line === undefined || row.col === undefined) return row;
    const operator = OPERATOR_IN_WHERE.exec(row.message);
    const field = operator === null ? FIELD_IN_RELATION_SELECT.exec(row.message) : null;
    if (operator !== null ? !OPERATORS.has(operator[1]!) : field === null) return row;
    const sourceFile = sourceFileOf(row.file);
    const offset = sourceFile && offsetOf(sourceFile.text, row.line, row.col);
    if (sourceFile === undefined || offset === undefined) return row;
    const relation = relationProperty(sourceFile, offset, (operator ?? field)![1]!);
    if (relation === undefined) return row;
    const value = relation.initializer.getText(sourceFile);
    if (operator !== null) {
      const name = relation.name.text;
      return {
        ...row,
        message:
          `In where, ${JSON.stringify(name)} takes a filter over the linked ${operator[2]!} record's fields. ` +
          `If ${JSON.stringify(name)} is a relationship, filter its id under the stored key: write ${name}Id: ${value} in place of ${name}: ${value}.\n` +
          row.message,
      };
    }
    const key = relation.name.getText(sourceFile);
    return {
      ...row,
      message:
        `In select, ${JSON.stringify(relation.name.text)} is a relationship: its fields go in a nested select. ` +
        `Write ${key}: { select: ${value} } in place of ${relation.getText(sourceFile)}.\n` +
        row.message,
    };
  });
}

type RelationProperty = ts.PropertyAssignment & {
  readonly name: ts.Identifier | ts.StringLiteral;
  readonly initializer: ts.ObjectLiteralExpression;
};

/**
 * The `relation: { key: ... }` property whose inner key `key` starts at `offset`, when the relation
 * is named by an identifier or a string.
 */
function relationProperty(
  sourceFile: ts.SourceFile,
  offset: number,
  key: string,
): RelationProperty | undefined {
  let node: ts.Node | undefined = sourceFile;
  // The innermost node starting at or containing `offset`.
  for (;;) {
    const child: ts.Node | undefined = node
      .getChildren(sourceFile)
      .find((candidate) => offset >= candidate.getStart(sourceFile) && offset < candidate.end);
    if (child === undefined) break;
    node = child;
  }
  const inner = node.parent;
  if (!ts.isPropertyAssignment(inner) || inner.name !== node || propertyName(inner) !== key)
    return undefined;
  const outer = inner.parent.parent;
  if (
    !ts.isObjectLiteralExpression(inner.parent) ||
    !ts.isPropertyAssignment(outer) ||
    outer.initializer !== inner.parent ||
    !(ts.isIdentifier(outer.name) || ts.isStringLiteral(outer.name))
  )
    return undefined;
  return outer as RelationProperty;
}

function propertyName(property: ts.ObjectLiteralElementLike): string | undefined {
  return property.name === undefined ||
    !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    ? undefined
    : property.name.text;
}
