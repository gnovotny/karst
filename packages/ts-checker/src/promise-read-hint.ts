/**
 * A hint on a type error that reads a Promise where JSX needs its value, such as a Router query
 * called in `<For each={rows()}>`: the fix is a memo in the component, `createMemo(() => rows())`,
 * whose read is the settled value. A local that holds a query's Promise and is then called,
 * `const rows = tasks(); … rows()`, takes the memo at its declaration instead. Works only on rows
 * the checker already produced.
 */
import ts from "@typescript/typescript6";
import type { VerdictDiagnostic } from "./verdict";

/**
 * A JSX attribute value of Promise type: `Type 'Promise<…>' is not assignable to type '…'` as the
 * headline or as an overload's own error, never a nested property's detail.
 */
const PROMISE_VALUE =
  /^\s*(?:Argument of type|Type) 'Promise<.*>' is not assignable to (?:parameter of )?type '(.*)'\.$/u;
/** A member read on a Promise: `Property 'x' does not exist on type 'Promise<…>'`. */
const PROMISE_MEMBER = /^Property '[^']+' does not exist on type 'Promise<.*>'\.$/u;
/** Rows on the `Accessor<any>` a `<For>` item becomes once `each` matches no overload. */
const FALLBACK_ITEM =
  /^(?:Property '[^']+' does not exist on type 'Accessor<any>'|(?:Argument of type|Type) 'Accessor<any>' is not assignable to )/u;
/** Solid's control-flow components, whose attributes take values; any other component may take a function. */
const FLOW_COMPONENTS: ReadonlySet<string> = new Set(["For", "Show", "Match", "Repeat"]);

interface Hint {
  /** The Promise-valued expression the memo reads. */
  readonly read: ts.Expression;
  /** The source around `read` that the agent rewrites, shown before and after. */
  readonly site: ts.Node;
  /** The function whose body takes the memo. */
  readonly host: ts.SignatureDeclaration;
  /** The `<For>` without `keyed` whose `each` is `read`: its fallback item rows are consequences. */
  readonly forElement?: ts.JsxElement;
}

/** A call on a local holding a Promise: TS2349 `This expression is not callable. Type 'Promise<…>' …`. */
const PROMISE_CALL =
  /^This expression is not callable\.\n\s*Type 'Promise<.*>' has no call signatures\.$/u;

/** `const rows = tasks();` in a component body, then `rows()`. */
interface PromiseLocal {
  /** The call on the local that the row reports. */
  readonly read: ts.CallExpression;
  /** The `const` statement that the memo replaces. */
  readonly statement: ts.VariableStatement;
  readonly name: string;
  /** The call whose Promise the local holds. */
  readonly initializer: ts.CallExpression;
}

/**
 * Prepend the memo hint to each Promise-read row of one file batch, and drop the rows that follow
 * from it: rows on the `Accessor<any>` item inside a hinted `<For>` without `keyed`, and further rows on
 * the same read or on calls of the same hinted local. A hinted row always remains, so the verdict
 * stays refused. Without a `Promise<` row the batch is returned as it is.
 */
