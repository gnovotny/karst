/**
 * `app.update`'s source edit, and the settings read the project facts and each `app.update` result
 * report. The text fields and `navLayout` are properties of `export const app` in
 * `src/app-config.ts`; the theme is the app stylesheet's, the one stylesheet importing
 * `karst/catalog/theme.css`, whose rules `@karst/authoring-surface/app-stylesheet` owns. Each setting has one place, edited in place, so
 * the same entry again changes nothing; every other byte of both files stays, hand edits included.
 * The config is read from the basis NF: the spans normalization issued locate `app`'s fields and
 * comments, and its text is sliced only there (`nf-ir.md`, Decisions).
 */
import { moduleStatements } from "@karst/nf-core";
import { AsExpr, Ident, MethodProp, ObjectLit, Prop, StrLit, VarDecl } from "@karst/nf-core/nodes";
import {
  authenticatedAuthoredSourceTextOf,
  authenticatedSourceCommentsOf,
  issuedSpansOfV1,
  type NormProject,
} from "@karst/nf-transform";
import {
  APP_CONFIG_FIELDS_V1,
  APP_CONFIG_PATH_V1,
  APP_FONT_STACKS_V1,
  APP_TEXT_SETTINGS_V1,
  APP_THEME_VALUE_MAX_LENGTH_V1,
  type AppSettingsReadV1,
  type AppTextReadV1,
  type ApplicationAppUpdateV1,
} from "@karst/authoring-surface/app-settings";
import {
  APP_THEME_SELECTORS_V1,
  AppStylesheetFormError,
  appStylesheetsV1,
  cutAtLength,
  cutRange,
  readAppThemeV1,
  spliceText,
  withAppDefaultMode,
  withAppHeadingRule,
  withAppThemeDeclaration,
  withAppThemePreset,
} from "@karst/authoring-surface/app-stylesheet";
import {
  appThemeLowContrastV1,
  type AppLowContrastV1,
} from "@karst/authoring-surface/app-theme-contrast";
import type { TargetSourceFileV1 } from "@karst/authoring-surface/source-target-contract";
import type { GateDiagnostic } from "@karst/authoring/project-authoring-wire";

const { root: ROOT, light: LIGHT, dark: DARK } = APP_THEME_SELECTORS_V1;

/**
 * The files the entry changes (none when every setting already holds), with the settings they
 * leave (`app`) and the contrast pairs the change left under 4.5:1 (`lowContrast`); or its refusal.
 * When the config changed, `appStatement` is the written statement declaring `app` without its
 * leading comments, what a batch's NF `declaration.replace` of `app` takes, and `commented` when a
 * comment lies inside it, which an NF operand cannot carry.
 */
export type AppSettingsEditV1 =
  | Readonly<{
      kind: "edit";
      files: readonly TargetSourceFileV1[];
      app: AppSettingsReadV1;
      lowContrast: readonly AppLowContrastV1[];
      appStatement?: { readonly text: string; readonly commented: boolean };
    }>
  | Readonly<{ kind: "refused"; diagnostics: readonly GateDiagnostic[] }>;

const refusal = (
  code: string,
  message: string,
  id: string,
  params: Record<string, unknown>,
): AppSettingsEditV1 =>
  Object.freeze({
    kind: "refused",
    diagnostics: Object.freeze([
      Object.freeze({
        code,
        fault: "user" as const,
        message: `${code}: ${message}. Nothing was saved`,
        repair: Object.freeze({ id, params: Object.freeze(params) }),
      }),
    ]),
  });

const uneditable = (reason: "missing" | "form", path: string, message: string) =>
  refusal("KST_APP_SETTINGS_UNEDITABLE", message, "restore-app-settings-form", { reason, path });

/** A thrown form problem in `src/app-config.ts`, refused as KST_APP_SETTINGS_UNEDITABLE `form`. */
class FormError extends Error {}

const appStylesheets = appStylesheetsV1<TargetSourceFileV1>;

