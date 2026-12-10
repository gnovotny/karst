import ts from "@typescript/typescript6";
import {
  importTargetSpecifier,
  isImportTargetRefusal,
  resolveImportTarget,
  type NormNode,
  typeNodeText,
} from "@karst/nf-core";
import { TypeAnn } from "@karst/nf-core/nodes";

import { SINGLE_SOURCE_MODULE_PATH } from "../../src/normalize";
import type { ProtoNode } from "../../src/proto";
import { lowerTypeAnn, type TypeLoweringContext } from "../../src/type-lowering";

/** The canonical TypeScript text a `TypeAnn` or type node prints as. */
export const typeText = (node: NormNode): string =>
  typeNodeText(TypeAnn.is(node) ? TypeAnn.type(node) : node, (target) =>
    importTargetSpecifier(target, SINGLE_SOURCE_MODULE_PATH, NO_PATHS),
  );

const NO_PATHS: ReadonlySet<string> = new Set();

/**
 * Test support: the `TypeAnn` the normalizer lowers TypeScript type `text` to, without source
 * spans, for expected trees. Throws when the text is not one type.
 */
export function typeAnnFromText(text: string): ProtoNode {
  // A return position admits a type predicate too (`x is T`).
  const sf = ts.createSourceFile(
    "type.ts",
    `type __T = () => ${text};`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const statement = sf.statements[0];
  const fail = (detail: string): never => {
    throw new Error(detail);
  };
  if (
    sf.statements.length !== 1 ||
    statement === undefined ||
    !ts.isTypeAliasDeclaration(statement) ||
    !ts.isFunctionTypeNode(statement.type) ||
    statement.type.parameters.length > 0 ||
    (sf as unknown as { readonly parseDiagnostics: readonly unknown[] }).parseDiagnostics.length > 0
  ) {
    return fail(`type text ${JSON.stringify(text)} is not one type`);
  }
  const cx: TypeLoweringContext = {
    sf,
    unsupported: (node) =>
      fail(`unsupported type syntax ${ts.SyntaxKind[node.kind]} in ${JSON.stringify(text)}`),
    fail,
    failDepth: () => fail(`type text ${JSON.stringify(text)} nests too deeply`),
    importTarget: (specifier) => {
      const target = resolveImportTarget(SINGLE_SOURCE_MODULE_PATH, specifier, NO_PATHS);
      return isImportTargetRefusal(target)
        ? fail(`import type ${JSON.stringify(specifier)} has no target`)
        : target;
    },
  };
  const withoutSpans = (node: ProtoNode): ProtoNode => {
    const { span: _span, ...rest } = node;
    return { ...rest, children: node.children.map(withoutSpans) };
  };
  return withoutSpans(lowerTypeAnn(cx, statement.type.type, 0));
}
