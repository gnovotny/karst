/**
 * Facts read from a parsed module before lowering, gathered in one walk. Project normalization
 * gathers them during the depth guard's walk (`enforceSourceAstDepthFromMeasuredBytes`); a tree
 * that did not pass through it is scanned on first use.
 */
import ts from "@typescript/typescript6";

/** A module's declarations of one name. */
interface DeclaredName {
  count: number;
  /** The declaration, when it is the name's only one and declares it at module scope. */
  moduleDeclaration: ts.Declaration | undefined;
  /** Whether an import specifier or namespace import declares it: the only `valueImport` targets. */
  imported: boolean;
}

export interface SourceScan {
  /** JSX attribute names spelled `className`, in source order. */
  readonly classNameSpans: readonly Readonly<{ start: number; end: number }>[];
  /** Identifier heads of JSX opening and self-closing elements that do not start lowercase, in source order. */
  readonly componentTags: readonly ts.Identifier[];
  /**
   * Every declaration name with its count. It counts each declaration kind that puts a name in a
   * scope, so it over-counts at worst.
   */
  readonly declaredNames: ReadonlyMap<string, DeclaredName>;
  /** Every identifier, in source order. */
  readonly identifiers: readonly ts.Identifier[];
}

/**
 * One module's scan in progress; `visit` takes each node once. The depth guard visits top-level
 * statements last first, so `finish` restores source order when the visits were out of it.
 */
export interface SourceScanner {
  readonly visit: (node: ts.Node) => void;
  /** Records the scan as `sourceFile`'s. */
  readonly finish: (sourceFile: ts.SourceFile) => SourceScan;
}

const scans = new WeakMap<ts.SourceFile, SourceScan>();

/** The variable declaration a binding element belongs to, through nested patterns. */
function bindingRoot(element: ts.BindingElement): ts.Node {
  let node: ts.Node = element.parent.parent;
  while (ts.isBindingElement(node)) node = node.parent.parent;
  return node;
}

const isModuleVariable = (node: ts.Node): boolean =>
  ts.isVariableDeclaration(node) &&
  ts.isVariableDeclarationList(node.parent) &&
  ts.isVariableStatement(node.parent.parent) &&
  ts.isSourceFile(node.parent.parent.parent);

export function createSourceScanner(sourceFile: ts.SourceFile): SourceScanner {
  const classNameSpans: Readonly<{ start: number; end: number }>[] = [];
  const componentTags: ts.Identifier[] = [];
  const declaredNames = new Map<string, DeclaredName>();
  const identifiers: ts.Identifier[] = [];
  // Source order holds while each identifier starts at or after the previous one's end.
  let lastEnd = -1;
  let inOrder = true;
  const declare = (
    name: ts.Node | undefined,
    declaration: ts.Declaration,
    moduleScope: boolean,
  ): void => {
    if (name === undefined || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) return;
    const imported = ts.isImportSpecifier(declaration) || ts.isNamespaceImport(declaration);
    const entry = declaredNames.get(name.text);
    if (entry === undefined) {
      declaredNames.set(name.text, {
        count: 1,
        moduleDeclaration: moduleScope ? declaration : undefined,
        imported,
      });
    } else {
      entry.count += 1;
      entry.moduleDeclaration = undefined;
      entry.imported ||= imported;
    }
  };
  const visit = (node: ts.Node): void => {
    switch (node.kind) {
      case ts.SyntaxKind.Identifier:
        if (node.pos < lastEnd) inOrder = false;
        lastEnd = node.end;
        identifiers.push(node as ts.Identifier);
        return;
      case ts.SyntaxKind.JsxAttribute: {
        const name = (node as ts.JsxAttribute).name;
        if (ts.isIdentifier(name) && name.text === "className") {
          classNameSpans.push(
            Object.freeze({ start: name.getStart(sourceFile), end: name.getEnd() }),
          );
        }
        return;
      }
      case ts.SyntaxKind.JsxOpeningElement:
      case ts.SyntaxKind.JsxSelfClosingElement: {
        const tag = (node as ts.JsxOpeningElement | ts.JsxSelfClosingElement).tagName;
        if (ts.isIdentifier(tag) && !/^[a-z]/.test(tag.text)) componentTags.push(tag);
        return;
      }
      case ts.SyntaxKind.VariableDeclaration: {
        const declaration = node as ts.VariableDeclaration;
        declare(declaration.name, declaration, isModuleVariable(declaration));
        return;
      }
      case ts.SyntaxKind.BindingElement: {
        const element = node as ts.BindingElement;
        declare(element.name, element, isModuleVariable(bindingRoot(element)));
        return;
      }
      case ts.SyntaxKind.FunctionDeclaration:
      case ts.SyntaxKind.ClassDeclaration:
      case ts.SyntaxKind.EnumDeclaration:
      case ts.SyntaxKind.InterfaceDeclaration:
      case ts.SyntaxKind.TypeAliasDeclaration: {
        const declaration = node as ts.DeclarationStatement;
        declare(declaration.name, declaration, ts.isSourceFile(node.parent));
        return;
      }
      case ts.SyntaxKind.ImportClause:
      case ts.SyntaxKind.NamespaceImport:
      case ts.SyntaxKind.ImportSpecifier: {
        const declaration = node as ts.ImportClause | ts.NamespaceImport | ts.ImportSpecifier;
        declare(declaration.name, declaration, true);
        return;
      }
      // Scoped to a body, merged with other declarations, or global.
      case ts.SyntaxKind.ModuleDeclaration:
      case ts.SyntaxKind.ImportEqualsDeclaration:
      case ts.SyntaxKind.NamespaceExportDeclaration:
      case ts.SyntaxKind.Parameter:
      case ts.SyntaxKind.FunctionExpression:
      case ts.SyntaxKind.ClassExpression:
      case ts.SyntaxKind.TypeParameter:
      case ts.SyntaxKind.EnumMember: {
        const declaration = node as ts.NamedDeclaration;
        declare(declaration.name, declaration, false);
        return;
      }
      default:
        return;
    }
  };
  return {
    visit,
    finish(target) {
      if (!inOrder) {
        // Distinct identifiers occupy disjoint ranges; a zero-width (missing) one ends where the
        // next token's range starts, so ordering by start then end is source order.
        const bySpan = (a: ts.Node, b: ts.Node): number => a.pos - b.pos || a.end - b.end;
        identifiers.sort(bySpan);
        componentTags.sort(bySpan);
        classNameSpans.sort((a, b) => a.start - b.start);
      }
      const scan: SourceScan = Object.freeze({
        classNameSpans: Object.freeze(classNameSpans),
        componentTags: Object.freeze(componentTags),
        declaredNames,
        identifiers: Object.freeze(identifiers),
      });
      scans.set(target, scan);
      return scan;
    },
  };
}

/** `sourceFile`'s scan, walking it when no earlier walk recorded one. */
export function sourceScanOf(sourceFile: ts.SourceFile): SourceScan {
  const recorded = scans.get(sourceFile);
  if (recorded !== undefined) return recorded;
  const scanner = createSourceScanner(sourceFile);
  const visit = (node: ts.Node): void => {
    scanner.visit(node);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  return scanner.finish(sourceFile);
}
