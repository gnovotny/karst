/**
 * The attachment binding facts the identity transform computed from Babel scopes before the NF
 * pass (`attachmentDeclarationFactsV1`) replaced them: the oracle of the standing differential
 * test (`attachment-binding-facts.test.ts`) and the Babel arm of its speed gate
 * (`attachment-binding-facts-cost.test.ts`).
 *
 * Copied from the transform as it stood: a snapshot of every non-program scope (`factOf` per
 * binding), then one walk per host from its function scope up to the program, innermost name
 * first. A host is the declaration's slot function or a function child of a `solid-js`
 * single-render control. Facts are keyed by host site as the NF pass keys them.
 */
import { parseSync, traverse, types as t, type NodePath } from "@babel/core";
import type { AttachmentBindingKind, AuthoredSiteRef } from "@karst/atlas";
import type { AttachmentBindingFactV1, AttachmentHostBindingsV1 } from "@karst/nf-core";
import type { clientAttachmentHostBindingsV1 } from "../src/compile/client-input";

type Row = Parameters<typeof clientAttachmentHostBindingsV1>[0];

/** A Babel host: `shared` when it is one of several row callbacks of its control element. */
export interface BabelHostBindings extends AttachmentHostBindingsV1 {
  readonly shared: boolean;
}

/** Facts of `for`/`for...of` binders: Babel named the loop statement's row. */
export const LOOP_BINDER_FACTS = new WeakSet<AttachmentBindingFactV1>();
/** Parameter facts of one of several row callbacks of a control element: Babel named its row. */
export const SHARED_ROW_PARAMETER_FACTS = new WeakSet<AttachmentBindingFactV1>();
type Scope = NodePath["scope"];

const ROW_CONTROLS: ReadonlySet<string> = new Set([
  "Show",
  "For",
  "Switch",
  "Match",
  "Loading",
  "Errored",
]);

/**
 * The path from a declaring syntax's binder list to one bound identifier: `p<i>` for parameter i
 * or `d<i>` for declarator i, then `[<i>]` for an array-pattern element, `.<key>` for an
 * object-pattern property (`.[computed]` when computed), `=` through a default and `...` through
 * a rest element. A function declaration's own name is the empty path. Undefined when the name is
 * not bound there.
 */
