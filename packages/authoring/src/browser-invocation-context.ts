import { posix } from "node:path";
import ts from "@typescript/typescript6";

/** Browser-only source forms whose request provenance cannot yet be proved. */
export type BrowserContextRefusalReason =
  | "unsupported-function-form"
  | "opaque-callback-boundary"
  | "opaque-thenable-boundary"
  | "unsupported-server-render";

function sourceErrorMessage(module: string, detail: string): string {
  return `server module ${JSON.stringify(module)} cannot keep its request in the browser runtime: ${detail}`;
}

export class BrowserContextSourceError extends Error {
  constructor(
    readonly module: string,
    readonly reason: BrowserContextRefusalReason,
    detail: string,
  ) {
    super(sourceErrorMessage(module, detail));
    this.name = "BrowserContextSourceError";
  }
}

function isFunction(
  node: ts.Node,
): node is ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction {
  return (
    ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
  );
}

function isStatic(member: ts.ClassElement): boolean {
  return (
    ts.canHaveModifiers(member) &&
    (ts.getModifiers(member) ?? []).some(
      (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
    )
  );
}

/** The key a property name spells in source, `["then"]` included; undefined when only the run time knows it. */
function staticKeyOf(name: ts.PropertyName): string | undefined {
  if (!ts.isComputedPropertyName(name)) {
    return ts.isPrivateIdentifier(name) ? undefined : name.text;
  }
  let key = name.expression;
  while (ts.isParenthesizedExpression(key)) key = key.expression;
  return ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : undefined;
}

/** Whether only the run time knows if this object literal ends up with a callable `then`. */
function hasRuntimeShape(literal: ts.ObjectLiteralExpression): boolean {
  return literal.properties.some(
    (property) =>
      ts.isSpreadAssignment(property) ||
      (property.name !== undefined && staticKeyOf(property.name) === undefined) ||
      // `{ __proto__: value }` sets the prototype, so `then` may be inherited.
      (ts.isPropertyAssignment(property) &&
        !ts.isComputedPropertyName(property.name) &&
        staticKeyOf(property.name) === "__proto__"),
  );
}

/** A value that cannot be callable, so a member called `then` holding it makes no thenable. */
function isPlainData(node: ts.Expression): boolean {
  const value = withoutParentheses(node);
  return (
    ts.isStringLiteralLike(value) ||
    ts.isNumericLiteral(value) ||
    ts.isObjectLiteralExpression(value) ||
    ts.isArrayLiteralExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  );
}

/** `Object.fromEntries(…)`, also spelled `Object["fromEntries"]` or with parentheses. */
function isObjectFromEntries(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  const callee = withoutParentheses(node.expression);
  const named =
    (ts.isPropertyAccessExpression(callee) && callee.name.text === "fromEntries") ||
    (ts.isElementAccessExpression(callee) &&
      ts.isStringLiteral(callee.argumentExpression) &&
      callee.argumentExpression.text === "fromEntries");
  if (!named) return false;
  const receiver = withoutParentheses(callee.expression);
  return ts.isIdentifier(receiver) && receiver.text === "Object";
}

/** Whether this literal is the left side of a destructuring assignment, which builds no object. */
function isDestructuringTarget(node: ts.Expression): boolean {
  const parent = node.parent;
  if (ts.isBinaryExpression(parent)) {
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === node;
  }
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) {
    return parent.initializer === node;
  }
  if (ts.isPropertyAssignment(parent)) {
    return parent.initializer === node && isDestructuringTarget(parent.parent);
  }
  if (ts.isSpreadAssignment(parent) || ts.isSpreadElement(parent)) {
    return isDestructuringTarget(parent.parent as ts.Expression);
  }
  return ts.isArrayLiteralExpression(parent) && isDestructuringTarget(parent);
}

/** The key one destructuring element reads, when the source spells it. */
function destructuredKeyOf(node: ts.Node): string | undefined {
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const key = node.propertyName ?? node.name;
    return ts.isObjectBindingPattern(key) || ts.isArrayBindingPattern(key)
      ? undefined
      : staticKeyOf(key);
  }
  return (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    ts.isObjectLiteralExpression(node.parent) &&
    isDestructuringTarget(node.parent)
    ? staticKeyOf(node.name)
    : undefined;
}

function withoutParentheses(expression: ts.Expression): ts.Expression {
  let node = expression;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}

function identifiersOf(source: ts.SourceFile): ReadonlySet<string> {
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) found.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

export function fresh(used: Set<string>, stem: string): string {
  let name = stem;
  for (let suffix = 1; used.has(name); suffix += 1) name = `${stem}${suffix}`;
  used.add(name);
  return name;
}

export function runtimeSpecifier(outputPath: string): string {
  const relative = posix.relative(posix.dirname(outputPath), "__karst/runtime.js");
  return relative.startsWith(".") ? relative : `./${relative}`;
}

/** The publisher's local name for `createTransportQuery`, which wraps each retained server query. */
const TRANSPORT_QUERY_FACTORY = /^__karstTransportQuery\$\d+$/;

/** The assignments that can store a function in a member. */
const MEMBER_WRITES: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** Members that take a callback the engine or the host runs later, outside the request. */
const CALLBACK_MEMBERS: ReadonlySet<string> = new Set([
  "then",
  "catch",
  "finally",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask",
  "nextTick",
]);

/**
 * Promise methods other than `then`. A call of one on any receiver is read as a promise callback
 * position, so an authored member with one of these names refuses, as a `then` member does.
 */
const PROMISE_CALLBACK_MEMBERS: ReadonlySet<string> = new Set(["catch", "finally"]);
const PROMISE_MEMBER_REFUSAL =
  "a member named `catch` or `finally` would run an inline callback as a promise callback, with the request that passed it; rename the member";

const SCHEDULERS: readonly string[] = [
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask",
];

/**
 * Every name the module binds anywhere: a variable, parameter, pattern element, function, class,
 * import or catch binding. A global such as `setTimeout` is the engine's only when unbound here.
 */
function declaredNames(file: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node) ||
        ts.isClassExpression(node) ||
        ts.isImportClause(node) ||
        ts.isImportSpecifier(node) ||
        ts.isNamespaceImport(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** Every name bound with an initializer, by name, as the boundary checks read aliases. */
function aliasesOf(file: ts.SourceFile): Map<string, ts.Expression> {
  const aliases = new Map<string, ts.Expression>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      aliases.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return aliases;
}

function resolveAlias(
  aliases: ReadonlyMap<string, ts.Expression>,
  expression: ts.Expression,
  seen = new Set<string>(),
): ts.Expression {
  const node = withoutParentheses(expression);
  if (!ts.isIdentifier(node) || seen.has(node.text)) return node;
  const target = aliases.get(node.text);
  if (target === undefined) return node;
  seen.add(node.text);
  return resolveAlias(aliases, target, seen);
}

/** The member a property access names in source, when it is static. */
function staticMemberOf(expression: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteral(expression.argumentExpression))
    return expression.argumentExpression.text;
  return undefined;
}

