/** Parse a newly authored operand once; shape, comments and aliases share its AST. */
import { isAssemblyRecordTextV1, isInstanceMarkerTextV1 } from "../instance-markers";
import ts from "@typescript/typescript6";
import {
  bindingNames as nfBindingNames,
  forEachChild,
  isTypeEdgeChild,
  isIdentAtom,
  isBindingNameAtom,
  isStrictModuleReferenceName,
  localShapeRefusal,
  type NormNode,
} from "@karst/nf-core";
import {
  Ident,
  Member,
  NumLit,
  TaggedTemplate,
  TemplateLit,
  Try,
  TypeAliasDecl,
} from "@karst/nf-core/nodes";
import { enforceSourceAstDepthFromMeasuredBytes, utf8ByteLength } from "../source-ast-depth";
import type { NfFragmentNodeV1 } from "./types";

export type OperandShapeFault = "declaration" | "expression" | "jsx-form" | "alias";
export class OperandShapeError extends Error {
  constructor(
    readonly reason: OperandShapeFault,
    message: string,
  ) {
    super(message);
  }
}
const fault = (reason: OperandShapeFault, message: string): never => {
  throw new OperandShapeError(reason, message);
};
export type SourceOperandForm = "statement" | "expression" | "jsx";
export interface ParsedOperand {
  readonly file: ts.SourceFile;
  readonly form: SourceOperandForm;
  readonly roots: readonly (ts.Statement | ts.Expression)[];
  readonly exported: boolean;
  readonly names: readonly string[];
}
function bindingNames(name: ts.BindingName): string[] {
  return ts.isIdentifier(name)
    ? [name.text]
    : name.elements.flatMap((element) =>
        ts.isBindingElement(element) ? bindingNames(element.name) : [],
      );
}
export function parseOperand(source: string, form: SourceOperandForm, path: string): ParsedOperand {
  const text = source.trim();
  const prefix =
    form === "expression" ? "const __nf_value = (" : form === "jsx" ? "const __nf_jsx = <>" : "";
  const wrapped =
    form === "expression"
      ? `${prefix}${text}\n);`
      : form === "jsx"
        ? `${prefix}${text}\n</>;`
        : text;
  const file = enforceSourceAstDepthFromMeasuredBytes(
    wrapped,
    utf8ByteLength(wrapped),
    form === "jsx" ? "operand.tsx" : path,
  ).sf;
  const reason = form === "statement" ? "declaration" : form === "jsx" ? "jsx-form" : "expression";
  if (
    (file as ts.SourceFile & { readonly parseDiagnostics: readonly ts.Diagnostic[] })
      .parseDiagnostics.length > 0
  ) {
    fault(reason, "operand source cannot be parsed");
  }
  const statement = file.statements[0];
  if (form === "statement") {
    if (
      file.statements.length !== 1 ||
      statement === undefined ||
      !(
        (ts.isVariableStatement(statement) &&
          statement.declarationList.declarations.length === 1) ||
        (ts.isFunctionDeclaration(statement) &&
          statement.body !== undefined &&
          statement.name !== undefined) ||
        (ts.isClassDeclaration(statement) && statement.name !== undefined) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isEnumDeclaration(statement)
      )
    ) {
      return fault(
        "declaration",
        "declaration source must be exactly one variable, function, class, type alias, interface or enum declaration",
      );
    }
    const names = ts.isVariableStatement(statement)
      ? bindingNames(statement.declarationList.declarations[0]!.name)
      : [
          (
            statement as
              | ts.FunctionDeclaration
              | ts.ClassDeclaration
              | ts.TypeAliasDeclaration
              | ts.InterfaceDeclaration
              | ts.EnumDeclaration
          ).name!.text,
        ];
    return {
      file,
      form,
      roots: [statement],
      names,
      exported:
        ts
          .getModifiers(statement as ts.HasModifiers)
          ?.some(
            (modifier) =>
              modifier.kind === ts.SyntaxKind.ExportKeyword ||
              modifier.kind === ts.SyntaxKind.DefaultKeyword,
          ) ?? false,
    };
  }
  const declarations =
    file.statements.length === 1 && statement !== undefined && ts.isVariableStatement(statement)
      ? statement.declarationList.declarations
      : undefined;
  const initializer = declarations?.length === 1 ? declarations[0]!.initializer : undefined;
  if (form === "expression") {
    if (
      initializer === undefined ||
      !ts.isParenthesizedExpression(initializer) ||
      initializer.getStart(file) !== prefix.length - 1 ||
      initializer.end !== prefix.length + text.length + 2
    ) {
      return fault("expression", "expression source is not one expression");
    }
    return { file, form, roots: [initializer.expression], names: [], exported: false };
  }
  if (
    initializer === undefined ||
    !ts.isJsxFragment(initializer) ||
    initializer.getStart(file) !== prefix.length - 2 ||
    initializer.end !== prefix.length + text.length + 4
  )
    return fault("jsx-form", "JSX source is not one JSX child list");
  const roots: ts.Expression[] = [];
  for (const child of initializer.children) {
    if (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child) || ts.isJsxFragment(child))
      roots.push(child);
    else if (!(ts.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces)) {
      return fault("jsx-form", "JSX source must contain only element or fragment roots");
    }
  }
  if (roots.length !== 1)
    return fault("jsx-form", "JSX source must be exactly one element or fragment root");
  return { file, form, roots, names: [], exported: false };
}

