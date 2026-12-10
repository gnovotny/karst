import { parseSync, types as t } from "@babel/core";
import { ClientCompileError } from "./contracts";

export interface LazyModuleDeclaration {
  readonly moduleUrl: string;
  readonly specifier: string;
}

/**
 * The descriptor `node` states when it is one, read from an ESTree node of Rolldown's `parseAst`
 * (parentheses not kept) by `lazyModuleDeclarations`' rule: an object with a plain `moduleUrl`
 * string property and a plain `load` arrow whose body is `import()` of a string.
 */
export function estreeLazyModuleDeclaration(
  node: Readonly<Record<string, any>>,
): LazyModuleDeclaration | undefined {
  if (node.type !== "ObjectExpression") return undefined;
  // The first plain property of each name, as `lazyModuleDeclarations` finds it.
  let moduleUrl: Readonly<Record<string, any>> | undefined;
  let load: Readonly<Record<string, any>> | undefined;
  for (const item of node.properties as Readonly<Record<string, any>>[]) {
    if (item.type !== "Property" || item.kind !== "init" || item.method || item.computed) continue;
    const key = item.key.type === "Identifier" ? item.key.name : item.key.value;
    if (key === "moduleUrl") moduleUrl ??= item.value;
    else if (key === "load") load ??= item.value;
  }
  if (moduleUrl?.type !== "Literal" || typeof moduleUrl.value !== "string") return undefined;
  const call = load?.type === "ArrowFunctionExpression" ? load.body : undefined;
  return call?.type === "ImportExpression" &&
    call.phase == null &&
    call.source.type === "Literal" &&
    typeof call.source.value === "string"
    ? { moduleUrl: moduleUrl.value, specifier: call.source.value }
    : undefined;
}

/** Source-owned lazy descriptors survive release bundling without depending on binding names. */
export function lazyModuleDeclarations(
  source: string,
  file: string,
): readonly LazyModuleDeclaration[] {
  if (!source.includes("moduleUrl")) return [];
  const ast = parseSync(source, {
    babelrc: false,
    configFile: false,
    sourceType: "module",
    parserOpts: { plugins: ["typescript", "jsx"] },
  });
  if (ast === null)
    throw new ClientCompileError(file, "transpile", "lazy module descriptor source did not parse");
  const found: { moduleUrl: string; specifier: string }[] = [];
  const visit = (node: t.Node): void => {
    if (t.isObjectExpression(node)) {
      const property = (name: string) =>
        node.properties.find(
          (item): item is t.ObjectProperty =>
            t.isObjectProperty(item) &&
            !item.computed &&
            (t.isIdentifier(item.key, { name }) || t.isStringLiteral(item.key, { value: name })),
        );
      const moduleUrl = property("moduleUrl")?.value;
      const load = property("load")?.value;
      const call = t.isArrowFunctionExpression(load) ? load.body : undefined;
      if (
        t.isStringLiteral(moduleUrl) &&
        t.isCallExpression(call) &&
        t.isImport(call.callee) &&
        t.isStringLiteral(call.arguments[0])
      ) {
        found.push({ moduleUrl: moduleUrl.value, specifier: call.arguments[0].value });
      }
    }
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const value = Reflect.get(node, key);
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child !== null && typeof child === "object" && "type" in child) visit(child as t.Node);
      }
    }
  };
  visit(ast.program);
  return found;
}
