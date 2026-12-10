/**
 * Solid's `"use server"` transform as a Babel pass, for the tab build (T7's port of
 * `@solidjs/compiler`'s `transformDirectives`, whose native and WASI builds the browser runtime
 * cannot load in a Worker thread). On the server a server function is registered under its id
 * (`registerServerReference`) and its uses call the reference; on the client the body is replaced
 * by a reference to the id (`createServerReference`), and for a module-level directive only the
 * exported references remain. Ids are `<name>-<hash of the module path>`, the same in both builds of
 * one tree. A function capturing a binding of an enclosing function refuses the build.
 *
 * The Babel API is the caller's tool (`TabBuildTools`), so its paths are untyped here.
 */
// oxlint-disable typescript/no-explicit-any -- Babel's visitor paths come from the caller's @babel/core

/** One server function as both builds name it. */
export interface ServerFunctionRecord {
  readonly id: string;
  readonly name: string;
  /** The module's path in the tree. */
  readonly module: string;
}

const RUNTIME = "@solidjs/web/server-functions";

function directiveIndex(fn: any): number {
  const body = fn.body;
  if (body?.type !== "BlockStatement") return -1;
  return (body.directives as any[]).findIndex(
    (directive) => directive.value.value === "use server",
  );
}

/**
 * The Babel plugin for one module at `path` (tree-relative). `hash` names the module in ids;
 * `refuse` turns a capture into the build's refusal; `found` receives the module's functions.
 */