/**
 * The edit `entry` makes to `files`, the basis's source, whose NF is `norm` and whose settings read
 * is `basis` (`readAppSettingsV1`).
 */
export function appSettingsEditV1(
  entry: ApplicationAppUpdateV1,
  files: readonly TargetSourceFileV1[],
  norm: Pick<NormProject, "files">,
  basis: AppSettingsReadV1,
): AppSettingsEditV1 {
  const changed: TargetSourceFileV1[] = [];
  let config = basis.config;
  let appStatement: { readonly text: string; readonly commented: boolean } | undefined;
  const fields = APP_CONFIG_FIELDS_V1.filter((field) => Object.hasOwn(entry, field));
  if (fields.length > 0) {
    const file = files.find((row) => row.path === APP_CONFIG_PATH_V1);
    if (file === undefined)
      return uneditable(
        "missing",
        APP_CONFIG_PATH_V1,
        `app.update sets ${fields.join(", ")} in ${APP_CONFIG_PATH_V1}, which the project does not have`,
      );
    let app: AppConfigText;
    try {
      app = appConfigText(file, norm);
      for (const field of fields) withAppField(app, field, entry[field] ?? null);
    } catch (error) {
      if (!(error instanceof FormError)) throw error;
      return uneditable("form", APP_CONFIG_PATH_V1, `${APP_CONFIG_PATH_V1}: ${error.message}`);
    }
    if (app.source !== file.source) {
      changed.push({ path: file.path, source: app.source });
      const { start, end } = app.statement;
      // Only comments inside the statement are kept.
      appStatement = Object.freeze({
        text: app.source.slice(start, end),
        commented: app.comments.length > 0,
      });
    }
    config = appConfigRead(app);
  }
  const theme = entry.theme;
  if (theme !== undefined) {
    const sheets = appStylesheets(files);
    if (sheets.length !== 1)
      return refusal(
        "KST_APP_STYLESHEET_NOT_UNIQUE",
        sheets.length === 0
          ? "app.update writes the theme to the app stylesheet, and no stylesheet imports karst/catalog/theme.css"
          : `app.update writes the theme to the app stylesheet, and ${sheets.length} stylesheets import karst/catalog/theme.css: ${sheets.map((sheet) => sheet.path).join(", ")}`,
        "keep-one-app-stylesheet",
        { reason: sheets.length === 0 ? "none" : "several" },
      );
    const sheet = sheets[0]!;
    const settings: (readonly [selector: string, property: string, value: string | null])[] = [];
    for (const [field, selector] of [
      ["colors", LIGHT],
      ["darkColors", DARK],
    ] as const)
      for (const [token, color] of Object.entries(theme[field] ?? {}))
        settings.push([selector, `--${token}`, color ?? null]);
    if (theme.fonts !== undefined && Object.hasOwn(theme.fonts, "body"))
      settings.push([ROOT, "--font-sans", font(theme.fonts.body)]);
    if (theme.fonts !== undefined && Object.hasOwn(theme.fonts, "heading"))
      settings.push([ROOT, "--font-heading", font(theme.fonts.heading)]);
    // `0px`, not `0`: the catalog's `calc(var(--radius) + 4px)` takes a length.
    if (Object.hasOwn(theme, "radius"))
      settings.push([ROOT, "--radius", theme.radius === "0" ? "0px" : (theme.radius ?? null)]);
    let source = sheet.source;
    try {
      if (Object.hasOwn(theme, "preset")) source = withAppThemePreset(source, theme.preset ?? null);
      for (const [selector, property, value] of settings)
        source = withAppThemeDeclaration(source, selector, property, value);
      if (theme.mode !== undefined) source = withAppDefaultMode(source, theme.mode);
      if (theme.fonts !== undefined && Object.hasOwn(theme.fonts, "heading"))
        source = withAppHeadingRule(source, theme.fonts.heading != null);
    } catch (error) {
      if (!(error instanceof AppStylesheetFormError)) throw error;
      return uneditable(
        "form",
        sheet.path,
        `${sheet.path}: ${error.message}; set the theme by hand in this file: light colors in :where(:root):not(.dark), dark in :where(:root).dark, fonts, radius and mode in :root`,
      );
    }
    if (source !== sheet.source) changed.push({ path: sheet.path, source });
  }
  const after = files.map(
    (file) => changed.find((candidate) => candidate.path === file.path) ?? file,
  );
  const app = Object.freeze({ config, theme: readAppThemeSettingsV1(after) });
  return Object.freeze({
    kind: "edit",
    files: Object.freeze(changed),
    app,
    lowContrast: lowContrast(basis.theme, app.theme),
    ...(appStatement === undefined ? {} : { appStatement }),
  });
}