/**
 * The argument positions where a listed scheduler or promise method takes its callback: a timer,
 * `queueMicrotask`, `process.nextTick`, `new Promise`, and `then`, `catch` or `finally` (also as
 * `then.call`). A global counts only when the module binds no name like it. `then`, `catch` and
 * `finally` count on any receiver, because the boundary checks refuse an authored member with one
 * of those names. The boundary checks require an inline function there.
 */
function schedulerCallbackPositions(
  call: ts.CallExpression | ts.NewExpression,
  resolve: (expression: ts.Expression) => ts.Expression,
  declared: ReadonlySet<string>,
): number[] {
  const global = (node: ts.Expression | undefined, name: string): boolean =>
    node !== undefined && ts.isIdentifier(node) && node.text === name && !declared.has(name);
  const callee = resolve(call.expression);
  if (ts.isIdentifier(callee)) {
    if (SCHEDULERS.some((name) => global(callee, name))) return [0];
    if (global(callee, "Promise") && ts.isNewExpression(call)) return [0];
  }
  const member = staticMemberOf(callee);
  if (member === undefined) return [];
  if (member === "then") return [0, 1];
  if (member === "catch" || member === "finally") return [0];
  const receiver =
    ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)
      ? resolve(callee.expression)
      : undefined;
  if (receiver === undefined) return [];
  if (SCHEDULERS.includes(member) && global(receiver, "globalThis")) return [0];
  if (member === "nextTick" && global(receiver, "process")) return [0];
  if (member === "call" && staticMemberOf(receiver) === "then") return [1, 2];
  return [];
}

/**
 * The inline functions passed where a listed scheduler or promise method takes its callback. The
 * engine calls them later with no request current, and they are the only functions whose frame
 * then takes the request of an enclosing frame: the frame of the call that scheduled them.
 */
