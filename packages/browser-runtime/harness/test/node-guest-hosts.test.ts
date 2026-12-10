// Every NodeGuest a browser page starts is one of
// the page's module threads, so its host passes `moduleRoute`. Page modules are
// the package's JavaScript files (the harness serves them unbundled; TypeScript is not a page). In
// each, every reference to `NodeGuest` must be one of:
// - a binding of that name: `const { NodeGuest } = module`, `import { NodeGuest }`, a class declaration;
// - `new NodeGuest(url, cwd, { …, moduleRoute })` returned by the function passed to
//   `createModuleThread(fsBase, (moduleRoute) => …)`, its `moduleRoute` that function's parameter.
// So `NodeGuest.create`, an alias, a construction without the route, or the class passed as a value
// fails here, and a page may not declare its own `createModuleThread`. Only a name computed at run
// time (`module["Node" + "Worker"]`) is out of reach.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { parseAst } from "rolldown/parseAst";
import { describe, expect, it } from "vitest";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REGISTRY = "web/image-workers.js";

function pageModules(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist")
      return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pageModules(path);
    return /\.m?js$/u.test(entry.name) ? [path] : [];
  });
}

/** An ESTree node (`rolldown/parseAst`) with the parent `check` links while it walks. */
type Node = Readonly<Record<string, any>> & {
  type: string;
  start: number;
  end: number;
  parent: Node;
};

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const named = (node: Node | undefined, name: string) =>
  node?.type === "Identifier" && node.name === name;
/** The pattern position a binding name fills: its `name = default` when it has one. */
const slot = (node: Node) =>
  node.parent.type === "AssignmentPattern" && node.parent.left === node ? node.parent : node;
const inPattern = (node: Node) => node.type === "ObjectPattern" || node.type === "ArrayPattern";

/** `{ name }`, `[name]` or `...name` in a destructuring pattern: TypeScript's unrenamed binding element. */
function unrenamedBinding(node: Node): boolean {
  const position = slot(node);
  const parent = position.parent;
  return (
    (parent.type === "Property" && parent.shorthand && parent.parent.type === "ObjectPattern") ||
    parent.type === "ArrayPattern" ||
    (parent.type === "RestElement" && inPattern(parent.parent))
  );
}

/** Whether `construction` is a module thread's NodeGuest: see the file comment. */
function hosted(construction: Node): boolean {
  const options = construction.arguments[2] as Node | undefined;
  if (options?.type !== "ObjectExpression") return false;
  const route = (options.properties as Node[]).find(
    (property) =>
      property.type === "Property" && !property.computed && named(property.key, "moduleRoute"),
  );
  const value =
    route === undefined || route.kind !== "init" || route.method
      ? undefined
      : (route.value as Node);
  if (value?.type !== "Identifier") return false;
  // What the function returns: its expression body, or a `return` directly in its body.
  const parent = construction.parent;
  const fn =
    parent.type === "ReturnStatement" && parent.parent.type === "BlockStatement"
      ? parent.parent.parent
      : parent;
  if (fn.type !== "ArrowFunctionExpression" && fn.type !== "FunctionExpression") return false;
  if (fn.body !== construction && fn.body !== parent.parent) return false;
  if (!named(fn.params[0], value.name)) return false;
  const call = fn.parent;
  return (
    call.type === "CallExpression" &&
    named(call.callee, "createModuleThread") &&
    call.arguments[1] === fn
  );
}