/**
 * The pairs under 4.5:1 among those the write changed: per mode the color tokens whose value
 * differs, every pair when the preset changed (`appThemeLowContrastV1` keeps those holding an app
 * color). None when the theme is not readable; an edit never makes an unreadable theme readable.
 */
function lowContrast(
  before: AppSettingsReadV1["theme"],
  after: AppSettingsReadV1["theme"],
): readonly AppLowContrastV1[] {
  if ("uneditable" in after || "uneditable" in before) return Object.freeze([]);
  const presetChanged = before.preset !== after.preset;
  const changedTokens = (
    old: Readonly<Record<string, string>>,
    now: Readonly<Record<string, string>>,
  ) =>
    new Set(
      [...new Set([...Object.keys(old), ...Object.keys(now)])].filter(
        (token) => old[token] !== now[token],
      ),
    );
  return appThemeLowContrastV1({
    preset: after.preset,
    colors: after.colors,
    darkColors: after.darkColors,
    touched: presetChanged
      ? { light: "all", dark: "all" }
      : {
          light: changedTokens(before.colors, after.colors),
          dark: changedTokens(before.darkColors, after.darkColors),
        },
  });
}

const font = (name: keyof typeof APP_FONT_STACKS_V1 | null | undefined) =>
  name == null ? null : APP_FONT_STACKS_V1[name];

// --- src/app-config.ts -------------------------------------------------------------------------

/** A `[start, end)` range of the app config's text, moved as the text is edited. */
interface Range {
  start: number;
  end: number;
}

/** A member of `app`'s object literal. */
interface Member extends Range {
  /** The key of a `name: value` property, a shorthand or a method; none for a spread or a computed key. */
  readonly key: string | undefined;
  /** `value` for `name: value`, `spread` for `...base`, `other` for a shorthand, a method or a computed key. */
  readonly form: "value" | "spread" | "other";
  /** A `name: value` property's value. */
  readonly value: Range | undefined;
  /** The value's string when it is a string literal. */
  literal: string | undefined;
}

/**
 * `src/app-config.ts`'s text with the statement declaring `app`, its object literal, the literal's
 * members and the comments inside the statement, located by the spans normalization issued for the
 * basis. An edit splices the text and moves every range past it, so later edits and the read after
 * them use the text they changed without parsing it again.
 */
class AppConfigText {
  constructor(
    public source: string,
    readonly statement: Range,
    readonly object: Range,
    public members: Member[],
    public comments: Range[],
  ) {}

  /** The text with [start, end) replaced by `insert`. */
  splice(start: number, end: number, insert: string): void {
    this.source = spliceText(this.source, start, end, insert);
    const delta = insert.length - (end - start);
    /** Moves `range` past the edit; false when the edit removed it. A replaced range stays. */
    const moved = (range: Range): boolean => {
      if (range.end <= start) return true;
      if (range.start >= end) {
        range.start += delta;
        range.end += delta;
        return true;
      }
      const inside = range.start >= start && range.end <= end;
      if (inside && insert === "") return false;
      if (range.start <= start && range.end >= end) {
        range.end += delta;
        return true;
      }
      if (inside) return false;
      throw new TypeError(
        `An app config edit at ${start}-${end} splits ${range.start}-${range.end}`,
      );
    };
    moved(this.statement);
    moved(this.object);
    this.members = this.members.filter((member) => {
      if (!moved(member)) return false;
      if (member.value !== undefined && !moved(member.value))
        throw new TypeError("An app config edit removed a value it kept the property of");
      return true;
    });
    this.comments = this.comments.filter(moved);
  }

