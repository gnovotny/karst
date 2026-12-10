/**
 * `app.update`, the `application_write` entry that sets the app's own settings: the name,
 * description, tagline, footer and navigation layout `src/app-config.ts` holds, and the theme the
 * app stylesheet (the one stylesheet importing `karst/catalog/theme.css`) declares. It is its
 * request's only entry; the coordinator writes it as one source edit of those two files at the
 * basis (`@karst/project-service` `app-settings-write.ts`). This module owns its fields and the closed
 * values they take; `./app-stylesheet.ts` owns where the theme lives in the stylesheet.
 */
import { CATALOG_THEMES } from "@karst/catalog/themes";

import type { AppLowContrastV1 } from "./app-theme-contrast";

/** The app config module the entry writes; the starter's entry imports it and calls `provideApp`. */
export const APP_CONFIG_PATH_V1 = "src/app-config.ts";

/** The text fields of `src/app-config.ts`'s `app` the entry sets, with each one's longest value. */
export const APP_TEXT_SETTINGS_V1 = Object.freeze({
  name: 80,
  description: 300,
  tagline: 120,
  footer: 200,
} as const);
export type AppTextSettingV1 = keyof typeof APP_TEXT_SETTINGS_V1;

/**
 * The values of `app.navLayout`, where the catalog's `AppNav` puts the navigation when its instance
 * sets no `layout` (`AppConfig`, `@karst/catalog` `solid/app-config.ts`); absent, `sidebar`.
 */
export const APP_NAV_LAYOUTS_V1 = Object.freeze(["sidebar", "header", "header-sidebar"] as const);
export type AppNavLayoutV1 = (typeof APP_NAV_LAYOUTS_V1)[number];

/** The fields of `src/app-config.ts`'s `app` the entry sets: the text fields and `navLayout`. */
export const APP_CONFIG_FIELDS_V1 = Object.freeze([
  ...(Object.keys(APP_TEXT_SETTINGS_V1) as AppTextSettingV1[]),
  "navLayout",
] as const);
export type AppConfigFieldV1 = (typeof APP_CONFIG_FIELDS_V1)[number];

/** The catalog theme's color variables a theme sets, named without the leading `--`. */
export const APP_THEME_COLOR_TOKENS_V1 = Object.freeze([
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "border",
  "input",
  "ring",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "sidebar-ring",
] as const);
export type AppThemeColorTokenV1 = (typeof APP_THEME_COLOR_TOKENS_V1)[number];

/**
 * The font stacks a theme names: `sans` is the catalog theme's DM Sans, which every project page
 * serves; the others are the device's own fonts, so nothing more is fetched.
 */
export const APP_FONT_STACKS_V1 = Object.freeze({
  sans: '"DM Sans Variable", ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
  system:
    'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
  serif: 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
} as const);
export type AppFontV1 = keyof typeof APP_FONT_STACKS_V1;

/** The app's default light/dark mode, as Helm's Appearance sets it. */
export const APP_COLOR_MODES_V1 = Object.freeze(["light", "dark", "system"] as const);
export type AppColorModeV1 = (typeof APP_COLOR_MODES_V1)[number];

export type AppThemeColorsV1 = Readonly<Partial<Record<AppThemeColorTokenV1, string | null>>>;

/** Whether `id` names a catalog theme (`CATALOG_THEMES`), which `theme.preset` takes. */
export function isCatalogThemeIdV1(id: unknown): id is string {
  return CATALOG_THEMES.some((theme) => theme.id === id);
}

/** An `app.update` theme: at least one field. A `null` removes what the entry wrote for it. */
export type AppThemeV1 = Readonly<{
  /** A catalog theme id, imported after the catalog theme; null returns to the default theme. */
  preset?: string | null;
  /** Light-mode values. */
  colors?: AppThemeColorsV1;
  /** Dark-mode values. */
  darkColors?: AppThemeColorsV1;
  fonts?: Readonly<{ body?: AppFontV1 | null; heading?: AppFontV1 | null }>;
  radius?: string | null;
  mode?: AppColorModeV1;
}>;