/** A page module's violations, as `file:line text`, and whether it starts a module thread. */
function check(file: string, text: string): { violations: string[]; host: boolean } {
  const violations: string[] = [];
  let host = false;
  const program = parseAst(text, { lang: "js", sourceType: "module" }, file) as unknown as Node;
  const report = (node: Node) => {
    const line = text.slice(0, node.start).split("\n").length;
    violations.push(
      `${file}:${line} ${text.slice(node.parent.start, node.parent.end).slice(0, 120)}`,
    );
  };
  // A shorthand property and an unaliased import or export specifier carry one name as two
  // identifier nodes over the same span; each name is checked once.
  const names = new Set<number>();
  const visit = (node: Node): void => {
    if (
      (node.type === "Literal" && node.value === "NodeGuest") ||
      (node.type === "TemplateLiteral" &&
        node.expressions.length === 0 &&
        node.quasis[0].value.cooked === "NodeGuest")
    )
      report(node);
    const first = node.type === "Identifier" && !names.has(node.start);
    if (first) names.add(node.start);
    if (first && node.name === "NodeGuest") {
      const parent = node.parent;
      const binding =
        unrenamedBinding(node) ||
        (parent.type === "ImportSpecifier" && parent.imported.start === parent.local.start) ||
        (parent.type === "ClassDeclaration" && parent.id === node);
      if (parent.type === "NewExpression" && parent.callee === node && hosted(parent)) host = true;
      else if (!binding) report(node);
    }
    if (first && node.name === "createModuleThread" && file !== REGISTRY) {
      const parent = node.parent;
      const position = slot(node);
      const declared =
        ((parent.type === "FunctionDeclaration" || parent.type === "VariableDeclarator") &&
          parent.id === node) ||
        (FUNCTIONS.has(position.parent.type) && position.parent.params.includes(position)) ||
        (position.parent.type === "RestElement" && FUNCTIONS.has(position.parent.parent.type)) ||
        (position.parent.type === "Property" &&
          !position.parent.shorthand &&
          position.parent.value === position &&
          position.parent.parent.type === "ObjectPattern");
      if (declared) report(node);
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent") continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child === null || typeof child !== "object" || typeof child.type !== "string") continue;
        child.parent = node;
        visit(child);
      }
    }
  };
  visit(program);
  return { violations, host };
}

describe("NodeGuest hosts", () => {
  it("start every NodeGuest as a module thread with its moduleRoute", () => {
    const violations: string[] = [];
    const hosts: string[] = [];
    for (const path of pageModules(PACKAGE_ROOT)) {
      const text = readFileSync(path, "utf8");
      if (!text.includes("NodeGuest") && !text.includes("createModuleThread")) continue;
      const file = relative(PACKAGE_ROOT, path);
      const result = check(file, text);
      violations.push(...result.violations);
      if (result.host) hosts.push(file);
    }
    expect(violations).toEqual([]);
    // The scan reaches the known hosts, so it cannot pass by finding nothing.
    expect(hosts).toEqual(
      expect.arrayContaining([
        "harness/runtime/browser-node-host.js",
        "harness/runtime/fs-route-page.js",
        "web/supervisor.js",
      ]),
    );
  });

  it("accepts only the module-thread construction", () => {
    const page = (text: string) =>
      check("page.js", `const { NodeGuest, createModuleThread } = m;\n${text}`);
    const accepted = [
      "createModuleThread(b, (moduleRoute) => new NodeGuest(u, c, { vfs, moduleRoute }));",
      "createModuleThread(b, function (r) { x(); return new NodeGuest(u, c, { ...o, moduleRoute: r }); });",
    ];
    for (const text of accepted) expect(page(text), text).toEqual({ violations: [], host: true });
    const refused = [
      "new NodeGuest(u, c, { vfs });",
      "await NodeGuest.create(u, c, { vfs });",
      "const W = NodeGuest;",
      "const { NodeGuest: W } = m;",
      "m['NodeGuest'];",
      "m[`NodeGuest`];",
      "import { NodeGuest as W } from 'm';",
      "export { NodeGuest };",
      "function createModuleThread(b, f) { return f(); }",
      "const f = (createModuleThread = g) => 0;",
      "const { x: createModuleThread } = m;",
      "createModuleThread(b, (moduleRoute) => new NodeGuest(u, c, { vfs }));",
      "createModuleThread(b, (moduleRoute) => new NodeGuest(u, c, { moduleRoute: other }));",
      "createModuleThread(b, (moduleRoute) => { const w = new NodeGuest(u, c, { moduleRoute }); return w; });",
      "createModuleThread(b, (moduleRoute) => () => new NodeGuest(u, c, { moduleRoute }));",
      "other(b, (moduleRoute) => new NodeGuest(u, c, { moduleRoute }));",
    ];
    for (const text of refused) expect(page(text).violations, text).toHaveLength(1);
  });
});