  /** The text without [start, end), and without its line when nothing else stands on it. */
  cut(start: number, end: number): void {
    const range = cutRange(this.source, start, end);
    this.splice(range.start, range.end, "");
  }

  /** Records the property `key: literal` an edit just wrote at `start`. */
  added(start: number, key: string, value: string, literal: string): void {
    const valueStart = start + key.length + 2;
    this.members.push({
      start,
      end: valueStart + literal.length,
      key,
      form: "value",
      value: { start: valueStart, end: valueStart + literal.length },
      literal: value,
    });
  }

  /** Past the comments that trail `position` on its line. */
  afterComments(position: number): number {
    let end = position;
    for (let at = position; ;) {
      while (at < this.source.length && SAME_LINE_SPACE.test(this.source[at]!)) at += 1;
      const comment = this.comments.find((row) => row.start === at);
      if (comment === undefined) return end;
      end = at = comment.end;
    }
  }

  /** The comma after `position`, past whitespace and comments: one separates two properties. */
  commaPastComments(position: number): number {
    for (let at = position; ;) {
      while (/\s/u.test(this.source[at] ?? "")) at += 1;
      const comment = this.comments.find((row) => row.start === at);
      if (comment !== undefined) {
        at = comment.end;
        continue;
      }
      if (this.source[at] !== ",")
        throw new TypeError(`An app config property has no comma after ${position}`);
      return at;
    }
  }
}

/** Whitespace other than a line feed or carriage return, as trailing comments are scanned. */
const SAME_LINE_SPACE = /(?![\r\n])\s/u;

/**
 * `config`'s text and `app`'s object literal in it, read from `norm`, the basis NF whose source
 * `config` is. Throws FormError when it exports no `app` or `app` is no object literal.
 */
function appConfigText(
  config: TargetSourceFileV1,
  norm: Pick<NormProject, "files">,
): AppConfigText {
  const file = norm.files.find((row) => row.path === APP_CONFIG_PATH_V1);
  const spans = file === undefined ? null : issuedSpansOfV1(file);
  const comments = file === undefined ? null : authenticatedSourceCommentsOf(file);
  if (
    file === undefined ||
    spans === null ||
    comments === null ||
    authenticatedAuthoredSourceTextOf(file) !== config.source
  )
    throw new TypeError(`${APP_CONFIG_PATH_V1} has no NF normalization issued for its text`);
  const span = (path: string): Range => {
    const at = spans.get(path);
    if (at === undefined) throw new TypeError(`${APP_CONFIG_PATH_V1} has no span at ${path}`);
    return { start: at.start, end: at.end };
  };
  for (const [index, statement] of moduleStatements(file.nf).entries()) {
    if (!VarDecl.is(statement) || statement.exported !== true) continue;
    const target = VarDecl.target(statement);
    if (!Ident.is(target) || Ident.name(target) !== "app") continue;
    // Through `as`; normalization keeps no parentheses and admits no `satisfies`.
    let path = `${index}.${VarDecl.slots.init}`;
    let value = VarDecl.init(statement);
    while (value !== undefined && AsExpr.is(value)) {
      path = `${path}.${AsExpr.slots.operand}`;
      value = AsExpr.operand(value);
    }
    if (value === undefined || !ObjectLit.is(value))
      throw new FormError(
        'export const app is not an object literal { ... }; write export const app: AppConfig = { name: "..." }',
      );
    const members = ObjectLit.properties(value).map((member, at): Member => {
      const memberPath = `${path}.${at}`;
      const range = span(memberPath);
      const other = {
        key: undefined,
        form: "other",
        value: undefined,
        literal: undefined,
      } as const;
      if (Prop.is(member)) {
        const valueRange = span(`${memberPath}.${Prop.slots.value}`);
        // A shorthand `{ name }` is a property whose value starts where it does.
        if (valueRange.start === range.start) return { ...range, ...other, key: Prop.key(member) };
        const node = Prop.value(member);
        return {
          ...range,
          key: Prop.key(member),
          form: "value",
          value: valueRange,
          literal: StrLit.is(node) ? StrLit.value(node) : undefined,
        };
      }
      if (MethodProp.is(member)) return { ...range, ...other, key: MethodProp.key(member) };
      return { ...range, ...other, form: member.kind === "Spread" ? "spread" : "other" };
    });
    const at = span(`${index}`);
    return new AppConfigText(
      config.source,
      at,
      span(path),
      members,
      comments.rows
        .filter((row) => row.start >= at.start && row.end <= at.end)
        .map((row) => ({ start: row.start, end: row.end })),
    );
  }
  throw new FormError("it exports no const app = { ... }, the object provideApp reads");
}

