/**
 * The release's `@solidjs/router` (2.0) exports no `A` or `Link` component; the Router handles a
 * same-origin `<a href>`. A source write that imports one of them from the Router, and uses it
 * only as a plain link to an absolute href, has one reading: the `<a>` element. This module
 * rewrites that text before admission, so the gate checks the rewritten file.
 */
import ts from "@typescript/typescript6";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";

/** The Router link components a release lacks, by imported name. */
const ROUTER_LINK_COMPONENTS: ReadonlySet<string> = new Set(["A", "Link"]);

/** Props of other routers' link components with no `<a>` meaning: such an element has no single reading. */
const ROUTER_LINK_PROPS: ReadonlySet<string> = new Set([
  "activeClass",
  "inactiveClass",
  "end",
  "noScroll",
  "replace",
  "state",
]);

/**
 * An href an `<a>` resolves as the old `A` did: a root-relative path (not `//`), a fragment, or a
 * URL with a scheme. `A` resolved any other href against the route path, an `<a>` against the
 * document: two readings.
 */
const ABSOLUTE_HREF = /^(?:\/(?!\/)|#|[a-z][a-z0-9+.-]*:)/iu;

/** The literal text an `href` value starts with, or undefined for a computed one. */
function hrefHead(initializer: ts.JsxAttributeValue | undefined): string | undefined {
  if (initializer === undefined) return undefined;
  if (ts.isStringLiteral(initializer)) return initializer.text;
  if (!ts.isJsxExpression(initializer) || initializer.expression === undefined) return undefined;
  const expression = initializer.expression;
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression))
    return expression.text;
  return ts.isTemplateExpression(expression) ? expression.head.text : undefined;
}

/**
 * Whether `source` may create a Router with a `base`: the old `A` prefixed the base to an absolute
 * href, an `<a>` does not, so no link of the project has one reading. Any `createRouter` beside a
 * `base` word counts; a false match only leaves the write as sent.
 */
export function routerBaseDeclaredV1(source: string): boolean {
  return source.includes("createRouter") && /\bbase\b/u.test(source);
}