export function hintPromiseReads(
  diagnostics: VerdictDiagnostic[],
  sourceFileOf: (path: string) => ts.SourceFile | undefined,
  offsetOf: (source: string, line: number, col: number) => number | undefined,
): VerdictDiagnostic[] {
  const candidate = (row: VerdictDiagnostic) =>
    row.code === "KST_TYPE_ERROR" && row.message.includes("Promise<");
  if (!diagnostics.some(candidate)) return diagnostics;
  const locate = (row: VerdictDiagnostic) => {
    if (row.code !== "KST_TYPE_ERROR" || row.file === undefined) return undefined;
    if (row.line === undefined || row.col === undefined) return undefined;
    const sourceFile = sourceFileOf(row.file);
    if (sourceFile === undefined) return undefined;
    const offset = offsetOf(sourceFile.text, row.line, row.col);
    return offset === undefined ? undefined : { file: row.file, sourceFile, offset };
  };
  const hinted = new Map<number, string>();
  const reads = new Set<string>();
  /** Memo names already given per host and read text, for a shorter repeat hint. */
  const memos = new Map<string, string>();
  /** Memo names handed out per file, taken for later reads. */
  const names = new Map<string, Set<string>>();
  const forRanges: { readonly file: string; readonly start: number; readonly end: number }[] = [];
  diagnostics.forEach((row, index) => {
    if (!candidate(row)) return;
    const at = locate(row);
    if (at === undefined) return;
    const local = promiseLocal(row, at.sourceFile, at.offset);
    if (local !== undefined) {
      // Every call on the local is fixed at its declaration: hint the first, drop the rest.
      const localKey = `${at.file}:local:${local.statement.getStart(at.sourceFile)}`;
      hinted.set(index, reads.has(localKey) ? "" : localHintText(local, at.sourceFile));
      reads.add(localKey);
      return;
    }
    const hint = promiseRead(row, at.sourceFile, at.offset);
    if (hint === undefined) return;
    const readKey = `${at.file}:${hint.read.getStart(at.sourceFile)}`;
    if (reads.has(readKey)) {
      hinted.set(index, "");
      return;
    }
    reads.add(readKey);
    const memoKey = `${at.file}:${hint.host.pos}:${hint.read.getText(at.sourceFile)}`;
    const given = memos.get(memoKey);
    const taken = names.get(at.file) ?? new Set<string>();
    const name = given ?? memoName(hint.read, at.sourceFile.text, taken);
    taken.add(name);
    names.set(at.file, taken);
    memos.set(memoKey, name);
    hinted.set(index, hintText(hint, at.sourceFile, name, given !== undefined));
    if (hint.forElement !== undefined)
      forRanges.push({
        file: at.file,
        start: hint.forElement.openingElement.end,
        end: hint.forElement.closingElement.getStart(at.sourceFile),
      });
  });
  if (hinted.size === 0) return diagnostics;
  const result: VerdictDiagnostic[] = [];
  diagnostics.forEach((row, index) => {
    const text = hinted.get(index);
    if (text === "") return;
    if (text !== undefined) {
      result.push({ ...row, message: `${text}\n${row.message}` });
      return;
    }
    if (forRanges.length > 0 && FALLBACK_ITEM.test(row.message)) {
      const at = locate(row);
      if (
        at !== undefined &&
        forRanges.some(
          (range) => range.file === at.file && at.offset >= range.start && at.offset < range.end,
        )
      )
        return;
    }
    result.push(row);
  });
  return result;
}

/** The expected type of a whole-value Promise mismatch in `message`, if it has one. */
function promiseValueExpected(message: string): string | undefined {
  const lines = message.split("\n");
  for (const [index, line] of lines.entries()) {
    if (index > 0 && !lines[index - 1]!.endsWith("gave the following error.")) continue;
    const expected = PROMISE_VALUE.exec(line)?.[1];
    if (expected !== undefined) return expected;
  }
  return undefined;
}

/** The innermost node path containing `offset`, root first. */
function pathAt(sourceFile: ts.SourceFile, offset: number): ts.Node[] {
  const path: ts.Node[] = [sourceFile];
  let node: ts.Node = sourceFile;
  for (;;) {
    const child: ts.Node | undefined = node
      .getChildren(sourceFile)
      .find((candidate) => offset >= candidate.getStart(sourceFile) && offset < candidate.end);
    if (child === undefined) return path;
    path.push(child);
    node = child;
  }
}

function promiseRead(
  row: VerdictDiagnostic,
  sourceFile: ts.SourceFile,
  offset: number,
): Hint | undefined {
  const expected = promiseValueExpected(row.message);
  if (
    expected === undefined &&
    (row.tsCode !== 2339 || !PROMISE_MEMBER.test(row.message.split("\n", 1)[0]!))
  )
    return undefined;
  const path = pathAt(sourceFile, offset);
  if (expected !== undefined) {
    // A Promise where a function belongs is a call to drop, not a value to read.
    if (expected.includes("=>")) return undefined;
    const attribute = [...path].reverse().find(ts.isJsxAttribute);
    if (attribute === undefined || !ts.isIdentifier(attribute.name)) return undefined;
    const name = attribute.name.text;
    if (name === "ref" || /^on[A-Z]/u.test(name)) return undefined;
    const element = attribute.parent.parent;
    // A component prop may expect an accessor or other function under an alias name.
    const tag = ts.isIdentifier(element.tagName) ? element.tagName.text : undefined;
    if (tag === undefined || (!/^[a-z]/u.test(tag) && !FLOW_COMPONENTS.has(tag))) return undefined;
    const initializer = attribute.initializer;
    if (initializer === undefined || !ts.isJsxExpression(initializer)) return undefined;
    const read = initializer.expression;
    if (read === undefined) return undefined;
    if (offset >= attribute.name.end && offset !== read.getStart(sourceFile)) return undefined;
    const forElement =
      name === "each" &&
      tag === "For" &&
      ts.isJsxOpeningElement(element) &&
      !element.attributes.properties.some(
        (property) =>
          ts.isJsxAttribute(property) &&
          ts.isIdentifier(property.name) &&
          property.name.text === "keyed",
      )
        ? element.parent
        : undefined;
    return readable(read, attribute, forElement);
  }
  const member = path.at(-1);
  const access = path.at(-2);
  if (
    member === undefined ||
    access === undefined ||
    !ts.isPropertyAccessExpression(access) ||
    access.name !== member
  )
    return undefined;
  const object = access.expression;
  // `<Show when={q()}>{(value) => value().x}</Show>` (`value.x` when keyed): the read is the
  // `when` value.
  const parameter = ts.isIdentifier(object)
    ? object
    : ts.isCallExpression(object) &&
        object.arguments.length === 0 &&
        ts.isIdentifier(object.expression)
      ? object.expression
      : undefined;
  if (parameter !== undefined) {
    const when = showWhen(parameter.text, path);
    if (when !== undefined) return readable(when.read, when.site, undefined);
  }
  return readable(object, access, undefined);
}