/** Sets `app`'s property `field` to `value` in `app`, or removes it for null. */
function withAppField(app: AppConfigText, field: string, value: string | null): void {
  const properties = app.members;
  if (properties.some((property) => property.form === "spread"))
    throw new FormError(
      "export const app spreads another object, so a field set here may not be the one the app reads; write its fields as name: value properties",
    );
  const index = properties.findIndex((property) => property.key === field);
  const property = index === -1 ? undefined : properties[index]!;
  if (property !== undefined && property.form !== "value")
    throw new FormError(
      `app.${field} is no name: value property; write it as ${field}: ${JSON.stringify(value ?? "...")}`,
    );
  const source = app.source;
  const literal = value === null ? "" : JSON.stringify(value);
  if (property !== undefined && value !== null) {
    const initializer = property.value!;
    if (source.slice(initializer.start, initializer.end) === literal) return;
    app.splice(initializer.start, initializer.end, literal);
    property.literal = value;
    return;
  }
  if (property !== undefined && properties.length === 1)
    return app.splice(app.object.start, app.object.end, "{}");
  if (property !== undefined) {
    // The property with its own comma, or with the comma before it when it is last and has none.
    const after = commaAt(source, property.end);
    if (after !== undefined) return app.cut(property.start, after + 1);
    // A first property has no comma before it: its own follows its comments.
    if (index === 0) return app.cut(property.start, app.commaPastComments(property.end) + 1);
    const previous = properties[index - 1]!;
    if (!source.slice(previous.end, property.start).includes("\n"))
      return app.splice(previous.end, property.end, "");
    // Multi-line: the property's line goes, then the comma after the previous property.
    const comma = commaAt(source, previous.end)!;
    app.cut(property.start, property.end);
    return app.splice(comma, comma + 1, "");
  }
  if (value === null) return;
  const entry = `${field}: ${literal}`;
  const last = properties.at(-1);
  const object = app.object;
  if (last === undefined) {
    if (app.comments.some((row) => row.start >= object.start && row.end <= object.end))
      throw new FormError(
        "export const app = { } holds only comments; delete them, then send app.update again",
      );
    const start = object.start;
    app.splice(object.start, object.end, `{\n  ${entry},\n}`);
    return app.added(start + 4, field, value, literal);
  }
  // The new property goes after the last one, its comma and the comments trailing them.
  const comma = commaAt(source, last.end);
  const at = app.afterComments(comma === undefined ? last.end : comma + 1);
  const multiline = source.slice(object.start, object.end).includes("\n");
  if (!multiline) {
    app.splice(at, at, comma === undefined ? `, ${entry}` : ` ${entry},`);
    return app.added(at + (comma === undefined ? 2 : 1), field, value, literal);
  }
  const lineStart = source.lastIndexOf("\n", last.start) + 1;
  const indent = /^[ \t]*/u.exec(source.slice(lineStart))![0];
  app.splice(at, at, comma === undefined ? `\n${indent}${entry}` : `\n${indent}${entry},`);
  app.added(at + 1 + indent.length, field, value, literal);
  // Without one, the comma goes right after the last property, before its comments.
  if (comma === undefined) app.splice(last.end, last.end, ",");
}