/** One file's rewrite: `component` imported from `@solidjs/router`, its `elements` now `<a>`. */
export interface RouterLinkRewriteV1 {
  readonly path: string;
  readonly component: string;
  readonly elements: number;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** The span that removes `elements[index]` and one separating comma. */
function specifierRemoval(elements: readonly ts.ImportSpecifier[], index: number): Edit {
  const element = elements[index]!;
  if (index + 1 < elements.length)
    return { start: element.getStart(), end: elements[index + 1]!.getStart(), text: "" };
  const previous = elements[index - 1]!;
  return { start: previous.end, end: element.end, text: "" };
}

/** The span that removes a whole import declaration with its line break. */
function declarationRemoval(source: string, declaration: ts.ImportDeclaration): Edit {
  let end = declaration.end;
  while (source[end] === " " || source[end] === "\t") end += 1;
  if (source.startsWith("\r\n", end)) end += 2;
  else if (source[end] === "\n") end += 1;
  return { start: declaration.getStart(), end, text: "" };
}

/**
 * `source` with each `A` or `Link` imported from `@solidjs/router` replaced by `<a>`, and the
 * rewrites made, or undefined when there is nothing to rewrite or no single reading. A component
 * is rewritten only when every reference to its local name is a JSX tag name of a plain link
 * (`plainLink`: no spread, router link prop or `rel`, and an absolute `href`); its import
 * specifier is removed, and the import with it when nothing else is left. A file that does not
 * parse is left alone: its parse refusal comes first.
 */
export function rewriteRouterLinksV1(
  path: string,
  source: string,
): { readonly source: string; readonly rewrites: readonly RouterLinkRewriteV1[] } | undefined {
  if (!path.endsWith(".tsx") || !source.includes("@solidjs/router")) return undefined;
  const sourceFile = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const parseDiagnostics =
    (sourceFile as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ??
    [];
  if (parseDiagnostics.length > 0) return undefined;
  /** Each candidate import specifier by its local name. */
  const candidates = new Map<
    string,
    { readonly specifier: ts.ImportSpecifier; readonly declaration: ts.ImportDeclaration }
  >();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "@solidjs/router" ||
      statement.importClause === undefined ||
      statement.importClause.isTypeOnly ||
      statement.importClause.namedBindings === undefined ||
      !ts.isNamedImports(statement.importClause.namedBindings)
    )
      continue;
    for (const specifier of statement.importClause.namedBindings.elements) {
      if (specifier.isTypeOnly) continue;
      const imported = (specifier.propertyName ?? specifier.name).text;
      if (ROUTER_LINK_COMPONENTS.has(imported))
        candidates.set(specifier.name.text, { specifier, declaration: statement });
    }
  }
  if (candidates.size === 0) return undefined;
  /** The tag name identifiers of each candidate, or null once one reference is no plain link tag. */
  const tags = new Map<string, ts.Identifier[] | null>(
    [...candidates.keys()].map((local) => [local, []]),
  );
  /**
   * One reading as `<a>`: plain attributes, none a router link prop or a `rel` (a head link meant
   * as @solidjs/meta's `Link`), and an `href` an `<a>` resolves as `A` did (`ABSOLUTE_HREF`).
   */
  const plainLink = (element: ts.JsxOpeningElement | ts.JsxSelfClosingElement): boolean => {
    let href = false;
    for (const property of element.attributes.properties) {
      if (!ts.isJsxAttribute(property) || !ts.isIdentifier(property.name)) return false;
      const name = property.name.text;
      if (ROUTER_LINK_PROPS.has(name) || name === "rel") return false;
      if (name !== "href") continue;
      const head = hrefHead(property.initializer);
      if (head === undefined || !ABSOLUTE_HREF.test(head)) return false;
      href = true;
    }
    return href;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && tags.get(node.text) !== undefined) {
      const found = tags.get(node.text)!;
      const parent = node.parent;
      const own = candidates.get(node.text)!.specifier;
      if (parent === own) return;
      const isTag =
        (ts.isJsxOpeningElement(parent) ||
          ts.isJsxSelfClosingElement(parent) ||
          ts.isJsxClosingElement(parent)) &&
        parent.tagName === node &&
        (ts.isJsxClosingElement(parent) || plainLink(parent));
      if (found === null) return;
      if (isTag) found.push(node);
      else tags.set(node.text, null);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const edits: Edit[] = [];
  const rewrites: RouterLinkRewriteV1[] = [];
  /** Removed specifiers per declaration: a declaration left with no binding is removed whole. */
  const removed = new Map<ts.ImportDeclaration, Set<ts.ImportSpecifier>>();
  for (const [local, { specifier, declaration }] of candidates) {
    const found = tags.get(local);
    if (found === null || found === undefined) continue;
    for (const tag of found) edits.push({ start: tag.getStart(), end: tag.end, text: "a" });
    const set = removed.get(declaration) ?? new Set();
    set.add(specifier);
    removed.set(declaration, set);
    rewrites.push({
      path,
      component: (specifier.propertyName ?? specifier.name).text,
      elements: found.filter((tag) => !ts.isJsxClosingElement(tag.parent)).length,
    });
  }
  if (rewrites.length === 0) return undefined;
  for (const [declaration, specifiers] of removed) {
    const clause = declaration.importClause!;
    const named = clause.namedBindings as ts.NamedImports;
    const kept = named.elements.filter((element) => !specifiers.has(element));
    if (kept.length === 0 && clause.name === undefined) {
      edits.push(declarationRemoval(source, declaration));
    } else if (kept.length === 0) {
      // `import Default, { A } from ...`: keep the default binding.
      edits.push({ start: clause.name!.end, end: named.end, text: "" });
    } else {
      // Remove from the last, so each removal's separating comma is still in place.
      let elements: readonly ts.ImportSpecifier[] = named.elements;
      const base = named.getStart();
      let text = source.slice(base, named.end);
      for (let index = elements.length - 1; index >= 0; index -= 1) {
        if (!specifiers.has(elements[index]!)) continue;
        const edit = specifierRemoval(elements, index);
        text = text.slice(0, edit.start - base) + text.slice(edit.end - base);
        elements = elements.filter((_, at) => at !== index);
      }
      edits.push({ start: base, end: named.end, text });
    }
  }
  edits.sort((left, right) => left.start - right.start);
  let next = "";
  let cursor = 0;
  for (const edit of edits) {
    next += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return { source: next + source.slice(cursor), rewrites };
}

/** `paths` in a sentence: up to three, then how many more. */
function pathList(paths: readonly string[]): string {
  const shown = paths.length > 3 ? [...paths.slice(0, 2), `${paths.length - 2} more files`] : paths;
  return shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)!}`;
}

/**
 * KST_ROUTER_LINK_REWRITTEN for each component a write's lowering rewrote, on every result of that
 * write. `status` is the result's: `saved` and `unchanged` name the accepted files, any other the
 * working draft that holds them.
 */
export function routerLinkRewriteNoticesV1(
  rewrites: readonly RouterLinkRewriteV1[] | undefined,
  status: string,
): GateDiagnostic[] {
  const lead =
    status === "saved"
      ? "Saved with one rewrite"
      : status === "unchanged"
        ? "Unchanged after one rewrite"
        : "The working draft holds one rewrite";
  if (rewrites === undefined || rewrites.length === 0) return [];
  const components = [...new Set(rewrites.map((row) => row.component))].sort();
  return components.map((component) => {
    const rows = rewrites.filter((row) => row.component === component);
    const paths = [...new Set(rows.map((row) => row.path))].sort();
    const withElements = [
      ...new Set(rows.filter((row) => row.elements > 0).map((row) => row.path)),
    ].sort();
    const elements = rows.reduce((sum, row) => sum + row.elements, 0);
    const imports =
      paths.length === 1 ? "its @solidjs/router import" : "their @solidjs/router imports";
    const change =
      elements === 0
        ? `${component} is gone from the @solidjs/router import in ${pathList(paths)}`
        : `${elements === 1 ? `the <${component}> element` : `the ${elements} <${component}> elements`} in ${pathList(withElements)} ${elements === 1 ? "is" : "are"} now <a> and ${component} is gone from ${imports}`;
    return Object.freeze({
      code: "KST_ROUTER_LINK_REWRITTEN",
      fault: "user" as const,
      message:
        `${lead}: this Router has no ${component} component, so ${change}. ` +
        "The Router handles same-origin links. The file now holds <a>: write <a href> in later edits and in patch context.",
      params: Object.freeze({ component, paths, elements }),
    });
  });
}