function attachmentBinderPositionV1(
  binders: readonly (t.Node | null | undefined)[],
  prefix: "p" | "d",
  name: string,
): readonly string[] | undefined {
  const within = (node: t.Node | null | undefined): string[] | undefined => {
    if (t.isIdentifier(node)) return node.name === name ? [] : undefined;
    if (t.isTSParameterProperty(node)) return within(node.parameter);
    if (t.isAssignmentPattern(node)) return prepend("=", within(node.left));
    if (t.isRestElement(node)) return prepend("...", within(node.argument));
    if (t.isArrayPattern(node)) {
      for (const [index, element] of node.elements.entries()) {
        const found = prepend(`[${index}]`, within(element));
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (t.isObjectPattern(node)) {
      for (const property of node.properties) {
        if (t.isRestElement(property)) {
          const found = within(property);
          if (found !== undefined) return found;
          continue;
        }
        const key = property.computed
          ? "[computed]"
          : t.isIdentifier(property.key)
            ? property.key.name
            : t.isStringLiteral(property.key) || t.isNumericLiteral(property.key)
              ? String(property.key.value)
              : "[computed]";
        const found = prepend(`.${key}`, within(property.value));
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  for (const [index, binder] of binders.entries()) {
    const found = within(binder);
    if (found !== undefined) return Object.freeze([`${prefix}${index}`, ...found]);
  }
  return undefined;
}

function prepend(step: string, path: string[] | undefined): string[] | undefined {
  return path === undefined ? undefined : [step, ...path];
}

type BindingKindPair = readonly [AttachmentBindingKind, AttachmentBindingKind];

/**
 * Tuple-returning exports of the installed Solid kernel (`solid-js`,
 * `solid-kernel/solid/src/index.ts`), as `[value form, derived form]` element roles. Each has a
 * function-first-argument overload (`createSignal(fn)`, `createStore(fn, seed)`,
 * `createOptimistic(fn)`, `createOptimisticStore(fn, seed)`), so each has a derived form.
 */
const TUPLE_CALLEES: Readonly<Record<string, readonly [BindingKindPair, BindingKindPair]>> =
  Object.freeze({
    createSignal: [
      ["signal-getter", "signal-setter"],
      ["derived-signal-getter", "derived-signal-setter"],
    ],
    createStore: [
      ["store", "store-setter"],
      ["derived-store", "derived-store-setter"],
    ],
    createOptimistic: [
      ["optimistic-signal-getter", "optimistic-signal-setter"],
      ["derived-optimistic-signal-getter", "derived-optimistic-signal-setter"],
    ],
    createOptimisticStore: [
      ["optimistic-store", "optimistic-store-setter"],
      ["derived-optimistic-store", "derived-optimistic-store-setter"],
    ],
  });

/** Single-value kernel exports with one form: their argument never changes the kind. */
const SINGLE_CALLEES: Readonly<Record<string, AttachmentBindingKind>> = Object.freeze({
  createMemo: "memo",
  createProjection: "projection",
  useContext: "context-value",
});

function unwrapTypeScript(node: t.Expression): t.Expression {
  let expression = node;
  while (
    t.isTSAsExpression(expression) ||
    t.isTSTypeAssertion(expression) ||
    t.isTSSatisfiesExpression(expression) ||
    t.isTSNonNullExpression(expression) ||
    t.isParenthesizedExpression(expression)
  ) {
    expression = expression.expression;
  }
  return expression;
}

/**
 * Which overload syntax selects: `value` when the first argument is absent or provably not a
 * function (a literal, template, object or array literal, or a unary/binary result), `derived`
 * for a function literal, null when syntax cannot tell (an identifier, member, call or anything
 * else).
 */
function overloadForm(argument: t.Node | undefined): "value" | "derived" | null {
  if (argument === undefined) return "value";
  if (!t.isExpression(argument)) return null;
  const node = unwrapTypeScript(argument);
  if (t.isArrowFunctionExpression(node) || t.isFunctionExpression(node)) return "derived";
  if (
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node) ||
    t.isNullLiteral(node) ||
    t.isBigIntLiteral(node) ||
    t.isRegExpLiteral(node) ||
    t.isTemplateLiteral(node) ||
    t.isObjectExpression(node) ||
    t.isArrayExpression(node) ||
    t.isUnaryExpression(node) ||
    t.isBinaryExpression(node)
  )
    return "value";
  return null;
}

/**
 * Whether an expression evaluates a call, `new`, `await`, `yield` or a tagged template outside
 * nested function bodies (whose code does not run at initialization).
 */
function evaluatesCall(node: t.Node | null | undefined): boolean {
  if (node === null || node === undefined || typeof node !== "object") return false;
  if (
    t.isCallExpression(node) ||
    t.isOptionalCallExpression(node) ||
    t.isNewExpression(node) ||
    t.isAwaitExpression(node) ||
    t.isYieldExpression(node) ||
    t.isTaggedTemplateExpression(node) ||
    t.isImport(node)
  )
    return true;
  if (t.isFunction(node)) return false;
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    if (
      Array.isArray(child)
        ? child.some((item) => evaluatesCall(item as t.Node))
        : evaluatesCall(child as t.Node)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The syntactic kind of one name bound by a `const` declarator, without a type checker. `kernel`
 * resolves a callee to the `solid-js` export it imports, honoring shadowing, or undefined.
 * A tuple callee's array pattern maps positions 0 and 1 to getter and setter roles; every other
 * pattern position, a whole-tuple binding and a pattern over a single-value callee are `opaque`.
 * Any other initializer that evaluates a call, `new`, `await` or tagged template outside nested
 * function bodies is `opaque` (`createSignal(0)[0]` included); the rest are `const-value`.
 */
function attachmentBindingKindV1(
  declarator: t.VariableDeclarator,
  name: string,
  kernel: (callee: t.Expression) => string | undefined,
): AttachmentBindingKind {
  const init =
    declarator.init === null || declarator.init === undefined
      ? undefined
      : unwrapTypeScript(declarator.init);
  if (init === undefined) return "const-value";
  if (!t.isCallExpression(init) && !t.isOptionalCallExpression(init))
    return evaluatesCall(init) ? "opaque" : "const-value";
  const callee = t.isExpression(init.callee) ? kernel(init.callee) : undefined;
  if (callee === undefined || t.isOptionalCallExpression(init)) return "opaque";
  const single = SINGLE_CALLEES[callee];
  if (single !== undefined) return t.isIdentifier(declarator.id, { name }) ? single : "opaque";
  const tuple = TUPLE_CALLEES[callee];
  if (tuple === undefined || !t.isArrayPattern(declarator.id)) return "opaque";
  const position = declarator.id.elements.findIndex((element) => t.isIdentifier(element, { name }));
  if (position !== 0 && position !== 1) return "opaque";
  const form = overloadForm(init.arguments[0]);
  return form === null ? "opaque" : tuple[form === "value" ? 0 : 1][position]!;
}

function importedBindingOf(path: NodePath, name: string) {
  const root = name.split(".")[0]!;
  const binding = path.scope.getBinding(root);
  if (binding === undefined || binding.kind !== "module") return undefined;
  const declaration = binding.path.parent;
  if (!t.isImportDeclaration(declaration)) return undefined;
  const spec = binding.path.node;
  const tail = name.slice(root.length);
  if (t.isImportSpecifier(spec)) {
    const imported = t.isIdentifier(spec.imported) ? spec.imported.name : spec.imported.value;
    return { source: declaration.source.value, imported: `${imported}${tail}` };
  }
  if (t.isImportNamespaceSpecifier(spec)) {
    const member = name.startsWith(`${root}.`) ? name.slice(root.length + 1) : undefined;
    return { source: declaration.source.value, imported: member ?? "*" };
  }
  if (t.isImportDefaultSpecifier(spec))
    return { source: declaration.source.value, imported: `default${tail}` };
  return undefined;
}

function isSlotBodyFunction(fn: NodePath): boolean {
  let cursor: NodePath | null = fn.parentPath;
  while (cursor !== null && !cursor.isProgram()) {
    if (
      cursor.isVariableDeclarator() ||
      cursor.isVariableDeclaration() ||
      cursor.isExportDefaultDeclaration() ||
      cursor.isExportNamedDeclaration()
    ) {
      cursor = cursor.parentPath;
      continue;
    }
    return false;
  }
  return cursor !== null;
}

/**
 * Parse `row`'s printed source once and return the fact computation the transform ran per
 * declaration (the parse and the program scope crawl stay outside it).
 */
export function babelAttachmentFactsV1(row: Row): () => readonly BabelHostBindings[] {
  const source = row.source;
  const ast = parseSync(source, {
    babelrc: false,
    configFile: false,
    filename: "declaration.tsx",
    parserOpts: { sourceType: "module", plugins: ["jsx", "typescript"] },
  })!;
  let program!: NodePath<t.Program>;
  traverse(ast, {
    Program(path) {
      program = path;
    },
  });

  const statements = new Map<string, AuthoredSiteRef[]>();
  for (const statement of row.authoredStatements ?? []) {
    const refs = statements.get(statement.contentId);
    if (refs === undefined) statements.set(statement.contentId, [statement.ref]);
    else refs.push(statement.ref);
  }
  const rowAt = (line: number, column: number) => {
    const raw = row.nfIdOf(line, column);
    if (raw === undefined || typeof raw === "string") return undefined;
    if (raw.startLine !== line || raw.startColumn !== column) return undefined;
    return statements.get(raw.id.trim());
  };
  const statementRowFor = (node: t.Node) => {
    const start = node.loc?.start;
    if (start === undefined) return undefined;
    const byToken = rowAt(start.line, start.column + 1);
    if (byToken !== undefined || start.column === 0 || typeof node.start !== "number")
      return byToken;
    for (let i = node.start - start.column; i < node.start; i += 1) {
      const code = source.charCodeAt(i);
      if (code !== 0x20 && code !== 0x09) return undefined;
    }
    return rowAt(start.line, 1);
  };
  const statementAddressOf = (from: NodePath): AuthoredSiteRef | null => {
    for (let cursor: NodePath | null = from; cursor !== null; cursor = cursor.parentPath) {
      if (cursor.isStatement() && !cursor.isBlockStatement()) {
        const rows = statementRowFor(cursor.node);
        return rows?.length === 1 ? rows[0]! : null;
      }
    }
    return null;
  };
  const ownStatementSite = (fn: NodePath): AuthoredSiteRef | null => {
    for (let cursor: NodePath | null = fn; cursor !== null && !cursor.isProgram();) {
      if (cursor.isStatement() && !cursor.isBlockStatement()) {
        const rows = statementRowFor(cursor.node);
        if (rows?.length === 1) return rows[0]!;
      }
      cursor = cursor.parentPath;
    }
    return null;
  };
  const kernelAt = (at: NodePath) => (callee: t.Expression) => {
    const name = t.isIdentifier(callee)
      ? callee.name
      : t.isMemberExpression(callee) &&
          !callee.computed &&
          t.isIdentifier(callee.object) &&
          t.isIdentifier(callee.property)
        ? `${callee.object.name}.${callee.property.name}`
        : undefined;
    if (name === undefined) return undefined;
    const imported = importedBindingOf(at, name);
    return imported?.source === "solid-js" ? imported.imported : undefined;
  };

  // Element rows in roster order are the JSX elements and fragments in pre-order.
  const elementRefs = new Map<t.Node, AuthoredSiteRef>();
  const hosts: {
    readonly fn: NodePath;
    readonly site: AuthoredSiteRef | null;
    readonly row: boolean;
    /** One of several row callbacks of its element. */
    readonly shared: boolean;
  }[] = [];
  const roles = new Map<t.Node, { readonly row: boolean; readonly shared: boolean }>();
  let nextElement = 0;
  program.traverse({
    "JSXElement|JSXFragment"(path) {
      const element = row.authoredSites?.[nextElement];
      nextElement += 1;
      if (element !== undefined) elementRefs.set(path.node, element.ref);
    },
    Function(fn) {
      if (isSlotBodyFunction(fn)) {
        hosts.push({ fn, site: ownStatementSite(fn), row: false, shared: false });
        roles.set(fn.node, { row: false, shared: false });
        return;
      }
      const parent = fn.parentPath;
      const grand = parent.parentPath;
      if (!parent.isJSXExpressionContainer() || parent.listKey !== "children") return;
      if (grand === null || !grand.isJSXElement()) return;
      const name = grand.node.openingElement.name;
      if (!t.isJSXIdentifier(name) && !t.isJSXMemberExpression(name)) return;
      const tag = t.isJSXIdentifier(name)
        ? name.name
        : `${(name.object as t.JSXIdentifier).name}.${name.property.name}`;
      const imported = importedBindingOf(grand, tag);
      if (imported?.source !== "solid-js" || !ROW_CONTROLS.has(imported.imported)) return;
      const shared =
        grand.node.children.filter(
          (child) =>
            t.isJSXExpressionContainer(child) &&
            (t.isArrowFunctionExpression(child.expression) ||
              t.isFunctionExpression(child.expression)),
        ).length > 1;
      hosts.push({ fn, site: elementRefs.get(grand.node) ?? null, row: true, shared });
      roles.set(fn.node, { row: true, shared });
    },
  });

  interface Snapshot {
    readonly assignable: boolean;
    readonly kind: AttachmentBindingFactV1["kind"];
    readonly site: AuthoredSiteRef | null;
    readonly parameter: boolean;
    readonly loop: boolean;
    readonly position: readonly string[];
  }
  type Binding = NonNullable<ReturnType<Scope["getBinding"]>>;

  return () => {
    const authored = new Map<Scope, Map<string, Snapshot>>();
    const factOf = (name: string, binding: Binding): Snapshot => {
      if (binding.kind === "param") {
        const fn = binding.scope.path.node as t.Function;
        return {
          assignable: false,
          kind: "parameter",
          site: ownStatementSite(binding.scope.path),
          parameter: true,
          loop: false,
          position: attachmentBinderPositionV1(fn.params, "p", name) ?? [],
        };
      }
      const site = statementAddressOf(binding.path);
      if (binding.path.isVariableDeclarator()) {
        const declaration = binding.path.parent as t.VariableDeclaration;
        const loop = binding.path.parentPath.parentPath?.isLoop() === true;
        const position =
          attachmentBinderPositionV1(
            declaration.declarations.map((declarator) => declarator.id),
            "d",
            name,
          ) ?? [];
        if (declaration.kind === "let")
          return { assignable: true, kind: "let", site, parameter: false, loop, position };
        const kind =
          declaration.kind === "const"
            ? attachmentBindingKindV1(binding.path.node, name, kernelAt(binding.path))
            : "opaque";
        return { assignable: false, kind, site, parameter: false, loop, position };
      }
      const kind = binding.path.isFunctionDeclaration() ? "function" : "opaque";
      return { assignable: false, kind, site, parameter: false, loop: false, position: [] };
    };
    program.traverse({
      Scopable(inner) {
        const scope = inner.scope;
        if (scope === program.scope || authored.has(scope)) return;
        const names = new Map<string, Snapshot>();
        for (const [name, binding] of Object.entries(scope.bindings)) {
          if (binding.kind === "module" || binding.path.node.type.startsWith("TS")) continue;
          names.set(name, Object.freeze(factOf(name, binding)));
        }
        authored.set(scope, names);
      },
    });
    return hosts.flatMap(({ fn, site, shared }): BabelHostBindings[] => {
      if (site === null) return [];
      const seen = new Set<string>();
      const bindings: AttachmentBindingFactV1[] = [];
      for (
        let scope: Scope | undefined = fn.scope;
        scope !== undefined && scope !== program.scope;
        scope = scope.parent
      ) {
        const role = scope.path.isFunction() ? roles.get(scope.path.node) : undefined;
        const rowElement = role?.row === true ? scope.path.parentPath?.parentPath?.node : undefined;
        for (const [name, fact] of authored.get(scope) ?? []) {
          if (seen.has(name)) continue;
          seen.add(name);
          const bindingSite = !fact.parameter
            ? fact.site
            : role?.row === false
              ? fact.site
              : rowElement !== undefined
                ? (elementRefs.get(rowElement) ?? null)
                : null;
          const binding = Object.freeze({
            name,
            site: bindingSite,
            kind: fact.kind,
            assignable: fact.assignable,
            position: Object.freeze([...fact.position]),
          });
          if (fact.loop) LOOP_BINDER_FACTS.add(binding);
          if (fact.parameter && role?.shared === true) SHARED_ROW_PARAMETER_FACTS.add(binding);
          bindings.push(binding);
        }
      }
      return [Object.freeze({ host: site, shared, bindings: Object.freeze(bindings) })];
    });
  };
}
