import ts from "@typescript/typescript6";

interface SourceDeclaration {
  readonly statement: ts.Statement;
  readonly sourceNode: ts.Statement | ts.VariableDeclaration;
}

/** One independently lowered declaration, retaining the original nodes for binding and offsets. */
export function sourceDeclarations(
  statements: readonly ts.Statement[],
): readonly SourceDeclaration[] {
  return statements.flatMap<SourceDeclaration>((statement) => {
    if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length <= 1) {
      return [{ statement, sourceNode: statement }];
    }
    return statement.declarationList.declarations.map((declaration) => ({
      statement: ts.setTextRange(
        ts.factory.updateVariableStatement(
          statement,
          statement.modifiers,
          ts.factory.updateVariableDeclarationList(statement.declarationList, [declaration]),
        ),
        declaration,
      ),
      sourceNode: declaration,
    }));
  });
}