export function serverFunctionsPlugin(
  target: "client" | "server",
  path: string,
  hash: string,
  refuse: (detail: string) => Error,
  found: (records: readonly ServerFunctionRecord[]) => void,
): (api: { types: any }) => object {
  return ({ types: t }) => ({
    name: "karst-server-functions",
    visitor: {
      Program: {
        enter(program: any) {
          const createRef = program.scope.generateUidIdentifier("createServerReference");
          const registerRef = program.scope.generateUidIdentifier("registerServerReference");
          const hoisted: any[] = [];
          const ids = new Set<string>();
          const dropped = new Set<string>();
          const functions: ServerFunctionRecord[] = [];
          const idFor = (name: string) => {
            let id = `${name}-${hash}`;
            for (let n = 1; ids.has(id); n += 1) id = `${name}-${hash}-${n}`;
            ids.add(id);
            return id;
          };
          const register = (fnPath: any, id: string) => {
            const node = fnPath.node;
            const expression = t.isFunctionDeclaration(node)
              ? t.functionExpression(node.id, node.params, node.body, node.generator, node.async)
              : node;
            const local = program.scope.generateUidIdentifier("serverFunction");
            hoisted.push(
              t.variableDeclaration("const", [
                t.variableDeclarator(
                  local,
                  t.callExpression(registerRef, [t.stringLiteral(id), expression]),
                ),
              ]),
            );
            return t.callExpression(createRef, [local]);
          };
          const collectDropped = (fnPath: any) =>
            fnPath.traverse({
              ReferencedIdentifier(ref: any) {
                const binding = ref.scope.getBinding(ref.node.name);
                if (binding && binding.scope === program.scope) dropped.add(ref.node.name);
              },
            });
          // The gate refuses a capture only under an enclosing owner (`refuseCaptures` in
          // `@karst/nf-transform`'s native-data-classification.ts); one in a module-level block
          // reaches this build, whose server module would lose the binding.
          const checkCaptures = (fnPath: any, id: string) =>
            fnPath.traverse({
              ReferencedIdentifier(ref: any) {
                if (ref.findParent((parent: any) => parent.isTSType?.())) return;
                const binding = ref.scope.getBinding(ref.node.name);
                if (!binding || binding.scope === program.scope) return;
                if (
                  binding.path === fnPath ||
                  binding.path.isDescendant(fnPath) ||
                  binding.scope.path === fnPath
                )
                  return;
                const at = ref.node.loc?.start;
                throw refuse(
                  `server function ${id} at ${path}:${at?.line}:${(at?.column ?? 0) + 1} captures \`${ref.node.name}\`, a variable of an enclosing function; a server function may use only top-level bindings`,
                );
              },
            });
          const replace = (fnPath: any, replacement: any, name: string | undefined) => {
            if (fnPath.isFunctionDeclaration()) {
              if (fnPath.parentPath.isExportDefaultDeclaration()) fnPath.replaceWith(replacement);
              else
                fnPath.replaceWith(
                  t.variableDeclaration("const", [
                    t.variableDeclarator(t.identifier(name), replacement),
                  ]),
                );
            } else fnPath.replaceWith(replacement);
          };
          const moduleLevel = (program.node.directives as any[]).findIndex(
            (directive) => directive.value.value === "use server",
          );
          if (moduleLevel >= 0) {
            program.node.directives.splice(moduleLevel, 1);
            // Each exported function: declared in its export, or (as esbuild prints a stripped
            // module) a top-level function or function-valued const named by `export { ... }`.
            const exported: { name: string; local: string; path: any }[] = [];
            const fromDeclaration = (declaration: any, name?: string) => {
              if (declaration.isFunctionDeclaration()) {
                const local = declaration.node.id.name;
                exported.push({ name: name ?? local, local, path: declaration });
              } else if (declaration.isVariableDeclarator()) {
                const init = declaration.get("init");
                const local = declaration.node.id.name;
                if (init.isFunctionExpression() || init.isArrowFunctionExpression())
                  exported.push({ name: name ?? local, local, path: init });
              } else if (declaration.isVariableDeclaration())
                for (const row of declaration.get("declarations")) fromDeclaration(row);
            };
            for (const statement of program.get("body")) {
              if (!statement.isExportNamedDeclaration() || statement.node.source) continue;
              if (statement.node.declaration) fromDeclaration(statement.get("declaration"));
              else
                for (const specifier of statement.node.specifiers) {
                  const binding = program.scope.getBinding(specifier.local.name);
                  if (binding) fromDeclaration(binding.path, specifier.exported.name);
                }
            }
            // The statements that hold a reference, which the client keeps.
            const references = new Set<any>();
            for (const { name, local, path: fnPath } of exported) {
              const id = idFor(name);
              functions.push({ id, name, module: path });
              const replacement =
                target === "server"
                  ? (checkCaptures(fnPath, id), register(fnPath, id))
                  : t.callExpression(createRef, [t.stringLiteral(id)]);
              replace(fnPath, replacement, local);
              references.add(replacement);
            }
            // The client keeps only the references and their exports: every other statement is
            // server code.
            if (target === "client") {
              const holds = (statement: any) => {
                let found = false;
                t.traverseFast(statement, (node: any) => {
                  if (references.has(node)) found = true;
                });
                return found;
              };
              const locals = new Set(exported.map((entry) => entry.local));
              program.node.body = (program.node.body as any[]).filter((statement) => {
                if (
                  !t.isExportNamedDeclaration(statement) ||
                  statement.source ||
                  statement.declaration
                )
                  return holds(statement);
                statement.specifiers = statement.specifiers.filter((specifier: any) =>
                  locals.has(specifier.local.name),
                );
                return statement.specifiers.length > 0;
              });
            }
          } else {
            program.traverse({
              "FunctionDeclaration|FunctionExpression|ArrowFunctionExpression"(fnPath: any) {
                const at = directiveIndex(fnPath.node);
                if (at < 0) return;
                fnPath.node.body.directives.splice(at, 1);
                const own =
                  fnPath.node.id?.name ??
                  fnPath.findParent((parent: any) => parent.isVariableDeclarator())?.node.id.name ??
                  "anonymous";
                const outer: string[] = [];
                for (
                  let parent = fnPath.parentPath;
                  parent && !parent.isProgram();
                  parent = parent.parentPath
                ) {
                  if (parent.isFunctionDeclaration() && parent.node.id)
                    outer.unshift(parent.node.id.name);
                  else if (
                    (parent.isFunctionExpression() || parent.isArrowFunctionExpression()) &&
                    parent.parentPath.isVariableDeclarator()
                  )
                    outer.unshift(parent.parentPath.node.id.name);
                }
                const id = idFor([...outer, own].join("."));
                functions.push({ id, name: [...outer, own].join("."), module: path });
                checkCaptures(fnPath, id);
                if (target === "server")
                  replace(fnPath, register(fnPath, id), fnPath.node.id?.name);
                else {
                  collectDropped(fnPath);
                  replace(
                    fnPath,
                    t.callExpression(createRef, [t.stringLiteral(id)]),
                    fnPath.node.id?.name,
                  );
                }
                fnPath.skip();
              },
            });
          }
          if (functions.length === 0) return;
          found(functions);
          const specifiers = [t.importSpecifier(createRef, t.identifier("createServerReference"))];
          if (target === "server")
            specifiers.push(
              t.importSpecifier(registerRef, t.identifier("registerServerReference")),
            );
          const lastImport = (program.get("body") as any[])
            .filter((statement) => statement.isImportDeclaration())
            .pop();
          const nodes = [t.importDeclaration(specifiers, t.stringLiteral(RUNTIME)), ...hoisted];
          if (lastImport) lastImport.insertAfter(nodes);
          else program.unshiftContainer("body", nodes);
          if (target === "client") {
            // Drop top-level bindings only the removed server bodies referenced (imports and literal consts).
            for (let changed = true; changed;) {
              changed = false;
              program.scope.crawl();
              for (const name of dropped) {
                const binding = program.scope.getBinding(name);
                if (!binding || binding.referenced) continue;
                if (binding.kind === "module") {
                  const declaration = binding.path.parentPath;
                  binding.path.remove();
                  if (declaration.node.specifiers.length === 0) declaration.remove();
                } else if (
                  binding.path.isVariableDeclarator() &&
                  binding.path.parentPath.parentPath.isProgram() &&
                  t.isLiteral(binding.path.node.init ?? t.nullLiteral())
                )
                  binding.path.remove();
                else continue;
                changed = true;
                dropped.delete(name);
              }
            }
          }
        },
      },
    },
  });
}
