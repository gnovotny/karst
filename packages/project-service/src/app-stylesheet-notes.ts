/**
 * Notes on what a saved project write did to its app stylesheet (a `.css` file importing
 * `karst/catalog/theme.css`), from the basis and saved files the save already read. Never a
 * refusal: the save stands.
 *
 * - KST_STYLESHEET_RULES: the rules the save added (`addedStylesheetRulesV1`, `@karst/style-engine`)
 *   declare raw colors. It reads the CSS graph the save's style preparation parsed
 *   (`parseCssGraph` keeps the result for the same path and text).
 * - KST_APP_THEME_DROPPED: the saved app stylesheet no longer states a theme value the basis's
 *   stated where app.update writes it (`readAppThemeV1`). A save that sent app.update gets none.
 * - KST_OFF_TOKEN_COLOR: raw color classes the save added, from the gate assessment's rows
 *   (`offTokenColorNotesV1`).
 */
import { appStylesheetsV1, readAppThemeV1 } from "@karst/authoring-surface/app-stylesheet";
import type { AppFontReadV1, AppThemeStateV1 } from "@karst/authoring-surface/app-settings";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";
import type { TargetSourceFileV1 } from "@karst/authoring-surface/source-target-contract";
import {
  addedStylesheetRulesV1,
  stylesheetRulesOfSource,
} from "@karst/style-engine/stylesheet-rules";
import { classColorOf, interleaveByUtilityV1 } from "@karst/style-engine/class-roles";
import { themeColorMatcherV1 } from "./theme-color-match.js";

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** KST_STYLESHEET_RULES for `path`, which added `rules` style rules holding `colors` raw colors. */
export function stylesheetRulesNoteV1(path: string, rules: number, colors: number): GateDiagnostic {
  return Object.freeze({
    code: "KST_STYLESHEET_RULES",
    fault: "user" as const,
    message:
      `${path} adds ${plural(rules, "style rule")} with ${plural(colors, "raw color")}. ` +
      'Colors from the theme (semantic classes or `@theme` tokens, topic design section "Theme colors") follow a theme change; ' +
      "rules for markup you do not write or effects utilities cannot express fit the stylesheet.",
    repair: Object.freeze({
      id: "use-theme-colors",
      params: Object.freeze({ path, rules, colors }),
    }),
  });
}

const fontName = (font: AppFontReadV1) => (typeof font === "string" ? font : font.stack);

/** Each theme value `basis` states that `saved` does not: its app.update field and how the note names it. */
function droppedThemeValues(
  basis: AppThemeStateV1,
  saved: AppThemeStateV1 | undefined,
): readonly (readonly [field: string, text: string])[] {
  const out: (readonly [string, string])[] = [];
  if (basis.preset !== null && saved?.preset == null)
    out.push(["preset", `preset ${basis.preset} (the app now shows the default theme)`]);
  if (basis.mode !== "system" && (saved?.mode ?? "system") === "system")
    out.push(["mode", `mode ${basis.mode} (the app now follows the device)`]);
  for (const [field, label] of [
    ["colors", "light"],
    ["darkColors", "dark"],
  ] as const) {
    const gone = Object.keys(basis[field]).filter(
      (token) => saved?.[field][token as never] === undefined,
    );
    if (gone.length > 0)
      out.push([field, `${label} ${gone.length === 1 ? "color" : "colors"} ${gone.join(", ")}`]);
  }
  for (const [field, label] of [
    ["body", "body"],
    ["heading", "heading"],
  ] as const) {
    const font = basis.fonts[field];
    if (font !== undefined && saved?.fonts[field] === undefined)
      out.push([`fonts.${field}`, `${label} font ${fontName(font)}`]);
  }
  if (basis.radius !== null && (saved?.radius ?? null) === null)
    out.push(["radius", `radius ${basis.radius}`]);
  return out;
}

/** KST_APP_THEME_DROPPED for `path`, naming each dropped value. */
export function appThemeDroppedNoteV1(
  path: string,
  dropped: readonly (readonly [field: string, text: string])[],
): GateDiagnostic {
  const one = dropped.length === 1;
  return Object.freeze({
    code: "KST_APP_THEME_DROPPED",
    fault: "user" as const,
    message:
      `${path} no longer holds the theme ${one ? "value" : "values"} app.update set: ${dropped.map(([, text]) => text).join(", ")}. ` +
      `Re-send application_write app.update with theme to restore ${one ? "it" : "them"}, or restore ${one ? "its line" : "their lines"} in ${path}.`,
    repair: Object.freeze({
      id: "restore-app-theme",
      params: Object.freeze({ path, dropped: Object.freeze(dropped.map(([field]) => field)) }),
    }),
  });
}