/** Lowering lifts an instance marker and refuses an assembly record by its own code; neither is a comment to attach. */
const isCatalogMarker = (text: string): boolean =>
  isInstanceMarkerTextV1(text) || isAssemblyRecordTextV1(text);

/** Comment-like JSX text is content, not a comment token. */
export function operandHasComment(parsed: ParsedOperand): boolean {
  const text = parsed.file.text;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found || ts.isJSDoc(node)) return;
    const children = node.getChildren(parsed.file);
    if (children.length === 0) {
      if (
        node.kind !== ts.SyntaxKind.JsxText &&
        node.kind !== ts.SyntaxKind.JsxTextAllWhiteSpaces &&
        [
          ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
          ...(ts.getTrailingCommentRanges(text, node.pos) ?? []),
        ].some((range) => !isCatalogMarker(text.slice(range.pos, range.end)))
      )
        found = true;
    } else for (const child of children) visit(child);
  };
  visit(parsed.file);
  return found;
}

/** Alias checks use authored identifiers; actual substitution happens on the lowered NF. */
export function checkOperandAliases(
  parsed: ParsedOperand,
  replacements: ReadonlyMap<string, string>,
): void {
  const effective = new Map([...replacements].filter(([from, to]) => from !== to));
  if (effective.size === 0) return;
  const targets = new Set(effective.values());
  const visit = (node: ts.Node, inType: boolean): void => {
    const type = inType || ts.isTypeNode(node);
    if (ts.isIdentifier(node) && targets.has(node.text)) {
      const requested = [...effective].find(([, to]) => to === node.text)![0];
      fault(
        "alias",
        `the operand spells ${node.text}, the module's existing local for the import this batch requested as ` +
          `${requested}; read the import as ${requested} and give other bindings another name`,
      );
    }
    if (ts.isIdentifier(node) && !type && effective.has(node.text)) {
      const parent = node.parent;
      if (
        (ts.isVariableDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isBindingElement(parent) ||
          ts.isFunctionDeclaration(parent) ||
          ts.isFunctionExpression(parent) ||
          ts.isClassDeclaration(parent) ||
          ts.isTypeParameterDeclaration(parent) ||
          ts.isShorthandPropertyAssignment(parent)) &&
        (parent as { readonly name?: ts.Node }).name === node
      ) {
        fault("alias", `imported alias ${node.text} is bound or shorthand in the operand`);
      }
      if (
        (ts.isJsxOpeningElement(parent) ||
          ts.isJsxClosingElement(parent) ||
          ts.isJsxSelfClosingElement(parent)) &&
        parent.tagName === node
      )
        fault("alias", `imported alias ${node.text} is a JSX tag in the operand`);
    }
    ts.forEachChild(node, (child) => visit(child, type));
  };
  for (const root of parsed.roots) visit(root, false);
}

/** The container shape of one raw node, before its local shape can be read. */
function isRawNfNodeRecord(node: NfFragmentNodeV1): boolean {
  return (
    typeof node === "object" &&
    node !== null &&
    typeof node.kind === "string" &&
    Array.isArray(node.children) &&
    Array.isArray(node.atoms) &&
    node.atoms.every((atom) => typeof atom === "string")
  );
}

