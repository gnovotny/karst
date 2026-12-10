/**
 * The style rules of a project stylesheet and the raw colors they declare, from the CSS graph the
 * style engine parsed for the save (`parseCssGraph` returns its retained result for the same path
 * and text). KST_STYLESHEET_RULES compares a saved stylesheet's rules with its basis's.
 */
import { parseCssGraph, type CssGraph, type CssNode } from "./css-graph.js";

/** One counted rule: where it stands and its selector, and the raw colors its declarations hold. */
export interface StylesheetRuleV1 {
  readonly key: string;
  readonly colors: number;
}

/** The rules a save added: those whose key the basis does not hold as often, and their raw colors. */
export interface AddedStylesheetRulesV1 {
  readonly rules: number;
  readonly colors: number;
}

/** The selectors app.update writes theme variables under (`APP_THEME_SELECTORS_V1`). */
const THEME_SCOPES = new Set([":root", ":where(:root):not(.dark)", ":where(:root).dark"]);
/** At-rules whose blocks hold no element look: theme tokens, animation frames, utilities, faces. */
const SKIPPED_AT_RULES = /^(?:theme|(?:-[a-z]+-)?keyframes|utility|font-face|property)$/u;
const HEADINGS = "h1,h2,h3,h4,h5,h6";
/** A hex color, or the opening of a color function. */
const RAW_COLOR =
  /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/giu;
/** `url(...)` and quoted strings, whose text is no color. */
const NOT_COLOR_TEXT = /url\((?:"[^"]*"|'[^']*'|[^)])*\)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/giu;

const squash = (text: string) => text.replace(/\s+/gu, " ").trim();

/** The index of the `)` closing the parenthesis opened before `from`, or the text's end. */
function closing(text: string, from: number): number {
  let depth = 1;
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")" && --depth === 0) return index;
  }
  return text.length;
}

/**
 * The raw colors of a declaration value: each hex color, and each color function (`rgb()` …
 * `oklch()`) with no `var()` in its arguments, a nested `calc()` included; a relative color
 * from a variable (`oklch(from var(--p) l c h)`) reads the theme and is none. A color inside a
 * function's arguments is that function's. Strings and `url()` are blanked first; named colors
 * (`red`, `white`) are not counted.
 */
export function rawColorsOf(value: string): number {
  const text = value.replace(NOT_COLOR_TEXT, " ");
  const pattern = new RegExp(RAW_COLOR.source, RAW_COLOR.flags);
  let count = 0;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    if (!match[0].endsWith("(")) {
      count += 1;
      continue;
    }
    const end = closing(text, pattern.lastIndex);
    if (!/\bvar\(/iu.test(text.slice(pattern.lastIndex, end))) count += 1;
    pattern.lastIndex = end;
  }
  return count;
}

/**
 * Whether a selector names a class, an id or an element: a `.name`, a `#name`, or a name that
 * opens a compound selector. Attribute brackets and strings are blanked first, so their contents
 * name none.
 */
export function selectorNamesClassIdOrElement(selector: string): boolean {
  const bare = selector.replace(/\[[^\]]*\]|"[^"]*"|'[^']*'/gu, "[]");
  return /[.#]-?[_a-z\\]/iu.test(bare) || /(?:^|[\s>+~,(])[a-z][\w-]*/iu.test(bare);
}

const declarationsOf = (nodes: readonly CssNode[]) =>
  nodes.filter((node) => node.kind === "declaration");

/** The heading-font rule app.update writes in `@layer base`. */
function isHeadingFontRule(context: string, selector: string, nodes: readonly CssNode[]): boolean {
  if (context !== "@layer base" || selector.replace(/\s+/gu, "") !== HEADINGS) return false;
  const declarations = declarationsOf(nodes);
  return (
    declarations.length === 1 &&
    declarations[0]!.property === "font-family" &&
    squash(declarations[0]!.value) === "var(--font-heading)"
  );
}