/** A string-array repair param, sent as the array or as its JSON (an assessment row's params are strings). */
function listParam(value: unknown): readonly string[] {
  const list: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(list) || !list.every((item) => typeof item === "string"))
    throw new TypeError("KST_OFF_TOKEN_COLOR params are not a list of strings");
  return list as readonly string[];
}

/**
 * A text's whitespace- or quote-delimited words that hold `-[` or `-<digit>`: every word that can
 * be a palette step or color literal class (`bg-red-500`, `hover:bg-[#123456]`).
 */
const colorWords = (text: string) => text.match(/(?<![^\s"'`])[^\s"'`]*-[[\d][^\s"'`]*/gu) ?? [];

/** A text bound or a whitespace or quote character. */
const bound = (char: string | undefined) => char === undefined || /[\s"'`]/u.test(char);

/** Whether `text` holds `word` as a whitespace- or quote-delimited word. */
function holdsWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1))
    if (bound(text[at - 1]) && bound(text[at + word.length])) return true;
  return false;
}

/**
 * The color words of `source` that `basis` does not hold. Only the span the save changed (after
 * the common prefix, before the common suffix, widened to whole words) is read, since a word
 * outside it is in the basis too.
 */
function addedColorWords(basis: string | undefined, source: string): readonly string[] {
  if (basis === undefined) return colorWords(source);
  const limit = Math.min(basis.length, source.length);
  let from = 0;
  while (from < limit && basis.charCodeAt(from) === source.charCodeAt(from)) from += 1;
  let tail = 0;
  while (
    tail < limit - from &&
    basis.charCodeAt(basis.length - 1 - tail) === source.charCodeAt(source.length - 1 - tail)
  )
    tail += 1;
  let to = source.length - tail;
  while (from > 0 && !bound(source[from - 1])) from -= 1;
  while (to < source.length && !bound(source[to])) to += 1;
  return [...new Set(colorWords(source.slice(from, to)))].filter((word) => !holdsWord(basis, word));
}

/** At most this many added classes are listed per note, within a JSON byte budget. */
const LISTED_CLASSES = 8;

/**
 * KST_OFF_TOKEN_COLOR on a saved project write, one note per file in path order. Of the files of
 * the gate assessment's rows (`assessed`, one per file with raw color classes), a file whose text
 * the save left as it was gets none; for the others, the added classes are the words of the saved
 * text's changed span that are raw color classes (`classColorOf`: a palette step or color literal)
 * and no word of the file's basis text, so a class the basis already held is not noted again; a
 * file the basis lacks has all of them. A note lists at most `LISTED_CLASSES` of them, one color
 * utility at a time in text order (`interleaveByUtilityV1`), each with the theme class it is close
 * to (`themeColorMatcherV1`, built once, for the first note), and states the file's distinct raw
 * class count (`classCount`) when it exceeds the classes listed. The first note carries the theme
 * facts of the row that has them. Undefined `basis` gives none.
 */