/**
 * `app.update`: at least one field. An omitted field stays as it is and `null` removes it.
 */
export type ApplicationAppUpdateV1 = Readonly<{
  kind: "app.update";
  name?: string | null;
  description?: string | null;
  tagline?: string | null;
  footer?: string | null;
  navLayout?: AppNavLayoutV1 | null;
  theme?: AppThemeV1;
}>;

/** The longest value a settings read reports; a longer one is cut and ends in `…`. */
export const APP_THEME_VALUE_MAX_LENGTH_V1 = 64;

/** A font as a read reports it: its `app.update` name when the stack is one, else the stack. */
export type AppFontReadV1 = AppFontV1 | Readonly<{ stack: string }>;

/** The theme an app stylesheet states, in the places `app.update` writes (`./app-stylesheet.ts`). */
export type AppThemeStateV1 = Readonly<{
  /** The catalog theme imported, or null for the default theme. */
  preset: string | null;
  mode: AppColorModeV1;
  /** Light and dark color overrides, by token without `--`. */
  colors: Readonly<Record<string, string>>;
  darkColors: Readonly<Record<string, string>>;
  fonts: Readonly<{ body?: AppFontReadV1; heading?: AppFontReadV1 }>;
  radius: string | null;
}>;

/**
 * A config field as read: its value, null when absent, the source of a value that is no string
 * literal, or `{uneditable: "form"}` for a field app.update refuses to write (a method or shorthand).
 */
export type AppTextReadV1 =
  | string
  | null
  | Readonly<{ expression: string }>
  | Readonly<{ uneditable: "form" }>;

/**
 * The app's settings as `app.update` reads them, which the project facts and each `app.update`
 * result report: `config`, the fields of `src/app-config.ts`'s `app` or why app.update cannot edit it
 * (`missing`, `form`); `theme`, the app stylesheet's theme and its path, or why there is none to
 * edit (`none` or `several` stylesheets import the catalog theme; `form`: the scanner cannot read it).
 */
export type AppSettingsReadV1 = Readonly<{
  config:
    | Readonly<Record<AppConfigFieldV1, AppTextReadV1>>
    | Readonly<{ uneditable: "missing" | "form"; path: string }>;
  theme:
    | (Readonly<{ path: string }> & AppThemeStateV1)
    | Readonly<{ uneditable: "none" | "several" | "form"; paths: readonly string[] }>;
}>;

const isString = (value: unknown): value is string => typeof value === "string";
const isStringMap = (value: unknown) => isRecord(value) && Object.values(value).every(isString);
const isFontRead = (value: unknown) =>
  value === undefined ||
  (isString(value) && Object.hasOwn(APP_FONT_STACKS_V1, value)) ||
  (isRecord(value) && Object.keys(value).length === 1 && isString(value.stack));

/** Whether `value` has the shape of an `AppSettingsReadV1`, as a stored result must. */
export function isAppSettingsReadV1(value: unknown): value is AppSettingsReadV1 {
  if (!isRecord(value) || Object.keys(value).length !== 2) return false;
  const { config, theme } = value;
  const configFits =
    isRecord(config) &&
    (Object.hasOwn(config, "uneditable")
      ? (config.uneditable === "missing" || config.uneditable === "form") && isString(config.path)
      : APP_CONFIG_FIELDS_V1.every((field) => {
          const text = config[field];
          return (
            text === null ||
            isString(text) ||
            (isRecord(text) &&
              Object.keys(text).length === 1 &&
              (isString(text.expression) || text.uneditable === "form"))
          );
        }));
  const themeFits =
    isRecord(theme) &&
    (Object.hasOwn(theme, "uneditable")
      ? ["none", "several", "form"].includes(theme.uneditable as string) &&
        Array.isArray(theme.paths) &&
        theme.paths.every(isString)
      : isString(theme.path) &&
        (theme.preset === null || (isString(theme.preset) && /^[a-z0-9-]+$/u.test(theme.preset))) &&
        (APP_COLOR_MODES_V1 as readonly unknown[]).includes(theme.mode) &&
        isStringMap(theme.colors) &&
        isStringMap(theme.darkColors) &&
        isRecord(theme.fonts) &&
        isFontRead(theme.fonts.body) &&
        isFontRead(theme.fonts.heading) &&
        (theme.radius === null || isString(theme.radius)));
  return configFits && themeFits;
}