/** The offset of the comma after `position` and whitespace, if one is there. */
function commaAt(source: string, position: number): number | undefined {
  COMMA.lastIndex = position;
  const comma = COMMA.exec(source);
  return comma === null ? undefined : position + comma[0].length - 1;
}
const COMMA = /\s*,/uy;

// --- the settings read -------------------------------------------------------------------------

/** `text` cut at `limit` characters, ending in `…` when cut. */
const cutAt = cutAtLength;

/**
 * `app`'s fields as app.update reads them: a string literal's value cut at the text field's maximum
 * (`navLayout`'s at 64), else the value's source cut at 80.
 */
function appConfigRead(app: AppConfigText): AppSettingsReadV1["config"] {
  if (app.members.some((member) => member.form === "spread"))
    return Object.freeze({ uneditable: "form" as const, path: APP_CONFIG_PATH_V1 });
  const out: Record<string, AppTextReadV1> = {};
  for (const field of APP_CONFIG_FIELDS_V1) {
    const max = field === "navLayout" ? APP_THEME_VALUE_MAX_LENGTH_V1 : APP_TEXT_SETTINGS_V1[field];
    const member = [...app.members].reverse().find((row) => row.key === field);
    out[field] =
      member === undefined
        ? null
        : member.form !== "value"
          ? Object.freeze({ uneditable: "form" as const })
          : member.literal !== undefined
            ? cutAt(member.literal, max)
            : Object.freeze({
                expression: cutAt(app.source.slice(member.value!.start, member.value!.end), 80),
              });
  }
  return Object.freeze(out) as AppSettingsReadV1["config"];
}

/** `src/app-config.ts`'s `app` fields as app.update reads them, or why it cannot edit them. */
function readAppConfigV1(
  files: readonly TargetSourceFileV1[],
  norm: Pick<NormProject, "files">,
): AppSettingsReadV1["config"] {
  const config = files.find((file) => file.path === APP_CONFIG_PATH_V1);
  if (config === undefined)
    return Object.freeze({ uneditable: "missing" as const, path: APP_CONFIG_PATH_V1 });
  try {
    return appConfigRead(appConfigText(config, norm));
  } catch (error) {
    if (!(error instanceof FormError)) throw error;
    return Object.freeze({ uneditable: "form" as const, path: APP_CONFIG_PATH_V1 });
  }
}

/** The app stylesheet's theme as app.update reads it, or why it cannot edit it. */
function readAppThemeSettingsV1(files: readonly TargetSourceFileV1[]): AppSettingsReadV1["theme"] {
  const sheets = appStylesheets(files);
  if (sheets.length !== 1)
    return Object.freeze({
      uneditable: sheets.length === 0 ? ("none" as const) : ("several" as const),
      paths: Object.freeze(sheets.map((sheet) => sheet.path)),
    });
  const sheet = sheets[0]!;
  try {
    return Object.freeze({ path: sheet.path, ...readAppThemeV1(sheet.source) });
  } catch (error) {
    if (!(error instanceof AppStylesheetFormError)) throw error;
    return Object.freeze({ uneditable: "form" as const, paths: Object.freeze([sheet.path]) });
  }
}

/**
 * The app's settings in `files` as `app.update` reads them: the facts' `app` block and each
 * `app.update` result's. `norm` is the NF of `files`, which locates the config's fields. Values are
 * bounded, so the block stays small whatever the files hold.
 */
export function readAppSettingsV1(
  files: readonly TargetSourceFileV1[],
  norm: Pick<NormProject, "files">,
): AppSettingsReadV1 {
  return Object.freeze({
    config: readAppConfigV1(files, norm),
    theme: readAppThemeSettingsV1(files),
  });
}