/**
 * A call on a local that holds a Promise, `const rows = tasks(); … rows()`: TS2349 at the callee,
 * which names a `const` without a type, initialised by a call, in the body of the component whose
 * JSX makes the call outside handlers (as `readable` decides for the other reads).
 */
function promiseLocal(
  row: VerdictDiagnostic,
  sourceFile: ts.SourceFile,
  offset: number,
): PromiseLocal | undefined {
  if (row.tsCode !== 2349 || !PROMISE_CALL.test(row.message)) return undefined;
  const callee = pathAt(sourceFile, offset).at(-1);
  if (
    callee === undefined ||
    !ts.isIdentifier(callee) ||
    !ts.isCallExpression(callee.parent) ||
    callee.parent.expression !== callee
  )
    return undefined;
  const bound = binding(callee);
  if (bound === undefined) return undefined;
  const { declaration, statement } = bound;
  if (
    !ts.isIdentifier(declaration.name) ||
    declaration.type !== undefined ||
    declaration.initializer === undefined ||
    !ts.isCallExpression(declaration.initializer) ||
    (statement.declarationList.flags & ts.NodeFlags.Const) === 0 ||
    statement.declarationList.declarations.length !== 1 ||
    readable(callee.parent, callee.parent, undefined)?.host !== statement.parent.parent
  )
    return undefined;
  return {
    read: callee.parent,
    statement,
    name: declaration.name.text,
    initializer: declaration.initializer,
  };
}

/**
 * The variable declaration `name` refers to and its statement, innermost scope first, from syntax
 * alone; undefined when a parameter or loop variable declares it first, or no variable statement does.
 */
function binding(
  name: ts.Identifier,
):
  | { readonly declaration: ts.VariableDeclaration; readonly statement: ts.VariableStatement }
  | undefined {
  for (let scope: ts.Node | undefined = name.parent; scope !== undefined; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((p) => declares(p.name, name.text)))
      return undefined;
    if (
      (ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) &&
      scope.initializer !== undefined &&
      ts.isVariableDeclarationList(scope.initializer) &&
      scope.initializer.declarations.some((d) => declares(d.name, name.text))
    )
      return undefined;
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      const declaration = statement.declarationList.declarations.find((d) =>
        declares(d.name, name.text),
      );
      if (declaration !== undefined) return { declaration, statement };
    }
  }
  return undefined;
}

function declares(name: ts.BindingName, text: string): boolean {
  if (ts.isIdentifier(name)) return name.text === text;
  return name.elements.some(
    (element) => !ts.isOmittedExpression(element) && declares(element.name, text),
  );
}