/**
 * Validate raw agent NF where it enters, before any walker or accessor reads it: each node's local
 * shape (known kind, atoms, child count and child kinds), then its opaque atoms. A structural
 * walker: it validates every node, type nodes included. Above the type edge the local shape uses
 * the component value context, the wider one, because the placement is not known here;
 * `validateNode` checks the assembled module. Below the type edge a binder names no runtime value,
 * so only the local shape applies there.
 */
export function validateRawNfNodes(
  nodes: readonly NfFragmentNodeV1[],
  _validated: Set<string>,
  refuse: (detail: string) => never,
): void {
  const visit = (
    node: NfFragmentNodeV1,
    belowEdge = false,
    parent?: NfFragmentNodeV1,
    index = 0,
  ): void => {
    if (!isRawNfNodeRecord(node)) refuse("a raw NF node is { kind, atoms: string[], children }");
    // Walkers and accessors (import retention, scope walkers) run before whole-tree validation, so
    // every raw node is shape-checked here, where a malformed one is a coded refusal.
    const shape = localShapeRefusal(
      node as unknown as NormNode,
      belowEdge ? "ordinary" : "component",
    );
    if (shape !== null)
      refuse(
        belowEdge
          ? `a raw NF type node is malformed: ${shape}`
          : `KST_MALFORMED_WIRE_INPUT: ${shape}`,
      );
    if (!belowEdge && (Ident.is(node) || Member.is(node))) {
      const name: string | undefined = Ident.is(node) ? Ident.name(node) : Member.name(node);
      if (!isIdentAtom(name ?? ""))
        refuse("a raw NF identifier must use one canonical identifier atom");
    }
    if (
      !belowEdge &&
      Ident.is(node) &&
      ["true", "false", "null", "this", "super"].includes(Ident.name(node))
    ) {
      refuse("a raw NF value identifier cannot spell a literal or receiver expression");
    }
    if (!belowEdge && Ident.is(node) && !isStrictModuleReferenceName(Ident.name(node))) {
      refuse("a raw NF reference must use a strict ES-module identifier");
    }
    if (TypeAliasDecl.is(node) && !isBindingNameAtom(TypeAliasDecl.name(node) ?? "")) {
      refuse("a raw NF type name must use a strict ES-module binding identifier");
    }
    if (
      Try.is(node) &&
      Try.catchBlock(node) === undefined &&
      Try.finallyBlock(node) === undefined
    ) {
      refuse("a raw NF try statement requires catch or finally");
    }
    if (node.kind === "ArrayPattern" || node.kind === "ObjectPattern") {
      const seen = new Set<string>();
      let names: readonly string[];
      try {
        names = nfBindingNames(node);
      } catch {
        return refuse("a raw NF pattern must contain binding targets");
      }
      for (const name of names) {
        if (seen.has(name)) refuse(`duplicate binding name ${name} in a raw NF pattern`);
        seen.add(name);
      }
    }
    if (
      TemplateLit.is(node) &&
      parent?.kind === "TaggedTemplate" &&
      TemplateLit.quasis(node).some((text) => /[\\`\r]|\$\{/.test(text))
    ) {
      refuse("raw tagged-template text cannot contain escapes that change its raw strings");
    }
    if (NumLit.is(node)) {
      const text: string | undefined = NumLit.value(node);
      const value = Number(text);
      if (!Number.isFinite(value) || value < 0 || String(value) !== text) {
        refuse("a raw NF number must use the canonical nonnegative finite spelling");
      }
    }
    if (
      TemplateLit.is(node) &&
      TemplateLit.substitutionCount(node) === 0 &&
      !(
        parent !== undefined &&
        TaggedTemplate.is(parent) &&
        index === TaggedTemplate.slots.template
      )
    ) {
      refuse("a raw NF template without substitutions must be a StrLit");
    }
    forEachChild(node, (child, childIndex) =>
      visit(child, belowEdge || isTypeEdgeChild(node, childIndex), node, childIndex),
    );
  };
  if (!Array.isArray(nodes)) refuse("a raw NF operand's nodes are an array");
  nodes.forEach((node) => visit(node));
}