export function offTokenColorNotesV1(
  assessed: readonly GateDiagnostic[],
  basis: readonly TargetSourceFileV1[] | undefined,
  saved: readonly TargetSourceFileV1[],
): readonly GateDiagnostic[] {
  if (basis === undefined || assessed.length === 0) return [];
  const prior = new Map(basis.map((file) => [file.path, file.source]));
  const now = new Map(saved.map((file) => [file.path, file.source]));
  // The gate orders rows by their encoded bytes, so the theme facts may sit on any row.
  const facts = assessed.find((row) => row.repair?.params?.tokens !== undefined)?.repair?.params;
  const theme =
    facts === undefined
      ? {}
      : {
          tokens: listParam(facts.tokens),
          ...(facts.variables === undefined ? {} : { variables: listParam(facts.variables) }),
          ...(typeof facts.stylesheet === "string" ? { stylesheet: facts.stylesheet } : {}),
        };
  const rows = assessed.map((row) => {
    const { path, classCount } = row.repair?.params ?? {};
    if (typeof path !== "string") throw new TypeError("KST_OFF_TOKEN_COLOR names no path");
    return { path, count: Number(classCount ?? 0) };
  });
  rows.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const notes: GateDiagnostic[] = [];
  let close: ((candidate: string) => string | undefined) | undefined | null = null;
  for (const { path, count } of rows) {
    const text = prior.get(path);
    const source = now.get(path);
    if (source === undefined || text === source) continue;
    const added = new Set(
      addedColorWords(text, source).filter((word) => {
        const kind = classColorOf(word)?.kind;
        return kind === "palette" || kind === "literal";
      }),
    );
    if (added.size === 0) continue;
    const listed: string[] = [];
    for (const name of interleaveByUtilityV1([...added])) {
      if (listed.length === LISTED_CLASSES || JSON.stringify([...listed, name]).length > 384) break;
      listed.push(name);
    }
    if (close === null) close = themeColorMatcherV1(saved);
    const named = listed.map((name) => {
      const match = close?.(name);
      return match === undefined ? name : `${name} (close to ${match})`;
    });
    notes.push(
      Object.freeze({
        code: "KST_OFF_TOKEN_COLOR",
        fault: "user" as const,
        message:
          `${path} adds raw color classes: ${named.join(", ")}` +
          (count > listed.length ? ` (${count} raw color classes in the file)` : "") +
          ". " +
          'Theme classes (bg-primary, text-muted-foreground) follow a theme change; a color the app uses in several places and the theme lacks earns a token (topic design, section "Theme colors"); a one-off color can stay as it is.',
        repair: Object.freeze({
          id: "map-to-token",
          params: Object.freeze({
            path,
            classes: Object.freeze(listed),
            ...(notes.length === 0 ? theme : {}),
          }),
        }),
      }),
    );
  }
  return notes;
}

/** The theme `text` states where app.update writes it, or undefined when the scanner cannot read it. */
function themeOf(text: string): AppThemeStateV1 | undefined {
  try {
    return readAppThemeV1(text);
  } catch {
    return undefined;
  }
}

/**
 * The notes for a save from `basis` (the basis's files; undefined when unknown, which gives none)
 * to `saved`. `themeWrite`: the save sent app.update, so KST_APP_THEME_DROPPED is not checked.
 * Only `.css` files whose text the save changed or removed are read.
 */
export function appStylesheetNotesV1(
  basis: readonly TargetSourceFileV1[] | undefined,
  saved: readonly TargetSourceFileV1[],
  themeWrite: boolean,
): readonly GateDiagnostic[] {
  if (basis === undefined) return [];
  const before = basis.filter((file) => file.path.endsWith(".css"));
  const after = saved.filter((file) => file.path.endsWith(".css"));
  const prior = new Map(before.map((file) => [file.path, file.source]));
  const changed = after.filter((file) => prior.get(file.path) !== file.source);
  const kept = new Set(after.map((file) => file.path));
  if (changed.length === 0 && before.every((file) => kept.has(file.path))) return [];
  const notes: GateDiagnostic[] = [];
  for (const file of appStylesheetsV1(changed)) {
    const rules = stylesheetRulesOfSource(file.path, file.source);
    if (rules === null) continue;
    const text = prior.get(file.path);
    const basisRules = text === undefined ? undefined : stylesheetRulesOfSource(file.path, text);
    if (basisRules === null) continue;
    const added = addedStylesheetRulesV1(basisRules, rules);
    if (added.colors > 0) notes.push(stylesheetRulesNoteV1(file.path, added.rules, added.colors));
  }
  if (themeWrite) return notes;
  // The basis's one app stylesheet, against the saved one (or what its path holds now).
  const sheets = appStylesheetsV1(before);
  const savedSheets = appStylesheetsV1(after);
  if (sheets.length !== 1 || savedSheets.length > 1) return notes;
  const sheet = sheets[0]!;
  const now = savedSheets[0] ?? after.find((file) => file.path === sheet.path);
  if (now?.source === sheet.source) return notes;
  const basisTheme = themeOf(sheet.source);
  const savedTheme = now === undefined ? undefined : themeOf(now.source);
  if (basisTheme === undefined || (now !== undefined && savedTheme === undefined)) return notes;
  const dropped = droppedThemeValues(basisTheme, savedTheme);
  if (dropped.length > 0) notes.push(appThemeDroppedNoteV1(now?.path ?? sheet.path, dropped));
  return notes;
}