/**
 * What an `app.update` result reports beside its outcome: the settings after the write (at the
 * basis when nothing was written), and the contrast pairs its change left under 4.5:1.
 */
export type ApplicationAppUpdateOutcomeV1 = Readonly<{
  settings: AppSettingsReadV1;
  lowContrast: readonly AppLowContrastV1[];
}>;

/** Whether `value` has the shape of an `ApplicationAppUpdateOutcomeV1`, as a stored result must. */
export function isApplicationAppUpdateOutcomeV1(
  value: unknown,
): value is ApplicationAppUpdateOutcomeV1 {
  return (
    isRecord(value) &&
    Object.keys(value).length === 2 &&
    isAppSettingsReadV1(value.settings) &&
    isAppLowContrastListV1(value.lowContrast)
  );
}

/** Whether `value` is a list of `AppLowContrastV1` pairs, as a stored result must hold them. */
export function isAppLowContrastListV1(value: unknown): value is readonly AppLowContrastV1[] {
  return (
    Array.isArray(value) &&
    value.every(
      (row: unknown) =>
        isRecord(row) &&
        Object.keys(row).length === 5 &&
        (row.mode === "light" || row.mode === "dark") &&
        isString(row.background) &&
        isString(row.foreground) &&
        typeof row.ratio === "number" &&
        Number.isFinite(row.ratio) &&
        (row.move === "background" || row.move === "foreground"),
    )
  );
}

export const APP_UPDATE_FIELDS_V1 = Object.freeze([...APP_CONFIG_FIELDS_V1, "theme"] as const);

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;
const COLOR_FUNCTION = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(([^()]*)\)$/iu;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iu;
/** A component's kind: a number (`n`), a percentage (`p`), an angle (`a`) or `none`. */
function componentKind(part: string): "n" | "p" | "a" | "none" | undefined {
  if (part.toLowerCase() === "none") return "none";
  const number = NUMBER.exec(part);
  if (number === null) return undefined;
  const unit = part.slice(number[0].length).toLowerCase();
  if (unit === "") return "n";
  if (unit === "%") return "p";
  return ["deg", "rad", "grad", "turn"].includes(unit) ? "a" : undefined;
}
/** The kinds each function's three components take, in the space-separated syntax. */
const COMPONENTS: Readonly<Record<string, readonly string[]>> = {
  rgb: ["np", "np", "np"],
  hsl: ["na", "p", "p"],
  hwb: ["na", "p", "p"],
  lab: ["np", "np", "np"],
  oklab: ["np", "np", "np"],
  lch: ["np", "np", "na"],
  oklch: ["np", "np", "na"],
};
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
const LENGTH = /^(?:0|(?:\d+(?:\.\d+)?|\.\d+)(?:rem|px|em))$/u;
export const APP_COLOR_EXPECTED_V1 =
  "a CSS color: #rgb, #rrggbb or #rrggbbaa, or oklch(), oklab(), rgb(), hsl(), hwb(), lab() or lch() of three space-separated numbers and an optional / alpha, such as oklch(0.55 0.12 40) or hsl(30 80% 60% / 0.5)";
export const APP_RADIUS_EXPECTED_V1 = "a CSS length in rem, px or em, such as 0.5rem, or 0";

/**
 * Whether `value` is a CSS color the theme takes: hex; a color function of three components of the
 * kinds its position takes and an optional `/ alpha`, space-separated; or rgb() or hsl() in the
 * comma-separated syntax. A custom property takes any value, so a color the browser rejects would
 * save and leave every use of the variable without a color.
 */
