import { types as t } from "@babel/core";
import type { NodePath } from "@babel/core";

/**
 * A file's module scope runs once, as its scope slot, and returns a record of its bindings.
 * Readers normally destructure a copy of each value. A module `let` or `var` can be reassigned
 * after the record is built, so a copy is stale for a reader and `const` for a writer: its record
 * entry is a getter/setter pair and its readers and writers use `record.name` instead.
 */
export interface ModuleScopeReadRow {
  readonly slot: string;
  readonly names: readonly string[];
  readonly live: readonly string[];
  /**
   * Run the scope and take no name: a statement's run, not a read of a value. The slot may not
   * exist (a side-effect import of a file with no scope code), and the reader is not linked to it,
   * so an edit of the scope does not re-run the reader.
   */
  readonly load?: true;
}

export interface ModuleScopeRecordRow {
  readonly emitted: string;
  readonly live: boolean;
}

/**
 * One statement group per read slot. Returns the statements and, for every live name, the local
 * that holds its record.
 */
export function moduleScopeReadStatements(
  reads: readonly ModuleScopeReadRow[],
  refCallee: () => t.Expression,
  recordLocal: (index: number) => string,
): { readonly statements: t.Statement[]; readonly live: ReadonlyMap<string, string> } {
  const statements: t.Statement[] = [];
  const live = new Map<string, string>();
  reads.forEach((read, index) => {
    if (read.load === true) {
      statements.push(
        t.expressionStatement(
          t.callExpression(
            t.callExpression(
              t.callExpression(refCallee(), [t.stringLiteral(read.slot), t.stringLiteral("load")]),
              [t.objectExpression([])],
            ),
            [],
          ),
        ),
      );
      return;
    }
    const record = t.callExpression(
      t.callExpression(t.callExpression(refCallee(), [t.stringLiteral(read.slot)]), [
        t.objectExpression([]),
      ]),
      [],
    );
    const copied = read.names.filter((name) => !read.live.includes(name));
    const pattern = () =>
      t.objectPattern(
        copied.map((name) => t.objectProperty(t.identifier(name), t.identifier(name), false, true)),
      );
    if (read.live.length === 0) {
      statements.push(t.variableDeclaration("const", [t.variableDeclarator(pattern(), record)]));
      return;
    }
    const local = recordLocal(index);
    statements.push(
      t.variableDeclaration("const", [t.variableDeclarator(t.identifier(local), record)]),
    );
    if (copied.length > 0) {
      statements.push(
        t.variableDeclaration("const", [t.variableDeclarator(pattern(), t.identifier(local))]),
      );
    }
    for (const name of read.live) live.set(name, local);
  });
  return { statements, live };
}

/** The scope unit's returned record: plain values, with accessors for live bindings. */
export function moduleScopeRecordExpression(
  rows: readonly ModuleScopeRecordRow[],
): t.ObjectExpression {
  return t.objectExpression(
    rows.flatMap((row): (t.ObjectProperty | t.ObjectMethod)[] => {
      if (!row.live)
        return [t.objectProperty(t.stringLiteral(row.emitted), t.identifier(row.emitted))];
      const value = row.emitted === "_$value" ? "_$value2" : "_$value";
      return [
        t.objectMethod(
          "get",
          t.stringLiteral(row.emitted),
          [],
          t.blockStatement([t.returnStatement(t.identifier(row.emitted))]),
        ),
        t.objectMethod(
          "set",
          t.stringLiteral(row.emitted),
          [t.identifier(value)],
          t.blockStatement([
            t.expressionStatement(
              t.assignmentExpression("=", t.identifier(row.emitted), t.identifier(value)),
            ),
          ]),
        ),
      ];
    }),
  );
}

/**
 * Rewrite every free read and write of a live name under `root` to `record.name`. A name bound
 * locally is a different variable and is left alone. A live name used as a JSX element head
 * refuses through `fail` rather than reading a stale copy.
 */
export function rewriteLiveScopeReferences(
  root: NodePath,
  live: ReadonlyMap<string, string>,
  fail: (detail: string) => never,
): void {
  if (live.size === 0) return;
  root.traverse({
    Identifier(path) {
      const record = live.get(path.node.name);
      if (record === undefined || path.scope.getBinding(path.node.name) !== undefined) return;
      if (path.findParent((parent) => parent.isTSType() || parent.isTSTypeAnnotation()) !== null)
        return;
      if (!path.isReferencedIdentifier() && !isAssignmentTarget(path)) return;
      const parent = path.parentPath;
      if (parent.isObjectProperty() && parent.node.shorthand) parent.node.shorthand = false;
      const receiver = t.identifier(record);
      receiver.loc = path.node.loc;
      const member = t.memberExpression(receiver, t.cloneNode(path.node));
      member.loc = path.node.loc;
      path.replaceWith(member);
      path.skip();
    },
    JSXIdentifier(path) {
      if (!live.has(path.node.name) || path.scope.getBinding(path.node.name) !== undefined) return;
      if (!path.isReferencedIdentifier()) return;
      fail(`module let "${path.node.name}" is used as a JSX element head`);
    },
  });
}

function isAssignmentTarget(path: NodePath): boolean {
  let child: NodePath = path;
  let parent = path.parentPath;
  while (parent !== null) {
    const node = parent.node;
    if (parent.isAssignmentExpression())
      return (node as t.AssignmentExpression).left === child.node;
    if (parent.isForOfStatement() || parent.isForInStatement()) {
      return (node as t.ForOfStatement | t.ForInStatement).left === child.node;
    }
    if (parent.isAssignmentPattern()) {
      if ((node as t.AssignmentPattern).left !== child.node) return false;
    } else if (parent.isObjectProperty()) {
      if ((node as t.ObjectProperty).value !== child.node || !parent.parentPath?.isObjectPattern())
        return false;
    } else if (!parent.isArrayPattern() && !parent.isObjectPattern() && !parent.isRestElement()) {
      return false;
    }
    child = parent;
    parent = parent.parentPath;
  }
  return false;
}