/** Whether a top-level or unowned rule counts (`stylesheetRulesOf`). */
function counted(context: string, selector: string, nodes: readonly CssNode[]): boolean {
  if (THEME_SCOPES.has(selector) || !selectorNamesClassIdOrElement(selector)) return false;
  // `.dark`, alone or listed with theme scopes (`:root, .dark`), setting only variables is
  // theme material.
  if (
    selector.split(",").every((member) => {
      const scope = member.trim();
      return scope === ".dark" || THEME_SCOPES.has(scope);
    })
  ) {
    const declarations = declarationsOf(nodes);
    if (declarations.length > 0 && declarations.every((row) => row.property.startsWith("--")))
      return false;
  }
  return !isHeadingFontRule(context, selector, nodes);
}

/**
 * `owner`: the counted rule `nodes` stand in, through at-rules nested in it. Its rules count
 * whatever their selector, and declarations directly in its at-rules count as its own.
 */
function collect(
  nodes: readonly CssNode[],
  context: string,
  out: { key: string; colors: number }[],
  owner: { colors: number } | undefined,
): void {
  for (const node of nodes) {
    if (node.kind === "declaration") {
      if (owner !== undefined) owner.colors += rawColorsOf(node.value);
    } else if (node.kind === "at-rule") {
      if (node.nodes === undefined || SKIPPED_AT_RULES.test(node.name)) continue;
      const at = squash(`@${node.name} ${node.params}`);
      collect(node.nodes, context === "" ? at : `${context} ${at}`, out, owner);
    } else if (node.kind === "rule") {
      const selector = squash(node.selector);
      const inner = context === "" ? selector : `${context} ${selector}`;
      if (owner === undefined && !counted(context, selector, node.nodes)) {
        collect(node.nodes, inner, out, undefined);
        continue;
      }
      const rule = { key: `${context}{${selector}`, colors: 0 };
      out.push(rule);
      collect(node.nodes, inner, out, rule);
    }
  }
}

/**
 * The counted rules of a stylesheet: rules whose selector names a class, an id or an element,
 * outside `@theme`, `@keyframes`, `@utility`, `@font-face` and `@property`, other than the theme
 * scopes, a rule of only custom properties listing `.dark` and theme scopes only, and the
 * heading-font rule app.update writes in `@layer base`; and every rule nested in a counted rule.
 */
export function stylesheetRulesOf(graph: CssGraph): readonly StylesheetRuleV1[] {
  const out: { key: string; colors: number }[] = [];
  collect(graph.nodes, "", out, undefined);
  return Object.freeze(out.map((rule) => Object.freeze({ ...rule })));
}

/** The counted rules of `source` at `path`, or null when it does not parse. */
export function stylesheetRulesOfSource(
  path: string,
  source: string,
): readonly StylesheetRuleV1[] | null {
  const parsed = parseCssGraph({ source, logicalPath: path });
  return parsed.ok ? stylesheetRulesOf(parsed.value.graph) : null;
}

/**
 * The rules of `saved` that `basis` does not hold: a rule is added when its key (enclosing at-rules
 * and selectors, and its selector) occurs more often in `saved` than in `basis`, so a changed
 * declaration adds nothing. `basis` undefined: the stylesheet is new.
 */
export function addedStylesheetRulesV1(
  basis: readonly StylesheetRuleV1[] | undefined,
  saved: readonly StylesheetRuleV1[],
): AddedStylesheetRulesV1 {
  const held = new Map<string, number>();
  for (const rule of basis ?? []) held.set(rule.key, (held.get(rule.key) ?? 0) + 1);
  let rules = 0;
  let colors = 0;
  for (const rule of saved) {
    const left = held.get(rule.key) ?? 0;
    if (left > 0) {
      held.set(rule.key, left - 1);
      continue;
    }
    rules += 1;
    colors += rule.colors;
  }
  return Object.freeze({ rules, colors });
}