export function isAppThemeColorV1(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (HEX.test(value)) return true;
  const match = COLOR_FUNCTION.exec(value);
  if (match === null) return false;
  const name = match[1]!.toLowerCase().replace(/a$/u, "");
  const inner = match[2]!.trim();
  const alpha = (part: string | undefined) => {
    const kind = part === undefined ? undefined : componentKind(part);
    return kind === "n" || kind === "p";
  };
  if (inner.includes(",")) {
    if (name !== "rgb" && name !== "hsl") return false;
    const parts = inner.split(",").map((part) => part.trim());
    if (parts.length < 3 || parts.length > 4 || (parts.length === 4 && !alpha(parts[3])))
      return false;
    const kinds = parts.slice(0, 3).map(componentKind);
    return name === "rgb"
      ? kinds.every((kind) => kind === "n") || kinds.every((kind) => kind === "p")
      : (kinds[0] === "n" || kinds[0] === "a") && kinds[1] === "p" && kinds[2] === "p";
  }
  const [channels, opacity, ...rest] = inner.split("/");
  if (rest.length > 0 || (opacity !== undefined && !alpha(opacity.trim()))) return false;
  const parts = channels!.trim().split(/\s+/u);
  const allowed = COMPONENTS[name]!;
  return (
    parts.length === 3 &&
    parts.every((part, index) => {
      const kind = componentKind(part);
      return kind === "none" || (kind !== undefined && allowed[index]!.includes(kind));
    })
  );
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * An `app.update` entry's fields beside `kind`, owned exactly from `row`. `shape(message, field,
 * expected)` refuses KST_SOURCE_REQUEST_INVALID `request-shape` at a field path relative to the
 * entry, naming the values the field takes.
 */
export function ownAppUpdateV1(
  row: Readonly<Record<string, unknown>>,
  shape: (message: string, field: string, expected?: string) => Error,
): ApplicationAppUpdateV1 {
  const has = (field: string) => Object.hasOwn(row, field);
  if (!APP_UPDATE_FIELDS_V1.some(has))
    throw shape(
      `app.update needs at least one of ${APP_UPDATE_FIELDS_V1.join(", ")}`,
      "kind",
      APP_UPDATE_FIELDS_V1.join(", "),
    );
  const out: Record<string, unknown> = { kind: "app.update" };
  for (const [field, max] of Object.entries(APP_TEXT_SETTINGS_V1)) {
    if (!has(field)) continue;
    const value = row[field];
    const expected = `one line of text, 1 to ${max} characters, or null`;
    if (value !== null && (typeof value !== "string" || value.trim() === ""))
      throw shape(`${field} must be ${expected}`, field, expected);
    if (typeof value === "string" && (value.length > max || LINE_BREAK.test(value)))
      throw shape(
        `${field} must be ${expected}; it has ${value.length} characters${LINE_BREAK.test(value) ? " and a line break" : ""}`,
        field,
        expected,
      );
    out[field] = value;
  }
  if (has("navLayout")) {
    const value = row.navLayout;
    const expected = `one of ${APP_NAV_LAYOUTS_V1.join(", ")}, or null`;
    if (value !== null && !(APP_NAV_LAYOUTS_V1 as readonly unknown[]).includes(value))
      throw shape(
        `navLayout must be ${expected}, not ${JSON.stringify(value)}`,
        "navLayout",
        expected,
      );
    out.navLayout = value;
  }
  if (has("theme")) out.theme = ownTheme(row.theme, shape);
  return Object.freeze(out) as ApplicationAppUpdateV1;
}

const THEME_FIELDS = ["preset", "colors", "darkColors", "fonts", "radius", "mode"] as const;

function ownTheme(
  value: unknown,
  shape: (message: string, field: string, expected?: string) => Error,
): AppThemeV1 {
  const expected = `{${THEME_FIELDS.map((field) => `${field}?`).join(", ")}} with at least one`;
  if (!isRecord(value) || !THEME_FIELDS.some((field) => Object.hasOwn(value, field)))
    throw shape(`theme must be ${expected}`, "theme", expected);
  const unknown = Object.keys(value).find(
    (field) => !(THEME_FIELDS as readonly string[]).includes(field),
  );
  if (unknown !== undefined)
    throw shape(
      `theme takes ${THEME_FIELDS.join(", ")}, not ${unknown}`,
      `theme.${unknown}`,
      THEME_FIELDS.join(", "),
    );
  const out: Record<string, unknown> = {};
  if (Object.hasOwn(value, "preset")) {
    if (value.preset !== null && !isCatalogThemeIdV1(value.preset)) {
      const ids = CATALOG_THEMES.map((theme) => theme.id).join(", ");
      throw shape(
        `theme.preset must be a catalog theme id or null, not ${JSON.stringify(value.preset)}; get_guidance topic themes, section "Theme presets" describes each one: ${ids}`,
        "theme.preset",
        `one of ${ids}, or null`,
      );
    }
    out.preset = value.preset;
  }
  for (const field of ["colors", "darkColors"] as const) {
    if (!Object.hasOwn(value, field)) continue;
    const colors = value[field];
    const mapExpected = `{<variable>: <color> | null} with at least one variable, each one of ${APP_THEME_COLOR_TOKENS_V1.join(", ")}`;
    if (!isRecord(colors) || Object.keys(colors).length === 0)
      throw shape(`theme.${field} must be ${mapExpected}`, `theme.${field}`, mapExpected);
    const owned: Record<string, string | null> = {};
    for (const [token, color] of Object.entries(colors)) {
      const at = `theme.${field}.${token}`;
      if (!(APP_THEME_COLOR_TOKENS_V1 as readonly string[]).includes(token))
        throw shape(
          `${at} is no theme color variable; name one without its leading --: ${APP_THEME_COLOR_TOKENS_V1.join(", ")}`,
          at,
          APP_THEME_COLOR_TOKENS_V1.join(", "),
        );
      if (color !== null && !isAppThemeColorV1(color))
        throw shape(
          `${at} must be ${APP_COLOR_EXPECTED_V1}, or null, not ${JSON.stringify(color)}`,
          at,
          APP_COLOR_EXPECTED_V1,
        );
      owned[token] = color;
    }
    out[field] = Object.freeze(owned);
  }
  if (Object.hasOwn(value, "fonts")) {
    const fonts = value.fonts;
    const names = Object.keys(APP_FONT_STACKS_V1);
    const fontsExpected = `{body?, heading?}, each one of ${names.join(", ")}, or null`;
    if (
      !isRecord(fonts) ||
      Object.keys(fonts).length === 0 ||
      Object.keys(fonts).some((key) => key !== "body" && key !== "heading")
    )
      throw shape(`theme.fonts must be ${fontsExpected}`, "theme.fonts", fontsExpected);
    for (const [key, font] of Object.entries(fonts)) {
      if (font !== null && !(typeof font === "string" && names.includes(font)))
        throw shape(
          `theme.fonts.${key} must be one of ${names.join(", ")}, or null, not ${JSON.stringify(font)}`,
          `theme.fonts.${key}`,
          names.join(", "),
        );
    }
    out.fonts = Object.freeze({ ...fonts });
  }
  if (Object.hasOwn(value, "radius")) {
    if (value.radius !== null && !(typeof value.radius === "string" && LENGTH.test(value.radius)))
      throw shape(
        `theme.radius must be ${APP_RADIUS_EXPECTED_V1}, or null, not ${JSON.stringify(value.radius)}`,
        "theme.radius",
        APP_RADIUS_EXPECTED_V1,
      );
    out.radius = value.radius;
  }
  if (Object.hasOwn(value, "mode")) {
    if (!(APP_COLOR_MODES_V1 as readonly unknown[]).includes(value.mode))
      throw shape(
        `theme.mode must be one of ${APP_COLOR_MODES_V1.join(", ")}, not ${JSON.stringify(value.mode)}`,
        "theme.mode",
        APP_COLOR_MODES_V1.join(", "),
      );
    out.mode = value.mode;
  }
  return Object.freeze(out) as AppThemeV1;
}
