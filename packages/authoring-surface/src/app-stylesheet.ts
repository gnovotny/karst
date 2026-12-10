/**
 * The app stylesheet's rules: the one module that reads and writes the app's theme in the app
 * stylesheet, the one project stylesheet importing `karst/catalog/theme.css`. `application_write`
 * `app.update` (`@karst/project-service` `app-settings-write.ts`), the project facts and Helm's
 * Settings → Appearance all use it.
 *
 *   @import "tailwindcss";
 *   @import "karst/catalog/theme.css";
 *   @import "karst/catalog/themes/violet-bloom.css";   <- the preset: at most one, right here
 *
 *   :where(:root):not(.dark) {                          <- light colors
 *     --primary: oklch(0.55 0.12 40);
 *   }
 *   :where(:root).dark {                                <- dark colors
 *     --primary: oklch(0.7 0.12 40);
 *   }
 *   :root {                                             <- fonts, radius, default mode
 *     --radius: 1rem;
 *     --karst-color-mode: dark;
 *   }
 *
 * No preset import is the catalog's default theme; no mode declaration is `system`. A preset's
 * file sets the same variables in `:root` and `.dark`, and the rules above come after its import
 * with the same weight, so they win over it whatever the preset.
 *
 * Each setting has one place, edited in place: a setting is written in the last rule of its
 * selector that declares it, else its last rule. When a later rule that can apply in the same mode
 * also declares it, it moves to a rule at the end, so the value written is the value shown; a rule
 * on the root that outweighs those selectors (`html.dark`, `!important`) refuses with
 * `AppStylesheetFormError`, since no place written here would win. Every other byte stays.
 */
import {
  APP_FONT_STACKS_V1,
  APP_THEME_COLOR_TOKENS_V1,
  APP_THEME_VALUE_MAX_LENGTH_V1,
  type AppColorModeV1,
  type AppFontReadV1,
  type AppFontV1,
  type AppThemeStateV1,
} from "./app-settings";

/** A stylesheet these rules cannot edit; its message says why and what to change. */
export class AppStylesheetFormError extends Error {}

/** The selectors the theme settings live under. */
export const APP_THEME_SELECTORS_V1 = Object.freeze({
  /** Fonts, radius and the default mode. */
  root: ":root",
  /** Light-mode colors. */
  light: ":where(:root):not(.dark)",
  /** Dark-mode colors. */
  dark: ":where(:root).dark",
} as const);
const ROOT = APP_THEME_SELECTORS_V1.root;
const LIGHT = APP_THEME_SELECTORS_V1.light;
const DARK = APP_THEME_SELECTORS_V1.dark;

/** `text` with [start, end) replaced by `insert`. */
export const spliceText = (text: string, start: number, end: number, insert: string) =>
  text.slice(0, start) + insert + text.slice(end);
const splice = spliceText;

/** `text` cut to `limit` characters, the last one `…` when it was longer. */
export const cutAtLength = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

/** The range `cutText` removes: [start, end), or its whole line when nothing else stands on it. */
export function cutRange(
  text: string,
  start: number,
  end: number,
): { readonly start: number; readonly end: number } {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEnd = text.indexOf("\n", end);
  const stop = lineEnd === -1 ? text.length : lineEnd;
  if (text.slice(lineStart, start).trim() === "" && text.slice(end, stop).trim() === "")
    return { start: lineStart, end: lineEnd === -1 ? text.length : lineEnd + 1 };
  return { start, end };
}

/** `text` without [start, end), and without its line when nothing else stands on it. */
export function cutText(text: string, start: number, end: number): string {
  const range = cutRange(text, start, end);
  return splice(text, range.start, range.end, "");
}