/** The `when` attribute of the `<Show>`/`<Match>` whose child callback declares `name`. */
function showWhen(
  name: string,
  path: readonly ts.Node[],
): { readonly read: ts.Expression; readonly site: ts.JsxAttribute } | undefined {
  for (let index = path.length - 1; index > 0; index -= 1) {
    const callback = path[index]!;
    if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) continue;
    const declares = callback.parameters.some(
      (parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === name,
    );
    if (!declares) continue;
    const container = callback.parent;
    const element = container?.parent;
    if (
      container === undefined ||
      !ts.isJsxExpression(container) ||
      element === undefined ||
      !ts.isJsxElement(element) ||
      !ts.isIdentifier(element.openingElement.tagName) ||
      !["Show", "Match"].includes(element.openingElement.tagName.text)
    )
      return undefined;
    const when = element.openingElement.attributes.properties.find(
      (attribute): attribute is ts.JsxAttribute =>
        ts.isJsxAttribute(attribute) &&
        ts.isIdentifier(attribute.name) &&
        attribute.name.text === "when",
    );
    const read =
      when?.initializer !== undefined && ts.isJsxExpression(when.initializer)
        ? when.initializer.expression
        : undefined;
    return when === undefined || read === undefined ? undefined : { read, site: when };
  }
  return undefined;
}

const isJsx = (node: ts.Node): boolean =>
  ts.isJsxElement(node) ||
  ts.isJsxSelfClosingElement(node) ||
  ts.isJsxFragment(node) ||
  ts.isJsxExpression(node);

/**
 * The hint, when the read renders and a named component body can hold its memo: it is inside
 * JSX, a named function that is not a JSX callback encloses it, no handler or `ref` callback lies
 * between them (a handler awaits instead), and it names nothing a JSX callback declares.
 */
function readable(
  read: ts.Expression,
  site: ts.Node,
  forElement: ts.JsxElement | undefined,
): Hint | undefined {
  const chain = ancestors(read);
  if (!chain.some(isJsx)) return undefined;
  const host = enclosingFunction(read);
  if (host === undefined || hostOf(host) === undefined) return undefined;
  const callbackNames = new Set<string>();
  for (const node of chain.slice(chain.indexOf(host) + 1)) {
    if (!ts.isFunctionLike(node)) continue;
    if (ts.isJsxExpression(node.parent) && ts.isJsxAttribute(node.parent.parent)) return undefined;
    collectBindings(node, callbackNames);
  }
  if (references(read, callbackNames)) return undefined;
  return { read, site, host, ...(forElement === undefined ? {} : { forElement }) };
}

function ancestors(node: ts.Node): ts.Node[] {
  const chain: ts.Node[] = [];
  for (let current = node.parent; current !== undefined; current = current.parent)
    chain.unshift(current);
  return chain;
}

/** The function holding `node` that is not itself a JSX callback, if any. */
function enclosingFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (!ts.isFunctionLike(current)) continue;
    let outer = current.parent;
    while (outer !== undefined && !ts.isFunctionLike(outer) && !isJsx(outer)) outer = outer.parent;
    if (outer === undefined || ts.isFunctionLike(outer)) return current;
  }
  return undefined;
}

/**
 * A component-like host: a function declaration, a function bound to a `const`, a method, or an
 * anonymous default export. Any other function, such as a `createEffect` compute, is not one.
 */
function hostOf(
  node: ts.Node,
): { readonly name: string | undefined; readonly block: boolean } | undefined {
  if (ts.isFunctionDeclaration(node))
    return node.body === undefined ? undefined : { name: node.name?.text, block: true };
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const declaration = node.parent;
    const block = ts.isBlock(node.body);
    if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name))
      return { name: declaration.name.text, block };
    return ts.isExportAssignment(declaration) ? { name: undefined, block } : undefined;
  }
  if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.body !== undefined)
    return { name: node.name.text, block: true };
  return undefined;
}

function collectBindings(node: ts.Node, names: Set<string>): void {
  const visit = (current: ts.Node): void => {
    if (
      (ts.isParameter(current) ||
        ts.isVariableDeclaration(current) ||
        ts.isBindingElement(current)) &&
      ts.isIdentifier(current.name)
    )
      names.add(current.name.text);
    if (ts.isFunctionDeclaration(current) && current.name !== undefined)
      names.add(current.name.text);
    ts.forEachChild(current, visit);
  };
  visit(node);
}