function inlineSchedulerCallbacks(file: ts.SourceFile): ReadonlySet<ts.Node> {
  const aliases = aliasesOf(file);
  const declared = declaredNames(file);
  const resolve = (expression: ts.Expression): ts.Expression => resolveAlias(aliases, expression);
  const found = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const args = node.arguments ?? [];
      for (const position of schedulerCallbackPositions(node, resolve, declared)) {
        const arg = args[position];
        if (arg === undefined) continue;
        const callback = withoutParentheses(arg);
        if (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) found.add(callback);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * Packages whose calls the boundary checks below govern: Solid's and the Router's server APIs, and
 * drizzle, whose queries run through the database capability when awaited.
 */
const CHECKED_PACKAGES: ReadonlySet<string> = new Set([
  "@solidjs/web",
  "@solidjs/router",
  "drizzle-orm",
  "drizzle-orm/pg-core",
]);

/** The package, scheduler and thenable boundary checks of a browser server module. */
function inspectExternalBoundary(
  file: ts.SourceFile,
  outputPath: string,
  refuse: (reason: BrowserContextRefusalReason, detail: string) => never,
): void {
  const imports = new Map<string, { specifier: string; imported: string }>();
  const capabilityFunctions = new Set<string>();
  const transportQueryFactories = new Set<string>();
  const runtime = runtimeSpecifier(outputPath);
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier === runtime) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const binding of bindings.elements) {
          if (
            binding.propertyName?.text === "createTransportQuery" &&
            TRANSPORT_QUERY_FACTORY.test(binding.name.text)
          )
            transportQueryFactories.add(binding.name.text);
        }
      }
    }
    if (specifier.startsWith(".")) {
      if (specifier.includes("__karst/capabilities/")) {
        const bindings = statement.importClause?.namedBindings;
        if (bindings !== undefined && ts.isNamedImports(bindings)) {
          for (const binding of bindings.elements) capabilityFunctions.add(binding.name.text);
        }
      }
      continue;
    }
    // Any other package is not rewritten and reads no capability, as on Node: an authored
    // callback it runs during the call keeps the caller's request (the frame enters the current
    // one), and one it runs later has none, so a capability read there refuses
    // KST_CAPABILITY_USED_OUTSIDE_REQUEST. Only these have rules of their own below.
    if (!CHECKED_PACKAGES.has(specifier)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (statement.importClause?.name !== undefined) {
      imports.set(statement.importClause.name.text, { specifier, imported: "default" });
    }
    if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
      imports.set(bindings.name.text, { specifier, imported: "*" });
    } else if (bindings !== undefined && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        imports.set(binding.name.text, {
          specifier,
          imported: (binding.propertyName ?? binding.name).text,
        });
      }
    }
  }
  const aliases = new Map<string, ts.Expression>();
  const mutableAliases = new Set<string>();
  const assignments: ts.BinaryExpression[] = [];
  const collectAliases = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      aliases.set(node.name.text, node.initializer);
      const declarationList = node.parent;
      if (
        ts.isVariableDeclarationList(declarationList) &&
        (declarationList.flags & ts.NodeFlags.Const) === 0
      )
        mutableAliases.add(node.name.text);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      assignments.push(node);
    }
    ts.forEachChild(node, collectAliases);
  };
  collectAliases(file);
  const resolved = (expression: ts.Expression): ts.Expression => resolveAlias(aliases, expression);
  const staticMember = staticMemberOf;
  const declared = declaredNames(file);
  const rootImport = (
    expression: ts.Expression,
  ): { specifier: string; imported: string } | undefined => {
    const target = resolved(expression);
    const member = staticMember(target);
    let node: ts.Expression = target;
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      node = resolved(node.expression);
    }
    if (!ts.isIdentifier(node)) return undefined;
    const imported = imports.get(node.text);
    return imported === undefined
      ? undefined
      : {
          specifier: imported.specifier,
          imported: imported.imported === "*" ? (member ?? "*") : imported.imported,
        };
  };
  const isSchedulerReference = (expression: ts.Expression): boolean => {
    const target = resolved(expression);
    if (ts.isIdentifier(target))
      return SCHEDULERS.includes(target.text) && !declared.has(target.text);
    const member = staticMember(target);
    if (member === undefined) return false;
    if (["then", "catch", "finally"].includes(member)) return true;
    if (!(ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)))
      return false;
    const receiver = resolved(target.expression);
    return (
      ts.isIdentifier(receiver) &&
      !declared.has(receiver.text) &&
      ((receiver.text === "globalThis" && SCHEDULERS.includes(member)) ||
        (receiver.text === "process" && member === "nextTick"))
    );
  };
  const isBoundaryCallable = (expression: ts.Expression): boolean =>
    rootImport(expression) !== undefined || isSchedulerReference(expression);
  // The publisher rewrites a retained server query `query(source, name)` to
  // `__karstTransportQuery$N(query, source, name)`. Only that generated shape
  // passes the Router `query` import (direct or namespace member) as an argument.
  const isTransportQueryCall = (call: ts.CallExpression | ts.NewExpression): boolean => {
    if (
      !ts.isCallExpression(call) ||
      !ts.isIdentifier(call.expression) ||
      !transportQueryFactories.has(call.expression.text) ||
      call.arguments.length !== 3
    )
      return false;
    const routerQuery = call.arguments[0]!;
    const local = ts.isIdentifier(routerQuery)
      ? imports.get(routerQuery.text)
      : ts.isPropertyAccessExpression(routerQuery) &&
          routerQuery.name.text === "query" &&
          ts.isIdentifier(routerQuery.expression)
        ? imports.get(routerQuery.expression.text)
        : undefined;
    return (
      local?.specifier === "@solidjs/router" &&
      local.imported === (ts.isIdentifier(routerQuery) ? "query" : "*")
    );
  };
  // An imported or scheduler callable may be aliased as a const for direct
  // calls. Mutation or storage behind a container would lose that exact call
  // provenance, so refuse those forms before any browser bytes are published.
  for (const [name, initializer] of aliases) {
    if (mutableAliases.has(name) && isBoundaryCallable(initializer)) {
      refuse(
        "opaque-callback-boundary",
        `\`let\` or \`var\` alias ${name} of a package import or scheduler hides its callback checks; use const or call it directly`,
      );
    }
  }
  for (const assignment of assignments) {
    if (isBoundaryCallable(assignment.left) || isBoundaryCallable(assignment.right)) {
      refuse(
        "opaque-callback-boundary",
        "assigning a package import or scheduler to a variable hides its callback checks; call it directly",
      );
    }
  }
  const containsBoundaryCallableValue = (node: ts.Node): boolean => {
    if (ts.isExpression(node) && isBoundaryCallable(resolved(node))) return true;
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      // Nested too, as in `withLiveRefresh(query(...))`: only the transport factory's Router query
      // argument is admitted.
      const args = node.arguments ?? [];
      return (isTransportQueryCall(node) ? args.slice(1) : args).some(
        containsBoundaryCallableValue,
      );
    }
    return ts.forEachChild(node, containsBoundaryCallableValue) ?? false;
  };
  const moduleCallableNames = new Set<string>();
  const callbackBearingNames = new Set<string>();
  const containsFunction = (node: ts.Node): boolean => {
    if (isFunction(node) || ts.isMethodDeclaration(node) || ts.isClassLike(node)) return true;
    if (
      ts.isIdentifier(node) &&
      (moduleCallableNames.has(node.text) ||
        callbackBearingNames.has(node.text) ||
        capabilityFunctions.has(node.text))
    ) {
      return true;
    }
    return ts.forEachChild(node, containsFunction) ?? false;
  };
  for (const statement of file.statements) {
    if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      moduleCallableNames.add(statement.name.text);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.initializer !== undefined &&
          !callbackBearingNames.has(declaration.name.text) &&
          (isFunction(declaration.initializer) || containsFunction(declaration.initializer))
        ) {
          callbackBearingNames.add(declaration.name.text);
          changed = true;
        }
      }
    }
  }
  const schedulerCallbackPosition = (call: ts.CallExpression | ts.NewExpression): number[] => {
    const callee = resolved(call.expression);
    const member = staticMember(callee);
    if (
      member === "apply" &&
      (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
      staticMember(resolved(callee.expression)) === "then"
    ) {
      refuse(
        "opaque-callback-boundary",
        "`then.apply` hides which argument is the callback; call `then` directly",
      );
    }
    if (ts.isElementAccessExpression(callee) && member === undefined) {
      refuse(
        "opaque-callback-boundary",
        "a method call with a computed key may call `then` or a scheduler at run time; call a named method",
      );
    }
    return schedulerCallbackPositions(call, resolved, declared);
  };
  const inlineCallback = (node: ts.Expression): boolean => {
    let current = node;
    while (ts.isParenthesizedExpression(current)) current = current.expression;
    return ts.isArrowFunction(current) || ts.isFunctionExpression(current);
  };
  const visit = (node: ts.Node, inFunction: boolean): void => {
    // A class member body runs when called; an instance field initializer runs at construction.
    if (
      isFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isAccessor(node) ||
      ts.isConstructorDeclaration(node) ||
      (ts.isPropertyDeclaration(node) && !isStatic(node))
    )
      inFunction = true;
    if (ts.isClassLike(node)) {
      for (const member of node.members) {
        if (member.name === undefined) continue;
        if (ts.isComputedPropertyName(member.name)) {
          refuse(
            "opaque-thenable-boundary",
            "a class member with a computed key may be named `then` at run time; give the member a fixed name",
          );
        }
        if (staticKeyOf(member.name) === "then") {
          refuse(
            "opaque-thenable-boundary",
            "a class member named `then` makes the class a thenable, whose `then` the engine calls outside the request",
          );
        }
        if (PROMISE_CALLBACK_MEMBERS.has(staticKeyOf(member.name) ?? "")) {
          refuse("opaque-thenable-boundary", PROMISE_MEMBER_REFUSAL);
        }
      }
    }
    // A subclass inherits the base's callback and thenable behavior, so a class may not extend a
    // package import or a scheduler, as in `class R extends createRoot {}` then `new R(cb)`.
    if (
      ts.isClassLike(node) &&
      node.heritageClauses?.some((clause) =>
        clause.types.some((type) => containsBoundaryCallableValue(type.expression)),
      )
    ) {
      refuse(
        "opaque-callback-boundary",
        "a class extending a package import or scheduler inherits callbacks the rewrite cannot see",
      );
    }
    // A literal whose keys only the run time knows gets a run-time check from the rewrite below.
    if (
      ts.isObjectLiteralExpression(node) &&
      !isDestructuringTarget(node) &&
      node.properties.some(
        (property) =>
          property.name !== undefined &&
          staticKeyOf(property.name) === "then" &&
          !(ts.isPropertyAssignment(property) && isPlainData(property.initializer)),
      )
    ) {
      refuse(
        "opaque-thenable-boundary",
        "an object literal with a `then` member is a thenable, whose `then` the engine calls outside the request",
      );
    }
    if (
      ts.isObjectLiteralExpression(node) &&
      !isDestructuringTarget(node) &&
      node.properties.some(
        (property) =>
          property.name !== undefined &&
          PROMISE_CALLBACK_MEMBERS.has(staticKeyOf(property.name) ?? "") &&
          !(ts.isPropertyAssignment(property) && isPlainData(property.initializer)),
      )
    ) {
      refuse("opaque-thenable-boundary", PROMISE_MEMBER_REFUSAL);
    }
    // Destructuring would hide what these names keep visible to the callback checks below.
    const destructuredKey = destructuredKeyOf(node);
    if (destructuredKey !== undefined && CALLBACK_MEMBERS.has(destructuredKey)) {
      refuse(
        "opaque-callback-boundary",
        `destructuring \`${destructuredKey}\` hides where its callback goes; call it as a member`,
      );
    }
    // These checks read the source's direct spellings, so a boundary still publishes through
    // `const { [K]: st } = globalThis`, `const { ...g } = globalThis; g.setTimeout(late)`,
    // `const get = () => createRoot`, `const c = x ? createRoot : createRoot`,
    // `const { st = (() => setTimeout)() } = {}` and `const { st = get() } = {}` (FILE / COMMENT). A
    // callback handed through them runs with no current request, so its capability read refuses
    // KST_CAPABILITY_USED_OUTSIDE_REQUEST.
    if (
      ts.isVariableDeclaration(node) &&
      !ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      containsBoundaryCallableValue(node.initializer)
    ) {
      refuse(
        "opaque-callback-boundary",
        "destructuring a package import or scheduler hides its calls; call it as a member",
      );
    }
    if (
      (ts.isBindingElement(node) || ts.isParameter(node)) &&
      node.initializer !== undefined &&
      containsBoundaryCallableValue(node.initializer)
    ) {
      refuse(
        "opaque-callback-boundary",
        "a default holding a package import, scheduler or promise method hides its calls; call it directly",
      );
    }
    if (
      (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node)) &&
      containsBoundaryCallableValue(node)
    ) {
      refuse(
        "opaque-callback-boundary",
        "a package import, scheduler or promise method stored in an object or array loses its callback check; call it directly",
      );
    }
    if (
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      (ts.isBinaryExpression(node.parent) && node.parent.left === node
        ? isDestructuringTarget(node.parent)
        : isDestructuringTarget(node)) &&
      (staticMember(node) === "then" ||
        PROMISE_CALLBACK_MEMBERS.has(staticMember(node) ?? "") ||
        staticMember(node) === undefined)
    ) {
      refuse(
        "opaque-thenable-boundary",
        "destructuring into a `then`, `catch`, `finally` or computed member may create such a member at run time; bind a local first",
      );
    }
    if (ts.isBinaryExpression(node) && MEMBER_WRITES.has(node.operatorToken.kind)) {
      const left = withoutParentheses(node.left);
      if (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) {
        const member = staticMember(left);
        if (member === "then" && !isPlainData(node.right)) {
          refuse(
            "opaque-thenable-boundary",
            "assigning a `then` member makes the object a thenable, whose `then` the engine calls outside the request",
          );
        }
        if (PROMISE_CALLBACK_MEMBERS.has(member ?? "") && !isPlainData(node.right)) {
          refuse("opaque-thenable-boundary", PROMISE_MEMBER_REFUSAL);
        }
        // A plain `object[key] = value` gets a run-time check from the rewrite below.
        if (
          member === undefined &&
          (node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
            left.expression.kind === ts.SyntaxKind.SuperKeyword)
        ) {
          refuse(
            "opaque-thenable-boundary",
            "`??=`, `||=`, `&&=` or a `super` write to a computed key may create a `then` member at run time; use a plain `=` on an object",
          );
        }
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isBoundaryCallable(node.right)
    ) {
      refuse(
        "opaque-callback-boundary",
        "assigning a package import or scheduler to a member hides its callback checks; call it directly",
      );
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const args = node.arguments ?? [];
      if (
        (ts.isPropertyAccessExpression(node.expression) ||
          ts.isElementAccessExpression(node.expression)) &&
        ["bind", "call", "apply"].includes(staticMember(node.expression) ?? "") &&
        isBoundaryCallable(node.expression.expression)
      ) {
        refuse(
          "opaque-callback-boundary",
          "`bind`, `call` or `apply` on a package import or scheduler hides its callback position",
        );
      }
      if (
        ts.isCallExpression(node) &&
        (ts.isPropertyAccessExpression(node.expression) ||
          ts.isElementAccessExpression(node.expression)) &&
        ts.isIdentifier(node.expression.expression) &&
        ["Object", "Reflect"].includes(node.expression.expression.text) &&
        ["defineProperty", "set"].includes(staticMember(node.expression) ?? "") &&
        // The thenable checks are syntactic, so these still build a working thenable (FILE /
        // COMMENT): `Object.defineProperties`, `Object.create(_, descriptors)`, `Object.assign`,
        // `Object.setPrototypeOf`, a write to `__proto__`, `(Object).defineProperty`,
        // `globalThis.Object.fromEntries`, `Object.fromEntries.call`, `Object.fromEntries.apply`,
        // `const fe = Object.fromEntries`, an aliased `Object.defineProperty`, `new Proxy`, and
        // `{ __proto__: proxy }` whose `then` answer changes between the check and the use. Such a
        // `then` runs with no current request, so a capability read in it refuses KST_CAPABILITY_USED_OUTSIDE_REQUEST. That
        // does not isolate results: a thenable from request A kept in module state and awaited by
        // request B resolves B's await with A's result.
        // TypeScript emits each class field as `Object.defineProperty(target, "name", …)`
        // (`useDefineForClassFields` below ES2022); a literal key other than `then` is no thenable.
        !(
          staticMember(node.expression) === "defineProperty" &&
          args[1] !== undefined &&
          ts.isStringLiteral(args[1]) &&
          args[1].text !== "then" &&
          !PROMISE_CALLBACK_MEMBERS.has(args[1].text)
        )
      ) {
        refuse(
          "opaque-thenable-boundary",
          `${node.expression.expression.text}.${staticMember(node.expression)} may create a \`then\` member at run time; build the object with a literal`,
        );
      }
      const transportQuery = isTransportQueryCall(node);
      if (transportQuery && inFunction) {
        refuse(
          "opaque-callback-boundary",
          "Router query registration belongs to module evaluation",
        );
      }
      if ((transportQuery ? args.slice(1) : args).some(containsBoundaryCallableValue)) {
        refuse(
          "opaque-callback-boundary",
          "a package import, scheduler or promise method passed as an argument loses its callback check; call it directly",
        );
      }
      for (const position of schedulerCallbackPosition(node)) {
        if (args[position] !== undefined && !inlineCallback(args[position])) {
          refuse(
            "opaque-callback-boundary",
            "a scheduler or promise callback must be an inline function, so it keeps its request",
          );
        }
      }
      const external = rootImport(node.expression);
      if (external !== undefined) {
        const callback = args.some(containsFunction);
        const name = external.imported;
        if (
          inFunction &&
          external.specifier === "@solidjs/router" &&
          (name === "query" || name === "action")
        ) {
          refuse(
            "opaque-callback-boundary",
            `Router ${name} registration belongs to module evaluation`,
          );
        }
        const routerRegistration =
          !inFunction &&
          external.specifier === "@solidjs/router" &&
          (name === "query" || name === "action");
        if (callback && !routerRegistration) {
          refuse(
            "opaque-callback-boundary",
            `a function passed to ${external.specifier}#${name} would run outside the request`,
          );
        }
        if (
          external.specifier === "@solidjs/web" &&
          !["getRequestEvent", "createServerReference"].includes(name)
        ) {
          refuse("opaque-callback-boundary", `Solid's ${name} has no request handoff`);
        }
        if (
          external.specifier === "@solidjs/router" &&
          !["query", "action", "redirect", "revalidate"].includes(name)
        ) {
          refuse("opaque-callback-boundary", `the Router's ${name} has no request handoff`);
        }
        if (external.specifier === "drizzle-orm/pg-core" && inFunction) {
          refuse(
            "opaque-callback-boundary",
            "pg-core schema construction belongs to module evaluation",
          );
        }
      }
    }
    if (
      ts.isAwaitExpression(node) &&
      (ts.isCallExpression(node.expression) || ts.isNewExpression(node.expression))
    ) {
      const external = rootImport(node.expression.expression);
      if (external !== undefined) {
        refuse(
          "opaque-thenable-boundary",
          `awaiting a ${external.specifier} call may run its thenable outside the request; call an authored helper`,
        );
      }
    }
    ts.forEachChild(node, (child) => visit(child, inFunction));
  };
  visit(file, false);
}

