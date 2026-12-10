/** Source actions on intrinsic attributes, using only the installed compiler's type verdict. */
import ts from "@typescript/typescript6";
import { hintPromiseReads } from "./promise-read-hint";
import { hintRelationKeys } from "./relation-hint";
import type { VerdictDiagnostic } from "./verdict";

/**
 * Parse only diagnosed authored files, once per attribution batch; no checker or project scan.
 * Adds the class/style source actions, the Promise-read hint (`./promise-read-hint.ts`) and the
 * relationship hints (`./relation-hint.ts`).
 */
export function attributeIntrinsicTypeRepairs(
  diagnostics: readonly VerdictDiagnostic[],
  files: Readonly<Record<string, string>>,
): VerdictDiagnostic[] {
  const parsed = new Map<string, ts.SourceFile>();
  const sourceFileOf = (path: string): ts.SourceFile | undefined => {
    const source = files[path];
    if (source === undefined) return undefined;
    let sourceFile = parsed.get(path);
    if (sourceFile === undefined) {
      sourceFile = ts.createSourceFile(
        path,
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      parsed.set(path, sourceFile);
    }
    return sourceFile;
  };
  const repaired = diagnostics.map((diagnostic) => {
    if (
      diagnostic.code !== "KST_TYPE_ERROR" ||
      diagnostic.file === undefined ||
      diagnostic.line === undefined ||
      diagnostic.col === undefined
    )
      return diagnostic;
    const sourceFile = sourceFileOf(diagnostic.file);
    return sourceFile === undefined ? diagnostic : intrinsicTypeRepair(diagnostic, sourceFile);
  });
  return hintRelationKeys(
    hintPromiseReads(repaired, sourceFileOf, sourceOffset),
    sourceFileOf,
    sourceOffset,
  );
}

/** Language-server positions: CR, LF and CRLF break lines; U+2028/U+2029 do not. */
function sourceOffset(source: string, line: number, col: number): number | undefined {
  if (line < 1 || col < 1) return undefined;
  let offset = 0;
  let current = 1;
  for (; current < line && offset < source.length; offset += 1) {
    const code = source.charCodeAt(offset);
    if (code === 13) {
      if (source.charCodeAt(offset + 1) === 10) offset += 1;
      current += 1;
    } else if (code === 10) {
      current += 1;
    }
  }
  return current === line ? offset + col - 1 : undefined;
}

/** Computed keys do not name a statically known entry for a source repair. */
function memberName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
}

function intrinsicTypeRepair(
  diagnostic: VerdictDiagnostic,
  sourceFile: ts.SourceFile,
): VerdictDiagnostic {
  if (
    diagnostic.code !== "KST_TYPE_ERROR" ||
    diagnostic.file === undefined ||
    diagnostic.line === undefined ||
    diagnostic.col === undefined
  )
    return diagnostic;
  const source = sourceFile.text;
  const offset = sourceOffset(source, diagnostic.line, diagnostic.col);
  if (offset === undefined) return diagnostic;
  let attribute: ts.JsxAttribute | undefined;
  let member: string | undefined;
  const visit = (node: ts.Node): void => {
    if (offset < node.getStart(sourceFile) || offset > node.getEnd()) return;
    if (
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      (node.name.text === "class" || node.name.text === "className" || node.name.text === "style")
    ) {
      attribute = node;
    }
    if (
      attribute !== undefined &&
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node))
    ) {
      member = memberName(node.name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (attribute === undefined) return diagnostic;
  const attributeOwner = attribute.parent.parent;
  if (
    (!ts.isJsxOpeningElement(attributeOwner) && !ts.isJsxSelfClosingElement(attributeOwner)) ||
    !ts.isIdentifier(attributeOwner.tagName) ||
    !/^[a-z]/u.test(attributeOwner.tagName.text)
  )
    return diagnostic;
  const authoredAttribute = attribute.name.getText(sourceFile);
  const canonicalAttribute = authoredAttribute === "className" ? "class" : authoredAttribute;
  if (canonicalAttribute !== "class" && canonicalAttribute !== "style") return diagnostic;
  const expression =
    attribute.initializer !== undefined &&
    ts.isJsxExpression(attribute.initializer) &&
    attribute.initializer.expression !== undefined
      ? attribute.initializer.expression.getText(sourceFile)
      : undefined;
  const expressionNode =
    attribute.initializer !== undefined && ts.isJsxExpression(attribute.initializer)
      ? attribute.initializer.expression
      : undefined;
  if (
    member === undefined &&
    expressionNode !== undefined &&
    ts.isObjectLiteralExpression(expressionNode) &&
    expressionNode.properties.length === 1
  ) {
    const property = expressionNode.properties[0];
    if (
      property !== undefined &&
      (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
    ) {
      member = memberName(property.name);
    }
  }
  const params = {
    tsCode: diagnostic.tsCode,
    attribute: canonicalAttribute,
    ...(diagnostic.expected === undefined ? {} : { expected: diagnostic.expected }),
    ...(diagnostic.actual === undefined ? {} : { actual: diagnostic.actual }),
  } as const;
  if (
    canonicalAttribute === "class" &&
    diagnostic.actual?.startsWith("{") === true &&
    /Record<string, boolean(?: \| undefined)?>/u.test(diagnostic.expected ?? "") &&
    member !== undefined
  ) {
    const escapedMember = member.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    // The compiler must identify this member's boolean mismatch, not just reject the object.
    const memberType = new RegExp(
      `Types of property '(?:${escapedMember}|"${escapedMember}"|'${escapedMember}')' are incompatible\\.\\s+Type '(.*)' is not assignable to type 'boolean(?: \\| undefined)?'\\.`,
      "u",
    ).exec(diagnostic.message)?.[1];
    if (memberType !== undefined)
      return {
        ...diagnostic,
        repair: {
          id: "resolve-type-error",
          params: {
            ...params,
            action: "use-boolean-entry",
            member,
            expected: "boolean",
            actual: memberType,
          },
        },
      };
  }

  if (
    diagnostic.actual === "() => string" &&
    (canonicalAttribute === "class" ||
      diagnostic.expected
        ?.split("|")
        .map((part) => part.trim())
        .includes("string") === true) &&
    expressionNode !== undefined &&
    ts.isIdentifier(expressionNode) &&
    expression !== undefined
  ) {
    return {
      ...diagnostic,
      repair: {
        id: "resolve-type-error",
        params: {
          ...params,
          action: "invoke",
          expression,
          replacement: `${expression}()`,
        },
      },
    };
  }
  return {
    ...diagnostic,
    repair: {
      id: "resolve-type-error",
      params,
    },
  };
}