function references(node: ts.Node, names: ReadonlySet<string>): boolean {
  if (names.size === 0) return false;
  let found = false;
  const visit = (current: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(current) && names.has(current.text)) {
      const parent = current.parent;
      const memberName =
        (ts.isPropertyAccessExpression(parent) && parent.name === current) ||
        (ts.isPropertyAssignment(parent) && parent.name === current);
      if (!memberName) found = true;
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

/** Whether `read` renders under a `<Loading>` boundary's children (not its `fallback`). */
function underLoading(read: ts.Node): boolean {
  for (let current = read.parent; current !== undefined; current = current.parent) {
    if (
      ts.isJsxAttribute(current) &&
      ts.isIdentifier(current.name) &&
      current.name.text === "fallback"
    ) {
      // Skip the element whose fallback this is.
      const owner = current.parent.parent;
      current = ts.isJsxOpeningElement(owner) ? owner.parent : owner;
      continue;
    }
    if (
      ts.isJsxElement(current) &&
      ts.isIdentifier(current.openingElement.tagName) &&
      current.openingElement.tagName.text === "Loading"
    )
      return true;
  }
  return false;
}

function hintText(hint: Hint, sourceFile: ts.SourceFile, name: string, repeat: boolean): string {
  const read = hint.read.getText(sourceFile);
  const siteStart = hint.site.getStart(sourceFile);
  const readStart = hint.read.getStart(sourceFile) - siteStart;
  const site = hint.site.getText(sourceFile);
  const rewritten = `${site.slice(0, readStart)}${name}()${site.slice(readStart + read.length)}`;
  const head = `Hint: \`${read}\` is a Promise; JSX needs its settled value.`;
  if (repeat)
    return `${head} With the \`${name}\` memo from the first hint, write \`${rewritten}\` in place of \`${site}\`.`;
  const host = hostOf(hint.host)!;
  const where = host.name === undefined ? "the component" : `\`${host.name}\``;
  const placement = host.block
    ? `In ${where}, before its \`return\`, add`
    : `Give ${where} a block body and, before its \`return\`, add`;
  const { memo, after } = settling(sourceFile, hint.read, name);
  return [
    `${head} ${placement} \`const ${name} = ${memo}(() => ${read});\` and write \`${rewritten}\` in place of \`${site}\`.`,
    ...after,
  ].join(" ");
}

function localHintText(local: PromiseLocal, sourceFile: ts.SourceFile): string {
  const { name } = local;
  const call = local.initializer.getText(sourceFile);
  const { memo, after } = settling(sourceFile, local.read, name);
  return [
    `Hint: \`${name}\` holds the Promise that \`${call}\` returned. Write \`const ${name} = ${memo}(() => ${call});\` in place of \`${local.statement.getText(sourceFile)}\`; the existing \`${name}()\` reads then return the settled value.`,
    ...after,
  ].join(" ");
}

/**
 * The local name of `createMemo`, and the sentences after the rewrite: the boundary around reads of
 * `name()` unless `read` is under a `<Loading>`, and the `solid-js` imports the file lacks.
 */
function settling(
  sourceFile: ts.SourceFile,
  read: ts.Node,
  name: string,
): { readonly memo: string; readonly after: readonly string[] } {
  const imported = solidImports(sourceFile);
  const boundary = !underLoading(read);
  const missing = ["createMemo", ...(boundary ? ["Errored", "Loading"] : [])].filter(
    (export_) => !imported.has(export_),
  );
  return {
    memo: imported.get("createMemo") ?? "createMemo",
    after: [
      ...(boundary
        ? [
            `Put the JSX that reads \`${name}()\` inside \`<Errored fallback={…}><Loading fallback={…}>…</Loading></Errored>\`.`,
          ]
        : []),
      ...(missing.length === 0 ? [] : [`Import ${listed(missing)} from "solid-js".`]),
    ],
  };
}

function listed(names: readonly string[]): string {
  const quoted = names.map((name) => `\`${name}\``);
  return quoted.length === 1
    ? quoted[0]!
    : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)!}`;
}

/** `rows()` → `rowsValue`, numbered past any name the file uses or `taken` holds. */
function memoName(read: ts.Expression, text: string, taken: ReadonlySet<string>): string {
  const callee = ts.isCallExpression(read) ? read.expression : read;
  const base = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : "loaded";
  for (let suffix = 1; ; suffix += 1) {
    const name = `${base}Value${suffix === 1 ? "" : suffix}`;
    const pattern = name.replace(/\$/gu, "\\$");
    if (taken.has(name)) continue;
    if (!new RegExp(`(?<![\\w$])${pattern}(?![\\w$])`, "u").test(text)) return name;
  }
}

/** The value imports from `solid-js`: export name to local name. */
function solidImports(sourceFile: ts.SourceFile): ReadonlyMap<string, string> {
  const imported = new Map<string, string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "solid-js" ||
      statement.importClause?.isTypeOnly === true
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements)
      if (!element.isTypeOnly)
        imported.set((element.propertyName ?? element.name).text, element.name.text);
  }
  return imported;
}