/**
 * Hoisted functions, so a cyclic import that calls this module before it evaluates still has them.
 * The engine treats an object as a thenable only when its `then` is callable, so a data field
 * called `then` passes. A write refuses before it stores, because a stored `then` on a retained
 * object or a prototype would outlive the throw. Only a function can make a thenable, so only a
 * function write converts the key first, exactly once; `null[key] = fn` therefore converts `key`
 * before its TypeError, where plain JavaScript does not. Any other value writes natively. The
 * write helper reads the global `Reflect` by name, so a module-level
 * `const Reflect = { ownKeys: () => ["other"] }` stores `o.other` with no refusal (FILE / COMMENT):
 * it takes a deliberate shadow.
 */
function thenableChecks(checked: string, write: string | undefined, sourcePath: string): string {
  const message = sourceErrorMessage(
    sourcePath,
    "an object built with a computed key, spread, `__proto__` or Object.fromEntries, or written through a computed key, has a callable `then`, `catch` or `finally` at run time; the engine would call `then` outside the request, and the rewrite reads a `catch` or `finally` call as a promise callback",
  );
  const check = `function ${checked}(value) {
    if (typeof value.then !== "function" && typeof value.catch !== "function" &&
      typeof value.finally !== "function") return value;
    const error = new Error(${JSON.stringify(message)});
    error.code = "KST_BROWSER_RUNTIME_REQUEST_CONTEXT_UNSUPPORTED";
    error.fault = "user";
    throw error;
}
`;
  return write === undefined
    ? check
    : `${check}function ${write}(target, key, value) {
    if (typeof value !== "function") return target[key] = value;
    const property = Reflect.ownKeys({ [key]: 0 })[0];
    if (property === "then" || property === "catch" || property === "finally") ${checked}({ [property]: value });
    return target[property] = value;
}
`;
}