/** `text` with each comment replaced by spaces of its length, so offsets stay `text`'s. */
const blankComments = (text: string) =>
  text.replace(/\/\*[\s\S]*?\*\//gu, (comment) => " ".repeat(comment.length));

// --- the catalog theme and the preset ----------------------------------------------------------

const CATALOG_THEME_IMPORT = /@import\s+(["'])karst\/catalog\/theme\.css\1[^;]*;/u;
const PRESET_IMPORT = /@import\s+(["'])karst\/catalog\/themes\/([a-z0-9-]+)\.css\1\s*;/gu;
/** Any import naming a catalog theme file, the plain form or another (`url()`, `layer()`). */
const ANY_PRESET_IMPORT = /@import\b[^;]*karst\/catalog\/themes\//gu;

/**
 * The preset imports outside comments. An import of a catalog theme file in another form
 * (`url()`, a layer, a media query) refuses: a preset written next to it might not be the one shown.
 */
function presetImports(text: string): RegExpExecArray[] {
  const blank = blankComments(text);
  const imports = [...blank.matchAll(PRESET_IMPORT)];
  if ([...blank.matchAll(ANY_PRESET_IMPORT)].length !== imports.length)
    throw new AppStylesheetFormError(
      'a catalog theme is imported in a form other than @import "karst/catalog/themes/<id>.css";',
    );
  return imports;
}

/** The first catalog theme import outside a comment, at its offsets in `text`; null without one. */
function catalogThemeImport(text: string): { readonly start: number; readonly end: number } | null {
  const match = CATALOG_THEME_IMPORT.exec(blankComments(text));
  return match === null ? null : { start: match.index, end: match.index + match[0].length };
}

/** Whether `text` imports the catalog theme, which makes it the app stylesheet. */
export function importsCatalogTheme(text: string): boolean {
  return catalogThemeImport(text) !== null;
}

/** The `.css` files of `files` importing the catalog theme: the app stylesheet when exactly one. */
export function appStylesheetsV1<File extends { readonly path: string; readonly source: string }>(
  files: readonly File[],
): File[] {
  return files.filter((file) => file.path.endsWith(".css") && importsCatalogTheme(file.source));
}

/**
 * The catalog theme the stylesheet imports outside comments, or null for the default. The last
 * import wins. Throws AppStylesheetFormError for an import in another form (`presetImports`).
 */
export function appThemePreset(text: string): string | null {
  return presetImports(text).at(-1)?.[2] ?? null;
}

/**
 * `text` importing catalog theme `id` (null: none) directly after the catalog theme import. Every
 * other preset import outside a comment goes. Refuses a stylesheet without the catalog theme import.
 */
export function withAppThemePreset(text: string, id: string | null): string {
  const imports = presetImports(text);
  const current = catalogThemeImport(text);
  // Already in its one place: unchanged, whatever else stands on the line.
  if (
    imports.length === 1 &&
    imports[0]![2] === id &&
    current !== null &&
    text.slice(current.end, imports[0]!.index) === "\n"
  )
    return text;
  let next = text;
  for (const match of [...imports].reverse())
    next = cutText(next, match.index, match.index + match[0].length);
  if (id === null) return next;
  const anchor = catalogThemeImport(next);
  if (anchor === null)
    throw new AppStylesheetFormError(
      "the stylesheet does not import karst/catalog/theme.css, which a preset follows",
    );
  return `${next.slice(0, anchor.end)}\n@import "karst/catalog/themes/${id}.css";${next.slice(anchor.end)}`;
}

// --- the default mode --------------------------------------------------------------------------

const MODE = "--karst-color-mode";

/** The default mode the stylesheet declares in `:root`; none, an unknown value or an unreadable sheet is `system`. */
export function appDefaultMode(text: string): AppColorModeV1 {
  try {
    const value = rootDeclarations(text, ROOT).get(MODE);
    return value === "light" || value === "dark" ? value : "system";
  } catch (error) {
    if (error instanceof AppStylesheetFormError) return "system";
    throw error;
  }
}

/** `text` declaring default mode `mode` in `:root`: for `system` none, so the default has one spelling. */
export function withAppDefaultMode(text: string, mode: AppColorModeV1): string {
  return withAppThemeDeclaration(text, ROOT, MODE, mode === "system" ? null : mode);
}

// --- reading the theme -------------------------------------------------------------------------

const bounded = (value: string) => cutAtLength(value, APP_THEME_VALUE_MAX_LENGTH_V1);

/** The last value of each property declared directly in a top-level rule of `selector`. */
function rootDeclarations(text: string, selector: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of statements(text)) {
    if (row.prelude !== selector || row.open === undefined) continue;
    for (const item of declarations(text, row.open, row.close!))
      out.set(item.name, text.slice(item.valueStart, item.valueEnd));
  }
  return out;
}

const fontRead = (stack: string): AppFontReadV1 =>
  (Object.keys(APP_FONT_STACKS_V1) as AppFontV1[]).find(
    (name) => APP_FONT_STACKS_V1[name] === stack,
  ) ?? Object.freeze({ stack: bounded(stack) });

/**
 * The theme `text` states where `app.update` writes it: the preset, the default mode, each color
 * token declared in the light and dark color rules, and the fonts and radius in `:root`. Values
 * are bounded (`APP_THEME_VALUE_MAX_LENGTH_V1`). Refuses a sheet the scanner cannot read.
 */
export function readAppThemeV1(text: string): AppThemeStateV1 {
  const colors = (selector: string) => {
    const declared = rootDeclarations(text, selector);
    return Object.freeze(
      Object.fromEntries(
        APP_THEME_COLOR_TOKENS_V1.flatMap((token) => {
          const value = declared.get(`--${token}`);
          return value === undefined ? [] : [[token, bounded(value)] as const];
        }),
      ),
    );
  };
  const root = rootDeclarations(text, ROOT);
  const mode = root.get(MODE);
  const body = root.get("--font-sans");
  const heading = root.get("--font-heading");
  const radius = root.get("--radius");
  return Object.freeze({
    preset: appThemePreset(text),
    mode: mode === "light" || mode === "dark" ? mode : "system",
    colors: colors(LIGHT),
    darkColors: colors(DARK),
    fonts: Object.freeze({
      ...(body === undefined ? {} : { body: fontRead(body) }),
      ...(heading === undefined ? {} : { heading: fontRead(heading) }),
    }),
    radius: radius === undefined ? null : bounded(radius),
  });
}

// --- the scanner and the declaration writer ----------------------------------------------------

/** The heading font's rule, layered so a heading's own font class still wins. */
const HEADING_RULE =
  "@layer base {\n  h1,\n  h2,\n  h3,\n  h4,\n  h5,\n  h6 {\n    font-family: var(--font-heading);\n  }\n}";

/** A top-level statement: a rule or block at-rule (`open` and `close` index its braces), or a `;` at-rule. */
interface Statement {
  readonly start: number;
  readonly end: number;
  readonly prelude: string;
  readonly open?: number;
  readonly close?: number;
}
/** A declaration directly in a block: `start` to `end` spans it with its `;`, `value` its value. */
interface Declaration {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly valueStart: number;
  readonly valueEnd: number;
}

/**
 * Index past a comment or string at `at`, or `at` when neither starts there. Unterminated ones
 * refuse: the accepted sheet compiled, so this is a sheet the scanner misreads.
 */
function skip(text: string, at: number): number {
  if (text.startsWith("/*", at)) {
    const end = text.indexOf("*/", at + 2);
    if (end === -1) throw new AppStylesheetFormError("a comment is not closed");
    return end + 2;
  }
  const quote = text[at];
  if (quote === '"' || quote === "'") {
    for (let index = at + 1; index < text.length; index += 1) {
      if (text[index] === "\\") index += 1;
      else if (text[index] === quote) return index + 1;
      else if (text[index] === "\n") break;
    }
    throw new AppStylesheetFormError("a string is not closed");
  }
  return at;
}

const normalize = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .replace(/\s+/gu, " ")
    .replace(/\s*([(),>+~])\s*/gu, "$1")
    .trim();

/** The closing brace of the block opened at `open`. */
function blockEnd(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length;) {
    const next = skip(text, index);
    if (next !== index) {
      index = next;
      continue;
    }
    if (text[index] === "{") depth += 1;
    else if (text[index] === "}" && --depth === 0) return index;
    index += 1;
  }
  throw new AppStylesheetFormError("a { is not closed");
}

/** The top-level statements of `text`, in order. */
function statements(text: string): Statement[] {
  const out: Statement[] = [];
  let start = 0;
  for (let index = 0; index < text.length;) {
    const next = skip(text, index);
    if (next !== index) {
      index = next;
      continue;
    }
    const char = text[index];
    if (char === ";") {
      out.push({ start, end: index + 1, prelude: normalize(text.slice(start, index)) });
      start = index += 1;
    } else if (char === "{") {
      const close = blockEnd(text, index);
      out.push({
        start,
        end: close + 1,
        prelude: normalize(text.slice(start, index)),
        open: index,
        close,
      });
      start = index = close + 1;
    } else if (char === "}") throw new AppStylesheetFormError("a } closes no block");
    else index += 1;
  }
  return out;
}

/** The declarations directly in the block between `open` and `close`; nested rules are skipped. */
function declarations(text: string, open: number, close: number): Declaration[] {
  const out: Declaration[] = [];
  let start = open + 1;
  const push = (end: number, stop: number) => {
    const body = text.slice(start, end);
    const colon = body.indexOf(":");
    const lead = body.length - body.trimStart().length;
    if (colon !== -1 && !body.trimStart().startsWith("/*")) {
      const name = body.slice(lead, colon).trim();
      const valueStart =
        start +
        colon +
        1 +
        (body.slice(colon + 1).length - body.slice(colon + 1).trimStart().length);
      const valueEnd = start + body.trimEnd().length;
      out.push({ name, start: start + lead, end: stop, valueStart, valueEnd });
    }
  };
  for (let index = open + 1; index < close;) {
    const next = skip(text, index);
    if (next !== index) {
      // A comment before a declaration's name stays its own.
      if (text.slice(start, index).trim() === "") start = next;
      index = next;
      continue;
    }
    const char = text[index];
    if (char === ";") {
      push(index, index + 1);
      start = index += 1;
    } else if (char === "{") {
      start = index = blockEnd(text, index) + 1;
    } else index += 1;
  }
  if (text.slice(start, close).trim() !== "") push(close, close);
  return out;
}

/** Whether `property` is declared anywhere in `statement`'s block, nested rules included. */
function declaresInside(text: string, statement: Statement, property: string): boolean {
  if (statement.open === undefined) return false;
  const block = text.slice(statement.open, statement.close).replace(/\/\*[\s\S]*?\*\//gu, "");
  return new RegExp(`[{;}]\\s*${property}\\s*:`, "u").test(block);
}

/**
 * Where removing `row` starts: its prelude, with the whitespace before it back to the previous
 * statement or a comment, so a comment before the rule stays.
 */
function ruleStart(text: string, row: Statement): number {
  let at = row.start;
  for (;;) {
    while (at < row.end && /\s/u.test(text[at]!)) at += 1;
    const next = skip(text, at);
    if (next === at) break;
    at = next;
  }
  while (at > row.start && /\s/u.test(text[at - 1]!)) at -= 1;
  return at;
}

/** Theme layers emit into `@layer theme`, which an unlayered rule outweighs: no later value there wins. */
const layered = (prelude: string) => /^@(theme|layer)\b/u.test(prelude);

const DARK_CLASS = /\.dark(?![\w-])/u;
/** A selector that can match the root element: `:root`, `html` or the shell's dark mark. */
const ROOTISH = /(?:^|[\s>+~(])(?::root|html)(?![\w-])|\.dark(?![\w-])|data-kb-theme/u;
/** Root selectors that weigh no more than the ones app.update writes. */
const LEVEL = new Set([":root", ".dark", "[data-kb-theme=dark]", '[data-kb-theme="dark"]']);

/**
 * Refuses when an unlayered top-level rule on the root declares `property` with more weight than
 * app.update's rules carry: `!important`, or a selector such as `html.dark` or `:root:not(.dark)`.
 */
function assertNotOutweighed(text: string, property: string): void {
  for (const row of statements(text)) {
    if (row.open === undefined || layered(row.prelude) || row.prelude.startsWith("@")) continue;
    const selectors = row.prelude.split(",");
    if (!selectors.some((selector) => ROOTISH.test(selector))) continue;
    const found = declarations(text, row.open, row.close!).filter((item) => item.name === property);
    if (found.length === 0) continue;
    const heavy = selectors.some(
      (selector) =>
        ROOTISH.test(selector) && !LEVEL.has(selector) && selector !== LIGHT && selector !== DARK,
    );
    const important = found.some((item) =>
      /!\s*important\s*$/iu.test(text.slice(item.valueStart, item.valueEnd)),
    );
    if (heavy || important)
      throw new AppStylesheetFormError(
        `the rule ${row.prelude} sets ${property}${important ? " with !important" : ""} and outweighs what app.update writes; change ${property} there by hand, or remove it from that rule and send app.update again`,
      );
  }
}

/** Whether every selector of `prelude` matches in dark mode only (`dark`) or light mode only (`light`). */
function modeOnly(prelude: string, mode: "light" | "dark"): boolean {
  const selectors = prelude.split(",");
  return selectors.every((selector) => {
    const light = selector.includes(":not(.dark)");
    const dark = !light && (DARK_CLASS.test(selector) || selector.includes("data-kb-theme"));
    return mode === "light" ? light : dark;
  });
}
/** Whether a later rule `prelude` can apply where `selector`'s does: light and dark exclude each other. */
const overlaps = (selector: string, prelude: string) =>
  !layered(prelude) &&
  !(selector === LIGHT && modeOnly(prelude, "dark")) &&
  !(selector === DARK && modeOnly(prelude, "light"));

/**
 * `text` with `property` set to `value` in the rule of `selector`, or removed from every rule of
 * `selector` for null; a rule left empty goes.
 */
export function withAppThemeDeclaration(
  text: string,
  selector: string,
  property: string,
  value: string | null,
): string {
  const isOwn = (row: Statement | undefined) => row?.prelude === selector && row.open !== undefined;
  if (value !== null) assertNotOutweighed(text, property);
  let rows = statements(text);
  const own = rows.flatMap((row, index) => (isOwn(row) ? [index] : []));
  // The selector's last rule that declares the property, else its last rule.
  const target =
    own.filter((index) => declaresInside(text, rows[index]!, property)).at(-1) ?? own.at(-1);
  const shadowed =
    target !== undefined &&
    rows
      .slice(target + 1)
      .some((row) => overlaps(selector, row.prelude) && declaresInside(text, row, property));
  const keep = value === null || shadowed ? undefined : target;
  // Every other rule of the selector loses the property, from the last, so no index still to come
  // moves; a rule left empty goes.
  let goneBefore = 0;
  for (const index of [...own].reverse()) {
    if (index === keep) continue;
    const row = statements(text)[index]!;
    const found = declarations(text, row.open!, row.close!).filter(
      (item) => item.name === property,
    );
    for (const item of [...found].reverse()) text = cutText(text, item.start, item.end);
    const emptied = statements(text)[index]!;
    if (found.length > 0 && text.slice(emptied.open! + 1, emptied.close).trim() === "") {
      text = splice(text, ruleStart(text, emptied), emptied.end, "");
      if (keep !== undefined && index < keep) goneBefore += 1;
    }
  }
  if (value === null) return text;
  rows = statements(text);
  // The kept rule, among the selector's rules still there; else the sheet's last rule, when it is
  // the selector's.
  const rule =
    keep !== undefined
      ? rows.filter(isOwn)[own.indexOf(keep) - goneBefore]
      : isOwn(rows.at(-1))
        ? rows.at(-1)
        : undefined;
  if (rule === undefined) {
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    return `${text}${separator}\n${selector} {\n  ${property}: ${value};\n}\n`;
  }
  const found = declarations(text, rule.open!, rule.close!).filter(
    (item) => item.name === property,
  );
  const last = found.at(-1);
  if (last !== undefined) {
    if (text.slice(last.valueStart, last.valueEnd) === value && found.length === 1) return text;
    text = splice(text, last.valueStart, last.valueEnd, value);
    for (const item of found.slice(0, -1).reverse()) text = cutText(text, item.start, item.end);
    return text;
  }
  const inner = text.slice(rule.open! + 1, rule.close!);
  if (inner.trim() === "")
    return splice(text, rule.open! + 1, rule.close!, `\n  ${property}: ${value};\n`);
  const end = rule.open! + 1 + inner.trimEnd().length;
  const listed = declarations(text, rule.open!, rule.close!);
  const indentFrom = listed.at(-1)?.start ?? end;
  const lineStart = text.lastIndexOf("\n", indentFrom - 1) + 1;
  const indent =
    text.slice(lineStart, indentFrom).trim() === "" ? text.slice(lineStart, indentFrom) : "  ";
  // A last declaration without its `;` takes one at its value's end, before the new line.
  const previous = listed.at(-1);
  const open = previous !== undefined && text[previous.end - 1] !== ";";
  const added = splice(text, end, end, `\n${indent}${property}: ${value};`);
  return open ? splice(added, previous.valueEnd, previous.valueEnd, ";") : added;
}

/** `text` with the heading font's rule present once, or without it. */
export function withAppHeadingRule(text: string, present: boolean): string {
  const at = text.indexOf(HEADING_RULE);
  if (present) {
    if (at !== -1) return text;
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    return `${text}${separator}\n${HEADING_RULE}\n`;
  }
  if (at === -1) return text;
  // The rule with its line end, and the blank line before it.
  const end = at + HEADING_RULE.length + (text[at + HEADING_RULE.length] === "\n" ? 1 : 0);
  return splice(text, text.slice(0, at).endsWith("\n\n") ? at - 1 : at, end, "");
}