type FunctionWithBody =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.AccessorDeclaration
  | ts.ConstructorDeclaration;

/** The frame a function body runs in: its emitted variable. */
type Frame = { readonly name: string };

/** The runtime functions an emitted module calls, by their local names. */
export type InvocationFrameNames = {
  readonly capture: string;
  readonly enter: string;
  readonly suspend: string;
  readonly resume: string;
  readonly exit: string;
  readonly escape: string;
  readonly forAwait: string;
};

function isFunctionWithBody(node: ts.Node): node is FunctionWithBody {
  return (
    (ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isAccessor(node) ||
      ts.isConstructorDeclaration(node)) &&
    node.body !== undefined
  );
}

/** The loop a label chain names, when it is a `for await`. */
function labelledForAwait(node: ts.LabeledStatement): ts.ForOfStatement | undefined {
  let statement: ts.Statement = node;
  while (ts.isLabeledStatement(statement)) statement = statement.statement;
  return ts.isForOfStatement(statement) && statement.awaitModifier !== undefined
    ? statement
    : undefined;
}

/**
 * Emit browser request handoffs over the exact retained JavaScript module. The host keeps the
 * current request in one synchronous slot, and code between two suspension points cannot be
 * interrupted, so each call of an emitted function is a frame that:
 *
 * - at entry, enters its request and remembers the slot's value. The request is the caller's;
 *   with none current, an inline scheduler or promise callback takes the frame of the call that
 *   scheduled it, and any other function runs with no request. Both are fixed by then, and the
 *   frame never changes it. A throw that leaves the frame is reported against its request, else
 *   the enclosing frame's (attribution only);
 * - before every suspension (`await`, a `for await` step), puts the remembered value back;
 * - after every resumption (the value of that `await`, the start of every `catch` and `finally`,
 *   a `for await` body and the code after the loop), enters its request again;
 * - on every exit, puts the remembered value back (one `try/finally` around the body).
 *
 * Every other statement and expression is emitted unchanged, so public functions and imported
 * capability values keep their native identity. Only emitted frames and `withInvocation` set the
 * slot, so code this rewrite never saw (a package, `eval`) can lose the request but never leave
 * one set. Generators are refused: a sync caller resumes one, so its request would be the
 * resuming caller's, which a frame entered once cannot follow. `verifyInvocationFrames` checks
 * the printed bytes before they publish.
 */
export function browserInvocationContextModule(
  source: string,
  outputPath: string,
  sourcePath: string = outputPath,
): string {
  const file = ts.createSourceFile(
    outputPath,
    source,
    ts.ScriptTarget.ES2020,
    true,
    ts.ScriptKind.JS,
  );
  const used = new Set(identifiersOf(file));
  const names = {
    capture: fresh(used, "__karstCaptureInvocation"),
    enter: fresh(used, "__karstEnterInvocation"),
    suspend: fresh(used, "__karstSuspendInvocation"),
    resume: fresh(used, "__karstResumeInvocation"),
    exit: fresh(used, "__karstExitInvocation"),
    escape: fresh(used, "__karstEscapeInvocation"),
    forAwait: fresh(used, "__karstForAwaitInvocation"),
    streamSource: fresh(used, "__karstStreamSourceInvocation"),
    thrown: fresh(used, "__karstThrown"),
    checked: fresh(used, "__karstRefuseThenable"),
    write: fresh(used, "__karstWriteMember"),
  };
  let usesChecked = false;
  let usesWrite = false;
  let ordinal = 0;
  const refuse = (reason: BrowserContextRefusalReason, detail: string): never => {
    throw new BrowserContextSourceError(sourcePath, reason, detail);
  };
  // The package, scheduler and thenable boundary checks are unchanged; only statement forms differ.
  inspectExternalBoundary(file, outputPath, refuse);
  const scheduled = inlineSchedulerCallbacks(file);
  const declared = declaredNames(file);
  /** Whether evaluating `node` creates a scheduler callback outside every nested function body. */
  const schedulesHere = (node: ts.Node): boolean =>
    scheduled.has(node) ||
    (!isFunctionWithBody(node) && (ts.forEachChild(node, schedulesHere) ?? false));
  /**
   * Whether a parameter, pattern or instance field initializer needs a frame of its own. It runs in
   * the calling or constructing request, not in the enclosing frame, so a scheduler callback it
   * creates would fall back to the wrong frame. A class expression keeps its NamedEvaluation and is
   * not wrapped; a scheduler callback in its static parts refuses below.
   */
  const needsOwnFrame = (initializer: ts.Expression): boolean =>
    !ts.isClassExpression(withoutParentheses(initializer)) && schedulesHere(initializer);
  const f = ts.factory;
  const id = (name: string): ts.Identifier => f.createIdentifier(name);
  const call = (name: string, args: readonly ts.Expression[]): ts.CallExpression =>
    f.createCallExpression(id(name), undefined, args);
  const resumeStatement = (frame: Frame): ts.Statement =>
    f.createExpressionStatement(call(names.resume, [id(frame.name)]));
  const compiler = (context: ts.TransformationContext): ts.Transformer<ts.SourceFile> => {
    /**
     * `callTime`: the code runs in whichever request calls or constructs, not in `frame`'s request
     * (parameters, patterns in them, instance field initializers).
     */
    const visitor = (frame: Frame | undefined, callTime = false) => {
      /** `(() => initializer)()`: a frame entered in the request that runs the initializer. */
      const ownFrame = (initializer: ts.Expression): ts.Expression =>
        f.createCallExpression(
          f.createParenthesizedExpression(
            visitFunction(
              f.createArrowFunction(
                undefined,
                undefined,
                [],
                undefined,
                f.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
                initializer,
              ),
              frame,
            ) as ts.Expression,
          ),
          undefined,
          [],
        );
      const visit = (node: ts.Node): ts.VisitResult<ts.Node> => {
        if (isFunctionWithBody(node)) {
          if (callTime && scheduled.has(ts.getOriginalNode(node))) {
            refuse(
              "unsupported-function-form",
              "a scheduler or promise callback created while a class expression's static part or a parameter pattern's computed key runs has no frame of the request that runs it; create it in the function body",
            );
          }
          return visitFunction(node, frame, callTime);
        }
        if (
          callTime &&
          (ts.isParameter(node) || ts.isBindingElement(node)) &&
          node.initializer !== undefined &&
          needsOwnFrame(node.initializer)
        ) {
          const initializer = ownFrame(node.initializer);
          return ts.isParameter(node)
            ? f.updateParameterDeclaration(
                node,
                node.modifiers,
                node.dotDotDotToken,
                ts.visitNode(node.name, visit) as ts.BindingName,
                node.questionToken,
                node.type,
                initializer,
              )
            : f.updateBindingElement(
                node,
                node.dotDotDotToken,
                ts.visitNode(node.propertyName, visit) as ts.PropertyName | undefined,
                ts.visitNode(node.name, visit) as ts.BindingName,
                initializer,
              );
        }
        // A literal stream source runs its callbacks as the request that calls them, else the
        // last one that did (the runtime's `streamSourceInvocation`).
        if (
          ts.isNewExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "ReadableStream" &&
          !declared.has("ReadableStream") &&
          node.arguments?.[0] !== undefined &&
          ts.isObjectLiteralExpression(withoutParentheses(node.arguments[0]))
        ) {
          const [source, ...rest] = node.arguments;
          return f.updateNewExpression(node, node.expression, node.typeArguments, [
            call(names.streamSource, [ts.visitNode(source, visit) as ts.Expression]),
            ...rest.map((arg) => ts.visitNode(arg, visit) as ts.Expression),
          ]);
        }
        if (
          ts.isVariableDeclarationList(node) &&
          (node.flags & ts.NodeFlags.Using) !== 0 // AwaitUsing includes the Using bit
        ) {
          refuse(
            "unsupported-function-form",
            "a `using` declaration disposes at scope exit, a suspension this rewrite does not see",
          );
        }
        // Thenable run-time checks, unchanged from the expression rewrite.
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const left = withoutParentheses(node.left);
          if (ts.isElementAccessExpression(left) && !ts.isStringLiteral(left.argumentExpression)) {
            usesChecked = usesWrite = true;
            return call(names.write, [
              ts.visitNode(left.expression, visit) as ts.Expression,
              ts.visitNode(left.argumentExpression, visit) as ts.Expression,
              ts.visitNode(node.right, visit) as ts.Expression,
            ]);
          }
        }
        // Call-time code runs outside every frame, so it leaves and enters none.
        if (frame !== undefined && !callTime) {
          if (ts.isAwaitExpression(node)) {
            const operand = ts.visitNode(node.expression, visit) as ts.Expression;
            return call(names.resume, [
              id(frame.name),
              f.updateAwaitExpression(node, call(names.suspend, [id(frame.name), operand])),
            ]);
          }
          if (ts.isForOfStatement(node) && node.awaitModifier !== undefined) {
            return resumeAfter(forAwait(node, frame, visit), frame);
          }
          if (ts.isLabeledStatement(node)) {
            const loop = labelledForAwait(node);
            if (loop !== undefined) {
              const relabel = (statement: ts.Statement): ts.Statement =>
                ts.isLabeledStatement(statement)
                  ? f.updateLabeledStatement(
                      statement,
                      statement.label,
                      relabel(statement.statement),
                    )
                  : forAwait(loop, frame, visit);
              return resumeAfter(relabel(node), frame);
            }
          }
          if (ts.isCatchClause(node)) {
            const block = ts.visitNode(node.block, visit) as ts.Block;
            const binding = node.variableDeclaration;
            if (binding === undefined || ts.isIdentifier(binding.name)) {
              return f.updateCatchClause(
                node,
                binding,
                f.updateBlock(block, [resumeStatement(frame), ...block.statements]),
              );
            }
            // A catch pattern's defaults and getters run before the block; bind it after resuming.
            const caught = fresh(used, "__karstCaught");
            return f.updateCatchClause(
              node,
              f.createVariableDeclaration(id(caught)),
              f.createBlock(
                [
                  resumeStatement(frame),
                  f.createVariableStatement(
                    undefined,
                    f.createVariableDeclarationList(
                      [
                        f.createVariableDeclaration(
                          ts.visitNode(binding.name, visit) as ts.BindingName,
                          undefined,
                          undefined,
                          id(caught),
                        ),
                      ],
                      ts.NodeFlags.Let,
                    ),
                  ),
                  block,
                ],
                true,
              ),
            );
          }
          if (ts.isTryStatement(node) && node.finallyBlock !== undefined) {
            const visited = ts.visitEachChild(node, visit, context);
            return f.updateTryStatement(
              visited,
              visited.tryBlock,
              visited.catchClause,
              f.updateBlock(visited.finallyBlock!, [
                resumeStatement(frame),
                ...visited.finallyBlock!.statements,
              ]),
            );
          }
        }
        // An instance field initializer runs at construction, in the constructing caller's
        // request, not where the class was defined. One that schedules a callback runs as its own
        // frame, entered in that caller's request, so the callback falls back to it.
        if (ts.isPropertyDeclaration(node) && !isStatic(node) && node.initializer !== undefined) {
          return f.updatePropertyDeclaration(
            node,
            node.modifiers,
            ts.visitNode(node.name, visit) as ts.PropertyName,
            node.questionToken ?? node.exclamationToken,
            node.type,
            needsOwnFrame(node.initializer)
              ? ownFrame(node.initializer)
              : (ts.visitNode(node.initializer, visitor(frame, true)) as ts.Expression),
          );
        }
        const changed = ts.visitEachChild(node, visit, context);
        const builtAtRunTime =
          (ts.isObjectLiteralExpression(node) &&
            hasRuntimeShape(node) &&
            !isDestructuringTarget(node)) ||
          isObjectFromEntries(node);
        if (!builtAtRunTime) return changed;
        usesChecked = true;
        return call(names.checked, [changed as ts.Expression]);
      };
      return visit;
    };
    /** `try { loop } finally { resume }`: every way out of the loop re-enters before code after it runs. */
    const resumeAfter = (loop: ts.Statement, frame: Frame): ts.Statement =>
      f.createTryStatement(
        f.createBlock([loop], true),
        undefined,
        f.createBlock([resumeStatement(frame)], true),
      );
    /**
     * `for await (P of E) S` becomes `for await (const v of forAwait(frame, E)) { resume; P = v; S }`.
     * The iterator wrapper leaves the request after each `next()` and `return()` call, before the
     * engine awaits its result; the body re-enters before it binds `P`.
     */
    const forAwait = (
      node: ts.ForOfStatement,
      frame: Frame,
      visit: (node: ts.Node) => ts.VisitResult<ts.Node>,
    ): ts.ForOfStatement => {
      const value = fresh(used, "__karstValue");
      const initializer = node.initializer;
      const binding = ts.isVariableDeclarationList(initializer)
        ? f.createVariableStatement(
            undefined,
            f.createVariableDeclarationList(
              [
                f.createVariableDeclaration(
                  ts.visitNode(initializer.declarations[0]!.name, visit) as ts.BindingName,
                  undefined,
                  undefined,
                  id(value),
                ),
              ],
              initializer.flags & ts.NodeFlags.BlockScoped,
            ),
          )
        : f.createExpressionStatement(
            f.createParenthesizedExpression(
              f.createAssignment(ts.visitNode(initializer, visit) as ts.Expression, id(value)),
            ),
          );
      return f.updateForOfStatement(
        node,
        node.awaitModifier,
        f.createVariableDeclarationList(
          [f.createVariableDeclaration(id(value))],
          ts.NodeFlags.Const,
        ),
        call(names.forAwait, [
          id(frame.name),
          ts.visitNode(node.expression, visit) as ts.Expression,
        ]),
        f.createBlock(
          [resumeStatement(frame), binding, ts.visitNode(node.statement, visit) as ts.Statement],
          true,
        ),
      );
    };
    const visitFunction = (
      node: FunctionWithBody,
      outer: Frame | undefined,
      callTime = false,
    ): ts.Node => {
      if ("asteriskToken" in node && node.asteriskToken !== undefined) {
        refuse(
          "unsupported-function-form",
          "a generator resumes in whichever request calls next(), so it has no single request; return an array or use an async function",
        );
      }
      const frame: Frame = { name: fresh(used, `__karstFrame${ordinal++}`) };
      // With no request current, only a scheduler callback takes the request of the frame that
      // scheduled it; any other function runs with none rather than borrow one. Every frame takes
      // its enclosing frame's attribution, which only names the request a throw is reported to.
      const lends = scheduled.has(ts.getOriginalNode(node));
      // Parameters run in the caller's request before the body enters, and hold no suspension.
      const parameters = ts.visitNodes(
        node.parameters,
        visitor(outer, true),
      ) as ts.NodeArray<ts.ParameterDeclaration>;
      const body = node.body!;
      const statements = ts.isBlock(body)
        ? body.statements
        : f.createNodeArray([f.createReturnStatement(body)]);
      let prefix = statements.findIndex(
        (item) => !(ts.isExpressionStatement(item) && ts.isStringLiteral(item.expression)),
      );
      if (prefix < 0) prefix = statements.length;
      const inner = visitor(frame);
      const prologue = f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [
            f.createVariableDeclaration(
              id(frame.name),
              undefined,
              undefined,
              call(names.enter, [
                call(names.capture, []),
                outer === undefined ? f.createVoidZero() : id(outer.name),
                f.createNumericLiteral(lends ? 1 : 0),
              ]),
            ),
          ],
          ts.NodeFlags.Const,
        ),
      );
      const guarded = f.createTryStatement(
        f.createBlock(
          statements.slice(prefix).map((item) => ts.visitNode(item, inner) as ts.Statement),
          true,
        ),
        f.createCatchClause(
          f.createVariableDeclaration(id(names.thrown)),
          f.createBlock(
            [
              f.createExpressionStatement(call(names.escape, [id(frame.name), id(names.thrown)])),
              f.createThrowStatement(id(names.thrown)),
            ],
            true,
          ),
        ),
        f.createBlock([f.createExpressionStatement(call(names.exit, [id(frame.name)]))], true),
      );
      const block = f.createBlock([...statements.slice(0, prefix), prologue, guarded], true);
      if (ts.isFunctionDeclaration(node))
        return f.updateFunctionDeclaration(
          node,
          node.modifiers,
          node.asteriskToken,
          node.name,
          node.typeParameters,
          parameters,
          node.type,
          block,
        );
      if (ts.isFunctionExpression(node))
        return f.updateFunctionExpression(
          node,
          node.modifiers,
          node.asteriskToken,
          node.name,
          node.typeParameters,
          parameters,
          node.type,
          block,
        );
      if (ts.isArrowFunction(node))
        return f.updateArrowFunction(
          node,
          node.modifiers,
          node.typeParameters,
          parameters,
          node.type,
          node.equalsGreaterThanToken,
          block,
        );
      if (ts.isMethodDeclaration(node))
        return f.updateMethodDeclaration(
          node,
          node.modifiers,
          node.asteriskToken,
          ts.visitNode(node.name, visitor(outer, callTime)) as ts.PropertyName,
          node.questionToken,
          node.typeParameters,
          parameters,
          node.type,
          block,
        );
      if (ts.isGetAccessorDeclaration(node))
        return f.updateGetAccessorDeclaration(
          node,
          node.modifiers,
          ts.visitNode(node.name, visitor(outer, callTime)) as ts.PropertyName,
          parameters,
          node.type,
          block,
        );
      if (ts.isSetAccessorDeclaration(node))
        return f.updateSetAccessorDeclaration(
          node,
          node.modifiers,
          ts.visitNode(node.name, visitor(outer, callTime)) as ts.PropertyName,
          parameters,
          block,
        );
      return f.updateConstructorDeclaration(
        node as ts.ConstructorDeclaration,
        node.modifiers,
        parameters,
        block,
      );
    };
    return (root) => {
      const statements = root.statements.map(
        (statement) => ts.visitNode(statement, visitor(undefined)) as ts.Statement,
      );
      const specifiers = (
        [
          ["captureInvocation", names.capture],
          ["enterInvocation", names.enter],
          ["suspendInvocation", names.suspend],
          ["resumeInvocation", names.resume],
          ["exitInvocation", names.exit],
          ["escapeInvocation", names.escape],
          ["forAwaitInvocation", names.forAwait],
          ["streamSourceInvocation", names.streamSource],
        ] as const
      ).map(([exported, local]) => f.createImportSpecifier(false, id(exported), id(local)));
      const importStatement = f.createImportDeclaration(
        undefined,
        f.createImportClause(false, undefined, f.createNamedImports(specifiers)),
        f.createStringLiteral(runtimeSpecifier(outputPath)),
      );
      return f.updateSourceFile(root, [importStatement, ...statements]);
    };
  };
  const transformed = ts.transform(file, [compiler]);
  try {
    const printed = ts
      .createPrinter({ removeComments: true })
      .printFile(transformed.transformed[0]!);
    verifyInvocationFrames(printed, outputPath, names);
    const checks = usesChecked
      ? thenableChecks(names.checked, usesWrite ? names.write : undefined, sourcePath)
      : "";
    return `${printed}\n${checks}`;
  } finally {
    transformed.dispose();
  }
}

/**
 * The safety argument as a check on the printed bytes, which it reparses. A miss is a rewrite bug,
 * so it throws an internal error rather than a user refusal, and nothing publishes. It requires:
 *
 * - request selection: every function body is
 *   `directives; const F = enter(capture(), O, L); try …`, where `O` is the enclosing function's
 *   own frame variable (`void 0` outside every function) and `L` is `1` only for an inline
 *   callback where a listed scheduler or promise method takes one, else `0`. Only `L` 1 lends
 *   `O`'s request; `O` otherwise gives only the attribution a throw is reported with. A lending
 *   callback is not created where parameters or an instance field initializer run, whose request
 *   is the caller's, not the enclosing frame's. Each frame's request is then the caller's or a
 *   fixed scheduling frame's, and no generator exists, the one kind of call a sync caller can
 *   resume after entry;
 * - slot bookkeeping: that `try` ends in `finally { exit(F); }`, and every `await` operand and
 *   `for await` iterable inside the body leaves through that same `F`.
 */
export function verifyInvocationFrames(
  printed: string,
  outputPath: string,
  names: InvocationFrameNames,
): void {
  const file = ts.createSourceFile(
    outputPath,
    printed,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const fail = (node: ts.Node, what: string): never => {
    throw new Error(
      `browser invocation rewrite left ${what} at ${outputPath}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
    );
  };
  /** Whether `node` is `name(frame, …)`. */
  const callsName = (node: ts.Node | undefined, name: string, frame: string): boolean =>
    node !== undefined &&
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === name &&
    node.arguments[0] !== undefined &&
    ts.isIdentifier(node.arguments[0]) &&
    node.arguments[0].text === frame;
  /** Whether `node` is `enter(capture(), outer, lends)`: `outer` lends its request only if `lends`. */
  const entersFrom = (node: ts.Expression, outer: string | undefined, lends: boolean): boolean => {
    if (
      !ts.isCallExpression(node) ||
      !ts.isIdentifier(node.expression) ||
      node.expression.text !== names.enter ||
      node.arguments.length !== 3
    )
      return false;
    const [captured, fallback, flag] = node.arguments as unknown as [
      ts.Expression,
      ts.Expression,
      ts.Expression,
    ];
    if (!ts.isNumericLiteral(flag) || flag.text !== (lends ? "1" : "0")) return false;
    const capturedOk =
      ts.isCallExpression(captured) &&
      ts.isIdentifier(captured.expression) &&
      captured.expression.text === names.capture &&
      captured.arguments.length === 0;
    const fallbackOk =
      outer === undefined
        ? ts.isVoidExpression(fallback) && ts.isNumericLiteral(fallback.expression)
        : ts.isIdentifier(fallback) && fallback.text === outer;
    return capturedOk && fallbackOk;
  };
  /** The frame variable a function body opens, when its shape is exactly the guarded one. */
  const frameOf = (
    body: ts.Block,
    outer: string | undefined,
    lends: boolean,
  ): string | undefined => {
    let index = 0;
    while (
      index < body.statements.length &&
      ts.isExpressionStatement(body.statements[index]!) &&
      ts.isStringLiteral((body.statements[index] as ts.ExpressionStatement).expression)
    )
      index += 1;
    const prologue = body.statements[index];
    const guarded = body.statements[index + 1];
    if (body.statements.length !== index + 2 || prologue === undefined || guarded === undefined)
      return undefined;
    if (!ts.isVariableStatement(prologue) || !ts.isTryStatement(guarded)) return undefined;
    const list = prologue.declarationList;
    const declaration = list.declarations[0];
    if (
      list.declarations.length !== 1 ||
      (list.flags & ts.NodeFlags.Const) === 0 ||
      declaration === undefined ||
      !ts.isIdentifier(declaration.name) ||
      declaration.initializer === undefined ||
      !entersFrom(declaration.initializer, outer, lends)
    )
      return undefined;
    const frame = declaration.name.text;
    const closing = guarded.finallyBlock?.statements;
    return closing?.length === 1 &&
      ts.isExpressionStatement(closing[0]!) &&
      callsName(closing[0].expression, names.exit, frame)
      ? frame
      : undefined;
  };
  const scheduled = inlineSchedulerCallbacks(file);
  const prologues = new Set<ts.Node>();
  const frameCalls = new Set([
    names.resume,
    names.suspend,
    names.exit,
    names.escape,
    names.forAwait,
  ]);
  /** `callTime`: code that runs in the calling or constructing request, not in `frame`'s. */
  const visit = (node: ts.Node, frame: string | undefined, callTime: boolean): void => {
    if (isFunctionWithBody(node)) {
      if ("asteriskToken" in node && node.asteriskToken !== undefined) fail(node, "a generator");
      const callback = scheduled.has(node);
      if (callback && callTime)
        fail(node, "a scheduler callback created where a call's parameters run");
      const name = frameOf(node.body as ts.Block, frame, callback);
      if (name === undefined) fail(node, "a function without its fixed, exit-guarded frame");
      const body = node.body as ts.Block;
      const prologue = body.statements.find(ts.isVariableStatement)!;
      prologues.add(prologue.declarationList.declarations[0]!.initializer!);
      // A computed member key evaluates where the object or class does; the parameters evaluate
      // in the caller's request before the body enters. Neither suspends.
      if (node.name !== undefined) visit(node.name, frame, callTime);
      for (const parameter of node.parameters) visit(parameter, frame, true);
      ts.forEachChild(node.body!, (child) => visit(child, name, false));
      return;
    }
    if (ts.isPropertyDeclaration(node) && !isStatic(node)) {
      visit(node.name, frame, callTime);
      if (node.initializer !== undefined) visit(node.initializer, frame, true);
      return;
    }
    // Only a frame's own body leaves or enters it, and only its prologue opens one.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const callee = node.expression.text;
      if (callee === names.enter && !prologues.has(node))
        fail(node, "a frame opened outside a prologue");
      if (
        frameCalls.has(callee) &&
        (callTime || frame === undefined || !callsName(node, callee, frame))
      )
        fail(node, "a frame call naming another frame");
    }
    if (frame !== undefined) {
      if (ts.isAwaitExpression(node) && !callsName(node.expression, names.suspend, frame))
        fail(node, "an unguarded await");
      if (
        ts.isForOfStatement(node) &&
        node.awaitModifier !== undefined &&
        !callsName(node.expression, names.forAwait, frame)
      )
        fail(node, "an unguarded for await");
    }
    if (ts.isYieldExpression(node)) fail(node, "a yield");
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Using) !== 0)
      fail(node, "a using declaration");
    ts.forEachChild(node, (child) => visit(child, frame, callTime));
  };
  visit(file, undefined, false);
}
